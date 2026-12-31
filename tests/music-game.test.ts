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
               prepare = async (file:string) => ({src:'/music/'+file})) {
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
  const node = {style:{},classList:{toggle:noop},addEventListener:noop,setAttribute:noop,removeAttribute:noop,querySelector(){return this;}};
  const mocks = {window:new EventTarget(),document:{getElementById:()=>node},Audio:Player,
    HTMLMediaElement:{HAVE_CURRENT_DATA:2,HAVE_FUTURE_DATA:3},MediaError:{MEDIA_ERR_NETWORK:2,MEDIA_ERR_DECODE:3}};
  for (const [name,value] of Object.entries(mocks)) {
    const old = Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true});
    t.after(()=>{if (old) Object.defineProperty(globalThis,name,old); else Reflect.deleteProperty(globalThis,name);});
  }
  const output = {connect:noop};
  const context = {createGain:()=>output,createAnalyser:()=>output,createMediaElementSource:()=>output,resume:noop};
  const playlists = [1,2].map(i=>({folder:source+':'+i}));
  let folder=playlists[0]!.folder;
  const saved=new Map<string,number>();
  const music = createMusic({
    desktop:{
      prefs:{get:async()=>({}),set:async()=>{}}, pomodoro:{onChime:noop},
      music:{
        list:async()=>({source,folder,files:folder===playlists[0]!.folder?['a.mp3','b.mp3']:['c.mp3'],playlists}),
        edit:async (_action:string,key:string)=>{folder=key;},
        remember:async (key:string,_file:string,seconds:number)=>{saved.set(key,seconds);},
        tags:async()=>[],onChanged:noop,onAccount:noop,cancelPrepare:async()=>{},timing:async()=>{},warm:async()=>{},
        problem:async()=>'network',prepare:(_folder:string,file:string)=>prepare(file),
      },
    },
    sounds:{output:{context}}, onChange:noop, onVolume:noop,
    api:async (_path:string,body:{playing:boolean})=>{stopped.push(!body.playing);},
  });
  return {music,players,hold:music.gameMusic.holdRadio,starts,stopped,saved};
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
  hold(false);
  hold(false);
  assert.equal(starts.length,2);
  assert.equal(player.currentTime,35);
  hold(true);
  music.toggle();
  hold(false);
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
  assert.ok(players.every(p=>p.paused));
  t.mock.timers.tick(300);
  hold(false);
  await setImmediate();
  assert.deepEqual(players.filter(p=>!p.paused).map(p=>p.src),['/music/b.mp3']);
  hold(true);
  await music.selectPlaylist('kugou:2');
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
