export function modelPicker({ store, api, onSelected }) {
  const $ = id => document.getElementById(id);
  const dock = $('model-dock'), pop = $('model-pop'), trigger = $('model-trigger'), search = $('model-search');
  const list = $('model-list'), control = $('thinking-control'), slider = control.querySelector('input');
  const output = control.querySelector('output'), note = $('model-note');
  let catalog = { models: [] }, connections = [], version = 0, busy = false, pendingRun;
  const main = () => store.state.sessions.get(store.state.companionId);
  const selected = () => main()?.model ?? catalog.selected;
  const same = (a, b) => a?.id === b?.id && a?.provider === b?.provider;
  const chosen = () => catalog.models.find(m => same(m, selected()));
  const labels = { off: '关', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' };
  function render() {
    const active = chosen();
    trigger.textContent = active?.id ?? '选择模型';
    const levels = active?.levels ?? [];
    control.hidden = levels.length < 2;
    const level = levels.includes(main()?.thinking) ? main().thinking : active?.defaultThinking;
    slider.min = 0; slider.max = Math.max(0, levels.length - 1);
    slider.value = Math.max(0, levels.indexOf(level));
    output.value = labels[level] ?? level ?? '';
    const groups = new Map(), needle = search.value.trim().toLowerCase();
    for (const m of catalog.models) {
      const c = connections.find(c => c.id === m.provider);
      const name = c?.name || m.provider;
      if (![name, m.id, m.name].join(' ').toLowerCase().includes(needle)) continue;
      if (!groups.has(m.provider)) groups.set(m.provider, { name, models: [] });
      groups.get(m.provider).models.push(m);
    }
    const fragment = document.createDocumentFragment();
    for (const group of groups.values()) {
      const title = document.createElement('small'); title.textContent = group.name; fragment.append(title);
      for (const m of group.models) {
        const button = document.createElement('button');
        button.textContent = m.id; button.title = group.name + ' · ' + m.id;
        button.setAttribute('aria-pressed', String(same(m, active)));
        button.onclick = () => choose(m);
        fragment.append(button);
      }
    }
    if (!groups.size) fragment.append(needle ? '没有匹配的模型' : '请先在设置里添加连接');
    list.replaceChildren(fragment);
  }
  async function refresh() {
    const token = ++version;
    try {
      const [models, saved] = await Promise.all([api('/sessions/' + encodeURIComponent(store.state.companionId) + '/models'), api('/connections')]);
      if (token !== version) return;
      catalog = models; connections = saved; render();
    } catch (error) { if (token === version) note.textContent = error.message; }
  }
  async function choose(model, thinking) {
    if (busy || !model) return;
    busy = true; list.inert = true; slider.disabled = true;
    try {
      const saved = await api('/desktop-model', { provider: model.provider, id: model.id, thinking });
      catalog.selected = saved.model;
      pendingRun = saved.pending ? store.companionRun()?.id : undefined;
      note.textContent = saved.pending ? '下一轮使用' : '已选择';
      onSelected();
      await refresh();
    } catch (error) { note.textContent = error.message; render(); }
    finally { busy = false; list.inert = false; slider.disabled = false; }
  }
  function open() {
    if (!pop.hidden) return;
    pop.hidden = false; trigger.setAttribute('aria-expanded', 'true');
    render();
    void refresh();
  }
  function close() {
    pop.hidden = true; trigger.setAttribute('aria-expanded', 'false'); search.value = '';
  }
  dock.onpointerenter = open; trigger.onclick = open;
  dock.addEventListener('focusin', open);
  dock.onpointerleave = () => { if (!dock.contains(document.activeElement)) close(); };
  dock.addEventListener('focusout', e => { if (!dock.contains(e.relatedTarget) && !dock.matches(':hover')) close(); });
  document.addEventListener('pointerdown', e => { if (!dock.contains(e.target)) close(); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || pop.hidden) return;
    e.preventDefault(); e.stopImmediatePropagation();
    trigger.focus(); close();
  }, true);
  search.oninput = render;
  slider.oninput = () => { output.value = labels[chosen()?.levels[Number(slider.value)]] ?? ''; };
  slider.onchange = () => choose(chosen(), chosen()?.levels[Number(slider.value)]);
  store.subscribe((_state, events) => {
    if (pendingRun && !store.isLive(store.state.runs.get(pendingRun) ?? {})) { pendingRun = undefined; note.textContent = ''; }
    if (!pop.hidden && events.some(e => e.type === 'snapshot' || (e.type === 'session' && e.sessionId === store.state.companionId))) render();
  });
  return { refresh };
}
