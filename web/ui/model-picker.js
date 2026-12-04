// Both surfaces use the same catalog, query and selection.
export function modelPicker({ store, api, onAvailability, onEdit }) {
  const $ = id => document.getElementById(id);
  const dock = $('model-dock'), pop = $('model-pop'), trigger = $('model-trigger');
  const control = $('thinking-control'), slider = control.querySelector('input'), output = control.querySelector('output');
  const views = new Set();
  const labels = { off: '关', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' };
  const status = { conflict: '能力有冲突', unmatched: '待匹配' };
  let catalog = { groups: [] }, query = '', version = 0, busy = false, message = '', pendingRun, selected, thinking;
  const same = (a, b) => !!a && !!b && a.id === b.id && a.provider === b.provider;
  const chosen = () => catalog.groups.find(g => g.provider === selected?.provider)?.models.find(m => same(m, selected));

  function render() {
    const active = chosen();
    trigger.textContent = active?.id ?? '选择模型';
    const levels = active?.levels ?? [];
    control.hidden = levels.length < 2;
    const level = levels.includes(thinking) ? thinking : active?.defaultThinking;
    slider.min = 0; slider.max = Math.max(0, levels.length - 1);
    slider.value = Math.max(0, levels.indexOf(level)); slider.disabled = busy;
    output.value = labels[level] ?? level ?? '';
    const needle = query.trim().toLowerCase();
    for (const { search, list, note, edit, onRender } of views) {
      onRender?.(active);
      if (search.value !== query) search.value = query;
      list.inert = busy;
      note.textContent = message;
      const focused = list.contains(document.activeElement) ? document.activeElement.dataset.modelKey : undefined;
      const fragment = document.createDocumentFragment();
      let restored;
      for (const group of catalog.groups) {
        const models = group.models.filter(m => [group.name, m.id, m.name].join(' ').toLowerCase().includes(needle));
        if (!models.length) continue;
        const heading = document.createElement('small');
        heading.textContent = group.name + ' · ' + (needle ? models.length + '/' : '') + group.total + ' 项';
        fragment.append(heading);
        for (const model of models) {
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.modelKey = JSON.stringify([model.provider, model.id]);
          if (button.dataset.modelKey === focused) restored = button;
          button.textContent = model.id;
          button.title = group.name + ' · ' + model.id;
          button.setAttribute('aria-pressed', String(same(model, selected)));
          if (!model.available) {
            const reason = document.createElement('span');
            reason.className = 'model-match';
            reason.textContent = status[model.match] ?? '需配置凭据';
            button.append(reason);
            button.onclick = () => edit(model);
          } else button.onclick = () => void selectFromList(model);
          fragment.append(button);
        }
      }
      if (!fragment.childNodes.length) fragment.append(needle ? '没有匹配的模型' : '请先在设置里添加连接');
      list.replaceChildren(fragment);
      if (restored && !busy) restored.focus({ preventScroll: true });
    }
  }

  async function refresh() {
    const token = ++version;
    try {
      const result = await api('/desktop-models');
      if (token === version) {
        catalog = result;
        selected = catalog.selected;
        thinking = store.state.sessions.get(store.state.companionId)?.thinking ?? thinking;
        render();
        onAvailability(Boolean(chosen()?.available));
      }
    } catch (error) {
      if (token === version) { message = error.message; render(); }
    }
    return Boolean(chosen()?.available);
  }

  async function choose(model, level) {
    if (busy || !model?.available) return;
    ++version;
    busy = true; render();
    try {
      const saved = await api('/desktop-model', { provider: model.provider, id: model.id, thinking: level });
      selected = saved.model; thinking = saved.thinking;
      pendingRun = saved.pending ? store.companionRun()?.id : undefined;
      message = saved.pending ? '下一轮使用' : '已选择';
      onAvailability(true);
      return saved;
    } catch (error) {
      message = error.message;
      throw error;
    } finally { busy = false; render(); }
  }

  const selectFromList = (model, level) => choose(model, level).catch(() => {});
  function mount(search, list, note, edit = onEdit, onRender) {
    const view = { search, list, note, edit, onRender };
    views.add(view);
    search.oninput = () => { query = search.value; render(); };
    render();
    return () => views.delete(view);
  }
  mount($('model-search'), $('model-list'), $('model-note'), model => { close(); onEdit(model); });

  function open() {
    if (!pop.hidden) return;
    pop.hidden = false; trigger.setAttribute('aria-expanded', 'true');
    void refresh();
  }
  function close() {
    pop.hidden = true; trigger.setAttribute('aria-expanded', 'false');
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
  slider.oninput = () => { output.value = labels[chosen()?.levels[Number(slider.value)]] ?? ''; };
  slider.onchange = () => selectFromList(chosen(), chosen()?.levels[Number(slider.value)]);
  store.subscribe((state, events) => {
    if (pendingRun && !store.isLive(state.runs.get(pendingRun) ?? {})) { pendingRun = undefined; message = ''; render(); }
    if (events.some(e => e.type === 'snapshot' || e.type === 'model-config')) void refresh();
    if (events.some(e => e.type === 'session' && e.sessionId === state.companionId)) {
      const session = state.sessions.get(state.companionId);
      selected = session?.model ?? catalog.selected; thinking = session?.thinking;
      render();
    }
  });
  return { refresh, mount, choose, selected: () => selected,
    find: (provider, id) => catalog.groups.find(g => g.provider === provider)?.models.find(m => m.id === id) };
}
