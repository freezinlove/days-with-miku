import type { RunPreview, RunRecord, WorkEvent, WorkSnapshot } from './work/index.js';
import type { ModelCatalog, ModelOption, ModelSelection } from './harness/index.js';
export type { ModelSelection, ModelOption } from './harness/index.js';
export type { Interaction, InteractionAnswer, SessionDetails, LoginProvider, LoginState } from './harness/index.js';
export type SessionModels = ModelCatalog & { selected?: ModelSelection };

// Desktop model settings. Users give an address, a key and model IDs; capabilities fall back to defaults.
export type ModelRole = 'companion' | 'worker';
/** A missing worker model means new work follows her model. Thinking is clamped to the model's levels. */
export interface ModelSlot { model?: ModelSelection; thinking?: string }
export interface DesktopModel extends ModelOption { available: boolean }
export interface DesktopModels {
  companion: ModelSlot;
  worker: ModelSlot;
  groups: { provider: string; name: string; models: DesktopModel[] }[];
}
/** POST /desktop-model. A worker request without provider and id follows her model again. */
export interface DesktopModelRequest { role: ModelRole; provider?: string; id?: string; thinking?: string }
/** Optional per-model corrections; any omitted field uses the catalog, the service's list, then the default. */
export interface ModelOverride { id: string; contextWindow?: number; maxTokens?: number; input?: ('text' | 'image')[]; reasoning?: boolean }
export interface CatalogModel extends ModelOverride { incompatible?: string; name?: string; created?: number }
export type RelayApi = 'openai-completions' | 'openai-responses' | 'anthropic-messages';
export interface ConnectionFailure { message: string; httpStatus?: number; detail?: string }
export type NetworkCheck = { state: 'reachable' | 'slow'; ms: number; httpStatus: number }
  | ({ state: 'unreachable' | 'unavailable' } & ConnectionFailure);
export type ModelCheck = { id: string; ms: number; at: number } &
  ({ ok: true } | ({ ok: false } & ConnectionFailure));
interface ProviderChecks { tested?: string; network?: NetworkCheck; modelCheck?: ModelCheck }
export interface ConnectionRemoval {
  name: string; slots: ModelRole[]; follows: boolean; relay: boolean;
  sharedAuth?: 'oauth' | 'api_key'; external?: 'environment' | 'file';
  active: number; history: number;
}
export interface CloudTarget { resource?: string; account?: string; gateway?: string }
export interface DesktopProviders {
  supportsModelDirectory: true;
  native: (ProviderChecks & {
    id: string; name: string; methods: ('oauth' | 'api_key')[];
    cloud?: CloudTarget; cloudDefaults?: boolean;
    hasKey: boolean; authenticated: boolean; configured: boolean; removed?: boolean; preferAccount?: boolean;
    sharedAuth?: 'oauth' | 'api_key'; loginExpired?: true; external?: 'environment' | 'file';
    models: { id: string; name: string }[]; overrides: ModelOverride[];
    selected?: string[]; presets?: { id: string; name: string }[]; canDiscover?: boolean; canAddModel?: boolean;
  })[];
  relays: (ProviderChecks & {
    id: string; name: string; api: RelayApi; baseUrl: string; hasKey: boolean;
    models: string[]; overrides: ModelOverride[];
  })[];
}
/** POST /connections, or /connections/test-and-save with testModel. An empty name uses the address host. */
export interface RelaySaveRequest {
  id?: string; name?: string; api: RelayApi; baseUrl: string; apiKey?: string;
  models: string[]; overrides?: ModelOverride[]; testModel?: string; catalog?: CatalogModel[];
}
/** POST /connections/preset, or /connections/test-and-save with testModel. */
export interface PresetSaveRequest {
  authMethod?: 'oauth' | 'api_key';
  cloud?: CloudTarget;
  provider: string; apiKey?: string; models?: string[]; overrides?: ModelOverride[]; testModel?: string; catalog?: CatalogModel[];
  /** The chat wizard adds its choice without replacing other clients' selections. */
  appendModels?: boolean;
}
export interface RelayDiscoverRequest { id?: string; api: RelayApi; baseUrl: string; apiKey?: string; includeMetadata?: boolean }
/** POST /connections/discover only reads the directory. */
export type DiscoverRequest = RelayDiscoverRequest | Pick<PresetSaveRequest, 'provider' | 'apiKey' | 'authMethod'>;
export interface DiscoverResult { ids: string[]; models?: CatalogModel[]; unavailable?: string }

export interface PomodoroSettings {
  work: number; rounds: number; rest: number;
  longEnabled: boolean; longEvery: number; longRest: number;
  sound: boolean; notifications: boolean;
}
export interface PomodoroPhase {
  id: string; kind: 'work' | 'rest' | 'longRest'; round: number;
  durationMs: number; remainingMs: number; paused: boolean;
}
export interface PomodoroState {
  settings: PomodoroSettings; phase?: PomodoroPhase;
  totalMinutes: number; todayMs: number; today?: string;
  /** Only work actually elapsed in the current set, across rounds and pauses. */
  group?: { startedAt: number; workedMs: number };
}

/** GET /activity?year=YYYY. Rows are sparse, with zero inferred only inside coverage. */
export interface ActivityYear {
  year: number;
  today: string;
  focusSince: string;
  tokenSince: string;
  /** Backfilled records can predate complete usage tracking. */
  firstTokenDay?: string;
  togetherSince: string;
  togetherTotalMs: number;
  days: Record<string, { focusMs?: number; togetherMs?: number; tokens?: number; incomplete?: boolean }>;
}

// ---- Companion life: presence, listening, her own time and the CRT arcade ----

/** POST /presence from the desktop main process. here = the room is in the foreground. */
export type PresenceState = 'here' | 'pet' | 'away';
export interface PresenceRequest { composerId: string; state: PresenceState; restored?: boolean }
/** POST /introduction after the opening. Text is selected by the companion. */
export interface IntroductionRequest { heard: boolean }
export interface IntroductionResult { introduced: boolean }
/** POST /listening from the page. Memory only; an empty file clears it. */
export interface ListeningRequest { file: string; title: string; artist?: string; playing: boolean }
/** Desktop-only action, also sampled as roomAction on POST /messages at send time. */
export type RoomAction = 'idle' | 'busy' | 'handheld' | 'dozing' | 'waking' | 'phone' | 'thinking' | 'listening' | 'yawning';
/** POST /room-action. Null clears the visible action for this desktop connection. */
export interface RoomActionRequest { action: RoomAction | null; composerId: string }
/** GET and POST /own-time. */
export type OwnTimeLevel = 'off' | 'low' | 'normal';
export interface OwnTimeSettings {
  level: OwnTimeLevel;
  dailyLimits: Record<Exclude<OwnTimeLevel, 'off'>, number>;
  focusMinutes: number;
}
/** Her own time for the room and the avatar line. Display only, never model input. */
export interface ActivityState {
  running: boolean;
  /** Optional room caption, separate from the step used for model context. */
  progress?: string;
  /** Latest step while running, e.g. { tool: 'write', detail: 'walkman-case/v3.md' }. */
  step?: { tool: string; detail?: string };
  /** First sentence of the latest finished summary. */
  latest?: string;
}
export type ArcadeGame = 'leek-loop' | 'beat-wing' | 'echo-rush' | 'note-runner' | 'note-fighter';
export interface FighterProgress {
  difficulty: number;
  /** One-based room in the five chapters, including the boss in each fourth room. */
  room: number;
  outcome: 'win' | 'defeat' | 'settle';
}
/** Scored fighter runs include progress when available. The score already includes the multiplier. */
export interface ArcadeScore extends Partial<FighterProgress> { score: number; at: string; floor?: number }
/** GET /arcade: the best five per player. An optional roundId also checks a saved round outside the top five. */
export interface ArcadeBoard {
  games: { id: ArcadeGame; you: ArcadeScore[]; her: ArcadeScore[] }[];
  settledGame?: ArcadeGame;
  /** The score is stored but its record-change notification still needs delivery. */
  deliveryPending?: boolean;
}
/** POST /arcade: the user's finished round, or the director's report of one complete handheld session. */
export type ArcadeRequest = { roundId?: string } & (
  | { game: Exclude<ArcadeGame, 'note-fighter'>; score: number; floor?: number }
  | ({ game: 'note-fighter'; score: number } & FighterProgress)
  | { herPlay: true }
);
export interface ArcadeResult { board: ArcadeBoard; her?: { game: ArcadeGame; score: number; floor?: number } }
// RunRecord.mergedDirectives counts the leading directives sent with input in the initial prompt.
export type { MessageMode, MessageReceipt, RunPreview, RunRecord, RunStatus, SessionRecord, TaskRecord } from './work/index.js';
export type DiaryAuthor = 'miku' | 'user';
export interface DiaryComment { author: DiaryAuthor; at: string; text: string }
export interface DiaryPage { date: string; diary: DiaryAuthor; text: string; comments: DiaryComment[]; focusMs?: number }
export interface DiaryEdit { date: string; text: string; expected: string }
export interface DiaryReply { date: string; diary: DiaryAuthor; text: string }

/** Each group uses the next run of notes and one trailing screenshot in attachments. */
export interface AnnotationGroup { file: string; count: number; }

/** GET and POST /about-you: the whole of memory/about-you.md. */
export interface AboutYou { text: string; }
export type AboutYouEdit = { expected: string } & ({ text: string; undo?: true } | { forget: number });
/** Local event times make retries and reconnects idempotent. Never include draft text. */
export interface TypingState {
  draft: boolean;
  /** The user erased the draft or dismissed the picker without sending. */
  clearedAt?: number;
  /** Open or last actual page change, omitted when the picker is closed. */
  pickerAt?: number;
}
export interface TypingRequest extends TypingState { composerId: string; }
export interface TypingReceipt { ok: true; }
export type { ScheduleInput, ScheduleRecord } from './work/index.js';
export interface ResourceItem {
  id: string;
  kind: 'skill' | 'package' | 'mcp';
  name: string;
  summary?: string;
  status: 'ok' | 'disabled' | 'missing' | 'failed' | 'installing';
  error?: string;
  source: string;
  builtin?: true;
  editable?: boolean;
  path?: string;
  contents?: { skills: string[]; prompts: string[]; extensions: string[] };
  /** Another loaded item brings a Skill with the same name; Pi uses only one of them. */
  duplicate?: true;
}
/** A GitHub link to a folder with several Skills: the user picks which to copy, from this commit. */
export interface ResourceChoice {
  source: string;
  commit: string;
  skills: { path: string; name: string; description?: string; exists: boolean }[];
}
export interface ResourceImportSources {
  sources: { app: string; dir: string; skills: { name: string; description: string; path: string; exists: boolean }[] }[];
}
export interface ResourceAddResult {
  message: string;
  /** The list row that shows a background add until it finishes. */
  id?: string;
  choose?: ResourceChoice;
}
export interface ResourceInfo {
  directory: string;
  mcpConfig: string;
  packages: { source: string; installed: boolean }[];
  items: ResourceItem[];
}
export type ResourceDetail = ResourceItem & { body?: string };
export interface McpCheck {
  status: 'connected' | 'failed' | 'disabled';
  tools: string[];
  error?: string;
}

export type { CandidateList, CandidateDetails } from './skills/index.js';
export interface SkillReviewSummary { id: string; sourceId: string; title: string; status?: string; result?: string; error?: string; notices?: import('./work/index.js').RunRecord['notices']; usage?: import('./work/index.js').RunRecord['reviewUsage']; }
export interface SkillsSettings { writeApproval: boolean; }
export interface SkillEntry { name: string; title?: string; description?: string; usedAt?: string; managed: boolean; pinned: boolean; archivedAt?: string; }
export interface SkillsOverview extends SkillsSettings { candidates: import('./skills/index.js').CandidateList; reviews: SkillReviewSummary[]; skills: SkillEntry[]; }

// Local transport connection data. It never contains a model API key.
export interface ConnectionInfo { port: number; token: string; pid: number; }

/** GET /conversation?before=<runId>. Settled companion runs, oldest first. */
export interface ConversationPage {
  runs: RunRecord[];
  /** Exclusive cursor for older history. Absent at the beginning of the conversation. */
  before?: string;
}

export interface Snapshot extends WorkSnapshot {
  /** Only the desktop event stream pages the companion's past turns. */
  before?: string;
  /** Only the desktop event stream owns the chat composer. */
  composerId?: string;
  companionId: string;
  seq: number;
  previews: RunPreview[];
  interactions?: { sessionId: string; request: import('./harness/index.js').Interaction }[];
  storageError?: string;
  activity?: ActivityState;
}

export type ServerEvent = ({ type: 'snapshot' } & Snapshot) | WorkEvent;
