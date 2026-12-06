# Skill 自进化：与 Hermes 核心对齐方案

日期：2026-12-05。对照版本：Hermes Agent 提交 `f7e2898aaefc8f967dbf7345e3999a65672fe60e`；Pi SDK 1.5.2。
前置材料：[Skill 自进化对照审计](Skill%20自进化对照审计.md)、[真实模型实测](acceptance/skill-real-model/README.md)。

## 1. 目标与范围

目标：在 Pi 上做出与 Hermes 等价的 Skill 自进化**核心机制**，让实际体验接近 Hermes。不追求逐项复刻 Hermes 的全部设施。

核心机制指下面四件事，它们决定了用户实际感受到的差别：

| # | 机制 | Hermes | Miku 现状 | 对体验的影响 |
|---|---|---|---|---|
| 1 | 复盘看到什么 | 分叉原智能体：同一系统提示、同一工具、原始对话历史，末尾追加复盘提示 | 新开 Pi 会话，系统提示整个换成复盘提示，把工作记录打包成一段 JSON 放进用户消息 | 大。复盘不知道项目约定和原对话语境，容易写出只适用这一次的内容，也难判断已有 Skill 该不该改 |
| 2 | 前台怎样用 Skill | 系统提示有完整的「## Skills」指引：先加载再做，发现 Skill 有问题当场修，难任务后主动沉淀 | 一句中文提示「按需使用 Skill…提出待审修改」 | 中。worker 很少主动读、修 Skill，学到的东西用不上 |
| 3 | 写入方式 | `write_approval` 默认关闭：直接写入，账本记录前后内容，可回退 | 每项都是待确认候选，用户批准后才写入 | 大。Skill 库长不起来；每个候选都摆在用户面前，过度提炼显得更刺眼 |
| 4 | 结束后告诉用户什么 | 只列出真正写成功的操作，一行摘要 | 复盘结果文字由模型自己写；候选等用户去看 | 中。用户不清楚她到底改了什么 |

第五件事 **Curator**（过时标记与归档）是 Hermes 处理库膨胀的手段，属于维护而非学习本身。本方案只定范围，放在第三阶段，等前两阶段的实测结果出来再决定。

### 明确不对齐的部分

| Hermes 设施 | 不对齐的理由 |
|---|---|
| 记忆与 Skill 合在一次复盘中 | Miku 的个人记忆归 companion，有自己的复盘。两者合并会改动人格与记忆的职责划分 |
| `review_idle_queue` 闲时调度与抢占 | Miku 已有统一的执行队列，复盘让出 worker 槽位时有草稿检查点，职责相同 |
| `/refine` 命令、`learning_graph` 展示、多平台通知 | Miku 的入口是「做法」面板和任务列表里的「复盘」，展示方式按桌面产品设计 |
| Curator 的 LLM 合并（`DEFAULT_CONSOLIDATE=False`） | Hermes 自己默认关闭 |
| 多语言 locale | Miku 只有中文界面 |

## 2. 机制一：复盘改为分叉原 worker

### Hermes 的做法

- `agent/background_review.py:1281-1340` `build_cache_parity_fork`：复盘智能体沿用父智能体的系统提示、工具定义和消息历史，复盘提示作为一条新的用户消息追加在末尾。目的之一是让提示前缀命中缓存。
- 复盘智能体的工具列表与父智能体相同，但运行时只允许 Skill 相关工具。调用其他工具时返回拒绝信息，模型据此改用允许的工具。
- 复盘用另一个模型时（路由），完整历史换成 `_digest_history` 的摘要，保留末尾 24 条。
- 复盘智能体本身不再触发复盘（`background_review.py:1097` 把两个 nudge 间隔置 0）。

### Miku 现状

- `src/work/skill-reviews.ts:160-175` `input()`：从来源 worker 的 Pi 记录中读出对应几轮的 trace，打包成 `{"work":[...]}` 的 JSON。
- `src/harness/pi.ts:277`：复盘会话的系统提示整个被 `systemPromptOverride` 替换为复盘提示（加关注点）。项目的 AGENTS.md、Pi 的基础提示、worker 的协作说明都不在。
- `src/harness/pi.ts:337`：工具只给 Skill 自定义工具。
- `src/harness/pi.ts:467`：路由到别的模型时用 `digestReviewInput` 压缩 JSON。

### 改法

1. **复盘会话从来源 worker 的 Pi 记录分叉。** 首次打开复盘会话时，harness 用 `SessionManager.open(来源记录).createBranchedSession(结束条目)` 在复盘会话自己的目录里生成一份会话文件，内容是来源会话从开头到被复盘工作结束为止的路径（沿用现有 `evidence.end` 定位）。这与现有的「历史分支」用的是同一个 Pi 接口；复盘会话照常持有自己的记录，让出槽位后按现有方式继续。来源会话的文件不变。
2. **系统提示与来源 worker 相同。** work 打开复盘会话时，传入与来源 worker 相同的提示参数（`projectContext: true`、同一段协作说明、worker 的交付说明），去掉现在的 `systemPromptOverride`。
3. **工具定义与来源 worker 相同，运行时只放行 Skill 工具和只读文件工具。** 在 harness 内以内联扩展工厂注册一个处理器处理 `tool_call` 事件。放行范围对应 Hermes `_review_tool_whitelist`（`background_review.py:1204-1244`）：`skills_list`、`skill_view`、`skill_manage`，加上只读的 `read`、`grep`、`find`、`ls`；其余返回 `{ block: true, reason }`。`reason` 与追加在复盘提示后的那句「只能调用 Skill 管理工具」都照搬 Hermes（`:1301-1323`），只换工具名。扩展在复盘中弹出的对话框一律取消，不自动接受。
4. **复盘提示作为用户消息追加。** `skillReviewPrompt` 加关注点，作为分叉会话的下一条用户消息发出，与 Hermes 一致。
5. **路由到别的模型时，** 照 Hermes `_digest_history`（`background_review.py:408-438`）：保留末尾 24 条消息原样（不能从工具结果开头），更早的压成一条摘要用户消息，写进复盘会话的新文件。
6. **兼容旧记录。** 来源 run 没有 Pi 条目边界（旧版本的记录）时，保留现有 JSON 打包作为退路；这条路径不再扩展。

Pi 能力核实：

| 需要的能力 | 结论 |
|---|---|
| 从来源记录的某个条目分出一份会话文件 | 已核实：`SessionManager.createBranchedSession(leafId)`，Miku 的历史分支已在用（`src/harness/pi.ts:518`） |
| 运行时拒绝工具并给出理由 | 已核实：扩展的 `tool_call` 事件可返回 `ToolCallEventResult { block?: boolean; reason?: string }` |
| harness 在不写扩展文件的情况下注册上面的处理器 | 已核实：资源加载器的 `extensionFactories?: InlineExtension[]`（`dist/core/resource-loader.d.ts:81`）。harness 已用它给 companion 挂 `companionContext`（`src/harness/pi.ts:273`），复盘照同样方式挂一个拦截工厂即可 |
| 追加一条用户消息继续运行 | 已有：现有 `session.prompt` 路径 |

改动位置：`src/harness/pi.ts`、`src/harness/index.ts`（执行参数增加来源会话与条目边界）、`src/work/index.ts`（复盘的 `openSession`）、`src/work/skill-reviews.ts`（`input()` 只剩退路）。

风险：复盘会话加载与 worker 相同的扩展和 MCP，会多启动一次这些进程。如果实测明显变慢，改用 `setActiveToolsByName` 只启用三个 Skill 工具（损失提示前缀缓存，复盘仍能看到原历史）。

## 3. 机制二：前台指引照搬 Hermes

### Hermes 的做法

- `agent/prompt_builder.py:1348-1366`：系统提示中的「## Skills」段。要点：动手前必须加载匹配的 Skill；Skill 有问题当场用 `skill_manage(action='patch')` 修；难的或反复试错的任务完成后，主动提出保存为 Skill；用过的 Skill 缺步骤时，结束前更新它。
- `SKILLS_GUIDANCE`：做出不平凡的工作流程时，用 `skill_manage` 记录下来。
- 前台调用 `skill_manage` 后，复盘计数清零（`agent/codex_runtime.py:735-742`）。

### Miku 现状

`src/work/index.ts` `openSession` 中的一句：「按需使用 Skill。明确可复用的经验可以通过 skill_manage 提出待审修改。只有用户明确要求直接编辑技能文件时才用通用文件工具修改它。」Skill 索引由 Pi 自己注入。

### 改法

- 把这一句换成 Hermes「## Skills」段和 `SKILLS_GUIDANCE` 的原文（英文，与复盘提示一致），只做两类替换：工具名换成 Miku 的；涉及审批的措辞随 `write_approval` 的取值调整。保留现有的「只有用户明确要求才用通用文件工具改 Skill 文件」。
- 文本放在 `src/skills/prompt.ts`，与 `skillReviewPrompt` 并列，并在 [对照审计](Skill%20自进化对照审计.md) 中登记出处和替换项。
- 核实 Miku 的复盘计数：前台调用 `skill_manage` 后是否清零（现在由 `src/harness/pi.ts:381` 记录 `skillManaged`）。与 Hermes 不一致时改成一致。

## 4. 机制三：直接写入，可以恢复；审批改为可选

### Hermes 的做法

- `tools/write_approval.py:41`：配置项 `write_approval`，默认 `false`。关闭时 `skill_manage` 直接写入；打开时写入暂存为提案，由用户批准或丢弃。
- `tools/skill_ledger.py`：每次写入记录前后内容的 blob；`rollback_entry`（`:569`）先确认所有 blob 都在、先记一条安全条目，再恢复。用户入口在 `hermes_cli/curator.py:544`。

### Miku 现状

`src/skills/candidates.ts`：所有写入先成为 `pending` 候选；`decide()`（`:131`）在批准时扫描、检查脚本、写入，并记录前后内容；`undo` 检查冲突后恢复。这套记录与撤回已经相当于 Hermes 的账本，缺的只是「不经审批直接生效」。

### 改法

- 新增配置 `skills.write_approval`，默认 `false`，与 Hermes 同名同默认值。
- 关闭时：`skill_manage` 照常生成候选，随即在同一路径上执行现有的批准流程（扫描、脚本检查、写入），状态直接成为 `applied`。扫描或检查不通过时，写入失败，错误返回给模型，与 Hermes 的守卫一致；不留下待确认项。
- 打开时：维持现在的待确认流程，不变。
- 前台 worker 与复盘使用同一开关，与 Hermes 一致。
- 不新建账本表。候选记录就是账本，「恢复原来的」就是回退。

### 前台改动（「做法」面板）

- 列表按时间排列，最上面是「最近整理的」（已生效），每项都能打开查看完整改动并「恢复原来的」。其余分组不变：「没做完」「已恢复原样」；审批打开时才出现「等你确认」和「先不用的」。
- 「做法」面板顶部加一项开关：「她整理的做法先给我确认」，默认关闭。开关就放在做法旁边，不另设通用配置接口。
- 直接生效的做法标记为自动生效；她的空闲搭话会提及「待确认」和「自动生效且未提及」两类，措辞分开。用户以前手动启用过的不会被重新提起。

这一项是产品决定：直接写入意味着用户不再逐项把关。2026-12-05 已确认采用。

## 5. 机制四：结束后的摘要来自实际写入

### Hermes 的做法

`agent/background_review.py:753-830` `summarize_background_review_actions`：只为成功执行的写入生成一行（`locales/en.yaml:3669-3682`：「Skill '{name}' created / patched / …」），合成「💾 Self-improvement review: …」。没有写入就不显示。

### 改法

- 复盘结束时，work 根据本次实际生效（或在审批模式下实际暂存）的候选生成结果，例如「新建做法『月度报表』；补充做法『数据清洗』」。模型自己的结尾文字只留在复盘详情里。
- 「做法」面板顶部的复盘状态行和任务详情使用这条结果。
- 不在聊天里加系统行：AGENTS.md 规定委托、回执和 worker 结果不进主对话，只有需要用户处理的事由她在聊天中提出。用户怎样知道她学到了东西，沿用现有的提及机制：直接写入后，新生效的做法与待确认候选一样记为「未提及」，她在下一次空闲搭话时用自己的话顺带提起，并附 `miku:skill/<id>` 链接；每项只提一次。没有写入就不提。

## 6. 第三阶段：Curator 精简版

2026-12-06 决定实施。对照固定版本的 `agent/curator.py` 与 `tools/skill_usage.py`。

### Hermes 默认做的事

| 机制 | Hermes |
|---|---|
| 使用记录 | `skill_view` 记查看和使用，`/skill` 命令与定时任务加载记使用，`skill_manage` 记修改（`bump_view`、`bump_use`、`bump_patch`） |
| 管理范围 | 只管 `created_by: agent`，即后台复盘新建的 Skill。前台按要求建的（`learn`）、内置、Hub 安装、外部目录的都不管 |
| 不动 | 固定（pin）的、被定时任务引用的 |
| 运行时机 | 闲置满 2 小时，且距上次运行满 7 天（`DEFAULT_MIN_IDLE_HOURS = 2`、`DEFAULT_INTERVAL_HOURS = 24 * 7`）。第一次只记下时间，推后一个周期 |
| 判断 | 以查看、使用、修改中最新的时间为准，没有时用创建时间。14 天标为过时，30 天移到 `skills/.archive/`（`DEFAULT_STALE_AFTER_DAYS`、`DEFAULT_ARCHIVE_AFTER_DAYS`） |
| 过时 | 只是标记，只供模型合并使用；模型合并默认关闭（`DEFAULT_CONSOLIDATE = False`） |
| 恢复 | 手动把目录移回，不重置时间 |

### Miku 的做法

**使用记录。** 放在 skills 模块现有的 `skill-candidates.sqlite` 中，每个 Skill 按名称记一行：
- 最后使用时间：`skill_view`、Pi 的 `read` 读取某个 Skill 的 SKILL.md、输入以 `/skill:名称` 开头；
- 最后修改时间：`skill_manage` 实际写入，以及恢复；
- 是否归 Curator 管、是否固定、归档时间、原目录。

Pi 读取 SKILL.md 和 `/skill:` 命令由 harness 识别后作为事件交给 work，work 再交给 skills 模块记录。记录覆盖共享 Skill 目录中的全部 Skill，「做法」面板据此显示最后使用时间；只有归它管的才会被归档。

**管理范围。** 后台复盘中新建并已生效的 Skill。前台 worker 按任务需要新建的、用户导入的、包内的、上线前已有的都不管。

**整理。** 由后台现有的每秒检查触发：
- 没有正在运行或排队的工作，且最后一次工作结束已满 2 小时；
- 距上次整理满 7 天；第一次只记时间，不动库；
- 归它管、没固定、30 天没有活动的，整个目录移到共享 Skill 目录下的 `.archive/<名称>`；同名已存在时加时间后缀。从不删除。

Pi 加载 Skill 时跳过以点开头的目录，所以归档后新会话不再列出它，也不会加载。已打开的会话保留原来的系统提示，直到 `/reload`、重开或后台重启，与 Hermes 每个会话缓存系统提示的做法一致，也不破坏提示缓存。这期间模型若去读已归档的 SKILL.md，只会得到文件不存在。

**恢复与固定。** 只由用户在「做法」面板触发。恢复把目录移回原位置，目标已存在时拒绝；恢复记一次修改，给 30 天缓冲。固定后整理不再动它。

**接口。** `GET /skills` 增加 Skill 列表（名称、描述、最后使用时间、是否归管、是否固定、归档时间）；新增恢复与固定两个操作。客户端只走现有的 HTTP/SSE，变化通过现有的 `skills` 事件通知。

**前台（「做法」面板）。**
- 「在用的」每项右侧显示最后使用时间，不加「过时」之类的标记；
- 新增「已归档」一组，默认折叠，每项可以恢复；
- 做法详情里放一个「固定」开关，只对归它管的做法显示；
- 面板顶部不写整理结果，聊天里也不提。

**不做。** 模型合并、过时状态、运行报告、暂停和预览命令、新配置项、跨进程锁（只有一个后台）、复盘新建做法的提示（以后再定）。

与 Hermes 的差异登记在[对照审计](Skill%20自进化对照审计.md)「Curator 精简版」。

## 7. 琐碎任务也被提炼的问题

1. **它在真实使用中出现得很少。** 自动复盘需要累计 15 次模型迭代，琐碎任务达不到；实测中出现，是因为门槛被调到 0 或 3，或是手动强制复盘。Hermes 的门槛机制相同（默认回退值 10，示例配置 15，`agent/agent_init.py:1219-1221`）。2026-12-05 决定：Miku 默认值按 Hermes 示例配置保持 15；与 Hermes 基线对比的验收统一设为 10，控制变量。
2. **复盘提示不改。** 「Be ACTIVE…」是 Hermes 原文（`background_review.py:533`）。先确认 Hermes 本身在同样条件下会不会提炼，再决定。
3. **用基线判断原因。** 第零阶段用原版 Hermes 对同一个琐碎任务手动复盘至少 2 次，第一阶段完成后用 Miku 跑同样的场景：
   - Hermes 也提炼：这是对齐后的预期行为。手动复盘本来就是用户要求的；直接写入加「恢复原来的」让多余的做法很容易撤掉，以后 Curator 会归档不用的。
   - Hermes 不提炼而 Miku 提炼：查分叉后剩下的差别（系统提示、工具、历史），不先改提示词。
4. 第一阶段之后，复盘能看到项目约定和完整对话，单凭 JSON 的片面信息去「找点东西写」的情况应当减少。这一点由实测验证，不作为结论。
5. **实测结果与决定（2026-12-05）。** 分叉后，琐碎任务手动复盘仍然 2/2 写入。Hermes 的 `/refine` 不论记忆开关如何，都使用合并版提示词（`background_review.py:1446-1448`），关闭记忆后的探针也写了 1 次，因此两边不存在完全等价的对照。用户决定改写 Miku 复盘提示词中过于积极的部分，不引入记忆段。改动与理由见[对照审计](Skill%20自进化对照审计.md)「复盘提示词的调整」。同时，自动生效做法的提及措辞改为「这次开口时先简短告诉对方」，因为原来的「若适合这次话题」在复测中 0/15 带链接。

## 8. 实施阶段

| 阶段 | 内容 | 前提 |
|---|---|---|
| 0 | 原版 Hermes 基线：S1、S2、S3 默认配置各 2 次，加手动复盘对照 | 无 |
| 1 | 机制一（分叉）、机制二（前台指引）、机制四（摘要） | 无产品决定，可直接做 |
| 2 | 机制三（直接写入、审批可选）及「做法」面板改动 | 已确认（2026-12-05） |
| 3 | Curator 精简版（第 6 节） | 已确认（2026-12-06） |

每个阶段独立提交，阶段之间先跑完验收。

## 9. 给实施方的约束

- 只改第 2–5 节列出的位置。不新增模块，不加任务分类器、新的预算或步数上限，不加第 4 节以外的新配置。
- 提示词只做第 3 节写明的替换，并在对照审计中登记；`skillReviewPrompt` 不改。
- 不动个人记忆复盘、执行队列、companion 人格。
- 旧记录的 JSON 退路保留原样，不扩展。
- 遵守 AGENTS.md 的模块边界：Pi 只在 `src/harness/` 中使用；候选与复盘事实归 work；前端只走 HTTP/SSE。
- 每处改动在报告中写明文件、原因和对应的 Hermes 源码位置。

## 10. 验收

脚本化检查（假模型）：
- 分叉会话的条目等于来源 worker 分支到被复盘工作结束为止的条目；系统提示与来源 worker 相同。
- 调用非 Skill 工具被拒绝，模型收到拒绝理由，文件没有变化。
- 路由到别的模型时只带末尾 24 条。
- `write_approval` 关闭：写入直接生效，「恢复原来的」还原文件；扫描不通过时没有写入，也没有待确认项。打开：与现在的流程相同。
- 摘要只列出实际生效的写入；没有写入时聊天中不出现系统行。
- 旧记录走 JSON 退路。
- `npm run check`、`npm run build`、`npm run test:all` 全部通过。

真实模型（你登记的 DeepSeek，隔离环境，不设请求预算，不写无限重试）：
- 沿用实测的 S1（新建 Skill）、S2（补全已有 Skill）、S3（琐碎任务）、S4（默认门槛 15 的自动复盘）、S5（学到的 Skill 在下次任务中被用上），每个场景至少 2 次。
- 与第零阶段的 Hermes 基线逐项对比，分清差异来自机制、模型随机性还是测试条件。
- 结果记入[开发与验收记录](开发与验收记录.md)，脚本化检查与真实模型质量分开写。
