import assert from 'node:assert/strict';
import test from 'node:test';
import { createHerNow } from '../web/ui/her-now.js';
import { progressLine } from '../src/harness/steps.js';
import { updateRunPreview, type RunPreview } from '../src/preview.js';

test('room captions accept natural sentences and skip code, commands and private details', () => {
  assert.equal(progressLine('正在核对播放列表。'), '正在核对播放列表');
  assert.equal(progressLine('我先看看上次那个小夜灯做到哪儿了。'), '我先看看上次那个小夜灯做到哪儿了');
  assert.equal(progressLine('晚上好。我先看看之前做的那盏小夜灯现在是什么样'), '我先看看之前做的那盏小夜灯现在是什么样');
  assert.equal(progressLine('我先看看 studio 里现在有什么。'), '我先看看 studio 里现在有什么');
  assert.equal(progressLine('数据齐了。正在核对 2026 年的 CSV，先去重；再算总数。'), '正在核对 2026 年的 CSV，先去重；再算总数');
  assert.equal(progressLine('Ready. Checking the 12 samples.'), 'Checking the 12 samples');
  assert.equal(progressLine('先读了 `palette/`。现在给海边的五种颜色起名字。'), '现在给海边的五种颜色起名字');
  for (const unsafe of [
    '', '在看 X:/Code/app.ts', '执行 `npm test`', '运行 npm test', '正在运行 ls -la', '我先执行 git status',
    '查看资料。密钥是 abc', '检查 .env 文件里的 API_KEY', '测试\n命令', 'password: abc', '正在核对 13800000000',
    '我正在确认口令 123456', '正在核对 138 0000 0000', '我在核对验证码', '密钥已保存。现在接着整理资料。', '看完了。接着读 notes.txt',
    '问题在 `Math.min`；空列表也未单独处理。改成取模并返回 `-1`。',
  ]) assert.equal(progressLine(unsafe), undefined, unsafe);
});

test('live task steps take priority, without exposing reports, task titles or arguments', () => {
  const tasks = [{runId:'job',title:'private title'}];
  const state = {activity:{running:true, progress:'在给灯塔装灯', step:{tool:'web_search', detail:'private query'}}};
  const previews = new Map<string, RunPreview>();
  const line = createHerNow({state, activeTasks:()=>tasks, preview:(id:string)=>previews.get(id)});
  const typing = {action:'typing'};
  const step = (runId:string, seq:number, name:string, detail:string, progress?:string) =>
    previews.set(runId, updateRunPreview(previews.get(runId),{type:'tool-start',runId,seq,name,detail,progress})!);
  assert.equal(line(typing), '在忙你交给她的事');
  step('job',1,'edit','X:/Code/private-project/worker.ts');
  assert.equal(line(typing), '在帮你改代码');
  step('job',2,'write','worker.md');
  assert.equal(line(typing), '在帮你写文档');
  step('job',3,'bash','sensitive command');
  assert.equal(line(typing), '正在终端里运行命令');
  step('job',4,'read','internal','在核对气泡的位置');
  previews.set('job',updateRunPreview(previews.get('job'),{type:'text',runId:'job',text:'private final report'})!);
  assert.equal(line({action:'chin-rest'}), '在核对气泡的位置');
  tasks.push({runId:'other',title:'another title'});
  step('other',5,'read','secret');
  assert.equal(line(typing), '在核对气泡的位置');
  step('other',6,'read','secret','在读说明书');
  assert.equal(line(typing), '在读说明书');
  step('job',7,'bash','internal');
  assert.equal(line(typing), '在读说明书');
  tasks.pop();
  assert.equal(line(typing), '在核对气泡的位置');
  step('job',8,'web_search','private query','在查灯塔的资料');
  assert.equal(line(typing),'在查灯塔的资料');
  step('job',9,'write','notes.md',progressLine('运行 npm test'));
  assert.equal(line(typing),'在查灯塔的资料');
  step('job',10,'edit','notes.md','在改灯塔笔记');
  step('job',11,'work_deliver','notes.md');
  assert.equal(line(typing),'在改灯塔笔记');
  tasks[0]!.runId='next';
  assert.equal(line(typing),'在忙你交给她的事');
  tasks.length=0;
  assert.equal(line(typing), '在给灯塔装灯');
  Reflect.deleteProperty(state.activity,'progress');
  assert.equal(line(typing), '在网上闲逛');
  state.activity.running=false;
  assert.match(line(typing), /键盘|手指|忙|敲/);
});

test('room lines stay stable until activity changes, including sleep, play, phone and gestures',()=>{
  const line=createHerNow({state:{},activeTasks:()=>[]},()=>0);
  const idle=line({action:'seated-idle'});
  assert.equal(line({action:'seated-idle'}), idle);
  for(const [action,match] of [
    ['fall-asleep',/眼皮/],['sleep-breathing',/睡/],['wake-up',/醒/],['handheld-play',/局/],
    ['phone-reading',/消息/],['typing',/键盘/],['chin-rest',/难题/],['headphone-listen',/听/],['recline-and-yawn',/哈欠/],
  ] as const) assert.match(line({action}),match);
  assert.notEqual(line({action:'seated-idle'}), idle);
});
