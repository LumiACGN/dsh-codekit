![CodeKit 代码工作台面板：紧凑顶栏、活动栏、懒加载文件树与 CodeMirror 编辑器](preview.svg)

## 核心特性

- **极度轻量**：零运行时依赖，无 Electron、无 Monaco、无常驻 `fs.watch`。浏览器启动壳不足 7 KiB，主面板、CodeMirror 6 运行时、Quick Open 打分器、搜索模块与 16 个语言分片全部按需懒加载。
- **多工作区资源管理器**：按需展开全部已登记 DSH 工作区，支持内联多级新建文件、安全重命名（同步已打开标签草稿/撤销历史/高亮）与优先移入系统回收站的删除确认。
- **Quick Open（`Ctrl+P` / `Cmd+P`）**：基于 `rg --files` / `fd`（自动降级异步遍历）的四字段轻量路径索引与缓存，支持 MRU、词边界模糊打分以及 `文件名:行号` / `:行号` 跳转。
- **流式全局搜索与精确替换**：优先 `rg --json` 流式搜索（缺失时 Node 逐行流式降级），子目录范围直接下推，2000 条上限保护，保留 BOM 与换行符，原子写回并复核并发变更，已忽略条目不会被误替换。
- **内联 Git Blame**：仅对当前光标行按停留防抖执行单行 `git blame -L`，带小容量 LRU 缓存并在保存时自动失效，非 Git 目录与 >1 MiB 文件静默关闭；悬停卡片支持复制 Hash、查看 Diff/历史，面包屑一键开关。
- **单文件 Git 提交历史**：以 `File History (<文件名>)` 虚拟标签页打开（不新增侧边栏），后端流式分页（每页 25 条），支持筛选、懒加载 Diff、只读历史版本及二次确认的 `Soft`/`Hard` Reset、`+ Tag`、`+ Branch`，关闭标签即销毁释放。
- **极简底部集成终端**：仅保留终端（剔除问题/输出/调试控制台/端口），彻底懒启动并按需加载 `xterm.js` + `FitAddon`（DOM 渲染、无 WebGL、`scrollback` 1200），收起保活、关闭标签或卸载彻底终止进程树。
- **DSH 原生观感**：复用 `FileTypeIcon`、`Menu`、`Modal` 与 `desktopFiles`，兜底样式与 `@lumiacgn/dsh-source-control` 一致，跟随浅色/深色主题与悬浮 Toast。

## 快速开始

1. 安装并启用 `@lumiacgn/dsh-codekit`；
2. 点击左侧「代码工作台」打开主面板；
3. 从文件树打开文件或按 `Ctrl+P`（`Cmd+P`）快速定位，编辑后用 `Ctrl+S`（`Cmd+S`）保存。

## 安全保障

- 本地 HTTP 接口强制校验 `POST`、`application/json`、`Sec-Fetch-Site` 与自定义校验头 `X-DSH-Codekit: 1`，拦截跨站请求；
- 全部读写、重命名、删除、范围搜索与替换严格校验工作区边界，拒绝路径穿越与符号链接；
- 外部编辑器仅允许白名单预设程序（或宿主 `cordis.patch.yml` 中的可信 `externalEditorPath`），拒绝通过 HTTP 传入任意可执行文件路径；
- 保存与替换全量拦截二进制/NUL 损坏，并在写入前复核 `mtimeMs` / `size` 与在途保存状态。
