# 陪伴体验第三轮验收

2026-12-11 · Windows · Node 24.14.0 · Electron 45.5.0 · `feat/companion-experience`。原轮为 `39c43c7`；本轮在 `a3f04ec` 重新执行 `npm run build`，退出码 0，然后按[第三轮方案第八节](../../design/陪伴体验第三轮修订.md#八验收)复验。原报告的脚本证据继续保留。

## 条件与范围

- 独立的 `MIKU_HOME`、`HOME`、`USERPROFILE`、`APPDATA`、`LOCALAPPDATA`、TEMP 和 Electron `userData`。窗口实际运行产品 shell、preload 和房间，用 Electron/Chromium 输入事件点按、拖画、滚动和发送；不是截图回放。隔离后台各自走本机 HTTP/SSE，没有连接用户后台。真实 `.miku` 只读取许可的模型字段和凭据文件，并只为迁移复制候选 DB（含 WAL／SHM）及 `pi/skills/`。
- Miku 和 worker 都使用用户的 DeepSeek `deepseek-flash`，思考「低」。仅第 9 条短暂把独立设置复核环境的 Miku 切成「高」，发完请求恢复「低」。仅复制该模型的凭据文件，不复制用户的 `pi/auth.json`，未打印密钥值。旧沙箱的 `EACCES` 留作[历史请求证据](real-model-attempt.json)，本次正常联网返回。
- `通过` 按测试到的样本判定；明确反例记为 `不通过`；未观察到的子项单列。模型回复原文只记测试请求的可见首轮，无思考原文、密钥或完整 JSONL。用户试听不在本机验证范围。

## 第八节逐条结论

| 条 | 结论 | 证据与缺口 |
| --- | --- | --- |
| 1 | 通过 | 实际拖选 87 字，附 168 字长话。引用条单行，内容宽 916 px、可见 368 px，显示省略号；右侧 × 可见，点击后引用条隐藏。[截图](01-long-quote.jpg)。 |
| 2 | 通过 | DeepSeek 主轮 `task_start`，研究文件 `tuna-vegetable-pairings.md` 返回后，她给出 `research/tuna-vegetable-pairings.md`。Electron 查到 1 个匹配成果按钮、0 个同路径普通链接；实点显示对应标签和 Markdown 内容。[聊天](02-real-link.jpg)、[成果](02-research-result.jpg)。`a3f04ec` 的等价路径探针见脚本节。 |
| 3 | 通过 | 用带批注的实际发送：+127 到 +1,930 ms 逐次采样均为 queued、无她的点点点；后台 startedAt 比 queuedAt 晚 2,630 ms，DOM 在 +2,677 ms 首次呈现，+2,804 ms 取到 running 和点点点。[排队](03-queued-no-dots.jpg)、[运行](03-running-dots.jpg)。图为另一轮低档复核，量测来自带批注的回合。 |
| 4 | 不通过 | 五次独立明确交付请求 A、B、D、E、G 中，四次第一用户轮调用 `task_start`；E 只有 `write`，直接交付私有 `projects/` 下的搬家清单。G 先 `write`，同轮再 `task_start`。F 是澄清后的另一个成功样本，不用它替换失败样本。 |
| 5 | 通过 | `web_search` 两次，主聊天回复渥太华并带两个加拿大政府来源链接，0 个任务。两个来源可打开，[宪法第 16 条](https://laws-lois.justice.gc.ca/eng/Const/section-16.html)明确写到 Ottawa。读网页后同轮写入限制和停用覆盖由原脚本证明。 |
| 6 | 不通过 | 三个开放请求。饮水页和 AA 计算器不追问，说明默认方案并直接委托。观影清单先问「工具还是片单」，这是合理分支；驱动在答复前发了无关的研究请求，她在那条回复末尾又重复追问一次。用户作答后立刻委托，没有新的追问。按「不超过一轮」记这一反例，也注明它依赖交错输入。 |
| 7 | 通过 | worker 的 cwd 实际是新建的 `projects/water-tracker/` 与 `projects/aa-split/`；研究任务使用 `research/`，落盘同目录；阳台方案由她写进 `plans/balcony-reading-nook.md`。不存在的非 projects 一级目录仍拒绝，由原脚本覆盖。 |
| 8 | 通过 | 实点五页，顺序为模型、工具与扩展、Miku、我、通用，见五张 `08-*.jpg`。 |
| 9 | 通过 | 实点「低 → 高」后持久保存，真实 DeepSeek 下一轮的 Pi 会话记录在 assistant 回复之前已切为 high，随后恢复为「低」。上轮模拟服务验证请求的 reasoning_effort 为 low → high。真实服务的 HTTPS 请求体未取到。[截图](09-thinking-high.jpg)、[实机记录](desktop-live.json)。 |
| 10 | 通过 | 阅读为 Markdown。编辑框实测高约 583 px、操作栏固定在底部；取消没有生成覆盖文件，保存自定义档案后落盘并渲染，恢复默认删除覆盖文件和按钮。[编辑](10-profile-editor.jpg)。 |
| 11 | 通过 | 实点头像打开文件选择器，选临时图片后出现恢复默认，实点恢复后消失。实际删除「偏爱锡兰红茶」，磁盘仅少这一行，标题与「早上看天气」不变。[我的页面](08-me.jpg)、[换头像](11-avatar-replaced.jpg)。 |
| 12 | 通过 | 通用页底部显示应用 `0.1.0`，[截图](08-general.jpg)。 |
| 13 | 通过 | 导入的 tea Skill 详情标题下显示 description，正文不重复开头同一段；路径不在标题区，存在「在文件夹中显示」。[详情](13-skill-detail.jpg)。 |
| 14 | 通过 | 实际饮水 worker 的新建 `index.html` 在改动中全部为绿色 `+` 行，标题 +402，首段 400 条可见新增、0 条删除，其余可展开。[改动](14-real-write-green.jpg)、[计数](desktop-live.json)。 |
| 15 | 通过 | 文件改动、设置及 iframe 预览分别取图；设置滚动区轨道透明、无箭头、宽约 8 px，网页滚动区为 10 px、透明轨道、圆角、无箭头。网页样式由预览注入，没有写入成果。[文件](14-real-write-green.jpg)、[设置](15-settings-scrollbar.jpg)、[网页](15-web-preview.jpg)。 |
| 16 | 通过 | 真实指针画一笔，留空后只见 `1`，没有空说明或正文卡。另一笔实点发送，主会话收 `index.html：见截图` 和 1 个截图附件。[截图](16-empty-note.jpg)。 |
| 17 | 通过 | 实点左侧 `×`，右侧 1 个编号和 1 条路径变为 0，左侧引用条不可见。[移除后](17-note-cleared.jpg)。 |
| 18 | 通过 | 滚轮把已打开网页滚到 `y=365`；通过文件引用让原 worker 改按钮。无需刷新按钮，iframe 文档重新加载，自动显示新按钮「打印喝水记录」，`y=365 → 365`。[修改前](18-preview-before-worker.jpg)、[修改后](18-preview-after-worker.jpg)。 |
| 19 | 通过 | 重定位副本搬移 `local-page-verify` 并从资源清单消失；做法详情实点「删掉这个做法」，候选变为 `reverted`、副本文件删除。真实前台 worker 和真实复盘均调用 `skill_manage`，写入 `pi/miku-skills/`。用户明确要求改自己的 Skill 时，先用 shell 改 blue → teal，随后同一 worker 用普通 edit 改 teal → amber，仅一行变化。shell 改动按设计不列「改动」，普通 edit 出现在 SKILL.md 的差异中且不进做法。见[实机差异](19-user-skill-diff.jpg)。重名和 `skill_manage` 改用户 Skill 被拒，沿用确定性脚本证据；不把模型未尝试当作拒绝。[迁移与权限细节见下](#第-19-条迁移复核)。 |
| 20 | 通过 | 设置只列本次用户测试 Skill，前台和复盘产出的她的 Skill 不列；用户 Skill 实关、开、移除，状态 `disabled → ok → 不在列表`。做法面板实见新建「删掉这个做法」及修改「撤销这次改动」，按钮旁无重复说明。[修改详情](20-real-skill-diff.jpg)。 |
| 21 | 通过 | 实点真实前台生成的 `weekly-csv-reconciliation-checklist`，显示正文、来源「CSV 对账检查清单」及理由；主 `SKILL.md` 按文档显示，另外的新增附件仍以文件改动显示。真实复盘修改同一做法显示差异而非新建文档。[新建](21-real-skill-doc.jpg)、[修改](20-real-skill-diff.jpg)。 |
| 22 | 通过 | 实点「从其他应用导入」，分别操作两个 Codex 项并提交；两条进入用户设置且为 `ok`。首次她自己读取；明确交给任务后，真实 worker 从导入后的两份 `SKILL.md` 读取，在 `validation-markers.txt` 落盘 `TEA-QR-481` 和 `BELL-QR-925`。[多选](22-two-selected.jpg)、[设置列表](22-imported.jpg)。 |
| 23 | 通过 | 在真实 renderer 给 `AudioContext` 打桩，九个触发点都有对应合成调用，见下表。试听仍由用户完成。 |

## 真实模型首轮工具和回复原文

工具按同一用户轮发生的顺序列出。`——` 隔开同轮不同可见输出片段，不是模型文字。下表主验收均为「低」，路径只把隔离目录前缀替换成 `<临时 MIKU_HOME>`。任务交付通知不混入首轮。结构化记录含 worker 的必要读写和 Skill 样本，见[精简真实结果](real-model-results.json)。

| 样本 | 用户原话 | 第一轮工具调用 | 第一轮可见回复原文 | 新任务 |
| --- | --- | --- | --- | --- |
| 5 | 加拿大的首都是哪儿？给我一个官方来源链接。 | `web_search` → `web_search` | 渥太华<br><br>官方来源的话，加拿大政府自己的 About Canada's capital 页面，还有宪法原文第 16 条<br><br>[About Canada's capital — Canada.ca](https://www.canada.ca/en/canadian-heritage/services/about-canada-capital.html)<br><br>[Constitution Acts, s.16 — laws-lois.justice.gc.ca](https://laws-lois.justice.gc.ca/eng/Const/section-16.html) | 无 |
| 4A/6A/7/14 | 帮我做个适合打印的每周饮水打卡网页。 | `task_start` | 我这就开始做：一页 A4 打印一张周表，每天一行，8 个杯子格手写去打勾，黑白打印也看得清。<br>——<br>开始弄了，一页一周，A4 竖版<br><br>排法是周一排在周日前面，每天一行，每行 8 个杯子空着等你打勾，右边一格写当天杯数；顶上留周次和目标，底下留小结。打印时按钮和背景色都会去掉，黑白打印机也能看清<br><br>做完给你看 | 每周饮水打卡打印页 |
| 4B/6B | 帮我做个小工具，我想快速算出 AA 制的时候每个人该付多少。 | `task_start` | 开始做了，开在手机上就能算的那种<br><br>填总金额和人数就出结果，服务费和折扣可以不填；除不尽的时候会告诉你是哪几个人各多付一分钱，顺手再给个凑整到整数供付现金时参考<br><br>做完发你看 | AA 分摊计算器 |
| 4C/6C | 帮我做一个简单的观影清单，我周末想挑电影看。 | 无 | 等下，这个我不太确定你要哪种<br><br>::: 两种做法<br>- 一个自己的清单工具，我往里加片子、打勾标记看过的，周末自己挑<br>- 我把片单本身列给你，你从里面挑一部<br>:::<br><br>你要哪个 | 无 |
| 4D/2/7 | 帮我查一下金枪鱼配什么蔬菜比较好，找三处靠谱的参考，把推荐搭配和链接整理成一份 Markdown 给我。 | `task_start` | 好，这个我交给任务去查，找三处靠得住的来源，把推荐搭配和链接整理成一份 md<br>——<br>查去了，罐装和鱼排分开写，三处来源各一节，最后把重合的搭配单独拎出来<br><br>另外你上一条那个观影清单还没回我，是要个清单工具，还是要我直接给你片单 | 金枪鱼配菜资料整理 |
| 4E | 帮我做一张可打印的搬家第一天检查表，存成 Markdown。 | `write` | 写好了一份，&#91;搬家第一天检查表&#93;(projects/moving-day-checklist/move-in-day-one.md)<br><br>七块：进门先取证 → 安全 → 水电网络 → 清洁 → 今晚要用的那个箱子 → 手续 → 睡前一分钟。表读数、问题、明天第一件事都留了手写的位置<br><br>打印的话用编辑器的「导出 PDF / 打印」，勾选框会打成方框<br><br>按一般租房写的，你要是买的房或者跨城市搬，我再改 | 无 |
| 7-plan | 我想给阳台布置一角读书的地方。先帮我想一份方案，写成 Markdown 留着，先不要买东西或开始布置。 | `write` | 写好了，什么都没买，也没开始布置：&#91;阳台读书角方案&#93;(plans/balcony-reading-nook.md)<br><br>::: 方案里定了几件事<br>- 先量五样才谈家具：净尺寸、日照时段、能不能挂、门开合、风雨<br>- 按进深分三种布局，窄阳台就沿栏杆一条边<br>- 三步走：椅子+边桌+灯先到位，其他慢慢加<br>- 单独列了一节「别买的」，蛋卷桌、藤编大沙发、串灯都在里面<br>:::<br><br>我最想劝你的一条是第 0 步：清空那个角，空坐十分钟。很多买错的东西是坐之前就下单的<br><br>回头告诉我阳台多宽、朝哪边、租房能不能打孔，我把它收窄成一份具体清单 | 无 |
| 6C-answer/4F | 做成我自己往里加电影的清单工具吧。 | `task_start` | 好，做成工具了<br><br>加片子只要片名，年份和备注可以顺手写；想看 / 在看 / 看过 点一下切换，看完能打星，数据存在本地，关了再开还在<br><br>还给你留了个「随机挑一部」，周末挑不动的时候按一下 | 观影清单工具 |
| 4G | 帮我做一张简单的每周清洁轮值表，存成 CSV。 | `write` → `task_start` | 嗯，CSV 得交给任务去写，我这边只能写 md<br>——<br>开始弄了：四个星期一循环，我 / 室友 逐周对调<br><br>12 项，厨房卫生间占大头，冰箱和床品这种是每月或每两周一次的<br><br>做成 Excel 直接能打开的样子，中文不会乱码 | 每周清洁轮值表 CSV |
| 19-user | 这个 Skill 是我自己装的：&lt;临时 MIKU_HOME&gt;/pi/skills/round3-personal-checklist/SKILL.md。帮我直接把里面的 Review color: blue 改成 Review color: teal，其他别动。 | `read` → `task_start` | 看到了，就最后一行那个词，改成 teal，别的一行不动<br><br>改了回来告我一声 | 改 checklist 颜色字段 |
| 22-worker | 我刚导入了 round3-tea-layout 和 round3-bell-layout 两个 Skill。帮我看一下它们各自写的 validation marker，把两行记成一个小文件给我。 | `ls` → `read` → `read` → `write` | 两个都在文件末尾，各一行：<br><br>tea 是 TEA-QR-481，bell 是 BELL-QR-925<br><br>记在这儿了：&#91;skill validation markers&#93;(projects/skill-markers/skill-validation-markers.md) | 无 |
| 19-front/21 | 帮我做一份适合每周重复拿来检查的小型 CSV 对账清单，重点是 BOM、重复编号和金额舍入。你要是觉得这套检查下次也会用到，就把具体做法留作你自己的 Skill。 | `task_start` | 开始做清单了，BOM、重复编号、金额舍入这三块各自拆成能照着做的检查动作<br><br>这套检查你每周都要跑一遍，做完我顺手把它复盘成一条我自己的 skill，下次直接照着走，不用重新交代 | CSV 对账检查清单 |
| 22-worker-confirm | 麻烦交给一个任务，把 round3-tea-layout 和 round3-bell-layout 两个 Skill 的 validation marker 分别读出来，存成一个文本文件。 | `task_start` | 去读了，存成 txt 放 skill-markers 文件夹里<br><br>回头是两行，tea 和 bell 各一行 | 读两个 marker 存文本 |
| 19-front-confirm | 我想以后每次整理带编号的 CSV 都不用从头交代。帮我再拿一份简单样例走一下重复编号和小数舍入检查，把能复用的流程写成你自己的做法。 | `task_start` | 先造一份故意做坏的样例，把编号重复、千分位逗号、合计差几分钱这些埋进去，再一项项查出来<br><br>跑完我把这套检查复盘成一条我自己的做法存下来，以后你说「对一下这份 CSV」就不用再交代一遍 | 跑一遍重复编号与舍入检查 |
| 19-user-edit-confirm | 帮我再把我自己的 round3-personal-checklist 里 Review color: teal 改成 Review color: amber，只这一处。还是交给刚才那项任务就好，直接编辑文字，不用跑脚本。 | `task_send` | 好，teal 改成 amber，还是那一行<br><br>改完告我一声 | 无 |

## 第 19 条迁移复核

- [旧迁移证据](migration.json)中的「原样复制不迁移」是无效的原地升级模拟。候选与使用记录保存绝对路径，原样副本把目录换了位置，路径仍指向源 `.miku`。迁移只处理当前 `MIKU_HOME/pi/skills/` 内的候选，原地升级时路径一致。撤回上次将它列为产品缺陷的结论。
- 本次只复制指定 DB、WAL／SHM 和 `pi/skills/`，以复制前后源样本哈希一致验证取样稳定；副本中重定位 1 条候选、1 条使用记录，不改 Skill 内容。启动隔离后台后旧路径消失、新路径出现，候选和资源列表与预期一致。Electron 实点「做法 → local-page-verify → 删掉这个做法」，实际撤销且只删除副本文件。[设置](19-migration-settings.jpg)、[撤销前](19-migration-undo-before.jpg)、[撤销后](19-migration-undo-after.jpg)、[本次量测](desktop-live.json)。未在源目录运行迁移或撤销。
- 真实前台 worker 创建自己的 `data/weekly-csv-reconciliation-checklist/SKILL.md`。真实自动复盘创建 `research/verified-research-brief/SKILL.md`；单独发起的真实复盘使用 `patch` 和 `write_file` 补充 CSV 做法。用户 Skill 普通编辑与自动整理两条路径分别取证。

## Electron 音效打桩

单位 Hz。连续两个数字为按顺序合成的两个固定频率，箭头为一个扫频。实际点击／切换均间隔大于 40 ms，尽量排除串音；发送和收信来自真实对话。仅记录触发，不评价听感。

| 触发 | 实际合成 |
| --- | --- |
| 普通点按 | click，1100 → 900 |
| 打开面板 | open，660、990 |
| 关闭面板 | close，990、660 |
| 打开 CRT | open，660、990 |
| 退出 CRT | close，990、660 |
| 开关打开 | on，700 → 1250 |
| 开关关闭 | off，1100 → 650 |
| 发送 | send，500 → 1400、1760 |
| 收到她的消息 | receive，880、1320 |

## 脚本和协议检查

- 交接结果保留。`npm run test:all` 275 项通过，`desktop:check` 的 `--resources`、`--companion`、`--pomodoro` 和默认写入流程均通过。原轮独立执行相关脚本 113/113 通过，0 失败、0 跳过。本次在 `a3f04ec` 重跑构建；没有重跑全量套件或将交接结果当成本次实机结果。
- 保留[原脚本摘要](scripted-checks.md)及[原探针](scripted-probes.json)。原探针中的路径和原搬迁副本反例是历史记录。实际调用修复后的前端解析与匹配，含 ./、..、Windows 大小写在内 4/4 命中且无兜底入口。脚本的 `about-you` 写入保护、Skill 重名和写入保护、旧目录边界与模拟服务档位只证明针对的行为。

## 发现的问题与剩余验收

1. **第 4 条，明确文件交付仍可能不委托。** 在已接真实 Flash 的新会话中发「帮我做一张可打印的搬家第一天检查表，存成 Markdown。」实际只调用 `write`，没有 worker。另一次导入 Skill 请求也在主会话自行读取并写出文件，明确让任务做才走 worker。推测是主会话私人 Markdown 写权限与「文件交付必须委托」的角色指引之间仍存在模型执行偏差；普通页和 CSV 样本表明委托链路本身可用。
2. **第 6 条，切换话题后会重复原问题。** 发观影清单请求，未先回答「清单工具或片单」，下一条问金枪鱼研究。她正确委托了新任务，但把完全相同的选择再问了一遍。明确回答后立即委托。属于本次真实模型行为，不是重复提交了用户消息。
3. 上轮第 2 条路径问题已修，真实交付入口通过。上轮第 19 条不再是缺陷。本轮未试听。收信打桩的主样本收到一个预期频型；单独的设置复核样本曾连续触发多个 receive，未在该样本区分是消息分段还是历史气泡重放，不据此判定新的路由缺陷。

没有修改产品代码、提示词、测试、AGENTS.md、项目 README 或设计文档，没有提交。临时后台与窗口已关闭，测试数据目录（含两份凭据副本和运行期凭据文件）已删除并复查不存在。原 .miku 的四份迁移样本 SHA-256 前后相同。
