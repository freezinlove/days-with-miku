import { escapeHtml as esc, markdown } from './markdown.js';
import { fileName } from './results.js';

const normalize = path => path.replaceAll('\\','/').replace(/^\.\//,'');
function samePath(left,right,windows) {
  return windows ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export function deliveryReply(store,run,text) {
  const deliveries = (run.taskIds || []).flatMap(id => {
    const task = store.task(id);
    if (!task) return [];
    const runId = run.reportedRuns?.[id];
    const reported = store.state.runs.get(runId);
    return [{ task, reported, files:reported?.files || [], used:false,
      cwd:normalize(store.state.sessions.get(task.sessionId)?.cwd || '').replace(/\/$/,''),
      attrs:`data-task="${esc(id)}" data-run="${esc(runId || '')}"` }];
  });
  if (!deliveries.length) return markdown(text);
  const renderFile = (label,href) => {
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
    const attrs = delivery.attrs+' data-file="'+esc(file)+'"';
    return `<button class="delivery" ${attrs}>${esc(label || fileName(file))}</button>`;
  };
  const content = markdown(text,renderFile).replace(
    /<\/button>(?:<br>|<\/p><p>|[ \t]*)(?=<button class="delivery")/g, '</button> · ');
  const entries = deliveries.flatMap(({task,reported,files,attrs,used}) => {
    if (used) return [];
    let label, target = '';
    if (files.length > 1) { label = '查看全部 '+files.length+' 个文件'; target = 'data-list-files'; }
    else if (files.length) { label = fileName(files[0]); target = 'data-file="'+esc(files[0])+'"'; }
    else if (reported?.changedFiles) { label = '查看文件改动'; target = 'data-changes'; }
    else if (reported?.status !== 'returned') label = '查看 '+task.title;
    else return [];
    return `<button class="delivery delivery-entry" ${attrs} ${target}>${esc(label)}</button>`;
  });
  return content + entries.join('');
}
