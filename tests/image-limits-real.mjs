// Manual, opt-in acceptance for image compression and the per-request image limit.
// Real model, isolated data and home directories, the user's original milk-tea request.
// Usage: node tests/image-limits-real.mjs <absolute directory holding the existing config.json>
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const source = process.argv[2];
assert.ok(source && isAbsolute(source), 'Pass the absolute directory containing the existing model config.');
const parent = await realpath(tmpdir());
const root = await mkdtemp(join(parent, 'miku-image-real-'));
const data = join(root, 'state');
process.env.MIKU_HOME = data;
process.env.HOME = process.env.USERPROFILE = join(root, 'home');
process.env.APPDATA = join(root, 'roaming');
process.env.LOCALAPPDATA = join(root, 'local');
let app, secrets = [];
const print = (label, value) => {
  let text = JSON.stringify(value);
  for (const s of secrets) if (s) text = text.split(s).join('[redacted]');
  console.log(new Date().toISOString().slice(11, 19), label, text);
};

const request = `请用单个 HTML 文件实现一个可交互、可复现、程序化生成的 3D 场景：书桌上放一杯刚插好吸管的满杯奶茶和一盏台灯，台灯光正好打在奶茶侧面。Three.js 依赖全部内嵌，不依赖任何外部 CDN，打开即用，不依赖外部图片或模型，控制台无报错。

要求：
1. 奶茶：透明杯、满杯奶茶、塑料封膜、吸管刚插入，封膜上溢出一点奶茶。
   - 吸管：刚刚才插进去，笔直插入、穿透封膜伸进液体接近杯底；吸管为不透明或半透明彩色塑料管，管口在杯口上方留出一段可见长度（顶端是「吸走」的目标位置）。
   - 溢出：因为插入失误，封膜上沿孔洞边缘溢出了一小摊奶茶——用若干扁平的不规则液滴/水渍几何体贴合在封膜表面，颜色比杯内奶茶略浅或带一点反光，看起来是刚溢出、还湿润的状态。溢出物是静态装饰，不参与后续液体变化。
2. 台灯：有底座、灯杆、灯罩，灯光照向奶茶侧面。
   - 灯罩开口朝向奶茶杯身侧面，让灯光正好打在奶茶杯的侧面，形成明显的侧向高光和杯身光斑，杯子在桌面上投出柔和阴影。
3. 按钮"喝一口"：点击后奶茶从吸管吸走一口，液面下降，吸管内部液柱到顶端后直接消失，不溢出、不飞溅，画面中没有人。
  - 表现方式必须是：杯内液面平滑下降一小段（不是瞬间跳变），同时吸管内部出现一小段液柱向上运动，到达吸管最顶端后直接消失（在顶端被移除/裁剪掉），绝对不允许出现液体从吸管顶端溢出、滴落、飞溅或残留挂壁的画面。
  - 画面中不能出现任何人、手、嘴、脸或任何「吸」的主体，纯粹是液体自己减少。
4. 按钮"台灯开关"：控制台灯开关，灯光有过渡。
5. 奶茶喝完时自动关灯，"喝一口"按钮失效。
6. 固定随机种子，刷新画面一致；支持鼠标旋转和缩放。
7. 打开即可完整看见三样东西。`;

try {
  const { model } = JSON.parse(await readFile(join(source, 'config.json'), 'utf8'));
  assert.ok(model?.provider && model?.model, 'No explicit main model in source config.');
  await mkdir(join(data, 'pi'), { recursive: true });
  if (model.apiKeyFile) {
    const key = resolve(source, model.apiKeyFile);
    secrets.push((await readFile(key, 'utf8')).trim());
    model.apiKeyFile = 'model-key';
    await copyFile(key, join(data, model.apiKeyFile));
  } else if (model.apiKeyEnv) {
    secrets.push(process.env[model.apiKeyEnv]);
  } else {
    const auth = JSON.parse(await readFile(join(source, 'pi', 'auth.json'), 'utf8'));
    const selected = auth[model.provider];
    assert.ok(selected, 'Selected provider has no entry in isolated credential source.');
    secrets.push(...Object.values(selected).filter(x => typeof x === 'string' && x.length > 8));
    await writeFile(join(data, 'pi', 'auth.json'), JSON.stringify({ [model.provider]: selected }));
  }
  await writeFile(join(data, 'config.json'), JSON.stringify({ model, auxiliary: { background_review: { enabled: false } } }));
  const [{ loadConfig }, { startServer }, { PiFactory }, { request: http }, { WorkStore }, { limitRequestImages }] = await Promise.all([
    import('../dist/config.js'), import('../dist/server.js'), import('../dist/harness/index.js'),
    import('../dist/client.js'), import('../dist/work/store.js'), import('../dist/harness/media.js'),
  ]);
  const project = join(root, 'projects');
  await mkdir(project, { recursive: true });
  print('CONDITION', { provider: model.provider, model: model.model, project });
  app = await startServer(loadConfig(), new PiFactory(loadConfig(), { webAccess: true }));
  const { work } = app;
  const store = new WorkStore(join(data, 'work.sqlite'));
  const sleepUntil = async (predicate, label, ms) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const x = await predicate();
      if (x) return x;
      await delay(1000);
    }
    throw Error('Timed out observing ' + label);
  };
  const started = Date.now();
  await http(data, '/messages', { text: `在 ${project} 下新开一个目录做就行。\n\n${request}` });
  await delay(3500); work.backgroundTick();
  const task = await sleepUntil(() => work.snapshot().tasks.at(-1), 'delegation', 15 * 60_000);
  print('delegated', { title: task.title, input: work.getRun(task.runId).input });
  // No request or step limit; a generous wall-clock wait only so the run cannot hang forever.
  const run = await sleepUntil(() => {
    const r = work.getRun(task.runId);
    return r && !['running', 'queued'].includes(r.status) && r;
  }, 'worker', 3 * 60 * 60_000);
  print('worker-finished', { status: run.status, minutes: +((Date.now() - started) / 60_000).toFixed(1), error: run.error,
    result: String(run.result ?? '').slice(0, 800) });

  const session = store.session(task.sessionId);
  const entries = (await readFile(session.ref, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line));
  const messages = entries.filter(e => e.type === 'message').map(e => e.message);
  const images = messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(p => p.type === 'image') : []);
  const mime = {};
  for (const image of images) mime[image.mimeType] = (mime[image.mimeType] ?? 0) + 1;
  print('history-images', { count: images.length, mime, base64MB: +(images.reduce((n, i) => n + i.data.length, 0) / 1e6).toFixed(2) });
  // What each request carried: the request before every assistant reply, through the same function the harness uses.
  const sent = [];
  messages.forEach((message, i) => {
    if (message.role !== 'assistant') return;
    const limited = limitRequestImages(messages.slice(0, i));
    const parts = limited.flatMap(m => Array.isArray(m.content) ? m.content : []);
    const shown = parts.filter(p => p.type === 'image');
    sent.push({ images: shown.length, MB: +(shown.reduce((n, p) => n + p.data.length, 0) / 1e6).toFixed(2),
      omitted: parts.filter(p => p.type === 'text' && p.text.startsWith('[图片已省略')).length });
  });
  print('per-request', { requests: sent.length, maxImages: Math.max(0, ...sent.map(s => s.images)), maxMB: Math.max(0, ...sent.map(s => s.MB)),
    cuts: sent.filter((s, i) => i && s.omitted > sent[i - 1].omitted).length, last: sent.at(-1) });
  const assistants = entries.filter(e => e.type === 'message' && e.message.role === 'assistant');
  const errors = assistants.filter(e => e.message.stopReason === 'error').map(e => e.message.errorMessage);
  const waits = entries.map((e, i) => i ? Date.parse(e.timestamp) - Date.parse(entries[i - 1].timestamp) : 0);
  print('timing', { errors, slowestStepSeconds: Math.round(Math.max(...waits) / 1000),
    stepsOver60s: waits.filter(w => w > 60_000).length, compactions: entries.filter(e => e.type === 'compaction').length });
  const folders = await readdir(project);
  print('project-files', await Promise.all(folders.map(async f => ({ folder: f, files: await readdir(join(project, f)).catch(() => []) }))));
  store.close();
} catch (error) {
  print('BLOCKER', String(error?.stack ?? error));
  process.exitCode = 1;
} finally {
  try { await app?.close(); }
  finally {
    const final = await realpath(root);
    assert.equal(dirname(final), parent);
    assert.ok(basename(final).startsWith('miku-image-real-'));
    await rm(final, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
    assert.equal(await stat(final).then(() => true, () => false), false);
    print('CLEANUP', 'isolated directory and credential copies removed');
  }
}
