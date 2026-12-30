/**
 * 编辑器运行时分包测试：用与 DSH Client Module Loader 相同的注册/按需导入契约
 * 执行真实构建产物（client.editor.js + client.lang.*.js），验证：
 * - 分片注册、依赖与共享 CodeMirror/Lezer 运行时；
 * - 按扩展名懒加载与未知后缀纯文本降级；
 * - 全部要求语言的真实解析（无错误节点）；
 * - 单 EditorView 生命周期、草稿/滚动/选区缓存、脏状态、保存快照与换行保留。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const languageChunks = [
  'php', 'xml', 'python', 'javascript', 'vue', 'html', 'css', 'sass', 'less',
  'json', 'jsonc', 'sql', 'yaml', 'markdown', 'properties', 'shell',
]

// ------------------------------------------------------------ 模拟 DSH 分片加载器

const registrations = new Map()
const fakeWindow = {
  __ModuleLoader__: {
    load(registration) {
      const key = registration.chunk === undefined ? registration.id : `dsh-codekit/${registration.chunk}`
      registrations.set(key, registration)
    },
  },
}

for (const file of ['client.editor.js', ...languageChunks.map(name => `client.lang.${name}.js`)]) {
  const fullPath = path.join(packageRoot, file)
  const source = fs.readFileSync(fullPath, 'utf8')
  new Function('window', source)(fakeWindow)
}

assert.equal(registrations.size, 1 + languageChunks.length)
const coreRegistration = registrations.get('dsh-codekit/client.editor.js')
assert.ok(coreRegistration)
assert.equal(coreRegistration.id, '@lumiacgn/dsh-codekit')
assert.equal(coreRegistration.deps, undefined)
for (const name of languageChunks) {
  const registration = registrations.get(`dsh-codekit/client.lang.${name}.js`)
  assert.ok(registration, `应注册语言分片 ${name}`)
  assert.equal(registration.id, '@lumiacgn/dsh-codekit')
  assert.deepEqual(registration.deps, ['./client.editor.js'], `${name} 应共享编辑器运行时`)
}

const moduleCache = new Map()
function loadModule(id) {
  const cached = moduleCache.get(id)
  if (cached !== undefined) return cached
  const registration = registrations.get(id)
  if (registration === undefined) throw new Error(`missing module registration: ${id}`)
  for (const dep of registration.deps ?? []) {
    if (!dep.startsWith('./')) throw new Error(`unexpected dependency ${dep}`)
    loadModule(`dsh-codekit/${dep.slice(2)}`)
  }
  const require = specifier => {
    if (specifier.startsWith('./')) return loadModule(`dsh-codekit/${specifier.slice(2)}`)
    throw new Error(`unexpected runtime require ${specifier} from ${id}`)
  }
  const exports = registration.factory(require)
  moduleCache.set(id, exports)
  return exports
}

const runtime = loadModule('dsh-codekit/client.editor.js')
assert.equal(typeof runtime.createEditorWorkspace, 'function')
assert.equal(typeof runtime.loadLanguageSupport, 'function')
assert.equal(typeof runtime.languageRouteForPath, 'function')
assert.equal(typeof runtime.detectLineSeparator, 'function')
assert.deepEqual(Object.keys(runtime.shared).sort(), [
  '@codemirror/autocomplete',
  '@codemirror/language',
  '@codemirror/state',
  '@codemirror/view',
  '@lezer/common',
  '@lezer/highlight',
  '@lezer/lr',
])

const loadedChunks = []
async function loadChunk(specifier) {
  loadedChunks.push(specifier)
  return loadModule(`dsh-codekit/${specifier.slice(2)}`)
}

// ------------------------------------------------------------ 扩展名路由与懒加载

assert.deepEqual(runtime.languageRouteForPath('main.PHP'), {
  chunk: './client.lang.php.js', variant: 'php', label: 'PHP',
})
assert.equal(runtime.languageRouteForPath('schema.xsd').chunk, './client.lang.xml.js')
assert.equal(runtime.languageRouteForPath('drawing.svg').variant, 'xml')
assert.equal(runtime.languageRouteForPath('main.py').chunk, './client.lang.python.js')
assert.deepEqual(runtime.languageRouteForPath('App.TSX'), {
  chunk: './client.lang.javascript.js', variant: 'tsx', label: 'TSX',
})
assert.equal(runtime.languageRouteForPath('index.mjs').variant, 'js')
assert.equal(runtime.languageRouteForPath('index.cjs').variant, 'js')
assert.equal(runtime.languageRouteForPath('App.jsx').variant, 'jsx')
assert.equal(runtime.languageRouteForPath('types.ts').variant, 'ts')
assert.equal(runtime.languageRouteForPath('App.vue').chunk, './client.lang.vue.js')
assert.equal(runtime.languageRouteForPath('page.html').chunk, './client.lang.html.js')
assert.equal(runtime.languageRouteForPath('style.scss').chunk, './client.lang.sass.js')
assert.equal(runtime.languageRouteForPath('theme.less').chunk, './client.lang.less.js')
assert.equal(runtime.languageRouteForPath('tsconfig.json').chunk, './client.lang.json.js')
assert.deepEqual(runtime.languageRouteForPath('settings.jsonc'), {
  chunk: './client.lang.jsonc.js', variant: 'jsonc', label: 'JSONC',
})
assert.equal(runtime.languageRouteForPath('query.sql').chunk, './client.lang.sql.js')
assert.equal(runtime.languageRouteForPath('compose.yml').chunk, './client.lang.yaml.js')
assert.equal(runtime.languageRouteForPath('README.md').chunk, './client.lang.markdown.js')
assert.equal(runtime.languageRouteForPath('.env').chunk, './client.lang.properties.js')
assert.equal(runtime.languageRouteForPath('.env.local').variant, 'properties')
assert.equal(runtime.languageRouteForPath('php.ini').variant, 'properties')
assert.equal(runtime.languageRouteForPath('deploy.sh').chunk, './client.lang.shell.js')
assert.equal(runtime.languageRouteForPath('deploy.bash').variant, 'shell')
assert.equal(runtime.languageRouteForPath('Makefile'), null)
assert.equal(runtime.languageRouteForPath('notes.unknownext'), null, '未知后缀必须降级纯文本')

{
  const cache = new Map()
  const before = loadedChunks.length
  const unknown = await runtime.loadLanguageSupport('notes.unknownext', loadChunk, cache)
  assert.deepEqual(unknown, { support: null, languageLabel: 'Plain text', languageError: null })
  assert.equal(loadedChunks.length, before, '未知后缀不应加载任何语言分片')

  const php = await runtime.loadLanguageSupport('a.php', loadChunk, cache)
  assert.equal(php.languageLabel, 'PHP')
  assert.equal(php.languageError, null)
  assert.equal(loadedChunks.length, before + 1)
  await runtime.loadLanguageSupport('b.phtml', loadChunk, cache)
  assert.equal(loadedChunks.length, before + 1, '同一语言变体应复用已加载分片')

  await runtime.loadLanguageSupport('a.js', loadChunk, cache)
  await runtime.loadLanguageSupport('a.jsx', loadChunk, cache)
  await runtime.loadLanguageSupport('a.ts', loadChunk, cache)
  await runtime.loadLanguageSupport('a.tsx', loadChunk, cache)
  assert.equal(loadedChunks.filter(spec => spec === './client.lang.javascript.js').length, 1, 'JS/JSX/TS/TSX 共享一个按需分片')
  await runtime.loadLanguageSupport('a.jsonc', loadChunk, cache)
  assert.equal(loadedChunks.filter(spec => spec === './client.lang.jsonc.js').length, 1, 'JSONC 使用独立解析器')
  await runtime.loadLanguageSupport('.env', loadChunk, cache)
  await runtime.loadLanguageSupport('app.ini', loadChunk, cache)
  assert.equal(loadedChunks.filter(spec => spec === './client.lang.properties.js').length, 1)
}

// ------------------------------------------------------------ 真实语法解析

const parseSamples = [
  ['a.php', '<?php\nfunction greet($name) {\n  return "Hello " . $name;\n}\n'],
  ['a.xml', '<?xml version="1.0"?>\n<root attr="1"><child /></root>\n'],
  ['a.xsd', '<?xml version="1.0"?>\n<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="a" /></xs:schema>\n'],
  ['a.svg', '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>\n'],
  ['a.py', 'def greet(name):\n    return f"Hello {name}"\n'],
  ['a.js', 'const add = (a, b) => a + b;\nconsole.log(add(1, 2));\n'],
  ['a.mjs', 'export const answer = 42;\n'],
  ['a.cjs', 'module.exports = { answer: 42 };\n'],
  ['a.jsx', 'const el = <div className="x">Hi</div>;\n'],
  ['a.ts', 'interface User { id: number }\nconst user: User = { id: 1 };\n'],
  ['a.tsx', 'const App = (): JSX.Element => <div>Hi</div>;\n'],
  ['a.vue', '<template><div class="x">{{ msg }}</div></template>\n<script setup lang="ts">\nconst msg: string = "hi"\n</script>\n<style lang="scss">\n.x { color: red; }\n</style>\n'],
  ['a.html', '<!doctype html><html><body><p>Hi</p></body></html>\n'],
  ['a.css', '.a { color: red; }\n'],
  ['a.scss', '$color: red;\n.a { color: $color; &:hover { color: blue; } }\n'],
  ['a.less', '@color: red;\n.a { color: @color; }\n'],
  ['a.json', '{"name":"codekit","items":[1,true,null]}\n'],
  ['a.jsonc', '{\n  // comment\n  "name": "codekit",\n  /* block */\n  "items": [1, true, null,],\n}\n'],
  ['a.sql', 'SELECT id, name FROM users WHERE active = 1;\n'],
  ['a.yaml', 'name: CodeKit\nenabled: true\nitems:\n  - one\n  - two\n'],
  ['a.yml', 'name: CodeKit\nenabled: true\n'],
  ['a.md', '# Title\n\nSome **bold** text and `code`.\n\n- one\n- two\n'],
  ['.env', '# comment\nKEY=value\n'],
  ['a.ini', '[section]\nname = codekit\n'],
  ['a.sh', '#!/bin/bash\nset -e\necho "hello $USER"\n'],
  ['a.bash', 'echo "hello $USER"\n'],
]

const languageCache = new Map()
for (const [filePath, sample] of parseSamples) {
  const result = await runtime.loadLanguageSupport(filePath, loadChunk, languageCache)
  assert.equal(result.languageError, null, `${filePath} 不应降级`)
  assert.ok(result.support, `${filePath} 应返回语言支持`)
  const language = result.support.language ?? result.support
  const tree = language.parser.parse(sample)
  const errors = []
  tree.iterate({
    enter(node) {
      if (node.type.isError) errors.push(`${node.name}:${node.from}-${node.to}`)
    },
  })
  assert.deepEqual(errors, [], `${filePath} 应无语法错误节点`)

  if (filePath === 'a.vue') {
    const treeText = tree.toString()
    assert.match(treeText, /Interpolation/u, 'Vue template 插值应被解析')
    assert.match(treeText, /Script/u, 'Vue script 块应被解析为脚本')
    assert.match(treeText, /StyleText/u, 'Vue style 块应被解析为样式')
  }
  if (filePath === 'a.jsonc') {
    const treeText = tree.toString()
    assert.match(treeText, /LineComment/u, 'JSONC 行注释应被解析')
    assert.match(treeText, /BlockComment/u, 'JSONC 块注释应被解析')
  }
}

// ------------------------------------------------------------ 工作区生命周期

function createFakeViews() {
  const views = []
  const createView = config => {
    const view = {
      state: config.state,
      parent: config.parent,
      scrollDOM: { scrollTop: 0, scrollLeft: 0 },
      destroyed: false,
      dispatch(spec) {
        this.state = this.state.update(spec).state
      },
      destroy() {
        this.destroyed = true
      },
    }
    views.push(view)
    return view
  }
  return { views, createView }
}

{
  const { views, createView } = createFakeViews()
  const dirtyLog = []
  const manager = runtime.createEditorWorkspace({
    loadChunk,
    getLocale: () => 'en',
    highlightDurationMs: 25,
    onDirtyChange: (id, dirty) => dirtyLog.push([id, dirty]),
    createView,
  })
  const before = loadedChunks.length
  const largeInfo = await manager.openTab({
    id: 'large',
    path: 'big.php',
    doc: 'x'.repeat(1024 * 1024 + 1),
    large: true,
  })
  assert.equal(largeInfo.large, true)
  assert.equal(largeInfo.languageLabel, 'Plain text')
  assert.equal(largeInfo.languageError, null)
  assert.equal(loadedChunks.length, before, '大文件模式不得请求语言解析器')
  assert.equal(manager.getText('large').length, 1024 * 1024 + 1)
  assert.equal(manager.getStats().openTabs, 1)

  const jsInfo = await manager.openTab({ id: 't1', path: 'src/a.js', doc: 'const a = 1\n', large: false })
  assert.equal(jsInfo.languageLabel, 'JavaScript')
  assert.equal(jsInfo.languageError, null)
  assert.ok(loadedChunks.includes('./client.lang.javascript.js'))
  await manager.openTab({ id: 't2', path: 'src/b.txt', doc: 'two\n', large: false })
  assert.equal(manager.getStats().openTabs, 3)

  await manager.openTab({ id: 'crlf', path: 'src/windows.css', doc: 'a {\r\n  color: red;\r\n}\r\n', large: false })
  assert.equal(manager.getText('crlf'), 'a {\r\n  color: red;\r\n}\r\n', 'CRLF 换行风格应原样保留')
  assert.equal(manager.getText('t2'), 'two\n')
  assert.equal(runtime.detectLineSeparator('a\r\nb\n'), '\r\n')
  assert.equal(runtime.detectLineSeparator('a\nb\r\n'), '\n')
  assert.equal(manager.revealLine('t2', 2), true, '未挂载标签应缓存行跳转请求')

  manager.mount('t1', 'host-1')
  assert.equal(views.length, 1)
  const firstView = views[0]
  firstView.scrollDOM.scrollTop = 120
  firstView.scrollDOM.scrollLeft = 8
  firstView.state = firstView.state.update({
    changes: { from: 0, insert: '// edited\n' },
    selection: { anchor: 10 },
  }).state
  manager.handleUpdate('t1', { state: firstView.state, docChanged: true })
  assert.deepEqual(dirtyLog, [['t1', true]])
  manager.markSaved('t1', manager.getSnapshot('t1'))
  assert.deepEqual(dirtyLog, [['t1', true], ['t1', false]])
  assert.equal(manager.getStats().mountedViews, 1)

  manager.mount('t2', 'host-2')
  assert.equal(views.length, 2)
  assert.equal(views[1].state.doc.lineAt(views[1].state.selection.main.head).number, 2, '挂载时应应用未完成的行跳转')
  assert.equal(firstView.destroyed, true, '切换标签必须销毁旧 EditorView')
  assert.equal(manager.getStats().mountedViews, 1)

  const snapshot = manager.getSnapshot('t1')
  const savingView = manager.mount('t1', 'host-3')
  savingView.state = savingView.state.update({ changes: { from: 0, insert: '// during save\n' } }).state
  manager.handleUpdate('t1', { state: savingView.state, docChanged: true })
  assert.deepEqual(dirtyLog.at(-1), ['t1', true])
  manager.markSaved('t1', snapshot)
  assert.deepEqual(dirtyLog.at(-1), ['t1', true], '保存期间继续输入应保持未保存状态')
  manager.markSaved('t1', manager.getSnapshot('t1'))
  assert.deepEqual(dirtyLog.at(-1), ['t1', false])

  manager.unmount('t1')
  const restored = manager.mount('t1', 'host-4')
  assert.equal(restored.state.doc.toString().startsWith('// during save\n// edited\n'), true, '重新挂载应保留草稿与选区')
  assert.equal(restored.state.selection.main.head, 25, '重新挂载应恢复光标位置')
  assert.equal(restored.scrollDOM.scrollTop, 120, '重新挂载应恢复滚动位置')
  assert.equal(restored.scrollDOM.scrollLeft, 8)
  assert.equal(views.at(-1).destroyed, false)
  assert.equal(manager.getStats().mountedViews, 1)

  manager.setLocale('zh')
  assert.equal(restored.state.phrase('Find'), '查找')
  assert.equal(restored.state.phrase('Replace'), '替换')
  assert.equal(runtime.languagePhrases('zh')['replace all'], '全部替换')
  assert.equal(runtime.languagePhrases('en').Find, 'Find')
  assert.equal(manager.revealLine('t1', 2), true)
  assert.equal(restored.state.doc.lineAt(restored.state.selection.main.head).number, 2, '已挂载编辑器应定位到目标行')
  assert.equal(manager.revealLine('t1', 999), true, '超出行号应夹取到末行')
  assert.equal(restored.state.doc.lineAt(restored.state.selection.main.head).number, restored.state.doc.lines)
  assert.equal(manager.revealLine('missing', 1), false)
  assert.equal(manager.revealLine('t1', 'not-a-line'), false)
  assert.equal(manager.highlightMatch('t1', 2, 3, 9), true)
  assert.equal(restored.state.selection.main.anchor, restored.state.doc.line(2).from + 3)
  assert.equal(restored.state.selection.main.head, restored.state.doc.line(2).from + 9)
  assert.equal(manager.getSelectedText('t1'), 'edited', '搜索匹配定位应选中匹配范围')
  assert.equal(manager.getRawText('t1'), '// during save\n// edited\nconst a = 1\n')
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(manager.getRawText('t1'), '// during save\n// edited\nconst a = 1\n', '临时高亮清除不得改动文档')
  assert.deepEqual(dirtyLog.at(-1), ['t1', false])
  assert.equal(manager.setText('t1', '// during save\n// edited\nconst a = 2\n'), true)
  assert.deepEqual(dirtyLog.at(-1), ['t1', true], '替换同步 setText 应触发未保存状态')
  assert.equal(manager.getText('t1'), '// during save\n// edited\nconst a = 2\n')

  const beforeRenameText = manager.getRawText('t1')
  const beforeRenameSelected = manager.getSelectedText('t1')
  const renamedInfo = await manager.renameTab('t1', 't1-renamed', 'src/renamed.txt')
  assert.ok(renamedInfo, '重命名标签应迁移内部状态')
  assert.equal(renamedInfo.languageLabel, 'Plain text', '重命名后应按新扩展名重新加载语言支持')
  assert.equal(manager.getText('t1'), null)
  assert.equal(manager.getRawText('t1-renamed'), beforeRenameText, '重命名不得丢失草稿')
  assert.equal(manager.getSelectedText('t1-renamed'), beforeRenameSelected, '重命名不得丢失选区')
  assert.equal(manager.getStats().mountedViews, 1, '重命名不得销毁当前编辑器挂载')
  const renamedTab = manager.tabs.get('t1-renamed')
  assert.ok(renamedTab.stableKey)
  manager.markSaved('t1-renamed', manager.getSnapshot('t1-renamed'))
  assert.deepEqual(dirtyLog.at(-1), ['t1-renamed', false], '重命名后标记保存应回传新标签 id')
  const renamedState = renamedTab.view.state.update({ changes: { from: 0, insert: '// renamed\n' } }).state
  manager.handleUpdateByStableKey(renamedTab.stableKey, { state: renamedState, docChanged: true })
  assert.deepEqual(dirtyLog.at(-1), ['t1-renamed', true], '重命名后编辑更新应回传到新标签 id')
  assert.equal(await manager.renameTab('t1-missing', 'x', 'x.txt'), null)
  assert.equal(await manager.renameTab('t1-renamed', 't2', 'src/b.txt'), null, '目标 id 冲突时不得覆盖已有标签')

  manager.closeTab('t1-renamed')
  assert.equal(views.at(-1).destroyed, true, '关闭活动标签必须销毁 EditorView')
  assert.equal(manager.getText('t1-renamed'), null, '关闭标签必须释放 EditorState 缓存')
  // 打开第 4 个干净未挂载标签时，最早的干净标签 large 已按 LRU(3) 自动逐出。
  assert.equal(manager.getStats().openTabs, 2)

  // LRU(3) 逐出：干净后台标签超出上限自动逐出并回调 onTabEvicted；脏标签绝不逐出。
  const evicted = []
  const lruViews = createFakeViews()
  const lruManager = runtime.createEditorWorkspace({
    loadChunk,
    getLocale: () => 'zh',
    maxCleanTabStates: 3,
    onTabEvicted: (id, cursor) => evicted.push([id, cursor]),
    createView: lruViews.createView,
  })
  await lruManager.openTab({ id: 'c1', path: 'c1.txt', doc: '1\n2\n3\n', large: false })
  await lruManager.openTab({ id: 'c2', path: 'c2.txt', doc: 'two\n', large: false })
  await lruManager.openTab({ id: 'c3', path: 'c3.txt', doc: 'three\n', large: false })
  await lruManager.openTab({ id: 'dirty1', path: 'd.txt', doc: 'dirty\n', large: false, initialDirty: true })
  await lruManager.openTab({ id: 'c4', path: 'c4.txt', doc: 'four\n', large: false })
  assert.equal(evicted.length, 1)
  assert.equal(evicted[0][0], 'c1', '最早未修改的后台标签应被 LRU 逐出')
  assert.equal(lruManager.getText('c1'), null)
  assert.equal(lruManager.getText('dirty1'), 'dirty\n', '脏标签绝不能被 LRU 逐出')
  lruManager.dispose()

  // onAddToChatShortcut 与 onSelectionChange（选中、滚动清空、失焦清空）
  let shortcutTabId = null
  const selectionEvents = []
  const chatViews = createFakeViews()
  const chatCreateView = config => {
    const view = chatViews.createView(config)
    view.hasFocus = true
    view.coordsAtPos = () => ({ left: 100, top: 200, right: 102, bottom: 218 })
    view.scrollDOM = {
      scrollTop: 0,
      scrollLeft: 0,
      listeners: new Map(),
      addEventListener(type, fn) { this.listeners.set(type, fn) },
      removeEventListener(type, fn) { if (this.listeners.get(type) === fn) this.listeners.delete(type) },
    }
    return view
  }
  const chatManager = runtime.createEditorWorkspace({
    loadChunk,
    getLocale: () => 'zh',
    onAddToChatShortcut: id => { shortcutTabId = id },
    onSelectionChange: event => selectionEvents.push(event),
    createView: chatCreateView,
  })
  await chatManager.openTab({ id: 'chat-1', path: 'src/app.js', doc: 'line1\nline2\nline3\n', large: false })
  const chatView = chatManager.mount('chat-1', 'host-chat')
  chatView.dispatch({ selection: { anchor: 0, head: 11 } })
  chatManager.handleUpdate('chat-1', { state: chatView.state, selectionSet: true, docChanged: false, focusChanged: false })
  assert.equal(selectionEvents.at(-1).empty, false)
  assert.equal(selectionEvents.at(-1).fromLine, 1)
  assert.equal(selectionEvents.at(-1).toLine, 2)
  assert.equal(selectionEvents.at(-1).text, 'line1\nline2')
  assert.equal(selectionEvents.at(-1).tooLong, false)
  assert.deepEqual(chatManager.getSelectionLineRange('chat-1'), { hasSelection: true, fromLine: 1, toLine: 2 })
  // replaceSelectionText 原地替换（支持整篇替换）
  assert.equal(chatManager.replaceSelectionText('chat-1', 'LINE1\nLINE2'), true)
  assert.equal(chatManager.getText('chat-1'), 'LINE1\nLINE2\nline3\n')
  assert.equal(chatManager.replaceSelectionText('chat-1', 'replaced-all', { wholeDocument: true }), true)
  assert.equal(chatManager.getText('chat-1'), 'replaced-all')
  // 滚动时立即通知清空悬浮胶囊
  chatView.scrollDOM.listeners.get('scroll')?.()
  assert.equal(selectionEvents.at(-1).empty, true)
  assert.equal(chatView.scrollDOM.listeners.size, 1)
  // 失焦时立即清空
  chatView.hasFocus = false
  chatManager.handleUpdate('chat-1', { state: chatView.state, selectionSet: false, docChanged: false, focusChanged: true })
  assert.equal(selectionEvents.at(-1).empty, true)
  // 超 10 KiB 选区不传递 text 给嗅探器
  await chatManager.openTab({ id: 'long-sel', path: 'long.txt', doc: 'a'.repeat(10 * 1024 + 5), large: false })
  const longSelView = chatManager.mount('long-sel', 'host-long-sel')
  longSelView.dispatch({ selection: { anchor: 0, head: 10 * 1024 + 5 } })
  chatManager.handleUpdate('long-sel', { state: longSelView.state, selectionSet: true, docChanged: false, focusChanged: false })
  assert.equal(selectionEvents.at(-1).text, null)
  assert.equal(selectionEvents.at(-1).tooLong, true)
  // Mod-l 回调验证
  chatManager.onAddToChatShortcut('chat-1')
  assert.equal(shortcutTabId, 'chat-1')
  chatManager.dispose()
  assert.equal(chatView.scrollDOM.listeners.size, 0, 'dispose 必须移除 scroll 监听')
  assert.equal(longSelView.scrollDOM.listeners.size, 0, 'dispose 必须移除 scroll 监听')

  // 只读历史版本标签 + 单行内联 Blame decoration + 光标变化回调
  const cursorEvents = []
  const blameManager = runtime.createEditorWorkspace({
    loadChunk,
    getLocale: () => 'zh',
    onCursorLineChange: payload => cursorEvents.push(payload),
    createView,
  })
  const revInfo = await blameManager.openTab({
    id: 'rev-1',
    path: 'src/old.js',
    doc: 'line 1\nline 2\nline 3\n',
    large: false,
    readOnly: true,
  })
  assert.equal(revInfo.readOnly, true)
  const revView = blameManager.mount('rev-1', 'host-rev')
  assert.equal(revView.state.readOnly, true, '只读历史版本应锁定编辑')
  assert.equal(cursorEvents.length, 0, '只读标签不应触发 Blame 光标查询')

  await blameManager.openTab({ id: 'edit-1', path: 'src/blame.js', doc: 'a\nb\nc\n', large: false })
  const editView = blameManager.mount('edit-1', 'host-edit')
  assert.equal(cursorEvents.length, 1)
  assert.equal(cursorEvents[0].line, 1)
  assert.equal(cursorEvents[0].lineDirty, false)
  assert.equal(blameManager.setBlameDecoration('edit-1', { line: 1, text: 'Alice, 1 天前 • init', data: { committed: true, hash: '0123456' } }), true)
  assert.equal(blameManager.setBlameDecoration('edit-1', { line: 99, text: 'x' }), false, '越界行号应拒绝挂载 Blame')
  // 移动光标到第 2 行 → inlineBlameField 自动清空，并回调 line: 2
  editView.dispatch({ selection: { anchor: editView.state.doc.line(2).from } })
  blameManager.handleUpdate('edit-1', { state: editView.state, selectionSet: true, docChanged: false })
  assert.equal(cursorEvents.at(-1).line, 2)
  assert.equal(blameManager.setBlameDecoration('edit-1', null), true)
  // 空选区且 wholeDocument: false 时必须拒绝静默替换整篇文档
  assert.equal(blameManager.replaceSelectionText('edit-1', 'REPLACED', { wholeDocument: false }), false)
  assert.equal(blameManager.getText('edit-1'), 'a\nb\nc\n')
  blameManager.dispose()

  manager.mount('t2', 'host-5')
  manager.dispose()
  assert.equal(views.at(-1).destroyed, true, '释放管理器必须销毁活动 EditorView')
  assert.equal(manager.getStats().openTabs, 0)
  assert.equal(manager.getStats().mountedViews, 0)
}

console.log('editor-runtime: 全部断言通过')
