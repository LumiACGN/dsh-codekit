/**
 * 宿主端 Git 辅助服务：编辑器当前行内联 Blame、单文件提交历史（后端分页）、
 * 历史 Diff / 只读版本内容、以及受控的 Reset / Tag / Branch 操作。
 *
 * 安全与低内存约定：
 * - 所有 Git 调用仅使用参数数组（execFile / spawn），绝不拼接 shell 字符串；
 * - 固定带上 `-c core.quotepath=false`，剥离可能劫持仓库的 GIT_* 环境变量，
 *   并禁用交互式凭据提示（GIT_TERMINAL_PROMPT=0）；
 * - 所有请求先经工作区边界与符号链接校验，提交哈希与引用名均严格校验；
 * - 只读查询支持 AbortSignal 取消并纳入活跃集合，插件卸载或连接断开立即 kill；
 * - 仓库探测、Blame 与提交详情全部使用有上限的小容量 LRU + TTL 缓存；
 * - 超过 1 MiB 的文件与非 Git 目录静默跳过 Blame，绝不执行全文件预加载。
 */

import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

import {
  BINARY_EXTENSIONS,
  CodekitError,
  isInsideRoot,
  normalizeRelativePath,
  resolveCommandOnPath,
  resolveWorkspaceTarget,
} from './fs-utils.js'
import { requireScopedWorkspace } from './workspaces.js'

export const BLAME_MAX_FILE_BYTES = 1024 * 1024
export const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024
export const DEFAULT_HISTORY_PAGE_SIZE = 25
export const MAX_HISTORY_PAGE_SIZE = 100
export const DIFF_MAX_CHARS = 200_000
const COMMIT_BODY_MAX_CHARS = 8 * 1024
const DEFAULT_TIMEOUT_MS = 30_000
const BLAME_TIMEOUT_MS = 10_000
const MAX_BUFFER_BYTES = 16 * 1024 * 1024
const MAX_HISTORY_RECORD_BYTES = 4 * 1024 * 1024
const STDERR_CAP_BYTES = 256 * 1024
const ZERO_COMMIT_HASH = '0000000000000000000000000000000000000000'
const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i
const FIELD = '\u001f'
const RECORD = '\u001e'

const STRIPPED_GIT_ENV_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
]

const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

/** 有上限 + TTL 的轻量 LRU 缓存。 */
class LruCache {
  constructor(maxSize, ttlMs) {
    this.maxSize = maxSize
    this.ttlMs = ttlMs
    this.map = new Map()
  }

  get(key) {
    const entry = this.map.get(key)
    if (entry === undefined) return undefined
    if (Date.now() - entry.at > this.ttlMs) {
      this.map.delete(key)
      return undefined
    }
    // 刷新到队尾（最近使用）
    this.map.delete(key)
    this.map.set(key, entry)
    return entry.value
  }

  set(key, value) {
    if (this.map.has(key)) this.map.delete(key)
    this.map.set(key, { value, at: Date.now() })
    while (this.map.size > this.maxSize) {
      const oldest = this.map.keys().next().value
      if (oldest === undefined) break
      this.map.delete(oldest)
    }
  }

  deleteWhere(predicate) {
    for (const [key, entry] of this.map.entries()) {
      if (predicate(key, entry.value)) this.map.delete(key)
    }
  }

  clear() {
    this.map.clear()
  }
}

export function gitEnvironment(extra = {}) {
  const env = { ...process.env }
  for (const key of STRIPPED_GIT_ENV_VARS) delete env[key]
  return {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    ...extra,
  }
}

function summarizeStderr(stderr, limit = 400) {
  const lines = String(stderr ?? '')
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('hint:'))
  const text = lines.join(' ')
  if (text.length === 0) return ''
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function countDiffLines(text) {
  let added = 0
  let removed = 0
  for (const line of String(text ?? '').split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added += 1
    else if (line.startsWith('-') && !line.startsWith('---')) removed += 1
  }
  return { added, removed }
}

function assertCommitHash(value) {
  if (typeof value !== 'string' || !COMMIT_PATTERN.test(value.trim())) {
    throw new CodekitError('提交哈希格式非法', 'commit-invalid', 400)
  }
  return value.trim()
}

function pathKey(target, platform = process.platform) {
  const resolved = path.resolve(target)
  return platform === 'win32' ? resolved.toLowerCase() : resolved
}

/**
 * 创建底层 Git 子进程执行器。
 * @param {{ timeoutMs?: number, gitCommand?: string }} [options] 选项。
 */
export function createGitRunner(options = {}) {
  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const gitCommand = typeof options.gitCommand === 'string' && options.gitCommand.length > 0
    ? options.gitCommand
    : (process.platform === 'win32' ? resolveCommandOnPath('git', { platform: 'win32' }) : 'git')
  const activeReadOnly = new Set()

  function missingGitError() {
    const error = new Error('未在系统 PATH 中找到 git 可执行文件')
    error.code = 'ENOENT'
    return error
  }

  function dispose() {
    for (const child of activeReadOnly) {
      try { child.kill() } catch { /* 忽略已退出进程 */ }
    }
    activeReadOnly.clear()
  }

  function invoke(cwd, args, runOptions = {}) {
    const fullArgs = ['-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', ...args]
    if (gitCommand === null) {
      return Promise.resolve({ error: missingGitError(), stdout: '', stderr: 'git not found on PATH', args: fullArgs })
    }
    const signal = runOptions.signal
    if (signal?.aborted === true) {
      const error = new Error('请求已取消')
      error.name = 'AbortError'
      return Promise.resolve({ error, stdout: '', stderr: '', args: fullArgs, aborted: true })
    }
    return new Promise(resolve => {
      const child = execFile(
        gitCommand,
        fullArgs,
        {
          cwd,
          timeout: runOptions.timeoutMs ?? defaultTimeoutMs,
          maxBuffer: runOptions.maxBuffer ?? MAX_BUFFER_BYTES,
          windowsHide: true,
          encoding: 'utf8',
          env: gitEnvironment(runOptions.env),
          ...(signal !== undefined ? { signal } : {}),
        },
        (error, stdout, stderr) => {
          if (signal !== undefined) activeReadOnly.delete(child)
          const aborted = error?.name === 'AbortError' || signal?.aborted === true
          resolve({
            error: error ?? null,
            stdout: typeof stdout === 'string' ? stdout : '',
            stderr: typeof stderr === 'string' ? stderr : '',
            args: fullArgs,
            ...(aborted ? { aborted: true } : {}),
          })
        },
      )
      if (signal !== undefined) activeReadOnly.add(child)
    })
  }

  async function safe(cwd, args, runOptions = {}) {
    const result = await invoke(cwd, args, runOptions)
    return {
      ok: result.error === null,
      stdout: result.stdout,
      stderr: result.stderr,
      summary: summarizeStderr(result.stderr),
      ...(result.aborted === true ? { aborted: true } : {}),
    }
  }

  async function run(cwd, args, runOptions = {}) {
    const result = await invoke(cwd, args, runOptions)
    if (result.error === null) return result.stdout
    if (result.aborted === true) {
      throw new CodekitError('请求已取消', 'git-aborted', 499)
    }
    const summary = summarizeStderr(result.stderr)
    const killed = result.error.killed === true
    const message = killed
      ? `git ${args[0] ?? ''} 执行超时`
      : `${runOptions.fallbackMessage ?? 'Git 执行失败'}${summary === '' ? '' : `：${summary}`}`
    throw new CodekitError(message, killed ? 'git-timeout' : 'git-failed', killed ? 504 : 500)
  }

  function execBuffer(cwd, args, runOptions = {}) {
    const fullArgs = ['-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', ...args]
    if (gitCommand === null) {
      return Promise.resolve({ ok: false, buffer: Buffer.alloc(0), summary: 'git not found on PATH' })
    }
    const signal = runOptions.signal
    if (signal?.aborted === true) {
      return Promise.resolve({ ok: false, buffer: Buffer.alloc(0), summary: '请求已取消', aborted: true })
    }
    return new Promise(resolve => {
      const child = execFile(
        gitCommand,
        fullArgs,
        {
          cwd,
          timeout: runOptions.timeoutMs ?? defaultTimeoutMs,
          maxBuffer: runOptions.maxBuffer ?? (DEFAULT_MAX_FILE_BYTES + 64 * 1024),
          windowsHide: true,
          encoding: 'buffer',
          env: gitEnvironment(runOptions.env),
          ...(signal !== undefined ? { signal } : {}),
        },
        (error, stdout, stderr) => {
          if (signal !== undefined) activeReadOnly.delete(child)
          const aborted = error?.name === 'AbortError' || signal?.aborted === true
          resolve({
            ok: error === null,
            buffer: Buffer.isBuffer(stdout) ? stdout : Buffer.alloc(0),
            summary: summarizeStderr(Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? '')),
            ...(aborted ? { aborted: true } : {}),
          })
        },
      )
      if (signal !== undefined) activeReadOnly.add(child)
    })
  }

  function streamHead(cwd, args, runOptions = {}) {
    const fullArgs = ['-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', ...args]
    if (gitCommand === null) {
      return Promise.resolve({ ok: false, stdout: '', stderr: 'git not found on PATH', summary: 'git not found on PATH', truncated: false })
    }
    const maxChars = runOptions.maxChars ?? DIFF_MAX_CHARS
    const signal = runOptions.signal
    if (signal?.aborted === true) {
      return Promise.resolve({ ok: false, stdout: '', stderr: '', summary: '请求已取消', truncated: false, aborted: true })
    }
    return new Promise(resolve => {
      let settled = false
      let stdout = ''
      let stderr = ''
      let stderrBytes = 0
      let truncated = false
      const child = spawn(gitCommand, fullArgs, {
        cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: gitEnvironment(runOptions.env),
      })
      activeReadOnly.add(child)
      const onAbort = () => {
        try { child.kill() } catch { /* 忽略 */ }
        finish({ ok: false, stdout: '', stderr: '', summary: '请求已取消', truncated: false, aborted: true })
      }
      const finish = result => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        activeReadOnly.delete(child)
        if (signal !== undefined) signal.removeEventListener('abort', onAbort)
        resolve(result)
      }
      const timer = setTimeout(() => {
        try { child.kill() } catch { /* 忽略 */ }
        finish({ ok: false, stdout, stderr: stderr === '' ? 'git 执行超时' : stderr, summary: 'git 执行超时', truncated })
      }, runOptions.timeoutMs ?? defaultTimeoutMs)
      if (signal !== undefined) signal.addEventListener('abort', onAbort, { once: true })
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        if (settled) return
        if (stdout.length + chunk.length > maxChars) {
          stdout += chunk.slice(0, Math.max(0, maxChars - stdout.length))
          truncated = true
          try { child.kill() } catch { /* 忽略 */ }
          finish({ ok: true, stdout, stderr, summary: '', truncated: true })
          return
        }
        stdout += chunk
      })
      child.stderr.on('data', chunk => {
        if (settled || stderrBytes >= STDERR_CAP_BYTES) return
        const bytes = Buffer.byteLength(chunk, 'utf8')
        if (stderrBytes + bytes > STDERR_CAP_BYTES) {
          stderrBytes = STDERR_CAP_BYTES
          return
        }
        stderrBytes += bytes
        stderr += chunk
      })
      child.on('error', error => {
        finish({ ok: false, stdout, stderr, summary: error.message, truncated })
      })
      child.on('close', code => {
        finish({ ok: code === 0, stdout, stderr, summary: summarizeStderr(stderr), truncated })
      })
    })
  }

  function streamHistoryRecords(cwd, args, runOptions = {}) {
    const fullArgs = ['-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', ...args]
    if (gitCommand === null) {
      return Promise.resolve({ ok: false, commits: [], stderr: 'git not found on PATH', summary: 'git not found on PATH' })
    }
    const skip = Math.max(0, Number(runOptions.skip) || 0)
    const limit = Math.max(1, Number(runOptions.limit) || 26)
    const fallbackPath = runOptions.fallbackPath ?? ''
    const signal = runOptions.signal
    if (signal?.aborted === true) {
      return Promise.resolve({ ok: false, commits: [], stderr: '', summary: '请求已取消', aborted: true })
    }
    return new Promise(resolve => {
      let settled = false
      let buffer = ''
      let skipped = 0
      const commits = []
      let stderr = ''
      let stderrBytes = 0
      let hitLimit = false
      const child = spawn(gitCommand, fullArgs, {
        cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: gitEnvironment(runOptions.env),
      })
      activeReadOnly.add(child)
      const finish = result => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        activeReadOnly.delete(child)
        if (signal !== undefined) signal.removeEventListener('abort', onAbort)
        resolve(result)
      }
      const onAbort = () => {
        try { child.kill() } catch { /* 忽略 */ }
        finish({ ok: false, commits: [], stderr: '', summary: '请求已取消', aborted: true })
      }
      const timer = setTimeout(() => {
        try { child.kill() } catch { /* 忽略 */ }
        finish({ ok: false, commits, stderr: stderr === '' ? 'git 执行超时' : stderr, summary: 'git 执行超时' })
      }, runOptions.timeoutMs ?? defaultTimeoutMs)
      if (signal !== undefined) signal.addEventListener('abort', onAbort, { once: true })

      const consumeRecord = raw => {
        if (raw.trim() === '') return false
        if (skipped < skip) {
          skipped += 1
          return false
        }
        const parsed = parseFileHistoryOutput(`${RECORD}${raw}`, fallbackPath)
        for (const item of parsed) {
          commits.push(item)
          if (commits.length >= limit) {
            hitLimit = true
            try { child.kill() } catch { /* 忽略 */ }
            return true
          }
        }
        return false
      }

      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        if (settled || hitLimit) return
        buffer += chunk
        if (buffer.length > MAX_HISTORY_RECORD_BYTES) {
          const lastRec = buffer.lastIndexOf(RECORD)
          if (lastRec < 0) buffer = buffer.slice(0, MAX_HISTORY_RECORD_BYTES)
        }
        let idx
        while ((idx = buffer.indexOf(RECORD)) >= 0) {
          const head = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 1)
          if (consumeRecord(head)) {
            finish({ ok: true, commits, stderr, summary: '' })
            return
          }
        }
      })
      child.stderr.on('data', chunk => {
        if (settled || stderrBytes >= STDERR_CAP_BYTES) return
        const bytes = Buffer.byteLength(chunk, 'utf8')
        if (stderrBytes + bytes > STDERR_CAP_BYTES) {
          stderrBytes = STDERR_CAP_BYTES
          return
        }
        stderrBytes += bytes
        stderr += chunk
      })
      child.on('error', error => {
        finish({ ok: false, commits, stderr, summary: error.message })
      })
      child.on('close', code => {
        if (settled) return
        if (!hitLimit && buffer.length > 0) consumeRecord(buffer)
        finish({ ok: hitLimit || code === 0, commits, stderr, summary: summarizeStderr(stderr) })
      })
    })
  }

  return { invoke, safe, run, execBuffer, streamHead, streamHistoryRecords, dispose }
}

/**
 * 解析单行 `git blame --porcelain` 输出。
 * @param {string} stdout 命令输出。
 * @returns {object | null} 解析结果。
 */
export function parseBlamePorcelain(stdout) {
  const text = String(stdout ?? '')
  if (text.trim() === '') return null
  const lines = text.split(/\r?\n/u)
  const header = lines[0] ?? ''
  const match = /^([0-9a-f]{40})\s+(\d+)\s+(\d+)/iu.exec(header)
  if (match === null) return null
  const hash = match[1]
  const line = Number(match[3])
  if (hash === ZERO_COMMIT_HASH) {
    return { committed: false, line }
  }
  let author = ''
  let authorMail = ''
  let authorTime = 0
  let summary = ''
  let filename = ''
  for (let index = 1; index < lines.length; index += 1) {
    const entry = lines[index]
    if (entry.startsWith('\t')) break
    if (entry.startsWith('author ')) author = entry.slice(7).trim()
    else if (entry.startsWith('author-mail ')) authorMail = entry.slice(12).trim().replace(/^<|>$/gu, '')
    else if (entry.startsWith('author-time ')) authorTime = Number(entry.slice(12).trim()) || 0
    else if (entry.startsWith('summary ')) summary = entry.slice(8).trim()
    else if (entry.startsWith('filename ')) filename = entry.slice(9).trim()
  }
  return {
    committed: true,
    line,
    hash,
    short: hash.slice(0, 7),
    author: author || 'Unknown',
    authorMail,
    authorTime,
    summary,
    filePath: filename,
  }
}

/**
 * 解析 `git log --name-only --pretty=format:...` 记录。
 * @param {string} stdout 命令输出。
 * @param {string} fallbackPath 若记录未附带文件名时的兜底路径。
 * @returns {object[]} 提交记录。
 */
export function parseFileHistoryOutput(stdout, fallbackPath = '') {
  const commits = []
  for (const chunk of String(stdout ?? '').split(RECORD)) {
    if (chunk.trim() === '') continue
    const parts = chunk.split(FIELD)
    if (parts.length < 8) continue
    const hash = parts[0].replace(/^\r?\n/u, '').trim()
    if (!COMMIT_PATTERN.test(hash)) continue
    const short = (parts[1] ?? hash.slice(0, 7)).trim()
    const subject = (parts[2] ?? '').trim()
    const body = (parts[3] ?? '').trim().slice(0, COMMIT_BODY_MAX_CHARS)
    const author = (parts[4] ?? '').trim()
    const email = (parts[5] ?? '').trim()
    const timestamp = Number(parts[6]) || 0
    const parentsRaw = (parts[7] ?? '').trim()
    const parents = parentsRaw === '' ? [] : parentsRaw.split(/\s+/u)
    const trailing = parts.slice(8).join(FIELD)
    const fileLines = trailing
      .split(/\r?\n/u)
      .map(item => item.trim())
      .filter(Boolean)
    const filePath = fileLines[0] ?? fallbackPath
    commits.push({
      hash,
      short,
      subject,
      body,
      author,
      email,
      timestamp,
      parents,
      isMerge: parents.length >= 2,
      filePath,
    })
  }
  return commits
}

/**
 * 创建面向业务层的 Git 辅助服务。
 * @param {any} ctx Host 上下文。
 * @param {{
 *   fsImpl?: typeof import('node:fs/promises'),
 *   platform?: string,
 *   maxFileBytes?: number,
 *   blameMaxFileBytes?: number,
 *   runner?: ReturnType<typeof createGitRunner>,
 * }} [options] 选项。
 */
export function createGitService(ctx, options = {}) {
  const fsImpl = options.fsImpl ?? fs
  const platform = options.platform ?? process.platform
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
  const blameMaxFileBytes = options.blameMaxFileBytes ?? BLAME_MAX_FILE_BYTES
  const git = options.runner ?? createGitRunner()

  const repoCache = new LruCache(128, 30_000)
  const blameCache = new LruCache(64, 60_000)
  const commitDetailCache = new LruCache(64, 5 * 60_000)
  const repoLocks = new Map()
  let disposed = false

  function assertActive() {
    if (disposed) throw new CodekitError('代码工作台插件已停用', 'git-disposed', 503)
  }

  function scopeOf(input) {
    if (input !== null && typeof input === 'object') return input
    return { workspaceId: input }
  }

  async function withRepoLock(repoRoot, fn) {
    const key = pathKey(repoRoot, platform)
    const previous = repoLocks.get(key) ?? Promise.resolve()
    const current = previous.catch(() => {}).then(fn)
    const tail = current.catch(() => {})
    repoLocks.set(key, tail)
    try {
      return await current
    } finally {
      if (repoLocks.get(key) === tail) repoLocks.delete(key)
    }
  }

  async function assertSafeRefName(repoRoot, rawName, kind, signal) {
    const label = kind === 'tag' ? '标签名' : '分支名'
    const code = kind === 'tag' ? 'tag-invalid' : 'branch-invalid'
    if (typeof rawName !== 'string') throw new CodekitError(`${label}不能为空`, code, 400)
    const name = rawName.trim()
    if (name.length === 0) throw new CodekitError(`${label}不能为空`, code, 400)
    if (name.length > 180) throw new CodekitError(`${label}过长`, code, 400)
    if (name.startsWith('-')) throw new CodekitError(`${label}不能以 - 开头`, code, 400)
    if (/\s/u.test(name)) throw new CodekitError(`${label}不能包含空格`, code, 400)
    if (/[~^:?*[\\\x00-\x1f\x7f]/u.test(name) || name.includes('..') || name.includes('@{')) {
      throw new CodekitError(`${label}包含非法字符`, code, 400)
    }
    if (name.startsWith('/') || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) {
      throw new CodekitError(`${label}格式不正确`, code, 400)
    }
    const checkArgs = kind === 'tag'
      ? ['check-ref-format', `refs/tags/${name}`]
      : ['check-ref-format', '--branch', name]
    const check = await git.safe(repoRoot, checkArgs, signal !== undefined ? { signal } : {})
    if (check.aborted === true) throw new CodekitError('请求已取消', 'git-aborted', 499)
    if (!check.ok) {
      throw new CodekitError(`Git 不接受该${label}：${check.summary || name}`, code, 400)
    }
    return name
  }

  async function resolveRepoForDir(directory, signal, workspaceRootReal) {
    const key = `${pathKey(workspaceRootReal || '', platform)}\u0000${pathKey(directory, platform)}`
    const cached = repoCache.get(key)
    if (cached !== undefined) return cached
    const ceiling = typeof workspaceRootReal === 'string' && workspaceRootReal.length > 0
      ? path.dirname(workspaceRootReal)
      : ''
    const envExtra = ceiling && ceiling !== workspaceRootReal ? { GIT_CEILING_DIRECTORIES: ceiling } : undefined
    const result = await git.safe(directory, ['rev-parse', '--show-toplevel'], {
      timeoutMs: 5_000,
      ...(envExtra !== undefined ? { env: envExtra } : {}),
      ...(signal !== undefined ? { signal } : {}),
    })
    if (result.aborted === true) {
      throw new CodekitError('请求已取消', 'git-aborted', 499)
    }
    if (!result.ok || result.stdout.trim() === '') {
      const value = { isRepo: false, repoRootReal: null }
      repoCache.set(key, value)
      return value
    }
    let repoRootReal
    try {
      repoRootReal = await fsImpl.realpath(result.stdout.trim())
    } catch {
      const value = { isRepo: false, repoRootReal: null }
      repoCache.set(key, value)
      return value
    }
    // 严格阻止工作区外的父仓库逃逸（避免跨目录读取与破坏性 reset）
    if (typeof workspaceRootReal === 'string' && workspaceRootReal.length > 0
      && !isInsideRoot(workspaceRootReal, repoRootReal, platform)) {
      const value = { isRepo: false, repoRootReal: null }
      repoCache.set(key, value)
      return value
    }
    const value = { isRepo: true, repoRootReal }
    repoCache.set(key, value)
    return value
  }

  async function resolveGitContext(scope, relativePath, optionsArg = {}) {
    assertActive()
    const workspace = await requireScopedWorkspace(ctx, scopeOf(scope))
    let workspaceRootReal
    try {
      workspaceRootReal = await fsImpl.realpath(workspace.path)
    } catch {
      throw new CodekitError('工作区目录不可用', 'workspace-unavailable', 404)
    }
    const resolved = await resolveWorkspaceTarget(fsImpl, workspaceRootReal, relativePath, {
      allowRoot: false,
      rejectSymlinks: true,
      platform,
    })
    const targetDir = resolved.stats.isDirectory() ? resolved.real : path.dirname(resolved.real)
    const repo = await resolveRepoForDir(targetDir, optionsArg.signal, workspaceRootReal)
    if (!repo.isRepo) {
      return {
        isRepo: false,
        workspace,
        workspaceRootReal,
        resolved,
        repoRootReal: null,
        repoRelativePath: '',
      }
    }
    if (!isInsideRoot(repo.repoRootReal, resolved.real, platform)
      || !isInsideRoot(workspaceRootReal, repo.repoRootReal, platform)) {
      return {
        isRepo: false,
        workspace,
        workspaceRootReal,
        resolved,
        repoRootReal: null,
        repoRelativePath: '',
      }
    }
    const repoRelativePath = path.relative(repo.repoRootReal, resolved.real).replace(/\\/gu, '/')
    return {
      isRepo: true,
      workspace,
      workspaceRootReal,
      resolved,
      repoRootReal: repo.repoRootReal,
      repoRelativePath,
    }
  }

  function invalidateRepoCache(repoRootReal) {
    if (typeof repoRootReal !== 'string' || repoRootReal === '') return
    const prefix = `${pathKey(repoRootReal, platform)}\u0000`
    blameCache.deleteWhere(key => key.startsWith(prefix))
    commitDetailCache.deleteWhere(key => key.startsWith(prefix))
  }

  async function invalidateFileCache(scope, relativePath) {
    if (disposed) return
    try {
      const ctxInfo = await resolveGitContext(scope, relativePath)
      if (!ctxInfo.isRepo) return
      const prefix = `${pathKey(ctxInfo.repoRootReal, platform)}\u0000${ctxInfo.repoRelativePath}\u0000`
      blameCache.deleteWhere(key => key.startsWith(prefix))
    } catch {
      // 文件不存在或已移出工作区时忽略缓存失效失败。
    }
  }

  async function blameLine(input = {}, callOptions = {}) {
    const requestedLine = Number(input.line)
    if (!Number.isInteger(requestedLine) || requestedLine < 1) {
      throw new CodekitError('行号必须是正整数', 'invalid-line', 400)
    }
    const context = await resolveGitContext(input, input.path, { signal: callOptions.signal })
    if (!context.resolved.stats.isFile()) {
      return { supported: false, reason: 'not-a-file', line: requestedLine }
    }
    if (context.resolved.stats.size > blameMaxFileBytes) {
      return { supported: false, reason: 'large-file', line: requestedLine }
    }
    if (!context.isRepo) {
      return { supported: false, reason: 'not-git-repo', line: requestedLine }
    }
    const cacheKey = `${pathKey(context.repoRootReal, platform)}\u0000${context.repoRelativePath}\u0000${Math.trunc(context.resolved.stats.mtimeMs)}\u0000${requestedLine}`
    const cached = blameCache.get(cacheKey)
    if (cached !== undefined) return cached

    const result = await git.safe(
      context.repoRootReal,
      ['blame', '-L', `${requestedLine},${requestedLine}`, '--porcelain', '--', context.repoRelativePath],
      { timeoutMs: BLAME_TIMEOUT_MS, ...(callOptions.signal !== undefined ? { signal: callOptions.signal } : {}) },
    )
    if (result.aborted === true) {
      throw new CodekitError('请求已取消', 'git-aborted', 499)
    }
    if (!result.ok) {
      if (/no such path|does not have any commits|bad revision|has only \d+ lines|is outside repository|unknown revision/iu.test(result.stderr)) {
        return { supported: true, committed: false, line: requestedLine, repoRelativePath: context.repoRelativePath }
      }
      return { supported: false, reason: 'git-error', line: requestedLine }
    }
    const parsed = parseBlamePorcelain(result.stdout)
    if (parsed === null || parsed.committed !== true) {
      const value = { supported: true, committed: false, line: requestedLine, repoRelativePath: context.repoRelativePath }
      blameCache.set(cacheKey, value)
      return value
    }
    const value = {
      supported: true,
      committed: true,
      line: parsed.line,
      hash: parsed.hash,
      short: parsed.short,
      author: parsed.author,
      authorMail: parsed.authorMail,
      authorTime: parsed.authorTime,
      summary: parsed.summary,
      filePath: parsed.filePath || context.repoRelativePath,
      repoRelativePath: context.repoRelativePath,
    }
    blameCache.set(cacheKey, value)
    return value
  }

  async function commitDetail(input = {}, callOptions = {}) {
    const commit = assertCommitHash(input.commit)
    const context = await resolveGitContext(input, input.path, { signal: callOptions.signal })
    if (!context.isRepo) throw new CodekitError('该文件不在 Git 仓库内', 'not-git-repo', 400)
    const cacheKey = `${pathKey(context.repoRootReal, platform)}\u0000${commit}`
    const cached = commitDetailCache.get(cacheKey)
    if (cached !== undefined) return cached

    const format = ['%H', '%h', '%an', '%ae', '%at', '%s', '%b'].join(FIELD)
    const stdout = await git.run(
      context.repoRootReal,
      ['show', '-s', `--pretty=format:${format}`, commit, '--'],
      { fallbackMessage: '读取提交详情失败', ...(callOptions.signal !== undefined ? { signal: callOptions.signal } : {}) },
    )
    const [hash = commit, short = commit.slice(0, 7), author = '', email = '', ts = '0', subject = '', ...rest] = stdout.split(FIELD)
    const body = rest.join(FIELD).trim().slice(0, COMMIT_BODY_MAX_CHARS)
    const value = {
      hash: hash.trim(),
      short: short.trim(),
      author: author.trim(),
      email: email.trim(),
      timestamp: Number(ts) || 0,
      subject: subject.trim(),
      body,
    }
    commitDetailCache.set(cacheKey, value)
    return value
  }

  async function currentBranchOf(repoRoot, signal) {
    const result = await git.safe(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'], {
      timeoutMs: 5_000,
      ...(signal !== undefined ? { signal } : {}),
    })
    if (!result.ok) return ''
    return result.stdout.trim()
  }

  async function fileHistoryMeta(input = {}, callOptions = {}) {
    const context = await resolveGitContext(input, input.path, { signal: callOptions.signal })
    if (!context.isRepo) {
      return { isRepo: false, repoRoot: null, repoRelativePath: '', currentBranch: '', branches: [], authors: [] }
    }
    const signalOpt = callOptions.signal !== undefined ? { signal: callOptions.signal } : {}
    const [currentBranch, branchesRes, authorsRes] = await Promise.all([
      currentBranchOf(context.repoRootReal, callOptions.signal),
      git.safe(
        context.repoRootReal,
        ['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes'],
        { timeoutMs: 10_000, ...signalOpt },
      ),
      git.streamHead(
        context.repoRootReal,
        ['log', '--follow', '--format=%an', '--', context.repoRelativePath],
        { maxChars: 128_000, timeoutMs: 10_000, ...signalOpt },
      ),
    ])
    const branchSet = new Set()
    if (branchesRes.ok) {
      for (const raw of branchesRes.stdout.split(/\r?\n/u)) {
        const name = raw.trim()
        if (name === '' || name.endsWith('/HEAD')) continue
        branchSet.add(name)
      }
    }
    const branches = [...branchSet].sort((a, b) => {
      if (a === currentBranch) return -1
      if (b === currentBranch) return 1
      return a.localeCompare(b)
    })
    const authorSet = new Set()
    if (authorsRes.ok) {
      for (const raw of authorsRes.stdout.split(/\r?\n/u)) {
        const name = raw.trim()
        if (name === '') continue
        authorSet.add(name)
        if (authorSet.size >= 200) break
      }
    }
    const authors = [...authorSet].sort((a, b) => a.localeCompare(b))
    return {
      isRepo: true,
      repoRoot: context.repoRootReal,
      repoRelativePath: context.repoRelativePath,
      currentBranch,
      branches,
      authors,
    }
  }

  async function fileHistory(input = {}, callOptions = {}) {
    const context = await resolveGitContext(input, input.path, { signal: callOptions.signal })
    if (!context.isRepo) {
      return {
        isRepo: false,
        commits: [],
        page: 1,
        pageSize: DEFAULT_HISTORY_PAGE_SIZE,
        hasPrev: false,
        hasNext: false,
        repoRelativePath: '',
        currentBranch: '',
      }
    }
    const rawPageSize = Number(input.pageSize ?? DEFAULT_HISTORY_PAGE_SIZE)
    const pageSize = Math.min(MAX_HISTORY_PAGE_SIZE, Math.max(1, Number.isFinite(rawPageSize) ? Math.trunc(rawPageSize) : DEFAULT_HISTORY_PAGE_SIZE))
    const rawPage = Number(input.page ?? 1)
    const page = Math.max(1, Number.isFinite(rawPage) ? Math.trunc(rawPage) : 1)
    const skip = (page - 1) * pageSize
    const branchInput = typeof input.branch === 'string' ? input.branch.trim() : ''
    const authorInput = typeof input.author === 'string' ? input.author.trim() : ''
    const queryInput = typeof input.query === 'string' ? input.query.trim() : ''

    const format = RECORD + ['%H', '%h', '%s', '%b', '%an', '%ae', '%at', '%P'].join(FIELD) + FIELD
    const args = ['log']
    const useFollow = branchInput !== '__all__'
    if (!useFollow) {
      // git log 不支持 --all 与 --follow 同时使用
      args.push('--all', `--skip=${skip}`, '-n', String(pageSize + 1))
    } else if (branchInput === '' || branchInput === 'HEAD') {
      args.push('--follow')
    } else {
      const safeBranch = await assertSafeRefName(context.repoRootReal, branchInput, 'branch', callOptions.signal)
      const verified = await git.safe(
        context.repoRootReal,
        ['rev-parse', '--verify', '--end-of-options', safeBranch],
        callOptions.signal !== undefined ? { signal: callOptions.signal } : {},
      )
      if (verified.aborted === true) throw new CodekitError('请求已取消', 'git-aborted', 499)
      if (!verified.ok) throw new CodekitError(`未找到分支：${safeBranch}`, 'branch-not-found', 404)
      args.push('--follow', safeBranch)
    }
    args.push('--name-only', `--pretty=format:${format}`)
    if (queryInput !== '') {
      if (queryInput.includes('\0')) throw new CodekitError('搜索关键词包含非法字符', 'invalid-query', 400)
      if (queryInput.length > 512) throw new CodekitError('搜索关键词过长', 'query-too-long', 400)
      args.push('--regexp-ignore-case', '--fixed-strings', `--grep=${queryInput}`)
    }
    if (authorInput !== '' && authorInput !== '__all__') {
      if (authorInput.includes('\0')) throw new CodekitError('作者筛选包含非法字符', 'invalid-author', 400)
      if (authorInput.length > 256) throw new CodekitError('作者筛选过长', 'author-too-long', 400)
      args.push('--fixed-strings', `--author=${authorInput}`)
    }
    args.push('--', context.repoRelativePath)

    const currentBranch = await currentBranchOf(context.repoRootReal, callOptions.signal)
    let parsed
    if (useFollow) {
      // Git 的 --follow 与 --skip 混用时会按未过滤提交计数导致分页错位；
      // 这里流式跳过前 skip 条并仅收集 pageSize + 1 条，收满立刻 kill git，保持 O(pageSize) 内存。
      const streamed = await git.streamHistoryRecords(
        context.repoRootReal,
        args,
        {
          skip,
          limit: pageSize + 1,
          fallbackPath: context.repoRelativePath,
          signal: callOptions.signal,
        },
      )
      if (streamed.aborted === true) throw new CodekitError('请求已取消', 'git-aborted', 499)
      if (!streamed.ok) {
        if (/does not have any commits|unknown revision|bad revision/iu.test(streamed.stderr)) {
          return {
            isRepo: true,
            commits: [],
            page,
            pageSize,
            hasPrev: page > 1,
            hasNext: false,
            repoRelativePath: context.repoRelativePath,
            currentBranch,
          }
        }
        throw new CodekitError(`读取文件历史失败：${streamed.summary || '未知错误'}`, 'history-failed', 500)
      }
      parsed = streamed.commits
    } else {
      const result = await git.safe(context.repoRootReal, args, {
        ...(callOptions.signal !== undefined ? { signal: callOptions.signal } : {}),
      })
      if (result.aborted === true) throw new CodekitError('请求已取消', 'git-aborted', 499)
      if (!result.ok) {
        if (/does not have any commits|unknown revision|bad revision/iu.test(result.stderr)) {
          return {
            isRepo: true,
            commits: [],
            page,
            pageSize,
            hasPrev: page > 1,
            hasNext: false,
            repoRelativePath: context.repoRelativePath,
            currentBranch,
          }
        }
        throw new CodekitError(`读取文件历史失败：${result.summary || '未知错误'}`, 'history-failed', 500)
      }
      parsed = parseFileHistoryOutput(result.stdout, context.repoRelativePath)
    }
    const hasNext = parsed.length > pageSize
    return {
      isRepo: true,
      commits: parsed.slice(0, pageSize),
      page,
      pageSize,
      hasPrev: page > 1,
      hasNext,
      repoRelativePath: context.repoRelativePath,
      currentBranch,
    }
  }

  async function resolveHistoryFilePath(context, rawFilePath) {
    if (typeof rawFilePath !== 'string' || rawFilePath.trim() === '') return context.repoRelativePath
    const normalized = normalizeRelativePath(rawFilePath.trim(), false)
    const candidateAbs = path.resolve(context.repoRootReal, ...normalized.split('/'))
    if (context.workspaceRootReal && !isInsideRoot(context.workspaceRootReal, candidateAbs, platform)) {
      throw new CodekitError('文件路径超出当前工作区范围', 'path-outside-workspace', 403)
    }
    return normalized
  }

  async function fileCommitDiff(input = {}, callOptions = {}) {
    const commit = assertCommitHash(input.commit)
    const mode = input.mode === 'worktree' ? 'worktree' : 'commit'
    const context = await resolveGitContext(input, input.path, { signal: callOptions.signal })
    if (!context.isRepo) throw new CodekitError('该文件不在 Git 仓库内', 'not-git-repo', 400)
    const targetPath = await resolveHistoryFilePath(context, input.filePath)
    const args = mode === 'worktree'
      ? (targetPath !== context.repoRelativePath
        ? ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=3', '-M', commit, '--', context.repoRelativePath, targetPath]
        : ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=3', commit, '--', context.repoRelativePath])
      : ['show', '--pretty=format:', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=3', '-m', '--first-parent', commit, '--', targetPath]

    const result = await git.streamHead(context.repoRootReal, args, {
      maxChars: DIFF_MAX_CHARS,
      ...(callOptions.signal !== undefined ? { signal: callOptions.signal } : {}),
    })
    if (result.aborted === true) throw new CodekitError('请求已取消', 'git-aborted', 499)
    if (!result.ok && !result.truncated) {
      throw new CodekitError(`读取提交差异失败：${result.summary || '未知错误'}`, 'commit-diff-failed', 500)
    }
    let text = result.stdout
    const binary = /^(?:Binary files .* differ|GIT binary patch)$/mu.test(text)
    if (binary) {
      return { text: text.trim() || '二进制文件，不提供文本预览', added: 0, removed: 0, truncated: false, binary: true, empty: false, commit, filePath: targetPath, mode }
    }
    const truncated = result.truncated === true || text.length > DIFF_MAX_CHARS
    if (truncated) text = `${text.slice(0, DIFF_MAX_CHARS)}\n\n… 差异过长，已截断显示`
    const counts = countDiffLines(text)
    return {
      text,
      added: counts.added,
      removed: counts.removed,
      truncated,
      binary: false,
      empty: text.trim() === '',
      commit,
      filePath: targetPath,
      mode,
    }
  }

  async function fileCommitContent(input = {}, callOptions = {}) {
    const commit = assertCommitHash(input.commit)
    const context = await resolveGitContext(input, input.path, { signal: callOptions.signal })
    if (!context.isRepo) throw new CodekitError('该文件不在 Git 仓库内', 'not-git-repo', 400)
    const targetPath = await resolveHistoryFilePath(context, input.filePath)
    const spec = `${commit}:${targetPath}`
    const typeRes = await git.safe(context.repoRootReal, ['cat-file', '-t', spec], {
      timeoutMs: 10_000,
      ...(callOptions.signal !== undefined ? { signal: callOptions.signal } : {}),
    })
    if (typeRes.aborted === true) throw new CodekitError('请求已取消', 'git-aborted', 499)
    if (!typeRes.ok) {
      throw new CodekitError(`无法读取该历史版本：${typeRes.summary || targetPath}`, 'revision-not-found', 404)
    }
    if (typeRes.stdout.trim() !== 'blob') {
      throw new CodekitError('历史目标不是普通文件', 'not-a-file', 400)
    }
    const sizeRes = await git.safe(context.repoRootReal, ['cat-file', '-s', spec], {
      timeoutMs: 10_000,
      ...(callOptions.signal !== undefined ? { signal: callOptions.signal } : {}),
    })
    if (sizeRes.aborted === true) throw new CodekitError('请求已取消', 'git-aborted', 499)
    if (!sizeRes.ok) {
      throw new CodekitError(`无法读取该历史版本：${sizeRes.summary || targetPath}`, 'revision-not-found', 404)
    }
    const size = Number(sizeRes.stdout.trim())
    if (!Number.isFinite(size) || size < 0) {
      throw new CodekitError('无法解析历史文件大小', 'revision-read-failed', 500)
    }
    if (size > maxFileBytes) {
      return { kind: 'too-large', size, limit: maxFileBytes, commit, short: commit.slice(0, 7), filePath: targetPath }
    }
    if (BINARY_EXTENSIONS.has(path.extname(targetPath).toLowerCase())) {
      return { kind: 'binary', size, reason: 'binary', commit, short: commit.slice(0, 7), filePath: targetPath }
    }
    const blobRes = await git.execBuffer(context.repoRootReal, ['cat-file', '-p', spec], {
      maxBuffer: maxFileBytes + 64 * 1024,
      ...(callOptions.signal !== undefined ? { signal: callOptions.signal } : {}),
    })
    if (blobRes.aborted === true) throw new CodekitError('请求已取消', 'git-aborted', 499)
    if (!blobRes.ok) {
      throw new CodekitError(`读取历史版本失败：${blobRes.summary || targetPath}`, 'revision-read-failed', 500)
    }
    if (blobRes.buffer.includes(0)) {
      return { kind: 'binary', size: blobRes.buffer.length, reason: 'binary', commit, short: commit.slice(0, 7), filePath: targetPath }
    }
    let text
    try {
      text = utf8Decoder.decode(blobRes.buffer)
    } catch {
      return { kind: 'binary', size: blobRes.buffer.length, reason: 'unsupported-encoding', commit, short: commit.slice(0, 7), filePath: targetPath }
    }
    return {
      kind: 'text',
      text,
      size: blobRes.buffer.length,
      commit,
      short: commit.slice(0, 7),
      filePath: targetPath,
    }
  }

  async function reset(input = {}) {
    const mode = input.mode === 'soft' ? 'soft' : (input.mode === 'hard' ? 'hard' : null)
    if (mode === null) throw new CodekitError('不支持的 reset 模式', 'invalid-reset-mode', 400)
    if (mode === 'hard' && input.confirmHard !== true) {
      throw new CodekitError('执行 hard reset 需要显式二次确认', 'hard-reset-confirmation-required', 409)
    }
    const commit = assertCommitHash(input.commit)
    const context = await resolveGitContext(input, input.path)
    if (!context.isRepo) throw new CodekitError('该文件不在 Git 仓库内', 'not-git-repo', 400)
    if (!isInsideRoot(context.workspaceRootReal, context.repoRootReal, platform)) {
      throw new CodekitError('不允许重置超出当前工作区的仓库', 'repo-outside-workspace', 403)
    }
    return withRepoLock(context.repoRootReal, async () => {
      await git.run(
        context.repoRootReal,
        ['reset', `--${mode}`, commit],
        { fallbackMessage: `git reset --${mode} 失败` },
      )
      invalidateRepoCache(context.repoRootReal)
      return { ok: true, mode, commit }
    })
  }

  async function createTag(input = {}) {
    const commit = assertCommitHash(input.commit)
    const context = await resolveGitContext(input, input.path)
    if (!context.isRepo) throw new CodekitError('该文件不在 Git 仓库内', 'not-git-repo', 400)
    const name = await assertSafeRefName(context.repoRootReal, input.name, 'tag')
    const message = typeof input.message === 'string' ? input.message.trim() : ''
    if (message.includes('\0')) throw new CodekitError('标签说明包含非法字符', 'tag-message-invalid', 400)
    if (message.length > 2048) throw new CodekitError('标签说明过长', 'tag-message-too-long', 400)
    return withRepoLock(context.repoRootReal, async () => {
      const args = message.length > 0
        ? ['tag', '-a', name, '-m', message, commit]
        : ['tag', name, commit]
      await git.run(context.repoRootReal, args, { fallbackMessage: '创建标签失败' })
      return { ok: true, name, commit }
    })
  }

  async function createBranch(input = {}) {
    const commit = assertCommitHash(input.commit)
    const context = await resolveGitContext(input, input.path)
    if (!context.isRepo) throw new CodekitError('该文件不在 Git 仓库内', 'not-git-repo', 400)
    const name = await assertSafeRefName(context.repoRootReal, input.name, 'branch')
    const checkout = input.checkout === true
    if (checkout && !isInsideRoot(context.workspaceRootReal, context.repoRootReal, platform)) {
      throw new CodekitError('不允许切换超出当前工作区的仓库分支', 'repo-outside-workspace', 403)
    }
    return withRepoLock(context.repoRootReal, async () => {
      const args = checkout ? ['checkout', '-b', name, commit] : ['branch', name, commit]
      await git.run(context.repoRootReal, args, { fallbackMessage: '创建分支失败' })
      if (checkout) invalidateRepoCache(context.repoRootReal)
      return { ok: true, name, commit, checkedOut: checkout }
    })
  }

  function dispose() {
    disposed = true
    git.dispose()
    repoCache.clear()
    blameCache.clear()
    commitDetailCache.clear()
    repoLocks.clear()
  }

  return {
    blameLine,
    commitDetail,
    fileHistoryMeta,
    fileHistory,
    fileCommitDiff,
    fileCommitContent,
    reset,
    createTag,
    createBranch,
    invalidateFileCache,
    invalidateRepoCache,
    dispose,
  }
}
