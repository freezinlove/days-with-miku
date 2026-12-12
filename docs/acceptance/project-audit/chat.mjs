// After npm run build, run from the repository root with the installed Electron.
// A hidden, isolated renderer using the real chat markup, CSS and event handlers.
import { app, BrowserWindow } from 'electron';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'miku-chat-metrics-'));
app.setPath('userData', dir);
const url = path => pathToFileURL(resolve(path)).href;
const html = readFileSync('web/index.html', 'utf8')
  .replace(/<script[^>]*>[\s\S]*?<\/script>/g, '')
  .replace(/<link.*href="\/fonts.*>/g, '')
  .replace('href="style.css"', 'href="' + url('web/style.css') + '"');
writeFileSync(join(dir, 'chat.html'), html);

async function bench(root, count) {
  const { createChat } = await import(root + 'web/ui/chat.js');
  const { createStore } = await import(root + 'web/app/store.js');
  const { updateRunPreview } = await import(root + 'dist/preview.js');
  const store = createStore(updateRunPreview);
  localStorage.clear();
  document.querySelector('#loading').hidden = true;
  const calls = [];
  const files = { pick: async () => Array.from({ length: 12 }, (_, i) => 'a' + (i + 1) + '.txt') };
  let failure;
  const chat = createChat({ store, onSent() {}, api: async path => {
    calls.push(path);
    if (failure && path === '/messages') throw Error(failure);
  }, desktop: { files } });
  const runs = Array.from({ length: count }, (_, i) => ({
    id: 'r' + i, sessionId: 'main', source: 'user', status: 'returned',
    startedAt: new Date(i * 60000).toISOString(), endedAt: new Date(i * 60000 + 3000).toISOString(),
    input: '给我看一下现在这个脚本运行到哪儿了',
    result: '已经把脚本改好了。\n\n- 刚检查过一次 **任务状态**。\n- 还有一项验证正在运行，完成后告诉你。', directives: [],
  }));
  runs.push({ id: 'worker-run', sessionId: 'worker', source: 'delegation', status: 'running',
    startedAt: new Date().toISOString(), directives: [] });
  store.apply({ type: 'snapshot', seq: 0, companionId: 'main', runs,
    tasks: [{ id: 't', title: 'worker', runId: 'worker-run', sessionId: 'worker' }],
    sessions: [{ id: 'main', cwd: 'C:/test' }, { id: 'worker', cwd: 'C:/test' }] });
  await Promise.resolve();
  const data = { count, children: document.getElementById('stream').childElementCount };
  let seq = 0;
  for (const mode of ['closed', 'open']) {
    if (mode === 'open') document.querySelector('#chat-open').click();
    const times = [];
    for (let i = 1; i <= 33; i++) {
      const start = performance.now();
      store.apply({ type: 'text', text: '一', sessionId: 'worker', runId: 'worker-run', seq: ++seq });
      await Promise.resolve();
      if (i > 3) times.push(performance.now() - start);
    }
    times.sort((a,b) => a - b);
    data[mode] = [times[14], times[28]].map(x => Number(x.toFixed(2)));
  }
  if (count === 50) {
    const { taskPanel } = await import(root + 'web/ui/tasks.js');
    const panel = document.getElementById('ws');
    panel.hidden = false;
    let stops = 0;
    const api = async path => {
      if (path === '/sessions/worker/stop') { stops++; return; }
      return { steps: [{ tool: 'bash', detail: 'fixture', output: 'quoted output' }], changes: [] };
    };
    const cleanup = taskPanel({ store, chat, api }).render(panel, { id: 't' }, {});
    await Promise.resolve();
    const source = panel.querySelector('.out');
    const range = document.createRange();
    range.selectNodeContents(source.firstChild);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    source.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 10));
    panel.querySelector('.pop button').click();
    const note = panel.querySelector('.quote textarea');
    note.value = 'draft';
    store.apply({ type: 'text', text: 'x', sessionId: 'other', runId: 'other-run', seq: ++seq });
    await Promise.resolve();
    data.notePreserved = panel.querySelector('.quote textarea')?.value === 'draft';
    panel.querySelector('[data-stop]').click();
    if (!panel.querySelector('.tb').textContent.includes('正在停止') ||
        !panel.querySelector('[data-stop]').textContent.includes('强制停止')) throw Error('Missing immediate stop feedback');
    const update = status => store.apply({ type: 'run', seq: ++seq, runId: 'worker-run', sessionId: 'worker',
      run: { ...runs.at(-1), status, stopRequested: true } });
    update('running'); await Promise.resolve();
    cleanup();
    const closeTask = taskPanel({ store, chat, api }).render(panel, { id: 't' }, {});
    if (!panel.querySelector('[data-stop]').textContent.includes('强制停止')) throw Error('Missing persisted stop state');
    panel.querySelector('[data-stop]').click();
    update('stopped'); await Promise.resolve();
    if (stops !== 2 || panel.querySelector('[data-stop]')) throw Error('Wrong stop count or stale action');
    data.stopFeedback = true;
    closeTask();
    document.getElementById('attach-btn').click();
    document.querySelector('[data-pick=file]').click();
    await Promise.resolve();
    data.fileWarning = document.getElementById('stream').textContent.includes('多出的 2 个没有加上');
    chat.reference({ taskId: 't', quote: 'quoted output', step: 0 });
    const input = document.getElementById('input');
    input.value = 'kept draft';
    for (failure of ['未接收原因', '发送结果待确认']) {
      document.getElementById('send-btn').click();
      await new Promise(resolve => setTimeout(resolve, 0));
      if (!document.getElementById('stream').textContent.includes(failure) || input.value !== 'kept draft' ||
          chat.context()?.quote !== 'quoted output' || !document.querySelector('[data-clear-files]')) throw Error('Draft lost on ' + failure);
    }
    if (calls.filter(path => path === '/messages').length !== 2) throw Error('Unexpected retry');
    data.draftPreserved = true;
    failure = undefined;
    calls.length = 0;
    chat.setEnabled(false, 'fixture');
    document.querySelector('[data-sticker]').click();
    data.stickerSentWhenDisabled = calls.includes('/messages');
    const { showResult } = await import(root + 'web/ui/results.js');
    const holder = document.createElement('div');
    panel.replaceChildren(holder);
    const csv = 'a,b,c,d,e,f,g,h\n' + '1,2,3,4,5,6,7,8\n'.repeat(10000);
    const blob = URL.createObjectURL(new Blob([csv]));
    const preview = { open: async () => blob, close: () => URL.revokeObjectURL(blob) };
    const mounted = new Promise(resolve => {
      const observer = new MutationObserver(() => { observer.disconnect(); resolve(); });
      observer.observe(holder, { childList: true });
    });
    const start = performance.now();
    const close = showResult(holder, { file: 'sample.csv', desktop: { preview }, onMissing() {} });
    await mounted;
    data.csvMountMs = Math.round(performance.now() - start);
    data.cells = holder.querySelectorAll('td').length;
    close();
  }
  return data;
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1366, height: 800, webPreferences: { backgroundThrottling: false } });
  for (const count of [50, 500, 2000, 5000]) {
    await win.loadFile(join(dir, 'chat.html'));
    await win.webContents.executeJavaScript(readFileSync('node_modules/papaparse/papaparse.min.js', 'utf8') + '\n;void 0');
    const result = await win.webContents.executeJavaScript('(' + bench.toString() + ')(' + JSON.stringify(url('.') + '/') + ',' + count + ')');
    console.log(JSON.stringify(result));
  }
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
