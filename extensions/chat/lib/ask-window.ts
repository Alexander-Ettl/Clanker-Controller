'use strict';

// Bounded O(1) prompt window extractor for intent detection and skill matching.
//
// Separates large fenced code blocks and huge pasted middle bodies from the user's
// opening and closing directives so instructions at the end of a multi-page paste
// are always preserved while pasted middle boilerplate never poisons classification.

interface AskWindowOptions {
  headChars?: number;
  tailChars?: number;
  maxChars?: number;
}

interface AskWindowResult {
  askWindow: string;
  pastedBody: string;
  truncated: boolean;
  hasPastedBlob: boolean;
}

const DEFAULT_HEAD_CHARS = 1200;
const DEFAULT_TAIL_CHARS = 1200;
const LARGE_FENCE_CHARS = 120;
const LARGE_FENCE_LINES = 4;
const COMPACT_FENCE_CHARS = 60;
const COMPACT_FENCE_LINES = 3;
const SEPARATOR = '\n...\n';

// Short standalone user directives/questions inside a truncated middle region.
const RE_MIDDLE_IMPERATIVE = /^(?:(?:now|please|also|finally|next|then|can\s+you|could\s+you|would\s+you|bitte|jetzt|dann|kannst\s+du|könntest\s+du)\s+){0,2}(?:compare|contrast|chart|graph|plot|sketch|draw|visualize|visualise|calculate|estimate|summarize|summarise|show|build|create|make|render|map|pin|benchmark|vergleiche|zeichne|plotte|visualisiere|berechne|zeige|erstelle|baue)\b/i;
const RE_MIDDLE_QUESTION = /^(?:what|which|how|should|can|could|would|is\s+it|are\s+there|was|welche[rs]?|wie|soll(?:te)?|kann|könnte)\b[^]{6,140}\?$/i;
const RE_MIDDLE_NOISE_PREFIX = /^(?:[|>#+*`{[\t]|\/\/|\/\*|\d{4}-\d{2}-\d{2}|\[?(?:INFO|WARN|ERROR|DEBUG|TRACE)\]?|\s{2,})/;

function clampBudget(value: unknown, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(0, n);
}

/**
 * Splits fenced code blocks (``` or ~~~) out of the prompt when they are large,
 * returning remaining prose plus the extracted fence bodies.
 */
function separateFencedBlocks(text: string, aggressive: boolean): {
  prose: string;
  fences: string[];
  hadLargeFence: boolean;
} {
  const minChars = aggressive ? COMPACT_FENCE_CHARS : LARGE_FENCE_CHARS;
  const minLines = aggressive ? COMPACT_FENCE_LINES : LARGE_FENCE_LINES;
  const lines = text.split(/\r?\n/);
  const proseLines: string[] = [];
  const fences: string[] = [];
  let hadLargeFence = false;

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceBuf: string[] = [];

  const flushFence = (buf: string[]) => {
    const rawBlock = buf.join('\n');
    const bodyLines = Math.max(0, buf.length - 2);
    const isLarge = rawBlock.length >= minChars || bodyLines >= minLines;
    if (isLarge) {
      hadLargeFence = true;
      fences.push(rawBlock);
    } else {
      for (const l of buf) proseLines.push(l);
    }
  };

  for (const line of lines) {
    if (!inFence) {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (open) {
        inFence = true;
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        fenceBuf = [line];
        continue;
      }
      proseLines.push(line);
    } else {
      fenceBuf.push(line);
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        flushFence(fenceBuf);
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        fenceBuf = [];
      }
    }
  }

  if (inFence && fenceBuf.length > 0) {
    flushFence(fenceBuf);
  }

  const prose = proseLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { prose, fences, hadLargeFence };
}

function snapHeadCut(text: string, budget: number): number {
  if (budget >= text.length) return text.length;
  if (budget <= 0) return 0;
  const minCut = Math.floor(budget * 0.8);
  const nl = text.lastIndexOf('\n', budget);
  if (nl >= minCut) return nl;
  const sp = text.lastIndexOf(' ', budget);
  if (sp >= minCut) return sp;
  return budget;
}

function snapTailCut(text: string, budget: number): number {
  if (budget >= text.length) return 0;
  if (budget <= 0) return text.length;
  const rawStart = text.length - budget;
  const maxStart = Math.min(text.length, rawStart + Math.floor(budget * 0.2));
  const nl = text.indexOf('\n', rawStart);
  if (nl !== -1 && nl < maxStart) return nl + 1;
  const sp = text.indexOf(' ', rawStart);
  if (sp !== -1 && sp < maxStart) return sp + 1;
  return rawStart;
}

/**
 * Extracts at most a few explicit short imperative/question lines from a truncated middle
 * section, strictly bounded in both count and character length.
 */
function extractMiddleDirectives(middle: string, charBudget: number): string[] {
  if (!middle || charBudget < 24) return [];
  const lines = middle.split(/\r?\n/);
  const picked: string[] = [];
  const seen = new Set<string>();
  let used = 0;

  for (const rawLine of lines) {
    if (picked.length >= 3) break;
    if (RE_MIDDLE_NOISE_PREFIX.test(rawLine)) continue;
    const line = rawLine.trim();
    if (line.length < 12 || line.length > 160) continue;
    if (line.includes('```') || line.includes('|') || /[;{}]{2,}/.test(line)) continue;
    if (!RE_MIDDLE_IMPERATIVE.test(line) && !RE_MIDDLE_QUESTION.test(line)) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    const cost = line.length + (picked.length > 0 ? 1 : 0);
    if (used + cost > charBudget) continue;
    seen.add(key);
    picked.push(line);
    used += cost;
  }

  return picked;
}

/**
 * Extracts a bounded O(1) ask window from a user prompt while separating large fenced
 * code blocks and oversized pasted middle bodies into `pastedBody`.
 */
function extractAskWindow(prompt: string, opts: AskWindowOptions = {}): AskWindowResult {
  if (typeof prompt !== 'string') {
    return { askWindow: '', pastedBody: '', truncated: false, hasPastedBlob: false };
  }
  const trimmed = prompt.trim();
  if (!trimmed) {
    return { askWindow: '', pastedBody: '', truncated: false, hasPastedBlob: false };
  }

  let headChars = clampBudget(opts?.headChars, DEFAULT_HEAD_CHARS);
  let tailChars = clampBudget(opts?.tailChars, DEFAULT_TAIL_CHARS);
  const defaultMax = headChars + tailChars;
  const maxChars = clampBudget(opts?.maxChars, defaultMax);

  if (maxChars === 0) {
    return { askWindow: '', pastedBody: trimmed, truncated: true, hasPastedBlob: true };
  }

  const effectiveLimit = Math.min(maxChars, Math.max(headChars + tailChars, 1));
  const aggressiveFences = trimmed.length > effectiveLimit;
  const { prose, fences, hadLargeFence } = separateFencedBlocks(trimmed, aggressiveFences);

  // Fast path: fits cleanly after fence separation without middle truncation.
  if (prose.length <= effectiveLimit && prose.length <= maxChars) {
    return {
      askWindow: prose,
      pastedBody: fences.join('\n\n'),
      truncated: hadLargeFence,
      hasPastedBlob: hadLargeFence,
    };
  }

  // Rebalance head/tail budgets if their sum exceeds maxChars - SEPARATOR.
  const usable = Math.max(0, maxChars - SEPARATOR.length);
  if (headChars + tailChars > usable) {
    const total = headChars + tailChars || 1;
    headChars = Math.floor((usable * headChars) / total);
    tailChars = Math.max(0, usable - headChars);
  }

  // Tentatively split prose into head, middle, and tail.
  let headEnd = snapHeadCut(prose, headChars);
  let tailStart = snapTailCut(prose, tailChars);
  if (tailStart <= headEnd) {
    // Edge case: budgets meet or overlap — return bounded slice directly.
    const bounded = prose.slice(0, maxChars);
    return {
      askWindow: bounded,
      pastedBody: fences.join('\n\n'),
      truncated: bounded.length < prose.length || hadLargeFence,
      hasPastedBlob: hadLargeFence || prose.length > maxChars,
    };
  }

  const middle = prose.slice(headEnd, tailStart).trim();
  const midBudget = Math.min(280, Math.floor(maxChars * 0.18));
  const midDirectives = extractMiddleDirectives(middle, midBudget);
  const midJoined = midDirectives.join('\n');

  let finalHead = prose.slice(0, headEnd).trimEnd();
  let finalTail = prose.slice(tailStart).trimStart();

  let askWindow = '';
  if (midJoined) {
    const needed = finalHead.length + SEPARATOR.length + midJoined.length + SEPARATOR.length + finalTail.length;
    if (needed > maxChars) {
      const overflow = needed - maxChars;
      const trimHead = Math.ceil(overflow / 2);
      const trimTail = overflow - trimHead;
      if (trimHead > 0 && finalHead.length > trimHead) {
        finalHead = finalHead.slice(0, snapHeadCut(finalHead, finalHead.length - trimHead)).trimEnd();
      } else if (trimHead > 0) {
        finalHead = '';
      }
      if (trimTail > 0 && finalTail.length > trimTail) {
        const cut = snapTailCut(finalTail, finalTail.length - trimTail);
        finalTail = finalTail.slice(cut).trimStart();
      } else if (trimTail > 0) {
        finalTail = '';
      }
    }
    const parts = [finalHead, midJoined, finalTail].filter(Boolean);
    askWindow = parts.join(SEPARATOR);
  } else {
    const parts = [finalHead, finalTail].filter(Boolean);
    askWindow = parts.join(SEPARATOR);
  }

  if (askWindow.length > maxChars) {
    // Hard invariant: askWindow NEVER exceeds maxChars while preserving tail priority.
    const tailKeep = Math.min(finalTail.length, Math.max(Math.floor(maxChars * 0.5), maxChars - SEPARATOR.length));
    const headKeep = Math.max(0, maxChars - tailKeep - SEPARATOR.length);
    const h = headKeep > 0 ? finalHead.slice(0, headKeep).trimEnd() : '';
    const t = finalTail.slice(Math.max(0, finalTail.length - tailKeep)).trimStart();
    askWindow = h ? `${h}${SEPARATOR}${t}` : t.slice(0, maxChars);
  }

  const pastedParts: string[] = [];
  if (middle) pastedParts.push(middle);
  for (const f of fences) pastedParts.push(f);

  return {
    askWindow,
    pastedBody: pastedParts.join('\n\n'),
    truncated: true,
    hasPastedBlob: true,
  };
}

module.exports = {
  DEFAULT_HEAD_CHARS,
  DEFAULT_TAIL_CHARS,
  extractAskWindow,
};
