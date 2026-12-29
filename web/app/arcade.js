import { games } from '../games/index.js';

const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(id);

// A malformed result must never retire a good checkpoint or block all games.
function validResult(item) {
  if (!validId(item?.roundId)) return false;
  if (item.game !== 'note-fighter' && (item.room !== undefined || item.difficulty !== undefined || item.outcome !== undefined)) return false;
  if (item.herPlay === true) return item.game === undefined && item.score === undefined &&
    item.floor === undefined && item.practice === undefined;
  if (item.game === 'note-fighter') {
    if ((item.practice !== undefined && item.practice !== false) || !Number.isInteger(item.difficulty) || item.difficulty < 1 || item.difficulty > 8 ||
        !Number.isInteger(item.room) || item.room < 1 || item.room > 20 ||
        !['win','defeat','settle'].includes(item.outcome) ||
        (item.outcome === 'win' && (item.room !== 20 || item.score === 0))) return false;
  }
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
      if (id === 'note-fighter') return {id, corrupt:true};
      invalid(id);
    },
    // The fighter offers a separate, explicit confirmation before replacing
    // a slot. Preserve an unreadable payload for diagnosis before removing it.
    discard(id, damaged) {
      const value = raw(id);
      if (!value) return true;
      try {
        if (damaged) storage.setItem(key(id) + ':damaged', value);
        storage.removeItem(key(id));
        slots.set(id, null);
        pendingClear.delete(id);
        return true;
      } catch { warn('无法清除本局，原存档已保留。'); return false; }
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
  const separate = ['note-runner', 'note-fighter'];
  const queueKey = id => 'arcade-pending-' + id + ':' + companionId;
  function read(name) {
    try {
      const saved = JSON.parse(storage.getItem(name) || '[]');
      const results = Array.isArray(saved) ? saved.filter(validResult) : [];
      if (!Array.isArray(saved) || results.length !== saved.length) warn('已跳过损坏的待同步成绩，对应存档仍保留。');
      return results;
    } catch { warn('未能读取待同步的游戏成绩。'); }
    return [];
  }
  // Older clients retry the first unknown game forever. Keep their key readable
  // and restore the original order of both players' rounds on a new client.
  const pending = read(key);
  let mixed = pending.some(round => separate.includes(round.game));
  const extras = separate.flatMap(id => read(queueKey(id)).filter(round => round.game === id));
  for (const { index, ...round } of extras.sort((a,b) => a.index - b.index)) {
    if (!pending.some(item => item.roundId === round.roundId))
      pending.splice(Number.isSafeInteger(index) && index >= 0 ? index : pending.length, 0, round);
  }
  if (mixed) save();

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
    const legacy = [], extra = new Map(separate.map(id => [id, []]));
    pending.forEach((round, index) => {
      const queue = extra.get(round.game);
      if (queue) queue.push({ ...round, index });
      else legacy.push(round);
    });
    function persist(name, rounds) {
      try {
        if (rounds.length) storage.setItem(name, JSON.stringify(rounds));
        else storage.removeItem(name);
        rounds.forEach(saves.committed);
        return true;
      } catch {
        warn('未能保存同步进度，关闭窗口前请确认游戏成绩已入榜。');
        return false;
      }
    }
    // Only retire a slot after its own queue is durable, including when
    // migrating a mixed queue from an earlier build.
    let migrated = true;
    for (const [id, rows] of extra) if (!persist(queueKey(id), rows)) migrated = false;
    if ((migrated || !mixed) && persist(key, legacy)) mixed = false;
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
    if (!saved || saved.corrupt) return true;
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
    const unsupported = new Set();
    try {
      for (let i = 0; pending.length;) {
        // A reconnect can arrive while an older game is being acknowledged.
        // Recheck the skipped prefix even if that was the last item we sent.
        if (retry) { unsupported.clear(); i = 0; retry = false; }
        if (i >= pending.length) break;
        const round = pending[i];
        if (unsupported.has(round.game)) { i++; continue; }
        let result;
        try { result = await api('/arcade', round); }
        catch {
          // The server may have committed before the reply was lost. This
          // also resolves an offline resume that finished with a new score.
          const request = ++revision;
          const board = round.game && await lookup(round.roundId);
          // Only a live board without this game can let older games pass a
          // rejected score. An ordinary lost reply must keep order.
          const rows = board?.games;
          if (separate.includes(round.game) && Array.isArray(rows) && rows.length && rows.every(row => row?.id && row.id !== round.game)) {
            publish(board, request);
            if (retry) continue;
            unsupported.add(round.game);
            if (!warned) warn('当前后台暂不支持这款游戏，成绩已暂存，重连或打开游戏列表时会重试。');
            warned = true;
            continue;
          }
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
        pending.splice(i, 1);
        save();
        if (!unsupported.size) warned = false;
        else if (Array.isArray(result.board?.games) && result.board.games.some(row => unsupported.has(row?.id))) retry = true;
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
  const isPending = (id, roundId) => pending.some(row => row.game === id && (!roundId || row.roundId === roundId));
  return { submit, refresh, saves, pendingBest, isPending, prepareSave };
}
