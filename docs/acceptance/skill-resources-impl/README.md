# Skill、扩展与 MCP 整体验收

2026-12-05 · Windows · `feat/skill-mcp-resources` · 基线 `dee4968` 加原工作树改动及本次最小修复。未切换分支、提交、暂存或重置。

## 验收条件

Node 24.14.0、Electron 45.5.0、Pi 1.5.2。进程使用临时 `MIKU_HOME`、`HOME`／Windows 用户目录变量、AppData 与 Electron userData。运行 `tests/model-fixture.ts` 的本地假模型、stdio MCP 和本地 Pi 包/安装器夹具。唯一真实网络来源为 anthropics/skills 官方仓库固定提交 `6e83444ffacecd38b93d1be8381967de84a427f6`。只复制 Skill 目录，未运行导入内容中的脚本。没有使用真实模型凭据。驱动脚本仅留在临时目录。

Electron 走真实应用窗口、preload、HTTP/SSE 和 Pi 工作流。点击、Tab、Enter、Esc 经 Chromium 输入事件。截图尺寸是渲染器捕获的实际像素。900×650 使用测试驱动临时降低窗口下限，产品下限仍是 960×540。中断套件用独立 SQLite 预置部分已写入的 `applying`／`reverting`，继续操作走真实界面与后端，未把预置称为真实杀进程。

## 命令与 TUI

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| `npm run check` | 通过 | TypeScript、45 个源文件的模块边界、35 个文件的桌面分层。 |
| `npm run build` | 通过 | `tsc -p tsconfig.json`。 |
| `npm run test:all` | 通过 | 134 通过、0 失败、0 跳过。 |
| `npm run desktop:check` | 通过 | 假模型接收桌面选择，原 worker 在同目录写入 `first` 后更新为 `second`。 |
| `npm run desktop:check -- --pomodoro` | 通过 | 开始、倒计时、暂停、继续、结束。 |
| TUI | 通过 | 真实 Pi TUI 渲染器与虚拟终端键盘走 HTTP。`/resources` 显示 Skill、Pi 包、已停用 MCP；`/help` 实际显示 `/mcp`。既有 `user can request review, inspect the actual skill diff, return to approve, and undo from the TUI` 也通过。 |

## 后端 §3.1 逐条

| 验收项 | 结果与证据 |
| --- | --- |
| 坏共享扩展隔离 | 通过。 `shared bad factories are isolated for companion and old/new workers, with a truthful reload and linked notice` 验证假模型主会话、旧 worker 和新 worker 正常返回，项目坏扩展仍失败，通知不带栈，清单失败项可复原。桌面另验证正常回复和「去查看」。 |
| 登记前检查 | 部分失败。 `resource add uses Pi discovery, imports independent skills and leaves directories untouched on rejection` 验证空目录、市场根、非代码文件不登记，Skill 拷贝后不成为包。有效本地 Pi 包登记，下载的空 npm 包夹具经 HTTP 添加后实际清理且不登记。**结构正确但 factory 抛错的包实际会先登记**，首轮加载后隔离，不满足 §3.1 验收文字「都不会被登记」，但符合 §6 明定不试加载和 README 的口径，未改。 |
| 错误能操作 | 通过。 `package failures distinguish missing tools, versions, network and settings without echoing raw output` 覆盖缺 npm、缺 Git、无该版本、网络失败、settings 路径及解析原因，不返回配置原文；桌面无效路径显示中文提示。 |
| 不丢原生写入 | 通过。 `background install persists fresh settings, exposes one row, and protects in-use npm packages` 在慢安装时手工写入另一个包与设置字段，结束后都保留。未另跑真实 `pi install` 并发。 |
| 在用包不删 | 通过。同一测试断言 npm 卸载拒绝含「结束后再移除」，本地仅取消登记且进行中回合不受影响。另对预登记 Git 来源和受控运行中的 worker 发出原始 HTTP 移除请求，得到 400 `{error}` 及同一句提示，未联网卸载。 |
| 项目 MCP 变更生效 | 通过。 `current loader catalog and project MCP fingerprint follow reloads without losing Pi history` 改项目 `.pi/mcp.json` 后下轮重建运行时，旧 Pi ref 和对话保留。 |
| 候选不改别人的 Skill | 通过。 `external and package skills stay read-only; candidate metadata and full diff are independent of reply text` 可读包内与外部文件，写入被拒。`a previously staged external candidate still cannot write outside the shared Skill library` 覆盖旧候选。项目路径同样不在共享目录。 |
| Skill 目录同步 | 通过。 `current loader catalog and project MCP fingerprint follow reloads without losing Pi history` 中，`/reload` 前系统提示无新 Skill 且 `skill_view` 找不到；之后两者同时可见。 |
| 名称一致 | 通过。 `external and package skills stay read-only…` 拒绝新建目录名和 frontmatter 不符、编辑为空或非法、且未生成候选。 |
| 复盘状态如实 | 通过。 `scan rejection is reported in review result even when the model gives a plain final reply`，结果不是「没有新候选」，正式文件未写。 |
| 重载回执如实 | 通过。 `shared bad factories are isolated…` 中 `/reload` 返回失败扩展名，不宣称重建成功。 |
| 关注点不被吞 | 通过。 `a focus registered during a failed review queues the next review without rerunning the source`，失败后追加关注点入队，不重跑原任务。 |
| 扫描不挂死 | 通过。 `a hung Hermes scanner times out before a candidate or file is written`，挂起的扫描夹具超时并给出原因，无候选或正式文件。 |

## §3.2、§3.3 与附录契约

| 项目 | 判定与实际证据 |
| --- | --- |
| 资源清单与字段 | 附录通过。认证 `GET /resources` 精确外层 `{directory,mcpConfig,packages,items}`。`ResourceItem` 核对 `id,kind,name,summary?,status,error?,source,editable?,path?,contents?`，三类和五态一致。Skill 名称及用途来自 Pi `loadSkills`，包只汇总 `contents:{skills,prompts,extensions}`，包内 Skill 不重复成行。MCP 来自配置；运行时失败按扩展路径保存在内存。 `resources.test.ts` 与补充 HTTP 校验。§3.2 正文要求行内 `scope`，附录不定义、响应也不带；按正文判失败，未扩接口。 |
| 稳定 ID / 详情 | 通过。分别断言 `skill:<SKILL.md绝对路径>`、`package:<来源>`、`mcp:<名称>`；`GET /resources/<encodeURIComponent(id)>` 返回单项，Skill 额外返回逐字相等的 `body`，缺项返回 400 `{error}`。 |
| 添加来源和兼容矩阵 | 通过。 `POST /resources {action:'add',source}` 成功时本地 Skill（目录、文件）／GitHub／MCP 是 200 `{message}`；包是 202 `{message:'正在安装…'}`，坏输入立即 400 `{error}` 或后台失败行。真实 GitHub PDF（桌面）、XLSX 和 brand-guidelines（HTTP）含许可证，仅拷贝指定目录。 `GitHub tree links import only the pinned skill directory from a sparse local Git fixture` 再核对没有无关文件。中文和空格路径、本地 Pi 包、空目录、市场根、裸 npm 名均有覆盖。不转换 plugin。 |
| MCP 三种 JSON、按需检查 | 通过。 `MCP JSON aliases, state changes and native check expose no arguments or credentials` 覆盖 `mcpServers`、`servers`、裸映射、同名冲突和不支持的输入变量、TOML、旧 SSE；好坏混合 stdio 和本地 HTTP 检查。 `{action:'check',id}` 为 200 `{status:'connected'\|'failed'\|'disabled',tools:string[],error?:string}` ，探测复用 Pi 原生 `mcp list --json`，不回传参数、env、headers 或查询凭据。 |
| 变更动作 / 旧入口 | 通过。 `{action:'remove',id}`、MCP `{action:'enable'\|'disable',id}` 均核对 200 `{message}`，`enabled` 写入共用配置。外部 Skill 移除只停用，源文件保留。旧 `{action:'install'\|'remove',source}` 保留资源对象和 `message`，CLI/TUI 兼容。 |
| 后台安装 | 通过。 `background install persists fresh settings…` 与 `resource and skill invalidations share SSE sequence, follow persistence, and carry no payload` 覆盖 202、同源返回「已在安装」、一行、只运行一次、断线重开、成功登记、失败可移除。补充 HTTP 关闭重启后失败行消失、未污染登记。桌面 5 秒和 65 秒独立夹具跨页面／重开。 |
| 资源和做法事件 | 通过。 `resource and skill invalidations share SSE sequence, follow persistence, and carry no payload` 精确断言 `{type:'resources'\|'skills',seq,sessionId}` 三个键，`sessionId` 是主 Agent，`seq` 共序递增，事件后 GET 能读到已持久化候选及状态。桌面打开面板时，HTTP 首次查到已落库候选后约 49 ms 可见候选行和待确认点（40 ms 级轮询测量）。 |
| 理由、摘要、全文 diff、复盘结果 | 通过。 `GET /skills` 的 `title`（缺省名）、`summary?`、`rationale?` 源自正式候选资料，不依赖假模型尾回复；`GET /skills/<id>/diff` 保留未改动行，增删照标。 `external and package skills stay read-only…`、`scan rejection is reported…`、`Hermes ordered operations, fresh reads, persistent diff/approval/undo, script checks and file conflicts`。复盘未产生候选且有错误时返回「未能提交改动：原因」。 |
| 空闲时只交给她一次 | 通过（提交行为）。 `idle outreach offers a candidate once across turns and backend restarts` 验证首轮含 id 与摘要、多次机会及后台重启不会再交；窗口重开不创建另一个后台候选。模型是否合宜提起未验证。 |
| 运行提醒与内部链接 | 通过。 `shared bad factories are isolated…` 精确断言 `{level:'warning',text:'扩展「fault.mjs」加载失败，已跳过',link:'miku:settings/resources'}`，普通诊断仍保留。两条协议链接由 companion 指引，Electron 实际接管 `miku:skill/<id>`、`miku:settings/resources`，未交系统。 |

## 桌面证据

| 范围 | 判定与截图 |
| --- | --- |
| 设置空状态、本地与 GitHub Skill | 通过。 [空状态](01-empty-1280.png)、[正文与打开按钮](02-skill-body-1280.png)、[正式 PDF 导入回执](04-github-pdf-1280.png)。点击「用编辑器打开」经过真实 preload/IPC 到 `shell.openPath`，路径为临时 Skill 文件；驱动拦截系统应用唤起，真实默认编辑器显示和编辑未验证。 |
| Pi 包、输入错误、两种 MCP JSON | 通过。 [包内容](05-package-contents-1280.png) 同时列 Skill、prompt、扩展及运行权限提示；[中文错误](06-error-source-1280.png)；两种 MCP JSON 添加成功。 |
| MCP 检查、停用／启用、移除 | 通过。 [连接和工具](07-mcp-check-1280.png)、[首次确认](08-mcp-remove-confirm-1280.png)、[外部 Skill 不删文件](09-external-remove-1280.png)。核对第二次点击才移除、外部文件仍存在。 |
| 安装过程与失败 | 通过。 [安装中重开](10-background-install-1280.png)、[5 秒结束](10b-background-finished-1280.png)、[后台失败](11-install-failed-1280.png)、[65 秒安装中重开](22a-65s-reopen-installing-1280.png)、[完成时仍停在关于页](22b-65s-about-stays-open-1280.png)、[返回后显示最终清单](22-background-completed-1280.png)。每个来源各启动一次，无 60 秒前端请求超时。 |
| 坏扩展仍完成对话 | 通过。 [带键盘焦点的系统提醒](23-shared-extension-warning-1280.png)、[包加载失败](24-shared-extension-failed-1280.png)。 |
| 做法从复盘到续办 | 通过。 [复盘与候选清单](12-review-list-1280.png)、[说明／来源／正文与动作](13-candidate-detail-1280.png)、[检查结果](13b-candidate-checks-1280.png)、[来源任务](14-source-task-1280.png)、[冲突](15-conflict-1280.png)、[启用后可恢复](16-approved-1280.png)、[继续启用](17-resume-apply-1280.png)、[继续恢复](18-resume-undo-1280.png)。执行「用这个」「先不用」「恢复原来的」，冲突时源文件不变。 |
| 聊天候选链接 | 通过。 [假模型回复里的链接](14b-chat-candidate-link-1280.png) 由 Tab/Enter 打开正确详情，返回落在候选列表。 |
| 键盘与滚动 | 通过所抽测路径。Tab 焦点环、Esc 从详情返回原来一行，再按 Esc 关闭设置；候选列表收到 SSE 后仍停在原行，滚动前后均为 436.8 CSS px；详情里的来源按钮也保留焦点。[键盘焦点](03-keyboard-focus-1280.png)、[详情实时刷新后焦点](25-detail-live-focus-1280.png)。 |
| 溢出与文字对比度 | 960×540/125%、900×650（测试下限）、1600×900 的列表/面板与长路径、五文件 400 多行 diff 未横向溢出。 [窄列表](19-narrow-list-960.png)、[窄 diff](20-narrow-diff-960.png)、[900 像素宽](21-narrow-diff-900-test-override.png)、[宽窗口](21b-wide-diff-1600.png)、[窄资源详情](26-narrow-resource-960.png)。抽测实际底色下，正文 9.66:1、来源链接 5.73:1、增行正文 5.30:1、增行行号 5.01:1、小字最低 4.51:1。F3 的「首屏能看到影响范围」未完全达到，只显示首个文件和按钮，没有五个改动文件的总览。 |

## 最小修复

| 文件 | 复现原因 | 复验 |
| --- | --- | --- |
| `src/harness/resources.ts` | Windows Electron 后台稀疏检出后，同步删除临时目录报 `EPERM`，Skill 已复制却返回 400；同步重试仍复现。改用带重试的异步目录清理。 | 官方 PDF 实际请求成功，回执 200、目录含许可证、无残留检出目录。截图 04。 |
| `desktop/preload.cjs` | Electron 把后台中文错误包装为英文 IPC 前缀，界面直接显示。只在已有请求桥去掉前缀。 | 不存在的本地路径在截图 06 直接显示中文，后台 stderr 仍保留。 |
| `web/ui/resources.js` | 后台失败行已出现，输入框仍显示「正在安装…」。让行成为安装状态唯一来源。 | 失败行存在且顶部不再显示安装中，5 秒／65 秒转最终状态。截图 10–11、22。 |
| `web/ui/chat.js`、`web/ui/markdown.js`、`web/style.css` | 紧凑聊天先选普通气泡，最新的系统提醒虽已在 DOM 里却不可见；两个内部链接没有原生键盘激活。只让本回合最新系统提示占用紧凑显示，并使现有内部链接可聚焦。 | 截图 14b、23–24，Tab／Enter 分别打开做法与资源；本轮正常完成。 |
| `web/style.css` | 浅纸上的来源和正常资源名实测低于 4.5:1；diff 行号叠底后也偏低。仅调这些前景色。 | 复验从 Electron 样式读取并按实际底色计算。 |
| `web/ui/panel.js` | 候选详情收到另一候选引发的 `skills` SSE 后替换 DOM，来源按钮上的焦点掉到 `BODY`。用已有重绘逻辑定位并恢复原控件。 | 对另一候选发真实拒绝请求，确认详情重新渲染后焦点仍在来源按钮，且保留可见焦点环。截图 25。 |

## 留下的取舍与未验证项

1. 结构有效但坏 factory 先登记，下轮才标错。要安装前识别必须执行代码或引入试加载，故不动。方案 §3.1 的文字已随后统一。
2. ~~多文件候选首屏无影响范围总览~~：验收后已修正，首屏列出改动文件与检查结果（截图 13 已更新）。
3. 紧凑模式只放一条最新内容，看到系统提醒时要展开聊天才能同时查看本轮回复。这是现有紧凑模式规则，不新增第二条常驻消息。
4. 范围字段以附录为准（方案 §3.2 文字已对齐），「添加」在列表上方而非 §4 文字所述页底，「她的理由」与正文的「她的说明」不同。均不为此改产品取舍。
5. 真实付费模型的候选质量、已有 Skill 的修订倾向、零候选率、提及措辞与时机、真实模型默认 codemode 工具发现未验证。官方 MCP npm 可执行包、OAuth、远程 MCP、企业代理、非 Windows、读屏和强制颜色未验证。真实 Windows 默认编辑器唤起未验证。
