// 滑音快线. Both the desktop and the offline page run this fixed-step simulation.
'use strict';
globalThis.mikuArcade.define('note-runner', '滑音快线', '空格二段跳 · ↓ 滑铲 / 急降接弦', 390, ({
  root, screen, stage, $, all, random, reduced, frameDue, set, announce, records, record, best, rival, pad,
  wake, chirp, chime, sound, simulate, pixels, item, image, artBase, gameMusic, musicVolume, musicContext
}) => {
  const X = 72, floor = 166, half = 6, hz = 120, dt = 1 / hz;
  const worldNames = ['盛夏晴空', '黄昏列车', '幽灵东京', '神明祭典', '怪物迷城', '甜蜜吸血鬼'];
  // Missing audio keeps the original offline pacing. Neither decoder events
  // nor global mute are allowed to drive physics, scoring or scene changes.
  const fallbackWorld = 180 * hz, portalTicks = 3 * hz;
  const rhythm = globalThis.noteRunnerMusic;
  let music, exiting=false, savedDelay=0, resumePortal=false;
  function stopMusic() {
    music?.dispose();
    music = null;
  }
  function prepareMusic(world) {
    if ((root || gameMusic) && typeof Audio === 'function') {
      music = rhythm.create(artBase, gameMusic, musicVolume, musicContext);
      music.world(world);
    }
  }
  function liveState() {
    const show = s.phase==='encore';
    const beat = rhythm.beat(s.world,s.worldTick/hz);
    const ramp = show ? Math.min(1,s.sectionTick/(.6*hz),(s.duration-s.sectionTick)/(.8*hz)) : 0;
    const level = ramp*ramp*(3-2*ramp);
    const warmup = show ? Math.max(0,1-s.sectionTick/(.6*hz)) :
      s.phase==='road' ? clamp((s.charge-34)/5,0,1) * Math.min(1,(s.worldTicks-s.worldTick)/hz) : 0;
    return {world:s.world,beat,level,warmup};
  }
  function meterGlow(live) {
    return live.warmup*(reduced?1:.7+.3*Math.cos(live.beat*2*Math.PI));
  }
  function syncMusic() {
    if (!music || exiting || mode !== 'running' || s.delay) return;
    // A restored portal is silent until the incoming world takes over.
    if (s.phase==='portal') {
      if (resumePortal && !music.failed) gameMusic?.holdRadio(true);
    } else {
      music.sync(s.worldTick/hz,(s.worldTicks-s.worldTick)/hz,liveState(),s.phase==='encore'?s.sectionTick/hz:null);
    }
    resumePortal=false;
  }
  const jumpKeys = ['Space', 'ArrowUp', 'KeyW'], lowKeys = ['ArrowDown', 'KeyS'];
  const tune = [523, 659, 784, 880, 1047, 880, 784, 659];
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const sample = list => list[Math.floor(random() * list.length)];
  const smooth = v => { const p=clamp(v,0,1); return p*p*(3-2*p); };
  function railY(r, x) {
    const p=clamp((x-r.x)/r.w,0,1);
    // A bridge carries a single jump above the lip of a two-jump platform.
    return r.floor - 29 - r.rise*smooth(p/.55) + r.bend*Math.sin(Math.PI*p);
  }
  const overlaps = (x,b) => x+half >= b.x-1e-7 && x-half < b.x+b.w-1e-7;
  // Only ordinary running advances the speed curve. Integrate the ramp for
  // placement so even the last jump in a section meets its notes at speed.
  const initialSpeed = 216, topSpeed = 432, warmup = 2, acceleration = 6;
  const speedAt = t => clamp(initialSpeed + (t-warmup)*acceleration, initialSpeed, topSpeed);
  function roadDistance(t) {
    const moving = Math.max(0,t-warmup);
    const ramp = Math.min(moving,(topSpeed-initialSpeed)/acceleration);
    return initialSpeed*t + acceleration*ramp*(moving-ramp/2);
  }
  // Unlock time, then a sequence of input cues. A number means a string
  // run of that many rails, with a separately playable lower path.
  const routes = [
    [6, 'gap','pair','sign','box'],
    [12,'box','gap','sign','pair'],
    [0, 'box','box','gap'],
    [6, 'gap','box','gap','pair'],
    [8, 'gap','gap','sign'],
    [6, 'sign','sign','box'],
    [12,'long','sign','gap'],
    [0, 'box','sign','gap'],
    [4, 'sign','gap','box'],
    [16,'pair','sign','box','sign'],
    [16,'box','pair','gap','sign'],
    [24,'gap','wide','gap','pair'],
    [0, 1,'box','sign'],
    [10,'box',1,'gap'],
    [18,'sign','pair',2],
    [32,'pair','gap',3],
    [28,'long','wide','sign','box'],
    [36,'box','gap','sign','pair',1],
    [10,'box','pair','sign','gap'],
    [12,'sign','box','sign','pair'],
    [16,'gap','pair','sign','pair'],
    [24,'pair','box','pair','gap'],
    [14,'gap','gap','gap'],
    [14,'pair','wide','box','sign']
  ].map(([unlock,...cues],id) => ({
    id, unlock, cues, hasStrings:cues.some(cue => typeof cue==='number')
  }));
  const intro = [7,12];
  const stairs=22, climb=23;
  const favorites = [
    [3,13,18,stairs], [6,9,14,19], [7,11,15,21],
    [4,12,20,stairs], [3,11,16,stairs], [5,10,17,climb]
  ];
  const railSpan = .8, railStep = 1.02;
  function spacing(cue,next,pace) {
    // Seconds between inputs, not between sprite origins. A late normal
    // slide expires 1.10 s after its cue; a long sign ends after 1.30 s.
    const ease = (1-pace)*.16;
    if (typeof cue==='number') return 1.92+(cue-1)*railStep;
    if (cue==='long') return 1.48+ease;
    if (cue==='sign') return (next==='sign'||next==='long' ? 1.15 : .82)+ease;
    if (cue==='wide') return 1.12+ease;
    if (cue==='drop') return 1.02+ease;
    // A slide and the first jump over a wide gap both require a fresh landing.
    return (next==='sign'||next==='long'||next==='wide' ? .72 : .66)+ease;
  }
  let s, mode = 'home', modal = '', last = 0, redraw = true, lowHeld = false;
  const active = () => mode === 'running' || mode === 'crash' || mode === 'paused';
  function nextWorld() {
    if (!s.bag.length) s.bag = worldNames.map((_, i) => i);
    const world = sample(s.bag.filter(i => i !== s.world));
    s.bag.splice(s.bag.indexOf(world), 1);
    return world;
  }

  function spanOf(kind) {
    if (typeof kind==='number') return .28+(kind-1)*railStep+railSpan;
    if (kind==='sign'||kind==='long') return .2+(kind==='sign' ? .45 : 1.1);
    return kind==='wide' ? .9 : .51;
  }
  // Last tick by which the entire jump, sign or string chain has left the screen.
  const clearTick = (kind,t) => Math.ceil((t+spanOf(kind)+(X+10)/speedAt(t))*hz);
  const endTick = () => s.roadTick+(s.worldTicks-s.worldTick);
  // The clock starts at the far lip. A return to height zero is still a
  // new building. LIVE, portals and pauses never age the current roof.
  const firstRun=12, levelRun=8, roofRun=18, preferAt=24, dueAt=28;
  const roofHeight=48, highestRoof=132, stepSpacing=2.6;
  const roofAge = t => t-s.roofSince;
  const localHeight = () => floor-s.tail-s.tailRoof;
  const canRise = t => localHeight()<=24 && t-s.lastHigh>=12 && t-s.lastStep>=stepSpacing;
  const levelStretch = t => s.crossed && roofAge(t)<levelRun;
  const roomForRoof = t => endTick()/hz-t>=20+.56;
  const canChangeRoof = t => roofAge(t)>=(s.crossed ? roofRun : firstRun) && roomForRoof(t);
  const canClimb = () => floor-s.tail+roofHeight<=highestRoof && localHeight()<=24;
  const preferDown = t => s.tailRoof>=84 || (s.tailRoof>=roofHeight && !canRise(t));

  function nextRoute(age, pace, musical) {
    const previous=routes[s.route];
    let route;
    if (s.sections<intro.length) route=routes[intro[s.sections]];
    else {
      const ready=canChangeRoof(age), flat=levelStretch(age), elapsed=roofAge(age);
      const allowStairs=!flat && !ready && (s.crossed || !roomForRoof(age)) &&
        localHeight()<=36 && age-s.lastStep>2;
      const start = r => age+spacing(previous.cues.at(-1),r.cues[0],pace);
      // The opening climb can be planned ahead, but its first input must
      // still come after the introductory routes. Save wide gaps for climbs.
      const options = routes.filter(r => r.unlock<=(r.id===climb ? start(r) : age) && r!==previous &&
        (previous.id<15 || r.id<15) && !(previous.hasStrings && r.hasStrings) &&
        !(flat && r.cues.includes('wide')) && (r.id!==stairs || allowStairs));
      // At a song boundary, prefer a playable opening to leaving an empty
      // runway because the randomly chosen opening does not fit.
      const fits = musical ? options.filter(r=>clearTick(r.cues[0],start(r))<=endTick()) : options;
      const pool= fits.length ? fits : options;
      // Give each skyline its own cadence without chaining difficult routes.
      const preferred = pool.filter(r=>favorites[s.world].includes(r.id));
      // Local terrain now has a shorter slot. Give stairs and rail bridges
      // extra weight, leaving the last few seconds clear for the next roof.
      const climbs = r => r.cues.includes('wide') || (age>=24 && r.cues.includes(1));
      if (pool.includes(routes[stairs])) preferred.push(...Array(4).fill(routes[stairs]));
      if (s.crossed && !flat && elapsed<15 && localHeight()<=24) {
        preferred.push(...pool.filter(climbs),...pool.filter(r=>r.cues.includes(1)));
      }
      // Only bias the next route. The actual cue still has to pass every
      // height, cooldown and song-end check when it enters the viewport.
      if (ready && (!s.crossed || elapsed>=preferAt)) {
        const down=!canClimb() || preferDown(age);
        const choices=pool.filter(r=>down ? r.cues.includes('gap') : climbs(r));
        if (s.lastHigh===-Infinity && choices.includes(routes[climb])) route=routes[climb];
        else if (choices.length && (!s.crossed || elapsed>=dueAt || random()<.65)) route=sample(choices);
      }
      route ??= sample(pool.concat(preferred));
    }
    s.route=route.id;
    s.sections++;
    s.cueIndex=0;
    s.sectionTick=0;
  }

  // The old spacing is a floor. Lock the recommended input, not the instant
  // the sprite enters the screen. A LIVE advances song time but not road time.
  function onBeat(kind, earliest) {
    const offset = (s.worldTick-s.roadTick)/hz;
    const beat = rhythm.beat(s.world,earliest+offset);
    const half = Math.ceil(beat*2)/2;
    const time = n => rhythm.beatTime(s.world,n)-offset;
    // A beat just behind the safe window is already close enough. Never
    // shorten a landing or slide to get back onto it.
    if (earliest-time(half-.5)<=.025) return earliest;
    const fits = (t,limit) => t>=earliest && t-earliest<=limit && clearTick(kind,t)<=endTick();
    const main = time(half);
    const pickup = time(half-.25);
    // Phrase starts get a little more room. Occasionally use a nearby
    // sixteenth instead of the following eighth when both are safe.
    const short = fits(pickup,.048);
    if (fits(main,s.cueIndex===0 ? .09 : .075) && (!short || random()<.75)) return main;
    return short ? pickup : earliest;
  }

  // A route can be queued while the player is still on the previous ledge.
  // tail is the floor at the end of the generated path, ground is underfoot.
  function elevation(kind, t) {
    if (s.sections<=intro.length || levelStretch(t)) return 0;
    const height=localHeight();
    if (s.route===stairs) return 12;
    if (t-s.lastStep<stepSpacing) return 0;
    const ready=canChangeRoof(t);
    if (kind==='wide' || (kind===1 && t>=24)) {
      if (!canRise(t)) return 0;
      if (ready) return canClimb() ? roofHeight : 0;
      return s.crossed || !roomForRoof(t) ? roofHeight : 0;
    }
    if (kind!=='gap') return 0;
    // Settle local steps before going down. Keep a clear approach to the
    // next wide gap when the only possible direction is up.
    if (ready) {
      if (height && (!canClimb() || s.tailRoof>=roofHeight)) return -Math.min(48,height);
      if (!height && s.tailRoof>=roofHeight &&
          (preferDown(t) || roofAge(t)>=preferAt || random()<.5)) return -roofHeight;
      return 0;
    }
    if (!s.crossed && roomForRoof(t) && roofAge(t)>=firstRun-stepSpacing) return 0;
    if (height>=36 || (height && random()<.45)) return -Math.min(48,height);
    if (routes[s.route].cues[s.cueIndex+1]==='wide' || random()>.66) return 0;
    return (height===24 || random()<.55) ? 12 : 24;
  }

  // Use one road clock across route boundaries. Feed the next cue as it
  // approaches the viewport, even if the last obstacle is still on screen.
  function queueCue() {
    const age=s.roadTick/hz;
    if ((s.charge>=39 && s.showAt!==Infinity) || (s.nextCue-age)*s.speed>328-X+12) return;
    const cue=routes[s.route].cues[s.cueIndex];
    // After a portal, preloaded metadata alone doesn't mean play() succeeded.
    // Give it up to 50 ms while even the first rail note is still off screen.
    if (!s.worldTick || (!s.timed && s.worldTick<6 && music?.pending)) return;
    const musical = s.sections>intro.length && s.hasSong && !music?.failed;
    const t=musical ? onBeat(cue,s.nextCue) : s.nextCue;
    // A downward gap needs a longer landing zone than a level one.
    let rise=elevation(cue,t);
    if (rise<0 && clearTick('wide',t)>endTick()) rise=0;
    const baseY=s.tail, roof=s.tailRoof;
    // The landing itself becomes the next baseline, even if the takeoff
    // was on a local step. The physical jump never grows with the skyline.
    const landing=floor-baseY+rise;
    const building=landing<roof || (rise===roofHeight && landing<=highestRoof && canChangeRoof(t));
    const roofChange=building ? landing-roof : 0;
    const kind=rise<0 && !building && random()<.25 ? 'drop' : cue;
    const speed=speedAt(t), pace=(speed-initialSpeed)/(topSpeed-initialSpeed);
    const twice=kind==='wide';
    const span=spanOf(kind);
    const clearAt=clearTick(rise<0?'wide':kind,t);
    if (clearAt>endTick()) {
      s.timed=true;
      s.nextCue=Infinity;
      return;
    }
    s.clearAt=clearAt;
    if (rise) {
      s.tail-=rise;
      s.lastStep=t;
      if (rise===roofHeight) s.lastHigh=t;
    }
    const left=s.distance-X-10;
    s.blocks=s.blocks.filter(b=>b.x+b.w>left || (b.rise && age<b.exit+settleTime(b)));
    s.rails=s.rails.filter(r=>r.x+r.w>left);
    s.coins=s.coins.filter(c=>!c.taken && c.x>left);
    const base=s.distance-roadDistance(age);
    const at = time => base+roadDistance(time);
    function note(t, height) {
      s.coins.push({ x: at(t), y: baseY - height });
    }
    // Gold notes follow the real trajectory, including the second impulse.
    function arc(start, twice) {
      const times = twice ? (rise ? [.08,.26,.35,.59,.74] : [.08,.28,.48,.69,.9]) :
        rise<0 ? [.09,.28,.47,.59] : [.09,.28,rise===24 ? .42 : .47];
      for (const t of times) {
        const u = t - .35;
        note(start + t, 12 + (twice && u > 0 ? 36.75 + 240*u - 500*u*u : 280*t - 500*t*t));
      }
    }
    function boxAt(time) {
      s.blocks.push({kind:'box',x:at(time)-9,w:18,h:16,floor:baseY,roof});
    }
    // At the high lip (0.56 s) a normal jump has already come down.
    // A second impulse at 0.35 s gives 65 px clearance above the old roof.
    function gap(wide) {
      const edge=t+(wide ? .12 : .16);
      const exit=t+(wide ? (rise ? .56 : .84) : rise===24 ? .32 : rise===12 ? .36 : .4);
      s.blocks.push({kind:wide?'wide':'gap',x:at(edge),w:at(exit)-at(edge),h:0,floor:baseY,roof,roofChange,rise,exit,cue:t});
      if (building) {
        s.tailRoof=landing;
        s.roofSince=exit;
        s.crossed=true;
      }
    }
    if (kind==='drop') {
      const exit=t+.16;
      s.blocks.push({kind,x:at(exit),w:0,h:0,floor:baseY,roof,rise,exit,cue:t});
      for (const u of [.02,.15,.27]) note(exit+u,12-Math.min(-rise,500*u*u));
    } else if (typeof kind === 'number') {
      if (rise) gap(true);
      else if (s.sections>intro.length) {
        // First jump serves both lanes. Extra boxes sit below the *tail*
        // of each rail, so a player falling off its end lands on clear roof.
        if (random()<.35) gap(false); else boxAt(t+.28);
        for(let i=1;i<kind;i++) boxAt(t+1+(i-1)*railStep);
      }
      note(t + .06, 26);
      note(t + .23, 50);
      for (let i = 0; i < kind; i++) {
        const start=t+.28+i*railStep, x=at(start);
        const r = { x, w:at(start+railSpan)-x, floor:baseY, rise,
          bend: (i+s.route)%2 ? -4 : 5, scored: false };
        s.rails.push(r);
        for (let j = 0; j < 4; j++) {
          const x = r.x + r.w*(.19 + .22*j);
          s.coins.push({ x, y: railY(r,x) - 12 });
        }
      }
    } else if (kind === 'sign' || kind === 'long') {
      // Entry = first overlap, exit = full clearance including the body.
      const x=at(t+.2)+half;
      s.blocks.push({ kind, x, w: at(t+span)-x-half, h: 19, floor:baseY,roof });
      for (let i=.3; i<span; i+=.23) note(t+i, 7);
    } else {
      if (kind==='box'||kind==='pair') {
        // Both boxes fit under one normal jump, marked by a single arc.
        for (const offset of kind==='pair' ? [.22,.35] : [.28]) boxAt(t+offset);
      } else gap(twice);
      arc(t,twice);
    }
    const first=s.sections===1 && s.cueIndex===0;
    if (++s.cueIndex===routes[s.route].cues.length) nextRoute(t,pace,musical);
    const next=routes[s.route].cues[s.cueIndex];
    const interval=first ? 1 : spacing(kind,next,pace);
    s.nextCue=t+(rise<0 ? Math.max(.90,interval) : interval);
  }

  function planShow() {
    // Wait until the last obstacle clears. If the song ends too soon, keep
    // running normally and carry the charge into the next world.
    const clear = s.worldTick + Math.max(0,s.clearAt-s.roadTick);
    const cue = s.hasSong ? rhythm.cue(s.world,clear/hz) : {start:clear/hz,duration:6};
    const start = Math.max(clear,Math.round(cue.start*hz));
    s.showTicks = Math.round(cue.duration*hz);
    s.showAt = start+s.showTicks<=s.worldTicks ? start : Infinity;
  }
  function section() {
    const afterShow=s.phase==='encore';
    s.sectionTick = 0;
    s.phase = 'road';
    if (s.worldTick >= s.worldTicks) {
      s.phase = 'portal';
      s.next = nextWorld();
      music?.world(s.next);
      s.duration = portalTicks;
      chime([659, 880, 1047]);
    } else if (s.showAt && s.worldTick>=s.showAt) {
      s.phase = 'encore';
      s.duration = s.showTicks;
      s.showAt = 0;
      // Keep any extra notes collected while the last obstacle leaves the screen.
      s.charge -= 39;
      for (let i = 0; i < 24; i++) {
        const x = s.distance + s.speed*(.42 + .225*i)*(s.duration/(6*hz));
        s.coins.push({x, y:s.ground-13});
        if (i%6 < 3) s.coins.push({x, y: s.ground - 45 - 9*(i%6 === 1)});
      }
      if (!s.hasSong) chime([523,659,784,1047,1319], .085);
    } else {
      const age=s.roadTick/hz;
      if (!s.sections) nextRoute(age);
      s.clearAt=s.roadTick;
      s.nextCue=age+Math.max((328-X+12)/s.speed, !age ? 1.4 : afterShow ? 1.2 : 0);
      queueCue();
    }
  }
  function begin() {
    stopMusic();
    s = {
      world:-1, worldTick:0, worldTicks:fallbackWorld, timed:false, roadTick:0, sections:0, route:-1, bag:[], speed:initialSpeed,
      showAt:0, showTicks:0, hasSong:false,
      ground:floor, tail:floor, view:0, lastStep:-Infinity, lastHigh:-Infinity,
      roof:0, tailRoof:0, roofSince:0, crossed:false,
      distance:0, elapsed:0, ticks:0, delay:0, score:0, notes:0, charge:0, combo:0,
      rivalscore:rival(), news:'', newsLeft:0, crash:0, cause:'', blocks:[], rails:[], coins:[],
      particles:[], y:floor, vy:0, grounded:true, jumps:0, coyote:0, jumpBuffer:0,
      diving:false, slide:0, under:null, rail:null, takeoff:false, air:0, land:0
    };
    s.world = nextWorld();
    prepareMusic(s.world);
    section();
    mode = 'running';
    syncMusic();
    lowHeld = false;
    last = performance.now();
    sync();
    chime([523,784], .06);
  }
  function say(message, seconds=1.2) {
    s.news=message;
    s.newsLeft = Math.round(seconds*hz);
    announce(message);
  }
  const leadNotice='超过 Miku 啦！';
  function score(n) {
    const prev = s.score;
    s.score = Math.min(1000000, s.score + n);
    if (prev <= s.rivalscore && s.score > s.rivalscore) {
      say(leadNotice, 2);
      chime([659,784,988,1319]);
    }
  }
  function finish(cause) {
    mode='crash';
    stopMusic();
    s.cause=cause;
    record(s.score);
    const why = {crash:'撞到障碍啦',bump:'起身早了',fall:s.missed?'没跳上平台':'掉下屋顶啦'}[cause];
    say(why);
    set('cause',why);
    set('total',pad(s.score));
    set('meters',Math.floor(s.distance/10));
    set('notes',s.notes);
    chime([494,392,330,247],.09);
  }
  function burst(x, y, n, color) {
    if (!screen || reduced) return;
    for (let i=0; i<n; i++) {
      const a = 2*Math.PI*i/n;
      s.particles.push({x,y,dx:Math.cos(a)*38-25,dy:Math.sin(a)*35-20,left:.28,color});
    }
  }
  function jump() {
    const fromRail = !!s.rail;
    if ((s.under || s.slide) && s.blocks.some(b => (b.kind==='sign'||b.kind==='long') &&
        overlaps(s.distance,b))) return finish('bump');
    const first = s.grounded || s.coyote > 0 || fromRail;
    if (!first && s.jumps >= 2) { s.jumpBuffer = 12; return; }
    s.jumps = first ? 1 : 2;
    s.jumpBuffer = s.slide = s.land = s.air = s.coyote = 0;
    s.diving = false;
    s.under = s.rail = null;
    s.takeoff = fromRail;
    s.grounded = false;
    s.vy = first ? -280 : -240;
    burst(X,s.y,first?4:8,'#95ffe9');
    chirp(first ? 546 : 820, .09, 0, 'triangle', .24);
    if (!first) chirp(1100,.06,.04,'triangle');
  }
  function dive() {
    // A fresh press cuts the jump short. If the original arc could reach
    // the next string, keep just enough height to clear its leading ring.
    let velocity = 360;
    const next = s.rails.find(r => r.x>s.distance);
    if (next) {
      const time = (next.x-s.distance)/s.speed + dt;
      const entry = (railY(next,next.x)-s.y)/time - 500*time;
      if (entry >= s.vy) velocity = Math.min(velocity,entry);
    }
    s.vy = Math.max(s.vy,velocity);
    s.diving = true;
    chirp(330,.06,0,'triangle',.15);
  }
  function input(code) {
    if (exiting || mode !== 'running' || s.delay) return;
    if (jumpKeys.includes(code)) jump();
    if (!lowKeys.includes(code)) return;
    if (s.grounded && !s.slide && !s.under) {
      s.slide = 108;
      s.land = 0;
      burst(X-5, s.ground-1, 4, '#ffca75');
      chirp(194,.12,0,'sawtooth',.065);
    } else if (!s.grounded && !s.rail && !s.diving) dive();
  }
  function held(keys) { lowHeld = lowKeys.some(k=>keys.has(k)); }
  function pause() {
    if (mode !== 'running') return;
    mode = 'paused';
    music?.pause();
    s.jumpBuffer=0;
    lowHeld=false;
    sync();
  }
  function resume() {
    if (mode !== 'paused') return;
    mode = 'running';
    s.delay = savedDelay || 78;
    savedDelay = 0;
    last = performance.now();
    sync();
    chirp(784);
  }

  function move(before) {
    const x = s.distance;
    const pit = s.blocks.find(b => !b.h && x >= b.x && x < b.x+b.w);
    const step = s.blocks.find(b => b.rise && before<b.x+b.w && x>=b.x+b.w);
    if (step) s.ground=step.floor-step.rise;
    if (s.rail) {
      const r = s.rail;
      if (!r.scored && x >= r.x+r.w*.81) {
        r.scored = true;
        score(20*Math.min(3, ++s.combo));
        say('连续滑行 × ' + s.combo);
        burst(X, s.y, 8, '#ffdc66');
        chime([880,1175],.05);
      }
      s.y = railY(r,x);
      if (x >= r.x+r.w) {
        s.rail = null;
        s.coyote = 10;
        s.jumps = 1;
        s.air = 0;
      }
    } else if (s.grounded && (pit || step?.rise<0)) {
      s.grounded = false;
      s.coyote = 10;
      s.jumps = 1;
      s.slide = 0;
    }
    if (!s.grounded && !s.rail) {
      const prev = s.y;
      s.air++;
      s.y += (s.vy + 500*dt)*dt;
      s.vy += 1000*dt;
      // Test the path swept by the feet before resolving the ground below.
      if (s.vy >= 0 && (lowHeld || s.diving)) {
        const r = s.rails.find(r => x >= r.x && x <= r.x+r.w &&
          prev <= railY(r,x)+3 && s.y >= railY(r,x)-3);
        if (r) {
          s.rail = r;
          s.y = railY(r,x);
          s.vy = s.jumps = 0;
          s.diving = false;
          s.land = 10;
          burst(X,s.y,7,'#75ffe1');
          chirp(1047,.15,0,'triangle',.28);
        }
      }
      if (!pit && !s.rail && prev <= s.ground+.001 && s.y >= s.ground && s.vy >= 0) {
        s.y = s.ground;
        s.grounded = true;
        s.vy = s.jumps = s.combo = 0;
        s.diving = false;
        s.land = 10;
        burst(X, s.ground, 3, '#fff4cb');
      }
      // Resolve a swept landing first, then reject feet below a raised lip.
      // A jump from below the platform must not tunnel through its face.
      if (step?.rise>0 && s.y>s.ground+.001) {
        s.missed=true;
        return finish('fall');
      }
      if (s.jumpBuffer && (s.grounded || s.rail)) jump();
      if (s.y > s.ground+17) return finish('fall');
    }
    if (step?.roofChange) s.roof=step.roof+step.roofChange;
    // Clear the trailing edge before standing. Only a long canopy can keep
    // the player low beyond the 108th tick of a slide.
    if (s.under && !overlaps(x,s.under)) s.under = null;
    const expired = s.slide === 1;
    if (s.slide) s.slide--;
    for (const b of s.blocks) {
      if (!b.h || !overlaps(x,b)) continue;
      if (b.kind === 'box') {
        if (s.y > b.floor-b.h) return finish('crash');
      } else {
        if (b.kind === 'long' && (s.slide || (expired && x+half > b.x+1e-7))) s.under = b;
        const h = s.slide || s.under ? 12 : s.grounded ? 26 : s.rail ? 22 : 24;
        if (s.y-h < b.floor-b.h) return finish(expired ? 'bump' : 'crash');
      }
    }
    if (s.land) s.land--;
    if (s.jumpBuffer) s.jumpBuffer--;
    if (s.coyote) s.coyote--;
  }
  function collect() {
    const show = s.phase === 'encore';
    const y = s.y - (s.slide || s.under ? 7 : 12);
    for (const c of s.coins) {
      if (c.taken || Math.abs(c.x-s.distance)>24 ||
          (c.x-s.distance)**2 + (c.y-y)**2 > (show ? 24 : 13)**2) continue;
      c.taken = true;
      s.notes++;
      score(show ? 20 : 10);
      if (!show) {
        s.charge++;
        if (s.charge===39) { say('39！舞台就绪'); if (!s.hasSong) chime([784,988,1175]); }
      }
      const charged = show || s.charge>=35;
      burst(X+c.x-s.distance,c.y,charged?7:4,charged?'#fff3ae':'#ffdc66');
      if (!s.lastSound || s.ticks-s.lastSound>=9) {
        const pitch = tune[(s.notes-1)%8];
        chirp(pitch,.09,0,'triangle',show?.15:.22);
        if (show) chirp(pitch*2,.075,.035,'sine',.065);
        s.lastSound=s.ticks;
      }
    }
  }
  // Frame the runway, independently of the player's jump. Lead a descent
  // far enough to reveal its lower landing; ease up only near the far lip.
  const settleTime = b => b.roofChange ? .46 : .32;
  function camera() {
    let view=floor-s.tail;
    for (const b of s.blocks) if (b.rise) {
      const age=s.roadTick/hz;
      const blend=b.rise>0 ? smooth((age-b.exit+.10)/(.10+settleTime(b))) : smooth((age-b.cue+.60)/.65);
      view-=b.rise*(1-blend);
    }
    s.view=Math.round(Math.max(view,60-s.y));
  }
  function tick() {
    if (mode === 'crash') {
      if (++s.crash >= hz) {
        mode='finish';
        sync();
      }
      return;
    }
    if (s.delay) { s.delay--; return; }
    if (s.newsLeft) s.newsLeft--;
    s.ticks++;
    if (s.phase==='road') s.speed = speedAt((s.roadTick+.5)/hz);
    const prev = s.distance;
    s.distance += s.speed*dt;
    if (Math.floor(s.distance/100) > Math.floor(prev/100)) score(10);
    move(prev);
    if (mode !== 'running') return;
    collect();
    for (let i=s.particles.length-1; i>=0; i--) {
      const p = s.particles[i];
      p.x += p.dx*dt;
      p.y += p.dy*dt;
      p.dy += 160*dt;
      p.left -= dt;
      if (p.left <= 0) s.particles.splice(i,1);
    }
    s.sectionTick++;
    if (s.phase!=='portal') s.worldTick++;
    if (s.phase==='road') {
      s.roadTick++;
      camera();
      if (s.worldTick<s.worldTicks) {
        if (s.charge>=39 && !s.showAt && s.worldTick>=hz/2) planShow();
        if (!s.showAt || s.worldTick<s.showAt) {
          queueCue();
          return;
        }
      }
    } else if (s.sectionTick < s.duration) return;
    if (s.phase==='portal') {
      // Rebase the new world without disturbing an in-flight jump.
      s.y+=floor-s.ground;
      for(const p of s.particles) p.y+=floor-s.ground;
      s.ground=s.tail=floor;
      s.view=0;
      s.roof=s.tailRoof=0;
      s.roofSince=s.roadTick/hz;
      s.crossed=false;
      s.lastStep=-Infinity;
      s.world = s.next;
      s.worldTick = 0;
      s.worldTicks = fallbackWorld;
      s.timed = false;
      s.hasSong = false;
      s.showAt = 0;
      say(worldNames[s.world]);
    }
    s.coins.length = s.rails.length = s.blocks.length = 0;
    section();
  }
  function update(delta) {
    if (exiting || (mode !== 'running' && mode !== 'crash')) return;
    if (delta > .55 && mode === 'running') return pause();
    if (music && s.phase === 'road' && !s.timed && !s.showAt) {
      const length = music.duration();
      // Lock the course once playback starts or the final hazard is scheduled.
      // A decoder error later on must not move the finish line.
      if (length) {
        s.worldTicks = Math.max(Math.round(length*hz), s.worldTick + s.clearAt - s.roadTick);
        s.timed = true;
        s.hasSong = true;
      }
    }
    s.elapsed += delta;
    while (s.elapsed+1e-10 >= dt && mode !== 'finish') {
      s.elapsed -= dt;
      tick();
    }
    syncMusic();
  }
  function hint() {
    if (s.delay) return '准备继续';
    // Keep the current hazard's prompt until the feet clear its far edge.
    // A string can already be visible while the player is above a gap.
    const b=s.blocks.find(b=>b.x+b.w+(b.h?half:0)>s.distance && b.x-s.distance<328-X);
    if (mode==='running' && b?.kind==='wide' && s.jumps<2 && !s.rail) {
      if (b.rise && s.rails.some(r=>r.rise)) return '高台 · 二段跳或接弦';
      return b.rise ? '高台 · 空中再跳一次' : '宽沟 · 空中再跳一次';
    }
    if (b?.kind==='drop') return '下台阶 · 直接跑过';
    if (b?.rise<0) return '下坡有沟 · 先跳跃';
    if (b?.rise>0 && b.kind==='gap') return '台阶 · 跳上去';
    if (s.newsLeft) return s.news;
    if (s.phase==='encore') return '音符双倍！';
    if (s.phase==='portal') return '下一曲  ' + worldNames[s.next];
    if (s.charge>=39) return s.showAt===Infinity ? '下一曲开场 LIVE' : '39！舞台就绪';
    if (s.under) return '长牌 · 自动滑行';
    if (s.rail) return '跳跃离弦 · 再按 ↓ 接弦';
    if (s.roadTick<hz*16) {
      if (b?.kind==='sign'||b?.kind==='long') return s.grounded ? '左侧 / ↓  滑铲' : '落地后按 ↓ 滑铲';
      if (b) return s.grounded ? '右侧 / 空格  跳跃' : b.h ? '跳过路障' : '跳过缺口';
      if (s.rails.some(r=>r.x>s.distance && r.x-s.distance<328-X))
        return s.grounded ? '先跳跃 · 再按 ↓ 接弦' : '对准琴弦按 ↓ 急降接弦';
      if (!s.grounded) return '空中按 ↓ 急降';
      return '左滑铲 · 右跳跃';
    }
    if (s.combo) return '连续滑行 × ' + s.combo;
    return '';
  }
  function snapshot(detail=true) {
    const state={id:'note-runner',mode:modal||mode,score:s?.score??0,best:best(),rival:rival()};
    if (!s) return state;
    const live = liveState();
    Object.assign(state, {
      meters:Math.floor(s.distance/10), notes:s.notes, charge:Math.min(s.charge,39), phase:s.phase,
      glow:meterGlow(live),
      world:worldNames[s.world], notice:hint(), cause:s.cause, delay:s.delay/hz
    });
    if (detail) {
      const visible = a=>a.map(o=>({...o,x:o.x-s.distance+X,
        ...(o.floor!==undefined ? {floor:o.floor+s.view} : {y:o.y+s.view})}));
      Object.assign(state,{
        cameraY:s.view, elevation:floor-s.ground, roof:s.roof,
        live,liveDuration:s.phase==='encore'?s.duration/hz:0,
        distance:s.distance, speed:s.speed, ticks:s.ticks, worldTime:s.worldTick/hz, route:s.route, energy:s.charge,
        sectionTime:s.sectionTick/hz, combo:s.combo, next:s.phase==='portal'?worldNames[s.next]:undefined,
        player:{x:X,y:s.y+s.view,floor:s.ground+s.view,vy:s.vy,grounded:s.grounded,slide:s.under ?
          Math.max(s.slide/hz,(s.under.x+s.under.w+half-s.distance)/s.speed) : s.slide/hz,
          rail:!!s.rail,diving:s.diving,jumps:s.jumps},
        blocks:visible(s.blocks),rails:visible(s.rails),coins:visible(s.coins.filter(c=>!c.taken))
      });
    }
    return state;
  }

  // Esc freezes media alongside the CRT clock. Cancelling keeps the exact
  // jump buffer and fractional tick, without applying P's restart delay.
  function exitMenu(open) {
    if (exiting===open) return;
    exiting=open;
    lowHeld=false;
    if (open) music?.pause();
    else syncMusic();
  }
  function syncScores() {
    if (!s) return;
    s.rivalscore=rival();
    if (s.score<=s.rivalscore && s.news===leadNotice) { s.news=''; s.newsLeft=0; }
  }
  function checkpoint() {
    // Preserve references into the queued course, not detached copies of a
    // rail or sign. These four clocks use infinity as a deliberate sentinel.
    const clock = n => Number.isFinite(n) ? n : null;
    const {rivalscore,...state}=s;
    return { mode:'running', game:{
      ...state, best:best(), target:rivalscore,
      rail:s.rail ? s.rails.indexOf(s.rail) : null,
      under:s.under ? s.blocks.indexOf(s.under) : null,
      lastStep:clock(s.lastStep), lastHigh:clock(s.lastHigh),
      showAt:clock(s.showAt), nextCue:clock(s.nextCue)
    }};
  }
  function restore({mode:scene, game:g}) {
    const index = (i,list) => Number.isInteger(i) && i>=0 && i<list.length;
    const count = n => Number.isSafeInteger(n) && n>=0;
    const finite = Number.isFinite;
    const point = p => p && finite(p.x) && finite(p.y);
    // Tile counts in the renderer come from course widths and heights.
    const height = n => finite(n) && Math.abs(n)<=212;
    const platform = p => p && finite(p.x) && height(p.floor) && finite(p.w) && p.w>=0 && p.w<=topSpeed*spanOf('long');
    const validBlock = b => {
      if (!platform(b) || !height(b.roof)) return false;
      if (b.kind==='box') return b.h===16 && b.w===18;
      if (b.kind==='sign' || b.kind==='long') return b.h===19 && b.w>0;
      return ['gap','wide','drop'].includes(b.kind) && b.h===0 && finite(b.cue) && finite(b.exit) &&
        height(b.rise) && (b.roofChange===undefined || height(b.roofChange));
    };
    const validRail = r => platform(r) && r.w>0 && [r.rise,r.bend].every(finite) && typeof r.scored==='boolean';
    const portal = g.phase==='portal';
    const world = portal ? g.next : g.world;
    if (scene!=='running' || !['road','encore','portal'].includes(g.phase) ||
        !index(g.world,worldNames) || !index(world,worldNames) || (portal && g.world===g.next) ||
        !Array.isArray(g.bag) || !g.bag.every(i=>index(i,worldNames) && i!==world) ||
        new Set(g.bag).size!==g.bag.length || !index(g.route,routes) || !index(g.cueIndex,routes[g.route].cues) ||
        ![g.ticks,g.worldTick,g.worldTicks,g.roadTick,g.sectionTick,g.sections,g.clearAt,g.showTicks,
          g.newsLeft,g.notes,g.charge,g.combo,g.jumps,g.jumpBuffer,g.land,g.coyote,g.air,g.slide,g.delay].every(count) ||
        !g.sections || g.roadTick>g.ticks || g.worldTick>g.ticks || g.sectionTick>g.ticks ||
        g.jumps>2 || g.delay>78 || g.slide>108 || g.jumpBuffer>12 || g.coyote>10 ||
        (g.phase!=='road' && (!count(g.duration) || g.sectionTick>=g.duration)) ||
        (portal && g.duration!==portalTicks) || (g.phase==='encore' && g.duration!==g.showTicks) ||
        ![g.ground,g.tail,g.roof,g.tailRoof,g.view].every(height) ||
        ![g.y,g.vy,g.distance,g.elapsed,g.speed,g.roofSince].every(finite) ||
        g.elapsed < -1e-10 || g.elapsed>=dt || g.speed<initialSpeed || g.speed>topSpeed || g.distance<0 ||
        ![g.lastStep,g.lastHigh,g.nextCue].every(v=>v===null || finite(v)) || !(g.showAt===null || count(g.showAt)) ||
        ![g.timed,g.hasSong,g.crossed,g.grounded,g.diving,g.takeoff].every(v=>typeof v==='boolean') ||
        typeof g.news!=='string' || g.cause!=='' || g.crash!==0 ||
        !Array.isArray(g.blocks) || !g.blocks.every(validBlock) || !Array.isArray(g.rails) || !g.rails.every(validRail) ||
        !Array.isArray(g.coins) || !g.coins.every(c=>point(c) && (c.taken===undefined || typeof c.taken==='boolean')) ||
        !Array.isArray(g.particles) || !g.particles.every(p=>point(p) && [p.dx,p.dy,p.left].every(finite)) ||
        (g.rail!==null && (!index(g.rail,g.rails) || g.grounded || g.under!==null)) ||
        (g.under!==null && (!index(g.under,g.blocks) || g.blocks[g.under].kind!=='long'))) return false;
    s={...g, rail:g.rails[g.rail]??null, under:g.blocks[g.under]??null,
      lastStep:g.lastStep??-Infinity, lastHigh:g.lastHigh??-Infinity,
      showAt:g.showAt??Infinity, nextCue:g.nextCue??Infinity};
    mode='paused';
    savedDelay=s.delay;
    resumePortal=portal && s.hasSong;
    lowHeld=false;
    prepareMusic(world);
    return true;
  }

  function artwork() {
    const {g, rect, span, box, dotStar, banner, txt, makeLayer} = pixels(screen);
    const meter = $('[data-value="charge"]');
    const portrait=image('portrait'), pawn=image('pawn');
    const {backdrop,ground,obstacle,ledge} = globalThis.noteRunnerWorlds(screen,pixels,portrait,pawn,reduced);
    const mint='#75ffe1', butter='#fff4cb', ink='#171535', gold='#ffdc66';
    const logo=makeLayer(c => {
      const {txt: letter}=pixels(c.canvas);
      // Stepped pixel lettering, with an offset shadow and a light keyline.
      function word(str,y,scale,col) {
        const x=Math.round(84-(str.length*6-1)*scale/2);
        for (let dx=-2;dx<=2;dx++) for(let dy=-2;dy<=4;dy++) {
          if (Math.abs(dx)+Math.abs(dy-1)<=4) letter(str,x+dx,y+dy,scale,ink);
        }
        letter(str,x,y+2,scale,'#a44187'); letter(str,x,y,scale,col);
      }
      word('NOTE',32,5,mint);
      word('RUNNER',73,4,butter);
    });
    function title(time) {
      const t=reduced?0:time, over=mode==='finish';
      rect(0,0,328,26,ink);
      backdrop(1,t*15,t);
      ground(1,0,328,t*15);
      rect(0,190,328,22,ink);
      txt('MIKU',61,6,2,mint);
      for (let i=0;i<3;i++) {
        span(24+i*5,9+4*i,31-5*i,gold);
        span(114,9+4*i,31-5*i,gold);
      }
      if (over) {
        box(14,30,140,123,6,'#171535de');
        if (!root) box(15,159,138,23,3,ink);
        banner('FINISH',84,46,3,gold);
      } else {
        box(21,117,126,27,4,'#171535df');
        g.drawImage(logo,0,0);
        for (let i=0;i<7;i++) span(12+i*20,106,12,i%2?mint:butter);
        dotStar(16,41,4,gold);dotStar(148,23,3,butter);
      }
      for(let i=0;i<4;i++){
        const x=160+i*43;
        item(g,'coin',x,Math.round(143+Math.sin(t*3+i)*4+i*4));
      }
      g.drawImage(portrait,162,Math.round(22+Math.sin(3*t)*3),160,144);
    }
    function strings() {
      for (const r of s.rails) {
        const start=Math.round(X+r.x-s.distance);
        for(let i=Math.max(-start,0);i<=Math.min(328-start,r.w);i++){
          const y=Math.round(railY(r,r.x+i)), lit=i>=r.w*.81;
          rect(start+i,y-1,1,5,'#282151');
          rect(start+i,y,1,3,lit?'#f3914a':'#128ca5');
          rect(start+i,y,1,2,lit?gold:mint);
          if(i%12<6) rect(start+i,y,1,1,'#ffffff');
        }
        for(const i of [0, .81,1]){
          const x=start+r.w*i, y=railY(r,r.x+r.w*i);
          box(x-3,y-3,7,7,2,ink); box(x-2,y-2,5,5,1,i?gold:mint);
          if(i===.81) dotStar(x,y,4,butter);
          else rect(x-1,y-1,3,3,ink);
        }
      }
    }
    function pose() {
      const t = s.crash/hz;
      if (s.cause==='crash') return [7,t<.28?Math.floor(t*10):3+Math.floor(t*8)%2];
      if (s.cause==='bump') return [8,t<.24?Math.floor(t*12):3+Math.floor(t*10)%2];
      if (s.cause==='fall') return [9,Math.floor(t*11)%3];
      if (s.slide || s.under) {
        const frame=108-s.slide;
        return [4, frame<12 ? Math.floor(frame/6) : s.under ? 2+Math.floor(s.ticks/9)%4 : s.slide<=18 ?
          6+Math.floor((18-s.slide)/9) : 2+Math.floor(frame/9)%4];
      }
      if (s.rail) {
        const slope = s.rail.bend*Math.cos((s.distance-s.rail.x)/s.rail.w*Math.PI);
        return [5, (s.combo ? 4 : 0) + (s.land ? 0 : Math.abs(slope)<1 ? 1 : slope<0 ? 2 : 3)];
      }
      if (!s.grounded) {
        if (s.diving && s.vy>=0) return [2,4];
        if (s.jumps===2 && s.air<36) return [3,Math.floor(s.air/6)];
        if (s.air<12 && s.vy<0) return [s.takeoff?6:2,Math.floor(s.air/6)];
        return [2, s.vy < -55 ? 2 : s.vy>55 ? 4 : 3];
      }
      if (s.delay) return [0,reduced ? 0 : Math.floor(s.delay/10)%4];
      if (s.land) return [2,s.land>5?5:6];
      return [s.phase==='encore'?10:1,Math.floor(s.distance/8)%8];
    }
    function runner(live) {
      const [row,col]=pose();
      const t=s.crash/hz;
      let x=X, y=s.y;
      if (s.cause==='crash') {
        const p=Math.min(1,t/.33);
        x-=14*p;
        y+=(s.ground-y)*p-40*p*(1-p);
        if (t>.24) for(let i=0;i<3;i++){
          const a=(reduced?0:t*6)+i*2.094;
          dotStar(x+14*Math.cos(a),y-31+Math.sin(a)*3,2,gold);
        }
      }
      if (s.cause==='bump') {
        y=s.ground;
        if (!reduced && t<.45) x+=1.7*Math.sin(36*t);
        if (t<.24) dotStar(x+5,y-22,5,gold);
      }
      if (s.cause==='fall') {
        if (s.missed) x-=Math.min(15,t*120);
        y+=Math.min(90,t*t*150);
      }
      if (!reduced && s.diving && s.vy>0 && !s.cause) {
        for(const dx of [-12,-5,5]) rect(x+dx,y-31,1,dx===-5?8:5,mint);
      } else if (!reduced && s.jumps===2 && s.air<17) {
        const r=4+s.air*.8;
        for(let i=0;i<16;i++) dotStar(X+Math.cos(i*.393)*r,y+s.air*1.6+4*Math.sin(i*.393),1,mint);
      }
      function sprite(offset) {
        g.drawImage(pawn,col*48,row*36,48,36,Math.round(x)-29-offset,Math.round(y)-33,48,36);
      }
      if (live.level && !reduced) {
        g.globalAlpha=.17*live.level; sprite(19);
        g.globalAlpha=.32*live.level; sprite(10);
        g.globalAlpha=live.level;
        dotStar(x-21,y-10,3,mint);
        g.globalAlpha=1;
      }
      // A fleeting reflection on the glass behind the runner, outside the path.
      if (s.world===2 && s.phase==='road' && !reduced) {
        const pane=(260-s.distance*.56%798+798)%798-81;
        if (Math.abs(pane-X)<54) {
          g.globalAlpha=.32*(1-Math.abs(pane-X)/54);
          g.drawImage(pawn,col*48,row*36,48,36,Math.round(pane)-17,Math.round(y)-80,36,27);
          g.globalAlpha=1;
        }
      }
      sprite(0);
      if (!reduced && !s.cause && (s.rail || s.slide || s.under)) {
        for(let j=0;j<4;j++){
          const k=(Math.floor(s.ticks/2)+j*4)%16;
          dotStar(x-6-k, y-1-k*j/12,1,s.rail?mint:gold);
        }
      }
    }
    function landscape(theme,t,live) {
      const d=s.distance;
      backdrop(theme,d,t,live,theme===s.world?s.view:0);
      let start=0, top=(s.blocks[0]?.floor??s.tail)+s.view;
      // Paint each side with its own roof trim until the old edge scrolls
      // off screen. The incoming half of a portal already belongs to street level.
      let roof=theme===s.world ? s.blocks[0]?.roof??s.tailRoof : 0;
      for(const b of s.blocks) {
        if (b.h) continue;
        const x=Math.round(X+b.x-d);
        if (x>start) ground(theme,start,Math.min(x,328)-start,d,live,top,roof);
        start=Math.max(0,Math.round(X+b.x+b.w-d));
        top=b.floor-b.rise+s.view;
        roof+=b.roofChange||0;
        if(start>=328)break;
      }
      if (start<328) ground(theme,start,328-start,d,live,top,roof);
      for(const b of s.blocks) if(b.rise) {
        const near=Math.round(X+b.x-d);
        ledge(theme,Math.round(X+b.x+b.w-d),b.floor-b.rise+s.view,b.rise,t,near);
      }
    }
    function render(time) {
      if (!active()) return title(time);
      const t=reduced?0:s.ticks/hz;
      g.save();
      g.beginPath();g.rect(0,26,328,164);g.clip();
      const live = liveState();
      if (live.level<1) landscape(s.world,t,live);
      if (live.level>0) {
        g.save();
        g.globalAlpha=live.level;
        landscape(6,t,live);
        g.restore();
      }
      if (s.phase==='portal') {
        const p = s.sectionTick/portalTicks;
        const cx = Math.round(346-390*p);
        g.save();g.beginPath();g.rect(cx,26,390,164);g.clip();
        landscape(s.next,t);
        g.restore();
        for(let i=0;i<32;i++){
          const a=t*2+i*Math.PI/16;
          const x=cx+22*Math.cos(a), y=106+75*Math.sin(a);
          if(i%4===0)item(g,'note',Math.round(x)-4, Math.round(y)-4);
          else dotStar(x,y,i%2?2:3,i%2?butter:mint);
        }
      }
      for(const b of s.blocks) {
        const x=Math.round(X+b.x-s.distance);
        if (b.h && x<328 && x+b.w>=0) obstacle(s.world,b.kind,x,Math.round(b.w),b.h,b===s.under,t,b.floor+s.view);
      }
      g.save();
      g.translate(0,s.view);
      strings();
      for(const c of s.coins) {
        const x=X+c.x-s.distance;
        if (!c.taken && x>-10 && x<338) item(g,'coin',Math.round(x)-8,Math.round(c.y)-8);
      }
      for(const p of s.particles) dotStar(p.x,p.y,p.left>.18?2:1,p.color);
      runner(live);
      g.restore();
      if (s.delay) banner('GO!',164,74,2,butter);
      g.restore();
      rect(0,0,328,26,ink); span(0,25,328,'#6267a4');
      rect(0,190,328,22,ink); span(0,190,328,'#856ea6');
      if (root) {
        set('score',pad(s.score));
        set('best',pad(Math.max(best(),s.score)));
        set('charge',s.phase==='encore'?'LIVE':Math.min(39,s.charge)+'/39');
        meter.style.setProperty('--charge',s.phase==='encore'?'100%':Math.min(100,s.charge/39*100)+'%');
        meter.style.setProperty('--shine',meterGlow(live).toFixed(2));
        set('distance',Math.floor(s.distance/10)+' m');
        set('world',s.phase==='encore'?'39 演唱会':worldNames[s.world]);
        set('news',hint()||'MIKU  '+pad(s.rivalscore));
      }
    }
    return render;
  }

  const render = screen ? artwork() : () => {};
  function sync() {
    if (!root) return;
    redraw=true;
    for (const el of all('[data-screen]')) {
      const id=el.dataset.screen;
      el.hidden=!(id===mode || id===modal || (id==='game' && active()));
      el.inert=!!modal && id!==modal;
    }
    stage.toggleAttribute('data-active',active());
    for(const action of ['rank','help']) $('[data-act="'+action+'"]').hidden=active();
    $('[data-act="pause"]').hidden=!active();
    $('.ll-bar').inert=!!modal || mode==='paused' || mode==='crash';
    if (mode==='finish' || mode==='home') records();
  }
  function mount() {
    const keys = new Set(), touches = new Set();
    function action(name) {
      if (name==='sound') {
        if (mode==='running') $('[data-act="sound"]').blur();
        sound();
        return music?.syncVolume();
      }
      wake();
      if (name==='start'||name==='again') begin();
      if (name==='help'||name==='rank') { modal=name; records(); }
      if (name==='close') modal='';
      if (name==='draw') simulate();
      if (name==='home'||name==='exit') { stopMusic();s=null;mode='home'; }
      if (name==='pause') pause();
      if (name==='resume') resume();
      sync();
    }
    for (const btn of all('[data-act]')) btn.addEventListener('click',()=>action(btn.dataset.act));
    screen.addEventListener('pointerdown', e=>{
      if (mode!=='running' || e.button!==0) return;
      e.preventDefault();
      screen.setPointerCapture(e.pointerId);
      const bounds=screen.getBoundingClientRect();
      if (e.clientX < bounds.left + bounds.width/2) {
        touches.add(e.pointerId);
        input('ArrowDown');
      } else input('Space');
    });
    screen.addEventListener('lostpointercapture',e=>touches.delete(e.pointerId));
    window.addEventListener('keydown',e=>{
      if(e.altKey||e.metaKey||e.ctrlKey||e.isComposing) return;
      const k=e.code;
      if (modal) {
        if (k==='Escape') action('close');
        return;
      }
      if (e.target.closest?.('button') && ['Space','Enter','NumpadEnter'].includes(k)) return;
      if (k==='Escape') action('home');
      else if (k==='KeyP' && active()) {
        if (!e.repeat) action(mode==='paused'?'resume':'pause');
      } else if (mode==='running' && (jumpKeys.includes(k) || lowKeys.includes(k))) {
        if (!e.repeat) { keys.add(k);input(k); }
      } else if (['Space','Enter','NumpadEnter'].includes(k) && mode!=='crash' && mode!=='running') {
        if (!e.repeat) action(mode==='paused'?'resume':'start');
      } else return;
      e.preventDefault();
    });
    window.addEventListener('keyup',e=>keys.delete(e.code));
    function blur() { keys.clear();touches.clear();pause(); }
    window.addEventListener('blur',blur);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)blur()});
    function frame(now) {
      if (!root.isConnected) return stopMusic();
      requestAnimationFrame(frame);
      if (!redraw && (modal || mode==='paused' || (!active() && (reduced || now-last<40)))) return;
      if (!frameDue(now,redraw)) return;
      redraw=false;
      const delta = Math.max(0,(now-last)/1000);
      last = now;
      lowHeld = touches.size>0 || lowKeys.some(k=>keys.has(k));
      update(delta);
      render(now/1000);
    }
    sync();
    requestAnimationFrame(frame);
  }
  return {mount, render, snapshot, active, begin, pause, resume, update, input, held,
    exitMenu, checkpoint, restore, syncScores,
    finishNow() { mode='finish'; stopMusic(); },
    park:()=>music?.park(), dispose:stopMusic,
    mode:()=>mode, score:()=>s?.score??0, resetClock:()=>{last=performance.now()}};
});
