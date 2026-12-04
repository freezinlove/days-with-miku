import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { request } from '../dist/client.js';

function answer(response, value, sequence) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const tool = typeof value !== 'string';
  const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'write-check-' + sequence, type: 'function',
    function: { name: value.name, arguments: JSON.stringify(value.args) } }] } : { role: 'assistant', content: value };
  for (const [body, finish_reason] of [[delta, null], [{}, tool ? 'tool_calls' : 'stop']]) {
    response.write('data: ' + JSON.stringify({ id: 'chunk-' + sequence, model: 'fixture', choices: [{ index: 0, delta: body, finish_reason }] }) + '\n\n');
  }
  response.end('data: [DONE]\n\n');
}

export async function checkDesktopWrite(window, profile) {
  const dir = process.env.MIKU_HOME, page = window.webContents;
  const read = expression => page.executeJavaScript(expression);
  async function until(predicate, label) {
    const until = Date.now() + 15_000;
    while (!await predicate()) {
      if (Date.now() > until) throw Error('Write check timed out: ' + label);
      await wait(50);
    }
  }
  const project = join(profile, 'write-project');
  mkdirSync(project);
  const cwd = realpathSync(project), file = join(cwd, 'write-check.txt');
  const first = '在这个目录创建 write-check.txt，内容写入 first。目录为 ' + cwd;
  const second = '把同一文件改成 second。';
  const models = new Set();
  let referencedWorker = false;
  let worker, sequence = 0;
  const relay = createServer(async (req, res) => {
    if (req.method === 'GET') {
      console.log('模拟服务收到模型目录请求', Date.now() - began, 'ms');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'writer' }] }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString()), last = body.messages.at(-1);
    models.add(body.model);
    const tools = (body.tools ?? []).map(t => t.function.name);
    const user = typeof last?.content === 'string' ? last.content : (last?.content ?? []).map(part => part.text ?? '').join('\n');
    const tool = (name, args) => ({ name, args });
    let result = '写入验收回执';
    if (last?.role === 'user' && user.includes('write-check.txt') && user.includes('first') && tools.includes('work_delegate')) {
      result = tool('work_delegate', { title: '写入链路验收', goal: first, cwd });
    } else if (last?.role === 'user' && user.includes(second) && tools.includes('work_message')) {
      referencedWorker = Boolean(worker && user.includes(worker));
      result = tool('work_message', { sessionId: worker, message: second });
    } else if (last?.role === 'user' && user.includes('write-check.txt') && user.includes('first') && tools.includes('write')) {
      result = tool('write', { path: 'write-check.txt', content: 'first' });
    } else if (last?.role === 'user' && user.includes(second) && tools.includes('edit')) {
      result = tool('edit', { path: 'write-check.txt', edits: [{ oldText: 'first', newText: 'second' }] });
    }
    answer(res, result, ++sequence);
  });
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
  const began = Date.now();
  const paths = new Set(['/connections/discover', '/connections', '/desktop-providers', '/desktop-models']);
  const subscriptions = ['create', 'headers', 'error'].map(event => {
    const topic = channel('undici:request:' + event);
    const listen = ({ request, response, error }) => {
      if (paths.has(request.path)) console.log('模型设置', Date.now() - began, 'ms', request.method, request.path, event, response?.statusCode ?? error?.name ?? '');
    };
    topic.subscribe(listen);
    return () => topic.unsubscribe(listen);
  });
  const late = [];
  async function watchForm(condition, label) {
    const start = Date.now();
    let reported = false;
    for (;;) {
      const state = await read(`(() => {
        const f = document.querySelector('.connection-form');
        return { ready: ${condition}, busy: f?.inert, valid: f?.checkValidity(),
          note: f?.querySelector('[data-note]')?.textContent.replaceAll('write-check-fixture', '[redacted]') };
      })()`);
      const elapsed = Date.now() - start;
      if (elapsed > 15000 && !reported) {
        reported = true;
        console.log(label, '已耗时', elapsed, 'ms', state);
      }
      if (state.ready) {
        console.log(label, '界面就绪', elapsed, 'ms');
        return;
      }
      if (reported && !late.includes(label)) late.push(label);
      if (elapsed >= 85000 || (!state.busy && state.note && !state.note.startsWith('获取到') && !state.note.startsWith('正在获取'))) {
        const saved = await request(dir, '/connections');
        throw Error(label + '未完成 ' + JSON.stringify(state) + '；后台已保存测试连接=' + saved.some(c => c.name === 'Local write check'));
      }
      await wait(100);
    }
  }
  try {
    const click = selector => read(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await watchForm("!!document.querySelector('[data-add-provider]')", '打开设置');
    await click('[data-add-provider]');
    await click('[data-add-custom]');
    const base = 'http://127.0.0.1:' + relay.address().port + '/v1';
    await read(`document.querySelector('[data-name]').value='Local write check';
      document.querySelector('[data-endpoint]').value=${JSON.stringify(base)};
      document.querySelector('[data-protocol]').value='openai-completions';
      document.querySelector('[data-secret]').value='write-check-fixture'`);
    console.log('点击获取目录', Date.now() - began, 'ms');
    await click('[data-refresh]');
    await watchForm("!!document.querySelector('[data-id=writer]') && !document.querySelector('.connection-form').inert", '获取模型目录');
    const row = '.model-candidate[data-id=writer]';
    await click(row + ' [data-enable]');
    await click(row + ' [data-expand-model]');
    await click(row + ' [data-use-suggestion]');
    console.log('点击保存', Date.now() - began, 'ms');
    await click('.connection-form [type=submit]');
    await watchForm("!!document.querySelector('[data-provider-edit]')", '保存模型设置');
    const provider = await read("document.querySelector('[data-provider-edit]').dataset.providerEdit");
    await click('[data-nav=close]');
    await click('#model-trigger');
    const writerButton = `[...document.querySelectorAll('#model-list button')].find(b => b.textContent === 'writer')`;
    await until(() => read(`!!(${writerButton})`), 'model in composer');
    await read(`${writerButton}.click()`);
    await until(() => read("document.querySelector('#model-trigger').textContent==='writer' && !document.querySelector('#input').disabled"), 'selected model');
    const send = async message => read(`document.querySelector('#input').value=${JSON.stringify(message)}; document.querySelector('#send-btn').click()`);
    await send(first);
    await until(() => existsSync(file) && readFileSync(file, 'utf8') === 'first', 'first written to disk');
    const before = await request(dir, '/snapshot');
    const task = before.tasks.find(t => t.title === '写入链路验收');
    assert.ok(task);
    worker = task.sessionId;
    const session = before.sessions.find(s => s.id === worker);
    assert.equal(session.cwd, cwd);
    assert.deepEqual(session.model, { provider, id: 'writer' });
    const waitForCompletion = () => until(async () => {
      const state = await request(dir, '/snapshot');
      return !state.tasks.find(t => t.id === task.id)?.noticePending
        && state.runs.every(r => r.status !== 'queued' && r.status !== 'running');
    }, 'task and completion notice finished');
    await waitForCompletion();
    const taskButton = `document.querySelector('[data-task="${task.id}"]')`;
    await read("document.querySelector('[data-open=tasks]').click()");
    await until(() => read(`!!${taskButton}`), 'original task visible');
    await read(`${taskButton}.click()`);
    await until(() => read("!!document.querySelector('[data-change-file]')"), 'written file in changes');
    assert.ok(await read("document.querySelector('#ctx').hidden"), 'browsing alone leaves the composer empty');
    await click('[data-change-file]');
    await until(() => read("!!document.querySelector('[data-reference]')"), 'file reference action');
    await click('[data-reference]');
    await until(() => read("!document.querySelector('#ctx').hidden"), 'composer carries original task');
    await send(second);
    await until(() => readFileSync(file, 'utf8') === 'second', 'second written to disk');
    await waitForCompletion();
    const after = await request(dir, '/snapshot');
    assert.deepEqual(after.tasks.map(t => [t.id, t.sessionId]), [[task.id, worker]]);
    assert.equal(after.sessions.find(s => s.id === worker)?.cwd, cwd);
    assert.deepEqual([...models], ['writer']);
    assert.ok(referencedWorker, '后续要求应引用原 worker');
    assert.deepEqual(late, [], '超出原测试时限的操作');
    console.log('桌面通过：所选模型收到请求，原 worker 在同一目录写入 first，再改为 second。');
  } finally {
    for (const unsubscribe of subscriptions) unsubscribe();
    relay.closeAllConnections();
    await new Promise(resolve => relay.close(resolve));
  }
}
