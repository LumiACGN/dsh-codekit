# dsh-codekit

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

为 DeepSeek Harness（DSH）提供的极轻量代码浏览与编辑插件。阶段五在阶段一的多工作区懒加载文件树、阶段二的 CodeMirror 6 编辑能力、阶段三的 Quick Open 与阶段四的全局搜索/替换之上，加入 **文件树右键菜单与文件管理闭环**：对齐 DSH 原生 `Menu` / `Modal` 组件与 `dsh-source-control` 的视觉规范，提供差异化菜单、内联新建/重命名、回收站安全删除、局部父目录刷新、路径索引增量同步、已打开标签路径/语言态迁移，以及文件管理器显示和经过校验的外部编辑器打开。

不引入 Electron、Monaco Editor、语法高亮全家桶或任何运行时第三方依赖。浏览器半入口 `client.js` 按 `dsh.client.external` 复用 DSH 自带的 `@deepseek-ai/dsh-client-ui-primitives/client`（`Menu`、`Modal` 与图标），不重复打包 UI 组件；组件不可用或渲染异常时平滑退回本地兜底浮层。`client.js` 不包含 CodeMirror、模糊打分器或搜索匹配函数；首次打开文本文件才异步加载 `client.editor.js`，首次打开 Quick Open 面板才加载 `client.quickopen.js`（约 6.8 KiB minified），首次执行搜索才加载 `client.search.js`（约 5.5 KiB minified），各语言解析器再按扩展名单独加载。

## 阶段五能力：文件树右键菜单与文件管理

### 菜单、定位与视觉

- 在资源管理器节点上右键打开菜单；右侧当前打开的文件不会被切换，只给被右键节点加主题色目标高亮（`.dck-row-context`），点击菜单外部、按 `Esc` 或滚动文件树即关闭。通过 `dsh.client.external` 直接复用 DSH 原生 `Menu` 组件（`portal`、`contextual`、`anchorPoint`），同时复用原生图标与 `Modal`；原生组件异常时退回按 `dsh-source-control` 规范实现的本地菜单/对话框。
- 兜底菜单具有圆角、边框、阴影、分割线、危险项、左侧图标与右对齐灰字快捷键，并在渲染后按实际尺寸做视口防溢出：靠近右侧时向左翻转、靠近底部时向上翻转、两侧不足时夹取到安全边距。原生命令菜单使用 DSH 的锚点定位与回退布局达到同等效果。
- 菜单按节点类型区分：工作区根只有「新建文件 / 新建文件夹 / 在此工作区中查找 / 复制路径 / 在文件资源管理器中显示 / 刷新此工作区 / 折叠全部子目录」，**绝不提供重命名或删除**；普通文件夹有新建、在此文件夹中查找、复制路径、复制相对路径、重命名（F2）、删除（Delete）、在文件资源管理器中显示；文件有打开、复制路径、复制相对路径、重命名（F2）、删除（Delete）、在文件资源管理器中显示与使用外部编辑器打开。
- 文件/文件夹行在键盘聚焦时除 `F2` 与 `Delete` 外，还支持 `Shift+F10` 和 Windows 菜单键打开同一菜单；工作区根忽略重命名与删除快捷键。菜单动作关闭后焦点由原生 Menu 归还触发控件；本地兜底同样记录并恢复焦点。
- 搜索面板的「在此文件夹/工作区中查找」使用“工作区 ID + 路径前缀”的结构化范围而不是拼接 `include` 文本，顶部显示可清除的范围标签，因此包含逗号或首尾空格的路径、重名工作区不会被错误拆分或误匹配。

### 内联新建与重命名

- 「新建文件」「新建文件夹」在目标节点下展开内联输入框，不经过浏览器 `prompt`。回车提交、Esc 取消；输入法组合期间不触发提交。空名称、超长名称、Windows 非法字符（`< > : " / \\ | ? *`、控制字符）、保留设备名（CON/PRN/AUX/NUL/COM1…/LPT1…）、尾随空格或点、多级路径中的空片段都在提交时校验并显示内联错误；同名冲突先本地检查、再由宿主以 `EEXIST` 兜底。
- 新建文件支持直接输入多级路径（如 `utils/format.ts`），宿主逐级创建中间目录，最终文件以 `wx` 独占方式创建，失败时清理本次新建的空目录；创建成功后只刷新当前父目录并自动在右侧打开新文件。新建文件夹只支持单级名称，创建后局部刷新并展开该空文件夹。
- 重命名只允许当前目录内的单级新名称；宿主用 `lstat`/`realpath` 校验工作区边界，拒绝符号链接，并在 Windows 上处理仅大小写变化的重命名。
- 取消内联编辑、新建文件夹、重命名成功、取消/完成删除后，焦点会回到对应树行、新节点或父文件夹；提交失败时焦点留在输入框供修正；保存中的标签不得重命名，需等待保存完成，避免保存回写失配。

### 重命名/删除的状态联动

- 重命名文件或文件夹后，所有受影响的已打开标签都迁移到新的工作区相对路径：`EditorWorkspace.renameTab` 以稳定内部键迁移编辑器状态，**不销毁 EditorState、不丢失未保存草稿、撤销历史、选区或滚动位置**；同时刷新标签标题、面包屑路径与扩展名对应的语言高亮（`languageCompartment.reconfigure`，失败时降级纯文本并保留草稿）。重命名文件夹会递归迁移其子树中的标签。
- 重命名/删除同步更新最近打开记录（MRU）与当前搜索结果中的文件路径/分组；路径索引由宿主文件操作服务调用 `renamePath` / `removePath` / `addFile` 做增量同步。目录重命名/删除按相对路径前缀迁移或移除全部索引条目，迁入忽略目录的条目会自动从索引消失；不触发全盘重扫。
- 新建/重命名/删除只请求 `listDirectory` 刷新当前父目录，再合并到本地树并保留其他已展开目录的折叠状态；`pruneReachableNodes` 清除不可达旧节点。工作区根的「刷新此工作区」只刷新该工作区根层，「折叠全部子目录」只折叠该工作区下的子目录而不影响其他工作区。
- 删除前先调用 `prepareDelete` 获取节点类型、是否非空文件夹、条目数与回收站能力，再弹出模态确认框：明确显示名称；非空文件夹用危险色特别提示条目数；若环境无回收站能力，明确标注「将永久删除，且无法恢复」，确认按钮也改为「永久删除」；若存在受影响的已打开标签，还会提示将关闭的标签数以及未保存修改数。
- 确认删除后，宿主优先调用 Electron `shell.trashItem` 将目标移入系统回收站；只有环境不支持回收站且用户已确认永久删除时才使用递归删除。删除成功后客户端立即以不弹二次未保存框的方式关闭受影响标签、清理缓存/编辑器实例、相关 MRU 与搜索结果，再做单父目录刷新。

### 文件管理器与外部编辑器

- 「在文件资源管理器中显示」由宿主优先调用 DSH `desktopFiles` 服务：文件夹调用默认打开，文件调用 `action: 'reveal'` 由 DSH 原生实现定位；服务缺失时才降级 Electron `shell.showItemInFolder/openPath`、Windows `explorer.exe`、macOS `open` 或 Linux `xdg-open`。Windows 降级路径先规范为反斜杠绝对路径，文件定位使用 `explorer.exe /select,` 与经空格、中文、逗号、等号安全处理的 file URI；`explorer.exe` 交接后常见的非零退出码被明确忽略，不弹出误报。
- 「使用外部编辑器打开」的路径优先取 CodeKit 设置弹层保存的路径，其次取 `cordis.patch.yml` 的 `config.externalEditorPath`，两者都为空时才自动探测。自动探测只接受 VS Code、VS Code Insiders、Cursor 的常见安装位置，或 PATH 启动器解析出的真实 GUI `.exe`/可执行文件；Windows 上不会直接启动 `code.cmd` 等脚本，而是向上查找并校验真实 `Code.exe`/`Cursor.exe`。配置路径非空但无效时直接报错，不回退自动探测。
- 手动路径支持任意非默认安装位置，由宿主校验为存在、普通、可执行文件（Windows 必须 `.exe`，拒绝 `.cmd`/`.bat`/脚本），解析真实路径后以参数数组直接 `spawn`，不经过 shell，并清理 `ELECTRON_RUN_AS_NODE` 等变量避免把 Electron 系编辑器误当 Node 运行。用户明确配置错误路径时不会静默回退到其他编辑器或系统默认程序。
- 齿轮按钮（面板标题栏右侧）打开「CodeKit 设置」弹层：可填写外部编辑器可执行文件路径、留空先使用插件配置（未配置时自动探测）、查看宿主探测到的编辑器列表与插件配置中的路径；保存前调用宿主校验实际可用性，错误路径、无效的插件配置路径或没有任何可用编辑器时保留弹层并显示原因，不会误报保存成功。设置存于浏览器 `localStorage` 的 `dsh-codekit.external-editor`，与插件配置形成「客户端手动覆盖 → 插件配置 → 自动探测」的优先级。

## 阶段四能力：全局搜索与替换

### 界面与快捷键

- 左侧 Activity Bar 点击搜索图标打开搜索面板；顶部提供刷新搜索、全部折叠/展开结果、清除结果三个图标操作。搜索框旁的小箭头展开/折叠替换框，`...` 图标展开/折叠文件过滤区。
- `Ctrl+Shift+F` / `Cmd+Shift+F`：切换到搜索面板并聚焦搜索框；右侧编辑器当前有选中文本时自动填入（最多 1024 字符）并启动搜索。`Ctrl+Shift+H` / `Cmd+Shift+H`：切到搜索面板并展开、聚焦替换框。
- 搜索框内嵌 `Aa`（区分大小写）、`ab`（全字匹配）、`.*`（使用正则表达式）三个开关；替换框提供 `AB`（保留大小写）开关，右侧为「全部替换（Replace All）」图标按钮。
- 包含/排除输入框支持逗号或换行分隔多条规则：glob（`*.php`、`src/**`、`?`、字符类、`**`）、目录前缀（`src/` 自动按 `src/**`）、前导 `!`；无斜杠的模式同时匹配文件名与路径。包含中可用 `workspace:名称`、`ws:名称` 或 `@名称` 限定工作区（匹配工作区标题或 ID，大小写不敏感）。
- 默认沿用忽略规则（`.gitignore`、默认忽略目录），过滤区提供「使用忽略规则」开关；关闭后不应用 `.gitignore` 与默认忽略目录，但仍跳过二进制文件、2 MiB 以上文件与符号链接。
- 输入变化防抖 180 ms；发起新搜索会立即 Abort 上一次搜索：浏览器 fetch 信号、宿主 rg 子进程和 Node 文件流一并终止。搜索框按 `Enter` 可立即搜索（输入法组合期间不触发）。

### 流式引擎、过滤与保护上限

- 宿主 `src/host/search.js` 优先调用 ripgrep：先尝试 PATH 中的 rg，再尝试 DSH 随附 rg，执行 `rg --json --line-number --column --color never --hidden --no-require-git --no-ignore-parent --no-config --no-ignore-dot --max-filesize <2MiB>`；默认忽略目录额外以 `--glob !**/name/**` 和结果过滤保证，关闭忽略规则时加 `--no-ignore`。`--no-ignore-dot` 让 rg 只应用 `.gitignore`，与 Node 降级引擎保持一致。
- rg 输出的逐行 JSON 事件被流式解析，UTF-8 字节列范围转换为 JavaScript UTF-16 索引；`submatches` 中的每条匹配单独输出。rg 不存在（ENOENT/ENOEXEC）时自动回退 Node 引擎。
- Node 降级使用 `fs.createReadStream` + `readline` 逐行读取，**不使用 `readFileSync` 整文件读入**；异步遍历工作区，支持嵌套 `.gitignore`、注释/空行、锚定、否定、目录尾斜杠、通配符与 `**`（不读取全局 git excludes 或 `info/exclude`）。读取前 `stat` 跳过超过 2 MiB 的文件，检查二进制扩展名与 NUL 内容。
- 单次请求最多返回 **2000** 条匹配（浏览器本地打开标签匹配也计入同一上限，扣除后向宿主请求剩余额度）；达到上限立即终止当前 rg 或 Node 流并在 `done.truncated` 报告。界面显示“结果超过 2000 条，已显示前 2000 条，请缩小搜索范围后再替换”，并禁用单条替换、单文件替换和全部替换，防止在截断结果上执行不完整替换。
- 搜索只匹配单行，不跨行；同一行内返回所有非重叠匹配。浏览器与宿主共用 `src/host/search-core.js` 的纯函数（`compileSearchPattern`、`findMatchesInLine`、`makeMatchSnippet`、`replaceAllInText`、`replaceSingleInText`、过滤解析等）。模式在浏览器先用 JavaScript 正则编译校验；包含 lookaround、反向引用、命名捕获组等 Rust regex 不支持构造时自动改用 Node 引擎，其他 rg 运行期错误会进入 `done.errors` 并在搜索面板显示警告。
- 超长行与超长匹配不会整行/整段传输：每行最多返回 500 个 UTF-16 字符的命中窗口（命中前约 120、命中预览最多 200、命中后约 180），附 `clipStart`、`lineLength`、`matchTextTruncated`；`start`/`end` 仍是原始行的 UTF-16 偏移，用于准确定位与替换。界面用省略号标识被裁剪的上下文。
- 返回协议为 NDJSON 流：`{type:"match", workspaceId, relativePath, lineNumber, column, start, end, lineText, clipStart, lineLength, matchText, matchTextTruncated}`、`{type:"done", totalMatches, files, truncated, cancelled, errors, tool: "rg"|"node"|"mixed"|"none", tookMs}`；流中异常会写入 `{type:"error", message}`。客户端断开连接会中止宿主搜索。

### 已打开标签的本地搜索与写回同步

- 客户端向宿主发送 `skipFiles`：当前已打开、编辑器就绪并实际在浏览器本地搜索的文本标签（包括未保存草稿）；这些文件由浏览器在编辑器缓冲上本地搜索，使用同一套共享纯函数，保证结果与编辑器当前内容一致。未打开的文件、以及编辑器尚未就绪的标签由宿主搜索磁盘。
- 替换已打开且编辑器就绪的标签时，直接修改 CodeMirror 文档并保持/标记为未保存，**不直接写盘**；关闭前仍会经过现有未保存确认流程。标签已打开但编辑器尚未就绪或不可用时禁止替换并提示稍后重试，避免宿主先写盘、旧缓冲随后覆盖。未打开的文本文件由宿主 `replaceSearch` 安全写回磁盘。
- 宿主写回前重新解析工作区真实根目录，拒绝越界路径与符号链接；重新读取并检查普通文件、二进制与 2 MiB 上限，严格 UTF-8 解码。搜索、`readFile` 与编辑器缓冲统一采用**不含 BOM** 的列坐标（rg 与 Node 都剥离首行 BOM），`replaceSearch` 在匹配前剥离 BOM、写回时恢复原 BOM；普通保存也已改为保留原文件的 UTF-8 BOM。CRLF/LF/CR 换行分隔符保持不变。写入改为同目录临时文件 + `fsync` + 重命名原子替换；失败时清理临时文件，不会先截断目标文件。临时文件仅短暂存在，不进入搜索结果范围。
- 单条替换按 `lineNumber / start / end / expectedText` 精确校验，目标或文本已变化时不写入；超长匹配的预览被裁剪时不传 `expectedText`，仅按原始范围重新匹配校验。整文件替换与全部替换会重新计数，返回实际修改文件数与替换数；被跳过的文件在结果中带原因（如 `stale`、`too-large`、`binary`、`permission-denied`），单条/单文件失败会在面板显示原因，部分失败时提示部分成功。
- 单条替换成功后按新文本重新计算该文件剩余匹配的行列与片段；同一行后续匹配会随替换文本长度正确平移，连续替换不会因旧坐标失效。重算同样服从全局 2000 条上限：若替换产生的匹配超过剩余额度，只保留上限内的结果并标记 `truncated`，立即禁用后续替换。被忽略的匹配在同一轮搜索的替换刷新中保持隐藏，新搜索或手动刷新会重置忽略状态。
- 替换文本：字面量模式下 `$` 原样写入；正则模式下支持 `$$`、`$&`、`$1` 数字分组、`$<name>` 命名分组。`AB` 保留大小写对全大写/全小写匹配使用全大写/全小写替换文本，对首字母大写（Title）匹配将替换词首字母大写，其他混合大小写原样使用替换文本。
- 未打开文件按整文件替换时会携带搜索结果中的 `expectedMatches`；宿主重新读取磁盘并计数，若匹配数与结果不一致则跳过并报告 `stale`，避免在文件已变化时写入更多匹配。

### 结果树、跳转与替换确认

- 结果按「工作区 > 文件 > 匹配行」树形分组：工作区默认展开，文件默认折叠；文件行显示文件类型图标、文件名、相对路径与匹配数量角标，展开后显示行号、代码片段与高亮命中（`<mark>`）。摘要显示“X 个文件中有 Y 处匹配”以及引擎与耗时；部分工作区/文件搜索失败时显示警告摘要。
- 点击任意匹配行：打开该文件或切到已有标签，编辑器就绪后滚动到对应行、选中匹配列范围并临时高亮约 2.8 秒；匹配跳转在编辑器尚未挂载时会暂存并于挂载后执行。临时高亮不会改动文档，也不改变未保存状态。匹配/忽略/替换按钮的可访问名称包含文件名、行号与列号，便于区分同名操作。
- 悬停匹配行显示「忽略此条」（仅从当前结果移除，不改文件）与「替换此条」；悬停文件分组显示「替换该文件内全部匹配」。触屏（`hover:none`）下操作常显。
- 点击替换框右侧全部替换按钮：先按当前结果计算将修改的文件数 X 与匹配数 Y（已打开标签按编辑器缓冲实时重新计数），弹出模态确认框明确显示“将修改 X 个文件中的 Y 处匹配”。确认框背景 `inert`、初始焦点在取消按钮、Tab/Shift+Tab 焦点循环、Escape 与点击遮罩可取消并归还焦点；替换执行期间焦点保持在对话框内，成功后优先归还到搜索输入框（原触发按钮已禁用时）。
- 确认后按钮显示“正在替换…”，确认框在执行期间保持打开、按钮禁用且 Escape 不关闭；批量替换只对已打开的标签做本地替换，其余合并为一次宿主 `replaceSearch` 请求。完成后关闭确认框，全部成功或部分成功分别提示；若计划修改数与实际替换数为 0 则提示目标已变化并保留结果。搜索输入、开关与工具栏在替换执行期间禁用，避免在途结果与新查询竞态。
- 搜索框内再次按 `Ctrl+Shift+F` 只重新聚焦搜索框，不会用编辑器旧选区覆盖已输入的搜索词；多行选区填入时换行规范为空格。错误状态无结果时显示“请修正搜索条件”，不会落到空闲引导；无结果且存在生效的包含/排除/关闭忽略条件时显示当前过滤摘要；`workspace:` 限定不存在的工作区名会直接报错而不是静默返回 0 条。

## 阶段三能力：Quick Open

### 轻量路径索引

- 索引记录只含四个字段：`workspaceId`、`relativePath`、`fileName`、`lowerFileName`；**不索引文件内容，不缓存文件大小或时间**。
- 宿主端异步为所有 DSH 已登记工作区构建索引。优先使用 `rg --files`：先尝试 PATH 中的 `rg`，再尝试 DSH 随附的 Windows ripgrep（`resources/app.asar.unpacked/.../rg.exe`）；若不存在则尝试 `fd` / `fdfind`，全部不可用时自动降级到轻量异步目录遍历器。
- 高速工具使用 `--hidden --no-require-git --no-ignore-parent --no-config --null`，因此工作区即使不是 Git 仓库也会遵循其 `.gitignore`；默认忽略目录同时通过工具排除参数和结果过滤双重保证。
- 降级遍历器逐个目录读取 `.gitignore`（含嵌套文件），支持注释、空行、锚定 `/`、仅目录尾斜杠、否定 `!`、通配符 `*` / `?`、字符类与 `**`；跳过默认忽略目录、符号链接和不可读子目录。
- 默认忽略目录沿用 `ignoredDirectories` 配置：`node_modules`、`.git`、`vendor`、`dist`、`build`、`__pycache__`、`.idea`、`.vscode`、`.next`、`.nuxt`、`.turbo`、`.cache`、`coverage`。默认忽略目录优先于 `.gitignore` 的否定规则，避免误扫重目录。
- 单工作区默认最多 **50,000** 条，跨工作区合计默认最多 **200,000** 条；达到上限后终止工具子进程或停止遍历/跳过后续工作区，并在快照中报告被截断的工作区。局部增量新增/重命名同样检查单工作区、全局上限与默认忽略目录。
- **不挂载任何 `fs.watch`、递归 watcher 或常驻监听**。

### 缓存、后台重建与增量刷新

- 索引写入 DSH profile 下的 `cache/dsh-codekit/path-index.v1.json`：依次识别 `DSH_PROFILE_DIR`、宿主进程参数中携带的 `.../profiles/<name>`、`DSH_PROFILE`；都没有时使用 `DSH_HOME/cache/dsh-codekit/path-index.v1.json`。写入采用临时文件 + 原子重命名。
- 打开 CodeKit 面板时先以 `includeFiles:false` 预取宿主本地 JSON 缓存并启动后台重建，不把完整数组复制到浏览器空闲内存；用户首次打开 Quick Open 时才拉取完整路径快照。前端仅在 `building=true` 期间短暂轮询并热更新结果，完成后停止轮询；关闭面板会释放客户端路径数组，只保留宿主缓存/索引。
- Quick Open 面板搜索框右侧提供「刷新索引」图标，点击后等待重建完成并刷新结果；构建中显示旋转状态并禁用按钮。旧缓存损坏或版本不匹配时会安全忽略并重建。
- 索引服务暴露局部增量方法 `addFile`、`removePath`、`renamePath`，同步更新内存、修订号与缓存。保存已有文件成功后宿主也会顺手做一次幂等的路径 upsert；新建、重命名与删除由宿主文件操作服务直接调用对应增量方法，不触发全盘索引重建。

### 模糊匹配与排序权重

- 支持大小写不敏感的子序列匹配：`mlphp` 可命中 `main-local.php`，`cfg/main` 可命中 `common/config/main-local.php`，`gUF` 可优先命中 `getUserFile.ts`。
- 评分优先级：
  1. 文件名精确相等 / 精确前缀最高，并使用额外奖励；驼峰边界或词边界字符全部命中时再获边界奖励。
  2. 文件名模糊匹配与路径模糊匹配分层；只要文件名能匹配，就高于仅路径匹配。
  3. MRU（最近打开）在空输入时直接按顺序展示；有查询时按近期程度提供适度加权，不会压过精确前缀。
  4. 相近得分下路径更短者优先，随后按路径字典序与工作区标识稳定排序。
- 结果每次最多返回并渲染 **50** 条，同时返回总命中数用于页脚摘要。
- 超过 4,096 条的索引在新版运行时中使用分片异步检索（每批 2,048 条，让出事件循环，支持取消）；旧版运行时或小索引仍走同步路径。后台热更新或 MRU 变化时会尽量按条目键保留当前选中项，避免重建把选择重置到首项。首屏初始结果、搜索中状态与 `文件名:行号` 模式均有明确提示。
- MRU 保存在浏览器 `localStorage` 的 `dsh-codekit.recent-files`，最多 50 条；通过文件树或 Quick Open 成功打开文件时移到最前，重复打开去重。

### 行号语法与跳转

- `文件名:行号`（如 `main-local.php:25`、`nested.ts:2`）先按冒号前文本搜索文件，回车后打开并定位到对应行。
- `:行号`（如 `:25`）表示对**当前已打开的活动文件**跳转，不重新读盘；有未保存草稿时直接在草稿上移动光标。
- 行号从 1 开始，超出文档范围会夹取到末行；无效输入（如 `foo:0`）按普通搜索文本处理。
- CodeMirror 关闭/重新挂载或目标文件尚未完成编辑器加载时，会缓存行跳转请求并在挂载后执行；跳转后当前行高亮由编辑器现有活动行扩展呈现。

### 顶部 Quick Open UI

- 点击顶部快速搜索框或按 `Ctrl+P` / `Cmd+P` 打开居中悬浮面板；`Ctrl+P` 在面板已打开时会聚焦并全选输入框。面板声明模态语义，打开期间背景 `inert`、`aria-hidden`，Tab 只在输入框与刷新按钮间循环，窗口级 `Esc` 可在焦点意外离开时关闭；取消时焦点归还原触发位置（失效时回退到活动标签），成功打开文件后则把焦点交给编辑器（新标签在挂载后聚焦）。
- 输入防抖 **40 ms**；结果列表仅渲染 Top 50，支持鼠标悬停、点击、`↑` / `↓` 选择、`Enter` 打开、`Esc` 关闭。输入法组合期间不处理 Enter/Esc，避免中文选词误触发。
- 每条结果显示文件类型徽标 + 文件名，命中字符用主题强调色高亮；次行灰字显示 `工作区名 / 相对路径`（路径命中也高亮）；最近打开的条目附带 `recently opened` /「最近打开」标记。
- 空白输入展示最近打开文件；`:行号` 模式展示当前文件跳转提示；加载中、无结果、无最近文件、索引构建中、工作区截断/扫描失败、运行时加载失败均有对应状态或页脚提示。
- Quick Open 运行时独立分包，首次打开面板才请求 `client.quickopen.js`，不加载任何第三方模块；输入框获得焦点时有主题令牌强调线。

## 阶段二能力

### 编辑器

- **CodeMirror 6**：行号、当前行高亮、括号匹配、代码折叠（Fold Gutter）、缩进参考线、括号自动闭合、撤销/重做。
- **基础编辑**：可正常输入、粘贴、换行、缩进（Tab / Shift-Tab）、多行编辑与撤销重做；保存写回原工作区文件。
- **保存**：`Ctrl+S` / `Cmd+S` 或面包屑右侧保存按钮。文件有未保存更改时，Tab 上显示圆点，面包屑显示“未保存”；保存中显示“保存中…”。保存成功后清除未保存状态；写入失败或网络等可恢复错误保留草稿并提供“重试”；外部修改冲突、保存体过大、权限等确定性错误不提供无效重试，保留草稿并提示重新打开或调整内容后再保存。
- **关闭确认**：关闭未保存标签（关闭按钮、中键、右键关闭其他/全部、批量关闭）时先显示确认框，可选择“取消”或“不保存并关闭”；取消后草稿、光标和滚动位置都保留。确认框是模态对话框：背景不可交互，Tab/Shift+Tab 焦点限制在对话框内，Escape 取消并把焦点还给触发位置。若文件正在保存，确认框会提示等待并暂时禁用“不保存并关闭”，避免在途保存写入与“不保存”承诺冲突；保存成功后自动收起确认框。
- **查找替换**：编辑器聚焦时 `Ctrl+F` / `Cmd+F` 打开顶部查找面板；`Ctrl+H` 打开面板并聚焦替换输入框。支持区分大小写、正则表达式、全词匹配、逐个替换和全部替换；CodeMirror 面板提供中英文文案与样式适配。
- **多标签状态缓存**：每个文本标签保留一个 CodeMirror `EditorState`，其中保存文档草稿、选区/光标、撤销历史和语言扩展；切换标签时保存滚动位置并销毁旧 `EditorView`，只保留一个活动 `EditorView`。关闭标签立即销毁对应 `EditorView` 并释放 `EditorState`。
- **换行保留**：打开时识别主要换行风格（CRLF/LF），保存时按原风格写回；混合换行会按检测到的主要风格归一。
- **未知后缀**：不加载语言解析器，自动显示为纯文本，但编辑器其它能力仍可用。
- **语言加载失败**：显示降级横幅并继续以纯文本编辑，不阻塞文件打开。
- **大文件模式**：文本超过 **1 MiB** 时进入纯文本大文件模式：不加载语言解析器，关闭语法高亮、代码折叠、括号匹配、缩进参考线和括号自动闭合；保留行号、当前行高亮、撤销/重做、查找替换、编辑和保存。超过 **2 MiB** 的文件仍按阶段一策略拒绝读取并提示。

### 多语言与懒加载映射

| 语言 | 扩展名 | 分包行为 |
| --- | --- | --- |
| PHP | `.php` `.phtml` `.php5` | 独立 `client.lang.php.js` |
| XML | `.xml` `.xsd` `.xsl` `.xslt` `.svg` `.plist` | 独立 `client.lang.xml.js` |
| Python | `.py` `.pyw` `.pyi` | 独立 `client.lang.python.js` |
| JavaScript / JSX | `.js` `.mjs` `.cjs` / `.jsx` | 共用 `client.lang.javascript.js`，按需切换 JS/JSX 解析 |
| TypeScript / TSX | `.ts` `.mts` `.cts` / `.tsx` | 共用 `client.lang.javascript.js` |
| Vue | `.vue` | `client.lang.vue.js`，支持 template（含插值）、script（含 TS）、style 块 |
| HTML | `.html` `.htm` | `client.lang.html.js` |
| CSS / SCSS / Sass / Less | `.css` / `.scss` `.sass` / `.less` | 各自独立分包 |
| JSON / JSONC | `.json` / `.jsonc` | `.json` 用 `client.lang.json.js`；`.jsonc` 用 `@shopify/lang-jsonc` 独立分片 |
| SQL | `.sql` | `client.lang.sql.js` |
| YAML | `.yaml` `.yml` | `client.lang.yaml.js` |
| Markdown | `.md` `.markdown` `.mdx` | `client.lang.markdown.js`；`.mdx` 按基础 Markdown 高亮，不单独解析 JSX |
| Dotenv / INI | `.env` `.env.*` `.ini` `.properties` | `client.lang.properties.js`（properties 模式） |
| Shell | `.sh` `.bash` `.zsh` | `client.lang.shell.js`（shell 模式） |
| 其它 | 任意未列出的后缀/无后缀 | 纯文本降级，不加载解析器 |

`client.editor.js` 是共享 CodeMirror 运行时；语言分片通过 `require("./client.editor.js")` 复用同一份 CodeMirror / Lezer 内核，不重复打包编辑器核心。语言分片内部打包各自解析器，语言模块只加载一次并缓存。

### 主题

- 面板、标签页、面包屑、边框、间距、字体层级与滚动条沿用阶段一对齐 `dsh-source-control` 的紧凑样式；阶段四搜索面板延续同一套工具栏、输入框、图标按钮与树形行样式。
- 编辑器背景、面板、边框、当前行、选区、查找面板与 Quick Open 均使用 DSH `--dsw-alias-*` 令牌或阶段一变量，随浅色/深色主题切换。
- 语法颜色由 CSS `light-dark()` 提供：暗色模式参考 VS Code Dark+，浅色模式使用 VS Code Light+ 风格的对应颜色；不写死界面暗色底色。

## 安装与开发

在 DSH 的**插件（Plugins）**页面选择本仓库的克隆目录安装并启用，然后打开 DSH 侧边栏的「代码浏览」。迁移机器、完整验证记录和后续待办见 [HANDOVER.md](HANDOVER.md)。

```powershell
git clone https://github.com/LumiACGN/dsh-codekit.git
cd dsh-codekit
```

插件会在当前 DSH 注册：

- `sidebar.panellist` 入口（id `codekit`，order 21）；
- `main` 槽位（key `codekit`）；
- 受认证保护的 HTTP 接口 `/dsh-codekit/api/*`，只接受 POST JSON。

本地构建与测试：

```powershell
npm install
npm run build
npm test
```

- `npm install` 只安装本地构建依赖（CodeMirror 6 各包、`@shopify/lang-jsonc`、`@replit/codemirror-indentation-markers`、`esbuild`），不安装 Electron/Monaco，也不改全局环境。
- `npm run build` 生成 `client.editor.js`、`client.quickopen.js`、`client.search.js` 和 16 个 `client.lang.*.js`（共 19 个分片），这些产物随插件包分发；`npm test` 的 `pretest` 会先重新构建。
- 运行时 `dependencies` 为空；`devDependencies` 只用于本地构建和测试。
- 浏览器半入口 `client.js` 保持手写、可读；CodeMirror 相关代码、模糊打分器和搜索/替换纯函数都在构建后的按需分包中，由 DSH Client Module Loader 的 `chunk` / `require.async` 管理。

主机端所需 Node 版本为 18 及以上（本机验证为 Node 18.12.1）。

## 使用

- 点击工作区根节点或文件夹行展开/折叠；展开时按需请求这一层。点击文件打开标签页。
- 右键工作区、文件夹或文件打开差异化菜单；悬停目标会高亮。文件/文件夹行聚焦时按 `F2` 重命名、`Delete` 删除，`Shift+F10` 或 Windows 菜单键打开同一菜单；工作区根不提供重命名与删除。点击菜单外部、按 `Esc` 或滚动文件树会关闭菜单。
- 菜单中的「新建文件/新建文件夹」会在树内显示内联输入框：回车确认、`Esc` 取消。新建文件可输入 `utils/format.ts` 这类多级路径；输入非法名称、系统保留名或同名项目会被拒绝。创建成功的文件自动在右侧打开。
- 重命名会同步已打开标签的路径、标题与语言高亮并保留未保存内容；删除会先弹出确认框（非空文件夹与无回收站时的永久删除会特别标红），确认后优先移入系统回收站并关闭受影响标签。文件管理器显示与外部编辑器打开位于菜单底部。
- 面板右上角齿轮打开「CodeKit 设置」，可手动指定外部编辑器可执行文件路径；留空时优先使用插件配置，未配置才自动探测。没有可用编辑器或配置路径无效时设置弹层保留并说明原因。
- 点击文本文件后先读取内容，再按需加载 `client.editor.js` 和对应语言分片；打开期间显示“正在准备编辑器…”。已打开的文本标签再次点击只切换，不重复读取。
- 编辑文件后 Tab 上出现未保存圆点；按 `Ctrl+S`/`Cmd+S` 或点击面包屑右侧保存按钮写入。未保存时关闭该标签（或关闭其他/全部）会弹出确认框；保存进行中需等待保存落定后再决定是否丢弃关闭。
- 顶部工具栏的刷新按钮只重建文件树并保留已打开标签、草稿和编辑器状态；深层文件夹展开状态与目录缓存会重置。它**不重建路径索引**，路径索引使用 Quick Open 面板内的刷新图标。
- 顶部快速搜索框点击或 `Ctrl+P` / `Cmd+P` 打开 Quick Open：输入文件名或路径片段进行模糊查找；空输入回退到最近打开；输入 `file:line` 打开并定位行；输入 `:line` 在当前活动文件内跳转。面板内刷新图标手动重建路径索引。
- 点击 Activity Bar 搜索图标或按 `Ctrl+Shift+F` / `Cmd+Shift+F` 打开左侧全局搜索：在编辑器中选中文本后按快捷键会自动填入搜索框；`Ctrl+Shift+H` 展开替换框并聚焦。搜索面板顶部刷新/折叠/清除仅作用于搜索结果，不影响文件树。
- 搜索完成后点击匹配行跳转并在编辑器中临时高亮匹配范围；悬停匹配或文件行可忽略/替换单条或替换整个文件；替换框右侧全部替换需在确认框确认，执行期间保持模态。打开中的标签修改后保持未保存，未打开文件直接写回磁盘。
- 标签页支持左键切换、关闭按钮、鼠标中键关闭、右键菜单（关闭、关闭其他、关闭全部）；标签可用左右方向键、Home/End 移动焦点并切换，Enter/Space 激活。
- `Ctrl+F` / `Ctrl+H` 在编辑器（或查找面板）聚焦时生效；在 CodeKit 外部的输入框中不会抢占快捷键，确认框打开时也不会在后台保存。
- `Ctrl+Shift+F` / `Ctrl+Shift+H` 在 CodeKit 面板可见时生效；在 CodeKit 外部输入框中不会抢占。未保存关闭确认框或替换确认框打开时会阻止其他快捷键穿透。

## 配置

Bundled patch 的 `config.ignoredDirectories` 是精确目录名列表（大小写不敏感、任意深度匹配），同时用于文件树默认折叠、路径索引跳过与全局搜索的默认忽略目录。可在 `cordis.patch.yml` 中覆盖；传空数组表示不忽略任何目录。例如：

```yaml
- insert:
    - id: codekit
      name: dsh-codekit
      config:
        ignoredDirectories: []
```

`config.externalEditorPath` 是可选的外部编辑器真实可执行文件路径（如 `C:\Program Files\Microsoft VS Code\Code.exe`）；留空时自动探测 VS Code / VS Code Insiders / Cursor 的常见安装目录与 PATH 启动器；非空但无效时直接报错，不回退探测。面板内的「CodeKit 设置」保存的路径（浏览器 `localStorage`）优先于该配置。

当前没有“手动添加目录”；工作区范围仅来自 DSH 已登记工作区。路径索引缓存路径由运行时的 profile 参数与 `DSH_HOME` 推导，无独立配置项；单工作区 50,000 与全局 200,000 上限为内部默认值，服务工厂允许测试或内部调整。

## 接口

宿主端在 `src/host/plugin.js` 注册 prefix 路由 `/dsh-codekit/api`：

```text
POST /dsh-codekit/api/bootstrap
  -> { workspaces: [{ id, title, path }], maxFileBytes, largeFileBytes, ignoredDirectories }

POST /dsh-codekit/api/listDirectory   { workspaceId, path? }
  -> { path, entries: [{ name, path, kind: "directory"|"file", ignored }] }

POST /dsh-codekit/api/readFile        { workspaceId, path }
  -> { kind: "text", text, size, mtimeMs }
   | { kind: "binary", size, reason: "binary"|"unsupported-encoding" }
   | { kind: "too-large", size, limit }

POST /dsh-codekit/api/saveFile        { workspaceId, path, text, expectedMtimeMs }
  -> { size, mtimeMs }

POST /dsh-codekit/api/pathIndex       { includeFiles? }
  -> { revision, generatedAt, building, files: [{ workspaceId, relativePath, fileName, lowerFileName }],
       stats: { total, maxFilesPerWorkspace, maxTotalFiles, truncatedWorkspaces, workspaceErrors }, error, cacheError }

POST /dsh-codekit/api/refreshPathIndex {}
  -> 等待手动/在途重建完成后返回同形态快照（building: false）

POST /dsh-codekit/api/searchText
  { query, caseSensitive?, wholeWord?, regex?, include?, exclude?, useIgnore?, scopeWorkspaceId?, scopePathPrefix?, skipFiles?, maxResults? }
  -> 200 application/x-ndjson；逐行 { type: "match", ... } / { type: "done", ... } / { type: "error", message }

POST /dsh-codekit/api/replaceSearch
  { mode: "single", workspaceId, relativePath, query, replacement, lineNumber, start, end, matchText, preserveCase? }
  或 { mode: "files", query, replacement, files: [{ workspaceId, relativePath, expectedMatches? }], preserveCase? }
  -> { filesChanged, replacements, results: [{ workspaceId, relativePath, changed, replacements, reason }] }

POST /dsh-codekit/api/createEntry
  { workspaceId, parentPath, name, kind: "file"|"folder" }
  -> { workspaceId, relativePath, kind, name, createdDirectories, indexWarning }

POST /dsh-codekit/api/renameEntry
  { workspaceId, relativePath, newName }
  -> { workspaceId, oldPath, newPath, kind, name, indexWarning }

POST /dsh-codekit/api/prepareDelete
  { workspaceId, relativePath }
  -> { workspaceId, relativePath, name, kind, nonEmpty, entryCount, trashSupported }

POST /dsh-codekit/api/deleteEntry
  { workspaceId, relativePath, confirmPermanent? }
  -> { workspaceId, relativePath, kind, removed, via: "trash"|"permanent", indexWarning }

POST /dsh-codekit/api/revealPath
  { workspaceId, relativePath }
  -> { ok, via, absolutePath, kind }

POST /dsh-codekit/api/openExternal
  { workspaceId, relativePath, editorPath? }
  -> { editor, executable, path }

POST /dsh-codekit/api/externalEditorInfo
  { editorPath? }
  -> { platform, configPath, config: { path, valid, error, resolved }, manual: { path, valid, error, resolved }, detected: [{ id, label, executable }] }
```

除 `searchText` 的 NDJSON 流外，统一响应为 `{ ok: true, value }` 或 `{ ok: false, error: { code, message } }`。

- `bootstrap` 不扫描目录；`listDirectory` 每次只 `readdir` 一层。
- `saveFile` 只写入已存在的普通文件；要求传入读取时返回的 `mtimeMs`，不匹配返回 409 `file-changed`，不覆盖外部修改。正文必须是 UTF-8 文本、不含 NUL，编码后不超过 2 MiB。浏览动作请求体上限 64 KiB，保存动作请求体上限 8 MiB（为 JSON 转义留余量）。保存成功后会对路径索引做一次幂等局部 upsert。
- `pathIndex` 首次调用会读取缓存并在后台启动重建；重建已开始后重复调用不会启动第二个任务。传 `includeFiles:false` 时仍执行缓存读取/启动重建并返回统计，但 `files` 为空且 `filesOmitted:true`，用于面板打开的轻量预取。`refreshPathIndex` 用于手动等待并获取新快照。
- `searchText` 请求体上限 256 KiB；校验失败（空搜索词、非法正则、过长搜索词）在开始流之前返回 JSON 错误。搜索进行中客户端断开连接会中止宿主 rg/Node 搜索。`replaceSearch` 请求体上限 2 MiB，最多 5,000 个文件目标，替换文本最长 65,536 字符；单次替换错误写入 `results[].reason` 而不是整体 500。
- 搜索宿主服务的 `maxResults` 默认 2000、`maxFileBytes` 默认 2 MiB，可通过服务工厂选项调整；浏览器界面固定按 2000 保护并据此禁用截断结果上的替换。
- 所有路径限制在工作区真实根目录内，拒绝绝对路径、`..`、反斜杠、冒号和越界软链接。
- `createEntry` / `renameEntry` / `prepareDelete` / `deleteEntry` 限制在工作区真实根目录内，拒绝符号链接与工作区根节点的重命名/删除；新建文件支持 `/` 多级路径并独占创建，删除默认移入回收站，只有 `prepareDelete` 报告 `trashSupported:false` 且请求带 `confirmPermanent:true` 时才永久删除。成功后的 `indexWarning` 表示路径索引的局部同步失败（文件操作本身已完成）。
- `revealPath` 优先走 DSH `desktopFiles`（文件 `action:'reveal'`，目录默认打开），失败时按平台降级；`openExternal` 使用手动/配置/自动探测到的真实可执行文件以参数数组直接启动，Windows 只接受真实 `.exe`，不会通过 `.cmd` 或 shell 启动；`externalEditorInfo` 用于设置弹层的探测与校验。请求体仍受浏览动作 64 KiB 上限约束。

## 内存与安全约束

- 文件树不递归扫描；目录缓存只保留已展开过的目录条目。
- 路径索引只含四个路径字段，不保存正文；单工作区默认最多 50,000 条，所有工作区合计默认最多 200,000 条。高速工具输出按流解析，达到上限立即停止子进程；降级遍历器同样在达到上限后停止，后续工作区直接标记截断。索引重建完成或失败后不保留临时数组与子进程。
- 首次打开 CodeKit 面板会读取缓存并启动一次后台重建；前端仅在 `building=true` 时按 400 ms 间隔刷新状态，完成后停止。没有文件系统 watcher。
- 文件树写操作只在成功路径上读写当前目标：新建逐级创建并回滚本次新建的空目录，重命名用真实路径校验后原子 `rename`，删除只对解析后的真实目标调用回收站/删除；每次写操作只请求受影响父目录的 `listDirectory`，不重建其他目录。路径索引对目录重命名/删除按前缀迁移/移除，不触发全盘重扫。原生菜单/模态由 DSH primitives 提供，不额外加载第三方 UI 包。
- 主入口启动时不加载 CodeMirror；首次打开文本文件才加载共享运行时（当前约 0.46 MiB minified），语言分片按扩展名首次需要时加载并缓存（单个约 2 KiB–240 KiB minified，16 个总分片约 1.0 MiB，但不会一次全部加载）。
- `client.quickopen.js` 仅约 6.8 KiB minified，首次打开 Quick Open 时才加载；不会加载 Monaco 或任何第三方模糊匹配库。
- `client.search.js` 仅约 5.5 KiB minified，首次执行搜索时才加载，只包含匹配、替换与过滤纯函数，不依赖 CodeMirror、Node 或第三方模块。
- 宿主搜索不缓存文件正文：rg 输出按行解析后立即产出匹配事件；Node 降级逐行读取并销毁流，读取前跳过超过 2 MiB 的文件，单行内存与行长成正比。最多输出 2000 条匹配后立即终止。替换仅对单个不超过 2 MiB 的文件读写，并安全关闭文件句柄。
- 每个打开的文本标签保留 `EditorState` 与草稿；同一时间只有一个 `EditorView`。切换标签销毁旧 `EditorView`，关闭标签释放 `EditorView` 与 `EditorState`。
- 主状态在编辑器状态创建后立即清除 `text` 副本，避免长期保留两份正文；保存期间继续输入时以快照为准，保存成功后若当前内容已变化，标签仍保持未保存。
- 阶段一已有：2 MiB 读取上限、二进制/UTF-8 检查、路径边界、工作区目录解析、懒加载、忽略项切换。
- 主题颜色不随文件写入；插件的宿主端只读写用户正在浏览的工作区文件。缓存文件与 MRU 都不包含文件内容。

## 已知边界

- 索引只反映最近一次读取缓存/后台重建/手动刷新及局部增量操作后的路径集合；不挂载常驻 watcher。外部新建、删除、重命名会在下一次后台重建或手动「刷新索引」后体现。
- 高速工具使用自身对 `.gitignore` 的实现；rg 与 fd 均显式关闭“仅 Git 仓库才应用忽略规则”的默认前提。旧版 fd 若不支持该参数会扫描失败并回退到遍历器；降级遍历器支持常见 `.gitignore` 语义，但不读取全局 git excludes、`.git/info/exclude` 或 `.git/info/attributes`，也不解析子模块。默认忽略目录始终生效。
- 单工作区有 50,000 条上限，多工作区合计有 200,000 条保护上限；达到任一上限的工作区会在快照中报告 `truncatedWorkspaces`，页面仅提示达到上限的工作区数量。需要调整时可在宿主服务工厂中设置 `maxFilesPerWorkspace` / `maxTotalFiles`（无 UI 配置项）。
- Quick Open 只搜索文件路径；全局搜索只匹配单行文本，不跨行；同一行内返回全部非重叠匹配。未知扩展名会正常出现在索引和结果中，但打开后按纯文本处理。
- 搜索受单次 2000 条上限保护；达到上限后结果截断并禁止替换，需要缩小关键词、工作区或文件过滤范围。预览只渲染当前已展开文件的结果，打开折叠分组不会重新请求宿主。
- 包含/排除规则不支持花括号展开（如 `*.{ts,tsx}`）；逗号始终作为规则分隔符，请拆成多条 glob。工作区限定使用 `workspace:` / `ws:` / `@` 前缀，名称或 ID 不存在时会在搜索面板报错。「在此文件夹中查找」使用独立的结构化工作区/路径范围，不受手动 include 规则中逗号分隔的限制。
- 浏览器先以 JavaScript 正则编译校验模式；rg（Rust regex）与 JavaScript 正则能力不完全一致，含 lookaround、反向引用、命名捕获组的模式会自动改用 Node 引擎。其他 rg 在运行中报告的错误进入 `done.errors` 并在面板显示为警告，不会使已返回的匹配失效，但该工作区可能缺少结果；可缩小范围或刷新重试。
- 默认忽略规则在 rg 下由 rg 的 `.gitignore` 实现负责（使用 `--no-ignore-dot` 跳过 `.ignore`），在 Node 降级下由内置解析器负责；两者都跳过默认忽略目录。Node 降级不读取全局 git excludes、`.git/info/exclude`、`.git/info/attributes` 与子模块。关闭忽略规则时会扫描 `.git` 等默认忽略目录中的文本文件（仍跳过二进制、超 2 MiB 与符号链接），可能较慢。
- 搜索期间文件可能变化：打开标签按当前编辑器缓冲替换，未打开文件按宿主请求时重新读取的磁盘内容替换。单条替换校验行列与 `matchText`；整文件替换校验 `expectedMatches` 计数；若文件在搜索后被改写但匹配数不变，仍会替换当前磁盘上的所有匹配。宿主不为搜索替换保留 mtime 乐观锁，外部并行编辑可能被替换覆盖；不自动合并或重新加载已打开标签。
- 替换成功会直接更新磁盘上的未打开文件或编辑器缓冲，不进入撤销历史（编辑器缓冲的替换走一次 CodeMirror transaction，可撤销）；未打开文件没有备份；替换仅支持工作区内的普通 UTF-8 文件，跳过二进制、非 UTF-8、超 2 MiB 与符号链接。
- 新建文件夹只支持单级名称；重命名只支持同一目录内的名称变化，不提供拖拽移动、跨目录移动、批量选择、复制/粘贴文件或撤销删除。工作区根禁止重命名与删除；符号链接不出现在树中，写操作也会拒绝。
- 回收站依赖 Electron `shell.trashItem`；非 Electron 或没有该 API 的宿主会报告 `trashSupported:false`，确认框明确标注永久删除后才执行 `rm`。如果 API 存在但 `trashItem` 实际调用失败，删除会返回错误并保留原文件，本版本不会自动或通过一次性入口切换为永久删除，需要修复系统回收站后重试。删除非空目录的条目数是其直接子项数，不是递归总数。删除或重命名后，磁盘上被外部程序独占的文件可能返回权限/占用错误并保留原状。
- 外部编辑器自动探测覆盖 VS Code、VS Code Insiders、Cursor 的常见安装位置与 PATH 真实 GUI 可执行文件；其他编辑器或自定义安装目录需在设置弹层或 `config.externalEditorPath` 手动填写。Windows 手动值必须是 `.exe`，不会尝试解析 `.cmd`/`.bat` 或快捷方式 `.lnk`；手动配置错误时不会静默回退。设置弹层保存前会按实际优先级校验可用编辑器，空白手动值但配置路径无效或没有任何自动探测结果时保留弹层并提示。设置弹层路径保存在浏览器 `localStorage`，不写全局环境变量。
- 原生 `Menu` / `Modal` 不可用或抛错时会退回本地兜底菜单/对话框；兜底菜单做基于实测尺寸的视口翻转，原生菜单使用 CSS 锚点回退。右键高亮仅适用于当前可见树节点；上下文菜单没有多选语义。编辑器语言高亮在重命名后按新扩展名重新加载对应语言分片，加载失败时降级纯文本并保留草稿。
- 索引缓存采用 JSON，读取/写入会短暂占用与索引大小成正比的内存；宿主索引在重建时仍会完整驻留内存（真实 15 工作区 76,464 条约 16.2 MB JSON），但客户端未打开 Quick Open 时不复制完整数组、关闭面板后释放，且全局 200,000 条上限避免极端无界增长。缓存读写失败不会使内存索引失效，会在 Quick Open 页脚给出 `索引缓存不可用` 提示。
- 编辑器不提供自动补全弹窗、语言服务器（LSP）、诊断/错误波浪线、重构、多光标、Hover 文档；CodeMirror 语言包仅用于解析与高亮。
- `.vue` 使用官方 `@codemirror/lang-vue`，支持 template/script/style 的高亮；不提供 Vue 组件级语义检查。`.mdx` 仅按基础 Markdown 解析，不单独解析 JSX。
- 保存只做“整文件内容 + 修改时间”的乐观并发校验；外部修改冲突时保留草稿并提示保存失败，不提供合并/覆盖界面，也不会自动重新载入磁盘内容。
- 不提供“保存并关闭”按钮；关闭确认框只有“取消”和“不保存并关闭”。不支持编辑二进制、非 UTF-8 或超过 2 MiB 的文件；1 MiB–2 MiB 文本以只关闭解析/折叠功能的大文件模式编辑，文件大小跨过大文件阈值后不会在当前编辑会话内动态降级。
- 没有语法高亮的主题设置项；语法色随 DSH 浅色/深色自动切换。

## 自动化测试

```powershell
npm test
```

- `test/manifest.test.mjs`：清单、版本/DSH 引擎、CodeMirror 仅作 devDependencies、零运行时依赖、发布文件、图标、元数据、单一外部 UI 依赖（`@deepseek-ai/dsh-client-ui-primitives/client`）、19 个构建分片存在性（含 `client.quickopen.js` / `client.search.js`）与 No-Monaco 约束。
- `test/host-tree.test.mjs`：真实临时工作区 + 假注册表；工作区解析/去重/兜底、单层懒加载、目录自然排序、忽略标记、2 MiB 上限、二进制/非法 UTF-8、路径穿越/符号链接、保存、修改时间冲突、UTF-8 大小限制、8 MiB 保存请求体上限，以及 `pathIndex` / `refreshPathIndex` HTTP 动作。
- `test/path-index.test.mjs`：真实文件系统 + 假注册表；字段精简、嵌套 `.gitignore` / 否定 / 锚定 / globstar、默认忽略目录、工具不存在自动降级、DSH 随附 ripgrep 实测、缓存先读与后台热更新、JSON 原子写入、局部增删改/忽略规则/上限与缓存同步、目录前缀 `renamePath` / `removePath` 与迁入忽略目录移除、单工作区与全局上限截断、缓存写入失败提示、预取省略路径数组、停用释放。
- `test/file-ops.test.mjs`：真实临时工作区；文件/目录名校验、多级文件新建、同名冲突、文件夹与嵌套重命名、非空/空目录检查、经中间目录符号链接的新建/重命名/删除拒绝、回收站注入删除、永久删除确认守卫、工作区根保护、DSH `desktopFiles` 显示请求、Electron shell 降级、Explorer 目标转义、手动外部编辑器校验与无 shell 启动、常见安装目录自动探测、`externalEditorInfo` 与 HTTP 动作映射。
- `test/search.test.mjs`：共享匹配/替换纯函数；真实临时工作区上的 Node 逐行流式引擎、嵌套 ignore、默认忽略目录、二进制与 2 MiB 跳过、大小写/整词/正则、工作区与 glob 过滤、结构化工作区/路径范围（含逗号目录名与自动补全末尾斜杠）、2000 条截断、Abort、非法查询；rg 候选缺失时继续尝试随附 rg 或 Node；超长行/超长匹配片段上限；前后瞻正则自动走 Node；随附 rg 与 Node 引擎逐事件对比（含 BOM 文件首行列坐标）；安全替换（单条校验、保留大小写、陈旧结果、`expectedMatches`、UTF-8 BOM 保留与 rg 坐标单条替换、`^` 锚定正则替换、原子写回无残留临时文件、越界/二进制/超大/缺失工作区）；`searchText` NDJSON 流、断开取消、流内错误事件与 `replaceSearch` HTTP 动作；`host-tree.test.mjs` 另验证普通保存保留 BOM。
- `test/client.test.mjs`：真实 `client.js` 控制器与静态 UI 快照；懒加载、文件标签状态、编辑器懒加载、首层/刷新缓存、标签关闭确认、草稿、保存中关闭保护、保存失败/冲突分类、模态焦点陷阱、DSH LocaleSnapshot 映射、MRU 持久化、路径索引缓存/轮询/热更新/首次构建加载态/缓存错误/预取与释放、`file:line` 与 `:line`、Quick Open 打开后编辑器焦点、QuickOpenPalette 的按需分片、40 ms 防抖、Top 50、高亮、MRU、键盘上下/回车/Esc/Tab 焦点循环、输入法组合保护、鼠标点击、行号提示、刷新索引与焦点归还；全局搜索控制器（打开标签本地缓冲、宿主跳过列表、默认搜索、过滤、取消与错误、忽略、单条/文件/全部替换确认与同步、单条替换后剩余匹配位置刷新与 2000 条重算截断、截断禁止单条/文件/全部替换、未知工作区报错）、搜索面板静态 UI（生效过滤摘要、结构化搜索范围标签与清除、警告显示、错误空态）、`Ctrl+Shift+F/H` 选中填充与聚焦、替换确认框模态焦点与执行中保持打开；文件树右键菜单（根/文件夹/文件差异化项、目标高亮不切换活动标签、F2/Delete/Shift+F10/菜单键、根保护、兜底菜单视口翻转与滚动关闭、右键与滚动事件接线）、内联新建/重命名（冲突与非法字符、多级路径、局部刷新、自动化打开、文件夹展开、保存中重命名保护、成功/取消后的焦点请求）、删除确认（非空/永久删除/未保存标签提示、取消保留、确认后关闭标签与父目录局部刷新、焦点恢复请求）、复制路径/文件管理器/外部编辑器设置与搜索定位、空路径可用性校验、局部刷新失败提示与文件提示 tone。
- `test/native-primitives.test.mjs`：以假的 `Menu` / `Modal` / 图标组渲染真实 `CodekitPanel`；验证原生 Menu 的上下文模式、锚点与菜单项（含 F2/Delete 快捷键和危险项）、原生图标取自 primitives、Modal 收到正文与 footer、设置输入框/保存按钮与删除确认按钮确实挂载，以及原生分支渲染时不挂载兜底组件。
- `test/quickopen.test.mjs`：执行真实构建产物 `client.quickopen.js`；验证子序列 `mlphp` / `cfg/main` / 驼峰 `gUF`、精确前缀与文件名/路径层级、路径更短优先、空输入 MRU 与有输入近期加权、`文件名:行号` / `:行号` 解析、Top-K 与稳定排序、高亮位置、分片异步检索与取消。
- `test/editor-runtime.test.mjs`：用与 DSH 相同的 `__ModuleLoader__.load` 注册/依赖/按需导入契约执行真实构建分片；验证共享 CodeMirror/Lezer 运行时、扩展名路由、懒加载去重、全部要求语言的真实解析无错误节点、Vue template/script/style、JSONC 注释、单 EditorView 生命周期、草稿/滚动/选区恢复、保存快照、失败保留、CRLF/LF 保留与行跳转（挂载前后及越界夹取）、搜索匹配临时高亮范围/选中/定时清除、`setText` 文档同步触发未保存状态，以及 `renameTab` 保持草稿/选区/挂载状态、按新路径重载语言扩展并在重命名后继续按新 id 回调未保存状态。

测试夹具位于 `test/.tmp/`（已忽略，不进入发布包，不会自动清理）。

## 包结构

```text
index.js                         宿主端出口
client.js                        浏览器半入口（UI/状态/文件树/右键菜单/Quick Open/全局搜索/标签编排，手写）
client.editor.js                 构建产物：共享 CodeMirror 6 运行时
client.quickopen.js              构建产物：按需加载的模糊匹配、MRU 与查询解析运行时
client.search.js                 构建产物：按需加载的匹配、替换与过滤纯函数
client.lang.*.js                 构建产物：16 个按扩展名懒加载的语言分片
src/host/                        宿主端文件树、路径索引、文件操作/回收站/外部编辑器、搜索/替换引擎、读取、保存与 HTTP 路由
src/client/editor/               编辑器运行时源码与语言入口
src/client/quickopen/            Quick Open 模糊打分器源码（构建为 client.quickopen.js）
src/client/search/               浏览器搜索纯函数入口（构建为 client.search.js）
scripts/build-client.mjs         esbuild 分包构建脚本
cordis.patch.yml                 插件行与默认忽略配置
locale/                          中英文插件元数据
icon.svg                         原创插件图标
THIRD_PARTY_NOTICES.md           随包分发的第三方 MIT 声明
LICENSE                          项目许可证：MIT + NO CLAUDE License 1.0（MITNC-1.0）
HANDOVER.md                      开发交接文档：环境、验证记录、设计约束、待办与验收清单
test/                            零依赖自动化测试
```

后续路线：可选的语言服务器与更完整的编辑体验。当前阶段不承诺这些能力。

## 许可证

本项目采用 **MIT + NO CLAUDE License 1.0（MITNC-1.0）**，完整条款见 [LICENSE](LICENSE)。它在 MIT 风格许可的基础上明确排除 Anthropic, PBC 及其关联方和由其运营的抓取、训练、评估、产品或服务；因此本项目属于 **source-available**，并非 OSI 认定的开源许可证。第三方构建依赖仍按其自身 MIT 条款分发，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
