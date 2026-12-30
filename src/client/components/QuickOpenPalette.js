/**
 * Ctrl+P 快速定位弹层组件。
 */

import { QUICK_DEBOUNCE_MS, QUICK_RESULT_LIMIT, errorText } from '../utils.js'

function renderQuickHighlight(h, text, positions) {
  const value = String(text ?? '')
  if (!Array.isArray(positions) || positions.length === 0 || value.toLowerCase().length !== value.length) return value
  const unique = [...new Set(positions)]
    .filter(position => Number.isInteger(position) && position >= 0 && position < value.length)
    .sort((left, right) => left - right)
  if (unique.length === 0) return value
  const parts = []
  let cursor = 0
  for (const position of unique) {
    if (position < cursor) continue
    if (position > cursor) parts.push(h('span', { key: `t-${position}` }, value.slice(cursor, position)))
    parts.push(h('mark', { key: `m-${position}`, className: 'dck-quick-match' }, value[position]))
    cursor = position + 1
  }
  if (cursor < value.length) parts.push(h('span', { key: `t-${cursor}` }, value.slice(cursor)))
  return parts.length === 0 ? value : parts
}

function yieldQuickOpenSearch() {
  try {
    if (typeof window !== 'undefined' && typeof window.scheduler?.yield === 'function') return window.scheduler.yield()
  } catch {
    // 退回 macrotask。
  }
  return new Promise(resolve => setTimeout(resolve, 0))
}

const DEVTOOLS_COMMANDS = [
  { id: 'cmd-devtools', keys: ['转换', 'tools', 'transform', '工具', 'dev'], tab: null, labelKey: 'quickCmdTools' },
  { id: 'cmd-json', keys: ['json', 'format', '格式化'], tab: 'json', labelKey: 'dtTabJson' },
  { id: 'cmd-php', keys: ['php', 'serialize', 'unserialize', '序列化', '反序列化'], tab: 'php', labelKey: 'dtTabPhp' },
  { id: 'cmd-ts', keys: ['time', 'timestamp', 'unix', '时间戳'], tab: 'timestamp', labelKey: 'dtTabTimestamp' },
  { id: 'cmd-codec', keys: ['codec', 'url', 'base64', 'unicode', '编解码'], tab: 'codec', labelKey: 'dtTabCodec' },
]

export function createQuickOpenPalette(React, { Icons, FileIcon }) {
  const h = React.createElement

  function QuickOpenPalette({ controller, state, t, onClose, inputRef, returnFocusRef, loadRuntime }) {
    const [runtime, setRuntime] = React.useState(null)
    const [runtimeError, setRuntimeError] = React.useState(null)
    const [query, setQuery] = React.useState('')
    const [debouncedQuery, setDebouncedQuery] = React.useState('')
    const [results, setResults] = React.useState([])
    const [total, setTotal] = React.useState(0)
    const [parsedQuery, setParsedQuery] = React.useState({ raw: '', query: '', line: null, lineOnly: false })
    const [selectedIndex, setSelectedIndex] = React.useState(0)
    const [searching, setSearching] = React.useState(false)
    const listRef = React.useRef(null)
    const previousFocusRef = React.useRef(null)
    const selectedKeyRef = React.useRef(null)
    const searchQueryRef = React.useRef('')
    const selectedResultNow = results[selectedIndex]
    selectedKeyRef.current = selectedResultNow === undefined
      ? null
      : JSON.stringify([selectedResultNow.entry.workspaceId, selectedResultNow.entry.relativePath])

    React.useEffect(() => {
      const captured = returnFocusRef?.current
      if (returnFocusRef !== null && returnFocusRef !== undefined && typeof returnFocusRef === 'object') returnFocusRef.current = null
      previousFocusRef.current = captured !== null && captured !== undefined
        ? captured
        : (typeof document !== 'undefined' ? (document.activeElement ?? null) : null)
      const input = inputRef?.current
      if (input !== null && input !== undefined && typeof input.focus === 'function') input.focus()
      if (input !== null && input !== undefined && typeof input.select === 'function') input.select()
      let cancelled = false
      void controller.loadPathIndex()
      Promise.resolve()
        .then(() => loadRuntime())
        .then(module => { if (!cancelled) setRuntime(module) })
        .catch(error => { if (!cancelled) setRuntimeError(errorText(error)) })
      return () => {
        cancelled = true
        const doc = typeof document !== 'undefined' ? document : null
        const previous = previousFocusRef.current
        const canRestore = previous !== null && previous !== undefined
          && previous !== doc?.body && previous.isConnected !== false
          && typeof previous.focus === 'function'
        const fallback = canRestore
          ? null
          : (typeof doc?.querySelector === 'function'
            ? doc.querySelector('.dck-root [role="tab"][aria-selected="true"]')
            : null)
        const target = canRestore ? previous : fallback
        if (target !== null && target !== undefined && typeof target.focus === 'function') target.focus()
      }
    }, [])

    React.useEffect(() => {
      if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
      const onWindowKeyDown = event => {
        if (event.key !== 'Escape' || event.defaultPrevented === true) return
        if (event.isComposing === true || event.keyCode === 229) return
        event.preventDefault()
        event.stopPropagation?.()
        onClose()
      }
      window.addEventListener('keydown', onWindowKeyDown, true)
      return () => window.removeEventListener('keydown', onWindowKeyDown, true)
    }, [])

    React.useEffect(() => {
      const timer = setTimeout(() => setDebouncedQuery(query), QUICK_DEBOUNCE_MS)
      return () => clearTimeout(timer)
    }, [query])

    const workspaceId = state.workspace?.id ?? ''
    const indexedFiles = React.useMemo(() => {
      if (!workspaceId) return []
      return state.pathIndex.files.filter(entry => entry.workspaceId === workspaceId)
    }, [state.pathIndex.files, workspaceId])
    const recentFiles = React.useMemo(() => {
      if (!workspaceId) return []
      return state.recentFiles.filter(item => item.workspaceId === workspaceId)
    }, [state.recentFiles, workspaceId])

    React.useEffect(() => {
      let cancelled = false
      if (runtime === null) {
        if (runtimeError !== null) {
          setResults([])
          setTotal(0)
          setSelectedIndex(0)
          setSearching(false)
        }
        return () => { cancelled = true }
      }
      const parsed = runtime.parseQuickOpenQuery(debouncedQuery)
      const sameQuery = searchQueryRef.current === debouncedQuery
      searchQueryRef.current = debouncedQuery
      const previousSelectedKey = sameQuery ? selectedKeyRef.current : null
      setParsedQuery(parsed)
      if (parsed.lineOnly) {
        setResults([])
        setTotal(0)
        setSelectedIndex(0)
        setSearching(false)
        return () => { cancelled = true }
      }
      const applyFound = found => {
        if (cancelled || found === null) return
        let preservedIndex = -1
        if (previousSelectedKey !== null) {
          preservedIndex = found.results.findIndex(result => JSON.stringify([
            result.entry.workspaceId,
            result.entry.relativePath,
          ]) === previousSelectedKey)
        }
        setResults(found.results)
        setTotal(found.total)
        setSelectedIndex(previous => {
          if (preservedIndex >= 0) return preservedIndex
          if (sameQuery && previous < found.results.length) return previous
          return 0
        })
        setSearching(false)
      }
      const options = { recent: recentFiles, limit: QUICK_RESULT_LIMIT }
      if (typeof runtime.searchPathsAsync === 'function' && indexedFiles.length > 4096) {
        setSearching(true)
        void runtime.searchPathsAsync(indexedFiles, debouncedQuery, {
          ...options,
          chunkSize: 2048,
          yieldControl: yieldQuickOpenSearch,
          isCancelled: () => cancelled,
        }).then(applyFound).catch(() => {
          if (cancelled) return
          applyFound(runtime.searchPaths(indexedFiles, debouncedQuery, options))
        })
      } else {
        applyFound(runtime.searchPaths(indexedFiles, debouncedQuery, options))
      }
      return () => { cancelled = true }
    }, [runtime, runtimeError, debouncedQuery, indexedFiles, recentFiles])

    React.useEffect(() => {
      const list = listRef.current
      if (list === null || list === undefined || typeof list.querySelector !== 'function') return
      const selected = list.querySelector(`[data-index="${selectedIndex}"]`)
      if (selected !== null && selected !== undefined && typeof selected.scrollIntoView === 'function') {
        selected.scrollIntoView({ block: 'nearest' })
      }
    }, [selectedIndex, results])

    const activeTab = state.tabs.find(tab => tab.id === state.activeTabId) ?? null
    const index = state.pathIndex
    const isCommandMode = query.trimStart().startsWith('>')
    const commandQuery = isCommandMode ? query.trimStart().slice(1).trim().toLowerCase() : ''
    const matchedCommands = isCommandMode
      ? DEVTOOLS_COMMANDS.filter(cmd => commandQuery.length === 0
        || cmd.keys.some(k => k.includes(commandQuery))
        || t(cmd.labelKey).toLowerCase().includes(commandQuery))
      : []

    React.useEffect(() => {
      if (isCommandMode) setSelectedIndex(0)
    }, [isCommandMode, commandQuery])

    const commitCommand = cmd => {
      if (!cmd) return
      onClose()
      void controller.openDevtools({ tab: cmd.tab, useSelection: true })
    }

    const commit = indexToOpen => {
      if (isCommandMode) {
        if (matchedCommands.length === 0) return
        const idx = ((indexToOpen % matchedCommands.length) + matchedCommands.length) % matchedCommands.length
        commitCommand(matchedCommands[idx])
        return
      }
      if (runtime === null) return
      if (searching && query === debouncedQuery) return
      let parsed = parsedQuery
      let source = results
      let targetIndex = indexToOpen
      if (query !== debouncedQuery) {
        parsed = runtime.parseQuickOpenQuery(query)
        targetIndex = 0
        if (!parsed.lineOnly) {
          source = runtime.searchPaths(indexedFiles, query, {
            recent: recentFiles,
            limit: QUICK_RESULT_LIMIT,
          }).results
        }
      }
      if (parsed.lineOnly) {
        if (activeTab === null) return
        controller.jumpToLine(activeTab.id, parsed.line)
        onClose()
        return
      }
      const result = source[targetIndex] ?? source[0]
      if (result === undefined) return
      void controller.openQuickFile(result.entry, parsed.line)
      onClose()
    }

    const onInputKeyDown = event => {
      if (event.isComposing === true || event.keyCode === 229) return
      if (isCommandMode) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          if (matchedCommands.length > 0) setSelectedIndex(previous => (previous + 1) % matchedCommands.length)
          return
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          if (matchedCommands.length > 0) setSelectedIndex(previous => (previous - 1 + matchedCommands.length) % matchedCommands.length)
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          commit(selectedIndex)
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation?.()
          onClose()
        }
        return
      }
      if (searching) return
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        if (results.length > 0) setSelectedIndex(previous => (previous + 1) % results.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        if (results.length > 0) setSelectedIndex(previous => (previous - 1 + results.length) % results.length)
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        commit(selectedIndex)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation?.()
        onClose()
      }
    }

    let content = null
    if (isCommandMode) {
      content = matchedCommands.length === 0
        ? h('div', { className: 'dck-quick-empty', role: 'status' }, t('quickNoResults'))
        : matchedCommands.map((cmd, indexPosition) => h('button', {
          key: cmd.id,
          type: 'button',
          role: 'option',
          id: `dck-quick-opt-${indexPosition}`,
          tabIndex: -1,
          'aria-selected': indexPosition === (selectedIndex % matchedCommands.length),
          className: `dck-quick-result${indexPosition === (selectedIndex % matchedCommands.length) ? ' dck-quick-selected' : ''}`,
          'data-index': indexPosition,
          onMouseDown: event => { if (typeof event?.preventDefault === 'function') event.preventDefault() },
          onMouseEnter: () => setSelectedIndex(indexPosition),
          onClick: () => commitCommand(cmd),
        },
        h('span', { className: 'dck-quick-result-icon' }, Icons.transform(15)),
        h('span', { className: 'dck-quick-result-main' },
          h('span', { className: 'dck-quick-result-name' },
            h('span', { className: 'dck-quick-result-filename' }, t(cmd.labelKey)),
          ),
        ),
        ))
    } else if (runtimeError !== null) {
      content = h('div', { className: 'dck-quick-empty dck-quick-error', role: 'alert' }, t('quickRuntimeError', { message: runtimeError }))
    } else if (runtime === null) {
      content = h('div', { className: 'dck-quick-empty', role: 'status' }, t('quickLoadingRuntime'))
    } else if (parsedQuery.lineOnly) {
      content = h('div', { className: 'dck-quick-empty', role: 'status' },
        activeTab === null ? t('quickNoActiveFile') : t('quickLineJump', { line: parsedQuery.line }),
      )
    } else if (results.length === 0) {
      if (searching) {
        content = h('div', { className: 'dck-quick-empty', role: 'status' }, t('quickSearching'))
      } else if (index.files.length === 0 && index.error !== null) {
        content = h('div', { className: 'dck-quick-empty dck-quick-error', role: 'alert' }, t('indexError', { message: index.error }))
      } else if (index.files.length === 0 && (index.building || index.status === 'loading' || index.status === 'idle')) {
        content = h('div', { className: 'dck-quick-empty', role: 'status' }, t('quickIndexLoading'))
      } else {
        content = h('div', { className: 'dck-quick-empty', role: 'status' },
          parsedQuery.query.length > 0 ? t('quickNoResults') : t('quickNoRecent'),
        )
      }
    } else {
      content = results.map((result, indexPosition) => {
        const entry = result.entry
        return h('button', {
          key: `${entry.workspaceId}:${entry.relativePath}`,
          type: 'button',
          role: 'option',
          id: `dck-quick-opt-${indexPosition}`,
          tabIndex: -1,
          'aria-selected': indexPosition === selectedIndex,
          className: `dck-quick-result${indexPosition === selectedIndex ? ' dck-quick-selected' : ''}`,
          'data-index': indexPosition,
          title: entry.relativePath,
          onMouseDown: event => { if (typeof event?.preventDefault === 'function') event.preventDefault() },
          onMouseEnter: () => setSelectedIndex(indexPosition),
          onClick: () => commit(indexPosition),
        },
        h('span', { className: 'dck-quick-result-icon' }, h(FileIcon, { name: entry.fileName, size: 16 })),
        h('span', { className: 'dck-quick-result-main' },
          h('span', { className: 'dck-quick-result-name' },
            h('span', { className: 'dck-quick-result-filename' },
              renderQuickHighlight(h, entry.fileName, result.fileNamePositions),
            ),
            result.recent === true
              ? h('span', { className: 'dck-quick-result-badge' }, t('recentlyOpened'))
              : null,
          ),
          h('span', { className: 'dck-quick-result-path' },
            renderQuickHighlight(h, entry.relativePath, result.pathPositions),
          ),
        ),
        )
      })
    }

    const statusParts = []
    if (index.building) statusParts.push(t('indexBuilding'))
    else if (index.error !== null) statusParts.push(t('indexError', { message: index.error }))
    else if (index.status === 'ready') statusParts.push(t('indexReady', { count: index.total }))
    if (index.truncatedWorkspaces.length > 0) statusParts.push(t('indexTruncated', { count: index.truncatedWorkspaces.length }))
    if (index.workspaceErrors.length > 0) statusParts.push(t('indexWorkspaceErrors', { count: index.workspaceErrors.length }))
    if (index.cacheError !== null) statusParts.push(t('indexCacheError', { message: index.cacheError }))
    if (searching) statusParts.push(t('quickSearching'))
    if (runtime !== null && results.length > 0) {
      statusParts.push(parsedQuery.query.length === 0
        ? t('quickRecentSummary', { shown: results.length })
        : t('quickResultSummary', { shown: results.length, total }))
    }

    return h('div', {
      className: 'dck-quick-mask',
      role: 'presentation',
      onMouseDown: event => {
        if (event.target === event.currentTarget) onClose()
      },
    },
    h('div', {
      className: 'dck-quick-panel',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': t('quickOpenLabel'),
      onMouseDown: event => { if (typeof event?.stopPropagation === 'function') event.stopPropagation() },
      onKeyDown: event => {
        if (event.isComposing === true || event.keyCode === 229) return
        if (event.key === 'Escape' && event.defaultPrevented !== true) {
          event.preventDefault()
          event.stopPropagation?.()
          onClose()
          return
        }
        if (event.key !== 'Tab' || typeof event.currentTarget?.querySelectorAll !== 'function') return
        const focusable = [...event.currentTarget.querySelectorAll(
          'input:not([disabled]), button:not([disabled]):not([tabindex="-1"])',
        )].filter(element => element.tabIndex !== -1)
        if (focusable.length === 0) {
          event.preventDefault()
          return
        }
        const doc = typeof document !== 'undefined' ? document : null
        let position = focusable.indexOf(doc?.activeElement ?? null)
        if (position < 0) position = event.shiftKey === true ? 0 : focusable.length - 1
        const nextIndex = event.shiftKey === true
          ? (position <= 0 ? focusable.length - 1 : position - 1)
          : (position >= focusable.length - 1 ? 0 : position + 1)
        event.preventDefault()
        const next = focusable[nextIndex]
        if (next !== null && next !== undefined && typeof next.focus === 'function') next.focus()
      },
    },
    h('div', { className: 'dck-quick-search' },
      h('span', { className: 'dck-quick-icon' }, Icons.search(15)),
      h('input', {
        ref: inputRef,
        type: 'text',
        className: 'dck-quick-input',
        value: query,
        placeholder: t('quickInputPlaceholder'),
        'aria-label': t('quickInputPlaceholder'),
        role: 'combobox',
        'aria-expanded': true,
        'aria-controls': 'dck-quick-listbox',
        'aria-autocomplete': 'list',
        'aria-activedescendant': isCommandMode
          ? (matchedCommands.length > 0 ? `dck-quick-opt-${selectedIndex % matchedCommands.length}` : undefined)
          : (results.length > 0 ? `dck-quick-opt-${selectedIndex}` : undefined),
        autoComplete: 'off',
        spellCheck: false,
        onChange: event => setQuery(event.target.value),
        onKeyDown: onInputKeyDown,
      }),
      h('button', {
        type: 'button',
        className: 'dck-quick-refresh',
        title: t('refreshIndex'),
        'aria-label': t('refreshIndex'),
        disabled: index.building,
        onClick: () => { void controller.refreshPathIndex() },
      }, index.building
        ? h('span', { className: 'dck-spinner', 'aria-hidden': true })
        : Icons.refresh(14)),
    ),
    !isCommandMode && parsedQuery.line !== null && parsedQuery.lineOnly !== true
      ? h('div', { className: 'dck-quick-linehint', role: 'status' }, t('quickLineJumpNamed', { line: parsedQuery.line }))
      : null,
    h('div', {
      ref: listRef,
      id: 'dck-quick-listbox',
      className: `dck-quick-results dck-scroll${searching ? ' dck-searching' : ''}`,
      role: 'listbox',
      'aria-label': t('quickOpenLabel'),
      'aria-busy': searching,
    }, content),
    h('div', { className: 'dck-quick-footer' },
      h('span', { className: 'dck-quick-status' }, statusParts.join(' · ')),
      h('span', { className: 'dck-quick-keys' },
        h('span', { className: 'dck-quick-key-item' }, h('kbd', { className: 'dck-kbd-mini' }, '↑↓'), t('quickKeySelect')),
        h('span', { className: 'dck-quick-key-item' }, h('kbd', { className: 'dck-kbd-mini' }, 'Enter'), t('quickKeyOpen')),
        h('span', { className: 'dck-quick-key-item' }, h('kbd', { className: 'dck-kbd-mini' }, 'Esc'), t('quickKeyClose')),
      ),
    ),
    ))
  }

  return { QuickOpenPalette }
}
