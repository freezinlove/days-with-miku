// Frontend copy of backend facts: one snapshot, then events. Display-only derivations live here.
// Facts always come from the backend; nothing here is persisted.

const live = new Set(['queued', 'running']);

export function createStore(updateRunPreview) {
  const state = {
    connected: false, companionId: '', storageError: '',
    sessions: new Map(), runs: new Map(), tasks: new Map(), previews: new Map(), interactions: new Map(),
    activity: null, notices: new Map(), seq: 0,
  };
  const listeners = new Set();
  let queued = false;
  let changes = [];
  const notify = event => {
    if (event) changes.push(event);
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      const events = changes; changes = []; queued = false;
      for (const fn of listeners) fn(state, events);
    });
  };

  function snapshot(s) {
    state.seq = s.seq;
    state.companionId = s.companionId; state.storageError = s.storageError || '';
    state.sessions = new Map(s.sessions.map(x => [x.id, x]));
    state.runs = new Map(s.runs.map(x => [x.id, x]));
    state.tasks = new Map(s.tasks.map(x => [x.id, x]));
    state.previews = new Map((s.previews || []).map(x => [x.runId, x]));
    state.interactions = new Map((s.interactions || []).map(x => [x.request.id, x]));
    state.activity = s.activity || null;
  }

  function apply(e) {
    if (e.type === 'snapshot') { snapshot(e); return notify(e); }
    if (e.seq <= state.seq) return;
    state.seq = e.seq;
    if (e.storageError) state.storageError = e.storageError;
    if (e.session) state.sessions.set(e.session.id, e.session);
    if (e.run) {
      state.runs.set(e.run.id, e.run);
      if (!live.has(e.run.status)) state.previews.delete(e.run.id);
    }
    if (e.task) state.tasks.set(e.task.id, e.task);
    if (e.runId) {
      const preview = updateRunPreview(state.previews.get(e.runId), e);
      if (preview) state.previews.set(e.runId, preview);
    }
    if (e.type === 'interaction') state.interactions.set(e.interaction.id, { sessionId: e.sessionId, request: e.interaction });
    if (e.type === 'interaction-end') state.interactions.delete(e.id);
    if (e.type === 'activity') state.activity = e.activity;
    // Backend notices that belong to no run (her own time failed, memory files moved): plain system text.
    if (e.type === 'notice' && !e.runId && e.id) state.notices.set(e.id, e.text);
    notify(e);
  }

  const runOf = id => state.runs.get(id);
  const view = {
    state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    apply,
    setConnected(value) { state.connected = value; notify(); },
    companionRuns() {
      // Runs that have not started yet (no startedAt) follow the started ones, in arrival order.
      const at = run => run.startedAt || '￿';
      return [...state.runs.values()].filter(run => run.sessionId === state.companionId && run.status !== 'steered')
        .sort((a, b) => at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0);
    },
    /** Delegated work, newest first, with its latest run. */
    tasks() {
      return [...state.tasks.values()].map(task => ({ ...task, run: runOf(task.runId) }))
        .filter(task => task.run).sort((a, b) => a.run.startedAt < b.run.startedAt ? 1 : -1);
    },
    task(id) { const task = state.tasks.get(id); return task && { ...task, run: runOf(task.runId) }; },
    activeWorkers() { return view.tasks().filter(task => live.has(task.run.status)).length; },
    companionRun() {
      const runs = view.companionRuns();
      return runs.findLast(run => run.status === 'running') ?? runs.findLast(run => live.has(run.status));
    },
    preview(runId) { return state.previews.get(runId); },
    isLive: run => live.has(run.status),
  };
  return view;
}
