'use strict';

// Hub-backed WIP code handoff: transfers secret-filtered uncommitted edits between machines
// via clanker/nodes.wip (Rust) with a seamless direct clanker/hub.shelf + local git fallback
// when local clankerd has not been rebuilt yet.
//
// Safety invariants:
// - Auto-apply ONLY writes when the local working tree is completely clean AND HEAD matches base.
// - All writes are atomic (git merge-tree conflict check before touching disk) and record a
//   refs/clanker/wip/<chatId>/undo commit so one-click Undo restores the exact prior state.
// - Secret-looking paths (.env, private keys, credentials) are never snapshotted or uploaded.

const { execFile } = require('node:child_process') as typeof import('node:child_process');
const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { repairGitConfigEnv } = require('./git-env.ts');
const { managedRoot, slugify, DEFAULT_SETUP } = require('./chat-worktree.ts');

type Json = Record<string, any>;

const MAX_WIP_BUNDLE_BYTES = 6 * 1024 * 1024;
const MAX_UNTRACKED_BYTES = 50 * 1024 * 1024;
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

const isCommitId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(id);
const isValidChatId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128 && /^[\w-]+$/.test(id);
const codeOf = (error: unknown): string => String((error as { code?: unknown } | null)?.code || '');

/** Mirrors clanker_core::code_transfer::looks_secret so the TS fallback enforces identical exclusions. */
function looksSecret(relPath: string): boolean {
  const norm = String(relPath || '').replace(/\\/g, '/').toLowerCase();
  const base = norm.split('/').pop() || '';
  if (!base) return false;
  if (base === '.env' || base.startsWith('.env.')) {
    return !/\.(example|sample|template|dist|defaults?)$/.test(base);
  }
  if (/\.(pem|key|p12|pfx|jks|keystore|kdbx|age|gpg|asc)$/.test(base)) return true;
  if (/^(id_rsa|id_dsa|id_ecdsa|id_ed25519|authorized_keys|known_hosts|\.npmrc|\.netrc|\.pypirc|\.git-credentials)$/.test(base)) return true;
  if (/(^|[._-])(secret|secrets|credential|credentials|token|tokens|apikey|api_key|private[_-]?key|service[_-]?account)([._-]|$)/.test(base) && !/\.(example|sample|template|md|txt|test|spec)\b/.test(base)) {
    return true;
  }
  return false;
}

function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', ...extra };
  repairGitConfigEnv(env);
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE']) {
    if (!(key in extra)) delete env[key];
  }
  if (!('GIT_INDEX_FILE' in extra)) delete env.GIT_INDEX_FILE;
  return env;
}

function gitExec(cwd: string, args: string[], opts: { extra?: Record<string, string>; input?: string | Buffer; encoding?: BufferEncoding | 'buffer' } = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = execFile('git', [...NO_HOOKS, ...args], {
      cwd,
      encoding: opts.encoding === 'buffer' ? 'buffer' : (opts.encoding || 'utf8'),
      timeout: 60_000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      env: gitEnv(opts.extra),
    }, (error, stdout, stderr) => {
      if (error) {
        const errText = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr || '');
        const wrapped: any = new Error((errText || error.message || `git ${args[0]} failed`).trim());
        wrapped.code = (error as any).code;
        wrapped.stdout = stdout;
        wrapped.stderr = errText;
        reject(wrapped);
        return;
      }
      resolve(stdout);
    });
    if (opts.input !== undefined && child.stdin) {
      child.stdin.end(opts.input);
    }
  });
}

async function gitOk(cwd: string, args: string[]): Promise<boolean> {
  try { await gitExec(cwd, args); return true; } catch { return false; }
}

async function repoRoot(dir: string): Promise<string> {
  return path.resolve(String(await gitExec(dir, ['rev-parse', '--show-toplevel'])).trim());
}

async function headCommit(root: string): Promise<string | null> {
  try {
    const out = String(await gitExec(root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])).trim();
    return isCommitId(out) ? out : null;
  } catch {
    return null;
  }
}

async function parsePorcelain(root: string): Promise<{ tracked: string[]; untracked: string[]; files: string[]; changed: number }> {
  const raw = String(await gitExec(root, ['status', '--porcelain', '-z', '--untracked-files=normal']));
  const parts = raw.split('\0');
  const tracked: string[] = [];
  const untracked: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry || entry.length < 4 || entry[2] !== ' ') continue;
    const xy = entry.slice(0, 2);
    const file = entry.slice(3);
    if (/[RC]/.test(xy)) i++; // porcelain -z follows rename/copy with original path
    if (xy === '??') untracked.push(file);
    else tracked.push(file);
  }
  const files = [...tracked, ...untracked].slice(0, 12);
  return { tracked, untracked, files, changed: tracked.length + untracked.length };
}

function wipSnapshotRef(chatId: string): string { return `refs/clanker/wip/${chatId}/snapshot`; }
function wipUndoRef(chatId: string): string { return `refs/clanker/wip/${chatId}/undo`; }

function tempPath(label: string): string {
  return path.join(os.tmpdir(), `clanker-${label}-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
}

/** Creates a loose snapshot commit of the working tree without touching index/HEAD/files. */
async function createSnapshotCommit(root: string, { filterSecrets = false, message = 'Clanker: WIP handoff' } = {}): Promise<{ commit: string; tree: string; head: string; branch: string | null; skipped: Array<{ path: string; reason: string }> }> {
  const head = await headCommit(root);
  if (!head) throw new Error('This repository has no commits yet.');
  let branch: string | null = null;
  try { branch = String(await gitExec(root, ['branch', '--show-current'])).trim() || null; } catch { /* detached */ }

  const tmpIndex = tempPath('wip-index');
  const extra = { GIT_INDEX_FILE: tmpIndex };
  const skipped: Array<{ path: string; reason: string }> = [];
  try {
    await gitExec(root, ['read-tree', head], { extra });
    const modifiedRaw = String(await gitExec(root, ['ls-files', '--modified', '--deleted', '-z']));
    const modified = modifiedRaw.split('\0').filter(Boolean);
    const untrackedRaw = String(await gitExec(root, ['ls-files', '--others', '--exclude-standard', '-z']));
    const untracked = untrackedRaw.split('\0').filter(Boolean);

    const toAdd: string[] = [];
    const toRemove: string[] = [];
    for (const file of modified) {
      if (filterSecrets && looksSecret(file)) {
        skipped.push({ path: file, reason: 'secret' });
        continue;
      }
      const full = path.join(root, file);
      if (fs.existsSync(full)) toAdd.push(file);
      else toRemove.push(file);
    }
    for (const file of untracked) {
      if (filterSecrets && looksSecret(file)) {
        skipped.push({ path: file, reason: 'secret' });
        continue;
      }
      const full = path.join(root, file);
      try {
        const stat = fs.lstatSync(full);
        if (stat.isDirectory()) continue;
        if (stat.size > MAX_UNTRACKED_BYTES) {
          skipped.push({ path: file, reason: 'large' });
          continue;
        }
      } catch {
        continue;
      }
      toAdd.push(file);
    }

    if (toRemove.length) {
      await gitExec(root, ['update-index', '--remove', '-z', '--stdin'], { extra, input: `${toRemove.join('\0')}\0` });
    }
    if (toAdd.length) {
      // Stage in chunks to avoid huge arg/stdin spikes.
      for (let i = 0; i < toAdd.length; i += 200) {
        const chunk = toAdd.slice(i, i + 200);
        await gitExec(root, ['update-index', '--add', '--replace', '-z', '--stdin'], { extra, input: `${chunk.join('\0')}\0` });
      }
    }

    const tree = String(await gitExec(root, ['write-tree'], { extra })).trim();
    const headTree = String(await gitExec(root, ['rev-parse', `${head}^{tree}`])).trim();
    if (tree === headTree) {
      return { commit: head, tree, head, branch, skipped };
    }
    const commit = String(await gitExec(root, ['commit-tree', tree, '-p', head, '-m', message], {
      extra: {
        ...extra,
        GIT_AUTHOR_NAME: 'Clanker',
        GIT_AUTHOR_EMAIL: 'clanker@local',
        GIT_COMMITTER_NAME: 'Clanker',
        GIT_COMMITTER_EMAIL: 'clanker@local',
      },
    })).trim();
    return { commit, tree, head, branch, skipped };
  } finally {
    try { fs.rmSync(tmpIndex, { force: true }); } catch { /* gone */ }
  }
}

/** Computes 3-way merged tree using `git merge-tree --write-tree` without touching the working tree. */
async function mergeTree(root: string, base: string, ours: string, theirs: string): Promise<{ tree: string; conflicts: string[] }> {
  try {
    const out = String(await gitExec(root, ['merge-tree', '--write-tree', '--name-only', `--merge-base=${base}`, ours, theirs]));
    const tree = out.split(/\r?\n/)[0]?.trim() || '';
    return { tree, conflicts: [] };
  } catch (error: any) {
    const out = String(error?.stdout || '');
    const lines = out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const tree = isCommitId(lines[0]) ? lines[0] : '';
    const conflicts = lines.slice(1).filter((line) => !line.startsWith('CONFLICT ') && !line.startsWith('Auto-merging '));
    if (tree) return { tree, conflicts: conflicts.length ? conflicts : ['Working tree has overlapping edits'] };
    throw error;
  }
}

async function diffTreePaths(root: string, fromTree: string, toTree: string): Promise<Array<{ status: string; path: string }>> {
  if (fromTree === toTree) return [];
  const raw = String(await gitExec(root, ['diff-tree', '-r', '--name-status', '-z', '--no-renames', fromTree, toTree]));
  const parts = raw.split('\0').filter(Boolean);
  const out: Array<{ status: string; path: string }> = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const code = parts[i][0];
    const status = code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified';
    out.push({ status, path: parts[i + 1] });
  }
  return out;
}

/** Materializes the file differences between `fromTree` and `toTree` into `root`, leaving HEAD & index untouched. */
async function writeTreeDelta(root: string, toTree: string, changed: Array<{ status: string; path: string }>): Promise<void> {
  for (const item of changed) {
    const full = path.join(root, item.path);
    if (item.status === 'deleted') {
      try { fs.rmSync(full, { force: true }); } catch { /* already gone */ }
      continue;
    }
    const modeInfo = String(await gitExec(root, ['ls-tree', '-z', toTree, '--', item.path])).split('\0')[0] || '';
    const mode = modeInfo.split(' ')[0] || '100644';
    const data: Buffer = await gitExec(root, ['cat-file', 'blob', `${toTree}:${item.path}`], { encoding: 'buffer' });
    fs.mkdirSync(path.dirname(full), { recursive: true });
    if (mode === '120000') {
      try { fs.rmSync(full, { force: true }); } catch { /* replace */ }
      fs.symlinkSync(data.toString('utf8'), full);
    } else {
      fs.writeFileSync(full, data);
      if (process.platform !== 'win32' && mode === '100755') {
        try { fs.chmodSync(full, 0o755); } catch { /* ignore */ }
      }
    }
  }
}

async function resolveRef(root: string, ref: string): Promise<string | null> {
  try {
    const out = String(await gitExec(root, ['rev-parse', '--verify', '-q', ref])).trim();
    return isCommitId(out) ? out : null;
  } catch {
    return null;
  }
}

async function applyFallback({ nodes, nodeId, chatId, dir, auto = false, marks = false }: Json): Promise<Json> {
  const root = await repoRoot(dir);
  const fetched = await nodes.link(nodeId).call('clanker/hub.shelf', { op: 'getWip', id: chatId });
  if (!fetched?.found || !fetched.meta || !fetched.bundle) return { status: 'missing' };
  const meta = fetched.meta;
  const raw = Buffer.from(String(fetched.bundle), 'base64');
  if (!raw.length || raw.length > MAX_WIP_BUNDLE_BYTES) throw new Error('Invalid WIP bundle size from hub.');

  const localHead = await headCommit(root);
  const status = await parsePorcelain(root);
  if (!await gitOk(root, ['cat-file', '-e', `${meta.base}^{commit}`])) {
    return { status: 'skipped', reason: 'missing_base', meta, head: localHead };
  }
  if (auto) {
    if (status.changed > 0) {
      return { status: 'skipped', reason: 'dirty', meta, head: localHead, localChanged: status.changed };
    }
    if (localHead !== meta.base) {
      return { status: 'skipped', reason: 'different_commit', meta, head: localHead };
    }
  }

  const bundleFile = tempPath('wip-bundle');
  try {
    fs.writeFileSync(bundleFile, raw);
    await gitExec(root, ['bundle', 'unbundle', bundleFile]);
    await gitExec(root, ['update-ref', wipSnapshotRef(chatId), meta.commit]);
  } finally {
    try { fs.rmSync(bundleFile, { force: true }); } catch { /* gone */ }
  }

  const here = await createSnapshotCommit(root, { filterSecrets: false, message: 'Clanker: folder before WIP handoff' });
  const { tree: merged, conflicts } = await mergeTree(root, meta.base, here.commit, meta.commit);
  if (conflicts.length && !marks) {
    return { status: 'conflicts', applied: false, conflicts, changed: [], meta, commit: meta.commit, base: meta.base };
  }
  const changed = await diffTreePaths(root, here.tree, merged);
  if (!changed.length) {
    return { status: 'applied', applied: true, changed: [], conflicts, hasUndo: false, commit: meta.commit, base: meta.base, meta };
  }
  const afterCommit = String(await gitExec(root, ['commit-tree', merged, '-p', here.commit, '-m', 'Clanker: folder after WIP handoff'], {
    extra: {
      GIT_AUTHOR_NAME: 'Clanker',
      GIT_AUTHOR_EMAIL: 'clanker@local',
      GIT_COMMITTER_NAME: 'Clanker',
      GIT_COMMITTER_EMAIL: 'clanker@local',
    },
  })).trim();
  await gitExec(root, ['update-ref', wipUndoRef(chatId), afterCommit]);
  try {
    await writeTreeDelta(root, merged, changed);
  } catch (error) {
    try { await gitExec(root, ['update-ref', '-d', wipUndoRef(chatId)]); } catch { /* ignore */ }
    throw error;
  }
  return { status: 'applied', applied: true, changed, conflicts, hasUndo: true, commit: meta.commit, base: meta.base, meta };
}

async function undoFallback({ chatId, dir }: Json): Promise<Json> {
  const root = await repoRoot(dir);
  const undoRef = wipUndoRef(chatId);
  const applied = await resolveRef(root, undoRef);
  if (!applied) throw new Error('There is no WIP handoff to undo.');
  const before = String(await gitExec(root, ['rev-parse', '--verify', `${applied}^1`])).trim();
  const here = await createSnapshotCommit(root, { filterSecrets: false, message: 'Clanker: folder before WIP undo' });
  const { tree: restored, conflicts } = await mergeTree(root, applied, here.commit, before);
  if (conflicts.length) {
    return { applied: false, changed: [], conflicts };
  }
  const changed = await diffTreePaths(root, here.tree, restored);
  await writeTreeDelta(root, restored, changed);
  try { await gitExec(root, ['update-ref', '-d', undoRef]); } catch { /* ignore */ }
  return { applied: true, changed, conflicts: [] };
}

async function uploadFallback({ nodes, nodeId, chatId, dir, device = '' }: Json): Promise<Json> {
  const root = await repoRoot(dir);
  const status = await parsePorcelain(root);
  if (status.changed === 0) {
    try { await nodes.link(nodeId).call('clanker/hub.shelf', { op: 'clearWip', id: chatId }); } catch { /* older hub */ }
    return { stored: false, clean: true };
  }
  const snap = await createSnapshotCommit(root, { filterSecrets: true, message: 'Clanker: WIP handoff' });
  if (snap.commit === snap.head) {
    return { stored: false, skipped: snap.skipped };
  }
  const bundleFile = tempPath('wip-out');
  const tempRef = `refs/clanker/wip/send-${crypto.randomBytes(6).toString('hex')}`;
  try {
    await gitExec(root, ['update-ref', tempRef, snap.commit]);
    await gitExec(root, ['bundle', 'create', bundleFile, `^${snap.head}`, tempRef]);
    const raw = fs.readFileSync(bundleFile);
    if (!raw.length || raw.length > MAX_WIP_BUNDLE_BYTES) {
      return { stored: false, reason: 'too_large', bytes: raw.length };
    }
    const res = await nodes.link(nodeId).call('clanker/hub.shelf', {
      op: 'putWip',
      id: chatId,
      base: snap.head,
      commit: snap.commit,
      branch: snap.branch,
      device: device || os.hostname(),
      computer: os.hostname(),
      files: status.files,
      skipped: snap.skipped,
      bundle: raw.toString('base64'),
      at: Date.now(),
    });
    return { stored: Boolean(res?.stored), commit: snap.commit, base: snap.head, bytes: raw.length, files: status.files, skipped: snap.skipped };
  } finally {
    try { await gitExec(root, ['update-ref', '-d', tempRef]); } catch { /* gone */ }
    try { fs.rmSync(bundleFile, { force: true }); } catch { /* gone */ }
  }
}

async function pickWorktreeSlot(root: string, chatId: string, title: string): Promise<{ worktreeDir: string; branch: string }> {
  const parent = path.join(managedRoot(), slugify(path.basename(root)));
  fs.mkdirSync(parent, { recursive: true });
  const stem = `handoff-${slugify(title || chatId).slice(0, 28)}`;
  const hasBranch = (name: string) => gitOk(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]);
  let slug = stem;
  let branch = `clanker/${slug}`;
  for (let n = 1; fs.existsSync(path.join(parent, slug)) || await hasBranch(branch); n++) {
    const suffix = `${String(chatId).replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase() || n}${n > 1 ? `-${n}` : ''}`;
    slug = `${stem}-${suffix}`;
    branch = `clanker/${slug}`;
  }
  return { worktreeDir: path.join(parent, slug), branch };
}

async function linkIgnoredEssentials(repo: string, target: string, setup: string[] = DEFAULT_SETUP): Promise<string[]> {
  const linked: string[] = [];
  for (const name of setup) {
    const from = path.join(repo, name);
    const to = path.join(target, name);
    if (!name || name.includes('..') || path.isAbsolute(name) || !fs.existsSync(from) || fs.existsSync(to)) continue;
    if (!await gitOk(repo, ['check-ignore', '-q', '--', name])) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(from, to, fs.statSync(from).isDirectory() ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file');
    linked.push(name);
  }
  return linked;
}

async function worktreeFallback({ nodes, nodeId, chatId, dir, worktreeDir, branch }: Json): Promise<Json> {
  const root = await repoRoot(dir);
  const fetched = await nodes.link(nodeId).call('clanker/hub.shelf', { op: 'getWip', id: chatId });
  if (!fetched?.found || !fetched.meta || !fetched.bundle) return { status: 'missing' };
  const meta = fetched.meta;
  const raw = Buffer.from(String(fetched.bundle), 'base64');
  if (!raw.length || raw.length > MAX_WIP_BUNDLE_BYTES) throw new Error('Invalid WIP bundle size from hub.');
  if (!await gitOk(root, ['cat-file', '-e', `${meta.base}^{commit}`])) {
    return { status: 'skipped', reason: 'missing_base', meta };
  }
  const bundleFile = tempPath('wip-wt');
  try {
    fs.writeFileSync(bundleFile, raw);
    await gitExec(root, ['bundle', 'unbundle', bundleFile]);
    await gitExec(root, ['update-ref', wipSnapshotRef(chatId), meta.commit]);
  } finally {
    try { fs.rmSync(bundleFile, { force: true }); } catch { /* gone */ }
  }
  await gitExec(root, ['worktree', 'add', '-q', '-B', branch, worktreeDir, meta.commit]);
  if (meta.base !== meta.commit) {
    await gitExec(worktreeDir, ['reset', '-q', '--mixed', meta.base]);
  }
  return { status: 'worktree', created: true, path: worktreeDir, branch, base: meta.base, commit: meta.commit, meta };
}

/** Applies a hub WIP snapshot (auto-apply enforces clean tree + matching base commit). */
async function wipApply({ nodes, nodeId, chatId, dir, auto = false, marks = false }: Json): Promise<Json> {
  if (!nodeId || !isValidChatId(chatId) || !dir) return { status: 'skipped', reason: 'invalid' };
  try {
    return await nodes.call('clanker/nodes.wip', { op: 'apply', nodeId, chatId, dir, auto, marks });
  } catch (error) {
    if (codeOf(error) !== 'UNKNOWN_METHOD') throw error;
    return applyFallback({ nodes, nodeId, chatId, dir, auto, marks });
  }
}

/** Undoes the last applied WIP handoff for a chat, preserving edits made since. */
async function wipUndo({ nodes, nodeId, chatId, dir }: Json): Promise<Json> {
  if (!isValidChatId(chatId) || !dir) throw new Error('Missing chat or folder for undo.');
  try {
    return await nodes.call('clanker/nodes.wip', { op: 'undo', nodeId: nodeId || '', chatId, dir });
  } catch (error) {
    if (codeOf(error) !== 'UNKNOWN_METHOD') throw error;
    return undoFallback({ chatId, dir });
  }
}

/** Uploads the current folder's secret-filtered WIP snapshot to the hub shelf. */
async function wipUpload({ nodes, nodeId, chatId, dir, device = '' }: Json): Promise<Json> {
  if (!nodeId || !isValidChatId(chatId) || !dir) return { stored: false };
  try {
    return await nodes.call('clanker/nodes.wip', { op: 'upload', nodeId, chatId, dir, device });
  } catch (error) {
    if (codeOf(error) !== 'UNKNOWN_METHOD') throw error;
    return uploadFallback({ nodes, nodeId, chatId, dir, device });
  }
}

/** Checks out the hub WIP snapshot into a fresh managed worktree and links ignored essentials. */
async function wipWorktree({ nodes, nodeId, chatId, dir, title = '', setup = DEFAULT_SETUP }: Json): Promise<Json> {
  if (!nodeId || !isValidChatId(chatId) || !dir) return { status: 'skipped', reason: 'invalid' };
  const root = await repoRoot(dir);
  const { worktreeDir, branch } = await pickWorktreeSlot(root, chatId, title);
  let res: Json;
  try {
    res = await nodes.call('clanker/nodes.wip', { op: 'worktree', nodeId, chatId, dir, worktreeDir, branch });
  } catch (error) {
    if (codeOf(error) !== 'UNKNOWN_METHOD') throw error;
    res = await worktreeFallback({ nodes, nodeId, chatId, dir, worktreeDir, branch });
  }
  if (res?.status === 'worktree' && res.path) {
    const linked = await linkIgnoredEssentials(root, res.path, setup);
    return {
      ...res,
      worktree: {
        path: res.path,
        branch: res.branch || branch,
        base: res.base,
        baseCommit: res.base,
        repoRoot: root,
        managed: true,
        linked,
      },
    };
  }
  return res;
}

module.exports = {
  wipApply,
  wipUndo,
  wipUpload,
  wipWorktree,
  looksSecret,
  parsePorcelain,
  createSnapshotCommit,
  MAX_WIP_BUNDLE_BYTES,
};
