// 节拍: notes fall in four lanes; press D F J K as each one crosses the line. One minute.
import { accent, any, bg, dim, font, frame, glow, ink } from './palette.js';

const lanes = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'], labels = ['D', 'F', 'J', 'K'];
const LENGTH = 60, FALL = 1.6, PERFECT = .06, GOOD = .14;

export const beat = {
  id: 'beat', name: '节拍', help: 'D F J K，跟着落点按',
  create(random = Math.random) {
    // A chart of eighth-note steps that slowly gets busier.
    const notes = [];
    for (let t = 1.2; t < LENGTH - .5; t += .25) {
      const density = .28 + .4 * (t / LENGTH);
      if (random() < density) notes.push({ at: t, lane: Math.floor(random() * 4), hit: false, missed: false });
    }
    let time = 0, combo = 0, flash = [0, 0, 0, 0], judged = '', judgedAt = -1;
    const game = {
      done: false, score: 0,
      update(dt, input) {
        time += dt;
        flash = flash.map(v => Math.max(0, v - dt));
        lanes.forEach((code, lane) => {
          if (!any(input, code)) return;
          flash[lane] = .12;
          const note = notes.find(n => n.lane === lane && !n.hit && !n.missed && Math.abs(n.at - time) <= GOOD);
          if (!note) { combo = 0; return; }
          note.hit = true;
          const perfect = Math.abs(note.at - time) <= PERFECT;
          combo++;
          game.score += (perfect ? 50 : 20) + Math.min(combo, 20) * 2;
          judged = perfect ? 'PERFECT' : 'GOOD'; judgedAt = time;
        });
        for (const note of notes) if (!note.hit && !note.missed && time - note.at > GOOD) { note.missed = true; combo = 0; judged = 'MISS'; judgedAt = time; }
        if (time >= LENGTH) game.done = true;
      },
      draw(g, w, h) {
        g.fillStyle = bg; g.fillRect(0, 0, w, h);
        const laneW = w * .14, left = (w - laneW * 4) / 2, line = h * .82;
        for (let lane = 0; lane < 4; lane++) {
          const x = left + lane * laneW;
          g.fillStyle = flash[lane] ? '#243540' : '#1c2832';
          g.fillRect(x + 2, 0, laneW - 4, h);
          g.fillStyle = dim; g.font = font(h * .06, 700); g.textAlign = 'center';
          g.fillText(labels[lane], x + laneW / 2, h * .95);
        }
        g.fillStyle = frame; g.fillRect(left, line, laneW * 4, 3);
        for (const note of notes) {
          if (note.hit) continue;
          const y = line - (note.at - time) / FALL * line;
          if (y < -20 || y > h) continue;
          g.fillStyle = note.missed ? frame : accent;
          g.fillRect(left + note.lane * laneW + 6, y - 7, laneW - 12, 14);
        }
        g.textAlign = 'left'; g.fillStyle = ink; g.font = font(h * .055, 700);
        g.fillText(String(game.score), 10, h * .08);
        g.textAlign = 'right'; g.fillStyle = dim;
        g.fillText(Math.max(0, Math.ceil(LENGTH - time)) + 's', w - 10, h * .08);
        if (time - judgedAt < .5) {
          g.textAlign = 'center'; g.fillStyle = judged === 'MISS' ? frame : glow;
          g.fillText(judged + (combo > 1 ? ' ×' + combo : ''), w / 2, h * .45);
        }
        g.textAlign = 'left';
      },
    };
    return game;
  },
};
