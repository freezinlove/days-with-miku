<p align="center">
  <img src="docs/images/cover.webp" width="100%" alt="Days with Miku · 清晨，Miku 在窗边回头看向你">
</p>

<p align="center"><b>和初音未来一起生活、一起工作的 AI 桌面伙伴</b></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/Code-PolyForm%20Noncommercial%201.0.0-286b69" alt="代码许可 PolyForm Noncommercial 1.0.0"></a>
  <a href="https://creativecommons.org/licenses/by-nc/4.0/"><img src="https://img.shields.io/badge/Assets-CC%20BY--NC%204.0-286b69" alt="素材许可 CC BY-NC 4.0"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a>　·　<a href="docs/usage.md">使用手册</a>　·　<a href="#致谢">致谢</a>
</p>

**Days with Miku** 是一款以初音未来为主角的 Windows 桌面应用。Miku 生活在一个随昼夜变化的 3D 房间里。你可以和她聊天、听歌、一起专注，也可以和她讨论项目、制定方案，把工作和大型开发任务交给她。

房间设计与专注模式参考了[《Chill with You: Lo-Fi Story》](https://www.nestopi.co.jp/chillwithyou/)。

![房间实机画面。白天 Miku 挥手打招呼，傍晚低头看消息，夜里戴着耳机听歌。](docs/images/moments.webp)

## 关于 Miku

Miku 有自己的独立的性格和长期记忆。她会记住自己潜移默化改变的喜好，空闲时也会去网上看看自己感兴趣的内容，偶尔和你分享新发现。你们各有一本日记，可以互相翻阅、留言。

房间由 Three.js 实时渲染。收到消息时，Miku 会拿起手机。休息时，她会戴上耳机听歌、玩掌机，或是打个盹。桌上的小电视可以点歌、玩小游戏，开启番茄钟后还会显示倒计时，一同进入专注。

## 你的 Personal Agent

作为你的个人智能体，Miku 可以同时跟进多个项目。你可以在同一段对话里和她讨论方案、安排任务，也可以在预览成果时直接标注想改的地方。

Miku 作为**主 Agent**，负责规划任务和核对结果。多个**子 Agent** 可以在后台并行工作，分别承担资料调研、文件处理、编程和测试、验收。

项目基于 [Pi](https://github.com/earendil-works/pi) 构建，支持定时任务、Skill 和 MCP。工程设计参考了 [OpenAI Dots](https://openai.com/index/introducing-dots/) 和 [DeepSeek SuperAgent](https://github.com/deepseek-ai/dsh-superagent-prototype)。

## 快速开始

### Windows 安装版

1. [点击下载 Windows 安装包（64 位）](https://github.com/freezinlove/days-with-miku/releases/download/v0.1.0/Days-with-Miku-Setup-0.1.0-x64.exe)。
2. 双击下载好的文件，按提示安装。
3. 打开 Days with Miku，在 **设置 → 模型** 里[添加模型服务](#配置模型)，就可以和 Miku 聊天了。

### macOS 实验版

在 Mac 上从源码启动、制作本机安装包和验证签名，见 [macOS 构建说明](docs/macos.md)。

### 从源码启动

在 Windows 上安装 [Node.js 24 或更高版本](https://nodejs.org/) 和 [Git](https://git-scm.com/) 后，在 PowerShell 里运行以下命令即可启动。

```powershell
git clone https://github.com/freezinlove/days-with-miku.git
cd days-with-miku
npm ci
npm run desktop
```

房间资源随仓库提供，无需安装 Blender。使用 Skill 扫描与补丁功能需要 Python 3.11 或更高版本。

### 配置模型

打开 **设置 → 模型 → 添加服务商**，接入自己的模型服务。支持 OpenAI 兼容和 Anthropic 兼容接口。聊天和后台任务可以共用一个模型，也可以分别设置。

聊天记录、记忆和日记保存在本机。对话、任务和记忆回顾所需的内容会发送给你选择的模型服务，可能产生费用。主对话和后台任务都能以你的本机账户权限运行命令，文件改动会直接生效。请只连接你信任的模型和扩展。

更多选项见[模型配置](docs/usage.md#配置模型)、[终端命令](docs/usage.md#终端与命令)和[房间预览](docs/usage.md#房间预览)。

## 致谢

- **初音未来**　[Crypton Future Media, INC.](https://piapro.jp/license/character_guideline)　·　**Miku V4 模型**　[ISAO](https://booth.pm/ja/items/5381802)
- **头像、表情与应用图标原画**　[miratsu（みらつ）](https://x.com/miratsu169)
- **桌面布偶 Fufu**　[revsworks · Hatsune Miku Plushie](https://sketchfab.com/3d-models/hatsune-miku-plushie-22e25b5fbd444102a175c088e14eb541)
- **背景音乐**　[39ch · STUDY WITH MIKU](https://karent.jp/artist/pp000964)

## 许可证

Days with Miku 是非官方开源同人项目。欢迎在[许可范围](LICENSE)内非商业使用和修改。分享时请保留署名及许可声明，商用须另行获得授权。

- 原创代码采用 [PolyForm Noncommercial 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0)。
- 原创模型、贴图、美术、动画、配音、文档和提示词采用 [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/deed.zh-hans)。分享改编内容时请注明修改。
- 第三方角色、模型、音乐和依赖等保留各自的版权与许可条件，详见[第三方使用声明](THIRD_PARTY_NOTICES.md)。

![夜晚的窗边，耳机搁在合起的笔记本上](docs/images/goodnight.webp)
