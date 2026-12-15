// One floating label, including for dynamically rendered buttons in clipped panels.
export function installTooltips() {
  const tip = document.createElement('div');
  tip.className = 'control-tip';
  tip.setAttribute('aria-hidden','true'); // The control already has an accessible name.
  const tokens = getComputedStyle(document.documentElement);
  const delay = name => parseFloat(tokens.getPropertyValue(name));
  let current, timer, last = -Infinity;
  const observer = new ResizeObserver(() => { if (!current?.checkVisibility()) hide(); });
  function hide() {
    if (!current) return;
    clearTimeout(timer);
    if (tip.isConnected) last = performance.now();
    tip.remove();
    observer.disconnect();
    current = null;
  }
  function show(el) {
    if (!el.checkVisibility() || el.matches(':disabled') || document.querySelector('#tour[open]')) return hide();
    tip.textContent = el.dataset.tip || el.ariaLabel;
    (el.closest('dialog,:popover-open') || document.body).append(tip);
    const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    const gap = parseFloat(getComputedStyle(tip).marginTop);
    let x = r.left + (r.width-w)/2, y = r.top - h - gap;
    if (el.matches('.rb')) {
      x = r.left - w - 2*gap;
      y = r.top + (r.height-h)/2;
    } else if (y < gap || el.closest('.result-bar,.file-actions,.wh,#connection header,.pdf-controls')) {
      y = r.bottom + gap;
    }
    tip.style.left = Math.max(0,Math.min(x-gap,innerWidth-w-2*gap)) + 'px';
    tip.style.top = Math.max(0,Math.min(y-gap,innerHeight-h-2*gap)) + 'px';
    observer.observe(el);
  }
  function enter(event) {
    const el = event.target.closest('button[aria-label],summary[aria-label]');
    if (!el || el === current || el.closest('#tour') || !el.matches('.chat-open,.changes-tab,:has(>svg.i)')) return;
    const keyboard = event.type === 'focusin';
    if (keyboard && !el.matches(':focus-visible')) return;
    hide();
    current = el;
    const recent = performance.now()-last < delay('--tip-delay');
    timer = setTimeout(() => show(el),keyboard ? 0 : delay(recent ? '--tip-next' : '--tip-delay'));
  }
  function leave(event) {
    if (current?.contains(event.target) && !current.contains(event.relatedTarget)) hide();
  }
  document.addEventListener('pointerover',enter);
  document.addEventListener('pointerout',leave);
  document.addEventListener('focusin',enter);
  document.addEventListener('focusout',leave);
  for (const type of ['pointerdown','click','keydown','scroll','toggle']) document.addEventListener(type,hide,true);
  window.addEventListener('blur',hide);
  window.addEventListener('resize',hide);
}
