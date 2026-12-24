// Compare an installed base lock and the PR in separate processes: Pi has global
// registries. Only public catalog metadata belongs in a CI summary.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(process.argv[2] ?? '.');
if (process.argv[3] === '--snapshot') {
  const dir = mkdtempSync(join(tmpdir(), 'pi-catalog-'));
  try {
    process.env.PI_CODING_AGENT_DIR = dir;
    process.env.PI_OFFLINE = '1';
    const sdk = join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/index.js');
    const { ModelRuntime } = await import(pathToFileURL(sdk).href);
    const runtime = await ModelRuntime.create({ authPath: join(dir, 'auth.json'), modelsPath: join(dir, 'models.json') });
    const models = runtime.getModels().map(m => [m.provider + '/' + m.id, {
      api: m.api, baseUrl: m.baseUrl, contextWindow: m.contextWindow, maxTokens: m.maxTokens,
      input: m.input, reasoning: m.reasoning, thinking: m.thinkingLevelMap,
      auth: Object.keys(runtime.getProvider(m.provider).auth).sort(),
    }]);
    await runtime.dispose?.();
    process.stdout.write(JSON.stringify(Object.fromEntries(models)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
} else {
  if (!process.argv[2]) throw Error('请提供已安装依赖的旧版本目录');
  const snapshot = dir => JSON.parse(execFileSync(process.execPath,
    [fileURLToPath(import.meta.url), dir, '--snapshot'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
  const packages = dir => JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8')).packages;
  const lines = [];
  function compare(title, before, after, fields) {
    const changes = [];
    for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
      if (!key) continue;
      if (!Object.hasOwn(before, key)) changes.push('+ ' + key);
      else if (!Object.hasOwn(after, key)) changes.push('- ' + key);
      else {
        const changed = fields.filter(f => JSON.stringify(before[key][f]) !== JSON.stringify(after[key][f]));
        if (changed.length) changes.push('~ ' + key + '  ' + (title === '依赖'
          ? before[key].version + ' → ' + after[key].version : changed.join(', ')));
      }
    }
    lines.push('### ' + title + '变化（' + changes.length + '）', '', ...changes.map(x => '    ' + x), '');
  }
  compare('依赖', packages(root), packages('.'), ['version']);
  const oldModels = snapshot(root), newModels = snapshot('.');
  compare('模型', oldModels, newModels, ['api', 'baseUrl', 'auth', 'contextWindow', 'maxTokens', 'input', 'reasoning', 'thinking']);
  const legacy = JSON.parse(readFileSync('shared/pi-legacy-models.json', 'utf8'));
  const missing = Object.keys(oldModels).filter(key => !Object.hasOwn(newModels, key) && !Object.hasOwn(legacy, key));
  if (missing.length) {
    lines.push('### 待检查的旧模型 ID', '', ...missing.map(key => '    ' + key), '');
    process.exitCode = 1;
  }
  const summary = lines.join('\n');
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}
