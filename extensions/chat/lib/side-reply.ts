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
  runningTools?: ActiveToolSnapshot[];
  activePrompt?: string;
  now?: number;
}

const INTERRUPT_DIRECTIVE = '[[CLANKER_INTERRUPT]]';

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
 * so corrective feedback can take over instead of telling the user to wait.
 */
function buildNativeSideQuestionPrompt(question: string): string {
  return [
    `If the user's message below is direct feedback, a correction, or a request to change, redo, or stop the current work (rather than a status/info question), reply with ONLY ${INTERRUPT_DIRECTIVE} and nothing else so Clanker immediately interrupts the running turn and executes it.`,
    'If it is a simple question that can be answered while the current work continues undisturbed, answer concisely without interrupting.',
    '',
    `User message:\n${String(question || '').trim()}`,
  ].join('\n');
}

/**
 * Builds a concise prompt for a parallel side-reply turn that answers questions
 * without interrupting, OR escalates via `[[CLANKER_INTERRUPT]]` when the user
 * gives direct feedback / wants to change or stop what is currently being built.
 */
function buildSideQuestionPrompt({
  question,
  recentMessages = [],
  runningTools = [],
  activePrompt = '',
  now = Date.now(),
}: BuildSidePromptInput): string {
  const sections: string[] = [
    'MID-TURN MESSAGE WHILE MAIN TASK IS STILL RUNNING:',
    'The user sent this message while another turn in this chat is still actively running (using the default non-interrupting send).',
    'Decide immediately which case applies:',
    `1. DIRECT FEEDBACK / CHANGE OF DIRECTION / EDIT OR STOP REQUEST: If the user is unhappy with what is being built, wants to change the design/output/approach, asks to edit files or redo work, or tells you to stop/switch tasks—so letting the running turn continue would waste work or produce the wrong result—reply with ONLY the exact token:\n${INTERRUPT_DIRECTIVE}\nOutput nothing else. Clanker will silently stop the running turn and run the user\'s message immediately with full edit/tool access. NEVER say you have to wait for the other agent to finish.`,
    '2. QUESTION / STATUS CHECK / NON-CONFLICTING COMMENT: If the user is simply asking how it is going, asking a quick question, or checking something that does NOT require stopping or changing the running work, do NOT edit files or run tools—just answer concisely and directly based on the live context below so the main task keeps running undisturbed.',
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
  looksLikeSideQuestion,
  classifyMidTurnMode,
  buildNativeSideQuestionPrompt,
  buildSideQuestionPrompt,
  normalizeCtrlEnterBehavior,
  shouldBranch,
  buildBranchPrefix,
  branchExcerpt,
};
