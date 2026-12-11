# Skill 自进化对照审计

2026-11-18。审计对象是 Days with Miku 当前工作区，以及此前用于对照的 Hermes Agent 提交 `f7e2898aaefc8f967dbf7345e3999a65672fe60e`。项目需求以本次开发**之前**的设计文档第 5.3、8.1–8.7 节和 A13–A16、A23、A29 为准，并纳入用户对普通 session 和 worker 的明确要求。实现后补写的 README 和进度记录只作为待核对的陈述。[项目设计](./Days%20with%20Miku%20产品设计文档.md) · [上游复盘实现](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/agent/background_review.py)

## 她和用户的 Skill 分两个目录（2026-12-11，第三轮修订）

Hermes 只有一个 Skill 目录，agent 可以原地改其中任何 Skill，靠来源标记（`created_by`、内置清单的哈希、跳过用户改过的内置 Skill）管生命周期。Miku 改为两个目录：用户一侧是共享 `pi/skills`、Pi 发现的 `~/.agents/skills` 和包内 Skill；她一侧是 `pi/miku-skills`。`skill_manage`（前台顺手沉淀和复盘）只写她一侧，新建时不能和任何已加载的 Skill 重名，Curator 只管她一侧。

理由：用户自己装的 Skill 不让自进化改动；用户要改时直接让任务改，worker 普通的 write/edit 不受限，改动记在该任务的改动里，不进做法记录。迁移时，候选记录里由她新建、文件仍在 `pi/skills` 的 Skill 搬到她一侧，来源不明的留在用户一侧，沿用 Hermes「来源不明就不管」。设计见[第三轮修订](design/陪伴体验第三轮修订.md)第 19、20 条。

## Curator 精简版（2026-12-06，第三阶段）

对照 Hermes 固定版本的 `agent/curator.py`、`tools/skill_usage.py`。数值全部沿用 Hermes 默认值：闲置 2 小时、间隔 7 天、30 天归档，第一次只记时间。设计见[对齐方案](Skill%20自进化核心对齐方案.md)第 6 节。

| Hermes | Miku | 理由 |
| --- | --- | --- |
| 14 天标为 `stale` 并存为状态 | 不存过时状态 | 默认配置下它只供模型合并使用，而模型合并默认关闭；行为等价 |
| 查看、使用、修改各记一个时间 | 记最后使用和最后修改两个时间，归档按两者与创建时间中最新的判断 | Hermes 判断时也只取最新的那个；面板只需要显示最后使用 |
| 恢复不重置时间 | 恢复记一次修改 | 避免刚恢复、下次整理又被归档 |
| `bump_use` 来自 `/skill` 命令和定时任务加载 | 加上 Pi `read` 读取 SKILL.md；`/skill:名称` 输入照记 | Pi 由模型用 `read` 加载 Skill，这就是实际使用 |
| 被定时任务引用的 Skill 不动 | 没有这条，用固定代替 | Miku 的定时任务不登记引用了哪些 Skill；每次运行读取 Skill 本身就计入使用 |
| `created_by: agent` 来自后台复盘的 `skill_manage` | 后台复盘新建并已生效的才归管；上线前已有的不管 | 旧记录没有来源，按 Hermes「来源不明就不管」处理 |
| 归档平铺到 `.archive/`，恢复也平铺 | 归档平铺，恢复回到记录的原目录 | 保留分类目录，用户看到的位置不变 |
| 模型合并、运行报告、`curator` 命令、跨进程锁 | 不做 | 默认关闭或只服务命令行；Miku 只有一个后台 |

## 前台指引与写入开关（2026-12-05，第一、二阶段）

对照 Hermes `f7e2898aaefc8f967dbf7345e3999a65672fe60e`，英文指引在 `src/skills/prompt.ts` 的 `foregroundSkillGuidance`，由 work 放入普通执行会话的协作说明，也随相同说明进入分叉复盘。

| Hermes 出处 | 保留与替换 |
| --- | --- |
| `agent/prompt_builder.py:1348–1357`，以及 `:1324` 的 `_basic_tools` | 保留标题和加载 Skill 的指引。`skill_view` 不改。采用没有 `web_search` 的分支，将 `terminal` 换成 Miku 的 `bash`。 |
| `agent/prompt_builder.py:1358–1360` | 默认照用 `fix it with skill_manage(action='patch')` 和 `update it before finishing`。打开审批时沿用第一阶段的 `propose a fix` 和 `propose an update`。 |
| `agent/prompt_builder.py:1362–1366` | 不复制 `<available_skills>` 索引及动态隐藏数量说明，Skill 索引由 Pi 注入。保留仅在没有相关 Skill 时才可跳过的句子。 |
| `agent/prompt_builder.py:261` 的 `SKILLS_GUIDANCE` | 默认只用原句。打开审批时沿用第一阶段追加的 `Changes are staged until the user approves them.`。 |
| `tools/write_approval.py:41–53` | 同名 `skills.write_approval`，同默认值 `false`。Miku 从 JSON 取布尔值，复用候选批准与恢复流程。审批开关只影响 `skill_manage` 的写入，不改通用文件工具。 |

保留 Miku 原有的限制，只有用户明确要求直接编辑技能文件时才用通用文件工具。前台调用 `skill_manage` 后的复盘计数逻辑未变。

第一阶段的复盘用户消息和运行时拒绝分别参考 `agent/background_review.py:1317–1323` 和 `:1303–1307` 的无记忆、无额外工具版本。用户消息中的 Skill 工具限制句未改，拒绝理由中的 `read_file/search_files` 换为 `read/grep/find/ls`。路由摘要参考 `:408–438`，只处理 Pi 压缩后实际可见的对话。候选摘要参考 `:753–830`。从第二阶段起，默认汇总已生效的做法，打开审批时汇总已暂存的候选并加「待确认」。

## 复盘提示词的调整（2026-12-05）

`src/skills/prompt.ts` 的 `skillReviewPrompt` 原本照搬 Hermes `_SKILL_REVIEW_PROMPT`（`agent/background_review.py:532`）。真实模型验收中，琐碎任务（单词替换）被手动复盘时次次写入 Skill：对齐前 2/2，对齐后 2/2。Hermes 用合并版提示词做的对照是 3 次中写了 1 次。用户决定改写其中过于积极的部分。不引入 Hermes 合并版（`:605`）的记忆段，因为 Miku 的 worker 没有个人记忆，关于用户的记忆只归 companion。

| 原文 | 调整 | 理由 |
| --- | --- | --- |
| 开头「Be ACTIVE — most sessions produce at least one skill update, even if small. A pass that does nothing is a missed learning opportunity…」 | 改为：判断是否需要更新；只有未来会话确实受益、又自己做不对的内容才写；只复述常识的 Skill 是噪音，会在之后的任务中被加载，挤占有用的 Skill | 原句把「不写」定性为失误，推动模型在琐碎任务上硬写 |
| 「This shapes HOW you update, not WHETHER you update.」 | 删除 | 同上 |
| 信号「…that a future session would benefit from」 | 改为「…would not arrive at on its own」 | 排除任何会话都能自己做到的通用做法 |
| — | 新增信号：任务依赖用户或项目特有、未在 AGENTS.md 等常驻上下文中出现的要求（约定、格式、核对、偏好工具） | 原信号以纠正和技巧为主；像团队报表约定这样的内容，即使没有被纠正也应当记下 |
| 「Do NOT capture」 | 新增：常规工作和通用常识，例如简单编辑、改名或替换、读写移动文件、按要求运行命令；「小心编辑」「验证改动」之类的 Skill 不算技巧 | 直接对应验收中琐碎任务写出的 `text-file-surgical-edit`、`constrained-text-edits` |
| 结尾「'Nothing to save.' is a real option but should NOT be the default…」 | 改为：上面的信号都没出现，任务常规、顺利、没被纠正、没留下未来缺的东西时，说 'Nothing to save.'，这是正确结果，不是错过的机会 | 原句先否定再许可，模型倾向于避开它 |
| 两处提到 memory 的比较句 | 删去 memory 的部分 | Miku 的 worker 没有记忆，保留会误导模型 |

其余段落（类级 Skill 的形态、Skill 的写法、优先顺序、先读后写、不要记录的失败类型）保持 Hermes 原文。

## 按任务线适配学习信号（2026-12-05）

Hermes 假设用户在同一个 session 里干活和纠正。Miku 的用户只和 companion 对话，worker 只和 companion 对话，所以学习信号的来源按[任务线与 Skill 自进化统一设计](任务线与%20Skill%20自进化统一设计.md)调整。

| Hermes | Miku | 理由 |
| --- | --- | --- |
| 前台指引「After difficult/iterative tasks, offer to save as a skill.」 | 改为「save the approach as a skill with skill_manage」 | worker 不面对用户，没有人可以问 |
| 复盘看到的 `user` 就是用户 | 分叉复盘追加 `skillReviewDelegationNote`：`user` 角色是委托方，只有标着「用户原始输入」「引用的用户原话」「用户原话」的才是用户的话 | 否则她转述的要求会被当成用户纠正和偏好 |
| 只按迭代计数触发（`_skill_nudge_interval`） | 计数触发保留；任务线在原委托之后又收到过消息，这次交付后直接复盘 | 用户反馈经 companion 转回原 worker，续做的请求数很少，到不了门槛；按任务线规则，继续原 worker 只因用户反馈，这是结构信号，不需要分类器 |
| 用户在 session 里说出长期偏好，复盘直接看到 | 偏好随转交到了 worker 的，由任务线接住；没转出去的，companion 用 `skill_review` 带关注点复盘相关任务线，或在下次委托时带上原话 | worker 看不到主对话；验收中两条路径叠加，同一规则被处理两遍，故分流 |
| 「Do NOT capture」的常规工作一条 | 补充：等用户批准再改属于常规；后续几轮只落实小改动（标题、一个词、一个值）时，只记反馈对这类任务的启示，顺带的常规核对不保存 | 反馈触发让复盘变多，验收中改标题后的复盘写入了「单点改动、回读核对」这类通用操作 |

## 修正后复核（2026-11-18）

对照固定提交 `f7e2898a`。按用户选择，Miku 在未配置时采用 Hermes 配置示例的 **15**，保留已有显式设置。Hermes 本身省略该配置时回退到 10。原版 Agent 接本地受控响应连续回答 15 次纯文字问题，前 14 次没有启动复盘，第 15 次启动一次并清零。Miku 通过真实 Pi 子进程在同一边界触发一次，复盘正常完成、零候选。[上游示例](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/cli-config.yaml.example#L1220) · [上游初始化](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/agent/agent_init.py#L1219-L1222)

| 复核项 | 最终行为与验证 |
| --- | --- |
| 来源与时机 | 普通 session 和受委托的 worker 按来源独立累计。前台可直接提案并重置计数；定时 worker 默认跳过自动复盘，仍可指定手动复盘。受控测试覆盖纯文字、并行工具、前台提案、定时、会话排除以及零候选。旧版运行只有工具计数，沿用已保存值，历史中缺失的模型迭代无法精确回算。 |
| 手动入口 | TUI 与纯文本主对话从后端获取可用来源。手动复盘可重复查阅同一来源的全部已交付记录；显式关注点采用 Hermes 原文的优先级。使用中的前台任务可在交付后复盘。 |
| 提示词 | 展开固定版本两个公共文本块后逐行复核，正文第 21 行适配 Pi 的加载证据，第 34 行去掉 Curator 后续合并与冻结承诺。末尾只追加用户指定的语言要求。待审语义放在工具描述和返回值；先前追加的“历史只作依据”已删除。实际发送给 Pi 的系统提示、工具声明和工作历史封装仍有宿主差异。 |
| 写入、检查与审批 | 每次成功的 `skill_manage` 独立发布候选，同一批可绑定多个文件。复用五份按 Git 对象逐字节核对的 Hermes 扫描与容错匹配源码。暂存和启用都会扫描；旧待审候选在启用时也会检查。差异测试覆盖多候选、重复覆盖、模糊补丁、100,001 个字符、缺失名称、非空目录、已有发现及新增发现。脚本语法失败会显示原因并阻止启用。 |
| 中断、并发、历史 | 复盘让位、服务重启、失败后显式继续沿用该次迭代和输入用量；有新交付时手动复盘会纳入新材料。不同模型路由时按 Hermes 的 24 条尾部边界压缩旧历史，实际同模型回退和异模型两个路径都接到受控模型验证。文件变动、抢占、重复启用、并发拒绝、存在依赖的候选和多文件中途退出都有回归。 |
| 成本与隔离 | 后台累计输入预算沿用 75%、600,000 上限和未知模型 120,000 的设定，迭代上限 16。Pi 按实际报告的用量记账；每项复盘的用量和来源可通过 `/skills` 查询。Miku 的独立 Pi 会话、可见技能范围和持久队列保留，无法保证 Hermes 同模型父会话的前缀缓存命中率。未做长期成本对照。 |

扫描桥在临时目录中复现变更前后的文件及目录结构，不执行候选脚本。独立文件形式的 Pi 技能只扫描该文件。Windows 保留针对物理路径重定向的检查，批准和撤回使用原子替换。扫描和补丁在 Python 3.11.15、3.14.2 上实跑通过。[源码来源与适配](../vendor/hermes-skills/SOURCE.md) · [上游写入检查](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/tools/skill_manager_scan.py)

本轮用同一远程模型重跑已有技能的月结场景。从训练数据到启用后的新数据，Miku 和原版 Hermes 四份 CSV 逐行通过。Miku 前台交付和审批前原文件不变，CLI 撤回恢复原文件，纯算术对话的复盘为零候选。额外盲测将 Miku 的候选内容装入新的技能库，重新分配项目，核对工具轨迹只读了已启用技能与新账本，结果为 Sol 11.40、Vale 4.57。Hermes 在此附加盲测的首次模型请求和重试均被服务商以额度不足拒绝，未产生可验证产物。真实模型月结发生在本轮修正过程中，随后收尾的提示文案和扫描适配以最终代码的工程回归验证。此前发布规则样例的结果保留为历史记录。

最终代码通过 `npm run check`、`npm run build` 和全部 83 项工程测试。另用实际纯文本客户端从主对话列出符合条件的来源、提交带关注点的 `/refine` 并完成复盘。扫描与原版对照了普通新增文件、已有发现未变和新增可疑扩展名三种结果；移除 Python 的隔离进程中，启用报错，候选留在待审且磁盘没有写入。

## 修正前的审计原始记录

以下差异、测试结果和“应修改”判断描述修正前的工作区，供追溯。

### 为什么加了末段

| 我加的内容 | 当时要解决的问题 | 审计判断 |
| --- | --- | --- |
| 工作记录只作复盘依据 | Miku 把旧指令、工具输出和本次关注点装进一条新的 Pi 用户消息。希望模型能分清旧任务与本次任务。 | 区分来源有实际需要，但另加一条笼统的学习规则是我的实现选择。用户的纠正本身就是重要依据。应把历史和本次关注点表达清楚，并恢复 Hermes 赋予关注点的优先级。 |
| 写入先暂存，由用户启用 | 防止复盘模型把“已提交候选”告诉用户成“正式 Skill 已更新”。 | 待审是产品第 8.5 节的要求。工具与后端已经实施它，提示词只需如实说明工具效果，无须再规定一次审批流程。 |
| 用用户的语言总结实际改动和依据 | 候选列表直接展示模型最后一段话，我希望中文用户打开列表就能读懂。 | “改了什么、为什么、依据在哪”有设计来源。“跟随用户语言”是我自加的展示偏好，放进学习提示词没有必要。Hermes 会从成功的工具动作生成摘要，Miku 把整段模型回复直接存作理由，容易生出这种额外指令。 |

展开 Hermes 技能专用提示词引用的两个公共文本块后逐行比较，正文有**两处替换、一段追加**。两处替换都涉及 Pi 的技能加载写法或 Miku 没有的 Curator 锁定、后台合并说明。主动学习、优先修改已有技能、读后写、哪些经验不收录、允许零产出的正文保留原文。在实际请求层，Hermes 还会追加可用工具说明与显式关注点优先级；Miku 把复盘正文放到独立系统提示，工具通过 Pi 暴露，关注点只是 JSON 的一个字段。两者发给模型的完整请求不同。[Miku 提示词](../src/skills/prompt.ts) · [上游正文](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/agent/background_review.py#L532-L603) · [上游调用](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/agent/background_review.py#L1281-L1338) · [上游手动关注点](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/agent/background_review.py#L1465-L1475)

### 有依据、应保留的部分

| 范围 | 核对结果 |
| --- | --- |
| 工作来源与隐私 | 用户自开的普通 session、Miku 委托的 worker 都能提供工作材料。这是用户明确要求的项目适配。排除普通会话、尊重关注设置、复盘不读取主 Agent 的长期记忆，均有原设计依据。Hermes 自己的自动复盘会排除委托子 Agent。Miku 由工作层统一安排，来源 worker 自身没有学习循环。 |
| 会话与队列 | 临时 Pi 会话、按实际运行范围读取记录、前台优先、保留未完成进度，来自第 8.3 节与项目既有的子进程、队列、重启语义。普通工作不因复盘获得新的步数或 token 限额。 |
| 待审、撤回和冲突 | Hermes 提供可选待审，默认直接写。Miku 必须让后台改进先成为候选，按用户选择启用或拒绝，保留原内容以便撤回，并保护后续人工编辑。每文件替换和中断后显式续办有真实的部分写入问题要解决。Hermes 自己也有变更账本和回退能力，两者的存储与交互方式不同。 |
| Pi 资源边界 | 沿用已有 Pi 技能发现、项目信任、共享目录及正常加载。Miku 无需引入第二套 Hermes 运行时、Curator 管理平台、跨任务版本锁或记忆审查。定向 patch、支持文件、候选 diff 都是现有职责。`diff` 和 `yaml` 分别做实际差异与文件头解析。 |
| 通知和操作 | 复盘可以零产出；普通候选在列表等待查看，主对话不被逐次打断。TUI、CLI 和主 Agent 共用后台操作，与原设计一致。前台仍保有原生文件工具；之前的月结测试确实发生过前台绕开待审去改 Skill，因此提醒前台正常完成工作有依据。如何让前台主动提出候选仍有缺口，见下表。 |

依据见[工作层](../src/work/skill-reviews.ts)、[候选存储](../src/skills/candidates.ts)、[Pi 接入](../src/harness/pi.ts)、[Hermes 触发判断](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/agent/review_signals.py)、[待审写入](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/tools/write_approval.py)和[技能回退](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/tools/skill_ledger.py#L569)。

### 会改变使用结果的差异

| 项目 | Hermes 与 Miku 的实际差异 | 判断 |
| --- | --- | --- |
| 自动计数 | 固定版本 Hermes 在**开始模型迭代、尚不知道会不会调用工具**时加一，要求有 `skill_manage`，前台使用该工具会重置计数。Miku 在助手消息结束时只计实际含工具调用的消息，按成功交付且未覆盖的来源记录累计。门槛同为 10，触发时机不同。 | 上次把两者说成同一机制有误。原产品文档也把上游写成“带工具调用的迭代”。照 Hermes 会让纯文字会话也可能触发检查；沿用 Miku 口径则应明确这是产品差异。两种行为均允许零候选。 |
| 来源与定时工作 | Hermes 默认阻止 cron 自动复盘。Miku 的定时任务创建普通 worker，运行来源同为 `delegation`，自动复盘没有辨别定时来源。 | 用户指定普通 session 和 worker 是必要适配；把无人值守的定时执行一并纳入是我额外扩大了自动触发范围，原设计没有单独要求。 |
| 手动复盘 | Hermes CLI 有历史即可显式复盘当前对话，指定重点会优先于通用指令。Miku 在无新增材料时拒绝无参数重跑；有重点且材料已覆盖时只取最近一次交付。排队中可改重点，运行中提交不同重点会报错。 | 自动去重有依据，把同一限制施加给用户的主动复盘、缩窄查阅范围、丢掉重点优先级，都不能称为必要适配。Hermes 手动命令还能请求记忆审查；Miku 只做 Skill 符合项目范围。 |
| 前台主动纠正 | Hermes 前台在有技能工具时能主动调用 `skill_manage`；Miku 普通 session 与 worker 的技能管理工具只在后台复盘中提供。普通文字纠正可能留到门槛，或者需要手动 `/refine`。当前前台指令还把直接编辑技能限定为用户明确要求。 | 避免绕过待审有依据。让用户只能等待或手动触发，没有完整复用 Hermes 的主动提案能力。是否暂存与能否提出是两件事，无须增加任务分类器。 |
| 后台保护 | Hermes 对来自复盘的技能写入执行内容扫描，检查新增发现，扫描失败或结果不允许就阻止写入；用户批准暂存操作时也保留相应来源。Miku 检查 JS、Python、PowerShell 脚本能否解析，其他类型标成未检查。语法失败照样能启用。 | **实质缺失。** 产品要求与改动相称的检查，所以语法检查有用，但它不能代替上游的后台写入扫描。 |
| 待审单位与产生时机 | Hermes 按一次独立写入或一批 `operations` 创建待审项；一批可包含有意绑定的多文件修改。Miku 工具成功后先记草稿，到整个复盘返回时把所有调用、所有技能压成一个候选。不同调用之间只要同属一次复盘，就一起启用、拒绝和撤回。 | 整轮捆绑是我自加的决策，剥夺了用户分别批准两个改进的能力。失败退出前完成的操作也可能仅留在草稿里；当前普通失败与抢占恢复走不同路径。相同文件改动去重及来源可追溯本身有设计依据。 |
| 文件变更工具 | 两边都有有序批次、读后写、create、局部 patch、整篇改写和支持文件操作。Hermes 使用与文件编辑工具一致的容错匹配，并在执行前拒绝同一批中会抹掉先前结果的覆盖操作。Miku 只做精确字符串匹配，却允许第二次整文件写悄悄覆盖第一次。 | 一个地方额外收紧，一个地方漏校验，均没有 Pi 或产品设计方面的必要性。复盘不提供整技能删除符合该提示词的用途。 |
| 格式和大小 | 64 字符名称、改写描述时的 60 字符预算、1024 字符描述上限、100,000 字符正文、1 MiB 支持文件、单批最多 20 项均有上游出处。Hermes 的支持文件写入还检查 100,000 字符；Miku 只检查字节上限。Hermes 要求文件头存在 `name`，Miku 在编辑时能把它删掉；新建时却额外要求 `name` 与目标名称完全一致。Hermes 还会拒绝接管已有非空技能目录，Miku 新建时主要看目标主文件是否已存在。 | 不能把整套校验称为完全复用。Windows 不合法路径和防止待审期间文件被重定向有平台依据；新建规则与编辑规则一严一松，应分别处理。 |
| 复盘能读什么 | Hermes 的技能复盘默认还允许 `read_file`、`search_files`，读文件可登记读后写标记。Miku 固定只给列技能、看技能、管理技能三个工具，只有技能专用读取能留下标记。 | 限制复盘只能访问选定材料和技能有设计依据；在允许范围内也没有同等的只读搜索能力，是能力差距。无须放开整个文件系统。 |
| 历史与成本 | Hermes 同模型复用父会话的提示、工具声明与历史前缀；改走其他模型时压缩旧历史，默认保留最近 24 条并处理工具消息边界。Miku 把选定记录重新打包成 JSON，其中既有输入、纠正和结果，也有可能包含这些内容的原始轨迹；没有对应的跨模型摘要。 | 选择允许的历史是必要适配。重复发送内容、缺少异模型摘要、无法原样复用上游缓存都可能影响长任务成本；未做等量计费测试，不能给出成本倍率。 |
| 预算和中断 | 两边都有 16、75%、600,000、120,000 这些预算值，非正的输入预算可取消该项上限。Hermes 在自己的迭代循环和输入用量上控制；Miku 在有工具结果的轮次检查，抢占后重新进入 `run()` 会把两项计数清零。 | 保存草稿以便继续是必要适配，但同一个逻辑复盘连续让位可重新获得预算。把单次运行的数字写成整次复盘的保证不准确。 |
| 模型路由与配置 | Hermes 通常要求具体 provider 和 model 成对才改路由，解析失败会告警并退回来源模型；无效输入预算会用推导值。Miku 允许单填一边去匹配，找不到就使复盘失败；配置格式错误还能使整个后端加载失败。 | 走 Pi 的模型注册表和共享凭据有依据，额外的路由语义与整机启动失败没有必要。 |
| 恢复与持久化 | 原设计要求前台优先、保存必要进度；Miku 用持久 run、Pi 历史和草稿实现。Hermes 有按场景的取消、对托管本地模型的闲时派发与有界重排；Miku 将被前台抢占的复盘放回现有队列。普通失败保留草稿，显式继续只复用 `interrupted` 会话。 | 保留已有队列和必要恢复状态。不要照搬本项目没有的托管推理服务；也不能把所有中断、失败和重试说成已经等价。 |
| 反馈、可见性与开销 | Hermes 从工具结果汇总真实操作并向父会话归集复盘用量，可配置通知。Miku 从实际草稿判断有无候选，但理由取模型最后回复；用户可看 diff、来源和检查，复盘用量未按相同方式归到来源工作。调度与候选去重会反复读取全量运行记录或候选正文。 | 默认安静、独立列表与差异可查应保留；展示真实改动可以减少对末尾文案的依赖。全量扫描是实现成本，当前没有长时间、大历史规模的性能测量。 |

实现可核对[触发与选材](../src/work/skill-reviews.ts)、[执行与抢占](../src/work/index.ts)、[模型与预算](../src/harness/pi.ts)、[后台工具](../src/skills/index.ts)、[检查](../src/skills/checks.ts)、[候选启用](../src/skills/candidates.ts)和[配置加载](../src/config.ts)。上游对应[迭代计数](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/agent/turn_iteration_prep.py#L144-L172)、[前台计数重置](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/agent/tool_executor.py#L738-L745)、[手动入口](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/hermes_cli/cli_commands_mixin.py#L1505-L1524)、[定时任务](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/cron/scheduler.py#L2472)、[技能校验与扫描](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/tools/skill_manager_tool.py)、[批量校验与暂存](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/tools/skill_manager_batch.py)、[作用域及预算](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/agent/background_review.py)和[抢占与调度](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/run_agent.py#L780-L870)。

### 模块与用户入口

现有分工可以保留。工作层持有会话、选材与排队，技能模块持有工具和文件变更，只有 harness 导入 Pi 执行包，前端使用 HTTP/SSE。高耦合最明显的地方是预算由 harness 计、抢占恢复由 work 决定，却没有交接已用预算；另一个是技能模块直到整次复盘结束才发布候选，把这次复盘的所有修改绑定在一起，并用同一段模型回复解释它们。修正这两处无须新建学习平台或第二个调度器。[执行预算](../src/harness/pi.ts) · [任务生命周期](../src/work/index.ts) · [候选发布](../src/skills/index.ts)

TUI 支持从主对话选择来源、查看差异后返回、启用和撤回；用户身份可回看自己的候选，主 Agent 查询会按来源可见性过滤。普通文本客户端的 `/refine` 总是提交当前选中的会话，从主对话直接输入会被后端拒绝，要先选择工作会话。TUI 选择器过滤单会话排除状态，但没有结合全局关注开关和是否有工作可复盘，列表里能出现随后被后端拒绝的选项。这些属于入口一致性问题。启用后新会话正常发现技能；已有会话沿用 Pi 的加载和显式刷新机制，符合原设计。[终端选择器](../src/terminal/skills.ts) · [纯文本客户端](../src/cli.ts) · [来源权限](../src/work/skill-reviews.ts)

### 没有理由原样搬过来的上游设施

Hermes 支持技能与记忆联合审查、Curator 使用统计与锁定、插件与 profile 资源、可配置额外工具、技能查看时的依赖就绪信息，以及它自己管理的本地推理服务。`skills.create_dir`、`external_dirs` 在项目中已有 Pi 资源发现与安装目录承担相应职责。上游还有复盘专用端点、凭据和异模型推理强度等路由设置；Miku 的注册模型和全局认证应当优先。对没有对应需求的参数，应逐项标为未适配，不能为追求参数数量重新建一套运行时。旧 Hermes 调用记录的平铺参数也无需强行成为 Pi 新工具的接口。[上游可选路由与工具](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/agent/background_review.py) · [上游闲时调度](https://github.com/NousResearch/hermes-agent/blob/f7e2898aaefc8f967dbf7345e3999a65672fe60e/agent/review_idle_queue.py)

### 本次验证

| 隔离样例 | 实测 |
| --- | --- |
| 门槛 2，连续两轮简单算术，模型固定返回文字、从不调工具 | 原版 Hermes 实际 Agent 第一次计数 1，第二次触发技能复盘并归零；用探针记录启动请求。Miku 的真实 Pi 子进程两次均计 0，没有复盘。 |
| 在同一场复盘中分别发出两次创建操作 | Miku 最终只发布一个包含两个技能名的候选。 |
| 同一批对同一个支持文件两次完整覆盖 | 上游批量校验拒绝；Miku 通过，只保留第二份内容。 |
| 写入 100,001 个 ASCII 字符的支持文件，以及删除已有主文件的 YAML 名称 | 上游对应校验均拒绝。Miku 分别接受。 |
| 提交有普通语法错误的示例脚本 | Miku 记录检查失败，批准调用仍实际把文件写入并返回已启用。 |
| 同一份工作无新材料，再次调用无重点的手动复盘；将预算写成不可解析的字符串 | Miku 分别报“没有尚待复盘的已完成工作”和配置加载错误。Hermes 的预算解析返回默认推导值。 |
| 现有工程检查 | 本次类型及 36 个源文件模块边界检查通过，Skill 专项 5 项测试通过。之前的 77 项全量回归与两类远程模型对照是历史结果。那些对照证明月结和发布规则可以跨会话复用，覆盖不到本审计列出的差异。 |

本次变更范围只有这份审计记录。修正优先级应先看会上线生效的行为：后台写入保护、独立候选的审批粒度、手动关注点、批量与大小校验；随后处理模型路由和计费边界。自动计数涉及原产品文档与上游执行结果的真实冲突，应在修改前明确选择哪种使用体验。
