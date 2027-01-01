// Read the same cues as a player. All timing is measured here from first
// sight of a pose, never from the enemy's attack clock or next pattern.
export function fighter({ random, skill, delay }) {
  let shield, blockedSince;
  let lastCue, seen, cleared, jumpAt = 0, specialAt = 0, picked = 0;
  return (s, t, keys) => {
    const p = s.hero;
    if (s.mode === 'pick') {
      if (picked === s.room) return;
      picked = s.room;
      keys.hold([]);
      const priority = random() < .78 ? ['basic','spin','summon'] : ['spin','summon','basic'];
      const upgrade = priority.find(x => s.options.includes(x));
      if (upgrade !== s.options[s.choice]) keys.tap('ArrowRight');
      keys.tap('Enter', .27);
      return;
    }
    if (s.phase === 'travel') return keys.hold([]);
    const enemies = s.enemies.filter(e => e.hp > 0 && e.state !== 'spawn' && e.x >= 0 && e.x <= 328);
    const dx = a => Math.abs(a.x - p.x);
    const next = p.x + p.vx * delay * (.6 + .25*skill);
    const walk = (x, reach = 12) => x > next + reach ? 'KeyD' : x < next - reach ? 'KeyA' : '';
    const move = (...codes) => keys.hold(codes.filter(Boolean));
    const jump = (drop = false) => {
      if (!p.ground || t < jumpAt) return;
      jumpAt = t + delay + .21;
      if (drop) keys.tap('KeyS', 0, .13);
      keys.tap('Space', drop ? .04 : 0, drop ? .07 : .29);
    };
    const cast = code => {
      if (t < specialAt) return;
      keys.tap(code);
      specialAt = t + delay + .13;
    };
    const valley = s.room === 7 || s.room === 14;
    const solid = valley && p.y === 146;
    if (s.phase !== 'clear') cleared = undefined;
    else cleared ??= t;
    const heart = s.starHeart || (p.hp < p.maxHp && s.pickup);
    if (!enemies.length || s.phase === 'clear') {
      if (heart && (!cleared || t - cleared < 3.4)) {
        if (heart.y < p.y - 34 && dx(heart) < 43) jump();
        if (heart.y > p.y && p.platform && !solid) jump(true);
        return move(walk(heart.x, 9));
      }
      if (s.phase === 'clear') {
        if (valley && p.y > 146 && p.x > 204) jump();
        return move('KeyD');
      }
      return move();
    }
    const rank = e => dx(e) + Math.abs(e.y-p.y)*3 + (e.kind==='bat'?35:0) + (e.state==='windup'?-30:0);
    const e = enemies.reduce((a,b) => rank(a) < rank(b) ? a : b);
    const boss = s.room % 4 === 0, d = dx(e);
    const face = p.x < e.x ? 'KeyD' : 'KeyA';
    const closing = (e.x - p.x)*p.dir >= 0;
    const cue = e.state + e.attack;
    if (cue !== lastCue) { lastCue = cue; seen = t; }
    const nearby = enemies.filter(m => dx(m) < 42 && Math.abs(m.y-p.y) < 25);
    const shot = s.shots.find(b => !b.team && b.x >= 0 && b.x <= 328 &&
      (p.x-b.x)*b.vx > 0 && dx(b) < (b.kind==='gear'?45:23) + delay*Math.abs(b.vx-p.vx) &&
      b.y + delay*b.vy > p.y-36 && b.y + delay*b.vy < p.y+6);
    if (p.energy === 39 && (boss || enemies.length >= 5 && (!valley || s.wave===3 || p.hp<=2))) cast('KeyL');
    if (shot?.kind === 'gear') {
      jump();
      return move();
    }
    if (shot?.kind === 'wave') jump();
    else if (shot) {
      if (p.dir * (shot.x-p.x) < 0 || p.action && !p.spin && !boss) {
        if (!p.spin && !boss) cast('KeyI');
        else jump();
      }
      return move(p.dir * (shot.x-p.x) < 0 && (shot.x > p.x ? 'KeyD' : 'KeyA'), 'KeyJ');
    }
    if (e.kind === 'knight') {
      if (shield !== e.shield) { shield = e.shield; blockedSince = t; }
      // After repeatedly missing the stun window, stop chasing across the
      // arena. Step down and try to break the shield from the same side.
      if (shield && t - blockedSince > 24 && e.state !== 'charge' && e.attack !== 'charge') {
        if (p.platform && d < 82) jump(true);
        if (d > 114) return move(!closing && face);
        if (p.ground && !p.platform && !p.summon && closing && d > 24 && d < 55) {
          cast('KeyO');
          return move();
        }
      }
      if (e.state === 'charge' || e.state === 'windup' && e.attack === 'charge') {
        if (!p.platform && (e.state === 'charge' || t - seen > .87 + d/230 - delay)) jump();
        return move();
      }
      if (e.state === 'windup' && e.attack === 'slam') {if(t-seen>.62-delay)jump();return move();}
      if (e.shield > 0 && p.platform && e.state !== 'stun') return move(!closing && face);
      if (e.state === 'shoot' && !p.spin) cast('KeyI');
      if (e.state === 'windup' && e.attack === 'shoot' && d < 78) return move(e.x < p.x?'KeyD':'KeyA');
      if (e.state === 'shoot' || e.state === 'windup' && e.attack === 'shoot') return move(!closing && face);
    }
    if (e.kind === 'conductor' && e.y < 145) {
      if (e.state === 'gearCue' || s.shots.some(b=>b.kind==='gear'&& b.x>=0&&b.x<=328)) return move();
      if (['pipeCue','betweenNotes','release'].includes(e.state)) {
        const note=s.shots.find(b=>b.kind==='note' && !b.team && b.x>=0 && b.x<=328);
        return move(note && (note.x-p.x)*p.dir<0 && (note.x>p.x?'KeyD':'KeyA'));
      }
      if (p.y > 114 && Math.abs(p.x - 136) < 40) {
        jump();
        if (p.airJump && p.vy > -134 && t >= jumpAt) {keys.tap('Space');jumpAt=t+.42;}
      }
      return move(walk(135,19) || p.y<120 && !closing && face, p.y < 126 && d < 52 && 'KeyJ');
    }
    if (e.kind === 'owl' && !['perched','tumble'].includes(e.state)) {
      if (e.state === 'diveCue' && t-seen > .69-delay) jump();
      if (e.state === 'swoop' && p.airJump && t > jumpAt) {keys.tap('Space');jumpAt=t+.42;}
      if (p.platform && !['swoop','diveCue','glide'].includes(e.state)) jump(true);
      if (e.state === 'swing' && e.sweep && Math.abs(e.sweep.x-164)<48) cast('KeyJ');
      if (e.state === 'fanRest' || e.state === 'fanCue') return move(!closing && face);
      return move(walk(145,12));
    }
    if (s.mix && ['cue','cross','rush','scratch','chord','leap','drop'].includes(s.mix.mode)) {
      if (s.mix.move === 'chord') {
        const blue = enemies.find(dj => dj.kind === 'vinyl');
        if (s.mix.mode === 'chord' && !p.spin && !p.action) cast('KeyI');
        return move(blue && (blue.x-p.x)*p.dir<0 && (blue.x>p.x?'KeyD':'KeyA'));
      }
      if (['leap','pulse'].includes(s.mix.move) && Math.abs(s.mix.tx-p.x)<69)
        return move(s.mix.tx>164?'KeyA':'KeyD');
      if (s.mix.move === 'cross' || ['disc','rush'].includes(s.mix.move)) {
        const high = s.mix.move === 'cross' || s.mix.ty > 141;
        if (p.platform !== high) jump(!high);
        return move(high && walk(p.x>164 ? 240 : 88));
      }
      if (s.mix.move === 'drop' && s.mix.marks.length) {
        const safe = s.mix.marks[0].x + (s.mix.marks[0].x>164 ? -31 : 31);
        return move(walk(safe,9));
      }
    }
    if (e.kind === 'whale') {
      if (e.state==='cadenza' && p.platform) {
        jump(true);
        return move(walk(e.x,25));
      }
      if (['staffCue','sounding'].includes(e.state)) {
        if (e.safe === 178) {if (p.platform) jump(true);return move();}
        if (p.y > e.safe) jump();
        if (p.airJump && p.vy > -100 && p.y>120 && t>jumpAt) { keys.tap('Space');jumpAt=t+.42; }
        const left = e.safe === 148 ? 54 : 122;
        return move(walk(p.x > 164 ? 328-left : left));
      }
      if (e.state === 'submerge') return move(walk(164,47));
      if (['blowCue','bubbles'].includes(e.state) || e.state==='settle' && e.attack==='notes') return move(!closing && face);
      if (e.state === 'rain' || e.state==='settle' && e.attack==='rain') {
        const x = e.marks[0];
        return move(walk(x + (x>164 ? -34:34), 9));
      }
      if (e.state === 'inhale' || e.state === 'breathCue') {
        if(p.platform) jump(true);
        return move(d<65 && (p.x>e.x?'KeyD':'KeyA'));
      }
      if (['tailCue','tailBeats'].includes(e.state) || e.state==='settle') {
        if (!p.platform) jump();
        return move(walk(p.x>164 ? 278 : 50));
      }
    }
    const dive = enemies.find(b => b.kind==='bat' && (b.state==='windup'||b.state==='dive'));
    if (dive && p.ground && !p.inv) {
      const aim = dive.aimX + Math.sign(dive.x-dive.aimX)*16;
      if (Math.abs(aim-p.x) < 52 || Math.abs(aim-next) < 52) {
        const right = aim<70 || (aim<258 && p.x>aim);
        return move(right?'KeyD':'KeyA','KeyJ');
      }
    }
    if (!boss && p.ground && !p.inv && (!p.action||skill>.55) && nearby.some(z => z.state==='windup' && z.attack==='bash')) {
      jump(); return move(face);
    }
    if (!boss && p.ground && nearby.length >= 2 && !p.spin) cast('KeyI');
    if (e.shield && closing && d > 36 && d < 65 && !p.summon && !p.action && !boss) cast('KeyO');
    if (p.ground && p.platform && !solid && e.y > p.y + 24 && d < 53) {
      jump(true);return move();
    }
    if (p.ground && !p.action) {
      if (e.y < p.y - 27 && d < 52 && (e.kind!=='blob'||valley||enemies.length===1)) {
        if (e.kind === 'bat' && closing) {
          move('KeyW','KeyJ');return;
        }
        jump();
      }
    }
    if (!p.ground && !p.slam && !p.action && d < 25 && e.y-p.y>12 && p.vy>0)
      return move('KeyS','KeyJ');
    if (!boss && p.ground && d > 48 && skill > .3) {
      const shooter = enemies.find(z => z.kind === 'horn' || z.kind === 'duet');
      if (shooter && (shooter.state === 'windup' || s.shots.some(b => !b.team && b.kind === 'note' && dx(b) < 100)))
        return move(!closing && face);
    }
    if (!boss && !valley && p.ground && p.y===178 && !nearby.length && enemies.length>1 && !p.action && d>68 && t>=specialAt) {
      const dir = e.x>p.x ? 'KeyD':'KeyA';
      move();
      keys.tap(dir,.03); keys.tap(dir,.16); keys.tap('KeyJ',.20);specialAt=t+1.2;
      return;
    }
    const chase = walk(e.x, 23) || (!closing && face);
    move(chase, d < 48 + delay * 58 && Math.abs(e.y-p.y)<28 && 'KeyJ');
  };
}
