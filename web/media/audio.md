# 桌面声音素材

## 界面

十一个 WAV 来自 [Nintendo Switch 系统音效整理](https://github.com/TOM-BadEN/Nintendo-Switch-Sounds-Effect)，原音效归 Nintendo 所有。番茄钟按原速播放独立的提示音，休息与整组结束共用一个提示音，重新专注使用另一个。铃声单独调节，不经过房间总音量和失焦渐隐。铃声音量为 0 时不播放，也不压低音乐。

| 文件 | 原始名称 |
| --- | --- |
| ui/touch.wav | SeCheckboxFocus |
| ui/crt.wav | SeVgcCard_Status_Insert |
| ui/click.wav | SeBtnDecide |
| ui/open.wav | SeCheckboxOn |
| ui/close.wav | SeFooterDecideBack |
| ui/on.wav | SeToggleBtnOn |
| ui/off.wav | SeCheckboxOff |
| ui/send.wav | SeSelectFocus |
| ui/receive.wav | EntNso |
| ui/SeDeviceFound_Dtt.wav | SeDeviceFound_Dtt |
| ui/SeDialogOpen_Accent.wav | SeDialogOpen_Accent |

## 动作语音

| 文件 | 场景 | 版本 | 播放增益 |
| --- | --- | --- | --- |
| [startup.wav](voice/startup.wav) | 首次起身自我介绍 | 「ミクだよ～」，HATSUNE MIKU V6 Original 与 VOCALOID7 制作，按欢迎语的音高调整并柔化起音 | 0.94 |
| [welcome.wav](voice/welcome.wav) | 保留的旧问候录音 | 「おかえり」，rinrin 的[ミクVoice vol.1](https://piapro.jp/t/8w6J) 第 21 条，使用调低音高并柔化高频的版本 | 0.76 |

项目维护者确认已取得本项目使用及分发授权。第三方素材保留各自的权利归属。

## C85-E1 日语配音

[voice/ja/audio/](voice/ja/audio/) 收录本仓库 B Turbo 日语修订包中的 54 条原声。对应的 [情景索引](../../scene/voice/README.md) 和 [接入指南](../../scene/voice/integration-guide.md) 说明了每条录音的面部动画、基底动作和播放时机。首次介绍使用 startup，后续按时段和离开时长选择 C85-E1 台词。

语音和界面采样先按原有曲线 `min(1, 总音量 × 1.6)` 调节，再乘对应的分项音量，保留各录音的基准增益。日语配音增益 0.94。小游戏沿用自己的基准增益，乘总音量和音效音量。

歌单播放器使用总音量乘音乐音量。音乐基准增益 0.45，有声配音开始时在 100ms 内再乘 0.45，结束后 600ms 恢复。阶段提示音有独立的音乐避让通道。
