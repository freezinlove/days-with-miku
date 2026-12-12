// Ways of working (Skill improvements): the list of her proposed changes, then one change with
// her reason, where it came from and the whole file with the changed lines marked.
import { escapeHtml as esc, markdown } from './markdown.js';
import { header, icon, rerender } from './panel.js';
import { linesOf, lineHtml } from './result-tabs.js';

const date = iso => { const d = new Date(iso); return d.toDateString() === new Date().toDateString() ? '今天' : `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`; };
const groups = [['pending', '等你确认'], ['unfinished', '没做完'], ['applied', '在用的'], ['rejected', '先不用的'], ['reverted', '已恢复原样']];
const groupOf = status => status === 'applying' || status === 'reverting' ? 'unfinished' : status;
const live = event => event.type === 'skills' || event.type === 'snapshot';
const firstLine = text => String(text || '').split(/\r?\n/).find(Boolean) || '';
// A candidate names one skill, or several joined by ", ".
const namesOf = candidate => String(candidate.name || '').split(', ').filter(Boolean);
const byName = skills => new Map((skills || []).map(skill => [skill.name, skill]));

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
      let closed = false, saving = false, loadId = 0, approval, archiveOpen = false;
      el.innerHTML = header({ title: '做法' }) + `<div class="wb"><div data-review></div>
        <div class="skill-settings" hidden><label><span>她整理的做法先给我确认</span><input type="checkbox" role="switch" class="toggle"></label>
        <div class="bad" role="status"></div></div>
        <div data-skill-list><div class="empty">正在读取…</div></div><div data-archived></div></div>`;
      const archivedList = el.querySelector('[data-archived]');
      const review = el.querySelector('[data-review]'), list = el.querySelector('[data-skill-list]');
      const settings = el.querySelector('.skill-settings'), checkbox = settings.querySelector('input');
      const errorLine = settings.querySelector('.bad');
      function showApproval(value) {
        approval = checkbox.checked = value;
        settings.hidden = false;
      }
      async function load() {
        const id = ++loadId;
        try {
          const { candidates, reviews = [], writeApproval, skills = [] } = await api('/skills');
          if (closed || id !== loadId) return;
          const library = byName(skills), archived = skills.filter(skill => skill.archivedAt);
          // In use, the right side says when the skill was last used rather than when it was written.
          const when = c => {
            const known = c.status === 'applied' && namesOf(c).map(name => library.get(name)).filter(Boolean);
            if (!known?.length) return date(c.createdAt);
            const used = known.map(skill => skill.usedAt).filter(Boolean).sort().at(-1);
            return used ? (date(used) === '今天' ? '今天用过' : `${date(used)} 用过`) : '还没用过';
          };
          const row = c => `<button class="li ${c.status === 'pending' ? '' : 'done'}" data-skill="${esc(c.id)}">${c.status === 'pending' ? '<span class="si wait"></span>' : `<span class="si">${icon('book')}</span>`}<div><div class="nm">${esc(c.title || c.name)}</div><div class="mt">${esc(c.summary || c.reason)}</div></div><span class="rt">${when(c)}</span></button>`;
          // An archived skill is listed once, under 已归档, not as an in-use change.
          const shelved = c => namesOf(c).length > 0 && namesOf(c).every(name => library.get(name)?.archivedAt);
          const body = groups.map(([group, label]) => {
            const list = candidates.filter(c => groupOf(c.status) === group && !(group === 'applied' && shelved(c)));
            return list.length ? `<div class="gh"><span>${label}</span><span>${list.length}</span></div>${list.map(row).join('')}` : '';
          }).join('');
          rerender(el, () => {
            review.innerHTML = reviewLine(reviews[0]);
            if (!saving) showApproval(writeApproval);
            list.innerHTML = body || (archived.length ? '' : '<div class="empty">她还没有整理出新的做法</div>');
            archivedList.innerHTML = archived.length ? `<button class="gh fold" data-fold aria-expanded="${archiveOpen}" aria-controls="skill-archive"><span>${icon('back')}已归档</span><span>${archived.length}</span></button>
              <div id="skill-archive" ${archiveOpen ? '' : 'hidden'}>${archived.map(skill => `<div class="li done arch"><span class="si">${icon('book')}</span>
                <div><div class="nm">${esc(skill.name)}</div><div class="mt">${esc(skill.description || '')}</div></div>
                <span class="rt"><button class="b2" data-restore="${esc(skill.name)}" title="${esc(`${date(skill.archivedAt)} 归档${skill.usedAt ? '，' + date(skill.usedAt) + ' 最后用过' : ''}`)}">恢复</button></span></div>`).join('')}
                <p class="bad" data-archive-error role="status"></p></div>` : '';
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
      async function restore(button) {
        const error = archivedList.querySelector('[data-archive-error]');
        button.disabled = true; error.textContent = '';
        try {
          await api(`/skills/library/${encodeURIComponent(button.dataset.restore)}/restore`, {});
          if (!closed) void load();
        } catch (failure) {
          if (closed) return;
          button.disabled = false; error.textContent = failure.message;
        }
      }
      el.onclick = event => {
        const fold = event.target.closest('[data-fold]');
        if (fold) {
          archiveOpen = !archiveOpen;
          fold.setAttribute('aria-expanded', String(archiveOpen));
          archivedList.querySelector('#skill-archive').hidden = !archiveOpen;
          return;
        }
        const restoring = event.target.closest('[data-restore]');
        if (restoring) return void restore(restoring);
        const row = event.target.closest('[data-skill]'); if (row) nav.open('skill', { id: row.dataset.skill });
      };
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
  applying: ['<button class="b1" data-do="approve">继续启用</button>', '上次启用没有做完，继续会把剩下的文件改好。'],
  reverting: ['<button class="b1" data-do="undo">继续恢复</button>', '上次恢复没有做完，继续会把剩下的文件改回去。'],
};

export function skillPanel({ api, store, onChanged, onOpenTask }) {
  return {
    child: true,
    render(el, { id }, nav) {
      let closed = false, busy = false, pinning = false;
      el.innerHTML = header({ title: '做法', back: true }) + '<div class="wb"><div class="empty">正在读取…</div></div>';
      async function load() {
        try {
          const [c, { skills = [] }] = await Promise.all([api(`/skills/${encodeURIComponent(id)}/diff`), api('/skills')]);
          if (closed || busy || pinning) return;
          // Only skills she may archive on her own get a pin; the rest are never archived.
          const library = byName(skills);
          const pins = c.status === 'applied' ? namesOf(c).map(name => library.get(name)).filter(skill => skill?.managed && !skill.archivedAt) : [];
          const pinHtml = pins.map(skill => `<label class="skill-pin"><input type="checkbox" data-pin="${esc(skill.name)}" ${skill.pinned ? 'checked' : ''}>固定${pins.length > 1 ? `「${esc(skill.name)}」` : ''}，不自动归档</label>`).join('')
            + (pins.length ? '<p class="bad" data-pin-error role="status"></p>' : '');
          const files = parseDiff(c.diff || '');
          // A new way of working reads as the document it is; only changes to existing ones show a diff.
          const created = files.length > 0 && files.every(file => file.added);
          const main = created ? files.find(file => /(^|[\\/])SKILL\.md$/i.test(file.name)) : undefined;
          const doc = main && markdown(main.lines.map(line => line[1].slice(2)).join('\n').replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '').trim());
          const [buttons, explain] = footFor[c.status] || [];
          // Undoing a new skill deletes it. For an edit, undo restores the previous files.
          const label = created ? '删除这个做法' : '撤销这次改动';
          const right = c.status === 'applied' ? `<button class="ib${created ? ' danger' : ''}" data-do="undo"
            ${created ? `data-confirm="删除做法「${esc(c.title || c.name)}」？"` : ''} aria-label="${label}" title="${label}">${icon(created ? 'trash' : 'undo')}</button>` : '';
          const sources = (c.sources || []).map(s => `<button class="link" data-source-task="${esc(s.sessionId)}">「${esc(s.title || '一项任务')}」</button>`).join('、');
          rerender(el, () => { el.innerHTML = header({ title: c.title || c.name, back: true, right, sub: c.title && c.title !== c.name ? esc(c.name) : '' }) + `
            ${right ? '<div class="pad bad" data-note role="alert" hidden></div>' : ''}
            <div class="wb"><div class="pad skill-detail">
            ${created ? `<p class="from">新建的做法${sources ? ' · 来自 ' + sources : ''}</p>` : ''}
            <div class="why"><small>她的理由</small><p class="note-her">${esc(c.rationale || c.reason)}</p></div>
            ${sources && !created ? `<p class="from">来自 ${sources}</p>` : ''}
            ${pinHtml}
            ${files.length > 1 ? `<p class="from">改动 ${files.length} 个文件：${esc(files.map(fileLabel).join('、'))}</p>` : ''}
            ${c.checks?.length ? `<div class="checks"><small>检查</small>${c.checks.map(text => `<p class="from">${esc(shortPath(text))}</p>`).join('')}</div>` : ''}
            ${c.conflicts?.length ? `<p class="bad">文件在这之后被改过。下面先是当前内容与候选依据的差别，确认前请先看看。</p>${filesHtml(parseDiff(c.conflicts.join('\n')))}` : ''}
            ${doc ? `<article class="doc md res-body">${doc}</article>${filesHtml(files.filter(file => file !== main))}` : filesHtml(files)}
            </div></div>${buttons ? `<div class="wf">${buttons}<small data-note role="status">${esc(explain)}</small></div>` : ''}`; });
        } catch (error) { if (!closed) el.querySelector('.wb').innerHTML = `<div class="empty">${esc(error.message)}</div>`; }
      }
      el.onchange = async event => {
        const box = event.target.closest('[data-pin]');
        if (!box) return;
        const error = el.querySelector('[data-pin-error]');
        pinning = box.disabled = true; error.textContent = '';
        try { await api(`/skills/library/${encodeURIComponent(box.dataset.pin)}/pin`, { pinned: box.checked }); }
        catch (failure) { if (!closed) { box.checked = !box.checked; error.textContent = failure.message; } }
        finally { pinning = box.disabled = false; }
      };
      el.onclick = async event => {
        const source = event.target.closest('[data-source-task]');
        if (source) return onOpenTask(source.dataset.sourceTask);
        const button = event.target.closest('[data-do]');
        const action = button?.dataset.do;
        if (!action || busy) return;
        if (button.dataset.confirm && !window.confirm(button.dataset.confirm)) return;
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
          note.textContent = error.message; note.classList.add('bad'); note.hidden = false;
        }
      };
      const unsubscribe = store.subscribe((_state, events = []) => { if (events.some(live)) void load(); });
      void load();
      return () => { closed = true; unsubscribe(); el.onclick = null; el.onchange = null; };
    },
  };
}
