import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

// Only upload the four locally verified assets, never the entire build directory.
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('仅支持稳定版版本号');
const installer = `Days-with-Miku-Setup-${version}-x64.exe`;
const names = [installer, installer + '.blockmap', 'latest.yml', 'SHA256SUMS.txt'];
const files = names.map(name => join('release', name));
const manifest = parse(readFileSync(files[2], 'utf8'));
if (manifest.version !== version || manifest.files?.length !== 1 || manifest.files[0].url !== installer)
  throw Error('更新清单与本地版本不匹配');
const sums = readFileSync(files[3], 'utf8').trim().split(/\r?\n/);
if (sums.length !== 3) throw Error('校验清单应包含三个文件');
for (const [i, file] of files.slice(0, 3).entries()) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (!sums.includes(hash.digest('hex') + '  ' + names[i])) throw Error('校验失败 ' + file);
}

const tag = 'v' + version;
console.log(tag, ...files);
if (process.argv.length === 3 && process.argv[2] === '--dry-run') process.exit(0);
if (process.argv.length !== 2) throw Error('仅支持 --dry-run');
execFileSync('gh', ['release', 'create', tag, ...files, '--repo', 'freezinlove/days-with-miku',
  '--verify-tag', '--draft', '--generate-notes', '--title', 'Days with Miku ' + tag], { stdio: 'inherit' });
