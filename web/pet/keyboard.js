// One ordered list of [DOM code, PC scan position] for the desk and native helper.
import keys from './keys.json' with { type: 'json' };

export const slotFor = code => keys.findIndex(([name]) => name === code);
export const edge = x => 353 + x * .1754;

const labels = { Space:'', ControlLeft:'Ctrl', ShiftLeft:'Shift', Tab:'Tab' };
const pitch = 19.5, rowPitch = 30, height = 24;
export const keyboard = [];

// Lay out the keys on the original desk plane before projecting them.
/** @returns {[number, number]} */
function project(u,v) {
  const depth = 1 - u/1180 - v/1000;
  return [8 + (u-.969*v)/depth, 8 + (360-u*153/1180+.027*v)/depth];
}

function row(index, offset, spans) {
  const v = 32 + index * rowPitch + height / 2;
  let u = offset;
  for (const span of spans) {
    const slot = keyboard.length, [code] = keys[slot];
    const width = span * pitch - 3.5;
    const center = 380 + u * pitch + width / 2;
    const [l,t] = project(center-width/2,v), [r,b] = project(center+width/2,v);
    const [a,c] = project(center,v-height/2), [d,e] = project(center,v+height/2);
    // Center wide caps between their projected ends, especially the spacebar.
    const x = (l+r)/2, y = (t+b)/2;
    // Both axes face Fufu. Use the same vectors for drawing and hit testing.
    keyboard.push({slot, code, label:labels[code] ?? code.at(-1), x, y, span,
      shape:[l-r,t-b,a-d,c-e]});
    u += span;
  }
}

row(0, 0, [4, 2]);
row(1, 0, [1, 1, 1, 1, 2]);
row(2, 0, [1, 1, 1, 1, 2]);
row(3, .5, [1, 1, 1, 1, 1]);
