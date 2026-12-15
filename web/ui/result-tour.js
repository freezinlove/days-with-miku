// Common to every task delivery. The last stop depends on what can actually be done here.
function stepsFor(holder, kind) {
  const panel = holder.closest('#ws');
  const files = panel.querySelector('#result-picker'), changes = panel.querySelector('[data-view-changes]');
  const steps = [
    ['.result-switch', '切换文件', '都收在这儿啦！', '(｡･ω･｡)ﾉ',
      (files ? '点「成果」挑文件，打开后点文件名切换。' : '点文件名切换，旁边的小叉只关这一页。') +
      (changes ? '\n想看我动了哪几处？点「改动」就好。' : '\n左边回任务列表，最右边的叉关掉面板。')],
    ['.file-tools', '打开和定位', '文件就在你电脑里哦', '( •̀ᴗ•́ )و',
      '点 ↗ 用电脑里的应用打开，点文件夹找原件。\n' +
      (kind === 'image' ? '圆箭头能刷新，放大镜能放大或还原。' : '没看到最新内容？点圆箭头刷新一下。')],
    ['[data-reference]', '引用到聊天', '想跟我聊这份呀？', '(｡•̀ᴗ-)✧',
      '点「引用」，文件就会跟到聊天框里。\n再告诉我想改什么，等你按发送我才收到哦。'],
  ];
  if (kind === 'page' || kind === 'image') {
    steps.push(['[data-annotate]', '批注', '指给我看就好啦！', '( •̀ω•́ )✧',
      '点小铅笔，用画笔圈出想改的地方。\n写好意见点「添加」，再从聊天框发给我。']);
  } else if (kind === 'pdf') {
    steps.push(['.pdf-controls', '翻页', '一起往下翻吧！', '( ´ ▽ ｀)ﾉ',
      '点页码两边的箭头，就能前后翻页。\n想改哪页，引用文件后告诉我页码就好。']);
  } else if (['document','code','table'].includes(kind)) {
    steps.push(['[data-result]', '选中文字', '只想问这一小段？', 'φ(．． )',
      '选中一段文字，点「问 Miku」。\n加上你的问题，再从聊天框发给我吧。']);
  }
  return steps;
}

const key = 'result-tour';
export function replayResultTour() {
  localStorage.setItem(key,'replay');
  localStorage.removeItem('annotation-hint');
}

export function offerResultTour(holder, kind, { settled, open, close }) {
  const seen = localStorage.getItem(key);
  const marks = holder.querySelector('.annotation-dock');
  if (seen === 'done' || (seen === 'basic' && !marks)) return;
  const controller = new AbortController();
  const { signal } = controller;
  let timer, note;
  function dismiss() {
    clearTimeout(timer);
    controller.abort();
    note?.remove();
  }
  function show() {
    if (!settled() || !holder.checkVisibility() || document.hidden ||
        document.body.matches('.away,.ui-hidden') || document.querySelector('dialog[open],:popover-open,.cm.open,.pop,#stream .ask') ||
        holder.querySelector('[data-annotate][aria-expanded=true]')) return dismiss();
    localStorage.setItem(key,marks ? 'done' : 'basic');
    if (seen === 'basic') {
      note = document.createElement('aside');
      note.className = 'annotation-hint';
      note.textContent = '点小铅笔，把想改的地方圈给我看吧。';
      marks.append(note);
      timer = setTimeout(dismiss,6000);
      return;
    }
    dismiss();
    open(stepsFor(holder,kind),seen === 'replay');
  }
  // If the user starts working before the invitation, try on a later open.
  function interact(event) {
    if (event.target.closest?.('#result-picker')) return;
    dismiss();
  }
  for (const type of ['pointerdown','keydown','wheel']) document.addEventListener(type,interact,{capture:true,signal,passive:true});
  if (kind === 'page') window.addEventListener('message', event => {
    if (event.data?.kind === 'result-scroll' && event.source === holder.querySelector('iframe')?.contentWindow) dismiss();
  },{signal});
  window.addEventListener('blur',dismiss,{signal});
  document.addEventListener('visibilitychange',dismiss,{signal});
  function waitForPanel() {
    if (!settled() || document.querySelector('#result-picker:popover-open')) {
      timer = setTimeout(waitForPanel,200);
    } else timer = setTimeout(show,1700);
  }
  waitForPanel();
  return () => { dismiss(); close(); };
}
