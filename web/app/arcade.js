// Checkpoints are separate from scores awaiting acknowledgement. The CRT
// reads a fresh copy on resume; playing must not mutate the last explicit save.
function arcadeSaves({ companionId, warn, storage }) {
  const key = id => 'arcade-save:v1:' + companionId + ':' + id;
  const slots = new Map();
  const pendingClear = new Map();
  function raw(id) {
    if (!slots.has(id)) {
      try { slots.set(id, storage.getItem(key(id))); }
      catch { slots.set(id, null); warn('无法读取本地游戏存档。'); }
    }
    return slots.get(id);
  }
  function clear(id) {
    pendingClear.delete(id);
    slots.set(id, null);
    try { storage.removeItem(key(id)); }
    catch { warn('无法清除本地游戏存档。'); }
  }
  function invalid(id) {
    clear(id);
    warn('本地游戏存档损坏，已返回游戏标题。');
  }
  return {
    has: id => !!raw(id),
    read(id) {
      const value = raw(id);
      if (!value) return;
      try {
        const saved = JSON.parse(value);
        if (saved?.id === id && saved.game) return saved;
      } catch { /* A damaged slot must not prevent opening the game. */ }
      invalid(id);
    },
    write(id, checkpoint) {
      try {
        const value = JSON.stringify(checkpoint);
        storage.setItem(key(id), value);
        slots.set(id, value);
        pendingClear.delete(id);
        return true;
      } catch { return false; }
    },
    // Hide the old save immediately, but keep it on disk until either the
    // pending queue or the server has the result. A newer save takes priority.
    settling({ game, roundId }) {
      if (!raw(game)) return;
      slots.set(game, null);
      pendingClear.set(game, roundId);
    },
    committed({ game, roundId }) {
      if (pendingClear.get(game) === roundId) clear(game);
    },
    invalid,
  };
}

// Both players use the same ordered delivery path. The server checks the
// round ID before scoring a retry.
export function arcadeSync({ api, companionId, receive, warn, storage = localStorage }) {
  const key = 'arcade-pending:' + companionId;
  const saves = arcadeSaves({ companionId, warn, storage });
  let pending = [];
  try {
    const saved = JSON.parse(storage.getItem(key) || '[]');
    if (Array.isArray(saved)) pending = saved.filter(item => typeof item?.roundId === 'string');
  } catch { warn('未能读取待同步的游戏成绩。'); }

  function save() {
    try {
      if (pending.length) {
        storage.setItem(key, JSON.stringify(pending));
        pending.forEach(saves.committed);
      } else storage.removeItem(key);
    } catch { warn('未能保存同步进度，关闭窗口前请确认游戏成绩已入榜。'); }
  }

  let revision = 0, sending = false, warned = false;
  async function flush() {
    if (sending) return;
    sending = true;
    try {
      while (pending.length) {
        const round = pending[0];
        let result;
        try { result = await api('/arcade', round); }
        catch {
          if (!warned) warn('游戏成绩暂未同步，重连或打开游戏列表时会重试。');
          warned = true;
          return;
        }
        saves.committed(round);
        pending.shift();
        save();
        warned = false;
        receive(result.board);
      }
    } finally { sending = false; }
  }
  function submit(round) {
    revision++;
    const item = { ...round, roundId: crypto.randomUUID() };
    if (!round.herPlay) saves.settling(item);
    pending.push(item);
    save();
    return flush();
  }
  async function refresh() {
    if (pending.length) return flush();
    const request = ++revision;
    const board = await api('/arcade').catch(() => null);
    if (board && revision === request) receive(board);
  }
  return { submit, refresh, saves };
}
