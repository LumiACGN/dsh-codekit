/**
 * 极简底部集成终端抽屉：
 * - 严格只保留「终端（Terminal）」，不包含问题 / 输出 / 调试控制台 / 端口等多余标签页；
 * - 彻底懒加载 `client.terminal.js`，首次打开时才注入 xterm.css 并挂载实例；
 * - 收起抽屉只隐藏容器并保持会话与 PTY 存活；点击关闭/垃圾桶彻底终止对应进程树。
 */

import {
  TERMINAL_HEIGHT_DEFAULT,
  TERMINAL_HEIGHT_MAX,
  TERMINAL_HEIGHT_MIN,
  detectDarkMode,
} from '../utils.js'

export function createTerminalDrawer(React, { Icons, PortalMenu }) {
  const h = React.createElement

  function TerminalSessionPane({ session, active, drawerOpen, runtime, controller }) {
    const hostRef = React.useRef(null)
    const instanceRef = React.useRef(null)

    React.useEffect(() => {
      const host = hostRef.current
      if (host === null || runtime === null) return undefined
      const instance = runtime.createTerminalInstance(host, {
        dark: detectDarkMode(),
        onData: data => controller.sendTerminalInput(session.sessionId, data),
        onResize: size => { void controller.resizeTerminalSession(session.sessionId, size.cols, size.rows) },
        onCopy: text => { void controller.copyText(text) },
        onPaste: () => {
          void (async () => {
            try {
              const text = await globalThis.navigator?.clipboard?.readText?.()
              if (typeof text === 'string' && text.length > 0) {
                controller.sendTerminalInput(session.sessionId, text)
              }
            } catch {
              // 剪贴板权限拒绝时静默忽略。
            }
          })()
        },
      })
      instanceRef.current = instance
      controller.registerTerminalInstance(session.sessionId, instance)
      return () => {
        controller.unregisterTerminalInstance(session.sessionId)
        instanceRef.current = null
        instance.dispose()
      }
    }, [controller, runtime, session.sessionId])

    React.useEffect(() => {
      if (!active || !drawerOpen || instanceRef.current === null) return
      const timer = setTimeout(() => {
        instanceRef.current?.fit()
        instanceRef.current?.focus()
      }, 20)
      return () => clearTimeout(timer)
    }, [active, drawerOpen])

    return h('div', {
      ref: hostRef,
      className: `dck-term-host${active ? '' : ' dck-term-host-hidden'}`,
    })
  }

  function TerminalDrawer({ state, controller, t }) {
    const terminal = state.terminal
    const [newMenu, setNewMenu] = React.useState(null)
    const cleanupResizeRef = React.useRef(null)

    React.useEffect(() => () => {
      if (typeof cleanupResizeRef.current === 'function') cleanupResizeRef.current()
    }, [])

    const runtime = controller.getTerminalRuntime()
    const sessions = terminal.sessions ?? []
    const hasSessions = sessions.length > 0

    // 从未打开过终端且无活跃会话时不渲染任何 DOM，彻底保持零开销。
    if (!terminal.open && !hasSessions && runtime === null) return null

    const beginResize = event => {
      if (event.button !== undefined && event.button !== 0) return
      event.preventDefault()
      if (typeof window === 'undefined') return
      if (typeof cleanupResizeRef.current === 'function') cleanupResizeRef.current()
      const startY = event.clientY
      const startHeight = controller.getState().terminal.height
      const move = moveEvent => {
        controller.setTerminalHeight(startHeight + (startY - moveEvent.clientY))
      }
      const finish = () => {
        controller.commitTerminalHeight()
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

    const openNewMenu = event => {
      event.stopPropagation()
      const rect = event.currentTarget?.getBoundingClientRect?.()
      setNewMenu({
        x: rect ? rect.left : event.clientX,
        y: rect ? rect.top - 4 : event.clientY,
      })
    }

    const menuItems = []
    for (const workspace of state.workspaces ?? []) {
      menuItems.push({
        id: `ws:${workspace.id}`,
        label: workspace.title,
        icon: Icons.explorer(13),
      })
    }
    if ((terminal.shells ?? []).length > 1) {
      menuItems.push({ type: 'separator', id: 'sep-shells' })
      for (const shell of terminal.shells) {
        menuItems.push({
          id: `shell:${shell.id}`,
          label: `${shell.label}${terminal.selectedShell === shell.id ? ' ✓' : ''}`,
          icon: Icons.terminal(13),
        })
      }
    }

    const activeSession = sessions.find(item => item.sessionId === terminal.activeSessionId) ?? null
    const showPipeNotice = activeSession !== null && activeSession.pty === false

    return h(React.Fragment, null,
      runtime !== null && typeof runtime.XTERM_CSS === 'string'
        ? h('style', { key: 'xterm-css' }, runtime.XTERM_CSS)
        : null,
      terminal.open
        ? h('div', {
          className: 'dck-term-resizer',
          role: 'separator',
          tabIndex: 0,
          'aria-orientation': 'horizontal',
          'aria-label': t('terminalResize'),
          'aria-valuemin': TERMINAL_HEIGHT_MIN,
          'aria-valuemax': TERMINAL_HEIGHT_MAX,
          'aria-valuenow': terminal.height,
          onPointerDown: beginResize,
          onDoubleClick: () => {
            controller.setTerminalHeight(TERMINAL_HEIGHT_DEFAULT)
            controller.commitTerminalHeight()
          },
          onKeyDown: event => {
            let next = null
            if (event.key === 'ArrowUp') next = terminal.height + 16
            else if (event.key === 'ArrowDown') next = terminal.height - 16
            else if (event.key === 'Home') next = TERMINAL_HEIGHT_DEFAULT
            if (next === null) return
            event.preventDefault()
            controller.setTerminalHeight(next)
            controller.commitTerminalHeight()
          },
        })
        : null,
      h('section', {
        className: `dck-term-drawer${terminal.open ? '' : ' dck-term-drawer-hidden'}`,
        style: { height: `${terminal.height}px` },
        'aria-label': t('terminalTitle'),
      },
      h('div', { className: 'dck-term-head' },
        h('span', { className: 'dck-term-label' }, t('terminalTitle')),
        h('div', { className: 'dck-term-tabs', role: 'tablist', 'aria-label': t('terminalTitle') },
          sessions.map(session => {
            const active = session.sessionId === terminal.activeSessionId
            const label = session.cwdRelativePath
              ? `${session.workspaceTitle}/${session.cwdRelativePath}`
              : `${session.workspaceTitle} · ${session.shellLabel}`
            return h('div', {
              key: session.sessionId,
              className: `dck-term-tab${active ? ' dck-term-tab-active' : ''}`,
              role: 'tab',
              'aria-selected': active,
              title: label,
              onClick: () => controller.selectTerminalSession(session.sessionId),
            },
            Icons.terminal(12),
            h('span', null, label),
            h('button', {
              type: 'button',
              className: 'dck-term-tab-close',
              title: t('terminalKill'),
              'aria-label': `${t('terminalKill')} ${label}`,
              onClick: event => {
                event.stopPropagation()
                void controller.closeTerminalSession(session.sessionId)
              },
            }, Icons.close(10)),
            )
          }),
        ),
        h('div', { className: 'dck-term-actions' },
          h('button', {
            type: 'button',
            className: 'dck-tool',
            title: t('terminalNew'),
            'aria-label': t('terminalNew'),
            onClick: () => { void controller.createTerminalSession() },
          }, Icons.plus(13)),
          h('button', {
            type: 'button',
            className: 'dck-tool',
            title: t('terminalNewMenu'),
            'aria-label': t('terminalNewMenu'),
            'aria-haspopup': 'menu',
            onClick: openNewMenu,
          }, Icons.chevronDown(12)),
          h('button', {
            type: 'button',
            className: 'dck-tool',
            title: t('terminalClear'),
            'aria-label': t('terminalClear'),
            disabled: activeSession === null,
            onClick: () => { if (activeSession !== null) controller.clearTerminalSession(activeSession.sessionId) },
          }, Icons.clear(13)),
          h('button', {
            type: 'button',
            className: 'dck-tool',
            title: t('terminalKill'),
            'aria-label': t('terminalKill'),
            disabled: activeSession === null,
            onClick: () => { if (activeSession !== null) void controller.closeTerminalSession(activeSession.sessionId) },
          }, Icons.delete(13)),
          h('button', {
            type: 'button',
            className: 'dck-tool',
            title: t('terminalHide'),
            'aria-label': t('terminalHide'),
            onClick: () => controller.hideTerminal(),
          }, Icons.close(12)),
        ),
      ),
      showPipeNotice
        ? h('div', { className: 'dck-term-notice', role: 'status' }, t('terminalPipeNotice'))
        : null,
      h('div', { className: 'dck-term-body' },
        terminal.loadingRuntime === true
          ? h('div', { className: 'dck-term-empty' },
            h('span', { className: 'dck-spinner', 'aria-hidden': true }),
            h('span', null, t('terminalLoading')),
          )
          : terminal.runtimeError !== null && terminal.runtimeError !== undefined
            ? h('div', { className: 'dck-term-empty', role: 'alert' },
              h('span', { className: 'dck-danger-text' }, t('terminalRuntimeError', { message: terminal.runtimeError })),
              h('button', { type: 'button', className: 'dck-btn', onClick: () => { void controller.createTerminalSession() } }, t('retry')),
            )
            : !hasSessions
              ? h('div', { className: 'dck-term-empty' }, t('terminalEmpty'))
              : null,
        runtime !== null
          ? sessions.map(session => h(TerminalSessionPane, {
            key: session.sessionId,
            session,
            active: session.sessionId === terminal.activeSessionId,
            drawerOpen: terminal.open,
            runtime,
            controller,
          }))
          : null,
      ),
      ),
      newMenu !== null
        ? h(PortalMenu, {
          items: menuItems,
          anchorPoint: { x: newMenu.x, y: newMenu.y },
          onSelect: id => {
            setNewMenu(null)
            if (id.startsWith('ws:')) {
              void controller.createTerminalSession({ workspaceId: id.slice(3), relativePath: '' })
            } else if (id.startsWith('shell:')) {
              const shellId = id.slice(6)
              controller.setTerminalShell(shellId)
              void controller.createTerminalSession({ shell: shellId })
            }
          },
          onClose: () => setNewMenu(null),
        })
        : null,
    )
  }

  return { TerminalDrawer }
}
