/**
 * 原生 primitives 契约测试：用假的 Menu/Modal 渲染真实 CodekitPanel，
 * 验证优先走原生分支、菜单项与图标透传、Modal 的正文与 footer 传递正确。
 * 不访问真实 DSH 页面。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = fs.readFileSync(path.join(packageRoot, 'client.js'), 'utf8')

const h = (type, props, ...children) => ({ type, props: props ?? {}, children })
const menuCalls = []
const modalCalls = []
const fetchCalls = []

class FakeComponent {
  constructor(props) {
    this.props = props
    this.state = {}
  }

  setState() {}
}
FakeComponent.prototype.isReactComponent = {}

const fakeReact = {
  createElement: h,
  Fragment: Symbol.for('fragment'),
  Component: FakeComponent,
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useEffect() {},
  useRef(value) {
    return { current: value }
  },
  useSyncExternalStore(_subscribe, getSnapshot) {
    return getSnapshot()
  },
}

const ICON_NAMES = [
  'IconPlusOutlineRegular',
  'IconFolderOpenOutlineRegular',
  'IconSearchOutlineRegular',
  'IconCopyOutlineRegular',
  'IconRefreshOutlineRegular',
  'IconChevronsUpDownOutlineRegular',
  'IconEditOutlineRegular',
  'IconTrashOutlineRegular',
  'IconCodeOutlineRegular',
  'IconLinkOutlineRegular',
  'IconSettingsOutlineRegular',
]

const fakePrimitives = {
  Menu(props) {
    menuCalls.push(props)
    return h('div', { 'data-native-menu': 'true' })
  },
  Modal(props) {
    modalCalls.push(props)
    return h('div', { 'data-native-modal': 'true' },
      h('h2', null, props.title),
      props.children,
      props.footer,
    )
  },
}
for (const name of ICON_NAMES) {
  fakePrimitives[name] = function NativeIcon({ size }) {
    return h('span', { 'data-native-icon': name, 'data-icon-size': size })
  }
}
async function fakeFetch(url, init = {}) {
  const target = String(url).slice(String(url).lastIndexOf('/') + 1)
  fetchCalls.push({ target, payload: JSON.parse(String(init.body ?? '{}')) })
  let value
  if (target === 'externalEditorInfo') {
    value = {
      platform: 'win32',
      configPath: '',
      config: { path: '', valid: true, error: null, resolved: null },
      manual: { path: '', valid: true, error: null, resolved: null },
      detected: [],
    }
  } else if (target === 'prepareDelete') {
    value = { kind: 'file', nonEmpty: false, entryCount: 0, trashSupported: true }
  } else {
    throw new Error(`unexpected request ${target}`)
  }
  return { ok: true, status: 200, async json() { return { ok: true, value } } }
}

let captured = null
const storage = new Map()
const fakeWindow = {
  __ModuleLoader__: {
    load(spec) {
      captured = spec
    },
  },
  localStorage: {
    getItem(key) {
      return storage.has(key) ? storage.get(key) : null
    },
    setItem(key, value) {
      storage.set(key, String(value))
    },
  },
  addEventListener() {},
  removeEventListener() {},
  innerWidth: 1440,
  innerHeight: 900,
}
const fakeDocument = {
  activeElement: null,
  body: null,
  querySelector() { return null },
}

const run = new Function(
  'window',
  'document',
  'fetch',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  `${source}\n//# sourceURL=client-native-primitives.js`,
)
run(fakeWindow, fakeDocument, fakeFetch, setTimeout, clearTimeout, setInterval, clearInterval)
assert.equal(captured?.id, 'dsh-codekit')

function fakeRequire(id) {
  if (id === 'react') return fakeReact
  if (id === '@deepseek-ai/dsh-client-ui-primitives/client') return fakePrimitives
  return {}
}
fakeRequire.async = async () => { throw new Error('本测试不应加载异步分片') }
const plugin = captured.factory(fakeRequire)
assert.deepEqual(plugin.inject, ['slots', 'locale'])

let zhDictionary = {}
const registrations = []
let activeDictionary = zhDictionary
const fakeCtx = {
  effect(callback) {
    callback()
    return () => {}
  },
  locale: {
    register(namespace, dictionaries) {
      assert.equal(namespace, 'codekit')
      zhDictionary = dictionaries.zh
      activeDictionary = zhDictionary
      return () => {}
    },
    bind() {
      return (key, params) => {
        const template = activeDictionary[key] ?? key
        if (params === undefined) return template
        return template.replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''))
      }
    },
    subscribe() {
      return () => {}
    },
  },
  slots: {
    inject(_name, callback) {
      callback()
      return () => {}
    },
    register(options, Component) {
      registrations.push({ options, Component })
      return () => {}
    },
  },
}
plugin.apply(fakeCtx)

const sidebarEntry = registrations.find(item => item.options.name === 'sidebar.panellist')
const mainEntry = registrations.find(item => item.options.name === 'main')
assert.equal(sidebarEntry.options.id, 'codekit')
assert.equal(mainEntry.options.key, 'codekit')
const face = mainEntry.options.inject()
const controller = face.codekit

/**
 * 展开函数组件与类组件，返回宿主元素节点。
 * @param {unknown} value 元素或数组。
 * @param {object[]} output 收集结果。
 * @returns {object[]} 宿主元素节点。
 */
function renderToHost(value, output = []) {
  if (value === null || value === undefined || typeof value === 'boolean'
    || typeof value === 'string' || typeof value === 'number') return output
  if (Array.isArray(value)) {
    for (const item of value) renderToHost(item, output)
    return output
  }
  if (typeof value !== 'object') return output
  const { type, props, children } = value
  if (typeof type === 'function') {
    const componentProps = { ...props, children }
    if (type.prototype !== undefined && type.prototype.isReactComponent !== undefined) {
      const instance = new type(componentProps)
      instance.props = componentProps
      if (instance.state === undefined) instance.state = {}
      renderToHost(instance.render(), output)
    } else {
      renderToHost(type(componentProps), output)
    }
    return output
  }
  output.push(value)
  for (const child of children ?? []) renderToHost(child, output)
  return output
}

function hasClass(element, name) {
  return String(element.props?.className ?? '').split(/\s+/u).includes(name)
}

function textOf(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return ''
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(textOf).join('')
  if (typeof value === 'object') return (value.children ?? []).map(textOf).join('')
  return ''
}

function renderPanel() {
  return renderToHost(h(mainEntry.Component, { ...face }))
}

// ------------------------------------------------------------ 原生 Menu
controller.openTreeContextMenu({
  workspaceId: 'ws-a',
  path: 'notes.txt',
  name: 'notes.txt',
  kind: 'file',
}, { x: 320, y: 240 })
const menuElements = renderPanel()
assert.equal(menuCalls.length, 1, '应调用原生 Menu')
const menu = menuCalls[0]
assert.equal(menu.open, true)
assert.equal(menu.anchor, null)
assert.equal(menu.portal, true)
assert.equal(menu.contextual, true)
assert.equal(menu.autoFocus, true)
assert.deepEqual(menu.anchorPoint, { x: 320, y: 240 })
assert.equal(typeof menu.onSelect, 'function')
assert.equal(typeof menu.onClose, 'function')
const fileItems = menu.items.filter(item => item.type !== 'separator')
assert.deepEqual(
  fileItems.map(item => item.label),
  ['打开', '复制路径', '复制相对路径', '重命名', '删除', '在文件资源管理器中显示', '使用外部编辑器打开'],
)
assert.deepEqual(fileItems.find(item => item.id === 'rename').shortcut, { keys: ['F2'], aria: 'F2' })
assert.deepEqual(fileItems.find(item => item.id === 'delete').shortcut, { keys: ['Delete'], aria: 'Delete' })
assert.equal(fileItems.find(item => item.id === 'delete').danger, true)
assert.ok(fileItems.every(item => typeof item.icon?.type === 'function'), '菜单图标应来自原生 primitives')
assert.ok(menuElements.some(element => element.props?.['data-native-menu'] !== undefined),
  '原生 Menu 应实际渲染')
assert.equal(
  menuElements.some(element => hasClass(element, 'dck-context-surface')),
  false,
  '原生 Menu 渲染时不应挂载兜底菜单',
)
assert.ok(menuElements.some(element => element.props?.['data-native-icon'] === 'IconSettingsOutlineRegular'),
  '标题栏齿轮应复用原生设置图标')

controller.closeTreeContextMenu()

// ------------------------------------------------------------ 原生 Modal：设置弹层
controller.openEditorSettings()
const settingsElements = renderPanel()
assert.equal(modalCalls.length, 1, '设置弹层应使用原生 Modal')
const settingsModal = modalCalls[0]
assert.equal(settingsModal.open, true)
assert.equal(settingsModal.title, 'CodeKit 设置')
assert.equal(settingsModal.closeLabel, '取消')
assert.ok(settingsModal.children !== undefined, 'Modal 应收到正文')
assert.ok(settingsModal.footer !== undefined, 'Modal 应收到 footer')
assert.ok(settingsElements.some(element => element.type === 'input'
  && hasClass(element, 'dck-settings-input')), '原生 Modal 正文应包含外部编辑器输入框')
assert.ok(settingsElements.some(element => element.type === 'button' && textOf(element) === '保存'),
  '原生 Modal footer 应包含保存按钮')
assert.equal(settingsElements.some(element => hasClass(element, 'dck-mask')), false,
  '原生 Modal 渲染时不应挂载兜底对话框')
controller.closeEditorSettings()

// ------------------------------------------------------------ 原生 Modal：删除确认框
await controller.requestDeleteEntry({
  workspaceId: 'ws-a',
  path: 'notes.txt',
  name: 'notes.txt',
  kind: 'file',
})
assert.equal(controller.getState().pendingDelete.kind, 'file')
const deleteElements = renderPanel()
assert.equal(modalCalls.length, 2, '删除确认应使用原生 Modal')
const deleteModal = modalCalls[1]
assert.equal(deleteModal.open, true)
assert.equal(deleteModal.title, '确认删除？')
assert.ok(deleteModal.children !== undefined, '删除确认正文应传入 Modal')
assert.ok(deleteElements.some(element => element.type === 'button' && textOf(element) === '移入回收站'))
assert.ok(deleteElements.some(element => element.type === 'button' && textOf(element) === '取消'))
assert.ok(fetchCalls.some(call => call.target === 'prepareDelete'))
controller.cancelDelete()
assert.equal(controller.getState().pendingDelete, null)
controller.dispose()

console.log('native-primitives: 全部断言通过')
