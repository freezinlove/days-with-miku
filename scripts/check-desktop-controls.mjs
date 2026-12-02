import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WorkStore } from '../dist/work/store.js';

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

export async function checkDesktopControls(window) {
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
  const relay = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'desk-fixture' }, { id: 'claude-opus-5-5' }] }));
    }
    req.resume();
    await reply.promise;
    if (res.destroyed) return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const word of ['桌面','流式','验收']) {
      res.write('data: ' + JSON.stringify({ id: 'desk', choices: [{ index: 0, delta: { content: word }, finish_reason: null }] }) + '\n\n');
      await delay(200);
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
  try {
    await read("if (!document.querySelector('[data-connection]')) document.querySelector('[data-open=settings]').click()");
    await until("!!document.querySelector('[data-connection]')");
    const base = 'http://127.0.0.1:' + relay.address().port + '/v1';
    await read(`(() => {
      const f = document.querySelector('.connection-form'), set = (selector, value) => f.querySelector(selector).value = value;
      set('[data-connection]', ''); f.querySelector('[data-connection]').dispatchEvent(new Event('change'));
      set('[data-name]', 'Desktop fixture'); set('[data-endpoint]', ${JSON.stringify(base)});
      set('[data-secret]', 'local-desktop-fixture'); set('[data-model]', 'desk-fixture');
      f.querySelector('[data-explicit]').click(); set('[data-context]',65536); set('[data-max]',2048); f.querySelector('[data-reason]').click();
      f.requestSubmit();
    })()`);
    await until("!!document.querySelector('[data-connection]').value && !document.querySelector('.connection-form').inert");
    await read("document.querySelector('[data-apply]').click()");
    await until("document.querySelector('.connection-form [data-note]').textContent.includes('已选择')");
    await read("document.querySelector('[data-nav=close]').click()");
    const [x,y] = await read("(() => {const b=document.querySelector('#model-trigger').getBoundingClientRect();return [Math.round(b.x+8),Math.round(b.y+b.height/2)]})()");
    window.focus();
    page.sendInputEvent({ type:'mouseMove', x, y });
    await until("!document.querySelector('#model-pop').hidden && !document.querySelector('#thinking-control').hidden");
    await read("[...document.querySelectorAll('#model-list button')].find(b=>b.textContent==='claude-opus-5-5').click()");
    await until("document.querySelector('#model-trigger').textContent==='claude-opus-5-5' && !document.querySelector('#model-list').inert");
    await read("const search=document.querySelector('#model-search');search.focus();search.value='desk-fixture';search.dispatchEvent(new Event('input'))");
    assert.deepEqual(await read("[...document.querySelectorAll('#model-list button')].map(b=>b.textContent)"), ['desk-fixture']);
    await read("document.querySelector('#model-list button').click()");
    await until("document.querySelector('#model-trigger').textContent==='desk-fixture' && !document.querySelector('#model-list').inert");
    await read("document.querySelector('#thinking-control input').focus()");
    page.sendInputEvent({ type: 'keyDown', keyCode: 'Left' });
    page.sendInputEvent({ type: 'keyUp', keyCode: 'Left' });
    await until("window.miku.request('/snapshot').then(s => s.sessions.find(x=>x.id===s.companionId).thinking === 'low')");
    page.sendInputEvent({ type:'keyDown', keyCode:'Escape' });
    page.sendInputEvent({ type:'keyUp', keyCode:'Escape' });
    await until("document.querySelector('#model-pop').hidden");
    assert.match(await read("document.querySelector('#stream>.last').textContent"), /历史答复 44/);
    page.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 });
    await read("document.querySelector('#input').value='桌面检查'; document.querySelector('#send-btn').click()");
    await until("document.querySelector('#stream>.last.me')?.textContent.includes('桌面检查')");
    await read("document.querySelector('#send-btn').focus()");
    page.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
    page.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
    await until("document.activeElement.id==='model-trigger' && !document.querySelector('#model-pop').hidden");
    await read("[...document.querySelectorAll('#model-list button')].find(b=>b.textContent==='claude-opus-5-5').click()");
    await until("document.querySelector('#model-note').textContent==='下一轮使用' && !document.querySelector('#model-list').inert");
    await read("document.querySelector('#chat-toggle').click(); document.querySelector('#stream').scrollTop=50");
    await until("!document.querySelector('#chat-latest').hidden");
    const position = await read("document.querySelector('#stream').scrollTop");
    reply.resolve();
    await until("document.querySelector('#stream').textContent.includes('桌面流式验收')");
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
