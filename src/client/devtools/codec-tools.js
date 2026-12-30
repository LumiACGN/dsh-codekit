/**
 * URL / Base64（UTF-8 安全 + Base64URL 兼容） / Unicode 编解码工具。
 */

import { assertInputSize } from './json-tools.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: false })
const BASE64_CHUNK = 0x8000

export function urlEncode(text, { fullUri = false } = {}) {
  assertInputSize(text)
  return fullUri ? encodeURI(text) : encodeURIComponent(text)
}

export function urlDecode(text, { fullUri = false } = {}) {
  assertInputSize(text)
  try {
    return fullUri ? decodeURI(text) : decodeURIComponent(text)
  } catch (error) {
    throw new Error(`URL 解码失败：存在非法 % 编码序列（${error instanceof Error ? error.message : String(error)}）`)
  }
}

function bytesToBinaryString(bytes) {
  const parts = []
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK)))
  }
  return parts.join('')
}

export function base64Encode(text, { urlSafe = false } = {}) {
  assertInputSize(text)
  const bytes = encoder.encode(text)
  let b64
  if (typeof btoa === 'function') {
    b64 = btoa(bytesToBinaryString(bytes))
  } else {
    b64 = Buffer.from(bytes).toString('base64')
  }
  if (urlSafe) return b64.replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
  return b64
}

export function base64Decode(text) {
  assertInputSize(text)
  const compact = text.replace(/\s+/gu, '')
  if (compact.length === 0) return ''
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/u.test(compact)) {
    throw new Error('Base64 解码失败：包含非法字符')
  }
  const normalized = compact.replace(/-/gu, '+').replace(/_/gu, '/')
  if (normalized.length % 4 === 1) {
    throw new Error('Base64 解码失败：字符串长度不合法')
  }
  const padded = normalized.length % 4 === 0
    ? normalized
    : normalized + '='.repeat(4 - (normalized.length % 4))
  let bytes
  if (typeof atob === 'function') {
    const bin = atob(padded)
    bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
  } else {
    bytes = Uint8Array.from(Buffer.from(padded, 'base64'))
  }
  return decoder.decode(bytes)
}

export function unicodeEncode(text, { es6 = false } = {}) {
  assertInputSize(text)
  if (es6) {
    let out = ''
    for (const ch of text) {
      const cp = ch.codePointAt(0)
      if (cp <= 0x7f) out += ch
      else out += `\\u{${cp.toString(16)}}`
    }
    return out
  }
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code <= 0x7f) out += text[i]
    else out += `\\u${code.toString(16).padStart(4, '0')}`
  }
  return out
}

export function unicodeDecode(text) {
  assertInputSize(text)
  return text.replace(/\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})/gu, (match, braceHex, hex4) => {
    if (braceHex !== undefined) {
      const cp = parseInt(braceHex, 16)
      if (cp <= 0x10ffff) return String.fromCodePoint(cp)
      return match
    }
    return String.fromCharCode(parseInt(hex4, 16))
  })
}
