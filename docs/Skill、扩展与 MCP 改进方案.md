# Skill、扩展与 MCP 改进方案

2026-12-05 修订。依据是 HEAD `dee4968` 的四份独立审计：后端资源与 MCP（A）、Skill 自进化（B）、生态兼容（C）、桌面与 TUI 体验（D）。审计由 Codex CLI（gpt-6.2-sol）在隔离的 `MIKU_HOME`、假模型和本机 fixture 下完成，原文与截图见 [skill-resources-audit/](acceptance/skill-resources-audit/)。

本版按以下取舍重写：**能复用 Pi 和现有路径就不新建机制；冗余约束和重复路径不做；更好的做法和真实缺陷的修复保留；前端只展示后端给出的结论。** 与最初版本相比删掉和保留的内容见第 6 节。

**口径。** 下文的“实测”指脚本化协议与工程实测。真实付费模型、OAuth、官方 MCP npm 可执行包、真实网络安装全链和读屏软件都**未验证**。

## 1 现状与根因

底座是对的：开放 Skill、Pi 原生包、stdio 与 Streamable HTTP MCP 都能实际工作，候选审批的暂存、扫描、冲突保护、撤回和续办也已扎实。问题集中在三处：

1. **一个坏资源让所有会话停摆（P0）。** 普通 Skill 目录、空目录或插件市场根目录从「安装扩展」进入后，都会显示“已安装”。下一轮主对话和全部 worker 失败，聊天里出现英文堆栈。
   - 根因有两层。第一，Pi 把没有约定资源的目录当成扩展入口。第二，Pi 的扩展加载器本来会**跳过失败项并记录错误**，但 Miku 在 `src/harness/pi.ts` 的严格诊断把这些错误重新抛出，于是整个会话初始化失败。
2. **桌面只能管理 Pi 包。** 没有 Skill 清单，没有 MCP 页面；“已安装”只是一个布尔值，看不出包里有什么、哪一项坏了。
3. **自进化在桌面断链。**
   - 候选的“理由”是 `create foo` 这样的动作串，看不懂。
   - 小点 5 分钟才轮询一次。
   - 复盘的状态被前端丢弃，“没有新做法”和“被扫描拦下”看起来一样。
   - 候选可能原地改写包内或外部的 Skill。
   - `/reload` 后，产品工具看到的 Skill 目录是旧的。

## 2 已定的取舍

- 坏的共享扩展**隔离并继续会话**，用一行系统文字告知。项目扩展和明确请求的扩展维持现状。README 中“损坏扩展导致本次初始化失败”一句要同步修改。
- **不加**「请她复盘」按钮。用自然语言请她复盘就可以（已实测可用）；桌面只补上复盘状态的展示。
- 她提到候选时用 `miku:skill/<id>` 链接，**复用聊天里现有的链接点击路径**，点击打开候选面板。
- **跨生态兼容只做 MCP 和 Skill 两个通用标准。** plugin 没有跨工具的通用协议：Claude Code、Codex 是各自定义的声明式打包，Pi 扩展和 DeepSeek Harness 是绑定宿主 API 的代码插件。所以不做任何别家 plugin 的格式转换。别家插件里放在约定 `skills/` 目录的标准 Skill，Pi 本来就会加载，添加结果会如实列出加载了什么。Pi 自己的包（含扩展）照常支持，它属于 Pi 原生能力，不是跨生态兼容。

## 3 后端（只碰 harness、skills、work、companion 与少量 server 胶水）

### 3.1 止血：一批小改动，全部按实测问题对应

| 改动 | 位置 | 做法 |
| --- | --- | --- |
| 坏扩展隔离 | `src/harness/pi.ts` 的 `diagnostics(true)` | 扩展错误只带路径。路径属于共享资源（在 `pi/` 目录下，或对应 `resolve()` 中 `scope === 'user'` 的条目）时，不再抛出，改发 warning notice：“扩展『X』加载失败，已跳过”。Pi 本来就已跳过它，Miku 不再做二次阻断。其他错误保持严格 |
| 登记前检查 | `src/harness/resources.ts` | Pi 的 `installAndPersist` 实际是两步：`install()` 把来源取到本地（npm install、Git clone，本地路径不动），`addSourceToSettings()` 写进共享设置，之后所有会话都会加载它。现在一次调用做完两步，所以“取到了”就算“已安装”。改为拆开两步，中间用 `packageManager.resolve()`（不执行代码）查看这个来源能产出什么资源：<br>• 根目录有 `SKILL.md`：不当包，按 Skill 导入（3.2）<br>• 什么资源都没有：不写设置，删除已下载内容，报“这不是 Pi 包”<br>• 正常的 Pi 包：照常写设置<br>不写自己的类型识别器。结构有效、但运行时才报错的扩展仍会登记，首次加载时由上一行的隔离处理，清单中标为加载失败（不试运行扩展） |
| 错误提示能操作 | 同上 | 把缺 npm、缺 Git（`ENOENT`）、版本不存在、网络不通这几种已知失败翻译成人话，例如“没有找到 Git，请安装后重试”，不再只给 `npm code 1`。settings JSON 损坏时，透传 Pi 带文件位置的原始错误，不再用笼统提示 |
| 不丢原生写入 | 同上 | 安装完成后重新创建 SettingsManager 再持久化，避免慢安装期间用旧的内存配置覆盖原生 `pi install` 或手工编辑 |
| 在用包不删 | `src/server.ts` 胶水 | 有运行中的工作时，拒绝移除 npm/Git 来源的包，提示“结束后再移除”。本地包只是取消引用，不受影响。README 本来就要求这样操作，现在由代码保证 |
| 项目 MCP 变更生效 | `src/harness/pi.ts` 运行时指纹 | 指纹中加入项目 `.pi/mcp.json`，一行改动 |
| 候选不改别人的 Skill | `src/skills/index.ts` | `skill_manage` 只允许修改 Miku 共享目录 `pi/skills` 下的 Skill。包内、`~/.agents/skills` 和项目 Skill 只能读，写入时提示改为新建一个 Skill。不做派生机制，模型本来就能 `create` |
| Skill 目录同步 | `src/harness/pi.ts`、`src/work/index.ts` | 产品工具改为每次调用时取当前 loader 的清单，不用打开时的快照 |
| 名称一致 | `src/skills/index.ts` | 新建时检查目录名与 frontmatter `name` 一致；编辑时不允许把 `name` 改成空值或非法值 |
| 复盘状态如实 | `src/work/index.ts` | 复盘中有错误通知且没有产生候选时，状态写“未能提交改动：原因”，不再写“没有新候选” |
| `/reload` 回执如实 | `src/harness/pi.ts` | 重载时有扩展加载失败的，回执写明失败项，不再说“工具连接已重建”。隔离坏扩展之后这种情况会更常见 |
| 关注点不被吞 | `src/work/skill-reviews.ts`、`src/work/index.ts` | 修复审计 B 复现的 bug：复盘进行中登记了新的关注点，当前复盘失败后，这个关注点静默挂起，既不排队也不报告。改为当前复盘结束（无论成败）后，把登记的关注点排成下一次复盘 |
| 扫描不会卡住 | `src/skills/hermes.ts` | Python 扫描桥加超时。超时按扫描失败处理，候选不落盘，并给出原因 |

**验收。**
- 空目录、Anthropic 官方 PDF 单 Skill 目录、市场根目录和错误 factory 的扩展，都不会被登记成包。
- 对已有的坏登记，主对话和新旧 worker 用假模型仍能完成一轮，只多出一条系统提示。
- 慢安装期间，原生 `pi install` 写入的条目不会丢。
- 运行中移除 npm 包会被拒绝，进行中的回合不受影响。
- 候选不能修改包内和外部的 Skill；`/reload` 前后 Pi 系统提示与 `skill_view` 看到的目录一致；名称不一致的候选在暂存时就被拒绝。
- 扫描拦截时，复盘状态不再显示为“没有新候选”。
- 缺 npm、缺 Git、版本不存在、网络不通、settings 损坏各自给出不同的提示。
- 带坏扩展执行 `/reload`，回执列出失败项。
- 复盘失败后，此前登记的关注点会排成下一次复盘。
- 用挂起的假扫描进程测试，超时后给出原因，且没有写入任何文件。
- 现有 `tests/resources.test.ts`、`tests/pi.test.ts`、`tests/skills.test.ts` 继续通过，并为以上每条补一个回归用例。

### 3.2 资源清单与添加

**清单不自建模型，直接用 Pi 的结果。** `GET /resources` 在现有返回之上增加 `items` 数组：

- 用 `packageManager.resolve()` 取得所有扩展、Skill 和 prompt 的路径、启用状态与来源（`source`/`scope`/`origin`）。这一步不执行任何代码。
- Skill 的名称和描述用 Pi 公开的 `loadSkills` 解析。
- MCP 直接读 `mcp.json` 中的名称和 `enabled`。
- 最近一次加载失败的信息由子进程诊断带回，harness 按路径记在内存里。
- 每行字段以附录的 `ResourceItem` 为准：`{id, kind, name, summary?, source, editable?, path?, contents?, status, error?}`。`status` 只有五种：`ok`、`disabled`、`missing`、`failed`、`installing`。`editable` 只在 Skill 位于 `pi/skills` 时为真。

**添加只有一个入口。** `POST /resources {action:'add', source}`，由后端按确定的规则分派：

| 输入 | 处理 |
| --- | --- |
| 以 `{` 开头的 JSON | 按 `mcpServers`、VS Code 的 `servers`（同一结构，只是外层键名不同，当作别名接收）或裸的 `{名称: 配置}` 合并进 `mcp.json`，同名时报冲突。VS Code 的 `${input:…}` 变量、Codex TOML 和旧 SSE 不转换，遇到时直接说明不支持 |
| GitHub `…/tree/<ref>/<子路径>` 链接 | 浅克隆加稀疏检出后，只把该 Skill 目录（含 scripts/references/assets/LICENSE）复制进 `pi/skills/<name>` |
| 本地目录或 `SKILL.md`，根目录有 `SKILL.md` | 复制进 `pi/skills/<name>`。复制后归 Miku 所有，可以编辑，也可以被复盘改进 |
| 其他（本地包、`npm:`、Git、裸包名） | 走 3.1 的“检查后登记”。裸包名自动补 `npm:` |

**其他动作**沿用同一个接口：`remove`；MCP 的 `enable`/`disable`（写 `enabled` 字段）；MCP 的 `check`。`check` 只在用户点击时调用 Pi 原生的 `pi mcp list --json`，返回每个服务器的状态、工具名和错误。这个调用作为与 Pi 版本绑定的辅助函数放进 `src/harness/native.ts`。输出里去掉 `env`、`headers` 和命令行原文，不做常驻探测。

**添加结果列出带来了什么。** 结果中列出这个来源带来的 Skill、prompt 和扩展。有扩展时注明“会以你的权限运行代码”，并可立即移除。不做安装前的预览：远程包要先下载才能预览，代价与收益不成比例。

**安装在后台进行。** `POST` 做完来源分派和本地校验后立即返回，安装在后台继续：
- 期间 `GET /resources` 的列表里出现一行 `installing`；失败时这一行变为 `failed` 并带原因，直到用户移除或重试。
- 完成或失败时，在现有事件流里发一个不带数据的 `type: 'resources'` 事件（与 3.3 的 `skills` 事件同一机制），前端收到后重新拉取。
- 安装状态只放在内存里：只有安装成功才写设置，后台重启不会留下脏登记，所以不需要操作 ID、幂等键或持久化的操作记录。
- 同一来源正在安装时，再次提交直接返回“已在安装”；后台已有的 `changing` 标志防止并发修改。
- 这样桌面转发的 60 秒超时不再影响安装，也不会出现“界面显示超时、后台实际成功”。

**验收。**
- 回归语料逐项得到“可用”或明确的“不支持及原因”，不再出现“显示成功、实际没加载”。语料包括：Anthropic skills 固定 commit 中的 pdf、xlsx、brand-guidelines；Claude Desktop 格式的 `mcpServers` 片段；本地 Pi 包；空目录；坏扩展；混合好坏的 MCP；中文和空格路径。
- 清单能区分正常、已停用、缺失、加载失败和正在安装。
- 慢安装期间关闭再打开设置页，仍能看到「正在安装」，完成后自动变为最终状态；重复提交只启动一次安装器。
- VS Code `servers` 格式的片段可以直接导入。
- MCP 的检查结果里没有任何密钥。

### 3.3 自进化

| 改动 | 做法 |
| --- | --- |
| 人能读懂的说明 | `skill_manage` 加一个可选的 `rationale` 字符串，由模型用一句话说明，界面标为“她的说明”。标题和摘要取自候选改动后 frontmatter 中的 `name` 与 `description`。来源任务已经有了 |
| 实时小点 | 候选新增或状态变化时，work 在现有事件流里发一个 `type: 'skills'` 事件，不带数据。前端收到后重新拉取 `/skills` |
| 正文中标出新增 | 详情 diff 用 `createTwoFilesPatch` 的大 `context` 生成，就是“完整正文，新增部分标出”，符合设计文档 8.5，不必另做一个正文视图 |
| 只提一次 | 候选记录 `mentioned`。空闲搭话（`ownTimePrompt`，已有闲时与频率控制）提交时，把尚未提过的待确认候选（id、标题、一句摘要）附在提示后面，提交后即标记为已提过。要不要提、怎么提由她决定；需要链接时用 `miku:skill/<id>`。提示文本放在 companion |

**验收。**
- 尾回复为空或不相关时，说明仍来自事实和 `rationale`，而不是动作串。
- 候选落库后，小点和已打开的面板 1 秒内更新。
- 同一候选在重连、重开窗口和多次空闲搭话中最多出现一次。
- 她的措辞和时机需要真实模型验证。

## 4 前端（只改 web/，桥接沿用通用转发）

| 位置 | 改动 |
| --- | --- |
| 新建 `web/ui/resources.js` | 替换设置里的「扩展」页，名称改为「工具与扩展」。<br>• **列表**：一个列表按 Skill / Pi 包 / MCP 分组（与「做法」的分组方式相同），不做标签页。每行是状态点、名称、一句用途和一条状态。<br>• **添加**：页底一个输入框，提示可接受的写法。<br>• **详情**：作为子面板，与候选详情相同的导航方式。Skill 显示正文（用现有 markdown 渲染），可编辑的 Skill 提供「用编辑器打开」（`desktop.shell`）；包显示它带来的 Skill 与扩展；MCP 提供停用/启用和「检查连接」（显示工具或错误）。所有类型都可以移除 |
| `web/ui/settings.js` | 删掉 `ext` 视图，挂载上述模块。保留「打开配置文件夹」作为专家出口 |
| `web/ui/skills.js` | 列表显示标题和一句摘要。顶部一行显示最近的复盘状态，取自 `/skills` 已经返回的 `reviews`。<br>详情依次显示：她的说明；来自哪个任务（点击用现有 `onOpenTask` 打开）；正文，新增部分标出；检查结果。<br>冲突时显示后端已经返回、前端目前没用的 `conflicts` 差异。applying/reverting 状态补上分组和「继续」按钮（再次调用 approve 或 undo，后端已支持续办）。「先不用」与「恢复原来的」旁各加一行说明 |
| `web/ui/result-tabs.js` | 把 diff 行渲染函数导出，供 skills.js 复用 |
| `web/app/main.js` | 去掉 5 分钟轮询，改为收到 `skills` 事件时刷新小点；收到 `resources` 事件时，若「工具与扩展」页打开着就重新拉取。`onLink` 增加一个 `miku:` 分支：`miku:skill/<id>` 打开候选详情，`miku:settings/resources` 打开工具与扩展页 |
| `web/ui/chat.js` | 主 Agent 运行中带 `link` 的通知显示为一行系统文字，附「去查看」，点击沿用同一个 `onLink`。运行失败只显示错误的第一行，完整内容放在悬停提示里，不再把堆栈铺进聊天 |
| `web/ui/panel.js` | 在 nav 中统一处理焦点：打开时聚焦标题，返回时回到触发点，后台刷新不抢焦点 |
| `web/style.css` | 列表网格改为 `minmax(0,1fr)`，标题截断，diff 可折行，小字对比度提高到 4.5:1，加焦点环 |
| 共同规则 | 请求进行中禁用按钮；响应回来时如果用户已离开该页，只刷新数据，不切回页面。安装中的条目以列表中的「正在安装」一行呈现，不显示全局进度 |

面板遮挡人物的问题暂不处理。TUI 在 `/resources` 消费同一份 `items`，并把 `/mcp` 写进帮助，不另写逻辑。

**验收**：按 `scripts/check-desktop*.mjs` 的方式，用隔离 profile 和假模型脚本化复核，另在真机上各走一遍。

| 编号 | 场景 | 通过标准 |
| --- | --- | --- |
| F1 | 装网上的 Skill、加 MCP、看看装了什么、移除、处理新做法、看或改已启用的 Skill | 全部在桌面完成，**不需要命令行或手改 JSON**，从房间出发不超过 4 次点击（不计输入） |
| F2 | 5 秒和 65 秒的安装、失败、快速切换页面、安装中关闭再打开设置 | 只执行一次安装；界面不被拉回原页；「正在安装」一行在重开后仍在，完成后变为最终状态 |
| F3 | 25 个候选、超长标题、5 个文件共 400 多行的 diff，在 1600×900 和 960×540、125% 缩放下 | 列表与面板 `scrollWidth ≤ clientWidth + 1`；首屏能看到影响范围和操作按钮 |
| F4 | 只用键盘走完设置和做法两条流程 | 焦点从不落到 `BODY`；正文与必要小字的对比度 ≥ 4.5:1 |
| F5 | 冲突、applying、reverting 三种状态的候选 | 能看到冲突差异；继续操作必须由用户明确点击；人工改过的文件不被覆盖 |
| F6 | 坏资源和她提到候选 | 聊天中只有一行系统文字，没有堆栈；两种链接都打开正确的面板 |

读屏软件（Narrator 或 NVDA）与强制颜色模式在最后一批各走一遍，作为补充检查，不列为必选验收。

## 5 实施顺序

1. **3.1 止血**，加上前端的共同规则、CSS 和焦点修复。不依赖新接口，可以先交付。
2. **3.2 加「工具与扩展」页**，包括后台安装。
3. **3.3 加做法相关的前端改动**，可以与第 2 批并行。

每一批都要更新 README 和实施指南中的现状说明，并把带日期的验收结果写入[开发与验收记录](开发与验收记录.md)。脚本化检查与真实模型质量分开记录。

## 6 与最初版本相比的取舍

判断标准：冗余约束、与 Pi 或现有路径重复的机制算过度设计，删除；更好的做法和真实缺陷的修复算优化，保留。

**删除（冗余或重复）**

| 最初版本 | 现在的做法 | 理由 |
| --- | --- | --- |
| 在子进程里试加载新扩展，并持久化“待激活”状态 | 删除，靠运行时隔离解决 | Pi 加载器本来就跳过坏扩展，只需不再二次抛出 |
| 自写七类来源识别器 | 用 Pi `resolve()` 的结果判断，只特判 `SKILL.md` | 与 Pi 的发现规则重复，两套规则迟早不一致 |
| operationId、幂等键、持久化的操作记录、重启核对 | 后台安装，状态只放在内存的列表行里 | 只有安装成功才写设置，中断不会留下脏登记，这些机制保护的东西不存在 |
| 用 ETag 合并配置 | 持久化前重新读取设置 | 效果相同，实测的问题只是用了旧的内存配置 |
| 卸载登记为“待移除”，等会话空闲后再删 | 有运行中的工作时拒绝移除 npm/Git 包 | 每个会话都加载全部共享包，“在用”就等于“有运行中的工作”，不需要再加一个状态机 |
| ResourceEntry：4 种范围、10 种状态、组成与诊断 | 直接用 Pi `sourceInfo`，状态 5 种 | 与 Pi 已有的元数据重复 |
| 10 个错误码契约 | 人话错误信息，加系统提示里的链接 | 前端从不按错误码分支处理 |
| 各会话上报 MCP 运行时状态 | 用户点击时运行原生 `pi mcp list --json` | 常驻状态是额外负担，按需检查已经足够 |
| 派生机制与同名优先级 | 只允许修改 `pi/skills`；导入的 Skill 本来就复制在那里 | 模型本来就能新建 Skill |
| 复盘结果四态与扫描器健康检查 | 有错误且没有候选时如实写原因 | 一个条件判断即可覆盖 |
| 标签页、单独的正文视图、「请她复盘」按钮 | 分组列表、大 context 的 diff、自然语言发起 | 复用现有组件；按钮与自然语言入口重复 |

**保留或恢复（优化与缺陷修复）**

| 项目 | 理由 |
| --- | --- |
| 后台安装，列表中显示「正在安装」 | 比同步请求加长超时更好：窗口不被长请求卡住，也不会出现“显示超时、实际成功” |
| 工具链和网络错误的可操作提示，透传 settings 解析错误 | 现在所有失败都只是 `npm code 1`，用户无从下手 |
| `/reload` 回执如实 | 隔离坏扩展之后，失败会更常见地“悄悄”发生，回执必须说清楚 |
| 复盘关注点不被吞 | 审计复现的正确性 bug |
| 扫描桥超时 | 一行改动，避免启用候选永远卡住 |
| MCP 导入接收 VS Code `servers` 别名 | 结构相同，只是外层键名不同，几乎零成本扩大兼容面 |
| GitHub 单 Skill 子目录链接导入 | 网上最常见的分享形式 |
| 添加结果列出带来的 Skill、prompt 和扩展，并注明扩展会运行代码 | 用很低的成本替代安装前预览，回答“装了什么” |

**推迟（没有实测问题或规模数据）**：使用统计、候选分页、可取消扫描、区分“继续复盘”和“重新复盘”的两个入口、安装前预览、VS Code `${input:}` 与 Codex TOML 转换、面板遮挡人物。

**不做**：Claude/Codex/DeepSeek Harness 等别家 plugin 的格式转换，包括清单中的额外 skills 路径、内嵌 `.mcp.json`、斜杠命令、hooks 和 agents。plugin 格式各家自定义，兼容面只放在 MCP 与 Skill 两个通用标准上。

## 7 尚未验证

- **真实模型。** 待验证：她会不会主动且恰当地提出候选；有合适的已有 Skill 时会不会去修订而不是重复新建；零候选率；提到候选的时机与措辞；默认 codemode 下能否找到 MCP 工具。A/B 设计见审计 B 第 5 节。
- **真实环境。** 官方 MCP npm 包、GitHub MCP 与 OAuth、远程 HTTP MCP、企业代理、Git 克隆中断、非 Windows 平台。

## 附录 前后端接口约定

前端与后端（含 TUI）只依赖这里的约定。类型由 `src/protocol.ts` 导出，前端不导入后端实现。

### 资源

`GET /resources` 在原有 `{directory, mcpConfig, packages}` 之外增加 `items: ResourceItem[]`：

```ts
interface ResourceItem {
  id: string;                     // 稳定标识：'skill:<SKILL.md 绝对路径>'、'package:<来源>'、'mcp:<名称>'
  kind: 'skill' | 'package' | 'mcp';
  name: string;                   // Skill 取 frontmatter name，包取来源的短名，MCP 取配置名
  summary?: string;               // Skill 取 description；包和 MCP 可空
  status: 'ok' | 'disabled' | 'missing' | 'failed' | 'installing';
  error?: string;                 // 人话的一句原因，不含堆栈
  source: string;                 // 显示用：包来源、Skill 目录、MCP 的命令或 URL（已去掉 env、headers 等敏感值）
  editable?: boolean;             // 仅 Skill：位于 pi/skills 时为 true
  path?: string;                  // 仅 Skill：SKILL.md 的绝对路径，用于「用编辑器打开」
  contents?: { skills: string[]; prompts: string[]; extensions: string[] };  // 仅包
}
```

- 包带来的 Skill 只出现在该包的 `contents` 中，不再单独成行。Skill 行只列独立存在的 Skill：`pi/skills`、`~/.agents/skills` 和其他非包来源。
- `GET /resources/<encodeURIComponent(id)>` 返回该项，Skill 额外带 `body`（SKILL.md 全文）。

`POST /resources`：

| 请求体 | 返回 |
| --- | --- |
| `{action:'add', source}` | 能立即完成的（Skill 导入、MCP 合并）返回 200 `{message}`，例如“已添加 Skill「pdf」”。包安装返回 202 `{message:'正在安装…'}`，后台继续，列表中出现 `installing` 行。失败返回 400 `{error}`，内容为人话 |
| `{action:'remove', id}` | 200 `{message}`。有运行中的工作时移除 npm/Git 包，返回 400 及“结束后再移除” |
| `{action:'enable' \| 'disable', id}` | 仅 MCP。返回 200 `{message}` |
| `{action:'check', id}` | 仅 MCP。返回 200 `{status:'connected' \| 'failed' \| 'disabled', tools:string[], error?:string}` |
| `{action:'install' \| 'remove', source}` | 原有写法继续兼容 CLI 与 TUI |

### 事件

`/events` 增加两种不带数据的事件，前端收到后重新拉取对应接口：
- `{type:'resources', seq, sessionId}`：资源清单变化，包括安装完成或失败。
- `{type:'skills', seq, sessionId}`：候选新增或状态变化，或复盘状态变化。

`sessionId` 填主 Agent 的 id，`seq` 与其他事件共用同一序列。

### 候选与复盘

- `GET /skills` 的候选列表项增加 `title`（改动后 frontmatter 的 name，缺省用技能名）、`summary?`（改动后的 description）、`rationale?`（`skill_manage` 的可选一句话说明）。
- `GET /skills/<id>/diff` 的 `diff` 使用全文 context 生成：未改动的行全部保留，新增与删除照常标记。
- `reviews` 沿用现有结构；复盘中有错误且没有候选时，`result` 写“未能提交改动：原因”。

### 运行通知

- 运行的 `notices` 项增加可选 `link?: string`。共享扩展被隔离时，主 Agent 运行的通知为 `{level:'warning', text:'扩展「X」加载失败，已跳过', link:'miku:settings/resources'}`。
- 前端只把带 `link` 的主 Agent 通知显示为聊天里的一行系统文字，并附「去查看」。

### 聊天内部链接

她的回复中可以使用以下链接，前端在 `onLink` 中拦截，不交给系统：
- `miku:skill/<候选 id>`：打开候选详情。
- `miku:settings/resources`：打开「工具与扩展」。

由 companion 提示词说明何时使用。
