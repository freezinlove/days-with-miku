import assert from 'node:assert/strict';
import test from 'node:test';
import type { ServerResponse } from 'node:http';
import { WorkStore } from '../src/work/store.js';
import { WorkMemory } from '../src/work/personal-memory.js';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { PersonalNotes, contextSummaryNote, contextSummaryPrompt, ownTimePrompt, reflectionPrompt } from '../src/companion/index.js';
import { PiFactory, type ExecutionFactory } from '../src/harness/index.js';
import { WorkService } from '../src/work/index.js';
import { answer, fixture } from './model-fixture.js';
import { ControlledFactory, temporary, until } from './helpers.js';
import { OutreachTimer } from '../src/work/outreach.js';

test('the main context reads the current self and points to the latest notebook across months', () => {
  const tmp = temporary();
  try {
    const notes = new PersonalNotes(tmp.root);
    assert.doesNotMatch(notes.context(),/我.md|最近的月笔记/);
    mkdirSync(join(notes.dir,'笔记'),{recursive:true});
    writeFileSync(join(notes.dir,'笔记','2026-11.md'),'只在旧笔记里');
    writeFileSync(join(notes.dir,'我.md'),'我喜欢画窗子。');
    const foreground = notes.context('/actual/history.jsonl');
    assert.match(foreground,/我喜欢画窗子。/); assert.match(foreground,/actual\/history.jsonl/);
    assert.doesNotMatch(foreground,/只在旧笔记里/);
    const review = notes.reviewContext(new Date(2026,11,1));
    assert.match(review,/月标题：# 2026-12\n本次时间标题：## 写于 2026-12-01 00 时/); assert.match(review,/2026-11.md/); assert.match(review,/2026-12.md/);
    assert.match(review,/只在旧笔记里/);
  } finally { tmp.cleanup(); }
});

test('background review reads the complete interval and finishes alongside new input', async () => {
  const tmp = temporary();
  let now = Date.now(), calls = 0, release: ((s:string)=>void) | undefined;
  const factory:ExecutionFactory = { close(){}, readHistory:async()=>'', open:async opts=>({
    ref:opts.id, run:async input => {
      if (!opts.memoryReview) return {text:'我听着。'};
      calls++;
      assert.match(input,/开头标记/);
      assert.match(input,/结尾标记/);
      return { text:await new Promise<string>(resolve=>{ release=resolve; }) };
    }, steer:async()=>false, abort:async()=>{},dispose(){}, tidy:async()=>false,
  }) };
  const options = {dataDir:tmp.root,companionPrompt:'test',personalMemory:true,now:()=>now,factory};
  let work = new WorkService(options);
  const say = async (text = '聊两句') => {
    await work.send(work.companionId,text); now+=2000; work.backgroundTick(); await work.wait(work.companionId);
  };
  const tick = () => { now+=61000; work.backgroundTick(); };
  try {
    await say('开头标记'+'长'.repeat(3000)+'结尾标记');
    for(let i=1;i<9;i++) await say();
    tick(); assert.equal(calls,0);
    await say(); await say(); tick(); await until(()=>calls===1);
    await say(); assert.ok(!existsSync(join(tmp.root,'memory','我.md')));
    tick(); assert.equal(calls,1);
    release!('今天就合上本子。'); await until(()=>!!work.getSession(work.companionId).memoryProgress?.through);
    await work.close(); work=new WorkService(options);
    tick(); assert.equal(calls,1);
    assert.ok(!existsSync(join(tmp.root,'memory','我.md')));
  } finally { await work.close(); tmp.cleanup(); }
});

test('Pi compacts only the old prefix, updates the previous summary and protects an incoming turn', async () => {
  let held:ServerResponse|undefined, hold=false, usage=45000;
  let reply = '收到。';
  const long = '留'.repeat(40_000);
  const f=await fixture({compaction:{keepRecentTokens:3}},(input,response)=>{
    if(input.messages[0]?.content === contextSummaryPrompt) {
      if(hold) { held=response; return; }
      return answer(response,JSON.stringify(input.messages.at(-1)).includes('<上一份整理>') ? '无待接续事项。' : '等用户试听蓝牙。');
    }
    answer(response,reply,usage);
  });
  const factory=new PiFactory(f.config);
  try {
    const options={id:'main',cwd:f.cwd,onEvent:()=>{},personalContext:'SELF_MARKER_ONE'};
    const main=await factory.open(options);
    for(const msg of ['OLD_DONE','second','third']) await main.run(msg);
    assert.equal(await main.tidy!(),false);
    usage=47000; reply = '第四轮保留' + long; await main.run('fourth');
    assert.match(JSON.stringify(f.requests.at(-1)?.messages),/SELF_MARKER_ONE/);
    assert.ok(await main.tidy!());
    const first = JSON.stringify(f.requests.at(-1)?.messages);
    assert.match(first,/OLD_DONE.*third.*fourth/s);
    assert.doesNotMatch(first,/第四轮保留|SELF_MARKER/);
    assert.doesNotMatch(f.requests.at(-1)?.messages.at(-1)?.content,/上一份整理/);
    const next=await factory.open({...options,ref:main.ref});
    reply = '收到。';
    await next.run('第五轮');
    const actual=JSON.stringify(f.requests.at(-1)?.messages);
    assert.match(actual,/等用户试听蓝牙/); assert.match(actual,/第四轮保留/);
    assert.doesNotMatch(actual,/OLD_DONE/);
    assert.equal(actual.match(/SELF_MARKER_ONE/g)?.length,1);
    assert.match(await factory.readHistory(main.ref),/OLD_DONE/);
    assert.doesNotMatch(await factory.readHistory(main.ref),/SELF_MARKER/);
    // The last assistant reply alone exceeds keepRecentTokens. Its user message is the split-turn prefix.
    reply = '验收已通过，后续不再需要试听蓝牙。' + long;
    await next.run('长回合开头');
    assert.ok(await next.tidy!());
    const update = JSON.stringify(f.requests.at(-1)?.messages);
    assert.match(update,/<上一份整理>/);
    assert.equal(update.match(/等用户试听蓝牙。/g)?.length,1);
    assert.match(update,/第四轮保留.*第五轮.*长回合开头/s);
    assert.doesNotMatch(update,/以下是较早对话的整理/);
    assert.doesNotMatch(update,/OLD_DONE|SELF_MARKER|验收已通过/);
    reply = '收到。';
    await next.run('另外聊件事');
    const afterUpdate = JSON.stringify(f.requests.at(-1)?.messages);
    assert.match(afterUpdate,/无待接续事项。/);
    assert.equal(afterUpdate.match(/验收已通过/g)?.length,1);
    assert.equal(afterUpdate.match(/以下是较早对话的整理/g)?.length,1);
    assert.doesNotMatch(afterUpdate,/等用户试听蓝牙|长回合开头/);
    hold=true;
    reply = '另一轮原文' + long;
    await next.run('取消前的材料');
    const pending=next.tidy!(); const rejected=assert.rejects(pending);
    await until(()=>!!held);
    reply = '收到。';
    await next.run('已经试听通过');
    await rejected;
    const simple=await factory.open({id:'worker',cwd:f.cwd,onEvent:()=>{}});
    await simple.run('new work');
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1)?.messages),/SELF_MARKER|试听/);
    const saved = (await factory.readEntries(main.ref)).filter(e=>e.role==='compaction');
    assert.equal(saved.length,2);
    assert.ok(saved.every(e => e.text.startsWith(contextSummaryNote('').split('截至')[0]!)));
  } finally { held?.destroy(); await factory.close(); await f.close(); }
});

test('the review receives every speaker and delivered report as plain dialogue', async () => {
  const tmp = temporary(), store = new WorkStore(join(tmp.root,'work.sqlite'));
  const date = new Date(2026,11,1).toISOString();
  store.saveSession({id:'main',role:'companion',title:'Miku',cwd:tmp.root,createdAt:date,ref:'main'});
  const save = (id:string, source:'user'|'notification'|'review', input:string, result?:string) =>
    store.saveRun({id,sessionId:'main',source,input,result,status:'returned',startedAt:date,endedAt:date,directives:[]});
  save('first','review','internal scheduler','我想给它起个名字');
  for (let n=0;n<13;n++) {
    save('u'+n,'user','鸭子'+n,'在呢');
    save('w'+n,'notification','收到的结果'+n);
  }
  const interrupted = store.run('u0');
  store.saveRun({...interrupted,directives:['换个名字'],earlierReplies:[{after:0,text:'叫小黄？'}]});
  let material = '';
  const handle = { ref:'review',run:async (s:string)=>{ material=s; return {text:'{}'}; },
    abort:async()=>{},dispose(){},steer:async()=>false };
  const memory = new WorkMemory(tmp.root,store,'main',{now:()=>Date.parse(date),busy:()=>false,
    openReview:async()=>handle,open:async()=>handle,tidyChanged:()=>{},warn:e=>assert.fail(String(e))});
  try {
    memory.tick(); await until(()=>!!store.session('main').memoryProgress?.through);
    assert.match(material,/Miku：我想给它起个名字\s+用户：鸭子0\s+Miku：叫小黄？\s+用户：换个名字\s+Miku：在呢\s+收到的工作回报：收到的结果0/);
    assert.ok(material.endsWith('收到的工作回报：收到的结果12'));
    assert.equal(material.match(/收到的工作回报：/g)?.length,13);
    assert.doesNotMatch(material,/internal scheduler/);
  } finally { await memory.close(); store.close(); tmp.cleanup(); }
});

test('a detached Pi reads an oversized dialogue and edits Markdown with the four native tools', async () => {
  let step=0, materialPath='';
  const text = 'FIRST\n'+'plain dialogue\n'.repeat(17000)+'LAST';
  const f=await fixture({},(input,response)=>{
    const latest=JSON.stringify(input.messages.at(-1));
    switch (++step) {
      case 1: {
        const user=input.messages.at(-1).content;
        const body=typeof user==='string' ? user : user[0].text;
        materialPath=body.split('\n').at(-1);
        assert.equal(readFileSync(materialPath,'utf8'),text);
        return answer(response,{name:'read',args:{path:materialPath,offset:17002}});
      }
      case 2:
        assert.match(latest,/LAST/);
        return answer(response,{name:'write',args:{path:'我.md',content:'我喜欢黄伞。'}});
      case 3:
        return answer(response,{name:'edit',args:{path:'我.md',edits:[{oldText:'黄伞',newText:'雨声'}]}});
      default: return answer(response,'写好了。');
    }
  });
  const factory=new PiFactory(f.config);
  try {
    const review=await factory.open({id:'private-review',cwd:f.cwd,memoryReview:true,projectContext:false,appendPrompt:reflectionPrompt,onEvent:()=>{}});
    assert.equal((await review.run(text)).text,'写好了。');
    assert.deepEqual(f.requests[0]?.tools?.map((t:{function:{name:string}})=>t.function.name).sort(),['bash','edit','read','write']);
    assert.equal(readFileSync(join(f.cwd,'我.md'),'utf8'),'我喜欢雨声。');
    assert.ok(!existsSync(materialPath)); assert.ok(!existsSync(join(f.config.dataDir,'sessions','private-review')));
  } finally { await factory.close(); await f.close(); }
});

test('a quiet hour gates compaction and both edges of maintenance are reported', async () => {
  const tmp = temporary(), store = new WorkStore(join(tmp.root,'work.sqlite'));
  const start = Date.now(), stamp = new Date(start).toISOString();
  let now = start, compactions = 0;
  const changes: boolean[] = [];
  store.saveSession({id:'main',role:'companion',title:'Miku',cwd:tmp.root,createdAt:stamp,ref:'main'});
  store.saveRun({id:'turn',sessionId:'main',status:'returned',source:'user',input:'你好',result:'在呢',directives:[],startedAt:stamp,endedAt:stamp});
  const handle = {ref:'main',run:async()=>({text:''}),abort:async()=>{},dispose(){},steer:async()=>false,
    tidy:async()=>{compactions++;return false;}};
  const memory=new WorkMemory(tmp.root,store,'main',{now:()=>now,busy:()=>false,open:async()=>handle,openReview:async()=>handle,
    tidyChanged:()=>{ changes.push(memory.tidying); },warn:e=>assert.fail(String(e))});
  try {
    memory.tick();
    now=start+59*60_000;memory.tick();assert.equal(compactions,0);
    now+=60_000;memory.tick();await until(()=>changes.length===2);
    assert.equal(compactions,1); assert.deepEqual(changes,[true,false]);
  } finally {await memory.close();store.close();tmp.cleanup();}
});

const minute = 60_000;
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

test('outreach draws bounded triangular delays for the first and subsequent opportunities', t => {
  t.mock.timers.enable({apis:['Date','setTimeout']});
  const random = t.mock.method(Math,'random');
  for (const [a,b,first,next] of [[0,0,15,60],[0,1-Number.EPSILON,30,120],[1-Number.EPSILON,1-Number.EPSILON,45,180]] as const) {
    let draws = 0, sent = 0;
    random.mock.mockImplementation(() => draws++ % 2 === 0 ? a : b);
    const outreach = new OutreachTimer(Date.now, () => { sent++; outreach.turnFinished(); });
    try {
      t.mock.timers.tick(first * minute - 1); assert.equal(sent,0);
      t.mock.timers.tick(1); assert.equal(sent,1);
      t.mock.timers.tick(next * minute - 1); assert.equal(sent,1);
      t.mock.timers.tick(1); assert.equal(sent,2);
    } finally { outreach.close(); }
  }
});

test('outreach starts from a blank session, ignores viewing and running workers, and restarts fresh', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  t.mock.method(Math,'random',()=>0.5);
  const tmp = temporary(), factory = new ControlledFactory();
  const options = {dataDir:tmp.root,companionPrompt:'persona',personalMemory:true,factory};
  let work = new WorkService(options);
  const id = work.companionId;
  const spoken = () => work.snapshot().runs.filter(r=>r.input===ownTimePrompt).length;
  try {
    work.startBackground();
    work.startBackground();
    const worker = work.delegate('work','still running',tmp.dir('project'));
    t.mock.timers.tick(30 * minute - 1);
    assert.equal(spoken(),0);
    t.mock.timers.tick(1); await flush();
    assert.equal(spoken(),1);
    assert.ok(factory.pending.has(worker.sessionId));
    assert.ok(factory.opened.some(o=>o.id===id && o.speakingFirst));
    t.mock.timers.tick(2 * minute);
    factory.finish(id,'你好'); await work.wait(id);
    t.mock.timers.tick(120 * minute - 1); assert.equal(spoken(),1);
    t.mock.timers.tick(1); await flush(); assert.equal(spoken(),2);
    factory.finish(id,'我有个想法'); await work.wait(id);
    factory.finish(worker.sessionId,'完成'); await work.wait(worker.sessionId); await work.wait(id); await flush();
    t.mock.timers.tick(115 * minute);
    await work.close();
    work = new WorkService(options); work.startBackground();
    t.mock.timers.tick(30 * minute - 1); assert.equal(spoken(),2);
    t.mock.timers.tick(1); await flush(); assert.equal(spoken(),3);
    factory.finish(id,'再聊聊'); await work.wait(id);
  } finally { await work.close(); tmp.cleanup(); }
});

test('busy intervals preserve the draw and require ten continuous idle minutes after the last activity', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  const random = t.mock.method(Math,'random',()=>0.5);
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({dataDir:tmp.root,companionPrompt:'persona',personalMemory:true,factory});
  const main = work.companionId, ordinary = work.createSession('user','project',tmp.root).id;
  const spoken = () => work.snapshot().runs.some(r=>r.input===ownTimePrompt);
  try {
    work.startBackground();
    t.mock.timers.tick(24 * minute);
    await work.send(ordinary,'run'); await flush();
    t.mock.timers.tick(2 * minute);
    factory.finish(ordinary,'done'); await work.wait(ordinary);
    t.mock.timers.tick(6 * minute); assert.equal(spoken(),false);
    await work.send(main,'我又来了'); t.mock.timers.tick(2000); work.backgroundTick(); await flush();
    await work.send(ordinary,'run again'); await flush();
    t.mock.timers.tick(8 * minute);
    factory.finish(main,'在'); await work.wait(main);
    t.mock.timers.tick(12 * minute); assert.equal(spoken(),false);
    factory.finish(ordinary,'done'); await work.wait(ordinary);
    t.mock.timers.tick(10 * minute - 1); assert.equal(spoken(),false);
    assert.equal(random.mock.callCount(),2);
    t.mock.timers.tick(1); await flush(); assert.equal(spoken(),true);
    factory.finish(main,'来啦'); await work.wait(main);
  } finally { await work.close(); tmp.cleanup(); }
});

test('the idle buffer starts after both a worker delivery and a pending main interaction have cleared', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  t.mock.method(Math,'random',()=>0.5);
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({dataDir:tmp.root,companionPrompt:'persona',personalMemory:true,factory});
  const main = work.companionId;
  const spoken = () => work.snapshot().runs.some(r=>r.input===ownTimePrompt);
  try {
    work.startBackground();
    const worker = work.delegate('task','work',tmp.root);
    await flush();
    t.mock.timers.tick(29 * minute);
    factory.finish(worker.sessionId,'结果');
    await work.wait(worker.sessionId); await work.wait(main); await flush();
    assert.equal(work.taskResult(worker.id).task.noticePending,false);
    t.mock.timers.tick(minute); assert.equal(spoken(),false);
    const mainEvents = factory.opened.find(o=>o.id===main)!.onEvent;
    mainEvents({type:'interaction',interaction:{id:'dialog',kind:'confirm',title:'确认'}});
    t.mock.timers.tick(15 * minute); assert.equal(spoken(),false);
    mainEvents({type:'interaction-end',id:'dialog'});
    t.mock.timers.tick(10 * minute - 1); assert.equal(spoken(),false);
    t.mock.timers.tick(1); await flush(); assert.equal(spoken(),true);
    factory.finish(main,'你好'); await work.wait(main);
  } finally { await work.close(); tmp.cleanup(); }
});

test('ordinary and proactive requests share a byte-identical system and tools while outreach is read-only', async () => {
  let call = 0;
  const f = await fixture({}, (_input, response) => {
    if (++call === 2) return answer(response, { name:'read', args:{ path:source } });
    if (call === 3 || call === 5) return answer(response, { name:'write', args:{ path:target, content:'allowed on ordinary input' } });
    answer(response, '收到。');
  });
  const source = join(f.cwd, 'source.txt'), target = join(f.cwd, 'target.txt');
  writeFileSync(source, 'READ_FIXTURE');
  const factory = new PiFactory(f.config);
  const options={id:'main',cwd:f.cwd,rolePrompt:'## 工作\n工作职责',appendPrompt:'人格原文',personalContext:'我.md\n自述原文',onEvent:()=>{}};
  try {
    const main = await factory.open(options);
    await main.run('先聊两句');
    const outreachText = ownTimePrompt + '\n\n待确认的做法：CACHE_SKILL';
    await (await factory.open({...options,ref:main.ref,speakingFirst:true})).run(outreachText);
    const [before, outreach, afterRead, afterBlockedWrite] = f.requests;
    assert.ok(before && outreach && afterRead && afterBlockedWrite);
    const outreachMessage = { role: 'user', content: [{ type: 'text', text: outreachText }] };
    assert.deepEqual(outreach.messages.at(-1), outreachMessage);
    const saved = readFileSync(main.ref, 'utf8').trimEnd().split(/\r?\n/).map(line => JSON.parse(line))
      .find(entry => entry.customType === 'miku-outreach-message');
    assert.equal(saved.content, outreachText);
    assert.equal(saved.display, false);
    assert.match(JSON.stringify(afterRead.messages), /READ_FIXTURE/);
    assert.match(JSON.stringify(afterBlockedWrite.messages), /这次只主动说一句，可以读取资料。/);
    assert.equal(existsSync(target), false);
    const resumed=await factory.open({...options,ref:main.ref});
    await resumed.run('可以，现在动手');
    const system = before.messages[0].content;
    assert.match(system,/## 工作[\s\S]*- read — [\s\S]*- edit — [\s\S]*## 陪伴[\s\S]*人格原文[\s\S]*自述原文/);
    assert.ok(!system.includes(ownTimePrompt));
    assert.ok(before.tools.some((t:{function:{name:string}})=>t.function.name==='bash'));
    for (const input of f.requests.slice(1)) {
      assert.equal(input.messages[0].content, system);
      assert.equal(JSON.stringify(input.tools), JSON.stringify(before.tools));
    }
    assert.deepEqual(f.requests[4]!.messages.find((m: unknown) => JSON.stringify(m) === JSON.stringify(outreachMessage)), outreachMessage);
    assert.equal(readFileSync(target, 'utf8'), 'allowed on ordinary input');
  } finally {await factory.close();await f.close();}
});

test('old read-only outreach transcripts recover prior or configured tools when reopened', async t => {
  for (const firstMessage of [true, false]) await t.test(firstMessage ? 'outreach began the history' : 'outreach removed recorded tools', async () => {
    const defaults = firstMessage ? ['read', 'write'] : ['read', 'write', 'edit'];
    const f = await fixture({ defaultTools: defaults });
    let factory = new PiFactory(f.config);
    const options = { id:'main', cwd:f.cwd, rolePrompt:'## 工作', personalContext:'日记', onEvent:()=>{} };
    try {
      const initial = await factory.open({ ...options, speakingFirst: firstMessage });
      await initial.run(firstMessage ? ownTimePrompt : '已有对话');
      if (!firstMessage) await (await factory.open({ ...options, ref:initial.ref, speakingFirst:true })).run(ownTimePrompt);
      await factory.close();

      // Reproduce the two JSONL shapes saved by Pi 1.5.2 before the fix.
      const records = readFileSync(initial.ref, 'utf8').trimEnd().split(/\r?\n/).map(line => JSON.parse(line));
      const firstSystem = records.find(entry => entry.message?.role === 'system');
      const markerIndex = records.findIndex(entry => entry.customType === 'miku-outreach-message');
      const marker = records[markerIndex];
      marker.customType = 'miku-outreach';
      marker.content = '[Miku 主动发言]';
      const declarations = firstSystem.message.toolsAdded;
      if (firstMessage) {
        firstSystem.message.toolsAdded = declarations.filter((tool: {name: string}) => tool.name === 'read');
      } else {
        const patch = { type:'message', id:'badc0ffe', parentId:marker.parentId, timestamp:marker.timestamp,
          message:{ role:'system', content:'', timestamp:Date.now(), toolsRemoved:declarations.filter((tool: {name: string}) => tool.name !== 'read') } };
        marker.parentId = patch.id;
        records.splice(markerIndex, 0, patch);
      }
      writeFileSync(initial.ref, records.map(entry => JSON.stringify(entry)).join('\n') + '\n');

      factory = new PiFactory(f.config);
      const resumed = await factory.open({ ...options, ref:initial.ref });
      await resumed.run('从这里继续');
      assert.equal(resumed.ref, initial.ref);
      const request = f.requests.at(-1)!;
      const restored = request.tools.map((tool: { function: { name: string } }) => tool.function.name);
      assert.deepEqual(new Set(restored), new Set(defaults));
      assert.ok(request.messages.some((m: {role: string; content: {text: string}[]}) =>
        m.role === 'user' && m.content[0]?.text === '[Miku 主动发言]'));
    } finally { await factory.close(); await f.close(); }
  });
});

test('a user message during a proactive reply runs separately even when the reply fails', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir:tmp.root, companionPrompt:'persona', personalMemory:true, factory });
  const id = work.companionId;
  try {
    for (const fails of [false, true]) {
      const outreach = work.submit(id, ownTimePrompt, 'review');
      await until(() => factory.pending.has(id));
      const words = fails ? '搭话失败后照常处理' : '用户正常回复';
      const reply = await work.send(id, words);
      assert.equal(reply.delivery, 'queued');
      assert.notEqual(reply.runId, outreach.id);
      assert.deepEqual(work.getRun(outreach.id).directives, []);
      assert.deepEqual(factory.steering, []);
      if (fails) factory.pending.get(id)!.reject(new Error('fixture outreach failed'));
      else factory.finish(id, '主动开口');
      await until(() => factory.inputs.at(-1)?.text === words);
      assert.equal(factory.opened.at(-1)?.speakingFirst, false);
      assert.equal(work.getRun(outreach.id).status, fails ? 'failed' : 'returned');
      assert.equal(work.getRun(reply.runId).source, 'user');
      factory.finish(id, '普通回复');
      await work.wait(id);
      assert.equal(work.getRun(reply.runId).status, 'returned');
    }
  } finally { await work.close(); tmp.cleanup(); }
});

test('the companion can edit its self description and write a monthly note with native Pi tools', async () => {
  let step=0;
  const f=await fixture({},(_input,response)=>{
    if (++step===1) return answer(response,{name:'edit',args:{path:page,edits:[{oldText:'旧句',newText:'新句'}]}});
    if (step===2) return answer(response,{name:'write',args:{path:month,content:'今天的雨声。'}});
    answer(response,'收到。');
  });
  const dir=join(f.config.dataDir,'memory'), page=join(dir,'我.md'), month=join(dir,'笔记','2026-11.md');
  const factory=new PiFactory(f.config);
  try {
    mkdirSync(dir); writeFileSync(page,'旧句');
    const main=await factory.open({id:'main',cwd:f.cwd,personalContext:'旧句',onEvent:()=>{}});
    await main.run('把自述中的旧句改掉，把今天的雨声记到月笔记里。');
    assert.equal(readFileSync(page,'utf8'),'新句');
    assert.equal(readFileSync(month,'utf8'),'今天的雨声。');
  } finally {await factory.close();await f.close();}
});
