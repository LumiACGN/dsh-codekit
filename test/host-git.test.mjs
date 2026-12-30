/**
 * 宿主端 Git 辅助服务测试：真实临时 Git 仓库 + 负缓存/大文件跳过/LRU/注入拦截/重置/标签/分支。
 */

import assert from 'node:assert/strict'
import { execFile as execFileCb } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { createGitService, parseBlamePorcelain, parseFileHistoryOutput } from '../src/host/git.js'

const execFile = promisify(execFileCb)
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempBase = path.join(packageRoot, 'test', '.tmp')
await fs.mkdir(tempBase, { recursive: true })
const fixtureRoot = await fs.mkdtemp(path.join(tempBase, 'git-'))
const repoDir = path.join(fixtureRoot, 'repo')
const outsidePlainRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-codekit-plain-'))
const plainDir = path.join(outsidePlainRoot, 'plain')
await fs.mkdir(repoDir, { recursive: true })
await fs.mkdir(plainDir, { recursive: true })

async function git(args, cwd = repoDir) {
  const { stdout } = await execFile('git', args, {
    cwd,
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Alice',
      GIT_AUTHOR_EMAIL: 'alice@example.com',
      GIT_COMMITTER_NAME: 'Alice',
      GIT_COMMITTER_EMAIL: 'alice@example.com',
    },
  })
  return stdout.trim()
}

// ------------------------------------------------------------ 解析单元测试
{
  const parsed = parseBlamePorcelain([
    '0123456789abcdef0123456789abcdef01234567 1 1 1',
    'author Zhang San',
    'author-mail <zhang@example.com>',
    'author-time 1700000000',
    'summary feat: 初始提交',
    'filename src/app.js',
    '\tconst x = 1',
  ].join('\n'))
  assert.equal(parsed.committed, true)
  assert.equal(parsed.short, '0123456')
  assert.equal(parsed.author, 'Zhang San')
  assert.equal(parsed.summary, 'feat: 初始提交')
  assert.equal(parsed.filePath, 'src/app.js')

  const uncommitted = parseBlamePorcelain('0000000000000000000000000000000000000000 1 2 1\nauthor Not Committed Yet\n\tlet y = 2')
  assert.deepEqual(uncommitted, { committed: false, line: 2 })

  const history = parseFileHistoryOutput(
    '\u001e0123456789abcdef0123456789abcdef01234567\u001f0123456\u001ffeat: hello\u001fbody text\u001fAlice\u001falice@example.com\u001f1700000000\u001f\u001f\n\nsrc/new.js\n',
    'fallback.js',
  )
  assert.equal(history.length, 1)
  assert.equal(history[0].subject, 'feat: hello')
  assert.equal(history[0].filePath, 'src/new.js')
}

// ------------------------------------------------------------ 真实仓库夹具
await git(['init', '-b', 'main'])
await git(['config', 'user.name', 'Alice'])
await git(['config', 'user.email', 'alice@example.com'])
await fs.mkdir(path.join(repoDir, 'src'), { recursive: true })
await fs.writeFile(path.join(repoDir, 'src', 'old.js'), 'line 1\nline 2\nline 3\nline 4\nline 5\nline 6\n', 'utf8')
await git(['add', '.'])
await git(['commit', '-m', 'feat: create old.js'])
const firstCommit = await git(['rev-parse', 'HEAD'])

await git(['mv', 'src/old.js', 'src/app.js'])
await fs.writeFile(path.join(repoDir, 'src', 'app.js'), 'line 1\nline 2 updated\nline 3\nline 4\nline 5\nline 6\nline 7\n', 'utf8')
await git(['add', '.'])
await execFile('git', ['-c', 'user.name=Bob', '-c', 'user.email=bob@example.com', 'commit', '-m', 'fix: rename and update app.js'], {
  cwd: repoDir,
  windowsHide: true,
})
const secondCommit = await git(['rev-parse', 'HEAD'])

// 第 3 次提交用于分页与 reset 测试
await fs.writeFile(path.join(repoDir, 'src', 'app.js'), 'line 1\nline 2 updated\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\n', 'utf8')
await git(['add', '.'])
await git(['commit', '-m', 'chore: add line 8'])
const thirdCommit = await git(['rev-parse', 'HEAD'])

// 大文件 > 1 MiB 跳过 Blame
await fs.writeFile(path.join(repoDir, 'large.txt'), 'a'.repeat(1024 * 1024 + 16), 'utf8')
// 二进制文件
await fs.writeFile(path.join(repoDir, 'bin.dat'), Buffer.from([1, 2, 0, 3, 4]))
await git(['add', 'bin.dat'])
await git(['commit', '-m', 'test: add binary'])
// 未跟踪文件
await fs.writeFile(path.join(repoDir, 'untracked.txt'), 'hello\n', 'utf8')
// 非 Git 工作区文件
await fs.writeFile(path.join(plainDir, 'notes.txt'), 'plain\n', 'utf8')

const ctx = {
  get(name) {
    if (name !== 'workspaceRegistry') return undefined
    return {
      list: () => [
        { id: 'ws-git', title: 'GitRepo', defaultEnvironmentId: 'env-git' },
        { id: 'ws-plain', title: 'Plain', defaultEnvironmentId: 'env-plain' },
      ],
      environments: {
        mainDirectory: id => (id === 'env-git' ? repoDir : plainDir),
        get: () => undefined,
      },
    }
  },
}

const service = createGitService(ctx, { maxFileBytes: 2 * 1024 * 1024, blameMaxFileBytes: 1024 * 1024 })
try {
  // 1. 内联 Blame：已提交行、未提交行、大文件跳过、非 Git 目录静默关闭
  const blame1 = await service.blameLine({ workspaceId: 'ws-git', path: 'src/app.js', line: 1 })
  assert.equal(blame1.supported, true)
  assert.equal(blame1.committed, true)
  assert.equal(blame1.author, 'Alice')
  assert.equal(blame1.summary, 'feat: create old.js')
  assert.equal(blame1.hash, firstCommit)

  const blame8 = await service.blameLine({ workspaceId: 'ws-git', path: 'src/app.js', line: 8 })
  assert.equal(blame8.committed, true)
  assert.equal(blame8.hash, thirdCommit)

  const blameLarge = await service.blameLine({ workspaceId: 'ws-git', path: 'large.txt', line: 1 })
  assert.deepEqual(blameLarge, { supported: false, reason: 'large-file', line: 1 })

  const blameNonGit = await service.blameLine({ workspaceId: 'ws-plain', path: 'notes.txt', line: 1 })
  assert.deepEqual(blameNonGit, { supported: false, reason: 'not-git-repo', line: 1 })

  const blameUntracked = await service.blameLine({ workspaceId: 'ws-git', path: 'untracked.txt', line: 1 })
  assert.equal(blameUntracked.supported, true)
  assert.equal(blameUntracked.committed, false)

  // 修改但未提交的行 → committed: false
  await fs.writeFile(path.join(repoDir, 'src', 'app.js'), 'line 1\nline 2 updated\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\nline 9 draft\n', 'utf8')
  await service.invalidateFileCache('ws-git', 'src/app.js')
  const blameDraft = await service.blameLine({ workspaceId: 'ws-git', path: 'src/app.js', line: 9 })
  assert.equal(blameDraft.supported, true)
  assert.equal(blameDraft.committed, false)
  // 还原工作区修改
  await git(['checkout', '--', 'src/app.js'])

  // 2. 提交详情
  const detail = await service.commitDetail({ workspaceId: 'ws-git', path: 'src/app.js', commit: secondCommit })
  assert.equal(detail.author, 'Bob')
  assert.equal(detail.subject, 'fix: rename and update app.js')

  // 3. 文件历史元信息与 --follow 分页加载
  const meta = await service.fileHistoryMeta({ workspaceId: 'ws-git', path: 'src/app.js' })
  assert.equal(meta.isRepo, true)
  assert.equal(meta.currentBranch, 'main')
  assert.ok(meta.branches.includes('main'))
  assert.ok(meta.authors.includes('Alice') && meta.authors.includes('Bob'))

  const page1 = await service.fileHistory({ workspaceId: 'ws-git', path: 'src/app.js', page: 1, pageSize: 2 })
  assert.equal(page1.commits.length, 2)
  assert.equal(page1.hasPrev, false)
  assert.equal(page1.hasNext, true)
  assert.equal(page1.commits[0].hash, thirdCommit)
  assert.equal(page1.commits[1].hash, secondCommit)

  const page2 = await service.fileHistory({ workspaceId: 'ws-git', path: 'src/app.js', page: 2, pageSize: 2 })
  assert.equal(page2.commits.length, 1)
  assert.equal(page2.hasPrev, true)
  assert.equal(page2.hasNext, false)
  assert.equal(page2.commits[0].hash, firstCommit)
  assert.equal(page2.commits[0].filePath, 'src/old.js', '--follow 应保留重命名前的历史文件路径')

  // 按作者与关键词筛选
  const bobOnly = await service.fileHistory({ workspaceId: 'ws-git', path: 'src/app.js', author: 'Bob' })
  assert.equal(bobOnly.commits.length, 1)
  assert.equal(bobOnly.commits[0].hash, secondCommit)

  const keywordOnly = await service.fileHistory({ workspaceId: 'ws-git', path: 'src/app.js', query: 'line 8' })
  assert.equal(keywordOnly.commits.length, 1)
  assert.equal(keywordOnly.commits[0].hash, thirdCommit)

  // 4. 提交 Diff（commit 模式 & worktree 模式）
  const commitDiff = await service.fileCommitDiff({
    workspaceId: 'ws-git',
    path: 'src/app.js',
    commit: thirdCommit,
    filePath: 'src/app.js',
    mode: 'commit',
  })
  assert.equal(commitDiff.added, 1)
  assert.match(commitDiff.text, /\+line 8/u)

  const worktreeDiff = await service.fileCommitDiff({
    workspaceId: 'ws-git',
    path: 'src/app.js',
    commit: secondCommit,
    filePath: 'src/app.js',
    mode: 'worktree',
  })
  assert.match(worktreeDiff.text, /\+line 8/u)

  // 5. 只读历史版本内容（文本 / 二进制 / 超限）
  const oldRev = await service.fileCommitContent({
    workspaceId: 'ws-git',
    path: 'src/app.js',
    commit: firstCommit,
    filePath: 'src/old.js',
  })
  assert.equal(oldRev.kind, 'text')
  assert.equal(oldRev.text, 'line 1\nline 2\nline 3\nline 4\nline 5\nline 6\n')

  const binRev = await service.fileCommitContent({
    workspaceId: 'ws-git',
    path: 'bin.dat',
    commit: await git(['rev-parse', 'HEAD']),
    filePath: 'bin.dat',
  })
  assert.equal(binRev.kind, 'binary')

  // 6. 安全校验：拒绝非法哈希、非法引用名、路径穿越
  await assert.rejects(
    service.commitDetail({ workspaceId: 'ws-git', path: 'src/app.js', commit: '--help' }),
    error => error.code === 'commit-invalid',
  )
  await assert.rejects(
    service.createTag({ workspaceId: 'ws-git', path: 'src/app.js', commit: thirdCommit, name: '-bad tag' }),
    error => error.code === 'tag-invalid',
  )
  await assert.rejects(
    service.createBranch({ workspaceId: 'ws-git', path: 'src/app.js', commit: thirdCommit, name: 'bad..branch' }),
    error => error.code === 'branch-invalid',
  )
  await assert.rejects(
    service.blameLine({ workspaceId: 'ws-git', path: '../plain/notes.txt', line: 1 }),
    error => error.code === 'invalid-path',
  )

  // 7. 创建 Tag 与 Branch
  const tagRes = await service.createTag({
    workspaceId: 'ws-git',
    path: 'src/app.js',
    commit: secondCommit,
    name: 'v0.1.0-test',
    message: 'test tag',
  })
  assert.equal(tagRes.ok, true)
  assert.equal(await git(['tag', '-l', 'v0.1.0-test']), 'v0.1.0-test')

  const branchRes = await service.createBranch({
    workspaceId: 'ws-git',
    path: 'src/app.js',
    commit: firstCommit,
    name: 'feature/from-old',
    checkout: false,
  })
  assert.equal(branchRes.ok, true)
  assert.ok((await git(['branch', '--list', 'feature/from-old'])).includes('feature/from-old'))

  // 8. Reset（soft 与 hard）
  const softRes = await service.reset({ workspaceId: 'ws-git', path: 'src/app.js', commit: thirdCommit, mode: 'soft' })
  assert.equal(softRes.ok, true)
  assert.equal(await git(['rev-parse', 'HEAD']), thirdCommit)
  await assert.rejects(
    service.reset({ workspaceId: 'ws-git', path: 'src/app.js', commit: thirdCommit, mode: 'mixed' }),
    error => error.code === 'invalid-reset-mode',
  )

  await assert.rejects(
    service.reset({ workspaceId: 'ws-git', path: 'src/app.js', commit: secondCommit, mode: 'hard' }),
    error => error.code === 'hard-reset-confirmation-required',
  )
  const hardRes = await service.reset({ workspaceId: 'ws-git', path: 'src/app.js', commit: secondCommit, mode: 'hard', confirmHard: true })
  assert.equal(hardRes.ok, true)
  assert.equal(await git(['rev-parse', 'HEAD']), secondCommit)
  assert.equal((await fs.readFile(path.join(repoDir, 'src', 'app.js'), 'utf8')).replace(/\r\n/gu, '\n'), 'line 1\nline 2 updated\nline 3\nline 4\nline 5\nline 6\nline 7\n')

  // 9. NUL 字符参数拒绝
  await assert.rejects(
    service.fileHistory({ workspaceId: 'ws-git', path: 'src/app.js', query: 'bad\0query' }),
    error => error.status === 400,
  )
  await assert.rejects(
    service.createTag({ workspaceId: 'ws-git', path: 'src/app.js', commit: secondCommit, name: 'v0.2.0-nul', message: 'msg\0nul' }),
    error => error.status === 400,
  )

  // 10. 禁止子目录工作区向上逃逸到祖先 Git 仓库
  const nestedWsDir = path.join(repoDir, 'nested-ws')
  await fs.mkdir(nestedWsDir, { recursive: true })
  await fs.writeFile(path.join(nestedWsDir, 'child.txt'), 'nested\n', 'utf8')
  const nestedCtx = {
    get(name) {
      if (name !== 'workspaceRegistry') return undefined
      return {
        list: () => [{ id: 'ws-nested', title: 'Nested', defaultEnvironmentId: 'env-n' }],
        environments: { mainDirectory: () => nestedWsDir, get: () => undefined },
      }
    },
  }
  const nestedService = createGitService(nestedCtx)
  try {
    const nestedBlame = await nestedService.blameLine({ workspaceId: 'ws-nested', path: 'child.txt', line: 1 })
    assert.deepEqual(nestedBlame, { supported: false, reason: 'not-git-repo', line: 1 }, '工作区子目录不得向上逃逸查询父仓库 blame')
    await assert.rejects(
      nestedService.reset({ workspaceId: 'ws-nested', path: 'child.txt', commit: secondCommit, mode: 'hard', confirmHard: true }),
      error => error.code === 'not-git-repo' || error.code === 'not-a-git-repo' || error.status === 403 || error.status === 400,
    )
  } finally {
    nestedService.dispose()
  }
} finally {
  service.dispose()
  await fs.rm(fixtureRoot, { recursive: true, force: true }).catch(() => {})
  await fs.rm(outsidePlainRoot, { recursive: true, force: true }).catch(() => {})
}

console.log('host-git: 全部断言通过')
