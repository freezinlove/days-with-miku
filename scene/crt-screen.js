// The CRT owns the canvas, the game loop and interactions on the curved screen.
import * as T from 'three';
import { createCrtDisplay, rows } from './crt-display.js';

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

export function createCrtScreen(stage, { onScore, volume, output } = {}) {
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
    resultTimer,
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
        g.fillStyle = '#050713';
        g.fillRect(0, 0, W, H);
        g.imageSmoothingEnabled = true;
        g.drawImage(gameCanvas, 0, gameTop, W, gameHeight);
        if (play && hover?.action === 'quit') display.exitHint();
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
  function releaseKeys() {
    play?.input.down.clear();
    play?.input.pressed.clear();
    if (play?.snake) play.last = undefined;
  }
  function clearResult() {
    clearTimeout(resultTimer);
    result = false;
  }
  function frameLoop(now) {
    if (!play || paused) return;
    if (play.snake && document.hidden) {
      releaseKeys();
      play.frame = requestAnimationFrame(frameLoop);
      return;
    }
    const dt = (now - (play.last ?? now)) / 1000;
    play.last = now;
    // Snake has its own fixed cell clock. Keep the other games' original time cap.
    // As on the standalone page, a gap over 550 ms is a suspension, not a late frame.
    play.game.update(play.snake ? (dt > .55 ? 0 : dt) : Math.min(0.05, dt), play.input);
    play.input.pressed.clear();
    if (play.game.done) return end(true);
    // Poll controls on every refresh, but don't repaint the snake texture
    // twice before the room has had a chance to present it.
    if (!play.snake || play.drawFrame !== stage.renderer.info.render.frame) {
      draw();
      if (play.snake) play.drawFrame = stage.renderer.info.render.frame;
    }
    play.frame = requestAnimationFrame(frameLoop);
  }
  function end(showResult) {
    clearResult();
    hover = undefined;
    if (play) {
      cancelAnimationFrame(play.frame);
      if (showResult) play.game.draw(gc, gameCanvas.width, gameCanvas.height);
      play.game.dispose();
      play = null;
      tab = 'games';
    }
    if (showResult) {
      result = true;
      resultTimer = setTimeout(() => {
        result = false;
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
    if (play) {
      if (y < gameTop) return { action: 'quit' };
      const p = gamePoint(x, y);
      const key = p && play.game.click(p.x, p.y);
      return key ? { key } : { glass: true };
    }
    if (result) return { action: 'quit' };
    const target = display.hit(x, y);
    if (target?.action === 'scroll')
      return { scroll: Math.round((Math.max(0, state.tracks.length - rows) * (y - 61)) / 199) };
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
      const songChanged = previous.index !== state.index || previous.tracks !== state.tracks;
      if (songChanged || !state.playing) bins = undefined;
      if (songChanged) elapsed = 0;
      if (state.mode !== 'list' && previous.mode === 'list') return end(false);
      if (state.mode === 'list' && previous.mode !== 'list' && savedGame) {
        play = savedGame;
        savedGame = null;
        play.last = undefined;
        if (!paused) play.frame = requestAnimationFrame(frameLoop);
      }
      if (songChanged || previous.mode !== state.mode) revealCurrent();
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
      if (state.mode === 'list' && !play && !result) draw();
    },
    scroll(delta) {
      scrollTo(scroll + delta);
    },
    scrollTo,
    control(action) {
      if (action === 'quit') return end(false);
      if (action === 'rank') ranking = !ranking;
      else if (action === 'prev' || action === 'next') choose(picked + (action === 'prev' ? -1 : 1));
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
    play(def) {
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
      const game = def.create(Math.random, {
        bestScore: row?.you[0]?.score,
        herScore: row?.her[0]?.score,
        volume, output,
        onScore: (score, floor) => onScore?.(def.id, score, floor),
      });
      play = { game, snake: def.id === 'leek-loop', input: { down: new Set(), pressed: new Set() } };
      if (!paused) play.frame = requestAnimationFrame(frameLoop);
    },
    // Keep the round only when the timer interrupts it. Normal exits still quit.
    parkGame() {
      if (!play) return;
      cancelAnimationFrame(play.frame);
      releaseKeys();
      savedGame = play;
      play = null;
    },
    playing: () => !!play,
    gameState: () => play?.game.snapshot(),
    pause(value) {
      paused = value;
      if (!play) {
        if (!paused) draw();
        return;
      }
      cancelAnimationFrame(play.frame);
      releaseKeys();
      play.last = undefined;
      if (!paused) play.frame = requestAnimationFrame(frameLoop);
    },
    key(code, down) {
      if (!play) return;
      if (down && !play.input.down.has(code)) play.input.pressed.add(code);
      down ? play.input.down.add(code) : play.input.down.delete(code);
    },
    quit() {
      end(false);
    },
    dispose() {
      disposed = true;
      savedGame?.game.dispose();
      end(false);
      stage.crt.material.uniforms.signal.value = original;
      texture.dispose();
    },
  };
}
