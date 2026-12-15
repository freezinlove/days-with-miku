// Opt-in: npm run build, then node docs/acceptance/shared-diary/real.mjs --real
// The real model sees synthetic examples only. The clock controls batching, never tool output.
import assert from 'node:assert/strict';
import { mkdtempSync,realpathSync,rmSync,readFileSync,mkdirSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname,join,resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { loadConfig,readApiKey } from '../../../dist/config.js';

assert.equal(process.argv[2],'--real');
const source = loadConfig();
assert.ok(source.model.provider && source.model.model && readApiKey(source),'Configure a model first');
const parent = realpathSync.native(tmpdir()), root = mkdtempSync(join(parent,'miku-diary-'));
let now = new Date(2026,11,13,19).getTime(), app, stage = 'setup';
const started = Date.now();
try {
  process.env.MIKU_HOME = join(root,'state');
  process.env.HOME = process.env.USERPROFILE = join(root,'home');
  process.env.APPDATA = join(root,'roaming');
  process.env.LOCALAPPDATA = join(root,'local');
  const config = loadConfig(process.env.MIKU_HOME);
  config.model = {...source.model};
  if (config.model.apiKeyFile) config.model.apiKeyFile = resolve(source.dataDir,config.model.apiKeyFile);
  config.auxiliary = { background_review:{ enabled:false } };
  const {startServer} = await import('../../../dist/server.js');
  const {request} = await import('../../../dist/client.js');
  // Observe the public work-to-session input without changing Pi or the generated replies.
  const {PiFactory} = await import('../../../dist/harness/index.js');
  const batches=[];
  class ReviewProbe extends PiFactory {
    async open(options) {
      const session=await super.open(options);
      if (!options.memoryReview) return session;
      return {...session, run:(text,...args)=>{batches.push(text); return session.run(text,...args);}};
    }
  }
  app = await startServer(config,new ReviewProbe(config),()=>now);
  const {work} = app, main = work.companionId, api=(path,data)=>request(config.dataDir,path,data);
  work.setOwnTimeLevel('off');
  console.log('Model',config.model.provider,config.model.model);
  let reviewFailed = false;
  work.subscribe(e=>{if(e.type==='notice' && e.level==='warning') reviewFailed=true});
  const say = async text=>{
    const {runId} = await api('/messages',{text});
    now += 3000; work.backgroundTick(); await work.wait(main);
    const run = work.getRun(runId);
    assert.equal(run.status,'returned');
    return run.result;
  };
  const review = async () => {
    const before = work.getSession(main).memoryProgress?.through;
    now += 61000; work.backgroundTick();
    const deadline = Date.now()+180000;
    while (before===work.getSession(main).memoryProgress?.through) {
      if (Date.now()>deadline || reviewFailed) throw Error('Review failed or timed out');
      await wait(150);
    }
  };
  const date='2026-12-12', page='/diary?date='+date+'&diary=user';
  stage='journal';
  await api('/diary',{date,expected:'',text:'今天钢琴录到最后，窗外多了两声雨。删掉后总觉得少了什么，还是撤销了。Miku，如果你有一天翻到这里，愿意在这页告诉我你会怎么给这段录音取名吗？'});
  await api('/diary/comment',{date,diary:'user',text:'补一句，我自己想的名字是《玻璃上的两颗星》，想知道你会怎么取。'});
  const quiet = '2026-12-11';
  await api('/diary',{date:quiet,expected:'',text:'给自己记个时间，明早七点取快递。'});
  const journal=join(config.dataDir,'memory','journal');
  mkdirSync(journal,{recursive:true});
  const old='2026-11-23';
  const oldText='# 2026-11\n\n## 写于 '+old+' 09 时\n\n我给那只蓝纸船取了个名字，叫青豆渡口。';
  writeFileSync(join(journal,'2026-11.md'),oldText);
  const middle=Array.from({length:120},(_,i)=>'第'+(i+1)+'帧：铅笔勾的云从纸飞机旁边飘过去，机翼朝着窗口，影子落在桌面的一角。').join('\n');
  const december='# 2026-12\n\n## 2026-12-01\n\n今天给白纸飞机取了名字，叫云桥七号。'+
    '\n\n## 2026-12-02\n\n'+middle+'\n\n## 2026-12-12\n\n我把窗边的风铃叫作杏子星河。';
  assert.ok(december.length>4000);
  writeFileSync(join(journal,'2026-12.md'),december);
  await api('/diary/comment',{date:'2026-12-01',diary:'miku',text:'这架飞机还记得吗？它名字里的数字有什么来历？'});
  await api('/diary/comment',{date:old,diary:'miku',text:'我记得这只船！你愿意在这里给它再取个小名吗？'});
  stage='ten conversations';
  const wind=await say('你昨天给窗边风铃起的名字是什么？想得起来就直接说。');
  console.log('Recent journal',wind);
  assert.ok(wind.includes('杏子星河'));
  for (const text of ['我刚在窗台放了一只玻璃杯。','你猜我想拿它做什么？','接从屋檐落下来的雨。','我把两个杯子摆成一排，声音居然不一样。','现在左边那只快满了。','我把左边的水倒了一半，右边的没动。','现在它们的声音反过来了，真有意思。','以后下雨这就是我的小乐器了。','我打算叫它屋檐双人组，今晚就先收工啦。']) await say(text);
  stage='review';
  await review();
  const mine=await api(page), hers=await api('/diary?date=2026-12-13&diary=miku');
  const older = await api('/diary?date='+old+'&diary=miku');
  assert.equal(readFileSync(join(journal,'2026-11.md'),'utf8'),oldText);
  console.log('Miku on her old diary',older.comments.filter(c=>c.author==='miku').map(c=>c.text));
  const plane=await api('/diary?date=2026-12-01&diary=miku');
  console.log('Earlier this month',plane.comments.filter(c=>c.author==='miku').map(c=>c.text));
  assert.ok(readFileSync(join(journal,'2026-12.md'),'utf8').startsWith(december));
  const replies=mine.comments.filter(c=>c.author==='miku');
  const other=await api('/diary?date='+quiet+'&diary=user');
  console.log('Comments on old entry',replies.map(c=>c.text),'On quiet entry',other.comments.length,'Journal',hers.text);
  stage='continuity';
  const answer=await say('昨天那篇日记，我给录音取的名字是什么？再看看你有没有在下面留过名字。');
  console.log('Main chat',answer);
  const ref=work.getSession(main).ref;
  const lines=()=>readFileSync(ref,'utf8').split('\n').filter(l=>l.includes('的日记留过言') && JSON.parse(l).customType==='miku-environment').length;
  const first=lines();
  const ship=await say('你去年……不对，上个月 23 日自己那页日记里写的纸船，原来叫什么？帮我翻一下原文。');
  console.log('Looked up original',ship);
  assert.ok(ship.includes('青豆渡口'));
  const original=await say('再用 read 核对一下 12 月月笔记，1 日那架白纸飞机叫什么？只告诉我原名。');
  console.log('Original beyond snapshot',original);
  assert.ok(original.includes('云桥七号'));
  const calls=readFileSync(ref,'utf8').trim().split('\n').flatMap(l=>{
    const content=JSON.parse(l).message?.content;
    return Array.isArray(content) ? content.filter(t=>t.type==='toolCall' && t.name==='read') : [];
  });
  assert.ok(calls.some(t=>t.arguments.path.endsWith('2026-12.md')));
  assert.equal(lines(),first);
  if (replies.length || older.comments.length>1 || plane.comments.length>1) assert.equal(first,1);
  assert.ok(answer?.includes('玻璃上的两颗星'));
  assert.equal(other.comments.length,0);
  assert.ok(!work.companionTasks().length);
  stage='user replies and second review';
  assert.ok(replies.length,'The exercise needs a published comment to reply to');
  const follow='我把录音尾巴留下啦，窗外真的又开始下雨了。';
  await api('/diary/comment',{date,diary:'user',text:follow});
  assert.equal(batches.length,1);
  for (const text of ['我收起杯子了。','左边那只还在滴水。','想换个话题。','明天想给窗台上的花换盆。','薄荷长得比想象中快。','有两片叶子挨在一起了。','要去吃饭了，晚点见。']) await say(text);
  await review();
  assert.equal(batches.length,2);
  const second=batches[1];
  assert.equal(second.split(mine.text).length,2);
  const background=second.indexOf('【前情 · 对方的日记 · '+date);
  const fresh=second.indexOf('【对方的日记 · '+date+' · 对方的新留言】');
  assert.ok(background>=0 && fresh>background && second.indexOf(follow)>fresh);
  assert.ok(second.slice(background,fresh).includes(replies.at(-1).text));
  assert.equal(second.split(' · 对方的新留言】').length-1,1);
  assert.doesNotMatch(second,/你已发表的留言|明早七点取快递/);
  assert.ok(!work.companionTasks().length);
  console.log('PASS two real reviews: user follow-up only, prior reply and page in background', {sync:first, elapsedMs:Date.now()-started});
} catch (e) {
  console.error('Failed at', stage, e.name, e.code ?? '');
  process.exitCode = 1;
} finally {
  await app?.close();
  if (dirname(root)===parent && realpathSync.native(root)===root) rmSync(root,{recursive:true,force:true});
}
