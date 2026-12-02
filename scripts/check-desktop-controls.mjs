import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { clipboard, ClipboardItem, Menu } from 'electron';
import { WorkStore } from '../dist/work/store.js';
import { relayIds, seedPiCatalog } from '../tests/relay-catalog-fixture.mjs';

export function seedConversation(dir) {
  const cwd = join(dir, 'companion-workspace');
  mkdirSync(cwd, { recursive: true });
  const store = new WorkStore(join(dir, 'work.sqlite'));
  try {
    const day = new Date().toISOString().slice(0,10);
    store.saveSession({ id: 'desktop-fixture', role: 'companion', cwd, title: 'Miku', createdAt: day });
    for (let n = 0; n < 45; n++) {
      const time = day + 'T00:00:' + String(n).padStart(2,'0') + 'Z';
      store.saveRun({ id: 'example-' + n, sessionId: 'desktop-fixture', status: 'returned', source: 'user',
        input: '历史提问 ' + n, result: '历史答复 ' + n, startedAt: time, endedAt: time, directives: [] });
    }
  } finally { store.close(); }
}

async function checkEditMenu(window, read, until) {
  const page = window.webContents;
  const original = Menu.prototype.popup;
  const previous = await Promise.all((await clipboard.read()).map(async item => new ClipboardItem(
    Object.fromEntries(await Promise.all(item.types.map(async type => [type, await item.getType(type)]))),
  )));
  let popup;
  Menu.prototype.popup = function (options) {
    const result = original.call(this, options);
    popup = this;
    return result;
  };
  async function menuAt(selector) {
    popup = undefined;
    const [x, y] = await read(`(() => {const field=document.querySelector(${JSON.stringify(selector)});
      field.focus(); field.select();
      const r=field.getBoundingClientRect(); return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)];})()`);
    page.sendInputEvent({ type: 'mouseDown', button: 'right', clickCount: 1, x, y });
    page.sendInputEvent({ type: 'mouseUp', button: 'right', clickCount: 1, x, y });
    for (let attempt = 0; !popup && attempt < 80; attempt++) await delay(25);
    assert.ok(popup, 'Electron edit menu did not open for ' + selector);
    const menu = popup;
    menu.closePopup(window);
    return Object.fromEntries(menu.items.filter(m => m.role).map(m => [m.role.toLowerCase(), m]));
  }
  try {
    window.focus();
    await clipboard.writeText('local-desktop-fixture');
    await read("document.querySelector('[data-secret]').value='old-test-key'");
    const key = await menuAt('[data-secret]');
    assert.deepEqual(Object.keys(key), ['undo', 'redo', 'cut', 'copy', 'paste', 'selectall']);
    assert.equal(key.paste.enabled, true);
    await delay(50);
    key.paste.click({}, window, page);
    await until("document.querySelector('[data-secret]').value==='local-desktop-fixture'");
    await read("document.querySelector('[data-name]').value='Desktop fixture'");
    const label = await menuAt('[data-name]');
    assert.equal(label.cut.enabled, true);
    assert.equal(label.copy.enabled, true);
  } finally {
    Menu.prototype.popup = original;
    if (previous.length) await clipboard.write(previous); else clipboard.clear();
  }
}

export async function checkDesktopControls(window) {
  seedPiCatalog(process.env.MIKU_HOME);
  const page = window.webContents;
  async function read(code) {
    try { return await page.executeJavaScript(code); }
    catch (error) { throw new Error('Desktop action failed: ' + code, { cause: error }); }
  }
  async function until(code) {
    const deadline = Date.now() + 15000;
    while (!await read(code)) {
      if (Date.now() > deadline) throw Error('Desktop condition timed out: ' + code);
      await delay(50);
    }
  }
  const reply = Promise.withResolvers();
  const requests = [];
  const relay = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET') {
      const first = !url.searchParams.has('after');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const ids = first ? relayIds.slice(0, 5) : relayIds.slice(5);
      return res.end(JSON.stringify({ data: ids.map(id => ({ id })), has_more: first, last_id: ids.at(-1) }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push({ path: url.pathname, model: body.model });
    await reply.promise;
    if (res.destroyed) return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const item = { type: 'message', id: 'msg_fixture', role: 'assistant', status: 'in_progress', content: [] };
    const response = { id: 'resp_fixture', object: 'response', model: body.model, status: 'in_progress', output: [] };
    const send = (type, value) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...value }) + '\n\n');
    send('response.created', { response });
    send('response.output_item.added', { output_index: 0, item });
    for (const word of ['桌面','流式','验收']) {
      send('response.output_text.delta', { output_index: 0, delta: word });
      await delay(200);
    }
    const done = { ...item, status: 'completed', content: [{ type: 'output_text', text: '桌面流式验收', annotations: [] }] };
    send('response.output_item.done', { output_index: 0, item: done });
    send('response.completed', { response: { ...response, status: 'completed', output: [done], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
    res.end();
  });
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
  try {
    await read("if (!document.querySelector('[data-connection]')) document.querySelector('[data-open=settings]').click()");
    await until("!!document.querySelector('[data-connection]')");
    const base = 'http://127.0.0.1:' + relay.address().port + '/v1';
    await read(`(() => {
      const f = document.querySelector('.connection-form'), set = (selector, value) => f.querySelector(selector).value = value;
      set('[data-connection]', ''); f.querySelector('[data-connection]').dispatchEvent(new Event('change'));
      set('[data-endpoint]', ${JSON.stringify(base)});
      set('[data-protocol]', 'openai-responses');
    })()`);
    await checkEditMenu(window, read, until);
    await read("document.querySelector('.connection-form').requestSubmit()");
    await until("!!document.querySelector('[data-connection]').value && !document.querySelector('.connection-form').inert");
    const provider = await read("document.querySelector('[data-connection]').value");
    const group = selector => `[...document.querySelectorAll('${selector} button')].filter(b=>JSON.parse(b.dataset.modelKey)[0]===${JSON.stringify(provider)})`;
    const item = (selector, id) => `${group(selector)}.find(b=>JSON.parse(b.dataset.modelKey)[1]===${JSON.stringify(id)})`;
    const ids = selector => read(`${group(selector)}.map(b=>JSON.parse(b.dataset.modelKey)[1])`);
    assert.deepEqual(await ids('.settings-model-list'), relayIds);
    await read(item('.settings-model-list', 'fixture-auto') + '.click()');
    await until(item('.settings-model-list', 'fixture-auto') + ".getAttribute('aria-pressed')==='true'");
    await read("document.querySelector('[data-nav=close]').click()");
    const [x,y] = await read("(() => {const b=document.querySelector('#model-trigger').getBoundingClientRect();return [Math.round(b.x+8),Math.round(b.y+b.height/2)]})()");
    window.focus();
    page.sendInputEvent({ type:'mouseMove', x, y });
    await until("!document.querySelector('#model-pop').hidden && !document.querySelector('#thinking-control').hidden");
    assert.deepEqual(await ids('#model-list'), relayIds);
    assert.equal(await read(item('#model-list', 'fixture-auto') + ".getAttribute('aria-pressed')"), 'true');
    await read(item('#model-list', 'fixture-agree') + '.click()');
    await until("document.querySelector('#model-trigger').textContent==='fixture-agree' && !document.querySelector('#model-list').inert");
    await read("(() => {const search=document.querySelector('#model-search');search.focus();search.value='fixture-conflict';search.dispatchEvent(new Event('input'));})()");
    assert.deepEqual(await ids('#model-list'), ['fixture-conflict']);
    await read(item('#model-list', 'fixture-conflict') + '.click()');
    await until("document.querySelector('[data-candidate]')?.options.length===3");
    assert.equal(await read("document.querySelector('[data-search-models]').value"), 'fixture-conflict');
    assert.equal(await read("document.querySelector('.connection-form details').open"), true);
    await read("document.querySelector('[data-candidate]').value='desk-base-a/fixture-conflict'; document.querySelector('[data-candidate]').dispatchEvent(new Event('change')); document.querySelector('.connection-form').requestSubmit()");
    await until(item('.settings-model-list', 'fixture-conflict') + "?.textContent==='fixture-conflict' && !document.querySelector('.connection-form').inert");
    assert.equal(await read("document.querySelector('#model-trigger').textContent"), 'fixture-agree');
    await read("(() => {const search=document.querySelector('[data-search-models]');search.value='';search.dispatchEvent(new Event('input'));})()");
    assert.equal(await read(item('.settings-model-list', 'fixture-agree') + ".getAttribute('aria-pressed')"), 'true');
    await read(item('.settings-model-list', 'fixture-alias') + '.click()');
    await read("document.querySelector('[data-base]').value='desk-base-a/fixture-auto'; document.querySelector('.connection-form').requestSubmit()");
    await until(item('.settings-model-list', 'fixture-alias') + "?.textContent==='fixture-alias' && !document.querySelector('.connection-form').inert");
    await read(item('.settings-model-list', 'fixture-alias') + '.click()');
    await until("document.querySelector('#model-trigger').textContent==='fixture-alias'");
    await read("document.querySelector('[data-nav=close]').click(); document.querySelector('#model-trigger').focus()");
    await read("document.querySelector('#thinking-control input').focus()");
    page.sendInputEvent({ type: 'keyDown', keyCode: 'Left' });
    page.sendInputEvent({ type: 'keyUp', keyCode: 'Left' });
    await until("window.miku.request('/snapshot').then(s => s.sessions.find(x=>x.id===s.companionId).thinking === 'low')");
    page.sendInputEvent({ type:'keyDown', keyCode:'Escape' });
    page.sendInputEvent({ type:'keyUp', keyCode:'Escape' });
    await until("document.querySelector('#model-pop').hidden");
    assert.match(await read("document.querySelector('#stream>.last').textContent"), /历史答复 44/);
    assert.ok(await read(`(() => { const input = document.querySelector('#input'); input.value='长文本\\n'.repeat(70);
      input.dispatchEvent(new Event('input')); input.scrollTop=900;
      const result=getComputedStyle(input).scrollbarWidth==='none' && input.scrollTop>0;
      input.value=''; input.dispatchEvent(new Event('input')); return result; })()`));
    page.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 });
    await read("document.querySelector('#input').value='桌面检查'; document.querySelector('#send-btn').click()");
    await until("document.querySelector('#stream>.last.me')?.textContent.includes('桌面检查')");
    await read("document.querySelector('#send-btn').focus()");
    page.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
    page.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
    await until("document.activeElement.id==='model-trigger' && !document.querySelector('#model-pop').hidden");
    await read(item('#model-list', 'fixture-agree') + '.click()');
    await until("document.querySelector('#model-note').textContent==='下一轮使用' && !document.querySelector('#model-list').inert");
    await read("document.querySelector('#chat-toggle').click(); document.querySelector('#stream').scrollTop=50");
    await until("!document.querySelector('#chat-latest').hidden");
    const position = await read("document.querySelector('#stream').scrollTop");
    reply.resolve();
    await until("document.querySelector('#stream').textContent.includes('桌面流式验收')");
    assert.deepEqual(requests[0], { path: '/v1/responses', model: 'fixture-alias' });
    assert.ok(Math.abs(position - await read("document.querySelector('#stream').scrollTop")) < 3);
    await read("document.querySelector('#chat-latest').click()");
    assert.ok(await read("(() => {const el=document.querySelector('#stream');return el.scrollHeight-el.scrollTop-el.clientHeight<=4})()"));
    const loaded = new Promise(resolve => page.once('did-finish-load', resolve));
    page.reload();
    await loaded;
    await until("document.querySelector('#loading')?.hidden && document.querySelector('#chat-toggle')?.getAttribute('aria-expanded')==='true' && !!document.querySelector('[data-open=tasks]')");
    await read("document.querySelector('#chat-toggle').click(); document.querySelector('[data-open=tasks]').click()");
    await until("document.querySelector('#chat').classList.contains('short')");
    assert.match(await read("document.querySelector('#stream>.last').textContent"), /桌面流式验收/);
    await read("document.querySelector('[data-nav=close]').click()");
    console.log('Desktop controls verified: connection setup, hover, keyboard, thinking, collapse, history and streaming scroll.');
  } finally {
    reply.resolve();
    relay.closeAllConnections(); await new Promise(resolve => relay.close(resolve));
  }
}
