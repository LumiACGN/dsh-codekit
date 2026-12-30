# dsh-codekit 开发交接

> 适用于换一台电脑继续开发。仓库根目录为 DSH 本地插件包，当前版本 **0.5.0**，目标 DSH 为 **0.4.0-rc.2**，Node 为 **18+**。

## 仓库与发布状态

- GitHub 仓库：**https://github.com/LumiACGN/dsh-codekit**
- 默认分支：`main`
- 许可证：**MIT + NO CLAUDE License 1.0（MITNC-1.0）**，完整条款见 [`LICENSE`](LICENSE)
- 发布方式：GitHub 源码仓库 / 本地 DSH 插件目录；**未发布 npm**，`package.json` 保持 `private: true`
- 最后已知验证：在 Windows、DSH `0.4.0-rc.2`、`desktop` profile 上，`npm test` 9 组全部通过；`npm pack --dry-run` 不包含 `test/` 和 `test/.tmp/`

## 当前已实现

### 阶段五（最新）

- 资源管理器右键菜单：工作区根、文件夹、文件三套菜单；右键目标高亮且不切换活动标签；菜单项复用 DSH 原生 `Menu` / 图标。
- `F2` / `Delete`、`Shift+F10` / Windows 菜单键打开菜单；工作区根禁止重命名和删除。
- 树内联新建文件/文件夹；新建文件支持 `utils/format.ts` 多级路径；非法名称、保留设备名、冲突在提交时校验。
- 内联重命名；宿主拒绝符号链接和越界路径，包括路径中间目录的符号链接。
- 已打开标签在重命名后迁移路径、标题、语言高亮，并保留 dirty 草稿、撤销历史、选区、滚动位置。
- 保存中的标签禁止重命名，避免保存响应回写旧标签。
- 删除前确认：显示非空文件夹条目数、受影响标签数、未保存标签数、回收站/永久删除提示；优先使用 Electron `shell.trashItem`。
- 新建/重命名/删除只刷新受影响父目录；路径索引通过 `addFile` / `renamePath` / `removePath` 增量同步。
- 「在此工作区/文件夹中查找」使用结构化范围：`scopeWorkspaceId` + `scopePathPrefix`，通过搜索面板的范围标签展示和清除；不拼接会因逗号拆分的 `include` 文本。
- 「在文件资源管理器中显示」优先 DSH `desktopFiles`，按平台降级 Electron shell / Explorer / open / xdg-open。
- 外部编辑器：客户端设置路径 → `config.externalEditorPath` → 自动探测；校验真实可执行文件，参数数组直接 spawn，无 shell。Windows 手动路径必须是 `.exe`，拒绝 `.cmd` / `.bat`。
- 设置弹层保存前校验实际可用性；无可用编辑器、配置路径无效时保留弹层并提示。
- 删除/重命名/新建/刷新/索引警告使用区分 `info` / `success` / `error` 的面板提示；重命名、新建文件夹、取消删除后焦点回到对应树行。
- 原生 `Menu` / `Modal` 异常时退回本地兜底；兜底对话框带 Tab 焦点陷阱与输入法组合保护。

### 前四阶段能力

- 多工作区懒加载文件树、忽略规则、路径索引与缓存、Quick Open、MRU。
- 本地 CodeMirror 6 编辑器、语法高亮按需分片、草稿/选区/滚动恢复、保存冲突处理、大文件降级。
- 全局流式搜索与替换：优先 `rg --json`，否则 Node 逐行流式；2000 条结果上限；按工作区/文件分组；精确替换、BOM 保留、原子写回、已打开标签同步。

## 首次在新机器上启动

1. 克隆仓库（URL 见本文件顶部）。
2. 确保 Node 18+，在仓库目录执行：

   ```powershell
   npm install
   npm test
   ```

   `npm test` 会先执行 `pretest` 重新构建 19 个客户端分片（`client.editor.js`、`client.quickopen.js`、`client.search.js`、16 个 `client.lang.*.js`）。
3. 在 DSH 的 **插件（Plugins）**页面选择本仓库克隆目录作为本地插件安装并启用；当前机器上的开发 profile 使用 `node_modules` junction/`link:` 指向本地仓库，这是本机开发布局，不是仓库内容。
4. 打开 DSH 侧边栏的「代码浏览」。需要 DSH 已完成初始化；插件自身不提供独立浏览器页面。
5. 修改宿主端文件后，在 DSH 中重新加载插件/重启对应运行态；只改客户端入口或分片时，用 `npm run build` 生成产物。最终验证以 `npm test` 为准。

### 依赖边界

- 运行时 `dependencies` 为空。`npm install` 的包全部是构建/测试 devDependencies。
- 浏览器端通过 `dsh.client.external` 依赖 DSH 内部包 `@deepseek-ai/dsh-client-ui-primitives/client`；这个包不能通过 npm 仓库独立安装，脱离 DSH 无法运行。
- 构建脚本是 `scripts/build-client.mjs`，使用本地 esbuild；不要手改 `client.*.js` 构建产物，改 `client.js` 或 `src/client/**` 后重新构建。
- 仓库中的请求、测试夹具均为假数据或临时目录；不要把真实工作区、服务器日志、`.env`、token、SSH 密钥或内部路径提交进仓库。

## 测试与验证

### 自动验证

```powershell
npm test
```

截至交付的预期输出：9 组全部通过：

- manifest / 清单与许可证检查
- host-tree
- path-index
- file-ops
- search
- client
- native-primitives（原生 `Menu` / `Modal` 契约）
- quickopen
- editor-runtime

`test/.tmp/` 已被 `.gitignore` 忽略，不会提交。测试会在其中创建临时工作区；保留它们不影响仓库。`live-phase5` 是当前机器的本地验收夹具，不随仓库分发。

### 本次真实运行态已确认

- CodeKit 面板能通过 DSH 布局服务挂载并完成 bootstrap。
- 原生 `Menu`、`Modal`、原生图标分支在真实 DSH 中渲染成功，`SafeBoundary` 未捕获异常，兜底组件未挂载。
- 临时诊断代码已在交付前移除，仓库中没有 `clientDiagnostic` 路由或自动选中面板逻辑。

### 尚未完成实机手工验收的部分

以下行为已有控制器/单测/契约测试，但受当前机器 CUA 限制，**不能**当作已人工验收：

- 真实鼠标右键、右键高亮、菜单选择、外部点击/Esc/滚动关闭、菜单键盘焦点归还。
- 真实指针下的内联新建/重命名成功、失败与输入法组合输入。
- 真实系统回收站删除（包括 `trashItem` 拒绝、权限不足、文件被占用）、永久删除回退。
- 外部编辑器的真实探测、优先级、启动或启动失败。
- Windows Explorer / DSH `desktopFiles` 的真实定位结果。
- 原生 Modal 的 Tab 循环、初始焦点、遮罩/Esc；兜底对话框的 DOM 焦点陷阱与 IME 行为（后者只有实现和代码级保护，没有真实浏览器键盘验收）。
- 截图/视觉验收：当前 CUA 截图持续 `WINDOW_CHANGED`，未完成像素级浅色/深色和实际布局检查。
- macOS / Linux 实机。`reveal`、外部编辑器探测有平台分支，但只在 Windows 上验证过。

在另一台机器交付前，建议按上面的列表做一轮手工验收，并补到本文档的状态记录中。

## 已知设计约束与待办

### 优先级高（继续开发前先读）

1. **不要自动把回收站失败改成永久删除。** 当前若 `trashItem` 抛错，删除返回错误并保留原文件；不会偷偷回退递归删除。若要提供永久删除救援路径，必须设计明确的第二次确认，并补齐 `trash-failed` 测试与审计提示。
2. **保存与重命名的并发**：现在是在确认重命名前检查受影响标签的 `saving` 状态。若未来要允许保存中的标签重命名，应把在途保存响应绑定到稳定键（类似编辑器 `stableKey`）并在重命名时迁移完成回调，而不是仅放开当前守卫。
3. **搜索范围与 `include` 规则不是同一机制**：范围是独立的结构化字段，搜索面板单独展示。继续开发时要同步更新客户端 `searchRequestOptions`、客户端本地打开标签过滤、宿主 `search.prepare` 三个位置；不要只改其中一处。
4. **DSH 升级回归**：`dsh.client.external` 和原生 `Menu` / `Modal` 契约依赖 DSH 内部组件。升级 DSH 后先重跑 `npm test`，再复核 `test/native-primitives.test.mjs` 与真实运行态；不要直接把新 DSH 的私有实现抄进插件。
5. **不要提交测试临时目录**：`test/.tmp/`、`node_modules/`、调试日志与下载的 DSH 提取文件都不应进入 Git。需要新的固定夹具时，在 `test/` 下写代码生成，不要把机器路径提交。

### 后续可做

- [ ] 补 GitHub Actions CI：至少 Node 18/20/22 的 `npm test`；Windows 上单独跑符号链接/回收站相关测试。当前未添加 workflow，避免未经跨平台验证就宣称 CI 通过。
- [ ] 给兜底对话框的 Tab 焦点陷阱、IME Escape、菜单键盘入口补真实 DOM/浏览器测试；现在 `client.test.mjs` 侧重点是控制器和静态快照。
- [ ] 为「在此文件夹中查找」增加更明显的范围 UI 测试和键盘导航；当前范围标签有清除按钮和 `role="status"`。
- [ ] 评估 `search.scopePathPrefix` 与工作区重命名联动：重命名工作区目录后，是否需要迁移或清除已保存的搜索范围。
- [ ] 评估是否支持将“回收站失败”状态升级为显式“改为永久删除”二次确认；在此之前只做错误提示。
- [ ] 考虑把 README 的截图/GIF 放到 `docs/` 并配 `.gitignore` 检查，避免临时截图入库。
- [ ] 给首次发布补 tag/release notes；当前版本号 `0.5.0`，没有 npm 发布。
- [ ] 其他 DSH profile/版本兼容性：当前验证目标仅 `0.4.0-rc.2`；不要把 `0.4.0-rc.2` 以外未测试版本写进 `engines.dsh`。

## 许可证与第三方声明

- 本项目使用官方冻结版 **MITNC-1.0** 条款，复制自 `the-shop/mitnc` 的 `v1.0` tag；上游文本 SHA-256 为 `2090f6c6012b88de074e5c60de0a0fcd54bccae4b6250be747ebe0e90c9dfb71`。本仓库仅把版权行改为 `dsh-codekit contributors`。
- MITNC-1.0 是 **source-available** 许可证，不是 OSI 开源定义下的许可证（因为限制 Anthropic 这个特定主体）；GitHub 可能显示为 Other / 未识别许可证。不要把它改写成普通 MIT，也不要在对外描述中称其为 OSI 认证开源。
- 分发的压缩/构建分片内含 CodeMirror、Lezer、缩进标记与 JSONC 插件，它们仍是 MIT 条款；见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。不要把第三方 MIT 通知删掉。
- 这是工程交接，不构成法律意见。对外商用或分发前如需要，请让项目所有者自行确认该自定义许可证在目标法域的适用性。

## 关键文件导航

| 文件 | 作用 |
| --- | --- |
| `index.js` | 宿主端出口 |
| `src/host/plugin.js` | DSH host 注册、路由与文件操作服务注入 |
| `src/host/api.js` | `/dsh-codekit/api/*` POST 路由与动作分发 |
| `src/host/file-ops.js` | 新建、重命名、回收站/永久删除、reveal、外部编辑器 |
| `src/host/search.js` | 全局搜索/替换宿主引擎（rg + Node 降级） |
| `src/host/search-core.js` | 搜索过滤、匹配、替换纯函数 |
| `src/host/path-index.js` | 路径索引、缓存、增量同步 |
| `src/client/editor/index.js` | 编辑器运行时、标签迁移、语言切换 |
| `client.js` | 浏览器半入口：控制器、React UI、树与菜单 |
| `src/client/quickopen/` | Quick Open 模糊打分源码 |
| `src/client/search/` | 浏览器搜索纯函数源码 |
| `scripts/build-client.mjs` | esbuild 分包构建 |
| `test/` | 自动化测试；`test/.tmp/` 不入库 |
| `cordis.patch.yml` | DSH 插件行、忽略目录与外部编辑器配置 |
| `LICENSE` | MITNC-1.0 完整条款 |
| `THIRD_PARTY_NOTICES.md` | 第三方 MIT 声明 |

## 交接检查清单

- [ ] 新机器能 `npm install && npm test`，9 组通过。
- [ ] DSH 中能从本地插件目录安装/启用，CodeKit 侧栏入口可见。
- [ ] 能打开面板，原生菜单/模态不崩；兜底路径也至少用假 primitives 测试通过。
- [ ] 按「尚未完成实机手工验收」清单逐项确认，尤其是回收站和外部编辑器。
- [ ] 没有把 `.env`、token、内部路径、真实工作区、`test/.tmp` 加入 Git。
- [ ] README / LICENSE / 第三方声明未被改写成与仓库实际不一致的许可证或依赖描述。
