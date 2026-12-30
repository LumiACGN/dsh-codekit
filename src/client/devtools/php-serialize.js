/**
 * 纯 JS PHP 序列化 / 反序列化实现（严禁调用本地 php.exe 或 eval）。
 * 严格基于 TextEncoder / Uint8Array 按 UTF-8 字节长度切片解析 s:N:"..."，
 * 支持 N/b/i/d/s/a/O 与 r/R/C 友好降级，清洗 protected/private 的 NUL 前缀，
 * 并强制最大嵌套深度 64 层与 2 MiB 输入上限。
 */

import { MAX_TOOL_INPUT_BYTES, assertInputSize, parseJsonDetailed } from './json-tools.js'

export const PHP_MAX_DEPTH = 64
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: false })

function normalizeDirtyPhpInput(raw) {
  const warnings = []
  let text = raw.trim()
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if ((first === '"' && last === '"') || (first === '\'' && last === '\'')) {
      text = text.slice(1, -1).trim()
      warnings.push('已自动移除首尾包裹引号')
    }
  }
  if (/^(?:a:\d+:\{|O:\d+:\\"|s:\d+:\\"|C:\d+:\\")/u.test(text) && text.includes('\\"')) {
    text = text.replace(/\\([\\"])/gu, '$1')
    warnings.push('已自动还原日志转义引号')
  }
  return { text, warnings }
}

function cleanPropertyName(rawKey) {
  if (typeof rawKey !== 'string' || rawKey.charCodeAt(0) !== 0) return rawKey
  const secondNull = rawKey.indexOf('\0', 1)
  if (secondNull < 0) return rawKey
  const owner = rawKey.slice(1, secondNull)
  const prop = rawKey.slice(secondNull + 1)
  if (owner === '*') return `protected:${prop}`
  return `private(${owner}):${prop}`
}

function readAsciiUntil(bytes, state, delimiterByte, maxLen = 64) {
  const start = state.pos
  let end = start
  while (end < bytes.length && bytes[end] !== delimiterByte) {
    if (end - start > maxLen) {
      throw makePhpError(`字段长度异常或缺少分隔符 "${String.fromCharCode(delimiterByte)}"`, start)
    }
    end += 1
  }
  if (end >= bytes.length) {
    throw makePhpError(`意外到达结尾，缺少 "${String.fromCharCode(delimiterByte)}"`, start)
  }
  state.pos = end + 1
  return decoder.decode(bytes.subarray(start, end))
}

function expectByte(bytes, state, expectedByte) {
  if (state.pos >= bytes.length) {
    throw makePhpError(`意外到达结尾，预期 "${String.fromCharCode(expectedByte)}"`, state.pos)
  }
  if (bytes[state.pos] !== expectedByte) {
    const got = String.fromCharCode(bytes[state.pos])
    throw makePhpError(`预期 "${String.fromCharCode(expectedByte)}"，实际遇到 "${got}"`, state.pos)
  }
  state.pos += 1
}

function parseByteLength(rawLen, pos) {
  if (!/^\d+$/u.test(rawLen)) throw makePhpError(`非法长度值 "${rawLen}"`, pos)
  const n = Number(rawLen)
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_TOOL_INPUT_BYTES) {
    throw makePhpError(`长度超出安全范围: ${rawLen}`, pos)
  }
  return n
}

function readLengthPrefixedBytes(bytes, state) {
  const lenPos = state.pos
  const rawLen = readAsciiUntil(bytes, state, 0x3a /* : */)
  const byteLen = parseByteLength(rawLen, lenPos)
  expectByte(bytes, state, 0x22 /* " */)
  const start = state.pos
  const end = start + byteLen
  if (end > bytes.length) {
    throw makePhpError(`字符串声明长度 ${byteLen} 字节，但剩余仅 ${bytes.length - start} 字节`, start)
  }
  const slice = bytes.subarray(start, end)
  state.pos = end
  expectByte(bytes, state, 0x22 /* " */)
  return decoder.decode(slice)
}

function makePhpError(message, byteOffset) {
  const err = new Error(`PHP 反序列化失败（字节偏移 ${byteOffset}）：${message}`)
  err.byteOffset = byteOffset
  return err
}

function isSequentialIndexKeys(entries) {
  for (let i = 0; i < entries.length; i += 1) {
    if (entries[i][0] !== i) return false
  }
  return true
}

function assignSafe(target, key, value) {
  const prop = String(key)
  if (prop === '__proto__' || prop === 'constructor' || prop === 'prototype') {
    Object.defineProperty(target, prop, { value, enumerable: true, writable: true, configurable: true })
    return
  }
  target[prop] = value
}

/**
 * 将 PHP 序列化字符串反序列化为 JS 值。
 * @param {string} input PHP 序列化字符串。
 * @returns {{ value: any, warnings: string[], byteLength: number }} 结果。
 */
function parsePhpCore(text, initialWarnings = []) {
  if (text.length === 0) throw makePhpError('输入为空', 0)
  const bytes = encoder.encode(text)
  const state = { pos: 0, refs: [], warnings: [...initialWarnings] }

  function parseValue(depth) {
    if (depth > PHP_MAX_DEPTH) {
      throw makePhpError(`嵌套层级超过上限（最大 ${PHP_MAX_DEPTH} 层）`, state.pos)
    }
    const startPos = state.pos
    if (startPos >= bytes.length) throw makePhpError('意外到达结尾', startPos)
    const type = String.fromCharCode(bytes[state.pos])
    state.pos += 1

    if (type === 'N') {
      expectByte(bytes, state, 0x3b /* ; */)
      state.refs.push(null)
      return null
    }
    if (type === 'b') {
      expectByte(bytes, state, 0x3a /* : */)
      const raw = readAsciiUntil(bytes, state, 0x3b /* ; */, 4)
      if (raw !== '0' && raw !== '1') throw makePhpError(`非法布尔值 "${raw}"`, startPos)
      const value = raw === '1'
      state.refs.push(value)
      return value
    }
    if (type === 'i') {
      expectByte(bytes, state, 0x3a /* : */)
      const raw = readAsciiUntil(bytes, state, 0x3b /* ; */, 40)
      if (!/^-?\d+$/u.test(raw)) throw makePhpError(`非法整数 "${raw}"`, startPos)
      const num = Number(raw)
      const value = Number.isSafeInteger(num) ? num : raw
      state.refs.push(value)
      return value
    }
    if (type === 'd') {
      expectByte(bytes, state, 0x3a /* : */)
      const raw = readAsciiUntil(bytes, state, 0x3b /* ; */, 64)
      if (raw === 'INF' || raw === '-INF' || raw === 'NAN') {
        state.refs.push(raw)
        return raw
      }
      const num = Number(raw)
      if (!Number.isFinite(num)) throw makePhpError(`非法浮点数 "${raw}"`, startPos)
      state.refs.push(num)
      return num
    }
    if (type === 's') {
      expectByte(bytes, state, 0x3a /* : */)
      const value = readLengthPrefixedBytes(bytes, state)
      expectByte(bytes, state, 0x3b /* ; */)
      state.refs.push(value)
      return value
    }
    if (type === 'a') {
      expectByte(bytes, state, 0x3a /* : */)
      const lenPos = state.pos
      const count = parseByteLength(readAsciiUntil(bytes, state, 0x3a /* : */), lenPos)
      expectByte(bytes, state, 0x7b /* { */)
      const refIdx = state.refs.length
      state.refs.push(null)
      const entries = []
      for (let i = 0; i < count; i += 1) {
        const key = parseValue(depth + 1)
        const val = parseValue(depth + 1)
        entries.push([key, val])
      }
      expectByte(bytes, state, 0x7d /* } */)
      let result
      if (isSequentialIndexKeys(entries)) {
        result = entries.map(([, val]) => val)
      } else {
        result = {}
        for (const [k, val] of entries) assignSafe(result, k, val)
      }
      state.refs[refIdx] = result
      return result
    }
    if (type === 'O') {
      expectByte(bytes, state, 0x3a /* : */)
      const className = readLengthPrefixedBytes(bytes, state)
      expectByte(bytes, state, 0x3a /* : */)
      const countPos = state.pos
      const propCount = parseByteLength(readAsciiUntil(bytes, state, 0x3a /* : */), countPos)
      expectByte(bytes, state, 0x7b /* { */)
      const obj = {}
      assignSafe(obj, '__phpClass', className)
      state.refs.push(obj)
      for (let i = 0; i < propCount; i += 1) {
        const rawKey = parseValue(depth + 1)
        const val = parseValue(depth + 1)
        assignSafe(obj, cleanPropertyName(rawKey), val)
      }
      expectByte(bytes, state, 0x7d /* } */)
      return obj
    }
    if (type === 'C') {
      expectByte(bytes, state, 0x3a /* : */)
      const className = readLengthPrefixedBytes(bytes, state)
      expectByte(bytes, state, 0x3a /* : */)
      const lenPos = state.pos
      const dataLen = parseByteLength(readAsciiUntil(bytes, state, 0x3a /* : */), lenPos)
      expectByte(bytes, state, 0x7b /* { */)
      const dataStart = state.pos
      const dataEnd = dataStart + dataLen
      if (dataEnd > bytes.length) {
        throw makePhpError(`自定义对象数据声明 ${dataLen} 字节，超出剩余长度`, dataStart)
      }
      const rawData = decoder.decode(bytes.subarray(dataStart, dataEnd))
      state.pos = dataEnd
      expectByte(bytes, state, 0x7d /* } */)
      state.warnings.push(`遇到自定义序列化对象 C:${className}，已按原始内容降级展示`)
      const fallback = { __phpCustomSerializable: className, raw: rawData }
      state.refs.push(fallback)
      return fallback
    }
    if (type === 'r' || type === 'R') {
      expectByte(bytes, state, 0x3a /* : */)
      const refRaw = readAsciiUntil(bytes, state, 0x3b /* ; */, 20)
      if (!/^\d+$/u.test(refRaw)) throw makePhpError(`非法引用编号 "${refRaw}"`, startPos)
      const refId = Number(refRaw)
      state.warnings.push(`检测到 PHP 引用 ${type}:${refId};，已安全占位避免循环展开`)
      return `[PHP Reference #${refId}]`
    }
    throw makePhpError(`不支持的类型标记 "${type}"`, startPos)
  }

  const value = parseValue(0)
  if (state.pos < bytes.length) {
    const rest = decoder.decode(bytes.subarray(state.pos)).trim()
    if (rest.length > 0) state.warnings.push(`解析完成后存在尾随内容（字节偏移 ${state.pos}）`)
  }
  return { value, warnings: state.warnings, byteLength: bytes.byteLength }
}

/**
 * 将 PHP 序列化字符串反序列化为 JS 值。
 * 优先直接解析原始输入，避免误清洗内含 `\"`（如 JSON 字符串）的合法序列化串；
 * 仅当原始解析失败且存在日志转义/包裹引号特征时才尝试兜底清洗重试。
 * @param {string} input PHP 序列化字符串。
 * @returns {{ value: any, warnings: string[], byteLength: number }} 结果。
 */
export function unserializePhp(input) {
  assertInputSize(input)
  const trimmed = input.trim()
  if (trimmed.length === 0) throw makePhpError('输入为空', 0)
  try {
    return parsePhpCore(trimmed)
  } catch (rawError) {
    const normalized = normalizeDirtyPhpInput(input)
    if (normalized.warnings.length === 0 || normalized.text === trimmed) throw rawError
    try {
      return parsePhpCore(normalized.text, normalized.warnings)
    } catch {
      throw rawError
    }
  }
}

function escapePhpSingleQuote(str) {
  return str.replace(/\\/gu, '\\\\').replace(/'/gu, '\\\'')
}

export function formatPhpShortArray(value, indent = 2, depth = 0) {
  if (depth > PHP_MAX_DEPTH) return '/* max depth reached */'
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : `'${String(value)}'`
  if (typeof value === 'string') return `'${escapePhpSingleQuote(value)}'`
  const pad = ' '.repeat(indent * depth)
  const innerPad = ' '.repeat(indent * (depth + 1))
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    const items = value.map(item => `${innerPad}${formatPhpShortArray(item, indent, depth + 1)}`)
    return `[\n${items.join(',\n')},\n${pad}]`
  }
  const keys = Object.keys(value)
  if (keys.length === 0) return '[]'
  const lines = keys.map(key => {
    const keyExpr = /^\d+$/u.test(key) && String(Number(key)) === key
      ? key
      : `'${escapePhpSingleQuote(key)}'`
    return `${innerPad}${keyExpr} => ${formatPhpShortArray(value[key], indent, depth + 1)}`
  })
  return `[\n${lines.join(',\n')},\n${pad}]`
}

function encodePhpValue(value, depth) {
  if (depth > PHP_MAX_DEPTH) {
    throw new Error(`序列化嵌套层级超过上限（最大 ${PHP_MAX_DEPTH} 层）`)
  }
  if (value === null || value === undefined) return 'N;'
  if (typeof value === 'boolean') return value ? 'b:1;' : 'b:0;'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return `d:${value > 0 ? 'INF' : (value < 0 ? '-INF' : 'NAN')};`
    if (Number.isSafeInteger(value)) return `i:${value};`
    return `d:${String(value)};`
  }
  if (typeof value === 'string') {
    const byteLen = encoder.encode(value).byteLength
    return `s:${byteLen}:"${value}";`
  }
  if (Array.isArray(value)) {
    const parts = value.map((item, idx) => `i:${idx};${encodePhpValue(item, depth + 1)}`)
    return `a:${value.length}:{${parts.join('')}}`
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value)
    const parts = keys.map(key => {
      const k = /^(?:0|[1-9]\d*)$/u.test(key) && Number.isSafeInteger(Number(key))
        ? `i:${key};`
        : encodePhpValue(key, depth + 1)
      return `${k}${encodePhpValue(value[key], depth + 1)}`
    })
    return `a:${keys.length}:{${parts.join('')}}`
  }
  return 'N;'
}

/**
 * 将 JSON 文本或 JS 值序列化为标准 PHP 序列化字符串（UTF-8 字节长精确计算）。
 * @param {any} input JSON 文本或 JS 值。
 * @returns {string} PHP 序列化字符串。
 */
export function serializePhp(input) {
  let target = input
  if (typeof input === 'string') {
    const parsed = parseJsonDetailed(input)
    if (!parsed.ok) throw new Error(`待序列化的 JSON 无效：${parsed.error.message}`)
    target = parsed.value
  }
  return encodePhpValue(target, 0)
}
