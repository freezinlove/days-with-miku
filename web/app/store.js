// Frontend copy of backend facts: one snapshot, then events. Display-only derivations live here.
// Facts always come from the backend; nothing here is persisted.

const live = new Set(['queued', 'running']);

export function createStore(updateRunPreview) {
  const state = {
    connected: false, companionId: '', storageError: '', before: undefined,
    sessions: new Map(), runs: new Map(), tasks: new Map(), previews: new Map(), interactions: new Map(),
    activity: null, notices: new Map(), seq: 0,
  };
  // Rebuild these display lists only on a change to their source records.
  // Preview text and the director's 100 ms clock don't change task membership.
  let turns, current, tasks, active, latestAt;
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
    // An overlapping page refreshes recent records. Keep older, finished turns already read.
    const overlap = s.before && state.companionId === s.companionId && state.runs.has(s.before);
    const older = overlap ? view.companionRuns().filter(run => !live.has(run.status)) : [];
    state.before = overlap ? state.before : s.before;
    state.seq = s.seq;
    state.companionId = s.companionId; state.storageError = s.storageError || '';
    state.sessions = new Map(s.sessions.map(x => [x.id, x]));
    state.runs = new Map(older.map(run => [run.id, run]));
    for (const run of s.runs) state.runs.set(run.id, run);
    state.tasks = new Map(s.tasks.map(x => [x.id, x]));
    turns = tasks = undefined;
    state.previews = new Map((s.previews || []).map(x => [x.runId, x]));
    state.interactions = new Map((s.interactions || []).map(x => [x.request.id, x]));
    state.activity = s.activity || null;
  }

  function prependHistory(page) {
    const added = new Map();
    for (const run of page.runs) if (!state.runs.has(run.id)) added.set(run.id, run);
    const runs = [...added.values()];
    if (added.size) {
      for (const [id, run] of state.runs) added.set(id, run);
      state.runs = added;
      turns = undefined;
    }
    state.before = page.before;
    notify({ type: 'history', runs });
  }

  function apply(e) {
    if (e.type === 'snapshot') { snapshot(e); return notify(e); }
    if (e.seq <= state.seq) return;
    state.seq = e.seq;
    const newTurn = e.type === 'run' && e.run?.sessionId === state.companionId && !state.runs.has(e.run.id);
    if (e.storageError) state.storageError = e.storageError;
    if (e.session) state.sessions.set(e.session.id, e.session);
    if (e.run) {
      state.runs.set(e.run.id, e.run);
      if (e.run.sessionId === state.companionId) turns = undefined;
      else tasks = undefined;
      if (!live.has(e.run.status)) state.previews.delete(e.run.id);
    }
    if (e.task) { state.tasks.set(e.task.id, e.task); tasks = undefined; }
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
    if (newTurn) return e.run;
  }

  const runOf = id => state.runs.get(id);
  const view = {
    state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    apply, prependHistory,
    setConnected(value) { state.connected = value; notify(); },
    companionRuns() {
      if (turns) return turns;
      // Runs that have not started yet (no startedAt) follow the started ones, in arrival order.
      const at = run => run.startedAt || '￿';
      turns = [...state.runs.values()].filter(run => run.sessionId === state.companionId && run.status !== 'steered')
        .sort((a, b) => at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0);
      current = turns.findLast(run => run.status === 'running') ?? turns.findLast(run => live.has(run.status));
      return turns;
    },
    /** Delegated work, newest first, with its latest run. */
    tasks() {
      if (tasks) return tasks;
      tasks = [...state.tasks.values()].map(task => ({ ...task, run: runOf(task.runId) }))
        .filter(task => task.run).sort((a, b) => a.run.startedAt < b.run.startedAt ? 1 : -1);
      active = tasks.filter(task => live.has(task.run.status));
      latestAt = 0;
      for (const {run} of tasks) latestAt = Math.max(latestAt, Date.parse(run.startedAt) || 0, Date.parse(run.endedAt) || 0);
      return tasks;
    },
    task(id) { const task = state.tasks.get(id); return task && { ...task, run: runOf(task.runId) }; },
    activeTasks() { view.tasks(); return active; },
    activeWorkers() { return view.activeTasks().length; },
    latestTaskAt() { view.tasks(); return latestAt; },
    companionRun() { view.companionRuns(); return current; },
    preview(runId) { return state.previews.get(runId); },
    isLive: run => live.has(run.status),
  };
  return view;
}
