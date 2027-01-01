import test from 'node:test';
import assert from 'node:assert/strict';
import { PianoGame } from '../web/games/note-fighter/engine.js';
import { loadRun, saveRun } from '../web/games/note-fighter/checkpoint.js';

const { Run, FLOOR } = PianoGame;
type Fight = InstanceType<typeof Run>;
const step = (r:Fight, n:number) => { for (let i=0;i<n;i++) r.tick(); };
const tap = (r:Fight, key:string) => { r.press(key); r.release(key); };
const data = (r:Fight) => JSON.parse(JSON.stringify(saveRun(r)));

function resume(r:Fight) {
  const saved = data(r);
  const copy = loadRun(saved, { random:r.random });
  assert.ok(copy, 'resume '+[r.difficulty,r.room,r.wave,r.phase,r.time].join('/'));
  assert.deepEqual(data(copy),saved);
  return copy;
}

function replay(r:Fight, n:number) {
  r.resetKeys();
  const copy = resume(r);
  for(let i=0;i<n;i++){
    r.tick();copy.tick();
    if (i%24===0 || i===n-1) assert.deepEqual(data(copy),data(r));
  }
  return copy;
}

test('note fighter checkpoints cover all eight scores, 20 rooms, wave reserves and boss patterns', () => {
  for (let d=1;d<=8;d++) {
    const totals=[0,0,0,0,0];
    for(let room=1;room<=20;room++) {
      const r = new Run({difficulty:d,room,practice:true,random:()=>.75});
      r.p.inv=999;
      r.points(100,r.p.x,r.p.y);
      assert.equal(r.score,[100,120,140,160,190,220,260,300][d-1]);
      resume(r);
      if(room%4!==0){
        const chapter=Math.floor((room-1)/4);
        totals[chapter]=totals[chapter]!+r.config!.waves.flat().length;
      }
      r.spawnWave();
      replay(r,180);
      if(room%4===0) {
        for(let j=0;j<4;j++){
          step(r,229);
          replay(r,42);
        }
      }
    }
    assert.deepEqual(totals,[76,79,85,93,116].map(n=>n+3*(d-1)));
  }
});

test('B controls preserve the spare jump, airborne dash and spinning cut without restoring held keys', () => {
  for(const [a,b] of [['up','attack'],['attack','up']] as const){
    const r=new Run();
    tap(r,a);step(r,8);tap(r,b);r.tick();
    assert.equal(r.snapshot().hero.action,'launch');
    assert.ok(r.snapshot().hero.airJump);
    step(r,26);
    tap(r,'right');tap(r,'right');r.tick();
    assert.equal(r.snapshot().hero.action,'airDash');
    r.press('attack');r.tick();
    assert.equal(r.snapshot().hero.action,'orbit');
    const copy=replay(r,56);
    assert.equal(copy.keys.size,0);
  }
  const r = new Run({room:9,practice:true});
  assert.equal(resume(r).p.support,r.platforms[0]);
  r.press('down');tap(r,'up');r.tick();
  assert.equal(resume(r).p.skip,r.platforms[0]);
});

test('spinning and reflected notes keep their targets instead of dealing extra hits after reload', () => {
  const r = new Run({difficulty:8});
  r.spawnWave();
  const target=r.enemy[0]!;
  Object.assign(target,{x:r.p.x+10,y:FLOOR,state:'idle',cd:20});
  tap(r,'spin');r.tick();
  assert.deepEqual(data(r).p.act.hit,[0]);
  const next=resume(r);
  assert.deepEqual(data(next).p.act.hit,[0]);
  const before=next.stats.damage;
  step(next,10);
  assert.equal(next.stats.damage,before);
  replay(r,69);
  const shot={x:target.x,y:target.y-8,age:0,vx:1,vy:0,kind:'note',team:0};
  r.shots.push(shot);
  r.reflect(shot,false);r.projectiles(PianoGame.DT);
  const reloaded=resume(r);
  assert.ok(reloaded.shots[0].touched.has(reloaded.enemy[0]));
  replay(r,18);
});

test('DJ handoffs retain references to a defeated partner and the whale resumes its last staff', () => {
  const r=new Run({room:16,practice:true,difficulty:8});
  r.p.inv=999;r.spawnWave();
  for(let i=0;i<3000 && !(r.mix?.mode==='cross' && r.mix.second);i++) r.tick();
  assert.ok(r.mix);assert.equal(r.mix.mode,'cross');assert.equal(r.mix.second,true);
  const copy=replay(r,21);
  assert.equal(copy.mix?.pair[1],copy.enemy[1]);
  r.attackEnemy(r.enemy[0],{source:'sing',power:500,attackDir:1});
  step(r,100);
  assert.equal(r.enemy.length,1);
  const solo=replay(r,300);
  assert.equal(solo.mix?.pair[0],solo.enemy[0]);assert.equal(solo.mix?.pair.length,1);

  const last=new Run({room:20,practice:true,difficulty:8});
  last.p.inv=999;last.spawnWave();
  Object.assign(last.enemy[0]!,{hp:75});
  for(let i=0;i<8000 && last.enemy[0]?.state!=='staffCue';i++) last.tick();
  assert.equal(last.enemy[0]?.state,'staffCue');
  replay(last,1020);
});

test('all eight upgrades freeze the room, do not reroll after saving, and carry through travel', () => {
  const r=new Run({difficulty:8,random:()=>0});
  r.p.inv=999;
  const marks:number[]=[];
  for(let i=0;i<60_000&&!r.finished;i++){
    r.p.inv=999;
    if(r.phase==='choice'){
      marks.push(r.room);
      const copy=resume(r);
      step(copy,60);assert.deepEqual(data(copy),data(r));
      assert.ok(copy.choose(0));assert.equal(copy.choose(0),false);
      r.choose(0);assert.deepEqual(data(copy),data(r));
    }
    if(r.phase==='clear'){
      r.p.x=310;
      if(r.ledges.length){r.p.support=r.ledges[1];r.p.y=146}
      r.press('right');
    }
    r.tick();
    if(r.phase==='travel'&&r.age===0)resume(r);
    for(const e of r.enemy) if(e.hp>0&&e.state!=='spawn')r.attackEnemy(e,{source:'sing',power:400,breaks:true,attackDir:1});
  }
  assert.deepEqual(marks,[2,5,7,9,11,13,15,18]);
  assert.equal(r.phase,'win');
  assert.equal(saveRun(r),null);
});

test('two simultaneous pickups cap at eight hearts, and malformed saves cannot conclude or grant rewards', () => {
  const r=new Run({difficulty:8,random:()=>0,practice:true});
  r.spawnWave();r.p.hp=3;
  r.dropHeart({kind:'blob',x:150,y:FLOOR});
  const restored=resume(r);
  for(const h of [restored.pickup,restored.starHeart]){
    restored.p.x=h.x;restored.p.y=h.floor;
    restored.tickHeart(.5);
  }
  assert.equal(data(restored).p.maxHp,7);assert.equal(restored.p.hp,5);
  restored.start(5);restored.dropHeart({kind:'blob',x:160,y:FLOOR});
  restored.p.x=restored.starHeart.x;restored.p.y=restored.starHeart.floor;
  restored.tickHeart(.5);assert.equal(data(restored).p.maxHp,8);
  restored.start(9);restored.dropHeart({kind:'blob',x:150,y:FLOOR});
  assert.equal(restored.starHeart,null);
  const good=data(r), callbacks={random:assert.fail,complete:assert.fail,unlock:assert.fail,record:assert.fail};
  for(const bad of [{version:2},{room:21},{difficulty:9},{startRoom:8},{score:600},{phase:'win'},
    {phase:'choice',options:['spin']},{practice:false,startRoom:3,room:3},{p:{...good.p,support:99}},
    {actors:[null]},{shots:[{kind:'note'}]},{reserve:300},{levels:{basic:9}},{starHeart:{}}]){
    assert.equal(loadRun({...good,...bad},callbacks),null);
  }
  assert.ok(loadRun(good,callbacks));
  const boss=new Run({room:20,practice:true});
  boss.spawnWave();
  assert.equal(loadRun({...data(boss),actors:[],present:0},callbacks),null);
});

test('missing motion or aim data cannot resume a boss into invalid coordinates', () => {
  for(const [room, tick, field] of [[8,253,'barTime'],[12,506,'toY'],[16,1012,'home'],[20,506,'aimX']] as const){
    const r=new Run({room,difficulty:8,practice:true});
    r.p.inv=999;
    step(r,tick+1);
    const saved=data(r);
    assert.ok(loadRun(saved));
    assert.ok(Number.isFinite(saved.actors[0][field]));
    delete saved.actors[0][field];
    assert.equal(loadRun(saved),null);
  }
});
