/**
 * UI 原语封装：统一对齐 @lumiacgn/dsh-source-control，
 * 优先复用 DSH 原生 `FileTypeIcon` / `Menu` / `Modal` / `Icon*`，
 * 不可用或渲染异常时退回极简中性兜底实现。
 */

import { detectDarkMode } from './utils.js'

const TREE_MENU_ICON_NAMES = {
  newFile: 'IconPlusOutlineRegular',
  newFolder: 'IconFolderOpenOutlineRegular',
  search: 'IconSearchOutlineRegular',
  copy: 'IconCopyOutlineRegular',
  reveal: 'IconFolderOpenOutlineRegular',
  refresh: 'IconRefreshOutlineRegular',
  collapse: 'IconChevronsUpDownOutlineRegular',
  rename: 'IconEditOutlineRegular',
  delete: 'IconTrashOutlineRegular',
  open: 'IconCodeOutlineRegular',
  external: 'IconLinkOutlineRegular',
  settings: 'IconSettingsOutlineRegular',
}

export function createPrimitives(React, rawPrimitives = null) {
  const h = React.createElement
  const PRIMITIVES = rawPrimitives !== null && typeof rawPrimitives === 'object' ? rawPrimitives : null

  const SafeBoundary = typeof React.Component === 'function'
    ? class SafeBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }

      static getDerivedStateFromError() {
        return { failed: true }
      }

      render() {
        return this.state.failed ? (this.props.fallback ?? null) : this.props.children
      }
    }
    : function SafeBoundaryPassthrough(props) {
      return props.children ?? null
    }

  function svgIcon(size, children, viewBox = '0 0 16 16') {
    return h('svg', {
      width: size,
      height: size,
      viewBox,
      'aria-hidden': true,
      focusable: 'false',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }, ...children)
  }

  const Icons = {
    svgIcon,
    logo(size = 18) {
      return h('svg', { width: size, height: size, viewBox: '0 0 20 20', 'aria-hidden': true, focusable: 'false' },
        h('rect', { key: 'b', x: 1, y: 1, width: 18, height: 18, rx: 5, fill: 'var(--dck-accent)' }),
        h('path', { key: 'l', d: 'M8.1 6.4 4.9 10l3.2 3.6', fill: 'none', stroke: 'var(--dck-on-primary)', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('path', { key: 'r', d: 'm11.9 6.4 3.2 3.6-3.2 3.6', fill: 'none', stroke: 'var(--dck-on-primary)', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('path', { key: 's', d: 'm11.2 5.4-2.4 9.2', fill: 'none', stroke: 'var(--dck-on-primary)', strokeWidth: 1.35, strokeLinecap: 'round' }),
      )
    },
    explorer(size = 16) {
      return svgIcon(size, [
        h('path', { key: 'f', d: 'M1.7 4.2c0-.78.63-1.4 1.4-1.4h2.78l1.35 1.5h5.67c.77 0 1.4.62 1.4 1.4v5.9c0 .78-.63 1.4-1.4 1.4H3.1c-.77 0-1.4-.62-1.4-1.4z' }),
      ])
    },
    search(size = 16) {
      return svgIcon(size, [
        h('circle', { key: 'c', cx: 7, cy: 7, r: 4.5 }),
        h('path', { key: 'h', d: 'm10.4 10.4 3.1 3.1' }),
      ])
    },
    refresh(size = 14) {
      return svgIcon(size, [
        h('path', { key: 'a', d: 'M13.2 5.8A5.5 5.5 0 1 0 13.3 10' }),
        h('path', { key: 'b', d: 'M13.5 2.7v3.5h-3.5' }),
      ])
    },
    save(size = 14) {
      return svgIcon(size, [
        h('path', { key: 'a', d: 'M2.4 2.8c0-.5.4-.9.9-.9h8.3l2 2v9.3c0 .5-.4.9-.9.9H3.3c-.5 0-.9-.4-.9-.9z' }),
        h('path', { key: 'b', d: 'M4.8 2.2v3.5h5.1V2.4' }),
        h('path', { key: 'c', d: 'M4.6 13.8V9.4h6.8v4.4' }),
      ])
    },
    settings(size = 14) {
      return svgIcon(size, [
        h('circle', { key: 'a', cx: 8, cy: 8, r: 2.1 }),
        h('path', { key: 'b', d: 'M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.15 1.15M11.25 11.25l1.15 1.15M12.4 3.6l-1.15 1.15M4.75 11.25 3.6 12.4' }),
      ])
    },
    newFile(size = 14) {
      return svgIcon(size, [
        h('path', { key: 'f', d: 'M3.2 1.8h5.4l3.2 3.2v9.2H3.2z' }),
        h('path', { key: 'c', d: 'M8.6 1.8V5h3.2' }),
        h('path', { key: 'p', d: 'M6.9 7.3v4M4.9 9.3h4' }),
      ])
    },
    newFolder(size = 14) {
      return svgIcon(size, [
        h('path', { key: 'f', d: 'M1.6 4.3c0-.7.55-1.25 1.25-1.25h2.7l1.35 1.45h5.85c.7 0 1.25.55 1.25 1.25v6.05c0 .7-.55 1.25-1.25 1.25H2.85c-.7 0-1.25-.55-1.25-1.25z' }),
        h('path', { key: 'p', d: 'M6.7 6.7v4M4.7 8.7h4' }),
      ])
    },
    openExternal(size = 14) {
      return svgIcon(size, [
        h('path', { key: 'a', d: 'M6.2 2.2H2.5v11.3h11.3V9.8' }),
        h('path', { key: 'b', d: 'M8.2 2.2h5.6v5.6M13.8 2.2 7.2 8.8' }),
      ])
    },
    rename(size = 14) {
      return svgIcon(size, [
        h('path', { key: 'a', d: 'M2 14.2 2.8 10 10.9 1.9l3.2 3.2-8.1 8.1z' }),
        h('path', { key: 'b', d: 'm9.3 3.5 3.2 3.2' }),
      ])
    },
    delete(size = 14) {
      return svgIcon(size, [
        h('path', { key: 'a', d: 'M2.6 4.3h10.8M6 4.3V2.8h4v1.5M4 4.3l.7 9.1h6.6l.7-9.1M6.7 6.8v4M9.3 6.8v4' }),
      ])
    },
    copy(size = 14) {
      return svgIcon(size, [
        h('rect', { key: 'a', x: 5.2, y: 5.2, width: 8.2, height: 8.6, rx: 1.2 }),
        h('path', { key: 'b', d: 'M10.8 5.2V3.4c0-.66-.54-1.2-1.2-1.2H3.4c-.66 0-1.2.54-1.2 1.2v6.2c0 .66.54 1.2 1.2 1.2h1.8' }),
      ])
    },
    replaceAll(size = 14) {
      return svgIcon(size, [
        h('path', { key: 'a', d: 'M2.2 4.4h8.2M8.4 2.2l2.2 2.2-2.2 2.2' }),
        h('path', { key: 'b', d: 'M13.8 11.6H5.6M7.6 9.4l-2.2 2.2 2.2 2.2' }),
      ])
    },
    collapse(size = 14) {
      return svgIcon(size, [
        h('path', { key: 'a', d: 'M4 2.6 8 6.2l4-3.6' }),
        h('path', { key: 'b', d: 'M4 13.4 8 9.8l4 3.6' }),
      ])
    },
    eye(open, size = 14) {
      if (open) {
        return svgIcon(size, [
          h('path', { key: 'a', d: 'M1.4 8s2.3-4.1 6.6-4.1S14.6 8 14.6 8s-2.3 4.1-6.6 4.1S1.4 8 1.4 8z' }),
          h('circle', { key: 'b', cx: 8, cy: 8, r: 1.9 }),
        ])
      }
      return svgIcon(size, [
        h('path', { key: 'a', d: 'M6.1 4.2c.6-.2 1.25-.3 1.9-.3 4.3 0 6.6 4.1 6.6 4.1a11.4 11.4 0 0 1-1.75 2.2M9.8 11.7c-.57.25-1.17.4-1.8.4C3.7 12.1 1.4 8 1.4 8a11.6 11.6 0 0 1 2.25-2.65' }),
        h('path', { key: 'b', d: 'm2.2 2.2 11.6 11.6' }),
      ])
    },
    chevron(size = 12) {
      return svgIcon(size, [h('path', { key: 'a', d: 'M6 3.5 10.5 8 6 12.5' })])
    },
    close(size = 11) {
      return svgIcon(size, [
        h('path', { key: 'a', d: 'm3.4 3.4 9.2 9.2' }),
        h('path', { key: 'b', d: 'm12.6 3.4-9.2 9.2' }),
      ])
    },
    code(size = 28) {
      return svgIcon(size, [
        h('path', { key: 'l', d: 'M5.5 5.2 1.6 8l3.9 2.8' }),
        h('path', { key: 'r', d: 'm10.5 5.2 3.9 2.8-3.9 2.8' }),
        h('path', { key: 's', d: 'm9.3 3.9-2.6 8.2' }),
      ])
    },
    info(size = 20) {
      return svgIcon(size, [
        h('circle', { key: 'c', cx: 8, cy: 8, r: 6 }),
        h('path', { key: 'i', d: 'M8 7.2v4' }),
        h('path', { key: 'd', d: 'M8 4.6v.2' }),
      ])
    },
    alert(size = 20) {
      return svgIcon(size, [
        h('path', { key: 't', d: 'M8 1.9 14.3 13H1.7z' }),
        h('path', { key: 'i', d: 'M8 6v3.5' }),
        h('path', { key: 'd', d: 'M8 11.2v.2' }),
      ])
    },
    folder(open, size = 15) {
      return svgIcon(size, [
        h('path', {
          key: 'f',
          d: 'M1.7 4.2c0-.78.63-1.4 1.4-1.4h2.78l1.35 1.5h5.67c.77 0 1.4.62 1.4 1.4v5.9c0 .78-.63 1.4-1.4 1.4H3.1c-.77 0-1.4-.62-1.4-1.4z',
          fill: open ? 'currentColor' : 'none',
          fillOpacity: open ? 0.14 : undefined,
        }),
      ])
    },
    history(size = 14) {
      return svgIcon(size, [
        h('path', { key: 'a', d: 'M2.6 8a5.4 5.4 0 1 0 1.6-3.85L2.4 5.9' }),
        h('path', { key: 'b', d: 'M2.4 2.8v3.1h3.1' }),
        h('path', { key: 'c', d: 'M8 5.2v3l2.2 1.3' }),
      ])
    },
    terminal(size = 14) {
      return svgIcon(size, [
        h('rect', { key: 'r', x: 1.6, y: 2.6, width: 12.8, height: 10.8, rx: 2 }),
        h('path', { key: 'p', d: 'm4.4 6.2 2.4 2-2.4 2' }),
        h('path', { key: 'u', d: 'M8.2 10.4h3.2' }),
      ])
    },
    transform(size = 14) {
      return svgIcon(size, [
        h('path', { key: 'a', d: 'M3 5.5h9.5L10 3' }),
        h('path', { key: 'b', d: 'M13 10.5H3.5L6 13' }),
      ])
    },
    blame(size = 14) {
      return svgIcon(size, [
        h('circle', { key: 'a', cx: 4.5, cy: 4, r: 1.7 }),
        h('circle', { key: 'b', cx: 11.5, cy: 6, r: 1.7 }),
        h('circle', { key: 'c', cx: 4.5, cy: 12, r: 1.7 }),
        h('path', { key: 'd', d: 'M4.5 5.7v4.6M11.5 7.7c0 2.1-1.4 3.1-5.3 3.8' }),
      ])
    },
    plus(size = 13) {
      return svgIcon(size, [
        h('path', { key: 'a', d: 'M8 3.2v9.6M3.2 8h9.6' }),
      ])
    },
    chevronDown(size = 12) {
      return svgIcon(size, [
        h('path', { key: 'a', d: 'M3.8 6.2 8 10.4l4.2-4.2' }),
      ])
    },
    clear(size = 13) {
      return svgIcon(size, [
        h('circle', { key: 'a', cx: 8, cy: 8, r: 5.8 }),
        h('path', { key: 'b', d: 'm4.2 11.8 7.6-7.6' }),
      ])
    },
    addToChat(size = 14) {
      return svgIcon(size, [
        h('path', { key: 'a', d: 'M2.6 3.6h10.8v7.6H6.2l-3.6 2.6z' }),
        h('path', { key: 'b', d: 'M8 5.4v4M6 7.4h4' }),
      ])
    },
    sidebarToggle(size = 15) {
      return svgIcon(size, [
        h('rect', { key: 'a', x: 1.8, y: 2.6, width: 12.4, height: 10.8, rx: 2 }),
        h('path', { key: 'b', d: 'M5.8 2.6v10.8' }),
      ])
    },
    more(size = 14) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        'aria-hidden': true,
        focusable: 'false',
        fill: 'currentColor',
      },
      h('circle', { key: 'a', cx: 3.5, cy: 8, r: 1.25 }),
      h('circle', { key: 'b', cx: 8, cy: 8, r: 1.25 }),
      h('circle', { key: 'c', cx: 12.5, cy: 8, r: 1.25 }),
      )
    },
  }

  function menuIcon(key, fallback) {
    const name = TREE_MENU_ICON_NAMES[key]
    const Icon = PRIMITIVES === null ? undefined : PRIMITIVES[name]
    return typeof Icon === 'function' ? h(Icon, { key, size: 15 }) : fallback
  }

  function fallbackFileSvg(edge) {
    return svgIcon(edge, [
      h('path', { key: 'a', d: 'M4 1.6h5l3.4 3.4v9.4H4z' }),
      h('path', { key: 'b', d: 'M9 1.6V5h3.4' }),
    ])
  }

  /** 文件类型图标：优先复用 DSH 原生 FileTypeIcon，异常或缺失时回退中性线框文件 SVG。 */
  function FileIcon({ name, size = 16 }) {
    const fallback = fallbackFileSvg(size)
    const frame = content => h('span', {
      className: 'dck-ficon',
      style: { width: `${size}px`, height: `${size}px` },
      'aria-hidden': true,
    }, content)
    if (PRIMITIVES !== null && typeof PRIMITIVES.FileTypeIcon === 'function') {
      return frame(h(SafeBoundary, { fallback }, h(PRIMITIVES.FileTypeIcon, { path: String(name ?? ''), size })))
    }
    return frame(fallback)
  }

  function FallbackContextMenu({ items, anchorPoint, onSelect, onClose }) {
    const menuRef = React.useRef(null)
    const previousFocusRef = React.useRef(null)
    const viewportW = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280
    const viewportH = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 800
    const estimatedHeight = items.reduce((sum, entry) => sum + (entry.type === 'separator' ? 11 : 32), 0) + 12
    const place = (width, height) => {
      const anchorX = Number.isFinite(anchorPoint?.x) ? anchorPoint.x : 8
      const anchorY = Number.isFinite(anchorPoint?.y) ? anchorPoint.y : 8
      const margin = 8
      let left = anchorX
      let top = anchorY
      if (left + width > viewportW - margin) left = Math.max(margin, anchorX - width)
      if (top + height > viewportH - margin) top = Math.max(margin, anchorY - height)
      left = Math.max(margin, Math.min(left, Math.max(margin, viewportW - width - margin)))
      top = Math.max(margin, Math.min(top, Math.max(margin, viewportH - height - margin)))
      return { left, top }
    }
    const [position, setPosition] = React.useState(() => place(220, estimatedHeight))
    const [openSubState, setOpenSubState] = React.useState(null) // { id, left, top }
    const openSubId = openSubState?.id ?? null
    const openSubRef = React.useRef(null)
    openSubRef.current = openSubId
    const placeSubmenu = (anchorEl, submenuItems) => {
      const subW = 188
      const subH = submenuItems.reduce((sum, entry) => sum + (entry.type === 'separator' ? 9 : 30), 0) + 12
      const rect = anchorEl?.getBoundingClientRect?.()
      if (!rect) return { left: Math.max(8, position.left + 216), top: Math.max(8, position.top) }
      const margin = 8
      const left = rect.right + subW + margin <= viewportW
        ? rect.right + 2
        : Math.max(margin, rect.left - subW - 2)
      const top = Math.max(margin, Math.min(rect.top - 4, Math.max(margin, viewportH - subH - margin)))
      return { left, top }
    }
    const openSubFor = (id, submenuItems, anchorEl) => {
      const coords = placeSubmenu(anchorEl, submenuItems)
      setOpenSubState({ id, ...coords })
    }
    React.useEffect(() => {
      const menu = menuRef.current
      const rect = menu?.getBoundingClientRect?.()
      setPosition(place(rect && rect.width > 0 ? rect.width : 220, rect && rect.height > 0 ? rect.height : estimatedHeight))
    }, [anchorPoint?.x, anchorPoint?.y, items.length])
    React.useEffect(() => {
      previousFocusRef.current = typeof document !== 'undefined' ? (document.activeElement ?? null) : null
      const menu = menuRef.current
      const first = menu?.querySelector?.('button:not(:disabled)')
      if (first !== null && first !== undefined && typeof first.focus === 'function') first.focus({ preventScroll: true })
      const onPointerDown = event => {
        if (menu !== null && menu !== undefined && menu.contains?.(event.target)) return
        onClose?.()
      }
      const onKeyDown = event => {
        if (event.defaultPrevented === true || event.isComposing === true || event.keyCode === 229) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation?.()
          event.stopImmediatePropagation?.()
          if (openSubRef.current !== null) {
            setOpenSubState(null)
            return
          }
          onClose?.()
          return
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End' && event.key !== 'Tab') return
        const buttons = [...(menu?.querySelectorAll?.('button:not(:disabled)') ?? [])]
        if (buttons.length === 0) return
        event.preventDefault()
        const active = typeof document !== 'undefined' ? document.activeElement : null
        const index = buttons.indexOf(active)
        let next = 0
        if (event.key === 'Home') next = 0
        else if (event.key === 'End') next = buttons.length - 1
        else if (event.key === 'Tab') next = event.shiftKey ? buttons.length - 1 : 0
        else if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % buttons.length
        else next = index < 0 ? buttons.length - 1 : (index - 1 + buttons.length) % buttons.length
        if (typeof buttons[next].focus === 'function') buttons[next].focus()
      }
      const escTarget = typeof window !== 'undefined' && typeof window.addEventListener === 'function' ? window : document
      document.addEventListener('pointerdown', onPointerDown, true)
      escTarget.addEventListener('keydown', onKeyDown, true)
      return () => {
        document.removeEventListener('pointerdown', onPointerDown, true)
        escTarget.removeEventListener('keydown', onKeyDown, true)
        const previous = previousFocusRef.current
        if (previous !== null && previous !== undefined && previous.isConnected !== false && typeof previous.focus === 'function') {
          previous.focus({ preventScroll: true })
        }
      }
    }, [])
    return h('div', {
      ref: menuRef,
      className: 'dck-menu-surface',
      role: 'menu',
      style: { left: `${position.left}px`, top: `${position.top}px` },
      onContextMenu: event => event.preventDefault(),
      onPointerDown: event => event.stopPropagation(),
    },
    items.map(entry => {
      if (entry.type === 'separator') return h('div', { key: entry.id, className: 'dck-menu-sep', role: 'separator' })
      const hasSub = Array.isArray(entry.submenu) && entry.submenu.length > 0
      if (hasSub) {
        const subOpen = openSubId === entry.id
        return h('div', {
          key: entry.id,
          className: 'dck-menu-sub-wrap',
          onMouseEnter: event => openSubFor(entry.id, entry.submenu, event.currentTarget),
          onMouseLeave: () => setOpenSubState(cur => (cur?.id === entry.id ? null : cur)),
        },
        h('button', {
          type: 'button',
          role: 'menuitem',
          'aria-haspopup': 'menu',
          'aria-expanded': subOpen,
          className: 'dck-menu-item',
          disabled: entry.disabled === true,
          onClick: event => {
            event.stopPropagation()
            if (subOpen) setOpenSubState(null)
            else openSubFor(entry.id, entry.submenu, event.currentTarget?.parentElement ?? event.currentTarget)
          },
          onKeyDown: event => {
            if (event.key === 'ArrowRight') {
              event.preventDefault()
              openSubFor(entry.id, entry.submenu, event.currentTarget?.parentElement ?? event.currentTarget)
            } else if (event.key === 'ArrowLeft') {
              event.preventDefault()
              setOpenSubState(null)
            }
          },
        },
        entry.icon !== null && entry.icon !== undefined ? h('span', { className: 'dck-menu-icon' }, entry.icon) : null,
        h('span', { className: 'dck-menu-label' }, entry.label),
        h('span', { className: 'dck-menu-shortcut', 'aria-hidden': true }, '›'),
        ),
        subOpen
          ? h('div', {
            className: 'dck-menu-surface dck-menu-sub',
            role: 'menu',
            style: { left: `${openSubState.left}px`, top: `${openSubState.top}px` },
            onPointerDown: event => event.stopPropagation(),
          },
          entry.submenu.map(sub => {
            if (sub.type === 'separator') return h('div', { key: sub.id, className: 'dck-menu-sep', role: 'separator' })
            return h('button', {
              key: sub.id,
              type: 'button',
              role: 'menuitem',
              className: 'dck-menu-item',
              disabled: sub.disabled === true,
              onClick: event => {
                event.stopPropagation()
                if (sub.disabled === true) return
                onSelect?.(sub.id)
              },
            },
            h('span', { className: 'dck-menu-label' }, sub.label),
            )
          }))
          : null,
        )
      }
      return h('button', {
        key: entry.id,
        type: 'button',
        role: 'menuitem',
        className: `dck-menu-item${entry.danger === true ? ' dck-menu-danger' : ''}`,
        disabled: entry.disabled === true,
        onClick: event => {
          event.stopPropagation()
          if (entry.disabled === true) return
          onSelect?.(entry.id)
        },
      },
      entry.icon !== null && entry.icon !== undefined ? h('span', { className: 'dck-menu-icon' }, entry.icon) : null,
      h('span', { className: 'dck-menu-label' }, entry.label),
      entry.shortcut !== undefined && Array.isArray(entry.shortcut.keys)
        ? h('span', { className: 'dck-menu-shortcut', 'aria-label': entry.shortcut.aria }, entry.shortcut.keys.join('+'))
        : null,
      )
    }))
  }

  /** 统一浮层菜单：文件树右键与标签栏右键共用，优先走 DSH 原生 Menu。 */
  function PortalMenu({ items, anchorPoint, onSelect, onClose }) {
    const point = anchorPoint ?? { x: 16, y: 48 }
    const fallback = h(FallbackContextMenu, { items, anchorPoint: point, onSelect, onClose })
    if (PRIMITIVES !== null && typeof PRIMITIVES.Menu === 'function') {
      return h(SafeBoundary, { fallback },
        h(PRIMITIVES.Menu, {
          open: true,
          anchor: null,
          items,
          onSelect,
          onClose,
          portal: true,
          contextual: true,
          autoFocus: true,
          anchorPoint: point,
        }))
    }
    return fallback
  }

  function FallbackDialog({ title, description, children, footer, onClose, returnFocusRef, busy = false, closeLabel = 'Close' }) {
    const dialogRef = React.useRef(null)
    const previousFocusRef = React.useRef(null)
    React.useEffect(() => {
      const captured = returnFocusRef?.current
      const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null
      previousFocusRef.current = captured !== null && captured !== undefined && captured.isConnected !== false ? captured : active
      const dialog = dialogRef.current
      const auto = dialog?.querySelector?.('[data-modal-autofocus]')
      const first = auto ?? dialog?.querySelector?.('button:not([disabled]), input:not([disabled])')
      if (first !== null && first !== undefined && typeof first.focus === 'function') first.focus({ preventScroll: true })
      return () => {
        const previous = previousFocusRef.current
        if (previous !== null && previous !== undefined && previous.isConnected !== false && previous.disabled !== true && typeof previous.focus === 'function') {
          previous.focus({ preventScroll: true })
        }
      }
    }, [])
    React.useEffect(() => {
      if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
      const onKeyDown = event => {
        if (event.defaultPrevented === true || event.isComposing === true || event.keyCode === 229) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation?.()
          event.stopImmediatePropagation?.()
          if (!busy) onClose?.()
          return
        }
        if (event.key !== 'Tab') return
        const dialog = dialogRef.current
        const focusables = [...(dialog?.querySelectorAll?.('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])') ?? [])]
          .filter(element => typeof element.getClientRects !== 'function' || element.getClientRects().length > 0)
        if (focusables.length === 0) {
          event.preventDefault()
          if (typeof dialog?.focus === 'function') dialog.focus({ preventScroll: true })
          return
        }
        const active = document.activeElement ?? null
        const index = focusables.indexOf(active)
        if (event.shiftKey === true) {
          if (index <= 0) {
            event.preventDefault()
            focusables[focusables.length - 1].focus({ preventScroll: true })
          }
        } else if (index < 0 || index === focusables.length - 1) {
          event.preventDefault()
          focusables[0].focus({ preventScroll: true })
        }
      }
      const escTarget = typeof window !== 'undefined' && typeof window.addEventListener === 'function' ? window : document
      escTarget.addEventListener('keydown', onKeyDown, true)
      return () => escTarget.removeEventListener('keydown', onKeyDown, true)
    }, [busy, onClose])
    return h('div', {
      className: 'dck-mask',
      role: 'presentation',
      onMouseDown: event => {
        if (event.target === event.currentTarget && !busy) onClose?.()
      },
    },
    h('div', {
      ref: dialogRef,
      className: 'dck-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': title,
      tabIndex: -1,
      onMouseDown: event => event.stopPropagation(),
    },
      h('div', { className: 'dck-modal-head' },
        h('h3', { className: 'dck-modal-title' }, title),
        h('button', {
          type: 'button',
          className: 'dck-tool',
          title: closeLabel,
          'aria-label': closeLabel,
          disabled: busy,
          onClick: () => { if (!busy) onClose?.() },
        }, Icons.close(13)),
      ),
      description !== null && description !== undefined && description !== ''
        ? h('p', { className: 'dck-modal-text' }, description)
        : null,
      children,
      footer,
    ))
  }

  /** 统一弹层框架：4 个确认/设置弹窗全部经此渲染，对齐 dsh-source-control 观感。 */
  function DialogFrame({ title, description, children, footer, closeLabel, onClose, tone, returnFocusRef, busy = false }) {
    const fallback = h(FallbackDialog, {
      title,
      description,
      footer,
      onClose,
      returnFocusRef,
      busy,
      closeLabel,
    }, children)
    if (PRIMITIVES !== null && typeof PRIMITIVES.Modal === 'function') {
      const scopeClass = `dck-dialog-scope${detectDarkMode() ? ' dck-dark' : ''}`
      return h(SafeBoundary, { fallback },
        h(PRIMITIVES.Modal, {
          open: true,
          onClose: () => { if (!busy) onClose?.() },
          title,
          closeLabel,
          description,
          tone,
          footer: h('div', { className: scopeClass }, footer),
        }, h('div', { className: scopeClass }, children)))
    }
    return fallback
  }

  function buildTreeContextMenuItems(menu, t) {
    const items = []
    const separator = id => items.push({ type: 'separator', id })
    const item = (id, label, icon, extra = {}) => items.push({ id, label, icon, ...extra })
    const open = () => item('open', t('fileMenuOpen'), menuIcon('open', Icons.code(14)))
    const addToChat = () => item('add-to-chat', t('fileMenuAddToChat'), Icons.addToChat(14))
    const newFile = () => item('new-file', t('fileMenuNewFile'), menuIcon('newFile', Icons.newFile(14)))
    const newFolder = () => item('new-folder', t('fileMenuNewFolder'), menuIcon('newFolder', Icons.newFolder(14)))
    const copyPath = () => item('copy-path', t('fileMenuCopyPath'), menuIcon('copy', Icons.copy(14)))
    const copyRelative = () => item('copy-relative', t('fileMenuCopyRelativePath'), menuIcon('copy', Icons.copy(14)))
    const reveal = () => item('reveal', t('fileMenuReveal'), menuIcon('reveal', Icons.explorer(14)))
    const rename = () => item('rename', t('fileMenuRename'), menuIcon('rename', Icons.rename(14)), {
      shortcut: { keys: ['F2'], aria: 'F2' },
    })
    const remove = () => item('delete', t('fileMenuDelete'), menuIcon('delete', Icons.delete(14)), {
      danger: true,
      shortcut: { keys: ['Delete'], aria: 'Delete' },
    })
    if (menu.kind === 'folder') {
      newFile()
      newFolder()
      addToChat()
      item('search-folder', t('fileMenuSearchFolder'), menuIcon('search', Icons.search(14)))
      item('open-terminal', t('fileMenuOpenTerminal'), Icons.terminal(14))
      separator('sep-1')
      copyPath()
      copyRelative()
      separator('sep-2')
      rename()
      remove()
      separator('sep-3')
      reveal()
    } else {
      open()
      addToChat()
      item('file-history', t('fileMenuHistory'), Icons.history(14))
      separator('sep-1')
      copyPath()
      copyRelative()
      separator('sep-2')
      rename()
      remove()
      separator('sep-3')
      reveal()
      item('open-external', t('fileMenuOpenExternal'), menuIcon('external', Icons.openExternal(14)))
    }
    return items
  }

  return {
    SafeBoundary,
    Icons,
    menuIcon,
    FileIcon,
    PortalMenu,
    DialogFrame,
    buildTreeContextMenuItems,
  }
}
