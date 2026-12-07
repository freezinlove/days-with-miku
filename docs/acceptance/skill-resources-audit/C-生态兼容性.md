# 审计 C · 外部 Skill、插件与 MCP 兼容性

**结论：开放 Skill、Pi 原生包和兼容的 MCP 已有可工作的执行底座，但通用「安装扩展」还不是可靠的生态导入入口。** 最高优先级问题是「已安装」有时只表示路径已登记。装一个标准单 Skill 目录或空目录可以立即报成功，却让主对话和 worker 在下一轮初始化失败。外部插件即使能读到 `skills/`，其命令、hook 和内嵌 MCP 也可能静默丢失。

## 1. 审计条件与证据

- 2026-12-04，Windows、Node 24.14.0、Miku HEAD `dee49683a45d0140a3a997fc4fc4500165dac5d4`、Pi 1.5.2。使用现有 `dist/`，经真实 Miku 后端、HTTP/SSE 和独立 Pi 子进程执行。未重建、未改跟踪文件。已阅读仓库约定、README 指定两节、实施指南、产品 §8／§12.5、Skill 自进化审计与本地 Pi 文档。
- 应用运行使用审计目录内绝对 `MIKU_HOME`、隔离 Pi 与用户主目录。未读写真实 Miku 数据或凭据；实际用户的 Codex 目录只查看了许可范围内的目录结构及清单键名，不转录内容。假模型按 `tests/model-fixture.ts` 使用本机 OpenAI Completions SSE，MCP 也只连接本机。
- 核心结果在 [isolated-extra/evidence.jsonl](isolated-extra/evidence.jsonl)，补充重复证据在 [isolated-verified/evidence.jsonl](isolated-verified/evidence.jsonl)。关机后复核，两轮均有最终健康检查及最终资源列表。复跑 [check-evidence.mjs](check-evidence.mjs) 的 **9 组证据断言均通过**。早期 `isolated-main` 的混合包阶段被负例阻断，不用它判断插件兼容性。下文以 `label` 指向实测。若需重跑，用 [audit-c.mjs](audit-c.mjs) 并传入新后缀，例如 `node audit-c.mjs rerun`，旁边需保留 `upstream-anthropic/` 样本和原仓库现有构建。
- Anthropic 实物版本为 `6e83444ffacecd38b93d1be8381967de84a427f6`。MCP 官方 npm 参考包仅查了 registry 元数据。查询时的 `server-filesystem@2.4.1` 和 `server-everything@2.4.0` 依赖本机缺失且不在允许安装范围内的第三方包，所以未执行这些官方二进制。用本地无依赖 stdio/npm、Streamable HTTP 与旧 SSE fixture 验证对应协议。

## 2. 上游格式和安装方式

| 生态 | 格式与安装面 |
| --- | --- |
| Agent Skills | 每个 Skill 一个目录，根 `SKILL.md` 含 YAML `name`、`description`。名称最长 64、与目录名一致，说明非空且不超过 1024 字符。可带 `scripts/`、`references/`、`assets/` 和许可证。复制完整目录到宿主 Skill 搜索路径即可发现，按需载入正文。开放规范不定义安装脚本依赖或插件生命周期。[格式规范](https://agentskills.io/specification) · [Anthropic 样本](https://github.com/anthropics/skills/tree/6e83444ffacecd38b93d1be8381967de84a427f6) |
| Claude Code | 插件身份和组件路径在 `.claude-plugin/plugin.json`，市场索引另为 `.claude-plugin/marketplace.json`。可添加 marketplace 后按名称安装，开发可加载插件目录。常规组件是 `skills/`、`commands/*.md`、`agents/*.md`、`hooks/hooks.json`、`.mcp.json`，部分组件可在清单补充路径或内联。命令可带插件命名空间，MCP 或 hook 可用 `${CLAUDE_PLUGIN_ROOT}`。[清单参考](https://code.claude.com/docs/en/plugins/manifest-reference) · [实际安装样例](https://github.com/openai/openai-developers-for-claude) |
| OpenAI Codex | Skill 兼容开放规范。官方当前安装示例用项目/用户 `.agents/skills`，兼容资料及本机结构另有 `~/.codex/skills`。`agents/openai.yaml` 带名字、建议提示等宿主元数据。兼容插件用 `.codex-plugin/plugin.json`，声明相对 Skill 和 MCP 路径，常用 `./.mcp.json`，也可有 `hooks/hooks.json`。可移植 Agent Plugins 形式改用根 `plugin.json`、`mcp.json`、`skills/`。宿主可经插件目录或 `.agents/plugins/marketplace.json` 安装。独立 Codex MCP 的 `[mcp_servers.NAME]` TOML 与包内 JSON 是两件事。[官方 Skill 安装样例](https://developers.openai.com/api/reference/cli) · [插件打包](https://developers.openai.com/plugins/build/plugins) · [官方样本库](https://github.com/openai/plugins) |
| DeepSeek Harness | npm bundle 声明 `package.json#dsh.bundle.patch`，由 `cordis.patch.yml` 插入配置行。用 `dsh plugin add` 组合到 profile，本地开发也可用 `--patch`。Cordis 插件经 `name`、`inject`、`apply(ctx)` 提供服务、事件和可撤销 effect。Skills 由 provider 注册，可来自 `.dsh/skills`、`.agents/skills`、用户或自定义目录，也支持顶层 Markdown；普通 `SKILL.md` 可移植，provider 和宿主策略不可直接搬。[架构](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md) · [发布教程](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.md) · [Skill 子系统](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/skills.md) |
| Pi 1.5.2 | 接受本地路径、npm、Git/仓库 URL。包用 `package.json#pi` 显式声明组件，未声明资源时按 `extensions/`、`skills/`、`prompts/`、`themes/` 发现。JS/TS 扩展默认导出 Pi factory，可注册回调、工具、命令和 MCP。Markdown Prompt 支持 `/模板名`、`$1` 和 `$ARGUMENTS`，不同于 Skill 的 `/skill:名称`。见已安装包 `node_modules/@earendil-works/pi-coding-agent/docs/` 的 `packages.md`、`skills.md`、`extensions.md`、`prompt-templates.md`、`settings.md`、`sdk.md`、`mcp.md`。 |
| MCP 配置 | Claude Desktop 本地配置用 `mcpServers` 和 `command/args/env`。Claude 插件、Cursor 的相同 envelope 可包含 URL/headers，实际旧 SSE 支持随客户端变化。VS Code 旧 Local 模式使用 `.vscode/mcp.json` / profile 的 `servers`、`inputs` 和 `${input:…}`；新版 Copilot harness 的 `mcp-config.json` 和根 `.mcp.json` 支持 `mcpServers`，仍须核对变量、认证、传输。[Claude Desktop](https://modelcontextprotocol.io/docs/develop/connect-local-servers) · [Cursor 官方指南](https://cursor.com/guides/coding-agent-mcp) · [VS Code 配置参考](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) · [MCP 传输规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) |

## 3. 脚本化协议与工程验证

### Skill、插件、安装与移除

| 日志标签 | 实际结果 |
| --- | --- |
| `BASELINE`、三个 `/skill:…`、`PDF supporting script read` | `pdf`、`xlsx`、`brand-guidelines` 原样复制到隔离 `pi/skills`，三者进入实际模型请求的 `<available_skills>`，明确调用均展开正文及来源路径。PDF/XLSX 有 `scripts/` 和 `LICENSE.txt`，品牌指南仅正文/许可证。已用真实 Pi `read` 读到 PDF 支持脚本并传给假模型，未执行上游脚本。散装技能不在 `GET /resources` 的包列表。 |
| `BASELINE`、`/skill:BAD_name`、`/skill:missing-description`、`/skill:private-skill` | YAML 损坏或缺说明时跳过且有 SSE 诊断。缺名称回退目录名；含大写/下划线且与目录不一致的 `BAD_name` 警告后仍进入列表，可手动展开。1099 字符说明警告后完整进入模型请求。`disable-model-invocation: true` 隐藏模型目录条目，但手动命令仍可展开；不存在的 Skill 命令以原文字送模型。整仓另见一条 1068 字符警告。 |
| `ANTHROPIC GIT ROOT`、`install cli GitHub subdirectory URL`、`LOCAL SINGLE SKILL DIRECTORY` | 官方仓库根 URL 可安装，新增 16 个名字，三项与先放入的散装样本重名并告警，不重复暴露。GitHub `/tree/main/skills/pdf` 链接被整体拿去 clone，退出码 128；直接 `install` 本地 PDF 目录反而会被识为扩展入口并阻断初始化。现有单 Skill 正确入口是拷贝整个目录到 `pi/skills`。 |
| `MIXED PACKAGES`、`mixed /skill:…`、`package side effect observations` | 本地安了 Claude、Codex 兼容版和可移植版、DSH、Pi fixtures。外部插件内符合 Pi 名称的 `skills/` 均可加载；Claude/Codex 清单单列的 `extra-skills/`、DSH provider-only 目录未加载。Claude/Codex slash 原样传模型，没进入各宿主命令入口；所测 agent 不表现为可用能力。Claude/Codex 兼容版 hook 标记未生成，三款外部包都没有内嵌 MCP 连接。Codex `agents/openai.yaml` 不进入模型目录。隔离的 `~/.codex/skills`、`~/.dsh/skills` 独有名字未被发现；同格式 Skill 放进 `pi/skills` 及 `~/.agents/skills` 则可发现。 |
| `mixed /pi-native-cmd`、`mixed /pi-audit alpha beta`、`mixed /mcp`、`FORCED DSH EXTENSION` | 原生 Pi 包的启动 hook、注册命令、Skill、Prompt 和扩展注册 MCP 均生效。Prompt 实际展开为 `PI_NATIVE_PROMPT alpha \| alpha beta`，`pi_ext_mcp` 显示已连接、1 tool。把 DSH 命名导出改挂到 `pi.extensions` 得到 `does not export a valid factory function`。 |
| `EMPTY DIRECTORY BLOCKS WORK`、`EMPTY DIRECTORY COMPANION`、`REMOVAL SAME SESSION`、`POST REMOVAL HEALTH` | 只有 `noop.txt` 的目录与强挂的 DSH JS 均能登记成功，此后初始化出错。空目录实测主对话和新 worker 均 failed、零模型请求，移除后成功返回。用 CLI 卸载 Claude、HTTP 移除 Codex 兼容插件，原 session 下一轮不再列它们的 Skill。原本地来源目录、手工安装的散装 PDF 未删。不存在的路径在安装时立即报错。 |

### Pi MCP 的实际 schema

Pi 从 `pi/mcp.json` 的 `mcpServers` 读取名称→配置，另支持顶层 `autoEnableCodemode`。`type` 可缺省，显式仅 `stdio` / `http` / `streamable-http`。stdio 形态以 `command` 为单个启动命令，`args` 字符串数组，`env` 字符串映射，可选 `cwd`。Streamable HTTP 用 `url` 及可选 `headers`／`oauth`。普通选项包括 `enabled`、`description`、`timeout`、`exposure` / `toolExposure`。项目的可信覆盖和扩展注册是不同来源，项目信任流程本次未跑。

`env` 和 `headers` 支持 `${NAME}`；`command`、`args`、`cwd` 只做家目录展开／路径解析，不做同式变量插值。Pi 还支持整项 `!command` 求值，导入预览不应靠执行外部命令判断格式。源代码见依赖下 `pi-coding-agent/dist/extensions/mcp/config.js:42–91`、`dist/extensions/mcp/runtime.js:44–71`、`dist/core/mcp-servers.js:125–144`，及 `pi-mcp/dist/config.js:24–80`。

| 输入 / 传输 | 实测状态 |
| --- | --- |
| Claude Desktop 原样 `mcpServers`，stdio，无 Pi 专属字段 | `RAW CLAUDE /mcp` 显示 connected、1 tool (codemode)。测试 server 实收继承的环境、展开后的 env 标记；绝对脚本路径和项目参数都含空格，参数未拆段，工作目录是 worker 项目。 |
| Windows 裸 `npx` 与显式 `npx.cmd` | 两者均启动本地 npm bin fixture，保留空格路径，发现 1 个工具并成功调用 echo。此 Node/npm/Pi 组合无需额外写 `cmd /c`，Pi 确实用 `cross-spawn`（`pi-mcp/dist/transports/stdio.js:75–90`）。未验证显式 `cmd /c` 的转义，也不推断其他 PATH 环境皆可用。 |
| `type:http`＋header，JSON 响应 | `MCP MIXED /mcp` 显示已连接。服务器确认 `initialize`、`tools/list`、`tools/call` 都实收到展开头部标记，假模型收到 `AUDIT_ECHO:http`。 |
| `type:streamable-http`＋POST 的 event stream 响应 | 连接、发现、调用均通，收到 `AUDIT_ECHO:event_http`。这是 Streamable HTTP 可用的响应形式，与旧 SSE transport 不同。 |
| 旧 `type:sse` 或仅填旧 `/sse` URL | 显式旧 SSE 被配置校验拒绝；无 type 时 Pi 发 POST `initialize`，旧端点 405，无 GET 握手回退。坏 args、坏 URL 各有诊断，其他有效条目不受影响。 |
| VS Code Local `servers` 与 `${input:…}` | 原样拷贝没有对应服务器，也没有报错；仅把 envelope 换成 `mcpServers` 后普通项能连。保留 VS Code 输入占位的鉴权探针 403，改用 Pi 环境引用后成功。在 VS Code 客户端本身未运行。 |
| 包内 Claude `.mcp.json` | 安装不加载内嵌文件；手工复制含 `${CLAUDE_PLUGIN_ROOT}` 的条目，Node 收到字面路径，连接关闭。改为该安装目录下绝对脚本路径后已连接、1 tool。Codex 包内两个 JSON 变体同样不自动加载。 |
| 声明 vs 发现 | 默认 `codemode` 下，连接成功不代表每个 MCP 工具列在模型顶层函数中。显式 `direct` 下验证了直启 stdio、两种 Windows npm 启动、两种 HTTP 响应共 **5 条**实际 echo 路径。真实模型能否自主找工具未验证。 |



### 关机恢复后补测

只补做了此前未验证的两个具体场景，没有重跑已有可靠日志的部分。证据在 [isolated-recovery-gap/evidence.jsonl](isolated-recovery-gap/evidence.jsonl)，脚本为 [audit-recovery-gap.mjs](audit-recovery-gap.mjs)。

- **手工迁移可行的交集。** 用原生 `package.json#pi.skills` 显式映射非约定目录，另把原本不识别的 Claude 纯文本 `commands/*.md` 原样放入 `prompts/`。两者均可安装，`/skill:converted-skill` 展开；`/converted-command alpha beta` 实际传给模型 `CLAUDE_COMMAND_BODY alpha beta`。仅证明纯文本与简单参数，不证明 Claude 命名空间、复杂动态命令或工具权限可等价转换。
- **只有市场索引的真实常见布局也是阻断输入。** 仿 marketplace 根仅有 `.claude-plugin/marketplace.json` 和下层 `plugins/<name>/skills/`。以根目录安装退出码为 0 并登记，之后 worker 在模型请求前报扩展模块找不到；卸载后下一轮正常。它与单 Skill 的错误路径同根，不能建议用户把任意外部 marketplace 根直接输进 Pi 安装器。

## 4. 兼容性矩阵

**即插**限该组件与列明入口。**静默**指回执成功、组件未加载且未解释。**手改**指搬到 Pi 约定位置或改写后可用。**不支持**指宿主语义未接入。破折号表示此格式没有该组件。工程证据见第 3 节。

| 来源格式／入口 | Skill | Slash command | Subagent | Hook | MCP | 扩展代码 | Prompt 模板 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 开放 Skill → `pi/skills` | **即插**，三件真实样本 | **即插** `/skill:名` | — | — | — | 脚本仅为支持文件 | — |
| Anthropic Git 根 → install | **即插**，整仓；子目录链接**手改**，下载后的单目录不可直接 install | **即插**，Pi Skill 命令 | — | — | — | — | — |
| Claude Code 插件根 → install | **即插**仅 `skills/`；清单附加路径**静默** | `commands/` **静默**；纯文本**手改**可用 | 所测 `agents/` **静默**，宿主语义不支持 | `hooks/hooks.json` **静默** | 包内**静默**；合规条目**手改**可连 | 非 Pi 宿主行为**不支持** | 素文本命令**手改**成 Pi prompt 已测 |
| Claude marketplace 根 → install | **不支持**索引解析，所测实例登记后阻断 | 同左 | 同左 | 同左 | 同左 | 同左 | 同左 |
| Codex 单 Skill | Pi 或共享 Agents 目录**即插**；Codex 专有目录**手改** | Pi `/skill:名` **即插**，不等于 Codex `$skill` | — | — | — | — | `agents/openai.yaml` 不是 Pi Prompt |
| Codex 兼容版／可移植插件 → install | **即插**仅约定 `skills/`；兼容清单路径及元数据**静默** | 兼容版所测 `commands/` **静默** | 所测 `agents/*.toml` **静默**，宿主语义不支持 | 兼容格式的 hook **静默**；可移植 hook 未验证 | 包内两种 JSON **静默**，兼容项需显式迁移 | 非 Pi 运行时**不支持**，应用映射未验证 | 宿主默认提示不是 Pi Prompt |
| DeepSeek bundle → install | **即插**只限恰在 `skills/` 的标准 Skill；provider **静默**；`.dsh/skills` **手改** | Cordis 命令**不支持**，未单测命令 | DSH 调度**不支持** | Cordis/宿主事件**不支持** | provider **不支持**，独立配置视 Pi 形态 | patch/`apply(ctx)` **静默**，强挂 Pi 报错 | 宿主 prompt section **不支持** |
| Pi 原生本地包 → install | **即插** | **即插**，文本命令已测 | 无内建的外来声明式格式 | **即插**，session_start 已测 | **即插**，扩展注册已测 | **即插**，Pi factory；原生 TUI 组件不在此结论 | **即插**，参数展开已测 |
| Claude Desktop／Cursor 形态 → `pi/mcp.json` | — | — | — | — | **即插** stdio / Streamable HTTP；旧 SSE **不支持** | — | — |
| VS Code Local ／ Codex 独立 MCP | — | — | — | — | **手改**。VS Code envelope/变量已测，Codex TOML 仅文档确认。新版 Copilot 普通 `mcpServers` 条目同上 | — | — |

## 5. 发现与验收建议

优先级按影响评定，P0 为阻断，P1 为明显影响体验或可靠性，P2 为打磨。

| 问题与优先级 | 现象、复现与位置 | 建议改法 | 建议验收 |
| --- | --- | --- | --- |
| **P0 · 无效共享安装阻断主对话与 worker** | `install` 一个只有 `noop.txt` 的目录、官方单 Skill PDF 目录或市场索引根，显示已安装，下一轮初始化报找不到扩展模块。强挂 DSH factory 也会在初始化失败。代码：`src/harness/resources.ts:39–54` 只用路径/登记情况，依赖 `pi-coding-agent/dist/core/package-manager.js:1195–1210,2000–2035` 无约定资源根时回退扩展，`src/harness/pi.ts:273–293` 拒绝损坏运行时。 | 安装前先区分普通路径、单 Skill、已知外来插件和 Pi 扩展。对可静态认定不兼容的请求不提交共享设置。对有效形态但运行失败的扩展，记录故障及移除入口，失败的安装变更不得让已工作的配置停摆。不执行扩展代码来渲染资源列表。 | 空目录、PDF 单目录、嵌套市场根、错 factory 样例不能静默宣称可用。安装失败后主对话、新 worker 仍能跑假模型；移除或纠正来源不要求清数据。保持有效 Pi 扩展继续加载。 |
| **P1 · 响应缺少组件级结果，外来包静默丢件** | 包回执成功，但清单 Skill、命令、agent、hook、MCP 被忽略。`web/ui/settings.js:30–34,67–70` 只显示来源和二元安装状态；HTTP 契约见 `src/server.ts:100,219–222`。 | `/resources` 展示登记、发现项、被跳过项和运行诊断，先做只读识别，再按需转换。Claude/Codex 优先照搬完整标准 Skill 和结构兼容的 MCP，并只在明确可保真时转换纯文本命令。不默认移植 hook、subagent、动态命令或宿主权限语义。 | 本地丰富 fixtures、[Claude 公开样例](https://github.com/openai/openai-developers-for-claude) 和 [Codex 官方插件](https://github.com/openai/plugins) 可区分包根与市场索引。预览与 `/skill:名`、`/mcp` 结果一致，零可用组件不会显示笼统成功，未支持件不被执行。 |
| **P1 · 最常见的单 Skill GitHub URL 无法直接装** | Anthropic PDF 的 `/tree/main/skills/pdf` 被当仓库 clone、退出码 128；本地单 Skill 目录落入 P0。`src/client.ts:9–13` 只解析相对本地路径；`src/harness/resources.ts:50–52` 直接转交 Pi。 | 单独识别「导入一个 Skill」，接收本地 `SKILL.md` 目录与 GitHub 子目录 URL。解析 repo、ref 和相对子路径，只导入所选目录和支持文件，沿用 Pi 发现规则；全仓安装仍走 Pi。 | 固定 commit 的 Anthropic PDF、XLSX、品牌指南分别只出现一个选定 Skill，保留 scripts/reference/license，不跑下载样本脚本；不存在的 ref、越界路径和同名冲突不留下半成品。移除时不删除外部原件或其他包。 |
| **P1 · MCP 迁移缺少格式识别与连接状态** | VS Code `servers` 原样被静默忽略；`${input:marker}` 鉴权不通；Claude 插件根变量以字面路径传入。旧 SSE 有报错，但仅 URL 时只看到 405。源码见 Pi `dist/extensions/mcp/config.js:42–91`、`dist/extensions/mcp/runtime.js:44–71`。桌面扩展页未消费 MCP 逐项状态，属代码检查。 | MCP JSON 粘贴预览识别 `mcpServers` / `servers`，明确变量映射、插件相对根与冲突，不猜用户凭据，也不把旧 URL 擅自换成另一地址。复用 Pi schema 与连接诊断。 | 局部 fixture 作日常回归，再用来源限制允许时的官方 [server-filesystem](https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem) 和 [server-everything](https://github.com/modelcontextprotocol/servers/tree/main/src/everything)。分别测 Windows npm shim、空格、env、HTTP headers、纯旧 SSE 拒绝和混合好坏配置。界面区分已保存、已连通、工具数量和具体错误。 |
| **P2 · Skill 校验结果和未知命令不够可追溯** | YAML/缺说明被跳过，其他违规仍可加载，超长说明实际进入请求。`src/harness/pi.ts:278` 只转发诊断文本，没有带文件路径。未知命令当原文交给模型，见 Pi `dist/core/skills.js:207–265,275–301` 和 `dist/core/agent-session.js:1807–1837`。 | 导入预览带来源文件、采用名称、警告或阻断原因。保持 Pi 的正常宽容加载，但产品中明确的 Skill 调用入口应指示未加载，别用假模型/真实模型回话代替加载证明。 | 可从提示定位错误 YAML、缺说明、错名、超长说明对应的文件。兼容加载不被偷偷收紧，未知 Skill 不会呈现为执行成功。 |

## 6. 推荐的产品顺序与模块归属

1. **先修 P0 和资源可见性。** 在 `src/harness/` 的现有资源入口做识别、预览、登记与 Pi 重用。`src/server.ts`、`src/client.ts` 和 transport 类型负责传输结果，Electron/web/TUI 显示同一状态，仍从现有 bridge 和 HTTP/SSE 访问，不让前端直接调用 SDK。诊断与资源修改仍不由模型替用户确认。
2. **再做单 Skill 导入与 MCP JSON 转换。** 两者对最多实测成功的格式只需薄转换，优先于完整外来插件导入。可改用受管目录或原生 Pi 路径表示，但不引入第二套依赖解析、注册中心、MCP 客户端或连接池。项目授权沿用 Pi 与现有交互。
3. **随后支持 Claude/Codex 的实际交集。** 标准 Skill、兼容 MCP、纯文字命令可导入，复用 Pi 包清单或现有目录。复杂 hook、agents、动态命令和宿主组件明确列为跳过。DeepSeek 只导入其开放格式 Skill，不挂 Cordis 补丁、不重建另一套 Agent 体系。用 DSH 官方 bundle 教程为结构负例，不安装其运行时。
4. **导入和复盘要说明哪个文件会被改。** 产品 §8 延用候选审批，§12.5 延用 Pi 资源。代码观察，`src/harness/pi.ts:419` 给技能工具的是实际解析路径，`src/skills/index.ts:86–92,118–140` 用该路径准备候选，不应假设本地包都被复制或只读。新增导入应清楚标明原始源与用户可改副本，升级、卸载或待审冲突应可解释。建议用本地 fixture 补回归 —— 已导入技能能审改、撤回，且不动外部原件、已卸载版本或无关目录。**本场没有实际跑候选审批。**

## 7. 真实体验与未验证项

- **需真实模型验证**：模型会不会主动选对技能、正确执行脚本、在默认 codemode 下找到合适工具、用它们实际交付 PDF/XLSX 等任务，以及自进化候选是否能改进后续工作。假模型只证明载入、参数与调用链，不代表任务质量。
- **未验证**：实机 Electron 连贯性、真实用户操作、OAuth、外网远端 MCP/代理、官方 npm MCP 可执行程序及其依赖、公开 Pi npm 扩展、跨平台安装与所有失败恢复。桌面“已安装”文字和数据依赖来自代码检查，未将其表述为真人界面验收。

