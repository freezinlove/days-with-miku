// 焊点: the iron sweeps across the board; press Space when it is over the pad.
// Every joint speeds it up and moves the pad. Three cold joints and the board is done.
import { accent, any, bg, dim, font, frame, glow, ink } from './palette.js';

export const solder = {
  id: 'solder', name: '焊点', help: '空格，烙铁在焊盘上时按下',
  create(random = Math.random) {
    let x = 0, dir = 1, speed = .45, pad = .6, size = .12, misses = 0, joints = [], flash = 0, last = '';
    const place = () => { pad = .15 + random() * .7; size = Math.max(.05, size * .97); };
    const game = {
      done: false, score: 0,
      update(dt, input) {
        flash = Math.max(0, flash - dt);
        x += dir * speed * dt;
        if (x > 1) { x = 1; dir = -1; }
        if (x < 0) { x = 0; dir = 1; }
        if (!any(input, 'Space', 'Enter')) return;
        const off = Math.abs(x - pad);
        if (off <= size / 2) {
          const points = Math.round(10 + 20 * (1 - off / (size / 2)));
          game.score += points; last = '+' + points;
          joints.push(pad); joints = joints.slice(-12);
          speed *= 1.06; place();
        } else {
          misses++; last = 'COLD';
          if (misses >= 3) game.done = true;
        }
        flash = .35;
      },
      draw(g, w, h) {
        g.fillStyle = bg; g.fillRect(0, 0, w, h);
        const left = w * .08, span = w * .84, board = h * .58;
        // The board, its finished joints and the pad.
        g.fillStyle = '#1f3a33'; g.fillRect(left, board - h * .1, span, h * .2);
        g.fillStyle = frame;
        for (let i = 0; i < 12; i++) g.fillRect(left + span * (i + .5) / 12, board - h * .1, 1, h * .2);
        g.fillStyle = dim;
        for (const j of joints) { g.beginPath(); g.arc(left + span * j, board + h * .05, h * .018, 0, 7); g.fill(); }
        g.fillStyle = accent; g.fillRect(left + span * (pad - size / 2), board - h * .02, span * size, h * .04);
        // The iron.
        const ix = left + span * x;
        g.strokeStyle = flash && last === 'COLD' ? frame : glow; g.lineWidth = 3;
        g.beginPath(); g.moveTo(ix, board - h * .05); g.lineTo(ix + w * .05, board - h * .32); g.stroke();
        g.fillStyle = ink; g.fillRect(ix + w * .04, board - h * .45, w * .03, h * .14);
        g.fillStyle = ink; g.font = font(h * .055, 700);
        g.fillText(String(game.score), 10, h * .08);
        g.textAlign = 'right'; g.fillStyle = dim;
        g.fillText('●'.repeat(3 - misses) + '○'.repeat(misses), w - 10, h * .08);
        if (flash) { g.textAlign = 'center'; g.fillStyle = last === 'COLD' ? frame : glow; g.fillText(last, w / 2, h * .25); }
        g.textAlign = 'left';
      },
    };
    return game;
  },
};
