'use strict';

// SCHED-01: runs scheduled turns that come due while the editor is closed (a prompt waiting for a quota reset at 2 a.m.).
// It reads the same disk-backed queue and chat store as the editor, runs each due turn through the same stream engine in the
// chat's own project folder, and writes the reply into the chat so it is there when the editor reopens.
//
// Never runs beside an editor: lib/runner-lock.js makes the editor and the runner take turns. No vscode is loaded here.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { StreamEngine } = require('./stream-engine.ts');
const { SchedulerQueue, isDue, ownedHere, resetObserved, firstPrompt } = require('./scheduler-queue.ts');
const { ChatStore, scheduledChatHeld } = require('./chat-store.ts');
const { ChatRecovery, recoveryDirectory } = require('./chat-recovery.ts');
const { ProjectRegistry } = require('./projects.ts');
const { RunnerLock } = require('./runner-lock.ts');
const { observeRunEvent, recordDispatch, scheduledTiming, recordProviderNotice, recordRunStart, recordScheduledTelemetry, recordToolStart, recordToolEnd, recordThought, finishThought, quotaAvailable } = require('./turn-record.ts');
const { modelOption, taskModel, quotaFor, defaultModel, setModelCatalog, setFavoriteModels, setEnabledAgents } = require('./model-catalog.ts');
const providers = require('./providers/index.ts');
const { promptFor, permissionFor, resolveSystemPrompt, appendInstructions } = require('../webview-src/scripts/model-prompts.ts');
const { resolveAttachedSkillNotes } = require('./skills-catalog.ts');
const { KnowledgeStore } = require('./knowledge.ts');
const { checkHooks } = require('./lifecycle-hooks.ts');
const { TurnGuard } = require('./command-guard.ts');
const { checkRepoTrust } = require('./repo-trust.ts');
const { accessFailure } = require('./provider-access.ts');
const { providerBriefing } = require('./chat-handoff.ts');
const { route, favoriteAgents } = require('./auto-router.ts');
const { extensionRoot } = require('./paths.ts');
const { wentOn } = require('./chat-sync.ts');

const homeDir = () => process.env.CLANKER_HOME || path.join(os.homedir(), '.clanker');
/** Where the editor leaves what the runner cannot read from VS Code's settings: the session folder, models, prompts. */
const settingsFile = () => path.join(homeDir(), 'runner.json');

/** The editor calls this whenever the facts change (activation, settings). Atomic, and a no-op when nothing changed. */
function publishSettings(settings) {
  const file = settingsFile();
  const next = JSON.stringify({ version: 1, ...settings });
  try { if (fs.readFileSync(file, 'utf8') === next) return false; } catch { /* first write */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, next);
  fs.renameSync(temporary, file);
  return true;
}

function readSettings() {
  try {
    const settings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    return settings?.version === 1 && typeof settings.sessionDir === 'string' ? settings : null;
  } catch { return null; }
}

/** One turn: starts the engine, mirrors its events into the chat, and resolves with how it ended. */
function runTurn({ engine, start, chat, reply, chatStore, signal, lock, guard = null }: Record<string, any>) {
  return new Promise((resolve) => {
    let failed = '';
    let output = '';
    let activeThought = null;
    const done = (result) => {
      activeThought = finishThought(chat, activeThought, { interrupted: Boolean(result?.interrupted) });
      engine.off('event', onEvent); signal?.removeEventListener?.('abort', onAbort); resolve(result);
    };
    const onAbort = () => engine.cancel();
    const onEvent = (event) => {
      if (lock && !lock.owns()) return done({ ownershipLost: true });
      observeRunEvent(reply, event);
      // Nobody is here to answer a card, so a refused command ends the turn like one that started anyway.
      const broken = failed ? null : guard?.check(event.type === 'subagent_event' && event.event ? { agent: event.agent, ...event.event } : event);
      if (broken) {
        failed = `${broken.reason} ${broken.subject.slice(0, 200)}`;
        engine.cancel();
      }
      if (event.type === 'thought') {
        activeThought = recordThought(chat, activeThought, event, { reply });
        chatStore.checkpoint(chat);
      } else if (event.type === 'tool_start') {
        if (!event.update) activeThought = finishThought(chat, activeThought);
        recordToolStart(chat, reply, event);
        chatStore.save(chat);
      } else if (event.type === 'provider_notice') {
        if (recordProviderNotice(chat, event, reply)) chatStore.checkpoint(chat);
      } else if (event.type === 'tool_end') {
        recordToolEnd(chat, event);
        chatStore.save(chat);
      } else if (event.type === 'session' && event.sessionId && event.agent === start.agent) {
        chat.sessions = { ...chat.sessions, [event.agent]: { ...chat.sessions?.[event.agent], id: event.sessionId } };
      } else if (event.type === 'delta') {
        if (String(event.text || '')) activeThought = finishThought(chat, activeThought);
        const text = String(event.text || '');
        output = (output + text).slice(0, 800);
        reply.text += text;
        chatStore.checkpoint(chat);
        if (/^Unable to start\b/i.test(text)) failed = text;
      } else if (event.type === 'binary_missing') failed = `Agent binary not found: "${event.agent}"`;
      else if (event.type === 'upstream_error') failed = `Upstream unavailable (${event.agent}): ${event.detail}`;
      else if (event.type === 'approval_required' || event.type === 'question_required') {
        activeThought = finishThought(chat, activeThought);
        // Nobody is here to answer. Say so in the chat instead of hanging until a timeout.
        failed ||= 'The agent asked for approval or an answer, and no one is at the editor. Run this prompt from the editor, or allow what it needs.';
        engine.cancel();
      } else if (event.type === 'turn_complete') {
        activeThought = finishThought(chat, activeThought, { interrupted: Boolean(event.interrupted) });
        const outage = !event.interrupted ? accessFailure(reply.text || output) : null;
        if (outage) failed = `${outage.reason} ${outage.detail}`;
        recordScheduledTelemetry(reply, event, failed, chat.messages);
        done({ failed, output, interrupted: Boolean(event.interrupted), outage, agent: event.agent });
      }
    };
    engine.on('event', onEvent);
    signal?.addEventListener?.('abort', onAbort, { once: true });
    if (signal?.aborted) return done({ interrupted: true });
    try { engine.start(start); } catch (error) { failed = error.message; done({ failed, output, interrupted: false }); }
  });
}

/**
 * Runs every due task, one at a time, then returns. Safe to call from a timer every few minutes.
 * @param {object} options
 * @param {string} [options.sessionDir]    defaults to what the editor published
 * @param {object} [options.settings]      defaults to what the editor published
 * @param {() => Promise<object>} options.readQuotas
 * @param {(agents: string[]) => Promise<string[]>} [options.checkAutoAgents]
 * @param {(agent: string, text: string, title: string) => void} [options.notify]
 * @param {(chatId: string) => Promise<boolean>} [options.wentOnElsewhere] with shared chats: whether another computer has more of it
 * @param {(options: object) => StreamEngine} [options.createEngine] for tests
 * @param {number} [options.maxTasks]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ skipped?: string, ran: { id: string, status: string }[] }>}
 */
async function runDue({ settings = readSettings(), sessionDir = settings?.sessionDir, readQuotas, checkAutoAgents = async agents => agents, refreshUsage = null, notify = null, wentOnElsewhere = null, createEngine = (opts) => new StreamEngine(opts), maxTasks = 10, signal = null, log = () => {} }: Record<string, any> = {}) {
  if (!sessionDir) return { skipped: 'not-set-up', ran: [] };
  const lock = new RunnerLock(sessionDir);
  const taken = lock.acquire();
  if (!taken.ok) return { skipped: taken.reason, ran: [] };
  const ran = [];
  let recovery;
  try {
    const workspaceDir = settings?.workspaceDir || os.homedir();
    const queue = new SchedulerQueue({ workspaceDir, sessionDir });
    const archive = settings?.recoveryDir || recoveryDirectory(sessionDir);
    if ([sessionDir, archive].some(dir => fs.existsSync(path.join(dir, 'snapshot.key')))) recovery = new ChatRecovery(sessionDir, archive);
    const chatStore = new ChatStore(sessionDir, recovery);
    const projects = new ProjectRegistry(sessionDir, recovery);
    const knowledge = new KnowledgeStore({ file: path.join(sessionDir, 'knowledge.json') });
    await queue.load();
    const enabled = Array.isArray(settings?.enabledAgents) ? new Set(settings.enabledAgents) : null;
    // The editor's model picker (discovered models, which CLIs are on) is what task.modelId refers to.
    if (enabled) setEnabledAgents([...enabled]); else setEnabledAgents(providers.ids());
    if (Array.isArray(settings?.catalog) && settings.catalog.length) setModelCatalog(settings.catalog);
    const favs = Array.isArray(settings?.favorites) && settings.favorites.length ? settings.favorites : settings?.catalog;
    if (Array.isArray(favs) && favs.length) setFavoriteModels(favs);
    const reachable = (task, chat) => { try { projects.context(task.projectId || chat?.projectId, { worktree: chat?.worktree }); return true; } catch { return false; } };

    for (let count = 0; count < maxTasks; count++) {
      if (signal?.aborted) break;
      if (!lock.owns()) return { skipped: 'ownership-lost', ran };
      // The editor was opened mid-run: finish nothing new, it takes the queue over.
      if (lock.ideAppeared()) return { skipped: 'ide-opened', ran };
      const tasks = await queue.getQueue();
      const enabledList = enabled ? [...enabled] : providers.ids();
      const localComp = queue.localComputerId?.() || '';
      const candidates = tasks.filter(task => {
        if (task.status !== 'pending') return false;
        if (!ownedHere(task, localComp)) return false;
        if (task.model === 'auto' ? !enabledList.length : (enabled && !enabled.has(task.model))) return false;
        const early = task.dispatchTrigger === 'quota-reset' && Date.parse(task.notBefore) > Date.now();
        if (!isDue(early ? { ...task, notBefore: null } : task, Date.now())) return false;
        const chat = task.chatId && chatStore.load(task.chatId);
        if (!reachable(task, chat)) return false;
        if (!task.chatId) return true;
        return !scheduledChatHeld(chat) && firstPrompt(chat.turnQueue, tasks.filter(item => item.chatId === task.chatId))?.id === task.id;
      });
      if (!candidates.length) break;
      await refreshUsage?.(workspaceDir);
      const quotas = await readQuotas();
      const autoAgents = candidates.some(task => task.model === 'auto') ? await checkAutoAgents(favoriteAgents(enabledList)) : [];
      if (!lock.owns()) return { skipped: 'ownership-lost', ran };
      if (signal?.aborted) break;
      if (lock.ideAppeared()) return { skipped: 'ide-opened', ran };
      const resetReady = (task) => (task.model === 'auto'
        ? (task.resetAgent ? resetObserved(task, quotaFor(quotas, null, task.resetAgent)) : enabledList.some(agent => resetObserved(task, quotaFor(quotas, null, agent))))
        : resetObserved(task, quotaFor(quotas, task.modelId, task.model)));
      const next = candidates.find(task => (task.model !== 'auto' || autoAgents.length)
        && quotaAvailable(quotas, task, task.model === 'auto' ? autoAgents : enabledList) && (isDue(task, Date.now()) || resetReady(task)));
      if (!next) break; // everything due is waiting for usage; the next timer tick looks again
      const status = await runTask({ task: next, queue, chatStore, projects, knowledge, settings, createEngine, notify, signal, log, lock, quotas, autoAgents, wentOnElsewhere });
      if (status === 'ownership-lost') return { skipped: status, ran };
      ran.push({ id: next.id, status });
      if (status === 'busy') break;
    }
    return { ran };
  } finally { try { await recovery?.flush(); } finally { lock.release(); } }
}

/** @returns {Promise<'done' | 'failed' | 'busy' | 'ownership-lost'>} */
async function runTask({ task, queue, chatStore, projects, knowledge, settings, createEngine, notify, signal, log, lock, quotas = {}, autoAgents, wentOnElsewhere = null }) {
  const existing = task.chatId ? chatStore.load(task.chatId) : null;
  // A chat whose reply is still being written by some process is not ours to touch.
  if (task.chatId && scheduledChatHeld(existing)) return 'busy';
  if (existing && task.projectId && existing.projectId !== task.projectId) { await queue.markFailed(task.id, 'Scheduled task project does not match its conversation.'); return 'failed'; }
  const projectId = task.projectId || existing?.projectId;
  const { project, workspaceDir } = projects.context(projectId, { worktree: existing?.worktree });
  const attempts = Number(task.retryCount || 0);
  // What a limit stopped here may be finished on another computer by now. Without an answer it goes ahead, as in the editor.
  const elsewhere = wentOnElsewhere && existing && !existing.place && goesOnAfterLimit(task)
    && (wentOn(existing) || await wentOnElsewhere(task.chatId).catch((error) => { log(`no news from other computers: ${error.message}`); return false; }));
  if (!lock.owns()) return 'ownership-lost';
  await queue.markDispatched(task.id);
  if (!lock.owns()) return 'ownership-lost';
  const refuse = async (reason, { final = false } = {}) => {
    log(`not running ${task.id}: ${reason}`);
    await queue.markFailed(task.id, reason, { final });
    if (final || attempts >= 2) notify?.(task.model, reason, 'Scheduled task not run');
    return 'failed';
  };
  if (elsewhere) return refuse('This chat went on on another computer.', { final: true });
  // The same rules a prompt sent in the editor passes. Commands from a repo nobody trusted are not started.
  const hooksTrusted = !checkRepoTrust(path.join(settings?.sessionDir || queue.sessionDir, 'repo-trust.json'), workspaceDir).needsTrust;
  const rules = checkHooks(workspaceDir, { event: 'PrePrompt', subject: task.prompt, allowCommands: hooksTrusted });
  if (rules.blocked) return refuse(rules.reason, { final: true });

  let agent = task.model;
  let option;
  if (agent === 'auto' || task.modelId === 'auto') {
    const picked = route(task.prompt, quotas, 'auto', autoAgents);
    agent = picked.agent;
    option = modelOption(picked.modelId) || defaultModel(agent) || {};
  } else {
    try { option = taskModel(task); } catch (error) { return refuse(error.message); }
  }
  const permissionMode = permissionFor(settings?.modelSettings, option, settings?.permissionMode || 'ask');
  const reply: Record<string, any> = { role: 'assistant', text: '', agent, ...(option.id ? { modelId: option.id, modelLabel: option.label } : {}), inProgress: true, hostPid: process.pid };
  const user = { role: 'user', text: task.prompt, at: new Date().toISOString(), agent, ...(task.modelId ? { modelId: task.modelId } : {}), scheduled: true };
  let chat = existing || { ...chatStore.create(), projectId, projectRoot: workspaceDir, title: `Scheduled: ${task.prompt.slice(0, 40)}`, messages: [] };
  const session = existing?.sessions?.[agent] || null;
  const history = chat.messages.slice();
  recordRunStart(reply);
  chat.messages.push(user, reply);
  chat = chatStore.save(chat);
  const engine = createEngine({ cwd: workspaceDir, models: settings?.models || {}, permissionMode, chatId: chat.id });
  engine.knowledgeDirs = knowledge?.dirsFor(projectId) || [];
  engine.hooksTrusted = hooksTrusted;
  // The turn the agent sees: its own session when the chat has one; otherwise the chat so far, so it still knows what "continue" means.
  const systemPrompt = resolveSystemPrompt({ enabled: settings?.systemPromptEnabled !== false, text: settings?.systemPrompt || '' });
  const skillNotes = resolveAttachedSkillNotes(task.prompt, agent, { workspaceDir: task.workspaceDir || workspaceDir, bundledDir: path.join(extensionRoot(), 'skills'), teamSkillRoots: knowledge?.skillRootsFor(projectId) });
  const knowledgeNote = knowledge?.promptNote(projectId, { fresh: !session?.id });
  const text = [skillNotes, knowledgeNote, appendInstructions(task.prompt, { systemPrompt, modelPrompt: promptFor(settings?.modelPrompts, option) })].filter(Boolean).join('\n\n');
  let transcript;
  const transcriptFile = () => transcript ??= chatStore.transcript(chat);
  const compose = from => [
    agent === 'dots' ? '' : providerBriefing(history, agent, from, project.name || workspaceDir, transcriptFile, settings?.boundedHandoff === true),
    text,
  ].filter(Boolean).join('\n\n');
  const start = {
    agent,
    prompt: compose(session?.id ? session.seen || 0 : 0),
    freshPrompt: session?.id ? compose(0) : null,
    model: option.model, effort: option.effort, permissionMode, compactAtTokens: settings?.compactAtTokens,
    resume: session?.id || null,
    attachments: (task.attachments || []).map((attachment) => path.resolve(task.workspaceDir || queue.workspaceDir, attachment.absolutePath || attachment.relativePath)),
  };
  log(`running ${task.id} with ${agent} in ${workspaceDir}`);
  let result;
  recordDispatch(reply, scheduledTiming(task), null, reply.historyStartedAt);
  try { result = await runTurn({ engine, start, chat, reply, chatStore, signal, lock, guard: new TurnGuard(workspaceDir) }); } finally { engine.dispose?.(); }
  if (result.ownershipLost || !lock.owns()) {
    chatStore.cancelCheckpoint(chat.id);
    return 'ownership-lost';
  }

  delete reply.inProgress; delete reply.hostPid;
  if (!reply.runTelemetry) recordScheduledTelemetry(reply, result, result.failed);
  reply.at = new Date().toISOString();
  if (result.interrupted) reply.interrupted = true;
  if (result.failed && !reply.text.trim()) reply.text = `Scheduled turn failed: ${result.failed}`;
  if (chat.sessions?.[agent]) chat.sessions[agent].seen = chat.messages.length;
  chatStore.save(chat);
  chatStore.flush?.(chat.id);

  if (result.failed) { await queue.markFailed(task.id, result.failed); return 'failed'; }
  if (result.interrupted) {
    // Stopped from outside (the machine is shutting down): the card offers Run now instead of pretending it finished.
    await queue.update(task.id, (item) => { item.status = 'interrupted'; item.interruptedAt = new Date().toISOString(); item.interruptedReason = 'The headless runner was stopped before the turn finished.'; });
    return 'failed';
  }
  await queue.markCompleted(task.id, result.output);
  notify?.(agent, result.output, 'Scheduled task');
  return 'done';
}

/** A task that only picks up what a usage limit stopped. Nobody wrote it for this moment. */
const goesOnAfterLimit = (task) => task.fromLimit === true && (task.unrun === true || /^\s*continue\s*[.!]?\s*$/i.test(task.prompt));

module.exports = { goesOnAfterLimit, runDue, publishSettings, readSettings, settingsFile, runTurn };
