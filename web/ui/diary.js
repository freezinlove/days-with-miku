import { escapeHtml as esc } from './markdown.js';
import { turnPage } from './motion.js';
import { header, icon } from './panel.js';
import { atMidnight, focusDuration, localDay } from './activity.js';

function day(offset = 0, date = new Date()) {
  date.setDate(date.getDate() + offset);
  return localDay(date);
}

// Drafts live with the window, across author changes, calendar navigation and panel closes.
export function diaryPanel({ api, store, focus }) {
  const drafts = new Map(), replies = new Map();
  return { hasDraft: () => replies.size > 0 || [...drafts.values()].some(d => d.text !== d.expected), render(el) {
    let date = day(), author = 'miku', editing = false, page;
    let ticket = 0, closed = false, saving = false;
    el.innerHTML = `<div class="diary">
      ${header({title:'日记',right:'<button class="ib" data-write aria-label="写日记">'+icon('edit')+'</button>'})}
      <div class="diary-nav">
        <button data-author="miku">Miku</button><button data-author="user">我</button>
        <button class="ib" data-prev aria-label="前一天">${icon('back')}</button>
        <label><span></span><input type="date" aria-label="选择日期"></label>
        <button class="ib" data-next aria-label="后一天">${icon('back')}</button>
      </div>
      <div class="diary-page"></div>
      <div class="bad" role="status" hidden></div>
    </div>`;
    const root = el.querySelector('.diary'), $ = s=>root.querySelector(s);
    const body = $('.diary-page'), picker = $('input'), error = $('.bad');
    function problem(text = '') { error.hidden = !text; error.textContent = text; }
    function key() { return date + author; }
    const calendar = $('.diary-nav');
    function syncCalendar() {
      const today = day();
      picker.max = today;
      $('[data-next]').disabled = date >= today;
    }
    function navigate(next, who, write = false) {
      const direction = next !== date ? (next > date ? 1 : -1) : who !== author ? (who === 'user' ? 1 : -1) : 0;
      date = next; author = who; editing = write;
      page = null;
      body.replaceChildren(); body.scrollTop = 0;
      problem();
      const d = new Date(date+'T12:00:00');
      picker.value = date; syncCalendar();
      $('.diary-nav span').textContent = d.toLocaleDateString('zh-CN', {
        year:date.slice(0,4)===day().slice(0,4) ? undefined : 'numeric',month:'long',day:'numeric',
      })+'\u2002'+d.toLocaleDateString('zh-CN',{weekday:'short'});
      for (const button of root.querySelectorAll('[data-author]'))
        button.setAttribute('aria-pressed', String(button.dataset.author===author));
      $('[data-write]').hidden = editing;
      load(direction);
    }
    async function load(direction = 0) {
      const id = ++ticket;
      try {
        const result = await api('/diary?date='+date+'&diary='+author);
        if (closed || id !== ticket) return;
        drawFocus(result.focusMs);
        if (editing && $('textarea') || page && page.text===result.text && JSON.stringify(page.comments)===JSON.stringify(result.comments)) {
          if (page) page.focusMs = result.focusMs;
          return;
        }
        const input = $('.diary-reply textarea');
        const focused = input && input === document.activeElement;
        page = result;
        draw();
        turnPage(body, direction);
        const restored = $('.diary-reply textarea');
        if (focused && restored) {
          restored.focus({ preventScroll:true });
          restored.setSelectionRange(input.selectionStart,input.selectionEnd);
        }
      } catch (e) { if (!closed && id===ticket) problem(e.message); }
    }
    function drawFocus(ms) {
      const current = $('.diary-focus');
      if (ms === undefined || author !== 'user') { current?.remove(); return; }
      const footer = current ?? document.createElement('footer');
      footer.className = 'diary-focus';
      footer.textContent = ms ? '这一天，你专注了 ' + focusDuration(ms) + '。' : '这一天没有记录到专注时间。';
      if (!current) body.append(footer);
    }
    function draw() {
      if (!page) return;
      const top = body.scrollTop;
      if (editing) {
        const draft = drafts.get(date) || {text:page.text,expected:page.text};
        body.innerHTML = `<textarea placeholder="记下一点今天的事。" aria-label="日记正文"></textarea>
          <div class="diary-actions"><button data-return>返回</button><button data-save>保存日记</button></div>`;
        const input = $('textarea');
        input.value = draft.text;
        const enable = () => { $('[data-save]').disabled = saving || !input.value.trim() || input.value===draft.expected; };
        input.oninput = () => { draft.text = input.value; drafts.set(date,draft); enable(); };
        $('[data-return]').onclick = () => navigate(date,'user');
        $('[data-save]').onclick = () => save(true,draft);
        if (draft.expected !== page.text) {
          const displayed = page.text;
          const latest = document.createElement('div');
          latest.className = 'diary-latest'; latest.textContent = '当前已保存的正文\n'+displayed;
          body.prepend(latest);
          problem('日记已有改动。请对照已保存的正文，修改草稿后再保存。');
          input.addEventListener('input',()=>{ draft.expected = displayed; problem(); enable(); },{ once:true });
          $('[data-save]').disabled = true;
        } else enable();
        input.focus({preventScroll:true});
      } else {
        const prose = page.text.split(/\r?\n\r?\n/).map(p=>`<p>${esc(p)}</p>`).join('');
        body.innerHTML = page.text.trim() ? `<div class="diary-prose">${prose}</div>
          <div class="diary-comments">
            ${page.comments.map(c=>`<div class="diary-comment">
              <span class="av ${c.author==='user'?'you':''}" role="img" aria-label="${c.author==='user'?'我':'Miku'}"></span><span>${esc(c.text)}</span>
            </div>`).join('')}
            <form class="diary-reply">
              <label class="input-surface"><textarea rows="1" aria-label="写留言" placeholder="写下留言…" autocomplete="off"></textarea></label>
              <button aria-label="发送留言">${icon('send')}</button>
            </form>
          </div>`
          : `<p class="diary-empty">${author==='user'?'这一天还空着。':'这一天，她没有落笔。'}</p>`;
        const form = $('form');
        if (form) {
          const input = form.querySelector('textarea'), send = form.querySelector('button');
          input.value = replies.get(key()) || '';
          send.hidden = !input.value.trim(); send.disabled = saving;
          input.oninput = () => {
            if (input.value) replies.set(key(),input.value); else replies.delete(key());
            send.hidden = !input.value.trim();
            form.scrollIntoView({block:'nearest'});
          };
          input.onkeydown = e => {
            if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
            e.preventDefault();
            form.requestSubmit();
          };
          form.onsubmit = e => { e.preventDefault(); if (input.value.trim()) save(false,{text:input.value}); };
        }
      }
      drawFocus(page.focusMs);
      body.scrollTop = top;
    }
    async function loadConflict() {
      const id = ++ticket;
      try {
        const latest = await api('/diary?date='+date+'&diary=user');
        if (!closed && id===ticket && drafts.get(date)?.expected!==latest.text) {
          page = latest; draw();
        }
      } catch { /* Retain the editor and the original save error while offline. */ }
    }
    async function save(entry,draft) {
      if (saving) return;
      const selected = key(), savedDate = date, text = draft.text;
      saving = true; problem();
      root.inert = true;
      try {
        const result = entry ? await api('/diary',{date,text,expected:draft.expected})
          : await api('/diary/comment',{date,diary:author,text});
        if (entry && drafts.get(savedDate)?.text===text) drafts.delete(savedDate);
        if (!entry && replies.get(selected)===text) replies.delete(selected);
        if (closed || selected!==key()) return;
        page = result;
        editing = false;
        $('[data-write]').hidden = false;
        draw();
        body.scrollTop = entry ? 0 : body.scrollHeight;
      } catch (e) {
        if (!closed && selected===key()) {
          problem(e.message);
          if (entry) loadConflict();
        }
      } finally {
        saving = false; root.inert = false;
        if (!closed && $('form button')) $('form button').disabled = false;
      }
    }
    $('[data-write]').onclick = () => navigate(date,'user',true);
    $('[data-prev]').onclick = () => navigate(day(-1,new Date(date+'T12:00:00')),author);
    $('[data-next]').onclick = () => navigate(day(1,new Date(date+'T12:00:00')),author);
    for (const button of root.querySelectorAll('[data-author]')) button.onclick = () => navigate(date,button.dataset.author);
    calendar.onpointerenter = syncCalendar;
    calendar.addEventListener('focusin',syncCalendar);
    window.addEventListener('focus',syncCalendar);
    picker.onclick = () => { syncCalendar(); picker.showPicker(); };
    picker.onchange = () => { if (picker.value && picker.validity.valid) navigate(picker.value,author); };
    const unsubscribe = store.subscribe((_,events) => {
      if (events.some(e=>e.type==='snapshot'||e.type==='diary')) load();
    });
    const offMidnight = atMidnight(() => { syncCalendar(); void load(); });
    const offFocus = focus.subscribe(() => { if (author === 'user' && date < localDay()) void load(); });
    navigate(date, author);
    return () => { closed = true; unsubscribe(); offMidnight(); offFocus(); window.removeEventListener('focus',syncCalendar); };
  }};
}
