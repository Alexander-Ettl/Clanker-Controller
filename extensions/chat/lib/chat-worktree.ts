'use strict';

// An isolated git worktree for one chat, so two agents working in one repository can't overwrite each other (WORKTREE-01).
// This is the git side only: create, inspect, list and remove. Nothing here knows about chats' storage or the UI; the chat keeps
// the returned record ({ path, branch, base, repoRoot }) and uses `path` as its working root for every turn.
//
// Worktrees live under a managed folder outside the repository (and outside any synced folder), on a branch `clanker/<slug>`.
// Ignored essentials (.env, node_modules ...) are linked into the new tree, never copied. The folder is deleted through
// `git worktree remove` after our own links are unlinked first, so removing a worktree can never reach the real dependencies.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const { repairGitConfigEnv } = require('./git-env.ts');

const gitEnv = (env = process.env, { readOnly = false } = {}) => {
  const next = { ...env };
  repairGitConfigEnv(next);
  if (readOnly) next.GIT_OPTIONAL_LOCKS = '0';
  return next;
};
const git = (cwd, args, { env = process.env, readOnly = false } = {}) => execFileSync('git', args, {
  cwd,
  encoding: 'utf8',
  timeout: 60000,
  maxBuffer: 64 * 1024 * 1024,
  windowsHide: true,
  env: gitEnv(env, { readOnly }),
  stdio: ['ignore', 'pipe', 'pipe'],
});
const gitAsync = (cwd, args, { env = process.env, readOnly = false } = {}) => new Promise<string>((resolve, reject) => {
  execFile('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: gitEnv(env, { readOnly }),
  }, (error, stdout, stderr) => {
    if (error) {
      const detail = String(stderr || stdout || error.message || '').trim();
      const wrapped: any = new Error(detail || `git ${args[0]} failed`);
      wrapped.stderr = stderr;
      reject(wrapped);
      return;
    }
    resolve(stdout);
  });
});
const SYNCED = /[\\/](Nextcloud|OneDrive|Dropbox)[\\/]/i;
const DEFAULT_SETUP = ['.env', '.env.local', 'node_modules'];

/** Where managed worktrees go: CLANKER_WORKTREES, else ~/.clanker/worktrees. Refuses a synced folder. */
function managedRoot(env = process.env) {
  const root = path.resolve(env.CLANKER_WORKTREES || path.join(os.homedir(), '.clanker', 'worktrees'));
  if (SYNCED.test(root + path.sep)) throw new Error(`Worktrees can't live in a synced folder (${root}). Set CLANKER_WORKTREES to a folder outside Nextcloud or OneDrive.`);
  return root;
}

/** A branch- and folder-safe name from a chat title. */
function slugify(text) {
  const slug = String(text || '').toLowerCase().replace(/ß/g, 'ss').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  return slug || 'chat';
}

const repoTopLevel = (dir, env = process.env) => path.resolve(git(dir, ['rev-parse', '--show-toplevel'], { env, readOnly: true }).trim());
const repoCommonDir = (dir, env = process.env) => path.resolve(dir, git(dir, ['rev-parse', '--git-common-dir'], { env, readOnly: true }).trim());
const branchExists = (repo, branch, env = process.env) => { try { git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { env, readOnly: true }); return true; } catch { return false; } };

/** Resolves symlinks and Windows 8.3 short paths on the nearest existing ancestor so path comparisons stay reliable. */
function realPath(file) {
  let current = path.resolve(file), tail = '';
  for (;;) {
    try { return path.join(fs.realpathSync.native(current), tail); } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(file);
      tail = path.join(path.basename(current), tail);
      current = parent;
    }
  }
}
const fold = (file) => (process.platform === 'win32' ? file.toLowerCase() : file);
const isUnder = (target, parent) => fold(realPath(target) + path.sep).startsWith(fold(realPath(parent) + path.sep));

/** Dirty files of a working tree (git status --porcelain), as [code, path] pairs. */
function dirtyFiles(dir, env = process.env) {
  return git(dir, ['status', '--porcelain', '-z', '--untracked-files=all'], { env, readOnly: true }).split('\0').filter(Boolean).filter((entry) => entry.length > 3).map((entry) => [entry.slice(0, 2), entry.slice(3)]);
}

/**
 * Creates `<managed>/<repo name>/<slug>` on a new branch `clanker/<slug>` (or `branch`) from `base` (default HEAD).
 * Returns { path, branch, base, baseCommit, repoRoot, managed: true, linked, warnings }.
 */
function createWorktree({ repoRoot, title, chatId, base = 'HEAD', branch: requestedBranch = '', setup = DEFAULT_SETUP, env = process.env }: Record<string, any> = {}) {
  const repo = repoTopLevel(repoRoot, env);
  if (fs.existsSync(path.join(repo, '.gitmodules'))) throw new Error('This repository has submodules, which worktrees don\'t handle well. Work in the project folder instead.');
  const warnings = [];
  const dirty = dirtyFiles(repo, env);
  if (dirty.length) warnings.push(`${dirty.length} uncommitted file${dirty.length === 1 ? ' is' : 's are'} in the project folder. The worktree starts from the last commit and does not include ${dirty.length === 1 ? 'it' : 'them'}.`);
  const baseCommit = git(repo, ['rev-parse', '--verify', `${base}^{commit}`], { env, readOnly: true }).trim();
  const parent = path.join(managedRoot(env), slugify(path.basename(repo)));
  fs.mkdirSync(parent, { recursive: true });
  const stem = slugify(requestedBranch ? requestedBranch.replace(/^clanker\//, '') : title);
  let slug = stem;
  let branch = requestedBranch ? requestedBranch.trim() : `clanker/${slug}`;
  for (let n = 1; fs.existsSync(path.join(parent, slug)) || branchExists(repo, branch, env); n++) {
    const suffix = `${chatId ? String(chatId).replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase() || n : n}${n > 1 ? `-${n}` : ''}`;
    slug = `${stem}-${suffix}`;
    branch = requestedBranch ? `${requestedBranch.trim()}-${suffix}` : `clanker/${slug}`;
  }
  const target = path.join(parent, slug);
  git(repo, ['worktree', 'add', '-b', branch, target, baseCommit], { env });
  const linked = [];
  for (const name of setup) {
    const from = path.join(repo, name);
    const to = path.join(target, name);
    if (!name || name.includes('..') || path.isAbsolute(name) || !fs.existsSync(from) || fs.existsSync(to)) continue;
    try { git(repo, ['check-ignore', '-q', '--', name], { env, readOnly: true }); } catch { continue; }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(from, to, fs.statSync(from).isDirectory() ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file');
    linked.push(name);
  }
  ignoreLinks(repo, [...linked, '_work/'], env);
  return { path: target, branch, base, baseCommit, repoRoot: repo, managed: true, linked, warnings };
}

/** Async worktree creation for parallel routine fan-outs (never blocks the extension host). */
async function createWorktreeAsync({ repoRoot, title, chatId, base = 'HEAD', branch: requestedBranch = '', setup = DEFAULT_SETUP, env = process.env }: Record<string, any> = {}) {
  const repo = path.resolve((await gitAsync(repoRoot, ['rev-parse', '--show-toplevel'], { env, readOnly: true })).trim());
  if (fs.existsSync(path.join(repo, '.gitmodules'))) throw new Error('This repository has submodules, which worktrees don\'t handle well. Work in the project folder instead.');
  const warnings = [];
  const statusOut = await gitAsync(repo, ['status', '--porcelain', '-z', '--untracked-files=all'], { env, readOnly: true });
  const dirty = statusOut.split('\0').filter(Boolean).filter((entry) => entry.length > 3);
  if (dirty.length) warnings.push(`${dirty.length} uncommitted file${dirty.length === 1 ? ' is' : 's are'} in the project folder. The worktree starts from the last commit and does not include ${dirty.length === 1 ? 'it' : 'them'}.`);
  const baseCommit = (await gitAsync(repo, ['rev-parse', '--verify', `${base}^{commit}`], { env, readOnly: true })).trim();
  const parent = path.join(managedRoot(env), slugify(path.basename(repo)));
  fs.mkdirSync(parent, { recursive: true });
  const stem = slugify(requestedBranch ? requestedBranch.replace(/^clanker\//, '') : title);
  let slug = stem;
  let branch = requestedBranch ? requestedBranch.trim() : `clanker/${slug}`;
  const hasBranch = async (name) => {
    try { await gitAsync(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], { env, readOnly: true }); return true; } catch { return false; }
  };
  for (let n = 1; fs.existsSync(path.join(parent, slug)) || await hasBranch(branch); n++) {
    const suffix = `${chatId ? String(chatId).replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase() || n : n}${n > 1 ? `-${n}` : ''}`;
    slug = `${stem}-${suffix}`;
    branch = requestedBranch ? `${requestedBranch.trim()}-${suffix}` : `clanker/${slug}`;
  }
  const target = path.join(parent, slug);
  await gitAsync(repo, ['worktree', 'add', '-b', branch, target, baseCommit], { env });
  const linked = [];
  for (const name of setup) {
    const from = path.join(repo, name);
    const to = path.join(target, name);
    if (!name || name.includes('..') || path.isAbsolute(name) || !fs.existsSync(from) || fs.existsSync(to)) continue;
    try { await gitAsync(repo, ['check-ignore', '-q', '--', name], { env, readOnly: true }); } catch { continue; }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(from, to, fs.statSync(from).isDirectory() ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file');
    linked.push(name);
  }
  ignoreLinks(repo, [...linked, '_work/'], env);
  return { path: target, branch, base, baseCommit, repoRoot: repo, managed: true, linked, warnings };
}

/**
 * A pattern like `node_modules/` matches directories only, so git sees our symlink to it as an ordinary new file and `git add -A`
 * in the worktree would commit it. The names are already ignored in the project (that is why they were linked), so listing them
 * without the trailing slash in the repository's info/exclude changes nothing there and stops the symlink being staged.
 */
function ignoreLinks(repo, names, env = process.env) {
  try {
    const common = repoCommonDir(repo, env);
    const file = path.join(common, 'info', 'exclude');
    const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const existing = new Set(have.split(/\r?\n/));
    const missing = names.map((name) => `/${name.replace(/\\/g, '/').replace(/^\/+/, '')}`).filter((line) => line.length > 1 && !existing.has(line));
    if (!missing.length) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${have && !have.endsWith('\n') ? '\n' : ''}# Clanker worktree links (already ignored in this project)\n${missing.join('\n')}\n`);
  } catch { /* the worktree still works; a link could then be staged by `git add -A` */ }
}

function normalizeSetupSet(setup = DEFAULT_SETUP) {
  return new Set((Array.isArray(setup) ? setup : DEFAULT_SETUP).map((name) => String(name || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')).filter(Boolean));
}

/** Only ignores Clanker's own linked setup entries (never arbitrary agent-created symlinks). */
const isLinkedEssential = (dir, file, setup = DEFAULT_SETUP) => {
  const clean = String(file || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalizeSetupSet(setup).has(clean)) return false;
  try { return fs.lstatSync(path.join(dir, clean)).isSymbolicLink(); } catch { return false; }
};

/** Branch, dirty files and how far the branch is from its base. Throws when the folder is gone. */
function worktreeStatus({ path: dir, baseCommit, linked, setup = linked || DEFAULT_SETUP, env = process.env }: Record<string, any>) {
  const branch = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'], { env, readOnly: true }).trim();
  const dirty = dirtyFiles(dir, env).filter(([, file]) => !isLinkedEssential(dir, file, setup));
  let ahead = null;
  if (baseCommit) {
    try { ahead = Number(git(dir, ['rev-list', '--count', `${baseCommit}..HEAD`], { env, readOnly: true }).trim()); } catch { /* base unknown */ }
  }
  return { branch, dirty: dirty.length, ahead, files: dirty.map(([code, file]) => ({ code: code.trim() || '?', file })).slice(0, 200) };
}

/**
 * @param {{ path: string, baseCommit?: string | null, linked?: any, setup?: any, env?: NodeJS.ProcessEnv }} opts
 */
async function worktreeStatusAsync({ path: dir, baseCommit = null, linked = undefined, setup = linked || DEFAULT_SETUP, env = process.env }) {
  const [branchOut, statusOut] = await Promise.all([
    gitAsync(dir, ['rev-parse', '--abbrev-ref', 'HEAD'], { env, readOnly: true }),
    gitAsync(dir, ['status', '--porcelain', '-z', '--untracked-files=all'], { env, readOnly: true }),
  ]);
  const branch = branchOut.trim();
  const dirty = statusOut.split('\0').filter(Boolean).filter((entry) => entry.length > 3)
    .map((entry) => [entry.slice(0, 2), entry.slice(3)])
    .filter(([, file]) => !isLinkedEssential(dir, file, setup));
  let ahead = null;
  if (baseCommit) {
    try { ahead = Number((await gitAsync(dir, ['rev-list', '--count', `${baseCommit}..HEAD`], { env, readOnly: true })).trim()); } catch { /* base unknown */ }
  }
  return { branch, dirty: dirty.length, ahead, files: dirty.map(([code, file]) => ({ code: code.trim() || '?', file })).slice(0, 200) };
}

/**
 * Every file that differs from the commit the worktree started from: committed, staged, edited and new (untracked, not ignored).
 * [{ status: 'M' | 'A' | 'D' | 'R', file }], sorted. Clanker's own setup links are excluded; agent-created symlinks are reported.
 */
function changesAgainstBase({ path: dir, baseCommit, linked, setup = linked || DEFAULT_SETUP, env = process.env }) {
  const found = new Map();
  const ref = baseCommit || 'HEAD';
  const parts = git(dir, ['diff', '--name-status', '-z', '--no-renames', ref], { env, readOnly: true }).split('\0').filter(Boolean);
  for (let i = 0; i + 1 < parts.length; i += 2) found.set(parts[i + 1], parts[i][0]);
  for (const file of git(dir, ['ls-files', '--others', '--exclude-standard', '-z'], { env, readOnly: true }).split('\0').filter(Boolean)) if (!found.has(file)) found.set(file, 'A');
  return [...found].filter(([file]) => !isLinkedEssential(dir, file, setup)).map(([file, status]) => ({ status, file })).sort((a, b) => a.file.localeCompare(b.file));
}

/** Removes our links from the tree so a delete can't follow them into the real dependencies. */
function unlinkEssentials(dir, setup) {
  const removed = [];
  for (const name of setup) {
    const full = path.join(dir, name);
    try { if (fs.lstatSync(full).isSymbolicLink()) { try { fs.rmdirSync(full); } catch { fs.unlinkSync(full); } removed.push(name); } } catch { /* not there */ }
  }
  return removed;
}

/**
 * Deletes a Clanker-managed worktree and its branch when nothing would be lost. Refuses external/adopted worktrees.
 * Returns { removed, branchDeleted, reason }.
 */
function removeWorktree({ repoRoot, path: dir, branch, baseCommit, managed, force = false, setup = DEFAULT_SETUP, env = process.env }: Record<string, any> = {}) {
  if (managed === false) throw new Error('This is an external worktree not managed by Clanker. Detach it from the chat instead of deleting it.');
  const rawRepo = repoTopLevel(repoRoot, env);
  const allWts = listAllWorktrees(rawRepo, env);
  const repo = allWts[0]?.path || rawRepo;
  const target = path.resolve(dir);
  if (!isUnder(target, managedRoot(env))) throw new Error('That folder is not one of Clanker\'s managed worktrees.');
  if (fs.existsSync(target)) {
    let state = null;
    try { state = worktreeStatus({ path: target, baseCommit: baseCommit || 'HEAD', setup, env }); } catch { /* an unreadable tree is removed by force only */ }
    if (!force && (!state || state.dirty)) return { removed: false, branchDeleted: false, reason: state ? `${state.dirty} uncommitted file${state.dirty === 1 ? '' : 's'}` : 'its state could not be read' };
    unlinkEssentials(target, setup);
    git(repo, ['worktree', 'remove', ...(force ? ['--force'] : []), target], { env });
  }
  git(repo, ['worktree', 'prune'], { env });
  let branchDeleted = false;
  if (branch && branchExists(repo, branch, env)) {
    try { git(repo, ['branch', force ? '-D' : '-d', branch], { env }); branchDeleted = true; } catch { /* unmerged commits: the branch stays so they aren't lost */ }
  }
  return { removed: true, branchDeleted, reason: branchDeleted || !branch ? '' : `the branch ${branch} has commits that are not merged, so it was kept` };
}

async function removeWorktreeAsync({ repoRoot, path: dir, branch, baseCommit, managed, force = false, setup = DEFAULT_SETUP, env = process.env }: Record<string, any> = {}) {
  if (managed === false) throw new Error('This is an external worktree not managed by Clanker. Detach it from the chat instead of deleting it.');
  const rawRepo = path.resolve((await gitAsync(repoRoot, ['rev-parse', '--show-toplevel'], { env, readOnly: true })).trim());
  const allWts = await listAllWorktreesAsync(rawRepo, env);
  const repo = allWts[0]?.path || rawRepo;
  const target = path.resolve(dir);
  if (!isUnder(target, managedRoot(env))) throw new Error('That folder is not one of Clanker\'s managed worktrees.');
  if (fs.existsSync(target)) {
    let state = null;
    try { state = await worktreeStatusAsync({ path: target, baseCommit: baseCommit || 'HEAD', setup, env }); } catch { /* unreadable */ }
    if (!force && (!state || state.dirty)) return { removed: false, branchDeleted: false, reason: state ? `${state.dirty} uncommitted file${state.dirty === 1 ? '' : 's'}` : 'its state could not be read' };
    unlinkEssentials(target, setup);
    await gitAsync(repo, ['worktree', 'remove', ...(force ? ['--force'] : []), target], { env });
  }
  await gitAsync(repo, ['worktree', 'prune'], { env });
  let branchDeleted = false;
  if (branch) {
    try {
      await gitAsync(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { env, readOnly: true });
      await gitAsync(repo, ['branch', force ? '-D' : '-d', branch], { env });
      branchDeleted = true;
    } catch { /* missing or unmerged */ }
  }
  return { removed: true, branchDeleted, reason: branchDeleted || !branch ? '' : `the branch ${branch} has commits that are not merged, so it was kept` };
}

function parsePorcelainList(rawOut, env = process.env) {
  let root = null;
  try { root = managedRoot(env); } catch { /* custom synced env */ }
  const out = [];
  let entry = null;
  for (const raw of `${rawOut || ''}\n`.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      if (entry?.path) {
        const isMain = out.length === 0;
        const missing = !fs.existsSync(entry.path);
        const managed = Boolean(root && !isMain && isUnder(entry.path, root));
        out.push({ ...entry, isMain, missing, managed });
      }
      entry = null;
      continue;
    }
    if (line.startsWith('worktree ')) {
      entry = { path: path.resolve(line.slice(9).trim()), head: '', branch: null, detached: false, bare: false, locked: false, prunable: false };
    } else if (entry && line.startsWith('HEAD ')) {
      entry.head = line.slice(5).trim();
    } else if (entry && line.startsWith('branch ')) {
      entry.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
    } else if (entry && line === 'detached') {
      entry.detached = true;
    } else if (entry && line === 'bare') {
      entry.bare = true;
    } else if (entry && line.startsWith('locked')) {
      entry.locked = true;
    } else if (entry && line.startsWith('prunable')) {
      entry.prunable = true;
    }
  }
  return out;
}

/** Every worktree git knows for this repository (main, managed, and external/hand-created). */
function listAllWorktrees(repoRoot, env = process.env) {
  const repo = repoTopLevel(repoRoot, env);
  return parsePorcelainList(git(repo, ['worktree', 'list', '--porcelain'], { env, readOnly: true }), env);
}

async function listAllWorktreesAsync(repoRoot, env = process.env) {
  const repo = path.resolve((await gitAsync(repoRoot, ['rev-parse', '--show-toplevel'], { env, readOnly: true })).trim());
  return parsePorcelainList(await gitAsync(repo, ['worktree', 'list', '--porcelain'], { env, readOnly: true }), env);
}

/** Managed worktrees git knows for this repository: [{ path, branch, head, missing }]. */
function listManaged(repoRoot, env = process.env) {
  return listAllWorktrees(repoRoot, env).filter((wt) => wt.managed);
}

/** Safely adopts an existing non-main, non-prunable git worktree (managed or hand-created) into a chat record. */
function adoptWorktree({ repoRoot, path: dir, env = process.env }: Record<string, any> = {}) {
  if (!dir) throw new Error('Worktree path is required.');
  const repo = repoTopLevel(repoRoot, env);
  const all = listAllWorktrees(repo, env);
  const targetFold = fold(realPath(dir));
  const hit = all.find((wt) => fold(realPath(wt.path)) === targetFold);
  if (!hit) throw new Error(`Folder is not a registered git worktree of this repository (${dir}).`);
  if (hit.isMain) throw new Error('The main repository checkout cannot be adopted as a secondary worktree.');
  if (hit.prunable || hit.missing) throw new Error('This worktree folder is missing or prunable.');
  const commonA = fold(realPath(repoCommonDir(repo, env)));
  const commonB = fold(realPath(repoCommonDir(hit.path, env)));
  if (commonA !== commonB) throw new Error('Worktree belongs to a different git repository.');
  return {
    path: hit.path,
    branch: hit.branch || (hit.head ? `detached@${hit.head.slice(0, 7)}` : 'HEAD'),
    base: hit.head || 'HEAD',
    baseCommit: hit.head || null,
    repoRoot: all[0]?.path || repo,
    managed: hit.managed,
    detached: Boolean(hit.detached),
    adoptedAt: new Date().toISOString(),
  };
}

/** Forgets worktrees whose folder was deleted by hand, so `git worktree list` has no stale entry. */
function pruneStale(repoRoot, env = process.env) { git(repoTopLevel(repoRoot, env), ['worktree', 'prune'], { env }); }

/** A Dot result is committed before the UI opens. Older tasks have no stored base. */
async function reviewBase(wanted, repoRoot, diffBase, fallback) {
  if (!/^dots\/[a-f0-9]{8}$/i.test(wanted.branch || '')) return fallback || 'HEAD';
  const read = async (...args) => (await gitAsync(wanted.path, args, { readOnly: true })).trim();
  if (/^[a-f0-9]{40,64}$/i.test(diffBase || '')) {
    await read('merge-base', '--is-ancestor', diffBase, 'HEAD');
    return diffBase;
  }
  // Old patch worktrees end with one local Dot commit, possibly on top of a WIP snapshot.
  if ((await read('log', '-1', '--format=%B')).includes('Dots task ')) return read('rev-parse', 'HEAD^');
  const current = (await gitAsync(repoRoot, ['rev-parse', 'HEAD'], { readOnly: true })).trim();
  return read('merge-base', current, 'HEAD');
}

module.exports = {
  reviewBase,
  DEFAULT_SETUP,
  managedRoot,
  slugify,
  realPath,
  isUnder,
  createWorktree,
  createWorktreeAsync,
  worktreeStatus,
  worktreeStatusAsync,
  changesAgainstBase,
  removeWorktree,
  removeWorktreeAsync,
  listAllWorktrees,
  listAllWorktreesAsync,
  listManaged,
  adoptWorktree,
  pruneStale,
  dirtyFiles,
};
