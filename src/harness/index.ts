import type { SessionSteps } from './steps.js';
import type { ConnectionCandidate } from '../model-connections.js';
import type { CompanionAttachmentInput } from './companion-context.js';
import type { RelayApi } from '../protocol.js';
export type { SessionSteps, ToolStep, FileChange } from './steps.js';

export type SessionRole = 'companion' | 'worker' | 'user';

export interface ModelSelection { provider: string; id: string; }
export interface ModelOption extends ModelSelection { name: string; levels?: string[]; defaultThinking?: string; }
export interface ModelCatalog { models: ModelOption[]; defaultModel?: ModelSelection; }
export interface ModelPreset {
  id: string; name: string; methods: ('oauth' | 'api_key')[]; authenticated?: boolean;
  sharedAuth?: 'oauth' | 'api_key'; loginExpired?: true; external?: 'environment' | 'file';
  models: { id: string; name: string; contextWindow: number; maxTokens: number }[];
  directory?: { api: RelayApi; baseUrl: string; enumerable: boolean };
  nonChat?: string[];
}

export interface Interaction {
  id: string; kind: 'input' | 'editor' | 'confirm' | 'select'; title: string;
  message?: string; options?: { value: string; label: string }[]; initial?: string; secret?: boolean;
}
export type InteractionAnswer = string | boolean | undefined;
export interface SessionDetails {
  thinking: string; thinkingLevels: string[];
  entries: { id: string; parentId: string | null; role: string; text: string }[];
}
export interface LoginProvider { id: string; name: string; methods: ('api_key' | 'oauth')[]; }
export interface LoginLink { url: string; code?: string }

export interface AppTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute(args: Record<string, unknown>): Promise<unknown>;
}

export interface SharedPicture { file:string; label:string; source:string; pictureId?:string }

export type HarnessEvent =
  | ({ type: 'model-usage' } & ModelUsage)
  | { type: 'environment-saved' }
  | { type: 'input-received' }
  | { type: 'review-usage'; iterations: number; inputTokens: number }
  | ({ type: 'skill-used' } & ({ path: string } | { name: string }))
  | { type: 'text'; text: string }
  | { type: 'next-reply'; text?: string }
  /** The model moved from text to a tool call, so the text written so far is complete. */
  | { type: 'text-end' }
  | { type: 'tool-start'; name: string; progress?: string; caption?: string; detail?: string; callId?: string }
  | { type: 'tool-update' | 'tool-end'; name: string; text?: string; isError?: boolean; writtenPath?: string; callId?: string }
  | { type: 'status'; text: string }
  | { type: 'interaction'; interaction: Interaction }
  | { type: 'interaction-end'; id: string }
  | { type: 'notice'; text: string; level: 'info' | 'warning' | 'error'; link?: string }
  | { type: 'resource-diagnostics'; loaded: string[]; failed: string[] };

export interface ModelUsage { id: string; completedAt: number; tokens?: number }

export interface SkillResource { name: string; description: string; filePath: string; packaged?: boolean; }
export interface TurnEvidence { start?: string; end: string; toolIterations: number; modelIterations?: number; skillManaged?: boolean; model?: ModelSelection; }
export type EvidenceRange = TurnEvidence | { startedAt: string; endedAt: string };
export interface RunResult {
  reviewLimit?: string;
  text: string;
  sharedPictures?: SharedPicture[];
  evidence?: TurnEvidence;
}

export interface ExecutionSession {
  readonly ref: string;
  reviewSkills?(): SkillResource[] | Promise<SkillResource[]>;
  generateTitle?(firstMessage: string): Promise<string | undefined>;
  tidy?(): Promise<boolean>;
  cancelMaintenance?(): void;
  run(text: string, attachments?: string[], environment?: string): Promise<RunResult>;
  /** False means execution has already ended; the caller can start a subsequent turn. */
  steer(text: string, attachments?: string[]): Promise<boolean>;
  abort(): Promise<void>;
  dispose(): void | Promise<void>;
  inspect?(): Promise<SessionDetails>;
  compact?(instructions?: string): Promise<string>;
  fork?(entryId: string): Promise<{ ref: string }>;
  answer?(id: string, value: InteractionAnswer): void;
}

export interface ChatEntry { id: string; at: string; role: 'user' | 'assistant' | 'notification'; text: string }

export interface CompanionInputBatch {
  published?: string[][];
  through?: string;
  completed: CompanionAttachmentInput[];
  active: CompanionAttachmentInput[];
}

export interface ExecutionFactory {
  setUsageRecorder?(record: (usage: ModelUsage) => void): void;
  backfillUsage?(before: number, emit: (batch: readonly ModelUsage[]) => void, signal: AbortSignal): Promise<void>;
  /** Close all live sessions, including idle tool connections, on backend shutdown. */
  close(): void | Promise<void>;
  getModels?(currentThinking?: string, selected?: ModelSelection[]): Promise<ModelCatalog>;
  testModel?(selection: ModelSelection, candidate?: ConnectionCandidate): Promise<void>;
  modelEndpoint?(selection: ModelSelection): Promise<{ baseUrl: string; api: string } | undefined>;
  getLoginProviders?(): Promise<LoginProvider[]>;
  getModelPresets?(selected?: ModelSelection[]): Promise<ModelPreset[]>;
  presetDirectoryKey?(provider: string): Promise<string | undefined>;
  login?(provider: string, method: 'api_key' | 'oauth', interaction: {
    ask(request: Omit<Interaction, 'id'>, signal?: AbortSignal): Promise<InteractionAnswer>;
    notify(text: string, link?: LoginLink): void; signal: AbortSignal;
  }): Promise<void>;
  logout?(provider: string): Promise<void>;
  stop?(id: string): Promise<void>;
  answer?(sessionId: string, id: string, value: InteractionAnswer): void;
  open(options: {
    id: string;
    cwd: string;
    ref?: string;
    model?: ModelSelection;
    pinnedWorker?: boolean;
    thinking?: string;
    projectContext?: boolean;
    memoryReview?: boolean;
    ownTime?: { studio: string };
    speakingFirst?: boolean;
    workUpdate?: boolean;
    rolePrompt?: string;
    skillReview?: boolean;
    /** User changes to Skill files outside Pi settings, applied at the next turn. */
    skillRevision?: number;
    reviewSource?: { ref: string; end: string };
    reviewUsage?: { iterations: number; inputTokens: number };
    appendPrompt?: string;
    /** Resolve file-backed notes only at main-session snapshot boundaries. */
    personalContext?: string | { dataDir: string };
    /** Only the memory reviewer receives a conditional writer. */
    aboutYou?: { text: string; save(text: string, expected: string): void | Promise<void> };
    companionInputs?: (through?: string) => Promise<CompanionInputBatch>;
    tools?: AppTool[];
    onEvent(event: HarnessEvent): void;
  }): Promise<ExecutionSession>;
  readEvidence?(ref: string, turn: EvidenceRange): Promise<unknown[]>;
  readHistory(ref: string): Promise<string>;
  readChat?(ref: string): Promise<ChatEntry[]>;
  readEntries?(ref: string, displayWorkUpdates?: boolean): Promise<SessionDetails['entries']>;
  readSteps?(ref: string, options?: { range?: EvidenceRange }): Promise<SessionSteps>;
}

export { PiFactory } from './process.js';
export { clampModelThinking, configuredModel } from './pi.js';
export { PiResources } from './resources.js';
export { PiAccounts, type LoginState } from './accounts.js';
export { matchQuoteInput } from './native.js';
export { companionInputIndex, companionUserLabel, type CompanionAttachmentInput } from './companion-context.js';
