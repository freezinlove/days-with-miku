import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { request } from '../dist/client.js';
import { ownTimePrompt } from '../dist/companion/index.js';
import { loadConfig } from '../dist/config.js';
import { startServer } from '../dist/server.js';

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
  const calls = [];
  let worker, sequence = 0;
  const relay = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: ['writer', 'new-model'].map(id => ({ id })) }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString()), last = body.messages.at(-1);
    const tools = (body.tools ?? []).map(t => t.function.name);
    const user = typeof last?.content === 'string' ? last.content : (last?.content ?? []).map(part => part.text ?? '').join('\n');
    const tool = (name, args) => ({ name, args });
    let result = '写入验收回执';
    if (tools.length === 1 && tools[0] === 'read') {
      calls.push({ stage: 'outreach', path: req.url, tools, model: body.model });
      result = '先陪你坐一会儿。';
    } else if (last?.role === 'user' && user.includes('write-check.txt') && user.includes('first') && tools.includes('work_delegate')) {
      calls.push({ stage: 'delegate', path: req.url, tools, model: body.model });
      result = tool('work_delegate', { title: '写入链路验收', goal: first, cwd });
    } else if (last?.role === 'user' && user.includes(second) && tools.includes('work_message')) {
      calls.push({ stage: 'follow-up', path: req.url, tools, model: body.model, originalWorkerAttached: !!worker && user.includes(worker) });
      result = tool('work_message', { sessionId: worker, message: second });
    } else if (last?.role === 'user' && user.includes('write-check.txt') && user.includes('first') && tools.includes('write')) {
      calls.push({ stage: 'write', path: req.url, tools, model: body.model });
      result = tool('write', { path: 'write-check.txt', content: 'first' });
    } else if (last?.role === 'user' && user.includes(second) && tools.includes('edit')) {
      calls.push({ stage: 'edit', path: req.url, tools, model: body.model });
      result = tool('edit', { path: 'write-check.txt', edits: [{ oldText: 'first', newText: 'second' }] });
    }
    answer(res, result, ++sequence);
  });
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
  let service;
  try {
    // The first part of the desktop check exercised the detached production backend.
    // Join the same implementation in-process to trigger the normal outreach branch without waiting for its idle window.
    await request(dir, '/shutdown', {});
    await until(() => !existsSync(join(dir, 'server.json')), 'previous backend shutdown');
    service = await startServer(loadConfig(dir));
    const click = selector => read(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await click('[data-open=settings]');
    await until(() => read("!!document.querySelector('[data-add-provider]')"), 'provider settings');
    await click('[data-add-provider]');
    await click('[data-add-custom]');
    const base = 'http://127.0.0.1:' + relay.address().port + '/v1';
    await read(`document.querySelector('[data-name]').value='Local write check';
      document.querySelector('[data-endpoint]').value=${JSON.stringify(base)};
      document.querySelector('[data-protocol]').value='openai-completions';
      document.querySelector('[data-secret]').value='write-check-fixture'`);
    await click('[data-refresh]');
    await until(() => read("!!document.querySelector('[data-id=writer]') && !document.querySelector('.connection-form').inert"), 'local model catalog');
    for (const model of ['writer', 'new-model']) {
      const row = `.model-candidate[data-id="${model}"]`;
      await click(row + ' [data-enable]');
      await click(row + ' [data-expand-model]');
      await click(row + ' [data-use-suggestion]');
    }
    await click('.connection-form [type=submit]');
    await until(() => read("!!document.querySelector('[data-provider-edit]')"), 'saved provider');
    const provider = await read("document.querySelector('[data-provider-edit]').dataset.providerEdit");
    await click('[data-nav=close]');
    const select = async model => {
      await read("document.querySelector('#model-trigger').click()");
      const button = `[...document.querySelectorAll('#model-list button')].find(b=>b.textContent===${JSON.stringify(model)})`;
      await until(() => read(`!!(${button})`), 'model shows in composer');
      await read(`${button}.click()`);
      await until(() => read(`document.querySelector('#model-trigger').textContent===${JSON.stringify(model)} && !document.querySelector('#input').disabled`), 'composer selection');
    };
    const send = async message => read(`document.querySelector('#input').value=${JSON.stringify(message)}; document.querySelector('#send-btn').click()`);
    await select('writer');
    await service.work.send(service.work.companionId, ownTimePrompt, undefined, 'review');
    await service.work.wait(service.work.companionId);
    assert.deepEqual(calls.find(c => c.stage === 'outreach')?.tools, ['read']);
    await until(() => read("document.querySelector('#stream').textContent.includes('先陪你坐一会儿')"), 'outreach visible');
    await send(first);
    await until(() => existsSync(file) && readFileSync(file, 'utf8') === 'first', 'first written to disk');
    const before = service.work.snapshot();
    const task = before.tasks.find(t => t.title === '写入链路验收');
    assert.ok(task);
    worker = task.sessionId;
    const session = service.work.getSession(worker);
    assert.equal(session.cwd, cwd);
    assert.deepEqual(session.model, { provider, id: 'writer' });
    await service.work.wait(worker);
    await service.work.wait(service.work.companionId);
    await select('new-model');
    const taskButton = `document.querySelector('[data-task="${task.id}"]')`;
    await read("document.querySelector('[data-open=tasks]').click()");
    await until(() => read(`!!${taskButton}`), 'original task visible');
    await read(`${taskButton}.click()`);
    await until(() => read("!document.querySelector('#ctx').hidden"), 'composer carries original task');
    await send(second);
    await until(() => readFileSync(file, 'utf8') === 'second', 'second written to disk');
    await service.work.wait(worker);
    assert.equal(service.work.getSession(worker).cwd, cwd);
    assert.deepEqual(service.work.snapshot().tasks.map(t => t.id), [task.id]);
    for (const action of ['write', 'edit']) {
      const call = calls.find(c => c.stage === action);
      assert.equal(call?.path, '/v1/chat/completions');
      assert.equal(call.model, 'writer');
      assert.ok(call.tools.includes('write') && call.tools.includes('edit'));
    }
    const delegation = calls.find(c => c.stage === 'delegate');
    assert.equal(delegation?.model, 'writer');
    assert.ok(delegation?.tools.includes('work_delegate') && delegation.tools.includes('write') && delegation.tools.includes('edit'));
    assert.equal(calls.find(c => c.stage === 'follow-up')?.model, 'new-model');
    assert.equal(calls.find(c => c.stage === 'follow-up')?.originalWorkerAttached, true);
    await until(() => read("document.querySelector('#ws [data-result] .doc')?.textContent.trim()==='second'"), 'task panel result');
    const events = await request(dir, '/tasks/' + task.id + '/steps');
    for (const tool of ['write', 'edit']) assert.ok(events.steps.some(step => step.tool === tool && step.isError === false));
    assert.ok(events.changes.some(change => change.path === 'write-check.txt' && change.content === 'second'));
    console.log('Desktop write: Chat Completions; outreach=read, delegation=work_delegate, worker=writer with write/edit; same task and cwd; disk first → second.');
  } catch (error) {
    const snapshot = service?.work.snapshot();
    const trace = snapshot?.runs.filter(r => r.startedAt >= new Date(Date.now() - 120000).toISOString())
      .map(r => ({ status: r.status, source: r.source, error: r.error }));
    throw Error(error.message + ' | fixture wire ' + JSON.stringify(calls) + ' | runs ' + JSON.stringify(trace), { cause: error });
  } finally {
    await service?.close();
    relay.closeAllConnections();
    await new Promise(resolve => relay.close(resolve));
  }
}
