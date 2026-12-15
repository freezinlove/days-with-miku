// Keep the hint attached to the object, not to each pointer move.
function hint(el) {
  let over = false, timer, x, y, chatOpen, changed = 0;
  function hide() {
    clearTimeout(timer);
    el.classList.remove('on');
    over = false;
    x = y = undefined;
  }
  return {
    hide,
    update(anchor, text) {
      if (!!anchor !== over) {
        over = !!anchor;
        clearTimeout(timer);
        if (!over) timer = setTimeout(hide, 120);
        else if (!el.classList.contains('on')) timer = setTimeout(() => el.classList.add('on'), 300);
      }
      if (!anchor) return;
      const now = performance.now();
      if (text && text !== el.textContent && (x == null || now - changed > 1500)) {
        el.textContent = text;
        changed = now;
        x = undefined;
      }
      if (chatOpen === anchor.chatOpen && Math.abs(x - anchor.x) < 4 && Math.abs(y - anchor.y) < 4) return;
      ({ x, y, chatOpen } = anchor);
      const margin = 8;
      if (text) {
        // Keep the dots anchored as the text changes. Only wrap when the chat
        // and the close-up leave too little space for a single line.
        const edge = chatOpen ? document.getElementById('chat').getBoundingClientRect().right : 0;
        el.style.maxWidth = Math.floor(x - edge - margin) + 'px';
        el.style.right = Math.round(innerWidth - x) + 'px';
      } else {
        const w = el.offsetWidth;
        el.style.left = Math.round(Math.max(margin, Math.min(x - w / 2, innerWidth - w - margin))) + 'px';
      }
      const h = el.offsetHeight;
      const top = text ? y - h / 2 : y - h * 1.44;
      el.style.top = Math.round(Math.max(margin, Math.min(top, innerHeight - h - margin))) + 'px';
    },
  };
}

export function roomPointer({ stage, crt, director, chat, herNow, openCrt, select }) {
  const room = document.getElementById('stage');
  const radio = hint(document.getElementById('hint')), status = hint(document.getElementById('her-now'));
  let point, down;
  function clear(immediate = true) {
    point = down = null;
    room.style.cursor = '';
    if (immediate) { radio.hide(); status.hide(); }
    else { radio.update(); status.update(); }
    stage.crtFeedback(false);
    crt.hover(null);
  }
  function pick() {
    if (!point) return;
    const { clientX:x, clientY:y } = point;
    const scene = stage.state(), { target, arrived } = scene.camera;
    if (!arrived || document.body.matches('.opening,.ui-hidden,.away,.panel-open,[data-intro]')) return clear();
    if (target === 'crt') {
      const hit = crt.hit(x, y);
      crt.hover(hit);
      room.style.cursor = hit && !hit.glass ? 'pointer' : '';
      return hit;
    }
    if (target !== 'main' && target !== 'phone') return clear();
    const head = stage.head();
    const overHead = head && Math.hypot(x - head.x, y - head.y) <= head.r;
    // The case stays put for the entire main shot, even during a press.
    const overCrt = !overHead && target === 'main' && (point.radio ??= !!crt.hit(x, y, true));
    const kind = overHead ? 'head' : overCrt ? 'radio' : null;
    if (down && down.kind !== kind) down = null;
    stage.crtFeedback(overCrt, overCrt && !!down);
    room.style.cursor = overCrt || (overHead && director.canTouch(scene, Date.now())) ? 'pointer' : '';
    return kind;
  }
  // Recheck even for a still pointer as she moves, finishes work or comes out of cooldown.
  function update() {
    if (!point) return;
    if (stage.state().camera.target === 'crt') return;
    const kind = pick();
    const box = kind === 'radio' && !down && stage.crtRect();
    radio.update(box && { x:box.left + box.width / 2, y:box.top });
    const text = kind === 'head' && herNow();
    const head = text && stage.head();
    status.update(head && { x:head.x - head.r * 1.3, y:head.y - head.r * .58, chatOpen:chat.expanded() }, text);
  }
  function locate(event) {
    point = {clientX:event.clientX, clientY:event.clientY};
  }
  room.addEventListener('pointermove', event => {
    if (!event.isPrimary) return;
    locate(event);
    pick();
  });
  room.addEventListener('pointerdown', event => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (document.querySelector('dialog[open], :popover-open, .focus-panel:not([hidden])')) return clear();
    locate(event);
    const kind = pick();
    if (kind === 'head') event.preventDefault(); // don't steal the draft's focus
    else if (chat.expanded()) chat.collapse(true);
    if (!kind || !event.isPrimary || kind.glass) return;
    if (kind === 'head' && !director.canTouch(stage.state(), Date.now())) return;
    down = { kind, id:event.pointerId };
    if (kind === 'radio') { radio.hide(); stage.crtFeedback(true, true); }
  });
  room.addEventListener('pointerup', event => {
    if (!down || down.id !== event.pointerId || event.button !== 0) return;
    locate(event);
    const kind = pick();
    if (!down) return;
    const pressed = down.kind;
    down = null;
    if (kind === 'radio') { stage.crtFeedback(false, false, true); openCrt(); }
    else if (kind === 'head') { director.touch(stage, Date.now()); update(); }
    else if (kind && typeof pressed === 'object' && kind.tab === pressed.tab &&
      kind.track === pressed.track && kind.game === pressed.game && !kind.glass) select(kind);
  });
  room.addEventListener('pointerleave', () => clear(false));
  room.addEventListener('pointercancel', clear);
  window.addEventListener('blur', clear);
  window.addEventListener('resize', clear);
  return { clear, update };
}
