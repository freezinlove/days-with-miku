// Entries into the work a reply reports: file links she wrote become buttons into the task's result,
// and whatever she did not mention gets one entry so the result can always be opened.
import { escapeHtml as esc } from './markdown.js';
import { fileKind, fileName } from './results.js';

const normalize = path => path.replaceAll('\\','/').replace(/^\.\//,'');
function samePath(left,right,windows) {
  return windows ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export function deliveryContext(store,run,missing) {
  const deliveries = (run?.taskIds || []).flatMap(id => {
    const task = store.task(id);
    if (!task) return [];
    const runId = run.reportedRuns?.[id];
    const reported = store.state.runs.get(runId);
    return [{ task, reported, files:reported?.files || [], used:false,
      cwd:normalize(store.state.sessions.get(task.sessionId)?.cwd || '').replace(/\/$/,''),
      attrs:`data-task="${esc(id)}" data-run="${esc(runId || '')}"` }];
  });
  // Only repair relative references backed by this turn. Never guess from a basename
  // when the user supplied a different parent directory.
  const candidates = [...(run?.writtenFiles || []), ...deliveries.flatMap(d =>
    d.files.map(file => d.cwd + '/' + file))].map(normalize);
  function resolveFile(relative, fallback) {
    const path = normalize(relative);
    if (!path || /^(?:\/|[a-z][\w+.-]*:|#)/i.test(path) || path.split('/').includes('..')) return fallback;
    const matches = new Map();
    for (const file of candidates) {
      const windows = /^(?:[a-z]:|\/\/)/i.test(file);
      if (samePath(file, normalize(fallback), windows)) return fallback;
      if (samePath(file.slice(-path.length - 1), '/' + path, windows)) {
        matches.set(windows ? file.toLowerCase() : file, file);
      }
    }
    if (matches.size !== 1) return fallback;
    const absent = missing ? missing(fallback) : true;
    if (absent === undefined) return null;
    return absent ? matches.values().next().value : fallback;
  }
  const deliveryFile = href => {
    const path = normalize(href);
    const matches = [];
    for (const delivery of deliveries) {
      const windows = /^(?:[a-z]:|\/\/)/i.test(delivery.cwd);
      for (const file of delivery.files) {
        const relative = normalize(file);
        if (samePath(delivery.cwd+'/'+relative,path,windows)) matches.push({delivery,file});
      }
    }
    if (matches.length !== 1) return;
    const {delivery,file} = matches[0];
    delivery.used = true;
    return { attrs: `${delivery.attrs} data-file="${esc(file)}"`, file };
  };
  const renderFile = deliveries.length ? (label,href) => {
    const match = deliveryFile(href);
    if (match) return `<button class="delivery" ${match.attrs}>${esc(label || fileName(match.file))}</button>`;
  } : undefined;
  return {
    renderFile, deliveryFile, resolveFile,
    // Resolve a notice-local number, never a model-supplied task or run ID.
    result(number) {
      if (run.source!=='notification' || run.status!=='returned' || run.sessionId!==store.state.companionId) return;
      const id=run.taskIds?.[number-1];
      const delivery=deliveries.find(d=>d.task.id===id);
      const result=delivery?.reported;
      if (!result || result.sessionId!==delivery.task.sessionId || delivery.task.parentSessionId!==run.sessionId ||
          store.state.sessions.get(result.sessionId)?.role!=='worker' ||
          result.status!=='returned' || !result.result?.trim() || delivery.files.length || result.changedFiles) return;
      delivery.used=true;
      return delivery.attrs;
    },
    /** The first image a reported task produced, for a card's preview. */
    image() {
      for (const {task,reported,files} of deliveries) {
        const file = files.find(file => fileKind(file) === 'image');
        if (file) return { taskId:task.id, runId:reported?.id, file };
      }
    },
    /** Entries for reported work the reply never linked; call after rendering every part. */
    entries() {
      return deliveries.flatMap(({task,reported,files,attrs,used}) => {
        if (used) return [];
        let label, target = '';
        if (files.length > 1) { label = '查看全部 '+files.length+' 个文件'; target = 'data-list-files'; }
        else if (files.length) { label = fileName(files[0]); target = 'data-file="'+esc(files[0])+'"'; }
        else if (reported?.changedFiles) { label = '查看文件改动'; target = 'data-changes'; }
        else if (reported?.status !== 'returned') label = '查看 '+task.title;
        else return [];
        return `<button class="delivery delivery-entry" ${attrs} ${target}>${esc(label)}</button>`;
      }).join('');
    },
  };
}
