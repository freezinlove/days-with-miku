import { basename } from 'node:path';
import { imageFile } from '../images.js';
import type { RunRecord } from './types.js';

export type ChatPicture = {file:string;label:string};
export function chatPictures(run: RunRecord) {
  const rows:{messageId:string; text:string; sender:string; images:ChatPicture[]}[]=[];
  function add(key:string,text:string,sender:string,images:ChatPicture[]) {
    if (images.length) rows.push({messageId:run.id+':'+key,text,sender,images});
  }
  // The desktop also displays canceled queue entries. They must never
  // become input to either image search or direct lookup by message ID.
  if (!run.startedAt || !['returned','failed','stopped','interrupted'].includes(run.status) || run.source==='review') return rows;
  const initial = run.source==='user';
  const received = run.receivedInputs ?? (run.status==='returned' ? Infinity : 0);
  for(const [i,text] of [run.input,...run.directives].entries()) {
      if ((!i && !initial) || (i>0 && i<=(run.mergedDirectives ?? 0))) continue;
      const ordinal=i===0 ? 1 : Number(initial)+i-(run.mergedDirectives ?? 0);
      if (ordinal>received) continue;
      const message=run.taskMessages?.[i];
      const paths=(i ? run.directiveAttachments?.[i-1] : run.attachments) ?? message?.attachments ?? [];
      const images=paths.filter(file=>imageFile.test(file))
        .map(file=>({file,label:basename(file)}));
      add('u'+i,message?.text || text,'用户',images);
  }
  if (run.status==='returned' && run.sharedPictures?.length)
    add('reply',run.result ?? '','我',run.sharedPictures);
  return rows;
}

export function imageIndices(input:Record<string,unknown>) {
  const indices=input.imageIndices ?? [input.imageIndex];
  if ((input.imageIndices!==undefined && input.imageIndex!==undefined) ||
      !Array.isArray(indices) || !indices.length || indices.some(n=>!Number.isSafeInteger(n) || n<1))
    throw Error('请指定从 1 开始的图片序号。');
  return [...new Set<number>(indices)];
}
