import { spawn } from 'node:child_process';
import { basename, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SkillChange } from './candidates.js';

const bridge = fileURLToPath(new URL('../../vendor/hermes-skills/bridge.py', import.meta.url));

function call<T>(input: object): Promise<T> {
  return new Promise((resolve, reject) => {
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const child = spawn(python, ['-I', '-S', '-B', bridge], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { reject(new Error('Hermes 技能扫描或编辑超时，本次改动未暂存。')); child.kill(); }, 15000);
    const output: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.resume();
    child.on('error', () => { clearTimeout(timer); reject(new Error('Hermes 技能工具需要 Python 3.11 或更高版本')); });
    child.on('close', code => {
      clearTimeout(timer);
      try {
        if (code !== 0) throw new Error('Hermes 技能工具未完成，请检查 Python 3.11+ 与安装文件');
        const reply = JSON.parse(Buffer.concat(output).toString('utf8'));
        if (reply.error) throw new Error(reply.error);
        resolve(reply.value as T);
      } catch (error) { reject(error); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

export function patchSkill(text: string, old: string, replacement: string, all: boolean) {
  return call<string>({ action: 'patch', text, old, new: replacement, all });
}

function skillDirectory(change: SkillChange) {
  if (change.main) return dirname(change.main);
  // Pending candidates created before the manifest path was recorded.
  const parts = change.path.split(sep);
  const index = parts.findLastIndex(part => ['scripts', 'assets', 'references', 'templates'].includes(part));
  return index > 0 && basename(change.path) !== 'SKILL.md' ? parts.slice(0, index).join(sep) : dirname(change.path);
}

export async function scanChanges(changes: SkillChange[], keyNames: string[] = []) {
  const groups = new Map<string, {directory?: string; files: {file: string; before: string | null; after: string | null}[]}>();
  for (const change of changes) {
    const dir = skillDirectory(change);
    const directorySkill = change.main ? basename(change.main) === 'SKILL.md' : basename(change.path) === 'SKILL.md' || dirname(change.path) !== dir;
    const group = groups.get(dir) ?? { directory: directorySkill ? dir : undefined, files: [] };
    group.files.push({ file: relative(dir, change.path), before: change.before, after: change.after });
    groups.set(dir, group);
  }
  if (groups.size) await call({ action: 'scan', groups: [...groups.values()], keyNames });
}
