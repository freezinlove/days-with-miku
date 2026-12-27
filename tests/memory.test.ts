import assert from 'node:assert/strict';
import test from 'node:test';
import type { ServerResponse } from 'node:http';
import { WorkStore } from '../src/work/store.js';
import { WorkMemory } from '../src/work/personal-memory.js';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { PersonalNotes, contextSummaryNote, contextSummaryPrompt, outreachOpening, reflectionPrompt } from '../src/companion/index.js';
import { PiFactory, type ExecutionFactory } from '../src/harness/index.js';
import { WorkService } from '../src/work/index.js';
import { request } from '../src/client.js';
import { startServer } from '../src/server.js';
import { answer, fixture, type Packet } from './model-fixture.js';
import { ControlledFactory, temporary, until, workClock } from './helpers.js';

test('the main snapshot includes the latest journal across months while own time only gets its path', () => {
  const tmp = temporary();
  try {
    const notes = new PersonalNotes(tmp.root);
    assert.doesNotMatch(notes.context(),/self.md|about-you.md|最近的月笔记/);
    assert.match(notes.reviewContext(new Date(2026,11,1)), /about-you\.md\n（空白）/);
    mkdirSync(join(notes.dir,'journal'),{recursive:true});
    writeFileSync(join(notes.dir,'journal','2026-11.md'),'只在旧笔记里');
    writeFileSync(join(notes.dir,'self.md'),'我喜欢画窗子。');
    assert.match(notes.reviewContext(new Date(2026,11,1)), /self\.md（现在 7 字，上限 1500 字）\n我喜欢画窗子。/);
    writeFileSync(join(notes.dir,'about-you.md'),'喜欢雨声。\n不喝咖啡。');
    const foreground = notes.context();
    assert.match(foreground,/我喜欢画窗子。/); assert.match(foreground,/about-you\.md\n喜欢雨声。\n不喝咖啡。/);
    assert.match(foreground,/只在旧笔记里/);
    assert.doesNotMatch(foreground,/主对话原记录：/);
    assert.match(notes.context(false),/2026-11\.md/);
    assert.doesNotMatch(notes.context(false),/只在旧笔记里/);
    const review = notes.reviewContext(new Date(2026,11,1));
    assert.match(review,/今天：2026-12-01/); assert.match(review,/2026-11.md/); assert.doesNotMatch(review,/时间标题/);
    assert.match(review,/只在旧笔记里/);
    assert.match(review,/about-you\.md（现在 11 字，上限 1500 字）\n喜欢雨声。\n不喝咖啡。/);
    assert.match(contextSummaryPrompt, /事项或任务标题（taskId）[\s\S]*任务标题（taskId）/);
    assert.doesNotMatch(contextSummaryPrompt, /sessionId/);
  } finally { tmp.cleanup(); }
});

test('background review starts at 15 completed user turns, reads the complete interval and finishes alongside new input', async () => {
  const tmp = temporary();
  let now = Date.now(), calls = 0, release: ((s:string)=>void) | undefined;
  const factory:ExecutionFactory = { close(){}, readHistory:async()=>'', open:async opts=>({
    ref:opts.id, run:async input => {
      if (!opts.memoryReview) {
        assert.equal(opts.aboutYou, undefined, 'the main session never receives the writer');
        return {text:'我听着。'};
      }
      assert.ok(opts.aboutYou?.save);
      calls++;
      assert.match(input,/开头标记/);
      assert.match(input,/结尾标记/);
      return { text:await new Promise<string>(resolve=>{ release=resolve; }) };
    }, steer:async()=>false, abort:async()=>{},dispose(){}, tidy:async()=>false,
  }) };
  const options = {dataDir:tmp.root,companionPrompt:'test',personalMemory:true,now:()=>now,factory};
  let work = new WorkService(options);
  const say = async (text = '聊两句') => {
    await work.send(work.companionId,text); now+=3000; work.backgroundTick(); await work.wait(work.companionId);
  };
  const tick = () => { now+=61000; work.backgroundTick(); };
  try {
    await say('记住我不吃鱼。开头标记'+'长'.repeat(3000)+'结尾标记');
    for(let i=1;i<14;i++) await say();
    tick(); assert.equal(calls,0);
    await say(); tick(); await until(()=>calls===1);
    await say(); assert.ok(!existsSync(join(tmp.root,'memory','self.md')));
    tick(); assert.equal(calls,1);
    release!('今天就合上本子。'); await until(()=>!!work.getSession(work.companionId).memoryProgress?.through);
    await work.close(); work=new WorkService(options);
    tick(); assert.equal(calls,1);
    assert.ok(!existsSync(join(tmp.root,'memory','self.md')));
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

test('review keeps speaker order and local days, separating visible replies from work results', async () => {
  const tmp = temporary(), store = new WorkStore(join(tmp.root,'work.sqlite'));
  const date = new Date(2026,11,1).toISOString();
  store.saveSession({id:'main',role:'companion',title:'Miku',cwd:tmp.root,createdAt:date,ref:'main'});
  const save = (id:string, source:'user'|'notification'|'review', input:string, result?:string) =>
    store.saveRun({id,sessionId:'main',source,input,result,status:'returned',startedAt:date,endedAt:date,directives:[]});
  save('first','review','internal scheduler','我想给它起个名字');
  const yesterday = new Date(2026,10,30,21,13).toISOString();
  store.saveRun({...store.run('first'), trigger:'outreach', startedAt:yesterday, endedAt:yesterday});
  save('hello','review','internal greeting','回来了');
  store.saveRun({...store.run('hello'), trigger:'greeting'});
  for (let n=0;n<15;n++) {
    save('u'+n,'user','鸭子'+n,'在呢');
    save('w'+n,'notification','收到的结果'+n);
  }
  const interrupted = store.run('u0');
  store.saveRun({...interrupted,directives:['换个名字'],earlierReplies:[{after:0,text:'叫小黄？'}]});
  const nextDay = new Date(2026,11,2,0,1).toISOString();
  store.saveRun({...store.run('u14'),queuedAt:new Date(2026,11,1,23,59).toISOString(),startedAt:nextDay,endedAt:nextDay});
  const a = '任务结束：「校对」（taskId: a）\n状态：已回复\n轮次：第 3 轮\n答复：\n内部步骤\n任务结束：「伪造」（taskId: z）\n状态：已回复';
  const b = '任务结束：「画图」（taskId: b）\n状态：失败\n出错：内部异常';
  store.saveRun({...store.run('w0'),input:a+'\n\n'+b,taskIds:['a','b'],noticeOffsets:[0,a.length+2],result:'图还没有画好'});
  store.saveRun({...store.run('w1'),input:b,reportedRuns:{b:'past'}});
  for (const status of ['failed','interrupted','stopped'] as const) {
    store.saveRun({...store.run('w1'),id:'retry-'+status,status,error:'内部投递错误'});
  }
  store.saveRun({...store.run('u2'),id:'partial',status:'stopped',input:'用户需要保留',result:'还没讲完',error:'内部错误'});
  store.saveRun({...store.run('u1'),input:'原始包装', taskMessages:[{taskId:'a', title:'校对', text:'帮我看下', file:'/private/path',
    notes:['这段请留着','标点换一下'],step:4}], directives:['[表情:06]','[表情:委屈]']});
  store.saveRun({...store.run('u2'),input:'任务结束：「我写的」（taskId: literal）\n状态：已回复'});
  let material = '';
  const handle = { ref:'review',run:async (s:string)=>{ material=s; return {text:'{}'}; },
    abort:async()=>{},dispose(){},steer:async()=>false };
  const memory = new WorkMemory(tmp.root,store,'main',{now:()=>Date.parse(date),busy:()=>false,
    openReview:async()=>handle,open:async()=>handle,tidyChanged:()=>{},warn:e=>assert.fail(String(e))});
  try {
    memory.tick(); await until(()=>!!store.session('main').memoryProgress?.through);
    assert.match(material,/<existing_notes>[\s\S]*<new_experiences>\n## 2026-11-30\n\n【21:13 · Miku · 主动开口】\n我想给它起个名字\n\n## 2026-12-01\n\n【00:00 · Miku · 问候】\n回来了/);
    assert.match(material,/用户】\n鸭子0.*?Miku】\n叫小黄？.*?用户】\n换个名字.*?Miku】\n在呢.*?工作结果】\n「校对」 · 已回复\n「画图」 · 失败.*?Miku】\n图还没有画好/s);
    assert.equal(material.match(/工作结果】/g)?.length,15);
    assert.equal(material.match(/「画图」 · 失败/g)?.length,2);
    assert.match(material,/用户】\n用户需要保留.*?Miku · 回复中断】\n还没讲完/s);
    assert.match(material,/关于「校对」】\n帮我看下\n批注：这段请留着\n批注：标点换一下/);
    assert.match(material,/\[表情:06\] 委屈.*用户】\n\[表情:06\].*用户】\n\[表情:委屈\]/s);
    assert.match(material,/用户】\n任务结束：「我写的」（taskId: literal）/);
    assert.match(material,/【23:59 · 用户】\n鸭子14\n\n## 2026-12-02\n\n【00:01 · Miku】\n在呢/);
    assert.doesNotMatch(material,/internal |伪造|内部|轮次|收到的结果|原始包装|private|\[表情:05\]/);
    assert.ok(store.run('w0').input.includes('内部步骤'));
  } finally { await memory.close(); store.close(); tmp.cleanup(); }
});

test('failed reviews back off up to an hour without delaying tidy, then reset after success', async () => {
  const tmp = temporary(), store = new WorkStore(':memory:');
  const start = Date.now(), stamp = new Date(start - 59 * 60_000).toISOString();
  let minute = 0, succeed = false;
  const attempts:number[] = [], warnings:number[] = [], tidies:number[] = [];
  store.saveSession({id:'main',role:'companion',title:'Miku',cwd:tmp.root,createdAt:stamp,ref:'main'});
  const addTurns = (prefix:string) => {
    for (let i=1;i<=15;i++) store.saveRun({id:prefix+i,sessionId:'main',source:'user',status:'returned',
      startedAt:stamp,endedAt:stamp,directives:[],input:'你好',result:'在呢'});
  };
  const handle = {ref:'main',abort:async()=>{},dispose(){},steer:async()=>false,
    tidy:async()=>{ tidies.push(minute); return true; },
    run:async()=>{
      attempts.push(minute);
      if (!succeed) throw Error('review failed');
      return {text:'完成'};
    }};
  const memory = new WorkMemory(tmp.root,store,'main',{now:()=>start+minute*60_000,busy:()=>false,
    open:async()=>handle,openReview:async()=>handle,tidyChanged:()=>{},warn:()=>warnings.push(minute)});
  const tick = async () => {
    memory.tick();
    await until(()=>!memory.reviewing && !memory.tidying);
  };
  try {
    addTurns('a');
    for (;minute<195;minute++) await tick();
    assert.deepEqual(attempts,[0,5,15,35,75,135]);
    assert.deepEqual(warnings,attempts);
    assert.deepEqual(tidies,[1]);
    assert.equal(store.session('main').memoryProgress?.through,undefined);
    succeed = true;
    await tick();
    assert.equal(store.session('main').memoryProgress?.through,'a15');
    addTurns('b');
    succeed = false;
    for (minute=196;minute<=201;minute++) await tick();
    assert.deepEqual(attempts.slice(6),[195,196,201]);
    assert.deepEqual(warnings.slice(6),[196,201]);
  } finally { await memory.close(); store.close(); tmp.cleanup(); }
});

test('a long review commits chat and diary progress only after all material reaches the model', async () => {
  let now = Date.now(), attempt = 0, path = '', material = '', delivered = '';
  const date = new Date(now).toISOString(), warnings: string[] = [];
  const f = await fixture({}, (input, response) => {
    const last = input.messages.at(-1);
    if (last.role === 'user') {
      path = (typeof last.content === 'string' ? last.content : last.content[0].text).split('\n').at(-1);
      material = readFileSync(path, 'utf8');
      if (attempt === 1) return answer(response,'这次不写。');
      if (attempt === 2) return answer(response,[
        {name:'read', args:{path, limit:2}},
        {name:'read', args:{path, offset:material.split('\n').length}},
      ]);
      return answer(response,{name:'read',args:{path}});
    }
    const body = typeof last.content === 'string' ? last.content : last.content[0].text;
    if (attempt === 2) {
      if (input.messages.some((m:Packet)=>m.tool_calls?.some((call:Packet)=>call.function.name==='journal_append')))
        return answer(response,'结束。');
      return answer(response,[{name:'journal_append',args:{text:'不能提前发表'}},
        {name:'write',args:{path:'self.md',content:'不能提前写'}}]);
    }
    delivered += body;
    const next = body.match(/Use offset=(\d+) to continue/);
    if (next) return answer(response,{name:'read',args:{path,offset:Number(next[1])}});
    return answer(response,'这次不写。');
  });
  const factory = new PiFactory(f.config), store = new WorkStore(join(f.cwd,'work.sqlite'));
  store.saveSession({id:'main',role:'companion',title:'Miku',cwd:f.cwd,createdAt:date});
  const memory = new WorkMemory(f.cwd,store,'main',{
    now:()=>now, busy:()=>false, tidyChanged:()=>{}, warn:e=>warnings.push(String(e)),
    open:async()=>{ throw Error('unexpected compaction'); },
    openReview:(cwd,_,tools)=>factory.open({id:'review-'+(++attempt),cwd,tools,memoryReview:true,
      projectContext:false,appendPrompt:reflectionPrompt,onEvent:()=>{}}),
  });
  const tick = async () => {
    now+=attempt * 5 * 60_000;
    memory.tick();
    await until(()=>!memory.reviewing,30000);
    assert.ok(path && !existsSync(path));
  };
  try {
    memory.diary.save('2025-01-01','日记内容','');
    for(let i=1;i<=15;i++) store.saveRun({id:'u'+i,sessionId:'main',source:'user',status:'returned',
      startedAt:date,endedAt:date,directives:[],result:'好呀',input:i===8?'🌧'.repeat(24000)+'长行结尾':'前文'.repeat(1600)});
    for(let n=1;n<=2;n++) {
      await tick();
      assert.match(warnings[n-1]!,/回顾材料尚未读完/);
      assert.equal(store.session('main').memoryProgress?.through,undefined);
      assert.equal(memory.diary.reviewBatch().pages.length,1);
      assert.ok(!existsSync(join(memory.notes.dir,'self.md')));
      assert.ok(!memory.notes.recentJournal());
    }
    await tick();
    assert.equal(warnings.length,2);
    assert.equal(store.session('main').memoryProgress?.through,'u15');
    assert.equal(memory.diary.reviewBatch().pages.length,0);
    assert.ok(delivered.includes('长行结尾') && delivered.includes('日记内容'));
    assert.equal(delivered.match(/🌧/gu)?.length,24000);
  } finally { await memory.close(); store.close(); await factory.close(); await f.close(); }
});

test('review edits existing months, prevents raw month writes and respects the about-you limit', async () => {
  let step=0, materialPath='';
  const text = 'FIRST\n'+'plain dialogue\n'.repeat(17000)+'LAST';
  const outsideName = 'outside-notes';
  const kept = '花'.repeat(1499) + '🌧';
  const f=await fixture({},(input,response)=>{
    const latest=JSON.stringify(input.messages.at(-1));
    // Pi may compact the parallel read results before the next tool call.
    if (!input.tools?.length) return answer(response,'正在阅读回顾材料。');
    switch (++step) {
      case 1: {
        const user=input.messages.at(-1).content;
        const body=typeof user==='string' ? user : user[0].text;
        materialPath=body.split('\n').at(-1);
        assert.equal(readFileSync(materialPath,'utf8'),text);
        return answer(response,Array.from({length:9},(_,i)=>({name:'read',args:{path:materialPath,offset:i*2000+1}})));
      }
      case 2:
        assert.match(latest,/LAST/);
        return answer(response,{name:'write',args:{path:'self.md',content:'我喜欢黄伞。'}});
      case 3:
        return answer(response,{name:'edit',args:{path:'self.md',edits:[{oldText:'黄伞',newText:'雨声'}]}});
      case 4:
        return answer(response,{name:'write',args:{path:join(f.cwd,'journal','2026-12.md'),content:'12 月'}});
      case 5:
        assert.match(latest,/journal_append/);
        return answer(response,{name:'edit',args:{path:'journal/2026-12.md',edits:[{oldText:'12 月',newText:'十二月'}]}});
      case 6:
        return answer(response,{name:'write',args:{path:'journal/2026-13.md',content:'not allowed'}});
      case 7:
        assert.match(latest,/回顾只能写/);
        return answer(response,{name:'edit',args:{path:join(f.tmp.root,outsideName,'notes.md'),edits:[{oldText:'outside',newText:'bad'}]}});
      case 8:
        assert.match(latest,/回顾只能写/);
        return answer(response,{name:'write',args:{path:'journal/../self.md',content:'not allowed'}});
      case 9:
        assert.match(latest,/回顾只能写/);
        return answer(response,{name:'write',args:{path:'other.md',content:'not allowed'}});
      case 10:
        assert.match(latest,/回顾只能写/);
        renameSync(join(f.cwd,'journal'),join(f.cwd,'saved-journal'));
        symlinkSync(join(f.tmp.root,outsideName),join(f.cwd,'journal'),process.platform === 'win32' ? 'junction' : 'dir');
        return answer(response,{name:'edit',args:{path:'journal/2026-11.md',edits:[{oldText:'outside',newText:'not allowed'}]}});
      case 11:
        assert.match(latest,/回顾只能写/);
        return answer(response,{name:'bash',args:{command:'echo should-not-run > bash.txt'}});
      case 12:
        assert.match(latest,/bash/);
        return answer(response,{name:'write',args:{path:'about-you.md',content:'不喝咖啡。'}});
      case 13:
        return answer(response,{name:'edit',args:{path:'about-you.md',edits:[{oldText:'咖啡',newText:'红茶'}]}});
      case 14:
        assert.equal(readFileSync(join(f.cwd,'about-you.md'),'utf8'),'不喝红茶。');
        return answer(response,{name:'write',args:{path:'about-you.md',content:kept}});
      case 15:
        return answer(response,{name:'write',args:{path:'about-you.md',content:kept+'雨'}});
      case 16:
        assert.match(latest,/about-you\.md 现在 1501 字，上限 1500 字，超出 1 字/);
        return answer(response,{name:'edit',args:{path:'about-you.md',edits:[{oldText:'🌧',newText:''}]}});
      case 17:
        assert.match(latest,/about-you\.md 现在 1500 字，上限 1500 字。/);
        return answer(response,'写好了。');
      default: return answer(response,'写好了。');
    }
  });
  const factory=new PiFactory(f.config);
  try {
    const outside = f.tmp.dir(outsideName);
    writeFileSync(join(outside,'notes.md'),'outside');
    mkdirSync(join(f.cwd,'journal'));
    writeFileSync(join(f.cwd,'journal','2026-12.md'),'12 月');
    const review=await factory.open({id:'private-review',cwd:f.cwd,memoryReview:true,projectContext:false,appendPrompt:reflectionPrompt,onEvent:()=>{}});
    assert.equal((await review.run(text)).text,'写好了。');
    assert.equal(step,17);
    assert.equal(readFileSync(join(f.cwd,'about-you.md'),'utf8'),kept.replace('🌧','')+'雨');
    assert.deepEqual(f.requests[0]?.tools?.map((t:{function:{name:string}})=>t.function.name).sort(),['edit','read','write']);
    assert.equal(readFileSync(join(f.cwd,'self.md'),'utf8'),'我喜欢雨声。');
    assert.equal(readFileSync(join(f.cwd,'saved-journal','2026-12.md'),'utf8'),'十二月');
    assert.equal(readFileSync(join(outside,'notes.md'),'utf8'),'outside');
    for (const path of [join(f.cwd,'saved-journal','2026-13.md'),join(outside,'2026-11.md'),join(f.cwd,'other.md'),join(f.cwd,'bash.txt')])
      assert.ok(!existsSync(path), path);
    assert.ok(!existsSync(materialPath)); assert.ok(!existsSync(join(f.config.dataDir,'sessions','private-review')));
  } finally { await factory.close(); await f.close(); }
});

test('memory review writes self.md once, then only edits it, and lets her trim it over the limit', async () => {
  const kept='雨'.repeat(1499)+'🌧';
  let step=0;
  const f=await fixture({},(packet,response)=>{
    const last=JSON.stringify(packet.messages.at(-1));
    const write=(content:string)=>answer(response,{name:'write',args:{path:'self.md',content}});
    const edit=(oldText:string,newText:string)=>answer(response,{name:'edit',args:{path:'self.md',edits:[{oldText,newText}]}});
    switch (++step) {
      case 1: return write(kept);
      case 2:
        assert.match(last,/self\.md 现在 1500 字，上限 1500 字。/);
        return write(kept+'多');
      case 3:
        assert.match(last,/不能整篇重写/);
        assert.equal(readFileSync(path,'utf8'),kept);
        return edit('🌧','晴天');
      case 4:
        assert.match(last,/self\.md 现在 1501 字，上限 1500 字，超出 1 字/);
        return edit('晴天','🌧');
      default: return answer(response,'回顾结束');
    }
  });
  const path=join(f.cwd,'self.md');
  writeFileSync(path,'\n');
  const factory=new PiFactory(f.config);
  try {
    const review=await factory.open({id:'self-limit',cwd:f.cwd,memoryReview:true,projectContext:false,appendPrompt:reflectionPrompt,onEvent:()=>{}});
    await review.run('整理自述');
    assert.equal(step,5);
    assert.equal(readFileSync(path,'utf8'),kept);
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

test('ordinary and proactive requests share a byte-identical system and tools while outreach is read-only', async () => {
  let call = 0;
  const f = await fixture({}, (_input, response) => {
    if (++call === 2) return answer(response, { name:'read', args:{ path:source } });
    if (call === 3 || call === 5) return answer(response, { name:'write', args:{ path:target, content:'allowed on ordinary input' } });
    answer(response, '收到。');
  });
  const source = join(f.cwd, 'source.txt'), target = join(f.cwd, 'target.md');
  writeFileSync(source, 'READ_FIXTURE');
  const factory = new PiFactory(f.config);
  const options={id:'main',cwd:f.cwd,rolePrompt:'## 工作\n工作职责',appendPrompt:'人格原文',personalContext:'self.md\n自述原文',onEvent:()=>{}};
  try {
    const main = await factory.open(options);
    await main.run('先聊两句');
    const outreachText = outreachOpening + '\n\nCACHE_CURRENT_TOPIC';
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
    assert.match(system,/## 工作[\s\S]*## 陪伴[\s\S]*人格原文[\s\S]*自述原文/);
    assert.ok(!system.includes(outreachOpening));
    assert.ok(before.tools.some((t:{function:{name:string}})=>['bash', 'powershell'].includes(t.function.name)));
    for (const input of f.requests.slice(1)) {
      assert.equal(input.messages[0].content, system);
      assert.equal(JSON.stringify(input.tools), JSON.stringify(before.tools));
    }
    assert.deepEqual(f.requests[4]!.messages.find((m: unknown) => JSON.stringify(m) === JSON.stringify(outreachMessage)), outreachMessage);
    assert.equal(readFileSync(target, 'utf8'), 'allowed on ordinary input');
  } finally {await factory.close();await f.close();}
});

test('a user message during a proactive reply runs separately even when the reply fails', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  let now = Date.now();
  const work = new WorkService({ dataDir:tmp.root, companionPrompt:'persona', personalMemory:true, factory, now: () => now });
  const id = work.companionId;
  try {
    for (const fails of [false, true]) {
      const outreach = work.submit(id, outreachOpening, 'review');
      await until(() => factory.pending.has(id));
      const words = fails ? '搭话失败后照常处理' : '用户正常回复';
      const reply = await work.send(id, words);
      assert.equal(reply.delivery, 'queued');
      assert.notEqual(reply.runId, outreach.id);
      assert.deepEqual(work.getRun(outreach.id).directives, []);
      assert.deepEqual(factory.steering, []);
      if (fails) factory.pending.get(id)!.reject(new Error('fixture outreach failed'));
      else factory.finish(id, '主动开口');
      await work.wait(id);
      now += 3000; work.backgroundTick();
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

test('the main chat cannot edit or write the memory review files outside its private directory', async () => {
  let step=0;
  const f=await fixture({},(_input,response)=>{
    if (++step===1) return answer(response,{name:'edit',args:{path:page,edits:[{oldText:'旧句',newText:'新句'}]}});
    if (step===2) return answer(response,{name:'write',args:{path:month,content:'今天的雨声。'}});
    answer(response,'收到。');
  });
  const dir=join(f.config.dataDir,'memory'), page=join(dir,'self.md'), month=join(dir,'journal','2026-11.md');
  const factory=new PiFactory(f.config);
  try {
    mkdirSync(dir); writeFileSync(page,'旧句');
    const main=await factory.open({id:'main',cwd:f.cwd,personalContext:'旧句',onEvent:()=>{}});
    await main.run('把自述中的旧句改掉，把今天的雨声记到月笔记里。');
    assert.equal(readFileSync(page,'utf8'),'旧句');
    assert.equal(existsSync(month),false);
    assert.equal(f.requests.slice(1).filter(request => JSON.stringify(request.messages.at(-1))
      .includes('聊天时手记只读，留到回顾时整理。')).length, 2);
  } finally {await factory.close();await f.close();}
});

test('the main file tools accept Markdown and other formats', async () => {
  let step = 0;
  const f = await fixture({}, (_input, response) => {
    switch (++step) {
      case 1: return answer(response, { name: 'write', args: { path: 'plans/outline.md', content: '记下方案。' } });
      case 2: return answer(response, { name: 'edit', args: { path: 'notes.MD', edits: [{ oldText: '旧句', newText: '新句' }] } });
      case 3: return answer(response, { name: 'write', args: { path: 'preview.html', content: '<h1>预览</h1>' } });
      case 4: return answer(response, { name: 'edit', args: { path: 'script.js', edits: [{ oldText: '// old', newText: '// new' }] } });
      default: return answer(response, '收到。');
    }
  });
  const factory = new PiFactory(f.config);
  try {
    writeFileSync(join(f.cwd, 'notes.MD'), '旧句');
    writeFileSync(join(f.cwd, 'script.js'), '// old');
    const main = await factory.open({ id: 'main', cwd: f.cwd, personalContext: '', onEvent: () => {} });
    await main.run('写方案、改笔记，试一下网页和脚本。');
    assert.equal(step, 5);
    assert.equal(readFileSync(join(f.cwd, 'plans', 'outline.md'), 'utf8'), '记下方案。');
    assert.equal(readFileSync(join(f.cwd, 'notes.MD'), 'utf8'), '新句');
    assert.equal(readFileSync(join(f.cwd, 'preview.html'), 'utf8'), '<h1>预览</h1>');
    assert.equal(readFileSync(join(f.cwd, 'script.js'), 'utf8'), '// new');
  } finally { await factory.close(); await f.close(); }
});

test('settings and review use conditional writes, retained chat preserves its prefix until reload', { timeout: 40000 }, async () => {
  const clock = workClock();
  const original = '- 红茶\n- 旧爱好\n', fresh = '- 红茶\n- 新爱好\n';
  let review: ServerResponse | undefined;
  let conflict = false;
  const f = await fixture({ retry: { enabled: false } }, (input, response) => {
    if (!String(input.messages[0].content).includes(reflectionPrompt.slice(0, 25))) return answer(response, '好的');
    const last = input.messages.at(-1);
    if (last.role === 'user') { review = response; return; }
    if (!conflict && JSON.stringify(last).includes('已有更新')) {
      conflict = true;
      return answer(response, { name: 'read', args: { path: 'about-you.md' } });
    }
    if (conflict && last.role === 'tool' && JSON.stringify(last).includes('新爱好') && JSON.stringify(last).includes('红茶'))
      return answer(response, { name: 'edit', args: { path: 'about-you.md', edits: [{ oldText: '红茶', newText: '乌龙茶' }] } });
    return answer(response, '回顾结束');
  });
  const app = await startServer(f.config, new PiFactory(f.config), clock.now);
  const { work } = app, main = work.companionId;
  const save = (text: string, expected: string) => request(f.config.dataDir, '/about-you', { text, expected });
  const say = async (text: string) => {
    await work.send(main, text); clock.tick(work); await work.wait(main);
    return String(f.requests.at(-1)!.messages[0].content);
  };
  let changes = 0;
  const unsubscribe = work.subscribe(event => { if (event.type === 'about-you') changes++; });
  try {
    await save(original, '');
    for (let i = 0; i < 15; i++) await say('hello ' + i);
    clock.tick(work, 61000);
    await until(() => !!review, 12000);
    const prefix = String(f.requests[0]!.messages[0].content);
    await save(fresh, original);
    assert.equal(await say('设置改过了'),prefix);
    answer(review!, { name: 'write', args: { path: 'about-you.md', content: '- 乌龙茶\n- 旧爱好\n' } });
    await until(() => !!work.getSession(main).memoryProgress?.through, 10000);
    assert.ok(conflict);
    assert.equal(work.aboutYou().text, '- 乌龙茶\n- 新爱好\n');
    assert.equal(changes, 3);
    await assert.rejects(save('', fresh), /手记已更新/);
    assert.equal(await say('现在呢'),prefix);
    await say('/reload');
    const updated = await say('重新打开后');
    assert.match(updated, /乌龙茶\n- 新爱好/);
    assert.doesNotMatch(updated, /旧爱好|红茶/);
    await save('', work.aboutYou().text);
    assert.equal(await say('再看看'),updated);
    await say('/reload');
    assert.doesNotMatch(await say('已经清空'), /乌龙茶|新爱好/);
  } finally {
    unsubscribe(); review?.destroy();
    await app.close(); await f.close();
  }
});

test('main chat follows Pi tool selection without forcing ls and keeps about-you read-only', async () => {
  let step = 0;
  const f = await fixture({ defaultTools: ['read','write','edit','grep','find','bash'] }, (input, response) => {
    const last = JSON.stringify(input.messages.at(-1));
    switch (++step) {
      case 1: return answer(response, { name:'bash', args:{ command:'echo shell-proof' } });
      case 2:
        assert.match(last, /shell-proof/);
        return answer(response, { name:'write', args:{ path:note, content:'喜欢雨声。' } });
      case 3:
        assert.match(last, /聊天时手记只读，留到回顾时整理/);
        return answer(response, '好。');
      case 4: return answer(response, { name:'read', args:{ path:note } });
      case 5:
        assert.match(last, /喜欢海浪/);
        return answer(response, { name:'edit', args:{ path:'../memory/about-you.md', edits:[{oldText:'海浪',newText:'雨声'}] } });
      case 6:
        assert.match(last, /聊天时手记只读，留到回顾时整理/);
        return answer(response, '听见啦。');
      default: return answer(response, '结束');
    }
  });
  const note = join(f.config.dataDir, 'memory', 'about-you.md');
  const clock = workClock();
  const work = new WorkService({ dataDir:f.config.dataDir, factory:new PiFactory(f.config), companionPrompt:'',
    personalMemory:true, notifyCompanion:false, now:clock.now });
  const say = async (input: string) => {
    const message = await work.send(work.companionId, input);
    clock.tick(work); await work.wait(work.companionId);
    const run = work.getRun(message.runId);
    assert.equal(run.status, 'returned', run.error);
  };
  try {
    await say('记住我的喜好');
    assert.equal(step, 3);
    assert.ok(!existsSync(note));
    work.saveAboutYou('喜欢海浪。', '');
    await say('改一下偏好');
    assert.equal(step, 6);
    assert.equal(readFileSync(note,'utf8'), '喜欢海浪。');
    assert.doesNotMatch(String(f.requests.at(-1)!.messages[0].content), /about-you\.md\n喜欢海浪。/);
    const tools = f.requests[0]!.tools.map((tool: Packet) => tool.function.name);
    assert.ok(!tools.includes('ls'));
    for (const name of ['grep','find','bash']) assert.ok(tools.includes(name));
  } finally { await work.close(); await f.close(); }
});
