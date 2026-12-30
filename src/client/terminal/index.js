/**
 * 极简底部集成终端运行时（按需懒加载为 client.terminal.js）。
 *
 * 严格约束：
 * - 仅打包 @xterm/xterm（默认低显存 DOM 渲染，无 WebGL）与 @xterm/addon-fit；
 * - 默认回滚缓冲区 scrollback = 1200 行，防止长时间批处理日志持续吃内存；
 * - 智能 Ctrl+C（有选区复制、无选区发送中断）与右键粘贴；
 * - `Ctrl+`` 放行给主面板做折叠/展开；
 * - dispose 彻底释放 ResizeObserver、DOM 监听、FitAddon 与 Terminal 实例。
 */

import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import xtermCss from '@xterm/xterm/css/xterm.css'

export const XTERM_CSS = xtermCss
export const DEFAULT_SCROLLBACK = 1200

const LIGHT_THEME = {
  background: 'rgba(0, 0, 0, 0)',
  foreground: '#1a1d21',
  cursor: '#4176e6',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(65, 118, 230, 0.20)',
  black: '#1f2328',
  red: '#cf222e',
  green: '#1a7f37',
  yellow: '#9a6700',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#1b7c83',
  white: '#6e7781',
  brightBlack: '#57606a',
  brightRed: '#a40e26',
  brightGreen: '#116329',
  brightYellow: '#7d4e00',
  brightBlue: '#0550ae',
  brightMagenta: '#6639ba',
  brightCyan: '#0e6a6f',
  brightWhite: '#1a1d21',
}

const DARK_THEME = {
  background: 'rgba(0, 0, 0, 0)',
  foreground: '#e4e7ec',
  cursor: '#7aaaff',
  cursorAccent: '#151517',
  selectionBackground: 'rgba(122, 170, 255, 0.28)',
  black: '#484f58',
  red: '#f87171',
  green: '#4ade80',
  yellow: '#fbbf24',
  blue: '#7aaaff',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#cbd5e1',
  brightBlack: '#6e7681',
  brightRed: '#fca5a5',
  brightGreen: '#86efac',
  brightYellow: '#fde047',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#67e8f9',
  brightWhite: '#f8fafc',
}

export function buildTerminalTheme(dark) {
  return dark ? { ...DARK_THEME } : { ...LIGHT_THEME }
}

/**
 * 创建绑定到指定容器的轻量 xterm 实例。
 * @param {HTMLElement} container 宿主容器。
 * @param {{
 *   dark?: boolean,
 *   scrollback?: number,
 *   onData?: (data: string) => void,
 *   onResize?: (size: { cols: number, rows: number }) => void,
 *   onCopy?: (text: string) => void,
 *   onPaste?: () => void,
 * }} [options] 回调与配置。
 */
export function createTerminalInstance(container, options = {}) {
  const scrollback = Number.isInteger(options.scrollback) && options.scrollback > 0
    ? Math.min(1500, Math.max(200, options.scrollback))
    : DEFAULT_SCROLLBACK

  const term = new Terminal({
    allowTransparency: true,
    scrollback,
    cursorBlink: true,
    allowProposedApi: false,
    fontFamily: '"SF Mono", "JetBrains Mono", Menlo, Consolas, "Liberation Mono", monospace',
    fontSize: 12.5,
    lineHeight: 1.35,
    theme: buildTerminalTheme(options.dark === true),
    convertEol: false,
  })
  const fitAddon = new FitAddon()
  term.loadAddon(fitAddon)

  const dataSub = term.onData(data => {
    if (typeof options.onData === 'function') options.onData(data)
  })

  term.attachCustomKeyEventHandler(event => {
    if (event.type !== 'keydown') return true
    const key = String(event.key ?? '').toLowerCase()
    const mod = event.ctrlKey === true || event.metaKey === true
    // 让 Ctrl+` 冒泡给主面板做折叠/展开（同时判断 event.code 兼容非美式/IME 键盘布局）
    if (mod && !event.altKey && !event.shiftKey && (event.code === 'Backquote' || key === '`')) {
      return false
    }
    // 智能 Ctrl+C：有选区则复制并清除选区；无选区则发送中断信号
    if (mod && !event.altKey && !event.shiftKey && key === 'c') {
      if (term.hasSelection()) {
        const selected = term.getSelection()
        if (selected && typeof options.onCopy === 'function') options.onCopy(selected)
        term.clearSelection()
        event.preventDefault()
        return false
      }
      return true
    }
    if (mod && !event.altKey && !event.shiftKey && key === 'v') {
      if (typeof options.onPaste === 'function') {
        event.preventDefault()
        options.onPaste()
        return false
      }
      return true
    }
    return true
  })

  term.open(container)

  let lastCols = 0
  let lastRows = 0
  const notifyResize = () => {
    if (container.clientWidth <= 0 || container.clientHeight <= 0) return
    try {
      fitAddon.fit()
      if (term.cols === lastCols && term.rows === lastRows) return
      lastCols = term.cols
      lastRows = term.rows
      if (typeof options.onResize === 'function') {
        options.onResize({ cols: term.cols, rows: term.rows })
      }
    } catch {
      // 隐藏态容器宽高为 0 时忽略。
    }
  }

  let resizeTimer = null
  const scheduleFit = () => {
    if (resizeTimer !== null) clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => {
      resizeTimer = null
      notifyResize()
    }, 80)
  }

  let resizeObserver = null
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => scheduleFit())
    resizeObserver.observe(container)
  }

  const onContextMenu = event => {
    event.preventDefault()
    if (term.hasSelection()) {
      const selected = term.getSelection()
      if (selected && typeof options.onCopy === 'function') options.onCopy(selected)
      term.clearSelection()
    } else if (typeof options.onPaste === 'function') {
      options.onPaste()
    }
  }
  container.addEventListener?.('contextmenu', onContextMenu)

  notifyResize()

  return {
    term,
    write: data => term.write(data),
    clear: () => term.clear(),
    fit: () => notifyResize(),
    focus: () => term.focus(),
    setDarkMode: isDark => { term.options.theme = buildTerminalTheme(Boolean(isDark)) },
    hasSelection: () => term.hasSelection(),
    getSelection: () => term.getSelection(),
    clearSelection: () => term.clearSelection(),
    dispose() {
      if (resizeTimer !== null) {
        clearTimeout(resizeTimer)
        resizeTimer = null
      }
      resizeObserver?.disconnect()
      resizeObserver = null
      container.removeEventListener?.('contextmenu', onContextMenu)
      try { dataSub?.dispose?.() } catch { /* 忽略 */ }
      try { fitAddon?.dispose?.() } catch { /* 忽略 */ }
      try { term.dispose() } catch { /* 忽略 */ }
    },
  }
}
