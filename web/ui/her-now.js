// The line over her head while the pointer rests on it: what a running worker is doing (workers
// first), else what she is doing in her own time. Nothing otherwise.
const verbs = { write: '正在写', edit: '正在改', read: '正在看', web_search: '正在搜', fetch_content: '正在读',
  get_search_content: '正在读', source_check: '正在查来源', bash: '正在跑命令' };

export const stepLine = (tool, detail) =>
  ((verbs[tool] || '正在用 ' + tool) + (detail && tool !== 'bash' ? ' ' + detail : '')).trim();

/** steps: the latest step of each worker run, { runId, at, text }. */
export function herNowLine(tasks, activity, steps) {
  const running = tasks.filter(task => task.live);
  if (running.length) {
    const latest = running.map(task => steps.get(task.runId)).filter(Boolean).sort((a, b) => b.at - a.at)[0];
    const task = latest ? running.find(item => item.runId === latest.runId) : running[0];
    return task.title + '：' + (latest ? latest.text : '正在做');
  }
  if (activity?.running) return activity.step ? stepLine(activity.step.tool, activity.step.detail) : '在做自己的事';
  return '';
}

export function createHerNow({ store, parent }) {
  const el = document.createElement('div');
  el.className = 'her-now';
  parent.append(el);
  const steps = new Map();
  let pointer = null;
  store.subscribe((_state, events = []) => {
    for (const event of events) if (event.type === 'tool-start' && event.runId)
      steps.set(event.runId, { runId: event.runId, at: Date.now(), text: stepLine(event.name, event.detail) });
  });
  return {
    pointer(at) { pointer = at; },
    /** head: { x, y, r } on the page, or null when she is not in view. */
    update(head) {
      const over = pointer && head && Math.hypot(pointer.x - head.x, pointer.y - head.y) <= head.r;
      const tasks = store.tasks().map(task => ({ title: task.title, runId: task.run.id, live: store.isLive(task.run) }));
      for (const runId of steps.keys()) if (!tasks.some(task => task.live && task.runId === runId)) steps.delete(runId);
      const text = over ? herNowLine(tasks, store.state.activity, steps) : '';
      if (text) {
        el.textContent = text;
        el.style.left = head.x + 'px'; el.style.top = head.y - head.r - 8 + 'px';
      }
      el.classList.toggle('on', !!text);
    },
  };
}
