import { petMotion } from '../director/pet.js';
import { keyboard } from './keyboard.js';
import { drawPet } from './desk.js';
import { patStars } from './stars.js';

const frameMs = 1000 / 60;

// One render on wake, then only while a spring, key light or touch needs it.
export function petPlayer(canvas, onDraw) {
  const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const motion = petMotion(keyboard,reduced);
  const stars=patStars(canvas);
  const c = canvas.getContext('2d',{willReadFrequently:!!onDraw});
  let frame, nextPaint=0, renderedWidth=0;
  function draw(timestamp) {
    frame = undefined;
    // Keep the first response immediate after idle. On high refresh panels
    // carry the frame remainder forward to avoid drifting below 60 Hz.
    if (timestamp+.5 < nextPaint) return wake();
    if (timestamp-nextPaint >= frameMs) nextPaint=timestamp;
    nextPaint+=frameMs;
    const now=performance.now();
    const active = motion.step(now);
    drawPet(c, motion.pose);
    onDraw?.(c);
    if (stars.draw(now,motion.pose) || active) wake();
  }
  function wake() { frame ??= requestAnimationFrame(draw); }
  function resize() {
    const width = Math.round(canvas.clientWidth * devicePixelRatio);
    const height = Math.round(width * 748 / 1054);
    if (!width || width===renderedWidth) return;
    renderedWidth=width;
    canvas.width=width;
    canvas.height = height;
    if (frame !== undefined) cancelAnimationFrame(frame);
    nextPaint=0;
    draw(performance.now());
  }
  canvas.style.aspectRatio = '1054 / 748';
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  window.addEventListener('resize',resize);
  resize();
  return {
    input(data) { motion.input(data,performance.now()); wake(); },
    touch() {
      const now=performance.now();
      motion.touch(now);
      if (!reduced) stars.burst(now);
      wake();
    },
    clearStars:stars.clear,
    dispose() {
      stars.clear();
      observer.disconnect();
      window.removeEventListener('resize',resize);
      if (frame !== undefined) cancelAnimationFrame(frame);
    },
  };
}
