import { lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

/** Only new workers can create an explicitly named child of the companion's projects directory. */
export function workingDirectory(cwd?: string, companion?: string): string {
  if (!cwd?.trim() || !isAbsolute(cwd)) throw new Error('请明确指定工作目录的绝对路径');
  if (companion && !lstatSync(cwd, { throwIfNoEntry: false })) {
    const projects = resolve(companion, 'projects');
    const name = relative(projects, cwd);
    if (/^[a-z0-9._-]+$/i.test(name) && !name.endsWith('.') && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name)
      && !cwd.split(/[\\/]/).includes('..')
      && lstatSync(projects, { throwIfNoEntry: false })?.isDirectory()
      && !relative(resolve(realpathSync(companion), 'projects'), realpathSync(projects))) {
      try { mkdirSync(resolve(projects, name)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
  }
  const actual = realpathSync(resolve(cwd));
  if (!statSync(actual).isDirectory()) throw new Error('工作路径必须是目录');
  return actual;
}
