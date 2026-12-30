/**
 * 宿主端共享文件系统与路径安全工具。
 *
 * 集中维护业务错误类型、二进制扩展名列表、工作区边界校验、符号链接链路拒绝、
 * 完整读写循环与 glob 规则转义，避免在 tree / file-ops / search / path-index 中重复实现。
 */

import fsSync from 'node:fs'
import path from 'node:path'

/** 已知的二进制扩展名：在读取或替换前先做快速拒绝。 */
export const BINARY_EXTENSIONS = new Set([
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
   * @param {string} [code='bad-request'] 稳定错误码。
   * @param {number} [status=400] HTTP 状态码。
   */
  constructor(message, code = 'bad-request', status = 400) {
    super(message)
    this.name = 'CodekitError'
    this.code = code
    this.status = status
  }
}

/**
 * 把常见文件系统异常转换为结构化业务错误。
 * @param {unknown} error 原始异常。
 * @param {string} [permissionMessage='没有权限执行该操作'] 权限错误提示。
 * @returns {Error} 可抛出的异常。
 */
export function mapFileSystemError(error, permissionMessage = '没有权限执行该操作') {
  if (error instanceof CodekitError) return error
  const code = typeof error === 'object' && error !== null ? error.code : undefined
  if (code === 'EEXIST') return new CodekitError('已存在同名文件或文件夹', 'already-exists', 409)
  if (code === 'ENOENT') return new CodekitError('文件或目录不存在', 'path-not-found', 404)
  if (code === 'EACCES' || code === 'EPERM') return new CodekitError(permissionMessage, 'permission-denied', 403)
  if (code === 'ENOTDIR' || code === 'EISDIR') return new CodekitError('路径类型不符合预期', 'invalid-path', 400)
  if (code === 'ENOTEMPTY') return new CodekitError('文件夹不是空的', 'not-empty', 409)
  if (code === 'EBUSY') return new CodekitError('文件正在被其他程序使用', 'file-busy', 409)
  return error
}

/**
 * 判断目标路径是否位于根目录内（含根目录本身），Windows 下忽略大小写。
 * @param {string} root 根目录。
 * @param {string} target 目标路径。
 * @param {string} [platform=process.platform] 平台标识。
 * @returns {boolean} 是否在根内。
 */
export function isInsideRoot(root, target, platform = process.platform) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix
  const caseInsensitive = platform === 'win32'
  const from = caseInsensitive ? root.toLowerCase() : root
  const to = caseInsensitive ? target.toLowerCase() : target
  const rel = pathMod.relative(from, to)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${pathMod.sep}`) && !pathMod.isAbsolute(rel))
}

/**
 * 解析 Windows 系统目录内的绝对可执行路径，防止 uv_spawn 从不受信任的 cwd 劫持裸命令名。
 * @param {string} relativePath 相对于 SystemRoot 的路径（如 `'System32\\taskkill.exe'`）。
 * @param {Record<string, string | undefined>} [env] 环境变量。
 * @returns {string} 绝对路径。
 */
export function windowsSystemBinary(relativePath, env = process.env) {
  const sysRoot = env?.SystemRoot || env?.WINDIR || 'C:\\Windows'
  return path.win32.join(sysRoot, relativePath)
}

/**
 * 仅在绝对 PATH 条目中解析可执行文件的绝对路径（绝不搜索 `.` 或相对目录），
 * 防范 Windows 下 `uv_spawn` 对裸命令名优先从 `options.cwd` 启动恶意二进制。
 * @param {string} binaryName 可执行名（如 `'git'`、`'rg'`、`'fd'`）。
 * @param {{ env?: Record<string, string | undefined>, platform?: string, existsFn?: (p: string) => boolean }} [options] 选项。
 * @returns {string | null} 绝对路径；未找到返回 null。
 */
export function resolveCommandOnPath(binaryName, options = {}) {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const pathMod = platform === 'win32' ? path.win32 : path.posix
  const delimiter = platform === 'win32' ? ';' : ':'
  const rawPath = env?.PATH ?? env?.Path ?? ''
  const entries = String(rawPath).split(delimiter)
  const hasExt = pathMod.extname(binaryName) !== ''
  const suffixes = platform === 'win32' && !hasExt ? ['.exe', '.cmd', ''] : ['']
  const checkFile = typeof options.existsFn === 'function'
    ? candidate => {
      try {
        return Boolean(options.existsFn(candidate))
      } catch {
        return false
      }
    }
    : candidate => {
      try {
        return fsSync.statSync(candidate).isFile()
      } catch {
        return false
      }
    }
  for (let raw of entries) {
    let dir = raw.trim()
    if (dir.length >= 2 && dir.startsWith('"') && dir.endsWith('"')) dir = dir.slice(1, -1).trim()
    if (dir === '' || dir === '.' || !pathMod.isAbsolute(dir)) continue
    for (const suffix of suffixes) {
      const candidate = pathMod.join(dir, `${binaryName}${suffix}`)
      if (checkFile(candidate)) return candidate
    }
  }
  return null
}

/**
 * 校验客户端传来的工作区相对路径，并统一成 `/` 分隔。
 * @param {unknown} input 原始路径。
 * @param {boolean} [allowRoot=false] 是否允许工作区根（空字符串）。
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
 * 沿相对路径逐级 `lstat`，拒绝任何中间目录或最终目标为符号链接。
 * @param {typeof import('node:fs/promises')} fsImpl 文件系统实现。
 * @param {string} root 工作区真实根目录。
 * @param {string} normalized 已经校验过的相对路径。
 */
export async function assertNoSymlinkTrail(fsImpl, root, normalized) {
  if (normalized === '') return
  let current = root
  for (const segment of normalized.split('/')) {
    current = path.join(current, segment)
    let stats
    try {
      stats = await fsImpl.lstat(current)
    } catch (error) {
      throw mapFileSystemError(error)
    }
    if (stats.isSymbolicLink()) {
      throw new CodekitError('不支持操作符号链接', 'symlink-not-supported', 400)
    }
  }
}

/**
 * 解析并校验工作区内的已有目标，拦截路径穿越与符号链接逃逸。
 * @param {typeof import('node:fs/promises')} fsImpl 文件系统实现。
 * @param {string} root 工作区真实根目录。
 * @param {unknown} relativePath 原始相对路径。
 * @param {{ allowRoot?: boolean, rejectSymlinks?: boolean, platform?: string }} [options] 选项。
 * @returns {Promise<{ normalized: string, absolute: string, real: string, stats: import('node:fs').Stats }>} 校验后的目标信息。
 */
export async function resolveWorkspaceTarget(fsImpl, root, relativePath, options = {}) {
  const allowRoot = options.allowRoot === true
  const rejectSymlinks = options.rejectSymlinks !== false
  const platform = options.platform ?? process.platform
  const normalized = normalizeRelativePath(relativePath, allowRoot)
  const absolute = path.resolve(root, ...(normalized === '' ? [] : normalized.split('/')))
  if (!isInsideRoot(root, absolute, platform)) {
    throw new CodekitError('路径超出工作区范围', 'path-outside-workspace', 403)
  }
  if (rejectSymlinks) {
    await assertNoSymlinkTrail(fsImpl, root, normalized)
  }
  let stats
  try {
    stats = await fsImpl.lstat(absolute)
  } catch (error) {
    throw mapFileSystemError(error)
  }
  if (rejectSymlinks && stats.isSymbolicLink()) {
    throw new CodekitError('不支持操作符号链接', 'symlink-not-supported', 400)
  }
  let real
  try {
    real = await fsImpl.realpath(absolute)
  } catch (error) {
    throw mapFileSystemError(error)
  }
  if (!isInsideRoot(root, real, platform)) {
    throw new CodekitError('路径超出工作区范围', 'path-outside-workspace', 403)
  }
  return { normalized, absolute, real, stats }
}

/** 按块读取，避免把不完整的单次 read 当成整个文件。 */
export async function readFully(handle, buffer, length, position) {
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset)
    if (bytesRead === 0) break
    offset += bytesRead
  }
  return offset
}

/** 从指定位置完整写入，处理单次 write 只写一部分的情况。 */
export async function writeFully(handle, buffer) {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset, offset)
    if (bytesWritten === 0) throw new CodekitError('写入文件失败', 'write-failed', 500)
    offset += bytesWritten
  }
}

/** 转义传给 ripgrep / fd 的目录名 glob 元字符。 */
export function escapeGlobName(name) {
  return String(name).replace(/[*?[\]{}]/gu, '\\$&')
}

export { collapseGlobPattern } from './search-core.js'
