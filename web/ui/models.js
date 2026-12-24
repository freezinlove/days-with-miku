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
      for (const group of next.groups) group.models = orderedModels(group.models);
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

const versionOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

// Preserve the order of unrelated families. Only compare version numbers in
// the same family, including dotted (gpt-5.10) and dashed (sonnet-4-6) IDs.
export function orderedModels(items, metadata = new Map()) {
  const idOf = item => typeof item === 'string' ? item : item.id;
  const groups = new Map();
  const rows = items.map(item => {
    const id = idOf(item), meta = metadata.get(id);
    const created = meta?.created ?? 0, blocked = !!meta?.incompatible;
    const match = /^((?:.*\/)?[^\d/]*[a-z][-.]?)(\d{1,3}(?:[.-]\d{1,3})*)(?!\d)/i.exec(id);
    if (!match || created) return { item, created, blocked };
    const key = blocked + ':' + match[1].toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    const group = groups.get(key), index = group.length;
    group.push({ item, version: match[2].replaceAll('-', '.') });
    return { group, index, created, blocked };
  });
  for (const group of groups.values()) group.sort((a,b) => versionOrder.compare(b.version, a.version));
  const result = rows.sort((a,b) => Number(a.blocked) - Number(b.blocked) || b.created - a.created)
    .map(row => row.group ? row.group[row.index].item : row.item);

  // Move snapshots only within their own family. Never rewrite model IDs.
  const families = new Map();
  result.forEach((item, i) => {
    if (rows[i].created) return;
    const id = idOf(item);
    const date = /-((?:20\d{2}-?)?(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])|20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))$/.exec(id);
    const key = rows[i].blocked + ':' + (date ? id.slice(0, date.index) : id);
    if (!families.has(key)) families.set(key, []);
    families.get(key).push({ item, i, date: date?.[1].replaceAll('-', '') ?? '' });
  });
  for (const family of families.values()) {
    if (family.length < 2) continue;
    const mixed = new Set(family.map(m => m.date.length).filter(Boolean)).size > 1;
    const sorted = [...family].sort((a,b) => Number(!!a.date) - Number(!!b.date) || (mixed ? 0 : b.date.localeCompare(a.date)));
    family.forEach(({i}, j) => { result[i] = sorted[j].item; });
  }
  return result;
}
