/**
 * 文件树写操作测试：名称校验、多级新建、重命名、回收站/永久删除、局部索引同步与系统打开。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createApiHandler } from '../src/host/api.js'
import { createPathIndexService } from '../src/host/path-index.js'
import {
  createFileOpsService,
  detectExternalEditors,
  explorerTarget,
  validateCreateRelativePath,
  validateEditorExecutable,
  validateEntrySegment,
  validateRenameName,
} from '../src/host/file-ops.js'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempBase = path.join(packageRoot, 'test', '.tmp')
await fs.mkdir(tempBase, { recursive: true })
const fixtureRoot = await fs.mkdtemp(path.join(tempBase, 'fileops-'))
const workspacePath = path.join(fixtureRoot, 'Alpha Workspace 中文')
await fs.mkdir(path.join(workspacePath, 'src'), { recursive: true })
await fs.mkdir(path.join(workspacePath, 'docs'), { recursive: true })
await fs.mkdir(path.join(workspacePath, 'folder', 'nested'), { recursive: true })
await fs.mkdir(path.join(workspacePath, 'empty-folder'), { recursive: true })
await fs.writeFile(path.join(workspacePath, 'src', 'index.js'), 'export const answer = 42\n', 'utf8')
await fs.writeFile(path.join(workspacePath, 'docs', 'readme.md'), '# Docs\n', 'utf8')
await fs.writeFile(path.join(workspacePath, 'existing.txt'), 'existing\n', 'utf8')
await fs.writeFile(path.join(workspacePath, 'folder', 'nested', 'deep.txt'), 'deep\n', 'utf8')
let linkedParentReady = false
try {
  await fs.symlink(path.join(workspacePath, 'src'), path.join(workspacePath, 'linked-src'), process.platform === 'win32' ? 'junction' : 'dir')
  linkedParentReady = true
} catch {
  // Windows 未开启开发者模式时可能无法创建目录链接；其余测试仍然有效。
}

const workspaces = [{ id: 'ws-a', title: 'Alpha', defaultEnvironmentId: 'env-a' }]
const ctx = {
  get(name) {
    return name === 'workspaceRegistry'
      ? {
        list: () => workspaces,
        environments: { mainDirectory: () => workspacePath, get() { return undefined } },
      }
      : undefined
  },
}

const indexCalls = []
const indexService = {
  async addFile(workspaceId, relativePath) { indexCalls.push(['addFile', workspaceId, relativePath]) },
  async renamePath(workspaceId, oldPath, newPath) { indexCalls.push(['renamePath', workspaceId, oldPath, newPath]) },
  async removePath(workspaceId, relativePath) { indexCalls.push(['removePath', workspaceId, relativePath]) },
}
const trashed = []
let launched = null
const service = createFileOpsService(ctx, {
  indexService,
  electronShell: null,
  trashItem: async target => {
    trashed.push(target)
    await fs.rm(target, { recursive: true, force: false })
  },
  launchEditor: async payload => {
    launched = payload
    return { ok: true }
  },
})

// ------------------------------------------------------------ 名称与路径校验

assert.equal(validateEntrySegment('notes.md'), 'notes.md')
assert.equal(validateEntrySegment('中文 名称.txt'), '中文 名称.txt')
for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'a:b', 'bad?', 'CON', 'con.txt', 'COM1', 'name.', 'name ', 'x'.repeat(256)]) {
  assert.throws(() => validateEntrySegment(bad), error => error.code === 'invalid-name', `应拒绝非法名称：${bad}`)
}
assert.equal(validateCreateRelativePath('utils/format.ts', 'file'), 'utils/format.ts')
assert.throws(() => validateCreateRelativePath('a//b.txt', 'file'), error => error.code === 'invalid-name')
assert.throws(() => validateCreateRelativePath('../x.txt', 'file'), error => error.code === 'invalid-name')
assert.throws(() => validateCreateRelativePath('/root.txt', 'file'), error => error.code === 'invalid-name')
assert.throws(() => validateCreateRelativePath('a/b', 'folder'), error => error.code === 'invalid-name')
assert.equal(validateRenameName('新名字.txt'), '新名字.txt')
assert.throws(() => validateRenameName('a/b'), error => error.code === 'invalid-name')

// ------------------------------------------------------------ 新建

const createdFile = await service.createEntry({ workspaceId: 'ws-a', parentPath: 'src', name: 'new.txt', kind: 'file' })
assert.equal(createdFile.relativePath, 'src/new.txt')
assert.equal(createdFile.kind, 'file')
assert.equal(await fs.readFile(path.join(workspacePath, 'src', 'new.txt'), 'utf8'), '')
assert.deepEqual(indexCalls.at(-1), ['addFile', { workspaceId: 'ws-a', parentPath: 'src', name: 'new.txt', kind: 'file' }, 'src/new.txt'])

const nested = await service.createEntry({ workspaceId: 'ws-a', parentPath: 'src', name: 'utils/format.ts', kind: 'file' })
assert.equal(nested.relativePath, 'src/utils/format.ts')
assert.equal(nested.name, 'format.ts')
assert.deepEqual(nested.createdDirectories, ['src/utils'])
assert.equal((await fs.stat(path.join(workspacePath, 'src', 'utils'))).isDirectory(), true)
assert.equal(await fs.readFile(path.join(workspacePath, 'src', 'utils', 'format.ts'), 'utf8'), '')
assert.deepEqual(indexCalls.at(-1), ['addFile', { workspaceId: 'ws-a', parentPath: 'src', name: 'utils/format.ts', kind: 'file' }, 'src/utils/format.ts'])

const folder = await service.createEntry({ workspaceId: 'ws-a', parentPath: '', name: 'New Folder 中文', kind: 'folder' })
assert.equal(folder.relativePath, 'New Folder 中文')
assert.equal((await fs.stat(path.join(workspacePath, 'New Folder 中文'))).isDirectory(), true)

await assert.rejects(
  service.createEntry({ workspaceId: 'ws-a', parentPath: 'src', name: 'index.js', kind: 'file' }),
  error => error.code === 'already-exists',
)
await assert.rejects(
  service.createEntry({ workspaceId: 'ws-a', parentPath: '', name: 'New Folder 中文', kind: 'folder' }),
  error => error.code === 'already-exists',
)
await assert.rejects(
  service.createEntry({ workspaceId: 'ws-a', parentPath: 'src', name: 'index.js/child.txt', kind: 'file' }),
  error => error.code === 'already-exists',
)
await assert.rejects(
  service.createEntry({ workspaceId: 'ws-missing', parentPath: '', name: 'x.txt', kind: 'file' }),
  error => error.code === 'workspace-not-bound',
)
if (linkedParentReady) {
  await assert.rejects(
    service.createEntry({ workspaceId: 'ws-a', parentPath: 'linked-src', name: 'through-link.txt', kind: 'file' }),
    error => error.code === 'symlink-not-supported',
    '不得通过工作区内的符号链接目录创建文件',
  )
  assert.equal(await fs.stat(path.join(workspacePath, 'src', 'through-link.txt')).then(() => true, () => false), false)
  await assert.rejects(
    service.renameEntry({ workspaceId: 'ws-a', relativePath: 'linked-src/new.txt', newName: 'linked-new.txt' }),
    error => error.code === 'symlink-not-supported',
    '不得通过符号链接目录重命名文件',
  )
  await assert.rejects(
    service.prepareDelete({ workspaceId: 'ws-a', relativePath: 'linked-src/new.txt' }),
    error => error.code === 'symlink-not-supported',
    '不得通过符号链接目录删除文件',
  )
}

// ------------------------------------------------------------ 重命名

await fs.writeFile(path.join(workspacePath, 'rename-me.txt'), 'keep me\n', 'utf8')
const renamedFile = await service.renameEntry({ workspaceId: 'ws-a', relativePath: 'rename-me.txt', newName: 'renamed.txt' })
assert.equal(renamedFile.newPath, 'renamed.txt')
assert.equal(renamedFile.kind, 'file')
assert.equal(await fs.readFile(path.join(workspacePath, 'renamed.txt'), 'utf8'), 'keep me\n')
await assert.rejects(fs.stat(path.join(workspacePath, 'rename-me.txt')))
assert.deepEqual(indexCalls.at(-1), ['renamePath', { workspaceId: 'ws-a', relativePath: 'rename-me.txt', newName: 'renamed.txt' }, 'rename-me.txt', 'renamed.txt'])

const renamedFolder = await service.renameEntry({ workspaceId: 'ws-a', relativePath: 'folder', newName: '重命名目录' })
assert.equal(renamedFolder.newPath, '重命名目录')
assert.equal(renamedFolder.kind, 'folder')
assert.equal(await fs.readFile(path.join(workspacePath, '重命名目录', 'nested', 'deep.txt'), 'utf8'), 'deep\n')
assert.deepEqual(indexCalls.at(-1), ['renamePath', { workspaceId: 'ws-a', relativePath: 'folder', newName: '重命名目录' }, 'folder', '重命名目录'])
await assert.rejects(fs.stat(path.join(workspacePath, 'folder')))

await assert.rejects(
  service.renameEntry({ workspaceId: 'ws-a', relativePath: 'renamed.txt', newName: 'existing.txt' }),
  error => error.code === 'already-exists',
)
await assert.rejects(
  service.renameEntry({ workspaceId: 'ws-a', relativePath: 'renamed.txt', newName: 'bad?name' }),
  error => error.code === 'invalid-name',
)
await assert.rejects(
  service.renameEntry({ workspaceId: 'ws-a', relativePath: '', newName: 'x' }),
  error => error.code === 'path-required' || error.code === 'invalid-path',
)

// ------------------------------------------------------------ 回收站与永久删除

const prepFolder = await service.prepareDelete({ workspaceId: 'ws-a', relativePath: '重命名目录' })
assert.equal(prepFolder.kind, 'folder')
assert.equal(prepFolder.nonEmpty, true)
assert.equal(prepFolder.trashSupported, true)
const deletedFolder = await service.deleteEntry({ workspaceId: 'ws-a', relativePath: '重命名目录' })
assert.equal(deletedFolder.via, 'trash')
assert.equal(trashed.length, 1)
assert.deepEqual(indexCalls.at(-1), ['removePath', { workspaceId: 'ws-a', relativePath: '重命名目录' }, '重命名目录'])
await assert.rejects(fs.stat(path.join(workspacePath, '重命名目录')))

const prepFile = await service.prepareDelete({ workspaceId: 'ws-a', relativePath: 'renamed.txt' })
assert.equal(prepFile.kind, 'file')
assert.equal(prepFile.nonEmpty, false)
const deletedFile = await service.deleteEntry({ workspaceId: 'ws-a', relativePath: 'renamed.txt' })
assert.equal(deletedFile.via, 'trash')
await assert.rejects(fs.stat(path.join(workspacePath, 'renamed.txt')))
await assert.rejects(
  service.deleteEntry({ workspaceId: 'ws-a', relativePath: '' }),
  error => error.code === 'path-required' || error.code === 'invalid-path',
)

const permanentPath = path.join(workspacePath, 'permanent.txt')
await fs.writeFile(permanentPath, 'remove forever\n', 'utf8')
const permanentService = createFileOpsService(ctx, { indexService, electronShell: null, trashItem: null })
const prepPermanent = await permanentService.prepareDelete({ workspaceId: 'ws-a', relativePath: 'permanent.txt' })
assert.equal(prepPermanent.trashSupported, false, '无回收站能力时必须提前告知客户端')
await assert.rejects(
  permanentService.deleteEntry({ workspaceId: 'ws-a', relativePath: 'permanent.txt' }),
  error => error.code === 'permanent-confirmation-required',
)
assert.equal(await fs.readFile(permanentPath, 'utf8'), 'remove forever\n')
const permanentResult = await permanentService.deleteEntry({
  workspaceId: 'ws-a',
  relativePath: 'permanent.txt',
  confirmPermanent: true,
})
assert.equal(permanentResult.via, 'permanent')
await assert.rejects(fs.stat(permanentPath))

// ------------------------------------------------------------ 文件管理器显示

const openRequests = []
const desktopService = {
  canOpen: () => true,
  async open(request) {
    openRequests.push(request)
    return { opened: true }
  },
}
const revealService = createFileOpsService(ctx, { indexService, desktopService, electronShell: null })
await revealService.reveal({ workspaceId: 'ws-a', relativePath: 'src/index.js' })
assert.equal(openRequests.at(-1).action, 'reveal')
assert.equal(openRequests.at(-1).path, path.join(await fs.realpath(workspacePath), 'src', 'index.js'))
await revealService.reveal({ workspaceId: 'ws-a', relativePath: '' })
assert.equal(openRequests.at(-1).action, undefined)
assert.equal(openRequests.at(-1).path, await fs.realpath(workspacePath))
await revealService.reveal({ workspaceId: 'ws-a', relativePath: 'docs' })
assert.equal(openRequests.at(-1).action, undefined)
assert.equal(openRequests.at(-1).path, path.join(await fs.realpath(workspacePath), 'docs'))

const shellCalls = []
const shellFallback = createFileOpsService(ctx, {
  indexService,
  desktopService: null,
  electronShell: {
    showItemInFolder(target) { shellCalls.push(['show', target]) },
    async openPath(target) { shellCalls.push(['open', target]); return '' },
  },
})
await shellFallback.reveal({ workspaceId: 'ws-a', relativePath: 'src/index.js' })
assert.equal(shellCalls.at(-1)[0], 'show')
await shellFallback.reveal({ workspaceId: 'ws-a', relativePath: 'docs' })
assert.equal(shellCalls.at(-1)[0], 'open')

const explorer = explorerTarget('D:\\My Folder 中文\\a, b=c.txt')
assert.ok(explorer.startsWith('file:///D:/My%20Folder%20中文/'))
assert.ok(explorer.includes('%2C') && explorer.includes('%3D'), 'Explorer 目标应转义逗号与等号')

// ------------------------------------------------------------ 外部编辑器

const fakeEditor = path.join(fixtureRoot, 'My Editor.exe')
await fs.writeFile(fakeEditor, '', 'utf8')
if (process.platform !== 'win32') await fs.chmod(fakeEditor, 0o755)
const editorService = createFileOpsService(ctx, {
  indexService,
  externalEditorPath: fakeEditor,
  electronShell: null,
  launchEditor: async payload => {
    launched = payload
    return { ok: true }
  },
})
// 客户端不得通过 HTTP 传入任意可执行文件路径
await assert.rejects(
  editorService.openExternal({ workspaceId: 'ws-a', relativePath: 'src/index.js', editorPath: fakeEditor }),
  error => error.code === 'editor-path-not-allowed' && error.status === 400,
)
await assert.rejects(
  editorService.externalEditorInfo({ editorPath: fakeEditor }),
  error => error.code === 'editor-path-not-allowed' && error.status === 400,
)
// 宿主侧可信配置可通过 configured / auto 使用
const editorResult = await editorService.openExternal({
  workspaceId: 'ws-a',
  relativePath: 'src/index.js',
  preference: 'configured',
})
assert.equal(editorResult.editor, 'My Editor')
assert.equal(launched.executable, await fs.realpath(fakeEditor))
assert.equal(launched.file, await fs.realpath(path.join(workspacePath, 'src', 'index.js')))
const editorInfo = await editorService.externalEditorInfo({})
assert.equal(editorInfo.config.configured, true)
assert.equal(editorInfo.config.valid, true)
assert.equal(editorInfo.config.label, 'My Editor')
await assert.rejects(
  editorService.openExternal({ workspaceId: 'ws-a', relativePath: 'src/index.js', preference: 'invalid-editor' }),
  error => error.code === 'editor-invalid',
)
const missingConfigured = createFileOpsService(ctx, {
  indexService,
  externalEditorPath: path.join(fixtureRoot, 'missing.exe'),
  electronShell: null,
})
await assert.rejects(
  missingConfigured.openExternal({ workspaceId: 'ws-a', relativePath: 'src/index.js', preference: 'configured' }),
  error => error.code === 'editor-not-found',
)
// Windows 目录 reveal 使用 explorerTarget 转义而非裸路径
if (process.platform === 'win32') {
  const explorerArgs = []
  const explorerService = createFileOpsService(ctx, {
    indexService,
    platform: 'win32',
    desktopService: null,
    electronShell: null,
    spawnImpl: (_cmd, args) => {
      explorerArgs.push(args)
      const listeners = new Map()
      return {
        stderr: { setEncoding() {}, on() {}, destroy() {} },
        on(event, fn) { listeners.set(event, fn) },
        unref() {},
      }
    },
    launchWaitMs: 0,
  })
  const commaDir = path.join(workspacePath, 'dir, a=b')
  await fs.mkdir(commaDir, { recursive: true })
  await explorerService.reveal({ workspaceId: 'ws-a', relativePath: 'dir, a=b' })
  assert.ok(explorerArgs[0][0].startsWith('file:///'), 'Windows 目录 reveal 应使用 file URI')
  assert.ok(explorerArgs[0][0].includes('%2C') && explorerArgs[0][0].includes('%3D'))

  const cmdPath = path.join(fixtureRoot, 'code.cmd')
  await fs.writeFile(cmdPath, '@echo off\r\n', 'utf8')
  await assert.rejects(validateEditorExecutable(cmdPath, { platform: 'win32' }), error => error.code === 'editor-invalid')
  await assert.rejects(
    editorService.openExternal({ workspaceId: 'ws-a', relativePath: 'docs', preference: 'configured' }),
    error => error.code === 'not-a-file',
  )

  const fakeLocal = path.join(fixtureRoot, 'localappdata')
  const vsCodeDir = path.join(fakeLocal, 'Programs', 'Microsoft VS Code')
  await fs.mkdir(vsCodeDir, { recursive: true })
  await fs.writeFile(path.join(vsCodeDir, 'Code.exe'), '', 'utf8')
  const detected = await detectExternalEditors({
    platform: 'win32',
    env: { LOCALAPPDATA: fakeLocal, ProgramFiles: '', 'ProgramFiles(x86)': '' },
    fsImpl: fs,
  })
  assert.ok(detected.some(editor => editor.id === 'vscode'), '应探测到常见安装目录中的 Code.exe')
  launched = null
  const autoService = createFileOpsService(ctx, {
    indexService,
    platform: 'win32',
    env: { LOCALAPPDATA: fakeLocal, ProgramFiles: '', 'ProgramFiles(x86)': '', PATH: '' },
    electronShell: null,
    launchEditor: async payload => { launched = payload; return { ok: true } },
  })
  const autoResult = await autoService.openExternal({ workspaceId: 'ws-a', relativePath: 'src/index.js', preference: 'auto' })
  assert.equal(autoResult.editor, 'Visual Studio Code')
  assert.equal(launched.executable, await fs.realpath(path.join(vsCodeDir, 'Code.exe')))
  const info = await autoService.externalEditorInfo({})
  assert.ok(info.detected.some(editor => editor.id === 'vscode'))
  assert.equal(info.config.configured, false)
  // 显式指定未安装的编辑器不得静默回退
  await assert.rejects(
    autoService.openExternal({ workspaceId: 'ws-a', relativePath: 'src/index.js', preference: 'cursor' }),
    error => error.code === 'editor-not-found',
  )
}

// 硬链接重命名必须拒绝为 already-exists，而不是误判为大小写重命名
{
  const hlOrig = path.join(workspacePath, 'hardlink-a.txt')
  const hlAlias = path.join(workspacePath, 'hardlink-b.txt')
  await fs.writeFile(hlOrig, 'hardlink content\n', 'utf8')
  let linkReady = false
  try {
    await fs.link(hlOrig, hlAlias)
    linkReady = true
  } catch {
    // 某些文件系统不支持硬链接时跳过。
  }
  if (linkReady) {
    await assert.rejects(
      service.renameEntry({ workspaceId: 'ws-a', relativePath: 'hardlink-a.txt', newName: 'hardlink-b.txt' }),
      error => error.code === 'already-exists',
      '硬链接同名冲突不得被误判为大小写重命名',
    )
    assert.equal(await fs.readFile(hlOrig, 'utf8'), 'hardlink content\n')
    assert.equal(await fs.readFile(hlAlias, 'utf8'), 'hardlink content\n')
  }
}

// ------------------------------------------------------------ HTTP 动作映射

function makeRequest(action, payload) {
  const text = JSON.stringify(payload)
  return {
    method: 'POST',
    url: `/dsh-codekit/api/${action}`,
    headers: {
      'content-type': 'application/json',
      'x-dsh-codekit': '1',
      'sec-fetch-site': 'same-origin',
    },
    async *[Symbol.asyncIterator]() { yield Buffer.from(text, 'utf8') },
  }
}

function makeResponse() {
  const state = { status: null, body: '' }
  return {
    state,
    writeHead(status) { state.status = status },
    end(body) { state.body = body ?? '' },
  }
}

const calls = []
const api = createApiHandler({
  service: {},
  apiPath: '/dsh-codekit/api',
  fileOps: {
    async createEntry(input) { calls.push(['createEntry', input]); return { relativePath: 'x.txt' } },
    async reveal(input) { calls.push(['reveal', input]); return { ok: true } },
    async externalEditorInfo(input) { calls.push(['externalEditorInfo', input]); return { detected: [] } },
  },
})
{
  const response = makeResponse()
  await api(makeRequest('createEntry', { workspaceId: 'ws-a', parentPath: '', name: 'x.txt', kind: 'file' }), response)
  assert.equal(response.state.status, 200)
  assert.equal(JSON.parse(response.state.body).value.relativePath, 'x.txt')
  assert.equal(calls[0][0], 'createEntry')
}
{
  const response = makeResponse()
  await api(makeRequest('revealPath', { workspaceId: 'ws-a', relativePath: '' }), response)
  assert.equal(response.state.status, 200)
  assert.equal(calls.at(-1)[0], 'reveal')
}
{
  const response = makeResponse()
  await api(makeRequest('externalEditorInfo', {}), response)
  assert.equal(response.state.status, 200)
  assert.equal(calls.at(-1)[0], 'externalEditorInfo')
}
{
  const missing = createApiHandler({ service: {}, apiPath: '/dsh-codekit/api' })
  const response = makeResponse()
  await missing(makeRequest('renameEntry', {}), response)
  assert.equal(response.state.status, 503)
  assert.equal(JSON.parse(response.state.body).error.code, 'file-ops-unavailable')
}

// 与真实路径索引服务联动：新建、重命名、删除只更新对应条目，不重建整个索引。
{
  const realIndex = createPathIndexService(ctx, {
    cachePath: path.join(fixtureRoot, 'integrated-index.json'),
    toolCandidates: [],
  })
  const indexedOps = createFileOpsService(ctx, {
    indexService: realIndex,
    electronShell: null,
    trashItem: async target => { await fs.rm(target, { recursive: true, force: false }) },
  })
  await realIndex.refresh({ workspaceId: 'ws-a' })
  const before = await realIndex.getSnapshot({ workspaceId: 'ws-a' })
  await indexedOps.createEntry({ workspaceId: 'ws-a', parentPath: 'src', name: 'indexed-new.txt', kind: 'file' })
  const afterCreate = await realIndex.getSnapshot({ workspaceId: 'ws-a' })
  assert.ok(afterCreate.files.some(entry => entry.workspaceId === 'ws-a' && entry.relativePath === 'src/indexed-new.txt'))
  assert.equal(afterCreate.revision, before.revision + 1)
  await indexedOps.renameEntry({ workspaceId: 'ws-a', relativePath: 'src/indexed-new.txt', newName: 'indexed-renamed.txt' })
  const afterRename = await realIndex.getSnapshot({ workspaceId: 'ws-a' })
  assert.equal(afterRename.files.some(entry => entry.relativePath === 'src/indexed-new.txt'), false)
  assert.ok(afterRename.files.some(entry => entry.relativePath === 'src/indexed-renamed.txt'))
  await indexedOps.deleteEntry({ workspaceId: 'ws-a', relativePath: 'src/indexed-renamed.txt' })
  const afterDelete = await realIndex.getSnapshot({ workspaceId: 'ws-a' })
  assert.equal(afterDelete.files.some(entry => entry.relativePath === 'src/indexed-renamed.txt'), false)
  realIndex.dispose()
}

// sessionId 作用域操作与未绑定拒绝
{
  const sessionCtx = {
    get(name) {
      if (name === 'sessions') {
        return { get: id => (id === 's-ok' ? { cwd: workspacePath } : (id === 's-none' ? {} : undefined)) }
      }
      return undefined
    },
  }
  const sessionOps = createFileOpsService(sessionCtx, {
    indexService,
    electronShell: null,
    trashItem: async target => { await fs.rm(target, { recursive: true, force: false }) },
  })
  const created = await sessionOps.createEntry({ sessionId: 's-ok', parentPath: '', name: 'session-only.txt', kind: 'file' })
  assert.equal(created.relativePath, 'session-only.txt')
  await sessionOps.deleteEntry({ sessionId: 's-ok', relativePath: 'session-only.txt' })
  await assert.rejects(
    sessionOps.createEntry({ sessionId: 's-none', parentPath: '', name: 'blocked.txt', kind: 'file' }),
    error => error.code === 'workspace-not-bound',
  )
}

// Windows 安全回归：危险扩展名禁止 system 打开、reveal 使用 /select,"..." + windowsVerbatimArguments、CON .txt 拒绝
{
  assert.throws(
    () => validateEntrySegment('CON .txt'),
    error => error.code === 'invalid-name',
  )
  assert.throws(
    () => validateEntrySegment('CONIN$'),
    error => error.code === 'invalid-name',
  )

  const spawnCalls = []
  const { EventEmitter } = await import('node:events')
  const fakeSpawn = (cmd, args, opts) => {
    spawnCalls.push({ cmd, args, opts })
    const child = new EventEmitter()
    child.stderr = Object.assign(new EventEmitter(), { destroy() {} })
    child.unref = () => {}
    process.nextTick(() => child.emit('close', 0))
    return child
  }
  const winOps = createFileOpsService(ctx, {
    indexService,
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows' },
    desktopService: null,
    electronShell: null,
    spawnImpl: fakeSpawn,
  })
  await winOps.reveal({ workspaceId: 'ws-a', relativePath: 'src/index.js' })
  const revealCall = spawnCalls.at(-1)
  assert.equal(revealCall.opts.windowsVerbatimArguments, true, 'Windows reveal 文件必须启用 windowsVerbatimArguments')
  assert.match(revealCall.args[0], /^\/select,".+"$/u, 'Windows reveal 文件必须使用 /select,"..."')

  const batPath = path.join(workspacePath, 'danger.bat')
  await fs.writeFile(batPath, '@echo off\n', 'utf8')
  await assert.rejects(
    winOps.openExternal({ workspaceId: 'ws-a', relativePath: 'danger.bat', preference: 'system' }),
    error => error.code === 'unsafe-system-open',
  )
  await assert.rejects(
    winOps.openExternal({ workspaceId: 'ws-a', relativePath: 'src/index.js', preference: 'system' }),
    error => error.code === 'unsafe-system-open',
  )
}

console.log('file-ops: 全部断言通过')
