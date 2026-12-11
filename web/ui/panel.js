// One paper surface on the right. Panels register as {render(el, params, nav)}; the shell
// keeps the history for "back", re-renders live panels and reports open/close.
// Focus follows navigation only: open moves it into the surface, back returns to the row
// that opened the child, close returns to the rail. Live refreshes never move it.
import { escapeHtml as esc } from './markdown.js';

export const icon = id => `<svg class="i"><use href="#${id}"/></svg>`;

export function header({ title, back, sub, right = '', spin }) {
  return `<div class="wh">${back ? `<button class="bk" data-nav="back" title="返回" aria-label="返回">${icon('back')}</button>` : ''}
    <div class="tb"><b>${esc(title)}${spin ? '<span class="spin"></span>' : ''}</b>${sub ? `<span>${sub}</span>` : ''}</div>
    <div class="ibs">${right}<button class="ib" data-nav="close" title="关闭" aria-label="关闭">${icon('x')}</button></div></div>`;
}

// The attribute that identifies the row a child was opened from, so back can find it again
// after the list re-renders.
const rowKeys = ['data-skill', 'data-res', 'data-task', 'data-page', 'data-add'];
const refreshKeys = [...rowKeys, 'data-nav', 'data-source-task', 'data-do', 'data-edit', 'data-check-now', 'data-act', 'data-remove', 'data-fold', 'data-restore', 'data-pin', 'data-toggle'];
function rowSelector(element, keys = rowKeys) {
  const row = element?.closest?.(keys.map(key => `[${key}]`).join(','));
  const key = row && keys.find(name => row.hasAttribute(name));
  return key ? `[${key}="${CSS.escape(row.getAttribute(key))}"]` : '';
}

/** Replace a live panel's content without losing the reader's scroll position or focus. */
export function rerender(el, update) {
  const scroller = el.querySelector('.wb, .pg'), top = scroller?.scrollTop ?? 0;
  const active = el.contains(document.activeElement) ? document.activeElement : null;
  const focused = rowSelector(active, refreshKeys);
  update();
  const next = el.querySelector('.wb, .pg');
  if (next) next.scrollTop = top;
  if (active && !active.isConnected) ((focused && el.querySelector(focused)) || el).focus({ preventScroll: true });
}

export function createPanel({ panels, onChange }) {
  const ws = document.getElementById('ws');
  ws.tabIndex = -1;
  let stack = [], cleanup = null, waiting = null;
  const current = () => stack.at(-1);
  function show(swap) {
    cleanup?.(); cleanup = null;
    waiting?.disconnect(); waiting = null;
    const top = current();
    if (!top) { ws.hidden = true; ws.innerHTML = ''; onChange(null); return; }
    ws.hidden = false;
    ws.classList.toggle('swap', swap);
    cleanup = panels[top.kind].render(ws, top.params ||= {}, nav) || null;
    onChange(top);
  }
  // Panels fill in asynchronously; wait briefly for the row to come back.
  function restore(selector) {
    const found = () => { const row = selector && ws.querySelector(selector); if (row) row.focus({ preventScroll: false }); return !!row; };
    if (found()) return;
    ws.focus({ preventScroll: true });
    waiting = new MutationObserver(() => { if (found()) { waiting.disconnect(); waiting = null; } });
    waiting.observe(ws, { childList: true, subtree: true });
    setTimeout(() => { waiting?.disconnect(); waiting = null; }, 3000);
  }
  const nav = {
    open(kind, params, { replace = false } = {}) {
      const swap = stack.length > 0;
      const parent = current();
      if (parent && ws.contains(document.activeElement)) parent.restore = rowSelector(document.activeElement);
      if (replace || (stack.length && !panels[kind].child)) stack = [];
      stack.push({ kind, params }); show(swap);
      ws.focus({ preventScroll: true });
    },
    back() { stack.pop(); show(true); restore(current()?.restore); },
    close() {
      const root = stack[0]?.kind;
      stack = []; show(false);
      (document.querySelector(`[data-open="${root}"]`) || document.getElementById('input'))?.focus({ preventScroll: true });
    },
    refresh() { if (current()) show(true); },
    current,
  };
  ws.addEventListener('click', event => {
    const target = event.target.closest('[data-nav]');
    if (!target) return;
    if (target.dataset.nav === 'back') stack.length > 1 ? nav.back() : nav.close();
    else nav.close();
  });
  return nav;
}
