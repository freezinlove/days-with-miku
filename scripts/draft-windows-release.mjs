import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { cleanHead, receipt, packageInputs, verifyPackageFiles } from './release-source.mjs';
import { mirrorUrl } from '../desktop/updates.js';

// Only upload the four locally verified assets, never the entire build directory.
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('仅支持稳定版版本号');
const installer = `Days-with-Miku-Setup-${version}-x64.exe`;
const names = [installer, installer + '.blockmap', 'latest.yml', 'SHA256SUMS.txt'];
const files = names.map(name => join('release', name));
const checkMirror = process.argv.length === 3 && process.argv[2] === '--check-mirror';
const manifest = parse(readFileSync(files[2], 'utf8'));
if (manifest.version !== version || manifest.files?.length !== 1 || manifest.files[0].url !== installer)
  throw Error('更新清单与本地版本不匹配');
const contents = readFileSync(files[3], 'utf8');
if (!checkMirror) {
  const path = 'release/build.json';
  const saved = existsSync(path) && JSON.parse(readFileSync(path, 'utf8'));
  const head = cleanHead();
  if (!head || saved.commit !== head || saved.checksums !== receipt(head, contents).checksums)
    throw Error('安装包缺少当前提交的构建记录或校验清单不一致，请在干净的工作区重新运行 npm run pack:win。');
  verifyPackageFiles(join('release','win-unpacked','resources','app'),packageInputs().inputs);
}
const sums = contents.trim().split(/\r?\n/);
if (sums.length !== 3) throw Error('校验清单应包含三个文件');
for (const [i, file] of files.slice(0, 3).entries()) {
  const hash = createHash('sha256');
  const updateHash = i === 0 ? createHash('sha512') : undefined;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    updateHash?.update(chunk);
  }
  const expected = hash.digest('hex');
  if (!sums.includes(expected + '  ' + names[i])) throw Error('校验失败 ' + file);
  if (updateHash && (updateHash.digest('base64') !== manifest.files[0].sha512 || statSync(file).size !== manifest.files[0].size))
    throw Error('更新清单的 SHA-512 或大小与安装包不一致');
  if (checkMirror) {
    const url = new URL(names[i], mirrorUrl);
    if (i === 0) {
      const range = await fetch(url, { headers: { Range: 'bytes=0-63' }, signal: AbortSignal.timeout(15000) });
      await range.body?.cancel();
      if (range.status !== 206 || range.headers.get('content-range') !== 'bytes 0-63/' + manifest.files[0].size)
        throw Error('CNB 安装包未通过分段下载检查');
    }
    if (names[i] === 'latest.yml') url.searchParams.set('noCache', String(Date.now()));
    const response = await fetch(url);
    if (response.status !== 200) throw Error(`CNB 下载失败 ${names[i]} HTTP ${response.status}`);
    const remote = createHash('sha256');
    for await (const chunk of response.body) remote.update(chunk);
    if (remote.digest('hex') !== expected) throw Error('CNB 文件与本地构建不一致 ' + names[i]);
    console.log('CNB 匿名下载校验通过', names[i]);
  }
}

const tag = 'v' + version;
if (checkMirror) process.exit(0);
console.log(tag, ...files);
console.log('GitHub 正式发布后，在 CNB 的 stable 发行页手动上传以下文件，最后更新清单。', ...files.slice(0, 3));
if (process.argv.length === 3 && process.argv[2] === '--dry-run') process.exit(0);
if (process.argv.length !== 2) throw Error('仅支持 --dry-run 或 --check-mirror');
execFileSync('gh', ['release', 'create', tag, ...files, '--repo', 'freezinlove/days-with-miku',
  '--verify-tag', '--draft', '--generate-notes', '--title', 'Days with Miku ' + tag], { stdio: 'inherit' });
