/**
 * 文本转换工具浮窗 UI（随 client.devtools.js 按需动态加载）。
 * 特性：
 * - 居中可拖拽标题栏，点击遮罩或 ESC 关闭并归还焦点；
 * - 4 个 Tab：JSON | PHP 序列化 | 时间戳 | 编解码；
 * - 粘贴到空输入框时自动识别特征切换 Tab（可开关）；
 * - 时间戳 1s setInterval 严格仅在浮窗打开 + 当前 Tab 为 timestamp + 页面可见时运行；
 * - 关窗立即卸载 DOM 并清空输入/输出大字符串引用；
 * - 全部输出按纯文本/React <span> 渲染，严禁 innerHTML。
 */

import { detectPasteRoute } from '../text-sniff.js'
import {
  base64Decode,
  base64Encode,
  unicodeDecode,
  unicodeEncode,
  urlDecode,
  urlEncode,
} from './codec-tools.js'
import {
  escapeJson,
  formatJson,
  minifyJson,
  tokenizeJson,
  unescapeJson,
  unicodeEscapesToText,
} from './json-tools.js'
import { formatPhpShortArray, serializePhp, unserializePhp } from './php-serialize.js'
import {
  convertTimestampLines,
  getCurrentTimestamps,
  getTimestampPreset,
} from './timestamp-tools.js'

const DEVTOOLS_STYLES = `
.dck-dt-mask{padding:16px}
.dck-dt-modal{width:min(860px,calc(100% - 24px));max-height:min(680px,calc(100% - 24px));display:flex;flex-direction:column;border:1px solid var(--dck-border-strong);border-radius:12px;background:var(--dck-elevated);color:var(--dck-text);box-shadow:var(--dck-shadow-float);overflow:hidden;min-width:0}
.dck-dt-head{flex:none;display:flex;align-items:center;gap:8px;height:38px;padding:0 10px 0 12px;border-bottom:1px solid var(--dck-border);background:var(--dck-bg);cursor:move;user-select:none;min-width:0}
.dck-dt-title{flex:none;display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;color:var(--dck-text)}
.dck-dt-tabs{flex:1;min-width:0;display:flex;align-items:center;gap:2px;overflow-x:auto;scrollbar-width:none}
.dck-dt-tab{flex:none;height:24px;padding:0 10px;border:0;border-radius:6px;background:transparent;color:var(--dck-dim);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap;transition:background .1s,color .1s}
.dck-dt-tab:hover{background:var(--dck-hover);color:var(--dck-text)}
.dck-dt-tab.dck-on{background:var(--dck-surface);color:var(--dck-text);font-weight:500;box-shadow:0 1px 2px rgba(0,0,0,.06)}
.dck-dt-actions{flex:none;display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:8px 12px;border-bottom:1px solid var(--dck-border);background:var(--dck-surface)}
.dck-dt-seg{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:7px;background:var(--dck-surface-2)}
.dck-dt-chip{flex:none;height:23px;padding:0 8px;border:1px solid transparent;border-radius:5px;background:transparent;color:var(--dck-dim);font:inherit;font-size:11px;cursor:pointer;white-space:nowrap;transition:background .1s,color .1s}
.dck-dt-chip:hover{background:var(--dck-hover);color:var(--dck-text)}
.dck-dt-chip.dck-on{background:var(--dck-surface);border-color:var(--dck-border-strong);color:var(--dck-accent)}
.dck-dt-chip:disabled{opacity:.45;cursor:not-allowed}
.dck-dt-livebar{flex:none;display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:6px 12px;border-bottom:1px solid var(--dck-border);background:var(--dck-bg);font-size:11px}
.dck-dt-live-label{color:var(--dck-dim);font-weight:500}
.dck-dt-copy-pill{height:22px;padding:0 7px;border:1px solid var(--dck-border);border-radius:5px;background:var(--dck-surface);color:var(--dck-text);font-family:var(--dck-mono);font-size:11px;cursor:pointer;white-space:nowrap}
.dck-dt-copy-pill:hover{border-color:var(--dck-accent);color:var(--dck-accent)}
.dck-dt-hint{flex:none;padding:4px 12px;border-bottom:1px solid var(--dck-border);background:var(--dck-accent-soft);color:var(--dck-accent);font-size:11px}
.dck-dt-error{flex:none;padding:6px 12px;border-bottom:1px solid var(--dck-border);background:rgba(207,34,46,.08);color:var(--dck-danger);font-size:11.5px;white-space:pre-wrap;word-break:break-word}
.dck-dt-warn{flex:none;padding:5px 12px;border-bottom:1px solid var(--dck-border);background:var(--dck-surface-2);color:var(--dck-warn);font-size:11px}
.dck-dt-split{flex:1;min-height:220px;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);overflow:hidden}
@container (max-width:640px){.dck-dt-split{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(130px,1fr) minmax(130px,1fr)}}
.dck-dt-pane{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden}
.dck-dt-pane+.dck-dt-pane{border-left:1px solid var(--dck-border)}
@container (max-width:640px){.dck-dt-pane+.dck-dt-pane{border-left:0;border-top:1px solid var(--dck-border)}}
.dck-dt-pane-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;height:26px;padding:0 10px;border-bottom:1px solid var(--dck-border);background:var(--dck-bg);font-size:11px;color:var(--dck-dim);font-weight:500}
.dck-dt-out-actions{display:inline-flex;align-items:center;gap:10px}
.dck-dt-send{color:var(--dck-accent);font-weight:500}
.dck-dt-input{flex:1;min-width:0;min-height:0;width:100%;padding:10px 12px;border:0;outline:none;resize:none;background:var(--dck-surface);color:var(--dck-text);font-family:var(--dck-mono);font-size:12px;line-height:1.55}
.dck-dt-output{flex:1;min-width:0;min-height:0;margin:0;padding:10px 12px;overflow:auto;background:var(--dck-surface);color:var(--dck-text);font-family:var(--dck-mono);font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-word;user-select:text}
.dck-dt-empty{flex:1;display:flex;align-items:center;justify-content:center;padding:16px;color:var(--dck-faint);font-size:12px;background:var(--dck-surface)}
.dck-dt-ts-list{flex:1;min-height:0;overflow:auto;padding:8px 10px;display:flex;flex-direction:column;gap:8px;background:var(--dck-surface)}
.dck-dt-ts-row{padding:8px 10px;border:1px solid var(--dck-border);border-radius:8px;background:var(--dck-bg);display:flex;flex-direction:column;gap:4px}
.dck-dt-ts-row.dck-error{border-color:var(--dck-danger)}
.dck-dt-ts-raw{font-family:var(--dck-mono);font-size:11px;color:var(--dck-dim)}
.dck-dt-ts-vals{display:flex;flex-wrap:wrap;align-items:center;gap:5px}
.dck-dt-ts-rel{font-size:11px;color:var(--dck-faint)}
.dck-dt-ts-err{font-size:11px;color:var(--dck-danger)}
.dck-tok-key{color:var(--dck-syn-property)}
.dck-tok-string{color:var(--dck-syn-string)}
.dck-tok-number{color:var(--dck-syn-number)}
.dck-tok-bool,.dck-tok-null{color:var(--dck-syn-keyword)}
.dck-tok-punct{color:var(--dck-faint)}
`

const DEVTOOLS_DICTS = {
  zh: {
    dtCodecUrl: 'URL', dtCodecBase64: 'Base64', dtCodecUnicode: 'Unicode',
    dtAutoRoute: '粘贴自动识别', dtAutoRouted: '已自动切换至「{tab}」',
    dtJsonFormat: '格式化', dtJsonMinify: '压缩', dtJsonUnescape: '去转义', dtJsonEscape: '加转义',
    dtJsonUnicode: 'Unicode→中文', dtJsonSortKeys: '键排序', dtSpaces: '空格',
    dtPhpUnserialize: '反序列化', dtPhpSerialize: 'JSON→PHP', dtPhpShortArray: 'PHP 短数组',
    dtTsConvert: '转换', dtNow: '当前', dtPause: '暂停', dtResume: '继续',
    dtPresetNow: '此刻', dtPresetToday: '今天 00:00', dtPresetYesterday: '昨天 00:00', dtPreset7d: '7 天前', dtPreset30d: '30 天前',
    dtDecode: '解码', dtEncode: '编码', dtFeedBack: '输出填回输入',
    dtInput: '输入', dtOutput: '输出', dtClear: '清空', dtSwap: '交换', dtCopy: '复制结果', dtSendToChat: '发送到对话',
    dtInputPlaceholder: '粘贴待转换文本（支持自动识别格式）…',
    dtTsPlaceholder: '输入 10/13 位时间戳或日期时间，支持多行批量转换…',
    dtOutputEmpty: '点击上方按钮执行转换',
    close: '关闭',
  },
  en: {
    dtCodecUrl: 'URL', dtCodecBase64: 'Base64', dtCodecUnicode: 'Unicode',
    dtAutoRoute: 'Auto-route paste', dtAutoRouted: 'Switched to {tab}',
    dtJsonFormat: 'Format', dtJsonMinify: 'Minify', dtJsonUnescape: 'Unescape', dtJsonEscape: 'Escape',
    dtJsonUnicode: 'Unicode→Text', dtJsonSortKeys: 'Sort keys', dtSpaces: 'spaces',
    dtPhpUnserialize: 'Unserialize', dtPhpSerialize: 'JSON→PHP', dtPhpShortArray: 'PHP array',
    dtTsConvert: 'Convert', dtNow: 'Now', dtPause: 'Pause', dtResume: 'Resume',
    dtPresetNow: 'Now', dtPresetToday: 'Today 00:00', dtPresetYesterday: 'Yesterday 00:00', dtPreset7d: '7d ago', dtPreset30d: '30d ago',
    dtDecode: 'Decode', dtEncode: 'Encode', dtFeedBack: 'Output → Input',
    dtInput: 'Input', dtOutput: 'Output', dtClear: 'Clear', dtSwap: 'Swap', dtCopy: 'Copy', dtSendToChat: 'Send to Chat',
    dtInputPlaceholder: 'Paste text to transform (auto-routes on paste)…',
    dtTsPlaceholder: 'Enter 10/13-digit timestamps or date strings (multi-line supported)…',
    dtOutputEmpty: 'Run an action above to see output',
    close: 'Close',
  },
}

function makeDtT(parentT, localeCode) {
  const table = DEVTOOLS_DICTS[String(localeCode).toLowerCase().startsWith('zh') ? 'zh' : 'en']
  return (key, params) => {
    if (key in table) {
      const tpl = table[key]
      if (!params) return tpl
      return tpl.replace(/\{(\w+)\}/gu, (_, k) => String(params[k] ?? ''))
    }
    return parentT(key, params)
  }
}

const TABS = [
  { id: 'json', labelKey: 'dtTabJson' },
  { id: 'php', labelKey: 'dtTabPhp' },
  { id: 'timestamp', labelKey: 'dtTabTimestamp' },
  { id: 'codec', labelKey: 'dtTabCodec' },
]

const CODEC_MODES = [
  { id: 'url', labelKey: 'dtCodecUrl' },
  { id: 'base64', labelKey: 'dtCodecBase64' },
  { id: 'unicode', labelKey: 'dtCodecUnicode' },
]

const PRESETS = [
  { id: 'now', labelKey: 'dtPresetNow' },
  { id: 'todayStart', labelKey: 'dtPresetToday' },
  { id: 'yesterdayStart', labelKey: 'dtPresetYesterday' },
  { id: 'daysAgo7', labelKey: 'dtPreset7d' },
  { id: 'daysAgo30', labelKey: 'dtPreset30d' },
]

function renderColoredJson(h, text) {
  const tokens = tokenizeJson(text)
  return tokens.map((tok, index) => {
    if (tok.type === 'plain') return tok.text
    return h('span', { key: index, className: `dck-tok-${tok.type}` }, tok.text)
  })
}

export function createDevtoolsModal(React, { Icons }) {
  const h = React.createElement

  function DevtoolsModal({
    open = true,
    initialTab = 'json',
    initialSubMode = 'url',
    initialInput = '',
    autoRoute = true,
    onToggleAutoRoute,
    onClose,
    onCopy,
    onSendToChat,
    t: parentT,
    localeCode = 'zh',
  }) {
    const t = makeDtT(parentT, localeCode)
    const [activeTab, setActiveTab] = React.useState(initialTab || 'json')
    const [subMode, setSubMode] = React.useState(initialSubMode || 'url')
    const [input, setInput] = React.useState(initialInput || '')
    const [output, setOutput] = React.useState('')
    const [outputKind, setOutputKind] = React.useState('plain') // 'plain' | 'json' | 'timestamp'
    const [error, setError] = React.useState(null)
    const [warnings, setWarnings] = React.useState([])
    const [routeHint, setRouteHint] = React.useState('')

    // JSON 选项
    const [jsonIndent, setJsonIndent] = React.useState(2)
    const [jsonSortKeys, setJsonSortKeys] = React.useState(false)
    // PHP 选项
    const [phpOutFormat, setPhpOutFormat] = React.useState('json') // 'json' | 'php'
    // 编解码选项
    const [urlFullUri, setUrlFullUri] = React.useState(false)
    const [b64UrlSafe, setB64UrlSafe] = React.useState(false)
    const [uniEs6, setUniEs6] = React.useState(false)
    // 时间戳状态
    const [clockPaused, setClockPaused] = React.useState(false)
    const [nowInfo, setNowInfo] = React.useState(() => getCurrentTimestamps())
    const [tsRows, setTsRows] = React.useState([])

    // 拖拽偏移
    const [dragOffset, setDragOffset] = React.useState({ x: 0, y: 0 })
    const dragCleanupRef = React.useRef(null)
    const previousFocusRef = React.useRef(null)
    const inputRef = React.useRef(null)

    const clearAllText = () => {
      setInput('')
      setOutput('')
      setError(null)
      setWarnings([])
      setRouteHint('')
      setTsRows([])
    }

    const handleClose = () => {
      if (typeof dragCleanupRef.current === 'function') {
        dragCleanupRef.current()
        dragCleanupRef.current = null
      }
      clearAllText()
      onClose?.()
    }

    // 挂载聚焦与卸载归还焦点 + 清理拖拽监听
    React.useEffect(() => {
      previousFocusRef.current = typeof document !== 'undefined' ? (document.activeElement ?? null) : null
      const el = inputRef.current
      if (el !== null && el !== undefined && typeof el.focus === 'function') el.focus({ preventScroll: true })
      return () => {
        if (typeof dragCleanupRef.current === 'function') {
          dragCleanupRef.current()
          dragCleanupRef.current = null
        }
        const prev = previousFocusRef.current
        if (prev !== null && prev !== undefined && prev.isConnected !== false && typeof prev.focus === 'function') {
          prev.focus({ preventScroll: true })
        }
      }
    }, [])

    // Escape 关窗
    React.useEffect(() => {
      if (!open || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
      const onKeyDown = event => {
        if (event.defaultPrevented === true || event.isComposing === true || event.keyCode === 229) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          handleClose()
        }
      }
      window.addEventListener('keydown', onKeyDown, true)
      return () => window.removeEventListener('keydown', onKeyDown, true)
    }, [open])

    // 时间戳实时时钟：仅在 open && activeTab === 'timestamp' && !clockPaused && 页面可见时运行 1s interval
    React.useEffect(() => {
      if (!open || activeTab !== 'timestamp' || clockPaused) return undefined
      const isHidden = () => typeof document !== 'undefined' && document.hidden === true
      let timer = null
      const start = () => {
        if (timer !== null || isHidden()) return
        setNowInfo(getCurrentTimestamps())
        timer = setInterval(() => {
          if (isHidden()) {
            stop()
            return
          }
          setNowInfo(getCurrentTimestamps())
        }, 1000)
      }
      const stop = () => {
        if (timer !== null) {
          clearInterval(timer)
          timer = null
        }
      }
      const onVisibility = () => {
        if (isHidden()) stop()
        else start()
      }
      start()
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', onVisibility)
      }
      return () => {
        stop()
        if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }
    }, [open, activeTab, clockPaused])

    const runAction = (fn, kind = 'plain') => {
      setError(null)
      setWarnings([])
      try {
        const res = fn()
        if (res !== null && typeof res === 'object' && 'text' in res) {
          setOutput(res.text)
          setWarnings(res.warnings ?? [])
          setOutputKind(res.kind ?? kind)
          setTsRows(res.rows ?? [])
        } else {
          setOutput(String(res ?? ''))
          setOutputKind(kind)
          setTsRows([])
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
    }

    // 打开时带入预填文本则自动执行一次对应默认转换
    React.useEffect(() => {
      if (!open || !initialInput) return
      if (initialTab === 'json') {
        runAction(() => formatJson(initialInput, { indent: 2, sortKeys: false }), 'json')
      } else if (initialTab === 'php') {
        runAction(() => {
          const parsed = unserializePhp(initialInput)
          return {
            text: JSON.stringify(parsed.value, null, 2),
            warnings: parsed.warnings,
            kind: 'json',
          }
        }, 'json')
      } else if (initialTab === 'timestamp') {
        runAction(() => {
          const res = convertTimestampLines(initialInput, { locale: localeCode })
          return { text: res.outputText, kind: 'timestamp', rows: res.rows }
        }, 'timestamp')
      } else if (initialTab === 'codec') {
        if (initialSubMode === 'url') runAction(() => urlDecode(initialInput, { fullUri: false }), 'plain')
        else if (initialSubMode === 'base64') runAction(() => base64Decode(initialInput), 'plain')
        else if (initialSubMode === 'unicode') runAction(() => unicodeDecode(initialInput), 'plain')
      }
    }, [])

    const handlePaste = event => {
      if (!autoRoute || input.trim().length > 0) return
      const pasted = event?.clipboardData?.getData?.('text') ?? ''
      if (!pasted) return
      const route = detectPasteRoute(pasted)
      if (!route || (route.tab === activeTab && (!route.subMode || route.subMode === subMode))) return
      setActiveTab(route.tab)
      if (route.subMode) setSubMode(route.subMode)
      const tabLabel = t(TABS.find(item => item.id === route.tab)?.labelKey ?? 'dtTabJson')
      setRouteHint(t('dtAutoRouted', { tab: tabLabel }))
    }

    const beginDrag = event => {
      if (event.button !== undefined && event.button !== 0) return
      if (event.target?.closest?.('button, input, label')) return
      if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
      event.preventDefault()
      if (typeof dragCleanupRef.current === 'function') dragCleanupRef.current()
      const startX = event.clientX
      const startY = event.clientY
      const origX = dragOffset.x
      const origY = dragOffset.y
      const onMove = moveEvent => {
        setDragOffset({
          x: origX + (moveEvent.clientX - startX),
          y: origY + (moveEvent.clientY - startY),
        })
      }
      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
        dragCleanupRef.current = null
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
      dragCleanupRef.current = onUp
    }

    const swapInputOutput = () => {
      const nextIn = output
      const nextOut = input
      setInput(nextIn)
      setOutput(nextOut)
      setOutputKind('plain')
      setError(null)
      setWarnings([])
      setTsRows([])
    }

    const switchTab = nextTab => {
      setActiveTab(nextTab)
      setError(null)
      setWarnings([])
      setRouteHint('')
    }

    const renderPhpValue = (value, fmt) => (fmt === 'php' ? formatPhpShortArray(value, 2) : JSON.stringify(value, null, 2))

    const toolbar = (() => {
      if (activeTab === 'json') {
        return h('div', { className: 'dck-dt-actions' },
          h('button', { type: 'button', className: 'dck-btn dck-btn-primary', onClick: () => runAction(() => formatJson(input, { indent: jsonIndent, sortKeys: jsonSortKeys }), 'json') }, t('dtJsonFormat')),
          h('button', { type: 'button', className: 'dck-btn', onClick: () => runAction(() => minifyJson(input, { sortKeys: jsonSortKeys }), 'json') }, t('dtJsonMinify')),
          h('button', { type: 'button', className: 'dck-btn', onClick: () => runAction(() => unescapeJson(input), 'json') }, t('dtJsonUnescape')),
          h('button', { type: 'button', className: 'dck-btn', onClick: () => runAction(() => escapeJson(input), 'plain') }, t('dtJsonEscape')),
          h('button', { type: 'button', className: 'dck-btn', onClick: () => runAction(() => unicodeEscapesToText(input), 'plain') }, t('dtJsonUnicode')),
          h('button', {
            type: 'button',
            className: `dck-dt-chip${jsonIndent === 2 ? ' dck-on' : ''}`,
            onClick: () => setJsonIndent(prev => (prev === 2 ? 4 : 2)),
          }, `${jsonIndent} ${t('dtSpaces')}`),
          h('button', {
            type: 'button',
            className: `dck-dt-chip${jsonSortKeys ? ' dck-on' : ''}`,
            'aria-pressed': jsonSortKeys,
            onClick: () => setJsonSortKeys(v => !v),
          }, t('dtJsonSortKeys')),
        )
      }
      if (activeTab === 'php') {
        return h('div', { className: 'dck-dt-actions' },
          h('button', {
            type: 'button',
            className: 'dck-btn dck-btn-primary',
            onClick: () => runAction(() => {
              const parsed = unserializePhp(input)
              return { text: renderPhpValue(parsed.value, phpOutFormat), warnings: parsed.warnings, kind: phpOutFormat === 'json' ? 'json' : 'plain' }
            }, phpOutFormat === 'json' ? 'json' : 'plain'),
          }, t('dtPhpUnserialize')),
          h('button', {
            type: 'button',
            className: 'dck-btn',
            onClick: () => runAction(() => serializePhp(input), 'plain'),
          }, t('dtPhpSerialize')),
          h('div', { className: 'dck-dt-seg' },
            h('button', {
              type: 'button',
              className: `dck-dt-chip${phpOutFormat === 'json' ? ' dck-on' : ''}`,
              onClick: () => setPhpOutFormat('json'),
            }, 'JSON'),
            h('button', {
              type: 'button',
              className: `dck-dt-chip${phpOutFormat === 'php' ? ' dck-on' : ''}`,
              onClick: () => setPhpOutFormat('php'),
            }, t('dtPhpShortArray')),
          ),
        )
      }
      if (activeTab === 'timestamp') {
        return h('div', { className: 'dck-dt-actions' },
          h('button', {
            type: 'button',
            className: 'dck-btn dck-btn-primary',
            onClick: () => runAction(() => {
              const res = convertTimestampLines(input, { locale: localeCode })
              return { text: res.outputText, kind: 'timestamp', rows: res.rows }
            }, 'timestamp'),
          }, t('dtTsConvert')),
          PRESETS.map(preset => h('button', {
            key: preset.id,
            type: 'button',
            className: 'dck-dt-chip',
            onClick: () => {
              const p = getTimestampPreset(preset.id)
              const val = String(p.seconds)
              setInput(val)
              runAction(() => {
                const res = convertTimestampLines(val, { locale: localeCode })
                return { text: res.outputText, kind: 'timestamp', rows: res.rows }
              }, 'timestamp')
            },
          }, t(preset.labelKey))),
        )
      }
      return h('div', { className: 'dck-dt-actions' },
        h('div', { className: 'dck-dt-seg' },
          CODEC_MODES.map(mode => h('button', {
            key: mode.id,
            type: 'button',
            className: `dck-dt-chip${subMode === mode.id ? ' dck-on' : ''}`,
            onClick: () => { setSubMode(mode.id); setError(null) },
          }, t(mode.labelKey))),
        ),
        h('button', {
          type: 'button',
          className: 'dck-btn dck-btn-primary',
          onClick: () => runAction(() => {
            if (subMode === 'url') return urlDecode(input, { fullUri: urlFullUri })
            if (subMode === 'base64') return base64Decode(input)
            return unicodeDecode(input)
          }, 'plain'),
        }, t('dtDecode')),
        h('button', {
          type: 'button',
          className: 'dck-btn',
          onClick: () => runAction(() => {
            if (subMode === 'url') return urlEncode(input, { fullUri: urlFullUri })
            if (subMode === 'base64') return base64Encode(input, { urlSafe: b64UrlSafe })
            return unicodeEncode(input, { es6: uniEs6 })
          }, 'plain'),
        }, t('dtEncode')),
        subMode === 'url'
          ? h('button', {
            type: 'button',
            className: `dck-dt-chip${urlFullUri ? ' dck-on' : ''}`,
            'aria-pressed': urlFullUri,
            onClick: () => setUrlFullUri(v => !v),
          }, 'encodeURI')
          : null,
        subMode === 'base64'
          ? h('button', {
            type: 'button',
            className: `dck-dt-chip${b64UrlSafe ? ' dck-on' : ''}`,
            'aria-pressed': b64UrlSafe,
            onClick: () => setB64UrlSafe(v => !v),
          }, 'Base64URL')
          : null,
        subMode === 'unicode'
          ? h('button', {
            type: 'button',
            className: `dck-dt-chip${uniEs6 ? ' dck-on' : ''}`,
            'aria-pressed': uniEs6,
            onClick: () => setUniEs6(v => !v),
          }, 'ES6 \\u{}')
          : null,
        h('button', {
          type: 'button',
          className: 'dck-dt-chip',
          disabled: !output,
          onClick: () => { setInput(output); setOutput(''); setError(null) },
        }, t('dtFeedBack')),
      )
    })()

    if (!open) return null

    const currentTabLabel = t(TABS.find(item => item.id === activeTab)?.labelKey ?? 'dtTitle')
    const outputBody = (() => {
      if (activeTab === 'timestamp' && outputKind === 'timestamp' && tsRows.length > 0) {
        return h('div', { className: 'dck-dt-ts-list dck-scroll' },
          tsRows.map((row, idx) => h('div', { key: idx, className: `dck-dt-ts-row${row.error ? ' dck-error' : ''}` },
            h('div', { className: 'dck-dt-ts-raw' }, row.raw),
            row.error
              ? h('div', { className: 'dck-dt-ts-err' }, row.error)
              : h('div', { className: 'dck-dt-ts-vals' },
                h('button', { type: 'button', className: 'dck-dt-copy-pill', onClick: () => onCopy?.(row.local) }, row.local),
                h('button', { type: 'button', className: 'dck-dt-copy-pill', onClick: () => onCopy?.(row.utcIso) }, row.utcIso),
                h('button', { type: 'button', className: 'dck-dt-copy-pill', onClick: () => onCopy?.(String(row.seconds)) }, `${row.seconds}s`),
                h('button', { type: 'button', className: 'dck-dt-copy-pill', onClick: () => onCopy?.(String(row.milliseconds)) }, `${row.milliseconds}ms`),
                h('span', { className: 'dck-dt-ts-rel' }, row.relative),
              ),
          )),
        )
      }
      if (!output) {
        return h('div', { className: 'dck-dt-empty' }, t('dtOutputEmpty'))
      }
      return h('pre', { className: 'dck-dt-output dck-scroll' },
        h('code', null, outputKind === 'json' ? renderColoredJson(h, output) : output),
      )
    })()

    return h('div', {
      className: 'dck-mask dck-dt-mask',
      role: 'presentation',
      onMouseDown: event => {
        if (event.target === event.currentTarget) handleClose()
      },
    },
    h('div', {
      className: 'dck-dt-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': t('dtTitle'),
      style: (dragOffset.x !== 0 || dragOffset.y !== 0)
        ? { transform: `translate(${dragOffset.x}px, ${dragOffset.y}px)` }
        : undefined,
      onMouseDown: event => event.stopPropagation(),
    },
    h('style', { key: 'dt-style' }, DEVTOOLS_STYLES),
    h('div', { className: 'dck-dt-head', onPointerDown: beginDrag },
      h('span', { className: 'dck-dt-title' }, Icons.transform(14), h('span', null, t('dtTitle'))),
      h('div', { className: 'dck-dt-tabs', role: 'tablist' },
        TABS.map(tab => h('button', {
          key: tab.id,
          type: 'button',
          role: 'tab',
          'aria-selected': activeTab === tab.id,
          className: `dck-dt-tab${activeTab === tab.id ? ' dck-on' : ''}`,
          onClick: () => switchTab(tab.id),
        }, t(tab.labelKey))),
      ),
      h('button', {
        type: 'button',
        className: `dck-dt-chip${autoRoute ? ' dck-on' : ''}`,
        title: t('dtAutoRoute'),
        'aria-pressed': autoRoute,
        onClick: () => onToggleAutoRoute?.(!autoRoute),
      }, t('dtAutoRoute')),
      h('button', {
        type: 'button',
        className: 'dck-tool',
        title: t('close'),
        'aria-label': t('close'),
        onClick: handleClose,
      }, Icons.close(13)),
    ),
    activeTab === 'timestamp'
      ? h('div', { className: 'dck-dt-livebar' },
        h('span', { className: 'dck-dt-live-label' }, t('dtNow')),
        h('button', { type: 'button', className: 'dck-dt-copy-pill', title: t('dtClickCopy'), onClick: () => onCopy?.(String(nowInfo.seconds)) }, `${nowInfo.seconds} (s)`),
        h('button', { type: 'button', className: 'dck-dt-copy-pill', title: t('dtClickCopy'), onClick: () => onCopy?.(String(nowInfo.milliseconds)) }, `${nowInfo.milliseconds} (ms)`),
        h('button', { type: 'button', className: 'dck-dt-copy-pill', title: t('dtClickCopy'), onClick: () => onCopy?.(nowInfo.local) }, nowInfo.local),
        h('button', {
          type: 'button',
          className: `dck-dt-chip${clockPaused ? ' dck-on' : ''}`,
          onClick: () => setClockPaused(v => !v),
        }, t(clockPaused ? 'dtResume' : 'dtPause')),
      )
      : null,
    toolbar,
    routeHint ? h('div', { className: 'dck-dt-hint' }, routeHint) : null,
    error !== null
      ? h('div', { className: 'dck-dt-error', role: 'alert' }, error)
      : null,
    warnings.length > 0
      ? h('div', { className: 'dck-dt-warn', role: 'status' }, warnings.join(' · '))
      : null,
    h('div', { className: 'dck-dt-split' },
      h('div', { className: 'dck-dt-pane' },
        h('div', { className: 'dck-dt-pane-head' },
          h('span', null, t('dtInput')),
          h('button', { type: 'button', className: 'dck-link', disabled: !input, onClick: clearAllText }, t('dtClear')),
        ),
        h('textarea', {
          ref: inputRef,
          className: 'dck-dt-input dck-scroll',
          value: input,
          spellCheck: false,
          placeholder: t(activeTab === 'timestamp' ? 'dtTsPlaceholder' : 'dtInputPlaceholder'),
          onPaste: handlePaste,
          onChange: event => { setInput(event.target.value); setRouteHint('') },
        }),
      ),
      h('div', { className: 'dck-dt-pane' },
        h('div', { className: 'dck-dt-pane-head' },
          h('span', null, t('dtOutput')),
          h('div', { className: 'dck-dt-out-actions' },
            h('button', { type: 'button', className: 'dck-link', disabled: !output && !input, onClick: swapInputOutput }, t('dtSwap')),
            h('button', { type: 'button', className: 'dck-link', disabled: !output, onClick: () => onCopy?.(output) }, t('dtCopy')),
            h('button', { type: 'button', className: 'dck-link dck-dt-send', disabled: !output, onClick: () => onSendToChat?.(output, currentTabLabel) }, t('dtSendToChat')),
          ),
        ),
        outputBody,
      ),
    ),
    ))
  }

  return { DevtoolsModal }
}
