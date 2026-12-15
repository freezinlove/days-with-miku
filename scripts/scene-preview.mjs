import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sceneAssets } from './scene-assets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const approved = await sceneAssets();
// A local lighting export takes precedence and only falls back to the base bundle.
function lighting(prefix, override, preset) {
  return override ? [prefix, override, approved]
    : [prefix, resolve(approved, 'lighting', preset), resolve(approved, 'lighting/shared'), approved];
}
const mounts = [
  lighting('/night-assets/', process.env.MIKU_NIGHT_ASSETS, 'night-cel'),
  lighting('/day-assets/', process.env.MIKU_DAYLIGHT_ASSETS, 'daylight'),
  lighting('/dusk-assets/', process.env.MIKU_DUSK_ASSETS, 'dusk'),
  ['/assets/', approved],
  ['/three/', 'node_modules/three/build'],
  ['/addons/', 'node_modules/three/examples/jsm'],
  ['/', 'scene'],
];
const types = { '.js': 'text/javascript', '.html': 'text/html; charset=utf-8',
  '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.glb': 'model/gltf-binary',
  '.webp':'image/webp' };
const port = Number(process.env.MIKU_SCENE_PORT || 4317);

createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    const path = decodeURIComponent(url.pathname);
    const [prefix, ...directories] = mounts.find(([start]) => path.startsWith(start));
    const relative = path.slice(prefix.length) || 'index.html';
    let file, info;
    for (const dir of directories) {
      const base = resolve(root, dir);
      file = resolve(base, relative);
      if (!file.startsWith(base + sep) || !['GET', 'HEAD'].includes(request.method)) {
        response.writeHead(403).end(); return;
      }
      try {
        info = await stat(file);
        break;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    if (!info?.isFile() || !types[extname(file)]) { response.writeHead(404).end(); return; }
    const headers = { 'Content-Type': types[extname(file)], 'Content-Length': info.size,
      'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    response.writeHead(200, headers);
    if (request.method === 'HEAD') response.end();
    else createReadStream(file).on('error', () => response.destroy()).pipe(response);
  } catch { response.writeHead(404).end(); }
}).listen(port, '127.0.0.1', () => console.log('Days with Miku  http://127.0.0.1:' + port));

