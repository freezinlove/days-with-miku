# Days with Miku

在 Windows 桌面房间里与 Miku 聊天，把工作委托给在本机项目目录执行的 worker。Electron 窗口和诊断终端共用一个常驻后台，每个活动会话在独立子进程中运行 Pi SDK。

| 想做什么 | 从哪里开始 |
| --- | --- |
| 确认产品范围和交互目标 | [产品设计文档](<docs/Days with Miku 产品设计文档.md>)。早期目标和取舍见[通用 Agent Harness 项目方向](<docs/通用 Agent Harness 项目方向.md>)。 |
| 修改应用，确定由哪个模块负责、要跑哪些检查 | [开发 Agent 约定](AGENTS.md)和[实施指南的模块表](docs/开发实施指南.md#2-模块与数据归属)。 |
| 调整 Miku 的人格、记忆或提示 | 在[人格预设](personas/miku.md)修改角色表达。记忆机制见[长期记忆与工作区上下文设计](<docs/Miku 长期记忆与工作区上下文设计.md>)，核对模型看到的内容可查[提示词展开示例](<docs/Miku 记忆提示词全文.md>)。 |
| 修改房间、动作或网页表现 | 从[美术制作入口](https://github.com/freezinlove/days-with-miku-art#readme)选工程。跨 Blender 和网页的分工见[Windows 产品架构与资产协作方案](<docs/Windows 产品架构与资产协作方案.md>)。 |
| 查某次验证的条件、结果和遗留项 | 查[开发与验收记录](docs/开发与验收记录.md)。Skill 复盘与 Hermes 的逐项对照见[专题审计](<docs/Skill 自进化对照审计.md>)。 |

## 当前可用

- 独立常驻后台；CLI 退出不停止工作。
- 主 Agent 默认入口、可编辑人格；任务型工作默认委托 worker，非阻塞派发与结果通知。
- 主 Agent 无需选择项目。委托 worker 时明确指定工作目录。个人数据位置固定，启动位置不改变身份。
- 在主对话发消息、引用步骤或提交成果批注，Miku 可以把后续要求继续交给原 worker。
- 独立 Pi 配置与会话；共享安装 Skill／扩展，复用 Pi 原生 MCP。普通 session 不带主身份、委托工具或长期记忆。
- SQLite 保存产品任务与运行关系，Pi 自己保存原始会话；重启识别遗留运行并标为中断。
- 本机带连接令牌的 HTTP 与 SSE 接口；重新连接先获取快照。
- Pi Editor／Markdown／SelectList／滚动与渲染组件构成的 TUI：中文与多行输入、流式展示、Worker 列表、会话选择及本次连接中的草稿保留。
- TUI `/model [搜索词]`：搜索已有凭据可用的 Pi 模型，保存当前会话的选择，下一轮执行生效。
- 多 worker 与普通 session 可共享实际项目目录并发执行，修改直接生效；F5 查看任务结果。
- 并发容量满时保存并排队，空位释放后启动；主对话不占工作容量。
- `/schedules` 管理定时工作，每次到点由后台创建 worker。

新 worker 和普通 session 直接读写选定目录，不自动复制、不锁整个目录、不在每轮结束保存整目录快照，也没有应用成果的必经步骤。各自上下文独立，文件共享；模型通过分工与读取现状协调，系统不保证并发修改绝无冲突。仅在明确要求时使用标准 Git worktree，可把已有 worktree 路径作为工作目录。已有会话沿用实际工作目录。

普通 session 和 worker 的工作都可以进入后台 Skill 复盘，候选由用户启用。主 Agent 已使用本地 Markdown 个人记忆。Three.js 房间可独立预览，也会在桌面窗口中响应聊天事件。TUI 展示流式预览与工具活动，回合结束后以登记结果为准。纯文本模式在回合结束时显示回复。模型返回记录标为 returned（已返回 · 待核验）。

Miku 在主聊天里回答问题、写项目方案、核对结果。联网工具可用时，简单查询由她自己完成，遇到拿不准或可能过时的公开信息会主动查证并附上来源。大范围调研、撰写调研报告、读代码、改项目、跑命令、测试和验收交给 worker。派发后直接回复，后台完成后把任务标识、状态和最后答复直接通知主 Agent，失败时附错误信息；通知也列出本轮改过的文件与交付文件。主 Agent 判断并回复，详细记录与文件按需核对；同一工作的后续要求优先继续原 worker。主对话呈现你和 Miku 的交流。终端 F2 可查看任务状态，F5 可查看原始结果。这条工作规则由 companion 加载，不依赖默认人格文件；主对话可读文件，只能写入和编辑私人目录内的 Markdown 文件。个人手记在主对话中只读。命令与联网交给 worker。更新代码并构建后需重启后台才会加载新规则，仅重新打开 TUI 不会更新后台。

## Windows 桌面版

界面的字体、颜色、图标和控件尺寸见 [2K 设计规范](docs/design/design-system-2k.md)。[Hugeicons Free](web/design/Hugeicons-LICENSE.txt) 图标和[小赖字体](web/fonts/Xiaolai-OFL.txt)的导览字形随应用提供，启动时无需联网下载。

Windows 源码版的任务栏图标使用 `desktop/miku.ico`。若已经固定过旧版 Electron 快捷方式，可取消旧固定，再从运行中的 Days with Miku 窗口重新固定。

同一桌面配置只打开一个 Electron 窗口。再次启动会恢复并聚焦已有窗口，原来的草稿和任务都保留。关窗后后台和任务继续运行。连接恢复后会同步在场、音乐和输入框是否有字。

打开房间后，点击画面或按 Esc 可跳过开场。初见消息来自本地预设，不需要模型。收到第一条时，左下角会出现头像，点开就能读消息。想回复时点「我也想跟她打个招呼」，在居中向导中选择服务商、填写凭据并测试模型。测试会向服务商发请求，可能产生费用。

也可以直接点房间收起聊天。第一次收起聊天后，音乐栏、番茄钟和侧边按钮会随镜头归位一起出现，随后可以选择跟 Miku 参观房间。之后可在「设置 → 通用」重看。

窗口最小化后前 60 秒继续绘制，短暂切回来直接接续。连续隐藏达到一分钟后停绘，工作、消息和她的活动继续。回来时彩带从深蓝底滑过，房间同步恢复到当前时刻。锁屏和系统休眠可立即停绘。

点头像展开聊天，点场景空处收起，窗口会记住选择。收起时显示最近一条消息，待确认事项或错误优先。桌面初次加载最近 50 轮对话，向上滚动时自动补入更早的消息。回看期间收到新消息会保持阅读位置，点击「回到最新」继续跟随回复。完整记录仍保存在本机，Miku 可以搜索未翻到的对话。之后换模型、调整思考强度都在「设置 → 模型」里操作。

任务面板按「今天」「以前」分组，右侧显示本地日期和时间。任务详情点「停下」会立即显示「正在停止…」。如果任务一直没有退出，可以再点「强制停止」。已经发出的操作可能生效，继续前请核对产物。发送时若看到「发送结果待确认」，草稿、引用和附件会保留，重连后先核对聊天记录再决定是否重发。

「＋」右边是表情按钮。表情面板分两页，每页 10 张。点底部圆点或箭头翻页，悬停看含义，点图直接发送。表情和文字可以连发。输入框里的草稿、引用和附件会留给下一条消息。聊天只传表情编号，表情图片保留在本机。

点击发送后可以接着写。连续发送按点击顺序提交，前一条未确认时，后面的内容留在当前窗口，可以单独取回。关闭窗口不会持久保存未发送的草稿。Miku 拿起手机时，回复气泡和头像旁的预览都会等她开始看手机再出现。已经在看手机时，回复到达就显示。任务列表中的「已返回」表示 worker 给出了结果，验证情况看具体答复。

发消息时，Miku 能知道那一刻她在房间里做什么，比如仰靠椅背打瞌睡、玩掌机或在电脑前忙着。合并连发时取第一条的动作。动作只用于帮助她接话，不会附在发给 worker 的用户原话中。

「关于你」里的手记如果在编辑期间被更新，保存时会同时显示最新内容和你的草稿，核对修改后再保存。单独删除一条记录时遇到变化，也会保留原文，等你重新选择。

**日记。** 右侧「做法」下方打开日记，点 Miku 或我切换作者，点日期或左右箭头翻页。右上角的笔可以写或补写自己当天的记录，输入时切换页面会在当前窗口留住草稿。每人每天一页，多段记录共用底下的留言区。所有留言按发表顺序显示。写留言时按 Enter 发送，按 Shift + Enter 换行。没有日记通知、已读和新内容提示。打开右侧面板时会切到靠左的半身镜头，方便同时看她和页面。

双方都能看到彼此的日记与留言。正常记忆回顾时，你新写或修改的日记、你的新留言和相关前情会发给你配置的模型服务。Miku 可以写日记、留言，也可以什么都不写。保存日记不会单独发起对话。Miku 留过的话会在下一次正常聊天时只同步给她一次。

回顾会按天整理双方发言、你在任务面板写的原话和批注、她自己的活动小结及日记材料。后台工作通知只提供标题和当时状态，具体交付仍可在任务里查看。她可以从一件小事写到自己后来想到的东西，普通工作确认可以不记。已有日记保留原文。

**一起专注。** 聊天收起时左上角显示时间和控制按钮，无需模型即可计时。开始后可以直接暂停、继续或结束。展开聊天只会隐藏这一组操作，桌上的 CRT 照常显示同一个倒计时。点击数字或调节按钮设置专注、休息分钟和轮数，默认 25 分钟专注、4 轮、轮间休息 5 分钟，可选单段 1–99 分钟和 1–24 轮。计时中可以查看阶段和轮数、跳过本阶段。点「…」查看统计和提醒，开始前可设置长休息。专注开始、休息和结束时 Miku 沿用原有的陪伴行为。

最小化时继续计时，系统睡眠后保持暂停。退出桌面应用后重开，未结束的专注、休息和暂停都会重置，保留设置和已累计的专注时长。异常退出后重开也一样。用 `npm run desktop` 在 Windows 开发环境运行时，系统通知可通过将依赖中的 `electron.exe` 固定到开始菜单启用。[Electron 的 Windows 通知说明](https://www.electronjs.org/docs/latest/tutorial/notifications#windows)。本机自然日用于计算今日时长。番茄钟设置与专注记录保存在当前 Miku 数据目录的 `focus.sqlite`；旧版本的陪伴 XP 和等级已去掉，专注记录原样保留。

**CRT 上的电台和游戏。** 鼠标停在桌上的 CRT 上，机身会亮起细边，稍后浮出「电台 · 游戏」。按下时机身轻轻一沉，移开就取消。松开进入近景，屏幕上有「电台」和「游戏」两栏。游戏里有节拍（D F J K）、焊点（空格）和磁带跑（空格或 ↑）三个原创小游戏，用键盘玩，Esc 退出。她玩完一整段掌机也会更新成绩。每个游戏旁边列出你和她各自最好的 5 局，排行保存在本机的 `arcade.sqlite`。

你们谁超过了对方的最高分，她都会先等 15 秒，再用接下来的 60 秒找机会搭话。距她刚才的回复还不到 10 秒时会再等等，两段等待同时计算。继续提分不重计时，追平就取消这次搭话。你先开口、她错过了机会，或她只刷新了自己的纪录，最新比分只随下一次普通聊天私下告诉她一次。你单独刷新个人纪录不会引起提醒。进入 CRT 后，电台、游戏列表、游玩、结算和排行榜页面都隐藏聊天。消息照常接收，退出 CRT 后恢复头像、未读数和消息预览。

**轻轻碰她一下。** 在房间或手机近景里点她的头，闲坐、打字、看手机和玩掌机时各有一个小反应。她睡着、做别的动作或正在切镜时就让她安静待着。每次动作结束后歇 10 秒，点击不会打断聊天或调用模型。

**她自己的时间。** 没事的时候她会上网逛逛、写点东西、做点小网页玩具，东西放在她私人目录的 `studio/`，每次的小结在 `studio/log/`。这时房间里她在打字。鼠标停在她头上，会看到「在帮你写文档」「在做一个小东西」这样的一句近况。她在替你忙时优先显示那件事，空闲时不显示。同一作品几次未分享的进展会合起来聊，以最新情况为准。在「设置 → 人格」里可以把「她自己的时间」设为关、少或正常（默认正常）。她自己的时间和主动开口都会用你的模型调用量，选「少」或「关」可以减少。

每天从本地早上 5 点起算，只累计窗口在场的时间。正常档在累计 1～2、3～4、14～16 小时各有一次机会，少档为 3～4、10～12 小时。每段范围内随机确定一次。离开期间不累积时间，已到时间的活动可以在离开后 90 分钟内开始。已有活动可以继续完成。

一起专注时，整组实际工作累计满 5 分钟可以提前开始一次，暂停、休息和跳过的时间不计。开始专注时她手头正在做的那次也算本组的一次。两种方式共享每天的次数，正常档最多 3 次，少档最多 2 次。每次结束后至少隔一小时才能再开始。

房间加载失败时仍可聊天和查看任务，点击「重试」即可重新加载房间。聊天中点击交付文件链接或 Miku 直接引用的本地绝对路径链接，可打开右侧预览。图片、网页、音视频和文档在回复中统一显示为文字链接；回复未引用已交付文件时，聊天保留一处成果入口。右侧按标签打开文件，点标签左边的「成果」选同次交付的其他文件，点「改动」读 worker 的写入与编辑记录。网页、图片、CSV、Markdown、源码和 PDF 直接在面板内显示，音视频用本地 Video.js 播放。路径栏从任务根目录文件夹名开始显示，外部打开和文件夹按钮分别用系统应用打开文件、在资源管理器中定位文件。点路径栏右侧的「引用」把当前文件加入下一条消息，确认发送前可以移除。同一任务的多份文件批注可一起发送，也可在输入框中逐份移除，未发送的批注仍保留在对应文件上。HTML 成果在独立来源中加载任务文件及其明确引用的本地静态资源。网页默认可直接操作，点预览底部中央的批注图标后再选择元素、画笔或文字工具。

首次打开可预览的任务成果，等画面停稳，Miku 会像带你参观房间时一样邀请你。选「好呀」跟着手绘箭头看一遍，选「我先看看」或按 Esc 回到文件。需要重看时，在「设置 → 通用」点「重新查看成果引导」，下次打开任务成果就会直接播放。鼠标悬停在功能图标上，或用 Tab 移到按钮上，可以查看操作名称。

```powershell
npm ci
npm run desktop
```

升级前已运行的后台会继续服务当前任务。任务结束后运行 `npm run cli -- shutdown`，再启动桌面以加载新版接口。

界面动效跟随系统的「减少动态效果」设置。右侧面板收起时立即让出点击，切换详情只过渡内容。翻看历史消息时，旧气泡保持静止、静音。

以本地时间 05:00 换日。每天第一次启动是睁眼、起身挥手和配音；同日再次启动是色带和无声坐姿挥手。前两次起身问候依次说「ミクだよ～」「おかえり」，以后两句等概率。连续隐藏满一分钟恢复时显示色带；满 30 分钟后，在能自然回到闲坐时再挥手，不打断正在进行的聊天。「设置 → 声音」中的音乐音量也控制操作音和问候语。详见[声音素材说明](web/media/audio.md)。

桌面版自带 10 首 STUDY WITH MIKU，默认读取仓库根目录的 [music/](music/)。右上角的歌名和歌手仅供查看，旁边的按钮控制播放、暂停和切歌。点桌上的 CRT 可以选歌，滚轮可浏览整份歌单。也可以在「设置 → 声音」选择自己的音乐文件夹，以前选过的文件夹会继续使用。设计与分层见[桌面版实施方案](docs/design/桌面版实施方案.md)。

## Three.js 三时段房间

桌面和试演都跟随本地时钟：06:00 白天，16:00 黄昏，19:00 夜晚。切换时沿用正在播放的动作和镜头，不提供手动选项。

场景包随应用仓库提交：表面烘焙的房间、主位、手机、CRT 和展板四个镜头、全部定稿动作及其衔接。人物、光照、道具和镜头运动都在 Three.js 中实时完成。场景引擎是 [stage.js](scene/stage.js)，桌面应用和下面的动作试演共用它。

### 从新检出的项目启动

安装 Node.js 24 或更高版本，运行以下命令，再打开[本机动作试演](http://127.0.0.1:4317)。预览从 `scene-assets/` 读取模型和贴图，按[锁文件](scene-assets.lock.json)校验内容。

```powershell
git clone https://github.com/freezinlove/days-with-miku.git
cd days-with-miku
npm ci
npm run scene
```

试演页先播一次启动问候，接闲坐。按钮随当前循环变化，只用于调试动作衔接；产品中由桌面应用的导演模块根据真实状态选择动作。「闲坐」里可以拿掌机、入睡或因来信去打字、看手机；「打字」里可以托腮、扶耳、靠回看屏幕或拿手机。四种清醒循环均有「轻触」按钮，方便反复试演，试演页没有桌面端的 5 秒冷却时间。「动作关系」列出每个循环的出口，也能独立试播镜头、Fufu 和消息气泡。想从同一角度观察手机表演时，可以关闭「手机自动运镜」。

气泡展开到正常宽度后 0.45 秒，人物才开始反应。手机可以放回去打字或闲坐，拇指回信可以在阅读中独立开关。「出口时机」可以选立即，也可以预约未来一个周期内的随机帧。`npm run scene:check` 用实际播放器复核开场问候、循环出口、来信时序、握持与回座相位。

### 美术成员首次设置

需要编辑动作、重烘头发和领带或从美术源构建场景的成员，先安装 Git LFS，再从应用根目录运行下面两条命令。[美术仓库](https://github.com/freezinlove/days-with-miku-art)会克隆到工具约定的 `animation/` 位置。应用与美术各自在自己的分支提交和拉取。

```powershell
git lfs install
git clone https://github.com/freezinlove/days-with-miku-art.git animation
```

要核对当前网页使用的制作源，在新克隆的应用根目录运行以下命令。复核结束后，用 `git -C animation switch -` 回到之前的制作分支。日常制作和审片入口见[美术 README](animation/README.md)。

```powershell
$revision = (Get-Content -Raw -LiteralPath ./scene-assets.lock.json | ConvertFrom-Json).artRevision
if ($revision) { git -C animation switch --detach $revision }
git -C animation lfs pull
npm run scene:audit-actions -- --blender $goo
```

### 场景内容与旧版回看

房间桌上的 Fufu 播放九秒待机，随房间一起暂停和恢复。可在 [单物体视口](http://127.0.0.1:4317/previews/fufu-idle.html) 旋转玩偶、拖动时间轴。两处共用场景包里的同一份模型和动作。改关键帧打开 [fufu-idle.blend](animation/actions/fufu-idle.blend)，改桌面摆位打开 [房间主文件](animation/scene/dayswithmiku.blend)。

改人物夜景受光去 [night-lighting.js](scene/night-lighting.js)，改动作打开美术仓库 `animation/actions/` 中对应的 Action 文件。

每个应用提交只跟踪一个已验收的场景包。`lighting/` 下是三个时段的房间资源，包根目录的角色、动作与道具由所有时段共用。直接运行试演无需制作目录或环境变量。重新烘焙并打包时，参见[三时段资源](docs/开发实施指南.md#三时段资源)。回看已经随 Git 提交的包，检出相应应用版本即可。更早的应用提交仅有锁文件，对应的旧包保存在制作机的 `../archive/Days with Miku/scene-assets/`，按 `bundle` 编号取回即可。早期 Three.js 预览导出位于同一外部归档的 `animation-previews/three/`。

前端的[来信响应参数](scene/message-response.json)指向三个独立人物反应和一个独立气泡。

有美术仓库时，运行 `npm run scene:audit-actions -- --blender $goo`，其中 `$goo` 为 Goo Blender 5.2.1 可执行文件。它把当前网页包与 Blender 同帧比较，输出动作、差异最大的抽查帧、部位和单位；超出采样容差时返回非零。掌机靠姿、配件版本、抽样范围和各路线的衔接定义见[动作衔接与素材一致性](docs/design/动作衔接与素材一致性.md)。

### 从美术源文件构建

美术源文件有改动时，从本仓库根目录重建。需要 Python 3.11+（装有 NumPy、Numba、SciPy 和 Pillow）、Goo Blender 5.2.1、制作机的 MMD Tools 和 glTF 插件，以及作者的标准 V4 原包。两条本机路径可替换。构建会重新导出表面房间、远景、角色、全部动作、手机、气泡、Fufu、房间设置与材质表，默认复用当前锁定的三时段烘焙结果。不指定 `--work` 时重新采样全部动作；开发中指定该目录只会复用整组输入和输出摘要均匹配的动作。房间、几何与 UV 或相关脚本有变化时，按[三时段资源](docs/开发实施指南.md#三时段资源)准备新的 `--lighting` 目录。打包前检查文件非空和外部光照贴图可解码，失败时保留原运行包与锁文件。成功后创建版本目录并切换锁文件。已启动的预览服务重启后使用新包。

团队复现时按锁文件里的 `artRevision` 取得对应美术提交。制作中从未提交的美术工作树试构建时，这项留空，锁文件仍记录实际输入的指纹。原作者素材的取得和分发约定见协作方案。

制作新动作时，美术仓库里的[发束与领带烘焙工具](animation/docs/animation-guide.md#code)直接读取选定的 Blender 场景和帧段。复现历史审片时再提供外部美术归档目录。下方构建命令的 `--archive` 指作者的模型原包 `Miku_V4.zip`。

```powershell
$goo = 'D:/Download/GooBlender-5.2.1/blender-5.2.1-git.0051aee0-windows64/blender.exe'
npm run scene:build -- --blender $goo --archive 'D:/Download/Miku_V4.zip'
npm run scene:check
npm run scene
```

新导出的目录默认被 Git 忽略。验收通过后，在应用根目录把新包和锁文件一起暂存，并从 Git 移除上次提交的旧包。旧包仍留在本机，可在预览切换后移到外部归档。检查暂存内容后一起提交。

```powershell
$bundle = (Get-Content -Raw -LiteralPath ./scene-assets.lock.json | ConvertFrom-Json).bundle
$previous = (git show HEAD:scene-assets.lock.json | ConvertFrom-Json).bundle
git add -f -- "scene-assets/$bundle"
git add -- scene-assets.lock.json
if ($previous -ne $bundle) { git rm -r --cached -- "scene-assets/$previous" }
git diff --cached --stat
```

## 安装与检查

当前本机验证环境为 Node 24.14.0、普通 Pi SDK 与 Pi TUI 1.5.2。Skill 候选的内容扫描与容错补丁直接运行随项目分发的 Hermes 源码，需要 Python 3.11+（Windows 使用 `python`，其他平台使用 `python3`），只用标准库。依赖采用精确版本和锁文件。内置 SQLite 在 Node 24 下会输出实验性功能提示。

```powershell
npm ci
npm run build
npm test
npm run cli -- init
```

init 只在配置不存在时创建数据目录下的 config.json，并显示实际路径，不覆盖已有配置。文中的 npm 命令从安装目录运行；也可在任意目录通过 `node "安装目录/dist/cli.js" ...` 调用，Miku 的身份与数据位置不会随启动目录变化。

默认用户数据位置：Windows 为 `%LOCALAPPDATA%/Days with Miku`，macOS 为 `~/Library/Application Support/Days with Miku`，Linux 为 `$XDG_DATA_HOME/days-with-miku`（未设置时使用 `~/.local/share/days-with-miku`）。首次使用在这个位置的 `data-directory` 文件登记固定的绝对路径。

升级时，若这里还没有数据，会识别安装目录原有的 `.miku` 并登记其绝对路径，继续原地使用配置、历史、共享扩展和旧工作资料；不搬数据库，不改写历史路径。此后从哪里启动都使用同一位置。**已登记的旧 `.miku` 仍是实际数据，请保留它。** 找不到已登记目录时明确报错，不静默创建另一个空白身份。已有用户数据优先，不自动合并多份记录。其他旧数据目录可用 `MIKU_HOME` 显式指定。

`MIKU_HOME` 优先于默认登记，必须是绝对路径，适合自定义数据位置；设置它不会覆盖默认登记。运行 `npm run cli -- doctor` 查看实际 dataDir。项目目录与个人数据目录是两回事，创建工作 session 或 worker 时再指定项目。

## 配置模型

在桌面「设置 → 模型」点「添加服务商」。

- 常用服务商直接列出，其余在「更多服务商」里。选一家，填 API Key（支持的服务商也可以用账号登录），保存即可，这家的模型都会出现在模型选择里。
- 中转站或自建服务选「OpenAI 兼容」或「Anthropic 兼容」，填接口地址、API Key 和模型 ID。模型 ID 从服务商网站复制粘贴即可，可以添加多个；服务提供模型列表时，输入会有提示。名称可留空，按地址自动命名。同一地址的多个 Key 可以各建一个。

「测试并保存」会发一次很小的模型请求，可能计费。测试通过才保存，失败后可以直接修改输入再试，原来的连接和密钥不变。设置中也可以选「仅保存」，跳过模型请求直接应用改动。编辑已有服务商时 API Key 留空沿用旧值，更换地址时需要重新填写。

页面上方有两个选择：

- **Miku 用的模型**：她下一轮回复开始使用；正在生成的回复继续用原来的模型。
- **工作用的模型**：默认「跟 Miku 一样」，只影响之后新开始的工作，已有工作沿用原来的模型。

移除服务商或模型时，设置页会提示受影响的选择。标有「需重新选择」的用途会暂停接收新请求，重新添加同名服务后也需要手动选择。只有工作模型失效时，仍可聊天。已创建的工作，包括还在排队的工作和之后的续做，仍可使用原服务。若希望它们也停下，请在任务列表中停止。

两者各有思考强度，只列出模型支持的档位，模型不支持时不显示。Miku 和工作模型未选过档位时都默认「中」。已有选择继续生效，模型不支持所选档位时沿用 Pi 的就近适配。

上下文窗口、最大输出、图片输入和推理一般不用填。依次采用 Pi 模型目录中同 ID 的模型（ID 带 `厂商/` 前缀时也会去掉前缀再查）、服务商模型列表提供的数值；都没有时按上下文 272K、最大输出 32K、支持图片、不推理使用。个别模型不符合时，在服务商的「高级」里按模型修改，数值可写 `128K`、`1.5M`。请求因输出上限、图片或密钥被拒时，聊天里的错误后会附「去模型设置」。

在 TUI 输入 `/model` 打开模型列表，或用 `/model 搜索词` 直接筛选。继续输入可搜索服务商、模型名称与 ID，↑↓ 选择、Enter 确认、Esc 取消。列表标明当前会话已选的模型；切换会保存，重启后保留。从下一轮执行（包括已排队消息）生效，当前执行继续使用原模型，其他会话不变。没有新增设置框架或全局模型管理界面。

列表复用 Pi 模型目录、数据目录下的 `pi/models.json` 和已有凭据，只传递模型名称与标识，不返回保存的密钥。TUI `/login` 选择服务商及其原生登录方式，API Key 输入遮蔽显示；OAuth 展示 Pi 提供的链接、验证码和输入提示。`/logout` 全局登出。凭据只保存在共享 `pi/auth.json`，主 Agent、worker 和普通 session 共用，不必逐个登录。也可以在安装目录运行 Pi 原生登录命令：

```powershell
$mikuData = (node ./dist/cli.js doctor | ConvertFrom-Json).dataDir
$env:PI_CODING_AGENT_DIR = Join-Path $mikuData "pi"
npx --no-install pi auth login openai --api-key
```

将 `openai` 替换为实际服务商；支持账户登录的服务商也可不带 `--api-key`，由 Pi 引导。密钥在提示中输入，不放在命令参数里。配置好后重新打开 `/model`；已有会话通过 Pi 的凭据存储读取更新，不用为登录重建历史。环境变量、自定义接口单独配置的密钥不由 `/logout` 删除。共享 `pi/models.json` 的变更在下一轮执行读取，当前运行不热切换。

没有会话单独选择时，Miku 配置中的 provider/model 作为显式默认选择；未填写则由 Pi 从原会话、可信项目／共享配置和可用模型中按原生顺序解析。切换主对话不会修改其他会话或新任务的默认值。`/thinking` 按模型支持的级别设置当前会话，下一轮生效，模型切换后的级别由 Pi 处理。也可编辑 init 显示的 config.json。

```json
{
  "maxWorkers": 4,
  "model": {
    "provider": "YOUR_PROVIDER",
    "model": "YOUR_MODEL_ID",
    "apiKeyEnv": "MIKU_API_KEY",
    "apiKeyFile": "api-key"
  }
}
```

在本机设置 MIKU_API_KEY，或把密钥单独写入数据目录下的 api-key 文件。环境变量优先；apiKeyFile 相对本地数据目录解析。不要把密钥写进已跟踪文件或发送到聊天里。doctor 仅显示凭据是否存在，不显示内容。

使用 Pi 内置提供商时填入其准确 provider 和 model。自定义兼容服务额外填写 baseUrl 和 api，例如：

```json
{
  "provider": "my-service",
  "model": "YOUR_MODEL_ID",
  "apiKeyFile": "api-key",
  "baseUrl": "https://your-provider.example/v1",
  "api": "openai-completions",
  "input": ["text", "image"],
  "reasoning": true,
  "contextWindow": 32768,
  "maxTokens": 4096
}
```

将此对象放入配置的 model 字段，按服务的实际能力填写 input、reasoning、contextWindow、maxTokens；上面是字段示例，不是所有模型的推荐参数。已有同 provider/model 的 Pi 模型描述会被保留，包括图像、推理、上下文、输出上限和协议兼容参数。新中转提供商使用 Pi 目录里的准确模型 ID 时，若所有同名描述一致，可以沿用其基础能力；不会带入其他提供商的密钥、价格或协议参数。显式填写的能力值优先。

未知别名且没有能力描述时会明确报错，不再默认为仅文本、无推理或 32K/4K。也可直接使用 `pi/models.json`；协议兼容参数、特殊推理格式、请求头、价格等使用 Pi 原生格式。更换 baseUrl 不会删除其他模型。中转服务自身的兼容性需实测，零价格占位不能当成实际费用。read 工具保留图像能力，TUI `/attach 路径` 可发送文件和图片；剪贴板图片粘贴尚未接入。

人格默认位于安装目录的 personas/miku.md，可直接编辑，或通过配置 personaPath 指向自己的文件；相对路径按安装目录解析，不随启动目录变化，也可以填写绝对路径。手动修改模型连接、人格或配置后重启后台生效；TUI `/model` 切换无需重启。shutdown 会中断仍在执行的工作，后续需核对并继续。

```powershell
npm run cli -- doctor
npm run cli -- start
npm run cli -- chat
```

start 启动隐藏的独立后台进程，日志在数据目录下的 server.log。开发时也可以在单独终端运行 npm run dev；该终端退出会结束它所持有的后台。

`chat` 在交互式终端默认打开 TUI，也可显式运行 `npm run cli -- tui`。`chat --plain` 使用基础文本交互；非交互输入自动使用文本模式。升级前已有后台进程时，请在适当时机 `shutdown` 后再 `start`，避免新界面连接旧接口；关闭后台会中断仍在运行的工作。

## 使用

Windows 上，如果 Pi 只找到 WSL 启动器或没有找到 Bash，Miku 会从 PATH 和常见安装位置查找 Git Bash，仍找不到时改用 PowerShell。要指定自己的 Bash，可在个人 Miku 数据目录的 `pi/settings.json` 中设置 `shellPath`，显式设置优先。

任务详情中的 `Provider finish_reason: content_filter` 表示兼容接口返回了这个结束原因。Pi 将这次执行记录为失败。具体触发原因需要服务商提供诊断信息，此前成功执行的工具操作可以在任务详情中核对。

主对话直接进入 Miku，不需要选择工作文件夹，界面不显示私人运行目录。她保留完整 Harness，系统自动提供执行需要的私人目录。在主对话中自然交代工作，由主 Agent 决定委托；创建 worker 时必须明确传入实际目录。已有任务背景明确时可直接沿用，信息不足时再询问，调研任务也应明确资料或输出位置。执行中可以继续交流或交代新任务。

终端 F2 查看 worker 状态、结果或停止正在运行的任务。F4 回到主对话，F5 查看任务结果，F1 查看帮助。方向键选中条目，Enter 打开，Esc 返回。

Enter 发送，Ctrl+J 换行；支持 Shift+Enter 的终端也可用它换行。Pi 编辑器处理多行粘贴、输入历史和补全。PgUp／PgDn 滚动对话，Ctrl+End 回到末尾；前台不捕获鼠标，复制使用终端原生选择。切换 session 保留各自的未发送草稿；草稿仅在本次前台连接中保存。

聊天内命令：

| 命令 | 行为 |
| --- | --- |
| /tasks | TUI 打开任务列表。文本模式打印任务，另可用 /sessions 查询历史会话 ID |
| /rename 新名称 | 修改当前普通 session 的标题。TUI 也可只输入 /rename 打开编辑框 |
| /use ID、/main | 切换会话或回到主 Agent |
| 普通输入 | 忙时排到下一轮。主对话有草稿时一直等。发消息、手动删空或取消选表情后等 2 秒。打开表情面板或翻页后等 5 秒，点图发出后按新消息计时。工作会话还会等待执行容量 |
| /steer 新要求 | 运行中按 Pi 回合边界引导；尚未执行时仍等待容量，不插队 |
| /queue 要求 | 按顺序处理；空闲且有容量时开始 |
| F6、/queue（不带文本） | 查看待发送消息；TUI 可选中一条立即引导或取消 |
| /refine [关注点] | 复盘当前工作，在主对话里可选择一个普通 session 或 worker |
| /skills | 查看复盘进度、候选依据与差异，启用、拒绝或撤回 |
| /resources | 共享 Skill、Pi 包和 MCP 清单，含来源、配置路径和状态 |
| /mcp | Pi 的 MCP 连接状态与登录入口 |
| /reload | 重新加载当前会话的 Pi 资源与工具连接，保留原历史；运行中默认排到下一轮 |
| /model [搜索词] | TUI 搜索并切换当前会话的模型，下一轮执行生效；不更改其他会话或全局默认值 |
| /login、/logout | TUI 全局服务商登录／登出，复用 Pi 认证；不向模型发送密钥 |
| /thinking | TUI 选择当前会话支持的推理级别，下一轮生效 |
| /attach 路径、/attachments | 添加或移除下一条普通消息／steer 的附件。相对路径按终端启动目录解析，后台在执行时读取文件。主 Agent 可以在派活或追加要求时把选中的附件交给 worker |
| /history | TUI 按需读取 Pi 历史节点，不为查看历史启动执行进程 |
| /fork | TUI 从所选节点之后新开工作 session，保留原会话；文件仍共享，不回档 |
| /compact [要求] | worker／普通 session 经原消息队列调用 Pi 手动压缩；主 Agent 只用 Pi 自动压缩 |
| /respond | TUI 答复等待中的扩展选择、确认、输入或编辑，包括项目资源信任；取消交给 Pi 处理，不默认确认 |
| /schedules | TUI 查看、新建、修改、暂停、恢复、删除定时安排，并查看最近一次结果；文本聊天打印列表 |
| /install 来源、/uninstall 来源 | TUI 添加 Skill、MCP JSON 或 Pi 包，或移除已登记的 Pi 包；纯文本模式使用下面的一次性 CLI 命令 |
| /stop [sessionId] | 停止指定会话并取消未开始消息；仍未退出时再次停止，强制终止其进程树；不停止其他会话 |
| /resume [sessionId] | 显式继续已有会话，先核对当前记录和文件 |
| /result taskId | 查看委托结果与记录入口 |
| /quit | 断开前台，后台继续 |

TUI、文本 CLI 和主 Agent 的 `task_send` 都通过同一后台消息入口。在主对话按 Enter 即可接着说。普通输入会等到下一轮，显式引导由 Pi 在可接收输入时处理。普通工作会话忙时默认排队，可用 /steer 或从待发送列表中选择“立即引导”。转为引导的消息不会再作为下一轮重复发送。主 Agent 用 `when: now` 引导当前轮或用 `when: after` 排到下一轮，默认 `now`。前一轮失败、停止或后台重启时，尚未执行的消息保留记录但不会自动续跑。停止进行中发送的新消息会明确报未接收。主对话不占工作容量；自己派出的 worker 完成通知在主对话空闲时汇总，不灌入全部工具日志。maxWorkers 是普通 session 与 worker 共用的并发容量；满时沿用 queued 记录按接收顺序等待，忙碌会话不阻塞其他可执行会话，不提前创建排队任务的 Pi 运行时。计划模式仍未加入。

任务列表在客户端查看。主 Agent 可用 `task_status` 列出任务，或按 `taskId` 查状态、答复、改动文件与执行步骤。`task_start` 和 `task_send` 自动转交本轮适用的原话和附件，也可用 `quotes` 选取近期对话中模型可见的 `[u…]` 标记。任务面板消息及其附件通过 `task_send` 交给原任务。

定时工作可直接告诉主 Agent，也可用 `/schedules`。每次到点创建新的普通 worker；对某一次结果继续修改时沿用该 worker。支持 `in 30m`、`every 2h`、带时区的 ISO 时间和 cron（如 `0 9 * * *`），默认系统时区，可显式填写 `Asia/Shanghai`。Croner 负责时间计算，work 保存和调度，执行仍用现有 Pi 链路。

后台必须保持运行，退出 TUI 不影响定时工作。关闭后台或电脑会错过触发时间。恢复后只触发一次，不逐次补跑。同一安排下有工作正在排队或执行时，下一期等待，包含对早期结果的续做。后台退出打断定时工作时，关联安排暂停，核对后显式恢复。暂停或删除安排会取消尚未启动的当期工作，已经运行的 worker 使用原有 `/stop`。修改安排只影响之后创建的 worker，暂停的安排修改后仍需恢复。

界面从后台记录恢复输入、追加要求和最终返回，执行中文本预览有 64000 字符上限，重连时恢复最近预览；完整中间工具输出保存在 Pi 原始记录，使用下方 history 命令查看。后台退出后不恢复 token 生成现场。连接中断会显示状态，未确认的请求不会自动重发；网络错误时先核对任务／会话记录再决定是否重试。

也可以用一次性命令：

```powershell
npm run cli -- status
npm run cli -- send "请在 X:/path/to/test-project 委托 worker 检查文档"
npm run cli -- message SESSION_ID "检查这个项目并说明发现"
npm run cli -- queue SESSION_ID "完成当前工作后再补充说明"
npm run cli -- queue SESSION_ID
npm run cli -- queue
npm run cli -- schedules
npm run cli -- schedule "检查项目" "X:/path/to/test-project" "0 9 * * *" "只读检查并报告重要变化" "Asia/Shanghai"
npm run cli -- schedule-control SCHEDULE_ID pause
npm run cli -- guide SESSION_ID QUEUED_RUN_ID
npm run cli -- cancel SESSION_ID QUEUED_RUN_ID
npm run cli -- run RUN_ID
npm run cli -- history SESSION_ID
npm run cli -- shutdown
```

history 默认读取前 16000 个字符，返回 nextOffset；可将 offset 作为第三个参数继续读取。会话、运行、任务 ID 含义不同，status 可以查看关联。

新工作从主对话发起。委托工具和 HTTP `/tasks` 需要明确的绝对路径。已有会话沿用记录的目录，`history SESSION_ID` 查看原会话，`rename SESSION_ID 新名称` 可给普通会话改名。

纯文本聊天中也可用 `/queue` 查看待发送记录、`/guide 消息ID` 立即引导、`/cancel 消息ID` 取消。

## 在工作中改进 Skill

你自己开的普通 session 和 Miku 派出的 worker 都可以积累经验。每个会话单独累计模型迭代，默认门槛是 15 次。一次纯文字回复计一次，同一次模型响应里并行调用多个工具也计一次。调用 `skill_manage` 会重新计数。达到门槛后先交付当前工作，再安排后台复盘。worker 收到过续办或执行中引导时，这批工作交付后不等门槛即可复盘，包括定时 worker。若最后一轮已经调用 `skill_manage`，则仍按门槛判断。定时 worker 不按门槛触发，也可手动复盘。没有新方法时可以产生零个候选。

在工作会话里输入 `/refine` 就能指定这次工作，也可以输入 `/refine 核对月结时的退款处理`。工作还在执行时，结束后再复盘。复盘已经运行时登记的新关注点在当前复盘结束后安排，即使这次复盘失败。主对话的 TUI 可直接选择来源。纯文本模式用 `/refine 会话ID [关注点]` 指定。

每次 `skill_manage` 调用提交一项候选，同批多文件一起启用或拒绝。只可修改 Miku 共享目录 `pi/skills` 中的 Skill，包内、项目和外部 Skill 只读。候选的标题和摘要来自 Skill 文件，理由可由模型另写一句。用 `/skills` 查看复盘状态、来源和全文差异。她空闲时也可能用链接提到待确认的做法，每个候选只交给她一次。扫描拦截或超时不写入候选，复盘会说明原因。可以启用、拒绝或撤回，人工改动冲突时不会覆盖。已经打开的会话需要刷新时用 `/reload`。

一次性 CLI 也可以完成同样的操作：

```powershell
npm run cli -- refine <会话ID> [关注点]
npm run cli -- skills
npm run cli -- skills pending
npm run cli -- skills diff <候选ID>
npm run cli -- skills approve <候选ID>
npm run cli -- skills reject <候选ID>
npm run cli -- skills undo <候选ID>
```

配置文件中的 `skills.creation_nudge_interval` 默认为 15（Hermes 示例值），设为 0 关闭按门槛触发。`auxiliary.background_review.enabled` 默认为 true，关闭后不再自动复盘，仍可手动复盘。复盘默认沿用来源模型，可同时填写 `auxiliary.background_review.provider` 和 `model` 指定已注册的其他模型，找不到时提示并回到来源模型。不同模型复盘压缩较早历史，保留最近 24 条及必要的工具调用前文。`max_input_tokens` 控制单次后台复盘累计输入预算，默认按模型上下文的 75% 计算，上限 600,000，未知时 120,000，非正数关闭该项预算。同一次复盘最多 16 次模型迭代，抢占与显式续办沿用已用预算。重启后的中断复盘可从原工作会话用 `/refine` 继续。

## Skill、扩展与 MCP

**联网扩展。** 应用自带固定版本的 [pi-web-access](https://www.npmjs.com/package/pi-web-access)。主聊天、worker 和 Miku 自己的时间都能搜索、读网页和查看 GitHub 仓库。它是以你的用户权限运行的第三方代码，随应用安装，启动时不联网下载。在「工具与扩展」中可以停用或重新启用。

默认搜索先把查询发给 Exa。若遇到限流、临时服务错误、网络错误，或插件判定响应无效、结果为空，会把同一查询交给 Parallel MCP。两项服务均可免密钥使用，也都有用量限制。切换只适用于自动搜索，不改变直接读取网页的方式。

首次加载扩展时，应用在数据目录的 `pi/web-search.json` 创建默认配置。如果文件已存在，或已通过 `SEARXNG_BASE_URL` 设置自托管搜索，应用就保留原配置。可按[插件文档](https://github.com/nicobailon/pi-web-access#configuration)调整搜索顺序。明确指定搜索服务的请求沿用指定服务。

普通工作 session 与 worker 使用 Pi 原生的项目指令继承：从父目录到当前目录加载，遵守 AGENTS.override.md 优先级与 CLAUDE.md 等兼容规则。主 Agent 的私人目录不继承安装目录的项目规则；共享 Pi 目录中的全局身份指令也不注入普通工作会话。

扩展 notify、MCP 诊断和工具错误保存后显示；`/mcp` 的文字状态可直接查看。选择、确认、输入和编辑请求经 HTTP/SSE 提示，用 `/respond` 答复，不抢输入焦点；重连仍可看到未结束的请求。超时仅在扩展指定时使用其值。自定义 Pi 终端组件、快捷键和主题不复刻，要求自定义组件时明确报错。完整工具内容仍交给模型并写入 JSONL，显示截取不影响执行输入。

资源放在固定数据目录的 `pi/` 下，升级保留旧数据时仍是原 `.miku/pi`。各会话分别加载，不共享会话状态或长期记忆。资源发现、用户 `~/.agents/skills`、项目资源和 `defaultTools` 沿用 Pi。项目信任按 Pi 设置和 `trust.json` 决定，首次需要选择时通过 `/respond` 答复。损坏的共享扩展会被跳过，并在主对话给出一条可打开「工具与扩展」的系统提醒。项目或显式扩展的初始化错误仍会阻止该次运行。无效 settings 在运行时按 Pi 警告回退，管理资源前则需修好文件。

```powershell
npm run cli -- resources
npm run cli -- install "X:/path/to/pi-package"
npm run cli -- install "npm:PACKAGE_NAME"
npm run cli -- uninstall "SOURCE_FROM_RESOURCES"
```

添加接受本地 Skill 目录或 `SKILL.md`、GitHub 链接、MCP JSON 和 Pi 包来源（zip 需先解压）。GitHub 链接可以是 Skill 目录（`tree/<ref>/<路径>`）、`SKILL.md`（`blob/…`）、上层目录或仓库根：只有一个 Skill 时直接添加；有多个时桌面端列出来让你勾选（同名的默认不勾），终端会请你贴具体某个 Skill 的链接；仓库带 Pi 包清单或 `extensions/` 时按 Pi 包安装；什么都没有时提示并留在添加面板。读取时只下载文件列表和各个 `SKILL.md`，桌面端的复制在后台进行。不支持 `owner/repo` 简写。Skill 连同支持文件复制到 `pi/skills`，已有同名 Skill 时不覆盖。Pi 包支持本地路径、npm（裸包名也可）和 Git。CLI／TUI 将本地相对路径按启动目录解析，卸载使用 `resources` 中的包来源。包先下载并用 Pi 检查资源再登记，这一步不运行扩展。结构有效但加载失败的扩展在会话加载时隔离。清单显示安装中、缺失和失败等状态，包的详情列出包含的资源。扩展会以当前用户权限运行代码。运行中不能移除 npm 或 Git 包，本地包只取消引用。断线后查看清单，不自动重复安装。

MCP JSON 接受 `mcpServers`、VS Code 的 `servers` 和裸的名称映射。同名不会覆盖。不转换 VS Code 输入变量、Codex TOML、旧 SSE 或其他工具的插件格式。资源接口可启用、停用和移除 Skill、Pi 包与 MCP，并按需检查 MCP。停用 Skill 只是不再加载，文件保留；移除 Miku 目录里的 Skill 会删掉文件夹并清掉它的停用记录，Miku 目录外的 Skill 只能停用。停用 Pi 包时包内所有资源都不加载，包上原有的过滤记在 `pi/miku-package-filters.json`，重新启用时还原。开关从下一轮对话或工作起生效。独立 Skill 和包里的 Skill 同名时，清单标出「重名」（Pi 只加载其中一个）。检查复用 Pi 的 `mcp list --json`，只返回连接状态、工具名和简短错误，不返回命令参数和凭据。

MCP 直接使用数据目录下的 `pi/mcp.json`，也可使用随依赖安装的 Pi CLI 管理它。在安装目录运行，先从 doctor 取得实际路径：

```powershell
$mikuData = (node ./dist/cli.js doctor | ConvertFrom-Json).dataDir
$env:PI_CODING_AGENT_DIR = Join-Path $mikuData "pi"
npx --no-install pi mcp add filesystem -- npx -y @modelcontextprotocol/server-filesystem "X:/path/to/project"
npx --no-install pi mcp list
npx --no-install pi mcp remove filesystem
```

在应用里添加、移除、启停 Skill，或手动批准、撤回、恢复做法后，主对话和已有 worker 从各自的下一轮起使用新清单。当前工作不被打断。后台自动学习的做法随新会话或下一次正常重载进入清单。直接在磁盘编辑 Skill 或扩展后，发送 `/reload` 刷新。刷新可能让模型重新计算部分上下文。

MCP 支持 stdio 和 Streamable HTTP。普通回合保留同一会话的 Pi 运行时、扩展状态和 MCP 连接，后台关闭时统一释放。共享设置、项目指令或项目 `.pi/mcp.json` 变化后，下一轮按 Pi 信任规则重新加载。资源重载保留历史，可能重连该会话的 MCP。回执列出加载失败的扩展，不保证所有 MCP 已连通。新增环境变量后需重启后台才能继承。下面是一份 `mcp.json` 示例。

```json
{
  "mcpServers": {
    "docs": {
      "url": "https://your-server.example/mcp",
      "headers": { "Authorization": "Bearer ${DOCS_TOKEN}" },
      "exposure": "direct"
    }
  }
}
```

复用当前锁定的 Pi 1.5.2 的加载器、包管理和原生 MCP，不另建插件平台。当前适配扩展工具、执行事件和无需原生 UI 的文本命令；Pi 的自定义弹窗、快捷键、主题和完整 InteractiveMode 没有接入，不承诺所有 Pi 扩展都可直接使用。参考随依赖安装的 [packages.md](./node_modules/@earendil-works/pi-coding-agent/docs/packages.md)、[skills.md](./node_modules/@earendil-works/pi-coding-agent/docs/skills.md)、[extensions.md](./node_modules/@earendil-works/pi-coding-agent/docs/extensions.md)、[mcp.md](./node_modules/@earendil-works/pi-coding-agent/docs/mcp.md)。

前台关闭与后台停止是不同操作。每个活动会话一个独立 SDK 子进程，跨轮保留，排队时不启动；work 管理状态和队列，子进程只执行 Pi。普通停止调用 Pi abort，仍卡住时再次停止终止该会话进程树。后台正常关闭释放进程与连接，后台连接丢失时子进程也请求退出。机器关机停止本机执行；重启只恢复历史和中断记录，不重放消息或外部副作用。原生扩展完全阻塞 JavaScript 时，异常杀死后台不能保证其断连处理有机会运行；应正常 shutdown 或先显式强制停止卡住的会话。

执行参数直接使用 Pi 1.5.2：默认自动重试最多三次、基础间隔 2000 ms，用户在 Pi settings.json 中的修改也生效；HTTP 空闲超时、自动压缩、工具参数等同样沿用 Pi。没有另加任务时长、模型调用次数、token 或工具步数上限，也没有任意步数的“死循环判定”。子进程关闭的一秒退出宽限来自同版本 Pi RpcClient，只用于退出清理。worker 结果通知失败按现有后台时钟、至少间隔一分钟补投，重启也检查待投递结果；这只是 Miku 的通知机制，不重跑 worker、不替换 Pi 请求重试。存储写入失败时停止接收新执行并显示故障，修复后重启核对历史。

## 共享文件与撤销

普通工作直接修改指定目录。运行中继续提要求、结束后要求调整，都沿用原 session。仅同一个 session 不并发启动两轮模型执行，多个 session 可以同时使用同一目录。

新工作不提供基于整目录快照的按 session 精确回档。需要撤销时，让模型核对当前文件与已有 Git 差异，针对性改回并保留他人修改；没有恢复依据时不承诺可找回修改前内容，不使用整目录强制 reset。

已有会话的历史和目录原地保留。后台不再提供整目录版本管理、应用或撤回命令。停止能取消当前执行和排队消息，已发生的写入仍需核对。Pi 可能将已经接收的输入留在历史中，之后继续会话时模型仍可看到它。

## 本地数据与边界

下表路径均相对于 doctor 显示的 dataDir；用户位置的 data-directory 只登记这个实际路径。

| 位置 | 内容 |
| --- | --- |
| config.json、api-key | 本机配置与可选凭据 |
| work.sqlite | 会话、运行、任务、定时安排和陪伴状态 |
| sessions/ | Pi 原始 JSONL 工作记录 |
| pi/ | Miku 的共享 Pi 配置、资源、模型与认证目录，替代其他 Pi 的 agentDir；标准 ~/.agents/skills 发现仍由 Pi 处理 |
| companion-workspace/ | 主 Agent 的独立默认工作目录；`studio/` 是她自己的时间里做的东西，`studio/log/` 是每次的小结 |
| memory/ | 她的个人记忆：`self.md` 和按月的 `journal/` |
| focus.sqlite、arcade.sqlite | 专注记录、CRT 游戏分数 |
| server.json、server.lock | 本机接口连接凭据与进程归属 |

新安装数据位于仓库外，升级保留的 .miku 仍被 Git 忽略；本机凭据、JSONL 记录、SQLite 文件、构建产物与日志也有忽略规则。仓库内临时放置的用户项目和导出记录可使用根目录的 workspaces/、transcripts/，配置示例 miku.example.json 仍纳入版本管理。自定义 MIKU_HOME 优先放在仓库外；若另选仓库内目录，应把该整个目录加入本地忽略规则，避免其他状态文件进入提交。worker 的工具仍具有当前系统用户的实际权限；本阶段的资源加载隔离不等于操作系统沙箱。允许应用使用什么目录和工具，须与实际交代的工作一致。

HTTP 仅监听 127.0.0.1，要求本机连接令牌并拒绝带 Origin 的浏览器请求。桌面页面通过 preload 请求 Electron 主进程，由主进程连接后台。

## 验证与下一步

在本机执行以下两步，验证构建、数据回归和桌面委托。

1. 安装锁定依赖、编译应用并运行 `npm test`。默认测试保护个人数据位置、工作目录、任务和消息，覆盖停止、持久化、重启和重复执行。
2. Windows 上运行 `npm run desktop:check`。真实桌面接入本地模拟模型，发送写文件请求，再引用同一任务修改文件。检查模型实际收到的请求、worker、目录和磁盘内容。

改动具体功能时按[实施指南的模块表](docs/开发实施指南.md#2-模块与数据归属)运行对应测试。例如日记运行 `npm run desktop:check -- --diary`，改番茄钟可运行 `node --import tsx --test tests/pomodoro.test.ts` 和 `npm run desktop:check -- --pomodoro`；改「工具与扩展」页运行 `npm run desktop:check -- --resources`（添加、开关、详情、移除和 MCP 检查）；改陪伴体验（在场、主动开口、她自己的时间、CRT 游戏）运行 `npm run desktop:check -- --companion`，它在真实窗口里走一遍并把截图存到 `MIKU_CHECK_SHOTS` 指定的文件夹（未指定时为系统临时目录下的 `miku-check-shots`）；桌面检查通过后删除自己的临时数据目录，失败时保留并打印位置。`npm run test:all` 已包含模拟整天，想单独看整天时间线时再跑 `npm run sim:day`；改场景运行 `npm run scene:check`。桌面命令需要先构建。类型和模块边界用 `npm run check`，全量模块回归用 `npm run test:all`。涉及布局、缩放或剪贴板时在真实桌面核对改动。模型任务质量另行实测。[验收记录](docs/开发与验收记录.md)

主 Agent 使用本地 Markdown 个人记忆。`memory/about-you.md` 只留对以后的交流有用的长期信息和用户明确要求记住的事。设置里的「我」可以直接编辑或删除已有记录。用户数据目录的 `memory/self.md` 写她对自己的认识和眼下的兴趣，`memory/journal/YYYY-MM.md` 按月保存她的日记，按日期分段。你的日记保存在 `memory/diary/YYYY-MM/DD.md`，同目录 `DD.user.jsonl` 和 `DD.miku.jsonl` 分别存放双方在你的日记和她的日记下的留言。Miku 的自述和关于你的手记各限 1,500 字。主聊天和回顾默认带上最近一个月文件中最多 4,000 个字符的日记，优先保留整天，仍能按需翻阅原文。回顾只把你新写或修改的正文和你的新留言当作日记里的新材料。原文和先前的来往会按需补齐，Miku 自己的留言只作为前情。文件保存后立即更新，主聊天在压缩、重新打开会话或显式重载时更新手记快照。旧版本的 `memory/我.md` 和 `memory/笔记/` 在后台启动时原地改名为新名字，内容不动；新旧名字同时存在时不合并，使用新的，并在主对话里提示一次。她自己的时间的小结也会进入回顾，读到的和亲身做过的分开写。日常直接和她交流即可，也可以请她翻笔记、改正理解、忘掉某件事或查主对话原话。累计 10 个成功完成的用户回合或 3 次她自己的时间后，后台在下一次定期检查时回顾，可以不改任何手记。记住、更正或忘记的要求从当下对话开始遵循，文件由下一次回顾整理，不会提前触发回顾或改写聊天历史。主对话安静一小时且窗口用量达到 70% 时，可以提前整理旧上下文。worker 和普通 session 继续使用原生 Pi。参见 [长期记忆与工作区上下文设计](docs/Miku%20长期记忆与工作区上下文设计.md) 和 [开发与验收记录](docs/开发与验收记录.md)。

每天早上 5 点起算，首次回来或离开满 3 小时再回来时，Miku 可以跟你打招呼。你先发消息就直接聊。回来问候、专注开始、第一次休息和结束只在当时的一分钟内说，离开或当时没配置模型就跳过。第一次见面的本地消息照常显示。

每次回来，普通分享和闲聊先留出 5～10 分钟，也要等双方安静满 3 分钟、番茄钟结束、工作和她自己的活动结束。她有自己的事想分享时，通常距上次普通搭话 25～35 分钟再说，随意闲聊间隔为 45～90 分钟。你没回复时，间隔翻倍，最长 4 小时。连续两次没回就暂停随意闲聊。你发消息、离开满 3 小时再回来或新一天首次回来后恢复。问候、专注、小游戏和任务汇报都不计入未回复次数。

你在写消息或操作表情时，尚未开始的主动搭话会让路。任务汇报照常进行。同一轮主动搭话即使分成多个气泡也只提示一次。
