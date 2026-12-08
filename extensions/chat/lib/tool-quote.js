'use strict';

/**
 * Resolves exact file line ranges and compact diff snippets when a user right-clicks
 * an edited/viewed tool card to reply specifically to that step.
 */

function parseHunkRanges(diffText) {
  const ranges = [];
  const re = /^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,(\d+))?\s+@@/gm;
  let match;
  while ((match = re.exec(String(diffText || '')))) {
    const start = Number(match[1]);
    const count = match[2] !== undefined ? Number(match[2]) : 1;
    if (!Number.isFinite(start) || start <= 0) continue;
    const end = count > 0 ? start + count - 1 : start;
    ranges.push({ start, end });
  }
  return ranges;
}

function parseOutputLineRange(outputText, diffText = '') {
  const text = String(outputText || '');
  const m = text.match(/starting at line (\d+)/i) || text.match(/\blines?\s+(\d+)\s*[-–]\s*(\d+)/i);
  if (!m) return [];
  const start = Number(m[1]);
  if (!Number.isFinite(start) || start <= 0) return [];
  if (m[2]) {
    const end = Number(m[2]);
    if (Number.isFinite(end) && end >= start) return [{ start, end }];
  }
  const added = String(diffText || '')
    .split('\n')
    .filter((line) => line.startsWith('+') && !line.startsWith('+++')).length;
  const end = added > 1 ? start + added - 1 : start;
  return [{ start, end }];
}

function extractAddedBlocks(diffText) {
  const lines = String(diffText || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let cur = [];
  for (const line of lines) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      cur.push(line.slice(1));
    } else if (cur.length) {
      blocks.push(cur);
      cur = [];
    }
  }
  if (cur.length) blocks.push(cur);
  return blocks.filter((block) => block.some((line) => line.trim().length > 0));
}

function findBlockInLines(fileLines, block, { trimmed = false, fromIndex = 0 } = {}) {
  if (!block.length || block.length > fileLines.length) return -1;
  const norm = (s) => (trimmed ? s.trim() : s);
  const target = block.map(norm);
  const limit = fileLines.length - target.length;
  for (let i = Math.max(0, fromIndex); i <= limit; i++) {
    let ok = true;
    for (let j = 0; j < target.length; j++) {
      if (norm(fileLines[i + j]) !== target[j]) { ok = false; break; }
    }
    if (ok) return i;
  }
  return -1;
}

function locateDiffInFileContent(fileContent, diffText) {
  if (!fileContent || !diffText) return [];
  const blocks = extractAddedBlocks(diffText);
  if (!blocks.length) return [];
  const fileLines = String(fileContent).replace(/\r\n?/g, '\n').split('\n');
  const ranges = [];
  let cursor = 0;
  for (const block of blocks) {
    let idx = findBlockInLines(fileLines, block, { trimmed: false, fromIndex: cursor });
    if (idx < 0) idx = findBlockInLines(fileLines, block, { trimmed: false, fromIndex: 0 });
    if (idx < 0) idx = findBlockInLines(fileLines, block, { trimmed: true, fromIndex: cursor });
    if (idx < 0) idx = findBlockInLines(fileLines, block, { trimmed: true, fromIndex: 0 });
    if (idx >= 0) {
      ranges.push({ start: idx + 1, end: idx + block.length });
      cursor = idx + block.length;
    }
  }
  return mergeAdjacentRanges(ranges);
}

function mergeAdjacentRanges(ranges) {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const next = sorted[i];
    if (next.start <= prev.end + 1) prev.end = Math.max(prev.end, next.end);
    else merged.push({ ...next });
  }
  return merged;
}

function formatLineRanges(ranges, { maxRanges = 4 } = {}) {
  if (!Array.isArray(ranges) || !ranges.length) return '';
  const shown = ranges.slice(0, maxRanges).map((r) => (r.end > r.start ? `${r.start}–${r.end}` : `${r.start}`));
  if (ranges.length > maxRanges) shown.push(`+${ranges.length - maxRanges} more`);
  return shown.join(', ');
}

function compactDiffSnippet(diffText, { maxLines = 36, maxChars = 2400 } = {}) {
  const lines = String(diffText || '').replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (!lines.length) return '';
  const kept = [];
  let chars = 0;
  for (let i = 0; i < lines.length; i++) {
    if (kept.length >= maxLines || chars + lines[i].length + 1 > maxChars) {
      const remaining = lines.length - i;
      if (remaining > 0) kept.push(`… (+${remaining} more ${remaining === 1 ? 'line' : 'lines'})`);
      break;
    }
    kept.push(lines[i]);
    chars += lines[i].length + 1;
  }
  return kept.join('\n');
}

function resolveDiffRanges({ diffText = '', outputText = '', fileContent = '' } = {}) {
  const fromHunks = parseHunkRanges(diffText);
  if (fromHunks.length) return fromHunks;
  const fromFile = locateDiffInFileContent(fileContent, diffText);
  if (fromFile.length) return fromFile;
  return parseOutputLineRange(outputText, diffText);
}

module.exports = {
  parseHunkRanges,
  parseOutputLineRange,
  locateDiffInFileContent,
  formatLineRanges,
  compactDiffSnippet,
  resolveDiffRanges,
};
