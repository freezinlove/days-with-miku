# 审计 D｜Days with Miku 前端资源与做法体验

审计日期：2026-12-04（Asia/Taipei）。代码：`dee4968`，使用既有 `dist/`、Electron 45.5.0、Pi 1.5.2、Windows Node 24.14.0。范围是桌面和 TUI 的 Skill、Pi 包/扩展、MCP、候选与复盘。**结论：做法的确认、拒绝、撤回已有可靠底座，Pi 原生资源也能接入。桌面资源管理仍是开发者入口，还没有达到普通用户可独立完成、自助排障的产品级体验。**

最优先的实际阻断不是缺一个市场。把 Anthropic 官方 `brand-guidelines` 的普通 Skill 文件夹粘贴到「安装扩展」，界面显示「已安装」，下一轮主对话却因共享扩展加载失败。移除错误登记，把相同 `SKILL.md` 放入正确的隔离 `pi/skills/brand-guidelines/`，原生 `/skill:brand-guidelines` 即恢复，假模型收到正文。**源格式本身兼容，失败的是导入分类、就绪状态和恢复引导。** [安装成功假象](run-stress-2/shots/S01-official-skill-local-install-1600-native125.png) · [下一轮失败](run-stress-2/shots/S01b-official-skill-failed-conversation-native125.png) · [机器记录](run-stress-2/observations.json)。

## 1. 已完成的验证与口径

- 按要求读过 AGENTS、README 指定两节、开发实施指南、设计第 8 章与 11.3/11.7、12.5、Skill 对照审计、桌面体验评审、设计 HTML 与图像参考，以及安装版 Pi 的 packages / skills / extensions / mcp / settings / sdk 对应章节。设计稿的关键参照是「一句她的解释 → 来自哪次工作 → 正文里标新增」，而非先给技术 diff 或整面组件目录。
- 桌面走实际主进程、preload、HTTP/SSE、真实房间、候选 SQLite 和 Pi 子进程，通过 `webContents.executeJavaScript` 与 `capturePage` 采集。主证据是 `run-desktopnative-1`（内容区精确 1600×900 / 960×540，Electron 设备缩放强制 125%，页面缩放 100%，对应 PNG 2000×1125 / 1200×675，退出 0）。`run-desktop-3` 是宿主原有 200% DPI 下的页面 100% / 125% 对照，退出 0。不要把前者继承的 `01/04…100` 文件名当成原生 100%，以每张截图 JSON 元数据为准。
- `run-stress-2`（退出 0）是同一真实桌面/IPC 的定时故障注入。只对两个本地 fixture 的 Pi 安装入口加延时，之后仍调用原生安装，非真实网络测速。该轮还测试来自 Anthropic 官方仓库的单个实际 Markdown Skill，以及安装版 Pi 的本地 MCP CLI。没有执行下载项目的脚本。
- TUI 用 Windows ConPTY 驱动真正的 `dist/cli.js tui`（112×32），不是 `--plain`。`run-tui-3` 是基线，`run-tui-6` 可靠地补到启用和安装/移除落盘，重启后另开目录补跑候选决策。ConPTY 文本是终端增量去控制码后的记录，不是静态屏幕截图。单次匹配不作成功依据，与后台状态、文件或模型夹具回执交叉核对。
- 环境只使用本工作目录的新 `MIKU_HOME`、Electron profile、HOME/USERPROFILE、AppData、临时区，脱离真实凭据。未构建 `dist/`，未改跟踪文件或现有 Git 配置，未提交、reset 或停用其他审计会话。断电前先期失败/中断轮次不计为通过，未复用旧 PID/锁记录。所有模型均为 `127.0.0.1` 的假 OpenAI SSE，夹具只记录必要布尔值。
- **需真实模型验证**：主动提及的时机和自然度、相关性和不打扰、复盘好坏与零产出判断、启用后自己发现和复用、多轮收益。此前 12-02 项目评审的真实模型案例仅作历史参照。**未验证**：真实付费模型、真实 GitHub 登录/授权、外部 HTTP MCP 及 OAuth、npm registry 或远程 Git 安装全链、其他 OS、屏幕阅读器、所有扩展 UI 类型和 DB 中断态的真实故障注入。没有以缺测推导「通过」或「不支持」。

证据入口：[桌面旅程拼图](run-desktopnative-1/journeys.jpg) · [布局/冲突拼图](run-desktopnative-1/scale-and-conflict.jpg) · [原生缩放截图与 DOM 数据](run-desktopnative-1/observations.json) · [页面缩放对照](run-desktop-3/observations.json) · [安装与 MCP 压力数据](run-stress-2/observations.json) · [TUI 命令走查](run-tui-3/tui-steps.json) · [TUI 补测状态](run-tui-6/observations.json)。

## 2. 桌面用户旅程

点击数从房间或上一列注明的当前面起算，不计粘贴、输入、外部下载或翻页。脚本通过产品的真实按钮、按键及桥接验证。并非人工受试者的用时或满意度测试。

| 旅程 | 实际路径和点击数 | 可完成性、反馈与产品观感 | 截图 |
| --- | --- | --- | --- |
| ① 安装网上看到的 Skill | 齿轮 → 扩展 → 粘贴来源 → 安装，**3 击**。无文件选择/类型帮助。真正的本地 Pi 包目录实测可登记，普通 Skill 文件夹走同一路径则被误当扩展 | 普通 Skill **不能安全地从 UI 完成**。官方 `brand-guidelines` 显示「已安装」，随后下一轮失败。安全替代是数据页「打开文件夹」或外部文件管理器，将完整文件夹放进 `pi/skills/`，旧会话按需 `/reload` 。正确放置后用原生 `/skill:brand-guidelines` 实测读到正文。占位文案称「npm 包名或 Git 地址」，输入无前缀测试名却报本地路径不存在。安装页有瞬时文案，无可靠进度跟踪 | [空设置](run-desktopnative-1/shots/05-extensions-empty-1600-125.png) · [裸包名错误](run-desktopnative-1/shots/06-bare-npm-error-1600-125.png) · [官方 Skill 失败](run-stress-2/shots/S01b-official-skill-failed-conversation-native125.png) |
| ② 添加 MCP | 齿轮 → 扩展，**2 击到达但无入口**，无法给出成功点击数。可切到数据页外打开文件夹 | 必须用隔离 `mcp.json` 或 Pi CLI。实测写入 3 个 stdio 条目，成功服务器的直出工具进入假模型工具清单。另用 Pi `mcp add … -- …` 增加第 4 个、list 显示、remove 后文件不再有该条目。没有装真实 GitHub 服务，不需登录。UI 未呈现测试、授权或错误修复 | [扩展页](run-desktopnative-1/shots/08-registered-and-missing-1600-125.png) · [数据页](run-desktopnative-1/shots/27-data-only-960-125.png) |
| ③ 看装了什么、能力与故障 | 齿轮 → 扩展，**2 击** | 可看 Pi 包来源及「已安装 / 未安装完成」，看不到包内 Skill/工具、版本、权限范围、运行就绪或错误详情。缺路径条目是注入的「已登记但不存在」fixture，不等于实测远程安装失败。MCP 的 connected / failed / disabled 在 TUI/Pi 可辨，桌面这页看不到。做法的「已启用」不是 Skill 库 | [宽窗口](run-desktopnative-1/shots/08-registered-and-missing-1600-125.png) · [窄窗口](run-desktopnative-1/shots/09-registered-and-missing-960-125.png) |
| ④ 移除 | 齿轮 → 扩展 → 行内移除，**3 击**，在扩展页 **1 击** | 本地包与缺失登记均可移除。无确认、结果语义或影响说明，来源从列表消失。本地引用移除后源文件仍在，非删除原文件。MCP 无桌面移除，Pi CLI 实测可移除。非包 Skill 无桌面删除。快路径安静，但无法判断移除了什么或运行中会话何时生效 | [移除后](run-desktopnative-1/shots/10-removed-960-125.png) |
| ⑤ 她整理出新做法 | 候选入库时小点没立即变。用户追问才有夹具安排的聊天说明，无可点入口。做法 → 行 → 用这个／先不用，**3 击**。已启用后重新打开条目 → 恢复原来的，再 **2 击**（已在列表） | 可桌面启用、拒绝和撤回。启用实际写文件，撤回新建候选实际移除文件，冲突启用拒写，拒绝后人工文本保留。单一纸面、动词贴近产品。说明是 `create …`，没有来源、完整正文或检查，冲突只能看到警告与失败，聊天不直达对应提案 | [已入库无点](run-desktopnative-1/shots/12-new-candidate-no-dot-1600-125.png) · [聊天无链接](run-desktopnative-1/shots/13-chat-announces-no-link-1600-125.png) · [单个列表](run-desktopnative-1/shots/14-one-candidate-1600-125.png) · [详情](run-desktopnative-1/shots/16-one-diff-960-125.png) · [恢复后](run-desktopnative-1/shots/19-reverted-list-1600-125.png) |
| ⑥ 让她复盘某次工作 | 输入「请复盘‘导出核对样例’，重点看表头校验」并 **1 击发送**。或者任务 → 任务行，**2 击看结果**，没有复盘按钮。TUI 有 `/refine` 选择来源 | 不需命令行才能发起，但由模型理解并调 `skill_review`。本次夹具调对了原任务、关注点到达后台、产生一条候选。她回复「我会复盘」，桌面没有确定性的排队/运行/完成/零产出进度，也无从做法详情回到来源。不代表真实模型一定理解 | [任务页](run-desktopnative-1/shots/11-source-task-1600-125.png) · [发起复盘回执](run-desktopnative-1/shots/12-new-candidate-no-dot-1600-125.png) |
| ⑦ 查看完整已启用 Skill、编辑或删除 | 做法 → 已启用行，**2 击**，只到那一次差异。齿轮 → 数据 → 打开文件夹，**3 击**到系统文件夹 | 没有 Skill 库、正文页或手动编辑/删除。对全新候选，差异碰巧含整个新 `SKILL.md`，不能等同所有已启用技能的当前全文。手动落在 `pi/skills` 的独立条目不在两页。需外部编辑器/文件管理器，包内 Skill 应说明归属，避免更新覆写。本次实测了手工放置并加载，未端到端演练手工编辑及手工删除后的重载 | [已启用差异](run-desktopnative-1/shots/18-applied-no-full-body-1600-125.png) · [只有数据目录入口](run-desktopnative-1/shots/27-data-only-960-125.png) |

补充正例：本地 Pi 扩展发出确认，桌面在左侧主输入上方显示独立的系统区，点击确定后待答复消失，不另开工作会话。该交互值得复用在真实权限/认证请求上。只实测确认，不把选择、输入、编辑、取消和超时都标成通过。[确认截图](run-desktopnative-1/shots/29-extension-confirm-in-chat-960-125.png)。

## 3. 问题清单与可验收修法

### D01｜P0｜普通 Skill 安装呈现成功，下一轮主对话失败

**现象与复现**：下载官方 `brand-guidelines/SKILL.md` 的本文，在桌面扩展页填所在文件夹的绝对路径；条目显示「已安装」。发送 `/skill:brand-guidelines`，该轮在模型调用前因 `Failed to load extension … Cannot find module` 失败。移除该登记，将同一文件放进 `pi/skills/brand-guidelines/`，再发原生命令成功，假模型看到 `Anthropic Brand Styling` 正文。共享资源使故障可能波及其他使用该加载器的会话，**实际本轮复现的是主对话**。位置 `web/ui/settings.js:30–34,65–70`、`src/harness/resources.ts:39–55`、Pi `dist/core/package-manager.js:1192–1209`、`src/harness/pi.ts:275–281`。证据 [登记假成功](run-stress-2/shots/S01-official-skill-local-install-1600-native125.png) · [会话失败](run-stress-2/shots/S01b-official-skill-failed-conversation-native125.png)。

**建议**：先区分「普通 Skill」「Pi 包」「本地扩展」再写配置。用 Pi 资源发现做预检，只有普通 `SKILL.md` 的目录严禁写进 `packages`。无法加载不叫已安装就绪。已有错误登记给「移除登记／按 Skill 导入」的修复动作，主对话只给一行系统提示和恢复入口，技术栈按需查看。不要靠静默吞掉扩展初始化错误。

**验收**：用一个真实官方 Markdown、一个缺失路径、一个损坏扩展与一个合法 Pi 包测试。普通 Skill 从「导入 Skill」落在 Skill 库，从「Pi 包」入口粘贴得到无写入的纠正。无论成功或失败，未经用户确认不得改写外部源文件或信任设置。重开窗口后发普通消息和 `/skill:…`，不会因错误登记阻断会话。

### D02｜P1｜MCP 的添加、管理和诊断全在桌面之外

**现象与复现**：三个 stdio 条目日志上可区分可用、失败、停用，桌面设置无入口。`GET /resources` 只有 `mcpConfig` 文件路径，没有服务器观测，前端也不显示路径。在 TUI `/mcp` 或 Pi CLI 有纯文字结果，正常模型轮工具声明中也见到成功服务器。位置 `web/ui/settings.js:6,30–34,49–53`、`src/harness/resources.ts:6–10,39–42`、`src/server.ts:93–100`。[设置截图](run-desktopnative-1/shots/09-registered-and-missing-960-125.png) · [TUI 状态](run-tui-3/T02-mcp.txt) · [Pi CLI 增删](run-stress-2/observations.json)。

**建议**：「工具与扩展 → MCP」复用 Pi 已有配置与诊断能力。新增 URL 或本机命令，进阶支持导入 `mcpServers` 片段。明确区分已保存、正在检测、已连通、需登录、连接失败、已停用、尚未测试，并显示作用范围、最近检测、工具清单与下一步。连接用哪一个会话探测应写清楚，不能把通用配置状态冒充所有运行时状态。保留 `打开配置` 专家出口，不另建 MCP 客户端。

**验收**：在桌面可添加两种 transport、测试、看工具、停用、重测和移除。fixture 覆盖成功、断连、坏 JSON、需授权、停用，错误到行/服务器且不会显示密钥。原始 Pi 兼容配置与 CLI 结果互通，加载或移除不强断活跃运行。浏览页面不应启动未确认的程序或授权。

### D03｜P1｜「安装扩展」把来源路径、已登记与实际可用混为一谈

**现象与复现**：本地兼容包、Skill 文件夹、缺路径登记均在同一列表；可见信息只有来源字符串和二元标签。输入框说接受 npm 包名，但裸测试名被当本地路径。用户既不知道要填 `npm:`，也看不到包包含的 Skill/扩展、作用范围以及失败原因。位置 `web/ui/settings.js:30–34`、`src/harness/resources.ts:39–55`、Pi `dist/core/package-manager.js:1295–1315`。[错误截图](run-desktopnative-1/shots/06-bare-npm-error-1600-125.png) · [混合列表](run-desktopnative-1/shots/08-registered-and-missing-1600-125.png)。

**建议**：安装单页先选来源类型（本地文件/目录、npm、Git），从 Pi 现有元数据读取实际资源类型和内容，预览「会装哪些／从何处／作用范围」。插入示例或安全规范化裸 npm 名；普通网页、包仓库、Skill ZIP 若尚不支持，明确引导，别猜。以「未检查」「可用」「有加载警告」「未完成」替代单一存在判断。区分运行代码的 Pi 扩展和仅可被按需读取的 Skill。

**验收**：粘贴裸名、本地目录、有效 `npm:…`、Git 贴文地址及缺失目录；各自明确指向正确动作或解释，安装失败不报可用。无需切换终端即可回答「它增加了哪些技能或工具」「哪个坏了」「后续会在哪里生效」。真实远程安装仍须以允许的测试来源另验。

### D04｜P1｜耗时安装可重复提交、跳回标签，超时后状态与事实分离

**现象与复现**：用 4.6 秒注入等待，页面立即显示「正在安装…」，输入和安装按钮仍可交互；再点一次以 IPC 错误覆盖原进度。切到「关于」，首个安装返回时被强制送回扩展。65 秒注入中，约 60.0 秒 IPC 报 timeout，约 65.0 秒后台仍登记包，UI 持续显示超时。损坏 settings 错误有 IPC 前缀、没有查看配置或重试。位置 `web/ui/settings.js:15–22,59–78`、`desktop/main.js:103–106`、`desktop/preload.cjs:10–12`、`src/harness/resources.ts:45–58`。[等待与重复点击](run-stress-2/shots/S03-slow-install-double-submit-native125.png) · [晚返回切页](run-stress-2/shots/S04-late-reopens-extension-native125.png) · [后台成功后仍超时](run-stress-2/shots/S06-backend-installed-ui-stale-native125.png) · [坏配置](run-desktopnative-1/shots/28-extensions-config-error-960-125.png)。

**建议**：作用域明确的 pending 控件与状态公告。后端状态不确定时说「结果尚未确认」并查已有操作结果或重新读取登记，不自动重试副作用。尽可能利用 Pi 的开始/完成/错误事件。成功和失败在资源页行内可回查，不劫持当前标签。让晚回包不能更新已离开的面；候选列表和详情的迟到回包风险仅静态发现，尚未做单独延迟复现（`web/ui/skills.js:12–21,52–67`）。对真实错误提供下一步并折叠日志。

**验收**：合成 5 秒、65 秒、失败、断线和快速切页。用户立即得到状态，单操作不能重复提交，在另一个标签不被拉回，重开或恢复后看到最终事实。确认只有一次安装执行。坏 JSON 显示具体文件与打开方式，避免暴露原请求/凭据。

### D05｜P1｜候选出现后「做法」小点和她的对话不构成同一旅程

**现象与复现**：新候选已入库且复盘 returned，未刷新窗口时做法按钮无点；重载后存在待审时出现小点。打开列表能读到条目，但通知不能定位到具体候选。聊天中的「我整理了一个新做法」是审计脚本在用户追问时安排的真实渲染路径，非实际空闲主动通知。静态定位小点只在启动、处理动作或 5 分钟轮询刷新，候选持久状态无对应前端事件；通用空闲聊天存在，未发现会消费本次候选的专用通知分支。位置 `web/app/main.js:62–76,151–155`、`web/ui/chat.js:45–61,117–121`、`src/work/index.ts:143–158,768–771,915–926`。[候选已返回无点](run-desktopnative-1/shots/12-new-candidate-no-dot-1600-125.png) · [聊天无直达](run-desktopnative-1/shots/13-chat-announces-no-link-1600-125.png)。

**建议**：候选持久化后给状态更新通知，打开做法也主动校正小点。空闲且确有值得提的改进，由她在一条话里挂一个内联「看看这个做法」引用，打开现有右侧面板。普通候选可静默；合并一批、同候选去重、重连不重复、拒绝不追问。不增加常驻数字、全屏弹窗、速度竞赛或第二条会话。

**验收**：窗口停留在其他面或候选列表时注入一条已提交候选，约定本机联通 ≤1 秒更新，不抢焦点。点击聊天文字准确打开具体候选，Esc 回到触发点，最后待审处理后小点消失。SSE 重连、重开、普通闲聊、重复复盘、零候选、高优先任务执行中均不重复打扰。主动时机、措辞和取舍另需真实模型验证。

### D06｜P1｜候选缺少用户判断所需的理由、来源、正文和范围

**现象与复现**：一条真实假模型复盘的候选，详情和列表理由是 `create fixture-reviewed-export`。服务器响应已有 `sources` 和 `checks`，桌面没显示。详情默认为路径加 diff，既没有「来自那次工作」，也不能显示更新后完整方法、覆盖范围及实际检查。在 `src/skills/index.ts:185–187`，技术动作串本来就是 `reason` 的来源，前端光换字体没用。其余位置 `web/ui/skills.js:13–17,27–45,51–58`、`src/skills/candidates.ts:76–93`。[一项候选](run-desktopnative-1/shots/17-one-diff-1600-125.png) · [已启用仍是差异](run-desktopnative-1/shots/18-applied-no-full-body-1600-125.png)。

**建议**：将保真的技术摘要与面向用户的一句话分开。用已有名称/描述、文件改动、来源任务与真实检查组成默认解释。若有她的理由，保持同一条语音归属，不能把技术动作当她说的话。默认正文、来源和影响范围，实际差异/完整路径/日志通过页内文字链接展开。没有检查结果时明确「尚未验证」。

**验收**：对新增、局部补丁、共享/项目技能各一例，审阅前能读到本次改什么、来自哪里、触及哪些文件/作用范围、做过什么检查。支持回来源返回原阅读点。至少一例局部改动能看到未变动正文。对比 E2E 断言无新增审批字段或凭空编造验证结果。

### D07｜P1｜冲突写保护有效，但桌面没有恢复闭环

**现象与复现**：先改 fixture 文件，再打开原先候选。画面提示「确认前请先看看当前内容」，却根本无当前内容入口，「用这个」仍可点。点后后台正确拒写，界面显示 IPC 前缀和绝对路径。接口有一条依据 vs 当前差异，但 UI 只检测 `conflicts.length`；保留的人工改动在拒绝后仍在。额外注入一条持久 `applying`，服务器有 25 条，UI 只显示 24 条；`reverting` 同因分组遗漏属于静态问题，未实际模拟。位置 `web/ui/skills.js:6,13–17,52–65`、`src/skills/candidates.ts:76–93,125–152`、`src/terminal/skills.ts:29–45`。[冲突前](run-desktopnative-1/shots/22-conflict-before-960-125.png) · [拒写](run-desktopnative-1/shots/23-conflict-error-960-125.png)。

**建议**：先在同一面板解释「原文件未被覆盖」，提供「查看当前差异」以及重新复盘/放弃，不做强制覆盖。启用/撤回动作同一对象只保留一个 pending 状态。持久恢复态要可见且有显式「继续启用／继续恢复」，不自动重放。

**验收**：手工改动前置与确认时竞争分别测试，文件 hash 不变，UI 提供候选变更和当前变更两份 diff。注入 applying / reverting，重开可见且没有副作用回放；用户明确继续才完成。拒绝不隐藏未完成中的文件事实。

### D08｜P1｜长标题、大 diff 和长路径撑出主滚动区

**现象与复现**：25 个候选、182 字符标题、超长理由、5 文件 401 新增行与 1 删除行。原生 125% 下 960×540 的列表正文宽 381 CSS px、滚动宽 3117，冲突详情宽 381、滚动宽 2049。长行可把日期撑出视野。1600×900 下同类问题仍在，diff scrollWidth 3415 对 642 CSS px。原因一方面是 `1fr` 项不允许收缩，另一方面 diff 长行不换行且没有独立的按文件导航，大段重复「新增」过分抢眼。`+++` 文件绝对路径默认露出，hunk 行号被丢弃。位置 `web/style.css:166–189,292–295,344–346`、`web/ui/skills.js:27–45`。[宽列表](run-desktopnative-1/shots/20-many-1600-125.png) · [窄列表](run-desktopnative-1/shots/21-many-960-125.png) · [长差异](run-desktopnative-1/shots/24-conflict-lines-960-125.png)。

**建议**：列表轨用 `minmax(0,1fr)`，标题/摘要可靠省略，日期保持右对齐，全文可在聚焦、可访问名称或详情读取。滚动限制到正文一个轴、保留固定动作栏；长路径相对化和可复制，代码行可切换折行。默认只展示文件摘要和变更数，按文件展开和跳转；保留行号与 +/- 文本标记，颜色为辅。保留 20+ 候选的分组但别跟随刷新丢阅读位置。

**验收**：复用同 fixture，在两尺寸 125% 判定列表及面板 `scrollWidth ≤ clientWidth + 1`。自行横向查看长代码的范围只限该代码块。任何候选看得清日期、打开后能到每个改动文件；即使 400+ 行或长理由，首屏仍能了解影响、看见动作并回到原选中行。

### D09｜P1｜没有可管理的正式 Skill 库，移除没有语义区分

**现象与复现**：隔离目录里预装的普通 Skill/经包加载的 Skill 在设置与做法两页都无独立行。做法中的「已启用」表示的是历史候选状态，不表示实时全量 Skill。包移除 1 击生效，只表现为消失，未解释「保留本地源文件／下次加载生效」。与 `恢复原来的`（撤回一次文件变更）不是同一动作。位置 `web/ui/settings.js:30–34,49–53,67–70`、`web/ui/skills.js:6,11–18,53–54`。[已启用界面](run-desktopnative-1/shots/18-applied-no-full-body-1600-125.png) · [数据页](run-desktopnative-1/shots/27-data-only-960-125.png) · [移除后](run-desktopnative-1/shots/10-removed-960-125.png)。

**建议**：提供正式 Skill 库和完整正文，使用 Pi 识别结果与来源区分「Miku 共享」「本地外部引用」「Pi 包」「项目」。用户自己的共享正文可编辑、停用或移除；包内和项目/外部来源说明如何安全修改或到来源处理。移除前解释作用范围、正在使用的会话和保留文件；轻量行内确认或可撤销回执即可。

**验收**：对手动/候选/包/项目四种同名与不同名来源，均看得到胜出的用途和作用范围。编辑前后校验磁盘与下一轮加载，包来源的删除不误删项目或原始文件，撤回候选不会被呈现成卸载资源，更不回滚历史交付。

### D10｜P1｜桌面复盘可由模型发起，进度和结果对用户不可核对

**现象与复现**：任务完成页无「请她复盘」，用主输入的自然话能触发（实测 fixture）；工作已返回后，桌面只能靠她的普通话或候选列表猜测成功。`GET /skills` 返回 `reviews`，桌面丢弃，其中「还在复盘」和「复盘完成，没有新候选」都会看成没有新做法。TUI 实测有来源选择与排队回执。位置 `web/ui/tasks.js:90–146`、`web/ui/skills.js:12–18`、`src/terminal/skills.ts:8–28`、`src/server.ts:94–96,188`。[任务页](run-desktopnative-1/shots/11-source-task-1600-125.png) · [TUI 排队回执](run-tui-3/T11-refine-receipt.txt)。

**建议**：完成任务的同一纸面提供一个不抢注意力的「请她复盘」。点击仅把当前任务引用和可改的自然话放进唯一聊天输入，不自动发送、不打开 worker；也保留直接问她。主动要求后给可核对的接受、等本轮完成、正在复盘、完成无候选/候选、失败状态，详细历史按需。不要把每次自动复盘发到聊天。

**验收**：两项同名任务、忙时、隐私排除、0 候选及故意失败。用户原话、正确任务 ID、关注点只走 companion，一次发送。现有页就能核对结果与下一步，后台没有自动重试或平行创建新的用户会话。

### D11｜P1｜键盘与提醒在切换后丢失焦点，窄窗文字对比不足

**现象与复现**：以 Enter 打开做法及条目，实际 `document.activeElement` 两次回到 `BODY`。后续 Tab 不从阅读面继续。小点没有等价的可访问状态，安装标签与输入没有关联，加载/进度无明确 live 状态。候选小字纸底对比按 CSS 色值算，日期/空态约 2.56:1，摘要约 3.84:1，删除文字约 4.11:1（未考虑不同叠色）。960×540 的 125% 页面缩放对照下删除/日期等要素明显变小，候选操作主按钮水平占位仍在。位置 `web/ui/panel.js:7–31`、`web/app/main.js:64–76,123–129`、`web/style.css:2–15,173,186–199,292–320,344–345`。没实测读屏，以上是 DOM/截图与源码证据。[窄窗候选](run-desktop-3/shots/16-one-diff-960-125.png) · [焦点记录](run-desktopnative-1/observations.json)。

**建议**：导航进入聚焦标题或当前行、返回恢复触发器及滚动点，关闭返回 rail 或输入。后台刷新保留 DOM 焦点，不重绘整个按钮集合。视觉仍是一个无嵌套底板，小点给等价文字可访问名，空/加载/成功/失败语义化并有适度播报。文字对比与字级设绝对下限，重要按钮有清楚焦点环。

**验收**：不用鼠标走完「开设置 → 安装/移除」「开做法 → 看 diff → 处理 → 回列表 → 聊天」。Tab / Shift+Tab / Enter / Esc 连续，焦点没有落空、不可见或被异步更新抢走。普通正文与必要小字对比 ≥4.5:1，关键操作轮廓 ≥3:1。补跑 Windows Narrator/NVDA 和强制颜色，两尺寸 125% 鼠标与键盘各一遍。

### D12｜P2｜纸面风格对了，人物让位、结果微文案和密度还不够

**现象与复现**：任务短结果旁能看见她，打开做法/设置后宽窄窗多张截图都遮住脸或身体，不像设计稿要求的三者并列。米纸、细线、分组、日期和右侧动作总体与原稿一致，没有每行套卡。大、空状态留白合理但没有下一步；「先不用」实际持久拒绝而非稍后提醒，「恢复原来的」也没有说明只改 Skill，易误以为撤销项目。位置 `web/director/director.js:75–82`、`web/style.css:166–189`、`web/ui/skills.js:6,18,53–58`。[任务旁人物](run-desktopnative-1/shots/11-source-task-1600-125.png) · [做法遮挡](run-desktopnative-1/shots/14-one-candidate-1600-125.png) · [窄窗空态](run-desktopnative-1/shots/03-empty-960-125.png)。

**建议**：不要为人物压缩阅读区。调整确定性的面板开合让位，窄窗在必要时临时加宽阅读并保持主输入可达；保留当前米纸和小点，避免增设面板。保留设计指定按钮文案，附近一行说明「先不用后移入历史」「只恢复技能文件，不动任务产物」。空态可以一句「从某次任务请她复盘」，加载和错误与正文同区。

**验收**：宽窗任务/做法/设置打开可见人物脸部，窄窗优先保证可读与操作。无第二层卡或永久告警；不等镜头即可点击响应。观测空/加载/错误和已处理截图，用户能区分撤回和卸载。

### D13｜P2｜TUI 能力齐于桌面，但入口发现、长列表和诊断仍偏专家

**现象与复现**：`/mcp` 是 Pi 透传，不在 Miku TUI 命令表，返回英文标识和很长的 stdio stderr；未给局部「诊断／修复」界面。`/resources` 是文本弹层，长绝对路径可挤掉末尾「路径不存在」。`/skills` 以选择器展示 20+ 条，先选候选，再选操作和 diff；它比桌面多来源、checks、冲突 diff 和恢复态操作，但没有搜索、待处理分组与醒目当前冲突行。位置 `src/terminal/index.ts:17–26,108–115,279–304`、`src/terminal/skills.ts:19–51`、`src/terminal/view.ts:147–174`。[TUI MCP](run-tui-3/T02-mcp.txt) · [TUI 资源](run-tui-3/T01-resources.txt) · [TUI 候选](run-tui-3/T07-skills-many.txt)。

**建议**：补 `/mcp` 提示与 `/resources` 内可见下一步，单个 server 用「状态 / 工具数 / 一句原因」先展示，详细 stderr 单独进入。长列表优先待审/冲突、可筛选状态，以路径折行保证关键尾部不裁；保留现有 Pi CLI 专家路径。两端对齐「启用/拒绝/撤回」含义，不额外建一套管理后台。

**验收**：在 80×24 与 112×32 可用键盘从帮助发现五条命令，选出第 22 条候选，查看完整冲突和来源，返回仍在同条。故障服务器不挤走其他服务器状态和输入。无 pending 的 `/respond` 给明确空态；确认反馈与不会自动批准的规则继续成立。

## 4. TUI 实操记录

| 命令 | 走查结果与局限 | 证据 |
| --- | --- | --- |
| `/skills` | 20+ 条列表可进入操作菜单。Enter 打开完整差异，看到来源标题、验证/差异，PgDn 可继续读。内容在同一 TUI overlay，Esc 返回。动作补测见下；桌面 25 条中有 1 个模拟恢复态，TUI 基线埋的是 23 个候选，不混作同一数据集 | [候选列表](run-tui-3/T07-skills-many.txt) · [操作](run-tui-3/T08-skill-action.txt) · [详情](run-tui-3/T09-skill-diff.txt) |
| `/resources` | 明示 Pi 共享资源目录和 MCP 配置路径、列出本地包和坏路径。`/install ./state/downloaded-folder` 有进度/成功文字，`/uninstall ../downloaded-folder` 移除登记落盘；不提供内容清单或互动式安装向导 | [资源](run-tui-3/T01-resources.txt) · [安装](run-tui-6/T14-install.txt) · [移除](run-tui-6/T15-remove.txt) · [后台](run-tui-6/observations.json) |
| `/mcp` | `filesystem_sample: connected, 1 tools (direct)`、`not_running: failed` 与 `off_example: disabled` 出现在真实终端。模拟失败的 stderr 有 `MODULE_NOT_FOUND`。这里是 SDK 文字状态，不等同原生 InteractiveMode 的 MCP 管理器。Pi CLI 补测增、列、删；list 出口码 1 与有一条失败一致 | [输出](run-tui-3/T02-mcp.txt) · [CLI 结果](run-stress-2/observations.json) |
| `/respond` | 空态提示。扩展确认到来时底部提示 `1 项扩展等待答复 · /respond`，主动调用才出现菜单，Enter 确认后有 `AUDIT_CONFIRM_ACCEPTED`，待答复为 0。本轮没操作 OAuth、输入、取消、重连或超时 | [空态](run-tui-3/T03-respond-empty.txt) · [提醒](run-tui-3/T04-system-pending.txt) · [确认](run-tui-3/T05-respond-confirm.txt) · [回执](run-tui-3/T06-respond-receipt.txt) |
| `/refine header-focus` | 主对话选择实际来源工作，Enter 后显示已安排。假模型请求有关注点，后台 review returned「复盘完成，没有新候选」。再次进入 `/skills` 可见复盘行。未实测此轮前台处于忙状态后的逻辑 | [选择](run-tui-3/T10-refine-choose.txt) · [回执](run-tui-3/T11-refine-receipt.txt) · [后台](run-tui-3/observations.json) |
| `/skill:fixture-import` | 从正常 Pi 包登记的 Skill 可被原生命令读到，假服务捕获实际 Markdown 正文，不是只检测命令名。没把自然语言自动发现当成已通过。TUI 同样没有通用编辑/删除 Skill 的界面 | [对话](run-tui-3/T13-native-skill.txt) · [正文命中](run-tui-3/observations.json) |

断电后专门补测 TUI 决策。等待真正的选择面打开，再用方向键及 Enter 对候选 22 先启用、再撤回，对候选 21 拒绝。三次均有对应文字确认，最终后台分别为 reverted 与 rejected。首次自动化没有等待选择器真正打开，未把误选计成产品行为。 [启用回执](run-tui-decision-1/T17-decision.txt) · [撤回回执](run-tui-decision-1/T19-decision.txt) · [拒绝回执](run-tui-decision-1/T21-decision.txt) · [最终状态](run-tui-decision-1/observations.json)

## 5. 兼容性判定

| 输入或能力 | 本轮证据与结论 |
| --- | --- |
| 网上符合 Agent Skills 格式的纯文档目录 | 一份 Anthropic 官方真实样本在正确 `pi/skills` 下可加载，桌面扩展入口会误装并阻断下一轮。不能说「网上 Skill 不兼容」，也不能说「桌面即插即用」。带脚本、依赖和链接的样本未验证 |
| Pi 包 / 扩展 | 合规本地 Pi manifest + 常规资源目录实测有效，扩展原生命令确实产生交互；只登记存在与运行可用需区分。npm/Git、第三方包发布生命周期及错误矩阵未跑；Pi 文档支持的来源并不是桌面兼容承诺 |
| Claude Code / Codex / Cursor 的 plugin 包格式 | 官方文档可确认有各自的 manifests、能力及安装机制，不能把名称相同当成 Pi package。跨生态前应识别资源子件，优先支持可移植的 `SKILL.md` 或明确转换支持的 MCP 配置；完整第三方插件移植未验证。不读取真实用户资源测试 |
| MCP | Pi 原生 stdio 的本地实际握手、工具目录、TUI 状态、Pi CLI 增删成立（filesystem 形状的本地测试服务器）。官方 filesystem npm 包、GitHub MCP、远程 HTTP 和认证未验证。Pi 1.5.2 文档列 stdio 与 streamable HTTP，已有 `mcpServers` 的同形配置可作为输入，旧 SSE URL 不等于 streamable HTTP |
| 扩展 UI | 当前可验证的确认透传成立。不复刻 Pi 自定义 TUI 组件、主题、快捷键符合设计，用户需要安装前可见的兼容说明。选择、编辑、输入和项目授权不纳入本轮通过结论 |

## 6. 建议的信息架构与文字线框

原则：场景、她最新一句、输入框仍然是常驻重点。保留现有右 rail「任务／做法」与设置，不增加技能中心按钮、通知中心、市场或第二对话。用现有右侧单面板，列表、详情、安装和诊断互相替换。失败由系统说，决定和有意义的建议由她说。

```text
聊天（仅在需要时）
  Miku  「上次导出漏测了带引号的样例。我把该怎么验证补成一条。看看这个做法」
  系统  「品牌指南没装好，本轮没有运行。去查看」
  [ 唯一聊天输入，可显示「关于：导出核对样例」引用 ]

右侧 做法
  等你确认
  ○ CSV 导出验证      导出前用带逗号和换行的样例跑一次      今天
  已启用的改进
  □ 报表文件命名      文件名包含日期范围                 12-01
  历史 ▸    ·    所有 Skill ↗
  当前没有改进时  可从某次完成的任务请她复盘

做法详情（替换同一面板）
  ‹  CSV 导出验证
  上次为什么改：带逗号字段未经往返校验，实际破坏了导出。
  来自「导出核对样例」 ›   ·   生效于 Miku 的共享 Skill
  完整正文（在正文中标记新增）
  2 个文件有变化 · 查看实际差异 ›   检查：仅语法，无真实导出验证
  [用这个] [先不用]
  冲突时：原文件未改  [看当前差异] [请她重新复盘] [先不用]
  已启用：下一轮如何加载  [恢复原来的]

设置 › 工具与扩展
  Skill     Pi 包     MCP                 [+ 添加]
  状态图标  名称 + 一句用途               一条简短状态
  点行      打开正文/包含项目/工具数量、来源、作用范围、操作
  添加      本地 Skill / Pi 包（路径/npm/Git）/ MCP（URL/本机命令）
            识别来源 → 预览影响 → 安装或测试 → 明确结果
  详情      [测试连接] [授权/重连] [停用或移除] [看原始诊断] 如适用
  配置失败  说明受影响的项、保留了什么及如何恢复
```

建议顺序：**先 D01、D04**，因为「装错后整个下一轮失败」比入口美化更严重。接着并行做好 **D02/D03/D09** 的资源闭环规格，以及 **D05/D06/D07/D10** 的「她提出 → 你理解 → 做决定 → 可恢复」闭环。D08/D11 的窄屏和键盘约束从第一轮修复一起验，不推到最后。D12/D13 后续打磨。实现上 desk/preload 继续只传 HTTP/SSE，通用资源所有权由 harness/Pi，候选与复盘事实由 work，兴奋程度和措辞留给 companion，镜头让位由 director。不开新注册中心，不在前端读 SQLite 或调用 Pi SDK。

## 7. 对标（仅依据公开官方文档，未使用竞品账号实机）

| 产品 | 可借鉴 | 不适合搬进 Miku |
| --- | --- | --- |
| Claude Desktop Connectors / Extensions | 本机扩展与远程连接器分清；确认之前先看能做什么、要授什么权。把类型与授权说明放在新增流程的同一页。 [本机扩展与远程连接器](https://support.claude.com/en/articles/11725091-when-to-use-desktop-and-web-connectors) · [连接流程](https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities) | 不搬托管商店、账号跨设备目录或默认安装 MCPB；这不等于 Pi 格式，先对最常用的本地/URL 导入闭环 |
| Claude Code `/plugin` 与 `/mcp` | 安装前后能看到来源、启用/移除的范围和何时 reload；`/mcp` 是有名字的诊断与认证入口，而不是散落日志。适用于 TUI 与设置详情。 [插件管理](https://code.claude.com/docs/en/plugins/install) · [MCP 管理](https://code.claude.com/docs/en/mcp) | 不照搬 marketplace 管理流程、多层作用域与大量 slash 操作。桌面让日常路径可点，到 CLI 仍兼容 |
| Codex App 的 plugins / skills | 安装前可区分一个包带什么 Skill 和服务、是否要额外配置。独立 Skill 与组合包不是一个状态。把来源、组成、缺项就绪放在一页。 [插件目录与安装](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt) · [Codex 本地列表与清单](https://developers.openai.com/plugins/build/plugins) · [Skills 页](https://help.openai.com/en/articles/20001066-skills-in-chatgpt) | 不搬完整 marketplace、多个公开来源和自动安装推荐。产品里的「做法」是她想给你看的可复用经验，不是开发工具货架 |
| Cursor MCP 设置 | 不把「正在重连」或「列工具失败」画成 0 工具，对坏 JSON 标明文件、问题和行。第一眼能分服务器状态，更多诊断下钻。 [Cursor 发布说明](https://prod.cursor.com/docs/release-notes) | 不搬复杂每环境/每组织工具矩阵、常驻警告或工程 control plane。实际有多个来源时才展开显示覆盖 |
| ChatGPT Apps | 「已安装包」「已连接服务」「可执行工具」分开。用户在谈话现场知道需要哪一步授权，点一次再看设置。 [Apps 概述](https://help.openai.com/en/articles/11487775/) · [连接故障诊断](https://help.openai.com/en/articles/20001497-troubleshooting-plugins-and-apps-in-chatgpt) | 不把商店推荐、独立 Apps 导航与全屏视图塞进房间。设置由用户主动打开，她的聊天里只放与当前任务相关的连接或做法引用 |

## 8. 复核方法与文件

- 在本目录用 `./isolated.ps1 desktopnative <新编号>` 重新采集原生 125% 的 29 张桌面截图，`./isolated.ps1 desktop <新编号>` 做页面缩放对照。报告链接指已完成的存档，不建议复用编号。
- `./isolated.ps1 stress <新编号>` 复现普通 Skill 误装、安装延时与 Pi MCP CLI。依赖本目录保留的官方 `official-brand-guidelines/SKILL.md` 及本机已安装依赖，不需要模型凭据或下载新的包。
- `./isolated.ps1 tui <新编号>` 走五个 TUI 命令及 install/remove；`./isolated.ps1 tui-decision <新编号>` 专门走三个候选动作。运行记录 JSON、文本与截图分开保存在各自隔离编号。执行脚本不打印令牌。若中断，另用新编号即可，无需清理用户环境或旧证据。
- 本次只交付审计文件，未修改 AGENTS、产品代码、测试或验证历史。待方案实施后，体验验收和测试记录应按原任务各条验收标准落回项目。


