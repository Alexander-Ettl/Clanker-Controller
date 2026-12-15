'use strict';

// GitHub PR & Issue lookup (`gh` CLI) with stale-while-revalidate (SWR) offline disk cache
// and automatic local git branch / recent commit fallback when offline or unauthenticated.

const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const CACHE_TTL_MS = 90_000;
const EXEC_TIMEOUT_MS = 8_000;
const MAX_DIFF_BYTES = 120 * 1024;
const MAX_CACHED_REPOS = 20;

function execFileText(cmd, args, { cwd, timeout = EXEC_TIMEOUT_MS, maxBuffer = 2 * 1024 * 1024 }: Record<string, any> = {}): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        return reject(err);
      }
      resolve(String(stdout || ''));
    });
  });
}

function repoKey(repoRoot) {
  return crypto.createHash('sha1').update(String(repoRoot || '')).digest('hex').slice(0, 16);
}

function parseGitHubUrl(raw) {
  const m = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(pull|issues)\/(\d+)(?:[/?#].*)?$/i.exec(String(raw || '').trim());
  if (!m) return null;
  return {
    kind: m[3].toLowerCase() === 'pull' ? 'pr' : 'issue',
    owner: m[1],
    repo: m[2],
    number: Number(m[4]),
    url: `https://github.com/${m[1]}/${m[2]}/${m[3].toLowerCase()}/${m[4]}`,
  };
}

function avatarUrlFor(login) {
  const clean = String(login || '').trim().replace(/^@/, '');
  if (!clean || !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\[bot\])?$/.test(clean)) return '';
  return `https://github.com/${encodeURIComponent(clean.replace(/\[bot\]$/, ''))}.png?size=64`;
}

function normalizeLabelDetails(rawLabels) {
  if (!Array.isArray(rawLabels)) return [];
  return rawLabels
    .map((l) => {
      if (!l) return null;
      if (typeof l === 'string') return { name: l.trim(), color: '', description: '' };
      const name = String(l.name || '').trim();
      if (!name) return null;
      const rawColor = String(l.color || '').trim().replace(/^#/, '');
      const color = /^[0-9a-fA-F]{6}$/.test(rawColor) ? `#${rawColor.toLowerCase()}` : '';
      return { name, color, description: String(l.description || '').trim().slice(0, 140) };
    })
    .filter(Boolean)
    .slice(0, 8);
}

const REACTION_EMOJI = {
  THUMBS_UP: '👍',
  THUMBS_DOWN: '👎',
  LAUGH: '😄',
  HOORAY: '🎉',
  CONFUSED: '😕',
  HEART: '❤️',
  ROCKET: '🚀',
  EYES: '👀',
};

function normalizeReactions(rawGroups) {
  if (!Array.isArray(rawGroups)) return [];
  const out = [];
  for (const g of rawGroups) {
    const count = Number(g?.users?.totalCount ?? g?.count ?? 0);
    if (!Number.isFinite(count) || count <= 0) continue;
    const key = String(g?.content || '').toUpperCase();
    const emoji = REACTION_EMOJI[key] || String(g?.emoji || '');
    if (emoji) out.push({ content: key, emoji, count });
  }
  return out;
}

function normalizePr(raw) {
  if (!raw || !Number.isFinite(Number(raw.number))) return null;
  const author = String(raw.author?.login || raw.author?.name || raw.author || '').trim();
  const labelDetails = normalizeLabelDetails(raw.labels);
  const commentsCount = Array.isArray(raw.comments)
    ? raw.comments.length
    : Number(raw.commentsCount ?? raw.comments?.totalCount ?? 0) || 0;
  return {
    kind: 'pr',
    number: Number(raw.number),
    token: `#${raw.number}`,
    title: String(raw.title || '').trim(),
    state: String(raw.state || 'OPEN').toUpperCase(),
    author,
    authorName: String(raw.author?.name || '').trim(),
    authorAvatar: avatarUrlFor(author),
    headRefName: String(raw.headRefName || '').trim(),
    baseRefName: String(raw.baseRefName || '').trim(),
    url: String(raw.url || '').trim(),
    createdAt: String(raw.createdAt || ''),
    updatedAt: String(raw.updatedAt || ''),
    additions: Number(raw.additions) || 0,
    deletions: Number(raw.deletions) || 0,
    changedFiles: Number(raw.changedFiles) || 0,
    commentsCount,
    body: typeof raw.body === 'string' ? raw.body.slice(0, 16000) : '',
    labels: labelDetails.map((l) => l.name).slice(0, 6),
    labelDetails,
    reactions: normalizeReactions(raw.reactionGroups),
    isDraft: Boolean(raw.isDraft),
  };
}

function normalizeIssue(raw) {
  if (!raw || !Number.isFinite(Number(raw.number))) return null;
  const author = String(raw.author?.login || raw.author?.name || raw.author || '').trim();
  const labelDetails = normalizeLabelDetails(raw.labels);
  const commentsCount = Array.isArray(raw.comments)
    ? raw.comments.length
    : Number(raw.commentsCount ?? raw.comments?.totalCount ?? 0) || 0;
  return {
    kind: 'issue',
    number: Number(raw.number),
    token: `#${raw.number}`,
    title: String(raw.title || '').trim(),
    state: String(raw.state || 'OPEN').toUpperCase(),
    author,
    authorName: String(raw.author?.name || '').trim(),
    authorAvatar: avatarUrlFor(author),
    url: String(raw.url || '').trim(),
    createdAt: String(raw.createdAt || ''),
    updatedAt: String(raw.updatedAt || ''),
    commentsCount,
    body: typeof raw.body === 'string' ? raw.body.slice(0, 16000) : '',
    labels: labelDetails.map((l) => l.name).slice(0, 6),
    labelDetails,
    reactions: normalizeReactions(raw.reactionGroups),
  };
}

function normalizeComments(rawComments) {
  if (!Array.isArray(rawComments)) return [];
  return rawComments.slice(-40).map((c) => {
    const author = String(c?.author?.login || c?.author?.name || c?.author || 'unknown').trim();
    const assoc = String(c?.authorAssociation || '').toUpperCase();
    return {
      author,
      authorAvatar: avatarUrlFor(author),
      authorAssociation: /^(?:OWNER|MEMBER|COLLABORATOR|CONTRIBUTOR)$/.test(assoc) ? assoc : '',
      body: typeof c?.body === 'string' ? c.body.slice(0, 8000) : '',
      createdAt: String(c?.createdAt || c?.updatedAt || ''),
      edited: Boolean(c?.includesCreatedEdit),
      reactions: normalizeReactions(c?.reactionGroups),
      url: String(c?.url || ''),
    };
  });
}

function normalizeChecks(rawChecks) {
  if (!Array.isArray(rawChecks)) return [];
  return rawChecks.slice(0, 20).map((c) => ({
    name: String(c?.name || c?.context || 'check').trim(),
    state: String(c?.state || c?.status || '').trim(),
    conclusion: String(c?.conclusion || '').trim(),
  }));
}

function normalizeRelease(raw) {
  if (!raw || !raw.tagName) return null;
  return {
    kind: 'release',
    tagName: String(raw.tagName).trim(),
    name: String(raw.name || raw.tagName).trim(),
    isLatest: Boolean(raw.isLatest),
    isPrerelease: Boolean(raw.isPrerelease),
    publishedAt: String(raw.publishedAt || raw.createdAt || ''),
    url: String(raw.url || '').trim(),
    body: typeof raw.body === 'string' ? raw.body.slice(0, 4000) : '',
  };
}

function scoreItem(item, query) {
  const q = String(query || '').trim().toLowerCase().replace(/^#/, '');
  if (!q) return item.kind === 'pr' ? 100 : item.kind === 'issue' ? 80 : item.kind === 'branch' ? 40 : 20;
  const num = item.number != null ? String(item.number) : '';
  const title = String(item.title || '').toLowerCase();
  const label = String(item.label || item.headRefName || item.sha || '').toLowerCase();
  if (num && num === q) return 300;
  if (num && num.startsWith(q)) return 220;
  if (label && label === q) return 200;
  if (label && label.startsWith(q)) return 150;
  if (title.includes(q)) return 110;
  if (label.includes(q)) return 90;
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length > 1 && words.every((w) => title.includes(w) || label.includes(w) || num.includes(w))) return 70;
  return 0;
}

class GithubRefService {
  cacheFile: any;
  exec: any;
  mem: Map<any, any>;
  inflight: Map<any, any>;

  constructor({ cacheFile = null, exec = execFileText } = {}) {
    this.cacheFile = cacheFile;
    this.exec = exec;
    this.mem = new Map(); // repoKey -> { fetchedAt, source, items, details: { key: detail } }
    this.inflight = new Map(); // repoKey -> Promise
    this.loadDiskCache();
  }

  loadDiskCache() {
    if (!this.cacheFile) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
      if (parsed && typeof parsed.repos === 'object') {
        for (const [k, v] of Object.entries(parsed.repos) as [string, any][]) {
          if (v && Array.isArray(v.items)) this.mem.set(k, v);
        }
      }
    } catch { /* missing or corrupt cache: start empty */ }
  }

  saveDiskCache() {
    if (!this.cacheFile) return;
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      const entries = [...this.mem.entries()]
        .sort((a, b) => (b[1].fetchedAt || 0) - (a[1].fetchedAt || 0))
        .slice(0, MAX_CACHED_REPOS);
      const repos = Object.fromEntries(entries);
      const tmp = `${this.cacheFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, repos })}\n`, 'utf8');
      fs.renameSync(tmp, this.cacheFile);
    } catch { /* disk cache is best-effort */ }
  }

  async readLocalGitFallback(repoRoot) {
    const items = [];
    try {
      const branchOut = await this.exec('git', ['for-each-ref', '--sort=-committerdate', '--count=12', '--format=%(refname:short)\t%(objectname:short)\t%(subject)', 'refs/heads'], { cwd: repoRoot, timeout: 4000 });
      for (const line of branchOut.split('\n')) {
        if (!line.trim()) continue;
        const [branch, sha, subject] = line.split('\t');
        if (!branch) continue;
        items.push({
          kind: 'branch',
          token: `#${branch}`,
          label: branch,
          sha: sha || '',
          title: subject || `Branch ${branch}`,
          state: 'LOCAL',
        });
      }
    } catch { /* not a git repo */ }
    try {
      const logOut = await this.exec('git', ['log', '-n', '12', '--format=%h\t%s\t%an\t%cI'], { cwd: repoRoot, timeout: 4000 });
      for (const line of logOut.split('\n')) {
        if (!line.trim()) continue;
        const [sha, subject, author, updatedAt] = line.split('\t');
        if (!sha) continue;
        items.push({
          kind: 'commit',
          token: `#${sha}`,
          label: sha,
          sha,
          title: subject || sha,
          author: author || '',
          updatedAt: updatedAt || '',
          state: 'COMMIT',
        });
      }
    } catch { /* ignore */ }
    return items;
  }

  async fetchGithubItems(repoRoot) {
    const [prRes, issueRes] = await Promise.allSettled([
      this.exec('gh', [
        'pr', 'list', '--state', 'all', '--limit', '20',
        '--json', 'number,title,state,author,headRefName,baseRefName,createdAt,updatedAt,url,additions,deletions,changedFiles,isDraft,labels,body,comments',
      ], { cwd: repoRoot }),
      this.exec('gh', [
        'issue', 'list', '--state', 'all', '--limit', '20',
        '--json', 'number,title,state,author,labels,createdAt,updatedAt,url,body,comments',
      ], { cwd: repoRoot }),
    ]);
    const items = [];
    let ok = false;
    if (prRes.status === 'fulfilled') {
      ok = true;
      try {
        for (const raw of JSON.parse(prRes.value || '[]')) {
          const item = normalizePr(raw);
          if (item) items.push(item);
        }
      } catch { /* invalid JSON */ }
    }
    if (issueRes.status === 'fulfilled') {
      ok = true;
      try {
        for (const raw of JSON.parse(issueRes.value || '[]')) {
          const item = normalizeIssue(raw);
          if (item) items.push(item);
        }
      } catch { /* invalid JSON */ }
    }
    return { ok, items };
  }

  async refresh(repoRoot) {
    const key = repoKey(repoRoot);
    if (this.inflight.has(key)) return this.inflight.get(key);
    const task = (async () => {
      const [gh, local] = await Promise.all([
        this.fetchGithubItems(repoRoot),
        this.readLocalGitFallback(repoRoot),
      ]);
      const prev = this.mem.get(key);
      const items = gh.ok
        ? [...gh.items, ...local]
        : (prev?.items?.some((i) => i.kind === 'pr' || i.kind === 'issue')
          ? [...prev.items.filter((i) => i.kind === 'pr' || i.kind === 'issue'), ...local]
          : local);
      const entry = {
        fetchedAt: Date.now(),
        source: gh.ok ? 'gh' : (prev?.source === 'gh' ? 'cache+local' : 'local'),
        offline: !gh.ok,
        items,
        details: prev?.details || {},
      };
      this.mem.set(key, entry);
      this.saveDiskCache();
      return entry;
    })().finally(() => { this.inflight.delete(key); });
    this.inflight.set(key, task);
    return task;
  }

  /**
   * SWR query: returns cached items immediately if present (triggering background refresh when stale),
   * or performs an initial fetch when cold.
   */
  async query(repoRoot, queryText = '', { onUpdate }: Record<string, any> = {}) {
    if (!repoRoot) return { items: [], source: 'none', offline: true };
    const key = repoKey(repoRoot);
    const cached = this.mem.get(key);
    const stale = !cached || (Date.now() - (cached.fetchedAt || 0) > CACHE_TTL_MS);
    if (cached) {
      if (stale) {
        void this.refresh(repoRoot).then((fresh) => {
          onUpdate?.(this.filter(fresh, queryText));
        }).catch(() => {});
      }
      return this.filter(cached, queryText);
    }
    const fresh = await this.refresh(repoRoot);
    return this.filter(fresh, queryText);
  }

  filter(entry, queryText) {
    const items = (entry?.items || [])
      .map((item) => [item, scoreItem(item, queryText)])
      .filter(([, score]) => score > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 16)
      .map(([item]) => item);
    return { items, source: entry?.source || 'local', offline: Boolean(entry?.offline) };
  }

  /** Fetches recent GitHub releases for the repository (best-effort, offline-safe). */
  async listReleases(repoRoot) {
    if (!repoRoot) return [];
    const key = repoKey(repoRoot);
    const cached = this.mem.get(key);
    if (cached?.releases && Date.now() - (cached.releasesFetchedAt || 0) <= CACHE_TTL_MS) {
      return cached.releases;
    }
    try {
      const out = await this.exec('gh', [
        'release', 'list',
        '--limit', '15',
        '--json', 'tagName,name,isLatest,isPrerelease,publishedAt',
      ], { cwd: repoRoot });
      const parsed = JSON.parse(out || '[]');
      const releases = Array.isArray(parsed) ? parsed.map(normalizeRelease).filter(Boolean) : [];
      const entry = cached || { fetchedAt: 0, source: 'gh', items: [], details: {} };
      entry.releases = releases;
      entry.releasesFetchedAt = Date.now();
      this.mem.set(key, entry);
      this.saveDiskCache();
      return releases;
    } catch {
      return cached?.releases || [];
    }
  }

  /** Fetches full PR/Issue details (including comments, checks, and bounded unified diff for PRs) with offline cache fallback. */
  async inspect(repoRoot, { kind = 'pr', number, url = '' }: Record<string, any> = {}) {
    const num = Number(number);
    if (!Number.isFinite(num) || num <= 0) throw new Error('Invalid PR or issue number.');
    const key = repoKey(repoRoot);
    const cacheEntry = this.mem.get(key) || { fetchedAt: 0, source: 'local', items: [], details: {} };
    const detailKey = `${kind}:${url || num}`;
    const cachedDetail = cacheEntry.details?.[detailKey] || cacheEntry.details?.[`${kind}:${num}`];
    const target = url || String(num);
    try {
      if (kind === 'pr') {
        const [metaOut, diffOut] = await Promise.all([
          this.exec('gh', [
            'pr', 'view', target,
            '--json', 'number,title,state,author,headRefName,baseRefName,createdAt,updatedAt,url,additions,deletions,changedFiles,body,labels,isDraft,files,comments,statusCheckRollup,reactionGroups',
          ], { cwd: repoRoot }),
          this.exec('gh', ['pr', 'diff', target], { cwd: repoRoot, maxBuffer: 4 * 1024 * 1024 }).catch(() => ''),
        ]);
        const raw = JSON.parse(metaOut || '{}');
        const comments = normalizeComments(raw.comments);
        const detail = {
          ...normalizePr(raw),
          files: Array.isArray(raw.files) ? raw.files.slice(0, 60).map((f) => ({ path: f.path, additions: f.additions || 0, deletions: f.deletions || 0 })) : [],
          comments,
          commentsCount: comments.length,
          checks: normalizeChecks(raw.statusCheckRollup),
          diff: diffOut.length > MAX_DIFF_BYTES ? `${diffOut.slice(0, MAX_DIFF_BYTES)}\n... (diff truncated)` : diffOut,
          fetchedAt: Date.now(),
        };
        cacheEntry.details[detailKey] = detail;
        this.mem.set(key, cacheEntry);
        this.saveDiskCache();
        return detail;
      }
      const metaOut = await this.exec('gh', [
        'issue', 'view', target,
        '--json', 'number,title,state,author,createdAt,updatedAt,url,body,labels,comments,reactionGroups',
      ], { cwd: repoRoot });
      const raw = JSON.parse(metaOut || '{}');
      const comments = normalizeComments(raw.comments);
      const detail = {
        ...normalizeIssue(raw),
        comments,
        commentsCount: comments.length,
        fetchedAt: Date.now(),
      };
      cacheEntry.details[detailKey] = detail;
      this.mem.set(key, cacheEntry);
      this.saveDiskCache();
      return detail;
    } catch (error) {
      if (cachedDetail) return { ...cachedDetail, stale: true };
      const summary = cacheEntry.items.find((i) => i.number === num && (!kind || i.kind === kind));
      if (summary) return { ...summary, stale: true, error: 'Offline: showing cached summary.' };
      // If kind was guessed as 'pr' (e.g. plain #123), try 'issue' automatically
      if (kind === 'pr') {
        try {
          return await this.inspect(repoRoot, { kind: 'issue', number: num, url });
        } catch { /* fall through */ }
      }
      throw new Error(`Could not inspect #${num} via gh (${error?.message || 'offline or unauthenticated'}).`);
    }
  }
}

const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const ALLOWED_GITHUB_IMAGE_HOST = /^(?:github\.com|(?:[a-z0-9-]+\.)*githubusercontent\.com)$/i;

function isAllowedGithubImageUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    return parsed.protocol === 'https:' && ALLOWED_GITHUB_IMAGE_HOST.test(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Fetches a GitHub image URL (e.g. private repo user-attachments/assets) on the host using
 * `gh auth token` when available, returning a safe `data:image/...;base64,...` URI.
 */
async function fetchGithubImageDataUrl(rawUrl, { cwd = process.cwd(), exec = execFileText, fetchImpl = globalThis.fetch } = {}) {
  if (!isAllowedGithubImageUrl(rawUrl) || typeof fetchImpl !== 'function') return '';
  let token = '';
  try {
    token = (await exec('gh', ['auth', 'token'], { cwd, timeout: 2500 })).trim();
  } catch { /* unauthenticated / public fallback */ }
  const headers: Record<string, string> = { 'User-Agent': 'Clanker-Controller', Accept: 'image/*,*/*;q=0.8' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetchImpl(rawUrl, { headers, redirect: 'follow', signal: controller.signal });
    if (!res || !res.ok) return '';
    const ct = String(res.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ct.startsWith('image/')) return '';
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > MAX_IMAGE_BYTES) return '';
    return `data:${ct};base64,${buf.toString('base64')}`;
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  GithubRefService,
  parseGitHubUrl,
  isAllowedGithubImageUrl,
  fetchGithubImageDataUrl,
  avatarUrlFor,
  normalizePr,
  normalizeIssue,
  normalizeComments,
  normalizeChecks,
  normalizeRelease,
  scoreItem,
  CACHE_TTL_MS,
};
