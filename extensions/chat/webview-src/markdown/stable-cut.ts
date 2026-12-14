// Pure incremental Markdown cut planner extracted from main.js (UI-01).
// Keeps finished DOM blocks intact during token-by-token streaming so long replies avoid
// quadratic re-parsing and preserve user text selection.

export const FENCE_OPEN_LINE = /^[ \t]{0,3}(`{3,})([^`]*)$/;
export const NO_INCREMENTAL = /\[\^|<details/i;
export const STANDALONE_IMAGE_RE = /^\s*!\[([^\]\r\n]*)\]\((?:<([^<>\r\n]+)>|([^\r\n)]+))\)\s*$/;
const BLANK_LINES = /\n(?:[ \t]*\n)+/g;
const LIST_ANYWHERE_RE = /^[ \t]*(?:[-*+]|[0-9]+[.)])[ \t]+/m;

/** Finds the latest safe paragraph/list boundary between `from` and `to`. */
export function paragraphCut(text: string, from: number, to: number): number {
  let cut = from;
  BLANK_LINES.lastIndex = from;
  let sep: RegExpExecArray | null;
  while ((sep = BLANK_LINES.exec(text)) && sep.index + sep[0].length <= to) {
    const end = sep.index + sep[0].length;
    const chunk = text.slice(cut, end);
    const lastLine = chunk.trim().split('\n').at(-1) ?? '';
    if (
      STANDALONE_IMAGE_RE.test(lastLine)
      && (end === to || text.slice(end).trimStart().startsWith('!'))
    ) {
      continue;
    }
    if (/\$\$|\\\[/.test(chunk)) continue; // math block may span a blank line
    const nextChar = text[end] ?? '';
    if (LIST_ANYWHERE_RE.test(chunk) && !(end < to && /\p{L}/u.test(nextChar))) continue;
    cut = end;
  }
  return cut;
}

/**
 * Picks the furthest safe cut offset >= `from` that a full Markdown render would also split at:
 * the end of any closed backtick code fence, or a blank line outside lists, math blocks, and
 * consecutive standalone images.
 */
export function stableCut(text: string, from: number): number {
  let cut = from;
  let start = from;
  let pos = from;
  const len = text.length;
  while (pos < len) {
    const nl = text.indexOf('\n', pos);
    const lineEnd = nl === -1 ? len : nl;
    const nextPos = nl === -1 ? len : nl + 1;
    const rawLine = text.slice(pos, lineEnd).replace(/\r$/, '');
    const open = rawLine.match(FENCE_OPEN_LINE);
    if (!open || !open[1]) {
      pos = nextPos;
      continue;
    }
    if (pos > start) cut = Math.max(cut, paragraphCut(text, start, pos));
    const closeRe = new RegExp(`^[ \\t]{0,3}\`{${open[1].length},}[ \\t]*$`);
    let closedEnd = -1;
    let scan = nextPos;
    while (scan < len) {
      const cNl = text.indexOf('\n', scan);
      const cEnd = cNl === -1 ? len : cNl;
      const cNext = cNl === -1 ? len : cNl + 1;
      const cLine = text.slice(scan, cEnd).replace(/\r$/, '');
      if (closeRe.test(cLine)) {
        closedEnd = cNext;
        break;
      }
      scan = cNext;
    }
    if (closedEnd < 0) return Math.max(cut, pos); // unclosed fence is still growing
    start = cut = pos = closedEnd;
  }
  return Math.max(cut, paragraphCut(text, start, len));
}
