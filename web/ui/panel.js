// One paper surface on the right. Panels register as {render(el, params, nav)}; the shell
// keeps the history for "back", re-renders live panels and reports open/close.
// Focus follows navigation only: open moves it into the surface, back returns to the row
// that opened the child, close returns to the rail. Live refreshes never move it.
import { animate, turnPage } from './motion.js';
import { escapeHtml as esc } from './markdown.js';

export const icon = id => `<svg class="i" aria-hidden="true"><use href="#${id}"/></svg>`;

export function header({ title, back, sub, right = '', spin, settings = false }) {
  return `<div class="wh">${back ? `<button class="ib" data-nav="back" aria-label="${settings ? '返回设置' : '返回'}">${icon('back')}</button>` : ''}
    <div class="tb"><b>${esc(title)}${spin ? '<span class="spin"></span>' : ''}</b>${sub ? `<span>${sub}</span>` : ''}</div>
    <div class="ibs">${right}<button class="ib" data-nav="close" aria-label="${settings ? '关闭设置' : '关闭'}">${icon('x')}</button></div></div>`;
}

// The attribute that identifies the row a child was opened from, so back can find it again
// after the list re-renders.
const rowKeys = ['data-method', 'data-skill', 'data-res', 'data-task', 'data-page', 'data-add'];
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

export function createPanel({ panels, onChange, enterDuration }) {
  const ws = document.getElementById('ws');
  ws.tabIndex = -1;
  let stack = [], cleanup = null, waiting = null;
  const current = () => stack.at(-1);
  function discardStack() {
    if (stack.length) panels[stack[0].kind].dispose?.();
    stack = [];
  }
  let motion;
  function show(swap, direction = 0) {
    cleanup?.(); cleanup = null;
    waiting?.disconnect(); waiting = null;
    const top = current();
    // On a rapid reversal start where the previous transition actually was.
    let from;
    if ((!top || !swap) && motion) {
      if (motion.playState === 'running') {
        const { opacity, translate } = getComputedStyle(ws);
        from = { opacity, translate };
      }
      motion.cancel();
    }
    if (!top) {
      // Release input, focus and camera immediately. Only the paper remains for the exit.
      ws.inert = true;
      onChange(null);
      const clear = () => {
        if (current()) return;
        ws.hidden = true; ws.replaceChildren();
      };
      motion = animate(ws, [from ?? { opacity: 1, translate: '0 0' },
        { opacity: 0, translate: '.95rem 0' }], 190, 'cubic-bezier(.35,0,.65,1)');
      if (motion) motion.finished.then(clear, () => {}); // Reopening cancels the exit.
      else clear();
      return;
    }
    // The duration samples the camera through a canvas bounds read. Do that
    // before inserting the panel, otherwise it forces a layout mid-mount.
    const enter = !swap && enterDuration();
    ws.inert = false;
    ws.hidden = false;
    cleanup = panels[top.kind].render(ws, top.params ||= {}, nav) || null;
    if (!swap) {
      // Continue a reversed transition from its current opacity.
      const duration = from ? Math.max(120, (1 - Number(from.opacity)) * enter) : enter;
      motion = animate(ws, [from ?? { opacity: 0, translate: '.95rem 0' },
        { opacity: 1, translate: '0 0' }], duration, 'cubic-bezier(.32,.14,.58,1)');
    } else if (direction) {
      turnPage(ws.querySelector('.wb, .pg, .diary-page'), direction);
    }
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
    async open(kind, params, { replace = false } = {}) {
      const discard = stack.length && (replace || !panels[kind].child);
      const parent = current();
      const guard = discard && panels[stack[0].kind].confirmLeave;
      if (guard && (!await guard() || current() !== parent)) return false;
      const swap = stack.length > 0;
      if (parent && ws.contains(document.activeElement)) parent.restore = rowSelector(document.activeElement);
      if (discard) discardStack();
      stack.push({ kind, params }); show(swap, 1);
      ws.focus({ preventScroll: true });
      return true;
    },
    back() {
      if (current() && panels[current().kind].back?.()) return;
      if (stack.length < 2) return nav.close();
      stack.pop(); show(true, -1); restore(current()?.restore);
    },
    async close() {
      const top = current();
      if (!top) return true;
      const root = stack[0].kind;
      const guard = panels[root].confirmLeave;
      if (guard && (!await guard() || current() !== top)) return false;
      const opener = stack[0].params?.opener;
      discardStack(); show(false);
      (opener?.isConnected ? opener : document.querySelector(`[data-open="${root}"]`) || document.getElementById('input'))?.focus({ preventScroll: true });
      return true;
    },
    refresh() { if (current()) show(true); },
    current,
  };
  ws.addEventListener('click', event => {
    const target = event.target.closest('[data-nav]');
    if (!target) return;
    if (target.dataset.nav === 'back') nav.back();
    else nav.close();
  });
  return nav;
}
