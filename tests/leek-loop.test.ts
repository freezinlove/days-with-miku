import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { createCrtScreen } from '../scene/crt-screen.js';
import { games } from '../web/games/index.js';

const press = (...codes: string[]) => ({ down: new Set(codes), pressed: new Set(codes) });
const none = press();

function start(random = () => 0) {
  const game = games[0]!.create(random);
  game.update(0, press('Enter'));
  game.update(1.18, none);
  assert.equal(game.mode(), 'running');
  return game;
}

test('one turn per cell, no reversals, two buffered turns even across a late frame', () => {
  const game = start();
  game.update(.259, press('ArrowLeft', 'ArrowUp', 'KeyS', 'KeyA', 'ArrowDown'));
  assert.deepEqual(game.snapshot().player, {x:7, y:5});
  assert.equal(game.snapshot().dir, 0);
  game.update(.001, none);
  assert.deepEqual(game.snapshot().player, {x:7, y:4});
  game.update(.52, none);
  assert.deepEqual(game.snapshot().player, {x:5, y:4});
});

test('resuming on a late CRT frame never spends paused time or hits the wall', () => {
  for (const key of ['KeyP', 'Space']) {
    for (const gap of [.016, .261, .3, .5, .55]) {
      const game = start();
      for (let i=0; i<12; i++) game.update(.26, none);
      assert.equal(game.snapshot().player.x,19);
      game.update(0,press(key));
      assert.equal(game.mode(),'paused');
      game.update(gap,press(key));
      assert.equal(game.mode(),'running',key+' after '+gap+' seconds');
      game.update(.259,none);
      assert.equal(game.mode(),'running');
      game.update(.001,press('ArrowUp'));
      assert.deepEqual(game.snapshot().player,{x:19,y:4});
      game.dispose();
    }
  }
});

test('a paused countdown resumes with its remaining ready time', () => {
  const game=games[0]!.create(()=>0);
  game.update(0,press('Enter'));
  game.update(1,none);
  game.update(0,press('KeyP'));
  game.update(.5,press('KeyP'));
  assert.equal(game.mode(),'ready');
  game.update(.181,none);
  assert.equal(game.mode(),'running');
  game.dispose();
});

test('growth, legal move into a departing tail and collision still use integer cells', () => {
  for (const growAgain of [false,true]) {
    // With four body cells on row 5, free cell 108 is immediately to the right.
    const game = start(() => growAgain ? 108.5/196 : 0);
    for (let i=0; i<(growAgain?5:4); i++) game.update(.26, none);
    assert.equal(game.score, growAgain?20:10);
    assert.equal(game.snapshot().body.length, growAgain?5:4);
    game.update(.52, press('KeyW','KeyA'));
    game.update(.26, press('KeyS'));
    assert.equal(game.mode(), growAgain?'crash':'running');
    if (!growAgain) assert.deepEqual(game.snapshot().player, {x:10, y:5});
  }
});

test('a late frame spending time on both sides of a level boundary uses both speeds', () => {
  // The cell after the head stays at index 108 among free cells while growing right.
  let count=0;
  const game = start(() => ++count<=4 ? 108.5/(197-count) : 0);
  for (let i=0;i<7;i++) game.update(.26, none);
  game.update(.494, none);
  assert.equal(game.snapshot().level, 2);
  assert.equal(game.snapshot().player.x, 15);
  assert.equal(game.score, 50);
  game.update(.001, none);
  assert.equal(game.snapshot().player.x, 16);
});

test('a 180 second round takes the same time at 15, 60 and 144 Hz', () => {
  for (const hz of [15,60,144]) {
    const game=start();
    let steps=0;
    for (let i=0; i<hz*180; i++) {
      const {player:p,dir}=game.snapshot();
      const code = dir===0 && p.x===13 ? 'KeyS' : dir===1 && p.y===8 ? 'KeyA'
        : dir===2 && p.x===4 ? 'KeyW' : dir===3 && p.y===2 ? 'KeyD' : null;
      assert.equal(game.mode(),'running');
      game.update(1/hz,code ? press(code) : none);
      if (game.snapshot().player !== p) steps++;
    }
    assert.equal(steps,692);
    assert.equal(game.score,10);
    assert.equal(game.snapshot().remaining,'00:00');
    assert.equal(game.mode(),'finish');
  }
});

test('the original head and tail sprites slide on the path; a buffered turn only changes facing', async t => {
  // Capture the actual pixel transforms on the game surface, before CRT scaling.
  const surfaces: Canvas[] = [];
  Object.assign(globalThis, {
    document: {createElement: () => {const c=createCanvas(1,1); surfaces.push(c); return c;}},
    Image: class { async decode() {} },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis,'document');
    Reflect.deleteProperty(globalThis,'Image');
  });
  const game=games[0]!.create(()=>0);
  await new Promise(resolve => setImmediate(resolve));
  game.update(0,press('Enter'));
  game.update(1.18,none);
  const ctx=surfaces[0]!.getContext('2d'), output=createCanvas(328,212).getContext('2d');
  const poses:number[][]=[];
  const draw=ctx.drawImage.bind(ctx);
  ctx.drawImage = ((...args: Parameters<typeof draw>) => {
    if (args[0].width===16 && args[1]===-8 && args[2]===-8) {
      const {e,f,a,b}=ctx.getTransform();
      poses.push([e,f,a||0,b||0]);
    }
    draw(...args);
  }) as typeof draw;
  const frame=(seconds:number,...keys:string[])=>{
    poses.length=0;
    game.update(seconds,press(...keys));
    game.draw(output,328,212);
    return poses.slice();
  };
  frame(.26);
  // Eight equal advances must move eight pixels, not hold then jump a cell.
  let half=frame(0);
  for (let i=1;i<=8;i++) {
    half=frame(.26/16);
    assert.equal(half[0]![0],92+i);
    assert.equal(half[1]![0],124+i);
  }
  assert.deepEqual(half,[[100,116,0,1],[132,116,0,1]]);
  assert.deepEqual(frame(0,'ArrowLeft'),half);
  const preview=frame(0,'ArrowUp','ArrowLeft');
  assert.deepEqual(preview[1],[132,116,1,0]);
  assert.equal(game.snapshot().dir,0);
  assert.deepEqual(frame(.13)[1],[140,116,1,0]);
  const corner=frame(.13);
  assert.deepEqual(corner[1],[140,108,1,0]);
  frame(0,'KeyP');
  assert.deepEqual(frame(.4),corner);
  assert.deepEqual(frame(.3,'KeyP'),corner);
  // Pause halfway through a turn. Both sprites must cross the next cell
  // boundary after the remaining half-step and keep moving without a stall.
  assert.deepEqual(frame(.13,'KeyD')[1]!.slice(0,2),[140,100]);
  assert.deepEqual(game.snapshot().player,{x:9,y:4});
  assert.deepEqual(frame(.13).map(p=>p.slice(0,2)),[[132,116],[148,100]]);
  frame(.13,'KeyS');
  frame(.26,'KeyD');
  const growth=frame(.26);
  assert.equal(game.score,10);
  const growing=frame(.13);
  assert.deepEqual(growing[0],growth[0], 'the tail stays put during growth');
  assert.equal(growing[1]![0],growth[1]![0]!+8);
  game.dispose();
});

test('all CRT games update and paint once per room frame while keeping their own time caps', async t => {
  let raf:(now:number)=>void;
  const document = {hidden:false, createElement:()=>createCanvas(1,1), fonts:{load:async()=>[]}};
  Object.assign(globalThis, {
    document, matchMedia:()=>({matches:false}),
    requestAnimationFrame:(next:typeof raf)=>{raf=next;return 1;}, cancelAnimationFrame:()=>{},
  });
  t.after(()=>{
    for (const key of ['document','matchMedia','requestAnimationFrame','cancelAnimationFrame'])
      Reflect.deleteProperty(globalThis,key);
  });
  const render={frame:0};
  const crt=createCrtScreen({
    crt:{material:{uniforms:{signal:{value:null}}}},renderer:{info:{render}},redraw(){},
  });
  await new Promise(resolve=>setImmediate(resolve));
  crt.update({mode:'list'});
  for (const {id} of games) {
    const deltas:number[]=[], pressed:string[]=[];
    const fighter = id==='note-fighter';
    const fixed = fighter || id==='leek-loop' || id==='note-runner';
    const edges:string[] = [];
    let draws=0;
    crt.play({id, create:()=>({
      mode:()=>'running',suspend(){},
      key(code:string,down:boolean){edges.push((down?'+':'-')+code)},
      update(dt:number,input:ReturnType<typeof press>){deltas.push(dt);pressed.push(...input.pressed);},
      draw(){draws++;}, dispose(){}, done:false,
    })});
    raf!(0);
    crt.key('ArrowDown',true);
    raf!(5);
    crt.key('ArrowDown',false);
    raf!(10);
    assert.deepEqual(pressed,[]);
    render.frame++;
    raf!(110);
    assert.deepEqual(pressed,fighter ? [] : ['ArrowDown']);
    assert.deepEqual(edges,fighter ? ['+ArrowDown','-ArrowDown'] : []);
    assert.deepEqual(deltas,[0,fixed ? .11 : .05]);
    assert.equal(draws,2);
    document.hidden=true;render.frame++;raf!(310);
    document.hidden=false;render.frame++;raf!(410);
    render.frame++;raf!(2000);
    crt.pause(true);crt.pause(false);render.frame++;raf!(2400);
    assert.deepEqual(deltas.slice(2),[0,fighter ? 1.59 : fixed ? 0 : .05,0]);
    const before=draws;
    for (let i=1;i<=120;i++) {
      if (i%2===0) render.frame++;
      raf!(2400+i*1000/120);
    }
    assert.equal(draws-before,60);
    assert.equal(deltas.length,draws);
    assert.ok(Math.abs(deltas.slice(-60).reduce((sum,dt)=>sum+dt,0)-1)<1e-6);
  }
  crt.dispose();
});
