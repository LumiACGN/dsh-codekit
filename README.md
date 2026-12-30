# CodeKit（`@lumiacgn/dsh-codekit`）

[![test](https://github.com/LumiACGN/dsh-codekit/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/LumiACGN/dsh-codekit/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/@lumiacgn/dsh-codekit.svg)](https://www.npmjs.com/package/@lumiacgn/dsh-codekit)
[![license: MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-red.svg)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%5E0.4.0--rc.1-4c8dff.svg)](https://github.com/deepseek-ai/deepseek-harness)

面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 对话右侧分屏的极轻量单活代码工作台插件：收敛为当前对话绑定工作区、全局单活低内存生命周期、Cursor 风格 `@相对路径:行号` 快速引用到对话、懒加载文件树、按需加载 CodeMirror 6 编辑器、内联 Git Blame、单文件 Git 提交历史、极简底部集成终端、Quick Open 快速定位、流式全局搜索与精确替换。

> 零运行时第三方依赖，不引入 Electron、Monaco 或常驻 `fs.watch`。启动时仅加载不足 8 KiB 的入口壳，主面板、编辑器内核、终端运行时、Quick Open、搜索函数与 16 个语言分片均按需懒加载。

## 核心能力

- **对话右侧分屏 & 单工作区收敛**：彻底移除左侧全局导航入口，注册为对话右侧分屏工具（与「工作区文件」「新建终端」同级）；文件树、Quick Open 路径索引（独立缓存 `path-index.v2.<hash>.json`）和全局搜索严格收敛到当前对话绑定的唯一本地工作区。
- **全局单活低内存生命周期**：通过 `SingleActiveCoordinator` 防范 Keep-Alive 多实例常驻，确保同一时刻仅当前可见前台对话持有运行权：
  - 同工作区切对话：零重建、零请求，仅更新 `activeChatId`。
  - 切换工作区：保存轻量元数据快照（LRU 上限 5 个）与未保存脏草稿，立即中止旧扫描/搜索/Blame，销毁旧 `EditorView`/路径索引/终端。
  - 无工作区对话：释放重资源后直接渲染静态空态（零编辑器、零文件树、零全局 `window`/`document` 监听器）。
  - 收起分屏 / 切到其他工具：立即中止在途后台任务，空闲 5 秒后休眠释放 `EditorView`（保留脏草稿与同工作区终端）。
  - 单工作区内仅维护 1 个 `EditorView`，干净后台标签状态按 LRU 上限 3 自动逐出（脏标签绝不逐出）。
- **快速引用到对话（Add to Chat）**：选中代码后浮现 `引用到对话 (Ctrl+L)` 胶囊按钮（取消选区/滚动/失焦立即销毁），同时支持编辑器聚焦时的 `Ctrl+L` 与编辑器/文件树右键菜单；统一注入 `@path/to/file.php:12-38`（含空格路径行号置于引号外：`@"dir name/file.php":12-38`），无损追加到当前对话输入框并聚焦，绝不自动发送。
- **资源管理器与窄屏自适应**：顶层直接展示当前工作区目录，内部侧栏支持折叠；分屏宽度 `< 680px` 时切换为覆盖抽屉（打开文件后自动收起）；支持忽略重目录切换、自然排序与横向滚动。
- **右键菜单与文件管理**：文件夹 / 文件差异化菜单（含「引用到对话」），优先复用 DSH 原生 `Menu` / `Modal` / `FileTypeIcon` 与图标，异常时平滑降级到与 `@lumiacgn/dsh-source-control` 一致的本地浮层。
  - 内联新建文件（支持 `utils/format.ts` 多级路径）与文件夹，实时校验非法字符、Windows 保留名与冲突。
  - 内联重命名，递归迁移已打开标签路径、标题、面包屑和语言高亮，保留未保存草稿、撤销历史、选区和滚动位置；同步 MRU、路径索引与搜索范围。
  - 删除前弹窗展示非空文件夹条目数、受影响标签数、未保存修改数与保存中守卫；优先走 Electron `shell.trashItem` 移入回收站，无回收站时需显式确认永久删除。
  - 定位与打开优先调用 DSH `desktopFiles` 服务，Windows 兜底统一使用 `explorerTarget` 转义 `file:///` URI。
- **轻量多语言编辑器**：CodeMirror 6 运行时，单 `EditorView` 生命周期（切换标签即销毁旧视图）；支持撤销/重做、折叠、括号匹配、缩进参考线、查找替换（`Ctrl+F` / `Ctrl+H`）、换行符与 UTF-8 BOM 保留、保存冲突检测、动态浅色/深色主题切换；>1 MiB 自动进入纯文本大文件模式，>2 MiB 拒绝加载。
- **Quick Open（`Ctrl+P` / `Cmd+P`）**：仅缓存四字段路径元数据（`workspaceId`、`relativePath`、`fileName`、`lowerFileName`），优先 `rg --files` / `fd` 并自动降级 `.gitignore` 异步遍历；支持词边界模糊打分、MRU 加权、`文件名:行号` 与 `:行号` 行跳转、大索引分片异步检索与 `sinceRevision` 增量快照。
- **流式全局搜索与精确替换**：优先 `rg --json` 流式输出（缺失或含 JS 专属正则构造时自动降级 Node 逐行流式读取），子目录范围直接下推至 `rg` 与遍历器，单趟 `O(N)` 字节到 UTF-16 偏移转换，最多返回 2,000 条结果并拦截截断替换。支持单条、单文件、全部替换、已打开标签内存同步、忽略条目精确排除替换与原子写回。
- **内联 Git Blame（当前光标行）**：仅对当前光标所在行按 280 ms 停留防抖执行单行 `git blame -L <line>,<line> --porcelain`，搭配小容量 LRU 缓存（保存时自动失效），未提交/脏行即时提示，>1 MiB 文件与非 Git 仓库静默关闭；悬停 300 ms 弹出详情卡片（支持一键复制完整 Hash、查看本次变更 Diff、查看文件历史），面包栏提供一键开关。
- **单文件 Git 提交历史（虚拟标签页）**：从文件树右键、标签页右键或 Blame 悬浮卡片打开 `File History (<文件名>)`，不额外增加侧边栏；后端流式分页（每页 25 条），支持关键词/分支/作者筛选、点击按需加载 Diff（本次变更 / 与工作区对比 / 只读打开历史版本）及带二次确认的 `Soft` / `Hard` Reset、`+ Tag`、`+ Branch`；关闭标签即释放状态与在途请求。
- **极简底部集成终端**：仅保留「终端（Terminal）」，不包含问题/输出/调试控制台/端口等多余标签；彻底懒启动（首次打开或右键「在集成终端中打开」时才加载 `client.terminal.js` 与启动 Shell），基于 `xterm.js` + `FitAddon`（DOM 渲染，无 WebGL，`scrollback` 限制为 1,200 行）；宿主优先复用随附 `node-pty`（Windows ConPTY）并支持管道 `spawn` 降级；收起面板保持进程存活，关闭标签或插件卸载时彻底终止整个进程树。

## 安装

### 从 npm 安装（推荐）

在 DSH **插件（Plugins）** 页面搜索或输入包名安装并启用：

```text
@lumiacgn/dsh-codekit
```

或安装到对应 profile：

```bash
npm install @lumiacgn/dsh-codekit
```

### 从源码本地安装

```bash
git clone https://github.com/LumiACGN/dsh-codekit.git
cd dsh-codekit
npm install
npm run build
npm test
```

在 DSH **插件（Plugins）** 页面选择该克隆目录作为本地插件安装并启用。

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl+L` / `Cmd+L` | 在编辑器聚焦时将选中行范围（或当前文件）以 `@path:line` 引用到对话输入框 |
| `Ctrl+P` / `Cmd+P` | 打开 Quick Open 快速定位（支持 `文件名:行号` 与 `:行号`） |
| `Ctrl+S` / `Cmd+S` | 保存当前文件 |
| `Ctrl+Shift+F` / `Cmd+Shift+F` | 聚焦全局搜索（自动带入编辑器选中文本） |
| `Ctrl+Shift+H` / `Cmd+Shift+H` | 展开全局搜索替换框 |
| ``Ctrl+` `` / ``Cmd+` `` | 展开 / 收起极简底部集成终端（收起时保持进程存活） |
| `Ctrl+F` / `Ctrl+H` | 打开编辑器内查找 / 替换面板 |
| `F2` / `Delete` | 在聚焦的树节点上触发重命名 / 删除（工作区根禁用） |
| `Shift+F10` / Menu 键 | 打开聚焦树节点的右键菜单 |

## 配置

在 profile 的 `cordis.patch.yml` 中配置 `codekit`：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `externalEditorPath` | `''` | 宿主侧受信任的外部编辑器真实可执行文件路径（Windows 须为 `.exe`）。留空时自动探测 VS Code / Cursor / Insiders。 |
| `ignoredDirectories` | 内置 13 项 | 默认折叠并在路径索引与默认搜索中跳过的目录名列表（`node_modules`、`.git`、`vendor`、`dist`、`build`、`__pycache__`、`.idea`、`.vscode`、`.next`、`.nuxt`、`.turbo`、`.cache`、`coverage`）。 |

```yaml
- insert:
    - id: codekit
      name: "@lumiacgn/dsh-codekit"
      config:
        externalEditorPath: ""
        ignoredDirectories:
          - node_modules
          - .git
          - vendor
          - dist
          - build
          - __pycache__
          - .idea
          - .vscode
          - .next
          - .nuxt
          - .turbo
          - .cache
          - coverage
```

## 支持的语言分片

| 语言 | 扩展名 | 分片 |
| --- | --- | --- |
| PHP | `.php` `.phtml` `.php5` | `client.lang.php.js` |
| XML / SVG | `.xml` `.xsd` `.xsl` `.xslt` `.svg` `.plist` | `client.lang.xml.js` |
| Python | `.py` `.pyw` `.pyi` | `client.lang.python.js` |
| JS / JSX / TS / TSX | `.js` `.mjs` `.cjs` `.jsx` `.ts` `.mts` `.cts` `.tsx` | `client.lang.javascript.js` |
| Vue | `.vue` | `client.lang.vue.js` |
| HTML | `.html` `.htm` | `client.lang.html.js` |
| CSS / SCSS / Sass / Less | `.css` / `.scss` `.sass` / `.less` | 各自独立分片 |
| JSON / JSONC | `.json` / `.jsonc` | `client.lang.json.js` / `client.lang.jsonc.js` |
| SQL | `.sql` | `client.lang.sql.js` |
| YAML | `.yaml` `.yml` | `client.lang.yaml.js` |
| Markdown | `.md` `.markdown` `.mdx` | `client.lang.markdown.js` |
| Dotenv / INI | `.env` `.env.*` `.ini` `.properties` | `client.lang.properties.js` |
| Shell | `.sh` `.bash` `.zsh` | `client.lang.shell.js` |
| 其他 | 任意未列出后缀或无后缀 | 纯文本降级 |

## 轻量化与安全边界

- **分层按需加载**：启动壳 `client.js`（< 8 KiB）→ 主面板 `client.panel.js` → 编辑器运行时 `client.editor.js`（已剔除未使用的 `@codemirror/lint`）→ 终端运行时 `client.terminal.js`（DOM 渲染、无 WebGL）→ `client.quickopen.js` / `client.search.js` → 各语言解析分片。
- **会话权威隔离**：宿主按 `sessionId` 权威解析当前对话工作区，拒绝远端 `exec-host` 与未绑定会话通过 HTTP body 伪造 `workspaceId`/`cwd`。
- **CSRF 与请求校验**：本地接口 `/dsh-codekit/api/*` 强制校验 `POST`、`Content-Type: application/json`、`Sec-Fetch-Site` 与自定义校验头 `X-DSH-Codekit: 1`，超大请求体立即断开连接并返回 `413`。
- **路径与符号链接隔离**：文件树、读写、创建、重命名、删除、范围搜索与替换统一经 `src/host/fs-utils.js` 校验工作区真实根目录边界并拒绝符号链接链路逃逸。
- **外部编辑器白名单**：HTTP 接口不再接受任意可执行文件路径或路径探测请求，仅允许预设枚举（`auto` / `vscode` / `cursor` / `vscode-insiders` / `configured` / `system`）；自定义路径只能写入宿主侧 `cordis.patch.yml`。
- **并发与数据安全**：`readFile` 全量检测 NUL 并复核读取前后 `size` / `mtimeMs`；`replaceSearch` 拒写二进制/含 NUL 文件并在原子覆盖前再次校验 `mtimeMs` / `size`；删除与重命名均拦截正在保存的标签；`glob` 规则折叠连续通配符并限制复杂度以防范 ReDoS。
- **无 `fs.watch`**：不挂载常驻文件系统监听器。

## 架构概览

```text
index.js                    宿主端入口
client.js                   浏览器端极轻启动壳（< 8 KiB，右侧分屏与单活协调）
client.*.js                 esbuild 生成的按需分片产物
src/host/
  fs-utils.js               共享错误类、二进制集合、边界校验、符号链接拦截、安全读写
  api.js                    POST + CSRF 防护 HTTP/NDJSON 路由层
  workspaces.js             DSH 会话工作区权威解析（rejects remote exec-host）
  tree.js                   懒加载目录、安全读写与 BOM 保留
  file-ops.js               创建、重命名、回收站/永久删除、reveal 与白名单外部编辑器
  path-index.js             单工作区四字段轻量路径索引与隔离缓存（path-index.v2.<hash>.json）
  search-core.js            前后端共用纯函数（匹配、片段裁剪、精确替换、ReDoS 折叠）
  search.js                 rg --json 流式搜索与 Node 降级、原子替换引擎
  git.js                    单行内联 Blame、流式分页文件历史、Diff、只读版本与受控写操作
  terminal.js               懒启动终端 PTY / 管道服务、白名单 Shell 与进程树清理
src/client/
  panel.js                  client.panel.js 构建入口
  controller.js             状态机、单活生命周期与全部业务逻辑控制器
  workspace-lifecycle.js    工作区快照 LRU、脏草稿保护与状态转换分类
  chat-reference.js         Windows 规范化 @path:line 与含空格引号外行号格式化
  api.js                    携带 CSRF 校验头的 fetch/NDJSON 封装
  primitives.js             原生 FileTypeIcon/Menu/Modal 封装与兜底
  styles.js                 对齐 dsh-source-control 的统一样式表
  i18n.js                   中英双语词典
  utils.js                  校验、偏好存储与通用工具
  components/               TreeView / EditorArea / FileHistoryView / TerminalDrawer / SearchPane / QuickOpenPalette / Dialogs / CodekitPanel
  editor/                   CodeMirror 6 运行时与 16 个语言分片入口
  terminal/                 xterm.js + FitAddon 懒加载运行时入口
  quickopen/                模糊打分运行时
  search/                   浏览器端搜索运行时入口
docs/                       商店详情文档与预览图
```

## 已知限制

- 不提供 LSP、自动补全、诊断或多光标编辑。
- 单文件预览与保存上限为 2 MiB（>1 MiB 进入纯文本大文件模式）；单次全局搜索结果上限为 2,000 条。
- 环境不支持 Electron `shell.trashItem` 时，删除会提示并在确认后永久删除。
- 运行环境要求 Node.js `>=20.19.0`、DSH `^0.4.0-rc.1`。

## 许可证与第三方声明

- 本项目源码使用 **MITNC-1.0（MIT + NO CLAUDE License 1.0）**，完整条款见 [LICENSE](LICENSE)。该许可证属于 source-available 许可证，并非 OSI 认证的开源许可证。
- 构建产物 `client.editor.js` 与 `client.lang.*.js` 内含的 CodeMirror、Lezer、缩进参考线与 JSONC 解析库仍遵循 **MIT 许可证**，完整声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
