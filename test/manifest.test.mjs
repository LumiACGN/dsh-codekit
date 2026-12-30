/**
 * 清单、本地化资源与零依赖约束的静态检查。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { apply, inject } from '../index.js'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(await fs.readFile(path.join(packageRoot, 'package.json'), 'utf8'))

assert.equal(manifest.name, 'dsh-codekit')
assert.equal(manifest.type, 'module')
assert.match(manifest.version, /^\d+\.\d+\.\d+/u)
assert.equal(manifest.engines?.dsh, '^0.4.0-rc.2', 'engines.dsh 应对齐当前运行版本 0.4.0-rc.2')
assert.equal(manifest.version, '0.5.0')
assert.equal(manifest.license, 'SEE LICENSE IN LICENSE', 'MITNC-1.0 应通过 LICENSE 文件交付')
const licenseText = await fs.readFile(path.join(packageRoot, 'LICENSE'), 'utf8')
assert.ok(licenseText.startsWith('MIT + NO CLAUDE License (MITNC-1.0)'))
assert.ok(licenseText.includes('SPDX-License-Identifier: LicenseRef-MITNC-1.0'))
assert.ok(licenseText.includes('NO CLAUDE EXCLUSION AND RESERVATION OF RIGHTS'))
for (const forbidden of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies']) {
  assert.equal(manifest[forbidden], undefined, `运行时不依赖外部安装的 ${forbidden}`)
}
assert.ok(manifest.devDependencies?.['@codemirror/state'], 'CodeMirror 6 仅作为本地构建依赖')
assert.ok(manifest.devDependencies?.esbuild, '客户端分片由本地 esbuild 构建')
assert.ok(Object.keys(manifest.devDependencies).some(name => name.startsWith('@codemirror/lang-javascript')))
assert.equal(Object.keys(manifest.devDependencies).some(name => /monaco/i.test(name)), false, '严禁引入 Monaco')
assert.deepEqual(manifest.dsh?.client?.external, ['@deepseek-ai/dsh-client-ui-primitives/client'], '只复用 DSH 原生 UI 组件包')
assert.equal(manifest.dsh?.client?.platform, 'web')
assert.equal(manifest.dsh?.client?.immediately, true)
assert.ok(manifest.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-slots'))
assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml')
assert.equal(manifest.exports['.'], './index.js')
assert.equal(manifest.exports['./client'], './client.js')
assert.equal(manifest.exports['./package.json'], './package.json')
assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
assert.equal(manifest.exports['./icon'], './icon.svg')

for (const file of ['index.js', 'client.js', 'client.*.js', 'cordis.patch.yml', 'src/host', 'icon.svg', 'README.md', 'THIRD_PARTY_NOTICES.md']) {
  assert.ok(manifest.files.includes(file), `files 应包含 ${file}`)
  if (!file.includes('*')) await fs.access(path.join(packageRoot, file))
}
assert.ok(!manifest.files.some(file => file.includes('test')), '测试夹具不应进入插件包')
assert.ok(!manifest.files.includes('src'), '浏览器端源码与被构建源码不进入发布包')
assert.ok(!manifest.files.includes('scripts'), '构建脚本不进入发布包')

const rootEntries = await fs.readdir(packageRoot)
const builtChunks = rootEntries.filter(file => /^client\.(editor|quickopen|search|lang\.[a-z]+)\.js$/u.test(file))
assert.ok(builtChunks.includes('client.editor.js'))
assert.ok(builtChunks.includes('client.quickopen.js'), '应存在按需加载的 Quick Open 分片')
assert.ok(builtChunks.includes('client.search.js'), '应存在按需加载的全局搜索纯函数分片')
for (const language of ['php', 'xml', 'python', 'javascript', 'vue', 'html', 'css', 'sass', 'less', 'json', 'jsonc', 'sql', 'yaml', 'markdown', 'properties', 'shell']) {
  assert.ok(builtChunks.includes(`client.lang.${language}.js`), `应存在语言分片 ${language}`)
}
for (const chunk of builtChunks) {
  const source = await fs.readFile(path.join(packageRoot, chunk), 'utf8')
  assert.match(source, /window\.__ModuleLoader__\.load/u, `${chunk} 应使用 DSH 模块加载器格式`)
  assert.equal(source.includes('monaco-editor'), false, '构建产物不应包含 Monaco')
}
const editorChunk = await fs.readFile(path.join(packageRoot, 'client.editor.js'), 'utf8')
assert.ok(editorChunk.includes('client.editor.js'))
assert.ok(editorChunk.includes('createEditorWorkspace'))
const quickOpenChunk = await fs.readFile(path.join(packageRoot, 'client.quickopen.js'), 'utf8')
assert.ok(quickOpenChunk.includes('client.quickopen.js'))
assert.ok(quickOpenChunk.includes('searchPaths'))
assert.ok((await fs.stat(path.join(packageRoot, 'client.quickopen.js'))).size < 64 * 1024, 'Quick Open 分片应保持轻量')
const searchChunk = await fs.readFile(path.join(packageRoot, 'client.search.js'), 'utf8')
assert.ok(searchChunk.includes('client.search.js'))
assert.ok(searchChunk.includes('compileSearchPattern'))
assert.ok(searchChunk.includes('replaceSingleInText'))
assert.ok((await fs.stat(path.join(packageRoot, 'client.search.js'))).size < 64 * 1024, '全局搜索分片应保持轻量')
const languageSizes = await Promise.all(builtChunks.filter(name => name.includes('.lang.')).map(async name => (await fs.stat(path.join(packageRoot, name))).size))
assert.ok(languageSizes.every(size => size < 512 * 1024), '单个语言分片应保持轻量')

const patch = await fs.readFile(path.join(packageRoot, 'cordis.patch.yml'), 'utf8')
assert.match(patch, /-\s+id:\s*codekit/u)
assert.match(patch, /name:\s*dsh-codekit/u)
assert.match(patch, /ignoredDirectories:/u)
for (const directory of ['node_modules', '.git', 'vendor', 'dist', 'build', '__pycache__', '.idea', '.vscode']) {
  assert.ok(patch.includes(`- ${directory}`), `默认忽略配置应包含 ${directory}`)
}

const zh = JSON.parse(await fs.readFile(path.join(packageRoot, 'locale', 'zh.json'), 'utf8'))
const en = JSON.parse(await fs.readFile(path.join(packageRoot, 'locale', 'en.json'), 'utf8'))
for (const [locale, value] of [['zh', zh], ['en', en]]) {
  assert.equal(typeof value.meta?.title, 'string', `${locale} 缺少 meta.title`)
  assert.ok(value.meta.title.length > 0)
  assert.equal(typeof value.meta?.description, 'string', `${locale} 缺少 meta.description`)
  assert.ok(value.meta.description.length > 80)
  assert.equal(value.meta.detail, undefined, '没有预览图时不应声明 meta.detail')
  assert.equal(value.meta.title.includes('???'), false)
}

const iconPath = path.join(packageRoot, 'icon.svg')
const icon = await fs.readFile(iconPath, 'utf8')
const iconStat = await fs.stat(iconPath)
assert.ok(iconStat.size <= 256 * 1024, '图标应不超过 256 KiB')
assert.ok(iconStat.size < 4096, '图标应保持轻量')
assert.match(icon, /<svg\b/u)
assert.match(icon, /viewBox="0 0 36 36"/u)
for (const forbidden of ['<script', '<style', '<image', '<foreignObject', '<text', 'onload=', 'href="http']) {
  assert.equal(icon.includes(forbidden), false, `图标不应包含 ${forbidden}`)
}
assert.equal(icon.includes('\uFFFD'), false)

const clientSource = await fs.readFile(path.join(packageRoot, 'client.js'), 'utf8')
assert.match(clientSource, /id:\s*'dsh-codekit'/u)
assert.ok(clientSource.includes("require('@deepseek-ai/dsh-client-ui-primitives/client')"), '应复用原生菜单/弹层组件')
assert.equal(
  (clientSource.match(/require\('@deepseek-ai\/[^']+'\)/gu) ?? []).every(value => value === "require('@deepseek-ai/dsh-client-ui-primitives/client')"),
  true,
  '只加载原生 primitives，不加载其他 Harness Client 包',
)
assert.equal(clientSource.includes('from "@deepseek-ai/'), false)
assert.equal(clientSource.includes('???'), false)

const readme = await fs.readFile(path.join(packageRoot, 'README.md'), 'utf8')
assert.ok(readme.includes('阶段五'))
assert.ok(readme.includes('CodeMirror'))
assert.ok(readme.includes('Quick Open'))
assert.ok(readme.includes('全局搜索'))
assert.ok(readme.includes('替换'))
assert.ok(readme.includes('右键菜单'))
assert.ok(readme.includes('回收站'))
assert.equal(readme.includes('???'), false)
assert.equal(readme.includes('\uFFFD'), false)

// 宿主端出口的注册形态：只注册一条 prefix 文件接口路由。
assert.deepEqual(inject, ['webServer'])
const registered = []
let effects = 0
const fakeCtx = {
  get() {
    return { list: () => [], environments: { mainDirectory() { return '' }, get() { return undefined } } }
  },
  webServer: {
    register(options) {
      registered.push(options)
      return () => {}
    },
  },
  effect(callback) {
    effects += 1
    return callback()
  },
}
apply(fakeCtx, { ignoredDirectories: ['dist'] })
assert.equal(effects, 3, '应注册路由、路径索引释放与搜索服务释放三个 effect')
assert.equal(registered.length, 1)
assert.equal(registered[0].kind, 'prefix')
assert.equal(registered[0].path, '/dsh-codekit/api')
assert.equal(typeof registered[0].handler, 'function')

console.log('manifest: 全部断言通过')
