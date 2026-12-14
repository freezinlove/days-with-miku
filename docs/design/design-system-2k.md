# Days with Miku 设计规范与 Token 库方案

**Windows 桌面版 · 2560 × 1440 · 2026-12-15**

这是待实施的设计方案。适用于[产品设计第 11 节](<../Days with Miku 产品设计文档.md>)中的桌面界面。当前实现和模块归属见[开发实施指南](../开发实施指南.md)。

> **温柔、干净、可爱、圆润，同时有一定的精致感。**
>
> 先看到 Miku 和房间，再看到周围的控件。用柔和的轮廓、舒适的留白和清楚的文字，让界面安静地待在画面边缘。
>
> 可爱感来自 Miku 的性格、动作、表情、手绘细节和有弹性的交互。功能越复杂，画面越要简洁。每个新增元素都应有明确用途。

三类界面共用一套基础变量，通过留白、排版和反馈力度区分用途。

| 区域 | 包含 | 设计重点 |
| --- | --- | --- |
| 场景界面 | 音乐、倒计时、右侧入口 | 轻盈、靠边。给人物和房间留出画面，歌名和时钟直接叠在场景上 |
| 陪伴界面 | 聊天、日记、手绘引导 | 气泡柔和，书页宽松。用笔迹、颜文字和轻微回弹表现亲近感 |
| 功能界面 | 设置、连接、任务、做法、成果 | 操作清楚、对齐紧凑。单张纸面内用留白和细线分组，反馈简短 |

以 2K 内容区为基准。功能图标选定 **Hugeicons Free · Stroke Rounded**。第 3 节列出图标映射，第 6 节界定各页面的共用规则与例外，第 7 节区分实测和待验收项，第 9 节收录 66 个全局 CSS 变量。系统菜单、用户作品和场景内画面各有自己的样式边界。

## 1. 字体先定角色

| 使用位置 | Token | 首选字体 | 字重与处理 |
| --- | --- | --- | --- |
| 菜单、表单、聊天、日记读写、留言、引导说明 | `--f-ui` | Noto Sans SC | 正文 400，标题、选中项和主要动作 500 |
| 番茄钟和调节时长的数字 | `--f-clock` | Cascadia Mono | 沿用倒计时现有 500、等宽数字、字距 −0.04em |
| 代码、终端输出、需要逐列对齐的内容 | `--f-mono` | Cascadia Mono | 400，正常字距。与倒计时分别维护 |
| 初见头像提示、导览邀请、步骤标题与结束语 | `--f-hand` | 小赖字体 Regular（选定，待接入） | 400，标题轻微倾斜，颜文字单独走符号字体 |

### 倒计时的样子保留

在 Windows 隔离窗口中检查了 [番茄钟](../../web/ui/pomodoro.js) 的实际字形。倒计时的 5 个字符均由 Cascadia Mono 绘制，字体文件报告的字面为 CascadiaMonoRoman-SemiBold。现有 CSS 请求的是 500。建议保持这个请求值和字距，单独给它一个字体变量，避免以后修改代码字体时连带改变它。当前 [样式表](../../web/style.css) 把倒计时和代码都指向 `--f-mono`，没有加载工程中的 Nunito 作为倒计时字体。

按 2560 × 1440 试套，数字字号为 59.39px。25:00、11:11、08:08、09:59、00:00 的显示宽度均为 162.125px。普通时间戳仍用黑体，数值需要对齐时只打开 `tabular-nums`。

正文使用项目已有的本地 Noto Sans SC 400 和 500，中文、英文和普通数字共用。当前 `--f-her` 已经指向 `--f-ui`，迁移完 `.say` 和 `.note-her` 后可去掉这个别名。双方聊天用同一阅读字号，以气泡颜色、位置区分说话人。常规标题用 500，避免浏览器合成更粗的字重。普通正文保留默认字距，长文的段距相对正文用 `em`。

### 日记保留书页感

两位作者的日记正文、编辑区、导航和留言都用 `--f-ui`。用宽松的行距、段距和纸面留白保留书页感。阅读态按相同的空行规则生成段落，段内保留单换行。当前 [diary.js](../../web/ui/diary.js) 只对用户正文分段，迁移时把该显示规则共用于 Miku 的正文，保留原文和编辑区换行，避免空行与段距叠加。

| 位置 | 字号变量 | 2K 字号与字重 | 排版 |
| --- | --- | --- | --- |
| 日记标题 | `--text-title` | 32px / 500 | 保留标题的轻微字距 |
| 作者切换 | `--text-body` | 24px / 400，当前作者 500 | 仅在当前作者下方画细线 |
| 日期与星期 | `--text-label` | 22px / 400 | 数字等宽，翻页时位置稳定 |
| 正文与正文编辑区 | `--text-chat` | 28px / 400 | 行高 2，字距 0.025em，阅读态段距 1em，编辑态保留原始换行 |

### 手写只留给 Miku 的短句

导览标题选用 [小赖字体 Regular 3.126](https://github.com/lxgw/kose-font/releases/tag/v3.126)。同样的「猜猜小电视里藏了什么？」用三款字体试排后，小赖的圆头笔画粗细均匀，缩小后「藏」「视」仍容易辨认。[悠哉 Medium](https://github.com/lxgw/yozai-font/releases/tag/v0.868) 更随性，[霞鹜文楷 Regular](https://github.com/lxgw/LxgwWenKai/releases/tag/v1.530) 更接近传统书写。只采用小赖这一款手写体。

- 标题用奶黄色，保留轻微倾斜。说明文字和操作用正排黑体。保留手绘箭头、圈线、薄荷绿星点和颜文字。头像提示中的颜文字与导览标题旁的颜文字一样单独排版，避免缺字。
- [导览文案](../../web/ui/tour.js) 中的 9 个步骤标题、邀请两行、结束语和头像提示共 13 段，去除颜文字后含 74 个不同字符，三款字体均覆盖。文案修改时复核新增字。
- 小赖的完整 TTF 约 22.2 MB。接入时优先随应用提供仅含固定标题的本地字形子集，保留[版权声明和 OFL 1.1 许可全文](https://raw.githubusercontent.com/lxgw/kose-font/v3.126/OFL.txt)，遵循[字体修改与命名条件](https://openfontlicense.org/open-font-license-official-text/)。不要让启动等待字体下载。标题测量前确认字体可用，加载失败时本轮用界面黑体，避免箭头定位后文字跳动。

## 2. 2K 是设计基准，缩放看内容区

基准指应用内容区 2560 × 1440 CSS px，按 100% 缩放校准。系统缩放、标题栏和任务栏都会改变可用尺寸。2K 屏幕在 200% 缩放下，整屏逻辑空间约为 1280 × 720，窗口内容区还可能更小。只用实际内容区计算一次，避免重复乘设备像素比。

现有根字号跟随可容纳的 16∶9 画幅，基准下 1rem 为 25.6px。保留这条规则和房间布局。用 `--ui-unit: calc(1rem / 25.6)` 表示一个基准像素，再给文字和热区设置下限。保留原有 `rem` 的布局含义，避免聊天宽度、纸面定位和场景投影一起偏移。

| 文字角色 | 下限 | **2K 基准** | 上限 | 使用场景 |
| --- | ---: | ---: | ---: | --- |
| `--text-meta` | 12 | **20** | 22 | 辅助说明、时间、未读数 |
| `--text-label` | 13 | **22** | 24 | 表单标签、歌手、次级信息 |
| `--text-body` | 14 | **24** | 26 | 按钮、输入框、菜单、列表、消息预览 |
| `--text-chat` | 16 | **28** | 30 | 聊天气泡、日记正文、需要连续阅读的主要文字 |
| `--text-title` | 18 | **32** | 36 | 右侧面板标题、居中弹窗标题 |

通用行高按用途选三档。控件和短标题 1.35，普通界面 1.55，聊天和文档 1.75。倒计时保持 1.4，日记正文保持 2。导览手写标题沿用 `max(22px,2.1rem)`，黑体说明沿用 `max(17px,1.48rem)`、行高 1.65。

### 空间不足时保留什么

- 桌面按内容区排布。延续 16∶9 画幅的房间锚点和人物留白。聊天从左下展开，现有宽度为 34rem，打开右侧纸面时收至 28rem。头像、音乐、时钟、右侧按钮不能互相覆盖。聊天展开时收起紧凑时钟。超宽屏保持阅读列宽，避免消息和文档横跨屏幕。
- 右侧纸面、居中连接弹窗各自限制可用高度。保留标题、返回和关闭入口，让内容区滚动。服务商列表按**容器**宽度排版，沿用小于 360 CSS px 时转单列的规则。长名称可折行。短窗口优先缩减留白，保留字号和点击区下限。
- 歌名、单行消息预览、列表摘要可省略，完整内容应能从详情或可访问名称取得。正文、错误、表单说明和长链接允许换行。文件路径优先显示文件名。代码、差异、宽表格在各自区域横向滚动，不能撑宽整个面板。

## 3. 间距与控件

### 间距

以 4px 为 2K 下的一个间距单位。基础单位随画幅变化，约束在 2.5～4.5 CSS px。数字表示单位倍数。按用途选择，优先使用父容器的 gap。

| Token | 2K | 典型位置 |
| --- | ---: | --- |
| `--space-1` | 4 | 图标微调、相邻行的轻微间隔 |
| `--space-2` | 8 | 标签到输入框、图标与短文字 |
| `--space-3` | 12 | 按钮内部、紧凑操作组 |
| `--space-4` | 16 | 同组控件、服务商网格 |
| `--space-6` | 24 | 两个完整字段、列表主区内边距 |
| `--space-8` | 32 | 标题栏与内容、段落分组 |
| `--space-10` | 40 | 大纸面留白 |

### 尺寸与形状

| 对象 | 下限 | **2K 基准** | 上限 | 用法 |
| --- | ---: | ---: | ---: | --- |
| 常规按钮与表单框 | 36 | **64** | 72 | 最小高度，允许内容撑开 |
| 服务商选项 | 44 | **88** | 96 | 允许名称换行，按容器宽度切换列数 |
| 常用图标点击区 | 32 | **52** | 56 | 图标居中，悬停只动图形 |
| 小、中、大图标 | 14 / 18 / 20 | **24 / 32 / 40** | 28 / 36 / 44 | 列表、常用操作、房间入口 |
| 小圆角、控件、服务商选项 | 5 / 8 / 10 | **8 / 16 / 18** | 10 / 18 / 20 | 高度 88px 的服务商选项比常规表单更圆，两处入口一致 |
| 浮层、面板 | 12 / 14 | **20 / 28** | 24 / 32 | 菜单用浮层圆角，右侧纸面和居中连接弹窗用面板圆角 |

导览进度点保留小圆点和星标，点击区宽度至少 24px。细分隔线保持 1 CSS px，焦点线保持 2 CSS px。

**聊天单独处理圆角。** 正文气泡的主圆角约 30px，靠说话人一侧的下角约 9px。相邻消息保留紧凑间距，头像仍在同组末条旁。聊天输入框单行呈胶囊形，多行或附带引用时保持端部弧度，随内容增高。日记留言保留浅纸底。

### 控件成组缩放

右侧五个入口以 `--icon-lg` 为基准，外径按图标尺寸除以 0.46 计算，包含描边。2K 下为 40px / 约 87px。角标与进度环跟随外圈。头像与未读角标、发送按钮与箭头也各自按外形定比例，未读数多位时仅向横向扩展。番茄钟的数字和操作图标按同一行中线对齐。小窗口先扩大透明点击区，避免放大图形或让热区相互覆盖。

音乐保留一行和细进度线。右侧纸面与上方入口从进度线下方开始。悬停提示从圆钮左边缘向外留 `--space-4`，通过按钮自身宽度定位，取代固定的 `right: 4.2rem`。第 6 节给出局部示例。

### 功能图标统一用 Hugeicons Free · Stroke Rounded

选用 [Hugeicons 免费圆角描边系列](https://github.com/hugeicons/hugeicons#license)，核对版本为 `@hugeicons/core-free-icons@4.5.0`。书页、文件夹、播放键本身都有柔和的转角，整套覆盖当前 40 个 SVG 标识。按需取用免费包中的图形，随分发保留该版本的版权声明与 MIT 许可全文。无需引入 Pro、整套字体、在线请求或运行时图标依赖。

| 场景 | 图形 | 交互 |
| --- | --- | --- |
| 行内、任务步骤、文件标签 | `--icon-sm` | 行内装饰随文字对齐。可点的关闭、翻页和工具按钮另给点击区 |
| 面板工具、聊天、音乐、番茄钟 | `--icon-md` | 常规按钮至少 `--hit-min`，颜色随控件，悬停和按压不挪动热区 |
| 房间右侧的五个入口 | `--icon-lg` | 外圈、进度环、角标各自独立，选中保留浅纸底深色图形 |

14px 小档留给有文字辅助的行内图形。日记、文件改动等细节较多的独立按钮至少用中号，避免缩小后笔画挤在一起。

保留 [web/index.html](../../web/index.html) 的 symbol 标识。迁移时将图形和 `viewBox="0 0 24 24"` 一起替换，移除子路径上写死的 `stroke`、`stroke-width` 和 `fill`，让外层 SVG 控制描边与填充。只对完成迁移的 24 单位图形启用无单位线宽 `--icon-stroke: 1.8`。

普通入口、上一首、下一首、调节按钮保持描边。音乐的播放和暂停、番茄钟的播放、暂停和结束可用同一图形的闭合轮廓作实心填充，让主要操作更醒目。实心样式限定在媒体控件内，任务状态和工具栏仍用描边。

~~~css
svg.i {
  inline-size: var(--icon-md);
  block-size: var(--icon-md);
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: var(--icon-stroke);
  stroke-linecap: round;
  stroke-linejoin: round;
}
.rb svg.i { inline-size: var(--icon-lg); block-size: var(--icon-lg); }
.st .k svg.i { inline-size: var(--icon-sm); block-size: var(--icon-sm); }
.music .ctl svg.i, .focus-strip svg.i, .send svg.i {
  inline-size: var(--icon-md);
  block-size: var(--icon-md);
}
.music .pp .i,
.focus-strip :is(.focus-start, [data-focus="pause"], [data-focus="end"]) .i {
  fill: currentColor;
  stroke: none;
}
~~~

脚本共用 [panel.js](../../web/ui/panel.js) 的 `icon()`，收拢聊天和音乐中的重复拼接。静态 HTML 继续用同一组 `<use>`。纯图标按钮由按钮提供可访问名称，内部装饰 SVG 隐藏于辅助技术。添加、移除、返回和翻页等功能性文字符号也改用同一套图标，前进可镜像返回。原生展开标记、正文标点、导览手绘线条和颜文字、头像、贴纸、应用图标保持各自用途。

**现有标识与免费包导出名**。表中包括预留图形，按实际调用迁移，不据此增加入口。编辑用铅笔，画笔用笔刷，引用步骤与引用文件分别用引号和回转箭头。

| 标识 | Hugeicons | 标识 | Hugeicons |
| --- | --- | --- | --- |
| `list` | `CheckListIcon` | `refresh` | `ReloadIcon` |
| `book` | `BookOpen01Icon` | `reply` | `ReplyIcon` |
| `diary` | `NotebookPenIcon` | `trash` | `Delete02Icon` |
| `sliders` | `PreferenceHorizontalIcon` | `dots` | `MoreHorizontalIcon` |
| `eye` | `ViewIcon` | `changes` | `FileDiffIcon` |
| `gear` | `Settings01Icon` | `ext` | `ExternalLinkIcon` |
| `prev` | `PreviousIcon` | `copy` | `Copy01Icon` |
| `next` | `NextIcon` | `file` | `File02Icon` |
| `pause` | `PauseIcon` | `term` | `TerminalIcon` |
| `play` | `PlayIcon` | `edit` | `Edit03Icon` |
| `smile` | `HappyIcon` | `search` | `Search01Icon` |
| `plus` | `Add01Icon` | `globe` | `Globe02Icon` |
| `mic` | `Mic01Icon` | `cursor` | `MousePointerIcon` |
| `send` | `ArrowUp02Icon` | `pen` | `BrushIcon` |
| `back` | `ArrowLeft01Icon` | `type` | `TypeIcon` |
| `x` | `Cancel01Icon` | `undo` | `Undo03Icon` |
| `box` | `PackageIcon` | `quote` | `QuoteIcon` |
| `plug` | `PlugIcon` | `check` | `Tick02Icon` |
| `folder` | `Folder01Icon` | `stop` | `StopIcon` |
| `code` | `CodeSimpleIcon` | `image` | `Image01Icon` |

## 4. 颜色、材质与状态

房间里最醒目的青绿色留给 Miku。面板延续暖米色纸面、深褐色文字和细内描边。用户气泡与聊天输入框沿用深夜蓝，不加外描边。界面表面保持平色，避免额外纸纹、磨砂玻璃、装饰渐变和发光。场景暗角和聊天顶部淡出仍服务于可读性。

| 用途 | 建议值 | 边界 |
| --- | --- | --- |
| 纸面、浅纸面 | #ECE2CC、#F1E8D6 | 工作面板、Miku 的消息、日记与留言。服务商选项用浅纸面，在暖米色底上轻微提亮 |
| 纸面主按钮 | #514737、#F1E8D6 | 暖褐底、奶白字，悬停时才加深至正文褐色。文字对比度约 7.48∶1 |
| 纸面正文、次级文字 | #3B3327、#5D5444 | 标签、解释和一般说明优先用这两种 |
| 弱提示与装饰 | #6F6450、#8A7B62 | 前者只在原色纸面和浅纸面上承载小字，后者限装饰 |
| 夜色底、亮文字、次级文字 | #0D1220、#ECE5D6、#A3A9BF | 深色输入区和深色悬浮层。检查不同场景的实际可读性 |
| 青绿强调、纸面链接、深底焦点 | #3AA597、#21685E、#A8EAE4 | 青绿只作小面积点缀，如进度、当前作者下划线、链接与键盘焦点。常驻入口、主按钮和整行选中底保持中性色 |
| 聊天未读 | #BF4654、#FFFFFF | 玫瑰红底配白字。文字对比度约 4.98∶1，原 #E5484D 配白字约 3.91∶1 |
| 成功、纸面错误、深底错误 | #276943、#A33F42、#F0A2A3 | 仅在对应状态出现，另配文字或图形 |
| 批注与待处理 | #E0A14A | 琥珀色搭配深字、编号或轮廓，和聊天未读区分 |
| 导览与启动 | 奶黄色、薄荷绿和 #0D172B | 薄荷绿留给手绘聚光和特殊提示，彩带保留专用配色 |

### 控件与反馈

| 对象 | 共用规则 |
| --- | --- |
| 纸面、浮层 | 面板保留细双线和 `--shadow-panel`。内部优先靠留白、浅色差分组。标题栏和长列表按需用细线，避免边框、行线和容器线重复。菜单和短浮层用 `--shadow-popover` |
| 主次操作 | 纸面主操作暖褐底浅字，次操作文字或轻描边。服务商选项默认弱描边，悬停时边缘加深。危险操作用明确动词和错误色。键盘焦点独立保留 |
| 列表、标签、选项 | 纸面悬停用 `--paper-hover`。选中优先用勾、侧线或字重，需要底色时再用暖褐浅底 `--paper-selected`。已引用、已展开、当前项与普通悬停可区分 |
| 表单与开关 | 标签常驻，示例和占位字仅辅助。文本框、下拉、多行输入共用字级和边界，单选、复选、开关、滑杆保留原生键盘操作和可辨位置。纸面原生控件用浅色方案，深底用深色方案 |
| 焦点、禁用、忙碌 | `:focus-visible` 用 `--focus-ring`，深底将轮廓色换成 `--teal-light`，外偏移 2px。强制色模式保留系统焦点。禁用仍可读且无按压反馈。忙碌保留原位置，说明正在进行的操作 |
| 空白、失败、离线 | 空列表说明下一步。字段错误靠近字段，提交状态靠近按钮。系统故障用系统文字说明影响和可执行的下一步，保留草稿与重试入口，不伪装成聊天气泡 |
| 滚动与遮挡 | 透明轨道、暖灰圆角滑块、悬停加深、无上下箭头。长列表预留稳定槽位，聊天流可隐去滑块。普通层次依次为场景、暗角、控件、提示。模态弹窗与弹出菜单用原生 dialog 和 popover，支持键盘进入与退出，关闭后焦点回到触发处。数据刷新不抢焦点 |

### 读得清的边界

按 [W3C 文字对比度](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)和[非文字对比度](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)校验。普通小字按至少 4.5∶1，表达功能所需的图标、控件边界和状态标记按至少 3∶1。下表是草案中不透明底色的计算值，展示保留两位小数，判断用原值。

| 背景 | 应避免的组合 | 建议 |
| --- | --- | --- |
| 纸面 `--paper` | `--paper-soft` 小字 3.21∶1，`--teal` 文字 2.33∶1 | 下拉分组和模型说明用 `--paper-mid` 5.79∶1，链接用 `--teal-ink` 5.09∶1 |
| 夜色 `--night` | `--faint` 占位字 4.39∶1，`--teal-ink` 焦点 2.85∶1 | 占位和辅助文字用 `--muted` 7.99∶1，焦点用 `--teal-light` 13.83∶1 |

浅分隔线、低透明度填色和 `--faint` 仅作装饰。输入边框若是唯一辨识线索，需要加深到可辨。悬停或选中底色上的小字优先用正文色。深色聊天输入框、系统提示、状态环和场景悬浮文字须在明暗场景上检查最终合成色。需要时提高底色不透明度或加局部衬底。

## 5. 动效

| 变量 | 时长 | 用途 |
| --- | ---: | --- |
| `--duration-quick` | 120ms | 颜色、悬停、轻反馈 |
| `--duration-normal` | 180ms | 菜单、翻页、常规显隐 |
| `--duration-reveal` | 300ms | 大面积淡入、引导聚光移动 |

普通过渡沿用 `--ease-out`。有弹性的控件沿用现有释放曲线 `cubic-bezier(.2, 1.4, .4, 1)`，轻轻越过目标一次就停。脚本需要同一时间或曲线时，在 [motion.js](../../web/ui/motion.js) 入口读取计算值，避免每帧读取或在 JS 中再维护一张表。

### 让回弹跟上 Switch 音效

保留按下有弹性、松手有回应的手感。按下立即压缩图形，确认操作时同步起音并开始回弹。长按保持压下，拖出取消就安静复位。键盘激活也只确认一次。焦点环、外圈、点击区和邻近文字保持稳定。下面的数值是试调起点，缩放相对静止尺寸，释放后回到当前悬停或静止状态。

| 场景 | 反馈 |
| --- | --- |
| Miku 头像、贴纸 | 弹性最明显。悬停 1.05～1.075 倍，约 45ms 压至 0.88 倍，释放约 180ms 弹回。头像只动图像，未读角标不跳 |
| 右侧入口、聊天图标 | 悬停约 1.05 倍，约 45ms 压至 0.92 倍，释放约 150ms 弹回。进度环和提示框保持稳定 |
| 音乐、番茄钟 | 图形轻压至 0.96 倍，约 120ms 回位。数字和进度线不缩放 |
| 设置、列表、输入框 | 文字、底色和边界约 120ms 平滑过渡。开关滑块随切换声短促滑到位，可轻弹一次。输入时保持光标与文字稳定 |
| 纸面开合 | 小幅水平位移配合淡入淡出。沿用面板与镜头的衔接，快速返回时从当前位置接续 |
| 聊天 | 新气泡轻微上浮并淡入。保留原有逐条显示节奏，流式续写和滚动回看时不重复播放 |
| 日记 | 前后翻页按方向轻移，保留阅读位置。输入、保存和数据刷新不触发翻页动效 |
| 手绘导览 | 聚光移动到目标，箭头按原笔迹绘制，保留手绘节奏 |

沿用项目已有的 [Nintendo Switch 界面音效](../../web/media/audio.md)、[事件入口](../../web/app/main.js)和[播放逻辑](../../web/ui/sound.js)。实测 WAV 长度取整如下，声音和画面以确认时刻对齐，动画可以自然收尾。

| 触发时机 | 音效与时长 | 配合方式 |
| --- | --- | --- |
| 普通点击确认 | click 55ms | 起音与释放反馈一起开始。悬停和按下不另响 |
| 面板或 CRT 开合 | open 100ms、close 95ms | 显隐切换时起音，跟随面板或镜头动作，同一操作避免叠加普通点击声 |
| 开关状态改变 | on 109ms、off 55ms | 滑块起步时起音，保持同一视觉节奏 |
| 发送确认、收到新消息 | send 148ms、receive 111ms | 跟随实际发出和消息首次显示。保留拿手机的原有节奏，发送按钮与贴纸不叠加点击声 |

连续点按从当前姿态接续，避免排队补弹。沿用同类控制音 40ms 防重，发送和接收分别计时。声音未就绪时反馈照常发生，之后不补播。验收时重点感受短点、长按取消、连续切换和收发消息紧邻的情况。

启用减少动态效果时，CSS 和脚本都跳过装饰性位移、缩放和循环，直接呈现最终可用状态。忙碌和进度仍有静态提示。开场睁眼、彩带、人物动作、镜头和后台一分钟边界继续遵循[启动与恢复方案](desktop-startup-and-resume.md)。控件音效沿用现有音量设置，静音时也应能判断结果。

## 6. 库怎么放

~~~text
web/
  design/
    tokens.css       单一变量来源，含字体、颜色、尺寸与动效
    controls.css     基础样式、图标、按钮、表单、标题栏、列表、焦点、滚动条
  index.html         本地 SVG symbol，沿用原标识
  style.css          场景定位、聊天、日记、导览等专属样式与局部尺寸
  ui/
    panel.js         继续提供 header() 和 icon()
    motion.js        继续处理脚本动画与减少动态效果
    connections.js   继续共用模型连接逻辑和表单结构
~~~

在 [web/index.html](../../web/index.html) 按 tokens、controls、页面样式的顺序加载。保留现有根字号和根级 `color-scheme: dark`。原样式表的 24 个根变量中，23 个名称沿用，`--f-her` 的两个调用点迁完后合入 `--f-ui`。全局变量只在 tokens.css 定义一次。移除重复的局部覆盖，特别是 ID 选择器、`font` 简写、固定图标宽高和脚本内联样式。音乐播放图标也要带上 `.i` 类。

现有 `.b1`、`.b2`、`.ib`、`.fld`、`.wh`、`.li` 可以原地复用。脚本保留实际测量、坐标和状态，颜色与外观交给 CSS。例如 [批注](../../web/ui/annotate.js) 随手画和重新显示的笔迹都从同一条样式取 `--amber`，避免两处写死色值。头像 URL、预览高度、成果剩余空间属于运行时或局部布局变量，留在原位。

~~~css
/* 公共控件的用法示意。原页面的同类覆盖需要一起清理。 */
.b1, .fld input, .fld select {
  box-sizing: border-box;
  min-height: var(--control-min);
  padding: var(--space-3) var(--space-4);
  font: var(--weight-regular) var(--text-body) / var(--leading-tight) var(--f-ui);
  border-radius: var(--radius-control);
}
.b1 {
  padding-inline: var(--space-6);
  font-weight: var(--weight-medium);
  background: #514737;
  color: var(--paper-2);
}
.b1:enabled:hover { background: var(--paper-ink); }
.provider-choices button {
  min-height: var(--choice-min);
  border-radius: clamp(10px, 18 * var(--ui-unit), 20px);
  background: var(--paper-2);
  border: 1px solid var(--paper-line);
}
.provider-choices button:enabled:hover { border-color: var(--paper-mid); }
.ws, #connection { border-radius: var(--radius-panel); }
.focus-strip .focus-dial {
  font: var(--weight-medium) var(--text-clock) / 1.4 var(--f-clock);
  letter-spacing: -.04em;
  font-variant-numeric: tabular-nums;
}
~~~

### 页面局部样式示例

以下示例放在页面样式中。音乐顶部、按钮高度和进度线下沿共同决定纸面起点。上方入口再向下留 0.6rem，右下入口维持底部定位。成果面板也要从同一个起点计算剩余高度。发送箭头约占圆钮直径的 54%，输入框半径按单行高度确定。

~~~css
#ui {
  --rail-size: max(var(--hit-min), var(--icon-lg) / .46);
  --music-top: 1.9rem;
  --bar-offset: .75rem;
  --panel-top: max(5rem, var(--music-top) + var(--hit-min) + var(--bar-offset) + var(--space-2));
}
.music { top: var(--music-top); max-inline-size: 54vw; }
.music .tt { min-inline-size: 0; font-size: var(--text-body); }
.music .tt > * { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.music .tt span { font-size: var(--text-label); }
.music .ctl { flex: none; }
.music .ctl button {
  inline-size: var(--hit-min);
  block-size: var(--hit-min);
  display: grid;
  place-items: center;
}
.music .bar { bottom: calc(-1 * var(--bar-offset)); }
#rail-top { top: calc(var(--panel-top) + .6rem); }
.rb { inline-size: var(--rail-size); block-size: var(--rail-size); }
/* 100% follows the button padding box. Include the 1px outer edge. */
.rb .tip { right: calc(100% + var(--space-4) + 1px); }
.ws {
  top: var(--panel-top);
  right: max(7.2rem, 2.2rem + var(--rail-size) + var(--space-2));
}
.ws:has(.result-bar) {
  max-height: calc(100dvh - var(--panel-top) - 2.2rem);
  --result-space: calc(100dvh - var(--panel-top) - 8.8rem);
}

.m .bub {
  font: var(--weight-regular) var(--text-chat) / var(--leading-reading) var(--f-ui);
  border-radius: 1.07em;
}
.m.her .bub, .m.her:not(.tail) .bub { border-bottom-left-radius: .32em; }
.m.me .bub { border-bottom-right-radius: .32em; }
.peek .bub { font: var(--weight-regular) var(--text-body) / var(--leading-ui) var(--f-ui); }
.chat-open .badge { background: #bf4654; color: #fff; }
.comp {
  --send-size: max(var(--hit-min), var(--icon-md) / .54);
  border-radius: max(1.8rem, var(--send-size) / 2 + .65rem);
}
.send { inline-size: var(--send-size); block-size: var(--send-size); }

.diary .wh b { font-size: var(--text-title); font-weight: var(--weight-medium); }
.diary-nav [data-author] { font-size: var(--text-body); }
.diary-nav [aria-pressed="true"] { font-weight: var(--weight-medium); }
.diary-nav label { font-size: var(--text-label); font-variant-numeric: tabular-nums; }
.diary-prose, .diary-page > textarea {
  font: var(--weight-regular) var(--text-chat) / 2 var(--f-ui);
  letter-spacing: .025em;
  white-space: pre-wrap;
}
.diary-prose p + p { margin-top: 1em; }

#tour-hint, #tour strong {
  font: var(--weight-regular) max(22px, 2.1rem) / 1.35 var(--f-hand);
}
#tour .tour-line p {
  font: var(--weight-regular) max(17px, 1.48rem) / 1.65 var(--f-ui);
}
~~~

重复出现且承担同一用途的值进入 tokens，重复的控件行为进入现有组件，单处造型留在所属样式。三类界面共用同一套基础变量。第一版无需主题系统、独立 npm 包、JSON 转换、CSS 预处理器或组件展示站。

### 页面覆盖与例外

按 [桌面入口](../../web/app/main.js)、[界面模块](../../web/ui/) 和样式表核对。下表是迁移与验收边界，列出的专属造型保留在对应模块。

| 区域 | 共用的设计规则 | 单独保留或重点检查 |
| --- | --- | --- |
| 加载、初见、连接、导览 | 重试文字、关闭与返回、服务商选择和表单 | 首次先出现头像和预览。连接弹窗居中，复用设置里的表单。导览暗幕、手绘聚光、星点和颜文字保持原风格，缩窗后重新对齐 |
| 房间、音乐、番茄钟 | 图标、热区、文字、数值对齐、提示和进度 | 保留场景锚点与暗角。右侧入口、头像、角标、任务环、歌名与时钟互不遮挡。长歌名优先截断，保留播放操作 |
| 聊天与输入 | 预览用常规字，气泡用阅读字，系统提示和引用用辅助字。附件、贴纸菜单、扩展询问共用控件反馈 | 浅色与深色气泡尾角、连续消息间距、头像与贴纸比例保持。拖入文件、输入多行、待发送、离线或失败时主要操作可达 |
| 任务、做法、工具与扩展 | 列表标题、单行摘要、状态、折叠、批量选项、确认与危险操作 | 排队、运行、完成、停止和失败均可区分。任务详情的引用与停止仍可发现。结果或说明用单一表面呈现 |
| 设置、模型、记忆、头像 | 标题、侧栏、文本框、长文编辑、下拉、开关、滑杆和反馈 | 服务商列表、密钥、连接测试、模型限制、资源选择和错误文案在短窗口可滚动到末尾。头像裁切和用户图片独立 |
| 日记与留言 | 两位作者共用阅读字号、翻页、日期、输入和发送控件 | 正文读写、导航和留言统一用黑体。用相同的多段文本对照两位作者，检查段距、换行、空白日和键盘焦点 |
| 成果、文件改动与批注 | 标签、路径、文件菜单、工具栏、选区、加载与失败。Markdown 用阅读字，源码和差异用等宽字体与对齐行号 | 语法色局限在代码区，增删保留加减标记。表格、PDF、图片缩放与音视频保留内容比例。笔迹、编号、评论框随缩放对齐，不改变作品本身 |

桌面只统一应用绘制的控件与预览外框。[独立预览](../../desktop/preview-annotation.js) 的滚动条可保留现有后备样式，用户网页样式优先。系统标题栏、原生菜单和文件选择器、终端界面、Three.js 房间、CRT 与小游戏不载入桌面 Token。

## 7. 隔离窗口试套

下表来自最初 61 个变量的试套，未包含本次图标和状态色补充。本机用现有桌面版，在测试进程里按 1 倍设备比例指定内容区，采样 7 个界面状态、6 个尺寸。每种尺寸读取 30 个元素的计算样式与布局矩形。下表只列核心读数。试套保留原应用的交互和房间布局。

| 内容区 | 说明 | 标签 | 常规文字 | 聊天正文 | 标题 | 时钟 | 两处输入框高度 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **2560 × 1440** | **20** | **22** | **24** | **28** | **32** | **59.39** | **64** |
| 2048 × 1152 | 16 | 17.6 | 19.2 | 22.4 | 25.6 | 47.51 | 51.19 |
| 1920 × 1080 | 15 | 16.5 | 18 | 21 | 24 | 44.54 | 48 |
| 1600 × 900 | 12.5 | 13.75 | 15 | 17.5 | 20 | 37.12 | 40 |
| 1280 × 720 | 12 | 13 | 14 | 16 | 18 | 29.70 | 36 |
| 960 × 540 | 12 | 13 | 14 | 16 | 18 | 22.27 | 36 |

两处 API Key 输入框和对应主按钮在六个尺寸的实际高度一致。试套也修正了小窗口里主文案比说明文字小的情况。头像未读角标仍按设计伸出头像边缘。此轮未验证其他机器的字体缺失、全部系统缩放比例、长文件名、全部批注边界及所有错误状态。

**图标选型时的检查**。40 个标识均能匹配免费包导出。按上表六个尺寸、小中大三档逐个检查，共 720 个图标样本均有可见像素。最小样页的三档尺寸为 14、18、20px，2K 为 24、32、40px。

**风格修订后的检查**。提取本文 CSS 和图标映射，用独立 Electron 样页检查上述六种内容区及 960 × 500、1920 × 800、3840 × 2160。4K 使用模拟视口。长歌名和歌手保持单行，右侧圆钮内的图标占外径约 46%。下表单位为 CSS px，间距从音乐进度线下沿量到纸面上沿。

| 内容区 | 圆钮外径 | 图标 | 进度线与纸面间距 |
| --- | ---: | ---: | ---: |
| 960 × 540 | 43.47 | 20 | 5.02 |
| 1920 × 1080 | 65.20 | 30 | 6.14 |
| 2560 × 1440 | 86.95 | 40 | 8.19 |
| 3840 × 2160 | 95.64 | 44 | 34.25 |

**本轮微调复测**。同样九种内容区下，导览标题试用完整的小赖字体，说明与日记读写共用 Noto Sans SC。2K 样页的按钮、服务商选项和纸面圆角分别为 16、18、28px。右侧提示完全展开时与圆钮的间距为 10～18px，2K 为 16px。

样页检查覆盖局部布局和计算样式。音效时长来自已有 WAV 文件，实际声画同步、回弹手感、字体子集、房间背景上的可读性、键盘操作和系统缩放仍需接入后验证。

## 8. 落地顺序

1. **第一批**　建立两个 CSS 文件，统一黑体、功能图标和两处模型表单。把 SVG 画布、线宽、旧覆盖和许可一起处理。检查 14px 小图标、提示间距和固定热区。两处表单同字号、同按钮高度，长服务商名称可换行，折叠态在最小窗口可操作。
2. **第二批**　推广到聊天、任务、做法、日记、音乐和番茄钟。对照最小窗口、2K 和 4K，检查圆钮比例、进度线与面板间距、日记读写切换及多行气泡。确认倒计时换秒不抖，静音或减少动态效果仍能辨认当前状态。
3. **第三批**　接入手写标题及许可，清理成果预览、批注与脚本中的静态视觉值。验证拖拽批注、长文本、键盘焦点、减少动态效果和冷启动首次显示。检查标题字体回退、颜文字和手绘箭头定位，试听不同操作的回弹与起音。

每批按[模块表](../开发实施指南.md#2-模块与数据归属)选择相应检查。桌面检查命令为 `npm run desktop:check -- --welcome`，可按范围替换末尾参数为 `--pomodoro`、`--diary` 或 `--resources`。另在 2K、实际最小窗口、非 16∶9 内容区和 Windows 缩放下检查焦点、长文本和溢出。960 × 540 的内容区试套不能代替带标题栏的最小窗口验证。

## 9. 完整 Token 草案

计划文件为 `web/design/tokens.css`。它依赖根字号 `max(8px, min(1vw, 1.7778vh))`，只定义变量。正式接入后，具体数值由该文件维护，本文保留用途与验收基准。

~~~css
/* Days with Miku
   2560 × 1440 content viewport, CSS pixels at 100% zoom.
   Draft for web/design/tokens.css. Keep the existing root-size rule.
   Values are consumed by controls and screen styles. */
:root {
  /* One design pixel at 2560 × 1440. Layout still uses the existing rem. */
  --ui-unit: calc(1rem / 25.6);

  /* Text roles. The clock is independent of the code editor. */
  --f-ui: "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  --f-clock: "Cascadia Mono", Consolas, ui-monospace, monospace;
  --f-mono: "Cascadia Mono", Consolas, ui-monospace, "Noto Sans SC", monospace;
  --f-hand: "Xiaolai", var(--f-ui);
  --text-meta:  clamp(12px, 20 * var(--ui-unit), 22px);
  --text-label: clamp(13px, 22 * var(--ui-unit), 24px);
  --text-body:  clamp(14px, 24 * var(--ui-unit), 26px);
  --text-chat:  clamp(16px, 28 * var(--ui-unit), 30px);
  --text-title: clamp(18px, 32 * var(--ui-unit), 36px);
  --text-clock: max(20px, 2.32rem);
  --weight-regular: 400;
  --weight-medium: 500;
  --leading-tight: 1.35;
  --leading-ui: 1.55;
  --leading-reading: 1.75;

  /* A 4px step on the reference viewport, bounded independently of type. */
  --space-1:  clamp(2.5px, 4 * var(--ui-unit), 4.5px);
  --space-2:  calc(2 * var(--space-1));
  --space-3:  calc(3 * var(--space-1));
  --space-4:  calc(4 * var(--space-1));
  --space-6:  calc(6 * var(--space-1));
  --space-8:  calc(8 * var(--space-1));
  --space-10: calc(10 * var(--space-1));

  /* Sizes are minima for interactive elements, not fixed row heights. */
  --control-min: clamp(36px, 64 * var(--ui-unit), 72px);
  --choice-min:  clamp(44px, 88 * var(--ui-unit), 96px);
  --hit-min:     clamp(32px, 52 * var(--ui-unit), 56px);
  --icon-sm:     clamp(14px, 24 * var(--ui-unit), 28px);
  --icon-md:     clamp(18px, 32 * var(--ui-unit), 36px);
  --icon-lg:     clamp(20px, 40 * var(--ui-unit), 44px);
  --icon-stroke: 1.8;
  --radius-sm:      clamp(5px, 8 * var(--ui-unit), 10px);
  --radius-control: clamp(8px, 16 * var(--ui-unit), 18px);
  --radius-popover: clamp(12px, 20 * var(--ui-unit), 24px);
  --radius-panel:   clamp(14px, 28 * var(--ui-unit), 32px);

  /* Dark controls over the room. */
  --night: #0d1220;
  --ink: #ece5d6;
  --muted: #a3a9bf;
  --faint: #727a96;
  --dark: rgba(24, 29, 49, .93);
  --line: rgba(236, 229, 214, .10);
  --line-2: rgba(236, 229, 214, .18);

  /* Paper, editable surfaces and text. */
  --paper: #ece2cc;
  --paper-2: #f1e8d6;
  --paper-ink: #3b3327;
  --paper-mid: #5d5444;
  --paper-faint: #6f6450;
  --paper-soft: #8a7b62;
  --paper-line: rgba(59, 51, 39, .10);
  --paper-line-2: rgba(59, 51, 39, .16);
  --paper-hover: rgba(59, 51, 39, .06);
  --paper-selected: rgba(59, 51, 39, .10);
  --field-bg: rgba(255, 255, 255, .45);

  /* Accents and feedback. Light variants are for dark surfaces. */
  --teal: #3aa597;
  --teal-ink: #21685e;
  --teal-light: #a8eae4;
  --amber: #e0a14a;
  --rose: #a33f42;
  --rose-light: #f0a2a3;
  --green: #276943;
  --shadow-panel: 0 1.4rem 3rem -1rem rgb(0 0 0 / .40);
  --shadow-popover: 0 .35rem 1.4rem rgb(0 0 0 / .32);
  --focus-ring: 2px solid var(--teal-ink);

  /* Standard UI motion only. The scene, opening and ribbons keep their clocks. */
  --duration-quick: 120ms;
  --duration-normal: 180ms;
  --duration-reveal: 300ms;
  --ease-out: cubic-bezier(.2, .8, .25, 1);
}
~~~
