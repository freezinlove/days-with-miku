import { offerResultTour } from './result-tour.js';

// Positions come from the live controls (including the projected CRT glass).
const stops = [
  ['#chat-open', '聊天', '这边这边，我在呢！', '(｡･ω･)ﾉﾞ',
    '点左下角的头像，就能和我聊天。\n想让我帮忙做什么，也在这儿告诉我呀。'],
  ['crt', '小电视', '猜猜小电视里藏了什么？', '(￣▽￣)',
    '点开桌上的小电视，在「歌单」里选歌。\n想玩一局？切到旁边的「游戏」就好啦！'],
  ['#music', '音乐', '这首，再听一遍嘛！', '♪( ´▽｀)',
    '歌名旁有三个按钮，中间能播放或暂停。\n左边能重播或回到上一首，右边换下一首。'],
  ['.focus-strip', '番茄钟', '我陪你专心一会儿吧！', '(ง •̀_•́)ง',
    '点左上角的数字，调好专注和休息时长。\n再按小三角，番茄钟就开始倒数啦！'],
  ['[data-open=tasks]', '任务', '想看我忙到哪儿啦？', '( •̀ω•́ )✧',
    '有事想交给我，在聊天里说一声就好。\n点开「任务」，就能看进度和结果啦。'],
  ['[data-open=skills]', '做法', '给你看看我的小抄！', '(｀・ω・´)',
    '点开「做法」，看看我工作时学到的窍门。\n打开确认开关，新做法就等你点头再用。'],
  ['[data-open=diary]', '日记', '今天，有什么想记下的？', 'φ(．． )',
    '打开「日记」，点右上角的笔就能写。\n也可以翻翻我写的，在下面给我留言呀。'],
  ['[data-open=hide]', '只看她', '想安安静静坐一会儿？', '(〃▽〃)',
    '点小眼睛，时钟和按钮就都藏起来啦。\n想叫它们回来，点一下房间就好。'],
  ['[data-open=settings]', '设置', '下次还让我带路吧！', '( ´ ▽ ｀)ノ',
    '点齿轮打开设置，能换聊天模型、调音量。\n想再逛一圈，去「帮助与更新」点「房间引导」。'],
];

const arrow = '<svg viewBox="0 0 32 20" aria-hidden="true"><path d="M3 11 Q15 9 28 10 M19 3 Q23 7 29 10 L20 17"/></svg>';
const cross = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 4 Q9 10 16 16 M16 4 L4 16"/></svg>';

export function createTours(stage, free) {
  const dialog = document.getElementById('tour'), hint = document.getElementById('tour-hint');
  const key = 'room-tour';
  let timer, index, steps, roomTourPending = false;
  const panelSize = new ResizeObserver(resized);
  // The room never waits for this local subset. Keep one typeface for the whole tour.
  let handReady = false;
  document.fonts.load('400 22px Xiaolai', '房间').then(fonts => { handReady = fonts.length > 0; }, () => {});
  const $ = selector => dialog.querySelector(selector);
  const available = () => free() && stage.state().camera.arrived && !document.querySelector('dialog[open], :popover-open, .focus-panel:not([hidden]), #stream .ask')
    && !document.body.matches('.ui-hidden,.opening,.away');
  function finish() {
    if (!dialog.classList.contains('result-guide')) {
      roomTourPending = false;
      localStorage.setItem(key, 'done');
    }
    dialog.close();
    dialog.replaceChildren();
    panelSize.disconnect();
    window.removeEventListener('resize', resized);
  }
  dialog.oncancel = event => { event.preventDefault(); finish(); };

  function invite(items, result = false) {
    const [first, second, face, skip] = result
      ? ['做好啦！想改哪里，指给我就好。', '要一起试试吗？', "(〃'▽'〃)", '我先看看']
      : ['啊，对了！还没带你参观我的房间呢。', '要一起逛逛吗？', '(๑˃ᴗ˂)و', '我自己逛逛'];
    dialog.setAttribute('aria-label',result ? '成果指引' : '房间指引');
    dialog.className = 'invitation';
    dialog.classList.toggle('result-guide',result);
    dialog.toggleAttribute('data-hand', handReady);
    dialog.innerHTML = `<div class="tour-copy"><strong>${first}</strong><br>
      <strong>${second}</strong> <em>${face}</em>
      <nav><button data-go>好呀 ${arrow}</button><button data-exit>${skip}</button></nav></div>`;
    $('[data-go]').onclick = () => begin(items,result);
    $('[data-exit]').onclick = finish;
    dialog.showModal();
  }
  function begin(items, result = false) {
    steps = items.filter(([target]) => target === 'crt' || document.querySelector(target)?.checkVisibility());
    if (!steps.length) return;
    if (!dialog.open) dialog.toggleAttribute('data-hand', handReady);
    const label = result ? '成果指引' : '房间指引';
    dialog.setAttribute('aria-label',label);
    dialog.className = result ? 'guiding result-guide' : 'guiding';
    dialog.innerHTML = `<div class="spot"></div>
      <svg class="pencil" aria-hidden="true"><path/><path/></svg>
      <div class="tour-copy"><div class="tour-line" aria-live="polite" aria-atomic="true">
        <strong></strong> <em aria-hidden="true"></em><p></p>
      </div>
      <nav aria-label="${label}">
        <button data-prev aria-label="上一步">${arrow}</button>
        <div class="tour-dots"></div>
        <button data-next aria-label="下一步">${arrow}</button>
        <button data-exit aria-label="退出指引">${cross}</button>
      </nav></div>`;
    fillDots();
    $('[data-prev]').onclick = () => show(index - 1);
    $('[data-next]').onclick = () => show(index + 1);
    $('[data-exit]').onclick = finish;
    if (!dialog.open) dialog.showModal();
    window.addEventListener('resize', resized);
    if (result) panelSize.observe(document.getElementById('ws'));
    show(0);
    $('[data-next]').focus();
  }
  function fillDots() {
    $('.tour-dots').innerHTML = steps.map(([,name],i) =>
      `<button aria-label="第 ${i+1} 步，${name}"></button>`).join('');
    dialog.querySelectorAll('.tour-dots button').forEach((dot,i) => { dot.onclick = () => show(i); });
  }
  dialog.onkeydown = event => {
    if (!$('.spot')) return;
    if (event.key === 'ArrowLeft') $('[data-prev]').click();
    else if (event.key === 'ArrowRight') $('[data-next]').click();
    else return;
    event.preventDefault();
  };
  function show(i) {
    index = i;
    if (i === steps.length) {
      if (dialog.classList.contains('result-guide')) return finish();
      dialog.className = 'invitation';
      dialog.innerHTML = `<div class="tour-copy"><strong>剩下的，一起慢慢发现吧</strong> <em>( ´ ▽ ｀)ﾉ</em>
        <nav><button data-go aria-label="逛完啦"><svg viewBox="0 0 32 20" aria-hidden="true"><path d="M4 10 Q9 13 12 18 Q19 9 28 2"/></svg></button></nav></div>`;
      $('[data-go]').onclick = finish;
      $('[data-go]').focus();
      return;
    }
    const [,,title,face,detail] = steps[i];
    $('strong').textContent = title;
    $('em').textContent = face;
    $('.tour-line p').textContent = detail;
    const prev = $('[data-prev]');
    if (i === 0 && document.activeElement === prev) $('[data-next]').focus();
    prev.disabled = i === 0;
    $('.tour-dots [aria-current]')?.removeAttribute('aria-current');
    $('.tour-dots').children[i].setAttribute('aria-current','step');
    position();
  }
  // The renderer applies its pending canvas resize at the next frame.
  function resized() { requestAnimationFrame(position); }
  function position() {
    if (!dialog.open || !$('.spot')) return;
    const rect = target => target === 'crt' ? stage.crtRect() : document.querySelector(target)?.getBoundingClientRect();
    const target = steps[index][0];
    const box = rect(target);
    if (!box?.width || !box.height) { steps.splice(index,1); fillDots(); return show(index); }
    const result = dialog.classList.contains('result-guide');
    if (target === '[data-result]') box.height = Math.min(box.height,innerHeight*.25);
    const {left,top,width,height} = box, x = left + width/2, y = top + height/2;
    const unit = Math.min(innerWidth/100, innerHeight/56.25);
    const padding = result ? unit : unit*2.3;
    const w = width + padding, h = height + padding;
    $('.spot').classList.toggle('wide', w > 2*h);
    Object.assign($('.spot').style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px'});
    // Keep the controls still. Approach the rail from above or below her
    // face, and curve around the left of the controls to reach the CRT.
    const label = $('strong').getBoundingClientRect(), copy = $(result ? '.tour-line' : '.tour-copy').getBoundingClientRect();
    const rail = target.startsWith('[data-open'), right = result || rail || target === '#music';
    let ax = right ? copy.right + unit : copy.left - unit, ay = label.top + label.height*.5;
    const above = y < ay;
    let bx = x, by = y + (above ? 1 : -1)*(h/2+unit);
    let mx = bx + 2*unit, my = ay+(by-ay)*.2, control = 'Q';
    if (target === '[data-reference]') {
      const expanded = document.body.classList.contains('chat-full');
      const chat = rect(expanded ? '#comp' : '#chat-open');
      ax = x; ay = y + h/2 + unit;
      bx = expanded ? chat.right + unit : chat.left + chat.width/2;
      by = expanded ? chat.top + chat.height/2 : chat.top - unit;
      mx = innerWidth*.55; my = by - (expanded ? 0 : 4*unit);
      control = `C${ax-unit*3} ${by}`;
    } else if (result) {
      ax += unit;
      bx = x - Math.min(w*.26,5*unit);
      by = y + (above ? 1 : -1)*(h/2+unit);
      mx = bx - 4*unit; my = ay;
      if (target === '[data-result]' || target === '.pdf-controls') {
        bx = x - w/2 - unit; by = y;
        mx = ax; my = by;
      }
    } else if (rail) {
      bx = x - w/2 - unit;
      by = y;
      mx = bx - 8*unit;
      my = above ? innerHeight*.08 : by;
      control = `C${ax+6*unit} ${above ? innerHeight*.04 : by-2*unit}`;
    } else if (target === 'crt') {
      bx = Math.max(unit, x - w/2 - unit);
      by = y;
      mx = Math.max(unit, Math.min(ax,bx) - 9*unit);
      my = ay+(by-ay)*.65;
    } else if (target === '#music') {
      bx = Math.max(ax + 3*unit, x-w*.35);
      mx = ax;
      my = by + 3*unit;
    }
    const [line,tip] = dialog.querySelectorAll('.pencil path');
    line.setAttribute('d', `M${ax} ${ay} ${control} ${mx} ${my} ${bx} ${by}`);
    tip.setAttribute('d', 'M-14 -8 L0 0 L-15 7');
    tip.setAttribute('transform', `translate(${bx} ${by}) rotate(${Math.atan2(by-my,bx-mx)*180/Math.PI}) scale(${unit/14})`);
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const length = line.getTotalLength();
      line.animate([{strokeDasharray:length,strokeDashoffset:length},{strokeDasharray:length,strokeDashoffset:0}], 350);
      tip.animate([{opacity:0},{opacity:1}], {duration:120,delay:310,fill:'backwards'});
    }
  }

  function schedule(action, delay) {
    clearTimeout(timer);
    timer = setTimeout(function check() {
      if (!available()) { timer = setTimeout(check, 450); return; }
      action();
    }, delay);
  }
  // Only the live introduction stages the UI. A later launch, even after
  // an unfinished visit, opens the room normally and keeps manual replay.
  const page = document.body.dataset;
  return {
    blocksCrt: () => !!page.intro || roomTourPending,
    result(holder, kind) {
      return offerResultTour(holder,kind,{
        settled: () => stage.state().camera.arrived,
        open: (items, replay) => replay ? begin(items,true) : invite(items,true),
        close: () => { if (dialog.open && dialog.classList.contains('result-guide')) finish(); },
      });
    },
    firstVisit(open) {
      if (page.intro !== 'waiting') return;
      if (localStorage.getItem(key) === 'done') {
        delete page.intro;
        return;
      }
      page.intro = open ? 'chat' : 'avatar';
      // available() waits for the last bubble in the normal chat queue.
      if (!open) schedule(() => {
        hint.toggleAttribute('data-hand', handReady);
        hint.innerHTML = '点点头像看消息呀！ <em>(｡･ω･)ﾉﾞ</em>';
        hint.hidden = false;
      }, 450);
    },
    chat(open, manual) {
      if (!page.intro || page.intro === 'waiting') return;
      if (open) {
        clearTimeout(timer);
        hint.hidden = true;
        page.intro = 'chat';
      } else if (manual) page.intro = 'returning';
    },
    roomArrived() {
      // Reveal the controls for positioning, but keep the CRT locked through the invitation.
      roomTourPending = true;
      delete page.intro;
      schedule(() => invite(stops.slice(1)), 800);
    },
    replay() {
      roomTourPending = true;
      hint.hidden = true;
      schedule(() => begin(stops), 400);
    },
  };
}
