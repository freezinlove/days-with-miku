// The CRT owns the canvas, the game loop and interactions on the curved screen.
import * as T from 'three';
import { createCrtDisplay, rows, scrollPosition } from './crt-display.js';

const W = 384,
  H = 288,
  scale = 2;
const gameScale = W / 328,
  gameHeight = 212 * gameScale,
  gameTop = (H - gameHeight) / 2;
const pad = n => String(n).padStart(2, '0');
const clock = ms => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return pad(Math.floor(s / 60)) + ':' + pad(s % 60);
};

// The image and every pointer hit use exactly the same letterbox.
export function gamePoint(x, y) {
  if (x < 0 || x >= W || y < gameTop || y >= gameTop + gameHeight) return;
  return { x: x / gameScale, y: (y - gameTop) / gameScale };
}

// The saved game can put a settle button or an upgrade under its menu tile.
// Measure from the actual menu input, even when the save lookup takes time.
function repeatedSelection(first, next) {
  if (!next || next.timeStamp - first.timeStamp > 400) return false;
  if (first.code || next.code) return first.code === next.code;
  return Math.hypot(first.clientX - next.clientX, first.clientY - next.clientY) <= 4;
}

export function createCrtScreen(stage, { onScore, volume, output, gameMusic, saves, fighter } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = H * scale;
  const g = canvas.getContext('2d');
  g.scale(scale, scale);
  const display = createCrtDisplay(g);
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  const original = stage.crt.material.uniforms.signal.value;
  stage.crt.material.uniforms.signal.value = texture;
  let state = { mode: 'now', tracks: [], index: -1, playing: false, focus: null, games: [] };
  let tab = 'radio',
    hover,
    scroll = 0,
    picked = 0,
    ranking = false;
  let savedGame = null;
  let play = null,
    result = false,
    resultTimer, resultGame,
    paused = false,
    disposed = false;
  let bins,
    elapsed = 0,
    lastSample = 0;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const gameCanvas = document.createElement('canvas');
  gameCanvas.width = 328 * scale;
  gameCanvas.height = 212 * scale;
  const gc = gameCanvas.getContext('2d');

  function draw() {
    if (paused || disposed) return;
    g.imageSmoothingEnabled = false;
    if (state.mode === 'list') {
      if (play || result) {
        if (play) play.game.draw(gc, gameCanvas.width, gameCanvas.height);
        else resultGame?.draw(gc, gameCanvas.width, gameCanvas.height);
        g.fillStyle = '#050713';
        g.fillRect(0, 0, W, H);
        g.imageSmoothingEnabled = true;
        g.drawImage(gameCanvas, 0, gameTop, W, gameHeight);
        if (play?.exit) display.exitMenu(play.exit, play.game.snapshot(false), hover);
        else if (play && hover?.action === 'quit') display.exitHint(play.game.canExit());
      } else display.menu(state, tab, scroll, picked, ranking, hover, bins);
    } else if (state.focus) {
      g.fillStyle = '#0b1416';
      g.fillRect(0, 0, W, H);
      g.fillStyle = state.focus.paused ? '#a8bdb6' : '#f5efdf';
      g.font = '700 93px "Cascadia Mono",Consolas,monospace';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(clock(state.focus.remainingMs), W / 2, H / 2);
    } else display.cover(state, bins, elapsed);
    texture.needsUpdate = true;
    stage.redraw();
  }

  function revealCurrent() {
    scroll = Math.max(0, Math.min(scroll, state.tracks.length - rows));
    if (state.index >= 0) scroll = Math.min(Math.max(scroll, state.index - rows + 1), state.index);
  }
  function clearInput() {
    if (!play) return;
    play.input.down.clear();
    play.input.pressed.clear();
    play.pointers?.clear();
    play.last = undefined;
  }
  function releaseKeys() {
    clearInput();
    if (play?.fighter || (play?.runner && play.game.mode() === 'running')) play.game.suspend();
  }
  function clearResult() {
    clearTimeout(resultTimer);
    resultGame?.dispose();
    resultGame = null;
    result = false;
  }
  function resumeLoop() {
    play.last = undefined;
    if (paused) return;
    if (play.exit) draw();
    else play.frame = requestAnimationFrame(frameLoop);
  }
  // Stop the CRT clock itself so cancel also restores READY, paused and
  // upgrade-selection states without a gameplay tick or a resume bonus.
  function requestExit() {
    if (!play?.exit && play?.game.back?.()) return true;
    if (!play?.game.canExit()) return false;
    if (!play.exit) {
      cancelAnimationFrame(play.frame);
      clearInput();
      play.game.exitMenu?.(true);
      hover = undefined;
      play.opener = undefined;
      play.exit = { choice: 'save', failed: false };
      draw();
    }
    return true;
  }
  function decide(action) {
    if (!play?.exit) return;
    if (action === 'cancel') {
      play.exit = null;
      hover = undefined;
      clearInput();
      play.game.exitMenu?.(false);
      resumeLoop();
    } else if (action === 'save') {
      if (!saves?.write(play.id, play.game.checkpoint(), play.roundId)) {
        play.exit.failed = true;
        draw();
        return;
      }
      end(false);
    } else if (action === 'settle' && play.game.settleNow()) {
      play.exit = null;
      end(true);
    }
  }
  function quit() {
    if (play?.exit) decide('cancel');
    else if (!requestExit()) end(false);
  }
  function frameLoop(now) {
    if (!play || paused || play.exit) return;
    // The room already paces presentations at 60 Hz. Keep taps queued until
    // there is a new frame to show, including key-down/up between two draws.
    const frame = stage.renderer.info.render.frame;
    if (document.hidden || play.drawFrame === frame) {
      if (document.hidden) releaseKeys();
      play.frame = requestAnimationFrame(frameLoop);
      return;
    }
    const dt = (now - (play.last ?? now)) / 1000;
    play.last = now;
    // Snake and the runner have fixed-step clocks. A long suspension never advances either.
    if (play.runner && dt > .55) releaseKeys();
    const elapsed = play.fighter ? dt : play.snake || play.runner ? (dt > .55 ? 0 : dt) : Math.min(0.05, dt);
    const input = play.input;
    play.game.update(elapsed, play.pointers?.size
      ? { pressed: input.pressed, down: new Set([...input.down, ...play.pointers.values()]) }
      : input, now);
    play.input.pressed.clear();
    if (play.game.done) return end(play.game.mode() !== 'leave');
    play.drawFrame = frame;
    draw();
    play.frame = requestAnimationFrame(frameLoop);
  }
  function end(showResult) {
    clearResult();
    hover = undefined;
    if (play) {
      cancelAnimationFrame(play.frame);
      // The fighter result can change from pending to confirmed during
      // these 3.5 seconds. Keep the renderer only until leaving the result.
      if (showResult && play.fighter) {
        resultGame = play.game;
        resultGame.suspend();
      } else {
        if (showResult) play.game.draw(gc, gameCanvas.width, gameCanvas.height);
        play.game.dispose();
      }
      play = null;
      tab = 'games';
    }
    if (showResult) {
      result = true;
      resultTimer = setTimeout(() => {
        clearResult();
        draw();
      }, 3500);
    }
    draw();
  }
  const ray = new T.Raycaster(),
    pointer = new T.Vector2();
  function hit(clientX, clientY, body = false) {
    const r = stage.renderer.domElement.getBoundingClientRect();
    pointer.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(pointer, stage.camera);
    const found = ray.intersectObject(stage.crt)[0];
    if (body) {
      if (found) return { glass: true };
      if (!ray.ray.intersectsBox(stage.crtBody.bounds)) return null;
      const shell = ray.intersectObjects(stage.crtBody.targets, false)[0];
      if (!shell || ray.intersectObjects(stage.deskOccluders, false)[0]?.distance < shell.distance) return null;
      return { glass: true };
    }
    if (!found?.uv) return null;
    const x = found.uv.x * W,
      y = (1 - found.uv.y) * H;
    if (state.mode !== 'list') return { glass: true };
    if (play?.exit) return display.hit(x, y) ?? { glass: true };
    if (play) {
      if (y < gameTop) return { action: 'quit' };
      const p = gamePoint(x, y);
      const key = p && play.game.click(p.x, p.y);
      return key ? { key } : { glass: true };
    }
    if (result) return { action: 'quit' };
    const target = display.hit(x, y);
    if (target?.action === 'scroll')
      return { scroll: scrollPosition(state.tracks.length, y) };
    return target ?? { glass: true };
  }

  function choose(index) {
    const count = state.games.length;
    if (count) picked = (index + count) % count;
  }
  function scrollTo(value) {
    if (state.mode !== 'list' || tab !== 'radio' || play || result) return;
    scroll = Math.max(0, Math.min(value, state.tracks.length - rows));
    hover = undefined;
    draw();
  }

  function menuKey(code) {
    if (state.mode !== 'list' || play) return;
    if (result) return ['Escape', 'Enter', 'Space'].includes(code) ? { action: 'quit' } : undefined;
    if (code === 'Digit1' || code === 'Digit2') return { tab: code === 'Digit1' ? 'radio' : 'games' };
    const step = ['ArrowRight', 'ArrowDown'].includes(code) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(code) ? -1 : 0;
    const enter = ['Enter', 'NumpadEnter', 'Space'].includes(code);
    if (tab === 'radio') {
      if (state.playlists?.length > 1 && ['PageUp','PageDown'].includes(code))
        return { playlist: code === 'PageDown' ? 1 : -1 };
      if (enter) return { action: 'toggle' };
      if (step && state.tracks.length)
        return { track: (state.index + state.tracks.length + step) % state.tracks.length };
    } else {
      if (step) return { action: step > 0 ? 'next' : 'prev' };
      if (code === 'KeyR' || (ranking && (enter || code === 'Escape'))) return { action: 'rank' };
      if (enter && state.games[picked]) return { game: picked };
    }
  }

  // Fonts are local. If loading takes longer than the room, repaint once ready.
  Promise.all([document.fonts.load('12px "Fusion Pixel"'), document.fonts.load('10px "Press Start 2P"')]).then(
    () => {
      if (!play) draw();
    },
    () => {}
  );

  return {
    update(next) {
      const previous = state;
      state = { ...state, ...next };
      const current = play ?? savedGame;
      if (next.games && current) {
        const row = next.games.find(item => item.id === current.id);
        if (row) current.game.updateScores(row.bestScore ?? row.you[0]?.score, row.her[0]?.score);
      }
      const songChanged = previous.folder !== state.folder ||
        previous.tracks[previous.index]?.file !== state.tracks[state.index]?.file ||
        (previous.index !== state.index && !state.tracks[state.index]?.file);
      if (songChanged || !state.playing) bins = undefined;
      if (songChanged) elapsed = 0;
      if (state.mode !== 'list' && previous.mode === 'list') return end(false);
      if (state.mode === 'list' && previous.mode !== 'list' && savedGame) {
        play = savedGame;
        savedGame = null;
        resumeLoop();
      }
      if (songChanged || previous.mode !== state.mode) revealCurrent();
      else if (previous.tracks !== state.tracks) {
        // Tag updates and refreshes should keep the user's browsing position.
        const first = previous.tracks[scroll]?.file;
        const anchor = first ? state.tracks.findIndex(track => track.file === first) : -1;
        scroll = Math.max(0, Math.min(anchor < 0 ? scroll : anchor, state.tracks.length - rows));
        hover = undefined;
      }
      if (!play) draw();
    },
    // Sample the existing analyser only while the radio is visible. No second render loop.
    sample(frequencies, time) {
      if (
        paused ||
        !state.playing ||
        reduced.matches ||
        play ||
        result ||
        (state.mode === 'list' ? tab !== 'radio' : state.focus)
      )
        return;
      const now = performance.now();
      if (now - lastSample < 95) return;
      lastSample = now;
      bins = frequencies;
      elapsed = time;
      draw();
    },
    hit,
    menuKey,
    releaseKeys,
    hover(target) {
      if (target?.glass || target?.key) target = undefined;
      if (
        target?.game === hover?.game &&
        target?.playlist === hover?.playlist &&
        target?.track === hover?.track &&
        target?.tab === hover?.tab &&
        target?.action === hover?.action
      )
        return;
      hover = target;
      if (target?.game !== undefined) choose(target.game);
      if (play?.exit && (target?.action === 'save' || target?.action === 'settle')) {
        play.exit.choice = target.action;
        play.exit.failed = false;
      }
      if (state.mode === 'list' && (play?.exit || (!play && !result))) draw();
    },
    scroll(delta) {
      const target = Math.max(0, Math.min(scroll + delta, state.tracks.length - rows));
      if (target !== scroll) scrollTo(target);
    },
    scrollTo,
    control(action, pick) {
      if (play?.exit) return decide(action);
      if (action === 'quit') return quit();
      if (action === 'rank') ranking = !ranking;
      else if (action === 'prev' || action === 'next') choose(pick ?? picked + (action === 'prev' ? -1 : 1));
      hover = undefined;
      draw();
    },
    show(next, gameId) {
      tab = next;
      ranking = false;
      hover = undefined;
      clearResult();
      const i = state.games.findIndex(item => item.id === gameId);
      if (i >= 0) picked = i;
      if (tab === 'radio') revealCurrent();
      if (!play) draw();
    },
    play(def, event) {
      if (play) end(false);
      clearResult();
      tab = 'games';
      ranking = false;
      hover = undefined;
      picked = Math.max(
        0,
        state.games.findIndex(item => item.id === def.id)
      );
      const row = state.games[picked];
      const isFighter = def.id === 'note-fighter';
      const saved = saves?.read(def.id);
      let roundId = crypto.randomUUID();
      const game = def.create(Math.random, {
        bestScore: row?.bestScore ?? row?.you[0]?.score,
        herScore: row?.her[0]?.score,
        volume, output, gameMusic: def.id === 'note-runner' || isFighter ? gameMusic : undefined,
        onScore: (score, floor, details) => onScore?.(def.id, score, floor, roundId, details),
        ...(isFighter && {
          ...fighter,
          pending: () => !!fighter?.isPending(def.id, roundId),
          discard: damaged => saves.discard(def.id, damaged),
          onResume: () => { roundId = saved.roundId; },
        }),
      });
      let opener;
      if (saved) {
        if (game.restoreCheckpoint(saved)) {
          if (!isFighter) roundId = saved.roundId;
          if (event) {
            const { code, clientX, clientY, timeStamp } = event;
            opener = { code, clientX, clientY, timeStamp };
          }
        } else saves.invalid(def.id);
      }
      const runner = def.id === 'note-runner';
      play = { id: def.id, get roundId() { return roundId; }, game, opener, fighter:isFighter, snake: def.id === 'leek-loop', runner,
        pointers: runner ? new Map() : null, input: { down: new Set(), pressed: new Set() } };
      resumeLoop();
    },
    // A focus or chat interruption parks the live instance without overwriting a manual save.
    parkGame() {
      if (!play) return;
      cancelAnimationFrame(play.frame);
      releaseKeys();
      play.game.park?.();
      savedGame = play;
      play = null;
    },
    playing: () => !!play,
    gameState() {
      const state = play?.game.snapshot();
      return play?.exit ? { ...state, mode: 'exit', previous: state.mode, ...play.exit } : state;
    },
    pause(value) {
      paused = value;
      if (!play) {
        if (!paused) draw();
        return;
      }
      cancelAnimationFrame(play.frame);
      releaseKeys();
      if (!paused) resumeLoop();
    },
    key(code, down, event) {
      if (!play) return;
      if (down && play.opener) {
        const opener = play.opener;
        play.opener = undefined;
        if (repeatedSelection(opener, event)) return;
      }
      if (code === 'Escape') { if (down) quit(); return; }
      if (play.exit) {
        if (!down) return;
        if (['Enter', 'NumpadEnter', 'Space'].includes(code)) return decide(play.exit.choice);
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Tab'].includes(code)) return;
        if (code === 'ArrowLeft' || code === 'ArrowUp') play.exit.choice = 'settle';
        else if (code === 'Tab') play.exit.choice = play.exit.choice === 'save' ? 'settle' : 'save';
        else play.exit.choice = 'save';
        play.exit.failed = false;
        hover = undefined;
        draw();
        return;
      }
      // The fighter preserves release order and repeated presses within a
      // frame, unlike the four games driven by per-frame key sets.
      if (play.fighter) {
        // The resume and discard prompts share coordinates with each other
        // and with upgrade cards. Consume the opening gesture only once.
        const prior = play.game.mode();
        play.game.key(code, down, event?.timeStamp);
        if (down && event && ['saved','discard'].includes(prior) && prior !== play.game.mode()) {
          const { code: key, clientX, clientY, timeStamp } = event;
          play.opener = {code:key, clientX, clientY, timeStamp};
        }
        return;
      }
      if (down && !play.input.down.has(code)) play.input.pressed.add(code);
      down ? play.input.down.add(code) : play.input.down.delete(code);
    },
    // Capture runner controls on press. Keep keyboard and fingers independent on release.
    pressGamePointer(id, key) {
      if (!play?.runner || play.exit || play.game.mode() !== 'running') return false;
      play.pointers.set(id, key);
      play.input.pressed.add(key);
      return true;
    },
    releaseGamePointer(id) {
      return play?.pointers?.delete(id);
    },
    requestExit,
    quit,
    dispose() {
      disposed = true;
      savedGame?.game.dispose();
      end(false);
      stage.crt.material.uniforms.signal.value = original;
      texture.dispose();
    },
  };
}
