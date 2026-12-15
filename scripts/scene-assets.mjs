import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
export async function sceneAssets({ checkSources = false } = {}) {
  const lock = JSON.parse(await readFile(join(root, 'scene-assets.lock.json'), 'utf8'));
  if (lock.format !== 2 || !/^[a-f0-9]{64}$/.test(lock.bundle)) throw Error('Invalid scene asset lock');
  const directory = join(root, 'scene-assets', lock.bundle);
  const entries = Object.entries(lock.files);
  const sorted = Object.fromEntries(entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  if (createHash('sha256').update(JSON.stringify(sorted)).digest('hex') !== lock.bundle) {
    throw Error('场景包编号与文件清单不符');
  }
  for (const required of ['lighting/daylight-exterior.json', 'materials.json', 'transitions.json', 'performer.glb',
    'greeting-cloth.png', ...['daylight','dusk','night-cel'].flatMap(period =>
      ['room.json','desk-surfaces.glb','keyboard-bare.webp'].map(name => 'lighting/' + period + '/' + name)),
    'phone.glb', 'performance.json', 'touches.json', 'radio.json', 'fufu-idle.glb', 'message-bubble.glb']) {
    if (!Object.hasOwn(lock.files, required)) throw Error('Missing scene asset in lock: ' + required);
  }
  for (const [name, expected] of entries) {
    const path = resolve(directory, name);
    if (!path.startsWith(directory + sep)) throw Error('Invalid asset path: ' + name);
    let bytes;
    try { bytes = await readFile(path); }
    catch (cause) { throw Error('缺少场景资源 ' + name + '。请按 README 还原固定版本资产包或从美术源文件构建。', {cause}); }
    if (createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw Error('场景资源版本与锁文件不符：' + name);
    }
  }
  if (checkSources) {
    for (const [name, expected] of Object.entries(lock.sources)) {
      const bytes = await readFile(join(root, name));
      const source = /\.(?:py|json)$/.test(name) ? bytes.toString('utf8').replaceAll('\r\n', '\n') : bytes;
      if (createHash('sha256').update(source).digest('hex') !== expected) {
        throw Error('制作源已更新：' + name + '。请重新构建场景资产。');
      }
    }
  }
  return directory;
}

