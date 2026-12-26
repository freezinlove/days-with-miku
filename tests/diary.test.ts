import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {PiFactory} from '../src/harness/index.js';
import {answer,fixture} from './model-fixture.js';
import {join} from 'node:path';
import {existsSync,mkdirSync,readFileSync,statSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {setImmediate} from 'node:timers/promises';
import {Diary} from '../src/work/diary.js';
import {diaryMaterial,PersonalNotes} from '../src/companion/index.js';
import {journalExcerpt} from '../src/companion/journal.js';
import {WorkStore} from '../src/work/store.js';
import {WorkService} from '../src/work/index.js';
import {startServer} from '../src/server.js';
import {loadConfig} from '../src/config.js';
import {request} from '../src/client.js';
import type {DiaryPage} from '../src/protocol.js';
import {ControlledFactory,temporary,until} from './helpers.js';

test('monthly journal uses the local write date, preserves old entries and groups legacy hours',()=>{
  const tmp=temporary(), store=new WorkStore(':memory:');
  let now=new Date(2026,10,30,23,55).getTime();
  const dir=tmp.dir('memory'), diary=new Diary(dir,store,()=>now,()=>{});
  const publish=(text:string)=>{
    const batch=diary.reviewBatch();
    batch.append(text);
    batch.finish();
  };
  try {
    assert.equal(diary.page('2026-11-30','miku').text,'');
    assert.ok(!existsSync(join(dir,'journal')));
    assert.throws(()=>diary.append('## 2020-01-01\nfake'));
    publish('第一段。');
    publish('同一小时。');
    const path=join(dir,'journal','2026-11.md');
    assert.equal(readFileSync(path,'utf8'),'# 2026-11\n\n## 2026-11-30\n\n第一段。\n\n同一小时。\n');
    now+=600000; publish('新月份。'); now+=86400000; publish('第二天。');
    assert.equal(diary.page('2026-12-01','miku').text,'新月份。');
    assert.equal(diary.page('2026-12-02','miku').text,'第二天。');
    const old='# 2026-11\r\n\r\n## 写于 2026-11-19 08 时\r\n\r\n甲\r\n## 写于 2026-11-19 08 时\r\n乙\r\n## 写于 2026-11-20 23 时\r\n丙';
    writeFileSync(path,old);
    assert.equal(diary.page('2026-11-19','miku').text,'甲\n\n乙');
    assert.equal(readFileSync(path,'utf8'),old);
    symlinkSync(tmp.dir('elsewhere'),join(dir,'diary'),process.platform==='win32'?'junction':'dir');
    assert.throws(()=>diary.save('2026-12-01','内容',''),/链接/);
  } finally { store.close();tmp.cleanup(); }
});

test('an interrupted digest-only review recognises a previous month entry, but not a comment',()=>{
  const tmp=temporary(), store=new WorkStore(':memory:'), dir=tmp.dir('memory');
  let now=new Date(2026,10,30,23,59).getTime();
  const open=()=>new Diary(dir,store,()=>now,()=>{});
  try {
    const diary=open(), date='2026-11-30';
    diary.append('之前的一篇');
    diary.reviewBatch().finish();
    diary.append('第一行\r\n第二行');
    const path=join(dir,'journal','2026-11.md');
    const before=readFileSync(path,'utf8').replaceAll('\n','\r\n');
    writeFileSync(path,before);
    const old=store.life<string[]>('diary-published')!.filter(key=>key!=='journal');
    store.saveLife('diary-published',old);
    now+=120000;
    const retry=open().reviewBatch();
    assert.equal(retry.append('换种说法'),false);
    assert.equal(readFileSync(path,'utf8'),before);
    assert.equal(existsSync(join(dir,'journal','2026-12.md')),false);
    retry.finish();
    open().reviewBatch().comment({date,diary:'miku',text:'第一行\n第二行'});
    assert.equal(open().reviewBatch().append('新一批可以写'),true);
    assert.equal(open().page('2026-12-01','miku').text,'新一批可以写');
  } finally {store.close();tmp.cleanup();}
});

test('Miku keeps line breaks within an entry and reserves a blank line for separate reviews',()=>{
  const tmp=temporary(), store=new WorkStore(':memory:');
  const date='2026-12-14', now=()=>new Date(2026,11,14,9).getTime();
  const dir=tmp.dir('memory'), diary=new Diary(dir,store,now,()=>{});
  try {
    const first=diary.reviewBatch();
    first.append('第一段。\r\n\r\n \t\r\n第二段。\n第三段。');
    first.append('第一段。\n第二段。\n第三段。');
    first.finish();
    const second=diary.reviewBatch();
    second.append('晚些时候。\n\n\n又想起一件事。');
    second.finish();
    const body='第一段。\n第二段。\n第三段。\n\n晚些时候。\n又想起一件事。';
    assert.equal(diary.page(date,'miku').text,body);
    assert.equal(readFileSync(join(dir,'journal','2026-12.md'),'utf8'),'# 2026-12\n\n## '+date+'\n\n'+body+'\n');
    const user='我写的第一段。\n\n第二段。';
    diary.save(date,user,'');
    diary.comment({date,diary:'miku',text:user},'user');
    assert.equal(diary.page(date,'user').text,user);
    assert.equal(diary.page(date,'miku').comments[0]!.text,user);
  } finally {store.close();tmp.cleanup();}
});

test('legacy hour headings separate entries without changing the original text or absorbing new entries',()=>{
  const tmp=temporary(), store=new WorkStore(':memory:');
  const date='2026-12-14', now=()=>new Date(2026,11,14,10).getTime();
  const file=join(tmp.dir('memory/journal'),'2026-12.md');
  const diary=new Diary(join(tmp.root,'memory'),store,now,()=>{});
  try {
    const old='# 2026-12\r\n\r\n## 写于 2026-12-14 09 时\r\n甲\r\n\r\n乙\r\n\r\n## 写于 2026-12-14 09 时\r\n丙\r\n';
    writeFileSync(file,old);
    assert.equal(diary.page(date,'miku').text,'甲\n乙\n\n丙');
    assert.equal(readFileSync(file,'utf8'),old);
    diary.append('丁\n\n戊');
    diary.reviewBatch().finish();
    diary.append('己');
    assert.equal(readFileSync(file,'utf8'),old+'\r\n## 2026-12-14\r\n\r\n丁\r\n戊\r\n\r\n己\r\n');
    assert.equal(diary.page(date,'miku').text.replaceAll('\r\n','\n'),'甲\n乙\n\n丙\n\n丁\n戊\n\n己');
  } finally {store.close();tmp.cleanup();}
});

test('HTTP diary draft conflicts, dates, authors, parallel comments, restart and silence',async()=>{
  const tmp=temporary(), factory=new ControlledFactory(), config=loadConfig(tmp.root);
  const now=()=>new Date(2026,11,13,20).getTime();
  let server=await startServer(config,factory,now);
  const api=(path:string,body?:object)=>request<DiaryPage>(config.dataDir,path,body);
  const date='2026-12-12', endpoint='/diary?diary=user&date='+date;
  try {
    assert.equal((await api(endpoint)).text,'');
    for(const date of ['2026-12-14','2026-02-29','2026-04-31','../about-you','2026-12-3'])
      await assert.rejects(api('/diary',{date,text:'x',expected:''}),/有效/);
    await assert.rejects(api('/diary',{date,diary:'miku',text:'x',expected:''}),/自己的/);
    await assert.rejects(api('/diary/comment',{date,diary:'miku',text:'x'}),/没有/);
    await api('/diary',{date,text:'草稿甲',expected:''});
    await api('/diary',{date,text:'草稿乙',expected:'草稿甲'});
    await assert.rejects(api('/diary',{date,text:'旧覆盖',expected:'草稿甲'}),/已有改动/);
    await Promise.all(['甲\n乙','乙','丙'].map(text=>api('/diary/comment',{date,diary:'user',author:'miku',text})));
    await server.close();
    server=await startServer(config,factory,now);
    const page=await api(endpoint);
    assert.equal(page.text,'草稿乙');
    assert.deepEqual(page.comments.map(c=>c.text).sort(),['甲\n乙','乙','丙'].sort());
    assert.ok(page.comments.every(c=>c.author==='user'));
    assert.deepEqual((await api('/diary?diary=miku&date='+date)).comments,[]);
    assert.deepEqual((await api('/diary?diary=user&date=2026-12-13')).comments,[]);
    server.work.backgroundTick();
    assert.equal(factory.opened.length,0);
  } finally { await server.close(); tmp.cleanup(); }
});

test('comments carry previous context once, separate from new material and her published replies',()=>{
  const at='2027-01-02T04:00:00.000Z', date='2026-12-10';
  const page={date,at,text:'一场旧雨',diary:'user' as const,edited:false,newComments:[1,2],comments:[
    {author:'user' as const,at:'2026-12-10T12:00:00.000Z',text:'旧留言甲'},
    {author:'user' as const,at,text:'第一次追问'},
    {author:'user' as const,at,text:'第二次追问'},
  ]};
  const review=diaryMaterial([page]);
  assert.equal(review.length,2);
  assert.match(review[0]!.text,/对方（2026 年 .*旧留言甲[\s\S]*对方（2027 年 .*第一次追问/);
  assert.match(review[0]!.text,/【前情 · 对方的日记 · 2026-12-10 · 仅供理解留言】[\s\S]*一场旧雨[\s\S]*旧留言甲[\s\S]*【对方的日记 · 2026-12-10 · 对方的新留言】[\s\S]*第一次追问/);
  assert.doesNotMatch(review[1]!.text,/一场旧雨|旧留言甲|第一次追问/);
  const updated=diaryMaterial([{...page,edited:true}]).map(item=>item.text).join('\n');
  assert.equal(updated.split('一场旧雨').length,2);
  assert.match(updated,/本次新增或更新/);
  const interleaved=diaryMaterial([{...page,newComments:[0,2],comments:[
    page.comments[1]!,{author:'miku',at,text:'已发表的回复'},page.comments[2]!,
  ]}]);
  assert.equal(interleaved.length,2);
  assert.doesNotMatch(interleaved[0]!.text,/已发表的回复/);
  assert.match(interleaved[1]!.text,/前情[\s\S]*已发表的回复[\s\S]*对方的新留言[\s\S]*第二次追问/);
  assert.doesNotMatch(interleaved[1]!.text,/一场旧雨|第一次追问/);
});

test('journal context keeps whole calendar days, legacy hours and Unicode characters inside the budget',()=>{
  const today = '## 2026-12-03\n\n末页';
  const old = '# 2026-12\r\n\r\n## 写于 2026-12-01 09 时\r\n一\r\n\r\n';
  const both = '## 写于 2026-12-02 08 时\r\n二\r\n\r\n## 写于 2026-12-02 21 时\r\n三\r\n\r\n';
  const full = old+both+today;
  assert.equal(journalExcerpt(full).text,full);
  const exact = full.replace('一','一'+'🌙'.repeat(4000-full.length));
  assert.equal(journalExcerpt(exact).text,exact);
  assert.equal(journalExcerpt(exact+'字').text,exact.slice(exact.indexOf('##'))+'字');
  const clipped = journalExcerpt(exact.replace('一','一'+'雨'.repeat(30))+'字');
  assert.equal(clipped.text,both+today+'字');
  assert.deepEqual([...clipped.completeDays].sort(),['2026-12-02','2026-12-03']);
  assert.equal(journalExcerpt(old+both.replace('二','二'.repeat(4000))+today).text,today);
  const huge = '## 2026-12-03\n\n首段'+ '雨'.repeat(4400)+'\r\n\r\n最后一段';
  const excerpt = journalExcerpt(huge);
  assert.ok(excerpt.shortened);
  assert.equal(excerpt.text,'## 2026-12-03\n\n最后一段');
  assert.equal(journalExcerpt(huge.replace('\r\n\r\n','\n')).text,excerpt.text);
  assert.equal(journalExcerpt(huge.replace('\r\n\r\n','\n上一则末段\n\n')).text,excerpt.text);
  assert.equal(excerpt.completeDays.size,0);
  const tail = journalExcerpt('## 2026-12-03\n\n'+'🌙'.repeat(5010)+'尾').text;
  assert.equal(Array.from(tail).length,4000);
  assert.ok(tail.endsWith('🌙尾') && Buffer.from(tail).toString('utf8')===tail);
});

test('same-month comments recover omitted and partial dates exactly once, independently of the frozen main snapshot',()=>{
  const tmp=temporary(), store=new WorkStore(':memory:');
  const now=()=>new Date(2026,11,13,16).getTime(), notes=new PersonalNotes(tmp.root);
  const diary=new Diary(notes.dir,store,now,()=>{});
  try {
    const file=join(tmp.dir('memory/journal'),'2026-12.md');
    const older='## 2026-12-01\n旧日整页\n\n## 2026-12-02\n无关的长页'+'雪'.repeat(4400)+'\n\n';
    const recent='## 2026-12-13\n\n最新一页';
    const ordinary=older+recent;
    writeFileSync(file,ordinary);
    const main=notes.context();
    assert.match(main,/仅显示最近部分.*read[\s\S]*最新一页/);
    assert.doesNotMatch(main,/无关的长页|旧日整页/);
    const readBatch=()=>{
      const batch=diary.reviewBatch();
      const journal=notes.recentJournal(batch.pages.filter(p=>p.diary==='miku').map(p=>p.date));
      const review=notes.reviewContext(new Date(now()),'',journal);
      const material=diaryMaterial(batch.pages,journal?.completeDays).map(item=>item.text).join('\n');
      batch.finish();
      return review+'\n'+material;
    };
    const ask=(date:string,text:string)=>diary.comment({date,diary:'miku',text},'user');
    ask('2026-12-01','第一个问题');ask('2026-12-01','第二个问题');ask('2026-12-13','今天呢');
    const longUser='对方正文'+'星'.repeat(5100)+'正文结束';
    diary.save('2026-12-13',longUser,'');
    const first=readBatch();
    assert.ok(first.includes(longUser));
    assert.doesNotMatch(first,/无关的长页/);
    for (const word of ['旧日整页','最新一页','第一个问题','第二个问题','今天呢'])
      assert.equal(first.split(word).length,2,word);
    assert.equal(readFileSync(file,'utf8'),ordinary);

    const body='第一段'+'风'.repeat(4500)+'\n\n尾段';
    const month=older+'## 2026-12-13\n\n'+body;
    writeFileSync(file,month);
    assert.match(notes.context(),/尾段/);
    assert.doesNotMatch(notes.context(),/第一段/);
    ask('2026-12-13','追问');
    const next=readBatch();
    assert.ok(next.includes(body));
    assert.equal(next.split('尾段').length,2);
    assert.doesNotMatch(next,/无关的长页|对方正文/);
    assert.equal(readFileSync(file,'utf8'),month);
  } finally {store.close();tmp.cleanup();}
});

test('normal review receives new material and old page context, retries without republishing, delivers comments once',async()=>{
  const tmp=temporary(), factory=new ControlledFactory();
  let now=new Date(2026,11,13,16).getTime();
  const opts={factory,personalMemory:true,companionPrompt:'test',notifyCompanion:false,dataDir:tmp.root,now:()=>now};
  let work=new WorkService(opts);
  const main=work.companionId;
  const tick=(ms=61000)=>{now+=ms;work.backgroundTick()};
  const say=async()=>{
    await work.send(main,'普通对话');tick(3000);await until(()=>factory.pending.has(main));
    factory.finish(main);await work.wait(main);
  };
  const reviews=()=>factory.opened.filter(o=>o.memoryReview);
  const date='2026-11-23';
  const comment={date,diary:'miku' as const,text:'那扇灯？'};
  const journal=join(tmp.root,'memory','journal');
  try {
    mkdirSync(journal,{recursive:true});
    writeFileSync(join(journal,'2026-11.md'),'# 2026-11\n## 2026-11-23\n窗边旧记\n## 2026-11-24\n无关的旧页');
    writeFileSync(join(journal,'2026-12.md'),'# 2026-12\n## 2026-12-01\n十二月的灯');
    work.saveDiary(date,'旧草稿','');work.saveDiary(date,'新钢琴日记','旧草稿');
    work.commentDiary(comment);
    work.commentDiary({...comment,date:'2026-12-01'});
    tick();
    for(let i=0;i<14;i++) await say();
    tick();assert.equal(reviews().length,0);
    assert.ok(factory.environments.every(e=>!e.text.includes('日记')));
    await say();tick();await until(()=>reviews().length===1);
    const first=reviews()[0]!;
    const material=factory.inputs.find(i=>i.id===first.id)!.text;
    assert.match(material,/<new_experiences>\n## 2026-12-13[\s\S]*对方的日记 · 2026-11-23 · 本次新增或更新于 2026 年 12 月 13 日/);
    assert.match(material,/新钢琴日记/);
    assert.match(material,/窗边旧记[\s\S]*那扇灯/);
    assert.doesNotMatch(material,/无关的旧页|旧草稿/);
    assert.equal(material.split('十二月的灯').length,2);
    assert.deepEqual(first.tools!.map(t=>t.name),['journal_append','diary_comment']);
    const reply={date,diary:'user',text:'雨声留下。'};
    await first.tools![1]!.execute(reply);
    assert.equal(await first.tools![0]!.execute({text:'自己的新日记'}),'已写入今天的日记。');
    await first.tools![1]!.execute(reply);
    const alreadyWritten='这次的日记已经写过了。';
    assert.equal(await first.tools![0]!.execute({text:'同一批又写了一篇'}),alreadyWritten);
    factory.pending.get(first.id)!.reject(Error('review failed after publishing'));
    factory.pending.delete(first.id);await setImmediate();
    assert.ok(!work.getSession(main).memoryProgress?.through);
    tick(5*60_000);await until(()=>reviews().length===2);
    const retry=reviews()[1]!;
    await retry.tools![1]!.execute(reply);
    assert.equal(await retry.tools![0]!.execute({text:'换一种写法'}),alreadyWritten);
    factory.pending.get(retry.id)!.reject(Error('review failed again'));
    factory.pending.delete(retry.id);await setImmediate();
    await work.close();work=new WorkService(opts);
    tick(0);await until(()=>reviews().length===3);
    const restarted=reviews()[2]!;
    assert.equal(await restarted.tools![0]!.execute({text:'重启后的另一种写法'}),alreadyWritten);
    assert.equal(work.diaryPage('2026-12-13','miku').text,'自己的新日记');
    assert.equal(work.diaryPage(date,'user').comments.length,1);
    await restarted.tools![1]!.execute({...reply,text:'还有另一句话。'});
    await restarted.tools![1]!.execute({...comment,text:'你的那扇。'});
    work.saveDiary(date,'回顾中编辑','新钢琴日记');
    factory.finish(restarted.id); await until(()=>!!work.getSession(main).memoryProgress?.through);
    await work.close();work=new WorkService(opts);
    await say();
    const env=factory.environments.at(-1)!.text;
    assert.match(env,/我给对方写于 11 月 23 日的日记留过言：「雨声留下。」/);
    assert.match(env,/我给自己写于 11 月 23 日的日记留过言：「你的那扇。」/);
    assert.doesNotMatch(env,/回顾中编辑|那扇灯|。」。/);
    for(let i=1;i<15;i++)await say();
    assert.doesNotMatch(factory.environments.at(-1)!.text,/日记留过言/);
    tick();await until(()=>reviews().length===4);
    const following=reviews()[3]!;
    const next=factory.inputs.find(i=>i.id===following.id)!.text;
    assert.match(next,/回顾中编辑/);
    assert.doesNotMatch(next,/新钢琴日记/);
    assert.equal(work.diaryPage(date,'user').comments.length,2);
    assert.doesNotMatch(next,/雨声留下|你的那扇|还有另一句话|窗边旧记/);
    assert.equal(await following.tools![0]!.execute({text:'下一批日记'}),'已写入今天的日记。');
    assert.equal(work.diaryPage('2026-12-13','miku').text,'自己的新日记\n\n下一批日记');
    factory.finish(following.id);await setImmediate();
  } finally { await work.close();tmp.cleanup(); }
});

test('only user changes enter review, comments by Miku wait for a user response and a separate chat receipt',()=>{
  const tmp=temporary(), store=new WorkStore(':memory:');
  const date='2026-12-13',now=()=>new Date(2026,11,13,12).getTime();
  const diary=new Diary(tmp.dir('memory'),store,now,()=>{});
  const user={date,diary:'user' as const}, her={date,diary:'miku' as const};
  const original='正文'+'长'.repeat(12000);
  try {
    diary.save(date,original,'');
    diary.comment({...user,text:'用户补充'},'user');
    const first=diary.reviewBatch();
    const material=diaryMaterial(first.pages).map(x=>x.text).join('\n');
    assert.equal(material.split(original).length,2);
    assert.match(material,/用户补充/);
    first.append('窗外'); first.comment({...user,text:'之前的回答'});
    first.comment({...her,text:'自己的感想'});
    first.finish();
    assert.deepEqual(diary.reviewBatch().pages,[],'no user interaction means no material');
    const sent=diary.replyBatch()!;
    assert.equal(sent.notes.length,2);
    diary.comment({...user,text:'用户追问'},'user');
    const second=diary.reviewBatch();
    second.comment({...user,text:'新的回答'});
    sent.confirm();
    assert.deepEqual(diary.replyBatch()!.notes,[{...user,text:'新的回答'}]);
    const follow=diaryMaterial(second.pages);
    assert.equal(follow.length,1);
    assert.ok(follow[0]!.text.includes(original));
    assert.match(follow[0]!.text,/前情[\s\S]*之前的回答[\s\S]*对方的新留言[\s\S]*用户追问/);
    assert.doesNotMatch(follow[0]!.text,/自己的感想|新的回答/);
    second.finish();
    diary.save(date,'另一次编辑',original);
    const edit=diary.reviewBatch();
    assert.equal(diaryMaterial(edit.pages).length,1);
    assert.doesNotMatch(diaryMaterial(edit.pages)[0]!.text,/前情|回答|用户追问/);
    edit.comment({...user,text:'之前的回答'});
    assert.equal(diary.page(date,'user').comments.filter(x=>x.text==='之前的回答').length,2,'no permanent dedup');
  } finally {store.close();tmp.cleanup();}
});

test('an interrupted review permits new replies, rejects stale text and leaves concurrent changes pending',()=>{
  const tmp=temporary(), store=new WorkStore(':memory:');
  const date='2026-12-13', now=()=>new Date(2026,11,13,12).getTime();
  const diary=new Diary(tmp.dir('memory'),store,now,()=>{});
  const reply={date,diary:'user' as const,text:'第一句'};
  try {
    diary.save(date,'原文','');
    const failed=diary.reviewBatch();
    failed.comment(reply);
    diary.comment({...reply,text:'新的问题'},'user');
    const retry=diary.reviewBatch();
    retry.comment(reply);
    retry.comment({...reply,text:'第二句'});
    diary.comment({...reply,text:'又有补充'},'user');
    diary.save('2026-12-12','另一天','');
    diary.save(date,'原文','原文');
    retry.comment({...reply,text:'仅新增留言不拦截'});
    diary.save(date,'新正文','原文');
    assert.throws(()=>retry.comment({...reply,text:'针对过期正文'}),/已修改/);
    assert.deepEqual(diary.page(date,'user').comments.map(c=>c.text),['第一句','新的问题','第二句','又有补充','仅新增留言不拦截']);
    retry.finish();
    const later=diary.reviewBatch();
    assert.equal(later.pages.find(p=>p.date===date)?.text,'新正文');
    assert.ok(diaryMaterial(later.pages).some(m=>m.text.includes('又有补充')));
    later.finish();
    const historical=diary.reviewBatch();
    diary.save(date,'再修改','新正文');
    assert.throws(()=>historical.comment(reply),/已修改/);
  } finally {store.close();tmp.cleanup();}
});

test('interruption between replace and SQLite registration recovers only metadata, even across restart',async()=>{
  const tmp=temporary(),path=join(tmp.root,'work.sqlite'),dir=tmp.dir('memory');
  const date='2026-12-13',now=()=>new Date(2026,11,13,12).getTime();
  let store=new WorkStore(path);
  const db=new DatabaseSync(path);
  let diary=new Diary(dir,store,now,()=>{});
  const comment={date,diary:'user' as const,text:'一条评论'};
  function interrupt(key:string, action:()=>void) {
    db.exec("CREATE TRIGGER stop_registration BEFORE INSERT ON life WHEN NEW.id='"+key+"' BEGIN SELECT RAISE(ABORT,'test storage fault'); END");
    try {assert.throws(action,/登记未完成/);} finally {db.exec('DROP TRIGGER stop_registration');}
    assert.ok(store.life('diary-write'));
  }
  try {
    interrupt('diary-changes',()=>diary.save(date,'原文',''));
    const file=join(dir,'diary','2026-12','13.md');
    const original=statSync(file,{bigint:true});
    store.close();
    const service=new WorkService({dataDir:tmp.root,factory:new ControlledFactory(),companionPrompt:'',now});
    try {
      store=new WorkStore(path);
      assert.equal(store.life('diary-write'),null);
      assert.equal(statSync(file,{bigint:true}).mtimeNs,original.mtimeNs);
      diary=new Diary(dir,store,now,()=>{});
      assert.equal(diary.reviewBatch().pages[0]!.text,'原文');
      interrupt('diary-changes',()=>diary.comment(comment,'user'));
      const batch=diary.reviewBatch();
      assert.deepEqual(batch.pages[0]!.newComments,[0]);
      interrupt('diary-replies',()=>batch.comment(comment));
      batch.comment(comment);
      assert.equal(diary.page(date,'user').comments.length,2);
      assert.equal(diary.replyBatch()!.notes.length,1);
      interrupt('diary-published',()=>batch.append('只写一遍'));
      assert.equal(batch.append('登记中断后换一种写法'),false);
      assert.equal(diary.page(date,'miku').text,'只写一遍');
      batch.finish();
      assert.deepEqual(diary.reviewBatch().pages,[]);
      const oldPage=diary.reviewBatch();
      interrupt('diary-changes',()=>diary.save(date,'写入了','原文'));
      assert.throws(()=>oldPage.comment({...comment,text:'回复已经改过的旧页'}),/已修改/);
      assert.equal(diary.page(date,'user').comments.length,2);
      diary.reviewBatch().finish();
      interrupt('diary-changes',()=>diary.save(date,'再写入','写入了'));
      writeFileSync(file,'另有改动');
      assert.throws(()=>diary.recover(),/已保留磁盘原文/);
      assert.equal(readFileSync(file,'utf8'),'另有改动');
      assert.deepEqual(diary.reviewBatch().pages,[]);
      // Simulate a crash before the rename by restoring the exact previous file.
      interrupt('diary-changes',()=>diary.save(date,'未替换','另有改动'));
      writeFileSync(file,'另有改动');
      diary.recover();
      assert.deepEqual(diary.reviewBatch().pages,[]);
    } finally {await service.close();}
  } finally {db.close();store.close();tmp.cleanup();}
});

test('Pi receipt consumes only saved environments, not cancelled preparation or a failed attachment',async()=>{
  const date='2026-12-12',stamp='PI_NOTE_62350';
  let fail=false;
  const f=await fixture({retry:{enabled:false}},(_input,response)=>{
    if (fail) {response.writeHead(400);response.end('bad request');}
    else answer(response,'好的');
  });
  let time=new Date(2026,11,13,12).getTime();
  const store=new WorkStore(join(f.config.dataDir,'work.sqlite'));
  const diary=new Diary(join(f.config.dataDir,'memory'),store,()=>time,()=>{});
  const work=new WorkService({dataDir:f.config.dataDir,factory:new PiFactory(f.config),personalMemory:true,companionPrompt:'test',now:()=>time});
  const main=work.companionId;
  const deliver=async(text:string,path?:string)=>{
    const {runId}=await work.send(main,text,undefined,'user',path?[path]:undefined);
    if (path) unlinkSync(path);
    time+=3000;work.backgroundTick();await work.wait(main);
    return work.getRun(runId).status;
  };
  try {
    diary.save(date,'日记','');
    diary.reviewBatch().comment({date,diary:'user',text:stamp});
    work.playArcade({game:'beat-wing',score:57});
    await work.send(main,'还在等待');await work.stop(main);
    assert.equal(diary.replyBatch()!.notes.length,1);
    const attachment=join(f.cwd,'pending.txt');
    writeFileSync(attachment,'附件');
    assert.equal(await deliver('附带文件',attachment),'failed');
    assert.equal(f.requests.length,0);
    assert.equal(diary.replyBatch()!.notes.length,1);
    fail=true;
    assert.equal(await deliver('写入后模型失败'),'failed');
    assert.ok(JSON.stringify(f.requests.at(-1)).includes(stamp));
    assert.equal(diary.replyBatch(),undefined);
    fail=false;
    assert.equal(await deliver('恢复'),'returned');
    const ref=work.getSession(main).ref!;
    assert.equal(readFileSync(ref,'utf8').split('\n').filter(l=>l.includes(stamp) && JSON.parse(l).customType==='miku-environment').length,1);
    const lines=readFileSync(ref,'utf8').split('\n').filter(l=>l.includes('音浪飞行'));
    assert.equal(lines.length,1);
    assert.equal(JSON.parse(lines[0]!).customType,'miku-environment');
    assert.ok(lines[0]!.includes(stamp), 'both facts belong to the same saved environment');
  } finally {await work.close();store.close();await f.close();}
});
