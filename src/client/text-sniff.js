/**
 * 极轻文本特征嗅探器（打入 client.panel.js，压缩后 < 1 KiB）。
 * 仅做同步正则/轻量判断，不加载任何重型转换引擎。
 */

export const SNIFF_MAX_BYTES = 10 * 1024
const PASTE_SNIFF_MAX_CHARS = 64 * 1024

const TS_10_RE = /^\d{10}$/u
const TS_13_RE = /^\d{13}$/u
const DATETIME_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:(Z)|([+-]\d{2}:?\d{2}))?)?$/iu
const PHP_RE = /^(?:a:\d+:\{|O:\d+:"[^"]+":\d+:\{|s:\d+:"|C:\d+:")/u
const UNICODE_RE = /\\u(?:\{[0-9a-fA-F]{1,6}\}|[0-9a-fA-F]{4})/u
const URL_PCT_RE = /%[0-9a-fA-F]{2}/gu
const B64_RE = /^[A-Za-z0-9+/_-]+={0,2}$/u
const B64_HINT_RE = /[+/_=-]/u

function pad2(n) {
  return String(n).padStart(2, '0')
}

export function formatLocalDateTime(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

function unwrapQuotes(text) {
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if ((first === '"' && last === '"') || (first === '\'' && last === '\'')) return text.slice(1, -1).trim()
  }
  return text
}

function parseDateMatch(text) {
  const m = DATETIME_RE.exec(text)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const hh = m[4] === undefined ? 0 : Number(m[4])
  const mm = m[5] === undefined ? 0 : Number(m[5])
  const ss = m[6] === undefined ? 0 : Number(m[6])
  const ms = m[7] === undefined ? 0 : Number(m[7].padEnd(3, '0'))
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) return null
  const hasTz = Boolean(m[8] || m[9])
  const pad = (v, n = 2) => String(v).padStart(n, '0')
  let date
  if (hasTz) {
    const tz = m[8] ? 'Z' : (m[9].includes(':') ? m[9] : `${m[9].slice(0, 3)}:${m[9].slice(3)}`)
    const iso = `${pad(y, 4)}-${pad(mo)}-${pad(d)}T${pad(hh)}:${pad(mm)}:${pad(ss)}.${String(ms).padStart(3, '0')}${tz}`
    date = new Date(iso)
    // 校验无日历溢出（例如 2024-02-30T12:00:00Z）
    const offsetMin = m[8] ? 0 : (tz[0] === '-' ? -1 : 1) * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(4, 6)))
    const check = new Date(date.getTime() + offsetMin * 60_000)
    if (!Number.isFinite(date.getTime()) || check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
      return null
    }
  } else {
    date = new Date(y, mo - 1, d, hh, mm, ss, ms)
    if (!Number.isFinite(date.getTime()) || date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) {
      return null
    }
  }
  return date
}

function looksLikeBase64(text) {
  if (text.length < 16 || text.length % 4 === 1) return false
  if (!B64_RE.test(text)) return false
  if (!B64_HINT_RE.test(text) && text.length < 20) return false
  if (typeof atob !== 'function' && typeof Buffer === 'undefined') return false
  try {
    const norm = text.replace(/-/gu, '+').replace(/_/gu, '/')
    const pad = norm.length % 4 === 0 ? norm : norm + '='.repeat(4 - (norm.length % 4))
    let bytes
    if (typeof atob === 'function') {
      const bin = atob(pad)
      bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
    } else {
      bytes = Uint8Array.from(Buffer.from(pad, 'base64'))
    }
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (!decoded || decoded.length === 0) return false
    let printable = 0
    for (let i = 0; i < decoded.length; i += 1) {
      const c = decoded.charCodeAt(i)
      if (c === 9 || c === 10 || c === 13 || c >= 32) printable += 1
    }
    return printable / decoded.length >= 0.85
  } catch {
    return false
  }
}

function sniffCore(rawText, maxChars) {
  if (typeof rawText !== 'string' || rawText.length === 0 || rawText.length > maxChars) return null
  const trimmed = rawText.trim()
  if (trimmed.length === 0) return null
  const unquoted = unwrapQuotes(trimmed)

  if (TS_10_RE.test(unquoted)) {
    const sec = Number(unquoted)
    if (sec >= 0 && sec <= 4102444800) {
      const preview = formatLocalDateTime(new Date(sec * 1000))
      return { kind: 'timestamp', tab: 'timestamp', preview, copyValue: preview, unit: 's' }
    }
  }
  if (TS_13_RE.test(unquoted)) {
    const ms = Number(unquoted)
    if (ms >= 0 && ms <= 4102444800000) {
      const preview = formatLocalDateTime(new Date(ms))
      return { kind: 'timestamp', tab: 'timestamp', preview, copyValue: preview, unit: 'ms' }
    }
  }
  if (unquoted.length <= 35 && DATETIME_RE.test(unquoted) && /[:T]/iu.test(unquoted)) {
    const parsed = parseDateMatch(unquoted)
    if (parsed !== null) {
      const sec = String(Math.floor(parsed.getTime() / 1000))
      return { kind: 'datetime', tab: 'timestamp', preview: sec, copyValue: sec }
    }
  }
  if (PHP_RE.test(unquoted)) {
    return { kind: 'parseable', tab: 'php', labelKey: 'capsuleParse' }
  }
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    if (!trimmed.includes('\n') || trimmed.includes('\\"')) {
      return { kind: 'parseable', tab: 'json', labelKey: 'capsuleParse' }
    }
  }
  if (unquoted.startsWith('{\\"') || unquoted.startsWith('[\\"') || unquoted.startsWith('[{\\"')) {
    return { kind: 'parseable', tab: 'json', labelKey: 'capsuleParse' }
  }
  if (UNICODE_RE.test(trimmed)) {
    return { kind: 'parseable', tab: 'codec', subMode: 'unicode', labelKey: 'capsuleParse' }
  }
  const pctMatches = trimmed.match(URL_PCT_RE)
  if (pctMatches !== null && pctMatches.length >= 2) {
    return { kind: 'parseable', tab: 'codec', subMode: 'url', labelKey: 'capsuleParse' }
  }
  if (looksLikeBase64(unquoted)) {
    return { kind: 'parseable', tab: 'codec', subMode: 'base64', labelKey: 'capsuleParse' }
  }
  return null
}

export function sniffSelectionText(rawText) {
  return sniffCore(rawText, SNIFF_MAX_BYTES)
}

export function detectPasteRoute(rawText) {
  if (typeof rawText !== 'string' || rawText.length === 0) return null
  const sample = rawText.length > PASTE_SNIFF_MAX_CHARS ? rawText.slice(0, PASTE_SNIFF_MAX_CHARS) : rawText
  return sniffCore(sample, PASTE_SNIFF_MAX_CHARS)
}
