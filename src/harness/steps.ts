// Presentation of a session's tool use: one line per call, and the files that write/edit touched.
// Display truncation here never reaches model inputs.
import { createEditTool } from '@earendil-works/pi-coding-agent';

export interface ToolStep { callId?: string; caption?: string; tool: string; detail: string; isError?: boolean; output?: string; }
export interface FileChange { path: string; kind: 'write' | 'edit'; edits?: { oldText: string; newText: string }[]; content?: string; diff?: string; }
export interface SessionSteps { steps: ToolStep[]; changes: FileChange[]; }

const clip = (text: string, max: number) => text.length > max ? text.slice(0, max - 1) + '…' : text;

// Only a brief preamble accompanying a tool call can appear in the room.
export function progressLine(text: string): string | undefined {
  const value = text.trim();
  // Never extract from a credential-bearing message or a fenced code block.
  if (/密码|口令|密钥|令牌|验证码|私钥|凭据|账号|password|secret|token|bearer|api[-_ ]?key|(?:\d[ -]*){7}|\w{20,}|\x60{3}/i.test(value)) return;
  // Keep the last complete sentence. An earlier sentence may mention a file.
  const line = value.replace(/[。！？.!?]+$/, '').split(/[。！？\r\n]+|[.!?]\s+/).at(-1)?.trim();
  if (!line || line.length < 3 || !/\p{L}/u.test(line)) return;
  if (/[<>@#\x60/\\{}$|=]|\w\.[a-z]|\s-\w|\b(?:npm|npx|pnpm|git|node|curl|pwsh|powershell|python3?|bash|cmd)\s+[-\w]/i.test(line)) return;
  return line;
}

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
// A visible preamble belongs to the first call, not to every parallel sibling.
export function taskCaption(parts: Part[], callId: string | undefined) {
  const first = parts.findIndex(part => part.type === 'toolCall');
  if (first < 1 || parts[first]?.id !== callId) return;
  const text = parts.slice(0, first).filter(part => part.type === 'text').map(part => part.text).join('\n').trim();
  if (!text || text.includes('```')) return;
  return clip(taskDisplayText(text), 1200);
}

export function taskDisplayText(text: string) {
  return text.replace(/(Bearer\s+|(?:api[-_ ]?key|password|token|secret|密码|密钥|令牌)["']?\s*[:=：]\s*["']?)[^\s"',;]+/gi, '$1[已隐藏]')
    .replace(/\b(?:sk-|ghp_|github_pat_)[\w-]{12,}/g, '[已隐藏]');
}

interface Message { role: string; content?: unknown; toolCallId?: string; isError?: boolean; details?: { diff?: unknown }; }
type Edit = { oldText: string; newText: string };

// Ask the same Pi editor to apply a batch against the recorded write, entirely
// in memory. A mismatch with its recorded diff means we cannot infer the file.
async function previewEdit(before: string, edits: Edit[], diff?: string) {
  if (!edits.length) return;
  let after: string | undefined;
  const editor = createEditTool('.', { operations: {
    access: async () => {},
    readFile: async () => Buffer.from(before),
    writeFile: async (_path, text) => { after = text; },
  } });
  try {
    const result = await editor.execute('preview', { path: 'preview.txt', edits });
    if (diff === undefined || (result.details as { diff?: string })?.diff === diff) return after;
  } catch { /* The successful edit may have used a different revision. */ }
}

export async function stepsFromMessages(messages: Message[], resultPath: (path: string) => string = path => path): Promise<SessionSteps> {
  const steps: ToolStep[] = [], byCall = new Map<string, ToolStep>();
  const editDiffs = new Map<ToolStep, string>();
  const mutations: { step: ToolStep; path: string; content?: string; edits?: Edit[] }[] = [];
  for (const message of messages) {
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      for (const part of message.content as Part[]) {
        if (part.type !== 'toolCall' || !part.name) continue;
        const args = part.arguments ?? {};
        const step: ToolStep = { tool: part.name, detail: taskDisplayText(toolDetail(args)) };
        if (part.id) step.callId = part.id;
        const caption = taskCaption(message.content, part.id);
        if (caption) step.caption = caption;
        steps.push(step);
        if (part.id) byCall.set(part.id, step);
        const path = typeof args.path === 'string' ? args.path : undefined;
        if (path && part.name === 'write' && typeof args.content === 'string') mutations.push({ step, path, content: args.content });
        else if (path && part.name === 'edit') {
          const edits = Array.isArray(args.edits) ? args.edits : [];
          const valid = edits.every(edit => typeof edit?.oldText === 'string' && typeof edit?.newText === 'string');
          mutations.push({ step, path, edits: valid ? edits : [] });
        }
      }
    } else if (message.role === 'toolResult' && message.toolCallId) {
      const step = byCall.get(message.toolCallId);
      if (!step) continue;
      const text = Array.isArray(message.content) ? (message.content as Part[]).filter(part => part.type === 'text').map(part => part.text ?? '').join('\n') : '';
      step.isError = Boolean(message.isError);
      if (step.tool === 'edit' && typeof message.details?.diff === 'string') editDiffs.set(step, message.details.diff);
      if (text) {
        const tail = step.tool === 'bash' || step.tool === 'powershell';
        const safe = taskDisplayText(text);
        step.output = tail && safe.length > 2000 ? '…' + safe.slice(-1999) : clip(safe, 2000);
      }
    }
  }
  // Only a matching successful tool result confirms a change. A later edit of a written file updates its content.
  const changes = new Map<string, FileChange>();
  for (const mutation of mutations) {
    if (mutation.step.isError !== false) continue;
    const path = resultPath(mutation.path);
    const prior = changes.get(path);
    if (mutation.content !== undefined) changes.set(path, { path, kind: 'write', content: mutation.content });
    else {
      const diff = editDiffs.get(mutation.step);
      if (prior?.content !== undefined) {
        const content = await previewEdit(prior.content, mutation.edits!, diff);
        if (content !== undefined) { prior.content = content; continue; }
      }
      changes.set(path, { path, kind:'edit', edits:[...(prior?.edits ?? []), ...mutation.edits!],
        ...(diff && (prior?.kind !== 'edit' || prior.diff) ? { diff:prior?.diff ? prior.diff + '\n' + diff : diff } : {}) });
    }
  }
  return { steps, changes: [...changes.values()] };
}
