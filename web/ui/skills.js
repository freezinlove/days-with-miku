// Ways of working (Skill improvements): the list of her proposed changes, then one change with
// her reason, where it came from and the whole file with the changed lines marked.
import { escapeHtml as esc } from './markdown.js';
import { header, icon, rerender } from './panel.js';
import { linesOf, lineHtml } from './result-tabs.js';

const date = iso => { const d = new Date(iso); return d.toDateString() === new Date().toDateString() ? '今天' : `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`; };
const groups = [['pending', '等你确认'], ['unfinished', '没做完'], ['applied', '在用的'], ['rejected', '先不用的'], ['reverted', '已恢复原样']];
const groupOf = status => status === 'applying' || status === 'reverting' ? 'unfinished' : status;
const live = event => event.type === 'skills' || event.type === 'snapshot';
const firstLine = text => String(text || '').split(/\r?\n/).find(Boolean) || '';

// One line about her latest review, so a review that found nothing or failed is not silent.
function reviewLine(review) {
  if (!review) return '';
  const title = `「${review.title || '一项任务'}」`;
  const text = review.status === 'queued' || review.status === 'running' || review.status === 'steered' ? `她正在复盘${title}…`
    : review.status === 'returned' ? `最近一次复盘${title}：${firstLine(review.result) || '没有需要改的做法'}`
    : `最近一次复盘${title}没有完成${review.error ? '：' + firstLine(review.error) : ''}`;
  return `<p class="from review-line" title="${esc([review.result, review.error].filter(Boolean).join('\n'))}">${esc(text)}</p>`;
}

export function skillsPanel({ api, store }) {
  return {
    render(el, _params, nav) {
      let closed = false, saving = false, loadId = 0, approval;
      el.innerHTML = header({ title: '做法' }) + `<div class="wb"><div data-review></div>
        <div class="skill-settings" hidden><label><input type="checkbox" aria-describedby="skill-approval-note">她整理的做法先给我确认</label>
        <div id="skill-approval-note" class="from"></div><div class="bad" role="status"></div></div>
        <div data-skill-list><div class="empty">正在读取…</div></div></div>`;
      const review = el.querySelector('[data-review]'), list = el.querySelector('[data-skill-list]');
      const settings = el.querySelector('.skill-settings'), checkbox = settings.querySelector('input');
      const note = settings.querySelector('.from'), errorLine = settings.querySelector('.bad');
      function showApproval(value) {
        approval = checkbox.checked = value;
        note.textContent = value ? '打开时，她整理的做法要你确认后才生效。' : '关闭时，她整理的做法会直接生效，随时可以恢复原来的。';
        settings.hidden = false;
      }
      async function load() {
        const id = ++loadId;
        try {
          const { candidates, reviews = [], writeApproval } = await api('/skills');
          if (closed || id !== loadId) return;
          const row = c => `<button class="li ${c.status === 'pending' ? '' : 'done'}" data-skill="${esc(c.id)}">${c.status === 'pending' ? '<span class="si wait"></span>' : `<span class="si">${icon('book')}</span>`}<div><div class="nm">${esc(c.title || c.name)}</div><div class="mt">${esc(c.summary || c.reason)}</div></div><span class="rt">${date(c.createdAt)}</span></button>`;
          const body = groups.map(([group, label]) => {
            const list = candidates.filter(c => groupOf(c.status) === group);
            return list.length ? `<div class="gh"><span>${label}</span><span>${list.length}</span></div>${list.map(row).join('')}` : '';
          }).join('');
          rerender(el, () => {
            review.innerHTML = reviewLine(reviews[0]);
            if (!saving) showApproval(writeApproval);
            list.innerHTML = body || '<div class="empty">她还没有整理出新的做法</div>';
          });
        } catch (error) { if (!closed && id === loadId) list.innerHTML = `<div class="empty">${esc(error.message)}</div>`; }
      }
      checkbox.onchange = async () => {
        const previous = approval;
        saving = checkbox.disabled = true;
        errorLine.textContent = '';
        try {
          const { writeApproval } = await api('/skills/settings', { writeApproval: checkbox.checked });
          if (closed) return;
          showApproval(writeApproval);
          void load();
        } catch (error) {
          if (closed) return;
          showApproval(previous);
          errorLine.textContent = error.message;
        } finally { saving = checkbox.disabled = false; }
      };
      el.onclick = event => { const row = event.target.closest('[data-skill]'); if (row) nav.open('skill', { id: row.dataset.skill }); };
      const unsubscribe = store.subscribe((_state, events = []) => { if (events.some(live)) void load(); });
      void load();
      return () => { closed = true; unsubscribe(); el.onclick = null; };
    },
  };
}

// A unified diff with full context becomes each file in full, changed lines marked.
function parseDiff(diff) {
  const files = [];
  let file, oldFile = '', inHunk = false, oldLine = 0, newLine = 0;
  for (const line of linesOf(diff)) {
    if (line.startsWith('Index:') || /^={3,}$/.test(line)) { inHunk = false; continue; }
    if (!inHunk && line.startsWith('--- ')) { oldFile = line.slice(4).split('\t')[0]; continue; }
    if (!inHunk && line.startsWith('+++ ')) {
      const name = line.slice(4).split('\t')[0];
      file = { name: name === '/dev/null' ? oldFile : name, gone: name === '/dev/null', added: oldFile === '/dev/null', lines: [] };
      files.push(file);
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) { inHunk = true; oldLine = +hunk[1]; newLine = +hunk[2]; continue; }
    if (!inHunk || !file || line.startsWith('\\')) continue;
    if (line.startsWith('+')) file.lines.push(['ad', '+ ' + line.slice(1), newLine++]);
    else if (line.startsWith('-')) file.lines.push(['rm', '− ' + line.slice(1), oldLine++]);
    else { file.lines.push(['ct', '  ' + line.slice(1), newLine++]); oldLine++; }
  }
  return files;
}
// Candidates only change files under pi/skills; show the part after it, keep the full path as a tooltip.
const shortPath = name => name.replace(/^.*?[\\/]pi[\\/]skills[\\/]/, '');
const fileLabel = ({ name, gone, added }) => shortPath(name) + (added ? ' · 新文件' : gone ? ' · 删除' : '');
function filesHtml(files) {
  return files.map(file => `<div class="sk-file"><strong title="${esc(file.name)}"><bdi>${esc(fileLabel(file))}</bdi></strong>
    <pre class="wrap">${file.lines.map(lineHtml).join('')}</pre></div>`).join('');
}

const footFor = {
  pending: ['<button class="b1" data-do="approve">用这个</button><button class="b2" data-do="reject">先不用</button>', '先不用：不改文件，记在「先不用的」里。'],
  applied: ['<button class="b2" data-do="undo">恢复原来的</button>', '恢复原来的：把文件改回这次修改之前。'],
  applying: ['<button class="b1" data-do="approve">继续启用</button>', '上次启用没有做完，继续会把剩下的文件改好。'],
  reverting: ['<button class="b1" data-do="undo">继续恢复</button>', '上次恢复没有做完，继续会把剩下的文件改回去。'],
};

export function skillPanel({ api, store, onChanged, onOpenTask }) {
  return {
    child: true,
    render(el, { id }, nav) {
      let closed = false, busy = false;
      el.innerHTML = header({ title: '做法', back: true }) + '<div class="wb"><div class="empty">正在读取…</div></div>';
      async function load() {
        try {
          const c = await api(`/skills/${encodeURIComponent(id)}/diff`);
          if (closed || busy) return;
          const [buttons, explain] = footFor[c.status] || [];
          const files = parseDiff(c.diff || '');
          const sources = (c.sources || []).map(s => `<button class="link" data-source-task="${esc(s.sessionId)}">「${esc(s.title || '一项任务')}」</button>`).join('、');
          rerender(el, () => { el.innerHTML = header({ title: c.title || c.name, back: true, sub: c.title && c.title !== c.name ? esc(c.name) : '' }) + `<div class="wb"><div class="pad skill-detail">
            <div class="why"><small>她的理由</small><p class="note-her">${esc(c.rationale || c.reason)}</p></div>
            ${sources ? `<p class="from">来自 ${sources}</p>` : ''}
            ${files.length > 1 ? `<p class="from">改动 ${files.length} 个文件：${esc(files.map(fileLabel).join('、'))}</p>` : ''}
            ${c.checks?.length ? `<div class="checks"><small>检查</small>${c.checks.map(text => `<p class="from">${esc(shortPath(text))}</p>`).join('')}</div>` : ''}
            ${c.conflicts?.length ? `<p class="bad">文件在这之后被改过。下面先是当前内容与候选依据的差别，确认前请先看看。</p>${filesHtml(parseDiff(c.conflicts.join('\n')))}` : ''}
            ${filesHtml(files)}
            </div></div>${buttons ? `<div class="wf">${buttons}<small data-note role="status">${esc(explain)}</small></div>` : ''}`; });
        } catch (error) { if (!closed) el.querySelector('.wb').innerHTML = `<div class="empty">${esc(error.message)}</div>`; }
      }
      el.onclick = async event => {
        const source = event.target.closest('[data-source-task]');
        if (source) return onOpenTask(source.dataset.sourceTask);
        const action = event.target.closest('[data-do]')?.dataset.do;
        if (!action || busy) return;
        busy = true;
        el.querySelectorAll('[data-do]').forEach(button => { button.disabled = true; });
        try {
          await api(`/skills/${encodeURIComponent(id)}/${action}`, {});
          if (closed) return;
          onChanged(); nav.back();
        } catch (error) {
          if (closed) return;
          busy = false;
          el.querySelectorAll('[data-do]').forEach(button => { button.disabled = false; });
          const note = el.querySelector('[data-note]');
          note.textContent = error.message; note.classList.add('bad');
        }
      };
      const unsubscribe = store.subscribe((_state, events = []) => { if (events.some(live)) void load(); });
      void load();
      return () => { closed = true; unsubscribe(); el.onclick = null; };
    },
  };
}
