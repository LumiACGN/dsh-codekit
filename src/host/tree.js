/**
 * 工作区文件树、只读文件读取与受校验的保存。
 *
 * 约束：
 * - 每次 listDirectory 只 readdir 一层，目录内容由调用方按展开动作逐层请求；
 * - 读取文件前先 stat，超过 2 MiB 直接返回 too-large，不分配文件缓冲；
 * - 只读 UTF-8 文本；二进制扩展名、NUL 字节、非 UTF-8 内容均返回 binary；
 * - 工作区目录来自注册表，所有相对路径按工作区真实路径校验，软链接不能越界。
 * - 保存只写已存在的普通文件，要求 UTF-8 文本、大小上限与与读取时一致的修改时间。
 */

import fs from 'node:fs/promises'
import path from 'node:path'

import { listRegisteredWorkspaces } from './workspaces.js'

/** 默认预览与保存上限：2 MiB。 */
export const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024

/** 超过 1 MiB 的文本进入纯文本大文件模式，由浏览器半关闭折叠与语法高亮。 */
export const DEFAULT_LARGE_FILE_BYTES = 1024 * 1024

/** 默认折叠的重目录，可按目录名（大小写不敏感）在任意深度匹配。 */
export const DEFAULT_IGNORED_DIRECTORIES = Object.freeze([
  'node_modules',
  '.git',
  'vendor',
  'dist',
  'build',
  '__pycache__',
  '.idea',
  '.vscode',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'coverage',
])

/**
 * 已知的二进制扩展名：在读取内容前先做快速拒绝。
 * 没有列在这里的二进制文件仍会被 NUL 探测或 UTF-8 解码拦截。
 */
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.avif',
  '.pdf', '.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.tar',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.class', '.jar', '.war', '.wasm',
  '.o', '.obj', '.a', '.lib', '.pdb',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.mp3', '.mp4', '.wav', '.ogg', '.flac', '.mov', '.avi', '.mkv', '.webm',
  '.sqlite', '.db', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
])

/** 结构化业务错误：API 层据 status/code 映射 HTTP 响应。 */
export class CodekitError extends Error {
  /**
   * @param {string} message 面向用户的消息。
   * @param {string} code 稳定错误码。
   * @param {number} status HTTP 状态码。
   */
  constructor(message, code = 'bad-request', status = 400) {
    super(message)
    this.name = 'CodekitError'
    this.code = code
    this.status = status
  }
}

/**
 * 规范化忽略目录配置。未提供时用内置清单；显式传空数组表示不忽略任何目录。
 * @param {unknown} input 配置值。
 * @returns {string[]} 去重后的目录名。
 */
export function normalizeIgnoredDirectories(input) {
  const source = Array.isArray(input) ? input : DEFAULT_IGNORED_DIRECTORIES
  const seen = new Set()
  const result = []
  for (const value of source) {
    if (typeof value !== 'string') continue
    const name = value.trim()
    if (name.length === 0 || name === '.' || name === '..') continue
    if (name.includes('/') || name.includes('\\')) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(name)
  }
  return result
}

/**
 * 按自然顺序比较名字：数字段按数值大小，忽略大小写后仍不同时回到原串。
 * @param {string} left 名字。
 * @param {string} right 名字。
 * @returns {number} 比较结果。
 */
export function naturalCompare(left, right) {
  const a = String(left)
  const b = String(right)
  const aChunks = a.toLowerCase().match(/\d+|\D+/gu) ?? []
  const bChunks = b.toLowerCase().match(/\d+|\D+/gu) ?? []
  const length = Math.max(aChunks.length, bChunks.length)
  for (let index = 0; index < length; index += 1) {
    const x = aChunks[index]
    const y = bChunks[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xNumeric = /^\d+$/.test(x)
    const yNumeric = /^\d+$/.test(y)
    if (xNumeric && yNumeric) {
      const xDigits = x.replace(/^0+/u, '')
      const yDigits = y.replace(/^0+/u, '')
      if (xDigits.length !== yDigits.length) return xDigits.length - yDigits.length
      if (xDigits !== yDigits) return xDigits < yDigits ? -1 : 1
      if (x.length !== y.length) return x.length - y.length
      continue
    }
    return x < y ? -1 : 1
  }
  if (a === b) return 0
  return a < b ? -1 : 1
}

/**
 * 目录优先、同级按名称自然排序。
 * @param {{ name: string, kind: string }[]} entries 条目。
 * @returns {{ name: string, kind: string }[]} 排序后的新数组。
 */
export function sortEntries(entries) {
  return [...entries].sort((left, right) => {
    const leftIsFile = left.kind === 'file' ? 1 : 0
    const rightIsFile = right.kind === 'file' ? 1 : 0
    if (leftIsFile !== rightIsFile) return leftIsFile - rightIsFile
    return naturalCompare(left.name, right.name)
  })
}

/**
 * 把文件系统异常转换为业务错误。
 * @param {unknown} error 原始异常。
 * @returns {Error} 可抛出的异常。
 */
function mapFileSystemError(error) {
  if (error instanceof CodekitError) return error
  const code = typeof error === 'object' && error !== null ? error.code : undefined
  if (code === 'ENOENT') return new CodekitError('文件或目录不存在', 'path-not-found', 404)
  if (code === 'EACCES' || code === 'EPERM') return new CodekitError('没有权限读取该路径', 'permission-denied', 403)
  if (code === 'ENOTDIR' || code === 'EISDIR') return new CodekitError('路径类型不符合预期', 'invalid-path', 400)
  return error
}

/**
 * 校验客户端传来的工作区相对路径，并统一成 `/` 分隔。
 * @param {unknown} input 原始路径。
 * @param {boolean} allowRoot 是否允许工作区根（空字符串）。
 * @returns {string} 规范化后的相对路径。
 */
export function normalizeRelativePath(input, allowRoot = false) {
  const value = input === undefined || input === null ? '' : input
  if (typeof value !== 'string') throw new CodekitError('路径必须是字符串', 'invalid-path', 400)
  if (value === '') {
    if (allowRoot) return ''
    throw new CodekitError('缺少文件路径', 'path-required', 400)
  }
  if (value.length > 4096) throw new CodekitError('路径过长', 'invalid-path', 400)
  if (value.includes('\0') || value.includes('\\') || value.includes(':')) {
    throw new CodekitError('路径包含非法字符', 'invalid-path', 400)
  }
  if (path.posix.isAbsolute(value) || path.win32.isAbsolute(value)) {
    throw new CodekitError('只能使用工作区内的相对路径', 'path-not-relative', 400)
  }
  const segments = value.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new CodekitError('路径包含非法片段', 'invalid-path', 400)
    }
  }
  return segments.join('/')
}

/**
 * 判断目标是否位于根目录内（含根目录本身），Windows 下忽略大小写。
 * @param {string} root 根目录。
 * @param {string} target 目标路径。
 * @returns {boolean} 是否在根内。
 */
function isInsideRoot(root, target) {
  const caseInsensitive = process.platform === 'win32'
  const from = caseInsensitive ? root.toLowerCase() : root
  const to = caseInsensitive ? target.toLowerCase() : target
  const rel = path.relative(from, to)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

/** 按块读取，避免把不完整的单次 read 当成整个文件。 */
async function readFully(handle, buffer, length, position) {
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset)
    if (bytesRead === 0) break
    offset += bytesRead
  }
  return offset
}

/** 从指定位置完整写入，处理单次 write 只写一部分的情况。 */
async function writeFully(handle, buffer) {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset, offset)
    if (bytesWritten === 0) throw new CodekitError('写入文件失败', 'write-failed', 500)
    offset += bytesWritten
  }
}

/**
 * 创建文件树服务。
 * @param {any} ctx Host 上下文。
 * @param {{ ignoredDirectories?: unknown, maxFileBytes?: number, fsImpl?: typeof fs }} [options] 选项；maxFileBytes 仅用于测试与内部调整。
 * @returns {{ bootstrap: Function, listDirectory: Function, readFile: Function }} 服务。
 */
export function createTreeService(ctx, options = {}) {
  const fsImpl = options.fsImpl ?? fs
  const maxFileBytes = Number.isSafeInteger(options.maxFileBytes) && options.maxFileBytes > 0
    ? options.maxFileBytes
    : DEFAULT_MAX_FILE_BYTES
  const ignoredDirectories = normalizeIgnoredDirectories(options.ignoredDirectories)
  const ignoredKeys = new Set(ignoredDirectories.map(name => name.toLowerCase()))

  /** 在某次请求的工作区清单中定位工作区。 */
  function requireWorkspace(workspaceId) {
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
      throw new CodekitError('缺少工作区标识', 'workspace-required', 400)
    }
    const workspace = listRegisteredWorkspaces(ctx).find(item => item.id === workspaceId)
    if (workspace === undefined) throw new CodekitError('工作区不存在或已移除', 'workspace-not-found', 404)
    return workspace
  }

  /** 解析工作区真实根目录。 */
  async function workspaceRoot(workspace) {
    try {
      return await fsImpl.realpath(workspace.path)
    } catch (error) {
      if (error?.code === 'ENOENT') {
        throw new CodekitError(`工作区目录不可用：${workspace.title}`, 'workspace-unavailable', 404)
      }
      throw mapFileSystemError(error)
    }
  }

  /** 解析工作区内的真实路径，并拒绝通过符号链接逃逸。 */
  async function resolveInside(rootReal, relativePath) {
    const candidate = path.resolve(rootReal, relativePath)
    if (!isInsideRoot(rootReal, candidate)) {
      throw new CodekitError('路径超出工作区范围', 'path-outside-workspace', 403)
    }
    let real
    try {
      real = await fsImpl.realpath(candidate)
    } catch (error) {
      throw mapFileSystemError(error)
    }
    if (!isInsideRoot(rootReal, real)) {
      throw new CodekitError('路径超出工作区范围', 'path-outside-workspace', 403)
    }
    return real
  }

  /** 只读元数据：工作区清单与限制值，不扫描目录。 */
  function bootstrap() {
    return {
      workspaces: listRegisteredWorkspaces(ctx),
      maxFileBytes,
      largeFileBytes: DEFAULT_LARGE_FILE_BYTES,
      ignoredDirectories: [...ignoredDirectories],
    }
  }

  /**
   * 读取单层目录。只返回目录与普通文件；符号链接与特殊文件不返回。
   * @param {{ workspaceId: unknown, path?: unknown }} input 请求。
   * @returns {Promise<{ path: string, entries: object[] }>} 当前层条目。
   */
  async function listDirectory(input = {}) {
    const workspace = requireWorkspace(input.workspaceId)
    const relativePath = normalizeRelativePath(input.path, true)
    const rootReal = await workspaceRoot(workspace)
    const directory = await resolveInside(rootReal, relativePath)
    let dirents
    try {
      dirents = await fsImpl.readdir(directory, { withFileTypes: true })
    } catch (error) {
      throw mapFileSystemError(error)
    }
    const entries = []
    for (const dirent of dirents) {
      const kind = dirent.isDirectory() ? 'directory' : (dirent.isFile() ? 'file' : null)
      if (kind === null) continue
      const name = dirent.name
      entries.push({
        name,
        path: relativePath === '' ? name : `${relativePath}/${name}`,
        kind,
        ignored: kind === 'directory' && ignoredKeys.has(name.toLowerCase()),
      })
    }
    return { path: relativePath, entries: sortEntries(entries) }
  }

  /**
   * 读取文件，先做大小检查，再做二进制/UTF-8 检查。
   * @param {{ workspaceId: unknown, path?: unknown }} input 请求。
   * @returns {Promise<object>} text / binary / too-large 三种结果之一。
   */
  async function readFile(input = {}) {
    const workspace = requireWorkspace(input.workspaceId)
    const relativePath = normalizeRelativePath(input.path, false)
    const rootReal = await workspaceRoot(workspace)
    const target = await resolveInside(rootReal, relativePath)
    let handle
    try {
      handle = await fsImpl.open(target, 'r')
    } catch (error) {
      throw mapFileSystemError(error)
    }
    try {
      const stats = await handle.stat()
      if (!stats.isFile()) throw new CodekitError('只能打开文件', 'not-a-file', 400)
      const size = stats.size
      if (size > maxFileBytes) return { kind: 'too-large', size, limit: maxFileBytes }
      if (BINARY_EXTENSIONS.has(path.extname(relativePath).toLowerCase())) {
        return { kind: 'binary', size, reason: 'binary' }
      }
      if (size === 0) return { kind: 'text', text: '', size: 0, mtimeMs: stats.mtimeMs }

      const probeLength = Math.min(size, 8192)
      const probe = Buffer.allocUnsafe(probeLength)
      const probed = await readFully(handle, probe, probeLength, 0)
      if (probe.subarray(0, probed).includes(0)) {
        return { kind: 'binary', size, reason: 'binary' }
      }

      const buffer = Buffer.allocUnsafe(size)
      const bytesRead = await readFully(handle, buffer, size, 0)
      const after = await handle.stat()
      if (after.size > maxFileBytes) return { kind: 'too-large', size: after.size, limit: maxFileBytes }
      let text
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead))
      } catch {
        return { kind: 'binary', size: bytesRead, reason: 'unsupported-encoding' }
      }
      return { kind: 'text', text, size: bytesRead, mtimeMs: stats.mtimeMs }
    } catch (error) {
      throw mapFileSystemError(error)
    } finally {
      await handle.close().catch(() => {})
    }
  }

  /**
   * 保存 UTF-8 文本到已存在的普通文件，并携带乐观并发校验。
   * @param {{ workspaceId: unknown, path?: unknown, text?: unknown, expectedMtimeMs?: unknown }} input 请求。
   * @returns {Promise<{ size: number, mtimeMs: number }>} 保存后的文件元信息。
   */
  async function saveFile(input = {}) {
    const workspace = requireWorkspace(input.workspaceId)
    const relativePath = normalizeRelativePath(input.path, false)
    if (typeof input.text !== 'string') throw new CodekitError('文件内容必须是字符串', 'invalid-text', 400)
    const expectedMtimeMs = Number(input.expectedMtimeMs)
    if (!Number.isFinite(expectedMtimeMs)) {
      throw new CodekitError('缺少文件版本信息，请重新打开文件后再编辑', 'version-required', 400)
    }
    if (input.text.includes('\0')) throw new CodekitError('保存内容不能包含 NUL 字符', 'invalid-text', 400)
    const buffer = Buffer.from(input.text, 'utf8')
    if (buffer.length > maxFileBytes) {
      throw new CodekitError('保存内容超过允许的文件大小上限', 'file-too-large', 413)
    }
    const rootReal = await workspaceRoot(workspace)
    const target = await resolveInside(rootReal, relativePath)
    let handle
    try {
      handle = await fsImpl.open(target, 'r+')
    } catch (error) {
      throw mapFileSystemError(error)
    }
    try {
      const before = await handle.stat()
      if (!before.isFile()) throw new CodekitError('只能保存到普通文件', 'not-a-file', 400)
      if (Math.abs(before.mtimeMs - expectedMtimeMs) > 0.001) {
        throw new CodekitError('文件已在磁盘上发生变化，请重新打开后再编辑', 'file-changed', 409)
      }
      // 编辑器缓冲不包含 BOM（readFile 解码时已剥离），保存时若原文件带
      // UTF-8 BOM 则恢复它，避免普通保存或搜索替换刷新后的保存丢失 BOM。
      let saveBuffer = buffer
      try {
        const bom = Buffer.allocUnsafe(3)
        const bomRead = await readFully(handle, bom, 3, 0)
        if (bomRead === 3 && bom[0] === 0xEF && bom[1] === 0xBB && bom[2] === 0xBF
          && !input.text.startsWith('\uFEFF')) {
          saveBuffer = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), buffer])
        }
      } catch {
        // BOM 探测失败不阻止保存。
      }
      if (saveBuffer.length > maxFileBytes) {
        throw new CodekitError('保存内容超过允许的文件大小上限', 'file-too-large', 413)
      }
      await handle.truncate(0)
      await writeFully(handle, saveBuffer)
      await handle.sync()
      const after = await handle.stat()
      return { size: saveBuffer.length, mtimeMs: after.mtimeMs }
    } catch (error) {
      throw mapFileSystemError(error)
    } finally {
      await handle.close().catch(() => {})
    }
  }

  return { bootstrap, listDirectory, readFile, saveFile }
}
