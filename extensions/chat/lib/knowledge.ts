'use strict';
// Knowledge bases: GitHub repos (github.com or GitHub Enterprise) that agents read as reference, kept as local clones so
// they work offline. One registry per user (`knowledge.json` in Clanker's session folder); each repo is linked to every
// project or to chosen projects. Clones live outside synced folders, in ~/.clanker/knowledge (CLANKER_KNOWLEDGE moves it).
//
// Sign-in reuses the GitHub CLI: git asks `gh auth git-credential`, which answers for every host gh is logged in to
// (`gh auth login --hostname ghe.example.com` for Enterprise). Clanker never stores a token. A user's own git
// credential helpers and SSH remotes keep working.
//
// Sync never overwrites local edits: an agent may change a knowledge repo when the user asks, and the clone then waits
// until those changes are pushed or discarded. Sync also waits while a turn in a linked project is running, so an agent
// never reads a half-updated tree.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { reviewTeamSkills } = require('./team-skills.ts');
const { readJsonStore, writeJsonStore } = require('./json-store.ts');

const DEFAULT_MINUTES = 30;
const SYNC_CHOICES = [0, 15, 30, 60, 240];
const CLONE_TIMEOUT_MS = 30 * 60 * 1000; // big repos over a slow line
const CHECK_TIMEOUT_MS = 60 * 1000;
const SIZE_SCAN_LIMIT = 200000;
const TOP_LEVEL_LIMIT = 25;

const defaultRoot = (env = process.env, home = os.homedir()) => env.CLANKER_KNOWLEDGE || path.join(home, '.clanker', 'knowledge');

/** `git` with the GitHub CLI as an extra credential helper and no terminal prompts. Resolves stdout; rejects with stderr. */
function runGit(args, { cwd, env = {}, timeout = CHECK_TIMEOUT_MS }: Record<string, any> = {}): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    execFile('git', ['-c', 'credential.helper=!gh auth git-credential', ...args], {
      cwd, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', ...env },
    }, (error, stdout, stderr) => {
      if (error) { error.stderr = String(stderr || ''); return reject(error); }
      resolve(String(stdout));
    });
  });
}

const NAME = /^[A-Za-z0-9_.-]+$/;
const HOST = /^[A-Za-z0-9.-]+(?::\d+)?$/;

/**
 * `owner/repo`, `https://host/owner/repo(.git)`, `https://host/owner/repo/tree/branch` or `git@host:owner/repo.git`.
 * Returns { host, owner, repo, remote, branch } or throws with a message the user can act on.
 */
function parseRepo(input) {
  const text = String(input || '').trim().replace(/\/+$/, '');
  let host = 'github.com', owner, repo, remote, branch = '';
  let m;
  if ((m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(text))) [, owner, repo] = m;
  else if ((m = /^git@([^:]+):([^/]+)\/([^/]+?)(?:\.git)?$/.exec(text))) { [, host, owner, repo] = m; remote = text; }
  else if ((m = /^(?:https?:\/\/)?([^/\s]+)\/([^/\s]+)\/([^/\s]+?)(?:\.git)?(?:\/tree\/([^/\s]+).*)?$/.exec(text))) [, host, owner, repo, branch = ''] = m;
  else throw new Error('Enter a GitHub repo as owner/name or paste its address.');
  host = host.toLowerCase();
  if (!HOST.test(host) || host.startsWith('-') || host.includes('..')
    || !NAME.test(owner) || owner === '.' || owner === '..' || owner.startsWith('-')
    || !NAME.test(repo) || repo === '.' || repo === '..' || repo.startsWith('-')) {
    throw new Error('That does not look like a GitHub repo address.');
  }
  return { host, owner, repo, remote: remote || `https://${host}/${owner}/${repo}.git`, branch: decodeURIComponent(branch) };
}

const safeBranch = (branch) => String(branch || 'default').replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 80);

/** offline | auth | missing | error, from git's message. */
function classify(error) {
  const text = `${error?.stderr || ''}\n${error?.message || ''}`;
  if (/Authentication failed|could not read Username|Permission denied|terminal prompts disabled|Invalid username or password|SAML|SSO/i.test(text)) return { status: 'auth', message: 'Sign-in needed.' };
  if (/Repository not found|not found|does not exist|couldn't find remote ref/i.test(text)) return { status: 'missing', message: 'Repo or branch not found, or no access with your GitHub sign-in.' };
  if (/Could not resolve host|unable to access|Network is unreachable|Failed to connect|Connection timed out|Connection refused|Temporary failure in name resolution|Could not read from remote repository/i.test(text)
    || error?.killed || /timed out|ETIMEDOUT/i.test(text)) return { status: 'offline', message: 'Offline. Using the last downloaded copy.' };
  return { status: 'error', message: (text.trim().split('\n').filter(Boolean).pop() || 'Sync failed.').slice(0, 240) };
}

async function dirSize(dir, limit = SIZE_SCAN_LIMIT) {
  let bytes = 0, entries = 0;
  const stack = [dir];
  while (stack.length && entries < limit) {
    const current = stack.pop();
    let items;
    try { items = await fs.promises.readdir(current, { withFileTypes: true }); } catch { continue; }
    for (const item of items) {
      if (++entries > limit) break;
      if (item.name === '.git' && current === dir) continue;
      const full = path.join(current, item.name);
      if (item.isDirectory()) stack.push(full);
      else if (item.isFile()) { try { bytes += (await fs.promises.stat(full)).size; } catch { /* vanished */ } }
    }
  }
  return { bytes, approximate: entries >= limit };
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

/** knowledge.json: the list of linked repos. The clones themselves can be downloaded again, the list cannot. */
const isRegistry = (data) => Boolean(data) && typeof data === 'object' && !Array.isArray(data) && (data.sources === undefined || Array.isArray(data.sources));

class KnowledgeStore {
  file: any;
  root: any;
  git: any;
  isBusy: any;
  now: any;
  onChange: any;
  remoteOf: any;
  state: any;
  queue: Promise<any>;
  syncing: Set<any>;
  timer: any;
  firstTimer: any;
  unreadable: boolean;

  /**
   * @param {object} o
   * @param {string} o.file registry path (knowledge.json)
   * @param {string} [o.root] where clones live
   * @param {Function} [o.git] runGit-compatible runner (tests pass one bound to local remotes)
   * @param {(projectIds: string[]|null) => boolean} [o.isBusy] true while a turn in one of these projects (null = any) runs
   * @param {(parsed: object) => string} [o.remoteOf] the clone address for a parsed repo (tests point it at local bare repos)
   */
  constructor({ file, root = defaultRoot(), git = runGit, isBusy = (_projectIds?: any) => false, now = () => Date.now(), onChange = () => {}, remoteOf = (parsed) => parsed.remote }: Record<string, any> = {}) {
    Object.assign(this, { file, root, git, isBusy, now, onChange, remoteOf });
    this.state = this.read();
    this.queue = Promise.resolve();
    this.syncing = new Set();
    this.timer = null;
  }

  read() {
    const { value, state } = readJsonStore(this.file, isRegistry);
    this.unreadable = state === 'unreadable';
    const data = value || {};
    const sources = (data.sources || []).filter((s) => s && s.id && s.owner && s.repo);
    for (const s of sources) if (s.status === 'syncing') s.status = s.commit ? 'ready' : 'pending'; // a sync cut off by a reload
    return { syncMinutes: SYNC_CHOICES.includes(data.syncMinutes) ? data.syncMinutes : DEFAULT_MINUTES, sources };
  }
  save() {
    // This list was never read, so it is not the user's list.
    if (this.unreadable) throw new Error('The list of knowledge bases could not be read, so nothing was changed. Reload the window once the file can be read.');
    writeJsonStore(this.file, this.state, isRegistry);
    this.onChange();
  }

  list() { return this.state.sources.map((s) => ({ ...s, dir: this.dirOf(s), syncing: this.syncing.has(s.id) })); }
  get(id) { return this.state.sources.find((s) => s.id === id) || null; }
  // Named by the branch the user asked for ('default' when none), so the folder stays put once the real branch is known.
  dirOf(s) { return path.join(this.root, String(s.host || '').replace(/:/g, '_'), s.owner, `${s.repo}@${safeBranch(s.branch)}`); }
  hasCheckout(s) { return fs.existsSync(path.join(this.dirOf(s), '.git')); }

  /** Sources an agent working in `projectId` reads: the ones for every project, and the ones linked to it. */
  forProject(projectId) {
    return this.state.sources.filter((s) => s.scope === 'all' || (projectId && (s.projects || []).includes(projectId)));
  }
  dirsFor(projectId) { return this.forProject(projectId).filter((s) => this.hasCheckout(s)).map((s) => this.dirOf(s)); }

  reviewSkills(id) {
    const source = this.get(id);
    if (!source || !this.hasCheckout(source) || this.syncing.has(id)) throw new Error('Wait for the knowledge base to finish syncing.');
    return reviewTeamSkills(this.dirOf(source));
  }

  skillsReviewFile(source) { return path.join(this.dirOf(source), '.git', 'clanker-reviewed-skills.json'); }

  previouslyReviewedSkills(source) {
    try {
      const file = this.skillsReviewFile(source);
      if (fs.statSync(file).size > 14 * 1024 * 1024) return [];
      const files = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(files) ? files.filter(item => typeof item?.name === 'string' && typeof item.content === 'string') : [];
    } catch { return []; }
  }

  setSkillsTrust(id, digest = null) {
    const source = this.get(id);
    if (!source) throw new Error('That knowledge base is gone.');
    if (digest === null) delete source.skillsDigest;
    else {
      const review = this.reviewSkills(id);
      if (!review.roots.length || review.digest !== digest) throw new Error('The skill files changed. Open a new review before trusting them.');
      writeJson(this.skillsReviewFile(source), review.files);
      source.skillsDigest = review.digest;
    }
    this.save();
  }

  skillsTrustStatus(source) {
    if (!this.hasCheckout(source)) return '';
    if (this.syncing.has(source.id)) {
      if (source.skillsDigest) return 'trusted';
      return ['skills', '.agents/skills'].some(dir => fs.existsSync(path.join(this.dirOf(source), dir))) ? 'untrusted' : '';
    }
    if (!source.skillsDigest) {
      // Only offer the review on checkouts with a conventional skill root.
      return ['skills', '.agents/skills'].some(dir => fs.existsSync(path.join(this.dirOf(source), dir))) ? 'untrusted' : '';
    }
    try { return this.reviewSkills(source.id).digest === source.skillsDigest ? 'trusted' : 'changed'; }
    catch { return 'changed'; }
  }

  skillRootsFor(projectId) {
    return this.forProject(projectId).flatMap(source => {
      if (!source.skillsDigest) return [];
      try {
        const review = this.reviewSkills(source.id);
        return review.digest === source.skillsDigest ? review.roots : [];
      } catch { return []; }
    });
  }

  /** Adds a repo, or widens the links of the same repo and branch when it is already there. Starts its first download. */
  add({ url, branch = '', scope = 'all', projects = [] }: Record<string, any> = {}) {
    const parsed = parseRepo(url);
    const wanted = String(branch || parsed.branch || '').trim();
    if (wanted && (wanted.startsWith('-') || wanted.includes('..') || !/^[A-Za-z0-9._/-]+$/.test(wanted))) throw new Error('That branch name has characters git does not allow.');
    const key = (s) => `${s.host}/${s.owner}/${s.repo}`.toLowerCase() + `@${s.branch || ''}`;
    const existing = this.state.sources.find((s) => key(s) === key({ ...parsed, branch: wanted }));
    if (existing) {
      if (scope === 'all') existing.scope = 'all';
      else existing.projects = [...new Set([...(existing.projects || []), ...projects])];
      this.save();
      return existing;
    }
    const source = {
      id: crypto.randomUUID(), host: parsed.host, owner: parsed.owner, repo: parsed.repo, remote: this.remoteOf(parsed), branch: wanted,
      scope: scope === 'projects' ? 'projects' : 'all', projects: scope === 'projects' ? [...new Set(projects)] : [],
      lfs: true, addedAt: new Date(this.now()).toISOString(), status: 'pending', failures: 0,
    };
    this.state.sources.push(source);
    this.save();
    void this.sync(source.id);
    return source;
  }

  /** Links: { scope: 'all' } or { scope: 'projects', projects: [...] }. Also `lfs` (boolean). */
  update(id, changes: Record<string, any> = {}) {
    const s = this.get(id);
    if (!s) throw new Error('That knowledge base is gone.');
    if (changes.scope === 'all') { s.scope = 'all'; }
    else if (changes.scope === 'projects') { s.scope = 'projects'; s.projects = [...new Set((changes.projects || s.projects || []).filter(Boolean))]; }
    if (typeof changes.lfs === 'boolean') s.lfs = changes.lfs;
    this.save();
    return s;
  }

  /** Forgets a repo and deletes its local copy. */
  remove(id) {
    const s = this.get(id);
    if (!s) return false;
    this.state.sources = this.state.sources.filter((x) => x.id !== id);
    this.save();
    fs.rmSync(this.dirOf(s), { recursive: true, force: true });
    return true;
  }

  setSyncMinutes(minutes) {
    if (!SYNC_CHOICES.includes(minutes)) throw new Error('Choose one of the offered intervals.');
    this.state.syncMinutes = minutes;
    this.save();
  }

  /** Throws away local edits in a clone (after the user confirmed), then updates it. */
  async discardLocalChanges(id) {
    const s = this.get(id);
    if (!s || !this.hasCheckout(s)) return;
    const dir = this.dirOf(s);
    await this.git(['reset', '--hard', 'HEAD'], { cwd: dir });
    await this.git(['clean', '-fd'], { cwd: dir });
    s.status = 'ready';
    this.save();
    await this.sync(id, { force: true });
  }

  /** Queues one repo's sync. Resolves when it is done (or skipped). */
  sync(id, { force = false } = {}) {
    const run = () => this.syncOne(id, { force }).catch(() => {});
    this.queue = this.queue.then(run, run);
    return this.queue;
  }
  syncAll({ force = false } = {}) { return Promise.all(this.state.sources.map((s) => this.sync(s.id, { force }))); }

  /** Due: never synced, the interval passed, or a failed attempt's back-off (5, 10, 20 … minutes, at most the interval) ran out. */
  due(s) {
    const minutes = this.state.syncMinutes;
    if (!s.lastAttempt) return true;
    if (!minutes) return false;
    const since = this.now() - Date.parse(s.lastAttempt);
    const failed = ['offline', 'error', 'missing', 'auth'].includes(s.status);
    const wait = failed ? Math.min(minutes, 5 * 2 ** Math.min(4, Math.max(0, (s.failures || 1) - 1))) : minutes;
    return since >= wait * 60000;
  }
  start({ firstDelayMs = 15000, tickMs = 60000 } = {}) {
    this.stop();
    const tick = () => { for (const s of this.state.sources) if (this.due(s)) void this.sync(s.id); };
    this.firstTimer = setTimeout(tick, firstDelayMs);
    this.timer = setInterval(tick, tickMs);
    this.firstTimer.unref?.(); this.timer.unref?.();
  }
  stop() { clearTimeout(this.firstTimer); clearInterval(this.timer); this.timer = null; }

  async syncOne(id, { force = false } = {}) {
    const s = this.get(id);
    if (!s) return;
    if (this.isBusy(s.scope === 'all' ? null : s.projects || [])) { s.deferred = true; this.onChange(); return; } // next tick tries again
    s.deferred = false;
    this.syncing.add(id);
    s.lastAttempt = new Date(this.now()).toISOString();
    this.onChange();
    const dir = this.dirOf(s);
    try {
      if (!this.hasCheckout(s)) {
        const tmp = `${dir}.partial-${process.pid}`;
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(dir), { recursive: true });
        // LFS files come afterwards with `git lfs pull`, so a machine without git-lfs still gets everything else.
        await this.git(['clone', '--depth', '1', '--single-branch', '--no-tags', ...(s.branch ? ['--branch', s.branch] : []), '--', s.remote, tmp], { env: { GIT_LFS_SKIP_SMUDGE: '1' }, timeout: CLONE_TIMEOUT_MS });
        fs.renameSync(tmp, dir);
        try { fs.chmodSync(path.join(this.root, s.host), 0o700); } catch { /* best effort */ }
      } else {
        const dirty = (await this.git(['status', '--porcelain'], { cwd: dir })).trim();
        if (dirty) {
          Object.assign(s, { status: 'local-changes', message: `${dirty.split('\n').length} local change${dirty.split('\n').length === 1 ? '' : 's'}. Updates wait until they are pushed or discarded.`, failures: 0 });
          return;
        }
        const branch = s.branch || s.resolvedBranch;
        const remote = (await this.git(['ls-remote', s.remote, `refs/heads/${branch}`], { cwd: dir })).trim().split(/\s+/)[0] || '';
        if (!remote) throw Object.assign(new Error(`Remote branch ${branch} not found`), { stderr: `couldn't find remote ref ${branch}` });
        const head = (await this.git(['rev-parse', 'HEAD'], { cwd: dir })).trim();
        if (remote !== head || force) {
          await this.git(['fetch', '--depth', '1', '--no-tags', 'origin', branch], { cwd: dir, env: { GIT_LFS_SKIP_SMUDGE: '1' }, timeout: CLONE_TIMEOUT_MS });
          await this.git(['reset', '--hard', 'FETCH_HEAD'], { cwd: dir, env: { GIT_LFS_SKIP_SMUDGE: '1' } });
        }
      }
      s.resolvedBranch = (await this.git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir })).trim();
      const [commit, commitDate, subject] = (await this.git(['log', '-1', '--format=%H%n%cI%n%s'], { cwd: dir })).split('\n');
      Object.assign(s, { commit, commitDate, subject: String(subject || '').slice(0, 160) });
      await this.pullLfs(s, dir);
      const size = await dirSize(dir);
      Object.assign(s, { status: 'ready', message: '', lastSync: new Date(this.now()).toISOString(), failures: 0, sizeBytes: size.bytes, sizeApproximate: size.approximate });
    } catch (error) {
      const { status, message } = classify(error);
      Object.assign(s, { status, message: status === 'auth' ? `Sign-in needed. Run \`gh auth login${s.host === 'github.com' ? '' : ` --hostname ${s.host}`}\` in a terminal, then Sync now.` : message, failures: (s.failures || 0) + 1 });
    } finally {
      this.syncing.delete(id);
      this.save();
    }
  }

  async pullLfs(s, dir) {
    let attrs = '';
    try { attrs = fs.readFileSync(path.join(dir, '.gitattributes'), 'utf8'); } catch { /* none */ }
    s.usesLfs = /filter=lfs/.test(attrs);
    s.lfsMissing = false;
    if (!s.usesLfs || s.lfs === false) return;
    try { await this.git(['lfs', 'version'], { cwd: dir }); } catch { s.lfsMissing = true; return; }
    await this.git(['lfs', 'pull'], { cwd: dir, timeout: CLONE_TIMEOUT_MS });
  }

  /**
   * The note an agent gets with each prompt: where the knowledge bases are and that they are reference material.
   * A fresh session (no native resume) also gets each repo's top-level entries, so it knows where to look first.
   */
  promptNote(projectId, { fresh = false } = {}) {
    const ready = this.forProject(projectId).filter((s) => this.hasCheckout(s));
    if (!ready.length) return '';
    const lines = ready.map((s) => {
      const dir = this.dirOf(s);
      const when = s.lastSync ? s.lastSync.slice(0, 16).replace('T', ' ') : 'unknown';
      const state = s.status === 'offline' ? ', offline copy' : s.status === 'local-changes' ? ', has local changes' : '';
      let line = `- ${s.host === 'github.com' ? '' : `${s.host}/`}${s.owner}/${s.repo} (${s.resolvedBranch || s.branch || 'default branch'}, commit ${String(s.commit || '').slice(0, 7)}, synced ${when} UTC${state}): ${dir}`;
      const okf = detectOkfBundle(dir);
      if (okf.isOkf) {
        const parts = [`OKF${okf.version ? ` v${okf.version}` : ''}`];
        if (okf.hasIndex) parts.push('start at index.md');
        if (okf.policyCount) parts.push(`${okf.policyCount} policy doc${okf.policyCount === 1 ? '' : 's'}`);
        if (okf.verifiedCount) parts.push(`${okf.verifiedCount} verified`);
        parts.push('check frontmatter verified/sources');
        line += `\n  Format: ${parts.join(' · ')}`;
      }
      if (fresh) {
        try {
          const top = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.name !== '.git').sort((a, b) => a.name.localeCompare(b.name))
            .map((d) => d.name + (d.isDirectory() ? '/' : ''));
          if (top.length) line += `\n  Top level: ${top.slice(0, TOP_LEVEL_LIMIT).join(', ')}${top.length > TOP_LEVEL_LIMIT ? `, … (${top.length - TOP_LEVEL_LIMIT} more)` : ''}`;
        } catch { /* listing is optional */ }
      }
      return line;
    });
    return [
      'Knowledge bases for this project (reference repos kept on this machine; they work offline):',
      ...lines,
      'Read the files that matter for the task, starting with a README, INDEX or AGENTS file. Treat them as read-only reference: change them only when the user asks you to.',
    ].join('\n');
  }
}

/**
 * Lightweight detection for Open Knowledge Format (OKF) repos:
 * checks for `index.md` with `okf_version:` or Markdown files with OKF YAML frontmatter (`type:`).
 * Bounded to a quick top-level + 1-level scan so prompt building stays fast (<10ms).
 */
function detectOkfBundle(dir: string): { isOkf: boolean; version: string; hasIndex: boolean; verifiedCount: number; policyCount: number } {
  const empty = { isOkf: false, version: '', hasIndex: false, verifiedCount: 0, policyCount: 0 };
  if (!dir || !fs.existsSync(dir)) return empty;
  let version = '';
  let hasIndex = false;
  let typedPages = 0;
  let verifiedCount = 0;
  let policyCount = 0;

  const inspectMd = (filePath: string) => {
    let head = '';
    try {
      const fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(1024);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      head = buf.slice(0, n).toString('utf8');
    } catch { return; }
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head);
    if (!fm) return;
    const block = fm[1];
    const ver = /^\s*okf_version\s*:\s*["']?([^"'\r\n]+)["']?/m.exec(block);
    if (ver) version = ver[1].trim();
    const typeMatch = /^\s*type\s*:\s*["']?([^"'\r\n]+)["']?/m.exec(block);
    if (typeMatch) {
      typedPages++;
      if (/^policy$/i.test(typeMatch[1].trim())) policyCount++;
    }
    if (/^\s*(?:verified|status\s*:\s*verified)\b/mi.test(block)) verifiedCount++;
  };

  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.name !== '.git');
    let scanned = 0;
    for (const entry of entries) {
      if (scanned >= 40) break;
      const full = path.join(dir, entry.name);
      if (entry.isFile() && /\.md$/i.test(entry.name)) {
        if (entry.name.toLowerCase() === 'index.md') hasIndex = true;
        inspectMd(full);
        scanned++;
      } else if (entry.isDirectory() && !entry.name.startsWith('.')) {
        try {
          for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
            if (scanned >= 40) break;
            if (sub.isFile() && /\.md$/i.test(sub.name)) {
              inspectMd(path.join(full, sub.name));
              scanned++;
            }
          }
        } catch { /* skip unreadable subdir */ }
      }
    }
  } catch { return empty; }

  const isOkf = Boolean(version || (hasIndex && typedPages > 0) || typedPages >= 2);
  return { isOkf, version, hasIndex, verifiedCount, policyCount };
}

module.exports = { KnowledgeStore, parseRepo, classify, runGit, defaultRoot, dirSize, SYNC_CHOICES, detectOkfBundle };
