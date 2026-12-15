// Annotate a finished result in place: select an element, draw, or change text; each mark gets a
// numbered inline note. The notes and one snapshot travel with the next message as context.
import { escapeHtml as esc } from './markdown.js';
import { icon } from './panel.js';

export function createAnnotator({ chat, desktop }) {
  const drafts = new Map();
  function newDraft(key, file) {
    return {
      file, notes: [], shot: null, refresh: null,
      consume(sent, capture) {
        const remaining = this.notes.filter(note => !sent.includes(note));
        this.notes = remaining;
        this.shot = null;
        if (!this.notes.length && !this.editor && !this.refresh && drafts.get(key) === this) drafts.delete(key);
        // Detach now, but keep the ink painted until the local screenshot has finished.
        if (capture) capture.then(() => { if (this.notes === remaining && !remaining.length) this.refresh?.(); });
        else this.refresh?.();
      },
      restore(notes, shot) {
        // The result might have been reopened while the request was in flight.
        const active = drafts.get(key) ?? this;
        active.notes = [...notes];
        active.shot = shot;
        drafts.set(key, active);
        active.refresh?.();
        return active;
      },
    };
  }
  function annotate(canvas, task, file, viewport) {
    const key = JSON.stringify([task.id, file]);
    const draft = drafts.get(key) || newDraft(key, file);
    const frame = canvas.querySelector('iframe'), rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    let tool = 'browse', editor = null, hl = null;
    const dock = document.createElement('div');
    dock.className = 'annotation-dock';
    canvas.insertAdjacentHTML('beforeend','<svg class="ink"></svg>');
    dock.innerHTML = `<button class="ib" data-annotate aria-label="批注" data-tip="批注这个文件" aria-expanded="false">${icon('edit')}</button><div class="tools" hidden>
      ${frame ? `<button class="ib" data-tool="select" aria-label="选择网页元素">${icon('cursor')}</button>` : ''}
      <button class="ib" data-tool="pen" aria-label="圈出要修改的地方">${icon('pen')}</button>
      ${frame ? `<button class="ib" data-tool="type" aria-label="标注文字修改">${icon('type')}</button>` : ''}
      <span class="sep"></span><button class="ib" data-tool="undo" aria-label="撤销上一条批注">${icon('undo')}</button></div>`;
    viewport.append(dock);
    const toggle = dock.querySelector('[data-annotate]'), tools = dock.querySelector('.tools');
    const hint = document.createElement('div');
    hint.className = 'annotation-hint';
    const clearHint = () => hint.remove();
    toggle.onclick = () => {
      tools.hidden = !tools.hidden;
      toggle.setAttribute('aria-expanded',String(!tools.hidden));
      setTool(tools.hidden ? 'browse' : frame ? 'select' : 'pen');
      const seen = localStorage.getItem('annotation-hint');
      if (!tools.hidden && !draft.editor && seen !== 'page' && (!seen || frame)) {
        hint.textContent = frame
          ? '点一下网页里的内容，或用画笔圈起来。\n用 T 标出想换的字，原文件不会变哦。'
          : '用笔圈出想改的地方，再写几句话给我吧。';
        dock.append(hint);
        localStorage.setItem('annotation-hint',frame ? 'page' : 'image');
      }
    };
    canvas.classList.add('mode-' + tool);
    const ink = canvas.querySelector('.ink');
    const offset = () => { const c = canvas.getBoundingClientRect(), f = frame?.getBoundingClientRect() ?? c; return { x: f.left - c.left, y: f.top - c.top }; };

    async function capture() {
      // capturePage reads the last painted frame. Let the saved marks reach it first.
      const pin = canvas.querySelector('.pin');
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (!pin?.isConnected) return null;
      const r = (canvas.closest('.image-scroll') || canvas).getBoundingClientRect();
      const shot = await desktop.files.capture({ x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }).catch(() => null);
      return pin.isConnected ? shot : null;
    }
    function sync(attach = true) {
      toggle.dataset.tip = draft.notes.length ? '批注（'+draft.notes.length+'）' : '批注这个文件';
      if (attach) draft.shot = draft.notes.length ? capture() : null;
      drafts.set(key, draft);
      if (!canvas.isConnected || !attach) return;
      chat.updateAnnotation(task.id,draft);
    }
    draft.refresh = () => { restoreText(); draw(); if (draft.notes.length && !draft.shot) draft.shot = capture(); sync(false); };
    function draw() {
      canvas.querySelectorAll('.mark,.pin,.cm.saved').forEach(e => e.remove());
      ink.innerHTML = '';
      [...draft.notes, ...(editor?.fresh ? [editor.note] : [])].forEach((n, i) => {
        if (n.path) ink.insertAdjacentHTML('beforeend', `<path d="${n.path}"/>`);
        else canvas.insertAdjacentHTML('beforeend', `<div class="mark" style="left:${n.r.x - 3}px;top:${n.r.y - 3}px;width:${n.r.w + 6}px;height:${n.r.h + 6}px"></div>`);
        const px = Math.min(n.r.x + n.r.w + 4, canvas.clientWidth - 26), py = Math.max(n.r.y - 10, 4);
        // A note left empty is just its number; the number itself opens it again.
        const open = n !== editor?.note && !n.text ? ` data-note="${i}"` : '';
        canvas.insertAdjacentHTML('beforeend', `<span class="pin${open ? ' open' : ''}"${open} style="left:${px}px;top:${py}px">${i + 1}</span>`);
        if (n !== editor?.note && n.text) canvas.insertAdjacentHTML('beforeend', `<div class="cm saved" data-note="${i}" style="left:${Math.max(4, Math.min(px + 1.9 * rem, canvas.clientWidth - 20 * rem - 4))}px;top:${py - 2}px"><i>${i + 1}</i><span>${esc(n.text)}</span></div>`);
      });
    }
    function openEditor(note, fresh) {
      clearHint();
      editor?.el.remove();
      const el = document.createElement('div');
      el.className = 'cm open input-surface';
      const right = note.r.x + note.r.w + 2.4 * rem, fits = right + 18.5 * rem < canvas.clientWidth;
      el.style.left = Math.max(6, fits ? right : Math.min(note.r.x, canvas.clientWidth - 19 * rem)) + 'px';
      el.style.top = Math.max(6, Math.min(fits ? note.r.y : note.r.y + note.r.h + .8 * rem, canvas.clientHeight - 11 * rem)) + 'px';
      el.innerHTML = `<textarea placeholder="这里怎么改？也可以不写">${esc(note.text || '')}</textarea><div class="ft">${fresh ? '' : '<button class="del">删除</button>'}<button class="cancel">取消</button><button class="add">${fresh ? '添加' : '保存'}</button></div>`;
      canvas.append(el);
      editor = { el, note, fresh };
      const ta = el.querySelector('textarea'); ta.focus();
      const close = () => { el.remove(); editor = null; draw(); };
      const save = () => {
        const saved = { ...note, text: ta.value.trim() }, index = draft.notes.indexOf(note);
        if (index < 0) draft.notes.push(saved); else draft.notes[index] = saved;
        close(); sync();
      };
      el.querySelector('.add').onclick = save;
      el.querySelector('.cancel').onclick = close;
      el.querySelector('.del')?.addEventListener('click', () => { draft.notes = draft.notes.filter(item => item !== note); restoreText(); close(); sync(); });
      ta.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(); if (e.key === 'Escape') { e.stopPropagation(); close(); } });
      draw();
    }
    function setTool(next) {
      clearHint();
      if (next === 'undo') {
        draft.notes.pop(); restoreText();
        editor?.el.remove(); editor = null; draw(); void sync(); return;
      }
      canvas.classList.remove('mode-' + tool); tool = tool === next ? 'browse' : next; canvas.classList.add('mode-' + tool);
      restoreText();
      for (const button of tools.querySelectorAll('[data-tool]:not([data-tool=undo])')) {
        button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
      }
      hl?.remove(); hl = null;
    }
    tools.addEventListener('click', e => { const b = e.target.closest('[data-tool]'); if (b) setTool(b.dataset.tool); });
    canvas.addEventListener('click', e => {
      const s = e.target.closest('.cm.saved, .pin[data-note]');
      const note = s && draft.notes[+s.dataset.note];
      if (note) openEditor(note, false);
    });

    function restoreText() {
      if (!frame?.src) return;
      frame.contentWindow?.postMessage({ kind: 'annotation', tool,
        edits: draft.notes.filter(n => n.target).map(({ target, to }) => ({ target, to })) }, new URL(frame.src).origin);
    }
    function receive(event) {
      if (!frame?.src || event.source !== frame.contentWindow || event.origin !== new URL(frame.src).origin) return;
      const data = event.data, r = data?.r;
      if (!r || ![r.x, r.y, r.w, r.h].every(Number.isFinite) || typeof data.sel !== 'string') return;
      const o = offset(), rect = { x: r.x + o.x, y: r.y + o.y, w: r.w, h: r.h };
      if (tool === 'select' && data.kind === 'hover') {
        if (!hl) { hl = document.createElement('div'); hl.className = 'hl'; canvas.append(hl); }
        Object.assign(hl.style, { left: rect.x - 3 + 'px', top: rect.y - 3 + 'px', width: rect.w + 6 + 'px', height: rect.h + 6 + 'px' });
        hl.innerHTML = '<em>' + esc(data.sel) + '</em>';
      } else if (tool === 'select' && data.kind === 'select') {
        hl?.remove(); hl = null; openEditor({ sel: data.sel, r: rect, text: '' }, true);
      } else if (tool === 'type' && data.kind === 'edit' && typeof data.to === 'string' && typeof data.target === 'string' && typeof data.from === 'string') {
        clearHint();
        draft.notes.push({ sel: data.sel, r: rect, text: '把「' + data.from + '」改成「' + data.to + '」', target: data.target, to: data.to });
        draw(); sync();
      }
    }
    if (frame) {
      window.addEventListener('message', receive);
      frame.addEventListener('load', restoreText);
    }

    // Pen: freehand on the overlay; the note box opens where the stroke ends.
    let pts = null, path = null;
    ink.addEventListener('pointerdown', e => {
      if (tool !== 'pen') return;
      clearHint();
      ink.setPointerCapture(e.pointerId);
      const c = canvas.getBoundingClientRect();
      const scale = c.width / canvas.clientWidth;
      pts = [[(e.clientX - c.left) / scale, (e.clientY - c.top) / scale]];
      path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      ink.append(path);
    });
    ink.addEventListener('pointermove', e => {
      if (!pts) return;
      const c = canvas.getBoundingClientRect();
      const scale = c.width / canvas.clientWidth;
      pts.push([(e.clientX - c.left) / scale, (e.clientY - c.top) / scale]);
      path.setAttribute('d', 'M' + pts.map(p => p.join(' ')).join('L'));
    });
    ink.addEventListener('pointerup', () => {
      if (!pts) return;
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      const r = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      const d = path.getAttribute('d'); pts = null;
      if (r.w + r.h < 8) { path.remove(); return; }
      openEditor({ path: d, r, text: '' }, true);
    });
    draw(); sync(false);
    (frame || canvas.querySelector('img'))?.addEventListener('load', () => {
      if (draft.notes.length && canvas.isConnected) draft.shot = capture();
    });
    if (draft.editor) {
      toggle.click();
      const { note, text } = draft.editor;
      openEditor(note, !draft.notes.includes(note));
      editor.el.querySelector('textarea').value = text;
      delete draft.editor;
    }
    return () => {
      window.removeEventListener('message', receive);
      dock.remove();
      draft.refresh = null;
      if (editor) {
        draft.editor = { note: editor.note, text: editor.el.querySelector('textarea').value };
        drafts.set(key, draft);
      } else if (!draft.notes.length) drafts.delete(key);
    };
  }
  annotate.draftFor = (id,file) => drafts.get(JSON.stringify([id,file]));
  return annotate;
}
