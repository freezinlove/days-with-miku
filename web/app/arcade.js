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
    // null is an empty slot. undefined means the read needs to be retried.
    if (slots.get(id) === undefined) {
      try { slots.set(id, storage.getItem(key(id))); }
      catch {
        if (!slots.has(id)) warn('暂时无法读取游戏存档，原进度已保留，请稍后重试。');
        slots.set(id, undefined);
      }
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
    loaded: id => slots.get(id) !== undefined,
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
      if (value === undefined) return false;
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
      if (!this.loaded(id) && raw(id) !== null) return false;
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
  const unread = new Set([key, ...separate.map(queueKey)]);
  let readWarning = false;
  function read(name) {
    if (!unread.has(name)) return [];
    try {
      const raw = storage.getItem(name);
      let saved;
      try { saved = JSON.parse(raw ?? '[]'); }
      catch { saved = null; }
      if (!Array.isArray(saved)) {
        // Only replace an invalid payload after its original bytes are safe.
        storage.setItem(name + ':damaged', raw);
        storage.removeItem(name);
        warn('已备份损坏的成绩队列，游戏存档仍保留。');
        saved = [];
      }
      unread.delete(name);
      const results = saved.filter(validResult);
      if (results.length !== saved.length) warn('已跳过损坏的待同步成绩，对应存档仍保留。');
      return results;
    } catch {
      if (!readWarning) warn('暂时无法读取待同步成绩，原记录已保留。恢复前新成绩可能只保留在本窗口，重连或打开游戏列表时会重试。');
      readWarning = true;
    }
    return [];
  }
  // Older clients retry the first unknown game forever. Keep their key readable
  // and restore the original order of both players' rounds on a new client.
  const pending = [];
  // While a sibling queue is unreadable, its missing rows leave gaps in the
  // original order. Keep the positions off the wire until every queue recovers.
  const positions = new WeakMap();
  // A partial read cannot tell how long the old queue is. Indices beyond
  // the largest JS array length append on both current and older clients.
  let appendBase = 2 ** 32;
  let mixed = false;
  function recover() {
    if (!unread.size) return;
    const before = unread.size;
    const legacy = read(key);
    const extras = separate.flatMap(id => read(queueKey(id)).filter(round => round.game === id));
    if (before === unread.size) return;
    if (!unread.size) readWarning = false;
    mixed ||= legacy.some(round => separate.includes(round.game));
    const previous = pending.splice(0);
    const known = new Set(previous.map(item => item.roundId));
    const indexed = [];
    for (const row of legacy) if (!known.has(row.roundId)) {
      known.add(row.roundId);
      pending.push(row);
    }
    for (const row of previous) (positions.has(row) ? indexed : pending).push(row);
    for (const { index, ...round } of extras) {
      if (known.has(round.roundId)) continue;
      known.add(round.roundId);
      if (Number.isSafeInteger(index) && index >= 0) {
        positions.set(round, index);
        appendBase = Math.max(appendBase, index + 1);
        indexed.push(round);
      } else pending.push(round);
    }
    for (const row of indexed.sort((a,b) => positions.get(a) - positions.get(b)))
      pending.splice(positions.get(row), 0, row);
    // Retire only checkpoints whose exact result was read back from disk.
    for (const round of [...legacy, ...extras]) {
      saves.settling(round);
      saves.committed(round);
    }
    if (mixed || previous.length) save();
  }
  recover();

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
      if (!queue) return legacy.push(round);
      const position = unread.size ? positions.get(round) ?? appendBase + index : index;
      queue.push({ ...round, index: position });
    });
    function persist(name, rounds) {
      if (unread.has(name)) return false;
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
    if (!sending) recover();
    const saved = saves.read(game);
    if (!saves.loaded(game)) return false;
    if (saved && unread.has(separate.includes(game) ? queueKey(game) : key)) return false;
    if (!saved || saved.corrupt) return true;
    // The slot itself may have been unavailable when its outbox was read.
    const queued = pending.find(row => row.game === game && row.roundId === saved.roundId);
    if (queued) {
      saves.settling(queued);
      save();
      return true;
    }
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
      for (let i = 0; pending.length || retry;) {
        // A reconnect can arrive while an older game is being acknowledged.
        // Recheck the skipped prefix even if that was the last item we sent.
        if (retry) {
          retry = false;
          unsupported.clear();
          // Do not reorder the queue until the in-flight row has been handled.
          recover();
          i = 0;
        }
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
    if (!sending) recover();
    const roundId = round.roundId ?? (round.game && saves.read(round.game)?.roundId) ?? crypto.randomUUID();
    const item = { ...round, roundId };
    if (!round.herPlay) saves.settling(item);
    pending.push(item);
    save();
    return flush();
  }
  async function refresh() {
    if (!sending) recover();
    if (pending.length) return flush();
    const request = ++revision;
    const board = await api('/arcade').catch(() => null);
    publish(board, request);
  }
  const isPending = (id, roundId) => pending.some(row => row.game === id && (!roundId || row.roundId === roundId));
  return { submit, refresh, saves, pendingBest, isPending, prepareSave };
}
