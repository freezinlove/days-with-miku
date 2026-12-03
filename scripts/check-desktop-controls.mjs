import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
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
    await clipboard.writeText(' manual-paste-check ');
    (await menuAt('[data-model]')).paste.click({}, window, page);
    await until("document.querySelector('[data-model]').value===' manual-paste-check '");
    await read("document.querySelector('[data-model]').value=''");
  } finally {
    Menu.prototype.popup = original;
    if (previous.length) await clipboard.write(previous); else clipboard.clear();
  }
}

export async function checkDesktopControls(window, capture) {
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
  const longId = 'vendor/long-context-text-model-' + 'advanced-instruction-following-'.repeat(3) + '2026-12';
  const catalog = [...relayIds.slice(0, -1), longId];
  const relay = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET') {
      const first = !url.searchParams.has('after');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const ids = first ? catalog.slice(0, 5) : catalog.slice(5);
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
    await read("if (!document.querySelector('[data-add-provider]')) document.querySelector('[data-open=settings]').click()");
    await until("!!document.querySelector('[data-add-provider]')");
    const click = selector => read(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const key = code => {
      page.sendInputEvent({ type: 'keyDown', keyCode: code });
      if (code === 'Enter' || code === 'Space') page.sendInputEvent({ type: 'char', keyCode: code });
      page.sendInputEvent({ type: 'keyUp', keyCode: code });
    };
    const snap = async (width, name) => {
      if (!capture) return;
      await read("Promise.all(document.querySelector('#ws').getAnimations().map(a=>a.finished.catch(()=>{}))).then(()=>true)");
      await delay(140);
      const image = await page.capturePage();
      assert.ok(!image.isEmpty());
      writeFileSync(join(capture.dir, width + 'x' + (width === 1600 ? 900 : 540) + '-' + name + capture.suffix + '.jpg'), image.toJPEG(89));
    };
    async function resize(width) {
      const height = width === 1600 ? 900 : 540;
      window.setSize(width, height);
      await until(`innerWidth<=${width} && innerWidth>=${width - 80} && innerHeight<=${height}`);
      const measured = window.getSize();
      assert.ok(measured.every((size, i) => Math.abs(size - [width, height][i]) <= 2), `Window requested ${width}×${height}, measured ${measured.join('×')}`);
    }
    await click('[data-add-provider]');
    for (const width of [1600, 960]) {
      await resize(width);
      const geometry = await read(`(() => {
        const boxes = ['[data-back]','[data-add-native]','[data-add-custom]'].map(s=>document.querySelector(s).getBoundingClientRect());
        const [back,pi,custom] = boxes;
        return [back.bottom <= pi.top, pi.height>=56, custom.height>=56, Math.abs(pi.width-custom.width)<1,
          Math.abs(pi.top-custom.top)<1, custom.top>=pi.bottom];
      })()`);
      assert.deepEqual(geometry, [true, true, true, true, width === 1600, width === 960]);
      await snap(width, 'provider-choices');
    }
    window.focus(); page.focus();
    await read("document.querySelector('[data-back]').focus()");
    key('Tab');
    await until("document.activeElement.hasAttribute('data-add-native')");
    key('Space');
    await until("!!document.querySelector('[data-provider]')");
    await click('[data-cancel]');
    await click('[data-add-provider]');
    await read("document.querySelector('[data-add-custom]').focus()");
    key('Enter');
    await until("!!document.querySelector('[data-endpoint]')");
    await resize(1600);
    const base = 'http://127.0.0.1:' + relay.address().port + '/v1';
    await read(`document.querySelector('[data-endpoint]').value=${JSON.stringify(base)}; document.querySelector('[data-protocol]').value='openai-responses'`);
    await checkEditMenu(window, read, until);
    await click('[data-refresh]');
    await until("document.querySelectorAll('.model-candidate').length===10 && !document.querySelector('.connection-form').inert");
    assert.equal(await read("miku.request('/connections').then(c=>c.length)"), 0);
    const row = id => `document.querySelector('.model-candidate[data-id="${id}"]')`;
    const chosen = ['fixture-agree', 'fixture-alias'];
    await read(row(longId) + ".querySelector('.candidate-name').click()");
    assert.ok(await read(row(longId) + ".querySelector('[data-enable]').checked"));
    assert.ok(await read(row(longId) + ".querySelector('.candidate-params').hidden"));
    await read(row(longId) + ".querySelector('[data-expand-model]').focus()");
    key('Enter');
    await until("!" + row(longId) + ".querySelector('.candidate-params').hidden");
    assert.ok(await read(row(longId) + ".querySelector('[data-enable]').checked"));
    await read(row(longId) + ".querySelector('[data-expand-model]').click()");
    for (const width of [1600, 960]) {
      await resize(width);
      await read(row(longId) + ".scrollIntoView({block:'nearest'})");
      assert.deepEqual(await read(`(() => {
        const list=document.querySelector('.candidate-list'), row=${row(longId)};
        const [check,name,arrow]=[...row.querySelector('.candidate-heading').children].map(e=>e.getBoundingClientRect());
        const input=row.querySelector('[data-enable]').getBoundingClientRect();
        return [check.width>=40,check.height>=40,input.width===18,check.right<=name.left+.4,name.right<=arrow.left+.4,
          list.scrollHeight>list.clientHeight,list.scrollWidth===list.clientWidth, getComputedStyle(list).scrollbarGutter === 'stable'];
      })()`), Array(8).fill(true));
      await snap(width, 'long-model-id');
      await read("document.querySelector('[data-model]').scrollIntoView({block:'center'})");
      await snap(width, 'manual-id');
    }
    await resize(1600);
    await read(row(longId) + ".querySelector('[data-enable]').focus()");
    key('Space');
    await until("!" + row(longId) + ".querySelector('[data-enable]').checked");
    await read(chosen.map(id => row(id) + ".querySelector('[data-enable]').click()").join(';'));
    await click('[data-refresh]');
    await until("!document.querySelector('.connection-form').inert && document.querySelectorAll('[data-enable]:checked').length===2");
    await read(`${row('fixture-alias')}.querySelector('[data-expand-model]').click();
      ${row('fixture-alias')}.querySelector('[data-base]').value='desk-base-a/fixture-auto';
      ${row('fixture-alias')}.querySelector('[data-context]').value='1.5m';
      ${row('fixture-alias')}.querySelector('[data-max]').value='128K';
      ${row('fixture-alias')}.querySelector('[data-max]').dispatchEvent(new FocusEvent('blur'));`);
    assert.equal(await read(row('fixture-alias') + ".querySelector('[data-max]').value"), '128000');
    await read("document.querySelector('.connection-form').requestSubmit()");
    await until("!!document.querySelector('[data-provider-edit]')");
    const provider = await read("document.querySelector('[data-provider-edit]').dataset.providerEdit");
    const group = selector => `[...document.querySelectorAll('${selector} button')].filter(b=>JSON.parse(b.dataset.modelKey)[0]===${JSON.stringify(provider)})`;
    const item = (selector, id) => `${group(selector)}.find(b=>JSON.parse(b.dataset.modelKey)[1]===${JSON.stringify(id)})`;
    const ids = selector => read(`${group(selector)}.map(b=>JSON.parse(b.dataset.modelKey)[1])`);
    assert.deepEqual(await ids('.settings-model-list'), chosen);
    await click('[data-provider-edit]');
    assert.equal(await read(row('fixture-alias') + ".querySelector('[data-context]').value"), '1500000');
    assert.equal(await read("document.querySelectorAll('[data-enable]:checked').length"), 2);
    await read("document.querySelector('[data-candidate-search]').value='fixture-auto'; document.querySelector('[data-candidate-search]').dispatchEvent(new Event('input')); document.querySelector('[data-model]').focus()");
    key('Enter');
    assert.equal(await read("document.querySelectorAll('.model-candidate').length"), 10);
    await read("document.querySelector('[data-model]').value=' manual-probe '; document.querySelector('[data-model]').focus()");
    key('Enter');
    await until("!!document.querySelector('[data-id=manual-probe]')");
    assert.equal(await read("document.querySelector('[data-candidate-search]').value"), 'fixture-auto');
    assert.ok(await read(row('fixture-agree') + ".querySelector('[data-enable]').checked"));
    await read("document.querySelector('[data-model]').value='fixture-auto'; document.querySelector('[data-model]').focus()");
    key('Enter');
    await until("document.activeElement.closest('.model-candidate')?.dataset.id==='fixture-auto'");
    assert.equal(await read("document.querySelectorAll('.model-candidate').length"), 11);
    assert.ok(await read("!document.querySelector('[data-id=fixture-auto] [data-enable]').checked"));
    await read("document.querySelector('[data-name]').value='Discarded draft'");
    await click('[data-cancel]');
    assert.match(await read("document.querySelector('.provider-row').textContent"), /Desktop fixture/);
    await read("document.querySelector('.current-model').open=true");
    await read(item('.settings-model-list', 'fixture-alias') + '.click()');
    await until(item('.settings-model-list', 'fixture-alias') + ".getAttribute('aria-pressed')==='true'");
    await read("document.querySelector('[data-nav=close]').click()");
    const [x,y] = await read("(() => {const b=document.querySelector('#model-trigger').getBoundingClientRect();return [Math.round(b.x+8),Math.round(b.y+b.height/2)]})()");
    window.focus();
    page.sendInputEvent({ type:'mouseMove', x, y });
    await until("!document.querySelector('#model-pop').hidden && !document.querySelector('#thinking-control').hidden");
    assert.deepEqual(await ids('#model-list'), chosen);
    assert.equal(await read(item('#model-list', 'fixture-alias') + ".getAttribute('aria-pressed')"), 'true');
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
