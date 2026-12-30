/**
 * Quick Open 按需分片测试：执行真实构建产物，验证解析、模糊排序、MRU、Top-K 与高亮位置。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const registrations = new Map()
const fakeWindow = {
  __ModuleLoader__: {
    load(registration) {
      const key = registration.chunk === undefined ? registration.id : `${registration.id}/${registration.chunk}`
      registrations.set(key, registration)
    },
  },
}
const chunkSource = fs.readFileSync(path.join(packageRoot, 'client.quickopen.js'), 'utf8')
new Function('window', chunkSource)(fakeWindow)
const registration = registrations.get('@lumiacgn/dsh-codekit/client.quickopen.js')
assert.ok(registration, '应注册 client.quickopen.js 分片')
assert.equal(registration.id, '@lumiacgn/dsh-codekit')
assert.equal(registration.deps, undefined, 'Quick Open 分片不应有外部依赖')
assert.equal(/require\((["'])(?!\.\/)/u.test(chunkSource), false, '不应同步加载第三方依赖')
const runtime = registration.factory(() => {
  throw new Error('Quick Open 分片不应调用外部 require')
})
assert.equal(typeof runtime.searchPaths, 'function')
assert.equal(typeof runtime.parseQuickOpenQuery, 'function')
assert.equal(runtime.MAX_QUICK_OPEN_RESULTS, 50)

function entry(relativePath, workspaceId = 'ws') {
  const fileName = relativePath.split('/').pop()
  return {
    workspaceId,
    relativePath,
    fileName,
    lowerFileName: fileName.toLowerCase(),
  }
}

const paths = [
  'common/config/main-local.php',
  'src/main.php',
  'src/getUserFile.ts',
  'src/get_user_friend.ts',
  'src/domain/maintenance.php',
  'cfg/other/main-local.php',
]
const entries = paths.map(item => entry(item))

// ------------------------------------------------------------ 语法解析

assert.deepEqual(runtime.parseQuickOpenQuery('main-local.php:25'), {
  raw: 'main-local.php:25', query: 'main-local.php', line: 25, lineOnly: false,
})
assert.deepEqual(runtime.parseQuickOpenQuery(':25'), {
  raw: ':25', query: '', line: 25, lineOnly: true,
})
assert.deepEqual(runtime.parseQuickOpenQuery('  :7  '), {
  raw: ':7', query: '', line: 7, lineOnly: true,
})
assert.deepEqual(runtime.parseQuickOpenQuery('foo:0'), {
  raw: 'foo:0', query: 'foo:0', line: null, lineOnly: false,
})
assert.deepEqual(runtime.parseQuickOpenQuery('plain-name'), {
  raw: 'plain-name', query: 'plain-name', line: null, lineOnly: false,
})

// ------------------------------------------------------------ 子序列、前缀、边界与文件名/路径层级

const mlphp = runtime.searchPaths(entries, 'mlphp')
assert.ok(mlphp.results.some(result => result.entry.relativePath === 'common/config/main-local.php'), 'mlphp 应命中 main-local.php')
const commonResult = mlphp.results.find(result => result.entry.relativePath === 'common/config/main-local.php')
assert.equal(commonResult.mode, 'file')
assert.equal(commonResult.fileNamePositions.map(position => commonResult.entry.lowerFileName[position]).join(''), 'mlphp')

const configPath = runtime.searchPaths(entries, 'cfg/main')
assert.ok(configPath.results.some(result => result.entry.relativePath === 'common/config/main-local.php'))
assert.ok(configPath.results.every(result => result.mode === 'path'))

const mainResults = runtime.searchPaths(entries, 'main')
assert.equal(mainResults.results[0].entry.relativePath, 'src/main.php', '精确文件名前缀应排在模糊匹配之前')

const camel = runtime.searchPaths(entries, 'gUF')
assert.equal(camel.results[0].entry.relativePath, 'src/getUserFile.ts', '驼峰边界应优先命中 getUserFile')

const filenameOverPath = runtime.searchPaths([
  entry('m/l/p/h/p/other.txt'),
  entry('common/config/main-local.php'),
], 'mlphp')
assert.equal(filenameOverPath.results[0].entry.relativePath, 'common/config/main-local.php', '文件名匹配应高于路径匹配')
assert.equal(filenameOverPath.results[1].mode, 'path')

const shorter = runtime.searchPaths([
  entry('deep/nested/report.ts'),
  entry('a/report.ts'),
], 'report')
assert.equal(shorter.results[0].entry.relativePath, 'a/report.ts', '相近匹配中较短路径优先')

// ------------------------------------------------------------ MRU 空查询与近期加权

const recent = [
  { workspaceId: 'ws', relativePath: 'src/beta.ts', fileName: 'beta.ts' },
  { workspaceId: 'ws', relativePath: 'src/alpha.ts', fileName: 'alpha.ts' },
]
const empty = runtime.searchPaths(entries, '', { recent })
assert.deepEqual(empty.results.map(result => result.entry.fileName), ['beta.ts', 'alpha.ts'], '空输入直接按 MRU 顺序返回')
assert.ok(empty.results.every(result => result.recent === true && result.mode === 'recent'))

const reportEntries = [entry('src/alpha/report.ts'), entry('src/beta/report.ts')]
const withoutRecent = runtime.searchPaths(reportEntries, 'report')
assert.ok(withoutRecent.total >= 2)
const withRecent = runtime.searchPaths(reportEntries, 'report', {
  recent: [{ workspaceId: 'ws', relativePath: 'src/beta/report.ts', fileName: 'report.ts' }],
})
assert.equal(withRecent.results[0].entry.relativePath, 'src/beta/report.ts', '近期打开应对有输入的结果适度加权')
assert.equal(withRecent.results[0].recent, true)

const moderate = runtime.searchPaths([entry('src/main.php'), entry('src/domain/remains.php')], 'main', {
  recent: [{ workspaceId: 'ws', relativePath: 'src/domain/remains.php', fileName: 'remains.php' }],
})
assert.equal(moderate.results[0].entry.relativePath, 'src/main.php', 'MRU 加权不应压过精确前缀')

const lineOnly = runtime.searchPaths(entries, ':25', { recent })
assert.deepEqual(lineOnly.results, [])
assert.equal(lineOnly.query.lineOnly, true)
assert.equal(lineOnly.query.line, 25)
const namedLine = runtime.searchPaths(entries, 'main.php:25')
assert.equal(namedLine.query.line, 25)
assert.equal(namedLine.query.query, 'main.php')
assert.ok(namedLine.results.length > 0)
assert.equal(namedLine.results[0].entry.relativePath, 'src/main.php')

// ------------------------------------------------------------ Top-K、稳定排序与无效输入

const many = Array.from({ length: 120 }, (_, index) => entry(`src/generated/file-${String(index).padStart(3, '0')}.ts`))
const limited = runtime.searchPaths(many, 'file')
assert.equal(limited.results.length, 50, '最多返回 50 条')
assert.equal(limited.total, 120)
assert.equal(runtime.searchPaths(many, 'file', { limit: 10 }).results.length, 10)
assert.equal(runtime.searchPaths(many, 'file', { limit: 999 }).results.length, 120, '内部上限允许最多 200')
assert.deepEqual(runtime.searchPaths(entries, 'zzzz-no-match').results, [])
assert.deepEqual(runtime.searchPaths(entries, 'a'.repeat(129)).results, [])
assert.deepEqual(runtime.searchPaths(null, '').results, [])

const duplicateWorkspace = [
  entry('b.ts', 'z'),
  entry('a.ts', 'z'),
  entry('c.ts', 'a'),
]
const stable = runtime.searchPaths(duplicateWorkspace, 'ts')
assert.equal(stable.results.length, 3)
assert.equal(stable.results[0].entry.relativePath, 'a.ts')
assert.equal(stable.results[1].entry.relativePath, 'b.ts')
assert.equal(stable.results[2].entry.relativePath, 'c.ts')

// ------------------------------------------------------------ 分片异步检索

assert.equal(typeof runtime.searchPathsAsync, 'function')
let yieldCalls = 0
const asyncSearch = await runtime.searchPathsAsync(many, 'file', {
  limit: 10,
  chunkSize: 64,
  yieldControl: async () => {
    yieldCalls += 1
    await Promise.resolve()
  },
})
const syncSearch = runtime.searchPaths(many, 'file', { limit: 10 })
assert.deepEqual(asyncSearch.results.map(result => result.entry.relativePath), syncSearch.results.map(result => result.entry.relativePath))
assert.equal(asyncSearch.total, syncSearch.total)
assert.ok(yieldCalls > 0, '大索引应分片让出事件循环')
let cancelYields = 0
const cancelledSearch = await runtime.searchPathsAsync(many, 'file', {
  chunkSize: 64,
  yieldControl: async () => { cancelYields += 1 },
  isCancelled: () => cancelYields >= 1,
})
assert.equal(cancelledSearch, null, '取消后应停止旧搜索并返回 null')
assert.equal(cancelYields, 1, '取消后不应继续处理后续分片')

console.log('quickopen: 全部断言通过')
