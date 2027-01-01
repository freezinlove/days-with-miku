// Radio and arcade menus in CRT coordinates. Register clickable regions while
// drawing, so the visual layout and pointer targets always move together.
import { crtArt, mint, pink, ice, white, gold, dim, lineColor } from './crt-art.js';

export const rows = 7;
const thumbHeight = length => Math.max(12, Math.round((198 * rows) / length));
export function scrollPosition(length, y) {
  if (length <= rows) return 0;
  const h = thumbHeight(length);
  const ratio = (y - 62 - h / 2) / (198 - h);
  return Math.round((length - rows) * Math.max(0, Math.min(1, ratio)));
}
const pad = n => String(n).padStart(2, '0');
const latin = '"Press Start 2P", monospace';
const pixel = '"Fusion Pixel", "Noto Sans SC", "Microsoft YaHei", sans-serif';

// Prefer word boundaries, then balance both lines for unspaced titles.
// Measure actual glyphs and avoid splitting surrogate pairs.
export function titleLines(title, width, measure) {
  if (measure(title) <= width) return [title];
  const chars = Array.from(title);
  let best,
    cost = Infinity;
  for (let i = 1; i < chars.length; i++) {
    const left = chars.slice(0, i).join('').trimEnd();
    const right = chars.slice(i).join('').trimStart();
    const a = measure(left),
      b = measure(right);
    if (a > width) break;
    if (!left || !right) continue;
    const penalty = b > width ? width : /\s/.test(chars[i]) ? 0 : width / 2;
    if (Math.max(a, b) + penalty < cost) {
      cost = Math.max(a, b) + penalty;
      best = [left, right];
    }
  }
  return best ?? [title];
}

export function createCrtDisplay(c) {
  const { box, cut, rule, star, gradient, icon, portrait, sleeve, record } = crtArt(c);
  const zones = [];
  function zone(x, y, w, h, target) {
    zones.push({ x, y, w, h, target });
  }
  function hit(x, y) {
    return zones.find(r => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)?.target;
  }

  function text(s, x, y, size = 12, color = white, align = 'left', limit = Infinity, font = pixel) {
    c.font = size + 'px ' + font;
    c.textAlign = align;
    c.textBaseline = 'middle';
    c.fillStyle = color;
    if (Number.isFinite(limit) && c.measureText(s).width > limit) {
      const chars = Array.from(s);
      let lo = 0, hi = chars.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (c.measureText(chars.slice(0, mid).join('') + '…').width <= limit) lo = mid;
        else hi = mid - 1;
      }
      s = chars.slice(0, lo).join('') + '…';
    }
    c.fillText(s, x, y);
  }
  function eng(s, x, y, size = 8, color = ice, align = 'left') {
    text(s, x, y, size, color, align, Infinity, latin);
  }
  function name(title, x, y, w, size, min, align = 'left') {
    const measure = s => c.measureText(s).width;
    c.font = size + 'px ' + pixel;
    while (size > min && measure(title) > w) c.font = --size + 'px ' + pixel;
    const lines = titleLines(title, w, measure);
    lines.forEach((line, i) => text(line, x, y + (i - (lines.length - 1) / 2) * (size + 3), size, white, align, w));
  }
  function jacket(x, y, n, index, artwork) {
    if (artwork) return c.drawImage(artwork, x, y, n, n);
    sleeve(x, y, n, index);
    const number = pad(index + 1);
    eng('MOONGATE', x + n * 0.062, y + n * 0.885, n * 0.061, '#c2c5c6');
    eng((number.length < 4 ? '/ ' : '') + number, x + n * 0.93, y + n * 0.885, n * 0.055, '#c4aa9c', 'right');
  }
  // Logarithmic bands from the speaker analyser, sampled without another audio graph.
  function spectrum(x, y, w, bars, levels, bins) {
    const step = w / bars,
      end = Math.min(256, bins?.length ?? 0);
    for (let i = 0; i < bars; i++) {
      const from = Math.floor(end ** (i / bars)),
        to = Math.ceil(end ** ((i + 1) / bars));
      let sum = 0;
      for (let k = from; k < to; k++) sum += bins[k];
      const h = end ? Math.max(1, Math.round((levels * sum) / (to - from) / 255)) : 1;
      for (let k = 0; k < h; k++)
        box(
          x + Math.round(i * step),
          y - k * 3.35,
          Math.max(1, Math.floor(step) - 1),
          2.4,
          k === h - 1 && h > levels * 0.65 ? '#afc3bb' : k < 4 ? '#52797c' : '#78a29c'
        );
    }
  }
  function artist(s, x, y, max, align = 'left') {
    if (!s) return;
    if (/^[A-Z0-9 ]+$/.test(s) && s.length * 8 <= max) eng(s, x, y, 8, '#adb3bc', align);
    else text(s, x, y, 11, '#adb3bc', align, max);
  }
  function emptyMessage(online, unavailable) {
    if (online) return unavailable ? '请在设置中刷新歌单' : '歌单里还没有歌';
    return unavailable ? '音乐文件夹暂时无法读取' : '音乐文件夹里还没有歌';
  }
  function cover(state, bins, elapsed) {
    const { tracks, index, playing, pending, unavailable, online, artwork, current, currentIndex, currentArtwork } = state;
    const bg = c.createRadialGradient(172, 132, 26, 172, 142, 252);
    bg.addColorStop(0, '#263344');
    bg.addColorStop(0.74, '#172233');
    bg.addColorStop(1, '#101927');
    box(0, 0, 384, 288, bg);
    const track = current ?? tracks[index];
    if (!track) {
      eng('MOONGATE FM', 192, 121, 13, mint, 'center');
      text(emptyMessage(online, unavailable), 192, 158, 14, dim, 'center');
      return;
    }
    record(136, 144, 69, elapsed);
    jacket(19, 64, 160, current ? currentIndex : index, current ? currentArtwork : artwork);
    icon(playing || pending ? 'music' : 'pause', 218, 77, '#8bb5ad', 1.15);
    eng(pending ? 'LOADING' : playing ? 'STEREO' : 'PAUSED', 235, 83, 7.7, '#8bb5ad');
    const count = pad(index + 1) + ' / ' + pad(tracks.length);
    if (!current && count.length <= 12) eng(count, 363, 83, Math.min(7, 79 / count.length), '#9daabb', 'right');
    name(track.title, 218, track.artist ? 121 : 134, 147, 27, 19);
    artist(track.artist, 218, 155, 147);
    spectrum(218, 208, 147, 21, 13, playing ? bins : null);
  }
  function header(games, hover, state) {
    gradient(0, 0, 384, 288, ['#1b2738', '#172334', '#101a2b']);
    if (games) {
      icon('pad', 19, 16, mint, 1.65);
      eng('MIKU', 48, 24, 11, white);
      eng('ARCADE', 99, 24, 11, mint);
    } else if (state.playlists?.length > 1) {
      const selected = state.playlists.findIndex(p => p.folder === state.folder);
      for (const step of [-1, 1]) {
        const x = step < 0 ? 17 : 122, hot = hover?.playlist === step;
        cut(x, 9, 94, 28, 4, hot ? white : mint);
        if (!hot) cut(x + 1, 10, 92, 26, 3, '#204047');
        const ink = hot ? '#112635' : white;
        icon(step < 0 ? 'left' : 'right', x + (step < 0 ? 10 : 77), 16, ink, 1.5);
        text(step < 0 ? '上个歌单' : '下个歌单', x + (step < 0 ? 54 : 40), 23, 14, ink, 'center');
        zone(x - 4, 5, 102, 35, { playlist:step });
      }
      const target=state.playlists.find(p=>p.folder===state.loadingFolder);
      text(target ? '加载中 · '+target.name : state.playlists[selected]?.name || '歌单', 18, 55, 13, mint, 'left', 268);
      eng((selected + 1) + ' / ' + state.playlists.length, 364, 55, 7.5, dim, 'right');
    } else {
      icon('music', 19, 16, mint, 1.7);
      eng('MOONGATE', 43, 24, 11, white);
      eng('FM', 139, 24, 11, mint);
    }
    rule(18, 41, 348, lineColor);
    for (const [tab, label, symbol, x, on] of [
      ['radio', '歌单', 'list', 233, !games],
      ['games', '游戏', 'pad', 302, games],
    ]) {
      const color = on ? mint : hover?.tab === tab ? white : dim;
      if (on) {
        cut(x, 11, 63, 25, 3, '#263d43');
        box(x + 4, 40, 55, 2, mint);
      }
      icon(symbol, x + (tab === 'games' ? 7 : 10), 19, color);
      text(label, x + 39, 23, 12, color, 'center');
      zone(x - 1, 8, 65, 35, { tab });
    }
  }
  function playlist({ tracks, index, playing, pending = false, unavailable, playlists = [], online = false, artwork = null,
    activeFolder,activeFile,activeTitle,folder,playbackError,deferredSelection }, scroll, hover, bins) {
    const current = tracks[index];
    if (!current) {
      text(emptyMessage(online, unavailable), 192, 136, 16, white, 'center');
      if (!unavailable) text('可在设置里添加歌单', 192, 164, 12, dim, 'center');
      return;
    }
    jacket(18, 76, 125, index, artwork);
    name(current.title, 80, 222, 124, 15, 12, 'center');
    const previous=activeFile && (activeFolder!==folder || current.file!==activeFile);
    artist(deferredSelection && previous ? '待播' : previous ? (playing?'正在播放 ':'已暂停 ')+activeTitle : current.artist, 80, 244, 126, 'center');
    zone(16, 70, 134, 181, { action: 'toggle' });
    box(156, 63, 1, 196, lineColor);
    for (let j = 0; j < rows && scroll + j < tracks.length; j++) {
      const i = scroll + j,
        y = playlists.length > 1 ? 80 + j * 28 : 73 + j * 29,
        on = index === i, audible=activeFolder===folder && tracks[i].file===activeFile,
        over = hover?.track === i;
      if (on || over) cut(165, y - 11, 190, 24, 2, on ? '#233e44' : '#293747');
      if (on || (audible && playing)) {
        box(165, y - 10, 2, 22, mint);
        spectrum(172, y + 5, 15, 5, 5, playing && audible ? bins : null);
        if (pending && on) eng('...', 346, y, 5, mint, 'center');
        else if (playbackError && on) eng('!',346,y,7,white,'center');
        else icon(playing ? 'play' : 'pause', 342, y - 3, mint);
      } else eng(pad(i + 1), 180, y + 1, Math.min(7, 26 / String(i + 1).length), dim, 'center');
      const entry = tracks[i];
      text((entry.reason ? entry.reason + ' · ' : '') + entry.title, 197, y, 12,
        entry.reason || entry.blocked ? dim : on || audible ? mint : over ? white : '#d4d8da', 'left', on || audible ? 139 : 155);
      zone(165, y - 13, 192, 27, { track: i });
    }
    if (tracks.length > rows) {
      const h = thumbHeight(tracks.length);
      box(365, 62, 2, 198, '#364456');
      cut(364, 62 + (scroll / (tracks.length - rows)) * (198 - h), 4, h, 1, '#758c9e');
      zone(358, 61, 16, 199, { action: 'scroll' });
    }
  }
  function prompt(key, label, x, hot = false) {
    const arrows = key === 'LR',
      w = arrows ? 22 : Math.max(15, 6 * key.length + 8),
      color = hot ? mint : '#bfd0e1';
    cut(x, 254, w, 14, 2, color);
    cut(x + 1, 255, w - 2, 12, 1, hot ? '#123740' : '#171933');
    if (arrows) {
      icon('left', x + 4, 258, color);
      icon('right', x + 13, 258, color);
    } else eng(key, x + w / 2, 261.5, 6, color, 'center');
    text(label, x + w + 5, 261, 12, hot ? mint : '#d7dbed');
  }
  function score(row, x, y, maxSize, color, width = 120) {
    const value = row ? String(row.score).padStart(5, '0') : '-----';
    eng(value, x, y, Math.min(maxSize, width / value.length), row ? color : dim, 'center');
  }
  let firstGame = 0;
  function arcade(games, picked, hover) {
    // Keep cards stationary under the pointer until selection leaves the three visible slots.
    const slots = 3;
    firstGame = Math.max(0, Math.min(firstGame, picked, games.length - slots), picked + 1 - slots);
    if (games.length > slots) eng(`${picked + 1}/${games.length}`, 197, 24, 8, dim, 'center');
    if (firstGame > 0) {
      icon('left', 5, 100, hover?.action === 'prev' ? white : mint, 1.4);
      zone(0, 49, 16, 132, { action: 'prev', pick: firstGame - 1 });
    }
    if (firstGame + slots < games.length) {
      icon('right', 372, 100, hover?.action === 'next' ? white : mint, 1.4);
      zone(368, 49, 16, 132, { action: 'next', pick: firstGame + slots });
    }
    for (let i = firstGame; i < Math.min(games.length, firstGame + slots); i++) {
      const game = games[i];
      const on = picked === i,
        x = 21 + (i - firstGame) * 118,
        y = on ? 58 : 62,
        w = 106,
        h = 91;
      cut(x - 2, y - 2, w + 4, h + 4, 4, on ? mint : '#62668b');
      box(x, y, w, h, '#0b0d21');
      portrait(i, x + 1, y + 1, w - 2, h - 2, game.portrait);
      if (!on) box(x, y, w, h, '#15173328');
      if (game.saved) {
        cut(x + w - 46, y + 3, 43, 18, 3, '#10172a');
        text('可续玩', x + w - 25, y + 12, 11, mint, 'center');
      }
      if (on) {
        for (let j = 0; j < 4; j++) {
          const sx = j % 2 ? -1 : 1,
            sy = j >= 2 ? -1 : 1,
            ox = x + (sx === 1 ? -6 : w + 5),
            oy = y + (sy === 1 ? -6 : h + 5);
          box(ox, oy, 10 * sx, 2 * sy, mint);
          box(ox, oy, 2 * sx, 10 * sy, mint);
        }
        icon('play', x + w / 2 - game.name.length * 7 - 12, 167, mint, 1.3);
      }
      text(game.name, x + w / 2 + (on ? 4 : 0), 171, 14, on ? mint : '#e4dfeb', 'center');
      zone(x - 5, 49, 116, 132, { game: i });
    }
    const { you, her, pending } = games[picked];
    star(21, 189, 2, '#656386');
    rule(29, 189, 326);
    star(363, 189, 2, '#656386');
    for (const [row, other, label, x, color] of [
      [you[0], her[0], 'YOU', 104, mint],
      [her[0], you[0], 'MIKU', 280, pink],
    ]) {
      const leader = row && other && row.score > other.score;
      eng(label, x, 204, 8, color, 'center');
      if (leader) icon('crown', x - 34, 199, gold, 1.1);
      score(row, x, 225, 17, leader ? gold : ice);
    }
    if (pending) text('待同步', 192, 235, 10, gold, 'center');
    cut(172, 208, 40, 15, 5, '#292348');
    eng('VS', 192, 216, 10, '#fff4c5', 'center');
    rule(18, 243, 348);
    prompt('LR', '选择', 21, hover?.action === 'prev' || hover?.action === 'next');
    prompt('ENTER', games[picked].saved ? '继续游戏' : '开始游戏', 140, true);
    prompt('R', '排行榜', 301, hover?.action === 'rank');
    zone(15, 245, 17, 32, { action: 'prev' });
    zone(32, 245, 49, 32, { action: 'next' });
    zone(126, 245, 120, 32, { game: picked });
    zone(265, 245, 104, 32, { action: 'rank' });
    zone(24, 188, 338, 52, { action: 'rank' });
  }
  function leaderboard(game, hover) {
    icon('cup', 23, 55, gold, 1.55);
    text(game.name + ' · 排行榜', 50, 63, 15);
    icon('left', 302, 59, hover?.action === 'prev' ? mint : dim, 1.4);
    icon('right', 342, 59, hover?.action === 'next' ? mint : dim, 1.4);
    zone(283, 46, 40, 32, { action: 'prev' });
    zone(323, 46, 44, 32, { action: 'next' });
    const fighter = game.id === 'note-fighter';
    eng('RANK', 55, 88, 8, dim, 'center');
    eng('YOU', fighter ? 114 : 164, 88, 9, mint, 'center');
    eng('MIKU', 292, 88, 9, pink, 'center');
    if (fighter) {
      text('难度 · 章关', 196, 87, 10, mint, 'center');
      text('模拟', 331, 87, 10, pink, 'center');
    }
    const floors = game.you.some(s => s.floor) || game.her.some(s => s.floor);
    for (let i = 0; i < 5; i++) {
      const y = 111 + i * 27;
      if (i === 0) cut(20, y - 13, 344, 24, 3, '#2a2639');
      else if (i % 2 === 0) box(20, y - 12, 344, 24, '#141b30');
      if (i === 0) icon('crown', 47, y - 7, gold, 1.4);
      else eng(pad(i + 1), 55, y, 9, dim, 'center');
      for (const [row, x, approx] of [
        [game.you[i], 164, ''],
        [game.her[i], 292, '约'],
      ]) {
        if (fighter && !approx) {
          score(row, 114, y, 11, i === 0 ? gold : white, 76);
          if (row?.room && row.difficulty) {
            const stage = Math.ceil(row.room / 4) + '-' + (1 + (row.room - 1) % 4);
            text('D' + row.difficulty + ' · ' + stage + (row.outcome === 'win' ? ' 通关' : ''), 157, y, 10,
              row.outcome === 'win' ? gold : mint, 'left', 92);
          }
          continue;
        }
        score(row, x - (floors ? 18 : 0), y, 12, i === 0 ? gold : white, 74);
        if (row?.floor) text(approx + row.floor + '层', x + 41, y, 11, dim, 'center', 43);
      }
    }
    rule(18, 243, 348);
    prompt('LR', '切换游戏', 24);
    prompt('ESC', '返回', 302, true);
    zone(14, 244, 21, 35, { action: 'prev' });
    zone(35, 244, 89, 35, { action: 'next' });
    zone(267, 244, 101, 35, { action: 'rank' });
  }
  return {
    hit,
    exitMenu({ choice, failed }, state, hover) {
      const { score, floor, practice, difficulty, room } = state;
      zones.length = 0;
      box(0, 0, 384, 288, '#06071baf');
      cut(35, 50, 314, 191, 8, '#070a1e');
      cut(35, 46, 314, 191, 8, mint);
      cut(37, 48, 310, 187, 7, '#15182f');
      star(99, 76, 3, gold);
      star(285, 76, 3, gold);
      text(practice ? '退出练习？' : '退出本局？', 192, 76, 20, white, 'center');
      const stage = difficulty ? '难度 ' + difficulty + ' · ' + Math.ceil(room/4) + '-' + (1+(room-1)%4) + '    '
        : floor ? '第 ' + floor + ' 层    ' : '';
      text(stage + '当前得分  ' + score, 192, 101, 13, gold, 'center');
      for (const [action, label, x, color] of [['settle', practice ? '结束练习' : '直接结算', 54, gold], ['save', '暂时退出', 200, mint]]) {
        const on = choice === action;
        cut(x, 119, 130, 37, 4, on ? color : '#4f5574');
        if (!on) cut(x + 1, 120, 128, 35, 3, '#242944');
        text(label, x + 65, 138, 16, on ? '#101329' : white, 'center');
        zone(x, 119, 130, 37, { action });
      }
      const tip = choice === 'save' ? '保存进度，重启应用后也能继续' :
        practice ? '结束练习，本次成绩不入榜' : '记录当前成绩，结束这一局';
      text(failed ? '保存失败，本局已保留，请重试' : tip, 192, 176, 13, failed ? pink : white, 'center');
      rule(55, 193, 274);
      text('← →  选择     Enter  确认', 57, 213, 12, dim);
      const hot = hover?.action === 'cancel';
      cut(240, 201, 90, 24, 3, hot ? mint : '#303653');
      text('Esc  取消', 285, 213, 12, hot ? '#101329' : white, 'center');
      zone(240, 201, 90, 24, { action: 'cancel' });
    },
    exitHint(inRound) {
      icon('left', 17, 7, mint);
      text(inRound ? '退出选项' : '返回游戏列表', 29, 10, 10, white);
      eng('ESC', 339, 11, 7, dim);
    },
    cover,
    menu(state, tab, scroll, picked, ranking, hover, bins) {
      zones.length = 0;
      header(tab === 'games', hover, state);
      if (tab === 'radio') playlist(state, scroll, hover, bins);
      else if (state.games[picked]) {
        if (ranking) leaderboard(state.games[picked], hover);
        else arcade(state.games, picked, hover);
      }
    },
  };
}
