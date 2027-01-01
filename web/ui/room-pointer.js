const captionLimit = 14;
const characters = new Intl.Segmenter('zh', { granularity: 'grapheme' });

// Keep the hint attached to the object, not to each pointer move.
function hint(el) {
  const label = el.querySelector('span');
  let over = false, timer, x, y, chatOpen, caption, width;
  function hide() {
    if (!over && x === undefined && timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    el.classList.remove('on');
    over = false;
    x = y = caption = undefined;
  }
  return {
    hide,
    update(anchor, text) {
      if (!!anchor !== over) {
        over = !!anchor;
        clearTimeout(timer);
        if (!over) timer = setTimeout(hide, 120);
        else if (text) el.classList.add('on');
        else if (!el.classList.contains('on')) timer = setTimeout(() => el.classList.add('on'), 300);
      }
      if (!anchor) return;
      if (text && text !== caption) {
        caption = text;
        const cut = Array.from(characters.segment(text))[captionLimit]?.index;
        label.textContent = cut === undefined ? text : text.slice(0, cut) + '…';
        // Measure once per caption. Already shortened progress can keep its ellipsis.
        el.style.maxWidth = '';
        width = cut === undefined ? el.offsetWidth : 0;
        x = undefined;
      }
      if (chatOpen === anchor.chatOpen && x === anchor.x && y === anchor.y) return;
      ({ x, y, chatOpen } = anchor);
      const margin = 8;
      let shift = 0;
      if (text) {
        const edge = chatOpen ? document.getElementById('chat').getBoundingClientRect().right : 0;
        const leftSpace = x - edge - margin;
        // Keep short captions on the same side through a turn or a lean.
        const reach = Math.floor((anchor.right - x) / 2);
        const cramped = width ? leftSpace + reach < width : leftSpace < 126;
        const rail = cramped && document.getElementById('rail-top');
        const rightSpace = (rail ? rail.getBoundingClientRect().left : innerWidth) - anchor.right - margin;
        // A few pixels of breathing motion shouldn't swap sides.
        const flip = cramped && rightSpace >= width && rightSpace > leftSpace + (el.classList.contains('right') ? 0 : 16);
        // Slide toward the crown, no farther than the head centre.
        if (!flip && width > leftSpace) shift = Math.min(Math.ceil(width - leftSpace), reach);
        el.classList.toggle('right', flip);
        el.style.maxWidth = Math.floor(flip ? rightSpace : leftSpace + shift) + 'px';
        el.style.right = flip ? '' : (innerWidth - x - shift) + 'px';
        el.style.left = flip ? anchor.right + 'px' : '';
      } else {
        const w = el.offsetWidth;
        el.style.left = Math.round(Math.max(margin, Math.min(x - w / 2, innerWidth - w - margin))) + 'px';
      }
      const h = el.offsetHeight;
      const top = text ? y - h / 2 - shift : y - h * 1.44;
      const music = shift && document.getElementById('music');
      const minTop = margin + (music ? music.getBoundingClientRect().bottom : 0);
      el.style.top = Math.round(Math.max(minTop, Math.min(top, innerHeight - h - margin))) + 'px';
    },
  };
}

// A single short-lived screen-space burst anchored to the projected head.
function sparkle(stage, action) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const burst = document.createElement('div');
  burst.className = 'touch-sparkle';
  burst.setAttribute('aria-hidden', 'true');
  const phone = action === 'phone-reading', gaming = action === 'handheld-play', typing = action === 'typing';
  const colors = typing ? ['#98fff1','#fffbea'] : phone ? ['#88fff1','#ffda78','#fffbea'] : ['#ffda78','#fff6d9','#9dfbee'];
  const spread = gaming ? .52 : typing ? .18 : .31;
  const jitter = () => (Math.random() - .5) * .12;
  const stars = [[-.74,-.84,.30],[.74,-.82,.22],[-.35,-1.08,.14],[.44,-1.13,.11],[-.99,-.55,.09],[.97,-.53,.13]];
  if (typing) stars.length = 4;
  const count = stars.length;
  stars.push([-.56,-.98,.042],[.85,-.67,.053],[.17,-1.14,.035]);
  for (const [i,[x,y,size]] of stars.entries()) {
    const dot = i >= count;
    const star = document.createElement('span');
    star.style.cssText = 'left:'+ (x+jitter()) +'em;top:'+ (y+jitter()) +'em;width:'+size+'em;color:'+colors[i%colors.length];
    if (dot) star.className = 'spark-dot';
    else star.innerHTML = '<svg viewBox="-20 -24 40 48"><path fill="currentColor" stroke="#fff9df" stroke-width="1.5" d="M0-22Q2-3 18 0Q2 3 0 22Q-2 3-18 0Q-2-3 0-22"/><path fill="white" d="M0-12L3-2L9 0L2 3L0 12L-2 2L-9 0L-2-2Z"/></svg>';
    burst.append(star);
    const drift = 'translate('+(x*spread+jitter())+'em,'+((typing ? -.18 : gaming ? -.35 : -.28)+jitter())+'em)';
    const twist = Math.round((Math.random() - .5) * 70);
    star.animate([
      {transform:'scale(0) rotate(-35deg)',opacity:0},
      {transform:'scale(1.18) rotate(8deg)',opacity:1,offset:.23},
      {transform:'translateY(-.08em) scale(.89)',opacity:1,offset:.42},
      {transform:drift+' scale(0) rotate('+twist+'deg)',opacity:0},
    ], { duration: (typing ? 570 : 700) + Math.random()*70, delay: (phone ? i%2*85 + Math.floor(i/2)*15 : i*16) + Math.random()*30, fill:'both', easing:'ease-out' });
  }
  document.body.append(burst);
  const start = performance.now();
  let lastFrame, scale;
  function follow(now) {
    if (now - start > 950 || document.hidden) return burst.remove();
    const frame = stage.renderer.info.render.frame;
    if (frame !== lastFrame) {
      lastFrame = frame;
      const head = stage.head();
      if (!head || !stage.state().camera.arrived) return burst.remove();
      // All star offsets use em. Size the burst once, then only move its origin.
      if (scale === undefined) {
        scale = Math.min(head.r, innerHeight * .24);
        burst.style.fontSize = scale + 'px';
      }
      burst.style.transform = 'translate('+head.x+'px,'+Math.max(scale*1.36,head.y-head.r*.27)+'px)';
    }
    requestAnimationFrame(follow);
  }
  follow(start);
}

export function roomPointer({ stage, crt, director, chat, herNow, openCrt, blocksCrt, select, focusing }) {
  const room = document.getElementById('stage');
  const radio = hint(document.getElementById('hint')), status = hint(document.getElementById('her-now'));
  let point, down, frame;
  const onHead = head => head && point && Math.hypot(point.clientX - head.x, point.clientY - head.y) <= head.r;
  function follow() {
    frame = undefined;
    const head = stage.head();
    if (onHead(head)) showStatus(head);
    else stopFollowing();
  }
  function stopFollowing() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    status.hide();
  }
  function clear(immediate = true) {
    point = down = null;
    room.style.cursor = '';
    stopFollowing();
    if (immediate) radio.hide();
    else radio.update();
    stage.crtFeedback(false);
    crt.hover(null);
  }
  function pick(scene = stage.state(), head = stage.head()) {
    if (!point) return;
    const { clientX:x, clientY:y } = point;
    const { target, arrived } = scene.camera;
    if (!arrived || document.body.matches('.opening,.ui-hidden,.away,.panel-open,[data-intro]')) return clear();
    if (target === 'crt') {
      const hit = crt.hit(x, y);
      crt.hover(hit);
      room.style.cursor = hit && !hit.glass ? 'pointer' : '';
      return hit;
    }
    if (target !== 'main' && target !== 'phone') return clear();
    const overHead = onHead(head);
    // The case stays put for the entire main shot, even during a press.
    const overCrt = !overHead && target === 'main' && !blocksCrt() && (point.radio ??= !!crt.hit(x, y, true));
    const kind = overHead ? 'head' : overCrt ? 'radio' : null;
    if (down && down.kind !== kind) down = null;
    stage.crtFeedback(overCrt, overCrt && !!down);
    room.style.cursor = overCrt || (overHead && director.canTouch(scene, Date.now())) ? 'pointer' : '';
    return kind;
  }
  // Recheck even for a still pointer as she moves, finishes work or comes out of cooldown.
  function update() {
    if (!point) return;
    const scene = stage.state();
    if (scene.camera.target === 'crt') return stopFollowing();
    const head = stage.head();
    const kind = pick(scene, head);
    const box = kind === 'radio' && !down && !focusing() && stage.crtRect();
    radio.update(box && { x:box.left + box.width / 2, y:box.top });
    if (kind === 'head') showStatus(head);
    else stopFollowing();
  }
  function showStatus(head) {
    const text = herNow();
    if (!text) return stopFollowing();
    status.update({ x:Math.round(head.x - head.r * 1.3), right:Math.round(head.x + head.r * 1.3),
      y:Math.round(head.y - head.r * .58), chatOpen:chat.expanded() }, text);
    if (frame === undefined) frame = requestAnimationFrame(follow);
  }
  function locate(event) {
    point = {clientX:event.clientX, clientY:event.clientY};
  }
  room.addEventListener('pointermove', event => {
    if (!event.isPrimary) return;
    locate(event);
    if (stage.state().camera.target === 'crt') pick();
    else update();
  });
  room.addEventListener('pointerdown', event => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (document.querySelector('dialog[open], :popover-open, .focus-panel:not([hidden])')) return clear();
    locate(event);
    const kind = pick();
    if (kind?.key && !focusing() && crt.pressGamePointer(event.pointerId, kind.key)) {
      event.preventDefault();
      room.setPointerCapture(event.pointerId);
      return;
    }
    if (kind === 'head' && director.canTouch(stage.state(), Date.now())) event.preventDefault(); // don't steal the draft's focus
    else {
      if (chat.expanded()) chat.collapse(true);
      if (kind === 'head') return;
    }
    if (!kind || !event.isPrimary || kind.glass) return;
    down = { kind, id:event.pointerId };
    if (kind === 'radio') { radio.hide(); stage.crtFeedback(true, true); }
  });
  room.addEventListener('pointerup', event => {
    if (crt.releaseGamePointer(event.pointerId)) return;
    if (!down || down.id !== event.pointerId || event.button !== 0) return;
    locate(event);
    const kind = pick();
    if (!down) return;
    const pressed = down.kind;
    down = null;
    if (kind === 'radio') { stage.crtFeedback(false, false, true); openCrt(); }
    else if (kind === 'head') {
      if (director.touch(stage, Date.now())) sparkle(stage, stage.state().action);
      else if (chat.expanded()) chat.collapse(true);
      update();
    }
    else if (kind && typeof pressed === 'object' && kind.tab === pressed.tab &&
      kind.playlist === pressed.playlist && kind.track === pressed.track && kind.game === pressed.game && kind.key === pressed.key &&
      kind.action === pressed.action && kind.pick === pressed.pick && !kind.glass &&
      // On a long playlist one pixel spans several rows of the same scrollbar.
      (kind.scroll !== undefined) === (pressed.scroll !== undefined)) select(kind, event);
  });
  room.addEventListener('lostpointercapture', event => crt.releaseGamePointer(event.pointerId));
  room.addEventListener('pointerleave', () => clear(false));
  room.addEventListener('pointercancel', event => {
    if (!crt.releaseGamePointer(event.pointerId)) clear();
  });
  window.addEventListener('blur', clear);
  window.addEventListener('resize', clear);
  return { clear, update };
}
