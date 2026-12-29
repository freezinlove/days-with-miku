// Private, headless handheld session. Neither the room nor the CRT imports this module.
import { games } from '../index.js';
import { snake, wing, echo } from './classics.js';

function generator(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

// Give the runner's normal beat scheduler the local track clock, without
// decoding songs, opening an audio device or touching the room radio.
function clock(tracks) {
  return class {
    get duration() { return tracks[Number(this.src.match(/(\d+)\.mp3$/)?.[1])-1] || 0; }
    currentTime = 0;
    play() { return this.duration || this.src.endsWith('.ogg') ? Promise.resolve() : Promise.reject(); }
    pause() {}
    removeAttribute() {}
    load() {}
  };
}

// Snapshots also serve saves and QA. Hand only visible cues to a player,
// never the board, queued spawns, route generator or enemy attack clocks.
function observation(s) {
  const {mode,player,phase,hp,maxHp} = s;
  const inside = o => o.x >= 0 && o.x <= 328 && o.y >= 0 && o.y <= 212;
  const point = o => o && {x:o.x,y:o.y};
  switch (s.id) {
    case 'leek-loop':
      return {mode,player,level:s.level,body:s.body,leek:s.leek,cherry:s.cherry,phones:s.phones};
    case 'beat-wing':
      return {mode,player,speed:s.speed,gates:s.gates.filter(g=>g.x<=328)};
    case 'echo-rush':
      return {mode,player,hp,maxHp,choices:s.choices,enemies:s.enemies,loot:s.loot,noise:s.noise};
    case 'note-runner':
      return {mode,phase,player,speed:s.speed,rails:s.rails.filter(o=>o.x<328).map(point),
        blocks:s.blocks.filter(o=>o.x<328).map(({x,w,h,kind})=>({x,w:Math.min(w,328-x),h,kind}))};
    case 'note-fighter': {
      const {mix,hero} = s;
      return {mode,phase,room:s.room,wave:s.wave,options:s.options,choice:s.choice,
        hero:{...hero,inv:!!hero.inv},pickup:point(s.pickup),starHeart:point(s.starHeart),
        mix:mix && {mode:mix.mode,move:mix.move,tx:mix.tx,ty:mix.ty,marks:mix.marks.map(point)},
        enemies:s.enemies.filter(inside).map(e=>({
          x:e.x, y:e.y, kind:e.kind, hp:e.hp, state:e.state, shield:e.shield,
          attack:['windup','settle'].includes(e.state) ? e.attack : undefined,
          aimX:['windup','dive'].includes(e.state) ? e.aimX : undefined,
          safe:['staffCue','sounding'].includes(e.state) ? e.safe : undefined,
          marks:e.marks, sweep:point(e.sweep),
        })),
        shots:s.shots.filter(inside).map(({kind,x,y,vx,vy,team})=>({kind,x,y,vx,vy,team}))};
    }
  }
}

function keyboard(random, skill, delay) {
  const queue = [], pressed = new Set(), taps = new Set();
  let held = [], down = new Set(), when = 0;
  const keys = {
    hold(codes, offset = 0) { queue.push({at:when+offset, codes}); },
    tap(code, offset = 0, duration = .055) {
      queue.push({at:when+offset, code, press:true}, {at:when+offset+duration, code, press:false});
    },
  };
  return {
    plan(time) {
      // A combination shares the same timing error so chords survive.
      when = time + delay + (random()-.5)*(.024-.012*skill);
      return keys;
    },
    send(round, time) {
      pressed.clear();
      if (queue.length) {
        queue.sort((a,b)=>a.at-b.at);
        while (queue.length && queue[0].at <= time) {
          const event = queue.shift();
          if (event.codes) held = event.codes;
          else if (event.press) taps.add(event.code);
          else taps.delete(event.code);
          const next = new Set([...held,...taps]);
          for (const code of down) if (!next.has(code)) round.key?.(code,false,time*1000);
          for (const code of next) if (!down.has(code)) {
            pressed.add(code);
            round.key?.(code,true,time*1000);
          }
          down = next;
        }
      }
      round.update(1/60,{pressed, down},time*1000);
    },
  };
}

export async function play({game,seed,rounds=0,completed=0,seconds=900,tracks=[]}, observe) {
  const def = games.find(g=>g.id===game);
  const control = game==='note-fighter' ? (await import('./fighter.js')).fighter :
    game==='note-runner' ? (await import('./runner.js')).runner :
      {'leek-loop':snake,'beat-wing':wing,'echo-rush':echo}[game];
  // Game RNG and player RNG must be independent. Never give the player
  // the level generator, a target score, or access to the game instance.
  // Simply XORing two xorshift seeds couples the first move to the level.
  const random = generator(Math.imul(seed ^ (seed >>> 16), 0x9e3779b1));
  const form = random();
  const adjustment = form<.15 ? -.19 : form<.75 ? 0 : form<.95 ? .10 : .20;
  const skill = Math.min(1, Math.max(0, rounds/(rounds+20) + adjustment));
  // Rehearsed combat sequences are a little faster than unplanned turns.
  // A newly visible cue also waits for the next observation before this delay.
  const reaction = game==='note-fighter' ? .206 - .076*skill - adjustment*.18 :
    .22 - .07*skill - adjustment*.07;
  const delay = Math.max(.124, reaction + (random()-.5)*.034);
  const input = keyboard(random,skill,delay);
  const decide = control({random,skill,delay});
  const isRunner = game==='note-runner';
  const profile = JSON.stringify({completed,difficulty:Math.min(8,completed+1)});
  let result, round;
  // Only installed inside the one-shot Node worker. Missing files use the
  // game's own offline fallback, including its normal non-musical routes.
  if (isRunner && 'Audio' in globalThis) throw Error('Handheld needs an isolated runtime');
  if (isRunner) globalThis.Audio = clock(tracks);
  try {
    round = def.create(generator(seed),{
      storage:{getItem:()=>profile, setItem(){}},
      gameMusic: isRunner ? {holdRadio(){}} : undefined,
      onScore(score,floor,progress) { result = {score,...(floor && {floor}),...progress}; },
    });
    await round.ready;
    if (round.mode()!=='home') throw Error('Cannot start handheld game');
    if (round.key) {
      round.key('Enter',true,0);
      round.key('Enter',false,0);
    } else {
      const pressed = new Set(['Enter']);
      if (game==='beat-wing') pressed.add('Space');
      round.update(0,{pressed,down:new Set()});
    }
    let next = 0;
    for (let tick=0; !result && tick<seconds*60; tick++) {
      const t = tick/60;
      if (isRunner) await Promise.resolve(); // let a track change finish
      if (t >= next) {
        const {best,rival,bestScore,...s} = round.snapshot(true);
        observe?.(s,t);
        decide(observation(s),t,input.plan(t));
        next += .10 - .03*skill + (random()-.5)*.024;
      }
      input.send(round,t);
    }
    if (!result && round.canExit()) round.settleNow();
    if (!result) throw Error('No handheld result');
    return result;
  } finally {
    round?.dispose();
    if (isRunner) delete globalThis.Audio;
  }
}
