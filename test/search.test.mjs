/**
 * 全局搜索/替换宿主端测试：真实临时文件、Node 流式降级、随附 rg 对比、过滤、取消、上限与安全替换。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  compileSearchPattern,
  findMatchesInLine,
  parseSearchFilters,
  pathMatchesFilters,
  replaceAllInText,
  replaceMatchesInText,
  replaceSingleInText,
  workspaceMatchesFilters,
} from '../src/host/search-core.js'
import { createSearchService } from '../src/host/search.js'
import { discoverFileTools } from '../src/host/path-index.js'
import { createApiHandler } from '../src/host/api.js'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempBase = path.join(packageRoot, 'test', '.tmp')
await fs.mkdir(tempBase, { recursive: true })
const fixtureRoot = await fs.mkdtemp(path.join(tempBase, 'search-'))
const alpha = path.join(fixtureRoot, 'Alpha workspace')
const beta = path.join(fixtureRoot, 'Beta')

await fs.mkdir(path.join(alpha, 'src'), { recursive: true })
await fs.mkdir(path.join(alpha, 'docs'), { recursive: true })
await fs.mkdir(path.join(alpha, 'vendor'), { recursive: true })
await fs.mkdir(path.join(alpha, 'node_modules'), { recursive: true })
await fs.mkdir(path.join(alpha, 'scope, comma'), { recursive: true })
await fs.mkdir(beta, { recursive: true })

const baseFiles = [
  ['.gitignore', 'ignored.txt\n*.log\n'],
  ['src/a.php', 'Alpha needle\nsecond NEEDLE needle\nneedles needle\n'],
  ['src/b.js', 'const needle = 1\nconst other = needle\n'],
  ['src/c.php', "<?php echo 'needle';\n你好 needle 世界 needle\n"],
  ['src/single.txt', 'foo foo FOO Foo fooBar\n'],
  ['docs/readme.md', '# Needle docs\nneedle\n'],
  ['vendor/vendor.txt', 'needle in vendor\n'],
  ['node_modules/pkg.js', 'needle in node_modules\n'],
  ['ignored.txt', 'needle ignored\n'],
  ['build.log', 'needle log\n'],
]
for (const [relativePath, content] of baseFiles) {
  const target = path.join(alpha, ...relativePath.split('/'))
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, content, 'utf8')
}
await fs.writeFile(path.join(beta, 'app.ts'), 'needle in beta\nNeedle\n', 'utf8')
await fs.writeFile(path.join(alpha, 'scope, comma', 'note.txt'), 'scopetoken\n', 'utf8')
await fs.writeFile(path.join(alpha, 'image.png'), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]), Buffer.from('needle', 'ascii')]))
await fs.writeFile(path.join(alpha, 'big.txt'), `${'a'.repeat(2 * 1024 * 1024 + 16)}needle\n`, 'utf8')
await fs.writeFile(path.join(alpha, 'replace-all.txt'), 'alpha alpha ALPHA\n', 'utf8')
const longLineText = `${'a'.repeat(1200)}LONGLINE4${'b'.repeat(600)}LONGLINE4${'c'.repeat(1200)}`
await fs.writeFile(path.join(alpha, 'src', 'long.txt'), `${longLineText}\nshort LONGLINE4 tail\n`, 'utf8')
await fs.writeFile(
  path.join(alpha, 'bom.txt'),
  Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('bomtoken one bomtoken\n', 'utf8')]),
)
for (const [name, content] of [
  ['bom-rg.txt', 'bomtoken one bomtoken\n'],
  ['bom-anchor.txt', 'bomtoken one\nbomtoken two\n'],
]) {
  await fs.writeFile(
    path.join(alpha, name),
    Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(content, 'utf8')]),
  )
}

const workspaces = [
  { id: 'ws-a', title: 'Alpha workspace', defaultEnvironmentId: 'env-a' },
  { id: 'ws-b', title: 'Beta', defaultEnvironmentId: 'env-b' },
]
const registry = {
  list: () => workspaces,
  environments: {
    mainDirectory(id) {
      if (id === 'env-a') return alpha
      if (id === 'env-b') return beta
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

async function collect(service, input, options = {}) {
  const prepared = service.prepare(input)
  const events = []
  let done = null
  for await (const event of service.runSearch(prepared, options)) {
    if (event.type === 'done') done = event
    else events.push(event)
  }
  return { events, done }
}

// ------------------------------------------------------------ 纯函数

const literal = compileSearchPattern({ query: 'needle' })
assert.deepEqual(findMatchesInLine('Needle needle NEEDLE', literal).map(match => [match.start, match.end]), [[0, 6], [7, 13], [14, 20]])
const caseSensitive = compileSearchPattern({ query: 'needle', caseSensitive: true })
assert.deepEqual(findMatchesInLine('Needle needle NEEDLE', caseSensitive).map(match => match.text), ['needle'])
const whole = compileSearchPattern({ query: 'needle', wholeWord: true })
assert.deepEqual(findMatchesInLine('needle needles needle', whole).map(match => match.start), [0, 15])
const regex = compileSearchPattern({ query: 'need(le|s)', regex: true })
assert.deepEqual(findMatchesInLine('needle needs', regex).map(match => match.text), ['needle', 'needs'])
assert.throws(() => compileSearchPattern({ query: '(', regex: true }))
assert.equal(compileSearchPattern({ query: '' }), null)
const regexCapture = compileSearchPattern({ query: '(nee)dle', regex: true })
assert.deepEqual(replaceAllInText('needle Needle', regexCapture, '$1X', false), { text: 'neeX NeeX', count: 2 })
assert.deepEqual(replaceAllInText('foo foo FOO Foo fooBar', compileSearchPattern({ query: 'foo' }), 'baz', true), {
  text: 'baz baz BAZ Baz bazBar',
  count: 5,
})
assert.deepEqual(replaceAllInText('a\r\nfoo\r\nfoo\n', compileSearchPattern({ query: 'foo' }), 'bar', false), {
  text: 'a\r\nbar\r\nbar\n',
  count: 2,
})
const single = replaceSingleInText('foo foo FOO', compileSearchPattern({ query: 'foo' }), 1, 4, 7, 'x', true, 'foo')
assert.equal(single.text, 'foo x FOO')
assert.equal(single.changed, true)
assert.equal(replaceSingleInText('foo foo FOO', compileSearchPattern({ query: 'foo' }), 1, 4, 7, 'x', true, 'bar').changed, false)
const selective = replaceMatchesInText(
  'foo foo FOO',
  compileSearchPattern({ query: 'foo' }),
  [{ lineNumber: 1, start: 0, end: 3, expectedText: 'foo' }, { lineNumber: 1, start: 8, end: 11, expectedText: 'FOO' }],
  'baz',
  true,
)
assert.equal(selective.text, 'baz foo BAZ')
assert.equal(selective.count, 2)
assert.equal(selective.matchedCount, 2)
const staleSelective = replaceMatchesInText(
  'foo foo FOO',
  compileSearchPattern({ query: 'foo' }),
  [{ lineNumber: 1, start: 0, end: 3, expectedText: 'wrong' }],
  'baz',
  true,
)
assert.equal(staleSelective.count, 0)
assert.equal(staleSelective.matchedCount, 0)

const filters = parseSearchFilters('*.php, src/**, workspace:Beta, @Alpha workspace', 'vendor/**, *.log')
assert.deepEqual(filters.workspaceNames, ['Beta', 'Alpha workspace'])
assert.equal(filters.includeRules.length, 2)
assert.equal(pathMatchesFilters('src/a.php', filters), true)
assert.equal(pathMatchesFilters('src/a.js', filters), true)
assert.equal(pathMatchesFilters('docs/readme.md', filters), false)
assert.equal(pathMatchesFilters('vendor/v.txt', filters), false)
assert.equal(pathMatchesFilters('src/debug.log', filters), false, '排除规则优先于包含规则')
assert.equal(workspaceMatchesFilters('ws-b', 'Beta', filters), true)
assert.equal(workspaceMatchesFilters('ws-a', 'Alpha workspace', filters), true)
assert.equal(workspaceMatchesFilters('ws-x', 'Other', parseSearchFilters('workspace:Only', '')) , false)

// ------------------------------------------------------------ Node 逐行流式降级

const nodeService = createSearchService(ctx, { toolCandidates: [] })
const unboundSearch = await collect(nodeService, { query: 'needle' })
assert.equal(unboundSearch.events.length, 0, '未指定工作区或会话时应返回 0 条结果，不得跨工作区扫盘')
assert.equal(unboundSearch.done.totalMatches, 0)

const nodeSearch = await collect(nodeService, { query: 'needle', workspaceId: 'ws-a' })
assert.equal(nodeSearch.done.tool, 'node')
assert.equal(nodeSearch.done.truncated, false)
assert.equal(nodeSearch.done.cancelled, false)
assert.equal(nodeSearch.events.length, 12)
assert.equal(nodeSearch.done.totalMatches, 12)
assert.equal(nodeSearch.done.files, 4)
const missingCandidate = createSearchService(ctx, {
  toolCandidates: [{ kind: 'rg', command: 'codekit-missing-rg-for-test', label: 'missing' }],
})
const missingFallback = await collect(missingCandidate, { query: 'needle', workspaceId: 'ws-a' })
assert.equal(missingFallback.done.tool, 'node', 'rg 候选不存在时应自动降级到 Node 而不是让流错误中止搜索')
assert.equal(missingFallback.events.length, nodeSearch.events.length)
missingCandidate.dispose()

let longSearch
{
  longSearch = await collect(nodeService, { query: 'LONGLINE4', workspaceId: 'ws-a', include: 'src/long.txt' })
  assert.equal(longSearch.events.length, 3)
  assert.ok(longSearch.events.every(event => event.lineText.length <= 500), '超长行结果载荷必须有上限')
  assert.ok(longSearch.events.every(event => event.lineLength > 0 && typeof event.clipStart === 'number'))
  assert.equal(longSearch.events[0].lineLength, longLineText.length)
  assert.ok(longSearch.events[0].clipStart > 0)
  assert.ok(longSearch.events[0].lineText.includes('LONGLINE4'))
  assert.equal(longSearch.events[2].clipStart, 0, '短行保持完整文本')
  assert.equal(longSearch.events[2].lineText, 'short LONGLINE4 tail')
  const longMatch = await collect(nodeService, { query: 'LONGLINE4[abc]{0,400}', regex: true, workspaceId: 'ws-a', include: 'src/long.txt' })
  assert.ok(longMatch.events.length > 0)
  assert.ok(longMatch.events.every(event => event.matchText.length <= 200), '超长匹配预览必须有上限')
  assert.ok(longMatch.events.some(event => event.matchTextTruncated === true))
  assert.ok(longMatch.events.every(event => event.lineText.length <= 500))
}
const nodeBomSearch = await collect(nodeService, { query: '^bomtoken', regex: true, workspaceId: 'ws-a', include: 'bom.txt' })
assert.equal(nodeBomSearch.events.length, 1, 'Node 搜索应剥离首行 BOM 后再匹配')
assert.equal(nodeBomSearch.events[0].start, 0)
assert.equal(nodeBomSearch.events[0].lineText, 'bomtoken one bomtoken')
assert.deepEqual(nodeSearch.events.filter(event => event.relativePath === 'src/c.php').map(event => [event.lineNumber, event.start, event.end, event.matchText]), [
  [1, 12, 18, 'needle'],
  [2, 3, 9, 'needle'],
  [2, 13, 19, 'needle'],
])
assert.equal(nodeSearch.events.some(event => ['ignored.txt', 'build.log', 'vendor/vendor.txt', 'node_modules/pkg.js', 'image.png', 'big.txt'].includes(event.relativePath)), false)
assert.ok(nodeSearch.events.every(event => typeof event.lineText === 'string' && event.lineText.length <= 2000))

const noIgnore = await collect(nodeService, { query: 'needle', workspaceId: 'ws-a', useIgnore: false })
assert.equal(noIgnore.done.totalMatches, 16, '关闭忽略规则后应包含 vendor/node_modules/ignored/log')
assert.ok(noIgnore.events.some(event => event.relativePath === 'ignored.txt'))
assert.ok(noIgnore.events.some(event => event.relativePath === 'vendor/vendor.txt'))
assert.equal(noIgnore.events.some(event => event.relativePath === 'big.txt'), false, '超过 2 MiB 的文件始终跳过')
assert.equal(noIgnore.events.some(event => event.relativePath === 'image.png'), false, '二进制文件始终跳过')

const caseOnly = await collect(nodeService, { query: 'needle', workspaceId: 'ws-a', caseSensitive: true })
assert.ok(caseOnly.events.length < nodeSearch.events.length)
assert.ok(caseOnly.events.every(event => event.matchText === 'needle'))
const wholeOnly = await collect(nodeService, { query: 'needle', workspaceId: 'ws-a', wholeWord: true })
assert.ok(wholeOnly.events.length < nodeSearch.events.length)
assert.ok(wholeOnly.events.every(event => event.matchText.toLowerCase() === 'needle'))
const regexOnly = await collect(nodeService, { query: 'need(le|s)', regex: true, workspaceId: 'ws-a' })
assert.ok(regexOnly.events.length > 0)
assert.ok(regexOnly.events.every(event => ['needle', 'needs'].includes(event.matchText.toLowerCase())))
const betaOnly = await collect(nodeService, { query: 'needle', workspaceId: 'ws-b' })
assert.ok(betaOnly.events.every(event => event.workspaceId === 'ws-b'))
assert.equal(betaOnly.done.files, 1)
const filtered = await collect(nodeService, { query: 'needle', workspaceId: 'ws-a', include: '*.php, src/a.php', exclude: 'src/c.php' })
assert.ok(filtered.events.every(event => event.relativePath === 'src/a.php'))
assert.equal(filtered.events.length, 5)
const scopedFolder = await collect(nodeService, { query: 'needle', scopeWorkspaceId: 'ws-a', scopePathPrefix: 'src/' })
assert.ok(scopedFolder.events.length > 0)
assert.ok(scopedFolder.events.every(event => event.workspaceId === 'ws-a' && event.relativePath.startsWith('src/')))
assert.equal(scopedFolder.events.some(event => event.relativePath === 'docs/readme.md'), false)
const scopedWithoutSlash = await collect(nodeService, { query: 'needle', scopeWorkspaceId: 'ws-a', scopePathPrefix: 'src' })
assert.equal(scopedWithoutSlash.events.length, scopedFolder.events.length, '目录范围应补全末尾斜杠')
const scopedWorkspace = await collect(nodeService, { query: 'needle', scopeWorkspaceId: 'ws-b' })
assert.ok(scopedWorkspace.events.length > 0)
assert.ok(scopedWorkspace.events.every(event => event.workspaceId === 'ws-b'))
const scopedComma = await collect(nodeService, { query: 'scopetoken', scopeWorkspaceId: 'ws-a', scopePathPrefix: 'scope, comma/' })
assert.deepEqual(scopedComma.events.map(event => event.relativePath), ['scope, comma/note.txt'],
  '结构化范围应支持包含逗号的目录名，不经过逗号分隔的 include 语法')
assert.equal(scopedComma.done.totalMatches, 1)

const limited = await collect(nodeService, { query: 'needle', workspaceId: 'ws-a', maxResults: 3 })
assert.equal(limited.events.length, 3)
assert.equal(limited.done.truncated, true)
assert.equal(limited.done.totalMatches, 3)

const abortController = new AbortController()
const preparedAbort = nodeService.prepare({ query: 'needle', workspaceId: 'ws-a' })
const abortIterator = nodeService.runSearch(preparedAbort, { signal: abortController.signal })
const first = await abortIterator.next()
assert.equal(first.done, false)
abortController.abort()
const second = await abortIterator.next()
assert.equal(second.done, false, '取消后应立即结束并发出 done 事件')
assert.equal(second.value.type, 'done')
assert.equal(second.value.cancelled, true, '取消后不应继续产出匹配')
assert.equal((await abortIterator.next()).done, true)

await assert.rejects(
  async () => nodeService.prepare({ query: '(', regex: true }),
  error => error.code === 'invalid-query' && error.status === 400,
)
await assert.rejects(async () => nodeService.prepare({ query: '' }), error => error.code === 'query-required')

// ------------------------------------------------------------ 随附 rg 实测并与 Node 结果对比

const bundled = discoverFileTools().find(tool => tool.label === 'rg (bundled)')
if (bundled !== undefined) {
  const skippedMissing = createSearchService(ctx, {
    toolCandidates: [{ kind: 'rg', command: 'codekit-missing-rg-for-test', label: 'missing' }, bundled],
  })
  const skippedResult = await collect(skippedMissing, { query: 'needle', workspaceId: 'ws-a' })
  assert.equal(skippedResult.done.tool, 'rg', '前一个 rg 候选启动失败后应继续尝试随附 rg')
  assert.equal(skippedResult.events.length, nodeSearch.events.length)
  skippedMissing.dispose()
  const rgService = createSearchService(ctx, { toolCandidates: [bundled] })
  const rgSearch = await collect(rgService, { query: 'needle', workspaceId: 'ws-a' })
  assert.equal(rgSearch.done.tool, 'rg')
  assert.equal(rgSearch.done.totalMatches, nodeSearch.done.totalMatches)
  const keyOf = event => `${event.workspaceId}|${event.relativePath}|${event.lineNumber}|${event.start}|${event.end}|${event.matchText}`
  assert.deepEqual(rgSearch.events.map(keyOf).sort(), nodeSearch.events.map(keyOf).sort(), 'rg 与 Node 降级结果的位置和文本应完全一致')
  const rgCases = await collect(rgService, { query: 'needle', workspaceId: 'ws-a', caseSensitive: true })
  assert.deepEqual(rgCases.events.map(keyOf).sort(), caseOnly.events.map(keyOf).sort())
  const rgWhole = await collect(rgService, { query: 'needle', workspaceId: 'ws-a', wholeWord: true })
  assert.deepEqual(rgWhole.events.map(keyOf).sort(), wholeOnly.events.map(keyOf).sort())
  const rgScopedFolder = await collect(rgService, { query: 'needle', scopeWorkspaceId: 'ws-a', scopePathPrefix: 'src/' })
  assert.deepEqual(rgScopedFolder.events.map(keyOf).sort(), scopedFolder.events.map(keyOf).sort(),
    'rg 应使用与 Node 相同的结构化工作区/路径范围')
  const rgScopedComma = await collect(rgService, { query: 'scopetoken', scopeWorkspaceId: 'ws-a', scopePathPrefix: 'scope, comma/' })
  assert.deepEqual(rgScopedComma.events.map(keyOf).sort(), scopedComma.events.map(keyOf).sort())
  const rgNoIgnore = await collect(rgService, { query: 'needle', workspaceId: 'ws-a', useIgnore: false })
  assert.equal(rgNoIgnore.done.totalMatches, noIgnore.done.totalMatches)
  const rgLimited = await collect(rgService, { query: 'needle', workspaceId: 'ws-a', maxResults: 3 })
  assert.equal(rgLimited.events.length, 3)
  assert.equal(rgLimited.done.truncated, true)
  const rgAbort = new AbortController()
  const rgIterator = rgService.runSearch(rgService.prepare({ query: 'needle', workspaceId: 'ws-a' }), { signal: rgAbort.signal })
  const rgFirst = await rgIterator.next()
  assert.equal(rgFirst.done, false)
  rgAbort.abort()
  const rgSecond = await rgIterator.next()
  assert.equal(rgSecond.value.type, 'done')
  assert.equal(rgSecond.value.cancelled, true)
  assert.equal((await rgIterator.next()).done, true)
  const rgLong = await collect(rgService, { query: 'LONGLINE4', workspaceId: 'ws-a', include: 'src/long.txt' })
  assert.deepEqual(
    rgLong.events.map(event => [event.lineNumber, event.lineText, event.clipStart, event.lineLength, event.matchText]),
    longSearch.events.map(event => [event.lineNumber, event.lineText, event.clipStart, event.lineLength, event.matchText]),
    'rg 与 Node 的超长行片段应完全一致',
  )
  const rgLookahead = await collect(rgService, { query: 'needle(?=\\s)', regex: true, workspaceId: 'ws-a' })
  const nodeLookahead = await collect(nodeService, { query: 'needle(?=\\s)', regex: true, workspaceId: 'ws-a' })
  assert.equal(rgLookahead.done.tool, 'node', 'rg 不支持的前后瞻正则应直接使用 Node 引擎')
  assert.ok(rgLookahead.events.length > 0)
  assert.deepEqual(rgLookahead.events.map(keyOf).sort(), nodeLookahead.events.map(keyOf).sort())
  const rgBom = await collect(rgService, { query: '^bomtoken', regex: true, workspaceId: 'ws-a', include: 'bom.txt' })
  const nodeBom = await collect(nodeService, { query: '^bomtoken', regex: true, workspaceId: 'ws-a', include: 'bom.txt' })
  assert.equal(rgBom.done.tool, 'rg')
  assert.deepEqual(
    rgBom.events.map(event => [event.lineNumber, event.start, event.end, event.lineText]),
    nodeBom.events.map(event => [event.lineNumber, event.start, event.end, event.lineText]),
    'rg 与 Node 对 BOM 文件的首行列偏移必须一致',
  )
  const rgBomFile = await collect(rgService, { query: 'bomtoken', workspaceId: 'ws-a', include: 'bom-rg.txt' })
  assert.equal(rgBomFile.events[0].start, 0)
  const rgBomSingle = await rgService.replace({
    mode: 'single',
    query: 'bomtoken',
    replacement: 'BOMRG',
    workspaceId: 'ws-a',
    relativePath: 'bom-rg.txt',
    lineNumber: rgBomFile.events[0].lineNumber,
    start: rgBomFile.events[0].start,
    end: rgBomFile.events[0].end,
    matchText: rgBomFile.events[0].matchText,
  })
  assert.equal(rgBomSingle.filesChanged, 1, 'rg 结果坐标应能直接用于 BOM 文件单条替换')
  assert.equal(await fs.readFile(path.join(alpha, 'bom-rg.txt'), 'utf8'), '\uFEFFBOMRG one bomtoken\n')
  const rgBomAnchor = await rgService.replace({
    mode: 'files',
    query: '^bomtoken',
    regex: true,
    replacement: 'BOMANCHOR',
    files: [{ workspaceId: 'ws-a', relativePath: 'bom-anchor.txt', expectedMatches: 2 }],
  })
  assert.equal(rgBomAnchor.filesChanged, 1, '^ 锚定正则应能在保留 BOM 的文件中匹配每行行首')
  assert.equal(rgBomAnchor.replacements, 2)
  assert.equal(await fs.readFile(path.join(alpha, 'bom-anchor.txt'), 'utf8'), '\uFEFFBOMANCHOR one\nBOMANCHOR two\n')
  rgService.dispose()
  await assert.rejects(async () => rgService.prepare({ query: 'needle' }), error => error.code === 'search-disposed')
}

// ------------------------------------------------------------ 替换安全与保留大小写

const singlePath = path.join(alpha, 'src', 'single.txt')
const singleResult = await nodeService.replace({
  mode: 'single',
  query: 'foo',
  replacement: 'qux',
  preserveCase: true,
  workspaceId: 'ws-a',
  relativePath: 'src/single.txt',
  lineNumber: 1,
  start: 0,
  end: 3,
  matchText: 'foo',
})
assert.equal(singleResult.filesChanged, 1)
assert.equal(singleResult.replacements, 1)
assert.equal(await fs.readFile(singlePath, 'utf8'), 'qux foo FOO Foo fooBar\n')
const staleSingle = await nodeService.replace({
  mode: 'single',
  query: 'foo',
  replacement: 'bad',
  workspaceId: 'ws-a',
  relativePath: 'src/single.txt',
  lineNumber: 1,
  start: 0,
  end: 3,
  matchText: 'foo',
})
assert.equal(staleSingle.filesChanged, 0)
assert.equal(staleSingle.results[0].reason, 'no-match')

const fileReplace = await nodeService.replace({
  mode: 'files',
  query: 'foo',
  replacement: 'bar',
  preserveCase: true,
  files: [{ workspaceId: 'ws-a', relativePath: 'src/single.txt' }],
})
assert.equal(fileReplace.filesChanged, 1)
assert.equal(fileReplace.replacements, 4)
assert.equal(await fs.readFile(singlePath, 'utf8'), 'qux bar BAR Bar barBar\n')

const replaceAll = await nodeService.replace({
  mode: 'files',
  query: 'alpha',
  replacement: 'beta',
  preserveCase: true,
  files: [{ workspaceId: 'ws-a', relativePath: 'replace-all.txt' }],
})
assert.equal(replaceAll.replacements, 3)
assert.equal(await fs.readFile(path.join(alpha, 'replace-all.txt'), 'utf8'), 'beta beta BETA\n')
const staleCountReplace = await nodeService.replace({
  mode: 'files',
  query: 'beta',
  replacement: 'stale-write',
  files: [{ workspaceId: 'ws-a', relativePath: 'replace-all.txt', expectedMatches: 2 }],
})
assert.equal(staleCountReplace.filesChanged, 0, '文件内匹配数与搜索结果不一致时不得写回')
assert.equal(staleCountReplace.results[0].reason, 'stale')
assert.equal(await fs.readFile(path.join(alpha, 'replace-all.txt'), 'utf8'), 'beta beta BETA\n')
const countedReplace = await nodeService.replace({
  mode: 'files',
  query: 'beta',
  replacement: 'gamma',
  preserveCase: true,
  files: [{ workspaceId: 'ws-a', relativePath: 'replace-all.txt', expectedMatches: 3 }],
})
assert.equal(countedReplace.filesChanged, 1)
assert.equal(countedReplace.replacements, 3)
assert.equal(await fs.readFile(path.join(alpha, 'replace-all.txt'), 'utf8'), 'gamma gamma GAMMA\n')

const skipped = await nodeService.replace({
  mode: 'files',
  query: 'needle',
  replacement: 'x',
  files: [
    { workspaceId: 'ws-a', relativePath: 'image.png' },
    { workspaceId: 'ws-a', relativePath: 'big.txt' },
    { workspaceId: 'ws-a', relativePath: '../outside.txt' },
    { workspaceId: 'ws-missing', relativePath: 'a.txt' },
  ],
})
assert.equal(skipped.filesChanged, 0)
assert.equal(skipped.replacements, 0)
assert.deepEqual(skipped.results.map(result => result.reason), ['binary', 'too-large', 'invalid-path', 'workspace-not-bound'])
assert.equal((await fs.stat(path.join(alpha, 'big.txt'))).size, 2 * 1024 * 1024 + 23, '跳过文件不应被改写')

const bomReplace = await nodeService.replace({
  mode: 'files',
  query: 'bomtoken',
  replacement: 'BOMFIX',
  files: [{ workspaceId: 'ws-a', relativePath: 'bom.txt', expectedMatches: 2 }],
})
assert.equal(bomReplace.filesChanged, 1)
assert.equal(bomReplace.replacements, 2)
assert.equal(
  await fs.readFile(path.join(alpha, 'bom.txt'), 'utf8'),
  '\uFEFFBOMFIX one BOMFIX\n',
  '替换必须保留 UTF-8 BOM',
)
const leftoverTemps = (await fs.readdir(alpha)).filter(name => name.startsWith('.dsh-codekit-replace-'))
assert.deepEqual(leftoverTemps, [], '原子写回成功后不应遗留临时文件')

// replace 必须拒绝含 NUL 的替换文本与含 NUL 的目标文件
await assert.rejects(
  nodeService.replace({ mode: 'files', query: 'a', replacement: 'x\0y', files: [] }),
  error => error.code === 'invalid-replacement' && error.status === 400,
)
const nulTextPath = path.join(alpha, 'nul-inside.txt')
await fs.writeFile(nulTextPath, Buffer.from('hello needle\x00world\n', 'utf8'))
const nulReplace = await nodeService.replace({
  mode: 'files',
  query: 'needle',
  replacement: 'safe',
  files: [{ workspaceId: 'ws-a', relativePath: 'nul-inside.txt' }],
})
assert.equal(nulReplace.filesChanged, 0)
assert.equal(nulReplace.results[0].reason, 'binary', '含 NUL 字节的文件不得被 replace 写坏')

// mode: 'matches' 精确跳过用户忽略的条目
const matchesTarget = path.join(alpha, 'selective.txt')
await fs.writeFile(matchesTarget, 'keepone keepone keepone\n', 'utf8')
const matchesReplace = await nodeService.replace({
  mode: 'matches',
  query: 'keepone',
  replacement: 'replaced',
  files: [{
    workspaceId: 'ws-a',
    relativePath: 'selective.txt',
    matches: [
      { lineNumber: 1, start: 0, end: 7, matchText: 'keepone' },
      { lineNumber: 1, start: 16, end: 23, matchText: 'keepone' },
    ],
  }],
})
assert.equal(matchesReplace.filesChanged, 1)
assert.equal(matchesReplace.replacements, 2)
assert.equal(await fs.readFile(matchesTarget, 'utf8'), 'replaced keepone replaced\n')

// ------------------------------------------------------------ HTTP：NDJSON 流、断开取消与错误事件

function makeApiRequest(action, payload) {
  const text = JSON.stringify(payload)
  return {
    method: 'POST',
    url: `/dsh-codekit/api/${action}`,
    headers: {
      'content-type': 'application/json',
      'x-dsh-codekit': '1',
      'sec-fetch-site': 'same-origin',
    },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(text, 'utf8')
    },
  }
}

function makeApiResponse() {
  const listeners = new Map()
  const state = { status: null, headers: null, chunks: [], ended: false }
  const response = {
    state,
    writableEnded: false,
    destroyed: false,
    writeHead(status, headers) {
      state.status = status
      state.headers = headers
    },
    write(chunk) {
      state.chunks.push(String(chunk))
      return true
    },
    end(chunk) {
      if (typeof chunk === 'string') state.chunks.push(chunk)
      response.writableEnded = true
      state.ended = true
    },
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return response
    },
    off(event, listener) {
      const list = listeners.get(event) ?? []
      const index = list.indexOf(listener)
      if (index >= 0) list.splice(index, 1)
      if (list.length === 0) listeners.delete(event)
      return response
    },
    emit(event) {
      for (const listener of [...(listeners.get(event) ?? [])]) listener()
    },
    listeners,
  }
  return response
}

const apiHandler = createApiHandler({ service: {}, searchService: nodeService, apiPath: '/dsh-codekit/api' })
{
  const response = makeApiResponse()
  await apiHandler(makeApiRequest('searchText', { query: 'needle', workspaceId: 'ws-a' }), response)
  assert.equal(response.state.status, 200)
  assert.equal(response.state.headers['content-type'], 'application/x-ndjson; charset=utf-8')
  assert.equal(response.state.headers['cache-control'], 'no-store')
  assert.equal(response.state.headers['x-content-type-options'], 'nosniff')
  assert.equal(response.state.ended, true)
  const body = response.state.chunks.join('')
  assert.ok(body.endsWith('\n'), 'NDJSON 每条事件应以换行结束')
  const events = body.trim().split('\n').map(line => JSON.parse(line))
  const matches = events.filter(event => event.type === 'match')
  assert.ok(matches.length > 0)
  assert.ok(matches.every(event => typeof event.workspaceId === 'string'
    && typeof event.relativePath === 'string'
    && typeof event.lineNumber === 'number'
    && typeof event.start === 'number'
    && typeof event.end === 'number'
    && typeof event.lineText === 'string'))
  const done = events.at(-1)
  assert.equal(done.type, 'done')
  assert.equal(done.totalMatches, matches.length)
  assert.equal(done.truncated, false)
  assert.ok(done.tool === 'node' || done.tool === 'rg')
  assert.equal((response.listeners.get('close') ?? []).length, 0, '流正常结束后应移除 close 监听')
}
{
  const response = makeApiResponse()
  await apiHandler(makeApiRequest('searchText', { query: '(', regex: true }), response)
  assert.equal(response.state.status, 400)
  assert.match(response.state.headers['content-type'], /application\/json/)
  const payload = JSON.parse(response.state.chunks.join(''))
  assert.equal(payload.ok, false)
  assert.equal(payload.error.code, 'invalid-query')
}
{
  const response = makeApiResponse()
  await apiHandler(makeApiRequest('replaceSearch', {
    mode: 'files',
    query: 'needle',
    replacement: 'api-write',
    files: [{ workspaceId: 'ws-a', relativePath: 'src/c.php' }],
  }), response)
  assert.equal(response.state.status, 200)
  assert.match(response.state.headers['content-type'], /application\/json/)
  const payload = JSON.parse(response.state.chunks.join(''))
  assert.equal(payload.ok, true)
  assert.equal(payload.value.filesChanged, 1)
  assert.ok(payload.value.replacements > 0)
  assert.ok((await fs.readFile(path.join(alpha, 'src', 'c.php'), 'utf8')).includes('api-write'))
}
{
  const noServiceHandler = createApiHandler({ service: {}, apiPath: '/dsh-codekit/api' })
  const searchResponse = makeApiResponse()
  await noServiceHandler(makeApiRequest('searchText', { query: 'x' }), searchResponse)
  assert.equal(searchResponse.state.status, 503)
  assert.equal(JSON.parse(searchResponse.state.chunks.join('')).error.code, 'search-unavailable')
  const replaceResponse = makeApiResponse()
  await noServiceHandler(makeApiRequest('replaceSearch', { mode: 'files', query: 'x', replacement: 'y', files: [] }), replaceResponse)
  assert.equal(replaceResponse.state.status, 503)
  assert.equal(JSON.parse(replaceResponse.state.chunks.join('')).error.code, 'search-unavailable')
}
{
  let abortedOnClose = false
  const response = makeApiResponse()
  const fakeService = {
    prepare(body) { return body },
    async *runSearch(_prepared, { signal }) {
      response.emit('close')
      abortedOnClose = signal.aborted
      yield { type: 'done', totalMatches: 0, files: 0, truncated: false, cancelled: true, errors: [], tool: 'fake', tookMs: 1 }
    },
  }
  const handler = createApiHandler({ service: {}, searchService: fakeService, apiPath: '/dsh-codekit/api' })
  await handler(makeApiRequest('searchText', { query: 'x' }), response)
  assert.equal(abortedOnClose, true, '客户端断开连接应立即中止宿主搜索')
  assert.equal(response.state.ended, true)
  assert.equal(response.listeners.has('close'), false)
}
{
  const response = makeApiResponse()
  const fakeService = {
    prepare(body) { return body },
    async *runSearch() {
      yield {
        type: 'match',
        workspaceId: 'ws-a',
        relativePath: 'a.txt',
        lineNumber: 1,
        column: 1,
        start: 0,
        end: 1,
        lineText: 'x',
        matchText: 'x',
      }
      throw new Error('流中断')
    },
  }
  const handler = createApiHandler({ service: {}, searchService: fakeService, apiPath: '/dsh-codekit/api' })
  await handler(makeApiRequest('searchText', { query: 'x' }), response)
  assert.equal(response.state.status, 200)
  const events = response.state.chunks.join('').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(events.length, 2)
  assert.equal(events[0].type, 'match')
  assert.equal(events[1].type, 'error')
  assert.match(events[1].message, /流中断/)
  assert.equal(response.state.ended, true)
}

// 线性 NFA glob 匹配防 ReDoS 回归 + client.search.js 导出 replaceMatchesInText
{
  const started = Date.now()
  const adversarial = 'a*'.repeat(12) + 'b'
  const rules = parseSearchFilters(adversarial)
  assert.equal(pathMatchesFilters('a'.repeat(50), rules, []), false)
  assert.ok(Date.now() - started < 50, '对抗性多星号 glob 必须在线性时间内结束（无 ReDoS 回溯）')

  const clientSearchSource = await fs.readFile(path.join(packageRoot, 'client.search.js'), 'utf8')
  assert.match(clientSearchSource, /replaceMatchesInText/u, 'client.search.js 必须导出 replaceMatchesInText')
}

nodeService.dispose()

console.log('search: 全部断言通过')
