import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { VoiceDirector, chooseTake } from '../web/director/voices.js';
import { roomDay } from '../web/director/director.js';
import { createVoicePack, loadVoiceMetadata } from '../web/ui/voice-pack.js';

type Entry = {key:string, id:number, sync:string, baseAction:string, takes:{id:string,referenceStartFrame:number}[]};
type History = Record<string,{at:number,id:string,streak:number,end:number}>;
const pack = JSON.parse(readFileSync(new URL('../scene/voice/manifest.json', import.meta.url), 'utf8'));
const events = new Map<string,Entry>(pack.events.map((e:Entry) => [e.key,e]));
const day = 86_400_000;
function room(random = () => 0, history:History = {}) {
  const log:string[] = [], offsets:number[] = [];
  const player = {
    events, active:false, ready:true, duration:0,
    play(id:string, late:number, start:(ms:number)=>void) {
      if (!this.ready) return false;
      log.push(id); offsets.push(late); start(this.duration); return true;
    },
    stop(){ this.active = false; },
  };
  const d = new VoiceDirector(player, {random,history});
  function step(action:string, frame:number, now:number, extra = {}, commands = {}) {
    d.step({now, hour:12, visible:true, opening:true, ...extra}, {action,frame}, commands);
  }
  return {d, log, player, history, step, offsets};
}
const work = (round:number, paused=false) => ({id:'w'+round, kind:'work', round, paused});
const rest = (round:number, long=false) => ({id:'r'+round, kind:long?'longRest':'rest', round, paused:false});
function timer(d:VoiceDirector, action:string, phase:ReturnType<typeof work>|undefined, now:number,
  {group=1, rounds=4, sound=true, visible=true, transitioned=action==='tick'}={}) {
  d.timer({state:{phase,settings:{sound,rounds},group:phase?{startedAt:group}:undefined},action,transitioned},now,visible);
}
function batch(d:VoiceDirector) {
  const state = {runs:new Map(), tasks:new Map(), sessions:new Map(), interactions:new Map(), companionId:'main'};
  function worker(id:string,status:string,now:number,source='delegation',extra={},eligible=true) {
    const task = {id, sessionId:'s'+id, runId:id,parentSessionId:'main'};
    const run = {id,status,source,sessionId:task.sessionId,...extra};
    const previous=state.runs.get(id)?.status;
    state.tasks.set(id,task); state.runs.set(id,run);
    d.work({task,run},previous,state,now,eligible);
  }
  function report(ids:string[],now:number,eligible=true) {
    const run={id:'note'+now, source:'notification',status:'returned',reportedRuns:Object.fromEntries(ids.map(id=>[id,id]))};
    state.runs.set(run.id,run);
    d.work({run},'running',state,now,eligible);
  }
  return {state, worker, report};
}

for (const event of events.values()) for (const [variant,take] of event.takes.entries()) {
  test(take.id+' '+event.key+' starts once from its action or live event',()=>{
    const draws = event.id===18?[0]:event.id===19?[.8]:event.id===8?[variant ? .9 : 0,.6]:[];
    const r=room(()=>draws.shift() ?? (variant ? .9 : 0));
    const {step,d,log} = r, now=90_000;
    const id=event.id;
    const facts={hour:[0,5,11,17,23][id] ?? 12,opening:id!==6,musicPlaying:true};
    const out={naturalWake:id===13, herPlay:id===15};
    if (id===7 || id===8 || id===10) {
      if (id===8) { d.touch('seated-idle',now-5200); d.touch('seated-idle',now-2600); }
      d.touch(event.baseAction,now);
    }
    if (id===17) timer(d,'start',work(1),now);
    if ([18,19,20,25].includes(id)) {
      timer(d,'sync',work(id===25?4:1),0);
      timer(d,'tick',id===25?undefined:rest(1,id===20),now);
    }
    if (id===21 || id===22) {
      timer(d,'sync',rest(id===21?1:3),0);
      timer(d,'tick',work(id===21?2:4),now);
    }
    if (id===23 || id===24) {
      timer(d,'sync',work(1),0);
      timer(d,'pause',work(1,true),now-(id===23?0:300));
      if (id===24) timer(d,'resume',work(1),now);
    }
    if ([26,27,30].includes(id)) {
      const b=batch(d);
      b.worker('one','running',id===30?0:now,id===27?'resume':'delegation');
      if (id===30) {
        step('typing',50,0);
        b.worker('one','returned',now-100,'delegation',{files:['out.txt']});
        b.report(['one'],now);
      }
    }
    if (take.referenceStartFrame>1 && event.sync==='action') {
      step(event.baseAction,1,now,facts,out);
      assert.equal(log.length,0);
    }
    step(event.baseAction,take.referenceStartFrame,now,facts,out);
    step(event.baseAction,take.referenceStartFrame+1,now+34,facts,out);
    assert.deepEqual(log,id===8?[(variant?'07B':'07A'),take.id]:id===30?[(variant?'26B':'26A'),take.id]:[take.id]);
    assert.equal(r.history[event.key]?.id,take.id);
    assert.equal(r.offsets.at(-1),0);
  });
}

test('takes alternate per situation after a fresh launch draw, even on the same day',()=>{
  assert.deepEqual([...events.values()].map(e=>e.id),[1,2,3,4,5,6,7,8,10,11,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,29,30]);
  const e=events.get('daily-morning');
  assert.equal(chooseTake(e,undefined,()=>.499).id,'01A');
  assert.equal(chooseTake(e,undefined,()=>.5).id,'01B');
  const t=new Date(2026,11,31,23).getTime();
  assert.equal(roomDay(t),roomDay(t+day/6));
  const r=room();
  for (const i of [0,1,2]) {
    r.step('seated-idle',1,t+i*5000);
    r.step('seated-greeting',35,t+i*5000+100,{opening:false});
  }
  assert.deepEqual(r.log,['06A','06B','06A']);
  const again=room(()=>0,r.history);
  again.step('seated-greeting',35,t+15000,{opening:false});
  assert.deepEqual(again.log,['06A']);
});

test('one first and one repeat per cycle, boundary gap is silent',()=>{
  for(const random of [0,.9]){
    const r=room(()=>random);
    for(const t of [0,3000,6000,9000,12500,15000,19000,21500,24000]) r.d.touch('typing',t);
    assert.deepEqual(r.log,random?['07B','08B','07A','08A']:['07A','08A','07B','08B']);
  }
});

test('end-based one second gap and no queue, including handheld',()=>{
  const r=room();
  r.player.duration=1100;
  for(const t of [0,2099,2100]) r.d.touch('handheld-play',t);
  assert.deepEqual(r.log,['10A','10B']);
  assert.equal(r.d.offer('work-accept',4199),false);
  r.player.active=true;
  timer(r.d,'start',work(1),7200);
  r.player.active=false;
  r.step('typing',1,15_000);
  assert.equal(r.log.length,2);
  assert.ok(r.d.offer('work-accept',16_000));
  assert.equal(r.d.offer('focus-start',16_000),false);
  r.step('typing',1,16_000);
  assert.equal(r.log.at(-1),'26A');
});

test('gestures first then half, handheld and natural wake always, interrupted wake only 13B',()=>{
  const r=room(()=>.5);
  for(let i=0;i<2;i++){
    let t=i*60000;
    for(const [name,f] of [['chin-rest',55],['headphone-listen',80],['recline-and-yawn',145],
        ['handheld-pickup',244],['handheld-dock',122],['wake-up',217],['sleep-message',98]] as const){
      r.step(name,f,t+=5000,{musicPlaying:true},{naturalWake:true,herPlay:true});
    }
  }
  assert.deepEqual(r.log,['29B','16B','11B','14B','15B','13B','14A','15A']);
  const w=room();
  const wake=(frame:number,now:number)=>w.d.step({now,visible:true},{action:'wake-to-phone',destination:'phone-reading',frame},{});
  wake(22,0); assert.equal(w.log.length,0);
  wake(23,34); w.step('seated-idle',1,2000); wake(24,3000);
  assert.deepEqual(w.log,['13B','13B']);
  const yes=room(()=>.499);
  for(let i=0;i<3;i++){yes.step('typing',1,5000*i);yes.step('chin-rest',55,5000*i+1);}
  assert.deepEqual(yes.log,['29A','29B','29A']);
});

test('interruptions, missing media, offscreen or missed action frames never replay',()=>{
  const r=room();
  r.step('wake-up',205,0);
  r.step('handheld-pickup',1,1000);
  r.step('seated-idle',1,2000);
  r.step('handheld-pickup',250,8000);
  r.step('chin-rest',55,9000,{visible:false});
  r.step('chin-rest',56,9100);
  r.step('headphone-listen',1,10000,{musicPlaying:true});
  r.step('headphone-listen',50,11000);
  r.step('headphone-listen',78,12000,{musicPlaying:true});
  r.player.ready=false;r.step('seated-greeting',32,15000);
  r.player.ready=true;r.step('seated-greeting',33,15100);
  assert.deepEqual(r.history,{});
  r.step('typing',1,16000);
  r.step('chin-rest',58,18000);
  assert.deepEqual(r.offsets,[3]);
});

test('focus keeps handheld, task cues and greetings audible',()=>{
  const r=room();
  const b=batch(r.d);
  r.step('handheld-pickup',1,0);
  timer(r.d,'start',work(1),200,{sound:false});
  r.step('handheld-pickup',243,8000,{focusing:true});
  r.step('chin-rest',55,16000,{focusing:true});
  r.step('seated-greeting',32,26000,{focusing:true});
  b.worker('a','running',30000);
  r.step('typing',100,30000,{focusing:true});
  r.step('typing',110,45000);
  assert.deepEqual(r.log,['14A','05A','26A']);
});

test('focus skips just the three keyboard gestures on entry, preserving their first chance',()=>{
  for (const [name,frame,id] of [['chin-rest',55,'29B'],['headphone-listen',80,'16B'],['recline-and-yawn',145,'11B']] as const) {
    const r=room(()=>.9);
    r.step('typing',1,0);
    r.step(name,1,1000,{focusing:true,musicPlaying:true});
    r.step(name,frame,6000,{musicPlaying:true});
    assert.deepEqual(r.log,[]);
    r.step('typing',1,7000);
    r.step(name,1,8000,{musicPlaying:true});
    r.step(name,frame,13000,{focusing:true,musicPlaying:true});
    assert.deepEqual(r.log,[id]);
  }
});

test('rest and next round: first, alternation, miss protection and no consecutive next',()=>{
  for (const pick of [0,.8]) {
    const r=room(()=>pick);
    timer(r.d,'sync',work(1),0);
    for(let i=1;i<=4;i++){
      const t=30000*i;
      timer(r.d,'tick',rest(i),t,{rounds:5});
      r.step('typing-to-idle',1,t);
      timer(r.d,'tick',work(i+1),t+15000,{rounds:5});
      r.step('idle-to-typing',1,t+15000);
    }
    assert.deepEqual(r.log,pick?['19B','21B','18B','22B']:['18A','21A','19A','18B','21B','19B','22A']);
  }
});

test('starting focus asleep aligns either take with opening the eyes; never replays a lost wake cue',()=>{
  for (const take of events.get('focus-start')!.takes) {
    const r=room(()=>take.id==='17A'?0:.9);
    const wake=(frame:number)=>r.d.step({visible:true,focusing:true,now:frame*1000/30},
      {action:'sleep-message',destination:'typing',frame},{});
    timer(r.d,'start',work(1),0);
    for (let f=1;f<=268;f+=3) wake(f);
    assert.deepEqual(r.log,[]);
    wake(272); wake(275);
    r.step('typing',1,10000,{focusing:true});
    assert.deepEqual(r.log,[take.id]);
    assert.deepEqual(r.offsets,[take.id==='17A'?2:1]);
  }
  for(const reason of ['pause','end','hidden','late','busy','changed','off']){
    const r=room();
    const wake=(frame:number)=>r.d.step({visible:true,focusing:true,now:frame*1000/30},
      {action:'sleep-message',destination:'typing',frame},{});
    timer(r.d,'start',work(1),0,{sound:reason!=='off'});
    wake(1);
    if(reason==='hidden') r.d.stop();
    if(reason==='changed') r.step('phone-reading',10,3000,{focusing:true});
    if(reason==='pause') timer(r.d,'pause',work(1,true),3000);
    if(reason==='end') timer(r.d,'end',undefined,3000);
    r.player.active=reason==='busy';
    wake(reason==='late'?280:271);
    r.player.active=false;
    r.step('typing',1,10000,{focusing:true});
    assert.deepEqual(r.log,reason==='pause'?['23A']:reason==='end'?['18A']:[],reason);
  }
});

test('phone putdown is compatible, a rapid resume cannot bypass the one-second gap',()=>{
  const r=room();
  timer(r.d,'start',work(1),0);
  r.step('phone-putdown',1,0);
  r.step('phone-reading',1,600);
  timer(r.d,'pause',work(1,true),3000);
  r.step('phone-putdown',3,3001);
  r.step('typing',1,3601);
  timer(r.d,'resume',work(1),3700);
  r.step('chin-rest',2,3701);
  timer(r.d,'pause',work(1,true),5000);
  r.step('typing',4,5000);
  assert.deepEqual(r.log,['17A','23A']);
});

test('manual pause and resume count separately per group, repeated pauses and restarts',()=>{
  const r=room();
  timer(r.d,'sync',work(1),0);
  function pause(round:number,t:number,duration:number,group=1) {
    timer(r.d,'pause',work(round,true),t,{group});
    r.step('seated-idle',1,t);
    timer(r.d,'resume',work(round),t+duration,{group});
    r.step('typing',1,t+duration);
  }
  pause(1,100,999);
  assert.deepEqual(r.log,['23A']);
  timer(r.d,'sync',work(2),31000);
  pause(2,32000,30000);
  pause(2,70000,40000);
  assert.deepEqual(r.log,['23A','24A']);
  timer(r.d,'sync',work(1),130000,{group:2});
  pause(1,131000,31000,2);
  assert.deepEqual(r.log,['23A','24A','23B','24B']);
});

test('suspend, skip, hidden, disconnect stay quiet, manual end uses 18',()=>{
  const r=room();
  timer(r.d,'start',work(1),0,{visible:false});
  timer(r.d,'suspend',work(1,true),500);
  r.step('seated-idle',1,6000);
  timer(r.d,'sync',work(1),40000); // system recovery has no manual resume cause
  r.step('typing',1,41000);
  timer(r.d,'pause',work(1,true),43000);
  r.d.disconnected();
  r.step('seated-idle',1,50000);
  timer(r.d,'skip',rest(1),60000,{transitioned:true});
  r.step('seated-idle',1,60000);
  timer(r.d,'sync',work(4),65000);
  timer(r.d,'end',undefined,90000);
  r.step('typing-to-idle',1,90000);
  assert.deepEqual(r.log,['18A']);
});

test('parallel and queued tasks speak only once per batch, start and result intervals are independent',()=>{
  const r=room(), b=batch(r.d);
  b.worker('one','queued',0);
  b.worker('two','queued',0);
  r.step('typing',1,0);
  b.worker('one','running',1000);
  r.step('typing',1,1000);
  b.worker('two','running',5000);
  r.step('typing',1,5000);
  b.worker('one','returned',9000,'delegation',{writtenFiles:['a']});
  b.report(['one'],11000);
  r.step('typing',1,11000);
  assert.deepEqual(r.log,['26A']);
  b.worker('two','returned',12000,'delegation',{changedFiles:true});
  b.report(['one'],13000); // an early partial report arriving after the final worker
  r.step('phone-reading',1,13000);
  assert.deepEqual(r.log,['26A']);
  b.report(['two'],15000);
  r.step('phone-reading',1,15000);
  assert.deepEqual(r.log,['26A','30A']);
  for(const t of [300999, 310000]) {
    const id=String(t);
    b.worker(id,'running',t,'resume');
    r.step('typing',1,t);
    b.worker(id,'returned',t+1000,'resume',{files:['b']});
    b.report([id],t+4000);
    r.step('phone-reading',1,t+4000);
  }
  b.report(['two'],900000);
  r.step('phone-reading',1,900000);
  assert.deepEqual(r.log,['26A','30A','27A']);
});

test('a delegation can begin while she is still reading the user message',()=>{
  const r=room(), b=batch(r.d);
  b.worker('one','running',1000);
  r.step('phone-reading',100,1000);
  r.step('phone-putdown',1,6000);
  r.step('typing',1,9000);
  assert.deepEqual(r.log,['26A']);
});

test('scheduled workers, failure, cancellation and reports without deliverables stay quiet',()=>{
  const r=room(),b=batch(r.d);
  b.state.sessions.set('sauto',{scheduledWorker:true});
  b.worker('auto','running',0);r.step('typing',1,0);
  let t=5000;
  for(const outcome of ['returned','failed','stopped']){
    b.worker(outcome,'running',t,'delegation',{},false);
    b.worker(outcome,outcome,t+1000);
    b.report([outcome],t+8000);r.step('phone-reading',1,t+8000);
    t+=15000;
  }
  b.worker('new','running',t); b.worker('new','stopped',t+1);
  r.step('typing',5,t+50);
  assert.deepEqual(r.log,[]);
});

test('room preparation shares the manifest and mouth data without loading any voice takes', async t=>{
  const requests:string[]=[];
  t.mock.method(globalThis,'fetch',async (url:URL)=>{
    requests.push(url.pathname.split('/').at(-1)!);
    return new Response(new Uint8Array(readFileSync(url)));
  });
  const data=await loadVoiceMetadata();
  let bound;
  await createVoicePack({prepareVoiceLayer:(shape:unknown)=>{bound=shape;}},{context:{}},undefined,data);
  assert.equal(bound,data.supplement);
  assert.deepEqual(requests,['manifest.json',pack.mouthSupplement]);
});

test('the audio clock controls lead-in cancellation and actual end even with zero output gain',async t=>{
  t.mock.method(globalThis,'fetch',async (url:URL)=>new Response(new Uint8Array(readFileSync(url))));
  let sample=()=>0;
  const layer={active:false,play(_:unknown,time:()=>number){this.active=true;sample=time;return true;},stop(){this.active=false;}};
  const node={at:0,stopped:false,connect(){},disconnect(){},start(at:number){this.at=at;},stop(){this.stopped=true;}};
  const context={currentTime:1,state:'running',createBufferSource:()=>node,decodeAudioData:async(bytes:ArrayBuffer)=>({duration:(bytes.byteLength-44)/96000})};
  const player=await createVoicePack({prepareVoiceLayer:()=>layer},{context,gain:{value:0}});
  await player.preload('touch-head');
  const history:History={};
  const d=new VoiceDirector(player,{history,random:()=>0});
  assert.ok(d.touch('typing',0));
  assert.equal(d.offer('focus-start',1),false);
  assert.ok(node.at>context.currentTime);
  d.step({now:20,focusing:true,visible:true},{action:'typing',frame:1},{});
  assert.equal(node.stopped,false);
  d.step({now:30,visible:false},{action:'typing',frame:1},{});
  assert.equal(node.stopped,true);
  assert.deepEqual(history,{});
  node.stopped=false;
  const now=Date.now();
  assert.ok(d.touch('typing',now));
  context.currentTime=node.at+.01;sample();
  assert.ok(history['touch-head']!.end>now+350);
  assert.equal(player.cancelBeforeStart(),false);
  assert.equal(layer.active,true);
  player.stop();
  assert.equal(layer.active,false);
  assert.ok(history['touch-head']!.end<=Date.now());
});

test('a silent gesture cannot block pause, partial groups do not celebrate',()=>{
  const r=room();
  timer(r.d,'sync',work(4),0);
  r.step('chin-rest',1,0);
  timer(r.d,'pause',work(4,true),100);
  r.step('chin-rest',4,110);
  timer(r.d,'resume',work(4),200);
  r.step('typing',1,3000);
  assert.deepEqual(r.log,['23A']);
  r.d.timer({state:{settings:{rounds:4,sound:true}},action:'tick',transitioned:true,completed:false},5000,true);
  r.step('typing',1,5001);
  assert.deepEqual(r.log,['23A','18A']);
});

test('timer cues speak across ordinary pose changes even with a touch overlay',()=>{
  for (const action of ['handheld-play','handheld-dock','handheld-pickup','handheld-message','handheld-to-phone',
    'phone-pickup','phone-putdown','phone-putdown-idle','idle-to-phone','idle-message','recline-and-yawn','typing']) {
    const r=room();
    timer(r.d,'start',work(1),0);
    r.d.step({now:50,visible:true,focusing:true},{action,frame:12,touching:action==='typing'},{});
    assert.deepEqual(r.log,['17A'],action);
  }
});

test('late sleep transitions use one 17 line on either wake path; yawn releases only after mouth closes',()=>{
  for (const phone of [false,true]) {
    const r=room();
    timer(r.d,'start',work(1),0);
    function act(action:string,frame:number,now:number) {
      r.d.step({now,visible:true,focusing:true},{action,frame,destination:phone?'phone-reading':'typing'},{});
    }
    act('fall-asleep',95,100);
    act('sleep-breathing',1,12000);
    act('sleep-message',1,12200);
    act('sleep-message',143,16900);
    if(phone)act('wake-to-phone',1,17000);
    assert.deepEqual(r.log,[]);
    if(phone)act('wake-to-phone',26,17850);
    else act('sleep-message',271,21200);
    assert.deepEqual(r.log,['17A']);
  }
  const r=room();
  timer(r.d,'sync',work(1),0);timer(r.d,'pause',work(1,true),1000);
  r.step('recline-and-yawn',155,1100);
  assert.deepEqual(r.log,[]);
  r.step('recline-and-yawn',207,2800);
  assert.deepEqual(r.log,['23A']);
});

test('every ordinary overlay, timer event and phase plays exactly once when eligible',()=>{
  for(const action of ['typing','seated-idle','phone-reading','chin-rest','headphone-listen','typing-to-idle','idle-to-typing',
    'phone-to-typing','phone-pickup','idle-to-phone','phone-putdown','phone-putdown-idle','handheld-pickup','handheld-dock',
    'handheld-play','handheld-to-phone','idle-message','handheld-message']) {
    for(const frame of [1,20,40]){
      for(const [op,expected] of [['start','17A'],['pause','23A'],['resume','24A'],['rest','18A'],['end','18A'],['complete','25A']] as const){
        const r=room();
        if(op!=='start') timer(r.d,'sync',work(op==='complete'?4:1,op==='resume'),0);
        if(op==='rest'||op==='complete') timer(r.d,'tick',op==='rest'?rest(1):undefined,1000);
        else timer(r.d,op,op==='end'?undefined:work(1,op==='pause'),1000);
        r.step(action,frame,1100);r.step(action,frame+3,1200);
        assert.deepEqual(r.log,[expected],[action,frame,op].join(' '));
      }
    }
  }
});

test('manual resume uses the settled cause after hiding and reload, never the raw button',()=>{
  const r=room();
  timer(r.d,'sync',work(1),0);
  timer(r.d,'pause',work(1,true),1000);r.step('typing',1,1000);
  r.d.stop();
  timer(r.d,'resume',work(1),5000);r.step('typing',4,5000);
  assert.deepEqual(r.log,['23A','24A']);
  const reload=room();
  timer(reload.d,'resume',work(1),7000);reload.step('typing',1,7000);
  assert.deepEqual(reload.log,['24A']);
});

test('a focus wake does not substitute 13B if the original cue was cancelled',()=>{
  const r=room();
  timer(r.d,'start',work(1),0);
  r.d.step({now:10,focusing:true,visible:true},{action:'sleep-message',destination:'phone-reading',frame:1},{});
  r.d.stop();
  r.step('wake-to-phone',23,5100,{focusing:true});
  assert.deepEqual(r.log,[]);
});
