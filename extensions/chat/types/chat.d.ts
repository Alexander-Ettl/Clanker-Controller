// Shared shapes for the chat snapshot the extension host keeps on disk and sends to the window (TS-01).
// Declarations only: nothing here exists at runtime. JavaScript files opt in with `// @ts-check` and
// `@typedef {import('../types/chat').Chat} Chat`. Fields the code does not rely on stay open (`[key: string]: unknown`),
// because snapshots written by older versions carry extra data that must round-trip untouched.

export interface ToolOutputRef { sha256: string; bytes: number }

export interface ToolEvent {
  name?: string;
  file?: string;
  toolId?: string;
  output?: string;
  outputBlob?: ToolOutputRef;
  startedAt?: number;
  durationMs?: number;
  done?: boolean;
  [key: string]: unknown;
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'tool' | 'thought' | 'side_exchange' | 'routine' | (string & {});
  id?: string;
  prompt?: string;
  mode?: 'steer' | 'side_question';
  status?: 'running' | 'injected' | 'streaming' | 'done' | 'error';
  note?: string;
  answer?: string;
  error?: string;
  runId?: string;
  routineId?: string;
  title?: string;
  text?: string;
  agent?: string;
  modelLabel?: string;
  at?: string;
  offset?: number;
  startedAt?: number;
  durationMs?: number;
  truncated?: number;
  inProgress?: boolean;
  hostPid?: number;
  interrupted?: boolean;
  interruptionReason?: string;
  aiRedirect?: boolean;
  compact?: boolean;
  checkpoint?: boolean;
  contextResets?: { kind: 'native' | 'session' | 'resume' | 'drop'; title: string; detail: string; at: string }[];
  contextHandoff?: { from: { agent: string; label: string }; to: { agent: string; label: string } };
  event?: ToolEvent;
  done?: boolean;
  [key: string]: unknown;
}

export interface QueuedTurn { id: string; text: string; [key: string]: unknown }

export interface Chat {
  id: string;
  messages: ChatMessage[];
  title?: string;
  customTitle?: boolean;
  createdAt?: string;
  updatedAt?: string;
  lastRunAt?: string;
  projectId?: string | null;
  forkedFrom?: string | null;
  forkedAtIndex?: number | null;
  forkedAtCommit?: string | null;
  gitBranch?: string | null;
  gitCommit?: string | null;
  worktree?: { path: string; branch: string; base?: string; baseCommit?: string; repoRoot?: string; managed?: boolean; linked?: string[]; createdAt?: string; adoptedAt?: string } | null;
  draft?: string;
  draftAttachments?: string[];
  textEntered?: boolean;
  workContext?: unknown;
  turnQueue?: { turns?: QueuedTurn[]; paused?: boolean; order?: string[] };
  telegramTopicId?: number;
  telegramChatId?: number;
  storageFormat?: string;
  sessions?: Record<string, { id?: string; seen?: number; [key: string]: unknown }>;
  externalSource?: {
    agent: string;
    sessionId: string;
    path: string;
    byteOffset: number;
    mtimeMs: number;
    turnCount?: number;
    importedAt?: string;
  };
  [key: string]: unknown;
}

export interface ChatSummary {
  id: string;
  projectId: string | null;
  title: string;
  customTitle: boolean;
  lastMessage: { role: string; agent: string | null; modelLabel: string | null; text: string; at: string | null } | null;
  createdAt?: string;
  updatedAt?: string;
  lastRunAt?: string;
  models: string[];
  latestAgent: string | null;
  recoveryPending?: boolean;
  messageCount: number;
  forkedFrom?: string | null;
  forkedAtIndex?: number | null;
  forkedAtCommit?: string | null;
  gitBranch?: string | null;
  gitCommit?: string | null;
  worktreeBranch?: string | null;
  worktreePath?: string | null;
  [key: string]: unknown;
}
