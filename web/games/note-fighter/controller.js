// One CRT session. Nothing here owns a browser event listener or a frame loop.
import { PianoGame } from './engine.js';
import { saveRun, loadRun } from './checkpoint.js';

const { Run, DT, difficulties } = PianoGame;
const id = 'note-fighter', count = difficulties.length - 1;
const valid = (n, max) => Number.isSafeInteger(n) && n > 0 && n <= max;
const mapped = {
  KeyA:'left', ArrowLeft:'left', KeyD:'right', ArrowRight:'right', KeyS:'down', ArrowDown:'down',
  Space:'jump', KeyW:'up', ArrowUp:'up', KeyJ:'attack', KeyI:'spin', KeyO:'summon', KeyL:'sing', KeyF:'charge',
};
const musicFor = room => room === 20 ? 'whale' : room >= 17 ? 'theatre' : room === 16 ? 'twins' :
  room >= 13 ? 'neon' : room === 12 ? 'owl' : room >= 9 ? 'tower' : room === 8 ? 'maestro' :
  room >= 5 ? 'atelier' : room === 4 ? 'boss' : 'street';

// Scores on the shared board have a different purpose. Five rows cannot
// reconstruct the best for each of the eight difficulties.
export function fighterProgress(companionId, storage, warn = () => {}) {
  const key = 'arcade-progress:v1:' + companionId + ':' + id;
  const data = {difficulty:1, completed:0, best:Array(count).fill(0), unlocked:Array(count).fill(1)};
  const available = () => Math.min(count, data.completed + 1);
  let loaded = false, dirty = false;
  function load() {
    if (loaded) return true;
    let saved;
    try { saved = JSON.parse(storage?.getItem(key) || 'null'); }
    catch { return false; }
    // Progress earned while storage was unavailable must survive recovery too.
    const completed = valid(saved?.completed, count) ? saved.completed : 0;
    const limit = Math.min(count, completed + 1);
    data.completed = Math.max(data.completed, completed);
    if (valid(saved?.difficulty, limit)) data.difficulty = saved.difficulty;
    for (let i = 0; i < limit; i++) {
      if (valid(saved?.best?.[i], 10_000_000)) data.best[i] = Math.max(data.best[i], saved.best[i]);
      if (i < data.completed) data.unlocked[i] = 5;
      else if (valid(saved?.unlocked?.[i], 5)) data.unlocked[i] = Math.max(data.unlocked[i], saved.unlocked[i]);
    }
    loaded = true;
    return true;
  }
  if (!load()) warn('无法读取音符战士的本地进度，恢复前仅在本窗口保留新进度。');
  function write() {
    // An unread profile may already contain higher scores and later chapters.
    if (!load()) { dirty = true; return; }
    try {
      storage?.setItem(key, JSON.stringify(data));
      dirty = false;
    } catch {
      if (!dirty) warn('音符战士进度暂时只保留在本次窗口中，请检查本地存储空间。');
      dirty = true;
    }
  }
  function retry() { if (dirty) write(); else load(); }
  return {data, available, write, retry};
}

export function createController({
  progress, audio, random = Math.random, onScore, pending = () => false, discard = () => true,
  onResume, bestScore = 0, herScore = 1500,
}) {
  // Recheck a cached profile before validating a saved higher-tier run.
  progress.retry();
  const {data, available, write} = progress;
  const ui = {
    page:'home', difficulty:data.difficulty, pick:0, choice:0, clock:0, justCleared:false,
    paused:false, run:/** @type {InstanceType<typeof Run> | null} */ (null), help:false, panel:'', confirm:0, pending:false,
    get top() { return data.best[this.difficulty - 1]; },
    get completed() { return data.completed; },
    get unlocked() { return data.unlocked[this.difficulty - 1]; },
  };
  const held = new Set(), inputs = [];
  let stored, seed, accum = 0, exiting = false, settled = false;
  // Store the generator cursor as well as the rolled offers. Reading a slot
  // must not use up a drop or reroll the next wave.
  const next = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  function callbacks(difficulty) {
    return {
      random:next, sound:key => audio?.sfx(key),
      unlock(chapter) {
        const i = difficulty - 1;
        if (valid(chapter,5) && data.unlocked[i] < chapter) {
          data.unlocked[i] = chapter;
          write();
        }
      },
    };
  }
  function clear() {
    inputs.length = 0;
    held.clear();
    ui.run?.resetKeys();
  }
  function changeTier(d) {
    if (!valid(d, count)) return;
    ui.difficulty = d;
    if (d <= available() && d !== data.difficulty) { data.difficulty = d; write(); }
    audio?.sfx('key' + d);
  }
  function enter(run, restored) {
    ui.run = run;
    ui.difficulty = run.difficulty;
    ui.page = 'play';
    ui.panel = '';
    ui.paused = restored && run.phase !== 'choice';
    run.encore = data.completed === count;
    clear();
    const clearedBoss = run.config.boss && ['clear','travel'].includes(run.phase);
    audio?.pause(ui.paused || run.phase === 'choice');
    audio?.setMode(musicFor(run.room + Number(!!clearedBoss)));
    audio?.hush(run.room === 20 && ['hush','staffCue','sounding'].includes(run.enemy[0]?.state));
    if (!restored) audio?.sfx('start');
  }
  function begin(room, practice) {
    const difficulty = ui.difficulty;
    if (stored || difficulty > available() || !valid(room,ui.unlocked*4) || (!practice && room !== 1)) {
      audio?.sfx('shield');
      return;
    }
    seed = Math.min(2147483646, Math.max(1, 1 + Math.floor(random() * 2147483646)));
    enter(new Run({room, practice, difficulty, ...callbacks(difficulty)}), false);
  }
  function conclude(outcome) {
    const r = ui.run;
    if (settled) return;
    settled = true;
    clear();
    if (r.practice) {
      if (stored) discard(false);
    } else {
      const d = r.difficulty;
      data.best[d-1] = Math.max(data.best[d-1], r.score);
      if (outcome === 'win' && r.room === 20 && r.startRoom === 1 && d === data.completed + 1) {
        data.completed = d;
        data.unlocked[d-1] = 5;
        r.encore = d === count;
        ui.justCleared = true;
      }
      // Persist best and clear together. A late acknowledgement has no
      // authority over a newer run or the player's permanent progress.
      write();
      onScore?.(r.score, undefined, {difficulty:d, room:r.room, outcome});
      ui.pending = pending();
    }
    audio?.hush(false);
    audio?.setMode(outcome === 'win' ? 'win' : outcome === 'defeat' ? 'lose' : 'off');
    if (outcome === 'settle') {
      r.finished = true;
      r.phase = 'settle';
      r.options = [];
      ui.paused = false;
      ui.page = 'result';
    }
  }
  function checkpoint() {
    if (!canExit()) return null;
    // An earlier chapter unlock may have hit a temporary storage failure.
    progress.retry();
    const game = saveRun(ui.run);
    return game && {id, game, seed, choice:ui.choice, remainder:accum};
  }
  function restoreCheckpoint(saved) {
    if (ui.run || ui.panel || !saved || saved.id !== id) return false;
    const g = saved.game;
    ui.panel = 'corrupt';
    if (!g || !valid(g.difficulty,available()) || !valid(g.startRoom,4*data.unlocked[g.difficulty-1]) ||
        !valid(saved.seed,2147483646) || !Number.isFinite(saved.remainder) || saved.remainder < -1e-9 || saved.remainder >= DT ||
        !Number.isInteger(saved.choice) || saved.choice < 0 || saved.choice > 1) return false;
    const run = loadRun(g, callbacks(g.difficulty));
    if (!run || (run.phase === 'choice' ? saved.choice >= run.options.length : saved.choice !== 0)) return false;
    stored = {run, seed:saved.seed, choice:saved.choice, remainder:saved.remainder};
    ui.panel = 'saved';
    ui.saved = {room:run.room, practice:run.practice, score:run.score, difficulty:run.difficulty};
    return true;
  }
  function handleSlot() {
    if (ui.panel === 'saved') {
      if (ui.confirm === 0) {
        seed = stored.seed;
        accum = stored.remainder;
        ui.choice = stored.choice;
        changeTier(stored.run.difficulty);
        onResume?.();
        enter(stored.run,true);
        return;
      }
      ui.panel = 'discard';
    } else if (ui.confirm === 0) {
      if (ui.panel === 'corrupt') { ui.page = 'leave'; return; }
      ui.panel = 'saved';
    } else if (discard(ui.panel === 'corrupt')) {
      stored = undefined;
      ui.saved = undefined;
      ui.panel = '';
    }
    ui.confirm = 0;
  }
  const canExit = () => ui.page === 'play' && !settled && !ui.help;
  function pause(flag) {
    ui.paused = flag;
    clear();
    audio?.pause(flag || exiting || ui.run?.phase === 'choice');
  }
  function suspend() {
    clear();
    if (canExit() && ui.run.phase !== 'choice') pause(true);
    audio?.pause(true);
  }
  function help() {
    if (settled || ui.panel) return;
    if (!ui.help && ui.run) pause(true);
    ui.help = !ui.help;
    clear();
  }
  function back() {
    if (ui.help) help();
    else if (ui.panel === 'discard') { ui.panel = 'saved'; ui.confirm = 0; }
    else if (ui.panel) return false;
    else if (ui.page === 'select') { ui.page = 'home'; ui.pick = 1; }
    else if (ui.page === 'home' && ui.difficulty > available()) changeTier(available());
    else if (settled) ui.page = 'result';
    else return false;
    return true;
  }
  function choose(i) {
    if (ui.run.choose(i)) {
      ui.choice = 0;
      clear();
      audio?.pause(false);
    }
  }
  function advance() {
    if (ui.panel) return handleSlot();
    if (ui.page === 'select') return begin(ui.pick + 1,true);
    if (ui.difficulty > available()) return audio?.sfx('shield');
    if (!ui.pick) return begin(1,false);
    ui.page = 'select';
    ui.pick = (ui.unlocked-1)*4;
    audio?.sfx('select');
  }
  function key(code, down, stamp) {
    if (exiting || ui.page === 'result' || ui.page === 'leave') return;
    const r = ui.run;
    const move = mapped[code];
    const fighting = r && !r.finished && !ui.paused && !ui.help && r.phase !== 'choice';
    if (!down) {
      if (held.delete(code) && fighting && move && !Array.from(held).some(k => mapped[k] === move))
        inputs.push({move,down,stamp});
      return;
    }
    if (held.has(code)) return;
    held.add(code);
    audio?.unlock();
    if (ui.help) {
      if (['KeyH','Enter','Space','Help'].includes(code)) help();
      return;
    }
    if (code === 'KeyH' || code === 'Help') return help();
    const accept = ['Enter','NumpadEnter','Space','KeyJ'].includes(code);
    const horiz = ['KeyA','KeyD','ArrowLeft','ArrowRight'].includes(code);
    const step = ['KeyD','KeyS','ArrowRight','ArrowDown'].includes(code) ? 1 :
      ['KeyA','KeyW','ArrowLeft','ArrowUp'].includes(code) ? -1 : 0;
    const tap = code.startsWith('Tap') ? Number(code.slice(3)) : -1;
    if (ui.panel) {
      if (step || code === 'Tab') ui.confirm = 1-ui.confirm;
      else if (accept || tap >= 0) {
        if (tap >= 0) ui.confirm = tap;
        handleSlot();
      }
      return;
    }
    if (!r) {
      if (ui.page === 'home') {
        if (code === 'KeyR' && ui.completed === count) return audio?.sfx('fullScore');
        if (tap >= 2 && tap < 10) return changeTier(tap-1);
        if (horiz || tap >= 10) return changeTier(1+(ui.difficulty-1+(step || (tap===10?-1:1))+count)%count);
        if (step) ui.pick = 1-ui.pick;
      } else if (horiz) ui.pick = (ui.pick+4*step+20)%20;
      else if (step) ui.pick = 4*Math.floor(ui.pick/4)+(ui.pick%4+step+4)%4;
      if (step) audio?.sfx('move');
      if (tap >= 0) ui.pick = tap;
      if (tap >= 0 || accept) advance();
      return;
    }
    if (r.finished) {
      if (accept && r.age > .25) ui.page = 'result';
      return;
    }
    if (ui.paused) {
      if (['KeyP','Enter','NumpadEnter','Space'].includes(code)) pause(false);
      return;
    }
    if (code === 'KeyP') return pause(true);
    if (r.phase === 'choice') {
      if (horiz && r.options.length === 2) { ui.choice = 1-ui.choice; audio?.sfx('move'); }
      else if (tap >= 0 || code === 'KeyJ' || code === 'Enter' || code === 'NumpadEnter') choose(tap>=0 ? tap : ui.choice);
      return;
    }
    if (move && (r.practice || move !== 'charge')) inputs.push({move,down,stamp});
  }
  function click(x,y) {
    if (ui.help) return 'Help';
    if (ui.panel) {
      if (y >= 127 && y < 155) return x>=34 && x<158 ? 'Tap0' : x>=170 && x<294 ? 'Tap1' : undefined;
      return;
    }
    if (ui.run) {
      if (ui.run.finished) return 'Enter';
      if (ui.paused) return 'KeyP';
      if (ui.run.phase === 'choice' && y>=68 && y<=154) {
        if (ui.run.options.length===1) return x>=98 && x<=230 ? 'Tap0' : undefined;
        return x>=24 && x<=156 ? 'Tap0' : x>=172 && x<=304 ? 'Tap1' : undefined;
      }
      return;
    }
    if (ui.page === 'home') {
      if (x>=149 && x<208 && y>=7 && y<24) return 'Help';
      if (x>=149 && x<317 && y>=164 && y<=190) return 'Tap'+(2+Math.floor((x-149)/21));
      if (x>=113 && x<211 && y>190) return x<162?'Tap10':'Tap11';
      if (x>=21 && x<144 && y>=129 && y<188) return y<158?'Tap0':'Tap1';
    } else if (y>=71 && y<168 && (y-71)%25<22) {
      const ch = Math.floor((x-6)/65);
      if (ch>=0 && ch<5 && x-(6+65*ch)<56) return 'Tap'+(ch*4+Math.floor((y-71)/25));
    }
  }
  function advanceTime(dt) {
    const r = ui.run;
    accum += dt;
    while (accum+1e-9 >= DT) {
      accum -= DT;
      const room = r.room, phase = r.phase;
      r.tick();
      if (phase !== r.phase && r.phase === 'choice') {
        clear();
        accum = ui.choice = 0;
        audio?.pause(true);
        return;
      }
      if (room !== r.room || phase !== r.phase) {
        if (room !== r.room) audio?.setMode(musicFor(r.room));
        if (r.config.boss && r.phase === 'clear') audio?.setMode(musicFor(r.room+1));
        if (r.phase === 'travel') {
          for (const code of held) {
            const action = mapped[code];
            if (['left','right','down','attack'].includes(action)) r.keys.add(action);
          }
        }
      }
      if (r.room === 20 && !r.finished)
        audio?.hush(['hush','staffCue','sounding'].includes(r.enemy[0]?.state));
      if (r.finished) {
        conclude(r.phase);
        if (r.age >= (r.phase === 'win' ? 7.25 : 1.34)) { ui.page = 'result'; break; }
      }
    }
  }
  function update(dt, now) {
    if (exiting) return;
    ui.clock += Math.min(dt,.1);
    audio?.sync();
    if (settled && !ui.run.practice) ui.pending = pending();
    if (!ui.run || ui.paused || ui.help || ui.run.phase === 'choice' || ui.page !== 'play') return;
    if (dt > .45 && !settled) return suspend();
    // Interleave both edges between CRT frames. A down-up-down inside one
    // presentation remains a dash, and W+J keeps the original chord window.
    let left = dt;
    for (const input of inputs) {
      const after = Number.isFinite(now) && Number.isFinite(input.stamp)
        ? Math.max(0,Math.min(left,(now-input.stamp)/1000)) : left;
      advanceTime(left-after);
      left = after;
      if (settled || ui.run.phase === 'choice') break;
      if (input.down) ui.run.press(input.move);
      else ui.run.release(input.move);
    }
    inputs.length = 0;
    if (ui.run.phase !== 'choice') advanceTime(left);
  }
  function mode() {
    if (ui.help) return 'help';
    if (ui.panel) return ui.panel;
    if (ui.page !== 'play') return ui.page;
    if (ui.paused) return 'paused';
    if (settled) return 'ending';
    return ui.run.phase === 'choice' ? 'pick' : 'running';
  }
  function snapshot(detail = true) {
    const r = ui.run;
    return {
      id, mode:mode(), page:ui.page, selected:ui.pick, choice:ui.choice, paused:ui.paused, saved:ui.saved,
      difficulty:ui.difficulty, maxDifficulty:available(), unlocked:ui.unlocked, completed:data.completed,
      best:ui.top, bestScore, rival:herScore, pending:ui.pending, scoreRate:difficulties[ui.difficulty].scoreRate,
      score:r?.score ?? 0, practice:r?.practice ?? false, room:r?.room,
      ...(detail && r ? r.snapshot() : {}),
    };
  }
  return {
    ui, key, click, update, snapshot, mode, checkpoint, restoreCheckpoint, canExit, back, suspend,
    done:() => ui.page === 'result' || ui.page === 'leave',
    settleNow() {
      if (!canExit()) return false;
      conclude('settle');
      return true;
    },
    exitMenu(open) {
      exiting = open;
      clear();
      audio?.pause(open || ui.paused || ui.run?.phase === 'choice');
    },
    updateScores(best, rival) { bestScore = best; herScore = rival ?? herScore; },
    dispose() { clear(); progress.retry(); audio?.dispose(); }
  };
}
