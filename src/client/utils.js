/**
 * 浏览器端共享常量与基础工具函数。
 */

export const API_PATH = '/dsh-codekit/api'
export const API_HEADER = 'x-dsh-codekit'

export const PREF_WIDTH = 'dsh-codekit.sidebar-width'
export const PREF_SHOW_IGNORED = 'dsh-codekit.show-ignored'
export const PREF_SIDEBAR = 'dsh-codekit.sidebar-visible'
export const PREF_RECENT = 'dsh-codekit.recent-files'
export const PREF_EXTERNAL_EDITOR = 'dsh-codekit.external-editor-pref'
export const PREF_INLINE_BLAME = 'dsh-codekit.inline-blame'
export const PREF_TERMINAL_SHELL = 'dsh-codekit.terminal-shell'
export const PREF_TERMINAL_HEIGHT = 'dsh-codekit.terminal-height'

export const TERMINAL_HEIGHT_MIN = 140
export const TERMINAL_HEIGHT_MAX = 560
export const TERMINAL_HEIGHT_DEFAULT = 240
export const BLAME_DEBOUNCE_MS = 280
export const BLAME_HOVER_DELAY_MS = 300
export const BLAME_MAX_FILE_BYTES = 1024 * 1024

export const SIDEBAR_MIN = 220
export const SIDEBAR_MAX = 560
export const SIDEBAR_DEFAULT = 300
export const TREE_CONCURRENCY = 4
export const RECENT_LIMIT = 50
export const QUICK_DEBOUNCE_MS = 40
export const QUICK_RESULT_LIMIT = 50
export const PATH_INDEX_POLL_MS = 600
export const SEARCH_RESULT_LIMIT = 2000
export const SEARCH_DEBOUNCE_MS = 180
export const SEARCH_FLUSH_MS = 60
export const MAX_FILE_BYTES_FALLBACK = 2 * 1024 * 1024
export const LARGE_FILE_BYTES_FALLBACK = 1024 * 1024

export const EDITOR_PREFERENCES = new Set([
  'auto',
  'configured',
  'vscode',
  'cursor',
  'vscode-insiders',
  'system',
])

export const NON_RETRYABLE_SAVE_ERRORS = new Set([
  'file-changed',
  'file-too-large',
  'version-required',
  'invalid-text',
  'not-a-file',
  'path-not-found',
  'path-not-relative',
  'path-outside-workspace',
  'invalid-path',
  'path-required',
  'permission-denied',
  'body-invalid',
  'body-too-large',
  'method-not-allowed',
  'unsupported-media-type',
  'csrf-rejected',
  'unknown-endpoint',
  'unknown-action',
  'workspace-required',
  'workspace-not-found',
  'workspace-unavailable',
  'symlink-not-supported',
])

const INLINE_INVALID_CHARS = /[<>:"/\\|?*\u0000-\u001f]/u
const INLINE_RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
])

export function storageGet(key) {
  try {
    return typeof window !== 'undefined' && window.localStorage
      ? window.localStorage.getItem(key)
      : null
  } catch {
    return null
  }
}

export function storageSet(key, value) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, String(value))
    }
  } catch {
    // 隐私模式或存储配额受限时不影响当前会话使用。
  }
}

export function normalizeEditorPreference(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  return EDITOR_PREFERENCES.has(text) ? text : 'auto'
}

export function parentPathOf(relativePath) {
  const slash = relativePath.lastIndexOf('/')
  return slash < 0 ? '' : relativePath.slice(0, slash)
}

export function baseNameOf(relativePath) {
  return relativePath.slice(relativePath.lastIndexOf('/') + 1)
}

export function joinRelativePath(parentPath, name) {
  return parentPath === '' ? name : `${parentPath}/${name}`
}

export function absoluteNodePath(workspacePath, relativePath) {
  const root = String(workspacePath ?? '')
  const windows = /^[A-Za-z]:[\\/]/u.test(root) || root.includes('\\')
  const separator = windows ? '\\' : '/'
  const trimmedRoot = root.replace(/[\\/]+$/u, '') || (windows ? root.slice(0, 3) : '/')
  const normalizedRoot = windows ? trimmedRoot.replace(/\//gu, '\\') : trimmedRoot
  if (relativePath === '') return normalizedRoot
  return `${normalizedRoot}${normalizedRoot.endsWith(separator) ? '' : separator}${relativePath.split('/').join(separator)}`
}

function inlineSegmentError(segment) {
  if (segment.length === 0) return 'fileNameEmpty'
  if (segment.length > 255) return 'fileNameTooLong'
  if (segment === '.' || segment === '..') return 'fileNameInvalid'
  if (INLINE_INVALID_CHARS.test(segment)) return 'fileNameInvalid'
  if (/[ .]$/u.test(segment)) return 'fileNameTrailing'
  if (INLINE_RESERVED_NAMES.has(segment.split('.')[0].toUpperCase())) return 'fileNameReserved'
  return null
}

export function validateInlineName(mode, rawValue) {
  const value = String(rawValue ?? '').trim()
  if (value.length === 0) return { value, errorKey: 'fileNameEmpty' }
  if (value.length > 4096) return { value, errorKey: 'fileNameTooLong' }
  if (value.includes('\\')) return { value, errorKey: 'fileNameInvalid' }
  if (mode !== 'newFile' && value.includes('/')) return { value, errorKey: 'fileNameSingleSegment' }
  const segments = value.split('/')
  if (segments.some(segment => segment.length === 0)) return { value, errorKey: 'fileNameInvalid' }
  for (const segment of segments) {
    const errorKey = inlineSegmentError(segment)
    if (errorKey !== null) return { value, errorKey }
  }
  return { value, errorKey: null }
}

export function clampSidebarWidth(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return SIDEBAR_DEFAULT
  return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(numeric)))
}

export function clampTerminalHeight(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return TERMINAL_HEIGHT_DEFAULT
  return Math.min(TERMINAL_HEIGHT_MAX, Math.max(TERMINAL_HEIGHT_MIN, Math.round(numeric)))
}

export function formatRelativeTime(unixSeconds, locale = 'zh') {
  const ts = Number(unixSeconds)
  if (!Number.isFinite(ts) || ts <= 0) return ''
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000 - ts))
  const zh = String(locale).toLowerCase().startsWith('zh')
  if (diffSec < 60) return zh ? '刚刚' : 'just now'
  const minutes = Math.floor(diffSec / 60)
  if (minutes < 60) return zh ? `${minutes} 分钟前` : `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return zh ? `${hours} 小时前` : `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return zh ? `${days} 天前` : `${days}d ago`
  const months = Math.floor(days / 30)
  if (months < 12) return zh ? `${months} 个月前` : `${months}mo ago`
  const years = Math.floor(days / 365)
  return zh ? `${years} 年前` : `${years}y ago`
}

export function formatTimestamp(unixSeconds) {
  const ts = Number(unixSeconds)
  if (!Number.isFinite(ts) || ts <= 0) return ''
  const date = new Date(ts * 1000)
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function nodeKey(workspaceId, relativePath) {
  return JSON.stringify([workspaceId, relativePath])
}

export function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

export function formatBytes(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value < 0) return '—'
  if (value < 1024) return `${Math.round(value)} B`
  const units = ['KB', 'MB', 'GB']
  let amount = value / 1024
  let unit = 0
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024
    unit += 1
  }
  return `${amount >= 10 ? Math.round(amount) : amount.toFixed(1)} ${units[unit]}`
}

export function shortcutLabel(key = 'P') {
  try {
    if (typeof navigator === 'undefined') return `Ctrl ${key}`
    const platform = `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`
    return /Mac|iPhone|iPad|iPod/iu.test(platform) ? `⌘ ${key}` : `Ctrl ${key}`
  } catch {
    return `Ctrl ${key}`
  }
}

export function altShortcutLabel(key = 'P') {
  try {
    if (typeof navigator === 'undefined') return `Alt ${key}`
    const platform = `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`
    return /Mac|iPhone|iPad|iPod/iu.test(platform) ? `⌥ ${key}` : `Alt ${key}`
  } catch {
    return `Alt ${key}`
  }
}

export function localeCodeOf(locale) {
  try {
    const snapshot = locale?.getLocale?.()
    const id = typeof snapshot?.active === 'string' ? snapshot.active : snapshot?.id
    if (typeof id === 'string') return id.toLowerCase().startsWith('zh') ? 'zh' : 'en'
  } catch {
    // 读取 locale 失败时回退英文。
  }
  return 'en'
}

export function detectDarkMode() {
  try {
    if (typeof document !== 'undefined') {
      const body = document.body
      const root = document.documentElement
      if (body?.hasAttribute?.('data-ds-dark-theme')) return true
      const themeSource = root?.getAttribute?.('data-ds-theme-source')
      if (themeSource === 'dark') return true
      if (themeSource === 'light') return false
      if (themeSource === 'system' && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        return window.matchMedia('(prefers-color-scheme: dark)').matches
      }
      const attr = root?.getAttribute?.('data-theme')
        || root?.getAttribute?.('data-color-scheme')
        || body?.getAttribute?.('data-theme')
        || body?.getAttribute?.('data-color-scheme')
      if (attr === 'dark') return true
      if (attr === 'light') return false
      if (root?.classList?.contains?.('dark') || body?.classList?.contains?.('dark')) return true
      if (root?.classList?.contains?.('light') || body?.classList?.contains?.('light')) return false
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches
    }
  } catch {
    // 忽略探测异常。
  }
  return false
}

export function sanitizeRecentFiles(input) {
  const result = []
  const seen = new Set()
  if (!Array.isArray(input)) return result
  for (const item of input) {
    if (item === null || typeof item !== 'object') continue
    if (typeof item.workspaceId !== 'string' || typeof item.relativePath !== 'string' || typeof item.fileName !== 'string') continue
    if (item.workspaceId.length === 0 || item.relativePath.length === 0 || item.fileName.length === 0) continue
    const key = nodeKey(item.workspaceId, item.relativePath)
    if (seen.has(key)) continue
    seen.add(key)
    result.push({
      workspaceId: item.workspaceId,
      relativePath: item.relativePath,
      fileName: item.fileName,
      openedAt: Number.isFinite(item.openedAt) ? item.openedAt : 0,
    })
    if (result.length >= RECENT_LIMIT) break
  }
  return result
}

export function readRecentFiles() {
  const raw = storageGet(PREF_RECENT)
  if (raw === null) return []
  try {
    return sanitizeRecentFiles(JSON.parse(raw))
  } catch {
    return []
  }
}

export function writeRecentFiles(files) {
  storageSet(PREF_RECENT, JSON.stringify(files.map(item => ({
    workspaceId: item.workspaceId,
    relativePath: item.relativePath,
    fileName: item.fileName,
    openedAt: item.openedAt,
  }))))
}

export async function runPool(items, limit, worker) {
  let cursor = 0
  const size = Math.min(Math.max(1, limit), items.length)
  const workers = Array.from({ length: size }, async () => {
    while (true) {
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      await worker(items[index], index)
    }
  })
  await Promise.all(workers)
}

export function createStore(initial) {
  let state = initial
  const listeners = new Set()
  return {
    getState: () => state,
    setState(patch) {
      const next = typeof patch === 'function' ? patch(state) : patch
      if (next === null || next === undefined || Object.keys(next).length === 0) return
      state = { ...state, ...next }
      for (const listener of [...listeners]) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
