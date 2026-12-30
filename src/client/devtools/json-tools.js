/**
 * JSON 工具：格式化（2/4 空格）、压缩、去转义/加转义、Unicode 转中文、键排序、
 * 精确行列号错误定位与纯文本语法着色 token 化（零 innerHTML）。
 */

export const MAX_TOOL_INPUT_BYTES = 2 * 1024 * 1024
const MAX_TOKENIZE_CHARS = 256 * 1024
const utf8Encoder = new TextEncoder()

export function byteLengthUtf8(text) {
  return utf8Encoder.encode(String(text ?? '')).byteLength
}

export function assertInputSize(text, limit = MAX_TOOL_INPUT_BYTES) {
  if (typeof text !== 'string') throw new Error('输入必须是文本字符串')
  const bytes = byteLengthUtf8(text)
  if (bytes > limit) {
    const mb = (limit / (1024 * 1024)).toFixed(0)
    throw new Error(`输入体积超出限制（当前 ${(bytes / 1024).toFixed(0)} KB，上限 ${mb} MB）`)
  }
  return text
}

function positionToLineCol(text, offset) {
  const clamped = Math.max(0, Math.min(text.length, Number.isFinite(offset) ? Math.trunc(offset) : 0))
  let line = 1
  let col = 1
  for (let i = 0; i < clamped; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1
      col = 1
    } else {
      col += 1
    }
  }
  return { line, column: col, offset: clamped }
}

export function parseJsonDetailed(text) {
  assertInputSize(text)
  try {
    return { ok: true, value: JSON.parse(text), error: null }
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    let loc = null
    const lineColMatch = /line\s+(\d+)\s+column\s+(\d+)/iu.exec(raw)
    if (lineColMatch) {
      loc = { line: Number(lineColMatch[1]), column: Number(lineColMatch[2]), offset: null }
    } else {
      const posMatch = /position\s+(\d+)/iu.exec(raw)
      if (posMatch) loc = positionToLineCol(text, Number(posMatch[1]))
    }
    const detail = loc !== null ? `${raw}（第 ${loc.line} 行，第 ${loc.column} 列）` : raw
    return {
      ok: false,
      value: undefined,
      error: { message: detail, raw, line: loc?.line ?? null, column: loc?.column ?? null, offset: loc?.offset ?? null },
    }
  }
}

export function sortJsonKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortJsonKeysDeep)
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort((a, b) => (a < b ? -1 : (a > b ? 1 : 0)))) {
      const sortedVal = sortJsonKeysDeep(value[key])
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        Object.defineProperty(out, key, { value: sortedVal, enumerable: true, writable: true, configurable: true })
      } else {
        out[key] = sortedVal
      }
    }
    return out
  }
  return value
}

export function unicodeEscapesToText(input) {
  assertInputSize(input)
  return input.replace(/\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})/gu, (match, braceHex, hex4) => {
    if (braceHex !== undefined) {
      const cp = parseInt(braceHex, 16)
      if (cp <= 0x10ffff) return String.fromCodePoint(cp)
      return match
    }
    return String.fromCharCode(parseInt(hex4, 16))
  })
}

export function formatJson(text, { indent = 2, sortKeys = false, decodeUnicode = false } = {}) {
  const parsed = parseJsonDetailed(text)
  if (!parsed.ok) throw new Error(parsed.error.message)
  const target = sortKeys ? sortJsonKeysDeep(parsed.value) : parsed.value
  const spaces = indent === 4 ? 4 : 2
  const out = JSON.stringify(target, null, spaces)
  return decodeUnicode ? unicodeEscapesToText(out) : out
}

export function minifyJson(text, { sortKeys = false } = {}) {
  const parsed = parseJsonDetailed(text)
  if (!parsed.ok) throw new Error(parsed.error.message)
  const target = sortKeys ? sortJsonKeysDeep(parsed.value) : parsed.value
  return JSON.stringify(target)
}

export function unescapeJson(text) {
  assertInputSize(text)
  const trimmed = text.trim()
  if (trimmed.length >= 2 && trimmed[0] === '"' && trimmed[trimmed.length - 1] === '"') {
    const outer = parseJsonDetailed(trimmed)
    if (outer.ok && typeof outer.value === 'string') {
      const inner = parseJsonDetailed(outer.value)
      return inner.ok ? JSON.stringify(inner.value, null, 2) : outer.value
    }
  }
  const unescaped = text
    .replace(/\\"/gu, '"')
    .replace(/\\\\/gu, '\\')
    .replace(/\\n/gu, '\n')
    .replace(/\\r/gu, '\r')
    .replace(/\\t/gu, '\t')
  const inner = parseJsonDetailed(unescaped)
  return inner.ok ? JSON.stringify(inner.value, null, 2) : unescaped
}

export function escapeJson(text) {
  assertInputSize(text)
  return JSON.stringify(text).slice(1, -1)
}

const JSON_TOKEN_RE = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false)\b|\b(null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}[\],:])|(\s+)|([^\s"{}[\],:]+)/gu

/**
 * 轻量纯文本 JSON 分词，供 React 以 <span> 着色渲染（严禁 innerHTML）。
 * @param {string} text 输出文本。
 * @returns {Array<{ type: string, text: string }>} token 列表。
 */
export function tokenizeJson(text) {
  if (typeof text !== 'string' || text.length === 0) return []
  if (text.length > MAX_TOKENIZE_CHARS) return [{ type: 'plain', text }]
  const tokens = []
  JSON_TOKEN_RE.lastIndex = 0
  let match
  while ((match = JSON_TOKEN_RE.exec(text)) !== null) {
    if (match[1] !== undefined) {
      tokens.push({ type: match[2] !== undefined ? 'key' : 'string', text: match[1] })
      if (match[2] !== undefined) tokens.push({ type: 'punct', text: match[2] })
    } else if (match[3] !== undefined) {
      tokens.push({ type: 'bool', text: match[3] })
    } else if (match[4] !== undefined) {
      tokens.push({ type: 'null', text: match[4] })
    } else if (match[5] !== undefined) {
      tokens.push({ type: 'number', text: match[5] })
    } else if (match[6] !== undefined) {
      tokens.push({ type: 'punct', text: match[6] })
    } else {
      tokens.push({ type: 'plain', text: match[7] ?? match[8] ?? '' })
    }
  }
  return tokens
}
