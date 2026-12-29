import { escapeHtml as esc } from './markdown.js';
import { icon } from './panel.js';
import { fileName } from './results.js';

// Tabs belong to the open panel. Each file keeps the delivery that authorized it.
export function openTaskResult(nav, params) {
  const top = nav.current();
  const tabs = top?.kind === 'task' ? top.params.tabs : [];
  if (params.file && top?.kind === 'task' && top.params.id === params.id && top.params.openDelivery?.(params)) return;
  nav.open('task', { ...params, tabs:tabs || [] }, { replace:true });
}

export function fileTab(tabs, id, runId, file) {
  let tab = tabs.find(item => item.id === id && item.file === file);
  if (!tab) {
    tab = { id, runId, file, position:{} };
    tabs.push(tab);
  } else if (runId) tab.runId = runId;
  return tab;
}

const button = (attrs, name, glyph) => `<button class="ib" ${attrs} aria-label="${name}">${icon(glyph)}</button>`;

function fileLocation(cwd, file) {
  const path = file.replaceAll('\\','/');
  if (!cwd) return path;
  const root = cwd.replaceAll('\\','/').replace(/\/+$/,'');
  const prefix = root + '/';
  const windows = /^(?:[a-z]:|\/\/)/i.test(root);
  const inside = windows ? path.toLowerCase().startsWith(prefix.toLowerCase()) : path.startsWith(prefix);
  if (!inside && /^(?:[a-z]:\/|\/)/i.test(path)) return path;
  const relative = inside ? path.slice(prefix.length) : path.replace(/^\.\//,'');
  return fileName(root) + '/' + relative;
}

// Detach an inactive tab without disturbing the selected viewer or its playback.
export function removeBackgroundTab(el, index) {
  el.querySelectorAll('.file-tab')[index]?.remove();
  el.querySelectorAll('.file-tab').forEach((row,i) => {
    row.querySelector('[data-tab]').dataset.tab = i;
    row.querySelector('[data-close-tab]').dataset.closeTab = i;
  });
}

const tabName = tab => tab.notes ? tab.label + ' · 批注' : tab.label || fileName(tab.file);

export function resultHeader({tabs, active, files, changes, viewingChanges, taskTitle, cwd, photoIndex}) {
  const names = tabs.map(tabName);
  const items = photoIndex !== undefined ? '' : tabs.map((tab,i) => {
    const name = names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] :
      tab.source ? names[i]+' ('+(i+1)+')' : tab.file;
    return `<div class="file-tab" data-current="${tab === active}" data-missing="${!!tab.missing}">
      <button data-tab="${i}" aria-current="${tab === active}" title="${esc(tab.file)}">${icon('file')}<span>${esc(name)}</span></button>
      ${button('data-close-tab="'+i+'" data-tip="关闭此标签"','关闭 '+esc(name),'x')}</div>`;
  }).join('');
  const local = active && !active.id;
  const pickerTitle = local ? '附件' : '成果';
  const picker = files.length && photoIndex === undefined ? `<button class="ib txt" popovertarget="result-picker" aria-label="查看全部${pickerTitle}">${pickerTitle}${icon('back')}</button>` +
    '<div popover id="result-picker" class="menu result-menu">' + files.map((item,i) => {
      const file = local ? item.file : item;
      return `<button data-pick-file="${local ? i : esc(file)}" aria-current="${file === active?.file}">${icon('file')}${esc(local ? tabName(item) : file)}</button>`;
    }).join('') + '</div>' : '';
  const changesTab = changes ? `<button class="changes-tab" data-view-changes aria-label="查看文件改动" aria-current="${!active && viewingChanges}">${icon('changes')}改动</button>` : '';
  const path = active && fileLocation(cwd,active.file);
  const parts = path?.split('/') || [];
  const name = parts.pop();
  const source = local && active.source && URL.parse(active.source);
  const location = source?.protocol==='https:' && !source.username && !source.password
    ? `<a class="file-path web-source" href="#" data-href="${esc(source.href)}" title="${esc(source.href)}">来源 · ${esc(source.hostname)} ${icon('ext')}</a>`
    : `<span class="file-path" title="${esc(path || '')}"><bdi>${parts.map(esc).join(' / ')}${parts.length ? ' / ' : ''}<strong>${esc(name || '')}</strong></bdi></span>`;
  const navigation = photoIndex !== undefined ?
    `<span class="gallery-title">${icon('image')}图片</span><span class="gallery-count" role="status">${photoIndex+1} / ${files.length}</span>` :
    `<div class="result-switch">${picker}${changesTab}<div class="file-tabs">${items || (changes ? '' : '<span class="result-title">'+esc(taskTitle)+'</span>')}</div></div>`;
  return `<div class="result-bar">
    ${local ? '' : button('data-back-to-tasks','返回任务列表','back')}
    ${navigation}
    ${button('data-nav="close"','关闭面板','x')}</div>` +
    (path ? `<div class="file-actions">${location}
      <div class="file-tools">
        ${button('data-retry-file','刷新当前文件','refresh')}
        ${button('data-file-open="lead"','用系统应用打开','ext')}
        ${button('data-file-open="folder"','在资源管理器中显示','folder')}
      </div>
      ${active.id ? `<button class="ib txt" data-reference aria-pressed="false" aria-label="引用到聊天">${icon('reply')}引用</button>` : ''}</div>` : '');
}

export const linesOf = text => text ? text.replace(/\r\n/g,'\n').replace(/\n$/,'').split('\n') : [];
export const lineHtml = ([type,text,n]) => '<span class="diff-line '+type+'">'+
  (n ? '<i aria-hidden="true">'+n+'</i>' : '')+esc(text || ' ')+'</span>';
const firstWrittenLines = 400;

export function expandWrittenFile(button, file) {
  const rest = linesOf(file.content).slice(firstWrittenLines);
  button.previousElementSibling.insertAdjacentHTML('beforeend',rest.map((text,i)=>lineHtml(['ad','+ '+text,firstWrittenLines+i+1])).join(''));
  button.remove();
}

export function changesHtml(changes) {
  return changes.map((file,i) => {
    const written = file.kind === 'write';
    let lines;
    const content = written ? linesOf(file.content) : [];
    // A written file is shown whole, every line added.
    if (written) lines = content.slice(0,firstWrittenLines).map((text,n) => ['ad','+ '+text,n+1]);
    else if (file.diff) lines = linesOf(file.diff).map(line => {
      const match = /^([-+ ])\s*(\d+) (.*)$/.exec(line);
      if (!match) return ['ct',line];
      const [,sign,n,text] = match;
      return [sign === '+' ? 'ad' : sign === '-' ? 'rm' : 'ct',sign+' '+text,n];
    });
    else lines = file.edits.flatMap(edit => [...linesOf(edit.oldText).map(text => ['rm','− '+text]), ...linesOf(edit.newText).map(text => ['ad','+ '+text])]);
    const added = lines.filter(([type]) => type === 'ad').length;
    const stats = written ? '+'+content.length : '+'+added+' −'+lines.filter(([type]) => type === 'rm').length;
    const more = content.length > lines.length ? '<button class="more" data-expand-write="'+i+'">展开剩余 '+(content.length-lines.length)+' 行</button>' : '';
    return `<details class="file-change" ${i === 0 ? 'open' : ''}><summary>${icon('back')}<span>${esc(file.path)}</span><small>${stats}</small>${button('data-change-file="'+esc(file.path)+'"','在面板中预览文件','file')}</summary>
      <pre>${lines.map(lineHtml).join('')}</pre>${more}</details>`;
  }).join('');
}
