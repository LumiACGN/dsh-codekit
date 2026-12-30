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
import crypto from 'node:crypto'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'

import { CodekitError, escapeGlobName, resolveCommandOnPath } from './fs-utils.js'
import { compileGlobMatcher } from './search-core.js'
import { normalizeIgnoredDirectories } from './tree.js'
import { pathKey, resolveSessionWorkspace } from './workspaces.js'

/** 缓存格式版本；结构变化时使旧缓存自然失效。 */
export const PATH_INDEX_VERSION = 2

/** 单工作区默认文件数上限。 */
export const DEFAULT_MAX_INDEX_FILES_PER_WORKSPACE = 50_000

/** 单工作区索引默认总上限（与单工作区上限一致）。 */
export const DEFAULT_MAX_INDEX_FILES_TOTAL = 50_000

/** 读取工具输出时的保护上限，避免异常工具配置耗尽内存。 */
const MAX_TOOL_OUTPUT_BYTES = 32 * 1024 * 1024

/**
 * 默认缓存文件路径：优先 `DSH_PROFILE_DIR/cache/dsh-codekit`。
 * @param {Record<string, string | undefined>} [env] 环境变量。
 * @param {string} [home] 用户主目录。
 * @param {string[]} [argv] 进程参数；宿主进程会以位置参数携带 profile 目录。
 * @returns {string} JSON 缓存路径。
 */
export function defaultCacheDir(env = process.env, home = os.homedir(), argv = process.argv) {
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
  return path.join(cacheRoot, 'dsh-codekit')
}

export function defaultCachePath(env = process.env, home = os.homedir(), argv = process.argv) {
  return path.join(defaultCacheDir(env, home, argv), 'path-index.v2.json')
}

export function workspaceCachePath(baseCachePath, workspacePath) {
  if (typeof baseCachePath !== 'string' || baseCachePath.length === 0) return null
  const hash = crypto.createHash('sha256').update(pathKey(workspacePath)).digest('hex').slice(0, 16)
  if (baseCachePath.endsWith('.json')) {
    return `${baseCachePath.slice(0, -5)}.${hash}.json`
  }
  return path.join(baseCachePath, `path-index.v2.${hash}.json`)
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

/**
 * 解析一个 `.gitignore` 文件的内容为规则数组。
 * @param {string} content 文件内容。
 * @param {string} [base=''] 该 `.gitignore` 所在目录的工作区相对路径。
 * @returns {object[]} 规则数组。
 */
const MAX_GITIGNORE_BYTES = 256 * 1024
const MAX_GITIGNORE_LINES = 2000

export function parseGitignore(content, base = '') {
  const rules = []
  const lines = String(content).replace(/^\uFEFF/u, '').split(/\r?\n/u)
  const cap = Math.min(lines.length, MAX_GITIGNORE_LINES)
  for (let i = 0; i < cap; i += 1) {
    let line = lines[i]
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
    const match = compileGlobMatcher(line)
    rules.push({
      negated,
      directoryOnly,
      base: normalizeIndexPath(base) ?? '',
      matchBase,
      match,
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
      const baseName = relativePath.slice(slash + 1)
      matched = typeof rule.match === 'function' ? rule.match(baseName) : rule.regex.test(baseName)
    } else {
      let relative = relativePath
      if (rule.base.length > 0) {
        if (!relative.startsWith(`${rule.base}/`)) continue
        relative = relative.slice(rule.base.length + 1)
      }
      matched = typeof rule.match === 'function' ? rule.match(relative) : rule.regex.test(relative)
    }
    if (matched) ignored = !rule.negated
  }
  return ignored
}

/**
 * 发现可用的高速文件工具。优先 DSH 随附的绝对路径 ripgrep，再按绝对 PATH 解析 rg / fd。
 * 严禁在 Windows 下返回裸命令名，防止 uv_spawn 从不受信任的 cwd 劫持执行恶意二进制。
 * @param {{ env?: Record<string, string | undefined>, execPath?: string, resourcesPath?: string }} [options] 选项。
 * @returns {{ kind: 'rg' | 'fd', command: string, label: string }[]} 候选工具。
 */
export function discoverFileTools(options = {}) {
  const env = options.env ?? process.env
  const candidates = []
  const seen = new Set()
  const addCandidate = (kind, command, label) => {
    if (typeof command !== 'string' || command.length === 0) return
    const key = command.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    candidates.push({ kind, command, label })
  }
  const execPaths = [options.execPath ?? process.execPath, env.DSH_NODE_EXECUTABLE]
  const resourceRoots = [options.resourcesPath ?? process.resourcesPath]
  for (const executable of execPaths) {
    if (typeof executable !== 'string' || executable.length === 0) continue
    resourceRoots.push(path.join(path.dirname(executable), 'resources'))
  }
  const rgBinary = process.platform === 'win32' ? 'rg.exe' : 'rg'
  const platformPackages = [`ripgrep-${process.platform}-${process.arch}`]
  if (process.arch !== 'x64') platformPackages.push(`ripgrep-${process.platform}-x64`)
  for (const resources of resourceRoots) {
    if (typeof resources !== 'string' || resources.length === 0) continue
    for (const pkgName of platformPackages) {
      const bundled = path.join(
        resources,
        'app.asar.unpacked',
        'dsh',
        'node_modules',
        '@vscode',
        pkgName,
        'bin',
        rgBinary,
      )
      if (existsSync(bundled)) addCandidate('rg', bundled, 'rg (bundled)')
    }
  }
  const pathRg = resolveCommandOnPath('rg', { env, platform: process.platform })
  if (pathRg !== null) addCandidate('rg', pathRg, 'rg')
  const pathFd = resolveCommandOnPath('fd', { env, platform: process.platform })
  if (pathFd !== null) addCandidate('fd', pathFd, 'fd')
  const pathFdFind = resolveCommandOnPath('fdfind', { env, platform: process.platform })
  if (pathFdFind !== null) addCandidate('fd', pathFdFind, 'fdfind')
  return candidates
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
  for (const name of ignoredDirectories) args.push(`--exclude=${escapeGlobName(name)}`)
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
  const baseCachePath = options.cachePath === undefined ? defaultCachePath(options.env ?? process.env) : options.cachePath
  const toolCandidates = Array.isArray(options.toolCandidates)
    ? options.toolCandidates
    : discoverFileTools({ env: options.env ?? process.env })
  const cacheReadDelayMs = Number.isFinite(options.cacheReadDelayMs) && options.cacheReadDelayMs > 0
    ? options.cacheReadDelayMs
    : 0

  let disposed = false
  let activeWorkspace = null
  let activeWorkspaceKey = null
  let activeCachePath = null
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
  let state = emptyState()

  function emptyState() {
    return {
      revision: 0,
      generatedAt: null,
      files: [],
      workspaceStats: [],
    }
  }

  function ensureNotDisposed() {
    if (disposed) throw new CodekitError('代码工作台插件已停用', 'index-disposed', 503)
  }

  function abortInFlight() {
    if (abortController !== null) {
      abortController.abort()
      abortController = null
    }
    if (activeChild !== null) {
      try { activeChild.kill() } catch { /* 忽略已退出子进程。 */ }
      activeChild = null
    }
    rebuildPromise = null
  }

  /** 主动逐出内存中当前工作区的路径索引，并中止任何后台扫描子进程。 */
  function evict(expectedWorkspaceId = null) {
    if (typeof expectedWorkspaceId === 'string' && expectedWorkspaceId.length > 0
      && activeWorkspace !== null && activeWorkspace.id !== expectedWorkspaceId) {
      return false
    }
    abortInFlight()
    activeWorkspace = null
    activeWorkspaceKey = null
    activeCachePath = null
    cacheLoaded = false
    cacheLoadPromise = null
    buildAttempted = false
    lastBuildError = null
    lastCacheError = null
    state = emptyState()
    return true
  }

  function selectWorkspace(workspace) {
    if (workspace === null) {
      evict()
      return false
    }
    const nextKey = pathKey(workspace.path)
    if (activeWorkspaceKey === nextKey) {
      activeWorkspace = workspace
      return false
    }
    // 切换工作区：立即终止旧工作区扫描、清空内存索引，并切换到目标工作区独立缓存文件。
    abortInFlight()
    activeWorkspace = workspace
    activeWorkspaceKey = nextKey
    activeCachePath = workspaceCachePath(baseCachePath, workspace.path)
    cacheLoaded = false
    cacheLoadPromise = null
    buildAttempted = false
    lastBuildError = null
    lastCacheError = null
    state = emptyState()
    return true
  }

  /** 校验磁盘缓存并只保留当前工作区的四字段记录。 */
  function sanitizeCache(raw) {
    if (raw === null || typeof raw !== 'object' || raw.version !== PATH_INDEX_VERSION) return null
    if (activeWorkspaceKey !== null && typeof raw.workspaceKey === 'string' && raw.workspaceKey !== activeWorkspaceKey) {
      return null
    }
    const files = []
    const seen = new Set()
    const targetWorkspaceId = activeWorkspace?.id ?? ''
    if (Array.isArray(raw.files)) {
      for (const item of raw.files) {
        if (item === null || typeof item !== 'object') continue
        if (typeof item.relativePath !== 'string') continue
        const wsId = targetWorkspaceId || (typeof item.workspaceId === 'string' ? item.workspaceId : '')
        if (wsId === '') continue
        const relativePath = normalizeIndexPath(item.relativePath)
        if (relativePath === null || item.relativePath !== relativePath) continue
        const key = `${wsId}\u0000${relativePath}`
        if (seen.has(key)) continue
        seen.add(key)
        files.push(makeIndexEntry(wsId, relativePath))
      }
    }
    const workspaceStats = []
    if (Array.isArray(raw.workspaceStats)) {
      for (const stat of raw.workspaceStats) {
        if (stat === null || typeof stat !== 'object') continue
        workspaceStats.push({
          workspaceId: targetWorkspaceId || String(stat.workspaceId ?? ''),
          count: Number.isFinite(stat.count) ? stat.count : 0,
          truncated: stat.truncated === true,
          generator: typeof stat.generator === 'string' ? stat.generator : 'unknown',
        })
      }
    }
    files.sort(compareEntries)
    if (files.length > maxFilesPerWorkspace) files.length = maxFilesPerWorkspace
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
      workspaceKey: activeWorkspaceKey,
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
    const targetPath = activeCachePath
    if (typeof targetPath !== 'string' || targetPath.length === 0) return Promise.resolve()
    const payload = serializeState()
    const expectedKey = activeWorkspaceKey
    const sequence = persistSequence + 1
    persistSequence = sequence
    persistChain = persistChain.catch(() => {}).then(async () => {
      if (disposed || sequence !== persistSequence || activeWorkspaceKey !== expectedKey) return
      const directory = path.dirname(targetPath)
      const temp = `${targetPath}.${process.pid}.${sequence}.tmp`
      try {
        await fsImpl.mkdir(directory, { recursive: true })
        await fsImpl.writeFile(temp, payload, 'utf8')
        await fsImpl.rename(temp, targetPath)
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
    const targetPath = activeCachePath
    const expectedKey = activeWorkspaceKey
    cacheLoadPromise = (async () => {
      if (typeof targetPath !== 'string' || targetPath.length === 0) {
        cacheLoaded = true
        return
      }
      try {
        if (cacheReadDelayMs > 0) await new Promise(resolve => setTimeout(resolve, cacheReadDelayMs))
        const text = await fsImpl.readFile(targetPath, 'utf8')
        if (disposed || activeWorkspaceKey !== expectedKey) return
        const loaded = sanitizeCache(JSON.parse(text))
        if (loaded !== null) state = loaded
      } catch (error) {
        if (error?.code !== 'ENOENT' && activeWorkspaceKey === expectedKey) {
          lastCacheError = error instanceof Error ? error.message : String(error)
        }
      } finally {
        if (activeWorkspaceKey === expectedKey) {
          cacheLoaded = true
          cacheLoadPromise = null
        }
      }
    })()
    return cacheLoadPromise
  }

  function makeSnapshot(includeFiles = true, unchanged = false) {
    if (activeWorkspace === null) {
      return {
        bound: false,
        workspaceId: null,
        revision: 0,
        generatedAt: null,
        building: false,
        files: [],
        filesOmitted: true,
        stats: {
          total: 0,
          maxFilesPerWorkspace,
          maxTotalFiles,
          truncatedWorkspaces: [],
          workspaceErrors: [],
        },
        error: null,
        cacheError: null,
      }
    }
    const omit = !includeFiles || unchanged
    const snapshot = {
      bound: true,
      workspaceId: activeWorkspace.id,
      revision: state.revision,
      generatedAt: state.generatedAt,
      building: rebuildPromise !== null,
      files: omit ? [] : state.files,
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
    if (omit) snapshot.filesOmitted = true
    if (unchanged) snapshot.unchanged = true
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
      const ignorePath = path.join(root, ...relativePath.split('/').filter(Boolean), '.gitignore')
      try {
        const stats = await fsImpl.lstat(ignorePath)
        if (!stats.isFile() || stats.isSymbolicLink() || stats.size > MAX_GITIGNORE_BYTES) return []
        const content = await fsImpl.readFile(ignorePath, 'utf8')
        return parseGitignore(content, relativePath)
      } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR' || error?.code === 'EISDIR'
          || error?.code === 'EACCES' || error?.code === 'EPERM') {
          return []
        }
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

  async function buildIndex(workspace, signal) {
    if (workspace === null) return { files: [], workspaceStats: [] }
    const limit = Math.min(maxFilesPerWorkspace, maxTotalFiles)
    const result = await scanWorkspace(workspace, signal, limit)
    if (signal.aborted) throw abortError(signal)
    if (result.error !== undefined) {
      const preserved = state.files.filter(entry => entry.workspaceId === workspace.id).slice(0, limit)
      return {
        files: preserved,
        workspaceStats: [{
          workspaceId: workspace.id,
          count: preserved.length,
          truncated: false,
          generator: 'preserved',
          error: result.error instanceof Error ? result.error.message : String(result.error),
        }],
      }
    }
    return {
      files: result.entries,
      workspaceStats: [{
        workspaceId: workspace.id,
        count: result.entries.length,
        truncated: result.truncated === true,
        generator: result.generator,
      }],
    }
  }

  function queueRebuild() {
    if (rebuildPromise !== null) return rebuildPromise
    if (activeWorkspace === null) return Promise.resolve(makeSnapshot(false))
    ensureNotDisposed()
    const targetWorkspace = activeWorkspace
    const targetKey = activeWorkspaceKey
    const controller = new AbortController()
    abortController = controller
    const promise = (async () => {
      try {
        lastBuildError = null
        const built = await buildIndex(targetWorkspace, controller.signal)
        if (disposed || controller.signal.aborted || activeWorkspaceKey !== targetKey) return makeSnapshot()
        state = {
          revision: state.revision + 1,
          generatedAt: Date.now(),
          files: built.files,
          workspaceStats: built.workspaceStats,
        }
        await persistCache()
      } catch (error) {
        if (!disposed && error?.name !== 'AbortError' && activeWorkspaceKey === targetKey) {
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
   * 读取当前对话绑定工作区的缓存并返回快照；首次调用会静默启动后台重建。
   * 切换到新工作区时会立即中止旧扫描、逐出旧内存索引。
   * @returns {Promise<object>} 索引快照。
   */
  async function getSnapshot(options = {}) {
    ensureNotDisposed()
    const workspace = await resolveSessionWorkspace(ctx, options)
    ensureNotDisposed()
    selectWorkspace(workspace)
    if (workspace === null) return makeSnapshot(false)
    const expectedKey = pathKey(workspace.path)
    await loadCache()
    ensureNotDisposed()
    if (activeWorkspaceKey !== expectedKey) return makeSnapshot(false)
    if (!buildAttempted) {
      buildAttempted = true
      queueRebuild().catch(() => {})
    }
    const unchanged = Number.isSafeInteger(options?.sinceRevision)
      && options.sinceRevision === state.revision
      && (typeof options?.workspaceId !== 'string' || options.workspaceId === workspace.id)
    return makeSnapshot(options?.includeFiles !== false, unchanged)
  }

  /**
   * 手动刷新当前工作区索引：等待当前重建或启动新重建，完成后返回新快照。
   * @returns {Promise<object>} 索引快照。
   */
  async function refresh(options = {}) {
    ensureNotDisposed()
    const workspace = await resolveSessionWorkspace(ctx, options)
    ensureNotDisposed()
    selectWorkspace(workspace)
    if (workspace === null) return makeSnapshot(false)
    const expectedKey = pathKey(workspace.path)
    await loadCache()
    ensureNotDisposed()
    if (activeWorkspaceKey !== expectedKey) return makeSnapshot(false)
    buildAttempted = true
    await queueRebuild()
    if (activeWorkspaceKey !== expectedKey) return makeSnapshot(false)
    return makeSnapshot()
  }

  /** 等待在途重建，避免局部增删改写覆盖刚完成的扫描结果。 */
  async function settleRebuild() {
    if (rebuildPromise !== null) await rebuildPromise.catch(() => {})
  }

  async function resolveMutationWorkspace(scopeOrId) {
    const scope = scopeOrId !== null && typeof scopeOrId === 'object'
      ? scopeOrId
      : { workspaceId: scopeOrId }
    const workspace = await resolveSessionWorkspace(ctx, scope)
    if (workspace === null) return null
    if (activeWorkspaceKey === null || pathKey(workspace.path) !== activeWorkspaceKey) return null
    return workspace
  }

  async function addFile(scopeOrId, relativePath) {
    ensureNotDisposed()
    const workspace = await resolveMutationWorkspace(scopeOrId)
    if (workspace === null) return false
    await loadCache()
    await settleRebuild()
    ensureNotDisposed()
    if (activeWorkspace === null || activeWorkspace.id !== workspace.id) return false
    const normalized = normalizeIndexPath(relativePath)
    if (normalized === null) throw new CodekitError('路径不是有效的工作区相对路径', 'invalid-path', 400)
    const key = `${workspace.id}\u0000${normalized}`
    const already = state.files.some(entry => `${entry.workspaceId}\u0000${entry.relativePath}` === key)
    if (!already) {
      if (hasIgnoredSegment(normalized, ignoredKeys)) return false
      if (state.files.length >= maxFilesPerWorkspace || state.files.length >= maxTotalFiles) return false
      const entry = makeIndexEntry(workspace.id, normalized)
      let low = 0
      let high = state.files.length
      while (low < high) {
        const mid = (low + high) >>> 1
        if (compareEntries(state.files[mid], entry) < 0) low = mid + 1
        else high = mid
      }
      const next = state.files.slice()
      next.splice(low, 0, entry)
      state.files = next
      state.revision += 1
      state.generatedAt = Date.now()
      await persistCache()
    }
    return true
  }

  async function removeFile(scopeOrId, relativePath) {
    ensureNotDisposed()
    const workspace = await resolveMutationWorkspace(scopeOrId)
    if (workspace === null) return false
    await loadCache()
    await settleRebuild()
    ensureNotDisposed()
    if (activeWorkspace === null || activeWorkspace.id !== workspace.id) return false
    const normalized = normalizeIndexPath(relativePath)
    if (normalized === null) return false
    const next = state.files.filter(entry => !(entry.workspaceId === workspace.id && entry.relativePath === normalized))
    if (next.length === state.files.length) return false
    state.files = next
    state.revision += 1
    state.generatedAt = Date.now()
    await persistCache()
    return true
  }

  async function renameFile(scopeOrId, oldPath, newPath) {
    ensureNotDisposed()
    const workspace = await resolveMutationWorkspace(scopeOrId)
    if (workspace === null) return false
    await loadCache()
    await settleRebuild()
    ensureNotDisposed()
    if (activeWorkspace === null || activeWorkspace.id !== workspace.id) return false
    const oldNormalized = normalizeIndexPath(oldPath)
    const newNormalized = normalizeIndexPath(newPath)
    if (oldNormalized === null || newNormalized === null) {
      throw new CodekitError('路径不是有效的工作区相对路径', 'invalid-path', 400)
    }
    const oldKey = `${workspace.id}\u0000${oldNormalized}`
    const found = state.files.some(entry => `${entry.workspaceId}\u0000${entry.relativePath}` === oldKey)
    if (!found) return false
    if (oldNormalized === newNormalized) return true
    if (hasIgnoredSegment(newNormalized, ignoredKeys)) return false
    const next = state.files.filter(entry => `${entry.workspaceId}\u0000${entry.relativePath}` !== oldKey)
    const newKey = `${workspace.id}\u0000${newNormalized}`
    for (let index = next.length - 1; index >= 0; index -= 1) {
      if (`${next[index].workspaceId}\u0000${next[index].relativePath}` === newKey) next.splice(index, 1)
    }
    if (!next.some(entry => `${entry.workspaceId}\u0000${entry.relativePath}` === newKey)) {
      if (next.length >= maxFilesPerWorkspace || next.length >= maxTotalFiles) return false
      next.push(makeIndexEntry(workspace.id, newNormalized))
    }
    next.sort(compareEntries)
    state.files = next
    state.revision += 1
    state.generatedAt = Date.now()
    await persistCache()
    return true
  }

  async function removePath(scopeOrId, relativePath) {
    ensureNotDisposed()
    const workspace = await resolveMutationWorkspace(scopeOrId)
    if (workspace === null) return false
    await loadCache()
    await settleRebuild()
    ensureNotDisposed()
    if (activeWorkspace === null || activeWorkspace.id !== workspace.id) return false
    const normalized = normalizeIndexPath(relativePath)
    if (normalized === null) return false
    const prefix = `${normalized}/`
    const next = state.files.filter(entry => !(entry.workspaceId === workspace.id
      && (entry.relativePath === normalized || entry.relativePath.startsWith(prefix))))
    if (next.length === state.files.length) return false
    state.files = next
    state.revision += 1
    state.generatedAt = Date.now()
    await persistCache()
    return true
  }

  async function renamePath(scopeOrId, oldPath, newPath) {
    ensureNotDisposed()
    const workspace = await resolveMutationWorkspace(scopeOrId)
    if (workspace === null) return false
    await loadCache()
    await settleRebuild()
    ensureNotDisposed()
    if (activeWorkspace === null || activeWorkspace.id !== workspace.id) return false
    const oldNormalized = normalizeIndexPath(oldPath)
    const newNormalized = normalizeIndexPath(newPath)
    if (oldNormalized === null || newNormalized === null) {
      throw new CodekitError('路径不是有效的工作区相对路径', 'invalid-path', 400)
    }
    if (oldNormalized === newNormalized) return true
    if (hasIgnoredSegment(newNormalized, ignoredKeys)) {
      return removePath(scopeOrId, oldNormalized)
    }
    const oldPrefix = `${oldNormalized}/`
    const targets = state.files.filter(entry => entry.workspaceId === workspace.id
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
      const newKey = `${workspace.id}\u0000${renamed}`
      const duplicate = next.findIndex(item => `${item.workspaceId}\u0000${item.relativePath}` === newKey)
      if (duplicate >= 0) next.splice(duplicate, 1)
      next.push(makeIndexEntry(workspace.id, renamed))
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
    evict()
  }

  return {
    getSnapshot,
    refresh,
    evict,
    addFile,
    removeFile,
    renameFile,
    removePath,
    renamePath,
    dispose,
    get cachePath() { return activeCachePath ?? baseCachePath },
    maxFilesPerWorkspace,
  }
}
