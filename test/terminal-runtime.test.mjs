/**
 * 终端运行时分包测试：校验 client.terminal.js 注册格式、零外部 require、无 WebGL、
 * 默认 scrollback = 1200 以及 XTERM_CSS 文本导出。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const chunkPath = path.join(packageRoot, 'client.terminal.js')
const source = fs.readFileSync(chunkPath, 'utf8')

const registrations = new Map()
const fakeWindow = {
  __ModuleLoader__: {
    load(registration) {
      const key = registration.chunk === undefined ? registration.id : `${registration.id}/${registration.chunk}`
      registrations.set(key, registration)
    },
  },
}

// 提供最小 DOM/window 兼容桩让 xterm 模块可安全求值
new Function('window', 'self', source)(fakeWindow, fakeWindow)
const registration = registrations.get('@lumiacgn/dsh-codekit/client.terminal.js')
assert.ok(registration, '应注册 client.terminal.js 分片')
assert.equal(registration.id, '@lumiacgn/dsh-codekit')
assert.equal(registration.deps, undefined, '终端分片不应有外部依赖')
assert.equal(/require\((["'])(?!\.\/)/u.test(source), false, '不应同步加载外部依赖')
assert.equal(source.includes('addon-webgl'), false, '严禁打包重型 WebGL 插件')

const runtime = registration.factory(() => {
  throw new Error('client.terminal.js 不应调用外部 require')
})
assert.equal(typeof runtime.createTerminalInstance, 'function')
assert.equal(typeof runtime.buildTerminalTheme, 'function')
assert.equal(runtime.DEFAULT_SCROLLBACK, 1200)
assert.equal(typeof runtime.XTERM_CSS, 'string')
assert.ok(runtime.XTERM_CSS.includes('.xterm'), '应导出 xterm.css 文本')
assert.equal(runtime.buildTerminalTheme(true).background, 'rgba(0, 0, 0, 0)')
assert.equal(runtime.buildTerminalTheme(true).cursor, '#7aaaff')
assert.equal(runtime.buildTerminalTheme(false).background, 'rgba(0, 0, 0, 0)')
assert.equal(runtime.buildTerminalTheme(false).cursor, '#4176e6')

console.log('terminal-runtime: 全部断言通过')
