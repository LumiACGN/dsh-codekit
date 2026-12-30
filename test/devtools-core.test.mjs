/**
 * 轻量文本转换工具集单元测试：
 * - PHP 序列化/反序列化（中文/Emoji 多字节 UTF-8 长度、嵌套索引/关联数组、
 *   protected/private 属性清洗、r/R/C 降级、脏引号容错、字节偏移报错、64 层深度熔断、2 MiB 上限）；
 * - Base64（中文/Emoji/无填充 Base64URL）、URL（encodeURIComponent vs encodeURI）、Unicode（\uXXXX/\u{}/代理对）；
 * - 时间戳（10/13 位、多行批量、跨时区 UTC ISO、相对时间、快捷预设）；
 * - JSON（2/4 空格、压缩、去转义/转义、Unicode 转中文、键排序、行列报错、纯文本分词）；
 * - 选区特征嗅探（<=10 KiB 上限、普通代码返回 null）。
 */

import assert from 'node:assert/strict'

import {
  MAX_TOOL_INPUT_BYTES,
  PHP_MAX_DEPTH,
  applyInPlaceTransform,
  base64Decode,
  base64Encode,
  convertTimestampLines,
  escapeJson,
  formatJson,
  formatPhpShortArray,
  formatRelativeFromMs,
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
} from '../src/client/devtools/index.js'
import { SNIFF_MAX_BYTES, detectPasteRoute, sniffSelectionText } from '../src/client/text-sniff.js'

// ------------------------------------------------------------ PHP 序列化 / 反序列化

{
  // 中文多字节 UTF-8 字节长度（"中文" = 6 字节，JS .length 为 2）
  const cn = unserializePhp('s:6:"中文";')
  assert.equal(cn.value, '中文')
  assert.equal(cn.warnings.length, 0)

  // 混合 ASCII + 中文 + Emoji（"hi" 2 + "中文" 6 + "🚀" 4 = 12 字节）
  const mixed = unserializePhp('s:12:"hi中文🚀";')
  assert.equal(mixed.value, 'hi中文🚀')

  // 索引数组自动转 JSON Array
  const indexed = unserializePhp('a:2:{i:0;s:1:"a";i:1;s:1:"b";}')
  assert.deepEqual(indexed.value, ['a', 'b'])

  // 关联数组转 JSON Object
  const assoc = unserializePhp('a:2:{s:1:"k";s:6:"中文";i:5;b:1;}')
  assert.deepEqual(assoc.value, { k: '中文', 5: true })

  // 嵌套 + 标量类型（N / b / i / d / INF / -INF / NAN）
  const nested = unserializePhp('a:6:{s:1:"n";N;s:1:"t";b:1;s:1:"f";b:0;s:1:"i";i:-42;s:1:"d";d:3.14;s:3:"inf";d:INF;}')
  assert.deepEqual(nested.value, { n: null, t: true, f: false, i: -42, d: 3.14, inf: 'INF' })

  // 对象 O: 清洗 protected (\0*\0prop) 与 private (\0Class\0prop)，不含 NUL 字符
  const protKey = '\0*\0secret'
  const privKey = '\0App\\User\0pwd'
  const protLen = Buffer.byteLength(protKey, 'utf8')
  const privLen = Buffer.byteLength(privKey, 'utf8')
  const objSerialized = `O:8:"App\\User":3:{s:4:"name";s:6:"张三";s:${protLen}:"${protKey}";s:3:"abc";s:${privLen}:"${privKey}";s:3:"xyz";}`
  const parsedObj = unserializePhp(objSerialized)
  assert.equal(parsedObj.value.__phpClass, 'App\\User')
  assert.equal(parsedObj.value.name, '张三')
  assert.equal(parsedObj.value['protected:secret'], 'abc')
  assert.equal(parsedObj.value['private(App\\User):pwd'], 'xyz')
  for (const key of Object.keys(parsedObj.value)) {
    assert.equal(key.includes('\0'), false, '对象属性名不得残留 NUL 字符')
  }

  // r: / R: 引用与 C: 自定义序列化友好降级
  const withRef = unserializePhp('a:2:{i:0;s:2:"ok";i:1;r:1;}')
  assert.equal(withRef.value[0], 'ok')
  assert.match(withRef.value[1], /PHP Reference #1/u)
  assert.ok(withRef.warnings.length > 0)

  const customObj = unserializePhp('C:3:"Foo":5:{hello}')
  assert.deepEqual(customObj.value, { __phpCustomSerializable: 'Foo', raw: 'hello' })
  assert.ok(customObj.warnings.length > 0)

  // 日志脏引号容错
  const dirty = unserializePhp('"a:1:{s:3:\\"msg\\";s:6:\\"你好\\";}"')
  assert.deepEqual(dirty.value, { msg: '你好' })
  assert.ok(dirty.warnings.length > 0)

  // 解析错误带精确字节偏移
  assert.throws(
    () => unserializePhp('s:99:"short";'),
    err => /字节偏移/u.test(err.message) && Number.isInteger(err.byteOffset),
  )

  // 超深嵌套熔断（> 64 层）
  const tooDeep = `${'a:1:{i:0;'.repeat(PHP_MAX_DEPTH + 2)}N;${'}'.repeat(PHP_MAX_DEPTH + 2)}`
  assert.throws(() => unserializePhp(tooDeep), /嵌套层级超过上限/u)

  // 超过 2 MiB 熔断
  const hugePhp = `s:${MAX_TOOL_INPUT_BYTES + 10}:"${'x'.repeat(MAX_TOOL_INPUT_BYTES + 10)}";`
  assert.throws(() => unserializePhp(hugePhp), /超出限制/u)

  // 双向 roundtrip 与 PHP 短数组输出
  const payload = { user: '张三', emoji: '🚀', list: [1, true, null], nested: { ok: 'yes' } }
  const phpStr = serializePhp(JSON.stringify(payload))
  assert.ok(phpStr.includes('s:6:"张三";'), 'serializePhp 必须按 UTF-8 字节长写入 s:6:"张三";')
  assert.ok(phpStr.includes('s:4:"🚀";'), 'serializePhp 必须按 UTF-8 字节长写入 Emoji')
  assert.deepEqual(unserializePhp(phpStr).value, payload)

  const shortArr = formatPhpShortArray({ k: "v'1", list: [1, false, null] })
  assert.ok(shortArr.includes("'k' => 'v\\'1'"))
  assert.ok(shortArr.includes('false'))
  assert.ok(shortArr.includes('null'))
}

// ------------------------------------------------------------ URL / Base64 / Unicode

{
  // Base64 UTF-8 安全（中文 + Emoji）
  const text = '你好世界 🚀🎉 CodeKit'
  const b64 = base64Encode(text)
  assert.equal(base64Decode(b64), text)

  // Base64URL（含 - / _ 且无 = 填充，如 JWT payload）
  const jwtPayload = JSON.stringify({ sub: '1234567890', name: '张三?', role: 'admin/dev>?' })
  const b64Url = base64Encode(jwtPayload, { urlSafe: true })
  assert.equal(b64Url.includes('='), false)
  assert.equal(b64Url.includes('+'), false)
  assert.equal(b64Url.includes('/'), false)
  assert.equal(base64Decode(b64Url), jwtPayload)

  // 非法 Base64 友好报错
  assert.throws(() => base64Decode('abc$def'), /非法字符/u)
  assert.throws(() => base64Decode('abcde'), /长度不合法/u)

  // URL 编解码：encodeURIComponent vs encodeURI
  const sampleUrl = 'https://example.com/path?q=中文 空格&a=1'
  assert.ok(urlEncode(sampleUrl, { fullUri: false }).includes('%3A%2F%2F'))
  assert.ok(urlEncode(sampleUrl, { fullUri: true }).startsWith('https://example.com/path?q='))
  assert.equal(urlDecode(urlEncode(sampleUrl)), sampleUrl)
  assert.throws(() => urlDecode('%ZZ'), /URL 解码失败/u)

  // Unicode：BMP 中文 + ES6 \u{} + UTF-16 代理对 Emoji，不破坏普通文本
  const mixed = 'const msg = "中文🚀";'
  const esc = unicodeEncode(mixed, { es6: false })
  assert.ok(esc.includes('\\u4e2d\\u6587'))
  assert.ok(esc.includes('\\ud83d\\ude80'))
  assert.equal(unicodeDecode(esc), mixed)

  const escEs6 = unicodeEncode(mixed, { es6: true })
  assert.ok(escEs6.includes('\\u{1f680}'))
  assert.equal(unicodeDecode(escEs6), mixed)
  assert.equal(unicodeDecode('plain ASCII 123'), 'plain ASCII 123')
}

// ------------------------------------------------------------ 时间戳

{
  const ts = convertTimestampLines('1735567560\n1735567560000\n2024-12-30T14:06:00Z\n2024/12/30 22:06:00\nbad-date', {
    locale: 'zh',
    nowMs: 1735567560000 + 3 * 86400 * 1000,
  })
  assert.equal(ts.rows.length, 5)
  assert.equal(ts.rows[0].utcIso, '2024-12-30T14:06:00.000Z')
  assert.equal(ts.rows[0].relative, '3 天前')
  assert.equal(ts.rows[1].utcIso, '2024-12-30T14:06:00.000Z')
  assert.equal(ts.rows[2].seconds, 1735567560)
  assert.equal(ts.rows[2].milliseconds, 1735567560000)
  assert.equal(ts.rows[3].kind, 'date')
  assert.equal(ts.rows[3].error, null)
  assert.equal(ts.rows[4].kind, 'error')
  assert.equal(formatRelativeFromMs(1000, 1000 + 3 * 86400 * 1000, 'en'), '3d ago')

  const baseNow = new Date(2026, 11, 30, 15, 30, 0).getTime()
  assert.equal(getTimestampPreset('todayStart', baseNow).local, '2026-12-30 00:00:00')
  assert.equal(getTimestampPreset('yesterdayStart', baseNow).local, '2026-12-29 00:00:00')
  assert.equal(getTimestampPreset('daysAgo7', baseNow).seconds, Math.floor((baseNow - 7 * 86400 * 1000) / 1000))
  assert.equal(getTimestampPreset('daysAgo30', baseNow).seconds, Math.floor((baseNow - 30 * 86400 * 1000) / 1000))
}

// ------------------------------------------------------------ JSON

{
  assert.equal(formatJson('{"b":1,"a":2}', { indent: 2, sortKeys: true }), '{\n  "a": 2,\n  "b": 1\n}')
  assert.equal(formatJson('{"a":1}', { indent: 4 }), '{\n    "a": 1\n}')
  assert.equal(minifyJson('{\n  "a": 1,\n  "b": 2\n}'), '{"a":1,"b":2}')
  assert.equal(unescapeJson('"{\\"a\\":\\"中文\\"}"'), '{\n  "a": "中文"\n}')
  assert.equal(unescapeJson('{\\"k\\":\\"v\\"}'), '{\n  "k": "v"\n}')
  assert.equal(escapeJson('{"k":"v"}'), '{\\"k\\":\\"v\\"}')
  assert.equal(unicodeEscapesToText('"\\u4e2d\\u6587"'), '"中文"')

  const bad = parseJsonDetailed('{\n  "a": 1,\n  bad\n}')
  assert.equal(bad.ok, false)
  assert.ok(bad.error.line >= 1 && bad.error.column >= 1)

  const tokens = tokenizeJson('{"k":"v","n":1,"b":true,"z":null}')
  assert.ok(tokens.some(tok => tok.type === 'key' && tok.text === '"k"'))
  assert.ok(tokens.some(tok => tok.type === 'string' && tok.text === '"v"'))
  assert.ok(tokens.some(tok => tok.type === 'number' && tok.text === '1'))
  assert.ok(tokens.some(tok => tok.type === 'bool' && tok.text === 'true'))
  assert.ok(tokens.some(tok => tok.type === 'null' && tok.text === 'null'))

  assert.equal(applyInPlaceTransform('json-minify', '{\n  "a": 1\n}'), '{"a":1}')
  assert.equal(applyInPlaceTransform('base64-decode', base64Encode('你好')), '你好')
}

// ------------------------------------------------------------ 极轻选区嗅探

{
  assert.equal(sniffSelectionText('1735567560')?.kind, 'timestamp')
  assert.equal(sniffSelectionText('1735567560000')?.unit, 'ms')
  assert.equal(sniffSelectionText('2024-12-30T14:06:00Z')?.preview, '1735567560')
  assert.equal(sniffSelectionText('a:1:{s:1:"a";i:1;}')?.tab, 'php')
  assert.equal(sniffSelectionText('{"a":1,"b":2}')?.tab, 'json')
  assert.equal(sniffSelectionText('\\"a\\"') , null)
  assert.equal(sniffSelectionText('{\\"a\\":1}')?.tab, 'json')
  assert.equal(sniffSelectionText('\\u4e2d\\u6587')?.subMode, 'unicode')
  assert.equal(sniffSelectionText('hello%20world%21')?.subMode, 'url')
  assert.equal(sniffSelectionText(base64Encode('你好世界，这是测试Base64长串'))?.subMode, 'base64')
  assert.equal(sniffSelectionText('const answer = 42'), null)
  assert.equal(sniffSelectionText('x'.repeat(SNIFF_MAX_BYTES + 1)), null, '超过 10 KiB 不嗅探')
  assert.equal(detectPasteRoute('a:1:{s:1:"x";i:2;}')?.tab, 'php')
}

// ------------------------------------------------------------ 安全与边界回归

{
  // 合法包含 \" 转义引号的 PHP 序列化字符串不应被预清洗破坏
  const escapedPhp = 'a:1:{s:1:"x";s:2:"\\"";}'
  assert.deepEqual(unserializePhp(escapedPhp).value, { x: '\\"' })

  // sortJsonKeysDeep 必须保留 __proto__ 为自有可枚举属性
  const protoInput = JSON.parse('{"z":1,"__proto__":{"b":2,"a":1}}')
  const sortedProto = sortJsonKeysDeep(protoInput)
  assert.equal(Object.prototype.hasOwnProperty.call(sortedProto, '__proto__'), true)
  assert.deepEqual(Object.keys(sortedProto), ['__proto__', 'z'])
  assert.deepEqual(Object.keys(sortedProto.__proto__), ['a', 'b'])

  // 跨日历非法日期拒绝 & 非补零日期兼容
  assert.equal(parseFlexibleDate('2024-02-30T12:00:00Z'), null, '非法日期 2024-02-30 必须拒绝')
  const unpadded = parseFlexibleDate('2024-5-3 9:05:00Z')
  assert.ok(unpadded instanceof Date && unpadded.toISOString() === '2024-05-03T09:05:00.000Z', '非补零日期应正确解析')
}

console.log('devtools-core: 全部断言通过')
