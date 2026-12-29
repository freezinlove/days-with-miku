import { PianoGame } from './engine.js';

const { Run, Mixer, rooms, units, actions, difficulties, upgrades, rewardRooms } = PianoGame;
const clocks = ['time', 'wall', 'age', 'freeze', 'shake', 'impact', 'impactSide', 'wind', 'windTime',
  'nextDive', 'tempo', 'lastDrum', 'gate', 'refill', 'nextWave', 'spawnWait', 'hintTime', 'tipTime'];
const flags = ['untouched', 'heartDropped', 'trainingShot'];
const moves = ['disc','rush','cross','chord','leap','drop','pulse'];
const mixModes = ['spawn','route','cue','cross','rush','returnCue','scratch','chord','leap',
  'drop','impact','recover','regroup','reset'];
const shotKinds = ['vinyl','note','wave','gear','quill','feather','bubble','falling'];
const upgradeKeys = Object.keys(upgrades);
const values = (obj, keys) => Object.fromEntries(keys.map(key => [key, obj[key]]));
const finite = Number.isFinite;
const integer = (value, low, high) => Number.isSafeInteger(value) && value >= low && value <= high;
const index = (i, list) => integer(i, 0, list.length-1);
const spot = obj => obj && finite(obj.x) && finite(obj.y);
const dropOK = h => h === null || (spot(h) && [h.age,h.origin,h.floor].every(finite));

// A wave can reuse an enemy serial. Use a local object table instead, keeping
// dead enemies while an active attack or a surviving twin still refers to them.
export function saveRun(r) {
  if (r.finished) return null;
  const actors = [...r.enemy];
  function ref(e) {
    if (!e) return null;
    const i = actors.indexOf(e);
    return i < 0 ? actors.push(e)-1 : i;
  }
  const deck = l => l == null ? l : r.platforms.indexOf(l);
  const { trail, act, support, skip, ...hero } = r.p;
  const p = { ...hero, support:deck(support), skip:deck(skip),
    act:act && { ...act, hit:Array.from(act.hit,ref) } };
  const shots = r.shots.map(s => s.touched ? { ...s, touched:Array.from(s.touched,ref) } : s);
  const mix = r.mix && { ...r.mix, blue:ref(r.mix.blue), pink:ref(r.mix.pink), lead:ref(r.mix.lead) };
  return structuredClone({
    version:1, difficulty:r.difficulty, room:r.room, startRoom:r.startRoom, practice:r.practice,
    phase:r.phase, score:r.score, baseScore:r.baseScore, stats:r.stats, levels:r.levels, options:r.options,
    rewards:r.rewards, lastStarChapter:r.lastStarChapter, pickup:r.pickup, starHeart:r.starHeart,
    wave:r.wave, reserve:r.packs.length, bonus:r.bonus, note:r.note, tip:r.tip, lastLead:r.lastLead,
    healed:r.healed, ...values(r,clocks), ...values(r,flags), p, shots, mix,
    present:r.enemy.length,
    actors:actors.map(e => ({ ...e, ledge:deck(e.ledge), perch:deck(e.perch) })),
  });
}

function validActor(e, platforms) {
  if (!spot(e) || typeof e.kind!=='string' || !Object.hasOwn(units,e.kind) || !e.state || typeof e.state !== 'string' ||
      typeof e.attack !== 'string' || ![e.id,e.age,e.span,e.vx,e.hp,e.maxHp,e.shield,e.flash,e.turn,
        e.live,e.kick,e.transfer,e.cd].every(finite) || ![-1,1].includes(e.dir) ||
      e.hp < 0 || e.hp > e.maxHp || (e.hp===0) !== (e.state==='dead') ||
      e.w !== units[e.kind].w || e.h !== units[e.kind].h ||
      (e.ledge !== null && !index(e.ledge,platforms)) || (e.perch != null && !index(e.perch,platforms))) return false;
  // Require phase-specific coordinates before resuming interpolation or a
  // projectile volley. Missing values would poison positions on the next tick.
  if (['pounce','bash'].includes(e.state) && !finite(e.from)) return false;
  if ((['diveCue','fanCue','blowCue','bubbles','shoot','dive'].includes(e.state) ||
      (e.state==='windup' && ['shoot','dive'].includes(e.attack))) && ![e.aimX,e.aimY].every(finite)) return false;
  if (e.state==='vault' && ![e.fromX,e.fromY,e.toX].every(finite)) return false;
  if (e.state==='dive' && ![e.fromX,e.fromY].every(finite)) return false;
  if (['swoop','glide','ascend','floatIn','takeoff'].includes(e.state) && ![e.fromX,e.fromY,e.toX,e.toY].every(finite)) return false;
  if (['tumble','lower','cadenza'].includes(e.state) && !finite(e.fromY)) return false;
  if (e.state==='submerge' && ![e.fromX,e.fromY,e.nextX].every(finite)) return false;
  if (e.state==='recoil' && ![e.returnX,e.returnY].every(finite)) return false;
  if (['swing','retract','cast'].includes(e.state) && !finite(e.side)) return false;
  if (e.kind==='conductor') {
    if (e.state==='lift') return [e.fromX,e.toX].every(finite);
    if (e.state==='gearCue' && ![e.lane,e.gearDir].every(finite)) return false;
    if (e.state==='pipeCue' && ![e.pipe,e.noteY].every(finite)) return false;
    return ['spawn','lower','rewind','dead'].includes(e.state) ||
      [e.side,e.barTime,e.drumDir,e.beats,e.gears,e.calls].every(finite);
  }
  if (e.kind==='whale') return integer(e.part,1,3) && integer(e.cycle,0,Number.MAX_SAFE_INTEGER) &&
    Array.isArray(e.verse) && e.verse.every(v => typeof v==='string') &&
    Array.isArray(e.marks) && e.marks.every(finite) && (e.state!=='rain' || e.marks.length===3);
  if (e.kind==='owl') return [e.chain,e.chainTime,e.cycle].every(finite) && (!e.sweep || spot(e.sweep));
  if (e.kind==='vinyl' || e.kind==='speaker') return [e.ox,e.oy,e.tx,e.ty].every(finite);
  return true;
}

function validMix(m, actors) {
  if (!m || !mixModes.includes(m.mode) || !['','vinyl','speaker'].includes(m.solo) ||
      ![m.age,m.span,m.rate,m.turn].every(finite) || m.span<=0 ||
      !Array.isArray(m.marks) || !m.marks.every(k => k && finite(k.x) && finite(k.at)) ||
      actors[m.blue]?.kind!=='vinyl' || actors[m.pink]?.kind!=='speaker') return false;
  if (!m.move) return ['spawn','reset','recover'].includes(m.mode);
  if (!moves.includes(m.move) || (m.lead!==m.blue && m.lead!==m.pink)) return false;
  if (m.mode==='route') return true;
  const other = actors[m.lead===m.blue ? m.pink : m.blue];
  if (!m.solo && m.move!=='cross' && ![other.home,other.glide].every(finite)) return false;
  return [m.tx,m.ty].every(finite) && (m.move!=='drop' || m.marks.length>0);
}

function validGrowth(d, chapter) {
  if (!d.levels || !upgradeKeys.every(k => integer(d.levels[k],0,3)) ||
      !integer(d.lastStarChapter,0,chapter) || !dropOK(d.pickup) || !dropOK(d.starHeart) ||
      (d.pickup && !d.heartDropped) || (d.starHeart && d.lastStarChapter!==chapter)) return false;
  const expected = d.difficulty===1 ? 0 : [...rewardRooms].filter(room =>
    room>=d.startRoom && (room<d.room || (room===d.room && ['clear','travel'].includes(d.phase)))).length;
  if (d.rewards!==expected || d.rewards!==upgradeKeys.reduce((sum,k) => sum+d.levels[k],0)) return false;
  const options = d.options, pool = upgradeKeys.filter(k => d.levels[k]<3);
  if (!Array.isArray(options)) return false;
  if (d.phase!=='choice') return !options.length;
  return d.difficulty>1 && rewardRooms.has(d.room) && options.length===Math.min(pool.length,2) &&
    new Set(options).size===options.length && options.every(k => pool.includes(k));
}

// Build a fresh room to recover its canonical terrain and wave plan. Keep
// callbacks and input queues out of the file. Loading must not replay a kill,
// award an upgrade or consume any random values.
export function loadRun(d, callbacks = {}) {
  if (!d || d.version!==1 || !integer(d.difficulty,1,difficulties.length-1) ||
      !integer(d.room,1,rooms.length-1) || !integer(d.startRoom,1,d.room) ||
      typeof d.practice!=='boolean' || (!d.practice && d.startRoom!==1) ||
      !['battle','choice','clear','travel'].includes(d.phase) ||
      (d.room===rooms.length-1 && d.phase!=='battle') ||
      !integer(d.baseScore,0,10_000_000) || !integer(d.score,0,10_000_000) ||
      !clocks.every(k => finite(d[k])) || !flags.every(k => typeof d[k]==='boolean') ||
      !integer(d.bonus,0,2) || typeof d.note!=='string' || (d.tip!=null && typeof d.tip!=='string')) return null;

  const r = new Run({ ...callbacks, room:d.room, difficulty:d.difficulty, practice:d.practice });
  if (d.score!==r.scoreFor(d.baseScore) || !validGrowth(d,r.chapter) ||
      !d.stats || !Object.keys(r.stats).every(k => finite(d.stats[k]))) return null;
  const waves = r.config.waves, row = waves[d.wave-1] ?? [];
  if (!integer(d.wave,0,waves.length) || !integer(d.reserve,0,row.length) ||
      (!d.wave && d.spawnWait<0) || (d.wave && d.spawnWait>=0) ||
      (d.nextWave>=0 && (!d.wave || d.wave===waves.length)) ||
      (d.phase!=='battle' && (d.wave!==waves.length || d.reserve))) return null;

  const { actors, p, shots, mix } = d;
  const actorList = ids => Array.isArray(ids) && ids.every(i => index(i,actors));
  if (!Array.isArray(actors) || !integer(d.present,0,actors.length) || !actors.every(e => validActor(e,r.platforms)) ||
      !Array.isArray(shots) || !shots.every(s => spot(s) && [s.vx,s.vy,s.age].every(finite) &&
        shotKinds.includes(s.kind) && (s.team===0 || (s.team===1 && actorList(s.touched))) &&
        (s.kind!=='vinyl' || [s.out,s.start,s.end].every(finite)))) return null;
  if (r.config.boss==='twins' && d.wave) {
    if (!validMix(mix,actors)) return null;
  } else if (mix!==null) return null;

  const { act } = p ?? {};
  if (!spot(p) || !integer(p.maxHp,6,d.difficulty===1 ? 6 : 8) || !integer(p.hp,1,p.maxHp) ||
      !integer(p.energy,0,39) || ![-1,1].includes(p.dir) || !['slash','upper','sweep'].includes(p.next) ||
      !Object.keys(r.p).every(k => typeof r.p[k]==='number' ? finite(p[k]) : typeof r.p[k]!=='boolean' || typeof p[k]==='boolean') ||
      (p.support!==null && !index(p.support,r.platforms)) || (p.skip!==null && !index(p.skip,r.platforms)) ||
      (act!==null && (!spot(act) || typeof act.id!=='string' || !Object.hasOwn(actions,act.id) || !finite(act.age) || !actorList(act.hit)))) return null;

  const deck = i => i == null ? i : r.platforms[i];
  const enemies = actors.map(actor => {
    const enemy = structuredClone(actor);
    // Most ground actors never had a perch. Keep optional fields absent
    // rather than adding an undefined platform on every restore.
    for (const k of ['ledge','perch']) if (k in enemy) enemy[k] = deck(enemy[k]);
    return enemy;
  });
  const hits = ids => new Set(ids.map(i => enemies[i]));
  r.enemy = enemies.slice(0,d.present);
  // An empty final wave cannot be used as a victory. During an actual battle
  // an empty room is legal only before a spawn, between waves or with reserves.
  const live = r.enemy.some(e => e.hp);
  const deployed = row.length-d.reserve;
  if (r.enemy.some(e => !integer(e.id,0,deployed-1) || row[e.id]!==e.kind) ||
      new Set(r.enemy.map(e => e.id)).size!==r.enemy.length ||
      enemies.slice(d.present).some(e => e.hp) ||
      (d.phase!=='battle' && live) || (d.nextWave>=0 && (live || d.reserve)) ||
      (d.phase==='battle' && d.wave && d.nextWave<0 && !live && !d.reserve)) return null;
  r.shots = shots.map(s => s.team ? { ...s, touched:hits(s.touched) } : { ...s });
  if (mix) {
    r.mix = Object.create(Mixer.prototype);
    Object.assign(r.mix, values(mix,['mode','age','span','solo','turn','rate','second','move',
      'tx','ty','count','fired','stunned','returning']), { level:r.difficulty, marks:structuredClone(mix.marks),
      blue:enemies[mix.blue], pink:enemies[mix.pink], lead:enemies[mix.lead] });
  }
  r.p = { ...p, support:deck(p.support), skip:deck(p.skip), trail:[],
    act:act && { ...act, hit:hits(act.hit) } };
  const fields = ['startRoom','phase','baseScore','wave','bonus','note','tip','lastLead','healed','rewards','lastStarChapter'];
  Object.assign(r,values(d,fields),values(d,clocks),values(d,flags));
  r.packs = row.slice(deployed).map((kind,i) => ({kind,i:i+deployed}));
  r.levels = values(d.levels,upgradeKeys);
  r.options = [...d.options];
  r.stats = values(d.stats,Object.keys(r.stats));
  r.pickup = structuredClone(d.pickup);
  r.starHeart = structuredClone(d.starHeart);
  return r;
}
