/**
 * 全局搜索侧边栏组件：
 * - 刷新 / 全部折叠 / 清除按钮已合并到侧边栏标题栏，去除多余工具条；
 * - 搜索开关（Aa / ab / .* / AB / ⋯）独立成紧凑选项行，输入框享有 100% 宽度；
 * - 文件结果行仅展示父目录，避免重复文件名；操作按钮仅悬停/聚焦时显示不占空白。
 */

import { SEARCH_RESULT_LIMIT, parentPathOf } from '../utils.js'

function renderSearchSnippet(h, match) {
  const line = match.lineText
  const clipStart = Number.isFinite(match.clipStart) ? Math.max(0, match.clipStart) : 0
  const start = Math.max(0, Math.min(line.length, match.start - clipStart))
  const end = Math.max(start, Math.min(line.length, match.end - clipStart))
  const parts = []
  if (clipStart > 0) parts.push('…')
  if (end <= start) return line
  if (start > 0) parts.push(line.slice(0, start))
  parts.push(h('mark', { key: 'hit', className: 'dck-search-hit' }, line.slice(start, end)))
  if (end < line.length) parts.push(line.slice(end))
  const lineLength = Number.isFinite(match.lineLength) ? match.lineLength : clipStart + line.length
  if (clipStart + line.length < lineLength) parts.push('…')
  return parts
}

export function createSearchPane(React, { Icons, FileIcon }) {
  const h = React.createElement

  function SearchPane({ state, controller, t, searchInputRef, replaceInputRef }) {
    const search = state.search
    const scopeWorkspace = search.scopeWorkspaceId === null || search.scopeWorkspaceId === undefined
      ? null
      : state.workspaces.find(item => item.id === search.scopeWorkspaceId)
    const scopePathSuffix = typeof search.scopePathPrefix === 'string' && search.scopePathPrefix !== ''
      ? ` / ${search.scopePathPrefix}`
      : ''
    const groups = search.groups
    const hasResults = groups.length > 0
    const canReplaceAll = search.status === 'done'
      && search.query.length > 0
      && search.totalMatches > 0
      && search.truncated !== true
      && search.replacing !== true
    const canMatchReplace = search.query.length > 0
      && search.status === 'done'
      && search.replacing !== true
      && search.truncated !== true
    const searching = search.status === 'searching'
    const filterParts = []
    if (search.include.trim().length > 0) filterParts.push(t('searchActiveInclude', { value: search.include.trim() }))
    if (search.exclude.trim().length > 0) filterParts.push(t('searchActiveExclude', { value: search.exclude.trim() }))
    if (search.useIgnore === false) filterParts.push(t('searchActiveIgnoreOff'))
    const activeFiltersText = filterParts.length > 0
      ? t('searchAppliedFilters', { filters: filterParts.join(' · ') })
      : null
    const warningMessages = Array.isArray(search.warnings)
      ? search.warnings.filter(item => typeof item === 'string' && item.length > 0)
      : []
    const warningSummary = warningMessages.length > 0
      ? t('searchWarnings', {
        messages: `${warningMessages.slice(0, 3).map(item => (item.length > 160 ? `${item.slice(0, 160)}…` : item)).join('；')}${warningMessages.length > 3 ? ` ${t('searchWarningsMore', { count: warningMessages.length - 3 })}` : ''}`,
      })
      : null

    const form = h('div', { className: 'dck-search-form' },
      h('div', { className: 'dck-search-row' },
        h('button', {
          type: 'button',
          className: 'dck-search-toggle',
          title: t('searchToggleReplace'),
          'aria-label': t('searchToggleReplace'),
          'aria-expanded': search.showReplace,
          disabled: search.replacing,
          onClick: () => controller.setSearchPanelOption('showReplace', !search.showReplace),
        }, h('span', { className: `dck-chev${search.showReplace ? ' dck-chev-open' : ''}`, 'aria-hidden': true }, Icons.chevron(12))),
        h('div', { className: 'dck-search-field' },
          h('input', {
            ref: searchInputRef,
            type: 'text',
            value: search.query,
            placeholder: t('searchQueryPlaceholder'),
            'aria-label': t('searchQueryLabel'),
            'aria-keyshortcuts': 'Control+Shift+F',
            autoComplete: 'off',
            spellCheck: false,
            disabled: search.replacing === true,
            onChange: event => controller.setSearchField('query', event.target.value),
            onKeyDown: event => {
              if (event.isComposing === true || event.keyCode === 229) return
              if (event.key === 'Enter') {
                event.preventDefault()
                void controller.runSearch()
              }
            },
          }),
        ),
      ),
      search.showReplace === true
        ? h('div', { className: 'dck-search-row dck-search-replace-row' },
          h('div', { className: 'dck-search-field' },
            h('input', {
              ref: replaceInputRef,
              type: 'text',
              value: search.replacement,
              placeholder: t('searchReplacePlaceholder'),
              'aria-label': t('searchReplaceLabel'),
              'aria-keyshortcuts': 'Control+Shift+H',
              autoComplete: 'off',
              spellCheck: false,
              disabled: search.replacing === true,
              onChange: event => controller.setSearchField('replacement', event.target.value),
            }),
          ),
          h('button', {
            type: 'button',
            className: 'dck-search-replace-all',
            title: t('searchReplaceAll'),
            'aria-label': t('searchReplaceAll'),
            disabled: !canReplaceAll,
            onClick: () => { void controller.requestReplaceAll() },
          }, search.replacing === true
            ? h('span', { className: 'dck-spinner', 'aria-hidden': true })
            : Icons.replaceAll(14)),
        )
        : null,
      h('div', { className: 'dck-search-options' },
        h('button', {
          type: 'button',
          className: 'dck-search-opt',
          title: t('searchCase'),
          'aria-label': t('searchCase'),
          'aria-pressed': search.caseSensitive === true,
          disabled: search.replacing === true,
          onClick: () => controller.toggleSearchOption('caseSensitive'),
        }, 'Aa'),
        h('button', {
          type: 'button',
          className: 'dck-search-opt',
          title: t('searchWholeWord'),
          'aria-label': t('searchWholeWord'),
          'aria-pressed': search.wholeWord === true,
          disabled: search.replacing === true,
          onClick: () => controller.toggleSearchOption('wholeWord'),
        }, 'ab'),
        h('button', {
          type: 'button',
          className: 'dck-search-opt',
          title: t('searchRegex'),
          'aria-label': t('searchRegex'),
          'aria-pressed': search.regex === true,
          disabled: search.replacing === true,
          onClick: () => controller.toggleSearchOption('regex'),
        }, '.*'),
        search.showReplace === true
          ? h('button', {
            type: 'button',
            className: 'dck-search-opt',
            title: t('searchPreserveCase'),
            'aria-label': t('searchPreserveCase'),
            'aria-pressed': search.preserveCase === true,
            disabled: search.replacing === true,
            onClick: () => controller.toggleSearchOption('preserveCase'),
          }, 'AB')
          : null,
        h('button', {
          type: 'button',
          className: 'dck-search-opt dck-search-opt-filter',
          title: t('searchToggleFilters'),
          'aria-label': t('searchToggleFilters'),
          'aria-expanded': search.showFilters,
          disabled: search.replacing === true,
          onClick: () => controller.setSearchPanelOption('showFilters', !search.showFilters),
        }, '⋯'),
      ),
      search.showFilters === true
        ? h('div', { className: 'dck-search-filters' },
          h('label', { className: 'dck-search-filter' },
            h('span', null, t('searchIncludeLabel')),
            h('div', { className: 'dck-search-field' },
              h('input', {
                type: 'text',
                value: search.include,
                placeholder: t('searchIncludePlaceholder'),
                'aria-label': t('searchIncludeLabel'),
                autoComplete: 'off',
                spellCheck: false,
                disabled: search.replacing === true,
                onChange: event => controller.setSearchField('include', event.target.value),
              }),
            ),
          ),
          h('label', { className: 'dck-search-filter' },
            h('span', null, t('searchExcludeLabel')),
            h('div', { className: 'dck-search-field' },
              h('input', {
                type: 'text',
                value: search.exclude,
                placeholder: t('searchExcludePlaceholder'),
                'aria-label': t('searchExcludeLabel'),
                autoComplete: 'off',
                spellCheck: false,
                disabled: search.replacing === true,
                onChange: event => controller.setSearchField('exclude', event.target.value),
              }),
            ),
          ),
          h('label', { className: 'dck-search-ignore-toggle' },
            h('input', {
              type: 'checkbox',
              checked: search.useIgnore !== false,
              disabled: search.replacing === true,
              onChange: () => controller.toggleSearchOption('useIgnore'),
            }),
            h('span', null, t('searchUseIgnore')),
          ),
        )
        : null,
    )

    const resultRows = []
    for (const group of groups) {
      const workspaceCollapsed = search.collapsedWorkspaces[group.workspaceId] === true
      resultRows.push(h('div', { key: group.workspaceId, className: 'dck-search-workspace' },
        h('button', {
          type: 'button',
          className: 'dck-search-workspace-toggle',
          'aria-expanded': !workspaceCollapsed,
          onClick: () => controller.toggleSearchWorkspace(group.workspaceId),
        },
        h('span', { className: `dck-chev${workspaceCollapsed ? '' : ' dck-chev-open'}`, 'aria-hidden': true }, Icons.chevron(11)),
        h('span', { className: 'dck-search-workspace-name' }, group.workspaceTitle),
        h('span', { className: 'dck-search-badge' }, String(group.count)),
        ),
        workspaceCollapsed ? null : group.files.map(file => {
          const fileCollapsed = search.collapsedFiles[file.id] !== false
          const parentDir = parentPathOf(file.relativePath)
          return h('div', { key: file.id, className: 'dck-search-file' },
            h('div', { className: 'dck-search-file-head' },
              h('button', {
                type: 'button',
                className: 'dck-search-file-toggle',
                'aria-expanded': !fileCollapsed,
                title: file.relativePath,
                onClick: () => controller.toggleSearchFile(file.id),
              },
              h('span', { className: `dck-chev${fileCollapsed ? '' : ' dck-chev-open'}`, 'aria-hidden': true }, Icons.chevron(11)),
              h(FileIcon, { name: file.fileName, size: 15 }),
              h('span', { className: 'dck-search-file-name' }, file.fileName),
              parentDir !== '' ? h('span', { className: 'dck-search-file-path' }, parentDir) : null,
              h('span', { className: 'dck-search-badge' }, String(file.count)),
              ),
              h('button', {
                type: 'button',
                className: 'dck-search-file-action',
                title: t('searchReplaceFile'),
                'aria-label': `${t('searchReplaceFileLabel')} ${file.fileName}`,
                disabled: !canMatchReplace,
                onClick: () => { void controller.replaceSearchFile(file) },
              }, Icons.replaceAll(13)),
            ),
            fileCollapsed ? null : h('div', { className: 'dck-search-file-matches' },
              file.matches.map(match => h('div', { key: match.id, className: 'dck-search-match-row' },
                h('button', {
                  type: 'button',
                  className: 'dck-search-match',
                  title: `${file.relativePath}:${match.lineNumber}`,
                  onClick: () => { void controller.openSearchMatch(match) },
                },
                h('span', { className: 'dck-search-line' }, String(match.lineNumber)),
                h('span', { className: 'dck-search-snippet' }, renderSearchSnippet(h, match)),
                ),
                h('span', { className: 'dck-search-match-actions' },
                  h('button', {
                    type: 'button',
                    className: 'dck-search-match-action',
                    title: t('searchIgnoreMatch'),
                    'aria-label': `${t('searchIgnoreMatch')} ${file.fileName}:${match.lineNumber}:${match.column}`,
                    disabled: search.replacing === true,
                    onClick: () => controller.ignoreSearchMatch(match.id),
                  }, Icons.close(11)),
                  h('button', {
                    type: 'button',
                    className: 'dck-search-match-action',
                    title: t('searchReplaceMatch'),
                    'aria-label': `${t('searchReplaceMatch')} ${file.fileName}:${match.lineNumber}:${match.column}`,
                    disabled: !canMatchReplace,
                    onClick: () => { void controller.replaceSearchMatch(match) },
                  }, Icons.replaceAll(13)),
                ),
              )),
            ),
          )
        }),
      ))
    }

    const summaryText = searching
      ? (hasResults ? `${t('searchSearching')} · ${t('searchResultsSummary', { files: search.totalFiles, matches: search.totalMatches })}` : t('searchSearching'))
      : t('searchResultsSummary', { files: search.totalFiles, matches: search.totalMatches })

    return h('div', { className: 'dck-search-pane' },
      form,
      search.scopeWorkspaceId !== null && search.scopeWorkspaceId !== undefined
        ? h('div', { className: 'dck-search-scope', role: 'status' },
          h('span', { className: 'dck-search-scope-label' },
            t('searchScope', {
              workspace: scopeWorkspace?.title ?? search.scopeWorkspaceId,
              path: scopePathSuffix,
            }),
          ),
          h('button', {
            type: 'button',
            className: 'dck-link',
            disabled: search.replacing === true,
            onClick: () => controller.clearSearchScope(),
          }, t('searchScopeClear')),
        )
        : null,
      search.error !== null
        ? h('div', { className: 'dck-search-error', role: 'alert' }, search.error)
        : null,
      search.notice !== null
        ? h('div', { className: 'dck-search-notice', role: 'status' }, search.notice)
        : null,
      warningSummary !== null
        ? h('div', { className: 'dck-search-warning', role: 'status' }, warningSummary)
        : null,
      search.truncated === true
        ? h('div', { className: 'dck-search-warning', role: 'status' }, t('searchTruncated', { limit: SEARCH_RESULT_LIMIT }))
        : null,
      hasResults || searching || search.status === 'done'
        ? h('div', { className: 'dck-search-summary' },
          searching && !hasResults ? h('span', { className: 'dck-spinner', 'aria-hidden': true }) : null,
          h('span', null, summaryText),
          search.tool !== null && !searching
            ? h('span', { className: 'dck-search-summary-meta' }, t('searchTools', { tool: search.tool, time: search.tookMs ?? 0 }))
            : null,
        )
        : null,
      h('div', { className: 'dck-search-results dck-scroll', 'aria-busy': searching },
        resultRows.length > 0
          ? resultRows
          : searching
            ? h('div', { className: 'dck-search-empty', role: 'status' },
              h('span', { className: 'dck-spinner', 'aria-hidden': true }),
              h('span', null, t('searchSearching')),
            )
            : search.status === 'done'
              ? h('div', { className: 'dck-search-empty', role: 'status' },
                h('span', null, t('searchNoResults')),
                activeFiltersText !== null
                  ? h('span', { className: 'dck-search-active-filters' }, activeFiltersText)
                  : null,
              )
              : search.status === 'error'
                ? h('div', { className: 'dck-search-empty', role: 'status' }, t('searchErrorHint'))
                : h('div', { className: 'dck-search-empty' }, t('searchIdleHint')),
      ),
    )
  }

  return { SearchPane }
}
