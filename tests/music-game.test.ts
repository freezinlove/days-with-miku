import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createMusic } from '../web/ui/music.js';

const noop = () => {};
function delayedTrack() {
  let resolve!: (value:{src:string})=>void;
  const promise = new Promise<{src:string}>(done=>{resolve=done;});
  return {promise,resolve};
}

// Use the actual four-slot buffer and selection logic, with silent, controllable media.
function radio(t: TestContext, source: 'local'|'netease'|'qq'|'kugou',
               prepare = async (file:string) => ({src:'/music/'+file}), files=['a.mp3','b.mp3'],
               beforeSelect?:()=>Promise<unknown>) {
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  class Player extends EventTarget {
    src = '';
    currentTime = 0;
    duration = 100;
    readyState = 4;
    buffered = {length:1,start:()=>0,end:()=>this.duration};
    paused = true;
    ended = false;
    error?: {code:number};
    constructor() { super(); players.push(this); }
    hasAttribute() { return !!this.src; }
    getAttribute() { return this.src; }
    removeAttribute() { this.src = ''; }
    load() { this.currentTime = 0; this.error = undefined; this.ended = false; }
    pause() {
      if (this.paused) return;
      this.paused = true;
      this.dispatchEvent(new Event('pause'));
    }
    async play() {
      starts.push(this.src);
      this.paused = this.ended = false;
      this.dispatchEvent(new Event('play'));
      this.dispatchEvent(new Event('playing'));
    }
    interrupt() { this.error={code:2}; this.dispatchEvent(new Event('error')); }
  }
  const players: Player[] = [], starts:string[] = [], stopped:boolean[] = [];
  let click!: (e:unknown)=>void;
  const labels=new Map<string,string>();
  const node = {style:{},textContent:'',classList:{toggle:noop},
    setAttribute:(key:string,value:string)=>labels.set(key,value),removeAttribute:noop,querySelector(){return this;},
    addEventListener(name:string, fn:typeof click) { if (name==='click') click=fn; }};
  const mocks = {window:new EventTarget(),document:{getElementById:()=>node},Audio:Player,
    HTMLMediaElement:{HAVE_CURRENT_DATA:2,HAVE_FUTURE_DATA:3},MediaError:{MEDIA_ERR_NETWORK:2,MEDIA_ERR_DECODE:3}};
  for (const [name,value] of Object.entries(mocks)) {
    const old = Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true});
    t.after(()=>{if (old) Object.defineProperty(globalThis,name,old); else Reflect.deleteProperty(globalThis,name);});
  }
  const output = {connect:noop};
  const ramps:number[][]=[];
  const context = {currentTime:0,createGain:()=>({connect:noop,disconnect:noop,
    gain:{value:1,cancelAndHoldAtTime:noop,setValueAtTime:noop,linearRampToValueAtTime:(v:number,t:number)=>ramps.push([v,t])}}),
    createAnalyser:()=>output,createMediaElementSource:()=>output,resume:noop};
  const playlists = [1,2].map(i=>({folder:source+':'+i}));
  let folder=playlists[0]!.folder;
  const saved=new Map<string,number>();
  const music = createMusic({
    desktop:{
      prefs:{set:async()=>{}},
      music:{
        list:async()=>({source,folder,files:folder===playlists[0]!.folder?files:['c.mp3'],playlists}),
        edit:async (_action:string,key:string)=>{await beforeSelect?.();folder=key;},
        remember:async (key:string,_file:string,seconds:number)=>{saved.set(key,seconds);},
        tags:async()=>[],onChanged:noop,onAccount:noop,cancelPrepare:async()=>{},timing:async()=>{},warm:async()=>{},
        problem:async()=>'network',prepare:(_folder:string,file:string)=>prepare(file),
      },
    },
    sounds:{musicVolume:()=>.5,radioLevel:{connect:noop,gain:{value:.5}},output:{context}}, onChange:noop,
    api:async (_path:string,body:{playing:boolean})=>{stopped.push(!body.playing);},
  });
  return {music,players,hold:music.gameMusic.holdRadio,starts,stopped,saved,ramps,labels,node,
    prev:()=>click({target:{closest:()=>({dataset:{m:'prev'}})}}),
    next:()=>click({target:{closest:()=>({dataset:{m:'next'}})}})};
}

test('pause fades before stopping the same player, and rapid resume cancels the delayed pause',async t=>{
  const {music,players,ramps,starts}=radio(t,'local');
  await music.reload();
  await setImmediate();
  const player=players[0]!;
  player.currentTime=35;
  assert.equal(music.transport().volume, .5, 'the routed player applies the room mix exactly once');
  assert.deepEqual(ramps,[[1,.3]]);
  music.toggle();
  t.mock.timers.tick(80);
  assert.equal(player.paused,false);
  assert.equal(music.state().playing,false);
  music.toggle();
  t.mock.timers.tick(400);
  assert.deepEqual(ramps.slice(-2),[[0,.3],[1,.3]]);
  assert.equal(player.paused,false);
  assert.equal(starts.length,1);
  music.toggle();
  t.mock.timers.tick(299);
  assert.equal(player.paused,false);
  t.mock.timers.tick(1);
  assert.ok(player.paused);
  assert.equal(player.src,'/music/a.mp3');
  assert.equal(player.currentTime,35);
  music.setAwayPaused(true);
  music.setAwayPaused(false);
  assert.ok(player.paused,'manual pause wins on focus');
});

test('previous switches an established track even when paused and the crossfade takes 300 ms',async t=>{
  let now=0;
  t.mock.method(performance,'now',()=>now);
  const {music,prev,players}=radio(t,'local');
  await music.reload();await setImmediate();
  players[0]!.currentTime=35;
  prev();await setImmediate();
  assert.equal(music.state().activeFile,'b.mp3');
  now=150;t.mock.timers.tick(150);
  assert.equal(music.transport().volume,.25);
  now=315;t.mock.timers.tick(165);
  assert.equal(music.transport().volume,.5);
  assert.ok(players[0]!.paused);
  players[1]!.currentTime=13;
  music.toggle();t.mock.timers.tick(320);
  prev();await setImmediate();
  assert.equal(music.state().activeFile,'a.mp3');
  assert.ok(music.state().playing);
});

test('a slow third choice cannot cut short an ongoing crossfade',async t=>{
  let now=0;
  t.mock.method(performance,'now',()=>now);
  const late=delayedTrack();
  const {music,players}=radio(t,'qq',file=>file==='c'?late.promise:Promise.resolve({src:'/'+file}),['a','b','c']);
  await music.reload();await setImmediate();
  await music.play(1);
  now=50;t.mock.timers.tick(50);
  const before=music.transport().volume;
  const loading=music.play(2);
  assert.equal(music.transport().volume,before);
  assert.ok(!players[0]!.paused);
  now=150;t.mock.timers.tick(100);
  assert.equal(music.transport().volume,.25);
  now=320;t.mock.timers.tick(170);
  assert.ok(players[0]!.paused);
  late.resolve({src:'/c'});await loading;
  now=640;t.mock.timers.tick(320);
  assert.deepEqual(players.filter(p=>!p.paused).map(p=>p.src),['/c']);
});

test('cancelling before the playlist arrives defers audio until another Play',async t=>{
  const gate=delayedTrack(), requested:string[]=[];
  const {music,labels}=radio(t,'qq',async file=>{
    requested.push(file);return {src:'/'+file};
  },undefined,()=>gate.promise);
  await music.reload();await setImmediate();
  music.toggle();t.mock.timers.tick(320);
  const loading=music.selectPlaylist('qq:2',{play:true});
  assert.equal(labels.get('aria-label'),'取消加载');
  music.toggle();
  assert.equal(music.state().pending,false);
  gate.resolve({src:''});await loading;await setImmediate();
  assert.deepEqual(requested,['a.mp3']);
  assert.equal(music.state().playing,false);
  music.toggle();await setImmediate();
  assert.equal(music.state().activeFile,'c.mp3');
  assert.deepEqual(requested,['a.mp3','c.mp3']);
});

test('failed playlist Play cannot restart a manually paused old track on focus',async t=>{
  const {music,players,starts,hold}=radio(t,'qq',undefined,undefined,async()=>{throw Error('playlist unavailable');});
  await music.reload();await setImmediate();
  music.toggle();t.mock.timers.tick(320);
  await assert.rejects(music.selectPlaylist('qq:2',{play:true}),/playlist unavailable/);
  music.setAwayPaused(true);t.mock.timers.tick(320);music.setAwayPaused(false);
  assert.ok(players[0]!.paused);
  assert.deepEqual(starts,['/music/a.mp3']);
  music.toggle();
  await assert.rejects(music.selectPlaylist('qq:2',{play:true}),/playlist unavailable/);
  hold(true);t.mock.timers.tick(320);hold(false);
  assert.ok(music.state().playing,'an old track still playing during the failure should resume');
});

test('shuffle Previous includes manual track choices made on the CRT',async t=>{
  t.mock.method(Math,'random',()=>.01);
  const {music,prev}=radio(t,'local',undefined,['a','b','c','d']);
  await music.reload();await setImmediate();
  await music.setMode('shuffle');
  await music.play(2);
  await music.play(3);
  prev();await setImmediate();
  assert.equal(music.state().activeFile,'c');
  prev();await setImmediate();
  assert.equal(music.state().activeFile,'a');
});

test('focus and game holds can be released in either order, including startup in the background',async t=>{
  const requests:string[]=[];
  const {music,hold,players,starts}=radio(t,'kugou',async file=>{
    requests.push(file);
    return {src:'/'+file};
  });
  music.setAwayPaused(true);
  await music.reload();
  assert.equal(requests.length,0);
  music.setAwayPaused(false);
  await setImmediate();
  players[0]!.currentTime=29;
  for (const first of [true,false]) {
    hold(true);
    music.setAwayPaused(true);
    t.mock.timers.tick(300);
    const before=starts.length;
    if (first) hold(false); else music.setAwayPaused(false);
    assert.ok(players[0]!.paused);
    assert.equal(starts.length,before);
    if (first) music.setAwayPaused(false); else hold(false);
    assert.equal(starts.length,before+1);
    assert.equal(players[0]!.currentTime,29);
  }
  assert.deepEqual(requests,['a.mp3']);
});

test('a candidate ready inside a pause fade cannot leave the old song running in the recent slot',async t=>{
  const late=delayedTrack();
  const {music,players}=radio(t,'qq',file=>file==='b.mp3'?late.promise:Promise.resolve({src:'/a'}));
  await music.reload();
  await setImmediate();
  const loading=music.play(1);
  music.toggle();
  t.mock.timers.tick(40);
  late.resolve({src:'/b'});
  await loading;
  assert.equal(players[0]!.paused,false,'the old track is still fading');
  t.mock.timers.tick(270);
  assert.ok(players.every(player=>player.paused));
  assert.equal(music.state().activeFile,'b.mp3');
  music.toggle();
  await setImmediate();
  assert.deepEqual(players.filter(p=>!p.paused).map(p=>p.src),['/b']);
});

test('removing a paused file leaves Play available even while the successor would be slow',async t=>{
  const files=['a','b'], late=delayedTrack(), requests:string[]=[];
  const {music,starts}=radio(t,'local',async file=>{
    requests.push(file);
    return file==='a' ? {src:'/a'} : late.promise;
  },files);
  await music.reload();
  await setImmediate();
  music.toggle();
  t.mock.timers.tick(300);
  files.shift();
  await music.reload();
  assert.deepEqual(requests,['a']);
  assert.equal(music.state().pending,false);
  music.toggle();
  late.resolve({src:'/b'});
  await setImmediate();
  assert.deepEqual(starts,['/a','/b']);
  assert.equal(music.state().activeFile,'b');
});

test('explicit playlist Play starts once; CRT browsing and background holds preserve intent',async t=>{
  const {music,hold,starts}=radio(t,'local');
  await music.reload();await setImmediate();
  music.toggle(); t.mock.timers.tick(320);
  await music.switchPlaylist(1);await setImmediate();
  assert.equal(music.state().playing,false);
  await music.selectPlaylist('local:1',{play:true});await setImmediate();
  assert.equal(music.state().playing,true);
  music.toggle(); t.mock.timers.tick(320);
  hold(true);
  await music.selectPlaylist('local:2',{play:true});await setImmediate();
  assert.equal(starts.length,2);
  hold(false);await setImmediate();
  assert.equal(starts.at(-1),'/music/c.mp3');
  assert.equal(music.state().playing,true);
});

test('a deferred track has no progress from the paused previous song',async t=>{
  const {music,players,hold,node,next}=radio(t,'netease');
  await music.reload();await setImmediate();
  players[0]!.currentTime=49;
  hold(true);t.mock.timers.tick(320);
  assert.match(node.textContent,/电台已暂停/);
  next();music.toggle();hold(false);
  assert.equal(node.textContent,'待播 · b');
  assert.equal(music.state().progress,0);
  assert.equal(music.state().activeFile,'a.mp3');
  music.toggle();await setImmediate();
  assert.equal(music.state().activeFile,'b.mp3');
  assert.equal(music.state().progress,0);
});

test('when the outgoing song ends during a slow switch, cancel rejects late playback',async t=>{
  const late=delayedTrack();
  const {music,players,starts,labels,node}=radio(t,'kugou',file=>file==='a.mp3'?Promise.resolve({src:'/a'}):late.promise);
  await music.reload();await setImmediate();
  const request=music.play(1);
  assert.equal(labels.get('aria-label'),'暂停');
  assert.match(node.textContent,/^a .*正在加载/);
  const old=players[0]!;
  old.ended=old.paused=true;
  old.currentTime=100;
  old.dispatchEvent(new Event('ended'));
  assert.equal(labels.get('aria-label'),'取消加载');
  assert.equal(labels.get('href'),'#stop');
  assert.equal(music.state().progress,0);
  music.toggle();
  late.resolve({src:'/b'});await request;
  assert.deepEqual(starts,['/a']);
  assert.equal(music.state().pending,false);
  assert.equal(music.state().playing,false);
});

test('a paused player with no source can preload another playlist after logout',async t=>{
  const files=['a'];
  const {music,starts}=radio(t,'netease',undefined,files);
  await music.reload();
  await setImmediate();
  music.toggle();
  t.mock.timers.tick(320);
  files.pop();
  await music.reload();
  await music.selectPlaylist('netease:2');
  await setImmediate();
  assert.equal(music.state().activeFolder,'netease:2');
  assert.equal(music.state().pending,false);
  assert.deepEqual(starts,['/music/a']);
  music.toggle();
  assert.equal(music.state().playing,true);
  assert.deepEqual(starts,['/music/a','/music/c.mp3']);
});

test('Play during a paused playlist handoff waits for the candidate instead of cancelling it',async t=>{
  const files=['a'], late=delayedTrack();
  const {music,starts}=radio(t,'qq',file=>file==='a'?Promise.resolve({src:'/a'}):late.promise,files);
  await music.reload();
  await setImmediate();
  music.toggle();
  t.mock.timers.tick(320);
  files.pop();
  await music.reload();
  await music.selectPlaylist('qq:2');
  assert.ok(music.state().pending);
  music.toggle();
  late.resolve({src:'/c'});
  await setImmediate();
  assert.deepEqual(starts,['/a','/c']);
  assert.equal(music.state().activeFolder,'qq:2');
});

test('an expired manually paused stream waits for play and restores its position',async t=>{
  const requests:string[]=[];
  const {music,players}=radio(t,'qq',async file=>{
    requests.push(file);
    return {src:'/music/'+file+'?request='+requests.length};
  });
  await music.reload();
  await setImmediate();
  const first=players[0]!;
  first.currentTime=31;
  music.toggle();
  t.mock.timers.tick(300);
  first.interrupt();
  await setImmediate();
  assert.deepEqual(requests,['a.mp3']);
  assert.ok(first.paused && first.hasAttribute());
  music.toggle();
  await setImmediate();
  assert.equal(players.find(p=>!p.paused)?.currentTime,31);
  assert.deepEqual(requests,['a.mp3','a.mp3']);
});

test('a new game hold during a fade cannot leave a late pause on the resumed player',async t=>{
  const {music,hold,players,starts}=radio(t,'local');
  await music.reload();
  await setImmediate();
  hold(true);
  t.mock.timers.tick(80);
  music.setAwayPaused(true);
  hold(false);
  t.mock.timers.tick(30);
  music.setAwayPaused(false);
  t.mock.timers.tick(400);
  assert.ok(!players[0]!.paused && music.state().playing);
  assert.equal(starts.length,1);
});

for (const source of ['netease','qq','kugou'] as const) {
  test(source+' 50 shuffle skips exhaust the same two preloads only once',async t=>{
    t.mock.method(Math,'random',()=>.01);
    const files=Array.from({length:100},(_,i)=>'track'+i);
    const {music,players,next,prev,hold,starts}=radio(t,source,undefined,files);
    await music.reload();await setImmediate();
    await music.setMode('shuffle');
    players[0]!.currentTime=7;
    for(let i=0;i<2;i++) {
      players[0]!.dispatchEvent(new Event('timeupdate'));await setImmediate();
    }
    hold(true); t.mock.timers.tick(320);
    for(let i=1;i<=50;i++) {next();assert.equal(music.state().index,i);}
    prev();
    assert.equal(music.state().index,49);
    assert.deepEqual(starts,['/music/track0']);
    hold(false);await setImmediate();
    assert.deepEqual(starts,['/music/track0','/music/track49']);
  });
  test(source+' shuffle advances both preloads during a game without starting either',async t=>{
    t.mock.method(Math,'random',()=>.01);
    const {music,players,next,hold,starts}=radio(t,source,undefined,['a','b','c','d']);
    await music.reload();
    await setImmediate();
    await music.setMode('shuffle');
    players[0]!.currentTime=7;
    for (let i=0;i<2;i++) {
      players[0]!.dispatchEvent(new Event('timeupdate'));
      await setImmediate();
    }
    assert.equal(players.length,3);
    hold(true);
    t.mock.timers.tick(300);
    next(); assert.equal(music.state().index,1);
    next(); assert.equal(music.state().index,2);
    assert.ok(players.every(p=>p.paused));
    hold(false);
    await setImmediate();
    assert.deepEqual(starts,['/music/a','/music/c']);
    assert.equal(music.state().activeFile,'c');
  });
}

test('runner keeps the local playhead and honours pause and track choices made while held',async t=>{
  const {music,players,hold,starts,stopped}=radio(t,'local');
  await music.reload();
  await setImmediate();
  const player=players[0]!;
  player.currentTime=35;
  hold(true);
  hold(true);
  assert.equal(music.state().playing,false);
  assert.equal(stopped.at(-1),true);
  t.mock.timers.tick(320);
  hold(false);
  hold(false);
  assert.equal(starts.length,2);
  assert.equal(player.currentTime,35);
  hold(true);
  music.toggle();
  hold(false);
  t.mock.timers.tick(320);
  assert.equal(player.paused,true);
  hold(true);
  await music.play(1);
  assert.equal(starts.length,2,'changing the song must not start any player during the game');
  hold(false);
  await setImmediate();
  assert.equal(starts.at(-1),'/music/b.mp3');
  assert.equal(music.state().playing,true);
});

test('runner cancels QQ startup timer and stale resolution cannot take over after a skip',async t=>{
  const first=delayedTrack();
  const {music,starts,hold}=radio(t,'qq',file=>file==='a.mp3'?first.promise:Promise.resolve({src:'/b'}));
  await music.reload();
  assert.equal(music.state().pending,true);
  hold(true);
  assert.equal(music.state().pending,false);
  t.mock.timers.tick(21_000);
  assert.equal(music.state().playbackError,false);
  await music.play(1);
  assert.equal(starts.length,0);
  hold(false);
  await setImmediate();
  first.resolve({src:'/stale'});
  await setImmediate();
  assert.deepEqual(starts,['/b']);
  assert.equal(music.state().activeFile,'b.mp3');
  assert.equal(music.state().playing,true);
});

test('runner preserves NetEase preloading and resumes failed streams only when requested',async t=>{
  const requests:string[]=[];
  const {music,players,hold}=radio(t,'netease',async file=>{
    requests.push(file);
    return {src:'/'+file};
  });
  await music.reload();
  await setImmediate();
  const a=players[0]!;
  a.currentTime=10;
  a.dispatchEvent(new Event('timeupdate'));
  await setImmediate();
  hold(true);
  hold(false);
  a.ended = a.paused = true;
  a.dispatchEvent(new Event('ended'));
  await setImmediate();
  assert.deepEqual(requests,['a.mp3','b.mp3']);
  assert.equal(music.state().activeFile,'b.mp3');
  const b=players.find(p=>!p.paused)!;
  b.currentTime=17;
  b.dispatchEvent(new Event('waiting'));
  assert.equal(music.state().pending,true);
  hold(true);
  b.interrupt();
  t.mock.timers.tick(320);
  await setImmediate();
  assert.equal(music.state().pending,false);
  hold(false);
  await setImmediate();
  assert.deepEqual(requests,['a.mp3','b.mp3','b.mp3']);
  const resumed=players.find(p=>!p.paused)!;
  assert.equal(resumed.currentTime,17);
  resumed.currentTime=22;
  hold(true);
  music.toggle();
  resumed.interrupt();
  hold(false);
  t.mock.timers.tick(320);
  await setImmediate();
  assert.ok(players.every(p=>p.paused));
  assert.equal(requests.length,3);
  music.toggle();
  await setImmediate();
  assert.equal(players.find(p=>!p.paused)?.currentTime,22);
});

test('runner stops both sides of a Kugou crossfade and keeps each playlist position',async t=>{
  const {music,players,hold,saved}=radio(t,'kugou');
  await music.reload();
  await setImmediate();
  await music.play(1);
  assert.equal(players.filter(p=>!p.paused).length,2);
  players[1]!.currentTime=24;
  hold(true);
  t.mock.timers.tick(300);
  assert.ok(players.every(p=>p.paused));
  hold(false);
  await setImmediate();
  assert.deepEqual(players.filter(p=>!p.paused).map(p=>p.src),['/music/b.mp3']);
  hold(true);
  await music.selectPlaylist('kugou:2');
  t.mock.timers.tick(320);
  await setImmediate();
  assert.equal(saved.get('kugou:1'),24);
  assert.ok(players.every(p=>p.paused));
  hold(false);
  await setImmediate();
  assert.equal(music.state().activeFile,'c.mp3');
  await music.selectPlaylist('kugou:1');
  await setImmediate();
  assert.equal(music.state().activeFile,'b.mp3');
  assert.equal(music.state().progress,.24);
});

test('runner parks an audible song even with a delayed candidate and respects the last selection',async t=>{
  const late=delayedTrack();
  const {music,players,hold,starts}=radio(t,'qq',file=>file==='b.mp3'?late.promise:Promise.resolve({src:'/a'}));
  await music.reload();
  await setImmediate();
  const loading=music.play(1);
  assert.ok(music.state().pending && music.state().playing);
  hold(true);
  await music.play(0);
  late.resolve({src:'/stale'});
  await loading;
  t.mock.timers.tick(320);
  assert.ok(players.every(p=>p.paused));
  assert.deepEqual(starts,['/a']);
  hold(false);
  await setImmediate();
  assert.deepEqual(starts,['/a','/a']);
});

test('a paused selection survives leaving the game and plays the selected song on demand',async t=>{
  const requests:string[]=[];
  const {music,players,hold,starts}=radio(t,'netease',async file=>{
    requests.push(file);
    return {src:'/music/'+file};
  });
  await music.reload();
  await setImmediate();
  hold(true);
  await music.play(1);
  music.toggle();
  hold(false);
  t.mock.timers.tick(320);
  await setImmediate();
  assert.ok(players.every(p=>p.paused));
  assert.deepEqual(requests,['a.mp3']);
  assert.deepEqual(starts,['/music/a.mp3']);
  music.toggle();
  await setImmediate();
  assert.deepEqual(requests,['a.mp3','b.mp3']);
  assert.deepEqual(starts,['/music/a.mp3','/music/b.mp3']);
  assert.equal(music.state().activeFile,'b.mp3');
});
