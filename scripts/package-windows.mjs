import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { build, Platform, Arch } from 'electron-builder';
import { buildBlockMap } from 'app-builder-lib/out/targets/blockmap/blockmap.js';
import ts from 'typescript';
import { parse, stringify } from 'yaml';
import { cleanHead, receipt, packageInputs, verifyPackageFiles } from './release-source.mjs';
import { sceneAssets } from './scene-assets.mjs';

if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('需要 Windows x64 构建环境');
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('仅支持稳定版版本号');
const unpacked = process.argv.includes('--dir');
const {commit,inputs} = packageInputs({development:unpacked});
const output = unpacked ? '.build-cache/windows-preview' : 'release';
const bundle = basename(await sceneAssets());
const cache = resolve('.build-cache');
mkdirSync(cache, { recursive: true });
const python = 'python-3.13.12-embed-amd64.zip';
const archive = join(cache, python);
if (!existsSync(archive)) execFileSync('curl.exe', ['-q', '-fsSL', '--retry', '3', '--proto', '=https', '--proto-redir', '=https',
  'https://www.python.org/ftp/python/3.13.12/' + python, '-o', archive]);
if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== '76f238f606250c87c6beac75dccd35ee99070a13490555936abb6cb64ecce3d0')
  throw Error('Python 校验失败，请删除缓存的 ' + python + ' 后重试。');
const runtime = mkdtempSync(join(cache, 'python-'));
execFileSync('tar.exe', ['-xf', archive, '-C', runtime]);
const assets = JSON.parse(readFileSync('scene-assets.lock.json', 'utf8')).files;
const compiled = readdirSync('src', { recursive: true }).filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts'))
  .map(name => 'dist/' + name.replaceAll('\\', '/').replace(/\.ts$/, '.js'));
for (const name of [...compiled, ...inputs]) if (!existsSync(name)) throw Error('缺少发行文件：' + name);

// Keep the browser entries in sync with web/index.html and web/ui/results.js.
// Follow the CDN's hashed chunks, including lazy subtitle and locale imports.
const player = new Set(['video-neutral.js', 'audio-neutral.js', 'locales/zh-CN.js']);
for (const file of player) {
  const code = readFileSync(join('node_modules/@videojs/cdn', file), 'utf8');
  for (const { fileName } of ts.preProcessFile(code, true, true).importedFiles) {
    const chunk = posix.join(posix.dirname(file), fileName);
    if (!fileName.startsWith('.') || chunk.startsWith('../')) throw Error('播放器依赖超出包目录：' + fileName);
    player.add(chunk);
  }
}
const fonts = ['400.css', '500.css'].flatMap(css => {
  const style = readFileSync(join('node_modules/@fontsource/noto-sans-sc', css), 'utf8');
  const files = Array.from(style.matchAll(/url\(\.\/(files\/[\w-]+\.woff2?)\)/g), match => match[1]);
  if (!files.length || files.length !== style.match(/url\(/g)?.length) throw Error('字体引用格式已变化：' + css);
  return [css, ...files];
});
const webModules = [
  ['katex','dist/katex.mjs','dist/katex.min.css','dist/fonts/*.woff2'],
  ['@fontsource/noto-sans-sc', ...fonts],
  ['@highlightjs/cdn-assets', 'es/highlight.min.js'],
  ['@videojs/cdn', ...player],
];
if (!unpacked) await import('./build-installer-ui.mjs');
await build({
  targets: Platform.WINDOWS.createTarget([unpacked ? 'dir' : 'nsis'], Arch.x64),
  publish: 'never',
  config: {
    appId: 'freezinlove.DaysWithMiku',
    directories: { output },
    // Electron 45 installs its binary lazily on a fresh machine.
    electronDist: dirname((await import('electron')).default),
    asar: false, npmRebuild: false,
    files: ['desktop/*.js', 'desktop/preload.cjs', 'desktop/pet-preload.cjs', 'desktop/web-observer.cjs', 'desktop/pet-input.py',
      '!node_modules/**/*.{js.map,mjs.map,cjs.map,d.ts.map,d.mts.map,d.cts.map,d.mts,d.cts}',
      '!node_modules/pi-web-access-legacy/**/*',
      '!node_modules/NeteaseCloudMusicApi/public/**/*',
      ...webModules.map(([name]) => '!node_modules/' + name + '/**/*'),
      'desktop/miku.ico', ...compiled, ...inputs,
      'web/app/attention.js', 'web/director/pet.js', 'web/pet/*.js', 'web/pet/index.html', 'web/pet/pet.css', 'web/pet/keys.json',
      'personas/miku.md', 'personas/miku-background.md', 'shared/stickers.json', 'shared/pi-legacy-models.json', 'scripts/shell-job.py',
      'LICENSE', 'THIRD_PARTY_NOTICES.md', 'scene-assets.lock.json', ...Object.keys(assets).map(name => 'scene-assets/' + bundle + '/' + name)],
    extraResources: [
      { from: runtime, to: 'python' },
      { from: 'node_modules/pi-web-access-legacy', to: 'app/node_modules/pi-web-access-legacy',
        filter: ['dist/index.js', 'package.json', 'LICENSE', 'CHANGELOG.md'] },
      ...webModules.map(([name, ...files]) => ({
        from: 'node_modules/' + name, to: 'app/node_modules/' + name, filter: [...files, 'LICENSE', 'package.json'],
      })),
      { from: 'node_modules/three/examples/jsm', to: 'app/node_modules/three/examples/jsm',
        filter: ['loaders/GLTFLoader.js', 'utils/BufferGeometryUtils.js'] },
    ],
    win: { icon: 'desktop/miku.ico', target: 'nsis', artifactName: 'Days-with-Miku-Setup-${version}-${arch}.${ext}' },
    nsis: {
      // The ZIP extractor writes directly to INSTDIR. Builder's integrated blockmap forces 7z.
      useZip: true, differentialPackage: false,
      // NSIS writes these files with Unicode names. nsisunz misreads UTF-8 ZIP entries.
      preCompressedFileExtensions: ['.mp3'],
      oneClick: false, perMachine: false, allowElevation: false, allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true, createStartMenuShortcut: true, deleteAppDataOnUninstall: false,
      include: 'scripts/windows-installer.nsh', installerLanguages: ['zh_CN', 'en_US'],
    },
    publish: [{ provider: 'github', owner: 'freezinlove', repo: 'days-with-miku' }],
  },
});
verifyPackageFiles(join(output,'win-unpacked','resources','app'),inputs);
if (!unpacked) {
  const file = 'Days-with-Miku-Setup-' + version + '-x64.exe';
  const path = join('release', file);
  const blockmap = await buildBlockMap(path, 'gzip', path + '.blockmap');
  const manifest = parse(readFileSync('release/latest.yml', 'utf8'));
  if (manifest.version !== version || manifest.files.length !== 1 || manifest.files[0].url !== file)
    throw Error('安装包与发布清单不一致');
  manifest.files[0].size = blockmap.size;
  writeFileSync('release/latest.yml', stringify(manifest));
  const checks = [];
  for (const name of [file, file + '.blockmap', 'latest.yml']) {
    const sha256 = createHash('sha256'), sha512 = createHash('sha512');
    for await (const chunk of createReadStream(join('release', name))) { sha256.update(chunk); sha512.update(chunk); }
    if (name === file && sha512.digest('base64') !== manifest.files[0].sha512) throw Error('安装包校验失败');
    checks.push(sha256.digest('hex') + '  ' + name);
  }
  const sums = checks.join('\n') + '\n';
  writeFileSync('release/SHA256SUMS.txt', sums);
  if (!commit || commit !== cleanHead()) throw Error('构建期间源码发生变化，请从干净的提交重新构建。');
  writeFileSync('release/build.json', JSON.stringify(receipt(commit, sums)));
}
