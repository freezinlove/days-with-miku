import { escapeHtml as esc } from './markdown.js';

const protocols = [['openai-completions', 'OpenAI Chat Completions'], ['openai-responses', 'OpenAI Responses'], ['anthropic-messages', 'Anthropic Messages']];
const option = (value, label) => `<option value="${esc(value)}">${esc(label)}</option>`;

// The key input is write-only. Switching rows always clears unsaved credentials.
export async function connectionForm(pg, { api, onModelReady }) {
  const [initial, config] = await Promise.all([api('/connections'), api('/model-config')]);
  let connections = initial;
  const presets = config.presets.filter(p => !connections.some(c => c.id === p.id));
  const baseModels = new Map(presets.flatMap(p => p.models.map(m => [p.id + '/' + m.id, { provider: p.id, id: m.id }])));
  const form = document.createElement('form');
  form.className = 'connection-form';
  const $ = selector => form.querySelector(selector);
  form.innerHTML = `<div class="fld"><label>连接<select data-connection></select></label></div>
    <div class="fld" data-relay><label>名称<input data-name placeholder="我的中转站"></label></div>
    <div class="fld" data-relay><label>协议<select data-protocol>${protocols.map(([id,n]) => option(id,n)).join('')}</select></label></div>
    <div class="fld" data-relay><label>接口地址<input data-endpoint placeholder="https://…/v1"></label></div>
    <div class="fld" data-native hidden><label>服务商<select data-provider>${presets.map(p => option(p.id,p.name)).join('')}</select></label></div>
    <div class="fld"><label>API Key<input data-secret type="password" autocomplete="off"></label></div>
    <div class="connection-actions"><button type="submit" class="b1">保存连接</button><button type="button" class="b2" data-refresh>刷新模型</button></div>
    <div class="fld"><label>模型 ID<input data-model list="connection-models" placeholder="选择或输入模型 ID"></label><datalist id="connection-models"></datalist></div>
    <details data-relay><summary>模型别名与能力</summary>
      <div class="fld"><label>基础模型<input data-base list="connection-bases" placeholder="选择对应的原模型"></label><datalist id="connection-bases"></datalist></div>
      <label><input type="checkbox" data-explicit> 手动指定能力</label>
      <div data-limits hidden><div class="fld"><label>上下文长度<input type="number" min="1" data-context></label></div>
      <div class="fld"><label>最大输出 token<input type="number" min="1" data-max></label></div>
      <label><input type="checkbox" data-image> 支持图像输入</label> <label><input type="checkbox" data-reason> 支持推理</label></div>
    </details>
    <div class="connection-actions"><button type="button" class="b2" data-test>测试所选模型</button><button type="button" class="b2" data-apply>使用此模型</button></div>
    <p data-note role="status"></p>`;
  const choices = $('#connection-models'), select = $('[data-connection]'), model = $('[data-model]'), secret = $('[data-secret]');
  const note = msg => { $('[data-note]').textContent = msg; };
  const current = () => connections.find(c => c.id === select.value);
  const native = () => select.value === 'native';
  const drawConnections = id => {
    select.innerHTML = option('', '新增中转连接') + connections.map(c => option(c.id, c.name)).join('') + option('native', 'Pi 内置服务商');
    select.value = id;
  };
  function loadCapabilities() {
    const m = current()?.manual.find(m => m.id === model.value);
    $('[data-base]').value = m?.base ? m.base.provider + '/' + m.base.id : '';
    $('[data-explicit]').checked = m?.reasoning !== undefined && !!m?.contextWindow && !!m?.maxTokens && !!m?.input;
    $('[data-limits]').hidden = !$('[data-explicit]').checked;
    $('[data-context]').value = m?.contextWindow ?? '';
    $('[data-max]').value = m?.maxTokens ?? '';
    $('[data-image]').checked = m?.input?.includes('image') ?? false;
    $('[data-reason]').checked = m?.reasoning ?? false;
  }
  function load(id) {
    const c = current(), provider = $('[data-provider]').value;
    form.querySelectorAll('[data-relay]').forEach(el => el.hidden = native());
    $('[data-native]').hidden = !native(); $('[data-refresh]').hidden = !c;
    $('[data-name]').value = c?.name ?? ''; $('[data-endpoint]').value = c?.baseUrl ?? '';
    $('[data-protocol]').value = c?.api ?? protocols[0][0];
    $('[data-endpoint]').readOnly = !!c; $('[data-protocol]').disabled = !!c;
    secret.value = ''; secret.placeholder = c?.hasKey || native() ? '已配置时可留空' : '输入此连接的密钥';
    const ids = native() ? presets.find(p => p.id === provider)?.models.map(m => m.id) ?? [] : [...new Set([...(c?.discovered ?? []), ...(c?.manual ?? []).map(m => m.id)])];
    choices.innerHTML = ids.map(i => option(i, i)).join('');
    model.value = id || ids[0] || ''; loadCapabilities(); note('');
  }
  select.onchange = () => load(); $('[data-provider]').onchange = () => load();
  model.oninput = loadCapabilities;
  $('[data-base]').onfocus = () => {
    if (!$('#connection-bases').children.length) $('#connection-bases').innerHTML = [...baseModels.keys()].map(id => option(id,id)).join('');
  };
  $('[data-explicit]').onchange = () => { $('[data-limits]').hidden = !$('[data-explicit]').checked; };

  async function action(kind) {
    const id = model.value.trim();
    const provider = native() ? $('[data-provider]').value : current()?.id;
    if (kind === 'test' || kind === 'apply') {
      if (!provider || !id) throw Error('请先保存连接并选择模型');
      if (secret.value) throw Error('请先保存输入的密钥');
      await api(kind === 'test' ? '/desktop-model/test' : '/desktop-model', { provider, id });
      if (kind === 'apply') onModelReady();
      note(kind === 'test' ? '调用成功。' : '已选择，从下一轮使用。');
      return;
    }
    if (native()) {
      if (secret.value.trim()) await api('/connections/preset', { provider, apiKey: secret.value.trim() });
      secret.value = ''; note('已保存，可测试或使用所选模型。'); return;
    }
    const body = { id: current()?.id, name: $('[data-name]').value, api: $('[data-protocol]').value,
      baseUrl: $('[data-endpoint]').value, refresh: kind === 'refresh', apiKey: secret.value || undefined };
    if (id && kind !== 'refresh') {
      const reference = $('[data-base]').value.trim();
      if (reference && !baseModels.has(reference)) throw Error('请选择目录中的基础模型');
      const manual = { id, base: baseModels.get(reference) };
      if ($('[data-explicit]').checked) Object.assign(manual, {
        input: $('[data-image]').checked ? ['text','image'] : ['text'], reasoning: $('[data-reason]').checked,
        contextWindow: Number($('[data-context]').value), maxTokens: Number($('[data-max]').value),
      });
      body.manual = manual;
    }
    const result = await api('/connections', body);
    secret.value = '';
    connections = await api('/connections'); drawConnections(result.id); load(id);
    note(result.warning ? '连接已保存。' + result.warning : '已保存，可测试或使用所选模型。');
  }
  let busy = false;
  async function submit(kind) {
    if (busy) return;
    busy = true; form.inert = true; note(kind === 'test' ? '测试中…' : '处理中…');
    try { await action(kind); } catch (e) { note(e.message); }
    finally { busy = false; form.inert = false; }
  }
  form.onsubmit = e => { e.preventDefault(); void submit('save'); };
  for (const k of ['refresh','test','apply']) $('[data-' + k + ']').onclick = () => void submit(k);
  drawConnections(connections[0]?.id ?? (config.current.kind === 'preset' && config.current.provider ? 'native' : ''));
  if (presets.some(p => p.id === config.current.provider)) $('[data-provider]').value = config.current.provider;
  load(config.current.provider === $('[data-provider]').value && native() ? config.current.model : undefined);
  pg.replaceChildren(form);
}
