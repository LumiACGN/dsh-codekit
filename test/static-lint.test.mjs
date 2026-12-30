/**
 * 静态回归检查：
 * - package.json / cordis.patch.yml / client.js / 所有 client.*.js 模块 id 完全一致；
 * - STYLES 中不得出现重复选择器；
 * - DICTIONARIES.zh 与 DICTIONARIES.en 无重复键、100% 对称、无未用死键；
 * - 商店元数据 locale/*.json 与 docs/DETAIL*.md、docs/preview.svg 完整有效；
 * - 零运行时依赖，且声明了 engines.node。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { DICTIONARIES } from '../src/client/i18n.js'
import { STYLES } from '../src/client/styles.js'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'))
const clientSource = fs.readFileSync(path.join(packageRoot, 'client.js'), 'utf8')
const patchSource = fs.readFileSync(path.join(packageRoot, 'cordis.patch.yml'), 'utf8')

// 1. 包名、client.js id、所有构建分片 id、cordis.patch.yml name 四者一致
const moduleIdMatch = /window\.__ModuleLoader__\.load\(\s*\{\s*id:\s*['"]([^'"]+)['"]/.exec(clientSource)
assert.ok(moduleIdMatch !== null, 'client.js 必须通过 __ModuleLoader__.load 注册 id')
assert.equal(moduleIdMatch[1], pkg.name)

const patchNameMatch = /^\s*name:\s*['"]?([^'"\r\n#]+)['"]?/m.exec(patchSource)
assert.ok(patchNameMatch !== null, 'cordis.patch.yml 必须声明 name')
assert.equal(patchNameMatch[1].trim(), pkg.name)

for (const file of fs.readdirSync(packageRoot)) {
  if (!/^client\..+\.js$/u.test(file)) continue
  const chunkSource = fs.readFileSync(path.join(packageRoot, file), 'utf8')
  const match = /window\.__ModuleLoader__\.load\(\s*\{\s*id:\s*['"]([^'"]+)['"]/.exec(chunkSource)
  assert.ok(match !== null, `${file} 缺少 __ModuleLoader__.load id`)
  assert.equal(match[1], pkg.name, `${file} 的 id 应与 package.json name 一致`)
}

// 2. STYLES 中不得出现重复选择器
const selectors = new Map()
for (const rawLine of STYLES.split(/\r?\n/u)) {
  const line = rawLine.trim()
  if (line === '') continue
  if (line.startsWith('@media') || line.startsWith('@container') || line.startsWith('@keyframes')) continue
  const braceIndex = line.indexOf('{')
  assert.ok(braceIndex > 0, `CSS 行缺少左大括号：${line}`)
  const selector = line.slice(0, braceIndex).trim()
  assert.equal(selectors.has(selector), false, `STYLES 存在重复选择器：${selector}`)
  selectors.set(selector, line)
}
assert.ok(selectors.size > 100, 'STYLES 选择器数量异常偏少')

// 3. 词典零重复键、双语 100% 对称且无未用死键
const i18nSource = fs.readFileSync(path.join(packageRoot, 'src', 'client', 'i18n.js'), 'utf8')
for (const localeName of ['zh', 'en']) {
  const blockMatch = new RegExp(`  ${localeName}: \\{([\\s\\S]*?)\\n  \\},`).exec(i18nSource)
  assert.ok(blockMatch !== null, `未找到 DICTIONARIES.${localeName}`)
  const seen = new Set()
  const dupes = []
  for (const line of blockMatch[1].split(/\r?\n/u)) {
    const keyMatch = /^\s{4}([a-zA-Z0-9_]+):/.exec(line)
    if (keyMatch === null) continue
    if (seen.has(keyMatch[1])) dupes.push(keyMatch[1])
    seen.add(keyMatch[1])
  }
  assert.deepEqual(dupes, [], `DICTIONARIES.${localeName} 存在重复键：${dupes.join(', ')}`)
}
const zhKeys = Object.keys(DICTIONARIES.zh)
const enKeys = Object.keys(DICTIONARIES.en)
assert.deepEqual(zhKeys.filter(key => !(key in DICTIONARIES.en)), [], 'DICTIONARIES.en 缺失键')
assert.deepEqual(enKeys.filter(key => !(key in DICTIONARIES.zh)), [], 'DICTIONARIES.zh 缺失键')

function collectJsFiles(dir, output = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) collectJsFiles(full, output)
    else if (entry.name.endsWith('.js') && full !== path.join(packageRoot, 'src', 'client', 'i18n.js')) output.push(full)
  }
  return output
}
const clientCorpus = collectJsFiles(path.join(packageRoot, 'src', 'client'))
  .map(file => fs.readFileSync(file, 'utf8'))
  .join('\n')
const unusedKeys = zhKeys.filter(key => !clientCorpus.includes(`'${key}'`) && !clientCorpus.includes(`"${key}"`))
assert.deepEqual(unusedKeys, [], `存在未使用的词典键：${unusedKeys.join(', ')}`)

// 4. 商店元数据与详情文档校验
for (const file of ['locale/zh.json', 'locale/en.json']) {
  const parsed = JSON.parse(fs.readFileSync(path.join(packageRoot, file), 'utf8'))
  assert.equal(typeof parsed?.meta?.title, 'string')
  assert.equal(typeof parsed?.meta?.description, 'string')
  assert.equal(typeof parsed?.meta?.detail, 'string')
  assert.ok(fs.existsSync(path.join(packageRoot, parsed.meta.detail)), `${file} 指向的 detail 文件不存在`)
}
const previewPath = path.join(packageRoot, 'docs', 'preview.svg')
const previewSvg = fs.readFileSync(previewPath, 'utf8')
assert.match(previewSvg, /<svg\b/u)
for (const forbidden of ['<script', '<foreignObject', 'onload=', 'href="http']) {
  assert.equal(previewSvg.includes(forbidden), false, `preview.svg 不应包含 ${forbidden}`)
}

// 5. 零运行时依赖与 engines.node
for (const forbidden of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies']) {
  assert.equal(pkg[forbidden], undefined, `不应声明 ${forbidden}`)
}
assert.equal(pkg.devDependencies?.['@codemirror/lint'], undefined, '应已移除未使用的 @codemirror/lint')
assert.equal(typeof pkg.engines?.node, 'string')
assert.equal(pkg.private, undefined, '发布包不应保留 private: true')
assert.equal(pkg.publishConfig?.access, 'public')

console.log(`static-lint: 全部断言通过（选择器 ${selectors.size} 条，词典键 ${zhKeys.length} 个）`)
