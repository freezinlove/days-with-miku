import { escapeHtml as esc } from './markdown.js';
import { icon } from './panel.js';
import { fileName, fileKind } from './results.js';

const paste = /^miku-paste-[\da-f-]+\.png$/i;
const label = item => item.label || (paste.test(fileName(item.file)) ? '粘贴的图片.png' : fileName(item.file));
export const photo = item => !item.directory && !item.notes && fileKind(item.file) === 'image' && !/\.svg$/i.test(item.file);
const directoryItem = file => ({file,directory:true,label:file.replace(/[\\/]+$/,'').split(/[\\/]/).pop() || file});
const noteText = n => (n.sel ? '[' + n.sel + '] ' : '') + (n.text || '见截图');

// The final attachment of each annotation group is its numbered screenshot.
// Old clients only sent flat notes and temporary miku-annotation-*.png files.
export function messageAttachments(run, index = 0) {
  const message = run.taskMessages?.[index];
  const paths = (index ? run.directiveAttachments?.[index - 1] : run.attachments) ?? message?.attachments ?? [];
  const items = [...(run.folderRefs?.[index] ?? []).map(directoryItem), ...paths.map(file => ({ file }))];
  const notes = message?.notes;
  if (!notes?.length) return items;
  const groups = message.annotationGroups;
  let offset = 0;
  items.forEach((item, i) => {
    const group = groups?.[i - (items.length - groups.length)];
    const shot = fileName(item.file);
    const marker = '（截图 ' + shot + '）';
    let lines, file;
    if (group) {
      file = group.file;
      lines = notes.slice(offset, offset + group.count);
      offset += group.count;
    } else if (!groups && /^miku-annotation-\d+\.png$/.test(shot)) {
      lines = notes.filter(note => note.includes(marker));
      if (lines.length) file = lines[0].split(marker)[0];
      else if (message.file && i === items.length - 1) { file = message.file; lines = notes; }
    }
    if (!file || !lines.length) return;
    item.label = fileName(file);
    item.notes = lines.map(line => {
      const prefix = file + (line.startsWith(file + marker) ? marker : '');
      return line.startsWith(prefix) ? line.slice(prefix.length).replace(/^[ ：]/,'') || '见截图' : line;
    });
  });
  return items;
}

export function draftAttachments(files, groups) {
  return [...files.map(({path,directory}) => directory ? directoryItem(path) : {file:path}), ...groups.map(group => ({
    file:group.shot || group.draft.shot, label:fileName(group.file), notes:group.notes.map(noteText),
  }))];
}

function typeIcon(name) {
  const ext = /\.([a-z\d]{1,5})$/i.exec(name)?.[1];
  return '<span class="attachment-type">' + (ext ? esc(ext.toUpperCase()) : icon('file')) + '</span>';
}
function tile(item, index, draft) {
  const name = label(item), picture = photo(item), note = item.notes;
  if (item.directory) return '<button class="attachment document folder" data-attachment="'+index+'" title="'+esc(item.file)+
    '" aria-label="打开文件夹 '+esc(name)+'"><span class="attachment-type">'+icon('folder')+'</span>'+
    '<span class="attachment-copy"><b><span>'+esc(name)+'</span></b><small>文件夹</small></span>'+
    (draft ? '' : icon('ext'))+'</button>';
  const thumb = picture || note ? '<span class="attachment-thumb">' + icon('image') + '</span>' : typeIcon(name);
  const title = name + (note ? ' · ' + note.length + ' 条批注' : '');
  const heading = '<b><span>' + esc(name) + '</span>' + (note ? '<em>' + note.length + ' 条批注</em>' : '') + '</b>';
  const description = '<span class="attachment-copy">' + heading + '<small>' +
    (note ? esc(note[0]) : picture ? '' : '文件') + '</small></span>';
  return '<button class="attachment ' + (note ? 'marks' : picture ? 'photo' : 'document') +
    '" data-attachment="' + index + '" aria-label="预览 ' + esc(title) + '" title="' + esc(title) + '">' +
    thumb + description +
    (!draft && !picture ? icon('back') : '') + '</button>';
}

export function attachmentHtml(items, draft = false) {
  if (!items.length) return '';
  if (draft) return '<div class="attachment-strip">' + items.map((item,i) =>
    '<div class="attachment-slot">' + tile(item,i,true) +
    '<button class="remove-attachment" data-remove-attachment="' + i + '" aria-label="移除 ' +
    esc(label(item)) + (item.notes ? ' 的批注' : '') + '">' + icon('x') + '</button></div>').join('') + '</div>';
  const photos = items.filter(photo), rows = items.filter(item => !photo(item));
  // Keep the first hidden photo as the destination even when documents are interleaved.
  const more = count => {
    const extra = photos.length - count;
    return `<button class="attachment-extra" data-attachment="${items.indexOf(photos[count])}"
      aria-label="查看其余 ${extra} 张图片，从第 ${count+1} 张开始" title="查看其余 ${extra} 张图片">+${extra}</button>`;
  };
  const grid = photos.length ? '<div class="attachment-grid">' +
    photos.slice(0,4).map(item => tile(item,items.indexOf(item),false)).join('') + (photos.length > 4 ? more(4) + more(3) : '') + '</div>' : '';
  const files = rows.map(item => tile(item,items.indexOf(item),false));
  return grid + files.slice(0,2).join('') + (files.length > 2 ?
    '<details class="attachment-rest"><summary>其余 ' + (files.length - 2) + ' 个文件</summary>' + files.slice(2).join('') + '</details>' : '');
}

function sizeText(bytes) {
  return bytes < 1024 ? bytes + ' B' : bytes < 1024 ** 2 ? Math.ceil(bytes/1024) + ' KB' :
    (bytes/1024 ** 2).toFixed(1) + ' MB';
}

export function attachmentViews(desktop, open, warn) {
  const groups = new WeakMap();
  const observer = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      const item = groups.get(target)?.[Number(target.dataset.attachment)];
      if (item) void fill(target, item);
    }
  });
  async function fill(button, item) {
    const file = await item.file;
    if (!button.isConnected) return;
    const info = file && await desktop.files.info(file).catch(() => null);
    if (!button.isConnected) return;
    const thumb = button.querySelector('.attachment-thumb');
    if (thumb && info?.thumbnail) {
      const img = new Image();
      img.alt = '';
      img.src = info.thumbnail;
      thumb.replaceChildren(img);
    } else if (button.classList.contains('photo')) button.classList.add('fallback');
    const detail = button.querySelector('small');
    if (!file || info?.missing) {
      button.classList.add('missing');
      detail.textContent = item.notes ? '截图已失效，查看批注文字' : '原文件已找不到';
      button.title += ' · ' + detail.textContent;
      button.setAttribute('aria-label',button.title);
    } else if (!item.notes && info?.size !== undefined) detail.textContent = sizeText(info.size);
  }
  return {
    bind(root, items) {
      for (const button of root.querySelectorAll('[data-attachment]')) {
        groups.set(button, items);
        if (!button.classList.contains('attachment-extra') && !button.classList.contains('folder')) observer.observe(button);
      }
    },
    clear(root) {
      for (const button of root.querySelectorAll('[data-attachment]')) observer.unobserve(button);
    },
    async show(button) {
      const items = groups.get(button), item = items[Number(button.dataset.attachment)];
      if (item.directory) return desktop.files.openFolder(item.file).catch(()=>warn('文件夹已移动或不可用。'));
      const files = items.filter(entry => !entry.directory);
      const tabs = await Promise.all(files.map(async item => ({
        file:await item.file, label:label(item), notes:item.notes, source:item.source, position:{},
      })));
      if (!button.isConnected) return;
      const selected = tabs[files.indexOf(item)];
      if (!selected.file) return warn('批注截图暂不可用，请重新打开成果。');
      open({tabs:tabs.filter(tab=>tab.file), selected, opener:button});
    },
  };
}
