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

export async function checkDesktopWrite(window, profile, capture) {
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
    if (last?.role === 'user' && user.includes('write-check.txt') && user.includes('first') && tools.includes('task_start')) {
      result = tool('task_start', { title: '写入链路验收', brief: first, cwd });
    } else if (last?.role === 'user' && user.includes(second) && tools.includes('task_send')) {
      referencedWorker = Boolean(worker && user.includes(worker));
      result = tool('task_send', { taskId: worker, message: second });
    } else if (last?.role === 'user' && user.includes('write-check.txt') && user.includes('first') && tools.includes('write')) {
      result = tool('write', { path: 'write-check.txt', content: 'first' });
    } else if (last?.role === 'user' && user.includes(second) && tools.includes('edit')) {
      result = tool('edit', { path: 'write-check.txt', edits: [{ oldText: 'first', newText: 'second' }] });
    }
    answer(res, result, ++sequence);
  });
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
  const began = Date.now();
  const paths = new Set(['/connections/discover', '/connections', '/connections/test-and-save', '/desktop-providers', '/desktop-models', '/desktop-model', '/desktop-model/test']);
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
      if (elapsed >= 85000 || (!state.busy && state.note)) {
        const saved = await request(dir, '/connections');
        throw Error(label + '未完成 ' + JSON.stringify(state) + '；后台已保存测试连接=' + saved.some(c => c.name === 'Local write check'));
      }
      await wait(100);
    }
  }
  try {
    const click = selector => read(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await click('[data-open=settings]');
    await watchForm("!!document.querySelector('[data-add-provider]')", '打开设置');
    const base = 'http://127.0.0.1:' + relay.address().port + '/v1';
    const saveService = async () => {
      await click('.connection-form [type=submit]');
      await watchForm("!!document.querySelector('[data-provider-edit]')", '保存并测试连接');
      assert.match(await read("document.querySelector('[data-provider-note]').textContent"), /测试通过/);
      return read("document.querySelector('[data-provider-edit]').dataset.providerEdit");
    };
    const addService = async ids => {
      await click('[data-add-provider]');
      await click('[data-relay=openai-completions]');
      await read(`document.querySelector('[data-name]').value='Local write check';
        document.querySelector('[data-endpoint]').value=${JSON.stringify(base)};
        document.querySelector('[data-secret]').value='write-check-fixture';
        document.querySelector('[data-model]').value=${JSON.stringify(ids)}`);
      return saveService();
    };
    const old = await addService('writer spare');
    await click('[data-provider-edit]');
    const beforeSaveOnly = sequence;
    await click('[data-save-only]');
    await watchForm("!!document.querySelector('[data-provider-edit]')", '仅保存连接');
    assert.equal(sequence, beforeSaveOnly, '仅保存不能调用模型');
    assert.equal((await request(dir, '/connections'))[0].tested, undefined);
    const summary = role => `document.querySelector('[data-role=${role}] summary').textContent`;
    const workerChoice = text => `[...document.querySelectorAll('[data-role=worker] .combo-list button')].find(b => b.textContent === '${text}')`;
    const chooseWorker = async (choice, expected) => {
      await click('[data-role=worker] summary');
      await until(() => read(`!!(${workerChoice(choice)})`), choice);
      await read(`${workerChoice(choice)}.click()`);
      await until(() => read(`${summary('worker')} === '${expected}'`), expected);
    };
    await chooseWorker('spare', 'spare');
    await click('[data-provider-edit]');
    await click('[aria-label="移除 spare"]');
    const impact = await read("document.querySelector('[data-model-impact]').textContent");
    assert.match(impact, /工作用的模型需重新选择/);
    assert.doesNotMatch(impact, /Miku 用的模型/);
    await saveService();
    assert.match(await read(summary('worker')), /需重新选择/);
    assert.equal(await read("document.querySelector('#input').disabled"), false, '仅工作模型失效，聊天可用');
    await chooseWorker('跟 Miku 一样', '跟 Miku 一样 · writer');
    const warning = await read(`(() => {
      let warning;
      const original = window.confirm;
      window.confirm = text => { warning = text; return true; };
      try { document.querySelector('[data-provider-delete]').click(); return warning; }
      finally { window.confirm = original; }
    })()`);
    assert.match(warning, /Miku 用的模型.*工作用的模型.*需重新选择.*排队/);
    await until(() => read("!document.querySelector('[data-provider-edit]') && document.querySelector('#input').disabled"), 'last service removed');
    const provider = await addService('writer');
    assert.notEqual(provider, old);
    for (const role of ['companion', 'worker']) assert.match(await read(summary(role)), /需重新选择/);
    assert.equal(await read("document.querySelector('#input').disabled"), true, '同名服务不可自动替代原选择');
    await click('[data-role=companion] summary');
    const writerButton = `[...document.querySelectorAll('[data-role=companion] .combo-list button')].find(b => b.textContent === 'writer')`;
    await until(() => read(`!!(${writerButton})`), 'model in settings');
    await read(`${writerButton}.click()`);
    await until(() => read("document.querySelector('[data-role=companion] summary').textContent==='writer' && !document.querySelector('#input').disabled"), 'selected model');
    assert.match(await read("document.querySelector('[data-role=worker] summary').textContent"), /^跟 Miku 一样 · writer$/);
    assert.equal(await read("!!document.querySelector('#model-dock')"), false, '聊天区不再有模型入口');
    await click('[data-nav=close]');
    const send = async message => read(`document.querySelector('#input').value=${JSON.stringify(message)}; document.querySelector('#send-btn').click()`);
    await send(first);
    await until(() => existsSync(file) && readFileSync(file, 'utf8') === 'first', 'first written to disk');
    const before = await request(dir, '/snapshot');
    const task = before.tasks.find(t => t.title === '写入链路验收');
    assert.ok(task);
    worker = task.id;
    const session = before.sessions.find(s => s.id === task.sessionId);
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
    assert.ok(await read("!document.querySelector('#tour[open]')"));
    await until(() => read("!!document.querySelector('#tour.invitation.result-guide[open]')"), 'first preview invitation');
    await wait(350); await capture('result-invite');
    await click('#tour [data-go]');
    assert.equal(await read('document.querySelectorAll("#tour .tour-dots button").length'),4);
    for (let step = 1; step <= 4; step++) {
      await wait(450); await capture('result-' + step);
      await click('#tour [data-next]');
    }
    assert.ok(await read(`!document.querySelector('#tour').open && document.querySelector('#ctx').hidden &&
      document.querySelector('[data-result]').innerText.includes('first')`), 'tour leaves the file and chat unchanged');
    await click('[data-reference]');
    await until(() => read("!document.querySelector('#ctx').hidden"), 'composer carries original task');
    await send(second);
    await until(() => readFileSync(file, 'utf8') === 'second', 'second written to disk');
    await waitForCompletion();
    const after = await request(dir, '/snapshot');
    assert.deepEqual(after.tasks.map(t => [t.id, t.sessionId]), [[task.id, task.sessionId]]);
    assert.equal(after.sessions.find(s => s.id === task.sessionId)?.cwd, cwd);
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
