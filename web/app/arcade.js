import { games } from '../games/index.js';

const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(id);

// A malformed result must never retire a good checkpoint or block all games.
function validResult(item) {
  if (!validId(item?.roundId)) return false;
  if (item.herPlay === true) return item.game === undefined;
  return games.some(game => game.id === item.game) &&
    Number.isSafeInteger(item.score) && item.score >= 0 && item.score <= 10_000_000 &&
    (item.floor === undefined || (item.game === 'echo-rush' && Number.isSafeInteger(item.floor) && item.floor > 0));
}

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
        if (saved?.id === id && saved.game &&
            (saved.roundId === undefined || validId(saved.roundId))) return saved;
      } catch { /* A damaged slot must not prevent opening the game. */ }
      invalid(id);
    },
    write(id, checkpoint, roundId = checkpoint?.roundId ?? crypto.randomUUID()) {
      if (!checkpoint?.game || checkpoint.id !== id) return false;
      try {
        const value = JSON.stringify({ ...checkpoint, roundId });
        storage.setItem(key(id), value);
        slots.set(id, value);
        pendingClear.delete(id);
        return true;
      } catch { return false; }
    },
    // Hide the old save immediately, but keep it on disk until either the
    // pending queue or the server has the result. A newer save takes priority.
    settling({ game, roundId }) {
      if (!game || this.read(game)?.roundId !== roundId) return;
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
    if (Array.isArray(saved)) pending = saved.filter(validResult);
    if (!Array.isArray(saved) || pending.length !== saved.length) warn('已跳过损坏的待同步成绩，对应存档仍保留。');
  } catch { warn('未能读取待同步的游戏成绩。'); }

  // If the app closed between queueing a result and removing its checkpoint,
  // only the exact same round is obsolete. A later save must survive.
  for (const round of pending) {
    saves.settling(round);
    saves.committed(round);
  }

  function pendingBest(game) {
    let best = 0;
    for (const round of pending) {
      if (round.game === game && Number.isSafeInteger(round.score)) best = Math.max(best, round.score);
    }
    return best;
  }

  function save() {
    try {
      if (pending.length) {
        storage.setItem(key, JSON.stringify(pending));
        pending.forEach(saves.committed);
      } else storage.removeItem(key);
    } catch { warn('未能保存同步进度，关闭窗口前请确认游戏成绩已入榜。'); }
  }

  // List refresh and resume can overlap. Only a successful, newer board
  // supersedes an earlier read. A failed lookup carries no board.
  let revision = 0, applied = 0, sending = false, retry = false, warned = false;
  function publish(board, request) {
    if (!board?.games || request <= applied) return;
    applied = request;
    receive(board);
  }
  const lookup = roundId => api('/arcade?roundId=' + encodeURIComponent(roundId)).catch(() => null);

  async function prepareSave(game) {
    const saved = saves.read(game);
    if (!saved) return true;
    // Older v1 checkpoints have never been sent under a stable ID.
    if (!saved.roundId) {
      if (saves.write(game, saved)) return true;
      warn('无法更新本地存档编号，原进度已保留，请释放空间后重试。');
      return false;
    }
    const request = ++revision;
    const board = await lookup(saved.roundId);
    if (saves.read(game)?.roundId !== saved.roundId) return false;
    if (board?.settledGame === game) {
      saves.settling({ game, roundId: saved.roundId });
      saves.committed({ game, roundId: saved.roundId });
      warn('这一局已结算，已清除旧的续玩标记。');
    }
    publish(board, request);
    return true;
  }

  async function flush() {
    // A reconnect during a failed request must not be swallowed. Collapse
    // concurrent refreshes into one retry, still in original round order.
    if (sending) { retry = true; return; }
    sending = true;
    try {
      while (pending.length) {
        retry = false;
        const round = pending[0];
        let result;
        try { result = await api('/arcade', round); }
        catch {
          // The server may have committed before the reply was lost. This
          // also resolves an offline resume that finished with a new score.
          const request = ++revision;
          const board = round.game && await lookup(round.roundId);
          if (!board || board.settledGame !== round.game || board.deliveryPending) {
            publish(board, request);
            if (retry) continue;
            if (!warned) warn(board?.deliveryPending
              ? '成绩已入榜，相关通知将在重连或打开游戏列表时重试。'
              : '游戏成绩暂未同步，重连或打开游戏列表时会重试。');
            warned = true;
            return;
          }
          result = { board };
        }
        saves.committed(round);
        pending.shift();
        save();
        warned = false;
        publish(result.board, ++revision);
      }
    } finally { sending = false; }
  }
  function submit(round) {
    const roundId = round.roundId ?? (round.game && saves.read(round.game)?.roundId) ?? crypto.randomUUID();
    const item = { ...round, roundId };
    if (!round.herPlay) saves.settling(item);
    pending.push(item);
    save();
    return flush();
  }
  async function refresh() {
    if (pending.length) return flush();
    const request = ++revision;
    const board = await api('/arcade').catch(() => null);
    publish(board, request);
  }
  return { submit, refresh, saves, pendingBest, prepareSave };
}
