// The CRT's screen, drawn live. Seen from the room it is the radio's station card, or a full
// focus countdown while a phase runs. In the close-up it has two tabs: the radio's song list
// and the games with both players' boards; a chosen game is drawn here and fed the keyboard.
// Callers send what to show (songs, countdown, boards, a game object); this knows no product.
import * as T from 'three';

const W = 768, H = 576, S = 2;            // drawn at twice the 384 × 288 station artwork
const ink = '#a8bdb6', dim = '#6f8a8a', frame = '#46616a', accent = '#c98a6a', bg = '#18212b', select = '#2b3d44';
const font = (px, weight = 400) => `${weight} ${px * S}px "Cascadia Mono",Consolas,"Noto Sans SC","Microsoft YaHei",monospace`;
const ROWS = 6, rowTop = 58, rowHeight = 30, gameTop = 58, gameHeight = 50;
const tabs = [{ id: 'radio', label: '电台', x: 27, w: 52 }, { id: 'games', label: '游戏', x: 87, w: 52 }];
const pad = n => String(n).padStart(2, '0');
const clock = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return pad(Math.floor(s / 60)) + ':' + pad(s % 60); };

export function createCrtScreen(stage, { onScore } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d');
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  const original = stage.crt.material.uniforms.signal.value;
  const art = original.image;
  stage.crt.material.uniforms.signal.value = texture;
  let state = { mode: 'now', tracks: [], index: -1, playing: false, progress: 0, folder: '', focus: null, games: [] };
  let tab = 'radio', hover = -1, scroll = 0, picked = 0;
  // A running game: { def, game, input, frame, last }, then its result for a moment.
  let play = null, result = null, resultTimer = 0, paused = false;
  const gameCanvas = document.createElement('canvas');
  gameCanvas.width = 328 * S; gameCanvas.height = 212 * S;
  const gc = gameCanvas.getContext('2d');

  function fit(text, max) {
    if (g.measureText(text).width <= max) return text;
    while (text && g.measureText(text + '…').width > max) text = text.slice(0, -1);
    return text + '…';
  }
  function wrap(text, max, lines) {
    const out = []; let line = '';
    for (const ch of text) {
      if (g.measureText(line + ch).width > max) { out.push(line); line = ch.trimStart(); if (out.length === lines) break; }
      else line += ch;
    }
    if (out.length < lines && line) out.push(line);
    if (out.length === lines && out.join('').length < text.length) out[lines - 1] = fit(out[lines - 1] + '…', max);
    return out;
  }
  function chrome(title, withTabs, label = 'MOONGATE  /  FM') {
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    g.strokeStyle = frame; g.lineWidth = S;
    g.beginPath(); g.roundRect(13 * S, 13 * S, 358 * S, 262 * S, 8 * S); g.stroke();
    g.textBaseline = 'alphabetic';
    if (withTabs) {
      for (const t of tabs) {
        const on = t.id === tab;
        if (on) { g.fillStyle = select; g.fillRect(t.x * S, 19 * S, t.w * S, 22 * S); }
        g.fillStyle = on ? '#dfeae6' : dim; g.font = font(13, 700);
        g.fillText(t.label, (t.x + 12) * S, 35 * S);
      }
    } else { g.fillStyle = ink; g.font = font(13, 700); g.fillText(label, 27 * S, 34 * S); }
    if (title) { g.fillStyle = accent; g.font = font(11, 700); g.textAlign = 'right'; g.fillText(title, 354 * S, 34 * S); g.textAlign = 'left'; }
    g.fillStyle = frame; g.fillRect(26 * S, 49 * S, 328 * S, S);
  }
  function station() {
    chrome();
    if (art) g.drawImage(art, 26, 67, 117, 117, 26 * S, 67 * S, 117 * S, 117 * S);
    const track = state.tracks[state.index];
    g.fillStyle = ink; g.font = font(19, 700);
    const lines = track ? wrap(track.title, 196 * S, 2) : ['NO', 'SIGNAL'];
    lines.forEach((line, i) => g.fillText(line, 160 * S, (96 + i * 30) * S));
    g.fillStyle = dim; g.font = font(11);
    if (track) g.fillText(fit(track.artist || '', 196 * S), 160 * S, 162 * S);
    // Tuning dial doubles as progress.
    g.fillStyle = frame; g.fillRect(30 * S, 211 * S, 326 * S, S);
    for (let i = 0; i <= 36; i++) { const x = (27 + i * 9) * S; g.fillRect(x, (i % 5 ? 218 : 216) * S, S, (i % 5 ? 6 : 10) * S); }
    const x = (30 + 326 * Math.min(1, state.progress || 0)) * S;
    g.fillStyle = accent; g.beginPath(); g.moveTo(x - 4 * S, 202 * S); g.lineTo(x + 4 * S, 202 * S); g.lineTo(x, 210 * S); g.fill();
    g.fillStyle = dim; g.font = font(11);
    g.fillText('LATE SHIFT', 27 * S, 253 * S);
    g.fillText(track ? (state.playing ? 'STEREO' : 'PAUSED') : 'EMPTY', 280 * S, 253 * S);
  }
  function countdown() {
    const f = state.focus;
    g.fillStyle = '#0b1416'; g.fillRect(0,0,W,H);
    g.fillStyle = f.paused ? ink : '#f5efdf';
    g.font = font(93,700);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(clock(f.remainingMs),W/2,H/2);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  }
  function list() {
    chrome('PLAYLIST', true);
    const tracks = state.tracks;
    scroll = Math.max(0, Math.min(scroll, Math.max(0, tracks.length - ROWS)));
    g.font = font(12);
    for (let r = 0; r < ROWS; r++) {
      const i = scroll + r, track = tracks[i];
      if (!track) break;
      const y = (rowTop + r * rowHeight) * S;
      if (i === state.index || i === hover) { g.fillStyle = i === state.index ? select : '#212e36'; g.fillRect(26 * S, y, 328 * S, (rowHeight - 4) * S); }
      g.fillStyle = i === state.index ? '#dfeae6' : ink;
      if (i === state.index) { g.fillStyle = accent; g.fillText('▶', 31 * S, y + 18 * S); g.fillStyle = '#dfeae6'; }
      g.fillText(fit(track.title, 260 * S), 48 * S, y + 18 * S);
      g.fillStyle = dim; g.fillText(String(i + 1).padStart(3, '0'), 320 * S, y + 18 * S);
    }
    if (!tracks.length) { g.fillStyle = dim; g.fillText('音乐文件夹里还没有歌', 48 * S, (rowTop + 18) * S); }
    g.fillStyle = frame; g.fillRect(26 * S, 240 * S, 328 * S, S);
    g.fillStyle = dim; g.font = font(11);
    g.fillText(fit(state.folder.split(/[\\/]/).filter(Boolean).pop() || '', 200 * S), 27 * S, 258 * S);
    g.fillText(tracks.length > ROWS ? `${scroll + 1}-${Math.min(tracks.length, scroll + ROWS)} / ${tracks.length}` : `${tracks.length} 首`, 270 * S, 258 * S);
  }
  // Games on the left; the highlighted game's best five for each of you on the right.
  function arcade() {
    chrome('ARCADE', true);
    const shown = hover >= 0 ? hover : picked;
    state.games.forEach((game, i) => {
      const y = (gameTop + i * gameHeight) * S;
      if (i === shown) { g.fillStyle = select; g.fillRect(26 * S, y, 150 * S, (gameHeight - 6) * S); }
      g.fillStyle = i === shown ? '#dfeae6' : ink; g.font = font(14, 700);
      g.fillText(game.name, 34 * S, y + 20 * S);
      g.fillStyle = dim; g.font = font(9);
      g.fillText(fit(game.help, 136 * S), 34 * S, y + 36 * S);
    });
    const game = state.games[shown];
    g.fillStyle = frame; g.fillRect(186 * S, 58 * S, S, 180 * S);
    if (game) for (const [col, label, rows] of [[198, '你', game.you], [280, '她', game.her]]) {
      g.fillStyle = accent; g.font = font(12, 700); g.fillText(label, col * S, 74 * S);
      g.font = font(12);
      for (let r = 0; r < 5; r++) {
        const row = rows[r];
        g.fillStyle = row ? (r ? ink : '#dfeae6') : frame;
        g.fillText(row ? String(row.score) : '—', col * S, (98 + r * 26) * S);
      }
    }
    g.fillStyle = frame; g.fillRect(26 * S, 240 * S, 328 * S, S);
    g.fillStyle = dim; g.font = font(11);
    g.fillText('点一个游戏开始，Esc 退出', 27 * S, 258 * S);
  }
  function playing() {
    chrome('ESC 退出', false, play.def.name);
    gc.setTransform(1, 0, 0, 1, 0, 0);
    play.game.draw(gc, gameCanvas.width, gameCanvas.height);
    g.drawImage(gameCanvas, 26 * S, 56 * S);
  }
  function finished() {
    chrome('ARCADE', true);
    g.textAlign = 'center';
    g.fillStyle = accent; g.font = font(14, 700); g.fillText(result.name, 192 * S, 92 * S);
    g.fillStyle = '#f1ead8'; g.font = font(44, 700); g.fillText(String(result.score), 192 * S, 156 * S);
    g.fillStyle = result.record ? accent : dim; g.font = font(13, 700);
    g.fillText(result.record ? 'NEW RECORD' : 'GAME OVER', 192 * S, 196 * S);
    g.textAlign = 'left';
  }
  function draw() {
    if (paused) return;
    if (state.mode === 'list') (play ? playing : result ? finished : tab === 'games' ? arcade : list)();
    else (state.focus ? countdown : station)();
    texture.needsUpdate = true; stage.redraw();
  }

  function frameLoop(now) {
    if (!play) return;
    const dt = Math.min(.05, (now - (play.last ?? now)) / 1000);
    play.last = now;
    play.game.update(dt, play.input);
    play.input.pressed.clear();
    if (play.game.done) return end(true);
    draw();
    play.frame = requestAnimationFrame(frameLoop);
  }
  function end(scored) {
    if (!play) return;
    cancelAnimationFrame(play.frame);
    const { def, game } = play;
    play = null; tab = 'games';
    if (scored) {
      const best = state.games.find(item => item.id === def.id)?.you[0]?.score ?? -1;
      result = { name: def.name, score: game.score, record: game.score > best };
      onScore?.(def.id, game.score);
      clearTimeout(resultTimer);
      resultTimer = setTimeout(() => { result = null; draw(); }, 3500);
    }
    draw();
  }

  const ray = new T.Raycaster(), pointer = new T.Vector2();
  function hit(clientX, clientY, body=false) {
    const r = stage.renderer.domElement.getBoundingClientRect();
    pointer.set((clientX - r.left) / r.width * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(pointer, stage.camera);
    const found = ray.intersectObject(stage.crt)[0];
    if (body) {
      if (found) return { glass:true };
      if (!ray.ray.intersectsBox(stage.crtBody.bounds)) return null;
      const shell = ray.intersectObjects(stage.crtBody.targets, false)[0];
      if (!shell || ray.intersectObjects(stage.deskOccluders, false)[0]?.distance < shell.distance) return null;
      return { glass:true };
    }
    if (!found?.uv) return null;
    const x = found.uv.x * 384, y = (1 - found.uv.y) * 288;
    if (state.mode !== 'list' || play) return { glass: true };
    const t = y >= 17 && y <= 43 && tabs.find(item => x >= item.x && x <= item.x + item.w);
    if (t) return { tab: t.id };
    if (result) return { glass: true };
    if (tab === 'games') {
      const i = Math.floor((y - gameTop) / gameHeight);
      return x >= 26 && x <= 176 && i >= 0 && i < state.games.length ? { game: i } : { glass: true };
    }
    const i = Math.floor((y - rowTop) / rowHeight);
    return i >= 0 && i < ROWS && scroll + i < state.tracks.length ? { track: scroll + i } : { glass: true };
  }
  return {
    /** Songs ({tracks,index,playing,progress,folder}), mode ('now' | 'list' for the close-up),
     *  focus ({kind,round,rounds,remainingMs,durationMs,paused} or null) and games
     *  ([{id,name,help,you,her}]). */
    update(next) {
      const previous = state;
      state = { ...state, ...next };
      if (state.mode !== 'list' && previous.mode === 'list') { end(false); result = null; }
      if (state.mode === 'list' && state.index >= 0 &&
          (previous.mode !== state.mode || previous.index !== state.index || previous.tracks !== state.tracks)) {
        scroll = Math.min(Math.max(scroll, state.index - ROWS + 1), state.index);
      }
      if (!play) draw();
    },
    /** What is under the pointer: {tab}, {track}, {game}, {glass}, or null off the screen. */
    hit,
    hover(target) {
      const index = target?.track ?? target?.game ?? -1;
      if (index !== hover) { hover = index; if (state.mode === 'list' && !play) draw(); }
    },
    scroll(delta) { scroll += delta; if (state.mode === 'list' && tab === 'radio' && !play) draw(); },
    /** Show a tab; for games, optionally highlight one by id. */
    show(next, gameId) {
      tab = next; result = null; hover = -1;
      const i = state.games.findIndex(item => item.id === gameId);
      if (i >= 0) picked = i;
      if (!play) draw();
    },
    /** Start a game: def is { id, name, create() } from web/games. */
    play(def) {
      end(false); result = null;
      picked = Math.max(0, state.games.findIndex(item => item.id === def.id));
      play = { def, game: def.create(), input: { down: new Set(), pressed: new Set() } };
      play.frame = requestAnimationFrame(frameLoop);
    },
    playing: () => !!play,
    showingScores: () => state.mode === 'list' && tab === 'games' && !play,
    pause(value) {
      paused = value;
      if (!play) { if (!paused) draw(); return; }
      cancelAnimationFrame(play.frame);
      play.input.down.clear(); play.input.pressed.clear();
      play.last = undefined;
      if (!paused) play.frame = requestAnimationFrame(frameLoop);
    },
    key(code, down) {
      if (!play) return;
      if (down && !play.input.down.has(code)) play.input.pressed.add(code);
      down ? play.input.down.add(code) : play.input.down.delete(code);
    },
    quit() { end(false); },
    dispose() { end(false); clearTimeout(resultTimer); stage.crt.material.uniforms.signal.value = original; texture.dispose(); },
  };
}
