import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { temporaryDirectory, releaseTemporary } from '../cache.js';
import { basename, join, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { contextSources, contextSummaryFallback, contextSummaryInput, contextSummaryLimit,
  contextSummaryNote, contextSummaryPrompt, contextSummaryShorten } from '../companion/index.js';
import { matchQuoteInput, type piNative } from './native.js';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { DEFAULT_MAX_BYTES, isReadToolResult } from '@earendil-works/pi-coding-agent';
import type { AgentSession, ExtensionContext, ExtensionFactory, ModelRuntime,
  SessionBeforeCompactEvent, SettingsManager } from '@earendil-works/pi-coding-agent';

type Message = AgentSession['messages'][number];
type Preparation = SessionBeforeCompactEvent['preparation'];
type Model = NonNullable<AgentSession['model']>;
type Summarize = (event: SessionBeforeCompactEvent, model: Model | undefined) => Promise<{
  summary: string; firstKeptEntryId: string; tokensBefore: number;
}>;

export function companionContext(companionPrompt: string | undefined, notes: () => string | undefined,
  isOutreach: () => boolean, summarize: Summarize, settings: SettingsManager,
  inputs: ReturnType<typeof companionInputIndex>): ExtensionFactory {
  const companion = ['## 陪伴', companionPrompt].filter(Boolean).join('\n\n');
  return pi => {
    pi.on('session_before_compact', async (event, ctx) => ({ compaction: await summarize(event, ctx.model) }));
    pi.on('session_start', (_event, ctx) => applyCompanionContextWindow(settings, ctx.model));
    pi.on('model_select', ({ model }) => applyCompanionContextWindow(settings, model));
    pi.on('before_agent_start', ({systemPromptOptions}) => {
      systemPromptOptions.sections.companion = companion;
    });
    pi.on('tool_call', ({toolName}) => {
      if (isOutreach() && !['read', 'chat_search'].includes(toolName)) return { block: true, reason: '这次只主动说一句，可以读取资料。' };
    });
    pi.on('context_with_system', (event, ctx) => {
      // Pi can update a named section later in a resumed conversation. Enrich the
      // current section only, keeping the notebook snapshot out of the transcript.
      const messages = event.messages.slice();
      labelUserMessages(messages, ctx.sessionManager, inputs);
      for (const [i, message] of messages.entries()) {
        if (message.role !== 'toolResult' || message.toolName !== 'chat_search') continue;
        messages[i] = { ...message, content: message.content.map(part => part.type !== 'text' ? part : {
          ...part, text: labelChatSearchResults(part.text, id => {
            const entry = ctx.sessionManager.getEntry(id);
            if (entry?.type === 'message' && entry.message.role === 'user')
              return inputs.match(contentText(entry.message.content))?.input?.attachments;
          }),
        }) };
      }
      const index = messages.findLastIndex(m => m.role === 'system' && !!m.sections?.companion);
      if (index < 0) return { messages };
      const body = [companion, notes()].filter(Boolean).join('\n\n');
      const last = messages[index];
      if (last?.role === 'system') messages[index] = { ...last, sections: { ...last.sections, companion: '<companion>\n' + body + '\n</companion>' } };
      return { messages };
    });
  };
}

// Keep coverage outside the transcript so Pi compaction cannot erase it.
export function reviewInput(cwd: string, pathFor: (path: string, cwd: string) => string) {
  let pending: { path: string; lines: string[]; unread: Uint8Array; next: number } | undefined;
  const guard: ExtensionFactory = pi => {
    pi.on('tool_call', ({ toolName }) => {
      if (pending && pending.next >= 0 && toolName !== 'read')
        return { block: true, reason: '请先读完回顾材料，从 offset=' + (pending.next + 1) + ' 继续读取。' };
    });
    pi.on('tool_result', event => {
      if (!pending || event.isError || !isReadToolResult(event)) return;
      const { path, offset = 1, limit = pending.lines.length } = event.input;
      if (typeof path !== 'string' || relative(pending.path, pathFor(path, cwd)) ||
          typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 1 ||
          typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) return;
      const first = event.content[0];
      if (first?.type !== 'text') return;
      // Exclude Pi's continuation notice for both automatic truncation and an explicit limit.
      const text = event.details?.truncation?.content ?? first.text;
      let index = offset - 1;
      for (const line of text.split('\n', limit)) {
        if (line !== pending.lines[index]) break;
        pending.unread[index++] = 0;
      }
    });
    // Writes requested alongside the final read cannot have used its result yet.
    pi.on('turn_end', () => {
      if (pending) pending.next = pending.unread.indexOf(1);
    });
  };

  async function prompt(session: AgentSession, conversation: string, signal: AbortSignal) {
    const model = session.model;
    if (!model) throw new Error('回顾会话还没有模型');
    const reserve = Math.min(session.settingsManager.getCompactionSettings(model).reserveTokens, model.maxTokens);
    const estimatedTokens = Math.ceil((Buffer.byteLength(session.systemPrompt) + Buffer.byteLength(conversation)) / 3);
    let incomplete = false;
    if (estimatedTokens < model.contextWindow - reserve) {
      await session.prompt(conversation, {expandPromptTemplates:false});
    } else {
      // Native read cannot return even one line if it exceeds its byte cap.
      const lines = conversation.split('\n').flatMap(line => Buffer.byteLength(line) <= DEFAULT_MAX_BYTES
        ? [line] : line.match(/.{1,8192}/gsu)!);
      const unread = Uint8Array.from(lines, line => line.length ? 1 : 0);
      const dir = temporaryDirectory('review');
      const path = join(dir,'miku-review-' + randomUUID() + '.txt');
      try {
        await writeFile(path,lines.join('\n'),{flag:'wx',mode:0o600});
        pending = { path, lines, unread, next: unread.indexOf(1) };
        signal.throwIfAborted();
        await session.prompt('这次回顾的材料太长，放在这里了。分段读到最后，再写手记。\n' + path,{expandPromptTemplates:false});
        signal.throwIfAborted();
        incomplete = pending.next >= 0;
      } finally {
        pending = undefined;
        releaseTemporary(dir);
      }
    }
    const last = session.messages.at(-1);
    if (last?.role !== 'assistant' || last.stopReason !== 'stop')
      throw new Error(last?.role === 'assistant' && last.errorMessage || '回顾没有完成');
    if (incomplete) throw new Error('回顾材料尚未读完，已保留本批内容等待重试。');
  }
  return { guard, prompt };
}

export const companionKeepRecentTokens = (window: number) => Math.min(20_000, Math.floor(window * 0.15));
export const companionIdleThreshold = (window: number) => Math.min(window * 0.7, 200_000);

export function applyCompanionContextWindow(settings: SettingsManager, model?: Model) {
  if (!model) return;
  // Pi resolves the per-model override before the ordinary setting. Keep the
  // user's reserveTokens and enabled value, and never call a persisting setter.
  settings.applyOverrides({ compaction: { modelOverrides: {
    [`${model.provider}/${model.id}`]: { keepRecentTokens: companionKeepRecentTokens(model.contextWindow) },
  } } });
}

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (d: Date) => pad(d.getHours()) + ':' + pad(d.getMinutes());
const size = (text: string) => Array.from(text).length;
const clip = (text: string, max: number) => Array.from(text).slice(0, max).join('');
const emptySummary = (text: string) => ['', '无'].includes(text.trim());
const [noteStart, noteEnd] = contextSummaryNote('\u0000').split('\u0000') as [string, string];

function withoutNote(text = '') {
  text = text.trim();
  while (text.startsWith(noteStart)) {
    const [first, ...rest] = text.split(/\r?\n/);
    if (!first!.endsWith(noteEnd)) break;
    text = rest.join('\n').trimStart();
  }
  return text;
}

function contentText(content: Extract<Message, { role: 'user' | 'assistant' | 'custom' | 'toolResult' }>['content']) {
  return typeof content === 'string' ? content : (content ?? []).flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
}

function toolTarget(args: Record<string, unknown>) {
  const keys = ['path', 'file', 'cwd', 'title', 'sessionId', 'taskId', 'id', 'pattern', 'query', 'url', 'command'];
  const targets = keys.flatMap(key => typeof args[key] === 'string' && args[key] ? [args[key] as string] : []);
  return targets.length ? clip(targets.join(' ').replace(/\s+/g, ' ').trim(), 320) : undefined;
}

export const environmentType = 'miku-environment';
export const workUpdateType = 'miku-work-update';
export const outreachType = 'miku-outreach-message';

function panelMessage(text: string) {
  // Pi's CLI attachment handling prepends <file> blocks to the user text.
  const prompt = text.replace(/^(?:<file name="[^"]+">[\s\S]*?<\/file>\n)+/, '')
    .replace(/^用户引用的文件夹（仅路径）：\r?\n(?:[^\r\n]+\r?\n)+\r?\n/,'');
  return /^（用户在看任务「[\s\S]*?」，taskId：[^\r\n]+。）(?:\r?\n|$)/.test(prompt);
}

export interface CompanionAttachmentInput { prompt: string; attachments?: string[]; fromPanel?: boolean; }

export function companionInputIndex<T extends CompanionAttachmentInput>(inputs: T[], active: T[] = []) {
  const byPrompt = new Map<string, T[]>();
  function append(batch: T[]) {
    for (const input of batch) {
      const matches = byPrompt.get(input.prompt);
      if (matches) matches.push(input);
      else byPrompt.set(input.prompt, [input]);
    }
  }
  append(inputs);
  const prompts = { has: (prompt: string) => byPrompt.has(prompt) || active.some(input => input.prompt === prompt) };
  return {
    append,
    match(text: string) {
      const match = matchQuoteInput(text, prompts);
      if (!match) return;
      const saved = byPrompt.get(match.prompt) ?? [];
      const candidates = active.length ? saved.concat(active.filter(input => input.prompt === match.prompt)) : saved;
      const paths = [...match.paths].map(path => resolve(path));
      // Identical words can be sent with different files. Use Pi's file blocks
      // to identify the input, but always display names from the saved paths.
      const matching = candidates.filter(input => {
        const attached = new Set(input.attachments?.map(path => resolve(path)));
        return attached.size === paths.length && paths.every(path => attached.has(path));
      });
      return { ...match, input: matching[0] ?? (candidates.length === 1 ? candidates[0] : undefined),
        candidates: matching.length ? matching : candidates, latest: candidates.at(-1)! };
    },
  };
}

export function companionUserLabel(id: string, attachments?: string[]) {
  const files = attachments?.map(path => basename(path).replace(/[\r\n]+/g, ' ').trim() || '图片');
  return '[u' + id + (files?.length ? ' · 附件：' + files.join(', ') : '') + '] ';
}

// Keep chat_search's attachment labels out of Pi history and tool feedback.
// Restore them only in the companion's model context, including for older hits.
export function labelChatSearchResults(text: string, attachments?: (id: string) => string[] | undefined) {
  return text.replace(/^\[u([^\s\]]+)(?: · 附件：[^\r\n]*?)?\] (?=\d{2}-\d{2} \d{2}:\d{2} 用户：)/gm,
    (_label, id: string) => companionUserLabel(id, attachments?.(id)));
}

function labelUserMessages(messages: Message[], manager: ExtensionContext['sessionManager'], inputs: ReturnType<typeof companionInputIndex>) {
  // Pi clones the projection before the hook. Match projected users back to their own Pi entry IDs.
  const sources = manager.buildSessionProjection().entries.flatMap(({ sourceEntry, messages }) =>
    messages.flatMap(message => message.role === 'user'
      ? [{ id: sourceEntry.id, message }] : []));
  for (const [i, message] of messages.entries()) {
    if (message.role !== 'user') continue;
    const position = sources.findIndex(source => isDeepStrictEqual(source.message, message));
    if (position < 0) continue;
    const [source] = sources.splice(position, 1);
    const label = companionUserLabel(source!.id, inputs.match(contentText(source!.message.content))?.input?.attachments);
    if (typeof message.content === 'string') messages[i] = { ...message, content: label + message.content };
    else {
      const content = message.content.slice();
      const firstText = content.findIndex(part => part.type === 'text');
      const part = content[firstText];
      if (part?.type === 'text') content[firstText] = { type: 'text', text: label + part.text };
      else content.unshift({ type: 'text', text: label });
      messages[i] = { ...message, content };
    }
  }
}

function summaryMaterial(messages: Message[], inputs?: ReturnType<typeof companionInputIndex>) {
  const lines: string[] = [], userLines: string[] = [];
  for (const message of messages) {
    const d = new Date(message.timestamp);
    const line = (source: keyof typeof contextSources, text: string) => {
      lines.push(`[${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clock(d)} ${contextSources[source]}] ${text}`);
    };
    if (message.role === 'user') {
      const text = contentText(message.content);
      const source = inputs?.match(text)?.input?.fromPanel || panelMessage(text) ? 'panel' : 'user';
      line(source, text);
      if (source === 'user' && text.trim()) userLines.push(clip(text, 100));
    } else if (message.role === 'custom') {
      if (message.customType === environmentType) continue;
      const source = message.customType === workUpdateType ? 'notification'
        : message.customType === outreachType ? 'outreach' : 'tool';
      const text = contentText(message.content);
      const lead = source === 'outreach' ? text.replace(/^（现在 [^\r\n]*）\r?\n+/, '') : text;
      // Keep the trigger, but leave its attached Skill suggestions out of the summary material.
      line(source, source === 'outreach' ? lead.split(/\r?\n/, 1)[0]! : lead);
    } else if (message.role === 'assistant') {
      const start = lines.length;
      for (const part of message.content) {
        if (part.type === 'text') line('companion', part.text);
        else if (part.type === 'toolCall') line('tool', [part.name, toolTarget(part.arguments)].filter(Boolean).join(' '));
      }
      if (lines.length === start) line('companion', '');
    } else if (message.role === 'toolResult') {
      line('tool', [message.toolName, clip(contentText(message.content), 300)].filter(Boolean).join(' '));
    } else if (message.role === 'bashExecution') {
      line('tool', [message.command, clip(message.output, 300)].filter(Boolean).join(' '));
    } else if (message.role === 'branchSummary' || message.role === 'compactionSummary') {
      line('companion', message.summary);
    }
  }
  return { earlier: lines.join('\n'), userLines };
}

// Never sends a synthetic turn or tools through the live agent.
export function companionSummarizer(runtime: ModelRuntime, recordResponse: (reply: AssistantMessage) => void,
    inputs?: ReturnType<typeof companionInputIndex>) {
  async function reflect(model: Model | undefined, prompt: string, material: string, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!model) throw new Error('主对话还没有模型');
    const answer = await runtime.completeSimple(model, { systemPrompt: prompt, messages: [
      { role: 'user', content: material, timestamp: Date.now() },
    ] }, { signal });
    recordResponse(answer);
    signal.throwIfAborted();
    if (answer.stopReason !== 'stop') throw new Error(answer.errorMessage ?? '整理未完成');
    return contentText(answer.content);
  }
  return async (prepared: Preparation, model: Model | undefined, signal: AbortSignal,
    automatic: boolean) => {
    const { firstKeptEntryId, tokensBefore } = prepared;
    const messages = [...prepared.messagesToSummarize, ...prepared.turnPrefixMessages];
    const until = new Date(messages.at(-1)!.timestamp);
    const previous = withoutNote(prepared.previousSummary);
    let userLines: string[] = [], body: string;
    try {
      const material = summaryMaterial(messages,inputs);
      userLines = material.userLines;
      if (!automatic && !material.earlier.trim()) return undefined;
      body = withoutNote(await reflect(model, contextSummaryPrompt, contextSummaryInput(material.earlier, previous), signal));
      // The limit is soft: keep the first summary if the shortening request fails.
      if (size(body) > contextSummaryLimit) {
        const long = body;
        body = withoutNote(await reflect(model, contextSummaryShorten, long, signal).catch(() => {
          signal.throwIfAborted();
          return long;
        }));
      }
      if (emptySummary(body) && !automatic) return undefined;
    } catch (error) {
      if (!automatic) throw error;
      body = contextSummaryFallback(previous, userLines);
    }
    const note = contextSummaryNote(`${until.getMonth() + 1} 月 ${until.getDate()} 日 ${clock(until)}`);
    return { summary: note + '\n' + (emptySummary(body) ? '无' : body), firstKeptEntryId, tokensBefore };
  };
}

export function companionMaintenance(session: AgentSession, prepare: Awaited<ReturnType<typeof piNative>>['prepareCompaction'],
  summarize: ReturnType<typeof companionSummarizer>, running: () => boolean, onCompacted: () => void) {
  const manager = session.sessionManager;
  let pending: AbortController | undefined;
  function cancelMaintenance() { pending?.abort(); }
  async function tidy() {
    if (running() || !session.isIdle || pending) return false;
    const usage = session.getContextUsage(), model = session.model;
    if (usage?.tokens == null || usage.tokens < companionIdleThreshold(usage.contextWindow) || !model) return false;
    const leaf = manager.getLeafId();
    const prepared = prepare(manager.getBranch(), session.settingsManager.getCompactionSettings(model));
    if (!prepared) return false;
    const controller = pending = new AbortController();
    try {
      const result = await summarize(prepared, model, controller.signal, false);
      controller.signal.throwIfAborted();
      if (!result || leaf !== manager.getLeafId() || running() || !session.isIdle || session.model !== model) return false;
      manager.appendCompaction(result.summary, result.firstKeptEntryId, result.tokensBefore, undefined, true);
      session.refreshContext();
      onCompacted();
      return true;
    } finally { pending = undefined; }
  }
  return { tidy, cancelMaintenance };
}
