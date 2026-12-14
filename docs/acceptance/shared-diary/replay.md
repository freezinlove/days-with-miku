# 隔离回放记忆回顾

从应用根目录运行。仅在传入 `--real` 时，脚本会将指定材料交给本机配置的模型服务，产生正常调用费用。用可用的直接模型配置和当前人格。标准输入是 UTF-8 JSON 数组，标准输出每次试验一行 JSON，含试写的正文和其他手记变动。真实材料、输出和报告只放在本机忽略目录，不进入版本库。

## 一次试写

下面的虚构案例仅用三次独处小结触发回顾。PowerShell 7 可直接运行。

```powershell
npm run build
@'
const at = '2026-12-14T12:00:00+08:00';
const runs = ['给拼图做了一颗看不清字母的旧键帽。','画了一张小地图。','把没走完的路标成了缺口的圆。'].map((result,i)=>{
  const time = new Date(Date.parse(at)-(3-i)*60000).toISOString();
  return {id:String(i),sessionId:'own',source:'review',status:'returned',input:'',result,directives:[],startedAt:time,endedAt:time};
});
process.stdout.write(JSON.stringify([{name:'solo',at,thinking:'low',runs,files:{},omit:[]}]));
'@ | node | node docs/acceptance/shared-diary/replay.mjs --real
```

## 历史场景与对照

准备一份基准构建，例如在修改前的干净版本上执行 `npm run build -- --outDir transcripts/baseline/dist`，将同版本 `shared/stickers.json` 放在 `transcripts/baseline/shared/`。修改后正常构建当前版本。给脚本追加基准 dist 目录，使用相同的模型、工具和时钟，只交叉切换提示和材料。只改提示时，末尾加 `--prompts-only` 可复测 B、D 两组。

```powershell
node transcripts/prepare-scenes.mjs | node docs/acceptance/shared-diary/replay.mjs --real transcripts/baseline/dist > transcripts/trials.jsonl
```

`prepare-scenes.mjs` 代表本机的选材脚本，由上面的一次试写示例改写。回放工具不自动收集个人历史。每个场景包含以下数据。

- `name`、回顾时刻 `at`（带时区）和 `thinking`。以本机时区还原自然日。
- `runs` 是按原顺序选定的 RunRecord。把主聊的 sessionId 映射成 main，独处活动映射成 own，保留消息、连发、插话与回复位置、面板数据、原始通知及其归属。用真实批次边界，累计至少十个完成的用户回合或三次独处。禁止混入后来的答复。脚本只执行 WorkMemory，不启动聊天和任务。
- `files` 是相对路径到当时文本的映射，限 memory 和 companion-workspace/studio。按每次回顾开始前的状态准备，旧月页截在本篇之前。当时不存在的文件省略。上一场的试写不会传给下一场。涉及日记编辑、留言增量和连续回顾的验证用同目录的 `real.mjs --real`。
- `omit` 填写要从新版提示中整块移除的示例主题。用餐邀请去掉 invitation，个人主页去掉 portrait，月夜和印刷同批去掉 first-look 和 ink。routine 是普通交付且不写日记的例子。仅测试工具处理排除，线上没有题材判断。

| 组别 | 提示（含材料末尾的写作要求） | 材料 |
| --- | --- | --- |
| A | 基准 | 基准 |
| B | 新 | 基准 |
| C | 基准 | 新，末尾只留中性的回顾请求 |
| D | 新 | 新 |

三轮交错运行，每次都用新建的临时目录、内存库和独立 Pi 会话。同一组的场景并行。先确认每批都执行完毕并核对写入文件，按场景打乱正文隐藏组别，保留全部结果。

- 先只读日记正文，遮住场景标题。不翻聊天，能否一遍读懂她在意什么、为什么会想到下一件事？留意指代不明、搭配别扭、突然换话题或靠猜才能懂的句子。
- 看她有没有自己的想法，语气是否像平时自然说话。小心思、偏爱和一时的犹豫都算。无需另外加笑点、感悟或漂亮的收尾，也不要求每篇都引出别的话题。
- 再对照原材料，检查有没有重演对话、误判时间、替对方断定心意、把猜测当作过去的动作或给工作补写过程。另查自述、偏好、留言和不写的情况。

`chars` 为回顾输入正文的 Unicode 码点数，不含系统提示。`calls` 为 Pi 的模型轮数，`inputTokens` 为各轮报告的输入量之和，包含缓存读取与写入。`ms` 包括临时会话启动、模型、工具和结束时间。服务端重试与网络负载会影响耗时。文件在原文后追加时 `changes` 仅列新增部分，局部改写时列最终正文。
