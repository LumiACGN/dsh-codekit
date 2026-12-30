/**
 * CodeKit 浏览器端核心控制器（与 React 解耦）。
 * 负责工作区树懒加载、多标签编辑状态、路径索引、流式搜索与精确替换、
 * 文件增删改/重命名联动、外部编辑器预设偏好以及悬浮 Toast 队列。
 */

import { apiStreamRequest } from './api.js'
import { formatChatReference } from './chat-reference.js'
import { detectPasteRoute, sniffSelectionText } from './text-sniff.js'
import {
  SLEEP_IDLE_MS,
  WORKSPACE_SNAPSHOT_LRU_LIMIT,
  classifyLifecycleTransition,
  createDirtyDraftStore,
  createWorkspaceSnapshotLru,
  normalizeWorkspaceKey,
} from './workspace-lifecycle.js'
import {
  BLAME_DEBOUNCE_MS,
  BLAME_HOVER_DELAY_MS,
  BLAME_MAX_FILE_BYTES,
  EDITOR_PREFERENCES,
  LARGE_FILE_BYTES_FALLBACK,
  MAX_FILE_BYTES_FALLBACK,
  PATH_INDEX_POLL_MS,
  PREF_EXTERNAL_EDITOR,
  PREF_INLINE_BLAME,
  PREF_SHOW_IGNORED,
  PREF_SIDEBAR,
  PREF_TERMINAL_HEIGHT,
  PREF_TERMINAL_SHELL,
  PREF_WIDTH,
  RECENT_LIMIT,
  SEARCH_DEBOUNCE_MS,
  SEARCH_FLUSH_MS,
  SEARCH_RESULT_LIMIT,
  SIDEBAR_DEFAULT,
  absoluteNodePath,
  baseNameOf,
  clampSidebarWidth,
  clampTerminalHeight,
  createStore,
  detectDarkMode,
  errorText,
  formatRelativeTime,
  joinRelativePath,
  nodeKey,
  normalizeEditorPreference,
  parentPathOf,
  readRecentFiles,
  storageGet,
  storageSet,
  validateInlineName,
  writeRecentFiles,
} from './utils.js'

function makeRootNode(workspace) {
  return {
    key: nodeKey(workspace.id, ''),
    workspaceId: workspace.id,
    name: workspace.title,
    path: '',
    kind: 'workspace',
    depth: -1,
    ignored: false,
    children: null,
    expanded: true,
    loading: false,
    error: null,
  }
}

function pruneHiddenIgnored(nodes) {
  const next = {}
  const stack = Object.values(nodes)
    .filter(node => node.kind === 'workspace')
    .map(node => node.key)
  while (stack.length > 0) {
    const key = stack.pop()
    const node = nodes[key]
    if (node === undefined) continue
    if (node.ignored) {
      next[key] = { ...node, expanded: false, children: null, loading: false, error: null }
      continue
    }
    next[key] = node
    for (const childKey of node.children ?? []) stack.push(childKey)
  }
  return next
}

function pruneReachableNodes(nodes, workspace) {
  if (!workspace?.id) return {}
  const next = {}
  const rootKey = nodeKey(workspace.id, '')
  const stack = nodes[rootKey] !== undefined ? [rootKey] : []
  while (stack.length > 0) {
    const key = stack.pop()
    if (next[key] !== undefined) continue
    const node = nodes[key]
    if (node === undefined) continue
    next[key] = node
    for (const childKey of node.children ?? []) {
      if (nodes[childKey] !== undefined) stack.push(childKey)
    }
  }
  return next
}

function remapNodesForRename(nodes, workspaceId, oldPath, newPath) {
  const oldPrefix = `${oldPath}/`
  const mappings = []
  for (const [key, node] of Object.entries(nodes)) {
    if (node.workspaceId !== workspaceId || node.kind === 'workspace') continue
    if (node.path !== oldPath && !node.path.startsWith(oldPrefix)) continue
    const suffix = node.path.slice(oldPath.length)
    const nextPath = `${newPath}${suffix}`
    mappings.push({
      oldKey: key,
      newKey: nodeKey(workspaceId, nextPath),
      nextPath,
      node,
      isRoot: node.path === oldPath,
    })
  }
  if (mappings.length === 0) return nodes
  const keyMap = new Map(mappings.map(item => [item.oldKey, item.newKey]))
  const next = { ...nodes }
  for (const item of mappings) delete next[item.oldKey]
  for (const item of mappings) {
    next[item.newKey] = {
      ...item.node,
      key: item.newKey,
      path: item.nextPath,
      name: item.isRoot ? baseNameOf(item.nextPath) : item.node.name,
      children: item.node.children === null
        ? null
        : item.node.children.map(childKey => keyMap.get(childKey) ?? childKey),
    }
  }
  const parentKey = nodeKey(workspaceId, parentPathOf(oldPath))
  const parent = next[parentKey]
  if (parent !== undefined && parent.children !== null) {
    const oldChildKey = nodeKey(workspaceId, oldPath)
    const newChildKey = nodeKey(workspaceId, newPath)
    next[parentKey] = {
      ...parent,
      children: parent.children.map(childKey => (childKey === oldChildKey ? newChildKey : childKey)),
    }
  }
  return next
}

/**
 * 创建 CodeKit 控制器。
 * @param {{
 *   request: Function,
 *   streamSearch?: Function,
 *   requireAsync: (specifier: string) => Promise<any>,
 *   t: (key: string, params?: object) => string,
 *   initialLocale?: string,
 *   notify?: ((text: string, success: boolean) => boolean) | null,
 * }} deps 依赖注入。
 */
export function createController({
  request: rawRequest,
  streamSearch: rawStreamSearch = apiStreamRequest,
  requireAsync,
  t,
  initialLocale = 'zh',
  notify = null,
  insertChatReference = null,
  insertChatText = null,
  sleepIdleMs = SLEEP_IDLE_MS,
}) {
  const storedWidth = storageGet(PREF_WIDTH)
  const storedIgnored = storageGet(PREF_SHOW_IGNORED)
  const storedSidebar = storageGet(PREF_SIDEBAR)
  const storedEditorPref = normalizeEditorPreference(storageGet(PREF_EXTERNAL_EDITOR))
  const storedInlineBlame = storageGet(PREF_INLINE_BLAME)
  const storedTerminalShell = storageGet(PREF_TERMINAL_SHELL) ?? ''
  const storedTerminalHeight = storageGet(PREF_TERMINAL_HEIGHT)

  const store = createStore({
    activeChatId: null,
    workspace: null,
    bound: false,
    visible: true,
    sleeping: false,
    narrowMode: false,
    nodes: {},
    tabs: [],
    activeTabId: null,
    files: {},
    view: 'explorer',
    sidebarVisible: storedSidebar !== '0',
    sidebarWidth: storedWidth === null ? SIDEBAR_DEFAULT : clampSidebarWidth(storedWidth),
    showIgnored: storedIgnored === '1',
    loading: false,
    booted: false,
    error: null,
    maxFileBytes: MAX_FILE_BYTES_FALLBACK,
    largeFileBytes: LARGE_FILE_BYTES_FALLBACK,
    ignoredDirectories: [],
    pendingClose: null,
    recentFiles: readRecentFiles(),
    pathIndex: {
      status: 'idle',
      files: [],
      revision: 0,
      generatedAt: null,
      building: false,
      total: 0,
      truncatedWorkspaces: [],
      workspaceErrors: [],
      error: null,
      cacheError: null,
    },
    search: {
      query: '',
      replacement: '',
      showReplace: false,
      showFilters: false,
      caseSensitive: false,
      wholeWord: false,
      regex: false,
      preserveCase: false,
      useIgnore: true,
      include: '',
      exclude: '',
      scopePathPrefix: '',
      status: 'idle',
      groups: [],
      totalMatches: 0,
      totalFiles: 0,
      truncated: false,
      error: null,
      notice: null,
      warnings: [],
      tool: null,
      tookMs: null,
      collapsedFiles: {},
      replacing: false,
      confirmReplaceAll: null,
      focusTarget: 'query',
      focusTick: 0,
    },
    contextMenu: null,
    editorContextMenu: null,
    selectionCapsule: null,
    devtools: {
      open: false,
      tab: 'json',
      subMode: 'url',
      initialInput: '',
      loading: false,
      error: null,
      autoRoute: true,
    },
    inlineEdit: null,
    pendingDelete: null,
    toasts: [],
    treeFocusRequest: null,
    editorSettings: {
      open: false,
      preference: storedEditorPref,
      desktopService: false,
      detected: [],
      config: { configured: false, valid: true, error: null, label: null },
      loading: false,
      error: null,
    },
    inlineBlameEnabled: storedInlineBlame !== '0',
    blameHover: null,
    historyTabs: {},
    gitAction: null,
    terminal: {
      open: false,
      height: clampTerminalHeight(storedTerminalHeight),
      loadingRuntime: false,
      runtimeError: null,
      shells: [],
      defaultShell: '',
      selectedShell: storedTerminalShell,
      sessions: [],
      activeSessionId: null,
    },
  })

  const request = (action, payload = {}, options = undefined) => {
    const cur = store.getState()
    const body = payload !== null && typeof payload === 'object' ? { ...payload } : {}
    if (cur.activeChatId && body.sessionId === undefined) body.sessionId = cur.activeChatId
    if (cur.workspace?.id && body.workspaceId === undefined) body.workspaceId = cur.workspace.id
    return rawRequest(action, body, options)
  }

  const streamSearch = (action, payload = {}, options = undefined) => {
    const cur = store.getState()
    const body = payload !== null && typeof payload === 'object' ? { ...payload } : {}
    if (cur.activeChatId && body.sessionId === undefined) body.sessionId = cur.activeChatId
    if (cur.workspace?.id && body.workspaceId === undefined) body.workspaceId = cur.workspace.id
    return rawStreamSearch(action, body, options)
  }

  const snapshotLru = createWorkspaceSnapshotLru(WORKSPACE_SNAPSHOT_LRU_LIMIT)
  const dirtyDrafts = createDirtyDraftStore()
  const evictedCursors = new Map()
  let activeWorkspaceKey = null
  let sleepTimer = null
  let lifecycleEpoch = 0
  let syncContextCalled = false

  let booted = false
  let disposed = false
  let bootPromise = null
  let refreshPromise = null
  let treeEpoch = 0
  let treeAbort = null
  let fileSequence = 0
  const fileSequences = new Map()
  const fileAborts = new Map()
  const editorOwners = new Map()
  const pendingRevealLines = new Map()
  const pendingEditorFocus = new Set()
  const pendingSearchMatches = new Map()
  const ignoredSearchMatchIds = new Set()
  const ignoredSearchFileIds = new Set()
  const toastTimers = new Map()
  let toastSequence = 0
  let editorManager = null
  let editorLocale = initialLocale === 'zh' ? 'zh' : 'en'
  let editorDarkMode = detectDarkMode()
  let editorRuntimePromise = null
  let quickOpenRuntimePromise = null
  let devtoolsRuntimePromise = null
  let devtoolsRuntimeModule = null
  let selectionSniffTimer = null
  let selectionSniffSeq = 0
  let searchRuntimePromise = null
  let terminalRuntimePromise = null
  let terminalRuntimeModule = null
  let terminalShellsPromise = null
  let pathIndexPromise = null
  let pathIndexAbort = null
  let pathIndexTimer = null
  let pathIndexEpoch = 0
  let releasePathIndexRequested = false
  let searchRuntimeModule = null
  let searchEpoch = 0
  let searchAbort = null
  let searchTimer = null
  let searchFlushTimer = null
  let blameTimer = null
  let blameAbort = null
  let blameHoverTimer = null
  let blameHoverCloseTimer = null
  let blameHoverAbort = null
  let blameSeq = 0
  const blameCache = new Map()
  const nonGitDirs = new Map()
  const lastCursorByTab = new Map()
  const historyAborts = new Map()
  const historyDiffAborts = new Map()
  const terminalStreams = new Map()
  const terminalInstances = new Map()
  const terminalPendingWrites = new Map()
  const terminalInputQueues = new Map()
  const BLAME_CACHE_LIMIT = 64
  const BLAME_CACHE_TTL_MS = 60_000
  const NON_GIT_TTL_MS = 30_000
  const TERMINAL_PENDING_MAX_BYTES = 64 * 1024

  function loadEditorRuntime() {
    if (editorRuntimePromise !== null) return editorRuntimePromise
    if (typeof requireAsync !== 'function') return Promise.reject(new Error('编辑器模块加载不可用'))
    editorRuntimePromise = Promise.resolve()
      .then(() => requireAsync('./client.editor.js'))
      .catch(error => {
        editorRuntimePromise = null
        throw error
      })
    return editorRuntimePromise
  }

  function loadQuickOpenRuntime() {
    if (quickOpenRuntimePromise !== null) return quickOpenRuntimePromise
    if (typeof requireAsync !== 'function') return Promise.reject(new Error('快速定位模块加载不可用'))
    quickOpenRuntimePromise = Promise.resolve()
      .then(() => requireAsync('./client.quickopen.js'))
      .catch(error => {
        quickOpenRuntimePromise = null
        throw error
      })
    return quickOpenRuntimePromise
  }

  function loadDevtoolsRuntime() {
    if (devtoolsRuntimeModule !== null) return Promise.resolve(devtoolsRuntimeModule)
    if (devtoolsRuntimePromise !== null) return devtoolsRuntimePromise
    if (typeof requireAsync !== 'function') return Promise.reject(new Error('文本转换模块加载不可用'))
    devtoolsRuntimePromise = Promise.resolve()
      .then(() => requireAsync('./client.devtools.js'))
      .then(mod => {
        devtoolsRuntimeModule = mod
        return mod
      })
      .catch(error => {
        devtoolsRuntimePromise = null
        throw error
      })
    return devtoolsRuntimePromise
  }

  function clearSelectionSniffTimer() {
    selectionSniffSeq += 1
    if (selectionSniffTimer !== null) {
      clearTimeout(selectionSniffTimer)
      selectionSniffTimer = null
    }
  }

  function loadSearchRuntime() {
    if (searchRuntimePromise !== null) return searchRuntimePromise
    if (typeof requireAsync !== 'function') return Promise.reject(new Error('搜索运行时加载不可用'))
    searchRuntimePromise = Promise.resolve()
      .then(() => requireAsync('./client.search.js'))
      .catch(error => {
        searchRuntimePromise = null
        throw error
      })
    return searchRuntimePromise
  }

  function loadTerminalRuntime() {
    if (terminalRuntimeModule !== null) return Promise.resolve(terminalRuntimeModule)
    if (terminalRuntimePromise !== null) return terminalRuntimePromise
    if (typeof requireAsync !== 'function') return Promise.reject(new Error('终端运行时加载不可用'))
    terminalRuntimePromise = Promise.resolve()
      .then(() => requireAsync('./client.terminal.js'))
      .then(mod => {
        terminalRuntimeModule = mod
        return mod
      })
      .catch(error => {
        terminalRuntimePromise = null
        throw error
      })
    return terminalRuntimePromise
  }

  function patchFile(id, patch) {
    store.setState(prev => {
      const file = prev.files[id]
      if (file === undefined || !prev.tabs.some(tab => tab.id === id)) return {}
      const patchValue = typeof patch === 'function' ? patch(file) : patch
      if (patchValue === null || patchValue === undefined) return {}
      return { files: { ...prev.files, [id]: { ...file, ...patchValue } } }
    })
  }

  function setEditorLocale(locale) {
    const next = typeof locale === 'string' && locale.toLowerCase().startsWith('zh') ? 'zh' : 'en'
    editorLocale = next
    if (editorManager !== null) editorManager.setLocale(next)
  }

  function setDarkMode(isDark) {
    editorDarkMode = Boolean(isDark)
    if (editorManager !== null && typeof editorManager.setDarkMode === 'function') {
      editorManager.setDarkMode(editorDarkMode)
    }
    for (const instance of terminalInstances.values()) {
      try {
        if (typeof instance.setDarkMode === 'function') instance.setDarkMode(editorDarkMode)
        else if (typeof instance.setDark === 'function') instance.setDark(editorDarkMode)
      } catch { /* 忽略已销毁实例 */ }
    }
  }

  function cancelPendingBlame() {
    blameSeq += 1
    if (blameTimer !== null) {
      clearTimeout(blameTimer)
      blameTimer = null
    }
    if (blameAbort !== null) {
      blameAbort.abort()
      blameAbort = null
    }
  }

  function dismissBlameHover() {
    if (blameHoverTimer !== null) {
      clearTimeout(blameHoverTimer)
      blameHoverTimer = null
    }
    if (blameHoverCloseTimer !== null) {
      clearTimeout(blameHoverCloseTimer)
      blameHoverCloseTimer = null
    }
    if (blameHoverAbort !== null) {
      blameHoverAbort.abort()
      blameHoverAbort = null
    }
    if (store.getState().blameHover !== null) store.setState({ blameHover: null })
  }

  function keepBlameHoverOpen() {
    if (blameHoverCloseTimer !== null) {
      clearTimeout(blameHoverCloseTimer)
      blameHoverCloseTimer = null
    }
  }

  function scheduleBlameHoverClose() {
    if (blameHoverTimer !== null) {
      clearTimeout(blameHoverTimer)
      blameHoverTimer = null
    }
    if (blameHoverCloseTimer !== null) clearTimeout(blameHoverCloseTimer)
    blameHoverCloseTimer = setTimeout(() => {
      blameHoverCloseTimer = null
      if (!disposed) dismissBlameHover()
    }, 180)
    blameHoverCloseTimer.unref?.()
  }

  function handleBlameHover(payload) {
    if (disposed || payload === null || typeof payload !== 'object') return
    if (!store.getState().inlineBlameEnabled || payload.data?.committed !== true) return
    keepBlameHoverOpen()
    if (blameHoverTimer !== null) clearTimeout(blameHoverTimer)
    blameHoverTimer = setTimeout(() => {
      blameHoverTimer = null
      if (disposed) return
      const state = store.getState()
      if (!state.inlineBlameEnabled || state.activeTabId !== payload.tabId) return
      const tab = state.tabs.find(item => item.id === payload.tabId)
      if (tab === undefined || (tab.kind ?? 'file') !== 'file') return
      if (blameHoverAbort !== null) {
        blameHoverAbort.abort()
        blameHoverAbort = null
      }
      const abort = new AbortController()
      blameHoverAbort = abort
      const hoverData = payload.data
      store.setState({
        blameHover: {
          tabId: tab.id,
          workspaceId: tab.workspaceId,
          path: tab.path,
          name: tab.name,
          line: payload.line,
          rect: payload.rect,
          hash: hoverData.hash,
          short: hoverData.short,
          author: hoverData.author,
          authorTime: hoverData.authorTime,
          summary: hoverData.summary,
          detail: null,
          loadingDetail: true,
        },
      })
      void request('gitCommitDetail', {
        workspaceId: tab.workspaceId,
        path: tab.path,
        commit: hoverData.hash,
      }, { signal: abort.signal }).then(detail => {
        if (disposed || blameHoverAbort !== abort) return
        blameHoverAbort = null
        store.setState(prev => (prev.blameHover?.hash === hoverData.hash
          ? { blameHover: { ...prev.blameHover, detail, loadingDetail: false } }
          : {}))
      }).catch(() => {
        if (blameHoverAbort === abort) blameHoverAbort = null
        if (!disposed) {
          store.setState(prev => (prev.blameHover?.hash === hoverData.hash
            ? { blameHover: { ...prev.blameHover, loadingDetail: false } }
            : {}))
        }
      })
    }, BLAME_HOVER_DELAY_MS)
    blameHoverTimer.unref?.()
  }

  function invalidateBlameCacheForTab(tabId) {
    const prefix = `${tabId}\u0000`
    for (const key of blameCache.keys()) {
      if (key.startsWith(prefix)) blameCache.delete(key)
    }
  }

  function clearWorkspaceBlameCache(workspaceId) {
    const state = store.getState()
    for (const tab of state.tabs) {
      if (tab.workspaceId === workspaceId) invalidateBlameCacheForTab(tab.id)
    }
    const dirPrefix = `${workspaceId}\u0000`
    for (const key of nonGitDirs.keys()) {
      if (key.startsWith(dirPrefix)) nonGitDirs.delete(key)
    }
  }

  function readBlameCache(key) {
    const entry = blameCache.get(key)
    if (entry === undefined) return undefined
    if (Date.now() - entry.at > BLAME_CACHE_TTL_MS) {
      blameCache.delete(key)
      return undefined
    }
    blameCache.delete(key)
    blameCache.set(key, entry)
    return entry.value
  }

  function writeBlameCache(key, value) {
    if (blameCache.has(key)) blameCache.delete(key)
    blameCache.set(key, { value, at: Date.now() })
    while (blameCache.size > BLAME_CACHE_LIMIT) {
      const oldest = blameCache.keys().next().value
      if (oldest === undefined) break
      blameCache.delete(oldest)
    }
  }

  function formatBlameGhost(data) {
    if (data?.committed !== true) return t('blameUncommitted')
    const author = data.author || 'Unknown'
    const relative = formatRelativeTime(data.authorTime, editorLocale)
    const summary = data.summary || data.short || ''
    const head = relative ? `${author}, ${relative}` : author
    return summary ? `${head} • ${summary}` : head
  }

  function handleCursorLineChange({ id, line, lineDirty, readOnly }) {
    if (disposed || readOnly === true) return
    lastCursorByTab.set(id, { line, lineDirty: lineDirty === true })
    const state = store.getState()
    if (id !== state.activeTabId) return
    cancelPendingBlame()
    dismissBlameHover()
    const tab = state.tabs.find(item => item.id === id)
    const file = state.files[id]
    if (tab === undefined || (tab.kind ?? 'file') !== 'file' || file?.status !== 'text') return
    if (!state.inlineBlameEnabled || file.large === true || (Number(file.size) || 0) > BLAME_MAX_FILE_BYTES) {
      editorManager?.setBlameDecoration?.(id, null)
      return
    }
    if (lineDirty === true) {
      editorManager?.setBlameDecoration?.(id, {
        line,
        text: t('blameUncommitted'),
        data: { committed: false },
      })
      return
    }
    const dirKey = `${tab.workspaceId}\u0000${parentPathOf(tab.path)}`
    const nonGitAt = nonGitDirs.get(dirKey)
    if (nonGitAt !== undefined) {
      if (Date.now() - nonGitAt <= NON_GIT_TTL_MS) return
      nonGitDirs.delete(dirKey)
    }
    const cacheKey = `${id}\u0000${Math.trunc(Number(file.mtimeMs) || 0)}\u0000${line}`
    const cached = readBlameCache(cacheKey)
    if (cached !== undefined) {
      if (cached.supported !== false) {
        editorManager?.setBlameDecoration?.(id, {
          line,
          text: formatBlameGhost(cached),
          data: cached,
        })
      }
      return
    }
    const seq = blameSeq
    blameTimer = setTimeout(() => {
      blameTimer = null
      if (disposed || seq !== blameSeq) return
      const current = store.getState()
      if (!current.inlineBlameEnabled || current.activeTabId !== id) return
      const abort = new AbortController()
      blameAbort = abort
      void request('gitBlameLine', {
        workspaceId: tab.workspaceId,
        path: tab.path,
        line,
      }, { signal: abort.signal }).then(res => {
        if (disposed || seq !== blameSeq || blameAbort !== abort) return
        blameAbort = null
        if (res?.supported === false) {
          if (res.reason === 'not-git-repo') nonGitDirs.set(dirKey, Date.now())
          return
        }
        writeBlameCache(cacheKey, res)
        if (store.getState().activeTabId !== id || !store.getState().inlineBlameEnabled) return
        editorManager?.setBlameDecoration?.(id, {
          line,
          text: formatBlameGhost(res),
          data: res,
        })
      }).catch(() => {
        if (blameAbort === abort) blameAbort = null
      })
    }, BLAME_DEBOUNCE_MS)
    blameTimer.unref?.()
  }

  function toggleInlineBlame() {
    const next = !store.getState().inlineBlameEnabled
    store.setState({ inlineBlameEnabled: next })
    storageSet(PREF_INLINE_BLAME, next ? '1' : '0')
    cancelPendingBlame()
    dismissBlameHover()
    if (!next) {
      editorManager?.clearAllBlameDecorations?.()
      return
    }
    const activeId = store.getState().activeTabId
    if (activeId !== null) {
      const cursor = lastCursorByTab.get(activeId) ?? { line: 1, lineDirty: false }
      handleCursorLineChange({ id: activeId, line: cursor.line, lineDirty: cursor.lineDirty, readOnly: false })
    }
  }

  function handleSelectionChange(payload) {
    if (disposed || payload === null || typeof payload !== 'object') return
    clearSelectionSniffTimer()
    if (payload.empty === true || payload.id !== store.getState().activeTabId) {
      if (store.getState().selectionCapsule !== null) store.setState({ selectionCapsule: null })
      return
    }
    const tab = store.getState().tabs.find(item => item.id === payload.id)
    if (tab === undefined || tab.kind === 'history') {
      if (store.getState().selectionCapsule !== null) store.setState({ selectionCapsule: null })
      return
    }
    const text = typeof payload.text === 'string' && payload.text.length > 0 ? payload.text : null
    store.setState({
      selectionCapsule: {
        tabId: tab.id,
        relativePath: tab.path,
        fromLine: payload.fromLine,
        toLine: payload.toLine,
        rect: payload.rect,
        text,
        sniff: null,
      },
    })
    if (text !== null && payload.tooLong !== true) {
      const seq = selectionSniffSeq
      const timer = setTimeout(() => {
        if (disposed || seq !== selectionSniffSeq) return
        selectionSniffTimer = null
        const cur = store.getState().selectionCapsule
        if (cur === null || cur.tabId !== tab.id || cur.text !== text) return
        const sniff = sniffSelectionText(text)
        if (sniff !== null) {
          store.setState({ selectionCapsule: { ...cur, sniff } })
        }
      }, 100)
      timer.unref?.()
      selectionSniffTimer = timer
    }
  }

  function dismissSelectionCapsule() {
    clearSelectionSniffTimer()
    if (store.getState().selectionCapsule !== null) store.setState({ selectionCapsule: null })
  }

  function openDevtools({ tab = null, subMode = null, initialInput = '', useSelection = false } = {}) {
    if (disposed) return Promise.resolve(false)
    closeEditorContextMenu()
    closeTreeContextMenu()
    dismissSelectionCapsule()
    let input = typeof initialInput === 'string' ? initialInput : ''
    if (!input && useSelection) {
      const selected = getEditorSelection()
      if (selected.length > 0 && selected.length <= 2 * 1024 * 1024) input = selected
    }
    const route = input.length > 0 && tab === null ? detectPasteRoute(input) : null
    const targetTab = tab ?? route?.tab ?? 'json'
    const targetSub = subMode ?? route?.subMode ?? 'url'
    store.setState(prev => ({
      devtools: {
        ...prev.devtools,
        open: true,
        tab: targetTab,
        subMode: targetSub,
        initialInput: input,
        loading: devtoolsRuntimeModule === null,
        error: null,
      },
    }))
    return loadDevtoolsRuntime()
      .then(() => {
        if (disposed || !store.getState().devtools.open) return false
        store.setState(prev => ({ devtools: { ...prev.devtools, loading: false, error: null } }))
        return true
      })
      .catch(error => {
        if (disposed || !store.getState().devtools.open) return false
        store.setState(prev => ({
          devtools: { ...prev.devtools, loading: false, error: errorText(error) },
        }))
        return false
      })
  }

  function closeDevtools() {
    store.setState(prev => ({
      devtools: {
        ...prev.devtools,
        open: false,
        initialInput: '',
        loading: false,
        error: null,
      },
    }))
  }

  function setDevtoolsAutoRoute(enabled) {
    store.setState(prev => ({
      devtools: { ...prev.devtools, autoRoute: Boolean(enabled) },
    }))
  }

  async function sendDevtoolsOutputToChat(text, title = '') {
    if (disposed || typeof text !== 'string' || text.length === 0) return false
    const chatId = store.getState().activeChatId
    let inserted = false
    if (typeof insertChatText === 'function' && chatId) {
      try {
        inserted = insertChatText(chatId, text, title ? { title } : undefined) === true
      } catch {
        inserted = false
      }
    }
    if (inserted) {
      flashFileNotice(t('dtSentToChat'), 'success')
      return true
    }
    await copyText(text, t('dtCopiedFallback'))
    return false
  }

  async function runEditorTransform(actionId, explicitTabId = null) {
    if (disposed) return false
    const state = store.getState()
    const targetId = explicitTabId ?? state.activeTabId
    if (!targetId) return false
    const tab = state.tabs.find(item => item.id === targetId)
    if (tab === undefined || tab.kind === 'history') return false
    closeEditorContextMenu()
    if (actionId === 'open-devtools') {
      const sel = editorManager?.getSelectedText?.(targetId) ?? ''
      return openDevtools({ initialInput: sel, useSelection: false })
    }
    const file = state.files[targetId]
    if (tab.kind === 'revision' || file?.readOnly === true) {
      flashFileNotice(t('readOnly'), 'error')
      return false
    }
    const isJsonFile = /\.(json|jsonc)$/iu.test(tab.name || tab.path || '')
    const canWholeDoc = (actionId === 'json-format' || actionId === 'json-minify') && isJsonFile
    const range = editorManager?.getSelectionLineRange?.(targetId) ?? { hasSelection: false }
    const selected = range.hasSelection ? (editorManager?.getSelectedText?.(targetId) ?? '') : ''
    const wholeDoc = !range.hasSelection && canWholeDoc
    if (!wholeDoc && selected.length === 0) {
      flashFileNotice(t('dtNoSelection'), 'error')
      return false
    }
    const sourceText = wholeDoc ? (editorManager?.getRawText?.(targetId) ?? '') : selected
    const epoch = lifecycleEpoch
    try {
      const mod = await loadDevtoolsRuntime()
      if (disposed || epoch !== lifecycleEpoch) return false
      if (!wholeDoc && (editorManager?.getSelectedText?.(targetId) ?? '') !== sourceText) return false
      const result = mod.applyInPlaceTransform(actionId, sourceText)
      const ok = editorManager?.replaceSelectionText?.(targetId, result, { wholeDocument: wholeDoc }) === true
      if (ok) flashFileNotice(t('dtTransformApplied'), 'success')
      return ok
    } catch (error) {
      flashFileNotice(errorText(error), 'error')
      return false
    }
  }

  function openEditorContextMenu(tabId, position) {
    if (disposed) return
    const tab = store.getState().tabs.find(item => item.id === tabId)
    if (tab === undefined || tab.kind === 'history') return
    const range = editorManager?.getSelectionLineRange?.(tabId) ?? { hasSelection: false, fromLine: 1, toLine: 1 }
    store.setState({
      contextMenu: null,
      editorContextMenu: {
        tabId,
        workspaceId: tab.workspaceId,
        relativePath: tab.path,
        name: tab.name,
        hasSelection: range.hasSelection === true,
        fromLine: range.fromLine,
        toLine: range.toLine,
        x: Number(position?.x) || 0,
        y: Number(position?.y) || 0,
      },
    })
  }

  function closeEditorContextMenu() {
    if (store.getState().editorContextMenu !== null) store.setState({ editorContextMenu: null })
  }

  async function addToChat({ relativePath, kind = 'file', fromLine = null, toLine = null } = {}) {
    if (disposed) return false
    const formatted = formatChatReference({ relativePath, kind, fromLine, toLine })
    if (formatted === null) return false
    const chatId = store.getState().activeChatId
    let inserted = false
    if (typeof insertChatReference === 'function' && chatId) {
      try {
        inserted = insertChatReference(chatId, formatted) === true
      } catch {
        inserted = false
      }
    }
    dismissSelectionCapsule()
    closeEditorContextMenu()
    closeTreeContextMenu()
    if (inserted) {
      flashFileNotice(t('chatRefAdded', { ref: formatted.ref }), 'success')
      return true
    }
    await copyText(formatted.ref, t('chatRefCopiedFallback', { ref: formatted.ref }))
    return false
  }

  function addActiveEditorToChat(explicitTabId = null) {
    const state = store.getState()
    const targetId = explicitTabId ?? state.activeTabId
    if (!targetId) return Promise.resolve(false)
    const tab = state.tabs.find(item => item.id === targetId)
    if (tab === undefined || tab.kind === 'history') return Promise.resolve(false)
    const range = editorManager?.getSelectionLineRange?.(targetId) ?? { hasSelection: false, fromLine: 1, toLine: 1 }
    if (range.hasSelection) {
      return addToChat({ relativePath: tab.path, kind: 'file', fromLine: range.fromLine, toLine: range.toLine })
    }
    return addToChat({ relativePath: tab.path, kind: 'file' })
  }

  function ensureEditorManager(runtime) {
    if (editorManager !== null) return editorManager
    editorManager = runtime.createEditorWorkspace({
      loadChunk: specifier => requireAsync(specifier),
      getLocale: () => editorLocale,
      darkMode: editorDarkMode,
      onDirtyChange: (id, dirty) => {
        const wsKey = activeWorkspaceKey
        const tab = store.getState().tabs.find(item => item.id === id)
        if (!dirty && wsKey && tab) dirtyDrafts.delete(wsKey, tab.path)
        patchFile(id, file => (file.dirty === dirty ? null : { dirty }))
      },
      onCursorLineChange: payload => handleCursorLineChange(payload),
      onBlameHover: payload => handleBlameHover(payload),
      onBlameHoverLeave: () => scheduleBlameHoverClose(),
      onSelectionChange: payload => handleSelectionChange(payload),
      onAddToChatShortcut: tabId => { void addActiveEditorToChat(tabId) },
      onTabEvicted: (id, cursor) => {
        evictedCursors.set(id, cursor)
        patchFile(id, file => (file.dirty === true ? null : { editorReady: false, text: undefined, evicted: true }))
      },
    })
    return editorManager
  }

  // ------------------------------------------------------------ Toast 提示

  function dismissToast(id) {
    const timer = toastTimers.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      toastTimers.delete(id)
    }
    store.setState(prev => {
      const next = prev.toasts.filter(item => item.id !== id)
      return next.length === prev.toasts.length ? {} : { toasts: next }
    })
  }

  function flashFileNotice(text, tone = 'info') {
    if (disposed || typeof text !== 'string' || text.length === 0) return
    const normalizedTone = tone === 'error' ? 'error' : (tone === 'success' ? 'success' : 'info')
    if (typeof notify === 'function') {
      try {
        if (notify(text, normalizedTone === 'success') === true) return
      } catch {
        // 原生通知不可用时退回面板悬浮 Toast。
      }
    }
    toastSequence += 1
    const id = toastSequence
    store.setState(prev => ({
      toasts: [...prev.toasts.slice(-3), { id, text, tone: normalizedTone }],
    }))
    const timer = setTimeout(() => {
      toastTimers.delete(id)
      if (!disposed) dismissToast(id)
    }, normalizedTone === 'error' ? 6000 : 3500)
    timer.unref?.()
    toastTimers.set(id, timer)
  }

  function clearFileNotice() {
    for (const timer of toastTimers.values()) clearTimeout(timer)
    toastTimers.clear()
    if (store.getState().toasts.length > 0) store.setState({ toasts: [] })
  }

  // ------------------------------------------------------------ 路径索引

  function pathIndexStateFrom(data, previous) {
    const omitted = data?.filesOmitted === true || data?.unchanged === true
    let files = previous.files
    if (!omitted && Array.isArray(data?.files)) {
      files = []
      for (const item of data.files) {
        if (item === null || typeof item !== 'object') continue
        if (typeof item.workspaceId !== 'string' || typeof item.relativePath !== 'string' || typeof item.fileName !== 'string') continue
        files.push({
          workspaceId: item.workspaceId,
          relativePath: item.relativePath,
          fileName: item.fileName,
          lowerFileName: item.fileName.toLowerCase(),
        })
      }
    }
    const stats = data?.stats !== null && typeof data?.stats === 'object' ? data.stats : {}
    const truncatedWorkspaces = Array.isArray(stats.truncatedWorkspaces)
      ? stats.truncatedWorkspaces.filter(item => typeof item === 'string')
      : []
    const workspaceErrors = []
    if (Array.isArray(stats.workspaceErrors)) {
      for (const item of stats.workspaceErrors) {
        if (item === null || typeof item !== 'object') continue
        if (typeof item.workspaceId !== 'string' || typeof item.message !== 'string') continue
        workspaceErrors.push({ workspaceId: item.workspaceId, message: item.message })
      }
    }
    const building = data?.building === true
    const total = omitted && Number.isFinite(stats.total) ? stats.total : files.length
    return {
      status: building && files.length === 0 ? 'loading' : 'ready',
      files,
      revision: Number.isSafeInteger(data?.revision) ? data.revision : previous.revision,
      generatedAt: Number.isFinite(data?.generatedAt) ? data.generatedAt : previous.generatedAt,
      building,
      total,
      truncatedWorkspaces,
      workspaceErrors,
      error: typeof data?.error === 'string' && data.error.length > 0 ? data.error : null,
      cacheError: typeof data?.cacheError === 'string' && data.cacheError.length > 0 ? data.cacheError : null,
    }
  }

  function schedulePathIndexPoll(epoch) {
    if (pathIndexTimer !== null) clearTimeout(pathIndexTimer)
    pathIndexTimer = setTimeout(() => {
      pathIndexTimer = null
      if (!disposed && epoch === pathIndexEpoch) void loadPathIndex({ acquire: false, metadataOnly: true })
    }, PATH_INDEX_POLL_MS)
  }

  function clearPathIndexState() {
    const current = store.getState().pathIndex
    if (current.files.length === 0 && current.status === 'idle' && current.building !== true) return
    store.setState(prev => ({
      pathIndex: {
        ...prev.pathIndex,
        status: 'idle',
        files: [],
        building: false,
        total: 0,
        truncatedWorkspaces: [],
        workspaceErrors: [],
        error: null,
        cacheError: null,
      },
    }))
  }

  function settlePathIndexRelease() {
    if (!releasePathIndexRequested) return
    if (pathIndexPromise !== null || store.getState().pathIndex.building === true) return
    releasePathIndexRequested = false
    clearPathIndexState()
  }

  async function prefetchPathIndex() {
    if (disposed || pathIndexPromise !== null) return
    const abort = new AbortController()
    pathIndexAbort = abort
    try {
      await request('pathIndex', { includeFiles: false }, { signal: abort.signal })
    } catch {
      // 预取只用于触发宿主缓存读取与后台重建。
    } finally {
      if (pathIndexAbort === abort) pathIndexAbort = null
    }
  }

  function releasePathIndex() {
    if (disposed) return
    if (pathIndexTimer !== null) {
      clearTimeout(pathIndexTimer)
      pathIndexTimer = null
    }
    if (pathIndexAbort !== null) {
      pathIndexAbort.abort()
      pathIndexAbort = null
    }
    pathIndexEpoch += 1
    pathIndexPromise = null
    releasePathIndexRequested = false
    clearPathIndexState()
  }

  async function loadPathIndex(options = {}) {
    if (disposed) return null
    if (options?.acquire !== false) releasePathIndexRequested = false
    if (pathIndexPromise !== null) return pathIndexPromise
    if (pathIndexTimer !== null) {
      clearTimeout(pathIndexTimer)
      pathIndexTimer = null
    }
    const epoch = pathIndexEpoch
    const current = store.getState().pathIndex
    const hasLocalFiles = current.files.length > 0
    const metadataOnly = options?.metadataOnly === true
    if (current.status === 'idle') {
      store.setState(prev => ({ pathIndex: { ...prev.pathIndex, status: 'loading' } }))
    }
    const payload = {}
    if (metadataOnly) {
      payload.includeFiles = false
      if (hasLocalFiles) payload.sinceRevision = current.revision
    } else if (hasLocalFiles && Number.isSafeInteger(current.revision)) {
      payload.sinceRevision = current.revision
    }
    const pending = (async () => {
      const abort = new AbortController()
      pathIndexAbort = abort
      try {
        const data = await request('pathIndex', payload, { signal: abort.signal })
        if (disposed || epoch !== pathIndexEpoch) return store.getState().pathIndex
        let next = null
        store.setState(prev => {
          next = pathIndexStateFrom(data, prev.pathIndex)
          return { pathIndex: next }
        })
        if (next?.building === true) {
          schedulePathIndexPoll(epoch)
        } else if (metadataOnly && !releasePathIndexRequested && (next?.files.length === 0 || (Number.isSafeInteger(data?.revision) && data.revision !== current.revision))) {
          // 后台构建结束或 revision 前进后，只拉一次完整文件列表。
          const full = await request('pathIndex', hasLocalFiles ? { sinceRevision: current.revision } : {}, { signal: abort.signal })
          if (!disposed && epoch === pathIndexEpoch) {
            store.setState(prev => {
              next = pathIndexStateFrom(full, prev.pathIndex)
              return { pathIndex: next }
            })
          }
        }
        return next
      } catch (error) {
        if (disposed || epoch !== pathIndexEpoch || error?.name === 'AbortError') return store.getState().pathIndex
        let next = null
        store.setState(prev => {
          next = {
            ...prev.pathIndex,
            status: prev.pathIndex.files.length > 0 ? 'ready' : 'error',
            building: false,
            error: errorText(error),
          }
          return { pathIndex: next }
        })
        return next
      } finally {
        if (pathIndexAbort === abort) pathIndexAbort = null
        if (pathIndexPromise === pending) {
          pathIndexPromise = null
          settlePathIndexRelease()
        }
      }
    })()
    pathIndexPromise = pending
    return pending
  }

  async function refreshPathIndex() {
    if (disposed) return null
    releasePathIndexRequested = false
    pathIndexEpoch += 1
    const epoch = pathIndexEpoch
    if (pathIndexTimer !== null) {
      clearTimeout(pathIndexTimer)
      pathIndexTimer = null
    }
    if (pathIndexPromise !== null) await pathIndexPromise.catch(() => {})
    if (disposed || epoch !== pathIndexEpoch) return store.getState().pathIndex
    store.setState(prev => ({
      pathIndex: {
        ...prev.pathIndex,
        building: true,
        status: prev.pathIndex.files.length > 0 ? 'ready' : 'loading',
        error: null,
      },
    }))
    const abort = new AbortController()
    pathIndexAbort = abort
    try {
      const data = await request('refreshPathIndex', {}, { signal: abort.signal })
      if (disposed || epoch !== pathIndexEpoch) return store.getState().pathIndex
      let next = null
      store.setState(prev => {
        next = pathIndexStateFrom(data, prev.pathIndex)
        return { pathIndex: next }
      })
      settlePathIndexRelease()
      return next
    } catch (error) {
      if (disposed || epoch !== pathIndexEpoch || error?.name === 'AbortError') return store.getState().pathIndex
      let next = null
      store.setState(prev => {
        next = {
          ...prev.pathIndex,
          status: prev.pathIndex.files.length > 0 ? 'ready' : 'error',
          building: false,
          error: errorText(error),
        }
        return { pathIndex: next }
      })
      settlePathIndexRelease()
      return next
    } finally {
      if (pathIndexAbort === abort) pathIndexAbort = null
    }
  }

  // ------------------------------------------------------------ MRU & 定位

  function recordRecentFile(workspaceId, relativePath, fileName) {
    if (disposed) return
    const key = nodeKey(workspaceId, relativePath)
    const previous = store.getState().recentFiles
    const next = [
      { workspaceId, relativePath, fileName, openedAt: Date.now() },
      ...previous.filter(item => nodeKey(item.workspaceId, item.relativePath) !== key),
    ].slice(0, RECENT_LIMIT)
    store.setState({ recentFiles: next })
    writeRecentFiles(next)
  }

  function applyPendingRevealLine(id) {
    const line = pendingRevealLines.get(id)
    if (line === undefined) return
    const state = store.getState()
    if (!state.tabs.some(tab => tab.id === id)) {
      pendingRevealLines.delete(id)
      return
    }
    const file = state.files[id]
    if (file?.status === 'text' && file.editorReady === true && editorManager !== null) {
      if (editorManager.revealLine(id, line) !== false) pendingRevealLines.delete(id)
      return
    }
    if (file !== undefined && (file.status === 'error' || file.status === 'binary' || file.status === 'too-large'
      || (file.status === 'text' && file.editorError !== null && file.editorError !== undefined))) {
      pendingRevealLines.delete(id)
    }
  }

  function applyPendingEditorFocus(id) {
    if (!pendingEditorFocus.has(id)) return false
    const state = store.getState()
    const tab = state.tabs.find(item => item.id === id)
    const file = state.files[id]
    if (tab === undefined) {
      pendingEditorFocus.delete(id)
      return false
    }
    if (file?.status === 'text' && file.editorReady === true && editorManager !== null) {
      if (editorManager.focus(id) === true) {
        pendingEditorFocus.delete(id)
        return true
      }
      return false
    }
    if (file !== undefined && (file.status === 'error' || file.status === 'binary' || file.status === 'too-large'
      || (file.status === 'text' && file.editorError !== null && file.editorError !== undefined))) {
      pendingEditorFocus.delete(id)
    }
    return false
  }

  function applyPendingSearchMatch(id) {
    const pending = pendingSearchMatches.get(id)
    if (pending === undefined) return false
    const state = store.getState()
    const tab = state.tabs.find(item => item.id === id)
    const file = state.files[id]
    if (tab === undefined) {
      pendingSearchMatches.delete(id)
      return false
    }
    if (file?.status === 'text' && file.editorReady === true && editorManager !== null) {
      const applied = typeof editorManager.highlightMatch === 'function'
        ? editorManager.highlightMatch(id, pending.lineNumber, pending.start, pending.end) !== false
        : editorManager.revealLine(id, pending.lineNumber) !== false
      if (applied) pendingSearchMatches.delete(id)
      return applied
    }
    if (file !== undefined && (file.status === 'error' || file.status === 'binary' || file.status === 'too-large'
      || (file.status === 'text' && file.editorError !== null && file.editorError !== undefined))) {
      pendingSearchMatches.delete(id)
    }
    return false
  }

  function notifyEditorMounted(id) {
    applyPendingSearchMatch(id)
    applyPendingEditorFocus(id)
  }

  function getEditorSelection() {
    const state = store.getState()
    const activeId = state.activeTabId
    if (activeId === null || editorManager === null) return ''
    const file = state.files[activeId]
    if (file?.status !== 'text' || file.editorReady !== true) return ''
    if (typeof editorManager.getSelectedText !== 'function') return ''
    return editorManager.getSelectedText(activeId)
  }

  function jumpToLine(tabId, line) {
    const numeric = Number(line)
    if (!Number.isFinite(numeric) || numeric < 1) return false
    const state = store.getState()
    if (!state.tabs.some(tab => tab.id === tabId)) return false
    pendingRevealLines.set(tabId, Math.trunc(numeric))
    applyPendingRevealLine(tabId)
    return true
  }

  async function openQuickFile(entry, line = null) {
    if (disposed || entry === null || typeof entry !== 'object') return false
    if (typeof entry.workspaceId !== 'string' || typeof entry.relativePath !== 'string' || typeof entry.fileName !== 'string') return false
    const id = nodeKey(entry.workspaceId, entry.relativePath)
    const numeric = Number(line)
    if (Number.isFinite(numeric) && numeric >= 1) pendingRevealLines.set(id, Math.trunc(numeric))
    pendingEditorFocus.add(id)
    await openFile({
      kind: 'file',
      workspaceId: entry.workspaceId,
      path: entry.relativePath,
      name: entry.fileName,
    })
    applyPendingRevealLine(id)
    const loaded = store.getState().files[id]
    if (loaded?.status === 'text') applyPendingEditorFocus(id)
    else if (loaded !== undefined) pendingEditorFocus.delete(id)
    return true
  }

  async function openSearchMatch(match) {
    if (disposed || match === null || typeof match !== 'object') return false
    if (typeof match.workspaceId !== 'string' || typeof match.relativePath !== 'string' || typeof match.fileName !== 'string') return false
    const id = nodeKey(match.workspaceId, match.relativePath)
    pendingSearchMatches.set(id, {
      lineNumber: Number(match.lineNumber) || 1,
      start: Number(match.start) || 0,
      end: Number(match.end) || 0,
    })
    pendingEditorFocus.add(id)
    await openFile({
      kind: 'file',
      workspaceId: match.workspaceId,
      path: match.relativePath,
      name: match.fileName,
    })
    applyPendingSearchMatch(id)
    const loaded = store.getState().files[id]
    if (loaded?.status === 'text') applyPendingEditorFocus(id)
    else if (loaded !== undefined) {
      pendingEditorFocus.delete(id)
      pendingSearchMatches.delete(id)
    }
    return true
  }

  // ------------------------------------------------------------ 全局搜索与替换

  async function ensureSearchRuntime() {
    if (searchRuntimeModule !== null) return searchRuntimeModule
    const module = await loadSearchRuntime()
    searchRuntimeModule = module
    return module
  }

  function cancelActiveSearch() {
    ignoredSearchMatchIds.clear()
    ignoredSearchFileIds.clear()
    searchEpoch += 1
    if (searchTimer !== null) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    if (searchFlushTimer !== null) {
      clearTimeout(searchFlushTimer)
      searchFlushTimer = null
    }
    if (searchAbort !== null) {
      searchAbort.abort()
      searchAbort = null
    }
  }

  function scheduleSearch() {
    if (disposed) return
    cancelActiveSearch()
    const query = store.getState().search.query
    if (query.length === 0) {
      store.setState(prev => ({
        search: {
          ...prev.search,
          status: 'idle',
          groups: [],
          totalMatches: 0,
          totalFiles: 0,
          truncated: false,
          error: null,
          notice: null,
          tool: null,
          tookMs: null,
          collapsedFiles: {},
        },
      }))
      return
    }
    store.setState(prev => ({
      search: {
        ...prev.search,
        status: 'searching',
        groups: [],
        totalMatches: 0,
        totalFiles: 0,
        truncated: false,
        error: null,
        notice: null,
        warnings: [],
        tool: null,
        tookMs: null,
        collapsedFiles: {},
        confirmReplaceAll: null,
      },
    }))
    searchTimer = setTimeout(() => {
      searchTimer = null
      void runSearch()
    }, SEARCH_DEBOUNCE_MS)
  }

  function searchRequestOptions(search) {
    return {
      query: search.query,
      caseSensitive: search.caseSensitive === true,
      wholeWord: search.wholeWord === true,
      regex: search.regex === true,
      include: search.include,
      exclude: search.exclude,
      useIgnore: search.useIgnore !== false,
      scopePathPrefix: search.scopePathPrefix ?? '',
    }
  }

  async function runSearch() {
    if (disposed) return null
    cancelActiveSearch()
    const epoch = searchEpoch
    const abort = new AbortController()
    searchAbort = abort
    const snapshot = store.getState()
    const search = snapshot.search
    const currentWorkspace = snapshot.workspace
    if (currentWorkspace === null) {
      searchAbort = null
      return null
    }
    const scopePathPrefix = typeof search.scopePathPrefix === 'string' ? search.scopePathPrefix : ''
    if (search.query.length === 0) {
      searchAbort = null
      return null
    }
    const finish = () => {
      if (searchAbort === abort) searchAbort = null
    }
    let runtime
    try {
      runtime = await ensureSearchRuntime()
    } catch (error) {
      finish()
      if (epoch !== searchEpoch || disposed) return null
      store.setState(prev => ({
        search: { ...prev.search, status: 'error', error: t('searchRuntimeError', { message: errorText(error) }) },
      }))
      return null
    }
    if (disposed || epoch !== searchEpoch) {
      finish()
      return null
    }
    let compiled
    try {
      compiled = runtime.compileSearchPattern({
        query: search.query,
        caseSensitive: search.caseSensitive,
        wholeWord: search.wholeWord,
        regex: search.regex,
      })
    } catch (error) {
      finish()
      store.setState(prev => ({
        search: { ...prev.search, status: 'error', error: t('searchFailed', { message: errorText(error) }) },
      }))
      return null
    }
    if (compiled === null) {
      finish()
      return null
    }
    const filters = runtime.parseSearchFilters(search.include, search.exclude)
    const workspaceOrder = new Map([[currentWorkspace.id, 0]])
    const workspaceTitles = new Map([[currentWorkspace.id, currentWorkspace.title]])
    const workspaceMap = new Map()
    const uniqueFiles = new Set()
    let totalMatches = 0
    const addMatch = event => {
      if (event === null || typeof event !== 'object') return false
      const workspaceId = event.workspaceId
      const relativePath = event.relativePath
      if (typeof workspaceId !== 'string' || typeof relativePath !== 'string') return false
      const workspaceTitle = workspaceTitles.get(workspaceId) ?? workspaceId
      let workspace = workspaceMap.get(workspaceId)
      if (workspace === undefined) {
        workspace = { workspaceId, workspaceTitle, count: 0, files: new Map() }
        workspaceMap.set(workspaceId, workspace)
      }
      const fileId = nodeKey(workspaceId, relativePath)
      let file = workspace.files.get(fileId)
      if (file === undefined) {
        file = {
          id: fileId,
          workspaceId,
          workspaceTitle,
          relativePath,
          fileName: relativePath.slice(relativePath.lastIndexOf('/') + 1),
          count: 0,
          matches: [],
        }
        workspace.files.set(fileId, file)
      }
      const lineNumber = Number(event.lineNumber) || 0
      const start = Number(event.start) || 0
      const end = Number(event.end) || 0
      const rawLineText = typeof event.lineText === 'string' ? event.lineText : ''
      let lineText = rawLineText
      let clipStart = Number.isFinite(event.clipStart) ? Math.max(0, Math.trunc(event.clipStart)) : null
      let lineLength = Number.isFinite(event.lineLength) ? Math.max(0, Math.trunc(event.lineLength)) : null
      let matchText = typeof event.matchText === 'string' ? event.matchText : ''
      let matchTextTruncated = event.matchTextTruncated === true
      if (clipStart === null || lineLength === null) {
        const snippet = runtime.makeMatchSnippet(rawLineText, start, end)
        lineText = snippet.lineText
        clipStart = snippet.clipStart
        lineLength = snippet.lineLength
        matchText = snippet.matchText
        matchTextTruncated = snippet.matchTextTruncated
      }
      lineLength = Math.max(lineLength, clipStart + lineText.length)
      file.matches.push({
        id: `${fileId}\u0000${lineNumber}\u0000${start}\u0000${end}`,
        workspaceId,
        workspaceTitle,
        relativePath,
        fileName: file.fileName,
        lineNumber,
        column: start + 1,
        start,
        end,
        lineText,
        clipStart,
        lineLength,
        matchText,
        matchTextTruncated,
      })
      file.count += 1
      workspace.count += 1
      uniqueFiles.add(fileId)
      totalMatches += 1
      return true
    }
    const makeGroups = () => [...workspaceMap.values()]
      .sort((left, right) => {
        const a = workspaceOrder.get(left.workspaceId) ?? Number.MAX_SAFE_INTEGER
        const b = workspaceOrder.get(right.workspaceId) ?? Number.MAX_SAFE_INTEGER
        return a !== b ? a - b : left.workspaceTitle.localeCompare(right.workspaceTitle)
      })
      .map(workspace => ({
        workspaceId: workspace.workspaceId,
        workspaceTitle: workspace.workspaceTitle,
        count: workspace.count,
        files: [...workspace.files.values()]
          .map(file => ({
            ...file,
            matches: [...file.matches].sort((a, b) => (a.lineNumber - b.lineNumber) || (a.start - b.start)),
          }))
          .sort((left, right) => left.relativePath.toLowerCase().localeCompare(right.relativePath.toLowerCase())),
      }))
    const publish = (status, extra = {}) => {
      if (disposed || epoch !== searchEpoch) return
      store.setState(prev => ({
        search: {
          ...prev.search,
          status,
          groups: makeGroups(),
          totalMatches,
          totalFiles: uniqueFiles.size,
          ...extra,
        },
      }))
    }
    const openTexts = []
    const skipFiles = []
    for (const tab of snapshot.tabs) {
      const file = snapshot.files[tab.id]
      if (file?.status !== 'text') continue
      let raw = null
      if (file.editorReady === true && editorManager !== null && typeof editorManager.getRawText === 'function') {
        raw = editorManager.getRawText(tab.id)
      } else if (file.dirty === true && typeof file.text === 'string') {
        raw = file.text
      }
      if (typeof raw === 'string') {
        openTexts.push({ tab, text: raw })
        skipFiles.push({ workspaceId: tab.workspaceId, relativePath: tab.path })
      }
    }
    let localTruncated = false
    localLoop:
    for (const { tab, text } of openTexts) {
      if (tab.workspaceId !== currentWorkspace.id) continue
      if (scopePathPrefix !== '' && !tab.path.startsWith(scopePathPrefix)) continue
      if (!runtime.pathMatchesFilters(tab.path, filters)) continue
      const lines = text.split(/\r\n|\n|\r/u)
      for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        if (epoch !== searchEpoch || disposed) return null
        const line = lines[lineIndex]
        for (const match of runtime.findMatchesInLine(line, compiled)) {
          if (match.end <= match.start) continue
          if (totalMatches >= SEARCH_RESULT_LIMIT) {
            localTruncated = true
            break localLoop
          }
          addMatch({
            workspaceId: tab.workspaceId,
            relativePath: tab.path,
            lineNumber: lineIndex + 1,
            start: match.start,
            end: match.end,
            lineText: line,
            matchText: match.text,
          })
        }
      }
    }
    if (totalMatches >= SEARCH_RESULT_LIMIT) localTruncated = true
    publish('searching', {
      error: null,
      notice: null,
      truncated: localTruncated,
      warnings: [],
      tool: null,
      tookMs: null,
      collapsedFiles: {},
    })
    if (localTruncated) {
      finish()
      publish('done', { truncated: true, tool: 'node', tookMs: 0 })
      return null
    }
    const remaining = Math.max(0, SEARCH_RESULT_LIMIT - totalMatches)
    let hostDone = null
    let streamError = null
    const scheduleFlush = () => {
      if (searchFlushTimer !== null) return
      searchFlushTimer = setTimeout(() => {
        searchFlushTimer = null
        if (epoch === searchEpoch && !disposed) publish('searching')
      }, SEARCH_FLUSH_MS)
    }
    try {
      await streamSearch('searchText', {
        ...searchRequestOptions(search),
        skipFiles,
        maxResults: remaining,
      }, {
        signal: abort.signal,
        onEvent: event => {
          if (epoch !== searchEpoch || disposed) return
          if (event?.type === 'match') {
            if (totalMatches < SEARCH_RESULT_LIMIT && addMatch(event)) scheduleFlush()
          } else if (event?.type === 'done') {
            hostDone = event
          } else if (event?.type === 'error') {
            streamError = new Error(typeof event.message === 'string' ? event.message : '搜索流返回错误')
          }
        },
      })
      if (searchFlushTimer !== null) {
        clearTimeout(searchFlushTimer)
        searchFlushTimer = null
      }
      if (epoch !== searchEpoch || disposed) {
        finish()
        return null
      }
      if (streamError !== null) throw streamError
      finish()
      publish('done', {
        truncated: localTruncated || hostDone?.truncated === true || totalMatches >= SEARCH_RESULT_LIMIT,
        error: null,
        warnings: Array.isArray(hostDone?.errors) ? hostDone.errors : [],
        tool: hostDone?.tool ?? 'node',
        tookMs: Number.isFinite(hostDone?.tookMs) ? hostDone.tookMs : 0,
      })
      return null
    } catch (error) {
      if (searchFlushTimer !== null) {
        clearTimeout(searchFlushTimer)
        searchFlushTimer = null
      }
      finish()
      if (epoch !== searchEpoch || disposed || error?.name === 'AbortError') return null
      publish('error', { error: t('searchFailed', { message: errorText(error) }), truncated: false })
      return null
    }
  }

  function setSearchField(field, value) {
    if (field !== 'query' && field !== 'replacement' && field !== 'include' && field !== 'exclude') return
    if (store.getState().search.replacing) return
    const text = typeof value === 'string' ? value : String(value ?? '')
    store.setState(prev => ({
      search: {
        ...prev.search,
        [field]: text,
        notice: field === 'replacement' ? prev.search.notice : null,
        error: field === 'replacement' ? prev.search.error : null,
      },
    }))
    if (field !== 'replacement') scheduleSearch()
  }

  function toggleSearchOption(option) {
    const allowed = new Set(['caseSensitive', 'wholeWord', 'regex', 'preserveCase', 'useIgnore', 'showReplace', 'showFilters'])
    if (!allowed.has(option)) return
    if (store.getState().search.replacing) return
    store.setState(prev => ({
      search: { ...prev.search, [option]: prev.search[option] !== true },
    }))
    if (option !== 'preserveCase' && option !== 'showReplace' && option !== 'showFilters') scheduleSearch()
  }

  function setSearchPanelOption(option, value) {
    if (option !== 'showReplace' && option !== 'showFilters') return
    store.setState(prev => ({ search: { ...prev.search, [option]: Boolean(value) } }))
  }

  function openSearchPanel({ replace = false, prefill = null } = {}) {
    const normalized = typeof prefill === 'string' ? prefill.replace(/\r\n|\r|\n/gu, ' ') : ''
    const selected = normalized.length > 0 ? normalized.slice(0, 1024) : null
    store.setState(prev => ({
      view: 'search',
      sidebarVisible: true,
      search: {
        ...prev.search,
        ...(replace ? { showReplace: true } : {}),
        ...(selected !== null ? { query: selected, notice: null, error: null } : {}),
        focusTarget: replace ? 'replace' : 'query',
        focusTick: prev.search.focusTick + 1,
      },
    }))
    storageSet(PREF_SIDEBAR, '1')
    if (selected !== null) scheduleSearch()
  }

  function focusSearchInput(target = 'query') {
    store.setState(prev => ({
      view: 'search',
      sidebarVisible: true,
      search: {
        ...prev.search,
        ...(target === 'replace' ? { showReplace: true } : {}),
        focusTarget: target === 'replace' ? 'replace' : 'query',
        focusTick: prev.search.focusTick + 1,
      },
    }))
    storageSet(PREF_SIDEBAR, '1')
  }

  function clearSearchResults() {
    cancelActiveSearch()
    store.setState(prev => ({
      search: {
        ...prev.search,
        status: 'idle',
        groups: [],
        totalMatches: 0,
        totalFiles: 0,
        truncated: false,
        error: null,
        notice: null,
        warnings: [],
        tool: null,
        tookMs: null,
        collapsedFiles: {},
        confirmReplaceAll: null,
      },
    }))
  }

  function toggleSearchFile(fileId) {
    store.setState(prev => {
      const collapsed = prev.search.collapsedFiles[fileId] !== false
      return {
        search: {
          ...prev.search,
          collapsedFiles: { ...prev.search.collapsedFiles, [fileId]: !collapsed },
        },
      }
    })
  }

  function setAllSearchCollapsed(collapsed) {
    store.setState(prev => {
      const collapsedFiles = {}
      for (const group of prev.search.groups) {
        for (const file of group.files) collapsedFiles[file.id] = collapsed
      }
      return { search: { ...prev.search, collapsedFiles } }
    })
  }

  function recomputeSearchGroups(groups) {
    const normalized = []
    let totalMatches = 0
    const fileIds = new Set()
    for (const group of groups) {
      if (group.files.length === 0) continue
      let count = 0
      for (const file of group.files) {
        fileIds.add(file.id)
        count += file.count
        totalMatches += file.count
      }
      normalized.push({ ...group, count })
    }
    return { groups: normalized, totalMatches, totalFiles: fileIds.size }
  }

  function removeSearchMatchById(matchId, fileId = null, notice = null) {
    store.setState(prev => {
      const groups = prev.search.groups.map(group => ({
        ...group,
        files: group.files.map(file => {
          const matches = file.matches.filter(match => match.id !== matchId)
          return { ...file, matches, count: matches.length }
        }).filter(file => file.matches.length > 0),
      }))
      const totals = recomputeSearchGroups(groups)
      return {
        search: {
          ...prev.search,
          ...totals,
          status: totals.totalMatches > 0 ? prev.search.status : 'done',
          notice: notice ?? prev.search.notice,
        },
      }
    })
    if (fileId !== null) ignoredSearchFileIds.add(fileId)
  }

  function removeSearchFileById(fileId, notice = null) {
    ignoredSearchFileIds.delete(fileId)
    store.setState(prev => {
      const groups = prev.search.groups.map(group => ({
        ...group,
        files: group.files.filter(file => file.id !== fileId),
      }))
      const totals = recomputeSearchGroups(groups)
      return {
        search: {
          ...prev.search,
          ...totals,
          status: totals.totalMatches > 0 ? prev.search.status : 'done',
          notice: notice ?? prev.search.notice,
        },
      }
    })
  }

  function removeSearchFilesByIds(removedSet, notice = null) {
    for (const id of removedSet) ignoredSearchFileIds.delete(id)
    store.setState(prev => {
      const groups = prev.search.groups.map(group => ({
        ...group,
        files: group.files.filter(file => !removedSet.has(file.id)),
      }))
      const totals = recomputeSearchGroups(groups)
      return {
        search: {
          ...prev.search,
          ...totals,
          status: totals.totalMatches > 0 ? prev.search.status : 'idle',
          notice: notice ?? prev.search.notice,
        },
      }
    })
  }

  function openDocumentForReplacement(workspaceId, relativePath) {
    const state = store.getState()
    const id = nodeKey(workspaceId, relativePath)
    const tab = state.tabs.find(item => item.id === id)
    const file = state.files[id]
    if (tab === undefined) return null
    if (file?.evicted === true && file.dirty !== true) return null
    if (file?.status !== 'text' || file.editorReady !== true || editorManager === null
      || typeof editorManager.getRawText !== 'function' || typeof editorManager.setText !== 'function') {
      return { blocked: true, id }
    }
    const raw = editorManager.getRawText(id)
    return typeof raw === 'string' ? { id, raw } : { blocked: true, id }
  }

  function applyOpenReplacement(openDoc, mode, payload = null) {
    const search = store.getState().search
    if (searchRuntimeModule === null) throw new Error('搜索运行时尚未加载')
    const compiled = searchRuntimeModule.compileSearchPattern({
      query: search.query,
      caseSensitive: search.caseSensitive,
      wholeWord: search.wholeWord,
      regex: search.regex,
    })
    if (compiled === null) return { changed: false, replacements: 0 }
    let result
    if (mode === 'single') {
      result = searchRuntimeModule.replaceSingleInText(
        openDoc.raw,
        compiled,
        payload.lineNumber,
        payload.start,
        payload.end,
        search.replacement,
        search.preserveCase,
        payload.matchTextTruncated === true ? undefined : payload.matchText,
      )
    } else if (mode === 'matches') {
      const targets = (payload ?? []).map(item => ({
        lineNumber: item.lineNumber,
        start: item.start,
        end: item.end,
        expectedText: item.matchTextTruncated === true ? undefined : item.matchText,
      }))
      result = searchRuntimeModule.replaceMatchesInText(
        openDoc.raw,
        compiled,
        targets,
        search.replacement,
        search.preserveCase,
      )
      if (result.matchedCount !== targets.length) return { changed: false, replacements: 0, reason: 'stale' }
    } else {
      result = searchRuntimeModule.replaceAllInText(openDoc.raw, compiled, search.replacement, search.preserveCase)
    }
    const count = result.count ?? 0
    if (count === 0 || (mode === 'single' && result.changed !== true)) return { changed: false, replacements: 0 }
    if (editorManager.setText(openDoc.id, result.text) !== true) return { changed: false, replacements: 0 }
    return { changed: true, replacements: count, text: result.text }
  }

  function updateSearchFileFromText(fileId, text, notice = null) {
    if (searchRuntimeModule === null) return false
    const search = store.getState().search
    let compiled
    try {
      compiled = searchRuntimeModule.compileSearchPattern({
        query: search.query,
        caseSensitive: search.caseSensitive,
        wholeWord: search.wholeWord,
        regex: search.regex,
      })
    } catch {
      return false
    }
    if (compiled === null) return false
    let oldCount = 0
    for (const group of search.groups) {
      for (const file of group.files) {
        if (file.id === fileId) {
          oldCount = file.count
          break
        }
      }
    }
    const allowed = Math.max(0, SEARCH_RESULT_LIMIT - Math.max(0, search.totalMatches - oldCount))
    let overflow = false
    let found = false
    const groups = search.groups.map(group => ({
      ...group,
      files: group.files.map(file => {
        if (file.id !== fileId) return file
        found = true
        const matches = []
        const lines = String(text).split(/\r\n|\n|\r/u)
        matchLines: for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
          const line = lines[lineIndex]
          for (const match of searchRuntimeModule.findMatchesInLine(line, compiled)) {
            if (match.end <= match.start) continue
            const matchId = `${fileId}\u0000${lineIndex + 1}\u0000${match.start}\u0000${match.end}`
            if (ignoredSearchMatchIds.has(matchId)) continue
            if (matches.length >= allowed) {
              overflow = true
              break matchLines
            }
            const snippet = searchRuntimeModule.makeMatchSnippet(line, match.start, match.end)
            matches.push({
              id: matchId,
              workspaceId: file.workspaceId,
              workspaceTitle: file.workspaceTitle,
              relativePath: file.relativePath,
              fileName: file.fileName,
              lineNumber: lineIndex + 1,
              column: match.start + 1,
              start: match.start,
              end: match.end,
              lineText: snippet.lineText,
              clipStart: snippet.clipStart,
              lineLength: snippet.lineLength,
              matchText: snippet.matchText,
              matchTextTruncated: snippet.matchTextTruncated,
            })
          }
        }
        return { ...file, matches, count: matches.length }
      }).filter(file => file.id !== fileId || file.count > 0),
    }))
    if (!found) return false
    const totals = recomputeSearchGroups(groups)
    store.setState(prev => ({
      search: {
        ...prev.search,
        ...totals,
        status: 'done',
        truncated: prev.search.truncated === true || overflow,
        notice: notice ?? prev.search.notice,
      },
    }))
    return true
  }

  function matchPayloadForFile(file) {
    return file.matches.map(item => ({
      lineNumber: item.lineNumber,
      start: item.start,
      end: item.end,
      ...(item.matchTextTruncated === true ? {} : { matchText: item.matchText }),
    }))
  }

  async function replaceSearchMatch(match) {
    if (disposed || match === null || typeof match !== 'object') return false
    const initial = store.getState().search
    if (initial.replacing || initial.query.length === 0) return false
    if (initial.truncated) {
      store.setState(prev => ({ search: { ...prev.search, notice: t('searchTruncatedNoReplace') } }))
      return false
    }
    if (initial.status === 'searching') return false
    const epoch = searchEpoch
    store.setState(prev => ({ search: { ...prev.search, replacing: true, notice: null, error: null } }))
    try {
      await ensureSearchRuntime()
      const search = store.getState().search
      const open = openDocumentForReplacement(match.workspaceId, match.relativePath)
      if (open?.blocked === true) {
        store.setState(prev => ({ search: { ...prev.search, notice: t('searchReplaceBusy') } }))
        return false
      }
      let outcome
      if (open !== null) {
        outcome = applyOpenReplacement(open, 'single', match)
      } else {
        const data = await request('replaceSearch', {
          mode: 'single',
          ...searchRequestOptions(search),
          replacement: search.replacement,
          preserveCase: search.preserveCase,
          workspaceId: match.workspaceId,
          relativePath: match.relativePath,
          lineNumber: match.lineNumber,
          start: match.start,
          end: match.end,
          matchText: match.matchTextTruncated === true ? undefined : match.matchText,
        })
        const result = Array.isArray(data?.results) ? data.results[0] : null
        outcome = {
          changed: result?.changed === true,
          replacements: result?.replacements ?? 0,
          reason: typeof result?.reason === 'string' ? result.reason : null,
        }
      }
      if (outcome.changed) {
        const notice = t('searchReplaceDone', { files: 1, matches: outcome.replacements })
        if (epoch !== searchEpoch) return true
        const fileId = open?.id ?? nodeKey(match.workspaceId, match.relativePath)
        let text = typeof outcome.text === 'string' ? outcome.text : null
        if (text === null) {
          try {
            const read = await request('readFile', { workspaceId: match.workspaceId, path: match.relativePath })
            if (disposed || epoch !== searchEpoch) return true
            if (read?.kind === 'text' && typeof read.text === 'string') text = read.text
          } catch {
            // 读取失败时退化为移除当前匹配。
          }
        }
        if (text === null || !updateSearchFileFromText(fileId, text, notice)) {
          removeSearchMatchById(match.id, null, notice)
        }
        return true
      }
      const reason = outcome.reason
      if (epoch !== searchEpoch) return false
      store.setState(prev => ({
        search: {
          ...prev.search,
          notice: reason !== null && reason !== 'stale' && reason !== 'no-match'
            ? t('searchReplaceRejected', { reason })
            : t('searchReplaceStale'),
        },
      }))
      return false
    } catch (error) {
      if (epoch !== searchEpoch) return false
      store.setState(prev => ({
        search: { ...prev.search, error: t('searchReplaceFailed', { message: errorText(error) }) },
      }))
      return false
    } finally {
      store.setState(prev => ({ search: { ...prev.search, replacing: false } }))
    }
  }

  async function replaceSearchFile(file) {
    if (disposed || file === null || typeof file !== 'object') return false
    const initial = store.getState().search
    if (initial.replacing || initial.query.length === 0) return false
    if (initial.status === 'searching') return false
    if (initial.truncated) {
      store.setState(prev => ({ search: { ...prev.search, notice: t('searchTruncatedNoReplace') } }))
      return false
    }
    const epoch = searchEpoch
    store.setState(prev => ({ search: { ...prev.search, replacing: true, notice: null, error: null } }))
    try {
      await ensureSearchRuntime()
      const search = store.getState().search
      const open = openDocumentForReplacement(file.workspaceId, file.relativePath)
      if (open?.blocked === true) {
        store.setState(prev => ({ search: { ...prev.search, notice: t('searchReplaceBusy') } }))
        return false
      }
      const hasIgnored = ignoredSearchFileIds.has(file.id)
      let outcome
      if (open !== null) {
        outcome = hasIgnored
          ? applyOpenReplacement(open, 'matches', file.matches)
          : applyOpenReplacement(open, 'all')
      } else {
        const requestBody = hasIgnored
          ? {
            mode: 'matches',
            ...searchRequestOptions(search),
            replacement: search.replacement,
            preserveCase: search.preserveCase,
            files: [{
              workspaceId: file.workspaceId,
              relativePath: file.relativePath,
              matches: matchPayloadForFile(file),
            }],
          }
          : {
            mode: 'files',
            ...searchRequestOptions(search),
            replacement: search.replacement,
            preserveCase: search.preserveCase,
            files: [{ workspaceId: file.workspaceId, relativePath: file.relativePath, expectedMatches: file.count }],
          }
        const data = await request('replaceSearch', requestBody)
        const result = Array.isArray(data?.results) ? data.results[0] : null
        outcome = {
          changed: (data?.filesChanged ?? 0) > 0,
          replacements: data?.replacements ?? 0,
          reason: typeof result?.reason === 'string' ? result.reason : null,
        }
      }
      if (outcome.changed && outcome.replacements > 0) {
        if (epoch !== searchEpoch) return true
        removeSearchFileById(file.id, t('searchReplaceDone', { files: 1, matches: outcome.replacements }))
        return true
      }
      const reason = outcome.reason
      if (epoch !== searchEpoch) return false
      store.setState(prev => ({
        search: {
          ...prev.search,
          notice: reason !== null && reason !== 'stale' && reason !== 'no-match'
            ? t('searchReplaceRejected', { reason })
            : t('searchReplaceStale'),
        },
      }))
      return false
    } catch (error) {
      if (epoch !== searchEpoch) return false
      store.setState(prev => ({
        search: { ...prev.search, error: t('searchReplaceFailed', { message: errorText(error) }) },
      }))
      return false
    } finally {
      store.setState(prev => ({ search: { ...prev.search, replacing: false } }))
    }
  }

  async function requestReplaceAll() {
    const search = store.getState().search
    if (disposed || search.replacing || search.query.length === 0 || search.status === 'searching') return
    if (search.truncated) {
      store.setState(prev => ({ search: { ...prev.search, notice: t('searchTruncatedNoReplace') } }))
      return
    }
    try {
      const epoch = searchEpoch
      const runtime = await ensureSearchRuntime()
      if (epoch !== searchEpoch || disposed) return
      const compiled = runtime.compileSearchPattern({
        query: search.query,
        caseSensitive: search.caseSensitive,
        wholeWord: search.wholeWord,
        regex: search.regex,
      })
      if (compiled === null) return
      let files = 0
      let matches = 0
      for (const group of search.groups) {
        for (const file of group.files) {
          const open = openDocumentForReplacement(file.workspaceId, file.relativePath)
          if (open?.blocked === true) {
            store.setState(prev => ({ search: { ...prev.search, notice: t('searchReplaceBusy') } }))
            return
          }
          const count = ignoredSearchFileIds.has(file.id)
            ? file.matches.length
            : (open !== null ? runtime.countMatchesInText(open.raw, compiled) : file.count)
          if (count > 0) {
            files += 1
            matches += count
          }
        }
      }
      if (files === 0 || matches === 0) {
        store.setState(prev => ({ search: { ...prev.search, notice: t('searchNoReplaceTargets') } }))
        return
      }
      store.setState(prev => ({
        search: { ...prev.search, confirmReplaceAll: { files, matches }, notice: null, error: null },
      }))
    } catch (error) {
      store.setState(prev => ({
        search: { ...prev.search, error: t('searchReplaceFailed', { message: errorText(error) }) },
      }))
    }
  }

  function cancelReplaceAll() {
    store.setState(prev => ({ search: { ...prev.search, confirmReplaceAll: null } }))
  }

  async function confirmReplaceAll() {
    const initial = store.getState().search
    if (disposed || initial.confirmReplaceAll === null || initial.replacing) return
    const epoch = searchEpoch
    store.setState(prev => ({ search: { ...prev.search, replacing: true, error: null, notice: null } }))
    try {
      const runtime = await ensureSearchRuntime()
      const search = store.getState().search
      const compiled = runtime.compileSearchPattern({
        query: search.query,
        caseSensitive: search.caseSensitive,
        wholeWord: search.wholeWord,
        regex: search.regex,
      })
      if (compiled === null) return
      if (epoch !== searchEpoch || disposed) return
      const localTargets = []
      const closedFiles = []
      for (const group of search.groups) {
        for (const file of group.files) {
          const open = openDocumentForReplacement(file.workspaceId, file.relativePath)
          if (open?.blocked === true) {
            store.setState(prev => ({ search: { ...prev.search, notice: t('searchReplaceBusy') } }))
            return
          }
          const hasIgnored = ignoredSearchFileIds.has(file.id)
          if (open !== null) {
            if (hasIgnored) {
              if (file.matches.length > 0) localTargets.push({ file, open, exact: true })
            } else if (runtime.countMatchesInText(open.raw, compiled) > 0) {
              localTargets.push({ file, open, exact: false })
            }
          } else if (file.count > 0) {
            if (hasIgnored) {
              closedFiles.push({
                workspaceId: file.workspaceId,
                relativePath: file.relativePath,
                matches: matchPayloadForFile(file),
              })
            } else {
              closedFiles.push({
                workspaceId: file.workspaceId,
                relativePath: file.relativePath,
                expectedMatches: file.count,
              })
            }
          }
        }
      }
      // 先写宿主磁盘文件，避免宿主请求整体异常时已打开标签已经被原地改脏。
      const succeededFileIds = new Set()
      let hostChanged = 0
      let hostMatches = 0
      if (closedFiles.length > 0) {
        const data = await request('replaceSearch', {
          mode: 'files',
          ...searchRequestOptions(search),
          replacement: search.replacement,
          preserveCase: search.preserveCase,
          files: closedFiles,
        })
        hostChanged = Number(data?.filesChanged) || 0
        hostMatches = Number(data?.replacements) || 0
        if (Array.isArray(data?.results)) {
          for (const result of data.results) {
            if (result?.changed === true && typeof result.workspaceId === 'string' && typeof result.relativePath === 'string') {
              succeededFileIds.add(nodeKey(result.workspaceId, result.relativePath))
            }
          }
        } else if (hostChanged === closedFiles.length) {
          for (const file of closedFiles) succeededFileIds.add(nodeKey(file.workspaceId, file.relativePath))
        }
      }
      if (disposed || epoch !== searchEpoch) return
      let localChanged = 0
      let localMatches = 0
      for (const target of localTargets) {
        const freshOpen = openDocumentForReplacement(target.file.workspaceId, target.file.relativePath)
        if (freshOpen === null || freshOpen.blocked === true) continue
        const outcome = target.exact
          ? applyOpenReplacement(freshOpen, 'matches', target.file.matches)
          : applyOpenReplacement(freshOpen, 'all')
        if (outcome.changed) {
          localChanged += 1
          localMatches += outcome.replacements
          succeededFileIds.add(target.file.id)
        }
      }
      const filesChanged = localChanged + hostChanged
      const replacements = localMatches + hostMatches
      const plannedFiles = localTargets.length + closedFiles.length
      const failed = Math.max(0, plannedFiles - filesChanged)
      if (epoch !== searchEpoch) return
      if (replacements > 0) {
        const notice = failed > 0
          ? t('searchReplacePartial', { files: filesChanged, matches: replacements, failed })
          : t('searchReplaceDone', { files: filesChanged, matches: replacements })
        removeSearchFilesByIds(succeededFileIds, notice)
      } else {
        store.setState(prev => ({ search: { ...prev.search, notice: t('searchReplaceStale') } }))
      }
    } catch (error) {
      if (epoch !== searchEpoch) return
      store.setState(prev => ({
        search: { ...prev.search, error: t('searchReplaceFailed', { message: errorText(error) }) },
      }))
    } finally {
      store.setState(prev => ({ search: { ...prev.search, replacing: false, confirmReplaceAll: null } }))
    }
  }

  function ignoreSearchMatch(matchId) {
    let targetFileId = null
    for (const group of store.getState().search.groups) {
      for (const file of group.files) {
        if (file.matches.some(item => item.id === matchId)) {
          targetFileId = file.id
          break
        }
      }
      if (targetFileId !== null) break
    }
    ignoredSearchMatchIds.add(matchId)
    removeSearchMatchById(matchId, targetFileId)
  }

  // ------------------------------------------------------------ 文件树操作与右键菜单

  function openTreeContextMenu(node, position) {
    if (disposed || node === null || typeof node !== 'object' || node.kind === 'workspace') return
    const kind = node.kind === 'file' ? 'file' : 'folder'
    store.setState({
      contextMenu: {
        workspaceId: node.workspaceId,
        relativePath: node.path ?? '',
        kind,
        name: node.name ?? '',
        x: Number(position?.x) || 0,
        y: Number(position?.y) || 0,
      },
    })
  }

  function closeTreeContextMenu() {
    if (store.getState().contextMenu !== null) store.setState({ contextMenu: null })
  }

  function requestTreeFocus(workspaceId, relativePath) {
    if (disposed || typeof workspaceId !== 'string') return
    store.setState(prev => ({
      treeFocusRequest: {
        workspaceId,
        relativePath: String(relativePath ?? ''),
        tick: (prev.treeFocusRequest?.tick ?? 0) + 1,
      },
    }))
  }

  async function ensureDirectoryLoaded(workspaceId, relativePath) {
    const key = nodeKey(workspaceId, relativePath)
    const current = store.getState().nodes[key]
    if (current === undefined || current.kind === 'file') return false
    if (current.children === null) {
      await loadChildren(workspaceId, relativePath, { epoch: treeEpoch, signal: treeAbort?.signal })
    }
    const after = store.getState().nodes[key]
    if (after === undefined || after.kind === 'file') return false
    if (!after.expanded) setNode(key, { expanded: true })
    return after.error === null
  }

  async function beginCreateInline(kind, node) {
    if (disposed || node === null || typeof node !== 'object' || node.kind === 'file') return
    if (store.getState().inlineEdit?.busy === true) return
    closeTreeContextMenu()
    const loaded = await ensureDirectoryLoaded(node.workspaceId, node.path ?? '')
    if (disposed) return
    if (!loaded) {
      flashFileNotice(t('folderLoadFailed'), 'error')
      return
    }
    store.setState(prev => ({
      inlineEdit: {
        mode: kind === 'folder' ? 'newFolder' : 'newFile',
        workspaceId: node.workspaceId,
        parentPath: node.path ?? '',
        targetPath: null,
        originalName: null,
        value: '',
        error: null,
        busy: false,
        focusTick: (prev.inlineEdit?.focusTick ?? 0) + 1,
      },
    }))
  }

  function beginRenameInline(node) {
    if (disposed || node === null || typeof node !== 'object') return
    if (node.kind !== 'file' && node.kind !== 'directory' && node.kind !== 'folder') return
    if (store.getState().inlineEdit?.busy === true) return
    store.setState(prev => ({
      contextMenu: null,
      inlineEdit: {
        mode: 'rename',
        workspaceId: node.workspaceId,
        parentPath: parentPathOf(node.path),
        targetPath: node.path,
        originalName: node.name,
        value: node.name,
        error: null,
        busy: false,
        focusTick: (prev.inlineEdit?.focusTick ?? 0) + 1,
      },
    }))
  }

  function setInlineEditValue(value) {
    store.setState(prev => {
      if (prev.inlineEdit === null || prev.inlineEdit.busy) return {}
      return { inlineEdit: { ...prev.inlineEdit, value: String(value ?? ''), error: null } }
    })
  }

  function cancelInlineEdit() {
    store.setState(prev => {
      if (prev.inlineEdit === null || prev.inlineEdit.busy) return {}
      const inline = prev.inlineEdit
      const relativePath = inline.mode === 'rename' ? inline.targetPath : inline.parentPath
      return {
        inlineEdit: null,
        treeFocusRequest: {
          workspaceId: inline.workspaceId,
          relativePath: String(relativePath ?? ''),
          tick: (prev.treeFocusRequest?.tick ?? 0) + 1,
        },
      }
    })
  }

  function inlineConflict(inline, value) {
    const state = store.getState()
    const targetPath = joinRelativePath(inline.parentPath, value)
    if (inline.mode === 'rename') {
      if (targetPath === inline.targetPath) return false
      return state.nodes[nodeKey(inline.workspaceId, targetPath)] !== undefined
    }
    if (state.nodes[nodeKey(inline.workspaceId, targetPath)] !== undefined) return true
    const parent = state.nodes[nodeKey(inline.workspaceId, inline.parentPath)]
    if (parent?.children === null || parent?.children === undefined) return false
    if (!value.includes('/')) {
      const lower = value.toLowerCase()
      return parent.children.some(key => String(state.nodes[key]?.name ?? '').toLowerCase() === lower)
    }
    return false
  }

  function inlineErrorMessage(error) {
    if (error?.code === 'already-exists') return t('fileNameConflict')
    if (error?.code === 'invalid-name') return t('fileNameInvalid')
    return t('fileOpError', { message: errorText(error) })
  }

  async function refreshDirectoryLocal(workspaceId, relativePath) {
    const epoch = treeEpoch
    let data
    try {
      data = await request('listDirectory', { workspaceId, path: relativePath })
    } catch {
      return false
    }
    if (disposed || epoch !== treeEpoch) return false
    const entries = Array.isArray(data?.entries) ? data.entries : []
    let applied = false
    store.setState(prev => {
      const parentKey = nodeKey(workspaceId, relativePath)
      const parent = prev.nodes[parentKey]
      if (parent === undefined || parent.kind === 'file') return {}
      const nodes = { ...prev.nodes }
      const childKeys = []
      for (const entry of entries) {
        if (entry === null || typeof entry !== 'object') continue
        if (typeof entry.name !== 'string' || typeof entry.path !== 'string') continue
        if (entry.kind !== 'directory' && entry.kind !== 'file') continue
        const childKey = nodeKey(workspaceId, entry.path)
        const old = nodes[childKey]
        nodes[childKey] = {
          key: childKey,
          workspaceId,
          name: entry.name,
          path: entry.path,
          kind: entry.kind,
          depth: parent.depth + 1,
          ignored: entry.kind === 'directory' && entry.ignored === true,
          children: old?.children ?? null,
          expanded: old?.expanded ?? false,
          loading: old?.loading ?? false,
          error: old?.error ?? null,
        }
        childKeys.push(childKey)
      }
      nodes[parentKey] = { ...parent, children: childKeys, loading: false, error: null }
      applied = true
      return { nodes: pruneReachableNodes(nodes, prev.workspace) }
    })
    return applied
  }

  function updateRecentAfterRename(workspaceId, oldPath, newPath, isFolder) {
    const state = store.getState()
    let changed = false
    const mapped = state.recentFiles.map(item => {
      if (item.workspaceId !== workspaceId) return item
      if (item.relativePath !== oldPath && !(isFolder && item.relativePath.startsWith(`${oldPath}/`))) return item
      const suffix = item.relativePath.slice(oldPath.length)
      const nextPath = `${newPath}${suffix}`
      changed = true
      return { ...item, relativePath: nextPath, fileName: baseNameOf(nextPath) }
    })
    if (!changed) return
    const deduped = mapped.filter((item, index) => mapped.findIndex(other => other.workspaceId === item.workspaceId && other.relativePath === item.relativePath) === index)
    store.setState({ recentFiles: deduped })
    writeRecentFiles(deduped)
  }

  function removeRecentUnder(workspaceId, relativePath, isFolder) {
    const state = store.getState()
    const next = state.recentFiles.filter(item => {
      if (item.workspaceId !== workspaceId) return true
      if (item.relativePath === relativePath) return false
      return !(isFolder && item.relativePath.startsWith(`${relativePath}/`))
    })
    if (next.length === state.recentFiles.length) return
    store.setState({ recentFiles: next })
    writeRecentFiles(next)
  }

  function renameSearchPaths(workspaceId, oldPath, newPath, isFolder) {
    store.setState(prev => {
      let changed = false
      const groups = prev.search.groups.map(group => ({
        ...group,
        files: group.files.map(file => {
          if (file.workspaceId !== workspaceId) return file
          if (file.relativePath !== oldPath && !(isFolder && file.relativePath.startsWith(`${oldPath}/`))) return file
          changed = true
          const suffix = file.relativePath.slice(oldPath.length)
          const nextPath = `${newPath}${suffix}`
          const nextFileName = baseNameOf(nextPath)
          const nextId = nodeKey(workspaceId, nextPath)
          if (ignoredSearchFileIds.delete(file.id)) ignoredSearchFileIds.add(nextId)
          return {
            ...file,
            id: nextId,
            relativePath: nextPath,
            fileName: nextFileName,
            matches: file.matches.map(match => ({
              ...match,
              id: `${nextId}\u0000${match.lineNumber}\u0000${match.start}\u0000${match.end}`,
              relativePath: nextPath,
              fileName: nextFileName,
            })),
          }
        }),
      }))
      let scopePathPrefix = prev.search.scopePathPrefix
      if (isFolder && scopePathPrefix !== '') {
        const oldPrefix = `${oldPath}/`
        if (scopePathPrefix === oldPrefix || scopePathPrefix.startsWith(oldPrefix)) {
          scopePathPrefix = `${newPath}${scopePathPrefix.slice(oldPath.length)}`
          changed = true
        }
      }
      if (!changed) return {}
      const totals = recomputeSearchGroups(groups)
      return { search: { ...prev.search, ...totals, groups, scopePathPrefix } }
    })
  }

  function removeSearchPaths(workspaceId, relativePath, isFolder) {
    store.setState(prev => {
      let changed = false
      const groups = prev.search.groups.map(group => ({
        ...group,
        files: group.files.filter(file => {
          if (file.workspaceId !== workspaceId) return true
          const hit = file.relativePath === relativePath || (isFolder && file.relativePath.startsWith(`${relativePath}/`))
          if (hit) {
            ignoredSearchFileIds.delete(file.id)
            changed = true
          }
          return !hit
        }),
      }))
      let scopePathPrefix = prev.search.scopePathPrefix
      if (isFolder && scopePathPrefix !== '') {
        const prefix = `${relativePath}/`
        if (scopePathPrefix === prefix || scopePathPrefix.startsWith(prefix)) {
          scopePathPrefix = ''
          changed = true
        }
      }
      if (!changed) return {}
      const totals = recomputeSearchGroups(groups)
      return {
        search: {
          ...prev.search,
          ...totals,
          groups,
          scopePathPrefix,
          status: totals.totalMatches > 0 ? prev.search.status : 'done',
        },
      }
    })
  }

  async function applyRenameResult(data) {
    const workspaceId = data.workspaceId
    const oldPath = data.oldPath
    const newPath = data.newPath
    const isFolder = data.kind === 'folder'
    const initial = store.getState()
    const plans = []
    for (const tab of initial.tabs) {
      if (tab.workspaceId !== workspaceId) continue
      const kind = tab.kind ?? 'file'
      if (kind === 'revision') continue
      if (tab.path !== oldPath && !(isFolder && tab.path.startsWith(`${oldPath}/`))) continue
      const suffix = tab.path.slice(oldPath.length)
      const nextPath = `${newPath}${suffix}`
      const nextFileId = nodeKey(workspaceId, nextPath)
      plans.push({
        kind,
        oldId: tab.id,
        newId: kind === 'history' ? `history:${nextFileId}` : nextFileId,
        nextPath,
        kept: false,
        reload: false,
      })
    }
    for (const plan of plans) {
      if (plan.kind !== 'file') continue
      const file = initial.files[plan.oldId]
      const ready = file?.status === 'text' && file.editorReady === true && editorManager !== null
      if (!ready) {
        plan.reload = true
        continue
      }
      if (typeof editorManager.renameTab !== 'function') {
        plan.kept = true
        plan.error = true
        continue
      }
      const info = await editorManager.renameTab(plan.oldId, plan.newId, plan.nextPath)
      if (disposed) return false
      if (info === null || info === undefined) {
        if (file?.dirty === true) {
          plan.kept = true
          plan.error = true
        } else {
          plan.reload = true
        }
      } else {
        plan.info = info
      }
    }
    const idMap = new Map()
    for (const plan of plans) idMap.set(plan.oldId, plan.kept ? plan.oldId : plan.newId)
    const latest = store.getState()
    for (const plan of plans) {
      if (plan.kind === 'file' && plan.reload) {
        const abort = fileAborts.get(plan.oldId)
        if (abort !== undefined) {
          abort.abort()
          fileAborts.delete(plan.oldId)
        }
        fileSequences.delete(plan.oldId)
        editorOwners.delete(plan.oldId)
      }
    }
    for (const [oldId, newId] of idMap) {
      if (oldId === newId) continue
      const plan = plans.find(item => item.oldId === oldId)
      if (plan?.kind === 'history') {
        if (historyAborts.has(oldId)) {
          historyAborts.set(newId, historyAborts.get(oldId))
          historyAborts.delete(oldId)
        }
        if (historyDiffAborts.has(oldId)) {
          historyDiffAborts.set(newId, historyDiffAborts.get(oldId))
          historyDiffAborts.delete(oldId)
        }
        continue
      }
      invalidateBlameCacheForTab(oldId)
      if (evictedCursors.has(oldId)) {
        evictedCursors.set(newId, evictedCursors.get(oldId))
        evictedCursors.delete(oldId)
      }
      if (lastCursorByTab.has(oldId)) {
        lastCursorByTab.set(newId, lastCursorByTab.get(oldId))
        lastCursorByTab.delete(oldId)
      }
      if (editorOwners.has(oldId)) {
        editorOwners.set(newId, editorOwners.get(oldId))
        editorOwners.delete(oldId)
      }
      if (pendingRevealLines.has(oldId)) {
        pendingRevealLines.set(newId, pendingRevealLines.get(oldId))
        pendingRevealLines.delete(oldId)
      }
      if (pendingSearchMatches.has(oldId)) {
        pendingSearchMatches.set(newId, pendingSearchMatches.get(oldId))
        pendingSearchMatches.delete(oldId)
      }
      if (pendingEditorFocus.has(oldId)) {
        pendingEditorFocus.delete(oldId)
        pendingEditorFocus.add(newId)
      }
      const abort = fileAborts.get(oldId)
      if (abort !== undefined) {
        abort.abort()
        fileAborts.delete(oldId)
      }
      fileSequences.delete(oldId)
    }
    const tabs = latest.tabs.map(tab => {
      const plan = plans.find(item => item.oldId === tab.id)
      if (plan === undefined) return { ...tab, id: idMap.get(tab.id) ?? tab.id }
      if (plan.kind === 'history') {
        const nextBase = baseNameOf(plan.nextPath)
        return { ...tab, id: plan.newId, path: plan.nextPath, targetName: nextBase, name: t('historyTabTitle', { name: nextBase }) }
      }
      return { ...tab, id: idMap.get(tab.id) ?? tab.id, path: plan.nextPath, name: baseNameOf(plan.nextPath) }
    })
    const historyTabs = {}
    for (const [id, hist] of Object.entries(latest.historyTabs)) {
      const nextId = idMap.get(id) ?? id
      const plan = plans.find(item => item.oldId === id)
      historyTabs[nextId] = plan?.kind === 'history' ? { ...hist, path: plan.nextPath, name: baseNameOf(plan.nextPath) } : hist
    }
    const files = {}
    for (const [id, file] of Object.entries(latest.files)) {
      const plan = plans.find(item => item.oldId === id)
      if (plan === undefined) {
        files[idMap.get(id) ?? id] = file
        continue
      }
      if (plan.reload) continue
      if (plan.error === true) {
        files[id] = file
        continue
      }
      files[idMap.get(id) ?? id] = {
        ...file,
        languageError: plan.info?.languageError ?? null,
      }
    }
    const activeTabId = latest.activeTabId === null || latest.activeTabId === undefined
      ? latest.activeTabId
      : (idMap.get(latest.activeTabId) ?? latest.activeTabId)
    const nodes = remapNodesForRename(latest.nodes, workspaceId, oldPath, newPath)
    dismissSelectionCapsule()
    dismissBlameHover()
    closeEditorContextMenu()
    store.setState({ tabs, files, historyTabs, activeTabId, nodes, inlineEdit: null, contextMenu: null })
    requestTreeFocus(workspaceId, newPath)
    if (activeWorkspaceKey) dirtyDrafts.rename(activeWorkspaceKey, oldPath, newPath, isFolder)
    updateRecentAfterRename(workspaceId, oldPath, newPath, isFolder)
    renameSearchPaths(workspaceId, oldPath, newPath, isFolder)
    for (const plan of plans) {
      if (plan.reload) void loadFile(plan.newId, workspaceId, plan.nextPath).catch(() => {})
      if (plan.error === true) flashFileNotice(t('fileOpRenameTabSyncFailed'), 'error')
    }
    if (data.indexWarning) flashFileNotice(t('fileOpIndexWarning', { message: data.indexWarning }), 'error')
    return await refreshDirectoryLocal(workspaceId, parentPathOf(oldPath))
  }

  async function confirmInlineEdit() {
    const inline = store.getState().inlineEdit
    if (disposed || inline === null || inline.busy) return false
    const checked = validateInlineName(inline.mode, inline.value)
    if (checked.errorKey !== null) {
      store.setState(prev => (prev.inlineEdit === null
        ? {}
        : { inlineEdit: { ...prev.inlineEdit, error: t(checked.errorKey), focusTick: (prev.inlineEdit.focusTick ?? 0) + 1 } }))
      return false
    }
    if (inline.mode === 'rename' && checked.value === inline.originalName) {
      cancelInlineEdit()
      return true
    }
    if (inlineConflict(inline, checked.value)) {
      store.setState(prev => (prev.inlineEdit === null
        ? {}
        : { inlineEdit: { ...prev.inlineEdit, error: t('fileNameConflict'), focusTick: (prev.inlineEdit.focusTick ?? 0) + 1 } }))
      return false
    }
    if (inline.mode === 'rename') {
      const state = store.getState()
      const targetKind = state.nodes[nodeKey(inline.workspaceId, inline.targetPath)]?.kind
      const isFolder = targetKind !== 'file'
      const saving = state.tabs.some(tab => tab.workspaceId === inline.workspaceId
        && (tab.path === inline.targetPath || (isFolder && tab.path.startsWith(`${inline.targetPath}/`)))
        && state.files[tab.id]?.saving === true)
      if (saving) {
        store.setState(prev => (prev.inlineEdit === null
          ? {}
          : { inlineEdit: { ...prev.inlineEdit, error: t('fileNameSaving'), focusTick: (prev.inlineEdit.focusTick ?? 0) + 1 } }))
        return false
      }
    }
    store.setState(prev => ({ inlineEdit: prev.inlineEdit === null ? null : { ...prev.inlineEdit, busy: true, error: null } }))
    const epoch = lifecycleEpoch
    try {
      if (inline.mode === 'rename') {
        const data = await request('renameEntry', {
          workspaceId: inline.workspaceId,
          relativePath: inline.targetPath,
          newName: checked.value,
        })
        if (disposed || epoch !== lifecycleEpoch) return false
        const refreshed = await applyRenameResult(data)
        if (!refreshed) flashFileNotice(t('fileOpRenameRefreshFailed', { name: data.newPath }), 'error')
        else if (!data.indexWarning) flashFileNotice(t('fileOpRenamed', { name: data.newPath }), 'success')
        return true
      }
      const kind = inline.mode === 'newFolder' ? 'folder' : 'file'
      const data = await request('createEntry', {
        workspaceId: inline.workspaceId,
        parentPath: inline.parentPath,
        name: checked.value,
        kind,
      })
      if (disposed || epoch !== lifecycleEpoch) return false
      store.setState({ inlineEdit: null })
      const refreshed = await refreshDirectoryLocal(inline.workspaceId, inline.parentPath)
      if (kind === 'file') {
        await openFile({ workspaceId: inline.workspaceId, path: data.relativePath, name: data.name, kind: 'file' })
      } else {
        const key = nodeKey(inline.workspaceId, data.relativePath)
        if (store.getState().nodes[key] !== undefined) {
          setNode(key, { expanded: true, children: [] })
          requestTreeFocus(inline.workspaceId, data.relativePath)
        }
      }
      if (!refreshed) flashFileNotice(t('fileOpCreateRefreshFailed', { name: data.relativePath }), 'error')
      else if (data.indexWarning) flashFileNotice(t('fileOpIndexWarning', { message: data.indexWarning }), 'error')
      else flashFileNotice(t('fileOpCreated', { name: data.relativePath }), 'success')
      return true
    } catch (error) {
      if (disposed) return false
      const current = store.getState().inlineEdit
      if (current !== null && current.mode === inline.mode && current.value.trim() === checked.value) {
        store.setState({ inlineEdit: { ...current, busy: false, error: inlineErrorMessage(error), focusTick: (current.focusTick ?? 0) + 1 } })
      }
      return false
    }
  }

  function affectedDeleteStats(state, workspaceId, relativePath, isFolder) {
    const affectedTabIds = state.tabs
      .filter(tab => tab.workspaceId === workspaceId
        && (tab.path === relativePath || (isFolder && tab.path.startsWith(`${relativePath}/`))))
      .map(tab => tab.id)
    const dirtyCount = affectedTabIds.filter(id => state.files[id]?.dirty === true).length
    const savingCount = affectedTabIds.filter(id => state.files[id]?.saving === true).length
    return { affectedTabIds, dirtyCount, savingCount }
  }

  async function requestDeleteEntry(node) {
    if (disposed || node === null || typeof node !== 'object' || node.kind === 'workspace') return
    const relativePath = node.path ?? ''
    if (relativePath === '') return
    closeTreeContextMenu()
    try {
      const info = await request('prepareDelete', { workspaceId: node.workspaceId, relativePath })
      if (disposed) return
      const state = store.getState()
      const isFolder = info.kind === 'folder'
      const stats = affectedDeleteStats(state, node.workspaceId, relativePath, isFolder)
      store.setState({
        contextMenu: null,
        pendingDelete: {
          ...info,
          workspaceId: node.workspaceId,
          relativePath,
          ...stats,
          busy: false,
          error: null,
        },
      })
    } catch (error) {
      if (!disposed) flashFileNotice(t('fileOpError', { message: errorText(error) }), 'error')
    }
  }

  function cancelDelete() {
    store.setState(prev => {
      if (prev.pendingDelete === null || prev.pendingDelete.busy) return {}
      const pending = prev.pendingDelete
      return {
        pendingDelete: null,
        treeFocusRequest: {
          workspaceId: pending.workspaceId,
          relativePath: pending.relativePath,
          tick: (prev.treeFocusRequest?.tick ?? 0) + 1,
        },
      }
    })
  }

  async function confirmDelete() {
    const pending = store.getState().pendingDelete
    if (disposed || pending === null || pending.busy) return false
    const liveStats = affectedDeleteStats(store.getState(), pending.workspaceId, pending.relativePath, pending.kind === 'folder')
    if (liveStats.savingCount > 0) {
      store.setState(prev => (prev.pendingDelete === null
        ? {}
        : {
          pendingDelete: {
            ...prev.pendingDelete,
            ...liveStats,
            error: t('deleteSavingTabsWarning', { saving: liveStats.savingCount }),
          },
        }))
      return false
    }
    store.setState(prev => (prev.pendingDelete === null ? {} : { pendingDelete: { ...prev.pendingDelete, ...liveStats, busy: true, error: null } }))
    const epoch = lifecycleEpoch
    try {
      const result = await request('deleteEntry', {
        workspaceId: pending.workspaceId,
        relativePath: pending.relativePath,
        confirmPermanent: pending.trashSupported !== true,
      })
      if (disposed || epoch !== lifecycleEpoch) return false
      const affected = new Set(liveStats.affectedTabIds)
      if (affected.size > 0) closeTabsNow(affected)
      if (activeWorkspaceKey) dirtyDrafts.deleteUnder(activeWorkspaceKey, pending.relativePath, pending.kind === 'folder')
      removeRecentUnder(pending.workspaceId, pending.relativePath, pending.kind === 'folder')
      removeSearchPaths(pending.workspaceId, pending.relativePath, pending.kind === 'folder')
      store.setState(prev => {
        const parentKey = nodeKey(pending.workspaceId, parentPathOf(pending.relativePath))
        const targetKey = nodeKey(pending.workspaceId, pending.relativePath)
        const nodes = { ...prev.nodes }
        const parent = nodes[parentKey]
        if (parent?.children !== null && parent?.children !== undefined) {
          nodes[parentKey] = { ...parent, children: parent.children.filter(key => key !== targetKey) }
        }
        return {
          nodes: pruneReachableNodes(nodes, prev.workspace),
          pendingDelete: null,
          treeFocusRequest: {
            workspaceId: pending.workspaceId,
            relativePath: parentPathOf(pending.relativePath),
            tick: (prev.treeFocusRequest?.tick ?? 0) + 1,
          },
        }
      })
      await refreshDirectoryLocal(pending.workspaceId, parentPathOf(pending.relativePath))
      if (result?.indexWarning) {
        flashFileNotice(t('fileOpIndexWarning', { message: result.indexWarning }), 'error')
      } else {
        flashFileNotice(
          t(result?.via === 'permanent' ? 'fileOpDeletedPermanent' : 'fileOpDeletedTrash', { name: pending.name }),
          'success',
        )
      }
      return true
    } catch (error) {
      if (disposed) return false
      store.setState(prev => (prev.pendingDelete === null
        ? {}
        : { pendingDelete: { ...prev.pendingDelete, busy: false, error: t('fileOpError', { message: errorText(error) }) } }))
      return false
    }
  }

  async function copyText(text, successMessage = null) {
    const value = String(text ?? '')
    let copied = false
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(value)
        copied = true
      }
    } catch {
      copied = false
    }
    if (!copied && typeof document !== 'undefined' && typeof document.createElement === 'function') {
      try {
        const area = document.createElement('textarea')
        area.value = value
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        copied = document.execCommand('copy') === true
        area.remove()
      } catch {
        copied = false
      }
    }
    if (copied) {
      if (typeof successMessage === 'string' && successMessage.length > 0) flashFileNotice(successMessage, 'success')
    } else {
      flashFileNotice(t('fileOpCopyFailed'), 'error')
    }
    return copied
  }

  async function copyNodePath(target, absolute) {
    if (disposed || target === null || typeof target !== 'object') return false
    const state = store.getState()
    const workspaceId = target.workspaceId
    const relativePath = target.path ?? target.relativePath ?? ''
    let text = relativePath
    if (absolute === true) {
      const workspace = state.workspace
      if (workspace === null) return false
      text = absoluteNodePath(workspace.path, relativePath)
    }
    return copyText(text, t('fileOpCopied'))
  }

  async function revealTreeNode(target) {
    if (disposed || target === null || typeof target !== 'object') return false
    closeTreeContextMenu()
    try {
      await request('revealPath', {
        workspaceId: target.workspaceId,
        relativePath: target.path ?? target.relativePath ?? '',
      })
      return true
    } catch (error) {
      if (!disposed) flashFileNotice(t('fileOpError', { message: errorText(error) }), 'error')
      return false
    }
  }

  // ------------------------------------------------------------ 外部编辑器（白名单枚举）

  function openEditorSettings(initialError = null) {
    if (disposed) return
    void loadTerminalShells()
    store.setState(prev => ({
      editorSettings: {
        ...prev.editorSettings,
        open: true,
        loading: true,
        error: initialError,
      },
    }))
    void (async () => {
      try {
        const info = await request('externalEditorInfo', {})
        if (disposed) return
        store.setState(prev => ({
          editorSettings: {
            ...prev.editorSettings,
            loading: false,
            desktopService: info?.desktopService === true,
            detected: Array.isArray(info?.detected) ? info.detected : [],
            config: info?.config !== null && typeof info?.config === 'object'
              ? {
                configured: info.config.configured === true,
                valid: info.config.valid !== false,
                error: typeof info.config.error === 'string' ? info.config.error : null,
                label: typeof info.config.label === 'string' ? info.config.label : null,
              }
              : { configured: false, valid: true, error: null, label: null },
          },
        }))
      } catch (error) {
        if (disposed) return
        store.setState(prev => ({
          editorSettings: { ...prev.editorSettings, loading: false, error: errorText(error) },
        }))
      }
    })()
  }

  function closeEditorSettings() {
    store.setState(prev => (prev.editorSettings.open === false
      ? {}
      : { editorSettings: { ...prev.editorSettings, open: false, error: null } }))
  }

  function setEditorPreference(value) {
    const preference = typeof value === 'string' ? value.trim() : ''
    if (!EDITOR_PREFERENCES.has(preference)) return false
    storageSet(PREF_EXTERNAL_EDITOR, preference)
    store.setState(prev => ({
      editorSettings: { ...prev.editorSettings, preference, error: null },
    }))
    flashFileNotice(t('editorSettingsSaved'), 'success')
    return true
  }

  async function openExternalEditor(target) {
    if (disposed || target === null || typeof target !== 'object') return false
    closeTreeContextMenu()
    try {
      await request('openExternal', {
        workspaceId: target.workspaceId,
        relativePath: target.path ?? target.relativePath ?? '',
        preference: store.getState().editorSettings.preference,
      })
      return true
    } catch (error) {
      if (disposed) return false
      if (error?.code === 'editor-not-found' || error?.code === 'editor-invalid') {
        openEditorSettings(errorText(error))
      } else {
        flashFileNotice(t('fileOpError', { message: errorText(error) }), 'error')
      }
      return false
    }
  }

  async function searchInFolder(target) {
    if (disposed || target === null || typeof target !== 'object') return
    if (store.getState().search.replacing) return
    if (typeof target.workspaceId !== 'string' || target.workspaceId.length === 0) return
    closeTreeContextMenu()
    const relativePath = target.kind === 'workspace'
      ? ''
      : String(target.path ?? target.relativePath ?? '').replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')
    const scopePathPrefix = relativePath === '' ? '' : `${relativePath}/`
    store.setState(prev => ({
      search: {
        ...prev.search,
        include: '',
        scopePathPrefix,
      },
    }))
    scheduleSearch()
    openSearchPanel({ replace: false })
  }

  function clearSearchScope() {
    const current = store.getState().search
    if (current.replacing || current.scopePathPrefix === '') return
    store.setState(prev => ({
      search: {
        ...prev.search,
        scopePathPrefix: '',
      },
    }))
    scheduleSearch()
  }

  function closeNarrowDrawer() {
    if (store.getState().narrowMode && store.getState().sidebarVisible) {
      store.setState({ sidebarVisible: false })
    }
  }

  function setNarrowMode(narrow) {
    const next = Boolean(narrow)
    if (store.getState().narrowMode === next) return
    store.setState(prev => ({
      narrowMode: next,
      ...(next ? { sidebarVisible: false } : {}),
    }))
  }

  // ------------------------------------------------------------ 文件树与生命周期

  function beginTreeGeneration() {
    treeEpoch += 1
    if (treeAbort !== null) treeAbort.abort()
    treeAbort = new AbortController()
    return { epoch: treeEpoch, signal: treeAbort.signal }
  }

  function setNode(key, patch) {
    store.setState(prev => {
      const node = prev.nodes[key]
      if (node === undefined) return {}
      return { nodes: { ...prev.nodes, [key]: { ...node, ...patch } } }
    })
  }

  async function loadChildren(workspaceId, relativePath, generation) {
    const key = nodeKey(workspaceId, relativePath)
    const current = store.getState().nodes[key]
    if (current === undefined || current.kind === 'file') return
    if (current.loading || current.children !== null) return
    store.setState(prev => {
      const node = prev.nodes[key]
      if (node === undefined || node.loading || node.children !== null) return {}
      return { nodes: { ...prev.nodes, [key]: { ...node, loading: true, error: null } } }
    })
    try {
      const data = await request('listDirectory', { workspaceId, path: relativePath }, { signal: generation.signal })
      if (disposed || generation.epoch !== treeEpoch) return
      store.setState(prev => {
        const node = prev.nodes[key]
        if (node === undefined || node.kind === 'file') return {}
        if (node.ignored && !prev.showIgnored) {
          return { nodes: { ...prev.nodes, [key]: { ...node, loading: false, error: null } } }
        }
        const entries = Array.isArray(data?.entries) ? data.entries : []
        const nodes = { ...prev.nodes }
        const childKeys = []
        for (const entry of entries) {
          if (entry === null || typeof entry !== 'object') continue
          if (typeof entry.name !== 'string' || typeof entry.path !== 'string') continue
          if (entry.kind !== 'directory' && entry.kind !== 'file') continue
          const childKey = nodeKey(workspaceId, entry.path)
          const old = nodes[childKey]
          nodes[childKey] = {
            key: childKey,
            workspaceId,
            name: entry.name,
            path: entry.path,
            kind: entry.kind,
            depth: node.depth + 1,
            ignored: entry.kind === 'directory' && entry.ignored === true,
            children: old?.children ?? null,
            expanded: old?.expanded ?? false,
            loading: old?.loading ?? false,
            error: old?.error ?? null,
          }
          childKeys.push(childKey)
        }
        nodes[key] = { ...node, children: childKeys, loading: false, error: null }
        return { nodes }
      })
    } catch (error) {
      if (disposed || generation.epoch !== treeEpoch || error?.name === 'AbortError') return
      store.setState(prev => {
        const node = prev.nodes[key]
        if (node === undefined) return {}
        return { nodes: { ...prev.nodes, [key]: { ...node, loading: false, error: errorText(error) } } }
      })
    }
  }

  function applyBootstrap(data) {
    const rawWs = data?.workspace
    const workspace = rawWs !== null && typeof rawWs === 'object' && typeof rawWs.id === 'string' && typeof rawWs.path === 'string'
      ? {
        id: rawWs.id,
        title: typeof rawWs.title === 'string' && rawWs.title.length > 0 ? rawWs.title : baseNameOf(rawWs.path.replace(/\\/gu, '/')) || rawWs.path,
        path: rawWs.path,
      }
      : null
    const bound = data?.bound !== false && workspace !== null
    const nodes = {}
    if (bound && workspace !== null) {
      const root = makeRootNode(workspace)
      nodes[root.key] = root
      activeWorkspaceKey = normalizeWorkspaceKey(workspace.path)
    }
    const numericLimit = Number(data?.maxFileBytes)
    const maxFileBytes = Number.isFinite(numericLimit) && numericLimit > 0 ? numericLimit : MAX_FILE_BYTES_FALLBACK
    const numericLarge = Number(data?.largeFileBytes)
    const largeFileBytes = Number.isFinite(numericLarge) && numericLarge > 0 ? numericLarge : LARGE_FILE_BYTES_FALLBACK
    const ignoredDirectories = Array.isArray(data?.ignoredDirectories)
      ? data.ignoredDirectories.filter(item => typeof item === 'string')
      : []
    store.setState({
      workspace: bound ? workspace : null,
      bound,
      sleeping: false,
      nodes,
      loading: false,
      booted: true,
      error: null,
      maxFileBytes,
      largeFileBytes,
      ignoredDirectories,
    })
    booted = true
    return bound ? workspace : null
  }

  function clearSleepTimer() {
    if (sleepTimer !== null) {
      clearTimeout(sleepTimer)
      sleepTimer = null
    }
  }

  function captureSnapshotAndDrafts() {
    const wsKey = activeWorkspaceKey
    const state = store.getState()
    if (!wsKey || state.sleeping || !state.booted || state.loading || !state.bound || state.workspace === null) return
    const expandedPaths = []
    for (const node of Object.values(state.nodes)) {
      if (node.kind === 'directory' && node.expanded && node.path !== '') {
        expandedPaths.push(node.path)
      }
    }
    const openTabPaths = []
    const cursors = {}
    let activeTabPath = null
    for (const tab of state.tabs) {
      if ((tab.kind ?? 'file') !== 'file') continue
      openTabPaths.push(tab.path)
      if (tab.id === state.activeTabId) activeTabPath = tab.path
      const evicted = evictedCursors.get(tab.id)
      const livePos = editorManager?.getCursorPosition?.(tab.id)
      if (livePos) cursors[tab.path] = livePos
      else if (evicted) cursors[tab.path] = evicted
      const file = state.files[tab.id]
      if (file?.dirty === true && file.editorReady === true && editorManager !== null) {
        const draftText = typeof editorManager.getText === 'function'
          ? editorManager.getText(tab.id)
          : editorManager.getRawText?.(tab.id)
        if (typeof draftText === 'string') {
          const saved = dirtyDrafts.set(wsKey, tab.path, { text: draftText, mtimeMs: file.mtimeMs ?? 0 })
          if (saved?.saved === false) {
            flashFileNotice(t('fileOpError', { message: `${tab.name}: ${saved.reason}` }), 'error')
          }
        }
      }
    }
    snapshotLru.set(wsKey, {
      expandedPaths,
      openTabPaths,
      activeTabPath,
      cursors,
      searchQuery: state.search.query ?? '',
    })
  }

  function abortInFlightBackgroundWork() {
    cancelPendingBlame()
    dismissBlameHover()
    dismissSelectionCapsule()
    closeEditorContextMenu()
    closeTreeContextMenu()
    cancelActiveSearch()
    treeEpoch += 1
    if (treeAbort !== null) {
      treeAbort.abort()
      treeAbort = null
    }
    for (const abort of fileAborts.values()) abort.abort()
    fileAborts.clear()
    for (const abort of historyAborts.values()) abort.abort()
    historyAborts.clear()
    for (const abort of historyDiffAborts.values()) abort.abort()
    historyDiffAborts.clear()
    if (pathIndexAbort !== null) {
      pathIndexAbort.abort()
      pathIndexAbort = null
    }
    if (pathIndexTimer !== null) {
      clearTimeout(pathIndexTimer)
      pathIndexTimer = null
    }
    pathIndexEpoch += 1
    pathIndexPromise = null
    releasePathIndexRequested = false
    // 复位在途瞬态 loading 标记，避免短时隐藏 (<5s) 唤醒后永远停留在 loading 状态。
    store.setState(prev => {
      let nodesChanged = false
      const nodes = { ...prev.nodes }
      for (const [k, n] of Object.entries(nodes)) {
        if (n?.loading) {
          nodes[k] = { ...n, loading: false }
          nodesChanged = true
        }
      }
      let filesChanged = false
      const files = { ...prev.files }
      for (const [id, f] of Object.entries(files)) {
        if (f?.status === 'loading') {
          files[id] = { ...f, status: 'text', editorReady: false, evicted: true }
          filesChanged = true
        }
      }
      let histChanged = false
      const historyTabs = { ...prev.historyTabs }
      for (const [id, h] of Object.entries(historyTabs)) {
        if (h?.loading || h?.diff?.loading) {
          historyTabs[id] = {
            ...h,
            loading: false,
            ...(h.diff?.loading ? { diff: { ...h.diff, loading: false } } : {}),
          }
          histChanged = true
        }
      }
      const patch = {}
      if (nodesChanged) patch.nodes = nodes
      if (filesChanged) patch.files = files
      if (histChanged) patch.historyTabs = historyTabs
      if (prev.search.status === 'searching') patch.search = { ...prev.search, status: 'idle' }
      if (prev.pathIndex.building) patch.pathIndex = { ...prev.pathIndex, building: false }
      return patch
    })
  }

  function teardownWorkspaceResources({ keepTerminals = false, clearWorkspace = false } = {}) {
    const prevWorkspaceId = store.getState().workspace?.id ?? null
    abortInFlightBackgroundWork()
    if (editorManager !== null) {
      editorManager.dispose()
      editorManager = null
    }
    editorOwners.clear()
    fileSequences.clear()
    pendingRevealLines.clear()
    pendingEditorFocus.clear()
    pendingSearchMatches.clear()
    ignoredSearchMatchIds.clear()
    ignoredSearchFileIds.clear()
    blameCache.clear()
    nonGitDirs.clear()
    lastCursorByTab.clear()
    evictedCursors.clear()
    if (prevWorkspaceId) {
      void Promise.resolve(rawRequest('evictPathIndex', { workspaceId: prevWorkspaceId })).catch(() => {})
    }
    if (!keepTerminals) {
      for (const abort of terminalStreams.values()) abort.abort()
      terminalStreams.clear()
      terminalPendingWrites.clear()
      terminalInputQueues.clear()
      for (const instance of terminalInstances.values()) {
        try { instance.dispose?.() } catch { /* ignore */ }
      }
      terminalInstances.clear()
      const sessions = store.getState().terminal.sessions
      for (const session of sessions) {
        void Promise.resolve(rawRequest('terminalClose', { sessionId: session.sessionId })).catch(() => {})
      }
    }
    store.setState(prev => ({
      ...(clearWorkspace ? { workspace: null, bound: false, booted: true, loading: false, error: null } : {}),
      sleeping: !clearWorkspace,
      nodes: {},
      tabs: [],
      activeTabId: null,
      files: {},
      historyTabs: {},
      blameHover: null,
      gitAction: null,
      selectionCapsule: null,
      editorContextMenu: null,
      contextMenu: null,
      devtools: {
        ...prev.devtools,
        open: false,
        initialInput: '',
        loading: false,
        error: null,
      },
      inlineEdit: null,
      pendingClose: null,
      pendingDelete: null,
      ...(keepTerminals ? {} : {
        terminal: {
          ...prev.terminal,
          open: false,
          sessions: [],
          activeSessionId: null,
        },
      }),
      pathIndex: {
        ...prev.pathIndex,
        status: 'idle',
        files: [],
        revision: 0,
        building: false,
        total: 0,
        truncatedWorkspaces: [],
        workspaceErrors: [],
        error: null,
        cacheError: null,
      },
      search: {
        ...prev.search,
        ...(clearWorkspace ? { query: '', scopePathPrefix: '', include: '', exclude: '' } : {}),
        status: 'idle',
        groups: [],
        totalMatches: 0,
        totalFiles: 0,
        truncated: false,
        error: null,
        notice: null,
        warnings: [],
        tool: null,
        tookMs: null,
        collapsedFiles: {},
        confirmReplaceAll: null,
      },
    }))
  }

  function sleepNow() {
    clearSleepTimer()
    if (disposed || !activeWorkspaceKey || store.getState().sleeping) return
    captureSnapshotAndDrafts()
    teardownWorkspaceResources({ keepTerminals: true, clearWorkspace: false })
  }

  async function restoreSnapshotForWorkspace(workspace, generation, epoch) {
    const wsKey = normalizeWorkspaceKey(workspace.path)
    const snap = wsKey ? snapshotLru.get(wsKey) : null
    if (snap === null) return
    store.setState(prev => ({ search: { ...prev.search, query: snap.searchQuery ?? '' } }))
    const sortedExpanded = [...snap.expandedPaths].sort((a, b) => a.split('/').length - b.split('/').length)
    for (const relPath of sortedExpanded) {
      if (disposed || epoch !== lifecycleEpoch || generation.epoch !== treeEpoch) return
      const key = nodeKey(workspace.id, relPath)
      if (store.getState().nodes[key] !== undefined) {
        setNode(key, { expanded: true })
        await loadChildren(workspace.id, relPath, generation)
      }
    }
    if (disposed || epoch !== lifecycleEpoch) return
    const openPaths = [...new Set([
      ...snap.openTabPaths,
      ...(wsKey ? dirtyDrafts.listForWorkspace(wsKey).map(item => item.relativePath) : []),
    ])]
    if (openPaths.length > 0) {
      const tabs = openPaths.map(relPath => ({
        id: nodeKey(workspace.id, relPath),
        kind: 'file',
        workspaceId: workspace.id,
        workspaceTitle: workspace.title,
        path: relPath,
        name: baseNameOf(relPath),
      }))
      const activePath = snap.activeTabPath && openPaths.includes(snap.activeTabPath) ? snap.activeTabPath : openPaths[0]
      const activeId = nodeKey(workspace.id, activePath)
      store.setState({ tabs, activeTabId: activeId })
      for (const [relPath, pos] of Object.entries(snap.cursors ?? {})) {
        const id = nodeKey(workspace.id, relPath)
        evictedCursors.set(id, pos)
      }
      const activeCursor = snap.cursors?.[activePath]
      if (activeCursor?.line > 1) pendingRevealLines.set(activeId, activeCursor.line)
      await loadFile(activeId, workspace.id, activePath)
      // 提前把其他存在脏草稿的文件也恢复为 dirty 标记（内容在切到时从 dirtyDrafts 注入编辑器）。
      if (wsKey) {
        for (const draft of dirtyDrafts.listForWorkspace(wsKey)) {
          const id = nodeKey(workspace.id, draft.relativePath)
          if (id === activeId) continue
          store.setState(prev => ({
            files: {
              ...prev.files,
              [id]: {
                status: 'text',
                text: draft.text,
                size: draft.bytes,
                mtimeMs: draft.mtimeMs,
                dirty: true,
                saving: false,
                saveError: null,
                saveErrorCode: null,
                editorReady: false,
                editorError: null,
                languageError: null,
                large: draft.bytes > prev.largeFileBytes,
                evicted: true,
              },
            },
          }))
        }
      }
    }
  }

  async function hydrateCurrentWorkspace(epoch) {
    const generation = beginTreeGeneration()
    store.setState({ loading: true, error: null, sleeping: false })
    try {
      const data = await request('bootstrap', {}, { signal: generation.signal })
      if (disposed || epoch !== lifecycleEpoch || generation.epoch !== treeEpoch) return
      const workspace = applyBootstrap(data)
      if (workspace === null) return
      await loadChildren(workspace.id, '', generation)
      if (disposed || epoch !== lifecycleEpoch || generation.epoch !== treeEpoch) return
      await restoreSnapshotForWorkspace(workspace, generation, epoch)
      void prefetchPathIndex()
    } catch (error) {
      if (disposed || epoch !== lifecycleEpoch || generation.epoch !== treeEpoch || error?.name === 'AbortError') return
      store.setState({ loading: false, error: errorText(error), booted: true })
      booted = true
    }
  }

  function syncContext({ visible = true, chatId = null, workspacePath = null } = {}) {
    if (disposed) return
    syncContextCalled = true
    const nextChatId = typeof chatId === 'string' && chatId.length > 0 ? chatId : null
    const nextKey = normalizeWorkspaceKey(workspacePath)
    const cur = store.getState()
    const transition = classifyLifecycleTransition(
      { visible: cur.visible, sleeping: cur.sleeping, workspaceKey: activeWorkspaceKey },
      { visible: Boolean(visible), workspaceKey: nextKey },
    )

    if (transition === 'same-workspace') {
      // 场景 A：同工作区切对话——零重建，仅更新 activeChatId。
      clearSleepTimer()
      if (cur.activeChatId !== nextChatId) store.setState({ activeChatId: nextChatId })
      return
    }

    if (transition === 'hidden') {
      // 场景 D：分屏收起或切到其他工具——立即中止在途子进程，空闲 sleepIdleMs 后回收重型 DOM/EditorView。
      abortInFlightBackgroundWork()
      store.setState({ visible: false, activeChatId: nextChatId })
      clearSleepTimer()
      if (store.getState().sleeping) return
      if (sleepIdleMs <= 0) {
        sleepNow()
      } else {
        sleepTimer = setTimeout(() => {
          sleepTimer = null
          sleepNow()
        }, sleepIdleMs)
        sleepTimer.unref?.()
      }
      return
    }

    if (transition === 'no-workspace') {
      // 场景 C：无工作区对话——保存快照/脏草稿后彻底释放重资源，进入零内存静态空态。
      clearSleepTimer()
      lifecycleEpoch += 1
      captureSnapshotAndDrafts()
      activeWorkspaceKey = null
      teardownWorkspaceResources({ keepTerminals: false, clearWorkspace: true })
      store.setState({ visible: true, activeChatId: nextChatId, sleeping: false, bound: false, workspace: null, booted: true, loading: false })
      return
    }

    if (transition === 'wake') {
      clearSleepTimer()
      const wasSleeping = cur.sleeping
      store.setState({ visible: true, activeChatId: nextChatId })
      if (wasSleeping || !cur.booted || cur.loading) {
        lifecycleEpoch += 1
        void hydrateCurrentWorkspace(lifecycleEpoch)
      } else if (cur.activeTabId !== null) {
        const activeFile = cur.files[cur.activeTabId]
        if (activeFile?.evicted === true) activateTab(cur.activeTabId)
      }
      return
    }

    // 场景 B：切换到另一工作区——保存旧快照与脏草稿、彻底释放旧资源与终端，再水合新工作区。
    clearSleepTimer()
    lifecycleEpoch += 1
    captureSnapshotAndDrafts()
    teardownWorkspaceResources({ keepTerminals: false, clearWorkspace: true })
    activeWorkspaceKey = nextKey
    store.setState({ visible: true, activeChatId: nextChatId, loading: true, booted: false, bound: true })
    void hydrateCurrentWorkspace(lifecycleEpoch)
  }

  function boot() {
    if (syncContextCalled || booted) return Promise.resolve()
    if (bootPromise !== null) return bootPromise
    bootPromise = (async () => {
      const generation = beginTreeGeneration()
      store.setState({ loading: true, error: null })
      try {
        const data = await request('bootstrap', {}, { signal: generation.signal })
        if (disposed || generation.epoch !== treeEpoch) return
        const workspace = applyBootstrap(data)
        if (workspace !== null) await loadChildren(workspace.id, '', generation)
      } catch (error) {
        if (disposed || generation.epoch !== treeEpoch || error?.name === 'AbortError') return
        store.setState({ loading: false, error: errorText(error), booted: true })
        booted = true
      } finally {
        bootPromise = null
      }
    })()
    return bootPromise
  }

  function refresh() {
    if (disposed) return Promise.resolve()
    if (refreshPromise !== null) return refreshPromise
    refreshPromise = (async () => {
      const generation = beginTreeGeneration()
      store.setState({ loading: true, error: null })
      try {
        const data = await request('bootstrap', {}, { signal: generation.signal })
        if (disposed || generation.epoch !== treeEpoch) return
        const workspace = applyBootstrap(data)
        if (workspace !== null) await loadChildren(workspace.id, '', generation)
      } catch (error) {
        if (disposed || generation.epoch !== treeEpoch || error?.name === 'AbortError') return
        store.setState({ loading: false, error: errorText(error), booted: true })
        booted = true
      } finally {
        refreshPromise = null
      }
    })()
    return refreshPromise
  }

  function dispose() {
    if (disposed) return
    disposed = true
    clearSleepTimer()
    snapshotLru.clear()
    dirtyDrafts.clear()
    evictedCursors.clear()
    cancelPendingBlame()
    dismissBlameHover()
    dismissSelectionCapsule()
    blameCache.clear()
    nonGitDirs.clear()
    lastCursorByTab.clear()
    for (const abort of historyAborts.values()) abort.abort()
    historyAborts.clear()
    for (const abort of historyDiffAborts.values()) abort.abort()
    historyDiffAborts.clear()
    for (const abort of terminalStreams.values()) abort.abort()
    terminalStreams.clear()
    terminalPendingWrites.clear()
    terminalInputQueues.clear()
    for (const instance of terminalInstances.values()) {
      try { instance.dispose?.() } catch { /* 忽略已销毁实例 */ }
    }
    terminalInstances.clear()
    for (const session of store.getState().terminal.sessions) {
      void Promise.resolve(rawRequest('terminalClose', { sessionId: session.sessionId })).catch(() => {})
    }
    if (editorManager !== null) {
      editorManager.dispose()
      editorManager = null
    }
    editorOwners.clear()
    treeEpoch += 1
    if (treeAbort !== null) treeAbort.abort()
    treeAbort = null
    for (const controller of fileAborts.values()) controller.abort()
    fileAborts.clear()
    fileSequences.clear()
    pendingRevealLines.clear()
    pendingEditorFocus.clear()
    pendingSearchMatches.clear()
    ignoredSearchMatchIds.clear()
    ignoredSearchFileIds.clear()
    for (const timer of toastTimers.values()) clearTimeout(timer)
    toastTimers.clear()
    releasePathIndexRequested = false
    pathIndexEpoch += 1
    if (pathIndexTimer !== null) {
      clearTimeout(pathIndexTimer)
      pathIndexTimer = null
    }
    const state = store.getState()
    if (state.pathIndex.files.length > 0 || state.pathIndex.status !== 'idle' || state.toasts.length > 0) {
      store.setState({
        toasts: [],
        pathIndex: { ...state.pathIndex, status: 'idle', files: [], total: 0, building: false },
      })
    }
    searchEpoch += 1
    if (searchTimer !== null) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    if (searchFlushTimer !== null) {
      clearTimeout(searchFlushTimer)
      searchFlushTimer = null
    }
    if (searchAbort !== null) {
      searchAbort.abort()
      searchAbort = null
    }
  }

  function toggleDirectory(key) {
    const state = store.getState()
    const node = state.nodes[key]
    if (node === undefined || node.kind === 'file') return
    if (node.expanded) {
      setNode(key, { expanded: false })
      return
    }
    setNode(key, { expanded: true })
    if (node.children === null && !node.loading) {
      const generation = { epoch: treeEpoch, signal: treeAbort?.signal }
      void loadChildren(node.workspaceId, node.path, generation)
    }
  }

  function retryNode(key) {
    const node = store.getState().nodes[key]
    if (node === undefined || node.kind === 'file') return Promise.resolve()
    return loadChildren(node.workspaceId, node.path, { epoch: treeEpoch, signal: treeAbort?.signal })
  }

  function collapseAll() {
    store.setState(prev => {
      let changed = false
      const nodes = { ...prev.nodes }
      for (const [key, node] of Object.entries(nodes)) {
        if (node.kind !== 'file' && node.expanded) {
          nodes[key] = { ...node, expanded: false }
          changed = true
        }
      }
      return changed ? { nodes } : {}
    })
  }

  function setShowIgnored(value) {
    const showIgnored = Boolean(value)
    store.setState(prev => {
      if (showIgnored) return { showIgnored }
      return { showIgnored, nodes: pruneHiddenIgnored(prev.nodes) }
    })
    storageSet(PREF_SHOW_IGNORED, showIgnored ? '1' : '0')
  }

  function toggleSidebar() {
    let nextVisible = true
    store.setState(prev => {
      nextVisible = !prev.sidebarVisible
      return { sidebarVisible: nextVisible }
    })
    storageSet(PREF_SIDEBAR, nextVisible ? '1' : '0')
  }

  function selectView(view) {
    if (view !== 'explorer' && view !== 'search') return
    const current = store.getState()
    if (current.view === view) {
      const nextVisible = !current.sidebarVisible
      store.setState({ sidebarVisible: nextVisible })
      storageSet(PREF_SIDEBAR, nextVisible ? '1' : '0')
      return
    }
    store.setState({ view, sidebarVisible: true })
    storageSet(PREF_SIDEBAR, '1')
  }

  function setSidebarWidth(value) {
    store.setState({ sidebarWidth: clampSidebarWidth(value) })
  }

  function commitSidebarWidth() {
    storageSet(PREF_WIDTH, store.getState().sidebarWidth)
  }

  function activateTab(id) {
    const state = store.getState()
    const tab = state.tabs.find(item => item.id === id)
    if (tab === undefined) return
    cancelPendingBlame()
    dismissBlameHover()
    dismissSelectionCapsule()
    store.setState({ activeTabId: id })
    const file = state.files[id]
    if ((tab.kind ?? 'file') === 'file' && (file === undefined || file.evicted === true || file.status === 'error')) {
      const savedPos = evictedCursors.get(id)
      if (savedPos?.line > 1) pendingRevealLines.set(id, savedPos.line)
      void loadFile(id, tab.workspaceId, tab.path)
    } else if (tab.kind === 'revision' && (file === undefined || file.evicted === true || file.status === 'error')) {
      void openRevisionTab({ workspaceId: tab.workspaceId, path: tab.path, name: tab.name, commit: tab.commit, filePath: tab.path })
    }
  }

  function closeTabsNow(removeIds, preferredActive) {
    const remove = removeIds instanceof Set ? removeIds : new Set(removeIds)
    if (remove.size === 0) return
    cancelPendingBlame()
    dismissBlameHover()
    for (const id of remove) {
      fileSequences.delete(id)
      const controller = fileAborts.get(id)
      if (controller !== undefined) {
        controller.abort()
        fileAborts.delete(id)
      }
      const histAbort = historyAborts.get(id)
      if (histAbort !== undefined) {
        histAbort.abort()
        historyAborts.delete(id)
      }
      const diffAbort = historyDiffAborts.get(id)
      if (diffAbort !== undefined) {
        diffAbort.abort()
        historyDiffAborts.delete(id)
      }
      lastCursorByTab.delete(id)
      evictedCursors.delete(id)
      const closingTab = store.getState().tabs.find(tab => tab.id === id)
      if (closingTab && (closingTab.kind ?? 'file') === 'file' && activeWorkspaceKey) {
        dirtyDrafts.delete(activeWorkspaceKey, closingTab.path)
      }
      invalidateBlameCacheForTab(id)
      if (editorManager !== null) editorManager.closeTab(id)
      editorOwners.delete(id)
      pendingRevealLines.delete(id)
      pendingEditorFocus.delete(id)
      pendingSearchMatches.delete(id)
    }
    store.setState(prev => {
      const tabs = prev.tabs.filter(tab => !remove.has(tab.id))
      let activeTabId = prev.activeTabId
      if (preferredActive !== undefined) {
        activeTabId = tabs.some(tab => tab.id === preferredActive) ? preferredActive : null
      } else if (activeTabId !== null && remove.has(activeTabId)) {
        const originalIndex = prev.tabs.findIndex(tab => tab.id === activeTabId)
        let replacement = null
        for (let index = originalIndex + 1; index < prev.tabs.length; index += 1) {
          if (!remove.has(prev.tabs[index].id)) { replacement = prev.tabs[index].id; break }
        }
        if (replacement === null) {
          for (let index = originalIndex - 1; index >= 0; index -= 1) {
            if (!remove.has(prev.tabs[index].id)) { replacement = prev.tabs[index].id; break }
          }
        }
        activeTabId = replacement
      }
      if (tabs.length === 0) activeTabId = null
      const files = { ...prev.files }
      const historyTabs = { ...prev.historyTabs }
      for (const id of remove) {
        delete files[id]
        delete historyTabs[id]
      }
      return { tabs, activeTabId, files, historyTabs, pendingClose: null }
    })
  }

  function requestClose(removeIds, preferredActive) {
    const remove = removeIds instanceof Set ? removeIds : new Set(removeIds)
    if (remove.size === 0) return
    const state = store.getState()
    const needsConfirm = [...remove].some(id => {
      const file = state.files[id]
      return file?.dirty === true || file?.saving === true
    })
    if (!needsConfirm) {
      closeTabsNow(remove, preferredActive)
      return
    }
    const pending = { ids: [...remove] }
    if (preferredActive !== undefined) pending.preferredActive = preferredActive
    store.setState({ pendingClose: pending })
  }

  function closeTab(id) {
    if (!store.getState().tabs.some(tab => tab.id === id)) return
    requestClose(new Set([id]))
  }

  function closeOtherTabs(id) {
    const state = store.getState()
    if (!state.tabs.some(tab => tab.id === id)) return
    const otherIds = state.tabs.filter(tab => tab.id !== id).map(tab => tab.id)
    if (otherIds.length === 0) return
    requestClose(new Set(otherIds), id)
  }

  function closeAllTabs() {
    const ids = store.getState().tabs.map(tab => tab.id)
    if (ids.length === 0) return
    requestClose(new Set(ids), null)
  }

  function confirmCloseTabs() {
    const state = store.getState()
    const pending = state.pendingClose
    if (pending === null) return
    if (pending.ids.some(id => state.files[id]?.saving === true)) return
    closeTabsNow(new Set(pending.ids), pending.preferredActive)
  }

  function cancelCloseTabs() {
    if (store.getState().pendingClose !== null) store.setState({ pendingClose: null })
  }

  function dismissSettledPendingClose() {
    const state = store.getState()
    const pending = state.pendingClose
    if (pending === null) return
    const unsettled = pending.ids.some(id => {
      const file = state.files[id]
      return file !== undefined && (file.saving === true || file.dirty === true)
    })
    if (!unsettled) store.setState({ pendingClose: null })
  }

  function resultToFile(data, state) {
    if (data?.kind === 'text' && typeof data.text === 'string') {
      const size = Number(data.size) || 0
      return {
        status: 'text',
        text: data.text,
        size,
        mtimeMs: Number.isFinite(Number(data.mtimeMs)) ? Number(data.mtimeMs) : 0,
        dirty: false,
        saving: false,
        saveError: null,
        saveErrorCode: null,
        editorReady: false,
        editorError: null,
        languageError: null,
        large: size > state.largeFileBytes,
      }
    }
    if (data?.kind === 'too-large') {
      return {
        status: 'too-large',
        size: Number(data.size) || 0,
        limit: Number(data.limit) || state.maxFileBytes,
      }
    }
    if (data?.kind === 'binary') {
      return {
        status: 'binary',
        size: Number(data.size) || 0,
        reason: data.reason === 'unsupported-encoding' ? 'unsupported-encoding' : 'binary',
      }
    }
    return { status: 'error', error: t('invalidFileResponse') }
  }

  async function prepareEditor(id, sequence, path, size, text, options = {}) {
    try {
      const runtime = await loadEditorRuntime()
      if (disposed) return
      let current = store.getState()
      if (fileSequences.get(id) !== sequence || !current.tabs.some(tab => tab.id === id)) return
      const manager = ensureEditorManager(runtime)
      // 强制清理可能残留的旧编辑器文档（例如 git reset 后重载已打开的干净标签），避免显示旧代码配新 mtimeMs。
      if (typeof manager.closeTab === 'function') manager.closeTab(id)
      editorOwners.delete(id)
      const info = await manager.openTab({
        id,
        path,
        doc: text,
        large: size > current.largeFileBytes,
        readOnly: options.readOnly === true,
        initialDirty: options.initialDirty === true,
      })
      current = store.getState()
      if (disposed || fileSequences.get(id) !== sequence || !current.tabs.some(tab => tab.id === id)) {
        if (editorManager !== null && !editorOwners.has(id)) editorManager.closeTab(id)
        return
      }
      editorOwners.set(id, sequence)
      patchFile(id, {
        editorReady: true,
        editorError: null,
        evicted: false,
        text: undefined,
        dirty: options.initialDirty === true && options.readOnly !== true,
        languageError: info.languageError ?? null,
        large: info.large === true,
      })
      applyPendingRevealLine(id)
      applyPendingSearchMatch(id)
    } catch (error) {
      if (disposed || fileSequences.get(id) !== sequence || !store.getState().tabs.some(tab => tab.id === id)) return
      patchFile(id, { editorReady: false, editorError: errorText(error) })
    }
  }

  async function loadFile(id, workspaceId, relativePath) {
    const sequence = fileSequence + 1
    fileSequence = sequence
    fileSequences.set(id, sequence)
    const previous = fileAborts.get(id)
    if (previous !== undefined) previous.abort()
    const abort = new AbortController()
    fileAborts.set(id, abort)
    // 若该文件在脏草稿池中有未保存修改，优先恢复草稿并保持 dirty 标记，绝不覆盖用户编辑。
    const savedDraft = activeWorkspaceKey ? dirtyDrafts.get(activeWorkspaceKey, relativePath) : null
    if (savedDraft !== null) {
      const fileState = {
        status: 'text',
        text: savedDraft.text,
        size: savedDraft.bytes,
        mtimeMs: savedDraft.mtimeMs,
        dirty: true,
        saving: false,
        saveError: null,
        saveErrorCode: null,
        editorReady: false,
        editorError: null,
        languageError: null,
        large: savedDraft.bytes > store.getState().largeFileBytes,
      }
      store.setState(prev => (prev.tabs.some(tab => tab.id === id) ? { files: { ...prev.files, [id]: fileState } } : {}))
      await prepareEditor(id, sequence, relativePath, fileState.size, fileState.text, { initialDirty: true })
      if (fileAborts.get(id) === abort) fileAborts.delete(id)
      return
    }
    store.setState(prev => ({ files: { ...prev.files, [id]: { status: 'loading' } } }))
    try {
      const data = await request('readFile', { workspaceId, path: relativePath }, { signal: abort.signal })
      if (disposed || fileSequences.get(id) !== sequence) return
      let fileState = null
      store.setState(prev => {
        if (!prev.tabs.some(tab => tab.id === id)) return {}
        fileState = resultToFile(data, prev)
        return { files: { ...prev.files, [id]: fileState } }
      })
      if (fileState !== null && fileState.status === 'text') {
        await prepareEditor(id, sequence, relativePath, fileState.size, fileState.text)
        const current = store.getState()
        if (fileSequences.get(id) === sequence && current.files[id]?.status === 'text') {
          recordRecentFile(workspaceId, relativePath, relativePath.slice(relativePath.lastIndexOf('/') + 1))
        }
      }
    } catch (error) {
      if (disposed || fileSequences.get(id) !== sequence || error?.name === 'AbortError') return
      store.setState(prev => {
        if (!prev.tabs.some(tab => tab.id === id)) return {}
        return { files: { ...prev.files, [id]: { status: 'error', error: errorText(error) } } }
      })
    } finally {
      if (fileAborts.get(id) === abort) fileAborts.delete(id)
    }
  }

  function retryEditor(id) {
    const state = store.getState()
    const tab = state.tabs.find(item => item.id === id)
    const file = state.files[id]
    if (tab === undefined || file === undefined || file.status !== 'text' || file.editorReady || file.editorError === null) {
      return Promise.resolve()
    }
    if (editorManager !== null) {
      editorManager.closeTab(id)
      editorOwners.delete(id)
    }
    const sequence = fileSequence + 1
    fileSequence = sequence
    fileSequences.set(id, sequence)
    patchFile(id, { editorError: null, saving: false, saveError: null, saveErrorCode: null })
    return prepareEditor(id, sequence, tab.path, file.size, typeof file.text === 'string' ? file.text : '')
  }

  function reportEditorError(id, message) {
    const state = store.getState()
    const file = state.files[id]
    if (file === undefined || !state.tabs.some(item => item.id === id)) return
    let fallbackText = typeof file.text === 'string' ? file.text : ''
    if (editorManager !== null) {
      const currentText = editorManager.getText(id)
      if (typeof currentText === 'string') fallbackText = currentText
      editorManager.closeTab(id)
      editorOwners.delete(id)
    }
    pendingRevealLines.delete(id)
    pendingEditorFocus.delete(id)
    pendingSearchMatches.delete(id)
    patchFile(id, { editorReady: false, editorError: message, text: fallbackText })
  }

  async function saveTab(id) {
    const state = store.getState()
    const tab = state.tabs.find(item => item.id === id)
    const file = state.files[id]
    if (tab === undefined || file === undefined || file.status !== 'text') return false
    if (file.editorReady !== true || file.saving === true || file.dirty !== true) return false
    if (editorManager === null) return false
    const manager = editorManager
    const snapshot = manager.getSnapshot(id)
    const text = manager.getText(id)
    if (snapshot === null || typeof text !== 'string') return false
    const epoch = lifecycleEpoch
    patchFile(id, { saving: true, saveError: null, saveErrorCode: null })
    try {
      const data = await request('saveFile', {
        workspaceId: tab.workspaceId,
        path: tab.path,
        text,
        expectedMtimeMs: file.mtimeMs,
      })
      if (disposed || epoch !== lifecycleEpoch || editorManager !== manager) return false
      const current = store.getState()
      if (!current.tabs.some(item => item.id === id) || current.files[id] === undefined) return false
      manager.markSaved(id, snapshot)
      if (activeWorkspaceKey) dirtyDrafts.delete(activeWorkspaceKey, tab.path)
      invalidateBlameCacheForTab(id)
      patchFile(id, {
        saving: false,
        saveError: null,
        saveErrorCode: null,
        mtimeMs: Number.isFinite(Number(data?.mtimeMs)) ? Number(data.mtimeMs) : file.mtimeMs,
        size: Number.isFinite(Number(data?.size)) ? Number(data.size) : file.size,
      })
      dismissSettledPendingClose()
      return true
    } catch (error) {
      if (disposed) return false
      patchFile(id, {
        saving: false,
        saveError: errorText(error),
        saveErrorCode: typeof error?.code === 'string' ? error.code : null,
      })
      return false
    }
  }

  async function openFile(node) {
    if (disposed || node === null || typeof node !== 'object') return
    if (node.kind !== 'file' || typeof node.workspaceId !== 'string' || typeof node.path !== 'string') return
    const id = nodeKey(node.workspaceId, node.path)
    const state = store.getState()
    const workspace = state.workspace
    const workspaceTitle = workspace?.title ?? node.workspaceId
    if (!state.tabs.some(tab => tab.id === id)) {
      const tab = {
        id,
        kind: 'file',
        workspaceId: node.workspaceId,
        workspaceTitle,
        path: node.path,
        name: node.name,
      }
      store.setState(prev => ({ tabs: [...prev.tabs, tab], activeTabId: id }))
    } else {
      store.setState({ activeTabId: id })
    }
    const current = store.getState().files[id]
    if (current !== undefined && current.status !== 'error' && current.evicted !== true) {
      if (current.status === 'text') recordRecentFile(node.workspaceId, node.path, node.name)
      return
    }
    if (current?.evicted === true && !pendingRevealLines.has(id)) {
      const savedPos = evictedCursors.get(id)
      if (savedPos?.line > 1) pendingRevealLines.set(id, savedPos.line)
    }
    await loadFile(id, node.workspaceId, node.path)
  }

  // ------------------------------------------------------------ 单文件 Git 提交历史与操作

  function patchHistoryTab(tabId, patch) {
    store.setState(prev => {
      const current = prev.historyTabs[tabId]
      if (current === undefined) return {}
      const value = typeof patch === 'function' ? patch(current) : patch
      if (value === null || value === undefined) return {}
      return { historyTabs: { ...prev.historyTabs, [tabId]: { ...current, ...value } } }
    })
  }

  async function runHistorySearch(tabId, options = {}) {
    const state = store.getState()
    const tab = state.tabs.find(item => item.id === tabId && item.kind === 'history')
    const current = state.historyTabs[tabId]
    if (disposed || tab === undefined || current === undefined) return null
    const previousAbort = historyAborts.get(tabId)
    if (previousAbort !== undefined) previousAbort.abort()
    const abort = new AbortController()
    historyAborts.set(tabId, abort)
    const page = Number.isInteger(options.page) && options.page >= 1 ? options.page : (current.page ?? 1)
    patchHistoryTab(tabId, { loading: true, error: null, page })
    try {
      const data = await request('gitFileHistory', {
        workspaceId: tab.workspaceId,
        path: tab.path,
        page,
        pageSize: current.pageSize ?? 25,
        query: current.query ?? '',
        branch: current.branch ?? '',
        author: current.author ?? '__all__',
      }, { signal: abort.signal })
      if (disposed || historyAborts.get(tabId) !== abort) return null
      historyAborts.delete(tabId)
      if (data?.isRepo === false) {
        patchHistoryTab(tabId, { loading: false, notRepo: true, commits: [], hasPrev: false, hasNext: false })
        return data
      }
      patchHistoryTab(tabId, {
        loading: false,
        notRepo: false,
        commits: Array.isArray(data?.commits) ? data.commits : [],
        page: Number(data?.page) || page,
        hasPrev: data?.hasPrev === true,
        hasNext: data?.hasNext === true,
        currentBranch: typeof data?.currentBranch === 'string' && data.currentBranch ? data.currentBranch : current.currentBranch,
      })
      return data
    } catch (error) {
      if (historyAborts.get(tabId) === abort) historyAborts.delete(tabId)
      if (disposed || error?.name === 'AbortError') return null
      patchHistoryTab(tabId, { loading: false, error: errorText(error) })
      return null
    }
  }

  function setHistoryFilter(tabId, patch) {
    if (patch === null || typeof patch !== 'object') return
    const next = {}
    if (typeof patch.query === 'string') next.query = patch.query
    if (typeof patch.branch === 'string') next.branch = patch.branch
    if (typeof patch.author === 'string') next.author = patch.author
    if (Object.keys(next).length > 0) patchHistoryTab(tabId, next)
  }

  function clearHistoryFilters(tabId) {
    patchHistoryTab(tabId, { query: '', branch: '', author: '__all__', page: 1 })
    return runHistorySearch(tabId, { page: 1 })
  }

  async function refreshHistory(tabId) {
    const tab = store.getState().tabs.find(item => item.id === tabId && item.kind === 'history')
    if (disposed || tab === undefined) return
    const meta = await request('gitFileHistoryMeta', {
      workspaceId: tab.workspaceId,
      path: tab.path,
    }).catch(() => null)
    if (!disposed && meta !== null) {
      if (meta.isRepo === false) {
        patchHistoryTab(tabId, { loading: false, notRepo: true, commits: [], branches: [], authors: [] })
        return
      }
      patchHistoryTab(tabId, {
        notRepo: false,
        currentBranch: meta.currentBranch ?? '',
        branches: Array.isArray(meta.branches) ? meta.branches : [],
        authors: Array.isArray(meta.authors) ? meta.authors : [],
      })
    }
    await runHistorySearch(tabId, { page: 1 })
  }

  async function selectHistoryCommit(tabId, commit, mode = 'commit') {
    const tab = store.getState().tabs.find(item => item.id === tabId && item.kind === 'history')
    if (disposed || tab === undefined || commit === null || typeof commit !== 'object') return null
    const hash = typeof commit.hash === 'string' ? commit.hash : ''
    if (hash === '') return null
    const previousAbort = historyDiffAborts.get(tabId)
    if (previousAbort !== undefined) previousAbort.abort()
    const abort = new AbortController()
    historyDiffAborts.set(tabId, abort)
    const filePath = typeof commit.filePath === 'string' && commit.filePath ? commit.filePath : tab.path
    patchHistoryTab(tabId, {
      selectedCommit: hash,
      diff: { commit: hash, filePath, mode, loading: true, error: null, text: '', added: 0, removed: 0, binary: false, empty: false, truncated: false },
    })
    try {
      const data = await request('gitFileCommitDiff', {
        workspaceId: tab.workspaceId,
        path: tab.path,
        commit: hash,
        filePath,
        mode,
      }, { signal: abort.signal })
      if (disposed || historyDiffAborts.get(tabId) !== abort) return null
      historyDiffAborts.delete(tabId)
      patchHistoryTab(tabId, {
        diff: {
          commit: hash,
          filePath: data?.filePath ?? filePath,
          mode,
          loading: false,
          error: null,
          text: data?.text ?? '',
          added: Number(data?.added) || 0,
          removed: Number(data?.removed) || 0,
          binary: data?.binary === true,
          empty: data?.empty === true,
          truncated: data?.truncated === true,
        },
      })
      return data
    } catch (error) {
      if (historyDiffAborts.get(tabId) === abort) historyDiffAborts.delete(tabId)
      if (disposed || error?.name === 'AbortError') return null
      patchHistoryTab(tabId, {
        diff: { commit: hash, filePath, mode, loading: false, error: errorText(error), text: '', added: 0, removed: 0, binary: false, empty: false, truncated: false },
      })
      return null
    }
  }

  function closeHistoryDiff(tabId) {
    const abort = historyDiffAborts.get(tabId)
    if (abort !== undefined) {
      abort.abort()
      historyDiffAborts.delete(tabId)
    }
    patchHistoryTab(tabId, { diff: null, selectedCommit: null })
  }

  async function openFileHistory(target, options = {}) {
    if (disposed || target === null || typeof target !== 'object') return false
    const workspaceId = target.workspaceId
    const relativePath = String(target.path ?? target.relativePath ?? '')
    if (typeof workspaceId !== 'string' || workspaceId === '' || relativePath === '') return false
    const fileName = target.name || baseNameOf(relativePath)
    const tabId = `history:${nodeKey(workspaceId, relativePath)}`
    const state = store.getState()
    const workspace = state.workspace
    const workspaceTitle = workspace?.title ?? workspaceId
    cancelPendingBlame()
    dismissBlameHover()
    if (!state.tabs.some(tab => tab.id === tabId)) {
      const tab = {
        id: tabId,
        kind: 'history',
        workspaceId,
        workspaceTitle,
        path: relativePath,
        targetName: fileName,
        name: t('historyTabTitle', { name: fileName }),
      }
      store.setState(prev => ({
        tabs: [...prev.tabs, tab],
        activeTabId: tabId,
        historyTabs: {
          ...prev.historyTabs,
          [tabId]: {
            loading: true,
            notRepo: false,
            error: null,
            query: '',
            branch: '',
            author: '__all__',
            currentBranch: '',
            branches: [],
            authors: [],
            commits: [],
            page: 1,
            pageSize: 25,
            hasPrev: false,
            hasNext: false,
            selectedCommit: null,
            diff: null,
          },
        },
      }))
      await refreshHistory(tabId)
    } else {
      store.setState({ activeTabId: tabId })
    }
    if (typeof options.selectCommit === 'string' && options.selectCommit.length > 0) {
      await selectHistoryCommit(
        tabId,
        { hash: options.selectCommit, filePath: relativePath },
        options.diffMode === 'worktree' ? 'worktree' : 'commit',
      )
    }
    return true
  }

  async function openRevisionTab({ workspaceId, path: filePath, name, commit, filePath: revisionPath }) {
    if (disposed || typeof workspaceId !== 'string' || typeof commit !== 'string' || commit === '') return false
    const targetPath = typeof revisionPath === 'string' && revisionPath ? revisionPath : filePath
    const short = commit.slice(0, 7)
    const tabId = `rev:${workspaceId}\u0000${short}\u0000${targetPath}`
    const state = store.getState()
    const workspace = state.workspace
    const workspaceTitle = workspace?.title ?? workspaceId
    cancelPendingBlame()
    dismissBlameHover()
    if (!state.tabs.some(tab => tab.id === tabId)) {
      const displayName = `${baseNameOf(targetPath || name || filePath)}@${short}`
      store.setState(prev => ({
        tabs: [...prev.tabs, {
          id: tabId,
          kind: 'revision',
          readOnly: true,
          commit,
          commitShort: short,
          workspaceId,
          workspaceTitle,
          path: targetPath,
          name: displayName,
        }],
        activeTabId: tabId,
        files: { ...prev.files, [tabId]: { status: 'loading' } },
      }))
    } else {
      store.setState({ activeTabId: tabId })
      const existing = store.getState().files[tabId]
      if (existing !== undefined && existing.status !== 'error' && existing.evicted !== true) return true
    }
    const sequence = fileSequence + 1
    fileSequence = sequence
    fileSequences.set(tabId, sequence)
    try {
      const data = await request('gitFileCommitContent', {
        workspaceId,
        path: filePath,
        commit,
        filePath: targetPath,
      })
      if (disposed || fileSequences.get(tabId) !== sequence) return false
      let fileState = null
      store.setState(prev => {
        if (!prev.tabs.some(tab => tab.id === tabId)) return {}
        fileState = resultToFile(data, prev)
        return { files: { ...prev.files, [tabId]: fileState } }
      })
      if (fileState !== null && fileState.status === 'text') {
        await prepareEditor(tabId, sequence, targetPath, fileState.size, fileState.text, { readOnly: true })
      }
      return true
    } catch (error) {
      if (disposed || fileSequences.get(tabId) !== sequence) return false
      store.setState(prev => (prev.tabs.some(tab => tab.id === tabId)
        ? { files: { ...prev.files, [tabId]: { status: 'error', error: errorText(error) } } }
        : {}))
      return false
    }
  }

  function requestGitAction(action) {
    if (disposed || action === null || typeof action !== 'object') return
    store.setState({
      gitAction: {
        ...action,
        name: '',
        message: '',
        checkout: false,
        busy: false,
        error: null,
      },
    })
  }

  function setGitActionField(field, value) {
    if (field !== 'name' && field !== 'message' && field !== 'checkout') return
    store.setState(prev => (prev.gitAction === null || prev.gitAction.busy
      ? {}
      : { gitAction: { ...prev.gitAction, [field]: field === 'checkout' ? Boolean(value) : String(value ?? ''), error: null } }))
  }

  function cancelGitAction() {
    store.setState(prev => (prev.gitAction === null || prev.gitAction.busy ? {} : { gitAction: null }))
  }

  async function confirmGitAction() {
    const action = store.getState().gitAction
    if (disposed || action === null || action.busy) return false
    if ((action.action === 'tag' || action.action === 'branch') && action.name.trim() === '') {
      store.setState(prev => (prev.gitAction === null ? {} : { gitAction: { ...prev.gitAction, error: t('gitRefNameRequired') } }))
      return false
    }
    store.setState(prev => (prev.gitAction === null ? {} : { gitAction: { ...prev.gitAction, busy: true, error: null } }))
    try {
      if (action.action === 'soft' || action.action === 'hard') {
        await request('gitReset', {
          workspaceId: action.workspaceId,
          path: action.path,
          commit: action.commit,
          mode: action.action,
          ...(action.action === 'hard' ? { confirmHard: true } : {}),
        })
        clearWorkspaceBlameCache(action.workspaceId)
        const state = store.getState()
        for (const tab of state.tabs) {
          if (tab.workspaceId === action.workspaceId && (tab.kind ?? 'file') === 'file' && state.files[tab.id]?.dirty !== true) {
            void loadFile(tab.id, tab.workspaceId, tab.path).catch(() => {})
          }
        }
        store.setState({ gitAction: null })
        flashFileNotice(t(action.action === 'soft' ? 'gitActionDoneSoft' : 'gitActionDoneHard', { short: action.short }), 'success')
        if (action.tabId) await refreshHistory(action.tabId)
        return true
      }
      if (action.action === 'tag') {
        const name = action.name.trim()
        await request('gitCreateTag', {
          workspaceId: action.workspaceId,
          path: action.path,
          commit: action.commit,
          name,
          message: action.message.trim(),
        })
        store.setState({ gitAction: null })
        flashFileNotice(t('gitActionDoneTag', { name }), 'success')
        return true
      }
      if (action.action === 'branch') {
        const name = action.name.trim()
        await request('gitCreateBranch', {
          workspaceId: action.workspaceId,
          path: action.path,
          commit: action.commit,
          name,
          checkout: action.checkout === true,
        })
        store.setState({ gitAction: null })
        flashFileNotice(t('gitActionDoneBranch', { name }), 'success')
        if (action.checkout === true) {
          clearWorkspaceBlameCache(action.workspaceId)
          if (action.tabId) await refreshHistory(action.tabId)
        }
        return true
      }
      store.setState({ gitAction: null })
      return false
    } catch (error) {
      if (disposed) return false
      const message = t('gitActionFailed', { message: errorText(error) })
      store.setState(prev => (prev.gitAction === null ? {} : { gitAction: { ...prev.gitAction, busy: false, error: message } }))
      return false
    }
  }

  // ------------------------------------------------------------ 极简底部集成终端（彻底懒启动）

  function patchTerminal(patch) {
    store.setState(prev => ({
      terminal: { ...prev.terminal, ...(typeof patch === 'function' ? patch(prev.terminal) : patch) },
    }))
  }

  function loadTerminalShells() {
    if (disposed) return Promise.resolve(null)
    if (terminalShellsPromise !== null) return terminalShellsPromise
    terminalShellsPromise = Promise.resolve()
      .then(() => request('terminalShells', {}))
      .then(data => {
        if (disposed) return null
        const shells = Array.isArray(data?.shells) ? data.shells : []
        const defaultShell = typeof data?.defaultShell === 'string' ? data.defaultShell : ''
        patchTerminal(prev => ({
          shells,
          defaultShell,
          selectedShell: prev.selectedShell || defaultShell,
        }))
        return data
      })
      .catch(() => null)
      .finally(() => {
        terminalShellsPromise = null
      })
    return terminalShellsPromise
  }

  function appendTerminalOutput(sessionId, text) {
    const instance = terminalInstances.get(sessionId)
    if (instance !== undefined) {
      instance.write(text)
      return
    }
    const existing = terminalPendingWrites.get(sessionId) ?? ''
    let next = existing + text
    if (next.length > TERMINAL_PENDING_MAX_BYTES) next = next.slice(-TERMINAL_PENDING_MAX_BYTES)
    terminalPendingWrites.set(sessionId, next)
  }

  function registerTerminalInstance(sessionId, instance) {
    terminalInstances.set(sessionId, instance)
    try {
      if (typeof instance.setDarkMode === 'function') instance.setDarkMode(editorDarkMode)
      else if (typeof instance.setDark === 'function') instance.setDark(editorDarkMode)
    } catch { /* 忽略已销毁实例 */ }
    const pending = terminalPendingWrites.get(sessionId)
    if (typeof pending === 'string' && pending.length > 0) {
      terminalPendingWrites.delete(sessionId)
      instance.write(pending)
    } else if (!terminalStreams.has(sessionId)) {
      const exists = store.getState().terminal.sessions.some(item => item.sessionId === sessionId && !item.exited)
      if (exists) startTerminalStream(sessionId, { replay: true })
    }
  }

  function unregisterTerminalInstance(sessionId) {
    terminalInstances.delete(sessionId)
  }

  function startTerminalStream(sessionId, { replay = false } = {}) {
    const previous = terminalStreams.get(sessionId)
    if (previous !== undefined) previous.abort()
    const abort = new AbortController()
    terminalStreams.set(sessionId, abort)
    void streamSearch('terminalStream', { sessionId, replay }, {
      signal: abort.signal,
      onEvent: event => {
        if (disposed || terminalStreams.get(sessionId) !== abort) return
        if (event?.type === 'data' && typeof event.data === 'string') {
          appendTerminalOutput(sessionId, event.data)
        } else if (event?.type === 'exit') {
          appendTerminalOutput(sessionId, `\r\n${t('terminalExited', { code: event.code ?? 0 })}\r\n`)
          patchTerminal(prev => ({
            sessions: prev.sessions.map(item => (item.sessionId === sessionId ? { ...item, exited: true } : item)),
          }))
        }
      },
    }).catch(() => {
      // 断开或主动取消时静默收尾。
    }).finally(() => {
      if (terminalStreams.get(sessionId) === abort) terminalStreams.delete(sessionId)
    })
  }

  async function createTerminalSession(options = {}) {
    if (disposed) return null
    const epoch = lifecycleEpoch
    patchTerminal({ open: true, loadingRuntime: terminalRuntimeModule === null, runtimeError: null })
    try {
      await loadTerminalRuntime()
      if (disposed || epoch !== lifecycleEpoch) return null
      patchTerminal({ loadingRuntime: false, runtimeError: null })
    } catch (error) {
      if (!disposed && epoch === lifecycleEpoch) patchTerminal({ loadingRuntime: false, runtimeError: errorText(error) })
      return null
    }
    if (store.getState().terminal.shells.length === 0) await loadTerminalShells()
    if (disposed || epoch !== lifecycleEpoch) return null
    const state = store.getState()
    const activeTab = state.tabs.find(tab => tab.id === state.activeTabId) ?? null
    const workspaceId = typeof options.workspaceId === 'string' && options.workspaceId !== ''
      ? options.workspaceId
      : (activeTab?.workspaceId ?? state.workspace?.id ?? '')
    if (workspaceId === '') return null
    const relativePath = typeof options.relativePath === 'string' ? options.relativePath : ''
    const shell = typeof options.shell === 'string' && options.shell !== ''
      ? options.shell
      : (state.terminal.selectedShell || undefined)
    try {
      const session = await request('terminalCreate', {
        workspaceId,
        relativePath,
        ...(shell !== undefined ? { shell } : {}),
        cols: 100,
        rows: 24,
      })
      if (disposed || epoch !== lifecycleEpoch) {
        void Promise.resolve(rawRequest('terminalClose', { sessionId: session.sessionId })).catch(() => {})
        return null
      }
      const record = { ...session, exited: false }
      patchTerminal(prev => ({
        open: true,
        sessions: [...prev.sessions, record],
        activeSessionId: record.sessionId,
      }))
      startTerminalStream(record.sessionId)
      return record
    } catch (error) {
      if (!disposed) flashFileNotice(errorText(error), 'error')
      return null
    }
  }

  async function toggleTerminal() {
    const terminal = store.getState().terminal
    if (terminal.open) {
      hideTerminal()
      return
    }
    patchTerminal({ open: true })
    if (terminal.sessions.length === 0) await createTerminalSession()
    else if (terminal.shells.length === 0) await loadTerminalShells()
  }

  function hideTerminal() {
    patchTerminal({ open: false })
  }

  function openTerminalInWorkspace(workspaceId, relativePath = '') {
    closeTreeContextMenu()
    return createTerminalSession({ workspaceId, relativePath })
  }

  function sendTerminalInput(sessionId, data) {
    if (disposed || typeof data !== 'string' || data.length === 0) return
    const previous = terminalInputQueues.get(sessionId) ?? Promise.resolve()
    const next = previous
      .then(() => request('terminalInput', { sessionId, data }))
      .catch(() => {})
    terminalInputQueues.set(sessionId, next)
    void next.finally(() => {
      if (terminalInputQueues.get(sessionId) === next) terminalInputQueues.delete(sessionId)
    })
  }

  async function resizeTerminalSession(sessionId, cols, rows) {
    if (disposed) return
    const session = store.getState().terminal.sessions.find(item => item.sessionId === sessionId)
    if (session === undefined || session.exited === true) return
    await request('terminalResize', { sessionId, cols, rows }).catch(() => {})
  }

  function clearTerminalSession(sessionId) {
    terminalInstances.get(sessionId)?.clear?.()
  }

  function selectTerminalSession(sessionId) {
    if (!store.getState().terminal.sessions.some(item => item.sessionId === sessionId)) return
    patchTerminal({ activeSessionId: sessionId })
  }

  async function closeTerminalSession(sessionId) {
    const stream = terminalStreams.get(sessionId)
    if (stream !== undefined) {
      stream.abort()
      terminalStreams.delete(sessionId)
    }
    terminalPendingWrites.delete(sessionId)
    terminalInputQueues.delete(sessionId)
    const instance = terminalInstances.get(sessionId)
    if (instance !== undefined) {
      terminalInstances.delete(sessionId)
      try { instance.dispose?.() } catch { /* 忽略 */ }
    }
    patchTerminal(prev => {
      const idx = prev.sessions.findIndex(item => item.sessionId === sessionId)
      if (idx < 0) return {}
      const sessions = prev.sessions.filter(item => item.sessionId !== sessionId)
      let activeSessionId = prev.activeSessionId
      if (activeSessionId === sessionId) {
        activeSessionId = sessions[idx]?.sessionId ?? sessions[idx - 1]?.sessionId ?? null
      }
      return { sessions, activeSessionId }
    })
    await Promise.resolve(request('terminalClose', { sessionId })).catch(() => {})
  }

  function setTerminalHeight(value) {
    patchTerminal({ height: clampTerminalHeight(value) })
  }

  function commitTerminalHeight() {
    storageSet(PREF_TERMINAL_HEIGHT, store.getState().terminal.height)
  }

  function setTerminalShell(shellId) {
    const next = typeof shellId === 'string' ? shellId.trim() : ''
    if (next === '') return false
    storageSet(PREF_TERMINAL_SHELL, next)
    patchTerminal({ selectedShell: next })
    flashFileNotice(t('terminalShellSaved'), 'success')
    return true
  }

  return {
    syncContext,
    sleepNow,
    setNarrowMode,
    closeNarrowDrawer,
    addToChat,
    addActiveEditorToChat,
    openEditorContextMenu,
    closeEditorContextMenu,
    dismissSelectionCapsule,
    openDevtools,
    closeDevtools,
    setDevtoolsAutoRoute,
    sendDevtoolsOutputToChat,
    runEditorTransform,
    loadDevtoolsRuntime,
    getDevtoolsRuntime: () => devtoolsRuntimeModule,
    boot,
    refresh,
    dispose,
    toggleDirectory,
    retryNode,
    collapseAll,
    setShowIgnored,
    toggleSidebar,
    selectView,
    setSidebarWidth,
    commitSidebarWidth,
    openFile,
    openQuickFile,
    jumpToLine,
    loadPathIndex,
    prefetchPathIndex,
    releasePathIndex,
    refreshPathIndex,
    openSearchMatch,
    getEditorSelection,
    setSearchField,
    toggleSearchOption,
    setSearchPanelOption,
    openSearchPanel,
    focusSearchInput,
    runSearch,
    clearSearchResults,
    toggleSearchFile,
    setAllSearchCollapsed,
    ignoreSearchMatch,
    replaceSearchMatch,
    replaceSearchFile,
    requestReplaceAll,
    cancelReplaceAll,
    confirmReplaceAll,
    openTreeContextMenu,
    closeTreeContextMenu,
    beginCreateInline,
    beginRenameInline,
    setInlineEditValue,
    cancelInlineEdit,
    confirmInlineEdit,
    requestDeleteEntry,
    cancelDelete,
    confirmDelete,
    copyText,
    copyNodePath,
    revealTreeNode,
    openEditorSettings,
    closeEditorSettings,
    setEditorPreference,
    openExternalEditor,
    searchInFolder,
    clearSearchScope,
    clearFileNotice,
    dismissToast,
    activateTab,
    closeTab,
    closeOtherTabs,
    closeAllTabs,
    confirmCloseTabs,
    cancelCloseTabs,
    saveTab,
    retryEditor,
    reportEditorError,
    notifyEditorMounted,
    toggleInlineBlame,
    keepBlameHoverOpen,
    scheduleBlameHoverClose,
    dismissBlameHover,
    openFileHistory,
    setHistoryFilter,
    runHistorySearch,
    clearHistoryFilters,
    refreshHistory,
    selectHistoryCommit,
    closeHistoryDiff,
    openRevisionTab,
    requestGitAction,
    setGitActionField,
    cancelGitAction,
    confirmGitAction,
    loadTerminalRuntime,
    getTerminalRuntime: () => terminalRuntimeModule,
    loadTerminalShells,
    toggleTerminal,
    hideTerminal,
    openTerminalInWorkspace,
    createTerminalSession,
    registerTerminalInstance,
    unregisterTerminalInstance,
    sendTerminalInput,
    resizeTerminalSession,
    clearTerminalSession,
    selectTerminalSession,
    closeTerminalSession,
    setTerminalHeight,
    commitTerminalHeight,
    setTerminalShell,
    getEditorManager: () => editorManager,
    setEditorLocale,
    setDarkMode,
    isDarkMode: () => editorDarkMode,
    loadQuickOpenRuntime,
    getState: store.getState,
    subscribe: store.subscribe,
    t,
  }
}
