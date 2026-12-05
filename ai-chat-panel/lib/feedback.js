'use strict';

// Bug reports and feature requests from inside Clanker, filed as GitHub issues under the user's own account.
//
// Why not a bot: GitHub has no public upload API for issue images, a token shipped in the extension is a token
// leaked, and an anonymous relay owns every issue it opens, so nobody could edit or close their own. Filing as the
// user keeps GitHub's own ownership: authors edit and close their issues, get notified, and stay in the thread.
//   1. GitHub CLI signed in, no files: `gh api` creates the issue and returns its number, so the report is tracked.
//   2. Otherwise: the prefilled github.com/issues/new page opens. A hidden marker in the body lets this module find
//      the issue afterwards and keep its status in sync. Files are staged in a folder to drag into the page.
// .github/workflows/feedback-triage.yml reads the same marker and adds the labels (a non-collaborator can't).

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const REPO = 'Alexander-Ettl/Clanker-Controller';
const API = 'https://api.github.com';
const TYPES = { bug: 'Bug report', feature: 'Feature request' };
const MARKER = /<!--\s*clanker-report:([\w-]+)\s+type:(bug|feature)\s*-->/;
const LIMITS = { title: 140, description: 8000, files: 10, fileBytes: 10 * 1024 * 1024, urlChars: 7000, reports: 50 };
const IMAGE = /^image\//;

/** Removes what must not leave this computer: the home folder, tokens and keys, and e-mail addresses. */
function scrub(value) {
  let text = String(value ?? '');
  const home = os.homedir();
  if (home && home.length > 2) text = text.split(home).join('~');
  return text
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|gsk_[A-Za-z0-9]{20,})\b/g, '[secret]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 [secret]')
    .replace(/((?:api[_-]?key|token|secret|password|authorization)["']?\s*[:=]\s*["']?)[^\s"',;]{6,}/gi, '$1[secret]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]');
}

/** Validates what the form sent; the same rules run again here because the webview is not trusted. */
function cleanReport(input = {}) {
  const type = input.type === 'feature' ? 'feature' : 'bug';
  const title = scrub(String(input.title ?? '').replace(/\s+/g, ' ').trim()).slice(0, LIMITS.title);
  const description = String(input.description ?? '').replace(/\r\n/g, '\n').trim().slice(0, LIMITS.description);
  if (!title) throw new Error('Add a short title.');
  if (description.length < 10) throw new Error('Tell us a little more so we can act on it.');
  return { type, title, description, diagnostics: input.diagnostics !== false };
}

/** The markdown that becomes the issue. `diagnostics` is already scrubbed text, or ''. */
function buildBody({ id, type, description, diagnostics = '', files = [] }) {
  const parts = [scrub(description)];
  if (diagnostics) parts.push(`<details>\n<summary>Diagnostics</summary>\n\n\`\`\`\n${diagnostics}\n\`\`\`\n\n</details>`);
  if (files.length) parts.push(`_Attached in the app: ${files.map(file => `\`${file}\``).join(', ')}. Drag them into this issue if they didn't upload._`);
  parts.push(`<sub>Sent from Clanker Controller</sub>\n<!-- clanker-report:${id} type:${type} -->`);
  return parts.join('\n\n');
}

/** The new-issue URL, cut to what browsers and GitHub accept. `cut` says the body was shortened (copy it to the clipboard). */
function newIssueUrl({ title, body, type }) {
  const make = text => `https://github.com/${REPO}/issues/new?${new URLSearchParams({ template: type === 'feature' ? 'feature_request.md' : 'bug_report.md', title, body: text })}`;
  let text = body, url = make(text);
  if (url.length <= LIMITS.urlChars) return { url, cut: false };
  const marker = body.match(MARKER)?.[0] || '';
  const note = '\n\n_…shortened: the full text is on your clipboard, paste it here._\n' + marker;
  while (url.length > LIMITS.urlChars && text.length > 200) {
    text = text.slice(0, Math.floor(text.length * 0.85));
    url = make(text + note);
  }
  return { url, cut: true };
}

function parseIssueNumber(value) {
  const match = String(value ?? '').match(new RegExp(`github\\.com/${REPO.replace('/', '\\/')}/issues/(\\d+)`, 'i')) || String(value ?? '').match(/^#?(\d{1,7})$/);
  return match ? Number(match[1]) : null;
}

/** The diagnostics a maintainer needs, as plain text the user can read before it is sent. */
function diagnosticsText({ version, editor, theme, look, errors = [], extra = [] }) {
  const lines = [
    `Clanker Controller ${version}`,
    `Editor: ${editor}`,
    `OS: ${process.platform} ${os.release()} (${process.arch})`,
    theme ? `Theme: ${theme}${look ? `, ${look} look` : ''}` : '',
    ...extra,
  ].filter(Boolean);
  if (errors.length) lines.push('', 'Recent errors:', ...errors.map(entry => `- [${entry.source}] ${String(entry.message).split('\n')[0].slice(0, 240)}`));
  return scrub(lines.join('\n'));
}

const run = (file, args, { execImpl = execFile, input, timeout = 20000 } = {}) => new Promise((resolve, reject) => {
  const child = execImpl(file, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) { error.stderr = String(stderr || ''); reject(error); } else resolve(String(stdout));
  });
  if (input != null) { child?.stdin?.end(input); }
});

/** GitHub CLI state: is it installed and signed in, and as whom. Never throws. */
async function ghStatus(options) {
  try {
    const login = (await run('gh', ['api', 'user', '--jq', '.login'], { ...options, timeout: 8000 })).trim();
    return login ? { available: true, login } : { available: false };
  } catch { return { available: false }; }
}

async function ghCreate({ title, body }, options) {
  const out = await run('gh', ['api', `repos/${REPO}/issues`, '--method', 'POST', '--input', '-'], { ...options, input: JSON.stringify({ title, body }) });
  const issue = JSON.parse(out);
  return { number: issue.number, url: issue.html_url };
}

async function ghPatch(number, fields, options) {
  await run('gh', ['api', `repos/${REPO}/issues/${number}`, '--method', 'PATCH', '--input', '-'], { ...options, input: JSON.stringify(fields) });
}

async function getJson(url, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'clanker-controller' }, signal: AbortSignal.timeout(10000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  return response.json();
}

const summarize = issue => ({ number: issue.number, url: issue.html_url, state: issue.state, reason: issue.state_reason || '', comments: issue.comments || 0, updated: issue.updated_at, author: issue.user?.login || '', labels: (issue.labels || []).map(label => label.name) });

/** The public issue as it is now, or null when it is gone. */
async function fetchIssue(number, fetchImpl) {
  const issue = await getJson(`${API}/repos/${REPO}/issues/${number}`, fetchImpl);
  return issue ? summarize(issue) : null;
}

/** Finds the issue a browser submission became, by the marker in its body. */
async function findByMarker(id, fetchImpl) {
  const found = await getJson(`${API}/search/issues?${new URLSearchParams({ q: `repo:${REPO} is:issue in:body "clanker-report:${id}"`, per_page: '1' })}`, fetchImpl);
  return found?.items?.[0] ? summarize(found.items[0]) : null;
}

/** The user's reports, newest first, in one small JSON file. Only what this computer sent; GitHub holds the rest. */
class ReportStore {
  constructor(file) { this.file = file; }
  list() {
    try { const data = JSON.parse(fs.readFileSync(this.file, 'utf8')); return Array.isArray(data) ? data : []; } catch { return []; }
  }
  save(list) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(list.slice(0, LIMITS.reports), null, 1));
    fs.renameSync(temp, this.file);
  }
  put(report) {
    const list = this.list(), at = list.findIndex(item => item.id === report.id);
    if (at >= 0) list[at] = { ...list[at], ...report }; else list.unshift(report);
    this.save(list);
    return list.find(item => item.id === report.id);
  }
  remove(id) { this.save(this.list().filter(item => item.id !== id)); }
}

/** Files from the form (base64) saved to a folder the user can drag from. Returns { dir, names }. */
function stageFiles(root, id, files = []) {
  const accepted = (Array.isArray(files) ? files : []).slice(0, LIMITS.files);
  if (!accepted.length) return { dir: '', names: [] };
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const names = [];
  for (const file of accepted) {
    const bytes = Buffer.from(String(file?.data || ''), 'base64');
    if (!bytes.length || bytes.length > LIMITS.fileBytes) continue;
    const base = path.basename(String(file.name || 'file')).replace(/[^\w.\- ()]/g, '_').replace(/^\.+/, '').slice(0, 80) || 'file';
    const name = names.includes(base) ? `${names.length}-${base}` : base;
    fs.writeFileSync(path.join(dir, name), bytes);
    names.push(name);
  }
  return { dir, names };
}

class FeedbackService {
  /** vscode: { openExternal(url), copy(text), reveal(file), notify(text) }; context(): { version, editor, theme, look }. */
  constructor({ dir, host, context, log = () => {}, execImpl, fetchImpl }) {
    this.dir = dir; this.host = host; this.context = context; this.log = log; this.execImpl = execImpl; this.fetchImpl = fetchImpl;
    this.store = new ReportStore(path.join(dir, 'reports.json'));
    this.polls = new Map();
    this.replyCursor = 0;
  }

  diagnostics(errors) { return diagnosticsText({ ...this.context(), errors }); }

  async state(errors) {
    const gh = await ghStatus({ execImpl: this.execImpl });
    return { gh, diagnostics: this.diagnostics(errors), reports: this.store.list(), repo: REPO };
  }

  /** Files a new report. Resolves to { report, mode: 'cli' | 'browser', copied, folder }. */
  async submit(input, errors = []) {
    const clean = cleanReport(input);
    const id = crypto.randomUUID().slice(0, 12);
    const staged = stageFiles(path.join(this.dir, 'files'), id, input.files);
    const diagnostics = clean.diagnostics ? this.diagnostics(errors) : '';
    const body = buildBody({ id, type: clean.type, description: clean.description, diagnostics, files: staged.names });
    const base = { id, type: clean.type, title: clean.title, description: clean.description, diagnostics: clean.diagnostics, created: Date.now(), files: staged.names.length };
    const wantCli = input.channel !== 'browser' && !staged.names.length;
    if (wantCli && (await ghStatus({ execImpl: this.execImpl })).available) {
      try {
        const issue = await ghCreate({ title: clean.title, body }, { execImpl: this.execImpl });
        return { report: this.store.put({ ...base, ...issue, state: 'open', via: 'cli' }), mode: 'cli' };
      } catch (error) { this.log('GitHub CLI could not create the issue, opening the browser instead:', error.stderr || error.message); }
    }
    const { url, cut } = newIssueUrl({ title: clean.title, body, type: clean.type });
    if (cut) await this.host.copy(body);
    if (staged.dir) await this.host.reveal(path.join(staged.dir, staged.names[0] || ''));
    const report = this.store.put({ ...base, state: 'pending', via: 'browser' });
    await this.host.openExternal(url);
    this.watch(id);
    return { report, mode: 'browser', copied: cut, folder: staged.dir };
  }

  /** After a browser submission: look for the issue every few seconds for a few minutes, then stop. */
  watch(id, tries = 30) {
    clearTimeout(this.polls.get(id));
    const tick = async () => {
      const report = this.store.list().find(item => item.id === id);
      if (!report || report.number) return this.polls.delete(id);
      let found = null;
      try { found = await findByMarker(id, this.fetchImpl); } catch { /* rate limited: try again */ }
      if (found) { this.store.put({ id, ...found }); this.polls.delete(id); this.host.changed(); return; }
      if (--tries > 0) this.polls.set(id, setTimeout(tick, 10000)); else this.polls.delete(id);
    };
    this.polls.set(id, setTimeout(tick, 8000));
  }

  /** Brings every tracked report up to date with GitHub. */
  async refresh(reports = this.store.list()) {
    let newReplies = false;
    for (const report of reports) {
      try {
        if (report.number) {
          const issue = await fetchIssue(report.number, this.fetchImpl);
          const replies = {};
          if (issue?.author && issue.comments && issue.updated !== report.repliesCheckedAt) {
            try {
              const params = new URLSearchParams({ per_page: '100' });
              if (report.repliesCheckedAt) params.set('since', report.repliesCheckedAt);
              const comments = await getJson(`${API}/repos/${REPO}/issues/${report.number}/comments?${params}`, this.fetchImpl);
              if (Array.isArray(comments)) {
                replies.lastReplyId = comments.reduce((last, comment) =>
                  comment.user?.type === 'User' && comment.user.login !== issue.author && Number.isSafeInteger(comment.id) ? Math.max(last, comment.id) : last,
                report.lastReplyId || 0);
                replies.repliesCheckedAt = comments.length < 100 ? issue.updated : comments.at(-1)?.updated_at;
              }
            } catch { /* Leave the cursor alone and retry on the next check. */ }
          }
          const latest = this.store.list().find(item => item.id === report.id && item.number === report.number);
          if (latest) {
            if (replies.lastReplyId) {
              newReplies ||= replies.lastReplyId > (latest.lastReplyId || 0);
              replies.lastReplyId = Math.max(latest.lastReplyId || 0, replies.lastReplyId);
            }
            this.store.put({ id: report.id, ...(issue || { state: 'gone' }), ...replies });
          }
        } else if (report.via === 'browser' && Date.now() - report.created < 24 * 3600 * 1000) {
          const found = await findByMarker(report.id, this.fetchImpl);
          if (found) this.store.put({ id: report.id, ...found });
        }
      } catch { /* offline or rate limited: keep what we have */ }
    }
    if (newReplies) this.host.changed();
    return this.store.list();
  }

  watchReplies() {
    if (this.replyTimer) return;
    const check = async () => {
      if (this.checkingReplies) return;
      const reports = this.store.list().filter(report => report.number && report.state !== 'gone');
      if (!reports.length) return;
      const count = Math.min(3, reports.length);
      const batch = Array.from({ length: count }, (_, index) => reports[(this.replyCursor + index) % reports.length]);
      this.replyCursor = (this.replyCursor + count) % reports.length;
      this.checkingReplies = true;
      try { await this.refresh(batch); } finally { this.checkingReplies = false; }
    };
    this.replyTimer = setInterval(() => void check().catch(() => {}), 5 * 60 * 1000);
    this.replyTimer.unref?.();
    this.firstReplyCheck = setTimeout(() => void check().catch(() => {}), 15000);
    this.firstReplyCheck.unref?.();
  }

  markRepliesSeen(id) {
    const report = this.find(id);
    if (report.lastReplyId > (report.seenReplyId || 0)) {
      this.store.put({ id, seenReplyId: report.lastReplyId });
      this.host.changed();
    }
  }

  find(id) {
    const report = this.store.list().find(item => item.id === id);
    if (!report) throw new Error('That report is no longer in your list.');
    return report;
  }

  /** Changes a report's title and text. Through the CLI when it can; otherwise opens the issue on GitHub. */
  async edit(id, input) {
    const report = this.find(id), clean = cleanReport({ ...input, type: report.type });
    const body = buildBody({ id, type: report.type, description: clean.description, diagnostics: clean.diagnostics ? this.diagnostics([]) : '' });
    if (report.number && (await ghStatus({ execImpl: this.execImpl })).available) {
      await ghPatch(report.number, { title: clean.title, body }, { execImpl: this.execImpl });
      return { report: this.store.put({ id, title: clean.title, description: clean.description }), mode: 'cli' };
    }
    if (report.url) await this.host.openExternal(report.url);
    return { report: this.store.put({ id, title: clean.title, description: clean.description }), mode: 'browser' };
  }

  /** GitHub never lets an author delete an issue; closing it as "not planned" is what withdrawing means. */
  async withdraw(id) {
    const report = this.find(id);
    if (report.number && (await ghStatus({ execImpl: this.execImpl })).available) {
      await ghPatch(report.number, { state: 'closed', state_reason: 'not_planned' }, { execImpl: this.execImpl });
      return { report: this.store.put({ id, state: 'closed', reason: 'not_planned' }), mode: 'cli' };
    }
    if (report.url) await this.host.openExternal(report.url);
    return { report, mode: 'browser' };
  }

  async link(id, value) {
    const number = parseIssueNumber(value);
    if (!number) throw new Error('Paste the link to your issue, for example github.com/…/issues/42.');
    const issue = await fetchIssue(number, this.fetchImpl);
    if (!issue) throw new Error('GitHub does not know that issue.');
    return this.store.put({ id, ...issue });
  }

  forget(id) { clearTimeout(this.polls.get(id)); this.polls.delete(id); this.store.remove(id); this.host.changed(); }
  dispose() {
    for (const timer of this.polls.values()) clearTimeout(timer);
    this.polls.clear();
    clearInterval(this.replyTimer);
    clearTimeout(this.firstReplyCheck);
  }
}

module.exports = { FeedbackService, ReportStore, REPO, TYPES, LIMITS, MARKER, IMAGE, scrub, cleanReport, buildBody, newIssueUrl, parseIssueNumber, diagnosticsText, stageFiles, ghStatus, ghCreate, fetchIssue, findByMarker };
