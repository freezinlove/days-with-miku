import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { edge, keyboard, slotFor } from '../web/pet/keyboard.js';
import { mouseOnPad, petMotion } from '../web/director/pet.js';
import { createAttention } from '../web/app/attention.js';
import { EventEmitter } from 'node:events';
import { desktopPresence, presenceSync } from '../desktop/presence.js';
import { Presence } from '../src/work/presence.js';
import { WorkStore } from '../src/work/store.js';
import type { PresenceRequest } from '../src/protocol.js';

test('100 room and pet handoffs count continuously, while lock and sleep count nothing',async t=>{
  const db=new WorkStore(':memory:');
  const clock=new Presence(db,0);
  let now=0, focused=true, surface='away', transitions=0;
  const power=Object.assign(new EventEmitter(),{getSystemIdleState:()=>'active'});
  const room=Object.assign(new EventEmitter(),{
    webContents:Object.assign(new EventEmitter(),{send(){}}),
    isVisible:()=>true,isMinimized:()=>false,isEnabled:()=>true,isDestroyed:()=>false,isFocused:()=>focused,
  });
  const main=desktopPresence(async ({state}:PresenceRequest)=>{
    clock.report(state,now);
    transitions++;
  },power,()=>surface);
  t.after(()=>{main.close();db.close();});
  main.bind(room);
  main.visible(true);
  main.connect('test');
  await Promise.resolve();
  for(let i=0;i<100;i++){
    focused=false;surface='starting';room.emit('blur');
    now+=200;
    surface='pet';main.updatePresence();
    await Promise.resolve();
    assert(clock.petVisible);
    now+=9800;
    focused=true;surface='away';room.emit('focus');
    await Promise.resolve();
    assert(clock.here);
    now+=10000;
  }
  focused=false;surface='starting';room.emit('blur');
  now+=100;
  focused=true;surface='away';room.emit('focus');
  assert.equal(transitions,201);
  for(const [off,on] of [['lock-screen','unlock-screen'],['suspend','resume']] as const){
    power.emit(off);
    await Promise.resolve();
    now+=60000;
    power.emit(on);
    await Promise.resolve();
  }
  assert.equal(clock.history('0001-01-01','9999-12-31',now).totalMs,2000100);
});

test('a failed presence write retries only the latest state, with capped backoff and fresh ownership',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const calls:string[]=[];
  let fail=true;
  const sync=presenceSync(async ({state,composerId}:{state:string;composerId:string})=>{
    calls.push(composerId+':'+state);
    if (fail) throw Error('offline');
  });
  const advance=async (ms:number)=>{t.mock.timers.tick(ms);await Promise.resolve();};
  sync.set('here');
  sync.connect('one');
  await advance(0);
  for(const [i,delay] of [1000,2000,5000,10000,10000].entries()) {
    await advance(delay-1);
    assert.equal(calls.length,i+1);
    await advance(1);
    assert.equal(calls.length,i+2);
  }
  fail=false;
  sync.set('pet');
  await advance(0);
  sync.set('pet');
  await advance(30000);
  assert.equal(calls.length,7);
  assert.equal(calls.at(-1),'one:pet');
  sync.connect(undefined);
  sync.set('away');
  sync.connect('two');
  await advance(0);
  assert.equal(calls.at(-1),'two:away');
});

test('one presence request in flight; a failed hide cannot leave the pet visible',async()=>{
  const calls:string[]=[];
  let reject!:()=>void;
  const sync=presenceSync(({state}:{state:string})=>{
    calls.push(state);
    if (state==='away') return new Promise<void>((_,fail)=>{reject=fail;});
    return Promise.resolve();
  });
  sync.set('pet');
  sync.connect('owner');
  await Promise.resolve();
  sync.set('away');
  sync.set('pet');
  sync.set('here');
  assert.deepEqual(calls,['pet','away']);
  reject();
  await Promise.resolve();
  assert.deepEqual(calls,['pet','away','here']);
});

test('CRT deferral is local, handoff keeps the same deadline and privacy discards previews',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const attention=createAttention();
  const items=[{key:'a',peek:'one'}];
  attention.update(items,undefined,true);
  attention.setSurface('pet');
  assert.equal(attention.state.text,'one');
  items.push({key:'b',peek:'two'});
  attention.update(items,undefined,true);
  t.mock.timers.tick(2000);
  attention.setSurface('room');
  attention.setSurface('pet');
  assert.equal(attention.state.text,'two');
  t.mock.timers.tick(4000);
  assert.equal(attention.state.text,'');
  attention.setSurface('room');
  items.push({key:'c',peek:'hidden'});
  attention.update(items,undefined,true);
  attention.setSurface('private');
  items.push({key:'d',peek:'locked'});
  attention.update(items);
  attention.setSurface('pet');
  assert.equal(attention.state.text,'');
  assert.equal(attention.state.badge,'4');
});

test('a visible standalone error clears without a badge, while approval and storage stay actionable',()=>{
  const a=createAttention();
  const error={urgent:true,key:'error'};
  a.update([error]);
  assert.equal(a.state.count,0);
  assert.equal(a.urgent(),error);
  a.read(()=>true);
  assert.equal(a.urgent(),undefined);
  for(const item of [{urgent:true,key:'ask',ask:{}},{urgent:true,key:'storage-error'}]){
    a.update([item]);
    a.read(()=>true);
    assert.equal(a.urgent(),item);
  }
});

test('one preview timer drives both surfaces, never replays history and reads only visible bubbles',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const events:string[]=[];
  const attention=createAttention();
  const second:string[]=[];
  attention.subscribe(({badge,text}:{badge:string;text:string})=>events.push(badge+' '+text));
  attention.subscribe(({badge,text}:{badge:string;text:string})=>second.push(badge+' '+text));
  const list=[{key:'0',peek:'以前的消息',history:true}];
  attention.update(list);
  list.push({key:'1',peek:'你好',history:false});
  attention.update(list);
  t.mock.timers.tick(1800);
  list.push({key:'2',peek:'来看花吧',history:false});
  attention.update(list);
  t.mock.timers.tick(4500);
  assert.deepEqual(events,['0 ','1 你好','2 来看花吧']);
  attention.read((key:string)=>key==='1');
  assert.equal(events.at(-1),'1 来看花吧');
  t.mock.timers.tick(1500);
  assert.equal(events.at(-1),'1 ');
  attention.update(list);
  assert.equal(events.length,5);
  attention.read(()=>true);
  assert.equal(events.at(-1),'0 ');
  const deferred=[{key:'crt',peek:'新纪录'}];
  attention.update(deferred,undefined,true);
  t.mock.timers.tick(6500);
  assert.equal(events.at(-1),'1 ');
  attention.update(deferred);
  assert.equal(events.at(-1),'1 新纪录');
  attention.update(Array.from({length:100},(_,n)=>({key:'new'+n,peek:'同一句'})));
  assert.equal(events.at(-1),'99+ 同一句');
  attention.read(()=>true);
  assert.deepEqual(second,events);
});

const w=slotFor('KeyW'), d=slotFor('KeyD');
test('the entire desktop maps continuously onto both pad axes from Fufu’s perspective',()=>{
  assert.deepEqual(mouseOnPad(0,0),{x:208,y:549,scale:1});
  for (const fixed of [-1,-.5,0,.5,1]) {
    for(let i=-100;i<100;i++) {
      const a=mouseOnPad(i/100,fixed), b=mouseOnPad((i+1)/100,fixed);
      const c=mouseOnPad(fixed,i/100), e=mouseOnPad(fixed,(i+1)/100);
      assert(b.x<a.x && b.y<a.y && e.x>c.x && e.y<c.y);
    }
  }
});
test('fore/aft speed is continuous at the centre and both ends of the blend',()=>{
  const h=.00001;
  for(const x of [-1,0,1]) for(const y of [-.25,0,.25]) {
    const a=mouseOnPad(x,y-h), b=mouseOnPad(x,y), c=mouseOnPad(x,y+h);
    for(const axis of ['x','y'] as const) {
      assert(Math.abs((c[axis]-b[axis])-(b[axis]-a[axis]))/h<.01);
    }
  }
});
test('pad travel stays balanced, preserving fore/aft stops and subtle foreshortening',()=>{
  for (const [y,x0,y0] of [[-1,180,566],[0,208,549],[1,264,515]] as const) {
    const left=mouseOnPad(-1,y), mid=mouseOnPad(0,y), right=mouseOnPad(1,y);
    assert.equal(mid.x,x0);
    assert.equal(mid.y,y0);
    assert.equal(left.x-mid.x,mid.x-right.x);
    assert.equal(left.y-mid.y,mid.y-right.y);
    assert(left.x-right.x>=170 && left.x-right.x<=190);
    assert(left.scale<=1.08 && right.scale>=.92);
  }
  for(const x of [-1,0,1]) {
    const near=mouseOnPad(x,-1), far=mouseOnPad(x,1);
    assert(near.scale>far.scale);
    assert(near.x>70 && far.x<370);
  }
});
function simulate(reduced=false) {
  const m=petMotion(keyboard,reduced);
  let now=0;
  return {
    pose:m.pose,
    send(down:number[]=[],hits:number[]=[],beat=false,x=0,y=0,mask=0,pressed=0,wheel=0) {
      m.input([x,y,down,hits,beat,mask,pressed,wheel],now);
    },
    pat:()=>m.touch(now),
    advance(ms:number) {
      let active=false;
      for (const end=now+ms;now<end;) { now+=Math.min(8,end-now); active=m.step(now); }
      return active;
    },
  };
}

test('Fufu keeps the compact layout on a receding desk plane',()=>{
  assert.deepEqual(keyboard.map(k=>k.label),['','Ctrl',...'FDSA','Shift',...'REWQ','Tab',...'54321']);
  assert.equal(slotFor('Digit6'),-1);
  assert.equal(slotFor('Digit7'),-1);
  const rows=[keyboard[0]!,keyboard[2]!,keyboard[7]!,keyboard[12]!];
  const slopes=rows.map(k=>k.shape[1]/k.shape[0]);
  assert(slopes.every((v,i)=>v>(i ? slopes[i-1]! : edge(1)-edge(0))));
  assert(keyboard.every(k=>k.y>edge(k.x) && k.shape[0]<0 && k.shape[3]<0));
  const f=keyboard[slotFor('KeyF')]!, r=keyboard[slotFor('KeyR')]!;
  assert(r.x<f.x && Math.abs(r.shape[0])>Math.abs(f.shape[0]));
  assert(Math.abs(r.shape[3])>Math.abs(f.shape[3]));
  const s=keyboard[slotFor('KeyS')]!;
  assert(keyboard[d]!.x<s.x && s.x<keyboard[slotFor('KeyA')]!.x);
  assert(keyboard[w]!.y>s.y && keyboard[w]!.x<s.x);
  assert.equal(slotFor('KeyZ'),-1);
});

test('a chord keeps its other hand target on release and a short tap survives one input frame',()=>{
  const {pose,send,advance}=simulate();
  send([w],[w]);advance(36);
  send([w,d],[d]);advance(144);
  assert.deepEqual(pose.lit,new Set([w,d]));
  assert(Math.abs(pose.palmX-keyboard[d]!.x)<9);
  send([w]);advance(280);
  assert.deepEqual(pose.lit,new Set([w]));
  assert(Math.abs(pose.palmY+20-keyboard[w]!.y)<1);
  send([],[d]);advance(48);
  assert(pose.lit.has(d));
  assert.equal(advance(2100),false);
  assert.equal(pose.lit.size,0);
  assert.equal(pose.bob,0);
  send([],[],true);advance(64);
  assert(pose.bob>1 && pose.lit.size===0);
});

test('a fast re-press in the same input frame moves the palm back to the newest key',()=>{
  const {pose,send,advance}=simulate();
  send([w,d],[w,d]);advance(180);
  assert(Math.abs(pose.palmX-keyboard[d]!.x)<9);
  send([d,w],[w]);advance(240);
  assert(Math.abs(pose.palmX-keyboard[w]!.x)<9);
  assert.deepEqual(pose.lit,new Set([w,d]));
  send([d]);advance(240);
  assert(Math.abs(pose.palmX-keyboard[d]!.x)<9);
  assert.deepEqual(pose.lit,new Set([d]));
});

test('each mouse button keeps its own 88ms tap without cancelling held buttons',()=>{
  const {pose,send,advance}=simulate();
  send([],[],false,0,0,0,1);
  advance(65);
  send([],[],false,0,0,2,2);
  advance(22);
  assert.equal(pose.buttons,3);
  advance(1);
  assert.equal(pose.buttons,2);
  send([],[],false,0,0,2,4|8|16);
  advance(87);
  assert.equal(pose.buttons,30);
  advance(1);
  assert.equal(pose.buttons,2);
  send();
  assert(!advance(1000));
  assert.equal(pose.buttons,0);
});

test('independent springs, button edges and wheel settle without a continuous animation loop',()=>{
  const {pose,send,advance,pat}=simulate();
  send([],[],false,1,-1,0,3,-1);
  assert(advance(64));
  assert(pose.x>0 && pose.y<0 && pose.fringe!==0 && pose.left!==pose.right);
  assert.equal(pose.buttons,3);
  assert.equal(pose.wheel,-1);
  advance(130);
  assert.equal(pose.buttons,0);
  assert.equal(pose.wheel,0);
  pat();advance(230);
  assert(pose.pat>.9);
  send();
  assert(!advance(3000));
  for (const v of [pose.x,pose.y,pose.left,pose.right,pose.fringe,pose.pat]) assert.equal(v,0);
});

const hairParts=['left','leftTip','right','rightTip','fringe','lockL','lockR'] as const;

test('each lower tail lags its middle on a reversal while the bangs and cheek locks move independently',()=>{
  const {pose,send,advance}=simulate();
  send([],[],false,1);
  advance(88);
  assert(pose.leftTip<pose.left && pose.rightTip<pose.right);
  send([],[],false,-1);
  advance(56);
  assert(pose.left>0 && pose.leftTip<0);
  assert(pose.right>0 && pose.rightTip<0);
  assert(pose.fringe>0 && pose.lockL!==pose.lockR);
  assert(!advance(2000));
  assert.equal(pose.x,-1);
  for (const name of hairParts) assert.equal(pose[name],0);
});

test('typing spreads the tails, repeated pats keep the expression and everything returns to rest',()=>{
  const {pose,send,advance,pat}=simulate();
  send([],[w]);advance(96);
  assert(pose.bob>0 && pose.leftTip<0 && pose.rightTip>0 && pose.fringe!==0);
  assert(!advance(1700));
  pat();advance(240);
  const first=pose.bob;
  assert(pose.pat>.9 && first>0);
  pat();advance(40);
  assert(pose.pat>.9 && pose.bob>first);
  assert(!advance(2000));
  for (const name of [...hairParts,'tilt','bob','pat'] as const) assert.equal(pose[name],0);
});

test('rapid input with dropped frames stays bounded and settles without queued impulses',()=>{
  const m=petMotion(keyboard);
  let now=0;
  for(let i=0;i<200;i++) {
    m.input([i%2 ? 1 : -1, i%3 ? -1 : 1, [], [w], false, 0, 1, 0],now);
    if (i%4===0) m.touch(now);
    now+=i%5===0 ? 125 : 16;
    m.step(now);
    for(const name of hairParts) assert(Math.abs(m.pose[name])<=62);
    assert(Math.abs(m.pose.bob)<40);
  }
  m.input([0,0,[],[],false,0,0,0],now);
  for (let i=0;i<120;i++) m.step(now+=16);
  assert(!m.step(now+16));
});

test('reduced motion preserves key and mouse state without secondary movements',()=>{
  const {pose,send,advance}=simulate(true);
  send([d],[d],false,-1,1,1,1);
  advance(200);
  assert.equal(pose.buttons,1);
  assert.deepEqual(pose.lit,new Set([d]));
  for (const name of [...hairParts,'tilt','bob'] as const) assert.equal(pose[name],0);
});

test('Windows adapter coalesces taps, suppresses repeats and never sends identities outside the grid',
  {skip:process.platform!=='win32'},()=>{
    const code = `
import runpy, json
from types import SimpleNamespace
m=runpy.run_path('desktop/pet-input.py')
assert m['blocked'](None, SimpleNamespace(SHQueryUserNotificationState=lambda _: -1))
assert m['blocked'](SimpleNamespace(GetForegroundWindow=lambda: 0), SimpleNamespace(SHQueryUserNotificationState=lambda _: 0))
assert [m['axis'](x, -1920, 3840) for x in [-1920,1919]] == [-1,1]
assert m['axis'](1918,-1920,3840)<1
assert m['axis'](0,0,1)==0
state=m['Lights']()
key=m['Keyboard']
state.keyboard(key(17,0))
state.keyboard(key(32,0))
state.keyboard(key(32,1))
state.keyboard(key(44,0))
state.mouse(m['Mouse'](0,0,0x403,-120))
first=state.frame(.5,-.5)
state.keyboard(key(17,0))
second=state.frame(0,0)
state.reset()
empty=state.frame(0,0)
for scan in [29, 42, 15, 33, 2, 7, 8]: state.keyboard(key(scan,0))
print(json.dumps([first,second,empty,state.frame(0,0)]))
`;
    const data=execFileSync('python',['-I','-B','-S','-c',code],{encoding:'utf8',windowsHide:true});
    const mapped=['ControlLeft','ShiftLeft','Tab','KeyF','Digit1'].map(slotFor);
    assert.deepEqual(JSON.parse(data),[
      [.5,-.5,[w],[w,d],true,0,1,-1],[0,0,[w],[],false,0,0,0],[0,0,[],[],false,0,0,0],
      [0,0,mapped,mapped,true,0,0,0],
    ]);
  });
