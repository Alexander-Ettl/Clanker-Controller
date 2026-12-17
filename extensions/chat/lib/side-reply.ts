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

/**
 * Builds a concise, read-only prompt for a parallel side-reply turn that can
 * answer questions about an in-flight turn without pausing or touching it.
 */
function buildSideQuestionPrompt({
  question,
  recentMessages = [],
  runningTools = [],
  activePrompt = '',
  now = Date.now(),
}: BuildSidePromptInput): string {
  const sections: string[] = [
    'SIDE QUESTION (READ-ONLY — MAIN TURN IS STILL RUNNING):',
    'The user is asking a quick side question while another turn in this chat is still actively running.',
    'Do NOT edit files, do NOT run shell commands or tools, and do NOT repeat the whole task.',
    'Answer concisely and directly based on the live context below.',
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

  sections.push(`User's side question:\n${String(question || '').trim()}`);
  return sections.join('\n\n');
}

type CtrlEnterBehavior = 'steer' | 'interrupt';

function normalizeCtrlEnterBehavior(value: unknown): CtrlEnterBehavior {
  return value === 'interrupt' ? 'interrupt' : 'steer';
}

module.exports = {
  looksLikeSideQuestion,
  classifyMidTurnMode,
  buildSideQuestionPrompt,
  normalizeCtrlEnterBehavior,
};
