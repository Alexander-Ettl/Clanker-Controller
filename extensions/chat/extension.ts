'use strict';

import type { Chat, ChatMessage, ChatSummary, QueuedTurn, ToolEvent } from './types/chat';

require('./lib/dev-ts-hook');

const vscode = require('vscode') as typeof import('vscode');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { pathToFileURL } = require('node:url') as typeof import('node:url');

type AnyRecord = Record<string, any>;

interface ExtensionToolEvent extends ToolEvent {
  [key: string]: any;
}

interface ExtensionChatMessage extends ChatMessage {
  event?: ExtensionToolEvent;
  [key: string]: any;
}

interface ExtensionChat extends Chat {
  messages: ExtensionChatMessage[];
  turnQueue?: AnyRecord;
  [key: string]: any;
}

interface AgentListEntry {
  id: string;
  label: string;
  command: string;
}

interface InjectTarget {
  agentId: string;
  modelId: string | null;
}

interface CadProgramOrientation {
  upAxis: string;
  label?: string;
  yaw?: number;
  pitch?: number;
}

interface ConnectionRetryState {
  timer: ReturnType<typeof setTimeout> | null;
  phase: string;
  attempt: number;
  immediateUsed: number;
  immediateMax: number;
  pollCount: number;
  nextAt: number;
  delayMs: number;
  retryTurn: AnyRecord | null;
  queuedId: string | null;
  resumeQueue: boolean;
  agent: string;
  kind: string;
  detail: string;
  startedAt: number;
}

interface ActiveConnectionRetry {
  phase: string;
  immediateUsed: number;
  pollCount: number;
  resumeQueue: boolean;
  startedAt: number;
  agent: string;
}

interface IdleChatEntry {
  chat: ExtensionChat;
  file: string;
  stamp: string;
  bytes: number;
}

interface PanelLike {
  webview: import('vscode').Webview;
  title?: string;
  visible?: boolean;
  active?: boolean;
  viewColumn?: import('vscode').ViewColumn;
  iconPath?: import('vscode').Uri | { light: import('vscode').Uri; dark: import('vscode').Uri };
  reveal: (viewColumn?: import('vscode').ViewColumn, preserveFocus?: boolean) => void;
  dispose?: () => void;
  onDidDispose: (listener: () => void) => import('vscode').Disposable;
  onDidChangeViewState?: (listener: (e: any) => void) => import('vscode').Disposable;
  sidebar?: boolean;
}

function lazyMod<T = AnyRecord>(loader: () => T): () => T {
  let mod: T | undefined;
  return () => (mod ||= loader());
}
function lazyFn(getMod: () => AnyRecord, key: string): (...args: any[]) => any {
  return (...args: any[]) => getMod()[key](...args);
}
function lazyCtor(getMod: () => AnyRecord, key: string): any {
  const proxy: any = new Proxy(function () {}, {
    construct(_target, args, newTarget) {
      const Ctor = getMod()[key];
      return Reflect.construct(Ctor, args, newTarget === proxy ? Ctor : newTarget);
    },
    apply(_target, thisArg, args) {
      return Reflect.apply(getMod()[key], thisArg, args);
    },
    get(_target, prop) { return getMod()[key][prop]; },
    set(_target, prop, value) { getMod()[key][prop] = value; return true; },
    has(_target, prop) { return prop in getMod()[key]; },
  });
  return proxy;
}
function lazyProxy<T extends object = AnyRecord>(loader: () => T): T {
  let mod: T | undefined;
  const load = (): AnyRecord => (mod ||= loader()) as AnyRecord;
  return new Proxy({} as T, {
    get(_target, prop) { return load()[prop as string]; },
    set(_target, prop, value) { load()[prop as string] = value; return true; },
    has(_target, prop) { return prop in load(); },
    ownKeys() { return Reflect.ownKeys(load()); },
    getOwnPropertyDescriptor(_target, prop) { return Object.getOwnPropertyDescriptor(load(), prop); },
  });
}

const crypto = lazyProxy<typeof import('node:crypto')>(() => require('node:crypto'));
const getPtySessionMod = lazyMod(() => require('./lib/pty-session.ts'));
const TerminalSessionManager = lazyCtor(getPtySessionMod, 'TerminalSessionManager');
const getVideoCompatMod = lazyMod(() => require('./lib/video-compat.ts'));
const playableVideo = lazyFn(getVideoCompatMod, 'playableVideo');
const getPreviewImageSizeMod = lazyMod(() => require('./lib/preview-image-size.ts'));
const previewImageSize = lazyFn(getPreviewImageSizeMod, 'imageSize');
const readPreviewImageSize = lazyFn(getPreviewImageSizeMod, 'readPreviewImageSize');
const getFeedbackService = () => require('./lib/feedback.ts').FeedbackService;
const getRepairMod = lazyMod(() => require('./lib/repair.ts'));
const repairStorage = lazyFn(getRepairMod, 'repairStorage');
const describeRepair = lazyFn(getRepairMod, 'describe');
const getSettingsFileMod = lazyMod(() => require('./lib/settings-file.ts'));
const createSettingsFile = lazyFn(getSettingsFileMod, 'createSettingsFile');
const settingsSchemaFrom = lazyFn(getSettingsFileMod, 'schemaFrom');
const applyRecommendedSettings = lazyFn(getSettingsFileMod, 'applyRecommendedSettings');
const log = lazyProxy(() => require('./lib/log.ts')); // the Logs popup and the "Clanker Controller" output channel
const getResetCreditsMod = lazyMod(() => require('./lib/reset-credits.ts'));
const ResetCredits = lazyCtor(getResetCreditsMod, 'ResetCredits');
const { readQuotas, cachedQuotas, onDidChangeQuotas, recordClaudeUsage, claudeUsageAge, recordAntigravityLimit, recordUsageLimit, refreshQuotas, republishQuotas } = require('./lib/quota-bridge.ts');
const getAntigravityQuotaMod = lazyMod(() => require('./lib/antigravity-quota.ts'));
const stopOwnHub = lazyFn(getAntigravityQuotaMod, 'stopOwnHub');
const resetQuotaConnection = lazyFn(getAntigravityQuotaMod, 'resetConnection');
const getClaudeUsageMod = lazyMod(() => require('./lib/claude-usage.ts'));
const probeClaudeUsage = lazyFn(getClaudeUsageMod, 'probeClaudeUsage');
const getCliTelemetryMod = lazyMod(() => require('./lib/cli-telemetry.ts'));
const configureCliTelemetry = lazyFn(getCliTelemetryMod, 'configureCliTelemetry');
const cliTelemetry = lazyFn(getCliTelemetryMod, 'cliTelemetry');
const unrenderedTracker = lazyProxy(() => require('./lib/unrendered-tracker.ts'));
const getGitEnvMod = lazyMod(() => require('./lib/git-env.ts'));
const repairGitConfigEnv = lazyFn(getGitEnvMod, 'repairGitConfigEnv');
const getCliEnvMod = lazyMod(() => require('./lib/cli-env.ts'));
const configureAppRoot = lazyFn(getCliEnvMod, 'configureAppRoot');
const cliTelemetryEnabled = () => vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('cliTelemetry', true) !== false;
const formattingLogEnabled = () => vscode.workspace.getConfiguration('aiChatPanel').get('formattingLog', false);
const formattingLogFile = sessionDir => path.join(sessionDir, 'formatting-log.jsonl');
async function recordFormatting(sessionDir, entry) {
  if (!formattingLogEnabled()) return;
  try {
    await fs.promises.appendFile(formattingLogFile(sessionDir), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 });
  } catch (error) {
    log.warn('formatting', 'Could not save local formatting diagnostics:', error.code);
  }
}
const flagUnrenderedEventsEnabled = () => vscode.workspace.getConfiguration('aiChatPanel').get('flagUnrenderedEvents', false);

// Claude's real usage after a restart or a quiet spell: `claude -p /usage` is a local command
// (0 tokens), so it's asked whenever the last real reading is 15+ minutes old or a window rolled over.
const USAGE_PROBE_AFTER_MS = 15 * 60 * 1000;
let usageProbe = null;
const WAITING_PROBE_AFTER_MS = 90 * 1000; // a prompt is waiting for Claude's reset: look often enough to notice a manual one
function refreshClaudeUsage(cwd, maxAge = USAGE_PROBE_AFTER_MS) {
  if (usageProbe || claudeUsageAge() < maxAge) return usageProbe;
  usageProbe = probeClaudeUsage(cwd).then((windows) => recordClaudeUsage(windows)).catch(() => {}).finally(() => { usageProbe = null; });
  return usageProbe;
}
const getMarkupMod = lazyMod(() => require('./lib/markup.ts'));
const readMarkup = lazyFn(getMarkupMod, 'readMarkup');
const writeMarkup = lazyFn(getMarkupMod, 'writeMarkup');
const cleanMarkup = lazyFn(getMarkupMod, 'cleanMarkup');
const sidecarPath = lazyFn(getMarkupMod, 'sidecarPath');
const getPdfReview = lazyMod(() => require('./lib/pdf-review.ts'));
const annotatePdf = (...args) => getPdfReview().annotatePdf(...args);
const cleanReview = (...args) => getPdfReview().cleanReview(...args);
const editorHooks = lazyProxy(() => require('./lib/editor-hooks.ts'));
const getVoiceCaptureMod = lazyMod(() => require('./lib/voice-capture.ts'));
const VoiceCapture = lazyCtor(getVoiceCaptureMod, 'VoiceCapture');
const getLocalSttMod = lazyMod(() => require('./lib/local-stt.ts'));
const LocalSttManager = lazyCtor(getLocalSttMod, 'LocalSttManager');
const getLocalDecisionMod = lazyMod(() => require('./lib/local-decision.ts'));
const LocalDecisionManager = lazyCtor(getLocalDecisionMod, 'LocalDecisionManager');
const getLocalChatMod = lazyMod(() => require('./lib/local-chat.ts'));
const checkLocalModel = lazyFn(getLocalChatMod, 'checkLocalModel');
const getVoiceLearnMod = lazyMod(() => require('./lib/voice-learn.ts'));
const learnedCorrections = lazyFn(getVoiceLearnMod, 'learnedCorrections');
const providers = lazyProxy(() => require('./lib/providers/index.ts')); // the coding-agent CLIs Clanker drives (docs/adding-a-provider.md)
const getProvidersSharedMod = lazyMod(() => require('./lib/providers/shared.ts'));
const launchFailure = lazyFn(getProvidersSharedMod, 'launchFailure');
const getVoiceHotkeyMod = lazyMod(() => require('./lib/voice-hotkey.ts'));
const VoiceHotkey = lazyCtor(getVoiceHotkeyMod, 'VoiceHotkey');
const getDictateSocketMod = lazyMod(() => require('./lib/dictate-socket.ts'));
const DictateSocket = lazyCtor(getDictateSocketMod, 'DictateSocket');
const getGroqAccountMod = lazyMod(() => require('./lib/groq-account.ts'));
const GroqAccount = lazyCtor(getGroqAccountMod, 'GroqAccount');
const getTypingAssistMod = lazyMod(() => require('./lib/typing-assist.ts'));
const typingPreferences = (...args) => getTypingAssistMod().preferences(...args);
const typingSuggestionsEnabled = (...args) => getTypingAssistMod().suggestionsEnabled(...args);
const typingPredictions = (...args) => getTypingAssistMod().predictions(...args);
const spellTargets = (...args) => getTypingAssistMod().spellTargets(...args);
const suggestFromVocabulary = (...args) => getTypingAssistMod().suggestFromVocabulary(...args);
const allowsRemoteTyping = (...args) => getTypingAssistMod().allowsRemoteTyping(...args);
const getProseMaskMod = lazyMod(() => require('./webview-src/scripts/prose-mask.ts'));
const foldTypingWord = lazyFn(getProseMaskMod, 'fold');
const maskTypingProse = lazyFn(getProseMaskMod, 'mask');
const predictionTarget = lazyFn(getProseMaskMod, 'predictionTarget');
let typingAssist;
let typingPreferenceWrite = Promise.resolve();
const typingPrefs = () => typingPreferences(vscode.workspace.getConfiguration('aiChatPanel').get('typingAssist'));
const voiceDictionary = lazyProxy(() => require('./lib/voice-dictionary.ts'));
const scanProjects = (...args) => require('./lib/voice-scan-projects.ts').scanProjects(...args);
const chatFamilies = lazyProxy(() => require('./lib/chat-families.ts'));
const getSessionDirMod = lazyMod(() => require('./lib/session-dir.ts'));
const resolveSessionDir = lazyFn(getSessionDirMod, 'resolveSessionDir');
const openSecureTransfer = (...args) => require('./lib/secure-transfer-panel.ts').openSecureTransfer(...args);
const secureRecipientsStore = lazyProxy(() => require('./lib/secure-recipients.ts'));
const secureTransferHost = lazyProxy(() => require('./lib/secure-transfer-host.ts'));
const mapTiles = lazyProxy(() => require('./lib/map-tiles.ts'));
const openSecretDrop = (...args) => require('./lib/secret-drop-panel.ts').openSecretDrop(...args);
const secretDropHost = lazyProxy(() => require('./lib/secret-drop-host.ts'));
const getChatRecoveryMod = lazyMod(() => require('./lib/chat-recovery.ts'));
const ChatRecovery = lazyCtor(getChatRecoveryMod, 'ChatRecovery');
const writeMicroHandoff = (...args) => require('./lib/handoff.ts').writeMicroHandoff(...args);
const formatMicroHandoffPrompt = (...args) => require('./lib/handoff.ts').formatMicroHandoffPrompt(...args);
const toolQuote = lazyProxy(() => require('./lib/tool-quote.ts'));
const composerMentions = lazyProxy(() => require('./webview-src/scripts/composer-mentions.ts'));
const getGithubRefsMod = lazyMod(() => require('./lib/github-refs.ts'));
const GithubRefService = lazyCtor(getGithubRefsMod, 'GithubRefService');
const parseGitHubUrl = lazyFn(getGithubRefsMod, 'parseGitHubUrl');
const fetchGithubImageDataUrl = lazyFn(getGithubRefsMod, 'fetchGithubImageDataUrl');
const contactsStore = lazyProxy(() => require('./lib/contacts.ts'));
const getMediaBinMod = lazyMod(() => require('./lib/media-bin.ts'));
const MediaBinStore = lazyCtor(getMediaBinMod, 'MediaBinStore');
const readVideoHarnessDoc = lazyFn(getMediaBinMod, 'readVideoHarnessDoc');
const summarizeOtioFile = (...args) => require('./lib/otio-summary.ts').summarizeOtioFile(...args);
const getVideoPresets = lazyMod(() => require('./lib/video-presets.ts'));
const getVideoRoutines = lazyMod(() => require('./lib/video-routines.ts'));
const getLaneSupervisorMod = lazyMod(() => require('./lib/lane-supervisor.ts'));
const detectLanePreviewFromEvent = lazyFn(getLaneSupervisorMod, 'detectLanePreviewFromEvent');
const buildLaneHandoffPrompt = lazyFn(getLaneSupervisorMod, 'buildLaneHandoffPrompt');
const LaneSupervisor = lazyCtor(getLaneSupervisorMod, 'LaneSupervisor');

let sharedMediaBin = null;
function getMediaBin(sessionDir) {
  if (!sharedMediaBin) {
    sharedMediaBin = new MediaBinStore({
      storageDir: sessionDir ? path.join(sessionDir, 'media-bins') : undefined,
    });
  }
  return sharedMediaBin;
}
function mediaProjectKey(run, fallbackWorkspaceDir = '') {
  return run?.chat?.projectId || run?.deps?.workspaceDir || fallbackWorkspaceDir || 'default';
}

let sharedGithubRefs = null;
function getGithubRefs(sessionDir) {
  if (!sharedGithubRefs) {
    sharedGithubRefs = new GithubRefService({
      cacheFile: sessionDir ? path.join(sessionDir, 'github-refs-cache.json') : null,
    });
  }
  return sharedGithubRefs;
}
const contactsFile = (sessionDir) => (sessionDir ? path.join(sessionDir, 'contacts.json') : null);

async function resolveLiveContextChip(run, kind) {
  const cwd = run.deps.workspaceDir || null;
  if (kind === 'selection') {
    const editor = vscode.window?.activeTextEditor;
    if (!editor || editor.selection.isEmpty) return { token: '@selection', summary: 'No active editor selection.' };
    const doc = editor.document;
    const rel = cwd && doc.uri.fsPath ? path.relative(cwd, doc.uri.fsPath) : (doc.uri.fsPath || doc.fileName || 'editor');
    const startLine = editor.selection.start.line + 1;
    const endLine = editor.selection.end.line + 1;
    const selected = doc.getText(editor.selection).slice(0, 12000);
    return { token: '@selection', summary: `${rel}:${startLine}-${endLine}`, content: selected };
  }
  if (kind === 'problems') {
    const all = typeof vscode.languages?.getDiagnostics === 'function' ? vscode.languages.getDiagnostics() : [];
    const lines = [];
    for (const [uri, diags] of all) {
      for (const d of diags || []) {
        if (d.severity > 1) continue; // Error (0) and Warning (1)
        const rel = cwd && uri?.fsPath ? path.relative(cwd, uri.fsPath) : (uri?.fsPath || '');
        const sev = d.severity === 0 ? 'ERR' : 'WARN';
        const line = (d.range?.start?.line ?? 0) + 1;
        lines.push(`${sev} ${rel}:${line} ${d.message}`);
        if (lines.length >= 25) break;
      }
      if (lines.length >= 25) break;
    }
    return { token: '@problems', summary: lines.length ? `${lines.length} workspace diagnostics` : 'No workspace errors or warnings.', content: lines.join('\n') };
  }
  if (kind === 'diff') {
    if (!cwd) return { token: '@diff', summary: 'No workspace directory.' };
    try {
      const diff = await gitTree.execGit(cwd, ['diff', 'HEAD', '--stat', '-p']).catch(() => gitTree.execGit(cwd, ['diff']));
      const clipped = String(diff || '').trim().slice(0, 14000);
      return { token: '@diff', summary: clipped ? `Working tree diff in ${path.basename(cwd)}` : 'Working tree is clean.', content: clipped };
    } catch {
      return { token: '@diff', summary: 'Not a git repository or git diff unavailable.' };
    }
  }
  if (kind === 'terminal') {
    const active = vscode.window?.activeTerminal;
    const lastShell = [...(run.chat?.messages || [])].reverse().find((m) => m.role === 'tool' && /^(?:bash|shell|run_command|powershell|command_execution)$/i.test(String(m.event?.name || '')));
    const parts = [];
    if (active?.name) parts.push(`Active VS Code terminal: ${active.name}`);
    if (lastShell?.event) {
      parts.push(`Last shell command: ${lastShell.event.command || ''}`);
      if (lastShell.event.output) parts.push(String(lastShell.event.output).slice(-4000));
    }
    return { token: '@terminal', summary: parts.length ? 'Terminal & latest shell output' : 'No active terminal output.', content: parts.join('\n') };
  }
  if (kind === 'view') {
    const renderPath = run.cadLiveTracker?.lastRenderPath || '';
    const modelPath = run.cadLiveTracker?.lastModelPath || '';
    const videoFramePath = run.lastVideoFramePath || '';
    const attach = renderPath && fs.existsSync(renderPath)
      ? renderPath
      : (videoFramePath && fs.existsSync(videoFramePath) ? videoFramePath : '');
    const isVideoView = !renderPath && Boolean(attach && attach === videoFramePath);
    const summary = attach
      ? (isVideoView ? `Video frame snapshot: ${path.basename(attach)}` : `CAD render snapshot: ${path.basename(attach)}`)
      : modelPath
        ? `Active CAD model: ${path.basename(modelPath)}`
        : 'No active CAD or video view snapshot.';
    const content = [modelPath ? `Model: ${modelPath}` : '', renderPath ? `Render: ${renderPath}` : '', isVideoView ? `Video frame: ${videoFramePath}` : ''].filter(Boolean).join('\n');
    return { token: '@view', summary, content, attachPath: attach };
  }
  return null;
}

function collectTurnMentionContext(run, message, text) {
  const entities = Array.isArray(message.mentions) ? message.mentions : [];
  const contacts = contactsStore.list(contactsFile(run.deps.sessionDir));
  const shareIntent = message.shareIntent?.handle
    ? { ...message.shareIntent, contact: contactsStore.findByHandle(contactsFile(run.deps.sessionDir), message.shareIntent.handle) }
    : composerMentions.detectShareDirective(text, contacts);

  // 1. Live IDE & CAD context chips (@selection, @problems, @diff, @terminal, @view)
  const wantedContexts = new Set();
  for (const e of entities) if (e.kind === 'context') wantedContexts.add(String(e.meta?.id || e.token.slice(1)).toLowerCase());
  for (const m of text.matchAll(/(?:^|[\s([{"'])@(selection|problems|diff|terminal|view)\b/gi)) wantedContexts.add(m[1].toLowerCase());

  // 2. #PR / #Issue / branch / commit refs
  const refEntities = entities.filter((e) => ['pr', 'issue', 'branch', 'commit'].includes(e.kind));
  const seenRefNum = new Set(refEntities.filter((e) => e.meta?.number).map((e) => Number(e.meta.number)));
  for (const m of text.matchAll(/(?:^|[\s([{"'])#([1-9]\d{0,5})\b/g)) {
    const num = Number(m[1]);
    if (!seenRefNum.has(num)) {
      seenRefNum.add(num);
      refEntities.push({ kind: 'pr', token: `#${num}`, label: `#${num}`, meta: { number: num } });
    }
  }

  // 3. @project, @chat, @wt / @lane, @clip / @tc / @shot (purely synchronous)
  const resolvedProjects = [];
  const resolvedChats = [];
  const resolvedWorktrees = [];
  const resolvedClips = [];
  const resolvedTimecodes = [];
  const resolvedShots = [];
  const bin = getMediaBin(run.deps.sessionDir);
  const binKey = mediaProjectKey(run);
  const seenClipIds = new Set();
  const pushClip = (clip) => {
    if (!clip || seenClipIds.has(clip.id)) return;
    seenClipIds.add(clip.id);
    resolvedClips.push(clip);
  };
  for (const e of entities) {
    if (e.kind === 'project' && e.meta?.root) resolvedProjects.push({ name: e.label || e.meta.name, root: e.meta.root });
    else if (e.kind === 'chat' && e.meta?.chatId) resolvedChats.push({ id: e.meta.chatId, title: e.label || e.meta.title || e.meta.chatId, excerpt: e.meta.excerpt || '' });
    else if ((e.kind === 'worktree' || e.kind === 'lane') && (e.meta?.branch || e.meta?.path || e.label)) {
      resolvedWorktrees.push({ branch: e.meta?.branch || e.label, path: e.meta?.path || '', dirty: e.meta?.dirty || 0 });
    } else if (e.kind === 'clip') {
      const found = bin.get(binKey, e.meta?.id || e.meta?.name || String(e.token || '').replace(/^@clip:/i, ''));
      if (found) pushClip(found);
      else if (e.meta?.path) pushClip(e.meta);
    } else if (e.kind === 'tc') {
      resolvedTimecodes.push(e.meta?.value || String(e.token || '').replace(/^@tc:/i, ''));
    } else if (e.kind === 'shot') {
      resolvedShots.push(e.meta || { id: String(e.token || '').replace(/^@shot:/i, '') });
    }
  }
  for (const m of text.matchAll(/(?:^|[\s([{"'])@clip:([A-Za-z0-9._-]+)/gi)) {
    const found = bin.get(binKey, m[1]);
    if (found) pushClip(found);
  }
  for (const m of text.matchAll(/(?:^|[\s([{"'])@tc:([0-9:.–-]+)/gi)) {
    if (!resolvedTimecodes.includes(m[1])) resolvedTimecodes.push(m[1]);
  }
  for (const m of text.matchAll(/(?:^|[\s([{"'])@shot:([A-Za-z0-9._-]+)/gi)) {
    const id = m[1];
    if (!resolvedShots.some((s) => (s.id || s) === id)) {
      let matched = null;
      for (const clip of bin.list(binKey)) {
        const hit = (clip.shots || []).find((s) => String(s.id || '').toLowerCase() === id.toLowerCase());
        if (hit) { matched = { ...hit, clip: clip.name }; break; }
      }
      resolvedShots.push(matched || { id });
    }
  }
  const hasVideoAttachments = (message.attachments || []).some((a) => getMediaBinMod().VIDEO_EXT_RE.test(String(a?.path || a || '')));
  const videoHarness = (resolvedClips.length || resolvedTimecodes.length || resolvedShots.length || hasVideoAttachments)
    ? readVideoHarnessDoc(run.deps.workspaceDir)
    : null;

  const finish = (resolvedContexts, resolvedRefs, extraAttachments) => ({
    directivePrefix: composerMentions.buildMentionDirectives({
      text,
      entities,
      models: getAvailableModels(),
      resolvedRefs,
      resolvedContexts,
      resolvedProjects,
      resolvedChats,
      resolvedWorktrees,
      resolvedClips,
      resolvedTimecodes,
      resolvedShots,
      videoHarness,
      shareIntent,
    }),
    shareIntent,
    extraAttachments,
  });

  // Fast synchronous path: zero extra microtasks when the turn has no live context or GitHub #ref lookups.
  if (!wantedContexts.size && !(refEntities.length && run.deps.workspaceDir)) {
    return finish([], [], []);
  }

  return (async () => {
    const resolvedContexts = [];
    const extraAttachments = [];
    for (const ctxId of wantedContexts) {
      const item = await resolveLiveContextChip(run, ctxId).catch(() => null);
      if (item) {
        resolvedContexts.push(item);
        if (item.attachPath) extraAttachments.push(item.attachPath);
      }
    }
    const resolvedRefs = [];
    if (refEntities.length && run.deps.workspaceDir) {
      const svc = getGithubRefs(run.deps.sessionDir);
      const cached = await svc.query(run.deps.workspaceDir, '').catch(() => ({ items: [] }));
      for (const ref of refEntities.slice(0, 6)) {
        const num = Number(ref.meta?.number);
        const fromCache = num ? (cached.items || []).find((i) => i.number === num) : null;
        if (fromCache) resolvedRefs.push(fromCache);
        else if (ref.meta?.title || ref.meta?.url) resolvedRefs.push({ kind: ref.kind, number: num || undefined, label: ref.label, token: ref.token, ...ref.meta });
      }
    }
    return finish(resolvedContexts, resolvedRefs, extraAttachments);
  })();
}

// The Routing tab's setup guides link here by key, so the webview can't open arbitrary addresses.
const ROUTING_LINKS = {
  cfSignup: 'https://dash.cloudflare.com/sign-up',
  cfAi: 'https://dash.cloudflare.com/?to=/:account/ai/workers-ai',
  groqKeys: 'https://console.groq.com/keys',
  groqLimits: 'https://console.groq.com/dashboard/limits',
};
// Settings behind the Loops tab's switches. Only these two can be written from the webview.
const COMPLIANCE_SETTINGS = { scout: 'complianceScout', redact: 'complianceRedact' };
const getChildProcessMod = lazyMod(() => require('node:child_process'));
const execFile = lazyFn(getChildProcessMod, 'execFile');
const spawn = lazyFn(getChildProcessMod, 'spawn');
let streamEngineTestOverride = null;
function setStreamEngineForTests(ctor) { streamEngineTestOverride = ctor || null; }
const getStreamEngineMod = lazyMod(() => require('./lib/stream-engine.ts'));
const getRustEngineMod = lazyMod(() => require('./lib/rust-engine.ts'));
const RustStreamEngine = lazyCtor(getRustEngineMod, 'RustStreamEngine');
const isRustCoreEnabled = lazyFn(getRustEngineMod, 'isRustCoreEnabled');
const isClankerdEnabled = lazyFn(getRustEngineMod, 'isClankerdEnabled');
const ensureLocalDaemon = lazyFn(getRustEngineMod, 'ensureLocalDaemon');
const getLocalDaemon = lazyFn(getRustEngineMod, 'getLocalDaemon');
const getActiveServiceClient = lazyFn(getRustEngineMod, 'getActiveServiceClient');
const disconnectLocalDaemon = lazyFn(getRustEngineMod, 'disconnectLocalDaemon');
const stopLocalDaemon = lazyFn(getRustEngineMod, 'stopLocalDaemon');
const restartLocalDaemon = lazyFn(getRustEngineMod, 'restartLocalDaemon');
const listAllActiveSessions = lazyFn(getRustEngineMod, 'listAllActiveSessions');
const shutdownSharedCore = lazyFn(getRustEngineMod, 'shutdownSharedCore');
const getClankerdClientMod = lazyMod(() => require('./lib/clankerd-client.ts'));
const getSharedDaemonClient = lazyFn(getClankerdClientMod, 'getSharedDaemonClient');
const readSharedDaemonState = lazyFn(getClankerdClientMod, 'readSharedDaemonState');
const getCadProgramsMod = lazyMod(() => require('./lib/cad-programs.ts'));
const detectInstalledCadPrograms = lazyFn(getCadProgramsMod, 'detectInstalledCadPrograms');
const listCadProgramDefaults = lazyFn(getCadProgramsMod, 'listCadProgramDefaults');
let cachedDetectedCadPrograms = null;
const detectedCadPrograms = () => {
  if (!cachedDetectedCadPrograms) {
    try { cachedDetectedCadPrograms = detectInstalledCadPrograms(); } catch { cachedDetectedCadPrograms = []; }
  }
  return cachedDetectedCadPrograms;
};
const getAcpPresetsMod = lazyMod(() => require('./lib/acp-presets.ts'));
const sanitizeAcpAgents = lazyFn(getAcpPresetsMod, 'sanitizeAcpAgents');
const sanitizeAcpAgentEntry = lazyFn(getAcpPresetsMod, 'sanitizeAcpAgentEntry');
const syncAcpProviders = lazyFn(getAcpPresetsMod, 'syncAcpProviders');
const listAcpAgentsForUi = lazyFn(getAcpPresetsMod, 'listAcpAgentsForUi');
const normalizeAcpAgentId = lazyFn(getAcpPresetsMod, 'normalizeAcpAgentId');
const parseArgsString = lazyFn(getAcpPresetsMod, 'parseArgsString');
const resolveAcpPreset = lazyFn(getAcpPresetsMod, 'resolveAcpPreset');
const getAcpModelsMod = lazyMod(() => require('./lib/acp-models.ts'));
const discoverAcpAgentModels = lazyFn(getAcpModelsMod, 'discoverAcpAgentModels');
const getAcpQuotaMod = lazyMod(() => require('./lib/acp-quota.ts'));
const recordAcpUsage = lazyFn(getAcpQuotaMod, 'recordAcpUsage');
const recordAcpRateLimit = lazyFn(getAcpQuotaMod, 'recordAcpRateLimit');
const getProviderCatalogMod = lazyMod(() => require('./lib/provider-catalog.ts'));
const buildUnifiedProviderCatalog = lazyFn(getProviderCatalogMod, 'buildUnifiedProviderCatalog');
const getAcpAuthSpec = lazyFn(getProviderCatalogMod, 'getAcpAuthSpec');
const buildInstallTerminalCommand = lazyFn(getProviderCatalogMod, 'buildInstallTerminalCommand');
const getAcpBridgeMod = lazyMod(() => require('./lib/acp-bridge.ts'));
const probeAcpAgent = lazyFn(getAcpBridgeMod, 'probeAcpAgent');
const getAcpToolsMod = lazyMod(() => require('./lib/acp-tools.ts'));
const formatAcpPlanAsTodo = lazyFn(getAcpToolsMod, 'formatAcpPlanAsTodo');
const acpDiscoveredModelsByAgent = new Map();
const acpProbeResultsByAgent = new Map();
function readAcpAgentsSetting() {
  let raw;
  try { raw = vscode.workspace.getConfiguration('aiChatPanel').get('acpAgents', {}); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length === 0) return null;
  const out = sanitizeAcpAgents(raw);
  return Object.keys(out).length > 0 ? out : null;
}
function isDaemonModeEnabled() {
  const cfg = () => vscode.workspace.getConfiguration('aiChatPanel');
  return isRustCoreEnabled(() => cfg().get('experimentalRustCore', true))
    && isClankerdEnabled(() => cfg().get('experimentalClankerd', true));
}
const makeStreamEngine = (opts) => {
  if (streamEngineTestOverride) return new streamEngineTestOverride(opts);
  const cfg = () => vscode.workspace.getConfiguration('aiChatPanel');
  if (!isRustCoreEnabled(() => cfg().get('experimentalRustCore', true))) {
    const { StreamEngine } = getStreamEngineMod();
    return new StreamEngine(opts);
  }
  const acpAgents = opts?.acpAgents || readAcpAgentsSetting();
  const extra: AnyRecord = {};
  if (acpAgents) extra.acpAgents = acpAgents;
  if (!opts?.clankerd && !opts?.transport && isClankerdEnabled(() => cfg().get('experimentalClankerd', true))) {
    const daemon = getLocalDaemon();
    extra.clankerd = daemon?.endpoint
      ? { endpoint: daemon.endpoint, token: daemon.token, ownsDaemon: false, useHostDaemon: true }
      : { useHostDaemon: true, ownsDaemon: false };
  }
  return new RustStreamEngine({ ...opts, ...extra });
};
const getOomGuardMod = lazyMod(() => require('./lib/oom-guard.ts'));
const OomGuard = lazyCtor(getOomGuardMod, 'OomGuard');
const getBinaryLocatorMod = lazyMod(() => require('./lib/binary-locator.ts'));
const locate = lazyFn(getBinaryLocatorMod, 'locate');
const refreshBinaries = lazyFn(getBinaryLocatorMod, 'refresh');
const resolveShim = lazyFn(getBinaryLocatorMod, 'resolveShim');
const terminalCommand = lazyFn(getBinaryLocatorMod, 'terminalCommand');
const getChatStoreMod = lazyMod(() => require('./lib/chat-store.ts'));
const scheduledChatHeld = lazyFn(getChatStoreMod, 'scheduledChatHeld');
const ChatStore = lazyCtor(getChatStoreMod, 'ChatStore');
const markActive = lazyFn(getChatStoreMod, 'markActive');
const ACTIVE_WINDOW_MS = 5 * 60 * 1000;
const deriveFallbackTitle = lazyFn(getChatStoreMod, 'deriveFallbackTitle');
const recoverInterruptedChat = lazyFn(getChatStoreMod, 'recoverInterruptedChat');
const ownedByAnotherHost = lazyFn(getChatStoreMod, 'ownedByAnotherHost');
const chatFolders = lazyProxy(() => require('./lib/chat-folders.ts'));
const projectFolders = lazyProxy(() => require('./lib/project-folders.ts'));
const getCodexThreadTitlesMod = lazyMod(() => require('./lib/codex-thread-titles.ts'));
const CodexThreadTitles = lazyCtor(getCodexThreadTitlesMod, 'CodexThreadTitles');
const codexThreadTitle = lazyFn(getCodexThreadTitlesMod, 'codexThreadTitle');
const { readAgentTitle, hasAgentTitles } = require('./lib/agent-titles.ts');
const getCodexChatSyncMod = lazyMod(() => require('./lib/codex-chat-sync.ts'));
const CodexChatSync = lazyCtor(getCodexChatSyncMod, 'CodexChatSync');
const inputHash = lazyFn(getCodexChatSyncMod, 'inputHash');
const repairImportedPrompts = lazyFn(getCodexChatSyncMod, 'repairImportedPrompts');
const getChatHistoryMod = lazyMod(() => require('./lib/chat-history.ts'));
const historyPage = lazyFn(getChatHistoryMod, 'historyPage');
const historyPageForward = lazyFn(getChatHistoryMod, 'historyPageForward');
const getSubagentDetailsMod = lazyMod(() => require('./lib/subagent-details.ts'));
const subagentDetails = lazyFn(getSubagentDetailsMod, 'subagentDetails');
const getChatFindMod = lazyMod(() => require('./lib/chat-find.ts'));
const historyWindow = lazyFn(getChatFindMod, 'historyWindow');
const getTaskbarStatusMod = lazyMod(() => require('./lib/taskbar-status.ts'));
const summarizeActivity = lazyFn(getTaskbarStatusMod, 'summarizeActivity');
const createTaskbarBridge = lazyFn(getTaskbarStatusMod, 'createTaskbarBridge');
const getUsageHistoryMod = lazyMod(() => require('./lib/usage-history.ts'));
const UsageHistoryAggregator = lazyCtor(getUsageHistoryMod, 'UsageHistoryAggregator');
const getToolOutputStoreMod = lazyMod(() => require('./lib/tool-output-store.ts'));
const lazyOutputRef = lazyFn(getToolOutputStoreMod, 'lazyOutputRef');
let _chatFindInstance = null;
const getChatFind = () => (_chatFindInstance ||= new (getChatFindMod().ChatFind)());
const chatFind = new Proxy({} as AnyRecord, {
  get(_target, prop) {
    const inst = getChatFind();
    const val = inst[prop];
    return typeof val === 'function' ? val.bind(inst) : val;
  },
});
const TOOL_PREVIEW_MAX = 2000, TOOL_PREVIEW_CHARS = 1200; // longer outputs and diffs are sent in full only when the card is opened

function countDiffLines(diff) {
  let added = 0, removed = 0;
  for (let i = 0; i < diff.length; ) {
    const ch = diff.charCodeAt(i);
    if (ch === 43) added++;
    else if (ch === 45) removed++;
    const nl = diff.indexOf('\n', i);
    i = nl === -1 ? diff.length : nl + 1;
  }
  return { added, removed };
}

function cloneEventWithout(event, omit) {
  const copy = {};
  for (const key of Object.keys(event)) {
    if (omit.includes(key)) continue;
    copy[key] = event[key];
  }
  return copy;
}
const getAutoRouterMod = lazyMod(() => require('./lib/auto-router.ts'));
const route = lazyFn(getAutoRouterMod, 'route');
const routeBest = lazyFn(getAutoRouterMod, 'routeBest');
const favoriteAgents = lazyFn(getAutoRouterMod, 'favoriteAgents');
const getRoutingRuntimeMod = lazyMod(() => require('./lib/routing-runtime.ts'));
const routingRuntime = lazyFn(getRoutingRuntimeMod, 'runtime');
const projectStack = lazyFn(getRoutingRuntimeMod, 'projectStack');
const routedImages = lazyFn(getRoutingRuntimeMod, 'routedImages');
const continuedPrompt = lazyFn(getRoutingRuntimeMod, 'continuedPrompt');
const getWorkContextMod = lazyMod(() => require('./lib/work-context.ts'));
const contextAssets = lazyFn(getWorkContextMod, 'contextAssets');
let contextAssetsJson = null; // the rail's category list and icons, read once from media/context-icons
const getRoutingMod = lazyMod(() => require('./lib/routing.ts'));
const windowOf = lazyFn(getRoutingMod, 'windowOf');
const routingCapped = lazyFn(getRoutingMod, 'capped');
// Waiting for usage with no named reset: the usage readings end the wait; this re-check is only the fallback.
const USAGE_RECHECK_MS = 15 * 60 * 1000;
const getModelCatalogMod = lazyMod(() => require('./lib/model-catalog.ts'));
const getModelCatalog = () => getModelCatalogMod().MODEL_CATALOG;
const getAvailableModels = () => getModelCatalogMod().AVAILABLE_MODELS;
const defaultModel = lazyFn(getModelCatalogMod, 'defaultModel');
const modelOption = lazyFn(getModelCatalogMod, 'modelOption');
const resolveModel = lazyFn(getModelCatalogMod, 'resolveModel');
const quotaFor = lazyFn(getModelCatalogMod, 'quotaFor');
const quotaPoolKey = lazyFn(getModelCatalogMod, 'quotaPoolKey');
const getCliToolsMod = lazyMod(() => require('./lib/cli-tools.ts'));
const CliHub = lazyCtor(getCliToolsMod, 'CliHub');
const runCli = lazyFn(getCliToolsMod, 'runCli');
const providerBusy = lazyFn(getCliToolsMod, 'providerBusy');
const checkDesktopApps = lazyFn(getCliToolsMod, 'checkDesktopApps');
const getCliAccountsMod = lazyMod(() => require('./lib/cli-accounts.ts'));
const CliAccounts = lazyCtor(getCliAccountsMod, 'CliAccounts');
const getGeminiAccountsMod = lazyMod(() => require('./lib/gemini-accounts.ts'));
const GeminiAccounts = lazyCtor(getGeminiAccountsMod, 'GeminiAccounts');
const setGeminiAccounts = lazyFn(getGeminiAccountsMod, 'setCurrent');
const accountEnv = lazyFn(getGeminiAccountsMod, 'accountEnv');
const getGeminiApiKeysMod = lazyMod(() => require('./lib/gemini-api-keys.ts'));
const GeminiApiKeys = lazyCtor(getGeminiApiKeysMod, 'GeminiApiKeys');
const setGeminiApiKeys = lazyFn(getGeminiApiKeysMod, 'setCurrent');
const getProviderAccountsMod = lazyMod(() => require('./lib/provider-accounts.ts'));
const CodexAccounts = lazyCtor(getProviderAccountsMod, 'CodexAccounts');
const CopilotAccounts = lazyCtor(getProviderAccountsMod, 'CopilotAccounts');
const GrokAccounts = lazyCtor(getProviderAccountsMod, 'GrokAccounts');
const setAccountManager = lazyFn(getProviderAccountsMod, 'setAccountManager');
const getAccountUsageMod = lazyMod(() => require('./lib/account-usage.ts'));
const accountUsage = lazyFn(getAccountUsageMod, 'accountUsage');
const getCopilotUsageMod = lazyMod(() => require('./lib/copilot-usage.ts'));
const resetCopilotUsageCache = lazyFn(getCopilotUsageMod, 'resetCopilotUsageCache');
const getModelPromptsMod = lazyMod(() => require('./webview-src/scripts/model-prompts.ts'));
const cleanPrompt = lazyFn(getModelPromptsMod, 'cleanPrompt');
const resolveSystemPrompt = lazyFn(getModelPromptsMod, 'resolveSystemPrompt');
const promptFor = lazyFn(getModelPromptsMod, 'promptFor');
const permissionFor = lazyFn(getModelPromptsMod, 'permissionFor');
const appendInstructions = lazyFn(getModelPromptsMod, 'appendInstructions');
const getKnowledgeMod = lazyMod(() => require('./lib/knowledge.ts'));
const KnowledgeStore = lazyCtor(getKnowledgeMod, 'KnowledgeStore');
const teamSkillsReviewText = (...args) => require('./lib/team-skills.ts').teamSkillsReviewText(...args);
const chatShare = lazyProxy(() => require('./lib/chat-share.ts'));
const getSkillsCatalogMod = lazyMod(() => require('./lib/skills-catalog.ts'));
const discoverSkills = lazyFn(getSkillsCatalogMod, 'discoverSkills');
const resolveAttachedSkillNotes = lazyFn(getSkillsCatalogMod, 'resolveAttachedSkillNotes');
const skillWatchDirs = lazyFn(getSkillsCatalogMod, 'skillWatchDirs');
const getSkillFilesMod = lazyMod(() => require('./lib/skill-files.ts'));
const readSkillEntry = lazyFn(getSkillFilesMod, 'readSkillEntry');
const getSkillPrefsMod = lazyMod(() => require('./lib/skill-prefs.ts'));
const presetIcons = lazyFn(getSkillPrefsMod, 'presetIcons');
const normalizeSkillPrefs = lazyFn(getSkillPrefsMod, 'normalizeSkillPrefs');
const isSkillAutoEnabled = lazyFn(getSkillPrefsMod, 'isSkillAutoEnabled');
const isSkillAutoExcludedByDefault = lazyFn(getSkillPrefsMod, 'isSkillAutoExcludedByDefault');
const skillIcon = lazyFn(getSkillPrefsMod, 'skillIcon');
const generateSkillIcon = lazyFn(getSkillPrefsMod, 'generateSkillIcon');
const getSkillMatcherMod = lazyMod(() => require('./lib/skill-matcher.ts'));
const shouldMatchSkills = lazyFn(getSkillMatcherMod, 'shouldMatchSkills');
const eligibleSkills = lazyFn(getSkillMatcherMod, 'eligibleSkills');
const buildSkillQuestion = lazyFn(getSkillMatcherMod, 'buildSkillQuestion');
const alreadyUsedSkillsInSession = lazyFn(getSkillMatcherMod, 'alreadyUsedSkillsInSession');
const resolvePiggybackedSkill = lazyFn(getSkillMatcherMod, 'resolvePiggybackedSkill');
const matchSkillStandalone = lazyFn(getSkillMatcherMod, 'matchSkillStandalone');
const matchUiBlocksIntent = lazyFn(getSkillMatcherMod, 'matchUiBlocksIntent');
const detectUiIntent = lazyFn(getSkillMatcherMod, 'detectUiIntent');
const resolveUiBlockHint = lazyFn(getSkillMatcherMod, 'resolveUiBlockHint');
const getGenUiPostPassMod = lazyMod(() => require('./lib/genui-postpass.ts'));
const getComposerLayoutMod = lazyMod(() => require('./lib/composer-layout.ts'));
const normalizeComposerLayout = lazyFn(getComposerLayoutMod, 'normalizeComposerLayout');
const togglePin = lazyFn(getComposerLayoutMod, 'togglePin');
const pinnedSkills = lazyFn(getComposerLayoutMod, 'pinnedSkills');
const reconcileSkillPins = lazyFn(getComposerLayoutMod, 'reconcileSkillPins');
const getAtlasCompareMod = lazyMod(() => require('./lib/atlas-compare.ts'));
const connectCompare = lazyFn(getAtlasCompareMod, 'connectCompare');
const getCliExtensionsMod = lazyMod(() => require('./lib/cli-extensions.ts'));
const discoverCliExtensions = lazyFn(getCliExtensionsMod, 'discoverCliExtensions');
const addMcpServer = lazyFn(getCliExtensionsMod, 'addMcpServer');
const getApiCostMod = lazyMod(() => require('./lib/api-cost.ts'));
const CostMeter = lazyCtor(getApiCostMod, 'CostMeter');
const chatTotal = lazyFn(getApiCostMod, 'chatTotal');
const chatCost = lazyFn(getApiCostMod, 'chatCost');
const turnCost = lazyFn(getApiCostMod, 'turnCost');
const agyTurnUsage = lazyFn(getApiCostMod, 'agyTurnUsage');
const getLimitNoticeMod = lazyMod(() => require('./webview-src/scripts/limit-notice.ts'));
const isLimitNotice = lazyFn(getLimitNoticeMod, 'isLimitNotice');
const resetsInMs = lazyFn(getLimitNoticeMod, 'resetsInMs');
const getCapabilitiesHintMod = lazyMod(() => require('./lib/capabilities-hint.ts'));
const capabilitiesHint = lazyFn(getCapabilitiesHintMod, 'capabilitiesHint');
const getSkillsLinkMod = lazyMod(() => require('./lib/skills-link.ts'));
const linkBundledSkills = lazyFn(getSkillsLinkMod, 'linkBundledSkills');
/** "RESOURCE_EXHAUSTED: <pool> quota reached. Resets in 3h21m." when this Antigravity model's pool is empty by the usage gauge; else null. */
function spentPoolNotice(agent, modelId) {
  if (agent !== 'gemini') return null;
  let option;
  let quota;
  try {
    option = modelOption(modelId);
    quota = quotaFor(cachedQuotas(), option?.id || modelId, agent);
  } catch { return null; } // only improves a message: a missing gauge must never break event handling
  const now = Date.now();
  const spent = [quota, quota?.secondary].filter((w) => typeof w?.remaining === 'number' && w.remaining <= 0 && typeof w.resetsAt === 'number' && w.resetsAt * 1000 > now);
  if (!spent.length) return null;
  const mins = Math.max(1, Math.round((Math.max(...spent.map((w) => w.resetsAt * 1000)) - now) / 60000));
  const reset = `${mins >= 1440 ? `${Math.floor(mins / 1440)}d` : ''}${mins >= 60 ? `${Math.floor((mins % 1440) / 60)}h` : ''}${mins % 60}m`;
  const pool = quotaPoolKey(option || { agent, model: modelId }) === 'antigravityClaudeGpt' ? 'Claude and GPT' : (option?.label || 'Antigravity');
  return `RESOURCE_EXHAUSTED: ${pool} usage quota reached. Resets in ${reset}.`;
}
const getProviderAccessMod = lazyMod(() => require('./lib/provider-access.ts'));
const accessFailure = lazyFn(getProviderAccessMod, 'accessFailure');
const cliErrorLine = lazyFn(getProviderAccessMod, 'cliErrorLine');
const networkFailure = lazyFn(getProviderAccessMod, 'networkFailure');
const hasPhysicalNetworkInterface = lazyFn(getProviderAccessMod, 'hasPhysicalNetworkInterface');
const checkOnline = lazyFn(getProviderAccessMod, 'checkOnline');
const getTurnRecordMod = lazyMod(() => require('./lib/turn-record.ts'));
const recordProviderNotice = lazyFn(getTurnRecordMod, 'recordProviderNotice');
const recordToolEnd = lazyFn(getTurnRecordMod, 'recordToolEnd');
const recordThought = lazyFn(getTurnRecordMod, 'recordThought');
const finishThought = lazyFn(getTurnRecordMod, 'finishThought');
const quotaAvailable = lazyFn(getTurnRecordMod, 'quotaAvailable');
const noteConcurrentAccountRuns = lazyFn(getTurnRecordMod, 'noteConcurrentAccountRuns');
const countConcurrentAccountRuns = lazyFn(getTurnRecordMod, 'countConcurrentAccountRuns');
const attachRunTelemetry = lazyFn(getTurnRecordMod, 'attachRunTelemetry');
const getRunTelemetryMod = lazyMod(() => require('./lib/run-telemetry.ts'));
const buildRunTelemetry = lazyFn(getRunTelemetryMod, 'buildRunTelemetry');
const queueCompress = lazyProxy(() => require('./lib/queue-compress.ts'));
const getAuthGateMod = lazyMod(() => require('./lib/auth-gate.ts'));
const AuthGate = lazyCtor(getAuthGateMod, 'AuthGate');
const clankerAgent = lazyProxy(() => require('./lib/clanker-agent.js'));
const clankerPreview = lazyProxy(() => require('./lib/clanker-preview.js'));
const getLivePreviewMod = lazyMod(() => require('./lib/live-preview.ts'));
const createPreviewTracker = lazyFn(getLivePreviewMod, 'createPreviewTracker');
const detectLivePreview = lazyFn(getLivePreviewMod, 'detectLivePreview');
const isLoopbackHttpUrl = lazyFn(getLivePreviewMod, 'isLoopbackHttpUrl');
const probeLoopbackLive = lazyFn(getLivePreviewMod, 'probeLoopbackLive');
const createLivePreviewWatch = lazyFn(getLivePreviewMod, 'createLivePreviewWatch');
const getStageManagerMod = lazyMod(() => require('./lib/stage-manager.ts'));
const createStageManager = lazyFn(getStageManagerMod, 'createStageManager');
const getVendorAssetCacheMod = lazyMod(() => require('./lib/vendor-asset-cache.ts'));
const createVendorAssetCache = lazyFn(getVendorAssetCacheMod, 'createVendorAssetCache');
const getCadLivePreviewMod = lazyMod(() => require('./lib/cad-live-preview.ts'));
const createCadLiveTracker = lazyFn(getCadLivePreviewMod, 'createCadLiveTracker');
const detectCadActivityStart = lazyFn(getCadLivePreviewMod, 'detectCadActivityStart');
const detectCadArtifact = lazyFn(getCadLivePreviewMod, 'detectCadArtifact');
const getAuthPromptMod = lazyMod(() => require('./lib/auth-prompt.ts'));
const showAuthPrompt = lazyFn(getAuthPromptMod, 'showAuthPrompt');
const getSchedulerQueueMod = lazyMod(() => require('./lib/scheduler-queue.ts'));
const SchedulerQueue = lazyCtor(getSchedulerQueueMod, 'SchedulerQueue');
const isDue = lazyFn(getSchedulerQueueMod, 'isDue');
const resetObserved = lazyFn(getSchedulerQueueMod, 'resetObserved');
const freedBySwitch = lazyFn(getSchedulerQueueMod, 'freedBySwitch');
const firstPrompt = lazyFn(getSchedulerQueueMod, 'firstPrompt');
const getAttachmentsMod = lazyMod(() => require('./lib/attachments.ts'));
const getKeepAwakeMod = lazyMod(() => require('./lib/keep-awake.ts'));
const keepAwake = lazyFn(getKeepAwakeMod, 'keepAwake');
const getRunnerLockMod = lazyMod(() => require('./lib/runner-lock.ts'));
const IdePresence = lazyCtor(getRunnerLockMod, 'IdePresence');
const runnerActive = lazyFn(getRunnerLockMod, 'runnerActive');
const headlessRunner = lazyProxy(() => require('./lib/headless-runner.ts'));
const runDueCli = lazyProxy(() => require('./lib/run-due-cli.js'));
const runnerService = lazyProxy(() => require('./lib/runner-service.ts'));
const getSessionWarmupMod = lazyMod(() => require('./lib/session-warmup.ts'));
const SessionWarmup = lazyCtor(getSessionWarmupMod, 'SessionWarmup');
const getCloudWarmupMod = lazyMod(() => require('./lib/cloud-warmup.ts'));
const CloudWarmup = lazyCtor(getCloudWarmupMod, 'CloudWarmup');
const getBillingModeMod = lazyMod(() => require('./lib/billing-mode.ts'));
const subscriptionBilled = lazyFn(getBillingModeMod, 'subscriptionBilled');
const getInvestigationCommandsMod = lazyMod(() => require('./lib/investigation-commands.ts'));
const installInvestigations = lazyFn(getInvestigationCommandsMod, 'installInvestigations');
const getInvestigationBridgeMod = lazyMod(() => require('./lib/investigation-bridge.ts'));
const createInvestigationBridge = lazyFn(getInvestigationBridgeMod, 'createInvestigationBridge');
const investigationOptions = lazyFn(getInvestigationBridgeMod, 'investigationOptions');
const getProjectsMod = lazyMod(() => require('./lib/projects.ts'));
const ProjectRegistry = lazyCtor(getProjectsMod, 'ProjectRegistry');
const projectFiles = lazyFn(getProjectsMod, 'projectFiles');
const describeProject = lazyFn(getProjectsMod, 'describe');
const findIcon = lazyFn(getProjectsMod, 'findIcon');
const realPath = lazyFn(getProjectsMod, 'realPath');
const getWorkspaceSyncMod = lazyMod(() => require('./lib/workspace-sync.ts'));
const createWorkspaceProjectSync = lazyFn(getWorkspaceSyncMod, 'createWorkspaceProjectSync');
const isWorktreeWindow = lazyFn(getWorkspaceSyncMod, 'isWorktreeWindow');
const getFileLinksMod = lazyMod(() => require('./lib/file-links.ts'));
const resolveFileRef = lazyFn(getFileLinksMod, 'resolveFileRef');
const getActiveEditorFileMod = lazyMod(() => require('./lib/active-editor-file.ts'));
const createActiveEditorTracker = lazyFn(getActiveEditorFileMod, 'createActiveEditorTracker');
const getTelegramBridgeMod = lazyMod(() => require('./lib/telegram-bridge.ts'));
const TelegramBridge = lazyCtor(getTelegramBridgeMod, 'TelegramBridge');
const escapeHtml = lazyFn(getTelegramBridgeMod, 'escapeHtml');
const markdownToTelegramHtml = lazyFn(getTelegramBridgeMod, 'markdownToTelegramHtml');
const getTelegramSetupMod = lazyMod(() => require('./lib/telegram-setup.ts'));
const setupTelegram = lazyFn(getTelegramSetupMod, 'configureTelegram');
const getTelegramControlMod = lazyMod(() => require('./lib/telegram-control.ts'));
const forwardRequest = lazyFn(getTelegramControlMod, 'forwardRequest');
const bindTelegramControls = lazyFn(getTelegramControlMod, 'bindTelegramControls');
const getHotkeyDispatchMod = lazyMod(() => require('./lib/hotkey-dispatch.ts'));
const createHotkeyDispatcher = lazyFn(getHotkeyDispatchMod, 'createHotkeyDispatcher');
const getHotkeyConflictsMod = lazyMod(() => require('./lib/hotkey-conflicts.ts'));
const scanConflicts = lazyFn(getHotkeyConflictsMod, 'scanConflicts');
const readConflictSources = lazyFn(getHotkeyConflictsMod, 'readConflictSources');
const getLinuxPortalMod = lazyMod(() => require('./lib/linux-portal-shortcuts.ts'));
const LinuxPortalShortcuts = lazyCtor(getLinuxPortalMod, 'LinuxPortalShortcuts');
const getEditorThemeMod = lazyMod(() => require('./lib/editor-theme.ts'));
const resolveEditorTheme = lazyFn(getEditorThemeMod, 'resolveEditorTheme');
const getContextResetMod = lazyMod(() => require('./lib/context-reset.ts'));
const describeContextReset = lazyFn(getContextResetMod, 'describeContextReset');
const isContextDrop = lazyFn(getContextResetMod, 'isContextDrop');
const getChatHandoffMod = lazyMod(() => require('./lib/chat-handoff.ts'));
const providerBriefing = lazyFn(getChatHandoffMod, 'providerBriefing');
const buildHandoff = lazyFn(getChatHandoffMod, 'buildHandoff');
const buildCompactionHandoff = lazyFn(getChatHandoffMod, 'buildCompactionHandoff');
const taskState = lazyFn(getChatHandoffMod, 'taskState');
const checkpointStart = lazyFn(getChatHandoffMod, 'checkpointStart');
const estimateTokens = lazyFn(getChatHandoffMod, 'estimateTokens');
const getCodexCommandsMod = lazyMod(() => require('./lib/codex-commands.ts'));
const CodexCommandCatalog = lazyCtor(getCodexCommandsMod, 'CodexCommandCatalog');
const getSlashCommandsMod = lazyMod(() => require('./lib/slash-commands.ts'));
const SlashCommandCatalog = lazyCtor(getSlashCommandsMod, 'SlashCommandCatalog');

// Nominal windows for the gauge. Harnesses with native compaction manage their own thresholds.
const CONTEXT_LIMITS = { claude: 1000000, codex: 1000000, gemini: 1048576 };
const AUTO_COMPACT_RATIO = 0.90;
/** The window a chat's gauge, auto-compact and overflow checks measure against: what the CLI reported, else the vendor's nominal one. */
const contextLimitOf = (agent, context) => (context?.agent === agent && context.limit > 0 ? context.limit : CONTEXT_LIMITS[agent] || 1000000);
/** The window of `model` in this chat: the one configured for it, else what its CLI reported for the chat, else the vendor's nominal one. */
const modelWindow = (deps, model, context) => windowOf({ ...model, ...deps.routing?.getConfig().models[model.id] }, 0) || contextLimitOf(model.agent, context);
/** The webview's gauge event for a saved chat.context. */
const usageEventOf = (context) => ({ type: 'usage', agent: context.agent, contextTokens: context.tokens, contextWindow: context.limit, estimated: context.estimated });
const DELTA_BATCH_MS = 16; // reply text coalesces rapid chunks within ~1 frame (60Hz), see ChatRun.postEvent
const ATLAS_EVENT_TYPES = new Set(['delta', 'notice', 'error', 'tool_start', 'tool_end', 'turn_complete', 'approval_required', 'question_required', 'subagent_start', 'subagent_end', 'upstream_error', 'limit']);
const SUBAGENT_LOG_LIMIT = 3000; // subagent events kept per chat for the agents viewer
const getNotifyMod = lazyMod(() => require('./lib/notify.ts'));
const notifyReply = lazyFn(getNotifyMod, 'notifyReply');
const textAfterLastTool = lazyFn(getNotifyMod, 'textAfterLastTool');
const getStorageGcMod = lazyMod(() => require('./lib/storage-gc.ts'));
const sweepStorage = lazyFn(getStorageGcMod, 'sweepStorage');
const voiceArchive = lazyProxy(() => require('./lib/voice-archive.ts'));
const getTurnUndoMod = lazyMod(() => require('./lib/turn-undo.ts'));
const planUndo = lazyFn(getTurnUndoMod, 'planUndo');
const applyUndo = lazyFn(getTurnUndoMod, 'applyUndo');
const fileCount = lazyFn(getTurnUndoMod, 'fileCount');
const fileList = lazyFn(getTurnUndoMod, 'fileList');
const turnDiff = lazyProxy(() => require('./lib/turn-diff.ts'));
const getLoopCommandMod = lazyMod(() => require('./lib/loop-command.ts'));
const parseLoopCommand = lazyFn(getLoopCommandMod, 'parseLoopCommand');
const chatWorktree = lazyProxy(() => require('./lib/chat-worktree.ts'));
const gitTree = lazyProxy(() => require('./lib/git-tree.ts'));
const getTurnExtrasMod = lazyMod(() => require('./lib/turn-extras.ts'));
const verifyInstruction = lazyFn(getTurnExtrasMod, 'verifyInstruction');
const buildInstruction = lazyFn(getTurnExtrasMod, 'buildInstruction');
const getLocalReviewMod = lazyMod(() => require('./lib/local-review.ts'));
const buildReviewPrompt = lazyFn(getLocalReviewMod, 'buildReviewPrompt');
const lifecycleHooks = lazyProxy(() => require('./lib/lifecycle-hooks.ts'));
const postTurnChecks = lazyProxy(() => require('./lib/post-turn-checks.ts'));
const customAgents = lazyProxy(() => require('./lib/custom-agents.ts'));
const projectMemory = lazyProxy(() => require('./lib/project-memory.ts'));
const repoTrust = lazyProxy(() => require('./lib/repo-trust.ts'));
const routineParser = lazyProxy(() => require('./lib/routine-parser.ts'));
const routineReducer = lazyProxy(() => require('./lib/routine-reducer.ts'));
const getRoutineRunnerMod = lazyMod(() => require('./lib/routine-runner.ts'));
const RoutineRunner = lazyCtor(getRoutineRunnerMod, 'RoutineRunner');
const getCtlSocketMod = lazyMod(() => require('./lib/ctl-socket.ts'));
const CtlSocketServer = lazyCtor(getCtlSocketMod, 'CtlSocketServer');
const clankerCtl = lazyProxy(() => require('./lib/clanker-ctl.js'));
const clankerSecret = lazyProxy(() => require('./lib/clanker-secret.js'));
const getRemoteGatewayMod = lazyMod(() => require('./lib/remote-gateway.ts'));
const createRemoteGateway = lazyFn(getRemoteGatewayMod, 'createRemoteGateway');
const detectBindTargets = lazyFn(getRemoteGatewayMod, 'detectBindTargets');
const compactionPolicy = lazyProxy(() => require('./lib/compaction-policy.ts'));

const PLAN_MODE_PREFIX = 'PLAN MODE (read-only): Inspect the codebase and propose a concise, step-by-step implementation plan with target files and checks. Do NOT edit files or run mutating commands until the user approves the plan.';
const repoTrustFile = (dir) => {
  const base = dir || SESSION_DIR;
  return base ? path.join(base, 'repo-trust.json') : null;
};
const backgroundTerminals = []; // [{ id, name, command, terminal, startedAt }]

// P17-X: clock locale + format shared by both webviews ('24h' default, 'auto' follows vscode.env.language).
// Which Antigravity usage the launcher's Gemini ring draws (Settings > General): 'split' is one arc per pool (Gemini and
// Argon); the others draw one pool's windows. The rest always stays in the hover pill.
const ANTIGRAVITY_RINGS = ['split', 'argon', 'gemini', 'claude-gpt'];
const antigravityRing = () => {
  const value = vscode.workspace.getConfiguration('aiChatPanel').get('antigravityRing', 'split');
  return ANTIGRAVITY_RINGS.includes(value) ? value : 'split';
};
const sanitizeUsageRingVisibility = (raw: unknown): Record<string, 'show' | 'hide'> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, 'show' | 'hide'> = {};
  for (const [key, val] of Object.entries(raw)) {
    const id = String(key || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 48);
    if (!id) continue;
    if (val === 'show' || val === 'hide') out[id] = val;
  }
  return out;
};
const usageRingVisibility = () => sanitizeUsageRingVisibility(vscode.workspace.getConfiguration('aiChatPanel').get('usageRingVisibility', {}));
const CAD_UP_AXES = ['z', 'y', 'x'];
const cadUpAxis = () => {
  const value = vscode.workspace.getConfiguration('aiChatPanel').get('cadUpAxis', 'z');
  return CAD_UP_AXES.includes(value) ? value : 'z';
};
const cadAutoOrient = () => vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('cadAutoOrient', true) !== false;
const sanitizeCadProgramOrientations = (raw: unknown): Record<string, CadProgramOrientation> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, CadProgramOrientation> = {};
  for (const [key, rawEntry] of Object.entries(raw)) {
    const id = String(key || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 48);
    if (!id || !rawEntry || typeof rawEntry !== 'object') continue;
    const entry = rawEntry as AnyRecord;
    const upAxis = String(entry.upAxis || '').toLowerCase();
    if (!CAD_UP_AXES.includes(upAxis)) continue;
    const clean: CadProgramOrientation = { upAxis };
    if (typeof entry.label === 'string' && entry.label.trim()) clean.label = entry.label.trim().slice(0, 64);
    if (Number.isFinite(entry.yaw)) clean.yaw = Number(entry.yaw);
    if (Number.isFinite(entry.pitch)) clean.pitch = Math.max(-1.55, Math.min(1.55, Number(entry.pitch)));
    out[id] = clean;
  }
  return out;
};
const cadProgramOrientations = () => sanitizeCadProgramOrientations(
  vscode.workspace.getConfiguration('aiChatPanel').get('cadProgramOrientations', {}),
);
const CAD_PROJECTIONS = ['isometric', 'perspective'];
const sanitizeCadStyleProjections = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, val] of Object.entries(raw)) {
    const id = String(key || '').toLowerCase().replace(/[^a-z0-9_:-]/g, '').slice(0, 48);
    const proj = String(val || '').toLowerCase();
    if (id && CAD_PROJECTIONS.includes(proj)) out[id] = proj;
  }
  return out;
};
const cadStyleProjections = () => sanitizeCadStyleProjections(
  vscode.workspace.getConfiguration('aiChatPanel').get('cadStyleProjections', {}),
);
// Native titles come first in both automatic modes.
const CHAT_NAME_SOURCES = ['agent', 'groq', 'local'];
const chatNameSource = () => {
  const value = vscode.workspace.getConfiguration('aiChatPanel').get('chatNames', 'groq');
  return CHAT_NAME_SOURCES.includes(value) ? value : 'groq';
};
// How many projects and recent chats the sidebar rail lists (Settings > General). 0 means all of them; anything else is a whole number.
const RAIL_LIMIT_DEFAULTS = { railProjects: 3, railChats: 3 };
const railLimit = (key, value) => {
  const number = Math.floor(Number(value));
  return Number.isFinite(number) && number >= 0 ? Math.min(number, key === 'railProjects' ? 50 : 100) : RAIL_LIMIT_DEFAULTS[key];
};
const railLimits = () => {
  const config = vscode.workspace.getConfiguration('aiChatPanel');
  return {
    projects: railLimit('railProjects', config.get('railProjects', RAIL_LIMIT_DEFAULTS.railProjects)),
    chats: railLimit('railChats', config.get('railChats', RAIL_LIMIT_DEFAULTS.railChats)),
    projectFolders: config.get<boolean>('railProjectFolders', true) !== false,
    chatIcon: config.get<boolean>('workContextIcons', false) === true ? 'context' : 'agent',
  };
};
const SIDEBAR_CONTROLS = [
  { id: 'new', target: '#newChatBtn', label: 'New chat', description: 'Start a new chat.' },
  { id: 'feedback', target: '#feedbackBtn', label: 'Send feedback', description: 'Report a bug or suggest a feature.' },
  { id: 'history', target: '#historyBtn', label: 'Manage chats', description: 'Browse chat history across projects.' },
  { id: 'search', target: '#findBtn', label: 'Find in chat', description: 'Search the current conversation.' },
  { id: 'tree', target: '#treeBtn', label: 'Versions and branch tree', description: 'Inspect branches and chat history.' },
  { id: 'agents', target: '#agentsBtn', label: 'Agents', description: 'Inspect spawned subagents, councils, and worktree lanes.' },
  { id: 'popout', target: '#popOutBtn', label: 'Pop out chat', description: 'Open a new chat in an editor tab.' },
  { id: 'scheduled', target: '#queueBtn', label: 'Scheduled prompts', description: 'Show the queue shortcut when prompts are scheduled.' },
  { id: 'loops', target: '#loopsBtn', label: 'Loops', description: 'Open and manage recurring investigations.' },
  { id: 'refresh', target: '#refreshBtn', label: 'Refresh', description: 'Refresh chats, accounts, and usage on demand.' },
  { id: 'updates', target: '#updatesBtn', label: 'CLI updates', description: 'Show the shortcut when a CLI update is available.' },
  { id: 'settings', target: '#settingsBtn', label: 'Settings', description: 'Open Clanker settings.' },
  { id: 'detail', target: '.detail-rail-section', label: 'Detail slider', description: 'Adjust how much tool activity the chat shows.' },
  { id: 'usage', target: '.rail-bottom', label: 'Usage rings', description: 'See remaining usage for connected providers.' },
];
let _sidebarDefaults: string[] | null = null;
const getSidebarDefaults = () => (_sidebarDefaults ||= require('./package.json').contributes.configuration.properties['aiChatPanel.sidebarControls'].default);
const sidebarControls = () => {
  const defaults = getSidebarDefaults();
  const value = vscode.workspace.getConfiguration('aiChatPanel').get('sidebarControls', defaults);
  return [...new Set(Array.isArray(value) ? value : defaults)].filter(id => SIDEBAR_CONTROLS.some(item => item.id === id));
};
let sidebarControlWrites = Promise.resolve();
const openFailedToolCards = () => vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('openFailedToolCards', false) === true;
const suggestActiveFileEnabled = () => vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('suggestActiveFile', true) !== false;
const systemPromptConfig = () => {
  const cfg = vscode.workspace.getConfiguration('aiChatPanel');
  return {
    enabled: cfg.get<boolean>('systemPromptEnabled', true) !== false,
    text: cleanPrompt(cfg.get('systemPrompt', '')),
    defaultText: getModelPromptsMod().DEFAULT_SYSTEM_PROMPT,
  };
};
// Agents are told where the settings file and 2D/3D preview CLI live, so they can fix settings or inspect/screenshot CAD & drawings on the spot.
let settingsFileHint = '';
let previewToolHint = '';
const activeSystemPrompt = () => {
  const base = resolveSystemPrompt(systemPromptConfig());
  if (!base) return base;
  return [base, settingsFileHint, previewToolHint].filter(Boolean).join('\n\n');
};
/** One Detail level for every window: saved once, and pushed to all open chats (sidebar, editor tabs, pop-outs) at once. */
function setDetailLevelEverywhere(hosts, level) {
  const next = Math.min(5, Math.max(1, Math.round(Number(level) || 3)));
  for (const host of hosts || []) void host.panel.webview.postMessage({ type: 'detailLevel', level: next });
  void vscode.workspace.getConfiguration('aiChatPanel').update('detailLevel', next, vscode.ConfigurationTarget.Global);
}
const detailLevel = () => Math.min(5, Math.max(1, Math.round(Number(vscode.workspace.getConfiguration('aiChatPanel').get('detailLevel', 3)) || 3)));
/** One overall volume (0–100%) for every Clanker Controller player, cue, and chime; synced across all windows & Settings. */
const clampVolume = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : 100;
};
const mediaVolume = () => clampVolume(vscode.workspace.getConfiguration('aiChatPanel').get('mediaVolume', 100));
function setMediaVolumeEverywhere(hosts, volume) {
  const next = clampVolume(volume);
  for (const host of hosts || []) void host.panel.webview.postMessage({ type: 'mediaVolume', volume: next });
  void vscode.workspace.getConfiguration('aiChatPanel').update('mediaVolume', next, vscode.ConfigurationTarget.Global);
}
const reducedEffects = () => vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('reducedEffects', false) === true;
const STATUS_WORDING_MODES = new Set(['plain', 'expressive', 'silly', 'unhinged']);
const statusWording = () => {
  const raw = vscode.workspace.getConfiguration('aiChatPanel').get('statusWording', 'expressive');
  return STATUS_WORDING_MODES.has(raw) ? raw : 'expressive';
};
const chatFoldersEnabled = () => vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('chatFolders', true) !== false;
const fileManagerLabel = (platform = process.platform, env = process.env) => {
  if (platform === 'win32') return 'Reveal in Explorer';
  if (platform === 'darwin') return 'Reveal in Finder';
  const desktop = `${env?.XDG_CURRENT_DESKTOP || ''} ${env?.DESKTOP_SESSION || ''}`;
  if (/kde|plasma/i.test(desktop)) return 'Reveal in Dolphin';
  if (/gnome|ubuntu|cinnamon/i.test(desktop)) return 'Reveal in Files';
  if (/xfce/i.test(desktop)) return 'Reveal in Thunar';
  return 'Reveal in File Manager';
};
const timePrefs = () => JSON.stringify({ locale: vscode.env.language || 'en', timeFormat: vscode.workspace.getConfiguration('aiChatPanel').get('timeFormat', '24h') });

const QUOTA_POLL_MS = 5000;
const WATCHDOG_POLL_MS = 15000; // a timer that reaches 0 should not wait up to a minute for the next look

class SchedulerWatchdog {
  projects: any;
  authGate: any;
  chooseAutoTask: any;
  knowledge: any;
  launchRoutine: any;
  isChatBusy: (chatId: string, task?: any) => boolean;
  onPauseBeforeTask: any;
  getQueueState: (chatId: string) => AnyRecord;
  getChatMeta: (chatId: string) => AnyRecord | null;
  isAgentEnabled: (agent: string) => boolean;
  notify: any;
  getModelSettings: any;
  resumeInChat: any;
  queue: any;
  workspaceDir: string;
  getModels: () => AnyRecord;
  getPermissionMode: (() => string) | null;
  getSystemPrompt: any;
  getModelPrompts: any;
  telegram: any;
  onQueueChange: () => void;
  onQueueWait: any;
  chatStore: any;
  onHistoryChange: () => void;
  timer: ReturnType<typeof setInterval> | null;
  running: boolean;
  activeTaskId: string | null;
  activeAgent: string | null;
  output: string;
  failed: string;
  failedConnection?: boolean | AnyRecord | null;
  chat: ExtensionChat | null;
  reply: ExtensionChatMessage | null;
  activeThought: ExtensionChatMessage | null;
  engine: any;
  sawRunner?: boolean;
  includeQueueWait?: ((chatId?: string) => void) | null;
  stopScope?: any;
  waitForCliUpdate?: any;
  waitForMemory?: any;
  wrapSpawn?: any;

  constructor({ knowledge = null, queue, workspaceDir, getModels, getPermissionMode, getSystemPrompt, getModelPrompts, getModelSettings, telegram, onQueueChange, onQueueWait, onPauseBeforeTask = null, chatStore, onHistoryChange, notify, resumeInChat, launchRoutine = null, isChatBusy, getQueueState, getChatMeta, isAgentEnabled, projects, authGate, chooseAutoTask }: AnyRecord) {
    this.projects = projects; this.authGate = authGate || null; this.chooseAutoTask = chooseAutoTask || null;
    this.knowledge = knowledge;
    this.launchRoutine = launchRoutine || null;
    this.isChatBusy = isChatBusy || (() => false);
    this.onPauseBeforeTask = onPauseBeforeTask;
    this.getQueueState = getQueueState || (id => (chatStore?.scheduleState ? chatStore.scheduleState(id).turnQueue : chatStore?.load(id)?.turnQueue || {}));
    this.getChatMeta = getChatMeta || (id => (chatStore?.scheduleState ? chatStore.scheduleState(id) : chatStore?.load(id) || null));
    this.isAgentEnabled = isAgentEnabled || (() => true);
    this.notify = notify || null;
    this.getModelSettings = getModelSettings;
    this.resumeInChat = resumeInChat || null;
    this.queue = queue; this.workspaceDir = workspaceDir; this.getModels = getModels; this.getPermissionMode = getPermissionMode || null; this.getSystemPrompt = getSystemPrompt || null; this.getModelPrompts = getModelPrompts || null; this.telegram = telegram;
    this.onQueueChange = onQueueChange || (() => {});
    this.onQueueWait = onQueueWait;
    this.chatStore = chatStore || null; this.onHistoryChange = onHistoryChange || (() => {});
    this.timer = null; this.running = false; this.activeTaskId = null; this.activeAgent = null; this.output = ''; this.failed = ''; this.chat = null; this.reply = null; this.activeThought = null;
    this.engine = makeStreamEngine({ cwd: workspaceDir, attachmentsDir: queue?.stagingDir || null, models: getModels(), permissionMode: getPermissionMode ? getPermissionMode() : 'fullAccess' });
    this.engine.on('event', (event) => void this.handleEvent(event));
  }
  enabledAgents() { return providers.ids().filter((agent) => this.isAgentEnabled(agent)); }
  taskEnabled(task) { return task?.model === 'auto' ? this.enabledAgents().length > 0 : this.isAgentEnabled(task?.model); }
  start() { if (!this.timer) { this.timer = setInterval(() => void this.tick(), WATCHDOG_POLL_MS); void this.tick(); } }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.reply) {
      this.activeThought = finishThought(this.chat, this.activeThought, { interrupted: true });
      delete this.reply.inProgress;
      delete this.reply.hostPid;
      Object.assign(this.reply, { interrupted: true, interruptionReason: 'host_shutdown', at: new Date().toISOString() });
      this.chatStore.save(this.chat);
    }
    this.engine.dispose(); this.activeTaskId = null; this.activeAgent = null;
  }
  async tick(resumedChatId?: string) {
    if (this.running || this.activeTaskId) { this.includeQueueWait?.(resumedChatId); return; }
    // The headless runner (editor closed at the time) owns the queue file while it works; afterwards read what it wrote.
    if (runnerActive(this.queue.sessionDir)) { this.sawRunner = true; return; }
    this.running = true;
    const chats = new Set();
    const since = Date.now();
    let stage = 'scheduler', label = 'Checking scheduled prompts…', shown = false;
    const post = (chatId) => this.onQueueWait?.({ type: 'startWaiting', source: 'scheduler', chatId, stage, label, since });
    const include = (id) => {
      if (!id || chats.has(id)) return;
      chats.add(id);
      if (shown) post(id);
    };
    const update = (nextStage, nextLabel) => {
      if (nextStage === stage && nextLabel === label) return;
      stage = nextStage;
      label = nextLabel;
      if (shown) chats.forEach(post);
    };
    this.includeQueueWait = include;
    include(resumedChatId);
    const notice = this.onQueueWait && setTimeout(() => { shown = true; chats.forEach(post); }, ChatRun.STAGE_NOTICE_MS);
    try {
      if (this.sawRunner) { await this.queue.reload(); this.sawRunner = false; this.onQueueChange(); }
      await refreshClaudeUsage(this.workspaceDir); // real numbers before deciding a Claude task may run
      await this.releaseObservedResets();
      // A task that goes back into its chat is handed over once that chat is idle, and only one at a time: the model finishes
      // the "continue" (or any earlier prompt) before it is given the next one. A headless run holds the watchdog until it ends.
      for (let guard = 0; guard < 50; guard++) {
        const queue = await this.queue.getQueue();
        const states = new Map(); // a chat without an open run is read from disk: once per chat, not once per due task
        const stateOf = (chatId) => { if (!states.has(chatId)) states.set(chatId, this.getQueueState(chatId)); return states.get(chatId); };
        const due = queue.filter((task) => task.status === 'pending' && this.taskEnabled(task) && isDue(task, Date.now()) && this.projectAvailable(task) &&
          (!task.chatId || firstPrompt(stateOf(task.chatId), queue.filter(item => item.chatId === task.chatId))?.id === task.id) && !(task.chatId && this.isChatBusy(task.chatId, task)));
        if (!due.length) return;
        // The first due task may wait on an exhausted model; it must not hold back tasks for models that still have quota.
        update('usage', 'Checking usage…');
        for (const task of due) include(task.chatId);
        const quotas = await readQuotas();
        const enabled = this.enabledAgents();
        update('auth', 'Checking sign-in…');
        const autoAgents = due.some(task => task.model === 'auto') ? await this.checkAutoAgents(enabled) : [];
        // Signed out (or otherwise unusable) models keep their prompts pending: the gate tells you and sends them once it works again.
        let next = null;
        for (const task of due) {
          if (task.model === 'auto' && !autoAgents.length) continue;
          if (!quotaAvailable(quotas, task, task.model === 'auto' ? autoAgents : enabled)) continue;
          if (task.model !== 'auto' && await this.authGate?.check(task.model)) continue;
          next = task;
          break;
        }
        if (!next) return;
        update('dispatch', 'Preparing scheduled prompt…');
        await this.dispatch(next, autoAgents);
        if (this.activeTaskId) return;
      }
    } catch (error) { this.failed = error.message; }
    finally {
      clearTimeout(notice);
      this.includeQueueWait = null;
      if (shown) { stage = null; chats.forEach(post); }
      this.running = false;
    }
  }
  checkAutoAgents(enabled = this.enabledAgents()) {
    const agents = favoriteAgents(enabled);
    return this.authGate?.accounts.checkAutoAgents(agents) ?? agents;
  }
  /** A usage reset that comes early (you reset it by hand, or the provider did) frees the prompts waiting for the old reset time. */
  async releaseObservedResets() {
    const waiting = (await this.queue.getQueue()).filter((task) => task.status === 'pending' && task.dispatchTrigger === 'quota-reset' && Date.parse(task.notBefore) > Date.now() && this.taskEnabled(task));
    if (!waiting.length) return;
    if (waiting.some((task) => task.model === 'claude' || task.model === 'auto')) await refreshClaudeUsage(this.workspaceDir, WAITING_PROBE_AFTER_MS);
    const quotas = await readQuotas();
    const enabled = this.enabledAgents();
    const released = waiting.filter((task) => task.model === 'auto'
      ? (task.resetAgent ? resetObserved(task, quotaFor(quotas, null, task.resetAgent)) : enabled.some((agent) => resetObserved(task, quotaFor(quotas, null, agent))))
      : resetObserved(task, quotaFor(quotas, task.modelId, task.model)));
    if (!released.length) return;
    const now = new Date().toISOString(); // a time in the past reads as "ready" everywhere, not as the new window's countdown
    for (const task of released) await this.queue.update(task.id, (item) => { if (item.status === 'pending') item.notBefore = now; });
    this.onQueueChange();
  }
  /**
   * The signed-in account of `agent` changed: prompts waiting for the old account's usage reset go by the new account's usage.
   * Free when it has some left; otherwise they keep waiting.
   */
  async releaseOnAccountSwitch(agent) {
    const waiting = (await this.queue.getQueue()).filter((task) => task.status === 'pending' && task.dispatchTrigger === 'quota-reset' && Date.parse(task.notBefore) > Date.now() && this.taskEnabled(task)
      && (task.model === agent || (task.model === 'auto' && (!task.resetAgent || task.resetAgent === agent))));
    if (!waiting.length) return 0;
    const quotas = await readQuotas();
    const released = waiting.filter((task) => freedBySwitch(task, quotaFor(quotas, task.model === 'auto' ? null : task.modelId, task.model === 'auto' ? agent : task.model)));
    if (!released.length) return 0;
    const now = new Date().toISOString();
    for (const task of released) await this.queue.update(task.id, (item) => { if (item.status === 'pending') item.notBefore = now; });
    this.onQueueChange();
    void this.tick();
    return released.length;
  }
  /** P17-H: Run Now on an interrupted card dispatches at once, quota or not. False while another task runs. */
  async runNow(taskId) {
    if (this.running || this.activeTaskId) return false;
    this.running = true;
    try {
      const task = (await this.queue.getQueue()).find((item) => item.id === taskId && item.status === 'interrupted');
      if (!task) return false;
      return await this.dispatch(task) !== false;
    } finally { this.running = false; }
  }
  async dispatch(task: AnyRecord, autoAgents?: string[] | null) {
    if (!this.taskEnabled(task)) throw new Error('This CLI was removed from Clanker. Add it in Settings before running this task.');
    const chatMeta = task.chatId ? this.getChatMeta(task.chatId) : null;
    const projectId = task.projectId || chatMeta?.projectId;
    const context = this.projects?.context(projectId, { worktree: chatMeta?.worktree || null });
    if (task.chatId && task.projectId && chatMeta?.projectId !== task.projectId) throw new Error('Scheduled task project does not match its conversation.');
    await this.waitForMemory?.(); // likewise a scheduled prompt: see ChatRun's queue drain
    const auto = task.model === 'auto' || task.modelId === 'auto';
    const enabled = auto ? autoAgents ?? await this.checkAutoAgents() : null;
    if (auto && !enabled.length) return false;
    if (task.chatId && this.isChatBusy(task.chatId, task)) return;
    if (task.pauseBefore) {
      await this.queue.update(task.id, (item) => { delete item.pauseBefore; });
      this.onPauseBeforeTask?.(task.chatId);
      this.onQueueChange();
      return false;
    }
    // Typed recurring routine launch (LOOP-05): starts a fresh runId without overlapping active runs.
    if (task.routinePath && typeof this.launchRoutine === 'function') {
      const launched = await this.launchRoutine(task);
      if (launched === 'busy') return false;
      await this.queue.markDispatched(task.id);
      await this.queue.markCompleted(task.id, launched ? `Started routine (${launched})` : 'Routine skipped');
      this.onQueueChange();
      return;
    }
    await this.queue.markDispatched(task.id);
    this.onQueueChange();
    // "Continue when the limit resets": the message goes back into the chat it came from, so the
    // agent resumes its own session there instead of starting a context-free headless run.
    if (task.chatId && this.resumeInChat?.(task)) {
      await this.queue.markCompleted(task.id, 'Sent into its chat');
      this.onQueueChange();
      return;
    }
    let agent = task.model;
    let option;
    let quotas = null;
    if (auto) {
      quotas = await readQuotas();
      const picked = this.chooseAutoTask
        ? await this.chooseAutoTask(task, quotas, enabled)
        : await routeBest(task.prompt, quotas, enabled);
      agent = picked.agent;
      option = modelOption(picked.modelId) || defaultModel(agent) || {};
    } else {
      const chosen = modelOption(task.modelId);
      option = (chosen?.agent === agent ? chosen : defaultModel(agent)) || {};
      if (agent === 'gemini') quotas = await readQuotas().catch(() => null);
    }
    const update = this.waitForCliUpdate?.(agent);
    if (update) await update;
    this.activeTaskId = task.id; this.activeAgent = agent; this.output = ''; this.failed = ''; this.engine.models = this.getModels();
    if (context) {
      this.engine.dispose(); // Native server sessions must not carry over between project directories.
      this.engine = makeStreamEngine({ cwd: context.workspaceDir, attachmentsDir: context.attachmentsDir || this.queue?.stagingDir || null, models: this.getModels(), permissionMode: this.getPermissionMode?.() || 'fullAccess', wrapSpawn: this.wrapSpawn || null, stopScope: this.stopScope || null });
      this.engine.on('event', event => void this.handleEvent(event));
    }
    this.engine.permissionMode = this.getPermissionMode ? this.getPermissionMode() : 'fullAccess';
    this.engine.knowledgeDirs = this.knowledge?.dirsFor(projectId) || [];
    // P17-H: a headless run is a real chat, so it lands in the Recent tab.
    if (this.chatStore) {
      this.reply = { role: 'assistant', text: '', agent, ...(option.id ? { modelId: option.id, modelLabel: option.label } : {}), inProgress: true, hostPid: process.pid };
      this.chat = this.chatStore.save({ ...this.chatStore.create(), projectId, title: `Scheduled: ${task.prompt.slice(0, 40)}`, messages: [{ role: 'user', text: task.prompt, agent, ...(task.modelId ? { modelId: task.modelId } : {}) }, this.reply] });
      this.onHistoryChange();
    }
    const { model, effort } = option;
    const knowledgeNote = this.knowledge?.promptNote(projectId, { fresh: true }) || '';
    const skillNote = this.knowledge && resolveAttachedSkillNotes(task.prompt, agent, {
      workspaceDir: context.workspaceDir, teamSkillRoots: this.knowledge.skillRootsFor(projectId),
    });
    this.engine.start({ agent, prompt: [skillNote, knowledgeNote].filter(Boolean).map(note => note + '\n\n').join('') + appendInstructions(task.prompt, { systemPrompt: this.getSystemPrompt?.() || '', modelPrompt: promptFor(this.getModelPrompts?.(), option) }), model, effort, permissionMode: permissionFor(this.getModelSettings?.(), option, this.getPermissionMode?.() || 'fullAccess'), attachments: task.attachments.map((attachment) => path.resolve(task.workspaceDir || this.queue.workspaceDir || this.workspaceDir, attachment.absolutePath || attachment.relativePath)), billing: { source: 'scheduled', quotas } });
  }
  projectAvailable(task) {
    if (!this.projects) return true;
    try {
      const chat = task.chatId ? this.getChatMeta(task.chatId) : null;
      this.projects.context(task.projectId || chat?.projectId, { worktree: chat?.worktree || null });
      return true;
    } catch { return false; }
  }
  async handleEvent(event) {
    if (event.type === 'rate_limits' && event.agent === 'claude') recordClaudeUsage(event.windows);
    if (!this.activeTaskId) return;
    if (event.type === 'thought' && this.chat) {
      this.activeThought = recordThought(this.chat, this.activeThought, event, { reply: this.reply });
      this.chatStore.checkpoint(this.chat);
    }
    if (event.type === 'tool_start' && this.chat) {
      if (!event.update) this.activeThought = finishThought(this.chat, this.activeThought);
      if (!Number.isFinite(event.startedAt)) event.startedAt = Date.now();
      this.chat.messages.push({ role: 'tool', event, offset: this.reply?.text.length, done: Boolean(event.done), ...(Number.isFinite(event.startedAt) ? { startedAt: event.startedAt } : {}) });
      this.chat = this.chatStore.save(this.chat);
    }
    if (event.type === 'tool_end' && this.chat) { recordToolEnd(this.chat, event); this.chat = this.chatStore.save(this.chat); }
    if (event.type === 'delta') {
      if (String(event.text || '')) this.activeThought = finishThought(this.chat, this.activeThought);
      this.output = (this.output + String(event.text || '')).slice(0, 800);
      if (this.reply) this.reply.text += String(event.text || '');
      if (this.chat) this.chatStore.checkpoint(this.chat);
      if (/^Unable to start\b/i.test(String(event.text || ''))) this.failed = String(event.text);
    }
    if (event.type === 'binary_missing') this.failed = `Agent binary not found: "${event.agent}"`;
    if (event.type === 'upstream_error') {
      this.failed = `Upstream unavailable (${event.agent}): ${event.detail}`;
      this.failedConnection = event.kind !== 'verify';
    }
    if (event.type === 'approval_required' || event.type === 'question_required') {
      await forwardRequest(this.telegram, event, { engine: this.engine, title: `Scheduled task ${this.activeTaskId}`, respond: (_id, callback) => callback(this.engine) });
      return;
    }
    if (event.type !== 'turn_complete') return;
    const outage = !event.interrupted ? accessFailure(this.reply?.text || this.output) : null;
    if (outage) {
      this.failed = `${outage.reason} ${outage.detail}`;
      if (outage.kind === 'auth') this.authGate?.expired(event.agent, outage.detail);
      else await this.authGate?.accounts.markUnavailable(event.agent, outage);
    }
    const taskId = this.activeTaskId; this.activeTaskId = null; this.activeAgent = null;
    if (this.chat) {
      this.activeThought = finishThought(this.chat, this.activeThought, { interrupted: Boolean(event.interrupted) });
      delete this.reply.inProgress;
      delete this.reply.hostPid;
      this.reply.at = new Date().toISOString();
      if (event.interrupted) this.reply.interrupted = true;
      this.chatStore.save(this.chat); this.chat = null; this.reply = null; this.onHistoryChange();
    }
    const netErr = !event.interrupted && !outage ? networkFailure(this.reply?.text || this.output) : null;
    if (netErr && !this.failed) {
      this.failed = `Connection error (${event.agent}): ${netErr.detail}`;
      this.failedConnection = true;
    }
    const isConnectionFailure = Boolean(this.failedConnection || (!outage && netErr));
    this.failedConnection = false;
    if (this.failed) {
      await this.queue.markFailed(taskId, this.failed, { connectionError: isConnectionFailure });
      await this.telegram?.sendMarkdown(`Scheduler ${isConnectionFailure ? 'connection retry (every 5m)' : 'retry/failure'} for \`${taskId}\`: ${this.failed}`);
    }
    else {
      await this.queue.markCompleted(taskId, this.output);
      await this.telegram?.sendMarkdown(`Scheduler completed \`${taskId}\` (${this.output || 'no output'}).`);
      this.notify?.(event.agent, this.output, 'Scheduled task', { chime: false }); // scheduled work never chimes
    }
    this.onQueueChange();
    void this.tick();
  }
}

async function waitForDns(hostname, { timeoutMs = 30000 } = {}) {
  try {
    const dns = require('node:dns').promises;
    const resolver = new dns.Resolver();
    resolver.setServers(['1.1.1.1', '8.8.8.8']);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const addrs = await resolver.resolve4(hostname);
        if (addrs && addrs.length > 0) return true;
      } catch {}
      await new Promise((r) => setTimeout(r, 1000));
    }
  } catch {}
  return false;
}

class TunnelManager {
  statusItem: import('vscode').StatusBarItem;
  onLive: (url: string) => any;
  onOff: () => any;
  childProcess: import('node:child_process').ChildProcess | null;
  status: 'off' | 'connecting' | 'live';
  publicUrl: string | null;

  constructor({ statusItem, onLive, onOff }: { statusItem: import('vscode').StatusBarItem; onLive: (url: string) => any; onOff: () => any }) {
    this.statusItem = statusItem; this.onLive = onLive; this.onOff = onOff;
    this.childProcess = null; this.status = 'off'; this.publicUrl = null; this.render();
  }
  render() {
    this.statusItem.text = this.status === 'live' ? '$(radio-tower) Tunnel: Live' : this.status === 'connecting' ? '$(radio-tower) Tunnel: Connecting' : '$(radio-tower) Tunnel: Off';
    this.statusItem.tooltip = this.publicUrl || 'Cloudflare Tunnel is not running';
  }
  async start() {
    if (this.status === 'live' || this.status === 'connecting') return this.publicUrl;
    await new Promise<void>((resolve, reject) => execFile('cloudflared', ['--version'], { windowsHide: true }, (error) => error ? reject(error) : resolve()));
    this.status = 'connecting'; this.render();
    const telemetry = cliTelemetry('cloudflared');
    const child = spawn('cloudflared', ['tunnel', ...telemetry.args, '--url', 'http://localhost:57321'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...telemetry.env } });
    this.childProcess = child;
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Cloudflare Tunnel did not provide a public URL.')), 30000);
      const consume = (chunk) => { const match = String(chunk).match(/https:\/\/[\w-]+\.trycloudflare\.com/); if (match) { clearTimeout(timer); resolve(match[0]); } };
      child.stdout.on('data', consume); child.stderr.on('data', consume);
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.once('exit', (code) => { if (!this.publicUrl) { clearTimeout(timer); reject(new Error(`Cloudflare Tunnel exited (${code}).`)); } });
    }).catch((error) => { this.stop(); throw error; });
    try {
      this.publicUrl = url;
      try {
        const host = new URL(url).hostname;
        this.statusItem.text = '$(sync~spin) Tunnel: Propagating DNS...';
        await waitForDns(host, { timeoutMs: 30000 });
        await new Promise((r) => setTimeout(r, 2000));
      } catch {}
      await this.onLive(url);
      this.status = 'live';
      this.render();
      return url;
    } catch (error) {
      await this.stop();
      throw error;
    }
  }
  stop() { if (this.childProcess && !this.childProcess.killed) this.childProcess.kill(); this.childProcess = null; this.publicUrl = null; this.status = 'off'; this.render(); return this.onOff(); }
  dispose() { return this.stop(); }
}
const getPathsMod = lazyMod(() => require('./lib/paths.ts'));
const voiceRouterDir = lazyFn(getPathsMod, 'voiceRouterDir');
const repoRoot = lazyFn(getPathsMod, 'repoRoot');
let _voiceRouterDir = null;
function getVoiceRouterDir() {
  return (_voiceRouterDir ||= voiceRouterDir({ fromDir: __dirname }));
}
function voiceRouterLibFile(libDir: string, stem: string, tsExt: '.mts' | '.cts', jsExt: '.mjs' | '.cjs'): string {
  const tsPath = path.join(libDir, `${stem}${tsExt}`);
  if (fs.existsSync(tsPath)) return tsPath;
  return path.join(libDir, `${stem}${jsExt}`);
}
let _formattingPromptMod = null;
const getFormattingPromptMod = () => (_formattingPromptMod ||= require(voiceRouterLibFile(path.join(getVoiceRouterDir(), 'lib'), 'formatting-prompt', '.cts', '.cjs')));
const cleanFormattingPrompt = (...args) => getFormattingPromptMod().cleanFormattingPrompt(...args);
const formattingPromptConfig = () => {
  const cfg = vscode.workspace.getConfiguration('aiChatPanel');
  return {
    text: cleanFormattingPrompt(cfg.get('formattingPrompt', '')),
    defaultText: getFormattingPromptMod().DEFAULT_FORMATTING_PROMPT,
  };
};
const POLISH_MAX_CHARS = 12000; // what the composer's Polish button sends to the cleanup model in one go

// The AI bridge's version and what this provider implements (docs/ai-bridge-interface.md).
const BRIDGE_API_VERSION = 1;
const BRIDGE_CAPABILITIES = ['routePrompt', 'injectPrompt', 'runBatch', 'favoriteModels', 'routingMode', 'summarize'];

// Clanker's own state (chats, attachments, scheduler queue, handoff, voice dictionary): its per-user storage,
// resolved in activate() by lib/session-dir.js. Nothing here belongs to a project or to another extension.
let SESSION_DIR;
let feedbackService = null; // bug reports and feature requests (lib/feedback.js); created in activate()
let stopChatStorage;

// P16-I: resolved per workstation by lib/binary-locator.js at activation.
function agentList(): AgentListEntry[] {
  return [
    { id: 'claude', label: 'Claude Code', command: terminalCommand('claude') },
    { id: 'codex', label: 'Codex', command: terminalCommand('codex') },
    { id: 'gemini', label: 'Antigravity', command: terminalCommand('gemini') },
    { id: 'opus', label: resolveModel('opus')?.label.replace(/\s+\S+$/, '') || 'Claude Opus', command: opusTerminalCommand() },
  ];
}

// P17-D: a one-click Opus terminal. A claude CLI too old for the model id
// or --effort exits non-zero right at startup; only that fast failure (not a
// normal quit later on) relaunches the same terminal on Sonnet.
function claudeLaunch(modelId?: string): string {
  const option = modelOption(modelId);
  if (!option) return terminalCommand('claude');
  const quote = (value) => `'${value.replace(/'/g, "''")}'`;
  return terminalCommand('claude', `--model ${quote(option.model)}${option.effort ? ` --effort ${quote(option.effort)}` : ''}`);
}
function opusTerminalCommand(): string {
  const opus = resolveModel('opus');
  const sonnet = resolveModel('sonnet');
  if (!opus || !sonnet) return claudeLaunch(opus?.id);
  return `$t = Get-Date; ${claudeLaunch(opus.id)}; if ($LASTEXITCODE -and ((Get-Date) - $t).TotalSeconds -lt 15) { Write-Host 'This claude CLI cannot run the selected Opus model. Starting Sonnet.'; ${claudeLaunch(sonnet.id)} }`;
}

// P17-D: an injectPrompt / Telegram target is an agent id or any model name
// resolveModel knows ('opus', 'Claude Opus 5.5', a catalog id).
function injectTarget(name: string): InjectTarget | null {
  if (providers.has(name)) return { agentId: name, modelId: null };
  const option = resolveModel(name);
  return option ? { agentId: option.agent, modelId: option.id } : null;
}

// Strictly increasing, so several files saved in one tick (a multi-file drop) never share a prefix and overwrite each other.
let lastAttachmentStamp = 0;
function attachmentStamp() {
  lastAttachmentStamp = Math.max(Date.now(), lastAttachmentStamp + 1);
  return lastAttachmentStamp;
}
function getNonce() {
  return crypto.randomBytes(16).toString('base64');
}

// The app is "Clanker Controller", never "Clanker". An editor tab shows this prefix; the sidebar header already names the app, so it drops it.
const APP_TITLE_PREFIX = 'Clanker Controller: ';
function titleFor(chat) {
  if (chat.title) return `${APP_TITLE_PREFIX}${chat.title}`;
  const firstUser = chat.messages?.find((message) => message.role === 'user')?.text;
  if (firstUser) {
    const fallback = deriveFallbackTitle(chat.messages);
    return `${APP_TITLE_PREFIX}${fallback}`;
  }
  return `${APP_TITLE_PREFIX}New Session`;
}

// tools/voice-router/.env holds GROQ_API_KEY; the extension host is a
// separate process from any shell that might have it set, so load it the
// same way router.mjs does.
function loadVoiceRouterEnv() {
  let content;
  try {
    content = fs.readFileSync(path.join(getVoiceRouterDir(), '.env'), 'utf8');
  } catch {
    return;
  }
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

let voiceRouterModulesPromise = null;
let groqAccount = null; // set in activate(): the saved Groq key and its usage (lib/groq-account.js)
let routingRuntimeRef = null; // set in activate(): lets the voice client share Groq's limits with Cloudflare (lib/routing.js)
function loadVoiceRouterModules() {
  if (!voiceRouterModulesPromise) {
    loadVoiceRouterEnv();
    const libDir = path.join(getVoiceRouterDir(), 'lib');
    voiceRouterModulesPromise = Promise.all([
      import(pathToFileURL(voiceRouterLibFile(libDir, 'quota-reader', '.mts', '.mjs')).href),
      import(pathToFileURL(voiceRouterLibFile(libDir, 'groq-client', '.mts', '.mjs')).href),
    ]).then((modules) => { groqAccount?.attach(modules[1]); routingRuntimeRef?.attachVoice(modules[1]); return modules; }); // Settings counts the Groq requests from here on
  }
  return voiceRouterModulesPromise;
}

// P17-ZA: Clanker's own voice dictionary (lib/voice-dictionary.js) plus OpenWhispr's custom words.
// `projects` lets the dictionary give an old single-list file to the projects its words belong to, the first time it is read.
let voiceProjectList = () => [];
let voiceScanActive = false; // a project scan is running (in any chat window)
let triggerAutoVoiceScan: (opts?: AnyRecord) => void = () => {};
const VOICE_AUTO_SCAN_CHECK_MS = 6 * 60 * 60 * 1000;
const voicePaths = () => ({ dictionaryFile: path.join(SESSION_DIR, 'voice-dictionary.json'), projects: () => voiceProjectList() });
const voiceAutoScanEnabled = () => vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('voiceDictionaryAutoScan', false) === true;
const voiceProjectName = (projectId) => (projectId ? voiceProjectList().find((project) => project.id === projectId)?.name || '' : '');
const voiceVocabulary = (projectId, projectName = voiceProjectName(projectId)) => voiceDictionary.vocabulary(voicePaths(), undefined, { projectId, projectName });
/** Words dictated or sent count as used. Bookkeeping only: it must never get in the way of a message. */
const noteVoiceUse = (text, projectId) => { try { voiceDictionary.recordUse(voicePaths(), text, { projectId }); } catch { /* the dictionary file is optional */ } };

/**
 * One chat thread and its own StreamEngine, independent of any window: a turn
 * keeps streaming and saving after its window switches to another chat or
 * closes. At most one ChatWindowHost watches it at a time; the
 * ChatWindowManager keeps it alive while it runs or is on screen.
 */
/** A saved strip order: unique "turn:<id>" / "scheduled:<id>" / "routine:<id>" keys, capped. */
function cleanQueueOrder(order) {
  return [...new Set(Array.isArray(order) ? order.filter((key) => typeof key === 'string' && /^(turn|scheduled|routine):\S+$/.test(key)) : [])].slice(0, 200);
}

function cleanPromptTitle(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 80) || undefined : undefined;
}

/** Strips leading `use skill <name>` lines before asking a model to name a prompt, so the title names the task rather than the skill. */
function promptTextForTitle(raw) {
  const lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && /^use skill \S+/i.test(lines[i].trim())) i++;
  while (i < lines.length && !lines[i].trim()) i++;
  const body = lines.slice(i).join('\n').trim();
  return body || String(raw || '').trim();
}

function isAutoTitleEligible(raw) {
  const body = promptTextForTitle(raw);
  if (!body || /^\s*(?:continue\b|\/[a-z])/i.test(body)) return false;
  return body.length >= 36 || body.includes('\n');
}

function safeAttachmentPaths(deps, paths) {
  const root = path.resolve(deps.attachmentsDir) + path.sep;
  return (Array.isArray(paths) ? paths : []).filter((file) => { const resolved = path.resolve(file); return resolved.startsWith(root) && fs.existsSync(resolved); });
}

// Types the chat can preview itself; the CLI always receives the original file. Text and tables are recognised by extension in the webview.
const getOfficePreviewMod = lazyMod(() => require('./lib/office-preview.ts'));
const officePdf = lazyFn(getOfficePreviewMod, 'officePdf');
const packIworkBundle = lazyFn(getOfficePreviewMod, 'packIworkBundle');
const getWebviewAssetsMod = lazyMod(() => require('./lib/webview-assets.ts'));
const resolveWebviewBundle = lazyFn(getWebviewAssetsMod, 'resolveWebviewBundle');
const resolveMediaScriptPath = lazyFn(getWebviewAssetsMod, 'resolveMediaScriptPath');
const resolveMediaScriptUri = lazyFn(getWebviewAssetsMod, 'resolveMediaScriptUri');
const externalWebviewOutDir = lazyFn(getWebviewAssetsMod, 'externalWebviewOutDir');
const getBlenderPreviewMod = lazyMod(() => require('./lib/blender-preview.ts'));
const blendToGlb = lazyFn(getBlenderPreviewMod, 'blendToGlb');
const renderBlenderPreview = lazyFn(getBlenderPreviewMod, 'renderBlenderPreview');
const ATTACHMENT_TYPES = {
  '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.png': 'image/png', '.apng': 'image/apng', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.ogv': 'video/ogg', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.mts': 'video/mp2t', '.m2ts': 'video/mp2t',
  '.otio': 'application/vnd.opentimelineio+json',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.m4b': 'audio/mp4', '.m4r': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.aiff': 'audio/aiff', '.aif': 'audio/aiff', '.wma': 'audio/x-ms-wma', '.weba': 'audio/webm', '.mka': 'audio/x-matroska', '.amr': 'audio/amr', '.caf': 'audio/x-caf', '.alac': 'audio/mp4', '.mp2': 'audio/mpeg', '.ac3': 'audio/ac3',
  '.doc': 'application/msword', '.xls': 'application/vnd.ms-excel', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pages': 'application/vnd.apple.pages', '.numbers': 'application/vnd.apple.numbers', '.key': 'application/vnd.apple.keynote',
  '.stl': 'model/stl', '.obj': 'model/obj', '.step': 'model/step', '.stp': 'model/step', '.igs': 'model/iges', '.iges': 'model/iges',
  '.3mf': 'model/3mf', '.ply': 'model/ply', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.off': 'model/off', '.amf': 'application/x-amf', '.blend': 'model/x-blender',
  '.dxf': 'image/vnd.dxf', '.dwg': 'image/vnd.dwg',
  '.gtl': 'application/vnd.gerber', '.gbl': 'application/vnd.gerber', '.gts': 'application/vnd.gerber', '.gbs': 'application/vnd.gerber',
  '.gto': 'application/vnd.gerber', '.gbo': 'application/vnd.gerber', '.gko': 'application/vnd.gerber', '.gtp': 'application/vnd.gerber',
  '.gbp': 'application/vnd.gerber', '.gm1': 'application/vnd.gerber', '.gm2': 'application/vnd.gerber', '.g1': 'application/vnd.gerber',
  '.g2': 'application/vnd.gerber', '.g3': 'application/vnd.gerber', '.g4': 'application/vnd.gerber', '.gbr': 'application/vnd.gerber',
  '.drl': 'application/x-excellon', '.xln': 'application/x-excellon', '.pos': 'application/x-pick-and-place',
};
const CAD_PREVIEW_EXTS = new Set([
  '.stl', '.obj', '.step', '.stp', '.igs', '.iges', '.3mf', '.ply', '.glb', '.gltf', '.off', '.amf', '.blend', '.dxf', '.dwg',
  '.gtl', '.gbl', '.gts', '.gbs', '.gto', '.gbo', '.gko', '.gtp', '.gbp', '.gm1', '.gm2', '.g1', '.g2', '.g3', '.g4', '.gbr',
  '.drl', '.xln', '.pos',
]);

const PREVIEW_MAX_BYTES = 25 * 1048576;
const LARGE_OBJ_LIMIT_MIB = 512;
const TEXT_PREVIEW_BYTES = 256 * 1024;
const TABLE_SNIPPET_BYTES = 128 * 1024;
const TEXT_PREVIEW_EXT = /^\.(?:jsonl?|md|markdown|txt|log|ya?ml|toml|xml|html?|css|scss|[cm]?js|jsx|tsx?|py|ps1|sh|bat|cmd|sql|ini|cfg|conf|env|rs|go|java|kt|cs|c|h|cpp|hpp|rb|php|lua|swift|vue|svelte|astro)$/i;

function cleanAttachmentName(name: unknown): string {
  return path.basename(String(name || '')).replace(/^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[_-]|\d{10,}_)+/i, '') || 'image.png';
}

/**
 * Routes one message and builds the turn ChatRun.begin runs: the agent, its
 * model, and the prompt with the briefing it needs. Shared by a chat window's
 * own sends and by windowless runs (routed-prompt chats fed by routePrompt).
 * `message.modelId` is the picker's model ('auto' or a catalog id).
 */
/**
 * A CLI's sign-in page, opened again from Settings: straight to the browser with the system's opener (as the CLI itself does),
 * not through the editor's external-link prompt; Clanker's own "ask before opening external links" still applies.
 */
async function openSignInPage(url) {
  if (!/^https:\/\/accounts\.google\.com\//.test(url)) return;
  if (vscode.workspace.getConfiguration('aiChatPanel').get('confirmExternalLinks', false)
    && await vscode.window.showInformationMessage('Open this sign-in page?', { modal: true, detail: url }, 'Open') !== 'Open') return;
  const [command, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const opened = await new Promise((resolve) => {
    try {
      const child = require('node:child_process').spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('error', () => resolve(false));
      child.once('spawn', () => { child.unref(); resolve(true); });
    } catch { resolve(false); }
  });
  if (!opened) await vscode.env.openExternal(vscode.Uri.parse(url));
}
/**
 * The model a chat was working with on `agent`: its last reply's exact model, else the picker's choice saved on the
 * chat, else that agent's default. A "continue" after a usage limit goes back to the same model (Sonnet stays Sonnet).
 */
function chatModelFor(chat, agent) {
  const lastReply = [...(chat?.messages || [])].reverse().find((entry) => entry.role === 'assistant' && entry.agent === agent && entry.modelLabel);
  const byLabel = lastReply && [...getModelCatalog(), ...getAvailableModels()].find((option) => option.agent === agent && option.label === lastReply.modelLabel);
  const saved = modelOption(chat?.modelId);
  return byLabel || (saved?.agent === agent ? saved : null) || defaultModel(agent);
}

function contextHandoff(messages, reply) {
  const previous = messages.findLast((entry) => entry.role === 'assistant' && !entry.compact && !entry.inProgress && entry.agent && (entry.modelId || entry.modelLabel));
  if (!previous || !reply.agent) return null;
  const from = previous.modelLabel || modelOption(previous.modelId)?.label || previous.modelId;
  const to = reply.modelLabel || modelOption(reply.modelId)?.label || reply.modelId;
  if (!from || !to) return null;
  const sameModel = previous.modelId && reply.modelId ? previous.modelId === reply.modelId : from === to;
  if (previous.agent === reply.agent && sameModel) return null;
  return { from: { agent: previous.agent, label: from }, to: { agent: reply.agent, label: to } };
}

async function chooseAutoModel(task, models, quotas, deps, context = []) {
  const modules = await loadVoiceRouterModules();
  return modules[1].selectFavoriteModel(task, models.map(model => ({
    id: model.id, agent: model.agent, brand: model.brand, model: model.model, label: model.label, effort: model.effort,
    description: model.description, instructions: promptFor(deps.getModelPrompts?.(), model),
  })), quotas, context);
}

async function planTurn(run, message, deps) {
  run.requireProject(); // Validate the pinned project; never fall back to the active editor.
  const text = message.text;
  if (/^\/compact(?:\s|$)/i.test(text.trimStart())) throw new Error('Clanker manages compaction automatically.');
  if (deps.ensureModels) await (run.gate ? run.gate('models', 'Loading models…', deps.ensureModels()) : deps.ensureModels());
  const quotas = await (run.gate ? run.gate('usage', 'Checking usage…', readQuotas()) : readQuotas());
  let option = modelOption(message.modelId);
  if (message.modelId && message.modelId !== 'auto' && !option) throw new Error(`Selected model ${message.modelId} is unavailable. Refresh Models or choose another model.`);
  const accounts = deps.cliAccounts;
  if (accounts && !accounts.enabledAgents().length) throw new Error('Add a CLI in Settings > Accounts to start chatting.');
  if (option && accounts?.isUnavailable(option.agent)) throw new Error(`${providers.get(option.agent).name} is not available: ${accounts.unavailable[option.agent].reason} Choose another model, or try it again in Settings > Accounts.`);
  if (option && accounts?.isEnabled(option.agent) === false) throw new Error('This CLI was removed from Clanker. Add it in Settings > Accounts, or choose another model.');
  const requested = option ? option.agent : 'auto';
  if (message.restartRecovery && option) {
    const recoveryModel = { ...option, ...deps.routing?.getConfig().models[option.id] };
    if (recoveryModel.enabled === false) throw new Error(`The interrupted model ${option.label} is disabled.`);
    if (routingCapped(recoveryModel, quotas)) {
      throw Object.assign(new Error('The interrupted model is out of usage.'), { code: 'AUTO_USAGE_WAIT', waitingOn: [option.id] });
    }
  }
  // "/simplify" and the like go to the CLI that has them, as typed: a briefing in front would hide the command.
  // Under Remote Control every message goes to the live Claude session (as typed: it already has the context).
  const slashAgent = run.remote ? 'claude' : await deps.slashCommands?.owner(text, requested);
  if (slashAgent && accounts?.isEnabled(slashAgent) === false) throw new Error('The CLI for this action was removed. Add it in Settings > Models.');
  const codexCommand = slashAgent === 'codex' ? await deps.codexCommands.resolve(text) : null;
  const auto = requested === 'auto' && !slashAgent;
  const autoAccounts = accounts || deps.authGate?.accounts;
  const favorites = auto ? favoriteAgents(autoAccounts?.enabledAgents()) : [];
  const available = auto && autoAccounts
    ? await run.gate('auth', 'Checking sign-in…', autoAccounts.checkAutoAgents(favorites))
    : favorites;
  if (auto && favorites.length && !available.length) {
    const waiting = favorites.find(agent => autoAccounts?.fault(agent)?.kind === 'signin');
    if (waiting && message.queued && deps.authGate) return { agent: waiting, blocked: await deps.authGate.check(waiting), auto, begin: null };
    throw new Error('No favorite model is currently available to Auto. Check your CLI connections in Settings > Models.');
  }
  const autoSkillOn = typeof deps.autoSkillMatchEnabled === 'function'
    ? Boolean(deps.autoSkillMatchEnabled())
    : vscode.workspace.getConfiguration('aiChatPanel').get('autoSkillMatch', false);
  let eligibleAutoSkills = [];
  let skillQuestion = null;
  let discoveredSkillList = null;
  let activeSkillPrefs = null;
  if (!slashAgent && !codexCommand && !message.restartRecovery && !message.questionAnswer) {
    const check = shouldMatchSkills(text, { restartRecovery: Boolean(message.restartRecovery), slashCommand: Boolean(slashAgent || codexCommand) });
    const shortUiHit = check.skip && check.reason === 'short_or_ack' && detectUiIntent(text).matched;
    if (!check.skip || shortUiHit) {
      const skillCatalog = discoverSkills({ workspaceDir: deps.workspaceDir, bundledDir: path.join(__dirname, 'skills'), teamSkillRoots: deps.knowledge?.skillRootsFor?.(run.chat.projectId) });
      discoveredSkillList = skillCatalog.skills;
      activeSkillPrefs = deps.getSkillPrefs ? deps.getSkillPrefs() : normalizeSkillPrefs();
      if (!check.skip && autoSkillOn && deps.routing) {
        eligibleAutoSkills = eligibleSkills(discoveredSkillList, activeSkillPrefs);
        skillQuestion = buildSkillQuestion(eligibleAutoSkills);
      }
    }
  }
  let routingDecision = null;
  if (!slashAgent && deps.routing && !message.restartRecovery) {
    const previous = modelOption(run.chat.routingModelId) || chatModelFor(run.chat, run.chat.context?.agent);
    const attachments = safeAttachmentPaths(deps, message.attachments);
    // Favorites bound Auto's choices; a manually selected discovered model can
    // still be used after its favorite is removed or its effort is changed.
    const candidates = getModelCatalog().filter(m => auto ? available.includes(m.agent) : !accounts || accounts.isEnabled(m.agent));
    if (option && !candidates.some(m => m.id === option.id)) candidates.push(option);
    const routedText = continuedPrompt(run.chat.messages, text);
    routingDecision = await deps.routing.router.route({ prompt: routedText, project: run.chat.projectId || deps.workspaceDir, project_name: deps.projects?.get(run.chat.projectId)?.name, project_aliases: [deps.workspaceDir, deps.projects?.get(run.chat.projectId)?.name], stack: projectStack(deps.workspaceDir), language: vscode.env.language, recent_work: run.chat.messages.filter(m=>m.role==='user'||m.role==='assistant').slice(-deps.routing.getConfig().policy.recent_messages), previous, manual_pick: option?.id, screenshot: routedImages(attachments).length > 0, attachments, context_tokens: run.chat.context?.tokens || 0, context_windows: Object.fromEntries(candidates.map(m => [m.id, modelWindow(deps, m, run.chat.context)])), context_pct: previous ? (run.chat.context?.tokens || 0) / modelWindow(deps, previous, run.chat.context) * 100 : 0, turns_since_switch: run.chat.routingTurns || 0, retry: message.retry === true, new_chat: message.newChat === true, ...(skillQuestion ? { skill_question: skillQuestion } : {}) }, candidates, quotas);
    if (routingDecision.exhausted) {
      const error = new Error('No enabled model can accept this prompt with the remaining quota and image/context requirements.');
      // Usage alone stands in the way: the queue waits for it to come back instead of pausing.
      if (!option && routingDecision.waiting_on) Object.assign(error, { code: 'AUTO_USAGE_WAIT', retryAt: routingDecision.retry_at, waitingOn: routingDecision.waiting_on });
      throw error;
    }
    const groqModel = getRoutingMod().GROQ_MODEL;
    option = modelOption(routingDecision.pick) || (routingDecision.pick === groqModel.id ? routingDecision.text_destination || groqModel : null);
    if (previous?.id !== option?.id) run.chat.routingTurns = 0;
    else run.chat.routingTurns = (run.chat.routingTurns || 0) + 1;
    run.chat.routingModelId = option?.id;
  }
  const dispatch = routingDecision
    ? { agent: option.agent, modelId: option.id, directive: '', contract: '', roleName: null, split: false }
    : codexCommand
    ? { agent: 'codex', directive: '', contract: '', roleName: null, split: false }
    : slashAgent
      ? { agent: slashAgent, directive: '', contract: '', roleName: null, split: false }
      : requested === 'auto'
        ? await routeBest(text, quotas, available, deps.chooseAutoModel || ((task, models, quotas) => chooseAutoModel(task, models, quotas, deps,
          run.chat.messages.filter(entry => entry.role === 'user' || entry.role === 'assistant').slice(-4).map(entry => ({ role: entry.role, text: String(entry.text || '').slice(0, 1500) })))))
        : route(text, quotas, requested);
  const rerouted = Boolean(option && dispatch.agent !== option.agent);
  if (rerouted) option = defaultModel(dispatch.agent);
  // Auto preserves the selected favorite's exact model and reasoning effort.
  const used = option || modelOption(dispatch.modelId) || defaultModel(dispatch.agent);
  // Auto Skill Matcher: reuse the piggybacked System-One decision from Auto-Routing when available,
  // or run a fast standalone decision on manual-model turns. Attaches at most 1 skill.
  let autoSkill = null;
  const alreadyUsed = (eligibleAutoSkills.length || discoveredSkillList?.length)
    ? alreadyUsedSkillsInSession(run.chat.messages, dispatch.agent, routingDecision?.action === 'new' ? 'new' : 'continue')
    : null;
  if (eligibleAutoSkills.length) {
    if (routingDecision?.skill_answer) {
      autoSkill = resolvePiggybackedSkill(routingDecision.skill_answer, eligibleAutoSkills, { alreadyUsed });
    } else if (deps.routing) {
      autoSkill = await matchSkillStandalone({
        router: deps.routing.router,
        ledger: deps.routing.skillMatchLedger,
        prompt: text,
        recentWork: run.chat.messages.filter((m) => m.role === 'user' || m.role === 'assistant').slice(-3),
        project: run.chat.projectId || deps.workspaceDir,
        projectName: deps.projects?.get(run.chat.projectId)?.name || '',
        projectAliases: [deps.workspaceDir, deps.projects?.get(run.chat.projectId)?.name].filter(Boolean),
        stack: projectStack(deps.workspaceDir),
        eligible: eligibleAutoSkills,
        autoMatch: activeSkillPrefs?.autoMatch || {},
        alreadyUsed,
        log: (msg) => log.info('skill-matcher', msg),
      });
    }
  }
  // GENUI-01: Local UI-intent suggestion via `matchUiBlocksIntent` + `local-decision.js` when no other skill matched.
  if (!autoSkill && discoveredSkillList?.length) {
    const router = deps.routing?.router;
    const localDecisionMgr = router?.useLocalDecision?.() ? router.localDecision : null;
    const localModelId = router?.getLocalDecisionModel?.();
    autoSkill = localDecisionMgr?.suggestUiBlocks
      ? await localDecisionMgr.suggestUiBlocks({
          prompt: text,
          skills: discoveredSkillList,
          autoMatch: activeSkillPrefs?.autoMatch || {},
          usedSkills: alreadyUsed,
          modelId: localModelId,
        })
      : await matchUiBlocksIntent({
          prompt: text,
          skills: discoveredSkillList,
          autoMatch: activeSkillPrefs?.autoMatch || {},
          usedSkills: alreadyUsed,
          allowLocalModel: false,
        });
  }
  if (routingDecision && Object.hasOwn(routingDecision, 'skill_answer')) {
    const { skill_answer: _drop, ...cleanDecision } = routingDecision;
    routingDecision = { ...cleanDecision, ...(autoSkill ? { auto_skill: autoSkill.name } : {}) };
  }
  // Normalize Gemini aliases (e.g. /grillme -> /grill-me) for CLI execution
  let promptText = text;
  if (dispatch.agent === 'gemini' && /^\/grillme(\b|\s|$)/i.test(promptText)) {
    promptText = promptText.replace(/^\/grillme(\b|\s|$)/i, '/grill-me$1');
  }
  if (!slashAgent && autoSkill?.name) {
    promptText = `use skill ${autoSkill.name}\n\n${promptText}`;
  }
  // Auto-Verify and Architect/Editor wrap the prompt the agent gets, never a slash command, and never the transcript.
  // Your text, then the answering model's own prompt (Settings > Models: only for this exact model), then Auto-Verify's / the
  // pipeline's suffix, which asks for the last step. A slash command goes as typed.
  const systemPrompt = deps.getSystemPrompt?.() || '';
  const modelPrompt = promptFor(deps.getModelPrompts?.(), used);
  const skillNotes = !slashAgent ? resolveAttachedSkillNotes(promptText, dispatch.agent, { workspaceDir: deps.workspaceDir, bundledDir: path.join(__dirname, 'skills'), teamSkillRoots: deps.knowledge?.skillRootsFor?.(run.chat.projectId) }) : '';
  // Knowledge bases linked to this project (lib/knowledge.js): their paths each turn, their top level when the session is new.
  const knowledgeNote = !slashAgent ? deps.knowledge?.promptNote(run.chat.projectId, { fresh: routingDecision?.action === 'new' || !run.chat.sessions?.[dispatch.agent]?.id }) || '' : '';
  // A new session gets a ~100-word capability index (visual blocks, renders, Secure Text Transfer, ...) and resumes with that memory afterwards; turned off by aiChatPanel.capabilitiesHint.
  const uiBlocksNote = !slashAgent && vscode.workspace.getConfiguration('aiChatPanel').get('capabilitiesHint', true) && (routingDecision?.action === 'new' || !run.chat.sessions?.[dispatch.agent]?.id)
    ? capabilitiesHint(path.join(__dirname, 'skills', 'clanker-controller', 'SKILL.md')) : '';
  // GENUI-02: Ultra-compact (~45-55 token) inline schema hint when deterministic UI intent or clanker-ui-blocks matched.
  // Zero tokens on ordinary code/debugging/prose prompts; strictly respects autoMatch['clanker-ui-blocks'] === false.
  const targetedUiHint = !slashAgent && !codexCommand && !message.restartRecovery && !message.questionAnswer && discoveredSkillList?.length
    ? resolveUiBlockHint({
        prompt: text,
        autoSkill,
        skills: discoveredSkillList,
        autoMatch: activeSkillPrefs?.autoMatch || {},
      })
    : '';
  const combinedPrefix = [message.promptPrefix, skillNotes, knowledgeNote, uiBlocksNote, targetedUiHint].filter(Boolean).join('\n\n');
  if (!slashAgent && (combinedPrefix || message.promptSuffix || systemPrompt || modelPrompt)) promptText = [combinedPrefix, appendInstructions(promptText, { systemPrompt, modelPrompt, verify: message.promptSuffix })].filter(Boolean).join('\n\n');
  // Memory across turns and agents: the agent resumes its own session in this
  // chat (it remembers its turns), and is briefed on the turns it missed while
  // other agents answered.
  // Without a session id (new/reset session or transcript-based compaction),
  // even this agent's own replies must be replayed: the fresh CLI has no memory.
  // A failed native resume likewise receives freshPrompt with the full briefing.
  const session = routingDecision?.action === 'new' ? null : run.chat.sessions?.[dispatch.agent] || null;
  // A session the router drops is context the user loses: begin() tells them why (nothing is announced when there was none).
  const droppedContext = routingDecision?.action === 'new' && run.chat.sessions?.[dispatch.agent]?.id
    ? { kind: 'session', agent: dispatch.agent, reason: routingDecision.reason, tokens: run.chat.context?.agent === dispatch.agent ? run.chat.context.tokens || 0 : 0, limit: contextLimitOf(dispatch.agent, run.chat.context) }
    : null;
  if (routingDecision?.action === 'new') run.chat.sessions = {};
  // Never further back than the last compaction: its summary stands in for everything before it.
  // The agent reads this, so it names the project; the registry id stays the router's key.
  const projectLabel = deps.projects?.get(run.chat.projectId)?.name || deps.workspaceDir;
  // Whatever a briefing shortens stays readable in the chat's transcript file (written once, only when a briefing is needed).
  let transcript;
  const transcriptFile = () => (transcript === undefined ? (transcript = deps.chatStore?.transcript?.(run.chat) || null) : transcript);
  const briefing = from => providerBriefing(run.chat.messages, dispatch.agent, from, projectLabel, transcriptFile);
  const compose = (handoff, fresh) => [fresh ? dispatch.directive : '', dispatch.contract, handoff, promptText].filter(Boolean).join('\n\n');
  const prompt = codexCommand ? codexCommand.prompt : slashAgent ? promptText : session?.id ? compose(briefing(session.seen || 0), false) : compose(briefing(0), true);
  const freshPrompt = codexCommand || slashAgent ? null : session?.id ? compose(briefing(0), true) : null;
  return {
    agent: dispatch.agent,
    auto,
    rerouted,
    quotas,
    begin: {
      contextReset: droppedContext,
      agent: dispatch.agent,
      user: { role: 'user', text, at: new Date().toISOString(), agent: dispatch.agent, modelId: message.modelId, attachments: Array.isArray(message.attachments) ? message.attachments : [], ...(autoSkill ? { autoSkill } : {}), ...(message.clientTurnId ? { clientTurnId: message.clientTurnId } : {}), ...(message.scheduled ? { scheduled: true } : {}), ...(message.queued ? { queued: true } : {}), ...(message.pipelineBuild ? { pipelineBuild: true } : {}), ...(message.questionAnswer ? { questionAnswer: message.questionAnswer } : {}) },
      reply: { role: 'assistant', text: '', agent: dispatch.agent, modelId: used?.id, modelLabel: used?.label, ...(used?.harness ? { harness: used.harness } : {}), roleName: session?.id ? undefined : dispatch.roleName, routing: routingDecision || (dispatch.split ? 'contract-lock' : undefined) },
      routing: { agentId: dispatch.agent, modelLabel: used?.label, ...(used?.harness ? { harness: used.harness } : {}), roleName: session?.id ? null : dispatch.roleName, auto, split: dispatch.split },
      run: { agent: dispatch.agent, prompt, freshPrompt, resume: session?.id || null, groqRouter: deps.routing?.router, contextWindow: used ? windowOf({ ...used, ...deps.routing?.getConfig().models[used.id] }, 0) || undefined : undefined, codexCommand: codexCommand?.name || null, codexCommandArgs: codexCommand?.args || [], attachments: safeAttachmentPaths(deps, message.attachments), model: used?.model, effort: used?.effort, permissionMode: permissionFor(deps.getModelSettings?.(), used, deps.getPermissionMode?.() || 'fullAccess'), planMode: Boolean(message.planMode), ...(message.singleAttempt ? { singleAttempt: true } : {}) },
    },
  };
}

const continueAfterCrash = () => vscode.workspace.getConfiguration('aiChatPanel').get('continueAfterCrash', true);
const CONNECTION_RETRY_IMMEDIATE_MS = [1500, 2500, 4000, 6000, 10000]; // 5 quick retries for brief drops
const CONNECTION_RETRY_POLL_MS = 5 * 60 * 1000; // then retry every 5 minutes overnight until back online
function formatRetryDelay(ms) {
  if (ms >= 60000) return `${Math.max(1, Math.round(ms / 60000))}m`;
  if (ms >= 1000) return `${Number((ms / 1000).toFixed(1))}s`;
  return `${Math.max(1, Math.round(ms))}ms`;
}

class ChatRun {
  static STAGE_NOTICE_MS: number;

  chat: ExtensionChat;
  deps: AnyRecord;
  hosts: Set<ChatWindowHost>;
  pendingDelta: { chatId: string; text: string } | null;
  deltaTimer: ReturnType<typeof setTimeout> | null;
  lastDeltaAt: number;
  activeAssistantMessage: ExtensionChatMessage | null;
  activeThought?: ExtensionChatMessage | null;
  activeToolName?: string | null;
  activeCtlToken?: string | null;
  activeCtlTokenSource?: 'clankerd' | 'local' | null;
  activeCtlTokenClient?: AnyRecord | null;
  _ctlEnvPromise?: Promise<void> | null;
  turnAgent: string | null;
  turn: AnyRecord | null;
  pending: Map<string, AnyRecord>;
  queue: AnyRecord[];
  queuePaused: boolean;
  queueOrder: string[];
  authHold: AnyRecord | null;
  connectionRetry: ConnectionRetryState | null;
  activeConnectionRetry: ActiveConnectionRetry | null;
  _resumingFromConnectionRetry: boolean;
  _acpPlanToolId?: string | null;
  starting: boolean;
  schedulingReset: number;
  planning: number;
  startVersion: number;
  subagentLog: AnyRecord[];
  subagentLogBytes: number;
  turnPostTurnMeta: AnyRecord | null;
  turnBounceDepth: number;
  turnModel?: AnyRecord | null;
  turnModelId: string | null;
  turnAccountId: string | null;
  turnAccountLabel: string | null;
  turnPeakConcurrentRuns: number;
  turnPlanMode?: boolean;
  turnPaidKeySpend?: AnyRecord | null;
  turnCombinedSources?: AnyRecord | null;
  turnDiffSummary?: AnyRecord | null;
  turnRepoTrusted?: boolean;
  turnUndo?: AnyRecord | null;
  runningPostTurnCheck: boolean;
  previewTracker: any;
  cadLiveTracker: any;
  streamEngine: any;
  afterCompact?: AnyRecord | null;
  autoNamingQueue?: boolean;
  awake?: any;
  claudeExtensions?: AnyRecord | null;
  contextBaseline?: AnyRecord | null;
  currentAgent?: string | null;
  disposed?: boolean;
  externalCodexTurn?: boolean | AnyRecord | null;
  interrupt?: () => void;
  limitNotice?: string | null;
  pendingCapDecision?: boolean;
  pendingPlanReview?: boolean;
  pendingShareIntent?: AnyRecord | null;
  pipeline?: AnyRecord | null;
  promptTitleAttempted?: Set<string>;
  remote?: { url: string | null; model?: AnyRecord } | null;
  routineObservers?: Set<any>;
  schedulerUnreadable?: boolean;
  startup?: AnyRecord | null;
  titlePending?: boolean | Set<string>;
  upstreamFailure?: AnyRecord | null;
  upstreamRetried?: boolean;
  usageTimer?: ReturnType<typeof setTimeout> | null;
  usageWait?: AnyRecord | null;
  _reattachDiskText?: string;
  _reattachReplayOffset?: number;
  _reattachReplaying?: boolean;
  _reattachReconciling?: boolean;
  _reattachedDaemon?: AnyRecord | null;
  _daemonQueueSyncTimer?: ReturnType<typeof setTimeout> | null;
  _daemonQueueReadyClient?: any;
  reattachPromise?: Promise<AnyRecord> | null;

  constructor(chat: ExtensionChat, deps: AnyRecord) {
    const repaired = repairImportedPrompts(chat);
    if (repaired) chat.taskState = taskState(chat.messages);
    const reply = chat.messages.findLast(message => message.role === 'assistant' || message.role === 'user');
    const interrupted = reply?.role === 'assistant' && reply.inProgress === true;
    const daemonSession = deps.activeDaemonSession || null;
    const skipRecovery = Boolean(daemonSession && interrupted);
    const recovered = skipRecovery ? false : recoverInterruptedChat(chat);
    if (recovered && interrupted && !reply.compact && continueAfterCrash()) {
      const modelId = reply.modelId || (reply.agent && chatModelFor(chat, reply.agent)?.id);
      if (modelId && modelId !== 'auto') {
        const id = crypto.randomUUID();
        const user = chat.messages.findLast(message => message.role === 'user');
        const queue = chat.turnQueue ||= {};
        queue.turns = [{ id, text: 'continue', modelId, attachments: [], restartRecovery: true,
          ...(user?.planMode ? { planMode: true } : {}), ...(user?.verify ? { verify: true } : {}) }, ...(queue.turns || [])];
        queue.order = [`turn:${id}`, ...(queue.order || [])];
      } else if (chat.turnQueue?.turns?.length) {
        chat.turnQueue.paused = true;
      }
    }
    if (recovered || repaired) chat = deps.chatStore.save(chat);
    // Codex's number is kept as recorded: its app-server reports each request's real context
    // size (thread/tokenUsage/updated: last.totalTokens). It used to be replaced on every load by
    // an estimate of the handoff briefing, which leaves out Codex's own turns, so a mostly-Codex
    // chat read ~1k tokens however long it ran.
    this.chat = chat;
    this.deps = deps; // { chatStore, workspaceDir, getModels, getPermissionMode, notify, notifyHistory, chatWindowManager }
    // Every window showing this chat (the sidebar's and any editor tabs). The run is the one source of truth;
    // a window only draws it, so they all stay in step. The last one is the window used most recently.
    this.hosts = new Set();
    this.pendingDelta = null; // reply text waiting to be sent, see postEvent()
    this.deltaTimer = null;
    this.lastDeltaAt = 0;
    this.activeAssistantMessage = null;
    this.turnAgent = null;
    this.turn = null; // the running turn's routing message, replayed when a window attaches
    this.pending = new Map(); // unanswered approval/question cards, replayed the same way
    this.queue = Array.isArray(chat.turnQueue?.turns) ? chat.turnQueue.turns.map((turn) => ({ ...turn, queued: true, editing: false, scheduling: false })) : [];
    this.queuePaused = chat.turnQueue?.paused === true;
    this.queueOrder = cleanQueueOrder(chat.turnQueue?.order);
    this.authHold = null; // { agent, bannerDismissed }: the queue waits for this CLI to be signed in
    this.connectionRetry = null; // { timer, phase, attempt, immediateUsed, immediateMax, pollCount, nextAt, delayMs, retryTurn, queuedId, resumeQueue, agent, kind, detail, startedAt }
    this.activeConnectionRetry = null; // carried across a retried turn so consecutive failures advance from immediate -> 5m poll
    this._resumingFromConnectionRetry = false;
    this.starting = false; // a queued message is being planned; its turn hasn't begun yet
    this.schedulingReset = 0; // a limit-reset Continue/reschedule is being persisted ahead of later prompts
    this.planning = 0;
    this.startVersion = 0;
    this.subagentLog = []; // this chat's subagent events, for the agents viewer (not saved to disk)
    this.subagentLogBytes = 0;
    this.turnPostTurnMeta = null;
    this.turnBounceDepth = 0;
    this.turnModelId = null;
    this.turnAccountId = null;
    this.turnAccountLabel = null;
    this.turnPeakConcurrentRuns = 1;
    this.runningPostTurnCheck = false;
    this.previewTracker = createPreviewTracker();
    this.cadLiveTracker = createCadLiveTracker();
    const liveCostPricer = (turn) => {
      const meter = deps.getCostMeter?.();
      return meter ? meter.turnCost(turn) : turnCost(turn);
    };
    this.streamEngine = makeStreamEngine({ cwd: deps.workspaceDir, attachmentsDir: deps.attachmentsDir || null, sessionDir: deps.sessionDir || null, chatId: chat.id, models: deps.getModels(), permissionMode: deps.getPermissionMode?.() || 'fullAccess', interactive: true, promptReactions: () => vscode.workspace.getConfiguration('aiChatPanel').get('promptReactions', true), wrapSpawn: deps.wrapSpawn || null, stopScope: deps.stopScope || null, costPricer: liveCostPricer });
    this.streamEngine.on('event', (event) => this.handleStreamEvent(event));
    this.streamEngine.on('turn_bases', ({ bases, startedAt }: AnyRecord = {}) => {
      if (bases?.size && this.activeAssistantMessage && !this.activeAssistantMessage.compact) {
        this.turnUndo = { bases: [...bases], startedAt: Number.isFinite(startedAt) ? startedAt : this.streamEngine.turnStartedAt };
      }
    });
    this.ensureCtlEnv();
    // The chat's API value so far (api-cost.js). Chats saved before it was kept, or before the last pricing fix, get theirs rebuilt from their replies.
    const ledgerVersion = getApiCostMod().LEDGER_VERSION;
    if (!Number.isFinite(this.chat.apiCostUsd) || this.chat.apiCostV !== ledgerVersion) {
      this.chat.apiCostUsd = chatTotal(this.chat, deps.getCostMeter?.()?.live?.prices);
      this.chat.apiCostV = ledgerVersion;
    }
  }

  /**
   * Reattaches this ChatRun to a live `clankerd` session (primary or draining) after an editor reload.
   * Preserves `inProgress: true`, deduplicates replayed deltas/tools against the disk checkpoint,
   * restores pending approvals, and falls back to normal crash recovery if attach fails.
   */
  reattachDaemonSession(daemonSession: AnyRecord) {
    if (!daemonSession?.daemon?.endpoint) return Promise.resolve({ attached: false, active: false });
    let reply = this.chat.messages.findLast((m) => m.role === 'assistant' && m.inProgress === true) || null;
    if (!reply) {
      const agent = daemonSession.session?.agent || 'claude';
      const modelId = daemonSession.session?.model || this.chat.modelId || null;
      const opt = modelOption(modelId);
      reply = {
        role: 'assistant',
        agent,
        ...(opt?.label ? { modelLabel: opt.label } : {}),
        ...(modelId ? { modelId } : {}),
        text: '',
        inProgress: true,
        hostPid: process.pid,
      };
      this.chat.messages.push(reply);
    } else {
      reply.hostPid = process.pid;
    }

    const agent = daemonSession.session?.agent || reply.agent || 'claude';
    const modelId = reply.modelId || daemonSession.session?.model || this.chat.modelId || null;
    const modelOpt = modelOption(modelId);

    this.activeAssistantMessage = reply;
    this.turnAgent = agent;
    this.turnModelId = modelId;
    this.turnModel = modelOpt?.model || daemonSession.session?.model || null;
    this.turn = {
      agent,
      modelId,
      modelLabel: reply.modelLabel || modelOpt?.label || agent,
      startedAt: Date.now(),
      reattached: true,
    };
    this._reattachDiskText = typeof reply.text === 'string' ? reply.text : '';
    this._reattachReplayOffset = 0;
    this._reattachReplaying = true;
    this._reattachReconciling = true;
    this._reattachedDaemon = daemonSession.daemon;

    this.reattachPromise = Promise.resolve()
      .then(() => {
        if (typeof this.streamEngine?.attachToExistingTurn !== 'function') {
          return { attached: false, active: false, activeQueueId: null };
        }
        return this.streamEngine.attachToExistingTurn({
          chatId: this.chat.id,
          daemonEndpoint: daemonSession.daemon.endpoint,
          daemonToken: daemonSession.daemon.token,
          replay: true,
        });
      })
      .then(async (res: AnyRecord) => {
        this._reattachReplaying = false;
        this._reattachDiskText = '';
        this._reattachReplayOffset = 0;

        let daemonQueueState: AnyRecord | null = null;
        const queueClient = this.daemonQueueClient();
        if (queueClient && typeof queueClient.getQueue === 'function') {
          try {
            daemonQueueState = await queueClient.getQueue(this.chat.id);
          } catch {
            daemonQueueState = null;
          }
        }
        const activeQueueId = (typeof res?.activeQueueId === 'string' && res.activeQueueId)
          || (typeof daemonSession.session?.activeQueueId === 'string' && daemonSession.session.activeQueueId)
          || null;
        this.reconcileDaemonQueueState(daemonQueueState, { activeQueueId });
        this._reattachReconciling = false;

        if (!res || !res.attached) {
          this._handleFailedReattach();
          return res;
        }
        if (!res.active && this.activeAssistantMessage?.inProgress) {
          this.handleStreamEvent({ type: 'turn_complete', agent: this.turnAgent || res.agent || 'claude' });
        } else if (!this.turn && this.queue.length && !this.queuePaused) {
          void this.drain();
        }
        this.deps.onActivityChanged?.();
        this.deps.notifyHistory?.();
        return res;
      })
      .catch((error) => {
        this._reattachReplaying = false;
        this._reattachReconciling = false;
        this._reattachDiskText = '';
        this._reattachReplayOffset = 0;
        log.warn('clankerd', `Could not reattach chat ${this.chat.id} to clankerd: ${error?.message || error}`);
        this._handleFailedReattach();
        return { attached: false, active: false };
      });
    return this.reattachPromise;
  }

  /**
   * Reconciles `this.queue` and `this.queuePaused` against `clankerd`'s authoritative queue state
   * after reattaching, removing any turns already dispatched or currently running on the daemon
   * and adopting `paused: true` if the daemon paused due to an error or `pauseBefore` barrier.
   */
  reconcileDaemonQueueState(queueState: AnyRecord | null, { activeQueueId = null }: { activeQueueId?: string | null } = {}) {
    const removedIds = new Set<string>();
    if (Array.isArray(queueState?.dispatchedIds)) {
      for (const id of queueState.dispatchedIds) {
        if (typeof id === 'string' && id) removedIds.add(id);
      }
    }
    if (typeof queueState?.activeQueueId === 'string' && queueState.activeQueueId) {
      removedIds.add(queueState.activeQueueId);
    }
    if (typeof activeQueueId === 'string' && activeQueueId) {
      removedIds.add(activeQueueId);
    }

    let changed = false;
    if (removedIds.size > 0) {
      const beforeQueueLen = this.queue.length;
      this.queue = this.queue.filter((item) => !(item && typeof item.id === 'string' && removedIds.has(item.id)));
      if (this.queue.length !== beforeQueueLen) changed = true;

      const beforeOrderLen = this.queueOrder.length;
      this.queueOrder = this.queueOrder.filter((key) => {
        const sep = key.indexOf(':');
        const id = sep >= 0 ? key.slice(sep + 1) : key;
        return !removedIds.has(id);
      });
      if (this.queueOrder.length !== beforeOrderLen) changed = true;
    }

    if (queueState && queueState.paused === true && !this.queuePaused) {
      this.queuePaused = true;
      changed = true;
    }

    if (changed) {
      this.chat.turnQueue = this.queueState();
      this.saveSoon();
      this.notifyQueueChanged();
    }
    return { changed, removedIds: [...removedIds], paused: this.queuePaused };
  }

  _handleFailedReattach() {
    if (this.disposed) return;
    const wasDraining = Boolean(this._reattachedDaemon?.draining);
    this._reattachedDaemon = null;
    this.activeAssistantMessage = null;
    this.turn = null;
    this.turnAgent = null;
    this.pending.clear();
    const recovered = recoverInterruptedChat(this.chat);
    if (recovered) this.save();
    this.deps.onActivityChanged?.();
    this.deps.notifyHistory?.();
    if (wasDraining) this.deps.onDaemonDrainChanged?.();
    if (this.queue.length) void this.drain();
    else if (!this.hosts.size) this.deps.chatWindowManager?.release?.(this);
  }

  // Background agents count as running after the turn ends: the orb stays on the chat while they work.
  get waitingQuestion() { return this.chat.messages.find(entry => entry.event?.deferred && entry.event.type === 'question_required' && !entry.event.settled)?.event; }
  get state() { return this.waitingQuestion ? 'waiting' : !this.turn ? (this.externalCodexTurn || this.streamEngine.hasBackgroundAgents ? 'running' : null) : this.pending.size ? 'waiting' : 'running'; }
  /** Once per chat: another chat is running in the same project folder, so say how to keep the two apart (WORKTREE-01). */
  suggestWorktree() {
    const chat = this.chat;
    if (chat.worktree || chat.worktreeHintShown || !this.deps.projects) return;
    const root = this.deps.projects.get(chat.projectId)?.root;
    if (!root || !fs.existsSync(path.join(root, '.git'))) return;
    const other = [...(this.deps.chatWindowManager?.runs.values() || [])].find((run) => run !== this && run.chat.projectId === chat.projectId && !run.chat.worktree && run.state === 'running');
    if (!other) return;
    chat.worktreeHintShown = true;
    this.post({ type: 'notice', text: `Another chat${other.chat.title ? ` ("${other.chat.title}")` : ''} is working in this project right now. Two chats editing the same folder can overwrite each other. Type /worktree new to give this chat its own copy on a separate branch.` });
  }
  requireProject() {
    if (!this.deps.projects) return;
    const context = this.deps.projects.context(this.chat.projectId, { worktree: this.chat.worktree });
    if (context.workspaceDir !== this.deps.workspaceDir) throw new Error('This project’s folder changed. Reopen the conversation to use its new location.');
  }
  /** The window to run a queued turn in: the one used most recently. */
  get host() { return [...this.hosts].at(-1) || null; }
  /** Sends to every window showing this chat (`except`: the one that already knows). */
  post(message: AnyRecord, { except }: { except?: ChatWindowHost | null } = {}) {
    if (this.pendingDelta && message !== this.pendingDelta) this.flushDelta(); // nothing overtakes text that is waiting to go out
    for (const host of this.hosts) {
      if (host !== except) host.panel.webview.postMessage(message);
      if (host.atlas && ATLAS_EVENT_TYPES.has(message.type)) {
        host.atlas.send(message.type, message.text || message.detail || [message.type.replaceAll('_', ' '), message.name].filter(Boolean).join(' · '));
      }
    }
  }
  /**
   * Reply text goes to the windows in batches: the page draws once per frame anyway, and every message is a trip through the
   * IDE's process boundary. The first chunk after a pause leaves at once; chunks that follow within DELTA_BATCH_MS join one message.
   * Anything else sent in between, a window attaching or replaying, flushes the batch first, so order and content never change.
   */
  postEvent(event) {
    const batchable = event.type === 'delta' && typeof event.text === 'string' && !event.block && !event.fallback;
    if (!batchable) { this.post(event); return; }
    const pending = this.pendingDelta;
    if (pending) {
      let same = true;
      let eventKeys = 0;
      for (const key in event) {
        if (!Object.prototype.hasOwnProperty.call(event, key)) continue;
        eventKeys++;
        if (key !== 'text' && pending[key] !== event[key]) { same = false; break; }
      }
      if (same) {
        let pendingKeys = 0;
        for (const key in pending) {
          if (Object.prototype.hasOwnProperty.call(pending, key)) pendingKeys++;
        }
        if (pendingKeys === eventKeys) { pending.text += event.text; return; }
      }
    }
    this.flushDelta();
    const now = Date.now();
    if (now - this.lastDeltaAt >= DELTA_BATCH_MS) { this.lastDeltaAt = now; this.post(event); return; }
    this.pendingDelta = { ...event };
    this.deltaTimer = setTimeout(() => this.flushDelta(), DELTA_BATCH_MS);
    this.deltaTimer.unref?.();
  }
  flushDelta() {
    clearTimeout(this.deltaTimer);
    this.deltaTimer = null;
    const pending = this.pendingDelta;
    if (!pending) return;
    this.pendingDelta = null;
    this.lastDeltaAt = Date.now();
    this.post(pending);
  }
  retitle() {
    for (const host of this.hosts) host.panel.title = titleFor(this.chat);
    void this.deps.codexThreadTitles?.sync(this.chat, this.deps.projects?.get(this.chat.projectId));
  }
  /** Marks `host` as the window in use (it moves to the end of the set). */
  focus(host) { this.flushDelta(); this.hosts.delete(host); this.hosts.add(host); }
  /** A turn one window started: the others repaint with your message and the empty reply, then follow the stream. */
  syncWindows(origin) { for (const host of this.hosts) if (host !== origin) host.replay(); }
  save(options?: AnyRecord) {
    this.chat = this.deps.chatStore.save(this.chat, options);
    this.retitle();
  }
  /** Non-blocking settled checkpoint for huge chats so queue clicks and turn starts never stall the host; small chats save synchronously. */
  saveSoon() {
    const settled = this.settledCount();
    if (this.chat.messages.length >= 500 && typeof this.deps.chatStore.checkpoint === 'function') {
      this.deps.chatStore.noteScheduleState?.(this.chat);
      this.deps.chatStore.checkpoint(this.chat, { settled, delay: 0 });
      this.retitle();
      return;
    }
    this.save({ settled });
  }
  /** The messages before the running turn's user message cannot change until it ends (an idle chat's never do); the store keeps their serialised form between checkpoints. */
  settledCount() {
    if (!this.activeAssistantMessage) return this.turn ? 0 : this.chat.messages.length;
    const at = this.chat.messages.lastIndexOf(this.activeAssistantMessage);
    return at > 0 ? at - 1 : 0;
  }

  /** Pushes the user message and the empty reply it streams into, then starts the agent. */
  begin({ agent, user, reply, routing, run, contextReset = null }) {
    // What the gauge may fall from without explanation: a real reading of this agent's resumed session.
    this.contextBaseline = run.resume && !reply.compact && !run.codexCommand && this.chat.context?.agent === agent && !this.chat.context.estimated ? this.chat.context.tokens || 0 : 0;
    if (agent === 'codex' && !run.codexCommand) {
      const { attachmentPrompt } = require('./lib/attachments.ts');
      user.codexInputHashes = [run.prompt, run.freshPrompt].filter(Boolean).map(prompt => inputHash(attachmentPrompt(prompt, run.attachments)));
    }
    this.turnAgent = agent;
    this.turnModel = run.model || null;
    this.upstreamFailure = null;
    this.upstreamRetried = false;
    let contextEstimate = null;
    // The saved window was reported by the model that ran last turn; another model of the same vendor may have a different one.
    if (this.chat.context?.limit && (this.chat.context.model || null) !== (run.model || null)) delete this.chat.context.limit;
    if (!run.codexCommand && !reply.compact) {
      const limit = run.contextWindow || contextLimitOf(agent, this.chat.context);
      const baseTokens = this.chat.context?.agent === agent && this.chat.context.tokens > 0 && this.chat.context.tokens <= limit
        ? this.chat.context.tokens
        : estimateTokens(buildCompactionHandoff(this.chat.messages, agent));
      const promptTokens = estimateTokens(run.prompt || user?.text || '');
      const startingTokens = Math.min(limit, baseTokens + (run.resume ? promptTokens : 0));
      contextEstimate = {
        agent,
        tokens: startingTokens,
        limit,
        estimated: !this.chat.context?.tokens || Boolean(this.chat.context?.estimated), // a real reading stays real, Codex's too
      };
      this.chat.context = contextEstimate;
    }
    const handoff = !reply.compact && !run.codexCommand && contextHandoff(this.chat.messages, reply);
    if (handoff) user.contextHandoff = handoff;
    if (agent === 'gemini' && !reply.compact) {
      const apiMod = require('./lib/gemini-api-keys.ts');
      const apiPool = this.deps.geminiApiKeys || apiMod.getCurrent();
      const effModel = run.model || this.deps.getModels?.()?.gemini || defaultModel('gemini')?.model;
      if (apiPool && apiMod.covers(effModel)) {
        const keyPlan = apiPool.plan(effModel, run.billing || {});
        if (!keyPlan?.blocked) {
          const nextRoute = keyPlan?.use
            ? { mode: 'api', keyId: keyPlan.id, hint: keyPlan.hint || '', label: keyPlan.label || '' }
            : { mode: 'subscription' };
          const prevRoute = this.chat.geminiBillingRoute || null;
          const reason = keyPlan?.use
            ? (run.billing?.keyId ? (prevRoute?.mode === 'api' ? 'Key cap reached' : 'Quota reached') : (keyPlan.subSignedOut ? 'CLI signed out' : keyPlan.switchNotice ? 'Quota reached' : 'API priority'))
            : (keyPlan?.fallbackNotice || run.billing?.skipApiKey ? 'API cap reached' : 'Usage reset');
          const billingSwitch = apiMod.describeBillingTransition(prevRoute, nextRoute, { reason });
          this.chat.geminiBillingRoute = nextRoute;
          if (billingSwitch) user.billingSwitch = billingSwitch;
        }
        run.billing = { ...(run.billing || {}), suppressNotice: true };
      }
    }
    this.chat.messages.push(user);
    reply.inProgress = true;
    reply.hostPid = process.pid;
    this.activeAssistantMessage = reply;
    this.chat.messages.push(reply);
    this.chat.lastRunAt = new Date().toISOString();
    this.saveSoon();
    if (!reply.compact) this.considerWorkContext(); // the category is predicted from the prompt as soon as it is sent
    if (!reply.compact && this.authHold && !this.authHold.bannerDismissed) {
      this.authHold.bannerDismissed = true;
      this.postAuthHold(null);
    }
    // Confirm local sends too: a replay during planning may have replaced their optimistic bubble.
    if (user.clientTurnId || user.scheduled || user.pipelineBuild || user.queued || user.contextHandoff || user.billingSwitch || user.autoSkill || user.questionAnswer) {
      for (const host of this.hosts) host.panel.webview.postMessage({ type: 'userMessage', clientTurnId: user.clientTurnId, text: user.text, at: user.at, scheduled: Boolean(user.scheduled), files: host.webviewFiles(user.attachments), contextHandoff: user.contextHandoff, ...(user.billingSwitch ? { billingSwitch: user.billingSwitch } : {}), ...(user.autoSkill ? { autoSkill: user.autoSkill } : {}), ...(user.questionAnswer ? { questionAnswer: user.questionAnswer } : {}) });
    }
    this.turn = { ...routing, startedAt: Date.now() };
    try {
      const providerAccounts = require('./lib/provider-accounts.ts');
      const acctId = providerAccounts.accountId(agent);
      const mgr = providerAccounts.getAccountManager(agent);
      const explicitLabel = providerAccounts.accountLabel(agent);
      const acctLabel = explicitLabel || (mgr && (mgr.list().length > 1 || mgr.defaultLabel !== 'Default') ? mgr.labelOf(acctId) : '');
      this.turnAccountId = acctId || 'default';
      this.turnAccountLabel = acctLabel || null;
    } catch {
      this.turnAccountId = 'default';
      this.turnAccountLabel = null;
    }
    this.turnPeakConcurrentRuns = 1;
    noteConcurrentAccountRuns(this.deps.chatWindowManager?.runs?.values() || [], this, { agent, accountId: this.turnAccountId });
    this.post({ type: 'routing', ...routing });
    if (contextReset && !reply.compact) this.recordContextReset(contextReset);
    if (contextEstimate) this.post(usageEventOf(contextEstimate));
    this.streamEngine.models = this.deps.getModels();
    this.streamEngine.permissionMode = this.deps.getPermissionMode?.() || 'fullAccess';
    this.streamEngine.turnBases = null; // set again by start(), unless the turn goes to a process that is already running
    // The name `claude --resume` lists the session under in a terminal (Codex gets the same name over thread/name/set).
    this.streamEngine.sessionName = codexThreadTitle(this.chat, this.deps.projects?.get(this.chat.projectId));
    this.streamEngine.knowledgeDirs = this.deps.knowledge?.dirsFor(this.chat.projectId) || [];
    // Ensure a scoped ChatRun-lifetime control-plane token is present before spawning warm or fresh CLI processes.
    void this.ensureCtlEnv();
    this.streamEngine.start(run);
    this.syncQueueToDaemon({ immediate: true });
    if (!reply.compact) this.deps.routing?.router.recordDestination?.(agent);
    // What "Undo turn" goes back to: the repos as this turn found them.
    const bases = this.streamEngine.turnBases;
    this.turnUndo = bases?.size && !reply.compact ? { bases: [...bases], startedAt: this.streamEngine.turnStartedAt } : null;
    this.deps.notifyHistory();
  }

  /** Resolves a live `clankerd` client that advertises `ctl >= 1`, if connected. */
  _resolveDaemonCtlClient() {
    const fromManager = this.deps.chatWindowManager?.getDaemonCtlClient?.();
    if (fromManager && fromManager.supportsService?.('ctl', 1) && typeof fromManager.ctlIssueToken === 'function') {
      return fromManager;
    }
    const fromEngine = this.streamEngine?._client;
    if (fromEngine && fromEngine.supportsService?.('ctl', 1) && typeof fromEngine.ctlIssueToken === 'function') {
      return fromEngine;
    }
    const active = getActiveServiceClient('ctl', 1);
    if (active && typeof active.ctlIssueToken === 'function') return active;
    return null;
  }

  /** Binds one scoped clanker-ctl token to this ChatRun (preferring `clankerd` `ctl >= 1` for reload survival, with local `CtlSocketServer` fallback). */
  ensureCtlEnv() {
    if (this.activeCtlToken && this.activeCtlTokenSource === 'clankerd') return Promise.resolve();
    const daemonClient = this._resolveDaemonCtlClient();
    const issueLocal = () => {
      if (this.activeCtlToken) return;
      const ctlServer = this.deps.chatWindowManager?.ctlServer;
      if (!ctlServer?.server) return;
      const issued = ctlServer.issueTurnToken({
        chatId: this.chat.id,
        projectId: this.chat.projectId || null,
        repoRoot: this.deps.projectRoot || this.deps.workspaceDir || null,
        workspaceDir: this.deps.workspaceDir || null,
        isWorker: Boolean(this.chat.routineRunId) && this.chat.routineRole !== 'supervisor',
      });
      this.activeCtlToken = issued.token;
      this.activeCtlTokenSource = 'local';
      this.activeCtlTokenClient = null;
      this.streamEngine.chatEnv = { ...(this.streamEngine.chatEnv || {}), ...issued.env };
    };

    if (!daemonClient) {
      issueLocal();
      return Promise.resolve();
    }

    if (this._ctlEnvPromise) return this._ctlEnvPromise;
    const pending = Promise.resolve()
      .then(async () => {
        const issued = await daemonClient.ctlIssueToken({
          chatId: this.chat.id,
          projectId: this.chat.projectId || null,
          repoRoot: this.deps.projectRoot || this.deps.workspaceDir || null,
          workspaceDir: this.deps.workspaceDir || null,
          isWorker: Boolean(this.chat.routineRunId) && this.chat.routineRole !== 'supervisor',
        });
        if (issued?.token) {
          if (this.activeCtlToken && this.activeCtlTokenSource === 'local') {
            this.deps.chatWindowManager?.ctlServer?.revokeTurnToken(this.activeCtlToken);
          }
          this.activeCtlToken = issued.token;
          this.activeCtlTokenSource = 'clankerd';
          this.activeCtlTokenClient = daemonClient;
          const env = issued.env && typeof issued.env === 'object'
            ? issued.env
            : {
                CLANKER_CTL_SOCKET: issued.socketPath,
                CLANKER_CTL_TOKEN: issued.token,
                ...(issued.mailboxDir ? { CLANKER_CTL_MAILBOX: issued.mailboxDir } : {}),
              };
          this.streamEngine.chatEnv = { ...(this.streamEngine.chatEnv || {}), ...env };
          return;
        }
        issueLocal();
      })
      .catch(() => {
        issueLocal();
      })
      .finally(() => {
        if (this._ctlEnvPromise === pending) this._ctlEnvPromise = null;
      });
    this._ctlEnvPromise = pending;
    return pending;
  }

  /** Revokes this ChatRun's scoped control-plane token (preserving daemon-issued tokens when detaching on VS Code reload). */
  revokeCtlEnv({ preserveDaemon = false }: { preserveDaemon?: boolean } = {}) {
    if (!this.activeCtlToken) return;
    const token = this.activeCtlToken;
    const source = this.activeCtlTokenSource || 'local';
    const client = this.activeCtlTokenClient;
    if (source === 'clankerd') {
      if (preserveDaemon) return;
      this.activeCtlToken = null;
      this.activeCtlTokenSource = null;
      this.activeCtlTokenClient = null;
      if (this.streamEngine?.chatEnv) {
        delete this.streamEngine.chatEnv.CLANKER_CTL_TOKEN;
        delete this.streamEngine.chatEnv.CLANKER_CTL_SOCKET;
        delete this.streamEngine.chatEnv.CLANKER_CTL_MAILBOX;
      }
      const daemonClient = (client && !client.dead && client.state !== 'closed' ? client : null)
        || this._resolveDaemonCtlClient();
      if (daemonClient && typeof daemonClient.ctlRevokeToken === 'function') {
        void Promise.resolve(daemonClient.ctlRevokeToken(token)).catch(() => {});
      }
      return;
    }
    this.activeCtlToken = null;
    this.activeCtlTokenSource = null;
    this.activeCtlTokenClient = null;
    this.deps.chatWindowManager?.ctlServer?.revokeTurnToken(token);
  }

  /** Turn end: notes on the reply which files the turn changed (nothing is kept when none), and tells the window. */
  recordUndo(reply) {
    const undo = this.turnUndo || (this.streamEngine.turnBases?.size && reply && !reply.compact
      ? { bases: [...this.streamEngine.turnBases], startedAt: this.streamEngine.turnStartedAt }
      : null);
    this.turnUndo = null;
    if (!undo || !reply || reply.compact) return 0;
    const summary = turnDiff.summarizeTurn(undo.bases, undo.startedAt, this.deps.workspaceDir);
    const count = summary.count;
    this.turnDiffSummary = count ? turnDiff.publicSummary(summary) : null; // posted with the undo offer
    if (count) reply.undo = { ...undo, count };
    if (this.chat.worktree) for (const host of this.hosts) host.pushWorktreeState(); // the chip's uncommitted-file count
    return count;
  }

  /**
   * /architect: one model plans, another builds. The plan turn ends here; its text goes to the editor model as the
   * next turn (queued ahead of anything you queued, drained by the turn-end below). Stop, or a turn without a plan, ends it.
   */
  continuePipeline(event, reply) {
    const pipeline = this.pipeline;
    if (!pipeline || !reply || reply.compact) return;
    this.pipeline = null;
    const plan = reply.text.trim();
    if (event.interrupted) return;
    if (!plan || /^(Claude|Gemini|Codex) error:/.test(plan)) { this.post({ type: 'notice', text: 'The architect turn ended without a plan, so nothing was built.' }); return; }
    this.post({ type: 'notice', text: `Plan ready. Handing it to ${modelOption(pipeline.editorModel)?.shortLabel || 'the editor model'}.` });
    const postTurnActive = Boolean(this.deps.postTurnStore && this.deps.postTurnStore.resolveForProject(this.chat.projectId || 'default', { legacyVerifyCommand: pipeline.verifyCommand }).mode !== 'off');
    this.queue.unshift({
      text: 'Build the plan above.',
      modelId: pipeline.editorModel,
      pipelineBuild: true,
      promptPrefix: buildInstruction(plan, pipeline.task),
      promptSuffix: pipeline.verify && !postTurnActive ? verifyInstruction(pipeline.verifyCommand) : undefined,
      attachments: [],
    });
  }

  // Restored runs can predate routing initialization; resolve the service from the manager.
  workContextService() { return (this.deps.chatWindowManager?.deps.routing || this.deps.routing)?.workContext; }

  /** A prompt was just sent (or a restored chat has no category yet): the rail re-reads what this chat is working on from the prompt, at once (lib/work-context.js; off unless the free-plan setting is on). */
  considerWorkContext({ initial = false } = {}) {
    if (initial && this.chat.messages.findLast(message => message.role === 'user')?.importedShare) return;
    this.workContextService()?.consider(this, { initial, project: this.chat.projectId || this.deps.workspaceDir, aliases: [this.deps.workspaceDir, this.deps.projects?.get(this.chat.projectId)?.name] });
  }

  /** A provider has finished its turn, so its native title gets the first chance. */
  async adoptAgentTitle(agent) {
    const mode = chatNameSource();
    if (this.chat.title || this.chat.customTitle || this.titlePending || mode === 'local') return;
    const sessionId = this.chat.sessions?.[agent]?.id;
    const prompt = this.chat.messages.find(message => message.role === 'user' && !message.compact && !message.background && message.text?.trim())?.text;
    if ((!sessionId || !hasAgentTitles(agent)) && (mode !== 'groq' || !prompt)) return;
    const stillUnnamed = () => !this.chat.title && !this.chat.customTitle && chatNameSource() !== 'local'
      && this.deps.chatWindowManager.runs.get(this.chat.id) === this;
    this.titlePending = true;
    try {
      let title = '';
      if (sessionId && hasAgentTitles(agent)) {
        title = await readAgentTitle(agent, sessionId);
        if (!title && stillUnnamed()) {
          await new Promise(resolve => setTimeout(resolve, this.deps.agentTitleRetryMs ?? 2000));
          if (stillUnnamed()) title = await readAgentTitle(agent, sessionId);
        }
      }
      if (!title && prompt && stillUnnamed() && mode === 'groq' && chatNameSource() === 'groq') {
        const [, { generateTopicTitle }] = await loadVoiceRouterModules();
        if (stillUnnamed() && chatNameSource() === 'groq') title = await generateTopicTitle(promptTextForTitle(prompt), { groqOnly: true });
        if (chatNameSource() !== 'groq') return;
      }
      if (title && stillUnnamed()) {
        this.chat.title = title;
        this.save();
        this.deps.notifyHistory();
      }
    } catch (error) { log.warn('title', 'Chat title fallback failed:', error?.message || error); }
    finally {
      this.titlePending = false;
      this.deps.chatWindowManager.release(this);
    }
  }

  /**
   * /remote-control: this chat's Claude session, live in the Claude app (Code). One headless
   * Claude process (lib/stream-engine.js live mode) resumes the chat's session and opens
   * Remote Control; the panel and the phone then drive that same process: steps, approvals
   * and replies show on both, and a prompt typed on the phone runs here as its own turn.
   * Sending /remote-control again closes it; later turns go back to one process each.
   */
  async toggleRemote() {
    const notice = (text) => this.post({ type: 'notice', text });
    if (this.remote) {
      await this.streamEngine.disableRemote();
      this.remote = null;
      this.post({ type: 'remoteState', on: false });
      notice('Remote Control is off. This chat runs in the panel only again.');
      this.deps.notifyHistory();
      return;
    }
    const name = String(this.chat.title || this.chat.messages?.find((entry) => entry.role === 'user')?.text || 'Clanker').replace(/\s+/g, ' ').slice(0, 60);
    const used = modelOption(this.chat.modelId)?.agent === 'claude' ? modelOption(this.chat.modelId) : defaultModel('claude');
    try {
      notice('Starting Remote Control…');
      const bridge = await this.streamEngine.enableRemote({ name, model: used?.model, effort: used?.effort, resume: this.chat.sessions?.claude?.id || null });
      this.remote = { url: bridge.session_url || null, model: used };
      this.post({ type: 'remoteState', on: true, url: this.remote.url });
      notice(`Remote Control is on: open the Claude app › Code › "${name}". Steps, approvals and replies show there live, and what you type on the phone runs here.${this.remote.url ? ` ${this.remote.url}` : ''}`);
      this.deps.notifyHistory();
    } catch (error) {
      this.remote = null;
      notice(`Remote Control didn't start: ${error.message}`);
    }
  }

  /** A prompt typed in the Claude app: shown and saved like any turn, run by the live process that received it. */
  beginRemoteTurn(text, background = false) {
    this.turnAgent = 'claude';
    const label = this.remote?.model?.label || this.chat.messages.findLast((message) => message.role === 'assistant' && message.agent === 'claude')?.modelLabel;
    // background: Claude started on its own (a background agent finished); nobody typed `text`.
    const user = { role: 'user', text, at: new Date().toISOString(), agent: 'claude', remote: true, ...(background ? { background: true } : {}) };
    const reply = { role: 'assistant', text: '', agent: 'claude', modelLabel: label, inProgress: true, hostPid: process.pid };
    this.chat.messages.push(user, reply);
    this.activeAssistantMessage = reply;
    this.chat.lastRunAt = new Date().toISOString();
    this.saveSoon();
    this.considerWorkContext();
    this.turn = { agentId: 'claude', modelLabel: label, startedAt: Date.now(), remote: true };
    this.post({ type: 'userMessage', text, at: user.at, background });
    this.post({ type: 'routing', agentId: 'claude', modelLabel: label });
    this.deps.notifyHistory();
  }

  /** The extension owns the queue; closing or switching a webview never stops it. */
  queueState() { return { turns: this.queue.filter((next) => next.queued), paused: this.queuePaused, ...(this.queueOrder.length ? { order: this.queueOrder } : {}) }; }
  _rawDaemonClient() {
    const engine = this.streamEngine;
    if (!engine) return null;
    const client = typeof engine.getDaemonClient === 'function'
      ? engine.getDaemonClient()
      : (engine._transport === 'daemon' && engine._client && !engine._client.dead ? engine._client : null);
    return client && !client.dead ? client : null;
  }
  daemonQueueClient() {
    const client = this._rawDaemonClient();
    if (!client) return null;
    if (typeof client.supportsService === 'function' && client.supportsService('queue', 1)) {
      return client;
    }
    return null;
  }
  resolveDaemonQueueTurnDispatch(turn: AnyRecord, attachmentPaths: string[]) {
    if (!turn || turn.routineSpec || turn.pipeline) return null;
    const DAEMON_NATIVE_AGENTS = new Set(['claude', 'codex', 'copilot', 'gemini', 'grok']);
    const rawTurnModelId = typeof turn.modelId === 'string' ? turn.modelId.trim() : '';
    if (rawTurnModelId === 'auto') return null;

    let candidateModelId: string | null = rawTurnModelId || null;
    if (!candidateModelId) {
      const chatModelId = typeof this.chat.modelId === 'string' ? this.chat.modelId.trim() : '';
      if (chatModelId === 'auto') return null;
      if (chatModelId) candidateModelId = chatModelId;
    }

    let resolved: {
      agent: string;
      model: string | null;
      effort?: string | null;
      option?: AnyRecord | null;
      acpCommand?: string | null;
      acpCommandArgs?: string[];
    } | null = null;

    if (candidateModelId) {
      const opt = modelOption(candidateModelId) || resolveModel(candidateModelId);
      if (opt && opt.agent) {
        if (opt.isAcp) {
          if (this.streamEngine?.daemonHandlesAcpCapabilities && typeof opt.acpCommand === 'string' && opt.acpCommand.trim()) {
            const acpAgent = opt.agent.startsWith('acp:') ? opt.agent : `acp:${opt.agent}`;
            resolved = {
              agent: acpAgent,
              model: opt.model || null,
              effort: opt.effort || null,
              option: opt,
              acpCommand: opt.acpCommand.trim(),
              acpCommandArgs: Array.isArray(opt.acpArgs) ? [...opt.acpArgs] : [],
            };
          } else {
            return null;
          }
        } else if (DAEMON_NATIVE_AGENTS.has(opt.agent)) {
          resolved = {
            agent: opt.agent,
            model: opt.model || null,
            effort: opt.effort || null,
            option: opt,
          };
        } else {
          return null;
        }
      } else {
        const colonIdx = candidateModelId.indexOf(':');
        if (colonIdx > 0) {
          const prefix = candidateModelId.slice(0, colonIdx).trim();
          const rest = candidateModelId.slice(colonIdx + 1).trim();
          if (DAEMON_NATIVE_AGENTS.has(prefix) && rest) {
            resolved = { agent: prefix, model: rest, option: null };
          } else if (prefix === 'acp' && rest && this.streamEngine?.daemonHandlesAcpCapabilities) {
            const spec = this.streamEngine?.acpAgents?.[rest];
            if (spec && typeof spec === 'object' && typeof spec.command === 'string' && spec.command.trim()) {
              resolved = {
                agent: candidateModelId,
                model: typeof spec.model === 'string' && spec.model ? spec.model : null,
                option: null,
                acpCommand: spec.command.trim(),
                acpCommandArgs: Array.isArray(spec.args) ? [...spec.args] : [],
              };
            } else {
              return null;
            }
          } else {
            return null;
          }
        } else {
          return null;
        }
      }
    } else {
      const fallbackAgent = this.turnAgent
        || this.chat.messages.findLast((m) => m.role === 'assistant' && m.agent)?.agent
        || null;
      if (fallbackAgent && DAEMON_NATIVE_AGENTS.has(fallbackAgent)) {
        const fallbackOpt = chatModelFor(this.chat, fallbackAgent) || defaultModel(fallbackAgent);
        const fallbackModel = (typeof this.turnModel === 'string' && this.turnModel)
          || fallbackOpt?.model
          || null;
        resolved = {
          agent: fallbackAgent,
          model: fallbackModel,
          effort: fallbackOpt?.effort || null,
          option: fallbackOpt || null,
        };
      } else {
        return null;
      }
    }

    if (!resolved) return null;
    const cwd = this.streamEngine?.cwd || this.deps.workspaceDir || process.cwd();
    const rawRoots = Array.isArray(this.streamEngine?.workspaceRoots) && this.streamEngine.workspaceRoots.length > 0
      ? this.streamEngine.workspaceRoots
      : (cwd ? [cwd] : []);
    const workspaceRoots = rawRoots.filter((r): r is string => typeof r === 'string' && r.length > 0);
    const basePermission = this.deps.getPermissionMode?.() || this.streamEngine?.permissionMode || 'fullAccess';
    const permissionMode = permissionFor(this.deps.getModelSettings?.(), resolved.option || null, basePermission)
      || (typeof this.streamEngine?.effectivePermissionMode === 'function'
        ? this.streamEngine.effectivePermissionMode(resolved.agent)
        : basePermission);
    const env: Record<string, string> = {};
    if (this.streamEngine?.chatEnv && typeof this.streamEngine.chatEnv === 'object') {
      for (const [k, v] of Object.entries(this.streamEngine.chatEnv)) {
        if (typeof v === 'string') env[k] = v;
      }
    }
    const resume = this.chat.sessions?.[resolved.agent]?.id || null;
    return {
      agent: resolved.agent,
      model: resolved.model || null,
      ...(resolved.effort ? { effort: resolved.effort } : {}),
      prompt: String(turn.text || ''),
      cwd,
      workspaceRoots,
      permissionMode,
      planMode: Boolean(turn.planMode),
      env,
      attachments: attachmentPaths,
      inheritSessionId: true,
      resume,
      ...(resolved.acpCommand ? { acpCommand: resolved.acpCommand } : {}),
      ...(resolved.acpCommandArgs?.length ? { acpCommandArgs: resolved.acpCommandArgs } : {}),
    };
  }
  buildDaemonQueuePayload() {
    const queuedTurns = this.queue.filter((next) => next && next.queued && typeof next.id === 'string' && next.id);
    const order = this.queueOrder.length
      ? [...this.queueOrder]
      : queuedTurns.map((t) => `turn:${t.id}`);
    const turns = queuedTurns.map((turn) => {
      const rawAttachments = Array.isArray(turn.attachments) ? turn.attachments : [];
      const attachmentPaths = rawAttachments
        .map((att) => {
          if (typeof att === 'string') return att;
          if (att && typeof att === 'object') {
            if (typeof att.path === 'string' && att.path) return att.path;
            if (typeof att.absolutePath === 'string' && att.absolutePath) return att.absolutePath;
            if (typeof att.filePath === 'string' && att.filePath) return att.filePath;
          }
          return null;
        })
        .filter((p): p is string => typeof p === 'string' && p.length > 0);
      const dispatch = this.resolveDaemonQueueTurnDispatch(turn, attachmentPaths);
      return {
        id: String(turn.id),
        text: String(turn.text || ''),
        modelId: typeof turn.modelId === 'string' ? turn.modelId : null,
        pauseBefore: Boolean(turn.pauseBefore || !dispatch),
        priority: Boolean(turn.priority),
        editing: Boolean(turn.editing),
        attachments: rawAttachments,
        dispatch,
      };
    });
    return {
      chatId: this.chat.id,
      sessionDir: this.deps.sessionDir || this.streamEngine?.sessionDir || null,
      paused: Boolean(this.queuePaused),
      order,
      turns,
    };
  }
  clearDaemonQueueSyncTimer() {
    if (this._daemonQueueSyncTimer) {
      clearTimeout(this._daemonQueueSyncTimer);
      this._daemonQueueSyncTimer = null;
    }
  }
  syncQueueToDaemon({ immediate = false, allowWhenDisposed = false }: { immediate?: boolean; allowWhenDisposed?: boolean } = {}) {
    if (this.disposed && !allowWhenDisposed) return null;
    const client = this.daemonQueueClient();
    if (!client) {
      const raw = this._rawDaemonClient();
      if (raw && !raw.isReady && !raw.dead && typeof raw.once === 'function' && this._daemonQueueReadyClient !== raw) {
        this._daemonQueueReadyClient = raw;
        raw.once('ready', () => {
          if (this._daemonQueueReadyClient === raw) this._daemonQueueReadyClient = null;
          if (!this.disposed) void this.syncQueueToDaemon({ immediate: true });
        });
      }
      return null;
    }
    if (typeof client.syncQueue !== 'function') return null;

    const flush = () => {
      this._daemonQueueSyncTimer = null;
      if (this.disposed && !allowWhenDisposed) return Promise.resolve(null);
      const activeClient = this.daemonQueueClient();
      if (!activeClient || typeof activeClient.syncQueue !== 'function') return Promise.resolve(null);
      try {
        const payload = this.buildDaemonQueuePayload();
        return Promise.resolve(activeClient.syncQueue(payload)).catch(() => null);
      } catch {
        return Promise.resolve(null);
      }
    };

    if (immediate) {
      this.clearDaemonQueueSyncTimer();
      return flush();
    }

    this.clearDaemonQueueSyncTimer();
    this._daemonQueueSyncTimer = setTimeout(() => {
      void flush();
    }, 50);
    this._daemonQueueSyncTimer.unref?.();
    return null;
  }
  clearDaemonQueue() {
    this.clearDaemonQueueSyncTimer();
    const client = this.daemonQueueClient();
    if (!client || typeof client.clearQueue !== 'function') return Promise.resolve(false);
    try {
      return Promise.resolve(client.clearQueue(this.chat.id)).catch(() => false);
    } catch {
      return Promise.resolve(false);
    }
  }
  /** The strip shows queued turns and scheduled prompts as one list; this is the order the user dragged it into ("turn:<id>" / "scheduled:<id>"). */
  setQueueOrder(order) {
    this.queueOrder = cleanQueueOrder(order);
    this.startVersion++;
    this.queueChanged();
    void this.drain();
  }
  queueChanged({ immediateDaemonSync = false }: { immediateDaemonSync?: boolean } = {}) {
    this.chat.turnQueue = this.queueState();
    this.saveSoon();
    this.notifyQueueChanged();
    this.syncQueueToDaemon({ immediate: immediateDaemonSync });
  }
  notifyQueueChanged() {
    this.syncAwake();
    for (const host of this.hosts) host.postTurnQueue();
    this.deps.notifyHistory();
  }
  syncAwake() {
    const runnableQueue = this.queue.length > 0 && (!this.queuePaused || this.queue[0]?.priority === true);
    const needed = !this.disposed && Boolean(this.turn || this.starting || runnableQueue || this.streamEngine.hasBackgroundAgents || this.connectionRetry);
    if (needed && !this.awake && this.deps.keepAwake) this.awake = this.deps.keepAwake({ reason: `Chat run ${String(this.chat.id || '').slice(0, 8)}` });
    else if (!needed && this.awake) { this.awake.release(); this.awake = null; }
  }
  connectionRetryConfig() {
    const custom = this.deps.connectionRetrySchedule;
    return {
      immediateMs: Array.isArray(custom?.immediateMs) ? custom.immediateMs : CONNECTION_RETRY_IMMEDIATE_MS,
      pollMs: Number.isFinite(custom?.pollMs) && custom.pollMs > 0 ? custom.pollMs : CONNECTION_RETRY_POLL_MS,
    };
  }
  connectionRetryPayload(state = this.connectionRetry) {
    if (!state) return { type: 'connectionRetryState', chatId: this.chat.id, active: false };
    return {
      type: 'connectionRetryState',
      chatId: this.chat.id,
      active: true,
      phase: state.phase,
      attempt: state.attempt,
      immediateUsed: state.immediateUsed,
      immediateMax: state.immediateMax,
      pollCount: state.pollCount,
      nextAt: state.nextAt,
      delayMs: state.delayMs,
      agent: state.agent,
      kind: state.kind,
      detail: state.detail,
      startedAt: state.startedAt,
    };
  }
  clearConnectionRetry({ reason = 'cleared', silent = false } = {}) {
    const had = Boolean(this.connectionRetry || this.activeConnectionRetry);
    if (this.connectionRetry?.timer) clearTimeout(this.connectionRetry.timer);
    this.connectionRetry = null;
    this.activeConnectionRetry = null;
    if (had) {
      this.syncAwake();
      if (!silent) this.post({ type: 'connectionRetryState', chatId: this.chat.id, active: false, reason });
    }
  }
  scheduleConnectionRetry({ retryTurn = null, queuedId = null, agent = '', kind = 'upstream', detail = '', immediateUsed = 0, pollCount = 0, resumeQueue = false, startedAt = null }: AnyRecord = {}) {
    if (this.disposed || (!queuedId && !String(retryTurn?.text || '').trim())) return null;
    const prevStartedAt = startedAt || this.connectionRetry?.startedAt || Date.now();
    if (this.connectionRetry?.timer) clearTimeout(this.connectionRetry.timer);
    const { immediateMs, pollMs } = this.connectionRetryConfig();
    const isImmediate = immediateUsed < immediateMs.length;
    const delayMs = isImmediate ? immediateMs[immediateUsed] : pollMs;
    const phase = isImmediate ? 'immediate' : 'poll';
    const nextImmediateUsed = isImmediate ? immediateUsed + 1 : immediateMs.length;
    const nextPollCount = isImmediate ? 0 : pollCount + 1;
    const state = {
      timer: null,
      phase,
      attempt: isImmediate ? immediateUsed + 1 : nextPollCount,
      immediateUsed: nextImmediateUsed,
      immediateMax: immediateMs.length,
      pollCount: nextPollCount,
      delayMs,
      nextAt: Date.now() + delayMs,
      retryTurn: retryTurn ? { ...retryTurn, attachments: Array.isArray(retryTurn.attachments) ? [...retryTurn.attachments] : [] } : null,
      queuedId,
      resumeQueue: Boolean(resumeQueue),
      agent,
      kind,
      detail: String(detail || '').trim().slice(0, 400),
      startedAt: prevStartedAt,
    };
    state.timer = setTimeout(() => { void this.runConnectionRetry(); }, delayMs);
    state.timer.unref?.();
    this.connectionRetry = state;
    this.syncAwake();
    this.post(this.connectionRetryPayload(state));
    return state;
  }
  async retryConnectionNow() {
    if (!this.connectionRetry) return false;
    return this.runConnectionRetry({ manual: true });
  }
  async runConnectionRetry({ manual = false } = {}) {
    const state = this.connectionRetry;
    if (!state || this.disposed || this.turn || this.starting) return false;
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
    if (!manual && this.deps.checkOnline) {
      const net = await this.deps.checkOnline({ timeoutMs: 1200 }).catch(() => ({ online: false }));
      if (this.disposed || this.connectionRetry !== state) return false;
      if (!net?.online) {
        this.scheduleConnectionRetry({
          retryTurn: state.retryTurn,
          queuedId: state.queuedId,
          agent: state.agent,
          kind: 'offline',
          detail: state.detail || 'No Wi-Fi or internet connection detected.',
          immediateUsed: state.immediateUsed,
          pollCount: state.pollCount,
          resumeQueue: state.resumeQueue,
          startedAt: state.startedAt,
        });
        return false;
      }
    }
    this.connectionRetry = null;
    this.activeConnectionRetry = {
      phase: state.phase,
      immediateUsed: state.immediateUsed,
      pollCount: state.pollCount,
      resumeQueue: state.resumeQueue,
      startedAt: state.startedAt,
      agent: state.agent,
    };
    this.post({ type: 'connectionRetryState', chatId: this.chat.id, active: false, reason: 'retrying' });
    this.syncAwake();
    try {
      if (state.queuedId && this.queue.some((q) => q.id === state.queuedId)) {
        this._resumingFromConnectionRetry = true;
        try { this.pauseQueue(false); } finally { this._resumingFromConnectionRetry = false; }
        return true;
      }
      if (!state.retryTurn?.text?.trim()) { this.activeConnectionRetry = null; return false; }
      const started = await this.startTurn({
        ...state.retryTurn,
        fromConnectionRetry: true,
        singleAttempt: state.phase === 'poll',
        retry: true,
      });
      if (started === false && !this.connectionRetry && !this.turn && !this.starting) {
        this.activeConnectionRetry = null;
      }
      return Boolean(started);
    } catch (error) {
      log.warn('queue', 'Connection auto-retry failed to launch:', error?.message || error);
      this.activeConnectionRetry = null;
      this.scheduleConnectionRetry({
        retryTurn: state.retryTurn,
        queuedId: state.queuedId,
        agent: state.agent,
        kind: state.kind,
        detail: error?.message || state.detail,
        immediateUsed: state.immediateUsed,
        pollCount: state.pollCount,
        resumeQueue: state.resumeQueue,
        startedAt: state.startedAt,
      });
      return false;
    }
  }
  pauseQueue(paused) {
    this.queuePaused = Boolean(paused);
    if (!this.queuePaused && this.usageWait) { clearTimeout(this.usageTimer); this.usageWait = null; } // Resume tries again now
    if (!this.queuePaused && !this._resumingFromConnectionRetry && this.connectionRetry) this.clearConnectionRetry({ reason: 'resumed' });
    this.queueChanged({ immediateDaemonSync: true });
    if (!this.queuePaused) {
      void this.drain();
      this.deps.onQueueResumed?.(this.chat.id);
    }
  }
  /** Arms or clears a one-shot pause barrier right before a specific queued prompt fires. */
  setQueuedPauseBefore(id, pauseBefore) {
    const turn = this.queue.find((next) => next.queued && next.id === id);
    if (!turn) return false;
    if (pauseBefore) turn.pauseBefore = true;
    else delete turn.pauseBefore;
    this.queueChanged();
    if (!turn.pauseBefore && !this.queuePaused) void this.drain();
    return true;
  }
  stop() {
    this.startVersion++; // Stop also cancels an Auto decision still in flight.
    this.clearConnectionRetry({ reason: 'stopped' });
    if (this.externalCodexTurn && !this.turn) {
      if (this.queue.length) this.pauseQueue(true);
      for (const host of this.hosts) host.replay({ synced: true });
      this.post({ type: 'notice', text: 'This turn is running in ChatGPT. Stop it there; Clanker will pick up the change automatically.' });
      return;
    }
    // Stop is an explicit emergency stop; don't launch follow-ups behind it.
    if (this.queue.length) this.pauseQueue(true);
    this.afterCompact = null;
    this.streamEngine.interrupt();
  }
  removeQueuedTurn(id) {
    const index = this.queue.findIndex((next) => next.queued && next.id === id);
    if (index < 0) return null;
    const [turn] = this.queue.splice(index, 1);
    this.queueChanged();
    return turn;
  }
  /** Restores a previously deleted queued prompt at its exact original slot (Ctrl+Z undo). */
  restoreQueuedTurn({ turn, index, order }: AnyRecord = {}) {
    if (!turn?.id || typeof turn.text !== 'string') return false;
    const id = String(turn.id);
    if (this.queue.some((next) => next.queued && next.id === id)) return false;
    const restored = {
      id,
      text: turn.text,
      promptTitle: cleanPromptTitle(turn.promptTitle),
      ...(turn.promptTitleStale ? { promptTitleStale: true } : {}),
      modelId: turn.modelId,
      attachments: safeAttachmentPaths(this.deps, turn.attachments),
      verify: Boolean(turn.verify),
      pipeline: Boolean(turn.pipeline),
      planMode: Boolean(turn.planMode),
      ...(turn.pauseBefore ? { pauseBefore: true } : {}),
      ...(turn.combined?.sources?.length ? { combined: turn.combined } : {}),
      queued: true,
    };
    const queuedIndices = [];
    for (let i = 0; i < this.queue.length; i++) if (this.queue[i].queued) queuedIndices.push(i);
    const clamped = Math.max(0, Math.min(Number.isInteger(index) ? index : queuedIndices.length, queuedIndices.length));
    const insertAt = clamped < queuedIndices.length ? queuedIndices[clamped] : this.queue.length;
    this.queue.splice(insertAt, 0, restored);
    if (Array.isArray(order) && order.length) {
      this.queueOrder = cleanQueueOrder(order);
    }
    this.queueChanged();
    if (!restored.promptTitle || restored.promptTitleStale) void this.autoNameQueuedTurns();
    void this.drain();
    return true;
  }
  queueBatchRevision() {
    return crypto.createHash('sha256').update(JSON.stringify([this.queue.filter(turn => turn.queued), this.queueOrder])).digest('hex');
  }
  /** Atomically replaces one or more groups of queued turns with combined turns (preserving provenance for Split/Undo). */
  replaceQueuedTurns({ groups = [], by = 'manual' } = {}) {
    if (!Array.isArray(groups) || !groups.length) return { ok: false, error: 'Nothing selected to combine.' };
    const beforeTurns = this.queue.filter((t) => t.queued).map((t) => ({ ...t, attachments: [...(t.attachments || [])] }));
    const beforeOrder = [...this.queueOrder];
    const allSourceIds = new Set();
    for (const group of groups) {
      const ids = Array.isArray(group?.sourceIds) ? group.sourceIds.map(String) : [];
      if (ids.length < 2) return { ok: false, error: 'Each combined group needs at least 2 prompts.' };
      const members = [];
      for (const id of ids) {
        if (allSourceIds.has(id)) return { ok: false, error: 'A prompt cannot belong to more than one group.' };
        const live = this.queue.find((t) => t.queued && t.id === id);
        if (!live) return { ok: false, error: 'One or more prompts already started or were removed — review again.' };
        members.push(live);
        allSourceIds.add(id);
      }
      const check = queueCompress.checkCombineCompatibility(members);
      if (!check.ok) return { ok: false, error: check.reason };
    }

    this.startVersion++;
    const createdIds = [];
    const replacementByFirstId = new Map();
    const removedIds = new Set();

    for (const group of groups) {
      const members = group.sourceIds.map((id) => this.queue.find((t) => t.queued && t.id === String(id)));
      const first = members[0];
      const newId = crypto.randomUUID();
      const attachments = safeAttachmentPaths(this.deps, group.attachments || members.flatMap((m) => m.attachments || []));
      const uniqueAtt = [...new Set(attachments)];
      // One source per member, in order, so Split undoes exactly this combine. A member that was itself combined keeps its
      // own originals nested inside, and splitting it later restores them in turn.
      const sources = members.map((m) => ({
        id: String(m.id),
        text: String(m.text || ''),
        promptTitle: cleanPromptTitle(m.promptTitle),
        modelId: m.modelId,
        attachments: [...(m.attachments || [])],
        verify: Boolean(m.verify),
        pipeline: Boolean(m.pipeline),
        planMode: Boolean(m.planMode),
        ...(m.combined?.sources?.length ? { combined: m.combined } : {}),
      }));
      const combinedTurn = {
        id: newId,
        text: String(group.text || '').trim() || queueCompress.buildCombinedPrompt(members, { title: group.title }).text,
        modelId: first.modelId,
        attachments: uniqueAtt,
        verify: Boolean(first.verify),
        pipeline: Boolean(first.pipeline),
        planMode: Boolean(first.planMode),
        queued: true,
        combined: {
          sources,
          title: typeof group.title === 'string' ? group.title.trim().slice(0, 80) : '',
          by: by === 'auto' ? 'auto' : 'manual',
          createdAt: new Date().toISOString(),
        },
      };
      replacementByFirstId.set(first.id, combinedTurn);
      createdIds.push(newId);
      for (const m of members.slice(1)) removedIds.add(m.id);
    }

    this.queue = this.queue.flatMap((entry) => {
      if (!entry.queued) return [entry];
      if (replacementByFirstId.has(entry.id)) return [replacementByFirstId.get(entry.id)];
      if (removedIds.has(entry.id)) return [];
      return [entry];
    });
    if (this.queueOrder.length) {
      this.queueOrder = cleanQueueOrder(this.queueOrder.flatMap((key) => {
        if (!key.startsWith('turn:')) return [key];
        const id = key.slice(5);
        if (replacementByFirstId.has(id)) return [`turn:${replacementByFirstId.get(id).id}`];
        if (removedIds.has(id)) return [];
        return [key];
      }));
    }
    this.queueChanged();
    void this.drain();
    return {
      ok: true,
      beforeCount: beforeTurns.length,
      afterCount: this.queue.filter((t) => t.queued).length,
      beforeTurns,
      beforeOrder,
      afterIds: createdIds,
      afterRevision: this.queueBatchRevision(),
    };
  }
  /** Splits a combined queued prompt back into its exact original prompts at the same queue slot. */
  splitCombinedTurn(id) {
    const idx = this.queue.findIndex((t) => t.queued && t.id === String(id));
    if (idx < 0) return { ok: false, error: 'Combined prompt is no longer in the queue.' };
    const target = this.queue[idx];
    const sources = Array.isArray(target.combined?.sources) ? target.combined.sources : [];
    if (!sources.length) return { ok: false, error: 'This prompt has no saved originals to split.' };
    this.startVersion++;
    const existingIds = new Set(this.queue.map((t) => t.id));
    const restored = sources.map((src) => ({
      id: existingIds.has(src.id) ? crypto.randomUUID() : String(src.id),
      text: String(src.text || ''),
      promptTitle: cleanPromptTitle(src.promptTitle),
      modelId: src.modelId || target.modelId,
      attachments: safeAttachmentPaths(this.deps, src.attachments),
      verify: Boolean(src.verify),
      pipeline: Boolean(src.pipeline),
      planMode: Boolean(src.planMode),
      ...(src.combined?.sources?.length ? { combined: src.combined } : {}),
      queued: true,
    }));
    this.queue.splice(idx, 1, ...restored);
    if (this.queueOrder.length) {
      const targetKey = `turn:${target.id}`;
      this.queueOrder = cleanQueueOrder(this.queueOrder.flatMap((key) => (key === targetKey ? restored.map((r) => `turn:${r.id}`) : [key])));
    }
    this.queueChanged();
    void this.drain();
    return { ok: true, count: restored.length };
  }
  /** Atomic batch undo for queue combination: restores original turns and order for any unstarted bundles. */
  restoreQueuedBatch({ beforeTurns = [], beforeOrder = [], afterIds = [], afterRevision = undefined }: AnyRecord = {}) {
    if (!Array.isArray(beforeTurns) || !beforeTurns.length) return { ok: false, restored: 0 };
    if (afterRevision && afterRevision !== this.queueBatchRevision()) return { ok: false, restored: 0, error: 'The queue changed after grouping. Use Split on an individual bundle to restore its prompts.' };
    const afterSet = new Set((afterIds || []).map(String));
    const presentAfter = new Set(this.queue.filter((t) => t.queued && afterSet.has(t.id)).map((t) => t.id));
    if (!afterSet.size || presentAfter.size !== afterSet.size) return { ok: false, restored: 0, error: 'Some grouped prompts already started or were removed.' };
    this.startVersion++;
    const nonQueued = this.queue.filter((t) => !t.queued);
    const keepOther = this.queue.filter((t) => t.queued && !presentAfter.has(t.id));
    const keepIds = new Set(keepOther.map((t) => t.id));
    const restoredQueued = beforeTurns
      .filter((t) => t?.id && !keepIds.has(String(t.id)))
      .map((t) => ({
        id: String(t.id),
        text: String(t.text || ''),
        promptTitle: cleanPromptTitle(t.promptTitle),
        modelId: t.modelId,
        attachments: safeAttachmentPaths(this.deps, t.attachments),
        verify: Boolean(t.verify),
        pipeline: Boolean(t.pipeline),
        planMode: Boolean(t.planMode),
        ...(t.combined?.sources?.length ? { combined: t.combined } : {}),
        queued: true,
      }));
    const remaining = new Map([...keepOther, ...restoredQueued].map(turn => [turn.id, turn]));
    const originalOrder = beforeTurns.flatMap(turn => {
      const current = remaining.get(turn.id);
      if (!current) return [];
      remaining.delete(turn.id);
      return [current];
    });
    this.queue = [...nonQueued, ...originalOrder, ...remaining.values()];
    this.queueOrder = cleanQueueOrder(beforeOrder);
    this.queueChanged();
    void this.drain();
    return { ok: true, restored: restoredQueued.length };
  }
  /** Phase 3: Re-queues individual original source prompts (e.g. partial/blocked items from a combined turn). */
  requeueCombinedSources(sources = []) {
    const added = [];
    for (const src of Array.isArray(sources) ? sources : []) {
      if (!src || typeof src.text !== 'string' || !src.text.trim()) continue;
      const item = {
        id: crypto.randomUUID(),
        text: src.text,
        promptTitle: cleanPromptTitle(src.promptTitle),
        modelId: src.modelId || this.chat.modelId,
        attachments: safeAttachmentPaths(this.deps, src.attachments),
        verify: Boolean(src.verify),
        pipeline: Boolean(src.pipeline),
        planMode: Boolean(src.planMode),
        queued: true,
      };
      this.queue.push(item);
      added.push(item);
    }
    if (added.length) {
      this.queueChanged();
      void this.drain();
    }
    return added.length;
  }
  editQueuedTurn(message) {
    const turn = this.queue.find(next => next.queued && next.id === message.turn?.id);
    if (!turn) return false;
    const text = String(message.turn.text || '');
    const editing = message.editing === true;
    const incomingTitle = cleanPromptTitle(message.turn.promptTitle);
    const textChanged = text !== turn.text;
    let promptTitle = turn.promptTitle;
    let promptTitleStale = Boolean(turn.promptTitleStale);
    if (incomingTitle) {
      promptTitle = incomingTitle;
      promptTitleStale = false;
    } else if (textChanged && promptTitle) {
      promptTitleStale = true;
    }
    if (!editing && promptTitleStale && !isAutoTitleEligible(text)) {
      promptTitle = undefined;
      promptTitleStale = false;
    }
    Object.assign(turn, { text, promptTitle, modelId: message.turn.modelId, attachments: safeAttachmentPaths(this.deps, message.turn.attachments), editing,
      ...(message.turn.planMode !== undefined ? { planMode: Boolean(message.turn.planMode) } : {}),
      clientEditId: typeof message.turn.clientEditId === 'string' ? message.turn.clientEditId : undefined });
    if (promptTitleStale) turn.promptTitleStale = true;
    else delete turn.promptTitleStale;
    // A saved edit with nothing left (no text, no files) removes the prompt: an empty one can never be sent.
    if (!turn.editing && !turn.text.trim() && !turn.attachments?.length) { this.removeQueuedTurn(turn.id); return true; }
    if (textChanged) this.promptTitleAttempted?.delete(`${turn.id}:${turn.text}`);
    this.queueChanged();
    if (!turn.editing) {
      if (!turn.promptTitle || turn.promptTitleStale) void this.autoNameQueuedTurns();
      void this.drain();
    }
    return true;
  }
  /** Gives several queued prompts a new model in one step (right-click > Change model for N prompts, and its undo). */
  setQueuedModels(changes) {
    let changed = 0;
    for (const change of Array.isArray(changes) ? changes : []) {
      const turn = this.queue.find((next) => next.queued && next.id === change?.id);
      const modelId = typeof change?.modelId === 'string' ? change.modelId : '';
      if (!turn || turn.editing || !modelId || (modelId !== 'auto' && !modelOption(modelId)) || turn.modelId === modelId) continue;
      turn.modelId = modelId;
      changed++;
    }
    if (changed) {
      this.queueChanged();
      void this.drain();
    }
    return changed;
  }
  reorderQueuedTurns(ids) {
    const turns = this.queue.filter((next) => next.queued);
    const ordered = [...new Set(Array.isArray(ids) ? ids : [])].map((id) => turns.find((next) => next.id === id)).filter(Boolean);
    ordered.push(...turns.filter((next) => !ordered.includes(next)));
    this.queue = this.queue.map((next) => next.queued ? ordered.shift() : next);
    this.queueChanged();
  }

  /**
   * The prompt a limit reply answered when the limit stopped it before any work: it never ran, so it is scheduled again
   * (a task cut off midway is carried on by "continue" instead).
   */
  unrunPrompt(reply) {
    const at = this.chat.messages.indexOf(reply);
    const user = this.chat.messages[at - 1];
    if (at < 1 || user?.role !== 'user' || user.compact || !String(user.text || '').trim() || /^\s*continue\s*[.!]?\s*$/i.test(user.text)) return null;
    if (String(reply.text || '').trim().length > 400 || this.chat.messages.slice(at + 1).some((entry) => entry.role === 'tool')) return null;
    return { text: user.text, modelId: user.modelId, attachments: user.attachments };
  }

  /** The turn behind `reply` was sent with Auto (the picker, not a chosen model). */
  autoTurn(reply) {
    if (!this.deps.routing) return false;
    const user = this.chat.messages[this.chat.messages.indexOf(reply) - 1];
    return user?.role === 'user' && !modelOption(user.modelId);
  }

  /** A CLI's limit notice spends that pool now, so the next routing decision already sees it (see recordUsageLimit). */
  async recordLimit(agent, model, noticeText, account = this.turnAccountId) {
    try {
      const weekly = /weekly/i.test(noticeText);
      const pool = agent === 'claude' ? (/opus/i.test(noticeText) ? 'opus' : 'claude') : quotaPoolKey(model || { agent }, agent);
      const named = resetsInMs(noticeText);
      const quota = quotaFor(await readQuotas(), model?.id, agent);
      const reading = weekly ? quota?.secondary?.resetsAt : quota?.resetsAt;
      recordUsageLimit(pool, { resetsAtMs: named !== null ? Date.now() + named : typeof reading === 'number' ? reading * 1000 : null, weekly, account: account || null });
    } catch (error) { log.warn('queue', 'Could not record the usage limit:', error.message); }
  }

  /**
   * An Auto turn hit its model's limit: the selector decides again now, without that pool. "continue" (or the prompt the
   * limit stopped before any work) goes first in this chat's queue as an Auto turn, and the queued Auto turns follow it;
   * only prompts pinned to the spent model wait for its reset. With nothing left anywhere the queue waits for the first
   * reset (drain → waitForUsage) instead of pausing.
   */
  async rerouteAfterLimit(reply: ChatMessage, noticeText: string, { autoContinue = true, modelId = undefined, account = this.turnAccountId }: { autoContinue?: boolean; modelId?: string; account?: string | null } = {}) {
    this.schedulingReset++;
    this.startVersion++;
    try {
      await this.recordLimit(reply.agent, modelOption(modelId), noticeText, account);
      if (this.queue.some((next) => next.queued && modelOption(next.modelId)?.agent === reply.agent)) await this.scheduleQueuedUntilReset(reply.agent, noticeText, { modelId });
      const name = providers.get(reply.agent)?.name || reply.agent;
      if (autoContinue) {
        const unrun = this.unrunPrompt(reply);
        const turn = { id: crypto.randomUUID(), text: unrun?.text || 'continue', modelId: 'auto', attachments: safeAttachmentPaths(this.deps, unrun?.attachments), queued: true };
        this.queue.unshift(turn);
        this.queueOrder = [`turn:${turn.id}`, ...this.queueOrder];
        this.post({ type: 'notice', text: `${name} is out of usage. Auto is choosing again for ${unrun ? 'your last prompt' : 'Continue'}${this.queue.length > 1 ? ' and the prompts queued after it' : ''}.` });
      } else if (this.queue.length || this.hasPendingScheduled()) this.queuePaused = true;
      this.queueChanged();
    } catch (error) {
      log.error('queue', 'Could not route again after a usage limit:', error);
    } finally {
      this.schedulingReset = Math.max(0, this.schedulingReset - 1);
      if (!this.schedulingReset) setImmediate(() => this.drain());
    }
  }

  /** Keep the queue in place until the required model or one of Auto's candidates has usage again. */
  waitForUsage(error, restartRecovery = false) {
    clearTimeout(this.usageTimer);
    const first = !this.usageWait;
    const at = Number.isFinite(error.retryAt) && error.retryAt > Date.now() ? error.retryAt : null;
    this.usageWait = { until: at, models: error.waitingOn || [] };
    // No named reset: the usage readings (usageChanged) are what end the wait; this is only a fallback re-check.
    const delay = Math.min((at ? at - Date.now() : USAGE_RECHECK_MS) + 5000, 2 ** 31 - 1);
    this.usageTimer = setTimeout(() => { this.usageWait = null; void this.drain(); }, delay);
    this.usageTimer.unref?.();
    if (first) this.post({ type: 'notice', text: restartRecovery
      ? 'Continue is waiting for the interrupted model to have usage again.'
      : `Every model Auto can use is out of usage. The queue stays as it is and Auto chooses again ${at ? `when the first one resets (${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})` : 'as soon as one has usage again'}.` });
  }
  usageChanged(quotas) {
    if (!this.usageWait || !this.usageWait.models.some((id) => { const model = modelOption(id); return model && !routingCapped(model, quotas); })) return;
    clearTimeout(this.usageTimer);
    this.usageWait = null;
    void this.drain();
  }

  async scheduleQueuedUntilReset(agent: string, noticeText: string, { continueTask = false, modelId = undefined, unrun = null, notBefore: savedReset = undefined }: { continueTask?: boolean; modelId?: string; unrun?: AnyRecord | null; notBefore?: string } = {}) {
    const scheduler = this.deps.schedulerQueue;
    // Only prompts pinned to this CLI wait for its reset. Auto ones stay queued and are routed again when they come up
    // (behind a scheduled "continue", which holds the rows beneath it).
    const turns = this.queue.filter((next) => next.queued && modelOption(next.modelId)?.agent === agent);
    if (!scheduler || (!turns.length && !continueTask && !unrun)) return;
    // Hold queue draining and watchdog dispatch until Continue (and any reset-bound prompts) are saved at #1.
    this.schedulingReset++;
    this.startVersion++;
    try {
      this.queue = this.queue.filter((next) => !turns.includes(next)); // out of the queue at once, so nothing starts behind the limit
      this.queueChanged();
      const quota = quotaFor(await readQuotas(), modelId, agent);
      const resetsAt = /weekly/i.test(noticeText) ? quota?.secondary?.resetsAt : quota?.resetsAt;
      // agy names its own reset ("Resets in 4h43m1s"); the rail's Gemini pool is not the one Claude and GPT run on through agy.
      const named = resetsInMs(noticeText);
      const notBefore = savedReset || (named !== null ? new Date(Date.now() + named).toISOString() : typeof resetsAt === 'number' && resetsAt * 1000 > Date.now() ? new Date(resetsAt * 1000).toISOString() : undefined);
      const front = []; // "continue", the prompt that never ran, then what was queued in the chat: all ahead of what was scheduled for this chat earlier
      let continueFailed = false;
      if (continueTask) {
        try {
          front.push((await scheduler.enqueue({ model: agent, modelId: modelId || chatModelFor(this.chat, agent)?.id, prompt: 'continue', chatId: this.chat.id, projectId: this.chat.projectId, workspaceDir: this.deps.workspaceDir, dispatchTrigger: 'quota-reset', fromLimit: true, ...(notBefore ? { notBefore } : {}) })).id);
          this.post({ type: 'notice', text: 'Continue is scheduled for when usage resets.' });
        } catch (error) {
          continueFailed = true;
          this.post({ type: 'notice', text: `Could not schedule Continue: ${error.message}. Use Continue when the limit resets to try again.` });
        }
      }
      const schedule = (turn) => scheduler.enqueue({ model: agent, modelId: modelOption(turn.modelId)?.agent === agent ? turn.modelId : chatModelFor(this.chat, agent)?.id, prompt: turn.text, promptTitle: turn.promptTitle, chatId: this.chat.id, projectId: this.chat.projectId, workspaceDir: this.deps.workspaceDir, dispatchTrigger: 'quota-reset', fromLimit: true, ...(notBefore ? { notBefore } : {}) }, safeAttachmentPaths(this.deps, turn.attachments));
      let rescheduled = 0;
      if (unrun) {
        try { front.push((await schedule(unrun)).id); rescheduled++; } catch (error) { this.post({ type: 'notice', text: `Could not schedule your last prompt again: ${error.message}` }); }
      }
      const failed = [];
      for (const turn of turns) {
        try {
          const task = await schedule(turn);
          front.push(task.id);
          this.queueOrder = this.queueOrder.map(key => key === `turn:${turn.id}` ? `scheduled:${task.id}` : key);
          rescheduled++;
        } catch { failed.push(turn); }
      }
      const prepend = Boolean(continueTask || unrun);
      if (prepend && front.length && scheduler.getQueue && scheduler.reorder) {
        const mine = (await scheduler.getQueue()).filter((item) => item.status === 'pending' && item.chatId === this.chat.id && !front.includes(item.id));
        await scheduler.reorder([...front, ...mine.map((item) => item.id)]);
      }
      if (failed.length) this.queue.unshift(...failed); // could not be scheduled: they stay queued
      // The strip ranks by queueOrder and puts unranked prompts last: "continue" and the others must be ranked at the very top.
      if (prepend && front.length) this.queueOrder = [...front.map(id => `scheduled:${id}`), ...this.queueOrder.filter(key => !front.includes(key.slice(key.indexOf(':') + 1)))];
      if (continueFailed && (this.queue.length || this.hasPendingScheduled())) this.queuePaused = true;
      this.queueChanged();
      this.deps.notifySchedulerQueue?.();
      if (rescheduled) this.post({ type: 'notice', text: `${rescheduled} prompt${rescheduled === 1 ? '' : 's'} will send when usage resets, one after the other.` });
    } finally {
      this.schedulingReset = Math.max(0, this.schedulingReset - 1);
      if (!this.schedulingReset) setImmediate(() => this.drain());
    }
  }

  /** FIFO: a message runs once every earlier one in this chat has finished. */
  enqueue(message) {
    if (message.queued && this.queue.some((next) => next.id === message.id)) return;
    if (/^\s*continue\s*[.!]?\s*$/i.test(message.text)) {
      this.queue.unshift(message);
      this.queueChanged();
      void this.drain();
      return;
    }
    this.queue.push(message);
    this.queueChanged();
    if (message.queued) void this.autoNameQueuedTurns();
    void this.drain();
  }

  /**
   * Automatically names unnamed queued prompts using the configured text model (Ollama, or Groq/Cloudflare fallback)
   * while they wait in the queue. Runs sequentially, respects `chatNames === 'groq'` and `privateProject`, and skips
   * trivial one-line prompts that already fit verbatim on the row.
   */
  async autoNameQueuedTurns() {
    if (this.disposed || this.autoNamingQueue || chatNameSource() !== 'groq') return;
    const routing = this.deps.chatWindowManager?.deps.routing || this.deps.routing;
    if (!routing?.connected) return;
    const config = routing.getConfig?.();
    const project = this.chat.projectId || this.deps.workspaceDir;
    const aliases = [this.deps.workspaceDir, this.deps.projects?.get(this.chat.projectId)?.name];
    if (config && require('./lib/routing.ts').privateProject({ project, project_aliases: aliases }, config)) return;
    const conn = await routing.connected().catch(() => null);
    if (!conn?.local && !conn?.groq && !conn?.cloudflare) return;
    if (this.disposed || this.autoNamingQueue || chatNameSource() !== 'groq') return;

    this.promptTitleAttempted ||= new Set();
    const nextCandidate = () => this.queue.find((entry) => {
      if (!entry?.queued || entry.editing || (entry.promptTitle && !entry.promptTitleStale) || entry.combined?.sources?.length || entry.restartRecovery) return false;
      const key = `${entry.id}:${entry.text}`;
      if (this.promptTitleAttempted.has(key)) return false;
      return isAutoTitleEligible(entry.text);
    });

    if (!nextCandidate()) return;
    this.autoNamingQueue = true;
    try {
      const [, { generateTopicTitle }] = await loadVoiceRouterModules();
      while (!this.disposed && chatNameSource() === 'groq') {
        const entry = nextCandidate();
        if (!entry) break;
        const originalText = entry.text;
        const key = `${entry.id}:${originalText}`;
        this.promptTitleAttempted.add(key);
        let title = '';
        try {
          title = cleanPromptTitle(await generateTopicTitle(promptTextForTitle(originalText)));
        } catch (error) {
          log.warn('title', 'Queued prompt auto-title failed:', error?.message || error);
          if (/rate limit|budget exhausted|connection missing|429|network|timeout|abort/i.test(String(error?.message || ''))) {
            this.promptTitleAttempted.delete(key);
            break;
          }
          continue;
        }
        if (!title || this.disposed || chatNameSource() !== 'groq') continue;
        const live = this.queue.find((item) => item.id === entry.id && item.queued);
        if (!live || live.editing || (live.promptTitle && !live.promptTitleStale) || live.text !== originalText) continue;
        live.promptTitle = title;
        delete live.promptTitleStale;
        this.queueChanged();
      }
    } finally {
      this.autoNamingQueue = false;
    }
  }

  hasPendingScheduled() {
    return Boolean(this.deps.schedulerQueue?.tasks?.some((task) => task.status === 'pending' && task.chatId === this.chat.id));
  }

  pendingUsageReset(modelId) {
    const agent = modelOption(modelId)?.agent;
    if (!agent) return null;
    // Only tasks created because the CLI actually hit a usage limit hold back other prompts for the same provider.
    // A user-scheduled "at reset" task does not mean the provider is out of usage and must not hijack other prompts.
    return this.deps.schedulerQueue?.tasks?.find(task => task.status === 'pending' && task.chatId === this.chat.id && task.model === agent
      && (agent !== 'gemini' || !task.modelId || !modelId || task.modelId === modelId)
      && task.dispatchTrigger === 'quota-reset' && Date.parse(task.notBefore) > Date.now()
      && (task.fromLimit === true || (!task.manual && /^\s*continue\s*[.!]?\s*$/i.test(task.prompt)))) || null;
  }

  /**
   * A queued, scheduled or "continue" prompt is about to go out and its CLI is signed out: it stays queued. The window shows
   * why and what fixes it; `authResolved` sends it once the CLI works again. `resend` is the turn that hit the sign-in error:
   * it goes to the front of the queue, so it is saved with the rest and survives a reload.
   */
  holdForAuth(agent, block, resend = null) {
    this.authHold = { agent };
    if (resend) this.queueAccessRetry(resend);
    this.postAuthHold(block);
  }
  queueAccessRetry(resend) {
    const turn = { id: crypto.randomUUID(), ...resend, attachments: resend.attachments || [], queued: true };
    this.queue.unshift(turn);
    this.queueOrder.unshift(`turn:${turn.id}`);
    this.queueChanged();
  }
  authHoldMessage(block) {
    return block ? { type: 'authHold', chatId: this.chat.id, ...block, held: this.queue.length } : { type: 'authHold', chatId: this.chat.id, cleared: true };
  }
  postAuthHold(block) { this.post(this.authHoldMessage(block)); }
  authChanged(block) { if (this.authHold?.agent === block.agent && !this.authHold.bannerDismissed) this.postAuthHold(block); }
  authResolved(agent) {
    if (this.authHold?.agent !== agent) return;
    this.authHold = null;
    this.postAuthHold(null);
    void this.drain();
  }
  heldCount(agent) { return this.authHold?.agent === agent ? this.queue.length : 0; }
  /** What to send again after a sign-in error ended a turn: its prompt if no work happened, else "continue" (the session carries on). */
  resendAfterAuth(reply) {
    const at = this.chat.messages.indexOf(reply);
    const user = this.chat.messages[at - 1];
    if (at < 1 || user?.role !== 'user' || user.compact || !String(user.text || '').trim()) return { text: 'continue', modelId: this.chat.modelId };
    const worked = String(reply.text || '').trim().length > 400 || this.chat.messages.slice(at + 1).some((entry) => entry.role === 'tool');
    return worked ? { text: 'continue', modelId: user.modelId } : { text: user.text, modelId: user.modelId, attachments: safeAttachmentPaths(this.deps, user.attachments) };
  }

  drain() {
    if (this.disposed || this.turn || this.starting || this._reattachReconciling || this.runningPostTurnCheck || this.schedulingReset || this.externalCodexTurn || this.waitingQuestion || this.authHold || !this.queue.length) return;
    if (this.deps.chatWindowManager?.routines?.activeRunForChat(this.chat.id)) return;
    const priority = this.queue[0]?.priority === true;
    if (this.queuePaused && !priority) return;
    const scheduler = this.deps.schedulerQueue;
    // Scheduled prompts only order the queue. A scheduler file that cannot be read must not hold back what you queued yourself.
    if (!priority && scheduler && !scheduler.loaded && !this.schedulerUnreadable) {
      return this.gate('queue', 'Loading the prompt queue…', scheduler.load()).catch((error) => { this.schedulerUnreadable = true; console.error('[ai-chat-panel] scheduler queue unavailable, draining without it:', error.message); }).then(() => this.drain());
    }
    const tasks = scheduler?.loaded ? scheduler.tasks : [];
    const next = priority || !this.queue[0].queued ? this.queue[0] : firstPrompt(this.queueState(), tasks.filter(task => task.chatId === this.chat.id));
    if (!this.queue.includes(next)) return; // the top scheduled prompt holds the rows beneath it
    if (next.restartRecovery && !continueAfterCrash()) {
      clearTimeout(this.usageTimer);
      this.usageWait = null;
      this.queueOrder = this.queueOrder.filter(key => key !== `turn:${next.id}`);
      this.removeQueuedTurn(next.id);
      this.deps.onQueueResumed?.(this.chat.id);
      return this.drain();
    }
    if (this.usageWait && !priority) return;
    this.queue.splice(this.queue.indexOf(next), 1);
    this.queue.unshift(next);
    if (next.routineSpec) {
      this.queue.shift();
      this.queueOrder = this.queueOrder.filter((key) => key !== `turn:${next.id}`);
      this.queueChanged();
      const host = this.deps.chatWindowManager?.hostFor?.(this.chat.id);
      if (host?.startCompiledRoutine) {
        void Promise.resolve(host.startCompiledRoutine(next.routineSpec)).catch((error) => {
          this.post({ type: 'notice', text: `Routine failed to start: ${String(error?.message || error).split('\n')[0]}` });
        });
      } else {
        const manager = this.deps.chatWindowManager;
        const routines = manager?.ensureRoutines?.();
        if (routines) {
          const context = this.chat.projectId ? this.deps.projects?.context(this.chat.projectId, { allowMissing: true }) : null;
          const repoRoot = context?.project?.root || this.deps.workspaceDir || null;
          void Promise.resolve(routines.startAsync({
            routine: next.routineSpec,
            parentChatId: this.chat.id,
            projectId: this.chat.projectId || null,
            repoRoot,
            permissionMode: this.deps.getPermissionMode?.() || undefined,
          })).then((runState) => {
            if (!runState) return;
            if (!(this.chat.messages || []).some((m) => m.role === 'routine' && m.runId === runState.runId)) {
              this.chat.messages.push({
                role: 'routine',
                runId: runState.runId,
                routineId: runState.routineId,
                title: runState.title,
                at: runState.createdAt,
              });
              this.save();
            }
            manager.broadcastRoutine(runState);
          }).catch((error) => {
            this.post({ type: 'notice', text: `Routine failed to start: ${String(error?.message || error).split('\n')[0]}` });
          });
        }
      }
      return;
    }
    if (next.editing || next.scheduling || !next.text.trim()) return;
    if (next.pauseBefore && !priority) {
      delete next.pauseBefore;
      this.pauseQueue(true);
      return;
    }
    const waiting = !next.scheduled && !priority && this.pendingUsageReset(next.modelId);
    if (waiting) {
      // Keep recovery in the chat queue so its opt-out and plan mode survive until dispatch.
      if (next.restartRecovery) return this.waitForUsage({ retryAt: Date.parse(waiting.notBefore), waitingOn: [next.modelId] }, true);
      return this.scheduleQueuedUntilReset(waiting.model, '', { notBefore: waiting.notBefore });
    }
    return this.startTurn({ ...next, steer: true }, { queued: next })
      .then((started) => { if (started === false) setImmediate(() => this.drain()); })
      .catch((error) => {
        if (error.code === 'AUTO_USAGE_WAIT') { this.waitForUsage(error, next.restartRecovery); return; }
        log.error('queue', 'A queued turn failed to start:', error);
        const outOfUsage = /out of usage|remaining quota/i.test(error.message);
        if (outOfUsage) this.pauseQueue(true);
        this.post({ type: outOfUsage ? 'queueUsageWarning' : 'notice', chatId: this.chat.id, id: next.id, agent: modelOption(next.modelId)?.agent || this.activeAssistantMessage?.agent, text: 'Could not start the queued task: ' + error.message + ' It is still in the queue.' });
      })
      .finally(() => { this.deps.chatWindowManager.release(this); this.deps.notifyHistory(); });
  }

  /**
   * Starting a turn waits on things the person cannot see: the model list, the usage numbers, a CLI that is updating itself,
   * free memory, a sign-in check. After a cold start that can be a minute, and a queued prompt just sat there. A wait that lasts
   * longer than STAGE_NOTICE_MS is announced to the page (startWaiting, with what it is waiting for) and withdrawn when it ends,
   * so a quick one never flashes.
   */
  async gate(stage, label, work, detail = {}) {
    if (!work || typeof work.then !== 'function') return work;
    let shown = false;
    const timer = setTimeout(() => { shown = true; this.post({ type: 'startWaiting', chatId: this.chat.id, stage, label, since: Date.now(), ...detail }); }, ChatRun.STAGE_NOTICE_MS);
    try { return await work; } finally {
      clearTimeout(timer);
      if (shown) this.post({ type: 'startWaiting', chatId: this.chat.id, stage: null });
    }
  }

  async startTurn(message, { origin = null, queued = null } = {}) {
    if (message.promptTitle) message = { ...message, promptTitle: cleanPromptTitle(message.promptTitle) };
    const text = String(message.text || '').trim();
    if (!text) return;
    if (vscode.workspace?.isTrusted === false) {
      const trustVerdict = await repoTrust.checkWorkspaceTrustForAgentRun({
        isTrusted: false,
        queued: Boolean(queued),
        workspaceDir: this.deps.workspaceDir,
        showWarningMessage: typeof vscode.window?.showWarningMessage === 'function' ? vscode.window.showWarningMessage.bind(vscode.window) : null,
        executeCommand: typeof vscode.commands?.executeCommand === 'function' ? vscode.commands.executeCommand.bind(vscode.commands) : null,
        recheckTrusted: () => vscode.workspace?.isTrusted,
      });
      if (!trustVerdict.allowed) {
        if (trustVerdict.notice) this.post({ type: 'notice', text: trustVerdict.notice });
        this.post({ type: 'turn_complete' });
        return false;
      }
    }
    if (this.deps.codexChatSync && this.chat.sessions?.codex?.id) {
      const readVersion = ++this.startVersion;
      await this.gate('sync', 'Syncing Codex chat…', this.deps.codexChatSync.sync(this));
      if (readVersion !== this.startVersion) return false;
    }
    if (this.externalCodexTurn) { if (!queued) this.enqueue({ ...message, text }); return false; }
    if (this.waitingQuestion) { this.enqueue({ ...message, text }); return; }
    this.requireProject();
    // Repo trust guard: gate repo-local MCP configs and hooks behind explicit trust before launching a CLI.
    let repoTrusted = true;
    const trustStore = repoTrustFile(this.deps.sessionDir);
    if (trustStore && this.deps.workspaceDir && typeof vscode.window?.showWarningMessage === 'function') {
      const trust = repoTrust.checkRepoTrust(trustStore, this.deps.workspaceDir);
      if (trust.needsTrust) {
        if (queued) {
          repoTrusted = false;
        } else {
          const verb = trust.changed ? 'changed since you last trusted them' : 'have not been trusted yet';
          const choice = await vscode.window.showWarningMessage(
            `Untrusted repo configs in ${path.basename(this.deps.workspaceDir)}`,
            { modal: true, detail: `Project MCP/hook files (${trust.files.join(', ')}) ${verb}.` },
            'Trust this repo',
            'Run without project hooks',
          );
          if (choice === 'Trust this repo') {
            repoTrust.trustRepo(trustStore, this.deps.workspaceDir);
            repoTrusted = true;
          } else if (choice === 'Run without project hooks') {
            repoTrusted = false;
          } else {
            this.post({ type: 'turn_complete' });
            return false;
          }
        }
      }
    }
    // PrePrompt lifecycle hooks (secret guards and custom pre-flight checks).
    if (this.deps.workspaceDir) {
      const { hooks } = lifecycleHooks.loadHooks(this.deps.workspaceDir);
      const verdict = lifecycleHooks.evaluateHooks(hooks, { event: 'PrePrompt', subject: text, cwd: this.deps.workspaceDir, allowCommands: repoTrusted });
      if (verdict.blocked) {
        this.post({ type: 'notice', text: verdict.reason });
        this.post({ type: 'turn_complete' });
        return false;
      }
    }
    if (!queued && !message.fromConnectionRetry) this.clearConnectionRetry({ reason: 'new_turn' });
    if (!queued) this.suggestWorktree();
    if (!queued) noteVoiceUse(text, this.chat.projectId);
    if (this.turn?.compact) { this.afterCompact = message; return; }
    if (message.steer === false && (this.turn || this.starting || this.queuePaused || this.queue.length || this.hasPendingScheduled())) { this.enqueue({ ...message, text, queued: true }); return; }
    const version = ++this.startVersion;
    const startup = this.startup = { agent: null };
    this.planning++;
    this.starting = true;
    this.syncAwake();
    try {
      if (!queued) this.streamEngine.interrupt();
      const config = vscode.workspace.getConfiguration('aiChatPanel');
      if (this.deps.ensureModels) await this.gate('models', 'Loading models…', this.deps.ensureModels());
      const pipelineModel = (key, agent) => {
        const option = modelOption(config.get(key)) || defaultModel(agent);
        if (!option) throw new Error(`No ${agent} models available. Refresh Models in Chat Settings.`);
        return option.id;
      };
      const pinned = Boolean(message.pipeline || message.pipelineBuild);
      let selected = message.modelId || this.host?.activeModelId || this.chat.modelId || 'auto';
      if (message.pipelineBuild) selected = this.chat.modelId || selected; // the builder doesn't replace your picker preference
      if (!message.modelId && message.agentId) {
        selected = message.agentId === 'auto' ? 'auto' : modelOption(selected)?.agent === message.agentId ? selected : defaultModel(message.agentId)?.id || selected;
      }
      const verifyCommand = config.get('verifyCommand', '');
      const activeProfile = this.chat.customAgent ? customAgents.discoverCustomAgents({ workspaceDir: this.deps.workspaceDir }).find((a) => a.name.toLowerCase() === String(this.chat.customAgent).toLowerCase()) : null;
      if (activeProfile?.model && selected === 'auto' && !message.modelId) selected = activeProfile.model;
      const profilePrefix = activeProfile ? `CUSTOM AGENT PROFILE (${activeProfile.name}):\n${activeProfile.body}${activeProfile.tools.length ? `\nPreferred tools: ${activeProfile.tools.join(', ')}` : ''}` : '';
      let mentionContext;
      try {
        const rawCtx: any = collectTurnMentionContext(this, message, text);
        mentionContext = typeof rawCtx?.then === 'function' ? await rawCtx : rawCtx;
      } catch {
        mentionContext = { directivePrefix: '', shareIntent: null, extraAttachments: [] };
      }
      if (mentionContext.extraAttachments?.length) {
        const existingAtts = Array.isArray(message.attachments) ? message.attachments : [];
        message = { ...message, attachments: [...new Set([...existingAtts, ...mentionContext.extraAttachments])] };
      }
      this.pendingShareIntent = mentionContext.shareIntent || null;
      const planPrefix = message.planMode ? PLAN_MODE_PREFIX : '';
      const basePrefix = message.pipelineBuild ? message.promptPrefix : message.pipeline ? getTurnExtrasMod().ARCHITECT_PREFIX : '';
      const combinedPrefix = [profilePrefix, planPrefix, basePrefix, mentionContext.directivePrefix].filter(Boolean).join('\n\n') || undefined;
      const postTurnActive = Boolean(this.deps.postTurnStore && this.deps.postTurnStore.resolveForProject(this.chat.projectId || 'default', { legacyVerifyCommand: verifyCommand }).mode !== 'off');
      const extras = message.pipelineBuild ? { promptPrefix: combinedPrefix, promptSuffix: message.promptSuffix }
        : message.pipeline ? { promptPrefix: combinedPrefix, promptSuffix: undefined }
          : { promptPrefix: combinedPrefix, promptSuffix: message.verify && !postTurnActive ? verifyInstruction(verifyCommand) : undefined };
      const modelId = message.pipeline ? pipelineModel('architectModel', 'claude') : pinned ? pipelineModel('editorModel', 'codex') : selected;
      const plan = await planTurn(this, { ...message, text, ...extras, modelId }, this.deps);
      if (version !== this.startVersion) return false;
      if (!plan.begin) {
        if (plan.blocked && this.queue[0] === queued && !this.queuePaused) this.holdForAuth(plan.agent, plan.blocked);
        return false;
      }
      startup.agent = plan.agent;
      this.turnPlanMode = Boolean(message.planMode && !message.pipeline && !message.pipelineBuild);
      this.turnCombinedSources = Array.isArray(message.combined?.sources) && message.combined.sources.length ? message.combined.sources : null;
      this.turnRepoTrusted = repoTrusted;
      this.turnPostTurnMeta = message.postTurnMeta && typeof message.postTurnMeta === 'object' ? message.postTurnMeta : null;
      this.turnBounceDepth = Number(this.turnPostTurnMeta?.bounceIndex) || 0;
      this.turnModelId = selected;
      // A provider picked while its idle update is finishing starts on the new binary.
      await this.gate('update', `Updating ${providers.get(plan.agent)?.name || plan.agent}…`, this.deps.waitForCliUpdate?.(plan.agent));
      // Keep system RAM under the configured ceiling: queued prompts wait early; interactive sends only pause when RAM is already at the cap.
      if (queued && !queued.priority) await this.gate('memory', 'Waiting for free memory…', this.deps.waitForMemory?.());
      else await this.gate('memory', 'Memory limit reached — freeing RAM…', this.deps.waitForMemory?.({ interactive: true }));
      // Look before sending what nobody is watching (queued, scheduled, "continue"): a signed-out CLI keeps it queued and says why.
      const blocked = queued && !plan.auto ? await this.gate('auth', 'Checking sign-in…', this.deps.authGate?.check(plan.agent)) : null;
      // Pause, delete, or reorder during planning takes effect before a task starts.
      if (version !== this.startVersion || (queued && (queued.editing || this.turn || this.schedulingReset || (this.queuePaused && !queued.priority) || this.queue[0] !== queued))) return false;
      if (blocked) { if (this.deps.authGate.incident(plan.agent)) this.holdForAuth(plan.agent, blocked); return false; } // false: drain looks again, and holds or sends
      if (this.deps.checkOnline && !hasPhysicalNetworkInterface()) {
        const net = await this.gate('network', 'Checking connection…', this.deps.checkOnline({ timeoutMs: 900 }));
        if (version !== this.startVersion) return false;
        if (!net.online) {
          const prevRetry = this.activeConnectionRetry;
          this.activeConnectionRetry = null;
          const retryTurn = { text, modelId, attachments: message.attachments || [] };
          const scheduled = this.scheduleConnectionRetry({
            retryTurn,
            queuedId: queued ? queued.id : null,
            agent: plan.agent,
            kind: 'offline',
            detail: 'No Wi-Fi or internet connection detected.',
            immediateUsed: prevRetry ? prevRetry.immediateUsed : 0,
            pollCount: prevRetry ? prevRetry.pollCount : 0,
            resumeQueue: Boolean(queued || this.queue.length || this.hasPendingScheduled()),
            startedAt: prevRetry?.startedAt || null,
          });
          const retryHint = scheduled
            ? (scheduled.phase === 'immediate'
              ? `auto-retrying in ${formatRetryDelay(scheduled.delayMs)} (${scheduled.attempt}/${scheduled.immediateMax}), then every ${formatRetryDelay(this.connectionRetryConfig().pollMs)}`
              : `auto-retrying every ${formatRetryDelay(scheduled.delayMs)} until back online`)
            : 'retry or resume when back online';
          if (queued) {
            this.pauseQueue(true);
            if (!prevRetry) this.post({ type: 'notice', text: `No Wi-Fi or internet connection. Queue paused with your queued prompts unchanged — ${retryHint}.` });
          } else {
            if (!prevRetry) {
              this.post({ type: 'upstream_error', kind: 'offline', agent: plan.agent, detail: 'No Wi-Fi or internet connection detected.', retryTurn, autoRetry: scheduled ? this.connectionRetryPayload(scheduled) : null });
            }
            this.post({ type: 'turn_complete' });
          }
          return false;
        }
      }
      if (queued) {
        if (queued.restartRecovery && (!continueAfterCrash() || this.queuePaused || this.queue[0] !== queued || queued.editing || queued.scheduling)) return false;
        this.queue.shift();
        this.queueOrder = this.queueOrder.filter((key) => key !== `turn:${queued.id}` && key !== `scheduled:${queued.id}`);
        // Save the dequeue and the in-progress reply in the same snapshot in begin().
        this.chat.turnQueue = this.queueState();
      }
      if (plan.rerouted && !pinned) selected = defaultModel(plan.agent)?.id || selected;
      this.chat.modelId = selected;
      for (const host of this.hosts) { host.lastRoutedAgent = plan.agent; host.selectModel(selected); }
      this.post({ type: 'setActive', modelId: selected });
      this.pipeline = message.pipeline ? { task: text, editorModel: pipelineModel('editorModel', 'codex'), verify: Boolean(message.verify), verifyCommand } : null;
      if (message.planMode) plan.begin.user.planMode = true;
      if (message.verify) plan.begin.user.verify = true;
      const billingSource = message.scheduled ? 'scheduled' : (queued && !queued.priority) ? 'queued' : plan.auto ? 'auto' : 'manual';
      const cliAcc = this.deps.cliAccounts;
      const geminiAuth = cliAcc?.auth?.gemini;
      const subSignedIn = !cliAcc ? true
        : (cliAcc.isUnavailable?.('gemini') || cliAcc.signingIn?.has('gemini') || cliAcc.logins?.has('gemini') || ['signin', 'missing', 'broken'].includes(geminiAuth)) ? false
          : ['connected', 'ready'].includes(geminiAuth) ? true
            : 'unknown';
      const prevMode = this.chat.geminiBillingRoute?.mode || null;
      const billing = { source: billingSource, skipApiKey: Boolean(message.skipApiKey), keyId: message.apiKeyId || null, quotas: plan.quotas || null, subSignedIn, prevMode };
      // Preflight-check the chosen Gemini API key before handing a turn to it so an AI Studio spend cap
      // is caught up-front instead of launching a doomed 4s turn on a dead key.
      if (plan.agent === 'gemini' && !billing.skipApiKey) {
        const apiMod = require('./lib/gemini-api-keys.ts');
        const apiPool = this.deps.geminiApiKeys || apiMod.getCurrent();
        const effModel = plan.begin.run.model || this.deps.getModels?.()?.gemini || defaultModel('gemini')?.model;
        if (apiPool && apiMod.covers(effModel) && typeof apiPool.checkKeyHealth === 'function') {
          let checked = 0;
          const rejected = [];
          while (checked < (apiPool.keys?.length || 0)) {
            const candidatePlan = apiPool.plan(effModel, billing);
            if (!candidatePlan?.use || !candidatePlan.id) break;
            const health = await apiPool.checkKeyHealth(candidatePlan.id);
            checked++;
            if (health.ok) break;
            rejected.push({ id: candidatePlan.id, label: candidatePlan.label, hint: candidatePlan.hint, reason: health.reason });
            if (billing.keyId === candidatePlan.id) billing.keyId = null;
          }
          if (rejected.length) {
            const nextPlan = apiPool.plan(effModel, billing);
            const firstRej = rejected[0];
            const rejTag = firstRej.hint ? `…${firstRej.hint}` : (firstRej.label || 'API key');
            if (!nextPlan?.use) {
              this.post({ type: 'notice', text: `Gemini API key (${rejTag}) reached its Google AI Studio cap/quota (${firstRej.reason}).` });
              // If the subscription itself is also at 0% (or signed out), surface a clear AI Studio cap hold instead of silently looping.
              const subQ = quotaFor(plan.quotas, plan.begin.reply?.modelId || this.chat.modelId, 'gemini');
              const subVals = [subQ?.remaining, subQ?.secondary?.remaining].filter((v) => typeof v === 'number' && Number.isFinite(v));
              const subExhausted = subSignedIn === false || (subVals.length > 0 && Math.min(...subVals) <= 0);
              if (subExhausted) {
                const snap = apiPool.snapshot();
                const hold = {
                  reason: 'start',
                  capSource: 'google',
                  text: firstRej.reason,
                  keyId: firstRej.id,
                  label: firstRej.label || rejTag,
                  turnUsd: 0,
                  spentUsd: apiPool.spent(firstRej.id),
                  capUsd: apiPool.capUsd,
                  period: apiPool.period,
                  resetsAt: snap?.resetsAt || null,
                  nextKey: null,
                  modelId: this.chat.modelId || null,
                  prompt: text,
                  attachments: plan.begin.user?.attachments || [],
                  files: plan.begin.user?.attachments || [],
                };
                if (this.queue.length || this.hasPendingScheduled()) this.pauseQueue(true);
                this.chat.capHold = hold;
                this.save();
                this.post({ type: 'apiCapHold', chatId: this.chat.id, ...hold });
                return false;
              }
            }
          }
        }
      }
      plan.begin.run.billing = billing;
      if (this.chat.capHold) {
        delete this.chat.capHold;
        this.post({ type: 'apiCapHold', chatId: this.chat.id, cleared: true });
      }
      this.turnPaidKeySpend = null;
      await this.ensureCtlEnv();
      this.begin(plan.begin);
      if (queued) this.notifyQueueChanged();
      if (!message.queued) this.syncWindows(origin);
      if (message.pipeline) this.post({ type: 'notice', text: `Architect: ${modelOption(modelId).shortLabel} plans, then ${modelOption(this.pipeline.editorModel).shortLabel} builds. Stop ends it; the models are set in Settings (aiChatPanel.architectModel, aiChatPanel.editorModel).` });
      return true;
    } finally {
      if (this.startup === startup) this.startup = null;
      this.planning--;
      this.starting = this.planning > 0;
      this.syncAwake();
      if (!queued && !this.turn) setImmediate(() => this.drain());
    }
  }

  async catchOfflineError(reply, errLine, onlyLine) {
    try {
      const net = await this.deps.checkOnline({ timeoutMs: 1200 });
      if (net.online) return;
      this.pipeline = null;
      if (onlyLine && reply) { reply.text = ''; this.save(); }
      const retryTurn = reply ? this.resendAfterAuth(reply) : null;
      const hasPendingScheduled = Boolean(this.deps.schedulerQueue?.tasks?.some(task => task.status === 'pending' && task.chatId === this.chat.id));
      const hadQueue = Boolean(this.queue.length || hasPendingScheduled);
      const scheduled = retryTurn ? this.scheduleConnectionRetry({
        retryTurn,
        agent: reply?.agent || 'agent',
        kind: 'offline',
        detail: errLine,
        immediateUsed: 0,
        resumeQueue: hadQueue,
      }) : null;
      this.post({ type: 'upstream_error', kind: 'offline', agent: reply?.agent || 'agent', detail: errLine, replaceReply: Boolean(onlyLine), retryTurn, autoRetry: scheduled ? this.connectionRetryPayload(scheduled) : null });
      if (hadQueue) {
        this.pauseQueue(true);
        const hint = scheduled
          ? `auto-retrying in ${formatRetryDelay(scheduled.delayMs)} (${scheduled.attempt}/${scheduled.immediateMax}), then every ${formatRetryDelay(this.connectionRetryConfig().pollMs)}`
          : 'retry or resume when back online';
        this.post({ type: 'notice', text: `No Wi-Fi or internet connection. Queue paused with your queued prompts unchanged — ${hint}.` });
      }
    } catch { /* ignore probe failure */ }
  }

  respond(actionId, reply) {
    const result = reply(this.streamEngine);
    if (result === false) return false;
    this.pending.delete(actionId);
    if (!this.pending.size) this.deps.notifyHistory();
    return result;
  }

  /** Compacts the saved conversation when the harness cannot do it automatically or when requested early (CONTEXT-03). */
  compact(agent, used, { auto = true, focus = '' } = {}) {
    try { this.requireProject(); } catch (error) {
      this.post({ type: 'notice', text: error.message });
      return;
    }
    if (this.deps.cliAccounts?.isEnabled(agent) === false) {
      this.post({ type: 'notice', text: 'Add this CLI in Settings > Models before compacting its context.' });
      return;
    }
    const session = this.chat.sessions?.[agent] || null;
    const lastCheckpoint = this.chat.messages.findLast((message) => message.role === 'assistant' && message.checkpoint);
    // Older checkpoints were only ~1k tokens. Re-read the complete stored
    // transcript once so the first rich checkpoint can recover what remains.
    const from = lastCheckpoint?.retainedTokens ? checkpointStart(this.chat.messages) : 0;
    const history = buildCompactionHandoff(this.chat.messages.slice(from), agent);
    const directive = compactionPolicy.buildCompactDirective(getChatHandoffMod().COMPACT_DIRECTIVE, focus);
    const fromTranscript = [history, directive].filter(Boolean).join('\n\n');
    const overflowing = this.chat.context?.agent === agent && this.chat.context.tokens >= contextLimitOf(agent, this.chat.context);
    const resume = overflowing ? null : session?.id || null;
    const text = auto ? 'Auto-compact: context nearly full' : (focus ? `Compact: ${String(focus).slice(0, 80)}` : 'Manual compact: creating checkpoint');
    const previousContext = this.chat.context;
    this.streamEngine.interrupt();
    this.chat.context = { agent, tokens: 0, ...(previousContext?.agent === agent && previousContext.limit ? { limit: previousContext.limit, model: previousContext.model } : {}) };
    this.post({ type: 'compacting', text, auto });
    this.begin({
      agent,
      user: { role: 'user', text, compact: true, auto, at: new Date().toISOString(), agent },
      reply: { role: 'assistant', text: '', agent, modelLabel: used?.label, compact: true, compactContext: history, compactPreviousContext: previousContext },
      routing: { agentId: agent, modelLabel: used?.label, roleName: null, compact: true },
      run: { agent, prompt: resume ? directive : fromTranscript, resume, freshPrompt: resume ? fromTranscript : null, model: used?.model, effort: used?.effort, compact: true, autoCompact: auto },
    });
  }

  /**
   * A context reset the user did not ask for (see lib/context-reset.js). It shows as the same divider a
   * compaction leaves, and is kept on the reply so a reload shows it where it happened.
   * The fallback compaction turn already has that divider.
   */
  recordContextReset(info) {
    const reply = this.activeAssistantMessage;
    if (!reply || reply.compact) return;
    const seen = reply.contextResets || [];
    // One word per cause and turn; an unexplained drop is only news when nothing else explained it.
    if (seen.some((entry) => entry.kind === info.kind) || (info.kind === 'drop' && seen.length)) return;
    const described = describeContextReset(info);
    if (!described) return;
    const record = { kind: info.kind, ...described, at: new Date().toISOString() };
    reply.contextResets = [...seen, record].slice(-4);
    this.saveSoon();
    this.post({ type: 'contextReset', ...record, agent: info.agent });
  }

  rememberSubagent(event) {
    const prev = this.subagentLog[this.subagentLog.length - 1];
    const inner = event?.type === 'subagent_event' ? event.event : null;
    if (
      prev?.type === 'subagent_event'
      && prev.id === event.id
      && inner?.type === 'delta'
      && prev.event?.type === 'delta'
      && typeof prev.event.text === 'string'
      && typeof inner.text === 'string'
      && prev.event.text.length + inner.text.length <= 128 * 1024
    ) {
      const before = Buffer.byteLength(JSON.stringify(prev));
      prev.event = { ...prev.event, text: prev.event.text + inner.text };
      prev.at = event.at;
      this.subagentLogBytes = (this.subagentLogBytes || 0) + (Buffer.byteLength(JSON.stringify(prev)) - before);
    } else {
      this.subagentLog.push(event);
      this.subagentLogBytes = (this.subagentLogBytes || 0) + Buffer.byteLength(JSON.stringify(event));
    }
    while (this.subagentLog.length && (this.subagentLog.length > SUBAGENT_LOG_LIMIT || this.subagentLogBytes > 2 * 1024 * 1024)) {
      this.subagentLogBytes -= Buffer.byteLength(JSON.stringify(this.subagentLog.shift()));
    }
  }

  handleStreamEvent(event) {
    if (event.type === 'reattached') {
      if (event.agent && !this.turnAgent) this.turnAgent = event.agent;
      this.post({ type: 'reattached', chatId: this.chat.id, active: Boolean(event.active), agent: event.agent || this.turnAgent });
      return;
    }
    if (event.type === 'turn_complete') this.streamEngine.bridgeAgents?.poll(this.streamEngine.cwd);
    // Subagents live in the agents viewer, not the reply: kept here (in memory) so a
    // window that attaches later, or switches back to this chat, can replay them.
    if (event.type.startsWith('subagent_')) {
      const stamped = { at: Date.now(), ...event };
      this.rememberSubagent(stamped);
      this.post(stamped);
      // Once the last background agent settles (after the engine has let go of its process) the orb goes and the chat can be freed.
      if (!this.turn && event.type !== 'subagent_event') setTimeout(() => { this.deps.chatWindowManager.release(this); this.deps.notifyHistory(); }, 0);
      return;
    }
    // Replays need the turn's end too, or its foreground agents would read as working forever.
    if (event.type === 'turn_complete' && this.subagentLog.length) this.rememberSubagent({ type: 'subagent_settle', at: Date.now(), interrupted: Boolean(event.interrupted) });
    this.deps.onTelegramEvent?.(this, event);
    if (event.type === 'rate_limits' && event.agent === 'claude') recordClaudeUsage(event.windows);
    if (event.type === 'delta' && event.agyQuotaError && event.agent === 'gemini' && this.turnAgent === 'gemini') {
      const model = modelOption(this.activeAssistantMessage?.modelId) || { agent: 'gemini', model: this.turnModel };
      recordAntigravityLimit(quotaPoolKey(model), event.agyQuotaError, { account: this.turnAccountId });
    }
    if (event.type === 'remote_prompt') { this.beginRemoteTurn(event.text, Boolean(event.background)); return; }
    if (event.type === 'remote_state') {
      // The live process ended or the bridge dropped: say so, and fall back to per-turn runs.
      if (event.state === 'ended' && this.remote) { this.remote = null; this.post({ type: 'remoteState', on: false }); this.post({ type: 'notice', text: 'Remote Control ended (the Claude process exited). Send /remote-control to start it again.' }); }
      if ((event.state === 'disconnected' || event.state === 'failed') && this.remote) this.post({ type: 'notice', text: `Remote Control ${event.state}; Claude Code reconnects on its own when it can.` });
      return;
    }
    if (event.type === 'context_reset') { if (event.agent === this.turnAgent) this.recordContextReset(event); return; }
    // The agent reacted to the prompt it is answering: the emoji is kept on that user message, like a tapback.
    if (event.type === 'reaction') {
      const replyAt = this.activeAssistantMessage ? this.chat.messages.lastIndexOf(this.activeAssistantMessage) : this.chat.messages.length;
      const userAt = this.chat.messages.slice(0, replyAt).findLastIndex((entry) => entry.role === 'user');
      const user = this.chat.messages[userAt];
      if (!user || user.compact || user.reaction?.emoji === event.emoji) return;
      user.reaction = { emoji: event.emoji, agent: event.agent, at: new Date().toISOString() };
      this.save();
      const userIndex = this.chat.messages.slice(0, userAt).filter((entry) => entry.role === 'user').length;
      this.post({ type: 'promptReaction', userIndex, reaction: user.reaction });
      return;
    }
    if (event.type === 'usage' && event.contextTokens && event.agent === this.turnAgent && this.activeAssistantMessage) {
      if (isContextDrop(this.contextBaseline, event.contextTokens)) this.recordContextReset({ kind: 'drop', agent: event.agent, before: this.contextBaseline, after: event.contextTokens });
      if (this.contextBaseline) this.contextBaseline = event.contextTokens;
    }
    if (event.type === 'notice' && event.agent === this.turnAgent && /upstream is unavailable\. Retrying/i.test(event.text || '')) this.upstreamRetried = true;
    if (event.type === 'upstream_error' && event.agent === this.turnAgent) {
      // agy reports a spent Claude/GPT pool as a bare 503/"no response". When the usage gauge already says the pool is empty, say so.
      const limitRe = getLimitNoticeMod().LIMIT_RE;
      if (!event.kind && !limitRe.test(event.detail || '')) {
        const spent = spentPoolNotice(event.agent, this.activeAssistantMessage?.modelId || this.chat.modelId);
        if (spent) event.detail = `${spent} (${String(event.detail || '').trim().slice(0, 160)})`;
      }
      if (limitRe.test(event.detail || '')) {
        this.limitNotice = event.detail;
        if (providers.get(event.agent)?.isAcp) {
          recordAcpRateLimit(event.agent, event.detail);
          republishQuotas();
        }
      }
      else {
        this.upstreamFailure = { agent: event.agent, kind: event.kind || 'upstream', retries: Number(event.retries) || 0, detail: String(event.detail || '').trim() };
        // During sustained every-5-min auto-retry probes, update the existing card's countdown instead of stacking duplicate cards overnight.
        if (this.activeConnectionRetry && event.kind !== 'verify') return;
      }
      if (!event.retryTurn && this.activeAssistantMessage) event.retryTurn = this.resendAfterAuth(this.activeAssistantMessage);
    }
    if (event.type === 'upstream_error' && event.kind === 'verify') void this.deps.cliAccounts?.check();
    if (event.type === 'session' && event.claudeExtensions) {
      this.claudeExtensions = event.claudeExtensions;
      this.hosts.forEach((host) => host.settingsPane?.postSkills());
    }
    if (event.type === 'session' && event.agent === 'claude' && this.deps.slashCommands?.recordClaude(event.slashCommands)) {
      void this.deps.slashCommands.list().then((commands) => this.post({ type: 'slashCommands', commands }));
    }
    if (event.type === 'session' && event.sessionId && this.turnAgent === event.agent) {
      this.chat.sessions = { ...this.chat.sessions, [event.agent]: { ...this.chat.sessions?.[event.agent], id: event.sessionId } };
      if (event.agent === 'codex') this.retitle();
    }
    // Everything up to here is in that agent's own session now.
    if (event.type === 'turn_complete' && this.turnAgent) {
      const session = this.chat.sessions?.[this.turnAgent];
      if (session && this.turnAgent === 'codex' && event.codexTurnId) this.chat.codexSync = { threadId: session.id, turnId: event.codexTurnId };
      if (session) session.seen = this.chat.messages.length;
      if (!event.interrupted && !this.activeAssistantMessage?.compact) void this.adoptAgentTitle(this.turnAgent);
      this.turnAgent = null;
    }
    // agy gave only the turn's new tokens: the conversation is that much longer than before.
    if (event.type === 'usage' && event.contextGrowth) {
      const before = this.chat.context?.agent === event.agent ? this.chat.context.tokens || 0 : 0;
      event.contextTokens = Math.min(contextLimitOf(event.agent, this.chat.context), before + event.contextGrowth);
    }
    if (event.type === 'usage' && this.turnAgent === event.agent) {
      // P17-R: saved with the turn. The window sticks across readings that do not repeat it.
      const limit = event.contextWindow || (this.chat.context?.agent === event.agent ? this.chat.context.limit : 0) || 0;
      const cost = event.cost && typeof event.cost === 'object' ? event.cost : (this.chat.context?.agent === event.agent ? this.chat.context.cost : undefined);
      this.chat.context = { agent: event.agent, tokens: event.contextTokens, ...(limit ? { limit, model: this.turnModel } : {}), ...(cost ? { cost } : {}) };
      if (limit) event.contextWindow = limit;
      if (providers.get(event.agent)?.isAcp) {
        recordAcpUsage(event.agent, event, { sessionId: this.chat.sessions?.[event.agent]?.id || null, model: this.turnModel || null });
        republishQuotas();
      }
    }
    if (event.type === 'api_key_spend') {
      this.turnPaidKeySpend = event;
      return;
    }
    if (event.type === 'api_cap') {
      const lastUser = this.chat.messages.findLast((entry) => entry.role === 'user');
      if (event.reason === 'start' && this.activeAssistantMessage && !String(this.activeAssistantMessage.text || '').trim()) {
        const at = this.chat.messages.lastIndexOf(this.activeAssistantMessage);
        if (at >= 0) this.chat.messages.splice(at, 1);
        this.activeAssistantMessage = null;
      }
      const keyTag = event.hint ? `…${event.hint}` : (event.label || 'API key');
      const activeModelId = this.activeAssistantMessage?.modelId || this.chat.modelId || null;
      const holdAttachments = event.reason === 'start' ? (lastUser?.attachments || lastUser?.files || []) : [];
      const capSource = event.capSource === 'google' ? 'google' : 'clanker';
      const capPhrase = capSource === 'google' ? "hit Google's spend cap" : `reached its $${event.capUsd || 8} cap`;
      const hold = {
        reason: event.reason === 'midTurn' ? 'midTurn' : 'start',
        capSource,
        text: event.text || '',
        keyId: event.keyId || null,
        label: event.label || null,
        turnUsd: event.turnUsd || 0,
        spentUsd: event.spentUsd || 0,
        capUsd: event.capUsd || 8,
        period: event.period || 'week',
        resetsAt: event.resetsAt || null,
        nextKey: event.nextKey || null,
        modelId: this.chat.modelId || null,
        prompt: event.reason === 'start' ? (lastUser?.text || '') : 'continue',
        attachments: holdAttachments,
        files: holdAttachments,
      };
      if (event.reason === 'midTurn' && event.autoSwitch) {
        const nextModelId = hold.modelId || this.chat.modelId;
        const switchVersion = this.startVersion;
        const canAutoContinue = () => !this.disposed && this.startVersion === switchVersion && !this.turn && !this.starting;
        if (event.nextKey?.id) {
          this.pendingCapDecision = true;
          const nextTag = event.nextKey.hint ? `…${event.nextKey.hint}` : (event.nextKey.label || 'next key');
          this.post({ type: 'notice', text: `Gemini API key (${keyTag}) ${capPhrase}${capSource === 'google' && event.text ? ` (${event.text})` : ''} — continuing on API key (${nextTag}).` });
          setImmediate(() => {
            this.pendingCapDecision = false;
            if (!canAutoContinue()) return;
            void this.startTurn({ text: 'continue', modelId: nextModelId, apiKeyId: event.nextKey.id })
              .catch((error) => log.error('queue', 'Could not continue on next Gemini API key:', error));
          });
          return;
        }
        const pauseForCapHold = () => {
          this.pendingCapDecision = false;
          if (!canAutoContinue()) return;
          this.pauseQueue(true);
          this.chat.capHold = hold;
          this.save();
          this.post({ type: 'apiCapHold', chatId: this.chat.id, ...hold });
        };
        this.pendingCapDecision = true;
        void readQuotas().then((quotas) => {
          if (!canAutoContinue()) { this.pendingCapDecision = false; return; }
          const cliAcc = this.deps.cliAccounts;
          const geminiAuth = cliAcc?.auth?.gemini;
          const subSignedIn = !cliAcc ? true
            : (!cliAcc.isUnavailable?.('gemini') && !cliAcc.signingIn?.has('gemini') && !cliAcc.logins?.has('gemini') && ['connected', 'ready'].includes(geminiAuth));
          const sub = quotaFor(quotas, activeModelId, 'gemini');
          const subVals = [sub?.remaining, sub?.secondary?.remaining].filter((v) => typeof v === 'number' && Number.isFinite(v));
          const subConfirmedReady = subSignedIn && subVals.length > 0 && Math.min(...subVals) > 0;
          if (subConfirmedReady) {
            this.pendingCapDecision = false;
            this.post({ type: 'notice', text: `Gemini API key (${keyTag}) ${capPhrase} — continuing on Antigravity subscription.` });
            void this.startTurn({ text: 'continue', modelId: nextModelId, skipApiKey: true })
              .catch((error) => log.error('queue', 'Could not continue on Antigravity subscription:', error));
            return;
          }
          pauseForCapHold();
        }).catch(() => {
          pauseForCapHold();
        });
        return;
      }
      if (event.reason === 'midTurn') this.pauseQueue(true);
      this.chat.capHold = hold;
      this.save();
      this.post({ type: 'apiCapHold', chatId: this.chat.id, ...hold });
      return;
    }
    if (event.type === 'thought' && this.activeAssistantMessage && !this.activeAssistantMessage.compact) {
      this.activeThought = recordThought(this.chat, this.activeThought, event, { reply: this.activeAssistantMessage });
    }
    if (event.type === 'delta' && this.activeAssistantMessage) {
      if (this._reattachReplaying && this._reattachDiskText && typeof event.text === 'string' && event.text.length > 0) {
        const remainingPrefix = this._reattachDiskText.slice(this._reattachReplayOffset || 0);
        if (remainingPrefix.length > 0) {
          if (remainingPrefix.startsWith(event.text)) {
            this._reattachReplayOffset = (this._reattachReplayOffset || 0) + event.text.length;
            return;
          }
          if (event.text.startsWith(remainingPrefix)) {
            this._reattachReplayOffset = this._reattachDiskText.length;
            event = { ...event, text: event.text.slice(remainingPrefix.length) };
            if (!event.text) return;
          } else {
            // Replay begins after disk checkpoint; stop prefix deduplication and stream normally.
            this._reattachDiskText = '';
            this._reattachReplayOffset = 0;
          }
        }
      }
      if (String(event.text || '')) this.activeThought = finishThought(this.chat, this.activeThought);
      this.activeAssistantMessage.text += event.text;
    }
    if (event.type === 'provider_notice' && this.activeAssistantMessage && !this.activeAssistantMessage.compact) {
      if (!recordProviderNotice(this.chat, event, this.activeAssistantMessage)) return;
      this.deps.chatStore.checkpoint(this.chat, { settled: this.settledCount(), delay: 50 });
    }
    if (event.type === 'plan' && Array.isArray(event.entries) && event.entries.length > 0) {
      const todo = formatAcpPlanAsTodo(event.entries);
      if (todo) {
        const isUpdate = Boolean(this._acpPlanToolId);
        if (!this._acpPlanToolId) this._acpPlanToolId = `acp-plan-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const allDone = todo.counts.total > 0 && todo.counts.done === todo.counts.total;
        this.handleStreamEvent({
          type: 'tool_start',
          update: isUpdate,
          toolId: this._acpPlanToolId,
          name: 'update_steps',
          command: todo.label,
          output: todo.text,
          done: allDone,
          agent: event.agent || this.turnAgent,
        });
      }
      return;
    }
    if (event.type === 'mode_change' && event.modeId) {
      this.post({ type: 'acpMode', chatId: this.chat.id, modeId: event.modeId, availableModes: event.availableModes, agent: event.agent });
      return;
    }
    if (event.type === 'available_commands') {
      return;
    }
    // `offset`: how much reply text came before this tool, so a reload shows them in order.
    if (event.type === 'tool_start') {
      if (!event.update) this.activeThought = finishThought(this.chat, this.activeThought);
      if (!Number.isFinite(event.startedAt)) event.startedAt = Date.now();
      const existing = (event.update || this._reattachReplaying) && event.toolId
        ? this.chat.messages.findLast((entry) => entry.role === 'tool' && entry.event?.toolId === event.toolId)
        : null;
      if (existing) {
        existing.event = { ...existing.event, ...event };
        existing.done = Boolean(event.done);
      } else {
        this.chat.messages.push({ role: 'tool', event, offset: this.activeAssistantMessage?.text.length, done: Boolean(event.done), ...(Number.isFinite(event.startedAt) ? { startedAt: event.startedAt } : {}) });
      }
      if (!event.done) {
        this.activeToolName = event.title || event.name || null;
        this.deps.onActivityChanged?.();
        const cadStart = detectCadActivityStart(event, this.cadLiveTracker);
        if (cadStart) {
          this.post({ type: 'liveCadProgress', chatId: this.chat.id, ...cadStart });
        }
      }
    }
    if (event.type === 'question_required' && event.deferred) {
      this.activeThought = finishThought(this.chat, this.activeThought);
      event.modelId = this.activeAssistantMessage?.modelId || getAvailableModels().find(option => option.agent === event.agent && option.label === this.activeAssistantMessage?.modelLabel)?.id || this.chat.modelId;
      this.chat.messages.push({ role: 'tool', event, offset: this.activeAssistantMessage?.text.length, done: true });
      this.save();
    }
    // Results and failed steps survive reloads along with their text position.
    if (event.type === 'tool_end') {
      this.activeToolName = null;
      this.deps.onActivityChanged?.();
      recordToolEnd(this.chat, event);
      const step = event.toolId ? this.chat.messages.findLast((entry) => entry.role === 'tool' && entry.event?.toolId === event.toolId) : null;
      const mergedTool = { ...(step?.event || {}), ...event };
      const live = detectLivePreview(mergedTool, this.previewTracker);
      if (live) {
        void probeLoopbackLive(live.url).then((isLive) => {
          if (!isLive) return; // never flash a dead Live Preview card when a tool merely printed a loopback URL string
          event.livePreview = live;
          if (step?.event) { step.event.livePreview = live; this.save(); }
          if (live.autoOpen && this.deps.livePreview) {
            const viewColumn = this.host?.panel?.sidebar ? vscode.ViewColumn.One : vscode.ViewColumn.Beside;
            this.deps.livePreview.open({ ...live, preserveFocus: true, viewColumn });
          }
          this.post({ type: 'livePreview', chatId: this.chat.id, ...live, live: true });
          this.deps.livePreviewWatch?.watch(live.url, { chatId: this.chat.id });
        }).catch(() => {});
      }
      const cwd = this.streamEngine?.cwd || this.deps.projects?.get(this.chat.projectId)?.root || this.deps.workspaceDir;
      const cadArtifact = detectCadArtifact(mergedTool, this.cadLiveTracker, cwd);
      if (cadArtifact) {
        this.post({ type: 'liveCadUpdate', chatId: this.chat.id, ...cadArtifact });
        if (cadArtifact.kind === '3d') void this.deps.stageManager?.updateCadIfOpen?.(cadArtifact);
      } else if (this.cadLiveTracker?.hasSession && this.cadLiveTracker.activeTools.size === 0) {
        const rawErr = event.error
          ? (typeof event.error === 'string' && event.error.trim()
            ? event.error.trim()
            : String(mergedTool.output || '').trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' '))
          : '';
        const errorText = rawErr ? rawErr.slice(0, 220) : '';
        this.post({ type: 'liveCadProgress', chatId: this.chat.id, active: false, error: Boolean(event.error), ...(errorText ? { errorText } : {}) });
      }
    }
    if (event.type === 'turn_complete') {
      this._acpPlanToolId = null;
      this.activeToolName = null;
      if (this.cadLiveTracker?.hasSession) {
        this.post({ type: 'liveCadProgress', chatId: this.chat.id, active: false, settled: true, interrupted: Boolean(event.interrupted) });
      }
      this.cadLiveTracker = createCadLiveTracker();
      this.activeThought = finishThought(this.chat, this.activeThought, { interrupted: Boolean(event.interrupted) });
      for (const entry of this.chat.messages) {
        const startedAt = entry.startedAt ?? entry.event?.startedAt;
        if (entry.role === 'tool' && entry.done === false && !Number.isFinite(entry.durationMs) && Number.isFinite(startedAt)) {
          entry.durationMs = Math.max(0, Date.now() - startedAt);
          if (entry.event) entry.event.durationMs = entry.durationMs;
        }
      }
    }
    // A background chat waiting on you shows as "Needs input" in Manage Chats.
    if ((event.type === 'approval_required' || event.type === 'question_required') && !event.deferred) {
      if (event.actionId && this.pending.has(event.actionId)) return;
      this.pending.set(event.actionId, event);
      this.deps.notifyHistory();
    }
    if (event.type === 'approval_cancelled') { this.pending.delete(event.actionId); this.deps.onActivityChanged?.(); }
    let compacted = null;
    let autoCompact = null;
    let contextEstimate = null;
    let undoCount = 0;
    let combinedOutcome = null;
    let spilledToApi = false;
    if (event.type === 'turn_complete' && this.activeAssistantMessage) {
      const reply = this.activeAssistantMessage;
      delete reply.inProgress;
      delete reply.hostPid;
      const summary = reply.text.trim();
      const previousContext = reply.compactPreviousContext;
      delete reply.compactPreviousContext;
      if (reply.compact && !event.interrupted && summary && !/^(Claude|Gemini|Codex|Copilot) error:/.test(summary)) {
        // The summary is the new starting point: no session id, so the next
        // turn opens a fresh session briefed from this checkpoint on.
        reply.checkpoint = true;
        this.chat.sessions = { ...this.chat.sessions, [reply.agent]: {} };
        reply.retainedTokens = Math.min(getChatHandoffMod().COMPACT_TARGET_TOKENS, estimateTokens(buildHandoff(this.chat.messages.slice(checkpointStart(this.chat.messages)), reply.agent)));
        // The latest checkpoint subsumes earlier hidden context. Keep saved
        // chat files bounded across repeated compactions.
        for (const message of this.chat.messages) if (message !== reply && message.checkpoint) delete message.compactContext;
        compacted = { agent: reply.agent, tokens: reply.retainedTokens, limit: contextLimitOf(reply.agent, previousContext), model: previousContext?.model, estimated: true };
        this.chat.context = compacted;
      } else if (reply.compact) {
        contextEstimate = previousContext || { agent: reply.agent, tokens: 0, estimated: true };
        this.chat.context = contextEstimate;
      } else if (
        this.chat.context?.agent === reply.agent
        && compactionPolicy.shouldAutoCompact({
          tokens: this.chat.context.tokens,
          limit: contextLimitOf(reply.agent, this.chat.context),
          thresholdPercent: vscode.workspace.getConfiguration('aiChatPanel').get('autoCompactThresholdPercent', 90),
          nativeAutoCompacts: providers.autoCompacts(reply.agent),
          interrupted: Boolean(event.interrupted),
        })
      ) {
        autoCompact = getAvailableModels().find((entry) => entry.agent === reply.agent && entry.label === reply.modelLabel) || defaultModel(reply.agent);
      }
    }
    if (event.type === 'turn_complete') {
      // The chime every agent plays in its own UI; a Windows toast too when you're in another app.
      if (!event.interrupted && this.activeAssistantMessage) {
        const reply = this.activeAssistantMessage;
        // One chime for a run of turns: only after the last one you queued (the window's queue strip, or a message
        // waiting here), never for a scheduled prompt, which is not something you are waiting on.
        const more = this.queue.some((next) => !next.scheduled);
        const scheduled = Boolean(this.chat.messages.findLast((entry) => entry.role === 'user')?.scheduled);
        if (!reply.compact && !more) this.deps.notify?.(reply.agent, textAfterLastTool(reply, this.chat.messages), this.chat.title || this.chat.messages.find((entry) => entry.role === 'user')?.text?.slice(0, 40), { chime: !scheduled });
        // Opt-in droid voice (docs/clanker-controller-mascot-spec.md §4): same moments as the chime, played by the window itself.
        if (!reply.compact && !more && !scheduled && vscode.workspace.getConfiguration('aiChatPanel').get('droidSounds', false)) this.post({ type: 'droid', kind: /^(Claude|Gemini|Codex) error:/.test(reply.text.trim()) ? 'warn' : 'done' });
        if (reply.agent === 'codex' && !reply.compact && this.chat.context?.estimated) {
          this.chat.context.tokens = Math.min(contextLimitOf('codex', this.chat.context), this.chat.context.tokens + estimateTokens(reply.text));
          contextEstimate = this.chat.context;
        }
      }
      if (this.activeAssistantMessage) this.activeAssistantMessage.at = new Date().toISOString();
      if (this.activeAssistantMessage && event.totalTokens) this.activeAssistantMessage.tokens = event.totalTokens; // P17-V
      if (this.activeAssistantMessage && event.usage) this.activeAssistantMessage.usage = event.usage;
      // API value: this turn's tokens at API prices join the chat's total, which a compaction never resets (same chat).
      const meter = this.deps.getCostMeter?.();
      const paidKey = this.turnPaidKeySpend;
      this.turnPaidKeySpend = null;
      const telemetryAgent = this.activeAssistantMessage?.agent || event.agent || this.turn?.agentId || this.turnAgent || null;
      const measuredTurnUsage = (event.usage || event.totalTokens)
        ? (telemetryAgent === 'gemini' ? agyTurnUsage(this.chat.messages, this.activeAssistantMessage, event.usage, event.totalTokens) : (event.usage || event.totalTokens))
        : null;
      let measuredTurnCostUsd = (Number.isFinite(event.costUsd) && event.costUsd > 0) ? event.costUsd : null;
      if (meter && (event.costUsd || event.usage || event.totalTokens || paidKey)) {
        const turnAgent = telemetryAgent || 'claude';
        const turnModel = this.turnModel || defaultModel(turnAgent)?.model || this.chat.modelId;
        // Antigravity reports the conversation's running total: this turn is what rose since its previous reply.
        const turnUsage = measuredTurnUsage;
        const computed = (event.costUsd || event.usage || event.totalTokens) ? meter.turnCost({ model: turnModel, reportedUsd: event.costUsd, usage: turnUsage }) : null;
        const cost = paidKey
          ? (!paidKey.estimated && paidKey.usd > 0
            ? { usd: paidKey.usd, source: 'apiKey' }
            : { usd: computed?.usd > 0 ? computed.usd : (paidKey.usd || 0), source: computed?.usd > 0 ? computed.source : 'estimated' })
          : computed;
        const billing = paidKey ? 'apiKey' : 'subscription';
        this.chat.apiCostUsd = (this.chat.apiCostUsd || 0) + (cost?.usd || 0);
        this.chat.apiCostV = getApiCostMod().LEDGER_VERSION;
        if (this.activeAssistantMessage && cost) this.activeAssistantMessage.apiCost = { usd: cost.usd, source: cost.source, model: turnModel, ...(paidKey ? { billing: 'apiKey', apiKeyId: paidKey.keyId } : {}) };
        if (cost && cost.source !== 'estimated' && Number.isFinite(cost.usd) && cost.usd > 0) measuredTurnCostUsd = cost.usd;
        meter.record(turnAgent, cost, { billing });
        if (!cost && turnModel) void meter.refreshPrices([turnModel]); // a model the tables did not know yet
      }
      event.chatCostUsd = this.chat.apiCostUsd;
      // The model said its limit is used up: what is queued for it would only fail one after another, so it becomes scheduled
      // prompts for the reset, in the same order (and goes out one after another then, as ordinary queued ones).
      const reply = this.activeAssistantMessage;
      const limitNotice = this.limitNotice || (isLimitNotice(reply?.text) ? reply.text : null);
      this.limitNotice = null;
      const upstreamFailure = this.upstreamFailure;
      const upstreamRetried = this.upstreamRetried;
      this.upstreamFailure = null;
      this.upstreamRetried = false;
      const outage = !event.interrupted && reply && !reply.compact ? accessFailure(reply.text) : null;
      if (outage) this.pipeline = null;
      const accounts = this.deps.cliAccounts || this.deps.authGate?.accounts;
      const alternatives = outage && this.turn?.auto && accounts
        && accounts.autoAgents(favoriteAgents(accounts.enabledAgents()).filter(agent => agent !== reply.agent));
      if (alternatives?.length) {
        if (outage.kind === 'auth') accounts.markSignedOut(reply.agent, outage.detail);
        else void accounts.markUnavailable(reply.agent, outage);
        this.queueAccessRetry({ ...this.resendAfterAuth(reply), modelId: 'auto' });
      } else if (outage?.kind === 'blocked') {
        this.pauseQueue(true);
        const resend = this.resendAfterAuth(reply);
        this.queue.unshift({ id: crypto.randomUUID(), ...resend, attachments: resend.attachments || [], queued: true });
        this.queueChanged();
        void this.deps.cliAccounts?.markUnavailable(reply.agent, outage);
        this.post({ type: 'notice', text: `${outage.reason} The provider rejected the request before a normal API response. This does not establish that your login expired. Queue paused; the failed task is kept first and no follow-up will be sent automatically. Check https://status.claude.com/ before allowing a retry and resuming the queue.` });
      } else if (outage?.kind === 'auth' && this.deps.authGate) this.holdForAuth(reply.agent, this.deps.authGate.expired(reply.agent, outage.detail), this.resendAfterAuth(reply));
      else if (outage) { this.pauseQueue(true); void this.deps.cliAccounts?.markUnavailable(reply.agent, outage); }
      else if (!event.interrupted && /\bexited with code [1-9]/i.test(reply?.text || '')) {
        void this.deps.cliAccounts?.check();
        // A CLI that cannot start fails every prompt behind it the same way: hold the queue instead of burning it.
        if (/\bexited with code 12[67]\b/i.test(reply.text) || launchFailure(reply.text)) {
          if (this.queue.length || this.hasPendingScheduled()) {
            this.pauseQueue(true);
            this.post({ type: 'notice', text: `${providers.get(reply.agent)?.name || reply.agent} could not start. Queue paused with your queued prompts unchanged; fix the install, then resume.` });
          }
        }
      }
      const prevConnectionRetry = this.activeConnectionRetry;
      this.activeConnectionRetry = null;
      const isVerifyError = upstreamFailure?.kind === 'verify';
      const connectionError = !event.interrupted && reply && !reply.compact && !outage && !limitNotice && !isVerifyError
        ? (upstreamFailure
          || networkFailure(reply.text)
          || (upstreamRetried && !String(reply.text || '').trim()
            ? { agent: reply.agent, kind: 'upstream', retries: this.connectionRetryConfig().immediateMs.length, detail: `${reply.agent} disconnected after automatic retries.` }
            : null))
        : null;
      if (isVerifyError) {
        this.pipeline = null;
        const hasPendingScheduled = Boolean(this.deps.schedulerQueue?.tasks?.some(task => task.status === 'pending' && task.chatId === this.chat.id));
        if (this.queue.length || hasPendingScheduled) {
          this.pauseQueue(true);
          this.post({ type: 'notice', text: `${providers.get(reply.agent)?.name || reply.agent} requires account verification before continuing. Queue paused with your queued prompts unchanged.` });
        }
      } else if (connectionError) {
        this.pipeline = null;
        const retryTurn = this.resendAfterAuth(reply);
        const hasPendingScheduled = Boolean(this.deps.schedulerQueue?.tasks?.some(task => task.status === 'pending' && task.chatId === this.chat.id));
        const hadQueue = Boolean(this.queue.length || hasPendingScheduled);
        const { immediateMs, pollMs } = this.connectionRetryConfig();
        const engineExhausted = Boolean(upstreamRetried || (Number(connectionError.retries) >= immediateMs.length));
        const immediateUsed = prevConnectionRetry
          ? prevConnectionRetry.immediateUsed
          : (engineExhausted ? immediateMs.length : 0);
        const scheduled = this.scheduleConnectionRetry({
          retryTurn,
          agent: reply.agent,
          kind: connectionError.kind === 'network' ? 'offline' : (connectionError.kind || 'upstream'),
          detail: connectionError.detail,
          immediateUsed,
          pollCount: prevConnectionRetry?.pollCount || 0,
          resumeQueue: Boolean(prevConnectionRetry?.resumeQueue || hadQueue),
          startedAt: prevConnectionRetry?.startedAt || null,
        });
        if (!upstreamFailure && !prevConnectionRetry) {
          const isNet = connectionError.kind === 'network';
          if (isNet && connectionError.onlyLine) reply.text = '';
          if (isNet || !String(reply.text || '').trim()) {
            this.post({ type: 'upstream_error', kind: isNet ? 'offline' : 'upstream', agent: reply.agent, detail: connectionError.detail, replaceReply: Boolean(isNet && connectionError.onlyLine), retryTurn, autoRetry: scheduled ? this.connectionRetryPayload(scheduled) : null });
          }
        }
        if (hadQueue) {
          this.pauseQueue(true);
          if (!prevConnectionRetry) {
            const name = providers.get(reply.agent)?.name || reply.agent;
            const reason = connectionError.detail ? `: ${connectionError.detail}` : '';
            const hint = scheduled
              ? (scheduled.phase === 'immediate'
                ? `auto-retrying in ${formatRetryDelay(scheduled.delayMs)} (${scheduled.attempt}/${scheduled.immediateMax}), then every ${formatRetryDelay(pollMs)}`
                : `auto-retrying every ${formatRetryDelay(pollMs)} until back online`)
              : 'retry or resume when back online';
            this.post({ type: 'notice', text: `Connection error (${name}${reason}). Queue paused with your queued prompts unchanged — ${hint}.` });
          }
        }
      } else if (!event.interrupted && reply && !reply.compact && !outage && !limitNotice && this.deps.checkOnline) {
        const cliErr = cliErrorLine(reply.text);
        if (cliErr) void this.catchOfflineError(reply, cliErr.line, cliErr.onlyLine);
        else if (prevConnectionRetry) {
          this.post({ type: 'connectionRetryState', chatId: this.chat.id, active: false, reason: 'succeeded' });
          if (prevConnectionRetry.resumeQueue && this.queuePaused) {
            this._resumingFromConnectionRetry = true;
            try { this.pauseQueue(false); } finally { this._resumingFromConnectionRetry = false; }
          }
        }
      } else if (prevConnectionRetry && !event.interrupted && !outage && !limitNotice) {
        this.post({ type: 'connectionRetryState', chatId: this.chat.id, active: false, reason: 'succeeded' });
        if (prevConnectionRetry.resumeQueue && this.queuePaused) {
          this._resumingFromConnectionRetry = true;
          try { this.pauseQueue(false); } finally { this._resumingFromConnectionRetry = false; }
        }
      }
      const autoContinue = vscode.workspace.getConfiguration('aiChatPanel').get('autoContinueOnLimit', true);
      const limitModel = reply && limitNotice ? getAvailableModels().find(option => option.agent === reply.agent && option.label === reply.modelLabel) || modelOption(reply.modelId) : null;
      const apiPool = this.deps.geminiApiKeys || require('./lib/gemini-api-keys.ts').getCurrent();
      const replyIndex = reply ? this.chat.messages.indexOf(reply) : -1;
      const replyUser = replyIndex > 0 && this.chat.messages[replyIndex - 1]?.role === 'user' ? this.chat.messages[replyIndex - 1] : null;
      const spillSource = replyUser?.scheduled ? 'scheduled' : replyUser?.queued ? 'queued' : this.autoTurn(reply) ? 'auto' : 'manual';
      // If an API-key turn itself hit an upstream Google 429 / project spending cap, cool that key down so the next key can take over.
      const apiKeyExhausted = Boolean(!event.interrupted && reply && !reply.compact && limitNotice && reply.agent === 'gemini' && paidKey?.keyId && apiPool);
      if (apiKeyExhausted) void apiPool.markExhausted?.(paidKey.keyId, { reason: limitNotice });
      const canSpillToApi = Boolean(!event.interrupted && reply && !reply.compact && limitNotice && reply.agent === 'gemini'
        && apiPool?.autoSwitch && apiPool.hasAvailableBudget(limitModel?.model || limitModel?.id, { source: spillSource }));
      const spillCandidate = canSpillToApi ? apiPool.pick({ excludeId: paidKey?.keyId || null }) : null;
      const turnAccountAtEnd = this.turnAccountId;
      const fallbackAfterLimit = () => {
        if (this.autoTurn(reply)) {
          void this.rerouteAfterLimit(reply, limitNotice, { autoContinue, modelId: limitModel?.id, account: turnAccountAtEnd });
          return;
        }
        void this.recordLimit(reply.agent, limitModel, limitNotice, turnAccountAtEnd);
        if (!autoContinue && (this.queue.length || this.hasPendingScheduled())) this.pauseQueue(true);
        void this.scheduleQueuedUntilReset(reply.agent, limitNotice, {
          continueTask: autoContinue,
          modelId: getAvailableModels().find(option => option.agent === reply.agent && option.label === reply.modelLabel)?.id,
          unrun: autoContinue ? this.unrunPrompt(reply) : null,
        });
      };
      if (spillCandidate) {
        spilledToApi = true;
        if (!paidKey) void this.recordLimit(reply.agent, limitModel, limitNotice, turnAccountAtEnd);
        const unrun = this.unrunPrompt(reply);
        const nextPrompt = unrun?.text || 'continue';
        const oldKey = paidKey ? apiPool?.keys?.find((k) => k.id === paidKey.keyId) : null;
        const oldTag = oldKey?.hint ? `…${oldKey.hint}` : (oldKey?.label || 'API key');
        const spillVersion = this.startVersion;
        const nextAttachments = safeAttachmentPaths(this.deps, unrun?.attachments);
        this.pendingCapDecision = true;
        void (async () => {
          try {
            const picked = typeof apiPool.pickHealthy === 'function'
              ? await apiPool.pickHealthy({ excludeId: paidKey?.keyId || null })
              : { key: spillCandidate, rejected: [] };
            if (this.disposed || this.startVersion !== spillVersion || this.turn || this.starting) return;
            const spillKey = picked?.key || null;
            if (spillKey) {
              const tag = spillKey.hint ? `…${spillKey.hint}` : (spillKey.label || 'API key');
              this.post({
                type: 'notice',
                text: paidKey
                  ? `Gemini API key (${oldTag}) hit its Google rate/spend limit — continuing on Gemini API key (${tag}).`
                  : `Antigravity subscription quota reached — continuing on Gemini API key (${tag}).`,
              });
              await this.startTurn({
                text: nextPrompt,
                modelId: limitModel?.id || this.chat.modelId,
                attachments: nextAttachments,
                apiKeyId: spillKey.id,
                ...(replyUser?.scheduled ? { scheduled: true } : {}),
                ...(replyUser?.queued ? { queued: true } : {}),
              });
              return;
            }
            // Every candidate API key failed Google AI Studio preflight (e.g. AI Studio monthly spend cap reached):
            // report it clearly and fall back to normal limit handling instead of switching onto a dead key.
            const rejected = picked?.rejected || [];
            if (rejected.length) {
              const first = rejected[0];
              const rejTag = first.hint ? `…${first.hint}` : (first.label || 'API key');
              this.post({
                type: 'notice',
                text: `Cannot spill to Gemini API key (${rejTag}) — Google AI Studio cap/quota already reached: ${first.reason}`,
              });
            }
            fallbackAfterLimit();
          } catch (error) {
            log.error('queue', 'Could not continue on Gemini API key:', error);
            fallbackAfterLimit();
          } finally {
            this.pendingCapDecision = false;
          }
        })();
      } else if (!event.interrupted && reply && !reply.compact && limitNotice) {
        fallbackAfterLimit();
      }
      undoCount = this.recordUndo(this.activeAssistantMessage);
      const finishedPlanMode = Boolean(this.turnPlanMode && !event.interrupted && this.activeAssistantMessage?.text?.trim());
      const finishedRepoTrusted = Boolean(this.turnRepoTrusted);
      this.turnPlanMode = false;
      if (this.turnCombinedSources && this.activeAssistantMessage && !event.interrupted) {
        const outcome = queueCompress.parseCombinedOutcome(this.activeAssistantMessage.text, this.turnCombinedSources);
        if (outcome.items.some((item) => item.status !== 'unknown')) {
          this.activeAssistantMessage.combinedOutcome = outcome;
          combinedOutcome = outcome;
        }
      }
      this.turnCombinedSources = null;
      this.continuePipeline(event, this.activeAssistantMessage);
      if (event.interrupted && this.activeAssistantMessage) {
        this.activeAssistantMessage.interrupted = true;
        if (event.capStop) {
          this.activeAssistantMessage.interruptionReason = 'api_cap';
          event.interruptionReason = 'api_cap';
        }
      }
      if (this.activeAssistantMessage && !this.activeAssistantMessage.compact) {
        const endedAt = Date.now();
        const startedAt = this.turn?.startedAt ?? (replyUser?.at ? Date.parse(replyUser.at) : endedAt);
        const runAgent = telemetryAgent || this.activeAssistantMessage.agent || null;
        const runModelId = this.activeAssistantMessage.modelId || this.turnModelId || this.chat.modelId || null;
        const runModelOpt = modelOption(runModelId) || getAvailableModels().find((o) => o.agent === runAgent && o.label === this.activeAssistantMessage.modelLabel) || null;
        const runModel = this.turnModel || runModelOpt?.model || runModelId || null;
        const runModelLabel = this.activeAssistantMessage.modelLabel || this.turn?.modelLabel || runModelOpt?.label || runModel || null;
        const runAccountId = this.turnAccountId || null;
        const runAccountLabel = this.turnAccountLabel || null;
        const quotaLimited = Boolean(limitNotice || event.limitError || event.capStop || event.capBlocked);
        const timedOut = Boolean(event.timedOut || event.stopReason === 'timeout');
        const maxTurns = Boolean(event.maxTurns || event.stopReason === 'max_turns');
        const hasError = Boolean(event.error || outage || connectionError || (!event.interrupted && !quotaLimited && /\bexited with code [1-9]/i.test(this.activeAssistantMessage.text || '')));
        const stopDetail = quotaLimited
          ? (typeof limitNotice === 'string' ? limitNotice : (typeof event.limit === 'string' ? event.limit : null))
          : (outage?.reason || outage?.detail || connectionError?.detail || (typeof event.error === 'string' ? event.error : (event.error?.message || null)) || null);
        const latestQuotas = typeof cachedQuotas === 'function' ? cachedQuotas() : null;
        let quotaSnapshot = latestQuotas && runAgent ? quotaFor(latestQuotas, runModelOpt || runModelId, runAgent) : null;
        if (quotaLimited && typeof limitNotice === 'string') {
          const delayMs = resetsInMs(limitNotice);
          if (!quotaSnapshot || (typeof quotaSnapshot.remaining === 'number' && quotaSnapshot.remaining > 0)) {
            quotaSnapshot = {
              ...(quotaSnapshot || {}),
              remaining: 0,
              ...(Number.isFinite(delayMs) && delayMs > 0 ? { resetsAt: Math.round((endedAt + delayMs) / 1000) } : {}),
            };
          }
        }
        const concurrentRuns = countConcurrentAccountRuns(this.deps.chatWindowManager?.runs?.values() || [], this, {
          agent: runAgent,
          accountId: runAccountId || 'default',
        });
        const runTelemetry = buildRunTelemetry({
          startedAt,
          endedAt,
          agent: runAgent,
          model: runModel,
          modelLabel: runModelLabel,
          accountId: runAccountId,
          accountLabel: runAccountLabel,
          interrupted: Boolean(event.interrupted),
          error: hasError,
          quotaLimited,
          timedOut,
          maxTurns,
          stopReason: event.stopReason || (event.capStop ? 'api_cap' : null),
          stopDetail,
          tokenUsage: measuredTurnUsage,
          costUsd: measuredTurnCostUsd,
          quotaSnapshot,
          activeConcurrentRuns: concurrentRuns,
        });
        attachRunTelemetry(this.activeAssistantMessage, runTelemetry);
        event.runTelemetry = runTelemetry;
      }
      this.chat.lastRunAt = new Date().toISOString();
      this.chat.taskState = taskState(this.chat.messages);
      this.save({ settled: this.settledCount() });
      const finishedShareIntent = this.pendingShareIntent;
      this.pendingShareIntent = null;
      const finishedReplyText = this.activeAssistantMessage?.text || '';
      const finishedToolsCount = Array.isArray(this.activeAssistantMessage?.tools) ? this.activeAssistantMessage.tools.length : 0;
      const finishedPostTurnMeta = this.turnPostTurnMeta;
      const finishedBounceDepth = this.turnBounceDepth;
      const finishedModelId = this.turnModelId || this.chat.modelId || 'auto';
      this.turnPostTurnMeta = null;
      this.turnBounceDepth = 0;
      const finishedUserIndex = (() => {
        const turns = [...chatShare.completedTurns(this.chat.messages).keys()];
        return turns.length ? turns[turns.length - 1] : -1;
      })();
      this.activeAssistantMessage = null;
      this.turn = null;
      this.turnAccountId = null;
      this.turnAccountLabel = null;
      this.turnPeakConcurrentRuns = 1;
      this.pending.clear();
      if (this._reattachedDaemon) {
        const wasDraining = Boolean(this._reattachedDaemon.draining);
        this._reattachedDaemon = null;
        if (wasDraining) this.deps.onDaemonDrainChanged?.();
      }
      if (finishedPlanMode) this.pendingPlanReview = true;
      if (finishedShareIntent && !event.interrupted && finishedReplyText.trim() && finishedUserIndex >= 0) {
        const preview = chatShare.buildPostTurnPreview(finishedReplyText, { workspaceDir: this.deps.workspaceDir || '' });
        this.post({
          type: 'postTurnShareOffer',
          chatId: this.chat.id,
          turnIndex: finishedUserIndex,
          recipient: finishedShareIntent.handle,
          contact: finishedShareIntent.contact || null,
          preview: preview.text,
          redactedCount: preview.total,
          redactedCounts: preview.counts,
          replyOnly: true,
        });
      }
      if (undoCount && finishedRepoTrusted && this.deps.workspaceDir) {
        const trustStore = repoTrustFile(this.deps.sessionDir);
        const stillTrusted = !trustStore || repoTrust.checkRepoTrust(trustStore, this.deps.workspaceDir).trusted;
        if (stillTrusted) {
          const { hooks } = lifecycleHooks.loadHooks(this.deps.workspaceDir);
          const postVerdict = lifecycleHooks.evaluateHooks(hooks, { event: 'PostTurn', subject: String(undoCount), cwd: this.deps.workspaceDir, allowCommands: true });
          for (const out of postVerdict.outputs) {
            this.post({ type: 'notice', text: `Hook "${out.hook}" ${out.ok ? 'passed' : 'failed'}${out.output ? `: ${out.output.split('\n')[0]}` : '.'}` });
          }
        }
      }
      if (!event.interrupted && !autoCompact && !spilledToApi && !this.pipeline && !event.error && this.deps.postTurnStore) {
        this.runPostTurnCheck({
          undoCount,
          toolsCount: finishedToolsCount,
          replyText: finishedReplyText,
          postTurnMeta: finishedPostTurnMeta,
          bounceDepth: finishedBounceDepth,
          modelId: finishedModelId,
        });
      }
      const visualPostPassOn = typeof this.deps.visualUiPostPassEnabled === 'function'
        ? Boolean(this.deps.visualUiPostPassEnabled())
        : Boolean(vscode.workspace.getConfiguration('aiChatPanel').get('visualUiPostPass', false));
      if (visualPostPassOn && !event.interrupted && !event.error && reply && !reply.compact && !outage && !limitNotice && !connectionError && !spilledToApi && finishedReplyText.trim()) {
        this.runVisualUiPostPass({
          reply,
          promptText: replyUser?.text || '',
          originalText: finishedReplyText,
        });
      }
    }
    // Session IDs and tool boundaries are saved within moments, text and context during the turn even when no window shows it.
    // All go through the throttled, off-thread checkpoint: a full synchronous save of a long chat (stringify, fsync, parse of
    // the old file) used to stall the whole extension host at every tool call.
    const delay = event.type === 'session' ? 0 : event.type === 'tool_start' || event.type === 'tool_end' ? 50 : undefined;
    if (delay !== undefined || event.type === 'delta' || event.type === 'usage' || event.type === 'thought') this.deps.chatStore.checkpoint(this.chat, { settled: this.settledCount(), delay });
    if (event.type === 'session') this.retitle();
    this.postEvent(autoCompact ? { ...event, compacting: true } : event);
    if (combinedOutcome) this.post({ type: 'combinedOutcome', outcome: combinedOutcome });
    if (undoCount) { this.post({ type: 'undoOffer', count: undoCount, diff: this.turnDiffSummary || null }); this.turnDiffSummary = null; }
    if (this.pendingPlanReview) { this.pendingPlanReview = false; this.post({ type: 'planReviewOffer' }); }
    if (compacted || contextEstimate) this.post(usageEventOf(compacted || contextEstimate));
    // An agent past 90% of its window compacts before the next turn can overflow it.
    if (autoCompact) this.compact(autoCompact.agent, autoCompact);
    if (event.type === 'turn_complete' && !autoCompact && this.afterCompact) {
      const next = this.afterCompact;
      this.afterCompact = null;
      this.queue.unshift(next);
      this.queueChanged();
    }
    // The next queued message follows a finished turn; a Stop pauses the queue until the next one arrives.
    if (event.type === 'turn_complete' && !event.interrupted && !autoCompact && !this.afterCompact && !spilledToApi && !this.pendingCapDecision) setImmediate(() => this.drain());
    this.syncAwake();
    if (this.routineObservers?.size) {
      for (const observer of [...this.routineObservers]) {
        try { observer(event, this); } catch { /* ignore observer errors */ }
      }
    }
    if (event.type === 'turn_complete') {
      if (!this.disposed && this.activeCtlToken && this.activeCtlTokenSource === 'clankerd' && !this.streamEngine?.hasBackgroundAgents) {
        this.revokeCtlEnv();
      }
      this.deps.chatWindowManager.pruneWarmSessions?.(this);
      this.deps.chatWindowManager.release(this);
      this.deps.notifyHistory();
      // Drops out of Active Chats once the five minutes are up.
      setTimeout(() => this.deps.notifyHistory(), ACTIVE_WINDOW_MS + 1000).unref?.();
    }
  }

  /** Opt-in GENUI-02 visual UI post-pass: never runs unless aiChatPanel.visualUiPostPass is true. */
  runVisualUiPostPass({ reply, promptText, originalText }) {
    const mod = getGenUiPostPassMod();
    const gate = mod.shouldRunVisualPostPass(promptText, originalText);
    if (!gate.run) {
      log.info('genui-postpass', `skipped (${gate.reason}) latencyMs=0`);
      return;
    }
    const cfg = vscode.workspace.getConfiguration('aiChatPanel');
    const model = typeof this.deps.visualUiPostPassModel === 'function'
      ? String(this.deps.visualUiPostPassModel() || mod.DEFAULT_POSTPASS_MODEL)
      : String(cfg.get('visualUiPostPassModel', mod.DEFAULT_POSTPASS_MODEL) || mod.DEFAULT_POSTPASS_MODEL);
    let complete = typeof this.deps.visualUiPostPassComplete === 'function' ? this.deps.visualUiPostPassComplete : null;
    if (!complete && this.deps.routing?.router) {
      const router = this.deps.routing.router;
      const { config: routingConfig, privateProject } = getRoutingMod();
      const useLocal = Boolean(router.getLocalModel?.());
      const projectMeta = {
        project: this.chat.projectId || this.deps.workspaceDir,
        project_aliases: [this.deps.workspaceDir, this.deps.projects?.get(this.chat.projectId)?.name].filter(Boolean),
      };
      if (!useLocal && privateProject(projectMeta, routingConfig(router.getConfig()))) {
        log.info('genui-postpass', 'skipped (private_project) latencyMs=0');
        return;
      }
      complete = (payload) => router.call('groq', payload);
    }
    if (!complete) {
      log.info('genui-postpass', 'skipped (no_completer) latencyMs=0');
      return;
    }
    void mod.runVisualPostPass({
      prompt: promptText,
      reply: originalText,
      enabled: true,
      model,
      complete,
    }).then((result) => {
      log.info('genui-postpass', `applied=${result.applied} reason=${result.reason} latencyMs=${result.latencyMs}${result.blockTypes.length ? ` types=${result.blockTypes.join(',')}` : ''}`);
      if (!result.applied || this.disposed || reply.text !== originalText) return;
      reply.text = result.text;
      reply.visualUiPostPass = {
        applied: true,
        latencyMs: result.latencyMs,
        reason: result.reason,
        blockTypes: result.blockTypes,
      };
      this.save();
      this.post({ type: 'visualUiPostPass', chatId: this.chat.id, text: result.text, originalText });
    }).catch((err) => {
      log.warn('genui-postpass', `failed: ${err?.message || err}`);
    });
  }

  /** Evaluates and runs per-project POSTTURN-01 checks (Command with bounded auto-fix, or Skill with zero self-recursion). */
  runPostTurnCheck({ undoCount, toolsCount, replyText, postTurnMeta, bounceDepth, modelId }) {
    const store = this.deps.postTurnStore;
    if (!store) return;
    const projectId = this.chat.projectId || 'default';
    const legacyVerifyCommand = vscode.workspace.getConfiguration('aiChatPanel').get('verifyCommand', '');
    const config = store.resolveForProject(projectId, { legacyVerifyCommand });
    const turnSummary = {
      editedFiles: undoCount,
      toolCalls: toolsCount,
      replyText,
      interrupted: false,
      failed: false,
      postTurnMeta,
      bounceDepth,
    };
    const plan = postTurnChecks.planPostTurnAction({ config, turnSummary, bounceDepth });
    if (plan.action === 'none') return;

    if (plan.action === 'enqueue-skill') {
      this.post({ type: 'notice', text: `Running post-turn skill "${plan.skill}"…` });
      const turn = {
        id: crypto.randomUUID(),
        text: plan.prompt,
        promptTitle: `After turn: ${plan.skill}`,
        modelId,
        attachments: [],
        queued: true,
        priority: true,
        postTurnMeta: plan.meta,
      };
      this.queue.unshift(turn);
      this.queueOrder.unshift(`turn:${turn.id}`);
      this.queueChanged();
      return;
    }

    if (plan.action === 'run-command') {
      const context = this.chat.projectId
        ? this.deps.projects?.context(this.chat.projectId, { worktree: this.chat.worktree, allowMissing: true })
        : null;
      const cwd = context?.workspaceDir || this.deps.workspaceDir || process.cwd();
      const checkVersion = this.startVersion;
      this.runningPostTurnCheck = true;
      this.post({ type: 'postTurnCheckState', chatId: this.chat.id, status: 'running', mode: 'command', command: plan.command });
      void postTurnChecks.runPostTurnCommand(plan.command, { cwd }).then((cmdResult) => {
        this.runningPostTurnCheck = false;
        if (this.disposed || this.startVersion !== checkVersion) return;
        this.post({
          type: 'postTurnCheckState',
          chatId: this.chat.id,
          status: cmdResult.ok ? 'passed' : 'failed',
          mode: 'command',
          command: plan.command,
          exitCode: cmdResult.exitCode,
          timedOut: cmdResult.timedOut,
          durationMs: cmdResult.durationMs,
        });
        const firstLine = String(cmdResult.output || '').split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 140) || '';
        if (cmdResult.ok) {
          this.post({ type: 'notice', text: `Post-turn check "${plan.command}" passed (${(cmdResult.durationMs / 1000).toFixed(1)}s).` });
        } else {
          const reason = cmdResult.timedOut ? 'timed out' : `exit ${cmdResult.exitCode ?? '?'}`;
          this.post({ type: 'notice', text: `Post-turn check "${plan.command}" failed (${reason})${firstLine ? `: ${firstLine}` : '.'}` });
        }
        const followUp = postTurnChecks.planPostTurnAction({ config, turnSummary, bounceDepth, commandResult: cmdResult });
        if (followUp.action === 'enqueue-fix' && !this.turn && !this.starting) {
          const turn = {
            id: crypto.randomUUID(),
            text: followUp.prompt,
            promptTitle: `Post-turn fix (${followUp.meta.bounceIndex}/${config.maxBounces})`,
            modelId,
            attachments: [],
            queued: true,
            priority: true,
            postTurnMeta: followUp.meta,
          };
          this.queue.unshift(turn);
          this.queueOrder.unshift(`turn:${turn.id}`);
          this.queueChanged();
        }
        void this.drain();
      }).catch((error) => {
        this.runningPostTurnCheck = false;
        log.warn('post-turn', 'Post-turn command failed to run:', error?.message || error);
        if (!this.disposed) {
          this.post({ type: 'postTurnCheckState', chatId: this.chat.id, status: 'failed', mode: 'command', command: plan.command });
          void this.drain();
        }
      });
    }
  }
}

/**
 * One floating chat window (a `vscode.WebviewPanel`, opened via
 * ChatWindowManager). Shows one ChatRun at a time; switching chats detaches
 * the old run without stopping it, so several agents can work at once in one
 * window or across many (P13-J).
 */
/** Webview messages sent too often (each keystroke, each scroll) to be worth a debug line each. */
const QUIET_MESSAGES = new Set(['composerActivity', 'saveDraft', 'saveScroll', 'requestQuotas', 'requestFleet', 'requestApiValue', 'requestSkills', 'readSkillEntry', 'windowActive']);

/**
 * Shared dispatcher for webview messages handled identically (modulo reply target / fork
 * navigation) by both `ChatWindowHost` and `LauncherViewProvider`.
 * Returns `{ handled: false }` when `message.type` is host-specific, or `{ handled: true, pending }`.
 */
function handleSharedHistoryAndSettingsMessage(message, ctx) {
  const { owner, deps } = ctx;
  const mgr = deps?.chatWindowManager;
  switch (message.type) {
    case 'stopChat': mgr.runs.get(message.id)?.stop(); return { handled: true };
    case 'requestHistory': ctx.postHistory(); return { handled: true };
    case 'searchHistory': {
      const query = typeof message.query === 'string' ? message.query.slice(0, 500) : '';
      const requestId = message.requestId;
      owner.historySearchAbort?.abort();
      if (!query.trim()) {
        owner.historySearchAbort = null;
        ctx.postMessage({ type: 'historySearchResults', requestId, query: '', matches: {} });
        return { handled: true };
      }
      const controller = new AbortController();
      owner.historySearchAbort = controller;
      void mgr.searchHistory(query, { signal: controller.signal }).then((matches) => {
        if (controller.signal.aborted || owner.historySearchAbort !== controller) return;
        ctx.postMessage({ type: 'historySearchResults', requestId, query, matches });
      }).catch(() => {});
      return { handled: true };
    }
    case 'chatShare': return { handled: true, pending: ctx.activeChatHost().handleChatShare(message) };
    case 'popOutChat': if (typeof message.id === 'string' && message.id) mgr.open(message.id, { detached: true }); return { handled: true };
    case 'deleteChat': return { handled: true, pending: mgr.deleteChat(message.id, { scope: message.scope }) };
    case 'restoreDeletedChat': mgr.restoreDeletedChat(message.id); return { handled: true };
    case 'purgeDeletedChat': mgr.purgeDeletedChat(message.id); return { handled: true };
    case 'emptyDeletedChats': mgr.emptyDeletedChats(); return { handled: true };
    case 'renameChat': deps.renameChat(message.id, message.title); return { handled: true };
    case 'pinChat': return { handled: true, pending: mgr.pinChat(message.id, message.pinned) };
    case 'renameChatFolder': return { handled: true, pending: mgr.renameChatFolder(message.id, message.name) };
    case 'deleteChatFolder': return { handled: true, pending: mgr.deleteChatFolder(message.id) };
    case 'pinChatFolder': return { handled: true, pending: mgr.pinChatFolder(message.id, message.pinned) };
    case 'setChatFolder': return { handled: true, pending: mgr.setChatFolder(message.chatId, message.folderId) };
    case 'setChatCategory': return { handled: true, pending: mgr.pickChatCategory(message.id) };
    case 'setDetailLevel': setDetailLevelEverywhere(mgr.hosts, message.level); return { handled: true };
    case 'setMediaVolume': setMediaVolumeEverywhere(mgr.hosts, message.volume); return { handled: true };
    case 'setUsageRingVisibility': {
      const clean = sanitizeUsageRingVisibility(message.value);
      void vscode.workspace.getConfiguration('aiChatPanel').update('usageRingVisibility', clean, vscode.ConfigurationTarget.Global);
      for (const host of mgr.hosts || []) void host.panel.webview.postMessage({ type: 'usageRingVisibility', value: clean });
      return { handled: true };
    }
    case 'requestQuotas': return { handled: true, pending: ctx.requestQuotas() };
    case 'requestSchedulerQueue': return { handled: true, pending: ctx.pushSchedulerQueue() };
    case 'cancelScheduledTask':
      return message.taskId
        ? { handled: true, pending: Promise.resolve(deps.schedulerQueue.dequeue(message.taskId)).then(() => ctx.afterCancelScheduledTask()) }
        : { handled: true };
    case 'unscheduleToComposer': return { handled: true, pending: ctx.activeChatHost().takeScheduledTask(message.taskId, false, message.chooseModel === true) };
    case 'dispatchNowWithAutoRoute': return { handled: true, pending: ctx.activeChatHost().takeScheduledTask(message.taskId, true) };
    case 'forkChat': {
      const source = (ctx.preferLiveRun ? mgr.runs.get(message.id)?.chat : null) || deps.chatStore.load(message.id);
      if (!source) return { handled: true };
      const saveAndOpen = async (head = null) => {
        const fork = deps.chatStore.save({
          ...deps.chatStore.create(), projectId: source.projectId, forkedFrom: source.id,
          ...(head?.isGit && head.sha ? { forkedAtCommit: head.sha, gitCommit: head.sha } : {}),
          ...(head?.isGit && head.branch ? { gitBranch: head.branch } : {}),
          messages: (source.messages || []).map((entry) => ({ ...entry })),
        });
        await ctx.openForkedChat(fork.id);
        ctx.postHistory();
      };
      if (ctx.forkWorkspaceDir !== undefined) void gitTree.readHead(ctx.forkWorkspaceDir).then(saveAndOpen);
      else void saveAndOpen(null);
      return { handled: true };
    }
    default: return { handled: false };
  }
}

const LAUNCHER_STRICT_BOOL_SETTINGS = Object.freeze({
  setSystemPromptEnabled: 'systemPromptEnabled', setSessionWarmup: 'sessionWarmup', setAutoContinueOnLimit: 'autoContinueOnLimit',
  setWorkspaceSync: 'syncWorkspaceFolders', setEditorShortcuts: 'enableEditorShortcuts', setOpenChatOnStartup: 'openChatOnStartup',
  setOomGuard: 'oomGuard', setAutoUpdateClis: 'autoUpdateClis', setAutoUpdateApps: 'autoUpdateApps',
  setResetNotifications: 'resetNotifications', setCompletionSound: 'completionSound', setReducedEffects: 'reducedEffects',
  setOpenFailedToolCards: 'openFailedToolCards', setSuggestActiveFile: 'suggestActiveFile', setFormattingLog: 'formattingLog',
  setFlagUnrenderedEvents: 'flagUnrenderedEvents', setWorkContextIcons: 'workContextIcons', setChatFolders: 'chatFolders',
  setRailProjectFolders: 'railProjectFolders', setCadAutoOrient: 'cadAutoOrient',
});
const LAUNCHER_COERCED_BOOL_SETTINGS = Object.freeze({ setStatusBar: 'showStatusBar', setVoiceSounds: 'voiceSounds', setVoicePauseMedia: 'voicePauseMedia' });

class ChatWindowHost {
  panel: PanelLike;
  extensionUri: import('vscode').Uri;
  run: ChatRun | null;
  deps: AnyRecord;
  activeAgent: string;
  activeModelId: string;
  lastRoutedAgent: string;
  pollTimer: ReturnType<typeof setInterval> | null;
  lastQuotasJson: string;
  investigationBridge: any;
  settingsPane?: LauncherViewProvider;
  _baseResourceRoots: import('vscode').Uri[];
  _blenderRenders?: Map<string, any>;
  _lastActiveFileKey?: string;
  _previewedFiles?: Set<string>;
  _typingAssistWarned?: Set<string>;
  atlas?: any;
  chatShareRequest?: any;
  documentPreviewWatches?: Map<string, any>;
  gitTreeFilter?: string;
  gitTreeFocusChatId?: string | null;
  gitTreeLimit?: number;
  gitTreeOpen?: boolean;
  gitTreeSeq?: number;
  gitTreeWatchRoot?: string | null;
  gitTreeWatcher?: import('vscode').Disposable | null;
  importedChatShare?: any;
  lastDownloadDir?: string | null;
  lastEncryptedShare?: any;
  logsOpen: boolean;
  panelDisposed?: boolean;
  pendingChatShare?: any;
  pendingDrops?: Map<string, any>;
  pendingQuotes?: AnyRecord[];
  pendingSharedSkill?: any;
  previewCopies?: Map<string, Promise<any>>;
  previewDir?: Promise<string> | null;
  queueCompressAbort?: AbortController | null;
  queueEdits?: Map<string, any>;
  queueGroupPreview?: AnyRecord | null;
  restoreSeq?: number;
  reviewLayout?: AnyRecord | null;
  reviewedChatShare?: any;
  scheduledEdits?: Set<string>;
  secureDecryptCache?: Map<string, any>;
  svgPreviews?: Map<string, any>;
  typingAt?: number;
  typingRequest?: AbortController | null;
  webviewReady?: boolean;
  worktreeWatchPath?: string | null;
  worktreeWatcher?: import('vscode').Disposable | null;

  constructor({ panel, extensionUri, run, deps }: { panel: PanelLike; extensionUri: import('vscode').Uri; run: ChatRun; deps: AnyRecord }) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.run = null;
    this.deps = deps; // { sessionManager, chatStore, voiceCapture, workspaceDir, sessionDir, attachmentsDir, getModels, chatWindowManager }
    this.activeAgent = 'auto';
    this.activeModelId = 'auto'; // a MODEL_CATALOG id, or 'auto'
    this.lastRoutedAgent = 'claude';
    this.pollTimer = null;
    this.lastQuotasJson = '';
    this.investigationBridge = createInvestigationBridge({
      getInvestigations: () => { const installed = deps.chatWindowManager.deps.investigations; return installed?.manager ? installed : null; },
      getOptions: () => this.investigationOptions(),
      review: request => this.reviewInNewChat(request),
      post: (message) => panel.webview.postMessage(message),
    });
    const launcherDeps = deps.chatWindowManager.launcherDeps;
    if (launcherDeps) {
      this.settingsPane = new LauncherViewProvider(extensionUri, launcherDeps);
      this.settingsPane.view = { webview: panel.webview };
      this.settingsPane.chatHost = this;
    }

    panel.iconPath = { light: vscode.Uri.joinPath(extensionUri, 'media', 'clanker.svg'), dark: vscode.Uri.joinPath(extensionUri, 'media', 'clanker-dark.svg') };
    const webviewBundle = resolveWebviewBundle();
    const devWebviewDir = webviewBundle && !webviewBundle.packaged ? webviewBundle.dir : externalWebviewOutDir();
    this._baseResourceRoots = [
      vscode.Uri.joinPath(extensionUri, 'media'),
      vscode.Uri.file(deps.sessionDir),
      ...(deps.vendorAssetCache?.cacheRootDir ? [vscode.Uri.file(deps.vendorAssetCache.cacheRootDir)] : []),
      ...(devWebviewDir && fs.existsSync(devWebviewDir) ? [vscode.Uri.file(devWebviewDir)] : []),
    ];
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [...this._baseResourceRoots],
    };
    this.logsOpen = false; // whether this window's Logs popup is showing, and so wants each new entry
    panel.webview.onDidReceiveMessage((message) => this.receive(message));
    panel.webview.html = this.renderHtml(panel.webview, run);
    panel.onDidDispose(() => this.closePanel());
    panel.onDidChangeViewState?.(() => this.postWebviewVisibility());

    void this.pushRoutingMode();
    this.postHistory();
    this.attach(run);
    panel.webview.postMessage({ type: 'editorTheme', theme: deps.getEditorTheme?.() || null });
    this.pushEditorFileIcons();
    panel.webview.postMessage({ type: 'modelPrompts', models: getAvailableModels().filter((option) => promptFor(launcherDeps?.cliHub?.prompts, option)).map((option) => option.id) });
    const meter = deps.getCostMeter?.();
    if (meter) panel.webview.postMessage(meter.message());
    void this.pushSchedulerQueue();
  }

  postWebviewVisibility() {
    if (!this.webviewReady || this.panelDisposed) return;
    const visible = this.panel.visible !== false;
    this.panel.webview.postMessage({ type: 'webviewVisibility', visible });
    if (visible) void this.pushQuotas();
  }

  closePanel() {
    this.typingRequest?.abort();
    this.cancelBlenderRender?.();
    this.atlas?.close();
    if (this.secureDecryptCache) secureTransferHost.clearDecryptCache(this.secureDecryptCache);
    void this.deps.chatWindowManager?.launcherDeps?.stopMicTest?.({ view: this.settingsPane?.view, reason: 'closed' });
    this.panelDisposed = true;
    this.closeSvgPreviews();
    for (const [file, onChange] of this.documentPreviewWatches || []) fs.unwatchFile(file, onChange);
    this.documentPreviewWatches?.clear();
    const previewCleanup = this.previewDir && Promise.allSettled(this.previewCopies.values()).then(() => this.previewDir)
      .then(dir => fs.promises.rm(dir, { recursive: true, force: true }))
      .catch(error => log.debug('preview', 'Could not remove preview files:', error));
    for (const id of this.pendingDrops?.keys() || []) {
      try { this.recoverDrop(id); } catch (error) { log.error('composer', 'Could not save a pending drop:', error); }
    }
    this.investigationBridge?.dispose();
    this.gitTreeWatcher?.dispose();
    this.gitTreeWatcher = null;
    this.worktreeWatcher?.dispose();
    this.worktreeWatcher = null;
    this.worktreeWatchPath = null;
    this.releaseQueueEdits();
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.run.hosts.delete(this);
    this.deps.chatWindowManager.release(this.run);
    return previewCleanup;
  }

  async pushRoutingMode() {
    const routing = this.deps.routing;
    if (routing) this.panel.webview.postMessage({ type: 'routingMode', ...await routing.mode() });
  }

  /**
   * Every message from the webview comes through here, so a handler that throws (a button "doing nothing") ends up in
   * the log with the message that caused it instead of disappearing as an unhandled rejection.
   */
  receive(message) {
    const type = typeof message?.type === 'string' ? message.type : '(no type)';
    if (this.handleLogMessage(message) || this.handleFeedbackMessage(message)) return;
    if (this.deps.vendorAssetCache?.handleWebviewMessage?.(message, { webview: this.panel.webview, vscodeApi: vscode })) return;
    if (!QUIET_MESSAGES.has(type)) log.debug('message', `← ${type}${message?.chatId ? ` (chat ${String(message.chatId).slice(0, 8)})` : ''}`);
    let pending;
    try { pending = this.handleMessage(message); }
    catch (error) { log.error('message', `Handling "${type}" failed:`, error); return; }
    if (pending && typeof pending.then === 'function') pending.then(undefined, error => log.error('message', `Handling "${type}" failed:`, error));
  }
  /** The Send feedback popup: every message is `feedback…`, every answer `feedbackDone` with the user's current list. */
  handleFeedbackMessage(message) {
    if (!/^feedback[A-Z]/.test(message?.type || '')) return false;
    const service = feedbackService;
    const post = (data) => this.panel.webview.postMessage({ type: 'feedbackDone', op: message.type, ...data });
    const finish = async (work) => {
      try { const result = await work(); post({ ok: true, ...result, reports: service.store.list() }); }
      catch (error) { log.warn('feedback', `${message.type} failed:`, error); post({ ok: false, error: error.message || 'Something went wrong.', reports: service?.store.list() || [] }); }
    };
    if (!service) { post({ ok: false, error: 'Feedback is not ready yet. Try again in a moment.', reports: [] }); return true; }
    const recent = () => log.entries().filter(entry => entry.level === 'error' || entry.level === 'warn').slice(-6);
    switch (message.type) {
      case 'feedbackInit': void service.state(recent()).then(state => this.panel.webview.postMessage({ type: 'feedbackState', ...state }), () => {}); void service.refresh().then(() => this.panel.webview.postMessage({ type: 'feedbackDone', op: 'feedbackRefresh', ok: true, reports: service.store.list() }), () => {}); break;
      case 'feedbackSubmit': void finish(() => service.submit(message.report, recent())); break;
      case 'feedbackEdit': void finish(() => service.edit(String(message.id), message.report)); break;
      case 'feedbackWithdraw': void finish(() => service.withdraw(String(message.id))); break;
      case 'feedbackLink': void finish(async () => ({ report: await service.link(String(message.id), message.url) })); break;
      case 'feedbackForget': void finish(async () => { service.forget(String(message.id)); return {}; }); break;
      case 'feedbackOpen': {
        const report = service.store.list().find(item => item.id === message.id);
        if (report?.url) void Promise.resolve(vscode.env.openExternal(vscode.Uri.parse(report.url))).then(opened => {
          if (opened && service.store.list().some(item => item.id === report.id)) service.markRepliesSeen(report.id);
        }).catch(() => {});
        break;
      }
      default: return false;
    }
    return true;
  }
  /** The Logs popup's own messages, and the errors media/error-report.js sends. */
  handleLogMessage(message) {
    switch (message?.type) {
      case 'clientLog': log.fromWebview(message); return true;
      case 'logsSubscribe': this.logsOpen = true; void this.panel.webview.postMessage({ type: 'logEntries', entries: log.entries() }); return true;
      case 'logsUnsubscribe': this.logsOpen = false; return true;
      case 'openLogs': void this.panel.webview.postMessage({ type: 'openLogs' }); return true;
      case 'clearLogs': log.clear(); return true;
      case 'showLogOutput': log.channel()?.show(true); return true;
      case 'copyText': if (typeof message.text === 'string') void vscode.env.clipboard.writeText(message.text); return true;
      case 'askAboutLogEntry': {
        const entry = log.entries().find(item => item.id === message.id);
        if (!entry) return true;
        const text = `Something went wrong in Clanker Controller. Find the cause and fix it. This is the log entry:\n\n\`\`\`\n${log.format([entry])}\n\`\`\``;
        void this.panel.webview.postMessage({ type: 'prefillPrompt', text, closeLogs: true });
        return true;
      }
      default: return false;
    }
  }

  postTypingPrefs() {
    const prefs = typingPrefs();
    this.panel.webview.postMessage({ type: 'typingPrefs', prefs, local: typingAssist?.model.snapshot(prefs.model) });
  }

  async checkTyping(message) {
    this.typingRequest?.abort();
    const controller = new AbortController();
    this.typingRequest = controller;
    const { signal } = controller;
    const run = this.run;
    if (!typingAssist || !run?.chat || run.chat.id !== message.chatId || typeof message.text !== 'string' || message.text.length > 12000) return;
    const projectId = run.chat.projectId || '';
    const active = () => !signal.aborted && this.run === run && (run.chat.projectId || '') === projectId;
    const post = data => { if (active()) this.panel.webview.postMessage({ type: 'typingResult', id: message.id, ...data }); };
    const prefs = typingPrefs(), text = message.text, cursor = message.cursor;
    const terms = voiceDictionary.listEnabledTerms(voicePaths(), projectId);
    if (typeof message.suggest === 'string') {
      if (!prefs.spelling || !/^[\p{L}\p{M}’'-]{2,60}$/u.test(message.suggest)) return;
      const word = message.suggest;
      const vocab = suggestFromVocabulary(word, terms, { limit: 5 });
      const merge = (extra = []) => {
        const out = [], seen = new Set();
        for (const item of [...vocab, ...extra]) {
          const key = foldTypingWord(item);
          if (!key || seen.has(key)) continue;
          seen.add(key);
          out.push(item);
          if (out.length >= 5) break;
        }
        return out;
      };
      try { post({ suggestions: merge(await typingAssist.spell({ suggest: word }, signal)) }); }
      catch { post({ suggestions: vocab }); }
      return;
    }
    const root = run.deps.workspaceDir;
    const doc = vscode.window.activeTextEditor?.document;
    const relative = root && doc?.uri?.scheme === 'file' ? path.relative(root, doc.uri.fsPath) : null;
    const identifiers = relative !== null && relative && !relative.startsWith('..') && !path.isAbsolute(relative) && typeof doc.lineAt === 'function'
      ? [...new Set(Array.from({ length: Math.min(doc.lineCount, 200) }, (_, line) => doc.lineAt(line).text.slice(0, 500))
        .join(' ').match(/\b(?:[a-z]+[A-Z]\w*|[A-Za-z]+_\w*)\b/g) || [])].slice(0, 60) : [];
    const messages = (run.chat.messages || []).filter(item => item?.role === 'user' || item?.role === 'assistant').slice(-36);
    const history = messages.filter(item => item.role === 'user' && typeof item.text === 'string').map(item => item.text.slice(-1600));
    const target = typingSuggestionsEnabled(prefs) ? predictionTarget(text, cursor) : null;
    if (target) {
      const local = typingPredictions(text, target, [...terms, ...identifiers], history);
      post({ target, completions: local });
      if (prefs.model !== 'off' || prefs.fallback !== 'off') {
        const remote = (tier, payload) => {
          const routing = run.deps.routing;
          const allow = () => active() && typingPrefs().fallback === tier
            && allowsRemoteTyping({ ...run.deps.projects?.get(projectId), id: projectId, workspace: root }, routing?.getConfig());
          if (!allow()) return '';
          return routing.router.callTier(tier, { ...payload, allow }, false, null, true);
        };
        void typingAssist.complete(text, target, prefs, signal, remote)
          .then(completion => { if (completion) post({ target, completions: [...new Set([...local, completion])].slice(0, 3) }); }).catch(() => {});
      }
    } else post({ completions: [] });
    const warned = (this._typingAssistWarned ||= new Set());
    if (prefs.spelling) {
      const tokens = spellTargets(text, cursor, terms);
      if (tokens.length) {
        try {
          const wrong = new Set(await typingAssist.spell({ check: [...new Set(tokens.map(token => token.word))] }, signal));
          warned.delete('spelling');
          post({ spelling: tokens.filter(token => wrong.has(token.word)) });
        } catch (error) {
          if (!signal.aborted) {
            if (!warned.has('spelling')) {
              warned.add('spelling');
              log.warn('typing-assist', 'Spelling dictionary unavailable:', error?.message || error);
            }
            post({ spelling: [] });
          }
        }
      } else post({ spelling: [] });
    }
    if (prefs.grammar && /[.!?]\s*$/.test(text)) {
      try {
        const prose = maskTypingProse(text);
        const matches = await typingAssist.grammar(prose, prefs.grammarLanguage, signal);
        if (warned.delete('grammar')) log.info('typing-assist', 'LanguageTool reconnected on 127.0.0.1:8081.');
        post({ grammar: matches.filter(({ start, end }) => prose.slice(start, end) === text.slice(start, end)) });
      } catch (error) {
        if (!signal.aborted) {
          if (!warned.has('grammar')) {
            warned.add('grammar');
            log.warn('typing-assist', 'LanguageTool unavailable on 127.0.0.1:8081:', error?.message || error);
          }
          post({ grammar: [] });
        }
      }
    }
  }

  async handleChatShare(message) {
    const { chatWindowManager: manager, chatStore } = this.deps;
    const post = (state) => {
      const payload = { type: 'chatShare', requestId: message.requestId, ...state };
      if (!this.webviewReady && ['list', 'import'].includes(message.action)) this.pendingChatShare = payload;
      else void this.panel.webview.postMessage(payload);
    };
    const source = async id => {
      const live = manager.runs.get(id);
      const chat = live?.chat || await chatStore.loadAsync(id);
      if (!chat) throw new Error('This chat is no longer available.');
      const projectId = chat.projectId;
      const project = this.deps.projects?.get(projectId);
      const context = live?.deps || (projectId && manager.deps.projects ? manager.projectDeps(projectId, chat.worktree) : manager.deps);
      const config = manager.deps.routing?.getConfig();
      if (project?.private || chat.private || (config && require('./lib/routing.ts').privateProject({
        project: projectId || context.workspaceDir,
        project_aliases: [project?.name, project?.root, chat.projectRoot, context.workspaceDir],
      }, config))) throw new Error('Sharing is disabled for this private project.');
      return { chat, context };
    };
    try {
      if (message.action === 'import') {
        const [file] = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { 'Shared chats': ['clanker-share', 'md'] }, openLabel: 'Open read-only' }) || [];
        if (!file) return;
        const ext = path.extname(file.fsPath).toLowerCase();
        if (file.scheme !== 'file' || !['.clanker-share', '.md'].includes(ext)) throw new Error('Choose a local .clanker-share or .md file.');
        const bundle = chatShare.parseShare(await chatShare.readBounded(file.fsPath, chatShare.MAX_BYTES), { markdown: ext === '.md' });
        this.importedChatShare = { token: crypto.randomUUID(), bundle };
        this.panel.reveal(undefined, false);
        post({ state: 'imported', token: this.importedChatShare.token, bundle });
        return;
      }
      if (message.action === 'fork') {
        const imported = this.importedChatShare;
        if (!imported || message.token !== imported.token) return;
        const fork = chatStore.save({ ...chatStore.create(), title: imported.bundle.title || 'Shared chat',
          projectId: this.run?.chat?.projectId ?? manager.deps.defaultProjectId ?? null, messages: chatShare.forkMessages(imported.bundle) });
        this.importedChatShare = null;
        post({ state: 'forked' });
        manager.open(fork.id, { detached: true });
        this.deps.notifyHistory?.();
        return;
      }
      if (message.action === 'list' || message.action === 'review') {
        const id = message.id ?? this.run?.chat?.id;
        if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error('Open a chat first.');
        const request = {};
        this.chatShareRequest = request;
        this.reviewedChatShare = null;
        const { chat, context } = await source(id);
        if (this.chatShareRequest !== request) return;
        if (message.action === 'list') {
          const turns = [...chatShare.completedTurns(chat.messages)].map(([id, entries]) => ({
            id, label: chatShare.safeText(entries[0].text, context.workspaceDir).replace(/\s+/g, ' ').slice(0, 130) || 'Untitled prompt',
          }));
          post({ state: 'select', id, turns });
        } else {
          const { bundle, omittedAttachments } = await chatShare.buildShare(chat, message.turns, message, context);
          if (this.chatShareRequest !== request) return;
          const token = crypto.randomUUID();
          this.reviewedChatShare = { token, id, bundle };
          post({ state: 'review', bundle, token, omittedAttachments });
        }
        return;
      }
      if (message.action !== 'save' && message.action !== 'saveHtml' && message.action !== 'copy' && message.action !== 'copyLink') return;
      const reviewed = this.reviewedChatShare;
      if (!reviewed || reviewed.token !== message.token) throw new Error('Review the selected turns again.');
      await source(reviewed.id);
      if (reviewed !== this.reviewedChatShare) return;
      if (message.action === 'copy') {
        await vscode.env.clipboard.writeText(chatShare.shareMarkdown(reviewed.bundle));
        post({ state: 'copied' });
        return;
      }
      if (message.action === 'copyLink') {
        const configuredEndpoint = String(vscode.workspace.getConfiguration('aiChatPanel').get('shareEndpoint') || '').trim();
        const endpoint = configuredEndpoint || chatShare.DEFAULT_SHARE_ENDPOINT;
        const uploaded = await chatShare.uploadEncryptedShare({ endpoint, payload: reviewed.bundle });
        if (reviewed !== this.reviewedChatShare) return;
        this.lastEncryptedShare = { id: uploaded.id, endpoint, revokeToken: uploaded.revokeToken, expiresAt: uploaded.expiresAt };
        await vscode.env.clipboard.writeText(uploaded.url);
        post({ state: 'linkCopied', url: uploaded.url, expiresAt: uploaded.expiresAt });
        return;
      }
      if (message.action === 'saveHtml') {
        const slug = chatShare.shareSlug(reviewed.bundle.title);
        const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(os.homedir(), `${slug}.clanker-share.html`)),
          saveLabel: 'Save HTML', filters: { 'HTML transcript': ['html'] } });
        if (!target) { post({ state: 'cancelled' }); return; }
        if (target.scheme !== 'file') throw new Error('Choose a local file.');
        await source(reviewed.id);
        if (reviewed !== this.reviewedChatShare) return;
        await fs.promises.writeFile(target.fsPath, chatShare.shareHtml(reviewed.bundle), { mode: 0o600 });
      } else {
        const slug = chatShare.shareSlug(reviewed.bundle.title);
        const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(os.homedir(), `${slug}.clanker-share`)),
          saveLabel: 'Save share', filters: { 'Clanker share': ['clanker-share'] } });
        if (!target) { post({ state: 'cancelled' }); return; }
        if (target.scheme !== 'file') throw new Error('Choose a local file.');
        await source(reviewed.id);
        if (reviewed !== this.reviewedChatShare) return;
        await fs.promises.writeFile(target.fsPath, JSON.stringify(reviewed.bundle), { mode: 0o600 });
      }
      post({ state: 'saved' });
    } catch (error) { post({ state: 'error', text: error.message }); }
  }

  async handleMessage(message) {
    const shared = handleSharedHistoryAndSettingsMessage(message, {
      owner: this,
      deps: this.deps,
      postMessage: (payload) => this.panel.webview.postMessage(payload),
      postHistory: () => this.postHistory(),
      requestQuotas: () => this.pushQuotas({ force: true }),
      pushSchedulerQueue: () => this.pushSchedulerQueue(),
      afterCancelScheduledTask: () => { this.deps?.notifySchedulerQueue?.(); },
      activeChatHost: () => this,
      forkWorkspaceDir: this.deps?.workspaceDir,
      openForkedChat: (id) => this.restoreChat(id),
    });
    if (shared.handled) {
      if (shared.pending) await shared.pending;
      return;
    }
    switch (message.type) {
      // Initial postMessage calls can precede the webview's message listener,
      // especially when several editor/pop-out windows restore together.
      case 'atlasFeedback': this.atlas?.send('control', message.text); break;
      case 'atlasCatalog':
        if (this.atlas && Array.isArray(message.features)) {
          this.atlas.send('catalogStart');
          for (let index = 0; index < message.features.length; index += 16) this.atlas.send('catalog', JSON.stringify(message.features.slice(index, index + 16)));
          this.atlas.send('catalogEnd');
        }
        break;
      case 'chatReady':
        this.webviewReady = true;
        if (feedbackService) this.panel.webview.postMessage({ type: 'feedbackInbox', reports: feedbackService.store.list() });
        this.postWebviewVisibility();
        void this.pushQuotas({ force: true });
        if (this.atlas) this.panel.webview.postMessage({ type: 'atlasComposer', feature: 'connected' });
        this.replay();
        this.postHistory();
        void this.pushRoutingMode();
        void this.pushSchedulerQueue();
        this.panel.webview.postMessage({ type: 'setActive', modelId: this.activeModelId });
        if (this.pendingQuotes?.length) {
          for (const quote of this.pendingQuotes.splice(0)) this.panel.webview.postMessage({ type: 'addReplyQuote', ...quote });
        }
        if (this.pendingSharedSkill) {
          this.panel.webview.postMessage({ type: 'openSharedSkill', input: this.pendingSharedSkill });
          this.pendingSharedSkill = null;
        }
        if (this.pendingChatShare) {
          this.panel.webview.postMessage(this.pendingChatShare);
          this.pendingChatShare = null;
        }
        setImmediate(() => this.settingsPane?.postSkills());
        break;
      // Picking a model in the composer stays headless: it never reveals the
      // real VS Code terminal (only the Terminal button does). 'auto' is the
      // routing preference for the next `send`.
      case 'setModel': this.selectModel(message.modelId); break;
      case 'composerActivity': this.typingAt = Date.now(); break;
      // Settings > Loops: validated requests to the investigation manager (lib/investigation-bridge.js).
      case 'investigations': void this.investigationBridge.handle(message); break;
      // The composer's smart-routing switch. Every window and the settings pane follow through routing.onDidChange.
      case 'setRoutingMode': void this.deps.routing?.setMode(message.mode).catch(() => this.pushRoutingMode()); break;
      case 'requestRoutingMode': void this.pushRoutingMode(); break;
      case 'send': await this.startTurn(message); break;
      case 'saveDraft': {
        if (message.dropId) {
          const drop = this.pendingDrops?.get(message.dropId);
          if (!drop || drop.chatId !== message.chatId) break;
          if (message.chatId !== this.chat.id || typeof message.text !== 'string') {
            this.recoverDrop(message.dropId);
            break;
          }
        }
        if (message.chatId !== this.chat.id || typeof message.text !== 'string') break;
        const chat = message.dropId ? { ...this.chat } : this.chat;
        chat.draft = message.text;
        if (message.userInput === true && message.text.length) chat.textEntered = true;
        // Attached files are part of the draft: a chat holding only images must not read as empty.
        if (Array.isArray(message.attachments)) {
          const files = this.safeAttachmentPaths(message.attachments.filter(file => typeof file === 'string'));
          if (files.length) chat.draftAttachments = files; else delete chat.draftAttachments;
        }
        delete chat.hasTypedMessage;
        if (message.dropId) {
          this.run.chat = this.deps.chatStore.save(chat, { settled: this.run.settledCount() });
          this.pendingDrops.delete(message.dropId);
        } else {
          const large = chat.messages.length >= 500;
          this.deps.chatStore.checkpoint(chat, { settled: this.run.settledCount(), ...(large ? { delay: 3000, skipRecovery: true } : {}) });
        }
        break;
      }
      case 'stop': this.run.stop(); break;
      case 'cancelConnectionRetry': this.run.clearConnectionRetry({ reason: 'cancelled' }); break;
      case 'retryConnectionNow': void this.run.retryConnectionNow(); break;
      case 'focusTerminal': {
        if (this.deps.projects) { this.focusProjectTerminal(); break; }
        // An Opus pick opens the Opus terminal (P17-D), not the plain Claude one.
        const brand = modelOption(this.activeModelId)?.brand;
        const agentId = this.activeAgent === 'auto' ? this.lastRoutedAgent || 'claude' : this.activeAgent;
        this.deps.sessionManager.get(brand && this.deps.sessionManager.get(brand) ? brand : agentId)?.focus();
        break;
      }
      case 'approvalResponse': this.answerCard(message, (engine) => engine.respondToApproval(message.actionId, Boolean(message.approved), { always: Boolean(message.always) })); break;
      case 'questionResponse': this.answerCard(message, (engine) => engine.respondToQuestion(message.actionId, message.answers)); break;
      case 'deferredQuestionSettled': {
        const stored = this.chat.messages.find(entry => entry.event?.type === 'question_required' && entry.event.deferred && entry.event.actionId === message.actionId);
        if (!stored || stored.event.settled) break;
        stored.event.settled = { text: String(message.settled?.text || ''), tone: message.settled?.tone === 'allowed' ? 'allowed' : 'denied' };
        if (stored.event.settled.tone === 'allowed') {
          if (message.answers && typeof message.answers === 'object') stored.event.answers = message.answers;
          const text = stored.event.questions.map(q => `${q.question}\n${String(message.answers?.[q.question] || '')}`).join('\n\n');
          const id = crypto.randomUUID();
          // Pin the answer ahead of every queued and scheduled prompt in both queue and queueOrder so it sends immediately.
          this.run.queue.unshift({ id, text, modelId: stored.event.modelId, attachments: [], queued: true, priority: true, verify: message.verify === true, questionAnswer: message.actionId });
          this.run.queueOrder = [`turn:${id}`, ...this.run.queueOrder.filter((key) => key !== `turn:${id}`)];
          this.run.queueChanged();
        }
        this.run.save();
        this.run.post({ type: 'cardSettled', actionId: message.actionId, ...stored.event.settled, ...(stored.event.answers ? { answers: stored.event.answers } : {}) }, { except: this });
        this.deps.notifyHistory();
        void this.run.drain();
        if (stored.event.settled.tone !== 'allowed' && !this.run.queuePaused) this.run.deps.onQueueResumed?.();
        break;
      }
      case 'newChat': this.resetToFreshChat(message.projectId); break;
      case 'requestTypingPrefs': this.postTypingPrefs(); break;
      case 'typingCancel': this.typingRequest?.abort(); break;
      case 'typingCheck': await this.checkTyping(message); break;
      case 'typingPreference': {
        const save = async () => {
          const prefs = typingPrefs();
          if (!Object.hasOwn(prefs, message.key)) return;
          const next = { ...prefs, [message.key]: message.value };
          if (message.key === 'suggestions' && message.value === true && next.prediction === 'off') {
            next.prediction = 'ghost';
          } else if (message.key === 'prediction' && message.value === 'off') {
            next.suggestions = false;
          }
          const config = vscode.workspace.getConfiguration('aiChatPanel');
          await config.update('typingAssist', typingPreferences(next), vscode.ConfigurationTarget.Global);
        };
        typingPreferenceWrite = typingPreferenceWrite.catch(() => {}).then(save);
        await typingPreferenceWrite;
        this.postTypingPrefs();
        break;
      }
      case 'typingInstall': {
        const model = typingPrefs().model;
        if (typingAssist && model !== 'off') await typingAssist.model.install(model);
        this.postTypingPrefs();
        break;
      }
      case 'typingAddTerm': {
        if (this.chat.id !== message.chatId || typeof message.term !== 'string') break;
        try {
          voiceDictionary.addTerm(voicePaths(), message.term, { projectId: message.shared ? '' : this.chat.projectId || '' });
          for (const host of this.deps.chatWindowManager.hosts) {
            host.panel.webview.postMessage({ type: 'dictionaryChanged' });
            void host.settingsPane?.postVoiceDictionary();
          }
        } catch (error) {
          this.panel.webview.postMessage({ type: 'toast', error: true, text: error.message });
        }
        break;
      }
      case 'requestProject': this.postProject(); break;
      case 'chooseProject': await this.chooseProject(); break;
      case 'addProject': { const project = await this.addProject(); if (project) { this.postProject(); await this.openProject(project); } break; }
      case 'removeProject': await this.removeProject(message.projectId); break;
      case 'renameProject': await this.renameProject(message.projectId, message.name); break;
      case 'openProject': { const project = this.deps.projects?.get(message.projectId); if (project && project.id !== this.chat.projectId) await this.openProject(project); break; }
      case 'openProjectExplorer': await this.openProjectExplorer(message.projectId || this.chat.projectId); break;
      case 'pinProject': await this.pinProject(message.projectId, message.pinned); break;
      case 'createProjectFolder': await this.deps.chatWindowManager.createProjectFolder(message.name, message.projectIds, message.parentId, message.tidy); break;
      case 'restoreProjectFolders': await this.deps.chatWindowManager.restoreProjectFolders(message.folders); break;
      case 'setProjectFolderParent': await this.deps.chatWindowManager.setProjectFolderParent(message.id, message.parentId); break;
      case 'renameProjectFolder': await this.deps.chatWindowManager.renameProjectFolder(message.id, message.name); break;
      case 'deleteProjectFolder': await this.deps.chatWindowManager.deleteProjectFolder(message.id); break;
      case 'pinProjectFolder': await this.deps.chatWindowManager.pinProjectFolder(message.id, message.pinned); break;
      case 'setProjectFolder': await this.deps.chatWindowManager.setProjectFolder(message.projectId, message.folderId, message.tidy); break;
      case 'setFolderProjects': await this.deps.chatWindowManager.setFolderProjects(message.id, message.projectIds); break;
      case 'moveChatToProject': {
        const res = this.deps.chatWindowManager.moveChatToProject(message.chatId, message.projectId);
        if (res.ok) this.panel.webview.postMessage({ type: 'chatMoved', ...res });
        else this.panel.webview.postMessage({ type: 'notice', text: res.error || 'Could not move chat.' });
        break;
      }
      case 'undoChatProjectMove': {
        const res = this.deps.chatWindowManager.undoChatProjectMove(message.token);
        if (!res.ok) this.panel.webview.postMessage({ type: 'notice', text: res.error || 'Could not undo move.' });
        break;
      }
      case 'manageProjects': await this.manageProjects(); break;
      case 'restoreChat': this.restoreChat(message.id); break;
      case 'createChatFolder': await this.deps.chatWindowManager.createChatFolder(message.name, message.chatIds); break;
      case 'setFolderChats': await this.deps.chatWindowManager.setFolderChats(message.id, message.chatIds); break;
      case 'pickAttachments': await this.pickAttachments(message); break;
      case 'mapTileRequest': {
        const id = String(message.id || '').slice(0, 64);
        if (!id) break;
        const result = await mapTiles.fetchMapTile(
          { theme: message.theme, z: message.z, x: message.x, y: message.y },
          { cacheDir: this.deps.sessionDir },
        );
        try {
          await this.panel.webview.postMessage({ type: 'mapTileResult', id, ok: result.ok === true, dataUrl: result.dataUrl || '' });
        } catch { /* webview disposed */ }
        break;
      }
      case 'secureTransferSave': {
        // The inline box: encrypt to the given public key (or saved recipient name) and save under ~/Clanker Secure Transfer. The text is never logged or kept.
        const reply = (result) => this.panel.webview.postMessage({ type: 'secureTransferResult', id: String(message.id || '').slice(0, 64), ...result });
        if (vscode.env.remoteName) { await reply({ ok: false, error: 'Secure Text Transfer is available in local editor windows.' }); break; }
        if (typeof message.recipient !== 'string' || typeof message.text !== 'string') { await reply({ ok: false, error: 'Could not save the encrypted file.' }); break; }
        if (secureRecipientsStore.isSecretKey(message.recipient)) {
          await reply({ ok: false, error: 'Never paste a private key here. Choose a saved recipient or paste an age1… public key.' });
          break;
        }
        const resolved = secureRecipientsStore.resolve(secureRecipientsStore.recipientsFile(this.deps.sessionDir), message.recipient);
        await reply(await require('./lib/secure-transfer.ts').saveToTransferFolder({ recipient: resolved ? resolved.recipient : message.recipient, text: message.text }));
        break;
      }
      case 'openSecureTransfer':
        if (this.panel.active) {
          await openSecureTransfer(vscode, this.panel.viewColumn, { recipientsFile: secureRecipientsStore.recipientsFile(this.deps.sessionDir) });
        }
        break;
      case 'openSecretDrop':
        if (this.panel.active) {
          const broadcastSecretState = (payload) => {
            for (const h of this.deps.chatWindowManager?.hosts || []) {
              try { void h.panel?.webview?.postMessage(payload); } catch { /* ignore */ }
            }
          };
          await openSecretDrop(vscode, this.panel.viewColumn, {
            secrets: this.deps.secrets,
            sessionDir: this.deps.sessionDir,
            allowInsertRef: message.fromSettings !== true,
            defaultInsertRef: message.fromSettings !== true,
            onSaved: ({ meta, insertRef }) => {
              broadcastSecretState(secretDropHost.buildSecretDropState({ sessionDir: this.deps.sessionDir }));
              if (insertRef && meta?.name) {
                void this.panel?.webview?.postMessage({ type: 'insertSecretDropRef', name: meta.name });
              }
            },
          });
        }
        break;
      case 'secretDropList':
      case 'secretDropRevoke':
        await secretDropHost.handleSecretDropMessage({
          secrets: this.deps.secrets,
          webview: this.panel.webview,
          broadcast: (payload) => {
            for (const h of this.deps.chatWindowManager?.hosts || []) {
              try { void h.panel?.webview?.postMessage(payload); } catch { /* ignore */ }
            }
          },
          sessionDir: this.deps.sessionDir,
          message,
        });
        break;
      case 'secureRecipientsList':
      case 'secureRecipientsAdd':
      case 'secureRecipientsRename':
      case 'secureRecipientsRemove':
      case 'secureKeygen':
      case 'secureDecryptPickFile':
      case 'secureDecryptRun':
      case 'secureDecryptClose':
        this.secureDecryptCache ||= new Map();
        await secureTransferHost.handleSecureTransferMessage({
          vscode,
          webview: this.panel.webview,
          sessionDir: this.deps.sessionDir,
          decryptCache: this.secureDecryptCache,
          message,
        });
        break;
      case 'attachUris':
      case 'mentionUris':
      case 'dropIdeUris': await this.handleUriDrop(message); break;
      case 'attachSuggestedFile': await this.attachSuggestedFile(message); break;
      case 'attachmentData': await this.saveAttachment(message); break;
      case 'removeAttachment': this.removeAttachment(message.path); break;
      case 'renameAttachment': this.renameAttachment(message.path, message.name); break;
      case 'saveMarkup': await this.saveMarkup(message); break;
      case 'savePdfReview': await this.savePdfReview(message); break;
      case 'requestMediaBin': {
        const bin = getMediaBin(this.deps.sessionDir);
        const key = mediaProjectKey(this.run, this.deps.workspaceDir);
        this.panel?.webview.postMessage({ type: 'mediaBinUpdated', clips: bin.list(key), mediaRoot: bin.mediaRootFor(key), manifestPath: bin.manifestPath(key) });
        break;
      }
      case 'addMediaBin': {
        const bin = getMediaBin(this.deps.sessionDir);
        const key = mediaProjectKey(this.run, this.deps.workspaceDir);
        const paths = Array.isArray(message.paths) ? message.paths : (message.path ? [message.path] : []);
        const res = await bin.add(key, paths, { probe: true });
        this.panel?.webview.postMessage({ type: 'mediaBinUpdated', clips: res.clips, added: res.added, mediaRoot: bin.mediaRootFor(key), manifestPath: bin.manifestPath(key) });
        break;
      }
      case 'removeMediaBin': {
        const bin = getMediaBin(this.deps.sessionDir);
        const key = mediaProjectKey(this.run, this.deps.workspaceDir);
        const clips = bin.remove(key, message.id);
        this.panel?.webview.postMessage({ type: 'mediaBinUpdated', clips, mediaRoot: bin.mediaRootFor(key), manifestPath: bin.manifestPath(key) });
        break;
      }
      case 'requestVideoPresets': {
        const videoPresets = getVideoPresets();
        const videoRoutines = getVideoRoutines();
        const tools = await videoPresets.probeVideoTools().catch(() => ({ ffmpeg: { ok: false }, ffprobe: { ok: false }, uvx: { ok: false } }));
        const ws = this.run?.deps?.workspaceDir || this.deps.workspaceDir || '';
        const hasHarnessDoc = Boolean(ws && fs.existsSync(path.join(ws, 'VIDEO_HARNESS.md')));
        const installedRoutines = videoRoutines.VIDEO_ROUTINE_TEMPLATES
          .filter((t) => ws && fs.existsSync(path.join(ws, '.clanker', 'routines', t.filename)))
          .map((t) => t.id);
        this.panel?.webview.postMessage({
          type: 'videoPresets',
          tools,
          skillPresets: videoPresets.VIDEO_SKILL_PRESETS,
          mcpPresets: videoPresets.VIDEO_MCP_PRESETS,
          routineTemplates: videoRoutines.VIDEO_ROUTINE_TEMPLATES.map(({ markdown: _m, ...rest }) => rest),
          installedRoutines,
          hasHarnessDoc,
          workspaceReady: Boolean(ws),
        });
        break;
      }
      case 'createVideoHarnessDoc': {
        const ws = this.run?.deps?.workspaceDir || this.deps.workspaceDir || '';
        try {
          const result = getVideoPresets().writeStarterVideoHarness(ws);
          this.panel?.webview.postMessage({ type: 'videoHarnessDocResult', ...result });
        } catch (err) {
          this.panel?.webview.postMessage({ type: 'videoHarnessDocResult', error: err?.message || 'Could not create VIDEO_HARNESS.md.' });
        }
        break;
      }
      case 'installVideoRoutineTemplate': {
        const ws = this.run?.deps?.workspaceDir || this.deps.workspaceDir || '';
        try {
          const result = getVideoRoutines().installVideoRoutineTemplate(ws, message.id, { overwrite: Boolean(message.overwrite) });
          this.panel?.webview.postMessage({ type: 'videoRoutineInstalled', id: message.id, ...result });
        } catch (err) {
          this.panel?.webview.postMessage({ type: 'videoRoutineInstalled', id: message.id, error: err?.message || 'Could not install routine template.' });
        }
        break;
      }
      case 'downloadAttachment': await this.downloadAttachment(message.path, message.name, message.dataUrl); break;
      case 'copyAttachment': await this.copyAttachment(message.path, { silent: message.silent === true }); break;
      case 'nameQueuedPrompt': await this.nameQueuedPrompt(message); break;
      case 'queueTurn': {
        const run = this.deps.chatWindowManager.runFor(message.chatId);
        const turn = message.turn;
        if (run && turn?.id && typeof turn.text === 'string' && turn.text.trim()) run.enqueue({ id: String(turn.id), text: turn.text, promptTitle: cleanPromptTitle(turn.promptTitle), modelId: turn.modelId, attachments: safeAttachmentPaths(this.deps, turn.attachments), verify: Boolean(turn.verify), pipeline: Boolean(turn.pipeline), planMode: Boolean(turn.planMode),
          ...(turn.combined?.sources?.length ? { combined: turn.combined } : {}), queued: true,
          clientEditId: typeof turn.clientEditId === 'string' ? turn.clientEditId : undefined });
        break;
      }
      case 'previewQueueCombine': this.previewQueueCombine(message); break;
      case 'suggestQueueGroups': void this.suggestQueueGroups(message); break;
      case 'cancelQueueCompress': {
        this.queueCompressAbort?.abort();
        this.queueCompressAbort = null;
        if (this.queueGroupPreview?.requestId === message.requestId) this.queueGroupPreview = null;
        if (message.resumeAuto) {
          this.deps.chatWindowManager.runFor(message.chatId)?.pauseQueue(false);
        }
        break;
      }
      case 'tightenQueueBundle': void this.tightenQueueBundle(message); break;
      case 'applyQueueCombine': this.applyQueueCombine(message); break;
      case 'splitCombinedTurn': this.splitCombinedTurn(message); break;
      case 'restoreQueuedBatch': this.restoreQueuedBatch(message); break;
      case 'requeueCombinedItems': this.requeueCombinedItems(message); break;
      case 'pauseTurnQueue': this.deps.chatWindowManager.runFor(message.chatId)?.pauseQueue(message.paused); break;
      case 'setQueuedPauseBefore': this.deps.chatWindowManager.runFor(message.chatId)?.setQueuedPauseBefore(message.id, message.pauseBefore === true); break;
      case 'removeQueuedTurn': this.deps.chatWindowManager.runFor(message.chatId)?.removeQueuedTurn(message.id); break;
      case 'restoreQueuedTurn': this.deps.chatWindowManager.runFor(message.chatId)?.restoreQueuedTurn(message); break;
      case 'editQueuedTurn': {
        const run = this.deps.chatWindowManager.runFor(message.chatId);
        const key = `${message.chatId}:${message.turn?.id}`;
        this.queueEdits ||= new Map();
        if (message.editing) this.queueEdits.set(key, { run, id: message.turn?.id }); else this.queueEdits.delete(key);
        if (run?.editQueuedTurn(message)) {
          for (const id of this.dropIdsFor(message)) this.pendingDrops.delete(id);
        }
        break;
      }
      case 'saveScheduledDraft': {
        const drops = this.dropIdsFor(message);
        for (const id of drops) this.pendingDrops.get(id).writes++;
        try {
          const task = (await this.deps.schedulerQueue.getQueue()).find(item => item.id === message.taskId);
          const scope = this.deps.projects && task ? this.deps.projects.context(task.projectId || this.deps.chatStore.load(task.chatId)?.projectId) : this.deps;
          const turn = message.turn;
          let schedule = !message.editing && message.schedule && ['fixed-time', 'quota-reset'].includes(message.schedule.dispatchTrigger) ? { ...message.schedule } : null;
          if (schedule?.dispatchTrigger === 'quota-reset') {
            const isAuto = turn?.modelId === 'auto' || (!turn?.modelId && task?.model === 'auto');
            const targetModelId = isAuto ? 'auto' : (turn?.modelId || task?.modelId);
            const targetModel = isAuto ? 'auto' : (modelOption(targetModelId)?.agent || task?.model);
            const targetRun = (task?.chatId && this.deps.chatWindowManager?.runFor(task.chatId)) || this.run;
            const notBefore = targetModel ? await this.quotaResetNotBefore({ model: targetModel, modelId: targetModelId, resetWindow: schedule.resetWindow, resetAgent: schedule.resetAgent || task?.resetAgent }, targetRun) : null;
            if (notBefore) schedule.notBefore = notBefore;
          }
          const saved = await this.deps.schedulerQueue.saveDraft(message.taskId, turn, safeAttachmentPaths(scope, turn?.attachments), message.editing, { clearReset: message.clearReset === true, ...(schedule ? { schedule } : {}) });
          if (saved) {
            for (const id of drops) this.pendingDrops.delete(id);
            if (drops.length && this.panelDisposed && message.editing) await this.deps.schedulerQueue.update(message.taskId, task => { task.editing = false; });
          }
          if (!message.editing) this.scheduledEdits?.delete(message.taskId);
          this.deps.notifySchedulerQueue?.(!message.editing);
        } catch (error) { this.panel.webview.postMessage({ type: 'scheduleTaskFailed', error: error.message }); }
        finally {
          for (const id of drops) {
            const drop = this.pendingDrops.get(id);
            if (!drop) continue;
            drop.writes--;
            if (this.panelDisposed) this.recoverDrop(id);
          }
        }
        break;
      }
      case 'setQueuedModels': this.deps.chatWindowManager.runFor(message.chatId)?.setQueuedModels(message.changes); break;
      case 'reorderQueuedTurns': this.deps.chatWindowManager.runFor(message.chatId)?.reorderQueuedTurns(message.ids); break;
      case 'setQueueOrder': this.deps.chatWindowManager.runFor(message.chatId)?.setQueueOrder(message.order); break;
      case 'importTurnQueue': {
        const run = this.deps.chatWindowManager.runFor(message.chatId);
        // Import the old webview-only queue once. Old versions never persisted an intentional pause.
        if (run && !run.chat.turnQueueImported && Array.isArray(message.turns)) {
          run.chat.turnQueueImported = true;
          for (const turn of message.turns) if (turn?.id && typeof turn.text === 'string' && turn.text.trim() && !run.queue.some((next) => next.id === String(turn.id))) run.queue.push({ id: String(turn.id), text: turn.text, promptTitle: cleanPromptTitle(turn.promptTitle), modelId: turn.modelId, attachments: safeAttachmentPaths(this.deps, turn.attachments), verify: Boolean(turn.verify), pipeline: Boolean(turn.pipeline), queued: true });
          run.queueChanged();
          void run.drain();
        } else if (run) this.postTurnQueue(run);
        break;
      }
      case 'steerQueuedTurn': {
        const run = this.deps.chatWindowManager.runFor(message.chatId);
        const queued = run?.queue.find(turn => turn.id === message.id);
        const accounts = run?.deps.cliAccounts || run?.deps.authGate?.accounts;
        if (queued?.modelId === 'auto' && accounts && !(await accounts.checkAutoAgents(favoriteAgents(accounts.enabledAgents()))).length) {
          run.post({ type: 'notice', text: 'No favorite model is currently available to Auto. This prompt remains queued.' });
          break;
        }
        const waiting = queued && !queued.scheduled && run.pendingUsageReset(queued.modelId);
        if (waiting) {
          await run.scheduleQueuedUntilReset(waiting.model, '', { notBefore: waiting.notBefore });
          break;
        }
        const turn = run?.removeQueuedTurn(message.id);
        if (turn) await run.startTurn({ ...turn, steer: true });
        break;
      }
      case 'openClankerKeybindings': await vscode.commands.executeCommand('workbench.action.openGlobalKeybindings', 'Clanker'); break;
      case 'openFile': await this.openFile(message.path, message.line, { edit: message.edit === true, fallbackPaths: message.fallbackPaths, withinRootOnly: message.bare === true }); break;
      case 'revealFile': await this.revealFile(message.path, message.fallbackPaths); break;
      case 'previewFile': await this.previewFile(message.path, message.requestId, message.officeLayout === true, message.transcodeAudio === true, message.fallbackPaths, message.imageSize === true, message.bare === true); break;
      case 'blenderRender': await this.handleBlenderRender(message); break;
      case 'cancelBlenderRender': this.cancelBlenderRender(message.requestId); break;
      case 'copyFilePath': await this.copyFileRef(message.path, message.mode, message.fallbackPaths); break;
      case 'openUrl': {
        if (typeof message.url !== 'string' || !/^(https?:|mailto:)/i.test(message.url)) break;
        const uri = vscode.Uri.parse(message.url);
        if (vscode.workspace.getConfiguration('aiChatPanel').get('confirmExternalLinks', false)) {
          const action = await vscode.window.showInformationMessage(
            'Open this external link?', { modal: true, detail: message.url }, 'Open',
          );
          if (action !== 'Open') break;
        }
        const opened = await vscode.env.openExternal(uri);
        if (!opened && /^mailto:/i.test(message.url)) vscode.window.showWarningMessage('Could not open your default mail app.');
        break;
      }
      case 'openLivePreview': {
        if (!isLoopbackHttpUrl(message.url)) break;
        const chatId = this.run?.chat?.id || '';
        const viewColumn = this.panel?.sidebar ? vscode.ViewColumn.One : vscode.ViewColumn.Beside;
        void probeLoopbackLive(message.url).then((isLive) => {
          if (!isLive) {
            void this.panel?.webview.postMessage({ type: 'livePreviewState', chatId, url: message.url, live: false });
            return;
          }
          this.deps.livePreviewWatch?.watch(message.url, { chatId });
          this.deps.stageManager?.openWeb({
            url: message.url,
            title: typeof message.title === 'string' && message.title.trim() ? message.title.trim() : 'Live Preview',
            displayUrl: typeof message.displayUrl === 'string' ? message.displayUrl : undefined,
            kind: message.kind === 'cad' ? 'cad' : 'web',
            preserveFocus: message.preserveFocus === true,
            viewColumn,
            chatId,
            owner: 'user',
          });
        }).catch(() => {});
        break;
      }
      case 'probeLivePreview': {
        if (!isLoopbackHttpUrl(message.url)) break;
        const chatId = this.run?.chat?.id || '';
        void this.deps.livePreviewWatch?.checkNow(message.url, { chatId });
        break;
      }
      case 'openCadStage': {
        const rawPath = typeof message.path === 'string' ? message.path.trim() : '';
        if (!rawPath) break;
        const resolved = await resolveFileRef(rawPath, this.run?.deps?.workspaceDir || this.deps.workspaceDir);
        if (!resolved) break;
        const viewColumn = this.panel?.sidebar ? vscode.ViewColumn.One : vscode.ViewColumn.Beside;
        await this.deps.stageManager?.openCad({
          filePath: resolved,
          name: typeof message.name === 'string' ? message.name : path.basename(resolved),
          ext: typeof message.ext === 'string' ? message.ext : '',
          sourceHint: typeof message.sourceHint === 'string' ? message.sourceHint : '',
          preserveFocus: message.preserveFocus === true,
          viewColumn,
          chatId: this.run?.chat?.id || '',
          owner: 'user',
        });
        break;
      }
      case 'openGithubStage': {
        const repoRoot = this.run?.deps?.workspaceDir || this.deps.workspaceDir || '';
        const viewColumn = this.panel?.sidebar ? vscode.ViewColumn.One : vscode.ViewColumn.Beside;
        await this.deps.stageManager?.openGithub({
          repoRoot,
          kind: typeof message.kind === 'string' ? message.kind : '',
          number: message.number ? Number(message.number) : null,
          url: typeof message.url === 'string' ? message.url : '',
          tab: typeof message.tab === 'string' ? message.tab : '',
          preserveFocus: message.preserveFocus === true,
          viewColumn,
          chatId: this.run?.chat?.id || '',
          owner: 'user',
        });
        break;
      }
      case 'queryFiles': await this.postWorkspaceFiles(); break;
      case 'queryGithubRefs': {
        const run = this.run;
        const repoRoot = run?.deps?.workspaceDir || this.deps.workspaceDir;
        const svc = getGithubRefs(this.deps.sessionDir);
        const res = await svc.query(repoRoot, message.query || '', {
          onUpdate: (fresh) => {
            if (this.run === run) {
              this.panel.webview.postMessage({ type: 'githubRefs', requestId: message.requestId, chatId: run.chat.id, ...fresh });
            }
          },
        }).catch(() => ({ items: [], source: 'local', offline: true }));
        if (this.run === run) {
          this.panel.webview.postMessage({ type: 'githubRefs', requestId: message.requestId, chatId: run.chat.id, ...res });
        }
        break;
      }
      case 'fetchGithubImage': {
        if (typeof message.url !== 'string') break;
        const run = this.run;
        const repoRoot = run?.deps?.workspaceDir || this.deps.workspaceDir;
        const dataUrl = await fetchGithubImageDataUrl(message.url, { cwd: repoRoot }).catch(() => '');
        if (this.run === run) {
          this.panel.webview.postMessage({ type: 'githubImageData', requestId: message.requestId, url: message.url, dataUrl });
        }
        break;
      }
      case 'inspectGithubRef': {
        const run = this.run;
        const repoRoot = run?.deps?.workspaceDir || this.deps.workspaceDir;
        const svc = getGithubRefs(this.deps.sessionDir);
        try {
          const detail = await svc.inspect(repoRoot, { kind: message.kind || 'pr', number: message.number, url: message.url || '' });
          if (this.run === run) {
            this.panel.webview.postMessage({ type: 'githubRefDetail', requestId: message.requestId, chatId: run.chat.id, detail });
          }
        } catch (error) {
          if (this.run === run) {
            this.panel.webview.postMessage({ type: 'githubRefDetail', requestId: message.requestId, chatId: run.chat.id, error: error.message });
          }
        }
        break;
      }
      case 'queryWorktreeMentions': {
        const run = this.run;
        const repoRoot = run?.deps?.workspaceDir || this.deps.workspaceDir;
        let worktrees = [];
        if (repoRoot) {
          worktrees = await chatWorktree.listAllWorktreesAsync(repoRoot).catch(() => []);
        }
        const routines = this.deps.chatWindowManager?.ensureRoutines?.();
        const lanes = [];
        for (const r of routines?.list?.({ parentChatId: run.chat.id }) || []) {
          for (const [laneId, rawLane] of Object.entries(r.lanes || {})) {
            const lane = rawLane as AnyRecord;
            lanes.push({ id: laneId, title: lane.title || laneId, branch: lane.worktree?.branch || '', path: lane.worktree?.path || '', status: lane.status });
          }
        }
        if (this.run === run) {
          this.panel.webview.postMessage({
            type: 'worktreeMentions',
            chatId: run.chat.id,
            worktrees: worktrees.map((w) => ({ branch: w.branch || 'detached', path: w.path, isMain: w.isMain, managed: w.managed })),
            lanes,
          });
        }
        break;
      }
      case 'contactsList': {
        this.panel.webview.postMessage({ type: 'contactsList', contacts: contactsStore.list(contactsFile(this.deps.sessionDir)) });
    this.panel.webview.postMessage({ type: 'secureRecipientsList', recipients: secureRecipientsStore.list(secureRecipientsStore.recipientsFile(this.deps.sessionDir)) });
        break;
      }
      case 'contactsAdd': {
        try {
          const added = contactsStore.add(contactsFile(this.deps.sessionDir), message.contact || message);
          this.panel.webview.postMessage({ type: 'contactsList', contacts: contactsStore.list(contactsFile(this.deps.sessionDir)), added });
        } catch (error) {
          this.panel.webview.postMessage({ type: 'notice', text: error.message });
        }
        break;
      }
      case 'contactsRemove': {
        contactsStore.remove(contactsFile(this.deps.sessionDir), message.id || message.handle);
        this.panel.webview.postMessage({ type: 'contactsList', contacts: contactsStore.list(contactsFile(this.deps.sessionDir)) });
    this.panel.webview.postMessage({ type: 'secureRecipientsList', recipients: secureRecipientsStore.list(secureRecipientsStore.recipientsFile(this.deps.sessionDir)) });
        break;
      }
      case 'postTurnShareAction': {
        const id = message.chatId || this.run?.chat?.id;
        const chat = this.deps.chatWindowManager?.runs.get(id)?.chat || (id ? await this.deps.chatStore.loadAsync(id) : null);
        if (!chat) break;
        const project = this.deps.projects?.get(chat.projectId);
        const config = this.deps.routing?.getConfig?.();
        if (project?.private || chat.private || (config && require('./lib/routing.ts').privateProject({
          project: chat.projectId || this.deps.workspaceDir,
          project_aliases: [project?.name, project?.root, chat.projectRoot, this.deps.workspaceDir],
        }, config))) {
          this.panel.webview.postMessage({ type: 'postTurnShareResult', requestId: message.requestId, error: 'Sharing is disabled for this private project.' });
          break;
        }
        try {
          const { bundle } = await chatShare.buildShare(
            chat,
            [Number(message.turnIndex)],
            { replyOnly: message.replyOnly !== false, extraRules: true, thoughts: false, tools: false, attachments: false },
            { workspaceDir: this.deps.workspaceDir || '', attachmentsDir: this.deps.attachmentsDir },
          );
          if (message.action === 'copy') {
            await vscode.env.clipboard.writeText(chatShare.shareMarkdown(bundle));
            this.panel.webview.postMessage({ type: 'postTurnShareResult', requestId: message.requestId, state: 'copied', recipient: message.recipient || '' });
          } else if (message.action === 'save') {
            const slug = String(message.recipient || 'share').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
            const target = await vscode.window.showSaveDialog({
              defaultUri: vscode.Uri.file(path.join(os.homedir(), `reply-for-${slug}.clanker-share`)),
              saveLabel: 'Save share',
              filters: { 'Clanker share': ['clanker-share'] },
            });
            if (!target) {
              this.panel.webview.postMessage({ type: 'postTurnShareResult', requestId: message.requestId, state: 'cancelled' });
              break;
            }
            if (target.scheme !== 'file') throw new Error('Choose a local file.');
            await fs.promises.writeFile(target.fsPath, JSON.stringify(bundle), { mode: 0o600 });
            this.panel.webview.postMessage({ type: 'postTurnShareResult', requestId: message.requestId, state: 'saved', recipient: message.recipient || '' });
          }
        } catch (error) {
          this.panel.webview.postMessage({ type: 'postTurnShareResult', requestId: message.requestId, error: error.message });
        }
        break;
      }
      case 'openExternalUrl': {
        const raw = String(message.url || '').trim();
        if (/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:pull|issues)\/\d+(?:[/?#][^\s]*)?$/i.test(raw)) {
          void vscode.env.openExternal(vscode.Uri.parse(raw));
        }
        break;
      }
      case 'querySlashCommands': {
        const run = this.run;
        const commands = await this.deps.slashCommands.list();
        if (this.run === run) this.panel.webview.postMessage({ type: 'slashCommands', commands });
        break;
      }
      case 'refreshSidebar': await this.refreshSidebar(); break;
      case 'windowActive': this.deps.chatWindowManager.setActive(this); break;
      case 'micToggle': await this.handleMicToggle(); break;
      case 'micCancel': await this.handleMicCancel(); break;
      case 'voiceHotkeyEdge': {
        const phase = message.phase === 'up' ? 'up' : 'down';
        this.deps.onWebviewHotkeyEdge?.(phase);
        break;
      }
      case 'polishPrompt': await this.polishPrompt(message); break;
      case 'voiceDraftEdited': {
        const paths = voicePaths();
        const projectId = this.chat.projectId || '';
        const known = new Set(voiceDictionary.listEnabledTerms(paths, projectId).map((term) => term.toLowerCase()));
        const corrections = learnedCorrections(message.original, message.edited, message.source).filter((item) => item.term.length <= 60);
        // If the user corrected a mishearing of a term already in the dictionary, remember the phonetic alias passively.
        for (const item of corrections) {
          if (item.misheard && known.has(item.term.toLowerCase())) {
            try { voiceDictionary.recordCorrection(paths, { term: item.term, misheard: item.misheard, projectId }); } catch {}
          }
        }
        const terms = corrections.filter((item) => !known.has(item.term.toLowerCase())).map((item) => item.term);
        this.panel.webview.postMessage({ type: 'voiceDictionarySuggestions', requestId: message.requestId, terms });
        break;
      }
      case 'voiceDictionarySave': await this.learnVoiceCorrections(message.original, message.edited, message.term, message.requestId, message.source); break;
      case 'scheduleTask': await this.scheduleTask(message); break;
      case 'authAction': if (providers.has(message.agent)) void this.deps.authGate?.act(message.agent); break; // the sign-in banner's main button
      case 'authRecheck': if (providers.has(message.agent)) void this.deps.authGate?.recheck(message.agent); break;
      case 'apiCapChoice': {
        const hold = this.run.chat.capHold;
        if (message.choice === 'settings') {
          this.panel.webview.postMessage({ type: 'openSettingsTab', tab: 'accounts', focus: '.cs-apikeys' });
          break;
        }
        delete this.run.chat.capHold;
        this.run.save();
        this.run.post({ type: 'apiCapHold', chatId: this.run.chat.id, cleared: true });
        if (!hold || message.choice === 'dismiss') break;
        const prompt = hold.reason === 'start' ? (hold.prompt || '') : 'continue';
        if (!prompt) break;
        if (hold.reason === 'midTurn' && this.run.queuePaused) this.run.pauseQueue(false);
        const useKey = message.choice === 'key' && hold.nextKey?.id ? { apiKeyId: hold.nextKey.id } : { skipApiKey: true };
        void this.run.startTurn({ text: prompt, modelId: hold.modelId || this.activeModelId, attachments: safeAttachmentPaths(this.deps, hold.attachments || hold.files), ...useKey }, { origin: this });
        break;
      }
      case 'scheduleQueuedTurn': {
        const run = this.deps.chatWindowManager.runFor(message.chatId);
        const turn = run?.queue.find(item => item.queued && item.id === message.id);
        if (!turn || turn.scheduling) break;
        turn.scheduling = true;
        turn.editing = true; // Hold its slot until the scheduled copy is safely persisted.
        const draft = message.turn || turn;
        const isAuto = draft.modelId === 'auto' || message.task?.model === 'auto';
        const model = isAuto ? 'auto' : (modelOption(draft.modelId)?.agent || message.task?.model || message.agent || chatModelFor(run.chat, 'claude')?.agent || 'claude');
        let savedTask = null;
        const saved = await this.scheduleTask({ task: { ...message.task, model, modelId: isAuto ? 'auto' : draft.modelId, ...(isAuto && !message.task?.resetAgent && message.agent ? { resetAgent: message.agent } : {}), prompt: draft.text, ...(draft.promptTitle || turn.promptTitle ? { promptTitle: cleanPromptTitle(draft.promptTitle || turn.promptTitle) } : {}), ...(turn.pauseBefore ? { pauseBefore: true } : {}), dispatchTrigger: message.task?.dispatchTrigger || 'quota-reset' }, attachments: draft.attachments, run, onSaved: (item) => { savedTask = item; } });
        if (saved) {
          if (savedTask?.id) {
            const oldKey = `turn:${turn.id}`, newKey = `scheduled:${savedTask.id}`;
            if (run.queueOrder.includes(oldKey)) {
              run.queueOrder = cleanQueueOrder(run.queueOrder.map((key) => (key === oldKey ? newKey : key)));
            } else {
              const allTasks = this.deps.schedulerQueue?.loaded ? this.deps.schedulerQueue.tasks : [];
              const existingKeys = [
                ...allTasks.filter((t) => t.status === 'pending' && t.chatId === run.chat.id && t.id !== savedTask.id).map((t) => `scheduled:${t.id}`),
                ...run.queue.filter((q) => q.queued).map((q) => (q.id === turn.id ? newKey : `turn:${q.id}`)),
              ];
              run.queueOrder = cleanQueueOrder(existingKeys);
            }
          }
          run.removeQueuedTurn(turn.id);
        } else { delete turn.scheduling; turn.editing = false; run.queueChanged(); }
        this.queueEdits?.delete(`${message.chatId}:${turn.id}`);
        break;
      }
      case 'scheduleMode': this.deps.setScheduleMode?.(message.mode); break; // the mode the last scheduled prompt used
      case 'remoteControl': void this.run.toggleRemote(); break;
      case 'undoTurn': void this.undoLastTurn(); break;
      case 'openTurnDiff': void this.openTurnDiff(message.index); break;
      case 'requestTurnHunks': void this.sendTurnHunks(message.index); break;
      case 'revertTurnHunk': void this.revertTurnHunk(message.fileIndex, message.hunkIndex); break;
      case 'reviewCommand': void this.reviewCommand(message.args, message.modelId); break;
      case 'hooksCommand': void this.hooksCommand(); break;
      case 'memoryCommand': void this.memoryCommand(); break;
      case 'initCommand': void this.initCommand(); break;
      case 'agentCommand': void this.agentCommand(message.args); break;
      case 'tasksCommand': void this.tasksCommand(); break;
      case 'trustCommand': void this.trustCommand(); break;
      case 'backgroundShellTool': void this.backgroundShellTool(message); break;
      case 'loopCommand': void this.loopCommand(message.args, message.modelId); break;
      case 'routineCommand': void this.routineCommand(message.args); break;
      case 'routineAction': void this.handleRoutineAction(message); break;
      case 'worktreeCommand': void this.worktreeCommand(message.args); break;
      case 'requestWorktree': this.pushWorktreeState(); break;
      case 'worktreeMenu': void this.worktreeMenu(); break;
      case 'requestToolOutput': {
        // The full text (and any deferred diff) of one finished card. The index is absolute; the tool id guards against a chat that changed since.
        const entry = message.chatId === this.chat.id && Number.isSafeInteger(message.index) ? this.chat.messages[message.index] : null;
        const event = entry?.role === 'tool' ? entry.event : null;
        const hasDiff = typeof event?.diff === 'string';
        const hasOutput = Boolean(event && (lazyOutputRef(event) || typeof event.output === 'string'));
        const valid = Boolean(event && (hasOutput || hasDiff) && (!message.toolId || event.toolId === message.toolId));
        this.panel.webview.postMessage({
          type: 'toolOutput',
          chatId: message.chatId,
          index: message.index,
          ...(valid ? {
            text: typeof event.output === 'string' ? event.output : '',
            ...(hasDiff ? { diff: event.diff } : {}),
          } : { error: 'This output is no longer available.' }),
        });
        break;
      }
      case 'resolveToolQuote': void this.handleResolveToolQuote(message); break;
      case 'requestSubagentDetails': {
        if (message.chatId !== this.chat.id || typeof message.id !== 'string') break;
        const chatId = this.chat.id;
        subagentDetails(this.chat.messages, message.id, { cwd: this.run.streamEngine.cwd }).then((details) => {
          if (this.chat.id === chatId && (details.output || details.model)) this.panel.webview.postMessage({ type: 'subagentDetails', chatId, id: message.id, ...details });
        }, () => {});
        break;
      }
      case 'requestChatHistory': {
        if (message.chatId !== this.chat.id || !Number.isSafeInteger(message.before) || message.before <= 0 || message.before > this.chat.messages.length) break;
        const after = Number.isSafeInteger(message.after) && message.after >= 0 && message.after < message.before ? message.after : 0;
        // Find in chat jumps to an unloaded turn with a small window around it (leaving a lazy gap if turns were skipped);
        // scrolling into a gap loads one page at a time from whichever edge the reader reached.
        const page = Number.isSafeInteger(message.fromTurn)
          ? historyWindow(this.chat.messages, message.fromTurn, after, message.before)
          : message.direction === 'down'
            ? { ...historyPageForward(this.chat.messages, after, message.before), rangeStart: after, rangeEnd: message.before }
            : { ...historyPage(this.chat.messages, message.before, after), rangeStart: after, rangeEnd: message.before };
        if (!page) break;
        this.panel.webview.postMessage({ type: 'chatHistory', chatId: this.chat.id, requestId: message.requestId, ...page, messages: this.webviewMessages(page.messages) });
        break;
      }
      case 'findInChat': {
        if (message.chatId !== this.chat.id || typeof message.query !== 'string') break;
        const toolMatches = [];
        const turns = chatFind.find(this.chat.messages, message.query.slice(0, 500), {
          previewMax: TOOL_PREVIEW_MAX, previewChars: TOOL_PREVIEW_CHARS,
          repliesOnly: Boolean(message.repliesOnly),
          onLazyToolMatch: (turn, index, count) => toolMatches.push([turn, index, count]),
        });
        this.panel.webview.postMessage({ type: 'findResults', chatId: this.chat.id, requestId: message.requestId, turns, toolMatches });
        break;
      }
      case 'verifyInfo': this.panel.webview.postMessage({ type: 'verifyInfo', command: vscode.workspace.getConfiguration('aiChatPanel').get('verifyCommand', '') }); break;
      case 'setVerifyCommand': {
        const command = String(message.command || '').replace(/[`\r\n]+/g, ' ').trim().slice(0, 200);
        void vscode.workspace.getConfiguration('aiChatPanel').update('verifyCommand', command, vscode.ConfigurationTarget.Global).then(() => this.panel.webview.postMessage({ type: 'verifyInfo', command }));
        break;
      }
      case 'requestPostTurnConfig': this.postPostTurnConfig(); break;
      case 'compactContext': this.triggerManualCompact(typeof message.focus === 'string' ? message.focus : ''); break;
      case 'setPostTurnConfig': {
        const store = this.deps.postTurnStore;
        if (!store) break;
        const projectId = String(message.projectId || this.chat.projectId || 'default').trim() || 'default';
        const current = store.get(projectId);
        const next = postTurnChecks.normalizePostTurnConfig({ ...current, ...(message.config || {}) });
        store.set(projectId, next);
        for (const host of this.deps.chatWindowManager?.hosts || [this]) {
          host.postPostTurnConfig();
          host.settingsPane?.postPostTurnSettings(projectId);
        }
        break;
      }
      case 'restoreScheduledTask': if (message.taskId) {
        if (await this.deps.schedulerQueue.restore(message.taskId)) {
          if (Array.isArray(message.order)) this.deps.chatWindowManager.runFor(message.chatId)?.setQueueOrder(message.order);
          this.deps.notifySchedulerQueue?.(true);
        }
      } break;
      case 'editScheduledTask': {
        try { await this.deps.schedulerQueue.editPrompt(message.taskId, message.prompt); } catch (error) { this.panel.webview.postMessage({ type: 'scheduleTaskFailed', error: error.message }); }
        this.deps.notifySchedulerQueue?.();
        break;
      }
      case 'setScheduledModels': {
        await this.deps.schedulerQueue.setModels(message.changes);
        this.deps.notifySchedulerQueue?.();
        break;
      }
      case 'setScheduledPauseBefore': {
        if (message.taskId) {
          await this.deps.schedulerQueue.update(message.taskId, (item) => {
            if (item.status !== 'pending') return;
            if (message.pauseBefore) item.pauseBefore = true;
            else delete item.pauseBefore;
          });
          this.deps.notifySchedulerQueue?.();
        }
        break;
      }
      case 'unscheduleToQueue': {
        const allTasks = await this.deps.schedulerQueue.getQueue();
        const task = message.taskId ? allTasks.find((item) => item.id === message.taskId && item.status === 'pending') : null;
        if (!task) break;
        const targetChatId = task.chatId || message.chatId;
        const run = targetChatId ? this.deps.chatWindowManager.runFor(targetChatId) : this.run;
        if (!run || (task.chatId && run.chat.id !== task.chatId)) break;
        const scope = this.deps.projects?.context(task.projectId || run.chat.projectId) || run.deps || this.deps;
        const copiedAttachments = [];
        if (Array.isArray(task.attachments) && task.attachments.length && scope.attachmentsDir) {
          fs.mkdirSync(scope.attachmentsDir, { recursive: true });
          for (const attachment of task.attachments) {
            const src = path.resolve(task.workspaceDir || this.deps.schedulerQueue.workspaceDir || scope.workspaceDir || this.deps.workspaceDir, attachment.absolutePath || attachment.relativePath);
            if (!fs.existsSync(src)) continue;
            const dest = path.join(scope.attachmentsDir, `${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${cleanAttachmentName(attachment.name || path.basename(src))}`);
            try { fs.copyFileSync(src, dest); copiedAttachments.push(dest); } catch { /* skip unreadable attachment */ }
          }
        }
        const newId = `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const attachments = safeAttachmentPaths(scope, copiedAttachments);
        const modelId = task.modelId || (task.model === 'auto' ? 'auto' : chatModelFor(run.chat, task.model)?.id);
        const oldKey = `scheduled:${task.id}`, newKey = `turn:${newId}`;
        if (run.queueOrder.includes(oldKey)) {
          run.queueOrder = cleanQueueOrder(run.queueOrder.map((key) => (key === oldKey ? newKey : key)));
        } else {
          const existingKeys = [
            ...allTasks.filter((t) => t.status === 'pending' && t.chatId === run.chat.id).map((t) => (t.id === task.id ? newKey : `scheduled:${t.id}`)),
            ...run.queue.filter((q) => q.queued).map((q) => `turn:${q.id}`),
          ];
          run.queueOrder = cleanQueueOrder(existingKeys);
        }
        run.queue.push({
          id: newId,
          text: task.prompt,
          ...(task.promptTitle ? { promptTitle: cleanPromptTitle(task.promptTitle) } : {}),
          modelId,
          attachments,
          ...(task.pauseBefore ? { pauseBefore: true } : {}),
          queued: true,
        });
        await this.deps.schedulerQueue.dequeue(task.id);
        run.queueChanged();
        this.deps.notifySchedulerQueue?.();
        void run.drain();
        break;
      }
      case 'reorderScheduledTasks': await this.deps.schedulerQueue.reorder(message.ids); this.deps.notifySchedulerQueue?.(); break;
      case 'requestChatDetail': this.panel.webview.postMessage({ type: 'chatDetail', chat: this.deps.chatStore.load(message.id) }); break;
      case 'revertToMessage': return this.revertToMessage(message.index);
      case 'requestGitTree': void this.sendGitTree(message); break;
      case 'closeGitTree': this.gitTreeWatcher?.dispose(); this.gitTreeWatcher = null; this.gitTreeOpen = false; break;
      case 'requestCommitChanges': void this.sendCommitChanges(message.sha); break;
      case 'gitTreeAction': void this.handleGitTreeAction(message); break;
      case 'locateBinaries': {
        refreshBinaries();
        this.deps.codexCommands.refresh();
        const results = providers.ids().map((agent) => locate(agent));
        this.deps.sessionManager.refreshCommands?.(agentList());
        this.panel.webview.postMessage({ type: 'binariesLocated', results, agent: message.agent });
        this.panel.webview.postMessage({ type: 'slashCommands', commands: await this.deps.slashCommands.list() });
        break;
      }
      // The Chat Settings popup (fleet, Telegram, tunnel, site setup, ...): the launcher's handler answers, into this window.
      default: this.settingsPane?.handleMessage(message); break;
    }
  }

  /** Answers an approval or question card; the other windows showing this chat settle theirs the way this one did (`message.settled`). */
  answerCard(message, reply) {
    if (this.run.respond(message.actionId, reply) === false || !message.settled) return;
    this.run.post({ type: 'cardSettled', actionId: message.actionId, text: String(message.settled.text || ''), tone: message.settled.tone === 'allowed' ? 'allowed' : 'denied' }, { except: this });
  }

  async scheduleTask({ task = null, attachments = [], run = this.run, onSaved = null }: AnyRecord = {}) {
    // A limit-reset "continue" belongs to this chat (the webview may not know a fresh chat's id yet).
    // A scheduled prompt belongs to the chat it was written in (it comes back there, in the queue strip) and a "continue"
    // goes in front of the others.
    const isAuto = task?.model === 'auto' || task?.modelId === 'auto';
    task = {
      ...task,
      chatId: run.chat.id,
      projectId: run.chat.projectId,
      workspaceDir: run.deps.workspaceDir,
      ...(isAuto ? { model: 'auto', modelId: 'auto' } : { modelId: task.modelId || chatModelFor(run.chat, task.model)?.id }),
    };
    try {
      const scope = this.deps.projects?.context(run.chat.projectId) || run.deps;
      const continuing = task?.dispatchTrigger === 'quota-reset' && /^\s*continue\s*[.!]?\s*$/i.test(task.prompt);
      if (continuing) {
        const existing = (await this.deps.schedulerQueue.getQueue()).find(item => item.chatId === task.chatId && item.model === task.model && item.dispatchTrigger === 'quota-reset' && item.status === 'pending' && /^\s*continue\s*[.!]?\s*$/i.test(item.prompt));
        const lastLimit = task.fromLimit === true ? run.chat.messages.findLastIndex(item => item.role === 'assistant' && isLimitNotice(item.text)) : -1;
        if (existing || (lastLimit >= 0 && run.chat.messages.slice(lastLimit + 1).some(item => item.role === 'user' && /^\s*continue\s*[.!]?\s*$/i.test(item.text)))) {
          this.panel.webview.postMessage({ type: 'taskScheduled' });
          this.deps.notifySchedulerQueue?.();
          return true;
        }
      }
      // "When the usage resets" waits for that moment even while there is quota left; without this a prompt scheduled with
      // 3 hours to go was sent within seconds, because the watchdog only asked whether usage was available.
      if (task?.dispatchTrigger === 'quota-reset') {
        const notBefore = await this.quotaResetNotBefore(task, run);
        task = { ...task, ...(notBefore ? { notBefore } : {}), ...(task.fromLimit === true ? {} : { manual: true }) };
      }
      const saved = await this.deps.schedulerQueue.enqueue(task, safeAttachmentPaths(scope, attachments));
      if (continuing) {
        const mine = (await this.deps.schedulerQueue.getQueue()).filter((item) => item.status === 'pending' && item.chatId === task.chatId && item.id !== saved.id);
        await this.deps.schedulerQueue.reorder([saved.id, ...mine.map((item) => item.id)]);
        run.startVersion++;
        run.queueOrder = [`scheduled:${saved.id}`, ...run.queueOrder.filter(key => key.slice(key.indexOf(':') + 1) !== saved.id)];
        run.queueChanged();
      }
      onSaved?.(saved);
      this.panel.webview.postMessage({ type: 'taskScheduled' });
      this.deps.notifySchedulerQueue?.();
      return true;
    } catch (error) {
      this.panel.webview.postMessage({ type: 'scheduleTaskFailed', error: error.message });
      return false;
    }
  }

  /** Resolves the reset deadline ISO string for a quota-reset task from the latest limit notice or live quota. */
  async quotaResetNotBefore(task, run = this.run) {
    const quotas = await readQuotas();
    if (task.model === 'auto') {
      const refAgent = task.resetAgent && providers.has(task.resetAgent) ? task.resetAgent : null;
      if (refAgent) {
        const quota = quotaFor(quotas, null, refAgent);
        const resetsAt = task.resetWindow === '7d' ? quota?.secondary?.resetsAt : quota?.resetsAt;
        if (typeof resetsAt === 'number' && resetsAt * 1000 > Date.now()) return new Date(resetsAt * 1000).toISOString();
      }
      const enabled = this.deps.cliAccounts ? this.deps.cliAccounts.enabledAgents() : providers.ids();
      const windows = enabled.map(agent => {
        const quota = quotaFor(quotas, null, agent);
        const win = task.resetWindow === '7d' ? quota?.secondary : quota;
        return { remaining: win?.remaining, resetsAt: win?.resetsAt };
      }).filter(win => typeof win.resetsAt === 'number' && win.resetsAt * 1000 > Date.now());
      const exhausted = windows.filter(win => typeof win.remaining === 'number' && win.remaining <= 0);
      const pool = exhausted.length ? exhausted : windows;
      return pool.length ? new Date(Math.min(...pool.map(win => win.resetsAt)) * 1000).toISOString() : null;
    }
    const quota = quotaFor(quotas, task.modelId, task.model);
    const resetsAt = task.resetWindow === '7d' ? quota?.secondary?.resetsAt : quota?.resetsAt; // the week's reset, or the 5-hour window's
    const lastReply = run?.chat?.messages?.findLast(item => item.role === 'assistant');
    const sameSource = lastReply && lastReply.agent === task.model && (task.model !== 'gemini' || !lastReply.modelLabel || !task.modelId || modelOption(task.modelId)?.label === lastReply.modelLabel);
    const named = sameSource && isLimitNotice(lastReply.text) ? resetsInMs(lastReply.text) : null; // the limit notice's own reset time wins
    const namedAt = named === null ? 0 : (Date.parse(lastReply.at) || Date.now()) + named;
    if (namedAt > Date.now()) return new Date(namedAt).toISOString();
    if (typeof resetsAt === 'number' && resetsAt * 1000 > Date.now()) return new Date(resetsAt * 1000).toISOString();
    return null;
  }

  /** P17-Z: a pending task leaves the queue for this window, back into the composer or straight out through the auto-router. */
  async takeScheduledTask(taskId, sendNow, chooseModel = false) {
    const task = (await this.deps.schedulerQueue.getQueue()).find((item) => item.id === taskId && item.status === 'pending');
    if (!task) return;
    let autoAgents;
    if (sendNow && task.model === 'auto') {
      const accounts = this.deps.cliAccounts || this.deps.authGate?.accounts;
      const favorites = favoriteAgents(accounts?.enabledAgents());
      autoAgents = await (accounts?.checkAutoAgents(favorites) ?? favorites);
      if (!autoAgents.length) {
        this.panel.webview.postMessage({ type: 'notice', text: 'No favorite model is currently available to Auto. This prompt remains scheduled.' });
        return;
      }
    }
    if (sendNow && task.dispatchTrigger === 'quota-reset') {
      const quotas = await readQuotas();
      const apiPool = this.deps.geminiApiKeys || require('./lib/gemini-api-keys.ts').getCurrent();
      const apiBacked = task.model === 'gemini' && Boolean(apiPool?.hasAvailableBudget(task.modelId || task.model, { source: 'manual' }));
      const blocked = apiBacked
        ? false
        : task.model === 'auto'
          ? (Date.parse(task.notBefore) > Date.now() || !quotaAvailable(quotas, task, autoAgents))
          : (() => {
              const quota = quotaFor(quotas, task.modelId, task.model);
              return Date.parse(task.notBefore) > Date.now() || quota?.remaining === 0 || quota?.secondary?.remaining === 0;
            })();
      if (blocked) {
        this.panel.webview.postMessage({ type: 'notice', text: 'This prompt is waiting for its usage reset. It remains scheduled.' });
        return;
      }
    }
    if (this.deps.projects) {
      const projectId = task.projectId || this.deps.chatStore.load(task.chatId)?.projectId;
      try { this.deps.projects.context(projectId); } catch (error) { this.panel.webview.postMessage({ type: 'notice', text: error.message }); return; }
      if (this.chat.projectId !== projectId) {
        this.panel.webview.postMessage({ type: 'chatLoading' });
        this.attach(this.deps.chatWindowManager.runFor(task.chatId, projectId) || this.deps.chatWindowManager.runFor(null, projectId));
      }
    }
    if (!sendNow) {
      await this.deps.schedulerQueue.update(taskId, item => { if (item.status === 'pending') item.editing = true; });
      this.scheduledEdits ||= new Set();
      this.scheduledEdits.add(taskId);
    }
    // Staged copies live in the scheduler's folder; the composer only accepts its own attachments dir, so copy them over first.
    const files = [];
    for (const attachment of task.attachments || []) {
      const file = path.join(this.deps.attachmentsDir, `${Date.now()}_${attachment.name}`);
      try { fs.copyFileSync(path.resolve(task.workspaceDir || this.deps.schedulerQueue.workspaceDir || this.deps.workspaceDir, attachment.absolutePath || attachment.relativePath), file); files.push(this.attachmentMetadata(file, attachment.mimeType || '')); } catch {
        if (!sendNow) {
          await this.deps.schedulerQueue.update(taskId, item => { item.editing = false; });
          this.scheduledEdits?.delete(taskId);
          this.panel.webview.postMessage({ type: 'notice', text: 'Could not open this prompt for editing because an attachment is unavailable. The original queued prompt has been kept.' });
          return;
        }
      }
    }
    if (sendNow) await this.deps.schedulerQueue.dequeue(taskId);
    this.deps.notifySchedulerQueue?.();
    this.panel.reveal(undefined, false);
    // Sent now, it keeps Auto or the provider it was scheduled for.
    const modelId = task.model === 'auto' || task.modelId === 'auto' ? 'auto' : (task.modelId || defaultModel(task.model)?.id || 'auto');
    const schedule = {
      dispatchTrigger: task.dispatchTrigger,
      ...(task.dispatchTime ? { dispatchTime: task.dispatchTime } : {}),
      ...(task.resetWindow ? { resetWindow: task.resetWindow } : {}),
      ...(task.notBefore ? { notBefore: task.notBefore } : {}),
    };
    this.panel.webview.postMessage({ type: 'restoreScheduledDraft', taskId: task.id, text: task.prompt, promptTitle: task.promptTitle, files, sendNow: Boolean(sendNow), modelId, chooseModel, schedule });
  }

  get chat() { return this.run?.chat; }
  async addProject(planning = false) {
    const folders = planning ? null : await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, openLabel: 'Use project folder' });
    if (!planning && !folders?.length) return null;
    const root = folders?.[0]?.fsPath || null;
    const name = await vscode.window.showInputBox({ title: 'Name your Clanker project', value: root ? path.basename(root) : 'Planning', prompt: 'This name follows the project wherever its folder lives.' });
    if (!name?.trim()) return null;
    const project = this.deps.projects.add(name, root);
    if (project?.root) this.deps.workspaceSync?.syncToWorkspace();
    return project;
  }
  async chooseProject() {
    const registry = this.deps.projects;
    if (!registry) return;
    try {
      const picked = await vscode.window.showQuickPick([
        ...registry.list().map(project => ({ label: project.name, description: project.root || 'Planning only', project })),
        { label: '$(add) Add project…', add: true },
        { label: '$(lightbulb) New planning project…', planning: true },
        { label: '$(gear) Manage projects…', manage: true },
      ], { title: this.chat.projectId ? 'Open a project conversation' : 'Choose the project for this chat', placeHolder: 'Conversations stay bound to their own project.' });
      if (!picked) return;
      if (picked.manage) return this.manageProjects();
      const project = picked.project || await this.addProject(Boolean(picked.planning));
      if (project) await this.openProject(project);
    } catch (error) { vscode.window.showErrorMessage(`Clanker Controller: ${error.message}`); }
  }
  /** Binds this chat (or opens the project's latest chat) to `project`; the picker and the rail's project list both land here. */
  async openProject(project) {
    try {
      const manager = this.deps.chatWindowManager;
      manager.selectedProjectId = project.id;
      void manager.deps.sidebarState?.update('selectedProjectId', project.id);
      this.panel.webview.postMessage({ type: 'chatLoading' });
      // A chat without a project, or a fresh one nothing was sent in, moves to the clicked project (keeping the picked model);
      // a chat with history opens the project's latest chat instead.
      if (this.chat.projectId === project.id) this.replay();
      else if (!this.chat.projectId || manager.isUntouched(this.run)) {
        const previous = this.run;
        const run = manager.bindProject(previous, project.id);
        for (const host of [...previous.hosts]) host.attach(run);
        if (this.run !== run) this.attach(run);
      } else {
        const recent = manager.listChats().find(chat => chat.projectId === project.id);
        this.attach(manager.runFor(recent?.id || null, project.id));
      }
      this.postHistory();
      triggerAutoVoiceScan({ priorityId: project.id });
      if (project.root && this.deps.workspaceSync?.isEnabled()) await this.openProjectExplorer(project.id);
    } catch (error) { vscode.window.showErrorMessage(`Clanker Controller: ${error.message}`); }
  }
  /** Renames a project from its card on the rail; the folder and the chats bound to it are untouched. */
  async renameProject(id, name) {
    try {
      if (!String(name || '').trim()) return;
      this.deps.projects?.update(id, { name });
      this.deps.workspaceSync?.syncToWorkspace();
      for (const entry of this.deps.chatStore.list().filter(chat => chat.projectId === id && chat.models.includes('codex'))) {
        const chat = this.deps.chatWindowManager.runs.get(entry.id)?.chat || this.deps.chatStore.load(entry.id);
        if (chat) void this.deps.codexThreadTitles?.sync(chat, this.deps.projects.get(id));
      }
      for (const host of this.deps.chatWindowManager.hosts) host.postProject();
      this.deps.notifyHistory();
    } catch (error) { vscode.window.showErrorMessage(`Clanker Controller: ${error.message}`); }
  }
  /** Takes a project off the rail after a confirmation; never touches its folder, and never the one this chat is bound to. */
  async removeProject(id) {
    try {
      const project = this.deps.projects?.get(id);
      if (!project || project.id === this.chat.projectId) return;
      const manager = this.deps.chatWindowManager;
      const runs = [...manager.runs.values()].filter(run => run.chat.projectId === id);
      if (runs.some(run => run.turn || run.starting || run.remote || run.streamEngine.hasBackgroundAgents)) throw new Error('Finish or stop this project’s running work before removing it.');
      const bound = manager.listChats().filter(chat => chat.projectId === id).length;
      const confirmed = await vscode.window.showWarningMessage(`Remove "${project.name}" from Clanker?`, { modal: true, detail: `Its folder is not touched.${bound ? ` ${bound} chat${bound === 1 ? '' : 's'} bound to it will ask for another project when opened.` : ''}` }, 'Remove');
      if (confirmed !== 'Remove') return;
      this.deps.projects.remove(id);
      if (project.root) this.deps.workspaceSync?.syncToWorkspace({ removeRoots: [project.root] });
      await manager.pruneProjectFolders?.();
      for (const host of manager.hosts) host.postProject();
      this.deps.notifyHistory();
    } catch (error) { vscode.window.showErrorMessage(`Clanker Controller: ${error.message}`); }
  }
  async manageProjects() {
    const registry = this.deps.projects;
    if (!registry) return;
    try {
      const picked = await vscode.window.showQuickPick([
        ...registry.list().map(project => ({ label: project.name, description: project.root || 'Planning only', project })),
        { label: '$(add) Add project…', add: true },
      ], { title: 'Manage Clanker projects' });
      if (!picked) return;
      if (picked.add) { await this.addProject(); return; }
      const project = picked.project;
      const action = await vscode.window.showQuickPick(['Rename', 'Locate / attach folder', 'Open in Explorer'], { title: project.name });
      if (action === 'Open in Explorer') return this.openProjectExplorer(project.id);
      if (action === 'Rename') {
        const name = await vscode.window.showInputBox({ title: 'Rename project', value: project.name });
        if (name?.trim()) {
          registry.update(project.id, { name });
          this.deps.workspaceSync?.syncToWorkspace();
        }
      } else if (action === 'Locate / attach folder') {
        const runs = [...this.deps.chatWindowManager.runs.values()].filter(run => run.chat.projectId === project.id);
        if (runs.some(run => run.turn || run.starting || run.remote || run.streamEngine.hasBackgroundAgents)) throw new Error('Finish or stop this project’s running work before changing its folder.');
        const folders = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, openLabel: 'Locate project folder' });
        if (!folders?.length) return;
        const previousRoot = project.root;
        const updated = registry.update(project.id, { root: folders[0].fsPath });
        this.deps.workspaceSync?.syncToWorkspace({
          replaced: previousRoot && updated?.root ? [{ from: previousRoot, to: updated.root }] : [],
        });
        for (const run of runs) {
          const hosts = [...run.hosts];
          run.streamEngine.dispose();
          run.chat.sessions = {}; // A native session may still be tied to the previous working directory.
          run.save();
          this.deps.chatWindowManager.runs.delete(run.chat.id);
          const replacement = this.deps.chatWindowManager.runFor(run.chat.id);
          for (const host of hosts) host.attach(replacement);
        }
      }
      for (const host of this.deps.chatWindowManager.hosts) host.postProject();
      this.deps.notifyHistory();
    } catch (error) { vscode.window.showErrorMessage(`Clanker Controller: ${error.message}`); }
  }
  async openProjectExplorer(id = this.chat.projectId) {
    try {
    const project = this.deps.projects?.get(id);
    if (!project?.root) return vscode.window.showInformationMessage('Attach a folder using Manage projects first.');
    this.deps.projects.context(id);
    const uri = vscode.Uri.file(project.root);
    if (this.deps.workspaceSync?.isEnabled?.()) {
      const result = this.deps.workspaceSync.syncToWorkspace();
      if (result.ok === false) throw new Error('VS Code could not add this folder. Use File > Add Folder to Workspace.');
    } else if (!vscode.workspace.workspaceFolders?.some(folder => path.resolve(folder.uri.fsPath).toLowerCase() === project.root.toLowerCase())) {
      const manager = this.deps.chatWindowManager;
      // Persist while the host still exists; a restart need not call dispose().
      for (const run of manager?.runs.values() || []) run.save();
      if (this.deps.watchdog?.chat) this.deps.chatStore.save(this.deps.watchdog.chat);
      const added = vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length || 0, 0, { uri, name: project.name });
      if (!added) throw new Error('VS Code could not add this folder. Use File > Add Folder to Workspace.');
    }
    await vscode.commands.executeCommand('workbench.view.explorer');
    } catch (error) { vscode.window.showErrorMessage(`Clanker Controller: ${error.message}`); }
  }
  projectPins() {
    const projects = this.deps.projects?.list() || [];
    const saved = this.deps.projectPinStore?.get();
    return (Array.isArray(saved) ? saved : [])
      .filter((id, index, ids) => projects.some(project => project.id === id) && ids.indexOf(id) === index).slice(0, 2);
  }
  async pinProject(id, pinned) {
    if (!this.deps.projects?.get(id) || typeof pinned !== 'boolean' || !this.deps.projectPinStore) return;
    const ids = this.projectPins().filter(projectId => projectId !== id);
    if (pinned && ids.length >= 2) {
      this.panel.webview.postMessage({ type: 'notice', text: 'Unpin a favorite before pinning another. The current project always has its own slot.' });
      return;
    }
    if (pinned) ids.push(id);
    try {
      await this.deps.projectPinStore.set(ids);
      for (const host of this.deps.chatWindowManager.hosts) host.postProject();
    } catch (error) {
      this.panel.webview.postMessage({ type: 'notice', text: `Could not save project favorites: ${error.message}` });
      this.postProject();
    }
  }
  postProject() {
    if (!this.deps.projects) return;
    const project = this.deps.projects.get(this.chat.projectId);
    const projects = this.deps.projects.list().map(describeProject);
    const folders = this.deps.chatWindowManager?.listProjectFolders?.() || [];
    this.panel.webview.postMessage({ type: 'project', project, projects, projectFolders: folders, pinnedProjectIds: this.projectPins(), chatId: this.chat.id, required: !project });
    this.postPostTurnConfig();
    this.pushWorktreeState();
  }
  postPostTurnConfig() {
    const store = this.deps.postTurnStore;
    if (!store) return;
    const projectId = this.chat.projectId || 'default';
    const legacyVerifyCommand = vscode.workspace.getConfiguration('aiChatPanel').get('verifyCommand', '');
    const config = store.resolveForProject(projectId, { legacyVerifyCommand });
    this.panel.webview.postMessage({
      type: 'postTurnConfig',
      projectId,
      config,
      pillLabel: postTurnChecks.postTurnPillLabel(config),
    });
  }
  triggerManualCompact(focus = '') {
    if (this.run?.turn || this.run?.starting) {
      this.panel.webview.postMessage({ type: 'notice', text: 'Wait for the current turn to finish before compacting context.' });
      return;
    }
    const hasHistory = (this.chat?.messages || []).some((m) => (m.role === 'user' || m.role === 'assistant') && !m.compact);
    if (!hasHistory) {
      this.panel.webview.postMessage({ type: 'notice', text: 'Nothing to compact in this chat yet.' });
      return;
    }
    const selected = modelOption(this.activeModelId) || modelOption(this.chat.modelId) || defaultModel(this.chat.context?.agent || this.lastRoutedAgent || 'claude');
    if (!selected) {
      this.panel.webview.postMessage({ type: 'notice', text: 'Select a model before compacting context.' });
      return;
    }
    this.run.compact(selected.agent, selected, { auto: false, focus });
  }
  focusProjectTerminal() {
    try {
      const { project, workspaceDir } = this.deps.projects.context(this.chat.projectId, { worktree: this.chat.worktree });
      const agent = this.activeAgent === 'auto' ? this.lastRoutedAgent || 'claude' : this.activeAgent;
      const binary = locate(agent).path;
      if (!binary) throw new Error('Add this CLI in Settings before opening its terminal.');
      const shim = /\.cmd$/i.test(binary) ? resolveShim(binary) : null;
      const env = accountEnv(agent);
      vscode.window.createTerminal({ name: `${project.name} · ${agent}`, cwd: workspaceDir, shellPath: shim?.command || binary, shellArgs: shim?.args || [], ...(Object.keys(env).length ? { env } : {}) }).show(true);
    } catch (error) { vscode.window.showErrorMessage(`Clanker Controller: ${error.message}`); }
  }
  releaseQueueEdits() {
    for (const { run, id } of this.queueEdits?.values() || []) {
      const turn = run?.queue.find(item => item.id === id);
      if (turn) {
        turn.editing = false;
        if (turn.promptTitleStale && !isAutoTitleEligible(turn.text)) {
          turn.promptTitle = undefined;
          delete turn.promptTitleStale;
        }
        run.queueChanged();
        if (!turn.promptTitle || turn.promptTitleStale) void run.autoNameQueuedTurns();
        void run.drain();
      }
    }
    this.queueEdits?.clear();
    for (const id of this.scheduledEdits || []) void this.deps.schedulerQueue.update(id, task => { task.editing = false; });
    this.scheduledEdits?.clear();
  }

  /** Shows `run` in this window. The run shown before keeps going in the background (or in the other windows showing it);
   * a turn in progress comes back with its partial reply and any card still waiting on you. */
  attach(run) {
    this.restoreSeq = (this.restoreSeq || 0) + 1;
    const previous = this.run;
    if (previous !== run && this.atlas) { this.atlas.close(); this.atlas = null; this.panel.webview.postMessage({ type: 'atlasComposer', feature: 'disconnected' }); }
    this.deps = { ...this.deps, ...run.deps };
    previous?.hosts.delete(this);
    run.focus(this);
    this.run = run;
    this.deps.chatWindowManager.rebind(previous?.chat.id, run.chat.id, this);
    // Paint the newly selected chat first, then release/cache the previous chat so switching puts pixels on screen before cleanup.
    this.replay();
    if (run.queue.some((entry) => entry.queued && (!entry.promptTitle || entry.promptTitleStale))) void run.autoNameQueuedTurns();
    if (previous && previous !== run) this.deps.chatWindowManager.release(previous);
  }

  /** Paints this window with the run it shows: the saved thread, the turn in progress with its partial reply, any card waiting on you. */
  replay({ synced = false } = {}) {
    const run = this.run;
    run.flushDelta(); // the replay below already holds this text; the windows that showed the chat before it need it first
    this.panel.title = titleFor(run.chat);
    // The picker follows the chat: the model it last ran on (older chats: the last reply's model label).
    const lastReply = run.chat.messages.findLast((entry) => entry.role === 'assistant' && entry.modelLabel);
    const modelId = run.chat.modelId || getAvailableModels().find((option) => option.label === lastReply?.modelLabel)?.id;
    if (!synced && modelId && modelId !== this.activeModelId && (modelId === 'auto' || modelOption(modelId))) {
      this.selectModel(modelId);
      this.panel.webview.postMessage({ type: 'setActive', modelId });
    }
    this.pushEditorFileIcons();
    this.panel.webview.postMessage({ type: synced ? 'chatSynced' : 'chatLoaded', chat: this.webviewChat(run.chat), running: run.turn || (run.externalCodexTurn ? { agentId: 'codex' } : null) });
    if (run.chat.capHold) this.panel.webview.postMessage({ type: 'apiCapHold', chatId: run.chat.id, ...run.chat.capHold });
    this.postProject();
    this.postTurnQueue();
    this.postRoutineSnapshots();
    this.postActiveEditorFile({ force: true });
    this.panel.webview.postMessage({ type: 'contactsList', contacts: contactsStore.list(contactsFile(this.deps.sessionDir)) });
    this.panel.webview.postMessage({ type: 'secureRecipientsList', recipients: secureRecipientsStore.list(secureRecipientsStore.recipientsFile(this.deps.sessionDir)) });
    void run.drain();
    const hold = run.authHold && !run.authHold.bannerDismissed && this.deps.authGate?.incident(run.authHold.agent);
    if (hold) this.panel.webview.postMessage(run.authHoldMessage(hold));
    if (run.connectionRetry) this.panel.webview.postMessage(run.connectionRetryPayload());
    for (const event of run.pending.values()) this.panel.webview.postMessage(event);
    if (run.subagentLog.length) this.panel.webview.postMessage({ type: 'subagentReplay', events: run.subagentLog });
    const mic = this.deps.chatWindowManager?.mic;
    if (mic) {
      const target = this === this.deps.voiceCapture?.owner;
      this.panel.webview.postMessage(target
        ? { type: 'micState', ...mic, cue: false, target: true }
        : { type: 'micState', state: 'idle', target: false, elsewhere: mic.state === 'processing' ? 'processing' : 'recording' });
    }
  }

  /** What the Loops tab offers (lib/investigation-bridge.js decides which models are Flash and which may review). */
  investigationOptions() {
    const accounts = this.deps.chatWindowManager.launcherDeps?.cliAccounts;
    return { ...investigationOptions({ projects: this.deps.projects?.list() || [], projectId: this.chat.projectId || null, models: getAvailableModels(), isEnabled: (agent) => Boolean(accounts?.isEnabled(agent)) }),
      roles: this.deps.chatWindowManager.deps.investigations?.roleOptions?.() || {} };
  }

  /** "Review with…": a new chat bound to the report's project, the chosen model selected, the handoff as a draft. Nothing is sent. */
  async reviewInNewChat({ projectId, prompt, modelId }) {
    this.deps.projects.context(projectId); // throws when the project was removed or moved
    this.attach(this.deps.chatWindowManager.runFor(null, projectId));
    this.selectModel(modelId);
    this.panel.webview.postMessage({ type: 'setActive', modelId });
    this.panel.webview.postMessage({ type: 'prefillPrompt', text: prompt, closeSettings: true });
    this.postHistory();
    return { projectId, modelId };
  }

  resetToFreshChat(projectId = null) {
    const requested = typeof projectId === 'string' && projectId && this.deps.projects?.get(projectId) ? projectId : null;
    const targetProjectId = requested || this.chat.projectId;
    if (requested) {
      const manager = this.deps.chatWindowManager;
      manager.selectedProjectId = requested;
      void manager.deps.sidebarState?.update('selectedProjectId', requested);
    }
    this.attach(this.deps.chatWindowManager.runFor(null, targetProjectId));
    this.postHistory();
  }

  /** Switches this window's thread. A thread another window shows too is simply shown here as well: both follow the same run. */
  restoreChat(id) {
    // Tell the window first, so it paints a skeleton while a cold chat loads from disk and tracks pending queue counts.
    const switching = id !== this.chat.id;
    const seq = (this.restoreSeq = (this.restoreSeq || 0) + 1);
    if (switching) {
      const queueCount = this.pendingQueueCount(id);
      this.panel.webview.postMessage({ type: 'chatLoading', ...(queueCount !== 0 ? { queueCount } : {}) });
    }
    const started = Date.now();
    const manager = this.deps.chatWindowManager;
    // Active runs and recently viewed idle chats switch immediately without touching disk.
    if (!switching || manager.hasWarmChat?.(id)) {
      const run = manager.runFor(id);
      const loaded = Date.now();
      if (run && run !== this.run) this.attach(run);
      else if (switching) this.panel.webview.postMessage({ type: 'chatLoaded', chat: this.webviewChat(this.chat), running: this.run.turn }); // chat gone: put the current one back
      const total = Date.now() - started;
      if (total > 150) log.info('chat open', `${total} ms for ${id}: ${loaded - started} ms to load it, ${total - (loaded - started)} ms to hand it to this window`);
      return;
    }
    // Cold disk load: read & verify off the event loop so `chatLoading` paints immediately and rapid clicks cancel stale loads.
    const loadPromise = typeof manager.runForAsync === 'function' ? manager.runForAsync(id) : Promise.resolve(manager.runFor(id));
    return loadPromise.then((run) => {
      if (this.panelDisposed || this.restoreSeq !== seq) {
        if (run && !run.host) manager.releaseDeferred?.(run);
        return;
      }
      const loaded = Date.now();
      if (run && run !== this.run) this.attach(run);
      else this.panel.webview.postMessage({ type: 'chatLoaded', chat: this.webviewChat(this.chat), running: this.run.turn });
      // Where a slow open went (the Logs popup, "Clanker Controller" output channel): reading the chat, or painting it in this window.
      const total = Date.now() - started;
      if (total > 150) log.info('chat open', `${total} ms for ${id}: ${loaded - started} ms to load it, ${total - (loaded - started)} ms to hand it to this window`);
    }, (error) => {
      log.error('chat open', `Could not load chat ${id}:`, error);
      if (!this.panelDisposed && this.restoreSeq === seq) {
        this.panel.webview.postMessage({ type: 'chatLoaded', chat: this.webviewChat(this.chat), running: this.run.turn });
      }
    });
  }

  /** Revert on the Nth user message: when turns after it touched files, offers unified code+chat checkpoint rewind or chat-only fork. Moves waiting queued prompts into the new fork (paused) so they are never lost. */
  async revertToMessage(index) {
    if (this.run?.turn || this.run?.starting || this.run?.externalCodexTurn) {
      this.panel.webview.postMessage({ type: 'notice', text: 'Wait for the current turn to finish (or stop it) before reverting.' });
      return;
    }
    const at = this.chat.messages.reduce((found, entry, i) => (entry.role === 'user' ? [...found, i] : found), [])[index];
    if (at === undefined) return;
    const message = this.chat.messages[at];
    const text = message.text || '';
    const firstUndo = this.chat.messages.slice(at).find((entry) => entry.role === 'assistant' && !entry.compact && entry.undo?.bases?.length && !entry.undone)?.undo || null;
    let rewindPlans = null;
    if (firstUndo && typeof vscode.window?.showWarningMessage === 'function') {
      const plans = planUndo(firstUndo.bases, firstUndo.startedAt);
      const count = plans.some((p) => p.missing) ? 0 : fileCount(plans);
      if (count > 0) {
        const files = fileList(plans, this.deps.workspaceDir);
        const shown = files.slice(0, 10).join('\n') + (files.length > 10 ? `\n… and ${files.length - 10} more` : '');
        const choice = await vscode.window.showWarningMessage(
          `Rewind to this checkpoint?`,
          { modal: true, detail: `${count} file${count === 1 ? '' : 's'} changed since this message:\n${shown}` },
          'Rewind code + chat',
          'Fork chat only',
        );
        if (!choice) return;
        if (choice === 'Rewind code + chat') rewindPlans = plans;
      }
    }
    const files = [];
    try {
      // Composer remove/rename actions must never change the original message's files.
      for (const file of this.safeAttachmentPaths(message.attachments)) {
        const name = path.basename(file).replace(/^\d{10,}_/, '');
        let stamp = Date.now(), target;
        do { target = path.join(this.deps.attachmentsDir, `${stamp++}_${name}`); } while (fs.existsSync(target));
        fs.copyFileSync(file, target);
        files.push(this.attachmentMetadata(target));
      }
    } catch (error) {
      this.panel.webview.postMessage({ type: 'notice', text: `Could not restore attachments: ${error.message}` });
      return;
    }
    let rewindNote = '';
    if (rewindPlans) {
      const done = applyUndo(rewindPlans);
      rewindNote = `Rewound checkpoint: ${done.restored} restored, ${done.removed} removed${done.failed.length ? `, ${done.failed.length} failed` : ''}.`;
    }

    const oldRun = this.run;
    const oldChatId = this.chat.id;
    const head = await gitTree.readHead(this.deps.workspaceDir);

    // Move waiting queued prompts atomically: save the fork first (paused), then clear them from the old branch.
    const movedTurns: AnyRecord[] = (oldRun?.queue || []).filter((entry) => entry.queued).map((entry) => ({
      ...entry,
      queued: true,
      editing: false,
      scheduling: false,
    }));
    const movedTurnKeys = new Set(movedTurns.map((entry) => `turn:${entry.id}`));
    const oldOrder = Array.isArray(oldRun?.queueOrder) ? oldRun.queueOrder : [];
    const movedOrder = oldOrder.filter((key) => movedTurnKeys.has(key));

    const forkDraft = {
      ...this.deps.chatStore.create(),
      projectId: this.chat.projectId,
      ...(this.chat.title ? { title: this.chat.title } : {}),
      ...(this.chat.customTitle ? { customTitle: true } : {}),
      ...(this.chat.workContext ? { workContext: this.chat.workContext } : {}),
      forkedFrom: oldChatId,
      forkedAtIndex: index,
      ...(head.isGit && head.sha ? { forkedAtCommit: head.sha, gitCommit: head.sha } : {}),
      ...(head.isGit && head.branch ? { gitBranch: head.branch } : {}),
      ...(this.chat.worktree ? { worktree: { ...this.chat.worktree } } : {}),
      ...(movedTurns.length ? { turnQueue: { turns: movedTurns, paused: true, ...(movedOrder.length ? { order: movedOrder } : {}) } } : {}),
      messages: this.chat.messages.slice(0, at).map((entry) => ({ ...entry })),
    };

    const fork = this.deps.chatStore.save(forkDraft);

    // Retarget pending one-shot user-scheduled prompts so the mixed queue strip moves cleanly with the fork.
    let movedScheduledIds = [];
    let keptRecurring = 0;
    if (this.deps.schedulerQueue?.retargetChat) {
      try {
        const retargeted = await this.deps.schedulerQueue.retargetChat(oldChatId, fork.id);
        movedScheduledIds = retargeted.movedIds || [];
        keptRecurring = retargeted.keptRecurring || 0;
        if (movedScheduledIds.length) {
          const schedKeys = new Set(movedScheduledIds.map((id) => `scheduled:${id}`));
          const combinedOrder = oldOrder.filter((key) => movedTurnKeys.has(key) || schedKeys.has(key));
          fork.turnQueue = { turns: movedTurns, paused: true, ...(combinedOrder.length ? { order: combinedOrder } : {}) };
          this.deps.chatStore.save(fork);
          this.deps.notifySchedulerQueue?.();
        }
      } catch (error) { log.error('revert', 'Could not move scheduled prompts to fork:', error); }
    }

    // Clear moved turns and keys from the old branch now that the fork is durably saved.
    if (oldRun && (movedTurns.length || movedScheduledIds.length)) {
      const movedSchedKeys = new Set(movedScheduledIds.map((id) => `scheduled:${id}`));
      oldRun.queue = oldRun.queue.filter((entry) => !entry.queued);
      oldRun.queueOrder = oldRun.queueOrder.filter((key) => !movedTurnKeys.has(key) && !movedSchedKeys.has(key));
      oldRun.queueChanged();
    }

    const carriedTotal = movedTurns.length + movedScheduledIds.length;
    await this.restoreChat(fork.id);
    this.postHistory();
    const notes = [rewindNote];
    if (carriedTotal > 0) {
      notes.push(`Carried ${carriedTotal} queued prompt${carriedTotal === 1 ? '' : 's'} into this fork (paused). Send your edited prompt first, then resume the queue.`);
    }
    if (keptRecurring > 0) {
      notes.push(`Kept ${keptRecurring} recurring loop${keptRecurring === 1 ? '' : 's'} on the original branch.`);
    }
    const combinedNotice = notes.filter(Boolean).join(' ');
    if (combinedNotice) this.panel.webview.postMessage({ type: 'notice', text: combinedNotice });
    this.panel.webview.postMessage({ type: 'prefillPrompt', text, files, ...(carriedTotal > 0 ? { sendFirst: true } : {}) });
  }

  /** Sends the Onshape-style unified Git + Conversation tree payload and keeps it synced with VS Code Source Control. */
  async sendGitTree({ branchFilter = 'all', limit = gitTree.DEFAULT_PAGE_SIZE, focusChatId = null } = {}) {
    const seq = (this.gitTreeSeq = (this.gitTreeSeq || 0) + 1);
    this.gitTreeOpen = true;
    this.gitTreeFilter = branchFilter === 'active' ? 'active' : 'all';
    this.gitTreeLimit = Number(limit) || gitTree.DEFAULT_PAGE_SIZE;
    this.gitTreeFocusChatId = focusChatId || this.chat.id;
    const projectId = this.chat.projectId || null;
    const allStored = this.deps.chatStore.list();
    const familyMembers = chatFamilies.familyMembers(allStored, this.gitTreeFocusChatId);
    const familyIds = new Set(familyMembers.map((c) => c.id));
    const allChats = allStored.filter((s) => familyIds.has(s.id) || !projectId || s.projectId === projectId);
    try {
      const tree = await gitTree.loadTree({
        workspaceDir: this.deps.workspaceDir,
        chats: allChats,
        currentChatId: this.chat.id,
        branchFilter: this.gitTreeFilter,
        limit: this.gitTreeLimit,
      });
      tree.focusChatId = this.gitTreeFocusChatId;
      tree.familyChatIds = [...familyIds];
      if (this.panelDisposed || !this.gitTreeOpen || this.gitTreeSeq !== seq) return;
      this.panel.webview.postMessage({ type: 'gitTreeData', tree });
      // Attach live VS Code Source Control + .git watcher while the tree modal is open.
      if (tree.mode === 'git' && tree.repoRoot && this.gitTreeWatchRoot !== tree.repoRoot) {
        this.gitTreeWatcher?.dispose();
        this.gitTreeWatchRoot = tree.repoRoot;
        this.gitTreeWatcher = gitTree.watchRepo(vscode, tree.repoRoot, () => {
          if (this.gitTreeOpen && !this.panelDisposed) {
            void this.sendGitTree({ branchFilter: this.gitTreeFilter, limit: this.gitTreeLimit, focusChatId: this.gitTreeFocusChatId });
          }
        });
      }
    } catch (error) {
      if (!this.panelDisposed) this.panel.webview.postMessage({ type: 'gitTreeError', error: error.message });
    }
  }

  /** Lazy-loads the changed file list for one commit when "> Show changes..." is expanded. */
  async sendCommitChanges(sha) {
    try {
      const head = await gitTree.readHead(this.deps.workspaceDir);
      if (!head.isGit || !head.repoRoot) return;
      const files = await gitTree.getCommitChanges(head.repoRoot, sha);
      if (!this.panelDisposed) this.panel.webview.postMessage({ type: 'gitCommitChanges', sha, files });
    } catch (error) {
      if (!this.panelDisposed) this.panel.webview.postMessage({ type: 'gitCommitChanges', sha, files: [], error: error.message });
    }
  }

  /** True when any chat run is actively editing the same checkout folder. */
  hasRunningAgentInDir(dir) {
    if (!dir) return false;
    const target = realPath(dir);
    for (const run of this.deps.chatWindowManager?.runs.values() || []) {
      const active = Boolean(run.turn || run.starting || run.externalCodexTurn);
      if (active && realPath(run.deps?.workspaceDir) === target) return true;
    }
    return false;
  }

  /** Executes safe Git/Fork actions from the Tree modal, always synced with VS Code Source Control. */
  async handleGitTreeAction(message) {
    const postErr = (error) => { if (!this.panelDisposed) this.panel.webview.postMessage({ type: 'gitTreeError', error: String(error?.message || error) }); };
    const refresh = () => (this.gitTreeOpen
      ? this.sendGitTree({ branchFilter: this.gitTreeFilter || 'all', limit: this.gitTreeLimit || gitTree.DEFAULT_PAGE_SIZE, focusChatId: this.gitTreeFocusChatId })
      : Promise.resolve());
    try {
      if (message.action === 'initRepo') {
        await gitTree.initRepo(vscode, this.deps.workspaceDir);
        await refresh();
        return;
      }
      const head = await gitTree.readHead(this.deps.workspaceDir);
      if (!head.isGit || !head.repoRoot) throw new Error('This project is not a Git repository.');
      const repoRoot = head.repoRoot;

      switch (message.action) {
        case 'commit': {
          await gitTree.createCommit(vscode, repoRoot, { message: message.message, stageAll: message.stageAll !== false });
          await refresh();
          return;
        }
        case 'createBranch': {
          if (message.checkout !== false && this.hasRunningAgentInDir(repoRoot)) {
            throw new Error('An agent turn is currently running in this folder. Create an isolated worktree instead or wait for it to finish.');
          }
          await gitTree.createBranch(vscode, repoRoot, { name: message.name, startPoint: message.startPoint || 'HEAD', checkout: message.checkout !== false });
          await refresh();
          return;
        }
        case 'createWorktree': {
          const allForCreate = await chatWorktree.listAllWorktreesAsync(repoRoot);
          const mainRoot = allForCreate[0]?.path || repoRoot;
          const made = await gitTree.withRepoLock(mainRoot, () => chatWorktree.createWorktreeAsync({
            repoRoot: mainRoot,
            title: message.name || this.chat.title,
            chatId: this.chat.id,
            base: message.startPoint || 'HEAD',
          }));
          const fork = this.deps.chatStore.save({
            ...this.deps.chatStore.create(),
            projectId: this.chat.projectId,
            forkedFrom: this.chat.id,
            forkedAtCommit: made.baseCommit,
            gitCommit: made.baseCommit,
            gitBranch: made.branch,
            worktree: {
              path: made.path,
              branch: made.branch,
              base: made.base,
              baseCommit: made.baseCommit,
              repoRoot: made.repoRoot,
              managed: true,
              linked: made.linked,
              createdAt: new Date().toISOString(),
            },
            messages: this.chat.messages.map((entry) => ({ ...entry })),
          });
          await gitTree.refreshVscodeRepo(vscode, repoRoot);
          await this.restoreChat(fork.id);
          this.postHistory();
          this.panel.webview.postMessage({ type: 'notice', text: `Created isolated worktree branch \`${made.branch}\` at ${made.path}.` });
          await refresh();
          return;
        }
        case 'openWorktreeChat': {
          const targetPath = String(message.worktreePath || '').trim();
          const allWorktrees = await chatWorktree.listAllWorktreesAsync(repoRoot);
          const wanted = allWorktrees.find((wt) => (targetPath && realPath(wt.path) === realPath(targetPath)) || (!targetPath && message.branch && wt.branch === message.branch));
          if (!wanted) throw new Error('Worktree not found in this repository.');
          const targetReal = realPath(wanted.path);
          const projectChats = this.deps.chatStore.list().filter((s) => !this.chat.projectId || s.projectId === this.chat.projectId);
          if (wanted.isMain) {
            if (!this.chat.worktree) return;
            const existingMain = projectChats.find((s) => !s.worktreePath && !s.worktreeBranch);
            if (existingMain) {
              await this.restoreChat(existingMain.id);
            } else {
              this.resetToFreshChat(this.chat.projectId);
            }
            this.postHistory();
            return;
          }
          const existing = projectChats.find((s) => s.worktreePath && realPath(s.worktreePath) === targetReal);
          if (existing) {
            await this.restoreChat(existing.id);
            this.postHistory();
            return;
          }
          const adopted = chatWorktree.adoptWorktree({ repoRoot, path: wanted.path });
          const created = this.deps.chatStore.save({
            ...this.deps.chatStore.create(),
            projectId: this.chat.projectId,
            title: adopted.branch.replace(/^clanker\//, '') || path.basename(adopted.path),
            gitBranch: adopted.branch,
            gitCommit: adopted.baseCommit,
            worktree: {
              path: adopted.path,
              branch: adopted.branch,
              base: adopted.base,
              baseCommit: adopted.baseCommit,
              repoRoot: adopted.repoRoot,
              managed: adopted.managed,
              detached: adopted.detached,
              adoptedAt: adopted.adoptedAt,
            },
          });
          await this.restoreChat(created.id);
          this.postHistory();
          this.panel.webview.postMessage({
            type: 'notice',
            text: adopted.managed
              ? `Opened chat in worktree \`${adopted.branch}\` (${adopted.path}).`
              : `Attached chat to external worktree \`${adopted.branch}\` (${adopted.path}). Clanker will not delete external worktrees; use /worktree detach to disconnect.`,
          });
          return;
        }
        case 'diffWorktree': {
          const targetPath = String(message.worktreePath || this.chat.worktree?.path || '').trim();
          if (!targetPath) return;
          const allWorktrees = await chatWorktree.listAllWorktreesAsync(repoRoot);
          const wanted = allWorktrees.find((wt) => realPath(wt.path) === realPath(targetPath));
          if (!wanted) throw new Error('Worktree not found in this repository.');
          let record = this.chat.worktree && realPath(this.chat.worktree.path) === realPath(wanted.path) ? this.chat.worktree : null;
          if (!record) {
            const match = this.deps.chatStore.list().find((s) => s.worktreePath && realPath(s.worktreePath) === realPath(wanted.path));
            const full = match ? this.deps.chatStore.load(match.id) : null;
            record = full?.worktree || { path: wanted.path, branch: wanted.branch || 'HEAD', baseCommit: 'HEAD', repoRoot };
          }
          const baseRef = record.baseCommit || 'HEAD';
          const changes = chatWorktree.changesAgainstBase({ ...record, baseCommit: baseRef });
          if (!changes.length) {
            this.panel.webview.postMessage({ type: 'notice', text: `No changes in worktree \`${record.branch || wanted.branch || 'HEAD'}\`.` });
            return;
          }
          const pick: any = await vscode.window.showQuickPick(
            changes.map((change) => ({ label: `${change.status}  ${change.file}`, change })),
            { title: `Changes on ${record.branch || wanted.branch || 'worktree'}`, placeHolder: 'Open a file as a diff against worktree base' },
          );
          if (!pick) return;
          const { file, status } = pick.change;
          const label = `/${file}`;
          const before = status === 'A'
            ? vscode.Uri.from({ scheme: turnDiff.SCHEME, authority: 'empty', path: label })
            : vscode.Uri.from({ scheme: turnDiff.SCHEME, path: label, query: turnDiff.snapshotQuery(record.path, baseRef, file) });
          const now = status === 'D'
            ? vscode.Uri.from({ scheme: turnDiff.SCHEME, authority: 'empty', path: label })
            : vscode.Uri.file(path.join(record.path, file));
          await vscode.commands.executeCommand('vscode.diff', before, now, `${file} (${record.branch || 'worktree'} ↔ now)`, { preview: true });
          return;
        }
        case 'openWorktreeFolder': {
          const targetPath = String(message.worktreePath || this.chat.worktree?.path || '').trim();
          if (!targetPath) return;
          const allWorktrees = await chatWorktree.listAllWorktreesAsync(repoRoot);
          const wanted = allWorktrees.find((wt) => realPath(wt.path) === realPath(targetPath));
          if (!wanted || wanted.missing) throw new Error('Worktree folder not found.');
          await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(wanted.path), { forceNewWindow: true });
          return;
        }
        case 'openWorktreeTerminal': {
          const targetPath = String(message.worktreePath || this.chat.worktree?.path || '').trim();
          if (!targetPath) return;
          const allWorktrees = await chatWorktree.listAllWorktreesAsync(repoRoot);
          const wanted = allWorktrees.find((wt) => realPath(wt.path) === realPath(targetPath));
          if (!wanted || wanted.missing) throw new Error('Worktree folder not found.');
          vscode.window.createTerminal({ name: `Worktree · ${wanted.branch || path.basename(wanted.path)}`, cwd: wanted.path }).show(true);
          return;
        }
        case 'detachWorktree': {
          await this.worktreeCommand('detach');
          await refresh();
          return;
        }
        case 'removeWorktree': {
          const targetPath = String(message.worktreePath || this.chat.worktree?.path || '').trim();
          if (!targetPath) return;
          const allWorktrees = await chatWorktree.listAllWorktreesAsync(repoRoot);
          const wanted = allWorktrees.find((wt) => realPath(wt.path) === realPath(targetPath));
          if (!wanted) throw new Error('Worktree not found in this repository.');
          if (wanted.isMain || !wanted.managed) {
            throw new Error('Only Clanker-managed worktrees can be removed from here. External worktrees can be detached instead.');
          }
          if (this.hasRunningAgentInDir(wanted.path)) {
            throw new Error('Cannot remove this worktree while an agent turn is running in it.');
          }
          const targetReal = realPath(wanted.path);
          const boundRecord = this.chat.worktree && realPath(this.chat.worktree.path) === targetReal ? this.chat.worktree : null;
          let force = Boolean(message.force);
          let result = await gitTree.withRepoLock(repoRoot, () => chatWorktree.removeWorktreeAsync({
            path: wanted.path,
            repoRoot,
            branch: boundRecord?.branch || wanted.branch || undefined,
            base: boundRecord?.base || undefined,
            managed: true,
            force,
          }));
          if (!result.removed && !force && typeof vscode.window?.showWarningMessage === 'function') {
            const pick = await vscode.window.showWarningMessage(
              `Remove worktree "${wanted.branch || path.basename(wanted.path)}" anyway?`,
              { modal: true, detail: `The worktree was kept because: ${result.reason}. Force-removing discards uncommitted changes in that folder.` },
              'Force Remove',
            );
            if (pick === 'Force Remove') {
              force = true;
              result = await gitTree.withRepoLock(repoRoot, () => chatWorktree.removeWorktreeAsync({
                path: wanted.path,
                repoRoot,
                branch: boundRecord?.branch || wanted.branch || undefined,
                base: boundRecord?.base || undefined,
                managed: true,
                force: true,
              }));
            }
          }
          if (!result.removed) {
            throw new Error(`Worktree kept (${result.reason}).`);
          }
          // Clear worktree bindings on any chats referencing this path.
          for (const summary of this.deps.chatStore.list()) {
            if (!summary.worktreePath || realPath(summary.worktreePath) !== targetReal) continue;
            const liveRun = this.deps.chatWindowManager?.runs.get(summary.id);
            if (liveRun?.chat?.worktree) {
              delete liveRun.chat.worktree;
              liveRun.save();
              const replacement = this.deps.chatWindowManager.runFor(summary.id) || liveRun;
              replacement.hosts.forEach((host) => host.postProject());
            } else {
              const loaded = this.deps.chatStore.load(summary.id);
              if (loaded?.worktree) {
                delete loaded.worktree;
                this.deps.chatStore.save(loaded);
              }
            }
          }
          await gitTree.refreshVscodeRepo(vscode, repoRoot);
          this.postHistory();
          this.postProject();
          this.panel.webview.postMessage({ type: 'notice', text: `Removed worktree \`${wanted.branch || path.basename(wanted.path)}\`.${result.reason ? ` Note: ${result.reason}.` : ''}` });
          await refresh();
          return;
        }
        case 'checkout': {
          const branch = String(message.branch || '').trim();
          if (!branch) return;
          if (this.hasRunningAgentInDir(repoRoot)) {
            throw new Error(`Cannot switch to "${branch}" while an agent turn is running in this folder. Use "Branch here" with Isolated worktree instead.`);
          }
          const statusOut = await gitTree.execGit(repoRoot, ['status', '--porcelain=v1', '-uall', '-z']).catch(() => '');
          const dirty = gitTree.parsePorcelainZ(statusOut);
          let stashFirst = false;
          if (dirty.length > 0 && typeof vscode.window?.showWarningMessage === 'function') {
            const pick = await vscode.window.showWarningMessage(
              `Switch to "${branch}" with ${dirty.length} uncommitted change${dirty.length === 1 ? '' : 's'}?`,
              { modal: true, detail: 'Choose how to handle your uncommitted edits without losing work.' },
              'Open in Worktree',
              'Stash & Switch',
            );
            if (!pick) return;
            if (pick === 'Open in Worktree') {
              await this.handleGitTreeAction({ action: 'createWorktree', name: `${branch}-wt`, startPoint: branch });
              return;
            }
            stashFirst = pick === 'Stash & Switch';
          }
          const done = await gitTree.checkoutBranch(vscode, repoRoot, { branch, stashFirst });
          this.panel.webview.postMessage({ type: 'notice', text: `Switched to branch \`${done.branch || branch}\`${done.stashed ? ' (uncommitted edits stashed safely).' : '.'}` });
          await refresh();
          return;
        }
        case 'merge': {
          const branch = String(message.branch || '').trim();
          if (!branch) return;
          if (this.hasRunningAgentInDir(repoRoot)) {
            throw new Error(`Cannot merge "${branch}" while an agent turn is running in this folder.`);
          }
          if (typeof vscode.window?.showWarningMessage === 'function') {
            const ok = await vscode.window.showWarningMessage(
              `Merge "${branch}" into "${head.branch || 'HEAD'}"?`,
              { modal: true },
              'Merge',
            );
            if (ok !== 'Merge') return;
          }
          const result = await gitTree.mergeBranch(vscode, repoRoot, { branch });
          this.panel.webview.postMessage({ type: 'notice', text: result.ok ? `Merged \`${branch}\` into \`${head.branch || 'HEAD'}\`.` : result.message });
          await refresh();
          return;
        }
        case 'forkChatAtCommit': {
          const fork = this.deps.chatStore.save({
            ...this.deps.chatStore.create(),
            projectId: this.chat.projectId,
            forkedFrom: this.chat.id,
            forkedAtCommit: message.sha || head.sha || null,
            gitCommit: message.sha || head.sha || null,
            gitBranch: message.branch || head.branch || null,
            messages: this.chat.messages.map((entry) => ({ ...entry })),
          });
          this.restoreChat(fork.id);
          this.postHistory();
          return;
        }
        case 'openDiff': {
          const file = String(message.file || '');
          if (!file) return;
          const label = `/${file}`;
          if (!message.sha) {
            // Working-copy diff against HEAD
            const before = message.status === 'A'
              ? vscode.Uri.from({ scheme: turnDiff.SCHEME, authority: 'empty', path: label })
              : vscode.Uri.from({ scheme: turnDiff.SCHEME, path: label, query: turnDiff.snapshotQuery(repoRoot, 'HEAD', file) });
            const now = message.status === 'D'
              ? vscode.Uri.from({ scheme: turnDiff.SCHEME, authority: 'empty', path: label })
              : vscode.Uri.file(path.join(repoRoot, file));
            await vscode.commands.executeCommand('vscode.diff', before, now, `${file} (HEAD ↔ Working copy)`, { preview: true });
          } else {
            const sha = String(message.sha);
            const short = sha.slice(0, 7);
            const before = message.status === 'A'
              ? vscode.Uri.from({ scheme: turnDiff.SCHEME, authority: 'empty', path: label })
              : vscode.Uri.from({ scheme: turnDiff.SCHEME, path: label, query: turnDiff.snapshotQuery(repoRoot, `${sha}^`, file) });
            const after = message.status === 'D'
              ? vscode.Uri.from({ scheme: turnDiff.SCHEME, authority: 'empty', path: label })
              : vscode.Uri.from({ scheme: turnDiff.SCHEME, path: label, query: turnDiff.snapshotQuery(repoRoot, sha, file) });
            await vscode.commands.executeCommand('vscode.diff', before, after, `${file} (${short})`, { preview: true });
          }
          return;
        }
      }
    } catch (error) {
      postErr(error);
    }
  }

  /**
   * /remote-control: Claude Code's Remote Control works in a live interactive session, not in
   * this panel's one-process-per-turn runs. So it starts one in a terminal, resuming this chat's
   * Claude session and named after the chat, and the Claude app (Code) continues it from there.
   */
  startRemoteControl() {
    const notice = (text) => this.panel.webview.postMessage({ type: 'notice', text });
    const binary = locate('claude').path;
    if (!binary) return notice('Remote Control needs the Claude Code CLI, which wasn\'t found on this machine.');
    const session = this.chat.sessions?.claude?.id || null;
    const name = String(this.chat.title || this.chat.messages?.find((entry) => entry.role === 'user')?.text || 'Clanker').replace(/\s+/g, ' ').slice(0, 40);
    const shim = process.platform === 'win32' && /\.cmd$/i.test(binary) ? resolveShim(binary) : null;
    const terminal = vscode.window.createTerminal({
      name: `Remote Control · ${name}`,
      cwd: this.deps.workspaceDir,
      shellPath: shim?.command || binary,
      shellArgs: [...(shim?.args || []), ...(session ? ['--resume', session] : []), '--remote-control', name],
      iconPath: new vscode.ThemeIcon('remote'),
    });
    terminal.show(true);
    notice(session
      ? `Remote Control is on: open the Claude app › Code and pick "${name}" to continue this chat. It runs in the "Remote Control" terminal; keep VS Code open, and don't send here while you're using it from the phone.`
      : `Remote Control is on as a new Claude session "${name}" (this chat has no Claude session yet). Open the Claude app › Code to use it; keep VS Code open.`);
  }

  async startTurn(message) {
    try {
      const run = message.chatId ? this.deps.chatWindowManager.runFor(message.chatId) : this.run;
      if (!run) throw new Error('The conversation is no longer available. Open a new project chat.');
      return await run.startTurn(message, { origin: this.run === run ? this : null });
    }
    catch (error) {
      this.panel.webview.postMessage({ type: 'notice', text: error.message });
      this.panel.webview.postMessage({ type: 'turn_complete' });
    }
  }

  /** /undo and the reply's Undo button: the last turn's file changes go back to how the turn found them (after you confirm). */
  async undoLastTurn() {
    const run = this.run;
    const post = (message) => run.post(message);
    const notice = (text) => post({ type: 'notice', text });
    if (run.turn) return notice('Undo waits until the running turn is done.');
    const messages = run.chat.messages;
    const at = messages.findLastIndex((entry) => entry.role === 'assistant' && !entry.compact);
    const last = messages[at];
    if (!last?.undo || last.undone || messages.slice(at).some((entry) => entry.role === 'user' && !entry.compact)) return notice('Nothing to undo: the last turn changed no files.');
    const remaining = last.undo.remaining;
    const tail = messages.at(-1);
    const plans = planUndo(last.undo.bases, last.undo.startedAt, remaining);
    if (plans.some(plan => plan.missing)) return notice('A Git snapshot from before this turn is unavailable. Undo needs all affected snapshots.');
    const count = fileCount(plans);
    if (!count) {
      last.undone = true;
      delete last.undo.remaining;
      run.save();
      post({ type: 'undoOffer', count: 0 });
      return notice('Those files already match how they were before the turn.');
    }
    const files = fileList(plans, this.deps.workspaceDir);
    const shown = files.slice(0, 12).join('\n') + (files.length > 12 ? `\n… and ${files.length - 12} more` : '');
    const answer = await vscode.window.showWarningMessage(`Undo the last turn? ${count} file${count === 1 ? '' : 's'} go back to how they were before it.`, { modal: true, detail: `${shown}\n\nEdits of your own in these files since the turn started are undone too.` }, 'Undo turn');
    if (answer !== 'Undo turn') return;
    if (this.run !== run || run.turn || last.undone || run.chat.messages.at(-1) !== tail || last.undo.remaining !== remaining) return notice('The chat changed. Review its latest turn before undoing.');
    const done = applyUndo(plans);
    last.undone = !done.failed.length;
    if (done.failed.length) {
      last.undo.remaining = done.failed;
      last.undo.count = done.failed.length;
    } else delete last.undo.remaining;
    run.save();
    post({ type: 'undoOffer', count: done.failed.length });
    notice(`Undid the last turn: ${done.restored} restored, ${done.removed} removed${done.failed.length ? `, ${done.failed.length} could not be changed (${done.failed.slice(0, 3).join(', ')})` : ''}.`);
  }

  /** /loop: repeat a prompt in this chat on the scheduler queue's recurrence, or stop the repeats. */
  async loopCommand(args, modelId) {
    const run = this.run;
    const notice = (text) => run.post({ type: 'notice', text });
    const parsed = parseLoopCommand(args);
    if (parsed.error) return notice(parsed.error);
    if (parsed.action === 'help') return notice(getLoopCommandMod().USAGE);
    if (parsed.action === 'stop') {
      const stopped = await this.deps.schedulerQueue.stopRepeating(run.chat.id);
      this.deps.notifySchedulerQueue?.();
      return notice(stopped ? `Stopped ${stopped === 1 ? 'the repeating prompt' : `${stopped} repeating prompts`} in this chat.` : 'No repeating prompt in this chat.');
    }
    const selectedId = modelId || this.activeModelId;
    const option = selectedId === 'auto' ? null : (modelOption(modelId) || modelOption(this.activeModelId));
    const isAuto = selectedId === 'auto' && !option;
    const model = isAuto ? 'auto' : (option?.agent && option.agent !== 'auto' ? option.agent : this.lastRoutedAgent || run.chat.context?.agent || 'claude');
    const recurrence = { everyMinutes: parsed.everyMinutes, ...(parsed.maxRuns ? { maxRuns: parsed.maxRuns } : {}), ...(parsed.forMinutes ? { expiresAt: new Date(Date.now() + parsed.forMinutes * 60000).toISOString() } : {}) };
    // The first run is due now; the queue adds the next one an interval after each run ends.
    const ok = await this.scheduleTask({ task: { model, modelId: isAuto ? 'auto' : option?.id, prompt: parsed.prompt, dispatchTrigger: 'fixed-time', dispatchTime: new Date().toISOString(), recurrence, resumeHere: true }, attachments: [], run });
    if (ok) notice(`Repeating every ${parsed.everyMinutes < 1 ? `${Math.round(parsed.everyMinutes * 60)} seconds` : `${parsed.everyMinutes} minute${parsed.everyMinutes === 1 ? '' : 's'}`}${parsed.maxRuns ? `, at most ${parsed.maxRuns} times` : ''}. "/loop stop" ends it; it also runs with the editor closed when the scheduled runner is enabled.`);
  }

  /** Posts persisted routine run snapshots referenced by this chat (or active on it). */
  postRoutineSnapshots() {
    const routines = this.deps.chatWindowManager?.ensureRoutines?.();
    if (!routines) return;
    const TERMINAL = new Set(['done', 'failed', 'cancelled']);
    const seen = new Set();
    for (const msg of this.chat.messages || []) {
      if (msg.role === 'routine' && msg.runId && !seen.has(msg.runId)) {
        seen.add(msg.runId);
        const state = routines.get(msg.runId);
        // Stored pointers render in-place when their history slice is in the DOM (never dumped at the bottom).
        if (state) this.panel.webview.postMessage({ type: 'routineSnapshot', chatId: this.chat.id, run: state, appendIfMissing: false });
      }
    }
    for (const run of routines.list({ parentChatId: this.chat.id })) {
      if (!seen.has(run.runId)) {
        seen.add(run.runId);
        this.panel.webview.postMessage({ type: 'routineSnapshot', chatId: this.chat.id, run, appendIfMissing: !TERMINAL.has(run.status) });
      }
    }
  }

  /** Starts a compiled Routine IR on this chat, inserting its persisted transcript pointer entry. */
  async startCompiledRoutine(routine, { trustApproved = false } = {}) {
    const manager = this.deps.chatWindowManager;
    const routines = manager?.ensureRoutines?.();
    if (!routines) throw new Error('Routine runner is unavailable.');
    const existing = routines.activeRunForChat(this.chat.id);
    if (existing) throw new Error(`Routine "${existing.title}" (${existing.status}) is already active on this chat. Pause or cancel it first.`);
    const context = this.chat.projectId ? this.deps.projects?.context(this.chat.projectId, { allowMissing: true }) : null;
    const repoRoot = context?.project?.root || this.deps.workspaceDir || null;
    const runState = await routines.startAsync({
      routine,
      parentChatId: this.chat.id,
      projectId: this.chat.projectId || null,
      repoRoot,
      trustApproved,
      defaultModel: this.activeModelId || undefined,
      permissionMode: this.deps.getPermissionMode?.() || undefined,
    });
    if (!runState) throw new Error('Routine failed to initialize.');
    const hasEntry = (this.chat.messages || []).some((m) => m.role === 'routine' && m.runId === runState.runId);
    if (!hasEntry) {
      const entry = {
        role: 'routine',
        runId: runState.runId,
        routineId: runState.routineId,
        title: runState.title,
        at: runState.createdAt,
      };
      this.chat.messages.push(entry);
      this.run.save();
    }
    manager.broadcastRoutine(runState);
    this.postTurnQueue();
    return runState;
  }

  /** /routine [run <file> | status | pause | resume | cancel | list]: drives Markdown & parallel routines (LOOP-05). */
  async routineCommand(args) {
    const run = this.run;
    const notice = (text) => run.post({ type: 'notice', text });
    const raw = String(args || '').trim();
    const parts = raw.split(/\s+/).filter(Boolean);
    const sub = (parts[0] || '').toLowerCase();
    const rest = raw.slice((parts[0] || '').length).trim();
    const routines = this.deps.chatWindowManager?.ensureRoutines?.();
    const usage = 'Use /routine run <path/to/routine.md>, /routine schedule <path/to/routine.md>, /routine status, /routine pause, /routine resume, /routine cancel, or /routine list.';
    if (!routines) return notice('Routine engine is unavailable in this host.');
    try {
      if (!sub || sub === 'status') {
        const active = routines.activeRunForChat(this.chat.id) || routines.list({ parentChatId: this.chat.id })[0];
        if (!active) return notice(`No routine runs in this chat yet. ${usage}`);
        const stepsDone = Object.values(active.stepStates || {}).filter((s: AnyRecord) => s.status === 'done').length;
        const stepsTotal = (active.routine?.steps || []).length;
        return notice(`Routine "${active.title}" (${active.runId}): ${active.status} · ${stepsDone}/${stepsTotal} steps${active.stagingBranch ? ` · staging ${active.stagingBranch}` : ''}${active.endReason ? `\n${active.endReason}` : ''}`);
      }
      if (sub === 'list') {
        const items = routines.list({ projectId: this.chat.projectId || null }).slice(0, 10);
        if (!items.length) return notice('No routine runs recorded for this project.');
        return notice(items.map((r) => `• ${r.title} (${r.runId}) — ${r.status}`).join('\n'));
      }
      if (sub === 'pause') {
        const active = routines.activeRunForChat(this.chat.id);
        if (!active) return notice('No active routine to pause.');
        routines.pause(active.runId);
        return notice(`Paused routine "${active.title}".`);
      }
      if (sub === 'resume') {
        const active = routines.activeRunForChat(this.chat.id);
        if (!active) return notice('No paused routine to resume.');
        routines.resume(active.runId);
        return notice(`Resumed routine "${active.title}".`);
      }
      if (sub === 'cancel' || sub === 'stop') {
        const active = routines.activeRunForChat(this.chat.id);
        if (!active) return notice('No active routine to cancel.');
        routines.cancel(active.runId);
        return notice(`Cancelled routine "${active.title}".`);
      }
      if (sub === 'schedule') {
        if (!rest) return notice('Pass a routine .md file with frontmatter `schedule.everyMinutes` to schedule it.');
        const base = this.deps.workspaceDir || process.cwd();
        const filePath = path.isAbsolute(rest) ? rest : path.resolve(base, rest);
        if (!fs.existsSync(filePath)) return notice(`Routine file not found: ${filePath}`);
        const parsed = routineParser.parseRoutineMarkdown(fs.readFileSync(filePath, 'utf8'), { sourcePath: filePath, baseDir: path.dirname(filePath) });
        if (!parsed.ok) return notice(`Could not parse routine:\n${parsed.errors.map((e) => `Line ${e.line}:${e.col} — ${e.message}`).join('\n')}`);
        if (!parsed.routine.schedule) return notice(`Routine "${parsed.routine.title}" has no \`schedule.everyMinutes\` frontmatter.`);
        const sched = this.deps.schedulerQueue;
        if (!sched) return notice('Scheduler queue is unavailable.');
        const firstAt = new Date(Date.now() + parsed.routine.schedule.everyMinutes * 60_000).toISOString();
        const task = await sched.enqueue({
          model: 'auto',
          modelId: 'auto',
          prompt: `Routine: ${parsed.routine.title}`,
          promptTitle: `Routine: ${parsed.routine.title}`.slice(0, 80),
          chatId: this.chat.id,
          projectId: this.chat.projectId || undefined,
          workspaceDir: this.deps.workspaceDir || undefined,
          routinePath: filePath,
          dispatchTrigger: 'fixed-time',
          dispatchTime: firstAt,
          recurrence: {
            everyMinutes: parsed.routine.schedule.everyMinutes,
            maxRuns: parsed.routine.schedule.maxRuns,
            ...(parsed.routine.schedule.expiresAt ? { expiresAt: parsed.routine.schedule.expiresAt } : {}),
          },
        });
        this.deps.notifySchedulerQueue?.();
        return notice(`Scheduled recurring routine "${parsed.routine.title}" every ${parsed.routine.schedule.everyMinutes}m (max ${parsed.routine.schedule.maxRuns} runs, task ${task.id}).`);
      }
      if (sub === 'run' || sub === 'start') {
        let filePath = rest;
        if (!filePath) return void await this.pickAndRunRoutine();
        const base = this.deps.workspaceDir || process.cwd();
        filePath = path.isAbsolute(filePath) ? filePath : path.resolve(base, filePath);
        if (!fs.existsSync(filePath)) return notice(`Routine file not found: ${filePath}`);
        const markdown = fs.readFileSync(filePath, 'utf8');
        const parsed = routineParser.parseRoutineMarkdown(markdown, { sourcePath: filePath, baseDir: path.dirname(filePath) });
        if (!parsed.ok) {
          return notice(`Could not parse routine "${path.basename(filePath)}":\n${parsed.errors.map((e) => `Line ${e.line}:${e.col} — ${e.message}`).join('\n')}`);
        }
        const started = await this.startCompiledRoutine(parsed.routine);
        return notice(started.status === 'awaiting_gate_trust'
          ? `Routine "${started.title}" is waiting for gate-trust approval before executing shell gate commands.`
          : `Started routine "${started.title}" (${started.runId}).`);
      }
      return notice(`Unknown /routine action "${sub}". ${usage}`);
    } catch (error) {
      notice(`/routine: ${String(error?.message || error).split('\n')[0]}`);
    }
  }

  /** Prompts for a `.md` routine file in the project and starts it. */
  async pickAndRunRoutine() {
    if (typeof vscode.window?.showOpenDialog !== 'function') return;
    const base = this.deps.workspaceDir;
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      defaultUri: base ? vscode.Uri.file(base) : undefined,
      filters: { 'Markdown Routine': ['md'] },
      openLabel: 'Run Routine',
    });
    if (!picked?.[0]?.fsPath) return;
    await this.routineCommand(`run ${picked[0].fsPath}`);
  }

  /** Handles live Routine card & parallel queue strip actions from the webview. */
  async handleRoutineAction(message) {
    const routines = this.deps.chatWindowManager?.ensureRoutines?.();
    if (!routines) return;
    const runId = String(message.runId || '');
    try {
      switch (message.action) {
        case 'start':
        case 'queue': {
          if (message.sourcePath) {
            await this.routineCommand(`run ${message.sourcePath}`);
          } else if (Array.isArray(message.lanes)) {
            const ir = routineParser.compileAdHocSplit({
              title: message.title || 'Parallel Split',
              lanes: message.lanes,
              merge: message.merge !== false,
              mergeStrategy: message.mergeStrategy || 'no-ff',
              gateCommands: Array.isArray(message.gateCommands) ? message.gateCommands : [],
              defaults: { model: this.activeModelId || 'auto', maxParallel: message.maxParallel || 3 },
            });
            const busy = Boolean(this.run.turn || this.run.starting || this.run.queue.length || routines.activeRunForChat(this.chat.id));
            if (message.action === 'queue' && busy) {
              this.run.enqueue({
                id: crypto.randomUUID(),
                text: ir.title,
                modelId: this.activeModelId || 'auto',
                attachments: [],
                queued: true,
                routineSpec: ir,
              });
              this.postTurnQueue();
            } else {
              await this.startCompiledRoutine(ir);
            }
          }
          return;
        }
        case 'approveTrust': routines.approveGateTrust(runId, { remember: Boolean(message.rememberTrust) }); return;
        case 'rejectTrust': routines.rejectGateTrust(runId); return;
        case 'pause': routines.pause(runId); return;
        case 'resume': routines.resume(runId); return;
        case 'cancel': routines.cancel(runId); return;
        case 'retry': routines.retryStep(runId, { stepId: message.stepId || null, laneId: message.laneId || null }); return;
        case 'skip': routines.skipStep(runId); return;
        case 'conflictResolved': routines.conflictResolved(runId); return;
        case 'focusLane': {
          const run = routines.get(runId);
          const lane = run?.lanes?.[message.laneId];
          if (lane?.chatId) {
            await this.restoreChat(lane.chatId);
            this.postHistory();
          } else if (lane?.worktree?.path) {
            await this.handleGitTreeAction({ action: 'openWorktreeChat', worktreePath: lane.worktree.path, branch: lane.worktree.branch });
          }
          return;
        }
        case 'diffLane': {
          const run = routines.get(runId);
          const lane = run?.lanes?.[message.laneId];
          if (lane?.worktree?.path) {
            await this.handleGitTreeAction({ action: 'diffWorktree', worktreePath: lane.worktree.path });
          }
          return;
        }
        case 'openStaging': {
          const run = routines.get(runId);
          if (run?.stagingWorktree?.path) {
            await this.handleGitTreeAction({ action: 'openWorktreeChat', worktreePath: run.stagingWorktree.path, branch: run.stagingWorktree.branch });
          }
          return;
        }
        case 'steerLane': {
          await this.deps.chatWindowManager.steerRoutineLane(runId, message.laneId, {
            prompt: message.prompt,
            by: 'user',
            interrupt: Boolean(message.interrupt),
          });
          return;
        }
        case 'handoffLane': {
          await this.deps.chatWindowManager.handoffRoutineLane(runId, {
            fromLaneId: message.fromLaneId,
            toLaneId: message.toLaneId,
            note: message.note || '',
          });
          return;
        }
        case 'toggleSupervisor': {
          const sup = this.deps.chatWindowManager.ensureSupervisor();
          if (!sup) return;
          const run = routines.get(runId);
          if (run?.supervisor?.enabled) sup.stop(runId, 'Paused by user');
          else sup.start(runId, { model: message.model || this.activeModelId || 'gemini:gemini-4-neon-high', intervalSec: Number(message.intervalSec) || 45, autoResolveConflicts: true });
          return;
        }
        case 'supervisorTick': {
          const sup = this.deps.chatWindowManager.ensureSupervisor();
          if (sup) void sup.tick(runId, { force: true });
          return;
        }
        case 'autoResolveConflict': {
          const sup = this.deps.chatWindowManager.ensureSupervisor();
          if (sup) void sup.tick(runId, { force: true });
          return;
        }
        case 'openLanePreview': {
          const run = routines.get(runId);
          const p = run?.lanes?.[message.laneId]?.preview;
          if (p?.url && isLoopbackHttpUrl(p.url)) {
            this.deps.livePreview?.open?.({ url: p.url, title: p.label || 'Lane Preview', kind: p.kind === 'cad' ? 'cad' : 'web', preserveFocus: true, viewColumn: vscode.ViewColumn.Beside });
          } else if (p?.imagePath && fs.existsSync(p.imagePath)) {
            await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(p.imagePath));
          } else if (p?.path && fs.existsSync(p.path)) {
            await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(p.path));
          }
          return;
        }
      }
    } catch (error) {
      if (!this.panelDisposed) this.panel.webview.postMessage({ type: 'notice', text: `Routine action failed: ${String(error?.message || error).split('\n')[0]}` });
    }
  }

  /**
   * /worktree: give this chat its own git worktree (WORKTREE-01), look at it, open it, detach an external one, or remove it. The chat's working root becomes
   * the worktree for every turn, queued and scheduled ones too (ProjectRegistry.context); the project stays its parent.
   */
  async worktreeCommand(args) {
    const run = this.run;
    const chat = run.chat;
    const notice = (text) => run.post({ type: 'notice', text });
    const [action = '', ...flags] = String(args || '').trim().split(/\s+/).filter(Boolean);
    const force = flags.includes('--force');
    const busy = Boolean(run.turn || run.starting || run.externalCodexTurn || run.waitingQuestion);
    const record = chat.worktree;
    const usage = 'Use /worktree new (an isolated copy on its own branch), /worktree status, /worktree diff, /worktree open, /worktree detach, or /worktree remove.';
    try {
      switch (action.toLowerCase()) {
        case '': case 'status': {
          if (!record) return notice(`This chat works in the project folder. ${usage}`);
          const state = await chatWorktree.worktreeStatusAsync(record);
          const kind = record.managed === false ? 'External worktree' : 'Worktree';
          return notice(`${kind} ${state.branch} at ${record.path}\n${state.dirty} uncommitted file${state.dirty === 1 ? '' : 's'}${state.ahead ? `, ${state.ahead} commit${state.ahead === 1 ? '' : 's'} ahead of where it started` : ''}. The project folder is untouched until you merge the branch yourself.`);
        }
        case 'new': case 'create': {
          if (record) return notice('This chat already has a worktree. Use /worktree status.');
          if (busy) return notice('Wait for the current turn to finish, then run /worktree new.');
          const context = this.deps.projects?.context(chat.projectId);
          if (!context?.project?.root) return notice('This chat has no project folder to copy. Pick a project with a git repository first.');
          const made = await gitTree.withRepoLock(context.project.root, () => chatWorktree.createWorktreeAsync({
            repoRoot: context.project.root,
            title: chat.title || deriveFallbackTitle(chat.messages) || 'chat',
            chatId: chat.id,
          }));
          chat.worktree = {
            path: made.path,
            branch: made.branch,
            base: made.base,
            baseCommit: made.baseCommit,
            repoRoot: made.repoRoot,
            managed: true,
            linked: made.linked,
            createdAt: new Date().toISOString(),
          };
          run.save();
          const replacement = this.deps.chatWindowManager.runFor(chat.id) || run; // the working folder changed: a fresh run, the agent is briefed with this chat
          replacement.post({ type: 'notice', text: [`This chat now works in its own worktree on ${made.branch}:\n${made.path}`, made.linked.length ? `Linked from the project, not copied: ${made.linked.join(', ')}.` : '', ...made.warnings, 'The agent starts a fresh session there and is briefed with this chat. Merge the branch in git when you are happy; /worktree diff shows what changed.'].filter(Boolean).join('\n') });
          replacement.hosts.forEach((host) => host.postProject());
          this.postHistory();
          return;
        }
        case 'diff': case 'changes': {
          if (!record) return notice('This chat has no worktree.');
          const baseRef = record.baseCommit || 'HEAD';
          const changes = chatWorktree.changesAgainstBase({ ...record, baseCommit: baseRef });
          if (!changes.length) return notice('No changes against where the worktree started.');
          const pick: any = await vscode.window.showQuickPick(changes.map((change) => ({ label: `${change.status}  ${change.file}`, change })), { title: `Changes on ${record.branch}`, placeHolder: 'Open a file as a diff against where this worktree started' });
          if (!pick) return;
          const { file, status } = pick.change;
          const label = `/${file}`;
          const before = status === 'A' ? vscode.Uri.from({ scheme: turnDiff.SCHEME, authority: 'empty', path: label }) : vscode.Uri.from({ scheme: turnDiff.SCHEME, path: label, query: turnDiff.snapshotQuery(record.path, baseRef, file) });
          const now = status === 'D' ? vscode.Uri.from({ scheme: turnDiff.SCHEME, authority: 'empty', path: label }) : vscode.Uri.file(path.join(record.path, file));
          return void await vscode.commands.executeCommand('vscode.diff', before, now, `${file} (worktree start ↔ now)`, { preview: true });
        }
        case 'open': {
          if (!record) return notice('This chat has no worktree.');
          return void await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(record.path), { forceNewWindow: true });
        }
        case 'detach': {
          if (!record) return notice('This chat has no worktree.');
          if (busy) return notice('Wait for the current turn to finish, then detach the worktree.');
          if (record.managed !== false) return notice('This is a Clanker-managed worktree. Use /worktree remove to delete it cleanly.');
          const oldPath = record.path;
          delete chat.worktree;
          run.save();
          const replacement = this.deps.chatWindowManager.runFor(chat.id) || run;
          replacement.post({ type: 'notice', text: `Detached from external worktree (${oldPath}). The folder and branch were left untouched.` });
          replacement.hosts.forEach((host) => host.postProject());
          this.postHistory();
          return;
        }
        case 'remove': case 'delete': {
          if (!record) return notice('This chat has no worktree.');
          if (busy) return notice('Wait for the current turn to finish, then remove the worktree.');
          if (record.managed === false) return notice('This is an external worktree that Clanker did not create. Use /worktree detach to disconnect this chat without deleting the folder.');
          const result = await gitTree.withRepoLock(record.repoRoot, () => chatWorktree.removeWorktreeAsync({ ...record, force }));
          if (!result.removed) return notice(`The worktree was kept: ${result.reason}. Commit or discard that work, or run /worktree remove --force to delete it anyway.`);
          delete chat.worktree;
          run.save();
          const replacement = this.deps.chatWindowManager.runFor(chat.id) || run;
          replacement.post({ type: 'notice', text: `Worktree removed. This chat works in the project folder again.${result.reason ? ` Note: ${result.reason}.` : ''}` });
          replacement.hosts.forEach((host) => host.postProject());
          this.postHistory();
          return;
        }
        default: return notice(`Unknown /worktree option "${action}". ${usage}`);
      }
    } catch (error) { notice(`/worktree: ${String(error.message || error).split('\n')[0]}`); }
  }

  /** The chip's menu: sends live worktree inventory to the in-webview Liquid Glass popover. */
  async worktreeMenu() {
    const run = this.run;
    if (!run?.chat) return;
    const chat = run.chat;
    const record = chat.worktree || null;
    const context = chat.projectId ? this.deps.projects?.context(chat.projectId, { allowMissing: true }) : null;
    const projectRoot = context?.project?.root || record?.repoRoot || this.deps.workspaceDir || null;
    let repoRoot = record?.repoRoot || null;
    let worktrees = [];
    if (projectRoot) {
      try {
        const head = await gitTree.readHead(projectRoot);
        if (head.isGit && head.repoRoot) repoRoot = head.repoRoot;
      } catch { /* non-git */ }
    }
    if (repoRoot) {
      try {
        const raw = await chatWorktree.listAllWorktreesAsync(repoRoot);
        const chats = this.deps.chatStore.list().filter((s) => !chat.projectId || s.projectId === chat.projectId);
        const byPath = new Map();
        for (const s of chats) {
          if (!s.worktreePath) continue;
          const key = realPath(s.worktreePath);
          if (!byPath.has(key)) byPath.set(key, []);
          byPath.get(key).push({ id: s.id, title: s.title || s.preview || 'Untitled chat', active: s.id === chat.id });
        }
        const activeDir = realPath(record?.path || repoRoot);
        worktrees = await Promise.all(raw.slice(0, 16).map(async (wt) => {
          const wtReal = realPath(wt.path);
          let dirty = 0;
          let ahead = 0;
          if (!wt.missing && !wt.bare) {
            try {
              const st = await chatWorktree.worktreeStatusAsync({ path: wt.path, repoRoot, baseCommit: record && realPath(record.path) === wtReal ? record.baseCommit : null });
              dirty = st.dirty || 0;
              ahead = st.ahead || 0;
            } catch { /* ignore */ }
          }
          return {
            path: wt.path,
            branch: wt.branch || (wt.detached ? `detached@${(wt.head || '').slice(0, 7)}` : path.basename(wt.path)),
            detached: Boolean(wt.detached),
            isMain: Boolean(wt.isMain),
            managed: Boolean(wt.managed),
            missing: Boolean(wt.missing),
            prunable: Boolean(wt.prunable),
            isCurrent: wtReal === activeDir,
            dirty,
            ahead,
            linkedChats: byPath.get(wtReal) || [],
          };
        }));
      } catch { /* ignore */ }
    }
    if (this.panelDisposed || this.run !== run) return;
    let current = null;
    if (record) {
      let state = null;
      try { state = await chatWorktree.worktreeStatusAsync(record); } catch { /* missing */ }
      current = {
        branch: record.branch,
        path: record.path,
        base: record.base || null,
        managed: record.managed !== false,
        missing: !state,
        dirty: state?.dirty ?? 0,
        ahead: state?.ahead ?? 0,
      };
    }
    this.panel.webview.postMessage({
      type: 'worktreePopover',
      chatId: chat.id,
      repoRoot,
      current,
      worktrees,
      canCreate: Boolean(repoRoot && !record),
    });
  }

  /** Watches the active chat's worktree so the chip's dirty count stays fresh without manual refreshes. */
  syncWorktreeWatcher(record) {
    const target = record?.path && fs.existsSync(record.path) ? realPath(record.path) : null;
    if (!target) {
      this.worktreeWatcher?.dispose();
      this.worktreeWatcher = null;
      this.worktreeWatchPath = null;
      return;
    }
    if (this.worktreeWatchPath === target && this.worktreeWatcher) return;
    this.worktreeWatcher?.dispose();
    this.worktreeWatchPath = target;
    let timer = null;
    const inner = gitTree.watchRepo(vscode, record.path, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (!this.panelDisposed && this.chat.worktree && realPath(this.chat.worktree.path) === target) {
          this.pushWorktreeState();
        }
      }, 260);
    });
    this.worktreeWatcher = {
      dispose() {
        if (timer) { clearTimeout(timer); timer = null; }
        inner?.dispose?.();
      },
    };
  }

  /** The chip beside the project: branch, uncommitted files and commits for this chat's worktree, read off the UI path. */
  pushWorktreeState() {
    const chatId = this.chat.id;
    const record = this.chat.worktree;
    this.syncWorktreeWatcher(record);
    if (!record) { this.panel.webview.postMessage({ type: 'worktree', worktree: null, chatId }); return; }
    void chatWorktree.worktreeStatusAsync(record).then(
      (state) => {
        if (this.panelDisposed || this.chat.id !== chatId) return;
        this.panel.webview.postMessage({
          type: 'worktree',
          chatId,
          worktree: {
            branch: record.branch,
            path: record.path,
            managed: record.managed !== false,
            missing: false,
            dirty: state?.dirty ?? 0,
            ahead: state?.ahead ?? 0,
          },
        });
      },
      () => {
        if (this.panelDisposed || this.chat.id !== chatId) return;
        this.panel.webview.postMessage({
          type: 'worktree',
          chatId,
          worktree: {
            branch: record.branch,
            path: record.path,
            managed: record.managed !== false,
            missing: true,
            dirty: 0,
            ahead: 0,
          },
        });
      },
    );
  }

  /**
   * A changed file under the last reply: the editor's diff view with the pre-turn copy (from the turn's git snapshot, through the
   * clanker-snapshot: document provider) on the left and the file as it is now on the right. The webview sends only a list index;
   * the paths come from the turn's own record, so the page can't ask for any other file.
   */
  async openTurnDiff(index) {
    const run = this.run;
    const notice = (text) => run.post({ type: 'notice', text });
    const messages = run.chat.messages;
    const last = messages[messages.findLastIndex((entry) => entry.role === 'assistant' && !entry.compact)];
    if (!last?.undo || last.undone) return notice('There is no turn left to compare.');
    const entry = turnDiff.summarizeTurn(last.undo.bases, last.undo.startedAt, this.deps.workspaceDir).files[Number(index)];
    const snapshot = last.undo.bases.find(([root]) => root === entry?.root)?.[1];
    if (!entry || !snapshot) return notice('That file is no longer part of the turn.');
    const label = `/${entry.path}`;
    const before = vscode.Uri.from({ scheme: turnDiff.SCHEME, path: label, query: turnDiff.snapshotQuery(entry.root, snapshot, entry.file) });
    const now = entry.status === 'D' ? vscode.Uri.from({ scheme: turnDiff.SCHEME, authority: 'empty', path: label }) : vscode.Uri.file(path.join(entry.root, entry.file));
    const title = entry.status === 'A' ? `${entry.path} (new in this turn)` : entry.status === 'D' ? `${entry.path} (deleted in this turn)` : `${entry.path} (before this turn ↔ now)`;
    await vscode.commands.executeCommand('vscode.diff', before, now, title, { preview: true, preserveFocus: false });
  }

  /** Sends parsed unified diff hunks for one file from the last turn so the user can keep or revert individual hunks inline. */
  async sendTurnHunks(index) {
    const run = this.run;
    const last = run.chat.messages[run.chat.messages.findLastIndex((entry) => entry.role === 'assistant' && !entry.compact)];
    if (!last?.undo || last.undone) return;
    const summary = turnDiff.summarizeTurn(last.undo.bases, last.undo.startedAt, this.deps.workspaceDir);
    const entry = summary.files[Number(index)];
    const snapshot = last.undo.bases.find(([root]) => root === entry?.root)?.[1];
    if (!entry || !snapshot) return;
    const hunks = entry.status === 'M' ? turnDiff.fileHunks(entry.root, snapshot, entry.file) : [];
    this.panel.webview.postMessage({
      type: 'turnFileHunks',
      fileIndex: Number(index),
      turnId: last.undo.startedAt || null,
      path: entry.path,
      status: entry.status,
      hunks: hunks.map(({ index: hi, header, context, oldStart, oldLines, newStart, newLines, hunkKey, add, del, lines, rows }) => ({
        index: hi, header, context, oldStart, oldLines, newStart, newLines, hunkKey, add, del, lines, rows,
      })),
    });
  }

  /** Reverts a single hunk of a file modified in the last turn, then refreshes both hunk drawer and turn diff summary. */
  async revertTurnHunk(fileIndex, hunkIndex) {
    const run = this.run;
    const notice = (text) => run.post({ type: 'notice', text });
    if (run.turn) return notice('Wait for the running turn to finish before reverting a hunk.');
    const last = run.chat.messages[run.chat.messages.findLastIndex((entry) => entry.role === 'assistant' && !entry.compact)];
    if (!last?.undo || last.undone) return notice('There is no turn left to revert.');
    const summary = turnDiff.summarizeTurn(last.undo.bases, last.undo.startedAt, this.deps.workspaceDir);
    const entry = summary.files[Number(fileIndex)];
    const snapshot = last.undo.bases.find(([root]) => root === entry?.root)?.[1];
    if (!entry || !snapshot) return notice('That file is no longer part of the turn.');
    const res = turnDiff.revertFileHunk(entry.root, snapshot, entry.file, hunkIndex);
    if (!res.ok) return notice(`Could not revert hunk: ${res.error}`);
    const nextSummary = turnDiff.summarizeTurn(last.undo.bases, last.undo.startedAt, this.deps.workspaceDir);
    if (!nextSummary.count) {
      last.undone = true;
      run.save();
    }
    run.post({ type: 'undoOffer', count: nextSummary.count, diff: nextSummary.count ? turnDiff.publicSummary(nextSummary) : null });
    const nextIndex = nextSummary.files.findIndex((f) => f.path === entry.path);
    if (nextIndex >= 0) await this.sendTurnHunks(nextIndex);
    notice(`Reverted hunk in ${entry.path}.`);
  }

  /** /review [staged|branch|last|<ref>]: runs a focused local P0–P2 code review over the workspace git diff. */
  async reviewCommand(args, modelId) {
    const built = buildReviewPrompt(this.deps.workspaceDir, args);
    if (!built.ok) return this.run.post({ type: 'notice', text: built.error });
    this.run.post({ type: 'notice', text: `Reviewing ${built.label}${built.truncated ? ' (truncated to 48 KB)' : ''}…` });
    await this.startTurn({ text: built.prompt, modelId, planMode: false, attachments: [] });
  }

  /** /hooks: inspect, toggle, or add built-in lifecycle hooks (.clanker/hooks.json + Claude settings). */
  async hooksCommand() {
    const workspaceDir = this.deps.workspaceDir;
    if (!workspaceDir) return this.run.post({ type: 'notice', text: 'Pick a project folder before configuring hooks.' });
    const { hooks, claudeHooks, file } = lifecycleHooks.loadHooks(workspaceDir);
    const items = [
      ...lifecycleHooks.PRESETS.filter((p) => !hooks.some((h) => h.id === p.id)).map((p) => ({
        label: `$(add) Add preset: ${p.name}`,
        description: `${p.event} · ${p.action}`,
        detail: p.command || p.message,
        run: () => { lifecycleHooks.addPresetHook(workspaceDir, p.id); this.run.post({ type: 'notice', text: `Added "${p.name}" hook to .clanker/hooks.json.` }); },
      })),
      ...(hooks.length ? [{ label: 'Project hooks (.clanker/hooks.json)', kind: vscode.QuickPickItemKind.Separator }] : []),
      ...hooks.map((h) => ({
        label: `${h.enabled ? '$(check)' : '$(circle-slash)'} ${h.name}`,
        description: `${h.event} · ${h.action}${h.enabled ? '' : ' · disabled'}`,
        detail: h.command || h.matcher,
        run: () => { const next = lifecycleHooks.toggleHook(workspaceDir, h.id); if (next) this.run.post({ type: 'notice', text: `Hook "${next.name}" ${next.enabled ? 'enabled' : 'disabled'}.` }); },
      })),
      ...(claudeHooks.length ? [{ label: 'Claude Code hooks (read-only)', kind: vscode.QuickPickItemKind.Separator }] : []),
      ...claudeHooks.map((h) => ({
        label: `$(symbol-event) ${h.name}`,
        description: 'Claude settings',
        detail: h.command || h.file,
        run: () => void vscode.window.showTextDocument(vscode.Uri.file(h.file)),
      })),
      { label: '$(file-code) Open .clanker/hooks.json', description: file, run: () => { if (!fs.existsSync(file)) lifecycleHooks.saveHooks(workspaceDir, hooks); void vscode.window.showTextDocument(vscode.Uri.file(file)); } },
    ];
    const picked = await vscode.window.showQuickPick(items, { title: 'Lifecycle hooks (PrePrompt, PreToolUse, PostTurn)' });
    await picked?.run?.();
  }

  /** /memory: inspect, open, and sync AGENTS.md, CLAUDE.md, GEMINI.md, and Copilot instructions. */
  async memoryCommand() {
    const workspaceDir = this.deps.workspaceDir;
    if (!workspaceDir) return this.run.post({ type: 'notice', text: 'Pick a project folder before managing project rules.' });
    const { files, primary } = projectMemory.inspectMemory(workspaceDir);
    const items = [
      ...(primary ? [{
        label: `$(sync) Sync ${primary.rel} to all 4 provider files`,
        description: 'AGENTS.md · CLAUDE.md · GEMINI.md · copilot-instructions.md',
        run: () => { const res = projectMemory.syncMemory(workspaceDir, { sourceId: primary.id }); this.run.post({ type: 'notice', text: `Synced ${res.source} → ${res.written.join(', ')}.` }); },
      }] : [{
        label: '$(sparkle) Initialize AGENTS.md (/init)',
        description: 'Scaffold project rules from detected toolchain',
        run: () => this.initCommand(),
      }]),
      { label: 'Provider instruction files', kind: vscode.QuickPickItemKind.Separator },
      ...files.map((f) => ({
        label: `$(file-text) ${f.rel}`,
        description: f.exists ? `${f.lines} lines · ${f.status}` : 'missing',
        detail: f.label,
        run: () => {
          if (!f.exists) { fs.mkdirSync(path.dirname(f.file), { recursive: true }); fs.writeFileSync(f.file, primary ? fs.readFileSync(primary.file, 'utf8') : `# ${path.basename(workspaceDir)}\n\n`, 'utf8'); }
          void vscode.window.showTextDocument(vscode.Uri.file(f.file));
        },
      })),
    ];
    const picked = await vscode.window.showQuickPick(items, { title: 'Project rules & memory manager' });
    await picked?.run?.();
  }

  /** /init: scaffold AGENTS.md (and optionally mirror to CLAUDE.md, GEMINI.md, Copilot instructions). */
  async initCommand() {
    const workspaceDir = this.deps.workspaceDir;
    if (!workspaceDir) return this.run.post({ type: 'notice', text: 'Pick a project folder before running /init.' });
    const projectName = this.deps.projects?.get(this.chat.projectId)?.name || path.basename(workspaceDir);
    const res = projectMemory.initProjectRules(workspaceDir, projectName);
    if (!res.created) {
      this.run.post({ type: 'notice', text: 'AGENTS.md already exists. Opening it — use /memory to sync across providers.' });
    } else {
      this.run.post({ type: 'notice', text: 'Created AGENTS.md. Use /memory to sync it to CLAUDE.md, GEMINI.md and Copilot instructions.' });
    }
    void vscode.window.showTextDocument(vscode.Uri.file(res.file));
  }

  /** /agent [name]: select, clear, or author custom .agent.md personas for this chat. */
  async agentCommand(args = '') {
    const workspaceDir = this.deps.workspaceDir;
    const profiles = customAgents.discoverCustomAgents({ workspaceDir });
    const query = String(args || '').trim();
    if (query) {
      if (/^(off|none|clear)$/i.test(query)) {
        delete this.chat.customAgent;
        this.run.save();
        return this.run.post({ type: 'notice', text: 'Cleared custom agent profile for this chat.' });
      }
      const match = profiles.find((p) => p.name.toLowerCase() === query.toLowerCase());
      if (match) {
        this.chat.customAgent = match.name;
        this.run.save();
        return this.run.post({ type: 'notice', text: `Active custom agent: ${match.name}${match.model ? ` (${match.model})` : ''}. Use /agent clear to reset.` });
      }
    }
    const items = [
      ...(this.chat.customAgent ? [{ label: '$(close) Clear active agent', description: `Currently: ${this.chat.customAgent}`, run: () => { delete this.chat.customAgent; this.run.save(); this.run.post({ type: 'notice', text: 'Cleared custom agent profile.' }); } }] : []),
      { label: '$(add) New custom agent (.agent.md)…', description: 'Create in .clanker/agents/', run: async () => {
        const name = await vscode.window.showInputBox({ prompt: 'Agent profile name', placeHolder: 'security-auditor' });
        if (!name?.trim()) return;
        const description = (await vscode.window.showInputBox({ prompt: 'Short description (optional)', placeHolder: 'Reviews auth, input validation, and secrets' })) || '';
        const saved = customAgents.saveCustomAgent({ workspaceDir, name, description });
        this.chat.customAgent = saved.name;
        this.run.save();
        this.run.post({ type: 'notice', text: `Created and activated custom agent "${saved.name}".` });
        void vscode.window.showTextDocument(vscode.Uri.file(saved.file));
      } },
      ...(profiles.length ? [{ label: 'Discovered .agent.md profiles', kind: vscode.QuickPickItemKind.Separator }] : []),
      ...profiles.map((p) => ({
        label: `${this.chat.customAgent === p.name ? '$(check) ' : '$(robot) '}${p.name}`,
        description: `${p.source}${p.model ? ` · ${p.model}` : ''}`,
        detail: p.description || p.file,
        run: () => { this.chat.customAgent = p.name; this.run.save(); this.run.post({ type: 'notice', text: `Active custom agent: ${p.name}.` }); },
      })),
    ];
    const picked = await vscode.window.showQuickPick(items, { title: 'Custom agent profiles (.agent.md)' });
    await picked?.run?.();
  }

  /** Resolves exact line numbers and lazy diff/output when the user right-clicks a tool step to answer it. */
  async handleResolveToolQuote(message: AnyRecord = {}) {
    const requestId = message.requestId;
    if (!requestId) return;
    let event = null;
    if (message.chatId === this.chat.id && Array.isArray(this.chat.messages)) {
      if (Number.isSafeInteger(message.index)) {
        const entry = this.chat.messages[message.index];
        if (entry?.role === 'tool' && (!message.toolId || entry.event?.toolId === message.toolId)) event = entry.event;
      }
      if (!event && message.toolId) {
        for (let i = this.chat.messages.length - 1; i >= 0; i--) {
          const entry = this.chat.messages[i];
          if (entry?.role === 'tool' && entry.event?.toolId === message.toolId) { event = entry.event; break; }
        }
      }
    }
    const diffText = (typeof event?.diff === 'string' && event.diff) ? event.diff : (typeof message.diff === 'string' ? message.diff : '');
    const outputText = (typeof event?.output === 'string' && event.output) ? event.output : (typeof message.output === 'string' ? message.output : '');
    const file = String(message.file || event?.file || event?.command || '').trim();
    let fileContent = '';
    if (file && message.kind === 'edit' && diffText && !toolQuote.parseHunkRanges(diffText).length) {
      const baseDir = this.chat?.projectRoot || this.deps.workspaceDir || '';
      const resolved = path.isAbsolute(file) ? file : (baseDir ? path.resolve(baseDir, file) : '');
      if (resolved) {
        try {
          const stat = await fs.promises.stat(resolved);
          if (stat.isFile() && stat.size <= 2 * 1024 * 1024) {
            fileContent = await fs.promises.readFile(resolved, 'utf8');
          }
        } catch { /* file moved or unavailable; fall back to diff without disk line lookup */ }
      }
    }
    const ranges = toolQuote.resolveDiffRanges({ diffText, outputText, fileContent });
    const lineRange = toolQuote.formatLineRanges(ranges);
    const diffSnippet = toolQuote.compactDiffSnippet(diffText);
    this.panel.webview.postMessage({
      type: 'toolQuoteResolved',
      requestId,
      file,
      lineRange,
      diffSnippet,
      outputText: outputText.slice(0, 4000),
    });
  }

  /** Moves a slow running shell command into an integrated background terminal without losing its process. */
  async backgroundShellTool({ command = '' } = {}) {
    const cmd = String(command || '').trim();
    if (!cmd) return this.run.post({ type: 'notice', text: 'No shell command found to move to background.' });
    const label = cmd.length > 36 ? `${cmd.slice(0, 35)}…` : cmd;
    const terminal = vscode.window.createTerminal({ name: `Clanker BG · ${label}`, cwd: this.deps.workspaceDir || undefined });
    terminal.show(true);
    terminal.sendText(cmd, true);
    const task = { id: `bg-${Date.now()}`, name: label, command: cmd, terminal, startedAt: Date.now() };
    backgroundTerminals.push(task);
    if (this.run.turn) this.run.streamEngine.interrupt();
    this.run.post({ type: 'notice', text: `Moved to background terminal: \`${label}\`. Use /tasks to focus or stop it.` });
  }

  /** /tasks: focus or stop terminals previously offloaded with Background (Ctrl+B). */
  async tasksCommand() {
    const live = backgroundTerminals.filter((t) => !t.disposed);
    if (!live.length) return this.run.post({ type: 'notice', text: 'No background shell tasks running. Press Ctrl+B while a shell command is running.' });
    const picked = await vscode.window.showQuickPick(
      live.flatMap((t) => [
        { label: `$(terminal) Focus: ${t.name}`, description: t.command, run: () => t.terminal.show(false) },
        { label: `$(trash) Stop: ${t.name}`, description: 'Close terminal', run: () => { t.disposed = true; t.terminal.dispose(); } },
      ]),
      { title: 'Background shell tasks' },
    );
    await picked?.run?.();
  }

  /** /trust: inspect, trust, or revoke trust for repo-local MCP and hook configs. */
  async trustCommand() {
    const workspaceDir = this.deps.workspaceDir;
    if (!workspaceDir) return this.run.post({ type: 'notice', text: 'Pick a project folder first.' });
    const trustStore = repoTrustFile(this.deps.sessionDir);
    if (!trustStore) return this.run.post({ type: 'notice', text: 'Trust store unavailable.' });
    const info = repoTrust.checkRepoTrust(trustStore, workspaceDir);
    if (!info.files.length) return this.run.post({ type: 'notice', text: 'This project has no repo-local MCP or hook configs (.mcp.json, .claude/settings.json, .clanker/hooks.json).' });
    const picked = await vscode.window.showQuickPick([
      ...(info.trusted ? [{ label: '$(shield) Revoke repo trust', description: info.files.join(', '), run: () => { repoTrust.revokeRepoTrust(trustStore, workspaceDir); this.run.post({ type: 'notice', text: 'Revoked project trust for repo-local MCPs and hooks.' }); } }]
        : [{ label: '$(verified) Trust repo configs', description: info.files.join(', '), run: () => { repoTrust.trustRepo(trustStore, workspaceDir); this.run.post({ type: 'notice', text: 'Trusted repo-local MCP and hook configs for this project.' }); } }]),
    ], { title: `Repo trust · ${info.trusted ? 'Trusted' : 'Untrusted'}` });
    await picked?.run?.();
  }

  postHistory() {
    const enabled = chatFoldersEnabled();
    this.panel.webview.postMessage({
      type: 'history',
      sessions: this.deps.chatWindowManager.listChats(),
      deletedSessions: this.deps.chatWindowManager.listDeletedChats(),
      folders: enabled ? this.deps.chatWindowManager.listFolders() : [],
      chatFoldersEnabled: enabled,
    });
  }
  async pushSchedulerQueue(attempt = 0) {
    const scheduler = this.deps.schedulerQueue;
    if (!scheduler) return;
    let tasks;
    try { tasks = await scheduler.getQueue(); } catch {
      // An unreadable queue file must not leave the panel on its loading skeleton for good: try again shortly.
      if (attempt < 5) setTimeout(() => this.pushSchedulerQueue(attempt + 1).catch(() => {}), 2000 * (attempt + 1)); // a closed panel just throws
      return;
    }
    const queue = tasks.map(task => ({ ...task, files: (task.attachments || []).flatMap(attachment => {
      const paths = safeAttachmentPaths({ ...this.deps, attachmentsDir: scheduler.stagingDir }, [attachment.absolutePath || path.resolve(this.deps.workspaceDir, attachment.relativePath || '')]);
      return paths.length ? paths.map(file => this.attachmentMetadata(file, attachment.mimeType)) : [{ name: attachment.name, mime: attachment.mimeType }];
    }) }));
    this.panel.webview.postMessage({ type: 'schedulerQueue', queue });
  }
  safeAttachmentPaths(paths) { return safeAttachmentPaths(this.deps, paths); }
  attachmentMetadata(file, mime = '') {
    const stat = fs.statSync(file);
    const ext = path.extname(file).toLowerCase();
    const uri = (target) => this.panel.webview.asWebviewUri(vscode.Uri.file(target)).toString();
    const metadata: AnyRecord = { path: file, name: path.basename(file), size: stat.size, mime: ATTACHMENT_TYPES[ext] || mime, uri: uri(file) };
    if (ext === '.pdf') metadata.revision = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const markup = ATTACHMENT_TYPES[ext]?.startsWith('image/') ? readMarkup(file) : null;
    // A marked-up image carries its marks and the untouched original, so the composer can reopen the editor on it.
    if (markup && fs.existsSync(markup.original)) metadata.markup = { ...markup, originalUri: uri(markup.original) };
    return metadata;
  }
  webviewFiles(paths) { return this.safeAttachmentPaths(paths).map((file) => this.attachmentMetadata(file)); }
  postTurnQueue(run = this.run) {
    const state = run.queueState();
    const visibleTurns = state.turns.filter((turn) => !turn.questionAnswer);
    const visibleIds = new Set(visibleTurns.map((turn) => `turn:${turn.id}`));
    const visibleOrder = (state.order || []).filter((key) => !key.startsWith('turn:') || visibleIds.has(key));
    this.panel.webview.postMessage({ type: 'turnQueue', chatId: run.chat.id, paused: state.paused, order: visibleOrder, turns: visibleTurns.map((turn) => ({ ...turn, files: this.webviewFiles(turn.attachments) })) });
  }
  /** P17-Q: the @-mention list. The webview filters it locally, so one query per composer session. */
  async postWorkspaceFiles() {
    const root = this.deps.workspaceDir;
    const chatId = this.chat.id;
    let files;
    if (this.deps.projects) {
      try { this.run.requireProject(); files = await projectFiles(root); }
      catch (error) { this.panel.webview.postMessage({ type: 'notice', text: error.message }); files = []; }
    } else {
      const uris = await vscode.workspace.findFiles('**/*', '**/{node_modules,.git,dist,.astro,.next,out,build,coverage}/**', 5000);
      files = uris.map(uri => path.relative(root, uri.fsPath).split(path.sep).join('/')).filter(file => !file.startsWith('..')).sort();
    }
    if (this.chat.id !== chatId) return;
    this.panel.webview.postMessage({ type: 'workspaceFiles', root: root.split(path.sep).join('/'), files });
  }
  pushEditorFileIcons() {
    if (this.panelDisposed) return;
    try {
      const editorIcons = require('./lib/editor-file-icons.ts');
      const themeId = vscode.workspace.getConfiguration('workbench').get('iconTheme', 'vs-seti');
      const kind = editorIcons.themeKindName(vscode.window.activeColorTheme?.kind);
      const { payload, resourceDirs } = editorIcons.loadIconThemePayload({
        themeId,
        themeKind: kind,
        extensions: vscode.extensions?.all || [],
        mapResourceUri: (absPath) => this.panel.webview.asWebviewUri(vscode.Uri.file(absPath)).toString(),
      });
      if (resourceDirs.length && this._baseResourceRoots) {
        const merged = [
          ...this._baseResourceRoots,
          ...resourceDirs.map((dir) => vscode.Uri.file(dir)),
        ];
        this.panel.webview.options = { ...this.panel.webview.options, localResourceRoots: merged };
      }
      this.panel.webview.postMessage({ type: 'editorFileIconTheme', theme: payload });
    } catch { /* fallback to built-in glyphs */ }
  }
  /** Pushes the currently active VS Code editor file (or null when none / disabled) for the composer's attach suggestion chip. */
  postActiveEditorFile({ force = false } = {}) {
    if (this.panelDisposed) return;
    const enabled = suggestActiveFileEnabled();
    const file = enabled ? (this.deps.getActiveEditorFile?.(this.deps.workspaceDir) || null) : null;
    const key = `${enabled ? '1' : '0'}|${file?.uri || ''}|${file?.relPath || ''}`;
    if (!force && this._lastActiveFileKey === key) return;
    this._lastActiveFileKey = key;
    this.panel.webview.postMessage({ type: 'activeEditorFile', enabled, file });
  }
  /** Click on the composer's open-file recommendation: routes media/CAD/docs to attachments and code/text to @-mentions. */
  async attachSuggestedFile({ chatId, uri }: AnyRecord = {}) {
    const raw = typeof uri === 'string' ? uri.trim() : '';
    const run = !chatId || chatId === this.chat?.id
      ? this.run
      : (typeof this.deps.chatWindowManager.runForAsync === 'function' ? await this.deps.chatWindowManager.runForAsync(chatId) : this.deps.chatWindowManager.runFor(chatId));
    let ok = false;
    if (run && /^file:/i.test(raw)) {
      ok = await this.dropIdeUris({ uris: [raw], chatId: run.chat.id });
    }
    if (!this.panelDisposed) {
      this.panel.webview.postMessage({ type: 'suggestedFileAttachDone', chatId: run?.chat?.id || chatId || this.chat?.id, uri: raw, ok });
    }
    return ok;
  }
  async handleUriDrop(message) {
    const { chatId, uriDropId, uris } = message;
    let ok = false;
    try {
      if (message.type === 'attachUris') ok = await this.attachUris(message);
      else if (message.type === 'dropIdeUris') ok = await this.dropIdeUris(message);
      else ok = await this.postMentions((uris || []).map(uri => vscode.Uri.parse(uri)), chatId ? this.deps.chatWindowManager.runFor(chatId) : this.run, uriDropId);
    } finally {
      if (uriDropId && !this.panelDisposed) await this.panel.webview.postMessage({ type: 'uriDropFinished', chatId, uriDropId, ok });
    }
  }
  /** Dropped or Explorer-sent files, folders and projects become @-mentions: trailing slash marks directories/projects. */
  async postMentions(uris, run = this.run, uriDropId) {
    if (!run) return false;
    const { workspaceDir } = run.deps;
    const chatId = run.chat.id;
    const paths = [];
    for (const uri of uris || []) {
      if (!uri || uri.scheme !== 'file') continue;
      let isDir = false;
      try { isDir = (await fs.promises.stat(uri.fsPath)).isDirectory(); } catch { /* may be virtual or unsaved */ }
      const relative = path.relative(workspaceDir, uri.fsPath);
      let ref = (relative.startsWith('..') || path.isAbsolute(relative) ? uri.fsPath : relative).split(path.sep).join('/');
      if (!ref || ref === '.') ref = uri.fsPath.split(path.sep).join('/');
      if (isDir && !ref.endsWith('/')) ref += '/';
      paths.push(ref);
    }
    if (!paths.length) return false;
    return this.postDropResult(chatId, dropId => {
      if (this.chat.id === chatId) this.panel.reveal?.(undefined, false);
      return this.panel.webview.postMessage({ type: 'insertMentions', chatId, paths, dropId, uriDropId });
    }, chat => {
      const draft = chat.draft || '';
      const separator = draft && !/\s$/.test(draft) ? ' ' : '';
      chat.draft = draft + separator + paths.map(file => `@${file} `).join('');
      chat.textEntered = true;
    });
  }
  async postDropResult(chatId, deliver, updateDraft) {
    if (this.panelDisposed) { this.saveDroppedDraft(chatId, updateDraft); return false; }
    const id = crypto.randomUUID();
    this.pendingDrops ||= new Map();
    this.pendingDrops.set(id, { chatId, updateDraft, writes: 0 });
    try { if (await deliver(id) !== false) return true; } catch (error) {
      log.warn('composer', 'Could not deliver dropped files to the panel:', error);
    }
    this.recoverDrop(id);
    return false;
  }
  dropIdsFor(message: AnyRecord): string[] {
    return Array.isArray(message.dropIds) ? ([...new Set(message.dropIds)] as string[]).filter(id => this.pendingDrops?.get(id)?.chatId === message.chatId) : [];
  }
  recoverDrop(id) {
    const drop = this.pendingDrops?.get(id);
    if (!drop || drop.writes) return;
    this.saveDroppedDraft(drop.chatId, drop.updateDraft);
    this.pendingDrops.delete(id);
  }
  saveDroppedDraft(chatId, updateDraft) {
    const { chatStore, chatWindowManager } = this.deps;
    const saved = chatStore.load(chatId);
    if (!saved || ownedByAnotherHost(saved)) return;
    const run = chatWindowManager.runs.get(chatId);
    const chat = { ...(run?.chat || saved) };
    updateDraft(chat);
    const updated = chatStore.save(chat);
    if (run) run.chat = updated;
  }
  /** Handles Explorer / editor / tree drops: media, CAD and documents attach like Dolphin; code, folders and projects become @-mentions. */
  async dropIdeUris({ uris, chatId, uriDropId }: AnyRecord = {}) {
    const run = !chatId || chatId === this.chat?.id
      ? this.run
      : (typeof this.deps.chatWindowManager.runForAsync === 'function' ? await this.deps.chatWindowManager.runForAsync(chatId) : this.deps.chatWindowManager.runFor(chatId));
    if (!run || !Array.isArray(uris) || !uris.length) return false;
    const { fileURLToPath } = require('node:url');
    const ATTACH_EXTS = new Set(['png', 'apng', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'svg', 'bmp', 'ico', 'pdf', 'stl', 'obj', 'step', 'stp', 'igs', 'iges', '3mf', 'ply', 'glb', 'gltf', 'off', 'amf', 'dxf', 'dwg', 'gtl', 'gbl', 'gts', 'gbs', 'gto', 'gbo', 'gko', 'gtp', 'gbp', 'gm1', 'gm2', 'g1', 'g2', 'g3', 'g4', 'gbr', 'drl', 'xln', 'pos', 'wav', 'mp3', 'm4a', 'm4b', 'm4r', 'aac', 'ogg', 'oga', 'opus', 'flac', 'aiff', 'aif', 'wma', 'weba', 'mka', 'amr', 'caf', 'alac', 'mp2', 'ac3', 'mp4', 'webm', 'mov', 'doc', 'docx', 'xls', 'xlsx', 'pptx', 'pages', 'numbers', 'key']);
    const attach = [];
    const mention = [];
    for (const raw of uris) {
      if (typeof raw !== 'string' || !/^file:/i.test(raw.trim())) continue;
      let fsPath = '';
      try { fsPath = fileURLToPath(raw.trim()); } catch {
        try { const parsed = vscode.Uri.parse(raw.trim()); if (parsed.scheme === 'file') fsPath = parsed.fsPath; } catch { /* ignore */ }
      }
      if (!fsPath) continue;
      let stat = null;
      try { stat = await fs.promises.stat(fsPath); } catch { /* ignore */ }
      const ext = path.extname(fsPath).slice(1).toLowerCase();
      if (stat?.isFile() && ATTACH_EXTS.has(ext)) attach.push(raw.trim());
      else mention.push(vscode.Uri.file(fsPath));
    }
    const attached = !attach.length || await this.attachUris({ uris: attach, chatId: run.chat.id, uriDropId });
    const mentioned = !mention.length || await this.postMentions(mention, run, uriDropId);
    return attached && mentioned && attach.length + mention.length === uris.length;
  }
  /** Structured snippet from the editor, diagnostics, terminal, or Git diff: lands in the composer's reply bud. */
  postReplyQuote(quote) {
    if (!quote?.text) return;
    this.panel.reveal?.(undefined, quote.preserveFocus === true);
    if (this.webviewReady) {
      this.panel.webview.postMessage({ type: 'addReplyQuote', ...quote });
    } else {
      this.pendingQuotes ||= [];
      this.pendingQuotes.push(quote);
    }
  }
  /** File links: PDFs use the editor's registered viewer, HTML opens in the browser, source opens at the line. */
  async openFile(file, line, { edit = false, fallbackPaths = null, withinRootOnly = false } = {}) {
    if (typeof file !== 'string' || !file) return;
    // Relative references resolve against this chat's project, searching its folders when the root alone misses.
    const resolved = await resolveFileRef(file, this.deps.workspaceDir, { fallbackRefs: fallbackPaths, withinRootOnly: Boolean(withinRootOnly) });
    if (!resolved) {
      const project = this.deps.projects?.get(this.chat?.projectId)?.name;
      vscode.window.showWarningMessage(`File not found${project ? ` in ${project}` : ''}: ${file}`);
      return;
    }
    const uri = vscode.Uri.file(resolved);
    try {
      if (fs.statSync(resolved).isDirectory()) {
        try { await vscode.commands.executeCommand('revealInExplorer', uri); return; }
        catch { /* fall through to OS file manager */ }
        await this.revealFile(resolved);
        return;
      }
    } catch { /* stat race: continue normal open */ }
    // Markdown reads best formatted: the Office Viewer's markdown editor. A line reference wants the text editor.
    if (/\.(md|markdown)$/i.test(uri.fsPath) && !line && vscode.extensions.getExtension('cweijan.vscode-office')) {
      try { await vscode.commands.executeCommand('vscode.openWith', uri, 'cweijan.markdownViewer', vscode.ViewColumn.One); return; }
      catch { /* fall through to the text editor */ }
    }
    if (/\.pdf$/i.test(uri.fsPath)) {
      try {
        await vscode.commands.executeCommand('vscode.open', uri, vscode.ViewColumn.One);
      } catch (error) { vscode.window.showWarningMessage(`Could not open PDF: ${file} (${error.message})`); }
      return;
    }
    if (/\.html?$/i.test(uri.fsPath) && !line && !edit) {
      if (!await vscode.env.openExternal(uri)) vscode.window.showWarningMessage(`Could not open in browser: ${file}`);
      return;
    }
    if (/\.ics$/i.test(uri.fsPath) && !line && !edit) {
      if (!await vscode.env.openExternal(uri)) vscode.window.showWarningMessage(`Could not open a calendar app for: ${file}`);
      return;
    }
    const ext = path.extname(uri.fsPath).toLowerCase();
    if (!line && ATTACHMENT_TYPES[ext]?.startsWith('image/') && !CAD_PREVIEW_EXTS.has(ext)) {
      try {
        await vscode.commands.executeCommand('vscode.open', uri, vscode.ViewColumn.One);
      } catch (error) { vscode.window.showWarningMessage(`Could not open image: ${file} (${error.message})`); }
      return;
    }
    const row = Math.max(0, (Number(line) || 1) - 1);
    try {
      await vscode.window.showTextDocument(uri, { preview: !edit, viewColumn: vscode.ViewColumn.One, selection: new vscode.Range(row, 0, row, 0) });
    } catch {
      await vscode.commands.executeCommand('vscode.open', uri, vscode.ViewColumn.One); // images and other binaries
    }
  }
  async previewUri(file, stat, versioned = false) {
    const webview = this.panel?.webview;
    if (this.panelDisposed || typeof webview?.asWebviewUri !== 'function') return null;
    const realFile = await fs.promises.realpath(file);
    const sessionDir = this.deps.sessionDir;
    const relative = path.relative(sessionDir, realFile);
    if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
      const uri = vscode.Uri.file(realFile);
      const version = `preview=${stat.ino}-${stat.mtimeMs}-${stat.ctimeMs}-${stat.size}`;
      return webview.asWebviewUri(versioned ? uri.with({ query: version }) : uri).toString();
    }
    if (this.panelDisposed) return null;
    // Adding a resource root to an open VS Code webview reloads its contents.
    const key = crypto.createHash('sha256').update(JSON.stringify([realFile, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs])).digest('hex');
    this.previewCopies ||= new Map();
    this.previewDir ||= fs.promises.mkdtemp(path.join(sessionDir, 'preview-'));
    if (!this.previewCopies.has(key)) {
      const copy = this.previewDir.then(async dir => {
        const target = path.join(dir, key + path.extname(realFile));
        await fs.promises.copyFile(realFile, target, fs.constants.COPYFILE_FICLONE);
        return target;
      });
      this.previewCopies.set(key, copy);
      void copy.catch(() => this.previewCopies.delete(key));
    }
    const target = await this.previewCopies.get(key);
    return this.panelDisposed ? null : webview.asWebviewUri(vscode.Uri.file(target)).toString();
  }
  closeSvgPreviews() {
    for (const [file, { onChange }] of this.svgPreviews || []) fs.unwatchFile(file, onChange);
    this.svgPreviews?.clear();
  }

  watchDocumentPreview(file) {
    if (this.panelDisposed) return;
    const watches = this.documentPreviewWatches ||= new Map();
    if (watches.has(file)) return;
    const onChange = (stat, previous) => {
      if (this.panelDisposed || !stat.isFile()) return;
      if (stat.size === previous.size && stat.mtimeMs === previous.mtimeMs && stat.ctimeMs === previous.ctimeMs && stat.ino === previous.ino) return;
      this.panel?.webview.postMessage({ type: 'documentPreviewChanged', path: file });
    };
    fs.watchFile(file, { persistent: false, interval: 500 }, onChange);
    watches.set(file, onChange);
  }

  readSvgPreview(file, publish) {
    if (this.panelDisposed) return;
    const previews = this.svgPreviews ||= new Map();
    let watched = previews.get(file);
    if (!watched) {
      const onChange = (stat, previous) => {
        if (this.panelDisposed || !stat.isFile() || !previews.has(file)) return;
        if (stat.size === previous.size && stat.mtimeMs === previous.mtimeMs && stat.ctimeMs === previous.ctimeMs && stat.ino === previous.ino) return;
        void this.readSvgPreview(file, (data) => this.panel.webview.postMessage({ type: 'svgPreviewChanged', ...data })).catch(() => {});
      };
      // Watch the path across atomic replacements, including saves made outside VS Code.
      fs.watchFile(file, { persistent: false, interval: 500 }, onChange);
      watched = { onChange, pending: Promise.resolve() };
      previews.set(file, watched);
    }
    // Keep an older read from arriving after a newer version has already been published.
    const read = watched.pending.then(async () => {
      if (previews.get(file) !== watched) return;
      const stat = await fs.promises.stat(file);
      if (!stat.isFile()) throw new Error('Preview not supported');
      if (stat.size > PREVIEW_MAX_BYTES) throw new Error(`Too large to preview (${Math.round(stat.size / 1048576)} MB)`);
      const bytes = await fs.promises.readFile(file);
      if (previews.get(file) !== watched) return;
      const hash = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
      const dimensions = previewImageSize(bytes.subarray(0, 128 * 1024), '.svg');
      publish({ uri: `data:image/svg+xml;base64,${bytes.toString('base64')}`, hash, mime: 'image/svg+xml', kind: 'image', name: path.basename(file), path: file, size: bytes.length, width: null, height: null, ...dimensions });
    });
    watched.pending = read.catch(() => {});
    return read;
  }

  /** Renders a photorealistic Blender Cycles preview of a 3D model or `.blend` scene for the active 3D viewport. */
  async handleBlenderRender(message) {
    const requestId = message?.requestId;
    const reply = (data) => this.panel?.webview.postMessage({ type: 'blenderRenderResult', requestId, ...data });
    if (!requestId || typeof message?.path !== 'string' || !message.path) return reply({ error: 'No 3D file path available for Blender render.' });
    const controllers = this._blenderRenders || (this._blenderRenders = new Map());
    const controller = new AbortController();
    controllers.set(requestId, controller);
    try {
      const resolved = await resolveFileRef(message.path, this.deps.workspaceDir);
      if (!resolved) return reply({ error: '3D file not found.' });
      const ext = path.extname(resolved).toLowerCase();
      const blenderRenderExts = getBlenderPreviewMod().BLENDER_RENDER_EXTS;
      if (!blenderRenderExts.has(ext)) {
        return reply({ error: `Blender Cycles preview supports ${[...blenderRenderExts].join(', ')} files.` });
      }
      const result = await renderBlenderPreview(resolved, {
        style: message.style,
        quality: message.quality,
        aspect: message.aspect,
        camera: message.camera,
        signal: controller.signal,
      });
      return reply({ uri: result.uri, meta: result.meta, path: resolved });
    } catch (err) {
      if (err?.code === 'ABORT_ERR' || controller.signal.aborted) return reply({ cancelled: true });
      return reply({ error: err?.message || 'Blender render failed.' });
    } finally {
      if (controllers.get(requestId) === controller) controllers.delete(requestId);
    }
  }

  cancelBlenderRender(requestId?: string) {
    const controllers = this._blenderRenders;
    if (!controllers) return;
    if (requestId && controllers.has(requestId)) {
      try { controllers.get(requestId).abort(); } catch {}
      controllers.delete(requestId);
      return;
    }
    for (const c of controllers.values()) { try { c.abort(); } catch {} }
    controllers.clear();
  }

  /** A picture, audio/video clip, PDF, or CSV/TSV table named in chat or a tool card: resolves and serves a preview URI. */
  async previewFile(file, requestId, officeLayout = false, transcodeAudio = false, fallbackPaths = null, imageSize = false, withinRootOnly = false) {
    let resolvedRelativePath = '';
    const reply = (data) => this.panel?.webview.postMessage({
      type: 'filePreview',
      requestId,
      path: file,
      ...(resolvedRelativePath ? { relativePath: resolvedRelativePath } : {}),
      ...data,
    });
    try {
      const resolved = typeof file === 'string' && file
        ? await resolveFileRef(file, this.deps.workspaceDir, { fallbackRefs: fallbackPaths, withinRootOnly: Boolean(withinRootOnly) })
        : null;
      if (!resolved) return reply({ error: 'File not found' });
      if (this.deps.workspaceDir) {
        const rel = path.relative(this.deps.workspaceDir, resolved);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
          resolvedRelativePath = rel.split(path.sep).join('/');
        }
      }
      const ext = path.extname(resolved).toLowerCase();
      const mime = ext === '.csv' ? 'text/csv'
        : ext === '.tsv' ? 'text/tab-separated-values'
          : ATTACHMENT_TYPES[ext] || (TEXT_PREVIEW_EXT.test(ext) ? 'text/plain' : null);
      if (!mime) return reply({ error: 'Preview not supported' });
      const stat = await fs.promises.stat(resolved);
      const isIworkBundle = stat.isDirectory() && getOfficePreviewMod().iworkFormats.has(ext);
      if (!stat.isFile() && !isIworkBundle) return reply({ error: 'Preview not supported' });
      const name = path.basename(resolved);
      const recordPreviewed = (p) => {
        if (!p) return;
        const set = this._previewedFiles || (this._previewedFiles = new Set());
        set.add(p);
        try { set.add(fs.realpathSync(p)); } catch {}
      };
      if (isIworkBundle) {
        if (officeLayout) return reply({ error: 'Page layout is unavailable for directory-bundle iWork files.' });
        recordPreviewed(resolved);
        const zipBuf = await packIworkBundle(resolved, PREVIEW_MAX_BYTES);
        const hash = crypto.createHash('sha256').update(zipBuf).digest('hex').slice(0, 16);
        return reply({ uri: `data:${mime};base64,${zipBuf.toString('base64')}`, mime, name, size: zipBuf.length, path: resolved, hash });
      }
      if (officeLayout) {
        const pdf = await officePdf(resolved, PREVIEW_MAX_BYTES, mime === 'text/plain' && TEXT_PREVIEW_EXT.test(ext));
        const revision = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
        this.reviewLayout = { file: resolved, revision, pdf };
        return reply({ uri: 'data:application/pdf;base64,' + pdf.toString('base64'), revision });
      }
      recordPreviewed(resolved);
      if (ext === '.svg') {
        return await this.readSvgPreview(resolved, (data) => {
          if (imageSize && data.width && data.height) this.panel.webview.postMessage({ type: 'filePreviewSize', requestId, width: data.width, height: data.height });
          reply(data);
        });
      }
      if (mime.startsWith('image/') && !CAD_PREVIEW_EXTS.has(ext)) {
        this.watchDocumentPreview(resolved);
        if (stat.size > PREVIEW_MAX_BYTES) return reply({ error: `Too large to preview (${Math.round(stat.size / 1048576)} MB)`, path: resolved });
        const dimensions = imageSize
          ? await readPreviewImageSize(resolved, ext).catch(() => null)
          : null;
        if (dimensions) this.panel?.webview.postMessage({ type: 'filePreviewSize', requestId, ...dimensions });
        const bytes = await fs.promises.readFile(resolved);
        const hash = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
        return reply({ uri: `data:${mime};base64,${bytes.toString('base64')}`, mime, kind: 'image', name, size: stat.size, path: resolved, hash, ...dimensions });
      }
      if (mime.startsWith('text/')) {
        const fh = await fs.promises.open(resolved, 'r');
        let bytes;
        try {
          const buffer = Buffer.alloc(Math.min(stat.size, TEXT_PREVIEW_BYTES));
          const { bytesRead } = await fh.read(buffer);
          bytes = buffer.subarray(0, bytesRead);
        } finally { await fh.close(); }
        const uri = `data:${mime};base64,${bytes.toString('base64')}`;
        const previewTruncated = stat.size > bytes.length;
        const preview = { uri, mime, name, size: stat.size, path: resolved, previewTruncated };
        if (mime === 'text/plain') return reply(preview);
        const text = bytes.subarray(0, TABLE_SNIPPET_BYTES).toString('utf8');
        const hash = crypto.createHash('sha256').update(`${stat.size}:${text}`).digest('hex').slice(0, 16);
        return reply({ ...preview, kind: 'table', hash, text, truncated: stat.size > Math.min(bytes.length, TABLE_SNIPPET_BYTES) });
      }
      if (ext === '.otio') {
        try {
          const otio = summarizeOtioFile(resolved);
          return reply({ kind: 'otio', mime, name, size: stat.size, path: resolved, otio });
        } catch (err) {
          return reply({ error: err?.message || 'Could not parse .otio timeline.', path: resolved });
        }
      }
      const kind = mime.startsWith('audio/') ? 'audio' : mime.startsWith('video/') ? 'video' : mime === 'application/pdf' ? 'pdf' : CAD_PREVIEW_EXTS.has(ext) ? 'cad' : undefined;
      const tooLarge = () => reply({ error: `Too large to preview (${Math.round(stat.size / 1048576)} MB)`, path: resolved });
      const previewLimit = ext === '.obj' ? LARGE_OBJ_LIMIT_MIB * 1048576 : CAD_PREVIEW_EXTS.has(ext) ? getAttachmentsMod().MAX_ATTACHMENT_BYTES : PREVIEW_MAX_BYTES;
      if ((getOfficePreviewMod().formats.has(ext) || CAD_PREVIEW_EXTS.has(ext)) && stat.size > previewLimit) return tooLarge();
      if (kind === 'pdf') this.watchDocumentPreview(resolved);
      let servePath = resolved;
      let serveMime = mime;
      let convertedFormat = '';
      // Electron/Linux webviews often lack proprietary audio codecs (AAC/M4A/WMA/AIFF/ALAC/AMR/AC3); transcode via ffmpeg to cached WAV.
      const TRANSCODE_AUDIO_EXTS = new Set(['.weba', '.m4a', '.m4b', '.m4r', '.aac', '.aiff', '.aif', '.wma', '.alac', '.amr', '.caf', '.mka', '.mp2', '.ac3']);
      if (kind === 'audio' && (transcodeAudio || TRANSCODE_AUDIO_EXTS.has(ext))) {
        try {
          const cacheDir = path.join(os.tmpdir(), 'clanker-audio-cache');
          fs.mkdirSync(cacheDir, { recursive: true });
          const tag = crypto.createHash('sha1').update(`${resolved}:${stat.mtimeMs}:${stat.size}`).digest('hex').slice(0, 14);
          const wavOut = path.join(cacheDir, `${tag}.wav`);
          if (!fs.existsSync(wavOut) || fs.statSync(wavOut).size <= 44) {
            await new Promise<void>((resolve) => {
              const child = require('node:child_process').spawn('ffmpeg', ['-y', '-v', 'error', '-i', resolved, '-vn', '-ac', '2', '-ar', '44100', '-c:a', 'pcm_s16le', wavOut], { stdio: 'ignore', windowsHide: true });
              const timer = setTimeout(() => { try { child.kill(); } catch {} resolve(); }, 15000);
              child.on('error', () => { clearTimeout(timer); resolve(); });
              child.on('close', () => { clearTimeout(timer); resolve(); });
            });
          }
          if (fs.existsSync(wavOut) && fs.statSync(wavOut).size > 44) {
            servePath = wavOut;
            serveMime = 'audio/wav';
            convertedFormat = 'wav';
          }
        } catch {}
      }
      // The editor's media stack cannot open WebM/MKV and plays AAC in MP4 silently: serve a cached MP4 / scrub proxy it can play.
      let needsFfmpeg = false;
      let videoMeta = null;
      if (kind === 'video') {
        const ffmpeg = (() => { try { return this.deps.voiceCapture?.ffmpeg?.() || 'ffmpeg'; } catch { return 'ffmpeg'; } })();
        const playable = await playableVideo(resolved, stat, { ffmpeg });
        if (playable.converted) { servePath = playable.path; serveMime = 'video/mp4'; convertedFormat = playable.proxy ? 'proxy-mp4' : 'mp4'; }
        needsFfmpeg = Boolean(playable.missingFfmpeg);
        const binClip = getMediaBin(this.deps.sessionDir).get(mediaProjectKey(this.run, this.deps.workspaceDir), resolved);
        let transcript = null;
        if (binClip?.transcriptPath && fs.existsSync(binClip.transcriptPath)) {
          try { transcript = JSON.parse(fs.readFileSync(binClip.transcriptPath, 'utf8')); } catch {}
        }
        videoMeta = {
          ...(playable.proxy ? { proxy: true } : {}),
          ...(playable.probe?.fps ? { fps: playable.probe.fps } : {}),
          ...(playable.probe ? { probe: playable.probe } : {}),
          ...(transcript ? { transcript } : {}),
        };
      }
      if (ext === '.blend') {
        try {
          const glb = await blendToGlb(resolved, { limit: previewLimit });
          servePath = glb.path;
          serveMime = 'model/gltf-binary';
          convertedFormat = 'glb';
        } catch (err) {
          return reply({ error: err?.message || 'Could not convert .blend for 3D preview.', path: resolved });
        }
      }
      if (ext === '.dwg') {
        try {
          const cacheDir = path.join(os.tmpdir(), 'clanker-cad-cache');
          fs.mkdirSync(cacheDir, { recursive: true });
          const tag = crypto.createHash('sha1').update(`${resolved}:${stat.mtimeMs}:${stat.size}`).digest('hex').slice(0, 14);
          const dxfOut = path.join(cacheDir, `${tag}.dxf`);
          if (!fs.existsSync(dxfOut)) {
            await new Promise<void>((resolve) => {
              const child = require('node:child_process').spawn('dwg2dxf', ['-o', dxfOut, resolved], { stdio: 'ignore', windowsHide: true });
              const timer = setTimeout(() => { try { child.kill(); } catch {} resolve(); }, 8000);
              child.on('error', () => { clearTimeout(timer); resolve(); });
              child.on('close', () => { clearTimeout(timer); resolve(); });
            });
          }
          if (fs.existsSync(dxfOut) && fs.statSync(dxfOut).size > 32) {
            servePath = dxfOut;
            convertedFormat = 'dxf';
          }
        } catch {}
      }
      let hash = '';
      if (stat.size <= PREVIEW_MAX_BYTES) {
        try {
          const h = crypto.createHash('sha256');
          await new Promise<void>((resolve) => {
            const rs = fs.createReadStream(resolved);
            rs.on('data', (chunk) => h.update(chunk));
            rs.on('end', () => { hash = h.digest('hex').slice(0, 16); resolve(); });
            rs.on('error', () => resolve());
          });
        } catch {}
      }
      const serveStat = servePath === resolved ? stat : await fs.promises.stat(servePath).catch(() => stat);
      const uri = await this.previewUri(servePath, serveStat, kind === 'pdf');
      const revision = kind === 'pdf' ? { revision: `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` } : {};
      if (uri) {
        return reply({ uri, mime: serveMime, kind, name, size: stat.size, path: resolved, ...revision, ...(videoMeta || {}), ...(hash ? { hash } : {}), ...(convertedFormat ? { convertedFormat } : {}), ...(needsFfmpeg ? { needsFfmpeg } : {}) });
      }
      if (this.panelDisposed) return;
      if (serveStat.size > PREVIEW_MAX_BYTES) return tooLarge();
      const bytes = await fs.promises.readFile(servePath);
      if (!hash) hash = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
      return reply({ uri: `data:${serveMime};base64,${bytes.toString('base64')}`, mime: serveMime, kind, name, size: stat.size, path: resolved, hash, ...revision, ...(videoMeta || {}), ...(convertedFormat ? { convertedFormat } : {}), ...(needsFfmpeg ? { needsFfmpeg } : {}) });
    } catch (error) { reply({ error: error.message || 'Could not read the file' }); }
  }
  /** Right-click "Reveal in Dolphin / Explorer / Finder": highlights the file in the OS file manager for drag-and-drop. */
  async revealFile(file, fallbackPaths = null) {
    if (typeof file !== 'string' || !file) return;
    const resolved = await resolveFileRef(file, this.deps.workspaceDir, { fallbackRefs: fallbackPaths });
    const notify = (text, error = false) => this.panel?.webview.postMessage({ type: 'toast', text, error });
    if (!resolved) { notify(`File not found: ${file}`, true); return; }
    const uri = vscode.Uri.file(resolved);
    try {
      await vscode.commands.executeCommand('revealFileInOS', uri);
    } catch {
      try {
        const isDir = fs.statSync(resolved).isDirectory();
        await vscode.env.openExternal(vscode.Uri.file(isDir ? resolved : path.dirname(resolved)));
      } catch (error) {
        notify(`Could not reveal file: ${error.message}`, true);
      }
    }
  }
  /** Right-click on a file badge: its full path as text, or the file itself so the file manager can paste it. */
  async copyFileRef(file, mode, fallbackPaths = null) {
    if (typeof file !== 'string' || !file) return;
    const resolved = await resolveFileRef(file, this.deps.workspaceDir, { fallbackRefs: fallbackPaths });
    const notify = (text, error = false) => this.panel?.webview.postMessage({ type: 'toast', text, error });
    if (!resolved) { notify(`File not found: ${file}`, true); return; }
    try {
      if (mode === 'file') {
        await require('./lib/clipboard-image.ts').copyFileToClipboard(resolved);
        notify(`Copied file ${path.basename(resolved)}.`);
      } else {
        await vscode.env.clipboard.writeText(resolved);
        notify('Copied path.');
      }
    } catch (error) { notify(`Could not copy: ${error.message}`, true); }
  }
  scheduledPendingCount(chatId) {
    const scheduler = this.deps?.schedulerQueue;
    if (!scheduler || (!Array.isArray(scheduler.tasks) && scheduler.loaded !== false)) return 0;
    if (scheduler.loaded === false) return null;
    return scheduler.tasks.filter((task) => task.status === 'pending' && task.chatId === chatId).length;
  }
  pendingQueueCount(chatOrId) {
    const chatId = typeof chatOrId === 'string' ? chatOrId : chatOrId?.chat?.id;
    const run = typeof chatOrId === 'string' ? this.deps?.chatWindowManager?.runs.get(chatId) : chatOrId;
    const turns = run?.queue?.length || 0;
    const scheduled = chatId ? this.scheduledPendingCount(chatId) : (this.deps?.schedulerQueue?.loaded === false ? null : 0);
    return scheduled === null ? null : turns + scheduled;
  }
  /** P17-K: stored user messages keep attachment paths; the webview needs names and URIs for their pills. */
  webviewChat(chat) {
    const apiCostUsd = chatCost(chat,this.deps.getCostMeter?.()?.live?.prices);
    const page = historyPage(chat.messages);
    const scheduledPending = this.scheduledPendingCount(chat.id);
    const allStored = this.deps.chatStore?.list ? this.deps.chatStore.list() : [];
    const branchCount = chatFamilies.activeBranchCount(chatFamilies.familyMembers(allStored, chat.id));
    return { ...chat, branchCount, ...(chat.draftAttachments?.length ? { draftFiles: this.webviewFiles(chat.draftAttachments) } : {}), ...(apiCostUsd > 0 ? { apiCostUsd } : {}), ...(scheduledPending !== 0 ? { scheduledPending } : {}), ...page, messages: this.webviewMessages(page.messages) };
  }
  webviewMessages(messages) {
    return messages.map((m) => {
      const { compactContext, compactPreviousContext, ...visible } = m;
      if (visible.role === 'assistant' && visible.compact) visible.text = '';
      // Opening a chat used to ship every tool's whole output and diff (up to 93% of a long chat's page) although cards start folded.
      // A finished card gets a preview (or deferred marker for on-disk blobs and large diffs) and asks for the rest when opened (`requestToolOutput`).
      if (visible.role === 'tool' && visible.done !== false && visible.event) {
        const event = visible.event;
        const omit = [];
        const patch: AnyRecord = {};
        const lazyRef = lazyOutputRef(event);
        if (lazyRef && lazyRef.bytes > TOOL_PREVIEW_MAX) {
          // Never trigger the lazy .gz getter on chat open; cards start folded and fetch on expand.
          omit.push('output');
          patch.output = '';
          patch.outputTruncated = lazyRef.bytes;
        } else if (!lazyRef && typeof event.output === 'string' && event.output.length > TOOL_PREVIEW_MAX) {
          omit.push('output');
          patch.output = event.output.slice(0, TOOL_PREVIEW_CHARS);
          patch.outputTruncated = event.output.length;
        }
        if (typeof event.diff === 'string' && event.diff.length > TOOL_PREVIEW_MAX) {
          const { added, removed } = countDiffLines(event.diff);
          omit.push('diff');
          patch.diffTruncated = event.diff.length;
          patch.diffAdded = added;
          patch.diffRemoved = removed;
        }
        if (omit.length) visible.event = { ...cloneEventWithout(event, omit), ...patch };
      }
      return visible.role === 'user' && visible.attachments?.length ? { ...visible, files: this.webviewFiles(visible.attachments) } : visible;
    });
  }
  async saveAttachment({ name, mime, data, chatId, requestId }: AnyRecord = {}) {
    const failed = error => this.panel.webview.postMessage({ type: 'attachmentFailed', chatId, requestId, error });
    if (typeof data !== 'string') { failed('Invalid attachment data.'); return; }
    const payload = data.replace(/^data:[^,]+,/, '');
    const { ATTACHMENT_LIMIT_MIB, MAX_ATTACHMENT_BYTES } = getAttachmentsMod();
    const sizeError = `This file exceeds the ${ATTACHMENT_LIMIT_MIB} MiB upload limit.`;
    if (payload.length > 4 * Math.ceil(MAX_ATTACHMENT_BYTES / 3)) { failed(sizeError); return; }
    const run = !chatId || chatId === this.chat?.id
      ? this.run
      : (typeof this.deps.chatWindowManager.runForAsync === 'function' ? await this.deps.chatWindowManager.runForAsync(chatId) : this.deps.chatWindowManager.runFor(chatId));
    if (!run) { failed('The attachment’s chat is no longer available.'); return; }
    const filename = path.basename(String(name || 'attachment.bin')).replace(/[^a-zA-Z0-9._-]/g, '_');
    const file = path.join(run.deps.attachmentsDir, `${attachmentStamp()}_${filename}`);
    try {
      const bytes = Buffer.from(payload, 'base64');
      if (bytes.length > MAX_ATTACHMENT_BYTES) { failed(sizeError); return; }
      await fs.promises.writeFile(file, bytes);
      this.panel.webview.postMessage({ type: 'attachmentSaved', chatId: run.chat.id, requestId, attachment: this.attachmentMetadata(file, mime) });
    } catch (error) { failed(`Could not save attachment (${error.message}).`); }
  }
  async pickAttachments({ chatId }: AnyRecord = {}) {
    const run = !chatId || chatId === this.chat?.id
      ? this.run
      : (typeof this.deps.chatWindowManager.runForAsync === 'function' ? await this.deps.chatWindowManager.runForAsync(chatId) : this.deps.chatWindowManager.runFor(chatId));
    if (!run) return;
    const files = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: 'Attach', filters: { 'All files': ['*'], Images: ['png', 'apng', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'svg', 'bmp', 'ico'], Documents: ['md', 'json', 'jsonl', 'csv', 'tsv', 'yaml', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'pptx', 'pages', 'numbers', 'key', 'ts', 'js', 'txt', 'log'], 'Audio and video': ['mp3', 'wav', 'm4a', 'm4b', 'm4r', 'aac', 'ogg', 'oga', 'opus', 'flac', 'aiff', 'aif', 'wma', 'weba', 'mka', 'amr', 'caf', 'alac', 'mp2', 'ac3', 'mp4', 'webm', 'mov'] } });
    for (const uri of files || []) {
      const filename = path.basename(uri.fsPath).replace(/[^a-zA-Z0-9._-]/g, '_');
      const target = path.join(run.deps.attachmentsDir, `${attachmentStamp()}_${filename}`);
      try {
        await fs.promises.copyFile(uri.fsPath, target);
        this.panel.webview.postMessage({ type: 'attachmentSaved', chatId: run.chat.id, attachment: { ...this.attachmentMetadata(target), sourcePath: uri.fsPath, sourceUri: uri.toString() } });
      } catch (error) {
        this.panel.webview.postMessage({ type: 'attachmentFailed', chatId: run.chat.id, error: `Could not attach ${path.basename(uri.fsPath)} (${error.message}).` });
      }
    }
  }
  /** Local file URIs dropped or pasted from an OS file manager (e.g. Linux Dolphin/GTK text/uri-list): regular files attach, folders become @-mentions. */
  async attachUris({ uris, chatId, uriDropId }: AnyRecord = {}) {
    const run = !chatId || chatId === this.chat?.id
      ? this.run
      : (typeof this.deps.chatWindowManager.runForAsync === 'function' ? await this.deps.chatWindowManager.runForAsync(chatId) : this.deps.chatWindowManager.runFor(chatId));
    if (!run || !Array.isArray(uris) || !uris.length) return false;
    const { fileURLToPath } = require('node:url');
    const dirs = [];
    let saved = 0;
    for (const raw of uris) {
      if (typeof raw !== 'string' || !/^file:/i.test(raw.trim())) continue;
      let fsPath = '';
      try { fsPath = fileURLToPath(raw.trim()); } catch {
        try { const parsed = vscode.Uri.parse(raw.trim()); if (parsed.scheme === 'file') fsPath = parsed.fsPath; } catch { /* ignore */ }
      }
      if (!fsPath) continue;
      let stat;
      try { stat = await fs.promises.stat(fsPath); } catch { continue; }
      if (stat.isDirectory()) { dirs.push(vscode.Uri.file(fsPath)); continue; }
      if (!stat.isFile()) continue;
      const limit = /\.obj$/i.test(fsPath) ? LARGE_OBJ_LIMIT_MIB : getAttachmentsMod().ATTACHMENT_LIMIT_MIB;
      if (stat.size > limit * 1048576) {
        // Large video files register by reference in the project Media Bin instead of copying gigabytes into attachment storage.
        if (getMediaBinMod().VIDEO_EXT_RE.test(fsPath)) {
          const bin = getMediaBin(this.deps.sessionDir);
          const key = mediaProjectKey(run, this.deps.workspaceDir);
          const { added, clips } = await bin.add(key, [fsPath], { probe: true });
          const clip = added[0];
          if (clip && !this.panelDisposed) {
            this.panel.webview.postMessage({ type: 'mediaBinUpdated', clips, added, mediaRoot: bin.mediaRootFor(key), manifestPath: bin.manifestPath(key) });
            this.panel.webview.postMessage({ type: 'mediaBinClipAttached', chatId: run.chat.id, uriDropId, clip });
            saved++;
          }
          continue;
        }
        if (!this.panelDisposed) this.panel.webview.postMessage({ type: 'attachmentFailed', chatId: run.chat.id, uriDropId, error: `${path.basename(fsPath)} exceeds ${limit} MiB.` });
        continue;
      }
      const filename = path.basename(fsPath).replace(/[^a-zA-Z0-9._-]/g, '_');
      const target = path.join(run.deps.attachmentsDir, `${attachmentStamp()}_${filename}`);
      try {
        await fs.promises.copyFile(fsPath, target);
      } catch (error) {
        if (!this.panelDisposed) this.panel.webview.postMessage({ type: 'attachmentFailed', chatId: run.chat.id, uriDropId, error: `Could not attach ${path.basename(fsPath)} (${error.message}).` });
        continue;
      }
      const chatId = run.chat.id;
      const delivered = await this.postDropResult(chatId, dropId => this.panel.webview.postMessage({ type: 'attachmentSaved', chatId, attachment: { ...this.attachmentMetadata(target), sourcePath: fsPath, sourceUri: raw.trim() }, dropId }), chat => {
        chat.draftAttachments = [...(chat.draftAttachments || []), target];
      });
      if (delivered) saved++;
    }
    if (dirs.length && await this.postMentions(dirs, run, uriDropId)) saved += dirs.length;
    return saved === uris.length;
  }
  /** A name the user gave an attached image: the file keeps its timestamp prefix (so names never collide) and its extension. */
  renameAttachment(file, name) {
    const safe = this.safeReadableAttachmentPath(file) || this.safeAttachmentPaths([file])[0];
    if (!safe) return;
    const ext = path.extname(safe);
    const stamp = /^\d{10,}_/.exec(path.basename(safe))?.[0] || `${Date.now()}_`;
    const base = String(name || '').replace(new RegExp(`${ext.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '').replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'image';
    let target = path.join(path.dirname(safe), `${stamp}${base}${ext}`);
    for (let n = 2; fs.existsSync(target) && target !== safe; n++) target = path.join(path.dirname(safe), `${stamp}${base} ${n}${ext}`);
    try { if (target !== safe) fs.renameSync(safe, target); } catch { return; }
    if (target !== safe && fs.existsSync(sidecarPath(safe))) { try { fs.renameSync(sidecarPath(safe), sidecarPath(target)); } catch { /* the marks are lost, the picture stays */ } }
    if (this.run?.chat && target !== safe) {
      let changed = false;
      const swap = (list) => Array.isArray(list) ? list.map((p) => (p === file || p === safe ? (changed = true, target) : p)) : list;
      for (const msg of this.run.chat.messages || []) {
        if (msg.attachments?.length) msg.attachments = swap(msg.attachments);
      }
      if (this.run.chat.draftAttachments?.length) this.run.chat.draftAttachments = swap(this.run.chat.draftAttachments);
      for (const turn of this.run.queue || []) {
        if (turn.attachments?.length) turn.attachments = swap(turn.attachments);
      }
      if (changed) this.run.save?.();
    }
    this.panel.webview.postMessage({ type: 'attachmentRenamed', from: file, attachment: this.attachmentMetadata(target) });
  }
  removeAttachment(file) { const [safe] = this.safeAttachmentPaths([file]); if (safe) { fs.promises.unlink(safe).catch(() => {}); fs.promises.unlink(sidecarPath(safe)).catch(() => {}); } }
  /**
   * Image markup (ATT-04). The webview sends the flattened PNG and the vector marks; the file the user marked up is never
   * overwritten. Re-marking an already marked image starts again from its original and replaces only the flattened copy.
   * Sending no marks puts the original back.
   */
  async saveMarkup({ chatId, path: file, data, blankData, markup, source, page, cad, video }: AnyRecord = {}) {
    const run = !chatId || chatId === this.chat?.id
      ? this.run
      : (typeof this.deps.chatWindowManager.runForAsync === 'function' ? await this.deps.chatWindowManager.runForAsync(chatId) : this.deps.chatWindowManager.runFor(chatId));
    if (!run) return;
    const isSketch = source === 'sketch';
    const isChatImage = source === 'chat';
    const pageNum = Number.isInteger(Number(page)) && Number(page) >= 1 ? Math.round(Number(page)) : undefined;
    const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    if (isSketch) {
      const clean = cleanMarkup({ ...(markup || {}), sketch: true });
      if (!clean?.items.length) return;
      if (typeof data !== 'string' || data.length > 40 * 1024 * 1024) return;
      try {
        const png = Buffer.from(data.replace(/^data:[^,]+,/, ''), 'base64');
        if (!png.subarray(0, 8).equals(pngSig)) return;
        fs.mkdirSync(run.deps.attachmentsDir, { recursive: true });
        const stamp = attachmentStamp();
        const target = path.join(run.deps.attachmentsDir, `${stamp}_sketch.png`);
        let blankTarget = target;
        if (typeof blankData === 'string' && blankData.length <= 40 * 1024 * 1024) {
          const blankPng = Buffer.from(blankData.replace(/^data:[^,]+,/, ''), 'base64');
          if (blankPng.subarray(0, 8).equals(pngSig)) {
            blankTarget = path.join(run.deps.attachmentsDir, `${stamp}_sketch-canvas.png`);
            fs.writeFileSync(blankTarget, blankPng);
          }
        }
        fs.writeFileSync(target, png);
        writeMarkup(target, blankTarget, clean);
        this.panel.webview.postMessage({ type: 'attachmentSaved', chatId: run.chat.id, attachment: this.attachmentMetadata(target) });
      } catch (error) { vscode.window.showErrorMessage(`Clanker Controller: could not save the sketch (${error.message}).`); }
      return;
    }
    let safe = null;
    if (isChatImage) {
      safe = typeof file === 'string' && file ? await resolveFileRef(file, run.deps.workspaceDir || this.deps.workspaceDir) : null;
      if (!safe || !fs.existsSync(safe)) return;
    } else {
      [safe] = safeAttachmentPaths(run.deps, [file]);
      if (!safe) return;
    }
    const previous = isChatImage ? null : readMarkup(safe);
    const original = previous && fs.existsSync(previous.original) ? previous.original : safe;
    const clean = cleanMarkup({ ...(markup || {}), ...(previous?.sketch ? { sketch: true } : {}), ...(pageNum ? { page: pageNum } : {}), ...(cad ? { cad } : {}), ...(video ? { video } : {}) });
    if (!clean) return;
    const post = (attachment) => this.panel.webview.postMessage(
      isChatImage || Boolean(cad) || Boolean(video)
        ? { type: 'attachmentSaved', chatId: run.chat.id, attachment }
        : { type: 'attachmentMarkedUp', chatId: run.chat.id, from: file, attachment },
    );
    try {
      if (!clean?.items.length && !clean?.cad && !clean?.video) { if (!isChatImage) post(this.attachmentMetadata(original)); return; }
      if (typeof data !== 'string' || data.length > 40 * 1024 * 1024) return;
      fs.mkdirSync(run.deps.attachmentsDir, { recursive: true });
      const base = cleanAttachmentName(path.basename(original)).replace(/\.[^.]+$/, '').replace(/-(?:p\d+-|cad-|frame-)?(?:markup|edited|canvas)$/, '').replace(/[^a-zA-Z0-9._-]/g, '_') || 'image';
      const suffix = clean.sketch ? '' : clean.cad ? '-cad-edited' : clean.video ? '-frame-edited' : isChatImage ? `${pageNum ? `-p${pageNum}` : ''}-edited` : '-markup';
      const target = path.join(run.deps.attachmentsDir, `${attachmentStamp()}_${base}${suffix}.png`);
      const png = Buffer.from(data.replace(/^data:[^,]+,/, ''), 'base64');
      if (!png.subarray(0, 8).equals(pngSig)) return;
      fs.writeFileSync(target, png);
      writeMarkup(target, original, clean);
      if (clean.video) run.lastVideoFramePath = target;
      post(this.attachmentMetadata(target));
    } catch (error) { vscode.window.showErrorMessage(`Clanker Controller: could not save the markup (${error.message}).`); }
  }
  async savePdfReview({ chatId, path: file, review, requestId, revision }: AnyRecord = {}) {
    const reply = (error?: string) => this.panel.webview.postMessage({ type: 'pdfReviewSaved', requestId, error });
    const run = !chatId || chatId === this.chat?.id
      ? this.run
      : (typeof this.deps.chatWindowManager.runForAsync === 'function' ? await this.deps.chatWindowManager.runForAsync(chatId) : this.deps.chatWindowManager.runFor(chatId));
    let target, created = false;
    try {
      if (!run || typeof file !== 'string' || !file) throw new Error('The review source is unavailable.');
      const original = this.safeReadableAttachmentPath(file) || await resolveFileRef(file, run.deps.workspaceDir || this.deps.workspaceDir);
      if (!original) throw new Error('The review source could not be found.');
      const ext = path.extname(original).toLowerCase();
      const stat = await fs.promises.stat(original);
      const maxAttachmentBytes = getAttachmentsMod().MAX_ATTACHMENT_BYTES;
      if (!stat.isFile() || stat.size > maxAttachmentBytes) throw new Error('The source exceeds the attachment size limit.');
      const stamp = (value) => `${value.size}:${value.mtimeMs}:${value.ctimeMs}`;
      const sourceRevision = stamp(stat);
      if (revision && revision !== sourceRevision) throw new Error('The source changed. Reopen its preview before reviewing.');
      const marks = cleanReview(review);
      if (!marks.length) throw new Error('Add a highlight, strike-through or comment first.');
      const cached = this.reviewLayout;
      const bytes = ext === '.pdf' ? await fs.promises.readFile(original)
        : cached?.file === original && cached.revision === sourceRevision ? cached.pdf
          : await officePdf(original, PREVIEW_MAX_BYTES, TEXT_PREVIEW_EXT.test(ext));
      if (sourceRevision !== stamp(await fs.promises.stat(original))) throw new Error('The source changed while saving. Reopen its preview.');
      const result = await annotatePdf(bytes, marks);
      if (result.length > maxAttachmentBytes) throw new Error('The annotated PDF exceeds the attachment size limit.');
      await fs.promises.mkdir(run.deps.attachmentsDir, { recursive: true });
      const name = cleanAttachmentName(path.parse(original).name);
      target = path.join(run.deps.attachmentsDir, `${attachmentStamp()}_${name}-review.pdf`);
      const handle = await fs.promises.open(target, 'wx');
      created = true;
      try { await handle.writeFile(result); }
      finally { await handle.close(); }
      const previous = ext === '.pdf' ? readMarkup(original) : null;
      writeMarkup(target, previous?.review ? previous.original : original, { width: 1, height: 1, items: [], review: [...marks, ...(previous?.review || [])] });
      this.panel.webview.postMessage({ type: 'attachmentSaved', chatId: run.chat.id, attachment: this.attachmentMetadata(target) });
      reply();
    } catch (error) {
      if (created) {
        await fs.promises.unlink(target).catch(() => {});
        await fs.promises.unlink(sidecarPath(target)).catch(() => {});
      }
      reply(error.message || 'Could not save the annotated PDF.');
    }
  }
  safeReadableAttachmentPath(file) {
    if (typeof file !== 'string' || !file) return null;
    for (const attachmentsDir of [this.run?.deps?.attachmentsDir, this.deps.attachmentsDir, this.deps.schedulerQueue?.stagingDir].filter(Boolean)) {
      const [safe] = safeAttachmentPaths({ attachmentsDir }, [file]);
      if (safe) return safe;
    }
    return null;
  }
  async downloadAttachment(file, name, dataUrl = '') {
    let rawBytes = null;
    if (typeof dataUrl === 'string' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(dataUrl)) {
      const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      if (b64.length <= 4 * Math.ceil(getAttachmentsMod().MAX_ATTACHMENT_BYTES / 3)) rawBytes = Buffer.from(b64, 'base64');
    }
    let safe = rawBytes ? null : this.safeReadableAttachmentPath(file);
    if (!rawBytes && !safe && typeof file === 'string' && file) {
      const wsDir = this.run?.deps?.workspaceDir || this.deps.workspaceDir;
      const resolved = await resolveFileRef(file, wsDir);
      if (resolved && fs.existsSync(resolved)) {
        let realFile = resolved;
        try { realFile = fs.realpathSync(resolved); } catch {}
        let allowed = Boolean(this._previewedFiles?.has(resolved) || this._previewedFiles?.has(realFile));
        if (!allowed && wsDir) {
          try {
            const realWs = fs.realpathSync(wsDir);
            const rel = path.relative(realWs, realFile);
            if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) allowed = true;
          } catch {}
        }
        if (allowed) safe = realFile;
      }
    }
    if (!rawBytes && (!safe || !fs.existsSync(safe))) {
      this.panel?.webview.postMessage({ type: 'notice', text: 'Could not download file: file not found.' });
      return null;
    }
    const cleanName = cleanAttachmentName(name || (safe ? path.basename(safe) : 'image.png')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    const downloadsDir = path.join(os.homedir(), 'Downloads');
    const baseDir = this.lastDownloadDir && fs.existsSync(this.lastDownloadDir)
      ? this.lastDownloadDir
      : (fs.existsSync(downloadsDir) ? downloadsDir : os.homedir());
    const ext = path.extname(cleanName).replace(/^\./, '').toLowerCase();
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(baseDir, cleanName)),
      saveLabel: 'Download',
      ...(ext ? { filters: { [`${ext.toUpperCase()} files`]: [ext], 'All files': ['*'] } } : {}),
    });
    if (!target?.fsPath) return null;
    try {
      this.lastDownloadDir = path.dirname(target.fsPath);
      if (rawBytes) await fs.promises.writeFile(target.fsPath, rawBytes);
      else await fs.promises.copyFile(safe, target.fsPath);
      this.panel?.webview.postMessage({ type: 'attachmentDownloaded', name: path.basename(target.fsPath), path: target.fsPath });
      return target.fsPath;
    } catch (error) {
      vscode.window.showErrorMessage?.(`Clanker Controller: could not save file (${error.message}).`);
      return null;
    }
  }
  async copyAttachment(file, { silent = false } = {}) {
    const safe = this.safeReadableAttachmentPath(file);
    if (!safe) {
      if (!silent) this.panel?.webview.postMessage({ type: 'attachmentCopied', ok: false, error: 'Image file not found.' });
      return false;
    }
    try {
      if (this.deps.copyImageToClipboard) {
        await this.deps.copyImageToClipboard(safe);
      } else {
        await require('./lib/clipboard-image.ts').copyImageToClipboard(safe);
      }
      if (!silent) this.panel?.webview.postMessage({ type: 'attachmentCopied', ok: true, name: cleanAttachmentName(safe) });
      return true;
    } catch (error) {
      if (!silent) this.panel?.webview.postMessage({ type: 'attachmentCopied', ok: false, error: error.message });
      return false;
    }
  }

  // P16-L: every failure path ends in micState 'idle' plus a readable toast,
  // so the mic button can never stay locked in "processing".
  voiceError(error) {
    const devices = error?.devices?.length ? ` Available devices: ${error.devices.map((name) => `"${name}"`).join(', ')}.` : '';
    const message = error?.code === 'AUDIO_CAPTURE_FAILED'
      ? `\u26A0\uFE0F Audio Capture Failed: ${error.message}.${devices}`
      : `\u26A0\uFE0F Voice input failed: ${error?.message || error}`;
    this.postMic({ state: 'idle' });
    this.panel.webview.postMessage({ type: 'voiceError', message });
  }

  /** Only the dictation target shows the shared microphone's state; the other windows are told `idle` (see ChatWindowManager.broadcastMic). */
  postMic(message) { this.deps.chatWindowManager.broadcastMic(this, message); }

  /** Save only the correction the user accepted; never report a failed write as learned. */
  async learnVoiceCorrections(original, edited, term, requestId, source = '') {
    const match = learnedCorrections(original, edited, String(source || '')).find((item) => item.term === term);
    if (!match) return;
    try {
      voiceDictionary.addTerm(voicePaths(), term, { replaceSpelling: true, source: 'learned', projectId: this.chat.projectId || '', alias: match.misheard || '' }); // a correction belongs to the project it was made in
      this.panel.webview.postMessage({ type: 'voiceTermsLearned', terms: [term], requestId });
    } catch (error) {
      this.panel.webview.postMessage({ type: 'voiceDictionaryError', term, requestId, message: `Could not save to voice dictionary: ${error.message}` });
    }
  }

  /** Esc while listening: stop the capture and throw the recording away, no transcription. */
  async handleMicCancel() {
    const capture = this.deps.voiceCapture;
    if (!capture.isRecording()) return;
    capture.onVolume = null;
    this.postMic({ state: 'idle' });
    const dir = capture.dir;
    capture.pipeline?.cancel();
    capture.pipeline = null;
    try { await capture.stop(); } catch { /* nothing recorded */ }
    fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}); // Esc is a deliberate discard: the only recording that is not kept
  }

  /** `hold`: started by the hold-to-talk hotkey, so it ends when the keys are released, not on a pause in speech. */
  async handleMicToggle({ hold = false } = {}) {
    const capture = this.deps.voiceCapture;
    const cue = vscode.workspace.getConfiguration('aiChatPanel').get('voiceSounds', true); // the window plays a short tone when recording starts and when it ends
    if (capture.starting) return; // double click while ffmpeg is still opening the device
    if (!capture.isRecording()) {
      await this.deps.chatWindowManager?.launcherDeps?.stopMicTest?.({ reason: 'dictation' });
      this.postMic({ state: 'starting' });
      // Live levels go to the window that owns the recording only (ChatWindowManager.broadcastMicVolume).
      const manager = this.deps.chatWindowManager;
      capture.onVolume = (volume) => manager.broadcastMicVolume(volume);
      let dir = null;
      capture.pipeline?.cancel();
      capture.pipeline = null;
      try {
        capture.owner = this; // the window the hotkey ends this recording in; ChatWindowManager.setActive moves it
        dir = voiceArchive.newRecordingDir(this.deps.voiceDir); // audio goes straight to disk here, in parts, and stays 7 days
        await capture.start({ pauseMedia: vscode.workspace.getConfiguration('aiChatPanel').get('voicePauseMedia', true), dir });
      } catch (error) {
        if (dir) fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
        capture.onVolume = null;
        this.voiceError(error);
        return;
      }
      manager.broadcastMic(capture.owner, { state: 'recording', device: capture.device, hold, cue }); // the target may have changed while the microphone opened
      // From here on every finished 5-minute part is transcribed and cleaned while you keep talking. A short prompt never gets that far.
      // Loading the speech modules and the dictionary takes the extension host's thread for a moment, which stalled the first
      // meter frames. Nothing needs the pipeline for minutes (a part is 5 minutes long), so it waits until the start has settled;
      // a recording that ends sooner builds its pipeline in dictateFromFolder.
      setTimeout(() => {
        if (capture.dir !== dir || !capture.isRecording()) return;
        this.createDictationPipeline(dir).then((pipeline) => {
          if (capture.dir === dir && capture.isRecording()) { capture.pipeline = pipeline; pipeline.start(); }
        }).catch(() => { /* the end-of-recording pass does all the work instead */ });
      }, 3000);
      return;
    }

    capture.onVolume = null;
    this.postMic({ state: 'processing', cue });
    const dir = capture.dir;
    const pipeline = capture.pipeline;
    capture.pipeline = null;
    try {
      await capture.stop();
    } catch (error) {
      pipeline?.cancel();
      fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}); // nothing was recorded, so there is nothing to keep
      this.voiceError(error);
      return;
    }
    await this.dictateFromFolder(dir, pipeline);
  }

  /** Speech to text and cleanup for one recording folder, as a job that can run during the recording (lib/voice-archive.js). */
  async createDictationPipeline(dir, { bypassTrim = false } = {}) {
    const [, { transcribeAudio, cleanDictationPart, cleanDictationWithTitle, splitTranscript }] = await loadVoiceRouterModules();
    const cfg = vscode.workspace.getConfiguration('aiChatPanel');
    const rawProvider = String(cfg.get('voiceProvider', 'groq') || 'groq').toLowerCase();
    const provider = ['groq', 'cloudflare', 'custom', 'local'].includes(rawProvider) ? rawProvider : 'groq';
    const groqModel = cfg.get<string>('voiceGroqModel', 'whisper-large-v3-turbo') === 'whisper-large-v3'
      ? 'whisper-large-v3'
      : 'whisper-large-v3-turbo';
    const localModel = cfg.get('voiceLocalModel', getLocalSttMod().DEFAULT_LOCAL_MODEL);
    const ffmpeg = this.deps.voiceCapture.ffmpeg();
    const projectName = this.deps.projects?.get(this.chat.projectId)?.name || voiceProjectName(this.chat.projectId);
    const baseTerms = await voiceVocabulary(this.chat.projectId, projectName);
    const terms = voiceDictionary.seedEntityTerms(baseTerms, {
      models: getAvailableModels(),
      contacts: contactsStore.list(contactsFile(this.deps.sessionDir)),
    });
    const vocabularyPrompt = voiceDictionary.whisperPrompt(terms, { projectName });
    const dictionaryTerms = terms.slice(0, voiceDictionary.LIMITS.cleanupTerms);
    const aliases = voiceDictionary.learnedAliases(voicePaths(), this.chat.projectId || '');
    const textProviders = await this.deps.routing?.connected();
    const customReady = Boolean(String(cfg.get('customProviderBaseUrl', '') || '').trim());
    const canClean = textProviders?.local || textProviders?.groq || textProviders?.cloudflare || customReady || groqAccount?.snapshot?.().source;
    const rawTranscribe = provider === 'local'
      ? (file, signal) => this.deps.localStt.transcribe(file, { signal, modelId: localModel, vocabularyPrompt, ffmpeg })
      : (file, signal) => transcribeAudio(file, { signal, vocabularyPrompt, provider, model: groqModel });
    const transcribe = bypassTrim ? rawTranscribe : voiceArchive.withSilenceTrim(rawTranscribe, {
      ffmpeg, format: provider === 'local' ? 'wav' : 'flac', tailOnly: true, minBytes: 12000,
      detectSpeechEnd: (file, signal) => this.deps.localStt?.speechEnd(file, signal),
    });
    const clean = (provider === 'local' && !canClean)
      ? async (text) => text
      : (text, { number, multi }, signal) => {
        const customPrompt = formattingPromptConfig().text;
        const context: AnyRecord = { signal, projectName, aliases, dictionaryTerms, ...(customPrompt ? { customPrompt } : {}), ...(multi ? { number } : {}) };
        if (formattingLogEnabled()) context.recordCleanup = entry => recordFormatting(this.deps.sessionDir, entry);
        return !multi && cfg.get('promptTitlePilot', false) ? cleanDictationWithTitle(text, context) : cleanDictationPart(text, context);
      };
    return new voiceArchive.DictationPipeline(dir, {
      transcribe,
      clean,
      split: splitTranscript,
    });
  }

  /**
   * Finishes a recording folder: the pipeline (started during the recording, or made now for "Recover Voice Recording")
   * transcribes what is left, cleans the text and puts it in the composer. Each ~5-minute part is saved as it comes back,
   * so a failure midway loses nothing.
   */
  async dictateFromFolder(dir: string, pipeline: any = null, options?: AnyRecord) {
    try {
      pipeline ||= await this.createDictationPipeline(dir, options);
      const result = await pipeline.finish();
      const rawTranscript = result.text;
      if (result.total && result.failed.length === result.total) throw new Error(`Transcription failed: ${result.lastError}`);
      if (!rawTranscript.trim()) {
        voiceArchive.updateMeta(dir, { status: 'empty' });
        throw new Error('No speech detected. Try recording again.');
      }
      const output = { cleanedPrompt: result.cleaned, promptTitle: cleanPromptTitle(result.title) };
      const cleanupFailed = result.cleanFailed > 0;
      const warnings = [];
      if (result.failed.length) warnings.push(`${result.failed.length} of ${result.total} parts could not be transcribed (marked in the text; ${result.lastError}). The audio stays in ${dir} for 7 days; "Clanker Controller: Recover Voice Recording" tries again.`);
      if (cleanupFailed) warnings.push(`${result.cleanFailed === result.chunks ? 'Voice cleanup failed' : `${result.cleanFailed} of ${result.chunks} sections could not be cleaned`}; ${result.cleanFailed === result.chunks ? 'your unformatted transcript is' : 'those sections are unformatted'} ready to edit. ${result.lastCleanError}`);
      voiceArchive.finishRecording(dir, { cleaned: output.cleanedPrompt, raw: rawTranscript, partial: result.failed.length > 0, cleanupFailed });

      // Dictation produces a draft only. The current router selects a model when the user sends.
      this.postMic({ state: 'idle' });
      this.panel.webview.postMessage({ type: 'voiceResult', output, rawTranscript, warning: warnings.join(' ') || undefined, autoSend: false });
    } catch (error) {
      this.voiceError(new Error(`${error.message} Your recording is kept in ${dir} for 7 days ("Clanker Controller: Recover Voice Recording" retries).`));
    }
  }

  /** The composer's Polish button: the typed draft goes through the dictation cleanup (written mode) and comes back as text to review. */
  async polishPrompt({ text, requestId }) {
    const fail = (message) => this.panel.webview.postMessage({ type: 'polishResult', requestId, error: message });
    const draft = String(text || '').trim();
    if (!draft) return fail('Write something first, then polish it.');
    if (draft.length > POLISH_MAX_CHARS) return fail(`That draft is too long to polish (${draft.length.toLocaleString('en')} of ${POLISH_MAX_CHARS.toLocaleString('en')} characters).`);
    try {
      const [, { cleanDictation, cleanDictationWithTitle }] = await loadVoiceRouterModules();
      const projectName = this.deps.projects?.get(this.chat.projectId)?.name || voiceProjectName(this.chat.projectId);
      const terms = (await voiceVocabulary(this.chat.projectId, projectName)).slice(0, voiceDictionary.LIMITS.cleanupTerms);
      const aliases = voiceDictionary.learnedAliases(voicePaths(), this.chat.projectId || '');
      const customPrompt = formattingPromptConfig().text;
      const context: AnyRecord = { projectName, aliases, dictionaryTerms: terms, written: true, ...(customPrompt ? { customPrompt } : {}) };
      if (formattingLogEnabled()) context.recordCleanup = entry => recordFormatting(this.deps.sessionDir, entry);
      const result = vscode.workspace.getConfiguration('aiChatPanel').get('promptTitlePilot', false)
        ? await cleanDictationWithTitle(draft, context)
        : { cleanedText: await cleanDictation(draft, context) };
      this.panel.webview.postMessage({ type: 'polishResult', requestId, text: result.cleanedText, promptTitle: cleanPromptTitle(result.title) });
    } catch (error) {
      fail(`Could not polish the prompt: ${error.message}`);
    }
  }

  async nameQueuedPrompt({ chatId, id, scheduled, action, text, label }) {
    if (!['rename', 'generate', 'reset'].includes(action) || typeof text !== 'string') return;
    const run = this.deps.chatWindowManager.runFor(chatId);
    if (!run) return;
    const scheduler = this.deps.schedulerQueue;
    const read = () => scheduled
      ? scheduler.getQueue().then(tasks => tasks.find(task => task.id === id && task.chatId === chatId && task.status === 'pending'))
      : run.queue.find(turn => turn.id === id && turn.queued);
    try {
      const current = await read();
      if (!current || current.editing || (scheduled ? current.prompt : current.text) !== text) return;
      const previous = current.promptTitle;
      let title;
      if (action === 'rename') {
        const input = await vscode.window.showInputBox({ title: 'Rename queued prompt', prompt: 'Leave blank to use the automatic label', value: previous || cleanPromptTitle(label) || '', validateInput: value => value.length > 80 ? 'Use 80 characters or fewer.' : undefined });
        if (input === undefined) return;
        title = cleanPromptTitle(input);
      }
      if (action === 'generate') {
        const config = run.deps.routing?.getConfig();
        const project = run.chat.projectId || run.deps.workspaceDir;
        const aliases = [run.deps.workspaceDir, run.deps.projects?.get(run.chat.projectId)?.name];
        if (config && require('./lib/routing.ts').privateProject({ project, project_aliases: aliases }, config)) {
          throw new Error('Cloud routing is disabled for this project.');
        }
        const [, { generateTopicTitle }] = await loadVoiceRouterModules();
        title = cleanPromptTitle(await generateTopicTitle(promptTextForTitle(text)));
        if (!title) throw new Error('The provider returned no title.');
      }
      const apply = entry => {
        if (!entry || entry.editing || entry.promptTitle !== previous || (scheduled ? entry.prompt : entry.text) !== text || (scheduled && entry.status !== 'pending')) return false;
        entry.promptTitle = title;
        delete entry.promptTitleStale;
        return true;
      };
      if (scheduled) {
        await scheduler.update(id, apply);
        this.deps.notifySchedulerQueue?.();
      } else if (apply(run.queue.find(turn => turn.id === id && turn.queued))) {
        if (!title) {
          run.promptTitleAttempted ||= new Set();
          run.promptTitleAttempted.add(`${id}:${text}`);
        }
        run.queueChanged();
      }
    } catch (error) {
      this.panel.webview.postMessage({ type: 'notice', text: `Could not update the prompt title: ${error.message}` });
    }
  }

  /** Manual multi-select preview: validates compatibility and builds a lossless numbered-checklist preview. */
  previewQueueCombine({ chatId, ids = [], requestId }) {
    const run = this.deps.chatWindowManager.runFor(chatId || this.chat.id);
    if (!run) return this.panel.webview.postMessage({ type: 'queueCompressPreview', requestId, error: 'Chat queue is not available.' });
    const queued = run.queue.filter((t) => t.queued);
    const idSet = new Set((ids || []).map(String));
    const selected = queued.filter((t) => idSet.has(t.id));
    if (selected.length !== idSet.size) return this.panel.webview.postMessage({ type: 'queueCompressPreview', requestId, error: 'One or more prompts already started or were removed. Select the prompts again.' });
    const check = queueCompress.checkCombineCompatibility(selected, queued);
    if (!check.ok) return this.panel.webview.postMessage({ type: 'queueCompressPreview', requestId, error: check.reason });
    const built = queueCompress.buildCombinedPrompt(selected);
    const indices = selected.map((t) => queued.indexOf(t));
    this.panel.webview.postMessage({
      type: 'queueCompressPreview',
      requestId,
      mode: 'manual',
      provider: 'local',
      beforeCount: queued.length,
      afterCount: queued.length - selected.length + 1,
      queue: queued.map((turn, index) => ({ id: turn.id, text: turn.text, index })),
      groups: [{
        title: `${selected.length} selected prompts`,
        indices,
        sourceIds: selected.map((t) => t.id),
        modelId: selected[0].modelId,
        text: built.text,
        attachments: built.attachments,
        sources: built.sources,
        reason: 'Manual selection',
        warnings: check.warnings,
      }],
      skipped: [],
      note: '',
    });
  }

  /** Groups a stable queue snapshot while the queue is paused. */
  async suggestQueueGroups({ chatId, requestId, allowCrossOrder = false }) {
    const run = this.deps.chatWindowManager.runFor(chatId || this.chat.id);
    if (!run) return this.panel.webview.postMessage({ type: 'queueCompressPreview', requestId, error: 'Chat queue is not available.' });
    const queued = run.queue.filter(turn => turn.queued);
    if (queued.length < 2) return this.panel.webview.postMessage({ type: 'queueCompressPreview', requestId, error: 'Queue at least 2 prompts to group.' });
    if (!run.queuePaused) return this.panel.webview.postMessage({ type: 'queueCompressPreview', requestId, error: 'Pause the queue before grouping.' });
    const revision = run.queueBatchRevision();
    const byId = new Map(queued.map(turn => [turn.id, turn]));
    const ranked = run.queueOrder.flatMap(key => {
      if (key.startsWith('scheduled:')) return [{ id: key, scheduled: true }];
      const turn = byId.get(key.slice(5));
      byId.delete(key.slice(5));
      return turn ? [turn] : [];
    });
    const ordered = [...ranked, ...byId.values()];
    this.queueCompressAbort?.abort();
    const ac = new AbortController();
    this.queueCompressAbort = ac;
    try {
      const projectName = this.deps.projects?.get(run.chat.projectId)?.name || '';
      const result = await queueCompress.suggestGroups(ordered, {
        router: this.deps.routing?.router || null,
        routingConfig: this.deps.routing?.getConfig?.() || {},
        projectName,
        projectId: run.chat.projectId,
        workspaceDir: run.deps?.workspaceDir || this.deps.workspaceDir || '',
        allowCrossOrder: Boolean(allowCrossOrder),
        signal: ac.signal,
      });
      if (ac.signal.aborted || this.panelDisposed || run.chat.id !== this.chat?.id) return;
      if (!run.queuePaused || run.queueBatchRevision() !== revision) {
        this.panel.webview.postMessage({ type: 'queueCompressPreview', requestId, error: 'The queue changed while grouping. Try again with the current prompts.' });
        return;
      }
      this.queueGroupPreview = { requestId, chatId: run.chat.id, revision };
      this.panel.webview.postMessage({
        type: 'queueCompressPreview',
        requestId,
        mode: 'auto',
        provider: result.provider,
        beforeCount: queued.length,
        afterCount: queued.length - result.groups.reduce((saved, group) => saved + group.sourceIds.length - 1, 0),
        queue: ordered.flatMap((turn, index) => turn.scheduled ? [] : [{ id: turn.id, text: turn.text, index }]),
        groups: result.groups,
        skipped: result.skipped,
        note: result.note || '',
      });
    } catch (error) {
      if (!ac.signal.aborted) {
        this.panel.webview.postMessage({ type: 'queueCompressPreview', requestId, error: error.message || 'Could not group prompts.' });
      }
    } finally {
      if (this.queueCompressAbort === ac) this.queueCompressAbort = null;
    }
  }

  /** Opt-in wording tighten pass inside the Preview modal. */
  async tightenQueueBundle({ chatId, requestId, groupIndex, sourceIds = [], text = '' }) {
    const run = this.deps.chatWindowManager.runFor(chatId || this.chat.id);
    if (!run) return this.panel.webview.postMessage({ type: 'queueTightenResult', requestId, groupIndex, error: 'Chat queue is not available.' });
    const sources = run.queue.filter((t) => t.queued && sourceIds.includes(t.id));
    try {
      const projectName = this.deps.projects?.get(run.chat.projectId)?.name || '';
      const tightened = await queueCompress.tightenCombinedPrompt(sources, text, {
        router: this.deps.routing?.router || null,
        routingConfig: this.deps.routing?.getConfig?.() || {},
        projectName,
        workspaceDir: run.deps?.workspaceDir || this.deps.workspaceDir || '',
      });
      this.panel.webview.postMessage({ type: 'queueTightenResult', requestId, groupIndex, text: tightened.text, provider: tightened.provider });
    } catch (error) {
      this.panel.webview.postMessage({ type: 'queueTightenResult', requestId, groupIndex, error: error.message || 'Could not tighten prompt.' });
    }
  }

  applyQueueCombine({ chatId, groups = [], by = 'manual', requestId }) {
    const run = this.deps.chatWindowManager.runFor(chatId || this.chat.id);
    if (!run) return this.panel.webview.postMessage({ type: 'queueCombineApplied', requestId, ok: false, error: 'Chat queue is not available.' });
    if (by === 'auto' && (this.queueGroupPreview?.requestId !== requestId || this.queueGroupPreview.chatId !== run.chat.id
      || !run.queuePaused || this.queueGroupPreview.revision !== run.queueBatchRevision())) {
      return this.panel.webview.postMessage({ type: 'queueCombineApplied', requestId, ok: false, error: 'The queue changed after this preview. Close it and group the current prompts again.' });
    }
    const res = run.replaceQueuedTurns({ groups, by });
    if (res.ok && by === 'auto') this.queueGroupPreview = null;
    this.panel.webview.postMessage({ type: 'queueCombineApplied', requestId, ...res });
  }

  splitCombinedTurn({ chatId, id }) {
    const run = this.deps.chatWindowManager.runFor(chatId || this.chat.id);
    if (!run) return;
    const res = run.splitCombinedTurn(id);
    if (!res.ok && res.error) this.panel.webview.postMessage({ type: 'notice', text: res.error });
  }

  restoreQueuedBatch({ chatId, beforeTurns, beforeOrder, afterIds, afterRevision }) {
    const run = this.deps.chatWindowManager.runFor(chatId || this.chat.id);
    if (!run) return;
    const res = run.restoreQueuedBatch({ beforeTurns, beforeOrder, afterIds, afterRevision });
    this.panel.webview.postMessage({ type: 'queueBatchRestored', chatId: run.chat.id, ...res });
  }

  requeueCombinedItems({ chatId, sources = [] }) {
    const run = this.deps.chatWindowManager.runFor(chatId || this.chat.id);
    if (!run) return;
    const count = run.requeueCombinedSources(sources);
    if (count) this.panel.webview.postMessage({ type: 'notice', text: `Re-queued ${count} unfinished prompt${count === 1 ? '' : 's'}.` });
  }

  async pushQuotas({ quotas = null, force = false } = {}) {
    if (this.panelDisposed || (!force && (this.panel.visible === false || !this.webviewReady))) return;
    if (!quotas && force) {
      const warm = cachedQuotas?.(60_000);
      if (warm) {
        this.lastQuotasJson = JSON.stringify(warm);
        this.panel.webview.postMessage({ type: 'quotas', quotas: warm });
        if (cachedQuotas?.(QUOTA_POLL_MS)) return;
      }
    }
    let next = quotas;
    if (!next) {
      try { next = await readQuotas(); } catch { return; }
    }
    if (this.panelDisposed) return;
    const json = JSON.stringify(next);
    if (!force && json === this.lastQuotasJson) return;
    this.lastQuotasJson = json;
    this.panel.webview.postMessage({ type: 'quotas', quotas: next });
  }

  /** Sidebar recovery refresh: re-renders open chats, re-reads usage/quotas, history, queues, theme, and CLI state. */
  async refreshSidebar() {
    try { refreshBinaries(); } catch {}
    try { refreshQuotas(); } catch {}
    const hosts = [...(this.deps.chatWindowManager?.hosts || [this])];
    const quotas = await readQuotas().catch(() => null);
    const meter = this.deps.getCostMeter?.();
    const theme = this.deps.getEditorTheme?.() || null;
    for (const host of hosts) {
      if (host.panelDisposed) continue;
      host.replay();
      host.postHistory();
      void host.pushQuotas({ quotas, force: true });
      void host.pushRoutingMode();
      void host.pushSchedulerQueue();
      host.panel.webview.postMessage({ type: 'editorTheme', theme });
      host.pushEditorFileIcons();
      if (meter) host.panel.webview.postMessage(meter.message());
    }
    void this.deps.cliAccounts?.check?.();
    if (this.deps.cliHub && !this.deps.cliHub.modelsBusy) void this.deps.cliHub.refreshModels?.();
    void this.deps.cliHub?.refreshInstalled?.();
    if (!this.panelDisposed) this.panel.webview.postMessage({ type: 'sidebarRefreshed' });
  }

  selectModel(modelId) {
    const option = modelOption(modelId);
    if (!option && modelId !== 'auto') return;
    this.activeModelId = modelId;
    this.activeAgent = option ? option.agent : 'auto';
  }

  /** Select an agent from outside the picker: keeps the current model if it already runs on that agent. */
  setActiveAgent(agentId) {
    const current = modelOption(this.activeModelId);
    const modelId = agentId === 'auto' ? 'auto' : current?.agent === agentId ? current.id : defaultModel(agentId)?.id;
    if (!modelId) return;
    this.selectModel(modelId);
    this.panel.webview.postMessage({ type: 'setActive', modelId });
  }

  /** External dispatch entry point for aiChatPanel.injectPrompt / other extensions. */
  revealAndInject(agentId, prompt, submit, modelId = null) {
    this.panel.reveal(vscode.ViewColumn.Beside, true);
    if (submit) {
      void this.startTurn({ text: prompt, modelId, agentId: agentId || this.activeAgent });
    } else {
      if (modelId) { this.selectModel(modelId); this.panel.webview.postMessage({ type: 'setActive', modelId }); }
      else if (agentId) this.setActiveAgent(agentId);
      this.panel.webview.postMessage({ type: 'prefillPrompt', text: prompt });
    }
  }

  renderHtml(webview, run = this.run) {
    const initialQueueLoading = this.pendingQueueCount(run);
    const mediaScript = (name) => resolveMediaScriptUri(name, webview, vscode.Uri, this.extensionUri);
    const mediaAsset = (name) => webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', name));
    const composerFeaturesUri = mediaScript('composer-features.js');
    const composerMentionsUri = mediaScript('composer-mentions.js');
    const typingAssistUri = mediaScript('typing-assist.js');
    const webviewBundle = resolveWebviewBundle();
    const webviewUiUri = webviewBundle
      ? webview.asWebviewUri(webviewBundle.packaged
        ? vscode.Uri.joinPath(this.extensionUri, 'media', path.basename(webviewBundle.file))
        : vscode.Uri.file(webviewBundle.file))
      : null;
    const scriptUri = mediaScript('main.js');
    const errorReportUri = mediaScript('error-report.js');
    const logViewerUri = mediaScript('log-viewer.js');
    const attachmentPreviewUri = mediaScript('attachment-preview.js');
    const attachmentDocsStyleUri = mediaAsset('attachment-docs.css');
    const glassUiStyleUri = mediaAsset('glass-ui.css');
    const chatFindUri = mediaScript('chat-find.js');
    const officeParsersUri = mediaScript('office-parsers.js');
    const attachmentDocsUri = mediaScript('attachment-docs.js');
    const cadParsersUri = mediaScript('cad-parsers.js');
    const cadViewerUri = mediaScript('cad-viewer.js');
    const cadImportWorkerUri = mediaScript('cad-import-worker.js');
    const mediaRootUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media'));
    const attachmentMarkupUri = mediaScript('attachment-markup.js');
    const inlineMediaUri = mediaScript('inline-media.js');
    const mascotUri = mediaScript('clanker-mascot.js');
    const statusWordsUri = mediaScript('status-words.js');
    const iconsUri = mediaScript('agent-icons.js');
    const styleUri = mediaAsset('style.css');
    const settingsStyleUri = mediaAsset('settings.css');
    const settingsUri = mediaScript('settings.js');
    const feedbackUri = mediaScript('feedback.js');
    const feedbackStyleUri = mediaAsset('feedback.css');
    const loopsStyleUri = mediaAsset('investigations.css');
    const loopsUri = mediaScript('investigations.js');
    const gitTreeStyleUri = mediaAsset('git-tree.css');
    const gitTreeUri = mediaScript('git-tree.js');
    const routineStyleUri = mediaAsset('routine-card.css');
    const routineUri = mediaScript('routine-card.js');
    const uiBlocksStyleUri = mediaAsset('clanker-ui-blocks.css');
    const uiBlocksUri = mediaScript('clanker-ui-blocks.js');
    const githubViewStyleUri = mediaAsset('github-view.css');
    const githubViewUri = mediaScript('github-view.js');
    const timerStyleUri = mediaAsset('schedule-timer.css');
    const bubbleUri = mediaScript('bubble-shape.js');
    const themePaletteUri = mediaScript('theme-palette.js');
    const uiEffectsUri = mediaScript('ui-effects.js');
    const liquidGlassUri = mediaScript('liquid-glass.js');
    const copyTargetsUri = mediaScript('copy-targets.js');
    const acpToolsUri = mediaScript('acp-tools.js');
    const toolTargetsUri = mediaScript('tool-targets.js');
    const toolFormatUri = mediaScript('tool-format.js');
    const chatTimeUri = mediaScript('chat-time.js');
    const burnRateUri = mediaScript('burn-rate.js');
    const ringSegmentsUri = mediaScript('ring-segments.js');
    const apiValueUri = mediaScript('api-value.js');
    const voiceHotkeyUri = mediaScript('voice-hotkey.js');
    const limitNoticeUri = mediaScript('limit-notice.js');
    const dropZoneUri = mediaScript('drop-zone.js');
    const modelPromptsUri = mediaScript('model-prompts.js');
    const timerUri = mediaScript('schedule-timer.js');
    const katexUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'vendor', 'katex', 'katex.min.js'));
    const katexCssUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'vendor', 'katex', 'katex.min.css'));
    const shikiUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'vendor', 'shiki', 'shiki.bundle.js'));
    const nonce = getNonce();
    // Only the chat in the secondary sidebar carries the launcher rail (recent chats, usage, buttons) down its right edge.
    const rail = Boolean(this.panel.sidebar);
    const startupBundleName = rail ? 'startup-rail.bundle.js' : 'startup-chat.bundle.js';
    const startupBundle = resolveMediaScriptPath(startupBundleName);
    const startupBundleUri = startupBundle
      ? webview.asWebviewUri(startupBundle.packaged
        ? vscode.Uri.joinPath(this.extensionUri, 'media', startupBundleName)
        : vscode.Uri.file(startupBundle.file))
      : null;
    const railStyleUri = mediaAsset('launcher.css');
    const railScriptUri = mediaScript('launcher.js');
    const railDragUri = mediaScript('rail-drag.js');
    const lazyAssets = {
      mediaRoot: `${mediaRootUri.toString().replace(/\/$/, '')}/`,
      cadParsers: cadParsersUri.toString(),
      cadViewer: cadViewerUri.toString(),
      cadImportWorker: cadImportWorkerUri.toString(),
      officeParsers: officeParsersUri.toString(),
      githubView: githubViewUri.toString(),
      githubViewCss: githubViewStyleUri.toString(),
      settings: settingsUri.toString(),
      settingsCss: settingsStyleUri.toString(),
      apiValue: apiValueUri.toString(),
      modelPrompts: modelPromptsUri.toString(),
      voiceHotkey: voiceHotkeyUri.toString(),
      katex: katexUri.toString(),
      katexCss: katexCssUri.toString(),
      feedback: feedbackUri.toString(),
      feedbackCss: feedbackStyleUri.toString(),
      gitTree: gitTreeUri.toString(),
      gitTreeCss: gitTreeStyleUri.toString(),
      investigations: loopsUri.toString(),
      investigationsCss: loopsStyleUri.toString(),
      scheduleTimer: timerUri.toString(),
      scheduleTimerCss: timerStyleUri.toString(),
      logViewer: logViewerUri.toString(),
      chatFind: chatFindUri.toString(),
      uiBlocks: uiBlocksUri.toString(),
      uiBlocksCss: uiBlocksStyleUri.toString(),
      routine: routineUri.toString(),
      routineCss: routineStyleUri.toString(),
      attachmentDocs: attachmentDocsUri.toString(),
      attachmentDocsCss: attachmentDocsStyleUri.toString(),
      attachmentMarkup: attachmentMarkupUri.toString(),
      attachmentPreview: attachmentPreviewUri.toString(),
      inlineMedia: inlineMediaUri.toString(),
    };

    return `<!DOCTYPE html>
<html lang="en" data-ui-loading${reducedEffects() ? ' data-reduced-effects' : ''}>
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource} 'nonce-${nonce}' 'wasm-unsafe-eval'; worker-src ${webview.cspSource} blob:; frame-src data: blob: http://127.0.0.1:* http://localhost:* https://127.0.0.1:* https://localhost:*; connect-src ${webview.cspSource} data: blob:; font-src ${webview.cspSource} data: blob:; img-src ${webview.cspSource} https://github.com https://*.githubusercontent.com data: blob:; media-src ${webview.cspSource} data: blob:;">
<style>html[data-ui-loading] { background: var(--vscode-editor-background, #111216); } html[data-ui-loading] body { opacity: 0; pointer-events: none; } .startup-error { padding: 16px; font: 13px var(--vscode-font-family, sans-serif); color: var(--vscode-editor-foreground, #ddd); } .schedule-toggle svg.sc-ico, .schedule-toggle .schedule-time { display: none; } .schedule-toggle[data-mode='off'] .sc-ico-off, .schedule-toggle[data-mode='reset'] .sc-ico-reset, .schedule-toggle[data-mode='timer'] .sc-ico-timer, .schedule-toggle[data-mode='calendar'] .sc-ico-calendar { display: block; }</style>
<link rel="stylesheet" href="${styleUri}">
<link rel="stylesheet" href="${glassUiStyleUri}" data-clanker-glass="1">
<style>${providers.accentCss()}</style>
${rail ? `<link rel="stylesheet" href="${railStyleUri}">` : ''}
${startupBundleUri ? `<script defer nonce="${nonce}" src="${startupBundleUri}"></script>
${webviewUiUri ? `<script defer nonce="${nonce}" src="${webviewUiUri}"></script>` : ''}
<script defer nonce="${nonce}" src="${scriptUri}"></script>
${rail ? `<script defer nonce="${nonce}" src="${railScriptUri}"></script>` : ''}` : ''}
<title>Clanker Controller</title>
</head>
<body inert${rail ? ' class="has-rail"' : ''}>
${rail ? railMarkup(CHAT_BUTTONS) : `<div class="topbar"><div class="topbar-actions"><div hidden>${CHAT_BUTTONS.queue}${CHAT_BUTTONS.loops}</div>${CHAT_BUTTONS.find}${CHAT_BUTTONS.agents}${CHAT_BUTTONS.tree}${CHAT_BUTTONS.feedback}${CHAT_BUTTONS.history}${CHAT_BUTTONS.newChat}</div></div>`}

  <div class="transcript" id="transcript" tabindex="0" aria-label="Chat transcript" aria-live="polite">
    <div class="empty-state"></div><!-- drawn by main.js (emptyState), the same for a fresh chat and a loaded empty one -->
  </div>

  <div class="compose-row">
    <div class="composer glass">
      <div class="composer-input-scroll">
        <div class="composer-input-stage">
          <textarea id="promptInput" rows="1" placeholder="Ask anything, @ to mention, / for actions"></textarea>
        </div>
      </div>
      <div class="composer-bar">
      <div class="composer-tools" role="toolbar" aria-label="Pinned tools. Drag, or Alt+Arrow keys, to reorder">
        <button class="model-picker" id="modelPill" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="modelMenu">
          <span class="model-picker-icon" aria-hidden="true"></span><span class="model-picker-label"></span>
          <svg class="model-picker-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.5 10 8 6.5l3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
        <button class="perm-chip" id="permBtn" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="permMenu" data-mode="fullAccess"></button>
        <button class="plan-chip" id="planBtn" type="button" aria-pressed="false" title="Plan Mode (Alt+Shift+P): read-only planning before edits">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.1a4.2 4.2 0 0 0-2.55 7.55c.45.35.75.85.8 1.45h3.5c.05-.6.35-1.1.8-1.45A4.2 4.2 0 0 0 8 2.1Z"/><path d="M6.4 13.1h3.2M7.1 14.5h1.8"/></svg>
          <span class="plan-chip-label">Plan</span>
        </button>
        <button class="post-turn-pill" id="postTurnPill" type="button" hidden title="Per-project post-turn check — click to configure">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8.4 6.4 11.6 12.8 4.6"/></svg>
          <span class="post-turn-pill-label"></span>
        </button>
        <span class="mic-wrap" id="micWrap">
          <button class="composer-icon-btn polish-btn" id="polishBtn" type="button" title="Polish prompt: restructure what you typed (Ctrl+Z undoes it)" aria-label="Polish prompt">
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M2.5 3.75h11M2.5 7.75h7M2.5 11.75h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
              <path d="M12 8.5C12.84 10.66 12.84 10.66 15 11.5C12.84 12.34 12.84 12.34 12 14.5C11.16 12.34 11.16 12.34 9 11.5C11.16 10.66 11.16 10.66 12 8.5Z" fill="currentColor"/>
            </svg>
          </button>
          <button class="composer-icon-btn mic-pill" id="micBtn" title="Voice input (click to record)">
            <svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
              <path d="M8 1.5a2 2 0 0 0-2 2v4a2 2 0 0 0 4 0v-4a2 2 0 0 0-2-2Z" stroke="currentColor" stroke-width="1.2"/>
              <path d="M4.5 7.5v.5a3.5 3.5 0 0 0 7 0v-.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
              <path d="M8 11.5v2.5M6 14h4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
            </svg>
          </button>
        </span>
      </div>
      <div class="composer-tools composer-tools-end" role="toolbar" aria-label="Pinned tools next to send. Drag, or Alt+Arrow keys, to reorder"></div>
      <div class="composer-actions">
        <button class="composer-icon-btn send-btn" id="sendBtn" title="Send">
          <svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <path d="M2.5 8h10.5M8.5 3.5 13 8l-4.5 4.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
      </div>
      </div>
    </div>
  </div>

  <script nonce="${nonce}">window.CLANKER_MARK = ${JSON.stringify(webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'clanker-dark.svg')).toString())}; window.MODEL_CATALOG = ${JSON.stringify(getModelCatalog())}; window.AVAILABLE_MODELS = ${JSON.stringify(getAvailableModels().filter((entry) => this.deps.cliAccounts?.isEnabled(entry.agent) !== false))}; window.TIME_PREFS = ${timePrefs()}; window.TOOL_PREFS = ${JSON.stringify({ openFailed: openFailedToolCards() })}; window.SUGGEST_ACTIVE_FILE = ${JSON.stringify(suggestActiveFileEnabled())}; window.DETAIL_LEVEL = ${detailLevel()}; window.CLANKER_VOLUME = ${mediaVolume()}; window.CHAT_FOLDERS_ENABLED = ${JSON.stringify(chatFoldersEnabled())}; window.RAIL_LIMITS = ${JSON.stringify(railLimits())}; window.SIDEBAR_CONTROLS = ${JSON.stringify(SIDEBAR_CONTROLS)}; window.SIDEBAR_ENABLED = ${JSON.stringify(sidebarControls())}; window.ANTIGRAVITY_RING = ${JSON.stringify(antigravityRing())}; window.USAGE_RING_VISIBILITY = ${JSON.stringify(usageRingVisibility()).replace(/</g, '\\u003c')}; window.CAD_UP_AXIS = ${JSON.stringify(cadUpAxis())}; window.CAD_AUTO_ORIENT = ${JSON.stringify(cadAutoOrient())}; window.CAD_PROGRAM_ORIENTATIONS = ${JSON.stringify(cadProgramOrientations()).replace(/</g, '\\u003c')}; window.CAD_STYLE_PROJECTIONS = ${JSON.stringify(cadStyleProjections()).replace(/</g, '\\u003c')}; window.CAD_DETECTED_PROGRAMS = ${JSON.stringify(detectedCadPrograms()).replace(/</g, '\\u003c')}; window.CAD_PROGRAM_LIBRARY = ${JSON.stringify(listCadProgramDefaults()).replace(/</g, '\\u003c')}; window.SCHEDULE_MODE = ${JSON.stringify(this.deps.getScheduleMode?.() || 'reset')}; window.VOICE_SILENCE_MS = ${Math.max(0, Number(vscode.workspace.getConfiguration('aiChatPanel').get('voiceAutoStopSeconds', 0)) || 0) * 1000}; window.VOICE_HOTKEY_STATE = ${JSON.stringify({ hotkey: String(vscode.workspace.getConfiguration('aiChatPanel').get('voiceHotkey', '') || '').trim() || 'F9', mode: vscode.workspace.getConfiguration('aiChatPanel').get<string>('voiceHotkeyMode', 'toggle') === 'hold' ? 'hold' : 'toggle' }).replace(/</g, '\\u003c')}; window.INITIAL_QUEUE_LOADING = ${JSON.stringify(initialQueueLoading)}; window.FILE_MANAGER_LABEL = ${JSON.stringify(fileManagerLabel())}; window.COMPOSER_LAYOUT = ${JSON.stringify(this.settingsPane?.getComposerLayout() || null).replace(/</g, '\\u003c')}; window.QUEUE_HEIGHT = ${JSON.stringify(this.settingsPane?.getQueueHeight() ?? null)};</script>
  <script nonce="${nonce}">window.PROVIDERS = ${JSON.stringify(providers.displayList()).replace(/</g, '\\u003c')}; window.ACP_AGENTS = ${JSON.stringify(listAcpAgentsForUi(readAcpAgentsSetting())).replace(/</g, '\\u003c')}; window.ACP_PRESETS = ${JSON.stringify(getAcpPresetsMod().ACP_STARTER_PRESETS).replace(/</g, '\\u003c')};</script>
  <script nonce="${nonce}">window.CLANKER_GLASS_RENDERING = ${JSON.stringify(vscode.workspace.getConfiguration('aiChatPanel').get('glassRendering') || 'auto').replace(/</g, '\\u003c')}; window.STATUS_WORDING = ${JSON.stringify(statusWording())};</script>
  <script nonce="${nonce}">{ if (typeof acquireVsCodeApi === 'function') { const api = acquireVsCodeApi(); window.acquireVsCodeApi = () => api; } } /* a webview may acquire the API once; TS foundation, chat and rail share it */</script>
  <script nonce="${nonce}">window.ATTACHMENT_UPLOAD_LIMIT = ${getAttachmentsMod().MAX_ATTACHMENT_BYTES}; window.OBJ_PREVIEW_LIMIT = ${LARGE_OBJ_LIMIT_MIB * 1048576}; window.CLANKER_LAZY_ASSETS = ${JSON.stringify(lazyAssets).replace(/</g, '\\u003c')};</script>
  ${rail ? `<script nonce="${nonce}">window.CONTEXT_ASSETS = ${(contextAssetsJson ||= JSON.stringify(contextAssets(path.join(__dirname, 'media')))).replace(/</g, '\\u003c')};</script>` : ''}
  <script nonce="${nonce}">window.SHIKI_URI = ${JSON.stringify(shikiUri.toString())};</script>
  ${startupBundleUri ? '' : `
  <script defer nonce="${nonce}" src="${errorReportUri}"></script>
  <script defer nonce="${nonce}" src="${themePaletteUri}"></script>
  <script defer nonce="${nonce}" src="${uiEffectsUri}"></script>
  <script defer nonce="${nonce}" src="${liquidGlassUri}"></script>
  <script defer nonce="${nonce}" src="${copyTargetsUri}"></script>
  <script defer nonce="${nonce}" src="${acpToolsUri}"></script>
  <script defer nonce="${nonce}" src="${toolTargetsUri}"></script>
  <script defer nonce="${nonce}" src="${toolFormatUri}"></script>
  <script defer nonce="${nonce}" src="${iconsUri}"></script>
  ${webviewUiUri ? `<script defer nonce="${nonce}" src="${webviewUiUri}"></script>` : ''}
  <script defer nonce="${nonce}" src="${chatTimeUri}"></script>
  ${rail ? `<script defer nonce="${nonce}" src="${burnRateUri}"></script>` : ''}
  ${rail ? `<script defer nonce="${nonce}" src="${ringSegmentsUri}"></script>` : ''}
  <script defer nonce="${nonce}" src="${limitNoticeUri}"></script>
  <script defer nonce="${nonce}" src="${dropZoneUri}"></script>
  <script defer nonce="${nonce}" src="${bubbleUri}"></script>
  <script defer nonce="${nonce}" src="${mascotUri}"></script>
  <script defer nonce="${nonce}" src="${statusWordsUri}"></script>
  <script defer nonce="${nonce}" src="${composerFeaturesUri}"></script>
  <script defer nonce="${nonce}" src="${composerMentionsUri}"></script>
  <script defer nonce="${nonce}" src="${typingAssistUri}"></script>
  ${rail ? `<script defer nonce="${nonce}" src="${railDragUri}"></script>` : ''}
  <script defer nonce="${nonce}" src="${scriptUri}"></script>
  ${rail ? `<script defer nonce="${nonce}" src="${railScriptUri}"></script>` : ''}`}
  <script nonce="${nonce}">
    document.addEventListener('DOMContentLoaded', () => {
      const reveal = () => {
        document.body.inert = false;
        document.documentElement.removeAttribute('data-ui-loading');
        document.dispatchEvent(new Event('clanker-ui-ready'));
      };
      if (!window.CLANKER_UI_INITIALIZED || getComputedStyle(document.documentElement).getPropertyValue('--clanker-style-ready').trim() !== '1' || ![...document.querySelectorAll('link[rel="stylesheet"]')].every(link => link.sheet)) {
        document.body.replaceChildren(Object.assign(document.createElement('p'), { className: 'startup-error', textContent: 'Clanker could not finish loading. Reload the window to try again.' }));
        reveal();
        return;
      }
      requestAnimationFrame(() => requestAnimationFrame(reveal));
    }, { once: true });
  </script>
</body>
</html>`;
  }
}

/** Tracks every currently-open floating chat window, keyed by ChatStore id,
 * and every ChatRun that is on screen or still has a turn going. */
const SIDEBAR_CHAT_KEY = 'aiChatPanel.sidebarChatId';

/** Gives a sidebar WebviewView the few WebviewPanel members a ChatWindowHost uses, so a chat can live in the secondary sidebar. */
function viewAsPanel(view) {
  const panel = {
    sidebar: true,
    webview: view.webview,
    get title() { return view.title || ''; },
    set title(value) { view.title = String(value).startsWith(APP_TITLE_PREFIX) ? String(value).slice(APP_TITLE_PREFIX.length) : value; },
    set iconPath(_) { /* a view takes its icon from its container */ },
    get active() { return view.visible; },
    get visible() { return view.visible; },
    reveal: (_column, preserveFocus) => view.show(preserveFocus),
    onDidDispose: (listener) => view.onDidDispose(listener),
    onDidChangeViewState: (listener) => view.onDidChangeVisibility(() => listener({ webviewPanel: panel })),
    dispose() { /* the sidebar owns the view */ },
  };
  return panel;
}

const IDLE_CHAT_CACHE_MAX = 4; // recently viewed idle chats kept decoded in memory for instant A <-> B switching
const IDLE_CHAT_CACHE_BYTES = 48 * 1024 * 1024; // bounded byte budget (flushed by oomGuard under memory pressure)

class ChatWindowManager {
  extensionUri: import('vscode').Uri;
  deps: AnyRecord;
  sidebar: ChatWindowHost | null;
  hosts: Set<ChatWindowHost>;
  runs: Map<string, ChatRun>;
  idleChats: Map<string, IdleChatEntry>;
  idleChatBytes: number;
  cleanupTimer: ReturnType<typeof setInterval> | null;
  openTimer?: ReturnType<typeof setTimeout> | null;
  activeHost: ChatWindowHost | null;
  recentSelections: Map<string, any>;
  routines: any;
  ctlServer: any;
  vscodeCmdSessionPatterns: Set<string>;
  vscodeCmdAudit: any;
  launcherDeps?: AnyRecord;
  mic?: AnyRecord | null;
  moveUndoRecords?: Map<string, any>;
  selectedProjectId?: string | null;
  supervisor?: any;
  activeDaemonSessions: Map<string, AnyRecord>;
  daemonDiscoveryPromise: Promise<AnyRecord> | null;
  daemonServiceClient: any;
  daemonRoutinesReconciled: boolean;

  constructor(extensionUri: import('vscode').Uri, deps: AnyRecord) {
    this.extensionUri = extensionUri;
    this.deps = deps;
    this.sidebar = null; // the ChatWindowHost in the secondary sidebar, while that view exists
    this.hosts = new Set(); // every open chat window, the sidebar's included; several may show the same chat (they share its run)
    this.runs = new Map(); // chatId -> ChatRun
    this.idleChats = new Map(); // chatId -> { chat, file, stamp, bytes } (LRU; unique ownership, zero timers/CLI procs)
    this.idleChatBytes = 0;
    this.cleanupTimer = null;
    this.activeHost = null; // the window used last
    this.recentSelections = new Map(); // sidebar chats left in the last five minutes
    this.routines = null;
    this.ctlServer = null;
    this.vscodeCmdSessionPatterns = new Set();
    this.vscodeCmdAudit = require('./lib/vscode-command-bridge.ts').createAuditStore();
    this.activeDaemonSessions = new Map();
    this.daemonDiscoveryPromise = null;
    this.daemonServiceClient = null;
    this.daemonRoutinesReconciled = false;
  }

  async awaitDaemonDiscovery() {
    if (!this.daemonDiscoveryPromise) return;
    try {
      await this.daemonDiscoveryPromise;
    } catch { /* non-blocking startup */ }
  }

  /** Returns the live shared `ClankerdClient` advertising `ctl >= 1`, if connected. */
  getDaemonCtlClient() {
    const client = this.daemonServiceClient;
    if (client && !client.dead && client.isReady && client.supportsService?.('ctl', 1)) {
      return client;
    }
    return getActiveServiceClient('ctl', 1) || null;
  }

  /** Attaches or detaches a live shared `ClankerdClient` for ctl forwarding & routine orchestration. */
  attachDaemonClient(client) {
    const next = client && !client.dead && client.state !== 'closed' ? client : null;
    if (this.daemonServiceClient && this.daemonServiceClient !== next) {
      try { this.daemonServiceClient.setCtlForwardHandler?.(null); } catch { /* ignore */ }
    }
    this.daemonServiceClient = next;
    if (next && typeof next.setCtlForwardHandler === 'function') {
      next.setCtlForwardHandler((op, params, ctx) => this.handleCtlOp(op, params, ctx));
    }
    if (this.routines && typeof this.routines.setClankerdClient === 'function') {
      this.routines.setClankerdClient(next);
    }
    return next;
  }

  /** Connects to the shared `clankerd` daemon and wires its ctl forward handler + RoutineRunner subscription. */
  async connectDaemonServiceClient({ timeoutMs = 1200 }: { timeoutMs?: number } = {}) {
    if (this.daemonServiceClient && !this.daemonServiceClient.dead && this.daemonServiceClient.isReady) {
      return this.attachDaemonClient(this.daemonServiceClient);
    }
    const local = getLocalDaemon();
    const state = local?.endpoint && local?.token
      ? { endpoint: local.endpoint, token: local.token }
      : readSharedDaemonState();
    if (!state?.endpoint || !state?.token) {
      return null;
    }
    const client = getSharedDaemonClient({
      endpoint: state.endpoint,
      token: state.token,
      connectTimeoutMs: timeoutMs,
      authTimeoutMs: timeoutMs,
      ownsDaemon: false,
    });
    if (!client.isReady) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          client.connect(),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Timed out connecting clankerd service client')), timeoutMs);
            timer.unref?.();
          }),
        ]);
      } catch {
        return null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    return this.attachDaemonClient(client);
  }

  /** Executes a `clanker-ctl` operation from either the local `CtlSocketServer` or `clankerd`'s `clanker/ctl.forward`. */
  async handleCtlOp(op: string, params: AnyRecord = {}, ctx: AnyRecord = {}) {
    const manager = this;
    const summarizeRun = (run) => {
      if (!run) return null;
      const steps = run.routine?.steps || [];
      const stepsDone = steps.filter((s) => ['done', 'skipped'].includes(run.stepStates?.[s.id]?.status)).length;
      const curStep = steps[run.currentStepIndex] || null;
      return {
        runId: run.runId,
        title: run.title,
        status: run.status,
        step: curStep ? `${curStep.kind}:${curStep.id}` : null,
        stepsDone,
        stepsTotal: steps.length,
        stagingBranch: run.stagingBranch || null,
        lanes: Object.values(run.lanes || {}).map((l: AnyRecord) => ({
          id: l.id,
          status: l.status,
          ...(l.currentTool ? { tool: l.currentTool } : {}),
          ...(l.worktree?.branch ? { branch: l.worktree.branch } : {}),
          ...(l.changedFiles?.length ? { files: l.changedFiles.length } : {}),
          ...(l.error ? { error: l.error } : {}),
        })),
        ...(run.conflict ? { conflict: { laneId: run.conflict.laneId, files: run.conflict.files } } : {}),
        ...(run.error ? { error: run.error } : {}),
        ...(run.endReason ? { endReason: run.endReason } : {}),
      };
    };

    const routines = manager.ensureRoutines();
    const repoRoot = ctx.repoRoot || ctx.workspaceDir || null;
    switch (op) {
      case 'routine.start':
      case 'queue.split': {
        if (!routines) throw new Error('Routine engine unavailable.');
        let ir;
        if (params.sourcePath) {
          const baseRoot = path.resolve(ctx.workspaceDir || repoRoot || process.cwd());
          const filePath = path.isAbsolute(params.sourcePath) ? path.resolve(params.sourcePath) : path.resolve(baseRoot, params.sourcePath);
          const repoResolved = repoRoot ? path.resolve(repoRoot) : baseRoot;
          const inBase = filePath === baseRoot || filePath.startsWith(baseRoot + path.sep);
          const inRepo = filePath === repoResolved || filePath.startsWith(repoResolved + path.sep);
          if (!inBase && !inRepo) throw new Error('Routine file path must stay inside the current project.');
          const parsed = routineParser.parseRoutineMarkdown(fs.readFileSync(filePath, 'utf8'), { sourcePath: filePath, baseDir: path.dirname(filePath) });
          if (!parsed.ok) throw new Error(parsed.errors.map((e) => `L${e.line}:${e.col} ${e.message}`).join('; '));
          ir = parsed.routine;
        } else {
          ir = routineParser.compileAdHocSplit({
            title: params.title || 'Parallel Split',
            lanes: Array.isArray(params.lanes) ? params.lanes : [],
            merge: params.merge !== false,
            mergeStrategy: params.mergeStrategy || 'no-ff',
            gateCommands: Array.isArray(params.gateCommands) ? params.gateCommands : [],
            defaults: params.defaults || {},
          });
        }
        const host = manager.hostFor(ctx.chatId);
        const run = host
          ? await host.startCompiledRoutine(ir)
          : await routines.startAsync({
              routine: ir,
              parentChatId: ctx.chatId,
              projectId: ctx.projectId,
              repoRoot,
              permissionMode: manager.deps.getPermissionMode?.() || undefined,
            });
        return summarizeRun(run);
      }
      case 'routine.status': {
        if (!routines) return { active: null };
        const target = params.runId ? routines.get(params.runId) : (routines.activeRunForChat(ctx.chatId) || routines.list({ parentChatId: ctx.chatId })[0]);
        if (target && ctx.projectId && target.projectId && target.projectId !== ctx.projectId) {
          throw new Error('Cannot access routine from another project.');
        }
        return summarizeRun(target) || { active: null };
      }
      case 'routine.wait': {
        if (!routines) throw new Error('Routine engine unavailable.');
        const target = params.runId ? routines.get(params.runId) : routines.activeRunForChat(ctx.chatId);
        if (!target) throw new Error('No active routine to wait on.');
        if (ctx.projectId && target.projectId && target.projectId !== ctx.projectId) {
          throw new Error('Cannot access routine from another project.');
        }
        const timeoutMs = Math.min(3600, Math.max(1, Number(params.timeoutSec) || 600)) * 1000;
        const settled = await routines.waitForSettled(target.runId, { timeoutMs });
        return summarizeRun(settled);
      }
      case 'routine.control': {
        if (!routines) throw new Error('Routine engine unavailable.');
        const target = params.runId ? routines.get(params.runId) : routines.activeRunForChat(ctx.chatId);
        if (!target) throw new Error('No active routine found.');
        if (ctx.projectId && target.projectId && target.projectId !== ctx.projectId) {
          throw new Error('Cannot access routine from another project.');
        }
        const act = String(params.action || '');
        const runControl = async (syncRes) => {
          const pending = routines._dispatchQueues?.get?.(target.runId);
          if (pending) {
            const awaited = await pending.catch(() => null);
            return summarizeRun(awaited || routines.get(target.runId) || syncRes);
          }
          return summarizeRun(syncRes);
        };
        if (act === 'pause') return runControl(routines.pause(target.runId));
        if (act === 'resume') return runControl(routines.resume(target.runId));
        if (act === 'cancel') return runControl(routines.cancel(target.runId));
        if (act === 'retry') return runControl(routines.retryStep(target.runId, { stepId: params.stepId || null, laneId: params.laneId || null }));
        if (act === 'skip') return runControl(routines.skipStep(target.runId));
        if (act === 'conflictResolved') return runControl(routines.conflictResolved(target.runId));
        throw new Error(`Unknown routine.control action "${act}".`);
      }
      case 'queue.inspect': {
        const chatRun = manager.runs.get(ctx.chatId);
        const active = routines?.activeRunForChat(ctx.chatId) || null;
        return {
          paused: Boolean(chatRun?.queuePaused),
          count: chatRun?.queue?.length || 0,
          items: (chatRun?.queue || []).slice(0, 20).map((t, idx) => ({
            id: t.id,
            idx: idx + 1,
            model: t.modelId || 'auto',
            title: t.promptTitle || String(t.text || '').slice(0, 60),
          })),
          activeRoutine: summarizeRun(active),
        };
      }
      case 'wt.list': {
        if (!repoRoot) return { worktrees: [] };
        const all = await chatWorktree.listAllWorktreesAsync(repoRoot);
        return {
          worktrees: all.map((w) => ({
            branch: w.branch || (w.detached ? `detached@${(w.head || '').slice(0, 7)}` : path.basename(w.path)),
            path: w.path,
            isMain: w.isMain,
            managed: w.managed,
            missing: w.missing,
          })),
        };
      }
      case 'wt.status': {
        const dir = ctx.workspaceDir || repoRoot;
        if (!dir) return { dirty: 0, ahead: 0, branch: null };
        const st = await chatWorktree.worktreeStatusAsync({ path: dir, baseCommit: 'HEAD' });
        return { branch: st.branch, dirty: st.dirty, ahead: st.ahead, files: st.files.slice(0, 25) };
      }
      case 'wt.create': {
        if (!repoRoot) throw new Error('No git repository for this chat.');
        const all = await chatWorktree.listAllWorktreesAsync(repoRoot);
        const mainRoot = all[0]?.path || repoRoot;
        const made = await gitTree.withRepoLock(mainRoot, () => chatWorktree.createWorktreeAsync({
          repoRoot: mainRoot,
          title: params.name || 'agent-worktree',
          chatId: ctx.chatId,
          base: params.base || 'HEAD',
        }));
        return { branch: made.branch, path: made.path, baseCommit: made.baseCommit, managed: true };
      }
      case 'tree.summary': {
        if (!repoRoot) return { mode: 'non-git' };
        const head = await gitTree.readHead(ctx.workspaceDir || repoRoot);
        if (!head.isGit) return { mode: 'non-git' };
        const wts = await chatWorktree.listAllWorktreesAsync(head.repoRoot);
        const dirtyOut = await gitTree.execGit(head.repoRoot, ['status', '--porcelain=v1', '-uall', '-z']).catch(() => '');
        const dirtyCount = gitTree.parsePorcelainZ(dirtyOut).length;
        return {
          branch: head.branch,
          sha: head.sha?.slice(0, 7) || null,
          dirtyCount,
          worktrees: wts.map((w) => ({ branch: w.branch || 'detached', managed: w.managed, isMain: w.isMain })),
        };
      }
      case 'agent.delegate': {
        const to = String(params.to || '').trim();
        const prompt = String(params.prompt || '').trim();
        if (!to || !prompt) throw new Error('agent.delegate requires "to" (model) and "prompt".');
        const cwd = params.cwd ? path.resolve(params.cwd) : (ctx.workspaceDir || repoRoot || process.cwd());
        const started = await clankerAgent.start({
          cwd,
          from: ctx.chatId,
          to,
          effort: params.effort || undefined,
          task: String(params.task || `delegate-${Date.now()}`),
          prompt,
        });
        if (params.wait) {
          const waited = await clankerAgent.wait({
            cwd,
            tasks: [started.id],
            timeout: Number(params.timeoutSec) || 540,
          });
          return { ...started, waited };
        }
        return started;
      }
      case 'preview.open': {
        const url = String(params.url || '').trim();
        if (!isLoopbackHttpUrl(url)) throw new Error('preview.open only accepts http://127.0.0.1, http://localhost, or http://[::1] URLs.');
        const title = String(params.title || 'Live Preview').trim().slice(0, 80);
        const kind = String(params.kind || 'video-studio').trim().slice(0, 32);
        const opened = Boolean(this.deps.livePreview?.open?.({
          url,
          title,
          kind,
          preserveFocus: true,
          viewColumn: vscode.ViewColumn.Beside,
        }));
        return { opened, url, title, kind };
      }
      case 'stage.list': {
        return { slots: this.deps.stageManager?.list?.() || [] };
      }
      case 'stage.open': {
        const cwd = ctx.workspaceDir || repoRoot || process.cwd();
        const kind = String(params.kind || '').trim().toLowerCase();
        const target = String(params.target || '').trim();
        const slot = params.slot ? String(params.slot).trim() : undefined;
        const title = params.title ? String(params.title).trim().slice(0, 80) : undefined;
        if (!['web', 'cad', 'github', 'file'].includes(kind)) {
          throw new Error('stage.open requires kind: web | cad | github | file.');
        }
        if (kind === 'web') {
          if (!isLoopbackHttpUrl(target)) throw new Error('stage.open web only accepts loopback http://localhost or http://127.0.0.1 URLs.');
          const rec = this.deps.stageManager?.openWeb?.({
            url: target,
            title: title || 'Live Preview',
            slot,
            preserveFocus: true,
            viewColumn: vscode.ViewColumn.One,
            chatId: ctx.chatId,
            owner: ctx.chatId || 'agent',
          });
          return { opened: Boolean(rec), slot: rec };
        }
        if (kind === 'cad') {
          const resolved = await resolveFileRef(target, cwd);
          if (!resolved) throw new Error(`CAD file not found: ${target}`);
          const rec = await this.deps.stageManager?.openCad?.({
            filePath: resolved,
            name: title || path.basename(resolved),
            slot,
            preserveFocus: true,
            viewColumn: vscode.ViewColumn.One,
            chatId: ctx.chatId,
            owner: ctx.chatId || 'agent',
          });
          return { opened: Boolean(rec), slot: rec };
        }
        if (kind === 'github') {
          const parsedUrl = parseGitHubUrl(target);
          const numMatch = !parsedUrl ? /^#?(\d+)$/.exec(target) : null;
          const rec = await this.deps.stageManager?.openGithub?.({
            repoRoot: cwd,
            kind: parsedUrl?.kind || '',
            number: parsedUrl?.number || (numMatch ? Number(numMatch[1]) : null),
            url: parsedUrl?.url || '',
            slot,
            preserveFocus: true,
            viewColumn: vscode.ViewColumn.One,
            chatId: ctx.chatId,
            owner: ctx.chatId || 'agent',
          });
          return { opened: Boolean(rec), slot: rec };
        }
        const resolvedFile = await resolveFileRef(target, cwd);
        if (!resolvedFile) throw new Error(`File not found: ${target}`);
        await vscode.window.showTextDocument(vscode.Uri.file(resolvedFile), { viewColumn: vscode.ViewColumn.One, preserveFocus: true, preview: true });
        return { opened: true, kind: 'file', target: resolvedFile };
      }
      case 'stage.close': {
        const slot = String(params.slot || '').trim();
        if (!slot) throw new Error('stage.close requires a slot id.');
        return this.deps.stageManager?.close?.(slot, { requesterOwner: ctx.chatId || '', isWorker: Boolean(ctx.isWorker) }) || { closed: false, reason: 'unavailable' };
      }
      case 'media.list': {
        const bin = getMediaBin(this.deps.sessionDir);
        const key = ctx.projectId || ctx.workspaceDir || 'default';
        return {
          clips: bin.list(key),
          mediaRoot: bin.mediaRootFor(key),
          manifestPath: bin.manifestPath(key),
        };
      }
      case 'media.add': {
        const bin = getMediaBin(this.deps.sessionDir);
        const key = ctx.projectId || ctx.workspaceDir || 'default';
        const paths = Array.isArray(params.paths) ? params.paths : (params.path ? [params.path] : []);
        if (!paths.length) throw new Error('media.add requires "path" or "paths".');
        const res = await bin.add(key, paths, { probe: true });
        return {
          added: res.added,
          clips: res.clips,
          mediaRoot: bin.mediaRootFor(key),
          manifestPath: bin.manifestPath(key),
        };
      }
      case 'media.inspect': {
        const bin = getMediaBin(this.deps.sessionDir);
        const key = ctx.projectId || ctx.workspaceDir || 'default';
        const clip = bin.get(key, params.id || params.path || '');
        if (!clip) throw new Error(`Clip not found in Media Bin: ${params.id || params.path || ''}`);
        return clip;
      }
      case 'lane.inspect': {
        const runId = params.runId || routines?.activeRunForChat(ctx.chatId)?.runId || routines?.list({ parentChatId: ctx.chatId })[0]?.runId;
        if (!runId) throw new Error('No routine run found for this chat.');
        return await this.inspectRoutineLanes(runId, { laneId: params.laneId || null, withSnapshots: params.withSnapshots !== false });
      }
      case 'lane.steer': {
        const runId = params.runId || routines?.activeRunForChat(ctx.chatId)?.runId || routines?.list({ parentChatId: ctx.chatId })[0]?.runId;
        if (!runId) throw new Error('No routine run found for this chat.');
        return await this.steerRoutineLane(runId, params.laneId, { prompt: params.prompt, by: params.by || 'supervisor', interrupt: Boolean(params.interrupt) });
      }
      case 'lane.handoff': {
        const runId = params.runId || routines?.activeRunForChat(ctx.chatId)?.runId || routines?.list({ parentChatId: ctx.chatId })[0]?.runId;
        if (!runId) throw new Error('No routine run found for this chat.');
        return await this.handoffRoutineLane(runId, { fromLaneId: params.fromLaneId, toLaneId: params.toLaneId, note: params.note || '' });
      }
      case 'supervisor.start': {
        const sup = this.ensureSupervisor();
        const runId = params.runId || routines?.activeRunForChat(ctx.chatId)?.runId;
        if (!runId || !sup) throw new Error('No active routine run to supervise.');
        return sup.start(runId, params);
      }
      case 'supervisor.stop': {
        const sup = this.ensureSupervisor();
        const runId = params.runId || routines?.activeRunForChat(ctx.chatId)?.runId || routines?.list({ parentChatId: ctx.chatId })[0]?.runId;
        if (!runId || !sup) throw new Error('No routine run found.');
        return sup.stop(runId, 'Stopped via clanker-ctl');
      }
      case 'supervisor.tick': {
        const sup = this.ensureSupervisor();
        const runId = params.runId || routines?.activeRunForChat(ctx.chatId)?.runId;
        if (!runId || !sup) throw new Error('No active routine run to inspect.');
        return await sup.tick(runId, { force: Boolean(params.force) });
      }
      case 'supervisor.status': {
        const sup = this.ensureSupervisor();
        const runId = params.runId || routines?.activeRunForChat(ctx.chatId)?.runId || routines?.list({ parentChatId: ctx.chatId })[0]?.runId;
        if (!runId || !sup) return { enabled: false, status: 'idle' };
        return sup.status(runId);
      }
      case 'vscode.commands': {
        const bridge = require('./lib/vscode-command-bridge.ts');
        const inspected = vscode.workspace.getConfiguration('aiChatPanel').inspect?.('allowedVscodeCommands');
        const allowlist = inspected ? (inspected.globalValue ?? bridge.DEFAULT_ALLOWED_VSCODE_COMMANDS) : bridge.DEFAULT_ALLOWED_VSCODE_COMMANDS;
        const all = await vscode.commands.getCommands(true);
        return bridge.filterAllowedCommands(all, allowlist, {
          prefix: params.prefix || '',
          limit: params.limit,
        });
      }
      case 'vscode.command': {
        const bridge = require('./lib/vscode-command-bridge.ts');
        if (vscode.workspace?.isTrusted === false) {
          return { ok: false, error: 'Refused VS Code command in an untrusted workspace (Restricted Mode).', durationMs: 0 };
        }
        const inspected = vscode.workspace.getConfiguration('aiChatPanel').inspect?.('allowedVscodeCommands');
        const allowlist = inspected ? (inspected.globalValue ?? bridge.DEFAULT_ALLOWED_VSCODE_COMMANDS) : bridge.DEFAULT_ALLOWED_VSCODE_COMMANDS;
        const permissionMode = manager.deps.getPermissionMode?.() || vscode.workspace.getConfiguration('aiChatPanel').get('permissionMode', 'fullAccess');
        const chatRun = manager.runs.get(ctx.chatId);
        const callerAgent = chatRun?.currentAgent || ctx.agent || 'agent';
        const res = await bridge.executeAllowedCommand({
          id: params.id,
          args: params.args,
          timeoutMs: params.timeoutMs,
          settleMs: params.settleMs,
          allowlist,
          permissionMode,
          sessionPatterns: manager.vscodeCmdSessionPatterns,
          confirmFn: async ({ id, matchedPattern, argsSummary, agent }) => {
            const patLabel = matchedPattern ? `Allow "${matchedPattern}" this session` : 'Allow this session';
            const detail = argsSummary ? `\nArgs: ${argsSummary}` : '';
            const pick = await vscode.window.showWarningMessage(
              `Allow ${agent} to run VS Code command "${id}"?${detail}`,
              { modal: true },
              'Allow once',
              patLabel,
            );
            if (pick === 'Allow once') return 'once';
            if (pick === patLabel) return 'pattern';
            return 'deny';
          },
          executeCommand: (cmdId, ...cmdArgs) => vscode.commands.executeCommand(cmdId, ...cmdArgs),
          auditStore: manager.vscodeCmdAudit,
          onAudit: (entry) => {
            const host = manager.hostFor(ctx.chatId) || manager.activeHost;
            host?.panel?.webview?.postMessage({ type: 'vscodeCommandAudit', entry });
          },
          agent: callerAgent,
          chatId: ctx.chatId || '',
        });
        return { ok: res.ok, ...(res.ok ? { result: res.result } : { error: res.error }), durationMs: res.durationMs };
      }
      case 'secret.list':
      case 'secret.run': {
        return await secretDropHost.handleSecretCtlOp({
          op,
          params,
          ctx,
          vscode,
          secrets: manager.deps.secrets,
          sessionDir: manager.deps.sessionDir,
          defaultCwd: ctx.workspaceDir || repoRoot || process.cwd(),
          onAudit: (entry) => {
            const host = manager.hostFor(ctx.chatId) || manager.activeHost;
            host?.panel?.webview?.postMessage({ type: 'secretDropAudit', entry });
          },
          onStateChanged: () => {
            const stateMsg = secretDropHost.buildSecretDropState({ sessionDir: manager.deps.sessionDir });
            for (const h of manager.hosts || []) {
              try { void h.panel?.webview?.postMessage(stateMsg); } catch { /* ignore */ }
            }
          },
        });
      }
      default:
        throw new Error(`Unknown operation "${op}".`);
    }
  }

  /** Starts the authenticated local clanker-ctl socket + mailbox server once per extension host. */
  async ensureCtlServer() {
    if (this.ctlServer) return this.ctlServer;
    const server = new CtlSocketServer({
      handler: (op, params, ctx) => this.handleCtlOp(op, params, ctx),
    });
    await server.start();
    this.ctlServer = server;
    for (const run of this.runs.values()) void run.ensureCtlEnv?.();
    return server;
  }

  /** Lazily creates the RoutineRunner bound to this manager's sessionDir and real child ChatRuns. */
  ensureRoutines() {
    if (this.routines) return this.routines;
    if (!this.deps?.sessionDir) return null;
    const manager = this;
    const daemonEnabled = isDaemonModeEnabled();
    const liveDaemonClient = (this.daemonServiceClient && !this.daemonServiceClient.dead && this.daemonServiceClient.state !== 'closed')
      ? this.daemonServiceClient
      : (getActiveServiceClient('routineOrchestrator', 1) || getActiveServiceClient('routine', 1) || null);
    this.routines = new RoutineRunner({
      sessionDir: this.deps.sessionDir,
      deferReconcile: daemonEnabled && !this.daemonRoutinesReconciled,
      useDaemonOrchestrator: daemonEnabled,
      clankerdClient: liveDaemonClient,
      hostAdapter: {
        extensionPath: typeof this.extensionUri === 'string' ? this.extensionUri : this.extensionUri?.fsPath || null,
        getMediaBinEnv(run) {
          const bin = getMediaBin(manager.deps.sessionDir);
          const key = run?.projectId || run?.workspaceDir || 'default';
          const mediaRoot = bin.mediaRootFor(key);
          const manifestPath = bin.manifestPath(key);
          const out: Record<string, string> = {};
          if (mediaRoot) out.CLANKER_MEDIA_DIR = mediaRoot;
          if (manifestPath && fs.existsSync(manifestPath)) out.CLANKER_MEDIA_MANIFEST = manifestPath;
          return out;
        },
        runTurn({ run, lane, laneState, workspaceDir, modelId, prompt, env, onStarted, onTool }) {
          return new Promise((resolve) => {
            let childChat = laneState.chatId ? manager.deps.chatStore.load(laneState.chatId) : null;
            if (!childChat) {
              childChat = manager.deps.chatStore.save({
                ...manager.deps.chatStore.create(),
                projectId: run.projectId || null,
                title: `${run.title} · ${lane.title}`.slice(0, 80),
                forkedFrom: run.parentChatId,
                routineRunId: run.runId,
                routineLaneId: lane.id,
                ...(laneState.worktree ? { worktree: { ...laneState.worktree }, gitBranch: laneState.worktree.branch } : {}),
              });
            }
            const childRun = manager.runFor(childChat.id, run.projectId || null);
            if (!childRun) return resolve({ ok: false, error: 'Could not initialize child chat run.' });
            if (env && Object.keys(env).length) {
              childRun.streamEngine.chatEnv = { ...(childRun.streamEngine.chatEnv || {}), ...env };
            }
            onStarted?.({ chatId: childChat.id });
            manager.deps.notifyHistory?.();

            let settled = false;
            const done = (payload) => {
              if (settled) return;
              settled = true;
              childRun.routineObservers?.delete(observer);
              resolve(payload);
            };
            const observer = (event) => {
              if (['tool_start', 'tool_progress', 'tool_end', 'delta', 'thought', 'error'].includes(event.type)) {
                manager.broadcastRoutineLaneEvent(run.parentChatId, run.runId, lane.id, event);
              }
              if (event.type === 'tool_start') {
                onTool?.(event.title || event.name || 'tool');
              } else if (event.type === 'tool_end' || event.livePreview) {
                const detected = detectLanePreviewFromEvent(event, {
                  workspaceDir: workspaceDir || laneState.worktree?.path || '',
                  cadRenderPath: childRun.cadLiveTracker?.lastRenderPath || '',
                });
                if (detected) {
                  let imageUri = null;
                  if (detected.imagePath && fs.existsSync(detected.imagePath)) {
                    try {
                      const st = fs.statSync(detected.imagePath);
                      if (st.isFile() && st.size > 0 && st.size <= 512 * 1024) {
                        const ext = path.extname(detected.imagePath).toLowerCase();
                        const mime = ATTACHMENT_TYPES[ext] || 'image/png';
                        imageUri = `data:${mime};base64,${fs.readFileSync(detected.imagePath).toString('base64')}`;
                      }
                    } catch { /* skip thumbnail */ }
                  }
                  manager.routines?.updateLanePreview(run.runId, lane.id, { ...detected, ...(imageUri ? { imageUri } : {}) });
                }
              }
              if (event.type === 'limit') {
                done({ ok: false, quotaHold: { agent: event.agent || modelId, resetsAt: event.resetsAt || null, reason: event.text || 'Provider quota reached.' } });
              } else if (event.type === 'turn_complete') {
                const lastReply = childRun.chat.messages.findLast((m) => m.role === 'assistant' && !m.compact);
                if (event.interrupted) {
                  done({ ok: false, error: 'Turn interrupted.', noRetry: true });
                } else {
                  done({ ok: true, summary: String(lastReply?.text || '').trim().slice(0, 240) || 'Turn completed.' });
                }
              }
            };
            childRun.routineObservers ||= new Set();
            childRun.routineObservers.add(observer);
            childRun.enqueue({
              id: crypto.randomUUID(),
              text: prompt,
              modelId: modelId || 'auto',
              attachments: [],
              queued: true,
              routineId: run.routineId,
              routineRunId: run.runId,
              routineLaneId: lane.id,
            });
          });
        },
        stopLane(_run, lane) {
          if (!lane?.chatId) return;
          const childRun = manager.runs.get(lane.chatId);
          if (childRun?.turn || childRun?.starting) childRun.interrupt();
        },
        onUpdate(state) {
          manager.reconcileMergedRoutineLanes(state);
          manager.broadcastRoutine(state);
          manager.deps.onActivityChanged?.();
          if (state.status === 'waiting_conflict' && state.supervisor?.enabled && state.supervisor?.autoResolveConflicts !== false) {
            void manager.supervisor?.tick(state.runId, { force: true }).catch(() => {});
          }
          if (routineReducer.TERMINAL_RUN_STATUSES.has(state.status)) {
            manager.supervisor?.stopTimer(state.runId);
            const parentRun = manager.runs.get(state.parentChatId);
            if (parentRun) {
              parentRun.queueChanged();
              setImmediate(() => parentRun.drain());
            }
          }
        },
      },
    });
    for (const existing of this.routines.list()) {
      this.reconcileMergedRoutineLanes(existing);
    }
    return this.routines;
  }

  /** Lazily creates the bounded AI Supervisor (ORCH-01) bound to this manager's routines & child ChatRuns. */
  ensureSupervisor() {
    if (this.supervisor) return this.supervisor;
    const routines = this.ensureRoutines();
    if (!routines) return null;
    const manager = this;
    this.supervisor = new LaneSupervisor({
      routines,
      adapter: {
        inspectLanes: (run, opts) => manager.inspectRoutineLanes(run.runId, opts),
        runSupervisorTurn: ({ run, modelId, prompt, attachments = [] }) => new Promise((resolve) => {
          const supChatId = `sup-${run.runId}`;
          let chat = manager.deps.chatStore.load(supChatId);
          if (!chat) {
            chat = manager.deps.chatStore.save({
              ...manager.deps.chatStore.create(),
              id: supChatId,
              projectId: run.projectId || null,
              title: `Supervisor · ${run.title}`.slice(0, 80),
              forkedFrom: run.parentChatId,
              routineRunId: run.runId,
              routineRole: 'supervisor',
            });
          }
          const supRun = manager.runFor(chat.id, run.projectId || null);
          if (!supRun) return resolve({ ok: false, summary: 'Supervisor chat unavailable.' });
          let settled = false;
          const finish = (out) => {
            if (settled) return;
            settled = true;
            supRun.routineObservers?.delete(obs);
            resolve(out);
          };
          const obs = (event) => {
            if (event.type === 'turn_complete') {
              const lastReply = supRun.chat.messages.findLast((m) => m.role === 'assistant' && !m.compact);
              finish({ ok: !event.interrupted, summary: String(lastReply?.text || '').trim().slice(0, 220) || 'Supervisor checked all lanes.' });
            }
          };
          supRun.routineObservers ||= new Set();
          supRun.routineObservers.add(obs);
          supRun.enqueue({
            id: crypto.randomUUID(),
            text: prompt,
            modelId: modelId || 'gemini:gemini-4-neon-high',
            attachments: attachments.filter((p) => fs.existsSync(p)),
            queued: true,
            routineRunId: run.runId,
          });
        }),
        resolveConflictTurn: ({ run, conflict, modelId }) => new Promise((resolve) => {
          const worktreePath = run.stagingWorktree?.path || run.repoRoot;
          if (!worktreePath) return resolve({ ok: false, resolved: false, summary: 'No staging worktree available.' });
          const resChatId = `resolve-${run.runId}`;
          let chat = manager.deps.chatStore.load(resChatId);
          if (!chat) {
            chat = manager.deps.chatStore.save({
              ...manager.deps.chatStore.create(),
              id: resChatId,
              projectId: run.projectId || null,
              title: `Conflict Resolver · ${run.title}`.slice(0, 80),
              forkedFrom: run.parentChatId,
              routineRunId: run.runId,
              worktree: run.stagingWorktree ? { ...run.stagingWorktree } : undefined,
            });
          }
          const resRun = manager.runFor(chat.id, run.projectId || null);
          if (!resRun) return resolve({ ok: false, resolved: false, summary: 'Resolver chat unavailable.' });
          const filesList = (conflict.files || []).join(', ');
          const prompt = [
            `A merge conflict occurred while merging lane "${conflict.laneId}" (${conflict.branch || 'branch'}) into staging.`,
            filesList ? `Conflicted files: ${filesList}` : '',
            'Inspect the conflict markers in the staging worktree, reconcile both sides preserving intent from all parallel lanes, run `git add` on resolved files, and complete the merge cleanly without destroying unrelated changes.',
          ].filter(Boolean).join('\n\n');
          let settled = false;
          const finish = async (interrupted) => {
            if (settled) return;
            settled = true;
            resRun.routineObservers?.delete(obs);
            let clean = false;
            try {
              const status = await gitTree.execGit(worktreePath, ['status', '--porcelain']);
              clean = !/^(?:UU|AA|DD|AU|UA|DU|UD)\s/m.test(String(status || ''));
            } catch { clean = false; }
            const lastReply = resRun.chat.messages.findLast((m) => m.role === 'assistant' && !m.compact);
            resolve({ ok: !interrupted, resolved: !interrupted && clean, summary: String(lastReply?.text || '').trim().slice(0, 200) });
          };
          const obs = (event) => {
            if (event.type === 'turn_complete') void finish(Boolean(event.interrupted));
          };
          resRun.routineObservers ||= new Set();
          resRun.routineObservers.add(obs);
          resRun.enqueue({
            id: crypto.randomUUID(),
            text: prompt,
            modelId: modelId || 'gemini:gemini-4-neon-high',
            attachments: [],
            queued: true,
            routineRunId: run.runId,
          });
        }),
      },
    });
    return this.supervisor;
  }

  /** Inspects one or all worker lanes of a routine run, returning structured status, latest reply excerpt, and rendered preview snapshot paths. */
  async inspectRoutineLanes(runId, { laneId = null, withSnapshots = true } = {}) {
    const routines = this.ensureRoutines();
    const run = routines?.get(runId);
    if (!run) throw new Error(`Unknown routine run "${runId}".`);
    const lanes = laneId
      ? [run.lanes?.[laneId]].filter(Boolean)
      : Object.values(run.lanes || {});
    if (laneId && !lanes.length) throw new Error(`Unknown lane "${laneId}" in run "${runId}".`);
    const out = [];
    for (const lane of lanes) {
      const childRun = lane.chatId ? this.runs.get(lane.chatId) : null;
      const chat = childRun?.chat || (lane.chatId ? this.deps.chatStore.load(lane.chatId) : null);
      const lastReply = [...(chat?.messages || [])].reverse().find((m) => m.role === 'assistant' && !m.compact);
      let snapshotPath = lane.preview?.imagePath || childRun?.cadLiveTracker?.lastRenderPath || null;
      if (snapshotPath && !fs.existsSync(snapshotPath)) snapshotPath = null;
      out.push({
        id: lane.id,
        title: lane.title,
        status: lane.status,
        model: lane.model,
        chatId: lane.chatId,
        branch: lane.worktree?.branch || null,
        worktreePath: lane.worktree?.path || null,
        currentTool: lane.currentTool || null,
        changedFiles: lane.changedFiles || [],
        violations: lane.violations || [],
        preview: lane.preview ? { kind: lane.preview.kind, label: lane.preview.label, path: lane.preview.path, url: lane.preview.url, status: lane.preview.status, detail: lane.preview.detail } : null,
        snapshotPath: withSnapshots ? snapshotPath : null,
        lastExcerpt: String(lastReply?.text || lane.summary || '').trim().slice(0, 600),
        steers: lane.steers || [],
        handoffs: lane.handoffs || [],
      });
    }
    return laneId ? out[0] : out;
  }

  /** Injects a live steering instruction into a worker lane's child ChatRun. */
  async steerRoutineLane(runId, laneId, { prompt = '', by = 'user', interrupt = false } = {}) {
    const routines = this.ensureRoutines();
    const run = routines?.get(runId);
    const lane = run?.lanes?.[laneId];
    const clean = String(prompt || '').trim();
    if (!run || !lane) throw new Error(`Unknown lane "${laneId}" in run "${runId}".`);
    if (!clean) throw new Error('Steer instruction cannot be empty.');
    let chatId = lane.chatId;
    if (!chatId) {
      const created = this.deps.chatStore.save({
        ...this.deps.chatStore.create(),
        projectId: run.projectId || null,
        title: `${run.title} · ${lane.title}`.slice(0, 80),
        forkedFrom: run.parentChatId,
        routineRunId: run.runId,
        routineLaneId: lane.id,
        ...(lane.worktree ? { worktree: { ...lane.worktree }, gitBranch: lane.worktree.branch } : {}),
      });
      chatId = created.id;
    }
    const childRun = this.runFor(chatId, run.projectId || null);
    if (!childRun) throw new Error(`Could not open child chat for lane "${laneId}".`);
    if (interrupt && (childRun.turn || childRun.starting)) childRun.interrupt();
    childRun.enqueue({
      id: crypto.randomUUID(),
      text: `[Live Steer from ${by}]\n${clean}`,
      modelId: lane.model || run.routine?.defaults?.model || 'auto',
      attachments: [],
      queued: true,
      routineId: run.routineId,
      routineRunId: run.runId,
      routineLaneId: lane.id,
    });
    routines.recordLaneSteer(runId, laneId, { by, prompt: clean });
    return { ok: true, runId, laneId, chatId, steered: true };
  }

  /** Packages context (summary, changed files, preview snapshot) from one lane and injects it into a sibling lane. */
  async handoffRoutineLane(runId: string, { fromLaneId, toLaneId, note = '' }: AnyRecord = {}) {
    const routines = this.ensureRoutines();
    const run = routines?.get(runId);
    const fromLane = run?.lanes?.[fromLaneId];
    const toLane = run?.lanes?.[toLaneId];
    if (!run || !fromLane || !toLane) throw new Error(`Invalid lane handoff "${fromLaneId}" → "${toLaneId}" in run "${runId}".`);
    if (fromLaneId === toLaneId) throw new Error('Source and target lanes must be different.');
    const inspected = await this.inspectRoutineLanes(runId, { laneId: fromLaneId, withSnapshots: true });
    const prompt = buildLaneHandoffPrompt({
      fromLane,
      toLane,
      note,
      summary: inspected?.lastExcerpt || fromLane.summary || '',
      changedFiles: fromLane.changedFiles || [],
      preview: fromLane.preview || null,
    });
    const attachments = inspected?.snapshotPath && fs.existsSync(inspected.snapshotPath) ? [inspected.snapshotPath] : [];
    let chatId = toLane.chatId;
    if (!chatId) {
      const created = this.deps.chatStore.save({
        ...this.deps.chatStore.create(),
        projectId: run.projectId || null,
        title: `${run.title} · ${toLane.title}`.slice(0, 80),
        forkedFrom: run.parentChatId,
        routineRunId: run.runId,
        routineLaneId: toLane.id,
        ...(toLane.worktree ? { worktree: { ...toLane.worktree }, gitBranch: toLane.worktree.branch } : {}),
      });
      chatId = created.id;
    }
    const childRun = this.runFor(chatId, run.projectId || null);
    if (!childRun) throw new Error(`Could not open child chat for lane "${toLaneId}".`);
    childRun.enqueue({
      id: crypto.randomUUID(),
      text: prompt,
      modelId: toLane.model || run.routine?.defaults?.model || 'auto',
      attachments,
      queued: true,
      routineId: run.routineId,
      routineRunId: run.runId,
      routineLaneId: toLane.id,
    });
    routines.recordLaneHandoff(runId, { fromLaneId, toLaneId, note: note || `Context from ${fromLane.title || fromLaneId}` });
    return { ok: true, runId, fromLaneId, toLaneId, attachments: attachments.length };
  }

  /** Marks merged routine lane chats with `mergedInto` so #treeBtn and Versions & History drop merged worktrees from the active count. */
  reconcileMergedRoutineLanes(state) {
    if (!state?.parentChatId || !state.lanes) return;
    let changed = false;
    for (const lane of Object.values(state.lanes) as AnyRecord[]) {
      if (lane?.status !== 'merged' || !lane.chatId) continue;
      const child = this.deps.chatStore.load(lane.chatId);
      if (!child || child.mergedInto) continue;
      child.mergedInto = state.parentChatId;
      child.mergedAt = state.updatedAt || new Date().toISOString();
      if (child.worktree?.managed && (!child.worktree.path || !fs.existsSync(child.worktree.path))) {
        delete child.worktree;
      }
      this.deps.chatStore.save(child);
      const liveChild = this.runs.get(child.id);
      if (liveChild) {
        liveChild.chat.mergedInto = child.mergedInto;
        liveChild.chat.mergedAt = child.mergedAt;
        if (!child.worktree) delete liveChild.chat.worktree;
      }
      changed = true;
    }
    if (changed) {
      this.deps.notifyHistory?.();
    }
  }

  /** Pushes live routine snapshots to hosts showing the parent chat or any lane chat. */
  broadcastRoutine(state) {
    const laneChatIds = new Set((Object.values(state.lanes || {}) as AnyRecord[]).map((l) => l.chatId).filter(Boolean));
    for (const host of this.hosts) {
      if (host.panelDisposed) continue;
      if (host.chat?.id === state.parentChatId || laneChatIds.has(host.chat?.id)) {
        host.panel.webview.postMessage({ type: 'routineSnapshot', chatId: state.parentChatId, run: state });
      }
    }
  }

  /** Streams live worker-lane events into the parent chat's Agents panel. */
  broadcastRoutineLaneEvent(parentChatId, runId, laneId, event) {
    for (const host of this.hosts) {
      if (host.panelDisposed) continue;
      if (host.chat?.id === parentChatId) {
        host.panel.webview.postMessage({ type: 'routineLaneEvent', chatId: parentChatId, runId, laneId, event, at: Date.now() });
      }
    }
  }

  /** True when switching to `chatId` can be served from memory without reading disk. */
  hasWarmChat(chatId) {
    return Boolean(chatId && (this.runs.has(chatId) || this.idleChats.has(chatId)));
  }

  /** Keeps a flushed idle chat (with messages or an active draft) decoded in a bounded LRU so switching back is instant. */
  cacheIdleChat(chat) {
    const hasContent = (Array.isArray(chat?.messages) && chat.messages.length > 0) || Boolean(chat?.draft || chat?.draftAttachments?.length);
    if (!chat?.id || !hasContent) return;
    const meta = this.deps.chatStore.fileMeta?.(chat.id);
    if (!meta?.file || !meta.stamp || !(meta.bytes > 0) || meta.bytes > IDLE_CHAT_CACHE_BYTES) return;
    this.evictIdleChat(chat.id);
    this.idleChats.set(chat.id, { chat, file: meta.file, stamp: meta.stamp, bytes: meta.bytes });
    this.idleChatBytes += meta.bytes;
    while (this.idleChats.size > IDLE_CHAT_CACHE_MAX || (this.idleChatBytes > IDLE_CHAT_CACHE_BYTES && this.idleChats.size > 1)) {
      const oldestId = this.idleChats.keys().next().value;
      if (oldestId === undefined) break;
      this.evictIdleChat(oldestId);
    }
  }

  /** Claims a cached idle chat if its on-disk snapshot has not changed since it was parked, else returns null. */
  takeIdleChat(chatId) {
    const entry = this.idleChats.get(chatId);
    if (!entry) return null;
    this.evictIdleChat(chatId);
    if (this.deps.chatStore.recovery?.deleted(entry.file)) return null;
    const meta = this.deps.chatStore.fileMeta?.(chatId);
    if (!meta || meta.stamp !== entry.stamp) return null;
    return entry.chat;
  }

  evictIdleChat(chatId) {
    const existing = this.idleChats.get(chatId);
    if (!existing) return;
    this.idleChats.delete(chatId);
    this.idleChatBytes = Math.max(0, this.idleChatBytes - existing.bytes);
  }

  clearIdleChats() {
    this.idleChats.clear();
    this.idleChatBytes = 0;
  }

  /** The window already showing `chatId`, if any (an editor tab before the sidebar). */
  hostFor(chatId) {
    return [...this.hosts].reverse().find((host) => host.chat.id === chatId) || null;
  }

  buildRun(chat: ExtensionChat, chatId?: string, projectId?: string | null, { activeDaemonSession = null }: { activeDaemonSession?: AnyRecord | null } = {}) {
    if (!chat) return null;
    if (ownedByAnotherHost(chat)) {
      void vscode.window.showInformationMessage('This chat is running in another IDE window. Continue it there, or open a new chat here.');
      return null;
    }
    const daemonSession = activeDaemonSession || this.activeDaemonSessions?.get(chat.id) || null;
    let scoped: AnyRecord = {};
    if (this.deps.projects) {
      if (!chatId) { chat.projectId = projectId || null; this.deps.chatStore.save(chat); }
      scoped = this.projectDeps(chat.projectId, chat.worktree);
      if (chat.projectRoot !== scoped.workspaceDir) {
        chat.sessions = {};
        chat.projectRoot = scoped.workspaceDir;
        this.deps.chatStore.save(chat);
      }
    }
    const run = new ChatRun(chat, { ...this.deps, ...scoped, chatWindowManager: this, activeDaemonSession: daemonSession });
    this.runs.set(chat.id, run);
    if (daemonSession) {
      this.activeDaemonSessions?.delete(chat.id);
      void run.reattachDaemonSession(daemonSession);
    }
    if (!chat.workContext) run.considerWorkContext({ initial: true });
    return run;
  }

  /** The live run for `chatId` (it may be streaming in the background), else one loaded from disk. Null id: a fresh chat. */
  runFor(chatId, projectId = this.selectedProjectId ?? this.deps.defaultProjectId) {
    if (chatId && this.runs.has(chatId)) {
      const cached = this.runs.get(chatId);
      const context = this.deps.projects?.context(cached.chat.projectId, { allowMissing: true, worktree: cached.chat.worktree });
      if (!context || context.workspaceDir === cached.deps.workspaceDir || cached.state || cached.starting || cached.remote) return cached;
      const hosts = [...cached.hosts];
      cached.streamEngine.dispose(); cached.chat.sessions = {}; cached.save(); this.runs.delete(chatId);
      const replacement = this.runFor(chatId);
      for (const host of hosts) host.attach(replacement);
      return replacement;
    }
    const chat = chatId ? (this.takeIdleChat(chatId) || this.deps.chatStore.load(chatId)) : this.deps.chatStore.create();
    return this.buildRun(chat, chatId, projectId);
  }

  /** Non-blocking counterpart to `runFor` for cold chat switches. */
  async runForAsync(chatId, projectId = this.selectedProjectId ?? this.deps.defaultProjectId) {
    if (!chatId || this.runs.has(chatId)) return this.runFor(chatId, projectId);
    const warm = this.takeIdleChat(chatId);
    if (warm) return this.buildRun(warm, chatId, projectId);
    const chat = typeof this.deps.chatStore.loadAsync === 'function'
      ? await this.deps.chatStore.loadAsync(chatId)
      : this.deps.chatStore.load(chatId);
    if (this.runs.has(chatId)) return this.runFor(chatId, projectId);
    return this.buildRun(chat, chatId, projectId);
  }
  refreshWorkContexts() {
    if (!this.deps.routing?.workContext?.enabled()) return;
    // Seed only the visible recent tiles, using the normal privacy, confidence and budget guards.
    for (const session of this.deps.chatStore.list().filter(session => !session.empty).slice(0, 5)) {
      const live = this.runs.get(session.id);
      if (live) {
        if (!live.chat.workContext) live.considerWorkContext({ initial: true });
      } else if (!session.workContext) {
        this.runFor(session.id); // buildRun requests a classification only when one is missing.
      }
    }
  }

  recoverCrashedChats(activeDaemonSessions: Map<string, AnyRecord> | null = null) {
    const activeMap = activeDaemonSessions instanceof Map
      ? activeDaemonSessions
      : (this.activeDaemonSessions instanceof Map ? this.activeDaemonSessions : new Map());
    if (activeDaemonSessions instanceof Map) {
      this.activeDaemonSessions = new Map(activeDaemonSessions);
    }
    for (const { id, recoveryPending } of this.deps.chatStore.list()) {
      const daemonSession = activeMap.get(id) || null;
      if (!recoveryPending && !daemonSession) continue;
      try {
        let run = this.runs.get(id);
        if (!run) {
          const chat = this.deps.chatStore.load(id);
          if (!chat || ownedByAnotherHost(chat)) continue;
          run = this.buildRun(chat, id, undefined, { activeDaemonSession: daemonSession });
        } else if (daemonSession && !run._reattachedDaemon && !run.turn) {
          this.activeDaemonSessions?.delete(id);
          void run.reattachDaemonSession(daemonSession);
        }
        if (daemonSession) continue;
        if (run && run.queue.length) void run.drain();
        else if (run) this.release(run);
      }
      catch (error) { log.error('queue', 'Could not restore a crashed chat:', error); }
    }
  }
  projectDeps(id, worktree = null) {
    const context = this.deps.projects.context(id, { allowMissing: true, worktree });
    const config = () => vscode.workspace.getConfiguration('aiChatPanel', vscode.Uri.file(context.workspaceDir));
    return { ...context,
      getModels: () => { const models = config().get('models', {}); return Object.fromEntries(providers.ids().map(agent => [agent, models[agent] || defaultModel(agent)?.model])); },
      getPermissionMode: () => config().get('permissionMode', 'fullAccess'),
      slashCommands: new SlashCommandCatalog({ codexCommands: this.deps.codexCommands, workspaceDir: context.workspaceDir, cacheFile: path.join(context.sessionDir, 'slash-commands.json') }),
    };
  }
  /** A chat nothing has happened in yet: no messages, queue, running work or scheduled prompt that would stay behind in the old project. */
  isUntouched(run) {
    const scheduled = this.deps.schedulerQueue?.tasks.some(task => task.chatId === run.chat.id && !['done', 'cancelled'].includes(task.status));
    return !run.chat.messages.length && !run.queue.length && !run.turn && !run.starting && !run.remote && !run.streamEngine.hasBackgroundAgents && !scheduled;
  }
  bindProject(run, projectId) {
    if (run.chat.projectId && !this.isUntouched(run)) throw new Error('An existing conversation cannot be moved between projects. Open a new chat instead.');
    const context = this.deps.projects.context(projectId);
    const copies = new Map();
    const copyFiles = files => (files || []).map(file => {
      if (copies.has(file)) return copies.get(file);
      if (!fs.existsSync(file)) return file;
      const target = path.join(context.attachmentsDir, `${crypto.randomUUID()}_${path.basename(file)}`);
      fs.copyFileSync(file, target); copies.set(file, target); return target;
    });
    for (const message of run.chat.messages) if (message.attachments) message.attachments = copyFiles(message.attachments);
    for (const turn of run.queue) turn.attachments = copyFiles(turn.attachments);
    run.chat.projectId = projectId;
    run.chat.projectRoot = context.workspaceDir;
    run.chat.sessions = {};
    run.chat.turnQueue = run.queueState();
    run.save(); run.streamEngine.dispose(); this.runs.delete(run.chat.id);
    return this.runFor(run.chat.id);
  }

  /**
   * Deliberate cross-project chat relocation (rail drag-and-drop or "Move to project…" menu, UI-05).
   * Enforces strict guardrails atomically across the chat (and its fork family), copies attachments non-destructively,
   * clears native CLI sessions so the next turn starts in the new cwd with handoff briefing, pauses queued prompts,
   * and returns an opaque host-owned Undo token that restores the exact previous state while untouched.
   */
  moveChatToProject(chatId, targetProjectId) {
    if (!chatId || !targetProjectId) return { ok: false, error: 'Pick a project to move this chat into.' };
    let targetContext;
    try { targetContext = this.deps.projects.context(targetProjectId); }
    catch { return { ok: false, error: 'That project’s folder is unavailable.' }; }

    const raw = this.listRawChats();
    const families = chatFamilies.collapseForkFamilies(raw, Date.now());
    const family = families.find((f) => f.id === chatId || (Array.isArray(f.branchIds) && f.branchIds.includes(chatId)));
    const memberIds = Array.isArray(family?.branchIds) && family.branchIds.length ? family.branchIds : [chatId];

    // Load and validate every member before mutating anything.
    const members = [];
    for (const id of memberIds) {
      const liveRun = this.runs.get(id) || null;
      const chat = liveRun ? liveRun.chat : this.deps.chatStore.load(id);
      if (!chat) return { ok: false, error: 'Chat could not be loaded.' };
      if (chat.projectId === targetProjectId && memberIds.length === 1) return { ok: false, error: `Already in ${targetContext.project.name}.` };
      if (ownedByAnotherHost(chat)) return { ok: false, error: 'Chat is active in another IDE window.' };
      if (liveRun && (liveRun.turn || liveRun.starting || liveRun.waitingQuestion || liveRun.remote || liveRun.externalCodexTurn || liveRun.streamEngine?.hasBackgroundAgents)) {
        return { ok: false, error: liveRun.waitingQuestion ? 'Answer the pending question before moving.' : 'Wait for the running turn to finish.' };
      }
      if (chat.worktree?.path || chat.worktree?.branch) {
        return { ok: false, error: 'Remove the worktree (/worktree remove) before moving this chat.' };
      }
      const hasScheduled = (this.deps.schedulerQueue?.tasks || []).some((t) => t.chatId === id && !['done', 'cancelled'].includes(t.status));
      if (hasScheduled) return { ok: false, error: 'Clear scheduled prompts before moving this chat.' };
      members.push({ id, liveRun, chat });
    }
    if (members.every((m) => m.chat.projectId === targetProjectId)) return { ok: false, error: `Already in ${targetContext.project.name}.` };

    const copies = new Map();
    const copyPath = (file) => {
      if (typeof file !== 'string') return file;
      if (copies.has(file)) return copies.get(file);
      if (!fs.existsSync(file)) return file;
      fs.mkdirSync(targetContext.attachmentsDir, { recursive: true });
      const target = path.join(targetContext.attachmentsDir, `${crypto.randomUUID()}_${path.basename(file)}`);
      fs.copyFileSync(file, target);
      copies.set(file, target);
      return target;
    };
    const copyList = (files) => (files || []).map((file) => (
      typeof file === 'string' ? copyPath(file)
        : file && typeof file.path === 'string' ? { ...file, path: copyPath(file.path) }
          : file
    ));

    const undoSnapshots = [];
    for (const { id, liveRun, chat } of members) {
      const msgAtts = (chat.messages || []).map((m) => (Array.isArray(m.attachments) ? JSON.parse(JSON.stringify(m.attachments)) : null));
      const draftAtts = Array.isArray(chat.draftAttachments) ? JSON.parse(JSON.stringify(chat.draftAttachments)) : null;
      const queueAtts = (liveRun ? liveRun.queue : (chat.turnQueue?.turns || [])).map((t) => (Array.isArray(t.attachments) ? JSON.parse(JSON.stringify(t.attachments)) : null));
      const undoFlags = (chat.messages || []).map((m) => (m.undo ? Boolean(m.undone) : null));
      undoSnapshots.push({
        id,
        prevProjectId: chat.projectId || null,
        prevProjectRoot: chat.projectRoot || null,
        prevSessions: JSON.parse(JSON.stringify(chat.sessions || {})),
        prevCodexSync: chat.codexSync ? JSON.parse(JSON.stringify(chat.codexSync)) : null,
        prevQueuePaused: liveRun ? Boolean(liveRun.queuePaused) : Boolean(chat.turnQueue?.paused),
        msgAtts, draftAtts, queueAtts, undoFlags,
        msgCount: (chat.messages || []).length,
      });

      for (const m of chat.messages || []) {
        if (Array.isArray(m.attachments)) m.attachments = copyList(m.attachments);
        if (m.undo && !m.undone) m.undone = true; // never revert files in the old repo from the new project
      }
      if (Array.isArray(chat.draftAttachments)) {
        chat.draftAttachments = chat.draftAttachments.map((att) => (att?.path ? { ...att, path: copyList([att.path])[0] } : att));
      }
      const turns = liveRun ? liveRun.queue : (chat.turnQueue?.turns || []);
      for (const t of turns) if (Array.isArray(t.attachments)) t.attachments = copyList(t.attachments);
      if (turns.length) {
        if (liveRun) liveRun.queuePaused = true;
        if (chat.turnQueue) chat.turnQueue.paused = true;
      }

      chat.projectId = targetContext.project.id;
      chat.projectRoot = targetContext.workspaceDir;
      chat.sessions = {};
      chat.codexSync = null;
      if (liveRun) {
        chat.turnQueue = liveRun.queueState();
        const hosts = [...liveRun.hosts];
        liveRun.save();
        liveRun.streamEngine.dispose();
        this.runs.delete(id);
        const rebuilt = this.runFor(id);
        for (const host of hosts) host.attach(rebuilt);
      } else {
        this.deps.chatStore.save(chat);
      }
    }

    this.moveUndoRecords ||= new Map();
    const token = `mv-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    this.moveUndoRecords.set(token, { token, targetProjectId, members: undoSnapshots, at: Date.now() });
    if (this.moveUndoRecords.size > 10) {
      const oldest = this.moveUndoRecords.keys().next().value;
      this.moveUndoRecords.delete(oldest);
    }
    this.deps.notifyHistory?.();
    const primary = members.find((m) => m.id === chatId)?.chat || members[0].chat;
    return {
      ok: true,
      token,
      chatId,
      projectId: targetContext.project.id,
      targetName: targetContext.project.name,
      title: primary.title || 'Chat',
      movedCount: members.length,
    };
  }

  /** Restores a cross-project chat move (including original CLI sessions and attachment paths) if no turn has run yet. */
  undoChatProjectMove(token) {
    const rec = this.moveUndoRecords?.get(token);
    if (!rec) return { ok: false, error: 'Move undo has expired.' };
    this.moveUndoRecords.delete(token);
    for (const snap of rec.members) {
      const liveRun = this.runs.get(snap.id) || null;
      const chat = liveRun ? liveRun.chat : this.deps.chatStore.load(snap.id);
      if (!chat) return { ok: false, error: 'Chat no longer exists.' };
      if (liveRun && (liveRun.turn || liveRun.starting)) return { ok: false, error: 'A turn is already running in the new project.' };
      if ((chat.messages || []).length !== snap.msgCount) return { ok: false, error: 'A turn already ran in the new project; drag it back instead.' };
    }
    for (const snap of rec.members) {
      const liveRun = this.runs.get(snap.id) || null;
      const chat = liveRun ? liveRun.chat : this.deps.chatStore.load(snap.id);
      chat.projectId = snap.prevProjectId;
      chat.projectRoot = snap.prevProjectRoot;
      chat.sessions = snap.prevSessions;
      chat.codexSync = snap.prevCodexSync;
      (chat.messages || []).forEach((m, i) => {
        if (snap.msgAtts[i]) m.attachments = snap.msgAtts[i];
        if (snap.undoFlags[i] !== null) m.undone = snap.undoFlags[i];
      });
      if (snap.draftAtts !== null) chat.draftAttachments = snap.draftAtts;
      const turns = liveRun ? liveRun.queue : (chat.turnQueue?.turns || []);
      turns.forEach((t, i) => { if (snap.queueAtts[i]) t.attachments = snap.queueAtts[i]; });
      if (liveRun) {
        liveRun.queuePaused = snap.prevQueuePaused;
        chat.turnQueue = liveRun.queueState();
        const hosts = [...liveRun.hosts];
        liveRun.save();
        liveRun.streamEngine.dispose();
        this.runs.delete(snap.id);
        const rebuilt = this.runFor(snap.id);
        for (const host of hosts) host.attach(rebuilt);
      } else {
        if (chat.turnQueue) chat.turnQueue.paused = snap.prevQueuePaused;
        this.deps.chatStore.save(chat);
      }
    }
    this.deps.notifyHistory?.();
    return { ok: true };
  }

  /** Keeps at most `maxWarm` idle warm CLI sessions (agy / Codex) across all chats so background chats don't hoard RAM. */
  pruneWarmSessions(keepRun = null, maxWarm = 1) {
    const idle = [...this.runs.values()]
      .filter((run) => !run.turn && !run.starting && run.streamEngine?.hasIdleWarm?.())
      .sort((a, b) => (b === keepRun ? 1 : 0) - (a === keepRun ? 1 : 0) || (b.streamEngine.lastWarmAt || 0) - (a.streamEngine.lastWarmAt || 0));
    let closed = 0;
    for (const run of idle.slice(maxWarm)) {
      if (run.streamEngine.releaseIdleWarm()) closed++;
    }
    return closed;
  }

  /** Forgets a run nobody is watching and that has nothing left to do. */
  release(run, { cache = true, deferCleanup = false } = {}) {
    // A chat under Remote Control stays alive with no window: the phone is still driving it.
    // Nor is one whose background agents are still working: disposing the engine would kill them mid-task.
    if (!run.host && !run.turn && !run.starting && !run.titlePending && !run.queue.length && !run.remote && !run.streamEngine.hasBackgroundAgents && !run.connectionRetry && this.runs.get(run.chat.id) === run) {
      run.revokeCtlEnv?.();
      run.streamEngine.dispose();
      this.deps.chatStore.flush(run.chat.id); // persist pending edits; an unchanged chat needs no full snapshot write
      this.runs.delete(run.chat.id);
      if (cache) this.cacheIdleChat(run.chat);
      if (deferCleanup) this.scheduleCleanupEmptyChats();
      else this.cleanupEmptyChats();
    }
  }

  /** Releases a previously attached run on the next turn so switching to another chat paints first. */
  releaseDeferred(run) {
    setImmediate(() => this.release(run, { cache: true, deferCleanup: true }));
  }

  scheduleCleanupEmptyChats() {
    if (this.cleanupTimer) return;
    this.cleanupTimer = setTimeout(() => {
      this.cleanupTimer = null;
      this.cleanupEmptyChats();
    }, 50);
    this.cleanupTimer.unref?.();
  }

  /** Remove empty history left by older versions, after loading scheduled prompts from disk. */
  async pruneEmptyChats() {
    const tasks = await this.deps.schedulerQueue?.getQueue() || [];
    this.cleanupEmptyChats(tasks);
  }

  /** Drafts survive while visible in the rail; live and scheduled work always survives. */
  cleanupEmptyChats(tasks = this.deps.schedulerQueue?.tasks || []) {
    const projectOf = this.deps.projects?.resolver();
    const raw = this.deps.chatStore.list(projectOf);
    const sessions = this.listChats(raw);
    // A smaller display limit should not discard drafts that would otherwise be kept; keep top railChats per project too.
    const pinned = sessions.filter(session => session.pinned);
    const limit = Math.max(railLimits().chats || Infinity, pinned.length);
    const perProjectLimit = Math.max(railLimits().chats || Infinity, RAIL_LIMIT_DEFAULTS.railChats);
    const recent = new Set([
      ...sessions.slice(0, limit).map(session => session.id),
      ...sessions.filter(session => !session.pinned).slice(0, RAIL_LIMIT_DEFAULTS.railChats).map(session => session.id),
    ]);
    const byProject = new Map();
    for (const session of sessions) {
      const key = session.projectId || '__unassigned__';
      const bucket = byProject.get(key) || [];
      if (bucket.length < perProjectLimit || session.pinned) {
        bucket.push(session.id);
        recent.add(session.id);
        byProject.set(key, bucket);
      }
    }
    const keep = new Set([
      ...this.runs.keys(),
      this.sidebar?.chat.id || this.deps.sidebarState?.get(SIDEBAR_CHAT_KEY),
      ...tasks.filter(task => !['done', 'cancelled'].includes(task.status)).map(task => task.chatId),
    ]);
    let removed = false;
    for (const session of raw) {
      if (!session.empty || keep.has(session.id) || (session.hasTypedMessage && recent.has(session.id))) continue;
      this.deps.chatStore.delete(session.id);
      this.recentSelections.delete(session.id);
      removed = true;
    }
    if (removed) {
      void this.pruneFolders();
      this.notifyOpenChanged();
    }
  }

  /** Flat list of all visible chats before collapsing fork families. */
  listRawChats(rawSessions = null) {
    const live = new Map([...this.runs.values()].filter((run) => run.state).map((run) => [run.chat.id, run.state]));
    const now = Date.now();
    for (const [id, leftAt] of this.recentSelections) if (now - leftAt >= ACTIVE_WINDOW_MS) this.recentSelections.delete(id);
    const selectedId = this.sidebar?.chat.id;
    const activeId = selectedId || this.activeHost?.chat.id;
    const openIds = new Set([...this.hosts].map((host) => host.chat.id));
    const scheduledIds = new Set((this.deps.schedulerQueue?.tasks || []).filter(task => !['done', 'cancelled'].includes(task.status)).map(task => task.chatId));
    // Keep `open` for existing consumers; the rail uses the sidebar's single `selected` chat.
    const projectOf = this.deps.projects?.resolver();
    const sessions = (rawSessions || this.deps.chatStore.list(projectOf)).filter(session => !session.empty || session.hasTypedMessage || session.id === activeId || this.runs.get(session.id)?.starting || live.has(session.id) || scheduledIds.has(session.id));
    const pins = this.chatPins();
    // One registry read per listing: projects.get() re-reads and verifies projects.json on every call (4 calls per chat per refresh).
    const projectNames = new Map((this.deps.projects?.list() || []).map((project) => [project.id, project.name]));
    return markActive(sessions, live, now).map((session) => ({
      ...session,
      projectName: projectNames.get(session.projectId) || (this.deps.projects ? 'Choose project' : null),
      // Every project the chat worked in, the latest first; the chat's own project stands in until a tool has touched a file.
      projectNames: [...new Set([...session.touchedProjectIds, session.projectId])].map(id => projectNames.get(id)).filter(Boolean),
      open: openIds.has(session.id),
      selected: session.id === selectedId,
      scheduled: scheduledIds.has(session.id),
      recentUntil: this.recentSelections.has(session.id) ? this.recentSelections.get(session.id) + ACTIVE_WINDOW_MS : null,
      // Pinned chats stay on top of the rail and of Manage Chats, in the order they were pinned.
      pinned: pins.includes(session.id),
      pinOrder: pins.indexOf(session.id),
    }));
  }

  /** History in rail order: strictly one representative per fork family, sorted by pin, selection, activity, and recency. */
  listChats(rawSessions = null) {
    return chatFamilies.collapseForkFamilies(this.listRawChats(rawSessions), Date.now());
  }

  /**
   * Searches every chat's user prompts and AI replies (never tool outputs/thoughts) and maps branch matches
   * onto their collapsed Manage Chats representative id.
   */
  async searchHistory(query, { signal = null } = {}) {
    const clean = String(query || '').trim().slice(0, 500);
    if (!clean) return {};
    const liveChats = new Map();
    for (const [id, run] of this.runs) if (run?.chat) liveChats.set(id, run.chat);
    const rawMatches = await this.deps.chatStore.searchMessages(clean, { liveChats, signal });
    if (signal?.aborted) return {};
    const sessions = this.listChats();
    const matches = {};
    for (const session of sessions) {
      let hit = rawMatches.get(session.id) || null;
      if (!hit && Array.isArray(session.branchIds)) {
        for (const branchId of session.branchIds) {
          const branchHit = rawMatches.get(branchId);
          if (branchHit) { hit = branchHit; break; }
        }
      }
      if (hit) matches[session.id] = hit;
    }
    return matches;
  }

  /** The pinned chats' ids, oldest pin first. */
  chatPins() {
    const saved = this.deps.chatPinStore?.get();
    return Array.isArray(saved) ? saved.filter((id, index) => typeof id === 'string' && saved.indexOf(id) === index) : [];
  }

  /** Pins a chat (and its fork family) to the top of the rail's Recent list and of Manage Chats, or unpins the family. */
  async pinChat(id, pinned) {
    if (typeof id !== 'string' || typeof pinned !== 'boolean' || !this.deps.chatPinStore) return;
    // Pins of deleted chats are dropped on the way; unpinning clears every member of the fork family.
    const allChats = this.deps.chatStore.list();
    const existing = new Set(allChats.map(session => session.id));
    const familyIds = new Set(chatFamilies.familyMembers(allChats, id).map(session => session.id));
    familyIds.add(id);
    const ids = this.chatPins().filter(pinId => !familyIds.has(pinId) && existing.has(pinId));
    if (pinned && existing.has(id)) ids.push(id);
    try { await this.deps.chatPinStore.set(ids); } catch (error) { require('./lib/log.ts').error('chat pins', 'Could not save the pinned chats:', error); return; }
    this.deps.notifyHistory();
  }

  /** Normalized chat folders, keeping only chats that still exist and remapping fork families to their active representative. */
  listFolders() {
    const raw = this.listRawChats();
    const existing = new Set(this.deps.chatStore.list().map(session => session.id));
    const normalized = chatFolders.normalizeFolders(this.deps.chatFolderStore?.get(), existing);
    const collapsed = chatFamilies.collapseForkFamilies(raw, Date.now());
    return chatFamilies.remapFoldersToFamilies(normalized, raw, collapsed);
  }

  async saveFolders(folders) {
    if (!this.deps.chatFolderStore) return false;
    try { await this.deps.chatFolderStore.set(folders); } catch (error) { require('./lib/log.ts').error('chat folders', 'Could not save chat folders:', error); return false; }
    this.deps.notifyHistory();
    return true;
  }

  async createChatFolder(name, chatIds = []) {
    const existing = new Set(this.deps.chatStore.list().map(session => session.id));
    const { folders, folder } = chatFolders.createFolder(this.deps.chatFolderStore?.get(), name, chatIds, existing);
    if (!folder) return null;
    return await this.saveFolders(folders) ? folder : null;
  }

  async renameChatFolder(id, name) {
    if (typeof id !== 'string' || !id) return;
    const folders = chatFolders.renameFolder(this.listFolders(), id, name);
    await this.saveFolders(folders);
  }

  async deleteChatFolder(id) {
    if (typeof id !== 'string' || !id) return;
    const folders = chatFolders.deleteFolder(this.listFolders(), id);
    await this.saveFolders(folders);
  }

  async pinChatFolder(id, pinned) {
    if (typeof id !== 'string' || typeof pinned !== 'boolean') return;
    const folders = chatFolders.pinFolder(this.listFolders(), id, pinned);
    await this.saveFolders(folders);
  }

  async setChatFolder(chatId, folderId) {
    if (typeof chatId !== 'string' || !chatId) return;
    const existing = new Set(this.deps.chatStore.list().map(session => session.id));
    const folders = chatFolders.setChatFolder(this.listFolders(), chatId, typeof folderId === 'string' && folderId ? folderId : null, existing);
    await this.saveFolders(folders);
  }

  async pickChatCategory(id) {
    if (typeof id !== 'string' || !id) return;
    const run = this.runs.get(id);
    const chat = run?.chat || this.deps.chatStore.load(id);
    if (!chat) return;
    const { CHAT_ICON_OPTIONS } = require('./lib/work-context.ts');
    const choice = await vscode.window.showQuickPick([{ label: 'Automatic', id: null }, ...CHAT_ICON_OPTIONS], { placeHolder: 'Choose this chat’s work category' });
    if (!choice) return;
    if (choice.id) chat.workContext = { version: 1, categoryId: choice.id, manual: true, updatedAt: new Date().toISOString() };
    else delete chat.workContext;
    if (run) { run.save(); if (!choice.id) run.considerWorkContext({ initial: true }); }
    else this.deps.chatStore.save(chat);
    this.deps.notifyHistory();
  }

  async setFolderChats(id, chatIds) {
    if (typeof id !== 'string' || !id || !Array.isArray(chatIds)) return;
    const existing = new Set(this.deps.chatStore.list().map(session => session.id));
    const folders = chatFolders.setFolderChats(this.listFolders(), id, chatIds, existing);
    await this.saveFolders(folders);
  }

  async pruneFolders() {
    if (!this.deps.chatFolderStore) return;
    const existing = new Set(this.deps.chatStore.list().map(session => session.id));
    const { folders, changed } = chatFolders.pruneDeletedChats(this.deps.chatFolderStore.get(), existing);
    if (!changed) return;
    try { await this.deps.chatFolderStore.set(folders); } catch (error) { require('./lib/log.ts').error('chat folders', 'Could not prune chat folders:', error); }
  }

  /** Normalized project folders, keeping only projects that still exist. */
  listProjectFolders() {
    const existing = new Set((this.deps.projects?.list() || []).map(project => project.id));
    return projectFolders.normalizeFolders(this.deps.projectFolderStore?.get(), existing);
  }

  async saveProjectFolders(folders) {
    if (!this.deps.projectFolderStore) return false;
    try { await this.deps.projectFolderStore.set(folders); } catch (error) { require('./lib/log.ts').error('project folders', 'Could not save project folders:', error); return false; }
    for (const host of this.hosts) host.postProject();
    return true;
  }

  async createProjectFolder(name, projectIds = [], parentId = null, tidy = null) {
    const existing = new Set((this.deps.projects?.list() || []).map(project => project.id));
    const { folders, folder } = projectFolders.createFolder(this.deps.projectFolderStore?.get(), name, projectIds, existing, Date.now(), typeof parentId === 'string' && parentId ? parentId : null);
    if (!folder) return null;
    const settled = typeof tidy === 'string' && tidy && tidy !== folder.id ? projectFolders.dissolveIfLonely(folders, tidy) : folders;
    return await this.saveProjectFolders(settled) ? folder : null;
  }

  async renameProjectFolder(id, name) {
    if (typeof id !== 'string' || !id) return;
    const folders = projectFolders.renameFolder(this.listProjectFolders(), id, name);
    await this.saveProjectFolders(folders);
  }

  async deleteProjectFolder(id) {
    if (typeof id !== 'string' || !id) return;
    const folders = projectFolders.deleteFolder(this.listProjectFolders(), id);
    await this.saveProjectFolders(folders);
  }

  /** Moves a folder, with everything inside it, into another folder (null = top level). Loops and over-deep moves are refused. */
  async setProjectFolderParent(id, parentId) {
    if (typeof id !== 'string' || !id) return;
    const folders = projectFolders.setFolderParent(this.listProjectFolders(), id, typeof parentId === 'string' && parentId ? parentId : null);
    await this.saveProjectFolders(folders);
  }

  async pinProjectFolder(id, pinned) {
    if (typeof id !== 'string' || typeof pinned !== 'boolean') return;
    const folders = projectFolders.pinFolder(this.listProjectFolders(), id, pinned);
    await this.saveProjectFolders(folders);
  }

  /** Files a project in a folder (null = top level). `tidy` names the folder a rail drag took it out of; it dissolves if one project or none is left. */
  async setProjectFolder(projectId, folderId, tidy = null) {
    if (typeof projectId !== 'string' || !projectId) return;
    const existing = new Set((this.deps.projects?.list() || []).map(project => project.id));
    const target = typeof folderId === 'string' && folderId ? folderId : null;
    let folders = projectFolders.setProjectFolder(this.listProjectFolders(), projectId, target, existing);
    if (typeof tidy === 'string' && tidy && tidy !== target) folders = projectFolders.dissolveIfLonely(folders, tidy);
    await this.saveProjectFolders(folders);
  }

  /** Puts the project folders back as they were before a rail drag (its Undo). */
  async restoreProjectFolders(snapshot) {
    if (!Array.isArray(snapshot)) return;
    const existing = new Set((this.deps.projects?.list() || []).map(project => project.id));
    await this.saveProjectFolders(projectFolders.normalizeFolders(snapshot, existing));
  }

  async setFolderProjects(id, projectIds) {
    if (typeof id !== 'string' || !id || !Array.isArray(projectIds)) return;
    const existing = new Set((this.deps.projects?.list() || []).map(project => project.id));
    const folders = projectFolders.setFolderProjects(this.listProjectFolders(), id, projectIds, existing);
    await this.saveProjectFolders(folders);
  }

  async pruneProjectFolders() {
    if (!this.deps.projectFolderStore) return;
    const existing = new Set((this.deps.projects?.list() || []).map(project => project.id));
    const { folders, changed } = projectFolders.pruneDeletedProjects(this.deps.projectFolderStore.get(), existing);
    if (!changed) return;
    try { await this.deps.projectFolderStore.set(folders); } catch (error) { require('./lib/log.ts').error('project folders', 'Could not prune project folders:', error); }
  }

  /**
   * A deleted chat takes its managed worktree with it when nothing would be lost and no other chat still points at it.
   * External (`managed === false`) worktrees are never deleted. One with uncommitted work or unmerged commits stays on
   * disk (the message says where), because the chat was the only thing that knew about it.
   */
  releaseWorktree(chat) {
    const record = chat?.worktree;
    if (!record || record.managed === false) return;
    const targetReal = realPath(record.path);
    const otherBound = this.deps.chatStore.list().some((s) => s.id !== chat.id && s.worktreePath && realPath(s.worktreePath) === targetReal);
    if (otherBound) return;
    try {
      const result = chatWorktree.removeWorktree(record);
      if (!result.removed) void vscode.window.showWarningMessage(`The chat is deleted, but its worktree was kept (${result.reason}): ${record.path} on ${record.branch}. Remove it with git when you are done.`);
      else if (result.reason) void vscode.window.showInformationMessage(`Worktree removed; ${result.reason}.`);
    } catch (error) { void vscode.window.showWarningMessage(`The chat is deleted. Its worktree ${record.path} could not be removed: ${String(error.message).split('\n')[0]}`); }
  }

  /** Removes a single chat record from memory and disk without touching its fork siblings. */
  deleteSingleChatRecord(id) {
    this.evictIdleChat(id);
    const run = this.runs.get(id);
    if (run) {
      run.clearDaemonQueue?.();
    } else {
      const svc = getActiveServiceClient('queue', 1);
      if (svc && typeof svc.clearQueue === 'function') {
        svc.clearQueue(id).catch(() => {});
      }
    }
    if (run && !run.host) { run.revokeCtlEnv?.(); run.streamEngine.dispose(); this.runs.delete(id); }
    this.releaseWorktree(run?.chat || this.deps.chatStore.load(id));
    this.deps.chatStore.delete(id);
    this.recentSelections.delete(id);
  }

  /**
   * Deletes a chat, or — when it belongs to a multi-branch fork family — either just this branch
   * (re-parenting direct children and falling back to parent/latest sibling) or the entire fork tree.
   */
  async deleteChat(id: string, { scope }: { scope?: string } = {}) {
    const allChats = this.deps.chatStore.list ? this.deps.chatStore.list() : [];
    const members = chatFamilies.familyMembers(allChats, id);
    let chosenScope = scope === 'branch' || scope === 'family' ? scope : null;
    if (members.length > 1 && !chosenScope) {
      const current = members.find((m) => m.id === id);
      const label = current?.title || current?.preview || 'this chat';
      const branchOpt = 'Delete this branch only';
      const familyOpt = `Delete entire tree (${members.length})`;
      const picked = await vscode.window.showWarningMessage(
        `Delete “${label}”?`,
        { modal: true, detail: `This chat has ${members.length} connected branches in its fork tree. Deleted chats can be recovered from Recently Deleted for 7 days.` },
        branchOpt,
        familyOpt,
      );
      if (picked === branchOpt) chosenScope = 'branch';
      else if (picked === familyOpt) chosenScope = 'family';
      else return false;
    }

    if (members.length > 1 && chosenScope === 'family') {
      const deletedIds = new Set(members.map((m) => m.id));
      const sampleProjectId = members.find((m) => m.projectId)?.projectId || null;
      for (const m of members) this.deleteSingleChatRecord(m.id);
      if (this.deps.chatPinStore) {
        const nextPins = this.chatPins().filter((pinId) => !deletedIds.has(pinId));
        try { await this.deps.chatPinStore.set(nextPins); } catch {}
      }
      await this.pruneFolders();
      for (const host of [...this.hosts]) {
        if (deletedIds.has(host.chat?.id)) {
          host.attach(this.runFor(null, host.chat?.projectId || sampleProjectId));
        }
      }
      this.deps.notifyHistory();
      return true;
    }

    if (members.length > 1 && chosenScope === 'branch') {
      const target = this.runs.get(id)?.chat || this.deps.chatStore.load(id);
      const parentId = target?.forkedFrom || null;
      const remaining = members.filter((m) => m.id !== id);
      const fallbackId = (parentId && remaining.some((m) => m.id === parentId)) ? parentId : remaining[0]?.id || null;
      // Re-parent direct children so the remaining fork tree stays connected.
      for (const childSummary of remaining) {
        if (childSummary.forkedFrom !== id) continue;
        const child = this.runs.get(childSummary.id)?.chat || this.deps.chatStore.load(childSummary.id);
        if (!child) continue;
        if (parentId) child.forkedFrom = parentId;
        else delete child.forkedFrom;
        this.deps.chatStore.save(child);
      }
      // Preserve pin and folder membership on the fallback branch if the deleted branch held them.
      if (fallbackId && this.deps.chatPinStore) {
        const pins = this.chatPins();
        if (pins.includes(id)) {
          const nextPins = pins.map((pinId) => (pinId === id ? fallbackId : pinId)).filter((pinId, i, arr) => arr.indexOf(pinId) === i);
          try { await this.deps.chatPinStore.set(nextPins); } catch {}
        }
      }
      if (fallbackId && this.deps.chatFolderStore) {
        const savedFolders = this.deps.chatFolderStore.get();
        if (Array.isArray(savedFolders) && savedFolders.some((f) => (f.chatIds || []).includes(id))) {
          const updatedFolders = savedFolders.map((f) => ({
            ...f,
            chatIds: (f.chatIds || []).map((cid) => (cid === id ? fallbackId : cid)).filter((cid, i, arr) => arr.indexOf(cid) === i),
          }));
          try { await this.deps.chatFolderStore.set(updatedFolders); } catch {}
        }
      }
      this.deleteSingleChatRecord(id);
      await this.pruneFolders();
      if (fallbackId) {
        for (const host of [...this.hosts]) {
          if (host.chat?.id === id) await host.restoreChat(fallbackId);
        }
      }
      this.deps.notifyHistory();
      return true;
    }

    this.deleteSingleChatRecord(id);
    void this.pruneFolders();
    this.deps.notifyHistory();
    return true;
  }

  listDeletedChats() {
    const projectOf = this.deps.projects?.resolver();
    return (this.deps.chatStore.listDeleted?.(projectOf) || []).map((session) => ({
      ...session,
      projectName: this.deps.projects?.get(session.projectId)?.name || (this.deps.projects ? 'Choose project' : null),
      projectNames: [...new Set([...(session.touchedProjectIds || []), session.projectId])].map((id) => this.deps.projects?.get(id)?.name).filter(Boolean),
    }));
  }

  restoreDeletedChat(id) {
    if (typeof id !== 'string' || !id) return null;
    const restored = this.deps.chatStore.restoreDeleted?.(id) || null;
    this.deps.notifyHistory();
    return restored;
  }

  purgeDeletedChat(id) {
    if (typeof id !== 'string' || !id) return false;
    const removed = this.deps.chatStore.purgeDeleted?.(id) || false;
    this.deps.notifyHistory();
    return removed;
  }

  emptyDeletedChats() {
    const removed = this.deps.chatStore.emptyTrash?.() || 0;
    this.deps.notifyHistory();
    return removed;
  }

  /**
   * The chat in the secondary sidebar (aiChatPanel.chatView): the default home for chats, so they
   * sit beside the code instead of in an editor tab. It shows one chat at a time, remembered per
   * workspace; extra chats still open as editor windows (`detached`).
   */
  attachSidebar(view) {
    const panel = viewAsPanel(view);
    const run = this.runFor(this.deps.sidebarState.get(SIDEBAR_CHAT_KEY)) || this.runFor(null);
    this.sidebar = this.wire(panel, run);
    view.onDidDispose(() => { if (this.sidebar?.panel === panel) this.sidebar = null; });
  }

  /**
   * Opens (or reveals, if already open) the chat window for `chatId`. Omit chatId to start a fresh thread.
   * `detached` opens an editor tab even with the sidebar chat there: the sidebar's "open in editor" button, for
   * working on several chats at once. The tab is the same window as the sidebar chat minus its launcher rail.
   */
  open(chatId?: string | null, { viewColumn = vscode.ViewColumn.Beside, preserveFocus = false, detached = false, projectId = this.activeHost ? this.activeHost.chat.projectId : this.selectedProjectId || this.deps.defaultProjectId }: AnyRecord = {}) {
    const existing = chatId && (detached
      ? [...this.hosts].reverse().find((host) => host.chat.id === chatId && host !== this.sidebar) || null
      : this.hostFor(chatId));
    if (existing) {
      existing.panel.reveal(viewColumn, preserveFocus);
      return existing;
    }
    if (this.sidebar && !detached) {
      if (chatId) this.sidebar.restoreChat(chatId); else this.sidebar.attach(this.runFor(null, projectId));
      this.sidebar.panel.reveal(undefined, preserveFocus);
      return this.sidebar;
    }

    const run = this.runFor(chatId, projectId) || this.runFor(null, projectId);
    const panel = vscode.window.createWebviewPanel(
      'aiChatPanel.chatWindow',
      titleFor(run.chat),
      { viewColumn, preserveFocus },
      { ...this.webviewOptions(), retainContextWhenHidden: true },
    );
    return this.wire(panel, run);
  }

  webviewOptions() {
    const webviewBundle = resolveWebviewBundle();
    const devWebviewDir = webviewBundle && !webviewBundle.packaged ? webviewBundle.dir : externalWebviewOutDir();
    return {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, 'media'),
        vscode.Uri.file(this.deps.sessionDir),
        ...(this.deps.vendorAssetCache?.cacheRootDir ? [vscode.Uri.file(this.deps.vendorAssetCache.cacheRootDir)] : []),
        ...(devWebviewDir && fs.existsSync(devWebviewDir) ? [vscode.Uri.file(devWebviewDir)] : []),
      ],
    };
  }

  /** A chat window VS Code restored after a restart, in the tab spot it had: shows the chat it was showing. */
  restore(panel, chatId) {
    panel.webview.options = this.webviewOptions();
    const run = (chatId && this.runFor(chatId)) || this.runFor(null);
    panel.title = titleFor(run.chat);
    return this.wire(panel, run);
  }

  wire(panel, run) {
    // The host attaches to its run (and registers itself via rebind) as it starts.
    const host = new ChatWindowHost({ panel, extensionUri: this.extensionUri, run, deps: { ...this.deps, chatWindowManager: this } });

    panel.onDidChangeViewState((event) => {
      if (!event.webviewPanel.active) return;
      this.setActive(host);
      host.run.focus(host);
    });
    panel.onDidDispose(() => {
      this.hosts.delete(host);
      if (this.activeHost === host) this.activeHost = null;
      this.notifyOpenChanged();
    });
    return host;
  }

  /** Called by a ChatWindowHost when its own thread id changes (new chat / restore chat), and as it starts. */
  rebind(oldChatId, newChatId, host) {
    if (host.panel.sidebar && oldChatId && oldChatId !== newChatId) this.recentSelections.set(oldChatId, Date.now());
    this.hosts.add(host);
    this.setActive(host);
    if (host.chat.projectId) {
      this.selectedProjectId = host.chat.projectId;
      void this.deps.sidebarState?.update('selectedProjectId', host.chat.projectId);
    }
    if (host.panel.sidebar) void this.deps.sidebarState.update(SIDEBAR_CHAT_KEY, newChatId);
    this.notifyOpenChanged();
  }

  /** Which chat is open changed: refresh the rail's highlight, after the switch itself has been sent (listing re-reads every chat file). */
  notifyOpenChanged() {
    clearTimeout(this.openTimer);
    this.openTimer = setTimeout(() => { try { this.deps.notifyHistory(); } catch { /* a window closed under us */ } }, 0);
    this.openTimer.unref?.();
  }

  /**
   * aiChatPanel.routePrompt (part of the AI bridge, docs/ai-bridge-interface.md): Auto picks
   * the agent, and the message joins that agent's one "Routed prompts" chat -- same thread and
   * context for every prompt it gets, queued behind the ones still running. The chats run
   * without a window and show under Active Chats in Manage Chats.
   */
  async routePrompt(prompt: string, { newChat = false, targetModel = 'auto', attachments = [], projectRoot, projectId = this.activeHost ? this.activeHost.chat.projectId : this.selectedProjectId || this.deps.defaultProjectId }: AnyRecord = {}) {
    const request = String(prompt || '').trim();
    if (!request) return false;
    const text = projectRoot ? `Astro site root: ${path.resolve(projectRoot)}\n\n${request}` : request;
    if (projectRoot) {
      const project = this.deps.projects?.forFile(projectRoot);
      if (!project) throw new Error('Register the Visor site in Clanker Manage projects before sending a message.');
      projectId = project.id;
    }
    this.deps.projects?.context(projectId);
    if (this.deps.ensureModels) await this.deps.ensureModels();
    // Visor paths are relative to the supplied Astro site, which can be nested inside the registered project.
    // Validate every image before copying or enqueuing: dropping one silently changes the user's request.
    const projectContext = this.deps.projects ? this.projectDeps(projectId) : this.deps;
    const imageSources = [...new Set(Array.isArray(attachments) ? attachments : [])].map(f => {
      if (typeof f !== 'string' || !f.trim()) throw new Error('An attached image has no valid file path. Attach it again before sending.');
      const source = realPath(path.resolve(projectRoot || projectContext.workspaceDir, f)); // real paths on both sides: a symlink out of the project, or a short/junction spelling of it, is judged by where it lands
      const workspaceRoot = realPath(projectContext.workspaceDir) + path.sep;
      const attachmentRoot = realPath(projectContext.attachmentsDir) + path.sep;
      if (!source.startsWith(workspaceRoot) && !source.startsWith(attachmentRoot)) throw new Error(`Attached image is outside the selected project: ${f}`);
      if (!/\.(png|jpe?g|webp|gif)$/i.test(source)) throw new Error(`Unsupported attached image: ${f}`);
      if (!fs.existsSync(source) || !fs.statSync(source).isFile()) throw new Error(`Attached image was not found: ${source}`);
      if (fs.statSync(source).size > 20000000) throw new Error(`Attached image exceeds 20 MB: ${f}`);
      return source;
    });
    attachments = imageSources.map(source => {
      fs.mkdirSync(projectContext.attachmentsDir, { recursive: true });
      const destination = path.join(projectContext.attachmentsDir, `${crypto.randomUUID()}-${path.basename(source)}`);
      fs.copyFileSync(source, destination); return destination;
    });
    const selected = targetModel === 'auto' ? null : getModelCatalog().find(model => model.id === targetModel);
    if (targetModel !== 'auto' && !selected) throw new Error('This favorite model is no longer available. Choose another model in Visor.');
    if (newChat) {
      const chat = this.deps.chatStore.save({ ...this.deps.chatStore.create(), projectId, title: `Visor · ${request.replace(/\s+/g, ' ').slice(0, 60)}`, modelId: targetModel });
      const run = this.runFor(chat.id);
      run.enqueue({ id: crypto.randomUUID(), text, modelId: targetModel, attachments, newChat, queued: true });
      this.open(chat.id, { preserveFocus: true });
      this.deps.notifyHistory();
      return true;
    }
    const routingDeps = this.deps.projects ? { ...this.deps, ...this.projectDeps(projectId) } : this.deps;
    let destination: AnyRecord = { agent: 'routing', modelId: targetModel };
    if (!this.deps.routing) {
      const accounts = this.deps.cliAccounts;
      const favorites = favoriteAgents(accounts?.enabledAgents());
      const available = selected ? null : await (accounts?.checkAutoAgents(favorites) ?? favorites);
      destination = selected || await routeBest(text, await readQuotas(), available,
        this.deps.chooseAutoModel || ((task, models, quotas) => chooseAutoModel(task, models, quotas, routingDeps)));
    }
    const { agent, id, modelId = id } = destination;
    const lanesFile = path.join(this.deps.sessionDir, 'routed-chats.json');
    let lanes = {};
    try { lanes = JSON.parse(fs.readFileSync(lanesFile, 'utf8')) || {}; } catch { /* first use */ }
    const lane = this.deps.projects ? `${projectId}:${agent}` : agent;
    let run = lanes[lane] ? this.runFor(lanes[lane]) : null;
    if (!run) {
      const name = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' }[agent] || agent;
      run = this.runFor(this.deps.chatStore.save({ ...this.deps.chatStore.create(), projectId, title: `Routed prompts · ${name}` }).id);
      lanes[lane] = run.chat.id;
      fs.mkdirSync(path.dirname(lanesFile), { recursive: true });
      fs.writeFileSync(lanesFile, JSON.stringify(lanes, null, 2));
    }
    // Locked to the agent Auto chose, so a lane never hands its own turns to another agent.
    run.enqueue({ id: crypto.randomUUID(), text, modelId, attachments, queued: true });
    this.deps.notifyHistory();
    return true;
  }

  /** Also holds scheduled work while an unanswered deferred question is saved in an unloaded chat. */
  isChatBusy(chatId, scheduled = null) {
    const run = this.runs.get(chatId);
    if (run) return Boolean(run.turn || run.starting || run.schedulingReset || run.externalCodexTurn || run.waitingQuestion || run.queuePaused || run.authHold || (!scheduled && run.queue.length));
    return Boolean(this.deps.chatStore.scheduleState ? this.deps.chatStore.scheduleState(chatId).held : scheduledChatHeld(this.deps.chatStore.load(chatId)));
  }

  /** A scheduled task bound to a chat (limit-reset "continue"): queued into that chat, false if the chat is gone. */
  resumeChat(task) {
    const run = this.runFor(task.chatId);
    if (!run) return false;
    if (task.projectId && run.chat.projectId !== task.projectId) throw new Error('Scheduled task project does not match its conversation.');
    this.deps.projects?.context(run.chat.projectId);
    const attachments = (task.attachments || []).map(file => {
      const target = path.join(run.deps.attachmentsDir, `${crypto.randomUUID()}_${file.name}`);
      fs.copyFileSync(path.resolve(task.workspaceDir || this.deps.workspaceDir, file.absolutePath || file.relativePath), target);
      return target;
    });
    // The scheduler releases its card after handoff; the chat queue must show and persist it until it starts,
    // without jumping ahead of a priority question answer.
    if (!run.queueOrder.some(key => key.slice(key.indexOf(':') + 1) === task.id)) {
      const priorityKeys = new Set(run.queue.filter((turn) => turn.priority).map((turn) => `turn:${turn.id}`));
      const at = run.queueOrder.findIndex((key) => !priorityKeys.has(key));
      if (at < 0) run.queueOrder.push(`scheduled:${task.id}`);
      else run.queueOrder.splice(at, 0, `scheduled:${task.id}`);
    }
    const modelId = task.model === 'auto' || task.modelId === 'auto' ? 'auto' : (task.modelId || chatModelFor(run.chat, task.model)?.id || 'auto');
    run.enqueue({ id: task.id, text: task.prompt, modelId, attachments, scheduled: true, queued: true });
    this.deps.notifyHistory();
    return true;
  }

  /**
   * The window used last: where the dictation hotkey records and where its text lands. A window reports it on any click
   * or focus inside it (`windowActive`), so a popup chat counts as soon as it is used, not only when its tab is switched to.
   * While a recording is running the dictation target follows: the next hotkey press ends it in this window.
   */
  setActive(host) {
    if (this.activeHost === host) return;
    this.activeHost = host;
    if (this.mic?.state === 'starting' || this.mic?.state === 'recording') {
      this.deps.voiceCapture.owner = host;
      this.broadcastMic(host, this.mic);
    }
  }

  /**
   * Dictation is one shared microphone, but only the window the text will land in (`target`) shows it: it gets the state, the
   * cue and the live levels. Every other window is told `idle`, so a chat never animates for text it will not receive. `elsewhere`
   * only tells that window's mic button what another chat is doing, so a click there can move the dictation instead of stopping it.
   */
  broadcastMic(target, message) {
    this.mic = message.state === 'idle' ? null : { ...message, cue: false }; // replayed when the target changes mid-recording
    for (const host of this.hosts) {
      void host.panel.webview.postMessage(host === target
        ? { type: 'micState', ...message, cue: Boolean(message.cue), target: true }
        : { type: 'micState', state: 'idle', target: false, ...(this.mic ? { elsewhere: this.mic.state === 'processing' ? 'processing' : 'recording' } : {}) });
    }
  }

  broadcastMicVolume(volume) {
    const owner = this.deps.voiceCapture.owner;
    if (owner && this.hosts.has(owner)) void owner.panel.webview.postMessage({ type: 'micVolume', ...volume });
  }

  /** Used by cross-extension IPC (injectPrompt, batch dispatch): the currently focused
   * window if there is one, else the most recently opened one, else a brand-new window. */
  getOrCreateActive() {
    if (this.activeHost && this.hosts.has(this.activeHost)) return this.activeHost;
    return [...this.hosts].at(-1) || this.open();
  }

  dispose() {
    // Invalidate pending routing and stop queues before closing the webviews.
    const daemonSurviving = new Set();
    for (const run of this.runs.values()) {
      const surviving = Boolean(run.streamEngine?.isSurvivingInDaemon?.());
      const daemonQueueSurviving = surviving && Boolean(run.daemonQueueClient?.());
      if (daemonQueueSurviving) {
        run.syncQueueToDaemon?.({ immediate: true, allowWhenDisposed: true });
      }
      run.clearDaemonQueueSyncTimer?.();
      run.disposed = true;
      run.clearConnectionRetry?.({ silent: true });
      run.syncAwake();
      run.startVersion++;
      if (!daemonQueueSurviving && run.queue.length) run.queuePaused = true;
      run.chat.turnQueue = run.queueState();
      if (surviving) {
        daemonSurviving.add(run);
        if (run.activeAssistantMessage) {
          delete run.activeAssistantMessage.hostPid;
        }
      } else if (run.activeAssistantMessage) {
        delete run.activeAssistantMessage.inProgress;
        delete run.activeAssistantMessage.hostPid;
        Object.assign(run.activeAssistantMessage, { interrupted: true, interruptionReason: 'host_shutdown', at: new Date().toISOString() });
      }
      run.save();
    }
    for (const { panel } of this.hosts) panel.dispose();
    this.hosts.clear();
    if (this.cleanupTimer) { clearTimeout(this.cleanupTimer); this.cleanupTimer = null; }
    this.clearIdleChats();
    for (const run of this.runs.values()) {
      const surviving = daemonSurviving.has(run);
      if (surviving) {
        // Keep daemon-issued clanker-ctl tokens alive across VS Code reload/detach so surviving turns & workers keep running.
        run.revokeCtlEnv?.({ preserveDaemon: true });
        if (typeof run.streamEngine?.detach === 'function') {
          run.streamEngine.detach();
        } else {
          run.streamEngine.dispose();
        }
      } else {
        run.revokeCtlEnv?.();
        run.streamEngine.dispose();
      }
    }
    this.attachDaemonClient(null);
    this.runs.clear();
    this.deps.chatStore.flush();
  }
}

class LauncherViewProvider {
  extensionUri: import('vscode').Uri;
  deps: AnyRecord;
  view: { webview: import('vscode').Webview } | import('vscode').WebviewView | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  chatHost?: ChatWindowHost;
  skillImportGeneration?: number | symbol;
  skillImportPlan?: AnyRecord | null;
  usageHistory?: AnyRecord | null;
  usageHistorySeq?: number;

  constructor(extensionUri: import('vscode').Uri, deps: AnyRecord) {
    this.extensionUri = extensionUri;
    this.deps = deps; // { chatStore, chatWindowManager }
    this.view = null;
    this.pollTimer = null;
  }

  /**
   * The launcher is a slim rail, too narrow for the Scheduled queue and Settings. Both open as popups in the
   * chat itself (the same layer as Manage Chats): this shows the chat window and tells it which one.
   */
  showInChat(type, extra = {}) {
    const host = this.deps.chatWindowManager.getOrCreateActive();
    host.panel.reveal(undefined, false);
    void host.panel.webview.postMessage({ type, ...extra });
  }

  /**
   * The Activity Bar icon is only a doorway. The launcher rail lives inside the chat in the secondary sidebar (the
   * chat's own webview, see railMarkup). Showing this view opens chat in the secondary sidebar.
   */
  resolveWebviewView(webviewView) {
    webviewView.webview.options = { enableScripts: false, enableCommandUris: ['aiChatPanel.chatView.focus', 'aiChatPanel.newChatWindow'] };
    // Never a blank pane: editors that cannot show the secondary sidebar left this view looking like it loads forever.
    webviewView.webview.html = '<!DOCTYPE html><html><body style="background:var(--vscode-sideBar-background);color:var(--vscode-foreground);font:13px var(--vscode-font-family);padding:12px;line-height:1.5">'
      + '<p>Clanker Controller chat opens in the secondary sidebar on the right.</p>'
      + '<p><a href="command:aiChatPanel.chatView.focus">Open chat in the sidebar</a></p>'
      + '<p><a href="command:aiChatPanel.newChatWindow">Open chat in an editor tab</a></p></body></html>';
    let fallbackTimer = null;
    const openChat = () => {
      if (!webviewView.visible) return;
      void vscode.commands.executeCommand('aiChatPanel.chatView.focus');
      // If the editor never shows the secondary-sidebar chat (older or forked editors), open it as an editor tab instead.
      clearTimeout(fallbackTimer);
      fallbackTimer = setTimeout(() => {
        const manager = this.deps.chatWindowManager;
        if (webviewView.visible && !manager.sidebar && !manager.hosts.size) {
          log.debug('launcher', 'The sidebar chat did not open; opening the chat in an editor tab.');
          manager.open(undefined, { detached: true });
        }
      }, 4000);
      fallbackTimer.unref?.();
    };
    openChat();
    webviewView.onDidChangeVisibility(openChat);
    webviewView.onDidDispose(() => clearTimeout(fallbackTimer));
  }

  /** Every chat window's rail and Settings popup learn about a change to the project registry. */
  refreshProjects() {
    for (const host of this.deps.chatWindowManager.hosts) { host.postProject(); host.settingsPane?.postProjectIcons(); }
  }
  /** The Voice tab's dictionary: every word and the dictionary it belongs to, what Clanker suggests, the projects, and the limits. */
  async postVoiceDictionary(extra = {}) {
    if (!this.view) return;
    const paths = voicePaths();
    const registry = this.deps.chatWindowManager.deps.projects;
    const projects = (registry?.list() || []).map(({ id, name, root }) => ({ id, name, hasFolder: Boolean(root) }));
    const known = new Set(projects.map((project) => project.id));
    const { add, share } = voiceDictionary.suggestions(paths);
    this.view.webview.postMessage({
      type: 'voiceDictionary',
      entries: voiceDictionary.listTerms(paths).map(({ term, enabled, source, project, projectId, uses }) => ({ term, enabled, source, project, projectId: projectId || '', uses: uses || 0 })),
      usage: voiceDictionary.usage(paths),
      suggestions: { add: add.filter((item) => known.has(item.projectId)), share: share.filter((item) => known.has(item.projectId)) },
      autoScan: voiceAutoScanEnabled(),
      projects, current: this.deps.chatWindowManager.activeHost?.chat?.projectId || '',
      ...extra,
    });
  }
  /** One dictionary action from Settings. A refusal (a duplicate, a full dictionary) goes back as a sentence to show. */
  async changeVoiceDictionary(message) {
    const paths = voicePaths();
    const registry = this.deps.chatWindowManager.deps.projects;
    const scope = (id) => { // '' is the shared dictionary; anything else must be a project that still exists
      const projectId = typeof id === 'string' ? id : '';
      if (projectId && !registry?.get(projectId)) throw new Error('That project is no longer registered.');
      return projectId;
    };
    let note: AnyRecord = {};
    try {
      switch (message.type) {
        case 'voiceDictionaryAdd': voiceDictionary.addTerm(paths, message.term, { projectId: scope(message.projectId) }); break;
        case 'voiceDictionaryEdit': voiceDictionary.updateTerm(paths, message.term, { next: message.next, enabled: message.enabled, projectId: typeof message.projectId === 'string' ? message.projectId : '' }); break;
        case 'voiceDictionaryRemove': voiceDictionary.removeTerm(paths, message.term, { projectId: typeof message.projectId === 'string' ? message.projectId : '' }); break;
        case 'voiceDictionaryMove': voiceDictionary.moveTerm(paths, message.term, { from: typeof message.projectId === 'string' ? message.projectId : '', to: scope(message.to) }); break;
        case 'voiceDictionaryClearScanned': note = { notice: `Removed ${voiceDictionary.removeScanned(paths, typeof message.projectId === 'string' ? { projectId: message.projectId } : {})} scanned words.` }; break;
        case 'voiceDictionarySuggestion': {
          const projectId = typeof message.projectId === 'string' ? message.projectId : '';
          if (message.accept) voiceDictionary.acceptSuggestion(paths, message.kind, message.term, projectId);
          else voiceDictionary.dismissSuggestion(paths, message.kind, message.term, projectId);
          break;
        }
      }
    } catch (error) { note = { error: error.message }; }
    await this.postVoiceDictionary(note);
    if (!note.error) for (const host of this.deps.chatWindowManager.hosts) host.panel.webview.postMessage({ type: 'dictionaryChanged' });
  }
  /**
   * Reads project folders for their technical words (locally, read-only, no model) and brings each project's scanned
   * words up to date: one project (`id`) or every registered project (`all`). Progress and a per-project report go back.
   */
  async scanVoiceDictionary(message) {
    const registry = this.deps.chatWindowManager.deps.projects;
    const targets = message.all ? registry?.list() || [] : [registry?.get(message.id)].filter(Boolean);
    if (!targets.length) { await this.postVoiceDictionary({ scanning: false, error: message.all ? 'No projects to scan yet. Add a project first.' : 'That project is no longer registered.' }); return; }
    if (voiceScanActive) { await this.postVoiceDictionary({ scanning: false, error: 'A scan is already running. Wait for it to finish.' }); return; } // one scan at a time, in every window
    voiceScanActive = true;
    try {
      const { report, notice, error } = await scanProjects(targets, { paths: voicePaths(), onProgress: (progress) => void this.postVoiceDictionary({ scanning: true, progress }) });
      await this.postVoiceDictionary({ scanning: false, report, ...(error ? { error } : { notice }) });
    } catch (error) { await this.postVoiceDictionary({ scanning: false, error: `Could not scan: ${error.message}` }); }
    finally { voiceScanActive = false; }
  }
  refreshVoiceDictionary() {
    for (const host of this.deps.chatWindowManager.hosts) {
      void host.settingsPane?.postVoiceDictionary();
      host.panel.webview.postMessage({ type: 'dictionaryChanged' });
    }
  }
  buildAcpAgentsPayload(extra = {}) {
    const rawAcp = readAcpAgentsSetting();
    const connections = this.deps.cliAccounts?.snapshot?.()?.providers || null;
    const probeResults = Object.fromEntries(acpProbeResultsByAgent.entries());
    const catalog = buildUnifiedProviderCatalog({
      builtins: providers.displayList().filter((p) => !p.isAcp),
      acpAgents: rawAcp,
      connections,
      probeResults,
      discoveredModels: this.deps.cliHub?.fetched || getAvailableModels(),
    });
    return {
      type: 'acpAgents',
      agents: listAcpAgentsForUi(rawAcp),
      presets: getAcpPresetsMod().ACP_STARTER_PRESETS,
      catalog,
      providers: providers.displayList(),
      accentCss: providers.accentCss(),
      ...extra,
    };
  }
  postAcpAgents(extra = {}) {
    this.view?.webview.postMessage(this.buildAcpAgentsPayload(extra));
  }
  broadcastAcpAgents(extra = {}) {
    const payload = this.buildAcpAgentsPayload(extra);
    this.view?.webview.postMessage(payload);
    for (const host of this.deps.chatWindowManager?.hosts || []) {
      if (host.settingsPane && host.settingsPane !== this) host.settingsPane.view?.webview.postMessage(payload);
    }
  }
  postRemoteGateway(extra = {}) {
    const gw = this.deps.remoteGateway;
    if (!gw) return;
    this.view?.webview.postMessage({
      type: 'remoteGateway',
      status: gw.status(),
      targets: detectBindTargets(),
      ...extra,
    });
  }
  broadcastRemoteGateway(extra = {}) {
    this.postRemoteGateway(extra);
    for (const host of this.deps.chatWindowManager?.hosts || []) {
      if (host.settingsPane && host.settingsPane !== this) host.settingsPane.postRemoteGateway(extra);
    }
  }
  postProjectIcons() {
    const registry = this.deps.chatWindowManager.deps.projects;
    if (registry) this.view?.webview.postMessage({ type: 'projectIcons', projects: registry.list().map(describeProject) });
  }
  postPostTurnSettings(selectedProjectId = null) {
    const store = this.deps.chatWindowManager.deps.postTurnStore;
    if (!store) return;
    const registry = this.deps.chatWindowManager.deps.projects;
    const projectList = (registry?.list() || []).map((p) => ({ id: p.id, name: p.name, root: p.root }));
    const activeProjectId = selectedProjectId
      || this.chatHost?.chat?.projectId
      || projectList[0]?.id
      || 'default';
    const legacyVerifyCommand = vscode.workspace.getConfiguration('aiChatPanel').get('verifyCommand', '');
    const configs: Record<string, any> = {};
    const ids = new Set<string>(projectList.map((p) => String(p.id)));
    ids.add(String(activeProjectId));
    for (const id of ids) {
      configs[id] = store.resolveForProject(id, { legacyVerifyCommand });
    }
    const workspaceDir = this.chatHost?.deps?.workspaceDir || this.deps.chatWindowManager.deps.workspaceDir || '';
    const installedSkills = (() => {
      try {
        return discoverSkills(this.skillCatalogOptions()).map((s) => ({ name: s.name, description: s.description || '' }));
      } catch {
        return [];
      }
    })();
    this.view?.webview.postMessage({
      type: 'postTurnSettings',
      projects: projectList.length ? projectList : [{ id: 'default', name: 'Current workspace', root: workspaceDir }],
      activeProjectId,
      configs,
      skills: installedSkills,
    });
  }
  /** Applies `pick(project)` as the project's icon ('' clears it; null leaves it alone), then tells every window. */
  setProjectIcon(id, pick) {
    try {
      const registry = this.deps.chatWindowManager.deps.projects;
      const project = registry?.get(id);
      if (!project) return;
      const icon = pick(project);
      if (icon !== null) registry.update(id, { icon });
      this.refreshProjects();
    } catch (error) { vscode.window.showErrorMessage(`Clanker Controller: ${error.message}`); }
  }
  async pickProjectIcon(id) {
    const project = this.deps.chatWindowManager.deps.projects?.get(id);
    if (!project) return;
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false, openLabel: 'Use as icon', title: `Icon for ${project.name}`,
      defaultUri: project.root ? vscode.Uri.file(project.root) : undefined,
      filters: { Images: ['svg', 'png', 'ico', 'jpg', 'jpeg', 'webp', 'gif'] },
    });
    if (picked?.length) this.setProjectIcon(id, () => picked[0].fsPath);
  }

  handleMessage(message) {
    if (/^routing(?:Get|Save|Reset|Connect|Test)$/.test(message.type) && this.deps.routing) {
      void this.deps.routing.handle(message).then(async result => {
        this.view?.webview.postMessage({ type: 'routingResult', ...result });
        await this.pushFleet();
      }).catch(error => this.view?.webview.postMessage({ type: 'routingResult', ok: false, error: error.message }));
      return;
    }
    const shared = handleSharedHistoryAndSettingsMessage(message, {
      owner: this,
      deps: this.deps,
      postMessage: (payload) => this.view?.webview.postMessage(payload),
      postHistory: () => this.postHistory(),
      requestQuotas: () => this.pushQuotas(),
      pushSchedulerQueue: () => this.pushSchedulerQueue(),
      afterCancelScheduledTask: () => this.pushSchedulerQueue(),
      activeChatHost: () => this.deps.chatWindowManager.getOrCreateActive(),
      preferLiveRun: true,
      openForkedChat: (id) => this.deps.chatWindowManager.open(id),
    });
    if (shared.handled) {
      if (shared.pending) void shared.pending;
      return;
    }
    if (Object.hasOwn(LAUNCHER_STRICT_BOOL_SETTINGS, message.type)) {
      if (typeof message.enabled === 'boolean') {
        void vscode.workspace.getConfiguration('aiChatPanel').update(LAUNCHER_STRICT_BOOL_SETTINGS[message.type], message.enabled, vscode.ConfigurationTarget.Global);
      }
      return;
    }
    if (Object.hasOwn(LAUNCHER_COERCED_BOOL_SETTINGS, message.type)) {
      void vscode.workspace.getConfiguration('aiChatPanel').update(LAUNCHER_COERCED_BOOL_SETTINGS[message.type], Boolean(message.enabled), vscode.ConfigurationTarget.Global);
      return;
    }
    switch (message.type) {
      case 'openRoutingConfig':
        void vscode.window.showTextDocument(vscode.Uri.file(this.deps.routing.configFile)).then(undefined,error=>vscode.window.showErrorMessage(error.message)); break;
      case 'editRoutingConfigWithAI':
        this.showInChat('prefillPrompt',{routingConfig:true,text:'Help me adjust my model routing configuration at '+this.deps.routing.configFile+'. First read it and the guide at '+path.join(this.extensionUri.fsPath,'..','..','docs','routing-config.md')+'. Preserve unrelated settings and existing model IDs. Task profiles, model tasks and avoid_tasks, fallback_order, provider_weights, prompts and policy are editable. Validate with extensions/chat/lib/routing.js config(). Do not put credentials in the config. My requested changes: '}); break;
      case 'newChatWindow': this.deps.chatWindowManager.open(undefined, { detached: true }); break; // the rail's button: another chat, in an editor tab
      case 'openScheduled': this.showInChat('openQueue'); break;
      case 'openHistory': this.showInChat('openHistory'); break;
      case 'openSettings': this.showInChat('openSettings'); break;
      case 'openChat': this.deps.chatWindowManager.open(message.id); break;
      case 'openBranchTree': this.showInChat('openBranchTree', { chatId: message.chatId }); break;
      case 'requestApiValue': {
        const meter = this.deps.getCostMeter?.();
        if (meter) this.view?.webview.postMessage(meter.message());
        break;
      }
      case 'rescheduleTask': void this.deps.schedulerQueue.reschedule(message.taskId).then(() => this.deps.notifySchedulerQueue()); break;
      case 'dispatchInterruptedTask': void this.runInterrupted(message.taskId); break;
      case 'requestFleet': {
        void this.pushFleet();
        void this.deps.cliHub.refreshInstalled();
        const snapshot = this.deps.cliHub.snapshot();
        this.view?.webview.postMessage(snapshot);
        // Retry failed release lookups too: a known installed version does not
        // mean the startup network check succeeded.
        if (Object.values(snapshot.versions || {}).some((entry: AnyRecord) => !entry?.version || !entry?.latest) || !Object.keys(snapshot.versions || {}).length) void this.deps.cliHub.check();
        break;
      }
      case 'requestCliStatus': this.view?.webview.postMessage(this.deps.cliHub.snapshot()); break;
      // The composer's permission chip: the general mode plus the per-model overrides, so it shows what the next turn will use.
      case 'requestPermission': this.view?.webview.postMessage({ type: 'permission', mode: vscode.workspace.getConfiguration('aiChatPanel').get('permissionMode', 'fullAccess'), models: this.deps.cliHub.modelSettings || {} }); break;
      case 'requestCliAvailability': this.view?.webview.postMessage(this.deps.cliAccounts.snapshot()); break;
      case 'requestCliConnections':
        this.view?.webview.postMessage(this.deps.cliAccounts.snapshot());
        void this.deps.cliAccounts.check();
        break;
      case 'connectCli': void this.deps.cliAccounts.connect(message.agent); break;
      case 'submitLoginCode': if (providers.has(message.agent)) this.deps.cliAccounts.submitLoginCode(message.agent, message.code); break;
      case 'cancelLogin': if (providers.has(message.agent)) this.deps.cliAccounts.cancelLogin(message.agent); break;
      case 'openLoginLink': { const url = this.deps.cliAccounts.logins.get(message.agent)?.url; if (url) void openSignInPage(url); break; }
      case 'copyLoginLink': { const url = this.deps.cliAccounts.logins.get(message.agent)?.url; if (url) void vscode.env.clipboard.writeText(url); break; }
      case 'fixCli': if (providers.has(message.agent)) void this.deps.authGate.act(message.agent); break; // the rail's sign-in button: the same fix as the popup's
      case 'connectAllClis': void this.deps.cliAccounts.connectAll(); break;
      case 'removeCli': void this.deps.cliAccounts.remove(message.agent); break;
      case 'geminiAccount': void this.deps.geminiAccounts.act(message); break;
      case 'geminiApiKey': {
        const pool = this.deps.geminiApiKeys;
        if (message?.op === 'openGoogleSpendCap') {
          const { AI_STUDIO_SPEND_URL, GCP_BUDGETS_URL } = require('./lib/google-spend-cap.ts');
          const targetUrl = message.target === 'gcp' ? GCP_BUDGETS_URL : AI_STUDIO_SPEND_URL;
          void vscode.env.openExternal(vscode.Uri.parse(targetUrl));
          break;
        }
        if (!pool) {
          if (message?.op === 'refresh') this.view?.webview.postMessage({ type: 'geminiApiKeyRefreshed', ok: false, checkedAt: Date.now() });
          break;
        }
        const hooks = message?.op === 'refresh' ? {
          refreshPrices: async () => {
            const meter = this.deps.getCostMeter?.();
            if (!meter) return;
            await meter.refreshPrices(getModelCatalog().map((entry) => entry.model), { force: true, timeoutMs: 4000 });
            meter.broadcast(meter.message());
          },
          syncActive: () => {
            const engines = [
              ...[...(this.deps.chatWindowManager?.runs?.values() || [])].map((run) => run.streamEngine),
              this.deps.watchdog?.engine,
            ].filter(Boolean);
            for (const eng of engines) {
              const nodeEng = eng._nodeEngine || eng;
              if (nodeEng?.keyTurn && !nodeEng.keyTurn.settled && nodeEng.child && typeof nodeEng.checkKeyTurnCap === 'function') {
                try { nodeEng.checkKeyTurnCap(nodeEng.child, { force: true }); } catch { /* ignore */ }
              }
            }
          },
        } : undefined;
        void pool.act(message, hooks).then((result) => {
          if (result?.error) this.view?.webview.postMessage({ type: 'geminiApiKeyError', text: result.error });
          if (message?.op === 'refresh') {
            this.view?.webview.postMessage({ type: 'geminiApiKeyRefreshed', ok: Boolean(result?.ok), checkedAt: result?.checkedAt || Date.now() });
          }
        }).catch(() => {
          if (message?.op === 'refresh') this.view?.webview.postMessage({ type: 'geminiApiKeyRefreshed', ok: false, checkedAt: Date.now() });
        });
        break;
      }
      case 'providerAccount': void this.deps.providerAccounts?.[message.agent]?.act(message); break;
      case 'accountUsage': { // "Show usage" on an account pill: read without switching (lib/account-usage.js)
        const { agent, id } = message;
        void accountUsage({ agent, id, manager: this.deps.providerAccounts?.[agent] })
          .then((result) => this.view?.webview.postMessage({ type: 'accountUsage', agent, id, ...result }));
        break;
      }
      case 'restoreCli': void this.deps.cliAccounts.restore(message.agent); break;
      case 'verifyAccount': void this.deps.cliAccounts.fix(message.agent); break;
      case 'checkCliConnections': void this.deps.cliAccounts.check(); void this.deps.cliHub?.check(); break;
      case 'completeCliSetup': void this.deps.cliAccounts.complete(); break;
      case 'checkCliUpdates': void this.deps.cliHub.check(); break;
      case 'updateCli': void this.deps.cliHub.update(message.agent); break;
      case 'updateApp': {
        const appInfo = this.deps.cliHub?.apps?.[message.agent];
        const runUpdate = () => void this.deps.cliHub.updateApp(message.agent);
        if (process.platform === 'linux' && appInfo && typeof vscode.window?.showInformationMessage === 'function') {
          const prompt = require('./lib/desktop-apps.ts').describeAppUpdate(appInfo);
          if (prompt) {
            void Promise.resolve(vscode.window.showInformationMessage(
              prompt.title,
              { modal: true, detail: prompt.detail },
              'Continue',
            )).then((choice) => { if (choice === 'Continue') runUpdate(); });
            break;
          }
        }
        runUpdate();
        break;
      }
      case 'updateAllClis': void this.deps.cliHub.updateAll(); break;
      case 'refreshModels': void this.deps.cliHub.refreshModels(); break;
      case 'toggleFavoriteModel': this.deps.cliHub.toggleFavorite(message.id); break;
      case 'setModelPrompt': this.deps.cliHub.setPrompt(message.model, message.label, message.text); break;
      case 'setSystemPrompt':
        if (typeof message.text === 'string') {
          const cleaned = cleanPrompt(message.text);
          const stored = cleaned === getModelPromptsMod().DEFAULT_SYSTEM_PROMPT ? '' : cleaned;
          void vscode.workspace.getConfiguration('aiChatPanel').update('systemPrompt', stored, vscode.ConfigurationTarget.Global);
        }
        break;
      case 'setFormattingPrompt':
        if (typeof message.text === 'string') {
          const cleaned = cleanFormattingPrompt(message.text);
          const stored = cleaned === getFormattingPromptMod().DEFAULT_FORMATTING_PROMPT ? '' : cleaned;
          void vscode.workspace.getConfiguration('aiChatPanel').update('formattingPrompt', stored, vscode.ConfigurationTarget.Global);
        }
        break;
      case 'discoverSkills':
      case 'skillRepoStats':
      case 'previewSkillImport':
      case 'copyReviewedSkillLink':
      case 'installReviewedSkill': void this.handleSkillImport(message); break;
      case 'requestSkills': this.postSkills(); break;
      case 'requestKnowledge': this.postKnowledge(); break;
      case 'knowledge': void this.knowledgeAction(message); break;
      case 'toggleFavoriteSkill': this.saveComposerLayout(togglePin(this.getComposerLayout() || normalizeComposerLayout(null), `skill:${String(message.name || '').trim()}`)); break;
      case 'toggleComposerPin': this.saveComposerLayout(togglePin(this.getComposerLayout() || normalizeComposerLayout(null), String(message.id || ''), typeof message.pinned === 'boolean' ? message.pinned : undefined)); break;
      case 'setComposerLayout': this.saveComposerLayout(message.layout); break;
      case 'setQueueHeight': this.saveQueueHeight(message.height); break;
      case 'setSkillIcon': this.setSkillIcon(message.name, message.icon); break;
      case 'setAutoSkillMatch':
        void vscode.workspace.getConfiguration('aiChatPanel').update('autoSkillMatch', Boolean(message.enabled), vscode.ConfigurationTarget.Global);
        this.broadcastSkills();
        break;
      case 'setSkillAutoMatch': this.setSkillAutoMatch(message.name, message.enabled); break;
      case 'generateSkillIcon': void this.handleGenerateSkillIcon(message); break;
      case 'addMcpServerFlow': void this.runAddMcpServerFlow(); break;
      case 'manageCliExtensions': void this.runManageCliExtensions().catch((error) => log.error('cli-extensions', error)); break;
      case 'useSkillInChat':
        if (typeof message.name === 'string' && message.name.trim() && !/[\r\n]/.test(message.name)) this.showInChat('attachSkill', { name: message.name.trim() });
        break;
      case 'openSkillFile':
        if (typeof message.file === 'string' && message.file && fs.existsSync(message.file)) {
          void vscode.window.showTextDocument(vscode.Uri.file(message.file)).then(undefined, () => {});
        }
        break;
      case 'readSkillEntry': this.postSkillEntry(message); break;
      case 'setModelSettings': this.deps.cliHub.setModelSettings(message.id, message.permissionMode); break;
      case 'changeFavoriteModel': this.deps.cliHub.changeFavorite(message.id, message.nextId); break;
      case 'pingClis': void this.pushFleet(true); break;
      case 'openModelSettings': void vscode.commands.executeCommand('workbench.action.openSettings', 'aiChatPanel.models'); break;
      case 'resetCliCache': refreshBinaries(); void this.pushFleet(); break;
      case 'configureTelegram': void this.deps.configureTelegram?.().then(() => this.pushFleet()); break;
      case 'requestRemoteGateway': this.postRemoteGateway(); break;
      case 'startRemoteGateway': {
        const gw = this.deps.remoteGateway;
        if (!gw) break;
        const scope = ['loopback', 'tailscale', 'lan'].includes(message.scope) ? message.scope : 'loopback';
        void gw.start({ scope, port: 0 }).then(() => {
          this.broadcastRemoteGateway({ notice: `Listening on ${gw.status().url}` });
        }).catch((error) => {
          this.postRemoteGateway({ error: error?.message || 'Could not start remote gateway.' });
        });
        break;
      }
      case 'stopRemoteGateway': {
        const gw = this.deps.remoteGateway;
        if (!gw) break;
        void gw.stop().then(() => {
          this.broadcastRemoteGateway({ notice: 'Mobile Continuity gateway stopped.' });
        }).catch((error) => {
          this.postRemoteGateway({ error: error?.message || 'Could not stop remote gateway.' });
        });
        break;
      }
      case 'rotateRemoteGatewayQr': {
        const gw = this.deps.remoteGateway;
        if (!gw || !gw.status().running) break;
        gw.rotatePairingCode();
        this.broadcastRemoteGateway({ notice: 'Generated a fresh single-use QR code (5-minute expiry).' });
        break;
      }
      case 'revokeRemoteGatewaySessions': {
        const gw = this.deps.remoteGateway;
        if (!gw) break;
        const result = gw.revokeAllSessions();
        this.broadcastRemoteGateway({ notice: `Revoked ${result.revokedCount} paired ${result.revokedCount === 1 ? 'session' : 'sessions'} and rotated pairing code.` });
        break;
      }
      case 'copyRemoteGatewayUrl': {
        const url = typeof message.url === 'string' ? message.url.trim() : '';
        if (url && /^http:\/\//.test(url)) {
          void vscode.env.clipboard.writeText(url).then(() => {
            this.postRemoteGateway({ notice: 'Copied pairing link to clipboard.' });
          });
        }
        break;
      }
      case 'testTelegram': {
        const bridge = this.deps.getTelegramBridge?.();
        if (!bridge || !bridge.isConfigured()) {
          vscode.window.showWarningMessage('Clanker Controller:Configure Telegram before sending a test ping.');
          break;
        }
        bridge.sendMessage('🚀 Clanker Controller:Test message from your workspace! Connection verified.')
          .then((ok) => {
            if (ok) vscode.window.showInformationMessage('Clanker Controller:Test message sent successfully.');
            else vscode.window.showErrorMessage('Clanker Controller:Failed to send Telegram test message.');
          })
          .catch((err) => vscode.window.showErrorMessage(`Clanker Controller:Telegram error (${err.message}).`));
        break;
      }
      case 'disconnectTelegram': void this.deps.disconnectTelegram?.().then(() => this.pushFleet()); break;
      case 'startTunnel': {
        this.deps.startTunnel?.()
          .then(() => this.pushFleet())
          .catch((err) => {
            vscode.window.showErrorMessage(`Clanker Controller:Unable to start Cloudflare Tunnel (${err.message}). Make sure 'cloudflared' is installed.`);
            this.pushFleet();
          });
        break;
      }
      case 'stopTunnel': void this.deps.stopTunnel?.().then(() => this.pushFleet()); break;
      case 'cloudWarmup': void this.deps.cloudWarmup?.handle(message); break;
      case 'setConfirmExternalLinks':
      case 'setCliTelemetry': {
        if (typeof message.enabled === 'boolean') {
          const isLinks = message.type === 'setConfirmExternalLinks';
          const key = isLinks ? 'confirmExternalLinks' : 'cliTelemetry';
          const label = isLinks ? 'external link confirmation' : 'CLI telemetry';
          void Promise.resolve(vscode.workspace.getConfiguration('aiChatPanel').update(key, message.enabled, vscode.ConfigurationTarget.Global)).catch((error) => {
            log.error('Settings', `Could not save ${label}`, error);
            void vscode.window.showErrorMessage(`Clanker could not save the ${label} setting.`);
            void this.pushFleet();
          });
        }
        break;
      }
      case 'openAgyConfig': {
        const binary = locate('gemini').path;
        if (!binary) {
          void vscode.window.showWarningMessage('Clanker Controller: Antigravity CLI (agy) was not found. Install or connect it in Settings first.');
          break;
        }
        const shim = /\.cmd$/i.test(binary) ? resolveShim(binary) : null;
        const env = accountEnv('gemini');
        const terminal = vscode.window.createTerminal({
          name: 'Agy /config · Telemetry',
          cwd: this.deps.workspaceDir,
          shellPath: shim?.command || binary,
          shellArgs: shim?.args || [],
          ...(Object.keys(env).length ? { env } : {}),
          message: 'Type /config and toggle Enable Telemetry, then type /exit (or press Ctrl+D twice) to close.',
        });
        terminal.show(false);
        break;
      }
      case 'requestResets': this.view?.webview.postMessage({ type: 'resets', credits: this.deps.resetCredits.list() }); break;
      case 'requestUsageHistory': {
        this.usageHistory ||= new UsageHistoryAggregator();
        if (message.force) this.usageHistory.cache.clear();
        const seq = (this.usageHistorySeq = (this.usageHistorySeq || 0) + 1);
        const meter = this.deps.getCostMeter?.();
        const registry = this.deps.projects || this.deps.chatWindowManager?.deps?.projects;
        const registeredProjects = registry?.list?.() || [];
        const iconById = new Map();
        for (const p of registeredProjects) {
          if (!p?.id) continue;
          const desc = describeProject(p);
          if (desc.iconUri) iconById.set(String(p.id), desc.iconUri);
        }
        void this.usageHistory.computeFromStoreAsync({
          chatStore: this.deps.chatStore,
          projects: registeredProjects,
          livePrices: meter?.live?.prices || {},
          liveAt: meter?.live?.fetchedAt || null,
          range: message.range || '30d',
          isCancelled: () => seq !== this.usageHistorySeq || !this.view,
        }).then((data) => {
          if (!data || seq !== this.usageHistorySeq) return;
          const attachIcon = (entry) => {
            if (!entry || !entry.id) return entry;
            const iconUri = iconById.get(String(entry.id)) || null;
            return iconUri ? { ...entry, iconUri } : entry;
          };
          const enriched = {
            ...data,
            byProject: Array.isArray(data.byProject) ? data.byProject.map(attachIcon) : [],
            projectStats: data.projectStats
              ? {
                  ...data.projectStats,
                  most: attachIcon(data.projectStats.most),
                  least: attachIcon(data.projectStats.least),
                }
              : data.projectStats,
          };
          this.view?.webview.postMessage({ type: 'usageHistory', data: enriched });
        }, (error) => {
          log.error('usage history', 'Could not compute usage history:', error);
          if (seq === this.usageHistorySeq) this.view?.webview.postMessage({ type: 'usageHistory', error: error?.message || 'Could not read usage history.' });
        });
        break;
      }
      case 'addReset': this.deps.resetCredits.addManual({ provider: String(message.provider), title: message.title, expiresAt: Number(message.expiresAt) }); this.deps.broadcastResets(); break;
      case 'removeReset': if (this.deps.resetCredits.remove(String(message.id))) this.deps.broadcastResets(); break;
      case 'setStatusWording': if (STATUS_WORDING_MODES.has(message.mode)) void vscode.workspace.getConfiguration('aiChatPanel').update('statusWording', message.mode, vscode.ConfigurationTarget.Global); break;
      case 'openFormattingLog': void this.openFormattingLog(); break;
      case 'setCompliance': if (COMPLIANCE_SETTINGS[message.key]) void vscode.workspace.getConfiguration('aiChatPanel').update(COMPLIANCE_SETTINGS[message.key], Boolean(message.value), vscode.ConfigurationTarget.Global); break;
      case 'setSidebarControl': {
        if (!SIDEBAR_CONTROLS.some(item => item.id === message.id) || typeof message.enabled !== 'boolean') break;
        sidebarControlWrites = sidebarControlWrites.then(async () => {
          const enabled = sidebarControls().filter(id => id !== message.id);
          if (message.enabled) {
            const index = enabled.indexOf(message.before);
            enabled.splice(index < 0 ? enabled.length : index, 0, message.id);
          }
          await vscode.workspace.getConfiguration('aiChatPanel').update('sidebarControls', enabled, vscode.ConfigurationTarget.Global);
        }).catch(error => {
          this.view?.webview.postMessage({ type: 'sidebarControls', value: sidebarControls() });
          void vscode.window.showErrorMessage(`Could not save sidebar settings: ${error.message}`);
        });
        return sidebarControlWrites;
      }
      case 'setRailLimit': if (Object.hasOwn(RAIL_LIMIT_DEFAULTS, message.key) && Number.isInteger(message.value) && message.value >= 0) void vscode.workspace.getConfiguration('aiChatPanel').update(message.key, railLimit(message.key, message.value), vscode.ConfigurationTarget.Global); break;
      case 'setChatNames': if (CHAT_NAME_SOURCES.includes(message.value)) void vscode.workspace.getConfiguration('aiChatPanel').update('chatNames', message.value, vscode.ConfigurationTarget.Global); break;
      case 'setAntigravityRing': if (ANTIGRAVITY_RINGS.includes(message.value)) void vscode.workspace.getConfiguration('aiChatPanel').update('antigravityRing', message.value, vscode.ConfigurationTarget.Global); break;
      case 'requestAcpAgents':
      case 'detectAcpProviders':
      case 'requestUnifiedProviders':
        this.postAcpAgents();
        break;
      case 'quickAddAcpAgent': {
        const id = normalizeAcpAgentId(message.id);
        const preset = id ? resolveAcpPreset(id) : null;
        const command = (typeof message.command === 'string' && message.command.trim()) || preset?.command || '';
        const args = message.args !== undefined ? parseArgsString(message.args) : (preset?.args ? [...preset.args] : ['acp']);
        const clean = sanitizeAcpAgentEntry(id, {
          label: message.label || preset?.label || undefined,
          command,
          args,
          color: message.color || preset?.color || undefined,
          model: message.model || undefined,
          mode: message.mode || undefined,
        });
        if (!clean) {
          this.postAcpAgents({ error: 'Unable to add provider: missing command or invalid ID.' });
          break;
        }
        const current = sanitizeAcpAgents(readAcpAgentsSetting());
        if (current[clean.id]?.env) clean.spec.env = current[clean.id].env;
        current[clean.id] = clean.spec;
        const cwd = this.deps.workspaceDir || process.cwd();
        void Promise.resolve(vscode.workspace.getConfiguration('aiChatPanel').update('acpAgents', current, vscode.ConfigurationTarget.Global))
          .then(async () => {
            this.deps.syncAcpAgents?.({ discover: false });
            const result = await probeAcpAgent({ id: clean.id, command: clean.spec.command, args: clean.spec.args || [], env: clean.spec.env, cwd, timeoutMs: 9000 });
            acpProbeResultsByAgent.set(clean.id, result);
            if (result.ok) {
              const disc = await discoverAcpAgentModels({ id: clean.id, spec: clean.spec, cwd, probeResult: result });
              if (disc.models.length) acpDiscoveredModelsByAgent.set(clean.id, disc.models);
              this.deps.syncAcpAgents?.({ discover: false });
              this.view?.webview.postMessage({ type: 'acpProbeResult', id: clean.id, ...result, discoveredCount: disc.discoveredCount });
            } else {
              this.view?.webview.postMessage({ type: 'acpProbeResult', id: clean.id, ...result });
            }
            this.broadcastAcpAgents({ savedId: clean.id });
          })
          .catch((error) => this.postAcpAgents({ error: error?.message || String(error) }));
        break;
      }
      case 'installAcpAgent': {
        const id = normalizeAcpAgentId(message.id) || String(message.id || '').trim().toLowerCase();
        const preset = id ? resolveAcpPreset(id) : null;
        const plan = buildInstallTerminalCommand({
          id,
          name: message.label || preset?.label || id,
          installCommand: message.installHint || preset?.installHint || '',
          docsUrl: message.docsUrl || preset?.docsUrl || '',
        });
        if (plan.command) {
          const term = vscode.window.createTerminal({ name: `Install ${preset?.label || id}` });
          term.show(true);
          term.sendText(plan.command, true);
          const sub = vscode.window.onDidCloseTerminal((closed) => {
            if (closed !== term) return;
            sub.dispose();
            this.deps.syncAcpAgents?.({ discover: true });
            this.broadcastAcpAgents();
          });
        } else if (plan.docsUrl) {
          void vscode.env.openExternal(vscode.Uri.parse(plan.docsUrl));
        }
        break;
      }
      case 'signInAcpAgent': {
        const id = normalizeAcpAgentId(message.id) || String(message.id || '').trim().toLowerCase();
        const configured = sanitizeAcpAgents(readAcpAgentsSetting())[id];
        const preset = id ? resolveAcpPreset(id) : null;
        const authSpec = getAcpAuthSpec(id, configured || (preset ? { command: preset.command } : null));
        if (authSpec?.command) {
          const term = vscode.window.createTerminal({ name: `Sign in · ${configured?.label || preset?.label || id}` });
          term.show(true);
          term.sendText([authSpec.command, ...authSpec.args].join(' '), true);
          const sub = vscode.window.onDidCloseTerminal((closed) => {
            if (closed !== term) return;
            sub.dispose();
            this.deps.syncAcpAgents?.({ discover: true, forceDiscoverId: id });
            this.broadcastAcpAgents();
          });
        } else if (preset?.docsUrl) {
          void vscode.env.openExternal(vscode.Uri.parse(preset.docsUrl));
        }
        break;
      }
      case 'refreshAcpModels': {
        const targetId = normalizeAcpAgentId(message.id);
        this.deps.syncAcpAgents?.({ discover: true, forceDiscoverId: targetId || null });
        break;
      }
      case 'saveAcpAgent': {
        const clean = sanitizeAcpAgentEntry(message.id, {
          label: message.label,
          command: message.command,
          args: message.args,
          model: message.model,
          mode: message.mode,
          color: message.color,
          env: message.env,
        });
        if (!clean) {
          this.postAcpAgents({ error: 'Enter a valid agent ID (lowercase letters, digits, hyphens) and command.' });
          break;
        }
        const current = sanitizeAcpAgents(readAcpAgentsSetting());
        const prevId = normalizeAcpAgentId(message.previousId);
        if (prevId && prevId !== clean.id && Object.hasOwn(current, prevId)) {
          delete current[prevId];
          acpDiscoveredModelsByAgent.delete(prevId);
          acpProbeResultsByAgent.delete(prevId);
        }
        if (!clean.spec.env && current[clean.id]?.env) clean.spec.env = current[clean.id].env;
        current[clean.id] = clean.spec;
        void Promise.resolve(vscode.workspace.getConfiguration('aiChatPanel').update('acpAgents', current, vscode.ConfigurationTarget.Global))
          .then(() => {
            this.deps.syncAcpAgents?.({ discover: true, forceDiscoverId: clean.id });
            this.broadcastAcpAgents({ savedId: clean.id });
          })
          .catch((error) => this.postAcpAgents({ error: error?.message || String(error) }));
        break;
      }
      case 'testAcpAgent': {
        const id = normalizeAcpAgentId(message.id) || String(message.id || '').trim().toLowerCase() || 'acp';
        const configured = sanitizeAcpAgents(readAcpAgentsSetting())[id];
        const command = typeof message.command === 'string' && message.command.trim()
          ? message.command.trim()
          : (configured?.command || '');
        const args = message.args !== undefined
          ? parseArgsString(message.args)
          : (configured?.args || []);
        const env = (message.env && typeof message.env === 'object' && !Array.isArray(message.env))
          ? message.env
          : configured?.env;
        if (!command) {
          this.view?.webview.postMessage({
            type: 'acpProbeResult',
            id,
            ok: false,
            commandFound: false,
            error: 'Enter a CLI command to test.',
          });
          break;
        }
        const cwd = this.deps.workspaceDir || process.cwd();
        void probeAcpAgent({ id, command, args, env, cwd, timeoutMs: 9000 })
          .then(async (result) => {
            acpProbeResultsByAgent.set(id, result);
            let discoveredCount = 0;
            if (result.ok && configured) {
              try {
                const disc = await discoverAcpAgentModels({ id, spec: { ...configured, command, args, ...(env ? { env } : {}) }, cwd, probeResult: result });
                discoveredCount = disc.discoveredCount;
                if (disc.models.length) {
                  acpDiscoveredModelsByAgent.set(id, disc.models);
                  this.deps.syncAcpAgents?.({ discover: false });
                }
              } catch { /* best effort */ }
            }
            this.view?.webview.postMessage({ type: 'acpProbeResult', id, ...result, discoveredCount });
            this.broadcastAcpAgents();
          })
          .catch((error) => {
            const errRes = { ok: false, commandFound: false, error: error?.message || String(error) };
            acpProbeResultsByAgent.set(id, errRes);
            this.view?.webview.postMessage({
              type: 'acpProbeResult',
              id,
              ...errRes,
            });
          });
        break;
      }
      case 'deleteAcpAgent': {
        const id = normalizeAcpAgentId(message.id);
        if (!id) break;
        const current = sanitizeAcpAgents(readAcpAgentsSetting());
        if (Object.hasOwn(current, id)) {
          delete current[id];
          acpDiscoveredModelsByAgent.delete(id);
          acpProbeResultsByAgent.delete(id);
          void Promise.resolve(vscode.workspace.getConfiguration('aiChatPanel').update('acpAgents', current, vscode.ConfigurationTarget.Global))
            .then(() => {
              this.deps.syncAcpAgents?.({ discover: false });
              this.broadcastAcpAgents({ deletedId: id });
            })
            .catch((error) => this.postAcpAgents({ error: error?.message || String(error) }));
        } else {
          this.postAcpAgents();
        }
        break;
      }
      case 'setCadUpAxis': if (CAD_UP_AXES.includes(message.axis)) void vscode.workspace.getConfiguration('aiChatPanel').update('cadUpAxis', message.axis, vscode.ConfigurationTarget.Global); break;
      case 'setCadProgramOrientation': {
        const id = String(message.programId || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 48);
        const upAxis = String(message.upAxis || '').toLowerCase();
        if (id && CAD_UP_AXES.includes(upAxis)) {
          const next = { ...cadProgramOrientations() };
          const entry: CadProgramOrientation = { upAxis };
          if (typeof message.label === 'string' && message.label.trim()) entry.label = message.label.trim().slice(0, 64);
          if (Number.isFinite(message.yaw)) entry.yaw = Number(message.yaw);
          if (Number.isFinite(message.pitch)) entry.pitch = Math.max(-1.55, Math.min(1.55, Number(message.pitch)));
          next[id] = entry;
          void vscode.workspace.getConfiguration('aiChatPanel').update('cadProgramOrientations', next, vscode.ConfigurationTarget.Global);
        }
        break;
      }
      case 'deleteCadProgramOrientation': {
        const id = String(message.programId || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 48);
        if (id) {
          const next = { ...cadProgramOrientations() };
          if (Object.hasOwn(next, id)) {
            delete next[id];
            void vscode.workspace.getConfiguration('aiChatPanel').update('cadProgramOrientations', next, vscode.ConfigurationTarget.Global);
          }
        }
        break;
      }
      case 'setCadStyleProjection': {
        const styleId = String(message.style || '').toLowerCase().replace(/[^a-z0-9_:-]/g, '').slice(0, 48);
        const proj = String(message.projection || '').toLowerCase();
        if (styleId && CAD_PROJECTIONS.includes(proj)) {
          const next = { ...cadStyleProjections(), [styleId]: proj };
          void vscode.workspace.getConfiguration('aiChatPanel').update('cadStyleProjections', next, vscode.ConfigurationTarget.Global);
        }
        break;
      }
      case 'setTimeFormat': {
        if (message.format) {
          void vscode.workspace.getConfiguration('aiChatPanel').update('timeFormat', message.format, vscode.ConfigurationTarget.Global);
        }
        break;
      }
      // Settings > Voice. The configuration listener in activate() restarts the hotkey and tells every window.
      case 'setVoiceHotkey': void vscode.workspace.getConfiguration('aiChatPanel').update('voiceHotkey', String(message.hotkey || ''), vscode.ConfigurationTarget.Global); break;
      case 'setVoiceMode': void vscode.workspace.getConfiguration('aiChatPanel').update('voiceHotkeyMode', message.mode === 'hold' ? 'hold' : 'toggle', vscode.ConfigurationTarget.Global); break;
      case 'checkHotkeyConflicts': {
        const result = this.deps.checkHotkeyConflicts?.(String(message.hotkey || '')) || { chord: null, conflicts: [], editorKey: null, uncheckedSources: [] };
        void this.view?.webview.postMessage({ type: 'hotkeyConflicts', hotkey: String(message.hotkey || ''), ...result });
        break;
      }
      case 'hotkeyProbeStart': {
        const res = this.deps.startHotkeyProbe?.(this.view);
        if (res && !res.ok) void this.view?.webview.postMessage({ type: 'hotkeyProbeEnded', error: res.error });
        break;
      }
      case 'hotkeyProbeStop': this.deps.stopHotkeyProbe?.(); break;
      case 'setupLinuxPortal': this.deps.setupLinuxPortal?.({ preferredHotkey: String(message.hotkey || ''), configure: Boolean(message.configure) }); break;
      case 'openKeybindings': void vscode.commands.executeCommand('workbench.action.openGlobalKeybindings', String(message.query || 'aiChatPanel.dictateToggle')); break;
      case 'enableEditorShortcuts': void vscode.workspace.getConfiguration('aiChatPanel').update('enableEditorShortcuts', true, vscode.ConfigurationTarget.Global); break;
      case 'setVoiceMic': void vscode.workspace.getConfiguration('aiChatPanel').update('voiceMicDevice', String(message.device || ''), vscode.ConfigurationTarget.Global); break;
      case 'setVoiceProvider': {
        const raw = String(message.provider || 'groq').toLowerCase();
        const provider = ['groq', 'cloudflare', 'custom', 'local'].includes(raw) ? raw : 'groq';
        void vscode.workspace.getConfiguration('aiChatPanel').update('voiceProvider', provider, vscode.ConfigurationTarget.Global);
        break;
      }
      case 'setLocalTextModel': void this.configureLocalTextModel(message); break;
      case 'setGroqTextModel': {
        if (getLocalChatMod().GROQ_MODELS.includes(message.model)) void vscode.workspace.getConfiguration('aiChatPanel')
          .update('groqTextModel', message.model, vscode.ConfigurationTarget.Global);
        break;
      }
      case 'setVoiceGroqModel': {
        const model = message.model === 'whisper-large-v3' ? 'whisper-large-v3' : 'whisper-large-v3-turbo';
        void vscode.workspace.getConfiguration('aiChatPanel').update('voiceGroqModel', model, vscode.ConfigurationTarget.Global);
        break;
      }
      case 'setVoiceLocalModel':
      case 'installLocalStt':
      case 'removeLocalSttModel':
      case 'setLocalDecisionModel':
      case 'installLocalDecision':
      case 'removeLocalDecisionModel': {
        const isStt = message.type.includes('Stt') || message.type === 'setVoiceLocalModel';
        const mod = isStt ? getLocalSttMod() : getLocalDecisionMod();
        const models = isStt ? mod.LOCAL_STT_MODELS : mod.LOCAL_DECISION_MODELS;
        const fallback = isStt ? mod.DEFAULT_LOCAL_MODEL : mod.DEFAULT_DECISION_MODEL;
        const cfgKey = isStt ? 'voiceLocalModel' : 'localDecisionModel';
        const svc = isStt ? this.deps.localStt : this.deps.localDecision;
        const matched = models.some((entry) => entry.id === message.model) ? message.model : null;
        if (message.type === 'setVoiceLocalModel' || message.type === 'setLocalDecisionModel') {
          void vscode.workspace.getConfiguration('aiChatPanel').update(cfgKey, matched || fallback, vscode.ConfigurationTarget.Global);
        } else {
          const model = matched || vscode.workspace.getConfiguration('aiChatPanel').get(cfgKey, fallback);
          if (message.type.startsWith('install')) void svc?.install(model);
          else svc?.removeModel(model);
        }
        break;
      }
      case 'setDecisionBackend': {
        const backend = message.backend === 'local' ? 'local' : 'cloudflare';
        void vscode.workspace.getConfiguration('aiChatPanel').update('decisionBackend', backend, vscode.ConfigurationTarget.Global);
        break;
      }
      case 'stopLocalDecision': {
        this.deps.localDecision?.stop();
        break;
      }
      // Settings > General > Project icons. The registry file is the storage; the watcher in activate() also covers an AI editing it.
      case 'requestProjectIcons': this.postProjectIcons(); break;
      case 'requestPostTurnSettings': this.postPostTurnSettings(message.projectId || null); break;
      case 'setAutoCompactThreshold': {
        const pct = compactionPolicy.normalizeCompactThresholdPercent(message.percent);
        void vscode.workspace.getConfiguration('aiChatPanel').update('autoCompactThresholdPercent', pct, vscode.ConfigurationTarget.Global)
          .then(() => {
            for (const host of this.deps.chatWindowManager?.hosts || []) void host.settingsPane?.pushFleet();
          });
        break;
      }
      case 'savePostTurnConfig': {
        const store = this.deps.chatWindowManager.deps.postTurnStore;
        if (!store) break;
        const projectId = String(message.projectId || 'default').trim() || 'default';
        const legacyVerifyCommand = vscode.workspace.getConfiguration('aiChatPanel').get('verifyCommand', '');
        const resolved = store.resolveForProject(projectId, { legacyVerifyCommand });
        if (resolved.locked) {
          this.postPostTurnSettings(projectId);
          break;
        }
        store.set(projectId, message.config || {});
        for (const host of this.deps.chatWindowManager.hosts) {
          host.postPostTurnConfig();
          host.settingsPane?.postPostTurnSettings(projectId);
        }
        break;
      }
      case 'resetPostTurnConfig': {
        const store = this.deps.chatWindowManager.deps.postTurnStore;
        if (!store) break;
        const projectId = String(message.projectId || 'default').trim() || 'default';
        store.remove(projectId);
        for (const host of this.deps.chatWindowManager.hosts) {
          host.postPostTurnConfig();
          host.settingsPane?.postPostTurnSettings(projectId);
        }
        break;
      }
      case 'pickProjectIcon': void this.pickProjectIcon(message.id); break;
      case 'detectProjectIcon': this.setProjectIcon(message.id, project => findIcon(project.root) || (vscode.window.showInformationMessage(`No favicon or logo found in ${project.name}. Choose one, or ask an AI.`), null)); break;
      case 'clearProjectIcon': this.setProjectIcon(message.id, () => ''); break;
      case 'projectIconWithAI': {
        const project = this.deps.chatWindowManager.deps.projects?.get(message.id);
        if (!project?.root) break;
        this.showInChat('prefillPrompt', { closeSettings: true, text: `Find the best favicon or logo for my project "${project.name}" in ${project.root}. Pick a square-ish PNG, SVG or ICO under 256 KB and give me its path so I can select it in Clanker Controller's project icon settings. If nothing suitable exists, say so.` });
        break;
      }
      // Settings > Voice > Dictionary. The file in the session directory is the storage; an AI editing it shows up here too.
      case 'requestVoiceDictionary': void this.postVoiceDictionary(); break;
      case 'voiceDictionaryAdd': case 'voiceDictionaryEdit': case 'voiceDictionaryRemove': case 'voiceDictionaryMove': case 'voiceDictionaryClearScanned': case 'voiceDictionarySuggestion': void this.changeVoiceDictionary(message); break;
      case 'voiceDictionaryScan': void this.scanVoiceDictionary(message); break;
      case 'voiceDictionarySetAutoScan': {
        const enabled = Boolean(message.enabled);
        void vscode.workspace.getConfiguration('aiChatPanel').update('voiceDictionaryAutoScan', enabled, vscode.ConfigurationTarget.Global)
          .then(async () => {
            if (enabled) {
              triggerAutoVoiceScan({ priorityId: this.deps.chatWindowManager.activeHost?.chat?.projectId || '' });
            }
            await this.postVoiceDictionary({ autoScan: enabled });
          });
        break;
      }
      case 'voiceDictionaryWithAI': {
        const projectList = (this.deps.chatWindowManager.deps.projects?.list() || []).map((project) => `${project.id}: ${project.name}`).join('; ') || 'none yet';
        this.showInChat('prefillPrompt', { closeSettings: true, text: `Help me edit my dictation dictionary, the spellings speech-to-text should favour. It is the JSON file ${voicePaths().dictionaryFile}: { "version": 2, "terms": [{ "term": "SimTalk", "enabled": true, "addedAt": 0, "projectId": "<project id>", "source": "ai" }], "ignored": [], "pending": {} }. My projects, as id: name, are ${projectList}. Read the file first and keep every entry and field you are not asked to change (entries with "source": "scan" came from a project scan, and "weight" ranks them). A word belongs to one project (set its "projectId") or is shared by every project (leave "projectId" out); shared words get only a small part of each recording's slots, so share only what I use everywhere. A term is one word or short name of at most ${voiceDictionary.MAX_TERM_LENGTH} characters, spelled exactly as it should appear, and appears once per project and once among the shared words, ignoring case. Keep the file under ${voiceDictionary.LIMITS.entries} entries. Clanker ranks the words itself for every recording (recent use, the chat's project), so the order does not matter and there is nothing to prioritise; the fields uses, lastUsedAt, usedIn, shareDismissed and pending are its own bookkeeping, so leave them as they are. Set "enabled": false instead of deleting a word I might want back. Write valid JSON and nothing else to the file. My requested changes: ` });
        break;
      }
      case 'requestMicDevices': void Promise.resolve(this.deps.listMicDevices?.()).then((found) => this.view?.webview.postMessage({ type: 'micDevices', devices: [...new Set(found?.devices || [])], automatic: found?.automatic || '' })); break;
      case 'startMicTest': void this.deps.startMicTest?.(this.view, { device: typeof message.device === 'string' ? message.device : undefined }); break;
      case 'stopMicTest': void this.deps.stopMicTest?.({ view: this.view, reason: 'stopped' }); break;
      case 'saveGroqKey': void this.deps.groqAccount.save(message.key).then((result) => this.view?.webview.postMessage({ type: 'groqResult', action: 'save', ...result })); break;
      case 'clearGroqKey': void this.deps.groqAccount.clear(); break;
      case 'saveCustomProvider':
        void this.deps.saveCustomProvider?.(message).then((result) => this.view?.webview.postMessage({ type: 'customProviderResult', action: 'save', ...(result || { ok: false, error: 'Unavailable.' }) }));
        break;
      case 'clearCustomProviderKey':
        void this.deps.clearCustomProviderKey?.().then(() => this.view?.webview.postMessage({ type: 'customProviderResult', action: 'clear', ok: true }));
        break;
      case 'checkGroqUsage':
        void loadVoiceRouterModules()
          .then(([, groq]) => this.deps.groqAccount.check(groq.probeRateLimits))
          .then((result) => this.view?.webview.postMessage({ type: 'groqResult', action: 'check', ...result }));
        break;
      case 'openGroqConsole': void vscode.env.openExternal(vscode.Uri.parse(message.page === 'usage' ? 'https://console.groq.com/dashboard/usage' : 'https://console.groq.com/keys')); break;
      case 'openRoutingLink': {
        const url = ROUTING_LINKS[message.key];
        if (url) void vscode.env.openExternal(vscode.Uri.parse(url));
        break;
      }
      case 'setPermissionMode': {
        if (message.mode) {
          void vscode.workspace.getConfiguration('aiChatPanel').update('permissionMode', message.mode, vscode.ConfigurationTarget.Global);
        }
        break;
      }
      case 'settingsFileExport': void this.exportSettingsFile(); break;
      case 'applyRecommendedSettings': {
        void applyRecommendedSettings(vscode.workspace.getConfiguration('aiChatPanel'), vscode.ConfigurationTarget.Global).then(result => {
          this.settingsFileResult({ action: 'recommend', ...result });
          void this.pushFleet();
        }, error => this.settingsFileResult({ action: 'recommend', ok: false, errors: [error.message] }));
        break;
      }
      case 'settingsFileEdit': void this.editSettingsFile(); break;
      case 'settingsFileImport': void this.importSettingsFile(); break;
      case 'repairClanker': void this.repairClanker(); break;
      case 'resetClanker': void this.resetClanker(); break;
      case 'openTerminal': {
        const brand = message.brand;
        const agent = message.agentId || 'claude';
        const session = this.deps.sessionManager?.get(brand && this.deps.sessionManager.get(brand) ? brand : agent);
        if (session) session.focus();
        else void vscode.commands.executeCommand('workbench.action.terminal.toggleTerminal');
        break;
      }
      default: break;
    }
  }

  /**
   * P17-W: the System tab. Every catalog model with its resolved CLI, plus the
   * background services. `ping` also runs `<cli> --version` (headless, 8s cap).
   */
  async pushFleet(ping = false) {
    if (!this.view) return;
    const version = (file) => new Promise((resolve) => {
      const shim = /\.cmd$/i.test(file) ? resolveShim(file) : null;
      if (/\.cmd$/i.test(file) && !shim) { resolve(''); return; }
      execFile(shim ? shim.command : file, [...(shim ? shim.args : []), '--version'], { windowsHide: true, timeout: 8000 }, (error, stdout) => resolve(error ? null : String(stdout).trim().split(/\r?\n/)[0]));
    });
    const clis = {};
    for (const agent of providers.ids()) {
      const found = locate(agent).path;
      clis[agent] = { path: found, version: ping && found ? await version(found) : undefined };
    }
    const models = getModelCatalog().map(({ id, label, agent, model, effort }) => ({ id, label, agent, model, effort }));
    const services = {
      watchdog: Boolean(this.deps.watchdog?.timer),
      ...(this.deps.getServices?.() || {}),
      statusBar: vscode.workspace.getConfiguration('aiChatPanel').get('showStatusBar', false),
      autoContinueOnLimit: vscode.workspace.getConfiguration('aiChatPanel').get('autoContinueOnLimit', true),
      syncWorkspaceFolders: vscode.workspace.getConfiguration('aiChatPanel').get('syncWorkspaceFolders', false),
      enableEditorShortcuts: vscode.workspace.getConfiguration('aiChatPanel').get('enableEditorShortcuts', false),
      oomGuard: vscode.workspace.getConfiguration('aiChatPanel').get('oomGuard', false),
      openChatOnStartup: vscode.workspace.getConfiguration('aiChatPanel').get('openChatOnStartup', false),
      autoUpdateClis: vscode.workspace.getConfiguration('aiChatPanel').get('autoUpdateClis', false),
      autoUpdateApps: vscode.workspace.getConfiguration('aiChatPanel').get('autoUpdateApps', false),
      cliTelemetry: cliTelemetryEnabled(),
      confirmExternalLinks: vscode.workspace.getConfiguration('aiChatPanel').get('confirmExternalLinks', false),
      completionSound: vscode.workspace.getConfiguration('aiChatPanel').get('completionSound', true),
      mediaVolume: mediaVolume(),
      resetNotifications: vscode.workspace.getConfiguration('aiChatPanel').get('resetNotifications', true),
      workContextIcons: vscode.workspace.getConfiguration('aiChatPanel').get('workContextIcons', false),
      chatFolders: chatFoldersEnabled(),
      autoCompactThresholdPercent: compactionPolicy.normalizeCompactThresholdPercent(vscode.workspace.getConfiguration('aiChatPanel').get('autoCompactThresholdPercent', 90)),
      openFailedToolCards: openFailedToolCards(),
      suggestActiveFile: suggestActiveFileEnabled(),
      systemPrompt: systemPromptConfig(),
      formattingPrompt: formattingPromptConfig(),
      detailLevel: detailLevel(),
      statusWording: statusWording(),
      flagUnrenderedEvents: flagUnrenderedEventsEnabled(),
      formattingLog: formattingLogEnabled(),
      rail: railLimits(),
      sessionWarmup: this.deps.getSessionWarmup?.(),
      cloudWarmup: this.deps.cloudWarmup?.snapshot(),
      permissionMode: vscode.workspace.getConfiguration('aiChatPanel').get('permissionMode', 'fullAccess'),
      compliance: { scout: vscode.workspace.getConfiguration('aiChatPanel').get('complianceScout', true), redact: vscode.workspace.getConfiguration('aiChatPanel').get('complianceRedact', true) },
      voice: this.deps.getVoice?.(),
      routing: await this.deps.routing?.snapshot(),
    };
    this.view.webview.postMessage({ type: 'fleet', models, clis, services, pinged: ping });
  }

  async runInterrupted(taskId) {
    try {
      if (!await this.deps.watchdog.runNow(taskId)) vscode.window.showInformationMessage('Clanker Controller:another scheduled task is still running. Reschedule this one, or run it once that finishes.');
    } catch (error) { vscode.window.showWarningMessage(error.message); }
  }

  extensionConfig(workspaceDir) {
    return { workspaceDir, env: { ...process.env, ...accountEnv('codex'), ...accountEnv('copilot'), ...accountEnv('grok') }, geminiHome: accountEnv('gemini').HOME || os.homedir() };
  }

  activeWorkspaceDir() {
    const active = this.chatHost || this.deps.chatWindowManager?.activeHost;
    if (active?.run?.deps?.workspaceDir) return active.run.deps.workspaceDir;
    const project = active?.chat?.projectId && this.deps.chatWindowManager?.deps?.projects?.get(active.chat.projectId);
    return project?.root || this.deps.chatWindowManager?.deps?.workspaceDir || this.deps.workspaceDir || '';
  }

  getSkillPrefs() {
    return normalizeSkillPrefs(this.deps.skillPrefsStore?.get());
  }

  saveSkillPrefs(prefs) {
    const clean = normalizeSkillPrefs(prefs);
    this.deps.skillPrefsStore?.set(clean);
    this.broadcastSkills();
    return clean;
  }

  broadcastSkills() {
    const seen = new Set();
    const push = (pane) => {
      if (!pane?.view?.webview || seen.has(pane.view.webview)) return;
      seen.add(pane.view.webview);
      pane.postSkills();
    };
    push(this);
    for (const host of this.deps.chatWindowManager?.hosts || []) push(host.settingsPane);
  }

  settingsFileResult(result) { void this.view?.webview.postMessage({ type: 'settingsFileResult', ...result }); }

  /** Export: a copy of the current settings file, wherever the user saves it. */
  async exportSettingsFile() {
    const settingsFile = this.deps.settingsFile;
    if (!settingsFile) return;
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(os.homedir(), 'Downloads', 'clanker-settings.json')), saveLabel: 'Export', filters: { 'JSON files': ['json'] } });
    if (!target?.fsPath) return;
    try {
      await fs.promises.writeFile(target.fsPath, settingsFile.text());
      this.settingsFileResult({ action: 'export', ok: true, path: target.fsPath });
    } catch (error) { this.settingsFileResult({ action: 'export', ok: false, errors: [`Could not save the file: ${error.message}`] }); }
  }

  async openFormattingLog() {
    try {
      const file = formattingLogFile(this.deps.sessionDir);
      await fs.promises.access(file);
      await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
    } catch (error) {
      if (error.code === 'ENOENT') vscode.window.showInformationMessage('No formatting samples recorded yet.');
      else vscode.window.showErrorMessage('Could not open the formatting log.');
    }
  }

  /** Edit: the live file opens in the editor; saving it applies the change. */
  async editSettingsFile() {
    const settingsFile = this.deps.settingsFile;
    if (!settingsFile) return;
    try {
      settingsFile.text();
      await vscode.window.showTextDocument(vscode.Uri.file(settingsFile.file), { preview: false });
      this.settingsFileResult({ action: 'edit', ok: true, path: settingsFile.file });
    } catch (error) { this.settingsFileResult({ action: 'edit', ok: false, errors: [`Could not open the file: ${error.message}`] }); }
  }

  /** Import: the picked file is checked first; one mistake and nothing changes. */
  async importSettingsFile() {
    const settingsFile = this.deps.settingsFile;
    if (!settingsFile) return;
    const picked = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Import', filters: { 'JSON files': ['json'], 'All files': ['*'] } });
    const source = picked?.[0]?.fsPath;
    if (!source) return;
    let text;
    try { text = await fs.promises.readFile(source, 'utf8'); } catch (error) { this.settingsFileResult({ action: 'import', ok: false, errors: [`Could not read the file: ${error.message}`] }); return; }
    this.settingsFileResult({ action: 'import', ...(await settingsFile.applyText(text, { trusted: true, source: 'import' })), path: source });
  }

  repairResult(result) { void this.view?.webview.postMessage({ type: 'repairResult', ...result }); }

  /** Reload is offered, never forced: a chat may be running in this window. */
  offerReload(text) {
    void vscode.window.showInformationMessage(text, 'Reload Window').then((pick) => { if (pick) void vscode.commands.executeCommand('workbench.action.reloadWindow'); });
  }

  /**
   * Repair: fix what a crash leaves behind (leftover temp files, dead locks, state files that no longer parse, a damaged
   * settings file) and look everything up again (CLI paths, CLI status, models). Chats, projects, accounts and setting values are not touched.
   */
  async repairClanker() {
    try {
      const result = repairStorage(SESSION_DIR);
      let settingsFileFixed = false;
      try { settingsFileFixed = Boolean(this.deps.settingsFile?.repair()); } catch (error) { result.failed.push(`clanker-settings.json (${error.code || error.message})`); }
      refreshBinaries();
      void this.deps.cliHub?.refreshModels?.();
      void this.pushFleet(true);
      const fixed = describeRepair(result, { settingsFileFixed });
      log.info('repair', fixed.length ? `Repaired: ${fixed.join('; ')}.` : 'Repair found nothing to fix.', result.failed.length ? `Failed: ${result.failed.join('; ')}` : '');
      this.repairResult({ action: 'repair', ok: result.failed.length === 0, fixed, errors: result.failed });
      if (result.restored.length || result.movedAside.length || settingsFileFixed) this.offerReload('Clanker Controller repaired damaged files. Reload the window so every part starts clean.');
    } catch (error) {
      log.error('repair', 'Repair failed:', error);
      this.repairResult({ action: 'repair', ok: false, fixed: [], errors: [error.message] });
    }
  }

  /** Reset: every Clanker setting and the saved layout (composer pins, queue height) back to its default. Chats, projects and accounts stay. */
  async resetClanker() {
    try {
      const settingsFile = this.deps.settingsFile;
      if (!settingsFile) throw new Error('The settings file is not available.');
      const result = await settingsFile.resetAll();
      this.deps.composerLayoutStore?.set(null);
      this.deps.skillPinMetaStore?.set({});
      this.saveQueueHeight(null);
      for (const host of this.deps.chatWindowManager?.hosts || []) void host.panel.webview.postMessage({ type: 'composerLayout', layout: this.getComposerLayout() });
      refreshBinaries();
      void this.pushFleet(true);
      log.info('repair', `Reset ${result.applied.length} settings to their defaults; previous values saved in ${result.backup}`);
      this.repairResult({ action: 'reset', ok: result.ok, fixed: [`reset ${result.applied.length} ${result.applied.length === 1 ? 'setting' : 'settings'} and the saved layout`], backup: path.basename(result.backup), errors: result.errors });
      this.offerReload('Clanker Controller was reset to its defaults. Reload the window to apply everything.');
    } catch (error) {
      log.error('repair', 'Reset failed:', error);
      this.repairResult({ action: 'reset', ok: false, fixed: [], errors: [error.message] });
    }
  }

  /** The composer's pins, shared by every chat window; null without a store (a bare test page shows every control). */
  getComposerLayout() {
    const store = this.deps.composerLayoutStore;
    return store ? normalizeComposerLayout(store.get(), { favorites: this.getSkillPrefs().favorites }) : null;
  }

  /** The height the user dragged the queue to (px), shared by every chat window; null means automatic. */
  getQueueHeight() {
    const px = Math.round(Number(this.deps.queueHeightStore?.get()));
    return Number.isFinite(px) && px >= 40 && px <= 4000 ? px : null;
  }

  saveQueueHeight(height) {
    const store = this.deps.queueHeightStore;
    if (!store) return;
    const px = Math.round(Number(height));
    const clean = height !== null && Number.isFinite(px) && px >= 40 && px <= 4000 ? px : null;
    store.set(clean);
    for (const host of this.deps.chatWindowManager?.hosts || []) void host.panel.webview.postMessage({ type: 'queueHeight', height: clean });
  }

  saveComposerLayout(layout) {
    const store = this.deps.composerLayoutStore;
    if (!store) return;
    const before = this.getComposerLayout();
    const clean = normalizeComposerLayout(layout && typeof layout === 'object' ? { ...before, ...layout } : before);
    store.set(clean);
    for (const host of this.deps.chatWindowManager?.hosts || []) void host.panel.webview.postMessage({ type: 'composerLayout', layout: clean });
    // Settings marks the pinned skills, so it hears about a change to them.
    if (pinnedSkills(before).join('\n') !== pinnedSkills(clean).join('\n') || before.showSkillNames !== clean.showSkillNames) this.broadcastSkills();
  }

  setSkillIcon(name, icon) {
    const key = String(name || '').trim();
    if (!key) return;
    const prefs = this.getSkillPrefs();
    const icons = { ...prefs.icons };
    if (!icon) delete icons[key];
    else icons[key] = icon;
    this.saveSkillPrefs({ ...prefs, icons });
  }

  setSkillAutoMatch(name, enabled) {
    const key = String(name || '').trim();
    if (!key) return;
    const prefs = this.getSkillPrefs();
    const autoMatch = { ...prefs.autoMatch, [key]: Boolean(enabled) };
    this.saveSkillPrefs({ ...prefs, autoMatch });
  }

  async configureLocalTextModel({ model, localVoice }) {
    const config = vscode.workspace.getConfiguration('aiChatPanel');
    let error = '';
    try {
      if (model) await checkLocalModel(model);
      if (model && localVoice === true) await config.update('voiceProvider', 'local', vscode.ConfigurationTarget.Global);
      await config.update('localTextModel', model || undefined, vscode.ConfigurationTarget.Global);
    } catch (failure) {
      error = failure instanceof TypeError || failure?.name === 'TimeoutError'
        ? 'Start Ollama and download the selected model, then try again.'
        : String(failure?.message || failure);
    }
    this.view?.webview.postMessage({ type: 'localTextModelResult', model, error });
    void this.pushFleet();
  }

  async handleGenerateSkillIcon(message) {
    const name = String(message?.name || '').trim();
    if (!name) return;
    const saved = this.getSkillPrefs().icons?.[name];
    const currentSvg = saved?.kind === 'svg' ? saved.svg : '';
    const previousSvg = String(message?.previousSvg || currentSvg || '');
    const avoidSvgs = Array.isArray(message?.avoidSvgs) ? message.avoidSvgs.map((s) => String(s || '')).filter(Boolean) : [];
    if (currentSvg && !avoidSvgs.includes(currentSvg)) avoidSvgs.push(currentSvg);
    const result = await generateSkillIcon({
      skill: { name, description: String(message?.description || '') },
      complete: this.deps.routing && (payload => this.deps.routing.router.call('groq', payload)),
      previousSvg,
      avoidSvgs,
    });
    if (result?.svg) {
      this.setSkillIcon(name, { kind: 'svg', svg: result.svg });
      this.view?.webview.postMessage({ type: 'skillIconGenerated', name, svg: result.svg, source: result.source });
    }
  }

  async runAddMcpServerFlow() {
    const workspaceDir = this.activeWorkspaceDir();
    const targets = [
      ...(workspaceDir ? [{ label: 'Workspace (.mcp.json)', description: 'Shared project MCP config (Claude / Antigravity / tools)', id: 'workspace' }] : []),
      { label: 'Claude Code', description: '~/.claude.json', id: 'claude' },
      { label: 'Codex', description: '~/.codex/config.toml', id: 'codex' },
      { label: 'Antigravity (Gemini)', description: '~/.gemini/antigravity-cli/settings.json', id: 'gemini' },
      { label: 'GitHub Copilot', description: '~/.copilot/mcp-config.json', id: 'copilot' },
      { label: 'Grok', description: '~/.grok/config.toml', id: 'grok' },
    ];
    const target = await vscode.window.showQuickPick(targets, { placeHolder: 'Where should this MCP server be added?' });
    if (!target) return;
    const name = await vscode.window.showInputBox({ prompt: 'MCP server name', placeHolder: 'e.g. figma, github, postgres' });
    if (!name?.trim()) return;
    const transport = await vscode.window.showQuickPick([
      { label: 'stdio (command)', description: 'Run a local command such as npx or uvx', id: 'stdio' },
      { label: 'HTTP URL', description: 'Connect to a Streamable HTTP endpoint', id: 'http' },
      ...(['workspace', 'claude'].includes(target.id) ? [{ label: 'SSE URL', description: 'Connect to a legacy SSE endpoint', id: 'sse' }] : []),
    ], { placeHolder: 'Choose MCP transport' });
    if (!transport) return;
    let command = '';
    let args = [];
    let url = '';
    if (transport.id !== 'stdio') {
      url = (await vscode.window.showInputBox({ prompt: 'MCP server URL', placeHolder: 'https://mcp.example.com/mcp' })) || '';
      if (!url.trim()) return;
    } else {
      command = (await vscode.window.showInputBox({ prompt: 'Executable name or full path', placeHolder: 'npx' }))?.trim();
      if (!command) return;
      const input = await vscode.window.showInputBox({ prompt: 'Arguments as a JSON array', value: '[]', placeHolder: '["-y", "server-package"]',
        validateInput: value => { try { const a = JSON.parse(value); if (Array.isArray(a) && a.every(v => typeof v === 'string')) return; } catch {} return 'Enter a JSON array of strings.'; } });
      if (input === undefined) return;
      args = JSON.parse(input);
    }
    try {
      const added = addMcpServer({ target: target.id, name, transport: transport.id, command, args, url, ...this.extensionConfig(workspaceDir) });
      this.broadcastSkills();
      const action = await vscode.window.showInformationMessage(`Added MCP server "${added.name}" to ${path.basename(added.file)}.`, 'Open config');
      if (action === 'Open config') void vscode.window.showTextDocument(vscode.Uri.file(added.file));
    } catch (error) {
      vscode.window.showErrorMessage(`Could not add MCP server: ${error.message}`);
    }
  }

  async runManageCliExtensions() {
    const workspaceDir = this.activeWorkspaceDir();
    const { mcps, plugins, paths } = discoverCliExtensions(this.extensionConfig(workspaceDir));
    const runInTerminal = (title, cmd) => {
      const term = vscode.window.createTerminal({ name: title, cwd: workspaceDir || undefined });
      term.show(true);
      term.sendText(cmd, true);
    };
    const openConfig = (file, defaultContent = '{}\n') => {
      if (!file) return;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (!fs.existsSync(file)) fs.writeFileSync(file, defaultContent, 'utf8');
      void vscode.window.showTextDocument(vscode.Uri.file(file));
    };
    const runClaude = async args => {
      const binary = locate('claude').path;
      if (!binary) return vscode.window.showWarningMessage('Claude Code is unavailable. Check the CLI connection in Settings.');
      const result: AnyRecord = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Claude Code · ' + args.slice(0, 2).join(' ') },
        () => runCli(binary, args, 120000, undefined, '', 'claude', workspaceDir || undefined));
      const content = (result.stdout + '\n' + result.stderr).trim() || (result.ok ? 'No entries.' : 'Claude Code did not return a result.');
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content, language: 'plaintext' }), { preview: true });
    };
    const manageClaude = async () => {
      const actions = [
        ['plugin', 'install'], ['plugin', 'enable'], ['plugin', 'disable'], ['plugin', 'update'],
        ['plugin', 'uninstall'], ['mcp', 'login'], ['mcp', 'logout'],
      ];
      const pick = await vscode.window.showQuickPick(actions.map(args => ({ label: args.join(' '), args })), { title: 'Manage Claude Code plugins and MCP access' });
      if (!pick) return;
      const plugin = pick.args[0] === 'plugin';
      const name = await vscode.window.showInputBox({ prompt: plugin ? 'Plugin name or plugin@marketplace' : 'MCP server name',
        validateInput: value => /^[a-zA-Z0-9][a-zA-Z0-9._:@-]*$/.test(value) ? undefined : 'Enter a plugin or server identifier.' });
      if (!name) return;
      const args = [...pick.args, name];
      if (plugin) {
        const scope = await vscode.window.showQuickPick(['user', 'project', 'local'], { title: 'Claude plugin installation scope' });
        if (!scope) return;
        args.push('--scope', scope);
      }
      if (pick.args[1] === 'uninstall' && await vscode.window.showWarningMessage('Uninstall ' + name + '?', { modal: true }, 'Uninstall') !== 'Uninstall') return;
      await runClaude(args);
      this.broadcastSkills();
    };
    const runtime = (this.chatHost || this.deps.chatWindowManager?.activeHost)?.run?.claudeExtensions;
    const items = [
      { label: '$(add) Add MCP server…', description: 'Claude Code, Codex, Antigravity, Copilot, or workspace', run: () => void this.runAddMcpServerFlow() },
      { label: 'Claude Code · Manage plugin or MCP access…', description: 'Install, update or toggle a plugin, or authenticate a server', run: manageClaude },
      { label: 'Claude Code · Check MCP connections', description: 'Query the installed CLI in this chat’s working folder', run: () => runClaude(['mcp', 'list']) },
      { label: 'Claude Code · List installed plugins', description: 'Show the native plugin inventory, including disabled entries', run: () => runClaude(['plugin', 'list', '--json']) },
      ...(runtime ? [
        { label: 'Last Claude session in this chat', kind: vscode.QuickPickItemKind.Separator },
        ...[...runtime.mcps.map(m => ({ ...m, kind: 'MCP' })), ...runtime.plugins.map(p => ({ ...p, kind: 'plugin' }))].map(item =>
          ({ label: item.name, description: item.kind + ' · ' + item.status, run: () => runClaude(item.kind === 'MCP' ? ['mcp', 'list'] : ['plugin', 'list', '--json']) })),
      ] : []),
      { label: '$(terminal) Codex: MCP CLI', description: 'Runs codex mcp list', run: () => runInTerminal('Codex MCP', 'codex mcp list') },
      { label: '$(terminal) GitHub Copilot: Plugins CLI', description: 'Runs copilot plugin list', run: () => runInTerminal('Copilot Plugins', 'copilot plugin list') },
      { label: '$(terminal) Grok: MCP CLI', description: 'Runs grok mcp list', run: () => runInTerminal('Grok MCP', 'grok mcp list') },
      { label: 'Configured MCP Servers & Plugins', kind: vscode.QuickPickItemKind.Separator },
      ...mcps.map((m) => ({ label: `$(plug) ${m.name}`, description: `${m.provider} · ${m.transport}`, detail: m.target, run: () => openConfig(m.file) })),
      ...plugins.map((p) => ({ label: `$(extensions) ${p.name}`, description: `${p.provider} plugin`, detail: p.file, run: () => openConfig(p.file) })),
      { label: 'Open Provider Config Files', kind: vscode.QuickPickItemKind.Separator },
      ...(paths.workspaceMcp ? [{ label: '$(file-code) Workspace .mcp.json', description: paths.workspaceMcp, run: () => openConfig(paths.workspaceMcp, '{\n  "mcpServers": {}\n}\n') }] : []),
      { label: '$(file-code) Claude Code (~/.claude.json)', description: paths.claudeMcp, run: () => openConfig(paths.claudeMcp, '{\n  "mcpServers": {}\n}\n') },
      { label: '$(file-code) Claude Plugins (~/.claude/settings.json)', description: paths.claudeSettings, run: () => openConfig(paths.claudeSettings, '{\n  "enabledPlugins": {}\n}\n') },
      { label: '$(file-code) Codex (~/.codex/config.toml)', description: paths.codexConfig, run: () => openConfig(paths.codexConfig, '# Codex MCP configuration\n') },
      { label: '$(file-code) Antigravity (~/.gemini/antigravity-cli/settings.json)', description: paths.geminiSettings, run: () => openConfig(paths.geminiSettings, '{\n  "mcpServers": {}\n}\n') },
      { label: '$(file-code) GitHub Copilot (~/.copilot/mcp-config.json)', description: paths.copilotMcp, run: () => openConfig(paths.copilotMcp, '{\n  "mcpServers": {}\n}\n') },
      { label: '$(file-code) Grok (~/.grok/config.toml)', description: paths.grokConfig, run: () => openConfig(paths.grokConfig, '# Grok Build configuration\n') },
    ];
    const picked = await vscode.window.showQuickPick(items, { placeHolder: `MCP servers (${mcps.length}) & plugins (${plugins.length}) across Claude, Codex, Antigravity & Copilot`, matchOnDescription: true, matchOnDetail: true });
    await picked?.run?.();
  }

  async handleSkillImport(message) {
    const { discoverOnline, repoStats, previewImport } = require('./lib/skill-import.ts');
    const view = this.view?.webview;
    const { type, requestId } = message;
    const post = result => view?.postMessage({ type: 'skillImportResult', request: type, requestId, ...result });
    try {
      if (type === 'skillRepoStats') {
        const wanted = Array.isArray(message.repos) ? message.repos.filter(repo => typeof repo === 'string').slice(0, 60) : [];
        const { stats, limited } = await repoStats(wanted);
        return post({ stats, limited, asked: wanted });
      }
      if (type === 'discoverSkills') {
        const query = typeof message.query === 'string' ? message.query.trim() : '';
        if (query.length > 100) return post({ results: [] });
        const found = await discoverOnline({ query, list: message.list, page: message.page });
        post({ results: found.skills, hasMore: found.hasMore, page: Number.isSafeInteger(message.page) ? message.page : 0 });
        // Stars arrive after the cards so a slow or rate-limited GitHub never delays the list.
        const asked = found.skills.slice(0, 60).map(item => item.repo);
        const { stats, limited } = await repoStats(asked);
        view?.postMessage({ type: 'skillImportResult', request: 'skillRepoStats', requestId, stats, limited, asked });
        return;
      }
      if (type === 'previewSkillImport') {
        const input = typeof message.input === 'string' ? message.input.trim() : '';
        if (!input || input.length > 1200) throw Error('Enter one skill link or supported install command.');
        this.skillImportPlan = null;
        const generation = this.skillImportGeneration = Symbol();
        const plan = await previewImport(input);
        if (generation !== this.skillImportGeneration || this.view?.webview !== view) return;
        if (plan.choices) return post({ choices: plan.choices });
        const token = crypto.randomUUID();
        this.skillImportPlan = { ...plan, token, view, expires: Date.now() + 10 * 60 * 1000 };
        return post({ review: plan.review, token });
      }
      const plan = this.skillImportPlan;
      if (!plan || plan.token !== message.token || plan.view !== view || plan.expires < Date.now()) throw Error('Review the skill again to continue.');
      if (type === 'copyReviewedSkillLink') {
        const source = Buffer.from(plan.review.source).toString('base64url');
        const deepLink = `${vscode.env.uriScheme}://local.ai-chat-panel/skills/import?source=${source}`;
        await vscode.env.clipboard.writeText(`Review ${plan.review.name} in Clanker Controller:\n${deepLink}\n\nGitHub source:\n${plan.review.source}`);
        return post({ copied: true });
      }
      this.skillImportPlan = null; // a review can only be used once
      await plan.install();
      this.postSkills();
      post({ installed: plan.review.name });
    } catch (error) {
      post({ error: error.message });
    }
  }

  reconcileSkillsCatalog(catalog, workspaceDir) {
    const store = this.deps.composerLayoutStore;
    const layout = this.getComposerLayout();
    const prefs = this.getSkillPrefs();
    if (!store || !layout) return { layout, prefs, renames: {} };
    const pinMeta = this.deps.skillPinMetaStore?.get() || {};
    const reconciled = reconcileSkillPins({
      layout,
      skills: catalog.skills || [],
      pinMeta,
      skillPrefs: prefs,
      workspaceDir,
    });
    const nextPrefs = reconciled.skillPrefsChanged ? normalizeSkillPrefs(reconciled.skillPrefs) : prefs;
    if (reconciled.skillPrefsChanged) this.deps.skillPrefsStore?.set(nextPrefs);
    if (reconciled.pinMetaChanged) this.deps.skillPinMetaStore?.set(reconciled.pinMeta);
    if (reconciled.layoutChanged) {
      store.set(reconciled.layout);
      for (const host of this.deps.chatWindowManager?.hosts || []) void host.panel.webview.postMessage({ type: 'composerLayout', layout: reconciled.layout });
    }
    const pinnedFiles = (Object.values(reconciled.pinMeta || {}) as AnyRecord[]).map((entry) => entry?.file).filter(Boolean);
    this.deps.syncSkillWatchers?.({ workspaceDir, pinnedFiles });
    return { layout: reconciled.layout, prefs: nextPrefs, renames: reconciled.renames };
  }

  /** Settings > Knowledge: the linked GitHub repos, their sync state and the projects they can be linked to. */
  postKnowledge() {
    const store = this.deps.knowledge;
    if (!store || !this.view) return;
    const host = this.chatHost || this.deps.chatWindowManager?.activeHost;
    const registry = this.deps.chatWindowManager?.deps.projects;
    this.view.webview.postMessage({
      type: 'knowledge',
      syncMinutes: store.state.syncMinutes,
      root: store.root,
      currentProjectId: host?.run?.chat?.projectId || null,
      projects: (registry?.list() || []).map((project) => ({ id: project.id, name: project.name })),
      sources: store.list().map((s) => ({
        id: s.id, host: s.host, owner: s.owner, repo: s.repo, branch: s.branch, resolvedBranch: s.resolvedBranch || '', scope: s.scope, projects: s.projects || [],
        status: s.status, message: s.message || '', lastSync: s.lastSync || null, commit: String(s.commit || '').slice(0, 7), subject: s.subject || '',
        sizeBytes: s.sizeBytes ?? null, sizeApproximate: Boolean(s.sizeApproximate), usesLfs: Boolean(s.usesLfs), lfsMissing: Boolean(s.lfsMissing),
        syncing: Boolean(s.syncing), deferred: Boolean(s.deferred), dir: s.dir,
        skillsTrust: store.skillsTrustStatus(s),
      })),
    });
  }
  async knowledgeAction(message) {
    const store = this.deps.knowledge;
    if (!store) return;
    const fail = (error) => this.view?.webview.postMessage({ type: 'knowledgeError', action: message.action, id: message.id || null, text: error?.message || String(error) });
    const label = (s) => `${s.owner}/${s.repo}`;
    try {
      const source = message.id ? store.get(message.id) : null;
      switch (message.action) {
        case 'add': store.add({ url: message.url, branch: message.branch, scope: message.scope, projects: message.projects }); break;
        case 'links': store.update(message.id, { scope: message.scope, projects: message.projects }); break;
        case 'interval': store.setSyncMinutes(Number(message.minutes)); break;
        case 'reviewTeamSkills': {
          if (!source) break;
          const review = store.reviewSkills(source.id);
          if (!review.roots.length) throw new Error('No skills found in skills/ or .agents/skills/.');
          const doc = await vscode.workspace.openTextDocument({ language: 'plaintext', content: teamSkillsReviewText(review, store.previouslyReviewedSkills(source)) });
          await vscode.window.showTextDocument(doc, { preview: true });
          const confirmed = await vscode.window.showWarningMessage(`Allow agents to use reviewed skills from ${label(source)}? Inspect the instructions and scripts in the review first.`, 'Trust reviewed skills');
          if (confirmed === 'Trust reviewed skills') { store.setSkillsTrust(source.id, review.digest); }
          break;
        }
        case 'revokeTeamSkills':
          if (source) { store.setSkillsTrust(source.id); }
          break;
        case 'sync': if (source) await store.sync(source.id, { force: true }); else await store.syncAll(); break;
        case 'reveal': if (source && store.hasCheckout(source)) await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(store.dirOf(source))); break;
        case 'discard': {
          if (!source) break;
          const ok = await vscode.window.showWarningMessage(`Discard the local changes in ${label(source)}?`, { modal: true, detail: 'Edited and new files in its local copy are deleted, then it updates from GitHub. Changes that were pushed stay on GitHub.' }, 'Discard changes');
          if (ok === 'Discard changes') await store.discardLocalChanges(source.id);
          break;
        }
        case 'remove': {
          if (!source) break;
          const ok = await vscode.window.showWarningMessage(`Remove ${label(source)} from your knowledge bases?`, { modal: true, detail: `Its local copy is deleted from this computer. The repo on ${source.host} is not touched.` }, 'Remove');
          if (ok === 'Remove') store.remove(source.id);
          break;
        }
        default: break;
      }
    } catch (error) { fail(error); }
    this.postKnowledge();
  }
  skillCatalogOptions() {
    const active = this.chatHost || this.deps.chatWindowManager?.activeHost;
    return {
      workspaceDir: this.activeWorkspaceDir(), bundledDir: path.join(this.extensionUri.fsPath, 'skills'),
      teamSkillRoots: this.deps.knowledge?.skillRootsFor(active?.chat?.projectId),
    };
  }
  postSkills() {
    const { workspaceDir, bundledDir, teamSkillRoots } = this.skillCatalogOptions();
    const catalog = discoverSkills({ workspaceDir, bundledDir, teamSkillRoots });
    const { layout, prefs, renames } = this.reconcileSkillsCatalog(catalog, workspaceDir);
    const presets = presetIcons();
    const pinned = pinnedSkills(layout || { pins: prefs.favorites.map((name) => `skill:${name}`) });
    const favSet = new Set(pinned);
    const skills = (catalog.skills || []).map((skill) => {
      const icon = prefs.icons[skill.name] || null;
      const shown = skillIcon(skill.name, icon, presets);
      return {
        ...skill,
        favorite: favSet.has(skill.name),
        autoMatch: isSkillAutoEnabled(skill, prefs.autoMatch),
        autoDefaultExcluded: isSkillAutoExcludedByDefault(skill),
        icon,
        iconSvg: shown.svg,
        iconSource: shown.source,
      };
    });
    const cfg = vscode.workspace.getConfiguration('aiChatPanel');
    const autoSkillMatch = Boolean(cfg.get('autoSkillMatch', false));
    const decisionBackend = cfg.get<string>('decisionBackend', 'cloudflare') === 'local' ? 'local' : 'cloudflare';
    const localDecisionModel = String(cfg.get('localDecisionModel', 'h2o-lightning-4b') || 'h2o-lightning-4b');
    const autoSkillBackend = decisionBackend === 'local'
      ? (this.deps.localDecision?.isReady?.(localDecisionModel) ? 'local' : 'local-uninstalled')
      : this.deps.routing?.router?.getLocalModel?.()
        ? 'ollama'
        : (process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN ? 'cloudflare' : 'none');
    const byName = new Map(skills.map((s) => [s.name, s]));
    const favorites = pinned.map((name) => byName.get(name)).filter(Boolean);
    const { mcps, plugins } = discoverCliExtensions(this.extensionConfig(workspaceDir));
    const runtime = (this.chatHost || this.deps.chatWindowManager?.activeHost)?.run?.claudeExtensions;
    for (const [list, loaded] of [[mcps, runtime?.mcps], [plugins, runtime?.plugins]]) {
      for (const item of loaded || []) {
        if (!list.some(entry => entry.name === item.name && (entry.provider.startsWith('claude') || entry.provider === 'workspace'))) list.push({ ...item, provider: 'claude' });
      }
    }
    this.view?.webview.postMessage({
      type: 'skills',
      ...catalog,
      skills,
      favorites,
      showSkillNames: layout?.showSkillNames !== false,
      autoSkillMatch,
      autoSkillBackend,
      ...(Object.keys(renames).length ? { renamedSkills: renames } : {}),
      presets: getSkillPrefsMod().PRESET_LIST.map(([id, label]) => ({ id, label, svg: presets[id] || '' })),
      extensions: { mcps, plugins },
    });
  }

  postSkillEntry(message) {
    const name = String(message.name || '');
    const rel = String(message.rel || '');
    const catalog = discoverSkills(this.skillCatalogOptions());
    const skill = (catalog.skills || []).find((item) => item.name === name && item.file);
    const result = skill ? readSkillEntry(skill.file, rel) : { error: 'This skill is no longer installed.' };
    this.view?.webview.postMessage({ type: 'skillEntry', requestId: message.requestId, name, rel, ...result });
  }

  postHistory() {
    const enabled = chatFoldersEnabled();
    this.view?.webview.postMessage({
      type: 'history',
      sessions: this.deps.chatWindowManager.listChats(),
      deletedSessions: this.deps.chatWindowManager.listDeletedChats(),
      folders: enabled ? this.deps.chatWindowManager.listFolders() : [],
      chatFoldersEnabled: enabled,
    });
  }
  async pushQuotas(quotas?: AnyRecord | null) {
    if (!this.view) return;
    this.view.webview.postMessage({ type: 'quotas', quotas: quotas || await readQuotas() });
    const meter = this.deps.getCostMeter?.();
    if (meter) this.view.webview.postMessage(meter.message());
  }
  async pushSchedulerQueue() {
    if (!this.view) return;
    const queue = await this.deps.schedulerQueue.getQueue();
    this.view.webview.postMessage({ type: 'schedulerQueue', queue });
  }
  async cancelScheduledTask(taskId) {
    if (!taskId) return;
    await this.deps.schedulerQueue.dequeue(taskId);
    await this.pushSchedulerQueue();
  }

}

/** The launcher rail, down the right edge of the sidebar chat: buttons, then usage, then chats (styled by launcher.css, driven by launcher.js). */
/**
 * The chat's header buttons: Scheduled prompts, Loops, Manage chats and New chat.
 * main.js finds them by id, so they are the same elements wherever they sit: in the rail of the
 * sidebar chat, or in a topbar over a chat opened as an editor tab.
 */
const CHAT_BUTTONS = {
  loops: `<button class="round-btn round-btn-queue round-btn-loop" id="loopsBtn" type="button" aria-label="Loops" aria-haspopup="dialog" aria-controls="loopsModal" aria-expanded="false">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8a5 5 0 0 1 8.7-3.4L13 6M13 3v3h-3M13 8a5 5 0 0 1-8.7 3.4L3 10M3 13v-3h3"/></svg>
      <span class="queue-countdown" id="loopElapsed"></span>
      <span class="round-btn-tip" aria-hidden="true">Loops</span>
    </button>`,
  queue: `<button class="round-btn round-btn-queue" id="queueBtn" type="button" aria-label="Scheduled prompts" hidden>
        <svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="8" cy="8.5" r="5.5" stroke="currentColor" stroke-width="1.2"/><path d="M8 5.5v3l2 1.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <span class="queue-countdown" id="queueCountdown"></span>
        <span class="queue-badge" id="queueBadge">0</span>
        <span class="round-btn-tip" aria-hidden="true">Queue</span>
      </button>`,
  find: `<button class="round-btn" id="findBtn" type="button" aria-label="Find in chat" aria-keyshortcuts="Control+F">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>
        <span class="round-btn-tip" aria-hidden="true">Find</span>
      </button>`,
  history: `<button class="round-btn" id="historyBtn" type="button" aria-label="Manage chats">
        <svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <path d="M8 4v4.3l3 1.7" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
          <path d="M2 2.5v2.4h2.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span class="round-btn-tip" aria-hidden="true">Chats</span>
      </button>`,
  feedback: `<button class="round-btn" id="feedbackBtn" type="button" aria-label="Send feedback" aria-haspopup="dialog" aria-controls="feedbackModal" aria-expanded="false">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 3.75A1.75 1.75 0 0 1 4.25 2h7.5a1.75 1.75 0 0 1 1.75 1.75v5.5A1.75 1.75 0 0 1 11.75 11H8l-3 2.5V11h-.75A1.75 1.75 0 0 1 2.5 9.25z"/><path d="M8 4.6v2.4M8 8.65v.01"/></svg>
        <span class="round-btn-tip" aria-hidden="true">Feedback</span>
      </button>`,
  tree: `<button class="round-btn round-btn-tree" id="treeBtn" type="button" aria-label="Versions and branch tree" aria-haspopup="dialog" aria-controls="treeModal" aria-expanded="false">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="4.5" cy="3.5" r="1.75"/>
          <circle cx="4.5" cy="12.5" r="1.75"/>
          <circle cx="11.5" cy="6.5" r="1.75"/>
          <path d="M4.5 5.25v5.5"/>
          <path d="M4.5 10.75c0-2.4 7-1.1 7-2.5"/>
        </svg>
        <span class="tree-badge" id="treeBadge" hidden></span>
        <span class="round-btn-tip" aria-hidden="true">Tree</span>
      </button>`,
  agents: `<button class="round-btn round-btn-agents" id="agentsBtn" type="button" hidden aria-label="Agents" aria-haspopup="dialog" aria-controls="agentsModal" aria-expanded="false">
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="3" y="5" width="10" height="8" rx="2.5" stroke="currentColor" stroke-width="1.3"/><path d="M8 5V2.75" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="8" cy="2.25" r="0.9" fill="currentColor"/><circle cx="6.1" cy="8.75" r="1" fill="currentColor"/><circle cx="9.9" cy="8.75" r="1" fill="currentColor"/><path d="M1.75 8.25v2M14.25 8.25v2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
        <span class="agents-badge agents-chip-count" id="agentsBadge" hidden>0</span>
        <span class="round-btn-tip" aria-hidden="true">Agents</span>
      </button>`,
  // The bubble of sources/pencil-chat-svgrepo-com.svg with a plus where its pen was (top right); the Activity Bar icon is the Clanker Controller logo, media/clanker.svg.
  newChat: `<button class="round-btn" id="newChatBtn" type="button" aria-label="New chat">
        <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><g stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M11,1.48H5.32A3.82,3.82,0,0,0,1.5,5.3v9.54a3.82,3.82,0,0,0,3.82,3.82H9.14L12,21.52l2.86-2.86h3.82a3.82,3.82,0,0,0,3.82-3.82V13"/><path d="M18.2 2.2v7.2M14.6 5.8h7.2" stroke-width="2.2"/></g></svg>
        <span class="round-btn-tip" aria-hidden="true">New Chat</span>
      </button>`,
};

function railMarkup(buttons) {
  return `<aside class="rail" aria-label="Chats and usage">
  <!-- Fixed top (buttons + detail slider), scrollable middle (projects dock), fixed bottom (usage rings). -->
  <div class="rail-top">
    <div class="launcher-actions">
      ${buttons.newChat}
      <button class="round-btn" id="popOutBtn" type="button" aria-label="Open a new chat in an editor tab">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.5 9v2.5a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2H7"/><path d="M10 2.5h3.5V6M13.5 2.5 8 8"/></svg>
        <span class="round-btn-tip" aria-hidden="true">Pop out</span>
      </button>
      ${buttons.history}
      ${buttons.tree}
      ${buttons.agents}
      ${buttons.find}
      ${buttons.queue}
      ${buttons.loops}
      ${buttons.feedback}
      <button class="round-btn round-btn-notice" id="settingsBtn" type="button" title="Chat settings" aria-label="Chat settings">
        <svg class="set-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/>
          <circle cx="12" cy="12" r="3"/>
        </svg>
        <span class="set-badge" aria-hidden="true">!</span>
        <span class="upd-pill set-pill" aria-hidden="true"><span class="set-rows"></span></span>
      </button>
      <button class="round-btn round-btn-refresh" id="refreshBtn" type="button" aria-label="Refresh chats and usage">
        <svg class="refresh-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M18.63 16.82a8.2 8.2 0 1 1 .32-9.17"/>
          <path d="M18.95 3.45v4.2h-4.2"/>
        </svg>
        <span class="round-btn-tip" aria-hidden="true">Refresh</span>
      </button>
      <button class="round-btn round-btn-attention" id="attentionBtn" type="button" aria-label="Jump to waiting agent" hidden>
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5a3.8 3.8 0 0 0-3.8 3.8v2.2l-1 1.7h9.6l-1-1.7V6.3A3.8 3.8 0 0 0 8 2.5Z"/><path d="M6.6 12.2a1.5 1.5 0 0 0 2.8 0"/></svg>
        <span class="attention-count" aria-hidden="true"></span>
        <span class="round-btn-tip" aria-hidden="true">Jump to waiting (Alt+Shift+U)</span>
      </button>
      <button class="round-btn round-btn-update" id="updatesBtn" type="button" aria-label="CLI updates" hidden>
        <svg class="upd-icon upd-up" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V3M4 7l4-4 4 4"/></svg>
        <svg class="upd-icon upd-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>
        <svg class="upd-icon upd-ok" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>
        <svg class="upd-icon upd-fail" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3.5v5.5M8 12v.01"/></svg>
        <span class="round-btn-tip" aria-hidden="true">Update</span>
        <span class="upd-pill" aria-hidden="true"><span class="upd-status"></span><span class="upd-rows"></span></span>
      </button>
    </div>
  </div>

  <div class="rail-scroll"></div>

  <div class="rail-bottom">
    <section class="launcher-section rail-usage-section">
      <div class="launcher-label">Usage</div>
      <div class="model-cards" id="modelCards" aria-label="Model quotas"></div>
    </section>
  </div>
</aside>`;
}

function activate(context: import('vscode').ExtensionContext) {
  installLog(context, () => chatWindowManager); // first, so everything after it can log
  repairGitConfigEnv(); // an editor started from a Codex shell inherits a half-empty GIT_CONFIG_* set that breaks every git call
  configureAppRoot(vscode.env?.appRoot);
  configureCliTelemetry(cliTelemetryEnabled);
  refreshBinaries();
  const AGENTS = agentList();
  const sessionManager = new TerminalSessionManager(vscode, AGENTS);
  const pendingResets = new Set();
  // VS Code reports "c:\..."; Claude Code keys folder trust by the exact path
  // string, and the trusted entry is "C:/...". A lowercase drive letter made
  // every panel run count as an untrusted workspace.
  const workspaceDir = (vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd()).replace(/^[a-z]:/, (drive) => drive.toUpperCase());
  SESSION_DIR = resolveSessionDir({
    storageDir: context.globalStorageUri.fsPath,
    legacyDirs: [process.env.ASTRO_CONTENT_EDITOR_SESSION_DIR, path.join(workspaceDir, 'site', '.astro', 'session'), path.join(workspaceDir, '.astro', 'session')],
  });
  const repoWikiPath = path.join(repoRoot(__dirname), 'docs', 'provider-outputs-wiki.md');
  unrenderedTracker.configure({ sessionDir: SESSION_DIR, flagInChat: flagUnrenderedEventsEnabled, wikiPath: fs.existsSync(repoWikiPath) ? repoWikiPath : null });
  context.subscriptions.push({ dispose: () => unrenderedTracker.flush() });
  const FeedbackService = getFeedbackService();
  feedbackService = new FeedbackService({
    dir: path.join(SESSION_DIR, 'feedback'),
    host: {
      openExternal: url => vscode.env.openExternal(vscode.Uri.parse(url)),
      copy: text => vscode.env.clipboard.writeText(text),
      reveal: file => vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(file)),
      changed: () => { for (const host of chatWindowManager?.hosts || []) void host.panel.webview.postMessage({ type: 'feedbackInbox', reports: feedbackService.store.list() }); },
    },
    context: () => ({ version: context.extension.packageJSON.version, editor: `${vscode.env.appName} ${vscode.version}`, theme: ['', 'light', 'dark', 'high contrast', 'high contrast light'][vscode.window.activeColorTheme.kind] || '' }),
    log: (...parts) => log.warn('feedback', ...parts),
  });
  context.subscriptions.push({ dispose: () => feedbackService?.dispose() });
  try { clankerCtl.publishLauncher(); } catch (error) { log.warn('ctl', 'Could not publish clanker-ctl launcher:', error?.message || error); }
  try { clankerSecret.publishLauncher(); } catch (error) { log.warn('secret', 'Could not publish clanker-secret launcher:', error?.message || error); }
  // Every agent CLI sees the bundled skills (clanker-ui-blocks, clanker-orchestrate, ...); a stale link from an older install is repaired.
  try {
    if (vscode.workspace.getConfiguration('aiChatPanel').get('linkBundledSkills', true)) linkBundledSkills({ bundledDir: path.join(__dirname, 'skills'), log: line => log.info('skills-link', line) });
  } catch (error) { log.warn('skills-link', 'Could not link bundled skills:', error?.message || error); }
  feedbackService.watchReplies();
  const recovery = new ChatRecovery(SESSION_DIR);
  const chatStore = new ChatStore(SESSION_DIR, recovery);
  chatStore.seedRecovery();
  const projects = new ProjectRegistry(SESSION_DIR, recovery);
  voiceProjectList = () => projects.list();
  const workspaceProjects = isWorktreeWindow(vscode.workspace.workspaceFolders) ? [] : (vscode.workspace.workspaceFolders || []).filter(folder => fs.existsSync(folder.uri.fsPath)).map(folder => projects.add(folder.name, folder.uri.fsPath));
  const rememberedProject = context.workspaceState.get('selectedProjectId');
  const defaultProjectId = projects.get(rememberedProject)?.id || workspaceProjects[0]?.id || null;
  // Sign out / sign in for the account chosen on a provider's card (Settings, its right-click menu): the CLI's own way.
  const signHooks = (agent: string, before: (account?: any) => any = () => {}) => ({
    onSignOut: async (account) => { before(account); await cliAccounts.signOut(agent); refreshQuotas(); },
    onSignIn: (account) => cliAccounts.connect(agent, { force: true, accountId: account }),
  });
  let publishAgentModels = () => {};
  const notifyProviderAccountsChanged = () => { cliAccounts?.push(); try { publishAgentModels(); } catch { /* not initialized yet */ } };
  const geminiAccounts = new GeminiAccounts({
    ...signHooks('gemini', (account) => resetQuotaConnection(account)),
    store: { get: () => context.globalState.get('geminiAccounts'), set: (value) => context.globalState.update('geminiAccounts', value) },
    root: path.join(context.globalStorageUri.fsPath, 'gemini-accounts'),
    onChange: notifyProviderAccountsChanged,
    onSwitch: async (kind, account) => {
      resetQuotaConnection(account);
      if (kind === 'add') {
        republishQuotas();
        await cliAccounts.accountChanged('gemini', { signedOut: true });
        if (geminiAccounts.active === account) await cliAccounts.connect('gemini', { force: true });
        return;
      }
      refreshQuotas();
      const usage = Promise.race([readQuotas(), new Promise((resolve) => setTimeout(resolve, 30_000))]);
      await cliAccounts.accountChanged('gemini');
      if (cliAccounts.auth.gemini === 'signin') return;
      await usage;
      refreshQuotas();
    },
  });
  setGeminiAccounts(geminiAccounts);
  const geminiApiKeys = new GeminiApiKeys({
    store: { get: () => context.globalState.get('geminiApiKeys'), set: (value) => context.globalState.update('geminiApiKeys', value) },
    secrets: context.secrets,
    onChange: () => cliAccounts?.push(),
  });
  setGeminiApiKeys(geminiApiKeys);
  void geminiApiKeys.load().then(() => cliAccounts?.push()).catch(() => {});
  const disposeIdleCodexServers = () => {
    const engines = [...(chatWindowManager?.runs.values() || [])].map((run) => run.streamEngine).concat(watchdog?.engine).filter(Boolean);
    for (const engine of engines) {
      if (engine.codexServer && !engine.codexActive) {
        engine.codexServer.dispose();
        engine.codexServer = null;
        engine.codexServerAccount = null;
        engine.codexThreadId = null;
      }
    }
  };
  const codexAccounts = new CodexAccounts({
    ...signHooks('codex', () => disposeIdleCodexServers()),
    store: { get: () => context.globalState.get('codexAccounts'), set: (value) => context.globalState.update('codexAccounts', value) },
    root: path.join(context.globalStorageUri.fsPath, 'codex-accounts'),
    onChange: notifyProviderAccountsChanged,
    onSwitch: async (kind, account) => {
      disposeIdleCodexServers();
      refreshQuotas();
      await cliAccounts.accountChanged('codex');
      if (kind === 'add' && codexAccounts.active === account) await cliAccounts.connect('codex', { force: true });
      refreshQuotas();
    },
  });
  const copilotAccounts = new CopilotAccounts({
    ...signHooks('copilot', () => resetCopilotUsageCache()),
    store: { get: () => context.globalState.get('copilotAccounts'), set: (value) => context.globalState.update('copilotAccounts', value) },
    root: path.join(context.globalStorageUri.fsPath, 'copilot-accounts'),
    onChange: notifyProviderAccountsChanged,
    onSwitch: async (kind, account) => {
      resetCopilotUsageCache();
      refreshQuotas();
      await cliAccounts.accountChanged('copilot');
      if (kind === 'add' && copilotAccounts.active === account) await cliAccounts.connect('copilot', { force: true });
      refreshQuotas();
    },
  });
  const grokAccounts = new GrokAccounts({
    ...signHooks('grok'),
    store: { get: () => context.globalState.get('grokAccounts'), set: (value) => context.globalState.update('grokAccounts', value) },
    root: path.join(context.globalStorageUri.fsPath, 'grok-accounts'),
    onChange: notifyProviderAccountsChanged,
    onSwitch: async (kind, account) => {
      refreshQuotas();
      await cliAccounts.accountChanged('grok');
      if (kind === 'add' && grokAccounts.active === account) await cliAccounts.connect('grok', { force: true });
      refreshQuotas();
    },
  });
  setAccountManager('codex', codexAccounts);
  setAccountManager('copilot', copilotAccounts);
  setAccountManager('grok', grokAccounts);
  const providerAccounts = { gemini: geminiAccounts, codex: codexAccounts, copilot: copilotAccounts, grok: grokAccounts };
  for (const [agent, manager] of Object.entries(providerAccounts)) manager.onSwitched = () => watchdog?.releaseOnAccountSwitch(agent);
  // A sign-in made here that lands on an account already on the list is undone: a new account is removed again (its sign-in with
  // it) and the one used before comes back; Sign in on an existing account signs it out. The card and a warning say which one.
  const turnAwayDuplicates = async (onlyAgent = null, onlyAccountId = null) => {
    const entries = onlyAgent
      ? (providerAccounts[onlyAgent] ? [[onlyAgent, providerAccounts[onlyAgent]]] : [])
      : Object.entries(providerAccounts);
    for (const [agent, manager] of entries) {
      const twin = manager.duplicateSignIn(onlyAccountId);
      if (!twin) continue;
      const text = `Account already exists: ${twin.text} is already connected as "${twin.existing}".`;
      if (twin.added) {
        await manager.act({ op: 'remove', id: twin.id });
        await manager.switched;
        if (twin.previous && manager.has(twin.previous) && manager.active !== twin.previous) { await manager.act({ op: 'use', id: twin.previous }); await manager.switched; }
      } else await cliAccounts.signOut(agent, { accountId: twin.id });
      manager.notice = text;
      cliAccounts.push();
      void vscode.window.showWarningMessage(`${providers.get(agent)?.accountName || agent}: ${text}`);
    }
  };
  const cliAccounts = new CliAccounts({
    vscode, cwd: workspaceDir, profiles: providerAccounts,
    store: { get: () => context.globalState.get('cliConnections'), set: (value) => context.globalState.update('cliConnections', value) },
    existingUser: Boolean(context.globalState.get('discoveredModels', []).length || context.globalState.get('favoriteModels', []).length || chatStore.hasAnyChats()),
    broadcast: (message) => {
      for (const host of chatWindowManager?.hosts || []) void host.panel.webview.postMessage(message);
      void launcher?.view?.webview.postMessage(message); // the rail drops the rings of CLIs that are removed or unavailable
    },
    onChange: () => { cliHub.connectionsChanged(); try { publishAgentModels(); } catch { /* not created yet */ } },
    onChecked: () => {
      void turnAwayDuplicates();
      if (!cliHub.modelsBusy) cliHub.ready = cliHub.refreshModels();
      return cliHub.ready;
    },
    // The CLI opens the sign-in page itself; with "ask before opening external links" on, Clanker asks before it starts.
    confirmOpen: async (agent) => !vscode.workspace.getConfiguration('aiChatPanel').get('confirmExternalLinks', false)
      || await vscode.window.showInformationMessage(`Open the ${providers.get(agent)?.accountName || agent} sign-in page in your browser?`, { modal: true, detail: 'You sign in there, then paste the code it shows into Clanker\'s Settings.' }, 'Open') === 'Open',
    onLoginShown: () => {
      const target = chatWindowManager?.activeHost || [...(chatWindowManager?.hosts || [])][0];
      if (target) void target.panel.webview.postMessage({ type: 'loginWaiting' });
      else launcher?.showInChat('loginWaiting');
    },
    onSignedIn: (agent, accountId = null, { background = false } = {}) => {
      if (background) {
        return turnAwayDuplicates(agent, accountId);
      }
      if (agent === 'gemini') resetQuotaConnection(geminiAccounts.active, { force: true });
      refreshQuotas();
    },
  });
  context.subscriptions.push(cliAccounts,
    vscode.window.onDidCloseTerminal((terminal) => cliAccounts.terminalClosed(terminal)),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused && cliAccounts.terminals.size) void cliAccounts.check();
    }),
  );
  const voiceCapture = new VoiceCapture();
  const voiceConfig = () => vscode.workspace.getConfiguration('aiChatPanel');
  const chooseMic = () => { voiceCapture.setPreferred(voiceConfig().get('voiceMicDevice', '')); void voiceCapture.warm(); }; // probe early in parallel with activate(), not on the first F9/click
  chooseMic();
  // Start or attach to the shared background `clankerd` daemon (non-blocking).
  // If no binary is bundled or startup fails, RustStreamEngine seamlessly falls back to stdio `clanker-core`.
  let daemonStartPromise: Promise<any> = Promise.resolve(null);
  let onDaemonSynced: (() => void) | null = null;
  const syncLocalDaemon = () => {
    if (!isDaemonModeEnabled()) {
      daemonStartPromise = Promise.resolve(null);
      void disconnectLocalDaemon();
      onDaemonSynced?.();
      return;
    }
    daemonStartPromise = Promise.resolve(ensureLocalDaemon({ allowDevTarget: true })).then((handle) => {
      if (handle) log.info('clankerd', `clankerd ready (pid ${handle.pid}, ${handle.transport || 'ipc'}: ${handle.endpoint}${handle.reused ? ', reused' : ''}${handle.drainedPrevious ? ', drained previous' : ''})`);
      else log.debug('clankerd', 'No clankerd binary found; using stdio clanker-core fallback.');
      onDaemonSynced?.();
      return handle;
    }, (error) => {
      log.warn('clankerd', `clankerd unavailable (${error?.message || error}); falling back to stdio clanker-core.`);
      onDaemonSynced?.();
      return null;
    });
  };
  syncLocalDaemon();
  const attachmentsDir = path.join(SESSION_DIR, 'attachments');
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const voiceDir = path.join(SESSION_DIR, 'voice'); // every dictation's audio and transcripts, kept 7 days (lib/voice-archive.js)
  // A minute after start, out of the way of everything else: drop attachments and finished tasks' staging that nothing
  // points to any more and that are two weeks old (lib/storage-gc.js).
  setTimeout(() => {
    const removed = sweepStorage(SESSION_DIR);
    if (removed.attachments || removed.staging) console.log(`[ai-chat-panel] storage sweep: ${removed.attachments} unused attachments (${(removed.bytes / 1048576).toFixed(1)} MB), ${removed.staging} finished task folders`);
  }, 60000).unref?.();
  const sweepVoice = () => {
    const removed = voiceArchive.sweepVoiceArchive(voiceDir);
    if (removed.recordings) console.log(`[ai-chat-panel] voice archive: removed ${removed.recordings} recordings older than 7 days (${(removed.bytes / 1048576).toFixed(1)} MB)`);
    const expiredChats = chatStore.pruneDeleted();
    if (expiredChats) console.log(`[ai-chat-panel] chat trash: permanently removed ${expiredChats} chat${expiredChats === 1 ? '' : 's'} older than 7 days`);
  };
  setTimeout(sweepVoice, 60000).unref?.();
  setInterval(sweepVoice, 6 * 60 * 60 * 1000).unref?.(); // IDE windows stay open for days
  const codexCommands = new CodexCommandCatalog();
  const codexThreadTitles = new CodexThreadTitles({ cwd: workspaceDir, stateFile: path.join(SESSION_DIR, 'codex-thread-titles.json') });
  context.subscriptions.push(codexThreadTitles);
  const codexChatSync = new CodexChatSync({ cwd: workspaceDir, runs: () => chatWindowManager?.runs.values() || [] });
  context.subscriptions.push(codexChatSync);
  // Repair old prompt-derived names without resuming threads or sending model prompts.
  codexThreadTitles.repairSaved(chatStore, projects);
  const slashCommands = new SlashCommandCatalog({ codexCommands, workspaceDir, cacheFile: path.join(SESSION_DIR, 'slash-commands.json') });

  function getModels() {
    const configured = vscode.workspace.getConfiguration('aiChatPanel').get('models', {});
    return Object.fromEntries(providers.ids().map((agent) => [agent, configured[agent] || defaultModel(agent)?.model]));
  }

  function getPermissionMode() {
    return vscode.workspace.getConfiguration('aiChatPanel').get('permissionMode', 'fullAccess');
  }

  const schedulerQueue = new SchedulerQueue({ workspaceDir, sessionDir: SESSION_DIR, keepAwake });
  context.subscriptions.push(schedulerQueue);
  // SCHED-01: while this editor is open the headless runner stands down, and while the runner is working (editor was closed) the
  // queue file is its own; the Scheduled tab says so and the watchdog reloads once it is done.
  const idePresence = new IdePresence(SESSION_DIR);
  idePresence.start();
  context.subscriptions.push({ dispose: () => idePresence.dispose() });
  schedulerQueue.guard = () => { if (runnerActive(SESSION_DIR)) throw new Error('A scheduled prompt is running while the editor was closed. The queue opens when it finishes.'); };
  let launcher = null;
  let chatWindowManager = null;
  // Knowledge bases (lib/knowledge.js): GitHub repos agents read as reference, cloned locally so they work offline.
  let teamSkillRevision = '';
  const broadcastKnowledge = () => {
    void launcher?.postKnowledge();
    for (const host of chatWindowManager?.hosts || []) void host.settingsPane?.postKnowledge();
    const revision = JSON.stringify(knowledge.state.sources.filter(source => source.skillsDigest)
      .map(source => [source.id, source.commit, source.scope, source.projects, knowledge.skillsTrustStatus(source)]));
    if (revision !== teamSkillRevision) {
      teamSkillRevision = revision;
      launcher?.broadcastSkills();
    }
  };
  const knowledge = new KnowledgeStore({
    file: path.join(SESSION_DIR, 'knowledge.json'),
    isBusy: (projectIds) => [...(chatWindowManager?.runs.values() || [])].some((run) => run.turn && (!projectIds || projectIds.includes(run.chat?.projectId))),
    onChange: () => broadcastKnowledge(),
  });
  knowledge.start();
  context.subscriptions.push({ dispose: () => knowledge.stop() });
  // Prompts that go out unattended (queued, scheduled, "continue") first ask whether their CLI is signed in; if not, they
  // wait, a Windows popup offers the browser sign-in, and they are sent when it works (lib/auth-gate.js).
  const authGate = new AuthGate({
    accounts: cliAccounts, showPrompt: showAuthPrompt,
    pending: (agent) => [...(chatWindowManager?.runs.values() || [])].reduce((sum, run) => sum + run.heldCount(agent), 0)
      + schedulerQueue.tasks.filter((task) => task.status === 'pending' && task.model === agent).length,
  });
  authGate.on('change', (block) => { for (const run of chatWindowManager?.runs.values() || []) run.authChanged(block); });
  authGate.on('resolved', (agent) => { for (const run of chatWindowManager?.runs.values() || []) run.authResolved(agent); void watchdog?.tick(); });
  context.subscriptions.push({ dispose: () => authGate.dispose() });
  // Launcher list and every open chat window's Queue badge/manager.
  function notifySchedulerQueue(dispatch = false) {
    void launcher?.pushSchedulerQueue();
    for (const host of chatWindowManager?.hosts || []) void host.pushSchedulerQueue();
    setImmediate(() => { for (const run of chatWindowManager?.runs.values() || []) void run.drain(); });
    if (dispatch === true) void watchdog.tick();
  }

  // Usage resets held across providers: Codex's and Antigravity's are synced from each quota read, the rest are added by hand.
  const resetCredits = new ResetCredits({ store: { get: () => context.globalState.get('resetCredits'), set: (state) => void context.globalState.update('resetCredits', state) } });
  const broadcastResets = () => {
    const message = { type: 'resets', credits: resetCredits.list() };
    void launcher?.view?.webview.postMessage(message);
    for (const host of chatWindowManager?.hosts || []) void host.panel.webview.postMessage(message);
  };
  const remindAboutResets = (quotas) => {
    if (vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('resetNotifications', true) === false) return;
    const alerts = resetCredits.takeAlerts(quotas);
    if (!alerts.length) return;
    void vscode.window.showInformationMessage(`Clanker Controller: ${alerts.map((alert) => alert.text).join(' ')}`, 'Show resets', 'Turn off reminders').then((choice) => {
      if (choice === 'Show resets') launcher?.showInChat('openSettings', { tab: 'usage' });
      else if (choice === 'Turn off reminders') void vscode.workspace.getConfiguration('aiChatPanel').update('resetNotifications', false, vscode.ConfigurationTarget.Global);
    });
  };

  // P16-M: quota poll -> launcher gauges and chat headers, live.
  context.subscriptions.push(onDidChangeQuotas((quotas, raw) => {
    void launcher?.pushQuotas(quotas);
    for (const run of chatWindowManager?.runs?.values() || []) run.usageChanged(quotas); // a queue waiting for usage routes again
    for (const [agent, since] of cliAccounts.usagePending) {
      const freshLive = (raw?.polledAt || 0) >= since
        && typeof raw?.[agent]?.remaining === 'number'
        && (agent !== 'gemini' || raw.antigravityAccount === geminiAccounts.active);
      if (freshLive) cliAccounts.usageArrived(agent);
    }
    for (const host of chatWindowManager?.hosts || []) void host.pushQuotas({ quotas });
    if (['codex', 'antigravity'].map((provider) => resetCredits.sync(provider, quotas.resetCredits?.[provider])).includes(true)) broadcastResets();
    remindAboutResets(quotas);
  }));

  let watchdog;
  const resolveCadForStage = async (filePath) => {
    try {
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile()) return null;
      const ext = path.extname(filePath).toLowerCase();
      const previewLimit = ext === '.obj' ? LARGE_OBJ_LIMIT_MIB * 1048576 : getAttachmentsMod().MAX_ATTACHMENT_BYTES;
      if (stat.size > previewLimit) return null;
      let servePath = filePath;
      let serveMime = ATTACHMENT_TYPES[ext] || 'application/octet-stream';
      let convertedFormat = ext.slice(1);
      if (ext === '.blend') {
        const glb = await blendToGlb(filePath, { limit: previewLimit });
        servePath = glb.path;
        serveMime = 'model/gltf-binary';
        convertedFormat = 'glb';
      }
      const serveStat = servePath === filePath ? stat : await fs.promises.stat(servePath);
      if (serveStat.size > previewLimit) return null;
      const bytes = await fs.promises.readFile(servePath);
      return {
        uri: `data:${serveMime};base64,${bytes.toString('base64')}`,
        name: path.basename(filePath),
        path: filePath,
        size: stat.size,
        convertedFormat,
      };
    } catch {
      return null;
    }
  };
  const vendorAssetCache = createVendorAssetCache({ extensionRoot: context.extensionUri.fsPath, globalStorageDir: context.globalStorageUri.fsPath, logger: log });
  const stageManager = createStageManager(vscode, {
    extensionUri: context.extensionUri,
    vendorAssetCache,
    getCadSettings: () => ({
      upAxis: cadUpAxis(),
      autoOrient: cadAutoOrient(),
      programOrientations: cadProgramOrientations(),
    }),
    resolveCadFile: resolveCadForStage,
    getGithubRefs: () => getGithubRefs(SESSION_DIR),
    onOpenFile: (filePath) => {
      const host = chatWindowManager?.activeHost?.();
      if (host) void host.openFile(filePath);
      else void vscode.window.showTextDocument(vscode.Uri.file(filePath), { viewColumn: vscode.ViewColumn.One, preserveFocus: false });
    },
    onQuoteToChat: ({ chatId, text, sourceLabel, sourceUrl, filePath, kind, focusComposer }) => {
      const host = (chatId && [...(chatWindowManager?.hosts || [])].find((h) => h.run?.chat?.id === chatId)) || chatWindowManager?.activeHost?.();
      if (!host || !text) return;
      const body = sourceUrl && !String(text).includes(sourceUrl) ? `${text}\n${sourceUrl}` : text;
      host.postReplyQuote({
        text: body,
        source: sourceLabel || 'Stage quote',
        kind: kind || 'github',
        preserveFocus: focusComposer === false,
        ...(filePath ? { path: filePath } : {}),
      });
    },
    onAttachCadView: ({ chatId, path: filePath, name, snap }) => {
      const host = (chatId && [...(chatWindowManager?.hosts || [])].find((h) => h.run?.chat?.id === chatId)) || chatWindowManager?.activeHost?.();
      if (!host) return;
      const shown = name || path.basename(filePath || 'model');
      const meta = snap?.metadata || null;
      const metaSummary = meta
        ? [
            `CAD Stage view${meta.format ? ` (${meta.format})` : ''}: ${filePath || shown}`,
            meta.view || '',
            meta.bounds ? `bounds ${meta.bounds}` : '',
          ].filter(Boolean).join(' — ')
        : '';
      host.postReplyQuote({
        text: snap?.summary || metaSummary || `Current 3D Stage view of ${shown}`,
        source: `${shown} · CAD Stage`,
        kind: 'cad',
        ...(filePath ? { path: filePath } : {}),
      });
    },
  });
  const livePreview = stageManager.asLivePreviewAdapter();
  const livePreviewWatch = createLivePreviewWatch({
    onChange: ({ chatId, url, live }) => {
      for (const host of chatWindowManager?.hosts || []) {
        if (!chatId || host.run?.chat?.id === chatId) {
          void host.panel.webview.postMessage({ type: 'livePreviewState', chatId, url, live });
        }
      }
    },
  });
  context.subscriptions.push({ dispose: () => { livePreviewWatch.dispose(); stageManager.dispose(); } });
  const workspaceSync = createWorkspaceProjectSync({
    vscode,
    projects,
    isEnabled: () => vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('syncWorkspaceFolders', false) === true,
    isTestMode: () => context.extensionMode === vscode.ExtensionMode?.Test,
    beforeUpdate: () => {
      for (const run of chatWindowManager?.runs.values() || []) run.save();
      if (watchdog?.chat) chatStore.save(watchdog.chat);
    },
    canRemoveProject: (project) => {
      const runs = [...(chatWindowManager?.runs.values() || [])].filter(run => run.chat.projectId === project.id);
      return !runs.some(run => run.turn || run.starting || run.remote || run.streamEngine.hasBackgroundAgents);
    },
    onProjectsChanged: async ({ added = [], renamed = [], removed = [] } = {}) => {
      if (removed.length) await chatWindowManager?.pruneProjectFolders?.();
      for (const project of renamed) {
        for (const entry of chatStore.list().filter(chat => chat.projectId === project.id && chat.models.includes('codex'))) {
          const chat = chatWindowManager?.runs.get(entry.id)?.chat || chatStore.load(entry.id);
          if (chat) void codexThreadTitles?.sync(chat, project);
        }
      }
      for (const host of chatWindowManager?.hosts || []) host.postProject();
      if (added.length || renamed.length || removed.length) notifyHistory();
    },
    notifyWarning: (message) => void vscode.window.showWarningMessage(`Clanker Controller: ${message}`),
  });
  context.subscriptions.push({ dispose: () => workspaceSync.dispose() });
  const postTurnStore = postTurnChecks.createPostTurnStore(path.join(SESSION_DIR, 'post-turn-checks.json'));
  const activeEditorTracker = createActiveEditorTracker(vscode.window);
  chatWindowManager = new ChatWindowManager(context.extensionUri, {
    secrets: context.secrets,
    sessionManager, chatStore, projects, postTurnStore, workspaceSync, defaultProjectId, cliAccounts, geminiApiKeys, knowledge, voiceCapture, voiceDir, workspaceDir, sessionDir: SESSION_DIR, attachmentsDir, vendorAssetCache, getModels, getPermissionMode, getSystemPrompt: activeSystemPrompt, getModelPrompts: () => cliHub.prompts, getModelSettings: () => cliHub.modelSettings, getCostMeter: () => costMeter, codexCommands, codexThreadTitles, codexChatSync, slashCommands, schedulerQueue, notifySchedulerQueue, onQueueResumed: (chatId) => void watchdog?.tick(chatId), renameChat, getEditorTheme: () => editorTheme, getActiveEditorFile: (dir) => activeEditorTracker.forWorkspace(dir), notify, notifyHistory, onActivityChanged: () => syncActivityIndicators(), onDaemonDrainChanged: () => onDaemonSynced?.(), onTelegramEvent, keepAwake, livePreview, livePreviewWatch, stageManager,
    authGate, checkOnline,
    // Which scheduling mode (usage reset, timer, calendar) the clock starts with: the one used last, kept for good.
    getScheduleMode: () => context.globalState.get('scheduleMode', 'reset'),
    setScheduleMode: (mode) => { if (['reset', 'timer', 'calendar'].includes(mode)) void context.globalState.update('scheduleMode', mode); },
    getSkillPrefs: () => normalizeSkillPrefs(context.globalState.get('skillPrefs', {})),
    sidebarState: context.workspaceState,
    projectPinStore: { get: () => context.globalState.get('pinnedProjectIds'), set: ids => context.globalState.update('pinnedProjectIds', ids) },
    projectFolderStore: { get: () => context.globalState.get('projectFolders'), set: folders => context.globalState.update('projectFolders', folders) },
    chatPinStore: { get: () => context.globalState.get('pinnedChatIds'), set: ids => context.globalState.update('pinnedChatIds', ids) },
    chatFolderStore: { get: () => context.globalState.get('chatFolders'), set: folders => context.globalState.update('chatFolders', folders) },
  });
  void chatWindowManager.ensureCtlServer().catch((error) => log.warn('ctl', 'Could not start clanker-ctl socket server:', error?.message || error));
  context.subscriptions.push({ dispose: () => chatWindowManager?.ctlServer?.close() });
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(event => {
    void workspaceSync.handleWorkspaceChange(event);
  }));
  // Chat windows come back after a restart in the tab spot they had, showing the same chat
  // (the webview keeps its chat id in its saved state; activation event onWebviewPanel:aiChatPanel.chatWindow).
  context.subscriptions.push(vscode.window.registerWebviewPanelSerializer('aiChatPanel.chatWindow', {
    async deserializeWebviewPanel(panel, state: AnyRecord) {
      await chatWindowManager.awaitDaemonDiscovery?.();
      chatWindowManager.restore(panel, state?.chatId || null);
    },
  }));
  // Linux: bind the dictation socket early so F9 / desktop shortcuts work right after VS Code restarts.
  let dictateScriptPath = null;
  try { dictateScriptPath = require('./lib/dictate-socket.ts').publishScript(); } catch { /* the shortcut script is optional */ }
  const hotkeyMode = () => (voiceConfig().get<string>('voiceHotkeyMode', 'toggle') === 'hold' ? 'hold' : 'toggle');
  const hotkeyDispatcher = createHotkeyDispatcher({
    mode: hotkeyMode,
    isRecording: () => voiceCapture.isRecording(),
    begin: () => chatWindowManager.getOrCreateActive().handleMicToggle({ hold: hotkeyMode() === 'hold' }),
    finish: () => chatWindowManager.getOrCreateActive().handleMicToggle(),
    cancel: () => chatWindowManager.getOrCreateActive().handleMicCancel(),
  });
  let linuxPortal = null;
  chatWindowManager.deps.onWebviewHotkeyEdge = (phase) => hotkeyDispatcher.dispatch('webview', phase, { supportsHold: true });
  const dictateSocket = new DictateSocket({
    commands: {
      toggle: () => hotkeyDispatcher.dispatch('socket', 'down', { supportsHold: false }),
      portalDown: () => hotkeyDispatcher.dispatch('portal', 'down', { supportsHold: linuxPortal?.state?.release !== 'unsupported' }),
      portalUp: () => hotkeyDispatcher.dispatch('portal', 'up', { supportsHold: true }),
    },
    onError: (reason) => console.warn(`Clanker Controller: the dictation socket failed (${reason}).`),
  });
  dictateSocket.start();
  context.subscriptions.push({ dispose: () => { dictateSocket.stop(); hotkeyDispatcher.dispose(); } }, vscode.window.onDidChangeWindowState((state) => {
    if (state.focused) {
      dictateSocket.touch();
      workspaceSync.syncToWorkspace();
    }
  }));
  // Warm the ESM transcription/cleanup modules once startup settles so the first short dictation pays zero cold import lag.
  setTimeout(() => { void loadVoiceRouterModules().catch(() => {}); }, 1500).unref?.();
  let telegram = null;
  const tunnelStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, -2);
  // Off unless `aiChatPanel.showStatusBar` is on (Chat Settings > General has the switch).
  const applyStatusBar = () => { if (vscode.workspace.getConfiguration('aiChatPanel').get('showStatusBar', false)) tunnelStatus.show(); else tunnelStatus.hide(); };
  applyStatusBar();

  // Live VS Code bottom status bar + OS taskbar progress/approval badge (Linux KDE/GNOME D-Bus & Windows ITaskbarList3).
  const activityStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  activityStatus.name = 'Clanker Controller Activity';
  activityStatus.command = 'aiChatPanel.focusActiveActivity';
  let activityTargetChatId = null;
  const taskbarBridge = createTaskbarBridge({
    appName: vscode.env.appName,
    enabled: () => context.extensionMode !== vscode.ExtensionMode?.Test
      && vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('taskbarIndicator', true) !== false,
    logger: log,
  });
  function syncActivityIndicators() {
    const runs = chatWindowManager ? [...chatWindowManager.runs.values()] : [];
    const routines = chatWindowManager?.routines ? chatWindowManager.routines.list() : [];
    const summary = summarizeActivity({ runs, routines });
    activityTargetChatId = summary.statusBar.targetChatId;
    if (summary.statusBar.visible) {
      activityStatus.text = summary.statusBar.text;
      activityStatus.tooltip = summary.statusBar.tooltip;
      activityStatus.backgroundColor = summary.statusBar.warning
        ? new vscode.ThemeColor('statusBarItem.warningBackground')
        : undefined;
      activityStatus.show();
    } else {
      activityStatus.hide();
    }
    taskbarBridge.update(summary.taskbar);
  }
  // Subtle status bar item that appears ONLY while an older draining `clankerd` still has active runs.
  const drainingStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
  drainingStatus.name = 'Clanker Background Daemon';
  drainingStatus.command = 'aiChatPanel.restartDaemon';
  drainingStatus.hide();
  let drainingPollTimer: ReturnType<typeof setInterval> | null = null;
  let drainingCheckInFlight = false;
  const applyDrainingCount = (count: number) => {
    if (count > 0) {
      drainingStatus.text = `$(sync~spin) Clanker: ${count} run${count === 1 ? '' : 's'} finishing on older daemon`;
      drainingStatus.tooltip = 'A newer clankerd binary handles new turns while older runs finish. Click to restart or manage the background daemon.';
      drainingStatus.show();
      if (!drainingPollTimer) {
        drainingPollTimer = setInterval(() => { void syncDrainingStatus(); }, 5000);
        drainingPollTimer.unref?.();
      }
    } else {
      drainingStatus.hide();
      if (drainingPollTimer) {
        clearInterval(drainingPollTimer);
        drainingPollTimer = null;
      }
    }
  };
  const syncDrainingStatus = async () => {
    if (drainingCheckInFlight) return;
    if (!isDaemonModeEnabled()) {
      applyDrainingCount(0);
      return;
    }
    drainingCheckInFlight = true;
    try {
      const snap = await listAllActiveSessions({ timeoutMs: 1200 });
      applyDrainingCount(Number(snap?.drainingActiveCount) || 0);
    } catch {
      applyDrainingCount(0);
    } finally {
      drainingCheckInFlight = false;
    }
  };
  onDaemonSynced = () => {
    void syncDrainingStatus();
    if (!chatManagerDisposed) {
      if (isDaemonModeEnabled()) {
        void chatWindowManager?.connectDaemonServiceClient({ timeoutMs: 1200 }).catch(() => null);
      } else {
        chatWindowManager?.attachDaemonClient(null);
      }
    }
  };

  context.subscriptions.push(
    activityStatus,
    drainingStatus,
    { dispose: () => { if (drainingPollTimer) { clearInterval(drainingPollTimer); drainingPollTimer = null; } } },
    { dispose: () => taskbarBridge.dispose() },
    vscode.commands.registerCommand('aiChatPanel.restartDaemon', async () => {
      if (!isDaemonModeEnabled()) {
        void vscode.window.showInformationMessage('Clanker Controller: Background daemon mode (clankerd) is currently disabled in settings.');
        return;
      }
      const snap = await Promise.resolve(listAllActiveSessions({ timeoutMs: 1500 })).catch(() => ({
        sessions: new Map(),
        drainingActiveCount: 0,
        drainingDaemons: [],
        primaryLive: false,
      }));
      const activeCount = snap?.sessions instanceof Map ? snap.sessions.size : 0;
      let force = false;
      if (activeCount > 0) {
        const DRAIN_LABEL = 'Drain & Start New';
        const FORCE_LABEL = 'Force Restart';
        const choice = await vscode.window.showWarningMessage(
          `Clanker Controller: ${activeCount} active run${activeCount === 1 ? '' : 's'} ${activeCount === 1 ? 'is' : 'are'} currently running in the background daemon. "Drain & Start New" lets them finish on the older daemon while new turns use a fresh daemon; "Force Restart" stops them immediately.`,
          { modal: true },
          DRAIN_LABEL,
          FORCE_LABEL,
        );
        if (choice !== DRAIN_LABEL && choice !== FORCE_LABEL) return;
        force = choice === FORCE_LABEL;
      }
      try {
        const result = await restartLocalDaemon({ force, allowDevTarget: true });
        void syncDrainingStatus();
        if (result?.handle && !chatManagerDisposed) {
          void chatWindowManager?.connectDaemonServiceClient({ timeoutMs: 1200 }).catch(() => null);
        }
        if (!result?.handle) {
          void vscode.window.showWarningMessage('Clanker Controller: No clankerd binary found; using stdio fallback.');
          return;
        }
        if (result.mode === 'drained') {
          void vscode.window.showInformationMessage(`Clanker Controller: Started a fresh background daemon (pid ${result.handle.pid}); ${result.activeSessions} existing run${result.activeSessions === 1 ? '' : 's'} will finish on the older daemon.`);
        } else {
          void vscode.window.showInformationMessage(`Clanker Controller: Background daemon restarted (pid ${result.handle.pid}).`);
        }
      } catch (error) {
        void vscode.window.showErrorMessage(`Clanker Controller: Could not restart background daemon (${error?.message || error}).`);
      }
    }),
    vscode.commands.registerCommand('aiChatPanel.openGithubStage', async () => {
      const host = chatWindowManager?.activeHost?.();
      const repoRoot = host?.run?.deps?.workspaceDir || workspaceDir || '';
      await stageManager.openGithub({
        repoRoot,
        preserveFocus: false,
        viewColumn: vscode.ViewColumn.One,
        chatId: host?.run?.chat?.id || '',
        owner: 'user',
      });
    }),
    vscode.commands.registerCommand('aiChatPanel.jumpToWaitingAgent', async () => {
      const runs = chatWindowManager ? [...chatWindowManager.runs.values()] : [];
      const waiting = runs.filter((r) => Boolean(r?.pendingApproval || r?.pendingQuestion || r?.state === 'waiting'));
      const activeId = chatWindowManager?.activeHost?.()?.run?.chat?.id || '';
      const target = waiting.find((r) => r.chat?.id && r.chat.id !== activeId) || waiting[0] || null;
      const targetId = target?.chat?.id || activityTargetChatId;
      if (targetId) {
        const existingHost = chatWindowManager?.hostFor?.(targetId);
        if (existingHost) {
          existingHost.panel.reveal?.();
          return;
        }
        const host = chatWindowManager?.activeHost?.() || [...(chatWindowManager?.hosts || [])][0];
        if (host?.restoreChat) {
          await host.restoreChat(targetId);
          host.panel.reveal?.();
          return;
        }
      }
      await Promise.resolve(vscode.commands.executeCommand('aiChatPanel.launcher.focus')).catch(() => {});
    }),
    vscode.commands.registerCommand('aiChatPanel.focusActiveActivity', async () => {
      if (activityTargetChatId) {
        const existingHost = chatWindowManager?.hostFor?.(activityTargetChatId);
        if (existingHost) {
          existingHost.panel.reveal?.();
          return;
        }
        const host = chatWindowManager?.activeHost?.() || [...(chatWindowManager?.hosts || [])][0];
        if (host?.restoreChat) {
          await host.restoreChat(activityTargetChatId);
          host.panel.reveal?.();
          return;
        }
      }
      await Promise.resolve(vscode.commands.executeCommand('aiChatPanel.launcher.focus')).catch(() => {});
    }),
  );
  let syncAcpAgentsState = null;
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('aiChatPanel.workContextIcons')) chatWindowManager?.refreshWorkContexts();
    if (event.affectsConfiguration('aiChatPanel.syncWorkspaceFolders')) workspaceSync.syncToWorkspace();
    if (event.affectsConfiguration('aiChatPanel.chatFolders')) {
      notifyHistory();
      void launcher?.pushFleet();
      for (const host of chatWindowManager?.hosts || []) void host.settingsPane?.pushFleet();
    }
    if (event.affectsConfiguration('aiChatPanel.sidebarControls')) {
      const value = sidebarControls();
      for (const host of chatWindowManager?.hosts || []) void host.panel.webview.postMessage({ type: 'sidebarControls', value });
    }
    if (event.affectsConfiguration('aiChatPanel.railProjects') || event.affectsConfiguration('aiChatPanel.railChats') || event.affectsConfiguration('aiChatPanel.railProjectFolders') || event.affectsConfiguration('aiChatPanel.workContextIcons')) {
      const value = railLimits();
      for (const host of chatWindowManager?.hosts || []) {
        host.panel.webview.postMessage({ type: 'railLimits', value });
        void host.settingsPane?.pushFleet();
      }
      void launcher?.pushFleet();
    }
    if (event.affectsConfiguration('aiChatPanel.showStatusBar')) applyStatusBar();
    if (event.affectsConfiguration('aiChatPanel.taskbarIndicator')) syncActivityIndicators();
    if (event.affectsConfiguration('aiChatPanel.antigravityRing')) {
      for (const host of chatWindowManager?.hosts || []) {
        host.panel.webview.postMessage({ type: 'antigravityRing', value: antigravityRing() });
        void host.settingsPane?.pushFleet();
      }
    }
    if (event.affectsConfiguration('aiChatPanel.usageRingVisibility')) {
      const value = usageRingVisibility();
      for (const host of chatWindowManager?.hosts || []) void host.panel.webview.postMessage({ type: 'usageRingVisibility', value });
      void launcher?.view?.webview.postMessage({ type: 'usageRingVisibility', value });
    }
    if (event.affectsConfiguration('aiChatPanel.acpAgents')) syncAcpAgentsState?.();
    if (event.affectsConfiguration('aiChatPanel.cadUpAxis')) {
      const axis = cadUpAxis();
      for (const host of chatWindowManager?.hosts || []) {
        host.panel.webview.postMessage({ type: 'cadUpAxis', axis });
        void host.settingsPane?.pushFleet();
      }
      void launcher?.pushFleet();
    }
    if (event.affectsConfiguration('aiChatPanel.cadAutoOrient')) {
      const enabled = cadAutoOrient();
      for (const host of chatWindowManager?.hosts || []) {
        host.panel.webview.postMessage({ type: 'cadAutoOrient', enabled });
        void host.settingsPane?.pushFleet();
      }
      void launcher?.pushFleet();
    }
    if (event.affectsConfiguration('aiChatPanel.cadProgramOrientations')) {
      const orientations = cadProgramOrientations();
      for (const host of chatWindowManager?.hosts || []) {
        host.panel.webview.postMessage({ type: 'cadProgramOrientations', orientations });
        void host.settingsPane?.pushFleet();
      }
      void launcher?.pushFleet();
    }
    if (event.affectsConfiguration('aiChatPanel.cadStyleProjections')) {
      const projections = cadStyleProjections();
      for (const host of chatWindowManager?.hosts || []) {
        host.panel.webview.postMessage({ type: 'cadStyleProjections', projections });
      }
    }
    if (event.affectsConfiguration('aiChatPanel.sessionWarmup')) {
      void sessionWarmup.tick();
      void launcher?.pushFleet();
      for (const host of chatWindowManager?.hosts || []) void host.settingsPane?.pushFleet();
    }
    if (event.affectsConfiguration('aiChatPanel.syncWorkspaceFolders') || event.affectsConfiguration('aiChatPanel.enableEditorShortcuts') || event.affectsConfiguration('aiChatPanel.openChatOnStartup') || event.affectsConfiguration('aiChatPanel.autoContinueOnLimit') || event.affectsConfiguration('aiChatPanel.autoUpdateClis') || event.affectsConfiguration('aiChatPanel.autoUpdateApps') || event.affectsConfiguration('aiChatPanel.cliTelemetry') || event.affectsConfiguration('aiChatPanel.confirmExternalLinks') || event.affectsConfiguration('aiChatPanel.flagUnrenderedEvents') || event.affectsConfiguration('aiChatPanel.formattingLog')) {
      void launcher?.pushFleet();
      for (const host of chatWindowManager?.hosts || []) void host.settingsPane?.pushFleet();
    }
    if (event.affectsConfiguration('aiChatPanel.permissionMode')) {
      const mode = getPermissionMode();
      if (watchdog?.engine) watchdog.engine.permissionMode = mode;
      for (const run of chatWindowManager?.runs.values() || []) {
        if (run?.streamEngine) run.streamEngine.permissionMode = mode;
      }
      void launcher?.pushFleet();
      for (const host of chatWindowManager?.hosts || []) {
        void host.settingsPane?.pushFleet();
      }
    }
  }));
  // Code blocks use the editor's own syntax colours; follow theme switches and customizations live.
  let editorTheme = resolveEditorTheme(vscode);
  function pushEditorTheme() {
    editorTheme = resolveEditorTheme(vscode);
    for (const host of chatWindowManager?.hosts || []) {
      host.panel.webview.postMessage({ type: 'editorTheme', theme: editorTheme });
      host.pushEditorFileIcons();
    }
  }
  const pushActiveEditorFile = () => {
    for (const host of chatWindowManager?.hosts || []) host.postActiveEditorFile();
  };
  context.subscriptions.push(
    vscode.window.onDidChangeActiveColorTheme(pushEditorTheme),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('editor.tokenColorCustomizations')) pushEditorTheme();
      if (event.affectsConfiguration('workbench.iconTheme')) {
        for (const host of chatWindowManager?.hosts || []) host.pushEditorFileIcons();
      }
    }),
    vscode.window.onDidChangeActiveTextEditor(pushActiveEditorFile),
    ...(vscode.window.tabGroups?.onDidChangeTabs ? [vscode.window.tabGroups.onDidChangeTabs(pushActiveEditorFile)] : []),
    ...(vscode.window.tabGroups?.onDidChangeTabGroups ? [vscode.window.tabGroups.onDidChangeTabGroups(pushActiveEditorFile)] : []),
  );

  // An open window holds its chat in memory and saves it whole, so it takes
  // the new name too; otherwise its next save would put the old one back.
  function renameChat(id, title) {
    const chat = chatStore.rename(id, title);
    if (!chat) return;
    void codexThreadTitles.sync(chat, projects.get(chat.projectId));
    const open = chatWindowManager.runs.get(chat.id);
    if (open) {
      if (chat.title) {
        open.chat.title = chat.title;
        open.chat.customTitle = true;
      } else {
        delete open.chat.title;
        delete open.chat.customTitle;
      }
      open.retitle();
    }
    notifyHistory();
  }
  // Chime when a reply finishes and nothing you queued is left to run; a Windows toast as well when the IDE is not the
  // focused window. `chime: false` (scheduled tasks) leaves the toast, which is silent, and drops the sound.
  function notify(agent, text, chatTitle, { chime = true } = {}) {
    const vol = mediaVolume();
    chime = chime && vol > 0 && vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('completionSound', true) !== false;
    notifyReply({ appName: vscode.env.appName, chime, volume: vol / 100, toast: vscode.window.state.focused ? null : { agent, text, chatTitle } });
  }
  function notifyHistory() {
    launcher?.postHistory();
    for (const host of chatWindowManager?.hosts || []) host.postHistory();
    syncActivityIndicators();
  }
  watchdog = new SchedulerWatchdog({
    knowledge, queue: schedulerQueue, projects, workspaceDir, getModels, getPermissionMode, getSystemPrompt: activeSystemPrompt, getModelPrompts: () => cliHub.prompts, getModelSettings: () => cliHub.modelSettings, telegram: null, onQueueChange: notifySchedulerQueue, onQueueWait: (message) => chatWindowManager.runs.get(message.chatId)?.post(message), chatStore, onHistoryChange: notifyHistory, notify, isAgentEnabled: (agent) => cliAccounts.isEnabled(agent), resumeInChat: (task) => chatWindowManager?.resumeChat(task),
    launchRoutine: async (task) => {
      const routines = chatWindowManager?.ensureRoutines?.();
      if (!routines || !task?.routinePath || !fs.existsSync(task.routinePath)) return null;
      const targetChatId = task.chatId || chatStore.save({ ...chatStore.create(), projectId: task.projectId || defaultProjectId, title: task.promptTitle || 'Scheduled Routine' }).id;
      if (routines.activeRunForChat(targetChatId)) return 'busy';
      const parsed = routineParser.parseRoutineMarkdown(fs.readFileSync(task.routinePath, 'utf8'), { sourcePath: task.routinePath, baseDir: path.dirname(task.routinePath) });
      if (!parsed.ok) return null;
      const host = chatWindowManager.hostFor(targetChatId);
      const started = host
        ? await host.startCompiledRoutine(parsed.routine)
        : await routines.startAsync({
            routine: parsed.routine,
            parentChatId: targetChatId,
            projectId: task.projectId || defaultProjectId || null,
            repoRoot: task.workspaceDir || workspaceDir || null,
            permissionMode: getPermissionMode?.() || undefined,
          });
      return started?.runId || null;
    },
    isChatBusy: (chatId, task) => chatWindowManager?.isChatBusy(chatId, task),
    onPauseBeforeTask: (chatId) => { if (chatId) chatWindowManager?.runFor(chatId)?.pauseQueue(true); },
    getQueueState: id => chatWindowManager?.runs.get(id)?.queueState() || (chatStore.scheduleState ? chatStore.scheduleState(id).turnQueue : chatStore.load(id)?.turnQueue || {}),
    getChatMeta: id => {
      const run = chatWindowManager?.runs.get(id);
      if (run) return { projectId: run.chat.projectId || null, worktree: run.chat.worktree || null };
      return chatStore.scheduleState ? chatStore.scheduleState(id) : (chatStore.load(id) || null);
    },
    authGate,
    chooseAutoTask: async (task, quotas, enabled) => {
      const candidates = getModelCatalog().filter((entry) => enabled.includes(entry.agent));
      if (routing?.router && candidates.length) {
        const attachments = (task.attachments || []).map((a) => a.absolutePath || a.relativePath);
        const existingMessages = task.chatId && (chatWindowManager?.runs.get(task.chatId)?.chat?.messages || chatStore.load(task.chatId)?.messages);
        const decision = await routing.router.route({ prompt: continuedPrompt(existingMessages, task.prompt), project: task.projectId || workspaceDir, stack: projectStack(task.workspaceDir || workspaceDir), language: vscode.env.language, recent_work: [], screenshot: routedImages(attachments).length > 0, attachments }, candidates, quotas);
        const picked = modelOption(decision.pick);
        if (picked) return { agent: picked.agent, modelId: picked.id };
      }
      return routeBest(task.prompt, quotas, enabled);
    },
  });
  const waitForCliUpdate = agent => cliHub.pendingUpdate(agent);
  const warmupConfig = () => vscode.workspace.getConfiguration('aiChatPanel');
  const warmupChanged = () => { void launcher?.pushFleet(); for (const host of chatWindowManager?.hosts || []) void host.settingsPane?.pushFleet(); };
  const cloudWarmup = new CloudWarmup({ context, vscode, models: () => getAvailableModels(), locate: agent => locate(agent).path || '',
    enabledAgents: () => cliAccounts.enabledAgents(), subscription: agent => subscriptionBilled(agent), readQuotas, onChange: warmupChanged });
  cloudWarmup.start();
  context.subscriptions.push(cloudWarmup);
  const sessionWarmup = new SessionWarmup({
    getConfig: () => ({ enabled: warmupConfig().get('sessionWarmup', false) }),
    models: () => getAvailableModels(), agents: () => cliAccounts.enabledAgents().filter(agent => !cloudWarmup.owns(agent)), locate: (agent) => locate(agent).path || '', readQuotas, record: (_agent, windows) => recordClaudeUsage(windows),
    subscription: (agent) => subscriptionBilled(agent),
    hasScheduled: async (agent) => cloudWarmup.coolingDown(agent) || Boolean(cliHub.updating[agent]) || (await schedulerQueue.getQueue()).some((task) => task.status === 'pending' && task.model === agent && task.dispatchTrigger === 'quota-reset'),
    waitForUpdate: waitForCliUpdate,
    store: { get: () => context.globalState.get('sessionWarmup', {}), set: (value) => context.globalState.update('sessionWarmup', value) },
    onChange: () => { void launcher?.pushFleet(); for (const host of chatWindowManager?.hosts || []) void host.settingsPane?.pushFleet(); },
  });
  sessionWarmup.start();
  context.subscriptions.push(sessionWarmup);
  const investigations = installInvestigations({ vscode, context, storageDir: SESSION_DIR, projects,
    availableModels: () => cliAccounts.isEnabled('gemini') ? getAvailableModels().filter(model => model.agent === 'gemini').map(model => model.model) : [],
    fixers: { isEnabled: agent => cliAccounts.isEnabled(agent), modelFor: agent => defaultModel(agent), readQuotas },
    roles: { models: () => getAvailableModels(), isEnabled: agent => cliAccounts.isEnabled(agent), defaultModel },
    // A loop that was running when the IDE closed resumes by itself; tell open windows as soon as the manager is up.
    onReady: ready => { for (const host of chatWindowManager?.hosts || []) host.panel.webview.postMessage({ type: 'investigationsState', available: true, state: ready.manager.snapshot() }); },
    isForegroundBusy: () => Boolean(watchdog.activeTaskId) || Object.keys(cliHub.updating).length > 0 || [...chatWindowManager.runs.values()].some(run => run.turn || run.starting || run.remote || run.streamEngine.hasBackgroundAgents) });
  // Frontend work can subscribe to manager.change and call its API without another scheduler.
  chatWindowManager.deps.investigations = investigations;

  const remoteGateway = createRemoteGateway({
    listProjects: () => (projects?.list() || []).map((p) => ({ id: p.id, name: p.name, root: p.root, private: Boolean(p.private || p.isPrivate) })),
    listChats: () => {
      const summaries = chatStore.list().slice(0, 40);
      return summaries.map((entry) => {
        const liveRun = chatWindowManager?.runs.get(entry.id);
        const proj = entry.projectId ? projects?.get(entry.projectId) : null;
        const pendingApprovals = liveRun ? [...liveRun.pending.values()].filter((ev) => ev.type === 'approval_required').map((ev) => ({
          actionId: ev.actionId,
          chatId: entry.id,
          tool: ev.tool || ev.name || 'tool',
          command: ev.command || '',
          summary: ev.summary || ev.command || ev.tool || 'Approval required',
        })) : [];
        return {
          id: entry.id,
          title: entry.title || 'Untitled chat',
          model: entry.models?.[0] || null,
          status: liveRun?.state || 'idle',
          running: liveRun?.state === 'running',
          waiting: liveRun?.state === 'waiting',
          projectId: entry.projectId || null,
          projectRoot: proj?.root || null,
          projectName: proj?.name || null,
          private: Boolean(proj?.private || proj?.isPrivate),
          updatedAt: entry.updatedAt || null,
          pendingApprovals,
        };
      });
    },
    getChat: (id) => {
      const liveRun = chatWindowManager?.runs.get(id);
      const chat = liveRun?.chat || chatStore.load(id);
      if (!chat) return null;
      const proj = chat.projectId ? projects?.get(chat.projectId) : null;
      const pendingApprovals = liveRun ? [...liveRun.pending.values()].filter((ev) => ev.type === 'approval_required').map((ev) => ({
        actionId: ev.actionId,
        chatId: chat.id,
        tool: ev.tool || ev.name || 'tool',
        command: ev.command || '',
        summary: ev.summary || ev.command || ev.tool || 'Approval required',
      })) : [];
      return {
        id: chat.id,
        title: chat.title || 'Untitled chat',
        model: chat.modelId || null,
        status: liveRun?.state || 'idle',
        running: liveRun?.state === 'running',
        waiting: liveRun?.state === 'waiting',
        projectId: chat.projectId || null,
        projectRoot: proj?.root || null,
        projectName: proj?.name || null,
        private: Boolean(proj?.private || proj?.isPrivate),
        messages: (chat.messages || []).filter((m) => m.role === 'user' || m.role === 'assistant').map((m, idx) => ({
          id: String(idx),
          role: m.role,
          text: m.text || '',
          model: m.modelLabel || m.agent || null,
        })),
        pendingApprovals,
        pendingQuestions: [],
      };
    },
    sendPrompt: async ({ chatId, text, model }) => {
      const run = chatWindowManager?.runFor(chatId);
      if (!run) throw new Error('Chat not found.');
      await run.startTurn({ text, ...(model ? { modelId: model } : {}), steer: false });
      return { queued: true };
    },
    settleApproval: ({ actionId, chatId, approved, always }) => {
      const run = chatId ? chatWindowManager?.runs.get(chatId) : [...(chatWindowManager?.runs.values() || [])].find((r) => r.pending.has(actionId));
      if (!run || !run.pending.has(actionId)) return { found: false };
      const settled = run.respond(actionId, (engine) => engine.respondApproval(actionId, approved, always));
      if (settled === false) return { found: false };
      run.post({ type: 'approval_cancelled', actionId });
      remoteGateway.broadcast({ type: 'card_settled', chatId: run.chat.id, actionId });
      return { settled: true };
    },
  });
  context.subscriptions.push({ dispose: () => { void remoteGateway.stop(); } });

  function onTelegramEvent(run, event) {
    if (remoteGateway.status().running) {
      const proj = run.chat.projectId ? projects?.get(run.chat.projectId) : null;
      const isPrivate = Boolean(proj?.private || proj?.isPrivate);
      if (!isPrivate) {
        if (event.type === 'delta' && typeof event.text === 'string' && event.text) {
          remoteGateway.broadcast({ type: 'delta', chatId: run.chat.id, text: event.text });
        } else if (event.type === 'approval_required') {
          remoteGateway.broadcast({
            type: 'approval_required',
            chatId: run.chat.id,
            actionId: event.actionId,
            tool: event.tool || event.name || 'tool',
            command: event.command || '',
            summary: event.summary || event.command || event.tool || 'Approval required',
          });
        } else if (event.type === 'turn_complete') {
          remoteGateway.broadcast({ type: 'chat_update', chatId: run.chat.id });
        }
      }
    }
    const bridge = telegram;
    if (!bridge?.running) return;
    // Short id only to tell same-named chats apart; forum topic names cut at the '('.
    const title = `${run.chat.title || 'Chat'} (${String(run.chat.id).slice(0, 8)})`;
    const threadId = run.chat.telegramTopicId && (!run.chat.telegramChatId || String(run.chat.telegramChatId) === String(bridge.chatId))
      ? run.chat.telegramTopicId : null;
    void forwardRequest(bridge, event, {
      engine: run.streamEngine, title, threadId,
      respond: (id, callback) => {
        const result = run.respond(id, callback);
        if (result !== false) run.post({ type: 'approval_cancelled', actionId: id });
        return result;
      },
    }).catch(() => {});
    if (event.type === 'turn_complete' && run.activeAssistantMessage && !run.activeAssistantMessage.compact) {
      if (bridge.isForum && threadId) {
        const cleanTitle = (run.chat.title || run.chat.id || 'Project').split('(')[0].trim();
        void bridge.editForumTopic(threadId, { name: `⚪ ${cleanTitle.slice(0, 26)}` }).catch(() => {});
      }
      const statusIcon = event.interrupted ? '⏹' : '✅';
      const agentName = event.agent ? event.agent[0].toUpperCase() + event.agent.slice(1) : 'Agent';
      const statusText = event.interrupted ? 'stopped' : 'replied';
      const body = run.activeAssistantMessage.text ? markdownToTelegramHtml(run.activeAssistantMessage.text) : '<i>No text response.</i>';
      const replyText = `${statusIcon} <b>${escapeHtml(agentName)} ${statusText}</b>\n📁 ${escapeHtml(title)}\n\n${body}`;
      const reply_markup = {
        inline_keyboard: [
          [
            { text: '💬 Select This Chat', callback_data: `chat:use:${run.chat.id}` },
            { text: '📊 Cockpit', callback_data: 'nav:cockpit' }
          ]
        ]
      };
      const options: AnyRecord = { reply_markup, parse_mode: 'HTML' };
      if (threadId) options.message_thread_id = threadId;
      void bridge.sendMessage(replyText, options).catch(() => {});
    }
  }

  async function startTelegram(token, chatId, webhookPublicUrl = '', ownerId = '') {
    const { CHAT_KEY, OWNER_KEY } = getTelegramSetupMod();
    const { DOCK_KEYBOARD } = getTelegramBridgeMod();
    const previous = telegram;
    await previous?.stop();
    const storedOwner = ownerId || await context.secrets.get(OWNER_KEY);
    const effectiveOwner = storedOwner || (chatId && !chatId.startsWith('-') ? chatId : '');
    if (effectiveOwner && !storedOwner) {
      void Promise.resolve(context.secrets.store(OWNER_KEY, effectiveOwner)).catch(() => {});
    }
    const next = new TelegramBridge({ botToken: token, chatId, ownerId: effectiveOwner, webhookPublicUrl });
    next.onChatIdChange = async (newChatId) => {
      try {
        await context.secrets.store(CHAT_KEY, newChatId);
      } catch (err) {
        log.error('telegram', 'Could not store the new Telegram chat ID:', err);
      }
    };
    bindTelegramControls(next, { manager: chatWindowManager, watchdog, queue: schedulerQueue, readQuotas, models: getModelCatalog(), resolveTarget: injectTarget, notifyQueue: notifySchedulerQueue });
    try { await next.start(); }
    catch (error) {
      await next.stop();
      try { await previous?.start(); } catch { /* the caller shows the startup error */ }
      throw error;
    }
    telegram = next;
    watchdog.telegram = next;
    void next.sendMessage('🖥️ <b>Workstation Online & Ready!</b>\nTap any button in the dock below, or send a prompt directly to your active chat.', { reply_markup: DOCK_KEYBOARD, parse_mode: 'HTML' });
    for (const run of chatWindowManager.runs.values()) for (const event of run.pending.values()) onTelegramEvent(run, event);
    return next;
  }

  const tunnel = new TunnelManager({
    statusItem: tunnelStatus,
    onLive: async (url) => {
      if (!telegram) throw new Error('Configure Telegram before starting the tunnel.');
      const { botToken, chatId, ownerId } = telegram;
      await startTelegram(botToken, chatId, url, ownerId);
    },
    onOff: async () => {
      if (telegram?.webhookPublicUrl) await startTelegram(telegram.botToken, telegram.chatId, '', telegram.ownerId);
    },
  });

  let telegramSetup = null;
  function configureTelegram() {
    if (telegramSetup) return telegramSetup;
    const { TOKEN_KEY, CHAT_KEY, OWNER_KEY } = getTelegramSetupMod();
    telegramSetup = setupTelegram({
      vscode, secrets: context.secrets, getCurrent: () => telegram,
      onRestored: () => { for (const run of chatWindowManager.runs.values()) for (const event of run.pending.values()) onTelegramEvent(run, event); },
      connect: async (token, chatId) => {
        const previous = telegram;
        const oldToken = await context.secrets.get(TOKEN_KEY);
        const oldChat = await context.secrets.get(CHAT_KEY);
        const oldOwner = await context.secrets.get(OWNER_KEY);
        const next = await startTelegram(token, chatId, '', chatId);
        try {
          await context.secrets.store(TOKEN_KEY, token);
          await context.secrets.store(CHAT_KEY, chatId);
          await context.secrets.store(OWNER_KEY, chatId);
        } catch (error) {
          await next.stop();
          telegram = previous;
          watchdog.telegram = previous;
          for (const [key, value] of [[TOKEN_KEY, oldToken], [CHAT_KEY, oldChat], [OWNER_KEY, oldOwner]]) {
            if (value) await context.secrets.store(key, value);
            else await context.secrets.delete(key);
          }
          throw error;
        }
      },
    }).finally(() => { telegramSetup = null; });
    return telegramSetup;
  }

  async function disconnectTelegram() {
    if (telegramSetup) { vscode.window.showInformationMessage('Finish or cancel Telegram setup before disconnecting.'); return; }
    const { TOKEN_KEY, CHAT_KEY, OWNER_KEY } = getTelegramSetupMod();
    await context.secrets.delete(TOKEN_KEY);
    await context.secrets.delete(CHAT_KEY);
    await context.secrets.delete(OWNER_KEY);
    if (telegram) { await telegram.stop(); telegram = null; watchdog.telegram = null; }
    vscode.window.showInformationMessage('Clanker Controller:Telegram bridge disconnected.');
  }

  void (async () => {
    const { TOKEN_KEY, CHAT_KEY, OWNER_KEY } = getTelegramSetupMod();
    const token = await context.secrets.get(TOKEN_KEY);
    const chatId = await context.secrets.get(CHAT_KEY);
    const ownerId = await context.secrets.get(OWNER_KEY);
    if (token && chatId) await startTelegram(token, chatId, '', ownerId);
  })().catch((error) => vscode.window.showWarningMessage(`Telegram could not reconnect: ${error.message}. Use Configure to check the connection.`));
  void chatWindowManager.pruneEmptyChats().catch(error => log.error('chats', 'Could not clean up empty chats:', error));
  watchdog.start();

  context.subscriptions.push(
    vscode.window.onDidCloseTerminal((terminal) => sessionManager.handleTerminalClosed(terminal)),
  );

  // Live service state for the launcher's Settings tab.
  const getLocalModel = () => vscode.workspace.getConfiguration('aiChatPanel').get('localTextModel', '');
  const getGroqModel = () => vscode.workspace.getConfiguration('aiChatPanel').get('groqTextModel', getLocalChatMod().GROQ_MODELS[0]);
  const getDecisionBackend = () => vscode.workspace.getConfiguration('aiChatPanel').get<string>('decisionBackend', 'cloudflare') === 'local' ? 'local' : 'cloudflare';
  const getLocalDecisionModel = () => {
    const { LOCAL_DECISION_MODELS, DEFAULT_DECISION_MODEL } = getLocalDecisionMod();
    const configured = vscode.workspace.getConfiguration('aiChatPanel').get('localDecisionModel', DEFAULT_DECISION_MODEL);
    return LOCAL_DECISION_MODELS.some((entry) => entry.id === configured) ? configured : DEFAULT_DECISION_MODEL;
  };
  let localDecision = null;
  let lastDecisionNotifyKey = '';
  const broadcastLocalDecision = () => {
    const snap = localDecision ? localDecision.snapshot(getLocalDecisionModel()) : null;
    const payload = { type: 'localDecision', decisionBackend: getDecisionBackend(), localDecision: snap };
    const seen = new Set();
    for (const pane of [launcher, ...(chatWindowManager?.hosts || []).map((host) => host.settingsPane)]) {
      const webview = pane?.view?.webview;
      if (!webview || seen.has(webview)) continue;
      seen.add(webview);
      void webview.postMessage(payload);
    }
    const notifyKey = `${payload.decisionBackend}:${snap?.ready}:${snap?.running}:${snap?.busy}:${snap?.error}`;
    if (notifyKey !== lastDecisionNotifyKey && !snap?.busy) {
      lastDecisionNotifyKey = notifyKey;
      routing?.notifyChange();
    }
  };
  localDecision = new LocalDecisionManager({ onChange: broadcastLocalDecision });
  const { TypingAssist } = getTypingAssistMod();
  typingAssist = new TypingAssist();
  const refreshTyping = () => { for (const host of chatWindowManager.hosts) host.postTypingPrefs(); };
  typingAssist.model.onChange = refreshTyping;
  context.subscriptions.push({ dispose: () => { typingAssist?.dispose(); typingAssist = null; } },
    vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('aiChatPanel.typingAssist')) return;
      for (const host of chatWindowManager.hosts) host.typingRequest?.abort();
      const model = typingAssist?.model;
      if (model && (model.starting || model.server) && model.server?.modelId !== typingPrefs().model) model.stop();
      refreshTyping();
    }));
  context.subscriptions.push({ dispose: () => localDecision?.stop() });
  const routing = routingRuntime(context, () => getModelCatalog(), SESSION_DIR, {
    getLocalModel, getGroqModel, localDecision, getDecisionBackend, getLocalDecisionModel,
  });
  chatWindowManager.deps.routing = routing; routingRuntimeRef = routing;
  // Work-context icons spend Cloudflare Neurons, so they stay off until you confirm the connected account is on the Workers Free plan.
  Object.assign(routing.workContext, {
    enabled: () => vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('workContextIcons', false) === true,
    isLive: (run) => chatWindowManager.runs.get(run.chat.id) === run,
    onChange: () => notifyHistory(),
    log: (text) => console.log('[clanker]', text),
  });
  // The mode lives in the composer's picker, so a change from anywhere (a window, Visor, the settings pane) reaches every window.
  context.subscriptions.push(routing.onDidChange(() => {
    for (const host of chatWindowManager.hosts || []) void host.pushRoutingMode();
    void launcher?.pushFleet();
    for (const host of chatWindowManager.hosts || []) void host.settingsPane?.pushFleet();
  }));
  context.subscriptions.push(require('./lib/routing-command.ts').serve(context, routing, () => getModelCatalog(), SESSION_DIR, readQuotas));
  const getServices = () => ({
    telegram: {
      configured: Boolean(telegram?.isConfigured()),
      running: Boolean(telegram?.running),
      maskedChatId: telegram?.chatId ? `${telegram.chatId.slice(0, 3)}***` : '',
      mode: telegram?.webhookPublicUrl ? 'webhook' : telegram?.running ? 'polling' : 'off',
    },
    tunnel: {
      status: tunnel.status || 'off',
      url: tunnel.publicUrl || '',
    },
    timeFormat: vscode.workspace.getConfiguration('aiChatPanel').get('timeFormat', '24h'),
    antigravityRing: antigravityRing(),
    cadUpAxis: cadUpAxis(),
    cadAutoOrient: cadAutoOrient(),
    cadProgramOrientations: cadProgramOrientations(),
    cadDetectedPrograms: detectedCadPrograms(),
    chatNames: chatNameSource(),
    localTextModel: getLocalModel(),
    groqTextModel: getGroqModel(),
    permissionMode: getPermissionMode(),
  });
  // CLI versions, the update icon and the starred models (Settings > Models) share one hub; every chat window hears it.
  // The `clanker-agent` command (skill clanker-load-agent) lets any agent hand a task to another vendor's model. It reads the picker's
  // models and starts through a launcher at ~/.clanker/clanker-agent.js, both written here whenever the model list changes.
  publishAgentModels = () => {
    try {
      clankerAgent.publish({
        models: getAvailableModels().filter(entry => cliAccounts.isEnabled(entry.agent) !== false),
        faults: Object.fromEntries(clankerAgent.AGENTS.map(agent => [agent, cliAccounts.fault(agent)])),
        accountEnvs: Object.fromEntries(Object.keys(providerAccounts).map(agent => [agent, accountEnv(agent)])),
        defaultHome: os.homedir(),
      });
    } catch { /* the helper is optional */ }
  };
  const initialAcpSync = syncAcpProviders(readAcpAgentsSetting(), providers);
  const cliHub = new CliHub({
    accounts: cliAccounts,
    autoUpdateEnabled: () => vscode.workspace.getConfiguration('aiChatPanel').get('autoUpdateClis', false),
    autoUpdateAppsEnabled: () => vscode.workspace.getConfiguration('aiChatPanel').get('autoUpdateApps', false),
    checkAppsImpl: checkDesktopApps,
    isBusy: agent => watchdog.activeAgent === agent || sessionWarmup.activeAgent === agent
      || Boolean(investigations.manager?.actives.size)
      || providerBusy(agent, { runs: chatWindowManager.runs.values(), hosts: chatWindowManager.hosts }),
    beforeUpdate: async agent => {
      if (agent !== 'codex') return;
      // Idle app servers keep codex.exe open on Windows. Release them before
      // replacement; the saved thread resumes through a fresh server next turn.
      const engines = [...chatWindowManager.runs.values()].map(run => run.streamEngine).concat(watchdog.engine);
      await Promise.all(engines.filter(engine => engine?.codexServer && !engine.codexActive).map(async engine => {
        const server = engine.codexServer, child = server.child;
        engine.codexServer = null;
        engine.codexThreadId = null;
        if (!child || child.exitCode !== null) { server.dispose(); return; }
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => { child.removeListener('close', closed); reject(new Error('Idle Codex server did not exit')); }, 5000);
          const closed = () => { clearTimeout(timer); resolve(); };
          child.once('close', closed);
          server.dispose();
        });
      }));
    },
    store: { get: () => context.globalState.get('favoriteModels', []), set: (entries) => void context.globalState.update('favoriteModels', entries) },
    promptStore: { get: () => context.globalState.get('modelPrompts', {}), set: (prompts) => void context.globalState.update('modelPrompts', prompts) },
    settingsStore: { get: () => context.globalState.get('favoriteModelSettings', {}), set: (settings) => void context.globalState.update('favoriteModelSettings', settings) },
    cacheStore: { get: () => context.globalState.get('discoveredModels', []), set: (entries) => void context.globalState.update('discoveredModels', entries) },
    seenProvidersStore: { get: () => context.globalState.get('discoveredModelProviders', []), set: (entries) => void context.globalState.update('discoveredModelProviders', entries) },
    broadcast: (message) => {
      void launcher?.view?.webview.postMessage(message);
      for (const host of chatWindowManager.hosts) {
        if (message.type === 'modelCatalog' && modelOption(host.chat.modelId)) host.selectModel(host.chat.modelId);
        void host.panel.webview.postMessage(message);
      }
      if (message.type === 'modelCatalog') { sessionManager.refreshCommands?.(agentList()); publishAgentModels(); }
    },
  });
  syncAcpAgentsState = ({ discover = true, forceDiscoverId = null } = {}) => {
    const rawAcp = readAcpAgentsSetting();
    const discoveredRecord = Object.fromEntries(acpDiscoveredModelsByAgent.entries());
    const { agents, customIds, models } = syncAcpProviders(rawAcp, providers, discoveredRecord);
    for (const run of chatWindowManager?.runs?.values() || []) {
      if (run.streamEngine && 'acpAgents' in run.streamEngine) {
        run.streamEngine.acpAgents = rawAcp ? { ...rawAcp } : null;
      }
    }
    cliHub.syncAcpModels(models);
    const catalog = buildUnifiedProviderCatalog({
      builtins: providers.displayList().filter((p) => !p.isAcp),
      acpAgents: rawAcp,
      connections: cliAccounts.snapshot()?.providers || null,
      probeResults: Object.fromEntries(acpProbeResultsByAgent.entries()),
      discoveredModels: cliHub.fetched,
    });
    const payload = {
      type: 'acpAgents',
      agents: listAcpAgentsForUi(rawAcp),
      presets: getAcpPresetsMod().ACP_STARTER_PRESETS,
      catalog,
      providers: providers.displayList(),
      accentCss: providers.accentCss(),
    };
    void launcher?.view?.webview.postMessage(payload);
    for (const host of chatWindowManager?.hosts || []) {
      void host.panel.webview.postMessage(payload);
    }
    republishQuotas();
    if (discover && customIds.length) {
      const targets = forceDiscoverId ? customIds.filter((id) => id === forceDiscoverId) : customIds;
      void Promise.all(targets.map(async (id) => {
        const spec = agents[id];
        if (!spec) return false;
        try {
          const disc = await discoverAcpAgentModels({ id, spec, cwd: workspaceDir });
          if (disc.models.length) {
            acpDiscoveredModelsByAgent.set(id, disc.models);
            return true;
          }
        } catch { /* best effort */ }
        return false;
      })).then((changed) => {
        if (changed.some(Boolean)) syncAcpAgentsState({ discover: false });
      });
    }
  };
  if (launcher?.deps) launcher.deps.syncAcpAgents = syncAcpAgentsState;
  if (chatWindowManager?.launcherDeps) chatWindowManager.launcherDeps.syncAcpAgents = syncAcpAgentsState;
  if (initialAcpSync.models.length) {
    cliHub.syncAcpModels(initialAcpSync.models);
    syncAcpAgentsState({ discover: true });
  }
  publishAgentModels();
  const agentFaultTimer = setInterval(publishAgentModels, 10 * 60 * 1000); // keeps the sign-in state `clanker-agent start` trusts fresh
  agentFaultTimer.unref?.();
  context.subscriptions.push({ dispose: () => clearInterval(agentFaultTimer) });
  // What the headless runner cannot read from VS Code's settings: written whenever it could have changed.
  const publishRunnerSettings = () => {
    try {
      const sp = systemPromptConfig();
      headlessRunner.publishSettings({ sessionDir: SESSION_DIR, recoveryDir: recovery.dir, workspaceDir, models: getModels(), permissionMode: getPermissionMode(), systemPromptEnabled: sp.enabled, systemPrompt: sp.text, modelPrompts: cliHub.prompts, modelSettings: cliHub.modelSettings, catalog: cliHub.fetched, favorites: getModelCatalog(),
        cliTelemetry: cliTelemetryEnabled(), enabledAgents: providers.ids().filter((agent) => cliAccounts.isEnabled(agent) !== false) });
      runDueCli.publishLauncher();
    } catch { /* the runner is optional */ }
  };
  publishRunnerSettings();
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => { if (event.affectsConfiguration('aiChatPanel')) publishRunnerSettings(); }));
  const runnerTimer = setInterval(publishRunnerSettings, 10 * 60 * 1000);
  runnerTimer.unref?.();
  context.subscriptions.push({ dispose: () => clearInterval(runnerTimer) });
  cliHub.ready = cliHub.refreshModels();
  chatWindowManager.deps.ensureModels = () => cliHub.ready;
  chatWindowManager.deps.waitForCliUpdate = waitForCliUpdate;
  watchdog.waitForCliUpdate = waitForCliUpdate;
  // Keep the editor alive and enforce the configured RAM ceiling (default 95%, lib/oom-guard.js).
  const collectAgentPids = () => {
    const pids = new Set();
    for (const run of chatWindowManager.runs.values()) {
      for (const pid of run.streamEngine?.activeChildPids?.() || []) pids.add(pid);
    }
    for (const pid of watchdog.engine?.activeChildPids?.() || []) pids.add(pid);
    return [...pids];
  };
  const releaseAllIdle = () => {
    let closed = 0;
    for (const run of chatWindowManager.runs.values()) {
      if (!run.turn && !run.starting && run.streamEngine?.releaseIdleWarm?.()) closed++;
    }
    if (!watchdog.activeTaskId && !watchdog.running && watchdog.engine?.releaseIdleWarm?.()) closed++;
    return closed;
  };
  const trimHostMemory = (options = {}) => {
    chatStore.trimMemory?.(options);
    chatFind.clear?.();
    chatWindowManager.clearIdleChats?.();
    for (const run of [...chatWindowManager.runs.values()]) chatWindowManager.release(run, { cache: false });
  };
  const oomGuard = new OomGuard({
    enabled: () => vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('oomGuard', false) === true,
    maxRamPercent: () => vscode.workspace.getConfiguration('aiChatPanel').get('maxRamPercent', 95),
    hasWork: () => Boolean(watchdog.activeTaskId || watchdog.running)
      || [...chatWindowManager.runs.values()].some(run => run.turn || run.starting || run.remote || run.queue?.length || run.streamEngine?.hasBackgroundAgents)
      || (schedulerQueue.loaded && schedulerQueue.tasks.some(task => task.status === 'pending' || task.status === 'dispatched')),
    releaseIdle: () => {
      const running = Boolean(typingAssist?.model.server || typingAssist?.model.starting);
      if (running) typingAssist.shedMemory();
      return releaseAllIdle() + Number(running);
    },
    trimMemory: trimHostMemory,
    listAgentPids: collectAgentPids,
    onEmergencyStop: (info) => {
      const text = `Clanker stopped ${info.name} to keep the editor responsive.`;
      const detail = `RAM use reached ${info.usedPct}% (limit ${info.maxRamPercent}%). The process was using ${info.rssMb} MB.`;
      for (const host of chatWindowManager.hosts) void host.panel.webview.postMessage({ type: 'notice', kind: 'memory', text, detail });
    },
    log: line => log.info('memory', line),
  });
  oomGuard.start();
  context.subscriptions.push({ dispose: () => oomGuard.dispose() }, vscode.workspace.onDidChangeConfiguration(event => {
    if (!event.affectsConfiguration('aiChatPanel.oomGuard')) return;
    oomGuard.tick();
    for (const host of chatWindowManager.hosts) void host.settingsPane?.pushFleet();
  }));
  const wrapAgentSpawn = (command, args, opts) => oomGuard.wrapSpawn(command, args, opts);
  const stopAgentScope = (unit) => oomGuard.stopScope(unit);
  chatWindowManager.deps.waitForMemory = (opts) => oomGuard.waitForMemory(opts);
  chatWindowManager.deps.wrapSpawn = wrapAgentSpawn;
  chatWindowManager.deps.stopScope = stopAgentScope;
  for (const run of chatWindowManager.runs.values()) {
    if (run.streamEngine) { run.streamEngine.wrapSpawn = wrapAgentSpawn; run.streamEngine.stopScope = stopAgentScope; }
  }
  watchdog.waitForMemory = chatWindowManager.deps.waitForMemory;
  watchdog.wrapSpawn = wrapAgentSpawn;
  watchdog.stopScope = stopAgentScope;
  if (watchdog.engine) { watchdog.engine.wrapSpawn = wrapAgentSpawn; watchdog.engine.stopScope = stopAgentScope; }
  // Reclaim stale preview-* temp directories left behind by crashed or force-closed VS Code sessions.
  void (async () => {
    const projectsRoot = path.join(SESSION_DIR, 'projects');
    const cutoff = Date.now() - 60 * 60 * 1000;
    try {
      const projectDirs = await fs.promises.readdir(projectsRoot, { withFileTypes: true });
      for (const proj of projectDirs) {
        if (!proj.isDirectory()) continue;
        const projPath = path.join(projectsRoot, proj.name);
        let entries = [];
        try { entries = await fs.promises.readdir(projPath, { withFileTypes: true }); } catch { continue; }
        for (const entry of entries) {
          if (!entry.isDirectory() || !entry.name.startsWith('preview-')) continue;
          const full = path.join(projPath, entry.name);
          try {
            const st = await fs.promises.stat(full);
            if (st.mtimeMs < cutoff) await fs.promises.rm(full, { recursive: true, force: true });
          } catch { /* ignore */ }
        }
      }
    } catch { /* no projects dir yet */ }
  })();
  void cliHub.check();
  // Which CLIs are signed in and still on a plan that unlocks them (the rail and the picker hide the ones that are not).
  // Cheap: a status call per CLI, no prompt. Settings > General checks again whenever it is opened.
  void cliAccounts.check();
  const accessTimer = setInterval(() => void cliAccounts.check(), 30 * 60 * 1000);
  context.subscriptions.push({ dispose: () => clearInterval(accessTimer) });
  // API value (api-cost.js): what the work would have cost at pay-per-token prices; every window shows the running total.
  const costMeter = new CostMeter({
    store: { get: () => context.globalState.get('apiValueLedger', null), set: (ledger) => void context.globalState.update('apiValueLedger', ledger) },
    priceStore: { get: () => context.globalState.get('apiPrices', null), set: (prices) => void context.globalState.update('apiPrices', prices) },
    broadcast: (message) => { for (const host of chatWindowManager.hosts) void host.panel.webview.postMessage(message); },
    livePrices: () => vscode.workspace.getConfiguration('aiChatPanel').get('livePrices', true),
  });
  const storedLedger = context.globalState.get<AnyRecord>('apiValueLedger');
  const needsSeed = !storedLedger
    || storedLedger.v !== getApiCostMod().LEDGER_VERSION
    || !storedLedger.byAgent?.codex
    || !storedLedger.byAgent?.gemini
    || !storedLedger.byAgent?.claude;
  if (needsSeed) {
    // Stream one chat at a time instead of loading every saved chat snapshot into a single array (hundreds of MB).
    const iterChats = function* () {
      for (const session of chatStore.list()) {
        const chat = chatStore.load(session.id);
        if (chat) yield chat;
      }
    };
    try { costMeter.seed(iterChats(), { force: true }); } catch { /* a start from zero */ }
  }
  void costMeter.refreshPrices(getModelCatalog().map((entry) => entry.model));
  chatWindowManager.refreshWorkContexts(); // builds ChatRuns, which read costMeter: only valid once it is declared
  const updateTimer = setInterval(() => void cliHub.check(), 6 * 60 * 60 * 1000);
  const autoUpdateTimer = setInterval(() => { void cliHub.autoUpdate(); void cliHub.autoUpdateApps(); }, 15000);
  const installedVersionTimer = setInterval(() => void cliHub.refreshInstalled(), 60000);
  context.subscriptions.push({ dispose: () => { clearInterval(updateTimer); clearInterval(autoUpdateTimer); clearInterval(installedVersionTimer); } });
  // Dictation (Settings > Voice): the Groq key and its usage, and the global hotkey that starts and stops recording.
  const voiceHotkey = new VoiceHotkey({
    handlers: {
      onDown: () => hotkeyDispatcher.dispatch('windows', 'down', { supportsHold: true }),
      onUp: () => hotkeyDispatcher.dispatch('windows', 'up', { supportsHold: true }),
    },
    onError: (reason) => vscode.window.showWarningMessage(`Clanker Controller: the dictation hotkey stopped (${reason}).`),
  });
  let localStt = null;
  let broadcastVoice = () => {};
  linuxPortal = new LinuxPortalShortcuts({
    scriptPath: dictateScriptPath,
    onChange: (st) => {
      if (st?.state === 'active') void context.globalState.update('linuxPortalBound', true);
      broadcastVoice();
    },
  });
  if (process.platform === 'linux') {
    linuxPortal.watch();
    if (context.globalState.get('linuxPortalBound', false)) {
      linuxPortal.start({ preferredHotkey: voiceConfig().get('voiceHotkey', '') });
    }
  }
  const checkHotkeyConflicts = (hotkey) => {
    const sources = readConflictSources({
      globalStorageFsPath: context.globalStorageUri?.fsPath || null,
      extensions: vscode.extensions?.all || [],
      platform: process.platform,
    });
    const layers = {
      windowsGlobal: process.platform === 'win32' && Boolean(voiceHotkey.child),
      portalActive: linuxPortal?.state?.state === 'active',
      editorOnly: process.platform !== 'win32' && linuxPortal?.state?.state !== 'active',
    };
    return scanConflicts({ hotkey, platform: process.platform, layers, sources });
  };
  const CUSTOM_PROVIDER_SECRET_KEY = 'customOpenAiApiKey';
  let customProviderMaskedKey = '';
  const syncCustomProviderEnv = async () => {
    const cfg = voiceConfig();
    const baseUrl = String(cfg.get('customProviderBaseUrl', '') || '').trim().replace(/\/+$/, '');
    const whisperModel = String(cfg.get('customProviderWhisperModel', '') || '').trim();
    const chatModel = String(cfg.get('customProviderChatModel', '') || '').trim();
    const secretKey = String((await context.secrets.get(CUSTOM_PROVIDER_SECRET_KEY)) || '').trim();
    customProviderMaskedKey = secretKey ? `${secretKey.slice(0, 4)}…${secretKey.slice(-4)}` : '';
    if (baseUrl) process.env.OPENAI_COMPAT_BASE_URL = baseUrl; else delete process.env.OPENAI_COMPAT_BASE_URL;
    if (secretKey) process.env.OPENAI_COMPAT_API_KEY = secretKey; else delete process.env.OPENAI_COMPAT_API_KEY;
    if (whisperModel) process.env.OPENAI_COMPAT_WHISPER_MODEL = whisperModel; else delete process.env.OPENAI_COMPAT_WHISPER_MODEL;
    if (chatModel) process.env.OPENAI_COMPAT_CHAT_MODEL = chatModel; else delete process.env.OPENAI_COMPAT_CHAT_MODEL;
    const rawProv = String(cfg.get('voiceProvider', 'groq') || 'groq').toLowerCase();
    if (rawProv === 'custom') process.env.CHAT_PROVIDER = 'custom';
    else if (process.env.CHAT_PROVIDER === 'custom') delete process.env.CHAT_PROVIDER;
  };
  void syncCustomProviderEnv();
  const saveCustomProvider = async (payload: AnyRecord = {}) => {
    const rawUrl = String(payload.baseUrl || '').trim().replace(/\/+$/, '');
    if (rawUrl) {
      let parsed;
      try { parsed = new URL(rawUrl); } catch { return { ok: false, error: 'Enter a valid http:// or https:// base URL.' }; }
      if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) {
        return { ok: false, error: 'Base URL must use http:// or https:// without embedded credentials.' };
      }
    }
    const cfg = vscode.workspace.getConfiguration('aiChatPanel');
    await cfg.update('customProviderBaseUrl', rawUrl, vscode.ConfigurationTarget.Global);
    if (typeof payload.whisperModel === 'string') {
      await cfg.update('customProviderWhisperModel', payload.whisperModel.trim(), vscode.ConfigurationTarget.Global);
    }
    if (typeof payload.chatModel === 'string') {
      await cfg.update('customProviderChatModel', payload.chatModel.trim(), vscode.ConfigurationTarget.Global);
    }
    if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
      await context.secrets.store(CUSTOM_PROVIDER_SECRET_KEY, payload.apiKey.trim());
    }
    await syncCustomProviderEnv();
    broadcastVoice();
    return { ok: true };
  };
  const clearCustomProviderKey = async () => {
    await context.secrets.delete(CUSTOM_PROVIDER_SECRET_KEY);
    await syncCustomProviderEnv();
    broadcastVoice();
  };
  const voiceState = () => {
    const rawProvider = String(voiceConfig().get('voiceProvider', 'groq') || 'groq').toLowerCase();
    const provider = ['groq', 'cloudflare', 'custom', 'local'].includes(rawProvider) ? rawProvider : 'groq';
    const groqModel = voiceConfig().get<string>('voiceGroqModel', 'whisper-large-v3-turbo') === 'whisper-large-v3'
      ? 'whisper-large-v3'
      : 'whisper-large-v3-turbo';
    const localModel = voiceConfig().get('voiceLocalModel', getLocalSttMod().DEFAULT_LOCAL_MODEL);
    const savedHotkey = voiceConfig().get('voiceHotkey', '');
    const editorShortcutsEnabled = vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('enableEditorShortcuts', false) === true;
    const portal = linuxPortal ? linuxPortal.state : { state: 'unsupported', trigger: '', release: 'unknown', reason: null, portalVersion: 0 };
    const conflicts = savedHotkey ? checkHotkeyConflicts(savedHotkey) : { chord: null, conflicts: [], editorKey: null, uncheckedSources: [] };
    return {
      platform: process.platform,
      pauseMedia: voiceConfig().get('voicePauseMedia', true),
      hotkey: savedHotkey, mode: hotkeyMode(), sounds: voiceConfig().get('voiceSounds', true),
      micDevice: voiceConfig().get('voiceMicDevice', ''), hotkeyActive: Boolean(voiceHotkey.child), supported: process.platform === 'win32',
      layers: {
        editor: { enabled: editorShortcutsEnabled, key: conflicts.editorKey || 'F9' },
        windows: { available: process.platform === 'win32', active: Boolean(voiceHotkey.child) },
        portal,
        socket: { listening: Boolean(dictateSocket.server), scriptPath: dictateScriptPath || path.join(os.homedir(), '.clanker', 'clanker-dictate') },
      },
      conflicts,
      provider, groqModel, localModel,
      cloudflareConnected: Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN),
      customProvider: {
        baseUrl: String(voiceConfig().get('customProviderBaseUrl', '') || '').trim(),
        whisperModel: String(voiceConfig().get('customProviderWhisperModel', '') || '').trim(),
        chatModel: String(voiceConfig().get('customProviderChatModel', '') || '').trim(),
        hasKey: Boolean(customProviderMaskedKey),
        maskedKey: customProviderMaskedKey,
      },
      localStt: localStt ? localStt.snapshot(localModel) : null,
      groq: groqAccount.snapshot(),
    };
  };
  broadcastVoice = () => { for (const host of chatWindowManager.hosts) void host.panel.webview.postMessage({ type: 'voice', voice: voiceState() }); };
  const startHotkeyProbe = (view) => hotkeyDispatcher.armProbe({
    onHit: (hit) => void view?.webview.postMessage({ type: 'hotkeyProbeHit', ...hit }),
    onExpire: (id) => void view?.webview.postMessage({ type: 'hotkeyProbeEnded', id, expired: true }),
  });
  const stopHotkeyProbe = () => hotkeyDispatcher.stopProbe();
  // Live microphone loopback test for Settings > Voice: streams 16 kHz mono PCM chunks to the active Settings webview.
  const MIC_TEST_MAX_MS = 60_000;
  let micTestSession = null;
  let micTestSeq = 0;
  const stopMicTest = async ({ view = null, reason = 'stopped' } = {}) => {
    const active = micTestSession;
    if (view && active && active.view !== view) return;
    micTestSeq++;
    micTestSession = null;
    if (active?.timer) clearTimeout(active.timer);
    await voiceCapture.stopMonitor().catch(() => {});
    const targetView = active?.view || view;
    if (targetView) void targetView.webview.postMessage({ type: 'micTestState', state: 'idle', reason });
  };
  const startMicTest = async (view: any, { device }: { device?: string } = {}) => {
    if (!view) return;
    if (voiceCapture.isRecording()) {
      void view.webview.postMessage({ type: 'micTestState', state: 'error', error: 'Stop dictation before testing the microphone.' });
      return;
    }
    if (micTestSession) await stopMicTest({ reason: 'restarted' });
    const seq = ++micTestSeq;
    const session = { seq, view, timer: null };
    micTestSession = session;
    void view.webview.postMessage({ type: 'micTestState', state: 'starting' });
    try {
      const activeDevice = await voiceCapture.startMonitor({
        device,
        onChunk: ({ pcm, level, sampleRate }) => {
          if (micTestSession?.seq !== seq) return;
          void view.webview.postMessage({ type: 'micTestChunk', pcm: pcm.toString('base64'), level, sampleRate });
        },
        onError: (error) => {
          if (micTestSession?.seq !== seq) return;
          micTestSession = null;
          if (session.timer) clearTimeout(session.timer);
          void view.webview.postMessage({ type: 'micTestState', state: 'error', error: error?.message || 'Microphone test stopped unexpectedly.' });
        },
      });
      if (micTestSession?.seq !== seq || !activeDevice) return;
      session.timer = setTimeout(() => { void stopMicTest({ view, reason: 'timeout' }); }, MIC_TEST_MAX_MS);
      session.timer.unref?.();
      void view.webview.postMessage({ type: 'micTestState', state: 'running', device: activeDevice });
    } catch (error) {
      if (micTestSession?.seq !== seq) return;
      micTestSession = null;
      void view.webview.postMessage({ type: 'micTestState', state: 'error', error: error?.message || 'Could not start microphone test.' });
    }
  };
  context.subscriptions.push({ dispose: () => { void stopMicTest({ reason: 'disposed' }); } });
  const setupLinuxPortal = ({ preferredHotkey = '', configure = false } = {}) => {
    linuxPortal.start({ preferredHotkey: preferredHotkey || voiceConfig().get('voiceHotkey', ''), configure });
    broadcastVoice();
  };
  context.subscriptions.push({ dispose: () => linuxPortal.stop() });
  localStt = new LocalSttManager({ onChange: broadcastVoice });
  chatWindowManager.deps.localStt = localStt;
  groqAccount = new GroqAccount({
    secrets: context.secrets,
    store: { get: () => context.globalState.get('groqUsage', null), set: (usage) => void context.globalState.update('groqUsage', usage) },
    loadEnv: loadVoiceRouterEnv,
    onChange: () => { broadcastVoice(); routing.notifyChange(); },
  });
  routing.attachGroqAccount(groqAccount);
  void groqAccount.init().then(() => routing.notifyChange());
  voiceHotkey.start(voiceConfig().get('voiceHotkey', ''));
  const describeRecording = (recording) => `${recording.name} · ${Math.max(1, Math.round(recording.seconds / 60))} min · ${recording.status}`;
  async function recoverVoiceRecording(dir?: string) {
    if (voiceCapture.isRecording()) { void vscode.window.showWarningMessage('Stop the current dictation first.'); return; }
    if (!dir) {
      const recordings = voiceArchive.listRecordings(voiceDir).filter((recording) => recording.segments);
      if (!recordings.length) { void vscode.window.showInformationMessage('No voice recordings from the last 7 days.'); return; }
      const pick: any = await vscode.window.showQuickPick(recordings.map((recording) => ({ label: recording.name, description: `${Math.max(1, Math.round(recording.seconds / 60))} min · ${recording.status}`, detail: recording.needsAttention ? (recording.meta.cleanupFailed ? 'Retry transcript cleanup' : 'Retry transcription') : recording.status === 'empty' ? 'Retry the original audio without speech trimming' : 'Done; picking it puts the text in the chat again', recording })), { placeHolder: 'Which voice recording should go into the chat?' });
      if (!pick) return;
      dir = pick.recording.dir;
    }
    const host = chatWindowManager.getOrCreateActive();
    host.postMic({ state: 'processing' });
    if (voiceArchive.readMeta(dir).status === 'empty') {
      // A missed word can still be recovered from the original WAV. Only invalidate cached empty segments.
      voiceArchive.clearSilentSegments(dir);
      return host.dictateFromFolder(dir, null, { bypassTrim: true });
    }
    void host.dictateFromFolder(dir);
  }
  // A recording that never got its text (the IDE closed, the network was down) is offered once, 20 s after start.
  setTimeout(() => {
    const pending = voiceArchive.listRecordings(voiceDir).filter((recording) => recording.needsAttention && !recording.meta.noticed && !(voiceCapture.isRecording() && recording.dir === voiceCapture.dir));
    if (!pending.length) return;
    for (const recording of pending) voiceArchive.updateMeta(recording.dir, { noticed: true });
    const text = pending.length === 1 ? `A voice recording needs recovery (${describeRecording(pending[0])}). The audio is kept for 7 days.` : `${pending.length} voice recordings need recovery. The audio is kept for 7 days.`;
    void vscode.window.showInformationMessage(text, 'Recover newest', 'Open folder').then((choice) => {
      if (choice === 'Recover newest') void recoverVoiceRecording(pending[0].dir);
      else if (choice === 'Open folder') void vscode.commands.executeCommand('aiChatPanel.openVoiceRecordings');
    });
  }, 20000).unref?.();
  context.subscriptions.push(
    { dispose: () => { void voiceCapture.dispose(); } },
    { dispose: () => voiceHotkey.stop() },
    { dispose: () => { void disconnectLocalDaemon(); shutdownSharedCore(); } },
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('aiChatPanel.experimentalClankerd') || event.affectsConfiguration('aiChatPanel.experimentalRustCore')) syncLocalDaemon();
      if (event.affectsConfiguration('aiChatPanel.voiceHotkey')) voiceHotkey.start(voiceConfig().get('voiceHotkey', ''));
      if (event.affectsConfiguration('aiChatPanel.voiceMicDevice')) chooseMic();
      if (event.affectsConfiguration('aiChatPanel.reducedEffects')) {
        const enabled = reducedEffects();
        for (const host of chatWindowManager.hosts) void host.panel.webview.postMessage({ type: 'reducedEffects', enabled });
      }
      if (event.affectsConfiguration('aiChatPanel.statusWording')) {
        const mode = statusWording();
        for (const host of chatWindowManager.hosts) void host.panel.webview.postMessage({ type: 'statusWording', mode });
        void launcher?.sendFleet(false);
      }
      if (event.affectsConfiguration('aiChatPanel.openFailedToolCards')) for (const host of chatWindowManager.hosts) void host.panel.webview.postMessage({ type: 'toolPrefs', openFailed: openFailedToolCards() });
      if (event.affectsConfiguration('aiChatPanel.suggestActiveFile')) {
        for (const host of chatWindowManager.hosts) {
          host.postActiveEditorFile({ force: true });
          void host.settingsPane?.pushFleet();
        }
        void launcher?.pushFleet();
      }
      if (event.affectsConfiguration('aiChatPanel.systemPromptEnabled') || event.affectsConfiguration('aiChatPanel.systemPrompt')) {
        void launcher?.pushFleet();
        for (const host of chatWindowManager.hosts) void host.settingsPane?.pushFleet();
      }
      if (event.affectsConfiguration('aiChatPanel.detailLevel')) {
        const lvl = detailLevel();
        for (const host of chatWindowManager.hosts) void host.panel.webview.postMessage({ type: 'detailLevel', level: lvl });
        void launcher.sendFleet(false);
      }
      if (event.affectsConfiguration('aiChatPanel.mediaVolume')) {
        const vol = mediaVolume();
        for (const host of chatWindowManager.hosts) void host.panel.webview.postMessage({ type: 'mediaVolume', volume: vol });
        void launcher.sendFleet(false);
      }
      if (['voiceHotkey', 'voiceHotkeyMode', 'voiceSounds', 'voicePauseMedia', 'voiceMicDevice', 'voiceProvider', 'voiceGroqModel', 'voiceLocalModel', 'customProviderBaseUrl', 'customProviderWhisperModel', 'customProviderChatModel'].some((name) => event.affectsConfiguration(`aiChatPanel.${name}`))) {
        void syncCustomProviderEnv().then(() => broadcastVoice());
      }
      if (event.affectsConfiguration('aiChatPanel.localTextModel') || event.affectsConfiguration('aiChatPanel.groqTextModel')) {
        routing.notifyChange();
        broadcastVoice();
        launcher?.broadcastSkills();
      }
      if (event.affectsConfiguration('aiChatPanel.decisionBackend') || event.affectsConfiguration('aiChatPanel.localDecisionModel')) {
        if (event.affectsConfiguration('aiChatPanel.localDecisionModel') || getDecisionBackend() !== 'local') localDecision?.stop();
        broadcastLocalDecision();
        routing.notifyChange();
        launcher?.broadcastSkills();
      }
      if (event.affectsConfiguration('aiChatPanel.autoSkillMatch')) {
        launcher?.broadcastSkills();
      }
    }),
  );
  // Clanker's settings as one plain JSON file in the session folder: edits apply live, no restart.
  const broadcastSettingsFile = (result) => {
    const seen = new Set();
    for (const pane of [launcher, ...(chatWindowManager?.hosts || []).map((host) => host.settingsPane)]) {
      const webview = pane?.view?.webview;
      if (!webview || seen.has(webview)) continue;
      seen.add(webview);
      void webview.postMessage({ type: 'settingsFileResult', ...result });
    }
  };
  const settingsFile = createSettingsFile({
    dir: SESSION_DIR,
    schema: settingsSchemaFrom(context.extension.packageJSON),
    get: (key) => vscode.workspace.getConfiguration('aiChatPanel').get(key.slice('aiChatPanel.'.length)),
    set: (key, value) => Promise.resolve(vscode.workspace.getConfiguration('aiChatPanel').update(key.slice('aiChatPanel.'.length), value, vscode.ConfigurationTarget.Global)),
    onResult: broadcastSettingsFile,
    log: (message) => log.info('settings file', message),
  });
  settingsFile.start();
  settingsFileHint = `Clanker settings: ${settingsFile.file} holds Clanker Controller's settings as JSON ("aiChatPanel.*" keys; allowed values in ${path.join(SESSION_DIR, getSettingsFileMod().SCHEMA_FILE)}). When a user reports a problem that one of these settings fixes, edit the value there: it applies at once, no reload. A null value resets a key. permissionMode, verifyCommand, and allowedVscodeCommands can only be changed by the user.`;
  try {
    const previewLauncher = clankerPreview.publish();
    const previewWrapper = path.join(path.dirname(previewLauncher), clankerPreview.WRAPPER);
    previewToolHint = `Clanker 2D/3D preview: run \`"${previewWrapper}" render|sheet|inspect|validate <file>\` (or \`node "${previewLauncher}" ...\`) to screenshot or validate 3D CAD (STL/STEP/IGES/3MF/OBJ/GLB/PLY) and 2D drawings/PCBs (DXF/DWG/Gerber/Excellon/SVG). --mode studio|clay|xray|wireframe|hairline|cartoon, --view, --section, --explode, --crop-to-content, --out; \`--help\` lists every flag.`;
  } catch { /* the preview helper is optional */ }
  let settingsFileTimer;
  context.subscriptions.push(
    { dispose: () => { clearTimeout(settingsFileTimer); settingsFile.dispose(); } },
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('aiChatPanel')) return;
      clearTimeout(settingsFileTimer);
      settingsFileTimer = setTimeout(() => settingsFile.sync(), 150);
    }),
  );
  const skillWatchers = new Map();
  let skillWatchTimer = null;
  const syncSkillWatchers = ({ workspaceDir = '', pinnedFiles = [] } = {}) => {
    const wanted = new Set<string>(skillWatchDirs({ workspaceDir, bundledDir: path.join(context.extensionUri.fsPath, 'skills'), pinnedFiles }));
    for (const [dir, watcher] of skillWatchers) {
      if (!wanted.has(dir)) {
        try { watcher.close(); } catch { /* ignore */ }
        skillWatchers.delete(dir);
      }
    }
    for (const dir of wanted) {
      if (skillWatchers.has(dir)) continue;
      try {
        const watcher = fs.watch(dir, () => {
          clearTimeout(skillWatchTimer);
          skillWatchTimer = setTimeout(() => launcher?.broadcastSkills(), 300);
        });
        watcher.on('error', () => {
          try { watcher.close(); } catch { /* ignore */ }
          skillWatchers.delete(dir);
        });
        skillWatchers.set(dir, watcher);
      } catch { /* ignore unsupported fs.watch */ }
    }
  };
  context.subscriptions.push({
    dispose: () => {
      clearTimeout(skillWatchTimer);
      for (const watcher of skillWatchers.values()) { try { watcher.close(); } catch { /* ignore */ } }
      skillWatchers.clear();
    },
  });
  const launcherDeps = {
    settingsFile, groqAccount, saveCustomProvider, clearCustomProviderKey, resetCredits, broadcastResets, localStt, localDecision, getVoice: voiceState, checkHotkeyConflicts, startHotkeyProbe, stopHotkeyProbe, setupLinuxPortal, listMicDevices: () => voiceCapture.probe(), startMicTest, stopMicTest, routing, cloudWarmup,
    cliHub, cliAccounts, geminiAccounts, geminiApiKeys, knowledge, providerAccounts, chatStore, projects, chatWindowManager, schedulerQueue, getModels, getPermissionMode, watchdog, notifySchedulerQueue, renameChat,
    getServices, getSessionWarmup: () => sessionWarmup.snapshot(), configureTelegram, disconnectTelegram, startTunnel: () => tunnel.start(), stopTunnel: () => tunnel.stop(), remoteGateway,
    getTelegramBridge: () => telegram, sessionManager, getCostMeter: () => costMeter, authGate,
    skillPrefsStore: { get: () => context.globalState.get('skillPrefs', {}), set: (value) => void context.globalState.update('skillPrefs', value) },
    skillPinMetaStore: { get: () => context.globalState.get('skillPinMeta', {}), set: (value) => void context.globalState.update('skillPinMeta', value) },
    syncSkillWatchers,
    queueHeightStore: { get: () => context.globalState.get('queueHeight', null), set: (value) => void context.globalState.update('queueHeight', value) },
    composerLayoutStore: { get: () => context.globalState.get('composerLayout', null), set: (value) => void context.globalState.update('composerLayout', value) },
  };
  launcher = new LauncherViewProvider(context.extensionUri, launcherDeps);
  chatWindowManager.launcherDeps = launcherDeps; // the chat windows' Chat Settings popup runs on the same handlers
  setImmediate(() => launcher.postSkills());
  context.subscriptions.push(vscode.window.registerUriHandler({
    handleUri(uri) {
      if (uri.path !== '/skills/import') return;
      const input = require('./lib/skill-import.ts').readSharedSkill(uri);
      if (!input) { void vscode.window.showWarningMessage('This Clanker skill link does not point to a pinned GitHub SKILL.md.'); return; }
      const host = chatWindowManager.getOrCreateActive();
      host.panel.reveal(undefined, false);
      if (host.webviewReady) void host.panel.webview.postMessage({ type: 'openSharedSkill', input });
      else host.pendingSharedSkill = input;
    },
  }));
  // Refresh project and dictionary settings across IDE windows.
  try {
    let refreshTimer;
    const watcher = fs.watch(SESSION_DIR, (_event, name) => {
      if (name !== 'projects.json' && name !== 'voice-dictionary.json') return;
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => (name === 'projects.json' ? launcher.refreshProjects() : launcher.refreshVoiceDictionary()), 250);
    });
    context.subscriptions.push({ dispose: () => { clearTimeout(refreshTimer); watcher.close(); } });
  } catch { /* no watcher: a reload shows an icon that was set outside Settings */ }
  // Passive project dictionary auto-scan: initial scan on startup (or toggle-on/project switch), then occasional refresh.
  const runAutoVoiceScan = async ({ priorityId = '' } = {}) => {
    if (!voiceAutoScanEnabled() || voiceScanActive) return;
    const paths = voicePaths();
    const due = voiceDictionary.projectsNeedingScan(paths, projects.list(), { priorityId });
    if (!due.length) return;
    voiceScanActive = true;
    try {
      await scanProjects(due, { paths });
      launcher.refreshVoiceDictionary();
    } catch (error) {
      log.debug('voice-scan', 'Background dictionary scan failed:', error);
    } finally {
      voiceScanActive = false;
    }
  };
  let autoScanDelayTimer = null;
  triggerAutoVoiceScan = (opts = {}) => {
    clearTimeout(autoScanDelayTimer);
    autoScanDelayTimer = setTimeout(() => void runAutoVoiceScan(opts), 1500);
    autoScanDelayTimer.unref?.();
  };
  const startupScanTimer = setTimeout(() => void runAutoVoiceScan({ priorityId: chatWindowManager.activeHost?.chat?.projectId || '' }), 8000);
  startupScanTimer.unref?.();
  const periodicScanTimer = setInterval(() => void runAutoVoiceScan({ priorityId: chatWindowManager.activeHost?.chat?.projectId || '' }), VOICE_AUTO_SCAN_CHECK_MS);
  periodicScanTimer.unref?.();
  context.subscriptions.push({ dispose: () => { clearTimeout(autoScanDelayTimer); clearTimeout(startupScanTimer); clearInterval(periodicScanTimer); triggerAutoVoiceScan = () => {}; } });
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('aiChatPanel.mainView', launcher));
  context.subscriptions.push(vscode.commands.registerCommand('aiChatPanel.connectCompare', async () => {
    const host = chatWindowManager.getOrCreateActive();
    const run = host.run;
    const code = await vscode.window.showInputBox({ title: 'Connect this chat to local Atlas Compare', prompt: 'Paste the code from your local Atlas tab. It can operate this composer and display new replies and tool activity until disconnected.', ignoreFocusOut: true });
    if (!code || host.run !== run || host.panelDisposed) return;
    host.atlas?.close();
    try {
      const channel = connectCompare(code.trim(), feature => {
        if (host.atlas !== channel || host.run !== run || host.panelDisposed) return;
        if (feature !== 'connected') host.panel.reveal(undefined, false);
        host.panel.webview.postMessage({ type: 'atlasComposer', feature });
      }, error => {
        if (host.atlas === channel) {
          host.atlas = null;
          if (!host.panelDisposed) host.panel.webview.postMessage({ type: 'atlasComposer', feature: 'disconnected' });
        }
        if (error) vscode.window.showWarningMessage(error);
      });
      host.atlas = channel;
    } catch (error) { vscode.window.showWarningMessage(error.message); }
  }));
  context.subscriptions.push(
    vscode.commands.registerCommand('aiChatPanel.shareChat', () => chatWindowManager.getOrCreateActive().handleChatShare({ action: 'list' })),
    vscode.commands.registerCommand('aiChatPanel.importChatShare', () => chatWindowManager.getOrCreateActive().handleChatShare({ action: 'import' })),
    vscode.commands.registerCommand('aiChatPanel.runRoutine', () => void chatWindowManager.getOrCreateActive().pickAndRunRoutine()),
  );
  context.subscriptions.push(vscode.commands.registerCommand('aiChatPanel.investigationsManage', () => launcher.showInChat('openLoops')));
  // The chat itself lives in the secondary sidebar. Kept alive while hidden so a streaming reply survives a toggle.
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('aiChatPanel.chatView', { resolveWebviewView: (view) => chatWindowManager.attachSidebar(view) }, { webviewOptions: { retainContextWhenHidden: true } }));
  const openChatOnStartup = () => vscode.workspace.getConfiguration('aiChatPanel').get<boolean>('openChatOnStartup', false) === true;
  if (openChatOnStartup()) {
    const showSidebarChat = () => { if (openChatOnStartup()) void vscode.commands.executeCommand('aiChatPanel.chatView.focus'); };
    showSidebarChat();
    const sidebarRetry = setTimeout(showSidebarChat, 4000); // Antigravity can restore its own panel after activation.
    context.subscriptions.push({ dispose: () => clearTimeout(sidebarRetry) });
  }

  // Track the latest completed shell command per terminal (VS Code Shell Integration API, when available)
  // so "Send to Clanker Controller" can attach command + exit code alongside any selected output.
  const lastTerminalExecs = new WeakMap();
  const windowApi = vscode.window as AnyRecord;
  if (typeof windowApi.onDidEndTerminalShellExecution === 'function') {
    context.subscriptions.push(
      windowApi.onDidEndTerminalShellExecution((event) => {
        if (!event?.terminal) return;
        const commandLine = String(event.execution?.commandLine?.value || '').trim();
        lastTerminalExecs.set(event.terminal, {
          commandLine,
          exitCode: typeof event.exitCode === 'number' ? event.exitCode : null,
          at: Date.now(),
        });
      }),
    );
  }

  const switchAccountFor = async (agent) => {
    const manager = providerAccounts[agent];
    if (!manager) return;
    const title = providers.get(agent)?.accountName || agent;
    const { active, accounts } = manager.snapshot();
    const rename = { label: '$(edit) Rename active account…', op: 'rename', id: active };
    const add = { label: '$(add) Add account…', op: 'add' };
    const picked = await vscode.window.showQuickPick(
      [...accounts.map((a) => ({ label: a.label, description: a.id === active ? 'active' : '', op: 'use', id: a.id })), rename, add],
      { title: `${title} account`, placeHolder: `Switch the ${title} account Clanker uses` },
    );
    if (!picked) return;
    const label = picked.op === 'add' ? await vscode.window.showInputBox({ prompt: 'Name for the new account (you sign in next)', placeHolder: 'Work' })
      : picked.op === 'rename' ? await vscode.window.showInputBox({ prompt: 'New name for this account', value: manager.labelOf(active) }) : undefined;
    if (picked.op !== 'use' && label === undefined) return;
    await manager.act({ op: picked.op, id: picked.id, label });
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('aiChatPanel.open', () => {
      void vscode.commands.executeCommand('workbench.view.extension.aiChatPanel');
    }),
    // The palette command keeps its name: an extra chat in its own editor window, beside the sidebar chat.
    // Dictate without reaching for the button: bind a key to this in Keyboard Shortcuts. It ends by itself after a pause.
    vscode.workspace.registerTextDocumentContentProvider(turnDiff.SCHEME, {
      provideTextDocumentContent(uri) {
        if (uri.authority === 'empty') return '';
        const query = turnDiff.parseSnapshotQuery(uri.query);
        return query ? turnDiff.snapshotText(query.root, query.snapshot, query.file) : '';
      },
    }),
    vscode.commands.registerCommand('aiChatPanel.toggleMic', () => void chatWindowManager.getOrCreateActive().handleMicToggle()),
    // Voice recordings are kept 7 days. If a long dictation broke, this transcribes whatever is missing and puts the text in the chat.
    vscode.commands.registerCommand('aiChatPanel.installVoiceSpeechDetection', async () => {
      const result: AnyRecord = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: 'Installing local speech detection',
      }, () => localStt.install(undefined, { vadOnly: true }));
      if (result.ok) void vscode.window.showInformationMessage('Local speech detection is ready for dictation.');
      else void vscode.window.showErrorMessage(result.error);
    }),
    vscode.commands.registerCommand('aiChatPanel.recoverVoiceRecording', () => recoverVoiceRecording()),
    // SCHED-01: opt-in timer that runs due scheduled prompts while the editor is closed. Nothing is installed without this menu.
    vscode.commands.registerCommand('aiChatPanel.headlessRunner', async () => {
      publishRunnerSettings();
      const on = runnerService.installed();
      const pick = await vscode.window.showQuickPick([
        { label: on ? 'Update the timer' : 'Set up the timer', detail: `Checks every ${runnerService.EVERY_MINUTES} minutes for scheduled prompts that are due and runs them while the editor is closed. It does nothing while an editor is open.`, id: 'install' },
        { label: 'Remove the timer', detail: 'Scheduled prompts run only while the editor is open.', id: 'remove' },
      ], { title: 'Run scheduled prompts with the editor closed', placeHolder: on ? 'The timer is set up' : 'The timer is not set up' });
      if (!pick) return;
      const result = pick.id === 'install' ? runnerService.install({ launcher: path.join(process.env.CLANKER_HOME || path.join(os.homedir(), '.clanker'), runDueCli.LAUNCHER) }) : runnerService.remove();
      void (result.ok ? vscode.window.showInformationMessage(result.message) : vscode.window.showWarningMessage(result.message));
    }),
    // The in-editor dictation key (F9 when built-in shortcuts are enabled, rebindable in Keyboard Shortcuts): works on every platform, including Wayland, where no global hotkey can be grabbed.
    vscode.commands.registerCommand('aiChatPanel.dictateToggle', () => {
      hotkeyDispatcher.dispatch('editor', 'down', { supportsHold: false });
    }),
    vscode.commands.registerCommand('aiChatPanel.openVoiceRecordings', () => { fs.mkdirSync(voiceDir, { recursive: true }); return vscode.env.openExternal(vscode.Uri.file(voiceDir)); }),
    vscode.commands.registerCommand('aiChatPanel.chooseProject', () => chatWindowManager.getOrCreateActive().chooseProject()),
    vscode.commands.registerCommand('aiChatPanel.switchGeminiAccount', async () => switchAccountFor('gemini')),
    vscode.commands.registerCommand('aiChatPanel.switchProviderAccount', async () => {
      const picked = await vscode.window.showQuickPick(
        Object.keys(providerAccounts).map((agent) => ({
          label: providers.get(agent)?.accountName || agent,
          description: providerAccounts[agent].labelOf(),
          agent,
        })),
        { title: 'Switch provider account', placeHolder: 'Choose a provider that supports multiple accounts' },
      );
      if (picked) await switchAccountFor(picked.agent);
    }),
    vscode.commands.registerCommand('aiChatPanel.manageProjects', () => chatWindowManager.getOrCreateActive().manageProjects()),
    vscode.commands.registerCommand('aiChatPanel.syncWorkspaceProjects', () => {
      workspaceSync.importWorkspaceFolders();
      const result = workspaceSync.syncToWorkspace({ force: true });
      for (const host of chatWindowManager.hosts) host.postProject();
      if (result.ok === false) vscode.window.showWarningMessage('Clanker Controller: VS Code could not update workspace folders.');
      else vscode.window.showInformationMessage(result.changed ? 'Clanker Controller: Synced projects with VS Code Explorer.' : 'Clanker Controller: Projects are already in sync with VS Code Explorer.');
    }),
    vscode.commands.registerCommand('aiChatPanel.listProjects', () => projects.list()),
    vscode.commands.registerCommand('aiChatPanel.newChatWindow', () => {
      chatWindowManager.open(undefined, { detached: true });
    }),
    vscode.commands.registerCommand('aiChatPanel.compactContext', () => {
      chatWindowManager.getOrCreateActive().triggerManualCompact('');
    }),
    // Explorer right-click: the selection lands as @-mentions in the focused chat window.
    vscode.commands.registerCommand('aiChatPanel.addToChat', (uri, uris) => {
      const picked = Array.isArray(uris) && uris.length ? uris : uri ? [uri] : [];
      const urisStrings = picked.map((item) => {
        const u = item?.resourceUri || item;
        return u && typeof u.toString === 'function' ? u.toString() : '';
      }).filter((u) => /^file:/i.test(u));
      if (urisStrings.length) void chatWindowManager.getOrCreateActive().dropIdeUris({ uris: urisStrings });
      else void chatWindowManager.getOrCreateActive().postMentions(picked);
    }),
    // Wave 1 native VS Code editor hooks: editor selection, diagnostic Quick Fix, terminal selection, and Git diff.
    vscode.commands.registerCommand('aiChatPanel.addSelectionToChat', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const host = chatWindowManager.getOrCreateActive();
      const quote = editorHooks.formatSelectionQuote(editor, host.deps.workspaceDir);
      if (!quote) {
        if (editor.document.uri?.scheme === 'file') host.postMentions([editor.document.uri]);
        return;
      }
      host.postReplyQuote(quote);
    }),
    vscode.commands.registerCommand('aiChatPanel.commentDiffLines', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const doc = editor.document;
      const sel = editor.selection;
      const startLine = sel.start.line;
      const endLine = sel.isEmpty ? sel.active.line : (sel.end.character === 0 && sel.end.line > startLine ? sel.end.line - 1 : sel.end.line);
      const isOld = doc.uri.scheme === turnDiff.SCHEME || doc.uri.scheme === 'git';
      const parsedSnap = doc.uri.scheme === turnDiff.SCHEME ? turnDiff.parseSnapshotQuery(doc.uri.query) : null;
      const host = chatWindowManager.getOrCreateActive();
      const relPath = parsedSnap
        ? path.relative(host.deps.workspaceDir || parsedSnap.root, path.join(parsedSnap.root, parsedSnap.file)).split(path.sep).join('/')
        : path.relative(host.deps.workspaceDir || '', doc.uri.fsPath || doc.uri.path).split(path.sep).join('/') || path.basename(doc.uri.path);
      const prefix = isOld ? '-' : '+';
      const lines = [];
      for (let ln = startLine; ln <= endLine; ln++) lines.push(`${prefix}${doc.lineAt(ln).text}`);
      const span = startLine === endLine ? `L${startLine + 1}` : `L${startLine + 1}\u2013${endLine + 1}`;
      const note = await vscode.window.showInputBox({
        prompt: `Review comment for ${relPath}:${span}${isOld ? ' (before)' : ''}`,
        placeHolder: 'What should Clanker change here?',
      });
      if (note === undefined) return;
      const built = turnDiff.formatDiffReviewComment({
        path: relPath,
        lines,
        oldStart: isOld ? startLine + 1 : null,
        oldEnd: isOld ? endLine + 1 : null,
        newStart: isOld ? null : startLine + 1,
        newEnd: isOld ? null : endLine + 1,
        side: isOld ? 'old' : 'new',
        note,
      });
      host.postReplyQuote({ text: built.text, source: built.source, kind: 'diff-review', path: built.path });
    }),
    vscode.commands.registerCommand('aiChatPanel.fixDiagnostic', async (uri, range, diagnostics) => {
      try {
        const doc = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
        if (!doc) return;
        const list = Array.isArray(diagnostics) && diagnostics.length
          ? diagnostics
          : vscode.languages.getDiagnostics(doc.uri).filter((d) => !range || d.range.intersection(range));
        const host = chatWindowManager.getOrCreateActive();
        const quote = editorHooks.formatDiagnosticQuote(doc, range, list, host.deps.workspaceDir);
        if (quote) host.postReplyQuote(quote);
      } catch (error) {
        vscode.window.showWarningMessage(`Clanker Controller: could not read diagnostic (${error.message}).`);
      }
    }),
    vscode.commands.registerCommand('aiChatPanel.sendTerminalToChat', async () => {
      const terminal = vscode.window.activeTerminal;
      const lastExec = terminal ? lastTerminalExecs.get(terminal) : null;
      let selected = '';
      try {
        const prevClip = await vscode.env.clipboard.readText();
        const sentinel = `__clanker_term_${Date.now()}_${Math.random()}__`;
        await vscode.env.clipboard.writeText(sentinel);
        try {
          await vscode.commands.executeCommand('workbench.action.terminal.copySelection');
          const copied = await vscode.env.clipboard.readText();
          if (copied && copied !== sentinel) selected = copied;
        } finally {
          await vscode.env.clipboard.writeText(prevClip);
        }
      } catch { /* fall back to last shell execution metadata */ }
      const quote = editorHooks.formatTerminalQuote(selected, lastExec);
      if (!quote) {
        vscode.window.showInformationMessage('Clanker Controller: select output in the terminal first (or run a command with shell integration).');
        return;
      }
      chatWindowManager.getOrCreateActive().postReplyQuote(quote);
    }),
    vscode.commands.registerCommand('aiChatPanel.reviewGitDiff', async (resourceState) => {
      const host = chatWindowManager.getOrCreateActive();
      const targetUri = resourceState?.resourceUri || (resourceState?.scheme === 'file' ? resourceState : null);
      const cwd = targetUri?.fsPath
        ? (vscode.workspace.getWorkspaceFolder(targetUri)?.uri.fsPath || host.deps.workspaceDir || path.dirname(targetUri.fsPath))
        : (host.deps.workspaceDir || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '');
      const { diff, label } = await editorHooks.readGitDiff(cwd, targetUri?.fsPath || '');
      const quote = editorHooks.formatGitDiffQuote(diff, label);
      if (!quote) {
        vscode.window.showInformationMessage('Clanker Controller: no Git diff found for that target.');
        return;
      }
      host.postReplyQuote(quote);
    }),
    vscode.languages.registerCodeActionsProvider(
      [{ scheme: 'file' }, { scheme: 'untitled' }],
      editorHooks.createCodeActionProvider(vscode),
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] },
    ),
    vscode.commands.registerCommand('aiChatPanel.configureTelegram', () => configureTelegram()),
    vscode.commands.registerCommand('aiChatPanel.startTunnel', async () => {
      try { await tunnel.start(); }
      catch (error) { vscode.window.showErrorMessage(`Clanker Controller:unable to start Cloudflare Tunnel (${error.message}).`); }
    }),
    vscode.commands.registerCommand('aiChatPanel.stopTunnel', () => tunnel.stop()),
    // The AI bridge (docs/ai-bridge-interface.md): the commands another extension calls to hand Clanker work,
    // without Clanker knowing who calls. `bridge.info` is how a caller finds out it is there and what it can do.
    vscode.commands.registerCommand('aiChatPanel.bridge.info', () => ({ apiVersion: BRIDGE_API_VERSION, name: 'Clanker Controller', capabilities: BRIDGE_CAPABILITIES })),
    vscode.commands.registerCommand('aiChatPanel.favoriteModels', async () => {
      await cliHub.ready;
      return getModelCatalog().map(({ id, label, agent }) => ({ id, label, agent }));
    }),
    // injectPrompt targets the active floating chat window (or opens a new one on the right) instead of ever
    // touching the left Activity Bar, so a caller never displaces the File Explorer.
    vscode.commands.registerCommand('aiChatPanel.injectPrompt', (payload) => {
      const { targetModel, prompt, submit, projectId } = payload || {};
      const target = injectTarget(targetModel);
      if (!target) {
        vscode.window.showWarningMessage(`Clanker Controller:unknown target model "${targetModel}".`);
        return;
      }
      let host;
      if (projectId) {
        try { projects.context(projectId); } catch (error) { vscode.window.showWarningMessage(error.message); return; }
        const recent = chatWindowManager.listChats().find(chat => chat.projectId === projectId);
        host = chatWindowManager.open(recent?.id || null, { projectId });
      } else host = chatWindowManager.getOrCreateActive();
      host.revealAndInject(target.agentId, prompt, submit !== false, target.modelId);
    }),
    // The routing mode (manual / auto), for a caller with its own model picker. With a mode it sets it first.
    vscode.commands.registerCommand('aiChatPanel.routingMode', (payload) => payload?.mode ? routing.setMode(payload.mode) : routing.mode()),
    // A one-shot answer that comes back to the caller (no chat is created), for a status the caller shows itself.
    vscode.commands.registerCommand('aiChatPanel.summarize', (payload) => require('./lib/summarize.ts').summarizeText(payload?.instruction, payload?.text)),
    vscode.commands.registerCommand('aiChatPanel.routePrompt', (payload) => chatWindowManager.routePrompt(payload?.prompt, { newChat: payload?.newChat === true, attachments: payload?.attachments || [], ...(payload?.targetModel ? { targetModel: payload.targetModel } : {}), ...(payload?.projectRoot ? { projectRoot: payload.projectRoot } : {}), ...(payload?.projectId ? { projectId: payload.projectId } : {}) })),
  );

  // P12-D: Supervised Fresh-Session Chaining. Called with
  // { targetModel, handoffSummary: { decisions, modifiedExports, invariants }, batchPrompt }
  // once a batch has passed its own automated verification -- writes the
  // micro-handoff artifact, then requires an explicit modal confirmation
  // before ever touching the terminal (see pty-session.js's own comment on
  // why no automatic idle-prompt detection is possible here). This still
  // targets the real PTY terminal (not a chat window) -- it is specifically
  // about resetting that raw session, per P12-D.
  context.subscriptions.push(
    vscode.commands.registerCommand('aiChatPanel.runNextBatchInCleanSession', async (payload) => {
      const { targetModel, handoffSummary, batchPrompt } = payload || {};
      const session = sessionManager.get(targetModel);
      if (!session) {
        vscode.window.showWarningMessage(`Clanker Controller:unknown target model "${targetModel}".`);
        return;
      }
      if (!batchPrompt) {
        vscode.window.showWarningMessage('Clanker Controller:runNextBatchInCleanSession requires a batchPrompt.');
        return;
      }
      // Guards the one real race available here: a duplicate invocation
      // (e.g. a double-click) firing a second confirmation/reset for the
      // same agent while the first is still awaiting the user's answer.
      if (pendingResets.has(targetModel)) return;
      pendingResets.add(targetModel);
      try {
        const summary = writeMicroHandoff(path.join(SESSION_DIR, 'handoff.json'), handoffSummary);
        const CONFIRM_LABEL = '🚀 Run Next Batch in Clean Session';
        const choice = await vscode.window.showWarningMessage(
          `Batch verified for ${session.label}. Clear its terminal and start the next batch in a clean session? Only confirm once ${session.label} is genuinely idle -- this extension has no way to detect that automatically.`,
          { modal: true },
          CONFIRM_LABEL,
        );
        if (choice !== CONFIRM_LABEL) return;
        session.runNextBatchInCleanSession(formatMicroHandoffPrompt(summary), batchPrompt);
        session.focus();
      } finally {
        pendingResets.delete(targetModel);
      }
    }),
  );

  for (const agent of AGENTS) {
    const commandId = `aiChatPanel.focus${agent.id[0].toUpperCase()}${agent.id.slice(1)}`;
    context.subscriptions.push(
      vscode.commands.registerCommand(commandId, () => {
        sessionManager.get(agent.id).focus();
      }),
    );
  }

  let chatManagerDisposed = false;
  const disposeChatManager = () => {
    if (chatManagerDisposed) return;
    chatManagerDisposed = true;
    taskbarBridge.dispose();
    activityStatus.hide();
    chatWindowManager.dispose();
  };
  stopChatStorage = () => { disposeChatManager(); return recovery.flush(); };
  context.subscriptions.push({ dispose: () => sessionManager.dispose() }, { dispose: disposeChatManager }, { dispose: () => watchdog.stop() }, { dispose: () => { void telegram?.stop(); } }, tunnel, tunnelStatus);
  // Bring VS Code's Explorer into sync with all folder-backed Clanker projects once activation finishes.
  workspaceSync.syncToWorkspace();
  if (isDaemonModeEnabled()) {
    const bootProbe = (async () => {
      const capMs = 1500;
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          daemonStartPromise.catch(() => null),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, capMs);
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      const daemonClient = await chatWindowManager.connectDaemonServiceClient({ timeoutMs: 1200 }).catch(() => null);
      const routines = chatWindowManager.ensureRoutines();
      if (routines) {
        if (daemonClient) routines.setClankerdClient(daemonClient);
        await routines.reconcileWithDaemon(daemonClient).catch((error) => {
          log.warn('clankerd', `Routine daemon reconciliation failed: ${error?.message || error}`);
        });
      }
      chatWindowManager.daemonRoutinesReconciled = true;
      const snap = await Promise.resolve(listAllActiveSessions({ timeoutMs: 1200 })).catch(() => ({
        sessions: new Map(),
        drainingActiveCount: 0,
        drainingDaemons: [],
        primaryLive: false,
      }));
      applyDrainingCount(Number(snap?.drainingActiveCount) || 0);
      return snap;
    })();
    chatWindowManager.daemonDiscoveryPromise = bootProbe;
    void bootProbe.then((snap) => {
      if (chatManagerDisposed) return;
      chatWindowManager.recoverCrashedChats(snap?.sessions instanceof Map ? snap.sessions : new Map());
    });
  } else {
    chatWindowManager.recoverCrashedChats();
  }
}

/**
 * The log (lib/log.js) goes to a "Clanker Controller" output channel as well as the Logs popup. Every error or warning
 * this extension shows as a notification is logged too, with the stack of the code that raised it.
 */
function installLog(context: import('vscode').ExtensionContext, manager: () => ChatWindowManager | null) {
  try {
    const channel = vscode.window.createOutputChannel('Clanker Controller', { log: true });
    log.attachChannel(channel);
    context.subscriptions.push(channel, { dispose: () => log.attachChannel(null) });
  } catch (error) { console.warn('[clanker] No log output channel:', error.message); }
  for (const [name, level] of [['showErrorMessage', 'error'], ['showWarningMessage', 'warn']]) {
    const original = vscode.window[name];
    if (typeof original !== 'function') continue;
    try {
      vscode.window[name] = function (message, ...rest) {
        const raisedAt = new Error('raised').stack?.split('\n').slice(2, 8).join('\n') || '';
        log.add({ level, source: 'notification', message: typeof message === 'string' ? message : String(message), stack: raisedAt });
        return original.call(this, message, ...rest);
      };
    } catch { /* a frozen API object: notifications stay unlogged */ }
  }
  context.subscriptions.push(
    vscode.commands.registerCommand('aiChatPanel.showLogs', () => {
      const host = manager()?.getOrCreateActive();
      if (!host) { log.channel()?.show(true); return; }
      host.panel.reveal?.(undefined, false);
      void host.panel.webview.postMessage({ type: 'openLogs' });
    }),
    vscode.commands.registerCommand('aiChatPanel.sendFeedback', (kind) => {
      const host = manager()?.getOrCreateActive();
      if (!host) return;
      host.panel.reveal?.(undefined, false);
      void host.panel.webview.postMessage({ type: 'openFeedback', kind: kind === 'feature' ? 'feature' : 'bug' });
    }),
    vscode.commands.registerCommand('aiChatPanel.showLogOutput', () => log.channel()?.show(true)),
  );
  const unsubscribe = log.onEntry(entry => {
    for (const host of manager()?.hosts || []) {
      if (host.logsOpen) void host.panel.webview.postMessage(entry ? { type: 'logEntry', entry } : { type: 'logCleared' });
    }
  });
  context.subscriptions.push({ dispose: unsubscribe });
  log.info('extension', `Clanker Controller activated (${vscode.env.appName} ${vscode.version}, ${process.platform})`);
}

function deactivate() {
  stopOwnHub();
  const storageDone = Promise.resolve(stopChatStorage?.());
  const detachDone = Promise.resolve(disconnectLocalDaemon());
  shutdownSharedCore();
  return Promise.allSettled([
    detachDone,
    storageDone,
  ]);
}

ChatRun.STAGE_NOTICE_MS = 400; // a start that waits longer than this tells the page what for (ChatRun.gate)

module.exports = { activate, deactivate, agentList, injectTarget, opusTerminalCommand, ChatRun, ChatWindowHost, ChatWindowManager, LauncherViewProvider, SchedulerWatchdog, TunnelManager, quotaAvailable, cleanAttachmentName, setStreamEngineForTests };
