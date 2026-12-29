// A player keeps its slot for life. Switching to a queued track claims the
// entire slot before waiting, so refreshing a playlist cannot revoke its URL.
export function musicBuffer(api, bind, create = () => new Audio()) {
  const slots = [], preparing = [];
  let active = 0, next;
  function player(id) {
    if (!slots[id]) {
      slots[id] = create();
      bind(slots[id]);
    }
    return slots[id];
  }
  function clear(id = active) {
    const request = preparing[id];
    if (request) {
      preparing[id] = undefined;
      void api.cancelPrepare(id,request).catch(() => {});
    }
    const element = player(id);
    element.pause();
    element.removeAttribute('src');
    element.load();
  }
  function discard() {
    if (next) clear(next.id);
    next = undefined;
  }
  async function prepare(folder, file, id) {
    const request = preparing[id] = crypto.randomUUID();
    try {
      const result = await api.prepare(folder,file,id,request);
      return preparing[id] === request ? result : {error:'changed'};
    } catch {
      return {error:'network'};
    } finally {
      if (preparing[id] === request) preparing[id] = undefined;
    }
  }

  async function preload(folder, file) {
    if (next) return;
    const id = 1 - active;
    const plan = next = { folder, file, id, loading:prepare(folder, file, id) };
    const result = await plan.loading;
    if (next !== plan) return;
    // Keep the choice for shuffle, but don't replay a past failure on a click.
    plan.loading = undefined;
    if (result.src) {
      const element = player(id);
      element.preload = 'auto';
      element.src = result.src;
    }
  }
  function take(folder, file) {
    clear();
    if (next && next.folder === folder && next.file === file) {
      const plan = next;
      next = undefined;
      active = plan.id;
      // The first preload may not have reached the point where it creates audio.
      const element = player(active);
      if (plan.loading) return plan.loading;
      if (element.hasAttribute('src') && !element.error) return { buffered:true };
      if (element.error) clear();
    } else discard();
    return prepare(folder, file, active);
  }
  player(active);
  return {
    get player() { return slots[active]; },
    get nextFile() { return next?.file; },
    preload, take, discard,
    reset() { discard(); clear(); },
  };
}
