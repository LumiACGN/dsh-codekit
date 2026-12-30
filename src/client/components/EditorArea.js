/**
 * 编辑区组件：欢迎页、标签栏、面包屑与保存按钮、CodeMirror 宿主、只读/错误降级提示。
 */

import { NON_RETRYABLE_SAVE_ERRORS, altShortcutLabel, errorText, formatBytes, formatTimestamp, shortcutLabel } from '../utils.js'

export function createEditorComponents(React, { Icons, FileIcon }) {
  const h = React.createElement

  function MessagePane({ tone = 'info', icon, title, detail, action }) {
    return h('div', { className: 'dck-message' },
      h('div', { className: 'dck-message-card' },
        h('span', { className: `dck-message-icon dck-tone-${tone}` }, icon),
        h('h3', { className: 'dck-message-title' }, title),
        detail === undefined || detail === null ? null : h('p', { className: 'dck-message-detail' }, detail),
        action ?? null,
      ),
    )
  }

  function Welcome({ t }) {
    return h('div', { className: 'dck-welcome' },
      h('span', { className: 'dck-welcome-icon' }, Icons.code(28)),
      h('h3', { className: 'dck-welcome-title' }, t('noTabsTitle')),
      h('p', { className: 'dck-welcome-hint' }, t('noTabsHint')),
      h('span', { className: 'dck-welcome-shortcut' },
        h('kbd', { className: 'dck-kbd' }, altShortcutLabel('P')),
        h('span', null, t('welcomeShortcut')),
      ),
    )
  }

  function TabBar({ state, controller, t, openMenu }) {
    const handleTabKey = (event, index, tab) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        controller.activateTab(tab.id)
        return
      }
      let nextIndex = null
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % state.tabs.length
      else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + state.tabs.length) % state.tabs.length
      else if (event.key === 'Home') nextIndex = 0
      else if (event.key === 'End') nextIndex = state.tabs.length - 1
      if (nextIndex === null) return
      event.preventDefault()
      const nextTab = state.tabs[nextIndex]
      controller.activateTab(nextTab.id)
      const siblings = event.currentTarget?.parentElement?.children
      const nextElement = siblings === undefined || siblings === null ? null : siblings[nextIndex]
      if (nextElement !== null && nextElement !== undefined && typeof nextElement.focus === 'function') {
        nextElement.focus()
      }
    }
    return h('div', { className: 'dck-tabs', role: 'tablist', 'aria-label': t('tabsLabel') },
      state.tabs.map((tab, index) => {
        const active = tab.id === state.activeTabId
        const isHistory = tab.kind === 'history'
        const isRevision = tab.kind === 'revision'
        const dirty = !isHistory && !isRevision && state.files[tab.id]?.dirty === true
        const title = isHistory
          ? `${tab.path.split('/').join(' › ')} (History)`
          : isRevision
            ? `${tab.path.split('/').join(' › ')} @ ${tab.commitShort ?? ''}`
            : tab.path.split('/').join(' › ')
        return h('div', {
          key: tab.id,
          className: `dck-tab${active ? ' dck-tab-active' : ''}${dirty ? ' dck-tab-dirty' : ''}`,
          role: 'tab',
          'aria-selected': active,
          tabIndex: active ? 0 : -1,
          title,
          onClick: event => {
            controller.activateTab(tab.id)
            if (typeof event?.currentTarget?.focus === 'function') event.currentTarget.focus()
          },
          onMouseDown: event => {
            if (event.button === 1) {
              event.preventDefault()
              controller.closeTab(tab.id)
            }
          },
          onAuxClick: event => {
            if (event.button === 1) event.preventDefault()
          },
          onContextMenu: event => openMenu(event, tab.id),
          onKeyDown: event => handleTabKey(event, index, tab),
        },
        isHistory ? Icons.history(14) : h(FileIcon, { name: tab.name, size: 15 }),
        h('span', { className: 'dck-tab-name' }, tab.name),
        h('span', { className: 'dck-tab-action' },
          dirty
            ? h('span', {
              className: 'dck-dirty-dot',
              role: 'img',
              title: t('unsaved'),
              'aria-label': t('unsaved'),
            })
            : null,
          h('button', {
            type: 'button',
            className: 'dck-tab-close',
            title: t('closeTab'),
            'aria-label': `${t('closeTab')} ${tab.name}`,
            onMouseDown: event => event.stopPropagation(),
            onKeyDown: event => event.stopPropagation(),
            onClick: event => {
              event.stopPropagation()
              controller.closeTab(tab.id)
            },
          }, Icons.close(11)),
        ),
        )
      }),
    )
  }

  function Breadcrumbs({ tab, file, t, controller, inlineBlameEnabled = true }) {
    const isHistory = tab.kind === 'history'
    const isRevision = tab.kind === 'revision'
    const segments = tab.path.split('/')
    const items = []
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]
      if (index > 0) {
        items.push(h('span', { key: `sep-${index}`, className: 'dck-crumb-sep', 'aria-hidden': true }, Icons.chevron(10)))
      }
      items.push(h('span', {
        key: `seg-${index}`,
        className: `dck-crumb${index === segments.length - 1 ? ' dck-crumb-last' : ''}`,
        title: segment,
      }, segment))
    }
    let meta = ''
    let canSave = false
    let canToggleBlame = false
    if (isRevision) {
      meta = t('historyRevisionBadge', { short: tab.commitShort ?? '' })
      if (file?.status === 'text' && Number.isFinite(file.size)) {
        meta = `${formatBytes(file.size)} · ${meta}`
      }
    } else if (!isHistory && file !== undefined && file !== null) {
      if (file.status === 'text') {
        const parts = [formatBytes(file.size)]
        if (file.saving === true) parts.push(t('saving'))
        else if (file.dirty === true) parts.push(t('unsaved'))
        else if (file.editorError !== null && file.editorError !== undefined) parts.push(t('readOnly'))
        meta = parts.join(' · ')
        canSave = file.editorReady === true
        canToggleBlame = file.editorReady === true
      } else if (file.status === 'binary' || file.status === 'too-large') {
        meta = `${formatBytes(file.size)} · ${t('readOnly')}`
      } else if (file.status === 'loading') {
        meta = t('opening')
      }
    }
    const saveDisabled = canSave !== true || file.saving === true || file.dirty !== true
    return h('nav', { className: 'dck-crumbs', 'aria-label': t('breadcrumbsLabel') },
      h('div', { className: 'dck-crumbs-list' }, items),
      meta === '' ? null : h('span', { className: 'dck-readonly' }, meta),
      canToggleBlame
        ? h('button', {
          type: 'button',
          className: `dck-tool dck-blame-toggle${inlineBlameEnabled ? ' dck-on' : ''}`,
          title: t(inlineBlameEnabled ? 'blameToggleOn' : 'blameToggleOff'),
          'aria-label': t(inlineBlameEnabled ? 'blameToggleOn' : 'blameToggleOff'),
          'aria-pressed': inlineBlameEnabled,
          onClick: () => controller.toggleInlineBlame(),
        }, Icons.blame(14))
        : null,
      canSave
        ? h('button', {
          type: 'button',
          className: `dck-tool dck-save-btn${file.dirty === true ? ' dck-save-dirty' : ''}`,
          title: `${t('saveFile')} (${shortcutLabel('S')})`,
          'aria-label': t('saveFile'),
          'aria-keyshortcuts': 'Control+S Meta+S',
          disabled: saveDisabled,
          onClick: () => { void controller.saveTab(tab.id) },
        }, file.saving === true
          ? h('span', { className: 'dck-spinner', 'aria-hidden': true })
          : Icons.save(14))
        : null,
    )
  }

  function BlameHoverCard({ hover, controller, t }) {
    if (hover === null || hover === undefined) return null
    const viewportW = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1200
    const viewportH = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 800
    const rect = hover.rect ?? { left: 24, top: 80, bottom: 100 }
    const left = Math.min(Math.max(8, rect.left), Math.max(8, viewportW - 376))
    const top = rect.bottom + 180 > viewportH ? Math.max(8, rect.top - 150) : rect.bottom + 6
    const message = hover.detail?.subject || hover.summary || hover.short
    const body = typeof hover.detail?.body === 'string' && hover.detail.body.trim() !== ''
      ? `\n\n${hover.detail.body.trim()}`
      : ''
    return h('div', {
      className: 'dck-blame-card',
      role: 'dialog',
      'aria-label': hover.short,
      style: { left: `${left}px`, top: `${top}px` },
      onMouseEnter: () => controller.keepBlameHoverOpen(),
      onMouseLeave: () => controller.scheduleBlameHoverClose(),
    },
    h('div', { className: 'dck-blame-card-head' },
      h('button', {
        type: 'button',
        className: 'dck-blame-hash',
        title: t('blameCopyHash'),
        onClick: () => { void controller.copyText(hover.hash, t('blameHashCopied')) },
      }, hover.hash, Icons.copy(11)),
      h('span', { className: 'dck-blame-meta' },
        `${hover.author || 'Unknown'} · ${formatTimestamp(hover.authorTime)}`),
    ),
    h('div', { className: 'dck-blame-msg' }, `${message}${body}`),
    h('div', { className: 'dck-blame-actions' },
      h('button', {
        type: 'button',
        className: 'dck-hist-btn',
        onClick: () => {
          controller.dismissBlameHover()
          void controller.openFileHistory(
            { workspaceId: hover.workspaceId, path: hover.path, name: hover.name },
            { selectCommit: hover.hash, diffMode: 'commit' },
          )
        },
      }, t('blameViewDiff')),
      h('button', {
        type: 'button',
        className: 'dck-hist-btn',
        onClick: () => {
          controller.dismissBlameHover()
          void controller.openFileHistory({ workspaceId: hover.workspaceId, path: hover.path, name: hover.name })
        },
      }, t('blameViewHistory')),
    ),
    )
  }

  function CodeEditorPane({ tab, file, controller }) {
    const hostRef = React.useRef(null)
    React.useEffect(() => {
      const host = hostRef.current
      const manager = controller.getEditorManager()
      if (host === null || manager === null || file.editorReady !== true) return undefined
      try {
        manager.mount(tab.id, host)
        controller.notifyEditorMounted(tab.id)
      } catch (error) {
        controller.reportEditorError(tab.id, errorText(error))
        return undefined
      }
      return () => { manager.unmount(tab.id) }
    }, [controller, tab.id, file.editorReady])
    return h('div', {
      className: 'dck-editor-host',
      ref: hostRef,
      onContextMenu: event => {
        event.preventDefault()
        event.stopPropagation()
        controller.openEditorContextMenu?.(tab.id, { x: event.clientX, y: event.clientY })
      },
    })
  }

  function FileContent({ tab, file, state, controller, t }) {
    if (file === undefined || file === null || file.status === 'loading') {
      return h(MessagePane, {
        tone: 'info',
        icon: h('span', { className: 'dck-spinner', style: { width: '18px', height: '18px' }, 'aria-hidden': true }),
        title: t('opening'),
        detail: tab.path,
      })
    }
    if (file.status === 'text') {
      const banners = []
      if (file.large === true) {
        banners.push(h('div', { key: 'large', className: 'dck-editor-banner', role: 'status' },
          h('span', { className: 'dck-editor-banner-text' }, t('largeFileMode')),
        ))
      }
      if (file.languageError !== null && file.languageError !== undefined) {
        banners.push(h('div', { key: 'language', className: 'dck-editor-banner dck-warn', role: 'status' },
          h('span', { className: 'dck-editor-banner-text' }, t('languageFallback', { message: file.languageError })),
        ))
      }
      if (file.saveError !== null && file.saveError !== undefined) {
        const canRetrySave = !NON_RETRYABLE_SAVE_ERRORS.has(file.saveErrorCode)
        banners.push(h('div', { key: 'save-error', className: 'dck-editor-banner dck-error', role: 'alert' },
          h('span', { className: 'dck-editor-banner-text' }, t('saveFailed', { message: file.saveError })),
          canRetrySave
            ? h('button', {
              type: 'button',
              className: 'dck-link',
              onClick: () => { void controller.saveTab(tab.id) },
            }, t('retry'))
            : null,
        ))
      }
      if (file.editorReady === true) {
        return h(React.Fragment, null,
          ...banners,
          h(CodeEditorPane, { key: 'editor', tab, file, controller }),
        )
      }
      if (file.editorError !== null && file.editorError !== undefined) {
        return h(React.Fragment, null,
          h('div', { key: 'editor-error', className: 'dck-editor-banner dck-error', role: 'alert' },
            h('span', { className: 'dck-editor-banner-text' }, t('editorUnavailable', { message: file.editorError })),
            h('button', {
              type: 'button',
              className: 'dck-link',
              onClick: () => { void controller.retryEditor(tab.id) },
            }, t('retryEditor')),
          ),
          h('div', { key: 'fallback', className: 'dck-code-scroll dck-scroll' },
            h('pre', { className: 'dck-code' }, h('code', null, file.text ?? '')),
          ),
        )
      }
      return h(MessagePane, {
        tone: 'info',
        icon: h('span', { className: 'dck-spinner', style: { width: '18px', height: '18px' }, 'aria-hidden': true }),
        title: t('preparingEditor'),
        detail: tab.path,
      })
    }
    if (file.status === 'too-large') {
      const limit = file.limit ?? state.maxFileBytes
      return h(MessagePane, {
        tone: 'warn',
        icon: Icons.alert(22),
        title: t('tooLargeTitle'),
        detail: t('tooLargeDetail', { size: formatBytes(file.size), limit: formatBytes(limit) }),
      })
    }
    if (file.status === 'binary') {
      const detail = file.reason === 'unsupported-encoding'
        ? t('binaryEncoding', { size: formatBytes(file.size) })
        : t('binaryDetail', { size: formatBytes(file.size) })
      return h(MessagePane, {
        tone: 'info',
        icon: Icons.info(22),
        title: t('binaryTitle'),
        detail,
      })
    }
    return h(MessagePane, {
      tone: 'error',
      icon: Icons.alert(22),
      title: t('fileLoadFailed'),
      detail: file.error,
      action: h('button', {
        type: 'button',
        className: 'dck-btn',
        onClick: () => { void controller.openFile({ kind: 'file', workspaceId: tab.workspaceId, path: tab.path, name: tab.name }) },
      }, t('retry')),
    })
  }

  function SelectionCapsule({ capsule, controller, t }) {
    if (capsule === null || capsule === undefined) return null
    const viewportW = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1200
    const viewportH = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 800
    const rect = capsule.rect ?? { left: 80, top: 80, bottom: 100 }
    const left = Math.min(Math.max(8, rect.left + 6), Math.max(8, viewportW - 260))
    const top = rect.bottom + 40 > viewportH ? Math.max(8, rect.top - 34) : rect.bottom + 6
    const sniff = capsule.sniff ?? null
    return h('div', {
      className: 'dck-selection-capsule',
      style: { left: `${left}px`, top: `${top}px` },
      onMouseDown: event => { event.preventDefault(); event.stopPropagation() },
    },
    h('button', {
      type: 'button',
      className: 'dck-capsule-btn',
      onClick: event => {
        event.stopPropagation()
        void controller.addToChat({
          relativePath: capsule.relativePath,
          kind: 'file',
          fromLine: capsule.fromLine,
          toLine: capsule.toLine,
        })
      },
    }, Icons.addToChat(13), h('span', null, t('selectionAddToChat', { shortcut: shortcutLabel('L') }))),
    sniff !== null
      ? h('span', { className: 'dck-capsule-sep', 'aria-hidden': true })
      : null,
    sniff !== null && (sniff.kind === 'timestamp' || sniff.kind === 'datetime')
      ? h('button', {
        type: 'button',
        className: 'dck-capsule-btn dck-capsule-preview',
        title: t('dtClickCopy'),
        onClick: event => {
          event.stopPropagation()
          void controller.copyText(sniff.copyValue, t('capsuleCopied'))
        },
      }, sniff.preview)
      : null,
    sniff !== null && sniff.kind === 'parseable'
      ? h('button', {
        type: 'button',
        className: 'dck-capsule-btn dck-capsule-parse',
        onClick: event => {
          event.stopPropagation()
          void controller.openDevtools({
            tab: sniff.tab,
            subMode: sniff.subMode ?? 'url',
            initialInput: capsule.text ?? '',
          })
        },
      }, Icons.transform(12), h('span', null, t('capsuleParse')))
      : null,
    )
  }

  return { Welcome, TabBar, Breadcrumbs, FileContent, BlameHoverCard, SelectionCapsule }
}
