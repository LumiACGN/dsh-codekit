/**
 * CodeMirror 6 编辑器运行时（构建为 client.editor.js 动态分包）。
 *
 * 语言分片通过 `require.async` 按扩展名加载；本模块把 CodeMirror / Lezer
 * 运行时命名空间通过 `shared` 暴露给语言分片，避免每个语言重复打包内核。
 */

import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  WidgetType,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import {
  HighlightStyle,
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { tags as t } from '@lezer/highlight'
import { indentationMarkers } from '@replit/codemirror-indentation-markers'

import * as cmState from '@codemirror/state'
import * as cmView from '@codemirror/view'
import * as cmLanguage from '@codemirror/language'
import * as cmAutocomplete from '@codemirror/autocomplete'
import * as lezerHighlight from '@lezer/highlight'
import * as lezerCommon from '@lezer/common'
import * as lezerLr from '@lezer/lr'

/** 语言分片实际引用的 CodeMirror / Lezer 共享运行时（已移除未使用的 lint / commands / search）。 */
export const shared = {
  '@codemirror/state': cmState,
  '@codemirror/view': cmView,
  '@codemirror/language': cmLanguage,
  '@codemirror/autocomplete': cmAutocomplete,
  '@lezer/highlight': lezerHighlight,
  '@lezer/common': lezerCommon,
  '@lezer/lr': lezerLr,
}

const setSearchMatchHighlights = StateEffect.define()
const setInlineBlame = StateEffect.define()

class BlameWidget extends WidgetType {
  constructor(text, line, data, tabId, onHover, onLeave) {
    super()
    this.text = text
    this.line = line
    this.data = data
    this.tabId = tabId
    this.onHover = onHover
    this.onLeave = onLeave
  }

  eq(other) {
    return other instanceof BlameWidget
      && other.text === this.text
      && other.line === this.line
      && other.tabId === this.tabId
      && other.data?.hash === this.data?.hash
      && other.data?.committed === this.data?.committed
  }

  toDOM() {
    const span = document.createElement('span')
    span.className = 'dck-blame-ghost'
    span.setAttribute('role', 'note')
    span.setAttribute('aria-label', this.text)
    span.textContent = this.text
    if (this.data?.committed === true && typeof this.onHover === 'function') {
      span.classList.add('dck-blame-ghost-hoverable')
      span.addEventListener('mouseenter', () => {
        const rect = span.getBoundingClientRect()
        this.onHover({
          tabId: this.tabId,
          line: this.line,
          data: this.data,
          rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
        })
      })
      span.addEventListener('mouseleave', () => {
        if (typeof this.onLeave === 'function') this.onLeave()
      })
    }
    return span
  }

  ignoreEvent() {
    return false
  }
}

const inlineBlameField = StateField.define({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setInlineBlame)) return effect.value
    }
    if (transaction.docChanged) return Decoration.none
    if (transaction.selection) {
      const prevLine = transaction.startState.doc.lineAt(transaction.startState.selection.main.head).number
      const nextLine = transaction.state.doc.lineAt(transaction.state.selection.main.head).number
      if (prevLine !== nextLine) return Decoration.none
    }
    return value
  },
  provide: field => EditorView.decorations.from(field),
})

const searchMatchHighlightField = StateField.define({
  create: () => Decoration.none,
  update(value, transaction) {
    let next = value.map(transaction.changes)
    for (const effect of transaction.effects) {
      if (effect.is(setSearchMatchHighlights)) next = effect.value
    }
    return next
  },
  provide: field => EditorView.decorations.from(field),
})

const PHRASES = {
  zh: {
    Find: '查找',
    Replace: '替换',
    next: '下一个',
    previous: '上一个',
    all: '全选',
    'match case': '区分大小写',
    regexp: '正则',
    'by word': '全词',
    replace: '替换',
    'replace all': '全部替换',
    close: '关闭',
    'current match': '当前匹配',
    'on line': '所在行',
    'Go to line': '跳转到行',
    go: '跳转',
    'replaced $ matches': '已替换 $ 处匹配',
    'replaced match on line $': '已替换第 $ 行的匹配',
  },
  en: {
    Find: 'Find',
    Replace: 'Replace',
    next: 'next',
    previous: 'previous',
    all: 'select all',
    'match case': 'match case',
    regexp: 'regexp',
    'by word': 'by word',
    replace: 'replace',
    'replace all': 'replace all',
    close: 'close',
    'current match': 'current match',
    'on line': 'on line',
    'Go to line': 'Go to line',
    go: 'go',
    'replaced $ matches': 'replaced $ matches',
    'replaced match on line $': 'replaced match on line $',
  },
}

/**
 * 只读共享的扩展名路由。键为小写扩展名；`.env` 单独按完整文件名判断。
 * 每个语言分片只导出 `createLanguage(variant)`，由运行时按需调用。
 */
const EXTENSION_ROUTES = new Map([
  ['php', { chunk: './client.lang.php.js', variant: 'php', label: 'PHP' }],
  ['phtml', { chunk: './client.lang.php.js', variant: 'php', label: 'PHP' }],
  ['php5', { chunk: './client.lang.php.js', variant: 'php', label: 'PHP' }],
  ['xml', { chunk: './client.lang.xml.js', variant: 'xml', label: 'XML' }],
  ['xsd', { chunk: './client.lang.xml.js', variant: 'xml', label: 'XML' }],
  ['xsl', { chunk: './client.lang.xml.js', variant: 'xml', label: 'XSL' }],
  ['xslt', { chunk: './client.lang.xml.js', variant: 'xml', label: 'XSLT' }],
  ['svg', { chunk: './client.lang.xml.js', variant: 'xml', label: 'SVG' }],
  ['plist', { chunk: './client.lang.xml.js', variant: 'xml', label: 'XML' }],
  ['py', { chunk: './client.lang.python.js', variant: 'python', label: 'Python' }],
  ['pyw', { chunk: './client.lang.python.js', variant: 'python', label: 'Python' }],
  ['pyi', { chunk: './client.lang.python.js', variant: 'python', label: 'Python' }],
  ['js', { chunk: './client.lang.javascript.js', variant: 'js', label: 'JavaScript' }],
  ['mjs', { chunk: './client.lang.javascript.js', variant: 'js', label: 'JavaScript' }],
  ['cjs', { chunk: './client.lang.javascript.js', variant: 'js', label: 'JavaScript' }],
  ['jsx', { chunk: './client.lang.javascript.js', variant: 'jsx', label: 'JSX' }],
  ['ts', { chunk: './client.lang.javascript.js', variant: 'ts', label: 'TypeScript' }],
  ['mts', { chunk: './client.lang.javascript.js', variant: 'ts', label: 'TypeScript' }],
  ['cts', { chunk: './client.lang.javascript.js', variant: 'ts', label: 'TypeScript' }],
  ['tsx', { chunk: './client.lang.javascript.js', variant: 'tsx', label: 'TSX' }],
  ['vue', { chunk: './client.lang.vue.js', variant: 'vue', label: 'Vue' }],
  ['html', { chunk: './client.lang.html.js', variant: 'html', label: 'HTML' }],
  ['htm', { chunk: './client.lang.html.js', variant: 'html', label: 'HTML' }],
  ['css', { chunk: './client.lang.css.js', variant: 'css', label: 'CSS' }],
  ['scss', { chunk: './client.lang.sass.js', variant: 'scss', label: 'SCSS' }],
  ['sass', { chunk: './client.lang.sass.js', variant: 'sass', label: 'Sass' }],
  ['less', { chunk: './client.lang.less.js', variant: 'less', label: 'Less' }],
  ['json', { chunk: './client.lang.json.js', variant: 'json', label: 'JSON' }],
  ['jsonc', { chunk: './client.lang.jsonc.js', variant: 'jsonc', label: 'JSONC' }],
  ['sql', { chunk: './client.lang.sql.js', variant: 'sql', label: 'SQL' }],
  ['yaml', { chunk: './client.lang.yaml.js', variant: 'yaml', label: 'YAML' }],
  ['yml', { chunk: './client.lang.yaml.js', variant: 'yaml', label: 'YAML' }],
  ['md', { chunk: './client.lang.markdown.js', variant: 'markdown', label: 'Markdown' }],
  ['markdown', { chunk: './client.lang.markdown.js', variant: 'markdown', label: 'Markdown' }],
  ['mdx', { chunk: './client.lang.markdown.js', variant: 'markdown', label: 'MDX' }],
  ['env', { chunk: './client.lang.properties.js', variant: 'properties', label: 'Dotenv' }],
  ['ini', { chunk: './client.lang.properties.js', variant: 'properties', label: 'INI' }],
  ['properties', { chunk: './client.lang.properties.js', variant: 'properties', label: 'Properties' }],
  ['sh', { chunk: './client.lang.shell.js', variant: 'shell', label: 'Shell' }],
  ['bash', { chunk: './client.lang.shell.js', variant: 'shell', label: 'Bash' }],
  ['zsh', { chunk: './client.lang.shell.js', variant: 'shell', label: 'Zsh' }],
])

/**
 * 根据文件路径判断语言分片。未知后缀返回 null，由调用方降级为纯文本。
 * @param {string} filePath 文件路径或相对路径。
 * @returns {{ chunk: string, variant: string, label: string } | null} 路由。
 */
export function languageRouteForPath(filePath) {
  const name = String(filePath ?? '').replace(/\\/gu, '/').split('/').pop()?.toLowerCase() ?? ''
  if (name === '.env' || name.startsWith('.env.')) {
    return { chunk: './client.lang.properties.js', variant: 'properties', label: 'Dotenv' }
  }
  const dot = name.lastIndexOf('.')
  if (dot < 0) return null
  return EXTENSION_ROUTES.get(name.slice(dot + 1)) ?? null
}

/**
 * 检测文件的主要换行风格，用于保存时恢复。
 * @param {string} text 文件文本。
 * @returns {'\n' | '\r\n'} 换行符。
 */
export function detectLineSeparator(text) {
  const value = String(text ?? '')
  const crlf = value.indexOf('\r\n')
  const lf = value.indexOf('\n')
  return crlf >= 0 && (lf < 0 || crlf <= lf) ? '\r\n' : '\n'
}

function normalizeLocale(locale) {
  return typeof locale === 'string' && locale.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

/**
 * 返回 CodeMirror 查找/替换面板的中英文短语。
 * @param {string} locale 语言代码（zh* 使用中文）。
 * @returns {Record<string, string>} 短语表。
 */
export function languagePhrases(locale) {
  return { ...PHRASES[normalizeLocale(locale)] }
}

/**
 * 按扩展名懒加载语言支持；同一分片只请求一次，失败后可重试。
 * 加载失败返回纯文本降级信息，不抛出，以免阻塞文件打开。
 * @param {string} filePath 文件路径。
 * @param {(specifier: string) => Promise<any>} loadChunk 动态分片加载函数。
 * @param {Map<string, Promise<any>>} [cache] 语言支持缓存。
 * @returns {Promise<{ support: any, languageLabel: string, languageError: string | null }>} 语言支持结果。
 */
export async function loadLanguageSupport(filePath, loadChunk, cache = new Map()) {
  const route = languageRouteForPath(filePath)
  if (route === null) {
    return { support: null, languageLabel: 'Plain text', languageError: null }
  }
  const moduleKey = `module:${route.chunk}`
  let modulePromise = cache.get(moduleKey)
  if (modulePromise === undefined) {
    modulePromise = Promise.resolve().then(() => loadChunk(route.chunk))
    cache.set(moduleKey, modulePromise)
    modulePromise.catch(() => {
      if (cache.get(moduleKey) === modulePromise) cache.delete(moduleKey)
    })
  }
  const cacheKey = `${route.chunk}:${route.variant}`
  let pending = cache.get(cacheKey)
  if (pending === undefined) {
    pending = modulePromise.then(chunk => {
      if (typeof chunk?.createLanguage !== 'function') {
        throw new Error(`语言分片格式错误：${route.chunk}`)
      }
      return chunk.createLanguage(route.variant)
    })
    cache.set(cacheKey, pending)
  }
  try {
    const support = await pending
    return { support, languageLabel: route.label, languageError: null }
  } catch (error) {
    cache.delete(cacheKey)
    return {
      support: null,
      languageLabel: 'Plain text',
      languageError: error instanceof Error ? error.message : String(error),
    }
  }
}

// ---------------------------------------------------------------- 主题

function buildTheme(dark) {
  return EditorView.theme({
    '&': {
      height: '100%',
      backgroundColor: 'var(--dck-surface)',
      color: 'var(--dck-text)',
      fontSize: '12.5px',
    },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
      fontFamily: 'var(--dck-mono)',
      lineHeight: '1.6',
      overflow: 'auto',
      scrollbarWidth: 'thin',
      scrollbarColor: 'var(--dck-scroll-thumb) transparent',
    },
    '.cm-scroller::-webkit-scrollbar': { width: '6px', height: '6px' },
    '.cm-scroller::-webkit-scrollbar-track': { background: 'transparent' },
    '.cm-scroller::-webkit-scrollbar-thumb': {
      border: 'none',
      borderRadius: '999px',
      backgroundColor: 'var(--dck-scroll-thumb)',
    },
    '.cm-scroller::-webkit-scrollbar-thumb:hover': {
      backgroundColor: 'var(--dck-scroll-thumb-hover)',
    },
    '.cm-content': { padding: '10px 0 36px', caretColor: 'var(--dck-text)' },
    '.cm-line': { padding: '0 14px 0 8px' },
    '.cm-gutters': {
      backgroundColor: 'var(--dck-surface)',
      color: 'var(--dck-faint)',
      border: 'none',
      paddingRight: '6px',
    },
    '.cm-lineNumbers .cm-gutterElement': {
      padding: '0 8px 0 12px',
      minWidth: '38px',
      color: 'var(--dck-faint)',
      fontSize: '11px',
      lineHeight: '1.6',
      fontVariantNumeric: 'tabular-nums',
    },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--dck-text)' },
    '.cm-foldGutter .cm-gutterElement': {
      padding: '0 3px 0 0',
      color: 'var(--dck-faint)',
      cursor: 'pointer',
    },
    '.cm-foldGutter .cm-gutterElement:hover': { color: 'var(--dck-dim)' },
    '.cm-foldPlaceholder': {
      margin: '0 2px',
      padding: '0 4px',
      border: '1px solid var(--dck-border)',
      borderRadius: '4px',
      backgroundColor: 'var(--dck-surface-2)',
      color: 'var(--dck-dim)',
    },
    '.cm-activeLine': { backgroundColor: 'var(--dck-active-line)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--dck-text)' },
    '.cm-selectionBackground': {
      backgroundColor: 'var(--dsw-alias-bg-multi-select, rgba(59,130,246,.2))',
    },
    '&.cm-focused .cm-selectionBackground': {
      backgroundColor: 'var(--dsw-alias-bg-multi-select, rgba(59,130,246,.2))',
    },
    '.cm-content ::selection': {
      backgroundColor: 'var(--dsw-alias-bg-multi-select, rgba(59,130,246,.2))',
    },
    '.cm-matchingBracket': {
      backgroundColor: 'var(--dsw-alias-bg-multi-select, rgba(59,130,246,.18))',
      outline: '1px solid var(--dck-border-strong)',
    },
    '.cm-nonmatchingBracket': { color: 'var(--dck-danger)' },
    '.cm-searchMatch': {
      backgroundColor: 'light-dark(rgba(234,179,8,.32), rgba(234,179,8,.24))',
      outline: '1px solid light-dark(rgba(180,83,9,.45), rgba(250,204,21,.45))',
      borderRadius: '2px',
    },
    '.cm-searchMatch.cm-searchMatch-selected': {
      backgroundColor: 'light-dark(rgba(249,115,22,.38), rgba(249,115,22,.45))',
    },
    '.cm-selectionMatch': {
      backgroundColor: 'var(--dsw-alias-bg-multi-select, rgba(59,130,246,.16))',
    },
    '.cm-selectionMatch-main': {
      backgroundColor: 'var(--dsw-alias-bg-multi-select, rgba(59,130,246,.24))',
    },
    '.dck-blame-ghost': {
      marginLeft: '2.5em',
      color: 'var(--dck-faint)',
      opacity: '0.68',
      fontSize: '11.5px',
      fontStyle: 'normal',
      userSelect: 'none',
      pointerEvents: 'auto',
      whiteSpace: 'nowrap',
    },
    '.dck-blame-ghost-hoverable': {
      cursor: 'pointer',
    },
    '.dck-blame-ghost-hoverable:hover': {
      opacity: '1',
      textDecoration: 'underline',
      textDecorationStyle: 'dotted',
    },
    '.cm-panels': {
      backgroundColor: 'var(--dck-surface-2)',
      color: 'var(--dck-text)',
      fontFamily: 'inherit',
      borderColor: 'var(--dck-border)',
    },
    '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--dck-border)' },
    '.cm-panel.cm-search': {
      position: 'relative',
      padding: '6px 28px 6px 10px',
      fontFamily: 'inherit',
      fontSize: '12px',
      lineHeight: '1.5',
    },
    '.cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label': {
      fontFamily: 'inherit',
      fontSize: '12px',
    },
    '.cm-textfield': {
      height: '26px',
      boxSizing: 'border-box',
      padding: '0 8px',
      border: '1px solid var(--dck-border-strong)',
      borderRadius: '6px',
      backgroundColor: 'var(--dck-surface)',
      color: 'var(--dck-text)',
      outline: 'none',
      fontFamily: 'var(--dck-mono)',
      fontSize: '12px',
    },
    '.cm-textfield:focus': { borderColor: 'var(--dck-accent)' },
    '.cm-button': {
      height: '26px',
      padding: '0 10px',
      border: '1px solid var(--dck-border-strong)',
      borderRadius: '6px',
      backgroundImage: 'none',
      backgroundColor: 'var(--dck-surface)',
      color: 'var(--dck-text)',
      fontSize: '12px',
      cursor: 'pointer',
    },
    '.cm-button:hover': { backgroundColor: 'var(--dck-hover)' },
    '.cm-panel.cm-search label': { color: 'var(--dck-dim)', whiteSpace: 'nowrap' },
    '.cm-panel.cm-search [name=close]': {
      position: 'absolute',
      top: '4px',
      right: '6px',
      padding: '2px 5px',
      border: 'none',
      borderRadius: '4px',
      backgroundColor: 'transparent',
      color: 'var(--dck-dim)',
      fontSize: '16px',
      lineHeight: '1',
      cursor: 'pointer',
    },
    '.cm-panel.cm-search [name=close]:hover': {
      backgroundColor: 'var(--dck-hover)',
      color: 'var(--dck-text)',
    },
  }, { dark: Boolean(dark) })
}

const lightTheme = buildTheme(false)
const darkTheme = buildTheme(true)

function detectDarkMode() {
  try {
    if (typeof document !== 'undefined') {
      const root = document.documentElement
      const attr = root?.getAttribute?.('data-theme') || root?.getAttribute?.('data-color-scheme')
      if (attr === 'dark') return true
      if (attr === 'light') return false
      if (root?.classList?.contains?.('dark')) return true
      if (root?.classList?.contains?.('light')) return false
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches
    }
  } catch {
    // 忽略探测异常。
  }
  return false
}

const highlightStyle = HighlightStyle.define([
  { tag: [t.controlKeyword], color: 'var(--dck-syn-control)' },
  { tag: [t.keyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword, t.modifier, t.self], color: 'var(--dck-syn-keyword)' },
  { tag: [t.string, t.character, t.attributeValue, t.docString, t.quote], color: 'var(--dck-syn-string)' },
  { tag: [t.regexp], color: 'var(--dck-syn-regexp)' },
  { tag: [t.escape], color: 'var(--dck-syn-control)' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--dck-syn-comment)', fontStyle: 'italic' },
  { tag: [t.number, t.integer, t.float, t.bool, t.null, t.atom, t.unit], color: 'var(--dck-syn-number)' },
  { tag: [t.variableName, t.definition(t.variableName), t.special(t.variableName), t.labelName], color: 'var(--dck-syn-variable)' },
  { tag: [t.propertyName, t.definition(t.propertyName)], color: 'var(--dck-syn-property)' },
  { tag: [t.attributeName], color: 'var(--dck-syn-attribute)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName))], color: 'var(--dck-syn-function)' },
  { tag: [t.typeName, t.className, t.namespace, t.constant(t.typeName)], color: 'var(--dck-syn-type)' },
  { tag: [t.standard(t.typeName), t.standard(t.variableName)], color: 'var(--dck-syn-type)' },
  { tag: [t.tagName, t.angleBracket], color: 'var(--dck-syn-tag)' },
  {
    tag: [
      t.operator, t.derefOperator, t.arithmeticOperator, t.logicOperator, t.bitwiseOperator,
      t.compareOperator, t.updateOperator, t.definitionOperator, t.typeOperator, t.controlOperator,
      t.punctuation, t.separator, t.bracket, t.brace, t.paren, t.squareBracket,
    ],
    color: 'var(--dck-syn-operator)',
  },
  { tag: [t.meta, t.annotation, t.processingInstruction, t.documentMeta, t.macroName], color: 'var(--dck-syn-meta)' },
  { tag: [t.heading, t.heading1, t.heading2, t.heading3, t.heading4, t.heading5, t.heading6], color: 'var(--dck-syn-heading)', fontWeight: '600' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '600' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.link, t.url], color: 'var(--dck-syn-link)', textDecoration: 'underline' },
  { tag: t.inserted, color: 'var(--dck-syn-inserted)' },
  { tag: t.deleted, color: 'var(--dck-syn-deleted)' },
  { tag: t.invalid, color: 'var(--dck-syn-invalid)' },
  { tag: t.contentSeparator, color: 'var(--dck-syn-meta)' },
  { tag: t.monospace, fontFamily: 'var(--dck-mono)' },
])

function openReplacePanel(view) {
  const opened = openSearchPanel(view)
  if (!opened) return false
  const field = view.dom.querySelector('.cm-search input[name="replace"]')
  if (field !== null && typeof field.focus === 'function') {
    field.focus()
    if (typeof field.select === 'function') field.select()
  }
  return true
}

/**
 * 每个 Tab 只有一个 EditorView；切换 Tab 时销毁旧 View，仅保留 EditorState、
 * 滚动位置与未保存草稿，从而限制 DOM/布局开销。
 */
class EditorWorkspace {
  constructor(options = {}) {
    this.loadChunk = options.loadChunk
    this.getLocale = typeof options.getLocale === 'function' ? options.getLocale : () => 'en'
    this.onDirtyChange = typeof options.onDirtyChange === 'function' ? options.onDirtyChange : () => {}
    this.onCursorLineChange = typeof options.onCursorLineChange === 'function' ? options.onCursorLineChange : () => {}
    this.onBlameHover = typeof options.onBlameHover === 'function' ? options.onBlameHover : null
    this.onBlameHoverLeave = typeof options.onBlameHoverLeave === 'function' ? options.onBlameHoverLeave : null
    this.onSelectionChange = typeof options.onSelectionChange === 'function' ? options.onSelectionChange : null
    this.onAddToChatShortcut = typeof options.onAddToChatShortcut === 'function' ? options.onAddToChatShortcut : null
    this.onTabEvicted = typeof options.onTabEvicted === 'function' ? options.onTabEvicted : null
    this.maxCleanTabStates = Number.isInteger(options.maxCleanTabStates) && options.maxCleanTabStates >= 1
      ? options.maxCleanTabStates
      : 3
    this.createView = typeof options.createView === 'function' ? options.createView : config => new EditorView(config)
    this.highlightDurationMs = Number.isFinite(options.highlightDurationMs) && options.highlightDurationMs >= 0
      ? options.highlightDurationMs
      : 2800
    this.tabs = new Map()
    this.tabsByStableKey = new Map()
    this.accessOrder = []
    this.scrollCleanup = null
    this.tabSequence = 0
    this.view = null
    this.activeId = null
    this.languageCache = new Map()
    this.phrasesCompartment = new Compartment()
    this.languageCompartment = new Compartment()
    this.themeCompartment = new Compartment()
    this.contentAttributesCompartment = new Compartment()
    this.darkMode = typeof options.darkMode === 'boolean' ? options.darkMode : detectDarkMode()
    this.locale = normalizeLocale(this.getLocale())
  }

  getPhrases() {
    return languagePhrases(this.locale)
  }

  tabInfo(tab) {
    return {
      languageLabel: tab.languageLabel,
      languageError: tab.languageError,
      large: tab.large,
      readOnly: tab.readOnly === true,
    }
  }

  isLineDirty(tab, lineNumber) {
    if (!tab.dirty || tab.readOnly === true) return false
    if (tab.savedDoc === null || tab.savedDoc === undefined) return true
    const state = this.currentState(tab)
    if (lineNumber < 1 || lineNumber > state.doc.lines) return false
    if (lineNumber > tab.savedDoc.lines) return true
    if (state.doc.lines !== tab.savedDoc.lines) {
      const currentText = state.doc.line(lineNumber).text
      const savedText = tab.savedDoc.line(lineNumber).text
      return currentText !== savedText
    }
    return state.doc.line(lineNumber).text !== tab.savedDoc.line(lineNumber).text
  }

  emitCursorLine(tab, force = false) {
    if (tab.readOnly === true || tab.large === true) return
    const state = this.currentState(tab)
    const line = state.doc.lineAt(state.selection.main.head).number
    const lineDirty = this.isLineDirty(tab, line)
    if (!force && tab.lastCursorLine === line && tab.lastCursorLineDirty === lineDirty) return
    tab.lastCursorLine = line
    tab.lastCursorLineDirty = lineDirty
    this.onCursorLineChange({
      id: tab.id,
      line,
      lineDirty,
      docDirty: tab.dirty,
      readOnly: tab.readOnly === true,
    })
  }

  touchTabAccess(id) {
    const idx = this.accessOrder.indexOf(id)
    if (idx >= 0) this.accessOrder.splice(idx, 1)
    this.accessOrder.push(id)
  }

  evictOverflowCleanTabs() {
    const cleanUnmounted = this.accessOrder.filter(id => {
      const tab = this.tabs.get(id)
      return tab !== undefined && !tab.dirty && (tab.view === null || tab.view === undefined) && id !== this.activeId
    })
    while (cleanUnmounted.length > this.maxCleanTabStates) {
      const victimId = cleanUnmounted.shift()
      if (victimId === undefined) break
      const victim = this.tabs.get(victimId)
      if (victim === undefined) continue
      const cursor = this.getCursorPosition(victimId)
      this.closeTab(victimId)
      this.onTabEvicted?.(victimId, cursor)
    }
  }

  computeSelectionRange(state) {
    const sel = state.selection.main
    if (sel.empty) return { hasSelection: false, fromLine: state.doc.lineAt(sel.head).number, toLine: state.doc.lineAt(sel.head).number }
    const fromLine = state.doc.lineAt(sel.from).number
    const endLineObj = state.doc.lineAt(sel.to)
    // 整行选中包含末尾换行符时，终点落在下一行第 0 列，收回到上一行以得到准确行号范围。
    const effectiveTo = sel.to > sel.from && sel.to === endLineObj.from ? sel.to - 1 : sel.to
    const toLine = Math.max(fromLine, state.doc.lineAt(effectiveTo).number)
    return { hasSelection: true, fromLine, toLine }
  }

  emitSelection(tab) {
    if (this.onSelectionChange === null) return
    const view = tab.view
    if (view === null || view === undefined || view.hasFocus === false) {
      this.onSelectionChange({ id: tab.id, empty: true, rect: null })
      return
    }
    const state = view.state
    const range = this.computeSelectionRange(state)
    if (!range.hasSelection) {
      this.onSelectionChange({ id: tab.id, empty: true, rect: null })
      return
    }
    let rect = null
    try {
      const coords = view.coordsAtPos?.(state.selection.main.to) ?? view.coordsAtPos?.(state.selection.main.from)
      if (coords !== null && coords !== undefined) {
        rect = { left: coords.left, top: coords.top, right: coords.right, bottom: coords.bottom }
      }
    } catch {
      rect = null
    }
    const sel = state.selection.main
    const selLen = sel.to - sel.from
    const selText = selLen > 0 && selLen <= 10 * 1024 ? state.sliceDoc(sel.from, sel.to) : null
    this.onSelectionChange({
      id: tab.id,
      empty: false,
      fromLine: range.fromLine,
      toLine: range.toLine,
      text: selText,
      tooLong: selLen > 10 * 1024,
      rect,
    })
  }

  replaceSelectionText(id, replacement, { wholeDocument = false } = {}) {
    const tab = this.tabs.get(id)
    if (tab === undefined || tab.readOnly === true || typeof replacement !== 'string') return false
    const state = this.currentState(tab)
    const sel = state.selection.main
    const useWhole = wholeDocument === true || sel.empty
    const from = useWhole ? 0 : sel.from
    const to = useWhole ? state.doc.length : sel.to
    const spec = {
      changes: { from, to, insert: replacement },
      selection: { anchor: from, head: from + replacement.length },
      userEvent: 'input',
    }
    if (tab.view !== null && tab.view !== undefined && typeof tab.view.dispatch === 'function') {
      tab.view.dispatch(spec)
      if (typeof tab.view.focus === 'function') tab.view.focus()
    } else {
      const tr = state.update(spec)
      this.applyTabUpdate(tab, { state: tr.state, docChanged: tr.docChanged, selectionSet: tr.selectionSet })
    }
    return true
  }

  getSelectionLineRange(id) {
    const tab = this.tabs.get(id)
    if (tab === undefined) return { hasSelection: false, fromLine: 1, toLine: 1 }
    return this.computeSelectionRange(this.currentState(tab))
  }

  getCursorPosition(id) {
    const tab = this.tabs.get(id)
    if (tab === undefined) return { line: 1, scrollTop: 0 }
    const state = this.currentState(tab)
    const line = state.doc.lineAt(state.selection.main.head).number
    const scrollTop = tab.view?.scrollDOM?.scrollTop ?? tab.scroll?.top ?? 0
    return { line, scrollTop: Number.isFinite(scrollTop) && scrollTop >= 0 ? scrollTop : 0 }
  }

  createEditorState({ id: _id, path, doc, large, readOnly = false, languageSupport, stableKey }) {
    const keyBindings = [
      ...defaultKeymap,
      ...historyKeymap,
      ...searchKeymap,
      { key: 'Mod-h', run: openReplacePanel, scope: 'editor search-panel', preventDefault: true },
      {
        key: 'Mod-l',
        run: () => {
          if (this.onAddToChatShortcut !== null && this.activeId !== null) {
            this.onAddToChatShortcut(this.activeId)
            return true
          }
          return false
        },
        preventDefault: true,
      },
    ]
    if (!large && !readOnly) keyBindings.push(...foldKeymap, ...closeBracketsKeymap)
    if (!readOnly) keyBindings.push(indentWithTab)

    const extensions = [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      drawSelection(),
      dropCursor(),
      history(),
      search({ top: true }),
      highlightSelectionMatches(),
      searchMatchHighlightField,
      inlineBlameField,
      EditorState.tabSize.of(4),
      indentUnit.of('    '),
      this.phrasesCompartment.of(EditorState.phrases.of(this.getPhrases())),
      this.contentAttributesCompartment.of(EditorView.contentAttributes.of({
        'aria-label': path || 'Code editor',
        spellcheck: 'false',
        autocapitalize: 'off',
        autocorrect: 'off',
      })),
      EditorView.updateListener.of(update => this.handleUpdateByStableKey(stableKey, update)),
      this.themeCompartment.of(this.darkMode ? darkTheme : lightTheme),
      syntaxHighlighting(highlightStyle),
      keymap.of(keyBindings),
    ]
    if (readOnly) {
      extensions.push(EditorState.readOnly.of(true), EditorView.editable.of(false))
    }
    if (!large) {
      extensions.push(
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        codeFolding(),
        foldGutter(),
        indentationMarkers({
          highlightActiveBlock: false,
          hideFirstIndent: false,
          markerType: 'fullScope',
          thickness: 1,
          colors: {
            light: 'var(--dck-indent-guide)',
            dark: 'var(--dck-indent-guide)',
            activeLight: 'var(--dck-indent-guide-active)',
            activeDark: 'var(--dck-indent-guide-active)',
          },
        }),
      )
    }
    extensions.push(this.languageCompartment.of(languageSupport ?? []))
    return EditorState.create({ doc, extensions })
  }

  async openTab({ id, path, doc, large = false, readOnly = false, initialDirty = false }) {
    const existing = this.tabs.get(id)
    if (existing !== undefined) {
      this.touchTabAccess(id)
      return this.tabInfo(existing)
    }
    if (typeof doc !== 'string') throw new Error('打开编辑器时缺少文件文本')
    let support = null
    let languageLabel = 'Plain text'
    let languageError = null
    if (!large) {
      const language = await loadLanguageSupport(path, this.loadChunk, this.languageCache)
      support = language.support
      languageLabel = language.languageLabel
      languageError = language.languageError
    }
    const stableKey = `${id}\u0000${this.tabSequence += 1}`
    const state = this.createEditorState({ id, path, doc, large, readOnly: Boolean(readOnly), languageSupport: support, stableKey })
    const tab = {
      id,
      stableKey,
      path,
      state,
      savedDoc: initialDirty === true ? null : state.doc,
      dirty: Boolean(initialDirty) && !readOnly,
      readOnly: Boolean(readOnly),
      lastCursorLine: null,
      lastCursorLineDirty: false,
      scroll: { left: 0, top: 0 },
      view: null,
      pendingRevealLine: null,
      highlightToken: 0,
      highlightTimer: null,
      large: Boolean(large),
      languageLabel,
      languageError,
      eol: detectLineSeparator(doc),
    }
    this.tabs.set(id, tab)
    this.tabsByStableKey.set(stableKey, tab)
    this.touchTabAccess(id)
    this.evictOverflowCleanTabs()
    return this.tabInfo(tab)
  }

  applyTabUpdate(tab, update) {
    tab.state = update.state
    if (update.docChanged) {
      const nextDirty = tab.savedDoc === null ? true : !tab.state.doc.eq(tab.savedDoc)
      if (nextDirty !== tab.dirty) {
        tab.dirty = nextDirty
        this.onDirtyChange(tab.id, nextDirty)
      }
    }
    if (update.selectionSet || update.docChanged) {
      this.emitCursorLine(tab, false)
    }
    if (update.selectionSet || update.focusChanged || update.docChanged) {
      this.emitSelection(tab)
    }
  }

  handleUpdateByStableKey(stableKey, update) {
    const tab = this.tabsByStableKey.get(stableKey)
    if (tab === undefined) return
    this.applyTabUpdate(tab, update)
  }

  handleUpdate(id, update) {
    const tab = this.tabs.get(id)
    if (tab === undefined) return
    this.applyTabUpdate(tab, update)
  }

  currentState(tab) {
    return tab.view !== null && tab.view !== undefined ? tab.view.state : tab.state
  }

  mount(id, host) {
    const tab = this.tabs.get(id)
    if (tab === undefined) throw new Error('编辑器标签不存在')
    if (this.view !== null) this.unmount(this.activeId)
    const view = this.createView({ state: tab.state, parent: host })
    tab.view = view
    this.view = view
    this.activeId = id
    this.touchTabAccess(id)
    this.evictOverflowCleanTabs()
    const scroller = view.scrollDOM
    if (scroller !== undefined && scroller !== null) {
      scroller.scrollTop = tab.scroll.top
      scroller.scrollLeft = tab.scroll.left
      if (typeof scroller.addEventListener === 'function') {
        const onScroll = () => {
          this.onSelectionChange?.({ id: tab.id, empty: true, rect: null })
        }
        scroller.addEventListener('scroll', onScroll, { passive: true })
        this.scrollCleanup = () => {
          scroller.removeEventListener?.('scroll', onScroll)
        }
      }
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (this.view === view && tab.view === view && tab.scroll.top > 0) {
            scroller.scrollTop = tab.scroll.top
            scroller.scrollLeft = tab.scroll.left
          }
        })
      }
    }
    if (tab.pendingRevealLine !== null && tab.pendingRevealLine !== undefined) {
      const lineNumber = Math.min(tab.state.doc.lines, Math.max(1, tab.pendingRevealLine))
      const position = tab.state.doc.line(lineNumber).from
      if (typeof view.dispatch === 'function') {
        view.dispatch({ effects: EditorView.scrollIntoView(position, { y: 'center' }) })
      }
      tab.pendingRevealLine = null
    }
    this.emitCursorLine(tab, true)
    return view
  }

  setBlameDecoration(id, payload) {
    const tab = this.tabs.get(id)
    if (tab === undefined) return false
    const state = this.currentState(tab)
    let decoration = Decoration.none
    if (payload !== null && payload !== undefined && typeof payload.text === 'string' && payload.text.length > 0) {
      const lineNum = Number(payload.line)
      if (!Number.isInteger(lineNum) || lineNum < 1 || lineNum > state.doc.lines) return false
      const lineObj = state.doc.line(lineNum)
      const widget = new BlameWidget(
        payload.text,
        lineNum,
        payload.data ?? null,
        tab.id,
        this.onBlameHover,
        this.onBlameHoverLeave,
      )
      decoration = Decoration.set([Decoration.widget({ widget, side: 1 }).range(lineObj.to)])
    }
    const effect = setInlineBlame.of(decoration)
    if (tab.view !== null && tab.view !== undefined) tab.view.dispatch({ effects: effect })
    else tab.state = tab.state.update({ effects: effect }).state
    return true
  }

  clearAllBlameDecorations() {
    for (const tab of this.tabs.values()) {
      const effect = setInlineBlame.of(Decoration.none)
      if (tab.view !== null && tab.view !== undefined) tab.view.dispatch({ effects: effect })
      else tab.state = tab.state.update({ effects: effect }).state
    }
  }

  unmount(id) {
    if (id === null || id === undefined) return
    const tab = this.tabs.get(id)
    if (tab === undefined || tab.view === null || tab.view === undefined) return
    if (this.scrollCleanup !== null) {
      this.scrollCleanup()
      this.scrollCleanup = null
    }
    this.onSelectionChange?.({ id, empty: true, rect: null })
    const view = tab.view
    const scroller = view.scrollDOM
    if (scroller !== undefined && scroller !== null) {
      tab.scroll = { left: scroller.scrollLeft || 0, top: scroller.scrollTop || 0 }
    }
    tab.state = view.state
    tab.view = null
    view.destroy()
    if (this.view === view) {
      this.view = null
      this.activeId = null
    }
  }

  getSnapshot(id) {
    const tab = this.tabs.get(id)
    if (tab === undefined) return null
    return this.currentState(tab).doc
  }

  getText(id) {
    const tab = this.tabs.get(id)
    if (tab === undefined) return null
    const text = this.currentState(tab).doc.toString()
    return tab.eol === '\r\n' ? text.replace(/\n/gu, '\r\n') : text
  }

  getRawText(id) {
    const tab = this.tabs.get(id)
    if (tab === undefined) return null
    return this.currentState(tab).doc.toString()
  }

  getSelectedText(id) {
    const tab = this.tabs.get(id)
    if (tab === undefined) return ''
    const state = this.currentState(tab)
    const selection = state.selection.main
    return selection.empty ? '' : state.sliceDoc(selection.from, selection.to)
  }

  setText(id, text) {
    const tab = this.tabs.get(id)
    if (tab === undefined || typeof text !== 'string') return false
    const state = this.currentState(tab)
    const transaction = state.update({
      changes: { from: 0, to: state.doc.length, insert: text },
    })
    if (tab.view !== null && tab.view !== undefined) {
      tab.view.dispatch(transaction)
      this.handleUpdate(id, { state: tab.view.state, docChanged: true })
    } else {
      tab.state = transaction.state
      this.handleUpdate(id, { state: tab.state, docChanged: true })
    }
    return true
  }

  getStats() {
    return { openTabs: this.tabs.size, mountedViews: this.view === null ? 0 : 1 }
  }

  markSaved(id, snapshot) {
    const tab = this.tabs.get(id)
    if (tab === undefined) return
    tab.savedDoc = snapshot ?? this.currentState(tab).doc
    const nextDirty = !tab.state.doc.eq(tab.savedDoc)
    if (nextDirty !== tab.dirty) {
      tab.dirty = nextDirty
      this.onDirtyChange(id, nextDirty)
    }
    this.emitCursorLine(tab, true)
  }

  closeTab(id) {
    const tab = this.tabs.get(id)
    if (tab === undefined) return
    if (tab.highlightTimer !== null) {
      clearTimeout(tab.highlightTimer)
      tab.highlightTimer = null
    }
    tab.highlightToken += 1
    if (tab.view !== null && tab.view !== undefined) this.unmount(id)
    this.tabs.delete(id)
    this.tabsByStableKey.delete(tab.stableKey)
    const idx = this.accessOrder.indexOf(id)
    if (idx >= 0) this.accessOrder.splice(idx, 1)
  }

  /**
   * 重命名标签而不重建 EditorState：迁移 id、更新路径并重新加载语言扩展，
   * 保留草稿、撤销历史、选区与滚动位置。
   */
  async renameTab(oldId, newId, newPath) {
    const tab = this.tabs.get(oldId)
    if (tab === undefined) return null
    if (newId !== oldId && this.tabs.has(newId)) return null
    let language = { support: null, languageLabel: 'Plain text', languageError: null }
    if (!tab.large) language = await loadLanguageSupport(newPath, this.loadChunk, this.languageCache)
    if (this.tabsByStableKey.get(tab.stableKey) !== tab) return null
    if (newId !== oldId && this.tabs.has(newId)) return null
    if (newId !== oldId) {
      this.tabs.delete(oldId)
      this.tabs.set(newId, tab)
      if (this.activeId === oldId) this.activeId = newId
    }
    tab.id = newId
    tab.path = newPath
    tab.languageLabel = language.languageLabel
    tab.languageError = language.languageError
    const effects = [
      this.languageCompartment.reconfigure(language.support ?? []),
      this.contentAttributesCompartment.reconfigure(EditorView.contentAttributes.of({
        'aria-label': newPath || 'Code editor',
        spellcheck: 'false',
        autocapitalize: 'off',
        autocorrect: 'off',
      })),
    ]
    if (tab.view !== null && tab.view !== undefined) tab.view.dispatch({ effects })
    else tab.state = tab.state.update({ effects }).state
    return this.tabInfo(tab)
  }

  setLocale(locale) {
    const next = normalizeLocale(locale)
    if (next === this.locale) return
    this.locale = next
    for (const tab of this.tabs.values()) {
      const effect = this.phrasesCompartment.reconfigure(EditorState.phrases.of(this.getPhrases()))
      if (tab.view !== null && tab.view !== undefined) tab.view.dispatch({ effects: effect })
      else tab.state = tab.state.update({ effects: effect }).state
    }
  }

  setDarkMode(isDark) {
    const next = Boolean(isDark)
    if (next === this.darkMode) return
    this.darkMode = next
    for (const tab of this.tabs.values()) {
      const effect = this.themeCompartment.reconfigure(next ? darkTheme : lightTheme)
      if (tab.view !== null && tab.view !== undefined) tab.view.dispatch({ effects: effect })
      else tab.state = tab.state.update({ effects: effect }).state
    }
  }

  focus(id) {
    const tab = this.tabs.get(id)
    if (tab?.view !== null && tab?.view !== undefined && typeof tab.view.focus === 'function') {
      tab.view.focus()
      return true
    }
    return false
  }

  /**
   * 将光标移到指定 1-based 行并滚动到可视区域；活动行高亮会随选区更新。
   * 未挂载时只更新缓存状态，下一次挂载时再执行滚动定位。
   * @param {string} id 标签标识。
   * @param {number} line 行号（从 1 开始，超出范围会夹取）。
   * @returns {boolean} 是否定位成功。
   */
  revealLine(id, line) {
    const tab = this.tabs.get(id)
    if (tab === undefined) return false
    const requested = Number(line)
    if (!Number.isFinite(requested)) return false
    const state = this.currentState(tab)
    const lineNumber = Math.min(state.doc.lines, Math.max(1, Math.trunc(requested)))
    const position = state.doc.line(lineNumber).from
    const transaction = state.update({
      selection: { anchor: position },
      effects: EditorView.scrollIntoView(position, { y: 'center' }),
    })
    if (tab.view !== null && tab.view !== undefined) {
      tab.view.dispatch(transaction)
      tab.pendingRevealLine = null
      if (typeof tab.view.focus === 'function') tab.view.focus()
    } else {
      tab.state = tab.state.update({ selection: { anchor: position } }).state
      tab.pendingRevealLine = lineNumber
    }
    return true
  }

  /**
   * 定位到指定行并把 UTF-16 列范围临时高亮；挂载时聚焦编辑器，高亮在短时间后自动清除。
   * @param {string} id 标签标识。
   * @param {number} line 1-based 行号。
   * @param {number} start 行内起始列偏移（0-based UTF-16）。
   * @param {number} end 行内结束列偏移（不含）。
   * @returns {boolean} 是否成功定位。
   */
  highlightMatch(id, line, start, end) {
    const tab = this.tabs.get(id)
    if (tab === undefined) return false
    const state = this.currentState(tab)
    const requestedLine = Number(line)
    if (!Number.isFinite(requestedLine) || requestedLine < 1) return false
    const lineNumber = Math.min(state.doc.lines, Math.trunc(requestedLine))
    const lineObject = state.doc.line(lineNumber)
    const from = Math.min(lineObject.to, Math.max(lineObject.from, lineObject.from + (Number.isFinite(Number(start)) ? Math.trunc(Number(start)) : 0)))
    const to = Math.min(lineObject.to, Math.max(from, lineObject.from + (Number.isFinite(Number(end)) ? Math.trunc(Number(end)) : 0)))
    const decoration = to > from
      ? Decoration.set([Decoration.mark({ class: 'dck-search-match-temp' }).range(from, to)], true)
      : Decoration.none
    const selection = to > from ? { anchor: from, head: to } : { anchor: from }
    if (tab.view !== null && tab.view !== undefined) {
      tab.view.dispatch({
        selection,
        effects: [
          setSearchMatchHighlights.of(decoration),
          EditorView.scrollIntoView(from, { y: 'center' }),
        ],
      })
      tab.pendingRevealLine = null
      if (typeof tab.view.focus === 'function') tab.view.focus()
    } else {
      tab.state = tab.state.update({
        selection,
        effects: setSearchMatchHighlights.of(decoration),
      }).state
      tab.pendingRevealLine = lineNumber
    }
    if (tab.highlightTimer !== null) {
      clearTimeout(tab.highlightTimer)
      tab.highlightTimer = null
    }
    const token = tab.highlightToken + 1
    tab.highlightToken = token
    if (this.highlightDurationMs > 0) {
      const timer = setTimeout(() => {
        if (tab.highlightToken !== token) return
        tab.highlightTimer = null
        const clear = setSearchMatchHighlights.of(Decoration.none)
        if (tab.view !== null && tab.view !== undefined) tab.view.dispatch({ effects: clear })
        else tab.state = tab.state.update({ effects: clear }).state
      }, this.highlightDurationMs)
      timer.unref?.()
      tab.highlightTimer = timer
    }
    return true
  }

  dispose() {
    if (this.view !== null) this.unmount(this.activeId)
    if (this.scrollCleanup !== null) {
      this.scrollCleanup()
      this.scrollCleanup = null
    }
    for (const tab of this.tabs.values()) {
      if (tab.highlightTimer !== null) clearTimeout(tab.highlightTimer)
      tab.highlightTimer = null
      tab.highlightToken += 1
    }
    this.tabs.clear()
    this.tabsByStableKey.clear()
    this.accessOrder = []
    this.languageCache.clear()
  }
}

/**
 * 创建编辑器工作区管理器。
 * @param {{ loadChunk: Function, getLocale?: Function, onDirtyChange?: Function, createView?: Function }} options 选项。
 * @returns {EditorWorkspace} 管理器。
 */
export function createEditorWorkspace(options) {
  return new EditorWorkspace(options)
}
