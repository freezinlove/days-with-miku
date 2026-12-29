# Days with Miku 开发指南

Days with Miku 是面向 Windows 的本地桌面应用。Miku 负责与用户交流和跟进工作，子 Agent（worker）在后台执行任务。应用使用 TypeScript、Pi SDK、Electron 和 Three.js。桌面和终端共用独立运行的本地后台。

## 从源码启动

安装 Git 和 Node.js 24 或更高版本，在仓库根目录运行以下命令。Skill 扫描与补丁还需要 Python 3.11+（Windows 用 `python`，其他平台用 `python3`）。

```powershell
npm ci
npm run desktop
```

桌面命令会先编译后台。模型连接、终端用法和数据目录见[使用手册](docs/usage.md)。只看房间可运行 `npm run scene`，无需模型或 Blender。调试时可将 `MIKU_HOME` 指向独立的绝对路径，避免写入日常使用的数据。Windows 关窗隐藏到系统托盘，任务继续。托盘「退出」会停止共用后台，有进行中或排队的任务时先询问。

## 从哪里改

先明确要改变的行为、不能破坏的边界和验收方法。下表的测试文件都在 [tests/](tests/) 下。

| 关注点 | 主要入口 | 优先验证 |
| --- | --- | --- |
| 配置、数据位置与模型 | [config.ts](src/config.ts)、[model-connections.ts](src/model-connections.ts) | `config.test.ts`、`model-connections.test.ts` |
| Pi 会话、模型请求、工具与资源 | [harness/](src/harness/) | `harness.test.ts`、`pi.test.ts`、`resources.test.ts` |
| 消息、队列、任务、定时与持久化 | [work/](src/work/) | `work.test.ts`、`notifications.test.ts`、`scheduling.test.ts` |
| 人格、委托、记忆和日记 | [companion/](src/companion/)、[人物背景](personas/miku-background.md)、[人格预设](personas/miku.md)、[work/diary.ts](src/work/diary.ts) | `memory.test.ts`、`diary.test.ts`、`companion-life.test.ts` |
| Skill 复盘与修改 | [skills/](src/skills/)、[work/skill-reviews.ts](src/work/skill-reviews.ts) | `skills.test.ts`、`skill-curator.test.ts` |
| 服务、通信与终端 | [server.ts](src/server.ts)、[client.ts](src/client.ts)、[protocol.ts](src/protocol.ts)、[terminal/](src/terminal/) | `server.test.ts`、`terminal.test.ts`、`boundaries.test.ts` |
| 桌面外壳、界面、镜头与动作 | [desktop/](desktop/)、[web/](web/)、[web/director/](web/director/)、[scene/](scene/) | `desktop-api.test.ts`、`director.test.ts`、场景和桌面检查 |

## 开发约定

- 保持一个小型应用。优先解决可复现的问题，沿用已有模块与公开接口。移除旧路径前检查调用方和持久化数据，一起更新测试与文档。
- 用户始终和 Miku 对话。任务引用、批注、原话和附件经她传给原 worker。客户端不直接创建或指挥 worker。角色与权限由会话身份和任务归属决定。
- Miku 可以讨论、写方案、快速查询和核对结果。调研、读取项目代码、修改文件和验收交给 worker。工作会话不继承她的人格与私人记忆。主对话可使用文件和命令工具，分工由提示词引导。write 和 edit 禁止修改长期手记，Shell 使用本机账户权限。主动搭话保持只读。
- 个人手记由用户和后台记忆回顾维护。日记留言不触发聊天或未读通知。Miku 自己的活动与工作任务隔离，创作文件仅写入她的 `studio/`。
- 所有工作状态通过 `src/work/index.ts` 访问。普通消息、引导和续做走统一入口，同一会话一次只执行一轮。先持久化，再通知。停止或重启后不重放任务，提交结果不明时先核对。
- worker 必须使用明确的工作目录，允许并发共享目录。保留用户和其他协作者的修改、凭据、配置与历史。不要自动复制项目、整目录回滚或擅自创建工作树。
- 仅 `src/harness/` 引用 Pi 执行包，独占每个活跃会话的 SDK 子进程。排队时不开运行时，普通轮次复用会话和连接。通过公开 SDK 扩展，保留 Pi 的执行、重试、历史和压缩机制。不要修改依赖、自动批准信任提示或擅加执行上限。仅 `src/terminal/` 使用 pi-tui。
- 终端与 Electron 主进程通过 `src/client.ts` 使用 HTTP/SSE。桌面令牌只在主进程保存，页面只访问 preload 桥。前端不读数据库。产品状态到镜头和动作的映射归 `web/director/`，`scene/` 只负责实时呈现。

## 界面与资源

优先复用 [Design Tokens](web/design/tokens.css)、[公共控件](web/design/controls.css)和[滚动条](web/design/scrollbars.css)。页面布局放在 [style.css](web/style.css)。沿用柔和圆角、清晰文字和低干扰控件，保持房间与 Miku 为视觉中心。改动后检查窄窗口、缩放与键盘焦点。

场景包由 [scene-assets.lock.json](scene-assets.lock.json) 固定。仅发布经过验证、允许公开分发的资源。新增第三方内容时保留原许可，更新[第三方使用声明](THIRD_PARTY_NOTICES.md)。

## 验证与提交

- 提交前在本机完成改动相关的测试和验收。构建、安装、升级和发布前检查也在本机执行。GitHub 用于托管、PR、依赖提醒和发行文件分发，不配置远端测试或构建工作流。
- `npm run check` 检查类型与模块边界。单项测试可用 `node --import tsx --test tests/work.test.ts`，按改动替换文件名。`npm test` 跑基础回归，`npm run test:all` 跑完整套件。升级 Pi 时重点核对 `parity.test.ts`。
- `npm run scene:check` 校验运行资源和动作衔接。桌面验证先执行 `npm run build`，再运行 `npm run desktop:check`。可按需追加 `-- --diary`、`-- --pomodoro`、`-- --resources` 或 `-- --companion`。
- 核对用户可见结果和文件副作用。性能改动记录前后测量。提交说明写清验证条件、实际结果与未测项目，分开报告模拟服务和真实模型验证。
- 新文件和目录用英文命名。提交前检查暂存清单，不提交密钥、本机数据、对话记录、私人设计稿或验收输出。诊断信息不得包含凭据。
