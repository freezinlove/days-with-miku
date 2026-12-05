# 审计 A · Skill、Pi package 与 MCP 后端

2026-12-04 · Windows · 仓库 HEAD dee4968 · Node 24.14.0 / npm 11.9.0 / Git 2.52.0.windows.1 / Pi SDK 1.5.2

## 结论

**正常路径已经能用，但资源管理还没到可交给普通用户自行安装、排障和恢复的程度。** 应保留 Pi 的格式、发现规则和运行时。首要缺口不是市场或更多格式，而是安装成功的定义、安全生效边界、断线后可查的结果。常见的裸 Skill 会被误登记为扩展。只要一个损坏的共享扩展，已有主 Agent、已有 worker 和新 worker 都可能无法初始化。安装先返回成功，/health 仍可用。

**标准 Skill 目录、Pi 原生包、stdio 和 Streamable HTTP 有可复用的正常路径。** Anthropic 官方 skills 仓库本次可从 Git 安装并展开其中一个 Skill，因为目录符合 Pi 的发现规则。这不意味着支持 Claude/Codex 插件清单、附带 MCP、任意 npm 包、Pi TUI 专用扩展或旧 SSE。

## 范围与证据

- 核对 AGENTS、README 两节、实施指南、产品设计第 8 章及 §12.5、此前 Skill 对照审计、Pi 1.5.2 的 packages、skills、extensions、mcp、settings、sdk 文档及相关实现。
- 按要求先执行 **npx tsx --test tests/resources.test.ts tests/pi.test.ts，4/4，17.60 秒**。以独立 HOME、USERPROFILE、临时目录、npm 配置及缓存重跑，**4/4，17.48 秒**，见 [baseline.log](baseline-isolated/baseline.log)。基线覆盖共享包登记去重、两 worker 各自的运行时、跨轮保留连接和状态、换模型保留历史、Skill 按需读取、重载和正常退出，以及模型目录／切换、Pi 委托／写入／历史恢复。
- 补充实验用现有 dist/server.js、dist/cli.js、真实 Pi 子进程和回环 HTTP 假 OpenAI SSE 模型。每组有独立绝对 MIKU_HOME、HOME、npm cache；没调用真实模型或使用真实凭据，没改已跟踪文件、没重建 dist。本地 npm fixture 用回环 registry。公网 npm 只允许指定官方包，Git 仅克隆 anthropics/skills。未运行下载 Skill 的辅助脚本，npm 实验禁用了 lifecycle scripts。下文时间是本机单次观察值。
- 比较其他产品只看公开文档，没运行其客户端。桌面表现只核对源码，没实机操作桌面或全屏 TUI。通知到达 SSE、持久记录和纯文本 CLI 则实跑。 恢复后只读运行 node scripts/check-boundaries.mjs，通过 45 个源文件及 34 个桌面文件的分层检查。复盘候选质量、触发的产品价值及真实任务收益**需真实模型验证**，不能用旧记录或本次假模型代替。

## 1. 当前能力清单

| 对象 | 添加、删除 | 列表、详情 | 启停、更新 |
| --- | --- | --- | --- |
| 单个 Skill 目录／SKILL.md | Miku 没有独立导入／删除 API 或安装命令。将完整目录放入共享 pi/skills，或在 Pi settings 的 skills 显式配置路径。手工删除／移除引用。**不要用现有包安装入口装裸 Skill** | 没有已加载 Skill 的全量列表或详情。/skill:名称 经 /messages 交 Pi 展开。GET /skills、/skills/:id/diff 与启用／拒绝／撤回管理的是**复盘候选**，不是已安装 Skill | Pi 的排除路径（settings skills 或原生 pi config）可禁用不删。手改源文件／配置，或独立候选审批更新。不存在通用下载版本更新接口 |
| Pi package（本地、npm、Git） | GET /resources 列表，POST /resources 仅 install/remove。一次性 CLI resources/install/uninstall、TUI /resources /install /uninstall、桌面扩展页走同一接口。CLI/TUI 把 ./ 或 ../ 路径转成调用者的绝对路径。后台非绝对本地来源按共享 pi 目录解释。本地登记引用，不复制、不装依赖；npm/Git 由 Pi 管理 | 仅目录、MCP 配置路径和用户级 {source, installed}。无当前版本/ref、组成、错误归因或运行时可用性，不枚举项目资源。原生 pi list / pi config 直接操作 Pi 数据，不是 Miku HTTP | 手改 settings 的 packages 对象过滤 extensions/skills/prompts/themes，或用原生 pi config。Miku 没有启停、不卸载停用、update 接口。原生 pi update --extensions 支持更新。实测原生固定版本不漂移，Miku 重装指定版本可改 pin，但无可跟踪的更新动作 |
| MCP server | stdio 与 Streamable HTTP 经共享 pi/mcp.json 或同一 PI_CODING_AGENT_DIR 下的原生 pi mcp add/remove。可信项目可有 .pi/mcp.json。没有 HTTP 的 CRUD、验证或探测端点 | GET /resources 只有配置路径，无结构化连接、工具列表或错误。/mcp 经 /messages，RPC 中输出文字通知。原生 pi mcp list [--json] 另起连接，可输出结构化工具、状态与错误，不代表当前会话 | enabled:false、exposure/toolExposure 从 JSON 控制，Miku 无开关 API。原生 /mcp login/logout/reconnect 文本分支存在，真实 OAuth 未验证。更新须换版本、命令或 URL。**旧式 SSE 明确不支持**，与 Miku 事件 SSE、Streamable HTTP 使用 SSE 响应不同 |

依据 src/harness/resources.ts:6–10,26–59、src/server.ts:93–101,199–204,219–247、src/protocol.ts:30,43,47、src/client.ts:11–27、src/cli.ts:35–78,117,171–180、src/terminal/index.ts:108–114,280–300、src/terminal/session-controls.ts:53–65。POST /reload、POST /respond、GET /mcp 实测均 404。/reload 随 /messages 入队，/respond 是 TUI 入口，通过 snapshot/interaction 事件和 POST /sessions/:id/answer。实测扩展确认走通。纯文本 CLI 实跑 /mcp 与 /reload，但无专用 /respond。Miku bindExtensions 使用 mode=rpc，外层 TUI 不会因此获得 Pi 原生管理面板。桌面扩展设置只见包信息和 MCP 文件路径，通用 HTTP 调用上限 60 秒；CLI/TUI 安装为 300 秒。见 web/ui/settings.js:30–35,61–70、desktop/main.js:102–106。

## 2. 脚本化协议与工程实测

### 2.1 安装、删除及生效

| 场景 | 实际结果 |
| --- | --- |
| Windows 中文和空格、本地包 | 一次性 CLI 用相对路径安装成功。HTTP 用绝对路径重复安装只留一条相对登记。把登记来源原样传 CLI 卸载成功，源目录仍在。重复卸载 400，缺失路径 400。 |
| 资源加载与会话隔离 | 已运行的 worker 和主 Agent 下次执行都调用到新扩展，各自第一次值为 1；新 worker 也加载。假模型只见 Skill 描述，/skill:audit-skill 才带正文；/audit-prompt 展开模板。confirm 出现在 snapshot 和 SSE，经 HTTP 答复后落库 AUDIT_REPLY_true。 |
| 裸 Skill 与正确放置 | POST install 分别传裸 SKILL.md、仅含该文件的目录，均 **200、installed:true**。已有 worker 下一轮分别报未知 .md 扩展和找不到模块。卸载恢复。改放共享 pi/skills，旧 worker 未重载时仍不见，/reload 后 /skill:loose-skill 把正文带到模型请求。 |
| 官方 npm | 安装 npm:@earendil-works/pi-telemetry@1.5.2 约 4.05 秒，重复约 0.90 秒，CLI 列表一条、CLI 卸载成功。该官方包不存在的版本返回 400，原有效登记仍在。此 npm 包是安装载体样例，不声称它提供可用 Skill／扩展；npm 扩展另用自写 tarball 实测。 |
| 官方 Git | POST install https://github.com/anthropics/skills 约 3.54 秒，CLI 正常列出。新 worker 有描述超 1024 的非致命警告。/skill:doc-coauthoring 把正文带到请求，未验证配套脚本。卸载 200，列表清空，Pi 管理的 git 父目录保留 .gitignore。未核验 Git ref 切换或实际更新。 |
| 停用保留与异构清单 | 手改 Pi packages 对象，将 extensions/skills/prompts 设空数组，下一轮主 Agent 移除工具和 Skill 描述，恢复后再次可见。/resources 始终报 installed:true。另用目录模拟单独的 Claude/Codex 清单、非 Pi 约定位置的 Skill 及 .mcp.json，登记成功后目录被当作扩展加载，主 Agent 未能初始化，没有启动该 MCP。不外推到恰好遵守 Pi 资源布局的插件。 |
| 卸载使用中的扩展 | 本地包仅除引用，运行中的 worker 仍调用出 EXT_OK_2，下一轮才不暴露。npm 工具原可读包内 payload.txt；运行中卸载 200 并物理删除文件，同轮稍后调用工具失败 ENOENT。下一轮不再暴露工具。**假模型最终仍结束为 returned，工具错误进入 notice**，不是任务成功。Git 活跃卸载未跑。 |
| 损坏 settings | 写坏共享 settings.json，GET/POST /resources 均 400，提示检查配置；/health 200。已有 worker、主 Agent 回合仍成功，落库 Invalid settings file 警告并回退。 |
| 扩展抛错 | 包内被发现的 .js 顶层抛错，登记 200，已有 worker、主 Agent、新 worker 都失败且没有模型请求；HTTP 移除后已有主 Agent、worker 恢复。另在已有缓存会话的共享 pi/extensions 放入抛错 .js，/reload 却 returned 并声称工具连接已建立，同时持久化 Failed to load extension error notice。 |

证据 [core](core-OLIGyI/results.jsonl) · [net](net-5GNbUP/results.jsonl) · [race](race-nrKVIJ/results.jsonl) · [compat](compat-1HPOto/results.jsonl)。

### 2.2 并发、网络、进程

| 场景 | 实际结果 |
| --- | --- |
| 同一后端并发、失败重试 | 回环慢 registry 下，另一 POST 与断线后立即重试都 400「正在修改共享扩展」，GET /health 仍 200。客户端 0.65 秒超时不结束后台工作，后台直到 npm 结束才释放，之后新提交会进 registry。 |
| 客户端超时但最终成功 | 慢 registry 的有效本地 npm 安装，客户端约 1.61 秒超时，后台最终登记成功。完成后重发来源又启动一次 npm，metadata 请求从 1 增到 2，tarball 下载仍 1，登记仍一条。**登记去重不是操作幂等**。SSE 没有资源进度或操作 ID。实验没实等桌面 60 秒或 CLI 300 秒。 |
| 跨入口丢更新 | 同数据目录第二个 Miku 后端被 server.lock 拒绝。第一个后端慢装 npm 时原生 pi install 登记另一包并成功，GET 一度可见；先发的 Miku 安装稍后完成后只剩 npm。Pi 的文件写锁没有把“读、安装、写 packages”变成一个事务。 |
| 不可达、代理与 PATH | 回环拒绝连接、503、缺 npm 版本对 HTTP 都只剩 npm code 1。只设 Pi settings 的 httpProxy，官方 npm 安装成功，受控代理收到 0 次请求。改用环境变量和 npm proxy 配置，代理收到 CONNECT，刻意拒绝后 HTTP code 1。PATH 仅 System32 时 spawn npm ENOENT；剔除 Git 时 spawn git ENOENT；不存在的 npmCommand 也报 ENOENT。真实断网和企业代理认证、CA、Git 代理未验证。 |
| 安装中杀后台 | npm 拉取阶段杀后台，请求中断，旧 server.lock 残留。重启能接受新安装，没有新包登记。npm 目录残留初始化文件；另一次保有此前的 node_modules/lockfile。带 PID 的受控安装器和 npm 进程在本机观测已退出。未覆盖 Git clone 写入中、安装脚本阶段、配置写入瞬间或别的平台，不能承诺完整回滚或无孤儿。 |

证据 [faults](faults-PRndFI/results.jsonl) · [race](race-nrKVIJ/results.jsonl) · [proxy](proxy-9YWc19/results.jsonl)。

### 2.3 MCP 连接、错误、清理

- 自写 stdio 与 Streamable HTTP fixture 在真实 Pi 子进程连接，两个工具名实际进入假模型工具声明并完成调用。启动即崩溃的服务写 stderr 后退出，Pi 记录 MCP connection closed，健康服务与对话可继续。/mcp 将失败、stderr 尾部、连接状态和工具数量作为 info notice。原生 pi mcp list 另列具名工具，混合配置退出码 1。type:sse 报不支持并跳过。
- 13 秒才回应 initialize 的 **direct** 服务让首轮延迟约 **10.24 秒**，该轮仍成功返回文字但未声明慢工具，并发出 connecting notice。稍后同 worker 成功调用。类似的 **codemode** 服务首轮纯文字约 **1.23 秒**，没等它启动。这里只验证启动时序，未验证 codemode 执行或 tool_search。
- enabled:false 后旧 worker 下一轮不声明该工具，/mcp 显示 disabled。原生 pi mcp add/remove 实跑成功，共享文件变化在下轮生效。基线跨轮保留连接；补充实验观察到 /reload 关闭并换 PID，正常 /shutdown 后记录的 fixture PID 全部退出。另直接杀正常 stdio 会话的后台，约 1.65 秒后观测 worker 与 MCP PID 都退出。不外推到阻塞扩展、wrapper 后代、挂起工具和其他平台。
- **官方 stdio 真包未能执行。** 仅转发 @modelcontextprotocol/* 的回环 registry 尝试官方 @modelcontextprotocol/server-filesystem@2.4.1，所需 zod/diff/minimatch/hono 等超出本次下载白名单，未放开限制。安装失败且无登记。这是取样限制，不证明 Pi 协议不兼容。正常／崩溃／慢启动用本地兼容 fixture，官方服务器真包、npx wrapper 和 HTTP OAuth 未验证。 [官方 filesystem 包清单](https://github.com/modelcontextprotocol/servers/blob/main/src/filesystem/package.json)

证据 [mcps](mcps-RLDu6f/results.jsonl) · [native 与纯文本 CLI](native-jrNGt8/results.jsonl) · [官方包白名单尝试](official-CSbuVD/results.jsonl)。

### 2.4 生命周期

安装／移除改共享 settings，已有 session（含主 Agent）到**下一次执行**才检测指纹并重建自身 SDK 运行时，新 session 首次加载。通知也是主 Agent 一次执行，因此可能比下条用户消息先触发生效。活动中不强换运行时，但包文件可能即时消失。直接增删文件不在 stamp，须 /reload 或新运行时；原生更新只改包内容、配置不变时也不应保证自动生效，未实测。指纹包括共享 settings/mcp/models/trust、项目指令和项目 .pi/settings.json，**不含项目 .pi/mcp.json**；补测项目文件编辑后旧工具仍能调用，直至显式 /reload。重载不等于验证所有工具已经就绪，也不撤掉历史中的消息或结果。

见 src/harness/pi.ts:228–247,253–285,302–328,431–434；src/harness/process.ts:29–45,95–128,148–161；src/harness/worker-entry.ts:46–56；Pi dist/extensions/mcp/index.js:972–1044,1115–1155。



## 3. 问题与验收

| 级别／问题 | 现象与复现、代码位置 | 建议改法 | 建议验收 |
| --- | --- | --- | --- |
| **P0 A1 · 裸 Skill／外来目录被当作扩展，阻断会话** | 裸 SKILL.md 和单 Skill 目录均复现登记 200、下一轮初始化失败。只用外来专有清单的 fixture 同样使主 Agent 初始化失败。src/harness/resources.ts:36–58，src/harness/pi.ts:273–290；Pi dist/core/package-manager.js:812–836,1183–1212 | 独立 Skill 导入与 Pi 包安装入口。依 Pi 发现规则非执行式预检根路径和 frontmatter，保留同目录支持文件。有效但不含 Pi 资源的包应注明“没有可加载 Pi 资源”。 | 单文件、目录、含支持文件的标准 Skill 导入可调用。把单 Skill 传给包入口、或选外来清单，得到明确分类／转换指引，不写入会阻断对话的登记。旧坏登记可从不依赖会话的入口移除。 |
| **P0 A2 · 共享坏扩展阻断已有主 Agent、已有及新增 worker** | 登记坏 .js 包返回 200，下一次打开会话发现错即抛出，/health 仍 200。复现见 2.1。src/harness/resources.ts:44–58，src/harness/pi.ts:253–290，src/harness/process.ts:148–154 | 区分安装和激活。已获授权后需要时由 harness 在独立子进程验证扩展加载，不在 HTTP 进程 import 第三方代码。保住最后一份可用的配置，支持从设置停用或回退单个共享包。不要悄悄吞掉明确需要的项目扩展错误。 | 同时安装故障扩展和正常扩展，错误明确归因。无论能否对话都可停用故障项，恢复后原、新会话可执行，原 JSONL 保留。服务可达和资源可用分别表达。 |
| **P1 A3 · 卸载在用包会破坏在途回合** | 本地只除引用，npm 卸载即时删文件。运行中延迟调用工具时，npm fixture 的包内文件已消失，收到 ENOENT。src/harness/resources.ts:45–58；Pi dist/core/package-manager.js:839–859,1660–1675 | 修改或删除包文件前，在 harness 等受影响会话的安全边界。第一版若无法精确判断，可在确有活跃使用时拒绝或登记待移除，空闲再删。不锁项目目录、不复制 workspace、不强杀进行中的任务。 | 运行中发起 npm/Git 卸载或更新，延迟读取代码／资产的工具仍能完成原轮。管理端能看到待应用或冲突原因，bypass 不应成为默认。 |
| **P1 A4 · 单进程保护挡不住原生 Pi 写入丢失** | Miku 的 server.lock 阻挡第二后端，原生 pi install 却可趁慢安装写入并成功，稍后被覆盖。src/server.ts:41–64，src/harness/resources.ts:19–23,45–58；Pi dist/core/package-manager.js:653–696，dist/core/settings-manager.js:123–173 | Miku 支持的共享写操作进同一路径，用资源级而非项目目录锁。对外部 Pi 写入，持久化时基于最新原生配置只合并本次条目，或检测冲突并拒绝覆盖；不能防不了解该锁的写入时，明确界定外部写入边界。 | 慢 install 并行 Miku 修改、原生 Pi 改 packages、人工改无关字段，不静默丢配置。冲突具有可重读、可重试的稳定状态。 |
| **P1 A5 · 长安装无操作回执，断线重试重复执行** | 客户端超时不致取消，成功后手工重发又启动 npm。无进度、操作 ID、幂等或重启核对记录，kill 后可能留残余。src/server.ts:82–86,219–221,396–406，src/client.ts:17–27，src/harness/resources.ts:45–58；Pi dist/core/package-manager.js:714–734 有阶段回调 | 202 返回持久操作 ID，接受幂等键，转发原生阶段及终态。重启核对已登记、文件与受控安装子进程，留出需核对状态。不盲目自启安装脚本，不伪造进度百分比。 | 同键重试只启动一次安装器，重连可取终态。模拟 npm 拉包、Git clone、配置落盘边界中断，明确显示已应用／未应用／需核对，并测试拒绝后残留与清理。 |
| **P1 A6 · “已安装”不能说明组成或实际生效** | npm 载体没有业务 Skill 也显示 installed，手工禁用三类资源后该字段不变。列表也不返回版本/ref、启用状态、逐项内容或归属，/skills 只是候选。src/harness/resources.ts:6–10,39–43，src/server.ts:94–100，src/protocol.ts:30 | 用 Pi 声明、发现规则和加载诊断构造清单。区分已配置、磁盘存在、启用、当前会话已加载及加载失败。显示包的版本或 ref 和内部组成，能停用及复用原生 update，不让固定版本自动漂移。 | 分辨零资源、禁用、缺文件、重名、指定版本以及待下轮生效。已安装 Skill 与候选是两份各自正确的列表。 |
| **P1 A7 · MCP 管理停在手改文件和文字通知** | Miku 无 CRUD/status，/mcp 只有通过执行轮传来的 notice；桌面设置没有按服务的状态，web 聊天明确处理 run.error 与等待交互而不是资源专属状态。非 RPC 的原生终端探测不是当前 worker 的真实连接。/mcp 在 RPC 中要等 pending。src/server.ts:100,219–221，src/harness/pi.ts:197–219,323–329，src/work/index.ts:666–700，web/ui/chat.js:61–65、web/ui/settings.js:30–35；Pi dist/extensions/mcp/index.js:1122–1154 | 分开显示配置和存量会话连接。用 harness 复用 Pi 的配置和结构化探测／事件，经窄 IPC/HTTP 暴露。配置读操作不启动服务；明确探测另行连接。状态含 disabled、connecting、failed、auth-required、connected 和逐服务诊断。 | 无需进聊天即可处理配置。一个崩溃、一个慢、一个健康时，状态独立更新且健康工具可调用，查询不等慢服务。重连不泄漏 header/env 密钥。 |
| **P1 A8 · reload 的成功回执与实际诊断矛盾** | 安装测试用抛错 .js 后，/reload returned 且称工具连接已重建，同时产生 error notice。Pi 连接也可在后台等待。src/harness/pi.ts:273–290,431–434 | 复用相同诊断结构区分成功／部分失败／失败，连接没有就绪时只报“连接中”。仍用统一 /messages 入口，不为管理动作开新的对话。 | 良好与抛错的扩展重载给不同的状态。回执不忽略错误，慢 MCP 仍能查到连接中。 |
| **P1 A9 · 共享安装缺少信任与执行范围反馈** | 项目信任沿用 Pi，不等同共享安装信任。共享 POST 只验证动作和来源，不提供解析来源、版本、安装脚本或权限预览。Pi 默认 npm 参数无 --ignore-scripts，已启用扩展按会话进程用户权限执行。仅做源码和正常 fixture 检查，未测试恶意扩展或凭据泄漏。src/harness/resources.ts:26–58，src/server.ts:88–89,219–221，src/harness/pi.ts:253–273；Pi dist/core/package-manager.js:1634–1658、docs/mcp.md:44–57 | 在授权前展示解析后的来源、版本、可执行项、运行权限及共享范围。输出经脱敏，把接收的密钥与展示的环境变量名分开。授权与已预览的来源和摘要绑定；这是信任提示，不是内建沙箱的承诺。 | 取消不触发安装器、不新增登记。文本 Skill 预览能区分辅助脚本警示。项目首次信任仍用现有交互，不代答。 |
| **P2 A10 · 缺工具、版本、代理时缺少直接修复线索** | 不存在版本、拒绝连接、503、代理失败均只有 npm code 1；缺 npm/git 给 ENOENT。settings 损坏时管理端通用提示、运行端回退。Pi httpProxy 不传给后台 npm。src/harness/resources.ts:26–34,45–58，src/server.ts:82–86，src/harness/pi.ts:253–277；Pi dist/core/package-manager.js:2300–2307,2356–2368 | 保留退出分类和脱敏的简短原因，说明缺什么、配置在哪里及 npm／Git 与 Pi HTTP 的代理区别。坏 JSON 给位置，不静默覆盖用户原文。 | 缺 npm、缺 Git、缺版本、拒绝代理、坏 JSON 各有不同可操作提示。日志和响应均不暴露密钥，继续支持中文空格路径。 |

## 4. 产品对照，仅按可见行为借鉴

- **Claude Code** 的 /plugin 将已安装、启停、更新、卸载、详情放在一起，/mcp 把配置存在、待授权、已连接和失败分开。Claude 还支持旧式 SSE，Miku 宜对该格式给出明确不支持／换 Streamable HTTP 的指引，不必复制市场、依赖图或旧协议栈。 [Claude 插件](https://code.claude.com/docs/en/plugins/install#manage-installed-plugins) · [Claude MCP](https://code.claude.com/docs/en/mcp#managing-your-servers)
- **Codex** 可按路径或名称停用本地 Skill 而不删；插件清单可组合 Skill 和 MCP。MCP 的连接启动超时与工具超时分开，还能独立配置启停和工具策略。Miku 可复用 Pi 过滤和 exposure 表达差异，不另造统一清单，也不把 Codex 清单当 Pi 包。 [Codex Skills](https://learn.chatgpt.com/docs/build-skills#enable-or-disable-local-codex-skills) · [插件打包](https://developers.openai.com/plugins/build/plugins) · [Codex MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)
- **Cursor** 提供自定义 MCP 的安装表单与设置中的服务器／工具状态，损坏的 mcp.json 能定位错误文件和行。对 Miku 最直接的借鉴是能在设置里完成配置、停用、重连与排障，不占用聊天轮次。 [Cursor MCP 指南](https://cursor.com/guides/coding-agent-mcp) · [配置诊断更新](https://prod.cursor.com/docs/release-notes) · [自定义 MCP 表单](https://cursor.com/docs/release-notes/web)

## 5. 最小建议接口（未实现）

1. **读状态。** GET /resources 保留兼容字段，再提供按 kind 查询和单资源详情。资源条目含稳定 ID、kind（skill/package/mcp）、scope、来源、已安装版本／ref、启用状态、发现到的组成与脱敏诊断。现有会话可查询 RuntimeResourceState，含实际生效的条目、工具名和更新时间。会话未打开就返回未加载，不为列表新建会话或连接。
2. **改变配置。** 明确分开 importSkill/removeSkill、installPackage/removePackage/updatePackage/setPackageEnabled、upsertMcp/removeMcp/setMcpEnabled/reconnectMcp。非执行式 validate/preview 给识别结果、版本、组成与实际启动行为。使用配置 ETag 或同等检查防并发覆盖，只作用于共享资源配置，不引入任务需求版本。Pi 的 settings/mcp.json 与资源文件是权威，/skills 候选账本保持现状。
3. **操作回执和事件。** 长操作 202，返回 operationId，支持幂等键、GET 进度和 SSE resource-operation 事件。阶段可为 validating、installing、persisting、pendingActivation、applied、failed、interrupted、needsReconcile。运行时的 resource-runtime 按 sessionId/resourceId 发布，由设置或任务详情按需呈现，不混入主对话。保持现有 /messages 的 /reload。
4. **错误契约。** 返回 code、message、stage、resourceId、retryable 和可选诊断。建议 422 UNSUPPORTED_SOURCE／UNSUPPORTED_MCP_TRANSPORT，409 RESOURCE_BUSY／CONFIG_CONFLICT／IN_USE，404 RESOURCE_NOT_FOUND，503 TOOLCHAIN_MISSING／REGISTRY_UNREACHABLE。MCP 另有 BROKEN_CONFIG／AUTH_REQUIRED／CONNECT_TIMEOUT，扩展有 EXTENSION_LOAD_FAILED。不要用一个 HTTP 400 承载所有故障。
5. **实现边界。** 第一批修 A1/A2/A3 和持久回执，第二批做 MCP 配置和分服务器状态、资源详情与停用。只复用现有 Pi 管理器、资源加载器和 MCP 运行时。在 harness/native.ts 附近收口必要的 Pi 1.5.2 适配，不让 server、客户端或 web import SDK，也不解析终端排版。可将 Pi 原生 mcp list --json 复用为显式探测，现有会话则用其实际运行时状态。无须注册中心、依赖解析器或常驻探测连接池。

## 6. 复现与边界

在审计工作目录运行 [audit.mjs](audit.mjs)，命令为 node audit.mjs 后加 core、net、faults、race、mcps、native、proxy、official、compat；第 7 节记录补充场景。外层设置本工作目录中的绝对 MIKU_HOME，脚本为每组子进程建立新的隔离目录。脚本假模型只接收本机请求；日志保留终态、选定的请求摘要、SSE 类型、PID 和 fixture 诊断，不打印连接 token。目录里的早期试跑不计作产品故障，以报告列出的证据为准。

未验证的结论包括官方 filesystem 真包运行（白名单阻止外部依赖）、Git 卸载活跃包或 clone 中断到一半、第三方 lifecycle 和复杂依赖图更新、带认证的代理与 CA、真实 OAuth、跨平台和挂死扩展／后代的广义无泄漏保证、恶意扩展或凭据泄漏、真实桌面实机体验及真实模型质量。没有写入仓库的开发与验收记录，遵守本轮只读约束。



## 7. 恢复后补测

恢复时检查了现有脚本、报告和逐场景终态。基线及 core、net、faults、race、mcps、native、proxy、official、compat 都已有可用结果，未重跑。另起两个独立目录补做以下未确认项。没有复用旧数据目录或清理其他审计的 PID。

| 缺口 | 补测结果 |
| --- | --- |
| Pi 原生工具列表是否有真正 JSON | 运行 pi mcp list --json，标准输出可直接 JSON.parse，混合配置退出 1。servers 中含 name、scope、source、enabled、exposure、transport、state、tools，失败项有 error。errors 单独列旧 SSE 配置错误，并有未信任项目提示。文档位置为 Pi docs/cli.md:350–354。**这是原生 CLI 的结构化探测，不是 Miku HTTP API，也不是现有会话的状态**。transport 可能包含原始命令／URL，不应原样下发给前端。 |
| 项目 MCP 配置、项目信任及热应用 | 只在自写 fixture 的工作目录内创建 .pi/mcp.json。首次执行等待 select，尚无 MCP 进程。经 HTTP 明确选“只信任此会话”后，工具成功调用。只把项目配置改为 enabled:false，下一轮仍调用旧工具。/reload 后 /mcp 显示 disabled，工具消失，重启用后再次调用成功。可直接归因到 src/harness/pi.ts:228–247 的 stamp，以及 Pi mcp/index.js:972–1009 在 session_start 读配置。 |
| Windows wrapper 后代清理 | 上述项目测试特意用 Node 包一层 wrapper 托管真正 stdio 子进程。禁用后 /reload 使所记录的 wrapper 与其 child PID 都退出。重新启用，再正常 /shutdown，第二对 PID 也退出。只是正常退出样例，不外推至 npx、异常阻塞或所有平台。 |
| 已登记 npm 固定版本能否改变 | 官方 @earendil-works/pi-telemetry 先明确装 1.5.2，包文件自报 1.5.2；原生 pi update npm:…@1.5.2 报 already up to date，未漂移。通过 Miku POST install 显式提交 1.6.0，落盘版本成 1.6.0，GET 只剩一条新来源，卸载后包路径消失。实测的是更换 pin，不是 Miku 专用的 update，也未验证浮动版本或 Git ref 更新。 |

证据 [edge](edge-GbTmlM/results.jsonl) · [versions](versions-stHsmo/results.jsonl)。官方 filesystem 安装限制仍成立。官方 TypeScript SDK 两份 stdio 测试 fixture 也显式依赖 zod，未执行，不把自写协议 fixture 写成官方实装。

