import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { Arch, build, Platform } from 'electron-builder';
import { sceneAssets } from './scene-assets.mjs';

const check = process.argv.includes('--check');
const release = process.argv.includes('--release');
if (!check && (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch))) {
  throw Error('请在目标架构的 Mac 上安装依赖并打包');
}
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('仅支持稳定版版本号');
if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== 'v' + version) throw Error('标签与版本号不一致');

// Only ship the locked scene, tracked music and current backend modules.
const bundle = basename(await sceneAssets());
const assets = JSON.parse(readFileSync('scene-assets.lock.json', 'utf8')).files;
const inputs = execFileSync('git', ['ls-files', '-z', '--', 'desktop/*.js', 'web', 'scene', 'music', 'vendor/hermes-skills'], { encoding: 'utf8' })
  .split('\0').filter(Boolean);
const compiled = readdirSync('src', { recursive: true }).filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts'))
  .map(name => 'dist/' + name.replaceAll('\\', '/').replace(/\.ts$/, '.js'));
const files = [
  ...inputs, ...compiled, 'desktop/preload.cjs', 'desktop/miku.png',
  'personas/miku.md', 'shared/stickers.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md',
  'scene-assets.lock.json', ...Object.keys(assets).map(name => 'scene-assets/' + bundle + '/' + name),
];
const addons = 'node_modules/three/examples/jsm';
const filter = ['loaders/GLTFLoader.js', 'utils/BufferGeometryUtils.js'];
for (const name of [...files, ...filter.map(name => addons + '/' + name)]) {
  if (!existsSync(name)) throw Error('缺少发行文件：' + name);
}

if (check) {
  console.log('macOS 清单检查通过，共 %d 个项目文件，其中 %d 个场景资源已校验。', files.length, Object.keys(assets).length);
} else {
  if (release && !process.env.APPLE_KEYCHAIN_PROFILE) throw Error('正式打包需要配置 APPLE_KEYCHAIN_PROFILE 用于 Apple 公证');
  await build({
    targets: Platform.MAC.createTarget(['dmg', 'zip'], Arch[process.arch]),
    publish: 'never',
    config: {
      appId: 'com.freezinlove.days-with-miku',
      directories: { output: release ? 'release' : 'release/local' },
      electronDist: resolve('node_modules/electron/dist'),
      asar: false, npmRebuild: false, files,
      extraResources: [{ from: addons, to: 'app/' + addons, filter }],
      forceCodeSigning: release,
      mac: {
        icon: 'desktop/miku.png',
        category: 'public.app-category.productivity',
        artifactName: 'Days-with-Miku-${version}-${arch}.${ext}',
        ...(release ? { type: 'distribution' } : { identity: '-', notarize: false }),
      },
    },
  });
}
