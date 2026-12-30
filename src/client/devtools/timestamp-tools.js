/**
 * Unix 时间戳转换工具：10/13 位自动识别、多行批量互转、本地/UTC ISO/相对时间与快捷预设。
 */

import { assertInputSize } from './json-tools.js'

const TS_10_RE = /^-?\d{10}$/u
const TS_13_RE = /^-?\d{13}$/u
const FLEX_DATE_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:(Z)|([+-]\d{2}:?\d{2}))?)?$/iu

function pad2(n) {
  return String(n).padStart(2, '0')
}

export function formatLocalDateTime(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

export function formatUtcIso(date) {
  return date.toISOString()
}

export function formatRelativeFromMs(targetMs, nowMs = Date.now(), locale = 'zh') {
  const diffSec = Math.round((nowMs - targetMs) / 1000)
  const zh = String(locale).toLowerCase().startsWith('zh')
  const future = diffSec < 0
  const abs = Math.abs(diffSec)
  if (abs < 5) return zh ? '刚刚' : 'just now'
  let unitText
  if (abs < 60) unitText = zh ? `${abs} 秒` : `${abs}s`
  else if (abs < 3600) unitText = zh ? `${Math.floor(abs / 60)} 分钟` : `${Math.floor(abs / 60)}m`
  else if (abs < 86400) unitText = zh ? `${Math.floor(abs / 3600)} 小时` : `${Math.floor(abs / 3600)}h`
  else if (abs < 86400 * 30) unitText = zh ? `${Math.floor(abs / 86400)} 天` : `${Math.floor(abs / 86400)}d`
  else if (abs < 86400 * 365) unitText = zh ? `${Math.floor(abs / (86400 * 30))} 个月` : `${Math.floor(abs / (86400 * 30))}mo`
  else unitText = zh ? `${Math.floor(abs / (86400 * 365))} 年` : `${Math.floor(abs / (86400 * 365))}y`
  return zh ? `${unitText}${future ? '后' : '前'}` : (future ? `in ${unitText}` : `${unitText} ago`)
}

export function getCurrentTimestamps(now = Date.now()) {
  const date = new Date(now)
  return {
    seconds: Math.floor(now / 1000),
    milliseconds: Math.trunc(now),
    local: formatLocalDateTime(date),
    utcIso: formatUtcIso(date),
  }
}

export function parseFlexibleDate(text) {
  const trimmed = String(text ?? '').trim()
  if (trimmed.length === 0) return null
  const m = FLEX_DATE_RE.exec(trimmed)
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

export function convertTimestampLines(input, { locale = 'zh', nowMs = Date.now() } = {}) {
  assertInputSize(input)
  const rawLines = input.split(/\r?\n/u)
  const rows = []
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0) continue
    const unquoted = (trimmed.length >= 2 && ((trimmed[0] === '"' && trimmed[trimmed.length - 1] === '"') || (trimmed[0] === '\'' && trimmed[trimmed.length - 1] === '\'')))
      ? trimmed.slice(1, -1).trim()
      : trimmed
    let ms = null
    let kind = null
    if (TS_10_RE.test(unquoted)) {
      ms = Number(unquoted) * 1000
      kind = 'ts-s'
    } else if (TS_13_RE.test(unquoted)) {
      ms = Number(unquoted)
      kind = 'ts-ms'
    } else {
      const parsed = parseFlexibleDate(unquoted)
      if (parsed !== null) {
        ms = parsed.getTime()
        kind = 'date'
      }
    }
    if (ms === null || !Number.isFinite(ms)) {
      rows.push({ raw: trimmed, kind: 'error', error: `无法识别的时间格式：${trimmed}` })
      continue
    }
    const date = new Date(ms)
    rows.push({
      raw: trimmed,
      kind,
      seconds: Math.floor(ms / 1000),
      milliseconds: Math.trunc(ms),
      local: formatLocalDateTime(date),
      utcIso: formatUtcIso(date),
      relative: formatRelativeFromMs(ms, nowMs, locale),
      error: null,
    })
  }
  const outputText = rows.map(row => {
    if (row.error !== null) return `${row.raw}  ->  ERROR: ${row.error}`
    if (row.kind === 'date') return `${row.raw}  ->  ${row.seconds}s / ${row.milliseconds}ms (${row.utcIso})`
    return `${row.raw}  ->  ${row.local} | ${row.utcIso} (${row.relative})`
  }).join('\n')
  return { rows, outputText }
}

export function getTimestampPreset(presetId, now = Date.now()) {
  const date = new Date(now)
  let target
  if (presetId === 'todayStart') {
    target = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0)
  } else if (presetId === 'yesterdayStart') {
    target = new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1, 0, 0, 0, 0)
  } else if (presetId === 'daysAgo7') {
    target = new Date(now - 7 * 86400 * 1000)
  } else if (presetId === 'daysAgo30') {
    target = new Date(now - 30 * 86400 * 1000)
  } else {
    target = date
  }
  const ms = target.getTime()
  return {
    seconds: Math.floor(ms / 1000),
    milliseconds: Math.trunc(ms),
    local: formatLocalDateTime(target),
    utcIso: formatUtcIso(target),
  }
}
