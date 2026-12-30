/**
 * 清单、本地化资源、按需分片与零依赖约束的静态检查。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { apply, inject } from '../index.js'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(await fs.readFile(path.join(packageRoot, 'package.json'), 'utf8'))

assert.equal(manifest.name, '@lumiacgn/dsh-codekit')
assert.equal(manifest.type, 'module')
assert.match(manifest.version, /^\d+\.\d+\.\d+/u)
assert.equal(manifest.private, undefined)
assert.equal(manifest.publishConfig?.access, 'public')
assert.equal(manifest.engines?.dsh, '^0.4.0-rc.1')
assert.equal(manifest.engines?.node, '>=20.19.0')
assert.equal(manifest.license, 'SEE LICENSE IN LICENSE', 'MITNC-1.0 应通过 LICENSE 文件交付')

const licenseText = await fs.readFile(path.join(packageRoot, 'LICENSE'), 'utf8')
assert.ok(licenseText.startsWith('MIT + NO CLAUDE License (MITNC-1.0)'))
assert.ok(licenseText.includes('SPDX-License-Identifier: LicenseRef-MITNC-1.0'))
assert.ok(licenseText.includes('NO CLAUDE EXCLUSION AND RESERVATION OF RIGHTS'))

for (const forbidden of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies']) {
  assert.equal(manifest[forbidden], undefined, `运行时不依赖外部安装的 ${forbidden}`)
}
assert.ok(manifest.devDependencies?.['@codemirror/state'])
assert.ok(manifest.devDependencies?.esbuild)
assert.equal(manifest.devDependencies?.['@codemirror/lint'], undefined, '未使用的 @codemirror/lint 应已移除')
assert.equal(Object.keys(manifest.devDependencies).some(name => /monaco/i.test(name)), false, '严禁引入 Monaco')

assert.deepEqual(manifest.dsh?.client?.external, ['@deepseek-ai/dsh-client-ui-primitives/client'])
assert.equal(manifest.dsh?.client?.platform, 'web')
assert.equal(manifest.dsh?.client?.immediately, true)
assert.ok(manifest.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-sidebar-right'))
assert.ok(manifest.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-session'))
assert.ok(manifest.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-conversation'))
assert.equal(manifest.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-sidebar'), false, '不应再注入左侧全局导航入口包')
assert.ok(manifest.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-slots'))
assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml')
assert.equal(manifest.exports['.'], './index.js')
assert.equal(manifest.exports['./client'], './client.js')
assert.equal(manifest.exports['./package.json'], './package.json')
assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
assert.equal(manifest.exports['./icon'], './icon.svg')

for (const file of ['index.js', 'client.js', 'client.*.js', 'cordis.patch.yml', 'src/host', 'docs', 'icon.svg', 'README.md', 'THIRD_PARTY_NOTICES.md', 'LICENSE']) {
  assert.ok(manifest.files.includes(file), `files 应包含 ${file}`)
  if (!file.includes('*')) await fs.access(path.join(packageRoot, file))
}
assert.ok(!manifest.files.some(file => file.includes('test')), '测试夹具不应进入插件包')
assert.ok(!manifest.files.includes('src'), '浏览器端源码不应进入发布包')
assert.ok(!manifest.files.includes('scripts'), '构建脚本不应进入发布包')

// 极轻启动壳验证
const shellStat = await fs.stat(path.join(packageRoot, 'client.js'))
assert.ok(shellStat.size < 8 * 1024, `启动壳 client.js 应保持极轻（实际 ${shellStat.size} bytes）`)

const rootEntries = await fs.readdir(packageRoot)
const builtChunks = rootEntries.filter(file => /^client\.(panel|editor|quickopen|search|terminal|devtools|lang\.[a-z]+)\.js$/u.test(file))
assert.ok(builtChunks.includes('client.panel.js'), '应存在按需加载的主面板分片')
assert.ok(builtChunks.includes('client.editor.js'))
assert.ok(builtChunks.includes('client.quickopen.js'))
assert.ok(builtChunks.includes('client.search.js'))
assert.ok(builtChunks.includes('client.terminal.js'), '应存在按需加载的终端分片')
assert.ok(builtChunks.includes('client.devtools.js'), '应存在按需加载的文本转换工具分片')
for (const language of ['php', 'xml', 'python', 'javascript', 'vue', 'html', 'css', 'sass', 'less', 'json', 'jsonc', 'sql', 'yaml', 'markdown', 'properties', 'shell']) {
  assert.ok(builtChunks.includes(`client.lang.${language}.js`), `应存在语言分片 ${language}`)
}
for (const chunk of builtChunks) {
  const source = await fs.readFile(path.join(packageRoot, chunk), 'utf8')
  assert.match(source, /window\.__ModuleLoader__\.load/u, `${chunk} 应使用 DSH 模块加载器格式`)
  assert.ok(source.includes("id: \"@lumiacgn/dsh-codekit\""), `${chunk} 应注册为 @lumiacgn/dsh-codekit`)
  assert.equal(source.includes('monaco-editor'), false, '构建产物不应包含 Monaco')
}

const editorStat = await fs.stat(path.join(packageRoot, 'client.editor.js'))
assert.ok(editorStat.size < 480 * 1024, `移除 lint 与冗余共享导出后 editor 分片应更精简（实际 ${editorStat.size} bytes）`)
assert.ok((await fs.stat(path.join(packageRoot, 'client.quickopen.js'))).size < 64 * 1024)
assert.ok((await fs.stat(path.join(packageRoot, 'client.search.js'))).size < 64 * 1024)
const terminalStat = await fs.stat(path.join(packageRoot, 'client.terminal.js'))
assert.ok(terminalStat.size < 400 * 1024, `终端分片应保持轻量且不含 WebGL（实际 ${terminalStat.size} bytes）`)
const devtoolsStat = await fs.stat(path.join(packageRoot, 'client.devtools.js'))
assert.ok(devtoolsStat.size < 128 * 1024, `文本转换分片应保持轻量（实际 ${devtoolsStat.size} bytes）`)
assert.ok((await fs.stat(path.join(packageRoot, 'client.panel.js'))).size < 264 * 1024)
const languageSizes = await Promise.all(builtChunks.filter(name => name.includes('.lang.')).map(async name => (await fs.stat(path.join(packageRoot, name))).size))
assert.ok(languageSizes.every(size => size < 512 * 1024))

const patch = await fs.readFile(path.join(packageRoot, 'cordis.patch.yml'), 'utf8')
assert.match(patch, /-\s+id:\s*codekit/u)
assert.match(patch, /name:\s*["']?@lumiacgn\/dsh-codekit["']?/u)
assert.match(patch, /ignoredDirectories:/u)
for (const directory of ['node_modules', '.git', 'vendor', 'dist', 'build', '__pycache__', '.idea', '.vscode']) {
  assert.ok(patch.includes(`- ${directory}`), `默认忽略配置应包含 ${directory}`)
}

for (const locale of ['zh', 'en']) {
  const value = JSON.parse(await fs.readFile(path.join(packageRoot, 'locale', `${locale}.json`), 'utf8'))
  assert.equal(typeof value.meta?.title, 'string')
  assert.ok(value.meta.title.length > 0)
  assert.equal(typeof value.meta?.description, 'string')
  assert.ok(value.meta.description.length > 40)
  assert.equal(value.meta.detail, locale === 'zh' ? 'docs/DETAIL.zh.md' : 'docs/DETAIL.md')
  await fs.access(path.join(packageRoot, value.meta.detail))
}

const iconPath = path.join(packageRoot, 'icon.svg')
const icon = await fs.readFile(iconPath, 'utf8')
assert.ok((await fs.stat(iconPath)).size < 4096)
assert.match(icon, /<svg\b/u)
assert.match(icon, /viewBox="0 0 36 36"/u)
for (const forbidden of ['<script', '<style', '<image', '<foreignObject', '<text', 'onload=', 'href="http']) {
  assert.equal(icon.includes(forbidden), false)
}

const clientSource = await fs.readFile(path.join(packageRoot, 'client.js'), 'utf8')
assert.match(clientSource, /id:\s*'@lumiacgn\/dsh-codekit'/u)
assert.ok(clientSource.includes('sidebarRightTabs.register'), '应注册到对话右侧分屏工具列表')
assert.ok(clientSource.includes('sidebar.right.pane.tab'), '应注册右侧分屏 tab 内容槽位')
assert.equal(clientSource.includes('sidebar.panellist'), false, '必须移除左侧全局导航入口')
assert.ok(clientSource.includes("require('@deepseek-ai/dsh-client-ui-primitives/client')"))
assert.equal(
  (clientSource.match(/require\('@deepseek-ai\/[^']+'\)/gu) ?? []).every(value => value === "require('@deepseek-ai/dsh-client-ui-primitives/client')"),
  true,
)

const readme = await fs.readFile(path.join(packageRoot, 'README.md'), 'utf8')
assert.ok(readme.includes('@lumiacgn/dsh-codekit'))
assert.ok(readme.includes('CodeMirror'))
assert.ok(readme.includes('Quick Open'))
assert.ok(readme.includes('MITNC-1.0'))
assert.equal(readme.includes('\uFFFD'), false)

// 确认 HANDOVER.md 已清理
await assert.rejects(fs.access(path.join(packageRoot, 'HANDOVER.md')))

// 宿主端出口注册形态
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
assert.equal(effects, 5)
assert.equal(registered.length, 1)
assert.equal(registered[0].kind, 'prefix')
assert.equal(registered[0].path, '/dsh-codekit/api')
assert.equal(typeof registered[0].handler, 'function')

console.log('manifest: 全部断言通过')
