import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { trackFrom } from '../web/ui/music.js';
import { createCrtDisplay, scrollPosition, titleLines } from '../scene/crt-display.js';
import { createCrtScreen, gamePoint } from '../scene/crt-screen.js';
import { games } from '../web/games/index.js';
import { clickKey } from '../web/games/overlay.js';

test('CRT uses the actual artist and title without the repeated album suffix', () => {
  assert.deepEqual(trackFrom('01 - Title.wav'), {file:'01 - Title.wav',title:'Title',artist:''});
  assert.equal(trackFrom('01. 夜明けと蛍.flac').title, '夜明けと蛍');
  assert.deepEqual(trackFrom('123.mp3',{title:'曲名',artist:'歌手'}),{file:'123.mp3',title:'曲名',artist:'歌手'});
  const file = 'ツミキ,STUDY WITH MIKU - フォニイ - STUDY WITH MIKU ver. -.mp3';
  assert.deepEqual(trackFrom(file), { file, artist: 'ツミキ,STUDY WITH MIKU', title: 'フォニイ' });
  assert.equal(trackFrom('Someone - Track - Live.mix.wav').title, 'Track - Live.mix');
  assert.equal(trackFrom('Someone - Track - STUDY WITH MIKU ver. -.mp3').title, 'Track - STUDY WITH MIKU ver. -');
  assert.deepEqual(trackFrom('My Song.flac'), { file: 'My Song.flac', artist: '', title: 'My Song' });
});

test('cover balances long song titles, respects spaces and keeps surrogate pairs together', () => {
  const measure = (s: string) => Array.from(s).length;
  assert.deepEqual(titleLines('千本桜', 7, measure), ['千本桜']);
  assert.deepEqual(titleLines('ごめんね ごめんね', 7, measure), ['ごめんね', 'ごめんね']);
  assert.deepEqual(titleLines('ビターチョコデコレーション', 7, measure), ['ビターチョコ', 'デコレーション']);
  assert.deepEqual(titleLines('月🌙夜曲', 2, measure), ['月🌙', '夜曲']);
});

test('letterbox hits use the original game coordinates at all stages of Echo Rush', () => {
  const scale = 384 / 328,
    top = (288 - 212 * scale) / 2;
  assert.equal(gamePoint(50, top - 1), undefined);
  assert.equal(gamePoint(50, 288 - top + 1), undefined);
  assert.equal(gamePoint(384, 144), undefined);
  const click = (mode: string, x: number, y: number) => {
    const p = gamePoint(x * scale, top + y * scale)!;
    return clickKey('echo-rush', mode, p.x, p.y);
  };
  assert.equal(click('home', 90, 170), 'Enter');
  assert.deepEqual(
    [62, 162, 262].map(x => click('pick', x, 100)),
    ['Digit1', 'Digit2', 'Digit3']
  );
  assert.equal(click('paused', 90, 125), 'KeyP');
  assert.equal(click('paused', 215, 125), 'Enter');
  assert.equal(click('paused', 160, 125), undefined);
});

// Capture labels and hit regions without requiring a GPU or desktop profile.
function display() {
  const labels: string[] = [];
  const noop = () => {};
  const canvas = {
    fillRect: noop,
    strokeRect: noop,
    save: noop,
    restore: noop,
    beginPath: noop,
    rect: noop,
    translate: noop,
    scale: noop,
    clip: noop,
    arc: noop,
    stroke: noop,
    fill: noop,
    moveTo: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createConicGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    measureText: (s: string) => ({ width: s.length * 8 }),
    fillText: (s: string) => labels.push(s),
  };
  return { ...createCrtDisplay(canvas), labels };
}

test('desk cover has no tabs, while the close-up exposes the real scroll window, paused status and empty states', () => {
  const d = display();
  const tracks = Array.from({ length: 10 }, (_, i) => ({ title: 'Song ' + i, artist: 'Guest' }));
  const state = { tracks, index: 9, playing: false, unavailable: false };
  d.cover(state, undefined, 0);
  assert.ok(d.labels.includes('Song 9') && d.labels.includes('Guest') && d.labels.includes('PAUSED'));
  assert.ok(!d.labels.includes('歌单') && !d.labels.includes('游戏'));
  d.labels.length = 0;
  d.menu(state, 'radio', 3, 0, false, null, undefined);
  assert.ok(d.labels.includes('歌单') && d.labels.includes('游戏') && !d.labels.includes('播放'));
  assert.deepEqual(d.hit(170, 73), { track: 3 });
  assert.deepEqual(d.hit(200, 247), { track: 9 });
  assert.deepEqual(d.hit(50, 100), { action: 'toggle' });
  assert.deepEqual(d.hit(333, 24), { tab: 'games' });
  assert.deepEqual(d.hit(366, 123), { action: 'scroll' });
  d.menu({ tracks: [], index: -1 }, 'radio', 0, 0, false, null, undefined);
  assert.equal(d.hit(200, 73), undefined);
  assert.equal(d.hit(50, 100), undefined);
  assert.ok(d.labels.includes('音乐文件夹里还没有歌'));
  d.cover({ tracks: [], index: -1, unavailable: true, playing: false }, undefined, 0);
  assert.ok(d.labels.includes('音乐文件夹暂时无法读取'));
});

test('a buffering song is selectable and distinct from both paused and playing on the CRT', () => {
  const d = display();
  const state = { tracks:[{title:'Song',artist:'Artist'}], index:0, playing:false, pending:true, unavailable:false };
  d.cover(state, undefined, 0);
  assert.ok(d.labels.includes('LOADING') && !d.labels.includes('PAUSED') && !d.labels.includes('STEREO'));
  d.menu(state, 'radio', 0, 0, false, null, undefined);
  assert.ok(d.labels.includes('...'));
  assert.deepEqual(d.hit(220, 73), { track:0 });
});

test('the desk cover follows audible music until the selected track takes over',()=>{
  const d=display();
  const state={tracks:[{title:'Incoming'}],index:0,playing:true,current:{title:'Audible',artist:'Singer'},currentIndex:1};
  d.cover({...state,pending:true},undefined,0);
  assert.ok(d.labels.includes('Audible') && d.labels.includes('LOADING'));
  assert.ok(!d.labels.includes('Incoming'));
  d.labels.length=0;
  d.cover({...state,current:undefined},undefined,0);
  assert.ok(d.labels.includes('Incoming') && d.labels.includes('STEREO'));
});

test('the CRT scrollbar maps the thumb centre and both edges to the rendered rows',()=>{
  assert.equal(scrollPosition(6,160),0);
  for (const n of [8,12,70,1500]) {
    const h=Math.max(12,Math.round(198*7/n));
    for (const row of [0,1,Math.floor((n-7)/2),n-7])
      assert.equal(scrollPosition(n,62+h/2+row/(n-7)*(198-h)),row);
    assert.equal(scrollPosition(n,61),0);
    assert.equal(scrollPosition(n,260),n-7);
  }
});

test('scrolling survives tags and reordering, switching playlists reveals the selection',async t=>{
  const labels:string[]=[];
  const globals={
    document:{createElement:()=>{
      const canvas=createCanvas(1,1);
      canvas.getContext('2d').fillText=(s:string)=>{labels.push(s);};
      return canvas;
    },fonts:{load:async()=>[]}},
    matchMedia:()=>({matches:false}),
  };
  Object.assign(globalThis,globals);
  t.after(()=>{ for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis,key); });
  const crt=createCrtScreen({crt:{material:{uniforms:{signal:{value:null}}}},redraw(){}});
  const tracks=Array.from({length:1500},(_,i)=>({file:String(i),title:'Track '+i}));
  crt.update({mode:'list',folder:'a',tracks,index:0});
  crt.scrollTo(1200);
  labels.length=0;
  crt.update({tracks:tracks.map(row=>({...row,artist:'Guest'}))});
  assert.ok(labels.includes('Track 1200'));
  labels.length=0;
  crt.update({tracks:[{file:'x',title:'New'},...tracks],index:1});
  assert.ok(labels.includes('Track 1200') && !labels.includes('Track 1199'));
  labels.length=0;
  crt.update({folder:'b',tracks,index:74});
  assert.ok(labels.includes('Track 74') && !labels.includes('Track 1200'));
  crt.dispose();
});

test('playlist switch buttons, indicator, song hits and tabs coexist in the close-up', () => {
  const d = display();
  const playlists = [{folder:'a',name:'Local'},{folder:'b',name:'Online'}];
  const state = { playlists, folder:'b', tracks:[{title:'Song',artist:'Artist'}], index:0, playing:true };
  d.menu(state, 'radio', 0, 0, false, { playlist:1 }, undefined);
  for (const label of ['上个歌单','下个歌单','Online','2 / 2']) assert.ok(d.labels.includes(label));
  assert.deepEqual(d.hit(66, 24), { playlist:-1 });
  assert.deepEqual(d.hit(157, 24), { playlist:1 });
  assert.deepEqual(d.hit(220, 80), { track:0 });
  assert.deepEqual(d.hit(333, 24), { tab:'games' });
});

test('arcade handles missing scores and labels real and estimated floors separately', () => {
  const d = display();
  const game = { name: '回声突围', you: [] as { score: number; floor: number }[], her: [{ score: 8220, floor: 2 }] };
  const state = { games: [game] };
  d.menu(state, 'games', 0, 0, false, null, undefined);
  assert.ok(d.labels.includes('-----') && d.labels.includes('08220'));
  assert.deepEqual(d.hit(70, 101), { game: 0 });
  assert.deepEqual(d.hit(300, 217), { action: 'rank' });
  game.you.push({ score: 8220, floor: 2 });
  d.labels.length = 0;
  d.menu(state, 'games', 0, 0, true, null, undefined);
  assert.deepEqual(
    d.labels.filter(value => value.includes('层')),
    ['2层', '约2层']
  );
  assert.deepEqual(d.hit(346, 62), { action: 'next' });
  assert.equal(d.hit(70, 101), undefined);
});

test('the CRT shows three fixed cards and scrolls only when the selection leaves them', () => {
  const d = display();
  const games = ['葱葱蛇', '音浪飞行', '回声突围', '滑音快线'].map((name, i) => ({
    name, you: [{ score: i * 100 }], her: [],
  }));
  const show = (picked: number, ranking = false) => {
    d.labels.length = 0;
    d.menu({ games }, 'games', 0, picked, ranking, null, undefined);
    return [74, 192, 310].map(x => d.hit(x, 100)?.game);
  };
  assert.deepEqual(show(0), [0, 1, 2]);
  assert.deepEqual(show(2), [0, 1, 2]);
  assert.deepEqual(d.hit(373, 100), {action:'next', pick:3});
  assert.deepEqual(show(3), [1, 2, 3]);
  assert.ok(d.labels.includes('滑音快线') && d.labels.includes('00300'));
  assert.deepEqual(d.hit(8, 100), {action:'prev', pick:0});
  assert.deepEqual(show(1), [1, 2, 3], 'hovering the first visible card must not move it');
  show(3, true);
  assert.ok(d.labels.includes('滑音快线 · 排行榜') && !d.labels.some(s => s.includes('层')));
  assert.deepEqual(show(0), [0, 1, 2]);
});

test('fifth title, leaderboard and practice exit use the same CRT coordinates', () => {
  const d = display();
  const rows = games.map(({id,name})=>({id,name,you:[],her:[]}));
  const fighter = {...rows[4], saved:true, pending:true, you:[{score:196950, difficulty:8, room:20, outcome:'win'}],
    her:[{score:1500}]};
  const state = {games:[...rows.slice(0,4),fighter]};
  d.menu(state,'games',0,4,false,null,undefined);
  assert.deepEqual([74,192,310].map(x=>d.hit(x,100)?.game),[2,3,4]);
  assert.ok(d.labels.includes('音符战士') && d.labels.includes('待同步') && d.labels.includes('可续玩'));
  d.menu(state,'games',0,4,true,null,undefined);
  assert.ok(d.labels.includes('196950') && d.labels.includes('D8 · 5-4 通关') && d.labels.includes('模拟'));
  d.exitMenu({choice:'settle',failed:false}, {practice:true, difficulty:5, room:13, score:285}, null);
  assert.ok(d.labels.includes('结束练习') && d.labels.includes('结束练习，本次成绩不入榜'));
  assert.deepEqual(d.hit(110,138),{action:'settle'});
});

test('the runner keeps short taps, releases each source separately, and parks without advancing the clock', async t => {
  let raf: (time: number) => void;
  const globals = {
    document: { hidden:false, createElement:()=>createCanvas(1,1), fonts:{load:async()=>[]} },
    matchMedia:()=>({matches:false}),
    requestAnimationFrame:(next:typeof raf)=>{raf=next; return 1;}, cancelAnimationFrame:()=>{},
  };
  Object.assign(globalThis,globals);
  t.after(()=>{ for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis,key); });
  const render = {frame:0};
  const crt = createCrtScreen({
    crt:{material:{uniforms:{signal:{value:null}}}},renderer:{info:{render}},redraw(){},
  });
  await new Promise(resolve=>setImmediate(resolve));
  const tick = (time:number) => { render.frame++; raf(time); };
  let mode = 'running', held:string[] = [], tap:string[] = [], dt = 0;
  const exits:boolean[] = [];
  crt.update({mode:'list'});
  crt.play({id:'note-runner', create:()=>({
    mode:()=>mode, suspend(){mode='paused';},
    canExit:()=>true, exitMenu:(open:boolean)=>exits.push(open),
    snapshot:()=>({id:'note-runner',mode,score:100}),
    update(delta:number, input:{down:Set<string>; pressed:Set<string>}) {
      dt = delta;
      held = [...input.down];
      tap = [...input.pressed];
    },
    draw(){}, dispose(){}, done:false,
  })});
  tick(0);
  assert.ok(crt.pressGamePointer(1,'ArrowDown'));
  assert.ok(crt.pressGamePointer(2,'Space'));
  crt.releaseGamePointer(2);
  tick(16);
  assert.deepEqual(tap,['ArrowDown','Space']);
  assert.deepEqual(held,['ArrowDown']);
  crt.key('ArrowDown',true);
  crt.releaseGamePointer(1);
  tick(32);
  assert.deepEqual(held,['ArrowDown']);
  assert.ok(crt.pressGamePointer(3,'Space'));
  crt.key('Escape',true);
  assert.equal(crt.gameState().mode,'exit');
  assert.equal(crt.gameState().previous,'running');
  assert.equal(crt.pressGamePointer(4,'Space'),false);
  assert.equal(crt.releaseGamePointer(3),false);
  crt.key('Escape',false);
  crt.key('Escape',true);
  assert.deepEqual(exits,[true,false]);
  tick(9000);
  assert.equal(dt,0);
  assert.equal(mode,'running');
  assert.deepEqual(held,[]);
  assert.deepEqual(tap,[]);
  crt.parkGame();
  assert.equal(mode,'paused');
  assert.equal(crt.playing(),false);
  crt.update({mode:'now'});
  crt.update({mode:'list'});
  tick(100000);
  assert.equal(crt.playing(),true);
  assert.equal(dt,0);
  assert.deepEqual(held,[]);
  assert.deepEqual(tap,[]);
  assert.equal(crt.pressGamePointer(3,'Space'),false);
  mode = 'running';
  crt.releaseKeys();
  assert.equal(mode,'paused');
  crt.dispose();
});

test('exit choices replace the menu hit regions and distinguish settlement from saving', () => {
  const d = display();
  d.menu({games:[{name:'回声突围', saved:true, you:[], her:[]}]}, 'games', 0, 0, false, null, undefined);
  assert.ok(d.labels.includes('继续游戏') && d.labels.includes('可续玩'));
  d.exitMenu({choice:'save',failed:false}, {score:120,floor:2}, null);
  assert.ok(d.labels.includes('直接结算') && d.labels.includes('暂时退出'));
  assert.deepEqual(d.hit(105,130), {action:'settle'});
  assert.deepEqual(d.hit(247,150), {action:'save'});
  assert.deepEqual(d.hit(261,212), {action:'cancel'});
  assert.equal(d.hit(192,136),undefined);
  assert.equal(d.hit(70,101),undefined);
});

test('the second click or Enter that opens a save cannot settle Echo Rush', async t => {
  const echo = games.find(g => g.id === 'echo-rush')!;
  const game = echo.create();
  game.update(0, { pressed: new Set(['Enter']), down: new Set() });
  const saved = game.checkpoint();
  game.dispose();

  // The game title in the list overlaps the paused game's settlement button.
  const d = display(), tile = { clientX: 310, clientY: 171, timeStamp: 100 };
  d.menu({ games: games.map(g => ({ ...g, you: [], her: [] })) }, 'games', 0, 2, false, null, undefined);
  assert.deepEqual(d.hit(tile.clientX, tile.clientY), { game: 2 });
  const p = gamePoint(tile.clientX, tile.clientY)!;
  assert.equal(clickKey(echo.id, 'paused', p.x, p.y), 'Enter');

  let raf: (now: number) => void;
  const globals = {
    document: { createElement: () => createCanvas(1, 1), fonts: { load: async () => [] } },
    Image: class { constructor() { return Object.assign(createCanvas(1, 1), { async decode() {} }); } },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (next: typeof raf) => { raf = next; return 1; }, cancelAnimationFrame() {},
  };
  Object.assign(globalThis, globals);
  t.after(() => { for (const k of Object.keys(globals)) Reflect.deleteProperty(globalThis, k); });
  const render = { frame: 0 };
  let scores = 0;
  const crt = createCrtScreen({
    crt: { material: { uniforms: { signal: { value: null } } } }, renderer: { info: { render } }, redraw() {},
  }, { saves: { read: () => structuredClone(saved) }, onScore: () => scores++ });
  crt.update({ mode: 'list' });
  const enter = { code: 'Enter', timeStamp: 100 };
  async function open(event: typeof tile | typeof enter) {
    crt.play(echo, event);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(crt.gameState().mode, 'paused');
  }
  function press(code: string, event: typeof tile | typeof enter) {
    crt.key(code, true, event);
    crt.key(code, false);
    raf(++render.frame * 16);
  }
  await open(tile);
  press('Enter', { ...tile, clientX: 311, timeStamp: 280 });
  assert.equal(crt.gameState().mode, 'paused');
  await open(enter);
  press('Enter', { ...enter, timeStamp: 250 });
  assert.equal(crt.gameState().mode, 'paused');
  assert.equal(scores, 0);
  press('Enter', { ...enter, timeStamp: 320 });
  assert.equal(scores, 1, 'only one duplicate is suppressed');
  await open(tile);
  press('Enter', { ...tile, clientX: 270, timeStamp: 280 });
  assert.equal(scores, 2, 'a deliberate click elsewhere still works');
  await open(enter);
  press('Enter', { ...enter, timeStamp: 850 });
  assert.equal(scores, 3, 'a later confirmation works after a slow lookup');
  await open(enter);
  press('KeyP', { code: 'KeyP', timeStamp: 150 });
  assert.equal(crt.gameState().mode, 'run');
  crt.dispose();
});
