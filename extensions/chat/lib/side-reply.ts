'use strict';

// Non-interrupting mid-turn steering and side-question routing.
//
// Absorbs provider differences so "Send without interrupting" (Ctrl+Enter) works
// reliably across every CLI:
// - Claude Code: native `control_request: side_question` when a tool/command is
//   actively running and the user asks a quick question, or native `stream-json`
//   `user` message injection between steps.
// - Codex App Server: native `turn/steer` RPC when steering mid-turn.
// - Gemini / Copilot / Grok / ACP (or fallback when native RPC is unavailable):
//   an independent read-only side turn carrying recent transcript + active tool
//   context so the running turn and its commands continue 100% uninterrupted.

type MidTurnAction = 'side_question' | 'steer';

interface ActiveToolSnapshot {
  toolId?: string;
  name?: string;
  command?: string;
  startedAt?: number;
  outputTail?: string;
}

interface RecentMessageSnapshot {
  role: string;
  text?: string;
}

interface SideExchangeSnapshot {
  id?: string;
  prompt: string;
  answer?: string;
  status?: string;
}

interface ClassifyMidTurnInput {
  agent?: string | null;
  prompt: string;
  hasRunningTool?: boolean;
}

const QUESTION_LEAD_RE = /^(?:hey\b|hi\b|yo\b|quick\s+question|btw\b|wait\b|is\b|are\b|was\b|were\b|do\b|does\b|did\b|can\b|could\b|should\b|would\b|will\b|what\b|why\b|how\b|where\b|when\b|which\b|who\b)/i;

function looksLikeSideQuestion(prompt: string): boolean {
  const text = String(prompt || '').trim();
  if (!text) return false;
  if (text.includes('?')) return true;
  return QUESTION_LEAD_RE.test(text);
}

/**
 * Picks whether a non-interrupting mid-turn prompt should use an out-of-band
 * side question (`side_question`) or in-stream turn steering (`steer`).
 */
function classifyMidTurnMode({ agent, prompt, hasRunningTool }: ClassifyMidTurnInput): MidTurnAction {
  const normalized = String(agent || '').toLowerCase();
  if (normalized === 'claude') {
    if (hasRunningTool && looksLikeSideQuestion(prompt)) return 'side_question';
    return 'steer';
  }
  if (normalized === 'codex') {
    // When a shell/command is blocked mid-flight and the user asks a question,
    // an out-of-band side question answers immediately instead of waiting for the command to exit.
    if (hasRunningTool && looksLikeSideQuestion(prompt)) return 'side_question';
    return 'steer';
  }
  return 'side_question';
}

function clipText(raw: string, maxChars: number): string {
  const clean = String(raw || '').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1)}…`;
}

function formatElapsed(startedAt?: number, now = Date.now()): string {
  if (!startedAt || !Number.isFinite(startedAt) || startedAt <= 0) return '';
  const sec = Math.max(0, Math.round((now - startedAt) / 1000));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem ? `${mins}m ${rem}s` : `${mins}m`;
}

interface BuildSidePromptInput {
  question: string;
  recentMessages?: RecentMessageSnapshot[];
  sideExchanges?: SideExchangeSnapshot[];
  runningTools?: ActiveToolSnapshot[];
  activePrompt?: string;
  now?: number;
}

const INTERRUPT_DIRECTIVE = '[[CLANKER_INTERRUPT]]';

const INTERRUPT_OFFER_ACTION_RE = /\b(?:interrupt|stop|kill|cancel|abort|restart|terminate)\b/i;
const INTERRUPT_OFFER_PROMPT_RE = /\b(?:say the word|let me know|want me to|if you want|should i|would you like|tell me if|just say|hit stop|confirm|go ahead|resume cleanly)\b|\?/i;
const HUNG_DIAGNOSIS_RE = /\b(?:hung|hang(?:ing)?|stuck|frozen|stalled|forever|way too long|not responding|timed?\s*out|abort(?:\s+it)?\s+and\s+(?:continue|resume)|interrupt\s+and\s+(?:continue|resume)|kill(?:\s+it)?\s+and\s+(?:continue|resume)|restart(?:\s+it)?\s+cleanly)\b/i;
const COMMAND_RECOVERY_USER_RE = /\b(?:(?:kill|stop|abort|cancel|terminate)\s+(?:that|the|this)\s+(?:command|cmd|process|search|script|tool|build)|(?:interrupt|abort|stop|kill)\s+(?:it\s+)?and\s+(?:continue|resume|restart|retry)|restart(?:\s+it)?|retry(?:\s+it)?)\b/i;
const FULL_HALT_USER_RE = /\b(?:stop\s+(?:everything|all|the\s+(?:whole\s+)?(?:task|work|run))|cancel\s+(?:everything|the\s+(?:whole\s+)?(?:task|work|run))|never\s*mind|forget\s+it|don'?t\s+continue|do\s+not\s+continue)\b/i;

const DIRECT_STOP_RE = /^(?:(?:hey|hi|yo|ok|okay|please|pls|just|actually|alright|well|nah|no)[,\s]+)*(?:please\s+|just\s+)?(?:stop|kill|cancel|abort|interrupt|terminate|restart)(?:\s+(?:it|this|that|now|pls|please|the\s+(?:turn|task|run|agent|command|cmd|process|search|build)|that\s+(?:turn|task|run|command|cmd|process|search|build)|and\s+(?:restart|resume|retry|redo)(?:\s+(?:it|cleanly))?))*\s*[.!]*$/i;

const AFFIRMATIVE_CONFIRM_RE = /^(?:(?:yea|yeah|yes|yep|yup|ya|ja|sure|ok|okay|alright|bet|please|pls|do\s+it|go\s+ahead|go\s+for\s+it|please\s+do|yes\s+please|yeah\s+please|yea\s+please|stop\s+it|kill\s+it|interrupt\s+it|restart\s+it|do\s+that|go)(?:[,\s]+(?:please|pls|do\s+it|go\s+ahead|now|stop(?:\s+it)?|interrupt(?:\s+it)?|kill(?:\s+it)?|restart(?:\s+it)?|resume(?:\s+cleanly)?))*\s*[.!]*)$/i;

/** True when a prior side-reply explicitly offered to interrupt/stop/restart the active turn. */
function offeredInterrupt(answer?: string): boolean {
  const text = String(answer || '').trim();
  if (!text) return false;
  return INTERRUPT_OFFER_ACTION_RE.test(text) && INTERRUPT_OFFER_PROMPT_RE.test(text);
}

/** True when the user's message is a direct, unambiguous command to stop/kill/interrupt the active turn. */
function isDirectStopCommand(prompt: string): boolean {
  const text = String(prompt || '').trim();
  if (!text || text.length > 96 || text.includes('?')) return false;
  return DIRECT_STOP_RE.test(text);
}

/** True when the user's message is an affirmative confirmation (e.g. "yea", "yes", "do it", "go ahead"). */
function isAffirmativeConfirmation(prompt: string): boolean {
  const text = String(prompt || '').trim();
  if (!text || text.length > 80 || text.includes('?')) return false;
  return AFFIRMATIVE_CONFIRM_RE.test(text);
}

/**
 * Fast-path check: immediately interrupts the active turn without waiting on a cautious sidecar LLM
 * when the user either (a) gives a direct stop/kill/interrupt command, or (b) confirms an interrupt
 * that a prior side check-in just offered.
 */
function shouldInterruptImmediately({
  prompt,
  sideExchanges = [],
}: {
  prompt: string;
  sideExchanges?: SideExchangeSnapshot[];
}): { interrupt: boolean; reason?: 'direct_stop' | 'confirmed_offer' } {
  const lastDone = [...(sideExchanges || [])]
    .reverse()
    .find((ex) => ex && ex.status === 'done' && String(ex.answer || '').trim());
  if (lastDone && offeredInterrupt(lastDone.answer) && (isAffirmativeConfirmation(prompt) || isDirectStopCommand(prompt))) {
    return { interrupt: true, reason: 'confirmed_offer' };
  }
  if (isDirectStopCommand(prompt)) return { interrupt: true, reason: 'direct_stop' };
  return { interrupt: false };
}

/**
 * True when a mid-turn interrupt is meant to kill a hung/stuck command and CONTINUE the active task
 * (rather than abandon the entire task). Prevents the resumed turn from replying "Stopped." when
 * the user answered "stop" to a sidecar's "say 'stop' to abort it and continue" offer or when the
 * sidecar auto-escalated a "you good?" check-in on a hung command.
 */
function isCommandRecoveryIntent({
  userMessage,
  sideExchanges = [],
  runningTools = [],
}: {
  userMessage: string;
  sideExchanges?: SideExchangeSnapshot[];
  runningTools?: ActiveToolSnapshot[];
}): boolean {
  const text = String(userMessage || '').trim();
  if (!text || FULL_HALT_USER_RE.test(text)) return false;
  if (COMMAND_RECOVERY_USER_RE.test(text)) return true;
  const lastDone = [...(sideExchanges || [])]
    .reverse()
    .find((ex) => ex && ex.status === 'done' && String(ex.answer || '').trim());
  if (lastDone && HUNG_DIAGNOSIS_RE.test(String(lastDone.answer || ''))
    && (isAffirmativeConfirmation(text) || isDirectStopCommand(text))) {
    return true;
  }
  // Auto-escalation from a status check-in ("you good?", "is it stuck?") while a command was running.
  if (runningTools.length > 0 && looksLikeSideQuestion(text)) return true;
  return false;
}

/**
 * Builds a hidden context prefix for the resumed main turn when a mid-turn interrupt follows a side
 * check-in (e.g. sidecar diagnosed a hung command and the user replied "yea" or "stop"), so the
 * main agent knows what was hung, remembers the active task, and resumes cleanly instead of stopping.
 */
function buildEscalationPromptPrefix({
  userMessage,
  sideExchanges = [],
  runningTools = [],
  activePrompt = '',
  now = Date.now(),
}: {
  userMessage: string;
  sideExchanges?: SideExchangeSnapshot[];
  runningTools?: ActiveToolSnapshot[];
  activePrompt?: string;
  now?: number;
}): string {
  const completed = (sideExchanges || [])
    .filter((ex) => ex && ex.status === 'done' && (String(ex.prompt || '').trim() || String(ex.answer || '').trim()))
    .slice(-3);
  const recovery = isCommandRecoveryIntent({ userMessage, sideExchanges, runningTools });
  const shortConfirm = isAffirmativeConfirmation(userMessage) || isDirectStopCommand(userMessage);
  if (!completed.length && !shortConfirm && !recovery) return '';

  const lines: string[] = [
    recovery ? 'MID-TURN INTERRUPT CONTEXT (COMMAND RECOVERY):' : 'MID-TURN INTERRUPT CONTEXT:',
    recovery
      ? 'The previous hung/stuck command was aborted so you can CONTINUE the active task with a different approach.'
      : 'The user interrupted the previous running turn in this chat.',
  ];
  if (recovery && activePrompt.trim()) {
    lines.push(`Active task to continue: ${clipText(activePrompt, 480)}`);
  }
  if (completed.length) {
    lines.push('Recent mid-turn check-in right before the interrupt:');
    for (const ex of completed) {
      if (ex.prompt) lines.push(`- User: ${clipText(ex.prompt, 240)}`);
      if (ex.answer) lines.push(`- Check-in reply: ${clipText(ex.answer, 480)}`);
    }
  }
  if (runningTools.length) {
    const toolLines = runningTools.slice(-3).map((tool) => {
      const elapsed = formatElapsed(tool.startedAt, now);
      return [
        tool.name || 'tool',
        tool.command ? `\`${clipText(tool.command, 200)}\`` : '',
        elapsed ? `(was running for ${elapsed})` : '(was running)',
      ].filter(Boolean).join(' ');
    });
    lines.push(`Interrupted command(s): ${toolLines.join('; ')}`);
  }
  if (recovery) {
    lines.push('IMPORTANT: Do NOT stop the overall task and do NOT reply "Stopped." The hung command is already killed—do NOT repeat the same hung command. Adjust your approach and immediately continue finishing the active task.');
  } else {
    lines.push('Act on the user\'s message below immediately. If a command was hung or failed (for example wrong shell syntax), do NOT repeat the same hung command — adjust your approach and resume cleanly.');
  }
  return lines.join('\n');
}

/**
 * Placed AFTER the user's short trigger message ("stop", "yea", "you good?") at the very end of the
 * wire prompt during hung-command recovery, so the resumed model never mistakes a bare "stop" for
 * an order to abandon the entire task.
 */
function buildEscalationPromptSuffix({
  userMessage,
  sideExchanges = [],
  runningTools = [],
  now = Date.now(),
}: {
  userMessage: string;
  sideExchanges?: SideExchangeSnapshot[];
  runningTools?: ActiveToolSnapshot[];
  now?: number;
}): string {
  if (!isCommandRecoveryIntent({ userMessage, sideExchanges, runningTools })) return '';
  const lastTool = runningTools.length ? runningTools[runningTools.length - 1] : null;
  const elapsed = lastTool ? formatElapsed(lastTool.startedAt, now) : '';
  const cmdDetail = lastTool?.command
    ? ` (\`${clipText(lastTool.command, 160)}\`${elapsed ? `, stuck ${elapsed}` : ''})`
    : '';
  return `[RECOVERY DIRECTIVE: The message above ("${clipText(userMessage, 60)}") was ONLY to abort the hung command${cmdDetail} and keep going — NOT to cancel the task. The hung command has already been killed. Do NOT reply "Stopped" and do NOT ask what to work on next. Immediately continue completing the active task using a faster, non-hanging alternative.]`;
}

type InterruptStreamDecision = 'pending' | 'interrupt' | 'reply';

/**
 * Classifies an incremental side-reply prefix so the host can intercept an
 * interrupt-escalation directive before a single character flashes in the UI.
 */
function classifyInterruptStream(raw: string): InterruptStreamDecision {
  const cleaned = String(raw || '').replace(/^\s*(?:```[a-z]*\s*|`)?/i, '');
  if (!cleaned) return 'pending';
  const upper = cleaned.toUpperCase();
  if (upper.startsWith(INTERRUPT_DIRECTIVE)) return 'interrupt';
  if (INTERRUPT_DIRECTIVE.startsWith(upper)) return 'pending';
  return 'reply';
}

/**
 * Wraps a native provider `side_question` prompt with interrupt-escalation authority
 * and recent mid-turn side-exchange continuity so corrective feedback or confirmations
 * immediately take over instead of repeating the same warning.
 */
function buildNativeSideQuestionPrompt(question: string, sideExchanges: SideExchangeSnapshot[] = []): string {
  const parts = [
    `If the user's message below is direct feedback, a correction, a request to change/redo/stop/restart the current work, a confirmation (like "yea", "yes", "do it", "go ahead") of an earlier offer to interrupt, OR if you can see the currently running command is clearly hung/stuck far longer than it should take (e.g. a quick listing/search stuck for minutes with no progress), reply with ONLY ${INTERRUPT_DIRECTIVE} and nothing else so Clanker immediately kills the stuck command and resumes the task automatically. NEVER ask for permission to abort a hung command ("just say stop") and NEVER ask for confirmation a second time.`,
    'If the running work is healthy and the user is just asking a quick status/info question, answer concisely without interrupting.',
  ];
  const prior = (sideExchanges || [])
    .filter((ex) => ex && ex.status === 'done' && String(ex.answer || '').trim())
    .slice(-4);
  if (prior.length) {
    parts.push(
      `Earlier mid-turn check-in(s) during this same running turn:\n${prior
        .map((ex) => `User: ${clipText(ex.prompt, 240)}\nYou: ${clipText(String(ex.answer || ''), 420)}`)
        .join('\n')}`,
    );
  }
  parts.push(`User message:\n${String(question || '').trim()}`);
  return parts.join('\n\n');
}

/**
 * Builds a concise prompt for a parallel side-reply turn that answers questions
 * without interrupting, OR escalates via `[[CLANKER_INTERRUPT]]` when the user
 * gives direct feedback / wants to change or stop what is currently being built.
 */
function buildSideQuestionPrompt({
  question,
  recentMessages = [],
  sideExchanges = [],
  runningTools = [],
  activePrompt = '',
  now = Date.now(),
}: BuildSidePromptInput): string {
  const sections: string[] = [
    'MID-TURN MESSAGE WHILE MAIN TASK IS STILL RUNNING:',
    'The user sent this message while another turn in this chat is still actively running (using the default non-interrupting send).',
    'Decide immediately which case applies:',
    `1. DIRECT FEEDBACK / HUNG COMMAND / STOP OR CONFIRMATION TO INTERRUPT: Output ONLY the exact token:\n${INTERRUPT_DIRECTIVE}\n(nothing else) if ANY of these apply:\n   - The currently running command/tool is clearly hung, frozen, or stuck far longer than it should take (for example a simple directory listing, search, or check running for minutes with no output/progress, or stuck on bad shell syntax / interactive prompt). Do NOT ask the user for permission and do NOT say "if you want me to abort it, just say stop" — abort and resume automatically by outputting ONLY ${INTERRUPT_DIRECTIVE}.\n   - The user is unhappy with what is being built, wants to change the design/output/approach, asks to edit files or redo work, tells you to stop/kill/cancel/restart/switch tasks, OR confirms an earlier offer to interrupt (e.g. "yea", "yes", "do it", "go ahead").\nClanker will silently abort the stuck/running turn and immediately continue the task with full edit/tool access. NEVER ask for confirmation to kill a hung command, NEVER ask for confirmation a second time, and NEVER say you have to wait for the other agent to finish.`,
    '2. HEALTHY STATUS CHECK / NON-CONFLICTING QUESTION: If the running command is legitimately making normal progress (e.g. a real build/test suite) and the user is simply asking how it is going or asking a quick info question that does NOT require stopping or changing the running work, do NOT edit files or run tools—just answer concisely and directly based on the live context below so the main task keeps running undisturbed.',
  ];

  const tail = recentMessages
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && String(m.text || '').trim())
    .slice(-4)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${clipText(String(m.text || ''), 480)}`);
  if (tail.length) {
    sections.push(`Recent conversation:\n${tail.join('\n')}`);
  } else if (activePrompt.trim()) {
    sections.push(`Active user prompt:\n${clipText(activePrompt, 480)}`);
  }

  const priorSide = (sideExchanges || [])
    .filter((ex) => ex && ex.status === 'done' && String(ex.answer || '').trim())
    .slice(-4);
  if (priorSide.length) {
    sections.push(
      `Earlier mid-turn check-in(s) during this same running turn (you said this just moments ago):\n${priorSide
        .map((ex) => `User: ${clipText(ex.prompt, 240)}\nYou: ${clipText(String(ex.answer || ''), 480)}`)
        .join('\n')}`,
    );
  }

  if (runningTools.length) {
    const lines = runningTools.slice(-3).map((tool) => {
      const elapsed = formatElapsed(tool.startedAt, now);
      const head = [
        tool.name || 'tool',
        tool.command ? `\`${clipText(tool.command, 220)}\`` : '',
        elapsed ? `(running for ${elapsed})` : '(running)',
      ].filter(Boolean).join(' ');
      const out = tool.outputTail ? `\n  Recent output: ${clipText(tool.outputTail, 360)}` : '';
      return `- ${head}${out}`;
    });
    sections.push(`Currently running command(s) — still executing uninterrupted:\n${lines.join('\n')}`);
  }

  sections.push(`User's message:\n${String(question || '').trim()}`);
  return sections.join('\n\n');
}

interface BranchModel {
  agent?: string | null;
  model?: string | null;
}

const BAKED_EFFORT_RE = /-(?:none|minimal|low|medium|high|xhigh|max|ultra)$/i;
const baseModel = (model?: string | null) => String(model || '').toLowerCase().replace(BAKED_EFFORT_RE, '');

/**
 * A non-interrupting send branches into its own chat when the composer's model is a different
 * model than the running turn's. The running agent cannot answer as another model, and steering
 * the text into it would silently ignore the user's pick. Effort-only changes still steer.
 */
function shouldBranch(running: BranchModel | null, requested: BranchModel | null): boolean {
  if (!running?.agent || !requested?.agent) return false;
  if (running.agent !== requested.agent) return true;
  const a = baseModel(running.model), b = baseModel(requested.model);
  return Boolean(a && b && a !== b);
}

/** Replaces the plan-mode template for a branch's first turn. Plan permission still enforces read-only. */
function buildBranchPrefix(parentLabel: string): string {
  const other = String(parentLabel || '').trim() || 'Another agent';
  return [
    `PARALLEL BRANCH (read-only): ${other} is still working on the task above in this same folder and has not been interrupted.`,
    'You run alongside it in a separate branch of this chat. Answer the user\'s message below directly.',
    'You may read files, search and inspect git state (status, diff, log) to check its progress or work. Do NOT edit files or run commands that change anything: the other agent owns the working tree.',
  ].join('\n');
}

/** One-paragraph preview of a branch reply for the card in the parent chat. */
function branchExcerpt(text: string, maxChars = 240): string {
  const plain = String(text || '')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return clipText(plain, maxChars);
}

type CtrlEnterBehavior = 'steer' | 'interrupt';

function normalizeCtrlEnterBehavior(value: unknown): CtrlEnterBehavior {
  return value === 'interrupt' ? 'interrupt' : 'steer';
}

module.exports = {
  INTERRUPT_DIRECTIVE,
  classifyInterruptStream,
  offeredInterrupt,
  isDirectStopCommand,
  isAffirmativeConfirmation,
  shouldInterruptImmediately,
  isCommandRecoveryIntent,
  buildEscalationPromptPrefix,
  buildEscalationPromptSuffix,
  looksLikeSideQuestion,
  classifyMidTurnMode,
  buildNativeSideQuestionPrompt,
  buildSideQuestionPrompt,
  normalizeCtrlEnterBehavior,
  shouldBranch,
  buildBranchPrefix,
  branchExcerpt,
};
