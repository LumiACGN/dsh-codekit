/**
 * 极简底部集成终端宿主服务。
 *
 * 严格约束：
 * - 彻底懒启动：创建服务实例时不加载 node-pty、不启动任何 Shell 子进程；
 * - 仅允许白名单 Shell 预设（Windows: PowerShell / pwsh / cmd / Git Bash；POSIX: default / bash / zsh / sh）；
 * - 优先复用宿主 runtime 的 node-pty（ConPTY / POSIX PTY），缺失时降级为管道 spawn；
 * - 工作目录严格限定在已登记 DSH 工作区真实根目录内，拒绝路径穿越与符号链接；
 * - 流断开（收起面板）保持会话存活，显式 closeSession / dispose 彻底终止整个进程树；
 * - 最多 8 个并发会话，单会话回放缓冲严格限制 64 KiB，防止内存无限增长。
 */

import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

import { guestEnvironment } from './file-ops.js'
import {
  CodekitError,
  resolveCommandOnPath,
  resolveWorkspaceTarget,
  windowsSystemBinary,
} from './fs-utils.js'
import { requireScopedWorkspace } from './workspaces.js'

export const MAX_TERMINAL_SESSIONS = 8
export const MAX_REPLAY_BYTES = 64 * 1024
export const MAX_INPUT_BYTES = 64 * 1024
const OUTPUT_FLUSH_MS = 4
const HEARTBEAT_MS = 25_000

function clampInt(value, fallback, min, max) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(numeric)))
}

function findExecutableOnPath(binaryName, env = process.env, platform = process.platform, existsFn = undefined) {
  return resolveCommandOnPath(binaryName, { env, platform, existsFn })
}

/**
 * 探测可用的白名单 Shell 列表（绝不接受客户端传入任意可执行路径）。
 * @param {{ platform?: string, env?: Record<string, string | undefined>, existsFn?: (p: string) => boolean }} [options] 选项。
 */
export function discoverShells(options = {}) {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const exists = options.existsFn ?? existsSync
  const shells = []

  if (platform === 'win32') {
    const winPs = windowsSystemBinary('System32\\WindowsPowerShell\\v1.0\\powershell.exe', env)
    const psCmd = exists(winPs) ? winPs : (findExecutableOnPath('powershell.exe', env, platform, options.existsFn) ?? winPs)
    shells.push({
      id: 'powershell',
      label: 'PowerShell',
      command: psCmd,
      ptyArgs: ['-NoLogo'],
      pipeArgs: ['-NoLogo', '-NoExit', '-Command', '-'],
    })
    const pwsh = findExecutableOnPath('pwsh.exe', env, platform, options.existsFn)
    if (pwsh !== null) {
      shells.push({
        id: 'pwsh',
        label: 'PowerShell 7',
        command: pwsh,
        ptyArgs: ['-NoLogo'],
        pipeArgs: ['-NoLogo', '-NoExit', '-Command', '-'],
      })
    }
    const defaultComspec = windowsSystemBinary('System32\\cmd.exe', env)
    const comspec = env.ComSpec && path.win32.isAbsolute(env.ComSpec) ? env.ComSpec : defaultComspec
    shells.push({
      id: 'cmd',
      label: 'Command Prompt (cmd)',
      command: exists(comspec) ? comspec : defaultComspec,
      ptyArgs: ['/K'],
      pipeArgs: ['/Q', '/K'],
    })
    const gitBashCandidates = [
      env.ProgramFiles ? path.win32.join(env.ProgramFiles, 'Git', 'bin', 'bash.exe') : '',
      env['ProgramFiles(x86)'] ? path.win32.join(env['ProgramFiles(x86)'], 'Git', 'bin', 'bash.exe') : '',
      env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe') : '',
    ].filter(Boolean)
    const gitBash = gitBashCandidates.find(candidate => exists(candidate)) ?? null
    if (gitBash !== null) {
      shells.push({
        id: 'git-bash',
        label: 'Git Bash',
        command: gitBash,
        ptyArgs: ['--login', '-i'],
        pipeArgs: ['--login', '-i'],
      })
    }
    return { defaultShell: 'powershell', shells }
  }

  const addPosix = (id, label, candidate, args = ['-i']) => {
    if (!candidate || !exists(candidate)) return
    shells.push({ id, label, command: candidate, ptyArgs: args, pipeArgs: args })
  }
  const envShell = typeof env.SHELL === 'string' && env.SHELL.startsWith('/') ? env.SHELL : ''
  const allowedPosix = new Set(['bash', 'zsh', 'sh', 'fish'])
  if (envShell && allowedPosix.has(path.basename(envShell)) && exists(envShell)) {
    addPosix('default', path.basename(envShell), envShell, path.basename(envShell) === 'sh' ? [] : ['-i'])
  }
  addPosix('bash', 'Bash', ['/bin/bash', '/usr/bin/bash'].find(exists), ['-i'])
  addPosix('zsh', 'Zsh', ['/bin/zsh', '/usr/bin/zsh', '/usr/local/bin/zsh'].find(exists), ['-i'])
  addPosix('sh', 'sh', ['/bin/sh', '/usr/bin/sh'].find(exists), [])
  if (shells.length === 0) {
    shells.push({ id: 'sh', label: 'sh', command: '/bin/sh', ptyArgs: [], pipeArgs: [] })
  }
  return { defaultShell: shells[0].id, shells }
}

/** 仅在首次创建终端会话时尝试按需加载宿主随附的 node-pty。 */
function defaultLoadNodePty({ resourcesPath = process.resourcesPath, execPath = process.execPath } = {}) {
  const bases = [import.meta.url]
  const roots = [resourcesPath]
  if (typeof execPath === 'string' && execPath.length > 0) {
    roots.push(path.join(path.dirname(execPath), 'resources'))
  }
  for (const root of roots) {
    if (typeof root !== 'string' || root.length === 0) continue
    bases.push(path.join(root, 'app.asar', 'dsh', 'package.json'))
    bases.push(path.join(root, 'app.asar.unpacked', 'dsh', 'package.json'))
  }
  bases.push(path.join(process.cwd(), 'package.json'))
  for (const base of bases) {
    try {
      const req = createRequire(base)
      const mod = req('node-pty')
      if (mod !== null && typeof mod?.spawn === 'function') return mod
    } catch {
      // 继续尝试下一个候选路径。
    }
  }
  return null
}

/** 彻底终止进程树，防止 Windows 下残留 PowerShell / cmd 僵尸进程，POSIX 下避免悬挂 Promise。 */
function killProcessTree(pid, platform, execFileImpl = execFile, exitPromise = null, env = process.env) {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve()
  if (platform === 'win32') {
    const taskkill = windowsSystemBinary('System32\\taskkill.exe', env)
    return new Promise(resolve => {
      try {
        execFileImpl(
          taskkill,
          ['/PID', String(pid), '/T', '/F'],
          { windowsHide: true, timeout: 5_000 },
          () => resolve(),
        )
      } catch {
        resolve()
      }
    })
  }
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    try { process.kill(pid, 'SIGTERM') } catch { return Promise.resolve() }
  }
  return new Promise(resolve => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    // 不可调用 timer.unref()：否则在无其他活跃句柄时会导致 await killProcessTree 悬空（Node 退出码 13）。
    const timer = setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        try { process.kill(pid, 'SIGKILL') } catch { /* 已退出 */ }
      }
      finish()
    }, 600)
    if (exitPromise !== null && typeof exitPromise.then === 'function') {
      exitPromise.then(finish, finish)
    }
  })
}

/**
 * 创建极简终端会话服务。
 * @param {any} ctx Host 上下文。
 * @param {{
 *   fsImpl?: typeof import('node:fs/promises'),
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   nodePty?: { spawn: Function } | null | false,
 *   loadNodePty?: () => any,
 *   spawnImpl?: typeof spawn,
 *   execFileImpl?: typeof execFile,
 *   maxSessions?: number,
 *   maxReplayBytes?: number,
 *   existsFn?: (p: string) => boolean,
 *   resourcesPath?: string,
 *   execPath?: string,
 * }} [options] 选项。
 */
export function createTerminalService(ctx, options = {}) {
  const fsImpl = options.fsImpl ?? fs
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const spawnImpl = options.spawnImpl ?? spawn
  const execFileImpl = options.execFileImpl ?? execFile
  const maxSessions = options.maxSessions ?? MAX_TERMINAL_SESSIONS
  const maxReplayBytes = options.maxReplayBytes ?? MAX_REPLAY_BYTES
  const sessions = new Map()
  let pendingCreations = 0
  let nodePtyLoaded = false
  let nodePtyModule = null
  let disposed = false

  function assertActive() {
    if (disposed) throw new CodekitError('代码工作台插件已停用', 'terminal-disposed', 503)
  }

  function getShellCatalog() {
    return discoverShells({ platform, env, existsFn: options.existsFn })
  }

  function resolveShell(requestedId) {
    const catalog = getShellCatalog()
    const id = typeof requestedId === 'string' && requestedId.trim() !== ''
      ? requestedId.trim()
      : catalog.defaultShell
    const match = catalog.shells.find(item => item.id === id)
    if (match === undefined) {
      throw new CodekitError(`不支持的终端类型：${id}`, 'invalid-shell', 400)
    }
    return match
  }

  function resolveNodePty() {
    if (options.nodePty === false) return null
    if (options.nodePty !== undefined) return options.nodePty
    if (!nodePtyLoaded) {
      nodePtyLoaded = true
      const loader = typeof options.loadNodePty === 'function' ? options.loadNodePty : defaultLoadNodePty
      nodePtyModule = loader({ resourcesPath: options.resourcesPath, execPath: options.execPath })
    }
    return nodePtyModule
  }

  function listShells() {
    assertActive()
    const catalog = getShellCatalog()
    return {
      platform,
      defaultShell: catalog.defaultShell,
      shells: catalog.shells.map(({ id, label }) => ({ id, label })),
    }
  }

  function appendReplay(session, chunk) {
    if (chunk === '') return
    const rawBuf = Buffer.from(chunk, 'utf8')
    if (rawBuf.length >= maxReplayBytes) {
      const tail = rawBuf.subarray(-maxReplayBytes)
      let text = tail.toString('utf8')
      if (text.startsWith('\uFFFD')) text = text.replace(/^\uFFFD+/u, '')
      const bytes = Buffer.byteLength(text, 'utf8')
      session.replay = text === '' ? [] : [{ text, bytes }]
      session.replayBytes = bytes
      return
    }
    const bytes = rawBuf.length
    session.replay.push({ text: chunk, bytes })
    session.replayBytes += bytes
    while (session.replayBytes > maxReplayBytes && session.replay.length > 0) {
      const removed = session.replay.shift()
      session.replayBytes -= removed.bytes
      if (session.replayBytes < 0) session.replayBytes = 0
    }
  }

  function flushPendingOutput(session) {
    if (session.flushTimer !== null) {
      clearTimeout(session.flushTimer)
      session.flushTimer = null
    }
    if (session.pendingChunks.length === 0) return
    const text = session.pendingChunks.join('')
    session.pendingChunks = []
    appendReplay(session, text)
    if (session.stream !== null) {
      try {
        session.stream.write({ type: 'data', data: text })
      } catch {
        detachStream(session)
      }
    }
  }

  function enqueueOutput(session, raw) {
    if (session.closed || session.exited) return
    const text = typeof raw === 'string' ? raw : String(raw ?? '')
    if (text === '') return
    session.pendingChunks.push(text)
    if (session.flushTimer === null) {
      session.flushTimer = setTimeout(() => flushPendingOutput(session), OUTPUT_FLUSH_MS)
    }
  }

  function detachStream(session) {
    if (session.stream === null) return
    const stream = session.stream
    session.stream = null
    if (stream.heartbeat !== null) {
      clearInterval(stream.heartbeat)
      stream.heartbeat = null
    }
    try { stream.onEnd?.() } catch { /* 忽略 */ }
  }

  function handleExit(session, exitCode) {
    if (session.exited) return
    flushPendingOutput(session)
    session.exited = true
    session.exitCode = Number.isInteger(exitCode) ? exitCode : 0
    session.resolveExit?.()
    session.resolveExit = null
    if (session.stream !== null) {
      try {
        session.stream.write({ type: 'exit', code: session.exitCode })
      } catch {
        // 忽略写入失败。
      }
      detachStream(session)
    }
    sessions.delete(session.id)
  }

  async function createSession(input = {}) {
    assertActive()
    if (sessions.size + pendingCreations >= maxSessions) {
      throw new CodekitError(`最多同时打开 ${maxSessions} 个终端会话`, 'too-many-sessions', 429)
    }
    pendingCreations += 1
    try {
      const workspace = await requireScopedWorkspace(ctx, input)
      assertActive()
      let rootReal
      try {
        rootReal = await fsImpl.realpath(workspace.path)
      } catch {
        throw new CodekitError('工作区目录不可用', 'workspace-unavailable', 404)
      }
      const target = await resolveWorkspaceTarget(fsImpl, rootReal, input.relativePath ?? '', {
        allowRoot: true,
        rejectSymlinks: true,
        platform,
      })
      assertActive()
      if (!target.stats.isDirectory()) {
        throw new CodekitError('终端工作目录必须是文件夹', 'not-a-directory', 400)
      }
      const shellSpec = resolveShell(input.shell)
      const cols = clampInt(input.cols, 100, 20, 400)
      const rows = clampInt(input.rows, 24, 5, 120)
      const cleanEnv = {
        ...guestEnvironment(env),
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
      }
      const id = randomUUID()
      const session = {
        id,
        workspaceId: workspace.id,
        workspaceTitle: workspace.title,
        cwd: target.real,
        cwdRelativePath: target.normalized,
        shellId: shellSpec.id,
        shellLabel: shellSpec.label,
        cols,
        rows,
        pty: false,
        pid: null,
        handle: null,
        child: null,
        replay: [],
        replayBytes: 0,
        pendingChunks: [],
        flushTimer: null,
        stream: null,
        closed: false,
        exited: false,
        exitCode: null,
        exitPromise: null,
        resolveExit: null,
      }
      session.exitPromise = new Promise(resolve => { session.resolveExit = resolve })

      const ptyMod = resolveNodePty()
      assertActive()
      if (ptyMod !== null && typeof ptyMod.spawn === 'function') {
        try {
          const handle = ptyMod.spawn(shellSpec.command, shellSpec.ptyArgs, {
            name: 'xterm-256color',
            cols,
            rows,
            cwd: target.real,
            env: cleanEnv,
            ...(platform === 'win32' ? { useConpty: true } : {}),
          })
          session.pty = true
          session.handle = handle
          session.pid = typeof handle.pid === 'number' ? handle.pid : null
          handle.onData(data => enqueueOutput(session, data))
          handle.onExit(event => handleExit(session, event?.exitCode ?? 0))
        } catch {
          // node-pty 不可用或原生二进制不匹配时降级为管道模式。
          session.pty = false
          session.handle = null
          session.pid = null
        }
      }

      if (!session.pty) {
        let child
        try {
          child = spawnImpl(shellSpec.command, shellSpec.pipeArgs, {
            cwd: target.real,
            env: cleanEnv,
            windowsHide: true,
            detached: platform !== 'win32',
            stdio: ['pipe', 'pipe', 'pipe'],
          })
        } catch (error) {
          throw new CodekitError(
            `无法启动终端 ${shellSpec.label}：${error instanceof Error ? error.message : String(error)}`,
            'terminal-spawn-failed',
            500,
          )
        }
        session.child = child
        session.pid = typeof child.pid === 'number' ? child.pid : null
        // 管道模式下子进程退出瞬间写入 stdin 会触发异步 EPIPE，必须监听 error 防止击溃宿主进程。
        child.stdin?.on?.('error', () => {})
        child.stdout?.on?.('error', () => {})
        child.stderr?.on?.('error', () => {})
        child.stdout?.setEncoding?.('utf8')
        child.stderr?.setEncoding?.('utf8')
        child.stdout?.on?.('data', chunk => enqueueOutput(session, chunk))
        child.stderr?.on?.('data', chunk => enqueueOutput(session, chunk))
        child.on?.('error', error => {
          enqueueOutput(session, `\r\n[${shellSpec.label}] ${error.message}\r\n`)
          handleExit(session, 1)
        })
        child.on?.('close', code => handleExit(session, code ?? 0))
      }

      if (disposed) {
        await terminateSession(session)
        assertActive()
      }
      sessions.set(id, session)
      return {
        sessionId: session.id,
        workspaceId: session.workspaceId,
        workspaceTitle: session.workspaceTitle,
        cwdRelativePath: session.cwdRelativePath,
        shellId: session.shellId,
        shellLabel: session.shellLabel,
        pty: session.pty,
        cols: session.cols,
        rows: session.rows,
      }
    } finally {
      pendingCreations -= 1
    }
  }

  function attachStream(input, writeEvent, onEnd) {
    assertActive()
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId : ''
    const session = sessions.get(sessionId)
    if (session === undefined || session.closed) {
      throw new CodekitError('终端会话不存在或已关闭', 'session-not-found', 404)
    }
    if (session.stream !== null) detachStream(session)
    const stream = {
      write: writeEvent,
      onEnd,
      heartbeat: null,
    }
    session.stream = stream
    try {
      writeEvent({
        type: 'ready',
        sessionId: session.id,
        pty: session.pty,
        shellId: session.shellId,
        shellLabel: session.shellLabel,
      })
      if (input?.replay === true && session.replay.length > 0) {
        writeEvent({ type: 'data', data: session.replay.map(item => item.text).join('') })
      }
    } catch (error) {
      if (session.stream === stream) session.stream = null
      throw error
    }
    stream.heartbeat = setInterval(() => {
      if (session.stream !== stream || session.closed || session.exited) return
      try {
        stream.write({ type: 'ping' })
      } catch {
        detachStream(session)
      }
    }, HEARTBEAT_MS)
    stream.heartbeat.unref?.()
    return () => {
      if (session.stream === stream) detachStream(session)
    }
  }

  function writeInput(input = {}) {
    assertActive()
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId : ''
    const session = sessions.get(sessionId)
    if (session === undefined || session.closed || session.exited) {
      throw new CodekitError('终端会话不存在或已关闭', 'session-not-found', 404)
    }
    if (typeof input.data !== 'string') {
      throw new CodekitError('终端输入必须是字符串', 'invalid-input', 400)
    }
    if (Buffer.byteLength(input.data, 'utf8') > MAX_INPUT_BYTES) {
      throw new CodekitError('终端单次输入过大', 'input-too-large', 413)
    }
    try {
      if (session.pty && session.handle !== null) {
        session.handle.write(input.data)
      } else if (session.child?.stdin && !session.child.stdin.destroyed) {
        session.child.stdin.write(input.data, 'utf8')
      }
    } catch {
      throw new CodekitError('终端会话已关闭', 'session-not-found', 404)
    }
    return { ok: true }
  }

  function resizeSession(input = {}) {
    assertActive()
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId : ''
    const session = sessions.get(sessionId)
    if (session === undefined || session.closed || session.exited) {
      throw new CodekitError('终端会话不存在或已关闭', 'session-not-found', 404)
    }
    const cols = clampInt(input.cols, session.cols, 20, 400)
    const rows = clampInt(input.rows, session.rows, 5, 120)
    session.cols = cols
    session.rows = rows
    if (session.pty && typeof session.handle?.resize === 'function') {
      try {
        session.handle.resize(cols, rows)
      } catch {
        // 忽略竞态下的 resize 报错。
      }
    }
    return { ok: true, cols, rows }
  }

  async function terminateSession(session) {
    if (session.closed) return
    session.closed = true
    if (session.flushTimer !== null) {
      clearTimeout(session.flushTimer)
      session.flushTimer = null
    }
    session.pendingChunks = []
    session.replay = []
    session.replayBytes = 0
    detachStream(session)
    sessions.delete(session.id)
    const pid = session.pid
    // 必须先终止进程树，再杀父 Shell；否则 Windows 下父 PID 先退出后 taskkill /T 找不到子树根，易留孤儿子进程。
    if (pid !== null && (platform !== 'win32' || !session.exited)) {
      await killProcessTree(pid, platform, execFileImpl, session.exitPromise, env)
    }
    if (session.pty && session.handle !== null) {
      try { session.handle.kill() } catch { /* 忽略已退出 */ }
    }
    if (session.child !== null) {
      try { session.child.stdin?.destroy?.() } catch { /* 忽略 */ }
      try { session.child.stdout?.destroy?.() } catch { /* 忽略 */ }
      try { session.child.stderr?.destroy?.() } catch { /* 忽略 */ }
      try { session.child.kill() } catch { /* 忽略 */ }
    }
  }

  async function closeSession(input = {}) {
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId : ''
    const session = sessions.get(sessionId)
    if (session === undefined) return { ok: true, closed: false }
    await terminateSession(session)
    return { ok: true, closed: true }
  }

  function listSessions() {
    return [...sessions.values()].map(session => ({
      sessionId: session.id,
      workspaceId: session.workspaceId,
      workspaceTitle: session.workspaceTitle,
      cwdRelativePath: session.cwdRelativePath,
      shellId: session.shellId,
      shellLabel: session.shellLabel,
      pty: session.pty,
      cols: session.cols,
      rows: session.rows,
    }))
  }

  function dispose() {
    disposed = true
    const active = [...sessions.values()]
    sessions.clear()
    return Promise.all(active.map(session => terminateSession(session))).then(() => undefined)
  }

  return {
    listShells,
    createSession,
    attachStream,
    writeInput,
    resizeSession,
    closeSession,
    listSessions,
    dispose,
  }
}
