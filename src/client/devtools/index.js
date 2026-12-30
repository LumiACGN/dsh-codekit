/**
 * client.devtools.js 独立懒加载入口。
 */

import {
  base64Decode,
  base64Encode,
  unicodeDecode,
  unicodeEncode,
  urlDecode,
  urlEncode,
} from './codec-tools.js'
import { createDevtoolsModal } from './DevtoolsModal.js'
import {
  MAX_TOOL_INPUT_BYTES,
  assertInputSize,
  escapeJson,
  formatJson,
  minifyJson,
  parseJsonDetailed,
  sortJsonKeysDeep,
  tokenizeJson,
  unescapeJson,
  unicodeEscapesToText,
} from './json-tools.js'
import {
  PHP_MAX_DEPTH,
  formatPhpShortArray,
  serializePhp,
  unserializePhp,
} from './php-serialize.js'
import {
  convertTimestampLines,
  formatLocalDateTime,
  formatRelativeFromMs,
  formatUtcIso,
  getCurrentTimestamps,
  getTimestampPreset,
  parseFlexibleDate,
} from './timestamp-tools.js'

/**
 * 编辑器右键「文本转换 >」原地转换分发器。
 * @param {string} actionId 动作 ID。
 * @param {string} text 原文。
 * @returns {string} 转换后文本。
 */
export function applyInPlaceTransform(actionId, text) {
  assertInputSize(text)
  if (actionId === 'json-format') return formatJson(text, { indent: 2 })
  if (actionId === 'json-minify') return minifyJson(text)
  if (actionId === 'json-unescape') return unescapeJson(text)
  if (actionId === 'json-escape') return escapeJson(text)
  if (actionId === 'url-decode') return urlDecode(text)
  if (actionId === 'url-encode') return urlEncode(text)
  if (actionId === 'base64-decode') return base64Decode(text)
  if (actionId === 'base64-encode') return base64Encode(text)
  if (actionId === 'unicode-decode') return unicodeDecode(text)
  if (actionId === 'unicode-encode') return unicodeEncode(text)
  throw new Error(`未知文本转换动作：${actionId}`)
}

export {
  MAX_TOOL_INPUT_BYTES,
  PHP_MAX_DEPTH,
  base64Decode,
  base64Encode,
  convertTimestampLines,
  createDevtoolsModal,
  escapeJson,
  formatJson,
  formatLocalDateTime,
  formatPhpShortArray,
  formatRelativeFromMs,
  formatUtcIso,
  getCurrentTimestamps,
  getTimestampPreset,
  minifyJson,
  parseFlexibleDate,
  parseJsonDetailed,
  serializePhp,
  sortJsonKeysDeep,
  tokenizeJson,
  unescapeJson,
  unicodeDecode,
  unicodeEncode,
  unicodeEscapesToText,
  unserializePhp,
  urlDecode,
  urlEncode,
}
