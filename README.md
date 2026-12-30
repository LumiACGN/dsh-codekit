# CodeKit

[![test](https://github.com/LumiACGN/dsh-codekit/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/LumiACGN/dsh-codekit/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/@lumiacgn/dsh-codekit.svg)](https://www.npmjs.com/package/@lumiacgn/dsh-codekit)
[![license: MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-red.svg)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%5E0.4.0--rc.1-4c8dff.svg)](https://github.com/deepseek-ai/deepseek-harness)

把轻量代码编辑器放进 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 对话右侧分屏——看代码、改文件、搜全局、查 Git、开终端、一键把行号引用丢回对话，不吃内存。

![CodeKit 预览](docs/preview.svg)

## 核心亮点

- **嵌在对话右侧**：只展示当前对话绑定的工作区，窄屏自动切抽屉，不挤占聊天空间。
- **极低内存**：同一时刻只保持一个活跃实例；切换工作区自动卸载旧资源、保留未保存草稿，收起即休眠。
- **一键引用到对话**：选中代码按 `Ctrl+L`，把 `@path/to/file.php:12-38` 直接追加到左侧输入框，省 Token、不误发。
- **零依赖按需加载**：启动壳不到 8 KiB，编辑器、终端、语言高亮和搜索全部用时再加载，不挂后台文件监听。

## 功能一览

| 功能 | 说明 |
| --- | --- |
| 文件浏览器 | 按需逐层展开，支持多级新建、安全重命名、回收站删除、系统定位和唤起外部编辑器 |
| 代码编辑器 | CodeMirror 6，语法高亮、折叠、括号匹配、查找替换、明暗主题切换、BOM 与换行符保留、保存冲突检测 |
| 引用到对话 | 选区悬浮按钮、`Ctrl+L`、编辑器/文件树右键三种入口；含空格路径自动写成 `@"dir name/file.php":12-38` |
| Quick Open | `Alt+P` 模糊搜索文件名，支持 `文件名:行号`、`:行号` 跳转和 `>转换` / `>tools` 命令模式 |
| 文本转换工具 | 选区胶囊秒看时间戳 / 一键「解析」、右键原地转换、顶栏 `⇄` / `Alt+T` 浮窗（JSON、PHP 序列化、时间戳、URL/Base64/Unicode） |
| 全局搜索替换 | 流式搜索当前工作区，支持正则、大小写、全词匹配、目录范围过滤、单条/单文件/批量替换 |
| 内联 Git Blame | 仅查询当前光标行（停留防抖），悬停查看详情、复制 Hash、跳转 Diff 或历史，可一键开关 |
| 单文件历史 | 以 `File History (文件名)` 标签页打开，分页浏览提交、按关键词/分支/作者筛选、查看 Diff 与只读旧版本 |
| 极简底部终端 | 仅保留终端（无多余控制台页），首次打开才启动；收起保活，切工作区或关闭标签彻底清理进程 |

## 快速开始

1. 在 DSH **插件（Plugins）** 页面搜索 `@lumiacgn/dsh-codekit` 并安装启用。
2. 在任意绑定了本地目录的对话中，展开右侧分屏，选择 **代码工作台**。
3. 点击文件或按 `Alt+P` 打开代码；选中代码按 `Ctrl+L` 引用到对话；按 `Alt+T` 打开文本转换工具；改完按 `Ctrl+S` 保存。

<details>
<summary>从源码本地安装</summary>

```bash
git clone https://github.com/LumiACGN/dsh-codekit.git
cd dsh-codekit
npm install
npm run build
npm test
```

然后在 DSH **插件（Plugins）** 页面选择该目录作为本地插件启用。

</details>

## 常用快捷键

| 快捷键 | 作用 |
| --- | --- |
| ``Alt+\`` / ``Option+\`` | 打开 / 切到右侧「代码工作台」分屏（可在 DSH 快捷键设置中自定义） |
| `Ctrl+L` / `Cmd+L` | 把选中代码行范围（或当前文件）引用到对话输入框 |
| `Alt+P` / `Option+P` | 快速定位文件、跳转行号，或输入 `>转换` / `>tools` 打开转换工具 |
| `Alt+T` / `Option+T` | 打开 / 关闭轻量文本转换工具浮窗（自动预填选区） |
| `Ctrl+S` / `Cmd+S` | 保存当前文件 |
| `Ctrl+Shift+F` | 全局搜索（自动带入选中文字） |
| `Ctrl+Shift+H` | 全局搜索并展开替换 |
| ``Ctrl+` `` / ``Cmd+` `` | 展开 / 收起底部终端 |
| `Ctrl+F` / `Ctrl+H` | 当前文件内查找 / 替换 |
| `F2` / `Delete` | 重命名 / 删除当前选中的文件树节点 |

## 配置

可选，在 profile 的 `cordis.patch.yml` 中添加：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `externalEditorPath` | `""` | 指定外部编辑器可执行文件路径（留空时自动探测 VS Code / Cursor / Insiders） |
| `ignoredDirectories` | 内置 13 项 | 默认折叠并在搜索/索引中跳过的目录（`node_modules`、`.git`、`vendor`、`dist`、`build` 等） |

```yaml
- insert:
    - id: codekit
      name: "@lumiacgn/dsh-codekit"
      config:
        externalEditorPath: ""
```

## 支持的语言

内置 16 种语言高亮按需加载，覆盖常见前后端与配置格式：

`PHP` · `JavaScript / TypeScript / JSX / TSX` · `Vue` · `HTML` · `XML / SVG` · `CSS / SCSS / Sass / Less` · `Python` · `JSON / JSONC` · `SQL` · `YAML` · `Markdown` · `Shell` · `INI / .env / Properties`

其他后缀自动回退为纯文本模式。

<details>
<summary>设计原则、安全边界与限制</summary>

- **低内存生命周期**：同工作区切对话零重建；切工作区时保留最近 5 个工作区快照和全部未保存草稿，并释放旧编辑器、索引与终端；打开无工作区对话时仅渲染静态空态（零全局监听）；收起分屏空闲 5 秒后自动休眠。
- **安全边界**：所有接口校验 `POST`、JSON、`Sec-Fetch-Site` 与自定义头，按当前会话权威解析工作区（拒绝远端会话与越权路径）；文件读写与替换拦截符号链接、路径穿越、二进制/NUL 损坏与并发修改；外部编辑器仅允许预设白名单或宿主配置路径。
- **已知限制**：不提供 LSP、补全与多光标；单文件上限 2 MiB（超过 1 MiB 切为纯文本大文件模式）；单次全局搜索最多显示 2,000 条结果；需要 Node.js `>=20.19.0`、DSH `^0.4.0-rc.1`。

</details>

## 许可证

- 项目源码采用 [MITNC-1.0](LICENSE)（source-available）。
- 打包内含的 CodeMirror、Lezer 等第三方库遵循 **MIT 许可证**，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
