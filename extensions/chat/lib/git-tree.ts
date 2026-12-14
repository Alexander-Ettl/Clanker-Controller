'use strict';

// Unified Git + Conversation Tree engine (Onshape "Versions and history" model).
// - All Git reads are async (`execFile`) with `GIT_OPTIONAL_LOCKS=0` and `repairGitConfigEnv` on a cloned env.
// - Mutations are serialized per repoRoot and synced with VS Code's built-in `vscode.git` API v1 when present,
//   while still working seamlessly when VS Code has no workspace folder open.

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { execFile } = require('node:child_process') as typeof import('node:child_process');
const { repairGitConfigEnv } = require('./git-env.js') as {
  repairGitConfigEnv: (env: NodeJS.ProcessEnv) => void;
};
const chatWorktree = require('./chat-worktree.js') as {
  managedRoot: (env?: NodeJS.ProcessEnv) => string;
  isUnder: (target: string, root: string) => boolean;
  worktreeStatusAsync: (opts: { path: string }) => Promise<{ dirty: number }>;
};

const DEFAULT_PAGE_SIZE = 250;
const MAX_BUFFER = 16 * 1024 * 1024;
const repoLocks = new Map<string, Promise<unknown>>();

interface WorktreeInfo {
  path: string;
  head: string;
  branch: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
  isMain: boolean;
  missing: boolean;
  managed: boolean;
}

interface LaneEdge {
  fromLane: number;
  toLane: number;
  colorIndex: number;
}

interface PassingLane {
  lane: number;
  colorIndex: number;
}

interface CommitLaneRow {
  sha: string;
  lane: number;
  colorIndex: number;
  inEdges: LaneEdge[];
  outEdges: LaneEdge[];
  passingLanes: PassingLane[];
}

function gitEnv(baseEnv: NodeJS.ProcessEnv = process.env, { readOnly = true }: { readOnly?: boolean } = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  repairGitConfigEnv(env);
  if (readOnly) env.GIT_OPTIONAL_LOCKS = '0';
  return env;
}

function execGit(
  cwd: string,
  args: string[],
  { readOnly = true, timeout = 15000, env = process.env }: { readOnly?: boolean; timeout?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, encoding: 'utf8', timeout, maxBuffer: MAX_BUFFER, windowsHide: true, env: gitEnv(env, { readOnly }) },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || stdout || error.message || '').trim();
          const wrapped = new Error(detail || `git ${args[0]} failed`) as Error & { code?: unknown; stderr?: string };
          wrapped.code = (error as any).code;
          wrapped.stderr = stderr;
          reject(wrapped);
          return;
        }
        resolve(stdout);
      },
    );
  });
}

/** Per-repository async mutex keyed by canonical git common dir (serializes across linked worktrees too). */
function withRepoLock<T>(repoRoot: string, fn: () => Promise<T>): Promise<T> {
  const key = canonicalCommonDir(repoRoot);
  const previous = repoLocks.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(fn);
  const tracked = next.finally(() => { if (repoLocks.get(key) === tracked) repoLocks.delete(key); });
  repoLocks.set(key, tracked);
  return next;
}

function canonicalPath(dir: string | null | undefined): string {
  if (!dir) return '';
  try { return fs.realpathSync(dir); } catch { return path.resolve(dir); }
}

function canonicalCommonDir(dir: string | null | undefined): string {
  const base = canonicalPath(dir);
  if (!base) return '';
  try {
    const dotGit = path.join(base, '.git');
    if (fs.existsSync(dotGit) && fs.statSync(dotGit).isFile()) {
      const content = fs.readFileSync(dotGit, 'utf8');
      const m = /^gitdir:\s*(.+)$/m.exec(content);
      if (m) {
        const gitDir = path.resolve(base, m[1].trim());
        const commondirFile = path.join(gitDir, 'commondir');
        if (fs.existsSync(commondirFile)) {
          return canonicalPath(path.resolve(gitDir, fs.readFileSync(commondirFile, 'utf8').trim()));
        }
        return canonicalPath(gitDir);
      }
    }
  } catch { /* fall back to canonical worktree path */ }
  return base;
}

/** Soft-binds VS Code's built-in `vscode.git` API v1 (no extensionDependencies required). */
async function getVscodeGitApi(vscode: any): Promise<any> {
  try {
    const ext = vscode?.extensions?.getExtension?.('vscode.git');
    if (!ext) return null;
    if (!ext.isActive) await ext.activate();
    const api = ext.exports?.getAPI?.(1);
    return api || null;
  } catch { return null; }
}

async function findVscodeRepo(vscode: any, repoRoot: string): Promise<{ api: any; repo: any }> {
  const api = await getVscodeGitApi(vscode);
  if (!api || !Array.isArray(api.repositories)) return { api, repo: null };
  const target = canonicalPath(repoRoot);
  const repo = api.repositories.find((r: any) => canonicalPath(r?.rootUri?.fsPath) === target) || null;
  return { api, repo };
}

async function refreshVscodeRepo(vscode: any, repoRoot: string): Promise<boolean> {
  const { repo } = await findVscodeRepo(vscode, repoRoot);
  if (repo && typeof repo.status === 'function') {
    try { await repo.status(); } catch { /* best effort */ }
  }
  return Boolean(repo);
}

/** Fast async HEAD/repo probe for tagging new chat forks and turns. */
async function readHead(cwd: string | null | undefined): Promise<{
  isGit: boolean;
  repoRoot: string | null;
  branch: string | null;
  sha: string | null;
  detached: boolean;
}> {
  if (!cwd || !fs.existsSync(cwd)) return { isGit: false, repoRoot: null, branch: null, sha: null, detached: false };
  try {
    const rootOut = await execGit(cwd, ['rev-parse', '--show-toplevel']);
    const repoRoot = rootOut.trim();
    if (!repoRoot) return { isGit: false, repoRoot: null, branch: null, sha: null, detached: false };
    let branch: string | null = null;
    let sha: string | null = null;
    let detached = false;
    try {
      const ref = (await execGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      if (ref === 'HEAD') detached = true;
      else branch = ref;
    } catch { /* unborn branch (fresh git init with 0 commits) */ }
    if (!branch && !detached) {
      try {
        const sym = (await execGit(repoRoot, ['symbolic-ref', '--short', 'HEAD'])).trim();
        if (sym) branch = sym;
      } catch { /* ignore */ }
    }
    try {
      sha = (await execGit(repoRoot, ['rev-parse', 'HEAD'])).trim() || null;
    } catch { /* unborn repo */ }
    return { isGit: true, repoRoot, branch, sha, detached };
  } catch {
    return { isGit: false, repoRoot: null, branch: null, sha: null, detached: false };
  }
}

/** Parses `git status --porcelain=v1 -z` into [{ status, staged, unstaged, path }]. */
function parsePorcelainZ(out: string): Array<{ status: string; staged: boolean; unstaged: boolean; path: string }> {
  const entries: Array<{ status: string; staged: boolean; unstaged: boolean; path: string }> = [];
  const parts = String(out || '').split('\0');
  for (let i = 0; i < parts.length; i++) {
    const item = parts[i];
    if (item.length < 4) continue;
    const x = item[0];
    const y = item[1];
    const file = item.slice(3);
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++; // skip original rename path
    const code = (x === '?' && y === '?') ? 'A' : (x !== ' ' ? x : y);
    entries.push({ status: code, staged: x !== ' ' && x !== '?', unstaged: y !== ' ', path: file });
  }
  return entries;
}

/** Parses `git worktree list --porcelain` output including locked, prunable, bare, missing, managed, and isMain flags. */
function parseWorktrees(out: string, env: NodeJS.ProcessEnv = process.env): WorktreeInfo[] {
  let root: string | null = null;
  try { root = chatWorktree.managedRoot(env); } catch { /* synced env */ }
  const result: WorktreeInfo[] = [];
  let current: {
    path: string;
    head: string;
    branch: string | null;
    detached: boolean;
    bare: boolean;
    locked: boolean;
    prunable: boolean;
  } | null = null;
  const finish = () => {
    if (!current) return;
    const isMain = result.length === 0;
    const missing = !fs.existsSync(current.path);
    const managed = Boolean(root && !isMain && chatWorktree.isUnder(current.path, root));
    result.push({ ...current, isMain, missing, managed });
    current = null;
  };
  for (const raw of String(out || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { finish(); continue; }
    if (line.startsWith('worktree ')) {
      finish();
      current = { path: path.resolve(line.slice(9).trim()), head: '', branch: null, detached: false, bare: false, locked: false, prunable: false };
    } else if (current && line.startsWith('HEAD ')) {
      current.head = line.slice(5).trim();
    } else if (current && line.startsWith('branch ')) {
      current.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
    } else if (current && line === 'detached') {
      current.detached = true;
    } else if (current && line === 'bare') {
      current.bare = true;
    } else if (current && line.startsWith('locked')) {
      current.locked = true;
    } else if (current && line.startsWith('prunable')) {
      current.prunable = true;
    }
  }
  finish();
  return result;
}

/**
 * Deterministic Onshape-style DAG lane assignment for topological (newest-first) commits.
 * - Pins the active/primary first-parent spine (`headSha` or `mainSha`) to lane 0.
 * - Compacts dead lanes immediately so parallel branches stay narrow and readable.
 * - Returns per-row `{ lane, colorIndex, edges, passingLanes, maxLane }`.
 */
function computeLanes(
  commits: Array<{ sha: string; parents?: string[] }>,
  { headSha = null, mainSha = null }: { headSha?: string | null; mainSha?: string | null } = {},
): { rows: CommitLaneRow[]; maxLane: number } {
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  // Precompute lane-0 spine along first-parent pointers from headSha (or mainSha, or commits[0]).
  const spine = new Set<string>();
  let cur: string | null = headSha && bySha.has(headSha) ? headSha : (mainSha && bySha.has(mainSha) ? mainSha : commits[0]?.sha || null);
  while (cur && !spine.has(cur)) {
    spine.add(cur);
    cur = bySha.get(cur)?.parents?.[0] || null;
  }

  const lanes: (string | null)[] = [];
  const laneColors: number[] = [];
  let nextColor = 1; // 0 is reserved for lane 0 (primary accent)
  let maxLane = 0;

  const findFreeLane = (minIndex: number = 1): number => {
    for (let i = minIndex; i < lanes.length; i++) if (lanes[i] === null) return i;
    lanes.push(null);
    laneColors.push(0);
    return lanes.length - 1;
  };

  const layout: CommitLaneRow[] = [];
  for (const commit of commits) {
    let lane = -1;
    let colorIndex = 0;
    const isSpine = spine.has(commit.sha);

    // Collect every active lane currently pointing to this commit (incoming branches converging here).
    const incoming: PassingLane[] = [];
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] === commit.sha) incoming.push({ lane: i, colorIndex: laneColors[i] });
    }

    if (isSpine) {
      lane = 0;
      if (lanes.length === 0) { lanes.push(commit.sha); laneColors.push(0); }
      colorIndex = 0;
    } else if (incoming.length) {
      lane = incoming[0].lane;
      colorIndex = incoming[0].colorIndex;
    } else {
      lane = findFreeLane(1);
      colorIndex = nextColor++;
      laneColors[lane] = colorIndex;
    }

    // Snapshot passing-through lanes (lanes active BEFORE this row that do not terminate here).
    const passingLanes: PassingLane[] = [];
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] && lanes[i] !== commit.sha && i !== lane) {
        passingLanes.push({ lane: i, colorIndex: laneColors[i] });
      }
    }

    // Edges arriving from above into this node (if multiple lanes expected this commit, they merge/converge here).
    const inEdges: LaneEdge[] = [];
    for (const src of incoming) {
      inEdges.push({ fromLane: src.lane, toLane: lane, colorIndex: src.colorIndex });
      if (src.lane !== lane) { lanes[src.lane] = null; laneColors[src.lane] = 0; }
    }

    // Clear this commit from its own lane before assigning parents.
    lanes[lane] = null;

    // Assign outgoing edges to parents (first parent keeps lane unless parent is already expected elsewhere).
    const outEdges: LaneEdge[] = [];
    const parents = commit.parents || [];
    for (let pIdx = 0; pIdx < parents.length; pIdx++) {
      const pSha = parents[pIdx];
      const parentIsSpine = spine.has(pSha);
      const existingLane = lanes.indexOf(pSha);
      let targetLane: number;
      let edgeColor: number;

      if (parentIsSpine) {
        targetLane = 0;
        if (lanes.length === 0) { lanes.push(null); laneColors.push(0); }
        lanes[0] = pSha;
        laneColors[0] = 0;
        edgeColor = isSpine ? 0 : colorIndex;
      } else if (existingLane >= 0) {
        targetLane = existingLane;
        edgeColor = pIdx === 0 ? colorIndex : laneColors[existingLane];
      } else if (pIdx === 0 && lanes[lane] === null) {
        targetLane = lane;
        lanes[targetLane] = pSha;
        laneColors[targetLane] = colorIndex;
        edgeColor = colorIndex;
      } else {
        targetLane = findFreeLane(1);
        edgeColor = nextColor++;
        lanes[targetLane] = pSha;
        laneColors[targetLane] = edgeColor;
      }
      outEdges.push({ fromLane: lane, toLane: targetLane, colorIndex: edgeColor });
    }

    // Trim trailing empty lanes to keep graph width compact.
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop();
      laneColors.pop();
    }

    const rowMax = Math.max(
      lane,
      ...passingLanes.map((l) => l.lane),
      ...inEdges.map((e) => Math.max(e.fromLane, e.toLane)),
      ...outEdges.map((e) => Math.max(e.fromLane, e.toLane)),
      0,
    );
    if (rowMax > maxLane) maxLane = rowMax;

    layout.push({ sha: commit.sha, lane, colorIndex, inEdges, outEdges, passingLanes });
  }

  return { rows: layout, maxLane };
}

/**
 * Loads the unified Git + Conversation Tree payload for a project directory.
 * Always async; caps commits per page to stay instant on 5,000+ commit repos.
 */
async function loadTree({
  workspaceDir,
  chats = [],
  currentChatId = null,
  branchFilter = 'all',
  limit = DEFAULT_PAGE_SIZE,
  skip = 0,
}: {
  workspaceDir?: string;
  chats?: Array<any>;
  currentChatId?: string | null;
  branchFilter?: string;
  limit?: number;
  skip?: number;
} = {}) {
  const normalizedChats = (chats || []).map((c) => ({
    id: c.id,
    title: c.title || 'Untitled chat',
    updatedAt: c.updatedAt || c.createdAt || null,
    createdAt: c.createdAt || null,
    messageCount: c.messageCount || 0,
    latestAgent: c.latestAgent || null,
    forkedFrom: c.forkedFrom || null,
    mergedInto: c.mergedInto || null,
    mergedAt: c.mergedAt || null,
    forkedAtIndex: Number.isInteger(c.forkedAtIndex) ? c.forkedAtIndex : null,
    forkedAtCommit: c.forkedAtCommit || null,
    gitBranch: c.gitBranch || null,
    gitCommit: c.gitCommit || null,
    worktreeBranch: c.worktreeBranch || null,
    worktreePath: c.worktreePath || null,
    active: c.id === currentChatId,
  }));

  const head = await readHead(workspaceDir);
  if (!head.isGit || !head.repoRoot) {
    return {
      mode: 'chats-only',
      workspaceDir: workspaceDir || '',
      repoRoot: null,
      headBranch: null,
      headSha: null,
      detached: false,
      dirtyFiles: [],
      branches: [],
      worktrees: [],
      commits: [],
      lanes: { rows: [], maxLane: 0 },
      chats: normalizedChats,
      hasMore: false,
    };
  }

  const repoRoot = head.repoRoot;
  const pageLimit = Math.max(20, Math.min(500, Number(limit) || DEFAULT_PAGE_SIZE));
  const pageSkip = Math.max(0, Number(skip) || 0);

  const [statusOut, refsOut, wtOut] = await Promise.all([
    execGit(repoRoot, ['status', '--porcelain=v1', '-uall', '-z']).catch(() => ''),
    execGit(repoRoot, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(refname:short)%00%(objectname)%00%(HEAD)%00%(committerdate:unix)%00%(worktreepath)', 'refs/heads', 'refs/remotes']).catch(() => ''),
    execGit(repoRoot, ['worktree', 'list', '--porcelain']).catch(() => ''),
  ]);

  const dirtyFiles = parsePorcelainZ(statusOut);
  const rawWorktrees = parseWorktrees(wtOut);
  const normKey = (p: string): string => (process.platform === 'win32' ? canonicalPath(p).toLowerCase() : canonicalPath(p));
  const currentWorktreeKey = normKey(repoRoot);
  const mainWorktree = rawWorktrees.find((wt) => wt.isMain && !wt.bare) || null;
  const mergeTargetName = mainWorktree?.branch || head.branch || null;
  const mergeTargetSha = mainWorktree?.head || head.sha || null;
  const chatsByWt = new Map<string, string[]>();
  for (const c of normalizedChats) {
    if (!c.worktreePath) continue;
    const key = normKey(c.worktreePath);
    if (!chatsByWt.has(key)) chatsByWt.set(key, []);
    chatsByWt.get(key)!.push(c.id);
  }
  const worktrees = await Promise.all(rawWorktrees.map(async (wt, index) => {
    const key = normKey(wt.path);
    const isCurrentCheckout = key === currentWorktreeKey;
    let dirtyCount: number | null = isCurrentCheckout ? dirtyFiles.length : null;
    let merged = false;
    if (!isCurrentCheckout && !wt.missing && !wt.bare && !wt.prunable && index < 12) {
      try {
        const st = await chatWorktree.worktreeStatusAsync({ path: wt.path });
        dirtyCount = st.dirty;
      } catch { dirtyCount = null; }
    }
    if (!wt.isMain && !wt.missing && !wt.bare && !wt.prunable && index < 12 && wt.head && mergeTargetSha && wt.head !== mergeTargetSha) {
      try {
        await execGit(repoRoot, ['merge-base', '--is-ancestor', wt.head, mergeTargetSha]);
        merged = true;
      } catch { merged = false; }
    }
    return {
      ...wt,
      isCurrentCheckout,
      dirtyCount,
      merged,
      mergedInto: merged ? (mergeTargetName || 'main') : null,
      linkedChatIds: chatsByWt.get(key) || [],
    };
  }));
  const worktreeByKey = new Map(worktrees.map((wt) => [normKey(wt.path), wt]));
  const branches: Array<{
    refname: string;
    name: string;
    sha: string;
    isRemote: boolean;
    isCurrent: boolean;
    committedAt: number;
    worktreePath: string | null;
    worktreeManaged: boolean;
    worktreeDirty: number | null;
    worktreeIsMain: boolean;
    worktreeChatIds: string[];
  }> = [];
  for (const line of refsOut.split(/\r?\n/)) {
    if (!line) continue;
    const [refname, shortName, sha, headMark, ts, wtPath] = line.split('\0');
    if (!refname || /\/HEAD$/.test(shortName)) continue;
    const wtInfo = wtPath ? worktreeByKey.get(normKey(wtPath)) || null : null;
    branches.push({
      refname,
      name: shortName,
      sha,
      isRemote: refname.startsWith('refs/remotes/'),
      isCurrent: headMark === '*',
      committedAt: Number(ts) ? Number(ts) * 1000 : 0,
      worktreePath: wtPath || null,
      worktreeManaged: wtInfo ? Boolean(wtInfo.managed) : false,
      worktreeDirty: wtInfo ? wtInfo.dirtyCount : null,
      worktreeIsMain: wtInfo ? Boolean(wtInfo.isMain) : false,
      worktreeChatIds: wtInfo ? wtInfo.linkedChatIds : [],
    });
  }

  // Build commit log query without refs/stash (avoids noisy internal stash commits).
  const logArgs = ['log', '--topo-order', '--decorate=no', '--format=%H%x00%P%x00%an%x00%at%x00%s%x1e', `-n`, String(pageLimit + 1)];
  if (pageSkip > 0) logArgs.push(`--skip=${pageSkip}`);
  if (branchFilter === 'active') {
    logArgs.push('HEAD');
  } else {
    logArgs.push('--branches', '--remotes', '--tags', '--exclude=refs/stash');
    // Include any detached worktree HEADs so they stay visible.
    for (const wt of worktrees) if (wt.detached && wt.head) logArgs.push(wt.head);
  }

  let logOut = '';
  try {
    logOut = await execGit(repoRoot, logArgs);
  } catch {
    logOut = ''; // unborn repo with 0 commits
  }

  const rawCommits = logOut.split('\x1e').map((s) => s.trim()).filter(Boolean);
  const hasMore = rawCommits.length > pageLimit;
  const pageRaw = hasMore ? rawCommits.slice(0, pageLimit) : rawCommits;

  const refsBySha = new Map<string, typeof branches>();
  for (const b of branches) {
    if (!refsBySha.has(b.sha)) refsBySha.set(b.sha, []);
    refsBySha.get(b.sha)!.push(b);
  }

  const commits = pageRaw.map((entry) => {
    const [sha, parentStr, author, ts, subject] = entry.split('\0');
    const parents = parentStr ? parentStr.split(' ').filter(Boolean) : [];
    return {
      sha,
      shortSha: sha.slice(0, 7),
      parents,
      author: author || '',
      at: Number(ts) ? Number(ts) * 1000 : 0,
      subject: subject || '(no message)',
      isHead: sha === head.sha,
      refs: (refsBySha.get(sha) || []).map((b) => ({
        name: b.name,
        isRemote: b.isRemote,
        isCurrent: b.isCurrent,
        worktreePath: b.worktreePath,
        worktreeManaged: b.worktreeManaged,
        worktreeDirty: b.worktreeDirty,
        worktreeIsMain: b.worktreeIsMain,
        worktreeChatIds: b.worktreeChatIds,
      })),
    };
  });

  const mainBranch = branches.find((b) => !b.isRemote && (b.name === 'main' || b.name === 'master'));
  const lanes = computeLanes(commits, { headSha: head.sha, mainSha: mainBranch?.sha || null });

  return {
    mode: 'git',
    workspaceDir: workspaceDir || repoRoot,
    repoRoot,
    headBranch: head.branch,
    headSha: head.sha,
    detached: head.detached,
    dirtyFiles,
    branches,
    worktrees,
    commits,
    lanes,
    chats: normalizedChats,
    hasMore,
  };
}

/** Lazy per-commit file list (`> Show changes...`): [{ status, path, add, del }]. */
async function getCommitChanges(repoRoot: string, sha: string): Promise<Array<{ status: string; path: string; add: number | null; del: number | null }>> {
  if (!repoRoot || !/^[a-f0-9]{7,40}$/i.test(String(sha || ''))) return [];
  const [statusOut, numstatOut] = await Promise.all([
    execGit(repoRoot, ['diff-tree', '--no-commit-id', '--name-status', '--no-renames', '-r', '--root', '-z', sha]).catch(() => ''),
    execGit(repoRoot, ['diff-tree', '--no-commit-id', '--numstat', '--no-renames', '-r', '--root', '-z', sha]).catch(() => ''),
  ]);
  const counts = new Map<string, { add: number | null; del: number | null }>();
  for (const part of numstatOut.split('\0')) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/.exec(part);
    if (m) counts.set(m[3], { add: m[1] === '-' ? null : Number(m[1]), del: m[2] === '-' ? null : Number(m[2]) });
  }
  const files: Array<{ status: string; path: string; add: number | null; del: number | null }> = [];
  const tokens = statusOut.split('\0').filter(Boolean);
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const status = tokens[i][0] || 'M';
    const file = tokens[i + 1];
    files.push({ status, path: file, ...(counts.get(file) || { add: 0, del: 0 }) });
  }
  return files;
}

/** Initializes a new Git repo and opens it in VS Code Source Control when available. */
async function initRepo(vscode: any, dir: string) {
  if (!dir || !fs.existsSync(dir)) throw new Error('Select a project folder first.');
  return withRepoLock(dir, async () => {
    await execGit(dir, ['init'], { readOnly: false });
    const api = await getVscodeGitApi(vscode);
    if (api && typeof api.openRepository === 'function') {
      try { await api.openRepository(vscode.Uri.file(dir)); } catch { /* best effort */ }
    }
    return readHead(dir);
  });
}

/** Creates a commit ("version") and immediately syncs VS Code Source Control. */
async function createCommit(vscode: any, repoRoot: string, { message, stageAll = true }: { message?: string; stageAll?: boolean } = {}) {
  const cleanMsg = String(message || '').trim();
  if (!cleanMsg) throw new Error('Enter a commit message.');
  return withRepoLock(repoRoot, async () => {
    const { repo } = await findVscodeRepo(vscode, repoRoot);
    if (stageAll) {
      await execGit(repoRoot, ['add', '-A'], { readOnly: false });
    }
    const staged = (await execGit(repoRoot, ['diff', '--cached', '--name-only'], { readOnly: true })).trim();
    if (!staged) throw new Error(stageAll ? 'No changes to commit.' : 'No staged changes to commit.');
    if (repo && typeof repo.commit === 'function' && !stageAll) {
      await repo.commit(cleanMsg, { all: false });
    } else {
      await execGit(repoRoot, ['commit', '-m', cleanMsg], { readOnly: false });
    }
    await refreshVscodeRepo(vscode, repoRoot);
    return readHead(repoRoot);
  });
}

/** Creates a new branch at `startPoint` (optionally checking it out) and syncs VS Code Source Control. */
async function createBranch(
  vscode: any,
  repoRoot: string,
  { name, startPoint = 'HEAD', checkout = true }: { name?: string; startPoint?: string; checkout?: boolean } = {},
) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Enter a branch name.');
  await execGit(repoRoot, ['check-ref-format', '--branch', cleanName], { readOnly: true });
  return withRepoLock(repoRoot, async () => {
    const { repo } = await findVscodeRepo(vscode, repoRoot);
    if (repo && typeof repo.createBranch === 'function' && (!startPoint || startPoint === 'HEAD')) {
      await repo.createBranch(cleanName, checkout);
    } else if (checkout) {
      await execGit(repoRoot, ['checkout', '-b', cleanName, startPoint || 'HEAD'], { readOnly: false });
    } else {
      await execGit(repoRoot, ['branch', cleanName, startPoint || 'HEAD'], { readOnly: false });
    }
    await refreshVscodeRepo(vscode, repoRoot);
    return readHead(repoRoot);
  });
}

/** Switches to an existing branch safely (never uses --force / reset --hard) and syncs VS Code Source Control. */
async function checkoutBranch(
  vscode: any,
  repoRoot: string,
  { branch, stashFirst = false }: { branch?: string; stashFirst?: boolean } = {},
) {
  const target = String(branch || '').trim();
  if (!target) throw new Error('Branch name is required.');
  return withRepoLock(repoRoot, async () => {
    let stashed = false;
    if (stashFirst) {
      const out = await execGit(repoRoot, ['stash', 'push', '-u', '-m', `clanker: before switching to ${target}`], { readOnly: false });
      stashed = !/No local changes to save/i.test(out);
    }
    const { repo } = await findVscodeRepo(vscode, repoRoot);
    if (repo && typeof repo.checkout === 'function') {
      await repo.checkout(target);
    } else {
      await execGit(repoRoot, ['checkout', target], { readOnly: false });
    }
    await refreshVscodeRepo(vscode, repoRoot);
    return { ...(await readHead(repoRoot)), stashed };
  });
}

/** Merges `branch` into the current HEAD without auto-clobbering conflicts, and syncs VS Code Source Control. */
async function mergeBranch(vscode: any, repoRoot: string, { branch }: { branch?: string } = {}) {
  const target = String(branch || '').trim();
  if (!target) throw new Error('Branch name is required.');
  return withRepoLock(repoRoot, async () => {
    try {
      const out = await execGit(repoRoot, ['merge', '--no-edit', target], { readOnly: false });
      await refreshVscodeRepo(vscode, repoRoot);
      return { ok: true, output: out.trim(), ...(await readHead(repoRoot)) };
    } catch (error: any) {
      await refreshVscodeRepo(vscode, repoRoot);
      const msg = String(error?.message || '');
      if (/CONFLICT|Automatic merge failed/i.test(msg)) {
        return { ok: false, conflicts: true, message: 'Merge has conflicts. Resolve them in VS Code Source Control, then commit.' };
      }
      throw error;
    }
  });
}

/** Deletes a branch safely (`-d` by default, `-D` only when explicitly forced) and syncs VS Code Source Control. */
async function deleteBranch(
  vscode: any,
  repoRoot: string,
  { branch, force = false }: { branch?: string; force?: boolean } = {},
): Promise<{ deleted: string }> {
  const target = String(branch || '').trim();
  if (!target) throw new Error('Branch name is required.');
  return withRepoLock(repoRoot, async () => {
    await execGit(repoRoot, ['branch', force ? '-D' : '-d', target], { readOnly: false });
    await refreshVscodeRepo(vscode, repoRoot);
    return { deleted: target };
  });
}

/**
 * Watches a Git repo for external changes (VS Code Source Control commits/checkouts, terminal git commands)
 * and invokes `onChange` (debounced). Returns a `{ dispose() }` handle.
 */
function watchRepo(
  vscode: any,
  repoRoot: string,
  onChange: () => void,
  { debounceMs = 300 }: { debounceMs?: number } = {},
): { dispose: () => void } {
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const disposables: Array<{ dispose: () => void }> = [];
  const trigger = () => {
    if (disposed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { if (!disposed) onChange(); }, debounceMs);
    timer.unref?.();
  };

  // 1. Bind VS Code's built-in Git extension events if present.
  void (async () => {
    const { api, repo } = await findVscodeRepo(vscode, repoRoot);
    if (disposed) return;
    if (repo?.state?.onDidChange) disposables.push(repo.state.onDidChange(trigger));
    if (api?.onDidOpenRepository) {
      disposables.push(api.onDidOpenRepository((opened: any) => {
        if (canonicalPath(opened?.rootUri?.fsPath) === canonicalPath(repoRoot)) {
          if (opened.state?.onDidChange) disposables.push(opened.state.onDidChange(trigger));
          trigger();
        }
      }));
    }
  })();

  // 2. Fallback lightweight fs.watch on gitDir (supports linked worktree .git file) and common refs/heads.
  if (repoRoot) {
    let gitDir = path.join(repoRoot, '.git');
    try {
      const stat = fs.statSync(gitDir);
      if (stat.isFile()) {
        const line = fs.readFileSync(gitDir, 'utf8').split(/\r?\n/).find((l) => /^gitdir:\s*/i.test(l));
        if (line) gitDir = path.resolve(repoRoot, line.replace(/^gitdir:\s*/i, '').trim());
      }
    } catch { /* ignore */ }
    const commonDir = canonicalCommonDir(repoRoot) || gitDir;
    const targets = [...new Set([gitDir, path.join(commonDir, 'refs', 'heads')])];
    for (const target of targets) {
      try {
        if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) continue;
        const watcher = fs.watch(target, (_event, filename) => {
          if (!filename || /^(HEAD|index|ORIG_HEAD|MERGE_HEAD)$/i.test(String(filename)) || target.endsWith('heads')) trigger();
        });
        watcher.unref?.();
        watcher.on('error', () => {});
        disposables.push({ dispose: () => { try { watcher.close(); } catch { /* ignore */ } } });
      } catch { /* ignore unsupported fs.watch */ }
    }
  }

  return {
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      for (const d of disposables) { try { d.dispose(); } catch { /* ignore */ } }
      disposables.length = 0;
    },
  };
}

module.exports = {
  DEFAULT_PAGE_SIZE,
  gitEnv,
  execGit,
  readHead,
  parsePorcelainZ,
  parseWorktrees,
  computeLanes,
  loadTree,
  getCommitChanges,
  initRepo,
  createCommit,
  createBranch,
  checkoutBranch,
  mergeBranch,
  deleteBranch,
  findVscodeRepo,
  refreshVscodeRepo,
  watchRepo,
  withRepoLock,
  canonicalCommonDir,
};
