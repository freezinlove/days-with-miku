import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { request } from '../dist/client.js';

const provider = 'qwen-token-plan', key = 'desktop-providers-fixture-key';
const id = 'fixture-qwen-chat', second = 'fixture-qwen-work';
const account = 'fixture-login';
const longId = 'zz-fixture-long-model-' + 'catalog-name-'.repeat(10);

export async function prepareProviderFixture(dir) {
  const calls = [];
  const probe = { status: 401 };
  // 0 drops the connection, like being offline. Anything else is the login service's answer to a renewal.
  const login = { renewal: 0 };
  let pagesReturned = 0;
  const relay = createServer(async (req, res) => {
    if (req.url === '/v1/oauth') {
      res.setHeader('Content-Type', 'application/json').end(JSON.stringify({ authorizationEndpoint: 'http://127.0.0.1:' + relay.address().port + '/authorize' }));
      return;
    }
    if (req.url === '/v1/oauth/token') {
      const parts = [];
      for await (const part of req) parts.push(part);
      const signIn = new URLSearchParams(Buffer.concat(parts).toString()).get('grant_type') === 'authorization_code';
      if (!signIn && !login.renewal) { req.socket.destroy(); return; }
      res.writeHead(signIn ? 200 : login.renewal, { 'Content-Type': 'application/json' }).end(JSON.stringify(signIn
        ? { access_token: 'renewed-access', refresh_token: 'renewed-refresh', expires_in: 3600 } : { error: 'invalid_grant' }));
      return;
    }
    if (req.method === 'GET') {
      const url = new URL(req.url, 'http://127.0.0.1'), page = Number(url.searchParams.get('page') ?? 1);
      const secret = req.headers.authorization;
      if (secret === 'Bearer slow-directory') {
        await wait(1000);
        res.setHeader('Content-Type', 'application/json').end(JSON.stringify({ data: [{ id: 'stale-result' }] }));
        return;
      }
      if (secret === 'Bearer rejected-directory') { res.writeHead(401).end(); return; }
      const rows = Array.from({ length: 150 }, (_, i) => ({ id: 'fixture-list-' + String((page - 1) * 150 + i).padStart(3, '0') }));
      if (page === 2 && ++pagesReturned >= 2) rows.push({ id: 'just-added', created: 1760000000 });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(page === 1 ? { data: [{ id }, { id: second }, ...rows], next: '?page=2' }
        : { data: [...rows, { id: longId, context_window: 128000, created: 1750000000, display_name: '最新测试模型' }] }));
      return;
    }
    if (req.method === 'HEAD') {
      calls.push({ method: req.method, hasAuth: !!req.headers.authorization });
      await wait(250);
      res.writeHead(probe.status).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { model } = JSON.parse(Buffer.concat(chunks).toString());
    if (model === account && req.headers.authorization === 'Bearer renewed-access') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        .end('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"登录好啦"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      return;
    }
    calls.push({ method: req.method, id: model });
    res.writeHead(401, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ error: { message: 'invalid_api_key ' + key } }));
  });
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:' + relay.address().port + '/v1';
  mkdirSync(join(dir, 'pi'), { recursive: true });
  writeFileSync(join(dir, 'pi', 'models.json'), JSON.stringify({ providers: { [provider]: {
    baseUrl, api: 'openai-completions', models: [id, second].map(id => ({ id,
      input: ['text'], reasoning: false, contextWindow: 65536, maxTokens: 2048 })),
  }, [account]: { name: '本地账号', oauth: 'radius', baseUrl, api: 'openai-completions', models: [{ id: account }] } } }));
  return { baseUrl, calls, probe, login, close() { relay.closeAllConnections(); relay.close(); } };
}

export async function checkProviderFlow(window, dir, fixture, capture) {
  const page = window.webContents;
  const read = expression => page.executeJavaScript(expression, true);
  const order = await read(`(async () => {
    const {orderedModels} = await import('./ui/models.js');
    const ids = ['gpt-5.9','other','gpt-5.10','gpt-6.3','kimi-k2.6','kimi-k3.1-pro'];
    return [orderedModels(ids), orderedModels(ids, new Map([
      ['gpt-6.3', {incompatible:true}], ['other',{created:10}], ['gpt-5.9',{created:20}]
    ]))];
  })()`);
  const snapshots = ['deepseek-v4.1-flash-1017','deepseek-v4.1-flash','deepseek-v4.1-flash-1214','deepseek-v4.1-flash-0731'];
  assert.deepEqual(await read(`import('./ui/models.js').then(m => m.orderedModels(${JSON.stringify(snapshots)}))`),
    [snapshots[1], snapshots[2], snapshots[0], snapshots[3]]);
  assert.deepEqual(order[0], ['gpt-6.3','other','gpt-5.10','gpt-5.9','kimi-k3.1-pro','kimi-k2.6']);
  assert.deepEqual(order[1], ['gpt-5.9','other','gpt-5.10','kimi-k3.1-pro','kimi-k2.6','gpt-6.3']);
  const click = selector => read('document.querySelector(' + JSON.stringify(selector) + ').click()');
  const focus = selector => read('document.querySelector(' + JSON.stringify(selector) + ').focus()');
  await read("Object.defineProperty(navigator.clipboard, 'writeText', {value: value => { window.providerClipboard = value; return Promise.resolve(); }})");
  const press = async keyCode => {
    const key = { keyCode, type: 'keyDown' };
    page.sendInputEvent(key);
    if (keyCode === 'Enter') page.sendInputEvent({ ...key, type: 'char' });
    page.sendInputEvent({ ...key, type: 'keyUp' });
    await wait(80);
  };
  async function until(condition, name, ms = 15000) {
    const deadline = Date.now() + ms;
    while (!await read(condition)) {
      if (Date.now() > deadline) throw Error('等不到' + name + ' · ' + await read(`JSON.stringify({
        focus: document.activeElement.outerHTML.slice(0, 180), visible: document.visibilityState,
        dialogs: [...document.querySelectorAll('dialog[open]')].map(d => d.id),
        popover: !!document.querySelector(':popover-open')
      })`));
      await wait(70);
    }
  }
  const selector = '.provider-row:has([data-provider-edit="qwen-token-plan"])';
  const row = 'document.querySelector(' + JSON.stringify(selector) + ')';
  const apply = (path, data) => request(dir, path, data);
  await apply('/connections/preset', { provider, apiKey: key });
  await apply('/connections', { name: '本地 OpenAI 中转站', api: 'openai-completions', baseUrl: fixture.baseUrl,
    models: ['fixture-relay'], apiKey: 'local-relay-fixture-key' });
  await apply('/desktop-model', { role: 'companion', provider, id });
  await click('[data-open=settings]');
  await click('[data-page=model]');
  await until('!!' + row, '官方服务商操作行');
  assert.equal(await read('document.querySelectorAll("[data-provider-check]").length'), 2);
  await click('[data-add-provider]');
  await click('.more-providers summary');
  assert.ok(await read(`document.querySelector('[data-native=qwen-token-plan] .provider-configured[aria-label=已配置] use')?.getAttribute('href') === '#check'`));
  if (capture) {
    await read(`document.querySelector('[data-native=qwen-token-plan]').scrollIntoView({block:'center'})`);
    await wait(300);
    await capture('provider-groups');
  }
  await click('[data-nav=back]');
  await until('!!' + row, '返回服务商列表');
  const initial = await read(row + '.textContent');
  assert.match(initial, /千问 Token Plan（国际团队版）/);
  assert.match(initial, /尚未检测/);
  const toggle = selector + ' [data-provider-check]';
  const bounds = '(() => { const r = document.querySelector(".provider-check:popover-open").getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()';

  window.setContentSize(1600, 900);
  window.show();
  window.focus();
  page.focus();
  await wait(350);
  const firstFrame = await read(`new Promise(resolve => requestAnimationFrame(() => {
    const trigger = ${row}.querySelector('[data-provider-check]');
    const panel = trigger.popoverTargetElement;
    const observer = new ResizeObserver(() => {
      observer.disconnect();
      const box = panel.getBoundingClientRect(), anchor = trigger.getBoundingClientRect();
      resolve({ left: box.left, top: box.top, right: box.right, anchorRight: anchor.right });
    });
    observer.observe(panel);
    trigger.click();
  }))`);
  assert.ok(Math.abs(firstFrame.right - firstFrame.anchorRight) < 1 && firstFrame.top > 0,
    '检测浮层首帧应对齐触发按钮：' + JSON.stringify(firstFrame));
  await press('Escape');
  await focus(toggle);
  assert.equal(await read('document.activeElement.hasAttribute("data-provider-check")'), true);
  await press('Space');
  await until('!!document.querySelector(".provider-check:popover-open")', '键盘检测浮层');
  assert.equal(await read('document.activeElement.hasAttribute("data-network")'), true);
  assert.equal(await read(bounds), true);
  assert.equal(await read('document.querySelector(".provider-check:popover-open select").value'), id);
  await press('Space');
  await until(row + '.querySelector("[data-provider-status]").textContent.includes("检测中")', '检测中');
  assert.ok(await read(row + '.querySelector("[data-network]").getAttribute("aria-busy")==="true"'));
  const network = row + '.querySelector("[data-network-result]")';
  const status = row + '.querySelector("[data-provider-status]")';
  await until(network + '.innerText.includes("尚未验证授权")', '未携带凭据的网络检测');
  assert.doesNotMatch(await read(network + '.innerText'), /HTTP|密钥无效/);
  assert.doesNotMatch(await read(status + '.textContent'), /HTTP|测试失败|测试通过/);
  await focus('.provider-check:popover-open [data-network-result] summary');
  await press('Enter');
  assert.match(await read(network + '.innerText'), /HTTP 401 · \d+ ms/);
  for (const [code, label] of [[204, '地址可达'], [302, '跳转'], [403, '未验证授权'], [404, '未验证接口'],
    [405, '未验证接口'], [429, '请求受限'], [503, '服务暂时异常']]) {
    fixture.probe.status = code;
    await click('.provider-check:popover-open [data-network]');
    await until(network + '.textContent.includes("HTTP ' + code + '")', '网络检测 ' + code);
    assert.ok((await read(status + '.textContent')).includes(label));
  }
  assert.ok(fixture.calls.every(call => call.method === 'HEAD' && !call.hasAuth));
  await read(`(() => { const select = document.querySelector('.provider-check:popover-open select');
    select.value = ${JSON.stringify(second)}; select.dispatchEvent(new Event('change')); })()`);
  await click('.provider-check:popover-open [data-model]');
  await until(row + '.querySelector("[data-model-result]").textContent.includes("模型调用失败")', '模型失败结果');
  assert.match(await read(row + '.querySelector("[data-provider-status]").textContent'), /测试失败/);
  assert.doesNotMatch(await read(row + '.querySelector("[data-provider-status]").textContent'), /尚未检测|地址可达/);
  assert.ok(fixture.calls.some(call => call.method === 'POST' && call.id === second));
  fixture.probe.status = 204;
  await click('.provider-check:popover-open [data-network]');
  await until(network + '.innerText.includes("地址可达")', '测试后再次检测网络');
  assert.match(await read(status + '.textContent'), /测试失败/);
  assert.equal(await read(row + '.textContent.includes(' + JSON.stringify(key) + ')'), false);
  await capture?.('providers-desktop-1600');
  await click('.provider-check:popover-open [data-model-result] summary');
  await click('.provider-check:popover-open [data-model-result] [data-copy]');
  await until('document.querySelector(".provider-check:popover-open [data-model-result] [data-copy-status]").textContent === "已复制"', '复制错误');
  const copied = await read('window.providerClipboard');
  assert.match(copied, /HTTP 401/);
  assert.ok(!copied.includes(key));
  const changeTest = value => read(`(() => { const select = document.querySelector('.provider-check:popover-open select');
    select.value = ${JSON.stringify(value)}; select.dispatchEvent(new Event('change')); })()`);
  await changeTest(id);
  assert.equal(await read(row + '.querySelector("[data-model-result]").textContent'), '');
  await changeTest(second);
  assert.match(await read(row + '.querySelector("[data-model-result]").textContent'), /模型调用失败/);
  await focus('.provider-check:popover-open [data-model]');
  await press('Escape');
  await until('!document.querySelector(".provider-check:popover-open")', 'Escape 收起浮层');
  assert.equal(await read('document.activeElement.hasAttribute("data-provider-check")'), true);

  window.setContentSize(960, 540);
  await wait(300);
  assert.deepEqual(window.getContentSize(), [960, 540]);
  await focus(toggle);
  await press('Enter');
  await until('!!document.querySelector(".provider-check:popover-open")', '最小窗口检测浮层');
  assert.equal(await read(bounds), true);
  await capture?.('providers-minimum-960');
  await press('Escape');
  const edit = selector + ' [data-provider-edit]';
  const list = '.model-directory-list';
  const setSecret = value => read(`(() => {
    const input=document.querySelector('[data-secret]');
    input.value=${JSON.stringify(value)};input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  const preset = async () => (await apply('/desktop-providers')).native.find(entry => entry.id === provider);
  const inherited = (await preset()).models.map(model => model.id);
  assert.ok(inherited.includes(second));
  await click(edit);
  await click('[data-save-only]');
  await until('!!' + row, '保存沿用完整目录的预设');
  const unchanged = await preset();
  assert.equal(unchanged.selected, undefined, '未修改模型选择时，不能把完整目录变成固定名单');
  assert.deepEqual(unchanged.models.map(model => model.id), inherited);
  await click(edit);
  assert.ok(await read('document.querySelector(".model-picker").hidden'));
  await click('[data-picked]');
  await setSecret('slow-directory');
  await click('[data-directory-fetch]');
  assert.ok(await read('document.querySelector("[data-directory-fetch]").getAttribute("aria-busy")==="true"'));
  await setSecret('rejected-directory');
  await click('[data-directory-fetch]');
  await until('document.querySelector("[data-directory-status]").textContent.includes("401")', '目录鉴权错误');
  assert.ok(await read(`document.querySelector('[data-directory-status]').classList.contains('bad')`));
  await capture?.('providers-directory-failure-960');
  await setSecret('');
  await click('[data-directory-fetch]');
  await until('document.querySelectorAll(".model-directory-row").length>=303', '多页模型目录');
  await wait(1000);
  assert.doesNotMatch(await read("document.querySelector('.model-directory-list').textContent"), /stale-result/);
  const firstId = `document.querySelector('${list} .model-directory-id').textContent`;
  assert.equal(await read(firstId), longId);
  assert.ok(await read('document.querySelector("[data-confirm-models]").checkVisibility()'));
  await capture?.('providers-list-960');
  await read(`(() => {const input = document.querySelector('[data-model]'); input.value='最新测试模型';input.dispatchEvent(new Event('input'));})()`);
  assert.equal(await read(`document.querySelector('${list}').children.length`), 1);
  assert.equal(await read(firstId), longId);
  await focus('[data-model]');
  await press('Enter');
  assert.ok(await read(`document.querySelector('${list} [aria-selected=true]').textContent === ${JSON.stringify(longId)}`));
  await press('Enter');
  await press('Down');
  assert.equal(await read(`document.activeElement.matches('${list}')`), true);
  await click('[data-directory-clear]');
  await read(`document.querySelector('${list}').scrollIntoView({block:'center'})`);
  const rect = await read(`(() => {const r=document.querySelector('${list}').getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`);
  const outerBefore = await read("document.querySelector('.set .pg').scrollTop");
  for (let i = 0; i < 22; i++) {
    page.sendInputEvent({ type: 'mouseWheel', ...rect, deltaY: -900, deltaX: 0, canScroll: true });
    await wait(45);
  }
  await until(`(() => {const list=document.querySelector('${list}'); return list.scrollTop+list.clientHeight>=list.scrollHeight-2})()`, '鼠标滚轮滚到目录最后一项');
  assert.equal(await read("document.querySelector('.set .pg').scrollTop"), outerBefore);
  await focus(list);
  await press('Home');
  await press('Space');
  assert.equal(await read(`document.querySelector('${list} .model-directory-row:first-child').getAttribute('aria-selected')`), 'true');
  await capture?.('providers-long-list-960');
  await click('[data-directory-fetch]');
  await until(`${firstId} === 'just-added'`, '手动刷新新增模型');
  assert.equal(await read("document.querySelectorAll('.model-directory-row[aria-selected=true]').length"), inherited.length + 1);
  await click('[data-clear-selection]');
  assert.ok(await read("document.querySelector('[data-confirm-models]').disabled"));
  await click('[data-clear-selection]');
  await click('[data-only]');
  assert.equal(await read("document.querySelectorAll('.model-directory-row').length"), inherited.length + 1);
  await click('[data-confirm-models]');
  assert.ok(await read('document.querySelector(".model-picker").hidden && document.activeElement.matches("[data-picked]")'));
  assert.equal((await preset()).selected, undefined, '确认选择不提前保存');
  await capture?.('providers-confirmed-960');
  await click('.advanced summary');
  await read(`for (const select of document.querySelectorAll('[data-override-model],[data-test-model]')) {
    select.value=${JSON.stringify(longId)};select.dispatchEvent(new Event('change'));
  }`);
  const fits = `['.set .pg','.connection-form','.advanced','.connection-submit','.model-directory-list'].every(selector => {
    const area = document.querySelector(selector);return area.scrollWidth <= area.clientWidth + 1 && !area.scrollLeft;
  })`;
  assert.ok(await read(fits), '长模型名不能挤宽设置页');
  page.setZoomFactor(1.25);
  await wait(300);
  assert.ok(await read(fits), '125% 缩放下长模型名不能挤宽设置页');
  await focus('[data-test-model]');
  await read(`document.querySelector('[data-test-model]').showPicker()`);
  await until(`document.querySelector('[data-test-model]').matches(':open')`, '长模型名下拉框');
  await wait(150);
  await capture?.('providers-long-select-125');
  await press('Escape');
  assert.ok(await read(`!document.querySelector('select:open') && !document.querySelector('#ws').hidden && !document.querySelector('.connection-form').closest('[inert]')`), 'Escape 只关闭下拉框');
  assert.ok(await read(fits));
  await read(`document.querySelector('[data-context]').value='8K';document.querySelector('[data-max]').value='12K'`);
  await click('[data-save-only]');
  await until(`document.querySelector('[data-limit-error]')?.textContent.includes('最大输出')`, '高级参数提示');
  assert.ok(await read(fits), '长错误不产生横向滚动');
  await capture?.('providers-long-error-125');
  assert.equal(await read(`document.querySelector('.connection-form [data-note]').textContent`), '');
  assert.equal(await read(`document.querySelector('[data-max]').getAttribute('aria-invalid')`), 'true');
  assert.equal(await read(`document.activeElement.id || document.activeElement.tagName`), 'settings-max-output');
  await read(`document.querySelector('[data-max]').value='4K';document.querySelector('[data-max]').dispatchEvent(new Event('input'))`);
  const beforeEnter = fixture.calls.length;
  await press('Enter');
  assert.ok(await read(`!document.querySelector('.connection-form').inert && !document.querySelector('.connection-form [data-note]').textContent`));
  assert.equal(fixture.calls.length, beforeEnter, '修改参数回车不能触发模型测试');
  assert.ok(await read(`(() => {
    const button=document.querySelector('.connection-form [type=submit]');
    const width=button.offsetWidth;
    button.click();
    return button.getAttribute('aria-busy')==='true' && button.offsetWidth===width;
  })()`));
  await until(`document.querySelector('.connection-form [data-note].bad')?.textContent.includes('401')`, '草稿检测失败');
  assert.ok(await read('!document.querySelector(".connection-form [type=submit]").hasAttribute("aria-busy")'));
  assert.equal(fixture.calls.at(-1).id, longId, '测试并保存调用明确选择的模型');
  assert.ok(await read(fits));
  assert.ok(!await read(`document.querySelector('.connection-form [data-note]').textContent.includes(${JSON.stringify(key)})`));
  page.setZoomFactor(1);
  await wait(300);
  await click('[data-cancel]');
  await until('!!' + row, '取消目录草稿');
  assert.ok(!(await apply('/desktop-providers')).native.find(p => p.id === provider).models.some(m => m.id === longId));
  await click(edit);
  await click('[data-picked]');
  await until('document.querySelectorAll(".model-directory-row").length>=303', '重新打开自动获取目录');
  await focus(list);
  await press('End');
  await press('Home');
  assert.equal(await read(firstId), 'just-added');
  await press('Down');
  await press('Space');
  await read(`[...document.querySelectorAll('.model-directory-row')].find(r=>r.textContent===${JSON.stringify(second)}).click()`);
  await click('[data-confirm-models]');
  await click('[data-save-only]');
  await until('!!' + row, '保存已选模型');
  const selected = [...inherited.filter(model => model !== second), longId];
  assert.deepEqual((await preset()).selected, selected);
  const combo = '[data-role=worker] .combo';
  await click(combo + ' summary');
  await until(`document.activeElement.matches('${combo} input')`, '搜索工作模型');
  await read(`(() => {const search=document.activeElement;search.value='zz-fixture';search.dispatchEvent(new Event('input'))})()`);
  await press('Down');
  assert.equal(await read('document.activeElement.textContent'), longId);
  await apply('/connections/preset', { provider, models: [...selected, 'zz-fixture-another'] });
  await until(`document.querySelector('${combo}[open] .combo-list')?.textContent.includes('zz-fixture-another')`, '刷新打开中的模型列表');
  assert.equal(await read(`document.querySelector('${combo} input').value`), 'zz-fixture');
  assert.equal(await read('document.activeElement.textContent'), longId, '后台更新应保留键盘焦点');
  assert.ok(await read(`['.set .pg','.combo[open] .combo-pop','.combo[open] .combo-list'].every(selector => {
    const area = document.querySelector(selector);return area.scrollWidth <= area.clientWidth + 1 && !area.scrollLeft;
  })`));
  await capture?.('providers-search-960');
  await press('Escape');
  assert.ok(await read(`document.activeElement.matches('${combo} summary') && !document.querySelector('.combo[open]')`));
  const remove = selector + ' [data-provider-delete]';
  await read(`document.querySelector(${JSON.stringify(remove)}).scrollIntoView({block:'center'})`);
  const trash = await read(`(() => {const r=document.querySelector(${JSON.stringify(remove)}).getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`);
  page.sendInputEvent({ type:'mouseMove', ...trash });
  await wait(220);
  assert.equal(await read('document.querySelector(' + JSON.stringify(remove) + ').matches(":hover")'), true);
  await capture?.('providers-delete-hover-960');
  await click(remove);
  await until('!!document.querySelector(".provider-removal[open]")', '删除确认');
  assert.match(await read('document.querySelector(".provider-removal").textContent'), /Miku 用的模型.*工作用的模型（跟随 Miku）/s);
  assert.equal(await read('document.activeElement.value'), 'cancel');
  await capture?.('providers-delete-960');
  await press('Escape');
  await until('!document.querySelector(".provider-removal")', '取消删除');
  assert.ok(await read('!!' + row));
  await click(remove);
  await until('!!document.querySelector(".provider-removal[open]")', '再次删除确认');
  await click('.provider-removal button[value=delete]');
  await until('!' + row, '删除后列表刷新');
  assert.match(await read('document.querySelector("[data-role=companion] summary").textContent'), /需重新选择/);
  assert.match(await read('document.querySelector("[data-role=worker] summary").textContent'), /需重新选择/);
  assert.equal(await read('document.querySelectorAll("[data-provider-delete]").length'), 1);
  await capture?.('providers-removed-960');

  // Exercise every catalog entry at minimum size without starting a real login.
  const presets = (await apply('/desktop-providers')).native;
  for (const preset of presets) {
    await click('[data-add-provider]');
    await click('.more-providers summary');
    const entry = '[data-native="' + preset.id + '"]';
    assert.ok(await read('document.querySelector(' + JSON.stringify(entry) + ')?.checkVisibility()'), preset.id);
    if (!preset.configured) {
      const label = preset.methods.includes('oauth') ? (preset.methods.includes('api_key') ? 'API/账号登录' : '账号登录') : 'API';
      assert.equal(await read('document.querySelector(' + JSON.stringify(entry + ' span') + ').textContent'), label, preset.id);
    }
    await click(entry);
    if (preset.id === 'openai-codex') {
      assert.ok(await read('!document.querySelector(".model-directory").checkVisibility()'));
      if (capture) {
        await wait(300);
        await capture('codex-login-960');
      }
    }
    const fields = await read(`(() => {
      const form = document.querySelector('form.connection-form'), page = form.closest('.pg');
      return { key: !!form.querySelector('[data-secret]'), login: !!form.querySelector('[data-oauth]'),
        models: form.querySelectorAll('.model-directory-row').length, fits: page.scrollWidth <= page.clientWidth };
    })()`);
    assert.deepEqual(fields, { key: preset.methods.includes('api_key'), login: preset.methods.includes('oauth'),
      models: preset.models.length, fits: true }, preset.id);
    await click('[data-cancel]');
  }
  // Exercise the real login controls without opening a browser or touching credentials.
  const logins = presets.filter(p => p.methods.includes('oauth')).map(p => p.id);
  const results = await read(`(async () => {
    const { bindAccount, accountFields } = await import('./ui/provider-login.js');
    const run = async (id, alternate) => {
      const form = document.createElement('form'), p = { id };
      form.innerHTML = accountFields(p) + '<input data-model>';
      const device = id === 'radius' ? 'device-code' : 'device_code';
      let request = ['openai-codex','radius'].includes(id)
        ? { id:'choice', options:[{value:'browser'},{value:device}] }
        : id === 'github-copilot' ? { id:'domain', kind:'input' } : undefined;
      const answers = [], opened = [];
      let reads = 0, completed = 0;
      const api = async (path, data) => {
        if (path === '/auth/login') return { flowId:id };
        if (path === '/auth/answer') { answers.push(data.value); request = undefined; return; }
        if (path !== '/auth') throw Error(path);
        if (request) return { flowId:id, status:'running', request, messages:[] };
        const code = alternate || ['github-copilot','xai','meta','kimi-coding'].includes(id) ? 'DEMO' : undefined;
        return { flowId:id, status:++reads > 2 ? 'done' : 'running', link:{url:'https://example.com/login',code},
          messages:['https://example.com/not-login'], request:reads===2 && !code ? {id:'manual',title:'回调',secret:true} : undefined };
      };
      const cleanup = bindAccount(form,p,api,{ shell:{ open:async url=>opened.push(url) } },()=>{},async()=>{completed++});
      await form.querySelector(alternate ? '[data-alternate]' : '[data-oauth]').onclick();
      cleanup();
      return {id,alternate,answers,opened,completed};
    };
    return Promise.all([...(${JSON.stringify(logins)}).map(id=>run(id,false)),run('openai-codex',true),run('radius',true)]);
  })()`);
  for (const {id,alternate,answers,opened,completed} of results) {
    assert.deepEqual(opened,['https://example.com/login'],id);
    assert.equal(completed,1,id);
    assert.deepEqual(answers, id === 'github-copilot' ? [''] : ['radius','openai-codex'].includes(id)
      ? [alternate ? (id === 'radius' ? 'device-code' : 'device_code') : 'browser'] : [],id);
  }
  console.log('模拟账号授权通过', logins.join(', '));
  await checkExpiredLogin();

  // A saved login that can no longer renew: offline, rejected, then signed in again. Loopback only.
  async function checkExpiredLogin() {
    writeFileSync(join(dir, 'pi', 'auth.json'), JSON.stringify({ [account]: { type: 'oauth', gateway: new URL(fixture.baseUrl).origin,
      access: 'old-access', refresh: 'old-refresh', expires: 0 } }));
    await apply('/desktop-model', { role: 'companion', provider: account, id: account });
    window.setContentSize(1280, 800);
    const loaded = new Promise(resolve => page.once('did-finish-load', resolve));
    page.reload();
    await loaded;
    await until(`document.querySelector('#loading').hidden && document.querySelector('#connect').hidden && !document.body.classList.contains('opening')`, '账号模型就绪');
    const say = text => read(`(() => {
      if (document.querySelector('#chat').classList.contains('closed')) document.querySelector('#chat-open').click();
      const input = document.querySelector('#input');
      input.value = ${JSON.stringify(text)};
      input.dispatchEvent(new Event('input', {bubbles:true}));
      document.querySelector('#send-btn').click();
    })()`);
    const shows = text => `document.querySelector('#stream').textContent.includes(${JSON.stringify(text)})`;
    const link = '#stream a[data-href="miku:settings/model"]';
    const item = '.provider-row:has([data-provider-edit="' + account + '"])';
    const state = `document.querySelector(${JSON.stringify(item + ' [data-provider-status]')})?.textContent`;

    await say('在吗');
    await until(shows('连不上登录服务，暂时无法续期登录。请检查网络后重试。'), '断网提示', 40000); // Pi retries a dropped connection first
    assert.equal(await read(`!!document.querySelector('${link}')`), false, '断网不能引导去改模型设置');
    assert.equal((await apply('/desktop-providers')).native.find(p => p.id === account).loginExpired, undefined);

    fixture.login.renewal = 401;
    await say('再试试');
    await until(shows('本地账号 登录已失效，请重新登录。'), '登录失效提示');
    await click(link);
    await until(state + "?.includes('登录已失效，需要重新登录')", '设置标出登录失效');
    await capture?.('login-expired-settings');
    await click(item + ' [data-provider-check]');
    await click('.provider-check:popover-open [data-model]');
    await until(`document.querySelector('.provider-check:popover-open [data-model-result]').textContent.includes('本地账号 登录已失效，请重新登录。')`, '测试模型提示登录失效');
    await press('Escape');

    await click(item + ' [data-provider-edit]');
    const flow = "document.querySelector('[data-auth-flow]')";
    assert.equal(await read("document.querySelector('[data-oauth]').textContent"), '重新登录');
    assert.match(await read(flow + '.textContent'), /登录已失效/);
    await capture?.('login-expired-editor');
    await click('[data-oauth]');
    await until(`!!document.querySelector('[data-auth-flow] select')`, '登录方式');
    assert.equal(await read(flow + ".classList.contains('bad')"), false, '重新登录时不能留着失败的样子');
    await read(`(() => { ${flow}.querySelector('select').value = 'browser'; ${flow}.querySelector('select + button').click(); })()`);
    // Stand in for the browser: approve by calling the loopback address this sign-in is waiting on.
    let started;
    for (const end = Date.now() + 15000; !(started = (await apply('/auth')).link); await wait(70)) if (Date.now() > end) throw Error('等不到登录链接');
    const authorize = new URL(started.url), back = new URL(authorize.searchParams.get('redirect_uri'));
    assert.equal(back.hostname, '127.0.0.1');
    back.searchParams.set('code', 'fixture');
    back.searchParams.set('state', authorize.searchParams.get('state'));
    await fetch(back);
    await until(flow + "?.textContent.includes('已登录')", '重新登录完成');
    await click('[data-nav=back]');
    await until(state + "?.includes('已登录')", '失效状态清除');
    await click('#ws [data-nav=close]');
    await say('现在呢');
    await until(shows('登录好啦'), '重新登录后恢复聊天');
    console.log('登录失效、断网和重新登录通过');
  }
}
