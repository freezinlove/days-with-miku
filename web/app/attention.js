// One clock and one unread set for all surfaces. Only the chat viewport can
// acknowledge a bubble. Receiving a desktop preview never counts as reading.
export function createAttention() {
  const listeners = new Set();
  const seen = new Set();
  let list = [], unread = new Set(), current, pending, timer, last;
  let surface='room', unreadNotice=false;

  function emit() {
    const count = unread.size;
    const state = { count, badge: count > 99 ? '99+' : String(count),
      key: current?.key ?? '', text: current?.peek ?? '' };
    if (last && last.count === count && last.key === state.key && last.text === state.text) return;
    last = state;
    for (const listener of listeners) listener(state);
  }

  function preview(item) {
    clearTimeout(timer);
    current = item;
    if (item) timer = setTimeout(() => { current = undefined; emit(); }, 6000);
  }

  function update(items, visible, deferPreview = false) {
    list = items;
    const next = new Set();
    unreadNotice=false;
    let newest;
    for (const item of items) {
      if (item.peek === undefined && !item.urgent || seen.has(item.key)) continue;
      if (item.history || visible?.(item.key)) {
        seen.add(item.key);
      } else if (item.peek !== undefined) {
        next.add(item.key);
        if (!unread.has(item.key)) newest = item;
      } else if (!item.ask && item.key!=='storage-error') unreadNotice=true;
    }
    unread = next;
    // A fullscreen room activity has no preview surface. Keep only its
    // newest line until a surface is available, without starting a second clock.
    if (newest && surface!=='private') pending = newest;
    if (pending && !unread.has(pending.key)) pending = undefined;
    if (pending && (!deferPreview || surface==='pet')) {
      preview(pending);
      pending = undefined;
    } else if (current && (pending || !unread.has(current.key))) preview();
    emit();
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      if (last) listener(last);
      return () => listeners.delete(listener);
    },
    update,
    setSurface(next) {
      surface=next;
      if (next==='private') {
        pending=undefined;
        preview();
        emit();
      } else if (next==='pet' && pending) {
        preview(pending);
        pending=undefined;
        emit();
      }
    },
    read(visible) { if (visible && (unread.size || unreadNotice)) update(list, visible); },
    get state() { return last; },
    urgent() {
      return list.findLast(item => item.ask || item.key === 'storage-error') ??
        list.findLast(item => item.urgent && !seen.has(item.key));
    },
  };
}
