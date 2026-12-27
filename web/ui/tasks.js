// Tasks: the list, a running task's steps with stop, and a finished task's result with annotations.
// Input about a task always goes through the chat composer as context.
import { escapeHtml as esc, markdown } from './markdown.js';
import { chatFilePath, documentMarkdown, resolveHere } from './chat.js';
import { showResult } from './results.js';
import { createGallery } from './gallery.js';
import { selectedText } from './math.js';
import { photo } from './chat-attachments.js';
import { changesHtml, expandWrittenFile, fileTab, openTaskResult, removeBackgroundTab, resultHeader } from './result-tabs.js';
import { operation, taskProgress } from './task-progress.js';
import { header, icon, rerender } from './panel.js';

const live = new Set(['queued', 'running']);
const taskDate = ({run}) => new Date(run.endedAt || run.startedAt || run.queuedAt);
const pad = n => String(n).padStart(2,'0');
function timeHtml(at, status, now) {
  if (!Number.isFinite(at.getTime())) return '<span class="rt">—</span>';
  const year = at.getFullYear() === now.getFullYear() ? '' : at.getFullYear() + '/';
  const stamp = `${year}${pad(at.getMonth()+1)}/${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const minutes = Math.floor((now - at) / 60000);
  const label = status === 'running' ? (minutes > 0 ? `已进行 ${minutes} 分钟` : '刚刚开始') : status === 'queued' ? '排队时间' : '结束时间';
  return `<time class="rt" datetime="${at.toISOString()}" title="${label} · ${stamp}">${stamp}</time>`;
}
export function rowHtml(task, preview, at = taskDate(task), now = new Date()) {
  const status = task.run.status, running = live.has(status);
  const current = preview?.calls?.at(-1);
  const tool = current?.tool ?? (preview?.calls ? undefined : preview?.tool);
  const si = running ? '<span class="si"><span class="spin"></span></span>'
    : status === 'returned' ? `<span class="si">${icon('check')}</span>` : `<span class="si stopped">${icon('stop')}</span>`;
  const detail = task.run.stopError && running ? '停止失败' : running ? (task.run.stopRequested ? '正在停止…' : status === 'queued' ? '排队中' : preview?.caption || preview?.activity || (tool ? operation(tool, current?.detail ?? preview.toolDetail) : '思考中…'))
    : status === 'returned' ? '已返回' : status === 'failed' ? '未能完成' : status === 'stopped' ? '已停止' : '已中断';
  return `<button class="li ${running ? '' : 'done'}" data-task="${esc(task.id)}">${si}<div><div class="nm">${esc(task.title)}</div><div class="mt">${esc(detail.trim())}</div></div>${timeHtml(at,status,now)}</button>`;
}

export function tasksPanel({ store }) {
  return {
    render(el, _params, nav) {
      const draw = () => {
        const now = new Date(), today = now.toDateString();
        const current = [], earlier = [];
        for (const task of store.tasks()) {
          const at = taskDate(task);
          const group = at.toDateString() === today ? current : earlier;
          group.push({task, at, active:live.has(task.run.status)});
        }
        const section = (name, rows) => {
          if (!rows.length) return '';
          rows.sort((a,b) => b.active - a.active || b.at - a.at);
          return `<div class="gh">${name}</div>` + rows.map(({task,at}) => rowHtml(task,store.preview(task.runId),at,now)).join('');
        };
        const list = section('今天', current) + section('以前', earlier);
        el.innerHTML = header({ title:'任务' }) + `<div class="wb">${list || '<div class="empty">还没有交给她的事</div>'}</div>`;
      };
      draw();
      el.onclick = event => {
        const row = event.target.closest('[data-task]');
        if (row) nav.open('task', { id: row.dataset.task });
      };
      const refresh = () => rerender(el, draw);
      const stop = store.subscribe((_state, events) => {
        if (events.some(e => e.type === 'snapshot' || e.task || e.type === 'tool-start' || e.type === 'tool-end' || e.type === 'status')) refresh();
      });
      const timer = setInterval(refresh, 30_000);
      return () => { stop(); clearInterval(timer); el.onclick = null; };
    },
  };
}

export function taskPanel({ store, api, desktop, chat, annotate, onPlayback, onPreview }) {
  return {
    child: true,
    render(el, params, nav) {
      const { id, file, runId } = params;
      const tabs = params.tabs ??= [];
      // The quote editor is a sibling of the changing task contents, even after the result arrives.
      const surface = document.createElement('div');
      surface.style.display = 'contents';
      el.replaceChildren(surface);
      let active, deliveryRunId, initialized = false, changesVisible = Boolean(params.changes);
      let steps = { steps: [], changes: [] }, loaded = false, mode = null, closed = false, request = 0;
      let detachResult, displayedRun, stoppingRun, runningHeader, progress, outputFrame;
      // A running task may finish on screen without the user opening its files.
      let requested = true;
      const tabSize = new ResizeObserver(() => {
        surface.querySelector('.file-tab[data-current=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
      });
      const remember = () => {
        tabSize.disconnect();
        if (active && detachResult) active.scrollTop = el.querySelector('[data-result]')?.scrollTop ?? active.scrollTop;
        detachResult?.(); detachResult = null;
      };
      const syncReference = () => {
        const ctx = chat.context();
        surface.querySelector('.st.quoted')?.classList.remove('quoted');
        if (ctx?.taskId === id && Number.isInteger(ctx.step))
          surface.querySelector(`[data-quote="${ctx.step}"]`)?.closest('.st').classList.add('quoted');
        const button = el.querySelector('[data-reference]');
        if (button) button.setAttribute('aria-pressed',String(ctx?.taskId === id && (ctx.file === active?.file || ctx.annotations?.some(a => a.file === active?.file))));
      };
      const historical = Boolean(runId);
      let lastFinished = store.task(id)?.run.endedAt;
      const currentTask = () => {
        const task = store.task(id), run = historical && store.state.runs.get(runId);
        if (!historical) return task;
        return task && run && run.sessionId===task.sessionId ? { ...task, runId:run.id, run } : undefined;
      };
      const fetchSteps = async () => {
        const current = ++request;
        try {
          const task = currentTask();
          if (!task) { draw(); return; }
          const run = !live.has(task.run.status) ? task.runId : undefined;
          const query = run ? '?runId=' + encodeURIComponent(run) : '';
          const value = await api(`/tasks/${encodeURIComponent(id)}/steps${query}`);
          if (closed || current !== request) return;
          steps = value; loaded = true; draw();
        } catch (error) {
          if (!closed && current === request) {
            const body = el.querySelector('.wb');
            if (body && !loaded) body.textContent = '读取任务失败：' + error.message;
            else chat.system(error.message);
          }
        }
      };
      function draw() {
        const task = currentTask();
        if (!task) { surface.innerHTML = header({ title: '任务', back: true }) + '<div class="wb"><div class="empty">找不到这件任务</div></div>'; return; }
        const status = task.run.status, running = live.has(status);
        if (running && mode === 'result' && el.querySelector('[data-result]') && active) return;
        if (running) {
          requested = false;
          remember();
          const preview = store.preview(task.runId);
          if (task.run.stopError) stoppingRun = undefined;
          const stopping = task.run.stopRequested || stoppingRun === task.runId;
          const top = header({ title: task.title, back: true, sub: task.run.stopError ? esc('停止失败：' + task.run.stopError) : '',
            right: `<button class="ib txt stop" data-stop="${esc(task.runId)}">${icon('stop')}${stopping ? '强制停止' : '停下'}</button>` });
          if (mode !== 'running' || displayedRun !== task.runId || !surface.querySelector('.steps')) {
            surface.innerHTML = top + '<div class="wb"></div>';
            progress = taskProgress(surface.querySelector('.wb'), el);
          } else if (top !== runningHeader) surface.querySelector('.wh').outerHTML = top;
          if (top !== runningHeader || mode !== 'running') surface.querySelector('.wh .tb b').title = task.title;
          runningHeader = top;
          displayedRun = task.runId;
          progress.draw(steps.steps, preview, stopping ? '正在停止…' : status === 'queued' ? '排队中，前面的工作做完就开始。' : '');
          syncReference();
          mode = 'running'; return;
        }
        if (mode === 'result' && displayedRun === task.runId && el.querySelector('[data-result]')) return;
        displayedRun = task.runId;
        progress = undefined;
        mode = 'result';
        remember();
        if (!loaded) {
          surface.innerHTML = header({title:task.title,back:true}) + '<div class="wb"><div class="empty">正在读取成果…</div></div>';
          return;
        }
        // A chat link selects its delivery. Opening the task uses its latest delivery.
        const delivery = task.run.files?.length || runId ? task.run :
          [...store.state.runs.values()].filter(r => r.sessionId === task.sessionId && r.files?.length)
            .sort((a,b) => b.startedAt.localeCompare(a.startedAt))[0];
        const files = delivery?.files || [];
        deliveryRunId = delivery?.id;
        if (!initialized) {
          const path = file || (!changesVisible && files[0]);
          if (path) active = fileTab(tabs,id,runId || delivery?.id || task.runId,path);
          else changesVisible ||= !task.run.result || Boolean(task.run.changedFiles) || (!runId && steps.changes.length > 0);
          initialized = true;
        }
        const hasChanges = steps.changes.length > 0;
        const cwd = store.state.sessions.get(task.sessionId)?.cwd;
        const shell = resultHeader({tabs, active, files, changes:hasChanges, viewingChanges:changesVisible, taskTitle:task.title, cwd});
        const summary = task.run.result ? '<article class="doc md">' + markdown(task.run.result) + '</article>' : '';
        const previousHeight = active && surface.querySelector('[data-result]')?.getBoundingClientRect().height;
        surface.innerHTML = shell + '<div class="wb" data-result>' +
          (active ? '' : changesVisible && hasChanges ? changesHtml(steps.changes) : summary) +
          (status !== 'returned' ? '<p class="stopped-note">' + esc(task.run.error || '这件事停在了这里。') + '</p>' : '') + '</div>';
        const holder = el.querySelector('[data-result]');
        if (active) {
          const tab = active;
          detachResult = showResult(holder,{task,runId:tab.runId,file:tab.file,desktop,annotate,onPlayback,previousHeight,
            renderMarkdown: text => documentMarkdown(text, resolveHere(tab.file, cwd)),
            onPreview:requested ? onPreview : undefined,
            scrollTop:tab.scrollTop,pagePosition:tab.position,onMissing(missing) {
              tab.missing = missing;
              const tabEl = el.querySelector('.file-tab[data-current="true"]');
              if (tabEl) tabEl.dataset.missing = String(missing);
              const actions = el.querySelector('.file-actions');
              if (actions) actions.classList.toggle('missing',missing);
            }});
        }
        requested = false;
        if (active) tabSize.observe(surface.querySelector('.file-tabs'));
        syncReference();
        if (params.listFiles) {
          params.listFiles = false;
          el.querySelector('#result-picker')?.showPopover();
        }
      }
      function select(tab) {
        if (tab && (tab.id !== id || tab.runId !== deliveryRunId && tab.runId !== currentTask().runId)) {
          openTaskResult(nav,{id:tab.id,file:tab.file,runId:tab.runId});
          return;
        }
        requested = true;
        remember(); active = tab; changesVisible = !tab; mode = null; draw();
      }
      params.openDelivery = ({file,runId}) => {
        if (!loaded || mode !== 'result' || deliveryRunId !== runId) return false;
        const tab = fileTab(tabs,id,runId,file);
        if (tab !== active) select(tab);
        return true;
      };
      el.onclick = async event => {
        const link = event.target.closest('[data-href]');
        if (link) {
          event.preventDefault();
          const path = chatFilePath(link.dataset.href);
          if (!path) return chat.openLink(event);
          // Keep the original task and run when following a document's local file links.
          const task = currentTask();
          const cwd = store.state.sessions.get(task.sessionId)?.cwd;
          const files = store.state.runs.get(active?.runId)?.files || [];
          const available = [...files, ...steps.changes.map(change => change.path)];
          const normalize = value => value.replaceAll('\\', '/').toLowerCase();
          const target = available.find(file => normalize(resolveHere(file, cwd)) === normalize(path));
          if (!target) return chat.system('这个文件不在本次任务的成果或改动中');
          select(fileTab(tabs,id,active?.runId || task.runId,target));
          return;
        }
        const target = event.target.closest('button');
        if (!target) return;
        if (target.hasAttribute('data-expand-write')) { expandWrittenFile(target,steps.changes[Number(target.dataset.expandWrite)]); return; }
        if (target.hasAttribute('data-back-to-tasks')) { nav.open('tasks',{}, { replace:true }); return; }
        if (target.hasAttribute('data-retry-file')) { requested = true; mode = null; draw(); return; }
        if (target.hasAttribute('data-view-changes')) { select(undefined); return; }
        if (target.hasAttribute('data-change-file')) {
          event.preventDefault();
          select(fileTab(tabs,id,currentTask().runId,target.dataset.changeFile)); return;
        }
        if (target.hasAttribute('data-tab')) {
          const tab = tabs[Number(target.dataset.tab)];
          if (tab !== active) select(tab);
          return;
        }
        if (target.hasAttribute('data-close-tab')) {
          const index = Number(target.dataset.closeTab), [tab] = tabs.splice(index,1);
          if (tab === active) {
            if (!tabs.length && !steps.changes.length) return nav.back();
            select(tabs[Math.min(index,tabs.length-1)]);
          } else {
            removeBackgroundTab(el,index);
          }
          return;
        }
        if (target.hasAttribute('data-pick-file')) {
          el.querySelector('#result-picker').hidePopover();
          const path = target.dataset.pickFile;
          const tab = fileTab(tabs,id,deliveryRunId,path);
          if (tab !== active) select(tab);
          return;
        }
        if (target.hasAttribute('data-reference') && active) {
          const draft = annotate.draftFor(id,active.file);
          if (draft?.notes.length) chat.updateAnnotation(id,draft);
          else chat.reference({taskId:id,file:active.file});
          chat.focus(); return;
        }
        const quote = event.target.closest('[data-quote]');
        if (quote) { chat.reference({ taskId: id, runId: displayedRun, step: +quote.dataset.quote }); chat.focus(); return; }
        if (target.hasAttribute('data-stop')) {
          const task = currentTask();
          if (!task || target.dataset.stop !== task.runId || !live.has(task.run.status)) return;
          stoppingRun = task.runId;
          draw();
          try { await api(`/sessions/${encodeURIComponent(task.sessionId)}/stop`, {}); }
          catch (error) {
            if (!closed && stoppingRun === task.runId) { stoppingRun = undefined; draw(); }
            chat.system(error.message);
          }
          return;
        }
        const open = target.dataset.fileOpen;
        if (open && active) {
          try { await desktop.preview.openPath(id,active.file,active.runId,open === 'folder'); }
          catch (error) { chat.system(error.message.replace(/^Error invoking remote method .*?: Error: /,'')); }
        }
      };
      quoteSelection(el,(text,source) => {
        const file = active?.file ?? source.closest('.file-change')?.querySelector('[data-change-file]')?.dataset.changeFile;
        const step = source.closest('.st')?.querySelector('[data-quote]')?.dataset.quote;
        const ref = { taskId: id, runId: active?.runId ?? displayedRun, file, quote: text, step: step === undefined ? undefined : +step };
        return note => { chat.reference({ ...ref, note }); chat.focus(); };
      });
      const stopContext = chat.onContextChange(syncReference);
      draw();
      fetchSteps();
      const stop = store.subscribe((_state, events) => {
        const task = currentTask();
        if (progress && !outputFrame && events.some(e => e.type === 'tool-update' && e.runId === task?.runId)) {
          outputFrame = requestAnimationFrame(() => {
            outputFrame = undefined;
            if (displayedRun === task.runId) progress?.stream(store.preview(task.runId));
          });
        }
        const relevant = events.filter(e => e.type === 'snapshot' || (e.sessionId === task?.sessionId &&
          ['task','run','tool-start','tool-end','status'].includes(e.type)));
        if (!relevant.length) return;
        const changed = displayedRun !== task?.runId || relevant.some(e => e.type === 'snapshot' || e.type === 'tool-end');
        const finished = task && !live.has(task.run.status);
        if (task && !finished && mode === 'result') {
          if (active && el.querySelector('[data-result]')) return;
          // A result has run-local steps. Live references use the full session's indices.
          steps = { steps: [], changes: [] };
          loaded = false;
        }
        const latestEnd = store.task(id)?.run.endedAt;
        const updatedFile = historical && latestEnd && latestEnd !== lastFinished;
        if (latestEnd) lastFinished = latestEnd;
        const ended = finished && (updatedFile || mode === 'running' || displayedRun !== task.runId);
        if (ended) { remember(); mode = null; loaded = false; draw(); }
        if (ended || changed) void fetchSteps();
        if (task && (!finished || mode === 'running') && !relevant.every(e => e.type === 'tool-end')) draw();
      });
      return () => { closed = true; cancelAnimationFrame(outputFrame); delete params.openDelivery; remember(); stopContext(); stop(); el.onclick = el.onmouseup = null; CSS.highlights?.delete('miku-quote'); };
    },
  };
}

// A companion can reference a known local file without a task or a worker run.
// Selecting text in a written result offers "问 Miku": like an annotation, a small box beside the
// selection takes a note, and the quote with the note goes to the composer, which sends it.
function quoteSelection(el,prepare) {
  el.onmouseup = event => {
    if (event.target.closest?.('.pop') || el.querySelector('.cm.quote')) return;
    const selection = getSelection(), text = selectedText(selection).trim();
    el.querySelector('.pop')?.remove();
    const source = selection.anchorNode?.parentElement?.closest('.doc, pre, .out, .step-caption, .step-error, .result-table');
    if (!text || !source || !el.contains(source)) return;
    const onAdd = prepare(text,source);
    const range = selection.getRangeAt(0).cloneRange();
    const r = range.getBoundingClientRect(), w = el.getBoundingClientRect();
    const pop = document.createElement('div');
    pop.className = 'pop';
    pop.innerHTML = '<button class="ib txt">问 Miku</button>';
    el.append(pop);
    pop.style.left = Math.max(8, Math.min(w.width - pop.offsetWidth - 8, r.left - w.left)) + 'px';
    pop.style.top = Math.max(8, r.top - w.top - pop.offsetHeight - 8) + 'px';
    pop.onmousedown = e => e.preventDefault();
    pop.onclick = () => { pop.remove(); askAbout(el, range, onAdd); };
  };
}

function askAbout(el, range, onAdd) {
  // The selection stays marked while the note box has the focus.
  CSS.highlights?.set('miku-quote', new Highlight(range));
  getSelection().removeAllRanges();
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const r = range.getBoundingClientRect(), w = el.getBoundingClientRect();
  const box = document.createElement('div');
  box.className = 'cm open quote input-surface';
  box.style.left = Math.max(8, Math.min(r.left - w.left, w.width - 19 * rem)) + 'px';
  const below = r.bottom - w.top + 8;
  box.style.top = `clamp(8px, ${below + 8 * rem < w.height ? below : r.top - w.top - 8 * rem}px, 100% - 8rem)`;
  box.innerHTML = '<textarea placeholder="想问什么？也可以不写"></textarea><div class="ft"><button class="cancel">取消</button><button class="add">添加</button></div>';
  el.append(box);
  const ta = box.querySelector('textarea');
  ta.focus();
  const close = () => { box.remove(); CSS.highlights?.delete('miku-quote'); };
  const add = () => { const note = ta.value.trim(); close(); onAdd(note); };
  box.querySelector('.cancel').onclick = close;
  box.querySelector('.add').onclick = add;
  ta.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); add(); }
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  });
}

// Keep the card's markdown and its delivery links together, including historical run IDs.
export function cardPanel({desktop,chat}) {
  return { render(el, {title, body, entries, image}) {
    const thumb = image ? `<button class="thumb" data-task="${esc(image.taskId)}" data-run="${esc(image.runId || '')}" data-file="${esc(image.file)}" aria-label="查看 ${esc(image.file)}"></button>` : '';
    el.innerHTML = header({title}) + `<div class="wb card-reader" tabindex="0"><div class="doc">${thumb}${body}${entries ? `<div class="card-acts">${entries}</div>` : ''}</div></div>`;
    const reader = el.querySelector('.card-reader');
    reader.onclick = chat.openLink;
    reader.oncontextmenu = chat.linkMenu;
    reader.querySelectorAll('a[data-href]').forEach(link => link.setAttribute('href', '#'));
    quoteSelection(el, text => note => { chat.reference({quote:text,note}); chat.focus(); });
    const preview = image && desktop.preview.open(image.taskId, image.file, image.runId);
    const button = reader.querySelector('.thumb');
    if (preview) preview.then(url => {
      if (button.isConnected) button.innerHTML = `<img alt="" src="${esc(url)}">`;
    }, () => button.remove());
    return () => {
      if (preview) preview.then(url => desktop.preview.close(url), () => {});
      el.onmouseup = null;
      CSS.highlights?.delete('miku-quote');
    };
  }};
}

function galleryNav(photos, index) {
  const thumbs = photos.map((item,i) => `<button data-photo="${i}" aria-current="${index === i}"
    aria-label="第 ${i+1} 张，共 ${photos.length} 张" title="${esc(item.label || '')}">${icon('image')}</button>`).join('');
  return `<div class="gallery-nav" role="group" aria-label="浏览图片">
    <button class="ib" data-photo-step="-1" aria-label="上一张">${icon('back')}</button>
    <div class="gallery-strip">${thumbs}</div>
    <button class="ib" data-photo-step="1" aria-label="下一张">${icon('back')}</button>
  </div>`;
}

export function localFilePanel({desktop,chat,onPlayback}) {
  return { render(el,params,nav) {
    const tabs = params.tabs ??= [{ file:params.file, position:{} }];
    let tab = params.selected ??= tabs[0];
    const files = params.files ??= tabs.length > 1 ? [...tabs] : [];
    const {file,notes} = tab;
    const detail = notes?.length ? '<ol class="result-notes" aria-label="批注">' +
      notes.map(note=>'<li>'+esc(note)+'</li>').join('') + '</ol>' : '';
    // The immutable attachment order survives closing and reopening a mixed-file tab.
    const photos = files.filter(photo);
    let index = photos.indexOf(tab);
    const gallery = photos.length > 1 && index >= 0;
    const photoIndex = gallery && photos.length === files.length ? index : undefined;
    el.innerHTML = resultHeader({tabs,active:tab,files,photoIndex}) + '<div class="wb" data-result></div>' +
      (gallery ? galleryNav(photos,index) : '') + detail;
    const holder = el.querySelector('[data-result]');
    let current = el.querySelector('.file-tab[data-current=true]');
    current?.scrollIntoView({block:'nearest',inline:'nearest'});
    const strip = el.querySelector('.gallery-strip');
    async function thumbnail(button,item,refresh) {
      // The desktop cache checks size and mtime. Only revalidate the active
      // photo; a previous read can finish after a newer filesystem event.
      if (refresh || !item.info) item.info = desktop.files.info(item.file).catch(() => ({}));
      const request = item.info;
      const {thumbnail} = await request;
      if (!button.isConnected || request !== item.info) return;
      if (!thumbnail) {
        button.innerHTML = icon('image');
        delete item.info;
        return;
      }
      const img = new Image();
      img.alt = ''; img.src = thumbnail;
      button.replaceChildren(img);
    }
    let resize, visible;
    if (strip) {
      strip.scrollLeft = params.stripLeft || 0;
      let selected = strip.querySelector('[aria-current=true]');
      resize = new ResizeObserver(() => {
        selected=strip.querySelector('[aria-current=true]');
        selected.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
      });
      resize.observe(strip);
      strip.onwheel = event => {
        if (event.ctrlKey || event.deltaX || !event.deltaY || strip.scrollWidth <= strip.clientWidth) return;
        event.preventDefault();
        strip.scrollLeft += event.deltaY;
      };
      visible = new IntersectionObserver(entries => {
        for (const {target:button,isIntersecting} of entries) {
          if (!button.isConnected) continue;
          const i = Number(button.dataset.photo);
          if (isIntersecting) void thumbnail(button,photos[i],i === index);
          else if (i !== index && photos[i].info) {
            delete photos[i].info;
            button.innerHTML = icon('image');
          }
        }
      }, {root:strip, rootMargin:'0px 112px'});
      for (const button of strip.querySelectorAll('[data-photo]')) visible.observe(button);
    }
    function missing(value) {
      tab.missing = value;
      if (current) current.dataset.missing = String(value);
      el.querySelector('.file-actions').classList.toggle('missing',value);
    }
    // Arrow presses advance from the requested position, but file actions
    // and the header always describe the image on screen.
    let requested=index, focusAfter;
    const viewer = strip && createGallery(holder,desktop,photos,(i,refresh,failed,retained)=>{
      strip.children[requested]?.removeAttribute('aria-busy');
      if (retained) {
        requested=index;
        chat.system('这张图片暂时打不开，已保留当前图片。');
        return;
      }
      requested=i;
      if (i!==index) {
        index=i;
        tab=params.selected=photos[i];
        if (!tabs.includes(tab)) tabs.push(tab);
        const header=document.createElement('template');
        header.innerHTML=resultHeader({tabs,active:tab,files,photoIndex:photoIndex===undefined?undefined:index});
        if (photoIndex===undefined) el.querySelector('.result-bar').replaceWith(header.content.querySelector('.result-bar'));
        else el.querySelector('.gallery-count').textContent=(index+1)+' / '+photos.length;
        el.querySelector('.file-path').replaceWith(header.content.querySelector('.file-path'));
        current=el.querySelector('.file-tab[data-current=true]');
        current?.scrollIntoView({block:'nearest',inline:'nearest'});
        strip.querySelector('[aria-current=true]').setAttribute('aria-current','false');
        const selected=strip.children[index];
        selected.setAttribute('aria-current','true');
        selected.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
        if (el.contains(document.activeElement) || document.activeElement===document.body)
          (el.querySelector(focusAfter || '[data-photo][aria-current=true]') ?? selected)?.focus({preventScroll:true});
      }
      missing(failed);
      if (refresh || !tab.info) void thumbnail(strip.children[index],tab,true);
    });
    if (viewer) void viewer.show(index);
    const close = viewer ? viewer.close : showResult(holder,{file,desktop,onPlayback,pagePosition:tab.position,scrollTop:tab.scrollTop,
      renderMarkdown: text => documentMarkdown(text, file),
      onMissing:missing});
    function select(next, focus) {
      if (next===tab && requested===index) return;
      const i=photos.indexOf(next);
      if (viewer && i>=0 && tabs.includes(tab)) {
        strip.children[requested].removeAttribute('aria-busy');
        requested=i;
        focusAfter=focus;
        strip.children[i].setAttribute('aria-busy','true');
        void viewer.show(i);
        return;
      }
      if (!tabs.includes(next)) tabs.push(next);
      params.selected=next;
      nav.refresh();
      (el.querySelector(focus || '[data-photo][aria-current=true]') ??
        el.querySelector('.file-tab[data-current=true] [data-tab]'))?.focus({preventScroll:true});
    }
    function stepPhoto(step, focus) {
      select(photos[(requested + step + photos.length) % photos.length], focus);
    }
    el.onkeydown = event => {
      if ((!gallery && tabs.length < 2) || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
          event.target.closest('input,textarea,video,audio,.media-result,.cm,.image-scroll.zoomed')) return;
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (step) {
        event.preventDefault();
        if (gallery && !event.target.closest('.file-tabs,.result-menu')) stepPhoto(step);
        else select(tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length], '.file-tab[data-current=true] [data-tab]');
      }
    };
    quoteSelection(el,text => note => { chat.reference({file:tab.file,quote:text,note}); chat.focus(); });
    el.oncontextmenu = chat.linkMenu;
    el.onclick = async event => {
      if (event.target.closest('[data-href]')) return chat.openLink(event);
      const button = event.target.closest('button');
      if (button?.hasAttribute('data-pick-file')) {
        el.querySelector('#result-picker').hidePopover();
        select(files[Number(button.dataset.pickFile)]);
        return;
      }
      if (button?.hasAttribute('data-photo-step')) {
        const step = Number(button.dataset.photoStep);
        stepPhoto(step, `[data-photo-step="${step}"]`);
        return;
      }
      if (button?.hasAttribute('data-photo')) return select(photos[Number(button.dataset.photo)]);
      if (button?.hasAttribute('data-tab')) {
        select(tabs[Number(button.dataset.tab)], '.file-tab[data-current=true] [data-tab]');
        return;
      }
      if (button?.hasAttribute('data-close-tab')) {
        if (tabs.length === 1) return nav.close();
        const index = Number(button.dataset.closeTab);
        tabs.splice(index,1);
        if (!tabs.includes(tab)) return select(tabs[Math.min(index,tabs.length-1)]);
        removeBackgroundTab(el,index);
        current.querySelector('[data-tab]').focus({preventScroll:true});
        return;
      }
      if (button?.hasAttribute('data-retry-file')) return viewer ? viewer.show(index,true) : nav.refresh();
      if (button?.dataset.fileOpen) {
        try { await desktop.preview.openPath(null,tab.file,null,button.dataset.fileOpen === 'folder'); }
        catch (error) { chat.system(error.message); }
      }
    };
    return () => {
      tab.scrollTop = holder.scrollTop;
      resize?.disconnect();
      visible?.disconnect();
      if (strip) params.stripLeft = strip.scrollLeft;
      close(); el.onclick = el.onkeydown = el.onmouseup = el.oncontextmenu = null;
      CSS.highlights?.delete('miku-quote');
    };
  }};
}
