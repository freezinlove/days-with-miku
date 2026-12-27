import type { HarnessEvent, SharedPicture, Interaction, ModelSelection, SessionRole, TurnEvidence } from '../harness/index.js';
import type { ActivityState, AnnotationGroup } from '../protocol.js';
export type { RunPreview } from '../preview.js';

export interface SessionRecord {
  id: string;
  role: SessionRole;
  title: string;
  /** Unnamed user session: true until first input, then its run ID until named. */
  autoTitle?: true | string;
  cwd: string;
  ref?: string;
  /** Selected model for the next execution; active execution handles are unchanged. */
  model?: ModelSelection;
  /** Desktop selection inherited only when a new worker is created. */
  newWorkerModel?: { model?: ModelSelection; thinking?: string };
  thinking?: string;
  ownTime?: true;
  skillReview?: { sourceId: string; runIds: string[] };
  scheduledWorker?: boolean;
  createdAt: string;
  updatedAt?: string;
  memoryProgress?: { through?: string; ownTimeThrough?: string; compactedThrough?: string; };
}

export type RunStatus = 'queued' | 'steered' | 'running' | 'returned' | 'failed' | 'stopped' | 'interrupted';

export type MessageMode = 'steer' | 'followUp';
export interface MessageReceipt { runId: string; delivery: 'started' | 'steering' | 'queued'; }

export interface TaskMessage {
  taskId: string;
  title: string;
  text: string;
  file?: string;
  step?: number;
  notes?: string[];
  annotationGroups?: AnnotationGroup[];
  attachments?: string[];
}

export type ProactiveTrigger = 'outreach' | 'arcade' | 'greeting' | 'introduction' | 'focus-start' | 'focus-rest' | 'focus-end';

export interface RunRecord {
  trigger?: ProactiveTrigger;
  pendingItemId?: string;
  /** Entry zero is the initial input; following entries correspond to directives. */
  taskMessages?: (TaskMessage | null)[];
  id: string;
  sessionId: string;
  input: string;
  attachments?: string[];
  source: 'user' | 'delegation' | 'notification' | 'resume' | 'review';
  status: RunStatus;
  startedAt: string;
  /** When its first message arrived; a queued run starts later. */
  queuedAt?: string;
  endedAt?: string;
  evidence?: TurnEvidence;
  requestedSkillReview?: string;
  reviewUsage?: { iterations: number; inputTokens: number };
  result?: string;
  error?: string;
  directives: string[];
  /** Companion steering attachments, indexed alongside directives. */
  directiveAttachments?: (string[] | null)[];
  /** Directory references are plain paths, never file inputs to Pi. Index 0 is the original message. */
  folderRefs?: (string[] | null)[];
  /** Original Pi prompt paths, captured once when the first relocation changes them. */
  sentFolderRefs?: (string[] | null)[];
  /** User inputs acknowledged by the main Pi session, including steers. */
  receivedInputs?: number;
  /** Number of leading directives included in the initial user prompt, before any steering. */
  mergedDirectives?: number;
  /** Earlier visible answers within a single Pi run, ordered among user interruptions. */
  earlierReplies?: { after: number; text: string }[];
  replyAfter?: number;
  stopRequested?: boolean;
  stopError?: string;
  notices?: { text: string; level: 'info' | 'warning' | 'error'; link?: string }[];
  /** Tasks reported by this notification run. */
  taskIds?: string[];
  reportedRuns?: Record<string, string>;
  /** UTF-16 start of each task's block in the original notification input. */
  noticeOffsets?: number[];
  files?: string[];
  changedFiles?: boolean;
  writtenFiles?: string[];
  sharedPictures?: SharedPicture[];
}

export interface TaskRecord {
  id: string;
  scheduleId?: string;
  sessionId: string;
  parentSessionId: string;
  title: string;
  goal: string;
  runId: string;
  noticePending: boolean;
}

export interface WorkSnapshot {
  sessions: SessionRecord[];
  runs: RunRecord[];
  tasks: TaskRecord[];
}

export interface ScheduleInput {
  title: string;
  goal: string;
  userWords?: string;
  cwd: string;
  /** ISO timestamp with offset, "in 30m", "every 2h", or a cron expression. */
  when: string;
  timezone?: string;
}

export interface ScheduleRecord extends ScheduleInput {
  id: string;
  timezone: string;
  enabled: boolean;
  nextRunAt?: number;
  lastTaskId?: string;
  lastError?: string;
}


export interface WorkEvent {
  seq: number;
  activity?: ActivityState;
  type: 'activity' | 'session' | 'run' | 'task' | 'model-config' | 'skills' | 'resources' | 'about-you' | 'diary' | Exclude<HarnessEvent['type'], 'resource-diagnostics' | 'skill-used' | 'environment-saved'>;
  sessionId: string;
  runId?: string;
  text?: string;
  after?: number;
  name?: string;
  progress?: string;
  callId?: string;
  caption?: string;
  /** Tool argument summary for display (path, command…). */
  detail?: string;
  isError?: boolean;
  level?: 'info' | 'warning' | 'error';
  link?: string;
  session?: SessionRecord;
  run?: RunRecord;
  task?: TaskRecord;
  interaction?: Interaction;
  storageError?: string;
  id?: string;
}
