import type { RunPreview, WorkEvent, WorkSnapshot } from './work/index.js';
import type { ModelCatalog, ModelOption, ModelSelection, RelayModelMatch } from './harness/index.js';
export type { ModelSelection, ModelOption } from './harness/index.js';
export type { Interaction, InteractionAnswer, SessionDetails, LoginProvider, LoginState } from './harness/index.js';
export type SessionModels = ModelCatalog & { selected?: ModelSelection };
export interface DesktopModel extends ModelOption {
  match: RelayModelMatch['match']; available: boolean; candidates?: ModelSelection[];
}
export interface DesktopModels {
  selected?: ModelSelection;
  groups: { provider: string; name: string; total: number; available: number; models: DesktopModel[] }[];
}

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
  totalMinutes: number; todayMs: number; level: number; xp: number;
}
// RunRecord.mergedDirectives counts the leading directives sent with input in the initial prompt.
export type { MessageMode, MessageReceipt, RunPreview, RunRecord, RunStatus, SessionRecord, TaskRecord } from './work/index.js';
/** POST /typing takes an empty object and returns an acknowledgement only. */
export interface TypingReceipt { ok: true; }
export type { ScheduleInput, ScheduleRecord } from './work/index.js';
export type { WorkspaceState, WorkspaceRecord, RevisionInfo, RevisionDiff, OperationInfo } from './workspace/index.js';
export interface ResourceItem {
  id: string;
  kind: 'skill' | 'package' | 'mcp';
  name: string;
  summary?: string;
  status: 'ok' | 'disabled' | 'missing' | 'failed' | 'installing';
  error?: string;
  source: string;
  editable?: boolean;
  path?: string;
  contents?: { skills: string[]; prompts: string[]; extensions: string[] };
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
export interface SkillEntry { name: string; description?: string; usedAt?: string; managed: boolean; pinned: boolean; archivedAt?: string; }
export interface SkillsOverview extends SkillsSettings { candidates: import('./skills/index.js').CandidateList; reviews: SkillReviewSummary[]; skills: SkillEntry[]; }

// Local transport connection data. It never contains a model API key.
export interface ConnectionInfo { port: number; token: string; pid: number; }

export interface Snapshot extends WorkSnapshot {
  companionId: string;
  seq: number;
  previews: RunPreview[];
  interactions?: { sessionId: string; request: import('./harness/index.js').Interaction }[];
  storageError?: string;
}

export type ServerEvent = ({ type: 'snapshot' } & Snapshot) | WorkEvent;
