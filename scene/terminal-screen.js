import * as T from 'three';

// Her desk monitor, drawn live. Two commands: show these terminal lines (her real steps, typed
// out in arrival order) or switch to the screensaver. What to show is decided by the director.
const width = 1280, height = 720, header = 36, bottom = height - 6;
const fontSize = 18, lineHeight = 24, prompt = 'PS C:\\miku> ';
const typeMs = 28, holdMs = 450, frameMs = 100;
const verbColor = { write: '#f9f1a5', edit: '#f9f1a5', bash: '#69b6cc', powershell: '#69b6cc', web_search: '#82be76', fetch_content: '#82be76' };

export function createTerminalScreen(geometry, capabilities) {
  const canvas = document.createElement('canvas');
  // The main camera views the screen at a grazing angle: half the columns, prefiltered.
  canvas.width = width / 2; canvas.height = height;
  const g = canvas.getContext('2d');
  g.scale(.5, 1);
  const font = fontSize + 'px "Cascadia Mono", Consolas, "Noto Sans SC", monospace';
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = Math.min(8, capabilities.getMaxAnisotropy());
  const material = new T.ShaderMaterial({
    side: T.DoubleSide, uniforms: { screen: { value: texture } },
    vertexShader: `varying vec2 screenUv;
      void main() { screenUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: `varying vec2 screenUv;
      uniform sampler2D screen;
      void main() {
        vec3 ink = texture2D(screen, screenUv).rgb;
        // The glass picks up the room's cool ambient even over the terminal's black.
        gl_FragColor = vec4(ink * 0.84 + vec3(0.006, 0.009, 0.014), 1.);
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new T.Mesh(geometry, material);
  mesh.name = 'Terminal display';

  let mode = 'saver', shown = [], typing = null, pending = [], known = new Set(), time = 0, drawnAt = -Infinity;
  const rows = Math.floor((bottom - header) / lineHeight) - 1;

  function chrome() {
    g.fillStyle = '#0c0c0c'; g.fillRect(0, 0, width, height);
    g.fillStyle = '#202020'; g.fillRect(0, 0, width, header);
    g.fillStyle = '#0c0c0c'; g.fillRect(8, 6, 185, 30);
    g.font = '12px "Segoe UI", sans-serif';
    g.fillStyle = '#225da3'; g.fillRect(20, 14, 18, 14);
    g.fillStyle = '#ececec'; g.fillText('>_', 21, 25); g.fillText('PowerShell', 48, 25);
  }
  function line(text, y, typed = text.length) {
    g.font = font;
    let x = 9;
    g.fillStyle = '#cccccc'; g.fillText(prompt, x, y); x += g.measureText(prompt).width;
    const visible = text.slice(0, typed), space = visible.indexOf(' ');
    const verb = space < 0 ? visible : visible.slice(0, space);
    g.fillStyle = verbColor[verb] || '#f9f1a5'; g.fillText(verb, x, y); x += g.measureText(verb).width;
    g.fillStyle = '#aaaaaa'; g.fillText(space < 0 ? '' : visible.slice(space), x, y);
    return x + g.measureText(space < 0 ? '' : visible.slice(space)).width;
  }
  function terminal() {
    chrome();
    const all = [...shown, ...(typing ? [typing.text] : [])].slice(-rows);
    let y = bottom - lineHeight * (all.length + (typing ? 0 : 1)) + fontSize - 4;
    let cursorX = 9;
    all.forEach((text, i) => {
      const last = typing && i === all.length - 1;
      cursorX = line(text, y, last ? typing.typed : text.length);
      y += lineHeight;
    });
    if (!typing) { g.font = font; g.fillStyle = '#cccccc'; g.fillText(prompt, 9, y); cursorX = 9 + g.measureText(prompt).width; y += lineHeight; }
    if (time % 1100 < 550) { g.fillStyle = '#c9c9c9'; g.fillRect(cursorX + 1, y - lineHeight - fontSize + 6, 2, fontSize + 2); }
  }
  // A slow drifting clock over faint stars: plainly moving from across the room, nothing to read.
  const stars = Array.from({ length: 60 }, (_, i) => ({ x: (i * 977) % width, y: (i * 613) % height, s: 1 + (i % 3) }));
  function saver() {
    g.fillStyle = '#05070b'; g.fillRect(0, 0, width, height);
    const t = time / 1000;
    for (const star of stars) {
      g.globalAlpha = .25 + .2 * Math.sin(t * .7 + star.x);
      g.fillStyle = '#8fb8c8';
      g.fillRect((star.x + t * 6 * star.s) % width, star.y, star.s * 2, star.s * 2);
    }
    g.globalAlpha = 1;
    const now = new Date(), text = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    g.font = '500 120px "Cascadia Mono", Consolas, monospace';
    const w = g.measureText(text).width, rangeX = width - w - 80, rangeY = height - 200;
    const bounce = (v, range) => { const p = v % (2 * range); return p < range ? p : 2 * range - p; };
    g.fillStyle = '#39c5bb';
    g.fillText(text, 40 + bounce(t * 22, rangeX), 160 + bounce(t * 14, rangeY));
  }
  function draw() {
    (mode === 'terminal' ? terminal : saver)();
    texture.needsUpdate = true;
  }
  draw();

  return {
    mesh,
    /** Steps as [{ key, text }]; new keys are typed out after what is already on screen. */
    lines(list) {
      mode = 'terminal';
      for (const { key, text } of list) if (!known.has(key)) { known.add(key); pending.push(text); }
      if (known.size > 400) known = new Set([...known].slice(-200));
    },
    saver() { mode = 'saver'; shown = []; pending = []; typing = null; },
    advance(milliseconds) {
      time += milliseconds;
      if (mode === 'terminal') {
        if (!typing && pending.length) typing = { text: pending.shift(), typed: 0, since: time };
        if (typing) {
          typing.typed = Math.min(typing.text.length, Math.floor((time - typing.since) / typeMs));
          if (typing.typed === typing.text.length && time - typing.since > typing.text.length * typeMs + holdMs) {
            shown.push(typing.text); shown = shown.slice(-rows); typing = null;
          }
        }
      }
      if (time - drawnAt >= frameMs) { drawnAt = time; draw(); }
    },
  };
}
