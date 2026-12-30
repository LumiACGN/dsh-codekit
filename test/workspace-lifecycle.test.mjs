/**
 * 单活低内存生命周期纯函数测试：
 * - normalizeWorkspaceKey 跨平台路径规范化
 * - WorkspaceSnapshotLRU 5 个工作区上限与 LRU 淘汰
 * - DirtyDraftStore 单文件/总量保护、重命名与目录删除联动
 * - classifyLifecycleTransition 场景 A/B/C/D 与唤醒判定
 */

import assert from 'node:assert/strict'

import {
  WORKSPACE_SNAPSHOT_LRU_LIMIT,
  classifyLifecycleTransition,
  createDirtyDraftStore,
  createWorkspaceSnapshotLru,
  normalizeWorkspaceKey,
} from '../src/client/workspace-lifecycle.js'

// 1. 跨平台工作区键规范化
assert.equal(normalizeWorkspaceKey('D:\\Work\\Alpha\\', 'win32'), 'd:/work/alpha')
assert.equal(normalizeWorkspaceKey('d:/work/alpha///', 'win32'), 'd:/work/alpha')
assert.equal(normalizeWorkspaceKey('C:\\', 'win32'), 'c:/')
assert.equal(normalizeWorkspaceKey('/home/user/proj/', 'linux'), '/home/user/proj')
assert.equal(normalizeWorkspaceKey('   '), null)
assert.equal(normalizeWorkspaceKey(null), null)

// 2. Snapshot LRU：上限 5，访问刷新最近使用
assert.equal(WORKSPACE_SNAPSHOT_LRU_LIMIT, 5)
const lru = createWorkspaceSnapshotLru(5)
for (let i = 1; i <= 5; i += 1) {
  lru.set(`ws-${i}`, {
    expandedPaths: [`src-${i}`],
    openTabPaths: [`a${i}.js`],
    activeTabPath: `a${i}.js`,
    cursors: { [`a${i}.js`]: { line: i * 10, scrollTop: i * 100 } },
    searchQuery: `q${i}`,
  })
}
assert.equal(lru.size(), 5)
// 访问 ws-1 使其变成最新，再插入 ws-6 应淘汰 ws-2
assert.equal(lru.get('ws-1')?.searchQuery, 'q1')
lru.set('ws-6', { expandedPaths: [], openTabPaths: ['x.js'], activeTabPath: 'x.js', cursors: {}, searchQuery: 'q6' })
assert.equal(lru.size(), 5)
assert.equal(lru.has('ws-2'), false, '最久未使用的 ws-2 应被淘汰')
assert.equal(lru.has('ws-1'), true, '刚访问的 ws-1 应保留')
assert.equal(lru.has('ws-6'), true)

// 3. DirtyDraftStore：保存、恢复、重命名、前缀删除、单文件与总量保护
const drafts = createDirtyDraftStore({ maxFileBytes: 16, maxTotalBytes: 24 })
assert.deepEqual(drafts.set('ws-a', 'src/app.js', { text: '1234567890', mtimeMs: 111 }), { saved: true, bytes: 10 })
assert.deepEqual(drafts.get('ws-a', 'src/app.js'), { text: '1234567890', mtimeMs: 111, bytes: 10 })
assert.equal(drafts.set('ws-a', 'src/huge.js', { text: 'x'.repeat(20), mtimeMs: 1 }).saved, false, '超过单文件上限应拒绝')
// 再写 ws-b（10 bytes，总 20）
assert.equal(drafts.set('ws-b', 'b.js', { text: 'abcdefghij', mtimeMs: 2 }).saved, true)
// 再写 ws-b（10 bytes，超 24，优先淘汰其他工作区 ws-a 的草稿）
assert.equal(drafts.set('ws-b', 'b2.js', { text: 'klmnopqrst', mtimeMs: 3 }).saved, true)
assert.equal(drafts.has('ws-a', 'src/app.js'), false, '超总量时应优先逐出其他工作区旧草稿')
assert.equal(drafts.has('ws-b', 'b2.js'), true)
// 重命名与前缀删除
assert.equal(drafts.rename('ws-b', 'b.js', 'lib/b.js', false), 1)
assert.equal(drafts.has('ws-b', 'b.js'), false)
assert.equal(drafts.get('ws-b', 'lib/b.js')?.text, 'abcdefghij')
assert.equal(drafts.deleteUnder('ws-b', 'lib', true), 1)
assert.equal(drafts.has('ws-b', 'lib/b.js'), false)

// 4. 场景 A / B / C / D / wake 状态流转判定
assert.equal(
  classifyLifecycleTransition({ visible: true, sleeping: false, workspaceKey: 'd:/a' }, { visible: true, workspaceKey: 'd:/a' }),
  'same-workspace',
)
assert.equal(
  classifyLifecycleTransition({ visible: true, sleeping: false, workspaceKey: 'd:/a' }, { visible: true, workspaceKey: 'd:/b' }),
  'switch-workspace',
)
assert.equal(
  classifyLifecycleTransition({ visible: true, sleeping: false, workspaceKey: 'd:/a' }, { visible: true, workspaceKey: null }),
  'no-workspace',
)
assert.equal(
  classifyLifecycleTransition({ visible: true, sleeping: false, workspaceKey: 'd:/a' }, { visible: false, workspaceKey: 'd:/a' }),
  'hidden',
)
assert.equal(
  classifyLifecycleTransition({ visible: false, sleeping: true, workspaceKey: 'd:/a' }, { visible: true, workspaceKey: 'd:/a' }),
  'wake',
)

console.log('workspace-lifecycle: 全部断言通过')
