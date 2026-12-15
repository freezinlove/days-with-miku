# 本轮脚本检查摘要

2026-12-11。Windows / Node 24.14.0。以临时 `MIKU_HOME`、`HOME`、`USERPROFILE`、AppData 和 TEMP 运行。非 Electron、非真实模型质量检查。

```powershell
node --import tsx --test --test-force-exit tests/companion-life-pi.test.ts tests/work.test.ts tests/skills.test.ts tests/skill-curator.test.ts tests/resources.test.ts tests/server.test.ts tests/desktop-api.test.ts tests/model-connections.test.ts tests/companion-link-camera.test.ts tests/chat-segments.test.ts
```

113 项通过，0 失败，0 跳过，退出码 0，约 69 秒。

| 范围 | 本轮执行且通过的重点断言 |
| --- | --- |
| 5 联网边界 | 模拟成功联网后，同轮普通 write 和 edit 各拦一次 about-you；同轮 `plans/notes.md` 写成；下一轮可再写 about-you。内置四工具关掉后不在主聊天工具表，重启用时恢复。 |
| 7 目录边界 | 私人默认目录存在；缺失的一层私人 projects 子目录可创建；不在允许位置的缺失目录被拒。 |
| 9 模型设置 | 两个桌面槽独立，配置持久化，排队不改变旧 worker 的模型。额外探针用 `POST /desktop-model` 改档位，实际 Pi SDK 打到本机模拟服务的两轮请求从 `reasoning_effort: low` 到 `high`。 |
| 10、11 | 独立档案 HTTP 保存、恢复默认与文件核对通过。关于你的手记删一行后逐字对照其余内容，通过。 |
| 19、20 | 前台和直接／排队复盘 Skill 写入、自动生效及撤销、已加载技能重名拒绝、拒绝用 `skill_manage` 改用户／外部／包 Skill、普通 write 和 edit 可以改用户 Skill、`/resources` 不列她的 Skill。测试原地迁移通过；额外原样副本因绝对路径仍指向源数据目录而不迁移，这是重定位对照，不是原地升级不通过。见本报告的迁移复核。 |
| 22 | 扫描与本地导入测试通过；另用双 Skill 样本跑真实 Pi worker 和本地模拟模型，模型请求含两项，read 返回两项，未操作 Electron。 |

文件链接反例、写入标记、文件监听 IPC、做法详情 HTML、独立音效打桩见[附加探针结果](scripted-probes.json)。模拟端点只保存这些精简观测，不保存完整模型输入输出。
