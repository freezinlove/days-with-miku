import assert from 'node:assert/strict';
import test from 'node:test';
import { games } from '../web/games/index.js';

const runner = games.find(game => game.id === 'note-runner')!;
function create(seed = 39, options = {}, saved?: unknown) {
  const results: number[] = [];
  const game = runner.create(() => (seed = seed * 16807 % 2147483647) / 2147483647, {
    ...options,
    onScore: (score: number) => results.push(score),
  });
  const step = (dt = 0, key = '', held = '') => game.update(dt, {
    pressed: new Set(key ? [key] : []), down: new Set(held ? [held] : []),
  });
  function advance(seconds: number, key = '') {
    step(0, key);
    while (seconds > 1e-9) { step(Math.min(seconds, .25)); seconds -= .25; }
  }
  if (saved === undefined) step(0,'Enter');
  else assert.ok(game.restoreCheckpoint(saved));
  return { game, results, step, advance, state: game.snapshot, currentSeed: () => seed };
}

test('runner: a tap jumps exactly once, a second tap flips, and late input survives landing', () => {
  const { game, step, advance, state } = create();
  assert.equal(game.click(12, 55), 'ArrowDown');
  assert.equal(game.click(200, 55), 'Space');
  step(.25,'Space','Space');
  step(.1,'','Space');
  assert.equal(state().player.jumps, 1);
  assert.ok(Math.abs(state().player.y-129.25)<.001);
  advance(.52,'KeyW');
  assert.equal(state().player.jumps, 2);
  advance(.1,'ArrowUp');
  assert.equal(state().player.jumps, 1);
  assert.ok(state().player.vy<0);
  game.suspend();
  const frozen=state();
  assert.equal(frozen.mode,'paused');
  step(.45,'KeyW');
  assert.deepEqual(state(),frozen);
  step(.1,'KeyP');
  advance(.65);
  assert.equal(state().distance,frozen.distance);
  step(.08);
  assert.ok(state().distance>frozen.distance);
  step(2);
  assert.equal(state().mode,'paused');
});

test('runner: short sign exit is inclusive, early rising hurts, failure reports once at impact', () => {
  // The first sign occupies 2.60–3.05 seconds of road, including body width.
  for (const [at, cause] of [[2.15,''],[2.15-1/120,'bump'],[2.65,'crash']] as const) {
    const { state, advance, results, game }=create();
    advance(1.4);
    advance(at-1.4,'Space');
    advance(.20,'ArrowDown');
    advance(3.15-at,'KeyS'); // cannot reset an active slide
    assert.equal(state().cause,cause);
    if (!cause) {
      assert.equal(state().mode,'running');
      assert.equal(state().player.slide,0);
      assert.deepEqual(results,[]);
    } else {
      assert.equal(state().mode,'crash');
      assert.deepEqual(results,[game.score]);
      advance(2);
      assert.equal(game.done,true);
      assert.deepEqual(results,[game.score]);
    }
  }
});

test('runner: an airborne tap dives on either jump, a held button never repeats on landing', () => {
  for (const jump of ['rise','fall','flip']) {
    const {game,step,advance,state}=create();
    advance(jump==='fall'?.35:.2,'Space');
    if(jump==='flip')advance(.12,'KeyW');
    const height=state().player.y;
    step(1/120,jump==='rise'?'KeyS':game.click(20,110));
    assert.ok(state().player.diving && state().player.y>height);
    assert.ok(state().player.vy>=360);
    step(.2,'','ArrowDown');
    assert.ok(state().player.grounded && !state().player.diving);
    assert.equal(state().player.slide,0);
    step(0,'ArrowDown');
    assert.equal(state().player.slide,.9);
  }
  const {step,advance,state}=create();
  advance(.22,'Space');
  step(.025,'ArrowDown');
  step(.05,'Space','ArrowDown');
  assert.equal(state().player.jumps,2);
  assert.ok(!state().player.diving && state().player.vy<0);
});

test('runner: an early tap or a dive over a string connects, a missed string has a safe roof', () => {
  for (const tap of [.20,.35,null]) {
    const { step,advance,state }=create();
    for(let i=0;i<10*60;i++){
      const s=state();
      if (s.rails.length && (s.rails[0].x-s.player.x)/s.speed<=.28) break;
      step(1/60,drive(s));
    }
    assert.ok(state().rails.length);
    advance(tap??.35,'Space');
    advance(.55-(tap??.35),tap===null?'':'ArrowDown');
    assert.equal(state().player.rail,tap!==null);
    assert.equal(state().player.diving,false);
    advance(.44);
    assert.equal(state().combo,Number(tap!==null));
    advance(.5);
    assert.ok(state().player.grounded);
    assert.equal(state().combo,0);
  }
});

// Drive the visible controls from obstacle distances. No state injection, skipped
// collisions or changes to the course generator, even for multi-world runs.
type Block={kind:string; x:number; w:number; floor:number; rise?:number; roof:number; roofChange?:number};
function drive(s: ReturnType<ReturnType<typeof create>['state']>, longLead=.2) {
  const p=s.player;
  for (const b of s.blocks as Block[]) {
    if (b.kind==='drop') continue;
    const seconds=(b.x-p.x)/s.speed;
    if (b.kind==='wide' && p.jumps===1 && seconds<=-.21 && seconds>-.39) return 'Space';
    if (!p.grounded || seconds<=0) continue;
    if (b.kind==='sign' || b.kind==='long') {
      const lead=b.kind==='long'?longLead:.2;
      if (!p.slide && seconds-6/s.speed<=lead) return 'ArrowDown';
    } else if (seconds<=(b.kind==='box'?.21:.12)) return 'Space';
  }
  return '';
}

test('runner: jumping at a short sign exit uses the same clearance as standing up', () => {
  const {step,state,results}=create();
  for (let i=0;i<120*180;i++) {
    const s=state(), p=s.player;
    // At full speed a flush exit can leave a tiny positive rounding residue.
    const exit=p.slide && s.blocks.some((b:Block)=>{
      const overlap=b.x+b.w-(p.x-6);
      return b.kind==='sign' && overlap>0 && overlap<1e-7;
    });
    if (exit) {
      step(0,'Space');
      assert.equal(state().mode,'running');
      assert.equal(state().player.jumps,1);
      assert.deepEqual(results,[]);
      return;
    }
    step(1/120,drive(s));
  }
  assert.fail('expected a flush exit while still sliding');
});

test('runner: all 24 routes have a lower path, 39-note encores preserve overflow and portals follow complete worlds', () => {
  const { step, state, results }=create();
  const worlds=new Set<string>(), routes=new Set<number>();
  let encores=0, longSlides=0, portals=0, frame=state(), start=0, hazards=0, roadTicks=0;
  for (let i=0;i<60*1800;i++) {
    const before=frame;
    if (before.phase==='road' && before.route>=0) routes.add(before.route);
    worlds.add(before.world);
    const key=drive(before,.89);
    if (key==='ArrowDown' && before.blocks.some((b:Block)=>b.kind==='long' && b.x>72)) longSlides++;
    step(1/60,key);
    frame=state();
    if (before.phase==='road') {
      roadTicks+=frame.ticks-before.ticks;
      const dx=frame.distance-before.distance;
      hazards+=before.blocks.filter((b:Block)=>b.kind!=='drop' && b.x>before.player.x && b.x<=before.player.x+dx).length;
      if (roadTicks>38*120+2) assert.equal(frame.speed,432);
    }
    assert.equal(frame.mode,'running', 'route '+before.route+' at '+before.sectionTime+'s');
    if (before.phase!=='road') {
      assert.equal(before.blocks.length,0);
      assert.equal(before.rails.length,0);
      if (frame.phase===before.phase) {
        assert.ok(Math.abs(frame.worldTime-before.worldTime-(before.phase==='encore'?1/60:0))<1e-8);
        assert.equal(frame.energy,before.energy);
      }
    }
    if (frame.phase===before.phase) continue;
    if (before.phase==='encore') assert.equal(frame.ticks-start,6*120);
    if (before.phase==='portal') {
      assert.equal(frame.ticks-start,3*120);
      assert.notEqual(frame.world,before.world);
      assert.equal(frame.worldTime,0);
      if (++portals===6) break;
    }
    start=frame.ticks;
    if (frame.phase==='encore') {
      assert.ok(before.energy>=39);
      assert.equal(frame.energy,before.energy-39);
      encores++;
    }
    if (frame.phase==='portal') assert.equal(frame.worldTime,180);
  }
  assert.equal(portals,6);
  assert.equal(worlds.size,6);
  assert.equal(routes.size,24);
  assert.ok(longSlides>0 && encores>0);
  assert.equal(frame.speed,432);
  assert.ok(hazards/(roadTicks/120/60)>60,'more than 60 obstacles per minute of ordinary running');
  assert.deepEqual(results,[]);
});

test('runner terrain: progress follows ledges, camera anticipates drops and freezes on pause', () => {
  const { step, state, game }=create();
  const rises=new Set<number>();
  let s=state(), stairs=0, stairRun=0, paused=false, drops=0, descents=0;
  for(let i=0;i<120*540;i++) {
    const before=s;
    step(1/120,drive(before));
    s=state();
    assert.equal(s.mode,'running');
    assert.ok(s.roof>=0 && s.roof<=132);
    assert.ok(s.elevation>=s.roof && s.elevation-s.roof<=(s.roof ? 72 : 84));
    assert.equal(s.player.floor-s.cameraY,166-s.elevation);
    if(s.player.grounded) assert.equal(s.player.y,s.player.floor);
    assert.ok(s.player.y>=60 && s.player.y<190);
    if(s.phase!=='road') {
      assert.equal(s.player.floor,166);
      continue;
    }
    if(before.phase!=='road') continue;
    assert.ok(Math.abs(s.cameraY-before.cameraY)<=2);
    // Check height continuity ahead of the player, including hazards that
    // were generated before the previous platform had been reached.
    let top=s.player.floor, roof=s.roof;
    for(const b of s.blocks as Block[]) {
      if(b.x+b.w<=72) continue;
      assert.equal(b.floor,top);
      assert.equal(b.roof,roof);
      top-=b.rise??0;
      roof+=b.roofChange??0;
      if((b.rise??0)<0 && b.x>72 && (b.x-72)/s.speed<.16) assert.ok(top<=185);
    }
    if(!paused && s.cameraY!==before.cameraY) {
      game.suspend();
      const still=state();
      step(.35);
      assert.deepEqual(state(),still);
      step(0,'KeyP');
      step(.4);step(.25);
      assert.equal(state().cameraY,still.cameraY);
      s=state();
      paused=true;
    }
    const delta=s.elevation-before.elevation;
    if(!delta) continue;
    const edge=before.blocks.find((b:Block)=>b.x+b.w>72 && b.x+b.w<=72+s.distance-before.distance+1e-6);
    assert.equal(edge?.rise,delta);
    rises.add(delta);
    stairRun=delta===12 ? stairRun+1 : 0;
    stairs=Math.max(stairs,stairRun);
    if(delta===48) assert.equal(s.player.jumps,2);
    if(edge.kind==='drop') { drops++; assert.ok(before.player.grounded && !s.player.grounded); }
    if(edge.kind==='gap' && delta<0) { descents++; assert.ok(!before.player.grounded); }
  }
  for(const height of [12,24,48,-48]) assert.ok(rises.has(height));
  assert.ok(stairs>=3 && paused && drops>0 && descents>0);
});

test('runner terrain: missing the second jump hits the high face, never snaps to the top', () => {
  const { step, state, results }=create();
  let missed=false;
  for(let i=0;i<120*60;i++) {
    const s=state();
    const high=s.blocks.find((b:Block)=>b.rise===48 && b.x+b.w>72);
    let cmd=drive(s);
    if(high && s.player.jumps===1 && cmd==='Space' && high.x<=72) {
      cmd='';
      missed=true;
    }
    step(1/120,cmd);
    if(state().mode==='crash') {
      assert.ok(missed);
      assert.equal(state().cause,'fall');
      assert.equal(state().roof,s.roof,'a failed jump must not change buildings');
      assert.ok(state().player.y>state().player.floor);
      assert.deepEqual(results,[state().score]);
      return;
    }
  }
  assert.fail('missing the second jump should fail at a raised edge');
});

test('runner terrain: one jump and a held dive can ride a rising rail over a 48 px wall', () => {
  const {step,state}=create();
  let onBridge=false, landed=false;
  for(let i=0;i<120*540;i++){
    const s=state();
    assert.equal(s.mode,'running');
    const bridge=s.rails.find((r:Block)=>r.rise && r.x+r.w>72);
    let cmd=drive(s);
    if(bridge && bridge.x<328) {
      if(s.player.rail) onBridge=true;
      if(!s.player.grounded) cmd='';
    }
    step(1/120,cmd,bridge?'ArrowDown':'');
    const next=state();
    if(onBridge && next.elevation-s.elevation===48) {
      assert.ok(next.player.rail && next.player.y<next.player.floor);
      landed=true;
    }
    if(landed && next.player.grounded) {
      assert.equal(next.player.y,next.player.floor);
      return;
    }
  }
  assert.fail('expected to reach the upper platform by rail');
});

test('runner: replay at different refresh rates has identical simulation and score', () => {
  const runs = [30,60,120,144].map(fps=>{
    const { step,state }=create();
    for (let i=0;i<fps*5;i++) {
      // Exact common input instants at all four display rates.
      const sixth=i*6/fps;
      const key=[8,20,25].includes(sixth)?'Space':[14,27].includes(sixth)?'KeyS':'';
      step(1/fps,key);
    }
    assert.equal(state().mode,'running');
    assert.ok(state().player.rail);
    return state();
  });
  for (const frame of runs) assert.deepEqual(frame, runs[0]);
});

// Supply only media clocks. All inputs, collisions, charge, song changes and
// score still go through the same public round API as the desktop.
function soundtrack(t: import('node:test').TestContext, length = 42, seed = 39, rejectPlayback = false) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Audio');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'Audio', original);
    else Reflect.deleteProperty(globalThis, 'Audio');
  });
  const tracks: Clip[] = [];
  class Clip {
    src = '';
    paused = true;
    volume = 0;
    playbackRate = 1;
    preservesPitch = false;
    clock = 0;
    plays = 0;
    seeks = 0;
    ended = false;
    onerror?: () => void;
    constructor() { tracks.push(this); }
    get currentTime() { return this.clock; }
    set currentTime(seconds:number) { this.seeks++; this.clock=seconds; this.ended=false; }
    get duration() { return this.src.endsWith('.ogg') ? 3.6 : length; }
    async play() {
      this.plays++;
      if (rejectPlayback) throw Error('playback rejected');
      this.paused = false;
    }
    pause() { this.paused = true; }
    removeAttribute() { this.src = ''; }
    load() {}
  }
  Object.defineProperty(globalThis, 'Audio', { configurable:true, value:Clip });
  const radio = { held:false, volume:1 };
  const options = { gameMusic:{holdRadio:(active:boolean) => { radio.held = active; }}, volume:()=>radio.volume };
  const round = create(seed, options);
  function frame(active = round) {
    for(const clip of tracks) if(!clip.paused) {
      clip.clock+=clip.playbackRate/120;
      if(clip.clock>=clip.duration) clip.ended=clip.paused=true;
    }
    active.step(1/120,drive(active.state()));
    return active.state();
  }
  return { ...round, frame, tracks, radio, setLength:(value:number) => { length=value; },
    restore:(from: typeof round, data:unknown) => create(from.currentSeed(), options, data) };
}

test('runner rooftops: sustained decks carry obstacles and local terrain through LIVE until a real crossing', async t => {
  const {frame,game,state}=soundtrack(t,180);
  let before=state(), worlds=0, road=0, crossing=0, changes=0, concerts=0;
  let higher=false, lower=false, backToZero=false, localHigh=false, steps=0, staircase=false;
  let lastHigh=-Infinity, twoByNinety=0;
  const onDeck=new Set<string>();
  await Promise.resolve();
  for(let i=0;i<120*1100 && worlds<6;i++) {
    const s=frame();
    assert.equal(s.mode,'running');
    if(before.phase==='road') road++;
    if(before.phase==='portal' && s.phase!=='portal') {
      assert.ok(changes>=2,'each song should offer more than one crossing');
      assert.equal(s.roof,0);
      assert.equal(s.elevation,0);
      assert.equal(s.cameraY,0);
      assert.equal(s.player.floor,before.player.floor);
      worlds++;
      lastHigh-=road; // The large-jump cooldown carries across song boundaries.
      road=crossing=changes=steps=0;
      await Promise.resolve();
    } else if(before.roof!==s.roof) {
      assert.equal(s.phase,'road');
      const delta=s.distance-before.distance;
      const edge=before.blocks.find((b:Block)=>b.roofChange && b.x+b.w>72 && b.x+b.w<=72+delta+1e-6);
      assert.ok(edge);
      assert.equal(edge.roofChange,s.roof-before.roof);
      assert.equal(Math.abs(s.elevation-before.elevation),48);
      assert.equal(s.roof,s.elevation);
      assert.ok(road-crossing>=(changes?18:12)*120);
      if (!changes) assert.ok(s.worldTime<45,'first crossing delayed past the opening');
      if (changes===1 && s.worldTime<=90) twoByNinety++;
      assert.ok(s.worldTime<=180-20+1/120);
      if(changes && s.roof>before.roof) higher=true;
      if(s.roof<before.roof) {
        assert.equal(edge.kind,'gap');
        lower=true;
        if(!s.roof) {
          assert.equal(before.roof,48);
          backToZero=true;
        }
      }
      changes++;
      crossing=road;
      steps=0;
    } else if (changes) {
      if(s.roof && s.phase==='encore' && before.phase==='road') concerts++;
      if(road-crossing<8*120) {
        assert.equal(s.elevation,s.roof);
        if(road-crossing>=60) {
          assert.equal(s.cameraY,s.roof);
          assert.equal(s.player.floor,166);
        }
      }
      if(s.elevation!==before.elevation) {
        const rise=s.elevation-before.elevation;
        if(s.roof && rise===48) localHigh=true;
        steps=rise===12?steps+1:0;
        if(steps>=3) staircase=true;
      }
      for(const b of s.blocks as Block[]) {
        if(b.x>72 && b.x<328 && b.roof===s.roof && !b.rise) onDeck.add(b.kind);
      }
      if(s.rails.length && s.player.floor===166) onDeck.add('rail');
    }
    if (s.phase==='road' && s.elevation-before.elevation===48) {
      assert.ok(road-lastHigh>=12*120,'local platforms and new roofs share the same jump cooldown');
      lastHigh=road;
    }
    before=s;
  }
  assert.equal(worlds,6);
  assert.ok(twoByNinety>=5,'repeated crossings should be visible in short runs including LIVE');
  assert.ok(higher && lower && backToZero && localHigh && staircase && concerts>0);
  for(const kind of ['box','sign','gap','wide','rail']) assert.ok(onDeck.has(kind),kind);
  game.dispose();
});

test('runner rooftops: a short recording keeps its playable outro without a late crossing', async t => {
  const {frame,game}=soundtrack(t,31);
  await Promise.resolve();
  for(let i=0;i<31*120;i++) {
    const s=frame();
    assert.equal(s.mode,'running');
    assert.equal(s.roof,0);
    assert.ok(s.blocks.every((b:Block)=>!b.roofChange));
  }
  assert.equal(game.snapshot().phase,'portal');
  game.dispose();
});

test('runner rhythm: seeded layouts, silent playback, tutorial and missing recording', async t => {
  const main=soundtrack(t,180);
  const muted={gameMusic:{holdRadio() {}}, volume:()=>0};
  const replay=create(39,muted), other=create(40,muted), classic=create();
  await Promise.resolve();
  let varied=false, shifted=false;
  for(let tick=1;tick<=120*16;tick++) {
    const s=main.frame();
    for(const round of [replay,other,classic]) round.step(1/120,drive(round.state()));
    if (tick%12) continue;
    assert.deepEqual(s,replay.state());
    if (tick<=120*6.5) {
      // Both introductory routes have spawned before timing first changes.
      assert.deepEqual(s,classic.state());
      assert.deepEqual(s.blocks,other.state().blocks);
    } else {
      varied ||= s.route!==other.state().route;
      shifted ||= s.blocks[0]?.x!==classic.state().blocks[0]?.x;
    }
  }
  assert.ok(varied && shifted);
  for(const round of [main,replay,other,classic]) round.game.dispose();
});

test('runner rhythm: metadata with rejected playback retains the original course across a portal', async t => {
  const failed=soundtrack(t,180,39,true), classic=create();
  await Promise.resolve();
  for(let tick=1;tick<=120*200;tick++) {
    const s=failed.frame();
    classic.step(1/120,drive(classic.state()));
    if (s.phase==='road' && s.worldTime===0) await Promise.resolve();
    if (tick%30===0) assert.deepEqual(s,classic.state());
  }
  classic.game.dispose();
  failed.game.dispose();
});

test('runner rhythm: a late decoder catches up without seeking, moving obstacles or changing input timing', async t => {
  const {frame,game,tracks}=soundtrack(t,180);
  const reference=create(39,{gameMusic:{holdRadio() {}}});
  await Promise.resolve();
  const song=tracks[1]!;
  let peak=1;
  for (let tick=1;tick<=120*12;tick++) {
    if (tick<=10) song.clock=0;
    const s=frame();
    reference.step(1/120,drive(reference.state()));
    if(tick%30===0) assert.deepEqual(s,reference.state());
    if(tick>=120*7.5) {
      assert.equal(song.playbackRate,1);
      assert.ok(Math.abs(song.clock-s.worldTime)<.021);
    }
    peak=Math.max(peak,song.playbackRate);
  }
  assert.ok(peak>1 && peak<=1.015 && song.preservesPitch);
  assert.equal(song.seeks,0);
  game.dispose();
  reference.game.dispose();
});

test('runner rhythm: reconstruct input times from real obstacle edges at top speed across all six songs', async t => {
  const {frame,game}=soundtrack(t,100);
  const bpm=[190,175,124,135,106,164];
  const totals=bpm.map(()=>({count:0, aligned:0, half:0}));
  let right=0, songs=0, last=0, resumedAt=0;
  await Promise.resolve();
  for(let i=0;i<120*630 && songs<6;i++) {
    const s=frame();
    assert.equal(s.mode,'running');
    if (s.phase!=='road') {
      assert.equal(s.blocks.length+s.rails.length,0);
      last=0;
      resumedAt=s.phase==='encore' ? s.worldTime+s.liveDuration-s.sectionTime : 0;
      if(s.phase==='portal' && !s.sectionTime) {
        assert.equal(s.worldTime,100);
        songs++;
      }
      continue;
    }
    if (s.worldTime===0) await Promise.resolve();
    // Coordinates are relative to the player. Read each group once at spawn
    // and use its first obstacle, not the second box or a later rail.
    const objects:Block[]=[...s.blocks,...s.rails];
    const group=objects.filter(o=>s.distance+o.x>right+1e-5);
    if (!group.length) continue;
    right=s.distance+group.at(-1)!.x;
    if (s.speed!==432) continue;
    const first=group[0]!, k=first.kind;
    const lead=k==='sign'||k==='long' ? .2+6/s.speed : k==='wide' ? .12 : k==='gap'||k==='drop' ? .16 :
      k==='box' ? (group.length===2 && group[1]!.kind==='box' ? .22 : .28)-9/s.speed : .28;
    const ahead=(first.x-s.player.x)/s.speed-lead;
    const when=s.worldTime+ahead;
    if (last) assert.ok(when-last>=.66-1e-6);
    if (resumedAt) assert.ok(when-resumedAt>=1.2-1e-6);
    resumedAt=0;
    last=when;
    const w=s.live.world, beat=s.live.beat+ahead*bpm[w]!/60;
    const total=totals[w]!;
    total.count++;
    if (Math.abs(beat*4-Math.round(beat*4))<1e-5) total.aligned++;
    if (Math.abs(beat*2-Math.round(beat*2))<1e-5) total.half++;
  }
  assert.equal(songs,6);
  for (const row of totals) {
    assert.ok(row.count>=20);
    assert.ok(row.aligned>=row.count*.45 && row.half>=row.count*.2,JSON.stringify(row));
  }
  game.dispose();
});

test('runner music: stale play, pause, resume preparation, timer parking, mute and disposal', async t => {
  const { tracks, radio, game, advance, step } = soundtrack(t);
  const [, song] = tracks;
  assert.ok(song);
  game.suspend();
  await Promise.resolve();
  assert.ok(!radio.held && song.paused);
  advance(.65,'KeyP');
  await Promise.resolve();
  advance(.25);
  assert.ok(radio.held && song.volume > 0);
  radio.volume = 0;
  step(.1);
  assert.equal(song.volume,0);
  assert.ok(!song.paused && radio.held);
  game.suspend();
  assert.ok(song.paused && !radio.held);
  game.park!();
  assert.ok(!radio.held);
  advance(.64,'KeyP');
  assert.ok(song.paused && !radio.held);
  advance(.01);
  await Promise.resolve();
  assert.ok(radio.held && !song.paused);
  assert.ok(Math.abs(song.currentTime-.35)<.001);
  game.dispose();
  assert.ok(!radio.held && tracks.every(a => a.paused && !a.src));
});

test('runner LIVE: all six recordings play through, first safe downbeat, whole bars, fade and silent portal', async t => {
  const { tracks, game, frame, state, radio } = soundtrack(t);
  const names = ['盛夏晴空','黄昏列车','幽灵东京','神明祭典','怪物迷城','甜蜜吸血鬼'];
  const tempos = [190,175,124,135,106,164];
  const worlds = new Set<string>();
  const seen = new Set<string>();
  let start=0, portals=0, warmed=false;
  await Promise.resolve();
  assert.match(tracks[0]!.src,/cheer\.ogg$/);
  for (let i=0;i<120*300 && portals<6;i++) {
    const prev=state();
    const now=frame();
    assert.equal(now.mode,'running');
    if (prev.phase!==now.phase) await Promise.resolve();
    assert.ok(radio.held);
    if (now.phase==='road' && now.charge>=35 && now.live.warmup>0) warmed=true;
    if (now.phase!=='portal') {
      const song=tracks.at(-1)!;
      assert.ok(!song.paused && song.src.endsWith('/0'+(names.indexOf(now.world)+1)+'.mp3'));
      assert.equal(song.plays,1);
      assert.equal(song.seeks,0);
      assert.ok(Math.abs(song.currentTime-now.worldTime)<1e-8);
    }
    if (now.phase==='encore') {
      assert.equal(now.rails.length+now.blocks.length,0);
      if (now.sectionTime>.6 && now.sectionTime<now.liveDuration-.8) assert.equal(now.live.level,1);
      if (now.sectionTime>.1 && now.sectionTime<.55) assert.ok(now.live.level>0 && now.live.level<1);
      if (now.liveDuration-now.sectionTime<.1) assert.ok(now.live.level<.05);
    }
    if (prev.phase===now.phase) continue;
    if (now.phase==='portal') {
      assert.equal(now.worldTime,42);
      assert.ok(tracks.every(a=>a.paused));
      assert.equal(now.blocks.length+now.rails.length,0);
      worlds.add(now.world);
    } else if (now.phase==='encore') {
      assert.ok(warmed);
      assert.ok(!tracks[0]!.paused);
      assert.ok(now.liveDuration>=5 && now.liveDuration<=8);
      const bars=now.liveDuration*tempos[names.indexOf(now.world)]!/240;
      assert.ok(Math.abs(bars-Math.round(bars))<.005);
      const beat=now.live.beat;
      assert.ok(Math.abs(beat-Math.round(beat/4)*4)<.015);
      assert.equal(now.live.level,0);
      assert.equal(now.coins.length,36);
      seen.add(now.world);
      warmed=false;
    }
    if (prev.phase==='encore') assert.equal(now.ticks-start,Math.round(prev.liveDuration*120));
    if (prev.phase==='portal') {
      assert.equal(now.ticks-start,3*120);
      portals++;
    }
    start=now.ticks;
  }
  assert.equal(worlds.size,6);
  assert.deepEqual(seen,worlds);
  game.dispose();
  assert.equal(radio.held,false);
});

test('runner LIVE: pausing freezes the show and a lost scene song releases the radio', async t => {
  const { tracks, game, frame, advance, state, radio } = soundtrack(t);
  assert.ok(tracks[0] && tracks[1]);
  await Promise.resolve();
  for (let i=0;i<120*42 && state().phase==='road';i++) frame();
  assert.equal(state().phase,'encore');
  for (let i=0;i<120;i++) frame();
  game.suspend();
  const paused=state();
  advance(1);
  assert.deepEqual(state(),paused);
  assert.ok(!radio.held && tracks.every(track=>track.paused));
  advance(.65,'KeyP');
  await Promise.resolve();
  assert.equal(state().worldTime,paused.worldTime);
  frame();
  assert.ok(!tracks[1].paused && radio.held);
  assert.ok(!tracks[0].paused && Math.abs(tracks[0].currentTime-state().sectionTime)<1e-8);
  tracks[1].onerror!();
  assert.ok(!radio.held && tracks.every(track=>track.paused));
  game.dispose();
});

test('runner LIVE: full charge near the end carries to the next song without cutting a show', async t => {
  const length=21;
  const { frame, radio, state, game } = soundtrack(t,length);
  await Promise.resolve();
  let portal = false;
  for(let i=0;i<120*40;i++){
    const before=state(), now=frame();
    if(before.phase!==now.phase) await Promise.resolve();
    if(now.phase==='portal'){
      assert.equal(now.worldTime,length);
      assert.ok(now.energy>=39 && radio.held);
      portal=true;
    }
    if(now.phase==='encore'){
      assert.ok(portal && now.worldTime<3);
      assert.equal(now.energy,before.energy-39);
      game.dispose();
      return;
    }
  }
  assert.fail('expected the charged show at the next song');
});

test('runner LIVE: the extra beat in the monster song never reverses animation or splits a bar', async t => {
  const { frame, state, game }=soundtrack(t,255.0712,88000);
  await Promise.resolve();
  let prev=state();
  assert.equal(prev.world,'怪物迷城');
  for (let i=0;i<120*192;i++) {
    const now=frame();
    assert.equal(now.mode,'running');
    const delta=now.live.beat-prev.live.beat;
    assert.ok(delta>0 && delta<.015);
    if (prev.worldTime<182.3232 && now.worldTime>=182.3232) {
      assert.ok(Math.abs(now.live.beat-320)<.015);
    }
    if (prev.phase!==now.phase) {
      assert.ok(Math.abs(now.live.beat/4-Math.round(now.live.beat/4))<.005);
    }
    prev=now;
  }
  game.dispose();
});

test('runner music: late metadata cannot extend a world after its last obstacle', async t => {
  const { step, state, setLength, game }=soundtrack(t,NaN);
  await Promise.resolve();
  for(let i=0;i<60*360 && state().phase!=='portal';i++){
    const s=state();
    if(s.worldTime>=179.98) setLength(247.44);
    step(1/60,drive(s));
  }
  assert.equal(state().phase,'portal');
  assert.equal(state().worldTime,180);
  game.dispose();
});

test('runner: walking off edges allows a short grace period then triggers the fall animation', () => {
  for (const jump of [true,false]) {
    const {state,step,results}=create();
    for(let i=0; i<120*60; i++){
      const s=state();
      if (!s.player.grounded && s.player.jumps===1 && s.player.vy>0 &&
          s.blocks.some((b:Block)=>b.kind==='gap' && b.x<=72 && b.x+b.w>72)){
        if (jump) {
          step(.04);
          step(.1,'Space');
          assert.equal(state().player.jumps,1);
          assert.ok(state().player.y<166);
        } else {
          step(.2);
          assert.equal(state().cause,'fall');
          assert.equal(results.length,1);
        }
        break;
      }
      const b=s.blocks.find((b:Block)=>b.x+b.w>=72);
      step(1/120, b?.kind==='gap'?'':drive(s));
      assert.ok(i<120*60-1,'expected a gap');
    }
  }
});

test('runner: clear a three-string chain via visible tail markers, earning each bonus once', () => {
  const {step,state}=create(70932);
  const seen=new Set<number>();
  for(let i=0;i<60*480 && !seen.has(3);i++){
    const s=state();
    const r=s.rails.find((r:Block)=>r.x+r.w>=72);
    let key=drive(s);
    if (r && !key) {
      if (s.player.grounded && r.x>72 && r.x-72<.27*s.speed) key='Space';
      if (s.player.rail && r.scored && s.rails.at(-1)!==r) key='Space';
    }
    step(1/60,key,'ArrowDown');
    const after=state();
    assert.equal(after.mode,'running');
    if (after.combo>s.combo) {
      const distancePoints=10*(Math.floor(after.distance/100)-Math.floor(s.distance/100));
      assert.equal(after.score-s.score-distancePoints-10*(after.notes-s.notes),20*after.combo);
      seen.add(after.combo);
    }
  }
  assert.deepEqual([...seen],[1,2,3]);
});

function savedRun(from: ReturnType<typeof create>) {
  const data = JSON.stringify(from.game.checkpoint());
  assert.ok(data && data !== 'null');
  return JSON.parse(data);
}

test('runner: offline restoration keeps the last known records and reconnect rechecks real leads', () => {
  const source=create(39,{bestScore:500,herScore:0});
  source.advance(.6);
  const first=source.game.score;
  assert.ok(first>0);
  assert.match(source.state().notice,/超过 Miku/);
  const copy=create(39,{},savedRun(source));
  source.game.dispose();
  assert.equal(copy.state().best,500);
  assert.equal(copy.state().rival,0);
  copy.game.updateScores(800,first);
  assert.doesNotMatch(copy.state().notice,/超过 Miku/);
  copy.advance(.65,'KeyP');
  copy.advance(.45);
  assert.ok(copy.game.score>first);
  assert.match(copy.state().notice,/超过 Miku/);
  copy.game.updateScores(800,390);
  assert.doesNotMatch(copy.state().notice,/超过 Miku/);
  assert.equal(savedRun(copy).game.target,390);
  copy.game.dispose();
});

test('runner: a restored half-step, dive and remaining resume delay survive a second save', () => {
  const source = create();
  source.advance(.2, 'Space');
  source.step(1/240, 'ArrowDown');
  assert.ok(source.state().player.diving);
  const first = create(source.currentSeed(), {}, savedRun(source));
  first.advance(.25,'KeyP');
  assert.equal(first.state().delay,48/120);
  const second = create(first.currentSeed(), {}, savedRun(first));
  second.advance(.4,'KeyP');
  assert.deepEqual(second.state(),source.state());
  for (const game of [source,second]) game.step(1/240);
  assert.equal(source.state().ticks,25);
  assert.deepEqual(second.state(),source.state());
  for (const r of [source,first,second]) {
    assert.deepEqual(r.results,[]);
    r.game.dispose();
  }
});

test('runner: real rail, canopy, roof and stairs replay identically across a JSON checkpoint', () => {
  const run = create(), checked = new Set<string>();
  let previous = run.state(), stairs = 0;
  for (let tick=0; tick<120*540 && checked.size<4; tick++) {
    const s = run.state();
    assert.equal(s.mode,'running');
    if (s.elevation!==previous.elevation) stairs = s.elevation-previous.elevation===12 ? stairs+1 : 0;
    const long = s.player.slide && s.blocks.some((b:Block) => b.kind==='long' && b.x<72 && b.x+b.w>66 && b.x+b.w-66<s.speed*.12);
    const label = s.player.rail ? 'rail' : long ? 'canopy' :
      s.roof!==previous.roof && s.roof>0 ? 'roof' : stairs>=2 ? 'stairs' : '';
    if (label && !checked.has(label)) {
      const data = savedRun(run);
      if (label==='rail' || label==='canopy') {
        const damaged = JSON.parse(JSON.stringify(data));
        damaged.game[label==='rail'?'rail':'under'] = 9999;
        const invalid = runner.create();
        assert.equal(invalid.restoreCheckpoint(damaged),false);
        invalid.dispose();
      }
      // Compare against the uninterrupted run using the same future random stream.
      const copy = create(run.currentSeed(),{},data);
      assert.equal(copy.game.mode(),'paused');
      copy.advance(.65,'KeyP');
      assert.deepEqual(copy.state(),s);
      for (let i=0;i<145;i++) {
        const key=drive(run.state());
        run.step(1/120,key);
        copy.step(1/120,key);
        assert.deepEqual(copy.state(),run.state(),label+' tick '+i);
      }
      assert.deepEqual(copy.results,[]);
      copy.game.dispose();
      checked.add(label);
    }
    previous=run.state();
    const rail=previous.rails[0];
    const attach=!checked.has('rail') && rail && previous.player.grounded &&
      rail.x>72 && (rail.x-72)/previous.speed<=.28;
    run.step(1/120,attach?'Space':drive(previous),checked.has('rail')?'':'ArrowDown');
  }
  assert.deepEqual(checked,new Set(['rail','canopy','roof','stairs']));
  run.game.dispose();
});

test('runner: damaged world, clock and geometry never enter play or record a score', () => {
  const run=create();
  run.advance(.6);
  const valid=savedRun(run);
  assert.ok(valid.game.blocks.length && valid.game.coins.length);
  const restored=runner.create();
  for (const bad of [{world:6},{phase:'unknown'},{elapsed:2},{worldTick:-1},{blocks:[null]},{coins:[{y:1}]}]) {
    assert.equal(restored.restoreCheckpoint({...valid,game:{...valid.game,...bad}}),false);
    assert.equal(restored.mode(),'home');
    assert.equal(restored.canExit(),false);
    assert.equal(restored.settleNow(),false);
  }
  assert.ok(restored.restoreCheckpoint(valid));
  run.game.dispose();
  restored.dispose();
});

test('runner music: exit cancel preserves play and pause, direct settlement and impact stop audio once', async t => {
  const run = soundtrack(t), {game,radio,tracks,results}=run;
  await Promise.resolve();
  for(let i=0;i<90;i++)run.frame();
  const playing=run.state();
  game.exitMenu(true);
  assert.ok(!radio.held && tracks.every(c=>c.paused));
  run.step(.4,'Space');
  assert.deepEqual(run.state(),playing);
  game.exitMenu(false);
  await Promise.resolve();
  assert.deepEqual(run.state(),playing);
  assert.ok(radio.held && !tracks[1]!.paused);
  run.step(1/120);
  assert.equal(run.state().ticks,playing.ticks+1);
  run.step(0,'KeyP');
  const paused=run.state();
  game.exitMenu(true);
  game.exitMenu(false);
  await Promise.resolve();
  assert.deepEqual(run.state(),paused);
  assert.ok(tracks.every(c=>c.paused));
  game.exitMenu(true);
  assert.ok(game.settleNow());
  assert.ok(!game.canExit() && !game.settleNow() && game.done);
  assert.equal(game.checkpoint(),null);
  game.dispose();
  assert.deepEqual(results,[paused.score]);
  assert.ok(!radio.held && tracks.every(c=>c.paused && !c.src));

  const crash=create(39,{gameMusic:{holdRadio:(on:boolean)=>{radio.held=on;}}});
  await Promise.resolve();
  crash.advance(1.8);
  assert.equal(crash.state().mode,'crash');
  assert.ok(!crash.game.canExit() && !crash.game.settleNow());
  assert.equal(crash.game.checkpoint(),null);
  assert.ok(!radio.held);
  crash.advance(2);
  assert.deepEqual(crash.results,[crash.game.score]);
  crash.game.dispose();
});

test('runner LIVE: all six songs, cheers and silent portals resume at the saved tick', async t => {
  const media=soundtrack(t), {tracks,radio,frame}=media;
  let run: ReturnType<typeof create>=media;
  const shows=new Set<string>(),portals=new Set<string>();
  await Promise.resolve();
  for(let i=0;i<120*300 && portals.size<6;i++) {
    const s=frame(run);
    assert.equal(s.mode,'running');
    if (s.phase==='road' && !s.worldTime) await Promise.resolve();
    if (s.sectionTime!==1 || s.phase==='road') continue;
    const live=s.phase==='encore';
    const song=tracks.at(-1)!.src;
    run.game.exitMenu(true);
    const saved=savedRun(run);
    assert.ok(tracks.every(c=>c.paused));
    if (live) {
      run.game.exitMenu(false);
      await Promise.resolve();
      run.step(0);
      assert.deepEqual(run.state(),s);
      assert.ok(!tracks.at(-1)!.paused && !tracks.at(-2)!.paused);
      assert.ok(Math.abs(tracks.at(-2)!.currentTime-s.sectionTime)<1e-8);
      run.game.exitMenu(true);
    }
    assert.deepEqual(run.results,[]);
    run.game.dispose();
    assert.ok(!radio.held);
    run=media.restore(run,saved);
    const paused=run.state();
    assert.equal(paused.mode,'paused');
    run.step(.35);
    assert.deepEqual(run.state(),paused);
    run.advance(77/120,'KeyP');
    assert.ok(!radio.held && tracks.every(c=>c.paused));
    run.step(1/120);
    await Promise.resolve();
    run.step(0);
    assert.deepEqual(run.state(),s);
    const road=tracks.at(-1)!,cheer=tracks.at(-2)!;
    assert.equal(road.src,song);
    assert.ok(radio.held);
    if (live) {
      shows.add(s.world);
      assert.ok(!road.paused && !cheer.paused);
      assert.ok(Math.abs(road.currentTime-s.worldTime)<1e-8);
      assert.ok(Math.abs(cheer.currentTime-s.sectionTime)<1e-8);
    } else {
      portals.add(s.world);
      assert.equal(s.worldTime,42);
      assert.ok(road.paused && cheer.paused);
    }
  }
  assert.equal(shows.size,6);
  assert.deepEqual(portals,shows);
  run.game.dispose();
  assert.ok(!radio.held && tracks.every(c=>c.paused && !c.src));
});
