// The one conversation. Collapsed, it is her avatar with an unread count and a one-line peek;
// expanded, scrolling up brings older turns into view. Her reply is one text shown as several
// messages (bubbles, cards, stickers); extension dialogs and failures are plain system text.
import { animate } from './motion.js';
import { attachmentHtml, attachmentViews, draftAttachments, messageAttachments } from './chat-attachments.js';
import { deliveryContext } from './chat-results.js';
import { escapeHtml as esc, markdown } from './markdown.js';
import { plainLine, segments } from './segments.js';
import { mountStickerPicker, stickerHtml, stickerTag } from './stickers.js';
import { icon } from './panel.js';

const failed = { failed: '这一轮没有完成', stopped: '已停止', interrupted: '后台重启，这一轮被中断' };
const modelFixable = /max_(?:completion_)?tokens|max_output_tokens|context[ _-]?(?:length|window)|maximum context|image|vision|multimodal|api[ _-]?key|unauthori[sz]ed|authentication|登录已失效|\b40[13]\b/i;
const dots = '<div class="dots"><i></i><i></i><i></i></div>';
const absolute = /^(?:[a-z]:[\\/]|\/|\\\\)/i;
const baseName = path => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
const HOLD_MAX = 15_000, GAP_MS = 5 * 60_000;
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
const urlOrPath = /(?<![a-z\d+.-])(?<url>[a-z][a-z\d+.-]*:\/\/[^\s"<>，。；、]*)|\b[a-z]:[\\/][^\s"<>|*?，。；、]*|\\\\[^\s"<>|*?，。；、]+|(?<=^|\s)\/[^\s/，。；、]+(?:\/[^\s/，。；、]+)+/gi;
export function withPathChips(text) {
  let html = '', last = 0;
  for (const match of text.matchAll(urlOrPath)) {
    // Leave URLs in the escaped text, including any drive paths in their query.
    if (match.groups.url) continue;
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
function linkPath(href, cwd, resolveFile) {
  try { href = decodeURIComponent(href); } catch { /* Literal filename. */ }
  const target = resolveHere(href, cwd);
  return resolveFile ? resolveFile(href, target) : target;
}

function chipLinks(renderFile, cwd, resolveFile) {
  return (label, rawHref, embed) => {
    const target = linkPath(rawHref, cwd, resolveFile);
    // Reported files are matched by absolute path, so a link relative to her directory finds them too.
    if (target === null) return esc(label || rawHref);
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

export function documentMarkdown(text, file) {
  const folder = file.slice(0, Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1);
  return bareUrls(markdown(text, chipLinks(undefined, folder)));
}

export function createChat({ store, api, desktop, attention, onOpenTask, onOpenCard, onOpenAttachments, onSent, onLink, onHer, currentAction, onExpand }) {
  const $ = id => document.getElementById(id);
  const chat = $('chat'), stream = $('stream'), input = $('input'), ctxRow = $('ctx'), comp = $('comp');
  const opener = $('chat-open'), badge = opener.querySelector('.badge'), peek = $('chat-peek'), latest = $('chat-latest');
  const nodes = new Map();
  const media = attachmentViews(desktop, onOpenAttachments, system);
  let interruptTimer;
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
    // All surfaces consume these same paced segments, including while the room sleeps.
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
  function herReply(list, key, text, done, run, at, history, documents, ctx) {
    const cwd = store.state.sessions.get(store.state.companionId)?.cwd;
    const md = source => bareUrls(markdown(source, chipLinks(ctx.renderFile, cwd, ctx.resolveFile)));
    const { parts: all, pending } = segments(text, done);
    const parts = all.slice(0, reveal(key, all, history, run));
    const more = parts.length < all.length;
    const bodies = parts.map(part => {
      if (!part.href) return part.kind === 'sticker' ? '' : md(part.text);
      const path = linkPath(part.href, cwd, ctx.resolveFile);
      if (path === null) return '';
      const match = ctx.deliveryFile?.(path);
      return match?.attrs || `data-href="${esc(path)}"`;
    });
    // An inline card can contain any remaining task entries. A document opens its own result panel.
    const entries = done && run && !more ? ctx.entries() : '';
    const lastCard = parts.findLastIndex(part => part.kind === 'card' && !part.href && !part.result);
    const image = lastCard >= 0 && done && run && !more ? ctx.image() : undefined;
    parts.forEach((part, i) => {
      let html, card, documentPath;
      if (part.href) {
        // A draft link can arrive before the write tool. Wait for the turn to finish.
        if (!documents || !bodies[i]) return;
        const target = linkPath(part.href, cwd, ctx.resolveFile);
        const id = target.replaceAll('\\', '/').toLowerCase();
        if (documents.has(id)) return;
        documents.add(id);
        if (bodies[i].startsWith('data-href=')) documentPath = target;
      }
      if (part.result) {
        const id='miku:result/'+part.result;
        if (!documents || documents.has(id)) return;
        const attrs=ctx.result(part.result);
        if (attrs) documents.add(id);
        html=attrs ? `<button class="card" aria-controls="ws" ${attrs}>${icon('file')}<span>${esc(part.title)}</span>${icon('back')}</button>`
          : `<span class="bub say">${esc(part.title)}（原成果暂不可用）</span>`;
      }
      else if (part.kind === 'sticker') html = stickerHtml(part.tag);
      else if (part.kind === 'bubble') html = `<div class="bub say md">${bodies[i]}</div>`;
      else {
        const own = i === lastCard;
        if (!part.href) card = { title: part.title, body: bodies[i], image: own && image, entries: own ? entries : '' };
        html = `<button class="card" aria-controls="ws"${part.href ? ' ' + bodies[i] : ''}>${icon('file')}<span>${esc(part.title)}</span>${icon('back')}</button>`;
      }
      list.push({ key: `${key}/${i}`, her: true, at, card, documentPath, peek: plainLine(part), html: `<div class="av"></div>${html}` });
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
  const settled = new WeakMap(), originals = new WeakMap();
  const expiredOpenings = new WeakSet();
  // Probe only if a unique candidate would replace a relative link.
  function checkOriginal(run, path) {
    if (!originals.has(run)) originals.set(run, new Map());
    const cache = originals.get(run);
    if (!cache.has(path)) {
      cache.set(path, undefined);
      desktop.preview.missing(path).catch(() => false).then(missing => {
        cache.set(path, missing);
        settled.delete(run);
        frame ??= requestAnimationFrame(() => render(store.state));
      });
    }
    return cache.get(path);
  }
  function items(state, older) {
    const list = [];
    const user = (key, run, index, recorded, history) => {
      const message = run.taskMessages?.[index];
      const words = userWords(index ? run.directives[index - 1] : run.input, message);
      const files = messageAttachments(run,index);
      const tag = !files.length && !words.ref && stickerTag(words.text || '');
      const ref = words.ref ? '<span class="rf">' + words.ref + '</span>' : '';
      const legacy = message?.notes?.length && !files.some(f => f.notes)
        ? '<details class="attachment-rest"><summary>查看批注</summary><ol>' + message.notes.map(n => '<li>'+esc(n)+'</li>').join('') + '</ol></details>' : '';
      const text = files.length && !message && words.text === '看一下这些附件' ? '' : words.text;
      const body = files.length ? attachmentHtml(files) + (text ? '<div class="attachment-caption">' + withPathChips(text) + '</div>' : '')
        : withPathChips(text || (legacy ? '' : '（看一下这些批注）'));
      list.push({ key, me:true, files, at:seenAt(key, recorded, history), html:'<div class="av you"></div>' +
        (tag ? stickerHtml(tag) : '<div class="bub' + (files.length ? ' with-attachments' : '') + '">' + ref + legacy + body + '</div>') });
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
      if (expiredOpenings.has(run)) continue;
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
      const documents = liveRun ? undefined : new Set();
      // A tool call may move a card into earlierReplies. All parts of this
      // turn share the same authorized deliveries and deduplication set.
      const delivery = deliveryContext(store, run, path => checkOriginal(run, path));
      const outreachLike = run.source === 'review';
      if (run.source === 'user') user(run.id + '/in', run, 0, started, history);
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
        if (i) user(`${run.id}/d${i}`, run, i, started, history);
        if (!waiting) run.earlierReplies?.forEach((item, n) => {
          if (Math.min(item.after, run.directives.length) === i) more = herReply(list, `${run.id}/e${n}`, item.text, true, run.trigger ? run : undefined, seenAt(`${run.id}/e${n}`, started, history), history, documents, delivery).more || more;
        });
        if (after === i && text && !/^\s*NO_REPLY\s*$/.test(text)) {
          split = list.length;
          const key = run.id + '/e' + (run.earlierReplies?.length ?? 0);
          const shown = herReply(list, key, text, !liveRun || !!preview?.textDone, run, seenAt(key, Date.parse(run.endedAt) || started, history), history, documents, delivery);
          pending = shown.pending; more = shown.more || more;
        }
      }
      if (!liveRun && !waiting && !more && run.status==='returned' && run.sharedPictures?.length) {
        split ??= list.length;
        const key=run.id+'/pictures';
        const files=run.sharedPictures;
        list.push({key,her:true,files,at:seenAt(key,Date.parse(run.endedAt)||started,history),
          peek:files.length===1?'[图片]':'['+files.length+' 张图片]',
          html:'<div class="av"></div><div class="bub with-attachments">'+attachmentHtml(files)+'</div>'});
      }
      split ??= list.length;
      pacing ||= more;
      if (waiting || more) revealing = true;
      // While a sent message waits for the user to stop writing, she has not started: no dots yet.
      // The live run owns the stop control, independently of bubble timing.
      let interrupt = '';
      if (run.status === 'running' && !run.trigger && !outreachLike) {
        const remaining = preview?.tool || preview?.outputName || run.stopRequested ? 0 : Date.parse(run.startedAt) + 3000 - Date.now();
        if (remaining > 0) interruptTimer = setTimeout(() => render(store.state), remaining);
        else {
          const label = run.stopRequested ? '正在停止' : '停止当前回复';
          interrupt = `<button class="ib interrupt" data-interrupt="${esc(run.id)}" aria-label="${label}" title="${label}"${run.stopRequested ? ' disabled' : ''}>${icon('stop')}</button>`;
        }
      }
      if (interrupt || waiting || more || run.status === 'running' && (!text || pending || preview?.textDone) && !outreachLike) {
        list.push({ key: run.id + '/typing', her: true, stoppable:!!interrupt, html: `<div class="av"></div><div class="bub writing">${dots}</div>${interrupt}` });
        // Model retries and waits are system facts, shown in plain text.
        if (preview?.activity) list.push({ key: run.id + '/activity', sys: true, html: esc(preview.activity) });
      }
      // Notices meant for the user carry a link to where they can act on them.
      run.notices?.forEach((notice, n) => {
        if (notice.link) list.push({ key: `${run.id}/n${n}`, sys: true, urgent: true, text: notice.text,
          html: `${esc(notice.text)} <a href="#" data-href="${esc(notice.link)}">去查看</a>` });
      });
      if (run.stopError) list.push({ key: run.id + '/stop-error', sys: true, urgent: true, text: '停止失败：' + run.stopError, html: esc('停止失败：' + run.stopError) });
      const runError = run.status === 'stopped' ? undefined : run.error;
      const failure = runError || failed[run.status];
      // A failure is one plain line; the full text (stacks, paths) stays in the tooltip.
      const firstLine = runError?.split(/\r?\n/)[0].replace(/\s+Require stack:.*$/, '');
      // Limits, images and keys rejected by the service are fixed in model settings.
      const fix = runError && modelFixable.test(runError) ? ' <a href="#" data-href="miku:settings/model">去模型设置</a>' : '';
      if (failure && run.source !== 'review') list.push({ key: run.id + '/err', sys: true, urgent: true,
        text: runError ? '出错了：' + firstLine : failure,
        html: runError ? `<span title="${esc(runError)}">${esc('出错了：' + firstLine)}</span>${fix}` : esc(failure) });
      const mine = list.splice(begin), hers = mine.splice(split - begin);
      if (history) for (const item of [...mine, ...hers]) item.history = true;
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
    const activeTyping = ordered.findLastIndex(item => item.stoppable);
    const lastTyping = activeTyping >= 0 ? activeTyping : ordered.findLastIndex(item => item.her && item.key.endsWith('/typing'));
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
    clearTimeout(interruptTimer);
    const list = items(state, older);
    if (pageError) list.unshift({key:'history-error',sys:true,html:'<button data-retry-history>未能加载更早的消息，点击重试</button>'});
    const keep = new Set(list.map(item => item.key));
    for (const [key, el] of nodes) if (!keep.has(key)) { media.clear(el); el.remove(); nodes.delete(key); }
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
      if (el.dataset.html !== html) {
        media.clear(el);
        el.innerHTML = html; el.dataset.html = html;
        if (item.files?.length) media.bind(el,item.files);
        if (item.documentPath && desktop.preview?.document) {
          const button = el.querySelector('.card');
          button.disabled = true;
          desktop.preview.document(item.documentPath).catch(() => false).then(ok => {
            if (ok) { button.disabled = false; return; }
            const note = document.createElement('span');
            note.className = 'bub say';
            note.textContent = button.textContent.trim() + '（文件暂不可用）';
            button.replaceWith(note);
          });
        }
      }
      if (item.card) {
        const button = el.querySelector('.card');
        button.onclick = () => onOpenCard({ ...item.card, opener: button });
      }
      if (previous ? previous.nextSibling !== el : stream.firstChild !== el) (previous ? previous.after(el) : stream.prepend(el));
      // Animate only new bubbles without changing the scroll anchor.
      if (arriving) animate(el, [{ opacity: .28, translate: '0 .35rem' }, { opacity: 1, translate: '0 0' }]);
      previous = el;
    });
    if (expanded && pinned) stream.scrollTop = stream.scrollHeight;
    else if (anchor && anchor.el.isConnected) stream.scrollTop += anchor.el.getBoundingClientRect().top - anchor.top;
    const previousAttention = attention.state;
    attention.update(list, viewport(), chat.hidden && !document.hidden);
    primed = !!store.state.companionId;
    if (attention.state === previousAttention) renderAttention(previousAttention);
    checkHistory();
  }

  // ---- collapsed: her avatar, an unread count and a one-line peek ----
  let primed = false, transient = null, shownUnread = 0;
  attention.subscribe(renderAttention);

  // Defer layout reads until a genuinely unread bubble exists. Scrolling through
  // older messages must not acknowledge later messages below the viewport.
  function viewport() {
    if (!expanded || chat.hidden || document.hidden || !document.hasFocus() ||
        document.body.matches('.away,.ui-hidden') || $('ui').inert || document.querySelector('dialog[open]')) return;
    let view;
    return key => {
      const row = nodes.get(key)?.getBoundingClientRect();
      view ??= stream.getBoundingClientRect();
      return row && row.height > 0 && view.height > 0 && row.bottom > view.top && row.top < view.bottom;
    };
  }
  function readVisible() { attention.read(viewport()); }
  function renderAttention({count, badge:label, text}) {
    badge.hidden = expanded || !count;
    if (!badge.hidden && count > shownUnread)
      animate(badge, [{ scale: '.72' }, { scale: '1.12', offset: .48 }, { scale: '1' }], 230);
    shownUnread = badge.hidden ? 0 : count;
    badge.textContent = label;
    if (expanded || chat.hidden) return hidePeek();
    if (transient) return;
    // System prompts stay in the room, separate from her published replies.
    const urgent = attention.urgent();
    if (urgent) showPeek(urgent.text, true);
    else if (text) showPeek(text, false);
    else hidePeek();
  }
  function showPeek(text, system) {
    const changed = peek.hidden || peek.textContent !== text;
    if (!changed && peek.firstElementChild?.classList.contains('sys') === system) return;
    peek.innerHTML = system ? `<div class="sys">${esc(text)}</div>` : `<div class="bub say">${esc(text)}</div>`;
    peek.hidden = false;
    if (changed) animate(peek, [{ opacity: .3, translate: '-.45rem 0' }, { opacity: 1, translate: '0 0' }]);
  }
  function hidePeek() { peek.hidden = true; }
  function setExpanded(on, manual = false) {
    if (expanded === on) return;
    expanded = on;
    onExpand?.(on, manual);
    localStorage.setItem('chat-expanded', String(on));
    layout();
    // Store updates already maintain the conversation while it is collapsed.
    renderAttention(attention.state);
    if (on) {
      syncComposerLayout();
      readVisible();
      checkHistory();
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
    latest.hidden = true;
    pinned = true;
  }
  $('chat-close').onclick = () => {
    setExpanded(false, true);
    opener.focus({preventScroll:true});
  };
  opener.onclick = peek.onclick = () => { setExpanded(true); (input.disabled ? $('connect') : input).focus(); };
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
    readVisible();
    checkHistory();
  });
  new ResizeObserver(() => {
    if (!expanded) return;
    layoutAt = Date.now();
    if (pinned) stream.scrollTop = stream.scrollHeight;
    checkHistory();
  }).observe(stream);
  latest.onclick = () => { pinned = true; stream.scrollTop = stream.scrollHeight; latest.hidden = true; };

  function openLink(event) {
    const opener = event.target.closest('button.card');
    const task = event.target.closest('[data-task]');
    if (task) return onOpenTask({opener,id:task.dataset.task,file:task.dataset.file,runId:task.dataset.run,
      changes:task.hasAttribute('data-changes'),listFiles:task.hasAttribute('data-list-files')});
    const link = event.target.closest('[data-href]');
    if (link) { event.preventDefault(); return onLink(link.dataset.href, opener); }
  }
  stream.addEventListener('click', async event => {
    const attachment = event.target.closest('[data-attachment]');
    if (attachment) return media.show(attachment);
    if (event.target.closest('[data-retry-history]')) return loadOlder();
    const interrupt = event.target.closest('[data-interrupt]');
    if (interrupt) {
      interrupt.disabled = true;
      try { await api('/messages/interrupt', { runId: interrupt.dataset.interrupt }); }
      catch (error) { interrupt.disabled = false; system(error.message); }
      return;
    }
    const ask = event.target.closest('[data-ask]');
    if (!ask) return openLink(event);
    const button = event.target.closest('[data-answer], [data-answer-field]');
    if (!button) return;
    const raw = button.hasAttribute('data-answer-field') ? ask.querySelector('[data-field]').value : button.dataset.answer;
    const value = raw === 'true' ? true : raw === 'false' ? false : raw === '' ? undefined : raw;
    await api(`/sessions/${encodeURIComponent(ask.dataset.session)}/answer`, { id: ask.dataset.ask, value }).catch(error => system(error.message));
  });
  async function linkMenu(event) {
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
  }
  stream.addEventListener('contextmenu', linkMenu);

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
  syncComposerLayout();
  render(store.state);

  // ---- composer ----
  const maxAttachments = 10;
  let attachments = [], pasting = 0;
  ctxRow.addEventListener('wheel', event => {
    const strip = event.target.closest('.attachment-strip');
    if (!strip || event.ctrlKey || event.deltaX || !event.deltaY || strip.scrollWidth <= strip.clientWidth) return;
    event.preventDefault();
    strip.scrollLeft += event.deltaY;
  }, {passive:false});
  const hint = () => context?.annotations?.length ? '再补一句（可以不写）' : '和 Miku 说点什么';
  function renderContext() {
    ctxRow.hidden = !context && !attachments.length && !unsent.length;
    if (!input.disabled) input.placeholder = hint();
    media.clear(ctxRow);
    if (ctxRow.hidden) { ctxRow.replaceChildren(); return; }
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
    const groups = context?.annotations || [];
    const files = draftAttachments(attachments,groups);
    const ordinary = label ? `<div class="annotation-item"><span class="tx">${label}</span><button class="ib x" data-clear aria-label="移除引用">${icon('x')}</button></div>` : '';
    const saved = unsent.map(({value,ctx,files,sticker},i) => {
      const name = value || ctx?.quote || ctx?.file || ctx?.annotations?.[0]?.file || (files.length ? baseName(files[0].path) : '任务引用');
      return `<div class="annotation-item"><button class="tx" data-restore-draft="${i}">${sticker ? '重发表情 '+stickerHtml(stickerTag(value)) : '取回草稿 · '+esc(name)}</button>
        <button class="ib x" data-dismiss-draft="${i}" aria-label="丢弃这条草稿">${icon('x')}</button></div>`;
    }).join('');
    const strip = ctxRow.querySelector('.attachment-strip');
    const left = strip?.scrollLeft || 0;
    const added = files.length > (strip?.childElementCount || 0);
    ctxRow.innerHTML = (label ? icon(mark) : '') + '<div class="annotation-list">'+saved+ordinary+attachmentHtml(files,true)+'</div>';
    media.bind(ctxRow, files);
    const next = ctxRow.querySelector('.attachment-strip');
    if (next) next.scrollLeft = added ? next.scrollWidth : left;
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
      if (button.hasAttribute('data-attachment')) return media.show(button);
      if (button.hasAttribute('data-remove-attachment')) {
        const i = Number(button.dataset.removeAttachment);
        const group = groups[i - attachments.length];
        if (group) {
          group.draft.consume(group.notes);
          removeAnnotation(group.draft);
        } else { attachments.splice(i,1); renderContext(); }
        input.focus({preventScroll:true});
        return;
      }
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

  function addPaths(items) {
    let skipped = 0;
    const key = path => path.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase();
    for (const item of items) {
      if (attachments.some(file => key(file.path) === key(item.path))) continue;
      if (attachments.length < maxAttachments) attachments.push({ path: item.path, directory:!!item.directory });
      else skipped++;
    }
    renderContext();
    if (skipped) system(`一次最多 ${maxAttachments} 个附件，多出的 ${skipped} 个没有加上。`);
  }
  input.addEventListener('paste', async event => {
    const images = [...(event.clipboardData?.files ?? [])].filter(file => file.type.startsWith('image/'));
    if (!images.length || input.disabled) return;
    event.preventDefault();
    pasting++;
    try {
      for (const image of images) {
        if (attachments.length >= maxAttachments) { system('一次最多 10 个附件。'); break; }
        const path = await desktop.files.paste(new Uint8Array(await image.arrayBuffer()));
        addPaths([{path}]);
      }
    } catch { system('粘贴图片失败，请重新粘贴或选择文件。'); }
    finally { pasting--; }
  });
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
      if (kind === 'folder') { const path = await desktop.files.pickFolder(); if (path) { addPaths([{path,directory:true}]); input.focus(); } }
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
    if (pasting && !sticker) return system('图片还在添加，请稍后再发送。');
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
    const folders = files.filter(file=>file.directory).map(file=>file.path);
    const body = { text: text || '看一下这些附件', attachments:[...files.filter(file=>!file.directory).map(file => file.path),...shots] };
    if (folders.length) body.folders=folders;
    if (roomAction) body.roomAction = roomAction;
    if (!body.attachments.length) delete body.attachments;
    if (ctx?.taskId) {
      body.context = { taskId: ctx.taskId, file: ctx.file || (groups.length === 1 ? groups[0].file : undefined), step: ctx.step, notes };
      if (groups.length) body.context.annotationGroups = groups.map(({file,notes}) => ({file, count:notes.length}));
      body.text = text;
    }
    if (input.disabled) throw new Error('当前无法发送，请先在设置里选好模型。');
    await api('/messages', body);
  }

  async function submit() {
    sendButton.setAttribute('aria-busy','true');
    sendButton.setAttribute('aria-label','发送中');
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
    sendButton.setAttribute('aria-label','发送');
    syncDraft();
  }

  // System failures are plain text, never her voice.
  function system(text) {
    const el = document.createElement('div');
    el.className = 'sys'; el.textContent = text;
    stream.append(el);
    if (expanded && pinned) stream.scrollTop = stream.scrollHeight;
    if (!expanded) { transient = text; showPeek(text, true); }
    setTimeout(() => {
      el.remove();
      if (transient === text) { transient = null; hidePeek(); render(store.state); }
    }, 8000);
  }

  // Release the phone gesture on hide, keeping the shared inter-bubble cadence.
  document.addEventListener('visibilitychange', () => render(store.state));
  window.addEventListener('focus',readVisible);
  document.addEventListener('close',readVisible,true);
  new MutationObserver(readVisible).observe($('ui'),{attributes:true,attributeFilter:['inert']});

  return {
    openLink, linkMenu,
    readVisible,
    openLatest() {
      if (!expanded) setExpanded(true);
      else {
        pinned = true;
        latest.hidden = true;
        stream.scrollTop = stream.scrollHeight;
        readVisible();
      }
      (input.disabled ? $('connect') : input).focus({preventScroll:true});
    },
    // Start the unread preview when the user leaves the CRT.
    setHidden(hidden) {
      if (chat.hidden === hidden) return;
      chat.hidden = hidden;
      if (!hidden) render(store.state);
    },
    // The backend may finish before she has picked up the phone. Suppress
    // only unshown live bubbles, never remove transcript or history entries.
    expireOpening(trigger) {
      if (!hold) return;
      const pending = store.companionRuns().findLast(run =>
        run.trigger === trigger && textSeen.get(run.id) && !shownAt.has(run.id + '/e0'));
      if (pending) {
        expiredOpenings.add(pending);
        render(store.state);
      }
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
    hasDraft: () => !!(input.value.trim() || context || attachments.length || sending.length || unsent.length),
    expanded: () => expanded,
    collapse: (manual = false) => setExpanded(false, manual),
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
