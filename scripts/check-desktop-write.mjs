import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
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

// Exercise the real task renderer at a narrow width without a model request.
async function checkTaskProgress(read) {
  const result = await read(`(async () => {
    const { taskPanel, rowHtml } = await import('./ui/tasks.js');
    const panel = document.createElement('section');
    panel.style.cssText = 'position:fixed;display:flex;flex-direction:column;width:330px;height:270px;inset:0';
    document.body.append(panel);
    const task = {id:'job', sessionId:'work', runId:'one', title:'测试', run:{status:'running',startedAt:new Date().toISOString()}};
    const history = ['a','b','c'].map(id => ({tool:'read',detail:id+'.csv',callId:id,isError:false}));
    history[0].caption = '检查三份表格';
    history.push({tool:'bash',detail:'test',isError:true,output:'检查失败'});
    const preview = {caption:'正在检查输出',calls:[{tool:'bash',detail:'node check',callId:'live',output:'start'}]};
    let notify, quoted;
    const store = {task:()=>task,state:{},preview:()=>preview,subscribe:fn=>{notify=type=>fn(null,[{sessionId:'work',runId:'one',type}]);return ()=>{}}};
    const chat = {context:()=>quoted,onContextChange:()=>()=>{},reference:ref=>{quoted=ref},focus(){}};
    const dispose = taskPanel({store,chat,api:async()=>({steps:history,changes:[]})}).render(panel,{id:'job'},{});
    const frame = () => new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const pick = s=>panel.querySelector(s);
    try {
      await frame();
      const wb = pick('.wb');
      const caption = rowHtml(task,preview).includes(preview.caption);
      pick('.step-group summary').click();
      pick('[data-quote="1"]').click();
      pick('.now summary').click();
      notify('status');
      const retained = pick('.step-group').open && !pick('.now details').open && !!pick('.st.quoted');
      pick('.now summary').click();
      wb.scrollTop = 0;
      await frame();
      for(let i=0;i<100;i++) {preview.calls[0].output='line '+i;notify('tool-update')}
      await frame();
      const paused = wb.scrollTop === 0 && !pick('.steps-latest').hidden;
      const stream = pick('[data-stream]').textContent;
      pick('.steps-latest').click();
      const bottom = wb.scrollHeight - wb.scrollTop - wb.clientHeight < 3;
      preview.calls = []; preview.activity = '正在重试 1/3'; notify('status');
      return {caption, step:quoted.step, retained, paused, stream, bottom, retry:pick('.step-state').textContent, error:pick('.step-error').textContent,
        fits:wb.scrollWidth <= wb.clientWidth + 1};
    } finally { dispose(); panel.remove(); }
  })()`);
  assert.deepEqual(result,{caption:true,step:1,retained:true,paused:true,stream:'line 99',bottom:true,retry:'正在重试 1/3',error:'检查失败',fits:true});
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
  const discuss = '明晚只有一小时复习，怎么安排才不容易忘？';
  const second = '把同一文件改成 second。';
  const models = new Set();
  let referencedWorker = false;
  let worker, sequence = 0;
  const relay = createServer(async (req, res) => {
    if (req.method === 'GET') {
      console.log('模拟服务收到模型目录请求', Date.now() - began, 'ms');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'writer', context_window: 65536, max_output_tokens: 2048 }] }));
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
    if (last?.role === 'user' && tools.includes('task_start') && user.includes('任务结束：')) {
      result = '写好了，放在你选的目录里\n\n::: 文件改动说明\n1. 新建 write-check.txt\n\n2. 首行写入 first\n\n点击下方的文件改动可以查看原文。\n:::';
    } else if (last?.role === 'user' && tools.includes('task_start') && user.includes(discuss)) {
      const cards = join(dir, 'companion-workspace', 'cards');
      writeFileSync(join(cards, 'review.md'), [
        '# 一小时复习安排', '睡前留出十分钟，合上书，把今天最想记住的三件事写下来。',
        '## 前 15 分钟 · 摸底', '拿一张白纸，凭记忆写出昨天的重点。卡住的地方做个记号，先别翻书。',
        '## 中间 35 分钟 · 补缺', '只看刚才卡住的几处。每弄懂一处，合上书，试着给别人讲一遍。',
        '## 最后 10 分钟 · 回想', '用自己的话写下三个要点，给明早留一道小题。',
        '[复习记录示例](example%20file.txt)　[相关资料](https://example.org/)',
      ].join('\n\n'));
      writeFileSync(join(cards, 'example file.txt'), '这是引用的示例');
      result = '我会先把书合上，试试自己还能记得多少\n\n[一小时复习安排](cards/review.md)\n\n[同一文档](./cards/REVIEW.md)\n\n[缺失的文档](cards/not-created.md)';
    }
    if (last?.role === 'user' && user.includes('write-check.txt') && user.includes('first') && tools.includes('task_start')) {
      result = tool('task_start', { title: '写入链路验收', brief: first, cwd });
    } else if (last?.role === 'user' && user.includes(second) && tools.includes('task_send')) {
      referencedWorker = Boolean(worker && user.includes(worker));
      result = tool('task_send', { taskId: worker, message: second });
    } else if (last?.role === 'user' && user.includes('write-check.txt') && user.includes('first') && tools.includes('write')) {
      if (!window.isMinimized()) {
        const before = await read('mikuCheck.frames()');
        window.minimize(); await wait(3000);
        const hidden = await read('mikuCheck.frames()');
        assert.ok(hidden <= before+3,'委托处理中隐藏应停止绘制');
        window.restore(); window.focus(); await wait(500);
        assert.ok(await read('mikuCheck.frames()') > hidden,'委托处理中恢复应重新绘制');
        console.log('委托 worker 请求未返回时最小化与恢复通过');
      }
      result = tool('write', { path: 'write-check.txt', content: 'first' });
    } else if (last?.role === 'user' && user.includes(second) && tools.includes('edit')) {
      result = tool('edit', { path: 'write-check.txt', edits: [{ oldText: 'first', newText: 'second' }] });
    }
    if (last?.role === 'user' && user.includes('PLAN_LINK_CHECK')) {
      result = tool('write', { path: join(cwd, 'PLAN.md'), content: '# 方案落盘验收' });
    } else if (last?.role === 'tool' && user.includes('PLAN.md')) {
      result = '方案写好了：[方案草案](write-project/PLAN.md) 和 [私人笔记](PLAN.md)\n\n[私人笔记卡片](PLAN.md)';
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
    await click('[data-page=model]');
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
        document.querySelector('[data-model]').value='wri'`);
      for (const action of ['[data-save-only]', '.connection-form [type=submit]']) {
        await click(action);
        assert.ok(await read("document.querySelector('[data-directory-required]')?.checkVisibility()"), '没有选中模型时不能直接保存搜索词');
        assert.equal(await read("document.querySelectorAll('.model-directory-row[aria-selected=true]').length"), 0);
      }
      await read(`document.querySelector('[data-model]').value=${JSON.stringify(ids)}`);
      await click('[data-add-model]');
      assert.equal(await read("document.querySelector('[data-directory-required]').hidden"), true);
      return saveService();
    };
    const old = await addService('writer spare');
    const book = JSON.parse(readFileSync(join(dir, 'model-connections.json'), 'utf8'));
    assert.deepEqual(book.connections.find(c => c.id === old).metadata.writer, { contextWindow: 65536, maxTokens: 2048 });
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
    await chooseWorker('spare', 'Local write check · spare');
    await click('[data-provider-edit]');
    await click('[data-picked]');
    await read("[...document.querySelectorAll('.model-directory-row')].find(row=>row.textContent==='spare').click()");
    const impact = await read("document.querySelector('[data-model-impact]').textContent");
    assert.match(impact, /工作用的模型需重新选择/);
    assert.doesNotMatch(impact, /Miku 用的模型/);
    await saveService();
    assert.match(await read(summary('worker')), /需重新选择/);
    assert.equal(await read("document.querySelector('#input').disabled"), false, '仅工作模型失效，聊天可用');
    await chooseWorker('跟 Miku 一样', '跟 Miku 一样');
    await click('[data-provider-delete]');
    await until(() => read('!!document.querySelector(".provider-removal[open]")'), 'relay removal confirmation');
    const warning = await read('document.querySelector(".provider-removal").textContent');
    assert.match(warning, /需重新选择.*Miku 用的模型.*工作用的模型（跟随 Miku）/s);
    assert.doesNotMatch(warning, /排队/);
    await click('.provider-removal button[value=delete]');
    await until(() => read("!document.querySelector('[data-provider-edit]') && document.querySelector('#input').disabled"), 'last service removed');
    const provider = await addService('writer');
    assert.notEqual(provider, old);
    for (const role of ['companion', 'worker']) assert.match(await read(summary(role)), /需重新选择/);
    assert.equal(await read("document.querySelector('#input').disabled"), true, '同名服务不可自动替代原选择');
    await click('[data-role=companion] summary');
    const writerButton = `[...document.querySelectorAll('[data-role=companion] .combo-list button')].find(b => b.textContent === 'writer')`;
    await until(() => read(`!!(${writerButton})`), 'model in settings');
    await read(`${writerButton}.click()`);
    await until(() => read("document.querySelector('[data-role=companion] summary').textContent.endsWith(' · writer') && !document.querySelector('#input').disabled"), 'selected model');
    assert.match(await read("document.querySelector('[data-role=worker] summary').textContent"), /^跟 Miku 一样$/);
    assert.equal(await read("!!document.querySelector('#model-dock')"), false, '聊天区不再有模型入口');
    await click('[data-nav=close]');
    const send = async message => read(`document.querySelector('#input').value=${JSON.stringify(message)}; document.querySelector('#send-btn').click()`);
    if (await read("document.querySelector('#chat').classList.contains('closed')")) await click('#chat-open');
    await send(discuss);
    const card = '#stream button.card[data-href]';
    await until(() => read("!!document.querySelector('#stream button.card[data-href]:enabled')"), 'document card appears');
    await until(() => read("document.querySelector('#stream').textContent.includes('缺失的文档（文件暂不可用）')"), 'missing document is explained');
    assert.equal(await read("document.querySelectorAll('#stream button.card[data-href]').length"), 1);
    assert.equal(await read("document.querySelector('#stream button.card[data-href]').innerText.trim()"), '一小时复习安排');
    assert.equal(await read("document.querySelector('#stream').textContent.includes('睡前留出')"), false);
    await click(card);
    await until(() => read("document.querySelector('#ws [data-result] .doc')?.innerText.includes('睡前留出')"), 'document opens in result viewer');
    assert.equal(await read("document.querySelectorAll('#ws [data-result] a.lk[href]').length"), 2);
    await wait(500); await capture('chat-document');
    await read(`(() => {
      const p = document.querySelector('#ws [data-result] .doc p');
      const selection = getSelection(); selection.selectAllChildren(p);
      p.dispatchEvent(new MouseEvent('mouseup', { bubbles:true }));
    })()`);
    await click('#ws .pop button');
    await click('#ws .cm.quote .add');
    assert.ok(await read("!document.querySelector('#ctx').hidden && document.querySelector('#ctx').innerText.includes('睡前留出')"));
    await click('#ctx [data-clear]');
    await click('#ws [data-result] a.lk');
    await until(() => read("document.querySelector('#ws .plain-text')?.innerText.includes('引用的示例')"), 'relative link opens');
    await click('#ws [data-nav=close]');
    assert.ok(await read("document.activeElement.matches('#stream button.card[data-href]')"));
    writeFileSync(join(dir, 'companion-workspace', 'cards', 'review.md'), '# 文件说明\n\n更新后的正文');
    await click(card);
    await until(() => read("document.querySelector('#ws .doc')?.innerText.includes('更新后的正文')"), 'card opens latest version');
    await click('#ws [data-nav=close]');
    const privatePlan = join(dir, 'companion-workspace', 'PLAN.md');
    writeFileSync(privatePlan, '# 私人笔记应保持原路径');
    await send('PLAN_LINK_CHECK');
    await until(() => read("!!document.querySelector('#stream a[data-href$=\"PLAN.md\"]')"), '链接纠正');
    await until(() => read("document.querySelectorAll('#stream a[data-href$=\"PLAN.md\"]').length === 2"), '两处行内链接');
    const link = '#stream a[data-href$="write-project/PLAN.md"]';
    await until(() => read("!!document.querySelector('#stream button.card[data-href$=\"PLAN.md\"]:enabled')"), '独立卡片');
    const local = await read(`[...document.querySelectorAll('#stream [data-href$="PLAN.md"]')].filter(el=>el.textContent.includes('私人笔记')).map(el=>el.dataset.href)`);
    assert.deepEqual(local.map(path=>realpathSync(path)), [privatePlan, privatePlan]);
    assert.equal(realpathSync(await read(`document.querySelector('${link}').dataset.href`)), join(cwd, 'PLAN.md'));
    await click(link);
    await until(() => read("document.querySelector('#ws .doc')?.innerText.includes('方案落盘验收')"), '项目方案可从气泡打开');
    await until(() => read("getComputedStyle(document.querySelector('#ws')).opacity==='1' && mikuCheck.scene().camera.arrived"), '方案面板淡入完成');
    await capture('corrected-plan');
    await click('#ws [data-nav=close]');
    await checkTaskProgress(read);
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
    await until(() => read("!!document.querySelector('#stream button.card:not([data-href])')"), 'chat card appears');
    assert.ok(await read("document.querySelector('#stream button.card:not([data-href])').checkVisibility()"));
    assert.equal(await read("document.querySelector('#stream').textContent.includes('首行写入')"), false);
    await click('#stream button.card:not([data-href])');
    await until(() => read("document.querySelector('#ws .card-reader')?.innerText.includes('首行写入')"), 'card opens in panel');
    assert.equal(await read("document.querySelectorAll('#ws .card-reader ol > li').length"), 2);
    assert.equal(await read("document.querySelectorAll('#ws .card-reader ol').length"), 1);
    assert.equal(await read("document.querySelector('#ctx').hidden"), true);
    await wait(900); await capture('chat-card');
    await click('#ws [data-nav=close]');
    assert.ok(await read("document.activeElement.matches('#stream button.card:not([data-href])')"));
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
