import { icon } from './panel.js';
import { feedback } from './settings-feedback.js';
import { orderedModels } from './models.js';

let nextDirectoryId = 0;

export const modelDirectoryFields = `<div class="fld model-directory">
  <div class="fld-head"><label>模型</label><small data-count aria-live="polite"></small>
    <button class="ib" type="button" data-directory-fetch aria-label="刷新模型列表">${icon('refresh')}</button>
  </div>
  <div data-directory-status role="status"></div>
  <button type="button" class="b2" data-picked hidden><span></span>${icon('back')}</button>
  <div class="model-picker">
    <div class="model-filter">
      <input data-model aria-label="搜索或输入模型 ID" placeholder="搜索或输入模型 ID" autocomplete="off" spellcheck="false">
      <button class="ib" type="button" data-directory-clear aria-label="清除搜索" hidden>${icon('x')}</button>
    </div>
    <small hidden data-directory-required class="bad" role="status"></small>
    <div class="model-directory-list" role="listbox" aria-label="模型候选" tabindex="0"></div>
    <small data-empty hidden></small>
    <button type="button" class="b2" data-add-model hidden></button>
    <div class="model-pick-actions">
      <button type="button" class="b2" data-only aria-pressed="false">仅看已选</button>
      <button type="button" class="b2" data-clear-selection>清空已选</button>
      <button type="button" class="b1" data-confirm-models>确定</button>
    </div>
  </div>
  <small data-model-impact role="status"></small>
</div>`;

export function modelDirectory(form, { api, draft, initial = [], presets = [], single, hasKey, cancelDiscovery, onChange, signal, canDiscover = true, canAddModel = true, accountOnly }) {
  const $ = selector => form.querySelector(selector);
  const directoryId = 'model-directory-' + ++nextDirectoryId;
  const input = $('[data-model]'), selected = new Set(initial);
  const picker = $('.model-picker'), picked = $('[data-picked]'), count = $('[data-count]');
  const only = $('[data-only]'), clearSelection = $('[data-clear-selection]'), confirm = $('[data-confirm-models]');
  const empty = $('[data-empty]');
  $('.model-pick-actions').hidden = single;
  $('.model-directory label').textContent = single ? '模型' : '模型（可多选）';
  const required = $('[data-directory-required]');
  required.id = directoryId + '-required';
  const list = $('.model-directory-list'), addButton = $('[data-add-model]');
  const fetchButton = $('[data-directory-fetch]'), status = $('[data-directory-status]');
  const clear = $('[data-directory-clear]');
  list.id = directoryId;
  input.id = directoryId + '-input';
  $('.model-directory label').htmlFor = input.id;
  input.setAttribute('aria-controls', directoryId);
  const report = (text, tone) => feedback(status, text, tone);
  const allowManual = canAddModel, allowRefresh = canDiscover, placeholder = input.placeholder;
  const known = new Map(presets.map(m => [m.id, m]));
  const manual = new Set(), baseline = new Set([...known.keys(), ...initial]);
  let sorted, timer;
  let remote = new Map(), refreshed = false, visible = [], active, sequence = 0, composing = false;
  list.setAttribute('aria-multiselectable', String(!single));
  picker.id = directoryId + '-picker';
  picked.setAttribute('aria-controls', picker.id);
  function expand(open, focus = true) {
    picker.hidden = !open;
    picked.hidden = open;
    if (open) {
      draw(true);
      if (focus) {
        input.focus({ preventScroll:true });
        picker.scrollIntoView({ block:'nearest' });
      }
    } else {
      input.value = '';
      only.setAttribute('aria-pressed', 'false');
      if (focus) picked.focus();
    }
  }
  picked.onclick = () => expand(true);
  confirm.onclick = () => expand(false);
  only.onclick = () => {
    only.setAttribute('aria-pressed', String(only.getAttribute('aria-pressed') !== 'true'));
    draw(true);
  };
  let cleared;
  clearSelection.onclick = () => {
    if (cleared) {
      for (const id of cleared) selected.add(id);
      cleared = undefined;
    } else {
      cleared = [...selected];
      selected.clear();
    }
    only.setAttribute('aria-pressed', 'false');
    change();
    input.focus();
  };

  function setActive(id, scroll = false) {
    active = id;
    const previous = list.querySelector('.active');
    previous?.classList.remove('active');
    const index = visible.findIndex(model => model.id === id);
    const row = list.children[index];
    if (!row) { list.removeAttribute('aria-activedescendant'); return; }
    list.setAttribute('aria-activedescendant', row.id);
    row.classList.add('active');
    if (scroll) list.scrollTop = Math.max(Math.min(list.scrollTop, row.offsetTop), row.offsetTop + row.offsetHeight - list.clientHeight, 0);
  }
  function draw(reset = false) {
    const value = input.value.trim(), needle = value.toLowerCase();
    // A previously saved manual ID must remain selectable after unchecking it.
    const ids = new Set([...sorted, ...baseline, ...selected, ...(canAddModel ? manual : [])]);
    const filtered = only.getAttribute('aria-pressed') === 'true';
    visible = [...ids].filter(id => (!filtered || selected.has(id)) && [id, known.get(id)?.name, remote.get(id)?.name]
      .some(text => text?.toLowerCase().includes(needle))).map(id => remote.get(id) ?? { id });
    const size = selected.size;
    count.textContent = single ? '' : '已选 ' + size + ' 个';
    picked.querySelector('span').textContent = [...selected].slice(0, 2).join('、') + (size > 2 ? '…' : '');
    picked.setAttribute('aria-label', '重新选择模型，' + (count.textContent || picked.textContent));
    picked.title = size > 2 ? '查看或修改已选模型' : picked.textContent;
    if (size) cleared = undefined;
    clearSelection.textContent = cleared ? '撤销清空' : '清空已选';
    clearSelection.disabled = !size && !cleared;
    confirm.disabled = !size;
    only.disabled = !size && !filtered;
    empty.hidden = visible.length > 0 || (!needle && !filtered);
    empty.textContent = filtered ? '没有匹配的已选模型' : '没有找到匹配的模型';
    clear.hidden = !input.value;
    addButton.hidden = filtered || !canAddModel || !value || ids.has(value);
    addButton.textContent = addButton.hidden ? '' : '＋ 使用 ' + value;
    const scroll = reset ? 0 : list.scrollTop;
    list.replaceChildren(...visible.map(({ id, incompatible }, index) => {
      const row = document.createElement('div');
      row.className = 'model-directory-row'; row.id = directoryId + '-option-' + index;
      row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(selected.has(id)));
      if (incompatible && !selected.has(id)) row.setAttribute('aria-disabled', 'true');
      const check = document.createElement('span'); check.className = 'model-directory-check'; check.innerHTML = icon('check');
      const name = document.createElement('span'); name.className = 'model-directory-id'; name.title = name.textContent = id;
      row.title = [id, remote.get(id)?.name, incompatible].filter(Boolean).join(' · ');
      if (single) row.append(name, check);
      else row.append(check, name);
      if (incompatible) {
        const reason = document.createElement('small');
        reason.textContent = incompatible;
        row.append(reason);
      }
      row.onclick = () => { list.focus({ preventScroll: true }); choose(id); };
      return row;
    }));
    list.scrollTop = scroll;
    setActive(!reset && visible.some(m => m.id === active) ? active : visible[0]?.id);
  }
  function change() {
    if (selected.size && !required.hidden) {
      input.removeAttribute('aria-invalid');
      input.removeAttribute('aria-describedby');
      required.hidden = true;
      required.textContent = '';
    }
    draw();
    if (accountOnly?.()) report([...selected].some(id => !baseline.has(id)) ? '请移除新增的自定义模型，或切回 API Key。' : '', 'bad');
    onChange([...selected], remote);
    if (!selected.size && picker.hidden) expand(true, false);
  }
  function choose(id) {
    if (!id) return;
    if (selected.has(id) && !single) selected.delete(id);
    else {
      if (remote.get(id)?.incompatible) return report(remote.get(id).incompatible, 'bad');
      if (single) selected.clear();
      selected.add(id);
    }
    active = id;
    change();
    if (single) expand(false);
  }
  function add() {
    if (!canAddModel || !input.value.trim() || composing) return;
    const ids = single ? [input.value.trim()] : input.value.trim().split(/[\s,，]+/).filter(Boolean);
    const blocked = ids.find(id => remote.get(id)?.incompatible);
    if (blocked) return report(blocked + ' · ' + remote.get(blocked).incompatible, 'bad');
    if (!ids.length) return;
    if (single) selected.clear();
    for (const id of ids) {
      if (!known.has(id) && !remote.has(id)) manual.add(id);
      selected.add(id);
    }
    input.value = '';
    only.setAttribute('aria-pressed', 'false');
    change();
    setActive(ids[0], true);
    if (single) expand(false);
  }
  clear.onclick = () => { input.value = ''; draw(true); input.focus(); };
  addButton.onclick = () => { add(); if (!single) input.focus(); };
  input.oninput = () => draw(true);
  input.oncompositionstart = () => { composing = true; };
  input.oncompositionend = () => { composing = false; draw(); };
  input.onkeydown = event => {
    if (event.isComposing || composing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      const value = input.value.trim();
      if (!value) return;
      if (active) choose(visible.find(m => m.id === value)?.id ?? active);
      else if (!addButton.hidden) add();
    }
    if (event.key === 'ArrowDown' && visible.length) { event.preventDefault(); list.focus(); setActive(active, true); }
  };
  list.onkeydown = event => {
    const index = visible.findIndex(model => model.id === active);
    switch (event.key) {
      case 'ArrowUp': case 'ArrowDown': case 'Home': case 'End': {
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1
          : Math.max(0, Math.min(visible.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
        setActive(visible[next]?.id, true);
        break;
      }
      case ' ': case 'Enter': event.preventDefault(); choose(active); break;
    }
  };
  input.addEventListener('keydown', event => {
    if (event.key === 'Escape' && input.value && !event.isComposing && !composing) {
      event.preventDefault(); event.stopPropagation(); clear.click();
    }
  });

  // Never send a typed key to a different origin, including intermediate
  // hostnames while editing. Saved keys are also bound to the URL by draft().
  const endpoint = $('[data-endpoint]'), secret = $('[data-secret]');
  const original = endpoint?.value.trim();
  function origin() {
    const url = URL.parse(endpoint.value.trim());
    return url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password &&
      !url.search && !url.hash ? url.origin : null;
  }
  let keyOrigin, pending;
  function invalidate() {
    clearTimeout(timer);
    sequence++;
    if (pending) cancelDiscovery?.(pending);
    pending = undefined;
    fetchButton.removeAttribute('aria-busy');
  }
  function schedule(editingAddress = false) {
    invalidate();
    remote.clear(); sorted = orderedModels([...baseline]); refreshed = false;
    report('');
    const restricted = accountOnly?.();

    canAddModel = allowManual && !restricted;
    canDiscover = allowRefresh && !restricted;
    input.placeholder = canAddModel ? placeholder : '搜索预设模型';
    fetchButton.hidden = !canDiscover;
    // Switching credentials is a draft edit. Keep manual choices until the user removes them.
    if (restricted) change();
    else draw(true);
    if (endpoint && keyOrigin && origin() !== keyOrigin) {
      secret.value = '';
      keyOrigin = undefined;
    }
    if (endpoint && hasKey) {
      secret.placeholder = endpoint.value.trim() === original ? '输入新密钥可更换，留空沿用' : '请填写目标地址的 API Key';
    }
    if (!canDiscover) return;
    const data = draft();
    const saved = hasKey && (!endpoint || data.baseUrl === original);
    const ready = !editingAddress && (data.apiKey || saved) && (!endpoint || origin());
    fetchButton.disabled = !ready;
    if (ready) {
      if (endpoint && data.apiKey) keyOrigin = origin();
      timer = setTimeout(refresh, 450);
    }
  }
  form.addEventListener('input', event => {
    if (event.target === endpoint) schedule(true);
    if (event.target === secret) {
      if (endpoint) keyOrigin = secret.value.trim() && origin();
      schedule();
    }
  });
  endpoint?.addEventListener('change', () => schedule());
  $('[data-protocol]')?.addEventListener('change', () => schedule());
  signal.addEventListener('abort', invalidate, {once:true});
  fetchButton.onclick = refresh;
  async function refresh() {
    invalidate();
    if (signal.aborted || !form.isConnected || fetchButton.disabled) return;
    const request = sequence, submitted = draft();
    if (endpoint && submitted.apiKey && keyOrigin !== origin()) return;
    pending = directoryId + '-' + request;
    const current = () => request === sequence && !signal.aborted && form.isConnected;
    fetchButton.disabled = true;
    fetchButton.setAttribute('aria-busy', 'true');
    report('正在获取模型…');
    try {
      const result = await api('/connections/discover', { ...submitted, discoveryId: pending, includeMetadata: true });
      if (!current()) return;
      if (result.unavailable) return report(canAddModel ? '目录不可用，可直接输入模型 ID。' : '目录不可用，请选择预设模型。');
      const metadata = new Map(result.models?.map(model => [model.id, model]));
      remote = new Map(result.ids.map(id => [id, metadata.get(id) ?? {id}]));
      refreshed = true;
      sorted = orderedModels([...new Set([...remote.keys(), ...baseline])], remote);
      draw();
      report(result.ids.length ? '' : '目录为空，可直接输入模型 ID。');
    } catch (error) {
      if (current()) report((canAddModel ? '目录获取失败，仍可手动输入。' : '') + error.message, 'bad');
    } finally {
      if (current()) { pending = undefined; fetchButton.disabled = false; fetchButton.removeAttribute('aria-busy'); }
    }
  };
  schedule();
  change();
  if (selected.size) expand(false, false);
  return {
    refreshAccess: () => schedule(),
    ids: () => [...selected],
    changed: () => selected.size !== initial.length || initial.some(id => !selected.has(id)),
    // Omission lets the backend discover limits for a manually entered relay ID.
    catalog: () => refreshed ? [...selected].map(id => remote.get(id)).filter(Boolean) : undefined,
    requireSelection() {
      if (picker.hidden) expand(true, false);
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', required.id);
      required.hidden = false;
      required.textContent = canAddModel ? '请至少选择一个模型，或输入完整模型 ID 后按回车。' : '请至少选择一个模型。';
      required.scrollIntoView({ block: 'center', inline: 'nearest' });
      input.focus({ preventScroll: true });
    },
  };
}
