/**
 * CodeKit 浏览器半入口。编辑器运行时与语言分片由 `require.async` 按需加载，
 * 主入口本身不打包 CodeMirror 或任何第三方 UI 组件。
 *
 * 挂载点：
 * - `sidebar.panellist`：DSH 侧边栏入口；
 * - `main`（key = codekit）：精简三栏代码浏览面板。
 *
 * 数据来自宿主端同源接口 `/dsh-codekit/api/*`。配色使用 DSH 主题令牌，
 * 布局、紧凑间距、边框与字体层级对齐 dsh-source-control；右键菜单与
 * 文件操作弹层通过 `dsh.client.external` 复用 DSH 原生 primitives，
 * 文件类型徽标仍为自绘的轻量 SVG。
 */

window.__ModuleLoader__.load({
  id: 'dsh-codekit',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'codekit'
    const API_PATH = '/dsh-codekit/api'
    const NS = 'codekit'

    const PREF_WIDTH = 'dsh-codekit.sidebar-width'
    const PREF_SHOW_IGNORED = 'dsh-codekit.show-ignored'
    const PREF_SIDEBAR = 'dsh-codekit.sidebar-visible'
    const PREF_RECENT = 'dsh-codekit.recent-files'
    const PREF_EXTERNAL_EDITOR = 'dsh-codekit.external-editor'
    const SIDEBAR_MIN = 190
    const SIDEBAR_MAX = 560
    const SIDEBAR_DEFAULT = 284
    const TREE_CONCURRENCY = 4
    const RECENT_LIMIT = 50
    const QUICK_DEBOUNCE_MS = 40
    const QUICK_RESULT_LIMIT = 50
    const PATH_INDEX_POLL_MS = 400
    const SEARCH_RESULT_LIMIT = 2000
    const SEARCH_DEBOUNCE_MS = 180
    const SEARCH_FLUSH_MS = 60
    const MAX_FILE_BYTES_FALLBACK = 2 * 1024 * 1024
    const LARGE_FILE_BYTES_FALLBACK = 1024 * 1024
    const NON_RETRYABLE_SAVE_ERRORS = new Set([
      'file-changed',
      'file-too-large',
      'version-required',
      'invalid-text',
      'not-a-file',
      'path-not-found',
      'path-not-relative',
      'path-outside-workspace',
      'invalid-path',
      'path-required',
      'permission-denied',
      'body-invalid',
      'body-too-large',
      'method-not-allowed',
      'unknown-endpoint',
      'unknown-action',
      'workspace-required',
      'workspace-not-found',
      'workspace-unavailable',
    ])
    const INLINE_INVALID_CHARS = /[<>:"/\\|?*\u0000-\u001f]/u
    const INLINE_RESERVED_NAMES = new Set([
      'CON', 'PRN', 'AUX', 'NUL',
      'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
      'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
    ])

    /**
     * 优先复用 DSH 原生组件（与 dsh-source-control 相同的加载方式）：
     * 右键菜单使用 PRIMITIVES.Menu，文件操作弹层使用 PRIMITIVES.Modal。
     * 原生组件不可用或渲染异常时退回与 source-control 对齐的本地浮层。
     */
    const PRIMITIVES = (() => {
      try {
        const loaded = require('@deepseek-ai/dsh-client-ui-primitives/client')
        return loaded !== null && typeof loaded === 'object' ? loaded : null
      } catch {
        return null
      }
    })()
    const SafeBoundary = typeof React.Component === 'function'
      ? class SafeBoundary extends React.Component {
        constructor(props) {
          super(props)
          this.state = { failed: false }
        }

        static getDerivedStateFromError() {
          return { failed: true }
        }

        render() {
          return this.state.failed ? (this.props.fallback ?? null) : this.props.children
        }
      }
      : function SafeBoundaryPassthrough(props) {
        return props.children ?? null
      }

    // ---------------------------------------------------------------- 文案

    const DICTIONARIES = {
      zh: {
        panel: '代码浏览',
        appName: 'CodeKit',
        explorer: '资源管理器',
        search: '全局搜索',
        activityLabel: '视图切换',
        editorLabel: '代码编辑区',
        quickPlaceholder: '快速搜索定位文件…',
        quickHint: 'Ctrl+P 快速定位文件；支持 文件名:行号 或 :行号 跳转到行',
        quickOpenLabel: '快速定位文件',
        quickInputPlaceholder: '输入文件名，或 文件名:行号；支持 :行号',
        quickKeysHint: '↑↓ 选择 · Enter 打开 · Esc 关闭',
        quickLoadingRuntime: '正在加载快速定位…',
        quickRuntimeError: '快速定位暂不可用：{message}',
        quickIndexLoading: '正在加载文件索引…',
        quickNoResults: '没有匹配的文件',
        quickNoRecent: '还没有最近打开的文件',
        refreshIndex: '刷新索引',
        indexBuilding: '正在更新索引…',
        indexReady: '索引就绪 · {count} 个文件',
        indexTruncated: '{count} 个工作区达到文件数上限',
        indexWorkspaceErrors: '{count} 个工作区扫描失败',
        indexError: '索引不可用：{message}',
        indexCacheError: '索引缓存不可用：{message}',
        recentlyOpened: '最近打开',
        quickLineJump: '回车跳转到当前文件第 {line} 行',
        quickLineJumpNamed: '回车打开并跳转到第 {line} 行',
        quickNoActiveFile: '没有可跳转的已打开文件',
        quickResultSummary: '显示前 {shown} / {total} 个匹配',
        quickRecentSummary: '最近打开 {shown} 个文件',
        quickSearching: '正在搜索…',
        refreshTree: '刷新文件树',
        collapseAll: '全部折叠',
        showIgnored: '显示已忽略项',
        hideIgnored: '隐藏已忽略项',
        resizeSidebar: '调整侧边栏宽度',
        loadingWorkspaces: '正在读取工作区…',
        loadingFolder: '正在读取目录…',
        emptyWorkspacesTitle: '没有可用的工作区',
        emptyWorkspacesHint: '请先在 DSH 中登记工作区，然后点击刷新。',
        emptyFolder: '空文件夹',
        emptyWorkspace: '空工作区',
        onlyIgnored: '仅包含已忽略项',
        retry: '重试',
        refresh: '刷新',
        ignored: '已忽略',
        noTabsTitle: '选择文件开始浏览',
        noTabsHint: '从左侧文件树打开文件，或按 Ctrl+P 快速定位；直接编辑并用 Ctrl+S 保存。打开的标签可右键关闭其他或全部。',
        welcomeShortcut: '按 Ctrl+P 快速定位文件（名称、路径或 文件名:行号）',
        tabsLabel: '已打开的文件',
        closeTab: '关闭',
        closeOthers: '关闭其他',
        closeAll: '关闭全部',
        saveFile: '保存文件',
        saving: '保存中…',
        unsaved: '未保存',
        saveFailed: '保存失败：{message}',
        closeUnsavedTitle: '关闭未保存的文件？',
        closeUnsavedSingle: '“{name}”有未保存的更改，关闭后这些更改将丢失。',
        closeUnsavedMany: '有 {count} 个文件包含未保存的更改，关闭后这些更改将丢失。',
        closeSavingSingle: '“{name}”正在保存，请等待保存完成后再关闭。',
        closeSavingMany: '有 {count} 个文件正在保存，请等待保存完成后再关闭。',
        closingPending: '正在确认文件状态，请稍候。',
        closeWithoutSaving: '不保存并关闭',
        cancel: '取消',
        largeFileMode: '大文件模式：已关闭代码折叠与语法高亮，保持纯文本编辑。',
        languageFallback: '语法高亮加载失败，已降级为纯文本：{message}',
        preparingEditor: '正在准备编辑器…',
        editorUnavailable: '编辑器运行时加载失败，当前以只读纯文本显示：{message}',
        retryEditor: '重试加载编辑器',
        breadcrumbsLabel: '文件路径',
        readOnly: '只读',
        opening: '正在读取文件…',
        fileLoadFailed: '文件读取失败',
        tooLargeTitle: '文件过大，已停止加载',
        tooLargeDetail: '文件大小 {size}，超过 {limit} 的预览上限。为避免占用过多内存，不会读取其内容。',
        binaryTitle: '无法预览此文件',
        binaryDetail: '这是二进制文件或非 UTF-8 文本（{size}），当前仅支持 UTF-8 文本文件。',
        binaryEncoding: '文件不是有效的 UTF-8 文本（{size}），当前仅支持 UTF-8 编码。',
        searchTitle: '全局搜索',
        searchHint: '跨工作区搜索文件内容并安全替换。按 Ctrl+Shift+F 聚焦搜索，Ctrl+Shift+H 展开替换。',
        searchRefresh: '刷新搜索',
        searchCollapseAll: '全部折叠结果',
        searchExpandAll: '全部展开结果',
        searchClear: '清除结果',
        searchQueryLabel: '搜索',
        searchQueryPlaceholder: '搜索',
        searchReplaceLabel: '替换',
        searchReplacePlaceholder: '替换',
        searchToggleReplace: '展开或折叠替换',
        searchToggleFilters: '展开或折叠文件过滤',
        searchCase: '区分大小写',
        searchWholeWord: '全字匹配',
        searchRegex: '使用正则表达式',
        searchPreserveCase: '保留大小写',
        searchUseIgnore: '使用忽略规则',
        searchReplaceAll: '全部替换（Replace All）',
        searchIncludeLabel: '包含的文件',
        searchIncludePlaceholder: '*.php, src/**, workspace:工作区名',
        searchScope: '搜索范围：{workspace}{path}',
        searchScopeClear: '清除范围',
        searchExcludeLabel: '排除的文件',
        searchExcludePlaceholder: '*.min.js, vendor/**, runtime/**',
        searchIdleHint: '输入搜索词开始跨工作区搜索。Ctrl+Shift+F 聚焦搜索，Ctrl+Shift+H 展开替换。',
        searchNoResults: '没有匹配结果',
        searchSearching: '正在搜索…',
        searchResultsSummary: '{files} 个文件中有 {matches} 处匹配',
        searchTruncated: '结果超过 {limit} 条，已显示前 {limit} 条，请缩小搜索范围后再替换。',
        searchIgnoreMatch: '忽略此条',
        searchReplaceMatch: '替换此条',
        searchReplaceFile: '替换该文件内全部匹配',
        searchReplaceFileLabel: '替换文件内全部匹配',
        searchReplaceConfirmTitle: '确认全部替换？',
        searchReplaceConfirmText: '将修改 {files} 个文件中的 {matches} 处匹配。已打开的标签会更新编辑器内容并保持未保存状态，未打开的文件会直接写回磁盘。',
        searchReplaceDone: '已替换 {files} 个文件中的 {matches} 处匹配。',
        searchReplacePartial: '已替换 {files} 个文件中的 {matches} 处匹配，部分文件未修改或已跳过。',
        searchNoReplaceTargets: '当前没有可替换的匹配。',
        searchReplaceStale: '目标匹配已发生变化，未执行替换；请刷新搜索。',
        searchReplaceFailed: '替换失败：{message}',
        searchFailed: '搜索失败：{message}',
        searchReplaceInProgress: '正在替换…',
        searchTruncatedNoReplace: '结果已截断，请先缩小搜索范围再执行替换。',
        searchReplaceBusy: '文件仍在加载或编辑器暂不可用，请稍后再替换。',
        searchReplaceRejected: '替换未执行（{reason}）。请检查文件是否仍存在、受支持且可写。',
        searchWarnings: '部分工作区或文件未能完成搜索：{messages}',
        searchWarningsMore: '等共 {count} 项',
        searchAppliedFilters: '当前过滤：{filters}',
        searchActiveInclude: '包含：{value}',
        searchActiveExclude: '排除：{value}',
        searchActiveIgnoreOff: '未使用忽略规则',
        searchErrorHint: '请修正上方提示中的搜索条件后重试。',
        searchUnknownWorkspace: '未找到工作区：{names}。请使用包含中的 workspace:工作区名 指定已登记工作区。',
        searchRuntimeError: '搜索运行时加载失败：{message}',
        searchTools: '引擎：{tool} · {time} ms',
        fileMenuNewFile: '新建文件',
        fileMenuNewFolder: '新建文件夹',
        fileMenuSearchWorkspace: '在此工作区中查找',
        fileMenuSearchFolder: '在此文件夹中查找',
        fileMenuCopyPath: '复制路径',
        fileMenuCopyRelativePath: '复制相对路径',
        fileMenuReveal: '在文件资源管理器中显示',
        fileMenuRefreshWorkspace: '刷新此工作区',
        fileMenuCollapseWorkspace: '折叠全部子目录',
        fileMenuRename: '重命名',
        fileMenuDelete: '删除',
        fileMenuOpen: '打开',
        fileMenuOpenExternal: '使用外部编辑器打开',
        inlineNameLabel: '文件或文件夹名称',
        inlineNameHint: '回车确认，Esc 取消',
        fileNameEmpty: '名称不能为空',
        fileNameTooLong: '名称过长',
        fileNameInvalid: '名称包含非法字符或格式不正确',
        fileNameReserved: '名称是系统保留名称',
        fileNameTrailing: '名称不能以空格或点结尾',
        fileNameSingleSegment: '此操作只支持单级名称，不能包含路径分隔符',
        fileNameConflict: '当前目录已存在同名项目',
        fileNameSaving: '文件正在保存，请等待保存完成后再重命名',
        folderLoadFailed: '无法展开目标文件夹',
        fileOpError: '操作失败：{message}',
        fileOpCreated: '已创建 {name}',
        fileOpRenamed: '已重命名为 {name}',
        fileOpDeletedTrash: '已将 {name} 移入回收站',
        fileOpDeletedPermanent: '已永久删除 {name}',
        fileOpIndexWarning: '操作已完成，但路径索引更新失败：{message}',
        fileOpCreateRefreshFailed: '已创建“{name}”，但目录刷新失败，请手动刷新文件树',
        fileOpRenameRefreshFailed: '已重命名为“{name}”，但目录刷新失败，请手动刷新文件树',
        fileOpRenameTabSyncFailed: '文件已重命名，但已打开的标签未能同步；请保留草稿并重新打开文件',
        fileOpCopied: '已复制路径',
        fileOpCopyFailed: '无法复制到剪贴板',
        deleteConfirmTitle: '确认删除？',
        deleteConfirmMessage: '将从工作区删除“{name}”。',
        deleteNonEmptyFolder: '“{name}”是非空文件夹，包含 {count} 项。',
        deleteToTrashHint: '该项将移入系统回收站，可在回收站中恢复。',
        deletePermanentHint: '当前环境不支持回收站，将永久删除，且无法恢复。',
        deleteOpenTabsWarning: '将关闭 {count} 个受影响的已打开标签。',
        deleteUnsavedTabsWarning: '其中 {dirty} 个标签有未保存修改，删除后这些修改将永久丢失。',
        deleteInProgress: '正在删除…',
        deletePermanentAction: '永久删除',
        deleteTrashAction: '移入回收站',
        editorSettingsTitle: 'CodeKit 设置',
        editorSettingsDescription: '配置文件树与外部编辑器行为',
        editorSettingsExternalLabel: '外部编辑器可执行文件路径',
        editorSettingsExternalPlaceholder: '例如 C:\\Program Files\\Microsoft VS Code\\Code.exe（留空使用插件配置或自动探测）',
        editorSettingsExternalHint: '留空时先使用插件配置，未配置则自动探测常见安装位置；Windows 只接受真实 .exe，不会通过 .cmd 启动器执行。手动填写可支持非默认安装目录。',
        editorSettingsDetected: '已探测到的编辑器',
        editorSettingsNoneDetected: '未探测到 VS Code / VS Code Insiders / Cursor，请手动填写可执行文件路径。',
        editorSettingsConfigPath: '插件配置中的路径：{path}',
        editorSettingsLoading: '正在探测…',
        editorSettingsSaving: '保存中…',
        editorSettingsSaved: '外部编辑器设置已保存',
        editorSettingsInvalid: '外部编辑器路径无效：{message}',
        editorSettingsConfigInvalid: '插件配置的外部编辑器路径无效：{message}',
        editorSettingsNoAvailable: '未检测到可用外部编辑器，请填写可执行文件路径，或检查插件配置后重试',
        dialogSave: '保存',
        dismissNotice: '关闭提示',
        invalidFileResponse: '文件接口返回了无法识别的结果',
      },
      en: {
        panel: 'Code browsing',
        appName: 'CodeKit',
        explorer: 'Explorer',
        search: 'Search',
        activityLabel: 'View switcher',
        editorLabel: 'Editor area',
        quickPlaceholder: 'Quick open a file…',
        quickHint: 'Ctrl+P quick open; supports file:line and :line jumps',
        quickOpenLabel: 'Quick open file',
        quickInputPlaceholder: 'Type a file name, or file:line; :line jumps in the current file',
        quickKeysHint: '↑↓ select · Enter open · Esc close',
        quickLoadingRuntime: 'Loading quick open…',
        quickRuntimeError: 'Quick open is unavailable: {message}',
        quickIndexLoading: 'Loading file index…',
        quickNoResults: 'No matching files',
        quickNoRecent: 'No recently opened files yet',
        refreshIndex: 'Refresh index',
        indexBuilding: 'Updating index…',
        indexReady: 'Index ready · {count} files',
        indexTruncated: '{count} workspaces hit the file limit',
        indexWorkspaceErrors: '{count} workspaces failed to scan',
        indexError: 'Index unavailable: {message}',
        indexCacheError: 'Index cache unavailable: {message}',
        recentlyOpened: 'recently opened',
        quickLineJump: 'Press Enter to jump to line {line} in the current file',
        quickLineJumpNamed: 'Press Enter to open and jump to line {line}',
        quickNoActiveFile: 'No open file to jump in',
        quickResultSummary: 'Top {shown} of {total} matches',
        quickRecentSummary: 'Recently opened · {shown} files',
        quickSearching: 'Searching…',
        refreshTree: 'Refresh file tree',
        collapseAll: 'Collapse all',
        showIgnored: 'Show ignored items',
        hideIgnored: 'Hide ignored items',
        resizeSidebar: 'Resize sidebar',
        loadingWorkspaces: 'Reading workspaces…',
        loadingFolder: 'Reading folder…',
        emptyWorkspacesTitle: 'No workspaces available',
        emptyWorkspacesHint: 'Register a workspace in DSH, then click refresh.',
        emptyFolder: 'Empty folder',
        emptyWorkspace: 'Empty workspace',
        onlyIgnored: 'Contains ignored items only',
        retry: 'Retry',
        refresh: 'Refresh',
        ignored: 'Ignored',
        noTabsTitle: 'Select a file to start browsing',
        noTabsHint: 'Open a file from the tree or press Ctrl+P to quick open; edit and save with Ctrl+S. Right-click a tab to close the others or all tabs.',
        welcomeShortcut: 'Press Ctrl+P to quick open (name, path, or file:line)',
        tabsLabel: 'Open files',
        closeTab: 'Close',
        closeOthers: 'Close others',
        closeAll: 'Close all',
        saveFile: 'Save file',
        saving: 'Saving…',
        unsaved: 'Unsaved',
        saveFailed: 'Save failed: {message}',
        closeUnsavedTitle: 'Close unsaved files?',
        closeUnsavedSingle: '"{name}" has unsaved changes. They will be lost if you close it.',
        closeUnsavedMany: '{count} files have unsaved changes. Those changes will be lost if you close them.',
        closeSavingSingle: '"{name}" is still saving. Wait for the save to finish before closing.',
        closeSavingMany: '{count} files are still saving. Wait for the saves to finish before closing.',
        closingPending: 'Checking the file state, please wait.',
        closeWithoutSaving: 'Close without saving',
        cancel: 'Cancel',
        largeFileMode: 'Large-file mode: code folding and syntax highlighting are off; plain-text editing remains available.',
        languageFallback: 'Syntax highlighting failed to load and fell back to plain text: {message}',
        preparingEditor: 'Preparing editor…',
        editorUnavailable: 'The editor runtime failed to load. Showing read-only plain text: {message}',
        retryEditor: 'Retry loading the editor',
        breadcrumbsLabel: 'File path',
        readOnly: 'Read-only',
        opening: 'Reading file…',
        fileLoadFailed: 'Could not read the file',
        tooLargeTitle: 'File too large to preview',
        tooLargeDetail: 'This file is {size}, above the {limit} preview limit. Its contents are not read, to keep memory use low.',
        binaryTitle: 'Preview unavailable',
        binaryDetail: 'This is a binary or non-UTF-8 file ({size}). Only UTF-8 text files are supported.',
        binaryEncoding: 'This file is not valid UTF-8 text ({size}). Only UTF-8 text is supported.',
        searchTitle: 'Search across workspaces',
        searchHint: 'Search file contents across workspaces and replace safely. Ctrl+Shift+F focuses search; Ctrl+Shift+H opens replace.',
        searchRefresh: 'Refresh search',
        searchCollapseAll: 'Collapse all results',
        searchExpandAll: 'Expand all results',
        searchClear: 'Clear results',
        searchQueryLabel: 'Search',
        searchQueryPlaceholder: 'Search',
        searchReplaceLabel: 'Replace',
        searchReplacePlaceholder: 'Replace',
        searchToggleReplace: 'Toggle replace',
        searchToggleFilters: 'Toggle file filters',
        searchCase: 'Match case',
        searchWholeWord: 'Match whole word',
        searchRegex: 'Use regular expression',
        searchPreserveCase: 'Preserve case',
        searchUseIgnore: 'Use ignore rules',
        searchReplaceAll: 'Replace All',
        searchIncludeLabel: 'Files to include',
        searchIncludePlaceholder: '*.php, src/**, workspace:name',
        searchScope: 'Search scope: {workspace}{path}',
        searchScopeClear: 'Clear scope',
        searchExcludeLabel: 'Files to exclude',
        searchExcludePlaceholder: '*.min.js, vendor/**, runtime/**',
        searchIdleHint: 'Type a query to search across workspaces. Ctrl+Shift+F focuses search; Ctrl+Shift+H opens replace.',
        searchNoResults: 'No matching results',
        searchSearching: 'Searching…',
        searchResultsSummary: '{matches} matches in {files} files',
        searchTruncated: 'More than {limit} results matched; showing the first {limit}. Narrow the search before replacing.',
        searchIgnoreMatch: 'Ignore this match',
        searchReplaceMatch: 'Replace this match',
        searchReplaceFile: 'Replace all matches in this file',
        searchReplaceFileLabel: 'Replace all in file',
        searchReplaceConfirmTitle: 'Replace all?',
        searchReplaceConfirmText: 'This will change {matches} matches in {files} files. Open tabs are updated in the editor and remain unsaved; closed files are written directly to disk.',
        searchReplaceDone: 'Replaced {matches} matches in {files} files.',
        searchReplacePartial: 'Replaced {matches} matches in {files} files; some files were skipped or already changed.',
        searchNoReplaceTargets: 'There are no replaceable matches.',
        searchReplaceStale: 'The target match changed; no replacement was made. Refresh the search.',
        searchReplaceFailed: 'Replace failed: {message}',
        searchFailed: 'Search failed: {message}',
        searchReplaceInProgress: 'Replacing…',
        searchTruncatedNoReplace: 'Results are truncated. Narrow the search before replacing.',
        searchReplaceBusy: 'The file is still loading or its editor is unavailable. Try replacing again shortly.',
        searchReplaceRejected: 'No replacement was made ({reason}). Check that the file still exists and is a supported, writable file.',
        searchWarnings: 'Some workspaces or files could not be searched: {messages}',
        searchWarningsMore: 'and {count} more',
        searchAppliedFilters: 'Active filters: {filters}',
        searchActiveInclude: 'Include: {value}',
        searchActiveExclude: 'Exclude: {value}',
        searchActiveIgnoreOff: 'Ignore rules off',
        searchErrorHint: 'Fix the search conditions reported above and try again.',
        searchUnknownWorkspace: 'Unknown workspace: {names}. Use workspace:name in Files to include with a registered workspace name.',
        searchRuntimeError: 'Failed to load the search runtime: {message}',
        searchTools: 'Engine: {tool} · {time} ms',
        fileMenuNewFile: 'New File',
        fileMenuNewFolder: 'New Folder',
        fileMenuSearchWorkspace: 'Find in Workspace',
        fileMenuSearchFolder: 'Find in Folder',
        fileMenuCopyPath: 'Copy Path',
        fileMenuCopyRelativePath: 'Copy Relative Path',
        fileMenuReveal: 'Reveal in File Explorer',
        fileMenuRefreshWorkspace: 'Refresh This Workspace',
        fileMenuCollapseWorkspace: 'Collapse All Subfolders',
        fileMenuRename: 'Rename',
        fileMenuDelete: 'Delete',
        fileMenuOpen: 'Open',
        fileMenuOpenExternal: 'Open with External Editor',
        inlineNameLabel: 'File or folder name',
        inlineNameHint: 'Enter to confirm, Esc to cancel',
        fileNameEmpty: 'Name cannot be empty',
        fileNameTooLong: 'Name is too long',
        fileNameInvalid: 'Name contains invalid characters or formatting',
        fileNameReserved: 'Name is reserved by the system',
        fileNameTrailing: 'Name cannot end with a space or dot',
        fileNameSingleSegment: 'This operation only accepts a single name without path separators',
        fileNameConflict: 'An item with this name already exists in this folder',
        fileNameSaving: 'This file is being saved. Wait for the save to finish before renaming it.',
        folderLoadFailed: 'Could not open the target folder',
        fileOpError: 'Operation failed: {message}',
        fileOpCreated: 'Created {name}',
        fileOpRenamed: 'Renamed to {name}',
        fileOpDeletedTrash: 'Moved {name} to the trash',
        fileOpDeletedPermanent: 'Permanently deleted {name}',
        fileOpIndexWarning: 'Operation completed, but the path index could not be updated: {message}',
        fileOpCreateRefreshFailed: 'Created “{name}”, but the folder failed to refresh. Refresh the file tree and try again.',
        fileOpRenameRefreshFailed: 'Renamed to “{name}”, but the folder failed to refresh. Refresh the file tree and try again.',
        fileOpRenameTabSyncFailed: 'The file was renamed, but open tabs could not be synchronized. Keep your draft and reopen the file.',
        fileOpCopied: 'Path copied',
        fileOpCopyFailed: 'Could not copy to the clipboard',
        deleteConfirmTitle: 'Delete?',
        deleteConfirmMessage: 'This will delete “{name}” from the workspace.',
        deleteNonEmptyFolder: '“{name}” is a non-empty folder containing {count} items.',
        deleteToTrashHint: 'This item will be moved to the system trash and can be restored from there.',
        deletePermanentHint: 'The trash is unavailable in this environment. This will permanently delete the item and cannot be undone.',
        deleteOpenTabsWarning: '{count} affected open tabs will be closed.',
        deleteUnsavedTabsWarning: '{dirty} of those tabs have unsaved changes that will be permanently lost.',
        deleteInProgress: 'Deleting…',
        deletePermanentAction: 'Delete Permanently',
        deleteTrashAction: 'Move to Trash',
        editorSettingsTitle: 'CodeKit Settings',
        editorSettingsDescription: 'Configure file tree and external editor behavior',
        editorSettingsExternalLabel: 'External editor executable path',
        editorSettingsExternalPlaceholder: 'e.g. C:\\Program Files\\Microsoft VS Code\\Code.exe (empty uses plugin config or auto-detection)',
        editorSettingsExternalHint: 'Leave empty to use the plugin config path first, then auto-detect common install locations. On Windows only real .exe files are accepted, never .cmd launchers. Set a path manually for non-default install locations.',
        editorSettingsDetected: 'Detected editors',
        editorSettingsNoneDetected: 'No VS Code, VS Code Insiders, or Cursor was detected. Enter an executable path manually.',
        editorSettingsConfigPath: 'Path from plugin config: {path}',
        editorSettingsLoading: 'Detecting…',
        editorSettingsSaving: 'Saving…',
        editorSettingsSaved: 'External editor preference saved',
        editorSettingsInvalid: 'Invalid external editor path: {message}',
        editorSettingsConfigInvalid: 'The external editor path in plugin config is invalid: {message}',
        editorSettingsNoAvailable: 'No usable external editor was found. Enter an executable path or check the plugin configuration and try again.',
        dialogSave: 'Save',
        dismissNotice: 'Dismiss notification',
        invalidFileResponse: 'The file service returned an unrecognized result.',
      },
    }

    // ------------------------------------------------------------ 基础工具

    function storageGet(key) {
      try {
        return typeof window !== 'undefined' && window.localStorage
          ? window.localStorage.getItem(key)
          : null
      } catch {
        return null
      }
    }

    function storageSet(key, value) {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem(key, String(value))
        }
      } catch {
        // 隐私模式或存储配额受限时不影响当前会话使用。
      }
    }

    function parentPathOf(relativePath) {
      const slash = relativePath.lastIndexOf('/')
      return slash < 0 ? '' : relativePath.slice(0, slash)
    }

    function baseNameOf(relativePath) {
      return relativePath.slice(relativePath.lastIndexOf('/') + 1)
    }

    function joinRelativePath(parentPath, name) {
      return parentPath === '' ? name : `${parentPath}/${name}`
    }

    function absoluteNodePath(workspacePath, relativePath) {
      const root = String(workspacePath ?? '')
      const windows = /^[A-Za-z]:[\\/]/u.test(root) || root.includes('\\')
      const separator = windows ? '\\' : '/'
      const trimmedRoot = root.replace(/[\\/]+$/u, '') || (windows ? root.slice(0, 3) : '/')
      const normalizedRoot = windows ? trimmedRoot.replace(/\//gu, '\\') : trimmedRoot
      if (relativePath === '') return normalizedRoot
      return `${normalizedRoot}${normalizedRoot.endsWith(separator) ? '' : separator}${relativePath.split('/').join(separator)}`
    }

    function inlineSegmentError(segment) {
      if (segment.length === 0) return 'fileNameEmpty'
      if (segment.length > 255) return 'fileNameTooLong'
      if (segment === '.' || segment === '..') return 'fileNameInvalid'
      if (INLINE_INVALID_CHARS.test(segment)) return 'fileNameInvalid'
      if (/[ .]$/u.test(segment)) return 'fileNameTrailing'
      if (INLINE_RESERVED_NAMES.has(segment.split('.')[0].toUpperCase())) return 'fileNameReserved'
      return null
    }

    function validateInlineName(mode, rawValue) {
      const value = String(rawValue ?? '').trim()
      if (value.length === 0) return { value, errorKey: 'fileNameEmpty' }
      if (value.length > 4096) return { value, errorKey: 'fileNameTooLong' }
      if (value.includes('\\')) return { value, errorKey: 'fileNameInvalid' }
      if (mode !== 'newFile' && value.includes('/')) return { value, errorKey: 'fileNameSingleSegment' }
      const segments = value.split('/')
      if (segments.some(segment => segment.length === 0)) return { value, errorKey: 'fileNameInvalid' }
      for (const segment of segments) {
        const errorKey = inlineSegmentError(segment)
        if (errorKey !== null) return { value, errorKey }
      }
      return { value, errorKey: null }
    }

    function clampSidebarWidth(value) {
      const numeric = Number(value)
      if (!Number.isFinite(numeric)) return SIDEBAR_DEFAULT
      return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(numeric)))
    }

    function nodeKey(workspaceId, relativePath) {
      return JSON.stringify([workspaceId, relativePath])
    }

    function errorText(error) {
      return error instanceof Error ? error.message : String(error)
    }

    function formatBytes(bytes) {
      const value = Number(bytes)
      if (!Number.isFinite(value) || value < 0) return '—'
      if (value < 1024) return `${Math.round(value)} B`
      const units = ['KB', 'MB', 'GB']
      let amount = value / 1024
      let unit = 0
      while (amount >= 1024 && unit < units.length - 1) {
        amount /= 1024
        unit += 1
      }
      return `${amount >= 10 ? Math.round(amount) : amount.toFixed(1)} ${units[unit]}`
    }

    function shortcutLabel(key = 'P') {
      try {
        if (typeof navigator === 'undefined') return `Ctrl ${key}`
        const platform = `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`
        return /Mac|iPhone|iPad|iPod/iu.test(platform) ? `⌘ ${key}` : `Ctrl ${key}`
      } catch {
        return `Ctrl ${key}`
      }
    }

    function localeCodeOf(locale) {
      try {
        const snapshot = locale?.getLocale?.()
        const id = typeof snapshot?.active === 'string' ? snapshot.active : snapshot?.id
        if (typeof id === 'string') return id.toLowerCase().startsWith('zh') ? 'zh' : 'en'
      } catch {
        // 读取 locale 失败时回退英文。
      }
      return 'en'
    }

    function sanitizeRecentFiles(input) {
      const result = []
      const seen = new Set()
      if (!Array.isArray(input)) return result
      for (const item of input) {
        if (item === null || typeof item !== 'object') continue
        if (typeof item.workspaceId !== 'string' || typeof item.relativePath !== 'string' || typeof item.fileName !== 'string') continue
        if (item.workspaceId.length === 0 || item.relativePath.length === 0 || item.fileName.length === 0) continue
        const key = nodeKey(item.workspaceId, item.relativePath)
        if (seen.has(key)) continue
        seen.add(key)
        result.push({
          workspaceId: item.workspaceId,
          relativePath: item.relativePath,
          fileName: item.fileName,
          openedAt: Number.isFinite(item.openedAt) ? item.openedAt : 0,
        })
        if (result.length >= RECENT_LIMIT) break
      }
      return result
    }

    function readRecentFiles() {
      const raw = storageGet(PREF_RECENT)
      if (raw === null) return []
      try {
        return sanitizeRecentFiles(JSON.parse(raw))
      } catch {
        return []
      }
    }

    function writeRecentFiles(files) {
      storageSet(PREF_RECENT, JSON.stringify(files.map(item => ({
        workspaceId: item.workspaceId,
        relativePath: item.relativePath,
        fileName: item.fileName,
        openedAt: item.openedAt,
      }))))
    }

    let editorRuntimePromise = null
    let quickOpenRuntimePromise = null
    let searchRuntimePromise = null

    /** 按需加载 CodeMirror 运行时；失败后允许下次重试。 */
    function loadEditorRuntime() {
      if (editorRuntimePromise !== null) return editorRuntimePromise
      if (typeof require?.async !== 'function') {
        return Promise.reject(new Error('编辑器模块加载不可用'))
      }
      editorRuntimePromise = Promise.resolve()
        .then(() => require.async('./client.editor.js'))
        .catch(error => {
          editorRuntimePromise = null
          throw error
        })
      return editorRuntimePromise
    }

    /** 按需加载 Quick Open 的模糊打分分片；失败后允许下次重试。 */
    function loadQuickOpenRuntime() {
      if (quickOpenRuntimePromise !== null) return quickOpenRuntimePromise
      if (typeof require?.async !== 'function') {
        return Promise.reject(new Error('快速定位模块加载不可用'))
      }
      quickOpenRuntimePromise = Promise.resolve()
        .then(() => require.async('./client.quickopen.js'))
        .catch(error => {
          quickOpenRuntimePromise = null
          throw error
        })
      return quickOpenRuntimePromise
    }

    /** 按需加载搜索/替换纯函数分片；失败后允许下次重试。 */
    function loadSearchRuntime() {
      if (searchRuntimePromise !== null) return searchRuntimePromise
      if (typeof require?.async !== 'function') {
        return Promise.reject(new Error('搜索运行时加载不可用'))
      }
      searchRuntimePromise = Promise.resolve()
        .then(() => require.async('./client.search.js'))
        .catch(error => {
          searchRuntimePromise = null
          throw error
        })
      return searchRuntimePromise
    }

    async function apiRequest(action, payload, options = {}) {
      let response
      try {
        response = await fetch(`${API_PATH}/${action}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload ?? {}),
          signal: options.signal,
        })
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        throw new Error('无法连接代码浏览接口，请刷新页面后重试')
      }
      let envelope = null
      try {
        envelope = await response.json()
      } catch {
        envelope = null
      }
      if (!response.ok || envelope?.ok !== true) {
        const message = typeof envelope?.error?.message === 'string' && envelope.error.message.length > 0
          ? envelope.error.message
          : `代码浏览接口请求失败（HTTP ${response.status}）`
        const error = new Error(message)
        error.code = envelope?.error?.code
        throw error
      }
      return envelope.value
    }

    /**
     * 读取搜索 NDJSON 流，每个事件交给 onEvent；AbortSignal 会中止 fetch 与宿主 rg/遍历进程。
     */
    async function apiStreamRequest(action, payload, options = {}) {
      let response
      try {
        response = await fetch(`${API_PATH}/${action}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload ?? {}),
          signal: options.signal,
        })
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        throw new Error('无法连接代码浏览接口，请刷新页面后重试')
      }
      if (!response.ok) {
        let envelope = null
        try { envelope = await response.json() } catch { envelope = null }
        const message = typeof envelope?.error?.message === 'string' && envelope.error.message.length > 0
          ? envelope.error.message
          : `代码浏览接口请求失败（HTTP ${response.status}）`
        const error = new Error(message)
        error.code = envelope?.error?.code
        throw error
      }
      const decoder = new TextDecoder()
      let pending = ''
      const consume = async text => {
        pending += text
        let newlineIndex
        while ((newlineIndex = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, newlineIndex).replace(/\r$/u, '')
          pending = pending.slice(newlineIndex + 1)
          if (line.trim().length === 0) continue
          const event = JSON.parse(line)
          if (typeof options.onEvent === 'function') await options.onEvent(event)
        }
      }
      if (response.body !== null && response.body !== undefined && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader()
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          await consume(decoder.decode(value, { stream: true }))
        }
      } else {
        const text = await response.text()
        await consume(decoder.decode())
        await consume(text)
      }
      pending += decoder.decode()
      if (pending.trim().length > 0) {
        const event = JSON.parse(pending)
        if (typeof options.onEvent === 'function') await options.onEvent(event)
      }
    }

    async function runPool(items, limit, worker) {
      let cursor = 0
      const size = Math.min(Math.max(1, limit), items.length)
      const workers = Array.from({ length: size }, async () => {
        while (true) {
          const index = cursor
          cursor += 1
          if (index >= items.length) return
          await worker(items[index], index)
        }
      })
      await Promise.all(workers)
    }

    function createStore(initial) {
      let state = initial
      const listeners = new Set()
      return {
        getState: () => state,
        setState(patch) {
          const next = typeof patch === 'function' ? patch(state) : patch
          if (next === null || next === undefined || Object.keys(next).length === 0) return
          state = { ...state, ...next }
          for (const listener of [...listeners]) listener()
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      }
    }

    // ---------------------------------------------------------------- 控制器

    function makeRootNode(workspace) {
      return {
        key: nodeKey(workspace.id, ''),
        workspaceId: workspace.id,
        name: workspace.title,
        path: '',
        kind: 'workspace',
        depth: 0,
        ignored: false,
        children: null,
        expanded: true,
        loading: false,
        error: null,
      }
    }

    function pruneHiddenIgnored(nodes) {
      const next = {}
      const stack = Object.values(nodes)
        .filter(node => node.kind === 'workspace')
        .map(node => node.key)
      while (stack.length > 0) {
        const key = stack.pop()
        const node = nodes[key]
        if (node === undefined) continue
        if (node.ignored) {
          next[key] = { ...node, expanded: false, children: null, loading: false, error: null }
          continue
        }
        next[key] = node
        for (const childKey of node.children ?? []) stack.push(childKey)
      }
      return next
    }

    /**
     * 创建浏览器端控制器。与 React 解耦，便于测试和明确释放资源。
     * @param {{ request: Function, t: (key: string, params?: object) => string, initialLocale?: string }} deps 依赖。
     * @returns {object} 控制器。
     */
    function createController({ request, streamSearch = apiStreamRequest, t, initialLocale = 'zh', notify = null }) {
      const storedWidth = storageGet(PREF_WIDTH)
      const storedIgnored = storageGet(PREF_SHOW_IGNORED)
      const storedSidebar = storageGet(PREF_SIDEBAR)
      const storedExternalEditor = storageGet(PREF_EXTERNAL_EDITOR) ?? ''
      const store = createStore({
        workspaces: [],
        nodes: {},
        tabs: [],
        activeTabId: null,
        files: {},
        view: 'explorer',
        sidebarVisible: storedSidebar !== '0',
        sidebarWidth: storedWidth === null ? SIDEBAR_DEFAULT : clampSidebarWidth(storedWidth),
        showIgnored: storedIgnored === '1',
        loading: false,
        booted: false,
        error: null,
        maxFileBytes: MAX_FILE_BYTES_FALLBACK,
        largeFileBytes: LARGE_FILE_BYTES_FALLBACK,
        ignoredDirectories: [],
        pendingClose: null,
        recentFiles: readRecentFiles(),
        pathIndex: {
          status: 'idle',
          files: [],
          revision: 0,
          generatedAt: null,
          building: false,
          total: 0,
          truncatedWorkspaces: [],
          workspaceErrors: [],
          error: null,
          cacheError: null,
        },
        search: {
          query: '',
          replacement: '',
          showReplace: false,
          showFilters: false,
          caseSensitive: false,
          wholeWord: false,
          regex: false,
          preserveCase: false,
          useIgnore: true,
          include: '',
          exclude: '',
          scopeWorkspaceId: null,
          scopePathPrefix: '',
          status: 'idle',
          groups: [],
          totalMatches: 0,
          totalFiles: 0,
          truncated: false,
          error: null,
          notice: null,
          warnings: [],
          tool: null,
          tookMs: null,
          collapsedWorkspaces: {},
          collapsedFiles: {},
          replacing: false,
          confirmReplaceAll: null,
          focusTarget: 'query',
          focusTick: 0,
        },
        contextMenu: null,
        inlineEdit: null,
        pendingDelete: null,
        fileNotice: null,
        fileNoticeTone: 'info',
        treeFocusRequest: null,
        editorSettings: {
          open: false,
          path: storedExternalEditor,
          draft: storedExternalEditor,
          detected: [],
          loading: false,
          saving: false,
          error: null,
          configPath: '',
          configError: null,
        },
      })

      let booted = false
      let disposed = false
      let bootPromise = null
      let refreshPromise = null
      let treeEpoch = 0
      let treeAbort = null
      let fileSequence = 0
      const fileSequences = new Map()
      const fileAborts = new Map()
      const editorOwners = new Map()
      const pendingRevealLines = new Map()
      const pendingEditorFocus = new Set()
      const pendingSearchMatches = new Map()
      const ignoredSearchMatchIds = new Set()
      let editorManager = null
      let editorLocale = initialLocale === 'zh' ? 'zh' : 'en'
      let pathIndexPromise = null
      let pathIndexTimer = null
      let pathIndexEpoch = 0
      let releasePathIndexRequested = false
      let searchRuntimeModule = null
      let searchEpoch = 0
      let searchAbort = null
      let searchTimer = null
      let searchFlushTimer = null
      let fileNoticeTimer = null

      function patchFile(id, patch) {
        store.setState(prev => {
          const file = prev.files[id]
          if (file === undefined || !prev.tabs.some(tab => tab.id === id)) return {}
          const patchValue = typeof patch === 'function' ? patch(file) : patch
          if (patchValue === null || patchValue === undefined) return {}
          return { files: { ...prev.files, [id]: { ...file, ...patchValue } } }
        })
      }

      function setEditorLocale(locale) {
        const next = typeof locale === 'string' && locale.toLowerCase().startsWith('zh') ? 'zh' : 'en'
        editorLocale = next
        if (editorManager !== null) editorManager.setLocale(next)
      }

      function ensureEditorManager(runtime) {
        if (editorManager !== null) return editorManager
        editorManager = runtime.createEditorWorkspace({
          loadChunk: specifier => require.async(specifier),
          getLocale: () => editorLocale,
          onDirtyChange: (id, dirty) => {
            patchFile(id, file => (file.dirty === dirty ? null : { dirty }))
          },
        })
        return editorManager
      }

      function pathIndexStateFrom(data, previous) {
        const files = []
        if (Array.isArray(data?.files)) {
          for (const item of data.files) {
            if (item === null || typeof item !== 'object') continue
            if (typeof item.workspaceId !== 'string' || typeof item.relativePath !== 'string' || typeof item.fileName !== 'string') continue
            files.push({
              workspaceId: item.workspaceId,
              relativePath: item.relativePath,
              fileName: item.fileName,
              lowerFileName: item.fileName.toLowerCase(),
            })
          }
        }
        const stats = data?.stats !== null && typeof data?.stats === 'object' ? data.stats : {}
        const truncatedWorkspaces = Array.isArray(stats.truncatedWorkspaces)
          ? stats.truncatedWorkspaces.filter(item => typeof item === 'string')
          : []
        const workspaceErrors = []
        if (Array.isArray(stats.workspaceErrors)) {
          for (const item of stats.workspaceErrors) {
            if (item === null || typeof item !== 'object') continue
            if (typeof item.workspaceId !== 'string' || typeof item.message !== 'string') continue
            workspaceErrors.push({ workspaceId: item.workspaceId, message: item.message })
          }
        }
        const building = data?.building === true
        return {
          status: building && files.length === 0 ? 'loading' : 'ready',
          files,
          revision: Number.isSafeInteger(data?.revision) ? data.revision : previous.revision,
          generatedAt: Number.isFinite(data?.generatedAt) ? data.generatedAt : previous.generatedAt,
          building,
          total: files.length,
          truncatedWorkspaces,
          workspaceErrors,
          error: typeof data?.error === 'string' && data.error.length > 0 ? data.error : null,
          cacheError: typeof data?.cacheError === 'string' && data.cacheError.length > 0 ? data.cacheError : null,
        }
      }

      function schedulePathIndexPoll(epoch) {
        if (pathIndexTimer !== null) clearTimeout(pathIndexTimer)
        pathIndexTimer = setTimeout(() => {
          pathIndexTimer = null
          if (!disposed && epoch === pathIndexEpoch) void loadPathIndex({ acquire: false })
        }, PATH_INDEX_POLL_MS)
      }

      function clearPathIndexState() {
        const current = store.getState().pathIndex
        if (current.files.length === 0 && current.status === 'idle' && current.building !== true) return
        store.setState(prev => ({
          pathIndex: {
            ...prev.pathIndex,
            status: 'idle',
            files: [],
            building: false,
            total: 0,
            truncatedWorkspaces: [],
            workspaceErrors: [],
            error: null,
            cacheError: null,
          },
        }))
      }

      function settlePathIndexRelease() {
        if (!releasePathIndexRequested) return
        if (pathIndexPromise !== null || store.getState().pathIndex.building === true) return
        releasePathIndexRequested = false
        clearPathIndexState()
      }

      async function prefetchPathIndex() {
        if (disposed || pathIndexPromise !== null) return
        try {
          await request('pathIndex', { includeFiles: false })
        } catch {
          // 预取只用于触发宿主缓存读取/后台重建，失败时等用户打开面板再显示错误。
        }
      }

      function releasePathIndex() {
        if (disposed) return
        if (pathIndexPromise !== null || store.getState().pathIndex.building === true) {
          releasePathIndexRequested = true
          return
        }
        releasePathIndexRequested = false
        clearPathIndexState()
      }

      async function loadPathIndex(options = {}) {
        if (disposed) return null
        if (options?.acquire !== false) releasePathIndexRequested = false
        if (pathIndexPromise !== null) return pathIndexPromise
        if (pathIndexTimer !== null) {
          clearTimeout(pathIndexTimer)
          pathIndexTimer = null
        }
        const epoch = pathIndexEpoch
        if (store.getState().pathIndex.status === 'idle') {
          store.setState(prev => ({ pathIndex: { ...prev.pathIndex, status: 'loading' } }))
        }
        const pending = (async () => {
          try {
            const data = await request('pathIndex', {})
            if (disposed || epoch !== pathIndexEpoch) return store.getState().pathIndex
            let next = null
            store.setState(prev => {
              next = pathIndexStateFrom(data, prev.pathIndex)
              return { pathIndex: next }
            })
            if (next?.building === true) schedulePathIndexPoll(epoch)
            return next
          } catch (error) {
            if (disposed || epoch !== pathIndexEpoch) return store.getState().pathIndex
            let next = null
            store.setState(prev => {
              next = {
                ...prev.pathIndex,
                status: prev.pathIndex.files.length > 0 ? 'ready' : 'error',
                building: false,
                error: errorText(error),
              }
              return { pathIndex: next }
            })
            return next
          } finally {
            if (pathIndexPromise === pending) {
              pathIndexPromise = null
              settlePathIndexRelease()
            }
          }
        })()
        pathIndexPromise = pending
        return pending
      }

      async function refreshPathIndex() {
        if (disposed) return null
        releasePathIndexRequested = false
        pathIndexEpoch += 1
        const epoch = pathIndexEpoch
        if (pathIndexTimer !== null) {
          clearTimeout(pathIndexTimer)
          pathIndexTimer = null
        }
        if (pathIndexPromise !== null) await pathIndexPromise.catch(() => {})
        if (disposed || epoch !== pathIndexEpoch) return store.getState().pathIndex
        store.setState(prev => ({ pathIndex: { ...prev.pathIndex, building: true, status: prev.pathIndex.files.length > 0 ? 'ready' : 'loading', error: null } }))
        try {
          const data = await request('refreshPathIndex', {})
          if (disposed || epoch !== pathIndexEpoch) return store.getState().pathIndex
          let next = null
          store.setState(prev => {
            next = pathIndexStateFrom(data, prev.pathIndex)
            return { pathIndex: next }
          })
          settlePathIndexRelease()
          return next
        } catch (error) {
          if (disposed || epoch !== pathIndexEpoch) return store.getState().pathIndex
          let next = null
          store.setState(prev => {
            next = {
              ...prev.pathIndex,
              status: prev.pathIndex.files.length > 0 ? 'ready' : 'error',
              building: false,
              error: errorText(error),
            }
            return { pathIndex: next }
          })
          settlePathIndexRelease()
          return next
        }
      }

      function recordRecentFile(workspaceId, relativePath, fileName) {
        if (disposed) return
        const key = nodeKey(workspaceId, relativePath)
        const previous = store.getState().recentFiles
        const next = [
          { workspaceId, relativePath, fileName, openedAt: Date.now() },
          ...previous.filter(item => nodeKey(item.workspaceId, item.relativePath) !== key),
        ].slice(0, RECENT_LIMIT)
        store.setState({ recentFiles: next })
        writeRecentFiles(next)
      }

      function applyPendingRevealLine(id) {
        const line = pendingRevealLines.get(id)
        if (line === undefined) return
        const state = store.getState()
        if (!state.tabs.some(tab => tab.id === id)) {
          pendingRevealLines.delete(id)
          return
        }
        const file = state.files[id]
        if (file?.status === 'text' && file.editorReady === true && editorManager !== null) {
          if (editorManager.revealLine(id, line) !== false) pendingRevealLines.delete(id)
          return
        }
        if (file !== undefined && (file.status === 'error' || file.status === 'binary' || file.status === 'too-large'
          || (file.status === 'text' && file.editorError !== null && file.editorError !== undefined))) {
          pendingRevealLines.delete(id)
        }
      }

      function applyPendingEditorFocus(id) {
        if (!pendingEditorFocus.has(id)) return false
        const state = store.getState()
        const tab = state.tabs.find(item => item.id === id)
        const file = state.files[id]
        if (tab === undefined) {
          pendingEditorFocus.delete(id)
          return false
        }
        if (file?.status === 'text' && file.editorReady === true && editorManager !== null) {
          if (editorManager.focus(id) === true) {
            pendingEditorFocus.delete(id)
            return true
          }
          return false
        }
        if (file !== undefined && (file.status === 'error' || file.status === 'binary' || file.status === 'too-large'
          || (file.status === 'text' && file.editorError !== null && file.editorError !== undefined))) {
          pendingEditorFocus.delete(id)
        }
        return false
      }

      function applyPendingSearchMatch(id) {
        const pending = pendingSearchMatches.get(id)
        if (pending === undefined) return false
        const state = store.getState()
        const tab = state.tabs.find(item => item.id === id)
        const file = state.files[id]
        if (tab === undefined) {
          pendingSearchMatches.delete(id)
          return false
        }
        if (file?.status === 'text' && file.editorReady === true && editorManager !== null) {
          const applied = typeof editorManager.highlightMatch === 'function'
            ? editorManager.highlightMatch(id, pending.lineNumber, pending.start, pending.end) !== false
            : editorManager.revealLine(id, pending.lineNumber) !== false
          if (applied) pendingSearchMatches.delete(id)
          return applied
        }
        if (file !== undefined && (file.status === 'error' || file.status === 'binary' || file.status === 'too-large'
          || (file.status === 'text' && file.editorError !== null && file.editorError !== undefined))) {
          pendingSearchMatches.delete(id)
        }
        return false
      }

      function notifyEditorMounted(id) {
        applyPendingSearchMatch(id)
        applyPendingEditorFocus(id)
      }

      function getEditorSelection() {
        const state = store.getState()
        const activeId = state.activeTabId
        if (activeId === null || editorManager === null) return ''
        const file = state.files[activeId]
        if (file?.status !== 'text' || file.editorReady !== true) return ''
        if (typeof editorManager.getSelectedText !== 'function') return ''
        return editorManager.getSelectedText(activeId)
      }

      function jumpToLine(tabId, line) {
        const numeric = Number(line)
        if (!Number.isFinite(numeric) || numeric < 1) return false
        const state = store.getState()
        if (!state.tabs.some(tab => tab.id === tabId)) return false
        pendingRevealLines.set(tabId, Math.trunc(numeric))
        applyPendingRevealLine(tabId)
        return true
      }

      async function openQuickFile(entry, line = null) {
        if (disposed || entry === null || typeof entry !== 'object') return false
        if (typeof entry.workspaceId !== 'string' || typeof entry.relativePath !== 'string' || typeof entry.fileName !== 'string') return false
        const id = nodeKey(entry.workspaceId, entry.relativePath)
        const numeric = Number(line)
        if (Number.isFinite(numeric) && numeric >= 1) pendingRevealLines.set(id, Math.trunc(numeric))
        pendingEditorFocus.add(id)
        await openFile({
          kind: 'file',
          workspaceId: entry.workspaceId,
          path: entry.relativePath,
          name: entry.fileName,
        })
        applyPendingRevealLine(id)
        const loaded = store.getState().files[id]
        if (loaded?.status === 'text') {
          applyPendingEditorFocus(id)
        } else if (loaded !== undefined) {
          pendingEditorFocus.delete(id)
        }
        return true
      }

      async function openSearchMatch(match) {
        if (disposed || match === null || typeof match !== 'object') return false
        if (typeof match.workspaceId !== 'string' || typeof match.relativePath !== 'string' || typeof match.fileName !== 'string') return false
        const id = nodeKey(match.workspaceId, match.relativePath)
        pendingSearchMatches.set(id, {
          lineNumber: Number(match.lineNumber) || 1,
          start: Number(match.start) || 0,
          end: Number(match.end) || 0,
        })
        pendingEditorFocus.add(id)
        await openFile({
          kind: 'file',
          workspaceId: match.workspaceId,
          path: match.relativePath,
          name: match.fileName,
        })
        applyPendingSearchMatch(id)
        const loaded = store.getState().files[id]
        if (loaded?.status === 'text') applyPendingEditorFocus(id)
        else if (loaded !== undefined) {
          pendingEditorFocus.delete(id)
          pendingSearchMatches.delete(id)
        }
        return true
      }

      async function ensureSearchRuntime() {
        if (searchRuntimeModule !== null) return searchRuntimeModule
        const module = await loadSearchRuntime()
        searchRuntimeModule = module
        return module
      }

      function cancelActiveSearch() {
        ignoredSearchMatchIds.clear()
        searchEpoch += 1
        if (searchTimer !== null) {
          clearTimeout(searchTimer)
          searchTimer = null
        }
        if (searchFlushTimer !== null) {
          clearTimeout(searchFlushTimer)
          searchFlushTimer = null
        }
        if (searchAbort !== null) {
          searchAbort.abort()
          searchAbort = null
        }
        if (fileNoticeTimer !== null) {
          clearTimeout(fileNoticeTimer)
          fileNoticeTimer = null
        }
      }

      function scheduleSearch() {
        if (disposed) return
        cancelActiveSearch()
        const query = store.getState().search.query
        if (query.length === 0) {
          store.setState(prev => ({
            search: {
              ...prev.search,
              status: 'idle',
              groups: [],
              totalMatches: 0,
              totalFiles: 0,
              truncated: false,
              error: null,
              notice: null,
              tool: null,
              tookMs: null,
              collapsedWorkspaces: {},
              collapsedFiles: {},
            },
          }))
          return
        }
        store.setState(prev => ({
          search: {
            ...prev.search,
            status: 'searching',
            groups: [],
            totalMatches: 0,
            totalFiles: 0,
            truncated: false,
            error: null,
            notice: null,
            warnings: [],
            tool: null,
            tookMs: null,
            collapsedWorkspaces: {},
            collapsedFiles: {},
            confirmReplaceAll: null,
          },
        }))
        searchTimer = setTimeout(() => {
          searchTimer = null
          void runSearch()
        }, SEARCH_DEBOUNCE_MS)
      }

      function searchRequestOptions(search) {
        return {
          query: search.query,
          caseSensitive: search.caseSensitive === true,
          wholeWord: search.wholeWord === true,
          regex: search.regex === true,
          include: search.include,
          exclude: search.exclude,
          useIgnore: search.useIgnore !== false,
          scopeWorkspaceId: search.scopeWorkspaceId ?? null,
          scopePathPrefix: search.scopePathPrefix ?? '',
        }
      }

      async function runSearch() {
        if (disposed) return null
        cancelActiveSearch()
        const epoch = searchEpoch
        const abort = new AbortController()
        searchAbort = abort
  const snapshot = store.getState()
  const search = snapshot.search
  const scopeWorkspaceId = typeof search.scopeWorkspaceId === 'string' && search.scopeWorkspaceId.length > 0
    ? search.scopeWorkspaceId
    : null
  const scopePathPrefix = typeof search.scopePathPrefix === 'string' ? search.scopePathPrefix : ''
  if (search.query.length === 0) {
          searchAbort = null
          return null
        }
        const finish = () => {
          if (searchAbort === abort) searchAbort = null
        }
        let runtime
        try {
          runtime = await ensureSearchRuntime()
        } catch (error) {
          finish()
          if (epoch !== searchEpoch || disposed) return null
          store.setState(prev => ({
            search: { ...prev.search, status: 'error', error: t('searchRuntimeError', { message: errorText(error) }) },
          }))
          return null
        }
        if (disposed || epoch !== searchEpoch) {
          finish()
          return null
        }
        let compiled
        try {
          compiled = runtime.compileSearchPattern({
            query: search.query,
            caseSensitive: search.caseSensitive,
            wholeWord: search.wholeWord,
            regex: search.regex,
          })
        } catch (error) {
          finish()
          store.setState(prev => ({
            search: { ...prev.search, status: 'error', error: t('searchFailed', { message: errorText(error) }) },
          }))
          return null
        }
        if (compiled === null) {
          finish()
          return null
        }
        const filters = runtime.parseSearchFilters(search.include, search.exclude)
        const workspaceOrder = new Map(snapshot.workspaces.map((workspace, index) => [workspace.id, index]))
        const workspaceTitles = new Map(snapshot.workspaces.map(workspace => [workspace.id, workspace.title]))
        const knownWorkspaceNames = new Set()
        for (const workspace of snapshot.workspaces) {
          knownWorkspaceNames.add(String(workspace.title).toLowerCase())
          knownWorkspaceNames.add(String(workspace.id).toLowerCase())
        }
  const unknownWorkspaces = [...filters.workspaceNames, ...(scopeWorkspaceId !== null && !knownWorkspaceNames.has(scopeWorkspaceId.toLowerCase())
    ? [scopeWorkspaceId]
    : [])].filter(name => !knownWorkspaceNames.has(name.toLowerCase()))
        if (unknownWorkspaces.length > 0) {
          finish()
          store.setState(prev => ({
            search: {
              ...prev.search,
              status: 'error',
              groups: [],
              totalMatches: 0,
              totalFiles: 0,
              truncated: false,
              error: t('searchUnknownWorkspace', { names: unknownWorkspaces.join('、') }),
              notice: null,
              warnings: [],
              tool: null,
              tookMs: null,
            },
          }))
          return null
        }
        const workspaceMap = new Map()
        const uniqueFiles = new Set()
        let totalMatches = 0
        const addMatch = event => {
          if (event === null || typeof event !== 'object') return false
          const workspaceId = event.workspaceId
          const relativePath = event.relativePath
          if (typeof workspaceId !== 'string' || typeof relativePath !== 'string') return false
          const workspaceTitle = workspaceTitles.get(workspaceId) ?? workspaceId
          let workspace = workspaceMap.get(workspaceId)
          if (workspace === undefined) {
            workspace = { workspaceId, workspaceTitle, count: 0, files: new Map() }
            workspaceMap.set(workspaceId, workspace)
          }
          const fileId = nodeKey(workspaceId, relativePath)
          let file = workspace.files.get(fileId)
          if (file === undefined) {
            file = {
              id: fileId,
              workspaceId,
              workspaceTitle,
              relativePath,
              fileName: relativePath.slice(relativePath.lastIndexOf('/') + 1),
              count: 0,
              matches: [],
            }
            workspace.files.set(fileId, file)
          }
          const lineNumber = Number(event.lineNumber) || 0
          const start = Number(event.start) || 0
          const end = Number(event.end) || 0
          const rawLineText = typeof event.lineText === 'string' ? event.lineText : ''
          let lineText = rawLineText
          let clipStart = Number.isFinite(event.clipStart) ? Math.max(0, Math.trunc(event.clipStart)) : null
          let lineLength = Number.isFinite(event.lineLength) ? Math.max(0, Math.trunc(event.lineLength)) : null
          let matchText = typeof event.matchText === 'string' ? event.matchText : ''
          let matchTextTruncated = event.matchTextTruncated === true
          if (clipStart === null || lineLength === null) {
            const snippet = runtime.makeMatchSnippet(rawLineText, start, end)
            lineText = snippet.lineText
            clipStart = snippet.clipStart
            lineLength = snippet.lineLength
            matchText = snippet.matchText
            matchTextTruncated = snippet.matchTextTruncated
          }
          lineLength = Math.max(lineLength, clipStart + lineText.length)
          file.matches.push({
            id: `${fileId}\u0000${lineNumber}\u0000${start}\u0000${end}`,
            workspaceId,
            workspaceTitle,
            relativePath,
            fileName: file.fileName,
            lineNumber,
            column: start + 1,
            start,
            end,
            lineText,
            clipStart,
            lineLength,
            matchText,
            matchTextTruncated,
          })
          file.count += 1
          workspace.count += 1
          uniqueFiles.add(fileId)
          totalMatches += 1
          return true
        }
        const makeGroups = () => [...workspaceMap.values()]
          .sort((left, right) => {
            const a = workspaceOrder.get(left.workspaceId) ?? Number.MAX_SAFE_INTEGER
            const b = workspaceOrder.get(right.workspaceId) ?? Number.MAX_SAFE_INTEGER
            return a !== b ? a - b : left.workspaceTitle.localeCompare(right.workspaceTitle)
          })
          .map(workspace => ({
            workspaceId: workspace.workspaceId,
            workspaceTitle: workspace.workspaceTitle,
            count: workspace.count,
            files: [...workspace.files.values()]
              .map(file => ({
                ...file,
                matches: [...file.matches].sort((a, b) => (a.lineNumber - b.lineNumber) || (a.start - b.start)),
              }))
              .sort((left, right) => left.relativePath.toLowerCase().localeCompare(right.relativePath.toLowerCase())),
          }))
        const publish = (status, extra = {}) => {
          if (disposed || epoch !== searchEpoch) return
          store.setState(prev => ({
            search: {
              ...prev.search,
              status,
              groups: makeGroups(),
              totalMatches,
              totalFiles: uniqueFiles.size,
              ...extra,
            },
          }))
        }
        const openTexts = []
        const skipFiles = []
        for (const tab of snapshot.tabs) {
          const file = snapshot.files[tab.id]
          if (file?.status !== 'text') continue
          if (file.editorReady !== true || editorManager === null || typeof editorManager.getRawText !== 'function') continue
          const raw = editorManager.getRawText(tab.id)
          if (typeof raw === 'string') {
            openTexts.push({ tab, text: raw })
            skipFiles.push({ workspaceId: tab.workspaceId, relativePath: tab.path })
          }
        }
        let localTruncated = false
        localLoop:
        for (const { tab, text } of openTexts) {
          if (scopeWorkspaceId !== null && tab.workspaceId !== scopeWorkspaceId) continue
          if (scopePathPrefix !== '' && !tab.path.startsWith(scopePathPrefix)) continue
          if (!runtime.workspaceMatchesFilters(tab.workspaceId, workspaceTitles.get(tab.workspaceId) ?? tab.workspaceId, filters)) continue
          if (!runtime.pathMatchesFilters(tab.path, filters)) continue
          const lines = text.split(/\r\n|\n|\r/u)
          for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
            if (epoch !== searchEpoch || disposed) return null
            const line = lines[lineIndex]
            for (const match of runtime.findMatchesInLine(line, compiled)) {
              if (match.end <= match.start) continue
              if (totalMatches >= SEARCH_RESULT_LIMIT) {
                localTruncated = true
                break localLoop
              }
              addMatch({
                workspaceId: tab.workspaceId,
                relativePath: tab.path,
                lineNumber: lineIndex + 1,
                start: match.start,
                end: match.end,
                lineText: line,
                matchText: match.text,
              })
            }
          }
        }
        if (totalMatches >= SEARCH_RESULT_LIMIT) localTruncated = true
        publish('searching', {
          error: null,
          notice: null,
          truncated: localTruncated,
          warnings: [],
          tool: null,
          tookMs: null,
          collapsedWorkspaces: {},
          collapsedFiles: {},
        })
        if (localTruncated) {
          finish()
          publish('done', { truncated: true, tool: 'node', tookMs: 0 })
          return null
        }
        const remaining = Math.max(0, SEARCH_RESULT_LIMIT - totalMatches)
        let hostDone = null
        let streamError = null
        const scheduleFlush = () => {
          if (searchFlushTimer !== null) return
          searchFlushTimer = setTimeout(() => {
            searchFlushTimer = null
            if (epoch === searchEpoch && !disposed) publish('searching')
          }, SEARCH_FLUSH_MS)
        }
        try {
          await streamSearch('searchText', {
            ...searchRequestOptions(search),
            skipFiles,
            maxResults: remaining,
          }, {
            signal: abort.signal,
            onEvent: event => {
              if (epoch !== searchEpoch || disposed) return
              if (event?.type === 'match') {
                if (totalMatches < SEARCH_RESULT_LIMIT && addMatch(event)) scheduleFlush()
              } else if (event?.type === 'done') {
                hostDone = event
              } else if (event?.type === 'error') {
                streamError = new Error(typeof event.message === 'string' ? event.message : '搜索流返回错误')
              }
            },
          })
          if (searchFlushTimer !== null) {
            clearTimeout(searchFlushTimer)
            searchFlushTimer = null
          }
          if (epoch !== searchEpoch || disposed) {
            finish()
            return null
          }
          if (streamError !== null) throw streamError
          finish()
          publish('done', {
            truncated: localTruncated || hostDone?.truncated === true || totalMatches >= SEARCH_RESULT_LIMIT,
            error: null,
            warnings: Array.isArray(hostDone?.errors) ? hostDone.errors : [],
            tool: hostDone?.tool ?? 'node',
            tookMs: Number.isFinite(hostDone?.tookMs) ? hostDone.tookMs : 0,
          })
          return null
        } catch (error) {
          if (searchFlushTimer !== null) {
            clearTimeout(searchFlushTimer)
            searchFlushTimer = null
          }
          finish()
          if (epoch !== searchEpoch || disposed || error?.name === 'AbortError') return null
          publish('error', { error: t('searchFailed', { message: errorText(error) }), truncated: false })
          return null
        }
      }

      function setSearchField(field, value) {
        if (field !== 'query' && field !== 'replacement' && field !== 'include' && field !== 'exclude') return
        if (store.getState().search.replacing) return
        const text = typeof value === 'string' ? value : String(value ?? '')
        store.setState(prev => ({
          search: {
            ...prev.search,
            [field]: text,
            notice: field === 'replacement' ? prev.search.notice : null,
            error: field === 'replacement' ? prev.search.error : null,
          },
        }))
        if (field !== 'replacement') scheduleSearch()
      }

      function toggleSearchOption(option) {
        const allowed = new Set(['caseSensitive', 'wholeWord', 'regex', 'preserveCase', 'useIgnore', 'showReplace', 'showFilters'])
        if (!allowed.has(option)) return
        if (store.getState().search.replacing) return
        store.setState(prev => ({
          search: { ...prev.search, [option]: prev.search[option] !== true },
        }))
        if (option !== 'preserveCase' && option !== 'showReplace' && option !== 'showFilters') scheduleSearch()
      }

      function setSearchPanelOption(option, value) {
        if (option !== 'showReplace' && option !== 'showFilters') return
        store.setState(prev => ({ search: { ...prev.search, [option]: Boolean(value) } }))
      }

      function openSearchPanel({ replace = false, prefill = null } = {}) {
        const normalized = typeof prefill === 'string' ? prefill.replace(/\r\n|\r|\n/gu, ' ') : ''
        const selected = normalized.length > 0 ? normalized.slice(0, 1024) : null
        store.setState(prev => ({
          view: 'search',
          sidebarVisible: true,
          search: {
            ...prev.search,
            ...(replace ? { showReplace: true } : {}),
            ...(selected !== null ? { query: selected, notice: null, error: null } : {}),
            focusTarget: replace ? 'replace' : 'query',
            focusTick: prev.search.focusTick + 1,
          },
        }))
        if (selected !== null) scheduleSearch()
      }

      function focusSearchInput(target = 'query') {
        store.setState(prev => ({
          view: 'search',
          sidebarVisible: true,
          search: {
            ...prev.search,
            ...(target === 'replace' ? { showReplace: true } : {}),
            focusTarget: target === 'replace' ? 'replace' : 'query',
            focusTick: prev.search.focusTick + 1,
          },
        }))
      }

      function clearSearchResults() {
        cancelActiveSearch()
        store.setState(prev => ({
          search: {
            ...prev.search,
            status: 'idle',
            groups: [],
            totalMatches: 0,
            totalFiles: 0,
            truncated: false,
            error: null,
            notice: null,
            warnings: [],
            tool: null,
            tookMs: null,
            collapsedWorkspaces: {},
            collapsedFiles: {},
            confirmReplaceAll: null,
          },
        }))
      }

      function toggleSearchWorkspace(workspaceId) {
        store.setState(prev => ({
          search: {
            ...prev.search,
            collapsedWorkspaces: {
              ...prev.search.collapsedWorkspaces,
              [workspaceId]: prev.search.collapsedWorkspaces[workspaceId] !== true,
            },
          },
        }))
      }

      function toggleSearchFile(fileId) {
        store.setState(prev => {
          const collapsed = prev.search.collapsedFiles[fileId] !== false
          return {
            search: {
              ...prev.search,
              collapsedFiles: { ...prev.search.collapsedFiles, [fileId]: !collapsed },
            },
          }
        })
      }

      function setAllSearchCollapsed(collapsed) {
        store.setState(prev => {
          const collapsedWorkspaces = {}
          const collapsedFiles = {}
          for (const group of prev.search.groups) {
            collapsedWorkspaces[group.workspaceId] = collapsed
            for (const file of group.files) collapsedFiles[file.id] = collapsed
          }
          return { search: { ...prev.search, collapsedWorkspaces, collapsedFiles } }
        })
      }

      function recomputeSearchGroups(groups) {
        const normalized = []
        let totalMatches = 0
        const fileIds = new Set()
        for (const group of groups) {
          if (group.files.length === 0) continue
          let count = 0
          for (const file of group.files) {
            fileIds.add(file.id)
            count += file.count
            totalMatches += file.count
          }
          normalized.push({ ...group, count })
        }
        return { groups: normalized, totalMatches, totalFiles: fileIds.size }
      }

      function removeSearchMatchById(matchId, notice = null) {
        store.setState(prev => {
          const groups = prev.search.groups.map(group => ({
            ...group,
            files: group.files.map(file => {
              const matches = file.matches.filter(match => match.id !== matchId)
              return { ...file, matches, count: matches.length }
            }).filter(file => file.matches.length > 0),
          }))
          const totals = recomputeSearchGroups(groups)
          return {
            search: {
              ...prev.search,
              ...totals,
              status: totals.totalMatches > 0 ? prev.search.status : 'done',
              notice: notice ?? prev.search.notice,
            },
          }
        })
      }

      function removeSearchFileById(fileId, notice = null) {
        store.setState(prev => {
          const groups = prev.search.groups.map(group => ({
            ...group,
            files: group.files.filter(file => file.id !== fileId),
          }))
          const totals = recomputeSearchGroups(groups)
          return {
            search: {
              ...prev.search,
              ...totals,
              status: totals.totalMatches > 0 ? prev.search.status : 'done',
              notice: notice ?? prev.search.notice,
            },
          }
        })
      }

      function openDocumentForReplacement(workspaceId, relativePath) {
        const state = store.getState()
        const id = nodeKey(workspaceId, relativePath)
        const tab = state.tabs.find(item => item.id === id)
        const file = state.files[id]
        if (tab === undefined) return null
        if (file?.status !== 'text' || file.editorReady !== true || editorManager === null
          || typeof editorManager.getRawText !== 'function' || typeof editorManager.setText !== 'function') {
          return { blocked: true, id }
        }
        const raw = editorManager.getRawText(id)
        return typeof raw === 'string' ? { id, raw } : { blocked: true, id }
      }

      function applyOpenReplacement(openDoc, mode, match = null) {
        const search = store.getState().search
        if (searchRuntimeModule === null) throw new Error('搜索运行时尚未加载')
        const compiled = searchRuntimeModule.compileSearchPattern({
          query: search.query,
          caseSensitive: search.caseSensitive,
          wholeWord: search.wholeWord,
          regex: search.regex,
        })
        if (compiled === null) return { changed: false, replacements: 0 }
        const result = mode === 'single'
          ? searchRuntimeModule.replaceSingleInText(
            openDoc.raw,
            compiled,
            match.lineNumber,
            match.start,
            match.end,
            search.replacement,
            search.preserveCase,
            match.matchTextTruncated === true ? undefined : match.matchText,
          )
          : searchRuntimeModule.replaceAllInText(openDoc.raw, compiled, search.replacement, search.preserveCase)
        const count = result.count ?? 0
        if (count === 0 || (mode === 'single' && result.changed !== true)) return { changed: false, replacements: 0 }
        if (editorManager.setText(openDoc.id, result.text) !== true) return { changed: false, replacements: 0 }
        return { changed: true, replacements: count, text: result.text }
      }

      /**
       * 替换后按同一搜索模式重新计算该文件在搜索中的全部匹配，
       * 修正同行后续匹配的列偏移与片段，避免保留陈旧位置。
       */
      function updateSearchFileFromText(fileId, text, notice = null) {
        if (searchRuntimeModule === null) return false
        const search = store.getState().search
        let compiled
        try {
          compiled = searchRuntimeModule.compileSearchPattern({
            query: search.query,
            caseSensitive: search.caseSensitive,
            wholeWord: search.wholeWord,
            regex: search.regex,
          })
        } catch {
          return false
        }
        if (compiled === null) return false
        let oldCount = 0
        for (const group of search.groups) {
          for (const file of group.files) {
            if (file.id === fileId) {
              oldCount = file.count
              break
            }
          }
        }
        const allowed = Math.max(0, SEARCH_RESULT_LIMIT - Math.max(0, search.totalMatches - oldCount))
        let overflow = false
        let found = false
        const groups = search.groups.map(group => ({
          ...group,
          files: group.files.map(file => {
            if (file.id !== fileId) return file
            found = true
            const matches = []
            const lines = String(text).split(/\r\n|\n|\r/u)
            matchLines: for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
              const line = lines[lineIndex]
              for (const match of searchRuntimeModule.findMatchesInLine(line, compiled)) {
                if (match.end <= match.start) continue
                const matchId = `${fileId}\u0000${lineIndex + 1}\u0000${match.start}\u0000${match.end}`
                if (ignoredSearchMatchIds.has(matchId)) continue
                if (matches.length >= allowed) {
                  overflow = true
                  break matchLines
                }
                const snippet = searchRuntimeModule.makeMatchSnippet(line, match.start, match.end)
                matches.push({
                  id: matchId,
                  workspaceId: file.workspaceId,
                  workspaceTitle: file.workspaceTitle,
                  relativePath: file.relativePath,
                  fileName: file.fileName,
                  lineNumber: lineIndex + 1,
                  column: match.start + 1,
                  start: match.start,
                  end: match.end,
                  lineText: snippet.lineText,
                  clipStart: snippet.clipStart,
                  lineLength: snippet.lineLength,
                  matchText: snippet.matchText,
                  matchTextTruncated: snippet.matchTextTruncated,
                })
              }
            }
            return { ...file, matches, count: matches.length }
          }).filter(file => file.id !== fileId || file.count > 0),
        }))
        if (!found) return false
        const totals = recomputeSearchGroups(groups)
        store.setState(prev => ({
          search: {
            ...prev.search,
            ...totals,
            status: 'done',
            truncated: prev.search.truncated === true || overflow,
            notice: notice ?? prev.search.notice,
          },
        }))
        return true
      }

      async function replaceSearchMatch(match) {
        if (disposed || match === null || typeof match !== 'object') return false
        const initial = store.getState().search
        if (initial.replacing || initial.query.length === 0) return false
        if (initial.truncated) {
          store.setState(prev => ({ search: { ...prev.search, notice: t('searchTruncatedNoReplace') } }))
          return false
        }
        if (initial.status === 'searching') return false
        const epoch = searchEpoch
        store.setState(prev => ({ search: { ...prev.search, replacing: true, notice: null, error: null } }))
        try {
          await ensureSearchRuntime()
          const search = store.getState().search
          const open = openDocumentForReplacement(match.workspaceId, match.relativePath)
          if (open?.blocked === true) {
            store.setState(prev => ({ search: { ...prev.search, notice: t('searchReplaceBusy') } }))
            return false
          }
          let outcome
          if (open !== null) {
            outcome = applyOpenReplacement(open, 'single', match)
          } else {
            const data = await request('replaceSearch', {
              mode: 'single',
              ...searchRequestOptions(search),
              replacement: search.replacement,
              preserveCase: search.preserveCase,
              workspaceId: match.workspaceId,
              relativePath: match.relativePath,
              lineNumber: match.lineNumber,
              start: match.start,
              end: match.end,
              matchText: match.matchTextTruncated === true ? undefined : match.matchText,
            })
            const result = Array.isArray(data?.results) ? data.results[0] : null
            outcome = {
              changed: result?.changed === true,
              replacements: result?.replacements ?? 0,
              reason: typeof result?.reason === 'string' ? result.reason : null,
            }
          }
          if (outcome.changed) {
            const notice = t('searchReplaceDone', { files: 1, matches: outcome.replacements })
            if (epoch !== searchEpoch) return true
            const fileId = open?.id ?? nodeKey(match.workspaceId, match.relativePath)
            let text = typeof outcome.text === 'string' ? outcome.text : null
            if (text === null) {
              try {
                const read = await request('readFile', {
                  workspaceId: match.workspaceId,
                  path: match.relativePath,
                })
                if (read?.kind === 'text' && typeof read.text === 'string') text = read.text
              } catch {
                // 读取失败时退化为移除当前匹配，剩余结果由用户手动刷新。
              }
            }
            if (text === null || !updateSearchFileFromText(fileId, text, notice)) {
              removeSearchMatchById(match.id, notice)
            }
            return true
          }
          const reason = outcome.reason
          if (epoch !== searchEpoch) return false
          store.setState(prev => ({
            search: {
              ...prev.search,
              notice: reason !== null && reason !== 'stale' && reason !== 'no-match'
                ? t('searchReplaceRejected', { reason })
                : t('searchReplaceStale'),
            },
          }))
          return false
        } catch (error) {
          if (epoch !== searchEpoch) return false
          store.setState(prev => ({
            search: { ...prev.search, error: t('searchReplaceFailed', { message: errorText(error) }) },
          }))
          return false
        } finally {
          store.setState(prev => ({ search: { ...prev.search, replacing: false } }))
        }
      }

      async function replaceSearchFile(file) {
        if (disposed || file === null || typeof file !== 'object') return false
        const initial = store.getState().search
        if (initial.replacing || initial.query.length === 0) return false
        if (initial.status === 'searching') return false
        if (initial.truncated) {
          store.setState(prev => ({ search: { ...prev.search, notice: t('searchTruncatedNoReplace') } }))
          return false
        }
        const epoch = searchEpoch
        store.setState(prev => ({ search: { ...prev.search, replacing: true, notice: null, error: null } }))
        try {
          await ensureSearchRuntime()
          const search = store.getState().search
          const open = openDocumentForReplacement(file.workspaceId, file.relativePath)
          if (open?.blocked === true) {
            store.setState(prev => ({ search: { ...prev.search, notice: t('searchReplaceBusy') } }))
            return false
          }
          let outcome
          if (open !== null) {
            outcome = applyOpenReplacement(open, 'all')
          } else {
            const data = await request('replaceSearch', {
              mode: 'files',
              ...searchRequestOptions(search),
              replacement: search.replacement,
              preserveCase: search.preserveCase,
              files: [{ workspaceId: file.workspaceId, relativePath: file.relativePath, expectedMatches: file.count }],
            })
            const result = Array.isArray(data?.results) ? data.results[0] : null
            outcome = {
              changed: (data?.filesChanged ?? 0) > 0,
              replacements: data?.replacements ?? 0,
              reason: typeof result?.reason === 'string' ? result.reason : null,
            }
          }
          if (outcome.changed && outcome.replacements > 0) {
            if (epoch !== searchEpoch) return true
            removeSearchFileById(file.id, t('searchReplaceDone', { files: 1, matches: outcome.replacements }))
            return true
          }
          const reason = outcome.reason
          if (epoch !== searchEpoch) return false
          store.setState(prev => ({
            search: {
              ...prev.search,
              notice: reason !== null && reason !== 'stale' && reason !== 'no-match'
                ? t('searchReplaceRejected', { reason })
                : t('searchReplaceStale'),
            },
          }))
          return false
        } catch (error) {
          if (epoch !== searchEpoch) return false
          store.setState(prev => ({
            search: { ...prev.search, error: t('searchReplaceFailed', { message: errorText(error) }) },
          }))
          return false
        } finally {
          store.setState(prev => ({ search: { ...prev.search, replacing: false } }))
        }
      }

      async function requestReplaceAll() {
        const search = store.getState().search
        if (disposed || search.replacing || search.query.length === 0 || search.status === 'searching') return
        if (search.truncated) {
          store.setState(prev => ({ search: { ...prev.search, notice: t('searchTruncatedNoReplace') } }))
          return
        }
        try {
          const epoch = searchEpoch
          const runtime = await ensureSearchRuntime()
          if (epoch !== searchEpoch || disposed) return
          const compiled = runtime.compileSearchPattern({
            query: search.query,
            caseSensitive: search.caseSensitive,
            wholeWord: search.wholeWord,
            regex: search.regex,
          })
          if (compiled === null) return
          let files = 0
          let matches = 0
          for (const group of search.groups) {
            for (const file of group.files) {
              const open = openDocumentForReplacement(file.workspaceId, file.relativePath)
              if (open?.blocked === true) {
                store.setState(prev => ({ search: { ...prev.search, notice: t('searchReplaceBusy') } }))
                return
              }
              const count = open !== null ? runtime.countMatchesInText(open.raw, compiled) : file.count
              if (count > 0) {
                files += 1
                matches += count
              }
            }
          }
          if (files === 0 || matches === 0) {
            store.setState(prev => ({ search: { ...prev.search, notice: t('searchNoReplaceTargets') } }))
            return
          }
          store.setState(prev => ({
            search: { ...prev.search, confirmReplaceAll: { files, matches }, notice: null, error: null },
          }))
        } catch (error) {
          store.setState(prev => ({
            search: { ...prev.search, error: t('searchReplaceFailed', { message: errorText(error) }) },
          }))
        }
      }

      function cancelReplaceAll() {
        store.setState(prev => ({ search: { ...prev.search, confirmReplaceAll: null } }))
      }

      async function confirmReplaceAll() {
        const initial = store.getState().search
        if (disposed || initial.confirmReplaceAll === null || initial.replacing) return
        const epoch = searchEpoch
        store.setState(prev => ({ search: { ...prev.search, replacing: true, error: null, notice: null } }))
        try {
          const runtime = await ensureSearchRuntime()
          const search = store.getState().search
          const compiled = runtime.compileSearchPattern({
            query: search.query,
            caseSensitive: search.caseSensitive,
            wholeWord: search.wholeWord,
            regex: search.regex,
          })
          if (compiled === null) return
          if (epoch !== searchEpoch || disposed) return
          const localTargets = []
          const closedFiles = []
          for (const group of search.groups) {
            for (const file of group.files) {
              const open = openDocumentForReplacement(file.workspaceId, file.relativePath)
              if (open?.blocked === true) {
                store.setState(prev => ({ search: { ...prev.search, notice: t('searchReplaceBusy') } }))
                return
              }
              if (open !== null) {
                if (runtime.countMatchesInText(open.raw, compiled) > 0) localTargets.push({ file, open })
              } else if (file.count > 0) {
                closedFiles.push({
                  workspaceId: file.workspaceId,
                  relativePath: file.relativePath,
                  expectedMatches: file.count,
                })
              }
            }
          }
          let localChanged = 0
          let localMatches = 0
          for (const target of localTargets) {
            const outcome = applyOpenReplacement(target.open, 'all')
            if (outcome.changed) {
              localChanged += 1
              localMatches += outcome.replacements
            }
          }
          let hostChanged = 0
          let hostMatches = 0
          if (closedFiles.length > 0) {
            const data = await request('replaceSearch', {
              mode: 'files',
              ...searchRequestOptions(search),
              replacement: search.replacement,
              preserveCase: search.preserveCase,
              files: closedFiles,
            })
            hostChanged = Number(data?.filesChanged) || 0
            hostMatches = Number(data?.replacements) || 0
          }
          const filesChanged = localChanged + hostChanged
          const replacements = localMatches + hostMatches
          const plannedFiles = localTargets.length + closedFiles.length
          const skipped = Math.max(0, plannedFiles - filesChanged)
          if (replacements > 0) {
            if (epoch !== searchEpoch) return
            const notice = skipped > 0
              ? t('searchReplacePartial', { files: filesChanged, matches: replacements })
              : t('searchReplaceDone', { files: filesChanged, matches: replacements })
            store.setState(prev => ({
              search: {
                ...prev.search,
                groups: [],
                totalMatches: 0,
                totalFiles: 0,
                truncated: false,
                status: 'idle',
                collapsedWorkspaces: {},
                collapsedFiles: {},
                notice,
                error: null,
              },
            }))
          } else {
            if (epoch !== searchEpoch) return
            store.setState(prev => ({ search: { ...prev.search, notice: t('searchReplaceStale') } }))
          }
        } catch (error) {
          if (epoch !== searchEpoch) return
          store.setState(prev => ({
            search: { ...prev.search, error: t('searchReplaceFailed', { message: errorText(error) }) },
          }))
        } finally {
          store.setState(prev => ({ search: { ...prev.search, replacing: false, confirmReplaceAll: null } }))
        }
      }

      function ignoreSearchMatch(matchId) {
        ignoredSearchMatchIds.add(matchId)
        removeSearchMatchById(matchId)
      }

      // ------------------------------------------------------------ 文件树操作与右键菜单

      function flashFileNotice(text, tone = 'info') {
        if (disposed || typeof text !== 'string' || text.length === 0) return
        if (typeof notify === 'function') {
          try {
            if (notify(text, tone === 'success') === true) return
          } catch {
            // DSH 通知不可用时退回面板内提示。
          }
        }
      store.setState({ fileNotice: text, fileNoticeTone: tone === 'error' ? 'error' : (tone === 'success' ? 'success' : 'info') })
      if (fileNoticeTimer !== null) clearTimeout(fileNoticeTimer)
      const timer = setTimeout(() => {
        fileNoticeTimer = null
        if (!disposed && store.getState().fileNotice === text) store.setState({ fileNotice: null, fileNoticeTone: 'info' })
      }, tone === 'error' ? 7000 : 4000)
        timer.unref?.()
        fileNoticeTimer = timer
      }

      function clearFileNotice() {
        if (fileNoticeTimer !== null) {
          clearTimeout(fileNoticeTimer)
          fileNoticeTimer = null
        }
      if (store.getState().fileNotice !== null) store.setState({ fileNotice: null, fileNoticeTone: 'info' })
      }

      function openTreeContextMenu(node, position) {
        if (disposed || node === null || typeof node !== 'object') return
        const kind = node.kind === 'workspace' ? 'workspace' : (node.kind === 'file' ? 'file' : 'folder')
        store.setState({
          contextMenu: {
            workspaceId: node.workspaceId,
            relativePath: node.path ?? '',
            kind,
            name: node.name ?? '',
            x: Number(position?.x) || 0,
            y: Number(position?.y) || 0,
          },
        })
      }

      function closeTreeContextMenu() {
        if (store.getState().contextMenu !== null) store.setState({ contextMenu: null })
      }

      function requestTreeFocus(workspaceId, relativePath) {
        if (disposed || typeof workspaceId !== 'string') return
        store.setState(prev => ({
          treeFocusRequest: {
            workspaceId,
            relativePath: String(relativePath ?? ''),
            tick: (prev.treeFocusRequest?.tick ?? 0) + 1,
          },
        }))
      }

      async function ensureDirectoryLoaded(workspaceId, relativePath) {
        const key = nodeKey(workspaceId, relativePath)
        const current = store.getState().nodes[key]
        if (current === undefined || current.kind === 'file') return false
        if (current.children === null) {
          await loadChildren(workspaceId, relativePath, { epoch: treeEpoch, signal: treeAbort?.signal })
        }
        const after = store.getState().nodes[key]
        if (after === undefined || after.kind === 'file') return false
        if (!after.expanded) setNode(key, { expanded: true })
        return after.error === null
      }

      async function beginCreateInline(kind, node) {
        if (disposed || node === null || typeof node !== 'object' || node.kind === 'file') return
        if (store.getState().inlineEdit?.busy === true) return
        closeTreeContextMenu()
        const loaded = await ensureDirectoryLoaded(node.workspaceId, node.path ?? '')
        if (disposed) return
        if (!loaded) {
          flashFileNotice(t('folderLoadFailed'), 'error')
          return
        }
        store.setState(prev => ({
          inlineEdit: {
            mode: kind === 'folder' ? 'newFolder' : 'newFile',
            workspaceId: node.workspaceId,
            parentPath: node.path ?? '',
            targetPath: null,
            originalName: null,
            value: '',
            error: null,
            busy: false,
            focusTick: (prev.inlineEdit?.focusTick ?? 0) + 1,
          },
        }))
      }

      function beginRenameInline(node) {
        if (disposed || node === null || typeof node !== 'object') return
        if (node.kind !== 'file' && node.kind !== 'directory' && node.kind !== 'folder') return
        if (store.getState().inlineEdit?.busy === true) return
        store.setState(prev => ({
          contextMenu: null,
          inlineEdit: {
            mode: 'rename',
            workspaceId: node.workspaceId,
            parentPath: parentPathOf(node.path),
            targetPath: node.path,
            originalName: node.name,
            value: node.name,
            error: null,
            busy: false,
            focusTick: (prev.inlineEdit?.focusTick ?? 0) + 1,
          },
        }))
      }

      function setInlineEditValue(value) {
        store.setState(prev => {
          if (prev.inlineEdit === null || prev.inlineEdit.busy) return {}
          return { inlineEdit: { ...prev.inlineEdit, value: String(value ?? ''), error: null } }
        })
      }

      function cancelInlineEdit() {
        store.setState(prev => {
          if (prev.inlineEdit === null || prev.inlineEdit.busy) return {}
          const inline = prev.inlineEdit
          const relativePath = inline.mode === 'rename' ? inline.targetPath : inline.parentPath
          return {
            inlineEdit: null,
            treeFocusRequest: {
              workspaceId: inline.workspaceId,
              relativePath: String(relativePath ?? ''),
              tick: (prev.treeFocusRequest?.tick ?? 0) + 1,
            },
          }
        })
      }

      function inlineConflict(inline, value) {
        const state = store.getState()
        const targetPath = joinRelativePath(inline.parentPath, value)
        if (inline.mode === 'rename') {
          if (targetPath === inline.targetPath) return false
          return state.nodes[nodeKey(inline.workspaceId, targetPath)] !== undefined
        }
        if (state.nodes[nodeKey(inline.workspaceId, targetPath)] !== undefined) return true
        const parent = state.nodes[nodeKey(inline.workspaceId, inline.parentPath)]
        if (parent?.children === null || parent?.children === undefined) return false
        if (!value.includes('/')) {
          const lower = value.toLowerCase()
          return parent.children.some(key => String(state.nodes[key]?.name ?? '').toLowerCase() === lower)
        }
        return false
      }

      function inlineErrorMessage(error) {
        if (error?.code === 'already-exists') return t('fileNameConflict')
        if (error?.code === 'invalid-name') return t('fileNameInvalid')
        return t('fileOpError', { message: errorText(error) })
      }

      function remapNodesForRename(nodes, workspaceId, oldPath, newPath) {
        const oldPrefix = `${oldPath}/`
        const mappings = []
        for (const [key, node] of Object.entries(nodes)) {
          if (node.workspaceId !== workspaceId || node.kind === 'workspace') continue
          if (node.path !== oldPath && !node.path.startsWith(oldPrefix)) continue
          const suffix = node.path.slice(oldPath.length)
          const nextPath = `${newPath}${suffix}`
          mappings.push({
            oldKey: key,
            newKey: nodeKey(workspaceId, nextPath),
            nextPath,
            node,
            isRoot: node.path === oldPath,
          })
        }
        if (mappings.length === 0) return nodes
        const keyMap = new Map(mappings.map(item => [item.oldKey, item.newKey]))
        const next = { ...nodes }
        for (const item of mappings) delete next[item.oldKey]
        for (const item of mappings) {
          next[item.newKey] = {
            ...item.node,
            key: item.newKey,
            path: item.nextPath,
            name: item.isRoot ? baseNameOf(item.nextPath) : item.node.name,
            children: item.node.children === null
              ? null
              : item.node.children.map(childKey => keyMap.get(childKey) ?? childKey),
          }
        }
        const parentKey = nodeKey(workspaceId, parentPathOf(oldPath))
        const parent = next[parentKey]
        if (parent !== undefined && parent.children !== null) {
          const oldChildKey = nodeKey(workspaceId, oldPath)
          const newChildKey = nodeKey(workspaceId, newPath)
          next[parentKey] = {
            ...parent,
            children: parent.children.map(childKey => (childKey === oldChildKey ? newChildKey : childKey)),
          }
        }
        return next
      }

      function pruneReachableNodes(nodes, workspaces) {
        const next = {}
        const stack = []
        for (const workspace of workspaces) {
          const key = nodeKey(workspace.id, '')
          if (nodes[key] !== undefined) stack.push(key)
        }
        while (stack.length > 0) {
          const key = stack.pop()
          if (next[key] !== undefined) continue
          const node = nodes[key]
          if (node === undefined) continue
          next[key] = node
          for (const childKey of node.children ?? []) {
            if (nodes[childKey] !== undefined) stack.push(childKey)
          }
        }
        return next
      }

      async function refreshDirectoryLocal(workspaceId, relativePath) {
        const epoch = treeEpoch
        let data
        try {
          data = await request('listDirectory', { workspaceId, path: relativePath })
        } catch {
          return false
        }
        if (disposed || epoch !== treeEpoch) return false
        const entries = Array.isArray(data?.entries) ? data.entries : []
        let applied = false
        store.setState(prev => {
          const parentKey = nodeKey(workspaceId, relativePath)
          const parent = prev.nodes[parentKey]
          if (parent === undefined || parent.kind === 'file') return {}
          const nodes = { ...prev.nodes }
          const childKeys = []
          for (const entry of entries) {
            if (entry === null || typeof entry !== 'object') continue
            if (typeof entry.name !== 'string' || typeof entry.path !== 'string') continue
            if (entry.kind !== 'directory' && entry.kind !== 'file') continue
            const childKey = nodeKey(workspaceId, entry.path)
            const old = nodes[childKey]
            nodes[childKey] = {
              key: childKey,
              workspaceId,
              name: entry.name,
              path: entry.path,
              kind: entry.kind,
              depth: parent.depth + 1,
              ignored: entry.kind === 'directory' && entry.ignored === true,
              children: old?.children ?? null,
              expanded: old?.expanded ?? false,
              loading: old?.loading ?? false,
              error: old?.error ?? null,
            }
            childKeys.push(childKey)
          }
          nodes[parentKey] = { ...parent, children: childKeys, loading: false, error: null }
          applied = true
          return { nodes: pruneReachableNodes(nodes, prev.workspaces) }
        })
        return applied
      }

      function updateRecentAfterRename(workspaceId, oldPath, newPath, isFolder) {
        const state = store.getState()
        let changed = false
        const mapped = state.recentFiles.map(item => {
          if (item.workspaceId !== workspaceId) return item
          if (item.relativePath !== oldPath && !(isFolder && item.relativePath.startsWith(`${oldPath}/`))) return item
          const suffix = item.relativePath.slice(oldPath.length)
          const nextPath = `${newPath}${suffix}`
          changed = true
          return { ...item, relativePath: nextPath, fileName: baseNameOf(nextPath) }
        })
        if (!changed) return
        const deduped = mapped.filter((item, index) => mapped.findIndex(other => other.workspaceId === item.workspaceId && other.relativePath === item.relativePath) === index)
        store.setState({ recentFiles: deduped })
        writeRecentFiles(deduped)
      }

      function removeRecentUnder(workspaceId, relativePath, isFolder) {
        const state = store.getState()
        const next = state.recentFiles.filter(item => {
          if (item.workspaceId !== workspaceId) return true
          if (item.relativePath === relativePath) return false
          return !(isFolder && item.relativePath.startsWith(`${relativePath}/`))
        })
        if (next.length === state.recentFiles.length) return
        store.setState({ recentFiles: next })
        writeRecentFiles(next)
      }

      function renameSearchPaths(workspaceId, oldPath, newPath, isFolder) {
        store.setState(prev => {
          let changed = false
          const groups = prev.search.groups.map(group => ({
            ...group,
            files: group.files.map(file => {
              if (file.workspaceId !== workspaceId) return file
              if (file.relativePath !== oldPath && !(isFolder && file.relativePath.startsWith(`${oldPath}/`))) return file
              changed = true
              const suffix = file.relativePath.slice(oldPath.length)
              const nextPath = `${newPath}${suffix}`
              const nextFileName = baseNameOf(nextPath)
              const nextId = nodeKey(workspaceId, nextPath)
              return {
                ...file,
                id: nextId,
                relativePath: nextPath,
                fileName: nextFileName,
                matches: file.matches.map(match => ({
                  ...match,
                  id: `${nextId}\u0000${match.lineNumber}\u0000${match.start}\u0000${match.end}`,
                  relativePath: nextPath,
                  fileName: nextFileName,
                })),
              }
            }),
          }))
          if (!changed) return {}
          const totals = recomputeSearchGroups(groups)
          return { search: { ...prev.search, ...totals, groups } }
        })
      }

      function removeSearchPaths(workspaceId, relativePath, isFolder) {
        store.setState(prev => {
          let changed = false
          const groups = prev.search.groups.map(group => ({
            ...group,
            files: group.files.filter(file => {
              if (file.workspaceId !== workspaceId) return true
              const hit = file.relativePath === relativePath || (isFolder && file.relativePath.startsWith(`${relativePath}/`))
              if (hit) changed = true
              return !hit
            }),
          }))
          if (!changed) return {}
          const totals = recomputeSearchGroups(groups)
          return {
            search: {
              ...prev.search,
              ...totals,
              groups,
              status: totals.totalMatches > 0 ? prev.search.status : 'done',
            },
          }
        })
      }

      async function applyRenameResult(data) {
        const workspaceId = data.workspaceId
        const oldPath = data.oldPath
        const newPath = data.newPath
        const isFolder = data.kind === 'folder'
        const initial = store.getState()
        const plans = []
        for (const tab of initial.tabs) {
          if (tab.workspaceId !== workspaceId) continue
          if (tab.path !== oldPath && !(isFolder && tab.path.startsWith(`${oldPath}/`))) continue
          const suffix = tab.path.slice(oldPath.length)
          const nextPath = `${newPath}${suffix}`
          plans.push({
            oldId: tab.id,
            newId: nodeKey(workspaceId, nextPath),
            nextPath,
            kept: false,
            reload: false,
          })
        }
        for (const plan of plans) {
          const file = initial.files[plan.oldId]
          const ready = file?.status === 'text' && file.editorReady === true && editorManager !== null
          if (!ready) {
            plan.reload = true
            continue
          }
          if (typeof editorManager.renameTab !== 'function') {
            plan.kept = true
            plan.error = true
            continue
          }
          const info = await editorManager.renameTab(plan.oldId, plan.newId, plan.nextPath)
          if (disposed) return
          if (info === null || info === undefined) {
            if (file?.dirty === true) {
              plan.kept = true
              plan.error = true
            } else {
              plan.reload = true
            }
          } else {
            plan.info = info
          }
        }
        const idMap = new Map()
        for (const plan of plans) {
          idMap.set(plan.oldId, plan.kept ? plan.oldId : plan.newId)
        }
        const latest = store.getState()
        for (const plan of plans) {
          if (plan.reload) {
            const abort = fileAborts.get(plan.oldId)
            if (abort !== undefined) {
              abort.abort()
              fileAborts.delete(plan.oldId)
            }
            fileSequences.delete(plan.oldId)
            editorOwners.delete(plan.oldId)
          }
        }
        for (const [oldId, newId] of idMap) {
          if (oldId === newId) continue
          if (editorOwners.has(oldId)) {
            editorOwners.set(newId, editorOwners.get(oldId))
            editorOwners.delete(oldId)
          }
          if (pendingRevealLines.has(oldId)) {
            pendingRevealLines.set(newId, pendingRevealLines.get(oldId))
            pendingRevealLines.delete(oldId)
          }
          if (pendingSearchMatches.has(oldId)) {
            pendingSearchMatches.set(newId, pendingSearchMatches.get(oldId))
            pendingSearchMatches.delete(oldId)
          }
          if (pendingEditorFocus.has(oldId)) {
            pendingEditorFocus.delete(oldId)
            pendingEditorFocus.add(newId)
          }
          const abort = fileAborts.get(oldId)
          if (abort !== undefined) {
            abort.abort()
            fileAborts.delete(oldId)
          }
          fileSequences.delete(oldId)
        }
        const tabs = latest.tabs.map(tab => {
          const plan = plans.find(item => item.oldId === tab.id)
          if (plan === undefined) return { ...tab, id: idMap.get(tab.id) ?? tab.id }
          return { ...tab, id: idMap.get(tab.id) ?? tab.id, path: plan.nextPath, name: baseNameOf(plan.nextPath) }
        })
        const files = {}
        for (const [id, file] of Object.entries(latest.files)) {
          const plan = plans.find(item => item.oldId === id)
          if (plan === undefined) {
            files[idMap.get(id) ?? id] = file
            continue
          }
          if (plan.reload) continue
          if (plan.error === true) {
            files[id] = file
            continue
          }
          files[idMap.get(id) ?? id] = {
            ...file,
            languageError: plan.info?.languageError ?? null,
          }
        }
        const activeTabId = latest.activeTabId === null || latest.activeTabId === undefined
          ? latest.activeTabId
          : (idMap.get(latest.activeTabId) ?? latest.activeTabId)
        const nodes = remapNodesForRename(latest.nodes, workspaceId, oldPath, newPath)
        store.setState({ tabs, files, activeTabId, nodes, inlineEdit: null, contextMenu: null })
        requestTreeFocus(workspaceId, newPath)
        updateRecentAfterRename(workspaceId, oldPath, newPath, isFolder)
        renameSearchPaths(workspaceId, oldPath, newPath, isFolder)
        for (const plan of plans) {
          if (plan.reload) void loadFile(plan.newId, workspaceId, plan.nextPath).catch(() => {})
          if (plan.error === true) flashFileNotice(t('fileOpRenameTabSyncFailed'), 'error')
        }
        if (data.indexWarning) flashFileNotice(t('fileOpIndexWarning', { message: data.indexWarning }), 'error')
        return await refreshDirectoryLocal(workspaceId, parentPathOf(oldPath))
      }

      async function confirmInlineEdit() {
        const inline = store.getState().inlineEdit
        if (disposed || inline === null || inline.busy) return false
        const checked = validateInlineName(inline.mode, inline.value)
        if (checked.errorKey !== null) {
          store.setState(prev => (prev.inlineEdit === null
            ? {}
            : { inlineEdit: { ...prev.inlineEdit, error: t(checked.errorKey), focusTick: (prev.inlineEdit.focusTick ?? 0) + 1 } }))
          return false
        }
        if (inline.mode === 'rename' && checked.value === inline.originalName) {
          cancelInlineEdit()
          return true
        }
        if (inlineConflict(inline, checked.value)) {
          store.setState(prev => (prev.inlineEdit === null
            ? {}
            : { inlineEdit: { ...prev.inlineEdit, error: t('fileNameConflict'), focusTick: (prev.inlineEdit.focusTick ?? 0) + 1 } }))
          return false
        }
        if (inline.mode === 'rename') {
          const state = store.getState()
          const targetKind = state.nodes[nodeKey(inline.workspaceId, inline.targetPath)]?.kind
          const isFolder = targetKind !== 'file'
          const saving = state.tabs.some(tab => tab.workspaceId === inline.workspaceId
            && (tab.path === inline.targetPath || (isFolder && tab.path.startsWith(`${inline.targetPath}/`)))
            && state.files[tab.id]?.saving === true)
          if (saving) {
            store.setState(prev => (prev.inlineEdit === null
              ? {}
              : { inlineEdit: { ...prev.inlineEdit, error: t('fileNameSaving'), focusTick: (prev.inlineEdit.focusTick ?? 0) + 1 } }))
            return false
          }
        }
        store.setState(prev => ({ inlineEdit: prev.inlineEdit === null ? null : { ...prev.inlineEdit, busy: true, error: null } }))
        try {
          if (inline.mode === 'rename') {
            const data = await request('renameEntry', {
              workspaceId: inline.workspaceId,
              relativePath: inline.targetPath,
              newName: checked.value,
            })
            if (disposed) return false
            const refreshed = await applyRenameResult(data)
            if (!refreshed) {
              flashFileNotice(t('fileOpRenameRefreshFailed', { name: data.newPath }), 'error')
            } else if (data.indexWarning) {
              // applyRenameResult 已提示索引警告。
            } else {
              flashFileNotice(t('fileOpRenamed', { name: data.newPath }), 'success')
            }
            return true
          }
          const kind = inline.mode === 'newFolder' ? 'folder' : 'file'
          const data = await request('createEntry', {
            workspaceId: inline.workspaceId,
            parentPath: inline.parentPath,
            name: checked.value,
            kind,
          })
          if (disposed) return false
          store.setState({ inlineEdit: null })
          const refreshed = await refreshDirectoryLocal(inline.workspaceId, inline.parentPath)
          if (kind === 'file') {
            await openFile({ workspaceId: inline.workspaceId, path: data.relativePath, name: data.name, kind: 'file' })
          } else {
            const key = nodeKey(inline.workspaceId, data.relativePath)
            if (store.getState().nodes[key] !== undefined) {
              setNode(key, { expanded: true, children: [] })
              requestTreeFocus(inline.workspaceId, data.relativePath)
            }
          }
          if (!refreshed) {
            flashFileNotice(t('fileOpCreateRefreshFailed', { name: data.relativePath }), 'error')
          } else if (data.indexWarning) {
            flashFileNotice(t('fileOpIndexWarning', { message: data.indexWarning }), 'error')
          } else {
            flashFileNotice(t('fileOpCreated', { name: data.relativePath }), 'success')
          }
          return true
        } catch (error) {
          if (disposed) return false
          const current = store.getState().inlineEdit
          if (current !== null && current.mode === inline.mode && current.value.trim() === checked.value) {
            store.setState({ inlineEdit: { ...current, busy: false, error: inlineErrorMessage(error), focusTick: (current.focusTick ?? 0) + 1 } })
          }
          return false
        }
      }

      async function requestDeleteEntry(node) {
        if (disposed || node === null || typeof node !== 'object' || node.kind === 'workspace') return
        const relativePath = node.path ?? ''
        if (relativePath === '') return
        closeTreeContextMenu()
        try {
          const info = await request('prepareDelete', { workspaceId: node.workspaceId, relativePath })
          if (disposed) return
          const state = store.getState()
          const isFolder = info.kind === 'folder'
          const affectedTabIds = state.tabs
            .filter(tab => tab.workspaceId === node.workspaceId
              && (tab.path === relativePath || (isFolder && tab.path.startsWith(`${relativePath}/`))))
            .map(tab => tab.id)
          const dirtyCount = affectedTabIds.filter(id => state.files[id]?.dirty === true).length
          store.setState({
            contextMenu: null,
            pendingDelete: {
              ...info,
              workspaceId: node.workspaceId,
              relativePath,
              affectedTabIds,
              dirtyCount,
              busy: false,
              error: null,
            },
          })
        } catch (error) {
          if (!disposed) flashFileNotice(t('fileOpError', { message: errorText(error) }), 'error')
        }
      }

      function cancelDelete() {
        store.setState(prev => {
          if (prev.pendingDelete === null || prev.pendingDelete.busy) return {}
          const pending = prev.pendingDelete
          return {
            pendingDelete: null,
            treeFocusRequest: {
              workspaceId: pending.workspaceId,
              relativePath: pending.relativePath,
              tick: (prev.treeFocusRequest?.tick ?? 0) + 1,
            },
          }
        })
      }

      async function confirmDelete() {
        const pending = store.getState().pendingDelete
        if (disposed || pending === null || pending.busy) return false
        store.setState(prev => (prev.pendingDelete === null ? {} : { pendingDelete: { ...prev.pendingDelete, busy: true, error: null } }))
        try {
          const result = await request('deleteEntry', {
            workspaceId: pending.workspaceId,
            relativePath: pending.relativePath,
            confirmPermanent: pending.trashSupported !== true,
          })
          if (disposed) return false
          const affected = new Set(pending.affectedTabIds ?? [])
          if (affected.size > 0) closeTabsNow(affected)
          removeRecentUnder(pending.workspaceId, pending.relativePath, pending.kind === 'folder')
          removeSearchPaths(pending.workspaceId, pending.relativePath, pending.kind === 'folder')
          store.setState(prev => {
            const parentKey = nodeKey(pending.workspaceId, parentPathOf(pending.relativePath))
            const targetKey = nodeKey(pending.workspaceId, pending.relativePath)
            const nodes = { ...prev.nodes }
            const parent = nodes[parentKey]
            if (parent?.children !== null && parent?.children !== undefined) {
              nodes[parentKey] = { ...parent, children: parent.children.filter(key => key !== targetKey) }
            }
            return {
              nodes: pruneReachableNodes(nodes, prev.workspaces),
              pendingDelete: null,
              treeFocusRequest: {
                workspaceId: pending.workspaceId,
                relativePath: parentPathOf(pending.relativePath),
                tick: (prev.treeFocusRequest?.tick ?? 0) + 1,
              },
            }
          })
          await refreshDirectoryLocal(pending.workspaceId, parentPathOf(pending.relativePath))
          if (result?.indexWarning) {
            flashFileNotice(t('fileOpIndexWarning', { message: result.indexWarning }), 'error')
          } else {
            flashFileNotice(
              t(result?.via === 'permanent' ? 'fileOpDeletedPermanent' : 'fileOpDeletedTrash', { name: pending.name }),
              'success',
            )
          }
          return true
        } catch (error) {
          if (disposed) return false
          store.setState(prev => (prev.pendingDelete === null
            ? {}
            : { pendingDelete: { ...prev.pendingDelete, busy: false, error: t('fileOpError', { message: errorText(error) }) } }))
          return false
        }
      }

      async function copyNodePath(target, absolute) {
        if (disposed || target === null || typeof target !== 'object') return false
        const state = store.getState()
        const workspaceId = target.workspaceId
        const relativePath = target.path ?? target.relativePath ?? ''
        let text = relativePath
        if (absolute === true) {
          const workspace = state.workspaces.find(item => item.id === workspaceId)
          if (workspace === undefined) return false
          text = absoluteNodePath(workspace.path, relativePath)
        }
        let copied = false
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text)
            copied = true
          }
        } catch {
          copied = false
        }
        if (!copied && typeof document !== 'undefined' && typeof document.createElement === 'function') {
          try {
            const area = document.createElement('textarea')
            area.value = text
            area.setAttribute('readonly', '')
            area.style.position = 'fixed'
            area.style.opacity = '0'
            document.body.appendChild(area)
            area.select()
            copied = document.execCommand('copy') === true
            area.remove()
          } catch {
            copied = false
          }
        }
        flashFileNotice(copied ? t('fileOpCopied') : t('fileOpCopyFailed'), copied ? 'success' : 'error')
        return copied
      }

      async function revealTreeNode(target) {
        if (disposed || target === null || typeof target !== 'object') return false
        closeTreeContextMenu()
        try {
          await request('revealPath', {
            workspaceId: target.workspaceId,
            relativePath: target.path ?? target.relativePath ?? '',
          })
          return true
        } catch (error) {
          if (!disposed) flashFileNotice(t('fileOpError', { message: errorText(error) }), 'error')
          return false
        }
      }

      function editorConfigErrorOf(info) {
        const config = info?.config
        if (config === null || config === undefined) return null
        const hasPath = typeof config.path === 'string' && config.path.trim().length > 0
        if (!hasPath || config.valid === true) return null
        return t('editorSettingsConfigInvalid', { message: config.error ?? '' })
      }

      function openEditorSettings(initialError = null) {
        if (disposed) return
        const draft = store.getState().editorSettings.path
        store.setState(prev => ({
          editorSettings: {
            ...prev.editorSettings,
            open: true,
            draft,
            loading: true,
            error: initialError,
            configError: null,
          },
        }))
        void (async () => {
          try {
            const info = await request('externalEditorInfo', { editorPath: draft })
            if (disposed) return
            store.setState(prev => ({
              editorSettings: {
                ...prev.editorSettings,
                loading: false,
                detected: Array.isArray(info?.detected) ? info.detected : [],
                configPath: typeof info?.configPath === 'string' ? info.configPath : '',
                configError: editorConfigErrorOf(info),
                error: prev.editorSettings.error
                  ?? (info?.manual?.valid === false
                    ? t('editorSettingsInvalid', { message: info.manual.error ?? '' })
                    : null),
              },
            }))
          } catch (error) {
            if (disposed) return
            store.setState(prev => ({
              editorSettings: { ...prev.editorSettings, loading: false, error: errorText(error) },
            }))
          }
        })()
      }

      function closeEditorSettings() {
        store.setState(prev => (prev.editorSettings.open === false || prev.editorSettings.saving
          ? {}
          : { editorSettings: { ...prev.editorSettings, open: false, error: null } }))
      }

      function setEditorDraft(value) {
        store.setState(prev => (prev.editorSettings.saving
          ? {}
          : { editorSettings: { ...prev.editorSettings, draft: String(value ?? ''), error: null } }))
      }

      async function saveEditorSettings() {
        const settings = store.getState().editorSettings
        if (disposed || settings.saving || settings.loading) return false
        const draft = settings.draft.trim()
        store.setState(prev => ({ editorSettings: { ...prev.editorSettings, saving: true, error: null } }))
        try {
          const info = await request('externalEditorInfo', { editorPath: draft })
          if (disposed) return false
          const detected = Array.isArray(info?.detected) ? info.detected : []
          const configPath = typeof info?.configPath === 'string' ? info.configPath : ''
          const configError = editorConfigErrorOf(info)
          let nextError = null
          if (draft.length > 0) {
            if (info?.manual?.valid !== true) {
              nextError = t('editorSettingsInvalid', { message: info?.manual?.error ?? '' })
            }
          } else {
            const config = info?.config
            const hasConfigPath = typeof config?.path === 'string' && config.path.trim().length > 0
            if (hasConfigPath) {
              if (config.valid !== true) {
                nextError = t('editorSettingsConfigInvalid', { message: config.error ?? '' })
              }
            } else if (detected.length === 0) {
              nextError = t('editorSettingsNoAvailable')
            }
          }
          if (nextError !== null) {
            store.setState(prev => ({
              editorSettings: {
                ...prev.editorSettings,
                saving: false,
                loading: false,
                detected,
                configPath,
                configError,
                error: nextError,
              },
            }))
            return false
          }
          storageSet(PREF_EXTERNAL_EDITOR, draft)
          store.setState(prev => ({
            editorSettings: {
              ...prev.editorSettings,
              path: draft,
              draft,
              detected,
              configPath,
              configError,
              saving: false,
              loading: false,
              error: null,
              open: false,
            },
          }))
          flashFileNotice(t('editorSettingsSaved'), 'success')
          return true
        } catch (error) {
          if (disposed) return false
          store.setState(prev => ({
            editorSettings: {
              ...prev.editorSettings,
              saving: false,
              error: t('fileOpError', { message: errorText(error) }),
            },
          }))
          return false
        }
      }

      async function openExternalEditor(target) {
        if (disposed || target === null || typeof target !== 'object') return false
        closeTreeContextMenu()
        try {
          await request('openExternal', {
            workspaceId: target.workspaceId,
            relativePath: target.path ?? target.relativePath ?? '',
            editorPath: store.getState().editorSettings.path || '',
          })
          return true
        } catch (error) {
          if (disposed) return false
          if (error?.code === 'editor-not-found' || error?.code === 'editor-invalid') {
            openEditorSettings(t('editorSettingsInvalid', { message: errorText(error) }))
          } else {
            flashFileNotice(t('fileOpError', { message: errorText(error) }), 'error')
          }
          return false
        }
      }

      async function searchInFolder(target) {
        if (disposed || target === null || typeof target !== 'object') return
        if (store.getState().search.replacing) return
        if (typeof target.workspaceId !== 'string' || target.workspaceId.length === 0) return
        closeTreeContextMenu()
        const relativePath = target.kind === 'workspace'
          ? ''
          : String(target.path ?? target.relativePath ?? '').replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')
        const scopePathPrefix = relativePath === '' ? '' : `${relativePath}/`
        store.setState(prev => ({
          search: {
            ...prev.search,
            include: '',
            scopeWorkspaceId: target.workspaceId,
            scopePathPrefix,
          },
        }))
        scheduleSearch()
        openSearchPanel({ replace: false })
      }

      function clearSearchScope() {
        const current = store.getState().search
        if (current.replacing || (current.scopeWorkspaceId === null && current.scopePathPrefix === '')) return
        store.setState(prev => ({
          search: {
            ...prev.search,
            scopeWorkspaceId: null,
            scopePathPrefix: '',
          },
        }))
        scheduleSearch()
      }

      async function refreshWorkspaceTree(target) {
        if (disposed || target === null || typeof target !== 'object') return
        closeTreeContextMenu()
        const ok = await refreshDirectoryLocal(target.workspaceId, '')
        if (!ok) flashFileNotice(t('folderLoadFailed'), 'error')
      }

      function collapseWorkspaceTree(target) {
        if (disposed || target === null || typeof target !== 'object') return
        closeTreeContextMenu()
        store.setState(prev => {
          let changed = false
          const nodes = { ...prev.nodes }
          for (const [key, node] of Object.entries(nodes)) {
            if (node.workspaceId !== target.workspaceId) continue
            if (node.kind === 'directory' && node.expanded) {
              nodes[key] = { ...node, expanded: false }
              changed = true
            }
          }
          return changed ? { nodes } : {}
        })
      }

      function beginTreeGeneration() {
        treeEpoch += 1
        if (treeAbort !== null) treeAbort.abort()
        treeAbort = new AbortController()
        return { epoch: treeEpoch, signal: treeAbort.signal }
      }

      function setNode(key, patch) {
        store.setState(prev => {
          const node = prev.nodes[key]
          if (node === undefined) return {}
          return { nodes: { ...prev.nodes, [key]: { ...node, ...patch } } }
        })
      }

      async function loadChildren(workspaceId, relativePath, generation) {
        const key = nodeKey(workspaceId, relativePath)
        const current = store.getState().nodes[key]
        if (current === undefined || current.kind === 'file') return
        if (current.loading || current.children !== null) return
        store.setState(prev => {
          const node = prev.nodes[key]
          if (node === undefined || node.loading || node.children !== null) return {}
          return { nodes: { ...prev.nodes, [key]: { ...node, loading: true, error: null } } }
        })
        try {
          const data = await request('listDirectory', { workspaceId, path: relativePath }, { signal: generation.signal })
          if (disposed || generation.epoch !== treeEpoch) return
          store.setState(prev => {
            const node = prev.nodes[key]
            if (node === undefined || node.kind === 'file') return {}
            if (node.ignored && !prev.showIgnored) {
              return { nodes: { ...prev.nodes, [key]: { ...node, loading: false, error: null } } }
            }
            const entries = Array.isArray(data?.entries) ? data.entries : []
            const nodes = { ...prev.nodes }
            const childKeys = []
            for (const entry of entries) {
              if (entry === null || typeof entry !== 'object') continue
              if (typeof entry.name !== 'string' || typeof entry.path !== 'string') continue
              if (entry.kind !== 'directory' && entry.kind !== 'file') continue
              const childKey = nodeKey(workspaceId, entry.path)
              const old = nodes[childKey]
              nodes[childKey] = {
                key: childKey,
                workspaceId,
                name: entry.name,
                path: entry.path,
                kind: entry.kind,
                depth: node.depth + 1,
                ignored: entry.kind === 'directory' && entry.ignored === true,
                children: old?.children ?? null,
                expanded: old?.expanded ?? false,
                loading: old?.loading ?? false,
                error: old?.error ?? null,
              }
              childKeys.push(childKey)
            }
            nodes[key] = { ...node, children: childKeys, loading: false, error: null }
            return { nodes }
          })
        } catch (error) {
          if (disposed || generation.epoch !== treeEpoch || error?.name === 'AbortError') return
          store.setState(prev => {
            const node = prev.nodes[key]
            if (node === undefined) return {}
            return { nodes: { ...prev.nodes, [key]: { ...node, loading: false, error: errorText(error) } } }
          })
        }
      }

      async function loadRoots(workspaces, generation) {
        await runPool(workspaces, TREE_CONCURRENCY, workspace => loadChildren(workspace.id, '', generation))
      }

      function applyBootstrap(data) {
        const rawWorkspaces = Array.isArray(data?.workspaces) ? data.workspaces : []
        const workspaces = rawWorkspaces
          .filter(item => item !== null && typeof item === 'object' && typeof item.id === 'string' && typeof item.path === 'string')
          .map(item => ({
            id: item.id,
            title: typeof item.title === 'string' && item.title.length > 0 ? item.title : item.path,
            path: item.path,
          }))
        const nodes = {}
        for (const workspace of workspaces) {
          const root = makeRootNode(workspace)
          nodes[root.key] = root
        }
        const numericLimit = Number(data?.maxFileBytes)
        const maxFileBytes = Number.isFinite(numericLimit) && numericLimit > 0 ? numericLimit : MAX_FILE_BYTES_FALLBACK
        const numericLarge = Number(data?.largeFileBytes)
        const largeFileBytes = Number.isFinite(numericLarge) && numericLarge > 0 ? numericLarge : LARGE_FILE_BYTES_FALLBACK
        const ignoredDirectories = Array.isArray(data?.ignoredDirectories)
          ? data.ignoredDirectories.filter(item => typeof item === 'string')
          : []
        store.setState({
          workspaces,
          nodes,
          loading: false,
          booted: true,
          error: null,
          maxFileBytes,
          largeFileBytes,
          ignoredDirectories,
        })
        booted = true
        return workspaces
      }

      function boot() {
        if (booted) return Promise.resolve()
        if (bootPromise !== null) return bootPromise
        bootPromise = (async () => {
          const generation = beginTreeGeneration()
          store.setState({ loading: true, error: null })
          try {
            const data = await request('bootstrap', {}, { signal: generation.signal })
            if (disposed || generation.epoch !== treeEpoch) return
            const workspaces = applyBootstrap(data)
            await loadRoots(workspaces, generation)
          } catch (error) {
            if (disposed || generation.epoch !== treeEpoch || error?.name === 'AbortError') return
            store.setState({ loading: false, error: errorText(error), booted: true })
            booted = true
          } finally {
            bootPromise = null
          }
        })()
        return bootPromise
      }

      function refresh() {
        if (disposed) return Promise.resolve()
        if (refreshPromise !== null) return refreshPromise
        refreshPromise = (async () => {
          const generation = beginTreeGeneration()
          store.setState({ loading: true, error: null })
          try {
            const data = await request('bootstrap', {}, { signal: generation.signal })
            if (disposed || generation.epoch !== treeEpoch) return
            const workspaces = applyBootstrap(data)
            await loadRoots(workspaces, generation)
          } catch (error) {
            if (disposed || generation.epoch !== treeEpoch || error?.name === 'AbortError') return
            store.setState({ loading: false, error: errorText(error), booted: true })
            booted = true
          } finally {
            refreshPromise = null
          }
        })()
        return refreshPromise
      }

      function dispose() {
        if (disposed) return
        disposed = true
        if (editorManager !== null) {
          editorManager.dispose()
          editorManager = null
        }
        editorOwners.clear()
        treeEpoch += 1
        if (treeAbort !== null) treeAbort.abort()
        treeAbort = null
        for (const controller of fileAborts.values()) controller.abort()
        fileAborts.clear()
        fileSequences.clear()
        pendingRevealLines.clear()
        pendingEditorFocus.clear()
        pendingSearchMatches.clear()
        releasePathIndexRequested = false
        pathIndexEpoch += 1
        if (pathIndexTimer !== null) {
          clearTimeout(pathIndexTimer)
          pathIndexTimer = null
        }
        const state = store.getState()
        if (state.pathIndex.files.length > 0 || state.pathIndex.status !== 'idle') {
          store.setState({ pathIndex: { ...state.pathIndex, status: 'idle', files: [], total: 0, building: false } })
        }
        searchEpoch += 1
        if (searchTimer !== null) {
          clearTimeout(searchTimer)
          searchTimer = null
        }
        if (searchFlushTimer !== null) {
          clearTimeout(searchFlushTimer)
          searchFlushTimer = null
        }
        if (searchAbort !== null) {
          searchAbort.abort()
          searchAbort = null
        }
      }

      function toggleDirectory(key) {
        const state = store.getState()
        const node = state.nodes[key]
        if (node === undefined || node.kind === 'file') return
        if (node.expanded) {
          setNode(key, { expanded: false })
          return
        }
        setNode(key, { expanded: true })
        if (node.children === null && !node.loading) {
          const generation = { epoch: treeEpoch, signal: treeAbort?.signal }
          void loadChildren(node.workspaceId, node.path, generation)
        }
      }

      function retryNode(key) {
        const node = store.getState().nodes[key]
        if (node === undefined || node.kind === 'file') return Promise.resolve()
        return loadChildren(node.workspaceId, node.path, { epoch: treeEpoch, signal: treeAbort?.signal })
      }

      function collapseAll() {
        store.setState(prev => {
          let changed = false
          const nodes = { ...prev.nodes }
          for (const [key, node] of Object.entries(nodes)) {
            if (node.kind !== 'file' && node.expanded) {
              nodes[key] = { ...node, expanded: false }
              changed = true
            }
          }
          return changed ? { nodes } : {}
        })
      }

      function setShowIgnored(value) {
        const showIgnored = Boolean(value)
        store.setState(prev => {
          if (showIgnored) return { showIgnored }
          return { showIgnored, nodes: pruneHiddenIgnored(prev.nodes) }
        })
        storageSet(PREF_SHOW_IGNORED, showIgnored ? '1' : '0')
      }

      function toggleSidebar() {
        store.setState(prev => ({ sidebarVisible: !prev.sidebarVisible }))
      }

      function selectView(view) {
        if (view !== 'explorer' && view !== 'search') return
        const current = store.getState()
        if (current.view === view) {
          store.setState(prev => ({ sidebarVisible: !prev.sidebarVisible }))
          return
        }
        store.setState({ view, sidebarVisible: true })
      }

      function setSidebarWidth(value) {
        store.setState({ sidebarWidth: clampSidebarWidth(value) })
      }

      function commitSidebarWidth() {
        storageSet(PREF_WIDTH, store.getState().sidebarWidth)
      }

      function activateTab(id) {
        if (!store.getState().tabs.some(tab => tab.id === id)) return
        store.setState({ activeTabId: id })
      }

      function closeTabsNow(removeIds, preferredActive) {
        const remove = removeIds instanceof Set ? removeIds : new Set(removeIds)
        if (remove.size === 0) return
        for (const id of remove) {
          fileSequences.delete(id)
          const controller = fileAborts.get(id)
          if (controller !== undefined) {
            controller.abort()
            fileAborts.delete(id)
          }
          if (editorManager !== null) editorManager.closeTab(id)
          editorOwners.delete(id)
          pendingRevealLines.delete(id)
          pendingEditorFocus.delete(id)
          pendingSearchMatches.delete(id)
        }
        store.setState(prev => {
          const tabs = prev.tabs.filter(tab => !remove.has(tab.id))
          let activeTabId = prev.activeTabId
          if (preferredActive !== undefined) {
            activeTabId = tabs.some(tab => tab.id === preferredActive) ? preferredActive : null
          } else if (activeTabId !== null && remove.has(activeTabId)) {
            const originalIndex = prev.tabs.findIndex(tab => tab.id === activeTabId)
            let replacement = null
            for (let index = originalIndex + 1; index < prev.tabs.length; index += 1) {
              if (!remove.has(prev.tabs[index].id)) { replacement = prev.tabs[index].id; break }
            }
            if (replacement === null) {
              for (let index = originalIndex - 1; index >= 0; index -= 1) {
                if (!remove.has(prev.tabs[index].id)) { replacement = prev.tabs[index].id; break }
              }
            }
            activeTabId = replacement
          }
          if (tabs.length === 0) activeTabId = null
          const files = { ...prev.files }
          for (const id of remove) delete files[id]
          return { tabs, activeTabId, files, pendingClose: null }
        })
      }

      function requestClose(removeIds, preferredActive) {
        const remove = removeIds instanceof Set ? removeIds : new Set(removeIds)
        if (remove.size === 0) return
        const state = store.getState()
        const needsConfirm = [...remove].some(id => {
          const file = state.files[id]
          return file?.dirty === true || file?.saving === true
        })
        if (!needsConfirm) {
          closeTabsNow(remove, preferredActive)
          return
        }
        const pending = { ids: [...remove] }
        if (preferredActive !== undefined) pending.preferredActive = preferredActive
        store.setState({ pendingClose: pending })
      }

      function closeTab(id) {
        if (!store.getState().tabs.some(tab => tab.id === id)) return
        requestClose(new Set([id]))
      }

      function closeOtherTabs(id) {
        const state = store.getState()
        if (!state.tabs.some(tab => tab.id === id)) return
        const otherIds = state.tabs.filter(tab => tab.id !== id).map(tab => tab.id)
        if (otherIds.length === 0) return
        requestClose(new Set(otherIds), id)
      }

      function closeAllTabs() {
        const ids = store.getState().tabs.map(tab => tab.id)
        if (ids.length === 0) return
        requestClose(new Set(ids), null)
      }

      function confirmCloseTabs() {
        const state = store.getState()
        const pending = state.pendingClose
        if (pending === null) return
        if (pending.ids.some(id => state.files[id]?.saving === true)) return
        closeTabsNow(new Set(pending.ids), pending.preferredActive)
      }

      function cancelCloseTabs() {
        if (store.getState().pendingClose !== null) store.setState({ pendingClose: null })
      }

      function dismissSettledPendingClose() {
        const state = store.getState()
        const pending = state.pendingClose
        if (pending === null) return
        const unsettled = pending.ids.some(id => {
          const file = state.files[id]
          return file !== undefined && (file.saving === true || file.dirty === true)
        })
        if (!unsettled) store.setState({ pendingClose: null })
      }

      function resultToFile(data, state) {
        if (data?.kind === 'text' && typeof data.text === 'string') {
          const size = Number(data.size) || 0
          return {
            status: 'text',
            text: data.text,
            size,
            mtimeMs: Number.isFinite(Number(data.mtimeMs)) ? Number(data.mtimeMs) : 0,
            dirty: false,
            saving: false,
            saveError: null,
            saveErrorCode: null,
            editorReady: false,
            editorError: null,
            languageError: null,
            large: size > state.largeFileBytes,
          }
        }
        if (data?.kind === 'too-large') {
          return {
            status: 'too-large',
            size: Number(data.size) || 0,
            limit: Number(data.limit) || state.maxFileBytes,
          }
        }
        if (data?.kind === 'binary') {
          return {
            status: 'binary',
            size: Number(data.size) || 0,
            reason: data.reason === 'unsupported-encoding' ? 'unsupported-encoding' : 'binary',
          }
        }
        return { status: 'error', error: t('invalidFileResponse') }
      }

      async function prepareEditor(id, sequence, path, size, text) {
        try {
          const runtime = await loadEditorRuntime()
          if (disposed) return
          let current = store.getState()
          if (fileSequences.get(id) !== sequence || !current.tabs.some(tab => tab.id === id)) return
          const manager = ensureEditorManager(runtime)
          const info = await manager.openTab({
            id,
            path,
            doc: text,
            large: size > current.largeFileBytes,
          })
          current = store.getState()
          if (disposed || fileSequences.get(id) !== sequence || !current.tabs.some(tab => tab.id === id)) {
            if (editorManager !== null && !editorOwners.has(id)) editorManager.closeTab(id)
            return
          }
          editorOwners.set(id, sequence)
          patchFile(id, {
            editorReady: true,
            editorError: null,
            text: undefined,
            languageError: info.languageError ?? null,
            large: info.large === true,
          })
          applyPendingRevealLine(id)
          applyPendingSearchMatch(id)
        } catch (error) {
          if (disposed || fileSequences.get(id) !== sequence || !store.getState().tabs.some(tab => tab.id === id)) return
          patchFile(id, { editorReady: false, editorError: errorText(error) })
        }
      }

      async function loadFile(id, workspaceId, relativePath) {
        const sequence = fileSequence + 1
        fileSequence = sequence
        fileSequences.set(id, sequence)
        const previous = fileAborts.get(id)
        if (previous !== undefined) previous.abort()
        const abort = new AbortController()
        fileAborts.set(id, abort)
        store.setState(prev => ({ files: { ...prev.files, [id]: { status: 'loading' } } }))
        try {
          const data = await request('readFile', { workspaceId, path: relativePath }, { signal: abort.signal })
          if (disposed || fileSequences.get(id) !== sequence) return
          let fileState = null
          store.setState(prev => {
            if (!prev.tabs.some(tab => tab.id === id)) return {}
            fileState = resultToFile(data, prev)
            return { files: { ...prev.files, [id]: fileState } }
          })
          if (fileState !== null && fileState.status === 'text') {
            await prepareEditor(id, sequence, relativePath, fileState.size, fileState.text)
            const current = store.getState()
            if (fileSequences.get(id) === sequence && current.files[id]?.status === 'text') {
              recordRecentFile(workspaceId, relativePath, relativePath.slice(relativePath.lastIndexOf('/') + 1))
            }
          }
        } catch (error) {
          if (disposed || fileSequences.get(id) !== sequence || error?.name === 'AbortError') return
          store.setState(prev => {
            if (!prev.tabs.some(tab => tab.id === id)) return {}
            return { files: { ...prev.files, [id]: { status: 'error', error: errorText(error) } } }
          })
        } finally {
          if (fileAborts.get(id) === abort) fileAborts.delete(id)
        }
      }

      function retryEditor(id) {
        const state = store.getState()
        const tab = state.tabs.find(item => item.id === id)
        const file = state.files[id]
        if (tab === undefined || file === undefined || file.status !== 'text' || file.editorReady || file.editorError === null) {
          return Promise.resolve()
        }
        if (editorManager !== null) {
          editorManager.closeTab(id)
          editorOwners.delete(id)
        }
        const sequence = fileSequence + 1
        fileSequence = sequence
        fileSequences.set(id, sequence)
        patchFile(id, { editorError: null, saving: false, saveError: null, saveErrorCode: null })
        return prepareEditor(id, sequence, tab.path, file.size, typeof file.text === 'string' ? file.text : '')
      }

      function reportEditorError(id, message) {
        const state = store.getState()
        const file = state.files[id]
        if (file === undefined || !state.tabs.some(item => item.id === id)) return
        let fallbackText = typeof file.text === 'string' ? file.text : ''
        if (editorManager !== null) {
          const currentText = editorManager.getText(id)
          if (typeof currentText === 'string') fallbackText = currentText
          editorManager.closeTab(id)
          editorOwners.delete(id)
        }
        pendingRevealLines.delete(id)
        pendingEditorFocus.delete(id)
        pendingSearchMatches.delete(id)
        patchFile(id, { editorReady: false, editorError: message, text: fallbackText })
      }

      async function saveTab(id) {
        const state = store.getState()
        const tab = state.tabs.find(item => item.id === id)
        const file = state.files[id]
        if (tab === undefined || file === undefined || file.status !== 'text') return false
        if (file.editorReady !== true || file.saving === true || file.dirty !== true) return false
        if (editorManager === null) return false
        const manager = editorManager
        const snapshot = manager.getSnapshot(id)
        const text = manager.getText(id)
        if (snapshot === null || typeof text !== 'string') return false
        patchFile(id, { saving: true, saveError: null, saveErrorCode: null })
        try {
          const data = await request('saveFile', {
            workspaceId: tab.workspaceId,
            path: tab.path,
            text,
            expectedMtimeMs: file.mtimeMs,
          })
          if (disposed) return false
          const current = store.getState()
          if (!current.tabs.some(item => item.id === id) || current.files[id] === undefined) return false
          manager.markSaved(id, snapshot)
          patchFile(id, {
            saving: false,
            saveError: null,
            saveErrorCode: null,
            mtimeMs: Number.isFinite(Number(data?.mtimeMs)) ? Number(data.mtimeMs) : file.mtimeMs,
            size: Number.isFinite(Number(data?.size)) ? Number(data.size) : file.size,
          })
          dismissSettledPendingClose()
          return true
        } catch (error) {
          if (disposed) return false
          patchFile(id, {
            saving: false,
            saveError: errorText(error),
            saveErrorCode: typeof error?.code === 'string' ? error.code : null,
          })
          return false
        }
      }

      async function openFile(node) {
        if (disposed || node === null || typeof node !== 'object') return
        if (node.kind !== 'file' || typeof node.workspaceId !== 'string' || typeof node.path !== 'string') return
        const id = nodeKey(node.workspaceId, node.path)
        const state = store.getState()
        const workspace = state.workspaces.find(item => item.id === node.workspaceId)
        const workspaceTitle = workspace?.title ?? node.workspaceId
        if (!state.tabs.some(tab => tab.id === id)) {
          const tab = {
            id,
            workspaceId: node.workspaceId,
            workspaceTitle,
            path: node.path,
            name: node.name,
          }
          store.setState(prev => ({ tabs: [...prev.tabs, tab], activeTabId: id }))
        } else {
          store.setState({ activeTabId: id })
        }
        const current = store.getState().files[id]
        if (current !== undefined && current.status !== 'error') {
          if (current.status === 'text') recordRecentFile(node.workspaceId, node.path, node.name)
          return
        }
        await loadFile(id, node.workspaceId, node.path)
      }

      return {
        boot,
        refresh,
        dispose,
        toggleDirectory,
        retryNode,
        collapseAll,
        setShowIgnored,
        toggleSidebar,
        selectView,
        setSidebarWidth,
        commitSidebarWidth,
        openFile,
        openQuickFile,
        jumpToLine,
        loadPathIndex,
        prefetchPathIndex,
        releasePathIndex,
        refreshPathIndex,
        openSearchMatch,
        getEditorSelection,
        setSearchField,
        toggleSearchOption,
        setSearchPanelOption,
        openSearchPanel,
        focusSearchInput,
        runSearch,
        clearSearchResults,
        toggleSearchWorkspace,
        toggleSearchFile,
        setAllSearchCollapsed,
        ignoreSearchMatch,
        replaceSearchMatch,
        replaceSearchFile,
        requestReplaceAll,
        cancelReplaceAll,
        confirmReplaceAll,
        openTreeContextMenu,
        closeTreeContextMenu,
        beginCreateInline,
        beginRenameInline,
        setInlineEditValue,
        cancelInlineEdit,
        confirmInlineEdit,
        requestDeleteEntry,
        cancelDelete,
        confirmDelete,
        copyNodePath,
        revealTreeNode,
        openEditorSettings,
        closeEditorSettings,
        setEditorDraft,
        saveEditorSettings,
        openExternalEditor,
        searchInFolder,
        clearSearchScope,
        refreshWorkspaceTree,
        collapseWorkspaceTree,
        clearFileNotice,
        activateTab,
        closeTab,
        closeOtherTabs,
        closeAllTabs,
        confirmCloseTabs,
        cancelCloseTabs,
        saveTab,
        retryEditor,
        reportEditorError,
        notifyEditorMounted,
        getEditorManager: () => editorManager,
        setEditorLocale,
        getState: store.getState,
        subscribe: store.subscribe,
        t,
      }
    }

    // ---------------------------------------------------------------- 图标

    function svgIcon(size, children, viewBox = '0 0 16 16') {
      return h('svg', {
        width: size,
        height: size,
        viewBox,
        'aria-hidden': true,
        focusable: 'false',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }, ...children)
    }

    const Icons = {
      logo(size = 18) {
        return h('svg', { width: size, height: size, viewBox: '0 0 20 20', 'aria-hidden': true, focusable: 'false' },
          h('rect', { key: 'b', x: 1, y: 1, width: 18, height: 18, rx: 5, fill: 'var(--dck-accent)' }),
          h('path', { key: 'l', d: 'M8.1 6.4 4.9 10l3.2 3.6', fill: 'none', stroke: 'var(--dsw-alias-label-on-color,#fff)', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }),
          h('path', { key: 'r', d: 'm11.9 6.4 3.2 3.6-3.2 3.6', fill: 'none', stroke: 'var(--dsw-alias-label-on-color,#fff)', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }),
          h('path', { key: 's', d: 'm11.2 5.4-2.4 9.2', fill: 'none', stroke: 'var(--dsw-alias-label-on-color,#fff)', strokeWidth: 1.35, strokeLinecap: 'round' }),
        )
      },
      explorer(size = 16) {
        return svgIcon(size, [
          h('path', { key: 'f', d: 'M1.7 4.2c0-.78.63-1.4 1.4-1.4h2.78l1.35 1.5h5.67c.77 0 1.4.62 1.4 1.4v5.9c0 .78-.63 1.4-1.4 1.4H3.1c-.77 0-1.4-.62-1.4-1.4z' }),
        ])
      },
      search(size = 16) {
        return svgIcon(size, [
          h('circle', { key: 'c', cx: 7, cy: 7, r: 4.5 }),
          h('path', { key: 'h', d: 'm10.4 10.4 3.1 3.1' }),
        ])
      },
      refresh(size = 15) {
        return svgIcon(size, [
          h('path', { key: 'a', d: 'M13.2 5.8A5.5 5.5 0 1 0 13.3 10' }),
          h('path', { key: 'b', d: 'M13.5 2.7v3.5h-3.5' }),
        ])
      },
      save(size = 15) {
        return svgIcon(size, [
          h('path', { key: 'a', d: 'M2.4 2.8c0-.5.4-.9.9-.9h8.3l2 2v9.3c0 .5-.4.9-.9.9H3.3c-.5 0-.9-.4-.9-.9z' }),
          h('path', { key: 'b', d: 'M4.8 2.2v3.5h5.1V2.4' }),
          h('path', { key: 'c', d: 'M4.6 13.8V9.4h6.8v4.4' }),
        ])
      },
      settings(size = 15) {
        return svgIcon(size, [
          h('circle', { key: 'a', cx: 8, cy: 8, r: 2.1 }),
          h('path', { key: 'b', d: 'M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.15 1.15M11.25 11.25l1.15 1.15M12.4 3.6l-1.15 1.15M4.75 11.25 3.6 12.4' }),
        ])
      },
      newFile(size = 15) {
        return svgIcon(size, [
          h('path', { key: 'f', d: 'M3.2 1.8h5.4l3.2 3.2v9.2H3.2z' }),
          h('path', { key: 'c', d: 'M8.6 1.8V5h3.2' }),
          h('path', { key: 'p', d: 'M6.9 7.3v4M4.9 9.3h4' }),
        ])
      },
      newFolder(size = 15) {
        return svgIcon(size, [
          h('path', { key: 'f', d: 'M1.6 4.3c0-.7.55-1.25 1.25-1.25h2.7l1.35 1.45h5.85c.7 0 1.25.55 1.25 1.25v6.05c0 .7-.55 1.25-1.25 1.25H2.85c-.7 0-1.25-.55-1.25-1.25z' }),
          h('path', { key: 'p', d: 'M6.7 6.7v4M4.7 8.7h4' }),
        ])
      },
      openExternal(size = 15) {
        return svgIcon(size, [
          h('path', { key: 'a', d: 'M6.2 2.2H2.5v11.3h11.3V9.8' }),
          h('path', { key: 'b', d: 'M8.2 2.2h5.6v5.6M13.8 2.2 7.2 8.8' }),
        ])
      },
      rename(size = 15) {
        return svgIcon(size, [
          h('path', { key: 'a', d: 'M2 14.2 2.8 10 10.9 1.9l3.2 3.2-8.1 8.1z' }),
          h('path', { key: 'b', d: 'm9.3 3.5 3.2 3.2' }),
        ])
      },
      delete(size = 15) {
        return svgIcon(size, [
          h('path', { key: 'a', d: 'M2.6 4.3h10.8M6 4.3V2.8h4v1.5M4 4.3l.7 9.1h6.6l.7-9.1M6.7 6.8v4M9.3 6.8v4' }),
        ])
      },
      copy(size = 15) {
        return svgIcon(size, [
          h('rect', { key: 'a', x: 5.2, y: 5.2, width: 8.2, height: 8.6, rx: 1.2 }),
          h('path', { key: 'b', d: 'M10.8 5.2V3.4c0-.66-.54-1.2-1.2-1.2H3.4c-.66 0-1.2.54-1.2 1.2v6.2c0 .66.54 1.2 1.2 1.2h1.8' }),
        ])
      },
      replaceAll(size = 15) {
        return svgIcon(size, [
          h('path', { key: 'a', d: 'M2.2 4.4h8.2M8.4 2.2l2.2 2.2-2.2 2.2' }),
          h('path', { key: 'b', d: 'M13.8 11.6H5.6M7.6 9.4l-2.2 2.2 2.2 2.2' }),
        ])
      },
      collapse(size = 15) {
        return svgIcon(size, [
          h('path', { key: 'a', d: 'M4 2.6 8 6.2l4-3.6' }),
          h('path', { key: 'b', d: 'M4 13.4 8 9.8l4 3.6' }),
        ])
      },
      eye(open, size = 15) {
        if (open) {
          return svgIcon(size, [
            h('path', { key: 'a', d: 'M1.4 8s2.3-4.1 6.6-4.1S14.6 8 14.6 8s-2.3 4.1-6.6 4.1S1.4 8 1.4 8z' }),
            h('circle', { key: 'b', cx: 8, cy: 8, r: 1.9 }),
          ])
        }
        return svgIcon(size, [
          h('path', { key: 'a', d: 'M6.1 4.2c.6-.2 1.25-.3 1.9-.3 4.3 0 6.6 4.1 6.6 4.1a11.4 11.4 0 0 1-1.75 2.2M9.8 11.7c-.57.25-1.17.4-1.8.4C3.7 12.1 1.4 8 1.4 8a11.6 11.6 0 0 1 2.25-2.65' }),
          h('path', { key: 'b', d: 'm2.2 2.2 11.6 11.6' }),
        ])
      },
      chevron(size = 12) {
        return svgIcon(size, [h('path', { key: 'a', d: 'M6 3.5 10.5 8 6 12.5' })])
      },
      close(size = 11) {
        return svgIcon(size, [
          h('path', { key: 'a', d: 'm3.4 3.4 9.2 9.2' }),
          h('path', { key: 'b', d: 'm12.6 3.4-9.2 9.2' }),
        ])
      },
      code(size = 42) {
        return svgIcon(size, [
          h('path', { key: 'l', d: 'M5.5 5.2 1.6 8l3.9 2.8' }),
          h('path', { key: 'r', d: 'm10.5 5.2 3.9 2.8-3.9 2.8' }),
          h('path', { key: 's', d: 'm9.3 3.9-2.6 8.2' }),
        ])
      },
      info(size = 22) {
        return svgIcon(size, [
          h('circle', { key: 'c', cx: 8, cy: 8, r: 6 }),
          h('path', { key: 'i', d: 'M8 7.2v4' }),
          h('path', { key: 'd', d: 'M8 4.6v.2' }),
        ])
      },
      alert(size = 22) {
        return svgIcon(size, [
          h('path', { key: 't', d: 'M8 1.9 14.3 13H1.7z' }),
          h('path', { key: 'i', d: 'M8 6v3.5' }),
          h('path', { key: 'd', d: 'M8 11.2v.2' }),
        ])
      },
    }

    function folderIcon(open, size = 15) {
      return svgIcon(size, [
        h('path', {
          key: 'f',
          d: 'M1.7 4.2c0-.78.63-1.4 1.4-1.4h2.78l1.35 1.5h5.67c.77 0 1.4.62 1.4 1.4v5.9c0 .78-.63 1.4-1.4 1.4H3.1c-.77 0-1.4-.62-1.4-1.4z',
          fill: open ? 'currentColor' : 'none',
          fillOpacity: open ? 0.12 : undefined,
        }),
      ])
    }

    const TREE_MENU_ICONS = {
      newFile: 'IconPlusOutlineRegular',
      newFolder: 'IconFolderOpenOutlineRegular',
      search: 'IconSearchOutlineRegular',
      copy: 'IconCopyOutlineRegular',
      reveal: 'IconFolderOpenOutlineRegular',
      refresh: 'IconRefreshOutlineRegular',
      collapse: 'IconChevronsUpDownOutlineRegular',
      rename: 'IconEditOutlineRegular',
      delete: 'IconTrashOutlineRegular',
      open: 'IconCodeOutlineRegular',
      external: 'IconLinkOutlineRegular',
      settings: 'IconSettingsOutlineRegular',
    }

    function treeMenuIcon(key, fallback) {
      const Icon = PRIMITIVES === null ? undefined : PRIMITIVES[TREE_MENU_ICONS[key]]
      return typeof Icon === 'function' ? h(Icon, { key, size: 15 }) : fallback
    }

    /**
     * 根据节点类型生成菜单项。工作区根永远不包含重命名/删除。
     */
    function buildTreeContextMenuItems(menu, t) {
      const items = []
      const separator = id => items.push({ type: 'separator', id })
      const item = (id, label, icon, extra = {}) => items.push({
        id,
        label,
        icon,
        ...extra,
      })
      const open = () => item('open', t('fileMenuOpen'), treeMenuIcon('open', Icons.code(15)))
      const newFile = () => item('new-file', t('fileMenuNewFile'), treeMenuIcon('newFile', Icons.newFile(15)))
      const newFolder = () => item('new-folder', t('fileMenuNewFolder'), treeMenuIcon('newFolder', Icons.newFolder(15)))
      const copyPath = () => item('copy-path', t('fileMenuCopyPath'), treeMenuIcon('copy', Icons.copy(15)))
      const copyRelative = () => item('copy-relative', t('fileMenuCopyRelativePath'), treeMenuIcon('copy', Icons.copy(15)))
      const reveal = () => item('reveal', t('fileMenuReveal'), treeMenuIcon('reveal', Icons.explorer(15)))
      const rename = () => item('rename', t('fileMenuRename'), treeMenuIcon('rename', Icons.rename(15)), {
        shortcut: { keys: ['F2'], aria: 'F2' },
      })
      const remove = () => item('delete', t('fileMenuDelete'), treeMenuIcon('delete', Icons.delete(15)), {
        danger: true,
        shortcut: { keys: ['Delete'], aria: 'Delete' },
      })
      if (menu.kind === 'workspace') {
        newFile()
        newFolder()
        item('search-folder', t('fileMenuSearchWorkspace'), treeMenuIcon('search', Icons.search(15)))
        separator('sep-1')
        copyPath()
        reveal()
        separator('sep-2')
        item('refresh-workspace', t('fileMenuRefreshWorkspace'), treeMenuIcon('refresh', Icons.refresh(15)))
        item('collapse-workspace', t('fileMenuCollapseWorkspace'), treeMenuIcon('collapse', Icons.collapse(15)))
      } else if (menu.kind === 'folder') {
        newFile()
        newFolder()
        item('search-folder', t('fileMenuSearchFolder'), treeMenuIcon('search', Icons.search(15)))
        separator('sep-1')
        copyPath()
        copyRelative()
        separator('sep-2')
        rename()
        remove()
        separator('sep-3')
        reveal()
      } else {
        open()
        separator('sep-1')
        copyPath()
        copyRelative()
        separator('sep-2')
        rename()
        remove()
        separator('sep-3')
        reveal()
        item('open-external', t('fileMenuOpenExternal'), treeMenuIcon('external', Icons.openExternal(15)))
      }
      return items
    }

    // 仅有文件类型徽标使用固定品牌色；界面其余颜色全部来自 DSH 主题令牌。
    const FILE_BADGES = {
      php: 'PHP',
      js: 'JS',
      ts: 'TS',
      vue: 'V',
      json: '{}',
      xml: '<>',
      python: 'Py',
      html: '<>',
      css: '#',
      markdown: 'MD',
      yaml: 'Y',
      shell: '>_',
      sql: 'SQL',
      go: 'GO',
      rust: 'RS',
      c: 'C',
      csharp: 'C#',
      ruby: 'RB',
      toml: 'T',
      ini: 'INI',
      docker: 'D',
      env: 'ENV',
      text: 'TXT',
      java: 'J',
    }

    const EXTENSION_KINDS = {
      php: 'php', php3: 'php', php4: 'php', php5: 'php', phtml: 'php',
      js: 'js', mjs: 'js', cjs: 'js', jsx: 'js',
      ts: 'ts', mts: 'ts', cts: 'ts', tsx: 'ts',
      vue: 'vue',
      json: 'json', jsonc: 'json', json5: 'json', geojson: 'json',
      xml: 'xml', xsl: 'xml', xslt: 'xml', svg: 'xml', plist: 'xml', csproj: 'xml', xaml: 'xml',
      py: 'python', pyw: 'python', pyi: 'python',
      html: 'html', htm: 'html', xhtml: 'html',
      css: 'css', scss: 'css', sass: 'css', less: 'css', styl: 'css',
      md: 'markdown', mdx: 'markdown', markdown: 'markdown',
      yml: 'yaml', yaml: 'yaml',
      sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell', ps1: 'shell', bat: 'shell', cmd: 'shell',
      sql: 'sql', go: 'go', rs: 'rust', java: 'java', kt: 'java', kts: 'java',
      c: 'c', h: 'c', cc: 'c', cpp: 'c', cxx: 'c', hpp: 'c', hh: 'c',
      cs: 'csharp', rb: 'ruby', toml: 'toml', ini: 'ini', cfg: 'ini', conf: 'ini',
      txt: 'text', log: 'text', lock: 'text', env: 'env',
    }

    function fileKindOf(name) {
      const lower = String(name ?? '').toLowerCase()
      if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'docker'
      if (lower === '.env' || lower.startsWith('.env.')) return 'env'
      const index = lower.lastIndexOf('.')
      if (index < 0) return 'plain'
      return EXTENSION_KINDS[lower.slice(index + 1)] ?? 'plain'
    }

    function FileIcon({ name }) {
      const kind = fileKindOf(name)
      if (kind === 'plain' || FILE_BADGES[kind] === undefined) {
        return h('span', { className: 'dck-ficon dck-ficon-plain', 'aria-hidden': true },
          svgIcon(13, [
            h('path', { key: 'p', d: 'M3.9 1.7h5.2l2.9 2.9v9.7H3.9z' }),
            h('path', { key: 'l', d: 'M9 1.9v3h3' }),
          ]),
        )
      }
      return h('span', { className: `dck-ficon dck-ficon-${kind}`, 'aria-hidden': true }, FILE_BADGES[kind])
    }

    // -------------------------------------------------------------- 样式

    const STYLES = `
.dck-root{--dck-bg:var(--dsw-alias-bg-base,#fafafa);--dck-surface:var(--dsw-alias-bg-layer-1,#fff);--dck-surface-2:var(--dsw-alias-bg-layer-2,#f4f4f5);--dck-surface-3:var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-layer-2,#efefef));--dck-border:var(--dsw-alias-border-l1,rgba(0,0,0,.08));--dck-border-strong:var(--dsw-alias-border-l2,rgba(0,0,0,.16));--dck-text:var(--dsw-alias-label-primary,#1f2328);--dck-dim:var(--dsw-alias-label-secondary,#57606a);--dck-faint:var(--dsw-alias-label-tertiary,#8b949e);--dck-accent:var(--dsw-alias-brand-primary,#3b82f6);--dck-warn:var(--dsw-alias-state-warn-primary,#9a6700);--dck-danger:var(--dsw-alias-state-error-primary,#cf222e);--dck-hover:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));--dck-active:var(--dsw-alias-interactive-bg-active,var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.07)));--dck-mono:ui-monospace,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;--dck-radius:var(--dsw-radius-md,8px);position:relative;display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dck-bg);color:var(--dck-text);font-size:12px;line-height:1.5;overflow:hidden}
.dck-root,.dck-dialog-scope{--dck-bg:var(--dsw-alias-bg-base,#fafafa);--dck-surface:var(--dsw-alias-bg-layer-1,#fff);--dck-surface-2:var(--dsw-alias-bg-layer-2,#f4f4f5);--dck-surface-3:var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-layer-2,#efefef));--dck-border:var(--dsw-alias-border-l1,rgba(0,0,0,.08));--dck-border-strong:var(--dsw-alias-border-l2,rgba(0,0,0,.16));--dck-text:var(--dsw-alias-label-primary,#1f2328);--dck-dim:var(--dsw-alias-label-secondary,#57606a);--dck-faint:var(--dsw-alias-label-tertiary,#8b949e);--dck-accent:var(--dsw-alias-brand-primary,#3b82f6);--dck-warn:var(--dsw-alias-state-warn-primary,#9a6700);--dck-danger:var(--dsw-alias-state-error-primary,#cf222e);--dck-hover:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));--dck-active:var(--dsw-alias-interactive-bg-active,var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.07)));--dck-mono:ui-monospace,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace}
.dck-root{--dck-syn-keyword:light-dark(#0000ff,#569cd6);--dck-syn-control:light-dark(#af00db,#c586c0);--dck-syn-string:light-dark(#a31515,#ce9178);--dck-syn-comment:light-dark(#008000,#6a9955);--dck-syn-number:light-dark(#098658,#b5cea8);--dck-syn-variable:light-dark(#001080,#9cdcfe);--dck-syn-property:light-dark(#0451a5,#4fc1ff);--dck-syn-function:light-dark(#795e26,#dcdcaa);--dck-syn-type:light-dark(#267f99,#4ec9b0);--dck-syn-tag:light-dark(#800000,#569cd6);--dck-syn-attribute:light-dark(#e50000,#9cdcfe);--dck-syn-operator:light-dark(#383a42,#d4d4d4);--dck-syn-regexp:light-dark(#811f3f,#d16969);--dck-syn-meta:light-dark(#9a6700,#d7ba7d);--dck-syn-invalid:light-dark(#cd3131,#f44747);--dck-syn-link:light-dark(#0451a5,#3794ff);--dck-syn-inserted:light-dark(#098658,#b5cea8);--dck-syn-deleted:light-dark(#cd3131,#f44747);--dck-syn-heading:light-dark(#0451a5,#569cd6);--dck-indent-guide:var(--dsw-alias-border-l1,rgba(0,0,0,.08));--dck-indent-guide-active:var(--dsw-alias-border-l2,rgba(0,0,0,.16))}
.dck-root,.dck-root *,.dck-dialog-scope,.dck-dialog-scope *{box-sizing:border-box}
.dck-root button,.dck-dialog-scope button{font-family:inherit}
.dck-root button:focus-visible,.dck-root [role="tab"]:focus-visible,.dck-root .dck-resizer:focus-visible,.dck-dialog-scope button:focus-visible{outline:2px solid var(--dck-accent);outline-offset:1px}
.dck-root ::selection{background:var(--dsw-alias-bg-document-selection,var(--dsw-alias-bg-multi-select,rgba(59,130,246,.18)))}
.dck-header{flex:none;display:grid;grid-template-columns:minmax(0,1fr) minmax(180px,420px) minmax(0,1fr);align-items:center;gap:8px;height:36px;padding:0 10px;border-bottom:1px solid var(--dck-border);background:var(--dck-surface)}
.dck-brand{display:flex;align-items:center;gap:6px;min-width:0}
.dck-brand-mark{display:inline-flex;align-items:center;justify-content:center;flex:none}
.dck-brand-name{font-size:12.5px;font-weight:600;letter-spacing:.2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dck-header-tail{min-width:0;display:flex;align-items:center;justify-content:flex-end}
.dck-quick{display:flex;align-items:center;gap:6px;min-width:0;height:25px;padding:0 7px;border:1px solid var(--dck-border);border-radius:6px;background:var(--dsw-specific-input-major,var(--dck-surface-2));color:var(--dck-dim);font:inherit;text-align:left;cursor:text}
.dck-quick:hover{border-color:var(--dck-border-strong)}
.dck-quick:focus-within{border-color:var(--dck-accent)}
.dck-quick-icon{display:inline-flex;flex:none}
.dck-quick-placeholder{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dck-faint);font-size:11.5px}
.dck-kbd{flex:none;height:17px;padding:0 4px;border:1px solid var(--dck-border-strong);border-radius:4px;background:var(--dck-surface);color:var(--dck-faint);font-family:var(--dck-mono);font-size:9.5px;line-height:15px;white-space:nowrap}
.dck-quick-mask{position:absolute;inset:0;z-index:60;display:flex;align-items:flex-start;justify-content:center;padding:46px 16px 16px;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.18))}
.dck-quick-panel{width:min(660px,100%);max-height:min(70vh,520px);display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--dck-border-strong);border-radius:10px;background:var(--dck-surface);box-shadow:0 16px 40px rgba(0,0,0,.24)}
.dck-quick-search{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--dck-border)}
.dck-quick-search:focus-within{box-shadow:inset 0 -2px 0 var(--dck-accent)}
.dck-quick-search .dck-quick-icon{color:var(--dck-dim)}
.dck-quick-search:focus-within .dck-quick-icon{color:var(--dck-accent)}
.dck-quick-input{flex:1;min-width:0;height:28px;padding:0;border:0;outline:none;background:transparent;color:var(--dck-text);font:inherit;font-size:13px}
.dck-quick-input::placeholder{color:var(--dck-faint)}
.dck-quick-refresh{display:inline-flex;align-items:center;justify-content:center;flex:none;width:24px;height:24px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--dck-dim);cursor:pointer}
.dck-quick-refresh:hover:not(:disabled){background:var(--dck-hover);color:var(--dck-text)}
.dck-quick-refresh:disabled{opacity:.45;cursor:default}
.dck-quick-results{flex:1;min-height:48px;overflow:auto;padding:5px}
.dck-quick-results.dck-searching{opacity:.65}
.dck-quick-linehint{padding:5px 10px;border-bottom:1px solid var(--dck-border);background:var(--dck-surface-2);color:var(--dck-accent);font-size:10.5px}
.dck-quick-result{display:flex;align-items:center;gap:8px;width:100%;min-width:0;padding:5px 7px;border:0;border-radius:6px;background:transparent;color:var(--dck-text);font:inherit;text-align:left;cursor:pointer}
.dck-quick-result:hover,.dck-quick-result.dck-quick-selected{background:var(--dck-active)}
.dck-quick-result-icon{display:inline-flex;flex:none}
.dck-quick-result-main{display:flex;flex:1;flex-direction:column;gap:1px;min-width:0}
.dck-quick-result-name{display:flex;align-items:center;gap:6px;min-width:0;font-size:12px;font-weight:600}
.dck-quick-result-filename{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dck-quick-result-path{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dck-faint);font-size:10.5px}
.dck-quick-result-badge{flex:none;margin-left:auto;padding:1px 5px;border-radius:999px;background:var(--dsw-alias-bg-multi-select,var(--dck-hover));color:var(--dck-dim);font-size:9px;font-weight:500;white-space:nowrap}
.dck-quick-match{padding:0;background:transparent;color:var(--dck-accent);font-weight:700}
.dck-quick-empty{display:flex;align-items:center;justify-content:center;min-height:84px;padding:12px;color:var(--dck-dim);font-size:11.5px;text-align:center;word-break:break-word}
.dck-quick-empty.dck-quick-error{color:var(--dck-danger)}
.dck-quick-footer{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 10px;border-top:1px solid var(--dck-border);background:var(--dck-surface-2);color:var(--dck-faint);font-size:10px}
.dck-quick-status{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dck-quick-keys{flex:none;white-space:nowrap}
.dck-body{flex:1;min-height:0;display:flex;align-items:stretch}
.dck-activity{flex:none;width:40px;display:flex;flex-direction:column;align-items:center;gap:2px;padding:6px 0;border-right:1px solid var(--dck-border);background:var(--dck-surface)}
.dck-act{position:relative;display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dck-dim);cursor:pointer}
.dck-act:hover{background:var(--dck-hover);color:var(--dck-text)}
.dck-act-active{background:var(--dck-active);color:var(--dck-accent)}
.dck-act-active::before{content:'';position:absolute;left:0;top:7px;bottom:7px;width:2px;border-radius:0 2px 2px 0;background:var(--dck-accent)}
.dck-sidebar{flex:none;display:flex;flex-direction:column;min-width:0;min-height:0;border-right:1px solid var(--dck-border);background:var(--dck-surface);overflow:hidden}
.dck-sidebar-head{flex:none;display:flex;align-items:center;gap:6px;height:32px;padding:0 6px 0 10px;border-bottom:1px solid var(--dck-border);background:var(--dck-surface)}
.dck-sidebar-title{flex:1;min-width:0;color:var(--dck-dim);font-size:11px;font-weight:600;letter-spacing:.04em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dck-sidebar-actions{display:flex;align-items:center;gap:1px;margin-left:auto}
.dck-tool{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--dck-dim);cursor:pointer}
.dck-tool:hover:not(:disabled){background:var(--dck-hover);color:var(--dck-text)}
.dck-tool:disabled{opacity:.4;cursor:default}
.dck-tool.dck-on{background:var(--dck-hover);color:var(--dck-accent)}
.dck-spinning{display:inline-flex;animation:dck-spin .9s linear infinite}
.dck-sidebar-body{flex:1;min-height:0;display:flex;flex-direction:column}
.dck-resizer{flex:none;width:4px;cursor:col-resize;background:transparent;transition:background .1s}
.dck-resizer:hover,.dck-resizer:active{background:var(--dck-border-strong)}
.dck-tree{flex:1;min-height:0;overflow:auto;padding:4px 4px 12px}
.dck-tree::-webkit-scrollbar{width:9px;height:9px}
.dck-node{display:block}
.dck-row{display:flex;align-items:center;gap:4px;width:100%;height:22px;padding-top:0;padding-bottom:0;padding-right:6px;border:0;border-radius:4px;background:transparent;color:var(--dck-text);font:inherit;font-size:12px;line-height:22px;text-align:left;cursor:pointer;user-select:none;flex-shrink:0}
.dck-row:hover{background:var(--dck-hover)}
.dck-row-active{background:var(--dck-active)}
.dck-row-context{background:var(--dck-active);box-shadow:inset 2px 0 0 var(--dck-accent)}
.dck-inline-wrap{display:flex;flex-direction:column;padding:1px 4px 0}
.dck-inline-row{display:flex;align-items:center;gap:4px;height:24px;min-width:0;padding-right:6px}
.dck-inline-input{flex:1;min-width:0;height:22px;padding:0 5px;border:1px solid var(--dck-accent);border-radius:4px;background:var(--dsw-specific-input-major,var(--dck-surface));color:var(--dck-text);font:inherit;font-size:11.5px;outline:none;box-shadow:0 0 0 1px var(--dck-accent)}
.dck-inline-input[aria-invalid="true"]{border-color:var(--dck-danger);box-shadow:0 0 0 1px var(--dck-danger)}
.dck-inline-input::placeholder{color:var(--dck-faint)}
.dck-inline-error{padding:1px 6px 3px;color:var(--dck-danger);font-size:10.5px;line-height:1.4;word-break:break-word}
.dck-row-ignored .dck-name{color:var(--dck-faint)}
.dck-chev{flex:none;display:inline-flex;align-items:center;justify-content:center;width:12px;height:14px;color:var(--dck-faint);transition:transform .1s ease}
.dck-chev-open{transform:rotate(90deg)}
.dck-chev-file{visibility:hidden}
.dck-folder{flex:none;display:inline-flex;align-items:center;justify-content:center;color:var(--dck-dim)}
.dck-folder-root{color:var(--dck-accent)}
.dck-folder-ignored{opacity:.68}
.dck-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dck-ignored-badge{flex:none;padding:0 4px;border:1px solid var(--dck-border);border-radius:4px;color:var(--dck-faint);font-size:9px;line-height:14px;white-space:nowrap}
.dck-spinner{flex:none;width:11px;height:11px;border:1.5px solid var(--dck-border-strong);border-top-color:var(--dck-accent);border-radius:50%;animation:dck-spin .8s linear infinite}
.dck-row-spinner{margin-left:2px}
.dck-children{display:flex;flex-direction:column}
.dck-tree-message{display:flex;align-items:center;gap:5px;min-height:22px;padding-right:6px;color:var(--dck-faint);font-size:10.5px;line-height:1.45;white-space:normal;word-break:break-word}
.dck-tree-error{align-items:flex-start;padding-top:3px;padding-bottom:3px;color:var(--dck-danger)}
.dck-tree-error-text{flex:1;min-width:0}
.dck-link{flex:none;padding:0;border:0;background:transparent;color:var(--dck-accent);font:inherit;font-size:10.5px;line-height:inherit;text-decoration:underline;cursor:pointer}
.dck-banner{flex:none;display:flex;align-items:flex-start;gap:6px;margin:6px 6px 0;padding:6px 8px;border:1px solid var(--dck-danger);border-radius:6px;background:var(--dsw-alias-interactive-bg-hover-danger,rgba(207,34,46,.08));color:var(--dck-danger);font-size:11px;line-height:1.45}
.dck-banner-text{flex:1;min-width:0;word-break:break-word}
.dck-banner .dck-link{color:var(--dck-danger);font-size:11px}
.dck-empty,.dck-side-pane{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:24px 16px;text-align:center;color:var(--dck-dim);overflow:auto}
.dck-side-pane{align-items:stretch;justify-content:flex-start;padding:0;overflow:auto}
.dck-side-pane .dck-empty{min-height:160px}
.dck-empty-icon{display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;margin-bottom:2px;border:1px solid var(--dck-border);border-radius:10px;background:var(--dck-surface-2);color:var(--dck-accent)}
.dck-empty-title{font-size:12.5px;font-weight:600;color:var(--dck-text)}
.dck-empty-hint{max-width:230px;font-size:11.5px;line-height:1.55}
.dck-btn{display:inline-flex;align-items:center;justify-content:center;height:24px;padding:0 10px;border:1px solid var(--dck-border-strong);border-radius:6px;background:var(--dck-surface-2);color:var(--dck-text);font:inherit;font-size:11.5px;white-space:nowrap;cursor:pointer}
.dck-btn:hover{background:var(--dck-hover)}
.dck-btn.dck-btn-danger{border-color:var(--dck-danger);color:var(--dck-danger)}
.dck-btn.dck-btn-danger:hover{background:var(--dsw-alias-interactive-bg-hover-danger,rgba(207,34,46,.12))}
.dck-btn:disabled{opacity:.55;cursor:not-allowed}
.dck-btn:disabled:hover,.dck-btn.dck-btn-danger:disabled:hover{background:var(--dck-surface-2)}
.dck-ficon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:3px;font-family:var(--dck-mono);font-size:7px;font-weight:800;line-height:16px;letter-spacing:-.15px;text-align:center;user-select:none}
.dck-ficon-plain{color:var(--dck-faint);line-height:1;border-radius:0}
.dck-ficon-php{background:#777bb4;color:#fff}
.dck-ficon-js{background:#f7df1e;color:#1f2328}
.dck-ficon-ts{background:#3178c6;color:#fff}
.dck-ficon-vue{background:#41b883;color:#0d2f23}
.dck-ficon-json{background:#9a6700;color:#fff}
.dck-ficon-xml{background:#b45309;color:#fff}
.dck-ficon-python{background:#3776ab;color:#ffd43b}
.dck-ficon-html{background:#d9482b;color:#fff}
.dck-ficon-css{background:#1572b6;color:#fff}
.dck-ficon-markdown{background:#64748b;color:#fff}
.dck-ficon-yaml{background:#6f651c;color:#fff}
.dck-ficon-shell{background:#2f855a;color:#fff}
.dck-ficon-sql{background:#336791;color:#fff}
.dck-ficon-go{background:#00add8;color:#082f49}
.dck-ficon-rust{background:#b7410e;color:#fff}
.dck-ficon-c{background:#5b6b7a;color:#fff}
.dck-ficon-csharp{background:#512bd4;color:#fff}
.dck-ficon-ruby{background:#b91c1c;color:#fff}
.dck-ficon-toml{background:#9c4221;color:#fff}
.dck-ficon-ini{background:#6b7280;color:#fff}
.dck-ficon-docker{background:#2496ed;color:#fff}
.dck-ficon-env{background:#4b5563;color:#fff}
.dck-ficon-text{background:#6b7280;color:#fff}
.dck-ficon-java{background:#b07219;color:#fff}
.dck-editor{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--dck-bg);overflow:hidden}
.dck-tabs{flex:none;display:flex;align-items:stretch;height:32px;overflow-x:auto;overflow-y:hidden;border-bottom:1px solid var(--dck-border);background:var(--dck-surface-2);scrollbar-width:none}
.dck-tabs::-webkit-scrollbar{display:none}
.dck-tab{position:relative;flex:none;display:inline-flex;align-items:center;gap:5px;min-width:104px;max-width:240px;height:32px;padding:0 5px 0 9px;border-right:1px solid var(--dck-border);border-top:2px solid transparent;background:transparent;color:var(--dck-dim);font-size:11.5px;white-space:nowrap;cursor:pointer;user-select:none}
.dck-tab:hover{background:var(--dck-hover);color:var(--dck-text)}
.dck-tab-active{background:var(--dck-bg);color:var(--dck-text);border-top-color:var(--dck-accent)}
.dck-tab-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dck-dirty-dot{flex:none;width:7px;height:7px;margin:0 2px 0 1px;border-radius:50%;background:var(--dck-accent);box-shadow:0 0 0 1.5px var(--dck-tab-active-dot-ring,transparent)}
.dck-tab-close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--dck-faint);cursor:pointer}
.dck-tab-close:hover{background:var(--dck-hover);color:var(--dck-text)}
.dck-crumbs{flex:none;display:flex;align-items:center;gap:8px;height:28px;padding:0 12px;overflow:hidden;border-bottom:1px solid var(--dck-border);background:var(--dck-bg);color:var(--dck-dim);font-size:11px;white-space:nowrap}
.dck-crumbs-list{flex:1;min-width:0;display:flex;align-items:center;gap:2px;overflow:hidden}
.dck-crumb{flex:0 1 auto;min-width:0;max-width:240px;overflow:hidden;text-overflow:ellipsis;color:var(--dck-faint)}
.dck-crumb-last{color:var(--dck-text)}
.dck-crumb-sep{flex:none;display:inline-flex;align-items:center;color:var(--dck-faint);opacity:.75}
.dck-readonly{flex:none;padding:0 5px;border:1px solid var(--dck-border);border-radius:6px;color:var(--dck-faint);font-size:9.5px;line-height:15px;font-variant-numeric:tabular-nums}
.dck-save-btn{flex:none;margin-left:-4px}
.dck-save-btn.dck-save-dirty{color:var(--dck-accent)}
.dck-editor-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.dck-editor-host{flex:1;min-width:0;min-height:0;display:flex;overflow:hidden}
.dck-editor-host > div{flex:1;min-width:0;min-height:0}
.dck-editor-banner{flex:none;display:flex;align-items:center;gap:6px;padding:5px 10px;border-bottom:1px solid var(--dck-border);background:var(--dck-surface-2);color:var(--dck-dim);font-size:10.5px;line-height:1.45}
.dck-editor-banner.dck-warn{color:var(--dck-warn);background:var(--dsw-alias-state-warn-tertiary,var(--dck-surface-2))}
.dck-editor-banner.dck-error{color:var(--dck-danger);background:var(--dsw-alias-interactive-bg-hover-danger,rgba(207,34,46,.08));border-bottom-color:var(--dck-danger)}
.dck-editor-banner-text{flex:1;min-width:0;word-break:break-word}
.dck-editor-banner .dck-link{font-size:10.5px}
.dck-welcome{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:24px;background:var(--dck-bg);color:var(--dck-dim);text-align:center}
.dck-welcome-icon{display:inline-flex;align-items:center;justify-content:center;width:56px;height:56px;margin-bottom:4px;border:1px solid var(--dck-border);border-radius:14px;background:var(--dck-surface-2);color:var(--dck-accent)}
.dck-welcome-title{margin:0;font-size:14px;font-weight:600;color:var(--dck-text)}
.dck-welcome-hint{max-width:420px;margin:0;font-size:11.5px;line-height:1.6}
.dck-welcome-shortcut{display:inline-flex;align-items:center;gap:5px;margin-top:4px;color:var(--dck-faint);font-size:10.5px}
.dck-code-scroll{flex:1;min-height:0;overflow:auto;background:var(--dck-bg)}
.dck-code{width:max-content;min-width:100%;margin:0;padding:10px 14px 32px;background:var(--dck-bg);color:var(--dck-text);font-family:var(--dck-mono);font-size:11.5px;line-height:1.55;tab-size:4;white-space:pre}
.dck-code code{font:inherit}
.dck-scroll{scrollbar-width:thin;scrollbar-color:var(--dck-border-strong) transparent}
.dck-scroll::-webkit-scrollbar{width:9px;height:9px}
.dck-scroll::-webkit-scrollbar-track{background:transparent}
.dck-scroll::-webkit-scrollbar-thumb{border:2px solid transparent;border-radius:8px;background:var(--dck-border-strong);background-clip:content-box}
.dck-scroll::-webkit-scrollbar-thumb:hover{background:var(--dck-faint);background-clip:content-box;border:2px solid transparent}
.dck-scroll::-webkit-scrollbar-corner{background:transparent}
.dck-message{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:32px 24px;overflow:auto;background:var(--dck-bg)}
.dck-message-card{display:flex;flex-direction:column;align-items:center;gap:8px;max-width:480px;text-align:center}
.dck-message-icon{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;margin-bottom:2px;border:1px solid var(--dck-border);border-radius:12px;background:var(--dck-surface-2);color:var(--dck-accent)}
.dck-message-icon.dck-tone-warn{color:var(--dck-warn)}
.dck-message-icon.dck-tone-error{color:var(--dck-danger)}
.dck-message-title{margin:0;font-size:13px;font-weight:600;color:var(--dck-text)}
.dck-message-detail{margin:0;font-size:11.5px;line-height:1.6;color:var(--dck-dim);word-break:break-word}
.dck-message .dck-btn{margin-top:6px}
.dck-menu{position:fixed;z-index:80;display:flex;flex-direction:column;min-width:168px;padding:4px;border:1px solid var(--dck-border-strong);border-radius:7px;background:var(--dck-surface);box-shadow:0 10px 28px rgba(0,0,0,.18)}
.dck-menu-item{display:flex;align-items:center;width:100%;padding:5px 8px;border:0;border-radius:5px;background:transparent;color:var(--dck-text);font:inherit;font-size:11.5px;line-height:1.4;text-align:left;white-space:nowrap;cursor:pointer}
.dck-menu-item:hover:not(:disabled){background:var(--dck-hover)}
.dck-menu-item:disabled{opacity:.45;cursor:default}
.dck-menu-sep{height:1px;margin:4px 2px;background:var(--dck-border)}
.dck-mask{position:absolute;inset:0;z-index:90;display:flex;align-items:center;justify-content:center;padding:20px;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.32))}
.dck-modal{width:min(420px,100%);max-height:82%;overflow:auto;padding:14px;border:1px solid var(--dck-border-strong);border-radius:10px;background:var(--dck-surface);box-shadow:0 18px 48px rgba(0,0,0,.28)}
.dck-modal-title{margin:0 0 6px;font-size:13px;font-weight:600;color:var(--dck-text)}
.dck-modal-text{margin:0 0 12px;font-size:11.5px;line-height:1.55;color:var(--dck-dim);word-break:break-word}
.dck-modal-actions{display:flex;justify-content:flex-end;gap:8px}
.dck-dialog-content{display:flex;flex-direction:column;gap:8px}
.dck-dialog-hint{margin:0;color:var(--dck-dim);font-size:11px;line-height:1.55;word-break:break-word}
.dck-danger-text{color:var(--dck-danger)}
.dck-input{width:100%;height:30px;padding:0 8px;border:1px solid var(--dck-border-strong);border-radius:6px;background:var(--dsw-specific-input-major,var(--dck-surface-2));color:var(--dck-text);font:inherit;font-size:12px;outline:none}
.dck-input:focus{border-color:var(--dck-accent);box-shadow:0 0 0 1px var(--dck-accent)}
.dck-settings-body{gap:8px}
.dck-settings-label{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--dck-dim)}
.dck-settings-hint{margin:0;font-size:10.5px;line-height:1.55;color:var(--dck-faint);word-break:break-word}
.dck-settings-section{margin-top:2px;font-size:11px;font-weight:600;color:var(--dck-dim)}
.dck-settings-loading{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--dck-dim)}
.dck-settings-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.dck-settings-list li{display:flex;flex-direction:column;gap:1px;padding:4px 6px;border:1px solid var(--dck-border);border-radius:5px;background:var(--dck-surface-2)}
.dck-settings-editor-name{font-size:11px;color:var(--dck-text)}
.dck-settings-editor-path{font-family:var(--dck-mono);font-size:10px;color:var(--dck-dim);word-break:break-all}
.dck-btn.dck-btn-primary{border-color:var(--dck-accent);background:var(--dck-accent);color:var(--dsw-alias-label-on-color,#fff)}
.dck-btn.dck-btn-primary:hover:not(:disabled){filter:brightness(1.05)}
.dck-context-surface{position:fixed;z-index:1000;min-width:224px;max-width:min(320px,calc(100vw - 16px));max-height:calc(100vh - 16px);overflow:auto;padding:6px;border:1px solid var(--dck-border);border-radius:14px;background:var(--dsw-specific-menu,var(--dsw-menu-surface-fill,var(--dck-surface)));box-shadow:0 10px 32px rgba(0,0,0,.16)}
.dck-context-item{display:flex;align-items:center;gap:10px;width:100%;height:32px;padding:0 10px;border:0;border-radius:8px;background:transparent;color:var(--dck-text);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer;white-space:nowrap}
.dck-context-item:hover:not(:disabled),.dck-context-item:focus-visible{background:var(--dck-hover);outline:none}
.dck-context-item:disabled{opacity:.45;cursor:default}
.dck-context-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;color:var(--dck-dim)}
.dck-context-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dck-context-shortcut{flex:none;margin-left:auto;color:var(--dck-faint);font-size:11px;line-height:16px;white-space:nowrap}
.dck-context-sep{height:1px;margin:5px 6px;background:var(--dck-border)}
.dck-context-danger{color:var(--dsw-alias-state-error-primary,var(--dck-danger))}
.dck-context-danger .dck-context-icon{color:currentColor}
.dck-context-danger:hover:not(:disabled),.dck-context-danger:focus-visible{background:var(--dsw-alias-interactive-bg-hover-danger,rgba(207,34,46,.08))}
.dck-file-notice{margin:6px 6px 0;border-radius:6px;background:var(--dck-surface-2);border:1px solid var(--dck-border);color:var(--dck-dim);padding:5px 8px;font-size:10.5px;line-height:1.45;display:flex;align-items:flex-start;gap:6px}
.dck-file-notice .dck-file-notice-text{flex:1;min-width:0;word-break:break-word}
.dck-file-notice-error{border-color:var(--dck-danger);color:var(--dck-danger);background:var(--dsw-alias-interactive-bg-hover-danger,rgba(207,34,46,.08))}
.dck-file-notice-success{border-color:var(--dck-accent)}
.dck-search-match-temp{background:var(--dsw-alias-bg-document-selection,var(--dsw-alias-bg-multi-select,rgba(59,130,246,.22)));box-shadow:inset 0 0 0 1px var(--dck-accent);border-radius:2px}
.dck-search-pane{flex:1;min-height:0;display:flex;flex-direction:column}
.dck-search-toolbar{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:2px;padding:3px 6px;border-bottom:1px solid var(--dck-border);background:var(--dck-surface)}
.dck-search-form{flex:none;display:flex;flex-direction:column;gap:4px;padding:6px;border-bottom:1px solid var(--dck-border)}
.dck-search-row{display:flex;align-items:flex-start;gap:3px;min-width:0}
.dck-search-toggle{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:26px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--dck-faint);cursor:pointer}
.dck-search-toggle:hover{background:var(--dck-hover);color:var(--dck-text)}
.dck-search-toggle .dck-chev{width:12px;height:14px}
.dck-search-field{flex:1;min-width:0;display:flex;align-items:center;height:26px;padding-left:6px;border:1px solid var(--dck-border);border-radius:5px;background:var(--dsw-specific-input-major,var(--dck-surface-2))}
.dck-search-field:focus-within{border-color:var(--dck-accent);box-shadow:0 0 0 1px var(--dck-accent)}
.dck-search-field input{flex:1;min-width:0;height:24px;padding:0;border:0;outline:none;background:transparent;color:var(--dck-text);font:inherit;font-size:11.5px}
.dck-search-field input::placeholder{color:var(--dck-faint)}
.dck-search-toggles{display:flex;flex:none;align-items:center;gap:1px;padding-right:2px}
.dck-search-opt{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:18px;padding:0 3px;border:1px solid transparent;border-radius:3px;background:transparent;color:var(--dck-faint);font-family:var(--dck-mono);font-size:9px;font-weight:600;line-height:16px;cursor:pointer}
.dck-search-opt:hover{background:var(--dck-hover);color:var(--dck-text)}
.dck-search-opt[aria-pressed="true"]{border-color:var(--dck-accent);background:var(--dck-active);color:var(--dck-accent)}
.dck-search-ellipsis{flex:none;width:24px;height:26px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--dck-dim);font-size:16px;line-height:22px;cursor:pointer}
.dck-search-ellipsis:hover,.dck-search-ellipsis[aria-expanded="true"]{background:var(--dck-hover);color:var(--dck-accent)}
.dck-search-replace-row{padding-left:21px}
.dck-search-replace-all{flex:none;width:24px;height:26px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--dck-accent);cursor:pointer}
.dck-search-replace-all:hover:not(:disabled){background:var(--dck-hover)}
.dck-search-replace-all:disabled{opacity:.4;cursor:not-allowed}
.dck-search-filters{display:flex;flex-direction:column;gap:4px;padding:3px 0 0 21px}
.dck-search-filter{display:flex;flex-direction:column;gap:2px;color:var(--dck-dim);font-size:10px}
.dck-search-filter .dck-search-field{height:24px;padding:0 6px}
.dck-search-filter input{height:22px;font-size:10.5px}
.dck-search-ignore-toggle{display:inline-flex;align-items:center;gap:5px;margin-top:1px;color:var(--dck-dim);font-size:10.5px;cursor:pointer}
.dck-search-ignore-toggle input{margin:0;accent-color:var(--dck-accent)}
.dck-search-notice,.dck-search-warning{margin:6px 6px 0;padding:5px 7px;border:1px solid var(--dck-border);border-radius:5px;font-size:10.5px;line-height:1.45;word-break:break-word;background:var(--dck-surface-2);color:var(--dck-dim)}
.dck-search-notice{border-color:var(--dck-accent);color:var(--dck-text)}
.dck-search-warning{border-color:var(--dck-warn);color:var(--dck-warn)}
.dck-search-error{margin:6px 6px 0;padding:5px 7px;border:1px solid var(--dck-danger);border-radius:5px;background:var(--dsw-alias-interactive-bg-hover-danger,rgba(207,34,46,.08));color:var(--dck-danger);font-size:10.5px;line-height:1.45;word-break:break-word}
.dck-search-summary{flex:none;display:flex;align-items:center;gap:6px;padding:5px 8px;border-bottom:1px solid var(--dck-border);color:var(--dck-dim);font-size:10.5px}
.dck-search-summary-meta{margin-left:auto;color:var(--dck-faint);font-size:9.5px;white-space:nowrap}
.dck-search-scope{flex:none;display:flex;align-items:center;gap:6px;margin:6px 6px 0;padding:5px 7px;border:1px solid var(--dck-border);border-radius:5px;background:var(--dck-surface-2);color:var(--dck-dim);font-size:10.5px;line-height:1.45}
.dck-search-scope-label{flex:1;min-width:0;word-break:break-word}
.dck-search-results{flex:1;min-height:0;overflow:auto;padding:2px 4px 14px}
.dck-search-workspace{margin-top:2px}
.dck-search-workspace-toggle{display:flex;align-items:center;gap:4px;width:100%;height:24px;padding:0 5px;border:0;border-radius:4px;background:transparent;color:var(--dck-text);font:inherit;font-size:11.5px;font-weight:600;text-align:left;cursor:pointer}
.dck-search-workspace-toggle:hover{background:var(--dck-hover)}
.dck-search-workspace-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dck-search-badge{flex:none;min-width:16px;padding:0 4px;border-radius:8px;background:var(--dck-hover);color:var(--dck-dim);font-family:var(--dck-mono);font-size:9px;line-height:14px;text-align:center}
.dck-search-file{margin-left:10px}
.dck-search-file-head{display:flex;align-items:center;gap:1px;min-width:0}
.dck-search-file-toggle{flex:1;min-width:0;display:flex;align-items:center;gap:4px;height:22px;padding:0 4px;border:0;border-radius:4px;background:transparent;color:var(--dck-text);font:inherit;font-size:11px;text-align:left;cursor:pointer}
.dck-search-file-toggle:hover{background:var(--dck-hover)}
.dck-search-file-name{flex:none;max-width:48%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
.dck-search-file-path{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dck-faint);font-size:10px}
.dck-search-file-action{flex:none;display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--dck-dim);cursor:pointer;opacity:0;transition:opacity .1s}
.dck-search-file-action:hover:not(:disabled){background:var(--dck-hover);color:var(--dck-accent)}
.dck-search-file-action:disabled{opacity:0;cursor:not-allowed}
.dck-search-file-head:hover .dck-search-file-action,.dck-search-file-head:focus-within .dck-search-file-action{opacity:1}
.dck-search-file-action:disabled:hover{background:transparent}
.dck-search-file-matches{display:flex;flex-direction:column;margin-left:12px}
.dck-search-match-row{display:flex;align-items:center;gap:2px;min-width:0}
.dck-search-match{flex:1;min-width:0;display:flex;align-items:center;gap:6px;height:22px;padding:0 4px;border:0;border-radius:4px;background:transparent;color:var(--dck-text);font:inherit;font-size:10.5px;text-align:left;cursor:pointer}
.dck-search-match:hover{background:var(--dck-hover)}
.dck-search-line{flex:none;min-width:22px;color:var(--dck-faint);font-family:var(--dck-mono);font-size:9.5px;text-align:right}
.dck-search-snippet{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:pre;font-family:var(--dck-mono);font-size:10px}
.dck-search-hit{padding:0;border-radius:2px;background:var(--dsw-alias-bg-document-selection,var(--dsw-alias-bg-multi-select,rgba(59,130,246,.22)));color:inherit;font-weight:700}
.dck-search-match-actions{flex:none;display:flex;align-items:center;gap:1px;opacity:0;transition:opacity .1s}
.dck-search-match-row:hover .dck-search-match-actions,.dck-search-match-row:focus-within .dck-search-match-actions{opacity:1}
.dck-search-match-action{display:inline-flex;align-items:center;justify-content:center;width:21px;height:21px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--dck-dim);cursor:pointer}
.dck-search-match-action:hover:not(:disabled){background:var(--dck-hover);color:var(--dck-accent)}
.dck-search-match-action:disabled{opacity:.35;cursor:not-allowed}
.dck-search-empty{display:flex;align-items:center;flex-direction:column;justify-content:center;gap:6px;min-height:150px;padding:18px 12px;color:var(--dck-dim);font-size:11px;line-height:1.55;text-align:center}
.dck-search-active-filters{max-width:100%;color:var(--dck-faint);font-size:10px;word-break:break-word}
@media (hover:none){.dck-search-file-action,.dck-search-match-actions{opacity:1}}
.dck-search-pane .dck-side-pane{flex:1}
@keyframes dck-spin{to{transform:rotate(360deg)}}
@media (max-width:720px){
  .dck-header{grid-template-columns:auto minmax(0,1fr) auto;gap:6px;padding:0 8px}
  .dck-brand-name,.dck-kbd{display:none}
}
@media (prefers-reduced-motion:reduce){
  .dck-spinner,.dck-spinning{animation:none}
  .dck-chev{transition:none}
}
`

    // ------------------------------------------------------------ 展示组件

    function MessagePane({ tone = 'info', icon, title, detail, action }) {
      return h('div', { className: 'dck-message' },
        h('div', { className: 'dck-message-card' },
          h('span', { className: `dck-message-icon dck-tone-${tone}` }, icon),
          h('h3', { className: 'dck-message-title' }, title),
          detail === undefined || detail === null ? null : h('p', { className: 'dck-message-detail' }, detail),
          action ?? null,
        ),
      )
    }

    function Welcome({ t }) {
      return h('div', { className: 'dck-welcome' },
        h('span', { className: 'dck-welcome-icon' }, Icons.code(36)),
        h('h3', { className: 'dck-welcome-title' }, t('noTabsTitle')),
        h('p', { className: 'dck-welcome-hint' }, t('noTabsHint')),
        h('span', { className: 'dck-welcome-shortcut' },
          h('kbd', { className: 'dck-kbd' }, shortcutLabel()),
          h('span', null, t('welcomeShortcut')),
        ),
      )
    }

    function EmptyState({ icon, title, hint, action }) {
      return h('div', { className: 'dck-empty' },
        h('span', { className: 'dck-empty-icon' }, icon),
        h('div', { className: 'dck-empty-title' }, title),
        hint === undefined ? null : h('div', { className: 'dck-empty-hint' }, hint),
        action ?? null,
      )
    }

    function TreeInlineRow({ inlineEdit, depth, kind, controller, t, inputRef }) {
      const busy = inlineEdit.busy === true
      const paddingLeft = `${6 + depth * 12}px`
      const isFolderIcon = kind === 'folder'
      return h('div', { className: 'dck-inline-wrap' },
        h('div', { className: 'dck-inline-row', style: { paddingLeft } },
          h('span', { className: 'dck-chev dck-chev-file', 'aria-hidden': true }),
          isFolderIcon
            ? h('span', { className: 'dck-folder' }, folderIcon(false, 15))
            : h(FileIcon, { name: inlineEdit.value || 'file.txt' }),
          h('input', {
            ref: inputRef,
            type: 'text',
            className: 'dck-inline-input',
            value: inlineEdit.value,
            placeholder: inlineEdit.mode === 'newFile' ? 'utils/format.ts' : t('inlineNameLabel'),
            'aria-label': t('inlineNameLabel'),
            'aria-invalid': inlineEdit.error !== null && inlineEdit.error !== undefined ? 'true' : undefined,
            title: t('inlineNameHint'),
            autoComplete: 'off',
            spellCheck: false,
            disabled: busy,
            onChange: event => controller.setInlineEditValue(event.target.value),
            onKeyDown: event => {
              if (event.isComposing === true || event.keyCode === 229) return
              if (event.key === 'Enter') {
                event.preventDefault()
                void controller.confirmInlineEdit()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                controller.cancelInlineEdit()
              }
            },
          }),
        ),
        inlineEdit.error !== null && inlineEdit.error !== undefined
          ? h('div', { className: 'dck-inline-error', role: 'alert', style: { paddingLeft: `${6 + (depth + 1) * 12 + 16}px` } }, inlineEdit.error)
          : null,
      )
    }

    function TreeNode({ node, state, controller, t, activeTab, onTreeContextMenu, inlineInputRef }) {
      const isFile = node.kind === 'file'
      const isFolder = !isFile
      const isActive = isFile && activeTab !== null
        && activeTab.workspaceId === node.workspaceId
        && activeTab.path === node.path
      const rawChildren = node.children === null
        ? []
        : node.children.map(key => state.nodes[key]).filter(Boolean)
      const children = rawChildren.filter(child => state.showIgnored || !child.ignored)
      const workspace = node.kind === 'workspace'
        ? state.workspaces.find(item => item.id === node.workspaceId)
        : null
      const rowTitle = node.kind === 'workspace' && workspace !== null ? workspace.path : node.path
      const contextTarget = state.contextMenu !== null
        && state.contextMenu !== undefined
        && state.contextMenu.workspaceId === node.workspaceId
        && state.contextMenu.relativePath === node.path
      const isRenamingThis = state.inlineEdit !== null
        && state.inlineEdit !== undefined
        && state.inlineEdit.mode === 'rename'
        && state.inlineEdit.workspaceId === node.workspaceId
        && state.inlineEdit.targetPath === node.path
      const isCreatingHere = state.inlineEdit !== null
        && state.inlineEdit !== undefined
        && (state.inlineEdit.mode === 'newFile' || state.inlineEdit.mode === 'newFolder')
        && state.inlineEdit.workspaceId === node.workspaceId
        && state.inlineEdit.parentPath === node.path
      let subtree = null
      const inlineRow = isCreatingHere
        ? h(TreeInlineRow, {
          inlineEdit: state.inlineEdit,
          depth: node.depth + 1,
          kind: state.inlineEdit.mode === 'newFolder' ? 'folder' : 'file',
          controller,
          t,
          inputRef: inlineInputRef,
        })
        : null
      if (isFolder && node.expanded) {
        if (node.error !== null) {
          subtree = h('div', {
            className: 'dck-tree-message dck-tree-error',
            style: { paddingLeft: `${6 + (node.depth + 1) * 12}px` },
          },
          h('span', { className: 'dck-tree-error-text' }, node.error),
          h('button', {
            type: 'button',
            className: 'dck-link',
            onClick: () => { void controller.retryNode(node.key) },
          }, t('retry')),
          )
        } else if (node.children === null) {
          subtree = h('div', {
            className: 'dck-tree-message',
            style: { paddingLeft: `${6 + (node.depth + 1) * 12}px` },
          },
          h('span', { className: 'dck-spinner', 'aria-hidden': true }),
          h('span', null, t('loadingFolder')),
          )
        } else if (inlineRow !== null) {
          subtree = h('div', { className: 'dck-children' },
            inlineRow,
            children.map(child => h(TreeNode, {
              key: child.key,
              node: child,
              state,
              controller,
              t,
              activeTab,
              onTreeContextMenu,
              inlineInputRef,
            })),
          )
        } else if (children.length === 0) {
          const label = rawChildren.length > 0
            ? t('onlyIgnored')
            : (node.kind === 'workspace' ? t('emptyWorkspace') : t('emptyFolder'))
          subtree = h('div', {
            className: 'dck-tree-message',
            style: { paddingLeft: `${6 + (node.depth + 1) * 12}px` },
          }, label)
        } else {
          subtree = h('div', { className: 'dck-children' },
            children.map(child => h(TreeNode, {
              key: child.key,
              node: child,
              state,
              controller,
              t,
              activeTab,
              onTreeContextMenu,
              inlineInputRef,
            })),
          )
        }
      }
      if (isRenamingThis) {
        return h('div', { className: 'dck-node' },
          h(TreeInlineRow, {
            inlineEdit: state.inlineEdit,
            depth: node.depth,
            kind: isFile ? 'file' : 'folder',
            controller,
            t,
            inputRef: inlineInputRef,
          }),
          subtree,
        )
      }
      return h('div', { className: 'dck-node' },
        h('button', {
          type: 'button',
          className: `dck-row${isActive ? ' dck-row-active' : ''}${contextTarget ? ' dck-row-context' : ''}${node.ignored ? ' dck-row-ignored' : ''}`,
          style: { paddingLeft: `${6 + node.depth * 12}px` },
          title: rowTitle,
          'data-dck-workspace': node.workspaceId,
          'data-dck-path': node.path,
          'aria-haspopup': 'menu',
          'aria-expanded': isFolder ? Boolean(node.expanded) : undefined,
          'aria-current': isActive ? 'true' : undefined,
          onClick: () => {
            if (isFile) void controller.openFile(node)
            else controller.toggleDirectory(node.key)
          },
          onContextMenu: event => {
            event.preventDefault()
            event.stopPropagation()
            onTreeContextMenu?.(node, event)
          },
          onKeyDown: event => {
            if (event.isComposing === true || event.keyCode === 229) return
            if (event.key === 'ContextMenu' || (event.shiftKey === true && event.key === 'F10')) {
              event.preventDefault()
              event.stopPropagation()
              const rect = typeof event.currentTarget?.getBoundingClientRect === 'function'
                ? event.currentTarget.getBoundingClientRect()
                : null
              onTreeContextMenu?.(node, {
                clientX: rect?.left ?? 0,
                clientY: rect?.bottom ?? 0,
              })
            } else if (event.key === 'F2' && node.kind !== 'workspace') {
              event.preventDefault()
              event.stopPropagation()
              controller.beginRenameInline(node)
            } else if (event.key === 'Delete' && node.kind !== 'workspace') {
              event.preventDefault()
              event.stopPropagation()
              void controller.requestDeleteEntry(node)
            }
          },
        },
        h('span', { className: `dck-chev${node.expanded ? ' dck-chev-open' : ''}${isFile ? ' dck-chev-file' : ''}`, 'aria-hidden': true },
          isFolder ? Icons.chevron(12) : null,
        ),
        isFile
          ? h(FileIcon, { name: node.name })
          : h('span', { className: `dck-folder${node.kind === 'workspace' ? ' dck-folder-root' : ''}${node.ignored ? ' dck-folder-ignored' : ''}` },
            folderIcon(Boolean(node.expanded), 15),
          ),
        h('span', { className: 'dck-name' }, node.name),
        node.ignored
          ? h('span', { className: 'dck-ignored-badge', title: t('ignored') }, t('ignored'))
          : null,
        node.loading
          ? h('span', { className: 'dck-spinner dck-row-spinner', 'aria-hidden': true })
          : null,
        ),
        subtree,
      )
    }

    function TabBar({ state, controller, t, openMenu }) {
      const handleTabKey = (event, index, tab) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          controller.activateTab(tab.id)
          return
        }
        let nextIndex = null
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % state.tabs.length
        else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + state.tabs.length) % state.tabs.length
        else if (event.key === 'Home') nextIndex = 0
        else if (event.key === 'End') nextIndex = state.tabs.length - 1
        if (nextIndex === null) return
        event.preventDefault()
        const nextTab = state.tabs[nextIndex]
        controller.activateTab(nextTab.id)
        const siblings = event.currentTarget?.parentElement?.children
        const nextElement = siblings === undefined || siblings === null ? null : siblings[nextIndex]
        if (nextElement !== null && nextElement !== undefined && typeof nextElement.focus === 'function') {
          nextElement.focus()
        }
      }
      return h('div', { className: 'dck-tabs', role: 'tablist', 'aria-label': t('tabsLabel') },
        state.tabs.map((tab, index) => {
          const active = tab.id === state.activeTabId
          const dirty = state.files[tab.id]?.dirty === true
          return h('div', {
            key: tab.id,
            className: `dck-tab${active ? ' dck-tab-active' : ''}`,
            role: 'tab',
            'aria-selected': active,
            tabIndex: active ? 0 : -1,
            title: `${tab.workspaceTitle} › ${tab.path.split('/').join(' › ')}`,
            onClick: event => {
              controller.activateTab(tab.id)
              if (typeof event?.currentTarget?.focus === 'function') event.currentTarget.focus()
            },
            onMouseDown: event => {
              if (event.button === 1) {
                event.preventDefault()
                controller.closeTab(tab.id)
              }
            },
            onAuxClick: event => {
              if (event.button === 1) event.preventDefault()
            },
            onContextMenu: event => openMenu(event, tab.id),
            onKeyDown: event => handleTabKey(event, index, tab),
          },
          h(FileIcon, { name: tab.name }),
          h('span', { className: 'dck-tab-name' }, tab.name),
          dirty
            ? h('span', {
              className: 'dck-dirty-dot',
              role: 'img',
              title: t('unsaved'),
              'aria-label': t('unsaved'),
            })
            : null,
          h('button', {
            type: 'button',
            className: 'dck-tab-close',
            title: t('closeTab'),
            'aria-label': `${t('closeTab')} ${tab.name}`,
            onMouseDown: event => event.stopPropagation(),
            onKeyDown: event => event.stopPropagation(),
            onClick: event => {
              event.stopPropagation()
              controller.closeTab(tab.id)
            },
          }, Icons.close(11)),
          )
        }),
      )
    }

    function Breadcrumbs({ tab, file, t, controller }) {
      const segments = [tab.workspaceTitle, ...tab.path.split('/')]
      const items = []
      for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index]
        if (index > 0) {
          items.push(h('span', { key: `sep-${index}`, className: 'dck-crumb-sep', 'aria-hidden': true }, Icons.chevron(10)))
        }
        items.push(h('span', {
          key: `seg-${index}`,
          className: `dck-crumb${index === segments.length - 1 ? ' dck-crumb-last' : ''}`,
          title: segment,
        }, segment))
      }
      let meta = ''
      let canSave = false
      if (file !== undefined && file !== null) {
        if (file.status === 'text') {
          const parts = [formatBytes(file.size)]
          if (file.saving === true) parts.push(t('saving'))
          else if (file.dirty === true) parts.push(t('unsaved'))
          else if (file.editorError !== null && file.editorError !== undefined) parts.push(t('readOnly'))
          meta = parts.join(' · ')
          canSave = file.editorReady === true
        } else if (file.status === 'binary' || file.status === 'too-large') {
          meta = `${formatBytes(file.size)} · ${t('readOnly')}`
        } else if (file.status === 'loading') {
          meta = t('opening')
        }
      }
      const saveDisabled = canSave !== true || file.saving === true || file.dirty !== true
      return h('nav', { className: 'dck-crumbs', 'aria-label': t('breadcrumbsLabel') },
        h('div', { className: 'dck-crumbs-list' }, items),
        meta === '' ? null : h('span', { className: 'dck-readonly' }, meta),
        canSave
          ? h('button', {
            type: 'button',
            className: `dck-tool dck-save-btn${file.dirty === true ? ' dck-save-dirty' : ''}`,
            title: `${t('saveFile')} (${shortcutLabel('S')})`,
            'aria-label': t('saveFile'),
            'aria-keyshortcuts': 'Control+S Meta+S',
            disabled: saveDisabled,
            onClick: () => { void controller.saveTab(tab.id) },
          }, file.saving === true
            ? h('span', { className: 'dck-spinner', 'aria-hidden': true })
            : Icons.save(15))
          : null,
      )
    }

    function CodeEditorPane({ tab, file, controller }) {
      const hostRef = React.useRef(null)
      React.useEffect(() => {
        const host = hostRef.current
        const manager = controller.getEditorManager()
        if (host === null || manager === null || file.editorReady !== true) return undefined
        try {
          manager.mount(tab.id, host)
          controller.notifyEditorMounted(tab.id)
        } catch (error) {
          controller.reportEditorError(tab.id, errorText(error))
          return undefined
        }
        return () => { manager.unmount(tab.id) }
      }, [controller, tab.id, file.editorReady])
      return h('div', { className: 'dck-editor-host', ref: hostRef })
    }

    function FileContent({ tab, file, state, controller, t }) {
      if (file === undefined || file === null || file.status === 'loading') {
        return h(MessagePane, {
          tone: 'info',
          icon: h('span', { className: 'dck-spinner', style: { width: '18px', height: '18px' }, 'aria-hidden': true }),
          title: t('opening'),
          detail: tab.path,
        })
      }
      if (file.status === 'text') {
        const banners = []
        if (file.large === true) {
          banners.push(h('div', { key: 'large', className: 'dck-editor-banner', role: 'status' },
            h('span', { className: 'dck-editor-banner-text' }, t('largeFileMode')),
          ))
        }
        if (file.languageError !== null && file.languageError !== undefined) {
          banners.push(h('div', { key: 'language', className: 'dck-editor-banner dck-warn', role: 'status' },
            h('span', { className: 'dck-editor-banner-text' }, t('languageFallback', { message: file.languageError })),
          ))
        }
        if (file.saveError !== null && file.saveError !== undefined) {
          const canRetrySave = !NON_RETRYABLE_SAVE_ERRORS.has(file.saveErrorCode)
          banners.push(h('div', { key: 'save-error', className: 'dck-editor-banner dck-error', role: 'alert' },
            h('span', { className: 'dck-editor-banner-text' }, t('saveFailed', { message: file.saveError })),
            canRetrySave
              ? h('button', {
                type: 'button',
                className: 'dck-link',
                onClick: () => { void controller.saveTab(tab.id) },
              }, t('retry'))
              : null,
          ))
        }
        if (file.editorReady === true) {
          return h(React.Fragment, null,
            ...banners,
            h(CodeEditorPane, { key: 'editor', tab, file, controller }),
          )
        }
        if (file.editorError !== null && file.editorError !== undefined) {
          return h(React.Fragment, null,
            h('div', { key: 'editor-error', className: 'dck-editor-banner dck-error', role: 'alert' },
              h('span', { className: 'dck-editor-banner-text' }, t('editorUnavailable', { message: file.editorError })),
              h('button', {
                type: 'button',
                className: 'dck-link',
                onClick: () => { void controller.retryEditor(tab.id) },
              }, t('retryEditor')),
            ),
            h('div', { key: 'fallback', className: 'dck-code-scroll dck-scroll' },
              h('pre', { className: 'dck-code' }, h('code', null, file.text ?? '')),
            ),
          )
        }
        return h(MessagePane, {
          tone: 'info',
          icon: h('span', { className: 'dck-spinner', style: { width: '18px', height: '18px' }, 'aria-hidden': true }),
          title: t('preparingEditor'),
          detail: tab.path,
        })
      }
      if (file.status === 'too-large') {
        const limit = file.limit ?? state.maxFileBytes
        return h(MessagePane, {
          tone: 'warn',
          icon: Icons.alert(22),
          title: t('tooLargeTitle'),
          detail: t('tooLargeDetail', { size: formatBytes(file.size), limit: formatBytes(limit) }),
        })
      }
      if (file.status === 'binary') {
        const detail = file.reason === 'unsupported-encoding'
          ? t('binaryEncoding', { size: formatBytes(file.size) })
          : t('binaryDetail', { size: formatBytes(file.size) })
        return h(MessagePane, {
          tone: 'info',
          icon: Icons.info(22),
          title: t('binaryTitle'),
          detail,
        })
      }
      return h(MessagePane, {
        tone: 'error',
        icon: Icons.alert(22),
        title: t('fileLoadFailed'),
        detail: file.error,
        action: h('button', {
          type: 'button',
          className: 'dck-btn',
          onClick: () => { void controller.openFile({ kind: 'file', workspaceId: tab.workspaceId, path: tab.path, name: tab.name }) },
        }, t('retry')),
      })
    }

    function UnsavedCloseDialog({ pending, tabs, files, controller, returnFocusRef, t }) {
      const dirtyTabs = pending.ids
        .map(id => tabs.find(tab => tab.id === id))
        .filter(tab => tab !== undefined && files[tab.id]?.dirty === true)
      const savingTabs = pending.ids
        .map(id => tabs.find(tab => tab.id === id))
        .filter(tab => tab !== undefined && files[tab.id]?.saving === true)
      const message = savingTabs.length === 1
        ? t('closeSavingSingle', { name: savingTabs[0].name })
        : savingTabs.length > 1
          ? t('closeSavingMany', { count: savingTabs.length })
          : dirtyTabs.length === 1
            ? t('closeUnsavedSingle', { name: dirtyTabs[0].name })
            : dirtyTabs.length > 1
              ? t('closeUnsavedMany', { count: dirtyTabs.length })
              : t('closingPending')
      const confirmDisabled = savingTabs.length > 0 || dirtyTabs.length === 0
      const dialogRef = React.useRef(null)
      const cancelRef = React.useRef(null)
      const previousFocusRef = React.useRef(null)
      React.useEffect(() => {
        const captured = returnFocusRef?.current
        const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null
        previousFocusRef.current = captured !== null && captured !== undefined && captured.isConnected !== false
          ? captured
          : active
        const cancel = cancelRef.current
        if (cancel !== null && cancel !== undefined && typeof cancel.focus === 'function') cancel.focus()
        return () => {
          const doc = typeof document !== 'undefined' ? document : null
          const previous = previousFocusRef.current
          const canRestorePrevious = previous !== null && previous !== undefined
            && previous !== doc?.body && previous.isConnected !== false
            && typeof previous.focus === 'function'
          const fallback = canRestorePrevious
            ? null
            : (typeof doc?.querySelector === 'function'
              ? doc.querySelector('.dck-root [role="tab"][aria-selected="true"]')
              : null)
          const target = canRestorePrevious ? previous : fallback
          if (target !== null && target !== undefined && typeof target.focus === 'function') target.focus()
        }
      }, [])
      React.useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const onKeyDown = event => {
          if (event.key === 'Escape') {
            event.preventDefault()
            controller.cancelCloseTabs()
            return
          }
          if (event.key !== 'Tab') return
          const dialog = dialogRef.current
          if (dialog === null || dialog === undefined || typeof dialog.querySelectorAll !== 'function') return
          const focusable = [...dialog.querySelectorAll(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          )]
          if (focusable.length === 0) {
            event.preventDefault()
            return
          }
          const doc = typeof document !== 'undefined' ? document : null
          let index = focusable.indexOf(doc?.activeElement ?? null)
          if (index < 0) index = event.shiftKey ? 0 : focusable.length - 1
          const nextIndex = event.shiftKey
            ? (index <= 0 ? focusable.length - 1 : index - 1)
            : (index >= focusable.length - 1 ? 0 : index + 1)
          event.preventDefault()
          const next = focusable[nextIndex]
          if (next !== null && next !== undefined && typeof next.focus === 'function') next.focus()
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [controller, confirmDisabled])
      return h('div', {
        className: 'dck-mask',
        role: 'presentation',
        onMouseDown: event => {
          if (event.target === event.currentTarget) controller.cancelCloseTabs()
        },
      },
      h('div', {
        ref: dialogRef,
        className: 'dck-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'dck-unsaved-title',
        'aria-describedby': 'dck-unsaved-text',
      },
      h('h3', { id: 'dck-unsaved-title', className: 'dck-modal-title' }, t('closeUnsavedTitle')),
      h('p', { id: 'dck-unsaved-text', className: 'dck-modal-text' }, message),
      h('div', { className: 'dck-modal-actions' },
        h('button', {
          ref: cancelRef,
          type: 'button',
          className: 'dck-btn',
          onClick: () => controller.cancelCloseTabs(),
        }, t('cancel')),
        h('button', {
          type: 'button',
          className: 'dck-btn dck-btn-danger',
          disabled: confirmDisabled,
          onClick: () => controller.confirmCloseTabs(),
        }, t('closeWithoutSaving')),
      ),
      ),
      )
    }

    function renderQuickHighlight(text, positions) {
      const value = String(text ?? '')
      if (!Array.isArray(positions) || positions.length === 0 || value.toLowerCase().length !== value.length) return value
      const unique = [...new Set(positions)]
        .filter(position => Number.isInteger(position) && position >= 0 && position < value.length)
        .sort((left, right) => left - right)
      if (unique.length === 0) return value
      const parts = []
      let cursor = 0
      for (const position of unique) {
        if (position < cursor) continue
        if (position > cursor) parts.push(h('span', { key: `t-${position}` }, value.slice(cursor, position)))
        parts.push(h('mark', { key: `m-${position}`, className: 'dck-quick-match' }, value[position]))
        cursor = position + 1
      }
      if (cursor < value.length) parts.push(h('span', { key: `t-${cursor}` }, value.slice(cursor)))
      return parts.length === 0 ? value : parts
    }

    function yieldQuickOpenSearch() {
      try {
        if (typeof window !== 'undefined' && typeof window.scheduler?.yield === 'function') return window.scheduler.yield()
      } catch {
        // 不支持 scheduler.yield 时退回 macrotask。
      }
      return new Promise(resolve => setTimeout(resolve, 0))
    }

    function QuickOpenPalette({ controller, state, t, onClose, inputRef, returnFocusRef, loadRuntime }) {
      const [runtime, setRuntime] = React.useState(null)
      const [runtimeError, setRuntimeError] = React.useState(null)
      const [query, setQuery] = React.useState('')
      const [debouncedQuery, setDebouncedQuery] = React.useState('')
      const [results, setResults] = React.useState([])
      const [total, setTotal] = React.useState(0)
      const [parsedQuery, setParsedQuery] = React.useState({ raw: '', query: '', line: null, lineOnly: false })
      const [selectedIndex, setSelectedIndex] = React.useState(0)
      const [searching, setSearching] = React.useState(false)
      const listRef = React.useRef(null)
      const previousFocusRef = React.useRef(null)
      const selectedKeyRef = React.useRef(null)
      const searchQueryRef = React.useRef('')
      const selectedResultNow = results[selectedIndex]
      selectedKeyRef.current = selectedResultNow === undefined
        ? null
        : JSON.stringify([selectedResultNow.entry.workspaceId, selectedResultNow.entry.relativePath])

      React.useEffect(() => {
        const captured = returnFocusRef?.current
        if (returnFocusRef !== null && returnFocusRef !== undefined && typeof returnFocusRef === 'object') returnFocusRef.current = null
        previousFocusRef.current = captured !== null && captured !== undefined
          ? captured
          : (typeof document !== 'undefined' ? (document.activeElement ?? null) : null)
        const input = inputRef?.current
        if (input !== null && input !== undefined && typeof input.focus === 'function') input.focus()
        if (input !== null && input !== undefined && typeof input.select === 'function') input.select()
        let cancelled = false
        void controller.loadPathIndex()
        Promise.resolve()
          .then(() => loadRuntime())
          .then(module => { if (!cancelled) setRuntime(module) })
          .catch(error => { if (!cancelled) setRuntimeError(errorText(error)) })
        return () => {
          cancelled = true
          const doc = typeof document !== 'undefined' ? document : null
          const previous = previousFocusRef.current
          const canRestore = previous !== null && previous !== undefined
            && previous !== doc?.body && previous.isConnected !== false
            && typeof previous.focus === 'function'
          const fallback = canRestore
            ? null
            : (typeof doc?.querySelector === 'function'
              ? doc.querySelector('.dck-root [role="tab"][aria-selected="true"]')
              : null)
          const target = canRestore ? previous : fallback
          if (target !== null && target !== undefined && typeof target.focus === 'function') target.focus()
        }
      }, [])

      React.useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const onWindowKeyDown = event => {
          if (event.key !== 'Escape' || event.defaultPrevented === true) return
          if (event.isComposing === true || event.keyCode === 229) return
          event.preventDefault()
          onClose()
        }
        window.addEventListener('keydown', onWindowKeyDown, true)
        return () => window.removeEventListener('keydown', onWindowKeyDown, true)
      }, [])

      React.useEffect(() => {
        const timer = setTimeout(() => setDebouncedQuery(query), QUICK_DEBOUNCE_MS)
        return () => clearTimeout(timer)
      }, [query])

      React.useEffect(() => {
        let cancelled = false
        if (runtime === null) {
          if (runtimeError !== null) {
            setResults([])
            setTotal(0)
            setSelectedIndex(0)
            setSearching(false)
          }
          return () => { cancelled = true }
        }
        const workspaceIds = new Set(state.workspaces.map(item => item.id))
        const recent = state.recentFiles.filter(item => workspaceIds.has(item.workspaceId))
        const indexedFiles = state.pathIndex.files.filter(entry => workspaceIds.has(entry.workspaceId))
        const parsed = runtime.parseQuickOpenQuery(debouncedQuery)
        const sameQuery = searchQueryRef.current === debouncedQuery
        searchQueryRef.current = debouncedQuery
        const previousSelectedKey = sameQuery ? selectedKeyRef.current : null
        setParsedQuery(parsed)
        if (parsed.lineOnly) {
          setResults([])
          setTotal(0)
          setSelectedIndex(0)
          setSearching(false)
          return () => { cancelled = true }
        }
        const applyFound = found => {
          if (cancelled || found === null) return
          let preservedIndex = -1
          if (previousSelectedKey !== null) {
            preservedIndex = found.results.findIndex(result => JSON.stringify([
              result.entry.workspaceId,
              result.entry.relativePath,
            ]) === previousSelectedKey)
          }
          setResults(found.results)
          setTotal(found.total)
          setSelectedIndex(previous => {
            if (preservedIndex >= 0) return preservedIndex
            if (sameQuery && previous < found.results.length) return previous
            return 0
          })
          setSearching(false)
        }
        const options = {
          recent,
          limit: QUICK_RESULT_LIMIT,
        }
        if (typeof runtime.searchPathsAsync === 'function' && indexedFiles.length > 4096) {
          setSearching(true)
          void runtime.searchPathsAsync(indexedFiles, debouncedQuery, {
            ...options,
            chunkSize: 2048,
            yieldControl: yieldQuickOpenSearch,
            isCancelled: () => cancelled,
          }).then(applyFound).catch(() => {
            if (cancelled) return
            applyFound(runtime.searchPaths(indexedFiles, debouncedQuery, options))
          })
        } else {
          applyFound(runtime.searchPaths(indexedFiles, debouncedQuery, options))
        }
        return () => { cancelled = true }
      }, [runtime, runtimeError, debouncedQuery, state.pathIndex.files, state.recentFiles, state.workspaces])

      React.useEffect(() => {
        const list = listRef.current
        if (list === null || list === undefined || typeof list.querySelector !== 'function') return
        const selected = list.querySelector(`[data-index="${selectedIndex}"]`)
        if (selected !== null && selected !== undefined && typeof selected.scrollIntoView === 'function') {
          selected.scrollIntoView({ block: 'nearest' })
        }
      }, [selectedIndex, results])

      const recentFiles = (() => {
        const workspaceIds = new Set(state.workspaces.map(item => item.id))
        return state.recentFiles.filter(item => workspaceIds.has(item.workspaceId))
      })()
      const workspaceTitles = new Map(state.workspaces.map(item => [item.id, item.title]))
      const activeTab = state.tabs.find(tab => tab.id === state.activeTabId) ?? null
      const index = state.pathIndex

      const commit = indexToOpen => {
        if (runtime === null) return
        if (searching && query === debouncedQuery) return
        let parsed = parsedQuery
        let source = results
        let targetIndex = indexToOpen
        if (query !== debouncedQuery) {
          parsed = runtime.parseQuickOpenQuery(query)
          targetIndex = 0
          if (!parsed.lineOnly) {
            const workspaceIds = new Set(state.workspaces.map(item => item.id))
            const indexedFiles = state.pathIndex.files.filter(entry => workspaceIds.has(entry.workspaceId))
            source = runtime.searchPaths(indexedFiles, query, {
              recent: recentFiles,
              limit: QUICK_RESULT_LIMIT,
            }).results
          }
        }
        if (parsed.lineOnly) {
          if (activeTab === null) return
          controller.jumpToLine(activeTab.id, parsed.line)
          onClose()
          return
        }
        const result = source[targetIndex] ?? source[0]
        if (result === undefined) return
        void controller.openQuickFile(result.entry, parsed.line)
        onClose()
      }

      const onInputKeyDown = event => {
        if (event.isComposing === true || event.keyCode === 229) return
        if (searching) return
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          if (results.length > 0) setSelectedIndex(previous => (previous + 1) % results.length)
          return
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          if (results.length > 0) setSelectedIndex(previous => (previous - 1 + results.length) % results.length)
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          commit(selectedIndex)
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
        }
      }

      let content = null
      if (runtimeError !== null) {
        content = h('div', { className: 'dck-quick-empty dck-quick-error', role: 'alert' }, t('quickRuntimeError', { message: runtimeError }))
      } else if (runtime === null) {
        content = h('div', { className: 'dck-quick-empty', role: 'status' }, t('quickLoadingRuntime'))
      } else if (parsedQuery.lineOnly) {
        content = h('div', { className: 'dck-quick-empty', role: 'status' },
          activeTab === null ? t('quickNoActiveFile') : t('quickLineJump', { line: parsedQuery.line }),
        )
      } else if (results.length === 0) {
        if (searching) {
          content = h('div', { className: 'dck-quick-empty', role: 'status' }, t('quickSearching'))
        } else if (index.files.length === 0 && index.error !== null) {
          content = h('div', { className: 'dck-quick-empty dck-quick-error', role: 'alert' }, t('indexError', { message: index.error }))
        } else if (index.files.length === 0 && (index.building || index.status === 'loading' || index.status === 'idle')) {
          content = h('div', { className: 'dck-quick-empty', role: 'status' }, t('quickIndexLoading'))
        } else {
          content = h('div', { className: 'dck-quick-empty', role: 'status' },
            parsedQuery.query.length > 0 ? t('quickNoResults') : t('quickNoRecent'),
          )
        }
      } else {
        content = results.map((result, indexPosition) => {
          const entry = result.entry
          const workspaceTitle = workspaceTitles.get(entry.workspaceId) ?? entry.workspaceId
          return h('button', {
            key: `${entry.workspaceId}:${entry.relativePath}`,
            type: 'button',
            role: 'option',
            id: `dck-quick-opt-${indexPosition}`,
            tabIndex: -1,
            'aria-selected': indexPosition === selectedIndex,
            className: `dck-quick-result${indexPosition === selectedIndex ? ' dck-quick-selected' : ''}`,
            'data-index': indexPosition,
            title: `${workspaceTitle} / ${entry.relativePath}`,
            onMouseDown: event => { if (typeof event?.preventDefault === 'function') event.preventDefault() },
            onMouseEnter: () => setSelectedIndex(indexPosition),
            onClick: () => commit(indexPosition),
          },
          h('span', { className: 'dck-quick-result-icon' }, h(FileIcon, { name: entry.fileName })),
          h('span', { className: 'dck-quick-result-main' },
            h('span', { className: 'dck-quick-result-name' },
              h('span', { className: 'dck-quick-result-filename' },
                renderQuickHighlight(entry.fileName, result.fileNamePositions),
              ),
              result.recent === true
                ? h('span', { className: 'dck-quick-result-badge' }, t('recentlyOpened'))
                : null,
            ),
            h('span', { className: 'dck-quick-result-path' },
              `${workspaceTitle} / `,
              renderQuickHighlight(entry.relativePath, result.pathPositions),
            ),
          ),
          )
        })
      }

      const statusParts = []
      if (index.building) statusParts.push(t('indexBuilding'))
      else if (index.error !== null) statusParts.push(t('indexError', { message: index.error }))
      else if (index.status === 'ready') statusParts.push(t('indexReady', { count: index.total }))
      if (index.truncatedWorkspaces.length > 0) statusParts.push(t('indexTruncated', { count: index.truncatedWorkspaces.length }))
      if (index.workspaceErrors.length > 0) statusParts.push(t('indexWorkspaceErrors', { count: index.workspaceErrors.length }))
      if (index.cacheError !== null) statusParts.push(t('indexCacheError', { message: index.cacheError }))
      if (searching) statusParts.push(t('quickSearching'))
      if (runtime !== null && results.length > 0) {
        statusParts.push(parsedQuery.query.length === 0
          ? t('quickRecentSummary', { shown: results.length })
          : t('quickResultSummary', { shown: results.length, total }))
      }
      const statusText = statusParts.join(' · ')

      return h('div', {
        className: 'dck-quick-mask',
        role: 'presentation',
        onMouseDown: event => {
          if (event.target === event.currentTarget) onClose()
        },
      },
      h('div', {
        className: 'dck-quick-panel',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': t('quickOpenLabel'),
        onMouseDown: event => { if (typeof event?.stopPropagation === 'function') event.stopPropagation() },
        onKeyDown: event => {
          if (event.isComposing === true || event.keyCode === 229) return
          if (event.key === 'Escape' && event.defaultPrevented !== true) {
            event.preventDefault()
            onClose()
            return
          }
          if (event.key !== 'Tab' || typeof event.currentTarget?.querySelectorAll !== 'function') return
          const focusable = [...event.currentTarget.querySelectorAll(
            'input:not([disabled]), button:not([disabled]):not([tabindex="-1"])',
          )].filter(element => element.tabIndex !== -1)
          if (focusable.length === 0) {
            event.preventDefault()
            return
          }
          const doc = typeof document !== 'undefined' ? document : null
          let index = focusable.indexOf(doc?.activeElement ?? null)
          if (index < 0) index = event.shiftKey === true ? 0 : focusable.length - 1
          const nextIndex = event.shiftKey === true
            ? (index <= 0 ? focusable.length - 1 : index - 1)
            : (index >= focusable.length - 1 ? 0 : index + 1)
          event.preventDefault()
          const next = focusable[nextIndex]
          if (next !== null && next !== undefined && typeof next.focus === 'function') next.focus()
        },
      },
        h('div', { className: 'dck-quick-search' },
          h('span', { className: 'dck-quick-icon' }, Icons.search(15)),
          h('input', {
            ref: inputRef,
            type: 'text',
            className: 'dck-quick-input',
            value: query,
            placeholder: t('quickInputPlaceholder'),
            'aria-label': t('quickInputPlaceholder'),
            role: 'combobox',
            'aria-expanded': true,
            'aria-controls': 'dck-quick-listbox',
            'aria-autocomplete': 'list',
            'aria-activedescendant': results.length > 0 ? `dck-quick-opt-${selectedIndex}` : undefined,
            autoComplete: 'off',
            spellCheck: false,
            onChange: event => setQuery(event.target.value),
            onKeyDown: onInputKeyDown,
          }),
          h('button', {
            type: 'button',
            className: 'dck-quick-refresh',
            title: t('refreshIndex'),
            'aria-label': t('refreshIndex'),
            disabled: index.building,
            onClick: () => { void controller.refreshPathIndex() },
          }, index.building
            ? h('span', { className: 'dck-spinner', 'aria-hidden': true })
            : Icons.refresh(15)),
        ),
        parsedQuery.line !== null && parsedQuery.lineOnly !== true
          ? h('div', { className: 'dck-quick-linehint', role: 'status' }, t('quickLineJumpNamed', { line: parsedQuery.line }))
          : null,
        h('div', {
          ref: listRef,
          id: 'dck-quick-listbox',
          className: `dck-quick-results${searching ? ' dck-searching' : ''}`,
          role: 'listbox',
          'aria-label': t('quickOpenLabel'),
          'aria-busy': searching,
        }, content),
        h('div', { className: 'dck-quick-footer' },
          h('span', { className: 'dck-quick-status' }, statusText),
          h('span', { className: 'dck-quick-keys' }, t('quickKeysHint')),
        ),
      ))
    }

    function renderSearchSnippet(match) {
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
      let anyExpanded = false
      for (const group of groups) {
        if (search.collapsedWorkspaces[group.workspaceId] === true) continue
        if (group.files.some(file => search.collapsedFiles[file.id] === false)) {
          anyExpanded = true
          break
        }
      }
      const canReplaceAll = search.status === 'done'
        && search.query.length > 0
        && search.totalMatches > 0
        && search.truncated !== true
        && search.replacing !== true
      const canSingleAction = search.query.length > 0 && search.status !== 'searching' && search.replacing !== true
      const canMatchReplace = canSingleAction && search.truncated !== true && search.status === 'done'
      const canFileReplace = canMatchReplace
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

      const toolbar = h('div', { className: 'dck-search-toolbar' },
        h('button', {
          type: 'button',
          className: 'dck-tool',
          title: t('searchRefresh'),
          'aria-label': t('searchRefresh'),
          disabled: search.query.length === 0 || search.replacing,
          onClick: () => { void controller.runSearch() },
        }, h('span', { className: searching ? 'dck-spinning' : undefined }, Icons.refresh(15))),
        h('button', {
          type: 'button',
          className: 'dck-tool',
          title: anyExpanded ? t('searchCollapseAll') : t('searchExpandAll'),
          'aria-label': anyExpanded ? t('searchCollapseAll') : t('searchExpandAll'),
          disabled: !hasResults || search.replacing,
          onClick: () => controller.setAllSearchCollapsed(anyExpanded),
        }, Icons.collapse(15)),
        h('button', {
          type: 'button',
          className: 'dck-tool',
          title: t('searchClear'),
          'aria-label': t('searchClear'),
          disabled: search.replacing || (!hasResults && search.status === 'idle' && search.error === null && search.notice === null),
          onClick: () => controller.clearSearchResults(),
        }, Icons.close(13)),
      )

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
              className: 'dck-search-input',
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
            h('div', { className: 'dck-search-toggles' },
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
            ),
          ),
          h('button', {
            type: 'button',
            className: 'dck-search-ellipsis',
            title: t('searchToggleFilters'),
            'aria-label': t('searchToggleFilters'),
            'aria-expanded': search.showFilters,
            disabled: search.replacing === true,
            onClick: () => controller.setSearchPanelOption('showFilters', !search.showFilters),
          }, '⋯'),
        ),
        search.showReplace === true
          ? h('div', { className: 'dck-search-row dck-search-replace-row' },
            h('div', { className: 'dck-search-field' },
              h('input', {
                ref: replaceInputRef,
                type: 'text',
                className: 'dck-search-replace-input',
                value: search.replacement,
                placeholder: t('searchReplacePlaceholder'),
                'aria-label': t('searchReplaceLabel'),
                'aria-keyshortcuts': 'Control+Shift+H',
                autoComplete: 'off',
                spellCheck: false,
                disabled: search.replacing === true,
                onChange: event => controller.setSearchField('replacement', event.target.value),
              }),
              h('div', { className: 'dck-search-toggles' },
                h('button', {
                  type: 'button',
                  className: 'dck-search-opt',
                  title: t('searchPreserveCase'),
                  'aria-label': t('searchPreserveCase'),
                  'aria-pressed': search.preserveCase === true,
                  disabled: search.replacing === true,
                  onClick: () => controller.toggleSearchOption('preserveCase'),
                }, 'AB'),
              ),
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
              : Icons.replaceAll(15)),
          )
          : null,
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
                  h(FileIcon, { name: file.fileName }),
                  h('span', { className: 'dck-search-file-name' }, file.fileName),
                  h('span', { className: 'dck-search-file-path' }, file.relativePath),
                  h('span', { className: 'dck-search-badge' }, String(file.count)),
                ),
                h('button', {
                  type: 'button',
                  className: 'dck-search-file-action',
                  title: t('searchReplaceFile'),
                  'aria-label': `${t('searchReplaceFileLabel')} ${file.fileName}`,
                  disabled: !canFileReplace,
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
                    h('span', { className: 'dck-search-snippet' }, renderSearchSnippet(match)),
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
        toolbar,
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

    function ReplaceConfirmDialog({ confirm, replacing, controller, returnFocusRef, t }) {
      const dialogRef = React.useRef(null)
      const cancelRef = React.useRef(null)
      const previousFocusRef = React.useRef(null)
      React.useEffect(() => {
        const captured = returnFocusRef?.current
        const active = typeof document !== 'undefined' ? (document.activeElement ?? null) : null
        previousFocusRef.current = captured !== null && captured !== undefined && captured.isConnected !== false ? captured : active
        const cancel = cancelRef.current
        if (cancel !== null && cancel !== undefined && typeof cancel.focus === 'function') cancel.focus()
        return () => {
          const doc = typeof document !== 'undefined' ? document : null
          const previous = previousFocusRef.current
          const canRestore = previous !== null && previous !== undefined
            && previous !== doc?.body && previous.isConnected !== false
            && previous.disabled !== true
            && typeof previous.focus === 'function'
          const fallback = canRestore || typeof doc?.querySelector !== 'function'
            ? null
            : (doc.querySelector('.dck-root .dck-search-input')
              ?? doc.querySelector('.dck-root [role="tab"][aria-selected="true"]'))
          const target = canRestore ? previous : fallback
          if (target !== null && target !== undefined && typeof target.focus === 'function') target.focus()
        }
      }, [])
      React.useEffect(() => {
        if (replacing !== true) return
        const dialog = dialogRef.current
        if (dialog !== null && dialog !== undefined && typeof dialog.focus === 'function') dialog.focus()
      }, [replacing])
      React.useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const onKeyDown = event => {
          if (event.isComposing === true || event.keyCode === 229) return
          if (event.key === 'Escape') {
            event.preventDefault()
            if (replacing !== true) controller.cancelReplaceAll()
            return
          }
          if (event.key !== 'Tab') return
          const dialog = dialogRef.current
          if (dialog === null || dialog === undefined || typeof dialog.querySelectorAll !== 'function') return
          const focusable = [...dialog.querySelectorAll('button:not([disabled])')]
          if (focusable.length === 0) {
            event.preventDefault()
            if (typeof dialog.focus === 'function') dialog.focus()
            return
          }
          const doc = typeof document !== 'undefined' ? document : null
          let index = focusable.indexOf(doc?.activeElement ?? null)
          if (index < 0) index = event.shiftKey === true ? 0 : focusable.length - 1
          const nextIndex = event.shiftKey === true
            ? (index <= 0 ? focusable.length - 1 : index - 1)
            : (index >= focusable.length - 1 ? 0 : index + 1)
          event.preventDefault()
          const next = focusable[nextIndex]
          if (next !== null && next !== undefined && typeof next.focus === 'function') next.focus()
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [controller, replacing])
      return h('div', {
        className: 'dck-mask',
        role: 'presentation',
        onMouseDown: event => {
          if (event.target === event.currentTarget && replacing !== true) controller.cancelReplaceAll()
        },
      },
      h('div', {
        ref: dialogRef,
        className: 'dck-modal',
        role: 'dialog',
        'aria-modal': 'true',
        tabIndex: -1,
        'aria-labelledby': 'dck-replace-title',
        'aria-describedby': 'dck-replace-text',
      },
        h('h3', { id: 'dck-replace-title', className: 'dck-modal-title' }, t('searchReplaceConfirmTitle')),
        h('p', { id: 'dck-replace-text', className: 'dck-modal-text' },
          t('searchReplaceConfirmText', { files: confirm.files, matches: confirm.matches }),
        ),
        h('div', { className: 'dck-modal-actions' },
          h('button', {
            ref: cancelRef,
            type: 'button',
            className: 'dck-btn',
            disabled: replacing === true,
            onClick: () => controller.cancelReplaceAll(),
          }, t('cancel')),
          h('button', {
            type: 'button',
            className: 'dck-btn dck-btn-danger',
            disabled: replacing === true,
            onClick: () => { void controller.confirmReplaceAll() },
          }, replacing === true ? t('searchReplaceInProgress') : t('searchReplaceAll')),
        ),
      ))
    }

    function FallbackContextMenu({ items, anchorPoint, onSelect, onClose }) {
      const menuRef = React.useRef(null)
      const previousFocusRef = React.useRef(null)
      const viewportW = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280
      const viewportH = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 800
      const estimatedHeight = items.reduce((sum, entry) => sum + (entry.type === 'separator' ? 11 : 32), 0) + 12
      const place = (width, height) => {
        const anchorX = Number.isFinite(anchorPoint?.x) ? anchorPoint.x : 8
        const anchorY = Number.isFinite(anchorPoint?.y) ? anchorPoint.y : 8
        const margin = 8
        let left = anchorX
        let top = anchorY
        if (left + width > viewportW - margin) left = Math.max(margin, anchorX - width)
        if (top + height > viewportH - margin) top = Math.max(margin, anchorY - height)
        left = Math.max(margin, Math.min(left, Math.max(margin, viewportW - width - margin)))
        top = Math.max(margin, Math.min(top, Math.max(margin, viewportH - height - margin)))
        return { left, top }
      }
      const [position, setPosition] = React.useState(() => place(224, estimatedHeight))
      React.useEffect(() => {
        const menu = menuRef.current
        const rect = menu?.getBoundingClientRect?.()
        const width = rect && rect.width > 0 ? rect.width : 224
        const height = rect && rect.height > 0 ? rect.height : estimatedHeight
        setPosition(place(width, height))
      }, [anchorPoint?.x, anchorPoint?.y, items.length])
      React.useEffect(() => {
        previousFocusRef.current = typeof document !== 'undefined' ? (document.activeElement ?? null) : null
        const menu = menuRef.current
        const first = menu?.querySelector?.('button:not(:disabled)')
        if (first !== null && first !== undefined && typeof first.focus === 'function') first.focus({ preventScroll: true })
        const onPointerDown = event => {
          if (menu !== null && menu !== undefined && menu.contains?.(event.target)) return
          onClose?.()
        }
        const onKeyDown = event => {
          if (event.isComposing === true || event.keyCode === 229) return
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose?.()
            return
          }
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End' && event.key !== 'Tab') return
          const buttons = [...(menu?.querySelectorAll?.('button:not(:disabled)') ?? [])]
          if (buttons.length === 0) return
          event.preventDefault()
          const active = typeof document !== 'undefined' ? document.activeElement : null
          const index = buttons.indexOf(active)
          let next = 0
          if (event.key === 'Home') next = 0
          else if (event.key === 'End') next = buttons.length - 1
          else if (event.key === 'Tab') next = event.shiftKey ? buttons.length - 1 : 0
          else if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % buttons.length
          else next = index < 0 ? buttons.length - 1 : (index - 1 + buttons.length) % buttons.length
          if (typeof buttons[next].focus === 'function') buttons[next].focus()
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
          const previous = previousFocusRef.current
          if (previous !== null && previous !== undefined && previous.isConnected !== false && typeof previous.focus === 'function') {
            previous.focus({ preventScroll: true })
          }
        }
      }, [])
      return h('div', {
        ref: menuRef,
        className: 'dck-context-surface',
        role: 'menu',
        style: { left: `${position.left}px`, top: `${position.top}px` },
        onContextMenu: event => event.preventDefault(),
        onPointerDown: event => event.stopPropagation(),
      },
      items.map(entry => {
        if (entry.type === 'separator') return h('div', { key: entry.id, className: 'dck-context-sep', role: 'separator' })
        return h('button', {
          key: entry.id,
          type: 'button',
          role: 'menuitem',
          className: `dck-context-item${entry.danger === true ? ' dck-context-danger' : ''}`,
          disabled: entry.disabled === true,
          onClick: event => {
            event.stopPropagation()
            if (entry.disabled === true) return
            onSelect?.(entry.id)
          },
        },
        entry.icon !== null && entry.icon !== undefined ? h('span', { className: 'dck-context-icon' }, entry.icon) : null,
        h('span', { className: 'dck-context-label' }, entry.label),
        entry.shortcut !== undefined && Array.isArray(entry.shortcut.keys)
          ? h('span', { className: 'dck-context-shortcut', 'aria-label': entry.shortcut.aria }, entry.shortcut.keys.join('+'))
          : null,
        )
      }))
    }

    function TreeContextMenu({ menu, t, onSelect, onClose }) {
      const items = buildTreeContextMenuItems(menu, t)
      const point = { x: menu.x, y: menu.y }
      const fallback = h(FallbackContextMenu, { items, anchorPoint: point, onSelect, onClose })
      if (PRIMITIVES !== null && typeof PRIMITIVES.Menu === 'function') {
        return h(SafeBoundary, { fallback },
          h(PRIMITIVES.Menu, {
            open: true,
            anchor: null,
            items,
            onSelect,
            onClose,
            portal: true,
            contextual: true,
            autoFocus: true,
            anchorPoint: point,
          }))
      }
      return fallback
    }

    function FallbackDialog({ title, description, children, footer, onClose }) {
      const dialogRef = React.useRef(null)
      const previousFocusRef = React.useRef(null)
      React.useEffect(() => {
        previousFocusRef.current = typeof document !== 'undefined' ? (document.activeElement ?? null) : null
        const dialog = dialogRef.current
        const auto = dialog?.querySelector?.('[data-modal-autofocus]')
        const first = auto ?? dialog?.querySelector?.('button:not(:disabled), input:not(:disabled)')
        if (first !== null && first !== undefined && typeof first.focus === 'function') first.focus({ preventScroll: true })
        const onKeyDown = event => {
          if (event.isComposing === true || event.keyCode === 229) return
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose?.()
            return
          }
          if (event.key !== 'Tab') return
          const focusables = [...(dialog?.querySelectorAll?.('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])') ?? [])]
            .filter(element => typeof element.getClientRects !== 'function' || element.getClientRects().length > 0)
          if (focusables.length === 0) {
            event.preventDefault()
            if (typeof dialog?.focus === 'function') dialog.focus({ preventScroll: true })
            return
          }
          const active = document.activeElement ?? null
          const index = focusables.indexOf(active)
          if (event.shiftKey === true) {
            if (index <= 0) {
              event.preventDefault()
              focusables[focusables.length - 1].focus({ preventScroll: true })
            }
          } else if (index < 0 || index === focusables.length - 1) {
            event.preventDefault()
            focusables[0].focus({ preventScroll: true })
          }
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('keydown', onKeyDown, true)
          const previous = previousFocusRef.current
          if (previous !== null && previous !== undefined && previous.isConnected !== false && typeof previous.focus === 'function') {
            previous.focus({ preventScroll: true })
          }
        }
      }, [])
      return h('div', {
        className: 'dck-mask',
        role: 'presentation',
        onMouseDown: event => {
          if (event.target === event.currentTarget) onClose?.()
        },
      },
      h('div', {
        ref: dialogRef,
        className: 'dck-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
        tabIndex: -1,
        onMouseDown: event => event.stopPropagation(),
      },
        h('h3', { className: 'dck-modal-title' }, title),
        description !== null && description !== undefined && description !== ''
          ? h('p', { className: 'dck-modal-text' }, description)
          : null,
        children,
        footer,
      ))
    }

    function DialogFrame({ title, description, children, footer, closeLabel, onClose, tone }) {
      const fallback = h(FallbackDialog, { title, description, footer, onClose }, children)
      if (PRIMITIVES !== null && typeof PRIMITIVES.Modal === 'function') {
        return h(SafeBoundary, { fallback },
          h(PRIMITIVES.Modal, {
            open: true,
            onClose,
            title,
            closeLabel,
            description,
            tone,
            footer: h('div', { className: 'dck-dialog-scope' }, footer),
          }, h('div', { className: 'dck-dialog-scope' }, children)))
      }
      return fallback
    }

    function DeleteConfirmDialog({ pending, controller, t }) {
      const permanent = pending.trashSupported !== true
      const nonEmpty = pending.kind === 'folder' && pending.nonEmpty === true
      const affected = Array.isArray(pending.affectedTabIds) ? pending.affectedTabIds.length : 0
      const dirty = Number(pending.dirtyCount) || 0
      const children = h('div', { className: 'dck-dialog-content' },
        h('p', { className: 'dck-modal-text' }, t('deleteConfirmMessage', { name: pending.name })),
        nonEmpty
          ? h('p', { className: 'dck-modal-text dck-danger-text', role: 'note' }, t('deleteNonEmptyFolder', { name: pending.name, count: pending.entryCount }))
          : null,
        h('p', { className: `dck-dialog-hint${permanent ? ' dck-danger-text' : ''}` }, t(permanent ? 'deletePermanentHint' : 'deleteToTrashHint')),
        affected > 0 ? h('p', { className: 'dck-dialog-hint' }, t('deleteOpenTabsWarning', { count: affected })) : null,
        dirty > 0 ? h('p', { className: 'dck-dialog-hint dck-danger-text' }, t('deleteUnsavedTabsWarning', { dirty })) : null,
        pending.error !== null && pending.error !== undefined
          ? h('div', { className: 'dck-search-error', role: 'alert' }, pending.error)
          : null,
      )
      const footer = h('div', { className: 'dck-modal-actions' },
        h('button', {
          type: 'button',
          className: 'dck-btn',
          disabled: pending.busy === true,
          'data-modal-autofocus': '',
          onClick: () => controller.cancelDelete(),
        }, t('cancel')),
        h('button', {
          type: 'button',
          className: 'dck-btn dck-btn-danger',
          disabled: pending.busy === true,
          onClick: () => { void controller.confirmDelete() },
        }, pending.busy === true ? t('deleteInProgress') : t(permanent ? 'deletePermanentAction' : 'deleteTrashAction')),
      )
      return h(DialogFrame, {
        title: t('deleteConfirmTitle'),
        description: undefined,
        closeLabel: t('cancel'),
        tone: nonEmpty || permanent ? 'warning' : undefined,
        onClose: () => controller.cancelDelete(),
        footer,
      }, children)
    }

    function EditorSettingsDialog({ settings, controller, t }) {
      const body = h('div', { className: 'dck-dialog-content dck-settings-body' },
        h('label', { className: 'dck-settings-label' },
          h('span', null, t('editorSettingsExternalLabel')),
          h('input', {
            type: 'text',
            className: 'dck-input dck-settings-input',
            value: settings.draft,
            placeholder: t('editorSettingsExternalPlaceholder'),
            'aria-label': t('editorSettingsExternalLabel'),
            autoComplete: 'off',
            spellCheck: false,
            disabled: settings.saving === true,
            'data-modal-autofocus': '',
            onChange: event => controller.setEditorDraft(event.target.value),
            onKeyDown: event => {
              if (event.isComposing === true || event.keyCode === 229 || event.key !== 'Enter') return
              event.preventDefault()
              void controller.saveEditorSettings()
            },
          }),
        ),
        h('p', { className: 'dck-settings-hint' }, t('editorSettingsExternalHint')),
        settings.configPath !== '' ? h('p', { className: 'dck-settings-hint' }, t('editorSettingsConfigPath', { path: settings.configPath })) : null,
        settings.configError !== null && settings.configError !== undefined
          ? h('p', { className: 'dck-settings-hint dck-danger-text', role: 'note' }, settings.configError)
          : null,
        h('div', { className: 'dck-settings-section' }, t('editorSettingsDetected')),
        settings.loading === true
          ? h('div', { className: 'dck-settings-loading' }, h('span', { className: 'dck-spinner', 'aria-hidden': true }), t('editorSettingsLoading'))
          : settings.detected.length > 0
            ? h('ul', { className: 'dck-settings-list' },
              settings.detected.map(editor => h('li', { key: editor.id ?? editor.executable },
                h('span', { className: 'dck-settings-editor-name' }, editor.label ?? editor.id ?? ''),
                h('code', { className: 'dck-settings-editor-path', title: editor.executable }, editor.executable),
              )),
            )
            : h('p', { className: 'dck-settings-hint' }, t('editorSettingsNoneDetected')),
        settings.error !== null && settings.error !== undefined
          ? h('div', { className: 'dck-search-error', role: 'alert' }, settings.error)
          : null,
      )
      const footer = h('div', { className: 'dck-modal-actions' },
        h('button', {
          type: 'button',
          className: 'dck-btn',
          disabled: settings.saving === true,
          onClick: () => controller.closeEditorSettings(),
        }, t('cancel')),
        h('button', {
          type: 'button',
          className: 'dck-btn dck-btn-primary',
          disabled: settings.saving === true || settings.loading === true,
          onClick: () => { void controller.saveEditorSettings() },
        }, settings.saving === true ? t('editorSettingsSaving') : t('dialogSave')),
      )
      return h(DialogFrame, {
        title: t('editorSettingsTitle'),
        description: t('editorSettingsDescription'),
        closeLabel: t('cancel'),
        onClose: () => controller.closeEditorSettings(),
        footer,
      }, body)
    }

    function CodekitPanel(props) {
      const controller = props.codekit
      const locale = props.codekitLocale
      const state = React.useSyncExternalStore(controller.subscribe, controller.getState)
      const stateRef = React.useRef(state)
      stateRef.current = state
      const [, setLocaleTick] = React.useState(0)
      const rootRef = React.useRef(null)
      const quickInputRef = React.useRef(null)
      const searchInputRef = React.useRef(null)
      const replaceInputRef = React.useRef(null)
      const inlineInputRef = React.useRef(null)
      const quickOpenReturnFocusRef = React.useRef(null)
      const lastFocusedRef = React.useRef(null)
      const menuRef = React.useRef(null)
      const cleanupResizeRef = React.useRef(null)
      const [menu, setMenu] = React.useState(null)
      const [quickOpenOpen, setQuickOpenOpen] = React.useState(false)
      const quickOpenOpenRef = React.useRef(false)
      quickOpenOpenRef.current = quickOpenOpen
      const localeCode = localeCodeOf(locale)

      React.useEffect(() => {
        if (locale === undefined || locale === null || typeof locale.subscribe !== 'function') return undefined
        return locale.subscribe(() => setLocaleTick(value => value + 1))
      }, [locale])

      React.useEffect(() => {
        void controller.boot()
        void controller.prefetchPathIndex()
      }, [controller])

      React.useEffect(() => {
        controller.setEditorLocale(localeCode)
      }, [controller, localeCode])

      React.useEffect(() => {
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
        const onFocusIn = event => {
          const target = event.target
          if (target !== null && target !== undefined && typeof rootRef.current?.contains === 'function'
            && rootRef.current.contains(target)) lastFocusedRef.current = target
        }
        document.addEventListener('focusin', onFocusIn, true)
        return () => document.removeEventListener('focusin', onFocusIn, true)
      }, [])

      React.useEffect(() => {
        if (state.view !== 'search' || !state.sidebarVisible) return
        const target = state.search.focusTarget === 'replace' ? replaceInputRef.current : searchInputRef.current
        if (target === null || target === undefined) return
        if (typeof target.focus === 'function') target.focus()
        if (state.search.focusTarget !== 'replace' && typeof target.select === 'function') target.select()
      }, [state.view, state.sidebarVisible, state.search.focusTick, state.search.focusTarget])

      React.useEffect(() => {
        const edit = state.inlineEdit
        if (edit === null || edit === undefined) return
        const input = inlineInputRef.current
        if (input === null || input === undefined) return
        if (typeof input.focus === 'function') input.focus()
        if (edit.mode === 'rename' && typeof input.select === 'function') input.select()
      }, [state.inlineEdit?.focusTick])

      React.useEffect(() => {
        const request = state.treeFocusRequest
        if (request === null || request === undefined) return
        const root = rootRef.current
        if (root === null || root === undefined || typeof root.querySelectorAll !== 'function') return
        for (const row of root.querySelectorAll('.dck-row')) {
          if (row?.dataset?.dckWorkspace === request.workspaceId && row?.dataset?.dckPath === request.relativePath) {
            if (typeof row.focus === 'function') row.focus({ preventScroll: true })
            break
          }
        }
      }, [state.treeFocusRequest?.tick])

      React.useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const onKeyDown = event => {
          if (!(event.ctrlKey || event.metaKey) || event.altKey) return
          const key = String(event.key).toLowerCase()
          if (event.shiftKey) {
            if (key !== 'f' && key !== 'h') return
            const root = rootRef.current
            if (root === null || root === undefined) return
            if (root.isConnected === false) return
            if (typeof root.getClientRects === 'function' && root.getClientRects().length === 0) return
            const target = event.target
            const tagName = typeof target?.tagName === 'string' ? target.tagName.toLowerCase() : ''
            const targetIsEditable = tagName === 'input' || tagName === 'textarea' || tagName === 'select' || target?.isContentEditable === true
            if (targetIsEditable && typeof root.contains === 'function' && !root.contains(target)) return
            event.preventDefault()
            setMenu(null)
            controller.closeTreeContextMenu()
            if (quickOpenOpenRef.current) return
            if (stateRef.current.pendingClose !== null || stateRef.current.search.confirmReplaceAll !== null
              || stateRef.current.pendingDelete !== null || stateRef.current.editorSettings.open === true) return
            if (key === 'f') {
              const inSearchPane = typeof target?.closest === 'function' && target.closest('.dck-search-pane') !== null
              const selected = inSearchPane ? '' : controller.getEditorSelection()
              controller.openSearchPanel({ replace: false, prefill: selected.length > 0 ? selected : null })
            } else {
              controller.openSearchPanel({ replace: true })
            }
            return
          }
          if (key !== 'p' && key !== 's') return
          const root = rootRef.current
          if (root === null || root === undefined) return
          if (root.isConnected === false) return
          if (typeof root.getClientRects === 'function' && root.getClientRects().length === 0) return
          const target = event.target
          const tagName = typeof target?.tagName === 'string' ? target.tagName.toLowerCase() : ''
          const targetIsEditable = tagName === 'input' || tagName === 'textarea' || tagName === 'select' || target?.isContentEditable === true
          if (targetIsEditable && typeof root.contains === 'function' && !root.contains(target)) return
          controller.closeTreeContextMenu()
          if (stateRef.current.pendingClose !== null || stateRef.current.search.confirmReplaceAll !== null
            || stateRef.current.pendingDelete !== null || stateRef.current.editorSettings.open === true) {
            event.preventDefault()
            return
          }
          if (key === 's') {
            event.preventDefault()
            setMenu(null)
            const activeId = stateRef.current.activeTabId
            if (activeId !== null) void controller.saveTab(activeId)
            return
          }
          event.preventDefault()
          setMenu(null)
          if (quickOpenOpenRef.current) {
            const input = quickInputRef.current
            if (input !== null && input !== undefined && typeof input.focus === 'function') input.focus()
            if (input !== null && input !== undefined && typeof input.select === 'function') input.select()
          } else {
            quickOpenReturnFocusRef.current = typeof document !== 'undefined' ? (document.activeElement ?? null) : null
            setQuickOpenOpen(true)
          }
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
      }, [controller])

      React.useEffect(() => {
        if (menu === null) return undefined
        const closeOnPointer = event => {
          if (menuRef.current !== null && typeof menuRef.current.contains === 'function'
            && menuRef.current.contains(event.target)) return
          setMenu(null)
        }
        const closeOnKey = event => {
          if (event.key === 'Escape') setMenu(null)
        }
        const closeOnBlur = () => setMenu(null)
        window.addEventListener('pointerdown', closeOnPointer)
        window.addEventListener('keydown', closeOnKey)
        window.addEventListener('blur', closeOnBlur)
        return () => {
          window.removeEventListener('pointerdown', closeOnPointer)
          window.removeEventListener('keydown', closeOnKey)
          window.removeEventListener('blur', closeOnBlur)
        }
      }, [menu])

      React.useEffect(() => () => {
        if (typeof cleanupResizeRef.current === 'function') cleanupResizeRef.current()
      }, [])

      const t = controller.t
      const activeTab = state.tabs.find(tab => tab.id === state.activeTabId) ?? null
      const activeFile = activeTab === null ? null : state.files[activeTab.id]

      const openMenu = (event, tabId) => {
        event.preventDefault()
        controller.closeTreeContextMenu()
        const target = event.currentTarget
        const root = typeof target?.closest === 'function' ? target.closest('.dck-root') : null
        const bounds = typeof root?.getBoundingClientRect === 'function' ? root.getBoundingClientRect() : null
        const left = bounds?.left ?? 0
        const top = bounds?.top ?? 0
        const width = bounds?.width ?? (typeof window !== 'undefined' ? window.innerWidth : 1024)
        const height = bounds?.height ?? (typeof window !== 'undefined' ? window.innerHeight : 768)
        setMenu({
          tabId,
          x: Math.max(left + 8, Math.min(event.clientX, left + width - 180)),
          y: Math.max(top + 8, Math.min(event.clientY, top + height - 114)),
        })
      }

      const beginResize = event => {
        if (event.button !== undefined && event.button !== 0) return
        event.preventDefault()
        if (typeof window === 'undefined') return
        if (typeof cleanupResizeRef.current === 'function') cleanupResizeRef.current()
        const startX = event.clientX
        const startWidth = controller.getState().sidebarWidth
        const move = moveEvent => {
          controller.setSidebarWidth(startWidth + (moveEvent.clientX - startX))
        }
        const finish = () => {
          controller.commitSidebarWidth()
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', finish)
          window.removeEventListener('pointercancel', finish)
          cleanupResizeRef.current = null
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', finish)
        window.addEventListener('pointercancel', finish)
        cleanupResizeRef.current = finish
      }

      let sidebarContent = null
      if (state.view === 'explorer') {
        const isBootLoading = state.loading && state.workspaces.length === 0
        const roots = state.workspaces
          .map(workspace => state.nodes[nodeKey(workspace.id, '')])
          .filter(Boolean)
        if (isBootLoading) {
          sidebarContent = h(EmptyState, {
            icon: h('span', { className: 'dck-spinner', style: { width: '16px', height: '16px' }, 'aria-hidden': true }),
            title: t('loadingWorkspaces'),
          })
        } else if (roots.length === 0) {
          sidebarContent = h(EmptyState, {
            icon: Icons.explorer(24),
            title: t('emptyWorkspacesTitle'),
            hint: t('emptyWorkspacesHint'),
            action: h('button', { type: 'button', className: 'dck-btn', onClick: () => { void controller.refresh() } }, t('refresh')),
          })
        } else {
          sidebarContent = h('div', {
            className: 'dck-tree dck-scroll',
            onScroll: () => controller.closeTreeContextMenu(),
          },
            roots.map(root => h(TreeNode, {
              key: root.key,
              node: root,
              state,
              controller,
              t,
              activeTab,
              onTreeContextMenu: (node, event) => {
                setMenu(null)
                controller.openTreeContextMenu(node, { x: event.clientX, y: event.clientY })
              },
              inlineInputRef,
            })),
          )
        }
      } else {
        sidebarContent = h(SearchPane, {
          state,
          controller,
          t,
          searchInputRef,
          replaceInputRef,
        })
      }

      const handleTreeMenuSelect = (menu, id) => {
        if (menu === null || menu === undefined) return
        controller.closeTreeContextMenu()
        const target = {
          workspaceId: menu.workspaceId,
          path: menu.relativePath,
          relativePath: menu.relativePath,
          name: menu.name,
          kind: menu.kind,
        }
        if (id === 'new-file') controller.beginCreateInline('file', target)
        else if (id === 'new-folder') controller.beginCreateInline('folder', target)
        else if (id === 'search-folder') void controller.searchInFolder(target)
        else if (id === 'copy-path') void controller.copyNodePath(target, true)
        else if (id === 'copy-relative') void controller.copyNodePath(target, false)
        else if (id === 'reveal') void controller.revealTreeNode(target)
        else if (id === 'rename') controller.beginRenameInline(target)
        else if (id === 'delete') void controller.requestDeleteEntry(target)
        else if (id === 'open') void controller.openFile({ workspaceId: menu.workspaceId, path: menu.relativePath, name: menu.name, kind: 'file' })
        else if (id === 'open-external') void controller.openExternalEditor(target)
        else if (id === 'refresh-workspace') void controller.refreshWorkspaceTree({ workspaceId: menu.workspaceId })
        else if (id === 'collapse-workspace') controller.collapseWorkspaceTree({ workspaceId: menu.workspaceId })
      }

      const isExplorer = state.view === 'explorer'
      const modalOpen = state.pendingClose !== null
      const replaceConfirmOpen = state.search.confirmReplaceAll !== null
      const backgroundBlocked = modalOpen || quickOpenOpen || replaceConfirmOpen
        || state.pendingDelete !== null || state.editorSettings.open === true
      return h('div', { ref: rootRef, className: 'dck-root' },
        h('style', { key: 'style' }, STYLES),
        h('header', {
          className: 'dck-header',
          inert: backgroundBlocked ? true : undefined,
          'aria-hidden': backgroundBlocked ? true : undefined,
        },
          h('div', { className: 'dck-brand' },
            h('span', { className: 'dck-brand-mark' }, Icons.logo(18)),
            h('span', { className: 'dck-brand-name' }, t('appName')),
          ),
          h('button', {
            type: 'button',
            className: 'dck-quick',
            title: t('quickHint'),
            'aria-label': t('quickPlaceholder'),
            'aria-haspopup': 'dialog',
            'aria-expanded': quickOpenOpen,
            'aria-keyshortcuts': 'Control+P Meta+P',
            onClick: event => {
              quickOpenReturnFocusRef.current = event?.currentTarget
                ?? (typeof document !== 'undefined' ? (document.activeElement ?? null) : null)
              setMenu(null)
              controller.closeTreeContextMenu()
              setQuickOpenOpen(true)
            },
          },
            h('span', { className: 'dck-quick-icon' }, Icons.search(14)),
            h('span', { className: 'dck-quick-placeholder' }, t('quickPlaceholder')),
            h('kbd', { className: 'dck-kbd', title: t('quickHint') }, shortcutLabel()),
          ),
          h('div', { className: 'dck-header-tail' },
            h('button', {
              type: 'button',
              className: 'dck-tool',
              title: t('editorSettingsTitle'),
              'aria-label': t('editorSettingsTitle'),
              onClick: () => {
                setMenu(null)
                controller.closeTreeContextMenu()
                controller.openEditorSettings()
              },
            }, treeMenuIcon('settings', Icons.settings(15))),
          ),
        ),
        h('div', {
          className: 'dck-body',
          inert: backgroundBlocked ? true : undefined,
          'aria-hidden': backgroundBlocked ? true : undefined,
        },
          h('nav', { className: 'dck-activity', 'aria-label': t('activityLabel') },
            h('button', {
              type: 'button',
              className: `dck-act${state.view === 'explorer' && state.sidebarVisible ? ' dck-act-active' : ''}`,
              title: t('explorer'),
              'aria-label': t('explorer'),
              'aria-pressed': state.view === 'explorer' && state.sidebarVisible,
              onClick: () => controller.selectView('explorer'),
            }, Icons.explorer(18)),
            h('button', {
              type: 'button',
              className: `dck-act${state.view === 'search' && state.sidebarVisible ? ' dck-act-active' : ''}`,
              title: t('search'),
              'aria-label': t('search'),
              'aria-pressed': state.view === 'search' && state.sidebarVisible,
              onClick: () => {
                if (state.view === 'search') controller.selectView('search')
                else controller.openSearchPanel({ replace: false })
              },
            }, Icons.search(18)),
          ),
          state.sidebarVisible
            ? h('aside', {
              className: 'dck-sidebar',
              style: { width: `${state.sidebarWidth}px` },
              'aria-label': t(isExplorer ? 'explorer' : 'search'),
            },
            h('div', { className: 'dck-sidebar-head' },
              h('div', { className: 'dck-sidebar-title' }, t(isExplorer ? 'explorer' : 'search')),
              isExplorer
                ? h('div', { className: 'dck-sidebar-actions' },
                  h('button', {
                    type: 'button',
                    className: 'dck-tool',
                    title: t('refreshTree'),
                    'aria-label': t('refreshTree'),
                    disabled: state.loading,
                    onClick: () => { void controller.refresh() },
                  }, h('span', { className: state.loading ? 'dck-spinning' : undefined }, Icons.refresh(15))),
                  h('button', {
                    type: 'button',
                    className: 'dck-tool',
                    title: t('collapseAll'),
                    'aria-label': t('collapseAll'),
                    onClick: () => controller.collapseAll(),
                  }, Icons.collapse(15)),
                  h('button', {
                    type: 'button',
                    className: `dck-tool${state.showIgnored ? ' dck-on' : ''}`,
                    title: t(state.showIgnored ? 'hideIgnored' : 'showIgnored'),
                    'aria-label': t(state.showIgnored ? 'hideIgnored' : 'showIgnored'),
                    'aria-pressed': state.showIgnored,
                    onClick: () => controller.setShowIgnored(!state.showIgnored),
                  }, Icons.eye(state.showIgnored, 15)),
                )
                : null,
            ),
            h('div', { className: 'dck-sidebar-body' },
              state.fileNotice !== null
                ? h('div', {
                  className: `dck-banner dck-file-notice dck-file-notice-${state.fileNoticeTone === 'error' ? 'error' : (state.fileNoticeTone === 'success' ? 'success' : 'info')}`,
                  role: state.fileNoticeTone === 'error' ? 'alert' : 'status',
                },
                  h('span', { className: 'dck-file-notice-text' }, state.fileNotice),
                  h('button', { type: 'button', className: 'dck-link', onClick: () => controller.clearFileNotice() }, t('dismissNotice')),
                )
                : null,
              state.error !== null && isExplorer
                ? h('div', { className: 'dck-banner', role: 'alert' },
                  h('span', { className: 'dck-banner-text' }, state.error),
                  h('button', { type: 'button', className: 'dck-link', onClick: () => { void controller.refresh() } }, t('retry')),
                )
                : null,
              sidebarContent,
            ),
          )
            : null,
          state.sidebarVisible
            ? h('div', {
              className: 'dck-resizer',
              role: 'separator',
              tabIndex: 0,
              'aria-orientation': 'vertical',
              'aria-label': t('resizeSidebar'),
              'aria-valuemin': SIDEBAR_MIN,
              'aria-valuemax': SIDEBAR_MAX,
              'aria-valuenow': state.sidebarWidth,
              onPointerDown: beginResize,
              onDoubleClick: () => {
                controller.setSidebarWidth(SIDEBAR_DEFAULT)
                controller.commitSidebarWidth()
              },
              onKeyDown: event => {
                let next = null
                if (event.key === 'ArrowLeft') next = state.sidebarWidth - 16
                else if (event.key === 'ArrowRight') next = state.sidebarWidth + 16
                else if (event.key === 'Home') next = SIDEBAR_DEFAULT
                if (next === null) return
                event.preventDefault()
                controller.setSidebarWidth(next)
                controller.commitSidebarWidth()
              },
            })
            : null,
          h('section', { className: 'dck-editor', 'aria-label': t('editorLabel') },
            state.tabs.length > 0
              ? h(TabBar, { state, controller, t, openMenu })
              : null,
            activeTab !== null
              ? h(Breadcrumbs, { tab: activeTab, file: activeFile, t, controller })
              : null,
            activeTab !== null
              ? h('div', { className: 'dck-editor-body' },
                h(FileContent, { tab: activeTab, file: activeFile, state, controller, t }),
              )
              : h(Welcome, { t }),
          ),
        ),
        menu !== null
          ? h('div', {
            ref: menuRef,
            className: 'dck-menu',
            role: 'menu',
            style: { left: `${menu.x}px`, top: `${menu.y}px` },
            onPointerDown: event => event.stopPropagation(),
            onContextMenu: event => event.preventDefault(),
          },
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'dck-menu-item',
            autoFocus: true,
            onClick: () => {
              const tabId = menu.tabId
              setMenu(null)
              controller.closeTab(tabId)
            },
          }, t('closeTab')),
          h('div', { className: 'dck-menu-sep', role: 'separator' }),
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'dck-menu-item',
            disabled: state.tabs.length <= 1,
            onClick: () => {
              const tabId = menu.tabId
              setMenu(null)
              controller.closeOtherTabs(tabId)
            },
          }, t('closeOthers')),
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'dck-menu-item',
            onClick: () => {
              setMenu(null)
              controller.closeAllTabs()
            },
          }, t('closeAll')),
          )
          : null,
        state.contextMenu !== null
          ? h(TreeContextMenu, {
            key: 'tree-context-menu',
            menu: state.contextMenu,
            t,
            onSelect: id => handleTreeMenuSelect(state.contextMenu, id),
            onClose: () => controller.closeTreeContextMenu(),
          })
          : null,
        quickOpenOpen
          ? h(QuickOpenPalette, {
            controller,
            state,
            t,
            onClose: () => {
              controller.releasePathIndex()
              setQuickOpenOpen(false)
            },
            inputRef: quickInputRef,
            returnFocusRef: quickOpenReturnFocusRef,
            loadRuntime: loadQuickOpenRuntime,
          })
          : null,
        replaceConfirmOpen
          ? h(ReplaceConfirmDialog, {
            confirm: state.search.confirmReplaceAll,
            replacing: state.search.replacing === true,
            controller,
            returnFocusRef: lastFocusedRef,
            t,
          })
          : null,
        state.pendingDelete !== null
          ? h(DeleteConfirmDialog, {
            pending: state.pendingDelete,
            controller,
            t,
          })
          : null,
        state.editorSettings.open === true
          ? h(EditorSettingsDialog, {
            settings: state.editorSettings,
            controller,
            t,
          })
          : null,
        state.pendingClose !== null
          ? h(UnsavedCloseDialog, {
            pending: state.pendingClose,
            tabs: state.tabs,
            files: state.files,
            controller,
            returnFocusRef: lastFocusedRef,
            t,
          })
          : null,
      )
    }

    function PanelIcon({ size = 20 } = {}) {
      return h('span', {
        style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: size, height: size },
      }, Icons.logo(size))
    }

    // ---------------------------------------------------------------- 插件

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, DICTIONARIES), 'codekit: dictionaries')
        const runtime = { t: ctx.locale.bind(NS), locale: ctx.locale, controller: null }
        const controller = createController({
          request: apiRequest,
          t: (key, params) => runtime.t(key, params),
          initialLocale: localeCodeOf(ctx.locale),
          notify: (text, success) => {
            try {
              const menus = ctx.get?.('contextMenus')
              if (menus !== null && menus !== undefined && typeof menus.notify === 'function') {
                menus.notify(text, success)
                return true
              }
            } catch {
              // 原生通知不可用时使用面板内提示。
            }
            return false
          },
        })
        runtime.controller = controller
        ctx.effect(() => () => {
          controller.dispose()
          runtime.controller = null
        }, 'codekit: runtime')

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 21,
          locale: NS,
          label: () => runtime.t('panel'),
        }, PanelIcon))

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: () => ({ codekit: controller, codekitLocale: runtime.locale }),
        }, CodekitPanel))
      },
    }
  },
})
