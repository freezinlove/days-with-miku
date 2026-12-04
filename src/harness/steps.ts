// Presentation of a session's tool use: one line per call, and the files that write/edit touched.
// Display truncation here never reaches model inputs.

export interface ToolStep { tool: string; detail: string; isError?: boolean; output?: string; }
export interface FileChange { path: string; kind: 'write' | 'edit'; edits?: { oldText: string; newText: string }[]; content?: string; diff?: string; }
export interface SessionSteps { steps: ToolStep[]; changes: FileChange[]; }

const clip = (text: string, max: number) => text.length > max ? text.slice(0, max - 1) + '…' : text;

export function toolDetail(args: unknown): string {
  if (!args || typeof args !== 'object') return '';
  const value = args as Record<string, unknown>;
  for (const key of ['path', 'command', 'url', 'pattern', 'query', 'file']) {
    if (typeof value[key] === 'string' && value[key]) return clip((value[key] as string).replace(/\s+/g, ' ').trim(), 200);
  }
  const first = Object.values(value).find(item => typeof item === 'string' && item);
  return typeof first === 'string' ? clip(first.replace(/\s+/g, ' ').trim(), 200) : '';
}

interface Part { type: string; id?: string; name?: string; arguments?: Record<string, unknown>; text?: string; }
interface Message { role: string; content?: unknown; toolCallId?: string; isError?: boolean; details?: { diff?: unknown }; }
type Edit = { oldText: string; newText: string };

export function stepsFromMessages(messages: Message[], resultPath: (path: string) => string = path => path): SessionSteps {
  const steps: ToolStep[] = [], byCall = new Map<string, ToolStep>();
  const editDiffs = new Map<string,string>();
  const mutations: { call?: string; path: string; content?: string; edits?: Edit[] }[] = [];
  for (const message of messages) {
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      for (const part of message.content as Part[]) {
        if (part.type !== 'toolCall' || !part.name) continue;
        const args = part.arguments ?? {};
        const step: ToolStep = { tool: part.name, detail: toolDetail(args) };
        steps.push(step);
        if (part.id) byCall.set(part.id, step);
        const path = typeof args.path === 'string' ? args.path : undefined;
        if (path && part.name === 'write' && typeof args.content === 'string') mutations.push({ call: part.id, path, content: args.content });
        else if (path && part.name === 'edit' && Array.isArray(args.edits)) {
          const edits = (args.edits as Partial<Edit>[]).filter((edit): edit is Edit =>
            typeof edit.oldText === 'string' && typeof edit.newText === 'string');
          mutations.push({ call: part.id, path, edits });
        }
      }
    } else if (message.role === 'toolResult' && message.toolCallId) {
      const step = byCall.get(message.toolCallId);
      if (!step) continue;
      const text = Array.isArray(message.content) ? (message.content as Part[]).filter(part => part.type === 'text').map(part => part.text ?? '').join('\n') : '';
      step.isError = Boolean(message.isError);
      if (step.tool === 'edit' && typeof message.details?.diff === 'string') editDiffs.set(message.toolCallId,message.details.diff);
      if (text) step.output = clip(text, 2000);
    }
  }
  // Only a matching successful tool result confirms a change. A later edit of a written file updates its content.
  const changes = new Map<string, FileChange>();
  for (const mutation of mutations) {
    if (!mutation.call || byCall.get(mutation.call)?.isError !== false) continue;
    const path = resultPath(mutation.path);
    const prior = changes.get(path);
    if (mutation.content !== undefined) changes.set(path, { path, kind: 'write', content: mutation.content });
    else if (prior?.kind === 'write') {
      prior.content = mutation.edits!.reduce((text, edit) => text.replace(edit.oldText, () => edit.newText), prior.content ?? '');
    } else {
      const diff = editDiffs.get(mutation.call);
      changes.set(path, { path, kind:'edit', edits:[...(prior?.edits ?? []), ...mutation.edits!],
        ...(diff && (!prior || prior.diff) ? { diff:prior ? prior.diff + '\n' + diff : diff } : {}) });
    }
  }
  return { steps, changes: [...changes.values()] };
}
