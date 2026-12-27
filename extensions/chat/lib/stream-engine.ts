'use strict';

import type { ChildProcess, SpawnOptions } from 'node:child_process';

const { normalizeCompactAtTokens } = require('./compaction-policy.ts');
const { EventEmitter } = require('node:events') as typeof import('node:events');
const { spawn, execFile, execFileSync } = require('node:child_process') as typeof import('node:child_process');
const { stripVTControlCharacters } = require('node:util') as typeof import('node:util');
const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

interface LocateResult {
  path: string | null;
  checked: string[];
}

interface ShimSpec {
  command: string;
  args: string[];
}

interface ModelCatalogEntry {
  agent: string;
  model: string;
  effort?: string;
  label?: string;
}

interface TokenDetail {
  fresh: number;
  cachedInput: number;
  cacheWrite: number;
  cacheWrite1h?: number;
  output: number;
  peakPrompt?: number;
}

interface TokenAccumulator {
  input: number;
  output: number;
  lastId: string | null;
  detail: TokenDetail;
}

interface TokenCounts {
  id?: string | null;
  final?: boolean;
  input: number;
  output: number;
  detail: TokenDetail;
}

interface AgyUsage {
  fresh: number;
  cachedInput: number;
  output: number;
  lastCall?: AgyUsage | null;
}

interface AgyContext {
  tokens: number;
  limit?: number;
}

interface AgyThoughtEntry {
  idx: number;
  text: string;
}

interface KeyPlan {
  use: boolean;
  id?: string;
  key?: string;
  label?: string;
  hint?: string;
  blocked?: string;
  resetsAt?: string | null;
  capUsd?: number;
  period?: string;
  fallbackNotice?: string;
  switchNotice?: string;
}

interface KeyPoolLike {
  capUsd: number;
  period?: string;
  autoSwitch?: boolean;
  plan(model: string | undefined, billing?: Record<string, unknown> | null): KeyPlan;
  reserve(id: string, turnId: string, usd: number): void;
  updateInflight(turnId: string, usd: number): void;
  spent(id: string): number;
  inflightForKey(id: string, excludeTurnId: string): number;
  release(turnId: string): void;
  record(id: string, usd: number | null, opts: { turnId: string; estimated: boolean }): unknown;
  markExhausted(id: string, opts: { reason: string }): unknown;
  pick(opts: { excludeId: string }): { id: string; label: string; hint?: string; left?: number } | null;
  snapshot(): { resetsAt?: string | null } | null | undefined;
  checkKeyHealth?(id: string, opts?: { force?: boolean }): Promise<{ ok: boolean; reason?: string } | null>;
}

interface CostEstimate {
  usd?: number;
}

type CostPricer = (params: { model: string; usage: AgyUsage }) => CostEstimate | null | undefined;

interface AgySubagentsLike {
  launch(opts: {
    id: string;
    parentId: string;
    conversationId?: string;
    logPath: string | null;
    role: string;
    typeName: string;
    prompt: string;
  }): void;
  launched(id: string, conversationId: string | undefined, logPath: string | null): void;
  failed(id: string, message: string): void;
  failByConversationId(conversationId: string, notice: string, short: string): void;
  stopByConversationId(conversationId: string, status: string): void;
  endAll(status: string): void;
}

interface AgyStepResult {
  text?: string;
  task?: { id: string; description?: string };
}

interface ParsedSubagentError {
  role: string;
  conversationId: string;
  error: string;
}

interface AgyStepOutputLike {
  readStepError(conversationId: string | undefined, stepIndex: number, opts: { home?: string }): string | null | undefined;
  readStepSystemMessage(conversationId: string | undefined, stepIndex: number, opts: { home?: string }): string | null | undefined;
  parseSubagentErrorSystemMessage(sysMsg: string): ParsedSubagentError | null;
  findSubagentRole(conversationId: string | undefined, subagentId: string, opts: { home?: string }): string;
  formatSubagentErrorNotice(role: string, error: string): string;
  formatSubagentErrorShort(error: string): string;
  taskLabel(desc: string | null | undefined, logLine: string | null | undefined): string;
  findTaskDescription(conversationId: string | undefined, taskId: string, opts: { home?: string }): string;
  readTaskLog(conversationId: string | undefined, taskId: string, opts: { home?: string; lines?: number; head?: boolean }): string;
  readStepResult(conversationId: string | undefined, stepIndex: number, opts: { home?: string }): AgyStepResult | null;
  shortTaskId(id: string): string;
  extractSubagentRolesFromText(text: string): Array<[string, string]>;
}

interface ProviderDefinition {
  normalizeEvent?(raw: unknown, opts?: { nested?: boolean }): NormalizedEvent | NormalizedEvent[] | null | undefined;
  commandFor?(opts: {
    command: string | null;
    prompt: string;
    fullPrompt: string;
    attachments: string[];
    model: string | undefined;
    effort: string | null;
    resume: string | null;
    permissionMode: string;
    cwd: string;
    interactive: boolean;
    promptReactions?: boolean;
    clankerTools?: boolean;
    choice: CommandChoice;
  }): CommandSpec;
  usage?(raw: unknown): TokenCounts | null;
}

interface InlineReactionScannerLike {
  reset(): void;
  push(chunk: string): { emoji: string; text: string };
  flush(): { emoji: string; text: string };
}

interface CodexServerLike {
  child?: ChildProcess | null;
  on(event: string, listener: (...args: any[]) => void): this;
  connect(): Promise<void>;
  request(method: string, params: unknown): Promise<any>;
  respond(id: unknown, result: unknown): void;
  reject(id: unknown, message: string): void;
  dispose(): void;
}

interface BridgeAgentsLike {
  active: boolean;
  poll(cwd: string): void;
}

interface AgyWarmConfig {
  account: string | null;
  apiKeyId: string | null;
  model: string;
  effort: string | null;
  permissionMode: string;
  cwd: string;
  addDirs: Set<string>;
}

interface CommandSpec {
  command: string | null;
  args: string[];
  input?: string;
  keepStdinOpen?: boolean;
  addDirs?: string[];
  env?: Record<string, string | undefined>;
  apiKeyId?: string | null;
  agyWarmConfig?: AgyWarmConfig;
}

interface CommandChoice {
  model?: string | null;
  effort?: string | null;
  resume?: string | null;
  permissionMode?: string | null;
  planMode?: boolean;
  codexCommand?: string | null;
  codexCommandArgs?: string[];
  compact?: boolean;
  autoCompact?: boolean;
  keyPlan?: KeyPlan | null;
  billing?: Record<string, unknown> | null;
}

interface InlineImage {
  mime?: string;
  mediaType?: string;
  data: string;
}

interface PlanStep {
  title: string;
  status: string;
}

interface AgyQuestionOption {
  label: string;
  description?: string;
}

interface AgyQuestion {
  id?: string;
  question: string;
  header?: string;
  multiSelect: boolean;
  options: AgyQuestionOption[];
}

interface AppServerRequestRef {
  id: unknown;
  method: string;
}

interface NormalizedEvent {
  type: string;
  agent?: string;
  text?: string;
  model?: string;
  block?: boolean;
  step?: number;
  fallback?: boolean;
  toolId?: string;
  name?: string;
  command?: string;
  file?: string;
  diff?: string;
  output?: string;
  error?: boolean | string;
  exitCode?: number;
  done?: boolean;
  update?: boolean;
  append?: boolean;
  checklist?: string;
  summary?: string;
  images?: InlineImage[];
  imageGen?: boolean;
  generatedImage?: string;
  fallbackStart?: NormalizedEvent;
  changes?: CodexFileChange[];
  collabItem?: Record<string, any>;
  actionId?: string;
  tool?: string;
  description?: string;
  preview?: string;
  canAlwaysAllow?: boolean;
  input?: Record<string, unknown>;
  suggestions?: unknown[];
  appServer?: AppServerRequestRef;
  questions?: AgyQuestion[];
  deferred?: boolean;
  sessionId?: string;
  slashCommands?: unknown[];
  claudeExtensions?: {
    plugins: Array<{ name: string; status: string }>;
    mcps: Array<{ name: string; status: string }>;
  };
  kind?: string;
  trigger?: string;
  preTokens?: number;
  state?: string;
  windows?: unknown;
  detail?: number | string;
  warning?: boolean;
  url?: string;
  emoji?: string;
  suppressedToolId?: string;
  costUsd?: number;
  codexTurnId?: string;
  response?: string;
  limit?: string;
  limitError?: boolean;
  then?: string;
  totalTokens?: number;
  usage?: TokenDetail;
  [key: string]: unknown;
}

interface CodexFileChange {
  path?: string;
  kind?: string | { type?: string };
  diff?: string;
}

interface CodexProfile {
  id: string | null;
  env: Record<string, string | undefined>;
}

interface ManagedChildProcess extends ChildProcess {
  _clankerScopeUnit?: string;
  agyHome?: string;
  permissionMode?: string;
  live?: boolean;
  turnCompleted?: boolean;
  agyWarmConfig?: AgyWarmConfig;
  watchdog?: ReturnType<typeof setTimeout> | null;
  agyErrorHangTimer?: ReturnType<typeof setTimeout> | null;
  reportedError?: boolean;
  agyConversationId?: string;
  agyErrorCount?: number;
  lastAgyError?: string;
  agyTextSteps?: Set<number>;
  agySeenSystemErrorSteps?: Set<number>;
  agyTasks?: Map<string, string>;
  agySummaries?: Map<number, string>;
  agyContextAt?: number;
  agyLastContext?: number;
  agyLowRead?: number;
  agyDbContext?: boolean;
  agyDbUnavailable?: boolean;
  agyThoughtCursor?: number;
  costSeen?: number;
}

interface PendingControl {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface PendingApproval {
  child: ManagedChildProcess | null;
  input: Record<string, unknown> | undefined;
  suggestions: unknown[];
  appServer: AppServerRequestRef | null;
  questions: AgyQuestion[];
}

interface PendingAgyEdit {
  event: NormalizedEvent;
  file: string;
}

interface KeyTurnState {
  id: string;
  label: string;
  hint: string;
  turnId: string;
  model: string;
  resumed: boolean;
  baselineIdx: number;
  conversationId: string | null;
  liveUsd: number;
  lastCallUsd: number;
  stepUsage: Map<number, AgyUsage>;
  lastCheckAt: number;
  settled: boolean;
  pollTimer: ReturnType<typeof setInterval> | null;
}

interface StreamTurnState {
  compactAtTokens?: unknown;
  agent: string;
  prompt: string;
  attachments?: string[];
  model?: string | null;
  effort?: string | null;
  resume?: string | null;
  freshPrompt?: string | null;
  codexCommand?: string | null;
  codexCommandArgs?: string[];
  attempt?: number;
  permissionMode?: string | null;
  compact?: boolean;
  autoCompact?: boolean;
  writerWaiting?: boolean;
  codexProfile?: CodexProfile;
  billing?: Record<string, unknown> | null;
  singleAttempt?: boolean;
}

interface GroqRouterLike {
  call(
    target: 'local' | 'groq',
    payload: { messages: Array<{ role: string; content: string }>; model?: string | null },
    stream: boolean,
    allowFallback: boolean,
  ): Promise<string>;
}

interface StartOptions {
  compactAtTokens?: unknown;
  agent: string;
  prompt?: string;
  attachments?: string[];
  model?: string | null;
  effort?: string | null;
  resume?: string | null;
  freshPrompt?: string | null;
  codexCommand?: string | null;
  codexCommandArgs?: string[];
  attempt?: number;
  live?: boolean;
  permissionMode?: string | null;
  planMode?: boolean;
  codexProfile?: CodexProfile;
  compact?: boolean;
  autoCompact?: boolean;
  groqRouter?: GroqRouterLike | null;
  billing?: Record<string, unknown> | null;
  singleAttempt?: boolean;
}

interface StartCodexOptions {
  compactAtTokens?: unknown;
  prompt: string;
  attachments?: string[];
  model?: string | null;
  effort?: string | null;
  resume?: string | null;
  freshPrompt?: string | null;
  codexCommand?: string | null;
  codexCommandArgs?: string[];
  attempt?: number;
  permissionMode?: string | null;
  compact?: boolean;
  autoCompact?: boolean;
  writerWaiting?: boolean;
  codexProfile?: CodexProfile;
}

type WrapSpawnFn = (
  command: string,
  args: string[],
  opts: { label: string },
) => { command: string; args: string[]; scopeUnit?: string | null };

type StopScopeFn = (scopeUnit: string) => void;
type SpawnFn = (command: string, args: ReadonlyArray<string>, options: SpawnOptions) => ChildProcess;

interface StreamEngineOptions {
  cwd?: string;
  attachmentsDir?: string | null;
  chatId?: string | null;
  models?: Record<string, string | undefined>;
  interactive?: boolean;
  permissionMode?: string | null;
  keepAgyWarm?: boolean;
  promptReactions?: boolean | (() => boolean) | null;
  clankerTools?: boolean | (() => boolean) | null;
  agyIdleMs?: number;
  codexIdleMs?: number;
  backoffMs?: number[];
  wrapSpawn?: WrapSpawnFn | null;
  stopScope?: StopScopeFn | null;
  spawnImpl?: SpawnFn;
  locateImpl?: (agent: string) => LocateResult;
  codexServerFactory?: (options: Record<string, unknown>) => CodexServerLike;
  agyQuestionReader?: (conversationId: string | undefined, stepIndex: number) => Promise<unknown> | unknown;
  agyThoughtReader?: (conversationId: string | undefined, after: number, before: number) => AgyThoughtEntry[] | null | undefined;
  agyContextReader?: (conversationId: string | undefined) => AgyContext | null | undefined;
  agyUsageReader?: (conversationId: string | undefined, afterIdx: number) => AgyUsage | null | undefined;
  agyLatestIdxReader?: (conversationId: string | undefined) => number;
  agyErrorReader?: ((conversationId: string | undefined, stepIndex: number, home?: string) => Promise<string | null | undefined> | string | null | undefined) | null;
  agyErrorHangMs?: number;
  costPricer?: CostPricer;
  agyHome?: string;
  pollBridgeAgents?: boolean;
}

interface KillTreeOptions {
  platform?: NodeJS.Platform;
  descendants?: (pid: number) => number[];
  signal?: (pid: number, signal?: NodeJS.Signals | number) => boolean | void;
  stopScope?: StopScopeFn | null;
  sigkillDelayMs?: number;
}

const { locate, resolveShim, headlessEnv } = require('./binary-locator.ts') as {
  locate: (agent: string) => LocateResult;
  resolveShim: (file: string) => ShimSpec | null;
  headlessEnv: (command: string) => Record<string, string | undefined>;
};
const { prepareCliEnv } = require('./cli-env.ts') as {
  prepareCliEnv: (env: Record<string, string | undefined>) => NodeJS.ProcessEnv;
};
const { accountEnv, accountId, accountLabel, verifyUrl } = require('./gemini-accounts.ts') as {
  accountEnv: (agent: string) => Record<string, string | undefined>;
  accountId: (agent: string) => string | null;
  accountLabel: () => string;
  verifyUrl: () => string;
};
const { isBlocked: accountBlocked, VERIFY: ACCOUNT_VERIFY } = require('./antigravity-quota.ts') as {
  isBlocked: () => boolean;
  VERIFY: RegExp;
};
const { cliTelemetry } = require('./cli-telemetry.ts') as {
  cliTelemetry: (agent: string) => { args: string[]; env: Record<string, string | undefined> };
};
const { CodexAppServer } = require('./codex-app-server.ts') as {
  CodexAppServer: new (options: Record<string, unknown>) => CodexServerLike;
};
const { AVAILABLE_MODELS, defaultModel } = require('./model-catalog.ts') as {
  AVAILABLE_MODELS: ModelCatalogEntry[];
  defaultModel: (agent: string) => ModelCatalogEntry | undefined;
};
const { fromRateLimitEvent } = require('./claude-usage.ts') as {
  fromRateLimitEvent: (raw: unknown) => unknown;
};
const { attachmentPrompt, codexAttachmentInput } = require('./attachments.ts') as {
  attachmentPrompt: (prompt: string, attachments: string[]) => string;
  codexAttachmentInput: (prompt: string, attachments: string[]) => unknown;
};
const { readQuestion, readThoughts, readContext, readCallUsage, readLatestCallIdx } = require('./agy-question.ts') as {
  readQuestion: (conversationId: string | undefined, stepIndex: number) => Promise<unknown> | unknown;
  readThoughts: (conversationId: string | undefined, after: number, before: number) => AgyThoughtEntry[] | null | undefined;
  readContext: (conversationId: string | undefined) => AgyContext | null | undefined;
  readCallUsage: (conversationId: string | undefined, afterIdx: number) => AgyUsage | null | undefined;
  readLatestCallIdx: (conversationId: string | undefined) => number;
};
const { getCurrent: geminiApiKeys } = require('./gemini-api-keys.ts') as {
  getCurrent: () => KeyPoolLike | null | undefined;
};
const { turnCost: defaultTurnCost, usageRise } = require('./api-cost.ts') as {
  turnCost: CostPricer;
  usageRise: (prior: AgyUsage | null, current: AgyUsage) => AgyUsage | null;
};
const { AgySubagents } = require('./agy-subagents.ts') as {
  AgySubagents: new (opts: { emit: (event: Record<string, unknown>) => void; describe: (name: string, params?: Record<string, unknown>) => string }) => AgySubagentsLike;
};
const agyStepOutput = require('./agy-step-output.ts') as AgyStepOutputLike;
const { isLimitNotice } = require('../webview-src/scripts/limit-notice.ts') as {
  isLimitNotice: (text: unknown) => boolean;
};
const providers = require('./providers/index.ts') as {
  get: (agent: string) => ProviderDefinition | undefined;
};
const { silentTurnMessage } = require('./provider-health.ts') as {
  silentTurnMessage: (opts: { agent: string; code: number | null; unrecognized: number; diagnostic?: string }) => string;
};
// Stderr that means the CLI has no sign-in at all (it then exits non-zero without a reply).
const SIGNED_OUT_STDERR = /\bNo authentication information found\b/i;
const PROVIDER_ERROR_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', copilot: 'GitHub Copilot', grok: 'Grok' };
const { LOCAL_MODELS } = require('./local-chat.ts') as {
  LOCAL_MODELS: string[];
};
const { NETWORK_RE } = require('./provider-access.ts') as {
  NETWORK_RE: RegExp;
};
const unrenderedTracker = require('./unrendered-tracker.ts') as {
  record: (agent: string, raw: unknown, event: NormalizedEvent | NormalizedEvent[] | null) => { flagInChat?: boolean; key: string; kind: string; signature: string; keys: string[] } | null;
};
const {
  REACTION_TOOL_RE,
  QUALIFIED_TOOL: QUALIFIED_REACTION_TOOL,
  PRESENT_TOOL_RE,
  QUALIFIED_PRESENT_TOOL,
  QUALIFIED_INSPECT_TOOL,
  QUALIFIED_MODULE_TOOL,
  cleanEmoji,
  extractPresentMarkdown,
  extractInlineReaction,
  stripInlineReactBlocks,
  InlineReactionScanner,
  reactionMcpConfigFile,
  codexMcpConfig,
} = require('./reaction-mcp.ts') as {
  REACTION_TOOL_RE: RegExp;
  QUALIFIED_TOOL: string;
  PRESENT_TOOL_RE: RegExp;
  QUALIFIED_PRESENT_TOOL: string;
  QUALIFIED_INSPECT_TOOL: string;
  QUALIFIED_MODULE_TOOL: string;
  cleanEmoji: (value: unknown) => string;
  extractPresentMarkdown: (args: unknown) => string | null;
  extractInlineReaction: (markdown: string) => { emoji: string; cleaned: string };
  stripInlineReactBlocks: (markdown: string) => string;
  InlineReactionScanner: new () => InlineReactionScannerLike;
  reactionMcpConfigFile: (options?: { react?: boolean; ui?: boolean }) => string;
  codexMcpConfig: (options?: { react?: boolean; ui?: boolean }) => Record<string, unknown>;
};
const { claudeGuardFile } = require('./command-guard.ts') as { claudeGuardFile: (dir?: string | null, options?: { trusted?: boolean }) => string };

// P17-D: how an older claude CLI / API rejects the Opus 5.5 model id or the
// --effort flag. Only checked before a turn has produced any output.
const MODEL_UNAVAILABLE = /unknown option '--(model|effort)'|not_found_error|invalid model|model[^"\n]{0,40}(not found|does not exist|not available)/i;
const opusFallback = (): ModelCatalogEntry | undefined => AVAILABLE_MODELS.filter((entry) => entry.agent === 'claude' && /sonnet/i.test(entry.model))
  .sort((a, b) => b.model.localeCompare(a.model, 'en', { numeric: true }) || Number(b.effort === 'high') - Number(a.effort === 'high'))[0];
// P17-I: upstream/connection outages (Gemini's "Eligibility check failed ... UNAVAILABLE
// (code 503)", transient disconnects). Before any output the turn reruns 5 times quickly;
// after that ChatRun takes over with persistent every-5-minute polling for overnight recovery.
const TRANSIENT_UPSTREAM = /Eligibility check failed|\bUNAVAILABLE\b|code["': ]*503\b|Service Unavailable|overloaded_error/;
const BACKOFF_MS: number[] = [1500, 2500, 4000, 6000, 10000];
// agy out of quota ("RESOURCE_EXHAUSTED (code 429): Individual quota reached. ... Resets in 4h43m1s.") is not an outage. It becomes the
// reply's last line, as the other CLIs leave theirs (media/limit-notice.js), so the panel offers Continue and schedules it for the reset.
const AGY_LIMIT = /RESOURCE_EXHAUSTED[^\r\n]*|(?:Individual|Third-party) quota reached[^\r\n]*/i;
const GOOGLE_SPEND_CAP_RE = /monthly spending cap|project spend cap|spending cap|spend cap/i;
const GEMINI_API_KEY_FATAL_RE = /API key not valid|API_KEY_INVALID|billing account|PERMISSION_DENIED/i;
const AGY_ERROR_ATTEMPT_RE = /\battempt\s+(\d+)\b/i;
const AGY_ERROR_HANG_MS = 35_000;
const agyLimit = (text: unknown): string | null => {
  const hit = AGY_LIMIT.exec(String(text || ''))?.[0].trim().slice(0, 300);
  return hit ? (/^RESOURCE_EXHAUSTED/i.test(hit) ? hit : `RESOURCE_EXHAUSTED: ${hit}`) : null;
};
const CODEX_TRANSIENT = /selected model is at capacity|workspace routing discovery failed/i;
const CODEX_CONTINUE = 'Continue the unfinished task in this thread after a temporary service failure. First inspect saved work and completed tool results. Preserve completed changes and continue only the remaining steps; do not repeat completed actions or restart the task.';

function transientCodexError(message: string, info: unknown): boolean {
  const kind = typeof info === 'string' ? info : Object.keys((info as Record<string, unknown>) || {})[0] || '';
  return CODEX_TRANSIENT.test(message) || /^(serveroverloaded|internalservererror)$/i.test(kind.replace(/_/g, ''));
}
// Nothing at all on stdout/stderr for this long means the CLI is stuck in
// its own upstream check; treated like a 503 rather than freezing the panel.
const FIRST_OUTPUT_TIMEOUT_MS = 30000;
// Keep a warm `agy` stream-json process alive between turns to skip cold startup and keep
// subagents/background tasks intact, then release it after idle inactivity to protect RAM.
const AGY_IDLE_MS = 3 * 60 * 1000;
const CODEX_IDLE_MS = 5 * 60 * 1000;
const AGY_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

function isInsideDir(target: string, root: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '');
}

/**
 * P17-R: how full the context window is after this event, or 0 when it says
 * nothing about that. Claude: each assistant message's API usage (prompt +
 * cache + output). agy: the latest step's usage (one model call: fresh input +
 * cache reads + output). Its final result usage is the sum over every call of
 * the turn, so it is not read here (see `contextGrowthOf`). Codex's turn.completed
 * usage is cumulative work across the turn and can exceed the context window many
 * times over, so ChatRun maintains an explicit context estimate instead.
 */
/** Claude's subagent-spawning tool: "Task" in older CLIs, "Agent" in newer ones. */
const SUBAGENT_TOOLS = new Set(['Agent', 'Task']);
/** Main-thread output that, after a kept-open process's turn ended, means Claude started a new one. */
const SELF_STARTED = new Set(['delta', 'tool_start', 'thought', 'approval_required', 'question_required']);
const SETTLED_TASK = new Set(['completed', 'failed', 'stopped', 'killed']);
const at = (x: unknown): string => (typeof x === 'string' ? x : '');

function formatClaudeTaskProgress(raw: Record<string, any>, patch: Record<string, any> | null): string {
  const description = at(raw.description) || at(patch?.description) || at(raw.summary) || at(patch?.summary);
  const lastTool = at(raw.last_tool_name) || at(patch?.last_tool_name);
  const usage = (raw.usage && typeof raw.usage === 'object' ? raw.usage : null)
    || (patch?.usage && typeof patch.usage === 'object' ? patch.usage : null);
  const parts: string[] = [];
  if (description) parts.push(description);
  if (lastTool) parts.push(parts.length ? lastTool : `Using ${lastTool}`);
  if (usage) {
    const metrics: string[] = [];
    const tools = Number(usage.tool_uses);
    if (Number.isFinite(tools) && usage.tool_uses !== undefined && usage.tool_uses !== null) {
      metrics.push(tools === 1 ? '1 tool' : `${tools} tools`);
    }
    const tokens = Number(usage.total_tokens);
    if (Number.isFinite(tokens) && usage.total_tokens !== undefined && usage.total_tokens !== null) {
      metrics.push(tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k tokens` : `${tokens} tokens`);
    }
    const ms = Number(usage.duration_ms);
    if (Number.isFinite(ms) && usage.duration_ms !== undefined && usage.duration_ms !== null) {
      metrics.push(ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`);
    }
    if (metrics.length) parts.push(metrics.join(', '));
  }
  return parts.join(' · ');
}

/** What a Claude tool call acts on, for its card: the command, a search's pattern and scope, a URL, a query, a todo list. */
function toolTarget(input: Record<string, unknown> = {}): string {
  const s = (x: unknown): string => (typeof x === 'string' ? x : '');
  if (s(input.command)) return s(input.command);
  if (Array.isArray(input.todos) && input.todos.length) return stepsLabel(input.todos);
  if (s(input.pattern)) return [`"${s(input.pattern)}"`, s(input.path) && `in ${s(input.path)}`, s(input.glob) && `(${s(input.glob)})`].filter(Boolean).join(' ');
  if (s(input.subject)) return s(input.subject);
  if (s(input.taskId)) return [s(input.status), s(input.taskId)].filter(Boolean).join(' ');
  return s(input.url) || s(input.query) || s(input.skill) || s(input.description) || s(input.notebook_path) || s(input.task_id) || s(input.shell_id) || s(input.bash_id) || '';
}

/** Extracts safe raster base64 images (bounded in count and size) from Claude/MCP/Copilot tool result content blocks. */
const MAX_INLINE_IMAGES = 2;
const MAX_INLINE_IMAGE_B64 = 2 * 1024 * 1024;
const SAFE_IMAGE_MIME = /^image\/(png|jpeg|jpg|gif|webp|avif)$/i;
function extractInlineImages(blocks: unknown): InlineImage[] {
  if (!Array.isArray(blocks)) return [];
  const images: InlineImage[] = [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object' || (block as Record<string, unknown>).type !== 'image') continue;
    const b = block as Record<string, any>;
    const mime = at(b.source?.media_type) || at(b.mimeType) || at(b.media_type);
    const data = at(b.source?.data) || at(b.data);
    if (!SAFE_IMAGE_MIME.test(mime) || !data || data.length > MAX_INLINE_IMAGE_B64) continue;
    images.push({ mime: mime.toLowerCase(), data });
    if (images.length >= MAX_INLINE_IMAGES) break;
  }
  return images;
}

function extractResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((block: any) => {
    if (typeof block === 'string') return block;
    if (!block || typeof block !== 'object') return '';
    if (typeof block.text === 'string') return block.text;
    if (block.type === 'resource') return at(block.resource?.text) || at(block.resource?.uri);
    if (block.type === 'tool_reference') return at(block.tool_name);
    return '';
  }).filter(Boolean).join('\n');
}

/** The first path-like parameter of an agy tool call, whatever this build calls it (path, file_path, DirectoryPath, paths: [...]). Content fields never match. */
function anyPathLike(params: Record<string, unknown> = {}): string {
  for (const [key, value] of Object.entries(params || {})) {
    if (!/^(?:abs(?:olute)?_?)?(?:file_?)?(?:path|paths|name|dir|directory|uri)$|^(?:file|dir|directory|target)_?(?:path|paths|name)?s?$|path$/i.test(key)) continue;
    const text = typeof value === 'string' ? value : Array.isArray(value) && typeof value[0] === 'string' ? value.join(', ') : '';
    if (text) return text;
  }
  return '';
}

/** Plan/todo list across providers: agy update_steps ({ title, status }), Claude TodoWrite ({ content, status }), Codex todo_list ({ text, completed }) & turn/plan/updated ({ step, status }). */
function planSteps(steps: unknown): PlanStep[] {
  return (Array.isArray(steps) ? steps : []).map((s: any) => {
    const title = typeof s?.title === 'string' ? s.title.trim()
      : typeof s?.content === 'string' ? s.content.trim()
      : typeof s?.step === 'string' ? s.step.trim()
      : typeof s?.text === 'string' ? s.text.trim()
      : '';
    const status = typeof s?.completed === 'boolean'
      ? (s.completed ? 'completed' : 'pending')
      : String(s?.status || 'pending').toLowerCase();
    return { title, status };
  }).filter((s) => s.title);
}
const stepDone = (s: PlanStep): boolean => /^(complete|completed|done)$/.test(s.status);
const stepActive = (s: PlanStep): boolean => /^in.?progress$/.test(s.status);
/** One line: the step being worked on and how far along the plan is ("Run the tests (2/4)"). */
function stepsLabel(steps: unknown): string {
  const list = planSteps(steps);
  if (!list.length) return '';
  const current = list.find(stepActive) || list.find((s) => !stepDone(s));
  return current ? `${current.title} (${list.indexOf(current) + 1}/${list.length})` : `All ${list.length} to-dos done`;
}
/** The whole plan, one step per line, for the card's body. */
function stepsChecklist(steps: unknown): string {
  return planSteps(steps).map((s) => `${stepDone(s) ? '✓' : stepActive(s) ? '▸' : '○'} ${s.title}`).join('\n');
}

/** agy's file-writing tools, older and newer builds: all are edits (a card that opens the file, with its diff). */
const AGY_EDIT_TOOLS = /^(write_to_file|write_file|create_file|edit_file|(multi_)?replace_file_content)$/;

/** What a Gemini / Antigravity tool call acts on: command, file path, query, task action, etc. */
function geminiToolTarget(toolName: unknown, params: Record<string, any> = {}): string {
  const name = String(toolName || '').toLowerCase().replace(/[-_]/g, '');

  if (name === 'runcommand') return at(params.CommandLine);
  // view_file/list_dir/write_to_file (older agy) and read_file/write_file/edit_file (newer agy, other parameter names).
  if (/^(viewfile|viewfileoutline|listdir|readfile|viewcodeitem|writetofile|writefile|editfile|createfile)$/.test(name) || name.includes('replacefilecontent')) return at(params.AbsolutePath) || at(params.TargetFile) || at(params.Path) || at(params.path) || at(params.file_path) || anyPathLike(params);
  if (name === 'grepsearch' || name === 'findbyname') {
    const q = at(params.Query) || at(params.Pattern) || at(params.pattern);
    const scope = at(params.SearchPath) || at(params.SearchDirectory) || anyPathLike(params);
    return [q && `"${q}"`, scope && `in ${scope}`].filter(Boolean).join(' ') || at(params.toolSummary) || at(params.toolAction);
  }
  if (name === 'searchweb' || name === 'websearch') return at(params.query) || at(params.Query) || at(params.toolSummary) || at(params.toolAction);
  if (name === 'readurlcontent' || name === 'webfetch' || name === 'readbrowserpage' || name === 'browserpage' || name === 'openbrowserurl') return at(params.Url) || at(params.url);
  if (name === 'browsersubagent') return at(params.TaskName) || at(params.Task).slice(0, 120) || at(params.toolSummary) || at(params.toolAction);
  if (name === 'updatesteps') return stepsLabel(params.steps) || at(params.toolSummary) || at(params.toolAction);
  if (name === 'managetask') {
    // The id is "<conversation>/task-262". The engine adds TaskLabel (what the task runs) once it knows; without it the short id stands.
    const id = at(params.TaskId).split('/').pop();
    const parts = [at(params.Action), at(params.TaskLabel) ? `${at(params.TaskLabel)} (${id})` : id].filter(Boolean);
    return parts.length ? parts.join(' ') : at(params.toolSummary) || at(params.toolAction);
  }
  if (name === 'sendmessage') {
    const recipient = at(params.RecipientLabel) || at(params.Recipient);
    const parts = [recipient, at(params.Message)].filter(Boolean);
    return parts.join(': ');
  }
  if (name === 'schedule') {
    const time = params.DurationSeconds ? `${params.DurationSeconds}s` : at(params.CronExpression);
    return [time, at(params.Prompt)].filter(Boolean).join(' ');
  }
  if (name === 'invokesubagent') {
    const subagents = Array.isArray(params.Subagents) ? params.Subagents.map((s: any) => at(s?.Role) || at(s?.TypeName)).filter(Boolean).join(', ') : '';
    return subagents || at(params.Role) || at(params.TypeName) || at(params.toolSummary) || at(params.toolAction); // newer agy builds take one subagent per call, flat
  }
  if (name === 'managesubagents') {
    const labels = Array.isArray(params.ConversationLabels) ? params.ConversationLabels.filter(Boolean).join(', ') : '';
    const ids = labels || (Array.isArray(params.ConversationIds) ? params.ConversationIds.join(', ') : '');
    return [at(params.Action), ids].filter(Boolean).join(' ') || at(params.toolSummary) || at(params.toolAction);
  }
  if (name === 'definesubagent') return at(params.Name) || at(params.name) || at(params.Description) || at(params.description);
  if (name === 'swarm') return [at(params.action), at(params.name) || at(params.title)].filter(Boolean).join(' ') || at(params.toolSummary) || at(params.toolAction);
  if (name === 'runworkflow') return at(params.Description) || at(params.ScriptPath) || at(params.toolSummary) || at(params.toolAction);
  if (name === 'generateimage') return [at(params.ImageName), at(params.Prompt)].filter(Boolean).join(': ');
  if (name === 'askquestion') {
    const qList = Array.isArray(params.questions) ? params.questions.map((q: any) => at(q?.question)).filter(Boolean).join('; ') : '';
    return qList || at(params.toolSummary) || at(params.toolAction);
  }
  return at(params.CommandLine) || at(params.TargetFile) || at(params.AbsolutePath) || at(params.query) || at(params.Query) || at(params.Url) || at(params.url) || anyPathLike(params) || at(params.toolSummary) || at(params.toolAction) || '';
}

function contextTokensOf(raw: any): number {
  const n = (x: unknown): number => (Number.isFinite(x) ? (x as number) : 0);
  const u = raw?.type === 'assistant' ? raw.message?.usage
    : raw?.step_update?.usage ? raw.step_update.usage
    : null;
  if (!u) return 0;
  // agy's input_tokens leaves out cache_read_tokens (its total_tokens adds them back); a resumed chat's history is nearly all cache reads.
  return n(u.total_tokens) || n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_read_tokens) + n(u.cache_creation_input_tokens) + n(u.output_tokens);
}

/** The window of the model that did the work, from Claude Code's result `modelUsage` ({ [model]: { contextWindow, inputTokens, ... } }). */
function contextWindowOf(raw: any): number {
  if (raw?.type !== 'result' || !raw.modelUsage || typeof raw.modelUsage !== 'object') return 0;
  const n = (x: unknown): number => (Number.isFinite(x) ? (x as number) : 0);
  const used = (m: any): number => n(m?.inputTokens) + n(m?.outputTokens) + n(m?.cacheReadInputTokens) + n(m?.cacheCreationInputTokens);
  const main = (Object.values(raw.modelUsage) as any[]).filter((m) => n(m?.contextWindow) >= 32000).sort((a, b) => used(b) - used(a))[0];
  return main ? main.contextWindow : 0;
}

/**
 * agy's result usage sums every model call of the turn, so only its new tokens
 * (fresh input + output, no cache reads) say how far the conversation grew.
 * Used when no step reported the context size this turn.
 */
function contextGrowthOf(raw: any): number {
  const u = raw?.event === 'result' ? raw.result?.usage : null;
  const n = (x: unknown): number => (Number.isFinite(x) ? (x as number) : 0);
  return u ? n(u.input_tokens) + n(u.output_tokens) : 0;
}

/**
 * P17-V: token draw reported by this event. Claude repeats one API message's
 * usage on each of its content blocks, so those carry the message id for
 * de-duplication; a final turn-level usage (claude result, codex
 * turn.completed, agy result) replaces the running sum.
 */
function tokenCountsOf(raw: any): TokenCounts | null {
  const n = (x: unknown): number => (Number.isFinite(x) ? (x as number) : 0);
  const inputOf = (u: any): number => n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens) || n(u.prompt_tokens);
  const outputOf = (u: any): number => n(u.output_tokens) || n(u.completion_tokens);
  // What each kind of token is billed as (api-cost.js): Claude reports fresh input apart from cache reads and writes;
  // Codex's input includes its cached part; Antigravity's input includes cache_read_tokens, and its thinking is billed as output.
  const detailOf = (u: any): TokenDetail => {
    if ('cache_read_input_tokens' in u || 'cache_creation_input_tokens' in u) {
      const write1h = n(u.cache_creation?.ephemeral_1h_input_tokens); // Claude Code writes its cache for an hour: twice the input rate
      return { fresh: n(u.input_tokens), cachedInput: n(u.cache_read_input_tokens), cacheWrite: n(u.cache_creation_input_tokens), ...(write1h ? { cacheWrite1h: write1h } : {}), output: outputOf(u) };
    }
    const cached = n(u.cached_input_tokens) || n(u.cache_read_tokens);
    // Antigravity's input_tokens already leaves its cache reads out; Codex's includes them.
    // Antigravity's output_tokens already includes thinking_tokens (f3 === f9 + f10 in gen_metadata); never double-count them.
    const fresh = 'cache_read_tokens' in u ? n(u.input_tokens) : Math.max(0, inputOf(u) - cached);
    const out = outputOf(u);
    const output = 'cache_read_tokens' in u ? (out > 0 ? out : n(u.thinking_tokens)) : (out + n(u.thinking_tokens));
    return { fresh, cachedInput: cached, cacheWrite: 0, output };
  };
  if (raw?.type === 'assistant' && raw.message?.usage) return { id: raw.message.id || null, input: inputOf(raw.message.usage), output: outputOf(raw.message.usage), detail: detailOf(raw.message.usage) };
  const final = raw?.type === 'result' || raw?.type === 'turn.completed' ? raw.usage : raw?.event === 'result' ? raw.result?.usage : null;
  return final ? { final: true, input: inputOf(final), output: outputOf(final), detail: detailOf(final) } : null;
}
const noTokens = (): TokenAccumulator => ({ input: 0, output: 0, lastId: null, detail: { fresh: 0, cachedInput: 0, cacheWrite: 0, output: 0 } });
const addDetail = (a: TokenDetail, b: TokenDetail): TokenDetail => {
  const write1h = (a.cacheWrite1h || 0) + (b.cacheWrite1h || 0);
  return { fresh: a.fresh + b.fresh, cachedInput: a.cachedInput + b.cachedInput, cacheWrite: a.cacheWrite + b.cacheWrite, ...(write1h ? { cacheWrite1h: write1h } : {}), output: a.output + b.output };
};

/** agy's ask_question parameters in the shape the question card renders (Claude's AskUserQuestion): options as {label}, `multiSelect`. */
function agyQuestions(raw: unknown): AgyQuestion[] {
  return (Array.isArray(raw) ? raw : []).map((q: any) => ({
    question: String(q?.question ?? ''),
    ...(q?.header ? { header: String(q.header) } : {}),
    multiSelect: Boolean(q?.is_multi_select ?? q?.multiSelect),
    options: (Array.isArray(q?.options) ? q.options : []).map((o: any) => typeof o === 'string' ? { label: o } : { label: String(o?.label ?? o?.text ?? ''), ...(o?.description ? { description: String(o.description) } : {}) }).filter((o: AgyQuestionOption) => o.label),
  })).filter((q) => q.question);
}

function stringAt(value: unknown, keys: string[]): string {
  if (!value || typeof value !== 'object') return '';
  const obj = value as Record<string, unknown>;
  for (const key of keys) {
    if (typeof obj[key] === 'string') return obj[key] as string;
  }
  return '';
}

// Edit cards show what changed: "-" removed, "+" added, " " unchanged context
// shared by both ends. Capped so a whole-file write can't bloat the saved chat.
const DIFF_LINES = 300;
function editDiff(input: Record<string, any> | null | undefined): string {
  const text = (x: unknown): string[] => (typeof x === 'string' && x ? x.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : []);
  // Claude MultiEdit: edits[]; Claude Edit/Write; agy replace_file_content/write_to_file.
  const pairs: Array<[unknown, unknown]> = Array.isArray(input?.edits)
    ? input.edits.map((e: any): [unknown, unknown] => [e?.old_string, e?.new_string])
    : [[input?.old_string ?? input?.TargetContent ?? input?.Target, input?.new_string ?? input?.ReplacementContent ?? input?.Replacement ?? input?.content ?? input?.CodeContent ?? input?.Content]]; // agy: write_to_file CodeContent, write_file Content, edit_file Target/Replacement
  const out: string[] = [];
  for (const [before, after] of pairs) {
    const a = text(before);
    const b = text(after);
    let head = 0;
    while (head < a.length && head < b.length && a[head] === b[head]) head++;
    let tail = 0;
    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    out.push(...a.slice(0, head).map((l) => ` ${l}`), ...a.slice(head, a.length - tail).map((l) => `-${l}`), ...b.slice(head, b.length - tail).map((l) => `+${l}`), ...a.slice(a.length - tail).map((l) => ` ${l}`));
  }
  return capDiff(out);
}
function capDiff(out: string[]): string {
  if (!out.some((l) => l[0] !== ' ')) return '';
  return out.length > DIFF_LINES ? [...out.slice(0, DIFF_LINES), ` … ${out.length - DIFF_LINES} more lines`].join('\n') : out.join('\n');
}

// Codex only reports which files changed, so the lines come from git (or the
// new file itself), diffed against a snapshot of the working tree taken when
// the turn started or after Codex's previous edit, so your own unstaged work
// never shows as Codex's. `git stash create` writes an object but touches no
// file, ref or stash entry; it prints nothing for a clean tree (then HEAD).
const git = (args: string[], cwd: string): string => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
function gitSnapshot(cwd: string): string {
  try { return git(['stash', 'create'], cwd).trim() || git(['rev-parse', 'HEAD'], cwd).trim(); } catch { return ''; }
}
const gitRoot = (dir: string): string => { try { return path.resolve(git(['rev-parse', '--show-toplevel'], dir).trim()); } catch { return ''; } };
/** `file` as the filesystem spells it (git reports real paths; 8.3 short names and junctions would break path.relative against them). Works for a file that is gone. */
const realFile = (file: string): string => { try { return fs.realpathSync.native(file); } catch { try { return path.join(fs.realpathSync.native(path.dirname(file)), path.basename(file)); } catch { return file; } } };
const readText = (file: string): string => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const diffBody = (text: unknown): string[] => String(text).split('\n').filter((l) => /^[-+ ]/.test(l) && !/^(---|\+\+\+) /.test(l));
/**
 * One snapshot per repo: the workspace's own and each nested repo right below it
 * (astro-visual-editor/ has its own .git, and git run in the outer repo sees none of
 * its files). Keyed by repo root; a repo first met mid-turn diffs against its index.
 */
function repoSnapshots(cwd: string): Map<string, string> {
  const bases = new Map<string, string>();
  const add = (dir: string): void => { const root = gitRoot(dir); if (root && !bases.has(root)) bases.set(root, gitSnapshot(root)); };
  add(cwd);
  try { for (const entry of fs.readdirSync(cwd, { withFileTypes: true })) if (entry.isDirectory() && fs.existsSync(path.join(cwd, entry.name, '.git'))) add(path.join(cwd, entry.name)); } catch { /* unreadable: the workspace repo alone */ }
  return bases;
}
/** `fileDiff(file)`: the engine's per-file diff against the turn's snapshot (StreamEngine#fileDiff). */
function codexDiff(changes: CodexFileChange[], cwd: string, fileDiff: (file: string) => string): string {
  const out: string[] = [];
  for (const change of changes) {
    const file = path.resolve(cwd, typeof change?.path === 'string' ? change.path : '');
    const kind = typeof change?.kind === 'string' ? change.kind : change?.kind?.type; // exec: "add"; app-server: { type: "add" }
    if (changes.length > 1) out.push(` ── ${path.basename(file)}`);
    // The app-server's own `diff` is used only when it really is a unified diff; otherwise the file tells.
    const own = typeof change?.diff === 'string' ? diffBody(change.diff) : [];
    if (own.some((l) => l[0] === '+' || l[0] === '-')) { out.push(...own); if (kind !== 'delete') fileDiff(file); } // fileDiff keeps the per-file baseline current
    else if (kind !== 'delete') out.push(...fileDiff(file).split('\n'));
  }
  return capDiff(out.filter(Boolean));
}

function externalResultUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 1000) return '';
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 1000 ? url.href : '';
  } catch { return ''; }
}

/**
 * The CLIs' real stream-json shapes (verified against claude 2.1+, codex exec & app-server, agy, copilot).
 * Returns an event object, an array of event objects (for multi-block messages), null ("known event, nothing to show"),
 * or undefined ("unknown shape, fall through to generic mapper").
 */
function vendorEvent(raw: any, agent: string): NormalizedEvent | NormalizedEvent[] | null | undefined {
  const custom = providers.get(agent)?.normalizeEvent?.(raw);
  if (custom !== undefined) return custom;
  if (raw?.__appServer) {
    const params = raw.params || {};
    const method: string = raw.method;
    if (method === 'mcpServer/startupStatus/updated') {
      if (params.status !== 'failed') return null;
      const name = at(params.name).slice(0, 100);
      const suffix = params.failureReason === 'reauthenticationRequired' ? ' Sign in to the server again.' : ' Check its MCP configuration.';
      return { type: 'provider_notice', agent, text: `Codex could not start MCP server ${name || '(unnamed)'}.${suffix}`, detail: 4, warning: true };
    }
    if (method === 'thread/started') return params.thread?.id ? { type: 'session', sessionId: at(params.thread.id), agent } : null;
    if (method === 'item/agentMessage/delta') return at(params.delta) ? { type: 'delta', text: at(params.delta), model: agent, agent } : null;
    if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') return at(params.delta) ? { type: 'thought', text: at(params.delta), agent } : null;
    if (method === 'item/commandExecution/outputDelta') {
      const output = stripVTControlCharacters(at(params.delta));
      return output && at(params.itemId) ? { type: 'tool_progress', toolId: at(params.itemId), output, append: true, agent } : null;
    }
    if (method === 'item/plan/delta') {
      return at(params.delta) && at(params.itemId) ? { type: 'tool_progress', toolId: at(params.itemId), output: at(params.delta), append: true, agent } : null;
    }
    if (method === 'turn/plan/updated') {
      const checklist = stepsChecklist(params.plan);
      if (!checklist) return null;
      return {
        type: 'tool_start',
        toolId: `codex-plan-${at(params.turnId) || 'current'}`,
        name: 'update_plan',
        command: stepsLabel(params.plan) || at(params.explanation) || 'Plan',
        output: checklist,
        done: true,
        update: true,
        agent,
      };
    }
    if (method === 'turn/completed') return { type: 'turn_complete', agent, ...(params.turn?.id ? { codexTurnId: params.turn.id } : {}) };
    if (method === 'error') return { type: 'delta', text: `Codex error: ${at(params.error?.message) || at(params.message) || 'request failed'}`, block: true, model: agent, agent };
    if (method === 'item/started' || method === 'item/completed') {
      const item = params.item || {};
      if (item.type === 'agentMessage' || item.type === 'reasoning') return null; // their deltas already streamed
      if (item.type === 'exitedReviewMode' && at(item.review)) return { type: 'delta', text: at(item.review), block: true, fallback: true, model: agent, agent };
      const type = method === 'item/started' ? 'item.started' : 'item.completed';
      const typeMap: Record<string, string> = {
        commandExecution: 'command_execution',
        fileChange: 'file_change',
        webSearch: 'web_search',
        mcpToolCall: 'mcp_tool_call',
        todoList: 'todo_list',
        imageView: 'image_view',
        imageGeneration: 'image_generation',
        collabAgentToolCall: 'collab_tool_call',
      };
      const normalized = {
        ...item,
        type: typeMap[item.type] || item.type,
        aggregated_output: item.aggregatedOutput ?? item.aggregated_output,
        exit_code: item.exitCode ?? item.exit_code,
      };
      return vendorEvent({ type, item: normalized }, agent);
    }
    if (method === 'item/tool/requestUserInput') {
      const request = raw.request || {};
      return { type: 'question_required', actionId: String(request.id), questions: params.questions || [], input: params, appServer: request, agent };
    }
    if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'mcpServer/elicitation/request', 'execCommandApproval', 'applyPatchApproval'].includes(method)) {
      const request = raw.request || {};
      const command = at(params.command) || (Array.isArray(params.command) ? params.command.join(' ') : '');
      return {
        type: 'approval_required', actionId: String(request.id), tool: /fileChange|Patch/.test(method) ? 'edit' : method.includes('mcpServer') ? 'mcp' : 'bash',
        description: at(params.reason) || (method.includes('mcpServer') ? `${at(params.serverName) || 'An MCP server'} is requesting input` : command ? 'Codex wants to run this command' : 'Codex wants additional permissions'),
        command, file: at(params.grantRoot), preview: '', canAlwaysAllow: true, input: params, appServer: request, agent,
      };
    }
    return null;
  }
  if (agent === 'claude' && raw?.type === 'system') {
    if (raw.subtype === 'permission_denied') {
      const name = at(raw.tool_name).slice(0, 100) || 'a tool';
      return { type: 'provider_notice', agent, text: `Claude Code denied permission to run ${name}.`, warning: true };
    }
    if (raw.subtype === 'api_retry') {
      const attempt = Number.isInteger(raw.attempt) && raw.attempt > 0 ? raw.attempt : 0;
      const max = Number.isInteger(raw.max_retries) && raw.max_retries >= attempt ? raw.max_retries : 0;
      const seconds = Number.isFinite(raw.retry_delay_ms) && raw.retry_delay_ms > 0 ? Math.ceil(raw.retry_delay_ms / 1000) : 0;
      return { type: 'provider_notice', agent, detail: 5, kind: 'reconnecting', text: `Claude Code is retrying${seconds ? ` in ${seconds}s` : ''}${attempt ? ` (attempt ${attempt}${max ? ` of ${max}` : ''})` : ''}.` };
    }
    if (raw.subtype === 'code_change_published') {
      const url = externalResultUrl(raw.url);
      if (url) return { type: 'provider_notice', agent, detail: 4, text: 'Claude Code published a code change.', url };
    }
  }
  // Claude interactive mode (--permission-prompt-tool stdio): the CLI stops
  // and waits for a control_response. AskUserQuestion arrives the same way.
  if (raw?.type === 'control_request' && raw.request?.subtype === 'can_use_tool') {
    const r = raw.request;
    if (r.tool_name === 'AskUserQuestion') {
      return { type: 'question_required', actionId: String(raw.request_id), questions: Array.isArray(r.input?.questions) ? r.input.questions : [], input: r.input, agent };
    }
    const input = r.input || {};
    return {
      type: 'approval_required',
      actionId: String(raw.request_id),
      tool: at(r.display_name) || at(r.tool_name) || 'tool',
      description: at(r.description) || at(input.description) || `${at(r.tool_name) || 'The agent'} wants to run`,
      command: at(input.command),
      file: at(input.file_path) || at(input.notebook_path) || at(input.path),
      preview: at(input.content).slice(0, 600) || at(input.new_string).slice(0, 600),
      canAlwaysAllow: Array.isArray(r.permission_suggestions) && r.permission_suggestions.length > 0,
      input,
      suggestions: r.permission_suggestions || [],
      agent,
    };
  }
  // Claude: {type:"assistant", message:{content:[{type:"thinking"|"text"|"tool_use", ...}]}}.
  // Emit every block in order so mixed text+tool turns and parallel tool calls are never silently dropped.
  if (raw?.type === 'assistant' && Array.isArray(raw.message?.content)) {
    const out: NormalizedEvent[] = [];
    for (const block of raw.message.content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'thinking') {
        const thought = at(block.thinking);
        if (thought) {
          const prev = out[out.length - 1];
          if (prev?.type === 'thought') prev.text = (prev.text || '') + thought;
          else out.push({ type: 'thought', text: thought, agent });
        }
      } else if (block.type === 'text') {
        const text = at(block.text);
        if (text) {
          const prev = out[out.length - 1];
          if (prev?.type === 'delta') prev.text = (prev.text || '') + text;
          else out.push({ type: 'delta', text, block: true, model: agent, agent });
        }
      } else if (block.type === 'tool_use' && REACTION_TOOL_RE.test(String(block.name || ''))) {
        // An emoji on the user's prompt (Clanker's own `react` tool, or a channel server's): a tapback, not a tool row.
        const emoji = cleanEmoji(block.input?.emoji ?? block.input?.reaction ?? block.input?.name);
        out.push({ type: 'reaction', toolId: at(block.id), emoji, agent });
      } else if (block.type === 'tool_use' && PRESENT_TOOL_RE.test(String(block.name || ''))) {
        // Inline visual block (`clanker_present`): suppress raw tool card and emit clean fenced `clanker-ui` delta when valid.
        const markdown = extractPresentMarkdown(block.input);
        if (markdown) {
          out.push({ type: 'delta', text: `\n\n${markdown}\n\n`, block: true, model: agent, agent, suppressedToolId: at(block.id) });
        } else {
          out.push({ type: 'present_suppressed', toolId: at(block.id), agent });
        }
      } else if (block.type === 'tool_use' && block.name !== 'AskUserQuestion') {
        const input = block.input || {};
        const name = at(block.name) || 'tool';
        const checklist = /^todowrite$/i.test(name) ? stepsChecklist(input.todos) : '';
        out.push({
          type: 'tool_start',
          toolId: at(block.id),
          name,
          command: toolTarget(input),
          file: at(input.file_path) || at(input.notebook_path),
          diff: editDiff(input),
          ...(checklist ? { checklist, output: checklist } : {}),
          agent,
        });
      }
    }
    return out.length === 0 ? null : out.length === 1 ? out[0] : out;
  }
  // A prompt as Claude echoes it back (--replay-user-messages, live Remote Control sessions):
  // the panel's own, or one typed in the Claude app.
  if (raw?.type === 'user' && typeof raw.message?.content === 'string') return { type: 'user_message', text: raw.message.content, agent };
  if (raw?.type === 'user' && Array.isArray(raw.message?.content)) {
    const results = raw.message.content.filter((b: any) => b?.type === 'tool_result');
    if (!results.length) {
      const text = raw.message.content.filter((b: any) => b?.type === 'text').map((b: any) => at(b.text)).join('');
      return text ? { type: 'user_message', text, agent } : null;
    }
    const out: NormalizedEvent[] = results.map((result: any): NormalizedEvent => {
      const output = extractResultText(result.content);
      const images = extractInlineImages(result.content);
      return {
        type: 'tool_end',
        toolId: at(result.tool_use_id),
        output,
        ...(images.length ? { images } : {}),
        error: result.is_error === true,
        diff: '',
        agent,
      };
    });
    return out.length === 1 ? out[0] : out;
  }
  if (raw?.type === 'control_cancel_request') return { type: 'approval_cancelled', actionId: String(raw.request_id), agent };
  // total_cost_usd is Claude Code's own figure for the turn (API-equivalent: a subscription isn't billed by it).
  // `failed` and `failure` are for a hub (core/clankerd), which would otherwise file a refused run as done.
  if (raw?.type === 'result' && 'session_id' in raw) {
    const failure = raw.is_error === true && typeof raw.result === 'string' ? [...raw.result.trim()].slice(0, 500).join('') : '';
    return { type: 'turn_complete', agent, ...(raw.total_cost_usd > 0 ? { costUsd: raw.total_cost_usd } : {}), ...(raw.is_error === true ? { failed: true, ...(failure ? { failure } : {}) } : {}) };
  }
  // Session ids, so the agent's next turn in this chat resumes the same session.
  // Claude compacts on its own when the window runs full; say so in the transcript.
  if (raw?.type === 'system' && raw.subtype === 'compact_boundary') {
    const meta = raw.compact_metadata || raw.compactMetadata || {};
    return { type: 'context_reset', kind: 'native', agent, trigger: at(meta.trigger) || 'auto', preTokens: Number(meta.pre_tokens ?? meta.preTokens) || 0 };
  }
  // Surface failed Claude Code hooks so the user sees why a pre/post hook blocked or errored; silent successes stay quiet.
  if (raw?.type === 'system' && raw.subtype === 'hook_response') {
    const failed = raw.outcome === 'error' || (Number.isInteger(raw.exit_code) && raw.exit_code !== 0);
    if (!failed) return null;
    const label = at(raw.hook_name) || at(raw.hook_event) || 'hook';
    const detail = (at(raw.stderr) || at(raw.output) || at(raw.stdout)).trim().slice(0, 300);
    return { type: 'notice', text: detail ? `Hook failed (${label}): ${detail}` : `Hook failed (${label})`, agent };
  }
  // Remote Control bridge: ready / connected / disconnected / failed.
  if (raw?.type === 'system' && raw.subtype === 'bridge_state') return { type: 'remote_state', state: at(raw.state), agent };
  // init also names every slash command this session supports: the "/" menu's live source for Claude.
  if (raw?.type === 'system') {
    if (raw.subtype !== 'init' || !raw.session_id) return null;
    const session: NormalizedEvent = { type: 'session', sessionId: at(raw.session_id), agent };
    if (Array.isArray(raw.slash_commands)) session.slashCommands = raw.slash_commands;
    if (Array.isArray(raw.plugins) || Array.isArray(raw.mcp_servers)) {
      const names = (list: unknown): Array<{ name: string; status: string }> => (Array.isArray(list) ? list : [])
        .map((item: any) => (typeof item === 'string' ? { name: item, status: 'loaded' }
          : (typeof item?.name === 'string' ? { name: item.name, status: typeof item.status === 'string' ? item.status : 'loaded' } : null)))
        .filter((x): x is { name: string; status: string } => Boolean(x));
      session.claudeExtensions = { plugins: names(raw.plugins), mcps: names(raw.mcp_servers) };
    }
    return session;
  }
  // Claude's live plan usage, sent with every turn: the usage gauges' most exact source.
  if (raw?.type === 'rate_limit_event') { const windows = fromRateLimitEvent(raw); return windows ? { type: 'rate_limits', agent, windows } : null; }
  // Codex: top-level stream errors (e.g. `codex exec --json` reconnecting notices during a network drop).
  if (agent === 'codex' && raw?.type === 'error') {
    const message = at(raw.message || raw.error?.message).trim();
    if (!message) return null;
    if (/^Reconnecting\b/i.test(message)) return { type: 'notice', kind: 'reconnecting', text: message, agent };
    return { type: 'provider_notice', agent, text: message, warning: true };
  }
  // Codex: thread.started / turn.started / item.started|updated|completed / turn.completed
  if (typeof raw?.type === 'string' && /^(thread|turn|item)\./.test(raw.type)) {
    const item = raw.item || {};
    if (raw.type === 'thread.started') return raw.thread_id ? { type: 'session', sessionId: at(raw.thread_id), agent } : null;
    if (raw.type === 'turn.completed') return { type: 'turn_complete', agent };
    if (raw.type === 'turn.failed') return { type: 'delta', text: `Codex error: ${at(raw.error?.message) || 'turn failed'}`, model: agent, agent };
    if (item.type === 'reasoning' && raw.type === 'item.completed') return at(item.text) ? { type: 'thought', text: at(item.text), agent } : null; // P17-T
    if (item.type === 'agent_message' && raw.type === 'item.completed') return at(item.text) ? { type: 'delta', text: at(item.text), block: true, model: agent, agent } : null;
    if (item.type === 'command_execution') {
      // Codex wraps commands as "<powershell.exe>" -Command '<cmd>'; show the command.
      const command = at(item.command).replace(/^"[^"]*powershell\.exe"\s+-Command\s+'([\s\S]*)'$/i, '$1');
      return raw.type === 'item.started'
        ? { type: 'tool_start', toolId: at(item.id), name: 'bash', command, file: '', agent }
        : { type: 'tool_end', toolId: at(item.id), output: at(item.aggregated_output), error: typeof item.exit_code === 'number' && item.exit_code !== 0, ...(Number.isInteger(item.exit_code) ? { exitCode: item.exit_code } : {}), diff: '', agent };
    }
    if (item.type === 'file_change' && raw.type === 'item.completed') {
      const files = (item.changes || []).map((c: any) => `${c?.kind === 'add' ? 'added' : c?.kind === 'delete' ? 'deleted' : 'edited'} ${at(c?.path).split(/[\\/]/).pop()}`).filter(Boolean).join(', ');
      return { type: 'tool_start', toolId: at(item.id), name: 'edit', command: files, file: files, done: true, changes: item.changes || [], agent };
    }
    if (item.type === 'web_search') {
      const action = item.action && typeof item.action === 'object' ? item.action : {};
      const isFetch = ['open_page', 'openPage', 'find_in_page', 'findInPage'].includes(action.type);
      const queries = Array.isArray(action.queries) ? action.queries.map(at).filter((query: string) => query.trim()) : [];
      const command = isFetch
        ? at(action.url) || at(item.query) || at(action.pattern)
        : queries.join('\n') || at(action.query) || at(item.query) || at(action.url) || at(action.pattern);
      const name = isFetch ? 'web_fetch' : 'web_search';
      const start: NormalizedEvent = { type: 'tool_start', toolId: at(item.id), name, command, file: '', agent };
      if (raw.type === 'item.started') return start;
      if (raw.type !== 'item.completed') return null;
      const links: Array<{ title: string; url: string }> = [];
      const seen = new Set<string>();
      if (!isFetch && Array.isArray(item.results)) {
        for (const result of item.results.slice(0, 40)) {
          const url = externalResultUrl(result?.url);
          if (!url || seen.has(url)) continue;
          seen.add(url);
          links.push({ title: stripVTControlCharacters(at(result.title)).replace(/\s+/g, ' ').trim().slice(0, 200) || new URL(url).hostname, url });
          if (links.length === 8) break;
        }
      }
      const detail = links.length
        ? `Links: ${JSON.stringify(links)}`
        : [at(action.url), at(action.pattern) && `Find: ${at(action.pattern)}`].filter(Boolean).join('\n');
      return { type: 'tool_end', toolId: start.toolId, ...(command ? { name, command } : {}), output: detail, error: false, diff: '', fallbackStart: start, agent };
    }
    if (item.type === 'mcp_tool_call') {
      const server = at(item.server);
      const tool = at(item.tool) || at(item.name);
      const name = server && tool ? `mcp__${server}__${tool}` : tool || 'mcp';
      const args = item.arguments && typeof item.arguments === 'object' ? item.arguments : {};
      const command = toolTarget(args) || (Object.values(args).find((v): v is string => typeof v === 'string' && Boolean(v.trim())) || '');
      if (raw.type === 'item.started') return { type: 'tool_start', toolId: at(item.id), name, command, file: '', agent };
      const contentBlocks = item.result?.content;
      const images = extractInlineImages(contentBlocks);
      const structured = item.result?.structured_content ?? item.result?.structuredContent;
      const errText = at(item.error?.message) || (typeof item.error === 'string' ? item.error : '');
      const resultText = extractResultText(contentBlocks) || (structured != null ? JSON.stringify(structured, null, 2) : '');
      const output = errText || resultText;
      const error = Boolean(errText) || item.status === 'failed';
      return {
        type: 'tool_end',
        toolId: at(item.id),
        output,
        ...(images.length ? { images } : {}),
        error,
        diff: '',
        fallbackStart: { type: 'tool_start', toolId: at(item.id), name, command, file: '', agent },
        agent,
      };
    }
    if (item.type === 'todo_list') {
      const checklist = stepsChecklist(item.items);
      if (!checklist) return null;
      return {
        type: 'tool_start',
        toolId: at(item.id) || 'codex-todo',
        name: 'update_plan',
        command: stepsLabel(item.items) || 'Todo',
        output: checklist,
        done: raw.type === 'item.completed',
        update: true,
        agent,
      };
    }
    if (item.type === 'image_view') {
      const file = at(item.path);
      if (!file) return null;
      if (raw.type === 'item.started') return { type: 'tool_start', toolId: at(item.id), name: 'view_file', command: file, file, agent };
      return { type: 'tool_end', toolId: at(item.id), output: '', error: false, diff: '', fallbackStart: { type: 'tool_start', toolId: at(item.id), name: 'view_file', command: file, file, agent }, agent };
    }
    if (item.type === 'image_generation') {
      const prompt = at(item.revisedPrompt) || at(item.revised_prompt) || at(item.prompt);
      const savedPath = at(item.savedPath) || at(item.saved_path);
      const start: NormalizedEvent = { type: 'tool_start', toolId: at(item.id), name: 'generate_image', command: prompt, file: savedPath, imageGen: true, agent };
      if (raw.type === 'item.started') return start;
      const errText = typeof item.failure === 'string' ? item.failure : at(item.failure?.message) || at(item.failure?.reason) || (item.failure ? JSON.stringify(item.failure) : '');
      const error = Boolean(errText) || item.status === 'failed';
      const rawB64 = !savedPath && typeof item.result === 'string' ? item.result.trim() : '';
      const images: InlineImage[] = rawB64.length > 200 && /^[A-Za-z0-9+/=\s]+$/.test(rawB64.slice(0, 128))
        ? [{ data: rawB64, mediaType: rawB64.startsWith('/9j/') ? 'image/jpeg' : 'image/png' }]
        : [];
      return {
        type: 'tool_end',
        toolId: at(item.id),
        output: errText || savedPath || prompt || at(item.status),
        ...(savedPath ? { file: savedPath, generatedImage: savedPath } : {}),
        ...(images.length ? { images } : {}),
        imageGen: true,
        error,
        diff: '',
        fallbackStart: start,
        agent,
      };
    }
    if (item.type === 'collab_tool_call') {
      const action = at(item.tool) || 'agent';
      const name = /spawn/i.test(action) ? 'invoke_subagent' : 'manage_subagents';
      const receivers = Array.isArray(item.receiverThreadIds || item.receiver_thread_ids) ? (item.receiverThreadIds || item.receiver_thread_ids) : [];
      const command = at(item.prompt).split('\n')[0].slice(0, 120) || [action, ...receivers.map((id: unknown) => String(id).slice(0, 8))].filter(Boolean).join(' ');
      if (raw.type === 'item.started') return { type: 'tool_start', toolId: at(item.id), name, command, file: '', agent, collabItem: item };
      const states = item.agentsStates || item.agents_states;
      const rows = states && typeof states === 'object'
        ? Object.entries(states).map(([id, state]: [string, any]) => ({
          id: id.slice(0, 8),
          role: at(state?.name) || at(state?.role) || `Agent ${id.slice(0, 8)}`,
          status: at(state?.status) || (typeof state === 'string' ? state : 'done'),
          ...(at(state?.message) ? { summary: at(state.message).slice(0, 160) } : {}),
        }))
        : [];
      const output = rows.length ? JSON.stringify(rows) : at(item.status);
      const error = item.status === 'failed';
      return { type: 'tool_end', toolId: at(item.id), output, error, diff: '', fallbackStart: { type: 'tool_start', toolId: at(item.id), name, command, file: '', agent }, agent, collabItem: item };
    }
    if (item.type === 'plan') {
      if (raw.type === 'item.started') return { type: 'tool_start', toolId: at(item.id), name: 'EnterPlanMode', command: 'Plan', file: '', agent };
      const output = at(item.text);
      return output ? { type: 'tool_end', toolId: at(item.id), output, error: false, diff: '', fallbackStart: { type: 'tool_start', toolId: at(item.id), name: 'EnterPlanMode', command: 'Plan', file: '', agent }, agent } : null;
    }
    if (item.type === 'error') {
      const message = at(item.message).trim();
      if (!message) return null;
      if (/^Falling back from\b/i.test(message)) return { type: 'provider_notice', agent, text: message, detail: 4, warning: true };
      return { type: 'delta', text: `Codex error: ${message}`, model: agent, agent };
    }
    return null;
  }
  // agy (Gemini): {event:"init"|"step_update"|"result"}
  if (raw?.event === 'init') return raw.conversation_id ? { type: 'session', sessionId: at(raw.conversation_id), agent } : null;
  if (raw?.event === 'step_update') {
    const step = raw.step_update || {};
    if (step.step_type === 'checkpoint') {
      return step.state === 'DONE'
        ? { type: 'context_reset', kind: 'native', agent, trigger: 'auto', preTokens: Number(step.usage?.total_tokens) || 0 }
        : null;
    }
    if (step.step_type === 'error_message') {
      const msg = at(step.clankerError) || at(step.error) || at(step.error_message) || at(step.message);
      return msg ? { type: 'provider_notice', agent, text: msg.slice(0, 320), detail: 3, warning: true } : null;
    }
    if (step.step_type === 'tool') {
      const params = step.tool_info?.parameters || {};
      const toolId = `step-${step.step_index}`;
      // Headless agy can't wait for an answer: it resolves ask_question itself with "User Skipped" and keeps going.
      // So the questions become a card, and the engine ends the turn there (see consumeLine); the answer is the next turn.
      if (at(step.tool_name) === 'ask_question') {
        if (step.state !== 'ACTIVE') return null;
        const questions = agyQuestions(params.questions);
        if (!questions.length) return null;
        return { type: 'question_required', actionId: step.conversation_id ? `agy-${step.conversation_id}-${step.step_index}` : toolId, deferred: true, questions, agent };
      }
      const command = geminiToolTarget(step.tool_name, params);
      // view_file/list_dir keep their own names (read cards); only writes are edits.
      const name = step.tool_name === 'run_command' ? 'bash' : AGY_EDIT_TOOLS.test(at(step.tool_name)) ? 'edit' : at(step.tool_name) || 'tool';
      const checklist = name === 'update_steps' ? stepsChecklist(params.steps) : '';
      if (step.state === 'ACTIVE') return { type: 'tool_start', toolId, name, command, file: at(params.TargetFile) || (name === 'edit' ? command : ''), diff: name === 'edit' ? editDiff(params) : '', ...(checklist ? { checklist, output: checklist } : {}), ...(at(params.toolSummary) && at(params.toolSummary) !== command ? { summary: at(params.toolSummary).slice(0, 200) } : {}), agent };
      if (step.state === 'ERROR') return { type: 'tool_end', toolId, output: at(step.clankerOutput) || at(step.tool_info?.error?.message).split('\n')[0], error: true, diff: '', agent };
      return { type: 'tool_end', toolId, output: at(step.clankerOutput), diff: '', agent }; // clankerOutput: the step's result, read from agy's files (agy-step-output.js)
    }
    // P17-T: thought deltas. Field names not yet seen in a captured agy stream; both spellings accepted.
    const thought = at(step.thought_delta) || at(step.thinking_delta);
    if (thought) return { type: 'thought', text: thought, agent };
    return step.text_delta ? { type: 'delta', text: at(step.text_delta), step: step.step_index, model: agent, agent } : null;
  }
  if (raw?.event === 'result') {
    const r = raw.result || {};
    // A resumed conversation can answer only here, with no streamed text_delta steps.
    const response = at(r.response);
    if (r.status === 'ERROR') {
      const error = at(r.error) || 'turn failed';
      const limit = agyLimit(error);
      return { type: 'turn_complete', agent, response, ...(limit ? { limit, limitError: true } : { error }) };
    }
    // Headless agy can't prompt; anything it wasn't allowed to do is reported here.
    const denied = (r.denied_actions || []).map((d: any) => at(d.display_name) || at(d.action)).filter(Boolean);
    return denied.length ? { type: 'notice', text: `Gemini wasn't allowed to: ${denied.join(', ')}. Headless mode can't ask, so these were skipped.`, agent, then: 'turn_complete', response } : { type: 'turn_complete', agent, response };
  }
  return undefined;
}

/** Accepts evolving CLI NDJSON and returns every normalized event in order (usually 0 or 1, more for multi-block Claude turns). */
function normalizeEvents(raw: any, agent: string): NormalizedEvent[] {
  const vendor = vendorEvent(raw, agent);
  if (Array.isArray(vendor)) return vendor.filter(Boolean);
  if (vendor !== undefined) return vendor ? [vendor] : [];
  const type = String(raw?.type || raw?.event || raw?.kind || '').toLowerCase();
  const text = stringAt(raw, ['text', 'delta', 'content', 'message', 'output']);
  const tool = raw?.tool || raw?.tool_use || raw?.function || raw?.item;
  const name = stringAt(tool, ['name', 'tool_name']) || stringAt(raw, ['name', 'tool_name']);
  const command = stringAt(tool, ['command', 'input']) || stringAt(raw, ['command']);
  const file = stringAt(tool, ['file', 'path']) || stringAt(raw, ['file', 'path']);

  if (/approval|permission|confirm/.test(type) || raw?.requires_approval) {
    return [{ type: 'approval_required', actionId: String(raw.id || crypto.randomUUID()), description: text || command || 'Approve this agent action?', agent }];
  }
  if (/tool.*(start|begin)|function.*call/.test(type) || (name && (command || file))) {
    return [{ type: 'tool_start', name: name || 'bash', command, file, agent }];
  }
  if (/tool.*(end|result)|function.*result/.test(type)) {
    return [{ type: 'tool_end', output: text, diff: stringAt(raw, ['diff']), agent }];
  }
  if (/complete|done|turn_end|result/.test(type) && !text) return [{ type: 'turn_complete', agent }];
  if (text) return [{ type: 'delta', text, model: agent, agent }];
  return [];
}

/** Single-event view of normalizeEvents() for callers and tests expecting one object or null. */
function normalizeEvent(raw: any, agent: string): NormalizedEvent | null {
  return normalizeEvents(raw, agent)[0] ?? null;
}

// How each CLI reports a resume id it doesn't have (all three seen on a bogus
// id): Claude and Codex fail; agy only warns and starts an empty conversation.
const RESUME_FAILED = /No conversation found with session ID|no rollout found for thread id|conversation "[^"]*" not found|session "[^"]*" not found|no session found/i;

function codexResultText(label: string, result: unknown): string {
  if (result == null || (typeof result === 'object' && !Object.keys(result as Record<string, unknown>).length)) return `${label} completed.`;
  if (typeof result === 'string') return result;
  const json = JSON.stringify(result, (key, value) => /^(access|refresh|id)?_?token$|secret|password|api.?key|authorization/i.test(key) ? '[redacted]' : value, 2);
  return `${label}\n\n\`\`\`json\n${json}\n\`\`\``;
}

function reviewTarget(prompt: unknown): { type: 'custom'; instructions: string } | { type: 'uncommittedChanges' } {
  return String(prompt || '').trim()
    ? { type: 'custom', instructions: String(prompt).trim() }
    : { type: 'uncommittedChanges' };
}

class StreamEngine extends EventEmitter {
  backoffMs: number[];
  agyLimit: string | null;
  limitShown: boolean;
  cwd: string;
  attachmentsDir: string | null;
  knowledgeDirs: string[];
  hooksTrusted: boolean;
  keepAgyWarm: boolean;
  promptReactions: () => boolean;
  clankerTools: () => boolean;
  agyIdleMs: number;
  codexIdleMs: number;
  wrapSpawn: WrapSpawnFn | null;
  stopScope: StopScopeFn | null;
  spawn: SpawnFn;
  locate: (agent: string) => LocateResult;
  warmAgy: ManagedChildProcess | null;
  warmAgyTimer: ReturnType<typeof setTimeout> | null;
  codexIdleTimer: ReturnType<typeof setTimeout> | null;
  lastWarmAt: number;
  bridgeAgents: BridgeAgentsLike;
  bridgeTimer: ReturnType<typeof setInterval> | null;
  chatEnv: Record<string, string>;
  models: Record<string, string | undefined>;
  interactive: boolean;
  permissionMode: string | null;
  child: ManagedChildProcess | null;
  live: ManagedChildProcess | null;
  pendingControls: Map<string, PendingControl>;
  expectEcho: string | null;
  approvals: Map<string, PendingApproval>;
  agyEdits: Map<string, PendingAgyEdit>;
  agyQuestionReader: (conversationId: string | undefined, stepIndex: number) => Promise<unknown> | unknown;
  agyHome: string | undefined;
  agyThoughtReader: (conversationId: string | undefined, after: number, before: number) => AgyThoughtEntry[] | null | undefined;
  agyContextReader: (conversationId: string | undefined) => AgyContext | null | undefined;
  agyUsageReader: (conversationId: string | undefined, afterIdx: number) => AgyUsage | null | undefined;
  agyLatestIdxReader: (conversationId: string | undefined) => number;
  agyErrorReader: (conversationId: string | undefined, stepIndex: number, home?: string) => Promise<string | null | undefined> | string | null | undefined;
  agyErrorHangMs: number;
  costPricer: CostPricer;
  keyTurn: KeyTurnState | null;
  agyResultUsageByConv: Map<string, AgyUsage>;
  agyChecklists: Map<string, string>;
  startedToolIds: Set<string>;
  codexBases: Map<string, string>;
  turnBases: Map<string, string> | null;
  tokens: TokenAccumulator;
  subagentIds: Set<string>;
  subagentTaskIds: Map<string, string>;
  copilotSubagents: Map<string, string>;
  copilotSelectedSubagents: Map<string, { displayName: string; agentName: string; model: string; description: string }>;
  copilotLastSelectedSubagent: { displayName: string; agentName: string; model: string; description: string } | null;
  copilotSubagentModels: Map<string, string>;
  codexSubagentIds: Set<string>;
  codexStartedSubagentIds: Set<string>;
  backgroundCommands: Map<string, string>;
  toolTargetsById: Map<string, string>;
  taskLabels: Map<string, string>;
  agySubagentIds: Set<string>;
  agySubagents: AgySubagentsLike;
  codexServerFactory: (options: Record<string, unknown>) => CodexServerLike;
  codexServer: CodexServerLike | null;
  codexThreadId: string | null;
  codexTurnId: string | null;
  codexActive: boolean;
  codexGeneration: number;
  codexWriterWait: { since: number; retryAt: number } | null;
  preservingCodexWriterWait: boolean;
  codexAcceptEvents: boolean;
  codexInterrupting: Promise<void> | null;
  codexRetiredTurns: Set<string>;
  sessionName?: string;
  turn?: StreamTurnState | null;
  blockCount?: number;
  hadText?: boolean;
  lastTextKey?: string | null;
  sawOutput?: boolean;
  turnUnrendered?: Set<string>;
  unrecognizedLines?: number;
  codexServerAccount?: string | null;
  codexServerCompactAtTokens?: number;
  codexCompactionAnnounced?: boolean;
  codexTurnBase?: Record<string, number> | null;
  codexError?: string;
  codexErrorInfo?: unknown;
  codexPeakPrompt?: number;
  retryTimer?: ReturnType<typeof setTimeout> | null;
  turnApiKeyId?: string | null;
  groqTurn?: Record<string, never> | null;
  lingering?: ManagedChildProcess | null;
  editCache?: Map<string, string>;
  turnStartedAt?: number;
  contextSeen?: boolean;
  lastContextTokens?: number;
  resumeRetry?: StartOptions | null;
  fallback?: Omit<StartOptions, 'model' | 'effort'> | null;
  agySubagentRoles?: Map<string, string>;
  reactionToolIds?: Set<string>;
  presentToolIds?: Set<string>;
  inlineReactionScanner: InlineReactionScannerLike;
  stripLeadingNewlinesAfterReact: boolean;

  /**
   * `interactive`: a person is watching this engine's chat window, so Claude
   * runs with --permission-prompt-tool stdio and waits for the Allow/Deny and
   * question cards to be answered. The scheduler's unattended engine keeps
   * it off (auto mode, never blocks on a click).
   */
  constructor({ cwd, attachmentsDir = null, chatId = null, models = {}, interactive = false, permissionMode = null, keepAgyWarm = true, promptReactions = null, clankerTools = null, agyIdleMs = AGY_IDLE_MS, codexIdleMs = CODEX_IDLE_MS, backoffMs = BACKOFF_MS, wrapSpawn = null, stopScope = null, spawnImpl = spawn, locateImpl = locate, codexServerFactory = (options) => new CodexAppServer(options), agyQuestionReader = readQuestion, agyThoughtReader = readThoughts, agyContextReader = readContext, agyUsageReader = readCallUsage, agyLatestIdxReader = readLatestCallIdx, agyErrorReader = null, agyErrorHangMs = AGY_ERROR_HANG_MS, costPricer = defaultTurnCost, agyHome = undefined, pollBridgeAgents = true }: StreamEngineOptions = {}) {
    super();
    this.backoffMs = Array.isArray(backoffMs) ? backoffMs : BACKOFF_MS;
    this.agyLimit = null; // the quota failure this process reported on stderr
    this.limitShown = false; // ... and whether the reply already says so
    this.cwd = cwd || process.cwd();
    this.attachmentsDir = attachmentsDir || null;
    this.hooksTrusted = false; // the project's `run` hooks may start commands (extension.ts: the repo is trusted)
    this.knowledgeDirs = []; // knowledge-base clones linked to the chat's project (lib/knowledge.js), set before each turn
    this.keepAgyWarm = keepAgyWarm !== false;
    // Gives Claude the built-in `react` tool (lib/reaction-mcp.js); a function so a settings change applies to the next turn.
    this.promptReactions = typeof promptReactions === 'function' ? promptReactions : () => promptReactions === true;
    this.clankerTools = typeof clankerTools === 'function' ? clankerTools : () => clankerTools ?? this.promptReactions();
    this.inlineReactionScanner = new InlineReactionScanner();
    this.stripLeadingNewlinesAfterReact = false;
    this.agyIdleMs = Number.isFinite(agyIdleMs) ? agyIdleMs : AGY_IDLE_MS;
    this.codexIdleMs = Number.isFinite(codexIdleMs) ? codexIdleMs : CODEX_IDLE_MS;
    this.wrapSpawn = wrapSpawn;
    this.stopScope = stopScope;
    this.spawn = spawnImpl;
    this.locate = locateImpl;
    this.warmAgy = null; // persistent agy stream-json process reused across turns
    this.warmAgyTimer = null; // idle TTL timer that closes warmAgy to save RAM
    this.codexIdleTimer = null; // idle TTL timer that closes codexServer to save RAM
    this.lastWarmAt = 0;
    if (pollBridgeAgents) {
      const { BridgeAgents } = require('./bridge-agents.ts') as {
        BridgeAgents: new (chatId: string | null, emit: (event: Record<string, unknown>) => void) => BridgeAgentsLike;
      };
      this.bridgeAgents = new BridgeAgents(chatId, (event) => this.emit('event', event));
      this.bridgeTimer = setInterval(() => this.bridgeAgents.poll(this.cwd), 2000);
      this.bridgeTimer.unref();
    } else {
      // Delegated engine (e.g. RustStreamEngine's lazy Node fallback): parent owns BridgeAgents polling for this chatId.
      this.bridgeAgents = { active: false, poll() {} };
      this.bridgeTimer = null;
    }
    this.chatEnv = chatId ? { CLANKER_CHAT_ID: chatId } : {};
    this.models = models;
    this.interactive = interactive;
    this.permissionMode = permissionMode; // 'ask' | 'auto' | 'fullAccess' | null
    this.child = null;
    this.live = null; // the Remote Control process, while one is on
    this.pendingControls = new Map(); // our control_request ids -> { resolve, reject }
    this.expectEcho = null; // the last panel message sent to the live process, until Claude echoes it
    this.approvals = new Map(); // actionId -> { child, input, suggestions, kind }
    this.agyEdits = new Map(); // toolId -> { event, file, before }: a Gemini edit waiting for its diff
    this.agyQuestionReader = agyQuestionReader;
    this.agyHome = agyHome; // where ~/.gemini is (tests point it elsewhere)
    this.agyThoughtReader = agyThoughtReader;
    this.agyContextReader = agyContextReader;
    this.agyUsageReader = agyUsageReader;
    this.agyLatestIdxReader = agyLatestIdxReader;
    this.agyErrorReader = agyErrorReader || ((conversationId, stepIndex, home) => agyStepOutput.readStepError(conversationId, stepIndex, { home: home || this.agyHome }));
    this.agyErrorHangMs = Number.isFinite(agyErrorHangMs) && agyErrorHangMs > 0 ? agyErrorHangMs : AGY_ERROR_HANG_MS;
    this.costPricer = costPricer;
    this.keyTurn = null;
    this.agyResultUsageByConv = new Map(); // conversationId -> last cumulative agy result.usage (fallback delta only)
    this.agyChecklists = new Map(); // toolId -> checklist body (update_steps / TodoWrite / update_todo), preserved on tool_end
    this.startedToolIds = new Set(); // toolIds that emitted tool_start this turn, so completed-only items synthesize a card cleanly
    this.codexBases = new Map(); // repo root -> snapshot, for Codex's per-edit diffs
    this.turnBases = null; // repo root -> snapshot as the turn began, and when (ms): what Undo turn restores
    this.tokens = noTokens();
    this.subagentIds = new Set(); // Agent/Task tool_use ids still running (background ones outlive their call)
    this.subagentTaskIds = new Map(); // Claude task_id -> spawning tool_use_id
    this.copilotSubagents = new Map(); // Copilot's envelope agent id -> spawning tool call
    this.copilotSelectedSubagents = new Map();
    this.copilotLastSelectedSubagent = null;
    this.copilotSubagentModels = new Map();
    this.codexSubagentIds = new Set(); // active Codex collab child thread ids
    this.codexStartedSubagentIds = new Set(); // Codex collab child thread ids that already emitted subagent_start
    this.backgroundCommands = new Map(); // tool_use id -> CLI task id (Bash/Monitor jobs also resume the conversation)
    this.toolTargetsById = new Map(); // tool_use id -> command/description, so TaskStop can name the task while it runs
    this.taskLabels = new Map(); // CLI task id -> command/description of that background task
    this.agySubagentIds = new Set(); // viewer ids of the agy subagents already launched in this engine
    this.agySubagents = new AgySubagents({ emit: (event) => this.emit('event', { ...event, agent: 'gemini' }), describe: (name, params) => geminiToolTarget(name, params) });
    this.codexServerFactory = codexServerFactory;
    this.codexServer = null;
    this.codexThreadId = null;
    this.codexTurnId = null;
    this.codexActive = false;
    this.codexGeneration = 0;
    this.codexWriterWait = null;
    this.preservingCodexWriterWait = false;
    this.codexAcceptEvents = false;
    this.codexInterrupting = null;
    this.codexRetiredTurns = new Set();
  }

  effectivePermissionMode(agent: string, override: string | null = null): string {
    const mode = override || this.permissionMode;
    if (mode) return mode;
    // No setting reached this turn. Never read that as permission for everything.
    return agent === 'claude' ? 'auto' : 'ask';
  }

  /** Normalized agy --effort flag, omitted when the model id already bakes in any effort level (e.g. gemini-4-neon-high). */
  agyEffortFlag(model: string | null | undefined, effort: string | null | undefined): string | null {
    const level = String(effort || '').trim().toLowerCase();
    if (!AGY_EFFORTS.has(level)) return null;
    if (model && /-(?:minimal|low|medium|high|xhigh|max)$/i.test(String(model).trim())) return null;
    return level;
  }

  /** Directories agy needs workspace access to: the project cwd, external attachment folders and linked knowledge bases. */
  agyAddDirs(attachments: string[] = []): string[] {
    const dirs: string[] = [];
    const seen = new Set<string>();
    const add = (dir: string | null | undefined): void => {
      if (!dir) return;
      const resolved = path.resolve(dir);
      const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (seen.has(key)) return;
      seen.add(key);
      dirs.push(dir);
    };
    add(this.cwd);
    if (this.attachmentsDir && !isInsideDir(this.attachmentsDir, this.cwd)) add(this.attachmentsDir);
    for (const dir of this.knowledgeDirs || []) add(dir);
    for (const file of attachments || []) {
      if (typeof file !== 'string' || !file.trim()) continue;
      const parent = path.dirname(path.resolve(this.cwd, file));
      if (!isInsideDir(parent, this.cwd)) add(parent);
    }
    return dirs;
  }

  /** `choice` = { model, effort } from the composer picker; the configured default otherwise. */
  commandFor(agent: string, prompt: string, attachments: string[] = [], choice: CommandChoice = {}): CommandSpec {
    const effort = choice.effort || null;
    const resume = choice.resume || null;
    const model = choice.model || this.models[agent] || defaultModel(agent)?.model;
    const fullPrompt = attachmentPrompt(prompt, attachments);
    const command = this.locate(agent).path;
    const provider = providers.get(agent);
    if (typeof provider?.commandFor === 'function') {
      const permissionMode = this.effectivePermissionMode(agent, choice.permissionMode);
      return provider.commandFor({
        command,
        prompt,
        fullPrompt,
        attachments,
        model,
        effort,
        resume,
        permissionMode,
        cwd: this.cwd,
        interactive: this.interactive,
        promptReactions: Boolean(this.promptReactions()),
        clankerTools: Boolean(this.clankerTools()),
        choice,
      });
    }
    // Flags verified against each CLI's own --help (claude 2.1, codex exec,
    // agy). The prompt always goes over stdin, which is then closed.
    if (agent === 'gemini') {
      const permMode = this.effectivePermissionMode('gemini', choice.permissionMode);
      const permArgs = permMode === 'fullAccess' ? ['--dangerously-skip-permissions']
        : permMode === 'auto' ? ['--mode', 'auto']
        : ['--mode', 'accept-edits'];
      const effortFlag = this.agyEffortFlag(model, effort);
      const effortArgs = effortFlag ? ['--effort', effortFlag] : [];
      const addDirs = this.agyAddDirs(attachments);
      const addDirArgs = addDirs.flatMap((dir) => ['--add-dir', dir]);
      const isCompacting = Boolean(choice.compact || choice.autoCompact);
      // Gemini 4 Neon on one of the user's own API keys (gemini-api-keys.js): that key, and the API provider setting, for this process only.
      const api = choice.keyPlan !== undefined ? choice.keyPlan : geminiApiKeys()?.plan(model, choice.billing);
      const telemetryArgs = [...cliTelemetry('gemini').args];
      let settings: Record<string, unknown> = {};
      const settingsAt = telemetryArgs.indexOf('--settings');
      if (settingsAt >= 0) { try { settings = JSON.parse(telemetryArgs[settingsAt + 1]); } catch {} telemetryArgs.splice(settingsAt, 2); }
      if (api?.use) settings = { ...settings, modelProvider: 'gemini' };
      const settingsArgs = Object.keys(settings).length ? ['--settings', JSON.stringify(settings)] : [];
      // agy's stream-json input is {"event":"user","message":{"content":...}}.
      // --add-dir: without it agy runs its shell and resolves relative paths in its own scratch
      // folder (~/.gemini/antigravity-cli/scratch), not the project, even though init reports the cwd.
      return {
        command,
        args: [...telemetryArgs, ...settingsArgs, '--input-format', 'stream-json', '--output-format', 'stream-json', ...(model ? ['--model', model] : []), ...effortArgs, ...permArgs, ...addDirArgs, ...(resume ? ['--conversation', resume] : [])],
        input: JSON.stringify({ event: 'user', message: { content: fullPrompt } }) + '\n',
        keepStdinOpen: Boolean(this.keepAgyWarm && !isCompacting),
        addDirs,
        ...(api?.use ? { env: { GEMINI_API_KEY: api.key }, apiKeyId: api.id } : {}),
        agyWarmConfig: {
          account: accountId('gemini'),
          apiKeyId: api?.use ? (api.id || null) : null,
          model: model || '',
          effort: effortFlag,
          permissionMode: permMode,
          cwd: path.resolve(this.cwd),
          addDirs: new Set(addDirs.map((dir) => (process.platform === 'win32' ? path.resolve(dir).toLowerCase() : path.resolve(dir)))),
        },
      };
    }
    if (agent === 'claude') {
      // -p reads the prompt from stdin; stream-json output needs --verbose.
      // A bare "claude" model setting means "the account default".
      const permMode = this.effectivePermissionMode('claude', choice.permissionMode);
      // --name is what `claude --resume` shows for the session; without it a headless session is listed by its first prompt.
      const name = String(this.sessionName || '').replace(/[\r\n"%^&|<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
      // Both flags take several values: they come before --model so they never swallow another argument.
      // Only tools that change nothing run without a permission prompt, and the module one, which asks on its own card.
      const reactions = Boolean(this.promptReactions());
      const reactionArgs = this.clankerTools()
        ? ['--mcp-config', reactionMcpConfigFile({ react: reactions }), '--allowedTools', ...(reactions ? [QUALIFIED_REACTION_TOOL] : []), QUALIFIED_PRESENT_TOOL, QUALIFIED_INSPECT_TOOL, QUALIFIED_MODULE_TOOL]
        : [];
      // Knowledge bases (lib/knowledge.js) are readable without a permission prompt; --add-dir takes several values, so it
      // also comes before --model.
      const knowledgeArgs = this.knowledgeDirs?.length ? ['--add-dir', ...this.knowledgeDirs] : [];
      // The project's PreToolUse rules, asked before every tool call in every permission mode (lib/command-guard.ts).
      const guardFile = claudeGuardFile(this.cwd, { trusted: this.hooksTrusted });
      const guardArgs = guardFile ? ['--settings', guardFile] : [];
      const modelArgs = [...reactionArgs, ...knowledgeArgs, ...guardArgs, ...(model && model !== 'claude' ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []), ...(resume ? ['--resume', resume] : []), ...(name ? ['--name', name] : [])];
      const claudeEnv = process.env.CLAUDE_CODE_FORWARD_SUBAGENT_TEXT === undefined
        && accountEnv('claude')?.CLAUDE_CODE_FORWARD_SUBAGENT_TEXT === undefined
        && this.chatEnv?.CLAUDE_CODE_FORWARD_SUBAGENT_TEXT === undefined
        ? { CLAUDE_CODE_FORWARD_SUBAGENT_TEXT: '1' }
        : undefined;
      if (permMode === 'fullAccess' && !choice.planMode) {
        if (this.interactive) {
          return {
            command,
            args: ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions', ...modelArgs],
            input: JSON.stringify({ type: 'user', message: { role: 'user', content: fullPrompt } }) + '\n',
            keepStdinOpen: true,
            ...(claudeEnv ? { env: claudeEnv } : {}),
          };
        }
        return { command, args: ['-p', '--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions', ...modelArgs], input: fullPrompt + '\n', ...(claudeEnv ? { env: claudeEnv } : {}) };
      }
      const permFlag = choice.planMode ? 'plan' : (permMode === 'ask' ? 'manual' : 'auto');
      if (this.interactive) {
        // Stdin stays open for control_responses until the result event.
        return {
          command,
          args: ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-mode', permFlag, '--permission-prompt-tool', 'stdio', ...modelArgs],
          input: JSON.stringify({ type: 'user', message: { role: 'user', content: fullPrompt } }) + '\n',
          keepStdinOpen: true,
          ...(claudeEnv ? { env: claudeEnv } : {}),
        };
      }
      return { command, args: ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', permFlag, ...modelArgs], input: fullPrompt + '\n', ...(claudeEnv ? { env: claudeEnv } : {}) };
    }
    const telemetryArgs = cliTelemetry('codex').args;
    const effortArgs = effort ? ['-c', `model_reasoning_effort="${effort}"`] : [];
    const modelArgs = model ? ['-m', model] : [];
    // Composer slash actions are discovered from this installed CLI's own
    // `codex exec --help`, then run through its native JSONL subcommand.
    if (choice.codexCommand) {
      return {
        command,
        args: ['exec', choice.codexCommand, ...(choice.codexCommandArgs || []), '--json', '--skip-git-repo-check', ...telemetryArgs, ...modelArgs, ...effortArgs, ...(fullPrompt ? ['-'] : [])],
        input: fullPrompt ? `${fullPrompt}\n` : '',
      };
    }
    const permMode = this.effectivePermissionMode('codex', choice.permissionMode);
    const sandboxArgs = permMode === 'fullAccess' ? ['--sandbox', 'danger-full-access'] : ['--sandbox', 'workspace-write'];
    const autoArgs = permMode === 'auto' ? ['--approve-for-me'] : [];
    const approvalArgs = ['-c', `approval_policy="${permMode === 'fullAccess' ? 'never' : 'on-request'}"`, '-c', `approvals_reviewer="${permMode === 'auto' ? 'auto_review' : 'user'}"`];
    // `exec resume` takes config overrides but has no --sandbox or --approve-for-me flags.
    if (resume) return { command, args: ['exec', 'resume', resume, '--json', '-c', `sandbox_mode="${permMode === 'fullAccess' ? 'danger-full-access' : 'workspace-write'}"`, ...approvalArgs, '--skip-git-repo-check', ...telemetryArgs, ...modelArgs, ...effortArgs, '-'], input: fullPrompt + '\n' };
    return { command, args: ['exec', '--json', ...sandboxArgs, ...autoArgs, ...approvalArgs, '--skip-git-repo-check', ...telemetryArgs, ...modelArgs, ...effortArgs, '-'], input: fullPrompt + '\n' };
  }

  getCodexServer(profile: CodexProfile = { id: accountId('codex'), env: accountEnv('codex') }, compactAtTokens: unknown = 0): CodexServerLike {
    const active = profile.id;
    const tokens = normalizeCompactAtTokens(compactAtTokens);
    clearTimeout(this.codexIdleTimer ?? undefined);
    this.codexIdleTimer = null;
    if (this.codexServer && this.codexServerAccount === active && this.codexServerCompactAtTokens === tokens) return this.codexServer;
    const previous = this.codexServer;
    this.codexServer = null;
    this.codexThreadId = null;
    previous?.dispose();
    const server = this.codexServerFactory({
      cwd: this.cwd,
      compactAtTokens: tokens,
      env: prepareCliEnv({ ...process.env, ...cliTelemetry('codex').env, ...this.chatEnv, ...profile.env }),
      wrapSpawn: this.wrapSpawn,
      stopScope: this.stopScope,
      killTree: (child: ManagedChildProcess | null) => killTree(child, execFile, { stopScope: this.stopScope }),
    });
    server.on('notification', (message: any) => { if (this.codexServer === server) this.handleCodexNotification(message); });
    server.on('request', (message: any) => { if (this.codexServer === server) this.handleCodexRequest(message); });
    server.on('diagnostic', (text: string) => this.emit('diagnostic', { agent: 'codex', text, timestamp: new Date().toISOString() }));
    server.on('close', (error: Error | undefined) => {
      if (this.codexServer !== server) return;
      clearTimeout(this.codexIdleTimer ?? undefined);
      this.codexIdleTimer = null;
      this.codexServer = null;
      this.codexServerAccount = null;
      this.codexThreadId = null;
      if (this.codexActive) this.finishCodexTurn(error?.message || 'Codex App Server closed unexpectedly');
    });
    this.codexServer = server;
    this.codexServerAccount = active;
    this.codexServerCompactAtTokens = tokens;
    return server;
  }

  armCodexIdle(server: CodexServerLike | null = this.codexServer): void {
    if (!server || this.codexServer !== server || this.codexActive) return;
    this.lastWarmAt = Date.now();
    clearTimeout(this.codexIdleTimer ?? undefined);
    this.codexIdleTimer = null;
    if (!(this.codexIdleMs > 0)) return;
    this.codexIdleTimer = setTimeout(() => {
      if (this.codexServer === server && !this.codexActive) this.closeIdleCodex(server);
    }, this.codexIdleMs);
    this.codexIdleTimer.unref?.();
  }

  closeIdleCodex(server: CodexServerLike | null = this.codexServer): boolean {
    if (!server || this.codexActive) return false;
    if (this.codexServer === server) {
      clearTimeout(this.codexIdleTimer ?? undefined);
      this.codexIdleTimer = null;
      this.codexServer = null;
      this.codexServerAccount = null;
      this.codexThreadId = null;
    }
    server.dispose();
    return true;
  }

  resetCodexTurn(turn: StreamTurnState): void {
    const recovering = (turn.attempt || 0) > 0 && this.turn?.agent === 'codex';
    this.turn = turn;
    if (!recovering) this.tokens = noTokens();
    this.blockCount = 0;
    if (!recovering) this.hadText = false;
    this.lastTextKey = this.hadText ? 'retry' : null;
    this.sawOutput = false;
    this.turnUnrendered = new Set();
    this.startedToolIds = new Set();
    this.unrecognizedLines = 0;
    this.agyLimit = null;
    this.limitShown = false;
    this.codexTurnId = null;
    if (!recovering) this.codexCompactionAnnounced = false;
    if (!recovering) this.codexTurnBase = null; // preserve the thread baseline across recovery attempts
    this.codexError = '';
    this.codexErrorInfo = null;
    if (!recovering) this.codexPeakPrompt = 0; // the largest prompt across all attempts decides pricing
    if (!recovering) {
      this.codexSubagentIds.clear();
      this.codexStartedSubagentIds.clear();
    }
    this.codexActive = true;
    this.codexAcceptEvents = !this.codexInterrupting;
    this.approvals.clear();
    this.inlineReactionScanner.reset();
    this.stripLeadingNewlinesAfterReact = false;
    this.codexBases = repoSnapshots(this.cwd);
  }

  async ensureCodexThread(server: CodexServerLike, { resume, model, permissionMode = null }: { resume?: string | null; model?: string | null; permissionMode?: string | null } = {}): Promise<string> {
    const permMode = this.effectivePermissionMode('codex', permissionMode);
    const sandbox = permMode === 'fullAccess' ? 'danger-full-access' : 'workspace-write';
    const approvalPolicy = permMode === 'fullAccess' ? 'never' : (this.interactive ? 'on-request' : 'never');
    const common = {
      cwd: this.cwd,
      model,
      sandbox,
      approvalPolicy,
      ...(permMode === 'auto' ? { approvalsReviewer: 'auto_review' } : (permMode === 'ask' ? { approvalsReviewer: 'user' } : {})),
      ...(this.clankerTools() ? { config: codexMcpConfig({ react: false, ui: false }) } : {}),
    };
    if (resume && this.codexThreadId !== resume) {
      const result = await server.request('thread/resume', { threadId: resume, ...common });
      this.codexThreadId = result?.thread?.id || resume;
    } else if (!this.codexThreadId) {
      const result = await server.request('thread/start', common);
      this.codexThreadId = result?.thread?.id;
    }
    if (!this.codexThreadId) throw new Error('Codex App Server did not return a thread id');
    this.consumeLine(JSON.stringify({ type: 'thread.started', thread_id: this.codexThreadId }), 'codex');
    return this.codexThreadId;
  }

  startCodex({ prompt, attachments = [], model, effort, resume = null, freshPrompt = null, codexCommand = null, attempt = 0, permissionMode = null, compact = false, autoCompact = false, writerWaiting = false, compactAtTokens = 0, codexProfile = { id: accountId('codex'), env: accountEnv('codex') } }: StartCodexOptions): null {
    this.cancel();
    const interrupting = this.codexInterrupting;
    const generation = ++this.codexGeneration;
    const turn: StreamTurnState = { agent: 'codex', prompt, attachments, model, effort, resume, freshPrompt, codexCommand, attempt, permissionMode, compact: Boolean(compact), autoCompact: Boolean(autoCompact), writerWaiting, compactAtTokens, codexProfile };
    this.resetCodexTurn(turn);
    const run = async (): Promise<void> => {
      let attemptedThreadId: string | null = null;
      try {
        if (interrupting) await interrupting;
        if (generation !== this.codexGeneration || !this.codexActive) return;
        const server = this.getCodexServer(codexProfile, compactAtTokens);
        this.codexAcceptEvents = true;
        await server.connect();
        if (generation !== this.codexGeneration || !this.codexActive) return;
        try { await this.ensureCodexThread(server, { resume, model, permissionMode }); }
        catch (error: any) {
          if (/already has an active writer/i.test(error.message)
              || !resume || !/missing session/i.test(error.message) && !RESUME_FAILED.test(error.message)) throw error;
          this.codexThreadId = null;
          this.emit('event', { type: 'context_reset', kind: 'resume', agent: 'codex' });
          await this.ensureCodexThread(server, { resume: null, model, permissionMode });
          if (freshPrompt) turn.prompt = freshPrompt;
        }
        if (generation !== this.codexGeneration || !this.codexActive) return;
        if (codexCommand) await this.runCodexCommand(server, codexCommand, turn.prompt, generation);
        else {
          const permMode = this.effectivePermissionMode('codex', permissionMode);
          const sandboxPolicy = permMode === 'fullAccess'
            ? { type: 'dangerFullAccess' }
            : { type: 'workspaceWrite', writableRoots: [this.cwd], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
          const approvalPolicy = permMode === 'fullAccess' ? 'never' : (this.interactive ? 'on-request' : 'never');
          attemptedThreadId = this.codexThreadId;
          const result = await server.request('turn/start', {
            threadId: attemptedThreadId,
            input: codexAttachmentInput(turn.prompt, attachments),
            cwd: this.cwd,
            model,
            ...(effort ? { effort } : {}),
            approvalPolicy,
            sandboxPolicy,
            ...(permMode === 'auto' ? { approvalsReviewer: 'auto_review' } : (permMode === 'ask' ? { approvalsReviewer: 'user' } : {})),
          });
          if (generation !== this.codexGeneration || !this.codexActive) {
            if (result?.turn?.id) this.codexRetiredTurns.add(result.turn.id);
            return;
          }
          this.codexTurnId = result?.turn?.id || this.codexTurnId;
          this.setCodexWriterWait(null);
          // Codex can fold new input into the interrupted native turn. An
          // accepted start makes that returned id current again.
          if (this.codexTurnId) this.codexRetiredTurns.delete(this.codexTurnId);
        }
      } catch (error: any) {
        if (generation !== this.codexGeneration || !this.codexActive) return;
        if (!codexCommand && /already has an active writer/i.test(error.message) && !this.sawOutput && !this.codexTurnId) {
          // A different app can hold the writer lease even when its last answer is complete. No input was accepted here.
          this.codexActive = false;
          this.codexAcceptEvents = false;
          if (attemptedThreadId) turn.resume = attemptedThreadId;
          this.codexThreadId = null;
          const now = Date.now();
          const since = this.codexWriterWait?.since ?? now;
          const delay = now - since >= 60_000 ? 15_000 : 5_000;
          this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            if (generation !== this.codexGeneration) return;
            // Keep the factual wait across the synchronous retry setup only.
            // New sends and Stop still clear it through cancel().
            this.preservingCodexWriterWait = true;
            try { this.startCodex({ ...turn, writerWaiting: true }); }
            finally { this.preservingCodexWriterWait = false; }
          }, delay);
          this.setCodexWriterWait({ since, retryAt: now + delay });
          if (!writerWaiting) this.emit('event', { type: 'notice', agent: 'codex', text: 'This conversation is open in another Codex app. Close it in that app, or quit the app if the lock stays. Your prompt is kept. Clanker retries without touching the other session. Stop cancels this waiting send.' });
          return;
        }
        if (error?.code === 'CODEX_BINARY_MISSING') {
          const { checked } = locate('codex');
          this.emit('event', { type: 'binary_missing', agent: 'codex', checked });
          this.finishCodexTurn();
        } else this.finishCodexTurn(error.message);
      }
    };
    queueMicrotask(run);
    return null;
  }

  setCodexWriterWait(wait: { since: number; retryAt: number } | null): void {
    if (this.codexWriterWait === wait) return;
    this.codexWriterWait = wait;
    this.emit('event', { type: 'codexWriterWait', agent: 'codex', wait });
  }

  async runCodexCommand(server: CodexServerLike, name: string, prompt: string, generation: number): Promise<void> {
    const threadId = this.codexThreadId;
    if (name === 'review') {
      const result = await server.request('review/start', { threadId, target: reviewTarget(prompt), delivery: 'inline' });
      if (generation !== this.codexGeneration || !this.codexActive) {
        if (result?.turn?.id) this.codexRetiredTurns.add(result.turn.id);
        return;
      }
      this.codexTurnId = result?.turn?.id || this.codexTurnId;
      return;
    }
    const label = `/${name}`;
    let result: unknown;
    if (name === 'goal') {
      const value = String(prompt || '').trim();
      if (/^(clear|none|off)$/i.test(value)) result = await server.request('thread/goal/clear', { threadId });
      else if (value) result = await server.request('thread/goal/set', { threadId, objective: value, status: 'active' });
      else result = await server.request('thread/goal/get', { threadId });
    } else if (name === 'status') {
      const [goal, usage, rateLimits] = await Promise.all([
        server.request('thread/goal/get', { threadId }),
        server.request('account/usage/read', null),
        server.request('account/rateLimits/read', null),
      ]);
      result = { threadId, goal: goal?.goal || null, usage, rateLimits };
    } else {
      const calls: Record<string, [string, unknown]> = {
        model: ['model/list', {}], skills: ['skills/list', { cwds: [this.cwd] }],
        mcp: ['mcpServerStatus/list', { threadId }], hooks: ['hooks/list', { cwds: [this.cwd] }],
        plugins: ['plugin/list', { cwds: [this.cwd] }], apps: ['app/list', { threadId }],
        permissions: ['permissionProfile/list', { cwd: this.cwd }], experimental: ['experimentalFeature/list', { threadId }],
        usage: ['account/usage/read', null],
      };
      const call = calls[name];
      if (!call) throw new Error(`Unsupported Codex command: /${name}`);
      result = await server.request(call[0], call[1]);
      if (name === 'usage') result = { usage: result, rateLimits: await server.request('account/rateLimits/read', null) };
    }
    if (generation !== this.codexGeneration || !this.codexActive) return;
    this.consumeLine(JSON.stringify({ __appServer: true, method: 'item/agentMessage/delta', params: { delta: codexResultText(label, result) } }), 'codex');
    this.finishCodexTurn();
  }

  retireCodexTurn(turnId: string | null | undefined): void {
    if (!turnId) return;
    this.codexRetiredTurns.add(turnId);
    while (this.codexRetiredTurns.size > 64) {
      const oldest = this.codexRetiredTurns.values().next().value;
      if (oldest !== undefined) this.codexRetiredTurns.delete(oldest);
    }
  }

  handleCodexNotification(message: { method: string; params?: Record<string, any> }): void {
    const { method, params = {} } = message;
    const turnId = params.turnId || params.turn?.id || null;
    if (params.threadId && this.codexStartedSubagentIds.has(params.threadId) && params.threadId !== this.codexThreadId) {
      this.consumeCodexChildThreadLine({ __appServer: true, method, params });
      return;
    }
    if (params.threadId && this.codexThreadId && params.threadId !== this.codexThreadId) return;
    if (turnId && (!this.codexAcceptEvents || this.codexRetiredTurns.has(turnId) || (this.codexTurnId && this.codexTurnId !== turnId))) return;
    // Codex can compact a long thread mid-turn. Record the event once per turn.
    if ((method === 'thread/compacted' || (method === 'item/started' && params.item?.type === 'contextCompaction')) && this.codexActive && !this.codexCompactionAnnounced) {
      this.codexCompactionAnnounced = true;
      this.emit('event', { type: 'context_reset', kind: 'native', agent: 'codex', trigger: 'auto', preTokens: this.lastContextTokens || 0 });
    }
    if (method === 'turn/started') {
      this.setCodexWriterWait(null);
      this.codexTurnId = params.turn?.id || this.codexTurnId;
      this.codexBases = repoSnapshots(this.cwd);
    }
    if (method === 'thread/tokenUsage/updated') {
      const usage = params.tokenUsage || {};
      const last = usage.last || {};
      const total = usage.total || {};
      if (usage.modelContextWindow && last.totalTokens) this.emit('event', { type: 'usage', agent: 'codex', contextTokens: last.totalTokens, contextWindow: Number(usage.modelContextWindow) });
      if (total.totalTokens) {
        // `total` is the whole thread's, resumed history included. The turn began where the first update's total, less that
        // update's own request (`last`), stood; what has been drawn since is this turn's.
        const take = (u: Record<string, unknown> | undefined, k: string): number => Number(u?.[k]) || 0;
        this.codexTurnBase ||= Object.fromEntries(['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens', 'totalTokens'].map((k) => [k, take(total, k) - take(last, k)]));
        const turnBase = this.codexTurnBase;
        const turn = Object.fromEntries(Object.keys(turnBase).map((k) => [k, Math.max(0, take(total, k) - turnBase[k])]));
        // OpenAI counts cached and cache-write tokens inside input; reasoning tokens are inside output.
        this.codexPeakPrompt = Math.max(this.codexPeakPrompt || 0, take(last, 'inputTokens'));
        const detail: TokenDetail = { fresh: Math.max(0, turn.inputTokens - turn.cachedInputTokens - turn.cacheWriteInputTokens), cachedInput: turn.cachedInputTokens, cacheWrite: turn.cacheWriteInputTokens, output: turn.outputTokens, peakPrompt: this.codexPeakPrompt };
        this.tokens = { input: turn.inputTokens, output: turn.outputTokens, lastId: null, detail };
        this.emit('event', { type: 'token_usage', agent: 'codex', inputTokens: turn.inputTokens, outputTokens: turn.outputTokens, totalTokens: turn.totalTokens });
      }
      return;
    }
    if (!this.codexActive && method !== 'thread/started') return;
    // Codex reports the failure both here and on turn/completed. Wait for
    // the terminal event; reconnect errors can also recover within the turn.
    if (method === 'error') {
      this.codexError = params.error?.message || params.message || 'request failed';
      this.codexErrorInfo = params.error?.codexErrorInfo || null;
      if (params.willRetry) this.emit('event', { type: 'notice', agent: 'codex', text: String(this.codexError) });
      return;
    }
    if (method === 'turn/completed' && params.turn?.status === 'failed') {
      const failure = params.turn?.error?.message || (typeof params.turn?.error === 'string' ? params.turn.error : '') || this.codexError || 'turn failed';
      this.finishCodexTurn(String(failure), params.turn?.error?.codexErrorInfo || this.codexErrorInfo);
      return;
    }
    if (method === 'turn/completed') {
      this.setCodexWriterWait(null);
      this.retireCodexTurn(turnId || this.codexTurnId);
      this.codexActive = false;
      this.codexAcceptEvents = false;
      this.codexTurnId = null;
    }
    this.consumeLine(JSON.stringify({ __appServer: true, method, params }), 'codex');
  }

  handleCodexRequest(request: { id: unknown; method: string; params?: Record<string, any> }): void {
    const supported = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/tool/requestUserInput', 'item/permissions/requestApproval', 'mcpServer/elicitation/request', 'execCommandApproval', 'applyPatchApproval']);
    if (!supported.has(request.method)) {
      try { this.codexServer?.reject(request.id, `The AI chat panel does not provide ${request.method}`); } catch { /* server already closed */ }
      return;
    }
    if (!this.codexActive) {
      try { this.codexServer?.reject(request.id, 'No Codex turn is active'); } catch { /* server already closed */ }
      return;
    }
    const turnId = request.params?.turnId || null;
    if ((request.params?.threadId && this.codexThreadId && request.params.threadId !== this.codexThreadId) || !this.codexAcceptEvents || (turnId && (this.codexRetiredTurns.has(turnId) || (this.codexTurnId && this.codexTurnId !== turnId)))) {
      try { this.codexServer?.reject(request.id, 'This Codex turn is no longer active'); } catch { /* server already closed */ }
      return;
    }
    this.consumeLine(JSON.stringify({ __appServer: true, method: request.method, params: request.params || {}, request: { id: request.id, method: request.method } }), 'codex');
  }

  finishCodexTurn(error = '', info: unknown = null): void {
    if (!this.codexActive) return;
    this.setCodexWriterWait(null);
    if (error && !this.turn?.codexCommand && transientCodexError(error, info)) {
      this.retireCodexTurn(this.codexTurnId);
      // This attempt has ended: do not interrupt it again or accept late events.
      this.codexActive = false;
      this.codexAcceptEvents = false;
      this.codexTurnId = null;
      if (this.sawOutput && this.codexThreadId && this.turn) {
        this.turn = { ...this.turn, prompt: CODEX_CONTINUE, attachments: [], resume: this.codexThreadId };
      }
      this.failUpstream('codex', error);
      return;
    }
    if (error) this.consumeLine(JSON.stringify({ __appServer: true, method: 'error', params: { message: error } }), 'codex');
    const completedTurnId = this.codexTurnId;
    this.retireCodexTurn(this.codexTurnId);
    this.codexActive = false;
    this.codexAcceptEvents = false;
    this.codexTurnId = null;
    this.armCodexIdle(this.codexServer);
    this.consumeLine(JSON.stringify({ __appServer: true, method: 'turn/completed', params: { turn: { id: completedTurnId } } }), 'codex');
  }
  // ---------- Live mode: Claude Code Remote Control, headless ----------
  // Normally every turn is its own `claude -p` process. With Remote Control on, the chat
  // keeps ONE process (resumed from its session) that both this panel and the Claude app
  // drive: panel turns are written to its stdin, prompts from the phone come back through
  // --replay-user-messages, and approvals arrive as control_requests on either side.

  /** Starts (or reuses) the live process and asks it to open a Remote Control session. Resolves to { session_url, ... }. */
  async enableRemote({ name, model, effort, resume }: { name?: string; model?: string | null; effort?: string | null; resume?: string | null }): Promise<unknown> {
    if (!this.live) {
      this.cancel();
      this.start({ agent: 'claude', prompt: '', model, effort, resume, live: true });
      if (!this.live) throw new Error('the Claude Code CLI could not be started');
    }
    return this.sendControl({ subtype: 'remote_control', enabled: true, ...(name ? { name } : {}) });
  }

  /** Closes the Remote Control session and the live process; later turns spawn one process each again. */
  async disableRemote(): Promise<void> {
    const child = this.live;
    if (!child) return;
    await this.sendControl({ subtype: 'remote_control', enabled: false }).catch(() => {});
    if (this.live !== child) return;
    this.live = null;
    if (!child.turnCompleted) return; // a turn is running: its result ends the process (turn_complete closes stdin)
    try { child.stdin?.end(); } catch { /* gone */ }
    setTimeout(() => killTree(child), 3000).unref?.();
  }

  sendControl(request: { subtype: string; [key: string]: unknown }, child: ManagedChildProcess | null = this.live): Promise<unknown> {
    if (!child?.stdin?.writable) return Promise.reject(new Error('no live Claude process'));
    const id = `panel-${crypto.randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pendingControls.delete(id); reject(new Error(`${request.subtype}: no answer from Claude`)); }, 30000);
      this.pendingControls.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); } });
      child.stdin!.write(JSON.stringify({ type: 'control_request', request_id: id, request }) + '\n');
    });
  }

  /** Parses agy step/result usage objects into api-cost shape without double-counting thinking_tokens. */
  parseAgyUsage(u: any): AgyUsage | null {
    if (!u || typeof u !== 'object') return null;
    const n = (v: unknown): number => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
    const cachedInput = n(u.cache_read_tokens ?? u.cached_input_tokens ?? u.cache_read_input_tokens ?? u.cachedInputTokens);
    const rawInput = n(u.input_tokens ?? u.inputTokens ?? u.prompt_tokens ?? u.promptTokens);
    const fresh = ('cache_read_tokens' in u || 'cache_read_input_tokens' in u) ? rawInput : Math.max(0, rawInput - cachedInput);
    // agy's output_tokens already includes thinking_tokens (verified in gen_metadata: f3 === f9 + f10).
    const rawOutput = n(u.output_tokens ?? u.outputTokens ?? u.completion_tokens ?? u.completionTokens);
    const output = rawOutput > 0 ? rawOutput : n(u.thinking_tokens ?? u.thinkingTokens);
    return fresh + cachedInput + output > 0 ? { fresh, cachedInput, output } : null;
  }

  /** Starts tracking an active Gemini API-key turn for live mid-turn cap enforcement and single-attempt settlement. */
  beginKeyTurn(keyPlan: KeyPlan | null | undefined, { model, conversationId = null }: { model?: string | null; conversationId?: string | null } = {}): KeyTurnState | null {
    this.clearKeyTurnTimer();
    const pool = geminiApiKeys();
    if (!keyPlan?.use || !pool || !keyPlan.id) { this.keyTurn = null; this.turnApiKeyId = null; return null; }
    const turnId = `kt-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const resumed = Boolean(conversationId);
    let baselineIdx = -1;
    if (conversationId) {
      try { baselineIdx = this.agyLatestIdxReader(conversationId); } catch { baselineIdx = -1; }
    }
    const turn: KeyTurnState = {
      id: keyPlan.id,
      label: keyPlan.label || 'API key',
      hint: keyPlan.hint || '',
      turnId,
      model: model || 'gemini-4-neon',
      resumed,
      baselineIdx,
      conversationId: conversationId || null,
      liveUsd: 0,
      lastCallUsd: 0,
      stepUsage: new Map(),
      lastCheckAt: 0,
      settled: false,
      pollTimer: null,
    };
    this.keyTurn = turn;
    this.turnApiKeyId = turn.id;
    pool.reserve(turn.id, turn.turnId, 0);
    // Poll every 500ms so fast tool loops are caught before the next model call can overshoot the cap.
    turn.pollTimer = setInterval(() => {
      if (this.keyTurn === turn && this.child && !turn.settled) this.checkKeyTurnCap(this.child, { force: true });
    }, 500);
    turn.pollTimer.unref?.();
    return turn;
  }

  clearKeyTurnTimer(): void {
    if (this.keyTurn?.pollTimer) { clearInterval(this.keyTurn.pollTimer); this.keyTurn.pollTimer = null; }
  }

  /** Sums per-step stream usage recorded on `turn.stepUsage` as a fallback when trajectory DB isn't available. */
  stepUsageTotal(turn: KeyTurnState | null): AgyUsage | null {
    if (!turn?.stepUsage?.size) return null;
    let fresh = 0, cachedInput = 0, output = 0;
    for (const u of turn.stepUsage.values()) {
      fresh += u.fresh || 0;
      cachedInput += u.cachedInput || 0;
      output += u.output || 0;
    }
    return fresh + cachedInput + output > 0 ? { fresh, cachedInput, output } : null;
  }

  /** Computes current turn USD from per-call trajectory DB (authoritative) or step stream usage fallback. */
  measureKeyTurnUsd(turn: KeyTurnState | null): { usd: number; usage: AgyUsage | null; lastCallUsd: number } {
    if (!turn) return { usd: 0, usage: null, lastCallUsd: 0 };
    let dbUsage: AgyUsage | null = null;
    // Never read from baselineIdx = -1 on a resumed conversation: if the pre-turn DB read failed,
    // summing from idx 0 would re-bill every earlier turn of the conversation.
    const canReadDb = turn.conversationId && typeof this.agyUsageReader === 'function' && (!turn.resumed || turn.baselineIdx >= 0);
    if (canReadDb) {
      try { dbUsage = this.agyUsageReader(turn.conversationId || undefined, turn.baselineIdx) || null; } catch { dbUsage = null; }
    }
    const stepUsage = this.stepUsageTotal(turn);
    const dbUsd = dbUsage ? (this.costPricer({ model: turn.model, usage: dbUsage })?.usd || 0) : 0;
    const stepUsd = stepUsage ? (this.costPricer({ model: turn.model, usage: stepUsage })?.usd || 0) : 0;
    const lastCallUsd = dbUsage?.lastCall ? (this.costPricer({ model: turn.model, usage: dbUsage.lastCall })?.usd || 0) : 0;
    if (dbUsd > 0) return { usd: dbUsd, usage: dbUsage, lastCallUsd };
    if (stepUsd > 0) return { usd: stepUsd, usage: stepUsage, lastCallUsd: 0 };
    return { usd: 0, usage: dbUsage || stepUsage, lastCallUsd: 0 };
  }

  /** Checks whether an active API-key turn has reached its key's cap; stops immediately if so. */
  checkKeyTurnCap(child: ManagedChildProcess | null, { force = false }: { force?: boolean } = {}): boolean {
    const turn = this.keyTurn;
    const pool = geminiApiKeys();
    if (!turn || turn.settled || !pool || this.child !== child) return false;
    const now = Date.now();
    if (!force && now - turn.lastCheckAt < 200) return false;
    turn.lastCheckAt = now;
    const prevUsd = turn.liveUsd;
    const { usd, lastCallUsd } = this.measureKeyTurnUsd(turn);
    if (usd > turn.liveUsd) {
      turn.lastCallUsd = Math.max(lastCallUsd || 0, Math.max(0, usd - prevUsd));
      turn.liveUsd = usd;
      pool.updateInflight(turn.turnId, usd);
    }
    const alreadySpent = pool.spent(turn.id) + pool.inflightForKey(turn.id, turn.turnId) + turn.liveUsd;
    const reserve = Math.max(turn.lastCallUsd || 0, 0.05);
    if (alreadySpent >= pool.capUsd || (turn.liveUsd > 0 && alreadySpent + reserve >= pool.capUsd)) {
      this.stopForCap(child);
      return true;
    }
    return false;
  }

  /** Settles an API-key turn into the pool ledger at most once, across every exit path. */
  settleKeyTurn({ reportedUsage = null, skipRecord = false }: { reportedUsage?: AgyUsage | null; skipRecord?: boolean } = {}): { keyId: string; usd: number; estimated: boolean } | null {
    const turn = this.keyTurn;
    if (!turn || turn.settled) { this.turnApiKeyId = null; return null; }
    turn.settled = true;
    this.clearKeyTurnTimer();
    this.keyTurn = null;
    this.turnApiKeyId = null;
    const pool = geminiApiKeys();
    if (!pool) return null;
    let deltaReported = reportedUsage;
    let hadPriorConvBaseline = false;
    if (reportedUsage && turn.conversationId) {
      const prior = this.agyResultUsageByConv.get(turn.conversationId) || null;
      hadPriorConvBaseline = Boolean(prior);
      deltaReported = usageRise(prior, reportedUsage);
      this.agyResultUsageByConv.set(turn.conversationId, reportedUsage);
    }
    if (skipRecord) { pool.release(turn.turnId); return null; }
    const measured = this.measureKeyTurnUsd(turn);
    // Prefer per-call trajectory/step measurement for this turn; agy's result.usage is cumulative across the whole
    // conversation, so never bill raw cumulative usage on a resumed conversation without a prior baseline.
    const directUsd = Math.max(measured.usd || 0, turn.liveUsd || 0);
    const canUseReportedFallback = Boolean(deltaReported && (!turn.resumed || hadPriorConvBaseline));
    const fallbackUsd = directUsd > 0 ? 0 : (canUseReportedFallback && deltaReported ? (this.costPricer({ model: turn.model, usage: deltaReported })?.usd || 0) : 0);
    const bestUsd = directUsd > 0 ? directUsd : fallbackUsd;
    const estimated = !(bestUsd > 0);
    const settledUsd = bestUsd > 0 ? bestUsd : null;
    void pool.record(turn.id, settledUsd, { turnId: turn.turnId, estimated });
    const amount = bestUsd > 0 ? bestUsd : 0.8;
    this.emit('event', { type: 'api_key_spend', agent: 'gemini', keyId: turn.id, label: turn.label, usd: amount, estimated });
    return { keyId: turn.id, usd: amount, estimated };
  }

  /** Recovers the real Google AI Studio error when `agy` emits an empty/generic `error_message` step and exits. */
  async resolveSilentApiKeyError(child: ManagedChildProcess | null, lastDiagnostic = ''): Promise<string> {
    const generic = /^Gemini API returned an error\.?$/i;
    const direct = [child?.lastAgyError, this.agyLimit, lastDiagnostic]
      .map((s) => String(s || '').replace(/\s+/g, ' ').trim())
      .find((s) => s && !generic.test(s));
    if (direct) return direct.slice(0, 360);
    const pool = geminiApiKeys();
    if (this.keyTurn?.id && typeof pool?.checkKeyHealth === 'function') {
      try {
        const health = await pool.checkKeyHealth(this.keyTurn.id, { force: true });
        if (health && !health.ok && health.reason) return String(health.reason).slice(0, 360);
      } catch { /* ignore probe error */ }
    }
    return 'Gemini API key returned an error (Google AI Studio budget or quota may have been reached).';
  }

  /** Stops a running Gemini API-key turn immediately when live usage or Google's own spend cap halts the key. */
  stopForCap(child: ManagedChildProcess | null, { capSource = 'clanker', text = '', skipRecord = null }: { capSource?: string; text?: string; skipRecord?: boolean | null } = {}): void {
    const turn = this.keyTurn;
    const pool = geminiApiKeys();
    if (!turn || turn.settled) return;
    if (capSource === 'google' && pool) {
      void pool.markExhausted(turn.id, { reason: text || 'Google spend cap reached' });
    }
    const zeroOutputGoogleReject = capSource === 'google' && !this.hadText && !this.sawOutput && !(turn.liveUsd > 0);
    const settled = this.settleKeyTurn({ skipRecord: skipRecord !== null ? Boolean(skipRecord) : zeroOutputGoogleReject });
    // settleKeyTurn() already updated pool.ledger synchronously via pool.record(), so pool.spent() includes settled.usd.
    const spentUsd = pool ? Math.round(pool.spent(turn.id) * 10000) / 10000 : (settled?.usd || 0);
    const next = pool ? pool.pick({ excludeId: turn.id }) : null;
    const snap = pool?.snapshot();
    if (child) child.turnCompleted = true;
    this.cancel();
    this.emit('event', {
      type: 'api_cap',
      agent: 'gemini',
      reason: 'midTurn',
      capSource,
      ...(text ? { text } : {}),
      keyId: turn.id,
      label: turn.label,
      hint: turn.hint || '',
      turnUsd: settled?.usd || turn.liveUsd || 0,
      spentUsd,
      capUsd: pool?.capUsd || 8,
      period: pool?.period || 'week',
      resetsAt: snap?.resetsAt || null,
      autoSwitch: Boolean(pool?.autoSwitch),
      nextKey: next ? { id: next.id, label: next.label, hint: next.hint || '', left: next.left } : null,
    });
    this.emit('event', { type: 'turn_complete', agent: 'gemini', interrupted: true, capStop: true });
  }

  start({ agent, prompt = '', attachments = [], model, effort, resume = null, freshPrompt = null, codexCommand = null, codexCommandArgs = [], attempt = 0, live = false, permissionMode = null, planMode = false, codexProfile, compactAtTokens = 0, compact = false, autoCompact = false, groqRouter = null, billing = null }: StartOptions): ManagedChildProcess | null | undefined {
    this.turnApiKeyId = null;
    if (agent === 'groq') {
      this.cancel();
      const marker: Record<string, never> = {};
      this.groqTurn = marker;
      this.turn = { agent, prompt, model };
      const local = LOCAL_MODELS.includes(model || '');
      void (async () => {
        try {
          if (attachments.length || !groqRouter) throw new Error('This fallback only supports text');
          const text = await groqRouter.call(local ? 'local' : 'groq', { messages: [{ role: 'user', content: prompt }], model }, false, !local);
          if (this.groqTurn === marker) {
            const { emoji, cleaned } = extractInlineReaction(String(text ?? ''));
            if (emoji) this.emit('event', { type: 'reaction', emoji, agent });
            if (cleaned) this.emit('event', { type: 'delta', text: cleaned, agent });
          }
        } catch {
          if (this.groqTurn === marker) this.emit('event', {
            type: 'delta',
            agent,
            text: local
              ? 'The local model could not answer. Check Ollama in Settings or choose an available CLI.'
              : 'Groq and Cloudflare could not answer within the free budget or timeout. Choose an available CLI model or wait for the quota reset.',
          });
        } finally {
          if (this.groqTurn === marker) { this.groqTurn = null; this.turn = null; this.emit('event', { type: 'turn_complete', agent }); }
        }
      })();
      return;
    }
    // A live Remote Control process takes the turn as a message instead of a new process.
    if (agent === 'claude' && this.live && !live) return this.sendToLive({ agent, prompt, attachments, model, effort, permissionMode });
    // So does a process kept open for its background agents (on the model it started with):
    // a new process would kill them.
    if (agent === 'claude' && this.lingering && !live) return this.sendToLive({ agent, prompt, attachments, model, effort, permissionMode }, this.lingering);
    // Codex and agy don't send the edited text: their +/- come from each file against these snapshots.
    // The same snapshots, kept whole, are what "Undo turn" restores (lib/turn-undo.js).
    this.editCache = new Map();
    if (!attempt && !live) { this.turnStartedAt = Date.now(); this.turnBases = repoSnapshots(this.cwd); }
    if (agent !== 'claude' && !attempt) this.codexBases = new Map(this.turnBases || repoSnapshots(this.cwd));
    if (agent === 'codex') return this.startCodex({ prompt, attachments, model, effort, resume, freshPrompt, codexCommand, codexCommandArgs, attempt, permissionMode, compact, autoCompact, compactAtTokens, codexProfile });
    this.turnApiKeyId = null; // the API key this turn is billed to, when it runs on one
    const effModel = model || this.models.gemini || defaultModel('gemini')?.model;
    const effectiveBilling = compact || autoCompact ? { ...(billing || {}), skipApiKey: true } : (billing || {});
    const keyPlan: KeyPlan | null = agent === 'gemini' ? (geminiApiKeys()?.plan(effModel, effectiveBilling) || { use: false }) : null;
    // Every API key is at its cap on a manual turn: ask before falling back to the subscription.
    if (keyPlan?.blocked) {
      queueMicrotask(() => {
        this.emit('event', {
          type: 'api_cap', agent, reason: 'start', text: keyPlan.blocked,
          resetsAt: keyPlan.resetsAt || null, capUsd: keyPlan.capUsd, period: keyPlan.period, nextKey: null,
        });
        this.emit('event', { type: 'turn_complete', agent, capBlocked: true });
      });
      return null;
    }
    if (!effectiveBilling?.suppressNotice) {
      if (keyPlan?.fallbackNotice) {
        queueMicrotask(() => this.emit('event', { type: 'notice', agent, text: keyPlan.fallbackNotice }));
      } else if (keyPlan?.switchNotice) {
        queueMicrotask(() => this.emit('event', { type: 'notice', agent, text: keyPlan.switchNotice }));
      }
    }
    if (agent === 'gemini' && !live && this.canReuseWarmAgy({ model, effort, resume, permissionMode, attachments, compact, autoCompact, keyPlan })) {
      const reused = this.sendToWarmAgy({ prompt, attachments, model, effort, resume, freshPrompt, attempt, permissionMode, keyPlan });
      if (reused) return reused;
    }
    this.cancel();
    this.turn = live ? null : { agent, prompt, attachments, model, effort, resume, freshPrompt, codexCommand, codexCommandArgs, attempt, permissionMode, compact: Boolean(compact), autoCompact: Boolean(autoCompact), billing: effectiveBilling };
    this.tokens = noTokens(); // P17-V: this turn's token draw
    this.contextSeen = false; // set once a step reports the context size
    this.lastContextTokens = 0;
    const spec = this.commandFor(agent, prompt, attachments, { model, effort, resume, codexCommand, codexCommandArgs, permissionMode, planMode: Boolean(planMode), compact, autoCompact, keyPlan, billing: effectiveBilling });
    this.turnApiKeyId = spec.apiKeyId || null;
    if (agent === 'gemini' && keyPlan?.use) this.beginKeyTurn(keyPlan, { model: effModel, conversationId: resume });
    if (live && spec.command) spec.args.push('--replay-user-messages');
    // A session that no longer exists (cleared, or made on another machine)
    // reruns the turn once as a new session, with the chat's full handoff.
    this.resumeRetry = resume && !live ? { agent, prompt: freshPrompt || prompt, attachments, model, effort, permissionMode } : null;
    // P17-D: a claude CLI that predates Opus 5.5 (or --effort) fails before
    // any output; that turn reruns once on the fallback model instead.
    this.fallback = agent === 'claude' && !live && /opus/i.test(model || '') ? { agent, prompt, attachments, resume, freshPrompt, permissionMode } : null;
    this.sawOutput = false;
    this.turnUnrendered = new Set();
    this.startedToolIds = new Set();
    this.unrecognizedLines = 0;
    // P16-I: a missing CLI becomes a structured event the chat view renders
    // as a setup card, instead of a raw `spawn ... ENOENT` string posing as
    // the model's reply.
    if (!spec.command) {
      this.settleKeyTurn({ skipRecord: true });
      const { checked } = this.locate(agent);
      queueMicrotask(() => {
        this.emit('event', { type: 'binary_missing', agent, checked });
        this.emit('event', { type: 'turn_complete', agent });
      });
      return null;
    }
    // .cmd shims run as `node cli.js` directly when possible (P17-O: no cmd.exe,
    // no console flash); anything else still needs a shell, path quoted for spaces.
    const isCmd = process.platform === 'win32' && /\.cmd$/i.test(spec.command);
    const shim = isCmd ? resolveShim(spec.command) : null;
    const useShell = isCmd && !shim;
    // A shell would split the name at its spaces: only the prompt travels safely there (over stdin).
    if (useShell) { const nameAt = spec.args.indexOf('--name'); if (nameAt >= 0) spec.args.splice(nameAt, 2); }
    const isCompacting = Boolean(compact || autoCompact);
    const rawCommand = shim ? shim.command : useShell ? `"${spec.command}"` : spec.command;
    const rawArgs = shim ? [...shim.args, ...spec.args] : spec.args;
    const wrapped = (!useShell && this.wrapSpawn) ? this.wrapSpawn(rawCommand, rawArgs, { label: agent }) : { command: rawCommand, args: rawArgs, scopeUnit: null };
    const child = this.spawn(wrapped.command, wrapped.args, {
      cwd: this.cwd,
      windowsHide: true,
      shell: useShell,
      env: prepareCliEnv({
        ...process.env,
        ...headlessEnv(spec.command),
        ...cliTelemetry(agent).env,
        ...accountEnv(agent),
        ...this.chatEnv,
        ...spec.env,
        CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
        ...(isCompacting ? {
          NO_CHIME: '1',
          ANTIGRAVITY_NO_CHIME: '1',
          CLAUDE_NO_CHIME: '1',
          CODEX_NO_CHIME: '1',
          AI_CHAT_PANEL_COMPACT: '1',
        } : {}),
      }),
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as ManagedChildProcess;
    if (wrapped.scopeUnit) child._clankerScopeUnit = wrapped.scopeUnit;
    this.child = child;
    child.agyHome = spec.env?.HOME || this.agyHome;
    child.permissionMode = this.effectivePermissionMode(agent, permissionMode);
    if (live) { child.live = true; child.turnCompleted = true; this.live = child; } // idle until a message arrives
    if (agent === 'gemini' && spec.keepStdinOpen && !live) {
      child.agyWarmConfig = spec.agyWarmConfig;
      this.warmAgy = child;
    }
    this.blockCount = 0;
    this.lastTextKey = null;
    this.hadText = false;
    this.inlineReactionScanner.reset();
    this.stripLeadingNewlinesAfterReact = false;
    let stdoutBuffer = '';
    let stderrBuffer = '';
    let agyInput: Promise<unknown> = Promise.resolve();
    let lastDiagnostic = '';
    let signInDiagnostic = ''; // e.g. Copilot's "Error: No authentication information found." above its list of sign-in options
    const rememberDiagnostic = (line: string): void => {
      if (line.trim() && !/^WARNING:/i.test(line.trim())) lastDiagnostic = line.trim().slice(-16384);
      if (!signInDiagnostic && SIGNED_OUT_STDERR.test(line)) signInDiagnostic = line.trim().replace(/^error:\s*/i, '').slice(0, 240);
    };
    // A live process says nothing until it gets a message, so only per-turn processes have a first-output deadline.
    child.watchdog = live ? null : setTimeout(() => { if (this.child === child) this.failUpstream(agent, `No response from ${agent} after ${FIRST_OUTPUT_TIMEOUT_MS / 1000}s.`); }, FIRST_OUTPUT_TIMEOUT_MS);
    child.watchdog?.unref?.();
    // A live process keeps talking between our turns (phone prompts), so it's always heard.
    const current = (): boolean => this.child === child || this.live === child;
    const consumeStdout = (chunk: Buffer | string): void => {
      clearTimeout(child.watchdog ?? undefined);
      child.watchdog = null;
      if (!current()) return;
      stdoutBuffer += chunk.toString();
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!current()) return;
        if (agent === 'gemini') {
          // Await hidden question recovery before accepting any later text/result
          // from the same chunk. AGY can otherwise finish while the DB is read.
          agyInput = agyInput.then(() => { if (current()) return this.consumeAgyLine(line, child); });
        } else this.consumeLine(line, agent);
      }
    };
    const consumeStderr = (chunk: Buffer | string): void => {
      clearTimeout(child.watchdog ?? undefined);
      child.watchdog = null;
      if (!current()) return;
      stderrBuffer += chunk.toString();
      const lines = stderrBuffer.split(/\r?\n/);
      stderrBuffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!current()) return;
        rememberDiagnostic(line);
        this.consumeStderrLine(line, agent);
      }
    };
    child.stdout?.on('data', consumeStdout);
    child.stderr?.on('data', consumeStderr);
    child.on('error', (error: Error) => { child.reportedError = true; this.emit('event', { type: 'delta', text: `Unable to start ${agent}: ${error.message}`, model: agent, agent }); });
    child.on('close', async (code: number | null) => {
      clearTimeout(child.watchdog ?? undefined);
      child.watchdog = null;
      clearTimeout(child.agyErrorHangTimer ?? undefined);
      child.agyErrorHangTimer = null;
      if (agent === 'gemini') {
        await agyInput;
        if (current() && stdoutBuffer.trim()) {
          await this.consumeAgyLine(stdoutBuffer, child);
          stdoutBuffer = '';
        }
      }
      if (this.warmAgy === child) {
        clearTimeout(this.warmAgyTimer ?? undefined);
        this.warmAgyTimer = null;
        this.warmAgy = null;
      }
      if (this.live === child) {
        this.live = null;
        for (const pending of this.pendingControls.values()) pending.reject(new Error('Claude exited'));
        this.pendingControls.clear();
        this.emit('event', { type: 'remote_state', state: 'ended', agent });
      }
      if (this.lingering === child) this.lingering = null;
      if (this.child !== child) return;
      if (stdoutBuffer.trim()) this.consumeLine(stdoutBuffer, agent);
      if (stderrBuffer.trim()) { rememberDiagnostic(stderrBuffer); this.consumeStderrLine(stderrBuffer, agent); }
      if (agent === 'gemini' && this.keyTurn && !this.keyTurn.settled) {
        if (!this.hadText && !this.sawOutput && ((child.agyErrorCount || 0) > 0 || this.agyLimit || GOOGLE_SPEND_CAP_RE.test(lastDiagnostic) || GEMINI_API_KEY_FATAL_RE.test(lastDiagnostic))) {
          const reason = await this.resolveSilentApiKeyError(child, lastDiagnostic);
          this.stopForCap(child, { capSource: 'google', text: reason, skipRecord: true });
          return;
        }
        this.settleKeyTurn({ skipRecord: Boolean(child.reportedError) });
      }
      // Subagents run inside this process: whatever it didn't report finished ended with it.
      for (const id of this.subagentIds) this.emit('event', { type: 'subagent_status', id, status: code ? 'failed' : 'ended', agent });
      for (const id of this.codexSubagentIds) this.emit('event', { type: 'subagent_status', id, status: code ? 'failed' : 'ended', agent: 'codex' });
      this.subagentIds.clear();
      this.subagentTaskIds.clear();
      this.copilotSubagents.clear();
      this.copilotSelectedSubagents.clear();
      this.copilotLastSelectedSubagent = null;
      this.copilotSubagentModels.clear();
      this.codexSubagentIds.clear();
      this.codexStartedSubagentIds.clear();
      this.agySubagents.endAll(code ? 'failed' : 'ended');
      this.backgroundCommands.clear();
      if (code && agent === 'gemini' && this.agyLimit && !child.turnCompleted && !this.limitShown) {
        this.emit('event', { type: 'delta', text: `${this.hadText ? '\n\n' : ''}Gemini error: ${this.agyLimit}`, model: agent, agent, agyQuotaError: this.agyLimit });
      } else if (!child.turnCompleted && !this.sawOutput && !child.reportedError && (this.turn?.attempt || 0) > 0) {
        this.failUpstream(agent, lastDiagnostic || `${agent} disconnected before replying.`);
        return;
      } else if (code && !child.turnCompleted && !this.sawOutput && !child.reportedError) {
        // "<CLI> error: Not signed in ..." is the line provider-access.js reads as a sign-in failure (hold + sign-in prompt).
        const detail = signInDiagnostic ? `${PROVIDER_ERROR_NAMES[agent] || agent} error: Not signed in. ${signInDiagnostic}` : lastDiagnostic;
        this.emit('event', { type: 'delta', text: detail || silentTurnMessage({ agent, code, unrecognized: this.unrecognizedLines || 0 }) || `${agent} exited with code ${code}.`, model: agent, agent });
      } else if (!code && !child.turnCompleted && !this.sawOutput && !child.reportedError) {
        const text = lastDiagnostic || silentTurnMessage({ agent, code, unrecognized: this.unrecognizedLines || 0, diagnostic: lastDiagnostic });
        if (text) this.emit('event', { type: 'delta', text, model: agent, agent });
      }
      this.child = null;
      if (!child.turnCompleted) {
        this.emitFlushedInlineReaction(agent);
        this.emit('event', { type: 'turn_complete', agent });
      }
    });
    // End stdin: every CLI here treats it as the whole prompt and would
    // otherwise wait for more input forever.
    child.stdin?.on('error', () => {});
    if (live) return child; // the first message comes later, from either side
    if (spec.keepStdinOpen) child.stdin?.write(spec.input || '');
    else child.stdin?.end(spec.input || '');
    return child;
  }

  /** True when the idle warm agy process matches the next turn's model, flags, workspace, and conversation. */
  canReuseWarmAgy({ model, effort, resume = null, permissionMode = null, attachments = [], compact = false, autoCompact = false, keyPlan = undefined }: {
    model?: string | null;
    effort?: string | null;
    resume?: string | null;
    permissionMode?: string | null;
    attachments?: string[];
    compact?: boolean;
    autoCompact?: boolean;
    keyPlan?: KeyPlan | null;
  } = {}): boolean {
    if (!this.keepAgyWarm || compact || autoCompact) return false;
    const child = this.warmAgy;
    if (!child || child.killed || child.exitCode !== null || child.signalCode !== null || !child.stdin?.writable || !child.turnCompleted) return false;
    const cfg = child.agyWarmConfig;
    if (!cfg) return false;
    const effectiveModel = (model || this.models.gemini || defaultModel('gemini')?.model || '');
    const effectiveEffort = this.agyEffortFlag(effectiveModel, effort);
    const effectivePerm = this.effectivePermissionMode('gemini', permissionMode);
    if (cfg.account !== accountId('gemini')) return false;
    const expectedKeyId = keyPlan !== undefined ? (keyPlan?.use ? (keyPlan.id || null) : null) : (geminiApiKeys()?.plan(effectiveModel).id || null);
    if ((cfg.apiKeyId || null) !== expectedKeyId) return false; // another key (or none) takes this turn
    if (effectiveModel !== cfg.model || effectiveEffort !== cfg.effort || effectivePerm !== cfg.permissionMode) return false;
    if (path.resolve(this.cwd) !== cfg.cwd) return false;
    if (resume && (!child.agyConversationId || resume !== child.agyConversationId)) return false;
    for (const dir of this.agyAddDirs(attachments)) {
      const key = process.platform === 'win32' ? path.resolve(dir).toLowerCase() : path.resolve(dir);
      if (!cfg.addDirs.has(key)) return false;
    }
    return true;
  }

  /** Sends a follow-up prompt over the already-warm agy stream-json stdin without cold-starting a new CLI process. */
  sendToWarmAgy({ prompt, attachments = [], model, effort, resume = null, freshPrompt = null, attempt = 0, permissionMode = null, keyPlan = undefined }: {
    prompt: string;
    attachments?: string[];
    model?: string | null;
    effort?: string | null;
    resume?: string | null;
    freshPrompt?: string | null;
    attempt?: number;
    permissionMode?: string | null;
    keyPlan?: KeyPlan | null;
  }): ManagedChildProcess | null {
    const child = this.warmAgy;
    if (!child?.stdin?.writable) return null;
    clearTimeout(this.warmAgyTimer ?? undefined);
    this.warmAgyTimer = null;
    const effModel = model || this.models.gemini || defaultModel('gemini')?.model;
    const spec = this.commandFor('gemini', prompt, attachments, { model, effort, resume, permissionMode, keyPlan });
    this.turnApiKeyId = spec.apiKeyId || null;
    this.child = child;
    this.turn = { agent: 'gemini', prompt, attachments, model, effort, resume, freshPrompt, attempt, permissionMode, compact: false, autoCompact: false };
    this.beginLiveTurn();
    if (keyPlan?.use) this.beginKeyTurn(keyPlan, { model: effModel, conversationId: child.agyConversationId || resume });
    this.contextSeen = false;
    this.lastContextTokens = 0;
    this.agyEdits.clear();
    this.agyChecklists.clear();
    clearTimeout(child.watchdog ?? undefined);
    child.watchdog = setTimeout(() => { if (this.child === child) this.failUpstream('gemini', `No response from gemini after ${FIRST_OUTPUT_TIMEOUT_MS / 1000}s.`); }, FIRST_OUTPUT_TIMEOUT_MS);
    child.watchdog.unref?.();
    try {
      child.stdin.write(spec.input || '');
      return child;
    } catch {
      this.closeWarmAgy(child, { immediate: true });
      return null;
    }
  }

  /** Starts the idle TTL timer after a warm agy turn completes so inactive chats release RAM automatically. */
  armWarmAgyIdle(child: ManagedChildProcess | null): void {
    if (!child || this.warmAgy !== child) return;
    this.lastWarmAt = Date.now();
    clearTimeout(this.warmAgyTimer ?? undefined);
    this.warmAgyTimer = null;
    if (!(this.agyIdleMs > 0)) return;
    this.warmAgyTimer = setTimeout(() => {
      if (this.warmAgy === child && child.turnCompleted) this.closeWarmAgy(child);
    }, this.agyIdleMs);
    this.warmAgyTimer.unref?.();
  }

  /** True when this engine holds an idle warm agy or Codex app-server process between turns. */
  hasIdleWarm(): boolean {
    return Boolean((this.warmAgy && this.warmAgy.turnCompleted) || (this.codexServer && !this.codexActive));
  }

  /** Active child process pids tracked by this engine (for memory-guard tracking). */
  activeChildPids(): number[] {
    const pids = new Set<number>();
    for (const child of [this.child, this.warmAgy, this.live, this.codexServer?.child]) {
      if (child && child.pid && child.pid > 1 && child.exitCode === null && child.signalCode === null) pids.add(child.pid);
    }
    return [...pids];
  }

  /** Memory is short: closes any idle warm agy or Codex app-server waiting between turns. True when at least one closed. */
  releaseIdleWarm(): boolean {
    let closed = false;
    const child = this.warmAgy;
    if (child && child.turnCompleted) {
      this.closeWarmAgy(child);
      closed = true;
    }
    if (this.codexServer && !this.codexActive) {
      if (this.closeIdleCodex(this.codexServer)) closed = true;
    }
    return closed;
  }

  /** Closes the warm agy process gracefully via stdin EOF (or kills immediately on cancel/dispose). */
  closeWarmAgy(child: ManagedChildProcess | null = this.warmAgy, { immediate = false }: { immediate?: boolean } = {}): void {
    if (!child) return;
    clearTimeout(child.watchdog ?? undefined);
    child.watchdog = null;
    if (this.warmAgy === child) {
      clearTimeout(this.warmAgyTimer ?? undefined);
      this.warmAgyTimer = null;
      this.warmAgy = null;
    }
    if (this.child === child && child.turnCompleted) this.child = null;
    try { child.stdin?.end(); } catch { /* already gone */ }
    const opts = { stopScope: this.stopScope };
    if (immediate) killTree(child, execFile, opts);
    else setTimeout(() => killTree(child, execFile, opts), 3000).unref?.();
  }

  /** A panel turn into the live process: same message shape a fresh process would get. */
  sendToLive({ agent, prompt, attachments, model, effort, permissionMode }: {
    agent: string;
    prompt: string;
    attachments: string[];
    model?: string | null;
    effort?: string | null;
    permissionMode?: string | null;
  }, child: ManagedChildProcess | null = this.live): ManagedChildProcess | null {
    if (!child) return null;
    const spec = this.commandFor(agent, prompt, attachments, { model, effort, permissionMode });
    this.child = child;
    this.turn = { agent, prompt, attachments, model, effort, permissionMode, attempt: 0 };
    this.beginLiveTurn();
    try {
      // Only the Remote Control process replays user messages; its replay is ours, not the phone's.
      this.expectEcho = child === this.live ? JSON.parse(spec.input || '')?.message?.content ?? null : null;
    } catch {
      this.expectEcho = null;
    }
    const mode = this.effectivePermissionMode(agent, permissionMode);
    if (mode !== (child.permissionMode || this.effectivePermissionMode(agent))) {
      const turn = this.turn;
      this.sendControl({ subtype: 'set_permission_mode', mode: mode === 'fullAccess' ? 'bypassPermissions' : mode === 'auto' ? 'auto' : 'default' }, child).then(() => {
        if (this.child !== child || this.turn !== turn) return;
        child.permissionMode = mode;
        child.stdin?.write(spec.input || '');
      }).catch((error: unknown) => {
        if (this.child !== child || this.turn !== turn) return;
        this.emit('event', { type: 'delta', text: `Unable to apply model permissions: ${errorMessage(error)}`, agent });
        child.turnCompleted = true;
        this.emit('event', { type: 'turn_complete', agent });
      });
    } else child.stdin?.write(spec.input || '');
    return child;
  }

  /** Per-turn state for a turn inside the live process (started here or from the phone). */
  beginLiveTurn(): void {
    this.tokens = noTokens();
    this.blockCount = 0;
    this.lastTextKey = null;
    this.hadText = false;
    this.inlineReactionScanner.reset();
    this.stripLeadingNewlinesAfterReact = false;
    this.sawOutput = false;
    this.turnUnrendered = new Set();
    this.startedToolIds = new Set();
    this.unrecognizedLines = 0;
    this.agyLimit = null;
    this.limitShown = false;
    this.resumeRetry = null;
    this.fallback = null;
    this.inlineReactionScanner.reset();
    this.stripLeadingNewlinesAfterReact = false;
    if (this.child) this.child.turnCompleted = false; // the live or kept-open process this turn runs in
  }

  scanInlineReaction(text: string): { emoji: string; text: string } {
    const scanned = this.inlineReactionScanner.push(text);
    if (scanned.emoji && !this.hadText && !scanned.text) {
      this.stripLeadingNewlinesAfterReact = true;
    }
    let outText = scanned.text;
    if (outText && this.stripLeadingNewlinesAfterReact && !this.hadText) {
      outText = outText.replace(/^(?:\r?\n)+/, '');
      if (outText) this.stripLeadingNewlinesAfterReact = false;
    }
    return { emoji: scanned.emoji, text: outText };
  }

  emitFlushedInlineReaction(agent: string): void {
    const flushed = this.inlineReactionScanner.flush();
    let outText = flushed.text;
    if (outText && this.stripLeadingNewlinesAfterReact && !this.hadText) {
      outText = outText.replace(/^(?:\r?\n)+/, '');
    }
    this.stripLeadingNewlinesAfterReact = false;
    if (flushed.emoji) {
      this.sawOutput = true;
      this.emit('event', { type: 'reaction', emoji: flushed.emoji, agent });
    }
    if (outText) {
      this.hadText = true;
      this.sawOutput = true;
      this.emit('event', { type: 'delta', text: outText, model: agent, agent });
    }
  }

  relative(text: string): string {
    const root = path.resolve(this.cwd) + path.sep;
    return text.split(root).join('').split(root.toLowerCase()).join('');
  }

  consumeStderrLine(line: string, agent: string): void {
    if (!line.trim()) return;

    // 1. Startup recovery checks (only active before any output has streamed)
    if (!this.sawOutput) {
      if (this.resumeRetry && (RESUME_FAILED.test(line) || /"is_error":\s*true[\s\S]*"num_turns":\s*0\b/.test(line))) {
        const retry = this.resumeRetry;
        this.resumeRetry = null;
        this.emit('event', { type: 'context_reset', kind: 'resume', agent });
        this.start(retry);
        return;
      }
      if (this.failVerify(agent, line)) return;
      if (TRANSIENT_UPSTREAM.test(line) || NETWORK_RE.test(line)) {
        this.failUpstream(agent, line);
        return;
      }
      if (this.fallback && MODEL_UNAVAILABLE.test(line)) {
        const fb = opusFallback();
        if (fb) {
          const { model, effort, label } = fb;
          this.emit('event', { type: 'notice', text: `This claude CLI can't run the selected Opus model, so this turn runs on ${label}. Update Claude Code to use Opus.`, agent });
          this.start({ ...this.fallback, model, effort });
          return;
        }
      }
    }

    if (agent === 'gemini' && !this.agyLimit && /^(?:E\d{4}\s[^\r\n]*errorreport\.go:\d+\]|RESOURCE_EXHAUSTED\b|(?:Individual|Third-party) quota reached\b)/.test(line.trim())) this.agyLimit = agyLimit(line);
    if (agent === 'gemini' && this.keyTurn && !this.keyTurn.settled && (GOOGLE_SPEND_CAP_RE.test(line) || GEMINI_API_KEY_FATAL_RE.test(line))) {
      const cleanLine = line.replace(/\s+/g, ' ').trim().slice(0, 360);
      this.stopForCap(this.child, { capSource: 'google', text: cleanLine });
      return;
    }

    // 2. Isolate diagnostics: Stderr chatter NEVER emits a 'delta' event.
    // Route to diagnostic event for internal extension/terminal telemetry.
    this.emit('diagnostic', { agent, text: line, timestamp: new Date().toISOString() });
  }

  async consumeAgyLine(line: string, child: ManagedChildProcess): Promise<void> {
    let raw: any;
    try { raw = JSON.parse(line); } catch { /* ordinary diagnostics */ }
    if (raw?.event === 'init') {
      child.agyConversationId = raw.conversation_id;
      if (this.keyTurn && !this.keyTurn.conversationId) {
        this.keyTurn.conversationId = raw.conversation_id;
        // For a brand-new conversation (resumed === false), keep baselineIdx = -1 so call #0 is counted.
      }
    }
    const step = raw?.step_update;
    if (this.keyTurn && !this.keyTurn.settled && step?.usage) {
      const parsed = this.parseAgyUsage(step.usage);
      if (parsed) {
        const idxKey = Number.isSafeInteger(step.step_index) ? step.step_index : this.keyTurn.stepUsage.size;
        this.keyTurn.stepUsage.set(idxKey, parsed);
      }
    }
    if ((step?.step_type === 'unknown' || step?.step_type === 'system_message') && step.state === 'DONE') {
      const convId = step.conversation_id || child.agyConversationId;
      const home = child.agyHome || this.agyHome;
      const sysMsg = Number.isSafeInteger(step.step_index)
        ? agyStepOutput.readStepSystemMessage(convId, step.step_index, { home })
        : null;
      const parsedSubErr = sysMsg ? agyStepOutput.parseSubagentErrorSystemMessage(sysMsg) : null;
      if (parsedSubErr) {
        this.emitAgySubagentSystemError(child, step.step_index, parsedSubErr);
        return;
      }
      if (step.step_type === 'system_message') return;
      let questions: unknown;
      let failure: unknown;
      for (let attempt = 0; attempt < 8 && this.child === child; attempt++) {
        try {
          questions = await this.agyQuestionReader(convId, step.step_index);
          if (questions !== undefined) { failure = null; break; }
        } catch (error) { failure = error; }
        // The trajectory write can lag behind the streamed step update.
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (this.child !== child) return;
      if (failure || questions === undefined) this.emit('event', { type: 'notice', agent: 'gemini', text: `Could not read AGY's hidden step: ${(failure instanceof Error ? failure.message : (failure as any)?.message) || 'the local trajectory was not saved in time'}. A question may have been skipped by AGY.` });
      if (agyQuestions(questions).length) {
        this.consumeLine(JSON.stringify({ event: 'step_update', step_update: { ...step, step_type: 'tool', state: 'ACTIVE', tool_name: 'ask_question', tool_info: { parameters: { questions } } } }), 'gemini');
        return;
      }
    }
    if (step?.step_type === 'error_message' && this.child === child) {
      clearTimeout(child.agyErrorHangTimer ?? undefined);
      child.agyErrorHangTimer = null;
      const convId = step.conversation_id || child.agyConversationId;
      let errText = at(step.error) || at(step.error_message) || at(step.message);
      if (!errText && Number.isSafeInteger(step.step_index)) {
        for (let attempt = 0; attempt < 6 && this.child === child; attempt++) {
          try {
            const read = await this.agyErrorReader(convId, step.step_index, child.agyHome || this.agyHome);
            if (read) { errText = String(read).trim(); break; }
          } catch { /* ignore transient transcript read failure */ }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
      if (this.child !== child) return;
      const cleanErr = (errText || 'Gemini API returned an error.').replace(/\s+/g, ' ').trim().slice(0, 360);
      const attemptNum = Number(AGY_ERROR_ATTEMPT_RE.exec(cleanErr)?.[1]) || ((child.agyErrorCount || 0) + 1);
      child.agyErrorCount = attemptNum;
      child.lastAgyError = cleanErr;
      const isSpendCap = GOOGLE_SPEND_CAP_RE.test(cleanErr);
      const isKeyFatal = GEMINI_API_KEY_FATAL_RE.test(cleanErr);
      const limitText = agyLimit(cleanErr);
      if (limitText && !this.agyLimit) this.agyLimit = limitText;

      // On an active Gemini API-key turn, Google's monthly spending cap (or invalid/billing-blocked key,
      // or repeated RESOURCE_EXHAUSTED) is a hard wall — stop immediately instead of letting agy spin & hang.
      if (this.keyTurn && !this.keyTurn.settled && (isSpendCap || isKeyFatal || (limitText && attemptNum >= 2))) {
        this.stopForCap(child, { capSource: 'google', text: cleanErr });
        return;
      }

      // Surface the retry/error visibly while agy is still attempting, and arm a post-error silence watchdog
      // so if agy abandons retries silently without emitting `result`, Clanker never stays stuck "Thinking".
      this.emit('event', { type: 'provider_notice', agent: 'gemini', text: cleanErr, detail: 3, warning: true });
      child.agyErrorHangTimer = setTimeout(() => {
        child.agyErrorHangTimer = null;
        if (this.child !== child || child.turnCompleted) return;
        const finalErr = child.lastAgyError || cleanErr;
        if (this.keyTurn && !this.keyTurn.settled && (GOOGLE_SPEND_CAP_RE.test(finalErr) || GEMINI_API_KEY_FATAL_RE.test(finalErr) || agyLimit(finalErr))) {
          this.stopForCap(child, { capSource: 'google', text: finalErr });
          return;
        }
        child.turnCompleted = true;
        this.cancel();
        const quotaErr = agyLimit(finalErr);
        if (quotaErr) this.limitShown = true;
        this.emit('event', {
          type: 'delta',
          text: `${this.hadText ? '\n\n' : ''}Gemini error: ${finalErr}`,
          model: 'gemini',
          agent: 'gemini',
          ...(quotaErr ? { agyQuotaError: quotaErr } : {}),
        });
        this.emit('event', { type: 'turn_complete', agent: 'gemini', interrupted: true });
      }, this.agyErrorHangMs);
      child.agyErrorHangTimer.unref?.();
      return;
    }
    if (this.child === child) {
      if (raw?.event === 'result' || (step && step.step_type !== 'error_message')) {
        clearTimeout(child.agyErrorHangTimer ?? undefined);
        child.agyErrorHangTimer = null;
      }
      if (step?.step_type === 'tool') line = this.enrichAgyStep(child, raw, step) ?? line;
      // Gemini's thinking summary for the step that is about to run lives only in agy's trajectory file.
      // Read it when a tool/subagent starts or the reply begins, so it shows ahead of the step it explains.
      const begins = step && (((step.step_type === 'tool' || step.step_type === 'subagent') && step.state === 'ACTIVE') || (step.text_delta && !child.agyTextSteps?.has(step.step_index)));
      if (begins && Number.isSafeInteger(step.step_index)) {
        if (step.text_delta) (child.agyTextSteps ||= new Set()).add(step.step_index);
        this.emitAgyThoughts(child, step);
      }
      // The conversation's size, from agy's own record: ahead of a result line, because the turn ends with it.
      if (begins || raw?.event === 'result') this.emitAgyContext(child, step?.conversation_id, raw?.event === 'result');
      if (this.keyTurn && !this.keyTurn.settled) {
        if (raw?.event === 'result') {
          if (!this.hadText && !this.sawOutput && ((child.agyErrorCount || 0) > 0 || this.agyLimit)) {
            const reason = await this.resolveSilentApiKeyError(child, '');
            this.stopForCap(child, { capSource: 'google', text: reason, skipRecord: true });
            return;
          }
          const reportedUsage = this.parseAgyUsage(raw.usage || raw.result?.usage);
          this.settleKeyTurn({ reportedUsage });
        } else if (step?.usage || begins || step?.state === 'DONE') {
          if (this.checkKeyTurnCap(child, { force: Boolean(step?.usage || step?.state === 'DONE') })) return;
        }
      } else if (raw?.event === 'result' && child.agyConversationId) {
        const reportedUsage = this.parseAgyUsage(raw.usage || raw.result?.usage);
        if (reportedUsage) this.agyResultUsageByConv.set(child.agyConversationId, reportedUsage);
      }
      this.consumeLine(line, 'gemini');
    }
  }

  /**
   * What the stream leaves out of a Gemini tool step, filled in from agy's own files (lib/agy-step-output.js). A finished step gets
   * its result, so the card shows what the tool printed like a Claude or Codex card does. A background task (`run_command` that
   * outlived its wait) is remembered by what it runs, so a later `manage_task` card says "kill  enroll --help (task-262)" and
   * not a bare conversation id. Returns the rewritten line, or undefined when there is nothing to add.
   */
  resolveAgySubagentRole(child: ManagedChildProcess | null, conversationId: string | undefined, subagentId: string): string {
    const key = at(subagentId).trim().toLowerCase();
    if (!key) return '';
    const roles = (this.agySubagentRoles ||= new Map());
    if (roles.has(key)) return roles.get(key) || '';
    const found = agyStepOutput.findSubagentRole(conversationId, subagentId, { home: child?.agyHome || this.agyHome });
    if (found) roles.set(key, found);
    return found;
  }

  emitAgySubagentSystemError(child: ManagedChildProcess, stepIndex: number, parsed: ParsedSubagentError): void {
    const seen = (child.agySeenSystemErrorSteps ||= new Set());
    if (Number.isSafeInteger(stepIndex)) {
      if (seen.has(stepIndex)) return;
      seen.add(stepIndex);
    }
    const roles = (this.agySubagentRoles ||= new Map());
    if (parsed.role && parsed.conversationId) roles.set(parsed.conversationId.toLowerCase(), parsed.role);
    const notice = agyStepOutput.formatSubagentErrorNotice(parsed.role, parsed.error);
    const short = agyStepOutput.formatSubagentErrorShort(parsed.error);
    this.emit('event', { type: 'provider_notice', agent: 'gemini', text: notice, kind: 'subagent_error', warning: true });
    this.agySubagents.failByConversationId(parsed.conversationId, notice, short);
  }

  enrichAgyStep(child: ManagedChildProcess, raw: Record<string, unknown>, step: Record<string, any>): string | undefined {
    const conversationId: string | undefined = step.conversation_id || child.agyConversationId;
    const tasks = (child.agyTasks ||= new Map()); // task id -> what it runs
    const summaries = (child.agySummaries ||= new Map()); // step index -> the call's own one-line summary
    const roles = (this.agySubagentRoles ||= new Map());
    const params = step.tool_info?.parameters || {};
    const normTool = String(step.tool_name || '').toLowerCase().replace(/[-_]/g, '');
    try {
      if (step.state === 'ACTIVE') {
        if (typeof params.toolSummary === 'string') summaries.set(step.step_index, params.toolSummary);
        if (normTool === 'sendmessage' && typeof params.Recipient === 'string') {
          const label = this.resolveAgySubagentRole(child, conversationId, params.Recipient);
          if (!label) return undefined;
          return JSON.stringify({ ...raw, step_update: { ...step, tool_info: { ...step.tool_info, parameters: { ...params, RecipientLabel: label } } } });
        }
        if (normTool === 'managesubagents' && Array.isArray(params.ConversationIds) && params.ConversationIds.length) {
          let resolved = false;
          const labels = params.ConversationIds.map((cid: string) => {
            const label = this.resolveAgySubagentRole(child, conversationId, cid);
            if (label) { resolved = true; return label; }
            return cid;
          });
          if (!resolved) return undefined;
          return JSON.stringify({ ...raw, step_update: { ...step, tool_info: { ...step.tool_info, parameters: { ...params, ConversationLabels: labels } } } });
        }
        if (normTool !== 'managetask' || typeof params.TaskId !== 'string') return undefined;
        const shortId = params.TaskId.split('/').pop() || '';
        const known = tasks.get(shortId);
        const home = child.agyHome || this.agyHome;
        const label = known || agyStepOutput.taskLabel(agyStepOutput.findTaskDescription(conversationId, params.TaskId, { home }),
          agyStepOutput.readTaskLog(conversationId, params.TaskId, { home, lines: 1, head: true }));
        if (label && !known) tasks.set(shortId, label);
        if (!label) return undefined;
        return JSON.stringify({ ...raw, step_update: { ...step, tool_info: { ...step.tool_info, parameters: { ...params, TaskLabel: label } } } });
      }
      if (step.state !== 'DONE' && step.state !== 'ERROR') return undefined;
      const result = agyStepOutput.readStepResult(conversationId, step.step_index, { home: child.agyHome || this.agyHome });
      if (!result) return undefined;
      if (result.task) tasks.set(agyStepOutput.shortTaskId(result.task.id), agyStepOutput.taskLabel(summaries.get(step.step_index) || result.task.description, ''));
      if (!result.text) return undefined;
      if (normTool === 'managesubagents') {
        for (const [cid, role] of agyStepOutput.extractSubagentRolesFromText(result.text)) roles.set(cid.toLowerCase(), role);
      }
      let text = result.text;
      if (normTool === 'sendmessage') {
        const sentMatch = /^Message sent to "([^"]+)"\.$/.exec(text.trim());
        if (sentMatch) {
          const role = this.resolveAgySubagentRole(child, conversationId, sentMatch[1]);
          if (role) text = `Message sent to "${role}".`;
        }
      }
      return JSON.stringify({ ...raw, step_update: { ...step, clankerOutput: text.slice(0, 200000) } });
    } catch { return undefined; } // agy's files are an extra: a layout this does not know leaves the card as it was
  }

  /** How full Gemini's window is: its last model call's tokens (stream usage has only the fresh part) against agy's own budget. */
  emitAgyContext(child: ManagedChildProcess, conversationId: string | undefined, force: boolean): void {
    if (!force && Date.now() - (child.agyContextAt || 0) < 1500) return; // a tool-heavy turn starts many steps a second
    child.agyContextAt = Date.now();
    try {
      const context = this.agyContextReader(conversationId || child.agyConversationId);
      if (!context?.tokens) return;
      // A sharp fall is believed only when a second read agrees. agy saves a model call's usage in stages (fresh input and output
      // first, the cached history after), so a read in between weighs a few thousand tokens in a window that holds 150k. A real
      // compaction stays low on the next read; a half-written row has filled in by then. (2026-11-25: a chat at 153k was told it
      // had "shrunk to 4k" = the 3,375 fresh input and 346 output tokens of a call whose cache-read count was not saved yet.)
      const last = child.agyLastContext || 0;
      if (last >= 40000 && context.tokens < last * 0.5 && !child.agyLowRead) { child.agyLowRead = context.tokens; child.agyContextAt = 0; return; }
      child.agyLowRead = 0;
      child.agyLastContext = context.tokens;
      child.agyDbContext = true;
      this.contextSeen = true;
      this.emit('event', { type: 'usage', agent: 'gemini', contextTokens: context.tokens, ...(context.limit ? { contextWindow: context.limit } : {}) });
    } catch { child.agyDbUnavailable = true; /* no trajectory file: the stream's own usage numbers stand in */ }
  }

  emitAgyThoughts(child: ManagedChildProcess, step: Record<string, any>): void {
    const id = step.conversation_id || child.agyConversationId;
    try {
      for (const { idx, text } of this.agyThoughtReader(id, child.agyThoughtCursor ?? -1, step.step_index + (step.text_delta ? 1 : 0)) || []) {
        child.agyThoughtCursor = idx;
        this.emit('event', { type: 'thought', text, agent: 'gemini' });
      }
    } catch { /* no trajectory file (another agy build, no node:sqlite): the step just shows without its thinking */ }
  }

  consumeLine(line: string, agent: string): void {
    if (!line.trim()) return;
    if (this.resumeRetry && !this.sawOutput && (RESUME_FAILED.test(line) || /"is_error":\s*true[\s\S]*"num_turns":\s*0\b/.test(line))) {
      const retry = this.resumeRetry;
      this.resumeRetry = null;
      this.emit('event', { type: 'context_reset', kind: 'resume', agent });
      this.start(retry);
      return;
    }
    if (!this.sawOutput && this.failVerify(agent, line)) return;
    if (!this.sawOutput && (TRANSIENT_UPSTREAM.test(line) || (!line.trimStart().startsWith('{') && NETWORK_RE.test(line)))) {
      this.failUpstream(agent, line);
      return;
    }
    if (this.fallback && !this.sawOutput && MODEL_UNAVAILABLE.test(line)) {
      const fb = opusFallback();
      if (fb) {
        const { model, effort, label } = fb;
        this.emit('event', { type: 'notice', text: `This claude CLI can't run the selected Opus model, so this turn runs on ${label}. Update Claude Code to use Opus.`, agent });
        this.start({ ...this.fallback, model, effort }); // no opus in `model`, so it never falls back twice
        return;
      }
    }
    // Non-JSON lines are the CLI's own stderr chatter: show them as text.
    // (No more guessing "approval" prompts from free text -- none of these
    // CLIs accept a typed y/n; real approvals arrive as control_requests.)
    let raw: any;
    try { raw = JSON.parse(line); } catch { raw = undefined; }
    // Answers to our own control requests (Remote Control on/off, interrupt).
    if (raw?.type === 'control_response' && this.pendingControls.has(raw.response?.request_id)) {
      const pending = this.pendingControls.get(raw.response.request_id)!;
      this.pendingControls.delete(raw.response.request_id);
      if (raw.response.subtype === 'success') pending.resolve(raw.response.response || {});
      else pending.reject(new Error(raw.response.error || 'Claude refused the request'));
      return;
    }
    if (agent === 'codex' && raw?.type === 'turn.started') this.codexBases = repoSnapshots(this.cwd);
    if (this.consumeSubagentLine(raw, agent)) return;
    if (raw !== undefined) {
      // Gemini's stream usage is the fresh part of a call only (a few thousand tokens in a window that holds 150k), so it stands in
      // for the real figure only where agy's own record cannot be read at all.
      if (agent === 'gemini' && this.child && !this.child.agyDbContext && !this.child.agyDbUnavailable && raw?.step_update?.usage) this.emitAgyContext(this.child, raw.step_update.conversation_id, true); // is the real figure readable?
      const contextTokens = agent === 'gemini' && !this.child?.agyDbUnavailable ? 0 : contextTokensOf(raw);
      if (contextTokens) { this.contextSeen = true; this.lastContextTokens = contextTokens; this.emit('event', { type: 'usage', agent, contextTokens }); }
      else if (!this.contextSeen && contextGrowthOf(raw)) this.emit('event', { type: 'usage', agent, contextGrowth: contextGrowthOf(raw) });
      // Claude Code names each model's real window in its result; the gauge has to measure against that one.
      const windowTokens = agent === 'claude' ? contextWindowOf(raw) : 0;
      if (windowTokens && this.lastContextTokens) this.emit('event', { type: 'usage', agent, contextTokens: this.lastContextTokens, contextWindow: windowTokens });
      const providerUsage = providers.get(agent)?.usage;
      const counts = typeof providerUsage === 'function' ? providerUsage(raw) : tokenCountsOf(raw);
      if (counts && (counts.final || counts.id === null || counts.id !== this.tokens.lastId)) {
        this.tokens = counts.final
          ? { input: counts.input, output: counts.output, lastId: null, detail: counts.detail }
          : { input: this.tokens.input + counts.input, output: this.tokens.output + counts.output, lastId: counts.id ?? null, detail: addDetail(this.tokens.detail, counts.detail) };
        const { input: inputTokens, output: outputTokens } = this.tokens;
        if (inputTokens + outputTokens) this.emit('event', { type: 'token_usage', agent, inputTokens, outputTokens, totalTokens: inputTokens + outputTokens });
      }
    }
    let events: NormalizedEvent[];
    try { events = raw === undefined ? [{ type: 'delta', text: line, model: agent, agent }] : normalizeEvents(raw, agent); } catch { events = [{ type: 'delta', text: line, model: agent, agent }]; }
    if (raw !== undefined) {
      const gap = unrenderedTracker.record(agent, raw, events.length > 1 ? events : events[0] || null);
      if (gap?.flagInChat) {
        this.turnUnrendered ||= new Set();
        if (!this.turnUnrendered.has(gap.key)) {
          this.turnUnrendered.add(gap.key);
          this.emit('event', { type: 'unrendered', agent, kind: gap.kind, signature: gap.signature, keys: gap.keys });
        }
      }
    }
    if (!events.length) { if (raw !== undefined && !this.sawOutput) this.unrecognizedLines = (this.unrecognizedLines || 0) + 1; return; } // counted for silentTurnMessage
    for (const event of events) this.dispatchNormalizedEvent(event, raw, agent);
  }

  dispatchNormalizedEvent(event: NormalizedEvent | null | undefined, raw: any, agent: string): void {
    if (!event) return;
    if (event.type === 'reaction') {
      if (event.toolId) (this.reactionToolIds ||= new Set()).add(event.toolId);
      if (event.emoji) this.emit('event', event);
      return;
    }
    if (event.type === 'present_suppressed') {
      if (event.toolId) (this.presentToolIds ||= new Set()).add(event.toolId);
      return;
    }
    if (event.suppressedToolId) {
      (this.presentToolIds ||= new Set()).add(event.suppressedToolId);
      delete event.suppressedToolId;
    }
    if (event.type === 'tool_end' && event.toolId && (this.reactionToolIds?.delete(event.toolId) || this.presentToolIds?.delete(event.toolId))) return;
    if (event.type === 'tool_end' && event.fallbackStart) {
      const fallback = event.fallbackStart;
      delete event.fallbackStart;
      if (event.toolId && !this.startedToolIds?.has(event.toolId)) {
        this.dispatchNormalizedEvent(fallback, raw, agent);
      }
    }
    if (event.type === 'tool_start' && event.toolId) {
      this.startedToolIds ||= new Set();
      this.startedToolIds.add(event.toolId);
    }
    if (event.fallback) {
      delete event.fallback;
      if (this.hadText) return;
    }
    if (event.type === 'user_message') {
      // Our own message echoed back, or a prompt typed in the Claude app (which starts a turn here).
      if (this.expectEcho !== null && (event.text || '').trim() === this.expectEcho.trim()) { this.expectEcho = null; return; }
      if (!this.live) return;
      this.child = this.live;
      this.turn = { agent, prompt: event.text || '', attachments: [], attempt: 0 };
      this.beginLiveTurn();
      this.emit('event', { type: 'remote_prompt', text: event.text, agent });
      return;
    }
    // A kept-open process can start a turn by itself: Claude answers its background agents'
    // reports as they arrive. That output opens a turn of its own, like a prompt from the phone.
    if (agent === 'claude' && this.child?.turnCompleted && SELF_STARTED.has(event.type)) {
      this.turn = { agent, prompt: '', attachments: [], attempt: 0 };
      this.beginLiveTurn();
      // Nobody typed this: flagged so the chat shows a quiet divider, not a user bubble.
      this.emit('event', { type: 'remote_prompt', text: 'Background work continued', background: true, agent });
    }
    if (event.type === 'delta' || event.type === 'tool_start' || event.type === 'thought') this.sawOutput = true;
    if (event.type === 'turn_complete' && 'response' in event) {
      // Final answer text only in the result event: show it, unless it already streamed.
      const response = String(event.response || '').trim();
      delete event.response;
      if (response && !this.hadText && !this.child?.turnCompleted) {
        this.hadText = true;
        this.sawOutput = true;
        this.emit('event', { type: 'delta', text: response, model: agent, agent });
      }
    }
    if (event.type === 'turn_complete' && agent === 'gemini' && !this.child?.turnCompleted) {
      // Shared log files can belong to another chat/model; only this process can report its quota failure.
      const limit = event.limit || this.agyLimit;
      if (limit && !this.limitShown) {
        this.emit('event', { type: 'delta', text: `${this.hadText ? '\n\n' : ''}Gemini error: ${limit}`, model: agent, agent, agyQuotaError: limit });
        this.hadText = true;
        this.sawOutput = true;
        this.limitShown = true;
      }
    }
    const agyTurnErrored = Boolean(event.limitError || event.error);
    delete event.limit;
    delete event.limitError;
    if (event.type === 'turn_complete' && event.error) {
      const errorText = String(event.error);
      delete event.error;
      if (!this.child?.turnCompleted && !this.limitShown) {
        this.emit('event', { type: 'upstream_error', agent, detail: errorText.trim().slice(0, 400) || 'turn failed' });
      }
    }
    if (event.type === 'turn_complete') {
      if (this.child?.turnCompleted) return; // the CLI's own result event already ended the turn
      // Claude's result can be a waiting update: background shell jobs will send their results and resume the model.
      // Keep the same reply, thinking state and stdin until that continuation actually finishes.
      if (agent === 'claude' && this.backgroundCommands.size && !raw?.is_error && !this.limitShown) return;
      if (agent === 'claude' && (raw?.is_error || this.limitShown)) this.backgroundCommands.clear();
      this.emitFlushedInlineReaction(agent);
      // Claude Code's cost figure is a running total for its process (one process lives across a chat's turns), so this
      // turn's share is the rise since the last one; a lower figure means a new process that started from zero.
      if (typeof event.costUsd === 'number' && Number.isFinite(event.costUsd) && this.child) {
        const seen = this.child.costSeen || 0;
        this.child.costSeen = event.costUsd;
        event.costUsd = event.costUsd >= seen ? event.costUsd - seen : event.costUsd;
      }
      if (this.tokens.input + this.tokens.output) { event.totalTokens = this.tokens.input + this.tokens.output; event.usage = this.tokens.detail; } // priced by api-cost.js
      if (this.child) this.child.turnCompleted = true;
      this.approvals.clear();
      // Interactive Claude keeps stdin open for answers; the turn is over now.
      // The live Remote Control process stays open for the next message (unless it was just switched off).
      // So does one whose background agents are still working: they run inside it, and closing
      // stdin ends the process and kills them mid-task. It takes the next message instead.
      if (this.child?.stdin?.writable && this.child !== this.live) {
        if (agent === 'claude' && this.subagentIds.size) this.lingering = this.child;
        else if (this.child === this.lingering) this.releaseLingering();
        else if (agent === 'gemini' && this.child === this.warmAgy && !agyTurnErrored) this.armWarmAgyIdle(this.child);
        else {
          if (this.child === this.warmAgy) { clearTimeout(this.warmAgyTimer ?? undefined); this.warmAgyTimer = null; this.warmAgy = null; }
          this.child.stdin.end();
        }
      }
    }
    // agy's edit steps carry only the target path, never the text, so the lines come from the
    // file itself: read when the edit starts, compared when it's done. The card is held until
    // then (edits take milliseconds) so it arrives with its diff and +/- counts.
    if (agent === 'gemini' && event.type === 'tool_start' && event.name === 'edit' && event.file && event.toolId) {
      this.agyEdits.set(event.toolId, { event, file: path.resolve(this.cwd, event.file) });
      return;
    }
    if (agent === 'gemini' && event.type === 'tool_end' && event.toolId && this.agyEdits.has(event.toolId)) {
      const { event: start, file } = this.agyEdits.get(event.toolId)!;
      this.agyEdits.delete(event.toolId);
      if (!event.error) start.diff = this.fileDiff(file);
      for (const key of ['file', 'command'] as const) if (start[key]) start[key] = this.relative(start[key]!);
      this.emit('event', start);
    }
    if (event.type === 'tool_start' && 'checklist' in event) {
      if (event.checklist && event.toolId) this.agyChecklists.set(event.toolId, event.checklist);
      delete event.checklist;
    }
    if (event.type === 'tool_end' && event.toolId && this.agyChecklists.has(event.toolId)) {
      if (!event.error) event.output = this.agyChecklists.get(event.toolId);
      this.agyChecklists.delete(event.toolId);
    }
    // A TaskStop / KillShell card names the background task it is stopping right away when we saw it start.
    if (event.type === 'tool_start' && /^(?:task_?stop|kill_?(?:shell|bash))$/i.test(String(event.name || '')) && event.command && this.taskLabels.has(event.command)) {
      event.command = this.taskLabels.get(event.command);
    }
    // Cards show workspace-relative paths, not the absolute ones the CLIs report.
    if (event.type === 'tool_start' || event.type === 'approval_required') {
      for (const key of ['file', 'command'] as const) if (event[key]) event[key] = this.relative(event[key]!);
    }
    if (event.type === 'question_required' && event.deferred) {
      if (!this.interactive) return; // Unattended AGY runs keep their native skip-and-continue behavior.
      const child = this.child;
      this.emit('event', event);
      // The reply would otherwise go on as if the user had skipped it. Closing the turn here makes the answer the next one.
      if (child && this.warmAgy === child) { clearTimeout(this.warmAgyTimer ?? undefined); this.warmAgyTimer = null; this.warmAgy = null; }
      this.consumeLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '' } }), agent);
      if (child && this.child === child) { killTree(child); this.child = null; }
      return;
    }
    if ((event.type === 'approval_required' || event.type === 'question_required') && event.actionId) {
      this.approvals.set(event.actionId, { child: this.child, input: event.input, suggestions: event.suggestions || [], appServer: event.appServer || null, questions: event.questions || [] });
      delete event.input;
      delete event.suggestions;
      delete event.appServer;
    }
    if (event.type === 'approval_cancelled' && event.actionId) this.approvals.delete(event.actionId);
    // Whole-message text from separate blocks gets a paragraph break between them.
    if (event.type === 'delta') {
      if (typeof event.text === 'string' && event.text) {
        const scanned = this.scanInlineReaction(event.text);
        if (scanned.emoji) {
          this.sawOutput = true;
          this.emit('event', { type: 'reaction', emoji: scanned.emoji, agent });
        }
        event.text = scanned.text;
        if (!event.text && !event.images?.length && !event.resourceLink) return;
      }
      if (agent === 'claude' && isLimitNotice(event.text)) this.limitShown = true;
      if (agent === 'gemini' && /^Gemini error: RESOURCE_EXHAUSTED/i.test(event.text || '')) this.limitShown = true;
      if (this.hadText && /^Gemini error: The stream was interrupted/i.test(event.text || '')) return;
      const key = event.block ? `block-${(this.blockCount = (this.blockCount as number) + 1)}` : event.step != null ? `step-${event.step}` : 'stream';
      if (this.lastTextKey && this.lastTextKey !== key && this.hadText && !String(event.text || '').startsWith('\n\n')) event.text = `\n\n${event.text}`;
      this.lastTextKey = key;
      this.hadText = true;
      delete event.block;
      delete event.step;
    }
    if (event.type === 'notice' && event.then === 'turn_complete') {
      delete event.then;
      this.emit('event', event);
      this.consumeLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: event.response || '' } }), agent);
      return;
    }
    if (event.type === 'session' && agent === 'codex' && event.sessionId && !this.codexThreadId) {
      this.codexThreadId = String(event.sessionId);
    }
    const collabItem = event.collabItem;
    if (collabItem) delete event.collabItem;
    if (event.changes) {
      event.diff = codexDiff(event.changes, this.cwd, (file) => this.fileDiff(file));
      delete event.changes;
    }
    this.emit('event', event);
    if (collabItem && agent === 'codex') this.emitCodexCollabSubagents(collabItem);
  }

  /**
   * Claude's subagents (the Agent/Task tool) stream through the same stdout, each message tagged
   * with the parent_tool_use_id of the call that spawned it. They get their own events, so the
   * panel shows them in the agents viewer instead of mixing them into the main reply.
   * Returns true when the line belonged to a subagent and needs nothing else.
   */
  consumeSubagentLine(raw: any, agent: string): boolean {
    if (!raw || typeof raw !== 'object') return false;
    if (agent === 'copilot') return this.consumeCopilotSubagentLine(raw);
    if (agent === 'codex') return this.consumeCodexChildThreadLine(raw);
    if (agent === 'gemini' && raw.event === 'step_update' && raw.step_update) {
      const su = raw.step_update;
      const normTool = at(su.tool_name).toLowerCase().replace(/[-_]/g, '');
      if (su.step_type === 'subagent' || su.subagent_info || normTool === 'invokesubagent') {
        this.sawOutput = true;
        this.consumeAgySubagentStep(su);
      } else if (normTool === 'managesubagents' && su.state === 'DONE') {
        const params = su.tool_info?.parameters || {};
        if (params.Action === 'kill_all') this.agySubagents.endAll('stopped');
        else if (params.Action === 'kill' && Array.isArray(params.ConversationIds)) {
          for (const cid of params.ConversationIds) this.agySubagents.stopByConversationId(at(cid), 'stopped');
        }
      }
    }
    const parentId = typeof raw.parent_tool_use_id === 'string' ? raw.parent_tool_use_id : null;
    if (parentId && (raw.type === 'assistant' || raw.type === 'user')) {
      const model = raw.type === 'assistant' ? at(raw.message?.model) : '';
      let events: NormalizedEvent[] = [];
      try { events = normalizeEvents(raw, agent); } catch { /* not a shape we render */ }
      for (const event of events) {
        if (event && event.type !== 'user_message') {
          if (event.type === 'tool_start') for (const key of ['file', 'command'] as const) if (event[key]) event[key] = this.relative(event[key]!);
          this.emit('event', { type: 'subagent_event', id: parentId, event, agent, ...(model && { model }) });
        } else if (event?.type === 'user_message') {
          // The task text the subagent was handed arrives as its first user message.
          this.emit('event', { type: 'subagent_event', id: parentId, event: { type: 'task', text: event.text }, agent });
        }
      }
      return true;
    }
    const blocks = Array.isArray(raw.message?.content) ? raw.message.content : [];
    if (raw.type === 'assistant') {
      for (const block of blocks) {
        if (block?.type !== 'tool_use') continue;
        const input = block.input || {};
        const label = toolTarget(input);
        if (block.id && label) this.toolTargetsById.set(block.id, label);
        if (!SUBAGENT_TOOLS.has(block.name)) continue;
        this.subagentIds.add(block.id);
        this.emit('event', {
          type: 'subagent_start', id: at(block.id), agent,
          description: at(input.description), subagentType: at(input.subagent_type) || 'general-purpose',
          prompt: at(input.prompt), background: input.run_in_background === true, model: at(input.model),
        });
      }
    }
    if (raw.type === 'user') {
      for (const block of blocks) {
        if (agent === 'claude' && block?.type === 'tool_result') {
          const output = Array.isArray(block.content) ? block.content.map((c: any) => at(c?.text)).join('') : at(block.content);
          const task = /Command running in background with ID:\s*([\w-]+)/i.exec(output);
          if (task) {
            this.backgroundCommands.set(block.tool_use_id, task[1]);
            const label = this.toolTargetsById.get(block.tool_use_id);
            if (label) this.taskLabels.set(task[1], label);
          }
        }
        if (block?.type !== 'tool_result' || !this.subagentIds.has(block.tool_use_id)) continue;
        const output = Array.isArray(block.content) ? block.content.map((c: any) => at(c?.text)).join('') : at(block.content);
        // A background agent's call returns at once with a launch note; it keeps working after that.
        const launched = /async agent launched|running in the background|agent is working in the background/i.test(output);
        if (!launched) this.subagentIds.delete(block.tool_use_id);
        this.emit('event', { type: 'subagent_end', id: at(block.tool_use_id), output, error: block.is_error === true, launched, agent });
      }
    }
    // Background task lifecycle (task_started / task_progress / task_updated / task_notification), when the CLI reports it.
    if (raw.type === 'system' && /^task_/.test(String(raw.subtype || '')) && (raw.tool_use_id || raw.task_id)) {
      const toolUseId = at(raw.tool_use_id);
      const taskId = at(raw.task_id);
      if (toolUseId && taskId && this.subagentIds.has(toolUseId)) {
        this.subagentTaskIds.set(taskId, toolUseId);
      }
      const id = toolUseId || (taskId && this.subagentTaskIds.get(taskId)) || taskId;
      const patch = raw.patch && typeof raw.patch === 'object' ? raw.patch : null;
      const status = at(raw.status) || at(patch?.status) || (raw.subtype === 'task_started' ? 'running' : '');
      const taskLabel = at(raw.command) || at(raw.description) || at(patch?.description) || at(raw.summary) || at(patch?.summary) || this.toolTargetsById.get(toolUseId);
      if (taskId && taskLabel && !this.taskLabels.has(taskId)) this.taskLabels.set(taskId, taskLabel);
      const commandId = this.backgroundCommands.has(id) ? id : [...this.backgroundCommands].find(([, tid]) => tid === raw.task_id)?.[0];
      if (commandId || raw.task_type === 'local_bash') {
        if (SETTLED_TASK.has(status)) this.backgroundCommands.delete(commandId || id);
        else this.backgroundCommands.set(commandId || id, taskId);
        return true; // the model's response follows this notification, so don't close stdin here
      }
      const summary = at(raw.summary) || at(patch?.summary) || at(raw.description) || at(patch?.description);
      if (raw.subtype === 'task_progress' || raw.subtype === 'task_updated') {
        if (SETTLED_TASK.has(status)) {
          this.emit('event', { type: 'subagent_status', id, agent, status, summary });
          this.subagentIds.delete(id);
          for (const [tk, mapped] of this.subagentTaskIds) if (mapped === id) this.subagentTaskIds.delete(tk);
          this.releaseLingering();
          return true;
        }
        if (this.subagentIds.has(id)) {
          const progress = formatClaudeTaskProgress(raw, patch);
          if (progress) {
            this.emit('event', { type: 'subagent_event', id, agent, event: { type: 'notice', text: progress } });
            return true;
          }
        }
        if (status || summary) {
          this.emit('event', { type: 'subagent_status', id, agent, status, summary });
        }
        return true;
      }
      this.emit('event', { type: 'subagent_status', id, agent, status, summary });
      if (SETTLED_TASK.has(status)) {
        this.subagentIds.delete(id);
        for (const [tk, mapped] of this.subagentTaskIds) if (mapped === id) this.subagentTaskIds.delete(tk);
        this.releaseLingering();
      }
      return true;
    }
    return false;
  }

  consumeCodexChildThreadLine(raw: any): boolean {
    if (!raw || typeof raw !== 'object') return false;
    const isAppServer = raw.__appServer === true;
    const params = isAppServer ? (raw.params || {}) : null;
    const threadId = isAppServer
      ? (at(params.threadId) || at(params.thread_id) || at(params.thread?.id))
      : (at(raw.thread_id) || at(raw.threadId));
    if (!threadId || !this.codexStartedSubagentIds.has(threadId) || threadId === this.codexThreadId) {
      return false;
    }
    let events: NormalizedEvent[] = [];
    try { events = normalizeEvents(raw, 'codex'); } catch { events = []; }
    for (const ev of events) {
      if (!ev) continue;
      const innerList: NormalizedEvent[] = [];
      if (ev.fallbackStart) {
        innerList.push(ev.fallbackStart);
        delete ev.fallbackStart;
      }
      innerList.push(ev);
      for (const inner of innerList) {
        if (inner.type === 'tool_start') {
          for (const key of ['file', 'command'] as const) if (inner[key]) inner[key] = this.relative(inner[key]!);
        }
        if (['delta', 'thought', 'tool_start', 'tool_progress', 'tool_end', 'notice'].includes(inner.type)) {
          this.emit('event', { type: 'subagent_event', id: threadId, event: inner, agent: 'codex' });
        }
      }
    }
    return true;
  }

  emitCodexCollabSubagents(item: Record<string, any>): void {
    const itemId = at(item.id);
    const actionNorm = at(item.tool).toLowerCase().replace(/[_-]/g, '');
    const prompt = at(item.prompt);
    const firstLine = prompt.split('\n')[0].trim().slice(0, 72);
    const itemDesc = at(item.agent_nickname) || at(item.agentNickname) || at(item.agent_role) || at(item.agentRole) || at(item.role) || firstLine || 'Codex subagent';
    const itemType = at(item.agent_type) || at(item.agentType) || 'codex';
    const itemModel = at(item.model);
    const rawReceivers = item.receiverThreadIds || item.receiver_thread_ids;
    const receiverIds: string[] = Array.isArray(rawReceivers)
      ? rawReceivers.map((v: unknown) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean)
      : [];
    const statesObj = (item.agentsStates && typeof item.agentsStates === 'object' ? item.agentsStates : null)
      || (item.agents_states && typeof item.agents_states === 'object' ? item.agents_states : null);

    const ensureStarted = (tid: string, desc: string, stype: string, model: string, markActive: boolean): void => {
      if (!tid) return;
      if (markActive) this.codexSubagentIds.add(tid);
      if (!this.codexStartedSubagentIds.has(tid)) {
        this.codexStartedSubagentIds.add(tid);
        this.emit('event', {
          type: 'subagent_start',
          id: tid,
          description: desc,
          subagentType: stype,
          ...(prompt ? { prompt } : {}),
          background: true,
          ...(model ? { model } : {}),
          agent: 'codex',
        });
      }
    };

    if (actionNorm === 'spawnagent' || actionNorm === 'spawn') {
      if (receiverIds.length) {
        for (const tid of receiverIds) {
          const st = statesObj?.[tid];
          const desc = at(st?.agent_nickname) || at(st?.agentNickname) || at(st?.name) || at(st?.agent_role) || at(st?.agentRole) || at(st?.role) || itemDesc;
          const stype = at(st?.agent_type) || at(st?.agentType) || itemType;
          const model = at(st?.model) || itemModel;
          ensureStarted(tid, desc, stype, model, true);
        }
      } else if ((!statesObj || !Object.keys(statesObj).length) && itemId) {
        ensureStarted(itemId, itemDesc, itemType, itemModel, true);
      }
    }

    if (actionNorm === 'sendinput') {
      const targets = receiverIds.length ? receiverIds : (statesObj ? Object.keys(statesObj).sort() : []);
      for (const tid of targets) {
        ensureStarted(tid, itemDesc, itemType, itemModel, true);
        if (prompt) {
          this.emit('event', { type: 'subagent_event', id: tid, event: { type: 'task', text: prompt }, agent: 'codex' });
        }
      }
    }

    const emittedStopped = new Set<string>();
    if (statesObj) {
      for (const tid of Object.keys(statesObj).sort()) {
        const st = statesObj[tid];
        const rawStatus = at(st?.status) || (typeof st === 'string' ? st : '');
        const statusNorm = rawStatus.toLowerCase().replace(/[_-]/g, '');
        const message = at(st?.message);
        const desc = at(st?.agent_nickname) || at(st?.agentNickname) || at(st?.name) || at(st?.agent_role) || at(st?.agentRole) || at(st?.role) || itemDesc;
        const stype = at(st?.agent_type) || at(st?.agentType) || itemType;
        const model = at(st?.model) || itemModel;

        if (['inprogress', 'running', 'pending', 'queued', 'started'].includes(statusNorm)) {
          ensureStarted(tid, desc, stype, model, true);
          if (message) {
            this.emit('event', { type: 'subagent_event', id: tid, event: { type: 'notice', text: message }, agent: 'codex' });
          }
        } else if (['completed', 'done', 'succeeded'].includes(statusNorm)) {
          ensureStarted(tid, desc, stype, model, false);
          this.codexSubagentIds.delete(tid);
          this.emit('event', { type: 'subagent_end', id: tid, output: message, error: false, launched: false, ...(model ? { model } : {}), agent: 'codex' });
          this.emit('event', { type: 'subagent_status', id: tid, status: 'completed', ...(message ? { summary: message } : {}), agent: 'codex' });
        } else if (['failed', 'errored', 'error'].includes(statusNorm)) {
          ensureStarted(tid, desc, stype, model, false);
          this.codexSubagentIds.delete(tid);
          this.emit('event', { type: 'subagent_end', id: tid, output: message, error: true, launched: false, ...(model ? { model } : {}), agent: 'codex' });
          this.emit('event', { type: 'subagent_status', id: tid, status: 'failed', ...(message ? { summary: message } : {}), agent: 'codex' });
        } else if (['shutdown', 'closed', 'stopped', 'cancelled', 'canceled'].includes(statusNorm)) {
          this.codexSubagentIds.delete(tid);
          emittedStopped.add(tid);
          this.emit('event', { type: 'subagent_status', id: tid, status: 'stopped', ...(message ? { summary: message } : {}), agent: 'codex' });
        }
      }
    }

    if (actionNorm === 'closeagent') {
      for (const tid of receiverIds) {
        if (!emittedStopped.has(tid)) {
          this.codexSubagentIds.delete(tid);
          this.emit('event', { type: 'subagent_status', id: tid, status: 'stopped', agent: 'codex' });
        }
      }
    }
  }

  consumeCopilotSubagentLine(raw: any): boolean {
    const data = raw.data || {};
    const id = at(data.toolCallId);
    const emit = (event: Record<string, unknown>): void => { this.emit('event', { agent: 'copilot', ...event }); };
    if (raw.type === 'subagent.selected') {
      const selected = {
        displayName: at(data.agentDisplayName),
        agentName: at(data.agentName),
        model: at(data.model),
        description: at(data.agentDescription) || at(data.description),
      };
      if (id) this.copilotSelectedSubagents.set(id, selected);
      if (selected.agentName) this.copilotSelectedSubagents.set(selected.agentName, selected);
      this.copilotLastSelectedSubagent = selected;
      return true;
    }
    if (raw.type === 'subagent.started' && id) {
      this.subagentIds.add(id);
      if (raw.agentId) this.copilotSubagents.set(raw.agentId, id);
      const agentName = at(data.agentName);
      const selected = this.copilotSelectedSubagents.get(id)
        || (agentName ? this.copilotSelectedSubagents.get(agentName) : undefined)
        || this.copilotLastSelectedSubagent;
      if (id) this.copilotSelectedSubagents.delete(id);
      if (agentName) this.copilotSelectedSubagents.delete(agentName);
      this.copilotLastSelectedSubagent = null;
      const model = at(data.model) || selected?.model || '';
      const description = at(data.agentDisplayName) || at(data.description) || selected?.displayName || agentName || selected?.agentName || selected?.description || '';
      const subagentType = agentName || selected?.agentName || 'agent';
      const prompt = at(data.prompt) || at(data.agentDescription) || at(data.task) || selected?.description || '';
      if (model) this.copilotSubagentModels.set(id, model);
      emit({ type: 'subagent_start', id, model, description, subagentType, ...(prompt ? { prompt } : {}) });
      return true;
    }
    if ((raw.type === 'subagent.completed' || raw.type === 'subagent.failed') && id) {
      if (this.subagentIds.delete(id)) {
        const errText = raw.type === 'subagent.failed'
          ? (at(data.error) || at(data.errorMessage) || at(data.message))
          : at(data.error);
        if (errText) emit({ type: 'subagent_event', id, event: { type: 'notice', text: errText } });
        const output = at(data.summary) || at(data.output) || at(data.result) || at(data.content) || (raw.type === 'subagent.failed' ? errText : '');
        const storedModel = this.copilotSubagentModels.get(id) || '';
        this.copilotSubagentModels.delete(id);
        emit({ type: 'subagent_end', id, model: at(data.model) || storedModel, ...(output ? { output } : {}), error: raw.type === 'subagent.failed' });
      }
      return true;
    }
    const parent = at(data.parentToolCallId) || this.copilotSubagents.get(raw.agentId);
    if (!parent) return false;
    const rawEvent = raw.type === 'user.message' && at(data.content) ? { type: 'task', text: data.content } as NormalizedEvent
      : providers.get('copilot')?.normalizeEvent?.(raw, { nested: true });
    const event = Array.isArray(rawEvent) ? rawEvent[0] : rawEvent;
    if (event?.type === 'tool_start') for (const key of ['file', 'command'] as const) if (event[key]) event[key] = this.relative(event[key]!);
    if (event && ['task', 'tool_start', 'tool_progress', 'tool_end', 'delta', 'thought', 'notice'].includes(event.type)) emit({ type: 'subagent_event', id: parent, event });
    return true;
  }

  /** agy's `invoke_subagent` / `step_type: "subagent"` step: mounts inline subagent cards and follows its transcript (see agy-subagents.js). */
  consumeAgySubagentStep(step: Record<string, any>): void {
    const parentId = step.conversation_id || this.child?.agyConversationId || '';
    const id = `agy-${parentId}-${step.step_index}`;
    const info = step.subagent_info || null;
    const params = step.tool_info?.parameters || {};
    const role = at(info?.role) || at(params.Role) || at(params.role);
    const typeName = at(info?.type_name) || at(params.TypeName) || at(params.type_name);
    const prompt = at(info?.initial_prompt) || at(info?.prompt) || at(params.Prompt) || at(params.prompt);
    const childConvId = at(info?.conversation_id) || /conversationId[\\"]*\s*:\s*[\\"]*([0-9a-f-]{36})/i.exec(JSON.stringify(step))?.[1] || '';
    const logPath = at(info?.log_uri) || null;
    if (childConvId && (role || typeName)) {
      (this.agySubagentRoles ||= new Map()).set(childConvId.toLowerCase(), role || typeName);
    }
    if (!this.agySubagentIds.has(id)) {
      if (!prompt && !role && !childConvId && !logPath) return; // a step that names nothing to follow
      this.agySubagentIds.add(id);
      this.agySubagents.launch({
        id,
        parentId,
        conversationId: childConvId || undefined,
        logPath,
        role: role || typeName,
        typeName,
        prompt,
      });
    }
    if (step.state === 'ERROR') this.agySubagents.failed(id, at(step.tool_info?.error?.message) || at(step.error) || at(step.error_message));
    else if (step.state !== 'ACTIVE') this.agySubagents.launched(id, childConvId || undefined, logPath);
  }

  /** The turn is over but Claude's background agents are still working in the kept-open process. */
  get hasBackgroundAgents(): boolean { return this.bridgeAgents.active || (Boolean(this.lingering) && this.subagentIds.size > 0); }

  /** The kept-open process closes once its turn is over and no background agent is left in it. */
  releaseLingering(): void {
    const child = this.lingering;
    if (!child || this.subagentIds.size || !child.turnCompleted) return;
    this.lingering = null;
    if (child !== this.live && child.stdin?.writable) child.stdin.end();
  }

  /**
   * What an edit changed in `file`: its text now against its last edit in this turn, else its
   * version in the repo snapshot taken when the turn started (the file's own repo, nested or
   * not). A file that didn't exist then counts as all added.
   */
  fileDiff(file: string): string {
    const after = readText(file);
    let before = this.editCache?.get(file);
    if (before === undefined) {
      const root = gitRoot(path.dirname(file));
      const base = root && (this.codexBases.get(root) || 'HEAD');
      try { before = root ? git(['show', `${base}:${path.relative(root, realFile(file)).split(path.sep).join('/')}`], root) : ''; } catch { before = ''; }
    }
    this.editCache?.set(file, after);
    return editDiff({ old_string: before, new_string: after });
  }

  control(actionId: string, response: Record<string, unknown>): boolean {
    const pending = this.approvals.get(actionId);
    this.approvals.delete(actionId);
    const child = pending?.child;
    if (!child || child.killed || !child.stdin?.writable) return false;
    child.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: actionId, response } }) + '\n');
    return true;
  }

  /** Moves a running foreground command/task to the background (Claude Code Ctrl+B semantics). */
  async backgroundTask(toolUseId?: string): Promise<{ ok: boolean; unsupported?: boolean; error?: string }> {
    const child = this.child;
    if (this.turn?.agent !== 'claude' || !child || child.killed || !child.stdin?.writable) {
      return { ok: false, unsupported: true };
    }
    const req: { subtype: string; [key: string]: unknown } = { subtype: 'background_tasks' };
    if (toolUseId && String(toolUseId).trim()) req.tool_use_id = String(toolUseId).trim();
    try {
      await this.sendControl(req, child);
      this.lingering = child;
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error)?.message || 'Could not move task to background.' };
    }
  }

  /** Sends a mid-turn follow-up or side question without interrupting the active turn. */
  async steerTurn(
    prompt: string,
    { attachments = [], mode = 'steer' }: { attachments?: string[]; mode?: 'steer' | 'side_question' } = {},
  ): Promise<{ ok: boolean; unsupported?: boolean; answer?: string; error?: string }> {
    const trimmed = String(prompt || '').trim();
    if (!trimmed && !attachments.length) return { ok: false, error: 'Empty prompt.' };
    if (this.turn?.agent === 'claude') {
      const child = this.child;
      if (!child || child.killed || !child.stdin?.writable) return { ok: false, unsupported: true };
      const fullPrompt = attachments.length ? `${trimmed}\n\nAttached files:\n${attachments.map((p) => `- ${p}`).join('\n')}` : trimmed;
      if (mode === 'side_question') {
        try {
          const resp = await this.sendControl({ subtype: 'side_question', question: fullPrompt }, child) as Record<string, unknown> | string | undefined;
          const answer = typeof resp === 'string'
            ? resp.trim()
            : String(resp?.answer ?? resp?.response ?? resp?.text ?? resp?.message ?? '').trim();
          if (!answer) return { ok: false, error: 'Side question returned no answer.' };
          return { ok: true, answer };
        } catch (err) {
          return { ok: false, error: (err as Error)?.message || 'Side question unavailable.' };
        }
      }
      child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: fullPrompt } }) + '\n');
      return { ok: true };
    }
    if (this.codexActive && mode === 'steer' && this.codexServer && this.codexThreadId && this.codexTurnId) {
      try {
        const input: Array<Record<string, unknown>> = [{ type: 'text', text: trimmed }];
        await this.codexServer.request('turn/steer', {
          threadId: this.codexThreadId,
          expectedTurnId: this.codexTurnId,
          input,
        });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: (err as Error)?.message || 'Could not steer Codex turn.' };
      }
    }
    return { ok: false, unsupported: true };
  }

  /** Allow / deny a tool request. `always` also applies Claude's own suggested rule (e.g. "accept edits this session"). */
  respondToApproval(actionId: string, approved: boolean, { always = false }: { always?: boolean } = {}): boolean {
    const pending = this.approvals.get(actionId);
    if (!pending) return false;
    if (pending.appServer) {
      this.approvals.delete(actionId);
      try {
        const method = pending.appServer.method;
        let result: Record<string, unknown>;
        if (method === 'mcpServer/elicitation/request') result = { action: approved ? 'accept' : 'decline' };
        else if (method === 'item/permissions/requestApproval') result = { permissions: approved ? pending.input?.permissions || {} : {}, scope: always ? 'session' : 'turn' };
        else if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
          result = { decision: approved ? (always ? 'approved_for_session' : 'approved') : { denied: { rejection: 'The user declined this action in the chat window.' } } };
        } else result = { decision: approved ? (always ? 'acceptForSession' : 'accept') : 'decline' };
        this.codexServer?.respond(pending.appServer.id, result);
        return true;
      } catch { return false; }
    }
    if (!approved) return this.control(actionId, { behavior: 'deny', message: 'The user declined this action in the chat window.' });
    return this.control(actionId, { behavior: 'allow', updatedInput: pending.input || {}, ...(always && pending.suggestions.length ? { updatedPermissions: pending.suggestions } : {}) });
  }

  /** Answers an AskUserQuestion: `answers` maps each question text to the chosen label(s). */
  respondToQuestion(actionId: string, answers: Record<string, unknown> | null | undefined): boolean {
    const pending = this.approvals.get(actionId);
    if (!pending) return false;
    if (pending.appServer) {
      this.approvals.delete(actionId);
      const byId: Record<string, { answers: string[] }> = {};
      for (const question of pending.questions) {
        const value = answers?.[question.question] ?? (question.id ? answers?.[question.id] : undefined) ?? '';
        if (question.id) {
          byId[question.id] = { answers: Array.isArray(value) ? value.map(String) : String(value).split(',').map((entry) => entry.trim()).filter(Boolean) };
        }
      }
      try { this.codexServer?.respond(pending.appServer.id, { answers: byId }); return true; }
      catch { return false; }
    }
    return this.control(actionId, { behavior: 'allow', updatedInput: { ...(pending.input || {}), answers: answers || {} } });
  }

  /** agy's "Eligibility check failed" for an account Google wants verified is no outage: one card with the link, no retries. */
  failVerify(agent: string, line: string): boolean {
    if (agent !== 'gemini' || !(ACCOUNT_VERIFY.test(line) || (/Eligibility check failed/i.test(line) && accountBlocked()))) return false;
    this.cancel();
    this.emit('event', { type: 'upstream_error', kind: 'verify', agent, account: accountLabel(), url: verifyUrl(), detail: String(line).trim().slice(0, 400) });
    this.emit('event', { type: 'turn_complete', agent });
    return true;
  }

  /** P17-I: kills the stuck attempt; reruns it after a backoff, or ends the turn with one clean card. */
  failUpstream(agent: string, detail: unknown): void {
    const turn = this.turn;
    this.cancel();
    const attempt = turn?.attempt || 0;
    const backoff = turn?.singleAttempt ? [] : this.backoffMs;
    if (turn && attempt < backoff.length) {
      const wait = backoff[attempt];
      const secs = wait >= 1000 ? `${Number((wait / 1000).toFixed(1))}s` : `${wait}ms`;
      this.emit('event', { type: 'notice', text: `${agent} upstream is unavailable. Retrying in ${secs} (${attempt + 1}/${backoff.length})…`, agent });
      this.retryTimer = setTimeout(() => { this.retryTimer = null; this.start({ ...turn, attempt: attempt + 1 }); }, wait);
      return;
    }
    this.emit('event', { type: 'upstream_error', agent, retries: turn?.singleAttempt ? 0 : this.backoffMs.length, detail: String(detail).trim().slice(0, 400) });
    if (agent === 'codex') this.consumeLine(JSON.stringify({ __appServer: true, method: 'turn/completed', params: {} }), agent);
    else this.emit('event', { type: 'turn_complete', agent });
  }

  cancel(): void {
    const stoppedCodex = this.codexActive || (this.codexWriterWait && !this.preservingCodexWriterWait);
    if (!this.preservingCodexWriterWait && this.codexWriterWait) {
      this.codexGeneration += 1; // invalidate an outstanding timer even when no native turn started
      this.setCodexWriterWait(null);
    }
    this.groqTurn = null;
    this.backgroundCommands.clear();
    clearTimeout(this.retryTimer ?? undefined);
    this.retryTimer = null;
    this.approvals.clear();
    if (this.codexActive) {
      const threadId = this.codexThreadId;
      const turnId = this.codexTurnId;
      this.retireCodexTurn(turnId);
      this.codexActive = false;
      this.codexAcceptEvents = false;
      this.codexTurnId = null;
      this.codexGeneration += 1;
      if (threadId && turnId && this.codexServer) {
        const interrupting = this.codexServer.request('turn/interrupt', { threadId, turnId }).catch(() => {});
        const barrier: Promise<void> = interrupting.finally(() => { if (this.codexInterrupting === barrier) this.codexInterrupting = null; }).then(() => {});
        this.codexInterrupting = barrier;
      }
    }
    if (stoppedCodex) this.armCodexIdle();
    if (this.child && this.child === this.live) return; // the Remote Control process outlives turns
    if (this.child) this.agySubagents.endAll('stopped'); // agy's subagents run inside the process that is about to be killed
    if (this.warmAgy && this.warmAgy !== this.child) this.closeWarmAgy(this.warmAgy, { immediate: true });
    if (this.child && this.child === this.warmAgy) { clearTimeout(this.warmAgyTimer ?? undefined); this.warmAgyTimer = null; this.warmAgy = null; }
    if (this.keyTurn && !this.keyTurn.settled) this.settleKeyTurn();
    clearTimeout(this.child?.watchdog ?? undefined);
    clearTimeout(this.child?.agyErrorHangTimer ?? undefined);
    this.inlineReactionScanner.reset();
    this.stripLeadingNewlinesAfterReact = false;
    killTree(this.child, execFile, { stopScope: this.stopScope });
    this.child = null;
  }

  /** Extension shutdown: the live process goes too. */
  dispose(): void {
    clearInterval(this.bridgeTimer ?? undefined);
    this.cancel();
    clearTimeout(this.codexIdleTimer ?? undefined);
    this.codexIdleTimer = null;
    this.closeWarmAgy(this.warmAgy, { immediate: true });
    if (this.live) killTree(this.live, execFile, { stopScope: this.stopScope });
    this.live = null;
    this.codexServer?.dispose();
    this.codexServer = null;
    this.codexServerAccount = null;
    this.codexThreadId = null;
  }

  /** P17-F: the user's Stop / Steer Now. Ends the running turn now and says so, unlike a silent cancel(). */
  interrupt(): boolean {
    if (this.codexWriterWait) {
      this.cancel();
      this.emit('event', { type: 'turn_complete', interrupted: true, agent: 'codex' });
      return true;
    }
    if (this.codexActive) {
      const threadId = this.codexThreadId;
      const turnId = this.codexTurnId;
      this.retireCodexTurn(turnId);
      this.codexActive = false;
      this.codexAcceptEvents = false;
      this.codexTurnId = null;
      this.codexGeneration += 1;
      this.approvals.clear();
      if (threadId && turnId && this.codexServer) {
        const interrupting = this.codexServer.request('turn/interrupt', { threadId, turnId }).catch(() => {});
        const barrier: Promise<void> = interrupting.finally(() => { if (this.codexInterrupting === barrier) this.codexInterrupting = null; }).then(() => {});
        this.codexInterrupting = barrier;
      }
      this.armCodexIdle();
      this.emit('event', { type: 'turn_complete', interrupted: true, agent: 'codex' });
      return true;
    }
    // Live Remote Control: ask Claude to stop the turn; the process (and the phone link) stays.
    if (this.live && this.child === this.live) {
      if (this.live.turnCompleted) return false;
      this.sendControl({ subtype: 'interrupt' }).catch(() => {});
      this.live.turnCompleted = true;
      this.approvals.clear();
      this.emit('event', { type: 'turn_complete', interrupted: true });
      return true;
    }
    const child = this.child;
    if (!child && !this.retryTimer) return false;
    this.cancel();
    if (!child?.turnCompleted) this.emit('event', { type: 'turn_complete', interrupted: true });
    return true;
  }
}

/**
 * P17-F: child.kill() on Windows only ends the direct child. A .cmd shim runs
 * under cmd.exe (shell: true), so the real node/CLI process would live on as
 * an orphan; taskkill /T takes the whole tree. No stdin Ctrl+C first: over a
 * pipe \x03 is just a byte (Windows only raises CTRL_C_EVENT for a console),
 * and interactive Claude would read it as a malformed stream-json line.
 */
function killTree(child: ManagedChildProcess | null | undefined, execFileImpl: typeof execFile = execFile, { platform = process.platform, descendants = descendantPids, signal = process.kill.bind(process), stopScope = null, sigkillDelayMs = 2000 }: KillTreeOptions = {}): void {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (platform === 'win32' && child.pid) {
    execFileImpl('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, (error) => { if (error) child.kill(); });
    return;
  }
  // Linux systemd scope: stopping the scope reaps the entire cgroup, including any detached/re-parented orphans.
  if (platform === 'linux' && child._clankerScopeUnit) {
    if (stopScope) { try { stopScope(child._clankerScopeUnit); } catch { /* best effort */ } }
    else { try { execFileImpl('systemctl', ['--user', 'stop', '--no-block', child._clankerScopeUnit], { timeout: 5000 }, () => {}); } catch { /* best effort */ } }
  }
  // Linux and macOS: SIGTERM reaches only the CLI itself, and a tool it started (a build, a dev server) would carry on
  // with nobody listening. Collect the tree first, since children are re-parented once their parent is gone.
  const children = child.pid ? descendants(child.pid) : [];
  child.kill();
  for (const pid of children.reverse()) { try { signal(pid, 'SIGTERM'); } catch { /* already gone */ } }
  if (sigkillDelayMs > 0) {
    const survivors = [...children, ...(child.pid ? [child.pid] : [])];
    const escalate = setTimeout(() => {
      for (const pid of survivors) {
        try { signal(pid, 'SIGKILL'); } catch { /* already gone */ }
      }
    }, sigkillDelayMs);
    escalate.unref?.();
  }
}

/** Every process below `pid`, found with pgrep (which exits 1 when a process has no children). */
function descendantPids(pid: number): number[] {
  const found: number[] = [];
  const walk = (parent: number): void => {
    let out = '';
    try { out = execFileSync('pgrep', ['-P', String(parent)], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return; }
    for (const line of out.split('\n')) {
      const child = Number(line);
      if (child > 1 && !found.includes(child)) { found.push(child); walk(child); }
    }
  };
  walk(pid);
  return found;
}

module.exports = { StreamEngine, normalizeEvent, normalizeEvents, killTree, contextTokensOf, contextWindowOf, contextGrowthOf, toolTarget, geminiToolTarget, editDiff, stepsLabel, stepsChecklist, extractInlineImages, extractInlineReaction, stripInlineReactBlocks };
