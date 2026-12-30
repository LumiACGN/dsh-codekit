/**
 * 工作区文件树、只读文件读取与受校验的保存。
 *
 * 约束：
 * - 每次 listDirectory 只 readdir 一层，目录内容由调用方按展开动作逐层请求；
 * - 读取文件前先 stat，超过 2 MiB 直接返回 too-large，不分配文件缓冲；
 * - 全量探测 NUL 字节与 UTF-8 编码，读取前后核验 size/mtimeMs 防并发截断；
 * - 所有相对路径均拒绝符号链接与工作区越界。
 * - 保存只写已存在的普通文件，要求 UTF-8 文本、大小上限与一致的修改时间，并保留 UTF-8 BOM。
 */

import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import {
  BINARY_EXTENSIONS,
  CodekitError,
  mapFileSystemError,
  normalizeRelativePath,
  readFully,
  resolveWorkspaceTarget,
  writeFully,
} from './fs-utils.js'
import { pathKey, requireScopedWorkspace, resolveSessionWorkspace } from './workspaces.js'

const MAX_DIRECTORY_ENTRIES = 10_000

export { CodekitError, normalizeRelativePath }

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
 * 创建文件树服务。
 * @param {any} ctx Host 上下文。
 * @param {{ ignoredDirectories?: unknown, maxFileBytes?: number, fsImpl?: typeof fs }} [options] 选项。
 * @returns {{ bootstrap: Function, listDirectory: Function, readFile: Function, saveFile: Function }} 服务。
 */
export function createTreeService(ctx, options = {}) {
  const fsImpl = options.fsImpl ?? fs
  const maxFileBytes = Number.isSafeInteger(options.maxFileBytes) && options.maxFileBytes > 0
    ? options.maxFileBytes
    : DEFAULT_MAX_FILE_BYTES
  const ignoredDirectories = normalizeIgnoredDirectories(options.ignoredDirectories)
  const ignoredKeys = new Set(ignoredDirectories.map(name => name.toLowerCase()))
  const saveLocks = new Map()

  async function withSaveLock(filePath, fn) {
    const key = pathKey(filePath)
    const previous = saveLocks.get(key) ?? Promise.resolve()
    const current = previous.catch(() => {}).then(fn)
    const tail = current.catch(() => {})
    saveLocks.set(key, tail)
    try {
      return await current
    } finally {
      if (saveLocks.get(key) === tail) saveLocks.delete(key)
    }
  }

  async function workspaceRoot(workspace) {
    try {
      return await fsImpl.realpath(workspace.path)
    } catch (error) {
      if (error?.code === 'ENOENT') {
        throw new CodekitError(`工作区目录不可用：${workspace.title}`, 'workspace-unavailable', 404)
      }
      throw mapFileSystemError(error, '没有权限读取该路径')
    }
  }

  /** 只读元数据：当前对话绑定工作区与限制值，不扫描目录。 */
  async function bootstrap(input = {}) {
    const workspace = await resolveSessionWorkspace(ctx, input)
    return {
      bound: workspace !== null,
      workspace,
      maxFileBytes,
      largeFileBytes: DEFAULT_LARGE_FILE_BYTES,
      ignoredDirectories: [...ignoredDirectories],
    }
  }

  /**
   * 读取单层目录。只返回目录与普通文件；符号链接与特殊文件不返回。
   * @param {{ sessionId?: unknown, workspaceId?: unknown, path?: unknown }} input 请求。
   * @returns {Promise<{ path: string, entries: object[] }>} 当前层条目。
   */
  async function listDirectory(input = {}) {
    const workspace = await requireScopedWorkspace(ctx, input)
    const rootReal = await workspaceRoot(workspace)
    const target = await resolveWorkspaceTarget(fsImpl, rootReal, input.path, {
      allowRoot: true,
      rejectSymlinks: true,
    })
    let dirents
    try {
      dirents = await fsImpl.readdir(target.real, { withFileTypes: true })
    } catch (error) {
      throw mapFileSystemError(error, '没有权限读取该路径')
    }
    const entries = []
    let truncated = false
    for (const dirent of dirents) {
      const kind = dirent.isDirectory() ? 'directory' : (dirent.isFile() ? 'file' : null)
      if (kind === null) continue
      if (entries.length >= MAX_DIRECTORY_ENTRIES) {
        truncated = true
        break
      }
      const name = dirent.name
      entries.push({
        name,
        path: target.normalized === '' ? name : `${target.normalized}/${name}`,
        kind,
        ignored: kind === 'directory' && ignoredKeys.has(name.toLowerCase()),
      })
    }
    return { path: target.normalized, entries: sortEntries(entries), ...(truncated ? { truncated: true } : {}) }
  }

  /**
   * 读取文件：拒绝符号链接，先做大小与二进制扩展名检查，再全量读取并核验 NUL/UTF-8 及并发变更。
   * @param {{ workspaceId: unknown, path?: unknown }} input 请求。
   * @returns {Promise<object>} text / binary / too-large 三种结果之一。
   */
  async function readFile(input = {}) {
    const workspace = await requireScopedWorkspace(ctx, input)
    const rootReal = await workspaceRoot(workspace)
    const resolved = await resolveWorkspaceTarget(fsImpl, rootReal, input.path, {
      allowRoot: false,
      rejectSymlinks: true,
    })
    if (!resolved.stats.isFile()) throw new CodekitError('只能打开文件', 'not-a-file', 400)
    let handle
    try {
      handle = await fsImpl.open(resolved.real, 'r')
    } catch (error) {
      throw mapFileSystemError(error, '没有权限读取该路径')
    }
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const stats = await handle.stat()
        if (!stats.isFile()) throw new CodekitError('只能打开文件', 'not-a-file', 400)
        const size = stats.size
        if (size > maxFileBytes) return { kind: 'too-large', size, limit: maxFileBytes }
        if (BINARY_EXTENSIONS.has(path.extname(resolved.normalized).toLowerCase())) {
          return { kind: 'binary', size, reason: 'binary' }
        }
        if (size === 0) {
          const afterEmpty = await handle.stat()
          if (afterEmpty.size !== 0 || Math.abs(afterEmpty.mtimeMs - stats.mtimeMs) > 0.001) {
            if (attempt === 0) continue
            throw new CodekitError('文件在读取期间发生变化，请重试', 'file-changed', 409)
          }
          return { kind: 'text', text: '', size: 0, mtimeMs: stats.mtimeMs }
        }
        const buffer = Buffer.allocUnsafe(size)
        const bytesRead = await readFully(handle, buffer, size, 0)
        const after = await handle.stat()
        if (after.size > maxFileBytes) return { kind: 'too-large', size: after.size, limit: maxFileBytes }
        if (after.size !== size || Math.abs(after.mtimeMs - stats.mtimeMs) > 0.001 || bytesRead !== size) {
          if (attempt === 0) continue
          throw new CodekitError('文件在读取期间发生变化，请重试', 'file-changed', 409)
        }
        const slice = buffer.subarray(0, bytesRead)
        if (slice.includes(0)) return { kind: 'binary', size: bytesRead, reason: 'binary' }
        let text
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(slice)
        } catch {
          return { kind: 'binary', size: bytesRead, reason: 'unsupported-encoding' }
        }
        return { kind: 'text', text, size: bytesRead, mtimeMs: stats.mtimeMs }
      }
      throw new CodekitError('文件在读取期间发生变化，请重试', 'file-changed', 409)
    } catch (error) {
      throw mapFileSystemError(error, '没有权限读取该路径')
    } finally {
      await handle.close().catch(() => {})
    }
  }

  /**
   * 保存 UTF-8 文本到已存在的普通文件，并携带乐观并发校验与 UTF-8 BOM 保留。
   * @param {{ workspaceId: unknown, path?: unknown, text?: unknown, expectedMtimeMs?: unknown }} input 请求。
   * @returns {Promise<{ size: number, mtimeMs: number }>} 保存后的文件元信息。
   */
  async function saveFile(input = {}) {
    const workspace = await requireScopedWorkspace(ctx, input)
    const rootReal = await workspaceRoot(workspace)
    const resolved = await resolveWorkspaceTarget(fsImpl, rootReal, input.path, {
      allowRoot: false,
      rejectSymlinks: true,
    })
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
    if (!resolved.stats.isFile()) throw new CodekitError('只能保存到普通文件', 'not-a-file', 400)
    return withSaveLock(resolved.real, async () => {
      let handle
      try {
        handle = await fsImpl.open(resolved.real, 'r')
      } catch (error) {
        throw mapFileSystemError(error, '没有权限写入该路径')
      }
      let saveBuffer = buffer
      let origMode = 0o644
      try {
        const before = await handle.stat()
        if (!before.isFile()) throw new CodekitError('只能保存到普通文件', 'not-a-file', 400)
        if (Math.abs(before.mtimeMs - expectedMtimeMs) > 0.001) {
          throw new CodekitError('文件已在磁盘上发生变化，请重新打开后再编辑', 'file-changed', 409)
        }
        origMode = before.mode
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
      } catch (error) {
        throw mapFileSystemError(error, '没有权限写入该路径')
      } finally {
        await handle.close().catch(() => {})
      }
      if (saveBuffer.length > maxFileBytes) {
        throw new CodekitError('保存内容超过允许的文件大小上限', 'file-too-large', 413)
      }
      // 原子写回：同目录临时文件 + sync + mtimeMs/symlink 复核 + rename，防止断电/中断清空原文件。
      const tempPath = path.join(
        path.dirname(resolved.real),
        `.dsh-codekit-save-${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}.tmp`,
      )
      let tempHandle = null
      let tempCreated = false
      let renamed = false
      try {
        tempHandle = await fsImpl.open(tempPath, 'wx')
        tempCreated = true
        await writeFully(tempHandle, saveBuffer)
        if (process.platform !== 'win32' && typeof tempHandle.chmod === 'function') {
          await tempHandle.chmod(origMode & 0o777).catch(() => {})
        }
        await tempHandle.sync()
        await tempHandle.close()
        tempHandle = null
        const currentStats = await fsImpl.lstat(resolved.real)
        if (currentStats.isSymbolicLink() || Math.abs(currentStats.mtimeMs - expectedMtimeMs) > 0.001) {
          throw new CodekitError('文件已在磁盘上发生变化，请重新打开后再编辑', 'file-changed', 409)
        }
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            await fsImpl.rename(tempPath, resolved.real)
            renamed = true
            break
          } catch (error) {
            if (process.platform === 'win32' && (error?.code === 'EPERM' || error?.code === 'EBUSY') && attempt < 2) {
              await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)))
              continue
            }
            throw error
          }
        }
        const after = await fsImpl.stat(resolved.real)
        return { size: saveBuffer.length, mtimeMs: after.mtimeMs }
      } catch (error) {
        throw mapFileSystemError(error, '没有权限写入该路径')
      } finally {
        if (tempHandle !== null) await tempHandle.close().catch(() => {})
        if (tempCreated && !renamed) await fsImpl.unlink(tempPath).catch(() => {})
      }
    })
  }

  return { bootstrap, listDirectory, readFile, saveFile }
}
