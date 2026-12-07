// Her model and the default for new work. Chat availability and the settings page share this state.
export const thinkingLabels = { off: '关', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' };

export function modelSettings({ store, api, onAvailability }) {
  let data = { companion: {}, worker: {}, groups: [] }, version = 0;
  const listeners = new Set();
  const find = selection => selection && data.groups.find(g => g.provider === selection.provider)?.models.find(m => m.id === selection.id);
  const ready = () => Boolean(find(data.companion.model)?.available);

  async function refresh() {
    const token = ++version;
    const next = await api('/desktop-models');
    if (token === version) {
      data = next;
      onAvailability(ready());
      for (const fn of listeners) fn(data);
    }
    return ready();
  }

  // A worker request without a model follows her model again.
  async function choose(role, model, thinking) {
    const result = await api('/desktop-model', { role, provider: model?.provider, id: model?.id, thinking });
    await refresh();
    return result;
  }

  // Choices made here refresh after saving; other clients' changes arrive with a new snapshot.
  store.subscribe((_state, events) => {
    if (events.some(e => e.type === 'snapshot' || e.type === 'model-config')) void refresh().catch(() => {});
  });

  return {
    refresh, choose, find, ready,
    get: () => data,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
