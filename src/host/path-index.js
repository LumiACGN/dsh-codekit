/**
 * 轻量路径索引：只保存四列文件路径元数据，不读取文件内容。
 *
 * - 优先调用 `rg --files`（优先使用 DSH 随附的 ripgrep）或 `fd`；
 * - 工具不可用时自动降级为异步目录遍历，并应用同目录及上级 `.gitignore`；
 * - 默认忽略重目录，单工作区默认最多 50,000 条；
 * - 索引持久化到插件缓存目录，读取缓存后由调用方触发后台重建；
 * - 不挂载任何 `fs.watch`，只提供显式的增量增删改方法。
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'

import { CodekitError, normalizeIgnoredDirectories } from './tree.js'
import { listRegisteredWorkspaces } from './workspaces.js'

/** 缓存格式版本；结构变化时使旧缓存自然失效。 */
export const PATH_INDEX_VERSION = 1

/** 单工作区默认文件数上限。 */
export const DEFAULT_MAX_INDEX_FILES_PER_WORKSPACE = 50_000

/** 跨工作区默认总条目上限，避免许多大工作区叠加出无界内存。 */
export const DEFAULT_MAX_INDEX_FILES_TOTAL = 200_000

/** 读取工具输出时的保护上限，避免异常工具配置耗尽内存。 */
const MAX_TOOL_OUTPUT_BYTES = 32 * 1024 * 1024

/**
 * 默认缓存文件路径：优先 `DSH_PROFILE_DIR/cache/dsh-codekit`。
 * @param {Record<string, string | undefined>} [env] 环境变量。
 * @param {string} [home] 用户主目录。
 * @param {string[]} [argv] 进程参数；宿主进程会以位置参数携带 profile 目录。
 * @returns {string} JSON 缓存路径。
 */
export function defaultCachePath(env = process.env, home = os.homedir(), argv = process.argv) {
  const dshHome = env.DSH_HOME || path.join(home, '.dsh')
  let profileDir = env.DSH_PROFILE_DIR
  if (!profileDir && Array.isArray(argv)) {
    profileDir = argv.find(argument => typeof argument === 'string'
      && /[\\/]profiles[\\/][^\\/]+[\\/]?$/u.test(argument))
  }
  if (!profileDir && typeof env.DSH_PROFILE === 'string' && env.DSH_PROFILE.length > 0) {
    profileDir = path.join(dshHome, 'profiles', env.DSH_PROFILE)
  }
  const cacheRoot = profileDir ? path.join(profileDir, 'cache') : path.join(dshHome, 'cache')
  return path.join(cacheRoot, 'dsh-codekit', 'path-index.v1.json')
}

/**
 * 把扫描工具或增量接口给出的路径规范成工作区相对路径。
 * @param {unknown} input 原始路径。
 * @returns {string | null} 规范化路径；非法路径返回 null。
 */
export function normalizeIndexPath(input) {
  if (typeof input !== 'string') return null
  let value = input.replace(/\\/gu, '/')
  while (value.startsWith('./')) value = value.slice(2)
  if (value.length === 0 || value.startsWith('/') || /^[A-Za-z]:/u.test(value)) return null
  const segments = value.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') return null
  }
  return segments.join('/')
}

/**
 * 创建一条索引记录，字段严格限制为四项。
 * @param {string} workspaceId 工作区标识。
 * @param {string} relativePath 已经规范化的相对路径。
 * @returns {{ workspaceId: string, relativePath: string, fileName: string, lowerFileName: string }} 索引记录。
 */
export function makeIndexEntry(workspaceId, relativePath) {
  const slash = relativePath.lastIndexOf('/')
  const fileName = relativePath.slice(slash + 1)
  return {
    workspaceId,
    relativePath,
    fileName,
    lowerFileName: fileName.toLowerCase(),
  }
}

/** 判断路径中是否含有配置的默认忽略目录。 */
function hasIgnoredSegment(relativePath, ignoredKeys) {
  if (ignoredKeys.size === 0) return false
  const segments = relativePath.toLowerCase().split('/')
  for (let index = 0; index < segments.length - 1; index += 1) {
    if (ignoredKeys.has(segments[index])) return true
  }
  return false
}

/** 比较工作区相对路径，保证扫描输出和缓存顺序稳定。 */
function compareEntries(left, right) {
  if (left.workspaceId !== right.workspaceId) return left.workspaceId < right.workspaceId ? -1 : 1
  const a = left.relativePath.toLowerCase()
  const b = right.relativePath.toLowerCase()
  if (a !== b) return a < b ? -1 : 1
  return left.relativePath < right.relativePath ? -1 : (left.relativePath > right.relativePath ? 1 : 0)
}

/** 把 glob 片段转换为正则表达式源码。 */
function globSource(pattern) {
  let output = ''
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        if (pattern[index + 2] === '/') {
          output += '(?:.*/)?'
          index += 2
        } else {
          output += '.*'
          index += 1
        }
      } else {
        output += '[^/]*'
      }
      continue
    }
    if (char === '?') {
      output += '[^/]'
      continue
    }
    if (char === '[') {
      const close = pattern.indexOf(']', index + 1)
      if (close > index + 1) {
        let content = pattern.slice(index + 1, close)
        if (content.startsWith('!')) content = `^${content.slice(1)}`
        output += `[${content.replace(/\\/gu, '\\\\')}]`
        index = close
        continue
      }
    }
    if (char === '\\' && index + 1 < pattern.length) {
      index += 1
      output += pattern[index].replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
      continue
    }
    output += char.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  }
  return output
}

/**
 * 解析一个 `.gitignore` 文件的内容为规则数组。
 * @param {string} content 文件内容。
 * @param {string} [base=''] 该 `.gitignore` 所在目录的工作区相对路径。
 * @returns {object[]} 规则数组。
 */
export function parseGitignore(content, base = '') {
  const rules = []
  for (const rawLine of String(content).replace(/^\uFEFF/u, '').split(/\r?\n/u)) {
    let line = rawLine
    if (line.length === 0) continue
    // 去掉未转义的尾部空格。
    while (line.endsWith(' ') && !line.endsWith('\\ ')) line = line.slice(0, -1)
    if (line.length === 0 || line.startsWith('#')) continue
    let negated = false
    if (line.startsWith('!')) {
      negated = true
      line = line.slice(1)
    } else if (line.startsWith('\\#') || line.startsWith('\\!')) {
      line = line.slice(1)
    }
    if (line.length === 0) continue
    let directoryOnly = false
    if (line.endsWith('/')) {
      directoryOnly = true
      line = line.replace(/\/+$/u, '')
    }
    let anchored = false
    if (line.startsWith('/')) {
      anchored = true
      line = line.replace(/^\/+/u, '')
    }
    if (line.length === 0) continue
    const matchBase = !anchored && !line.includes('/')
    let regex
    try {
      regex = new RegExp(`^${globSource(line)}$`, 'u')
    } catch {
      // 极少数非法字符类按字面量处理，不影响其他规则。
      regex = new RegExp(`^${line.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`, 'u')
    }
    rules.push({
      negated,
      directoryOnly,
      base: normalizeIndexPath(base) ?? '',
      matchBase,
      regex,
      pattern: line,
    })
  }
  return rules
}

/**
 * 按规则顺序判断路径是否被 `.gitignore` 忽略；后面的规则优先。
 * @param {string} relativePath 工作区相对路径。
 * @param {boolean} isDirectory 是否为目录。
 * @param {object[]} rules 已解析规则。
 * @returns {boolean} 是否忽略。
 */
export function isGitIgnored(relativePath, isDirectory, rules) {
  let ignored = false
  for (const rule of rules) {
    if (rule.directoryOnly && !isDirectory) continue
    let matched = false
    if (rule.matchBase) {
      const slash = relativePath.lastIndexOf('/')
      matched = rule.regex.test(relativePath.slice(slash + 1))
    } else {
      let relative = relativePath
      if (rule.base.length > 0) {
        if (!relative.startsWith(`${rule.base}/`)) continue
        relative = relative.slice(rule.base.length + 1)
      }
      matched = rule.regex.test(relative)
    }
    if (matched) ignored = !rule.negated
  }
  return ignored
}

/**
 * 发现可用的高速文件工具。先 PATH，再 DSH 随附的 Windows ripgrep，最后 fd。
 * @param {{ env?: Record<string, string | undefined>, execPath?: string, resourcesPath?: string }} [options] 选项。
 * @returns {{ kind: 'rg' | 'fd', command: string, label: string }[]} 候选工具。
 */
export function discoverFileTools(options = {}) {
  const env = options.env ?? process.env
  const candidates = [
    { kind: 'rg', command: 'rg', label: 'rg' },
  ]
  const seen = new Set(['rg'])
  const execPaths = [options.execPath ?? process.execPath, env.DSH_NODE_EXECUTABLE]
  const resourceRoots = [options.resourcesPath ?? process.resourcesPath]
  for (const executable of execPaths) {
    if (typeof executable !== 'string' || executable.length === 0) continue
    resourceRoots.push(path.join(path.dirname(executable), 'resources'))
  }
  for (const resources of resourceRoots) {
    if (typeof resources !== 'string' || resources.length === 0) continue
    const bundled = path.join(
      resources,
      'app.asar.unpacked',
      'dsh',
      'node_modules',
      '@vscode',
      'ripgrep-win32-x64',
      'bin',
      'rg.exe',
    )
    const key = bundled.toLowerCase()
    if (!seen.has(key) && existsSync(bundled)) {
      seen.add(key)
      candidates.push({ kind: 'rg', command: bundled, label: 'rg (bundled)' })
    }
  }
  candidates.push({ kind: 'fd', command: 'fd', label: 'fd' })
  candidates.push({ kind: 'fd', command: 'fdfind', label: 'fdfind' })
  return candidates
}

/** 转义传给 ripgrep/fd 的目录名 glob。 */
function escapeGlobName(name) {
  return name.replace(/[*?[\]{}]/gu, '\\$&')
}

/** 为高速工具生成参数。 */
function toolArguments(kind, ignoredDirectories) {
  if (kind === 'rg') {
    const args = [
      '--files',
      '--hidden',
      '--no-require-git',
      '--no-ignore-parent',
      '--no-config',
      '--no-messages',
      '--null',
    ]
    for (const name of ignoredDirectories) {
      const escaped = escapeGlobName(name)
      args.push('--glob', `!**/${escaped}/**`, '--glob', `!${escaped}/**`)
    }
    return args
  }
  const args = ['--type', 'file', '--hidden', '--no-require-git', '--print0', '--color', 'never']
  for (const name of ignoredDirectories) args.push('--exclude', name)
  return args
}

/** 构造中止错误。 */
function abortError(signal) {
  const error = new Error('路径索引构建已取消')
  error.name = 'AbortError'
  if (signal?.reason !== undefined) error.cause = signal.reason
  return error
}

/**
 * 创建路径索引服务。
 * @param {any} ctx Host 上下文。
 * @param {{
 *   ignoredDirectories?: unknown,
 *   cachePath?: string | null,
 *   maxFilesPerWorkspace?: number,
 *   maxTotalFiles?: number,
 *   fsImpl?: typeof fs,
 *   spawnImpl?: typeof spawn,
 *   toolCandidates?: { kind: 'rg' | 'fd', command: string, label: string }[],
 *   env?: Record<string, string | undefined>,
 *   cacheReadDelayMs?: number,
 * }} [options] 选项。
 * @returns {object} 路径索引服务。
 */
export function createPathIndexService(ctx, options = {}) {
  const fsImpl = options.fsImpl ?? fs
  const spawnImpl = options.spawnImpl ?? spawn
  const ignoredDirectories = normalizeIgnoredDirectories(options.ignoredDirectories)
  const ignoredKeys = new Set(ignoredDirectories.map(name => name.toLowerCase()))
  const maxFilesPerWorkspace = Number.isSafeInteger(options.maxFilesPerWorkspace) && options.maxFilesPerWorkspace > 0
    ? options.maxFilesPerWorkspace
    : DEFAULT_MAX_INDEX_FILES_PER_WORKSPACE
  const maxTotalFiles = Number.isSafeInteger(options.maxTotalFiles) && options.maxTotalFiles > 0
    ? options.maxTotalFiles
    : DEFAULT_MAX_INDEX_FILES_TOTAL
  const cachePath = options.cachePath === undefined ? defaultCachePath(options.env ?? process.env) : options.cachePath
  const toolCandidates = Array.isArray(options.toolCandidates)
    ? options.toolCandidates
    : discoverFileTools({ env: options.env ?? process.env })
  const cacheReadDelayMs = Number.isFinite(options.cacheReadDelayMs) && options.cacheReadDelayMs > 0
    ? options.cacheReadDelayMs
    : 0

  let disposed = false
  let cacheLoaded = false
  let cacheLoadPromise = null
  let rebuildPromise = null
  let buildAttempted = false
  let abortController = null
  let activeChild = null
  let lastBuildError = null
  let lastCacheError = null
  let persistChain = Promise.resolve()
  let persistSequence = 0
  let state = {
    revision: 0,
    generatedAt: null,
    files: [],
    workspaceStats: [],
  }

  function ensureNotDisposed() {
    if (disposed) throw new CodekitError('代码浏览插件已停用', 'index-disposed', 503)
  }

  /** 校验磁盘缓存并只保留四字段记录。 */
  function sanitizeCache(raw) {
    if (raw === null || typeof raw !== 'object' || raw.version !== PATH_INDEX_VERSION) return null
    const files = []
    const seen = new Set()
    if (Array.isArray(raw.files)) {
      for (const item of raw.files) {
        if (item === null || typeof item !== 'object') continue
        if (typeof item.workspaceId !== 'string' || typeof item.relativePath !== 'string') continue
        const relativePath = normalizeIndexPath(item.relativePath)
        if (relativePath === null || item.relativePath !== relativePath) continue
        const key = `${item.workspaceId}\u0000${relativePath}`
        if (seen.has(key)) continue
        seen.add(key)
        files.push(makeIndexEntry(item.workspaceId, relativePath))
      }
    }
    const workspaceStats = []
    if (Array.isArray(raw.workspaceStats)) {
      for (const stat of raw.workspaceStats) {
        if (stat === null || typeof stat !== 'object' || typeof stat.workspaceId !== 'string') continue
        workspaceStats.push({
          workspaceId: stat.workspaceId,
          count: Number.isFinite(stat.count) ? stat.count : 0,
          truncated: stat.truncated === true,
          generator: typeof stat.generator === 'string' ? stat.generator : 'unknown',
        })
      }
    }
    files.sort(compareEntries)
    if (files.length > maxTotalFiles) files.length = maxTotalFiles
    return {
      revision: Number.isSafeInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0,
      generatedAt: Number.isFinite(raw.generatedAt) ? raw.generatedAt : null,
      files,
      workspaceStats,
    }
  }

  function serializeState() {
    return JSON.stringify({
      version: PATH_INDEX_VERSION,
      revision: state.revision,
      generatedAt: state.generatedAt,
      files: state.files,
      workspaceStats: state.workspaceStats.map(stat => ({
        workspaceId: stat.workspaceId,
        count: stat.count,
        truncated: stat.truncated === true,
        generator: stat.generator,
      })),
    })
  }

  function persistCache() {
    if (typeof cachePath !== 'string' || cachePath.length === 0) return Promise.resolve()
    const payload = serializeState()
    const sequence = persistSequence + 1
    persistSequence = sequence
    persistChain = persistChain.catch(() => {}).then(async () => {
      if (disposed || sequence !== persistSequence) return
      const directory = path.dirname(cachePath)
      const temp = `${cachePath}.${process.pid}.${sequence}.tmp`
      try {
        await fsImpl.mkdir(directory, { recursive: true })
        await fsImpl.writeFile(temp, payload, 'utf8')
        await fsImpl.rename(temp, cachePath)
        lastCacheError = null
      } catch (error) {
        lastCacheError = error instanceof Error ? error.message : String(error)
        await Promise.resolve(fsImpl.rm?.(temp, { force: true })).catch(() => {})
      }
    })
    return persistChain
  }

  function loadCache() {
    if (cacheLoaded) return Promise.resolve()
    if (cacheLoadPromise !== null) return cacheLoadPromise
    cacheLoadPromise = (async () => {
      if (typeof cachePath !== 'string' || cachePath.length === 0) {
        cacheLoaded = true
        return
      }
      try {
        if (cacheReadDelayMs > 0) await new Promise(resolve => setTimeout(resolve, cacheReadDelayMs))
        const text = await fsImpl.readFile(cachePath, 'utf8')
        const loaded = sanitizeCache(JSON.parse(text))
        if (loaded !== null) state = loaded
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          lastCacheError = error instanceof Error ? error.message : String(error)
        }
      } finally {
        cacheLoaded = true
        cacheLoadPromise = null
      }
    })()
    return cacheLoadPromise
  }

  function makeSnapshot(includeFiles = true) {
    const snapshot = {
      revision: state.revision,
      generatedAt: state.generatedAt,
      building: rebuildPromise !== null,
      files: includeFiles ? state.files : [],
      stats: {
        total: state.files.length,
        maxFilesPerWorkspace,
        maxTotalFiles,
        truncatedWorkspaces: state.workspaceStats.filter(stat => stat.truncated).map(stat => stat.workspaceId),
        workspaceErrors: state.workspaceStats
          .filter(stat => typeof stat.error === 'string' && stat.error.length > 0)
          .map(stat => ({ workspaceId: stat.workspaceId, message: stat.error })),
      },
      error: lastBuildError,
      cacheError: lastCacheError,
    }
    if (!includeFiles) snapshot.filesOmitted = true
    return snapshot
  }

  /** 执行一次高速工具扫描，按需读取 NUL 分隔输出并严格限制条数。 */
  function runFilesTool(candidate, cwd, workspaceId, limit, signal) {
    return new Promise(resolve => {
      if (signal.aborted) {
        resolve({ error: abortError(signal) })
        return
      }
      const args = toolArguments(candidate.kind, ignoredDirectories)
      let child
      try {
        child = spawnImpl(candidate.command, args, {
          cwd,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (error) {
        if (error?.code === 'ENOENT') resolve({ unavailable: true })
        else resolve({ error })
        return
      }
      activeChild = child
      let settled = false
      let stopped = false
      let rawBytes = 0
      let truncated = false
      let pending = ''
      let stderr = ''
      const entries = []
      const decoder = new StringDecoder('utf8')

      const cleanup = () => {
        signal.removeEventListener('abort', onAbort)
        if (activeChild === child) activeChild = null
      }
      const finish = result => {
        if (settled) return
        settled = true
        cleanup()
        resolve(result)
      }
      const stopChild = () => {
        stopped = true
        try { child.kill() } catch { /* 子进程可能已经退出。 */ }
      }
      const consume = raw => {
        if (stopped || raw.length === 0) return
        const relativePath = normalizeIndexPath(raw)
        if (relativePath === null || hasIgnoredSegment(relativePath, ignoredKeys)) return
        if (entries.length >= limit) {
          truncated = true
          stopChild()
          return
        }
        entries.push({
          workspaceId,
          relativePath,
          fileName: relativePath.slice(relativePath.lastIndexOf('/') + 1),
          lowerFileName: relativePath.slice(relativePath.lastIndexOf('/') + 1).toLowerCase(),
        })
      }
      const onAbort = () => stopChild()
      signal.addEventListener('abort', onAbort, { once: true })
      child.once('error', error => {
        if (error?.code === 'ENOENT') finish({ unavailable: true })
        else finish({ error, entries, truncated, generator: candidate.label })
      })
      child.stderr?.on('data', chunk => {
        if (stderr.length < 2048) stderr += chunk.toString('utf8')
      })
      child.stdout?.on('data', chunk => {
        rawBytes += chunk.length
        if (rawBytes > MAX_TOOL_OUTPUT_BYTES) {
          truncated = true
          stopChild()
          return
        }
        pending += decoder.write(chunk)
        if (!pending.includes('\u0000')) return
        const parts = pending.split('\u0000')
        pending = parts.pop() ?? ''
        for (const part of parts) {
          consume(part)
          if (stopped) break
        }
      })
      child.once('close', (code, closeSignal) => {
        pending += decoder.end()
        if (pending.length > 0) consume(pending)
        if (signal.aborted) {
          finish({ error: abortError(signal) })
          return
        }
        if (truncated || stopped || code === 0 || code === 1 || entries.length > 0) {
          entries.sort(compareEntries)
          finish({ entries, truncated, generator: candidate.label })
          return
        }
        const detail = stderr.trim().split(/\r?\n/u)[0] || `退出码 ${String(code ?? closeSignal)}`
        finish({ error: new Error(`${candidate.label} 扫描失败：${detail}`) })
      })
    })
  }

  /** 轻量异步遍历器：跳过默认忽略目录、软链接与 `.gitignore` 命中的路径。 */
  async function scanWithTraversal(root, workspaceId, limit, signal) {
    const entries = []
    let truncated = false
    const stack = [{ relative: '', rules: [] }]
    const readIgnore = async relativePath => {
      try {
        const content = await fsImpl.readFile(path.join(root, ...relativePath.split('/').filter(Boolean), '.gitignore'), 'utf8')
        return parseGitignore(content, relativePath)
      } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return []
        throw error
      }
    }
    while (stack.length > 0) {
      if (signal.aborted) throw abortError(signal)
      const current = stack.pop()
      const absolute = current.relative === ''
        ? root
        : path.join(root, ...current.relative.split('/'))
      const localRules = await readIgnore(current.relative)
      const rules = localRules.length > 0 ? [...current.rules, ...localRules] : current.rules
      let dirents
      try {
        dirents = await fsImpl.readdir(absolute, { withFileTypes: true })
      } catch (error) {
        if (current.relative === '' || error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'ENOENT') {
          if (current.relative === '') throw error
          continue
        }
        throw error
      }
      const childDirectories = []
      for (const dirent of dirents) {
        const relativePath = current.relative === '' ? dirent.name : `${current.relative}/${dirent.name}`
        if (dirent.isDirectory()) {
          if (ignoredKeys.has(dirent.name.toLowerCase())) continue
          if (isGitIgnored(relativePath, true, rules)) continue
          childDirectories.push({ relative: relativePath, rules })
          continue
        }
        if (!dirent.isFile()) continue
        if (isGitIgnored(relativePath, false, rules)) continue
        if (entries.length >= limit) {
          truncated = true
          stack.length = 0
          break
        }
        entries.push(makeIndexEntry(workspaceId, relativePath))
      }
      if (truncated) break
      for (let index = childDirectories.length - 1; index >= 0; index -= 1) stack.push(childDirectories[index])
    }
    entries.sort(compareEntries)
    return { entries, truncated, generator: 'traversal' }
  }

  /** 扫描单工作区：工具可用则优先工具，否则回退遍历器。 */
  async function scanWorkspace(workspace, signal, limit) {
    let root
    try {
      root = await fsImpl.realpath(workspace.path)
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
    const toolErrors = []
    for (const candidate of toolCandidates) {
      if (signal.aborted) throw abortError(signal)
      const result = await runFilesTool(candidate, root, workspace.id, limit, signal)
      if (result.unavailable === true) continue
      if (result.error !== undefined) {
        toolErrors.push(result.error instanceof Error ? result.error.message : String(result.error))
        continue
      }
      return result
    }
    try {
      return await scanWithTraversal(root, workspace.id, limit, signal)
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted) throw error
      const message = error instanceof Error ? error.message : String(error)
      return { error: toolErrors.length > 0 ? `${toolErrors[0]}；回退遍历失败：${message}` : message }
    }
  }

  async function buildIndex(signal) {
    const workspaces = listRegisteredWorkspaces(ctx)
    const previousByWorkspace = new Map()
    for (const entry of state.files) {
      let bucket = previousByWorkspace.get(entry.workspaceId)
      if (bucket === undefined) {
        bucket = []
        previousByWorkspace.set(entry.workspaceId, bucket)
      }
      bucket.push(entry)
    }
    const files = []
    const workspaceStats = []
    for (const workspace of workspaces) {
      if (signal.aborted) throw abortError(signal)
      const remaining = maxTotalFiles - files.length
      if (remaining <= 0) {
        workspaceStats.push({
          workspaceId: workspace.id,
          count: 0,
          truncated: true,
          generator: 'total-limit',
        })
        continue
      }
      const limit = Math.min(maxFilesPerWorkspace, remaining)
      const result = await scanWorkspace(workspace, signal, limit)
      if (signal.aborted) throw abortError(signal)
      if (result.error !== undefined) {
        const preservedAll = previousByWorkspace.get(workspace.id) ?? []
        const preserved = preservedAll.slice(0, Math.max(0, maxTotalFiles - files.length))
        files.push(...preserved)
        workspaceStats.push({
          workspaceId: workspace.id,
          count: preserved.length,
          truncated: preserved.length < preservedAll.length,
          generator: 'preserved',
          error: result.error instanceof Error ? result.error.message : String(result.error),
        })
      } else {
        files.push(...result.entries)
        workspaceStats.push({
          workspaceId: workspace.id,
          count: result.entries.length,
          truncated: result.truncated === true,
          generator: result.generator,
        })
      }
      // 让出事件循环，避免多工作区大量字符串排序期间阻塞 HTTP。
      await new Promise(resolve => setImmediate(resolve))
    }
    files.sort(compareEntries)
    return { files, workspaceStats }
  }

  function queueRebuild() {
    if (rebuildPromise !== null) return rebuildPromise
    ensureNotDisposed()
    const controller = new AbortController()
    abortController = controller
    const promise = (async () => {
      try {
        lastBuildError = null
        const built = await buildIndex(controller.signal)
        if (disposed || controller.signal.aborted) return makeSnapshot()
        state = {
          revision: state.revision + 1,
          generatedAt: Date.now(),
          files: built.files,
          workspaceStats: built.workspaceStats,
        }
        await persistCache()
      } catch (error) {
        if (!disposed && error?.name !== 'AbortError') {
          lastBuildError = error instanceof Error ? error.message : String(error)
        }
      }
      return makeSnapshot()
    })()
    let tracked = null
    tracked = promise.finally(() => {
      if (rebuildPromise === tracked) rebuildPromise = null
      if (abortController === controller) abortController = null
    })
    rebuildPromise = tracked
    return rebuildPromise
  }

  /**
   * 读取缓存并返回当前快照；首次调用会静默启动后台重建。
   * @returns {Promise<object>} 索引快照。
   */
  async function getSnapshot(options = {}) {
    ensureNotDisposed()
    await loadCache()
    ensureNotDisposed()
    if (!buildAttempted) {
      buildAttempted = true
      queueRebuild().catch(() => {})
    }
    return makeSnapshot(options?.includeFiles !== false)
  }

  /**
   * 手动刷新：等待当前重建或启动新重建，完成后返回新快照。
   * @returns {Promise<object>} 索引快照。
   */
  async function refresh() {
    ensureNotDisposed()
    await loadCache()
    ensureNotDisposed()
    buildAttempted = true
    await queueRebuild()
    return makeSnapshot()
  }

  /** 等待在途重建，避免局部增删改写覆盖刚完成的扫描结果。 */
  async function settleRebuild() {
    if (rebuildPromise !== null) await rebuildPromise.catch(() => {})
  }

  async function addFile(workspaceId, relativePath) {
    ensureNotDisposed()
    await loadCache()
    await settleRebuild()
    ensureNotDisposed()
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) throw new CodekitError('缺少工作区标识', 'workspace-required', 400)
    const normalized = normalizeIndexPath(relativePath)
    if (normalized === null) throw new CodekitError('路径不是有效的工作区相对路径', 'invalid-path', 400)
    const key = `${workspaceId}\u0000${normalized}`
    const already = state.files.some(entry => `${entry.workspaceId}\u0000${entry.relativePath}` === key)
    if (!already) {
      if (!listRegisteredWorkspaces(ctx).some(workspace => workspace.id === workspaceId)) return false
      if (hasIgnoredSegment(normalized, ignoredKeys)) return false
      const workspaceCount = state.files.filter(entry => entry.workspaceId === workspaceId).length
      if (workspaceCount >= maxFilesPerWorkspace || state.files.length >= maxTotalFiles) return false
      state.files = [...state.files, makeIndexEntry(workspaceId, normalized)].sort(compareEntries)
      state.revision += 1
      state.generatedAt = Date.now()
      await persistCache()
    }
    return true
  }

  async function removeFile(workspaceId, relativePath) {
    ensureNotDisposed()
    await loadCache()
    await settleRebuild()
    ensureNotDisposed()
    const normalized = normalizeIndexPath(relativePath)
    if (normalized === null || typeof workspaceId !== 'string') return false
    const next = state.files.filter(entry => !(entry.workspaceId === workspaceId && entry.relativePath === normalized))
    if (next.length === state.files.length) return false
    state.files = next
    state.revision += 1
    state.generatedAt = Date.now()
    await persistCache()
    return true
  }

  async function renameFile(workspaceId, oldPath, newPath) {
    ensureNotDisposed()
    await loadCache()
    await settleRebuild()
    ensureNotDisposed()
    const oldNormalized = normalizeIndexPath(oldPath)
    const newNormalized = normalizeIndexPath(newPath)
    if (typeof workspaceId !== 'string' || oldNormalized === null || newNormalized === null) {
      throw new CodekitError('路径不是有效的工作区相对路径', 'invalid-path', 400)
    }
    const oldKey = `${workspaceId}\u0000${oldNormalized}`
    const found = state.files.some(entry => `${entry.workspaceId}\u0000${entry.relativePath}` === oldKey)
    if (!found) return false
    if (oldNormalized === newNormalized) return true
    if (!listRegisteredWorkspaces(ctx).some(workspace => workspace.id === workspaceId)) return false
    if (hasIgnoredSegment(newNormalized, ignoredKeys)) return false
    const next = state.files.filter(entry => `${entry.workspaceId}\u0000${entry.relativePath}` !== oldKey)
    const newKey = `${workspaceId}\u0000${newNormalized}`
    for (let index = next.length - 1; index >= 0; index -= 1) {
      if (`${next[index].workspaceId}\u0000${next[index].relativePath}` === newKey) next.splice(index, 1)
    }
    if (!next.some(entry => `${entry.workspaceId}\u0000${entry.relativePath}` === newKey)) {
      const workspaceCount = next.filter(entry => entry.workspaceId === workspaceId).length
      if (workspaceCount >= maxFilesPerWorkspace || next.length >= maxTotalFiles) return false
      next.push(makeIndexEntry(workspaceId, newNormalized))
    }
    next.sort(compareEntries)
    state.files = next
    state.revision += 1
    state.generatedAt = Date.now()
    await persistCache()
    return true
  }

  /**
   * 删除文件或目录对应的全部索引条目（目录按路径前缀匹配）。
   * @param {string} workspaceId 工作区 id。
   * @param {string} relativePath 工作区相对路径（文件或目录）。
   * @returns {Promise<boolean>} 是否移除了条目。
   */
  async function removePath(workspaceId, relativePath) {
    ensureNotDisposed()
    await loadCache()
    await settleRebuild()
    ensureNotDisposed()
    const normalized = normalizeIndexPath(relativePath)
    if (typeof workspaceId !== 'string' || normalized === null) return false
    const prefix = `${normalized}/`
    const next = state.files.filter(entry => !(entry.workspaceId === workspaceId
      && (entry.relativePath === normalized || entry.relativePath.startsWith(prefix))))
    if (next.length === state.files.length) return false
    state.files = next
    state.revision += 1
    state.generatedAt = Date.now()
    await persistCache()
    return true
  }

  /**
   * 重命名文件或目录：文件更新单条，目录按相对路径前缀迁移全部条目。
   * 迁移后落入忽略目录的条目会自动从索引移除；仍受全局上限约束。
   * @param {string} workspaceId 工作区 id。
   * @param {string} oldPath 旧工作区相对路径。
   * @param {string} newPath 新工作区相对路径。
   * @returns {Promise<boolean>} 是否有条目发生变化。
   */
  async function renamePath(workspaceId, oldPath, newPath) {
    ensureNotDisposed()
    await loadCache()
    await settleRebuild()
    ensureNotDisposed()
    const oldNormalized = normalizeIndexPath(oldPath)
    const newNormalized = normalizeIndexPath(newPath)
    if (typeof workspaceId !== 'string' || oldNormalized === null || newNormalized === null) {
      throw new CodekitError('路径不是有效的工作区相对路径', 'invalid-path', 400)
    }
    if (oldNormalized === newNormalized) return true
    if (!listRegisteredWorkspaces(ctx).some(workspace => workspace.id === workspaceId)) return false
    if (hasIgnoredSegment(newNormalized, ignoredKeys)) {
      return removePath(workspaceId, oldNormalized)
    }
    const oldPrefix = `${oldNormalized}/`
    const targets = state.files.filter(entry => entry.workspaceId === workspaceId
      && (entry.relativePath === oldNormalized || entry.relativePath.startsWith(oldPrefix)))
    if (targets.length === 0) return false
    const targetKeys = new Set(targets.map(entry => `${entry.workspaceId}\u0000${entry.relativePath}`))
    let next = state.files.filter(entry => !targetKeys.has(`${entry.workspaceId}\u0000${entry.relativePath}`))
    let changed = false
    for (const entry of targets) {
      const suffix = entry.relativePath.slice(oldNormalized.length)
      const renamed = `${newNormalized}${suffix}`
      if (hasIgnoredSegment(renamed, ignoredKeys)) {
        changed = true
        continue
      }
      const newKey = `${workspaceId}\u0000${renamed}`
      const duplicate = next.findIndex(item => `${item.workspaceId}\u0000${item.relativePath}` === newKey)
      if (duplicate >= 0) next.splice(duplicate, 1)
      next.push(makeIndexEntry(workspaceId, renamed))
      changed = true
    }
    if (!changed) return false
    if (next.length > maxTotalFiles) {
      next = next.slice(0, maxTotalFiles)
    }
    next.sort(compareEntries)
    state.files = next
    state.revision += 1
    state.generatedAt = Date.now()
    await persistCache()
    return true
  }

  function dispose() {
    if (disposed) return
    disposed = true
    if (abortController !== null) abortController.abort()
    if (activeChild !== null) {
      try { activeChild.kill() } catch { /* 忽略已退出子进程。 */ }
    }
    activeChild = null
    state.files = []
    state.workspaceStats = []
  }

  return {
    getSnapshot,
    refresh,
    addFile,
    removeFile,
    renameFile,
    removePath,
    renamePath,
    dispose,
    cachePath,
    maxFilesPerWorkspace,
  }
}
