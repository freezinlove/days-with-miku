// 磁带跑: a cassette rolls along the desk; jump the pencils and screws with Space or ↑.
// The score is the distance in centimetres; it speeds up as it goes.
import { accent, any, bg, dim, font, frame, glow, ink } from './palette.js';

const GRAVITY = 2.6, JUMP = 1.25;

export const tapeRun = {
  id: 'tape-run', name: '磁带跑', help: '空格或 ↑ 跳过障碍',
  create(random = Math.random) {
    let y = 0, vy = 0, speed = .45, distance = 0, next = 1.2, spin = 0;
    const obstacles = [];
    const game = {
      done: false, score: 0,
      update(dt, input) {
        speed = Math.min(1.2, speed + dt * .012);
        distance += speed * dt;
        spin += speed * dt * 20;
        game.score = Math.floor(distance * 10);
        if (y === 0 && any(input, 'Space', 'ArrowUp', 'KeyW')) vy = JUMP;
        vy -= GRAVITY * dt; y = Math.max(0, y + vy * dt);
        if (y === 0) vy = 0;
        next -= speed * dt;
        if (next <= 0) {
          const tall = random() < .35;
          obstacles.push({ x: 1.1, w: tall ? .03 : .07, h: tall ? .22 : .1 });
          next = .45 + random() * .6;
        }
        for (const o of obstacles) o.x -= speed * dt;
        while (obstacles[0]?.x < -.2) obstacles.shift();
        // The cassette spans x 0.12–0.24; it clears an obstacle while its bottom is above the top.
        if (obstacles.some(o => o.x < .24 && o.x + o.w > .12 && y < o.h)) game.done = true;
      },
      draw(g, w, h) {
        g.fillStyle = bg; g.fillRect(0, 0, w, h);
        const ground = h * .8, unit = h * .9;
        g.fillStyle = frame; g.fillRect(0, ground, w, 2);
        for (let i = 0; i < 12; i++) { const x = ((i / 12 - distance * .5) % 1 + 1) % 1 * w; g.fillRect(x, ground + 8, 10, 2); }
        g.fillStyle = dim;
        for (const o of obstacles) g.fillRect(o.x * w, ground - o.h * unit, o.w * w, o.h * unit);
        // The cassette, with two turning reels.
        const cx = .12 * w, cw = .12 * w, ch = .1 * unit, cy = ground - y * unit - ch;
        g.fillStyle = ink; g.fillRect(cx, cy, cw, ch);
        g.fillStyle = accent; g.fillRect(cx + cw * .12, cy + ch * .15, cw * .76, ch * .35);
        g.strokeStyle = bg; g.lineWidth = 2;
        for (const rx of [.32, .68]) {
          const px = cx + cw * rx, py = cy + ch * .68, r = ch * .16;
          g.beginPath(); g.arc(px, py, r, 0, 7); g.stroke();
          g.beginPath(); g.moveTo(px, py); g.lineTo(px + Math.cos(spin) * r, py + Math.sin(spin) * r); g.stroke();
        }
        g.fillStyle = glow; g.font = font(h * .055, 700);
        g.fillText(game.score + ' cm', 10, h * .08);
      },
    };
    return game;
  },
};
