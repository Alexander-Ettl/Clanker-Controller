'use strict';

// AI-assisted conflict resolution for "Bring here" and "Move home".
// Uses clankerd's `clanker/nodes.mergeCode` (`MergePreview`) so all conflict edits
// and verification stay inside an isolated copy; active workspace files stay untouched
// unless resolution and verification both succeed.

type Json = Record<string, any>;

interface MergeHunk {
  path: string;
  start: number;
  end: number;
  before: string;
  conflict: string;
  after: string;
}

const MARKER_LINE_RE = /^\s*(?:<<<<<<<|>>>>>>>|\|\|\|\|\|\|\||=======\s*$)/m;

function buildMergePrompt(hunks: MergeHunk[], previousError = ''): string {
  const sections = hunks.map((h, i) => [
    `### Hunk ${i} · ${h.path} (lines ${h.start + 1}-${h.end})`,
    h.before ? `Context before:\n\`\`\`\n${h.before}\`\`\`` : '',
    `Conflict:\n\`\`\`\n${h.conflict}\`\`\``,
    h.after ? `Context after:\n\`\`\`\n${h.after}\`\`\`` : '',
  ].filter(Boolean).join('\n'));

  return [
    'Resolve every Git merge conflict hunk below.',
    'Preserve non-overlapping improvements from BOTH sides (ours = local computer, theirs = remote computer).',
    'Do not leave any conflict markers (<<<<<<<, =======, |||||||, >>>>>>>).',
    'Return ONLY a single JSON object of the form {"replacements": ["..."]} with exactly '
      + `${hunks.length} string${hunks.length === 1 ? '' : 's'} in exact hunk order.`,
    'Each string replaces the entire Conflict block for that hunk (empty string deletes the conflicting lines).',
    previousError ? `Previous attempt failed validation: ${previousError}. Fix the issue and return valid JSON.` : '',
    '',
    ...sections,
  ].filter((line) => line !== undefined).join('\n');
}

function parseMergeReplacements(raw: string, expectedCount: number): string[] {
  const text = String(raw || '').trim();
  const candidates: string[] = [];
  for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(text.slice(firstBrace, lastBrace + 1));
  candidates.push(text);

  let parsed: any = null;
  for (const chunk of candidates) {
    try {
      const obj = JSON.parse(chunk);
      if (obj && Array.isArray(obj.replacements)) {
        parsed = obj;
        break;
      }
    } catch { /* try next candidate */ }
  }
  if (!parsed) throw new Error('The resolver did not return a JSON {"replacements": [...]} payload.');
  const list: unknown[] = parsed.replacements;
  if (list.length !== expectedCount) {
    throw new Error(`Expected ${expectedCount} conflict replacement${expectedCount === 1 ? '' : 's'}, got ${list.length}.`);
  }
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') throw new Error('Every conflict replacement must be a string.');
    if (item.includes('\0') || MARKER_LINE_RE.test(item)) {
      throw new Error('A replacement still contained Git conflict markers.');
    }
    out.push(item);
  }
  return out;
}

interface ResolveRemoteMergeOptions {
  remoteNodes: { call(method: string, params: Json): Promise<Json> };
  codeParams: Json;
  resultCommit: string;
  resolveHunks: (hunks: MergeHunk[], context: { dir: string; root: string; changes: Json[]; previousError: string }) => Promise<string[]>;
  verify?: (dir: string) => Promise<void>;
  onStatus?: (text: string) => void;
  maxAttempts?: number;
}

async function resolveRemoteMerge({
  remoteNodes,
  codeParams,
  resultCommit,
  resolveHunks,
  verify,
  onStatus,
  maxAttempts = 2,
}: ResolveRemoteMergeOptions): Promise<Json> {
  const base = { ...codeParams, result: resultCommit };
  const started = await remoteNodes.call('clanker/nodes.mergeCode', { ...base, op: 'start' });
  const ticket = String(started.ticket || '');
  if (!ticket) throw new Error('Could not start isolated conflict resolution.');
  const hunks: MergeHunk[] = Array.isArray(started.hunks) ? started.hunks : [];
  let applied = false;
  try {
    if (!hunks.length) {
      await remoteNodes.call('clanker/nodes.mergeCode', { ...base, op: 'seal', ticket, replacements: [] });
    } else {
      let lastError = '';
      let sealed = false;
      for (let attempt = 0; attempt < Math.max(1, maxAttempts); attempt++) {
        onStatus?.(attempt === 0
          ? `Resolving ${hunks.length} conflict${hunks.length === 1 ? '' : 's'}…`
          : `Retrying conflict resolution (${attempt + 1}/${maxAttempts})…`);
        try {
          const replacements = await resolveHunks(hunks, {
            dir: String(started.dir || ''),
            root: String(started.root || ''),
            changes: Array.isArray(started.changes) ? started.changes : [],
            previousError: lastError,
          });
          await remoteNodes.call('clanker/nodes.mergeCode', { ...base, op: 'seal', ticket, replacements });
          sealed = true;
          break;
        } catch (err) {
          lastError = String((err as Error)?.message || err);
        }
      }
      if (!sealed) throw new Error(lastError || 'Could not seal conflict resolution.');
    }
    if (verify && started.dir) {
      onStatus?.('Verifying merged changes…');
      await verify(String(started.dir));
    }
    onStatus?.('Applying verified merge…');
    const outcome = await remoteNodes.call('clanker/nodes.mergeCode', { ...base, op: 'apply', ticket });
    applied = Boolean(outcome?.applied);
    return outcome;
  } finally {
    if (!applied) {
      await remoteNodes.call('clanker/nodes.mergeCode', { ...base, op: 'cancel', ticket }).catch(() => {});
    }
  }
}

module.exports = { buildMergePrompt, parseMergeReplacements, resolveRemoteMerge };
