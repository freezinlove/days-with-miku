import { randomUUID } from 'node:crypto';
import { writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { companionToolGuide, contextSources, contextSummaryFallback, contextSummaryInput, contextSummaryLimit,
  contextSummaryNote, contextSummaryPrompt, contextSummaryShorten } from '../companion/index.js';
import type { AppTool } from './index.js';
import type { piNative } from './native.js';
import type { AgentSession, ExtensionContext, ExtensionFactory, ModelRuntime,
  SessionBeforeCompactEvent, SettingsManager } from '@earendil-works/pi-coding-agent';

type Message = AgentSession['messages'][number];
type Preparation = SessionBeforeCompactEvent['preparation'];
type Model = NonNullable<AgentSession['model']>;
type Summarize = (event: SessionBeforeCompactEvent, model: Model | undefined) => Promise<{
  summary: string; firstKeptEntryId: string; tokensBefore: number;
}>;

export function companionContext(companionPrompt: string | undefined, tools: AppTool[] | undefined, notes: () => string | undefined,
  isOutreach: () => boolean, summarize: Summarize, settings: SettingsManager): ExtensionFactory {
  const companion = ['## 陪伴', companionPrompt].filter(Boolean).join('\n\n');
  return pi => {
    pi.on('session_before_compact', async (event, ctx) => ({ compaction: await summarize(event, ctx.model) }));
    pi.on('session_start', (_event, ctx) => applyCompanionContextWindow(settings, ctx.model));
    pi.on('model_select', ({ model }) => applyCompanionContextWindow(settings, model));
    pi.on('before_agent_start', ({systemPromptOptions}) => {
      systemPromptOptions.sections.companion = companion;
    });
    pi.on('tool_call', ({toolName}) => {
      if (isOutreach() && toolName !== 'read') return { block: true, reason: '这次只主动说一句，可以读取资料。' };
    });
    pi.on('context_with_system', (event, ctx) => {
      const active = new Set(pi.getActiveTools());
      for (const tool of pi.getAllTools()) if (tool.exposure === 'hidden') active.delete(tool.name);
      // Pi can update a named section later in a resumed conversation. Enrich the
      // current section only, keeping the notebook snapshot out of the transcript.
      const messages = event.messages.slice();
      labelUserMessages(messages, ctx.sessionManager);
      const index = messages.findLastIndex(m => m.role === 'system' && !!m.sections?.companion);
      // A context-only custom message may precede Pi's first system entry.
      const firstIndex = messages.findIndex(m => m.role === 'system');
      const first = messages[firstIndex];
      if (first?.role !== 'system' || index < 0) return { messages };
      const { preamble, ...rest } = first.sections ?? {};
      const guide = companionToolGuide(active, tools ?? []);
      messages[firstIndex] = { ...first, sections: { ...(preamble !== undefined && { preamble }), worktools: guide, ...rest } };
      const body = [companion, notes()].filter(Boolean).join('\n\n');
      const last = messages[index];
      if (last?.role === 'system') messages[index] = { ...last, sections: { ...last.sections, companion: '<companion>\n' + body + '\n</companion>' } };
      return { messages };
    });
  };
}

export function restoreLegacyOutreachTools(session: AgentSession, defaults: readonly string[]) {
  const branch = session.sessionManager.getBranch();
  const configured = session.settingsManager.getDefaultTools();
  const missing = new Set<string>();
  let firstSystem = true;
  for (const [i, entry] of branch.entries()) {
    if (entry.type !== 'message' || entry.message.role !== 'system') continue;
    const { toolsAdded = [], toolsRemoved = [] } = entry.message;
    const next = branch[i + 1];
    // Before request-only filtering, Pi saved the narrowed loadout just before this marker.
    const legacyOutreach = next?.type === 'custom_message' && next.customType === 'miku-outreach' &&
      toolsAdded.every(tool => tool.name === 'read') && toolsRemoved.every(tool => tool.name !== 'read');
    if (legacyOutreach && firstSystem) for (const name of configured ?? defaults) missing.add(name);
    for (const { name } of toolsRemoved) {
      if (legacyOutreach) missing.add(name);
      else missing.delete(name);
    }
    for (const { name } of toolsAdded) missing.delete(name);
    firstSystem = false;
  }
  if (!missing.size) return;
  const active = session.getActiveToolNames();
  const restored = session.getAllTools().filter(tool => missing.has(tool.name) && !active.includes(tool.name) &&
    (tool.sourceInfo.source !== 'builtin' || configured === undefined || configured.includes(tool.name)));
  if (restored.length) session.setActiveToolsByName([...active, ...restored.map(tool => tool.name)]);
}

export async function promptReview(session: AgentSession, conversation: string) {
  const model = session.model;
  if (!model) throw new Error('回顾会话还没有模型');
  const reserve = Math.min(session.settingsManager.getCompactionSettings(model).reserveTokens, model.maxTokens);
  const estimatedTokens = Math.ceil((Buffer.byteLength(session.systemPrompt) + Buffer.byteLength(conversation)) / 3);
  if (estimatedTokens < model.contextWindow - reserve) {
    await session.prompt(conversation, {expandPromptTemplates:false});
  } else {
    // An oversized first input cannot be compacted by Pi. Its native tools can read a file in parts.
    const path = join(tmpdir(),'miku-review-' + randomUUID() + '.txt');
    await writeFile(path,conversation,{flag:'wx',mode:0o600});
    try {
      await session.prompt('这段聊天太长，放在这里了。分段读到最后，再写手记。\n' + path,{expandPromptTemplates:false});
    } finally { await rm(path,{force:true}); }
  }
  const last = session.messages.at(-1);
  if (last?.role !== 'assistant' || last.stopReason !== 'stop')
    throw new Error(last?.role === 'assistant' && last.errorMessage || '回顾没有完成');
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

function legacyWorkUpdate(text: string) {
  return text.startsWith('工作有更新：') || text.startsWith('后台工作有更新：');
}

function panelMessage(text: string) {
  // Pi's CLI attachment handling prepends <file> blocks to the user text.
  const prompt = text.replace(/^(?:<file name="[^"]+">[\s\S]*?<\/file>\n)+/, '');
  return /^（用户在看任务「[\s\S]*?」，任务 ID：[^\r\n]+。）(?:\r?\n|$)/.test(prompt);
}

function labelUserMessages(messages: Message[], manager: ExtensionContext['sessionManager']) {
  // Pi clones the projection before the hook. Match projected users back to their own Pi entry IDs.
  const sources = manager.buildSessionProjection().entries.flatMap(({ sourceEntry, messages }) =>
    messages.flatMap(message => message.role === 'user' && !legacyWorkUpdate(contentText(message.content))
      ? [{ id: sourceEntry.id, message }] : []));
  for (const [i, message] of messages.entries()) {
    if (message.role !== 'user') continue;
    const position = sources.findIndex(source => isDeepStrictEqual(source.message, message));
    if (position < 0) continue;
    const [source] = sources.splice(position, 1);
    const label = '[u' + source!.id + '] ';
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

function summaryMaterial(messages: Message[]) {
  const lines: string[] = [], userLines: string[] = [];
  for (const message of messages) {
    const d = new Date(message.timestamp);
    const line = (source: keyof typeof contextSources, text: string) => {
      lines.push(`[${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clock(d)} ${contextSources[source]}] ${text}`);
    };
    if (message.role === 'user') {
      const text = contentText(message.content);
      const source = legacyWorkUpdate(text) ? 'notification' : panelMessage(text) ? 'panel' : 'user';
      line(source, text);
      if (source === 'user' && text.trim()) userLines.push(clip(text, 100));
    } else if (message.role === 'custom') {
      if (message.customType === environmentType) continue;
      const source = message.customType === workUpdateType ? 'notification'
        : message.customType === outreachType || message.customType === 'miku-outreach' ? 'outreach' : 'tool';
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
export function companionSummarizer(runtime: ModelRuntime) {
  async function reflect(model: Model | undefined, prompt: string, material: string, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!model) throw new Error('主对话还没有模型');
    const answer = await runtime.completeSimple(model, { systemPrompt: prompt, messages: [
      { role: 'user', content: material, timestamp: Date.now() },
    ] }, { signal });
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
      const material = summaryMaterial(messages);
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
