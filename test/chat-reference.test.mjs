/**
 * Add to Chat 引用格式测试（含 Windows 反斜杠、空格路径行号置于引号外与非法字符拒收）。
 */

import assert from 'node:assert/strict'

import { formatChatReference, normalizeRelativeSlashPath } from '../src/client/chat-reference.js'

assert.equal(normalizeRelativeSlashPath('.\\src\\app\\index.php'), 'src/app/index.php')
assert.equal(normalizeRelativeSlashPath('/src/app/index.php'), 'src/app/index.php')

// 1. 多行 / 单行 / 整文件 / 文件夹（无空格）
assert.deepEqual(
  formatChatReference({ relativePath: 'path/to/file.php', kind: 'file', fromLine: 12, toLine: 38 }),
  { ref: '@path/to/file.php:12-38', label: 'file.php:12-38', appearance: 'file', clipboardText: '@path/to/file.php:12-38' },
)
assert.deepEqual(
  formatChatReference({ relativePath: 'path\\to\\file.php', kind: 'file', fromLine: 12, toLine: 12 }),
  { ref: '@path/to/file.php:12', label: 'file.php:12', appearance: 'file', clipboardText: '@path/to/file.php:12' },
)
assert.deepEqual(
  formatChatReference({ relativePath: 'path/to/file.php', kind: 'file' }),
  { ref: '@path/to/file.php', label: 'file.php', appearance: 'file', clipboardText: '@path/to/file.php' },
)
assert.deepEqual(
  formatChatReference({ relativePath: 'path\\to\\dir', kind: 'folder' }),
  { ref: '@path/to/dir/', label: 'dir/', appearance: 'folder', clipboardText: '@path/to/dir/' },
)

// 2. 含空格路径：行号严格位于引号外
assert.equal(
  formatChatReference({ relativePath: 'dir name/file.php', kind: 'file', fromLine: 12, toLine: 38 })?.ref,
  '@"dir name/file.php":12-38',
)
assert.equal(
  formatChatReference({ relativePath: 'dir name/file.php', kind: 'file', fromLine: 12, toLine: 12 })?.ref,
  '@"dir name/file.php":12',
)
assert.equal(
  formatChatReference({ relativePath: 'dir name/file.php', kind: 'file' })?.ref,
  '@"dir name/file.php"',
)
assert.equal(
  formatChatReference({ relativePath: 'dir name/sub dir', kind: 'folder' })?.ref,
  '@"dir name/sub dir/"',
)

// 3. 非法字符与空路径拒收
assert.equal(formatChatReference({ relativePath: '' }), null)
assert.equal(formatChatReference({ relativePath: 'bad"file.js' }), null)
assert.equal(formatChatReference({ relativePath: 'bad\nfile.js' }), null)

console.log('chat-reference: 全部断言通过')
