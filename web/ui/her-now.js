// Only use known activity categories here. Titles, searches and paths belong in the task panel.
function activityLine(tool, file, own) {
  switch (tool) {
    case 'web_search': return own ? '在网上闲逛' : '在帮你找资料';
    case 'source_check': return own ? '在翻资料' : '在帮你核对出处';
    case 'get_search_content': case 'fetch_content': return own ? '在读一篇文章' : '在细看找到的资料';
    case 'write': case 'edit':
      if (/\.(md|txt)$/i.test(file ?? '')) return own ? '在记点东西' : '在帮你写文档';
      if (own) return tool === 'edit' ? '在捣鼓之前做的东西' : '在做一个小东西';
      if (/\.(?:[cm]?[jt]sx?|py|rs|go|css|html|cpp|java)$/i.test(file ?? '')) return '在帮你改代码';
      break;
    case 'read': case 'ls': case 'grep': case 'find': return own ? '在翻之前写的东西' : '在帮你翻资料';
  }
  return own ? '在忙自己的事' : '在忙你交给她的事';
}

export function createHerNow(store) {
  const steps = new Map();
  store.subscribe((_state, events) => {
    for (const event of events) {
      if (event.type === 'tool-start' && event.runId) {
        steps.set(event.runId, { at: Date.now(), line: activityLine(event.name, event.detail, false) });
      }
    }
    for (const id of steps.keys()) if (!store.activeTasks().some(task => task.runId === id)) steps.delete(id);
  });
  return () => {
    const active = store.activeTasks();
    if (active.length) {
      let latest;
      for (const task of active) {
        const step = steps.get(task.runId);
        if (step && (!latest || step.at >= latest.at)) latest = step;
      }
      return latest?.line ?? '在忙你交给她的事';
    }
    const { running, step } = store.state.activity ?? {};
    return running ? activityLine(step?.tool, step?.detail, true) : '';
  };
}
