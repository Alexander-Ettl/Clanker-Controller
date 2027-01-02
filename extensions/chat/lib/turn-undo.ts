'use strict';

// Undo for the last turn, on plain git. Before a turn the engine records `git stash create` (see
// stream-engine.js repoSnapshots): a commit holding the working tree, touching no ref or file. Undo compares the
// tree with it and puts back only what differs, never `checkout .`, so files the turn didn't touch stay as they are.
// A file the turn created has no snapshot copy; it is deleted only if it appeared after the turn began, which keeps
// your own untracked files safe. Where there was uncommitted work the core also keeps a full copy, new files included
// (`kept`): from there come the new files that were there before the turn and are missing after it.

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { execFileSync } = require('node:child_process') as typeof import('node:child_process');

interface RepoUndoPlan {
  root: string;
  restore: string[];
  remove: string[];
  /** New files from before the turn that are gone. Their copy is in `kept`. */
  revive: string[];
  kept?: string;
  missing?: boolean;
}

interface SnapshotUndoPlan extends RepoUndoPlan {
  snapshot: string;
}

interface ApplyUndoResult {
  restored: number;
  removed: number;
  failed: string[];
}

const git = (args: string[], cwd: string): string => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
const CHUNK = 40; // paths per command line: Windows caps it near 32k characters

/** `-z` name-status output as [status, file] pairs (no renames: a rename reads as a delete and an add). */
function parseNameStatus(out: string): Array<[string, string]> {
  const parts = out.split('\0').filter(Boolean);
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i + 1 < parts.length; i += 2) pairs.push([parts[i][0], parts[i + 1]]);
  return pairs;
}

const inside = (root: string, file: string): string => { const full = path.resolve(root, file); return full.startsWith(root + path.sep) ? full : ''; };
const bornSince = (full: string, since: number): boolean => { try { return fs.statSync(full).birthtimeMs >= since; } catch { return false; } };

/**
 * What undoing would do in one repo: `restore` (put the snapshot's copy back: edited or deleted files) and
 * `remove` (created during the turn). Empty when the snapshot object is gone (git pruned it).
 */
function planRepo(root: string, snapshot: string, startedAt: number, kept = ''): RepoUndoPlan {
  const plan: RepoUndoPlan = { root, restore: [], remove: [], revive: [] };
  try { git(['cat-file', '-e', `${snapshot}^{commit}`], root); } catch { return { ...plan, missing: true }; }
  for (const [status, file] of parseNameStatus(git(['diff', '--name-status', '--no-renames', '-z', snapshot], root))) {
    if (status === 'A') { const full = inside(root, file); if (full && bornSince(full, startedAt)) plan.remove.push(file); } // staged during the turn
    else plan.restore.push(file);
  }
  for (const file of git(['ls-files', '--others', '--exclude-standard', '-z'], root).split('\0').filter(Boolean)) {
    if (file.endsWith('/')) continue; // a nested repo
    const full = inside(root, file);
    if (full && bornSince(full, startedAt)) plan.remove.push(file);
  }
  if (kept) {
    try {
      const fresh = git(['diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', snapshot, kept], root).split('\0').filter(Boolean);
      const before = new Set(fresh);
      plan.remove = plan.remove.filter((file) => !before.has(file)); // written anew, which makes a file look younger
      plan.revive = fresh.filter((file) => { const full = inside(root, file); return full && !fs.existsSync(full); });
      plan.kept = kept;
    } catch { /* only the newest copies are kept; the rest of the undo works without */ }
  }
  return plan;
}

/** `bases`: [[repoRoot, snapshotHash, fullCopy?], ...] as the engine took them. */
function planUndo(bases: Array<[string, string, string?]> | null | undefined, startedAt: number, remaining?: Iterable<string>): SnapshotUndoPlan[] {
  return (bases || []).filter(([root, snapshot]) => Boolean(root && snapshot)).map(([root, snapshot, kept]) => {
    try {
      const plan = planRepo(root, snapshot, startedAt, kept);
      if (remaining) {
        const wanted = new Set(remaining);
        plan.restore = plan.restore.filter((file) => wanted.has(path.join(root, file)));
        plan.remove = plan.remove.filter((file) => wanted.has(path.join(root, file)));
        plan.revive = plan.revive.filter((file) => wanted.has(path.join(root, file)));
      }
      return { ...plan, snapshot };
    } catch { return { root, snapshot, restore: [], remove: [], revive: [], missing: true }; }
  });
}

const fileCount = (plans: SnapshotUndoPlan[]): number => plans.reduce((sum, plan) => sum + plan.restore.length + plan.remove.length + plan.revive.length, 0);

/** Every affected file, relative to `base` (the workspace), for the confirmation. */
const fileList = (plans: SnapshotUndoPlan[], base: string): string[] => plans.flatMap((plan) => [...plan.restore, ...plan.remove, ...plan.revive].map((file) => path.relative(base, path.join(plan.root, file)).split(path.sep).join('/')));

/** Applies a plan from planUndo. Returns how many files were restored and removed, and which failed. */
function applyUndo(plans: SnapshotUndoPlan[]): ApplyUndoResult {
  const done: ApplyUndoResult = { restored: 0, removed: 0, failed: [] };
  for (const plan of plans) {
    const putBack = (source: string, all: string[]) => {
      const restore = (files: string[]) => { git(['--literal-pathspecs', 'restore', `--source=${source}`, '--worktree', '--', ...files], plan.root); done.restored += files.length; };
      for (let i = 0; i < all.length; i += CHUNK) {
        const files = all.slice(i, i + CHUNK);
        try { restore(files); } catch {
          for (const file of files) {
            try { restore([file]); } catch { done.failed.push(path.join(plan.root, file)); }
          }
        }
      }
    };
    putBack(plan.snapshot, plan.restore);
    if (plan.kept) putBack(plan.kept, plan.revive);
    for (const file of plan.remove) {
      try { fs.rmSync(path.join(plan.root, file), { force: true }); done.removed += 1; } catch { done.failed.push(path.join(plan.root, file)); }
    }
  }
  return done;
}

module.exports = { planUndo, applyUndo, fileCount, fileList, parseNameStatus };
