'use strict';

// What a turn changed, for the line under its reply ("3 files, +42 / -11") and for the diff editor. It reads the same
// bookkeeping as undo (lib/turn-undo.js): the snapshot `git stash create` took before the turn, per repo. The files are the
// ones undo would touch, so the two always agree: edited and deleted files compare against the snapshot, and a file counts
// as created only if it appeared after the turn began (your own untracked files are never listed).

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { planUndo } = require('./turn-undo.ts');

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
const MAX_FILES = 200; // the list under a reply; the count still covers every file
const SCHEME = 'clanker-snapshot';

/** `--numstat -z` output as Map(file -> { add, del }); binary files report "-" and become null counts. */
function parseNumstat(out) {
  const counts = new Map();
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const match = /^(-|\d+)\t(-|\d+)\t(.*)$/.exec(parts[i]);
    if (!match) continue;
    counts.set(match[3], { add: match[1] === '-' ? null : Number(match[1]), del: match[2] === '-' ? null : Number(match[2]) });
  }
  return counts;
}

/** Lines in a new file, or null for a binary one (a NUL byte in the first 8 KB, as git decides). */
function countLines(full) {
  try {
    const buffer = fs.readFileSync(full);
    if (buffer.subarray(0, 8192).includes(0)) return null;
    if (!buffer.length) return 0;
    return buffer.toString('utf8').split('\n').length - (buffer[buffer.length - 1] === 0x0a ? 1 : 0);
  } catch { return null; }
}

/**
 * The turn's changed files. `bases`: [[repoRoot, snapshotHash], ...] as the engine took them; `base`: the folder the
 * paths are shown relative to. Returns { files: [{ path, status: 'M'|'A'|'D', add, del, root, snapshot, file }], count, add, del, missing }.
 * `root`, `snapshot` and `file` stay on the host; the webview only gets the index and the shown path.
 */
function summarizeTurn(bases, startedAt, base) {
  const files = [];
  let missing = false;
  for (const plan of planUndo(bases, startedAt)) {
    if (plan.missing) { missing = true; continue; }
    let counts = new Map();
    let status = new Map();
    try {
      counts = parseNumstat(git(['diff', '--numstat', '--no-renames', '-z', plan.snapshot], plan.root));
      status = new Map(git(['diff', '--name-status', '--no-renames', '-z', plan.snapshot], plan.root).split('\0').filter(Boolean).reduce((pairs, part, i, all) => (i % 2 === 0 ? [...pairs, [all[i + 1], part[0]]] : pairs), []));
    } catch { /* an unreadable repo contributes only its created files */ }
    for (const file of plan.restore) files.push({ root: plan.root, snapshot: plan.snapshot, file, status: status.get(file) === 'D' ? 'D' : 'M', ...(counts.get(file) || { add: 0, del: 0 }) });
    for (const file of plan.remove) {
      // `remove` holds created files, which are not in the snapshot: staged ones (A in the diff) and untracked ones.
      const staged = counts.get(file);
      files.push({ root: plan.root, snapshot: plan.snapshot, file, status: 'A', ...(staged || { add: countLines(path.join(plan.root, file)), del: 0 }) });
    }
    // New files from before the turn that it deleted: only the full copy has them.
    if (plan.revive.length) {
      let gone = new Map();
      try { gone = parseNumstat(git(['diff', '--numstat', '--no-renames', '-z', plan.snapshot, plan.kept], plan.root)); } catch { /* listed without counts */ }
      for (const file of plan.revive) files.push({ root: plan.root, snapshot: plan.kept, file, status: 'D', add: 0, del: gone.get(file)?.add ?? null });
    }
  }
  const rel = (entry) => path.relative(base || entry.root, path.join(entry.root, entry.file)).split(path.sep).join('/');
  const listed = files.map((entry) => ({ ...entry, path: rel(entry) })).sort((a, b) => a.path.localeCompare(b.path));
  return {
    files: listed.slice(0, MAX_FILES),
    count: listed.length,
    add: listed.reduce((sum, entry) => sum + (entry.add || 0), 0),
    del: listed.reduce((sum, entry) => sum + (entry.del || 0), 0),
    missing,
  };
}

/** What the webview may see: no repo roots, no absolute paths. */
const publicSummary = (summary) => ({
  count: summary.count, add: summary.add, del: summary.del,
  files: summary.files.map(({ path: shown, status, add, del }) => ({ path: shown, status, add, del })),
});

/** `git show <snapshot>:<file>` for the left side of a diff; '' for a file the snapshot doesn't have (a created one). */
function snapshotText(root, snapshot, file) {
  try { return execFileSync('git', ['show', `${snapshot}:${file}`], { cwd: root, encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; }
}

/** The URI of the snapshot copy of a file, which the editor's virtual document provider turns into text (extension.js). */
function snapshotQuery(root, snapshot, file) { return JSON.stringify({ root, snapshot, file }); }

/** Reads a query made by snapshotQuery back, refusing anything that is not a 40/64 hex commit and a path inside the repo. */
function parseSnapshotQuery(query) {
  let data;
  try { data = JSON.parse(query); } catch { return null; }
  if (!data || typeof data.root !== 'string' || typeof data.file !== 'string' || !/^[0-9a-f]{40,64}$/.test(String(data.snapshot))) return null;
  const full = path.resolve(data.root, data.file);
  if (!full.startsWith(path.resolve(data.root) + path.sep)) return null;
  return data;
}

/** Computes old/new line numbers for every row of a unified diff hunk. */
function numberHunkLines(hunk) {
  let oldLine = Number.isFinite(hunk?.oldStart) ? hunk.oldStart : 1;
  let newLine = Number.isFinite(hunk?.newStart) ? hunk.newStart : 1;
  const rows = [];
  for (const raw of hunk?.lines || []) {
    const sign = raw[0] || ' ';
    const text = raw.slice(1);
    if (sign === '+') {
      rows.push({ kind: 'add', sign, oldLine: null, newLine, text, raw });
      newLine += 1;
    } else if (sign === '-') {
      rows.push({ kind: 'del', sign, oldLine, newLine: null, text, raw });
      oldLine += 1;
    } else if (sign === '\\') {
      rows.push({ kind: 'meta', sign, oldLine: null, newLine: null, text: raw, raw });
    } else {
      rows.push({ kind: 'ctx', sign: ' ', oldLine, newLine, text, raw });
      oldLine += 1;
      newLine += 1;
    }
  }
  return rows;
}

/** Picks a backtick fence longer than any run of backticks inside `text`. */
function safeFence(text) {
  let max = 2;
  for (const m of String(text || '').matchAll(/`+/g)) {
    if (m[0].length > max) max = m[0].length;
  }
  return '`'.repeat(max + 1);
}

/**
 * Formats a diff line review comment for the composer blockquote prompt.
 * Places the user's note before the fenced diff so length caps never clip the note.
 */
function formatDiffReviewComment({ path: filePath, lines = [], oldStart = null, oldEnd = null, newStart = null, newEnd = null, side = 'new', note = '', stale = false }: Record<string, any> = {}) {
  const safePath = String(filePath || 'file').replace(/[\[\]\r\n]/g, '').trim() || 'file';
  const span = (a, b) => (a && b && b !== a ? `L${a}\u2013${b}` : a ? `L${a}` : '');
  const spanLabel = side === 'old'
    ? `old ${span(oldStart, oldEnd)} (removed)`.trim()
    : span(newStart, newEnd) || (oldStart ? `old ${span(oldStart, oldEnd)}` : 'diff');
  const source = `Diff review · ${safePath}:${spanLabel}`;
  const MAX_LINES = 32;
  const rawLines = Array.isArray(lines) ? lines : String(lines || '').split(/\r?\n/);
  const clippedLines = rawLines.length > MAX_LINES
    ? [...rawLines.slice(0, 20), `// … ${rawLines.length - 30} lines omitted …`, ...rawLines.slice(-10)]
    : rawLines;
  let snippet = clippedLines.join('\n');
  if (snippet.length > 1800) snippet = `${snippet.slice(0, 1790).trimEnd()}\n// … truncated …`;
  const fence = safeFence(snippet);
  const cleanNote = String(note || '').trim();
  const headerLine = `Review comment on \`${safePath}\` (${spanLabel}):`;
  const parts = [headerLine];
  if (cleanNote) parts.push(`Note: ${cleanNote}`);
  if (stale) parts.push('(These lines were reverted or changed after this comment was written.)');
  if (snippet.trim()) parts.push(`${fence}diff\n${snippet}\n${fence}`);
  return { source, text: parts.join('\n'), spanLabel, path: safePath };
}

/** Parses unified diff hunks for one file against `snapshot` so individual hunks can be reviewed or reverted. */
function fileHunks(root, snapshot, file) {
  let raw = '';
  try {
    raw = git(['diff', '-U3', '--no-color', '--no-ext-diff', snapshot, '--', file], root);
  } catch { return []; }
  if (!raw.trim()) return [];
  const allLines = raw.split(/\r?\n/);
  const headerLines = [];
  const hunks = [];
  let current = null;
  for (const line of allLines) {
    if (line.startsWith('@@ ')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
      current = {
        index: hunks.length,
        header: line,
        oldStart: m ? Number(m[1]) : 1,
        oldLines: m && m[2] !== undefined ? Number(m[2]) : 1,
        newStart: m ? Number(m[3]) : 1,
        newLines: m && m[4] !== undefined ? Number(m[4]) : 1,
        context: m ? m[5].trim() : '',
        lines: [],
      };
      hunks.push(current);
    } else if (current) {
      if (line.startsWith('+') || line.startsWith('-') || line.startsWith(' ') || line.startsWith('\\')) current.lines.push(line);
    } else {
      headerLines.push(line);
    }
  }
  const fileHeader = headerLines.join('\n');
  for (const hunk of hunks) {
    hunk.add = hunk.lines.filter((l) => l.startsWith('+')).length;
    hunk.del = hunk.lines.filter((l) => l.startsWith('-')).length;
    hunk.rows = numberHunkLines(hunk);
    hunk.hunkKey = `${file}#${hunk.oldStart},${hunk.oldLines}:${hunk.newStart},${hunk.newLines}`;
    hunk.patch = `${fileHeader}\n${hunk.header}\n${hunk.lines.join('\n')}\n`;
  }
  return hunks;
}

/** Reverts one hunk of a file back toward its pre-turn `snapshot` using `git apply --reverse`. */
function revertFileHunk(root, snapshot, file, hunkIndex) {
  const hunks = fileHunks(root, snapshot, file);
  const target = hunks[Number(hunkIndex)];
  if (!target) return { ok: false, error: 'That hunk is no longer present.' };
  try {
    execFileSync('git', ['apply', '--reverse', '--unidiff-zero', '--recount', '-'], {
      cwd: root,
      input: target.patch,
      encoding: 'utf8',
      timeout: 20000,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { ok: true, remaining: fileHunks(root, snapshot, file).length };
  } catch (error) {
    return { ok: false, error: String(error.stderr || error.message || error).trim().split('\n')[0] };
  }
}

module.exports = { SCHEME, summarizeTurn, publicSummary, parseNumstat, countLines, snapshotText, snapshotQuery, parseSnapshotQuery, numberHunkLines, formatDiffReviewComment, fileHunks, revertFileHunk };
