/**
 * 单文件 Git 提交历史虚拟标签页组件。
 *
 * - 不新增侧边栏，直接作为主编辑区 `kind: 'history'` 标签页渲染；
 * - 后端分页（默认每页 25 条），点击某条提交按需懒加载该提交 Diff；
 * - 全部 Diff 行通过 React 文本节点渲染（零 innerHTML）；
 * - 关闭该标签页时控制器立即销毁 historyTabs[tabId] 释放内存。
 */

import { formatTimestamp } from '../utils.js'

function diffLineClass(line) {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git') || line.startsWith('index ')) {
    return 'dck-diff-line dck-diff-meta'
  }
  if (line.startsWith('@@')) return 'dck-diff-line dck-diff-hunk'
  if (line.startsWith('+')) return 'dck-diff-line dck-diff-add'
  if (line.startsWith('-')) return 'dck-diff-line dck-diff-del'
  return 'dck-diff-line'
}

export function createFileHistoryView(React, { Icons, PortalMenu }) {
  const h = React.createElement

  function FileHistoryView({ tab, history, controller, t }) {
    const [moreMenu, setMoreMenu] = React.useState(null)

    if (history === undefined || history === null) {
      return h('div', { className: 'dck-empty' },
        h('span', { className: 'dck-spinner', 'aria-hidden': true }),
        h('div', { className: 'dck-empty-hint' }, t('historyLoading')),
      )
    }

    const commits = history.commits ?? []
    const diff = history.diff ?? null

    const toolbar = h('div', { className: 'dck-history-bar' },
      h('div', { className: 'dck-history-search' },
        Icons.search(13),
        h('input', {
          type: 'text',
          value: history.query ?? '',
          placeholder: t('historySearchPlaceholder'),
          'aria-label': t('historySearchPlaceholder'),
          autoComplete: 'off',
          spellCheck: false,
          onChange: event => controller.setHistoryFilter(tab.id, { query: event.target.value }),
          onKeyDown: event => {
            if (event.isComposing === true || event.keyCode === 229) return
            if (event.key === 'Enter') {
              event.preventDefault()
              void controller.runHistorySearch(tab.id, { page: 1 })
            }
          },
        }),
      ),
      h('button', {
        type: 'button',
        className: 'dck-hist-btn',
        disabled: history.loading === true,
        onClick: () => { void controller.runHistorySearch(tab.id, { page: 1 }) },
      }, t('historySearchBtn')),
      h('select', {
        className: 'dck-history-select',
        'aria-label': t('historyAllBranches'),
        value: history.branch ?? '',
        disabled: history.loading === true,
        onChange: event => {
          controller.setHistoryFilter(tab.id, { branch: event.target.value })
          void controller.runHistorySearch(tab.id, { page: 1 })
        },
      },
      h('option', { value: '' },
        history.currentBranch ? t('historyCurrentBranch', { branch: history.currentBranch }) : 'HEAD'),
      h('option', { value: '__all__' }, t('historyAllBranches')),
      (history.branches ?? []).map(branch => h('option', { key: branch, value: branch }, branch)),
      ),
      h('select', {
        className: 'dck-history-select',
        'aria-label': t('historyAllAuthors'),
        value: history.author ?? '__all__',
        disabled: history.loading === true,
        onChange: event => {
          controller.setHistoryFilter(tab.id, { author: event.target.value })
          void controller.runHistorySearch(tab.id, { page: 1 })
        },
      },
      h('option', { value: '__all__' }, t('historyAllAuthors')),
      (history.authors ?? []).map(author => h('option', { key: author, value: author }, author)),
      ),
      h('button', {
        type: 'button',
        className: 'dck-hist-btn',
        disabled: history.loading === true,
        onClick: () => { void controller.clearHistoryFilters(tab.id) },
      }, t('historyClear')),
      h('button', {
        type: 'button',
        className: 'dck-hist-btn',
        disabled: history.loading === true,
        onClick: () => { void controller.refreshHistory(tab.id) },
      }, t('historyRefresh')),
    )

    if (history.notRepo === true) {
      return h('div', { className: 'dck-history' },
        toolbar,
        h('div', { className: 'dck-empty' },
          Icons.history(24),
          h('div', { className: 'dck-empty-hint' }, t('historyNotRepo')),
        ),
      )
    }

    const openMore = (event, commit) => {
      event.stopPropagation()
      const rect = event.currentTarget?.getBoundingClientRect?.()
      setMoreMenu({
        commit,
        x: rect ? rect.left : event.clientX,
        y: rect ? rect.bottom + 4 : event.clientY,
      })
    }

    const moreItems = moreMenu === null ? [] : [
      { id: 'diff-commit', label: t('historyDiffCommit') },
      { id: 'diff-worktree', label: t('historyDiffWorktree') },
      { id: 'open-revision', label: t('historyOpenRevision') },
      { type: 'separator', id: 'sep-more' },
      { id: 'copy-hash', label: t('blameCopyHash') },
    ]

    const selectedCommit = history.selectedCommit ?? null
    const listContent = history.loading === true && commits.length === 0
      ? h('div', { className: 'dck-empty' },
        h('span', { className: 'dck-spinner', 'aria-hidden': true }),
        h('div', { className: 'dck-empty-hint' }, t('historyLoading')),
      )
      : history.error !== null && history.error !== undefined
        ? h('div', { className: 'dck-search-error', role: 'alert' }, history.error)
        : commits.length === 0
          ? h('div', { className: 'dck-empty' },
            Icons.history(22),
            h('div', { className: 'dck-empty-hint' }, t('historyEmpty')),
          )
          : commits.map(commit => {
            const active = selectedCommit === commit.hash
            const timeText = formatTimestamp(commit.timestamp)
            return h('div', {
              key: commit.hash,
              className: `dck-history-row${active ? ' dck-history-row-active' : ''}`,
              role: 'button',
              tabIndex: 0,
              onClick: () => { void controller.selectHistoryCommit(tab.id, commit, 'commit') },
              onKeyDown: event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  void controller.selectHistoryCommit(tab.id, commit, 'commit')
                }
              },
            },
            h('div', { className: 'dck-history-main' },
              h('div', { className: 'dck-history-subject', title: commit.subject }, commit.subject || commit.short),
              h('div', { className: 'dck-history-meta' },
                t('historyAuthorOn', { author: commit.author || 'Unknown', time: timeText })),
            ),
            h('div', {
              className: 'dck-history-ops',
              onClick: event => event.stopPropagation(),
            },
            h('button', {
              type: 'button',
              className: 'dck-hash-pill',
              title: t('blameCopyHash'),
              'aria-label': `${t('blameCopyHash')} ${commit.short}`,
              onClick: () => { void controller.copyText(commit.hash, t('blameHashCopied')) },
            }, commit.short, Icons.copy(11)),
            h('button', {
              type: 'button',
              className: 'dck-hist-btn',
              onClick: () => controller.requestGitAction({
                tabId: tab.id,
                workspaceId: tab.workspaceId,
                path: tab.path,
                commit: commit.hash,
                short: commit.short,
                subject: commit.subject,
                action: 'soft',
              }),
            }, t('historySoft')),
            h('button', {
              type: 'button',
              className: 'dck-hist-btn dck-hist-btn-danger',
              onClick: () => controller.requestGitAction({
                tabId: tab.id,
                workspaceId: tab.workspaceId,
                path: tab.path,
                commit: commit.hash,
                short: commit.short,
                subject: commit.subject,
                action: 'hard',
              }),
            }, t('historyHard')),
            h('button', {
              type: 'button',
              className: 'dck-hist-btn',
              onClick: () => controller.requestGitAction({
                tabId: tab.id,
                workspaceId: tab.workspaceId,
                path: tab.path,
                commit: commit.hash,
                short: commit.short,
                subject: commit.subject,
                action: 'tag',
              }),
            }, t('historyTag')),
            h('button', {
              type: 'button',
              className: 'dck-hist-btn',
              onClick: () => controller.requestGitAction({
                tabId: tab.id,
                workspaceId: tab.workspaceId,
                path: tab.path,
                commit: commit.hash,
                short: commit.short,
                subject: commit.subject,
                action: 'branch',
              }),
            }, t('historyBranch')),
            h('button', {
              type: 'button',
              className: 'dck-hist-btn',
              'aria-haspopup': 'menu',
              onClick: event => openMore(event, commit),
            }, t('historyMore')),
            ),
            )
          })

    let diffPane = null
    if (diff !== null) {
      const selectedRecord = commits.find(item => item.hash === diff.commit) ?? {
        hash: diff.commit,
        short: diff.commit.slice(0, 7),
        filePath: diff.filePath ?? tab.path,
      }
      let diffBody
      if (diff.loading === true) {
        diffBody = h('div', { className: 'dck-empty' },
          h('span', { className: 'dck-spinner', 'aria-hidden': true }),
          h('div', { className: 'dck-empty-hint' }, t('historyDiffLoading')),
        )
      } else if (diff.error !== null && diff.error !== undefined) {
        diffBody = h('div', { className: 'dck-search-error', role: 'alert' }, diff.error)
      } else if (diff.binary === true) {
        diffBody = h('div', { className: 'dck-empty' }, h('div', { className: 'dck-empty-hint' }, t('historyDiffBinary')))
      } else if (diff.empty === true || String(diff.text ?? '').trim() === '') {
        diffBody = h('div', { className: 'dck-empty' }, h('div', { className: 'dck-empty-hint' }, t('historyDiffEmpty')))
      } else {
        const lines = String(diff.text ?? '').split(/\r?\n/u)
        diffBody = h('div', { className: 'dck-diff-scroll dck-scroll' },
          diff.truncated === true
            ? h('div', { className: 'dck-search-warning', role: 'status' }, t('historyDiffTruncated'))
            : null,
          lines.map((line, index) => h('div', { key: index, className: diffLineClass(line) }, line === '' ? ' ' : line)),
        )
      }
      diffPane = h('div', { className: 'dck-diff-pane' },
        h('div', { className: 'dck-diff-head' },
          h('span', { className: 'dck-diff-title' }, `${diff.commit.slice(0, 7)} · ${diff.filePath || tab.path}`),
          h('span', { className: 'dck-diff-stats' }, `+${diff.added ?? 0} -${diff.removed ?? 0}`),
          h('button', {
            type: 'button',
            className: `dck-hist-btn${diff.mode === 'commit' ? ' dck-on' : ''}`,
            onClick: () => { void controller.selectHistoryCommit(tab.id, selectedRecord, 'commit') },
          }, t('historyDiffCommit')),
          h('button', {
            type: 'button',
            className: `dck-hist-btn${diff.mode === 'worktree' ? ' dck-on' : ''}`,
            onClick: () => { void controller.selectHistoryCommit(tab.id, selectedRecord, 'worktree') },
          }, t('historyDiffWorktree')),
          h('button', {
            type: 'button',
            className: 'dck-hist-btn',
            onClick: () => {
              void controller.openRevisionTab({
                workspaceId: tab.workspaceId,
                path: tab.path,
                name: tab.targetName ?? tab.name,
                commit: diff.commit,
                filePath: diff.filePath || tab.path,
              })
            },
          }, t('historyOpenRevision')),
          h('button', {
            type: 'button',
            className: 'dck-tool',
            title: t('dialogClose'),
            'aria-label': t('dialogClose'),
            onClick: () => controller.closeHistoryDiff(tab.id),
          }, Icons.close(11)),
        ),
        diffBody,
      )
    }

    return h('div', { className: 'dck-history' },
      toolbar,
      h('div', { className: 'dck-history-body' },
        h('div', { className: 'dck-history-list dck-scroll' }, listContent),
        diffPane,
      ),
      h('div', { className: 'dck-history-foot' },
        h('span', { className: 'dck-history-page' }, t('historyPageInfo', { page: history.page ?? 1 })),
        h('button', {
          type: 'button',
          className: 'dck-hist-btn',
          disabled: history.loading === true || history.hasPrev !== true,
          onClick: () => { void controller.runHistorySearch(tab.id, { page: Math.max(1, (history.page ?? 1) - 1) }) },
        }, t('historyPrev')),
        h('button', {
          type: 'button',
          className: 'dck-hist-btn',
          disabled: history.loading === true || history.hasNext !== true,
          onClick: () => { void controller.runHistorySearch(tab.id, { page: (history.page ?? 1) + 1 }) },
        }, t('historyNext')),
      ),
      moreMenu !== null
        ? h(PortalMenu, {
          items: moreItems,
          anchorPoint: { x: moreMenu.x, y: moreMenu.y },
          onSelect: id => {
            const commit = moreMenu.commit
            setMoreMenu(null)
            if (id === 'diff-commit') void controller.selectHistoryCommit(tab.id, commit, 'commit')
            else if (id === 'diff-worktree') void controller.selectHistoryCommit(tab.id, commit, 'worktree')
            else if (id === 'open-revision') {
              void controller.openRevisionTab({
                workspaceId: tab.workspaceId,
                path: tab.path,
                name: tab.targetName ?? tab.name,
                commit: commit.hash,
                filePath: commit.filePath || tab.path,
              })
            } else if (id === 'copy-hash') void controller.copyText(commit.hash, t('blameHashCopied'))
          },
          onClose: () => setMoreMenu(null),
        })
        : null,
    )
  }

  return { FileHistoryView }
}
