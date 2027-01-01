// These players see one frame at a time. Keep only their own intentions
// between observations, never the live objects returned by snapshot().
const arrows = ['ArrowRight','ArrowDown','ArrowLeft','ArrowUp'];
const axis = [[1,0],[0,1],[-1,0],[0,-1]];

export function snake({random, skill, delay}) {
  let head, heading = 0;
  const depth = 2 + Math.round(skill * 3);
  const greedy = .5 + random() * 3;
  const weight = .60 + skill * .13;
  return (s,t,keys) => {
    if (s.mode !== 'running') return;
    const here = s.player.y * 20 + s.player.x;
    if (here === head) return;
    head = here;
    // Aim one square ahead. Turn midway through the following square,
    // getting less time to correct a bad turn as the board speeds up.
    const period = .26 * .9 ** (s.level - 1);
    const x = s.player.x + axis[heading][0], y = s.player.y + axis[heading][1];
    const occupied = new Set(s.body.map(p => p.y * 20 + p.x));
    const targets = [s.leek, s.cherry, s.phones].filter(p => p && (x !== p.x || y !== p.y));
    // Look for an escape past the food before committing to a corridor.
    function route(x,y,n) {
      const i = y * 20 + x;
      if (x < 0 || x >= 20 || y < 0 || y >= 10 || occupied.has(i)) return -Infinity;
      let value = targets.length ? -Infinity : 0;
      for (const p of targets) {
        const distance = Math.abs(x-p.x) + Math.abs(y-p.y);
        value = Math.max(value, (p === s.leek ? 0 : greedy) - distance + (distance ? 0 : 4));
      }
      if (!n) return value;
      occupied.add(i);
      let future = -Infinity;
      for (const [dx,dy] of axis) future = Math.max(future,route(x+dx,y+dy,n-1));
      occupied.delete(i);
      if (value >= 4 && Number.isFinite(future)) return value;
      return (1-weight) * value + weight * future;
    }
    occupied.add(y*20+x);
    let best = -Infinity, turn = heading;
    for (const dir of [heading,(heading+1)%4,(heading+3)%4]) {
      const [dx,dy] = axis[dir];
      const value = route(x+dx,y+dy,depth-1) + (dir === heading ? .25 : 0) + random() * .4;
      if (value > best) { best = value; turn = dir; }
    }
    if (turn !== heading) keys.tap(arrows[turn], Math.max(0,1.42*period - .045 - delay));
    heading = turn;
  };
}

export function wing({random, skill, delay}) {
  let wait = 0;
  return (s,t,keys) => {
    if (s.mode !== 'running' || t < wait) return;
    const {x,y,vy} = s.player;
    // A short burst carries the bird about 18 px above the tap.
    // Lead the change of height across two visible openings.
    const ahead = x + (delay - .10 + .22 * skill) * s.speed;
    const gates = s.gates.filter(g => g.x <= 328 && !g.broken && g.x > x-21);
    const [a,b] = gates;
    let aim = a?.center ?? 108;
    if (a && b) aim += (b.center - a.center) * Math.max(0,Math.min(1,(ahead-a.x)/(b.x-a.x)));
    if (a?.power && Math.abs(a.x + a.power.offset - ahead)<25 && a.power.type === 'shield')
      aim += (a.power.y-aim)*.6;
    const d = delay + .045;
    const altitude = y + vy*d + 108*d*d;
    if (altitude >= aim + 10 + (random()-.5)*(34-13*skill)) {
      keys.tap('Space');
      wait = t + delay + .06;
    }
  };
}

const directions = [...axis,[1,1],[-1,1],[-1,-1],[1,-1],[0,0]].map(([x,y]) => {
  const norm = Math.hypot(x,y) || 1;
  const codes = [];
  if (x) codes.push(x>0 ? 'ArrowRight' : 'ArrowLeft');
  if (y) codes.push(y>0 ? 'ArrowDown' : 'ArrowUp');
  return {x:x/norm,y:y/norm,codes};
});
// Favour crowd control and variety, with a stronger preference for healing at low HP.
const cards = {beam:6,disc:7,shield:4,boost:5,heart:4,speaker:6,magnet:4,ghost:5};
const visible = p => p.x >= 0 && p.x <= 328 && p.y >= 28 && p.y <= 186;

export function echo({random, skill, delay}) {
  let next = 0, moving;
  return (s,t,keys) => {
    if (t < next) return;
    if (s.mode === 'pick') {
      const weights = s.choices.map(({iconId,rank}) =>
        (iconId === 'heart' && s.hp <= 3 ? 9 : (cards[iconId] ?? 1) - (rank-1)) + random()*(6-3*skill));
      keys.hold([]);
      keys.tap('Digit'+(1+weights.indexOf(Math.max(...weights))),.28);
      next = t + delay + .36;
      return;
    }
    if (s.mode !== 'run') return;
    next = t + .34 - .12*skill;
    const {x,y} = s.player;
    // Commit to a short stride, favoring paths that leave room to turn.
    const dangers = s.enemies.filter(visible);
    const boss = dangers.find(e=>e.kind===5);
    for (const b of s.noise) if (visible(b)) dangers.push({x:b.x+delay*b.vx,y:b.y+delay*b.vy});
    const items = s.loot.filter(visible);
    let best = -Infinity, choice;
    for (const dir of directions) {
      const a = x+dir.x*21, b = y+dir.y*21;
      if (a < 12 || a > 316 || b < 39 || b > 174) continue;
      let value = random()*10 + (dir === moving ? 8 : 0) - Math.hypot(a-164,b-107)*.04;
      for (const p of dangers) {
        const d = Math.abs(a-p.x)+Math.abs(b-p.y);
        value -= Math.max(0,(p.kind === 5 ? 30 : 19+10*skill) - d);
      }
      // Stay close enough for the orbiting discs to hit the amplifier.
      if (boss) value -= Math.abs(Math.hypot(a-boss.x,b-boss.y)-28)*1.15;
      let bonus = 0;
      for (const p of items) {
        const weight = p.kind === 1 && s.hp < s.maxHp ? 22 : 12;
        bonus = Math.max(bonus,weight-Math.hypot(a-p.x,b-p.y)*.085);
      }
      value += bonus;
      if (value > best) {best=value;choice=dir;}
    }
    moving = choice;
    keys.hold(moving.codes);
  };
}
