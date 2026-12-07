import { modelLimit } from '../../dist/model-limits.js';
import { escapeHtml as esc } from './markdown.js';

const protocols = [['openai-completions', 'OpenAI Chat Completions'], ['openai-responses', 'OpenAI Responses'], ['anthropic-messages', 'Anthropic Messages']];
const option = (value, label) => `<option value="${esc(value)}">${esc(label)}</option>`;
const authorization = { api_key: 'API Key', oauth: 'OAuth' };
const ref = model => model.provider + '/' + model.id;

export async function connectionForm(pg, { api, desktop, picker, edit, signal }) {
  let providers = await api('/desktop-providers');
  if (signal.aborted) return;
  let unmount;
  const replace = html => { unmount?.(); unmount = undefined; pg.innerHTML = html; };
  signal.addEventListener('abort', () => unmount?.(), { once: true });
  const $ = s => pg.querySelector(s);
  const renderStatus = (p, custom) => [p.hasKey ? '已配置密钥' : p.authenticated ? '凭据已就绪' : custom ? '未配置密钥' : '未登录',
    p.tested && '模型测试成功 · ' + p.tested].filter(Boolean).join(' · ');

  function home() {
    const list = [...providers.relays.map(p => [p, true]), ...providers.native.filter(p => p.configured).map(p => [p, false])];
    replace(`<div class="provider-settings">
      <details class="current-model"><summary>当前模型 <strong data-current-model></strong></summary>
      <div class="fld"><input type="search" aria-label="搜索模型" data-search-models placeholder="搜索已启用模型"></div>
      <div class="settings-model-list"></div><small data-selection-note role="status"></small></details>
      <div class="provider-list">${list.map(([p, custom]) => `<div class="provider-row">
        <div><b>${esc(p.name)}</b>${custom ? '<small> · 自定义</small>' : ''}<span><i class="provider-dot ${p.hasKey || p.authenticated ? 'ready' : ''}"></i>${esc(renderStatus(p, custom))}</span></div>
        <button class="b2" data-provider-edit="${esc(p.id)}">编辑</button>${custom ? `<button class="b2 danger" data-provider-delete="${esc(p.id)}">删除</button>` : ''}</div>`).join('')}</div>
      <button class="b1" data-add-provider>＋ 添加模型提供商</button><p data-provider-note role="status"></p></div>`);
    const openModel = m => openProvider(m.provider, m.id);
    unmount = picker.mount($('[data-search-models]'), $('.settings-model-list'), $('[data-selection-note]'), openModel, active => {
      const label = $('[data-current-model]');
      label.textContent = active?.id ?? '请选择';
    });
    for (const button of pg.querySelectorAll('[data-provider-edit]')) button.onclick = () => openProvider(button.dataset.providerEdit);
    for (const button of pg.querySelectorAll('[data-provider-delete]')) button.onclick = async () => {
      if (!window.confirm('删除后会从桌面模型选择器移除此提供商。若当前对话使用它，请改选模型。已在进行的事仍会沿用原模型及凭据。')) return;
      const note = $('[data-provider-note]');
      try { await api('/connections/delete', { provider: button.dataset.providerDelete }); await updateHome(); }
      catch (error) { if (note) note.textContent = error.message; }
    };
    $('[data-add-provider]').onclick = add;
  }

  async function updateHome() {
    [providers] = await Promise.all([api('/desktop-providers'), picker.refresh()]);
    if (!signal.aborted) home();
  }
  function add() {
    replace(`<div class="provider-chooser"><button type="button" class="b2" data-back>‹ 返回</button>
      <div class="provider-choices">
        <button type="button" data-add-native><strong>使用 Pi 预设</strong><span>从内置提供商中选择，填写凭据即可配置</span></button>
        <button type="button" data-add-custom><strong>自定义模型 API</strong><span>连接中转站或自建服务，按地址获取模型</span></button>
      </div></div>`);
    $('[data-back]').onclick = home;
    $('[data-add-custom]').onclick = () => editor(false);
    $('[data-add-native]').onclick = () => editor(true, providers.native.find(p => !p.configured) ?? providers.native[0]);
  }

  function openProvider(id, model) {
    const relay = providers.relays.find(p => p.id === id);
    const native = providers.native.find(p => p.id === id);
    if (relay || native) editor(!relay, relay ?? native, model, true);
  }

  function editor(native, provider, focusModel, editing = false) {
    if (native && !provider) return add();
    replace(`<form class="connection-form">
      <h3>${native ? '第三方提供商 · Pi 预设' : '自定义模型 API'}</h3>
      ${native ? `<div class="fld"><label>提供商<select data-provider ${editing ? 'disabled' : ''}>${providers.native.map(p => option(p.id, p.name)).join('')}</select></label></div>
        <p class="from" data-auth-methods></p>` : `<div class="fld"><label>显示名称<input required data-name value="${esc(provider?.name ?? '')}"></label></div>
        <div class="fld"><label>API 地址<input required data-endpoint value="${esc(provider?.baseUrl ?? '')}" placeholder="https://…/v1"></label></div>
        <div class="fld"><label>协议<select data-protocol>${protocols.map(([id, name]) => option(id, name)).join('')}</select></label></div>`}
      <div class="fld" data-key><label>API Key<input data-secret type="password" autocomplete="off" placeholder="${provider?.hasKey ? '留空沿用已有密钥' : '输入此提供商的密钥'}"></label></div>
      ${native && provider.methods.includes('oauth') ? '<button type="button" class="b2" data-oauth>使用 OAuth 登录</button><div data-auth-flow></div>' : ''}
      ${native ? '' : `<div class="connection-actions"><button type="button" class="b2" data-refresh>获取可用模型</button></div>
      <div class="fld manual-model"><label for="manual-model-id">手动添加 ID</label>
        <div><input id="manual-model-id" data-model autocomplete="off" spellcheck="false"><button type="button" class="b2" data-add-model>添加</button></div></div>`}
      <div class="fld"><label>常用模型<input type="search" data-candidate-search placeholder="搜索候选模型"></label>
      <small data-count></small><div class="candidate-list"></div></div>
      <datalist id="connection-bases"></datalist>
      <div class="connection-actions"><button type="submit" class="b1">保存</button><button type="button" class="b2" data-cancel>取消</button>
      ${editing ? '<button type="button" class="b2" data-test>测试已保存模型</button>' : ''}</div>
      <p data-note role="status"></p></form>`);
    const form = $('form'), rows = new Map(), auth = $('[data-auth-flow]');
    const baseModels = new Map(providers.native.flatMap(p => p.models.map(m => [p.id + '/' + m.id, { ...m, provider: p.id }])));
    if (native) {
      $('[data-provider]').value = provider.id;
      $('[data-provider]').onchange = event => editor(true, providers.native.find(p => p.id === event.target.value));
      $('[data-key]').hidden = !provider.methods.includes('api_key');
      $('[data-auth-methods]').textContent = '认证方式 · ' + (provider.methods.map(m => authorization[m]).join(' / ') || '沿用 Pi 配置');
    } else {
      $('[data-protocol]').value = provider?.api ?? protocols[0][0];
      $('#connection-bases').innerHTML = [...baseModels.keys()].map(key => option(key, key)).join('');
    }
    const note = message => { form.querySelector('[data-note]').textContent = message; };
    const data = () => native ? { provider: provider.id, apiKey: $('[data-secret]').value } : {
      id: provider?.id, name: $('[data-name]').value, baseUrl: $('[data-endpoint]').value,
      api: $('[data-protocol]').value, apiKey: $('[data-secret]').value,
    };
    let lastFetch, oauthActive = false, revealed, fieldNumber = 0;
    const names = new Map(provider?.models?.map(m => [m.id, m.name]) ?? []);
    let matches = new Map(provider?.matches?.map(m => [m.id, m]) ?? []);
    let metadata = provider?.metadata ?? {};
    const saved = new Map(provider?.manual.map(m => [m.id, m]) ?? []);
    const enabled = new Set(provider?.enabled ?? []);
    const count = () => {
      const query = $('[data-candidate-search]').value.trim().toLowerCase();
      let checked = 0, visible = 0;
      for (const [id, row] of rows) {
        checked += Number(row.querySelector('[data-enable]').checked);
        const matchesSearch = [id, names.get(id)].join(' ').toLowerCase().includes(query);
        row.hidden = row !== revealed && !matchesSearch;
        visible += Number(matchesSearch);
      }
      $('[data-count]').textContent = '已选 ' + checked + ' 项 · ' + (query ? visible + '/' : '') + rows.size + ' 个候选';
    };
    function limitsFor(id, reference) {
      const pi = baseModels.get(reference || (native ? provider.id + '/' + id : '')) ?? matches.get(id)?.limits;
      if (pi) return { contextWindow: pi.contextWindow, maxTokens: pi.maxTokens, label: 'Pi 模型' };
      const remote = Object.hasOwn(metadata, id) && metadata[id];
      return remote ? { ...remote, label: '服务商目录' } : { contextWindow: 512000, maxTokens: 256000, label: '建议值，需按服务商规格确认', suggested: true };
    }
    function showParameters(row, open) {
      row.querySelector('.candidate-params').hidden = !open;
      row.querySelector('[data-expand-model]').setAttribute('aria-expanded', String(open));
    }
    function append(id, manual = false, checked = false) {
      if (rows.has(id)) return rows.get(id);
      const m = saved.get(id), row = document.createElement('div');
      row.className = 'model-candidate';
      row.dataset.id = id;
      row.dataset.manual = String(manual);
      const field = 'candidate-model-' + ++fieldNumber;
      row.innerHTML = `<div class="candidate-heading">
        <label class="candidate-check"><input type="checkbox" id="${field}" data-enable aria-label="${esc('启用 ' + id)}"></label>
        <label for="${field}" class="candidate-name"><span>${esc(id)}</span><small data-match></small></label>
        <button type="button" class="candidate-expand" data-expand-model aria-label="${esc(id + ' 的模型参数')}" aria-controls="${field}-params" aria-expanded="false"></button>
        </div><div id="${field}-params" class="candidate-params" hidden>
        ${native ? '' : '<label>Pi 基础模型<input data-base list="connection-bases" placeholder="提供商/模型 ID"></label><select hidden data-conflict aria-label="同名候选"></select>'}
        <div class="model-limit-fields"><label>上下文窗口<input data-context placeholder="继承"><small data-context-error></small></label>
        <label>最大输出<input data-max placeholder="继承"><small data-max-error></small></label></div>
        <small data-recommendation></small><button type="button" class="b2" data-use-suggestion>采用并确认能力</button>
        <label data-explicit-label><input type="checkbox" data-explicit>手动指定输入及推理能力</label>
        <div data-capabilities><label><input type="checkbox" data-image>图片输入</label><label><input type="checkbox" data-reason>推理</label></div>
        </div>`;
      const f = s => row.querySelector(s);
      f('[data-enable]').checked = checked;
      f('[data-expand-model]').onclick = () => showParameters(row, f('.candidate-params').hidden);
      f('[data-context]').value = m?.contextWindow ?? '';
      f('[data-max]').value = m?.maxTokens ?? '';
      f('[data-explicit]').checked = Boolean(m?.input || m?.reasoning !== undefined);
      f('[data-image]').checked = m?.input?.includes('image') ?? false;
      f('[data-reason]').checked = m?.reasoning ?? false;
      if (!native) f('[data-base]').value = m?.base ? ref(m.base) : '';
      const reference = () => f('[data-base]')?.value.trim() || '';
      const refresh = () => {
        const hint = limitsFor(id, reference()), match = matches.get(id);
        f('[data-recommendation]').textContent = hint.label + ' · ' + hint.contextWindow + ' / ' + hint.maxTokens;
        f('[data-use-suggestion]').hidden = !hint.suggested && !!(native || reference() || match?.limits || f('[data-explicit]').checked);
        f('[data-capabilities]').hidden = !f('[data-explicit]').checked;
        f('[data-match]').textContent = !native && !reference() && !match?.limits && !f('[data-explicit]').checked
          ? match?.candidates?.length ? '能力有冲突' : '待匹配' : '';
        if (!native) {
          f('[data-conflict]').hidden = !match?.candidates?.length;
          f('[data-conflict]').innerHTML = option('', '选择同名候选') + (match?.candidates ?? []).map(c => option(ref(c), ref(c))).join('');
        }
      };
      function readLimits(normalize = false) {
        const read = (input, error) => {
          const el = f(input);
          let value;
          try { value = modelLimit(el.value); f(error).textContent = ''; if (normalize) el.value = value ?? ''; }
          catch (problem) { f(error).textContent = problem.message; throw problem; }
          return value;
        };
        const contextWindow = read('[data-context]', '[data-context-error]'), maxTokens = read('[data-max]', '[data-max-error]');
        const hint = limitsFor(id, reference());
        if ((maxTokens ?? hint.maxTokens) > (contextWindow ?? hint.contextWindow)) {
          const message = '最大输出不能超过上下文窗口';
          f('[data-max-error]').textContent = message;
          throw Error(message);
        }
        return { contextWindow, maxTokens };
      }
      row.readModel = () => {
        const limits = readLimits(true), base = baseModels.get(reference());
        if (reference() && !base) throw Error('请选择目录中的 Pi 基础模型');
        if (row.dataset.manual !== 'true' && !base && !limits.contextWindow && !limits.maxTokens && !f('[data-explicit]').checked) return;
        return { id, ...limits, base: base && { provider: base.provider, id: base.id },
          ...(f('[data-explicit]').checked ? { reasoning: f('[data-reason]').checked, input: f('[data-image]').checked ? ['text', 'image'] : ['text'] } : {}) };
      };
      row.refreshModel = refresh;
      f('[data-enable]').onchange = count;
      f('[data-explicit]').onchange = refresh;
      if (!native) {
        f('[data-base]').onchange = refresh;
        f('[data-conflict]').onchange = () => { f('[data-base]').value = f('[data-conflict]').value; refresh(); };
      }
      for (const input of [f('[data-context]'), f('[data-max]')]) input.onblur = () => { try { readLimits(true); } catch { /* Field explains the error. */ } };
      f('[data-use-suggestion]').onclick = () => {
        const hint = limitsFor(id, reference());
        f('[data-context]').value = hint.contextWindow;
        f('[data-max]').value = hint.maxTokens;
        f('[data-explicit]').checked = true;
        refresh();
      };
      rows.set(id, row);
      $('.candidate-list').append(row);
      refresh();
      return row;
    }
    const originals = new Set(native ? names.keys() : provider?.discovered ?? []);
    for (const id of new Set([...originals, ...enabled, ...saved.keys()])) append(id, !native && !originals.has(id), enabled.has(id));
    $('[data-candidate-search]').oninput = () => { revealed = undefined; count(); };
    count();
    if (focusModel && rows.has(focusModel)) {
      const row = rows.get(focusModel);
      showParameters(row, true);
      row.querySelector('[data-expand-model]').focus();
    }
    let busy = false;
    const run = async fn => {
      if (busy) return;
      busy = true; form.inert = true;
      try { await fn(); } catch (error) { note(error.message); }
      finally { busy = false; form.inert = false; }
    };
    $('[data-cancel]').onclick = () => { if (oauthActive) void api('/auth/cancel', {}).catch(() => {}); home(); };
    if (!native) {
      const addModel = () => {
        const input = $('[data-model]'), id = input.value.trim();
        if (!id) return;
        const existing = rows.get(id);
        revealed = existing ?? append(id, true, true);
        if (!existing) showParameters(revealed, true);
        input.value = '';
        count();
        revealed.scrollIntoView({ block: 'nearest' });
        revealed.querySelector('[data-expand-model]').focus({ preventScroll: true });
      };
      $('[data-model]').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addModel(); } };
      $('[data-add-model]').onclick = addModel;
      $('[data-refresh]').onclick = () => run(async () => {
        note('正在获取目录…');
        const draft = data(), result = await api('/connections/discover', draft);
        lastFetch = { draft, result };
        metadata = result.metadata;
        matches = new Map(result.matches.map(m => [m.id, m]));
        for (const id of result.ids) append(id);
        for (const [id, row] of rows) {
          // Keep enabled and manually added models even if a page stops listing them.
          if (!result.ids.includes(id) && !row.querySelector('[data-enable]').checked && row.dataset.manual !== 'true' && !saved.has(id)) {
            row.remove(); rows.delete(id);
          } else {
            if (!result.ids.includes(id) && row.querySelector('[data-enable]').checked) row.dataset.manual = 'true';
            row.refreshModel();
          }
        }
        count(); note('获取到 ' + result.ids.length + ' 个模型，已保留勾选。');
      });
    }
    if ($('[data-test]')) $('[data-test]').onclick = () => run(async () => {
      const active = picker.selected();
      const id = provider.enabled.includes(active?.id) && active.provider === provider.id ? active.id : provider.enabled.find(id => picker.find(provider.id, id)?.available);
      if (!id) throw Error('请先保存并启用可用模型');
      await api('/desktop-model/test', { provider: provider.id, id });
      note('模型测试成功 · ' + id);
      providers = await api('/desktop-providers');
    });
    form.onsubmit = event => {
      event.preventDefault();
      void run(async () => {
        const draft = data(), list = [...rows.values()], models = [];
        for (const row of list) {
          try { const model = row.readModel(); if (model) models.push(model); }
          catch (error) { row.hidden = false; showParameters(row, true); throw error; }
        }
        const input = { ...draft, enabled: list.filter(row => row.querySelector('[data-enable]').checked).map(row => row.dataset.id), models };
        if (lastFetch && ['apiKey', 'baseUrl', 'api'].every(k => lastFetch.draft[k] === draft[k])) {
          Object.assign(input, { discovered: lastFetch.result.ids, metadata: lastFetch.result.metadata });
        }
        await api(native ? '/connections/preset' : '/connections', input);
        await updateHome();
      });
    };
    if (auth) {
      const oauth = $('[data-oauth]');
      const cancelAuth = () => { if (oauthActive) void api('/auth/cancel', {}).catch(() => {}); };
      unmount = cancelAuth;
      oauth.onclick = async () => {
        try {
          await api('/auth/login', { provider: provider.id, method: 'oauth' });
          oauth.disabled = true; oauthActive = true;
          let previous = '';
          while (form.isConnected && !signal.aborted) {
            const state = await api('/auth'), signature = JSON.stringify(state);
            if (signature !== previous) {
              previous = signature;
              auth.replaceChildren();
              for (const line of state.messages) {
                const message = document.createElement('p'); message.textContent = line; auth.append(message);
                const url = line.match(/https?:\/\/[^\s]+/)?.[0];
                if (url) { const b = document.createElement('button'); b.type = 'button'; b.textContent = '打开认证网页'; b.onclick = () => void desktop.shell.open(url); auth.append(b); }
              }
              if (state.request) {
                const prompt = state.request, input = document.createElement(prompt.options ? 'select' : 'input');
                if (prompt.options) input.innerHTML = prompt.options.map(o => option(o.value, o.label)).join('');
                else { input.type = prompt.secret ? 'password' : 'text'; input.placeholder = prompt.title; }
                const send = document.createElement('button'); send.type = 'button'; send.textContent = '确认';
                send.onclick = () => void api('/auth/answer', { id: prompt.id, value: input.value }).catch(e => note(e.message));
                auth.append(input, send);
              }
            }
            if (state.status !== 'running') {
              oauthActive = false; note(state.error || 'OAuth 凭据已更新');
              [providers] = await Promise.all([api('/desktop-providers'), picker.refresh()]);
              break;
            }
            await new Promise(resolve => setTimeout(resolve, 450));
          }
        } catch (error) { note(error.message); }
        finally { oauth.disabled = false; }
      };
    }
  }
  if (edit) openProvider(edit.provider, edit.id); else home();
}
