/**
 * 浏览器半零依赖测试：加载真实 client.js，驱动控制器，并用假 React 渲染静态快照。
 * 不访问真实 DSH 页面；实机交互由安装后的 UI 验证负责。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  compileSearchPattern,
  countMatchesInText,
  findMatchesInLine,
  parseSearchFilters,
  pathMatchesFilters,
  replaceAllInText,
  replaceMatchesInText,
  replaceSingleInText,
  workspaceMatchesFilters,
} from '../src/host/search-core.js'
import { STYLES } from '../src/client/styles.js'
import { detectDarkMode } from '../src/client/utils.js'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = fs.readFileSync(path.join(packageRoot, 'client.js'), 'utf8')
const panelSource = fs.readFileSync(path.join(packageRoot, 'client.panel.js'), 'utf8')
const devtoolsChunkRequests = []
let insertedQuotes = []
let setDraftCalls = 0
let allowInsertQuote = true
const devtoolsChunkRegistration = (() => {
  let registration = null
  new Function('window', fs.readFileSync(path.join(packageRoot, 'client.devtools.js'), 'utf8'))({
    __ModuleLoader__: { load(value) { registration = value } },
  })
  return registration
})()
const builtDevtoolsRuntime = devtoolsChunkRegistration.factory(() => {
  throw new Error('client.devtools.js 不应加载外部模块')
})

const searchChunkRegistration = (() => {
  let registration = null
  new Function('window', fs.readFileSync(path.join(packageRoot, 'client.search.js'), 'utf8'))({
    __ModuleLoader__: { load(value) { registration = value } },
  })
  return registration
})()
const builtSearchRuntime = searchChunkRegistration.factory(() => {
  throw new Error('client.search.js 不应加载外部模块')
})

const fileKey = (workspaceId, relativePath) => JSON.stringify([workspaceId, relativePath])

const workspaces = [
  { id: 'ws-a', title: 'Alpha', path: 'D:/work/alpha' },
  { id: 'ws-b', title: 'Beta', path: 'D:/work/beta' },
  { id: 'ws-c', title: 'Gamma', path: 'D:/work/gamma' },
  { id: 'ws-d', title: 'Delta', path: 'D:/work/delta' },
  { id: 'ws-e', title: 'Epsilon', path: 'D:/work/epsilon' },
  { id: 'ws-f', title: 'Zeta', path: 'D:/work/zeta' },
]

const directories = new Map([
  [fileKey('ws-a', ''), [
    { name: 'node_modules', path: 'node_modules', kind: 'directory', ignored: true },
    { name: 'src', path: 'src', kind: 'directory', ignored: false },
    { name: 'README.md', path: 'README.md', kind: 'file', ignored: false },
    { name: 'package.json', path: 'package.json', kind: 'file', ignored: false },
    { name: 'main.php', path: 'main.php', kind: 'file', ignored: false },
  ]],
  [fileKey('ws-a', 'src'), [
    { name: 'deep', path: 'src/deep', kind: 'directory', ignored: false },
    { name: 'index.js', path: 'src/index.js', kind: 'file', ignored: false },
    { name: 'bad.txt', path: 'src/bad.txt', kind: 'file', ignored: false },
    { name: 'huge.txt', path: 'src/huge.txt', kind: 'file', ignored: false },
    { name: 'photo.png', path: 'src/photo.png', kind: 'file', ignored: false },
  ]],
  [fileKey('ws-a', 'src/deep'), [
    { name: 'nested.ts', path: 'src/deep/nested.ts', kind: 'file', ignored: false },
  ]],
  [fileKey('ws-a', 'node_modules'), [
    { name: 'pkg', path: 'node_modules/pkg', kind: 'directory', ignored: false },
  ]],
  [fileKey('ws-a', 'node_modules/pkg'), [
    { name: 'index.js', path: 'node_modules/pkg/index.js', kind: 'file', ignored: false },
  ]],
  [fileKey('ws-b', ''), [
    { name: 'vue', path: 'vue', kind: 'directory', ignored: false },
    { name: 'app.vue', path: 'app.vue', kind: 'file', ignored: false },
  ]],
  [fileKey('ws-b', 'vue'), []],
])
for (const workspace of workspaces.slice(2)) directories.set(fileKey(workspace.id, ''), [])

const files = new Map([
  [fileKey('ws-a', 'src/index.js'), { kind: 'text', text: 'export const answer = 42\n', size: 25 }],
  [fileKey('ws-a', 'README.md'), { kind: 'text', text: '# Alpha\n', size: 8 }],
  [fileKey('ws-a', 'package.json'), { kind: 'text', text: '{"name":"alpha"}\n', size: 18 }],
  [fileKey('ws-a', 'main.php'), { kind: 'text', text: '<?php echo 1;\n', size: 14 }],
  [fileKey('ws-a', 'src/deep/nested.ts'), { kind: 'text', text: 'export type Id = string\n', size: 23 }],
  [fileKey('ws-a', 'src/bad.txt'), { kind: 'text', text: 'recovered\n', size: 10 }],
  [fileKey('ws-a', 'node_modules/pkg/index.js'), { kind: 'text', text: 'module.exports = 1\n', size: 19 }],
  [fileKey('ws-a', 'src/huge.txt'), { kind: 'too-large', size: 3_000_000, limit: 2_097_152 }],
  [fileKey('ws-a', 'src/photo.png'), { kind: 'binary', size: 2048, reason: 'binary' }],
  [fileKey('ws-b', 'app.vue'), { kind: 'text', text: '<template><div /></template>\n', size: 31 }],
  [fileKey('ws-a', 'src/over1mb.txt'), { kind: 'text', text: 'x'.repeat(1024 * 1024 + 1), size: 1024 * 1024 + 1 }],
  [fileKey('ws-a', 'src/search-disk.txt'), { kind: 'text', text: 'needle one\nNEEDLE two\n', size: 25 }],
  [fileKey('ws-a', 'src/search-disk2.txt'), { kind: 'text', text: 'alpha needle alpha\n', size: 20 }],
  [fileKey('ws-a', 'src/search-shift.txt'), { kind: 'text', text: 'alpha alpha\n', size: 12 }],
  [fileKey('ws-a', 'src/search-overflow.txt'), { kind: 'text', text: 'a\n', size: 2 }],
])

const calls = []
const mtimes = new Map()
let nextMtime = 1_750_000_000_000
for (const [key, entry] of files) {
  if (entry.kind === 'text') {
    mtimes.set(key, nextMtime)
    nextMtime += 1000
  }
}
const savedTexts = new Map()
let rootListDelayMs = 8
let rootListInflight = 0
let rootListPeak = 0
let badFileFails = true
let saveFails = false
let saveFailureCode = 'write-failed'
let saveHold = null
let languageErrorPath = null
const editorChunkRequests = []
let pathIndexPendingPolls = 0
let pathIndexCachedFiles = []
let pathIndexRequests = 0
let pathIndexRefreshRequests = 0
let pathIndexFailure = null
let searchDelayMs = 0
let replaceSearchFails = false
const replaceSearchFailPaths = new Set()
let forceSearchTruncated = false
let forceSearchWarnings = []
let fakeTrashSupported = true
let fakeDetectedEditors = []
let fakeExternalEditorError = null
let failNextListDirectory = false
let fakeBlameMode = 'committed'
let fakeHistoryNotRepo = false
const fakeTerminalSessions = new Map()
let fakeTerminalSeq = 0
const fakeTerminalWrites = []
const fakeTerminalCloses = []
const fakeTerminalInstances = []
const fakeTerminalRuntime = {
  XTERM_CSS: '.xterm{}',
  createTerminalInstance(_host, opts) {
    const inst = {
      writes: [],
      cleared: 0,
      disposed: false,
      dark: opts?.dark === true,
      opts,
      write(data) { inst.writes.push(data) },
      clear() { inst.cleared += 1 },
      fit() {},
      focus() {},
      setDarkMode(next) { inst.dark = Boolean(next) },
      dispose() { inst.disposed = true },
    }
    fakeTerminalInstances.push(inst)
    return inst
  },
}
const fakeIndexEntry = (relativePath, workspaceId = 'ws-a') => {
  const fileName = relativePath.split('/').pop()
  return { workspaceId, relativePath, fileName, lowerFileName: fileName.toLowerCase() }
}
let pathIndexData = {
  revision: 5,
  generatedAt: 1_750_000_000_000,
  files: [
    fakeIndexEntry('common/config/main-local.php'),
    fakeIndexEntry('src/getUserFile.ts'),
    fakeIndexEntry('src/index.js'),
    fakeIndexEntry('src/deep/nested.ts'),
    fakeIndexEntry('README.md'),
  ],
  stats: { total: 5, maxFilesPerWorkspace: 50_000, truncatedWorkspaces: [], workspaceErrors: [] },
}

function makeFakeEditorRuntime() {
  const workspaces = []
  return {
    workspaces,
    createEditorWorkspace(options) {
      const tabs = new Map()
      const openCalls = []
      let mounted = null
      let locale = typeof options.getLocale === 'function' ? options.getLocale() : 'en'
      const workspace = {
        openCalls,
        simulateEvict(id, cursor = { line: 1, column: 1 }) {
          tabs.delete(id)
          options.onTabEvicted?.(id, cursor)
        },
        async openTab({ id, path: filePath, doc, large, readOnly = false }) {
          openCalls.push({ id, path: filePath, doc, large, readOnly: Boolean(readOnly) })
          if (tabs.has(id)) return tabs.get(id).info
          let languageError = null
          if (languageErrorPath !== null && languageErrorPath === filePath) {
            languageError = '语言分片加载失败（测试）'
            languageErrorPath = null
          }
          const info = { languageLabel: languageError === null ? 'Plain text' : 'Plain text', languageError, large: Boolean(large), readOnly: Boolean(readOnly) }
          tabs.set(id, { doc, savedDoc: doc, dirty: false, readOnly: Boolean(readOnly), info, mounted: false, path: filePath })
          return info
        },
        mount(id) {
          const tab = tabs.get(id)
          if (tab === undefined) throw new Error('missing fake tab')
          if (mounted !== null) {
            const previous = tabs.get(mounted)
            if (previous !== undefined) previous.mounted = false
          }
          mounted = id
          tab.mounted = true
        },
        unmount(id) {
          const tab = tabs.get(id)
          if (tab !== undefined) tab.mounted = false
          if (mounted === id) mounted = null
        },
        closeTab(id) {
          tabs.delete(id)
          if (mounted === id) mounted = null
        },
        getSnapshot(id) {
          const tab = tabs.get(id)
          return tab === undefined ? null : tab.doc
        },
        getText(id) {
          const tab = tabs.get(id)
          return tab === undefined ? null : tab.doc
        },
        markSaved(id, snapshot) {
          const tab = tabs.get(id)
          if (tab === undefined) return
          tab.savedDoc = snapshot ?? tab.doc
          const nextDirty = tab.doc !== tab.savedDoc
          if (nextDirty !== tab.dirty) {
            tab.dirty = nextDirty
            options.onDirtyChange?.(id, nextDirty)
          }
        },
        getStats() {
          return { openTabs: tabs.size, mountedViews: mounted === null ? 0 : 1 }
        },
        setLocale(next) {
          locale = next
          workspace.locale = next
        },
        dispose() {
          tabs.clear()
          mounted = null
        },
        type(id, doc) {
          const tab = tabs.get(id)
          if (tab === undefined) throw new Error('missing fake tab')
          tab.doc = doc
          const nextDirty = tab.doc !== tab.savedDoc
          if (nextDirty !== tab.dirty) {
            tab.dirty = nextDirty
            options.onDirtyChange?.(id, nextDirty)
          }
        },
        isMounted(id) {
          return tabs.get(id)?.mounted === true
        },
        revealCalls: [],
        focusCalls: [],
        highlightCalls: [],
        renameCalls: [],
        blameCalls: [],
        blameCleared: 0,
        selectedText: '',
        emitCursorLine(payload) {
          options.onCursorLineChange?.(payload)
        },
        triggerBlameHover(payload) {
          options.onBlameHover?.(payload)
        },
        triggerBlameLeave() {
          options.onBlameHoverLeave?.()
        },
        setBlameDecoration(id, payload) {
          if (!tabs.has(id)) return false
          workspace.blameCalls.push({ id, payload })
          return true
        },
        clearAllBlameDecorations() {
          workspace.blameCleared += 1
        },
        revealLine(id, line) {
          if (!tabs.has(id)) return false
          workspace.revealCalls.push({ id, line })
          return true
        },
        focus(id) {
          if (!tabs.has(id) || mounted !== id) return false
          workspace.focusCalls.push(id)
          return true
        },
        highlightMatch(id, line, start, end) {
          if (!tabs.has(id)) return false
          workspace.highlightCalls.push({ id, line, start, end })
          return true
        },
        getRawText(id) {
          return tabs.get(id)?.doc ?? null
        },
        getSelectedText() {
          return workspace.selectedText ?? ''
        },
        async renameTab(oldId, newId, nextPath) {
          const tab = tabs.get(oldId)
          if (tab === undefined) return null
          if (oldId !== newId && tabs.has(newId)) return null
          if (oldId !== newId) {
            tabs.delete(oldId)
            tabs.set(newId, tab)
            if (mounted === oldId) mounted = newId
          }
          tab.path = nextPath
          workspace.renameCalls.push({ oldId, newId, path: nextPath })
          return {
            languageLabel: tab.info?.languageLabel ?? 'Plain text',
            languageError: tab.info?.languageError ?? null,
            large: tab.info?.large === true,
          }
        },
        setText(id, text) {
          const tab = tabs.get(id)
          if (tab === undefined || typeof text !== 'string') return false
          tab.doc = text
          const nextDirty = tab.doc !== tab.savedDoc
          if (nextDirty !== tab.dirty) {
            tab.dirty = nextDirty
            options.onDirtyChange?.(id, nextDirty)
          }
          return true
        },
      }
      workspace.locale = locale
      workspaces.push(workspace)
      return workspace
    },
  }
}

function response(value, status = 200) {
  return {
    ok: status < 400,
    status,
    async json() {
      return { ok: true, value }
    },
  }
}

function failure(message, code = 'test-error', status = 400) {
  return {
    ok: false,
    status,
    async json() {
      return { ok: false, error: { code, message } }
    },
  }
}

function abortFailure() {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}

function streamResponse(events, signal) {
  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        let index = 0
        return {
          async read() {
            if (signal?.aborted) throw abortFailure()
            if (searchDelayMs > 0) {
              await new Promise((resolve, reject) => {
                const timer = setTimeout(resolve, searchDelayMs)
                signal?.addEventListener('abort', () => {
                  clearTimeout(timer)
                  reject(abortFailure())
                }, { once: true })
              })
            }
            if (signal?.aborted) throw abortFailure()
            if (index >= events.length) return { done: true, value: undefined }
            const value = new TextEncoder().encode(`${JSON.stringify(events[index])}\n`)
            index += 1
            return { done: false, value }
          },
        }
      },
    },
  }
}

function buildFakeSearch(payload) {
  if (payload.maxResults === 0) {
    return [{ type: 'done', totalMatches: 0, files: 0, truncated: false, cancelled: false, errors: [], tool: 'node', tookMs: 1 }]
  }
  const compiled = compileSearchPattern({
    query: payload.query,
    caseSensitive: payload.caseSensitive === true,
    wholeWord: payload.wholeWord === true,
    regex: payload.regex === true,
  })
  const filters = parseSearchFilters(payload.include, payload.exclude)
  const scopeWorkspaceId = typeof payload.scopeWorkspaceId === 'string' && payload.scopeWorkspaceId.length > 0
    ? payload.scopeWorkspaceId
    : null
  const rawScopePath = typeof payload.scopePathPrefix === 'string' ? payload.scopePathPrefix.replace(/\\/gu, '/') : ''
  const scopePathPrefix = rawScopePath.length === 0 || rawScopePath.endsWith('/') ? rawScopePath : `${rawScopePath}/`
  const skip = new Set((payload.skipFiles ?? []).map(item => JSON.stringify([item.workspaceId, item.relativePath])))
  const events = []
  const files = new Set()
  let truncated = false
  outer:
  for (const [key, entry] of filesMapForSearch()) {
    if (entry.kind !== 'text') continue
    if (skip.has(key)) continue
    const [workspaceId, relativePath] = JSON.parse(key)
    const workspace = workspaces.find(item => item.id === workspaceId)
    if (!workspaceMatchesFilters(workspaceId, workspace?.title ?? workspaceId, filters)) continue
    if (!pathMatchesFilters(relativePath, filters)) continue
    if (scopeWorkspaceId !== null && workspaceId !== scopeWorkspaceId) continue
    if (scopePathPrefix !== '' && !relativePath.startsWith(scopePathPrefix)) continue
    if (payload.useIgnore !== false && (relativePath.includes('node_modules/') || relativePath.includes('.git/'))) continue
    const text = savedTexts.has(key) ? savedTexts.get(key) : entry.text
    const lines = text.split(/\r\n|\n|\r/u)
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex]
      for (const match of findMatchesInLine(line, compiled)) {
        if (match.end <= match.start) continue
        if (events.length >= payload.maxResults) {
          truncated = true
          break outer
        }
        files.add(key)
        events.push({
          type: 'match',
          workspaceId,
          relativePath,
          lineNumber: lineIndex + 1,
          column: match.start + 1,
          start: match.start,
          end: match.end,
          lineText: line,
          matchText: match.text,
        })
      }
    }
  }
  if (forceSearchTruncated && events.length > 1) {
    truncated = true
    events.splice(1)
    files.clear()
    for (const event of events) files.add(JSON.stringify([event.workspaceId, event.relativePath]))
  }
  return [...events, {
    type: 'done',
    totalMatches: events.length,
    files: files.size,
    truncated,
    cancelled: false,
    errors: forceSearchWarnings,
    tool: 'node',
    tookMs: 1,
  }]
}

function filesMapForSearch() {
  return files
}

function fakeDirectoryKey(workspaceId, relativePath) {
  return fileKey(workspaceId, relativePath)
}

function fakeSortDirectory(key) {
  const list = directories.get(key)
  if (list === undefined) return
  list.sort((left, right) => {
    const folderOrder = (left.kind === 'file' ? 1 : 0) - (right.kind === 'file' ? 1 : 0)
    if (folderOrder !== 0) return folderOrder
    return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })
  })
}

function fakeAddChild(workspaceId, parentPath, entry) {
  const key = fakeDirectoryKey(workspaceId, parentPath)
  if (!directories.has(key)) directories.set(key, [])
  const list = directories.get(key)
  if (!list.some(item => item.path === entry.path)) list.push(entry)
  fakeSortDirectory(key)
}

function fakeRemoveChild(workspaceId, parentPath, targetPath) {
  const key = fakeDirectoryKey(workspaceId, parentPath)
  const list = directories.get(key)
  if (list === undefined) return
  const index = list.findIndex(item => item.path === targetPath)
  if (index >= 0) list.splice(index, 1)
}

function fakeRenameEntry(workspaceId, oldPath, newName) {
  const slash = oldPath.lastIndexOf('/')
  const parentPath = slash < 0 ? '' : oldPath.slice(0, slash)
  const newPath = parentPath === '' ? newName : `${parentPath}/${newName}`
  const oldKey = fileKey(workspaceId, oldPath)
  const newKey = fileKey(workspaceId, newPath)
  const isFolder = oldPath !== '' && directories.has(oldKey)
  if (directories.has(newKey) || files.has(newKey)) return null
  if (isFolder) {
    const movedDirectories = []
    for (const [key, list] of [...directories]) {
      const [ws, relative] = JSON.parse(key)
      if (ws !== workspaceId) continue
      if (relative !== oldPath && !relative.startsWith(`${oldPath}/`)) continue
      directories.delete(key)
      movedDirectories.push([`${newPath}${relative.slice(oldPath.length)}`, list])
    }
    for (const [nextPath, list] of movedDirectories) {
      for (const entry of list) {
        if (entry.path === oldPath || entry.path.startsWith(`${oldPath}/`)) {
          const targetPath = `${newPath}${entry.path.slice(oldPath.length)}`
          entry.path = targetPath
          entry.name = targetPath.slice(targetPath.lastIndexOf('/') + 1)
        }
      }
      directories.set(fileKey(workspaceId, nextPath), list)
    }
    for (const [key, entry] of [...files]) {
      const [ws, relative] = JSON.parse(key)
      if (ws !== workspaceId) continue
      if (relative !== oldPath && !relative.startsWith(`${oldPath}/`)) continue
      const nextRelative = `${newPath}${relative.slice(oldPath.length)}`
      const nextKey = fileKey(workspaceId, nextRelative)
      files.delete(key)
      files.set(nextKey, entry)
      if (savedTexts.has(key)) {
        savedTexts.set(nextKey, savedTexts.get(key))
        savedTexts.delete(key)
      }
      if (mtimes.has(key)) {
        mtimes.set(nextKey, mtimes.get(key))
        mtimes.delete(key)
      }
    }
    fakeRemoveChild(workspaceId, parentPath, oldPath)
    fakeAddChild(workspaceId, parentPath, {
      name: newName,
      path: newPath,
      kind: 'directory',
      ignored: false,
    })
  } else {
    if (!files.has(oldKey)) return null
    files.set(newKey, files.get(oldKey))
    files.delete(oldKey)
    if (savedTexts.has(oldKey)) {
      savedTexts.set(newKey, savedTexts.get(oldKey))
      savedTexts.delete(oldKey)
    }
    if (mtimes.has(oldKey)) {
      mtimes.set(newKey, mtimes.get(oldKey))
      mtimes.delete(oldKey)
    }
    fakeRemoveChild(workspaceId, parentPath, oldPath)
    fakeAddChild(workspaceId, parentPath, { name: newName, path: newPath, kind: 'file', ignored: false })
  }
  return { workspaceId, oldPath, newPath, kind: isFolder ? 'folder' : 'file', name: newName }
}

function fakeDeletePath(workspaceId, relativePath) {
  const slash = relativePath.lastIndexOf('/')
  const parentPath = slash < 0 ? '' : relativePath.slice(0, slash)
  const exactKey = fileKey(workspaceId, relativePath)
  const isFolder = relativePath !== '' && directories.has(exactKey)
  if (isFolder) {
    for (const key of [...directories.keys()]) {
      const [ws, relative] = JSON.parse(key)
      if (ws === workspaceId && (relative === relativePath || relative.startsWith(`${relativePath}/`))) directories.delete(key)
    }
    for (const key of [...files.keys()]) {
      const [ws, relative] = JSON.parse(key)
      if (ws === workspaceId && (relative === relativePath || relative.startsWith(`${relativePath}/`))) {
        files.delete(key)
        savedTexts.delete(key)
        mtimes.delete(key)
      }
    }
    fakeRemoveChild(workspaceId, parentPath, relativePath)
    return { kind: 'folder', nonEmpty: false, entryCount: 0 }
  }
  const list = directories.get(fakeDirectoryKey(workspaceId, parentPath)) ?? []
  const entry = list.find(item => item.path === relativePath)
  if (!files.has(exactKey) && entry === undefined) return null
  files.delete(exactKey)
  savedTexts.delete(exactKey)
  mtimes.delete(exactKey)
  fakeRemoveChild(workspaceId, parentPath, relativePath)
  return { kind: 'file', nonEmpty: false, entryCount: 0 }
}

let activeSessionWorkspaceId = 'ws-a'
let evictPathIndexCalls = 0
let lastActiveChatId = 'chat-1'
let lastAddedReferences = []
let focusInputCalls = 0
let submitInputCalls = 0
let canInsertRefs = true
const sessionWorkspaceMap = new Map([
  ['chat-1', 'D:/work/alpha'],
  ['chat-2', 'D:/work/alpha'],
  ['chat-b', 'D:/work/beta'],
  ['chat-c', 'D:/work/gamma'],
  ['chat-none', null],
])
const uiSessionSubs = new Set()
let currentUiSessionKey = 'chat-1'
function setUiSession(key) {
  currentUiSessionKey = key
  lastActiveChatId = key
  for (const fn of [...uiSessionSubs]) fn()
}

async function fakeFetch(url, init = {}) {
  assert.equal(init.headers?.['x-dsh-codekit'], '1', '请求必须携带 CSRF 校验头')
  assert.equal(init.headers?.['content-type'], 'application/json', '请求必须声明 JSON Content-Type')
  if (init.signal?.aborted) {
    const error = new Error('aborted')
    error.name = 'AbortError'
    throw error
  }
  const action = String(url).split('/').pop()
  const payload = init.body ? JSON.parse(init.body) : {}
  calls.push({ action, payload })
  if (action === 'bootstrap') {
    const sid = payload.sessionId
    const mappedPath = sid && sessionWorkspaceMap.has(sid) ? sessionWorkspaceMap.get(sid) : undefined
    const ws = mappedPath === null
      ? null
      : (mappedPath !== undefined
        ? workspaces.find(item => item.path === mappedPath) ?? null
        : (workspaces.find(item => item.id === (payload.workspaceId ?? activeSessionWorkspaceId)) ?? workspaces[0]))
    if (ws !== null) activeSessionWorkspaceId = ws.id
    return response({
      bound: ws !== null,
      workspace: ws,
      maxFileBytes: 2 * 1024 * 1024,
      largeFileBytes: 1024 * 1024,
      ignoredDirectories: ['node_modules', '.git'],
    })
  }
  if (action === 'evictPathIndex') {
    evictPathIndexCalls += 1
    return response({ ok: true })
  }
  if (action === 'listDirectory') {
    if (failNextListDirectory) {
      failNextListDirectory = false
      return failure('目录刷新失败：测试模拟', 'list-failed', 500)
    }
    if (payload.path === '' && rootListDelayMs > 0) {
      rootListInflight += 1
      rootListPeak = Math.max(rootListPeak, rootListInflight)
      await new Promise(resolve => setTimeout(resolve, rootListDelayMs))
      rootListInflight -= 1
    }
    const key = fileKey(payload.workspaceId, payload.path)
    if (!directories.has(key)) return failure('目录不存在', 'path-not-found')
    return response({ path: payload.path, entries: directories.get(key) })
  }
  if (action === 'readFile') {
    const key = fileKey(payload.workspaceId, payload.path)
    if (key === fileKey('ws-a', 'src/bad.txt') && badFileFails) {
      return failure('读取失败：测试夹具', 'read-failed')
    }
    if (!files.has(key)) return failure('文件不存在', 'path-not-found')
    const entry = files.get(key)
    if (entry.kind !== 'text') return response(entry)
    const text = savedTexts.has(key) ? savedTexts.get(key) : entry.text
    return response({ ...entry, text, size: Buffer.byteLength(text, 'utf8'), mtimeMs: mtimes.get(key) })
  }
  if (action === 'saveFile') {
    if (saveFails) return failure('保存失败：测试模拟', saveFailureCode, 500)
    if (saveHold !== null) {
      const hold = saveHold
      saveHold = null
      await hold.promise
    }
    const key = fileKey(payload.workspaceId, payload.path)
    const entry = files.get(key)
    if (entry === undefined || entry.kind !== 'text') return failure('文件不存在', 'path-not-found', 404)
    if (Math.abs(mtimes.get(key) - payload.expectedMtimeMs) > 0.001) return failure('文件已变更', 'file-changed', 409)
    savedTexts.set(key, payload.text)
    const next = mtimes.get(key) + 1000
    mtimes.set(key, next)
    return response({ size: Buffer.byteLength(payload.text, 'utf8'), mtimeMs: next })
  }
  if (action === 'pathIndex') {
    pathIndexRequests += 1
    if (pathIndexFailure !== null) return failure(pathIndexFailure, 'index-failed', 500)
    const building = pathIndexPendingPolls > 0
    if (building) pathIndexPendingPolls -= 1
    const revision = building ? Math.max(0, (pathIndexData.revision ?? 1) - 1) : pathIndexData.revision
    const unchanged = !building
      && Number.isSafeInteger(payload.sinceRevision)
      && payload.sinceRevision === revision
    const omitFiles = payload.includeFiles === false || unchanged
    return response({
      ...pathIndexData,
      revision,
      building,
      unchanged,
      filesOmitted: omitFiles,
      files: omitFiles ? undefined : (building ? pathIndexCachedFiles : pathIndexData.files),
    })
  }
  if (action === 'refreshPathIndex') {
    pathIndexRefreshRequests += 1
    if (pathIndexFailure !== null) return failure(pathIndexFailure, 'index-failed', 500)
    return response({ ...pathIndexData, building: false })
  }
  if (action === 'searchText') {
    return streamResponse(buildFakeSearch(payload), init.signal)
  }
  if (action === 'replaceSearch') {
    if (replaceSearchFails) return failure('替换写入失败：测试模拟', 'replace-failed', 500)
    const compiled = compileSearchPattern({
      query: payload.query,
      caseSensitive: payload.caseSensitive === true,
      wholeWord: payload.wholeWord === true,
      regex: payload.regex === true,
    })
    const results = []
    const targets = payload.mode === 'single'
      ? [{ mode: 'single', workspaceId: payload.workspaceId, relativePath: payload.relativePath }]
      : payload.mode === 'matches'
        ? (payload.files ?? []).map(file => ({
          mode: 'matches',
          workspaceId: file.workspaceId,
          relativePath: file.relativePath,
          matches: Array.isArray(file.matches)
            ? file.matches.map(item => ({
              lineNumber: item?.lineNumber,
              start: item?.start,
              end: item?.end,
              expectedText: typeof item?.matchText === 'string' ? item.matchText : undefined,
            }))
            : [],
        }))
        : (payload.files ?? []).map(file => ({
          mode: 'files',
          workspaceId: file.workspaceId,
          relativePath: file.relativePath,
          expectedMatches: file.expectedMatches,
          matches: Array.isArray(file.matches)
            ? file.matches.map(item => ({
              lineNumber: item?.lineNumber,
              start: item?.start,
              end: item?.end,
              expectedText: typeof item?.matchText === 'string' ? item.matchText : undefined,
            }))
            : null,
        }))
    for (const target of targets) {
      const key = fileKey(target.workspaceId, target.relativePath)
      if (replaceSearchFailPaths.has(target.relativePath)) {
        results.push({ workspaceId: target.workspaceId, relativePath: target.relativePath, changed: false, replacements: 0, reason: 'write-failed' })
        continue
      }
      const entry = files.get(key)
      if (entry === undefined || entry.kind !== 'text') {
        results.push({ workspaceId: target.workspaceId, relativePath: target.relativePath, changed: false, replacements: 0, reason: 'path-not-found' })
        continue
      }
      const text = savedTexts.has(key) ? savedTexts.get(key) : entry.text
      const replaced = target.mode === 'single'
        ? replaceSingleInText(text, compiled, payload.lineNumber, payload.start, payload.end, payload.replacement, payload.preserveCase === true, payload.matchText)
        : target.mode === 'matches' || Array.isArray(target.matches)
          ? replaceMatchesInText(text, compiled, target.matches, payload.replacement, payload.preserveCase === true)
          : replaceAllInText(text, compiled, payload.replacement, payload.preserveCase === true)
      const count = replaced.count ?? 0
      if (target.mode === 'matches' || Array.isArray(target.matches)) {
        if (replaced.matchedCount !== target.matches.length) {
          results.push({ workspaceId: target.workspaceId, relativePath: target.relativePath, changed: false, replacements: 0, reason: 'stale' })
          continue
        }
        if (count === 0) {
          results.push({ workspaceId: target.workspaceId, relativePath: target.relativePath, changed: false, replacements: 0, reason: 'no-match' })
          continue
        }
        savedTexts.set(key, replaced.text)
        results.push({ workspaceId: target.workspaceId, relativePath: target.relativePath, changed: true, replacements: count, reason: null })
      } else if (target.mode === 'files' && Number.isInteger(target.expectedMatches)
        && target.expectedMatches >= 0 && count !== target.expectedMatches) {
        results.push({ workspaceId: target.workspaceId, relativePath: target.relativePath, changed: false, replacements: 0, reason: 'stale' })
      } else if (count > 0 && (target.mode !== 'single' || replaced.changed === true)) {
        savedTexts.set(key, replaced.text)
        results.push({ workspaceId: target.workspaceId, relativePath: target.relativePath, changed: true, replacements: count, reason: null })
      } else {
        results.push({ workspaceId: target.workspaceId, relativePath: target.relativePath, changed: false, replacements: 0, reason: 'no-match' })
      }
    }
    return response({
      filesChanged: results.filter(item => item.changed).length,
      replacements: results.reduce((sum, item) => sum + item.replacements, 0),
      results,
    })
  }
  if (action === 'createEntry') {
    const workspaceId = payload.workspaceId
    const parentPath = payload.parentPath ?? ''
    const kind = payload.kind === 'folder' ? 'folder' : 'file'
    const parentKey = fileKey(workspaceId, parentPath)
    if (!directories.has(parentKey)) return failure('目录不存在', 'path-not-found', 404)
    const segments = String(payload.name ?? '').split('/')
    const createdDirectories = []
    let current = parentPath
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]
      const nextPath = current === '' ? segment : `${current}/${segment}`
      const nextKey = fileKey(workspaceId, nextPath)
      const final = index === segments.length - 1
      if (final) {
        if (files.has(nextKey) || directories.has(nextKey)) return failure('已存在同名文件或文件夹', 'already-exists', 409)
        if (kind === 'folder') {
          directories.set(nextKey, [])
          fakeAddChild(workspaceId, current, { name: segment, path: nextPath, kind: 'directory', ignored: false })
        } else {
          files.set(nextKey, { kind: 'text', text: '', size: 0 })
          mtimes.set(nextKey, nextMtime)
          nextMtime += 1000
          fakeAddChild(workspaceId, current, { name: segment, path: nextPath, kind: 'file', ignored: false })
        }
      } else {
        if (files.has(nextKey)) return failure('路径中的某一级已存在同名文件', 'already-exists', 409)
        if (!directories.has(nextKey)) {
          directories.set(nextKey, [])
          fakeAddChild(workspaceId, current, { name: segment, path: nextPath, kind: 'directory', ignored: false })
          createdDirectories.push(nextPath)
        }
      }
      current = nextPath
    }
    return response({
      workspaceId,
      relativePath: current,
      kind,
      name: segments[segments.length - 1],
      createdDirectories,
    })
  }
  if (action === 'renameEntry') {
    const result = fakeRenameEntry(payload.workspaceId, payload.relativePath, payload.newName)
    if (result === null) return failure('已存在同名文件或文件夹', 'already-exists', 409)
    return response(result)
  }
  if (action === 'prepareDelete') {
    const workspaceId = payload.workspaceId
    const relativePath = payload.relativePath
    const exactKey = fileKey(workspaceId, relativePath)
    const isFolder = directories.has(exactKey)
    if (!isFolder && !files.has(exactKey)) return failure('文件或目录不存在', 'path-not-found', 404)
    const entries = isFolder ? (directories.get(exactKey) ?? []) : []
    return response({
      workspaceId,
      relativePath,
      name: relativePath.slice(relativePath.lastIndexOf('/') + 1),
      kind: isFolder ? 'folder' : 'file',
      nonEmpty: isFolder && entries.length > 0,
      entryCount: entries.length,
      trashSupported: fakeTrashSupported,
    })
  }
  if (action === 'deleteEntry') {
    if (!fakeTrashSupported && payload.confirmPermanent !== true) {
      return failure('当前环境不支持回收站，需要确认永久删除', 'permanent-confirmation-required', 409)
    }
    const deleted = fakeDeletePath(payload.workspaceId, payload.relativePath)
    if (deleted === null) return failure('文件或目录不存在', 'path-not-found', 404)
    return response({
      workspaceId: payload.workspaceId,
      relativePath: payload.relativePath,
      kind: deleted.kind,
      removed: true,
      via: fakeTrashSupported ? 'trash' : 'permanent',
    })
  }
  if (action === 'revealPath') {
    return response({
      ok: true,
      via: 'desktop',
      absolutePath: `/workspace/${payload.workspaceId}/${payload.relativePath}`,
      kind: payload.relativePath !== '' && directories.has(fileKey(payload.workspaceId, payload.relativePath)) ? 'folder' : 'file',
    })
  }
  if (action === 'externalEditorInfo') {
    if (typeof payload.editorPath === 'string' && payload.editorPath.trim() !== '') {
      return failure('不允许通过接口指定任意可执行文件路径', 'editor-path-not-allowed', 400)
    }
    return response({
      platform: 'win32',
      desktopService: true,
      detected: fakeDetectedEditors,
      config: { configured: false, valid: true, error: null, label: null },
    })
  }
  if (action === 'openExternal') {
    if (typeof payload.editorPath === 'string' && payload.editorPath.trim() !== '') {
      return failure('不允许通过接口指定任意可执行文件路径', 'editor-path-not-allowed', 400)
    }
    if (fakeExternalEditorError !== null) return failure(fakeExternalEditorError, 'editor-not-found', 404)
    const pref = typeof payload.preference === 'string' ? payload.preference : 'auto'
    const label = pref === 'system'
      ? '系统默认程序'
      : (fakeDetectedEditors.find(item => item.id === pref)?.label ?? fakeDetectedEditors[0]?.label ?? '自动编辑器')
    return response({ editor: label, path: payload.relativePath })
  }
  if (action === 'gitBlameLine') {
    if (fakeBlameMode === 'not-git-repo') return response({ supported: false, reason: 'not-git-repo', line: payload.line })
    if (fakeBlameMode === 'uncommitted') return response({ supported: true, committed: false, line: payload.line, repoRelativePath: payload.path })
    return response({
      supported: true,
      committed: true,
      line: payload.line,
      hash: '1111111222222233333334444444555555566666',
      short: '1111111',
      author: 'Alice',
      authorMail: 'alice@example.com',
      authorTime: Math.floor(Date.now() / 1000) - 3600,
      summary: 'fix: update path',
      filePath: payload.path,
      repoRelativePath: payload.path,
    })
  }
  if (action === 'gitCommitDetail') {
    return response({
      hash: payload.commit,
      short: String(payload.commit).slice(0, 7),
      author: 'Alice',
      email: 'alice@example.com',
      timestamp: 1_760_000_000,
      subject: 'fix: update path',
      body: 'full commit body detail',
    })
  }
  if (action === 'gitFileHistoryMeta') {
    if (fakeHistoryNotRepo) return response({ isRepo: false, repoRoot: null, repoRelativePath: '', currentBranch: '', branches: [], authors: [] })
    return response({
      isRepo: true,
      repoRoot: 'D:/work/alpha',
      repoRelativePath: payload.path,
      currentBranch: 'main',
      branches: ['main', 'dev'],
      authors: ['Alice', 'Bob'],
    })
  }
  if (action === 'gitFileHistory') {
    if (fakeHistoryNotRepo) {
      return response({ isRepo: false, commits: [], page: 1, pageSize: 25, hasPrev: false, hasNext: false, repoRelativePath: '', currentBranch: '' })
    }
    const page = Number(payload.page) || 1
    const commits = page === 1
      ? [
        {
          hash: 'aaaaaaa1111111bbbbbbb2222222ccccccc33333',
          short: 'aaaaaaa',
          subject: 'feat: first change',
          body: '',
          author: 'Alice',
          email: 'alice@example.com',
          timestamp: 1_760_000_000,
          parents: [],
          filePath: payload.path,
        },
        {
          hash: 'ddddddd4444444eeeeeee5555555fffffff66666',
          short: 'ddddddd',
          subject: 'fix: second change',
          body: '',
          author: 'Bob',
          email: 'bob@example.com',
          timestamp: 1_760_001_000,
          parents: ['aaaaaaa1111111bbbbbbb2222222ccccccc33333'],
          filePath: payload.path,
        },
      ].filter(item => {
        if (payload.author && payload.author !== '__all__' && item.author !== payload.author) return false
        if (payload.query && !item.subject.toLowerCase().includes(String(payload.query).toLowerCase())) return false
        return true
      })
      : [
        {
          hash: '9999999888888877777776666666555555544444',
          short: '9999999',
          subject: 'chore: older commit',
          body: '',
          author: 'Alice',
          email: 'alice@example.com',
          timestamp: 1_759_000_000,
          parents: [],
          filePath: payload.path,
        },
      ]
    return response({
      isRepo: true,
      commits,
      page,
      pageSize: Number(payload.pageSize) || 25,
      hasPrev: page > 1,
      hasNext: page === 1 && !payload.query && (!payload.author || payload.author === '__all__'),
      repoRelativePath: payload.path,
      currentBranch: payload.branch || 'main',
    })
  }
  if (action === 'gitFileCommitDiff') {
    return response({
      text: `diff --git a/${payload.filePath} b/${payload.filePath}\n@@ -1 +1 @@\n-old\n+new\n`,
      added: 1,
      removed: 1,
      truncated: false,
      binary: false,
      empty: false,
      commit: payload.commit,
      filePath: payload.filePath,
      mode: payload.mode ?? 'commit',
    })
  }
  if (action === 'gitFileCommitContent') {
    return response({
      kind: 'text',
      text: '// historical revision\n',
      size: 23,
      commit: payload.commit,
      short: String(payload.commit).slice(0, 7),
      filePath: payload.filePath,
    })
  }
  if (action === 'gitReset') return response({ ok: true, mode: payload.mode, commit: payload.commit })
  if (action === 'gitCreateTag') return response({ ok: true, name: payload.name, commit: payload.commit })
  if (action === 'gitCreateBranch') return response({ ok: true, name: payload.name, commit: payload.commit, checkedOut: payload.checkout === true })
  if (action === 'terminalShells') {
    return response({
      platform: 'win32',
      defaultShell: 'powershell',
      shells: [
        { id: 'powershell', label: 'PowerShell' },
        { id: 'cmd', label: 'Command Prompt (cmd)' },
      ],
    })
  }
  if (action === 'terminalCreate') {
    fakeTerminalSeq += 1
    const sessionId = `term-${fakeTerminalSeq}`
    const workspace = workspaces.find(item => item.id === payload.workspaceId)
    const session = {
      sessionId,
      workspaceId: payload.workspaceId,
      workspaceTitle: workspace?.title ?? payload.workspaceId,
      cwdRelativePath: payload.relativePath ?? '',
      shellId: payload.shell ?? 'powershell',
      shellLabel: payload.shell === 'cmd' ? 'Command Prompt (cmd)' : 'PowerShell',
      pty: true,
      cols: payload.cols ?? 100,
      rows: payload.rows ?? 24,
    }
    fakeTerminalSessions.set(sessionId, session)
    return response(session)
  }
  if (action === 'terminalStream') {
    return streamResponse([
      { type: 'ready', sessionId: payload.sessionId, pty: true, shellId: 'powershell', shellLabel: 'PowerShell' },
      { type: 'data', data: 'PS> ready\r\n' },
    ], init.signal)
  }
  if (action === 'terminalInput') {
    fakeTerminalWrites.push({ sessionId: payload.sessionId, data: payload.data })
    return response({ ok: true })
  }
  if (action === 'terminalResize') return response({ ok: true, cols: payload.cols, rows: payload.rows })
  if (action === 'terminalClose') {
    fakeTerminalCloses.push(payload.sessionId)
    fakeTerminalSessions.delete(payload.sessionId)
    return response({ ok: true, closed: true })
  }
  return failure(`未知动作 ${action}`, 'unknown-action')
}

const loadedChunks = new Map()
const storage = new Map()
const docKeyListeners = new Map()
const fakeWindow = {
  __ModuleLoader__: {
    load(spec) {
      loadedChunks.set(spec.chunk ?? spec.id, spec)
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
  setTimeout,
  clearTimeout,
  innerWidth: 1440,
  innerHeight: 900,
}
const fakeDocument = {
  activeElement: null,
  body: null,
  querySelector() { return null },
  addEventListener(type, listener, capture = false) {
    const key = `${type}:${Boolean(capture)}`
    if (!docKeyListeners.has(key)) docKeyListeners.set(key, [])
    docKeyListeners.get(key).push(listener)
  },
  removeEventListener(type, listener, capture = false) {
    const key = `${type}:${Boolean(capture)}`
    const list = docKeyListeners.get(key) ?? []
    const index = list.indexOf(listener)
    if (index >= 0) list.splice(index, 1)
  },
}

const run = new Function(
  'window',
  'document',
  'fetch',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  `${source}\n//# sourceURL=client.js`,
)
const runPanel = new Function(
  'window',
  'document',
  'fetch',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  `${panelSource}\n//# sourceURL=client.panel.js`,
)
run(fakeWindow, fakeDocument, fakeFetch, setTimeout, clearTimeout, setInterval, clearInterval)
runPanel(fakeWindow, fakeDocument, fakeFetch, setTimeout, clearTimeout, setInterval, clearInterval)

const captured = loadedChunks.get('@lumiacgn/dsh-codekit')
const panelChunk = loadedChunks.get('client.panel.js')
assert.equal(captured?.id, '@lumiacgn/dsh-codekit')
assert.equal(panelChunk?.id, '@lumiacgn/dsh-codekit')

const node = (type, props, children) => ({ type, props: props ?? {}, children })
const fakeReact = {
  createElement(type, props, ...children) {
    return node(type, props, children)
  },
  Fragment: Symbol.for('fragment'),
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useEffect() {},
  useRef(value) {
    return { current: value }
  },
  useMemo(factory) {
    return factory()
  },
  useSyncExternalStore(_subscribe, getSnapshot) {
    return getSnapshot()
  },
}
const fakeEditorRuntime = makeFakeEditorRuntime()
let panelModule = null
const fakeRequire = id => (id === 'react' ? fakeReact : {})
fakeRequire.async = async specifier => {
  if (specifier === './client.panel.js') {
    panelModule = panelChunk.factory(() => {
      throw new Error('panel 不应直接 require 外部包')
    })
    return panelModule
  }
  if (specifier !== './client.search.js') editorChunkRequests.push(specifier)
  if (specifier === './client.editor.js') return fakeEditorRuntime
  if (specifier === './client.search.js') return builtSearchRuntime
  if (specifier === './client.terminal.js') return fakeTerminalRuntime
  if (specifier === './client.devtools.js') {
    devtoolsChunkRequests.push(specifier)
    return builtDevtoolsRuntime
  }
  throw new Error(`unexpected editor chunk ${specifier}`)
}
const plugin = captured.factory(fakeRequire)
assert.deepEqual(plugin.inject, ['slots', 'locale', 'sidebarRightTabs'])

let zhDictionary = {}
let enDictionary = {}
let activeDictionary = {}
const registrations = []
const rightTabRegistrations = []
const sessionBindings = new Map()
for (const [sid, wd] of sessionWorkspaceMap) {
  const ctxObj = { sessionId: sid }
  sessionBindings.set(sid, {
    ctx: ctxObj,
    session: {
      workingDirectory: () => wd,
      subscribe: () => () => {},
    },
  })
}
const fakeCtx = {
  effect(callback) {
    callback()
    return () => {}
  },
  locale: {
    register(namespace, dictionaries) {
      assert.equal(namespace, 'codekit')
      zhDictionary = dictionaries.zh
      enDictionary = dictionaries.en
      activeDictionary = zhDictionary
      return () => {}
    },
    getLocale() {
      return { active: 'zh', locales: [], revision: 0 }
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
  sidebarRightTabs: {
    register(definition) {
      rightTabRegistrations.push(definition)
      return () => {}
    },
  },
  uiSession: {
    adapter: {
      current: {
        getSnapshot: () => ({ key: currentUiSessionKey }),
        subscribe(fn) { uiSessionSubs.add(fn); return () => uiSessionSubs.delete(fn) },
      },
    },
  },
  sessions: {
    binding(id) { return sessionBindings.get(id) ?? null },
  },
  conversation: {
    input: {
      for(bindingCtx) {
        return {
          canInsertReferences: () => canInsertRefs,
          addReferences(items) {
            lastAddedReferences.push({ chatId: bindingCtx.sessionId, items })
            return true
          },
          insertQuote(text, summary) {
            if (!allowInsertQuote) return false
            insertedQuotes.push({ chatId: bindingCtx.sessionId, text, summary })
            return true
          },
          setDraft() { setDraftCalls += 1 },
          focus() { focusInputCalls += 1 },
          submit() { submitInputCalls += 1 },
        }
      },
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

assert.deepEqual(
  Object.keys(zhDictionary).sort(),
  Object.keys(enDictionary).sort(),
  '中英文客户端词典的键应完全对称',
)
assert.equal(zhDictionary.panel, '代码工作台')
assert.equal(enDictionary.panel, 'Code Workbench')
assert.equal(rightTabRegistrations.length, 1, '应注册右侧分屏标签页')
assert.equal(rightTabRegistrations[0].kind, 'codekit')
assert.equal(rightTabRegistrations[0].keepMounted, false)
assert.equal(rightTabRegistrations[0].guide[0].order, 5, '代码工作台应排在工作区文件 (order: 10) 之上')
assert.equal(rightTabRegistrations[0].guide[0].commandId, 'codekit.open')
assert.equal(rightTabRegistrations[0].title(), '代码工作台')
// 验证原生快捷键 Alt + \ 注册及打开行为
{
  const registeredCmds = []
  const openedTabs = []
  const scCtx = {
    ...fakeCtx,
    sidebarRight: {
      commandTarget: () => ({ sessionId: 'chat-1', host: 'dock', paneId: 'p1' }),
      openTabFromTarget: (kind, target) => openedTabs.push({ kind, target }),
    },
    shortcuts: { register(cmd) { registeredCmds.push(cmd); return () => {} } },
    inject(deps, cb) { if (deps.includes('shortcuts')) cb(scCtx); return () => {} },
    effect(cb) { cb(); return () => {} },
    sidebarRightTabs: { register() { return () => {} } },
    slots: { inject(_n, cb) { cb(); return () => {} }, register() { return () => {} } },
  }
  captured.factory(fakeRequire).apply(scCtx)
  const openCmd = registeredCmds.find(item => item.id === 'codekit.open')
  assert.ok(openCmd, '应向 DSH shortcuts 注册 codekit.open 命令')
  assert.deepEqual(openCmd.defaults['desktop:windows'], { code: 'Backslash', modifiers: ['alt'] })
  assert.deepEqual(openCmd.defaults['desktop:macos'], { code: 'Backslash', modifiers: ['alt'] })
  const resolved = openCmd.resolve({ target: null, region: 'page', modal: null })
  assert.equal(resolved.status, 'handled')
  resolved.run()
  assert.equal(openedTabs.length, 1)
  assert.equal(openedTabs[0].kind, 'codekit')
}
assert.equal(registrations.some(item => item.options.name === 'sidebar.panellist' || item.options.name === 'main'), false, '不得注册旧左侧全局入口或 main')
assert.deepEqual(
  registrations.map(item => `${item.options.name}#${item.options.key ?? item.options.id}`),
  ['sidebar.right.pane.tab#@lumiacgn/dsh-codekit'],
)

const guideIcon = rightTabRegistrations[0].guide[0].icon({ size: 20 })
assert.equal(typeof guideIcon.type, 'string')
const entrySvg = guideIcon.children?.[0]
assert.equal(entrySvg?.type, 'svg')
assert.equal(entrySvg?.props?.fill, 'none')
assert.equal(entrySvg?.props?.stroke, 'currentColor')
assert.equal((entrySvg?.children ?? []).some(child => child?.type === 'rect'), false, '侧栏图标不应套实心底框')
const mainEntry = registrations.find(item => item.options.name === 'sidebar.right.pane.tab')
const face = mainEntry.options.inject()
assert.equal(typeof face.codekitLoader.ensure, 'function')
assert.equal(face.codekitLoader.locale, fakeCtx.locale)
const panelRuntime = await face.codekitLoader.ensure()
assert.deepEqual(
  Object.keys(panelModule.DICTIONARIES.zh).sort(),
  Object.keys(panelModule.DICTIONARIES.en).sort(),
  '中英文面板词典的键应完全对称',
)
const controller = panelRuntime.controller
const stateOf = controller.getState
const settle = () => new Promise(resolve => setTimeout(resolve, 12))

// ------------------------------------------------------------ 启动与首层懒加载

assert.equal(stateOf().booted, false)
assert.equal(calls.length, 0)
const bootOne = controller.boot()
const bootTwo = controller.boot()
assert.equal(bootOne, bootTwo, '并发 boot 应复用同一个启动 Promise')
await bootOne
assert.equal(stateOf().booted, true)
assert.equal(stateOf().bound, true)
assert.equal(editorChunkRequests.length, 0, '启动文件树时不应加载编辑器运行时')
assert.equal(stateOf().workspace.id, 'ws-a')
assert.equal(calls.filter(entry => entry.action === 'bootstrap').length, 1)
const rootListCalls = calls.filter(entry => entry.action === 'listDirectory')
assert.equal(rootListCalls.length, 1)
assert.equal(rootListCalls[0].payload.path, '', '启动时只允许读取当前工作区根层')
assert.equal(rootListCalls.some(entry => entry.payload.path === 'src'), false, '启动时严禁读取子目录')

const rootAKey = fileKey('ws-a', '')
const srcKey = fileKey('ws-a', 'src')
const deepKey = fileKey('ws-a', 'src/deep')
const nodeModulesKey = fileKey('ws-a', 'node_modules')
const nodeModulesPkgKey = fileKey('ws-a', 'node_modules/pkg')
assert.equal(stateOf().nodes[rootAKey].expanded, true)
assert.deepEqual(stateOf().nodes[rootAKey].children, [
  fileKey('ws-a', 'node_modules'),
  fileKey('ws-a', 'src'),
  fileKey('ws-a', 'README.md'),
  fileKey('ws-a', 'package.json'),
  fileKey('ws-a', 'main.php'),
])
assert.equal(stateOf().nodes[srcKey].children, null, '根层条目的子目录尚未读取')
assert.equal(stateOf().nodes[srcKey].expanded, false)
assert.equal(stateOf().nodes[srcKey].kind, 'directory')
assert.equal(stateOf().nodes[fileKey('ws-a', 'src/index.js')], undefined, '未展开的目录不应创建后代节点')

// ------------------------------------------------------------ 按需展开、缓存与折叠

calls.length = 0
controller.toggleDirectory(srcKey)
await settle()
assert.deepEqual(calls.map(entry => `${entry.action}:${entry.payload.path}`), ['listDirectory:src'])
assert.equal(stateOf().nodes[srcKey].expanded, true)
assert.equal(stateOf().nodes[srcKey].loading, false)
assert.deepEqual(stateOf().nodes[srcKey].children, [
  fileKey('ws-a', 'src/deep'),
  fileKey('ws-a', 'src/index.js'),
  fileKey('ws-a', 'src/bad.txt'),
  fileKey('ws-a', 'src/huge.txt'),
  fileKey('ws-a', 'src/photo.png'),
])
assert.equal(stateOf().nodes[deepKey].children, null)
assert.equal(stateOf().nodes[fileKey('ws-a', 'src/index.js')].kind, 'file')

calls.length = 0
controller.toggleDirectory(deepKey)
await settle()
assert.deepEqual(calls.map(entry => `${entry.action}:${entry.payload.path}`), ['listDirectory:src/deep'])
assert.equal(stateOf().nodes[deepKey].children.length, 1)
assert.equal(stateOf().nodes[fileKey('ws-a', 'src/deep/nested.ts')].name, 'nested.ts')

calls.length = 0
controller.toggleDirectory(srcKey)
assert.equal(stateOf().nodes[srcKey].expanded, false)
controller.toggleDirectory(srcKey)
await settle()
assert.equal(calls.length, 0, '折叠后重新展开已缓存的目录不应再次请求')
assert.equal(stateOf().nodes[srcKey].expanded, true)

controller.collapseAll()
assert.equal(Object.values(stateOf().nodes).some(item => item.kind !== 'file' && item.expanded), false, '全部折叠应关闭所有文件夹')
assert.ok(stateOf().nodes[deepKey].children !== null, '全部折叠不应丢弃目录缓存')
calls.length = 0
controller.toggleDirectory(srcKey)
await settle()
assert.equal(calls.length, 0, '折叠后再展开仍复用缓存')
assert.equal(stateOf().nodes[srcKey].expanded, true)

// ------------------------------------------------------------ 忽略项开关与缓存释放

assert.equal(stateOf().showIgnored, false)
assert.equal(stateOf().nodes[nodeModulesKey].ignored, true)
assert.equal(stateOf().nodes[srcKey].ignored, false)
calls.length = 0
controller.setShowIgnored(true)
assert.equal(calls.length, 0, '切换显示已忽略项不需要扫描目录')
assert.equal(stateOf().showIgnored, true)
assert.equal(storage.get('dsh-codekit.show-ignored'), '1')
controller.toggleDirectory(nodeModulesKey)
await settle()
assert.equal(stateOf().nodes[nodeModulesKey].expanded, true)
assert.equal(stateOf().nodes[nodeModulesKey].children.length, 1)
controller.toggleDirectory(nodeModulesPkgKey)
await settle()
assert.ok(stateOf().nodes[nodeModulesPkgKey].children !== null)

controller.setShowIgnored(false)
assert.equal(stateOf().nodes[nodeModulesKey].expanded, false)
assert.equal(stateOf().nodes[nodeModulesKey].children, null, '隐藏已忽略项时释放被忽略目录的后代缓存')
assert.equal(stateOf().nodes[nodeModulesPkgKey], undefined)
assert.ok(stateOf().nodes[rootAKey].children.includes(nodeModulesKey), '父节点仍保留忽略目录的占位键')
assert.equal(storage.get('dsh-codekit.show-ignored'), '0')
controller.setShowIgnored(true)
assert.ok(stateOf().nodes[nodeModulesKey], '再次显示时无需重新读取父目录即可出现忽略项')
assert.equal(stateOf().nodes[nodeModulesKey].children, null)
controller.setShowIgnored(false)

// ------------------------------------------------------------ 标签页与文件读取

const indexNode = { kind: 'file', workspaceId: 'ws-a', path: 'src/index.js', name: 'index.js' }
const readmeNode = { kind: 'file', workspaceId: 'ws-a', path: 'README.md', name: 'README.md' }
const packageNode = { kind: 'file', workspaceId: 'ws-a', path: 'package.json', name: 'package.json' }
const badNode = { kind: 'file', workspaceId: 'ws-a', path: 'src/bad.txt', name: 'bad.txt' }
const hugeNode = { kind: 'file', workspaceId: 'ws-a', path: 'src/huge.txt', name: 'huge.txt' }
const photoNode = { kind: 'file', workspaceId: 'ws-a', path: 'src/photo.png', name: 'photo.png' }
const bigNode = { kind: 'file', workspaceId: 'ws-a', path: 'src/over1mb.txt', name: 'over1mb.txt' }
const indexId = fileKey('ws-a', 'src/index.js')
const readmeId = fileKey('ws-a', 'README.md')
const packageId = fileKey('ws-a', 'package.json')
const bigId = fileKey('ws-a', 'src/over1mb.txt')

calls.length = 0
await controller.openFile(indexNode)
assert.equal(calls.filter(entry => entry.action === 'readFile').length, 1)
assert.deepEqual(stateOf().tabs.map(tab => tab.name), ['index.js'])
assert.equal(stateOf().activeTabId, indexId)
assert.equal(stateOf().files[indexId].status, 'text')
assert.equal(stateOf().files[indexId].editorReady, true)
assert.equal(stateOf().files[indexId].text, undefined, '交给编辑器后释放主状态中的文本副本')
assert.equal(stateOf().files[indexId].dirty, false)
assert.equal(typeof stateOf().files[indexId].mtimeMs, 'number')
assert.deepEqual(editorChunkRequests, ['./client.editor.js'], '首次打开文本文件才加载编辑器运行时分片')
assert.equal(controller.getEditorManager().getText(indexId), 'export const answer = 42\n')
assert.deepEqual(controller.getEditorManager().getStats(), { openTabs: 1, mountedViews: 0 })
assert.equal(controller.getEditorManager().openCalls[0].large, false)
assert.equal(stateOf().tabs[0].workspaceTitle, 'Alpha')

await controller.openFile(indexNode)
assert.equal(calls.filter(entry => entry.action === 'readFile').length, 1, '已打开的标签再次点击不重复读取')
assert.equal(stateOf().tabs.length, 1)
assert.equal(editorChunkRequests.length, 1, '后续文件复用已加载的编辑器运行时')

await controller.openFile(readmeNode)
assert.equal(stateOf().tabs.length, 2)
assert.equal(stateOf().activeTabId, readmeId)
assert.equal(stateOf().files[readmeId].editorReady, true)
assert.equal(stateOf().files[readmeId].text, undefined)
assert.equal(controller.getEditorManager().getText(readmeId), '# Alpha\n')

controller.closeTab(readmeId)
assert.deepEqual(stateOf().tabs.map(tab => tab.name), ['index.js'])
assert.equal(stateOf().activeTabId, indexId, '关闭当前标签后应激活相邻标签')
assert.equal(stateOf().files[readmeId], undefined, '关闭标签应释放文本缓存')
assert.equal(controller.getEditorManager().getText(readmeId), null, '关闭标签应释放编辑器状态')
assert.equal(controller.getEditorManager().getStats().openTabs, 1)

await controller.openFile(readmeNode)
await controller.openFile(packageNode)
assert.deepEqual(stateOf().tabs.map(tab => tab.name), ['index.js', 'README.md', 'package.json'])
controller.activateTab(readmeId)
assert.equal(stateOf().activeTabId, readmeId)
controller.closeTab(readmeId)
assert.equal(stateOf().activeTabId, packageId, '关闭中间标签优先激活右侧标签')
controller.closeTab(packageId)
assert.equal(stateOf().activeTabId, indexId)
controller.closeTab(indexId)
assert.deepEqual(stateOf().tabs, [])
assert.equal(stateOf().activeTabId, null)
assert.deepEqual(stateOf().files, {})

await controller.openFile(badNode)
assert.equal(stateOf().files[fileKey('ws-a', 'src/bad.txt')].status, 'error')
assert.match(stateOf().files[fileKey('ws-a', 'src/bad.txt')].error, /读取失败/)
badFileFails = false
calls.length = 0
await controller.openFile(badNode)
assert.equal(calls.filter(entry => entry.action === 'readFile').length, 1, '失败的文件再次点击应重试')
assert.equal(stateOf().files[fileKey('ws-a', 'src/bad.txt')].status, 'text')
assert.equal(stateOf().files[fileKey('ws-a', 'src/bad.txt')].editorReady, true)
assert.equal(stateOf().files[fileKey('ws-a', 'src/bad.txt')].editorError, null)
controller.closeAllTabs()
assert.equal(stateOf().tabs.length, 0)
assert.equal(controller.getEditorManager().getStats().openTabs, 0)

await controller.openFile(hugeNode)
assert.deepEqual(
  { status: stateOf().files[fileKey('ws-a', 'src/huge.txt')].status, size: stateOf().files[fileKey('ws-a', 'src/huge.txt')].size },
  { status: 'too-large', size: 3_000_000 },
)
await controller.openFile(photoNode)
assert.equal(stateOf().files[fileKey('ws-a', 'src/photo.png')].status, 'binary')
assert.equal(stateOf().files[fileKey('ws-a', 'src/photo.png')].text, undefined)
controller.closeAllTabs()

await controller.openFile(bigNode)
assert.equal(stateOf().files[bigId].large, true, '超过 1 MiB 的文本应标记为大文件模式')
assert.equal(controller.getEditorManager().openCalls.at(-1).large, true, '大文件传给编辑器的 large 标记应为 true')
controller.closeAllTabs()

await controller.openFile(indexNode)
await controller.openFile(readmeNode)
await controller.openFile(packageNode)
controller.activateTab(indexId)
controller.closeOtherTabs(indexId)
assert.deepEqual(stateOf().tabs.map(tab => tab.name), ['index.js'])
assert.equal(stateOf().activeTabId, indexId)
controller.closeAllTabs()
assert.deepEqual(stateOf().tabs, [])
assert.deepEqual(stateOf().files, {})

// ------------------------------------------------------------ 编辑、保存、草稿确认

const manager = controller.getEditorManager()
await controller.openFile(indexNode)
manager.type(indexId, 'export const answer = 43\n')
assert.equal(stateOf().files[indexId].dirty, true, '文档变化应反映为未保存状态')
saveFails = true
calls.length = 0
assert.equal(await controller.saveTab(indexId), false)
const failedSave = stateOf().files[indexId]
assert.equal(failedSave.dirty, true, '保存失败应保留未保存状态')
assert.equal(failedSave.saving, false)
assert.match(failedSave.saveError, /保存失败/)
assert.equal(failedSave.saveErrorCode, 'write-failed', '应记录保存错误码以区分可重试错误')
assert.equal(calls.at(-1).action, 'saveFile')
assert.equal(calls.at(-1).payload.text, 'export const answer = 43\n')
assert.equal(calls.at(-1).payload.path, 'src/index.js')
assert.equal(calls.at(-1).payload.expectedMtimeMs, failedSave.mtimeMs)
{
  const retryTree = await snapshot()
  const retryButtons = []
  walk(retryTree, item => { if (item.type === 'button' && textOf(item) === '重试') retryButtons.push(item) })
  assert.ok(retryButtons.some(item => String(item.props.className).includes('dck-link')), '可恢复的写入错误仍应提供重试入口')
}
saveFails = false
calls.length = 0
assert.equal(await controller.saveTab(indexId), true, '保存路径应成功写入磁盘')
assert.equal(stateOf().files[indexId].dirty, false)
assert.equal(stateOf().files[indexId].saving, false)
assert.equal(stateOf().files[indexId].saveError, null)
assert.equal(stateOf().files[indexId].saveErrorCode, null)
assert.equal(stateOf().files[indexId].size, Buffer.byteLength('export const answer = 43\n', 'utf8'))
assert.equal(stateOf().files[indexId].mtimeMs, failedSave.mtimeMs + 1000)
assert.equal(manager.getText(indexId), 'export const answer = 43\n')
assert.equal(calls.at(-1).action, 'saveFile')
calls.length = 0
assert.equal(await controller.saveTab(indexId), false, '干净文件不重复写入磁盘')
assert.equal(calls.length, 0)

manager.type(indexId, 'export const answer = 45\n')
let releaseSave = null
saveHold = { promise: new Promise(resolve => { releaseSave = resolve }) }
const inFlightSave = controller.saveTab(indexId)
await settle()
assert.equal(stateOf().files[indexId].saving, true, '保存请求未完成时应显示保存中')
assert.equal(stateOf().files[indexId].dirty, true)
controller.closeTab(indexId)
assert.deepEqual(stateOf().pendingClose, { ids: [indexId] }, '保存中关闭也必须先进入确认流程')
controller.confirmCloseTabs()
assert.ok(stateOf().tabs.some(tab => tab.id === indexId), '保存进行中不得丢弃并关闭标签')
assert.equal(stateOf().files[indexId].saving, true)
const savingCloseTree = await snapshot()
const savingCloseText = textOf(savingCloseTree)
assert.ok(savingCloseText.includes('“index.js”正在保存，请等待保存完成后再关闭。'))
assert.equal(savingCloseText.includes('0 个文件'), false, '保存中确认框不得显示 0 个文件')
{
  const elements = []
  walk(savingCloseTree, item => elements.push(item))
  const discard = elements.find(item => item.type === 'button' && textOf(item) === '不保存并关闭')
  assert.ok(discard, '保存中确认框仍应显示关闭按钮')
  assert.equal(discard.props.disabled, true, '保存进行中“不保存并关闭”必须禁用')
  const header = elements.find(item => typeof item.props?.className === 'string' && item.props.className.split(/\s+/u).includes('dck-header'))
  const body = elements.find(item => typeof item.props?.className === 'string' && item.props.className.split(/\s+/u).includes('dck-body'))
  assert.equal(header.props.inert, true, '确认框打开时标题栏应不可交互')
  assert.equal(body.props.inert, true, '确认框打开时背景编辑器应不可交互')
  assert.equal(header.props['aria-hidden'], true)
  assert.equal(body.props['aria-hidden'], true)
}
releaseSave()
assert.equal(await inFlightSave, true, '保存请求完成后应正常落盘')
assert.equal(stateOf().files[indexId].saving, false)
assert.equal(stateOf().files[indexId].dirty, false)
assert.equal(stateOf().pendingClose, null, '保存成功且无未保存项后应自动收起确认框')
assert.ok(stateOf().tabs.some(tab => tab.id === indexId), '保存成功后仍保留标签')
assert.equal(savedTexts.get(indexId), 'export const answer = 45\n')

manager.type(indexId, 'export const answer = 46\n')
mtimes.set(indexId, mtimes.get(indexId) + 5000)
assert.equal(await controller.saveTab(indexId), false, '外部修改冲突应拒绝覆盖')
const conflictFile = stateOf().files[indexId]
assert.equal(conflictFile.saveErrorCode, 'file-changed')
assert.equal(conflictFile.dirty, true)
assert.equal(conflictFile.saving, false)
const conflictTree = await snapshot()
const conflictElements = []
walk(conflictTree, item => conflictElements.push(item))
const conflictText = textOf(conflictTree)
assert.ok(conflictText.includes('保存失败'))
{
  const banner = conflictElements.find(item => item.props?.role === 'alert'
    && typeof item.props.className === 'string'
    && item.props.className.split(/\s+/u).includes('dck-editor-banner'))
  assert.ok(banner, '冲突失败应显示错误横幅')
  const bannerButtons = []
  walk(banner, item => { if (item.type === 'button') bannerButtons.push(item) })
  assert.equal(bannerButtons.length, 0, '外部修改冲突不应提供必然再次失败的“重试”')
}
saveFails = true
saveFailureCode = 'permission-denied'
assert.equal(await controller.saveTab(indexId), false)
assert.equal(stateOf().files[indexId].saveErrorCode, 'permission-denied')
{
  const permissionTree = await snapshot()
  const permissionElements = []
  walk(permissionTree, item => permissionElements.push(item))
  const banner = permissionElements.find(item => item.props?.role === 'alert'
    && typeof item.props.className === 'string'
    && item.props.className.split(/\s+/u).includes('dck-editor-banner'))
  assert.ok(banner, '权限保存失败应显示错误横幅')
  const bannerButtons = []
  walk(banner, item => { if (item.type === 'button') bannerButtons.push(item) })
  assert.equal(bannerButtons.length, 0, '权限确定性错误不应提供无意义的重试')
}
saveFails = false
saveFailureCode = 'write-failed'

manager.type(indexId, 'export const answer = 44\n')
controller.closeTab(indexId)
assert.equal(stateOf().tabs.length, 1, '关闭未保存标签应先弹窗，不直接关闭')
assert.equal(stateOf().files[indexId].dirty, true)
assert.deepEqual(stateOf().pendingClose, { ids: [indexId] })
controller.cancelCloseTabs()
assert.equal(stateOf().pendingClose, null)
assert.equal(stateOf().tabs.length, 1)
controller.closeTab(indexId)
assert.notEqual(stateOf().pendingClose, null)
controller.confirmCloseTabs()
assert.equal(stateOf().tabs.length, 0)
assert.equal(stateOf().files[indexId], undefined)
assert.equal(stateOf().pendingClose, null)
assert.equal(manager.getStats().openTabs, 0, '确认不保存关闭后应销毁编辑器状态')

await controller.openFile(packageNode)
const packageBaseline = '{"name":"alpha"}\n'
manager.type(packageId, '{"name":"while-saving"}\n')
let releaseUndo = null
saveHold = { promise: new Promise(resolve => { releaseUndo = resolve }) }
const undoDuringSave = controller.saveTab(packageId)
await settle()
assert.equal(stateOf().files[packageId].saving, true)
manager.type(packageId, packageBaseline)
assert.equal(stateOf().files[packageId].dirty, false, '保存期间撤销回基线会暂时清除未保存状态')
assert.equal(stateOf().files[packageId].saving, true)
controller.closeTab(packageId)
assert.deepEqual(stateOf().pendingClose, { ids: [packageId] }, '保存中即使已撤销回基线也不能绕过关闭确认')
assert.equal(stateOf().tabs.some(tab => tab.id === packageId), true)
controller.confirmCloseTabs()
assert.equal(stateOf().tabs.some(tab => tab.id === packageId), true, '在途保存未落定时仍不得直接关闭')
const undoCloseText = textOf(await snapshot())
assert.ok(undoCloseText.includes('“package.json”正在保存，请等待保存完成后再关闭。'))
assert.equal(undoCloseText.includes('0 个文件'), false)
releaseUndo()
assert.equal(await undoDuringSave, true)
assert.equal(savedTexts.get(packageId), '{"name":"while-saving"}\n', '卸载前已发出的保存请求会按承诺完成')
assert.equal(stateOf().files[packageId].saving, false)
assert.equal(stateOf().files[packageId].dirty, true, '用户撤销后的草稿与刚写入磁盘的快照不同，应继续保持未保存')
assert.notEqual(stateOf().pendingClose, null, '保存完成但仍有未保存草稿时应继续显示确认框')
controller.cancelCloseTabs()
assert.equal(stateOf().pendingClose, null)
assert.equal(await controller.saveTab(packageId), true, '再次保存可写入用户撤销后的基线内容')
assert.equal(savedTexts.get(packageId), packageBaseline)
assert.equal(stateOf().files[packageId].dirty, false)
controller.closeTab(packageId)
assert.equal(stateOf().tabs.length, 0)

await controller.openFile(indexNode)
await controller.openFile(readmeNode)
manager.type(readmeId, '# Changed\n')
controller.closeAllTabs()
assert.equal(stateOf().pendingClose.ids.length, 2)
controller.cancelCloseTabs()
controller.closeOtherTabs(indexId)
assert.deepEqual(stateOf().pendingClose, { ids: [readmeId], preferredActive: indexId })
controller.confirmCloseTabs()
assert.deepEqual(stateOf().tabs.map(tab => tab.name), ['index.js'])
assert.equal(stateOf().activeTabId, indexId)
controller.closeAllTabs()

languageErrorPath = 'main.php'
await controller.openFile({ kind: 'file', workspaceId: 'ws-a', path: 'main.php', name: 'main.php' })
assert.match(stateOf().files[fileKey('ws-a', 'main.php')].languageError, /语言分片加载失败/)
assert.equal(stateOf().files[fileKey('ws-a', 'main.php')].editorReady, true, '高亮失败不应阻塞编辑器打开')
controller.closeAllTabs()

// ------------------------------------------------------------ 路径索引、MRU 与 Quick Open 打开/跳转

assert.equal(stateOf().pathIndex.status, 'idle', '启动文件树不应加载路径索引')
assert.equal(pathIndexRequests, 0)
controller.closeAllTabs()
await controller.openFile(indexNode)
assert.equal(stateOf().recentFiles[0].relativePath, 'src/index.js', '打开文件应更新 MRU')
assert.deepEqual(
  JSON.parse(storage.get('dsh-codekit.recent-files')).slice(0, 1).map(item => item.relativePath),
  ['src/index.js'],
  'MRU 应持久化到 localStorage',
)
await controller.openFile(readmeNode)
await controller.openFile(indexNode)
assert.deepEqual(stateOf().recentFiles.slice(0, 2).map(item => item.relativePath), ['src/index.js', 'README.md'], '重复打开应移到 MRU 最前')
controller.closeAllTabs()

pathIndexPendingPolls = 1
pathIndexCachedFiles = [fakeIndexEntry('cached/only.ts')]
pathIndexData = { ...pathIndexData, revision: 6, files: [fakeIndexEntry('fresh/new.ts')] }
pathIndexRequests = 0
const cachedLoad = controller.loadPathIndex()
assert.equal(stateOf().pathIndex.status, 'loading')
await cachedLoad
assert.equal(stateOf().pathIndex.building, true)
assert.deepEqual(stateOf().pathIndex.files.map(entry => entry.relativePath), ['cached/only.ts'], '首次加载应立即可用缓存')
assert.equal(stateOf().pathIndex.status, 'ready')
const callsBeforePoll = calls.length
await new Promise(resolve => setTimeout(resolve, 680))
assert.equal(pathIndexRequests, 3, '构建中应轻量轮询元数据并在 revision 前进后拉取一次完整列表')
assert.ok(calls.slice(callsBeforePoll).some(entry => entry.action === 'pathIndex' && entry.payload.includeFiles === false), '轮询应使用 includeFiles: false')
assert.deepEqual(stateOf().pathIndex.files.map(entry => entry.relativePath), ['fresh/new.ts'], '后台构建完成后应热更新结果')
assert.equal(stateOf().pathIndex.building, false)
assert.equal(stateOf().pathIndex.revision, 6)
await new Promise(resolve => setTimeout(resolve, 680))
assert.equal(pathIndexRequests, 3, '构建结束后不应继续轮询')

pathIndexData = {
  ...pathIndexData,
  revision: 7,
  generatedAt: 1_750_000_000_500,
  files: [
    fakeIndexEntry('common/config/main-local.php'),
    fakeIndexEntry('src/getUserFile.ts'),
    fakeIndexEntry('src/deep/nested.ts'),
    fakeIndexEntry('README.md'),
  ],
  stats: {
    total: 4,
    maxFilesPerWorkspace: 50_000,
    truncatedWorkspaces: ['ws-huge'],
    workspaceErrors: [{ workspaceId: 'ws-missing', message: '目录不可用' }],
  },
}
const refreshedIndex = await controller.refreshPathIndex()
assert.equal(pathIndexRefreshRequests, 1)
assert.equal(refreshedIndex.building, false)
assert.equal(refreshedIndex.files.length, 4)
assert.deepEqual(refreshedIndex.truncatedWorkspaces, ['ws-huge'])
assert.deepEqual(refreshedIndex.workspaceErrors, [{ workspaceId: 'ws-missing', message: '目录不可用' }])
assert.equal(refreshedIndex.total, 4)
assert.deepEqual(
  Object.keys(refreshedIndex.files[0]).sort(),
  ['fileName', 'lowerFileName', 'relativePath', 'workspaceId'],
  '客户端只保留四项索引字段',
)

pathIndexFailure = '索引测试失败'
const failedRefresh = await controller.refreshPathIndex()
assert.equal(failedRefresh.error, '索引测试失败')
assert.equal(failedRefresh.files.length, 4, '刷新失败时保留已有索引快照')
pathIndexFailure = null

const nestedNodeId = fileKey('ws-a', 'src/deep/nested.ts')
const nestedEntry = fakeIndexEntry('src/deep/nested.ts')
await controller.openQuickFile(nestedEntry, 2)
assert.equal(stateOf().activeTabId, nestedNodeId)
assert.equal(manager.revealCalls.at(-1).id, nestedNodeId)
assert.equal(manager.revealCalls.at(-1).line, 2, 'openQuickFile 应在编辑器就绪后定位到指定行')
manager.mount(nestedNodeId, 'quick-open-host')
controller.notifyEditorMounted(nestedNodeId)
assert.equal(manager.focusCalls.at(-1), nestedNodeId, 'Quick Open 打开文件并挂载后应把焦点交给编辑器')
const focusCallsBeforeExistingOpen = manager.focusCalls.length
await controller.openQuickFile(fakeIndexEntry('src/deep/nested.ts'))
assert.equal(manager.focusCalls.length, focusCallsBeforeExistingOpen + 1, 'Quick Open 打开已挂载文件也应聚焦编辑器')
assert.equal(controller.jumpToLine(nestedNodeId, 3), true)
assert.equal(manager.revealCalls.at(-1).line, 3, '对已打开文件应直接跳转并高亮目标行')
assert.equal(controller.jumpToLine(nestedNodeId, 0), false, '无效行号不应触发跳转')
assert.equal(stateOf().recentFiles[0].relativePath, 'src/deep/nested.ts')
controller.closeAllTabs()
assert.equal(stateOf().pathIndex.files.length, 4, '关闭标签不应清空路径索引')

const savedIndexData = pathIndexData
pathIndexData = { ...pathIndexData, files: [], cacheError: '模拟缓存写入失败' }
pathIndexPendingPolls = 1
pathIndexCachedFiles = []
const requestsBeforeEmptyBuild = pathIndexRequests
await controller.loadPathIndex()
assert.equal(stateOf().pathIndex.status, 'loading', '无缓存且仍在构建时应处于加载态而非就绪空态')
assert.equal(stateOf().pathIndex.files.length, 0)
assert.equal(stateOf().pathIndex.building, true)
assert.equal(stateOf().pathIndex.cacheError, '模拟缓存写入失败', '缓存读写错误应反馈到客户端状态')
await new Promise(resolve => setTimeout(resolve, 680))
assert.equal(pathIndexRequests, requestsBeforeEmptyBuild + 3)
assert.equal(stateOf().pathIndex.status, 'ready')
assert.equal(stateOf().pathIndex.building, false)
assert.equal(stateOf().pathIndex.files.length, 0)
pathIndexData = savedIndexData
await controller.refreshPathIndex()
assert.equal(stateOf().pathIndex.files.length, 4)

await controller.prefetchPathIndex()
const prefetchCall = calls.filter(entry => entry.action === 'pathIndex').at(-1)
assert.deepEqual(prefetchCall.payload, { includeFiles: false, workspaceId: 'ws-a' }, '面板预取只触发当前工作区宿主缓存/重建，不向客户端复制完整路径数组')
assert.equal(stateOf().pathIndex.files.length, 4, '预取不应改变当前客户端索引快照')
controller.releasePathIndex()
assert.equal(stateOf().pathIndex.status, 'idle')
assert.equal(stateOf().pathIndex.files.length, 0, '关闭面板后释放客户端索引数组以降低常驻内存')
await controller.loadPathIndex()
assert.equal(stateOf().pathIndex.files.length, 4, '再次打开面板可从宿主快照重新载入索引')

pathIndexData = { ...savedIndexData, revision: 9, files: [fakeIndexEntry('cached/reopen.ts')] }
pathIndexPendingPolls = 1
pathIndexCachedFiles = [fakeIndexEntry('cached/reopen.ts')]
await controller.loadPathIndex()
assert.equal(stateOf().pathIndex.building, true)
controller.releasePathIndex()
assert.equal(stateOf().pathIndex.files.length, 0, '关闭面板应立即中止轮询并清空客户端索引数组')
assert.equal(stateOf().pathIndex.status, 'idle')
const reopenedDuringBuild = await controller.loadPathIndex()
assert.equal(reopenedDuringBuild.building, false)
assert.equal(stateOf().pathIndex.files.length, 1, '关闭后立即重开应重新载入新快照')
await new Promise(resolve => setTimeout(resolve, 680))
assert.equal(stateOf().pathIndex.files.length, 1, '重开后的面板不应被旧轮询清空')
pathIndexData = savedIndexData
await controller.refreshPathIndex()
assert.equal(stateOf().pathIndex.files.length, 4)

pathIndexData = { ...savedIndexData, revision: 10, files: [fakeIndexEntry('fresh/poll.ts')] }
pathIndexPendingPolls = 1
pathIndexCachedFiles = [fakeIndexEntry('cached/poll.ts')]
await controller.loadPathIndex()
assert.equal(stateOf().pathIndex.building, true)
controller.releasePathIndex()
assert.equal(stateOf().pathIndex.files.length, 0, '构建中关闭应立即释放客户端索引数组')
assert.equal(stateOf().pathIndex.status, 'idle')
await new Promise(resolve => setTimeout(resolve, 680))
assert.equal(stateOf().pathIndex.files.length, 0, '已中止的旧轮询不应回填客户端索引数组')
assert.equal(stateOf().pathIndex.status, 'idle')
pathIndexData = savedIndexData

// ------------------------------------------------------------ 全局搜索、替换与打开标签同步

const searchOf = () => stateOf().search
const findSearchFile = (workspaceId, relativePath) => {
  const group = searchOf().groups.find(item => item.workspaceId === workspaceId)
  return group?.files.find(item => item.relativePath === relativePath) ?? null
}
assert.equal(searchOf().status, 'idle')
controller.setSearchField('query', 'needle')
assert.equal(searchOf().status, 'searching', '修改搜索词应立即中止旧搜索并进入搜索中状态')
await controller.runSearch()
assert.equal(searchOf().status, 'done')
assert.equal(searchOf().totalMatches, 3)
assert.equal(searchOf().totalFiles, 2)
assert.equal(searchOf().truncated, false)
assert.equal(searchOf().tool, 'node')
assert.equal(findSearchFile('ws-a', 'src/search-disk.txt').count, 2)
assert.equal(findSearchFile('ws-a', 'src/search-disk2.txt').count, 1)
{
  const searchCall = calls.filter(entry => entry.action === 'searchText').at(-1)
  assert.equal(searchCall.payload.query, 'needle')
  assert.equal(searchCall.payload.maxResults, 2000)
  assert.deepEqual(searchCall.payload.skipFiles, [], '没有打开标签时无需跳过宿主搜索文件')
}

await controller.openFile(indexNode)
manager.type(indexId, 'const needle = 1\nneedle\n')
await controller.runSearch()
assert.equal(searchOf().totalMatches, 5, '已打开标签应在当前编辑器缓冲上本地搜索')
assert.equal(findSearchFile('ws-a', 'src/index.js').count, 2)
{
  const searchCall = calls.filter(entry => entry.action === 'searchText').at(-1)
  assert.deepEqual(searchCall.payload.skipFiles, [{ workspaceId: 'ws-a', relativePath: 'src/index.js' }], '宿主搜索应跳过由客户端本地搜索的已打开文件')
}

const indexSearchFile = findSearchFile('ws-a', 'src/index.js')
let indexMatches = indexSearchFile.matches
controller.ignoreSearchMatch(indexMatches[0].id)
assert.equal(searchOf().totalMatches, 4, '忽略单条应从结果移除并更新计数')
assert.equal(findSearchFile('ws-a', 'src/index.js').count, 1)

controller.setSearchField('replacement', 'pin')
assert.equal(await controller.replaceSearchMatch(findSearchFile('ws-a', 'src/index.js').matches[0]), true)
assert.equal(manager.getRawText(indexId), 'const needle = 1\npin\n', '已打开标签单条替换应直接修改编辑器缓冲')
assert.equal(stateOf().files[indexId].dirty, true, '打开文件替换后应保持未保存状态')
assert.equal(findSearchFile('ws-a', 'src/index.js'), null, '替换后的匹配应从结果移除')
assert.equal(searchOf().totalMatches, 3)

manager.type(indexId, 'const needleA = 1\nneedleB\n')
await controller.runSearch()
assert.equal(searchOf().totalMatches, 5)
let openFileGroup = findSearchFile('ws-a', 'src/index.js')
assert.equal(await controller.replaceSearchFile(openFileGroup), true)
assert.equal(manager.getRawText(indexId), 'const pinA = 1\npinB\n', '替换文件内全部匹配应更新已打开编辑器的全部匹配')
assert.equal(searchOf().totalMatches, 3)

let diskFile = findSearchFile('ws-a', 'src/search-disk.txt')
assert.equal(await controller.replaceSearchMatch(diskFile.matches[0]), true)
assert.equal(savedTexts.get(fileKey('ws-a', 'src/search-disk.txt')), 'pin one\nNEEDLE two\n', '未打开的匹配文件应由宿主安全写回磁盘')
assert.equal(searchOf().totalMatches, 2)
controller.toggleSearchOption('preserveCase')
assert.equal(searchOf().preserveCase, true)
diskFile = findSearchFile('ws-a', 'src/search-disk.txt')
assert.equal(await controller.replaceSearchFile(diskFile), true)
assert.equal(savedTexts.get(fileKey('ws-a', 'src/search-disk.txt')), 'pin one\nPIN two\n', '替换文件内全部匹配应保留大小写')
assert.equal(searchOf().totalMatches, 1)

manager.type(indexId, 'const needle = 1\n')
await controller.runSearch()
assert.equal(searchOf().totalMatches, 2)
controller.toggleSearchFile(indexId)
assert.equal(searchOf().collapsedFiles[indexId], false)
controller.toggleSearchFile(indexId)
assert.equal(searchOf().collapsedFiles[indexId], true)
controller.setAllSearchCollapsed(false)
controller.setAllSearchCollapsed(true)
assert.equal(searchOf().collapsedFiles[indexId], true)
controller.setAllSearchCollapsed(false)
await controller.requestReplaceAll()
assert.deepEqual(searchOf().confirmReplaceAll, { files: 2, matches: 2 }, '全部替换前应计算待修改文件与匹配总数')
controller.cancelReplaceAll()
assert.equal(searchOf().confirmReplaceAll, null)
await controller.requestReplaceAll()
const replaceCallsBefore = calls.filter(entry => entry.action === 'replaceSearch').length
await controller.confirmReplaceAll()
assert.equal(manager.getRawText(indexId), 'const pin = 1\n', '全部替换应同步修改已打开编辑器缓冲')
assert.equal(stateOf().files[indexId].dirty, true)
assert.equal(savedTexts.get(fileKey('ws-a', 'src/search-disk2.txt')), 'alpha pin alpha\n', '全部替换应同步写入未打开文件')
assert.equal(searchOf().totalMatches, 0)
assert.equal(searchOf().groups.length, 0)
assert.match(searchOf().notice, /已替换 2 个文件中的 2 处匹配/)
{
  const replaceCalls = calls.filter(entry => entry.action === 'replaceSearch').slice(replaceCallsBefore)
  assert.equal(replaceCalls.length, 1)
  assert.deepEqual(replaceCalls[0].payload.files, [{ workspaceId: 'ws-a', relativePath: 'src/search-disk2.txt', expectedMatches: 1 }], '打开中的标签不得交给宿主直接写盘')
}

controller.setSearchField('query', '(')
controller.toggleSearchOption('regex')
await controller.runSearch()
assert.equal(searchOf().status, 'error')
assert.match(searchOf().error, /搜索失败/)
controller.toggleSearchOption('regex')
controller.setSearchField('query', '')
assert.equal(searchOf().status, 'idle')
controller.clearSearchResults()
controller.closeAllTabs()
if (stateOf().pendingClose !== null) controller.confirmCloseTabs()
assert.equal(stateOf().tabs.length, 0)

// 单条替换后按新文本重算该文件匹配：剩余匹配的行列应随替换长度修正。
if (searchOf().preserveCase) controller.toggleSearchOption('preserveCase')
controller.setSearchField('include', 'src/search-shift.txt')
controller.setSearchField('query', 'alpha')
controller.setSearchField('replacement', 'LONGER')
await controller.runSearch()
assert.equal(searchOf().totalMatches, 2)
const shiftFile = findSearchFile('ws-a', 'src/search-shift.txt')
assert.ok(shiftFile)
assert.equal(shiftFile.matches[0].start, 0)
assert.equal(await controller.replaceSearchMatch(shiftFile.matches[0]), true)
assert.equal(savedTexts.get(fileKey('ws-a', 'src/search-shift.txt')), 'LONGER alpha\n')
let shiftedFile = findSearchFile('ws-a', 'src/search-shift.txt')
assert.ok(shiftedFile, '同行剩余匹配应保留在结果中')
assert.equal(shiftedFile.count, 1)
assert.equal(shiftedFile.matches[0].start, 7, '剩余匹配列偏移应加上替换文本长度差')
assert.equal(shiftedFile.matches[0].lineText, 'LONGER alpha')
assert.equal(await controller.replaceSearchMatch(shiftedFile.matches[0]), true)
assert.equal(savedTexts.get(fileKey('ws-a', 'src/search-shift.txt')), 'LONGER LONGER\n')
assert.equal(findSearchFile('ws-a', 'src/search-shift.txt'), null)
assert.equal(searchOf().totalMatches, 0)
controller.setSearchField('include', '')
controller.setSearchField('replacement', 'pin')
controller.setSearchField('query', '')
controller.clearSearchResults()

// 替换导致匹配数量膨胀时，重算仍须服从 2000 条上限并进入截断保护。
controller.setSearchField('include', 'src/search-overflow.txt')
controller.setSearchField('query', 'a')
controller.setSearchField('replacement', 'a'.repeat(2001))
await controller.runSearch()
assert.equal(searchOf().totalMatches, 1)
const overflowFile = findSearchFile('ws-a', 'src/search-overflow.txt')
assert.ok(overflowFile)
assert.equal(await controller.replaceSearchMatch(overflowFile.matches[0]), true)
assert.equal(searchOf().truncated, true, '重算超过上限时必须标记截断')
assert.equal(searchOf().totalMatches, 2000, '重算后的结果数量不得超过 2000')
const overflowResultFile = searchOf().groups[0].files[0]
assert.equal(overflowResultFile.matches.length, 2000)
assert.equal(overflowResultFile.count, 2000)
assert.ok(overflowResultFile.matches.every(match => match.lineText.length <= 500))
controller.setSearchField('replacement', 'pin')
controller.setSearchField('include', '')
controller.setSearchField('query', '')
controller.clearSearchResults()

// ------------------------------------------------------------ 刷新与偏好

await controller.openFile(indexNode)
await controller.openFile(readmeNode)
controller.toggleDirectory(srcKey)
await settle()
controller.toggleDirectory(deepKey)
await settle()
assert.ok(stateOf().nodes[deepKey].children !== null)

directories.set(fileKey('ws-a', ''), [
  ...(directories.get(fileKey('ws-a', '')) ?? []),
  { name: 'new.txt', path: 'new.txt', kind: 'file', ignored: false },
])
calls.length = 0
await controller.refresh()
assert.equal(calls[0].action, 'bootstrap')
const refreshLists = calls.filter(entry => entry.action === 'listDirectory')
assert.equal(refreshLists.length, 1, '刷新只重新读取当前工作区根层')
assert.equal(refreshLists[0].payload.path, '', '刷新不应递归读取深层目录')
assert.equal(stateOf().nodes[rootAKey].expanded, true)
assert.equal(stateOf().nodes[rootAKey].loading, false)
assert.ok(stateOf().nodes[rootAKey].children.includes(fileKey('ws-a', 'new.txt')), '刷新应拿到新增的根层文件')
assert.equal(stateOf().nodes[srcKey].children, null, '刷新后深层目录缓存重置')
assert.equal(stateOf().nodes[srcKey].expanded, false)
assert.equal(stateOf().nodes[deepKey], undefined)
assert.deepEqual(stateOf().tabs.map(tab => tab.name), ['index.js', 'README.md'], '刷新不应关闭已打开标签')
assert.equal(stateOf().activeTabId, fileKey('ws-a', 'README.md'))
assert.equal(stateOf().files[indexId].editorReady, true)
assert.equal(stateOf().files[indexId].text, undefined)
assert.equal(controller.getEditorManager().getText(indexId), 'export const answer = 45\n')
assert.equal(controller.getEditorManager().getStats().openTabs, 2, '刷新文件树不应丢弃打开的编辑器状态')

controller.selectView('search')
assert.equal(stateOf().view, 'search')
assert.equal(stateOf().sidebarVisible, true)
controller.selectView('search')
assert.equal(stateOf().sidebarVisible, false, '再次点击当前 Activity 图标应折叠侧栏')
controller.selectView('search')
assert.equal(stateOf().sidebarVisible, true)
controller.selectView('explorer')
assert.equal(stateOf().view, 'explorer')
controller.toggleSidebar()
assert.equal(stateOf().sidebarVisible, false)
controller.toggleSidebar()
assert.equal(stateOf().sidebarVisible, true)
controller.setSidebarWidth(999)
assert.equal(stateOf().sidebarWidth, 560)
controller.setSidebarWidth(-5)
assert.equal(stateOf().sidebarWidth, 220)
controller.setSidebarWidth(320)
controller.commitSidebarWidth()
assert.equal(storage.get('dsh-codekit.sidebar-width'), '320')
controller.setSidebarWidth('not-a-number')
assert.equal(stateOf().sidebarWidth, 300, '非法宽度回到默认值')
controller.setSidebarWidth(320)
controller.commitSidebarWidth()

// ------------------------------------------------------------ 静态 UI 快照

function walk(value, visit) {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number') return
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit)
    return
  }
  if (typeof value !== 'object') return
  visit(value)
  if (typeof value.type === 'function') {
    walk(value.type({ ...value.props, children: value.children }), visit)
    return
  }
  for (const child of value.children ?? []) walk(child, visit)
}

function textOf(value) {
  if (value === null || value === undefined || value === false || value === true) return ''
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(textOf).join('')
  if (typeof value === 'object') {
    if (typeof value.type === 'function') return textOf(value.type({ ...value.props, children: value.children }))
    return (value.children ?? []).map(textOf).join('')
  }
  return ''
}

async function snapshot() {
  const out = panelRuntime.CodekitPanel({ codekit: controller, codekitLocale: fakeCtx.locale })
  return typeof out?.type === 'function' ? out.type({ ...out.props, children: out.children }) : out
}

async function openForUi() {
  controller.closeAllTabs()
  controller.setShowIgnored(false)
  controller.selectView('explorer')
  if (!stateOf().sidebarVisible) controller.toggleSidebar()
  controller.setSidebarWidth(320)
  controller.commitSidebarWidth()
  if (stateOf().nodes[srcKey].children === null) {
    controller.toggleDirectory(srcKey)
    await settle()
  }
  await controller.openFile(indexNode)
  languageErrorPath = 'README.md'
  await controller.openFile(readmeNode)
  await controller.openFile(packageNode)
  controller.activateTab(fileKey('ws-a', 'README.md'))
}

await openForUi()
let tree = await snapshot()
let text = textOf(tree)
const allElements = []
walk(tree, item => allElements.push(item))
const classNames = allElements.flatMap(item => (typeof item.props?.className === 'string' ? item.props.className.split(/\s+/u) : []))
const byClass = name => allElements.filter(item => typeof item.props?.className === 'string' && item.props.className.split(/\s+/u).includes(name))

assert.ok(byClass('dck-root').length === 1)
for (const className of ['dck-header', 'dck-seg', 'dck-sidebar', 'dck-resizer', 'dck-editor', 'dck-tabs', 'dck-crumbs', 'dck-editor-host', 'dck-save-btn', 'dck-tab-active']) {
  assert.ok(byClass(className).length > 0, `界面应包含 .${className}`)
}
assert.equal(byClass('dck-activity').length, 0, '已移除独立左侧活动栏')
assert.equal(byClass('dck-seg-btn').length, 2, '侧栏顶部分段切换应只有文件/搜索两项')
assert.deepEqual(
  byClass('dck-seg-btn').map(item => item.props.title),
  ['资源管理器', '全局搜索'],
)
assert.ok(text.includes('文件') && text.includes('搜索'))
{
  const expActions = byClass('dck-sidebar-actions')[0]
  assert.ok(expActions, '资源管理器头部应有操作按钮组')
  const expButtons = []
  walk(expActions, item => {
    if (item.type === 'button' && typeof item.props?.className === 'string' && item.props.className.split(/\s+/u).includes('dck-tool')) {
      expButtons.push(item)
    }
  })
  assert.deepEqual(
    expButtons.map(item => item.props.title),
    ['新建文件', '新建文件夹', '更多操作'],
    '资源管理器头部应精简为 3 个常驻按钮',
  )
}
assert.ok(text.includes('Alpha'))
assert.ok(text.includes('README.md'))
assert.ok(text.includes('src') && text.includes('index.js'))
assert.match(stateOf().files[readmeId].languageError ?? '', /语言分片加载失败/)
assert.ok(text.includes('语法高亮加载失败，已降级为纯文本'), '语言分片失败时应显示降级提示')
assert.equal(controller.getEditorManager().getText(readmeId), '# Alpha\n')
assert.equal(text.includes('node_modules'), false, '默认 UI 不应显示已忽略目录')
const sidebar = byClass('dck-sidebar')[0]
assert.equal(sidebar.props.style.width, '320px')
const quickTrigger = byClass('dck-quick').find(item => item.type === 'button')
assert.ok(quickTrigger, '顶部快速搜索框应是可点击按钮')
assert.equal(textOf(quickTrigger), '快速搜索定位文件…Alt P')
assert.equal(quickTrigger.props['aria-haspopup'], 'dialog')
assert.equal(quickTrigger.props['aria-expanded'], false)
assert.equal(quickTrigger.props['aria-keyshortcuts'], 'Alt+P')
assert.ok(String(quickTrigger.props.title).includes('文件名:行号'))
assert.equal(byClass('dck-quick-soon').length, 0, '不再显示“即将开放”占位')
const tabs = allElements.filter(item => item.type === 'div' && item.props.role === 'tab')
assert.equal(tabs.length, 3)
assert.equal(tabs.filter(item => item.props['aria-selected'] === true).length, 1)
assert.ok(tabs.every(item => typeof item.props.onContextMenu === 'function'))
assert.ok(tabs.every(item => typeof item.props.onMouseDown === 'function'))
assert.deepEqual(tabs.map(tab => tab.props.tabIndex), [-1, 0, -1], '标签页应使用 roving tabindex')
assert.equal(byClass('dck-tab-close').length, 3)
{
  const focusedIndexes = []
  const focusTargets = [0, 1, 2].map(index => ({ focus() { focusedIndexes.push(index) } }))
  tabs[1].props.onKeyDown({
    key: 'ArrowRight',
    preventDefault() {},
    currentTarget: { parentElement: { children: focusTargets } },
  })
  assert.equal(stateOf().activeTabId, fileKey('ws-a', 'package.json'), 'ArrowRight 应切换到右侧标签')
  assert.deepEqual(focusedIndexes, [2], '切换标签后应把 DOM 焦点移到新标签')
  controller.activateTab(fileKey('ws-a', 'README.md'))

  tabs[1].props.onKeyDown({
    key: 'ArrowLeft',
    preventDefault() {},
    currentTarget: { parentElement: { children: focusTargets } },
  })
  assert.equal(stateOf().activeTabId, fileKey('ws-a', 'src/index.js'), 'ArrowLeft 应切换到左侧标签')
  controller.activateTab(fileKey('ws-a', 'README.md'))

  tabs[2].props.onKeyDown({ key: ' ', preventDefault() {}, currentTarget: null })
  assert.equal(stateOf().activeTabId, fileKey('ws-a', 'package.json'), '非活动标签也应有键盘激活入口')
  controller.activateTab(fileKey('ws-a', 'README.md'))

  const closeButton = byClass('dck-tab-close')[0]
  let closeKeyStopped = false
  closeButton.props.onKeyDown({ stopPropagation() { closeKeyStopped = true } })
  assert.equal(closeKeyStopped, true, '关闭按钮的 Enter/Space 不应冒泡到标签触发 preventDefault')
}
const crumbTexts = byClass('dck-crumb').map(textOf)
assert.deepEqual(crumbTexts, ['README.md'])
const crumbMeta = byClass('dck-readonly')[0]
assert.equal(textOf(crumbMeta), '8 B', '干净文本文件的面包屑只显示大小')
assert.equal(byClass('dck-save-btn')[0].props.disabled, true, '干净文件的保存按钮应禁用')
assert.ok(String(byClass('dck-save-btn')[0].props.title).includes('Ctrl S'))
assert.ok(classNames.includes('dck-ficon'), '应渲染统一文件图标容器 .dck-ficon')
assert.equal(classNames.includes('dck-ficon-js'), false, '不应再保留彩色贴纸徽标 .dck-ficon-js')
const styleText = textOf(allElements.find(item => item.type === 'style'))
for (const token of [
  'var(--dsw-alias-label-primary',
  'var(--dsw-alias-label-secondary',
  'var(--dsw-alias-label-tertiary',
  'var(--dsw-alias-state-business-primary',
  'var(--dsw-alias-state-error-primary',
  'body[data-ds-dark-theme] .dck-root',
  '--dck-elevated:',
  '--dck-mask:',
  '--dck-active-line:',
  '--dck-scroll-thumb:',
]) {
  assert.ok(styleText.includes(token), `样式应使用主题令牌 ${token}`)
}
assert.ok(styleText.includes('.dck-scroll::-webkit-scrollbar{'))
assert.ok(styleText.includes('.dck-editor-host{'))
assert.ok(styleText.includes('--dck-syn-keyword:'))
assert.ok(styleText.includes('.dck-mask{'))
assert.ok(styleText.includes('.dck-quick-mask{'))
assert.ok(styleText.includes('.dck-quick-match{'))
assert.ok(styleText.includes('font-size:12px'))
assert.ok(styleText.includes('height:26px'))
assert.equal(styleText.includes('#15171a'), false, '不应写死深色主题底色')

controller.setShowIgnored(true)
tree = await snapshot()
text = textOf(tree)
assert.ok(text.includes('node_modules'), '开启切换后应显示已忽略目录')
assert.ok(text.includes('已忽略'))
controller.setShowIgnored(false)
tree = await snapshot()
assert.equal(textOf(tree).includes('node_modules'), false, '关闭切换后重新隐藏已忽略目录')

const freshTabs = (() => {
  const found = []
  walk(tree, item => {
    if (item.type === 'div' && item.props.role === 'tab') found.push(item)
  })
  return found
})()
assert.equal(freshTabs.length, 3)

let preventDefaultCalled = false
freshTabs[0].props.onContextMenu({
  preventDefault() { preventDefaultCalled = true },
  clientX: 120,
  clientY: 50,
  currentTarget: {
    closest: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 700 }) }),
  },
})
assert.equal(preventDefaultCalled, true, '标签页右键菜单应阻止浏览器默认菜单')

const inactiveTab = freshTabs.find(item => item.props['aria-selected'] === false)
assert.ok(inactiveTab)
let middlePrevented = false
inactiveTab.props.onMouseDown({ button: 1, preventDefault() { middlePrevented = true } })
assert.equal(middlePrevented, true, '中键关闭应阻止默认自动滚动')
assert.equal(stateOf().tabs.length, 2, '中键应关闭对应标签')

tree = await snapshot()
const closeButtons = (() => {
  const found = []
  walk(tree, item => {
    if (item.type === 'button' && typeof item.props.className === 'string' && item.props.className.split(/\s+/u).includes('dck-tab-close')) found.push(item)
  })
  return found
})()
const activeClose = closeButtons.find(item => String(item.props['aria-label']).includes(stateOf().tabs.find(tab => tab.id === stateOf().activeTabId).name))
assert.ok(activeClose)
let stopped = false
activeClose.props.onClick({ stopPropagation() { stopped = true } })
assert.equal(stopped, true)
assert.equal(stateOf().tabs.length, 1)

manager.type(packageId, '{"name":"changed"}\n')
tree = await snapshot()
{
  const dirtyElements = []
  walk(tree, item => dirtyElements.push(item))
  const dirtyText = textOf(tree)
  const dirtyDots = dirtyElements.filter(item => typeof item.props?.className === 'string' && item.props.className.split(/\s+/u).includes('dck-dirty-dot'))
  assert.equal(dirtyDots.length, 1, '未保存标签应显示未保存圆点')
  assert.equal(dirtyDots[0].props['aria-label'], '未保存')
  const saveButton = dirtyElements.find(item => item.type === 'button' && typeof item.props?.className === 'string' && item.props.className.split(/\s+/u).includes('dck-save-btn'))
  assert.equal(saveButton.props.disabled, false, '未保存文件的保存按钮应可用')
  assert.ok(dirtyText.includes('未保存'))
}
controller.closeTab(packageId)
assert.notEqual(stateOf().pendingClose, null)
assert.equal(stateOf().tabs.length, 1, '未保存标签点击关闭只能先弹确认框')
tree = await snapshot()
text = textOf(tree)
assert.ok(text.includes('关闭未保存的文件？'))
assert.ok(text.includes('“package.json”有未保存的更改，关闭后这些更改将丢失。'))
assert.ok(text.includes('取消') && text.includes('不保存并关闭'))
{
  const dialogElements = []
  walk(tree, item => dialogElements.push(item))
  const dialog = dialogElements.find(item => item.props?.role === 'dialog')
  assert.equal(dialog.props['aria-modal'], 'true')
  assert.ok(dialog.props.ref, '确认框应持有用于焦点陷阱的节点引用')
  const header = dialogElements.find(item => typeof item.props?.className === 'string' && item.props.className.split(/\s+/u).includes('dck-header'))
  const body = dialogElements.find(item => typeof item.props?.className === 'string' && item.props.className.split(/\s+/u).includes('dck-body'))
  assert.equal(header.props.inert, true)
  assert.equal(body.props.inert, true)
  const buttons = dialogElements.filter(item => item.type === 'button')
  const cancelButton = buttons.find(item => textOf(item) === '取消')
  assert.ok(cancelButton, '确认框应有取消按钮')
  assert.equal(cancelButton.props['data-modal-autofocus'], '', '取消按钮应在挂载后接收初始焦点')
  assert.equal(cancelButton.props.autoFocus, undefined, '初始焦点应由 effect 设置，避免抢占对触发元素的记录')
  const discardButton = buttons.find(item => textOf(item) === '不保存并关闭')
  assert.equal(discardButton.props.disabled, false, '未保存且不在保存中时应允许丢弃关闭')
  cancelButton.props.onClick()
  assert.equal(stateOf().pendingClose, null)
  assert.equal(stateOf().tabs.length, 1, '取消关闭后标签与草稿应保留')
  assert.equal(manager.getText(packageId), '{"name":"changed"}\n')
  const afterCancelTree = await snapshot()
  const afterCancelElements = []
  walk(afterCancelTree, item => afterCancelElements.push(item))
  const restoredHeader = afterCancelElements.find(item => typeof item.props?.className === 'string' && item.props.className.split(/\s+/u).includes('dck-header'))
  assert.equal(restoredHeader.props.inert, undefined, '关闭确认框后应解除背景 inert')
}
controller.closeTab(packageId)
tree = await snapshot()
{
  const buttons = []
  walk(tree, item => { if (item.type === 'button') buttons.push(item) })
  const discardButton = buttons.find(item => textOf(item) === '不保存并关闭')
  assert.ok(discardButton, '确认框应有不保存并关闭按钮')
  discardButton.props.onClick()
  assert.equal(stateOf().tabs.length, 0)
  assert.equal(manager.getStats().openTabs, 0)
}

await controller.openFile(bigNode)
tree = await snapshot()
text = textOf(tree)
assert.ok(text.includes('大文件模式：已关闭代码折叠与语法高亮，保持纯文本编辑。'), '大文件应有降级模式提示')
controller.closeAllTabs()

// ------------------------------------------------------------ 搜索面板静态 UI

function findComponent(value, name) {
  const matches = item => {
    if (typeof item.type !== 'function') return false
    if (item.type.name === name) return true
    if (name === 'SearchPane') return item.props?.searchInputRef !== undefined && item.props?.replaceInputRef !== undefined
    if (name === 'ReplaceConfirmDialog') return item.props?.confirm !== undefined && item.props?.replacing !== undefined
    if (name === 'QuickOpenPalette') return typeof item.props?.loadRuntime === 'function' && item.props?.inputRef !== undefined
    if (name === 'UnsavedCloseDialog') return item.props?.pending !== undefined && item.props?.tabs !== undefined && item.props?.files !== undefined
    return false
  }
  let found = null
  const visit = item => {
    if (found !== null || item === null || item === undefined || typeof item !== 'object') return
    if (Array.isArray(item)) {
      for (const child of item) visit(child)
      return
    }
    if (matches(item)) {
      found = item
      return
    }
    for (const child of item.children ?? []) visit(child)
  }
  visit(value)
  return found
}

function collectNative(value, out) {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number') return
  if (Array.isArray(value)) {
    for (const item of value) collectNative(item, out)
    return
  }
  if (typeof value !== 'object' || typeof value.type === 'function') return
  out.push(value)
  for (const child of value.children ?? []) collectNative(child, out)
}

const hasPaneClass = (item, name) => typeof item.props?.className === 'string'
  && item.props.className.split(/\s+/u).includes(name)

controller.setSearchField('query', '')
controller.clearSearchResults()
if (searchOf().preserveCase) controller.toggleSearchOption('preserveCase')
if (searchOf().caseSensitive) controller.toggleSearchOption('caseSensitive')
if (searchOf().useIgnore === false) controller.toggleSearchOption('useIgnore')
controller.setSearchPanelOption('showReplace', false)
controller.setSearchPanelOption('showFilters', false)
controller.openSearchPanel({ replace: false })
assert.equal(stateOf().view, 'search')
assert.equal(stateOf().sidebarVisible, true)
assert.equal(searchOf().focusTarget, 'query')
assert.ok(searchOf().focusTick > 0)

const renderSearchPane = async () => {
  const fullTree = await snapshot()
  const fullElements = []
  walk(fullTree, item => fullElements.push(item))
  const sidebarActions = fullElements.find(item => hasPaneClass(item, 'dck-sidebar-actions'))
  const headerTools = []
  if (sidebarActions !== undefined) walk(sidebarActions, item => { if (item.type === 'button' && hasPaneClass(item, 'dck-tool')) headerTools.push(item) })
  const node = findComponent(fullTree, 'SearchPane')
  assert.ok(node, '搜索面板应渲染 SearchPane')
  const paneTree = node.type(node.props)
  const elements = []
  walk(paneTree, item => elements.push(item))
  return {
    fullTree,
    paneTree,
    elements,
    headerTools,
    byClass: name => elements.filter(item => hasPaneClass(item, name)),
    input: label => elements.find(item => item.type === 'input' && item.props['aria-label'] === label),
  }
}

let pane = await renderSearchPane()
let paneText = textOf(pane.paneTree)
assert.ok(pane.byClass('dck-search-pane').length === 1)
assert.deepEqual(
  pane.headerTools.map(item => item.props.title),
  ['刷新搜索', '全部展开结果', '清除结果'],
  '侧栏头部应有刷新、全部折叠/展开、清除三个操作',
)
assert.ok(pane.headerTools.every(item => item.props.disabled === true), '无查询无结果时侧栏头部操作应禁用')
const toggleOpts = pane.byClass('dck-search-opt').filter(item => !hasPaneClass(item, 'dck-search-opt-filter'))
assert.equal(toggleOpts.length, 3)
assert.deepEqual(toggleOpts.map(item => textOf(item)), ['Aa', 'ab', '.*'])
assert.deepEqual(
  toggleOpts.map(item => item.props.title),
  ['区分大小写', '全字匹配', '使用正则表达式'],
)
assert.ok(toggleOpts.every(item => item.props['aria-pressed'] === false))
{
  const query = pane.input('搜索')
  assert.ok(query, '搜索输入框应有可访问名称')
  assert.equal(query.props.value, '')
  assert.equal(query.props.placeholder, '搜索')
  assert.equal(query.props['aria-keyshortcuts'], 'Control+Shift+F')
  assert.equal(query.props.autoComplete, 'off')
  assert.equal(query.props.spellCheck, false)
  assert.equal(typeof query.props.onChange, 'function')
  assert.equal(typeof query.props.onKeyDown, 'function')
  assert.equal(pane.byClass('dck-search-toggle')[0].props['aria-expanded'], false)
  assert.equal(pane.byClass('dck-search-opt-filter')[0].props['aria-expanded'], false)
  assert.ok(paneText.includes('输入搜索词开始在当前工作区搜索。Ctrl+Shift+F 聚焦搜索，Ctrl+Shift+H 展开替换。'))
  assert.equal(pane.input('替换'), undefined, '替换框默认折叠')
  assert.equal(pane.input('包含的文件'), undefined, '过滤区默认折叠')
  assert.equal(pane.byClass('dck-search-match-row').length, 0)
}

pane.byClass('dck-search-toggle')[0].props.onClick()
pane.byClass('dck-search-opt-filter')[0].props.onClick()
assert.equal(searchOf().showReplace, true, '点击小箭头应展开替换框')
assert.equal(searchOf().showFilters, true, '点击 ⋯ 应展开文件过滤区')
controller.toggleSearchOption('caseSensitive')
controller.toggleSearchOption('preserveCase')
controller.toggleSearchOption('useIgnore')
assert.equal(searchOf().caseSensitive, true)
assert.equal(searchOf().preserveCase, true)
assert.equal(searchOf().useIgnore, false)
savedTexts.set(fileKey('ws-a', 'src/search-disk.txt'), 'needle one\nNEEDLE two\n')
savedTexts.set(fileKey('ws-a', 'src/search-disk2.txt'), 'alpha needle alpha\n')

pane = await renderSearchPane()
paneText = textOf(pane.paneTree)
const openToggleOpts = pane.byClass('dck-search-opt').filter(item => !hasPaneClass(item, 'dck-search-opt-filter'))
assert.deepEqual(
  openToggleOpts.map(item => textOf(item)),
  ['Aa', 'ab', '.*', 'AB'],
  '替换框应提供保留大小写开关',
)
assert.deepEqual(openToggleOpts.map(item => item.props['aria-pressed']), [true, false, false, true])
{
  const replaceInput = pane.input('替换')
  assert.ok(replaceInput)
  assert.equal(replaceInput.props.placeholder, '替换')
  assert.equal(replaceInput.props['aria-keyshortcuts'], 'Control+Shift+H')
  assert.equal(replaceInput.props.value, 'pin')
  const replaceAll = pane.byClass('dck-search-replace-all')[0]
  assert.ok(replaceAll, '替换行右侧应提供全部替换按钮')
  assert.equal(replaceAll.props.title, '全部替换')
  assert.equal(replaceAll.props['aria-label'], '全部替换')
  assert.equal(replaceAll.props.disabled, true, '没有结果时全部替换应禁用')
  const include = pane.input('包含的文件')
  const exclude = pane.input('排除的文件')
  assert.ok(include && exclude)
  assert.equal(include.props.placeholder, '*.php, src/**')
  assert.equal(exclude.props.placeholder, '*.min.js, vendor/**, runtime/**')
  const checkbox = pane.elements.find(item => item.type === 'input' && item.props.type === 'checkbox')
  assert.ok(checkbox, '过滤区应提供使用忽略规则开关')
  assert.equal(checkbox.props.checked, false)
  assert.ok(pane.byClass('dck-search-ignore-toggle')[0] && textOf(pane.byClass('dck-search-ignore-toggle')[0]).includes('使用忽略规则'))
  checkbox.props.onChange()
  assert.equal(searchOf().useIgnore, true)
}

pane.input('搜索').props.onChange({ target: { value: 'needle' } })
assert.equal(searchOf().query, 'needle')
assert.equal(searchOf().status, 'searching', '输入新搜索词应立即取消旧搜索并进入搜索中状态')
await controller.runSearch()
assert.equal(searchOf().status, 'done')
assert.equal(searchOf().totalMatches, 2, '区分大小写时仅命中两处小写 needle')
assert.equal(searchOf().totalFiles, 2)

pane = await renderSearchPane()
assert.ok(textOf(pane.paneTree).includes('2 个文件中有 2 处匹配'))
assert.equal(textOf(pane.byClass('dck-search-summary-meta')[0]), '引擎：node · 1 ms')
assert.equal(pane.byClass('dck-search-workspace-toggle').length, 0, '单工作区搜索结果不再渲染外层工作区折叠头')
assert.deepEqual(pane.byClass('dck-search-file-name').map(item => textOf(item)), ['search-disk.txt', 'search-disk2.txt'])
assert.deepEqual(pane.byClass('dck-search-file-path').map(item => textOf(item)), ['src', 'src'])
assert.deepEqual(pane.byClass('dck-search-badge').map(item => textOf(item)), ['1', '1'])
assert.equal(pane.byClass('dck-search-file-toggle').length, 2)
assert.ok(pane.byClass('dck-search-file-toggle').every(item => item.props['aria-expanded'] === false), '文件分组默认折叠')
assert.equal(pane.byClass('dck-search-match-row').length, 0, '折叠时不渲染行片段')
assert.equal(pane.byClass('dck-search-file-action').length, 2)
assert.ok(pane.byClass('dck-search-file-action').every(item => item.props.title === '替换该文件内全部匹配' && item.props.disabled === false))
assert.ok(textOf(pane.byClass('dck-search-file-action')[0]).length === 0, '文件替换按钮应为图标按钮')

pane.byClass('dck-search-file-toggle')[0].props.onClick()
pane = await renderSearchPane()
assert.equal(searchOf().collapsedFiles[fileKey('ws-a', 'src/search-disk.txt')], false)
assert.equal(pane.byClass('dck-search-match-row').length, 1)
assert.equal(pane.headerTools[1].props.title, '全部折叠结果', '存在展开的分组时顶部按钮应变为全部折叠')
{
  const match = pane.byClass('dck-search-match')[0]
  assert.equal(match.props.title, 'src/search-disk.txt:1')
  assert.equal(textOf(pane.byClass('dck-search-line')[0]), '1')
  assert.ok(textOf(match).includes('needle one'))
  assert.deepEqual(pane.byClass('dck-search-hit').map(item => textOf(item)), ['needle'])
  const actions = pane.byClass('dck-search-match-action')
  assert.deepEqual(actions.map(item => item.props.title), ['忽略此条', '替换此条'])
  assert.ok(actions.every(item => item.props.disabled === false))
  actions[0].props.onClick()
  assert.equal(searchOf().totalMatches, 1, '忽略此条应只移除当前匹配')
  assert.equal(searchOf().totalFiles, 1)
  assert.equal(findSearchFile('ws-a', 'src/search-disk.txt'), null)
}

await controller.runSearch()
assert.equal(searchOf().totalMatches, 2)
await controller.requestReplaceAll()
assert.deepEqual(searchOf().confirmReplaceAll, { files: 2, matches: 2 })
let confirmTree = await snapshot()
{
  const dialogNode = findComponent(confirmTree, 'ReplaceConfirmDialog')
  assert.ok(dialogNode, '全部替换前应渲染确认框')
  const dialogElements = []
  walk(dialogNode.type(dialogNode.props), item => dialogElements.push(item))
  const modal = dialogElements.find(item => item.props?.role === 'dialog')
  assert.equal(modal.props['aria-modal'], 'true')
  assert.equal(modal.props['aria-label'], '确认全部替换？')
  assert.ok(textOf(modal).includes('确认全部替换？'))
  assert.ok(textOf(modal).includes('将修改 2 个文件中的 2 处匹配。'))
  const actionsWrap = dialogElements.find(item => hasPaneClass(item, 'dck-modal-actions'))
  const actionButtons = []
  walk(actionsWrap, item => { if (item.type === 'button') actionButtons.push(item) })
  assert.deepEqual(actionButtons.map(item => textOf(item)), ['取消', '全部替换'])
  assert.ok(actionButtons.every(item => item.props.disabled === false))
  assert.equal(actionButtons[0].props['data-modal-autofocus'], '', '取消按钮应标记初始聚焦')
  assert.equal(actionButtons[0].props.autoFocus, undefined)
  assert.equal(dialogElements.find(item => hasPaneClass(item, 'dck-mask')).props.role, 'presentation')
}
{
  const fullElements = []
  walk(confirmTree, item => fullElements.push(item))
  assert.equal(fullElements.find(item => item.props?.className === 'dck-header').props.inert, true)
  assert.equal(fullElements.find(item => item.props?.className === 'dck-body').props.inert, true)
}
controller.cancelReplaceAll()
assert.equal(searchOf().confirmReplaceAll, null)
confirmTree = await snapshot()
{
  const fullElements = []
  walk(confirmTree, item => fullElements.push(item))
  assert.equal(findComponent(confirmTree, 'ReplaceConfirmDialog'), null)
  assert.equal(fullElements.find(item => item.props?.className === 'dck-header').props.inert, undefined)
  assert.equal(fullElements.find(item => item.props?.className === 'dck-body').props.inert, undefined)
}

await controller.requestReplaceAll()
confirmTree = await snapshot()
{
  const dialogNode = findComponent(confirmTree, 'ReplaceConfirmDialog')
  const dialogElements = []
  walk(dialogNode.type(dialogNode.props), item => dialogElements.push(item))
  const confirmButton = dialogElements.find(item => item.type === 'button' && textOf(item) === '全部替换')
  confirmButton.props.onClick()
}
await settle()
assert.equal(searchOf().notice, '已替换 2 个文件中的 2 处匹配。')
assert.equal(searchOf().totalMatches, 0)
assert.equal(searchOf().status, 'idle')
assert.equal(savedTexts.get(fileKey('ws-a', 'src/search-disk.txt')), 'pin one\nNEEDLE two\n', '未打开文件应安全写回磁盘')
assert.equal(savedTexts.get(fileKey('ws-a', 'src/search-disk2.txt')), 'alpha pin alpha\n')
pane = await renderSearchPane()
assert.equal(textOf(pane.byClass('dck-search-notice')[0]), '已替换 2 个文件中的 2 处匹配。')

await controller.runSearch()
pane = await renderSearchPane()
assert.ok(textOf(pane.byClass('dck-search-empty')[0]).includes('没有匹配结果'))

savedTexts.set(fileKey('ws-a', 'src/search-disk.txt'), 'needle one\nNEEDLE two\n')
savedTexts.set(fileKey('ws-a', 'src/search-disk2.txt'), 'alpha needle alpha\n')
controller.setSearchField('include', 'src/search-disk.txt')
controller.setSearchField('query', 'NO_MATCH_UI_TOKEN')
await controller.runSearch()
assert.equal(searchOf().status, 'done')
assert.equal(searchOf().totalMatches, 0)
pane = await renderSearchPane()
assert.ok(textOf(pane.byClass('dck-search-empty')[0]).includes('没有匹配结果'))
assert.ok(
  textOf(pane.byClass('dck-search-active-filters')[0]).includes('当前过滤：包含：src/search-disk.txt'),
  '无结果时应显示生效的过滤条件',
)

controller.setSearchField('include', '')
controller.setSearchField('query', 'needle')
forceSearchWarnings = ['Alpha: 模拟权限警告', 'Beta: 模拟读取失败']
await controller.runSearch()
pane = await renderSearchPane()
assert.ok(
  textOf(pane.byClass('dck-search-warning')[0]).includes('部分工作区或文件未能完成搜索'),
  '搜索警告应显示在搜索面板中',
)
assert.ok(textOf(pane.byClass('dck-search-warning')[0]).includes('模拟权限警告'))
forceSearchWarnings = []

savedTexts.set(fileKey('ws-a', 'src/search-disk.txt'), 'needle one\nNEEDLE two\n')
savedTexts.set(fileKey('ws-a', 'src/search-disk2.txt'), 'alpha needle alpha\n')
forceSearchTruncated = true
await controller.runSearch()
assert.equal(searchOf().truncated, true)
assert.equal(searchOf().totalMatches, 1)
pane = await renderSearchPane()
assert.ok(textOf(pane.byClass('dck-search-warning')[0]).includes('结果超过 2000 条，已显示前 2000 条，请缩小搜索范围后再替换。'))
assert.equal(pane.byClass('dck-search-replace-all')[0].props.disabled, true, '结果截断时应禁用全部替换')
assert.ok(pane.byClass('dck-search-file-action').every(item => item.props.disabled === true), '结果截断时应禁用单文件替换')
pane.byClass('dck-search-file-toggle')[0].props.onClick()
pane = await renderSearchPane()
const truncatedMatchActions = pane.byClass('dck-search-match-action')
assert.equal(truncatedMatchActions.length, 2)
assert.equal(truncatedMatchActions[0].props.disabled, false, '忽略此条不改文件，截断时仍可使用')
assert.equal(truncatedMatchActions[1].props.disabled, true, '结果截断时单条替换也必须禁用')
const replaceCallsBeforeTruncated = calls.filter(entry => entry.action === 'replaceSearch').length
assert.equal(await controller.replaceSearchMatch(searchOf().groups[0].files[0].matches[0]), false)
assert.equal(calls.filter(entry => entry.action === 'replaceSearch').length, replaceCallsBeforeTruncated, '截断状态下不得发起单条替换请求')
await controller.requestReplaceAll()
assert.equal(searchOf().confirmReplaceAll, null, '截断结果不得进入全部替换确认')
assert.equal(searchOf().notice, '结果已截断，请先缩小搜索范围再执行替换。')
assert.equal(searchOf().totalMatches, 1, '截断提示不应清空现有结果')
forceSearchTruncated = false
await controller.runSearch()
assert.equal(searchOf().truncated, false)
assert.equal(searchOf().totalMatches, 2)

controller.toggleSearchOption('regex')
controller.setSearchField('query', '(')
await controller.runSearch()
assert.equal(searchOf().status, 'error')
pane = await renderSearchPane()
assert.equal(pane.byClass('dck-search-error')[0].props.role, 'alert')
assert.ok(textOf(pane.byClass('dck-search-error')[0]).includes('搜索失败'))
controller.toggleSearchOption('regex')
controller.setSearchField('include', 'workspace:不存在的工作区')
controller.setSearchField('query', 'needle')
await controller.runSearch()
assert.equal(searchOf().status, 'done', '单工作区模式下不再解析跨工作区 workspace: 语法报错')
controller.setSearchField('include', '')
controller.setSearchField('query', '')
controller.toggleSearchOption('caseSensitive')
controller.toggleSearchOption('preserveCase')
controller.clearSearchResults()

// ------------------------------------------------------------ 文件树右键菜单、内联新建/重命名与删除

{
  controller.clearSearchResults()
  controller.selectView('explorer')
  if (!stateOf().sidebarVisible) controller.toggleSidebar()
  controller.closeAllTabs()
  if (stateOf().pendingClose !== null) controller.confirmCloseTabs()
  directories.set(fileKey('ws-c', ''), [
    { name: 'work', path: 'work', kind: 'directory', ignored: false },
    { name: 'notes.txt', path: 'notes.txt', kind: 'file', ignored: false },
  ])
  directories.set(fileKey('ws-c', 'work'), [
    { name: 'nested', path: 'work/nested', kind: 'directory', ignored: false },
    { name: 'keep.js', path: 'work/keep.js', kind: 'file', ignored: false },
  ])
  directories.set(fileKey('ws-c', 'work/nested'), [
    { name: 'deep.txt', path: 'work/nested/deep.txt', kind: 'file', ignored: false },
  ])
  for (const [relativePath, text] of [
    ['notes.txt', 'notes\n'],
    ['work/keep.js', 'export const v = 1\n'],
    ['work/nested/deep.txt', 'deep\n'],
  ]) {
    const key = fileKey('ws-c', relativePath)
    files.set(key, { kind: 'text', text, size: Buffer.byteLength(text, 'utf8') })
    mtimes.set(key, nextMtime)
    nextMtime += 1000
    savedTexts.delete(key)
  }
  controller.syncContext({ visible: true, chatId: 'chat-c', workspacePath: 'D:/work/gamma' })
  await settle()
  await settle()
  await settle()
  const nodeC = relativePath => stateOf().nodes[fileKey('ws-c', relativePath)]
  assert.ok(nodeC(''))
  controller.toggleDirectory(fileKey('ws-c', 'work'))
  await settle()
  controller.toggleDirectory(fileKey('ws-c', 'work/nested'))
  await settle()
  assert.equal(nodeC('work').expanded, true)
  assert.equal(nodeC('work/nested').expanded, true)
  await controller.openFile({ workspaceId: 'ws-c', path: 'notes.txt', kind: 'file', name: 'notes.txt' })
  await controller.openFile({ workspaceId: 'ws-c', path: 'work/keep.js', kind: 'file', name: 'keep.js' })
  const keepId = fileKey('ws-c', 'work/keep.js')
  assert.equal(stateOf().activeTabId, keepId)

  const getTree = async () => {
    const rendered = await snapshot()
    const elements = []
    walk(rendered, item => elements.push(item))
    return {
      rendered,
      elements,
      byClass: name => elements.filter(item => hasPaneClass(item, name)),
      row: title => elements.find(item => item.type === 'button' && hasPaneClass(item, 'dck-row') && item.props.title === title),
    }
  }

  let treeNow = await getTree()
  let notesRow = treeNow.row('notes.txt')
  assert.ok(notesRow, '文件节点应可定位到行按钮')
  let menuPrevented = false
  let menuStopped = false
  notesRow.props.onContextMenu({
    preventDefault() { menuPrevented = true },
    stopPropagation() { menuStopped = true },
    clientX: 1300,
    clientY: 850,
  })
  assert.equal(menuPrevented, true)
  assert.equal(menuStopped, true)
  assert.equal(stateOf().contextMenu.kind, 'file')
  assert.equal(stateOf().contextMenu.relativePath, 'notes.txt')
  assert.equal(stateOf().activeTabId, keepId, '右键其他文件不得打断当前活动标签')
  treeNow = await getTree()
  assert.ok(treeNow.elements.some(item => item.type === 'button' && hasPaneClass(item, 'dck-row-context') && item.props.title === 'notes.txt'), '右键目标行应有视觉高亮')
  assert.ok(treeNow.elements.some(item => item.type === 'button' && hasPaneClass(item, 'dck-row-active') && item.props.title === 'work/keep.js'), '活动标签的视觉状态应保留')
  const fileMenuItems = treeNow.byClass('dck-menu-item')
  assert.deepEqual(
    treeNow.byClass('dck-menu-label').map(textOf),
    ['打开', '引用到对话', '查看文件历史', '复制路径', '复制相对路径', '重命名', '删除', '在文件资源管理器中显示', '使用外部编辑器打开'],
  )
  assert.deepEqual(treeNow.byClass('dck-menu-shortcut').map(textOf), ['F2', 'Delete'])
  assert.ok(hasPaneClass(fileMenuItems.find(item => textOf(item).startsWith('删除')), 'dck-menu-danger'), '删除应为危险操作样式')
  {
    const surface = treeNow.byClass('dck-menu-surface')[0]
    assert.ok(surface, '原生 Menu 不可用时应渲染对齐 source-control 的兜底浮层')
    assert.equal(surface.props.role, 'menu')
    const left = Number.parseFloat(surface.props.style.left)
    const top = Number.parseFloat(surface.props.style.top)
    assert.ok(left < 1300, '靠近右侧的菜单应向左翻转')
    assert.ok(top < 850, '靠近底部的菜单应向上翻转')
  }
  controller.closeTreeContextMenu()
  assert.equal(stateOf().contextMenu, null)
  treeNow = await getTree()
  assert.equal(treeNow.byClass('dck-row-context').length, 0, '关闭菜单后应移除右键目标高亮')
  controller.openTreeContextMenu(nodeC('notes.txt'), { x: 400, y: 300 })
  treeNow = await getTree()
  assert.notEqual(stateOf().contextMenu, null)
  treeNow.byClass('dck-tree')[0].props.onScroll()
  assert.equal(stateOf().contextMenu, null)

  controller.openTreeContextMenu(nodeC(''), { x: 500, y: 300 })
  assert.equal(stateOf().contextMenu, null, '单工作区隐藏根不应弹出文件菜单或允许重命名/删除')

  controller.openTreeContextMenu(nodeC('work'), { x: 500, y: 300 })
  treeNow = await getTree()
  const items = treeNow.byClass('dck-menu-label').map(textOf)
  assert.deepEqual(items, ['新建文件', '新建文件夹', '引用到对话', '在此文件夹中查找', '在集成终端中打开', '复制路径', '复制相对路径', '重命名', '删除', '在文件资源管理器中显示'])
  assert.deepEqual(treeNow.byClass('dck-menu-shortcut').map(textOf), ['F2', 'Delete'])
  controller.closeTreeContextMenu()

  // 行内快捷键 F2 / Delete，以及工作区根的禁用保护。
  treeNow = await getTree()
  notesRow = treeNow.row('notes.txt')
  let rowPrevented = false
  notesRow.props.onKeyDown({ key: 'F2', preventDefault() { rowPrevented = true }, stopPropagation() {}, isComposing: false })
  assert.equal(rowPrevented, true)
  assert.equal(searchOf().status, 'idle')
  assert.equal(stateOf().inlineEdit.mode, 'rename')
  assert.equal(stateOf().inlineEdit.targetPath, 'notes.txt')
  controller.cancelInlineEdit()
  assert.equal(stateOf().inlineEdit, null)
  notesRow = (await getTree()).row('notes.txt')
  notesRow.props.onKeyDown({ key: 'Delete', preventDefault() {}, stopPropagation() {}, isComposing: false })
  await settle()
  assert.equal(stateOf().pendingDelete.relativePath, 'notes.txt')
  assert.equal(stateOf().pendingDelete.trashSupported, true)
  controller.cancelDelete()
  assert.equal(stateOf().pendingDelete, null)

  // 树行可用 Windows 菜单键 / Shift+F10 打开菜单，并暴露 data 定位属性。
  notesRow = (await getTree()).row('notes.txt')
  assert.equal(notesRow.props['data-dck-workspace'], 'ws-c')
  assert.equal(notesRow.props['data-dck-path'], 'notes.txt')
  assert.equal(notesRow.props['aria-haspopup'], 'menu')
  for (const keyEvent of [{ key: 'ContextMenu' }, { key: 'F10', shiftKey: true }]) {
    let keyboardMenuPrevented = false
    notesRow.props.onKeyDown({
      ...keyEvent,
      isComposing: false,
      preventDefault() { keyboardMenuPrevented = true },
      stopPropagation() {},
      currentTarget: { getBoundingClientRect() { return { left: 12, bottom: 44 } } },
    })
    assert.equal(keyboardMenuPrevented, true)
    assert.equal(stateOf().contextMenu.relativePath, 'notes.txt')
    assert.equal(stateOf().contextMenu.x, 12)
    assert.equal(stateOf().contextMenu.y, 44)
    controller.closeTreeContextMenu()
  }

  // 新建文件：同级冲突/非法字符即时校验，多级路径自动建目录并打开新文件。
  assert.equal(await controller.beginCreateInline('file', nodeC('work')).then(() => true), true)
  assert.equal(stateOf().inlineEdit.mode, 'newFile')
  assert.equal(stateOf().inlineEdit.parentPath, 'work')
  treeNow = await getTree()
  let inlineInput = treeNow.byClass('dck-inline-input')[0]
  assert.ok(inlineInput, '新建文件应显示文件树内联输入框')
  assert.equal(inlineInput.props.value, '')
  inlineInput.props.onChange({ target: { value: 'keep.js' } })
  assert.equal(await controller.confirmInlineEdit(), false)
  assert.equal(stateOf().inlineEdit.error, '当前目录已存在同名项目')
  controller.setInlineEditValue('bad?.txt')
  assert.equal(await controller.confirmInlineEdit(), false)
  assert.equal(stateOf().inlineEdit.error, '名称包含非法字符或格式不正确')
  controller.setInlineEditValue('utils/format.ts')
  const listCallsBeforeCreate = calls.filter(entry => entry.action === 'listDirectory').length
  assert.equal(await controller.confirmInlineEdit(), true)
  await settle()
  const createCalls = calls.filter(entry => entry.action === 'listDirectory').slice(listCallsBeforeCreate)
  assert.deepEqual(createCalls.map(entry => [entry.action, entry.payload.workspaceId, entry.payload.path]), [['listDirectory', 'ws-c', 'work']], '新建只能局部刷新父目录')
  assert.equal(stateOf().inlineEdit, null)
  const formatId = fileKey('ws-c', 'work/utils/format.ts')
  assert.ok(files.has(formatId), '多级路径应自动创建中间目录与文件')
  assert.ok(directories.has(fileKey('ws-c', 'work/utils')))
  assert.equal(stateOf().activeTabId, formatId, '新建文件后应在右侧打开')
  await settle()
  assert.equal(stateOf().files[formatId]?.editorReady, true)
  assert.equal(nodeC('work/nested').expanded, true, '局部刷新不得改变其他已展开目录的折叠状态')
  assert.ok(nodeC('work').children.includes(fileKey('ws-c', 'work/utils')))

  // 新建文件夹：单级名称校验、局部刷新并展开。
  await controller.beginCreateInline('folder', nodeC('work'))
  controller.setInlineEditValue('new-folder')
  const listCallsBeforeFolder = calls.filter(entry => entry.action === 'listDirectory').length
  assert.equal(await controller.confirmInlineEdit(), true)
  await settle()
  const folderCalls = calls.filter(entry => entry.action === 'listDirectory').slice(listCallsBeforeFolder)
  assert.deepEqual(folderCalls.map(entry => entry.payload.path), ['work'])
  const newFolderKey = fileKey('ws-c', 'work/new-folder')
  assert.ok(directories.has(newFolderKey))
  assert.equal(nodeC('work/new-folder')?.expanded, true)
  assert.deepEqual(nodeC('work/new-folder')?.children, [])
  assert.equal(stateOf().treeFocusRequest.relativePath, 'work/new-folder', '新建文件夹后应聚焦新节点')

  // 重命名打开中的文件：保留未保存草稿，同步标签路径/名称/活动标签与索引请求。
  const managerC = controller.getEditorManager()
  controller.activateTab(keepId)
  managerC.type(keepId, 'export const v = 2\n')
  assert.equal(stateOf().files[keepId].dirty, true)
  controller.beginRenameInline(nodeC('work/keep.js'))
  controller.setInlineEditValue('renamed.ts')
  const listCallsBeforeRename = calls.filter(entry => entry.action === 'listDirectory').length
  assert.equal(await controller.confirmInlineEdit(), true)
  await settle()
  const renamedId = fileKey('ws-c', 'work/renamed.ts')
  assert.equal(stateOf().treeFocusRequest.relativePath, 'work/renamed.ts', '重命名成功后应聚焦新名称行')
  assert.equal(files.has(keepId), false)
  assert.ok(files.has(renamedId))
  assert.equal(stateOf().tabs.some(tab => tab.id === keepId), false)
  assert.equal(stateOf().tabs.find(tab => tab.id === renamedId)?.path, 'work/renamed.ts')
  assert.equal(stateOf().tabs.find(tab => tab.id === renamedId)?.name, 'renamed.ts')
  assert.equal(stateOf().activeTabId, renamedId)
  assert.equal(stateOf().files[renamedId]?.dirty, true, '重命名不得丢失未保存状态')
  assert.equal(managerC.getRawText(renamedId), 'export const v = 2\n', '重命名不得丢失草稿')
  assert.equal(managerC.getRawText(keepId), null)
  assert.ok(managerC.renameCalls.some(call => call.oldId === keepId && call.newId === renamedId && call.path === 'work/renamed.ts'))
  assert.equal(nodeC('work/keep.js'), undefined)
  assert.equal(nodeC('work/renamed.ts')?.name, 'renamed.ts')
  assert.ok(stateOf().recentFiles.some(item => item.workspaceId === 'ws-c' && item.relativePath === 'work/renamed.ts'))
  const renameCalls = calls.filter(entry => entry.action === 'listDirectory').slice(listCallsBeforeRename)
  assert.deepEqual(renameCalls.map(entry => entry.payload.path), ['work'], '重命名只能局部刷新父目录')

  // 重命名包含打开标签的文件夹：子树与嵌套标签一起迁移。
  const oldFormatId = formatId
  controller.beginRenameInline(nodeC('work/utils'))
  controller.setInlineEditValue('helpers')
  const listCallsBeforeMove = calls.filter(entry => entry.action === 'listDirectory').length
  assert.equal(await controller.confirmInlineEdit(), true)
  await settle()
  const movedFormatId = fileKey('ws-c', 'work/helpers/format.ts')
  assert.equal(stateOf().treeFocusRequest.relativePath, 'work/helpers', '文件夹重命名后应聚焦新文件夹行')
  assert.equal(files.has(oldFormatId), false)
  assert.ok(files.has(movedFormatId))
  assert.equal(stateOf().tabs.find(tab => tab.id === movedFormatId)?.path, 'work/helpers/format.ts')
  assert.equal(managerC.getRawText(movedFormatId) !== null, true)
  assert.equal(nodeC('work/utils'), undefined)
  assert.ok(nodeC('work/helpers'))
  assert.ok(nodeC('work').children.includes(fileKey('ws-c', 'work/helpers')))
  assert.ok(managerC.renameCalls.some(call => call.oldId === oldFormatId && call.newId === movedFormatId))
  const moveCalls = calls.filter(entry => entry.action === 'listDirectory').slice(listCallsBeforeMove)
  assert.deepEqual(moveCalls.map(entry => entry.payload.path), ['work'])

  // 重命名冲突不调用宿主，保留内联错误。
  controller.beginRenameInline(nodeC('notes.txt'))
  controller.setInlineEditValue('work')
  const renameRequestCount = calls.filter(entry => entry.action === 'renameEntry').length
  assert.equal(await controller.confirmInlineEdit(), false)
  assert.equal(stateOf().inlineEdit.error, '当前目录已存在同名项目')
  assert.equal(calls.filter(entry => entry.action === 'renameEntry').length, renameRequestCount)
  controller.cancelInlineEdit()

  // 复制路径 / 相对路径 / 文件管理器显示。
  const copiedPaths = []
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { async writeText(text) { copiedPaths.push(text) } } },
  })
  try {
    assert.equal(await controller.copyNodePath({ workspaceId: 'ws-c', path: 'work' }, true), true)
    assert.equal(copiedPaths.at(-1), 'D:\\work\\gamma\\work', '绝对路径应规范为 Windows 反斜杠')
    assert.equal(await controller.copyNodePath({ workspaceId: 'ws-c', path: 'work' }, false), true)
    assert.equal(copiedPaths.at(-1), 'work')
  } finally {
    delete globalThis.navigator
  }
  assert.ok(stateOf().toasts.at(-1)?.text.includes('已复制路径'))
  assert.equal(stateOf().toasts.at(-1)?.tone, 'success')
  await controller.revealTreeNode({ workspaceId: 'ws-c', path: 'work/notes.txt' })
  assert.equal(calls.at(-1).action, 'revealPath')
  assert.deepEqual(calls.at(-1).payload, { sessionId: 'chat-c', workspaceId: 'ws-c', relativePath: 'work/notes.txt' })
  await controller.revealTreeNode({ workspaceId: 'ws-c', path: '' })
  assert.deepEqual(calls.at(-1).payload, { sessionId: 'chat-c', workspaceId: 'ws-c', relativePath: '' })

  // 在此文件夹/工作区中查找：写入当前工作区路径前缀并聚焦搜索。
  const focusTickBeforeSearchFolder = searchOf().focusTick
  await controller.searchInFolder({ workspaceId: 'ws-c', path: 'work', kind: 'folder' })
  assert.equal(stateOf().view, 'search')
  assert.equal(stateOf().sidebarVisible, true)
  assert.equal(searchOf().include, '')
  assert.equal(searchOf().scopePathPrefix, 'work/')
  assert.equal(searchOf().focusTarget, 'query')
  assert.ok(searchOf().focusTick > focusTickBeforeSearchFolder)
  treeNow = await getTree()
  const scopeLabel = treeNow.byClass('dck-search-scope-label')[0]
  assert.ok(scopeLabel && textOf(scopeLabel).includes('work/'),
    '搜索面板应显示当前文件夹范围')
  const clearScope = treeNow.elements.find(item => item.type === 'button' && textOf(item) === '清除范围')
  assert.ok(clearScope, '结构化范围应可清除')
  clearScope.props.onClick()
  assert.equal(searchOf().scopePathPrefix, '')
  controller.selectView('explorer')
  assert.equal(stateOf().view, 'explorer')
  controller.setSearchField('query', '')
  controller.clearSearchResults()

  // 刷新与折叠：只请求当前工作区根。
  const rootListBeforeRefresh = calls.filter(entry => entry.action === 'listDirectory').length
  await controller.refresh()
  const localRefreshCalls = calls.filter(entry => entry.action === 'listDirectory').slice(rootListBeforeRefresh)
  assert.deepEqual(localRefreshCalls.map(entry => [entry.payload.workspaceId, entry.payload.path]), [['ws-c', '']])
  controller.collapseAll()
  assert.equal(nodeC('').expanded, false)
  assert.equal(nodeC('work').expanded, false)
  assert.equal(nodeC('work/nested'), undefined, '刷新后深层目录缓存按需清空')
  controller.toggleDirectory(fileKey('ws-c', 'work'))
  await settle()

  // 回收站删除：非空/未保存提示、取消保留、确认后关闭受影响标签并局部刷新。
  controller.toggleDirectory(fileKey('ws-c', 'work/helpers'))
  await settle()
  assert.ok(nodeC('work/helpers/format.ts'), '应先加载待删除文件所在目录')

  // 保存中的文件不得重命名，避免旧标签 id 的保存响应无法回写。
  managerC.type(movedFormatId, 'saving before rename\n')
  let releaseRenameSave = null
  saveHold = { promise: new Promise(resolve => { releaseRenameSave = resolve }) }
  const saveBeforeRename = controller.saveTab(movedFormatId)
  await settle()
  assert.equal(stateOf().files[movedFormatId].saving, true)
  controller.beginRenameInline(nodeC('work/helpers/format.ts'))
  controller.setInlineEditValue('format-while-saving.ts')
  const renameRequestsBefore = calls.filter(entry => entry.action === 'renameEntry').length
  assert.equal(await controller.confirmInlineEdit(), false)
  assert.match(stateOf().inlineEdit.error, /正在保存/)
  assert.equal(calls.filter(entry => entry.action === 'renameEntry').length, renameRequestsBefore,
    '保存未完成时不得向宿主发送重命名请求')
  releaseRenameSave()
  assert.equal(await saveBeforeRename, true)
  assert.equal(stateOf().files[movedFormatId].saving, false)
  assert.ok(nodeC('work/helpers/format.ts'), '保存完成前文件应保留旧名称')
  controller.cancelInlineEdit()
  assert.equal(stateOf().inlineEdit, null)
  assert.equal(stateOf().treeFocusRequest.relativePath, 'work/helpers/format.ts',
    '取消内联重命名应把焦点交还原文件行')

  managerC.type(movedFormatId, 'draft before delete\n')
  assert.equal(stateOf().files[movedFormatId].dirty, true)
  await controller.requestDeleteEntry(nodeC('work/helpers/format.ts'))
  assert.equal(stateOf().pendingDelete.kind, 'file')
  assert.equal(stateOf().pendingDelete.trashSupported, true)
  assert.ok(stateOf().pendingDelete.affectedTabIds.includes(movedFormatId))
  assert.equal(stateOf().pendingDelete.dirtyCount, 1)
  treeNow = await getTree()
  let modal = treeNow.elements.find(item => item.props?.role === 'dialog')
  assert.ok(modal, '删除前必须弹出确认框')
  assert.equal(modal.props['aria-modal'], 'true')
  const modalText = textOf(modal)
  assert.ok(modalText.includes('确认删除？'))
  assert.ok(modalText.includes('format.ts'))
  assert.ok(modalText.includes('未保存修改'))
  assert.ok(modalText.includes('系统回收站'))
  let deleteButton = treeNow.elements.find(item => item.type === 'button' && textOf(item) === '移入回收站')
  assert.ok(deleteButton)
  assert.equal(treeNow.elements.find(item => item.props?.className === 'dck-header').props.inert, true)
  const cancelDeleteButton = treeNow.elements.find(item => item.type === 'button' && textOf(item) === '取消')
  cancelDeleteButton.props.onClick()
  assert.equal(stateOf().pendingDelete, null)
  assert.equal(stateOf().treeFocusRequest.relativePath, 'work/helpers/format.ts', '取消删除应聚焦原节点行')
  assert.ok(stateOf().tabs.some(tab => tab.id === movedFormatId), '取消删除后应保留标签与草稿')
  assert.equal(stateOf().files[movedFormatId].dirty, true)
  await controller.requestDeleteEntry(nodeC('work/helpers/format.ts'))
  treeNow = await getTree()
  deleteButton = treeNow.elements.find(item => item.type === 'button' && textOf(item) === '移入回收站')
  const listCallsBeforeDelete = calls.filter(entry => entry.action === 'listDirectory').length
  deleteButton.props.onClick()
  await settle()
  assert.equal(stateOf().pendingDelete, null)
  assert.equal(files.has(movedFormatId), false)
  assert.equal(stateOf().tabs.some(tab => tab.id === movedFormatId), false, '删除后应关闭受影响标签')
  assert.equal(managerC.getRawText(movedFormatId), null)
  assert.equal(nodeC('work/helpers/format.ts'), undefined)
  assert.equal(stateOf().treeFocusRequest.relativePath, 'work/helpers', '删除成功后应聚焦父文件夹行')
  assert.ok(stateOf().toasts.at(-1)?.text.includes('回收站'))
  const deleteCalls = calls.filter(entry => entry.action === 'listDirectory').slice(listCallsBeforeDelete)
  assert.deepEqual(deleteCalls.map(entry => entry.payload.path), ['work/helpers'], '删除只能局部刷新父目录')

  // 非空文件夹且无回收站：明确标红并标注永久删除，确认后才删除。
  fakeTrashSupported = false
  await controller.requestDeleteEntry(nodeC('work/nested'))
  assert.equal(stateOf().pendingDelete.nonEmpty, true)
  assert.equal(stateOf().pendingDelete.entryCount, 1)
  assert.equal(stateOf().pendingDelete.trashSupported, false)
  treeNow = await getTree()
  modal = treeNow.elements.find(item => item.props?.role === 'dialog')
  const permanentText = textOf(modal)
  assert.ok(permanentText.includes('非空文件夹'))
  assert.ok(permanentText.includes('will 永久删除') || permanentText.includes('永久删除，且无法恢复'))
  deleteButton = treeNow.elements.find(item => item.type === 'button' && textOf(item) === '永久删除')
  assert.ok(deleteButton, '无回收站时确认按钮应明确标注永久删除')
  assert.equal(nodeC('work/nested').expanded, false)
  // 目标文件夹当前折叠，确认后仍按路径删除整棵子树。
  const listCallsBeforePermanent = calls.filter(entry => entry.action === 'listDirectory').length
  deleteButton.props.onClick()
  await settle()
  assert.equal(stateOf().pendingDelete, null)
  assert.equal(directories.has(fileKey('ws-c', 'work/nested')), false)
  assert.equal(files.has(fileKey('ws-c', 'work/nested/deep.txt')), false)
  assert.equal(nodeC('work/nested'), undefined)
  assert.ok(stateOf().toasts.at(-1)?.text.includes('永久删除'))
  const permanentCalls = calls.filter(entry => entry.action === 'listDirectory').slice(listCallsBeforePermanent)
  assert.deepEqual(permanentCalls.map(entry => entry.payload.path), ['work'])
  fakeTrashSupported = true

  // 外部工具设置弹层：预设枚举单选与持久化（拒绝任意路径输入）。
  fakeDetectedEditors = [
    { id: 'vscode', label: 'Visual Studio Code', executable: 'C:\\Program Files\\Microsoft VS Code\\Code.exe' },
  ]
  controller.openEditorSettings()
  await settle()
  assert.equal(stateOf().editorSettings.open, true)
  assert.equal(stateOf().editorSettings.loading, false)
  assert.equal(stateOf().editorSettings.detected.length, 1)
  treeNow = await getTree()
  modal = treeNow.elements.find(item => item.props?.role === 'dialog')
  assert.ok(modal)
  const settingsText = textOf(modal)
  assert.ok(settingsText.includes('外部工具设置'))
  assert.ok(settingsText.includes('Visual Studio Code'))
  assert.equal(treeNow.elements.some(item => item.type === 'input' && hasPaneClass(item, 'dck-settings-input')), false, '设置弹层不得包含任意路径输入框')
  const vscodeRadio = treeNow.elements.find(item => item.props?.role === 'radio' && textOf(item).includes('Visual Studio Code') && !textOf(item).includes('Insiders'))
  assert.ok(vscodeRadio, '应提供 VS Code 预设单选项')
  vscodeRadio.props.onClick()
  assert.equal(stateOf().editorSettings.preference, 'vscode')
  assert.equal(storage.get('dsh-codekit.external-editor-pref'), 'vscode')
  assert.ok(stateOf().toasts.at(-1)?.text.includes('已保存'))
  assert.equal(await controller.openExternalEditor({ workspaceId: 'ws-c', path: 'notes.txt' }), true)
  assert.equal(calls.at(-1).action, 'openExternal')
  assert.equal(calls.at(-1).payload.preference, 'vscode')
  assert.equal(calls.at(-1).payload.editorPath, undefined)
  controller.closeEditorSettings()
  assert.equal(stateOf().editorSettings.open, false)
  fakeExternalEditorError = '未检测到可用外部编辑器'
  assert.equal(await controller.openExternalEditor({ workspaceId: 'ws-c', path: 'notes.txt' }), false)
  await settle()
  assert.equal(stateOf().editorSettings.open, true, '外部编辑器缺失时应打开设置弹层')
  assert.match(stateOf().editorSettings.error, /未检测到可用外部编辑器/)
  controller.closeEditorSettings()
  fakeExternalEditorError = null
  controller.setEditorPreference('auto')
  fakeDetectedEditors = []

  // 创建成功但父目录刷新失败时必须明确提示，不能显示为普通成功。
  failNextListDirectory = true
  await controller.beginCreateInline('folder', nodeC('work'))
  controller.setInlineEditValue('refresh-warning-folder')
  assert.equal(await controller.confirmInlineEdit(), true)
  await settle()
  assert.ok(directories.has(fileKey('ws-c', 'work/refresh-warning-folder')))
  assert.equal(nodeC('work/refresh-warning-folder'), undefined, '刷新失败时不应伪造已出现节点')
  assert.ok(stateOf().toasts.at(-1)?.text.includes('目录刷新失败'))
  assert.equal(stateOf().toasts.at(-1)?.tone, 'error')
  treeNow = await getTree()
  const refreshNotice = treeNow.elements.find(item => hasPaneClass(item, 'dck-toast-error'))
  assert.ok(refreshNotice)
  assert.equal(refreshNotice.props.role, 'alert')
  controller.clearFileNotice()

  controller.clearSearchResults()
  controller.closeAllTabs()
  if (stateOf().pendingClose !== null) controller.confirmCloseTabs()
  assert.equal(stateOf().tabs.length, 0)
}

assert.ok(source.includes("require.async('./client.panel.js')"), '入口壳应懒加载 client.panel.js')
assert.ok(source.includes("require('@deepseek-ai/dsh-client-ui-primitives/client')"), '入口壳应优先复用 DSH 原生 primitives')
assert.ok(panelSource.includes('./client.quickopen.js'), 'Quick Open 打分器应按需加载')
assert.ok(panelSource.includes('addEventListener("keydown"'), '快捷键监听应存在')

controller.dispose()
controller.dispose()

// ------------------------------------------------------------ Ctrl+P 交互

// 第二个独立实例：用带 effect/ref 的最小 Hook 运行器验证快捷键真的注册并聚焦输入框。
const keyListeners = new Map()
const storage2 = new Map(storage)
const loadedChunks2 = new Map()
const fakeWindow2 = {
  __ModuleLoader__: { load(spec) { loadedChunks2.set(spec.chunk ?? spec.id, spec) } },
  localStorage: {
    getItem(key) { return storage2.has(key) ? storage2.get(key) : null },
    setItem(key, value) { storage2.set(key, String(value)) },
  },
  addEventListener(type, listener, capture = false) {
    const key = `${type}:${Boolean(capture)}`
    if (!keyListeners.has(key)) keyListeners.set(key, [])
    keyListeners.get(key).push(listener)
  },
  removeEventListener(type, listener, capture = false) {
    const key = `${type}:${Boolean(capture)}`
    const list = keyListeners.get(key) ?? []
    const index = list.indexOf(listener)
    if (index >= 0) list.splice(index, 1)
  },
  innerWidth: 1440,
  innerHeight: 900,
}

let hookState = null
let hookCursor = 0
let pendingEffects = []
const harnessReact = {
  createElement(type, props, ...children) {
    return node(type, props, children)
  },
  Fragment: Symbol.for('fragment'),
  useState(initial) {
    const index = hookCursor++
    if (hookState.hooks[index] === undefined) {
      hookState.hooks[index] = { value: typeof initial === 'function' ? initial() : initial }
    }
    return [hookState.hooks[index].value, value => {
      hookState.hooks[index].value = typeof value === 'function' ? value(hookState.hooks[index].value) : value
    }]
  },
  useRef(initial) {
    const index = hookCursor++
    if (hookState.hooks[index] === undefined) hookState.hooks[index] = { current: initial }
    return hookState.hooks[index]
  },
  useMemo(factory) {
    return factory()
  },
  useEffect(effect, deps) {
    const index = hookCursor++
    const previous = hookState.hooks[index]
    const changed = previous === undefined || deps === undefined || previous.deps === undefined
      || deps.length !== previous.deps.length
      || deps.some((value, i) => !Object.is(value, previous.deps[i]))
    if (!changed) return
    if (typeof previous?.cleanup === 'function') previous.cleanup()
    hookState.hooks[index] = { deps }
    pendingEffects.push({ index, effect })
  },
  useSyncExternalStore(_subscribe, getSnapshot) {
    return getSnapshot()
  },
}

const run2 = new Function(
  'window',
  'document',
  'fetch',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  `${source}\n//# sourceURL=client-keyboard-test.js`,
)
const runPanel2 = new Function(
  'window',
  'document',
  'fetch',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  `${panelSource}\n//# sourceURL=client-panel-keyboard-test.js`,
)
run2(fakeWindow2, fakeDocument, fakeFetch, setTimeout, clearTimeout, setInterval, clearInterval)
runPanel2(fakeWindow2, fakeDocument, fakeFetch, setTimeout, clearTimeout, setInterval, clearInterval)
const shellChunk2 = loadedChunks2.get('@lumiacgn/dsh-codekit')
const panelChunk2 = loadedChunks2.get('client.panel.js')
const fakeEditorRuntime2 = makeFakeEditorRuntime()
const quickOpenChunkRequests = []
const quickOpenRegistrations = []
const quickOpenSource = fs.readFileSync(path.join(packageRoot, 'client.quickopen.js'), 'utf8')
new Function('window', quickOpenSource)({
  __ModuleLoader__: {
    load(registration) {
      quickOpenRegistrations.push(registration)
    },
  },
})
const fakeQuickOpenRuntime = quickOpenRegistrations[0].factory(() => {
  throw new Error('Quick Open 分片不应依赖外部 require')
})
const fakeRequire2 = id => (id === 'react' ? harnessReact : {})
fakeRequire2.async = async specifier => {
  if (specifier === './client.panel.js') {
    return panelChunk2.factory(() => {
      throw new Error('panel 不应直接 require 外部包')
    })
  }
  quickOpenChunkRequests.push(specifier)
  if (specifier === './client.editor.js') return fakeEditorRuntime2
  if (specifier === './client.quickopen.js') return fakeQuickOpenRuntime
  if (specifier === './client.search.js') return builtSearchRuntime
  if (specifier === './client.terminal.js') return fakeTerminalRuntime
  if (specifier === './client.devtools.js') {
    devtoolsChunkRequests.push(specifier)
    return builtDevtoolsRuntime
  }
  throw new Error(`unexpected chunk ${specifier}`)
}
const plugin2 = shellChunk2.factory(fakeRequire2)
const registrations2 = []
const rightTabRegistrations2 = []
let activeDictionary2 = zhDictionary
plugin2.apply({
  effect(callback) { callback(); return () => {} },
  locale: {
    register(_namespace, dictionaries) { activeDictionary2 = dictionaries.zh; return () => {} },
    getLocale() { return { active: 'zh', locales: [], revision: 0 } },
    bind() {
      return (key, params) => {
        const template = activeDictionary2[key] ?? key
        return params === undefined ? template : template.replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''))
      }
    },
    subscribe() { return () => {} },
  },
  sidebarRightTabs: {
    register(definition) { rightTabRegistrations2.push(definition); return () => {} },
  },
  uiSession: fakeCtx.uiSession,
  sessions: fakeCtx.sessions,
  conversation: fakeCtx.conversation,
  slots: {
    inject(_name, callback) { callback(); return () => {} },
    register(options, Component) { registrations2.push({ options, Component }); return () => {} },
  },
})
const main2 = registrations2.find(item => item.options.name === 'sidebar.right.pane.tab')
const face2 = main2.options.inject()
const panelRuntime2 = await face2.codekitLoader.ensure()
const controller2 = panelRuntime2.controller
const renderCodekit2 = () => {
  const out = panelRuntime2.CodekitPanel({ codekit: controller2, codekitLocale: face2.codekitLoader.locale })
  return typeof out?.type === 'function' ? out.type({ ...out.props, children: out.children }) : out
}
const stateOf2 = controller2.getState
activeSessionWorkspaceId = 'ws-a'
await controller2.boot()
assert.equal(stateOf2().workspace.id, 'ws-a')
await controller2.openFile(indexNode)
const manager2 = controller2.getEditorManager()
assert.equal(manager2.locale, 'zh', '应按 DSH LocaleSnapshot.active 初始化编辑器语言')
manager2.type(fileKey('ws-a', 'src/index.js'), 'saved by shortcut\n')
assert.equal(controller2.getState().files[fileKey('ws-a', 'src/index.js')].dirty, true)

hookState = { hooks: [] }
hookCursor = 0
pendingEffects = []
const rendered = renderCodekit2()
const refAssignments = []
const assignRefs = value => {
  if (value === null || value === undefined || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) assignRefs(item)
    return
  }
  if (typeof value.type === 'string' && value.props?.ref !== null && typeof value.props?.ref === 'object') {
    refAssignments.push({ ref: value.props.ref, className: String(value.props.className ?? '') })
  }
  if (Array.isArray(value.children)) {
    for (const child of value.children) assignRefs(child)
  }
}
assignRefs(rendered)
const rootAssignment = refAssignments.find(item => item.className.split(/\s+/u).includes('dck-root'))
assert.ok(rootAssignment, '快捷键需要面板根节点 ref 来判断可见性')
const focusLog = []
const quickInputMock = {
  tagName: 'INPUT',
  isContentEditable: false,
  focus() { focusLog.push('focus') },
  select() { focusLog.push('select') },
}
const rootMock = {
  isConnected: true,
  getClientRects() { return [{}] },
  contains(node) { return node === quickInputMock },
}
rootAssignment.ref.current = rootMock
for (const { index, effect } of pendingEffects) {
  const cleanup = effect()
  hookState.hooks[index].cleanup = cleanup
}
const keydownHandlers = [...(keyListeners.get('keydown:true') ?? [])]
assert.equal(keydownHandlers.length, 1, '快捷键应注册一个 window 捕获阶段 keydown 监听')
await Promise.resolve()
await Promise.resolve()
assert.ok(calls.some(entry => entry.action === 'pathIndex' && entry.payload.includeFiles === false), 'CodeKit 打开时应预取宿主缓存并启动后台重建')
assert.equal(stateOf2().pathIndex.files.length, 0, '未打开 Quick Open 时客户端不应常驻完整索引数组')

const findPaletteNode = tree => {
  let found = null
  const visit = value => {
    if (found !== null || value === null || value === undefined || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (typeof value.type === 'function' && (value.type.name === 'QuickOpenPalette' || (typeof value.props?.loadRuntime === 'function' && value.props?.inputRef !== undefined))) {
      found = value
      return
    }
    for (const child of value.children ?? []) visit(child)
  }
  visit(tree)
  return found
}

let prevented = false
keydownHandlers[0]({
  ctrlKey: false, metaKey: false, altKey: true, shiftKey: false, code: 'KeyP', key: 'p',
  target: { tagName: 'BODY' },
  preventDefault() { prevented = true },
})
assert.equal(prevented, true, 'Alt+P 应打开 Quick Open 并阻止默认行为')
assert.equal(focusLog.length, 0, 'Alt+P 应先打开悬浮面板，由面板挂载后聚焦输入框')
hookCursor = 0
pendingEffects = []
let treeWithPalette = renderCodekit2()
let paletteNode = findPaletteNode(treeWithPalette)
assert.ok(paletteNode, 'Alt+P 应渲染 QuickOpenPalette')
const findQuickTrigger = tree => {
  let found = null
  const visit = value => {
    if (found !== null || value === null || value === undefined || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (value.type === 'button' && String(value.props?.className ?? '').split(/\s+/u).includes('dck-quick')) {
      found = value
      return
    }
    for (const child of value.children ?? []) visit(child)
  }
  visit(tree)
  return found
}
const triggerWhileOpen = findQuickTrigger(treeWithPalette)
assert.equal(triggerWhileOpen.props['aria-expanded'], true)
{
  let inertHeader = false
  let inertBody = false
  const visit = value => {
    if (value === null || value === undefined || typeof value !== 'object') return
    if (Array.isArray(value)) { for (const item of value) visit(item); return }
    const classes = String(value.props?.className ?? '').split(/\s+/u)
    if (classes.includes('dck-header') && value.props.inert === true) inertHeader = true
    if (classes.includes('dck-body') && value.props.inert === true) inertBody = true
    for (const child of value.children ?? []) visit(child)
  }
  visit(treeWithPalette)
  assert.equal(inertHeader && inertBody, true, 'Quick Open 打开时背景标题栏与主体应 inert')
}
paletteNode.props.inputRef.current = quickInputMock

prevented = false
focusLog.length = 0
keydownHandlers[0]({
  ctrlKey: false, metaKey: false, altKey: true, shiftKey: false, code: 'KeyP', key: 'p',
  target: { tagName: 'BODY' },
  preventDefault() { prevented = true },
})
assert.equal(prevented, true, '面板已打开时 Alt+P 应保持打开并聚焦输入框')
assert.deepEqual(focusLog, ['focus', 'select'])

prevented = false
focusLog.length = 0
keydownHandlers[0]({
  ctrlKey: false, metaKey: false, altKey: true, shiftKey: false, code: 'KeyP', key: 'p',
  target: { tagName: 'INPUT' },
  preventDefault() { prevented = true },
})
assert.equal(prevented, false, '焦点在 CodeKit 之外的输入框时不应抢占 Alt+P')
assert.equal(focusLog.length, 0)

const originalGetClientRects = rootMock.getClientRects
rootMock.getClientRects = () => []
prevented = false
focusLog.length = 0
keydownHandlers[0]({
  ctrlKey: false, metaKey: false, altKey: true, shiftKey: false, code: 'KeyP', key: 'p',
  target: { tagName: 'BODY' },
  preventDefault() { prevented = true },
})
assert.equal(prevented, false, '面板隐藏时不应响应 Alt+P')
assert.equal(focusLog.length, 0)
rootMock.getClientRects = originalGetClientRects

prevented = false
focusLog.length = 0
keydownHandlers[0]({
  ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, key: 'p',
  target: { tagName: 'BODY' },
  preventDefault() { prevented = true },
})
assert.equal(prevented, false, '单独的 P 键不应触发快速定位')
assert.equal(focusLog.length, 0)

prevented = false
focusLog.length = 0
keydownHandlers[0]({
  ctrlKey: false, metaKey: false, altKey: true, shiftKey: false, code: 'KeyP', key: 'P',
  target: { tagName: 'BODY' },
  preventDefault() { prevented = true },
})
assert.equal(prevented, true, 'Alt+P（大写）也应生效')
assert.deepEqual(focusLog, ['focus', 'select'])

paletteNode.props.onClose()
hookCursor = 0
pendingEffects = []
treeWithPalette = renderCodekit2()
assert.equal(findPaletteNode(treeWithPalette), null, '关闭后应卸载 QuickOpenPalette')
const triggerClosed = findQuickTrigger(treeWithPalette)
assert.equal(triggerClosed.props['aria-expanded'], false)
triggerClosed.props.onClick()
hookCursor = 0
pendingEffects = []
treeWithPalette = renderCodekit2()
paletteNode = findPaletteNode(treeWithPalette)
assert.ok(paletteNode, '点击顶部快速搜索框应打开 QuickOpenPalette')
paletteNode.props.onClose()
hookCursor = 0
pendingEffects = []
renderCodekit2()

prevented = false
focusLog.length = 0
const savesBeforeShortcut = calls.filter(entry => entry.action === 'saveFile').length
keydownHandlers[0]({
  ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: 's',
  target: { tagName: 'BODY' },
  preventDefault() { prevented = true },
})
assert.equal(prevented, true, 'Ctrl+S 应阻止浏览器保存网页')
await new Promise(resolve => setTimeout(resolve, 25))
assert.equal(stateOf2().files[fileKey('ws-a', 'src/index.js')].dirty, false, 'Ctrl+S 应触发保存并清除未保存状态')
assert.equal(calls.filter(entry => entry.action === 'saveFile').length, savesBeforeShortcut + 1)
assert.equal(calls.at(-1).action, 'saveFile')
assert.equal(calls.at(-1).payload.text, 'saved by shortcut\n')

// 单独渲染 QuickOpenPalette，验证按需分片、防抖、结果高亮、键盘、鼠标与行号提交。
pathIndexData = {
  ...pathIndexData,
  revision: 8,
  files: [...pathIndexData.files, fakeIndexEntry('cfg/other/main-local.php')],
  stats: { ...pathIndexData.stats, total: pathIndexData.files.length + 1 },
}
const paletteProps = {
  ...paletteNode.props,
  state: stateOf2(),
  inputRef: { current: null },
  onClose() { paletteProps.closeCount += 1 },
  closeCount: 0,
}
const paletteFocusLog = []
const paletteInputMock = {
  tagName: 'INPUT',
  isContentEditable: false,
  tabIndex: 0,
  focus() {
    paletteFocusLog.push('input-focus')
    fakeDocument.activeElement = this
  },
  select() { paletteFocusLog.push('input-select') },
}
const palettePreviousFocus = {
  isConnected: true,
  focus() {
    paletteFocusLog.push('previous-focus')
    fakeDocument.activeElement = this
  },
}
paletteProps.inputRef.current = paletteInputMock
paletteProps.returnFocusRef = { current: palettePreviousFocus }
fakeDocument.activeElement = palettePreviousFocus
const quickRequestsBeforePalette = quickOpenChunkRequests.length
const pathIndexRequestsBeforePalette = pathIndexRequests
const mainHookStateForLater = hookState
hookState = { hooks: [] }
hookCursor = 0
pendingEffects = []
const beginPaletteRender = () => {
  paletteProps.state = stateOf2()
  hookCursor = 0
  pendingEffects = []
  return paletteNode.type(paletteProps)
}
const flushPaletteEffects = () => {
  const effects = pendingEffects
  pendingEffects = []
  for (const { index, effect } of effects) {
    const cleanup = effect()
    hookState.hooks[index].cleanup = cleanup
  }
}
const paletteElements = paletteTree => {
  const elements = []
  walk(paletteTree, item => elements.push(item))
  return elements
}
const paletteClass = (tree, name) => paletteElements(tree).filter(item => typeof item.props?.className === 'string' && item.props.className.split(/\s+/u).includes(name))
let paletteTree = beginPaletteRender()
flushPaletteEffects()
await Promise.resolve()
await Promise.resolve()
assert.equal(paletteClass(paletteTree, 'dck-quick-panel')[0].props['aria-modal'], 'true', 'Quick Open 面板应声明模态语义')
assert.deepEqual(paletteFocusLog, ['input-focus', 'input-select'], '面板挂载后应聚焦并全选输入框')
assert.equal(fakeDocument.activeElement, paletteInputMock)
assert.equal(quickOpenChunkRequests.length, quickRequestsBeforePalette + 1)
assert.equal(quickOpenChunkRequests.at(-1), './client.quickopen.js', '首次打开面板才加载 Quick Open 分片')
await new Promise(resolve => setTimeout(resolve, 20))
assert.equal(pathIndexRequests, pathIndexRequestsBeforePalette + 1, '面板挂载后应读取路径索引')
paletteTree = beginPaletteRender()
flushPaletteEffects()
paletteTree = beginPaletteRender()
flushPaletteEffects()
assert.ok(textOf(paletteTree).includes('README.md'), '空输入应渲染当前工作区 MRU 结果')
assert.ok(paletteClass(paletteTree, 'dck-quick-result-badge').length > 0, 'MRU 结果应带 recently opened 标记')
assert.ok(textOf(paletteTree).includes('索引就绪'), '页脚应显示索引状态')
assert.ok(paletteClass(paletteTree, 'dck-quick-result').length <= 50, 'UI 只渲染最多 50 条')
assert.equal(paletteClass(paletteTree, 'dck-ficon').length > 0, true, '结果应显示文件类型图标')

let paletteInput = paletteClass(paletteTree, 'dck-quick-input')[0]
paletteInput.props.onChange({ target: { value: 'mlphp' } })
paletteTree = beginPaletteRender()
flushPaletteEffects()
await new Promise(resolve => setTimeout(resolve, 55))
paletteTree = beginPaletteRender()
flushPaletteEffects()
paletteTree = beginPaletteRender()
flushPaletteEffects()
assert.ok(textOf(paletteTree).includes('common/config/main-local.php'), '输入后应显示模糊匹配结果')
assert.ok(paletteClass(paletteTree, 'dck-quick-match').length > 0, '命中字符应使用高亮标记')

paletteInput = paletteClass(paletteTree, 'dck-quick-input')[0]
paletteInput.props.onKeyDown({ key: 'ArrowDown', preventDefault() {} })
paletteTree = beginPaletteRender()
flushPaletteEffects()
let paletteResults = paletteClass(paletteTree, 'dck-quick-result')
assert.equal(paletteResults.filter(item => item.props['aria-selected'] === true).length, 1)
assert.equal(paletteResults.findIndex(item => item.props['aria-selected'] === true), 1, 'ArrowDown 应移动活动项')
paletteInput.props.onKeyDown({ key: 'ArrowUp', preventDefault() {} })
paletteTree = beginPaletteRender()
flushPaletteEffects()
paletteResults = paletteClass(paletteTree, 'dck-quick-result')
assert.equal(paletteResults.findIndex(item => item.props['aria-selected'] === true), 0, 'ArrowUp 应移回上一项')

paletteInput = paletteClass(paletteTree, 'dck-quick-input')[0]
paletteInput.props.onChange({ target: { value: 'nested.ts:2' } })
paletteTree = beginPaletteRender()
flushPaletteEffects()
await new Promise(resolve => setTimeout(resolve, 55))
paletteTree = beginPaletteRender()
flushPaletteEffects()
paletteTree = beginPaletteRender()
flushPaletteEffects()
assert.ok(textOf(paletteTree).includes('Enter'), '页脚应提供键盘操作提示')
assert.ok(textOf(paletteTree).includes('回车打开并跳转到第 2 行'), '文件名:行号 应显示即将跳转的行号提示')
paletteInput = paletteClass(paletteTree, 'dck-quick-input')[0]
let imePrevented = false
paletteInput.props.onKeyDown({ key: 'Enter', isComposing: true, preventDefault() { imePrevented = true } })
assert.equal(imePrevented, false, '输入法组合期间 Enter 不应触发打开')
assert.equal(paletteProps.closeCount, 0, '输入法组合期间面板不应关闭')
paletteInput.props.onKeyDown({ key: 'Enter', preventDefault() {} })
await new Promise(resolve => setTimeout(resolve, 25))
assert.equal(paletteProps.closeCount, 1, '回车打开文件后应关闭面板')
assert.equal(stateOf2().activeTabId, fileKey('ws-a', 'src/deep/nested.ts'))
assert.equal(manager2.revealCalls.at(-1).id, fileKey('ws-a', 'src/deep/nested.ts'))
assert.equal(manager2.revealCalls.at(-1).line, 2, 'file:line 回车后应跳转到指定行')

paletteTree = beginPaletteRender()
flushPaletteEffects()
paletteInput = paletteClass(paletteTree, 'dck-quick-input')[0]
paletteInput.props.onChange({ target: { value: 'README.md' } })
paletteTree = beginPaletteRender()
flushPaletteEffects()
await new Promise(resolve => setTimeout(resolve, 55))
paletteTree = beginPaletteRender()
flushPaletteEffects()
paletteTree = beginPaletteRender()
flushPaletteEffects()
paletteResults = paletteClass(paletteTree, 'dck-quick-result')
assert.ok(paletteResults.length > 0)
let paletteMouseDownPrevented = false
paletteResults[0].props.onMouseDown({ preventDefault() { paletteMouseDownPrevented = true } })
assert.equal(paletteMouseDownPrevented, true, '点击结果时不应把焦点移出输入框')
paletteResults[0].props.onClick()
await new Promise(resolve => setTimeout(resolve, 25))
assert.equal(stateOf2().activeTabId, fileKey('ws-a', 'README.md'), '点击结果应打开对应文件')
assert.equal(paletteProps.closeCount, 2)

paletteTree = beginPaletteRender()
flushPaletteEffects()
const refreshButtons = paletteClass(paletteTree, 'dck-quick-refresh')
assert.equal(refreshButtons.length, 1, '面板应提供手动刷新索引图标')
const refreshRequestsBeforeClick = pathIndexRefreshRequests
const refreshResult = refreshButtons[0].props.onClick()
void refreshResult
await new Promise(resolve => setTimeout(resolve, 25))
assert.equal(pathIndexRefreshRequests, refreshRequestsBeforeClick + 1, '点击刷新应调用手动重建接口')

// Tab 焦点只应在输入框与刷新按钮之间循环，ESC 可在面板任意控件上关闭。
const refreshFocusMock = {
  tabIndex: 0,
  focus() {
    paletteFocusLog.push('refresh-focus')
    fakeDocument.activeElement = this
  },
}
const palettePanel = paletteClass(paletteTree, 'dck-quick-panel')[0]
assert.ok(palettePanel && typeof palettePanel.props.onKeyDown === 'function')
const sendPanelKey = (key, shiftKey = false) => {
  let panelPrevented = false
  palettePanel.props.onKeyDown({
    key,
    shiftKey,
    currentTarget: { querySelectorAll: () => [paletteInputMock, refreshFocusMock] },
    preventDefault() { panelPrevented = true },
  })
  return panelPrevented
}
fakeDocument.activeElement = paletteInputMock
assert.equal(sendPanelKey('Tab'), true)
assert.equal(fakeDocument.activeElement, refreshFocusMock, 'Tab 应从输入框移到刷新按钮')
assert.equal(sendPanelKey('Tab'), true)
assert.equal(fakeDocument.activeElement, paletteInputMock, 'Tab 应从刷新按钮循环回输入框')
assert.equal(sendPanelKey('Tab', true), true)
assert.equal(fakeDocument.activeElement, refreshFocusMock, 'Shift+Tab 应反向循环')
const closeCountBeforeEscape = paletteProps.closeCount
assert.equal(sendPanelKey('Escape'), true)
assert.equal(paletteProps.closeCount, closeCountBeforeEscape + 1, '面板控件聚焦时 Esc 也应关闭')

// :line 直接在当前活动文件内跳转。
paletteTree = beginPaletteRender()
flushPaletteEffects()
paletteInput = paletteClass(paletteTree, 'dck-quick-input')[0]
paletteInput.props.onChange({ target: { value: ':3' } })
paletteTree = beginPaletteRender()
flushPaletteEffects()
await new Promise(resolve => setTimeout(resolve, 55))
paletteTree = beginPaletteRender()
flushPaletteEffects()
paletteTree = beginPaletteRender()
flushPaletteEffects()
assert.ok(textOf(paletteTree).includes('回车跳转到当前文件第 3 行'), ':行号 模式应显示当前文件跳转提示')
paletteInput = paletteClass(paletteTree, 'dck-quick-input')[0]
const closeCountBeforeLineJump = paletteProps.closeCount
paletteInput.props.onKeyDown({ key: 'Enter', preventDefault() {} })
assert.equal(paletteProps.closeCount, closeCountBeforeLineJump + 1, ':行号 回车后应关闭面板')
assert.equal(manager2.revealCalls.at(-1).id, fileKey('ws-a', 'README.md'))
assert.equal(manager2.revealCalls.at(-1).line, 3, ':行号 应在当前活动文件内定位，不重新打开文件')

for (const hook of hookState.hooks) {
  if (typeof hook.cleanup === 'function') hook.cleanup()
}
assert.equal(paletteFocusLog.at(-1), 'previous-focus', '面板关闭后应归还触发元素焦点')
assert.equal(fakeDocument.activeElement, palettePreviousFocus)
hookState = mainHookStateForLater

manager2.type(fileKey('ws-a', 'src/index.js'), 'unsaved while dialog opens\n')
controller2.closeTab(fileKey('ws-a', 'src/index.js'))
assert.notEqual(stateOf2().pendingClose, null)
hookCursor = 0
pendingEffects = []
const modalTree = renderCodekit2()
const savesBeforeModal = calls.filter(entry => entry.action === 'saveFile').length
prevented = false
focusLog.length = 0
keydownHandlers[0]({
  ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: 's',
  target: { tagName: 'BODY' },
  preventDefault() { prevented = true },
})
assert.equal(prevented, true, '确认框打开时 Ctrl+S 不应落到浏览器默认行为')
await new Promise(resolve => setTimeout(resolve, 15))
assert.equal(calls.filter(entry => entry.action === 'saveFile').length, savesBeforeModal, '确认框打开时不应保存')
assert.equal(stateOf2().files[fileKey('ws-a', 'src/index.js')].dirty, true)
assert.equal(focusLog.length, 0)

// 单独执行确认框组件，验证模态焦点陷阱、初始焦点和取消后的焦点归还。
let modalNode = null
const findModalNode = value => {
  if (value === null || value === undefined || modalNode !== null) return
  if (Array.isArray(value)) {
    for (const item of value) findModalNode(item)
    return
  }
  if (typeof value !== 'object') return
  if (typeof value.type === 'function' && (value.type.name === 'UnsavedCloseDialog' || (value.props?.pending !== undefined && value.props?.tabs !== undefined && value.props?.files !== undefined))) {
    modalNode = value
    return
  }
  for (const child of value.children ?? []) findModalNode(child)
}
findModalNode(modalTree)
assert.ok(modalNode, '存在未保存标签时应挂载确认框')

const focusTrapLog = []
const previousFocusMock = {
  isConnected: true,
  focus() {
    focusTrapLog.push('previous')
    fakeDocument.activeElement = this
  },
}
const cancelFocusMock = {
  isConnected: true,
  focus() {
    focusTrapLog.push('cancel')
    fakeDocument.activeElement = this
  },
}
const discardFocusMock = {
  isConnected: true,
  focus() {
    focusTrapLog.push('discard')
    fakeDocument.activeElement = this
  },
}
fakeDocument.activeElement = previousFocusMock
const modalKeyListenersBefore = (keyListeners.get('keydown:true') ?? []).length
hookState = { hooks: [] }
hookCursor = 0
pendingEffects = []
const renderDialogWithHooks = node => {
  const out = node.type({ ...node.props, children: node.children })
  if (out !== null && typeof out === 'object' && typeof out.type === 'function') {
    return renderDialogWithHooks(out)
  }
  return out
}
const dialogTree = renderDialogWithHooks(modalNode)
let modalRef = null
let discardButtonNode = null
const visitDialog = value => {
  if (value === null || value === undefined || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) visitDialog(item)
    return
  }
  if (value.props?.ref !== null && typeof value.props?.ref === 'object') {
    if (String(value.props.className ?? '').split(/\s+/u).includes('dck-modal')) modalRef = value.props.ref
  }
  if (value.type === 'button' && textOf(value) === '不保存并关闭') discardButtonNode = value
  for (const child of value.children ?? []) visitDialog(child)
}
visitDialog(dialogTree)
assert.ok(modalRef && discardButtonNode, '确认框应暴露模态和丢弃节点')
assert.equal(discardButtonNode.props.disabled, false, '普通未保存确认允许丢弃')
const modalMock = {
  querySelector(selector) {
    return selector === '[data-modal-autofocus]' ? cancelFocusMock : null
  },
  querySelectorAll() {
    return [cancelFocusMock, discardFocusMock]
  },
  contains(node) {
    return node === cancelFocusMock || node === discardFocusMock
  },
}
modalRef.current = modalMock
for (const { index, effect } of pendingEffects) {
  const cleanup = effect()
  hookState.hooks[index].cleanup = cleanup
}
assert.deepEqual(focusTrapLog, ['cancel'], '确认框挂载后应把初始焦点放在取消按钮')
assert.equal(fakeDocument.activeElement, cancelFocusMock)
const modalKeydownHandlers = (keyListeners.get('keydown:true') ?? []).slice(modalKeyListenersBefore)
assert.equal(modalKeydownHandlers.length, 1, '确认框应注册一个键盘处理函数')
const sendModalKey = (key, shiftKey = false) => {
  let modalPrevented = false
  modalKeydownHandlers[0]({ key, shiftKey, preventDefault() { modalPrevented = true } })
  return modalPrevented
}
assert.equal(sendModalKey('Tab'), false, '模态内部非边界 Tab 交给浏览器自然流转')
fakeDocument.activeElement = discardFocusMock
assert.equal(sendModalKey('Tab'), true)
assert.equal(fakeDocument.activeElement, cancelFocusMock, 'Tab 到末尾应循环回取消按钮')
assert.equal(sendModalKey('Tab', true), true)
assert.equal(fakeDocument.activeElement, discardFocusMock, 'Shift+Tab 应反向循环')
fakeDocument.activeElement = previousFocusMock
assert.equal(sendModalKey('Tab'), true)
assert.equal(fakeDocument.activeElement, cancelFocusMock, '焦点意外落在背景时应拉回确认框')
fakeDocument.activeElement = previousFocusMock
assert.equal(sendModalKey('Tab', true), true)
assert.equal(fakeDocument.activeElement, discardFocusMock, 'Shift+Tab 从背景进入时应落在最后一个模态按钮')
assert.equal(sendModalKey('Escape'), true)
assert.equal(stateOf2().pendingClose, null, 'Escape 应取消关闭')
for (const hook of hookState.hooks) {
  if (typeof hook.cleanup === 'function') hook.cleanup()
}
assert.equal(focusTrapLog.at(-1), 'previous', '取消确认后应把焦点还给触发元素')
assert.equal(fakeDocument.activeElement, previousFocusMock)
assert.equal((keyListeners.get('keydown:true') ?? []).length, modalKeyListenersBefore, '确认框卸载应移除键盘监听')

// ------------------------------------------------------------ 搜索快捷键、聚焦与替换确认框

hookState = mainHookStateForLater
hookCursor = 0
pendingEffects = []
const renderMain2 = () => {
  hookCursor = 0
  pendingEffects = []
  const tree = renderCodekit2()
  return { tree, effects: pendingEffects }
}
const flushMainEffects = effects => {
  for (const { index, effect } of effects) {
    const cleanup = effect()
    hookState.hooks[index].cleanup = cleanup
  }
}
const searchFocusLog = []
const searchInputMock = {
  tagName: 'INPUT',
  isContentEditable: false,
  focus() {
    searchFocusLog.push('search-focus')
    fakeDocument.activeElement = this
  },
  select() { searchFocusLog.push('search-select') },
}
const replaceInputMock = {
  tagName: 'INPUT',
  isContentEditable: false,
  focus() {
    searchFocusLog.push('replace-focus')
    fakeDocument.activeElement = this
  },
  select() { searchFocusLog.push('replace-select') },
}
const wireSearchInputs = tree => {
  const paneNode = findComponent(tree, 'SearchPane')
  assert.ok(paneNode, '搜索视图应渲染 SearchPane')
  paneNode.props.searchInputRef.current = searchInputMock
  paneNode.props.replaceInputRef.current = replaceInputMock
  return paneNode
}
const sendSearchShortcut = (key, options = {}) => {
  let shortcutPrevented = false
  keydownHandlers[0]({
    ctrlKey: options.ctrlKey ?? true,
    metaKey: options.metaKey ?? false,
    altKey: false,
    shiftKey: options.shiftKey ?? true,
    key,
    target: options.target ?? { tagName: 'BODY' },
    preventDefault() { shortcutPrevented = true },
  })
  return shortcutPrevented
}

let searchMainRender = renderMain2()
flushMainEffects(searchMainRender.effects)
const workspace2 = fakeEditorRuntime2.workspaces.at(-1)
assert.ok(workspace2, '第二个控制器应创建编辑器工作区')
assert.equal(workspace2, fakeEditorRuntime2.workspaces[0])
workspace2.selectedText = 'needle'
assert.equal(manager2.getSelectedText(), 'needle', '应能取得当前编辑器选中的文本')

const focusTickBeforeF = stateOf2().search.focusTick
assert.equal(sendSearchShortcut('F'), true, 'Ctrl+Shift+F 应阻止浏览器默认行为')
assert.equal(stateOf2().view, 'search', 'Ctrl+Shift+F 应切换到搜索视图')
assert.equal(stateOf2().sidebarVisible, true)
assert.equal(stateOf2().search.query, 'needle', '编辑器选中的文本应自动填入搜索框')
assert.equal(stateOf2().search.showReplace, false)
assert.equal(stateOf2().search.focusTarget, 'query')
assert.equal(stateOf2().search.focusTick, focusTickBeforeF + 1)
assert.equal(stateOf2().search.status, 'searching', '填入选中文本后应启动搜索')
searchMainRender = renderMain2()
wireSearchInputs(searchMainRender.tree)
flushMainEffects(searchMainRender.effects)
assert.deepEqual(searchFocusLog, ['search-focus', 'search-select'], '搜索框挂载或聚焦后应聚焦并选中已有搜索词')
assert.equal(fakeDocument.activeElement, searchInputMock)

controller2.clearSearchResults()
assert.equal(stateOf2().search.status, 'idle')
searchFocusLog.length = 0
const focusTickBeforeH = stateOf2().search.focusTick
assert.equal(sendSearchShortcut('h'), true, 'Ctrl+Shift+H 应阻止浏览器默认行为')
assert.equal(stateOf2().view, 'search')
assert.equal(stateOf2().search.showReplace, true, 'Ctrl+Shift+H 应展开替换框')
assert.equal(stateOf2().search.focusTarget, 'replace')
assert.equal(stateOf2().search.focusTick, focusTickBeforeH + 1)
searchMainRender = renderMain2()
wireSearchInputs(searchMainRender.tree)
flushMainEffects(searchMainRender.effects)
assert.deepEqual(searchFocusLog, ['replace-focus'], '替换快捷键应聚焦替换输入框且不选中搜索词')
assert.equal(fakeDocument.activeElement, replaceInputMock)

workspace2.selectedText = ''
searchFocusLog.length = 0
const focusTickWithoutSelection = stateOf2().search.focusTick
assert.equal(sendSearchShortcut('f'), true)
assert.equal(stateOf2().search.query, 'needle', '没有选中文本时应保留原有搜索词')
assert.equal(stateOf2().search.focusTarget, 'query')
assert.equal(stateOf2().search.focusTick, focusTickWithoutSelection + 1)
searchMainRender = renderMain2()
wireSearchInputs(searchMainRender.tree)
flushMainEffects(searchMainRender.effects)
assert.deepEqual(searchFocusLog, ['search-focus', 'search-select'])

searchFocusLog.length = 0
const focusTickBeforeExternal = stateOf2().search.focusTick
assert.equal(sendSearchShortcut('f', { target: { tagName: 'INPUT' } }), false, '焦点在 CodeKit 之外的输入框时不应抢占搜索快捷键')
assert.equal(stateOf2().search.focusTick, focusTickBeforeExternal)
assert.equal(searchFocusLog.length, 0)

const originalRootContains = rootMock.contains
rootMock.contains = node => node === quickInputMock || node === searchInputMock
const focusTickInsideRoot = stateOf2().search.focusTick
assert.equal(sendSearchShortcut('f', { target: searchInputMock }), true, 'CodeKit 搜索框内的 Ctrl+Shift+F 应重新聚焦搜索')
assert.equal(stateOf2().search.focusTick, focusTickInsideRoot + 1)
searchMainRender = renderMain2()
wireSearchInputs(searchMainRender.tree)
flushMainEffects(searchMainRender.effects)
assert.deepEqual(searchFocusLog, ['search-focus', 'search-select'])
searchFocusLog.length = 0
workspace2.selectedText = 'REPLACEMENT'
const inPaneTarget = {
  ...searchInputMock,
  closest(selector) { return selector === '.dck-search-pane' ? {} : null },
}
rootMock.contains = node => node === quickInputMock || node === searchInputMock || node === inPaneTarget
const focusTickInPane = stateOf2().search.focusTick
assert.equal(sendSearchShortcut('f', { target: inPaneTarget }), true)
assert.equal(stateOf2().search.query, 'needle', '焦点已在搜索面板时不应使用编辑器旧选区覆盖搜索词')
assert.equal(stateOf2().search.focusTick, focusTickInPane + 1)
searchMainRender = renderMain2()
wireSearchInputs(searchMainRender.tree)
flushMainEffects(searchMainRender.effects)
assert.deepEqual(searchFocusLog, ['search-focus', 'search-select'])
rootMock.contains = originalRootContains

// 全部替换确认框：模态语义、焦点陷阱、执行期间保持打开，并阻止快捷键穿透。
controller2.setSearchField('query', 'needle')
controller2.setSearchField('replacement', 'pin')
await controller2.runSearch()
assert.equal(stateOf2().search.totalMatches, 3)
assert.equal(stateOf2().search.totalFiles, 2)
await controller2.requestReplaceAll()
assert.deepEqual(stateOf2().search.confirmReplaceAll, { files: 2, matches: 3 })
const mainSearchState = hookState
searchMainRender = renderMain2()
flushMainEffects(searchMainRender.effects)
let replaceDialogNode = findComponent(searchMainRender.tree, 'ReplaceConfirmDialog')
assert.ok(replaceDialogNode, '全部替换确认框应挂载在 CodekitPanel 中')
{
  const nativeElements = []
  collectNative(searchMainRender.tree, nativeElements)
  const header = nativeElements.find(item => item.props?.className === 'dck-header')
  const body = nativeElements.find(item => item.props?.className === 'dck-body')
  assert.equal(header.props.inert, true)
  assert.equal(body.props.inert, true)
}
assert.equal(replaceDialogNode.props.confirm.files, 2)
assert.equal(replaceDialogNode.props.confirm.matches, 3)
assert.equal(replaceDialogNode.props.replacing, false)

const replaceDialogPreviousFocus = {
  isConnected: true,
  focus() { fakeDocument.activeElement = this },
}
const replaceDialogFocusLog = []
const replaceCancelFocusMock = {
  isConnected: true,
  focus() {
    replaceDialogFocusLog.push('cancel')
    fakeDocument.activeElement = this
  },
}
const replaceConfirmFocusMock = {
  isConnected: true,
  focus() {
    replaceDialogFocusLog.push('confirm')
    fakeDocument.activeElement = this
  },
}
fakeDocument.activeElement = replaceDialogPreviousFocus
const replaceDialogKeyListenersBefore = (keyListeners.get('keydown:true') ?? []).length
hookState = { hooks: [] }
hookCursor = 0
pendingEffects = []
const replaceDialogTree = renderDialogWithHooks(replaceDialogNode)
let replaceModalRef = null
let replaceConfirmButton = null
const visitReplaceDialog = value => {
  if (value === null || value === undefined || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) visitReplaceDialog(item)
    return
  }
  if (value.props?.ref !== null && typeof value.props?.ref === 'object') {
    if (String(value.props.className ?? '').split(/\s+/u).includes('dck-modal')) replaceModalRef = value.props.ref
  }
  if (value.type === 'button' && textOf(value) === '全部替换') replaceConfirmButton = value
  for (const child of value.children ?? []) visitReplaceDialog(child)
}
visitReplaceDialog(replaceDialogTree)
assert.ok(replaceModalRef && replaceConfirmButton, '确认框应暴露模态与确认节点')
replaceModalRef.current = {
  querySelector(selector) { return selector === '[data-modal-autofocus]' ? replaceCancelFocusMock : null },
  querySelectorAll() { return [replaceCancelFocusMock, replaceConfirmFocusMock] },
}
const replaceDialogState = hookState
for (const { index, effect } of pendingEffects) {
  const cleanup = effect()
  replaceDialogState.hooks[index].cleanup = cleanup
}
assert.deepEqual(replaceDialogFocusLog, ['cancel'], '全部替换确认框应把初始焦点放在取消按钮')
assert.equal(fakeDocument.activeElement, replaceCancelFocusMock)
const replaceDialogKeydownHandlers = (keyListeners.get('keydown:true') ?? []).slice(replaceDialogKeyListenersBefore)
assert.equal(replaceDialogKeydownHandlers.length, 1)
const sendReplaceDialogKey = (key, shiftKey = false) => {
  let dialogPrevented = false
  ;(keyListeners.get('keydown:true') ?? []).at(-1)({ key, shiftKey, preventDefault() { dialogPrevented = true } })
  return dialogPrevented
}
assert.equal(sendReplaceDialogKey('Tab'), false, '模态内部非边界 Tab 交给浏览器自然流转')
fakeDocument.activeElement = replaceConfirmFocusMock
assert.equal(sendReplaceDialogKey('Tab'), true)
assert.equal(fakeDocument.activeElement, replaceCancelFocusMock, '确认框 Tab 应循环回到取消按钮')
assert.equal(sendReplaceDialogKey('Tab', true), true)
assert.equal(fakeDocument.activeElement, replaceConfirmFocusMock, '确认框 Shift+Tab 应反向循环')

hookState = mainSearchState
hookCursor = 0
pendingEffects = []
replaceConfirmButton.props.onClick()
assert.equal(stateOf2().search.replacing, true, '确认后进入替换中状态')
assert.notEqual(stateOf2().search.confirmReplaceAll, null, '批量替换执行期间确认框应保持挂载')
searchMainRender = renderMain2()
flushMainEffects(searchMainRender.effects)
replaceDialogNode = findComponent(searchMainRender.tree, 'ReplaceConfirmDialog')
assert.ok(replaceDialogNode)
assert.equal(replaceDialogNode.props.replacing, true)
{
  const nativeElements = []
  collectNative(searchMainRender.tree, nativeElements)
  assert.equal(nativeElements.find(item => item.props?.className === 'dck-header').props.inert, true)
  assert.equal(nativeElements.find(item => item.props?.className === 'dck-body').props.inert, true)
}
hookState = replaceDialogState
hookCursor = 0
pendingEffects = []
const replacingDialogTree = renderDialogWithHooks(replaceDialogNode)
const replacingElements = []
collectNative(replacingDialogTree, replacingElements)
const replacingActions = replacingElements.find(item => hasPaneClass(item, 'dck-modal-actions'))
const replacingButtons = []
collectNative(replacingActions, replacingButtons)
const actionBtns = replacingButtons.filter(item => item.type === 'button')
assert.deepEqual(actionBtns.map(item => textOf(item)), ['取消', '正在替换…'])
assert.ok(actionBtns.every(item => item.props.disabled === true), '替换执行期间确认框按钮应禁用')
for (const { index, effect } of pendingEffects) {
  const cleanup = effect()
  replaceDialogState.hooks[index].cleanup = cleanup
}
assert.equal(sendReplaceDialogKey('Escape'), true, '替换执行期间 Esc 应阻止默认行为')
assert.notEqual(stateOf2().search.confirmReplaceAll, null, '替换执行期间 Esc 不得关闭确认框')
await settle()
assert.equal(stateOf2().search.replacing, false)
assert.equal(stateOf2().search.confirmReplaceAll, null)
assert.equal(stateOf2().search.notice, '已替换 2 个文件中的 3 处匹配。')
assert.equal(stateOf2().search.totalMatches, 0)
assert.equal(savedTexts.get(fileKey('ws-a', 'src/search-disk.txt')), 'pin one\npin two\n')
assert.equal(savedTexts.get(fileKey('ws-a', 'src/search-disk2.txt')), 'alpha pin alpha\n')
hookState = mainSearchState
hookCursor = 0
pendingEffects = []
searchMainRender = renderMain2()
flushMainEffects(searchMainRender.effects)
assert.equal(findComponent(searchMainRender.tree, 'ReplaceConfirmDialog'), null, '替换完成后确认框应卸载')
{
  const nativeElements = []
  collectNative(searchMainRender.tree, nativeElements)
  assert.equal(nativeElements.find(item => item.props?.className === 'dck-header').props.inert, undefined)
  assert.equal(nativeElements.find(item => item.props?.className === 'dck-body').props.inert, undefined)
}
for (const hook of replaceDialogState.hooks) {
  if (typeof hook.cleanup === 'function') hook.cleanup()
}
assert.equal((keyListeners.get('keydown:true') ?? []).length, replaceDialogKeyListenersBefore, '确认框卸载后应移除其键盘监听')

// ------------------------------------------------------------ 本轮修复专项回归

// 1. 侧边栏折叠状态持久化（PREF_SIDEBAR）
{
  const prevVisible = stateOf2().sidebarVisible
  controller2.toggleSidebar()
  assert.equal(storage2.get('dsh-codekit.sidebar-visible'), prevVisible ? '0' : '1')
  controller2.toggleSidebar()
  assert.equal(storage2.get('dsh-codekit.sidebar-visible'), prevVisible ? '1' : '0')
}

// 2. ignoreSearchMatch 后按精确 matches 替换，不误改被忽略项
{
  savedTexts.set(fileKey('ws-a', 'src/search-disk.txt'), 'needle one\nneedle two\n')
  savedTexts.set(fileKey('ws-a', 'src/search-disk2.txt'), 'alpha needle alpha\n')
  controller2.setSearchField('query', 'needle')
  controller2.setSearchField('replacement', 'pin')
  await controller2.runSearch()
  const targetFile = stateOf2().search.groups.flatMap(group => group.files).find(file => file.relativePath === 'src/search-disk.txt')
  assert.ok(targetFile && targetFile.matches.length === 2)
  controller2.ignoreSearchMatch(targetFile.matches[0].id)
  const updatedFile = stateOf2().search.groups.flatMap(group => group.files).find(file => file.id === targetFile.id)
  assert.ok(updatedFile && updatedFile.matches.length === 1)
  await controller2.replaceSearchFile(updatedFile)
  assert.equal(
    savedTexts.get(fileKey('ws-a', 'src/search-disk.txt')),
    'needle one\npin two\n',
    '忽略第 1 条后替换文件全部匹配时，第 1 条不得被替换',
  )
}

// 3. confirmReplaceAll 部分失败时保留失败文件在结果中，并清除已成功文件
{
  savedTexts.set(fileKey('ws-a', 'src/search-disk.txt'), 'needle one\n')
  savedTexts.set(fileKey('ws-a', 'src/search-disk2.txt'), 'alpha needle alpha\n')
  controller2.setSearchField('query', 'needle')
  controller2.setSearchField('replacement', 'pin')
  await controller2.runSearch()
  replaceSearchFailPaths.add('src/search-disk2.txt')
  try {
    await controller2.requestReplaceAll()
    await controller2.confirmReplaceAll()
  } finally {
    replaceSearchFailPaths.delete('src/search-disk2.txt')
  }
  assert.equal(savedTexts.get(fileKey('ws-a', 'src/search-disk.txt')), 'pin one\n')
  assert.equal(savedTexts.get(fileKey('ws-a', 'src/search-disk2.txt')), 'alpha needle alpha\n')
  const remaining = stateOf2().search.groups.flatMap(group => group.files).map(file => file.relativePath)
  assert.deepEqual(remaining, ['src/search-disk2.txt'], '部分失败时仅应保留失败文件')
}

// 4. cancelActiveSearch 不应清除活跃的 Toast 定时器
{
  controller2.clearFileNotice()
  controller2.setEditorPreference('auto')
  assert.ok(stateOf2().toasts.length > 0)
  const toastId = stateOf2().toasts.at(-1).id
  controller2.setSearchField('query', 'needle')
  await controller2.runSearch()
  assert.ok(stateOf2().toasts.some(item => item.id === toastId), '取消搜索不得误删 Toast')
  controller2.clearFileNotice()
}

// 5. savingCount > 0 时阻止 confirmDelete()
{
  const savingFileId = fileKey('ws-a', 'src/index.js')
  manager2.type(savingFileId, 'saving before delete\n')
  let releaseDeleteSave = null
  saveHold = { promise: new Promise(resolve => { releaseDeleteSave = resolve }) }
  const savePromise = controller2.saveTab(savingFileId)
  await settle()
  assert.equal(stateOf2().files[savingFileId].saving, true)
  await controller2.requestDeleteEntry({ workspaceId: 'ws-a', path: 'src/index.js', name: 'index.js', kind: 'file' })
  assert.equal(stateOf2().pendingDelete.savingCount, 1)
  const deleteCallsBefore = calls.filter(entry => entry.action === 'deleteEntry').length
  await controller2.confirmDelete()
  assert.equal(calls.filter(entry => entry.action === 'deleteEntry').length, deleteCallsBefore, '保存中不得发出 deleteEntry 请求')
  releaseDeleteSave()
  await savePromise
  controller2.cancelDelete()
}

// 6. 文件夹重命名与删除同步更新/清除 search.scopePathPrefix
{
  await controller2.searchInFolder({ workspaceId: 'ws-c', path: 'work', kind: 'folder' })
  assert.equal(stateOf2().search.scopePathPrefix, 'work/')
  controller2.beginRenameInline({ workspaceId: 'ws-c', path: 'work', name: 'work', kind: 'folder' })
  controller2.setInlineEditValue('work-renamed')
  assert.equal(await controller2.confirmInlineEdit(), true)
  assert.equal(stateOf2().search.scopePathPrefix, 'work-renamed/', '文件夹重命名后应同步搜索范围前缀')
  await controller2.requestDeleteEntry({ workspaceId: 'ws-c', path: 'work-renamed', name: 'work-renamed', kind: 'folder' })
  await controller2.confirmDelete()
  assert.equal(stateOf2().search.scopePathPrefix, '', '删除搜索范围目录后应清空 scopePathPrefix')
}

// 7. 内联 Git Blame：防抖查询、脏行即时显示、悬浮详情、关闭开关与大文件静默跳过
{
  const blameTabId = fileKey('ws-a', 'src/index.js')
  await controller2.openFile({ workspaceId: 'ws-a', path: 'src/index.js', name: 'index.js', kind: 'file' })
  await settle()
  assert.equal(stateOf2().inlineBlameEnabled, true)

  const callsBeforeDirty = calls.filter(entry => entry.action === 'gitBlameLine').length
  manager2.emitCursorLine({ id: blameTabId, line: 1, lineDirty: true, readOnly: false })
  assert.equal(calls.filter(entry => entry.action === 'gitBlameLine').length, callsBeforeDirty, '脏行不得调用 Git Blame')
  assert.equal(manager2.blameCalls.at(-1)?.payload?.text, '未提交更改')

  // 快速切行防抖：只有最后停留行发出 1 次请求
  manager2.emitCursorLine({ id: blameTabId, line: 1, lineDirty: false, readOnly: false })
  manager2.emitCursorLine({ id: blameTabId, line: 2, lineDirty: false, readOnly: false })
  await new Promise(resolve => setTimeout(resolve, 360))
  const blameRequests = calls.filter(entry => entry.action === 'gitBlameLine')
  assert.equal(blameRequests.length - callsBeforeDirty, 1, '防抖应只查询最后停留行')
  assert.equal(blameRequests.at(-1)?.payload?.line, 2)
  assert.ok(String(manager2.blameCalls.at(-1)?.payload?.text ?? '').includes('Alice'))
  assert.ok(String(manager2.blameCalls.at(-1)?.payload?.text ?? '').includes('fix: update path'))

  // 悬浮 300ms 延迟卡片
  manager2.triggerBlameHover({
    tabId: blameTabId,
    line: 2,
    data: manager2.blameCalls.at(-1).payload.data,
    rect: { left: 100, top: 80, right: 200, bottom: 96 },
  })
  await new Promise(resolve => setTimeout(resolve, 360))
  assert.equal(stateOf2().blameHover?.hash, '1111111222222233333334444444555555566666')
  assert.equal(stateOf2().blameHover?.detail?.body, 'full commit body detail')
  controller2.dismissBlameHover()
  assert.equal(stateOf2().blameHover, null)

  // 一键关闭开关
  const clearedBefore = manager2.blameCleared
  controller2.toggleInlineBlame()
  assert.equal(stateOf2().inlineBlameEnabled, false)
  assert.equal(storage2.get('dsh-codekit.inline-blame'), '0')
  assert.equal(manager2.blameCleared, clearedBefore + 1)
  controller2.toggleInlineBlame()
  assert.equal(stateOf2().inlineBlameEnabled, true)

  // 超过 1 MiB 大文件静默跳过
  const bigId = fileKey('ws-a', 'src/over1mb.txt')
  await controller2.openFile({ workspaceId: 'ws-a', path: 'src/over1mb.txt', name: 'over1mb.txt', kind: 'file' })
  await settle()
  const callsBeforeBig = calls.filter(entry => entry.action === 'gitBlameLine').length
  manager2.emitCursorLine({ id: bigId, line: 1, lineDirty: false, readOnly: false })
  await new Promise(resolve => setTimeout(resolve, 360))
  assert.equal(calls.filter(entry => entry.action === 'gitBlameLine').length, callsBeforeBig, '大文件应静默跳过 Blame')
}

// 8. 单文件 Git 提交历史虚拟标签页：筛选、分页、Diff、只读历史版本、Reset/Tag/Branch、关闭释放内存
{
  const opened = await controller2.openFileHistory({ workspaceId: 'ws-a', path: 'src/index.js', name: 'index.js' })
  assert.equal(opened, true)
  const histTabId = `history:${fileKey('ws-a', 'src/index.js')}`
  const histTab = stateOf2().tabs.find(tab => tab.id === histTabId)
  assert.ok(histTab && histTab.kind === 'history')
  assert.equal(histTab.name, 'File History (index.js)')
  assert.equal(stateOf2().historyTabs[histTabId].commits.length, 2)
  assert.equal(stateOf2().historyTabs[histTabId].hasNext, true)

  await controller2.runHistorySearch(histTabId, { page: 2 })
  assert.equal(stateOf2().historyTabs[histTabId].page, 2)
  assert.equal(stateOf2().historyTabs[histTabId].commits[0].short, '9999999')
  await controller2.clearHistoryFilters(histTabId)
  assert.equal(stateOf2().historyTabs[histTabId].page, 1)

  // 点击提交按需加载 Diff，并只读打开历史版本
  const firstCommit = stateOf2().historyTabs[histTabId].commits[0]
  await controller2.selectHistoryCommit(histTabId, firstCommit, 'commit')
  assert.equal(stateOf2().historyTabs[histTabId].diff?.added, 1)
  await controller2.openRevisionTab({
    workspaceId: 'ws-a',
    path: 'src/index.js',
    name: 'index.js',
    commit: firstCommit.hash,
    filePath: firstCommit.filePath,
  })
  const revTab = stateOf2().tabs.find(tab => tab.kind === 'revision')
  assert.ok(revTab && revTab.readOnly === true)
  assert.equal(manager2.openCalls.at(-1)?.readOnly, true)

  // Soft / Hard Reset 与 + Tag / + Branch 弹框
  controller2.requestGitAction({ tabId: histTabId, workspaceId: 'ws-a', path: 'src/index.js', commit: firstCommit.hash, short: firstCommit.short, subject: firstCommit.subject, action: 'hard' })
  assert.equal(await controller2.confirmGitAction(), true)
  assert.ok(calls.some(entry => entry.action === 'gitReset' && entry.payload.mode === 'hard'))

  controller2.requestGitAction({ tabId: histTabId, workspaceId: 'ws-a', path: 'src/index.js', commit: firstCommit.hash, short: firstCommit.short, subject: firstCommit.subject, action: 'tag' })
  assert.equal(await controller2.confirmGitAction(), false, '空标签名必须拒绝')
  controller2.setGitActionField('name', 'v1.0.0')
  assert.equal(await controller2.confirmGitAction(), true)
  assert.ok(calls.some(entry => entry.action === 'gitCreateTag' && entry.payload.name === 'v1.0.0'))

  controller2.requestGitAction({ tabId: histTabId, workspaceId: 'ws-a', path: 'src/index.js', commit: firstCommit.hash, short: firstCommit.short, subject: firstCommit.subject, action: 'branch' })
  controller2.setGitActionField('name', 'feature/test')
  assert.equal(await controller2.confirmGitAction(), true)
  assert.ok(calls.some(entry => entry.action === 'gitCreateBranch' && entry.payload.name === 'feature/test'))

  // 关闭历史标签立即销毁 historyTabs[tabId]
  controller2.closeTab(histTabId)
  assert.equal(stateOf2().historyTabs[histTabId], undefined, '关闭历史标签页必须立即清理内存状态')
}

// 9. 极简底部集成终端：启动零创建、按需加载、收起保活、关闭杀会话、无多余控制台标签
{
  assert.equal(fakeTerminalSessions.size, 0, '启动时绝不得自动创建终端进程')
  assert.equal(quickOpenChunkRequests.includes('./client.terminal.js'), false, '首次打开前不得加载终端分片')
  assert.equal(stateOf2().terminal.open, false)
  assert.equal(stateOf2().terminal.sessions.length, 0)

  await controller2.toggleTerminal()
  await settle()
  assert.equal(quickOpenChunkRequests.includes('./client.terminal.js'), true, '首次打开终端时才按需加载分片')
  assert.equal(stateOf2().terminal.open, true)
  assert.equal(stateOf2().terminal.sessions.length, 1)
  const firstTermId = stateOf2().terminal.activeSessionId
  assert.ok(firstTermId)

  // 收起面板保持 PTY 存活
  controller2.hideTerminal()
  assert.equal(stateOf2().terminal.open, false)
  assert.equal(stateOf2().terminal.sessions.length, 1)
  assert.equal(fakeTerminalCloses.includes(firstTermId), false, '收起面板不得杀死终端进程')

  // 从指定文件夹打开终端
  await controller2.openTerminalInWorkspace('ws-a', 'src')
  await settle()
  assert.equal(stateOf2().terminal.open, true)
  assert.equal(stateOf2().terminal.sessions.length, 2)
  assert.equal(stateOf2().terminal.sessions.at(-1)?.cwdRelativePath, 'src')

  // 输入发送与关闭杀会话
  const activeTermId = stateOf2().terminal.activeSessionId
  controller2.sendTerminalInput(activeTermId, 'echo hi\r')
  await settle()
  assert.ok(fakeTerminalWrites.some(item => item.sessionId === activeTermId && item.data === 'echo hi\r'))
  await controller2.closeTerminalSession(activeTermId)
  assert.equal(fakeTerminalCloses.includes(activeTermId), true, '关闭标签必须向宿主发送 terminalClose')
  assert.equal(stateOf2().terminal.sessions.length, 1)

  // 确认渲染不包含多余控制台标签（问题/输出/调试控制台/端口）
  const termMain = renderMain2()
  flushMainEffects(termMain.effects)
  let drawerNode = null
  const locateDrawer = value => {
    if (drawerNode !== null || value === null || value === undefined || typeof value !== 'object') return
    if (Array.isArray(value)) { for (const child of value) locateDrawer(child); return }
    if (typeof value.type === 'function'
      && (value.type.name === 'TerminalDrawer' || Object.keys(value.props ?? {}).sort().join(',') === 'controller,state,t')) {
      drawerNode = value
      return
    }
    locateDrawer(value.children)
    if (value.props?.children !== undefined) locateDrawer(value.props.children)
  }
  locateDrawer(termMain.tree)
  assert.ok(drawerNode, '应在主面板中挂载 TerminalDrawer 组件')
  hookState = { hooks: [] }
  hookCursor = 0
  pendingEffects = []
  const drawerTree = renderDialogWithHooks(drawerNode)
  const termNative = []
  collectNative(drawerTree, termNative)
  const drawer = termNative.find(item => hasPaneClass(item, 'dck-term-drawer'))
  assert.ok(drawer, 'TerminalDrawer 应渲染 .dck-term-drawer 容器')
  const drawerText = textOf(drawer)
  for (const forbidden of ['问题', 'Problems', '输出', 'Output', '调试控制台', 'Debug Console', '端口', 'Ports']) {
    assert.equal(drawerText.includes(forbidden), false, `终端面板严禁包含多余标签 ${forbidden}`)
  }
}

controller2.dispose()
assert.equal(fakeTerminalCloses.includes('term-1'), true, 'dispose() 必须关闭残留终端会话')

// ------------------------------------------------------------ 右侧分屏单活租约、场景 A/B/C/D、引用到对话与窄分屏抽屉

// 1. Keep-Alive SingleActiveCoordinator：模拟两个同时挂载的右侧分屏实例，仅可见前台持有运行权
{
  const savedUiSession = currentUiSessionKey
  const coordRegs = []
  const tabDefs = []
  const coordFakeCtx = {
    ...fakeCtx,
    effect(cb) { cb(); return () => {} },
    sidebarRightTabs: { register(def) { tabDefs.push(def); return () => {} } },
    slots: {
      inject(_name, cb) { cb(); return () => {} },
      register(opts, Comp) { coordRegs.push({ opts, Comp }); return () => {} },
    },
  }
  const coordPlugin = shellChunk2.factory(fakeRequire2)
  coordPlugin.apply(coordFakeCtx)
  assert.equal(tabDefs.length, 1)
  assert.equal(tabDefs[0].keepMounted, false)
  const rightSlot = coordRegs.find(item => item.opts.name === 'sidebar.right.pane.tab')
  assert.ok(rightSlot)
  const coordFace = rightSlot.opts.inject()
  const coord = coordFace.codekitCoordinator
  const TabComp = rightSlot.Comp
  setUiSession('chat-1')
  const mid1 = coord.nextMountId()
  const mid2 = coord.nextMountId()
  coord.registerMount(mid1, 'chat-1', true)
  coord.registerMount(mid2, 'chat-b', false)
  assert.equal(coord.getSnapshot().ownerMountId, mid1, '仅可见前台实例应持有唯一运行权')
  assert.equal(coord.getSnapshot().activeChatId, 'chat-1')
  // 非持有者（Keep-Alive 隐藏页）渲染必须返回 null
  let tempSeq = 0
  const prevUseMemo = fakeReact.useMemo
  const prevUseState = fakeReact.useState
  fakeReact.useMemo = () => mid2
  fakeReact.useState = init => [typeof init === 'function' ? init() : init, () => {}]
  const hiddenRender = TabComp({
    codekitLoader: coordFace.codekitLoader,
    codekitCoordinator: coord,
    sessionId: 'chat-b',
    useTabInfo: sel => sel({ tab: { sessionId: 'chat-b', visible: false } }),
  })
  fakeReact.useMemo = prevUseMemo
  fakeReact.useState = prevUseState
  assert.equal(hiddenRender, null, '非持有者/隐藏的 Keep-Alive 分屏必须返回 null')
  // 切换前台会话与可见性后，运行权平滑转移到 mid2
  coord.registerMount(mid1, 'chat-1', false)
  coord.registerMount(mid2, 'chat-b', true)
  setUiSession('chat-b')
  assert.equal(coord.getSnapshot().ownerMountId, mid2)
  assert.equal(coord.getSnapshot().activeChatId, 'chat-b')
  assert.equal(coord.getSnapshot().workspacePath, 'D:/work/beta')
  coord.unregisterMount(mid1)
  coord.unregisterMount(mid2)
  assert.equal(coord.getSnapshot().ownerMountId, null)
  setUiSession(savedUiSession)
  void tempSeq
}

// 2. 控制器场景 A / B / C / D + 引用到对话 + 窄分屏抽屉
{
  const lcRt = await face2.codekitLoader.ensure()
  const lcPanel = lcRt.controller
  // 重新构造干净控制器，避免与已 dispose 的 controller2 共享状态
  const lc = panelModule.createPanelRuntime({
    React: fakeReact,
    primitives: null,
    requireAsync: fakeRequire2.async,
    locale: fakeCtx.locale,
    notify: null,
    insertChatReference(cid, it) {
      lastAddedReferences.push({ chatId: cid, items: [it] })
      focusInputCalls += 1
      return true
    },
  })
  const ctrl = lc.controller
  const st = ctrl.getState

  // 初始水合到 ws-a (chat-1)
  activeSessionWorkspaceId = 'ws-a'
  ctrl.syncContext({ visible: true, chatId: 'chat-1', workspacePath: 'D:/work/alpha' })
  await settle()
  await settle()
  assert.equal(st().bound, true)
  assert.equal(st().workspace.id, 'ws-a')
  assert.equal(st().activeChatId, 'chat-1')

  // 打开并修改文件
  const alphaIdx = { kind: 'file', workspaceId: 'ws-a', path: 'src/index.js', name: 'index.js' }
  await ctrl.openFile(alphaIdx)
  const mgrA = ctrl.getEditorManager()
  mgrA.type(fileKey('ws-a', 'src/index.js'), 'export const dirtyDraft = 999\n')
  assert.equal(st().files[fileKey('ws-a', 'src/index.js')].dirty, true)

  // 场景 A：同工作区切对话 chat-1 -> chat-2（零请求、零重建、仅更新 activeChatId）
  const callsBeforeA = calls.length
  ctrl.syncContext({ visible: true, chatId: 'chat-2', workspacePath: 'D:/work/alpha' })
  await settle()
  assert.equal(calls.length, callsBeforeA, '场景 A 同工作区切对话不得发出任何请求')
  assert.equal(ctrl.getEditorManager(), mgrA, '场景 A 不得重建编辑器管理器')
  assert.equal(st().activeChatId, 'chat-2')
  assert.equal(st().files[fileKey('ws-a', 'src/index.js')].dirty, true)

  // 引用到对话：含普通路径、带空格路径（行号在引号外）、带空格文件夹、编辑器选区/无选区
  lastAddedReferences = []
  focusInputCalls = 0
  submitInputCalls = 0
  assert.equal(await ctrl.addToChat({ relativePath: 'src/index.js', kind: 'file', fromLine: 12, toLine: 38 }), true)
  assert.equal(lastAddedReferences.at(-1).chatId, 'chat-2', '引用必须定向注入当前 activeChatId')
  assert.equal(lastAddedReferences.at(-1).items[0].ref, '@src/index.js:12-38')
  assert.equal(await ctrl.addToChat({ relativePath: 'dir name\\file.php', kind: 'file', fromLine: 12, toLine: 38 }), true)
  assert.equal(lastAddedReferences.at(-1).items[0].ref, '@"dir name/file.php":12-38', '含空格路径行号必须在引号外')
  assert.equal(await ctrl.addToChat({ relativePath: 'dir name', kind: 'folder' }), true)
  assert.equal(lastAddedReferences.at(-1).items[0].ref, '@"dir name/"')
  // 编辑器选区与右键菜单
  mgrA.getSelectionLineRange = () => ({ hasSelection: true, fromLine: 5, toLine: 9 })
  ctrl.openEditorContextMenu(fileKey('ws-a', 'src/index.js'), { x: 100, y: 100 })
  assert.equal(st().editorContextMenu.hasSelection, true)
  assert.equal(st().editorContextMenu.fromLine, 5)
  assert.equal(st().editorContextMenu.toLine, 9)
  assert.equal(await ctrl.addActiveEditorToChat(), true)
  assert.equal(lastAddedReferences.at(-1).items[0].ref, '@src/index.js:5-9')
  mgrA.getSelectionLineRange = () => ({ hasSelection: false, fromLine: 1, toLine: 1 })
  assert.equal(await ctrl.addActiveEditorToChat(), true)
  assert.equal(lastAddedReferences.at(-1).items[0].ref, '@src/index.js')
  assert.ok(focusInputCalls >= 5, '引用注入后应聚焦对话输入框')
  assert.equal(submitInputCalls, 0, '引用注入绝不能自动发送消息')

  // 窄分屏抽屉模式（< 680px）
  ctrl.setNarrowMode(true)
  assert.equal(st().narrowMode, true)
  if (!st().sidebarVisible) ctrl.toggleSidebar()
  const narrowOut = lc.CodekitPanel({ codekit: ctrl, codekitLocale: fakeCtx.locale })
  const narrowTree = typeof narrowOut?.type === 'function' ? narrowOut.type({ ...narrowOut.props, children: narrowOut.children }) : narrowOut
  const narrowEls = []
  walk(narrowTree, item => narrowEls.push(item))
  assert.ok(narrowEls.some(item => hasPaneClass(item, 'dck-narrow')))
  assert.ok(narrowEls.some(item => hasPaneClass(item, 'dck-sidebar-drawer')))
  assert.ok(narrowEls.some(item => hasPaneClass(item, 'dck-drawer-backdrop')))
  ctrl.closeNarrowDrawer()
  assert.equal(st().sidebarVisible, false, '窄屏关闭抽屉后应隐藏内部侧栏')
  ctrl.setNarrowMode(false)

  // 场景 B：切换工作区 ws-a -> ws-b -> ws-a（逐出索引、销毁旧编辑器、保留脏草稿）
  const evictBeforeB = evictPathIndexCalls
  ctrl.syncContext({ visible: true, chatId: 'chat-b', workspacePath: 'D:/work/beta' })
  await settle()
  await settle()
  assert.ok(evictPathIndexCalls > evictBeforeB, '切换工作区应调用 evictPathIndex')
  assert.equal(st().workspace.id, 'ws-b')
  assert.equal(st().activeChatId, 'chat-b')
  assert.notEqual(ctrl.getEditorManager(), mgrA, '旧工作区编辑器必须销毁释放')
  // 切回 ws-a，脏草稿应完整恢复且保持 dirty: true
  ctrl.syncContext({ visible: true, chatId: 'chat-1', workspacePath: 'D:/work/alpha' })
  await settle()
  await settle()
  await settle()
  assert.equal(st().workspace.id, 'ws-a')
  assert.equal(st().tabs.some(tab => tab.id === fileKey('ws-a', 'src/index.js')), true, '切回工作区应恢复打开的标签')
  assert.equal(st().files[fileKey('ws-a', 'src/index.js')].dirty, true, '切回工作区应保留未保存标记')
  assert.equal(ctrl.getEditorManager().getText(fileKey('ws-a', 'src/index.js')), 'export const dirtyDraft = 999\n', '切回工作区应无损恢复脏草稿内容')

  // 场景 D：隐藏分屏 -> 休眠 sleepNow（释放编辑器但保留同工作区终端与脏草稿）-> 唤醒
  await ctrl.toggleTerminal()
  await settle()
  const termCountBeforeSleep = st().terminal.sessions.length
  assert.equal(termCountBeforeSleep, 1)
  ctrl.syncContext({ visible: false, chatId: 'chat-1', workspacePath: 'D:/work/alpha' })
  assert.equal(st().visible, false)
  ctrl.sleepNow()
  assert.equal(st().sleeping, true)
  assert.equal(ctrl.getEditorManager(), null, '休眠后必须释放编辑器实例')
  assert.equal(st().terminal.sessions.length, 1, '同工作区休眠应保留终端会话')
  ctrl.syncContext({ visible: true, chatId: 'chat-1', workspacePath: 'D:/work/alpha' })
  await settle()
  await settle()
  await settle()
  assert.equal(st().visible, true)
  assert.equal(st().sleeping, false)
  assert.equal(st().files[fileKey('ws-a', 'src/index.js')].dirty, true, '唤醒后脏草稿仍应保留')

  // 场景 C：切换到无工作区对话（静态空态、零 ActiveCodekitPanel、零全局监听器）
  const winAddListeners = []
  const origWinAdd = fakeWindow.addEventListener
  const origDocAdd = fakeDocument.addEventListener
  const docAddListeners = []
  fakeWindow.addEventListener = (...args) => { winAddListeners.push(args[0]); return origWinAdd(...args) }
  fakeDocument.addEventListener = (...args) => { docAddListeners.push(args[0]); return origDocAdd(...args) }
  ctrl.syncContext({ visible: true, chatId: 'chat-none', workspacePath: null })
  await settle()
  assert.equal(st().bound, false)
  assert.equal(st().workspace, null)
  assert.equal(ctrl.getEditorManager(), null, '无工作区必须释放编辑器')
  assert.equal(st().terminal.sessions.length, 0, '无工作区必须清理终端会话')
  const unboundOut = lc.CodekitPanel({ codekit: ctrl, codekitLocale: fakeCtx.locale })
  assert.equal(unboundOut.type, 'div', '场景 C 外层门控必须直接返回静态 div，绝不挂载 ActiveCodekitPanel')
  assert.ok(hasPaneClass(unboundOut, 'dck-unbound'))
  assert.equal(winAddListeners.length, 0, '场景 C 不得注册 window 监听')
  assert.equal(docAddListeners.length, 0, '场景 C 不得注册 document 监听')
  fakeWindow.addEventListener = origWinAdd
  fakeDocument.addEventListener = origDocAdd

  lc.dispose()
  void lcPanel
}

// ------------------------------------------------------------ 轻量文本转换工具集（冷启动零加载、胶囊复用、原地替换、insertQuote、定时器与关窗清理）
{
  const dtBootRequestsBefore = devtoolsChunkRequests.length
  const dtInserted = []
  let dtSetDraftCalls = 0
  let dtAllowQuote = true
  const dtCopied = []
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { async writeText(text) { dtCopied.push(text) } } },
  })
  const dtRuntime = panelModule.createPanelRuntime({
    React: fakeReact,
    primitives: null,
    requireAsync: fakeRequire2.async,
    locale: fakeCtx.locale,
    notify: null,
    insertChatText(cid, text, summary) {
      if (!dtAllowQuote) return false
      dtInserted.push({ chatId: cid, text, summary })
      focusInputCalls += 1
      return true
    },
  })
  const dtCtrl = dtRuntime.controller
  const dtSt = dtCtrl.getState
  activeSessionWorkspaceId = 'ws-a'
  dtCtrl.syncContext({ visible: true, chatId: 'chat-1', workspacePath: 'D:/work/alpha' })
  await settle()
  await settle()
  assert.equal(devtoolsChunkRequests.length, dtBootRequestsBefore, '冷启动不得加载 client.devtools.js')
  assert.equal(dtSt().devtools.open, false)

  // 编辑器右键「文本转换 >」原地替换 + .json 无选区整篇格式化
  const jsonFilePath = 'config.json'
  files.set(fileKey('ws-a', jsonFilePath), { kind: 'text', text: '{"b":1,"a":2}', size: 13 })
  mtimes.set(fileKey('ws-a', jsonFilePath), nextMtime)
  nextMtime += 1000
  await dtCtrl.openFile({ kind: 'file', workspaceId: 'ws-a', path: jsonFilePath, name: jsonFilePath })
  const dtMgr = dtCtrl.getEditorManager()
  const jsonTabId = fileKey('ws-a', jsonFilePath)
  // 补齐 fake editor 的 replaceSelectionText / getSelectionLineRange
  dtMgr.getSelectionLineRange = () => ({ hasSelection: false, fromLine: 1, toLine: 1 })
  dtMgr.replaceSelectionText = (id, replacement) => {
    dtMgr.setText(id, replacement)
    return true
  }
  assert.equal(await dtCtrl.runEditorTransform('json-format', jsonTabId), true)
  assert.equal(dtMgr.getRawText(jsonTabId), '{\n  "b": 1,\n  "a": 2\n}')
  assert.ok(devtoolsChunkRequests.length > dtBootRequestsBefore, '首次触发文本转换才按需加载 client.devtools.js')

  // 打开浮窗 & 发送到对话（走 insertQuote，绝不 setDraft/submit；不可用时降级复制 + Toast）
  dtAllowQuote = true
  await dtCtrl.openDevtools({ tab: 'php', initialInput: 'a:1:{s:1:"k";s:6:"中文";}' })
  assert.equal(dtSt().devtools.open, true)
  assert.equal(dtSt().devtools.tab, 'php')
  assert.equal(await dtCtrl.sendDevtoolsOutputToChat('{"k":"中文"}', 'PHP 序列化'), true)
  assert.equal(dtInserted.length, 1)
  assert.equal(dtInserted[0].chatId, 'chat-1')
  assert.equal(dtInserted[0].text, '{"k":"中文"}')
  assert.equal(dtSetDraftCalls, 0)
  assert.equal(submitInputCalls, 0)

  // insertQuote 不可用时降级复制到剪贴板并 Toast
  dtAllowQuote = false
  assert.equal(await dtCtrl.sendDevtoolsOutputToChat('fallback-output', 'JSON'), false)
  assert.equal(dtCopied.at(-1), 'fallback-output')
  assert.ok(dtSt().toasts.at(-1)?.text.includes('已复制到剪贴板'))

  // 关窗即清空大字符串引用并卸载状态
  dtCtrl.closeDevtools()
  assert.equal(dtSt().devtools.open, false)
  assert.equal(dtSt().devtools.initialInput, '')

  // 选区胶囊复用：嗅探 10 位时间戳（不加载 devtools chunk），直接追加预览
  const sniffsBefore = devtoolsChunkRequests.length
  const capOut = panelModule.createPanelRuntime({ React: fakeReact, primitives: null, requireAsync: fakeRequire2.async, locale: fakeCtx.locale })
  const capCtrl = capOut.controller
  const { createEditorComponents } = await import('../src/client/components/EditorArea.js')
  const { createPrimitives } = await import('../src/client/primitives.js')
  const capEd = createEditorComponents(fakeReact, createPrimitives(fakeReact, null))
  const capTree = capEd.SelectionCapsule({
    capsule: {
      tabId: 't1',
      relativePath: 'src/index.js',
      fromLine: 1,
      toLine: 1,
      rect: { left: 100, top: 100, bottom: 118 },
      text: '1735567560',
      sniff: { kind: 'timestamp', tab: 'timestamp', preview: '2024-12-30 22:06:00', copyValue: '2024-12-30 22:06:00' },
    },
    controller: capCtrl,
    t: k => zhDictionary[k] ?? panelModule.DICTIONARIES.zh[k] ?? k,
  })
  const capEls = []
  walk(capTree, el => capEls.push(el))
  assert.ok(capEls.some(el => hasPaneClass(el, 'dck-capsule-preview') && textOf(el) === '2024-12-30 22:06:00'))
  assert.equal(devtoolsChunkRequests.length, sniffsBefore, '胶囊嗅探不得加载 client.devtools.js')
  capCtrl.dispose()

  // DevtoolsModal 时间戳 1s setInterval 严格生命周期验证
  let intervalsStarted = 0
  let intervalsCleared = 0
  const savedSetInterval = globalThis.setInterval
  const savedClearInterval = globalThis.clearInterval
  const origDocHidden = Object.getOwnPropertyDescriptor(fakeDocument, 'hidden')
  const docVisListeners = new Set()
  const origDocAdd = fakeDocument.addEventListener
  const origDocRem = fakeDocument.removeEventListener
  fakeDocument.addEventListener = (type, fn, cap) => {
    if (type === 'visibilitychange') docVisListeners.add(fn)
    return origDocAdd(type, fn, cap)
  }
  fakeDocument.removeEventListener = (type, fn, cap) => {
    if (type === 'visibilitychange') docVisListeners.delete(fn)
    return origDocRem(type, fn, cap)
  }
  Object.defineProperty(fakeDocument, 'hidden', { configurable: true, value: false })
  globalThis.setInterval = () => { intervalsStarted += 1; return 9000 + intervalsStarted }
  globalThis.clearInterval = () => { intervalsCleared += 1 }
  // 通过 src/client/devtools/DevtoolsModal.js + hook harness 验证 1s interval 创建与销毁
  const { createDevtoolsModal } = await import('../src/client/devtools/DevtoolsModal.js')
  const dtHookState = { hooks: [] }
  let dtHookIdx = 0
  let dtEffects = []
  const dtReact = {
    createElement: fakeReact.createElement,
    Fragment: fakeReact.Fragment,
    useState(init) {
      const i = dtHookIdx++
      if (i >= dtHookState.hooks.length) dtHookState.hooks.push({ value: typeof init === 'function' ? init() : init })
      return [dtHookState.hooks[i].value, next => { dtHookState.hooks[i].value = typeof next === 'function' ? next(dtHookState.hooks[i].value) : next }]
    },
    useRef(init) {
      const i = dtHookIdx++
      if (i >= dtHookState.hooks.length) dtHookState.hooks.push({ current: init })
      return dtHookState.hooks[i]
    },
    useEffect(fn, deps) {
      const i = dtHookIdx++
      const prev = dtHookState.hooks[i]
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((v, idx) => !Object.is(v, prev.deps[idx]))
      dtHookState.hooks[i] = { deps, cleanup: prev?.cleanup }
      if (changed) dtEffects.push({ i, fn, oldCleanup: prev?.cleanup })
    },
  }
  const prevGlobalDoc = globalThis.document
  globalThis.document = fakeDocument
  const { DevtoolsModal } = createDevtoolsModal(dtReact, { Icons: createPrimitives(fakeReact, null).Icons })
  const runDtEffects = () => {
    const list = dtEffects
    dtEffects = []
    for (const item of list) {
      if (typeof item.oldCleanup === 'function') item.oldCleanup()
      dtHookState.hooks[item.i].cleanup = item.fn()
    }
  }
  dtHookIdx = 0
  DevtoolsModal({ open: true, initialTab: 'timestamp', initialInput: '', t: k => k, localeCode: 'zh' })
  runDtEffects()
  assert.equal(intervalsStarted, 1, '打开时间戳 Tab 应启动 1 个 1s 定时器')
  // 切换 visibility hidden 应立即停止定时器
  Object.defineProperty(fakeDocument, 'hidden', { configurable: true, value: true })
  for (const fn of [...docVisListeners]) fn()
  assert.equal(intervalsCleared, 1, '页面隐藏时必须立即 clearInterval')
  // 恢复可见重新启动
  Object.defineProperty(fakeDocument, 'hidden', { configurable: true, value: false })
  for (const fn of [...docVisListeners]) fn()
  assert.equal(intervalsStarted, 2)
  // 卸载/关窗 cleanup 必须 clearInterval
  for (const h of dtHookState.hooks) { if (typeof h?.cleanup === 'function') h.cleanup() }
  assert.equal(intervalsCleared, 2, '关窗/卸载时必须 clearInterval')

  globalThis.document = prevGlobalDoc
  globalThis.setInterval = savedSetInterval
  globalThis.clearInterval = savedClearInterval
  fakeDocument.addEventListener = origDocAdd
  fakeDocument.removeEventListener = origDocRem
  if (origDocHidden) Object.defineProperty(fakeDocument, 'hidden', origDocHidden)
  else delete fakeDocument.hidden
  delete globalThis.navigator
  dtCtrl.dispose()
}

// ---------------------------------------------------------------- 视觉精修与暗色终端回归测试
{
  assert.equal(/backdrop-filter\s*:/iu.test(STYLES), false, 'STYLES 不应包含耗 GPU 的 backdrop-filter')
  assert.equal(/\.dck-activity\b/u.test(STYLES), false, 'STYLES 不应保留已移除的 .dck-activity')

  // detectDarkMode：优先识别 DSH body[data-ds-dark-theme] 与 html[data-ds-theme-source]
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const makeEl = (attrs = {}, classes = []) => ({
    hasAttribute: name => name in attrs,
    getAttribute: name => (name in attrs ? attrs[name] : null),
    classList: { contains: cls => classes.includes(cls) },
  })
  globalThis.window = { matchMedia: () => ({ matches: false }) }
  globalThis.document = {
    body: makeEl({ 'data-ds-dark-theme': '' }),
    documentElement: makeEl(),
  }
  assert.equal(detectDarkMode(), true, '应识别 body[data-ds-dark-theme] 为暗色模式')

  globalThis.document = {
    body: makeEl(),
    documentElement: makeEl({ 'data-ds-theme-source': 'light' }),
  }
  assert.equal(detectDarkMode(), false, '应识别 data-ds-theme-source=light 为浅色模式')

  globalThis.document = {
    body: makeEl(),
    documentElement: makeEl({ 'data-ds-theme-source': 'dark' }),
  }
  assert.equal(detectDarkMode(), true, '应识别 data-ds-theme-source=dark 为暗色模式')

  globalThis.document = {
    body: makeEl(),
    documentElement: makeEl({ 'data-theme': 'dark' }),
  }
  assert.equal(detectDarkMode(), true, '无 DSH 标记时仍应兼容 data-theme=dark')

  globalThis.window = { matchMedia: () => ({ matches: true }) }
  globalThis.document = {
    body: makeEl(),
    documentElement: makeEl({ 'data-ds-theme-source': 'system' }),
  }
  assert.equal(detectDarkMode(), true, 'data-ds-theme-source=system 应跟随 matchMedia')

  globalThis.document = prevDoc
  globalThis.window = prevWin

  // controller.setDarkMode 必须通过 setDarkMode 同步已挂载的终端实例，且新注册实例立即对齐当前主题
  const termDarkInst = {
    dark: false,
    writes: [],
    write(data) { termDarkInst.writes.push(data) },
    setDarkMode(next) { termDarkInst.dark = Boolean(next) },
    dispose() {},
  }
  controller.setDarkMode(true)
  assert.equal(controller.isDarkMode(), true)
  controller.registerTerminalInstance('term-theme-test', termDarkInst)
  assert.equal(termDarkInst.dark, true, '新注册终端应立即同步当前暗色主题')
  controller.setDarkMode(false)
  assert.equal(termDarkInst.dark, false, '切换回浅色应同步更新已挂载终端')
  controller.setDarkMode(true)
  assert.equal(termDarkInst.dark, true, '切换至暗色应同步更新已挂载终端')
  controller.unregisterTerminalInstance('term-theme-test')
  controller.setDarkMode(false)
}

// ---------------------------------------------------------------- P0/P1/P2 审查整改回归测试
{
  // 1 & 6. CodekitPanel 源码级守卫：DevtoolsModal 使用 useMemo 缓存组件引用；激活中的「文件」分段按钮不折叠侧栏
  const panelSource = fs.readFileSync(path.join(packageRoot, 'src', 'client', 'components', 'CodekitPanel.js'), 'utf8')
  assert.match(panelSource, /const DevtoolsModalComp = React\.useMemo\(/u, 'DevtoolsModal 必须通过 useMemo 稳定组件类型')
  assert.match(panelSource, /if \(!isExplorer\) controller\.selectView\('explorer'\)/u, '重复点击激活态文件分段按钮不得折叠侧栏')

  // 2/3/4/5. 隔离控制器端到端验证：evicted 干净标签重载、CRLF 草稿保留 + 重复 sleepNow 不覆盖 LRU、rename 保留 history 独立 ID、关闭 history 不删文件脏草稿
  const regRt = panelModule.createPanelRuntime({
    React: fakeReact,
    primitives: null,
    requireAsync: fakeRequire2.async,
    locale: fakeCtx.locale,
    notify: null,
  })
  const regCtrl = regRt.controller
  const regSt = regCtrl.getState

  activeSessionWorkspaceId = 'ws-a'
  regCtrl.syncContext({ visible: true, chatId: 'chat-reg', workspacePath: 'D:/work/alpha' })
  await settle()
  await settle()

  const targetNode = { kind: 'file', workspaceId: 'ws-a', path: 'src/index.js', name: 'index.js' }
  const targetId = fileKey('ws-a', 'src/index.js')
  const secondNode = { kind: 'file', workspaceId: 'ws-a', path: 'README.md', name: 'README.md' }
  const secondId = fileKey('ws-a', 'README.md')
  await regCtrl.openFile(secondNode)
  await regCtrl.openFile(targetNode)
  const regMgr = regCtrl.getEditorManager()
  assert.ok(regMgr, '打开文件后应存在活跃编辑器')

  // 3. CRLF 草稿在休眠/切走后无损保留，且重复 sleepNow 不覆盖已有快照
  const origGetText = regMgr.getText.bind(regMgr)
  regMgr.getText = id => (id === targetId ? 'line1\r\nline2\r\n' : origGetText(id))
  regMgr.type(targetId, 'line1\nline2\n')
  assert.equal(regSt().files[targetId].dirty, true)
  regCtrl.syncContext({ visible: false, chatId: 'chat-reg', workspacePath: 'D:/work/alpha' })
  regCtrl.sleepNow()
  assert.equal(regSt().sleeping, true)
  assert.equal(regCtrl.getEditorManager(), null)
  // 再次调用 sleepNow 必须直接跳过，不清空先前快照或脏草稿
  regCtrl.sleepNow()
  regCtrl.syncContext({ visible: true, chatId: 'chat-reg', workspacePath: 'D:/work/alpha' })
  await settle()
  await settle()
  await settle()
  assert.equal(regSt().tabs.some(tab => tab.id === targetId), true, '重复 sleepNow 后唤醒仍应保留标签快照')
  assert.equal(regSt().files[targetId].dirty, true, '唤醒后脏标记应保留')
  // 唤醒后重新打开 targetId 校验 CRLF 草稿恢复
  assert.equal(regSt().tabs.some(tab => tab.id === secondId), true, '唤醒后应保留非激活标签快照')
  await regCtrl.openFile(targetNode)
  assert.equal(regCtrl.getEditorManager().getText(targetId), 'line1\r\nline2\r\n', '休眠/唤醒应通过 getText 保留 CRLF 换行')

  // 2. 通过模拟 LRU 驱逐触发真实 onTabEvicted 回调将干净标签标为 evicted: true，再调用 openFile 必须重载
  await regCtrl.openFile(secondNode)
  regCtrl.getEditorManager().simulateEvict(secondId, { line: 1, column: 1 })
  assert.equal(regSt().files[secondId]?.evicted, true, '触发 onTabEvicted 后干净标签应标记为 evicted: true')
  const readBeforeEvicted = calls.filter(entry => entry.action === 'readFile').length
  await regCtrl.openFile(secondNode)
  assert.ok(calls.filter(entry => entry.action === 'readFile').length > readBeforeEvicted, 'openFile 遇到已驱逐干净标签必须重载')
  assert.notEqual(regSt().files[secondId].evicted, true)
  await regCtrl.openFile(targetNode)

  // 4. 重命名文件时，已打开的 history 标签应保留独立 history: 前缀 ID，且不与文件标签碰撞
  const histOpened = await regCtrl.openFileHistory({ workspaceId: 'ws-a', path: 'src/index.js', name: 'index.js' })
  assert.equal(histOpened, true)
  const oldHistId = `history:${targetId}`
  assert.ok(regSt().tabs.some(tab => tab.id === oldHistId && tab.kind === 'history'))
  regCtrl.beginRenameInline(targetNode)
  regCtrl.setInlineEditValue('renamed-reg.js')
  const renamedOk = await regCtrl.confirmInlineEdit()
  assert.equal(renamedOk, true)
  const newFileId = fileKey('ws-a', 'src/renamed-reg.js')
  const newHistId = `history:${newFileId}`
  assert.ok(regSt().tabs.some(tab => tab.id === newFileId && (tab.kind ?? 'file') === 'file'), '重命名后文件标签 ID 应更新')
  assert.ok(regSt().tabs.some(tab => tab.id === newHistId && tab.kind === 'history'), '重命名后 history 标签应保留独立 history: ID')
  assert.ok(regSt().historyTabs[newHistId] !== undefined, 'historyTabs 状态应同步迁移至新 ID')

  // 5. 关闭 history 标签不得删除同名可编辑文件的脏草稿（切走再切回验证脏草稿仍在）
  await regCtrl.closeTab(newHistId)
  assert.equal(regSt().tabs.some(tab => tab.id === newHistId), false)
  assert.equal(regSt().files[newFileId].dirty, true, '关闭 history 标签不得清除文件标签 dirty 状态')
  regCtrl.syncContext({ visible: false, chatId: 'chat-reg', workspacePath: 'D:/work/alpha' })
  regCtrl.sleepNow()
  regCtrl.syncContext({ visible: true, chatId: 'chat-reg', workspacePath: 'D:/work/alpha' })
  await settle()
  await settle()
  await settle()
  assert.equal(regSt().files[newFileId].dirty, true, '关闭 history 标签后，文件的 dirtyDrafts 仍应完整保留')

  regCtrl.dispose()
}

console.log('client: 全部断言通过')
