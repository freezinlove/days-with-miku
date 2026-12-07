// Entries into the work a reply reports: file links she wrote become buttons into the task's result,
// and whatever she did not mention gets one entry so the result can always be opened.
import { escapeHtml as esc } from './markdown.js';
import { fileKind, fileName } from './results.js';

const normalize = path => path.replaceAll('\\','/').replace(/^\.\//,'');
function samePath(left,right,windows) {
  return windows ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export function deliveryContext(store,run) {
  const deliveries = (run?.taskIds || []).flatMap(id => {
    const task = store.task(id);
    if (!task) return [];
    const runId = run.reportedRuns?.[id];
    const reported = store.state.runs.get(runId);
    return [{ task, reported, files:reported?.files || [], used:false,
      cwd:normalize(store.state.sessions.get(task.sessionId)?.cwd || '').replace(/\/$/,''),
      attrs:`data-task="${esc(id)}" data-run="${esc(runId || '')}"` }];
  });
  const renderFile = deliveries.length ? (label,href) => {
    let path = normalize(href);
    try { path = normalize(decodeURIComponent(href)); } catch { /* Literal filename. */ }
    const matches = [];
    for (const delivery of deliveries) {
      const windows = /^(?:[a-z]:|\/\/)/i.test(delivery.cwd);
      for (const file of delivery.files) {
        const relative = normalize(file);
        if (samePath(relative,path,windows) || samePath(delivery.cwd+'/'+relative,path,windows)) matches.push({delivery,file});
      }
    }
    if (matches.length !== 1) return;
    const {delivery,file} = matches[0];
    delivery.used = true;
    return `<button class="delivery" ${delivery.attrs} data-file="${esc(file)}">${esc(label || fileName(file))}</button>`;
  } : undefined;
  return {
    renderFile,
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
