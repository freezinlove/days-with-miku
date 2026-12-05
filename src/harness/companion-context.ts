import { randomUUID } from 'node:crypto';
import { writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { companionToolGuide, handoffInput } from '../companion/index.js';
import type { AppTool } from './index.js';
import { matchQuoteInput, piNative } from './native.js';
import { convertToLlm, serializeConversation, type ExtensionFactory, type AgentSession, type ModelRuntime } from '@earendil-works/pi-coding-agent';

export function companionContext(companionPrompt: string | undefined, tools: AppTool[] | undefined, notes: () => string | undefined,
  outreach: () => string | undefined, quoteInputs: () => readonly string[] | undefined): ExtensionFactory {
  const companion = ['## 陪伴', companionPrompt].filter(Boolean).join('\n\n');
  return pi => {
    pi.on('before_agent_start', ({systemPromptOptions}) => {
      systemPromptOptions.sections.companion = companion;
    });
    pi.on('tool_call', ({toolName}) => {
      if (outreach() !== undefined && toolName !== 'read') return { block: true, reason: '这次只主动说一句，可以读取资料。' };
    });
    pi.on('context_with_system', (event, ctx) => {
      const intention = outreach();
      const readOnly = intention !== undefined;
      const active = new Set(pi.getActiveTools().filter(name => !readOnly || name === 'read'));
      for (const tool of pi.getAllTools()) if (tool.exposure === 'hidden') active.delete(tool.name);
      // Pi can update a named section later in a resumed conversation. Enrich the
      // current section only, keeping transient notebook text out of the transcript.
      // Pi sends tools declared in the projected transcript. Keep this filter out of the saved branch.
      const messages = readOnly ? event.messages.map(message => message.role === 'system' ? {
        ...message, toolsAdded: message.toolsAdded?.filter(tool => tool.name === 'read'),
        toolsRemoved: message.toolsRemoved?.filter(tool => tool.name === 'read'),
      } : message) : event.messages.slice();
      const index = messages.findLastIndex(m => m.role === 'system' && !!m.sections?.companion);
      const first = messages[0];
      if (first?.role !== 'system' || index < 0) return readOnly ? { messages } : undefined;
      const { preamble, ...rest } = first.sections ?? {};
      const guide = companionToolGuide(active, tools ?? []);
      messages[0] = { ...first, sections: { ...(preamble !== undefined && { preamble }), worktools: guide, ...rest } };
      const body = [companion, notes(), intention].filter(Boolean).join('\n\n');
      const last = messages[index];
      if (last?.role === 'system') messages[index] = { ...last, sections: { ...last.sections, companion: '<companion>\n' + body + '\n</companion>' } };
      const quotable = new Set(quoteInputs());
      if (quotable.size) {
        // Pi clones the projected messages before the hook, so match by timestamp and content.
        const sources = ctx.sessionManager.buildSessionProjection().entries.flatMap(({ sourceEntry, messages: projected }) => {
          if (sourceEntry.type !== 'message' || sourceEntry.message.role !== 'user') return [];
          const [message] = projected;
          if (message?.role !== 'user' || !isDeepStrictEqual(message, sourceEntry.message)) return [];
          const text = typeof message.content === 'string' ? message.content
            : message.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
          return matchQuoteInput(text, quotable) ? [{ id: sourceEntry.id, message }] : [];
        });
        for (const [i, message] of messages.entries()) {
          if (message.role !== 'user') continue;
          const position = sources.findIndex(candidate => candidate.message.timestamp === message.timestamp && isDeepStrictEqual(candidate.message.content, message.content));
          if (position < 0) continue;
          const [source] = sources.splice(position, 1);
          const label = `[u${source!.id}] `;
          if (typeof message.content === 'string') messages[i] = { ...message, content: label + message.content };
          else {
            const firstText = message.content.findIndex(part => part.type === 'text');
            messages[i] = { ...message, content: message.content.map((part, index) =>
              index === firstText && part.type === 'text' ? { ...part, text: label + part.text } : part) };
          }
        }
      }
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

// These calls never send a synthetic turn through the live agent or call its tools.
export function companionMaintenance(session: AgentSession, runtime: ModelRuntime) {
  let pending: AbortController | undefined;
  function cancelMaintenance() { pending?.abort(); }
  async function reflect(prompt: string, material: string) {
    if (!session.model || session.isStreaming || pending) throw new Error('主对话还在忙');
    const controller = new AbortController();
    pending = controller;
    try {
      const answer = await runtime.completeSimple(session.model, { systemPrompt: prompt, messages: [
        { role:'user', content: material, timestamp:Date.now() },
      ] }, { signal: controller.signal });
      controller.signal.throwIfAborted();
      if (answer.stopReason !== 'stop') throw new Error(answer.errorMessage ?? '整理未完成');
      return answer.content.filter(p=>p.type === 'text').map(p=>p.text).join('').trim();
    } finally { pending = undefined; }
  }
  async function tidy(prompt: string) {
    const usage = session.getContextUsage(), manager = session.sessionManager;
    if (!usage?.tokens || usage.tokens < usage.contextWindow * 0.7) return false;
    const leaf = manager.getLeafId();
    const prepared = (await piNative()).prepareCompaction(manager.getBranch(), session.settingsManager.getCompactionSettings(session.model));
    if (!prepared || leaf !== manager.getLeafId() || session.isStreaming) return false;
    const { messagesToSummarize, turnPrefixMessages, previousSummary, firstKeptEntryId } = prepared;
    const earlier = serializeConversation(convertToLlm([...messagesToSummarize, ...turnPrefixMessages]));
    if (!earlier.trim()) return false;
    const summary = await reflect(prompt, handoffInput(earlier, previousSummary));
    if (!summary.trim() || summary.trim() === 'NO_REPLY')
      throw new Error('没有生成可用的工作前情，保留原上下文');
    if (leaf !== manager.getLeafId() || session.isStreaming) return false;
    manager.appendCompaction(summary, firstKeptEntryId, usage.tokens, undefined, true);
    session.refreshContext();
    return true;
  }
  return { tidy, cancelMaintenance };
}
