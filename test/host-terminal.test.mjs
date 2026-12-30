/**
 * 宿主端极简终端服务测试：
 * - 彻底懒启动（创建服务时不加载 node-pty、不启动任何子进程）；
 * - 工作目录边界与符号链接拒绝、Shell 白名单校验；
 * - 回放缓冲上限、断流保持存活、显式关闭彻底杀进程树与插件 dispose 清理；
 * - 兼容 node-pty 缺失时的管道模式降级。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { MAX_REPLAY_BYTES, createTerminalService, discoverShells } from '../src/host/terminal.js'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempBase = path.join(packageRoot, 'test', '.tmp')
await fs.mkdir(tempBase, { recursive: true })
const fixtureRoot = await fs.mkdtemp(path.join(tempBase, 'term-'))
const subDir = path.join(fixtureRoot, 'sub')
await fs.mkdir(subDir, { recursive: true })
await fs.writeFile(path.join(fixtureRoot, 'file.txt'), 'hi\n', 'utf8')

const ctx = {
  get(name) {
    if (name !== 'workspaceRegistry') return undefined
    return {
      list: () => [{ id: 'ws-a', title: 'Alpha', defaultEnvironmentId: 'env-a' }],
      environments: { mainDirectory: () => fixtureRoot, get: () => undefined },
    }
  },
}

// 1. Shell 白名单探测
{
  const winCatalog = discoverShells({
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\System32\\cmd.exe', ProgramFiles: 'C:\\Program Files' },
    existsFn: p => /powershell\.exe|cmd\.exe|Git\\bin\\bash\.exe/iu.test(p),
  })
  assert.equal(winCatalog.defaultShell, 'powershell')
  assert.deepEqual(winCatalog.shells.map(item => item.id), ['powershell', 'cmd', 'git-bash'])
}

// 2. 彻底懒启动 + mock PTY 完整生命周期
let ptyLoadCalls = 0
let spawnCount = 0
const killedPids = []
const mockPtys = []
const mockPtyModule = {
  spawn(cmd, args, opts) {
    spawnCount += 1
    let onDataCb = () => {}
    let onExitCb = () => {}
    const entry = {
      pid: 9000 + spawnCount,
      cmd,
      args,
      opts,
      written: [],
      resizes: [],
      killed: false,
      emitData(data) { onDataCb(data) },
      emitExit(code = 0) { onExitCb({ exitCode: code }) },
      write(data) { this.written.push(data) },
      resize(cols, rows) { this.resizes.push([cols, rows]) },
      kill() { this.killed = true },
      onData(cb) { onDataCb = cb },
      onExit(cb) { onExitCb = cb },
    }
    mockPtys.push(entry)
    return entry
  },
}

const service = createTerminalService(ctx, {
  platform: 'win32',
  env: { SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
  existsFn: p => /powershell\.exe|cmd\.exe/iu.test(p),
  loadNodePty: () => {
    ptyLoadCalls += 1
    return mockPtyModule
  },
  execFileImpl: (_cmd, args, _opts, cb) => {
    killedPids.push(args)
    cb?.(null, '', '')
  },
  maxSessions: 2,
  maxReplayBytes: 64,
})

try {
  // 初始化零加载、零进程
  assert.equal(ptyLoadCalls, 0)
  assert.equal(spawnCount, 0)
  assert.equal(service.listSessions().length, 0)

  // 安全校验：非法目录、文件当目录、非法 Shell
  await assert.rejects(
    service.createSession({ workspaceId: 'ws-a', relativePath: '../outside' }),
    error => error.code === 'invalid-path',
  )
  await assert.rejects(
    service.createSession({ workspaceId: 'ws-a', relativePath: 'file.txt' }),
    error => error.code === 'not-a-directory',
  )
  await assert.rejects(
    service.createSession({ workspaceId: 'ws-a', shell: 'C:\\evil.exe' }),
    error => error.code === 'invalid-shell',
  )

  // 创建会话
  const s1 = await service.createSession({ workspaceId: 'ws-a', relativePath: 'sub', shell: 'powershell', cols: 120, rows: 30 })
  assert.equal(ptyLoadCalls, 1)
  assert.equal(spawnCount, 1)
  assert.equal(s1.pty, true)
  assert.equal(s1.cwdRelativePath, 'sub')
  assert.equal(mockPtys[0].opts.cwd, await fs.realpath(subDir))

  // 连接流 + 收起断流不杀进程 + 重连回放截断
  const events = []
  let ended = false
  const detach = service.attachStream({ sessionId: s1.sessionId }, evt => events.push(evt), () => { ended = true })
  assert.equal(events[0].type, 'ready')

  mockPtys[0].emitData('x'.repeat(200))
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.ok(events.some(evt => evt.type === 'data' && evt.data.length === 200))

  // 断流模拟收起抽屉
  detach()
  assert.equal(ended, true)
  assert.equal(mockPtys[0].killed, false, '收起面板断流不得杀掉 PTY 进程')
  assert.equal(service.listSessions().length, 1)

  // 重连回放严格受 maxReplayBytes 限制（64 B，保留尾部最新字节）
  const replayEvents = []
  const detach2 = service.attachStream({ sessionId: s1.sessionId, replay: true }, evt => replayEvents.push(evt), () => {})
  const replayed = replayEvents.filter(evt => evt.type === 'data').map(evt => evt.data).join('')
  assert.equal(replayed.length, 64, '超过 64 B 的单块应裁剪并保留尾部 64 B')
  assert.equal(replayed, 'x'.repeat(64))
  detach2()

  // 输入与 resize
  service.writeInput({ sessionId: s1.sessionId, data: 'ls\r' })
  assert.deepEqual(mockPtys[0].written, ['ls\r'])
  const resized = service.resizeSession({ sessionId: s1.sessionId, cols: 500, rows: 1 })
  assert.equal(resized.cols, 400, '列数应夹取到 400')
  assert.equal(resized.rows, 5, '行数应夹取到 5')

  // 超大单次输入拦截
  assert.throws(
    () => service.writeInput({ sessionId: s1.sessionId, data: 'a'.repeat(70 * 1024) }),
    error => error.code === 'input-too-large',
  )

  // 并发会话上限
  const s2 = await service.createSession({ workspaceId: 'ws-a', shell: 'cmd' })
  await assert.rejects(
    service.createSession({ workspaceId: 'ws-a', shell: 'cmd' }),
    error => error.code === 'too-many-sessions',
  )

  // 显式关闭必须杀进程树（Windows 调用 taskkill /T /F）
  await service.closeSession({ sessionId: s1.sessionId })
  assert.equal(mockPtys[0].killed, true)
  assert.ok(killedPids.some(args => args.includes('/PID') && args.includes(String(mockPtys[0].pid)) && args.includes('/T')))
  assert.equal(service.listSessions().length, 1)

  // 插件 dispose 清理剩余会话
  await service.dispose()
  assert.equal(mockPtys[1].killed, true)
  assert.equal(service.listSessions().length, 0)
  assert.ok(MAX_REPLAY_BYTES === 64 * 1024)
} finally {
  await service.dispose()
}

// 3. node-pty 缺失时管道 spawn 降级 smoke test
const fallbackService = createTerminalService(ctx, {
  nodePty: false,
  platform: process.platform,
  env: process.env,
})
try {
  const shell = process.platform === 'win32' ? 'cmd' : 'sh'
  const session = await fallbackService.createSession({ workspaceId: 'ws-a', shell })
  assert.equal(session.pty, false)
  const collected = []
  const detach = fallbackService.attachStream({ sessionId: session.sessionId }, evt => {
    if (evt.type === 'data') collected.push(evt.data)
  }, () => {})
  const eol = process.platform === 'win32' ? '\r\n' : '\n'
  fallbackService.writeInput({ sessionId: session.sessionId, data: `echo CODEKIT_TERM_OK${eol}` })
  await new Promise(resolve => setTimeout(resolve, 600))
  detach()
  assert.ok(collected.join('').includes('CODEKIT_TERM_OK'), '管道降级模式应能回显命令输出')
  await fallbackService.closeSession({ sessionId: fallbackService.listSessions()[0].sessionId })
  assert.equal(fallbackService.listSessions().length, 0)
} finally {
  await fallbackService.dispose()
}

// 4. 回归测试：killProcessTree 必须早于 handle.kill()、并发 createSession 受 maxSessions 约束、管道 EPIPE 不崩宿主
{
  const order = []
  const orderedPty = {
    spawn() {
      let onExitCb = () => {}
      return {
        pid: 4242,
        onData() {},
        onExit(cb) { onExitCb = cb },
        write() {},
        resize() {},
        kill() {
          order.push('handle.kill')
          onExitCb({ exitCode: 0 })
        },
      }
    },
  }
  const orderedService = createTerminalService(ctx, {
    nodePty: orderedPty,
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    existsFn: p => /powershell\.exe|cmd\.exe/iu.test(p),
    maxSessions: 1,
    execFileImpl(_cmd, args, _opts, cb) {
      if (args.includes('/PID')) order.push('killProcessTree')
      cb(null)
    },
  })
  try {
    const s = await orderedService.createSession({ workspaceId: 'ws-a', shell: 'cmd' })
    await orderedService.closeSession({ sessionId: s.sessionId })
    assert.deepEqual(order, ['killProcessTree', 'handle.kill'], 'Windows 下必须先终止进程树再杀父 Shell')
  } finally {
    await orderedService.dispose()
  }

  // 并发 createSession 必须受 pendingCreations 约束
  let resolveRealpath = null
  const slowFs = {
    ...fs,
    realpath(target) {
      if (resolveRealpath === null) {
        return new Promise(resolve => {
          resolveRealpath = () => resolve(target)
        })
      }
      return fs.realpath(target)
    },
  }
  const raceService = createTerminalService(ctx, {
    fsImpl: slowFs,
    nodePty: orderedPty,
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    existsFn: p => /powershell\.exe|cmd\.exe/iu.test(p),
    maxSessions: 1,
  })
  try {
    const p1 = raceService.createSession({ workspaceId: 'ws-a', shell: 'cmd' })
    const p2 = raceService.createSession({ workspaceId: 'ws-a', shell: 'cmd' })
    await assert.rejects(p2, error => error.code === 'too-many-sessions')
    resolveRealpath?.()
    const created = await p1
    await raceService.closeSession({ sessionId: created.sessionId })
  } finally {
    await raceService.dispose()
  }

  // 管道模式 child.stdin 触发 EPIPE 不应让宿主崩溃
  const { EventEmitter } = await import('node:events')
  const makeStream = () => {
    const ee = new EventEmitter()
    ee.destroyed = false
    ee.destroy = () => { ee.destroyed = true }
    ee.write = () => { ee.emit('error', Object.assign(new Error('EPIPE'), { code: 'EPIPE' })) }
    return ee
  }
  const fakeChild = Object.assign(new EventEmitter(), {
    pid: 5151,
    stdin: makeStream(),
    stdout: makeStream(),
    stderr: makeStream(),
    kill() { this.emit('close', 0) },
  })
  const epipeService = createTerminalService(ctx, {
    nodePty: false,
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    existsFn: p => /powershell\.exe|cmd\.exe/iu.test(p),
    spawnImpl: () => fakeChild,
  })
  try {
    const s = await epipeService.createSession({ workspaceId: 'ws-a', shell: 'cmd' })
    assert.doesNotThrow(() => epipeService.writeInput({ sessionId: s.sessionId, data: 'hi\r\n' }))
    await epipeService.closeSession({ sessionId: s.sessionId })
  } finally {
    await epipeService.dispose()
  }
}

await fs.rm(fixtureRoot, { recursive: true, force: true }).catch(() => {})

console.log('host-terminal: 全部断言通过')
