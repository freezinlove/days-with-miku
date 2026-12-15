// The one conversation. Collapsed, it is her avatar with an unread count and a one-line peek;
// expanded, scrolling up brings older turns into view. Her reply is one text shown as several
// messages (bubbles, cards, stickers); extension dialogs and failures are plain system text.
import { animate } from './motion.js';
import { deliveryContext } from './chat-results.js';
import { escapeHtml as esc, markdown } from './markdown.js';
import { plainLine, segments } from './segments.js';
import { mountStickerPicker, stickerHtml, stickerTag } from './stickers.js';
import { icon } from './panel.js';

const failed = { failed: '这一轮没有完成', stopped: '已停止', interrupted: '后台重启，这一轮被中断' };
const modelFixable = /max_(?:completion_)?tokens|max_output_tokens|context[ _-]?(?:length|window)|maximum context|image|vision|multimodal|api[ _-]?key|unauthori[sz]ed|authentication|\b40[13]\b/i;
const dots = '<div class="dots"><i></i><i></i><i></i></div>';
const absolute = /^(?:[a-z]:[\\/]|\/|\\\\)/i;
const baseName = path => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
const PEEK_MS = 6000, HOLD_MAX = 15_000, GAP_MS = 5 * 60_000;
/** Pause before showing a bubble, as if she were typing it: about half a second plus a little per character. */
export const paceMs = text => Math.min(2000, 500 + 30 * [...text].length);
const pad = n => String(n).padStart(2, '0');
/** A time separator, WeChat style: 21:40, 昨天 21:40, 星期二 21:40, 12月3日 21:40. */
export function stamp(at, now = Date.now()) {
  const d = new Date(at), time = pad(d.getHours()) + ':' + pad(d.getMinutes());
  const day = x => new Date(x).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return time;
  if (days === 1) return '昨天 ' + time;
  if (days < 7) return '星期' + '日一二三四五六'[d.getDay()] + ' ' + time;
  const year = d.getFullYear() === new Date(now).getFullYear() ? '' : d.getFullYear() + '年';
  return `${year}${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
}

export function chatFilePath(href) {
  let path = href;
  try { path = decodeURIComponent(href); } catch { /* Literal filename. */ }
  if (absolute.test(path)) return path;
}

// A message sent about a task is stored as the companion's input; show only what the user said.
export function userWords(input, message) {
  if (message) {
    const step = message.step === undefined ? '' : ' · 第 ' + (message.step + 1) + ' 步';
    const file = message.file ? ' · ' + esc(message.file) : '';
    const notes = message.notes?.length ? ' · ' + message.notes.length + ' 条批注' : '';
    return { text: message.text, ref: '关于 <b>' + esc(message.title) + '</b>' + file + step + notes };
  }
  return { text: input };
}

// In the user's own words an absolute path shows as a small chip with its name; the text is unchanged.
const pathPattern = /[a-z]:[\\/][^\s"<>|*?，。；、]*|\\\\[^\s"<>|*?，。；、]+|(?<=^|\s)\/[^\s/，。；、]+(?:\/[^\s/，。；、]+)+/gi;
function withPathChips(text) {
  let html = '', last = 0;
  for (const match of text.matchAll(pathPattern)) {
    const path = match[0].replace(/[.,;:!?)）]+$/, '');
    html += esc(text.slice(last, match.index)) +
      `<span class="path-chip" title="${esc(path)}">${icon('folder')}${esc(baseName(path))}</span>`;
    last = match.index + path.length;
  }
  return html + esc(text.slice(last));
}

// A relative link in her reply points into her own working directory.
export function resolveHere(target, cwd) {
  if (!cwd || absolute.test(target) || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) return target;
  const sep = cwd.includes('\\') ? '\\' : '/';
  // Fold . and .. so two spellings of one file compare equal.
  const parts = [];
  for (const part of (cwd.replace(/[\\/]+$/, '') + sep + target).split(/[\\/]+/)) {
    if (part === '.') continue;
    if (part === '..' && parts.length > 1) parts.pop();
    else if (part !== '..') parts.push(part);
  }
  return (/^[\\/]{2}/.test(cwd) ? sep : '') + parts.join(sep);
}

// Links in her messages are chips: local files open in the panel, web links show their domain.
function chipLinks(renderFile, cwd) {
  return (label, rawHref, embed) => {
    let target = rawHref;
    try { target = decodeURIComponent(rawHref); } catch { /* Literal filename. */ }
    target = resolveHere(target, cwd);
    // Reported files are matched by absolute path, so a link relative to her directory finds them too.
    const delivered = renderFile?.(label, target, embed);
    if (delivered !== undefined || embed === undefined || embed) return delivered;
    const href = target === rawHref || !absolute.test(target) ? rawHref : target;
    // A label that only repeats the path shows the file name instead.
    const named = label && resolveHere(label.replace(/\\/g, '/'), cwd).replace(/\\/g, '/') !== target.replace(/\\/g, '/') ? label : '';
    if (absolute.test(target)) return `<a class="lk" data-href="${esc(href)}" title="${esc(target)}">${icon('file')}${esc(named || baseName(target))}</a>`;
    if (/^https?:\/\//i.test(href)) return `<a class="lk" data-href="${esc(href)}" title="${esc(href)}">${esc(label || domain(href))}</a>`;
  };
}
function domain(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}
const bareUrls = html => html.replace(/<a data-href="(https?:[^"]+)">\1<\/a>/g,
  (_, url) => `<a class="lk" data-href="${url}" title="${url}">${esc(domain(url.replaceAll('&amp;', '&')))}</a>`);

export function createChat({ store, api, desktop, onOpenTask, onSent, onLink, onHer, currentAction, onExpand }) {
  const $ = id => document.getElementById(id);
  const chat = $('chat'), stream = $('stream'), input = $('input'), ctxRow = $('ctx'), comp = $('comp');
  const opener = $('chat-open'), badge = opener.querySelector('.badge'), peek = $('chat-peek'), latest = $('chat-latest');
  const nodes = new Map(), thumbs = new Map();
  let context = null, pinned = true;
  const sendButton = $('send-btn');
  // Only explicit clicks awaiting an HTTP receipt. Never persist or replay these on reconnect.
  const sending = [], unsent = [];
  // The director times new replies to the phone action, even with chat open.
  // A hidden window or a stalled animation must not block them indefinitely.
  const textSeen = new Map();
  let hold = false, holdTimer = 0;
  function held(run, text, history) {
    if (!text || /^\s*NO_REPLY\s*$/.test(text)) return false;
    if (!textSeen.has(run.id)) textSeen.set(run.id, history ? 0 : Date.now());
    const left = textSeen.get(run.id) + HOLD_MAX - Date.now();
    if (left <= 0) return false;
    if (!hold || document.hidden || document.body.classList.contains('away')) {
      textSeen.set(run.id, 0);
      return false;
    }
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => render(store.state), left + 20);
    return true;
  }
  let expanded = localStorage.getItem('chat-expanded') === 'true';

  // New replies come out one bubble at a time; what was there when the window opened shows at once.
  const paced = new Map();
  function reveal(key, parts, history, run) {
    let pace = paced.get(key);
    if (!pace) paced.set(key, pace = { shown: history ? Infinity : 1, heard: history ? Infinity : 0, timer: 0 });
    if (document.hidden || document.body.classList.contains('away')) {
      clearTimeout(pace.timer);
      pace.timer = 0;
      pace.shown = Math.max(pace.shown, parts.length);
    }
    if (pace.shown < parts.length && !pace.timer) {
      const next = parts[pace.shown];
      pace.timer = setTimeout(() => { pace.timer = 0; pace.shown++; render(store.state); },
        paceMs(next.kind === 'sticker' ? '' : (next.title || '') + next.text));
    }
    const visible = Math.min(pace.shown, parts.length);
    // One sound per proactive turn. Ordinary chat still announces each new bubble.
    if (visible > pace.heard) {
      const first = pace.heard === 0;
      pace.heard = visible;
      if (!run?.trigger || (first && key === run.id + '/e0')) onHer?.(first ? run : undefined);
    }
    return visible;
  }

  // ---- transcript ----
  function herReply(list, key, text, done, run, at, history) {
    const ctx = run ? deliveryContext(store, run) : {};
    const cwd = store.state.sessions.get(store.state.companionId)?.cwd;
    const md = source => bareUrls(markdown(source, chipLinks(ctx.renderFile, cwd)));
    const { parts: all, pending } = segments(text, done);
    const parts = all.slice(0, reveal(key, all, history, run));
    const more = parts.length < all.length;
    const bodies = parts.map(part => part.kind === 'sticker' ? '' : md(part.text));
    // Entries into reported work go at the bottom of her last card, or after her last message.
    const entries = done && run && !more ? ctx.entries() : '';
    const image = done && run && !more ? ctx.image() : undefined;
    const lastCard = parts.findLastIndex(part => part.kind === 'card');
    parts.forEach((part, i) => {
      let html;
      if (part.kind === 'sticker') html = stickerHtml(part.tag);
      else if (part.kind === 'bubble') html = `<div class="bub say md">${bodies[i]}</div>`;
      else {
        const own = i === lastCard;
        const thumb = own && image ? `<button class="thumb" data-task="${esc(image.taskId)}" data-run="${esc(image.runId || '')}" data-file="${esc(image.file)}" aria-label="查看 ${esc(image.file)}"></button>` : '';
        html = `<div class="card">${thumb}<div class="card-hd">${esc(part.title)}</div><div class="card-bd md">${bodies[i]}</div>${own && entries ? `<div class="card-acts">${entries}</div>` : ''}</div>`;
      }
      list.push({ key: `${key}/${i}`, her: true, at, peek: plainLine(part), html: `<div class="av"></div>${html}` });
    });
    if (entries && lastCard < 0) list.push({ key: key + '/entries', her: true, at, html: `<div class="av"></div><div class="entries">${entries}</div>` });
    return { pending, more };
  }
  // When a message first showed: its record time for history, the moment it appeared for new ones.
  // A new message never sorts above one that showed before it, even if the clock was set back.
  const shownAt = new Map();
  let lastShown = 0;
  const seenAt = (key, recorded, history) => {
    if (!shownAt.has(key)) {
      const at = history ? recorded || Date.now() : Math.max(Date.now(), lastShown);
      shownAt.set(key, at);
      if (!history) lastShown = at;
    }
    return shownAt.get(key);
  };
  // Store replaces changed runs. Reuse settled bubbles until their run or delivery changes.
  const settled = new WeakMap();
  function items(state, older) {
    const list = [];
    const user = (key, input, message, recorded, history) => {
      const words = userWords(input, message);
      const tag = !words.ref && stickerTag(words.text || '');
      list.push({ key, me: true, at: seenAt(key, recorded, history), html: `<div class="av you"></div>` + (tag ? stickerHtml(tag) :
        `<div class="bub">${words.ref ? `<span class="rf">${words.ref}</span>` : ''}${withPathChips(words.text || '（看一下这些批注）')}</div>`) });
    };
    // After a message has gone, text in the box means the user is writing the next one: she waits, and says so.
    const userTyping = waitingForUser() && typing.draft;
    revealing = false;
    // Messages read in the order they appeared: a message sent while she was still writing another
    // reply stays above that reply. Each run is split where her reply begins; her part is placed by
    // when it showed (or last, while it has not), the user's part by when it was sent.
    const segments = [];
    const cwd = state.sessions.get(state.companionId)?.cwd;
    let pacing = false;
    for (const run of store.companionRuns()) {
      const cached = settled.get(run);
      if (cached && cached.cwd === cwd && (!cached.links || cached.links.every(({id,task,report,session}) =>
        state.tasks.get(id) === task && state.runs.get(run.reportedRuns?.[id]) === report &&
        state.sessions.get(task?.sessionId) === session))) {
        segments.push(...cached.segments);
        continue;
      }
      const history = !primed || older?.has(run.id);
      const start = segments.length;
      const begin = list.length;
      let split;
      const started = Date.parse(run.queuedAt || run.startedAt) || 0;
      const preview = store.preview(run.id);
      const liveRun = store.isLive(run);
      const outreachLike = run.source === 'review';
      if (run.source === 'user') user(run.id + '/in', run.input, run.taskMessages?.[0], started, history);
      const arrived = liveRun ? (outreachLike ? '' : preview?.text) : run.result;
      // Tool calls can move a live reply into earlierReplies before the phone is ready.
      // Keep one hold for the turn and the same bubble key when that happens.
      const firstReply = run.earlierReplies?.[0]?.text || arrived;
      // A quick next answer must not overtake the last timed bubble of the previous turn.
      const waiting = held(run, firstReply, history) ||
        (pacing && firstReply && !history && !shownAt.has(run.id + '/e0'));
      const text = waiting ? '' : arrived;
      const after = Math.min(preview?.after ?? run.replyAfter ?? run.directives.length, run.directives.length);
      let pending = false, more = false;
      for (let i = 0; i <= run.directives.length; i++) {
        if (i) user(`${run.id}/d${i}`, run.directives[i - 1], run.taskMessages?.[i], started, history);
        if (!waiting) run.earlierReplies?.forEach((item, n) => {
          if (Math.min(item.after, run.directives.length) === i) more = herReply(list, `${run.id}/e${n}`, item.text, true, run.trigger ? run : undefined, seenAt(`${run.id}/e${n}`, started, history), history).more || more;
        });
        if (after === i && text && !/^\s*NO_REPLY\s*$/.test(text)) {
          split = list.length;
          const key = run.id + '/e' + (run.earlierReplies?.length ?? 0);
          const shown = herReply(list, key, text, !liveRun || !!preview?.textDone, run, seenAt(key, Date.parse(run.endedAt) || started, history), history);
          pending = shown.pending; more = shown.more || more;
        }
      }
      split ??= list.length;
      pacing ||= more;
      if (waiting || more) revealing = true;
      // While a sent message waits for the user to stop writing, she has not started: no dots yet.
      if (waiting || more || run.status === 'running' && (!text || pending || preview?.textDone) && !outreachLike) {
        list.push({ key: run.id + '/typing', her: true, html: `<div class="av"></div><div class="bub">${dots}</div>` });
        // Model retries and waits are system facts, shown in plain text.
        if (preview?.activity) list.push({ key: run.id + '/activity', sys: true, html: esc(preview.activity) });
      }
      // Notices meant for the user carry a link to where they can act on them.
      run.notices?.forEach((notice, n) => {
        if (notice.link) list.push({ key: `${run.id}/n${n}`, sys: true, urgent: true, text: notice.text,
          html: `${esc(notice.text)} <a href="#" data-href="${esc(notice.link)}">去查看</a>` });
      });
      const failure = run.error || failed[run.status];
      // A failure is one plain line; the full text (stacks, paths) stays in the tooltip.
      const firstLine = run.error?.split(/\r?\n/)[0].replace(/\s+Require stack:.*$/, '');
      // Limits, images and keys rejected by the service are fixed in model settings.
      const fix = run.error && modelFixable.test(run.error) ? ' <a href="#" data-href="miku:settings/model">去模型设置</a>' : '';
      if (failure && run.source !== 'review') list.push({ key: run.id + '/err', sys: true, urgent: true,
        text: run.error ? '出错了：' + firstLine : failure,
        html: run.error ? `<span title="${esc(run.error)}">${esc('出错了：' + firstLine)}</span>${fix}` : esc(failure) });
      const mine = list.splice(begin), hers = mine.splice(split - begin);
      if (history) for (const item of [...mine, ...hers]) {
        item.history = true;
        if (item.peek !== undefined || item.urgent) seen.add(item.key);
      }
      if (mine.length) segments.push({ at: mine.find(item => item.at)?.at ?? 0, items: mine });
      if (hers.length) segments.push({ at: hers.find(item => item.her && item.at)?.at
        ?? (liveRun ? Infinity : Date.parse(run.endedAt || run.startedAt) || 0), items: hers });
      if (!liveRun && !waiting && !more) {
        const links = run.taskIds?.map(id => {
          const task = state.tasks.get(id);
          return { id, task, report:state.runs.get(run.reportedRuns?.[id]), session:state.sessions.get(task?.sessionId) };
        });
        settled.set(run, { cwd, links, segments:segments.slice(start) });
      }
    }
    segments.sort((a, b) => a.at - b.at);
    // One "she is writing" mark at most, at the bottom.
    const ordered = segments.flatMap(segment => segment.items);
    const lastTyping = ordered.findLastIndex(item => item.her && item.key.endsWith('/typing'));
    ordered.forEach((item, i) => {
      if (!item.her || !item.key.endsWith('/typing') || i === lastTyping) list.push(item);
    });
    if (userTyping) list.push({ key: 'me/typing', me: true, html: `<div class="av you"></div><div class="bub">${dots}</div>` });
    stampTimes(list);
    for (const [id, text] of state.notices) list.push({ key: 'notice/' + id, sys: true, urgent: true, text, html: esc(text) });
    if (state.storageError) list.push({ key: 'storage-error', sys: true, urgent: true, text: state.storageError, html: esc(state.storageError) });
    for (const [id, { sessionId, request }] of state.interactions) list.push({ key: 'ask/' + id, sys: true, urgent: true, text: request.title, ask: { id, sessionId, request } });
    return list;
  }
  // A centred time goes with the first message, from either side, that shows five minutes or more after the one before.
  function stampTimes(list) {
    let lastAt = -Infinity;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (item.at === undefined) continue;
      if (item.at - lastAt >= GAP_MS) { list.splice(i, 0, { key: item.key + '/time', time: true, html: esc(stamp(item.at)) }); i++; }
      lastAt = item.at;
    }
  }
  function askHtml({ id, sessionId, request }) {
    const title = sessionId === store.state.companionId ? undefined : store.tasks().find(t => t.sessionId === sessionId)?.title;
    const owner = title ? `（${esc(title)}）` : '';
    const head = `<b>${esc(request.title)}</b>${owner}${request.message ? `<br>${esc(request.message)}` : ''}`;
    let body = '';
    if (request.kind === 'select') body = (request.options || []).map(o => `<button data-answer="${esc(o.value)}">${esc(o.label)}</button>`).join('');
    else if (request.kind === 'confirm') body = '<button data-answer="true">确定</button><button data-answer="false">取消</button>';
    else body = `<input data-field type="${request.secret ? 'password' : 'text'}" value="${esc(request.initial || '')}"><button data-answer-field>提交</button><button data-answer="">取消</button>`;
    return `<div class="ask" data-ask="${esc(id)}" data-session="${esc(sessionId)}">${head}<div class="ask-acts">${body}</div></div>`;
  }
  let loadingPage, pageError = false, frame;
  function checkHistory() {
    // The CRT hides chat with display:none. A zero-height viewport cannot need another page.
    if (!expanded || !store.state.before || pageError || loadingPage || !stream.clientHeight) return;
    if (stream.scrollHeight <= stream.clientHeight || (!pinned && stream.scrollTop < 180)) void loadOlder();
  }
  async function loadOlder() {
    const { before, runs } = store.state;
    if (loadingPage || !expanded || !before) return;
    // A reconnect replaces the snapshot. Never splice an old response into a new timeline.
    loadingPage = runs;
    try {
      const page = await api('/conversation?before=' + encodeURIComponent(before));
      if (runs !== store.state.runs) return;
      pageError = false;
      store.prependHistory(page);
    } catch {
      if (runs !== store.state.runs) return;
      pageError = true;
      render(store.state);
    } finally {
      if (loadingPage === runs) loadingPage = undefined;
    }
  }

  function readingAnchor() {
    // An older answer can land after the first queued question. Anchor what is
    // still visible below the fade when the page arrives, not when it was requested.
    const view = stream.getBoundingClientRect();
    const top = view.top + parseFloat(getComputedStyle(stream).paddingTop);
    for (const el of stream.children) {
      if (!el.classList.contains('m')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.top >= view.bottom) break;
      if (rect.bottom > top) return { el, top:rect.top };
    }
  }

  function render(state, older) {
    if (frame) { cancelAnimationFrame(frame); frame = undefined; }
    const anchor = older && expanded && !pinned && readingAnchor();
    const list = items(state, older);
    if (pageError) list.unshift({key:'history-error',sys:true,html:'<button data-retry-history>未能加载更早的消息，点击重试</button>'});
    const keep = new Set(list.map(item => item.key));
    for (const [key, el] of nodes) if (!keep.has(key)) { el.remove(); nodes.delete(key); dropThumb(key); }
    let previous = null;
    list.forEach((item, i) => {
      let el = nodes.get(item.key);
      const html = item.ask ? askHtml(item.ask) : item.html;
      const arriving = !el && expanded && !item.history && (item.me || item.her);
      if (!el) {
        el = document.createElement('div');
        nodes.set(item.key, el);
      }
      // Her consecutive messages share one avatar, shown beside the last of them.
      const cls = item.time ? 'ts' : item.sys ? 'sys' : item.me ? 'm me' + (list[i + 1]?.me ? '' : ' tail') : 'm her' + (list[i + 1]?.her ? '' : ' tail');
      if (el.className !== cls) el.className = cls;
      if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; fillThumb(item.key, el); }
      if (previous ? previous.nextSibling !== el : stream.firstChild !== el) (previous ? previous.after(el) : stream.prepend(el));
      // Animate only new bubbles without changing the scroll anchor.
      if (arriving) animate(el, [{ opacity: .28, translate: '0 .35rem' }, { opacity: 1, translate: '0 0' }]);
      previous = el;
    });
    attention(list);
    if (pinned) stream.scrollTop = stream.scrollHeight;
    else if (anchor && anchor.el.isConnected) stream.scrollTop += anchor.el.getBoundingClientRect().top - anchor.top;
    checkHistory();
  }

  // A card's preview image comes from the task's own output through the result preview.
  function fillThumb(key, el) {
    const button = el.querySelector('.thumb');
    if (!button) return dropThumb(key);
    const { task, run, file } = button.dataset;
    const cached = thumbs.get(key);
    const show = url => { if (button.isConnected) button.innerHTML = `<img alt="" src="${esc(url)}">`; };
    if (cached?.file === file) return cached.url.then(show, () => {});
    dropThumb(key);
    const url = desktop.preview.open(task, file, run || undefined);
    thumbs.set(key, { file, url });
    url.then(show, () => { button.remove(); });
  }
  function dropThumb(key) {
    const cached = thumbs.get(key);
    if (!cached) return;
    thumbs.delete(key);
    cached.url.then(url => desktop.preview.close(url), () => {});
  }

  // ---- collapsed: her avatar, an unread count and a one-line peek ----
  const seen = new Set();
  let primed = false, peeked = null, peekTimer = 0, urgentShown = false, transient = null, shownUnread = 0;
  function attention(list) {
    // History that was already there when the window opened is not news.
    if (!primed || expanded) for (const item of list) if (item.peek !== undefined || item.urgent) seen.add(item.key);
    primed = !!store.state.companionId;
    const unread = list.filter(item => item.peek !== undefined && !seen.has(item.key));
    badge.hidden = expanded || !unread.length;
    // The dot pops when it appears or its count goes up.
    if (!badge.hidden && unread.length > shownUnread)
      animate(badge, [{ scale: '.72' }, { scale: '1.12', offset: .48 }, { scale: '1' }], 230);
    shownUnread = badge.hidden ? 0 : unread.length;
    badge.textContent = unread.length > 99 ? '99+' : String(unread.length);
    if (expanded || transient || chat.hidden) return expanded && hidePeek();
    // What needs the user stays until it is handled; her newest line shows for a few seconds.
    const urgent = list.findLast(item => item.ask || item.key === 'storage-error') ??
      list.findLast(item => item.urgent && !seen.has(item.key));
    if (urgent) { urgentShown = true; return showPeek(urgent.text, true); }
    if (urgentShown) { urgentShown = false; hidePeek(); }
    const newest = unread.at(-1);
    if (newest && newest.key !== peeked) { peeked = newest.key; showPeek(newest.peek, false, PEEK_MS); }
  }
  function showPeek(text, system, ms) {
    clearTimeout(peekTimer);
    const changed = peek.hidden || peek.textContent !== text;
    peek.innerHTML = system ? `<div class="sys">${esc(text)}</div>` : `<div class="bub say">${esc(text)}</div>`;
    peek.hidden = false;
    if (changed) animate(peek, [{ opacity: .3, translate: '-.45rem 0' }, { opacity: 1, translate: '0 0' }]);
    if (ms) peekTimer = setTimeout(hidePeek, ms);
  }
  function hidePeek() { clearTimeout(peekTimer); peek.hidden = true; }
  function setExpanded(on, manual = false) {
    if (expanded === on) return;
    expanded = on;
    onExpand?.(on, manual);
    localStorage.setItem('chat-expanded', String(on));
    layout();
    render(store.state);
    if (on) {
      animate(stream, [{ opacity: .1, translate: '0 .65rem' }, { opacity: 1, translate: '0 0' }], 190);
      animate(comp, [{ opacity: .4 }, { opacity: 1 }], 140);
    } else {
      animate(opener.querySelector('.portrait'), [{ scale: '.82' }, { scale: '1.045', offset: .55 }, { scale: '1' }], 180);
    }
  }
  function layout() {
    chat.classList.toggle('closed', !expanded);
    document.body.classList.toggle('chat-full', expanded);
    opener.setAttribute('aria-expanded', String(expanded));
    syncComposerLayout();
    latest.hidden = true;
    pinned = true;
    stream.scrollTop = stream.scrollHeight;
  }
  opener.onclick = peek.onclick = () => { setExpanded(true); (input.disabled ? $('connect') : input).focus(); };
  // Clicking the room outside the conversation puts it away; the side rail and panels do not.
  $('stage').addEventListener('pointerdown', () => { if (expanded) setExpanded(false, true); });

  // Only the user scrolling up unpins the view; scrolls caused by layout (the box growing) never do.
  let layoutAt = 0;
  const layoutMoved = () => Date.now() - layoutAt < 250;
  stream.addEventListener('scroll', () => {
    if (!expanded) return;
    const bottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight <= 4;
    if (bottom) pinned = true;
    else if (!pinned || stream.scrollTop < 180 || !layoutMoved()) pinned = false;
    else stream.scrollTop = stream.scrollHeight;
    latest.hidden = pinned;
    checkHistory();
  });
  new ResizeObserver(() => {
    layoutAt = Date.now();
    if (pinned) stream.scrollTop = stream.scrollHeight;
    checkHistory();
  }).observe(stream);
  latest.onclick = () => { pinned = true; stream.scrollTop = stream.scrollHeight; latest.hidden = true; };

  stream.addEventListener('click', async event => {
    if (event.target.closest('[data-retry-history]')) return loadOlder();
    const task = event.target.closest('[data-task]');
    if (task) return onOpenTask({id:task.dataset.task,file:task.dataset.file,runId:task.dataset.run,
      changes:task.hasAttribute('data-changes'),listFiles:task.hasAttribute('data-list-files')});
    const link = event.target.closest('[data-href]');
    if (link) { event.preventDefault(); return onLink(link.dataset.href); }
    const ask = event.target.closest('[data-ask]');
    if (ask) {
      const button = event.target.closest('[data-answer], [data-answer-field]');
      if (!button) return;
      const raw = button.hasAttribute('data-answer-field') ? ask.querySelector('[data-field]').value : button.dataset.answer;
      const value = raw === 'true' ? true : raw === 'false' ? false : raw === '' ? undefined : raw;
      await api(`/sessions/${encodeURIComponent(ask.dataset.session)}/answer`, { id: ask.dataset.ask, value }).catch(error => system(error.message));
    }
  });
  stream.addEventListener('contextmenu', async event => {
    const delivery = event.target.closest('[data-task][data-file]');
    const href = event.target.closest('[data-href]')?.dataset.href;
    const file = delivery?.dataset.file ?? (href && chatFilePath(href));
    const taskId = delivery?.dataset.task, runId = delivery?.dataset.run || undefined;
    const target = file ? { kind:'file', taskId, file, runId } :
      href && /^https?:\/\//i.test(href) ? { kind:'web', href } : undefined;
    if (!target) return;
    event.preventDefault();
    try {
      if (await desktop.chatLinkMenu(target)) {
        if (taskId) onOpenTask({ id:taskId, file, runId });
        else onLink(href);
      }
    } catch (error) { system(error.message); }
  });

  // Report only the current composer facts. Retries reuse the original interaction times.
  let typing = { draft:false }, clearedAt, pickerAt;
  let revealing = false, reporting = false, reportAgain = false, draftRetry;
  // She is waiting on the user: a sent message is queued for her and she is not in the middle of a turn.
  const waitingForUser = () => {
    const runs = store.companionRuns();
    return runs.some(run => run.source === 'user' && run.status === 'queued') && !runs.some(run => run.status === 'running');
  };
  async function reportDraft(retry = true) {
    clearTimeout(draftRetry);
    if (reporting) { reportAgain = true; return; }
    reporting = true;
    do {
      reportAgain = false;
      try { await api('/typing', typing); }
      catch {
        // Only the idempotent input state gets a second attempt.
        if (retry && !reportAgain) draftRetry = setTimeout(() => {
          if (store.state.connected) void reportDraft(false);
        }, 250);
      }
      retry = true;
    } while (reportAgain);
    reporting = false;
  }
  function syncDraft({ edited = false, reconnect = false } = {}) {
    const draft = !!input.value.trim();
    if (edited && !draft && typing.draft) clearedAt = Date.now();
    // An automatic clear must not release a waiting turn before the message POST lands.
    if (!draft && !pickerAt && sending.length && !reconnect) return;
    if (!reconnect && draft === typing.draft && clearedAt === typing.clearedAt && pickerAt === typing.pickerAt) return;
    const changed = draft !== typing.draft;
    typing = { draft, clearedAt, pickerAt };
    void reportDraft();
    if (changed && !reconnect) render(store.state);
  }
  store.subscribe((state, events = []) => {
    // A new connection may be a restarted backend: tell it again.
    if (events.some(event => event.type === 'snapshot')) {
      loadingPage = undefined;
      pageError = false;
      syncDraft({ reconnect:true });
    }
    // Worker previews belong in the task panel. Never skip a mixed batch with a notice or dialog.
    if (events.length && events.every(e => e.sessionId && e.sessionId !== state.companionId && !e.storageError &&
      ['text','text-end','tool-start','tool-update','tool-end','status'].includes(e.type))) return;
    if (!document.hidden && events.length && events.every(e => e.type === 'text' && !e.storageError)) {
      frame ??= requestAnimationFrame(() => render(state));
      return;
    }
    const page = events.find(e => e.type === 'history');
    render(state, page && new Set(page.runs.map(run => run.id)));
  });
  layout();
  render(store.state);

  // ---- composer ----
  const maxAttachments = 10;
  let attachments = [];
  const hint = () => context?.annotations?.length ? '再补一句（可以不写）' : '和 Miku 说点什么';
  function renderContext() {
    ctxRow.hidden = !context && !attachments.length && !unsent.length;
    if (!input.disabled) input.placeholder = hint();
    if (ctxRow.hidden) return;
    let label = '', mark = 'list';
    if (context?.taskId && (context.file || context.step !== undefined || !context.annotations?.length)) {
      const task = store.task(context.taskId);
      label = `关于 <b>${esc(context.file || task?.title || '任务')}</b>` + (context.step !== undefined ? ` · 第 ${context.step + 1} 步` : '');
    }
    if (context?.quote) {
      mark = 'quote';
      label = (label ? label + ' · ' : '') + `引用 <b>${esc(context.quote.slice(0, 22))}${context.quote.length > 22 ? '…' : ''}</b>`
        + (context.note ? ' · ' + esc(context.note.slice(0, 30)) + (context.note.length > 30 ? '…' : '') : '');
    }
    if (attachments.length && !context) mark = 'file';
    const attachmentRow = attachments.length ? '<div class="annotation-item"><span>附件 <b>' +
      esc(attachments.map(f => baseName(f.path)).join('、')) +
      '</b></span><button class="ib x" data-clear-files aria-label="移除附件">'+icon('x')+'</button></div>' : '';
    const groups = context?.annotations || [];
    const rows = groups.map((draft,i) => `<div class="annotation-item"><span><b>${esc(draft.file)}</b> · ${draft.notes.length} 条批注</span><button class="ib x" data-remove="${i}" aria-label="移除 ${esc(draft.file)} 的批注">${icon('x')}</button></div>`).join('');
    const ordinary = label ? `<div class="annotation-item"><span class="tx">${label}</span><button class="ib x" data-clear aria-label="移除引用" title="移除引用">${icon('x')}</button></div>` : '';
    const saved = unsent.map(({value,ctx,files,sticker},i) => {
      const name = value || ctx?.quote || ctx?.file || ctx?.annotations?.[0]?.file || (files.length ? baseName(files[0].path) : '任务引用');
      return `<div class="annotation-item"><button class="tx" data-restore-draft="${i}">${sticker ? '重发表情 '+stickerHtml(stickerTag(value)) : '取回草稿 · '+esc(name)}</button>
        <button class="ib x" data-dismiss-draft="${i}" aria-label="丢弃这条草稿">${icon('x')}</button></div>`;
    }).join('');
    ctxRow.innerHTML = icon(mark) + '<div class="annotation-list">'+saved+rows+ordinary+attachmentRow+'</div>';
    ctxRow.onclick = event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.hasAttribute('data-restore-draft')) {
        if (input.disabled) return;
        const [saved] = unsent.splice(+button.dataset.restoreDraft,1);
        if (saved.sticker) { send(saved.value); renderContext(); return; }
        if (input.value || context || attachments.length) unsent.push(takeDraft());
        restore(saved); input.focus(); return;
      }
      if (button.hasAttribute('data-dismiss-draft')) {
        unsent.splice(+button.dataset.dismissDraft,1);
        renderContext(); return;
      }
      if (button.hasAttribute('data-remove')) {
        // Removing them here removes the marks on the result too.
        const group = groups[Number(button.dataset.remove)];
        group.draft.consume(group.notes);
        return removeAnnotation(group.draft);
      }
      if (button.hasAttribute('data-clear-files')) { attachments = []; renderContext(); return; }
      if (context) setContext(groups.length ? {taskId:context.taskId,annotations:groups} : null);
    };
  }
  function removeAnnotation(draft) {
    if (!context?.annotations?.some(item => item.draft === draft)) return;
    const annotations = context.annotations.filter(item => item.draft !== draft);
    setContext(annotations.length || context.file || context.quote || context.step !== undefined ? {...context,annotations} : null);
  }
  function updateAnnotation(taskId,draft) {
    const notes = [...draft.notes];
    if (!notes.length) return removeAnnotation(draft);
    const base = context?.taskId === taskId ? context : {taskId};
    const annotations = [...(base.annotations || [])];
    const index = annotations.findIndex(item => item.draft === draft);
    annotations[index < 0 ? annotations.length : index] = { draft, file: draft.file, notes };
    setContext({...base,file:base.file === draft.file ? undefined : base.file,annotations});
  }
  const contextListeners = new Set();
  function setContext(next) {
    context = next; renderContext();
    if (next) setExpanded(true);
    for (const notify of contextListeners) notify();
  }
  function syncComposerLayout() {
    if (!expanded) return;
    const stick = pinned;
    layoutAt = Date.now();
    latest.style.setProperty('--composer-height', comp.offsetHeight + 'px');
    if (stick) { pinned = true; stream.scrollTop = stream.scrollHeight; }
  }
  // Writing keeps the newest messages in view.
  input.addEventListener('input', () => { pinned = true; latest.hidden = true; syncComposerLayout(); syncDraft({ edited:true }); });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void send(); }
  });
  sendButton.onclick = () => send();

  // A folder goes with the message as its path, part of the user's own words; a file is an attachment.
  function insertPath(path) {
    const start = input.selectionStart ?? input.value.length, end = input.selectionEnd ?? start;
    const before = input.value.slice(0, start), text = (before && !/\s$/.test(before) ? ' ' : '') + path + ' ';
    input.value = before + text + input.value.slice(end);
    input.selectionStart = input.selectionEnd = start + text.length;
    syncComposerLayout(); input.focus(); syncDraft();
  }
  function addPaths(items) {
    let skipped = 0;
    for (const item of items) {
      if (item.directory) insertPath(item.path);
      else if (attachments.some(file => file.path === item.path)) continue;
      else if (attachments.length < maxAttachments) attachments.push({ path: item.path });
      else skipped++;
    }
    renderContext();
    if (skipped) system(`一次最多 ${maxAttachments} 个附件，多出的 ${skipped} 个没有加上。`);
  }
  const menu = $('attach-menu'), picker = $('sticker-pick');
  const place = (pop, anchor) => pop.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open') return;
    const box = comp.getBoundingClientRect();
    pop.style.left = anchor.getBoundingClientRect().left + 'px';
    pop.style.setProperty('--anchor-bottom', innerHeight - box.top + 'px');
    if (pop === picker) pop.style.width = box.width + 'px';
  });
  place(menu, $('attach-btn'));
  place(picker, comp);
  menu.onclick = async event => {
    const kind = event.target.closest('[data-pick]')?.dataset.pick;
    if (!kind) return;
    menu.hidePopover();
    try {
      if (kind === 'folder') { const folder = await desktop.files.pickFolder(); if (folder) insertPath(folder); }
      else addPaths((await desktop.files.pick()).map(path => ({ path })));
    } catch (error) { system(error.message); }
  };
  document.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault(); event.dataTransfer.dropEffect = 'copy';
  });
  document.addEventListener('drop', async event => {
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    setExpanded(true);
    try { addPaths(await desktop.files.dropped(event.dataTransfer.files)); }
    catch (error) { system(error.message); }
  });

  const picking = () => { pickerAt = Date.now(); syncDraft(); };
  picker.addEventListener('beforetoggle', event => {
    if (event.newState === 'open') return picking();
    if (pickerAt === undefined) return; // A selection closes the popover as part of sending.
    pickerAt = undefined;
    if (!input.disabled) clearedAt = Date.now();
    syncDraft();
  });
  mountStickerPicker(picker, text => {
    pickerAt = undefined;
    picker.hidePopover();
    send(text);
  }, picking);

  function takeDraft() {
    const ctx = context?.annotations?.length ? { ...context,
      annotations: context.annotations.map(group => ({ ...group, shot: group.shot || group.draft.shot })) } : context;
    // Each pending message owns its marks and screenshot. Start the next canvas at mark 1.
    for (const {draft,notes,shot} of ctx?.annotations || []) draft.consume(notes, shot);
    return { value: input.value, ctx, files: attachments };
  }
  function restore({value,ctx,files}) {
    for (const group of ctx?.annotations || []) group.draft = group.draft.restore(group.notes, group.shot);
    input.value = value;
    attachments = files;
    setContext(ctx);
    syncComposerLayout(); syncDraft();
  }
  function send(sticker) {
    if (input.disabled) return;
    const item = sticker ? { value: sticker, sticker: true, ctx: null, files: [] } : takeDraft();
    if (!item.value.trim() && !item.ctx?.quote && !item.ctx?.annotations?.length && !item.files.length) return;
    // Capture before waiting for screenshots, prior receipts or the phone reaction.
    item.roomAction = currentAction?.();
    sending.push(item);
    // Reserve this exact draft until its receipt. Changes from here belong to the next click.
    if (!sticker) {
      input.value = '';
      attachments = [];
      setContext(null);
      syncComposerLayout();
    }
    if (sending.length === 1) void submit();
  }
  async function post({value,ctx,files,roomAction}) {
    let text = value.trim();
    // A quote from a file outside any task names that file, so she knows where it came from.
    if (ctx?.quote) text = [(ctx.taskId || !ctx.file ? '' : ctx.file + ' 里的') + `「${ctx.quote}」`, ctx.note, text].filter(Boolean).join('\n');
    const groups = ctx?.annotations || [];
    const shots = await Promise.all(groups.map(group => group.shot));
    if (shots.some(shot => !shot)) {
      // Reopening the result gives the original draft a fresh capture.
      groups.forEach((group,i) => { if (!shots[i]) group.shot = null; });
      throw new Error('未能截取批注画面，请打开成果后重试。');
    }
    const notes = groups.flatMap(({file,notes},i) => notes.map(n => file +
      (groups.length > 1 ? '（截图 '+shots[i].split(/[\\/]/).pop()+'）' : '') +
      (n.sel ? ' [' + n.sel + ']' : '') + '：' + (n.text || '见截图')));
    const body = { text: text || '看一下这些附件', attachments:[...files.map(file => file.path),...shots] };
    if (roomAction) body.roomAction = roomAction;
    if (!body.attachments.length) delete body.attachments;
    if (ctx?.taskId) {
      body.context = { taskId: ctx.taskId, file: ctx.file || (groups.length === 1 ? groups[0].file : undefined), step: ctx.step, notes };
      body.text = text;
    }
    if (input.disabled) throw new Error('当前无法发送，请先在设置里选好模型。');
    await api('/messages', body);
  }

  async function submit() {
    sendButton.setAttribute('aria-busy','true');
    sendButton.title = '发送中';
    while (sending.length) {
      const item = sending[0];
      try { await post(item); }
      catch (error) {
        // The backend may have received this request. Any later clicks become editable drafts.
        unsent.unshift(...sending.splice(0));
        if (!unsent[0].sticker && !input.value && !context && !attachments.length) restore(unsent.shift());
        else renderContext();
        system(error.message);
        break;
      }
      sending.shift();
      onSent(item.ctx);
      if (expanded && !item.sticker) animate(sendButton.querySelector('svg'), [
        { translate: '0 0' }, { translate: '0 -.35rem', opacity: .2, offset: .42 },
        { translate: '0 .24rem', opacity: 0, offset: .45 }, { translate: '0 0', opacity: 1 },
      ], 210);
    }
    sendButton.removeAttribute('aria-busy');
    sendButton.title = '发送';
    syncDraft();
  }

  // System failures are plain text, never her voice.
  function system(text) {
    const el = document.createElement('div');
    el.className = 'sys'; el.textContent = text;
    stream.append(el);
    if (pinned) stream.scrollTop = stream.scrollHeight;
    if (!expanded) { transient = text; showPeek(text, true); }
    setTimeout(() => {
      el.remove();
      if (transient === text) { transient = null; hidePeek(); render(store.state); }
    }, 8000);
  }

  // A hidden window shows held replies at once.
  document.addEventListener('visibilitychange', () => render(store.state));

  return {
    // Start the unread preview when it can actually be seen between games.
    setHidden(hidden) {
      if (chat.hidden === hidden) return;
      chat.hidden = hidden;
      if (!hidden) render(store.state);
    },
    /** The director's "not reading the phone yet": hold her new bubbles and the peek. */
    holdReply(on) {
      if (hold === on) return;
      hold = on;
      if (!on) { clearTimeout(holdTimer); render(store.state); }
    },
    reference(next) {
      setContext({...next,annotations:context?.taskId && context.taskId === next.taskId ? context.annotations : undefined});
    },
    updateAnnotation, context: () => context, system,
    onContextChange(fn) { contextListeners.add(fn); return () => contextListeners.delete(fn); },
    busy: () => !!input.value.trim(),
    expanded: () => expanded,
    collapse: () => setExpanded(false),
    /** Her reply still has bubbles waiting to show (paced or held). */
    revealing: () => revealing,
    focus: () => { setExpanded(true); input.focus(); },
    setEnabled(on, placeholder, connect = false) {
      const row = comp.querySelector('.row1');
      const changed = row.hidden !== connect;
      $('connect').hidden = !connect;
      row.hidden = connect;
      input.disabled = sendButton.disabled = $('sticker-btn').disabled = !on;
      comp.classList.toggle('disabled', !on && !connect);
      if (!on && picker.matches(':popover-open')) picker.hidePopover();
      input.placeholder = on ? hint() : placeholder;
      if (changed) syncComposerLayout();
    },
  };
}
