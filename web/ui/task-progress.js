import { escapeHtml as esc } from './markdown.js';
import { icon } from './panel.js';

const verbs = { read:'读取', write:'写入', edit:'修改', bash:'运行', powershell:'运行', grep:'搜索', find:'查找',
  ls:'查看目录', web_search:'搜索网页', fetch_content:'访问网页', work_deliver:'交付文件' };
const groups = { read:'读取 {n} 个文件', grep:'搜索 {n} 次', find:'查找 {n} 次', ls:'查看 {n} 个目录', web_search:'搜索网页 {n} 次' };
const command = tool => tool === 'bash' || tool === 'powershell';
const spinner = '<span class="spin" aria-hidden="true"></span>';

export function operation(tool, detail = '') {
  const brief = ['read','write','edit','ls'].includes(tool) ? detail.split(/[\\/]/).filter(Boolean).at(-1) : detail;
  return [verbs[tool] ?? tool, brief || detail].filter(Boolean).join(' ');
}

// Indices always refer to the ungrouped session, including earlier turns.
export function groupSteps(history, calls) {
  const live = new Map(calls.map(call => [call.callId, call]));
  const rows = history.map((step, index) => {
    const running = live.delete(step.callId) && step.isError === undefined;
    return { ...step, index, running };
  });
  for (const call of live.values()) rows.push({ ...call, index:rows.length, running:true });
  const blocks = [];
  for (const step of rows) {
    const last = blocks.at(-1);
    if (!step.caption && step.isError === false && Object.hasOwn(groups, step.tool) &&
        last?.[0].tool === step.tool && last[0].isError === false) last.push(step);
    else blocks.push([step]);
  }
  return blocks;
}

function row(step) {
  const { tool, detail, running, isError, index, callId } = step;
  const label = operation(tool, detail);
  const prefix = running ? '正在' : isError ? '失败 · ' : isError === false ? '已' : '未返回 · ';
  const output = !running && (isError || command(tool)) ? step.output : '';
  const liveCommand = running && command(tool);
  const quote = running ? '' : `<button class="ib txt q" data-quote="${index}">${icon('quote')}引用</button>`;
  const showDetail = !command(tool) || detail.length > 32;
  const content = [showDetail && (detail || tool), output || (!running && !showDetail && '无输出')].filter(Boolean).map(esc).join('\n\n');
  const error = isError && output ? `<div class="step-error">${esc(output.split('\n').find(line => line.trim()) ?? '')}</div>` : '';
  return `<div class="st${running ? ' now' : ''}${isError ? ' failed' : ''}">
    <details data-step="${index}" ${liveCommand ? 'open' : ''}>
      <summary title="${esc(label)}">${running ? spinner : icon('back')}<span>${esc(prefix + label)}</span></summary>
      <div class="out">${content}${liveCommand ? `<div data-stream="${esc(callId)}"></div>` : ''}</div>
    </details>${quote}${error}</div>`;
}

function blockHtml(block) {
  const first = block[0];
  const caption = first.caption ? `<p class="step-caption">${esc(first.caption).replace(/\x60([^\x60\n]+)\x60/g, '<code>$1</code>')}</p>` : '';
  const rows = block.map(row).join('');
  const body = block.length === 1 ? rows : `<details class="step-group" data-step="group-${first.index}">
    <summary>${icon('back')}已${groups[first.tool].replace('{n}', block.length)}</summary>${rows}</details>`;
  return '<div>' + caption + body + '</div>';
}

export function taskProgress(wb, panel) {
  wb.innerHTML = `<div class="steps"></div><button class="b2 steps-latest" hidden>${icon('back')}回到最新</button>`;
  const list = wb.firstElementChild, latest = wb.lastElementChild;
  const choices = new Map();
  let rows = [], following = true;
  wb.onscroll = () => {
    following = wb.scrollHeight - wb.scrollTop - wb.clientHeight < 32;
    if (following) latest.hidden = true;
  };
  latest.onclick = () => {
    following = true;
    latest.hidden = true;
    wb.scrollTop = wb.scrollHeight;
  };
  list.onclick = event => {
    const details = event.target.closest('summary')?.parentElement;
    if (!details) return;
    choices.set(details.dataset.step, !details.open);
    following = details.open && wb.scrollHeight - wb.scrollTop - wb.clientHeight < 32;
  };
  function follow() {
    const selection = getSelection();
    if (following && (selection.isCollapsed || !wb.contains(selection.anchorNode)) && !panel.querySelector('.quote,.pop')) {
      wb.scrollTop = wb.scrollHeight;
    } else if (wb.scrollHeight - wb.scrollTop > wb.clientHeight + 32) latest.hidden = false;
  }
  function stream(preview) {
    for (const out of list.querySelectorAll('[data-stream]')) {
      const text = preview?.calls?.find(call => call.callId === out.dataset.stream)?.output;
      if (text === undefined || out.textContent === text || out.contains(getSelection().anchorNode)) continue;
      const box = out.parentElement;
      const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
      out.textContent = text;
      if (atEnd) box.scrollTop = box.scrollHeight;
    }
    follow();
  }
  function draw(history, preview, state) {
    const calls = preview?.calls ?? (preview?.tool ? [{tool:preview.tool, detail:preview.toolDetail ?? '', callId:'legacy', caption:preview.caption}] : []);
    const next = groupSteps(history, calls).map(blockHtml);
    if (state || !calls.length) next.push(`<div class="step-state" role="status">${spinner}${esc(state || preview?.activity || '思考中…')}</div>`);
    next.forEach((html, i) => {
      if (rows[i] === html) return;
      if (list.children[i]) list.children[i].outerHTML = html;
      else list.insertAdjacentHTML('beforeend', html);
      for (const details of list.children[i].querySelectorAll('details')) {
        if (choices.has(details.dataset.step)) details.open = choices.get(details.dataset.step);
      }
    });
    while (list.childElementCount > next.length) list.lastElementChild.remove();
    rows = next;
    stream(preview);
  }
  return { draw, stream };
}
