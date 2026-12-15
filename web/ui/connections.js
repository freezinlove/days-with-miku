// Settings → 模型: her model, the model for new work, and the services they come from.
import { modelLimit } from '../../dist/model-limits.js';
import { escapeHtml as esc } from './markdown.js';
import { icon } from './panel.js';
import { thinkingLabels } from './models.js';

// Shown first when adding a service; every other built-in service sits under "更多".
const common = ['anthropic', 'openai', 'google', 'deepseek', 'moonshotai-cn', 'zai', 'openrouter', 'minimax-cn'];
const compatible = { 'openai-completions': 'OpenAI 兼容', 'anthropic-messages': 'Anthropic 兼容' };
const option = (value, label, selected = false) => `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
const same = (a, b) => !!a && !!b && a.provider === b.provider && a.id === b.id;

export function connectModel(dialog, options) {
  const pg = dialog.querySelector('.pg'), controller = new AbortController();
  dialog.querySelector('[data-close]').onclick = () => { controller.abort(); dialog.close(); };
  dialog.oncancel = () => controller.abort();
  dialog.onclose = () => {
    if (dialog.open) return;
    controller.abort();
    pg.replaceChildren();
    if (options.models.ready()) document.getElementById('input').focus();
  };
  pg.textContent = '正在读取服务商…';
  dialog.showModal();
  void connectionForm(pg, { ...options, signal: controller.signal, dialog })
    .catch(error => { if (!controller.signal.aborted) pg.textContent = error.message; });
}

export async function connectionForm(pg, { api, desktop, models, edit, signal, dialog }) {
  let providers = await api('/desktop-providers');
  if (signal.aborted) return;
  await models.refresh();
  if (signal.aborted) return;
  let cleanup = [];
  const back = dialog?.querySelector('[data-back]');
  const title = dialog?.querySelector('#connection-title');
  const heading = title?.textContent;
  if (dialog) back.onclick = () => home();
  signal.addEventListener('abort', () => {
    for (const fn of cleanup) fn();
    if (dialog) {
      title.textContent = heading;
      back.hidden = true;
      back.disabled = false;
      back.onclick = null;
    }
  }, { once: true });
  const replace = (html, name) => {
    for (const fn of cleanup) fn();
    cleanup = [];
    pg.innerHTML = html;
    if (dialog) {
      title.textContent = name || heading;
      back.hidden = !name;
      pg.scrollTop = 0;
    }
  };
  const $ = s => pg.querySelector(s);
  const reload = async () => { [providers] = await Promise.all([api('/desktop-providers'), models.refresh()]); };
  const pinned = '已创建的工作（包括排队中和之后续做的工作）仍会使用原来的模型。';
  function impact(provider, keep = []) {
    const { companion, worker } = models.get();
    const removed = model => model && model.provider === provider && !keep.includes(model.id);
    const slots = [];
    if (removed(companion.model)) slots.push('Miku 用的模型');
    if (removed(worker.model ?? companion.model)) slots.push(worker.model ? '工作用的模型' : '工作用的模型（跟随 Miku）');
    return slots.length ? slots.join('、') + '需重新选择。' : '';
  }

  // ---- home: two model slots and the service list ----
  function home(message = '') {
    if (dialog) return chooser();
    const list = [...providers.relays.map(p => [p, true]), ...providers.native.filter(p => p.configured).map(p => [p, false])];
    replace(`<div class="model-settings">
      <div class="model-slots">
        <div class="slot" data-role="companion"><span class="slot-label">Miku 用的模型</span><div class="slot-row" data-slot></div></div>
        <div class="slot" data-role="worker"><span class="slot-label">工作用的模型</span><div class="slot-row" data-slot></div>
          <small>只影响之后新开始的工作</small></div>
        <small data-slot-note role="status"></small>
      </div>
      <div class="provider-head"><b>服务商</b></div>
      <div class="provider-list">${list.length ? list.map(([p, custom]) => `<div class="provider-row">
        <div><b>${esc(p.name)}</b><span><i class="provider-dot ${p.hasKey || p.authenticated ? 'ready' : ''}"></i>${esc(status(p))}</span></div>
        <button class="b2" data-provider-edit="${esc(p.id)}">编辑</button>${custom ? `<button class="b2 danger" data-provider-delete="${esc(p.id)}">删除</button>` : ''}</div>`).join('')
        : '<p class="from">还没有服务商。添加一个，填上 API Key 就能用。</p>'}</div>
      <div><button class="b1" data-add-provider>${icon('plus')}添加服务商</button></div>
      <p class="from" data-provider-note role="status">${esc(message)}</p></div>`);
    const renderSlots = () => {
      for (const slot of pg.querySelectorAll('.slot')) renderSlot(slot.querySelector('[data-slot]'), slot.dataset.role);
    };
    renderSlots();
    cleanup.push(models.subscribe(renderSlots));
    const outside = event => {
      for (const combo of pg.querySelectorAll('.combo[open]')) if (!combo.contains(event.target)) combo.open = false;
    };
    document.addEventListener('pointerdown', outside);
    cleanup.push(() => document.removeEventListener('pointerdown', outside));
    for (const button of pg.querySelectorAll('[data-provider-edit]')) button.onclick = () => openProvider(button.dataset.providerEdit);
    for (const button of pg.querySelectorAll('[data-provider-delete]')) button.onclick = async () => {
      if (!window.confirm('删除这个服务商？\n' + impact(button.dataset.providerDelete) + pinned)) return;
      try { await api('/connections/delete', { provider: button.dataset.providerDelete }); await reload(); if (!signal.aborted) home(); }
      catch (error) { $('[data-provider-note]').textContent = error.message; }
    };
    $('[data-add-provider]').onclick = chooser;
  }

  function status(p) {
    const ready = p.hasKey ? '已连接' : p.authenticated ? '已登录' : '未填写 API Key';
    return p.tested ? ready + ' · 测试通过' : ready;
  }

  // One model choice plus its thinking level. The worker slot can follow her model.
  function renderSlot(row, role) {
    const data = models.get(), slot = data[role] ?? {};
    const follows = role === 'worker' && !slot.model;
    const effective = follows ? data.companion.model : slot.model;
    const chosen = models.find(effective);
    const label = effective && !chosen ? '需重新选择 · ' + (follows ? '跟 Miku 一样' : effective.id)
      : follows ? '跟 Miku 一样' + (chosen ? ' · ' + chosen.id : '') : chosen?.id ?? '请选择模型';
    row.innerHTML = `<details class="combo"><summary>${esc(label)}</summary><div class="menu combo-pop">
      <input type="search" placeholder="搜索模型" aria-label="搜索模型"><div class="combo-list"></div></div></details>
      <div class="think" data-thinking hidden><span>思考</span><div class="seg" role="radiogroup" aria-label="思考强度"></div></div>`;
    const combo = row.querySelector('.combo'), search = row.querySelector('input'), list = row.querySelector('.combo-list');
    const note = text => { const n = $('[data-slot-note]'); if (n) n.textContent = text; };
    const pick = async (model, thinking) => {
      combo.open = false;
      try {
        const result = await models.choose(role, model, thinking);
        note(result.pending && role === 'companion' ? '她这一轮说完后换用' : '');
      } catch (error) { note(error.message); }
    };
    const draw = () => {
      const needle = search.value.trim().toLowerCase();
      const fragment = document.createDocumentFragment();
      if (role === 'worker' && !needle) fragment.append(item('跟 Miku 一样', follows, () => pick(undefined, slot.thinking)));
      for (const group of data.groups) {
        const shown = group.models.filter(m => [group.name, m.id, m.name].join(' ').toLowerCase().includes(needle));
        if (!shown.length) continue;
        const heading = document.createElement('small');
        heading.textContent = group.name;
        fragment.append(heading);
        for (const m of shown) {
          const button = item(m.id, !follows && same(m, slot.model), () => pick(m, slot.thinking), m.available ? '' : '需要 API Key');
          button.disabled = !m.available;
          fragment.append(button);
        }
      }
      if (!fragment.childNodes.length) fragment.append(needle ? '没有匹配的模型' : '先在下面添加服务商');
      list.replaceChildren(fragment);
    };
    search.oninput = draw;
    combo.ontoggle = () => { if (combo.open) { search.value = ''; draw(); search.focus(); } };
    combo.onkeydown = event => { if (event.key === 'Escape') { event.stopPropagation(); combo.open = false; combo.querySelector('summary').focus(); } };

    const levels = chosen?.levels ?? [];
    // Thinking is one row of the levels this model has; it is hidden when there is nothing to choose.
    const think = row.querySelector('[data-thinking]'), seg = think.querySelector('.seg');
    think.hidden = levels.length < 2;
    seg.innerHTML = levels.map(level => `<button type="button" role="radio" aria-checked="${level === slot.thinking}" data-level="${esc(level)}">${esc(thinkingLabels[level] ?? level)}</button>`).join('');
    seg.onclick = event => {
      const level = event.target.closest('[data-level]')?.dataset.level;
      if (level && level !== slot.thinking) pick(follows ? undefined : slot.model, level);
    };
  }

  function item(text, pressed, onClick, hint = '') {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.setAttribute('aria-pressed', String(pressed));
    if (hint) { const span = document.createElement('span'); span.textContent = hint; button.append(span); }
    button.onclick = onClick;
    return button;
  }

  // ---- adding a service ----
  const backButton = `<button type="button" class="b2" data-back>${icon('back')}返回</button>`;
  const testAction = label => `<div class="connection-actions">
    <small>测试会发送一次请求，可能计费。</small><button type="submit" class="b1">${label}</button></div>`;

  function chooser() {
    const known = new Map(providers.native.map(p => [p.id, p]));
    const first = common.map(id => known.get(id)).filter(Boolean);
    const rest = providers.native.filter(p => !common.includes(p.id)).sort((a, b) => a.name.localeCompare(b.name));
    const card = (p, kind) => `<button type="button" data-${kind}="${esc(p.id)}"><strong>${esc(p.name)}</strong>${p.configured ? '<span>已连接</span>' : ''}</button>`;
    const available = dialog ? models.get().groups.flatMap(g => g.models.filter(m => m.available).map(m => ({ provider: g.provider, id: m.id }))) : [];
    replace(`<div class="provider-chooser">
      ${dialog ? '' : backButton}
      ${available.length ? `<form class="connection-form"><div class="fld"><label>已有连接<select>${available.map((m,i) => option(i, m.provider+' / '+m.id)).join('')}</select></label></div>
        ${testAction('测试并使用')}<small data-note role="status"></small></form>` : ''}
      <div class="provider-choices">${first.map(p => card(p, 'native')).join('')}</div>
      ${rest.length ? `<details class="more-providers"><summary>更多服务商</summary><div class="provider-choices">${rest.map(p => card(p, 'native')).join('')}</div></details>` : ''}
      <p class="from">中转站或自建服务</p>
      <div class="provider-choices">${Object.entries(compatible).map(([api, name]) => card({ id: api, name }, 'relay')).join('')}</div>
    </div>`);
    if (!dialog) $('[data-back]').onclick = () => home();
    if (available.length) $('form').onsubmit = event => {
      event.preventDefault();
      const {provider,id} = available[Number($('select').value)];
      const status = $('[data-note]'), note = text => { status.textContent = text; };
      void busy($('.provider-chooser'), note, () => saveAndTest(note, null, provider, id));
    };
    for (const button of pg.querySelectorAll('[data-native]')) button.onclick = () => nativeEditor(known.get(button.dataset.native));
    for (const button of pg.querySelectorAll('[data-relay]')) button.onclick = () => relayEditor({ api: button.dataset.relay });
  }

  function openProvider(id, model) {
    const relay = providers.relays.find(p => p.id === id);
    const native = providers.native.find(p => p.id === id);
    if (relay) relayEditor(relay, model); else if (native) nativeEditor(native, model);
  }

  // The server tests a draft before publishing it. Existing connections only need a test.
  async function saveAndTest(note, data, provider, id, draft) {
    if (dialog && !id) return note('请选择模型');
    note(id ? '正在测试连接…' : '正在保存…');
    let saved;
    try {
      if (data) {
        const path = id ? '/connections/test-and-save' : data.provider ? '/connections/preset' : '/connections';
        saved = await api(path, { ...data, testModel: id });
      }
      else await api('/desktop-model/test', { provider, id });
    } catch (error) {
      if (!signal.aborted) note((id ? '连接未完成：' : '保存未完成：') + error.message);
      return;
    }
    if (signal.aborted) return;
    const target = saved?.id ?? provider;
    if (draft && saved?.id) draft.id = saved.id;
    try {
      if (dialog) {
        await models.choose('companion', { provider: target, id });
        if (!signal.aborted) dialog.close();
        return;
      }
      await reload();
      if (signal.aborted) return;
      if (id && !models.get().companion.model) await models.choose('companion', { provider: target, id });
      if (!signal.aborted) home(id ? '已保存，连接测试通过 · ' + id : '已保存，未测试连接');
    } catch (error) {
      if (!signal.aborted) note((data ? '已保存，' : '') + '更新模型选择失败：' + error.message);
    }
  }

  function editor(name, fields) {
    replace(`<form class="connection-form">
      ${dialog ? '' : backButton + '<h3>' + esc(name) + '</h3>'}
      ${fields}
      ${dialog ? testAction('测试并保存') : '<div class="connection-actions"><button type="submit" class="b1">测试并保存</button><button type="submit" class="b2" data-save-only>仅保存</button><button type="button" class="b2" data-cancel>取消</button></div><small>测试会发送一次请求，可能计费。</small>'}
      <p data-note role="status"></p></form>`, name);
    if (dialog) ($('input') ?? $('[data-oauth],select'))?.focus({preventScroll:true});
    else $('[data-back]').onclick = $('[data-cancel]').onclick = () => home();
  }

  function nativeEditor(p, focusModel) {
    const key = p.methods.includes('api_key'), login = p.methods.includes('oauth');
    const keyId = dialog ? 'connect-key' : 'preset-key';
    editor(p.name, `
      <div class="fld provider-auth">
        ${key ? `<label for="${keyId}">API Key</label>` : ''}
        ${login ? `<button type="button" class="b2" data-oauth>${key ? '或用账号登录' : '用账号登录'}</button>` : ''}
        ${key ? `<input id="${keyId}" data-secret type="password" autocomplete="off" placeholder="${p.hasKey ? '留空沿用已有密钥' : '从服务商控制台复制 API Key'}">` : ''}
        ${login ? '<div data-auth-flow></div>' : ''}
      </div>
      ${dialog ? `<div class="fld"><label>聊天模型<select data-chat-model required>${p.models.map(m => option(m.id,m.id)).join('')}</select></label></div>` : advanced(p.models.map(m => m.id), focusModel)}`);
    const form = $('form'), note = text => { form.querySelector('[data-note]').textContent = text; };
    const overrides = dialog ? null : overrideEditor(form, p.overrides);
    if (focusModel) form.querySelector('.advanced').open = true;
    let flowId, left = false;
    const cancel = () => {
      if (flowId) void api('/auth/cancel', { flowId }).catch(() => {});
      flowId = undefined;
    };
    cleanup.push(() => { left = true; cancel(); });
    form.onsubmit = event => {
      event.preventDefault();
      void busy(form, note, async () => {
        const body = { provider: p.id, apiKey: form.querySelector('[data-secret]')?.value ?? '', overrides: overrides?.read() };
        const testId = dialog ? $('[data-chat-model]').value : models.get().companion.model?.provider === p.id ? models.get().companion.model.id : p.models[0]?.id;
        await saveAndTest(note, body, p.id,
          event.submitter?.hasAttribute('data-save-only') ? undefined : testId);
      });
    };
    const oauth = form.querySelector('[data-oauth]');
    // The login flow may ask questions inside this form, so the form stays interactive.
    if (oauth) oauth.onclick = async () => {
      oauth.disabled = true;
      try {
        const login = await api('/auth/login', { provider: p.id, method: 'oauth' });
        flowId = login.flowId;
        if (left) return cancel();
        const flow = form.querySelector('[data-auth-flow]');
        let previous = '';
        while (!left) {
          const state = await api('/auth'), signature = JSON.stringify(state);
          if (left || state.flowId !== flowId) return;
          if (signature !== previous) { previous = signature; renderAuth(flow, state, note); }
          if (state.status !== 'running') {
            flowId = undefined;
            note(state.error || '登录成功');
            await reload();
            break;
          }
          await new Promise(resolve => setTimeout(resolve, 450));
        }
      } catch (error) { cancel(); if (!left) note(error.message); }
      finally { oauth.disabled = false; }
    };
  }

  function renderAuth(flow, state, note) {
    flow.replaceChildren();
    for (const line of state.messages) {
      const message = document.createElement('p'); message.textContent = line; flow.append(message);
      const url = line.match(/https?:\/\/[^\s]+/)?.[0];
      if (url) { const b = document.createElement('button'); b.type = 'button'; b.className = 'b2'; b.textContent = '打开登录网页'; b.onclick = () => void desktop.shell.open(url); flow.append(b); }
    }
    if (!state.request) return;
    const prompt = state.request, input = document.createElement(prompt.options ? 'select' : 'input');
    if (prompt.options) input.innerHTML = prompt.options.map(o => option(o.value, o.label)).join('');
    else { input.type = prompt.secret ? 'password' : 'text'; input.placeholder = prompt.title; }
    const send = document.createElement('button'); send.type = 'button'; send.className = 'b2'; send.textContent = '确认';
    send.onclick = () => void api('/auth/answer', { id: prompt.id, value: input.value }).catch(e => note(e.message));
    flow.append(input, send);
  }

  function relayEditor(p, focusModel) {
    const editing = Boolean(p.id), openai = p.api !== 'anthropic-messages';
    const ids = [...(p.models ?? [])];
    const format = openai ? `<div class="fld"><label>接口格式<select data-protocol>
      ${option('openai-completions', dialog ? 'Chat Completions' : 'Chat Completions（大多数服务）', p.api !== 'openai-responses')}${option('openai-responses', 'Responses', p.api === 'openai-responses')}</select></label></div>` : '';
    editor(editing ? p.name : compatible[p.api], `
      <div class="fld"><label>接口地址<input required data-endpoint value="${esc(p.baseUrl ?? '')}" placeholder="${openai ? 'https://…/v1' : 'https://…'}" spellcheck="false"></label></div>
      <div class="fld"><label>API Key<input data-secret type="password" autocomplete="off" placeholder="${p.hasKey ? '留空沿用已有密钥' : '粘贴服务商提供的密钥'}"></label></div>
      <div class="fld"><label for="relay-model">模型 ID</label>
        <div class="model-ids" data-ids></div>
        <div class="row"><input id="relay-model" data-model list="relay-model-options" autocomplete="off" spellcheck="false" placeholder="输入或选择模型 ID"><button type="button" class="b2" data-add-model>添加</button></div>
        <datalist id="relay-model-options"></datalist><small data-discover-note></small><small data-model-impact role="status"></small></div>
      ${dialog ? format : `<div class="fld"><label>名称<input data-name value="${esc(p.name ?? '')}" placeholder="留空按地址自动命名"></label></div>
        ${advanced(ids, focusModel, format)}`}`);
    const form = $('form'), note = text => { form.querySelector('[data-note]').textContent = text; };
    if (dialog) $('[data-add-model]').hidden = true;
    const overrides = dialog ? null : overrideEditor(form, p.overrides);
    if (focusModel) form.querySelector('.advanced').open = true;
    const protocol = () => openai ? form.querySelector('[data-protocol]').value : 'anthropic-messages';
    const draft = () => ({ id: p.id, api: protocol(), baseUrl: $('[data-endpoint]').value.trim(), apiKey: $('[data-secret]').value.trim() });

    const drawIds = () => {
      $('[data-ids]').replaceChildren(...ids.map(id => {
        const chip = document.createElement('span');
        chip.className = 'model-id';
        chip.textContent = id;
        const remove = document.createElement('button');
        remove.type = 'button'; remove.className = 'ib'; remove.innerHTML = icon('x'); remove.setAttribute('aria-label', '移除 ' + id);
        remove.onclick = () => { ids.splice(ids.indexOf(id), 1); drawIds(); };
        chip.append(remove);
        return chip;
      }));
      const warning = editing && impact(p.id, ids);
      $('[data-model-impact]').textContent = warning ? '保存后，' + warning + pinned : '';
      overrides?.setIds(ids);
    };
    const addModel = () => {
      const input = $('[data-model]');
      for (const id of input.value.split(/[\s,，]+/).map(s => s.trim()).filter(Boolean)) if (!ids.includes(id)) ids.push(id);
      input.value = '';
      drawIds();
    };
    $('[data-add-model]').onclick = addModel;
    if (!dialog) $('[data-model]').onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); addModel(); } };
    drawIds();

    // The service's model list only feeds autocomplete; pasting an ID always works.
    let discovered = '';
    const discover = async () => {
      const d = draft();
      if (!d.baseUrl || !(d.apiKey || p.hasKey)) return;
      const key = JSON.stringify(d);
      if (key === discovered) return;
      discovered = key;
      const hint = $('[data-discover-note]');
      try {
        const result = await api('/connections/discover', d);
        if (!form.isConnected) return;
        $('#relay-model-options').innerHTML = result.ids.map(id => option(id, id)).join('');
        hint.textContent = !dialog && result.ids.length ? '输入时会提示这个服务的 ' + result.ids.length + ' 个模型' : '';
      } catch {
        if (form.isConnected) hint.textContent = '未获取到列表，请直接填写模型 ID。';
      }
    };
    $('[data-model]').onfocus = () => void discover();

    form.onsubmit = event => {
      event.preventDefault();
      if (dialog) ids.splice(0, ids.length, ...[$('[data-model]').value.trim()].filter(Boolean));
      else addModel();
      if (!ids.length) return note(dialog ? '请填写模型 ID' : '请至少添加一个模型 ID');
      void busy(form, note, () => saveAndTest(note, {
        ...draft(), name: $('[data-name]')?.value.trim(), models: ids, overrides: overrides?.read().filter(o => ids.includes(o.id)),
      }, p.id, event.submitter?.hasAttribute('data-save-only') ? undefined : ids[0], p));
    };
  }

  // ---- 高级: per-model corrections. Empty fields use the catalog, the service, then defaults. ----
  function advanced(ids, focusModel, extra = '') {
    return `<details class="advanced"><summary>高级</summary>${extra}
      <div class="fld"><label>模型参数<select data-override-model>${ids.map(id => option(id, id, id === focusModel)).join('')}</select></label></div>
      <div class="model-limit-fields">
        <label>上下文窗口<input data-context placeholder="自动"></label>
        <label>最大输出<input data-max placeholder="自动"></label>
        <label>图片输入<select data-image>${option('', '自动')}${option('on', '支持')}${option('off', '不支持')}</select></label>
        <label>推理<select data-reason>${option('', '自动')}${option('on', '支持')}${option('off', '不支持')}</select></label>
      </div>
      <small data-limit-error class="bad"></small>
      <small>留空时依次采用模型目录、服务商提供的信息；都没有时按上下文 272K、输出 32K、支持图片、不推理估算。可写 128K、1M 这样的写法。</small></details>`;
  }

  function overrideEditor(form, saved = []) {
    const values = new Map(saved.map(o => [o.id, { ...o }]));
    const select = form.querySelector('[data-override-model]');
    const field = s => form.querySelector(s);
    const flag = value => value === undefined ? '' : value ? 'on' : 'off';
    let current = select.value;
    const show = () => {
      const o = values.get(current) ?? {};
      field('[data-context]').value = o.contextWindow ?? '';
      field('[data-max]').value = o.maxTokens ?? '';
      field('[data-image]').value = o.input ? flag(o.input.includes('image')) : '';
      field('[data-reason]').value = flag(o.reasoning);
    };
    // Reads the visible fields into the current model's entry; throws a readable error on bad numbers.
    const store = () => {
      if (!current) return;
      const error = field('[data-limit-error]');
      error.textContent = '';
      try {
        const contextWindow = modelLimit(field('[data-context]').value), maxTokens = modelLimit(field('[data-max]').value);
        if (contextWindow && maxTokens && maxTokens > contextWindow) throw Error('最大输出不能超过上下文窗口');
        const image = field('[data-image]').value, reason = field('[data-reason]').value;
        const entry = { id: current, contextWindow, maxTokens,
          input: image ? (image === 'on' ? ['text', 'image'] : ['text']) : undefined,
          reasoning: reason ? reason === 'on' : undefined };
        if (Object.values(entry).filter(v => v !== undefined).length > 1) values.set(current, entry); else values.delete(current);
      } catch (problem) {
        error.textContent = current + '：' + problem.message;
        form.querySelector('.advanced').open = true;
        throw problem;
      }
    };
    select.onchange = () => {
      try { store(); } catch { select.value = current; return; }
      current = select.value; show();
    };
    show();
    return {
      read() { store(); return [...values.values()]; },
      setIds(ids) {
        select.innerHTML = ids.map(id => option(id, id, id === current)).join('');
        if (!ids.includes(current)) { current = ids[0]; show(); }
      },
    };
  }

  async function busy(form, note, fn) {
    if (form.inert) return;
    form.inert = true;
    if (back) back.disabled = true;
    try { await fn(); } catch (error) { note(error.message); }
    finally { form.inert = false; if (back && !signal.aborted) back.disabled = false; }
  }

  if (edit) openProvider(edit.provider, edit.id); else home();
}
