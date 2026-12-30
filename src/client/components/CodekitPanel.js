/**
 * CodeKit 主面板容器组件。
 */

import { STYLES } from '../styles.js'
import {
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  altShortcutLabel,
  detectDarkMode,
  localeCodeOf,
  nodeKey,
} from '../utils.js'

export function createCodekitPanel(React, primitives, components) {
  const h = React.createElement
  const { Icons, menuIcon, PortalMenu, buildTreeContextMenuItems } = primitives
  const {
    EmptyState,
    TreeNode,
    TreeInlineRow,
    Welcome,
    TabBar,
    Breadcrumbs,
    FileContent,
    BlameHoverCard,
    SelectionCapsule,
    FileHistoryView,
    TerminalDrawer,
    SearchPane,
    QuickOpenPalette,
    UnsavedCloseDialog,
    ReplaceConfirmDialog,
    DeleteConfirmDialog,
    EditorSettingsDialog,
    GitActionDialog,
  } = components

  function ActiveCodekitPanel(props) {
    const { controller, locale, localeCode, state } = props
    const stateRef = React.useRef(state)
    stateRef.current = state
    const rootRef = React.useRef(null)
    const quickInputRef = React.useRef(null)
    const searchInputRef = React.useRef(null)
    const replaceInputRef = React.useRef(null)
    const inlineInputRef = React.useRef(null)
    const quickOpenReturnFocusRef = React.useRef(null)
    const lastFocusedRef = React.useRef(null)
    const cleanupResizeRef = React.useRef(null)
    const [tabMenu, setTabMenu] = React.useState(null)
    const [explorerMenu, setExplorerMenu] = React.useState(null)
    const [darkMode, setDarkMode] = React.useState(() => detectDarkMode())
    const [quickOpenOpen, setQuickOpenOpen] = React.useState(false)
    const quickOpenOpenRef = React.useRef(false)
    quickOpenOpenRef.current = quickOpenOpen
    const dtRuntime = controller.getDevtoolsRuntime?.() ?? null
    const DevtoolsModalComp = React.useMemo(
      () => (dtRuntime !== null ? dtRuntime.createDevtoolsModal(React, { Icons }).DevtoolsModal : null),
      [dtRuntime],
    )

    React.useEffect(() => {
      const root = rootRef.current
      if (root === null || root === undefined || typeof ResizeObserver !== 'function') return undefined
      const observer = new ResizeObserver(entries => {
        const width = entries?.[0]?.contentRect?.width
        if (Number.isFinite(width) && width > 0) controller.setNarrowMode?.(width < 680)
      })
      observer.observe(root)
      return () => observer.disconnect()
    }, [controller])

    React.useEffect(() => {
      controller.setEditorLocale(localeCode)
    }, [controller, localeCode])

    React.useEffect(() => {
      const sync = () => {
        const next = detectDarkMode()
        setDarkMode(next)
        controller.setDarkMode(next)
      }
      sync()
      const hasWindow = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      const query = hasWindow ? window.matchMedia('(prefers-color-scheme: dark)') : null
      if (query !== null && typeof query.addEventListener === 'function') query.addEventListener('change', sync)
      let docObserver = null
      let bodyObserver = null
      if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
        if (document.documentElement) {
          docObserver = new MutationObserver(sync)
          docObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme', 'data-color-scheme', 'data-ds-theme-source', 'class'],
          })
        }
        if (document.body) {
          bodyObserver = new MutationObserver(sync)
          bodyObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ['data-ds-dark-theme', 'data-theme', 'data-color-scheme', 'class'],
          })
        }
      }
      return () => {
        if (query !== null && typeof query.removeEventListener === 'function') query.removeEventListener('change', sync)
        docObserver?.disconnect()
        bodyObserver?.disconnect()
      }
    }, [controller])

    React.useEffect(() => {
      if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
      const onFocusIn = event => {
        const target = event.target
        if (target !== null && target !== undefined && typeof rootRef.current?.contains === 'function'
          && rootRef.current.contains(target)) lastFocusedRef.current = target
      }
      document.addEventListener('focusin', onFocusIn, true)
      return () => document.removeEventListener('focusin', onFocusIn, true)
    }, [])

    React.useEffect(() => {
      if (state.view !== 'search' || !state.sidebarVisible) return
      const target = state.search.focusTarget === 'replace' ? replaceInputRef.current : searchInputRef.current
      if (target === null || target === undefined) return
      if (typeof target.focus === 'function') target.focus()
      if (state.search.focusTarget !== 'replace' && typeof target.select === 'function') target.select()
    }, [state.view, state.sidebarVisible, state.search.focusTick, state.search.focusTarget])

    React.useEffect(() => {
      const edit = state.inlineEdit
      if (edit === null || edit === undefined) return
      const input = inlineInputRef.current
      if (input === null || input === undefined) return
      if (typeof input.focus === 'function') input.focus()
      if (edit.mode === 'rename' && typeof input.select === 'function') input.select()
    }, [state.inlineEdit?.focusTick])

    React.useEffect(() => {
      const request = state.treeFocusRequest
      if (request === null || request === undefined) return
      const root = rootRef.current
      if (root === null || root === undefined || typeof root.querySelectorAll !== 'function') return
      for (const row of root.querySelectorAll('.dck-row')) {
        if (row?.dataset?.dckWorkspace === request.workspaceId && row?.dataset?.dckPath === request.relativePath) {
          if (typeof row.focus === 'function') row.focus({ preventScroll: true })
          break
        }
      }
    }, [state.treeFocusRequest?.tick])

    React.useEffect(() => {
      if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
      const onKeyDown = event => {
        if (event.isComposing === true || event.keyCode === 229) return
        const key = String(event.key).toLowerCase()
        if (key === 'escape') {
          if (event.defaultPrevented === true) return
          const cur = stateRef.current
          if (cur.devtools?.open === true && controller.getDevtoolsRuntime?.() === null) {
            event.preventDefault()
            event.stopPropagation?.()
            controller.closeDevtools()
          } else if (cur.blameHover !== null) {
            event.preventDefault()
            event.stopPropagation?.()
            controller.dismissBlameHover?.()
          } else if (cur.selectionCapsule !== null) {
            event.preventDefault()
            event.stopPropagation?.()
            controller.dismissSelectionCapsule?.()
          }
          return
        }
        const closeAllMenus = () => {
          setTabMenu(null)
          setExplorerMenu(null)
          controller.closeTreeContextMenu()
          controller.closeEditorContextMenu?.()
          controller.dismissBlameHover?.()
          controller.dismissSelectionCapsule?.()
        }
        // Alt+P（Mac: Option+P）：打开代码工作台内部 Quick Open；Alt+T 打开/关闭文本转换工具。
        if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          if (event.code !== 'KeyP' && key !== 'p' && event.code !== 'KeyT' && key !== 't') return
          const root = rootRef.current
          if (root === null || root === undefined || root.isConnected === false) return
          if (typeof root.getClientRects === 'function' && root.getClientRects().length === 0) return
          const target = event.target
          const tagName = typeof target?.tagName === 'string' ? target.tagName.toLowerCase() : ''
          const targetIsEditable = tagName === 'input' || tagName === 'textarea' || tagName === 'select' || target?.isContentEditable === true
          if (targetIsEditable && typeof root.contains === 'function' && !root.contains(target)) return
          if (stateRef.current.pendingClose !== null || stateRef.current.search.confirmReplaceAll !== null
            || stateRef.current.pendingDelete !== null || stateRef.current.editorSettings.open === true
            || stateRef.current.gitAction !== null) {
            event.preventDefault()
            event.stopPropagation?.()
            return
          }
          event.preventDefault()
          event.stopPropagation?.()
          closeAllMenus()
          if (event.code === 'KeyT' || key === 't') {
            if (quickOpenOpenRef.current) return
            if (stateRef.current.devtools?.open === true) controller.closeDevtools()
            else void controller.openDevtools({ useSelection: true })
            return
          }
          if (stateRef.current.devtools?.open === true) return
          if (quickOpenOpenRef.current) {
            const input = quickInputRef.current
            if (input !== null && input !== undefined && typeof input.focus === 'function') input.focus()
            if (input !== null && input !== undefined && typeof input.select === 'function') input.select()
          } else {
            quickOpenReturnFocusRef.current = typeof document !== 'undefined' ? (document.activeElement ?? null) : null
            setQuickOpenOpen(true)
          }
          return
        }
        if (!(event.ctrlKey || event.metaKey) || event.altKey) return
        if (!event.shiftKey && (event.code === 'Backquote' || key === '`')) {
          const root = rootRef.current
          if (root === null || root === undefined || root.isConnected === false) return
          if (typeof root.getClientRects === 'function' && root.getClientRects().length === 0) return
          const target = event.target
          const tagName = typeof target?.tagName === 'string' ? target.tagName.toLowerCase() : ''
          const targetIsEditable = tagName === 'input' || tagName === 'textarea' || tagName === 'select' || target?.isContentEditable === true
          if (targetIsEditable && typeof root.contains === 'function' && !root.contains(target)) return
          if (quickOpenOpenRef.current || stateRef.current.pendingClose !== null || stateRef.current.search.confirmReplaceAll !== null
            || stateRef.current.pendingDelete !== null || stateRef.current.editorSettings.open === true
            || stateRef.current.gitAction !== null || stateRef.current.devtools?.open === true) return
          event.preventDefault()
          event.stopPropagation?.()
          closeAllMenus()
          void controller.toggleTerminal()
          return
        }
        if (event.shiftKey) {
          if (key !== 'f' && key !== 'h') return
          const root = rootRef.current
          if (root === null || root === undefined || root.isConnected === false) return
          if (typeof root.getClientRects === 'function' && root.getClientRects().length === 0) return
          const target = event.target
          const tagName = typeof target?.tagName === 'string' ? target.tagName.toLowerCase() : ''
          const targetIsEditable = tagName === 'input' || tagName === 'textarea' || tagName === 'select' || target?.isContentEditable === true
          if (targetIsEditable && typeof root.contains === 'function' && !root.contains(target)) return
          event.preventDefault()
          event.stopPropagation?.()
          closeAllMenus()
          if (quickOpenOpenRef.current || stateRef.current.devtools?.open === true) return
          if (stateRef.current.pendingClose !== null || stateRef.current.search.confirmReplaceAll !== null
            || stateRef.current.pendingDelete !== null || stateRef.current.editorSettings.open === true
            || stateRef.current.gitAction !== null) return
          if (key === 'f') {
            const inSearchPane = typeof target?.closest === 'function' && target.closest('.dck-search-pane') !== null
            const selected = inSearchPane ? '' : controller.getEditorSelection()
            controller.openSearchPanel({ replace: false, prefill: selected.length > 0 ? selected : null })
          } else {
            controller.openSearchPanel({ replace: true })
          }
          return
        }
        if (key !== 's') return
        const root = rootRef.current
        if (root === null || root === undefined || root.isConnected === false) return
        if (typeof root.getClientRects === 'function' && root.getClientRects().length === 0) return
        const target = event.target
        const tagName = typeof target?.tagName === 'string' ? target.tagName.toLowerCase() : ''
        const targetIsEditable = tagName === 'input' || tagName === 'textarea' || tagName === 'select' || target?.isContentEditable === true
        if (targetIsEditable && typeof root.contains === 'function' && !root.contains(target)) return
        closeAllMenus()
        if (quickOpenOpenRef.current || stateRef.current.pendingClose !== null || stateRef.current.search.confirmReplaceAll !== null
          || stateRef.current.pendingDelete !== null || stateRef.current.editorSettings.open === true
          || stateRef.current.gitAction !== null || stateRef.current.devtools?.open === true) {
          event.preventDefault()
          event.stopPropagation?.()
          return
        }
        event.preventDefault()
        event.stopPropagation?.()
        const activeId = stateRef.current.activeTabId
        if (activeId !== null) void controller.saveTab(activeId)
      }
      window.addEventListener('keydown', onKeyDown, true)
      return () => window.removeEventListener('keydown', onKeyDown, true)
    }, [controller])

    React.useEffect(() => () => {
      if (typeof cleanupResizeRef.current === 'function') cleanupResizeRef.current()
    }, [])

    const t = controller.t
    const activeTab = state.tabs.find(tab => tab.id === state.activeTabId) ?? null
    const activeFile = activeTab === null ? null : state.files[activeTab.id]

    const openTabMenu = (event, tabId) => {
      event.preventDefault()
      setExplorerMenu(null)
      controller.closeTreeContextMenu()
      setTabMenu({ tabId, x: event.clientX, y: event.clientY })
    }

    const openExplorerMenu = event => {
      event.stopPropagation()
      setTabMenu(null)
      controller.closeTreeContextMenu()
      controller.closeEditorContextMenu?.()
      const rect = event.currentTarget?.getBoundingClientRect?.()
      setExplorerMenu({
        x: rect ? rect.left : event.clientX,
        y: rect ? rect.bottom + 4 : event.clientY,
      })
    }

    const beginResize = event => {
      if (event.button !== undefined && event.button !== 0) return
      event.preventDefault()
      if (typeof window === 'undefined') return
      if (typeof cleanupResizeRef.current === 'function') cleanupResizeRef.current()
      const startX = event.clientX
      const startWidth = controller.getState().sidebarWidth
      const move = moveEvent => {
        controller.setSidebarWidth(startWidth + (moveEvent.clientX - startX))
      }
      const finish = () => {
        controller.commitSidebarWidth()
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
        cleanupResizeRef.current = null
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
      cleanupResizeRef.current = finish
    }

    const isExplorer = state.view === 'explorer'
    const workspace = state.workspace
    const rootNode = workspace !== null ? (state.nodes[nodeKey(workspace.id, '')] ?? null) : null
    const topNodes = rootNode?.children === null || rootNode?.children === undefined
      ? []
      : rootNode.children.map(key => state.nodes[key]).filter(Boolean).filter(node => state.showIgnored || !node.ignored)
    const isCreatingAtRoot = workspace !== null
      && state.inlineEdit !== null
      && state.inlineEdit !== undefined
      && (state.inlineEdit.mode === 'newFile' || state.inlineEdit.mode === 'newFolder')
      && state.inlineEdit.workspaceId === workspace.id
      && state.inlineEdit.parentPath === ''

    let sidebarContent = null
    if (isExplorer) {
      if (state.loading && rootNode === null) {
        sidebarContent = h(EmptyState, {
          icon: h('span', { className: 'dck-spinner', style: { width: '16px', height: '16px' }, 'aria-hidden': true }),
          title: t('loadingFolder'),
        })
      } else if (rootNode === null) {
        sidebarContent = h(EmptyState, {
          icon: Icons.explorer(22),
          title: t('noWorkspaceTitle'),
          hint: t('noWorkspaceHint'),
          action: h('button', { type: 'button', className: 'dck-btn', onClick: () => { void controller.refresh() } }, t('refresh')),
        })
      } else if (rootNode.error !== null) {
        sidebarContent = h(EmptyState, {
          icon: Icons.alert(22),
          title: rootNode.error,
          action: h('button', { type: 'button', className: 'dck-btn', onClick: () => { void controller.retryNode(rootNode.key) } }, t('retry')),
        })
      } else if (rootNode.children === null) {
        sidebarContent = h(EmptyState, {
          icon: h('span', { className: 'dck-spinner', style: { width: '16px', height: '16px' }, 'aria-hidden': true }),
          title: t('loadingFolder'),
        })
      } else if (topNodes.length === 0 && !isCreatingAtRoot) {
        sidebarContent = h(EmptyState, {
          icon: Icons.explorer(20),
          title: (rootNode.children?.length ?? 0) > 0 ? t('onlyIgnored') : t('emptyFolder'),
        })
      } else {
        sidebarContent = h('div', {
          className: 'dck-tree dck-scroll',
          onScroll: () => controller.closeTreeContextMenu(),
        },
        h('div', { className: 'dck-tree-inner' },
          isCreatingAtRoot
            ? h(TreeInlineRow, {
              inlineEdit: state.inlineEdit,
              depth: 0,
              kind: state.inlineEdit.mode === 'newFolder' ? 'folder' : 'file',
              controller,
              t,
              inputRef: inlineInputRef,
            })
            : null,
          topNodes.map(node => h(TreeNode, {
            key: node.key,
            node,
            state,
            controller,
            t,
            activeTab,
            onTreeContextMenu: (targetNode, event) => {
              setTabMenu(null)
              setExplorerMenu(null)
              controller.closeEditorContextMenu?.()
              controller.openTreeContextMenu(targetNode, { x: event.clientX, y: event.clientY })
            },
            inlineInputRef,
          })),
        ))
      }
    } else {
      sidebarContent = h(SearchPane, {
        state,
        controller,
        t,
        searchInputRef,
        replaceInputRef,
      })
    }

    const handleTreeMenuSelect = (menu, id) => {
      if (menu === null || menu === undefined) return
      controller.closeTreeContextMenu()
      const target = {
        workspaceId: menu.workspaceId,
        path: menu.relativePath,
        relativePath: menu.relativePath,
        name: menu.name,
        kind: menu.kind,
      }
      if (id === 'new-file') controller.beginCreateInline('file', target)
      else if (id === 'new-folder') controller.beginCreateInline('folder', target)
      else if (id === 'add-to-chat') {
        void controller.addToChat({
          relativePath: menu.relativePath,
          kind: menu.kind === 'folder' ? 'folder' : 'file',
        })
      } else if (id === 'search-folder') void controller.searchInFolder(target)
      else if (id === 'copy-path') void controller.copyNodePath(target, true)
      else if (id === 'copy-relative') void controller.copyNodePath(target, false)
      else if (id === 'reveal') void controller.revealTreeNode(target)
      else if (id === 'rename') controller.beginRenameInline(target)
      else if (id === 'delete') void controller.requestDeleteEntry(target)
      else if (id === 'open') {
        controller.closeNarrowDrawer?.()
        void controller.openFile({ workspaceId: menu.workspaceId, path: menu.relativePath, name: menu.name, kind: 'file' })
      } else if (id === 'file-history') void controller.openFileHistory(target)
      else if (id === 'open-terminal') void controller.openTerminalInWorkspace(menu.workspaceId, menu.relativePath)
      else if (id === 'open-external') void controller.openExternalEditor(target)
    }

    const search = state.search
    const searchHasResults = search.groups.length > 0
    let searchAnyExpanded = false
    for (const group of search.groups) {
      if (group.files.some(file => search.collapsedFiles[file.id] === false)) {
        searchAnyExpanded = true
        break
      }
    }

    const activeEdTab = state.editorContextMenu === null
      ? null
      : state.tabs.find(tab => tab.id === state.editorContextMenu.tabId) ?? null
    const edReadOnly = activeEdTab?.kind === 'revision' || (activeEdTab !== null && state.files[activeEdTab.id]?.readOnly === true)
    const editorTransformSubmenu = [
      { id: 'tx:json-format', label: t('txJsonFormat'), disabled: edReadOnly },
      { id: 'tx:json-minify', label: t('txJsonMinify'), disabled: edReadOnly },
      { id: 'tx:json-unescape', label: t('txJsonUnescape'), disabled: edReadOnly },
      { id: 'tx:json-escape', label: t('txJsonEscape'), disabled: edReadOnly },
      { type: 'separator', id: 'sep-tx-1' },
      { id: 'tx:url-decode', label: t('txUrlDecode'), disabled: edReadOnly },
      { id: 'tx:url-encode', label: t('txUrlEncode'), disabled: edReadOnly },
      { id: 'tx:base64-decode', label: t('txBase64Decode'), disabled: edReadOnly },
      { id: 'tx:base64-encode', label: t('txBase64Encode'), disabled: edReadOnly },
      { id: 'tx:unicode-decode', label: t('txUnicodeDecode'), disabled: edReadOnly },
      { id: 'tx:unicode-encode', label: t('txUnicodeEncode'), disabled: edReadOnly },
      { type: 'separator', id: 'sep-tx-2' },
      { id: 'tx:open-devtools', label: t('txOpenDevtools') },
    ]
    const editorMenuItems = state.editorContextMenu === null ? [] : [
      ...(state.editorContextMenu.hasSelection
        ? [{ id: 'add-selection', label: t('editorMenuAddSelection'), icon: Icons.addToChat(14) }]
        : []),
      { id: 'add-file', label: t('editorMenuAddFile'), icon: Icons.addToChat(14) },
      { id: 'transform', label: t('editorMenuTransform'), icon: Icons.transform(14), submenu: editorTransformSubmenu },
      { type: 'separator', id: 'sep-ed' },
      { id: 'file-history', label: t('fileMenuHistory'), icon: Icons.history(14) },
    ]

    const menuTab = tabMenu === null ? null : (state.tabs.find(tab => tab.id === tabMenu.tabId) ?? null)
    const tabMenuItems = tabMenu === null ? [] : [
      ...((menuTab?.kind ?? 'file') === 'file' ? [{ id: 'file-history', label: t('fileMenuHistory') }, { type: 'separator', id: 'sep-tab-hist' }] : []),
      { id: 'close', label: t('closeTab') },
      { type: 'separator', id: 'sep-tab' },
      { id: 'close-others', label: t('closeOthers'), disabled: state.tabs.length <= 1 },
      { id: 'close-all', label: t('closeAll') },
    ]

    const explorerMenuItems = [
      { id: 'refresh', label: t('refreshTree'), icon: Icons.refresh(14), disabled: state.loading },
      { id: 'collapse', label: t('collapseAll'), icon: Icons.collapse(14) },
      ...(workspace !== null
        ? [{ id: 'open-terminal', label: t('openTerminalRoot'), icon: Icons.terminal(14) }]
        : []),
      { type: 'separator', id: 'sep-exp' },
      { id: 'toggle-ignored', label: t(state.showIgnored ? 'hideIgnored' : 'showIgnored'), icon: Icons.eye(state.showIgnored, 14) },
    ]

    const modalOpen = state.pendingClose !== null
    const replaceConfirmOpen = search.confirmReplaceAll !== null
    const backgroundBlocked = modalOpen || quickOpenOpen || replaceConfirmOpen
      || state.pendingDelete !== null || state.editorSettings.open === true || state.gitAction !== null
      || state.devtools?.open === true

    return h('div', { ref: rootRef, className: `dck-root${darkMode ? ' dck-dark' : ''}${state.narrowMode ? ' dck-narrow' : ''}` },
      h('style', { key: 'style' }, STYLES),
      h('header', {
        className: 'dck-header',
        inert: backgroundBlocked ? true : undefined,
        'aria-hidden': backgroundBlocked ? true : undefined,
      },
        h('button', {
          type: 'button',
          className: `dck-tool${state.sidebarVisible ? ' dck-on' : ''}`,
          title: t('toggleSidebar'),
          'aria-label': t('toggleSidebar'),
          'aria-pressed': state.sidebarVisible,
          onClick: () => controller.toggleSidebar(),
        }, Icons.sidebarToggle(15)),
        h('div', { className: 'dck-brand' },
          h('span', { className: 'dck-brand-mark' }, Icons.logo(16)),
          h('span', { className: 'dck-brand-name' }, workspace?.title || t('appName')),
        ),
        h('button', {
          type: 'button',
          className: 'dck-quick',
          title: t('quickHint'),
          'aria-label': t('quickPlaceholder'),
          'aria-haspopup': 'dialog',
          'aria-expanded': quickOpenOpen,
          'aria-keyshortcuts': 'Alt+P',
          onClick: event => {
            quickOpenReturnFocusRef.current = event?.currentTarget
              ?? (typeof document !== 'undefined' ? (document.activeElement ?? null) : null)
            setTabMenu(null)
            setExplorerMenu(null)
            controller.closeTreeContextMenu()
            setQuickOpenOpen(true)
          },
        },
          h('span', { className: 'dck-quick-icon' }, Icons.search(14)),
          h('span', { className: 'dck-quick-placeholder' }, t('quickPlaceholder')),
          h('kbd', { className: 'dck-kbd', title: t('quickHint') }, altShortcutLabel('P')),
        ),
        h('div', { className: 'dck-header-tail' },
          h('button', {
            type: 'button',
            className: `dck-tool${state.devtools?.open ? ' dck-on' : ''}`,
            title: t('devtoolsButtonTitle', { shortcut: altShortcutLabel('T') }),
            'aria-label': t('dtTitle'),
            'aria-pressed': state.devtools?.open === true,
            onClick: () => {
              setTabMenu(null)
              setExplorerMenu(null)
              controller.closeTreeContextMenu()
              if (state.devtools?.open) controller.closeDevtools()
              else void controller.openDevtools({ useSelection: true })
            },
          }, Icons.transform(15)),
          h('button', {
            type: 'button',
            className: `dck-tool${state.terminal.open ? ' dck-on' : ''}`,
            title: t('terminalToggle'),
            'aria-label': t('terminalToggle'),
            'aria-pressed': state.terminal.open,
            onClick: () => {
              setTabMenu(null)
              setExplorerMenu(null)
              controller.closeTreeContextMenu()
              void controller.toggleTerminal()
            },
          }, Icons.terminal(15)),
          h('button', {
            type: 'button',
            className: 'dck-tool',
            title: t('editorSettingsTitle'),
            'aria-label': t('editorSettingsTitle'),
            onClick: () => {
              setTabMenu(null)
              setExplorerMenu(null)
              controller.closeTreeContextMenu()
              controller.openEditorSettings()
            },
          }, menuIcon('settings', Icons.settings(15))),
        ),
      ),
      h('div', {
        className: 'dck-body',
        inert: backgroundBlocked ? true : undefined,
        'aria-hidden': backgroundBlocked ? true : undefined,
      },
        state.sidebarVisible && state.narrowMode
          ? h('div', {
            className: 'dck-drawer-backdrop',
            'aria-hidden': true,
            onClick: () => controller.closeNarrowDrawer(),
          })
          : null,
        state.sidebarVisible
          ? h('aside', {
            className: `dck-sidebar${state.narrowMode ? ' dck-sidebar-drawer' : ''}`,
            style: { width: state.narrowMode ? `${Math.min(state.sidebarWidth, 300)}px` : `${state.sidebarWidth}px` },
            'aria-label': t(isExplorer ? 'explorer' : 'search'),
          },
          h('div', { className: 'dck-sidebar-head' },
            h('div', { className: 'dck-seg', role: 'tablist', 'aria-label': t('activityLabel') },
              h('button', {
                type: 'button',
                role: 'tab',
                className: `dck-seg-btn${isExplorer ? ' dck-seg-active' : ''}`,
                title: t('explorer'),
                'aria-label': t('explorer'),
                'aria-selected': isExplorer,
                onClick: () => {
                  setExplorerMenu(null)
                  if (!isExplorer) controller.selectView('explorer')
                },
              }, Icons.explorer(13), h('span', null, t('sidebarFiles'))),
              h('button', {
                type: 'button',
                role: 'tab',
                className: `dck-seg-btn${!isExplorer ? ' dck-seg-active' : ''}`,
                title: t('search'),
                'aria-label': t('search'),
                'aria-selected': !isExplorer,
                onClick: () => {
                  setExplorerMenu(null)
                  controller.openSearchPanel({ replace: false })
                },
              }, Icons.search(13), h('span', null, t('sidebarSearch'))),
            ),
            isExplorer
              ? h('div', { className: 'dck-sidebar-actions' },
                workspace !== null
                  ? h('button', {
                    type: 'button',
                    className: 'dck-tool',
                    title: t('newFileRoot'),
                    'aria-label': t('newFileRoot'),
                    onClick: () => {
                      setExplorerMenu(null)
                      void controller.beginCreateInline('file', { workspaceId: workspace.id, path: '', kind: 'workspace' })
                    },
                  }, Icons.newFile(13))
                  : null,
                workspace !== null
                  ? h('button', {
                    type: 'button',
                    className: 'dck-tool',
                    title: t('newFolderRoot'),
                    'aria-label': t('newFolderRoot'),
                    onClick: () => {
                      setExplorerMenu(null)
                      void controller.beginCreateInline('folder', { workspaceId: workspace.id, path: '', kind: 'workspace' })
                    },
                  }, Icons.newFolder(13))
                  : null,
                h('button', {
                  type: 'button',
                  className: `dck-tool${explorerMenu !== null ? ' dck-on' : ''}`,
                  title: t('explorerMore'),
                  'aria-label': t('explorerMore'),
                  'aria-haspopup': 'menu',
                  'aria-expanded': explorerMenu !== null,
                  onClick: openExplorerMenu,
                }, Icons.more(14)),
              )
              : h('div', { className: 'dck-sidebar-actions' },
                h('button', {
                  type: 'button',
                  className: 'dck-tool',
                  title: t('searchRefresh'),
                  'aria-label': t('searchRefresh'),
                  disabled: search.query.length === 0 || search.replacing,
                  onClick: () => { void controller.runSearch() },
                }, h('span', { className: search.status === 'searching' ? 'dck-spinning' : undefined }, Icons.refresh(14))),
                h('button', {
                  type: 'button',
                  className: 'dck-tool',
                  title: searchAnyExpanded ? t('searchCollapseAll') : t('searchExpandAll'),
                  'aria-label': searchAnyExpanded ? t('searchCollapseAll') : t('searchExpandAll'),
                  disabled: !searchHasResults || search.replacing,
                  onClick: () => controller.setAllSearchCollapsed(searchAnyExpanded),
                }, Icons.collapse(14)),
                h('button', {
                  type: 'button',
                  className: 'dck-tool',
                  title: t('searchClear'),
                  'aria-label': t('searchClear'),
                  disabled: search.replacing || (!searchHasResults && search.status === 'idle' && search.error === null && search.notice === null),
                  onClick: () => controller.clearSearchResults(),
                }, Icons.close(12)),
              ),
          ),
          h('div', { className: 'dck-sidebar-body' },
            state.error !== null && isExplorer
              ? h('div', { className: 'dck-banner', role: 'alert' },
                h('span', { className: 'dck-banner-text' }, state.error),
                h('button', { type: 'button', className: 'dck-link', onClick: () => { void controller.refresh() } }, t('retry')),
              )
              : null,
            sidebarContent,
          ))
          : null,
        state.sidebarVisible && !state.narrowMode
          ? h('div', {
            className: 'dck-resizer',
            role: 'separator',
            tabIndex: 0,
            'aria-orientation': 'vertical',
            'aria-label': t('resizeSidebar'),
            'aria-valuemin': SIDEBAR_MIN,
            'aria-valuemax': SIDEBAR_MAX,
            'aria-valuenow': state.sidebarWidth,
            onPointerDown: beginResize,
            onDoubleClick: () => {
              controller.setSidebarWidth(SIDEBAR_DEFAULT)
              controller.commitSidebarWidth()
            },
            onKeyDown: event => {
              let next = null
              if (event.key === 'ArrowLeft') next = state.sidebarWidth - 16
              else if (event.key === 'ArrowRight') next = state.sidebarWidth + 16
              else if (event.key === 'Home') next = SIDEBAR_DEFAULT
              if (next === null) return
              event.preventDefault()
              controller.setSidebarWidth(next)
              controller.commitSidebarWidth()
            },
          })
          : null,
        h('section', { className: 'dck-editor', 'aria-label': t('editorLabel') },
          state.tabs.length > 0 ? h(TabBar, { state, controller, t, openMenu: openTabMenu }) : null,
          activeTab !== null ? h(Breadcrumbs, { tab: activeTab, file: activeFile, t, controller, inlineBlameEnabled: state.inlineBlameEnabled }) : null,
          activeTab !== null
            ? h('div', { className: 'dck-editor-body' },
              activeTab.kind === 'history'
                ? h(FileHistoryView, { tab: activeTab, history: state.historyTabs[activeTab.id], controller, t })
                : h(FileContent, { tab: activeTab, file: activeFile, state, controller, t }),
            )
            : h(Welcome, { t }),
          h(TerminalDrawer, { state, controller, t }),
        ),
      ),
      state.toasts.length > 0
        ? h('div', { className: 'dck-toasts', role: 'region', 'aria-live': 'polite' },
          state.toasts.map(item => h('div', {
            key: item.id,
            className: `dck-toast${item.tone === 'error' ? ' dck-toast-error' : (item.tone === 'success' ? ' dck-toast-success' : '')}`,
            role: item.tone === 'error' ? 'alert' : 'status',
          },
          h('span', null, item.text),
          h('button', {
            type: 'button',
            className: 'dck-toast-close',
            'aria-label': t('dialogClose'),
            onClick: () => controller.dismissToast(item.id),
          }, Icons.close(10)),
          )),
        )
        : null,
      explorerMenu !== null && isExplorer
        ? h(PortalMenu, {
          key: 'explorer-more-menu',
          items: explorerMenuItems,
          anchorPoint: { x: explorerMenu.x, y: explorerMenu.y },
          onSelect: id => {
            setExplorerMenu(null)
            if (id === 'refresh') void controller.refresh()
            else if (id === 'collapse') controller.collapseAll()
            else if (id === 'open-terminal' && workspace !== null) void controller.openTerminalInWorkspace(workspace.id, '')
            else if (id === 'toggle-ignored') controller.setShowIgnored(!state.showIgnored)
          },
          onClose: () => setExplorerMenu(null),
        })
        : null,
      tabMenu !== null
        ? h(PortalMenu, {
          key: 'tab-context-menu',
          items: tabMenuItems,
          anchorPoint: { x: tabMenu.x, y: tabMenu.y },
          onSelect: id => {
            const tabId = tabMenu.tabId
            const targetTab = state.tabs.find(tab => tab.id === tabId)
            setTabMenu(null)
            if (id === 'file-history' && targetTab !== undefined) void controller.openFileHistory(targetTab)
            else if (id === 'close') controller.closeTab(tabId)
            else if (id === 'close-others') controller.closeOtherTabs(tabId)
            else if (id === 'close-all') controller.closeAllTabs()
          },
          onClose: () => setTabMenu(null),
        })
        : null,
      state.contextMenu !== null
        ? h(PortalMenu, {
          key: 'tree-context-menu',
          items: buildTreeContextMenuItems(state.contextMenu, t),
          anchorPoint: { x: state.contextMenu.x, y: state.contextMenu.y },
          onSelect: id => handleTreeMenuSelect(state.contextMenu, id),
          onClose: () => controller.closeTreeContextMenu(),
        })
        : null,
      state.editorContextMenu !== null
        ? h(PortalMenu, {
          key: 'editor-context-menu',
          items: editorMenuItems,
          anchorPoint: { x: state.editorContextMenu.x, y: state.editorContextMenu.y },
          onSelect: id => {
            const em = state.editorContextMenu
            controller.closeEditorContextMenu()
            if (id === 'add-selection') {
              void controller.addToChat({ relativePath: em.relativePath, kind: 'file', fromLine: em.fromLine, toLine: em.toLine })
            } else if (id === 'add-file') {
              void controller.addToChat({ relativePath: em.relativePath, kind: 'file' })
            } else if (id === 'file-history') {
              void controller.openFileHistory({ workspaceId: em.workspaceId, path: em.relativePath, name: em.name })
            } else if (typeof id === 'string' && id.startsWith('tx:')) {
              void controller.runEditorTransform(id.slice(3), em.tabId)
            }
          },
          onClose: () => controller.closeEditorContextMenu(),
        })
        : null,
      state.selectionCapsule !== null
        ? h(SelectionCapsule, { capsule: state.selectionCapsule, controller, t })
        : null,
      quickOpenOpen
        ? h(QuickOpenPalette, {
          controller,
          state,
          t,
          onClose: () => {
            controller.releasePathIndex()
            setQuickOpenOpen(false)
          },
          inputRef: quickInputRef,
          returnFocusRef: quickOpenReturnFocusRef,
          loadRuntime: () => controller.loadQuickOpenRuntime(),
        })
        : null,
      replaceConfirmOpen
        ? h(ReplaceConfirmDialog, {
          confirm: search.confirmReplaceAll,
          replacing: search.replacing === true,
          controller,
          returnFocusRef: lastFocusedRef,
          t,
        })
        : null,
      state.pendingDelete !== null
        ? h(DeleteConfirmDialog, { pending: state.pendingDelete, controller, t })
        : null,
      state.blameHover !== null
        ? h(BlameHoverCard, { hover: state.blameHover, controller, t })
        : null,
      state.gitAction !== null
        ? h(GitActionDialog, { action: state.gitAction, controller, t })
        : null,
      state.editorSettings.open === true
        ? h(EditorSettingsDialog, { settings: state.editorSettings, terminal: state.terminal, controller, t })
        : null,
      state.devtools?.open === true
        ? (DevtoolsModalComp === null
          ? h('div', {
            className: 'dck-mask',
            role: 'presentation',
            onMouseDown: event => { if (event.target === event.currentTarget) controller.closeDevtools() },
          },
          h('div', {
            className: 'dck-modal',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('dtTitle'),
            style: { padding: '20px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' },
          },
            state.devtools.error !== null
              ? h('div', { role: 'alert', style: { color: 'var(--dck-danger)', fontSize: '12px' } }, state.devtools.error)
              : h('div', { role: 'status', style: { color: 'var(--dck-dim)', fontSize: '12px' } }, t('dtLoading')),
            h('button', { type: 'button', className: 'dck-btn', onClick: () => controller.closeDevtools() }, t('dialogClose')),
          ))
          : h(DevtoolsModalComp, {
            open: true,
            initialTab: state.devtools.tab,
            initialSubMode: state.devtools.subMode,
            initialInput: state.devtools.initialInput,
            autoRoute: state.devtools.autoRoute,
            onToggleAutoRoute: next => controller.setDevtoolsAutoRoute(next),
            onClose: () => controller.closeDevtools(),
            onCopy: text => { void controller.copyText(text, t('capsuleCopied')) },
            onSendToChat: (text, label) => { void controller.sendDevtoolsOutputToChat(text, label) },
            t,
            localeCode,
          }))
        : null,
      state.pendingClose !== null
        ? h(UnsavedCloseDialog, {
          pending: state.pendingClose,
          tabs: state.tabs,
          files: state.files,
          controller,
          returnFocusRef: lastFocusedRef,
          t,
        })
        : null,
    )
  }

  function CodekitPanel(props) {
    const controller = props.codekit
    const locale = props.codekitLocale
    const state = React.useSyncExternalStore(controller.subscribe, controller.getState)
    const [, setLocaleTick] = React.useState(0)
    const localeCode = localeCodeOf(locale)

    React.useEffect(() => {
      if (locale === undefined || locale === null || typeof locale.subscribe !== 'function') return undefined
      return locale.subscribe(() => setLocaleTick(value => value + 1))
    }, [locale])

    React.useEffect(() => {
      void controller.boot()
    }, [controller])

    // 场景 C：当前对话未绑定可用工作区 → 外层门控直接渲染极简静态空态，不挂载 ActiveCodekitPanel，
    // 确保零 window/document/ResizeObserver/MutationObserver 监听器残留。
    if (!state.bound && state.booted && !state.loading) {
      const t = controller.t
      return h('div', { className: `dck-root dck-unbound${detectDarkMode() ? ' dck-dark' : ''}` },
        h('style', { key: 'style' }, STYLES),
        h(EmptyState, {
          icon: Icons.code(22),
          title: t('noWorkspaceTitle'),
          hint: t('noWorkspaceHint'),
        }),
      )
    }

    return h(ActiveCodekitPanel, { controller, locale, localeCode, state })
  }

  return { CodekitPanel }
}
