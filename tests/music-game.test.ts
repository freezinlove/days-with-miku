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
               prepare = async (file:string) => ({src:'/music/'+file}), files=['a.mp3','b.mp3']) {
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
  const node = {style:{},classList:{toggle:noop},setAttribute:noop,removeAttribute:noop,querySelector(){return this;},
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
      prefs:{get:async()=>({}),set:async()=>{}}, pomodoro:{onChime:noop},
      music:{
        list:async()=>({source,folder,files:folder===playlists[0]!.folder?files:['c.mp3'],playlists}),
        edit:async (_action:string,key:string)=>{folder=key;},
        remember:async (key:string,_file:string,seconds:number)=>{saved.set(key,seconds);},
        tags:async()=>[],onChanged:noop,onAccount:noop,cancelPrepare:async()=>{},timing:async()=>{},warm:async()=>{},
        problem:async()=>'network',prepare:(_folder:string,file:string)=>prepare(file),
      },
    },
    sounds:{musicVolume:()=>.5,radioLevel:{connect:noop,gain:{value:.5}},output:{context}}, onChange:noop,
    api:async (_path:string,body:{playing:boolean})=>{stopped.push(!body.playing);},
  });
  return {music,players,hold:music.gameMusic.holdRadio,starts,stopped,saved,ramps,
    next:()=>click({target:{closest:()=>({dataset:{m:'next'}})}})};
}

test('pause fades before stopping the same player, and rapid resume cancels the delayed pause',async t=>{
  const {music,players,ramps,starts}=radio(t,'local');
  await music.reload();
  await setImmediate();
  const player=players[0]!;
  player.currentTime=35;
  assert.equal(music.transport().volume, .5, 'the routed player applies the room mix exactly once');
  assert.deepEqual(ramps,[[1,.22]]);
  music.toggle();
  t.mock.timers.tick(80);
  assert.equal(player.paused,false);
  assert.equal(music.state().playing,false);
  music.toggle();
  t.mock.timers.tick(400);
  assert.deepEqual(ramps.slice(-2),[[0,.16],[1,.22]]);
  assert.equal(player.paused,false);
  assert.equal(starts.length,1);
  music.toggle();
  t.mock.timers.tick(250);
  assert.ok(player.paused);
  assert.equal(player.src,'/music/a.mp3');
  assert.equal(player.currentTime,35);
  music.setAwayPaused(true);
  music.setAwayPaused(false);
  assert.ok(player.paused,'manual pause wins on focus');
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
  t.mock.timers.tick(200);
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

test('a paused player with no source can preload another playlist after logout',async t=>{
  const files=['a'];
  const {music,starts}=radio(t,'netease',undefined,files);
  await music.reload();
  await setImmediate();
  music.toggle();
  t.mock.timers.tick(250);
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
  t.mock.timers.tick(250);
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
  t.mock.timers.tick(250);
  hold(false);
  hold(false);
  assert.equal(starts.length,2);
  assert.equal(player.currentTime,35);
  hold(true);
  music.toggle();
  hold(false);
  t.mock.timers.tick(250);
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
  t.mock.timers.tick(250);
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
  t.mock.timers.tick(250);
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
  t.mock.timers.tick(250);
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
  t.mock.timers.tick(250);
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
  t.mock.timers.tick(250);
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
