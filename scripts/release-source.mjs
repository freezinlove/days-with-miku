import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import ts from 'typescript';

// Local build receipt only. The four public assets keep their existing format.
export function cleanHead(dir='.') {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', cwd:dir }).trim();
  return git('status', '--porcelain') ? null : git('rev-parse', 'HEAD');
}

export function receipt(commit, sums) {
  return { commit, checksums: createHash('sha256').update(sums).digest('hex') };
}

export function packageInputs({development=false,dir='.'}={}) {
  const read = path=>readFileSync(join(dir,path),'utf8');
  const manifest = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  const root = lock.packages[''];
  if (manifest.version!==lock.version || manifest.version!==root.version ||
      !['dependencies','devDependencies'].every(field=>isDeepStrictEqual(manifest[field],root[field])))
    throw Error('package.json 与锁文件的版本或依赖不一致。');
  const tracked = new Set(execFileSync('git',['ls-files','-z','--','web','scene','music','vendor/hermes-skills'],
    {encoding:'utf8',cwd:dir}).split('\0').filter(Boolean));
  // In a development build include only referenced new modules, never sweep
  // unknown working files into an installer.
  const clean = cleanHead(dir);
  const inputs = new Set(tracked);
  for (const file of inputs) {
    if (!existsSync(join(dir,file))) throw Error('缺少发行文件：'+file);
    if (!/^(web|scene)\/.+\.(?:js|html)$/.test(file)) continue;
    const code = read(file);
    const imports = file.endsWith('.html') ? Array.from(code.matchAll(/(?:src|href)="([^"/][^"]*\.(?:js|css))"/g),m=>'./'+m[1])
      : ts.preProcessFile(code,true,true).importedFiles.map(item=>item.fileName);
    for (const path of imports) {
      if (!path.startsWith('.')) continue;
      const child = posix.join(posix.dirname(file),path);
      if (!/^(web|scene)\//.test(child) || inputs.has(child)) continue;
      if (!development || !/\.(js|css|json)$/.test(child) || !existsSync(join(dir,child)))
        throw Error(file+' 引用了未纳入打包清单的文件：'+child);
      inputs.add(child);
    }
  }
  if (!development && !clean) throw Error('正式构建需要干净的工作区，请先提交全部发行源码。');
  return {inputs:[...inputs],commit:clean};
}

export function verifyPackageFiles(app,inputs) {
  const version = path=>JSON.parse(readFileSync(path,'utf8')).version;
  if (version('package.json')!==version(join(app,'package.json'))) throw Error('安装包版本与当前源码不一致。');
  const code = [...inputs.filter(name=>/\.(?:js|html|css|json)$/.test(name)),
    ...readdirSync('desktop').filter(name=>/\.(?:c?js|py)$/.test(name)).map(name=>'desktop/'+name),
    ...readdirSync('src',{recursive:true}).filter(name=>name.endsWith('.ts') && !name.endsWith('.d.ts'))
      .map(name=>'dist/'+name.slice(0,-3)+'.js'),
    'personas/miku.md','personas/miku-background.md','shared/stickers.json','shared/pi-legacy-models.json'];
  for (const name of code) {
    const file=join(app,name);
    if (!existsSync(file) || !readFileSync(file).equals(readFileSync(name))) throw Error('解包文件缺失或与当前源码不符：'+name);
  }
}
