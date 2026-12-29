import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createMusic } from '../web/ui/music.js';

// Exercise the real selector and both musicBuffer slots without a network or audio output.
function radio(t: TestContext, source: 'local'|'netease'|'qq', prepare = async (file: string) => ({src:'/'+file})) {
  class Player extends EventTarget {
    src = '';
    currentTime = 0;
    duration = 100;
    readyState = 4;
    paused = true;
    ended = false;
    starts = 0;
    error?: {code:number};
    constructor() { super(); players.push(this); }
    hasAttribute() { return !!this.src; }
    removeAttribute() { this.src = ''; }
    load() { this.currentTime = 0; this.error = undefined; this.ended = false; }
    pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
    async play() {
      this.starts++;
      this.paused = this.ended = false;
      this.dispatchEvent(new Event('play'));
      this.dispatchEvent(new Event('playing'));
    }
  }
  const players: Player[] = [], stopped: boolean[] = [];
  const node = {style:{}, classList:{toggle(){}}, addEventListener(){}, setAttribute(){}, querySelector(){return this;}};
  const globals = {document:{getElementById:()=>node}, Audio:Player};
  Object.assign(globalThis, globals);
  t.after(()=>{for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis,key);});
  const output = {connect(){}};
  const context = {createGain:()=>output,createAnalyser:()=>output,createMediaElementSource:()=>output,resume(){}};
  const music = createMusic({
    desktop:{
      prefs:{get:async()=>({}),set:async()=>{}}, pomodoro:{onChime(){}},
      music:{
        list:async()=>({source,folder:'one',files:['a.mp3','b.mp3'],playlists:[]}),
        tags:async()=>[],onChanged(){},prepare:(_folder:string,file:string)=>prepare(file),
      },
    },
    sounds:{output:{context}}, onChange(){}, onVolume(){},
    api:async (_path:string, body:{playing:boolean})=>{stopped.push(!body.playing);},
  });
  return {music, players, hold:music.gameMusic.holdRadio, stopped};
}

test('runner keeps the local playhead and honours pause and track choices made while held', async t => {
  const {music,players,hold,stopped} = radio(t,'local');
  await music.reload();
  const player = players[0]!;
  player.currentTime = 35;
  hold(true);
  hold(true);
  assert.equal(music.state().playing,false);
  assert.equal(stopped.at(-1),true);
  hold(false);
  hold(false);
  assert.equal(player.starts,2);
  assert.equal(player.currentTime,35);
  hold(true);
  music.toggle();
  hold(false);
  assert.equal(player.paused,true);
  hold(true);
  await music.play(1);
  assert.equal(player.paused,true);
  hold(false);
  assert.equal(player.src,'/music/b.mp3');
  assert.equal(player.paused,false);
});

test('runner cancels QQ startup timer and stale resolution cannot take over after a skip', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let release!: (value:{src:string})=>void;
  const first = new Promise<{src:string}>(resolve=>{release=resolve;});
  const {music,players,hold} = radio(t,'qq', file=>file==='a.mp3'?first:Promise.resolve({src:'/b'}));
  await music.reload();
  assert.equal(music.state().pending,true);
  hold(true);
  assert.equal(music.state().pending,false);
  t.mock.timers.tick(21_000);
  assert.equal(music.state().playbackError,false);
  await music.play(1);
  assert.equal(players[0]!.starts,0);
  hold(false);
  await setImmediate();
  release({src:'/stale'});
  await setImmediate();
  assert.equal(players[0]!.src,'/b');
  assert.equal(players[0]!.starts,1);
  assert.equal(music.state().playing,true);
});

test('runner preserves the NetEase lookahead and recovers a failed buffered track at its saved time', async t => {
  const requests: string[] = [];
  const {music,players,hold} = radio(t,'netease', async file=>{
    requests.push(file);
    return {src:'/'+file};
  });
  await music.reload();
  await setImmediate();
  const a = players[0]!;
  a.currentTime = 10;
  a.dispatchEvent(new Event('timeupdate'));
  await setImmediate();
  hold(true);
  hold(false);
  a.ended = true;
  a.dispatchEvent(new Event('ended'));
  await setImmediate();
  const b = players[1]!;
  assert.deepEqual(requests,['a.mp3','b.mp3']);
  assert.equal(b.starts,1);
  b.currentTime = 17;
  b.dispatchEvent(new Event('waiting'));
  assert.equal(music.state().pending,true);
  hold(true);
  b.error = {code:2};
  b.dispatchEvent(new Event('error'));
  assert.equal(music.state().pending,false);
  hold(false);
  await setImmediate();
  assert.deepEqual(requests,['a.mp3','b.mp3','b.mp3']);
  assert.equal(b.currentTime,17);
  assert.equal(music.state().playing,true);
  hold(true);
  music.toggle();
  b.currentTime = 22;
  b.error = {code:2};
  b.dispatchEvent(new Event('error'));
  hold(false);
  assert.equal(b.paused,true);
  assert.equal(requests.length,3);
  music.toggle();
  await setImmediate();
  assert.equal(b.currentTime,22);
  assert.equal(music.state().playing,true);
});
