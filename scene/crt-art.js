// Pixel art for the 384 × 288 CRT. All coordinates are in the display’s logical grid.
export const mint = '#9ecbc0',
  pink = '#d59ca6',
  ice = '#e3e9e7',
  white = '#e8e2d5',
  gold = '#dec185',
  dim = '#a6b1bd',
  lineColor = '#405062';

export function crtArt(c) {
  const { sin, cos, round: rr, floor: fl, max, abs, PI } = Math;
  const box = (x, y, w, h, col) => {
    c.fillStyle = col;
    c.fillRect(rr(x), rr(y), rr(w), rr(h));
  };
  function cut(x, y, w, h, r, col) {
    box(x + r, y, w - r * 2, h, col);
    box(x, y + r, w, h - r * 2, col);
    for (let i = 1; i < r; i++) box(x + r - i, y + i, w - (r - i) * 2, h - i * 2, col);
  }
  function circ(x, y, r, col) {
    for (let y1 = -r; y1 <= r; y1++) {
      const w = fl(Math.sqrt((r + 0.2) ** 2 - y1 * y1));
      box(x - w, y + y1, w * 2 + 1, 1, col);
    }
  }
  function rule(x, y, w, col = lineColor) {
    box(x, y, w, 1, col);
  }
  function star(x, y, s, col) {
    box(x - s, y, s * 2 + 1, 1, col);
    box(x, y - s, 1, 2 * s + 1, col);
    if (s >= 3) box(x - 1, y - 1, 3, 3, col);
  }
  function line(x1, y1, x2, y2, col, size = 1) {
    let n = max(abs(x1 - x2), abs(y1 - y2), 1);
    for (let k = 0; k <= n; k++) box(x1 + ((x2 - x1) * k) / n, y1 + ((y2 - y1) * k) / n, size, size, col);
  }
  function gradient(x, y, w, h, colors, step = 3) {
    let g = c.createLinearGradient(0, y, 0, y + h);
    colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
    c.fillStyle = g;
    c.fillRect(x, y, w, h);
    for (let yy = y + step; yy < y + h; yy += step) box(x, yy, w, 1, '#20194d0c');
  }
  const seed = (n) => () => (n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 4294967296;
  // Masks remain sharp at fractional CRT scales.
  const glyphs = {
    pad: [
      '..##########..',
      '.############.',
      '##############',
      '###.##########',
      '##...####.#.##',
      '###.##########',
      '######..######',
      '#####....#####',
      '###........###',
    ],
    music: [
      '....######',
      '....#....#',
      '....#....#',
      '....#....#',
      '....#..###',
      '..###.####',
      '.####..##.',
      '..##......',
    ],
    list: ['##.#######', '..........', '..........', '##.#######', '..........', '..........', '##.#######'],
    crown: [
      '.....#.....',
      '#...###...#',
      '##.#####.##',
      '###########',
      '.#########.',
      '.#########.',
      '...........',
      '.#########.',
    ],
    heart: ['.##..##.', '########', '########', '.######.', '..####..', '...##...'],
    left: ['...##', '..##.', '.##..', '##...', '.##..', '..##.', '...##'],
    right: ['##...', '.##..', '..##.', '...##', '..##.', '.##..', '##...'],
    play: ['##....', '####..', '######', '######', '####..', '##....'],
    pause: ['##..##', '##..##', '##..##', '##..##', '##..##', '##..##'],

    cup: [
      '..#######..',
      '###########',
      '#.#######.#',
      '###########',
      '..#######..',
      '...#####...',
      '.....#.....',
      '....###....',
      '...#####...',
    ],
  };
  function icon(key, x, y, col, s = 1) {
    const glyph = glyphs[key];
    glyph.forEach((row, j) =>
      [...row].forEach((v, i) => {
        if (v === '#') box(x + i * s, y + j * s, rr((i + 1) * s) - rr(i * s), rr((j + 1) * s) - rr(j * s), col);
      }),
    );
  }
  function city(x, y, w, h, r, back, front, accent) {
    for (let l = 0; l < 2; l++) {
      let xx = x;
      while (xx < x + w) {
        let ww = 4 + fl(r() * 12),
          hh = fl((0.1 + r() * 0.7) * (l ? 0.62 : 1) * h);
        let col = l ? front : back;
        box(xx, y - hh, ww, hh, col);
        if (r() > 0.62) {
          box(xx + 2, y - hh - 2, 3, 2, col);
          box(xx + 3, y - hh - 5, 1, 5, col);
        }
        for (let j = xx + 1; j < xx + ww - 1; j += 3)
          for (let k = y - hh + 2; k < y - 1; k += 4)
            if (r() > 0.64) box(j, k, 1 + (r() > 0.75), 2, r() > 0.5 ? accent : '#fff3c370');
        xx += ww + fl(r() * 2);
      }
    }
  }
  function clouds(x, y, r, col) {
    for (let i = 0; i < 13; i++) {
      let w = 4 + fl(r() * 17),
        u = x + fl(r() * 94),
        v = y + fl(r() * 24);
      box(u, v, w, 2, col);
      box(u + 3, v - 2, max(1, w - 6), 2, col);
      if (w > 10) box(u + 5, v - 3, w - 9, 1, col);
    }
  }
  function portrait(i, x, y, w, h, img) {
    const rnd = seed(111 + i);
    c.save();
    c.beginPath();
    c.rect(x, y, w, h);
    c.clip();
    c.translate(x, y);
    if (i === 0) {
      gradient(0, 0, w, h, ['#45358c', '#854aba', '#ff8799', '#feae7d']);
      for (let j = 0; j < 21; j++) rule(rnd() * w, 20 + rnd() * 44, rnd() * 18, '#ffa9a84a');
      circ(21, 53, 19, '#ffa489');
      circ(21, 53, 16, '#ffda89');
      for (let j = 0; j < 4; j++) rule(4, 54 + 4 * j, 35, '#ff9583');
      city(0, h, w, 39, rnd, '#73439b', '#372f6a', '#ffaacc');
      for (let j = 0; j < 14; j++) star(rnd() * w, rnd() * 34, 1 + fl(rnd() * 2), rnd() > 0.6 ? gold : '#b99cf5');
    } else if (i === 1) {
      gradient(0, 0, w, h, ['#3365cd', '#42bdef', '#85e5ff', '#f9ddbe']);
      circ(82, 13, 16, '#9debff');
      circ(82, 13, 13, '#fff3b9');
      clouds(-15, 12, rnd, '#dcf7ff');
      clouds(-10, 38, rnd, '#cef1ff');
      clouds(-8, 47, rnd, '#fff6e7');
      city(0, h, w, 18, rnd, '#beacf0', '#7579c6', '#ffdeb9');
      for (let j = 0; j < 10; j++) line(-3, rnd() * 58, 17, 1 + rnd() * 58, '#c2edff3e');
    } else if (i === 4) {
      // Moonlit theatre and piano keys frame the fighter's transparent portrait.
      gradient(0, 0, w, h, ['#21154f', '#523384', '#b25791', '#fb9578']);
      circ(68, 39, 32, '#eea8a0');
      circ(68, 38, 31, '#ffe89d');
      for (let n = 0; n < 21; n++) {
        const u = 4 + rnd() * (w - 8), v = 4 + rnd() * 54;
        if (u < 38 || v < 9) star(u, v, n % 5 ? 1 : 2, n % 2 ? gold : mint);
      }
      box(0,h-14,w,14,'#221a41');
      for (let n=0; n<14; n++) {
        box(n*8,h-12,7,12,'#edd1d4');
        if (![2,6].includes(n%7)) box(n*8+6,h-12,4,7,'#2f2453');
      }
    } else if (i === 3) {
      gradient(0, 0, w, h, ['#704cc1', '#fa7990', '#ffbd66', '#ffe59c']);
      circ(85, 38, 17, '#ffbf86');
      circ(85, 38, 14, '#fff4b2');
      clouds(-8, 21, rnd, '#ffe4b780');
      city(0, h, w, 45, rnd, '#b55d84', '#432e67', '#ffde9d');
      for (let x = 0; x < w; x++) {
        const y = 82 - rr((x - 34) ** 2 / 170);
        box(x, y - 2, 1, 6, '#37437e');
        box(x, y - 1, 1, 2, '#55fce2');
        box(x, y, 1, 1, '#f5ffdf');
      }
      star(13, 25, 2, '#fffbd6');
      star(96, 54, 2, '#fffbd6');
    } else {
      gradient(0, 0, w, h, ['#281769', '#6635b7', '#f555a4', '#fb9972']);
      for (let j = 0; j < 2; j++) {
        const xx = j ? w - 11 : 11;
        for (let n = 0; n < 55; n++) {
          let ox = xx + (j ? -1 : 1) * n * 0.31;
          box(ox - n * 0.23, n, 2 + n * 0.46, 1, j ? '#74ffff54' : '#ffbbc170');
        }
        box(xx - 4, 0, 9, 4, '#fff9b8');
      }
      for (let n = 0; n < w; n += 4) box(n, h - 5 - rnd() * 18, 3, 25, '#523979');
      for (let j = 0; j < 12; j++) star(rnd() * w, 5 + rnd() * 48, fl(rnd() * 3), j % 2 ? white : '#f385ff');
    }
    const width = [78, 96, 89, 92, 96][i],
      height = img?.naturalWidth ? rr((img.height * width) / img.width) : 0;
    c.imageSmoothingEnabled = false;
    if (height) c.drawImage(img, rr(w / 2 - width / 2), [7, 4, 7, 2, 2][i], width, height);
    if (i === 0) {
      icon('music', 8, 12, gold);
      star(w - 11, 31, 3, white);
      icon('music', w - 16, 51, mint);
    }
    if (i === 1) {
      star(13, 19, 3, white);
      star(w - 11, 54, 2, white);
      star(20, 32, 1, white);
    }
    if (i === 2) {
      icon('heart', 10, 22, '#ff9dc6');
      star(88, 36, 3, gold);
      for (let j = 0; j < 12; j++) {
        let xx = j * 9;
        line(xx, h, xx + (j % 2 ? 2 : -2), h - 7 - rnd() * 7, [mint, pink, gold][j % 3], 2);
      }
    }
    c.restore();
  }

  // Simplified, limited-palette jacket, shared between the desk shot and playlist.
  const covers = [
    ['#465c69', '#818995', '#b1988d', '#596575', '#374b58'],
    ['#414d66', '#797991', '#b4938f', '#5d5b74', '#373c54'],
    ['#485d71', '#798899', '#b9a59b', '#616e7e', '#394c5a'],
    ['#554e68', '#847886', '#ba9a8f', '#6b6075', '#433e54'],
    ['#405767', '#6b818b', '#a49992', '#546a73', '#344853'],
  ];
  function sleeve(x, y, n, track) {
    const [sky, mid, edge, ridge, city] = covers[track % covers.length];
    const silhouette = '#222c3d',
      moon = '#e3d4af';
    c.save();
    c.translate(x, y);
    c.scale(n / 64, n / 64);
    c.beginPath();
    c.rect(0, 0, 64, 64);
    c.clip();
    const skyfill = c.createLinearGradient(0, 0, 0, 39);
    skyfill.addColorStop(0, sky);
    skyfill.addColorStop(0.64, mid);
    skyfill.addColorStop(1, edge);
    box(0, 0, 64, 39, skyfill);
    // Broad shapes only, legible through the glass at the main camera's resolution.
    circ(43, 16, 10, '#ded6bb16');
    circ(43, 16, 8, moon);
    rule(30, 20, 10, '#cbb9a7');
    rule(47, 13, 10, '#ded4b891');
    for (const [xx, yy] of [
      [10, 14],
      [21, 8],
      [31, 17],
      [53, 6],
      [57, 25],
    ])
      box(xx, yy, 1, 1, '#c5c3bd');
    star(16, 20, 1, '#cec4b9');
    for (let xx = 0; xx < 64; xx++) {
      const h = rr(3 + sin(xx * 0.14 + 1) * 2 + cos(xx * 0.36));
      box(xx, 38 - h, 2, h + 1, ridge);
    }
    const blocks = [
      [0, 7, 8],
      [6, 4, 5],
      [10, 5, 11],
      [15, 5, 8],
      [19, 7, 15],
      [26, 4, 10],
      [29, 7, 6],
      [35, 4, 4],
      [50, 6, 6],
      [55, 3, 10],
      [58, 6, 13],
    ];
    for (const [x, w, h] of blocks) box(x, 39 - h, w, h, city);
    box(21, 22, 3, 2, city);
    box(22, 19, 1, 4, city);
    for (const [xx, yy] of [
      [2, 35],
      [11, 32],
      [21, 26],
      [23, 29],
      [21, 29],
      [23, 34],
      [16, 34],
      [32, 36],
      [52, 35],
      [60, 31],
    ])
      box(xx, yy, 1, 1, '#cbb8a1');
    box(0, 39, 64, 12, ridge);
    rule(0, 39, 64, '#303747');
    for (const [xx, yy, w] of [
      [38, 40, 11],
      [41, 41, 5],
      [35, 43, 12],
      [40, 45, 5],
      [9, 41, 10],
      [18, 43, 6],
      [49, 42, 10],
      [27, 46, 8],
    ])
      rule(xx, yy, w, xx > 34 ? '#bc9e8f' : '#777888');
    box(0, 47, 64, 17, silhouette);
    rule(0, 46, 64, silhouette);
    // One small cat on the riverbank.
    box(11, 41, 5, 5, silhouette);
    box(11, 39, 1, 3, silhouette);
    box(15, 39, 1, 3, silhouette);
    box(10, 44, 7, 3, silhouette);
    rule(16, 45, 5, silhouette);
    box(20, 43, 1, 3, silhouette);
    c.restore();
    box(x, y + n * 0.767, n, n * 0.233, '#20293b');
    c.strokeStyle = '#ccd3d333';
    c.lineWidth = 1;
    c.strokeRect(x + 0.5, y + 0.5, n - 1, n - 1);
  }
  function record(x, y, r, time) {
    c.save();
    c.translate(x, y);
    circ(0, 0, r + 1, '#687789');
    circ(0, 0, r, '#121b29');
    const a = time * 0.62;
    const glint = c.createConicGradient(0.2 + 0.075 * sin(a), 0, 0);
    for (let s = 0; s < 2; s++)
      for (let [k, color] of [
        [0, '#1a2131'],
        [0.07, '#414d5b'],
        [0.13, '#222a3b'],
        [0.26, '#101827'],
        [0.4, '#303b4b'],
        [0.5, '#1a2131'],
      ])
        glint.addColorStop(0.5 * s + k, color);
    circ(0, 0, r - 2, glint);
    for (let i = 0; i < 7; i++) {
      c.beginPath();
      c.arc(0, 0, r - 5 - i * 5, 0, 2 * PI);
      c.lineWidth = 1.2;
      c.strokeStyle = '#7c869360';
      c.stroke();
    }
    c.beginPath();
    c.arc(0, 0, r - 7, a, a + 0.3);
    c.lineWidth = 1.3;
    c.strokeStyle = '#a6b3b194';
    c.stroke();
    c.restore();
  }
  return { box, cut, rule, star, gradient, icon, portrait, sleeve, record };
}
