# Changelog

本文档记录 `@lumiacgn/dsh-codekit` 自初始公开提交以来的各版本变更（依据 Git 提交与发布标签整理）。

## 0.9.4 (2026-12-31)

- **修复 `Alt+\` 快捷键失效**：移除 `codekit.open` 中不被 DSH 支持的 `web:linux` 默认快捷键声明，避免 DSH `0.4.0-rc.2` 在注册阶段抛出 `Unsupported Web shortcut: codekit.open`，恢复桌面端 `Alt+\`（macOS 为 `Option+\`）打开 / 切到「代码工作台」及右侧引导入口的快捷键提示；Linux Web 端该命令不再预置默认键位。

## 0.9.3 (2026-12-31)

- **背景跟随 DSH 宿主主题**：`src/client/styles.js` 将浅/暗两套表面、边框与交互令牌接入 DSH 原生语义变量（`--dsw-alias-bg-base`、`--dsw-alias-interactive-bg-hover` / `active`、`--dsw-specific-menu` / `--dsw-alias-bg-layer-2`、`--dsw-alias-border-l1` / `l2`），保留原有色值作为 fallback；在 `dsh-theme-ruruka` 等将 `--dsw-alias-bg-base` 设为 `transparent` 的主题下自动透出右侧分屏底色。
- **小控件对比度保护**：`.dck-quick:focus-within`、`.dck-kbd`、`.dck-kbd-mini`、`.dck-seg-active`、`.dck-inline-input`、`.dck-tab-active`、`.dck-term-tab-active` 改用 `--dck-elevated`，确保主题底色透明时激活态与输入框依然清晰。
- **底部集成终端透明背景**：`src/client/terminal/index.js` 为 `xterm.js` 启用 `allowTransparency: true` 并将浅/暗主题 `background` 设为 `rgba(0, 0, 0, 0)`（`cursorAccent` 保持不透明），同步更新 `test/terminal-runtime.test.mjs` 断言。

## 0.9.2 (2026-12-31)

- **宿主安全与进程稳定性加固**：
  - `src/host/fs-utils.js`：`isInsideRoot` 按平台语义匹配 `win32` / `posix`，新增 `windowsSystemBinary` 与仅检索绝对 `PATH` 目录的 `resolveCommandOnPath`。
  - `src/host/git.js`：限定 `GIT_CEILING_DIRECTORIES` 并校验仓库根目录位于工作区内，阻断子目录工作区向上逃逸到父仓库；`reset({ mode: 'hard' })` 强制要求 `confirmHard: true`；全局附加 `-c core.quotepath=false -c core.fsmonitor=false` 与 `--no-textconv`；校验 `cat-file -t === 'blob'`、拒绝 `\0` 参数、限制单条历史记录缓冲 `4 MiB`。
  - `src/host/terminal.js`：修正关闭顺序为先 `killProcessTree` 再 `handle.kill()` 以避免 Windows 孤儿进程；管道 `stdin`/`stdout`/`stderr` 监听 `error` 修复 `EPIPE` 崩溃；增加 `pendingCreations` 并发会话上限计数；回放缓冲超限保留尾部最新字节；流初始化失败回滚 `session.stream`。
  - `src/host/file-ops.js`：Windows 下 `openWithSystem` 拦截高危可执行/脚本扩展名（`unsafe-system-open`）；文件定位改用 `['/select,"..."']` 与 `windowsVerbatimArguments: true`；完善 `validateEntrySegment` 保留名校验与大小写重命名临时名随机后缀。
  - `src/host/search-core.js` / `path-index.js` / `search.js`：用线性时间 NFA `compileGlobMatcher` 替代正则回溯消除 ReDoS；忽略文件读取增加 `lstat` 非符号链接、`256 KiB` 与行数上限；随附 `rg.exe` 置顶并避免 Windows 裸命令名；支持条件逐出 `evict(expectedWorkspaceId)`；参数改用 `--glob=` / `--regexp=`。
  - `src/host/tree.js` / `api.js`：目录枚举上限 `10_000`；`saveFile` 增加同路径串行锁与原子临时文件写入；API 增加 loopback `Host` 校验（`403`）、`413` 优雅关闭与流背压保护，`gitReset` / 切分支后刷新路径索引。
- **单活生命周期、竞态与数据安全修复**：
  - `releasePathIndex` 立即中止在途轮询并清空数组；补齐 `lifecycleEpoch` / `searchEpoch` 过期校验；修复 `clearSearchResults` 误引用 `clearWorkspace`。
  - `captureSnapshotAndDrafts` 在休眠/加载中跳过并改用 `getText` 保留 CRLF；重命名与关闭标签严格区分 `file` / `history` / `revision`（重命名保留 `history:` 独立 ID，关闭 `history` 不删除文件 `dirtyDrafts`）；支持重载 `evicted: true` 标签；`dirtyDrafts` 增加 `100` 条上限；`apiStreamRequest` 在 `finally` 释放 reader。
  - 唤醒后对存活终端重新连接回放；确认 `hard reset` 传递 `confirmHard: true`。
- **UI 细节、快捷键、文本转换与依赖清理**：
  - `DevtoolsModal` 通过 `React.useMemo` 稳定组件类型；重复点击激活态「文件」分段按钮不再折叠侧栏；`FallbackContextMenu` / `FallbackDialog` 将 `Escape` 提升至 `window` 捕获阶段并支持子菜单左翻防溢出。
  - 完善 Quick Open 命令模式索引重置与 `aria-activedescendant`、`replaceSelectionText` 空选区保护、`renameTab` 同步 `accessOrder`、浅/暗 `color-scheme` 与浮层层级。
  - PHP 反序列化先按原文解析避免破坏合法 `\"`；`sortJsonKeysDeep` 安全保留 `__proto__` 等特殊键；时间戳增加非法日期拒绝与非补零兼容；浮窗改用容器尺寸自适应。
  - 移除未使用的 `@deepseek-ai/dsh-client-ui-layout` 注入、锁定 `@xterm/xterm` (`5.5.0`) 与 `@xterm/addon-fit` (`0.10.0`)、清理死代码并统一单工作区文案；补全对应回归测试。

## 0.9.1 (2026-12-30)

- **修复暗色模式底部终端配色**：监听 DSH 浅/暗主题标记（`body[data-ds-dark-theme]`、`html[data-ds-theme-source]` 等）并同步更新 `xterm.js` 主题与 ANSI 配色，修复暗色下白底黑字问题。
- **浅/暗双主题视觉与布局精修**：重构三级表面明度差与低对比度细线边框，取消独立竖向活动栏改为侧栏顶部「文件 | 搜索」分段切换，精简资源管理器顶栏按钮并将低频操作收纳进 `···` 菜单；移除 Quick Open 全屏 `backdrop-filter: blur`，统一细滚动条、圆角列表项、Tab 栏与浮窗视觉质感。

## 0.9.0 (2026-12-30)

- **新增轻量文本转换工具集（按需分片 `client.devtools.js`）**：零重型依赖，支持 JSON 格式化/压缩/转义/去转义/键排序与行列报错、纯 TypeScript UTF-8 字节精确 PHP 序列化/反序列化、Unix 时间戳双向转换（含 `1s` 实时时钟与快捷预设）以及 URL / Base64URL / Unicode 编解码。
- **三层渐进交互**：复用选区悬浮胶囊做 `<= 10KB` 极轻正则嗅探（时间戳秒看点击复制、序列化/编码串一键「解析」）；编辑器右键「文本转换 >」支持原地替换并可 `Ctrl+Z` 撤销；提供独立可拖拽「工具浮窗」，支持「发送到对话」（`insertQuote` 不覆盖草稿、不自动发送）。
- **快捷键与入口排序**：支持 ``Alt+\``（打开/切到代码工作台）、`Alt+P`（快速定位与 `>转换` / `>tools` 命令模式，避让宿主 `Ctrl+P`）、`Alt+T`（文本转换浮窗）；将「代码工作台」入口调整至右侧分屏引导列表顶部。

## 0.8.1 (2026-12-30)

- **文档重写**：精简重写 `README.md` 与商店中英文详情页（`docs/DETAIL.zh.md`、`docs/DETAIL.md`），提升可读性。

## 0.8.0 (2026-12-30)

> Breaking Change：入口迁入对话右侧分屏，不再注册左侧全局导航入口。

- **迁入对话右侧分屏与单工作区收敛**：移除左侧全局导航入口及多工作区平铺逻辑，文件树、Quick Open 索引与全局搜索替换均收敛至当前对话绑定的工作区。
- **全局单活低内存生命周期**：防范宿主 Keep-Alive 多实例，同一时刻仅保持一个活跃编辑器与一份工作区路径索引；同工作区切对话零重建秒切换，跨工作区/无工作区切换保存最多 5 个工作区的 LRU 轻量快照与独立 `dirtyDrafts` 脏草稿并释放重资源，隐藏/收起分屏自动休眠。
- **引用到对话（Add to Chat）**：支持选区悬浮胶囊、`Ctrl+L` 与编辑器/文件树右键三种入口，统一生成正斜杠相对路径引用（含空格路径采用 `@"dir name/file.php":12-38`，行号置于引号外），无损追加到当前对话输入框并交回焦点，绝不自动发送。
- **窄屏自适应**：分屏宽度 `< 680px` 时内部侧边栏自动切换为抽屉覆盖层。

## 0.7.0 (2026-12-30)

- **编辑器内联 Git Blame**：仅对当前光标所在行按需执行 `git blame -L`（防抖 + 短生命周期 LRU 缓存，文件保存时失效），通过 CodeMirror 6 行尾幽灵文字展示；悬停弹出详情卡片（复制完整 Hash、跳转 Diff/历史），提供一键开关；非 Git 仓库与大文件静默关闭。
- **单文件 Git 提交历史**：以 `File History (文件名)` 虚拟标签页打开，支持关键词/分支/作者筛选、后端分页加载、按需 Diff、只读历史版本标签页，以及带二次确认的 `Soft` / `Hard` reset 与 `+ Tag` / `+ Branch`。
- **极简底部集成终端**：仅保留终端功能，彻底懒启动；基于轻量 `xterm.js` + `FitAddon`（低显存渲染、`scrollback` 限制），区分收起保活与关闭彻底杀进程树；支持工作区目录联动与右键「在集成终端中打开」。
- **跨平台修复**：保持 POSIX 下终端退出兜底定时器引用并在进程退出时正确 resolve。

## 0.6.2 (2026-12-30)

- **品牌与图标更新**：侧栏入口更名为「代码工作台 / Code Workbench」，更新为线框 `</>` 图标。

## 0.6.1 (2026-12-30)

- **兼容性放宽**：`engines.dsh` 调整为 `^0.4.0-rc.1`。
- **Linux/POSIX 兼容修复**：宿主端在 `fs.open` 前先拒绝非文件目标；测试夹具中为 POSIX 平台伪造外部编辑器补充可执行权限。

## 0.6.0 (2026-12-30)

- **架构拆分与按需加载**：拆分为 `< 8 KiB` 启动壳（`client.js`）及 `client.panel.js`、`client.editor.js`、`client.quickopen.js`、`client.search.js` 与 16 个语言高亮按需分片。
- **安全加固与界面重构**：完成安全审计整改、UI 重构并移除交接文档 `HANDOVER.md`。
- **工程化与自动发布**：新增 GitHub Actions CI（`test.yml`）与 npm Trusted Publishing 自动发布工作流（`publish.yml`）。

## 0.5.0 (2026-12-30)

- **初始公开版本（`704ce32`，无独立 Git Tag）**：包含基础插件框架、多工作区懒加载文件树、CodeMirror 6 轻量多语言编辑器、顶部 Quick Open 快速定位索引、流式全局搜索替换与文件树右键菜单。
