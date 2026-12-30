/**
 * 原生 primitives 与极轻启动壳契约测试：
 * - 启动壳 client.js 仅注册侧栏与占位，首次打开面板才异步加载 client.panel.js；
 * - 验证原生 FileTypeIcon、Menu、Modal 与设置/删除弹层透传正确。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const shellSource = fs.readFileSync(path.join(packageRoot, 'client.js'), 'utf8')
const panelSource = fs.readFileSync(path.join(packageRoot, 'client.panel.js'), 'utf8')

const h = (type, props, ...children) => ({ type, props: props ?? {}, children })
const menuCalls = []
const modalCalls = []
const fileTypeIconCalls = []
const fetchCalls = []
const asyncLoads = []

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
  useMemo(factory) { return factory() },
  useRef(value) { return { current: value } },
  useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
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
  FileTypeIcon(props) {
    fileTypeIconCalls.push(props)
    return h('span', { 'data-native-file-icon': props.path, 'data-icon-size': props.size })
  },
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
  assert.equal(init.headers?.['x-dsh-codekit'], '1', '请求必须携带 CSRF 校验头')
  assert.equal(init.headers?.['content-type'], 'application/json')
  const target = String(url).slice(String(url).lastIndexOf('/') + 1)
  fetchCalls.push({ target, payload: JSON.parse(String(init.body ?? '{}')) })
  let value
  if (target === 'externalEditorInfo') {
    value = {
      platform: 'win32',
      desktopService: true,
      detected: [{ id: 'vscode', label: 'Visual Studio Code', executable: 'C:\\VSCode\\Code.exe' }],
      config: { configured: false, valid: true, error: null, label: null },
    }
  } else if (target === 'prepareDelete') {
    value = { kind: 'file', nonEmpty: false, entryCount: 0, trashSupported: true }
  } else {
    throw new Error(`unexpected request ${target}`)
  }
  return { ok: true, status: 200, async json() { return { ok: true, value } } }
}

const loadedChunks = new Map()
const storage = new Map()
const fakeWindow = {
  __ModuleLoader__: {
    load(spec) {
      const key = spec.chunk === undefined ? spec.id : spec.chunk
      loadedChunks.set(key, spec)
    },
  },
  localStorage: {
    getItem(key) { return storage.has(key) ? storage.get(key) : null },
    setItem(key, value) { storage.set(key, String(value)) },
  },
  addEventListener() {},
  removeEventListener() {},
  innerWidth: 1440,
  innerHeight: 900,
}
const fakeDocument = { activeElement: null, body: null, querySelector() { return null } }

new Function('window', 'document', 'fetch', 'setTimeout', 'clearTimeout', shellSource)(
  fakeWindow, fakeDocument, fakeFetch, setTimeout, clearTimeout,
)
new Function('window', 'document', 'fetch', 'setTimeout', 'clearTimeout', panelSource)(
  fakeWindow, fakeDocument, fakeFetch, setTimeout, clearTimeout,
)

const shellSpec = loadedChunks.get('@lumiacgn/dsh-codekit')
assert.equal(shellSpec?.id, '@lumiacgn/dsh-codekit')
const panelSpec = loadedChunks.get('client.panel.js')
assert.equal(panelSpec?.id, '@lumiacgn/dsh-codekit')

function fakeRequire(id) {
  if (id === 'react') return fakeReact
  if (id === '@deepseek-ai/dsh-client-ui-primitives/client') return fakePrimitives
  return {}
}
fakeRequire.async = async specifier => {
  asyncLoads.push(specifier)
  if (specifier === './client.panel.js') return panelSpec.factory(() => { throw new Error('panel 不应直接 require 外部包') })
  throw new Error(`unexpected async load ${specifier}`)
}

const plugin = shellSpec.factory(fakeRequire)
assert.deepEqual(plugin.inject, ['slots', 'locale', 'sidebarRightTabs'])

const registrations = []
const tabDefinitions = []
const fakeCtx = {
  effect(callback) { callback(); return () => {} },
  locale: {
    register() { return () => {} },
    bind() { return key => key === 'panel' ? '代码工作台' : key },
    getLocale() { return { active: 'zh' } },
    subscribe() { return () => {} },
  },
  sidebarRightTabs: {
    register(definition) { tabDefinitions.push(definition); return () => {} },
  },
  slots: {
    inject(_name, callback) { callback(); return () => {} },
    register(options, Component) { registrations.push({ options, Component }); return () => {} },
  },
}
plugin.apply(fakeCtx)
assert.equal(asyncLoads.length, 0, '启动时不应提前加载 client.panel.js')
assert.equal(tabDefinitions.length, 1, '应注册右侧分屏标签页')
assert.equal(tabDefinitions[0].kind, 'codekit')
assert.equal(tabDefinitions[0].keepMounted, false)
assert.equal(registrations.some(item => item.options.name === 'main' || item.options.name === 'sidebar.panellist'), false)

const tabEntry = registrations.find(item => item.options.name === 'sidebar.right.pane.tab')
assert.ok(tabEntry, '应注册 sidebar.right.pane.tab 插槽')
const loader = tabEntry.options.inject().codekitLoader
const panelRuntime = await loader.ensure()
assert.deepEqual(asyncLoads, ['./client.panel.js'])
const controller = panelRuntime.controller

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
  return renderToHost(h(panelRuntime.CodekitPanel, { codekit: controller, codekitLocale: loader.locale }))
}

// 1. 原生 FileTypeIcon
renderToHost(h(panelRuntime.primitives.FileIcon, { name: 'app.ts', size: 16 }))
assert.equal(fileTypeIconCalls.length, 1)
assert.equal(fileTypeIconCalls[0].path, 'app.ts')
assert.equal(fileTypeIconCalls[0].size, 16)

// 2. 原生 Menu
controller.openTreeContextMenu({
  workspaceId: 'ws-a',
  path: 'notes.txt',
  name: 'notes.txt',
  kind: 'file',
}, { x: 320, y: 240 })
const menuElements = renderPanel()
assert.equal(menuCalls.length, 1)
const menu = menuCalls[0]
assert.equal(menu.portal, true)
assert.equal(menu.contextual, true)
assert.ok(menuElements.some(element => element.props?.['data-native-menu'] !== undefined))
assert.equal(menuElements.some(element => hasClass(element, 'dck-menu-surface')), false)
assert.ok(menuElements.some(element => element.props?.['data-native-icon'] === 'IconSettingsOutlineRegular'))
controller.closeTreeContextMenu()

// 3. 原生 Modal：外部工具设置（预设单选，无任意路径输入框）
controller.openEditorSettings()
await new Promise(resolve => setTimeout(resolve, 10))
const settingsElements = renderPanel()
assert.equal(modalCalls.length, 1)
assert.equal(modalCalls[0].title, '外部工具设置')
assert.equal(settingsElements.some(element => element.type === 'input'), false, '外部工具设置不得包含任意路径输入框')
assert.ok(settingsElements.some(element => element.props?.role === 'radio'))
assert.ok(settingsElements.some(element => textOf(element) === '关闭'))
controller.closeEditorSettings()

// 4. 原生 Modal：删除确认框
await controller.requestDeleteEntry({
  workspaceId: 'ws-a',
  path: 'notes.txt',
  name: 'notes.txt',
  kind: 'file',
})
const deleteElements = renderPanel()
assert.equal(modalCalls.length, 2)
assert.equal(modalCalls[1].title, '确认删除？')
assert.ok(deleteElements.some(element => element.type === 'button' && textOf(element) === '移入回收站'))
assert.ok(fetchCalls.some(call => call.target === 'prepareDelete'))
controller.cancelDelete()
controller.dispose()

console.log('native-primitives: 全部断言通过')
