// Disposable display data only; durable history and model inputs live elsewhere.
export interface RunPreview {
  runId: string;
  text: string;
  after?: number;
  progress?: string;
  stepSeq?: number;
  tool?: string;
  toolDetail?: string;
  toolOutput?: string;
  outputName?: string;
  toolError?: boolean;
  activity?: string;
  truncated?: boolean;
  /** The text so far is complete: the model has gone on to a tool call. */
  textDone?: boolean;
}

// Both the backend snapshot and client cache use this pure projection.
export function updateRunPreview(current: RunPreview | undefined, event: {
  type: string; runId?: string; progress?: string; seq?: number; text?: string; name?: string; detail?: string; isError?: boolean; after?: number;
}): RunPreview | undefined {
  if (!event.runId || !['text', 'text-end', 'next-reply', 'tool-start', 'tool-update', 'tool-end', 'status'].includes(event.type)) return current;
  const preview: RunPreview = current ? { ...current } : { runId: event.runId, text: '' };
  if (event.type === 'next-reply') {
    preview.text = ''; delete preview.after; delete preview.truncated; delete preview.textDone;
  } else if (event.type === 'text-end') preview.textDone = true;
  else if (event.type === 'text') {
    delete preview.textDone;
    if (event.after !== undefined) preview.after = event.after;
    preview.text += event.text ?? '';
    if (preview.text.length > 64000) { preview.text = preview.text.slice(-64000); preview.truncated = true; }
  } else if (event.type === 'status') preview.activity = event.text;
  else {
    preview.outputName = event.name;
    if (event.type === 'tool-start') {
      // Once a run has a caption, only another caption changes its display priority.
      if (event.progress || !preview.progress) {
        preview.progress = event.progress;
        preview.stepSeq = event.seq;
      }
      preview.tool = event.name; preview.toolDetail = event.detail; preview.toolOutput = ''; preview.toolError = false;
    } else {
      preview.toolOutput = event.text; preview.toolError = event.isError;
      if (event.type === 'tool-end' && preview.tool === event.name) preview.tool = undefined;
    }
  }
  return preview;
}
