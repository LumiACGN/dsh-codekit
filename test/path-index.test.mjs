/**
 * 路径索引测试：真实文件系统、.gitignore、工具降级、缓存持久化、增量维护与数量上限。
 * 夹具位于 test/.tmp/ 下，每次使用新目录，不自动删除。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  DEFAULT_MAX_INDEX_FILES_PER_WORKSPACE,
  DEFAULT_MAX_INDEX_FILES_TOTAL,
  PATH_INDEX_VERSION,
  createPathIndexService,
  defaultCacheDir,
  defaultCachePath,
  discoverFileTools,
  isGitIgnored,
  normalizeIndexPath,
  parseGitignore,
  workspaceCachePath,
} from '../src/host/path-index.js'
import { CodekitError } from '../src/host/tree.js'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempBase = path.join(packageRoot, 'test', '.tmp')
await fs.mkdir(tempBase, { recursive: true })
const fixtureRoot = await fs.mkdtemp(path.join(tempBase, 'index-'))
const workspace = path.join(fixtureRoot, 'Alpha')
const limitedWorkspace = path.join(fixtureRoot, 'Limited')
await fs.mkdir(workspace, { recursive: true })
await fs.mkdir(limitedWorkspace, { recursive: true })

const filesToWrite = [
  ['.env', 'A=1\n'],
  ['.hidden/info.txt', 'hidden file should be indexed\n'],
  ['ignored-dir/x.txt', 'ignored directory\n'],
  ['logs/app.log', 'ignored log\n'],
  ['logs/important.log', 'negated log\n'],
  ['nested/root-only.txt', 'kept because root-only is anchored\n'],
  ['root-only.txt', 'ignored anchored file\n'],
  ['secret/a/b.txt', 'ignored secret subtree\n'],
  ['src/.gitignore', '*.tmp\n!keep.tmp\n/only-root.txt\n'],
  ['src/deep/main-local.php', '<?php\n'],
  ['src/deep/only-root.txt', 'kept in nested scope\n'],
  ['src/drop.tmp', 'ignored nested tmp\n'],
  ['src/keep.tmp', 'negated nested tmp\n'],
  ['src/keep.js', 'export const keep = true\n'],
  ['src/only-root.txt', 'ignored by nested anchored rule\n'],
  ['node_modules/pkg.js', 'default ignored even if gitignore negates it\n'],
  ['vendor/pkg.js', 'default ignored even if gitignore negates it\n'],
  ['dist/app.js', 'default ignored\n'],
  ['build/out.js', 'default ignored\n'],
  ['__pycache__/cache.pyc', 'default ignored\n'],
  ['.git/config', 'default ignored\n'],
  ['.gitignore', [
    '# comment',
    'node_modules/',
    '!node_modules/',
    '!vendor/',
    '*.log',
    '!important.log',
    'ignored-dir/',
    'secret/**',
    '/root-only.txt',
    '',
  ].join('\n')],
]
for (const [relativePath, content] of filesToWrite) {
  const absolute = path.join(workspace, ...relativePath.split('/'))
  await fs.mkdir(path.dirname(absolute), { recursive: true })
  await fs.writeFile(absolute, content, 'utf8')
}

for (let index = 0; index < 8; index += 1) {
  await fs.writeFile(path.join(limitedWorkspace, `file-${index}.txt`), `${index}\n`, 'utf8')
}

const workspaces = [
  { id: 'ws-a', title: 'Alpha', defaultEnvironmentId: 'env-a' },
  { id: 'ws-limit', title: 'Limited', defaultEnvironmentId: 'env-limit' },
]
const registry = {
  list: () => workspaces,
  environments: {
    mainDirectory(id) {
      if (id === 'env-a') return workspace
      if (id === 'env-limit') return limitedWorkspace
      throw new Error('missing environment')
    },
    get() { return undefined },
  },
}
const ctx = {
  get(name) {
    return name === 'workspaceRegistry' ? registry : undefined
  },
}

const expectedRelativePaths = [
  '.env',
  '.gitignore',
  '.hidden/info.txt',
  'logs/important.log',
  'nested/root-only.txt',
  'src/.gitignore',
  'src/deep/main-local.php',
  'src/deep/only-root.txt',
  'src/keep.js',
  'src/keep.tmp',
].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))

function assertWorkspaceEntries(snapshot, workspaceId = 'ws-a', expected = expectedRelativePaths) {
  const sorted = snapshot.files
    .filter(entry => entry.workspaceId === workspaceId)
    .map(entry => entry.relativePath)
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
  assert.deepEqual(sorted, expected)
  for (const entry of snapshot.files) {
    assert.deepEqual(Object.keys(entry).sort(), ['fileName', 'lowerFileName', 'relativePath', 'workspaceId'])
    assert.equal(entry.relativePath.includes('\\'), false)
    assert.equal(entry.fileName, entry.relativePath.split('/').pop())
    assert.equal(entry.lowerFileName, entry.fileName.toLowerCase())
  }
  assert.equal(snapshot.stats.truncatedWorkspaces.includes(workspaceId), false)
  assert.equal(snapshot.stats.workspaceErrors.length, 0)
}

// ------------------------------------------------------------ 纯函数

assert.equal(defaultCacheDir({ DSH_PROFILE_DIR: 'C:/profile' }, 'C:/home').replace(/\\/gu, '/'), 'C:/profile/cache/dsh-codekit')
assert.equal(defaultCachePath({ DSH_PROFILE_DIR: 'C:/profile' }, 'C:/home').replace(/\\/gu, '/'), 'C:/profile/cache/dsh-codekit/path-index.v2.json')
assert.equal(defaultCachePath({ DSH_HOME: 'C:/dsh', DSH_PROFILE: 'desktop' }, 'C:/home').replace(/\\/gu, '/'), 'C:/dsh/profiles/desktop/cache/dsh-codekit/path-index.v2.json')
assert.equal(
  defaultCachePath({ DSH_HOME: 'C:/dsh' }, 'C:/home', ['electron.exe', 'host.js', 'C:/dsh/profiles/desktop', 'runtime']).replace(/\\/gu, '/'),
  'C:/dsh/profiles/desktop/cache/dsh-codekit/path-index.v2.json',
  '宿主位置参数携带 profile 目录时应写入该 profile 的缓存',
)
assert.equal(defaultCachePath({}, 'C:/home', []).replace(/\\/gu, '/'), 'C:/home/.dsh/cache/dsh-codekit/path-index.v2.json')
const wsCacheA = workspaceCachePath('C:/cache/path-index.v2.json', workspace)
const wsCacheB = workspaceCachePath('C:/cache/path-index.v2.json', limitedWorkspace)
assert.match(wsCacheA, /path-index\.v2\.[0-9a-f]{16}\.json$/u)
assert.notEqual(wsCacheA, wsCacheB, '不同工作区必须使用隔离的缓存文件')
assert.equal(DEFAULT_MAX_INDEX_FILES_PER_WORKSPACE, 50_000)
assert.equal(DEFAULT_MAX_INDEX_FILES_TOTAL, 50_000)
assert.equal(PATH_INDEX_VERSION, 2)
assert.equal(normalizeIndexPath('./src\\deep\\main.php'), 'src/deep/main.php')
assert.equal(normalizeIndexPath('../outside.txt'), null)
assert.equal(normalizeIndexPath('/absolute.txt'), null)
assert.equal(normalizeIndexPath('C:\\absolute.txt'), null)

const parsedRules = parseGitignore('*.log\n!important.log\nbuild/\n/root-only.txt\nsrc/**/generated.js\n', '')
assert.equal(isGitIgnored('app.log', false, parsedRules), true)
assert.equal(isGitIgnored('important.log', false, parsedRules), false)
assert.equal(isGitIgnored('build', true, parsedRules), true)
assert.equal(isGitIgnored('build', false, parsedRules), false)
assert.equal(isGitIgnored('root-only.txt', false, parsedRules), true)
assert.equal(isGitIgnored('nested/root-only.txt', false, parsedRules), false)
assert.equal(isGitIgnored('src/a/b/generated.js', false, parsedRules), true)

// ------------------------------------------------------------ 工具不存在时自动降级

const cachePath = path.join(fixtureRoot, 'cache', 'path-index.v2.json')
const expectedWsCacheA = workspaceCachePath(cachePath, workspace)
const expectedWsCacheB = workspaceCachePath(cachePath, limitedWorkspace)
const service = createPathIndexService(ctx, {
  cachePath,
  maxFilesPerWorkspace: 50_000,
  toolCandidates: [{ kind: 'rg', command: 'definitely-missing-rg-executable', label: 'missing-rg' }],
})
const initial = await service.getSnapshot({ workspaceId: 'ws-a' })
assert.equal(initial.building, true, '首次读取应立即返回并启动后台重建')
assert.equal(initial.files.length, 0)
assert.equal(initial.stats.maxFilesPerWorkspace, 50_000)
const built = await service.refresh({ workspaceId: 'ws-a' })
assert.equal(built.building, false)
assertWorkspaceEntries(built)
const statusOnly = await service.getSnapshot({ workspaceId: 'ws-a', includeFiles: false })
assert.deepEqual(statusOnly.files, [], '预取快照可省略完整路径数组')
assert.equal(statusOnly.filesOmitted, true)
assert.equal(statusOnly.stats.total, built.files.length)
const unchangedSnapshot = await service.getSnapshot({ workspaceId: 'ws-a', sinceRevision: built.revision })
assert.deepEqual(unchangedSnapshot.files, [], 'sinceRevision 未变化时不应重复返回完整数组')
assert.equal(unchangedSnapshot.filesOmitted, true)
assert.equal(unchangedSnapshot.unchanged, true)
assert.equal(unchangedSnapshot.stats.total, built.files.length)
assert.equal(built.stats.truncatedWorkspaces.includes('ws-a'), false)
const workspaceStats = await fs.readFile(expectedWsCacheA, 'utf8').then(text => JSON.parse(text))
assert.equal(workspaceStats.version, PATH_INDEX_VERSION)
assert.equal(workspaceStats.workspaceStats.find(item => item.workspaceId === 'ws-a').generator, 'traversal')
const rgStat = built.stats.workspaceErrors.find(item => item.workspaceId === 'ws-a')
assert.equal(rgStat, undefined)
assert.ok(built.files.every(entry => !entry.relativePath.startsWith('node_modules/') && !entry.relativePath.startsWith('vendor/')))
assert.ok(built.files.every(entry => !entry.relativePath.includes('ignored-dir') && !entry.relativePath.includes('secret/')))
assert.ok(built.files.some(entry => entry.relativePath === 'src/keep.tmp'), '否定规则应重新包含文件')
assert.ok(built.files.every(entry => !entry.relativePath.includes('drop.tmp')))
const persisted = JSON.parse(await fs.readFile(expectedWsCacheA, 'utf8'))
assert.equal(persisted.version, PATH_INDEX_VERSION)
assert.equal(persisted.files.length, built.files.length)
assert.deepEqual(Object.keys(persisted.files[0]).sort(), ['fileName', 'lowerFileName', 'relativePath', 'workspaceId'])

// ------------------------------------------------------------ 切换工作区隔离缓存并逐出旧内存索引

const switchedB = await service.refresh({ workspaceId: 'ws-limit' })
assert.equal(switchedB.files.length, 8)
assert.ok(switchedB.files.every(entry => entry.workspaceId === 'ws-limit'), '切换工作区后内存不得残留旧工作区索引')
assert.equal((await fs.stat(expectedWsCacheB)).isFile(), true, '新工作区应写入独立缓存文件')
service.evict()
const afterEvict = await service.getSnapshot({ workspaceId: 'ws-limit' })
assert.equal(afterEvict.files.length, 8, 'evict 后重新进入工作区可从独立缓存恢复')

// ------------------------------------------------------------ 缓存先读 + 后台热更新

await fs.writeFile(path.join(workspace, 'src', 'added-after-cache.js'), 'export const added = 1\n', 'utf8')
const serviceCached = createPathIndexService(ctx, { cachePath, toolCandidates: [] })
const fromCache = await serviceCached.getSnapshot({ workspaceId: 'ws-a' })
assert.equal(fromCache.building, true)
assert.equal(fromCache.files.some(entry => entry.relativePath === 'src/added-after-cache.js'), false, '缓存应立即可读，不等待后台重建')
const rebuilt = await serviceCached.refresh({ workspaceId: 'ws-a' })
assert.equal(rebuilt.files.some(entry => entry.relativePath === 'src/added-after-cache.js'), true, '后台重建完成后应热更新')
assert.ok(rebuilt.revision > built.revision)

// ------------------------------------------------------------ 局部增量增删改与缓存同步

const revisionBeforeIncremental = rebuilt.revision
assert.equal(await serviceCached.addFile('ws-a', 'src/new/incremental.ts'), true)
assert.equal(await serviceCached.addFile('ws-a', 'src/new/incremental.ts'), true, '重复新增应幂等')
assert.equal(await serviceCached.addFile('ws-a', 'node_modules/evil.js'), false, '增量新增不得绕过默认忽略目录')
assert.equal(await serviceCached.addFile('ws-a', 'dist/bundle.js'), false)
assert.equal(await serviceCached.addFile('ws-not-registered', 'new.txt'), false, '未登记工作区不得进入索引')
let afterAdd = await serviceCached.getSnapshot({ workspaceId: 'ws-a' })
assert.equal(afterAdd.revision, revisionBeforeIncremental + 1)
assert.ok(afterAdd.files.some(entry => entry.relativePath === 'src/new/incremental.ts'))
assert.equal(await serviceCached.renameFile('ws-a', 'src/new/incremental.ts', 'src/new/renamed.ts'), true)
assert.equal(await serviceCached.renameFile('ws-a', 'src/not-there.ts', 'src/new/missing.ts'), false)
const afterRename = await serviceCached.getSnapshot({ workspaceId: 'ws-a' })
assert.equal(afterRename.files.some(entry => entry.relativePath === 'src/new/incremental.ts'), false)
assert.ok(afterRename.files.some(entry => entry.relativePath === 'src/new/renamed.ts'))
assert.equal(await serviceCached.removeFile('ws-a', 'src/new/renamed.ts'), true)
assert.equal(await serviceCached.removeFile('ws-a', 'src/new/renamed.ts'), false)
assert.equal((await serviceCached.getSnapshot({ workspaceId: 'ws-a' })).files.some(entry => entry.relativePath.startsWith('src/new/')), false)
await assert.rejects(
  serviceCached.addFile('ws-a', '../escape.txt'),
  error => error instanceof CodekitError && error.code === 'invalid-path',
)
const cacheAfterIncremental = JSON.parse(await fs.readFile(expectedWsCacheA, 'utf8'))
assert.equal(cacheAfterIncremental.files.some(entry => entry.relativePath.startsWith('src/new/')), false, '局部删除应立即写回缓存')
const serviceReloaded = createPathIndexService(ctx, { cachePath, toolCandidates: [] })
const reloadedSnapshot = await serviceReloaded.getSnapshot({ workspaceId: 'ws-a' })
assert.equal(reloadedSnapshot.files.length, afterAdd.files.length - 1)
assert.ok(reloadedSnapshot.files.some(entry => entry.relativePath === 'src/added-after-cache.js'))
assert.equal(await serviceReloaded.addFile('ws-a', 'src/dir/a.ts'), true)
assert.equal(await serviceReloaded.addFile('ws-a', 'src/dir/nested/b.js'), true)
assert.equal(await serviceReloaded.renamePath('ws-a', 'src/dir', 'src/moved'), true, '目录重命名应迁移整个前缀下的索引条目')
const prefixRenamed = await serviceReloaded.getSnapshot({ workspaceId: 'ws-a' })
assert.equal(prefixRenamed.files.some(entry => entry.relativePath === 'src/dir/a.ts' || entry.relativePath === 'src/dir/nested/b.js'), false)
assert.ok(prefixRenamed.files.some(entry => entry.relativePath === 'src/moved/a.ts'))
assert.ok(prefixRenamed.files.some(entry => entry.relativePath === 'src/moved/nested/b.js'))
assert.equal(await serviceReloaded.removePath('ws-a', 'src/moved'), true, '目录删除应移除整个前缀下的索引条目')
const prefixRemoved = await serviceReloaded.getSnapshot({ workspaceId: 'ws-a' })
assert.equal(prefixRemoved.files.some(entry => entry.relativePath.startsWith('src/moved/')), false)
assert.equal(await serviceReloaded.removePath('ws-a', 'src/moved'), false)
assert.equal(await serviceReloaded.addFile('ws-a', 'src/will-ignore/a.ts'), true)
assert.equal(await serviceReloaded.renamePath('ws-a', 'src/will-ignore', 'node_modules/will-ignore'), true)
assert.equal((await serviceReloaded.getSnapshot({ workspaceId: 'ws-a' })).files.some(entry => entry.relativePath === 'src/will-ignore/a.ts'), false, '迁入忽略目录的条目应从索引移除')
serviceReloaded.dispose()

// ------------------------------------------------------------ 单工作区上限

const limited = createPathIndexService(
  {
    get(name) {
      return name === 'workspaceRegistry'
        ? { list: () => [workspaces[1]], environments: registry.environments }
        : undefined
    },
  },
  { cachePath: null, maxFilesPerWorkspace: 3, toolCandidates: [] },
)
await limited.getSnapshot({ workspaceId: 'ws-limit' })
const limitedSnapshot = await limited.refresh({ workspaceId: 'ws-limit' })
assert.equal(limitedSnapshot.files.length, 3, '单工作区超过上限时应截断')
assert.equal(limitedSnapshot.stats.truncatedWorkspaces.includes('ws-limit'), true)
assert.equal(limitedSnapshot.stats.maxFilesPerWorkspace, 3)
assert.equal(await limited.addFile('ws-limit', 'extra.txt'), false, '增量新增不得突破单工作区上限')
assert.equal(await limited.addFile('ws-limit', 'node_modules/evil.js'), false, '增量新增仍须应用忽略规则')
limited.dispose()

const totalLimited = createPathIndexService(ctx, {
  cachePath: null,
  maxFilesPerWorkspace: 4,
  maxTotalFiles: 3,
  toolCandidates: [],
})
await totalLimited.getSnapshot({ workspaceId: 'ws-a' })
const totalLimitedSnapshot = await totalLimited.refresh({ workspaceId: 'ws-a' })
assert.equal(totalLimitedSnapshot.files.length, 3, '单工作区索引不得超过总上限')
assert.equal(totalLimitedSnapshot.stats.maxTotalFiles, 3)
assert.equal(totalLimitedSnapshot.stats.truncatedWorkspaces.includes('ws-a'), true)
totalLimited.dispose()

const cacheFailurePath = path.join(fixtureRoot, 'cache-failure.json')
const failingFs = Object.create(fs)
failingFs.writeFile = async (file, ...args) => {
  if (String(file).endsWith('.tmp')) {
    const error = new Error('simulated cache disk full')
    error.code = 'ENOSPC'
    throw error
  }
  return fs.writeFile(file, ...args)
}
const cacheFailing = createPathIndexService(ctx, {
  cachePath: cacheFailurePath,
  fsImpl: failingFs,
  maxFilesPerWorkspace: 1,
  maxTotalFiles: 1,
  toolCandidates: [],
})
await cacheFailing.getSnapshot({ workspaceId: 'ws-a' })
const failedCacheSnapshot = await cacheFailing.refresh({ workspaceId: 'ws-a' })
assert.equal(failedCacheSnapshot.stats.total, 1, '缓存写入失败不应丢失内存索引')
assert.match(failedCacheSnapshot.cacheError ?? '', /simulated cache disk full/)
cacheFailing.dispose()

const pathIndexSource = await fs.readFile(new URL('../src/host/path-index.js', import.meta.url), 'utf8')
assert.ok(pathIndexSource.split("'--no-require-git'").length >= 3, 'rg 与 fd 都应显式在非 Git 工作区遵循 .gitignore')

// ------------------------------------------------------------ 真实高速工具（在可用时）

const discovered = discoverFileTools()
const bundled = discovered.find(tool => tool.label === 'rg (bundled)')
if (bundled !== undefined) {
  const rgCachePath = path.join(fixtureRoot, 'cache-rg.v2.json')
  const serviceRg = createPathIndexService(ctx, { cachePath: rgCachePath, toolCandidates: [bundled] })
  await serviceRg.getSnapshot({ workspaceId: 'ws-a' })
  const viaRg = await serviceRg.refresh({ workspaceId: 'ws-a' })
  assertWorkspaceEntries(viaRg, 'ws-a', [...expectedRelativePaths, 'src/added-after-cache.js'].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())))
  const rgCache = JSON.parse(await fs.readFile(workspaceCachePath(rgCachePath, workspace), 'utf8'))
  const rgGenerator = rgCache.workspaceStats.find(item => item.workspaceId === 'ws-a').generator
  assert.match(rgGenerator, /^rg/u, '随附 ripgrep 可用时应实际使用它')
  assert.equal(viaRg.files.filter(entry => entry.workspaceId === 'ws-a').length, expectedRelativePaths.length + 1)
  serviceRg.dispose()
}

const evilRules = parseGitignore('a/**/**/**/**/**/**/**/**/**/**/b\n' + 'x'.repeat(600) + '\n', '')
assert.equal(evilRules.length, 2)
assert.equal(isGitIgnored('a/c/d/b', false, evilRules), true)
assert.equal(isGitIgnored('safe/file.txt', false, evilRules), false)

// ------------------------------------------------------------ 停用与释放

service.dispose()
serviceCached.dispose()
await assert.rejects(service.getSnapshot(), error => error instanceof CodekitError && error.code === 'index-disposed')

console.log('path-index: 全部断言通过')
