/**
 * 宿主端零依赖测试：真实临时工作区 + 假注册表 + 真实文件系统。
 * 测试夹具位于 test/.tmp/ 下，每次运行使用新目录，不自动删除。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createApiHandler } from '../src/host/api.js'
import {
  CodekitError,
  DEFAULT_IGNORED_DIRECTORIES,
  DEFAULT_LARGE_FILE_BYTES,
  DEFAULT_MAX_FILE_BYTES,
  createTreeService,
  naturalCompare,
  normalizeIgnoredDirectories,
  sortEntries,
} from '../src/host/tree.js'
import { listRegisteredWorkspaces } from '../src/host/workspaces.js'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempBase = path.join(packageRoot, 'test', '.tmp')
await fs.mkdir(tempBase, { recursive: true })
const fixtureRoot = await fs.mkdtemp(path.join(tempBase, 'host-'))

const workspaceA = path.join(fixtureRoot, 'Alpha')
const workspaceB = path.join(fixtureRoot, 'Beta workspace')
const workspaceFallback = path.join(fixtureRoot, 'Fallback')
for (const directory of [workspaceA, workspaceB, workspaceFallback]) {
  await fs.mkdir(directory, { recursive: true })
}

const ignoredDirectories = [
  '.git', 'node_modules', 'vendor', 'dist', 'build', '__pycache__', '.idea', '.vscode',
  '.next', '.nuxt', '.turbo', '.cache', 'coverage', 'docs',
]
for (const name of [...ignoredDirectories, 'src']) {
  await fs.mkdir(path.join(workspaceA, name), { recursive: true })
}
await fs.mkdir(path.join(workspaceA, 'src', 'deep'), { recursive: true })
await fs.mkdir(path.join(workspaceB, 'only'), { recursive: true })

const helloText = '你好，CodeKit!\n第二行\n'
await fs.writeFile(path.join(workspaceA, 'hello.txt'), helloText, 'utf8')
await fs.writeFile(path.join(workspaceA, 'empty.txt'), '', 'utf8')
await fs.writeFile(path.join(workspaceA, 'file10.txt'), 'ten\n', 'utf8')
await fs.writeFile(path.join(workspaceA, 'file2.txt'), 'two\n', 'utf8')
await fs.writeFile(path.join(workspaceA, 'README.md'), '# Alpha\n', 'utf8')
await fs.writeFile(path.join(workspaceA, 'package.json'), '{"name":"fixture"}\n', 'utf8')
await fs.writeFile(path.join(workspaceA, 'main.php'), '<?php echo 1;\n', 'utf8')
await fs.writeFile(path.join(workspaceA, 'size64.txt'), 'x'.repeat(64), 'utf8')
await fs.writeFile(path.join(workspaceA, 'big.txt'), 'y'.repeat(100), 'utf8')
await fs.writeFile(path.join(workspaceA, 'over2mb.txt'), Buffer.alloc(DEFAULT_MAX_FILE_BYTES + 1, 0x61))
await fs.writeFile(path.join(workspaceA, 'image.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))
await fs.writeFile(path.join(workspaceA, 'contains-nul.dat'), Buffer.from([0x61, 0x00, 0x62]))
await fs.writeFile(path.join(workspaceA, 'late-nul.txt'), Buffer.concat([Buffer.alloc(9000, 0x61), Buffer.from([0x00, 0x62])]))
await fs.writeFile(path.join(workspaceA, 'invalid.dat'), Buffer.from([0xc3, 0x28]))
await fs.writeFile(path.join(workspaceA, 'src', 'index.js'), 'export const answer = 42\n', 'utf8')
await fs.writeFile(path.join(workspaceA, 'src', 'deep', 'nested.ts'), 'export type Id = string\n', 'utf8')
await fs.writeFile(path.join(workspaceA, 'node_modules', 'pkg.js'), 'module.exports = 1\n', 'utf8')
await fs.writeFile(path.join(workspaceB, 'only', 'readme.md'), '# Beta\n', 'utf8')
await fs.writeFile(path.join(workspaceB, 'root.json'), '{"workspace":"beta"}\n', 'utf8')
await fs.writeFile(path.join(workspaceFallback, 'fallback.txt'), 'fallback\n', 'utf8')
await fs.writeFile(path.join(workspaceA, 'save-me.txt'), 'before\n', 'utf8')
await fs.writeFile(
  path.join(workspaceA, 'bom-save.txt'),
  Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('bom-before\n', 'utf8')]),
)
await fs.writeFile(path.join(workspaceA, 'small-save.txt'), 'small-before\n', 'utf8')
const outsideFile = path.join(fixtureRoot, 'outside.txt')
await fs.writeFile(outsideFile, 'outside secret\n', 'utf8')

let fileLinkCreated = false
try {
  await fs.symlink(outsideFile, path.join(workspaceA, 'escape.txt'), 'file')
  fileLinkCreated = true
} catch {
  // Windows 未开启开发者模式时可能禁止创建符号链接；其余边界测试仍然有效。
}
let directoryLinkCreated = false
try {
  await fs.symlink(fixtureRoot, path.join(workspaceA, 'escape-dir'), 'dir')
  directoryLinkCreated = true
} catch {
  // 同上。
}

const workspaces = [
  { id: 'ws-a', title: 'Alpha', defaultEnvironmentId: 'env-a' },
  { id: 'ws-a-dup', title: 'Duplicate Alpha', defaultEnvironmentId: 'env-a' },
  { id: 'ws-b', title: '', defaultEnvironmentId: 'env-b' },
  { id: 'ws-fallback', title: 'Fallback Workspace', defaultEnvironmentId: 'env-fallback' },
  { id: 'ws-missing', title: 'Missing', defaultEnvironmentId: 'env-missing' },
  { id: 'ws-no-env', title: 'No Environment' },
]
const environments = {
  mainDirectory(id) {
    if (id === 'env-a') return workspaceA
    if (id === 'env-b') return workspaceB
    throw new Error(`no main directory for ${id}`)
  },
  get(id) {
    if (id === 'env-fallback') return { resources: [{ kind: 'dir', path: workspaceFallback }] }
    return undefined
  },
}
const registry = { list: () => workspaces, environments }
const ctx = {
  get(name) {
    return name === 'workspaceRegistry' ? registry : undefined
  },
}

async function expectError(promise, code, status) {
  await assert.rejects(promise, error => {
    assert.ok(error instanceof CodekitError, `应抛出 CodekitError，实际：${error}`)
    assert.equal(error.code, code)
    assert.equal(error.status, status)
    return true
  })
}

function assertSortedDirectoryFirst(entries) {
  const firstFile = entries.findIndex(entry => entry.kind === 'file')
  if (firstFile >= 0) {
    assert.ok(entries.slice(firstFile).every(entry => entry.kind === 'file'), '目录必须全部排在文件前')
  }
  for (const kind of ['directory', 'file']) {
    const names = entries.filter(entry => entry.kind === kind).map(entry => entry.name)
    assert.deepEqual(names, [...names].sort(naturalCompare), `${kind} 应按名称自然排序`)
  }
}

// ------------------------------------------------------------ 工作区解析

const listed = listRegisteredWorkspaces(ctx)
assert.deepEqual(listed.map(item => item.id), ['ws-a', 'ws-b', 'ws-fallback'])
assert.equal(listed[0].title, 'Alpha')
assert.equal(listed[0].path, workspaceA)
assert.equal(listed[1].title, path.basename(workspaceB), '空标题应回退目录名')
assert.equal(listed[2].path, workspaceFallback, 'mainDirectory 失败时应回退 resources[0].path')
assert.deepEqual(listRegisteredWorkspaces({ get: () => undefined }), [], '没有工作区服务时返回空清单')

// ------------------------------------------------------------ 配置与排序

assert.equal(DEFAULT_MAX_FILE_BYTES, 2 * 1024 * 1024)
assert.equal(DEFAULT_LARGE_FILE_BYTES, 1024 * 1024)
assert.ok(DEFAULT_IGNORED_DIRECTORIES.includes('node_modules'))
assert.ok(DEFAULT_IGNORED_DIRECTORIES.includes('.git'))
assert.deepEqual(
  normalizeIgnoredDirectories(['dist', ' Dist ', '../bad', 'a/b', '', 42, 'dist']),
  ['dist'],
  '忽略配置应大小写不敏感去重、去空白并过滤带路径分隔符的非法名字',
)
assert.deepEqual(normalizeIgnoredDirectories([]), [], '显式空数组表示不忽略')
assert.ok(normalizeIgnoredDirectories(undefined).includes('node_modules'))
assert.ok(naturalCompare('file2.txt', 'file10.txt') < 0)
assert.ok(naturalCompare('Dir2', 'Dir10') < 0)
assert.ok(naturalCompare('alpha', 'Beta') < 0, '自然排序忽略大小写')
assert.equal(naturalCompare('Same', 'same'), -1, '仅大小写不同时小写在前')
assert.deepEqual(
  sortEntries([
    { name: 'zeta10', kind: 'file' },
    { name: 'zeta2', kind: 'file' },
    { name: 'src', kind: 'directory' },
    { name: 'Alpha', kind: 'file' },
    { name: 'alpha', kind: 'file' },
  ]).map(entry => `${entry.kind}:${entry.name}`),
  ['directory:src', 'file:Alpha', 'file:alpha', 'file:zeta2', 'file:zeta10'],
)

// ------------------------------------------------------------ 服务与懒加载

const service = createTreeService(ctx)
const smallLimitService = createTreeService(ctx, { maxFileBytes: 64 })
const noIgnoredService = createTreeService(ctx, { ignoredDirectories: [] })

const boot = await service.bootstrap({ workspaceId: 'ws-a' })
assert.equal(boot.bound, true)
assert.equal(boot.workspace.id, 'ws-a')
assert.equal(boot.maxFileBytes, DEFAULT_MAX_FILE_BYTES)
assert.equal(boot.largeFileBytes, DEFAULT_LARGE_FILE_BYTES)
assert.ok(boot.ignoredDirectories.includes('node_modules'))
assert.ok(!boot.ignoredDirectories.includes('docs'), '默认配置不应该混入 docs')

const unboundBoot = await service.bootstrap({})
assert.equal(unboundBoot.bound, false)
assert.equal(unboundBoot.workspace, null)

const rootListing = await service.listDirectory({ workspaceId: 'ws-a' })
const rootEntries = rootListing.entries
assert.equal(rootListing.path, '')
assertSortedDirectoryFirst(rootEntries)
const rootNames = rootEntries.map(entry => entry.name)
for (const name of ['src', 'docs', 'node_modules', '.git', 'README.md', 'hello.txt', 'file2.txt', 'file10.txt', 'image.png']) {
  assert.ok(rootNames.includes(name), `根层应列出 ${name}`)
}
assert.ok(rootNames.indexOf('src') < rootNames.indexOf('hello.txt'), '目录在文件前')
assert.ok(rootNames.indexOf('file2.txt') < rootNames.indexOf('file10.txt'), 'file2 在 file10 前')
assert.equal(rootNames.includes('index.js'), false, '根层不能递归返回 src/index.js')
assert.equal(rootNames.includes('nested.ts'), false, '根层不能递归返回深层文件')
assert.equal(rootNames.includes('escape.txt'), false, '符号链接不进入文件树')
assert.equal(rootNames.includes('escape-dir'), false, '目录符号链接不进入文件树')
for (const entry of rootEntries) {
  assert.equal('children' in entry, false, '目录条目不能携带递归子项')
}
const ignoredFlags = Object.fromEntries(rootEntries.map(entry => [entry.name, entry.ignored]))
assert.equal(ignoredFlags['node_modules'], true)
assert.equal(ignoredFlags['.git'], true)
assert.equal(ignoredFlags['coverage'], true)
assert.equal(ignoredFlags.docs, false, '未在默认忽略清单中的目录保持可见')
assert.equal(ignoredFlags.src, false)
assert.equal(ignoredFlags['hello.txt'], false, '文件不应用目录忽略标记')

const srcListing = await service.listDirectory({ workspaceId: 'ws-a', path: 'src' })
assertSortedDirectoryFirst(srcListing.entries)
assert.deepEqual(srcListing.entries.map(entry => `${entry.kind}:${entry.path}`), [
  'directory:src/deep',
  'file:src/index.js',
])
const deepListing = await service.listDirectory({ workspaceId: 'ws-a', path: 'src/deep' })
assert.deepEqual(deepListing.entries.map(entry => entry.name), ['nested.ts'], '只读取被展开的深层目录')
const noIgnoredListing = await noIgnoredService.listDirectory({ workspaceId: 'ws-a' })
assert.equal(noIgnoredListing.entries.find(entry => entry.name === '.git').ignored, false)

await expectError(service.listDirectory({ workspaceId: 'unknown' }), 'workspace-not-bound', 404)
await expectError(service.listDirectory({}), 'workspace-not-bound', 404)
await expectError(service.listDirectory({ workspaceId: 'ws-a', path: '../outside' }), 'invalid-path', 400)
await expectError(service.listDirectory({ workspaceId: 'ws-a', path: 'src/../../outside' }), 'invalid-path', 400)
await expectError(service.listDirectory({ workspaceId: 'ws-a', path: 'src\\deep' }), 'invalid-path', 400)
await expectError(service.listDirectory({ workspaceId: 'ws-a', path: '/etc' }), 'path-not-relative', 400)
await expectError(service.listDirectory({ workspaceId: 'ws-a', path: 'does-not-exist' }), 'path-not-found', 404)
if (directoryLinkCreated) {
  await expectError(
    service.listDirectory({ workspaceId: 'ws-a', path: 'escape-dir' }),
    'symlink-not-supported',
    400,
  )
}

// ------------------------------------------------------------ 只读文件

const hello = await service.readFile({ workspaceId: 'ws-a', path: 'hello.txt' })
assert.equal(hello.kind, 'text')
assert.equal(hello.text, helloText)
assert.equal(hello.size, Buffer.byteLength(helloText, 'utf8'))
assert.equal(typeof hello.mtimeMs, 'number')
const empty = await service.readFile({ workspaceId: 'ws-a', path: 'empty.txt' })
assert.equal(empty.kind, 'text')
assert.equal(empty.text, '')
assert.equal(empty.size, 0)
assert.equal(typeof empty.mtimeMs, 'number')
assert.equal((await service.readFile({ workspaceId: 'ws-a', path: 'main.php' })).kind, 'text')
assert.equal((await service.readFile({ workspaceId: 'ws-a', path: 'package.json' })).kind, 'text')
assert.equal((await smallLimitService.readFile({ workspaceId: 'ws-a', path: 'size64.txt' })).kind, 'text', '恰好等于上限应允许')
assert.deepEqual(await smallLimitService.readFile({ workspaceId: 'ws-a', path: 'big.txt' }), {
  kind: 'too-large',
  size: 100,
  limit: 64,
})
assert.deepEqual(await service.readFile({ workspaceId: 'ws-a', path: 'over2mb.txt' }), {
  kind: 'too-large',
  size: DEFAULT_MAX_FILE_BYTES + 1,
  limit: DEFAULT_MAX_FILE_BYTES,
})
assert.deepEqual(await service.readFile({ workspaceId: 'ws-a', path: 'image.png' }), {
  kind: 'binary',
  size: 6,
  reason: 'binary',
})
assert.deepEqual(await service.readFile({ workspaceId: 'ws-a', path: 'contains-nul.dat' }), {
  kind: 'binary',
  size: 3,
  reason: 'binary',
})
assert.deepEqual(await service.readFile({ workspaceId: 'ws-a', path: 'late-nul.txt' }), {
  kind: 'binary',
  size: 9002,
  reason: 'binary',
}, '8 KB 之后的 NUL 字节也必须拦截为 binary')
assert.deepEqual(await service.readFile({ workspaceId: 'ws-a', path: 'invalid.dat' }), {
  kind: 'binary',
  size: 2,
  reason: 'unsupported-encoding',
})
await expectError(service.readFile({ workspaceId: 'ws-a' }), 'path-required', 400)
await expectError(service.readFile({ workspaceId: 'ws-a', path: '../outside.txt' }), 'invalid-path', 400)
await expectError(service.readFile({ workspaceId: 'ws-a', path: 'src/../../outside.txt' }), 'invalid-path', 400)
await expectError(service.readFile({ workspaceId: 'ws-a', path: 'src\\index.js' }), 'invalid-path', 400)
await expectError(service.readFile({ workspaceId: 'ws-a', path: '/etc/passwd' }), 'path-not-relative', 400)
await expectError(service.readFile({ workspaceId: 'ws-a', path: 'missing.txt' }), 'path-not-found', 404)
await assert.rejects(service.readFile({ workspaceId: 'ws-a', path: 'src' }), error => {
  assert.ok(error instanceof CodekitError)
  assert.equal(error.status, 400)
  assert.ok(['not-a-file', 'invalid-path'].includes(error.code))
  return true
})
if (fileLinkCreated) {
  await expectError(service.readFile({ workspaceId: 'ws-a', path: 'escape.txt' }), 'symlink-not-supported', 400)
}

// ------------------------------------------------------------ 保存与并发校验

const saveTarget = path.join(workspaceA, 'save-me.txt')
const oldTime = new Date(Date.now() - 60_000)
await fs.utimes(saveTarget, oldTime, oldTime)
const beforeSave = await service.readFile({ workspaceId: 'ws-a', path: 'save-me.txt' })
assert.equal(beforeSave.kind, 'text')
const savedText = 'after // 修改\n第二行\n'
const saved = await service.saveFile({
  workspaceId: 'ws-a',
  path: 'save-me.txt',
  text: savedText,
  expectedMtimeMs: beforeSave.mtimeMs,
})
assert.equal(saved.size, Buffer.byteLength(savedText, 'utf8'))
assert.equal(typeof saved.mtimeMs, 'number')
const afterSave = await service.readFile({ workspaceId: 'ws-a', path: 'save-me.txt' })
assert.equal(afterSave.kind, 'text')
assert.equal(afterSave.text, savedText)
assert.equal(afterSave.size, saved.size)
assert.ok(Math.abs(afterSave.mtimeMs - saved.mtimeMs) <= 0.001)

const bomBefore = await service.readFile({ workspaceId: 'ws-a', path: 'bom-save.txt' })
assert.equal(bomBefore.kind, 'text')
assert.equal(bomBefore.text, 'bom-before\n', '编辑器缓冲不应包含 BOM 字符')
const bomSavedText = 'bom-after\n第二行\n'
const bomSaved = await service.saveFile({
  workspaceId: 'ws-a',
  path: 'bom-save.txt',
  text: bomSavedText,
  expectedMtimeMs: bomBefore.mtimeMs,
})
assert.equal(bomSaved.size, Buffer.byteLength(bomSavedText, 'utf8') + 3)
assert.deepEqual(
  await fs.readFile(path.join(workspaceA, 'bom-save.txt')),
  Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(bomSavedText, 'utf8')]),
  '保存已打开的 BOM 文件时必须保留原 BOM',
)

await expectError(service.saveFile({
  workspaceId: 'ws-a',
  path: 'save-me.txt',
  text: 'stale overwrite',
  expectedMtimeMs: beforeSave.mtimeMs,
}), 'file-changed', 409)
assert.equal((await service.readFile({ workspaceId: 'ws-a', path: 'save-me.txt' })).text, savedText, '并发冲突不得覆盖文件')
assert.equal(await fs.readFile(saveTarget, 'utf8'), savedText)

await expectError(service.saveFile({
  workspaceId: 'ws-a',
  path: 'save-me.txt',
  text: 'x',
}), 'version-required', 400)
await expectError(service.saveFile({
  workspaceId: 'ws-a',
  path: 'save-me.txt',
  text: null,
  expectedMtimeMs: afterSave.mtimeMs,
}), 'invalid-text', 400)
await expectError(service.saveFile({
  workspaceId: 'ws-a',
  path: 'save-me.txt',
  text: 'a\0b',
  expectedMtimeMs: afterSave.mtimeMs,
}), 'invalid-text', 400)
await expectError(service.saveFile({
  workspaceId: 'ws-a',
  path: '../outside.txt',
  text: 'x',
  expectedMtimeMs: 1,
}), 'invalid-path', 400)
await expectError(service.saveFile({
  workspaceId: 'ws-a',
  path: 'missing-save.txt',
  text: 'x',
  expectedMtimeMs: 1,
}), 'path-not-found', 404)
await expectError(service.saveFile({
  workspaceId: 'ws-a',
  path: 'src',
  text: 'x',
  expectedMtimeMs: 1,
}), 'not-a-file', 400)
if (fileLinkCreated) {
  await expectError(service.saveFile({
    workspaceId: 'ws-a',
    path: 'escape.txt',
    text: 'x',
    expectedMtimeMs: 1,
  }), 'symlink-not-supported', 400)
}

const smallBefore = await smallLimitService.readFile({ workspaceId: 'ws-a', path: 'small-save.txt' })
assert.equal(smallBefore.kind, 'text')
await expectError(smallLimitService.saveFile({
  workspaceId: 'ws-a',
  path: 'small-save.txt',
  text: 'x'.repeat(65),
  expectedMtimeMs: smallBefore.mtimeMs,
}), 'file-too-large', 413)
assert.equal(await fs.readFile(path.join(workspaceA, 'small-save.txt'), 'utf8'), 'small-before\n')

// ------------------------------------------------------------ HTTP 路由

let fakeIndexSnapshotCalls = 0
let fakeIndexRefreshCalls = 0
const fakeIndexSnapshot = {
  revision: 3,
  generatedAt: 123,
  building: false,
  files: [{ workspaceId: 'ws-a', relativePath: 'src/index.js', fileName: 'index.js', lowerFileName: 'index.js' }],
  stats: { total: 1, maxFilesPerWorkspace: 50_000, truncatedWorkspaces: [], workspaceErrors: [] },
}
const api = createApiHandler({
  service,
  apiPath: '/dsh-codekit/api',
  indexService: {
    async getSnapshot() { fakeIndexSnapshotCalls += 1; return { ...fakeIndexSnapshot, building: true } },
    async refresh() { fakeIndexRefreshCalls += 1; return fakeIndexSnapshot },
  },
})

function makeRequest(method, url, bodyText = '') {
  return {
    method,
    url,
    headers: {
      'content-type': 'application/json',
      'x-dsh-codekit': '1',
      'sec-fetch-site': 'same-origin',
    },
    async *[Symbol.asyncIterator]() {
      if (bodyText.length > 0) yield Buffer.from(bodyText, 'utf8')
    },
  }
}

function makeResponse() {
  const state = { status: null, headers: null, body: '' }
  return {
    state,
    writeHead(status, headers) {
      state.status = status
      state.headers = headers
    },
    end(body) {
      state.body = body
    },
  }
}

async function callApi(method, url, payload) {
  const request = makeRequest(method, url, payload === undefined ? '' : (typeof payload === 'string' ? payload : JSON.stringify(payload)))
  const response = makeResponse()
  await api(request, response)
  return { status: response.state.status, headers: response.state.headers, json: JSON.parse(response.state.body) }
}

{
  const response = await callApi('POST', '/dsh-codekit/api/bootstrap', { workspaceId: 'ws-a' })
  assert.equal(response.status, 200)
  assert.equal(response.json.ok, true)
  assert.equal(response.json.value.bound, true)
  assert.equal(response.json.value.workspace.id, 'ws-a')
  assert.match(response.headers['content-type'], /application\/json/)
  assert.equal(response.headers['cache-control'], 'no-store')
}
{
  // 权威 sessionId 解析：无 workspaceRegistry 时也能解析 sessions 中的本地目录；远端 exec-host 必须拒绝。
  const sessionCtx = {
    get(name) {
      if (name === 'sessions') {
        return {
          get(id) {
            if (id === 's-local') return { cwd: workspaceA }
            if (id === 's-remote') return { cwd: workspaceA, remote: true }
            if (id === 's-empty') return {}
            return undefined
          },
        }
      }
      if (name === 'workingDirectory') {
        return { host: session => (session.remote ? 'ssh://remote' : null) }
      }
      return undefined
    },
  }
  const sessionService = createTreeService(sessionCtx)
  const localBoot = await sessionService.bootstrap({ sessionId: 's-local' })
  assert.equal(localBoot.bound, true)
  assert.equal(localBoot.workspace.path, workspaceA)
  const remoteBoot = await sessionService.bootstrap({ sessionId: 's-remote', workspaceId: 'ws-a' })
  assert.equal(remoteBoot.bound, false)
  assert.equal(remoteBoot.workspace, null)
  const emptyBoot = await sessionService.bootstrap({ sessionId: 's-empty' })
  assert.equal(emptyBoot.bound, false)
  await expectError(sessionService.listDirectory({ sessionId: 's-remote' }), 'workspace-not-bound', 404)
  await expectError(sessionService.readFile({ sessionId: 's-empty', path: 'hello.txt' }), 'workspace-not-bound', 404)
  await expectError(sessionService.saveFile({ sessionId: 's-empty', path: 'hello.txt', text: 'x', expectedMtimeMs: 1 }), 'workspace-not-bound', 404)
}
{
  const response = await callApi('POST', '/dsh-codekit/api/listDirectory', { workspaceId: 'ws-a', path: 'src' })
  assert.equal(response.status, 200)
  assert.deepEqual(response.json.value.entries.map(entry => entry.name), ['deep', 'index.js'])
}
{
  const response = await callApi('POST', '/dsh-codekit/api/pathIndex', {})
  assert.equal(response.status, 200)
  assert.equal(response.json.value.building, true)
  assert.equal(response.json.value.files[0].relativePath, 'src/index.js')
  assert.equal(fakeIndexSnapshotCalls, 1)
  const refreshed = await callApi('POST', '/dsh-codekit/api/refreshPathIndex', {})
  assert.equal(refreshed.status, 200)
  assert.equal(refreshed.json.value.building, false)
  assert.equal(fakeIndexRefreshCalls, 1)
  const missingHandler = createApiHandler({ service, apiPath: '/dsh-codekit/api' })
  const missingRequest = makeRequest('POST', '/dsh-codekit/api/pathIndex', '{}')
  const missingResponse = makeResponse()
  await missingHandler(missingRequest, missingResponse)
  assert.equal(missingResponse.state.status, 503)
  assert.equal(JSON.parse(missingResponse.state.body).error.code, 'index-unavailable')
}
{
  const response = await callApi('POST', '/dsh-codekit/api/readFile', { workspaceId: 'ws-a', path: 'hello.txt' })
  assert.equal(response.status, 200)
  assert.equal(response.json.value.text, helloText)
}
{
  const readResponse = await callApi('POST', '/dsh-codekit/api/readFile', { workspaceId: 'ws-a', path: 'save-me.txt' })
  assert.equal(readResponse.status, 200)
  const largeText = `// ${'a'.repeat(70 * 1024)}\n`
  const response = await callApi('POST', '/dsh-codekit/api/saveFile', {
    workspaceId: 'ws-a',
    path: 'save-me.txt',
    text: largeText,
    expectedMtimeMs: readResponse.json.value.mtimeMs,
  })
  assert.equal(response.status, 200)
  assert.equal(response.json.value.size, Buffer.byteLength(largeText, 'utf8'), '保存请求体上限应允许超过 64 KiB 的文本')
  assert.equal(await fs.readFile(saveTarget, 'utf8'), largeText)
  const verify = await callApi('POST', '/dsh-codekit/api/readFile', { workspaceId: 'ws-a', path: 'save-me.txt' })
  assert.equal(verify.json.value.text, largeText)
  const stale = await callApi('POST', '/dsh-codekit/api/saveFile', {
    workspaceId: 'ws-a',
    path: 'save-me.txt',
    text: 'stale',
    expectedMtimeMs: readResponse.json.value.mtimeMs,
  })
  assert.equal(stale.status, 409)
  assert.equal(stale.json.error.code, 'file-changed')
}
{
  const response = await callApi('GET', '/dsh-codekit/api/bootstrap')
  assert.equal(response.status, 405)
  assert.equal(response.json.error.code, 'method-not-allowed')
}
{
  const response = await callApi('POST', '/dsh-codekit/api/nope', {})
  assert.equal(response.status, 404)
  assert.equal(response.json.error.code, 'unknown-action')
}
{
  const response = await callApi('POST', '/elsewhere/bootstrap', {})
  assert.equal(response.status, 404)
  assert.equal(response.json.error.code, 'unknown-endpoint')
}
{
  const response = await callApi('POST', '/dsh-codekit/api/readFile', '{not json')
  assert.equal(response.status, 400)
  assert.equal(response.json.error.code, 'body-invalid')
}
{
  const response = await callApi('POST', '/dsh-codekit/api/readFile', {
    workspaceId: 'ws-a',
    path: '../outside.txt',
  })
  assert.equal(response.status, 400)
  assert.equal(response.json.error.code, 'invalid-path')
}
{
  const response = await callApi('POST', '/dsh-codekit/api/bootstrap', 'x'.repeat(64 * 1024 + 1))
  assert.equal(response.status, 413)
  assert.equal(response.json.error.code, 'body-too-large')
}
{
  const response = await callApi('POST', '/dsh-codekit/api/saveFile', 'x'.repeat(8 * 1024 * 1024 + 1))
  assert.equal(response.status, 413)
  assert.equal(response.json.error.code, 'body-too-large')
}

console.log('host-tree: 全部断言通过')
