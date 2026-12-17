/**
 * Operator-only publication preflight and explicit one-shot publisher for the one public
 * Clanker repository. Dry-run is credential-free. Writes require a local TTY confirmation.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, openSync, fstatSync, lstatSync, readSync, closeSync, rmSync, constants, fsyncSync, writeFileSync } from 'node:fs';
import { devNull, homedir, tmpdir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO = 'Alexander-Ettl/Clanker-Controller';
const REPO_ID = 1404296145;
const OWNER = 'Alexander-Ettl';
const ROOT = 'https://github.com/' + REPO;
const API = 'https://api.github.com/repos/' + REPO;
const RAW = 'https://raw.githubusercontent.com/' + REPO + '/';
const SHA = /^(?!0+$)[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const BRANCH = /^dots\/[a-f0-9]{24}$/;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const MAX_PATCH = 1024 * 1024;
const MAX_MANIFEST = 32 * 1024;
const MAX_BLOB = 512 * 1024;
const MAX_FILES = 32;
const MAX_EVIDENCE = 5 * 1024 * 1024;
const flags = ['--manifest', '--manifest-sha256', '--patch'] as const;
type Flag = typeof flags[number];
type Row = Record<string, unknown>;
type PublicResponse = { status: number; bytes: Uint8Array; type: string };
type PublicGet = (url: string, limit: number, notFound?: boolean) => Promise<PublicResponse>;
type Git = (argv: string[], input?: Buffer) => Buffer;
type Text = { title: string; body: string };
type Evidence = { url: string; sha256: string; kind: 'png' | 'gif'; inspectedBy: string };
type Manifest = {
  version: 1; repository: typeof REPO; repositoryId: typeof REPO_ID; operator: typeof OWNER;
  baseSha: string; branch: string; patchSha256: string; allowedFiles: string[];
  aiDisclosure: string; issue: Text; draftPr: Text; evidence: Evidence[];
  receipts: { issueNumber?: number; prNumber?: number; headSha?: string };
};
type Changes = { additions: Array<{path: string; contents: string}>; deletions: Array<{path: string}> };
type VerifiedPatch = { treeSha: string; paths: string[]; workflows: string[]; changes: Changes };
type Publisher = {
  inspect: (route: string) => unknown;
  write: (route: typeof BRANCH_ROUTE | typeof ISSUE_ROUTE | typeof PR_ROUTE | 'graphql', input: Row) => unknown;
};
type Journal = { record: (phase: string, detail?: Row) => void; close: () => void };
type PublishHost = {
  get: PublicGet; publisher: Publisher;
  confirm: (phrase: string, detail: Row) => Promise<boolean>;
  reserve: (manifest: Manifest, manifestDigest: string, treeSha: string) => Journal;
};
const GH_REPO = `repos/${REPO}` as const;
const BRANCH_ROUTE = `${GH_REPO}/git/refs` as const;
const ISSUE_ROUTE = `${GH_REPO}/issues` as const;
const PR_ROUTE = `${GH_REPO}/pulls` as const;

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function die(message: string): never { throw new Error(message); }

function row(value: unknown, required: string[], optional: string[] = []): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) die('Unexpected object shape.');
  const out = value as Row;
  if (required.some((key) => !Object.hasOwn(out, key)) || Object.keys(out).some((key) => !required.includes(key) && !optional.includes(key))) {
    die('Unexpected object fields.');
  }
  return out;
}

function object(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
}

function text(value: unknown, limit: number): string {
  if (typeof value !== 'string' || value.length > limit || value.trim() !== value || !value) die('Invalid text or length.');
  return value as string;
}

function match(value: unknown, pattern: RegExp): string {
  const checked = text(value, 256);
  if (!pattern.test(checked)) die('An identifier or digest has invalid syntax.');
  return checked;
}

function id(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) die('Invalid receipt number.');
  return value as number;
}

// This is a conservative rejection filter, not a proof that reviewed source is non-sensitive.
const privateMarkers = /(?:-----BEGIN [^-]+ PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-(?:proj-|ant-|live-)?)[A-Za-z0-9_-]{18,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|https?:\/\/[^/\s@]+@|(?:\/home\/|\/Users\/|[A-Za-z]:[\\/]Users[\\/]|sandbox:|file:\/\/|libfile[_-]|ccarenv_|attachments\/att_)|(?:^|[\s"'])(?:GITHUB_TOKEN|GH_TOKEN|ACCESS_TOKEN|TOKEN|API_KEY|PASSWORD|CLIENT_SECRET|SECRET)["']?\s*[=:]\s*["']?[A-Za-z0-9_-]{12,})/im;
const unsafeControls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;

function safeProse(value: unknown, limit: number): string {
  const checked = text(value, limit);
  if (privateMarkers.test(checked) || unsafeControls.test(checked) || checked.includes('\t')
    || /(?:@\w|\bclanker-report:|\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+(?:#\d+|https?:))/i.test(checked)) {
    die('Public prose contains a private, notifying, or automatic-action marker.');
  }
  return checked;
}

function pathScope(value: unknown): string {
  const path = text(value, 220);
  if (!/^(?:extensions\/chat\/|core\/|scripts\/|docs\/|(?:README|TODO)\.md$)/.test(path)
    || path.split('/').some((part) => !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(part)
      || part.endsWith('.') || /^(?:hooks?|credentials?|secrets?)(?:[_.-]|$)/i.test(part)
      || /(?:^id_(?:rsa|ed25519)|\.(?:pem|pfx|p12|key|kdbx)$)/i.test(part))) {
    die('A path is not a permitted, exact repository-relative source or documentation file.');
  }
  return path;
}

function evidenceProof(value: unknown, base: string): Evidence {
  const entry = row(value, ['url', 'sha256', 'kind', 'inspectedBy']);
  const url = text(entry.url, 400);
  const prefix = RAW + base + '/';
  if (entry.inspectedBy !== OWNER || (entry.kind !== 'png' && entry.kind !== 'gif')
    || !url.startsWith(prefix) || !pathScope(url.slice(prefix.length)).endsWith('.' + entry.kind)) {
    die('Evidence must be an owner-inspected public PNG/GIF already at the pinned base.');
  }
  return { url, sha256: match(entry.sha256, DIGEST), kind: entry.kind as Evidence['kind'], inspectedBy: OWNER };
}

function approvedText(value: unknown, marker: string, disclosure: string, media: Evidence[]): Text {
  const bodyInput = row(value, ['title', 'body']);
  const title = safeProse(bodyInput.title, 120);
  const body = safeProse(bodyInput.body, 6_000);
  const remainder = body.replace(marker, '');
  if (/\n|[<>]/.test(title) || body.split('\n').filter((line) => line === marker).length !== 1
    || body.split('\n').filter((line) => line === disclosure).length !== 1
    || /[<>]|(?:file|data|javascript|ftp):/i.test(remainder)) {
    die('Both bodies must contain the exact standalone task marker and AI disclosure, without HTML or extra markers.');
  }
  const urls = remainder.match(/https?:\/\/[^\s)\]>*]+/g) || [];
  const allowedMedia = new Set(media.map((item) => item.url));
  for (const raw of urls) {
    const url = new URL(raw);
    if (!allowedMedia.has(raw) && (url.origin !== 'https://github.com'
      || !(url.pathname === '/' + REPO || url.pathname.startsWith('/' + REPO + '/'))
      || url.search || url.hash)) die('Link is outside this public repository or the inspected evidence.');
  }
  for (const found of remainder.matchAll(/!\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
    if (!allowedMedia.has(found[1])) die('Embedded evidence was not approved.');
  }
  if (/!\[/.test(remainder.replace(/!\[[^\]\n]*\]\([^)]+\)/g, ''))) die('Use direct inspected evidence links only.');
  return { title, body };
}

export function parseManifest(raw: Uint8Array, approvedDigest: string): Manifest {
  if (!DIGEST.test(approvedDigest) || raw.byteLength > MAX_MANIFEST || sha256(raw) !== approvedDigest) {
    die('Manifest bytes do not match the operator-reviewed SHA-256.');
  }
  const data = row(JSON.parse(utf8.decode(raw)), [
    'version', 'repository', 'repositoryId', 'operator', 'baseSha', 'branch', 'patchSha256',
    'allowedFiles', 'aiDisclosure', 'issue', 'draftPr', 'evidence', 'receipts',
  ]);
  if (data.version !== 1 || data.repository !== REPO || data.repositoryId !== REPO_ID || data.operator !== OWNER) {
    die('This preflight only accepts the exact public Clanker repository and named operator.');
  }
  const baseSha = match(data.baseSha, SHA), branch = match(data.branch, BRANCH);
  const aiDisclosure = safeProse(data.aiDisclosure, 160);
  if (!/^AI assistance: [^\n]+$/u.test(aiDisclosure)) die('Supply the exact owner-reviewed AI disclosure, not a guessed identity.');
  if (!Array.isArray(data.allowedFiles) || !data.allowedFiles.length || data.allowedFiles.length > MAX_FILES) die('Select exact file paths.');
  const allowedFiles = (data.allowedFiles as unknown[]).map(pathScope).sort();
  if (new Set(allowedFiles.map((path) => path.toLowerCase())).size !== allowedFiles.length) die('Duplicate or case-ambiguous paths.');
  if (!Array.isArray(data.evidence) || data.evidence.length > 2) die('At most two inspected public evidence files.');
  const evidence = (data.evidence as unknown[]).map((value) => evidenceProof(value, baseSha));
  if (new Set(evidence.map((item) => item.url)).size !== evidence.length) die('Duplicate evidence.');
  const marker = '<!-- clanker-dot:' + branch.slice(5) + ' -->';
  const receipts: Manifest['receipts'] = {};
  const rawReceipts = row(data.receipts, [], ['issueNumber', 'prNumber', 'headSha']);
  if (Object.hasOwn(rawReceipts, 'headSha')) receipts.headSha = match(rawReceipts.headSha, SHA);
  if (Object.hasOwn(rawReceipts, 'issueNumber')) receipts.issueNumber = id(rawReceipts.issueNumber);
  if (Object.hasOwn(rawReceipts, 'prNumber')) {
    receipts.prNumber = id(rawReceipts.prNumber);
    if (!receipts.headSha || !receipts.issueNumber || receipts.headSha === baseSha) die('A known draft PR requires the verified issue and non-base head.');
  }
  return { version: 1, repository: REPO, repositoryId: REPO_ID, operator: OWNER, baseSha, branch,
    patchSha256: match(data.patchSha256, DIGEST), allowedFiles, aiDisclosure,
    issue: approvedText(data.issue, marker, aiDisclosure, evidence),
    draftPr: approvedText(data.draftPr, marker, aiDisclosure, evidence), evidence, receipts };
}

function verifyPatchBytes(manifest: Manifest, patch: Buffer): void {
  if (patch.length > MAX_PATCH || sha256(patch) !== manifest.patchSha256) die('Patch bytes do not match the approved SHA-256.');
  const parsed = utf8.decode(patch);
  if (!parsed.startsWith('diff --git ') || parsed.includes('\r') || parsed.includes('\u0000')) die('Use a canonical LF-only text patch.');
  for (const line of parsed.split('\n')) {
    if (line.startsWith('+') && (privateMarkers.test(line) || unsafeControls.test(line))) {
      die('New text contains a potential credential, private reference or unsafe character.');
    }
  }
}

export function inspectPatch(git: Git, manifest: Manifest, patch: Buffer): VerifiedPatch {
  verifyPatchBytes(manifest, patch);
  git(['read-tree', manifest.baseSha]);
  git(['apply', '--cached', '--check', '--whitespace=error', '-'], patch);
  git(['apply', '--cached', '--whitespace=error', '-'], patch);
  const raw = utf8.decode(git(['diff', '--cached', '--raw', '--no-renames', '--abbrev=40', '-z', manifest.baseSha, '--']));
  const columns = raw.split('\0');
  if (columns.pop() !== '' || columns.length % 2 !== 0 || !columns.length) die('No verified feature edit.');
  const paths: string[] = [];
  const changes: Changes = { additions: [], deletions: [] };
  for (let i = 0; i < columns.length; i += 2) {
    const [, oldMode, newMode, status] = /^:(000000|100644) (000000|100644) [a-f0-9]{40} [a-f0-9]{40} ([AMD])$/.exec(columns[i]) || [];
    if (!status || (status === 'A') !== (oldMode === '000000') || (status === 'D') !== (newMode === '000000')) {
      die('Only ordinary text additions, edits and removals are supported; no modes, links, or submodules.');
    }
    const path = pathScope(columns[i + 1]);
    if (!manifest.allowedFiles.includes(path)) die('Patch touches an unapproved file.');
    const blob = git(['cat-file', 'blob', status === 'D' ? manifest.baseSha + ':' + path : ':' + path]);
    if (blob.length > MAX_BLOB || blob.includes(0)) die('Only bounded plain-text files are supported.');
    const file = utf8.decode(blob);
    if (status === 'D') changes.deletions.push({ path });
    else {
      if (privateMarkers.test(file)) die('The complete resulting file contains a potential credential or private reference.');
      changes.additions.push({ path, contents: blob.toString('base64') });
    }
    paths.push(path);
  }
  if (paths.sort().join('\n') !== manifest.allowedFiles.join('\n')) die('The approved exact file set differs from the patch.');
  const canonical = git(['diff', '--cached', '--binary', '--full-index', '--no-ext-diff',
    '--no-textconv', '--no-renames', manifest.baseSha, '--']);
  if (!canonical.equals(patch)) die('Patch is not canonical relative to the published base. Regenerate and review it.');
  const treeSha = match(utf8.decode(git(['write-tree'])).trim(), SHA);
  const workflows = utf8.decode(git(['ls-tree', '-r', '-z', '--name-only', manifest.baseSha, '--', '.github/workflows']))
    .split('\0').filter(Boolean).sort();
  if (workflows.some((name) => !/^\.github\/workflows\/[a-zA-Z0-9_.-]+\.ya?ml$/.test(name))) {
    die('A workflow path could not be presented safely for operator review.');
  }
  return { treeSha, paths, workflows, changes };
}

async function publicGet(url: string, limit: number, notFound = false): Promise<PublicResponse> {
  if (!(url === API || url.startsWith(API + '/') || url.startsWith(RAW))) die('Unapproved public address.');
  const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(8_000),
    headers: { Accept: url.startsWith(RAW) ? '*/*' : 'application/vnd.github+json', 'User-Agent': 'Clanker-Operator-Preflight' } });
  if (notFound && response.status === 404) {
    await response.body?.cancel();
    return { status: 404, bytes: new Uint8Array(), type: '' };
  }
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    die('Public metadata or evidence is unavailable.');
  }
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const current = await reader.read();
      if (current.done) break;
      size += current.value.byteLength;
      if (size > limit) die('Public response exceeded the size bound.');
      chunks.push(current.value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  return { status: response.status, bytes: Buffer.concat(chunks), type: response.headers.get('content-type') || '' };
}

function decode(response: PublicResponse): unknown {
  if (response.status !== 200 || !/^application\/(?:vnd\.github\+)?json\b/i.test(response.type)) die('Unverified public response.');
  return JSON.parse(utf8.decode(response.bytes));
}

async function checkedMain(get: PublicGet, manifest: Manifest): Promise<number> {
  const repo = object(decode(await get(API, 128 * 1024)));
  if (repo.full_name !== REPO || repo.id !== REPO_ID || repo.private !== false || repo.visibility !== 'public'
    || repo.default_branch !== 'main' || repo.archived !== false || repo.disabled !== false || object(repo.owner).login !== OWNER) {
    die('Repository identity or visibility does not match the exact approved public destination.');
  }
  const ownerId = id(object(repo.owner).id);
  const main = object(decode(await get(API + '/git/ref/heads/main', 64 * 1024)));
  const commit = object(main.object);
  if (main.ref !== 'refs/heads/main' || commit.type !== 'commit' || commit.sha !== manifest.baseSha) {
    die('Published main changed or does not match the reviewed base SHA.');
  }
  return ownerId;
}

export async function checkEvidence(get: PublicGet, manifest: Manifest): Promise<void> {
  for (const item of manifest.evidence) {
    const fetched = await get(item.url, MAX_EVIDENCE);
    const bytes = Buffer.from(fetched.bytes);
    const signature = item.kind === 'png'
      ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : /^(GIF87a|GIF89a)$/.test(bytes.subarray(0, 6).toString('ascii'));
    const type = fetched.type.split(';')[0].trim();
    if (fetched.status !== 200 || !signature || (type !== 'image/' + item.kind && type !== 'application/octet-stream')
      || sha256(bytes) !== item.sha256) die('Inspected evidence bytes or media type did not match.');
  }
}

export async function inspectPublic(
  get: PublicGet, manifest: Manifest, prepared: VerifiedPatch, ownerId: number,
): Promise<{ branch: string; issue: string; draftPr: string }> {
  const ref = await get(API + '/git/ref/heads/' + manifest.branch, 64 * 1024, true);
  let head: string | null = null;
  if (ref.status !== 404) {
    const record = object(decode(ref));
    if (record.ref !== 'refs/heads/' + manifest.branch || object(record.object).type !== 'commit') die('Assigned branch identity did not verify.');
    head = match(object(record.object).sha, SHA);
    if (head !== manifest.receipts.headSha) die('Assigned branch already exists or its approved head changed.');
    if (head !== manifest.baseSha) {
      const commit = object(decode(await get(API + '/git/commits/' + head, 128 * 1024)));
      if (commit.sha !== head || object(commit.tree).sha !== prepared.treeSha || !Array.isArray(commit.parents)
        || commit.parents.length !== 1 || object(commit.parents[0]).sha !== manifest.baseSha) {
        die('Existing head is not the exact reviewed feature tree on the pinned base.');
      }
    }
  } else if (manifest.receipts.headSha) die('Previously verified assigned head is missing.');

  const creatorMatches = (record: Row) => object(record.user).login === OWNER && object(record.user).id === ownerId;
  let issue = 'unknown; operator must reconcile exact task marker before any creation';
  if (manifest.receipts.issueNumber) {
    const record = object(decode(await get(API + '/issues/' + manifest.receipts.issueNumber, 128 * 1024)));
    if (record.number !== manifest.receipts.issueNumber || record.state !== 'open' || record.pull_request
      || !creatorMatches(record) || record.title !== manifest.issue.title || record.body !== manifest.issue.body) {
      die('Known issue no longer matches the approved record and operator.');
    }
    issue = ROOT + '/issues/' + manifest.receipts.issueNumber;
  }
  const query = new URLSearchParams({ head: OWNER + ':' + manifest.branch, state: 'all', per_page: '2' });
  const prs = decode(await get(API + '/pulls?' + query.toString(), 512 * 1024));
  if (!Array.isArray(prs) || prs.length > 1) die('Assigned branch PR state is ambiguous.');
  let draftPr = 'none observed; absence is not write authorization';
  if (prs.length === 1) {
    const record = object(prs[0]);
    const base = object(record.base), branch = object(record.head);
    if (!head || head === manifest.baseSha || !manifest.receipts.prNumber || record.number !== manifest.receipts.prNumber
      || record.state !== 'open' || record.draft !== true || record.merged_at
      || !creatorMatches(record) || record.title !== manifest.draftPr.title || record.body !== manifest.draftPr.body
      || object(base.repo).id !== REPO_ID || base.ref !== 'main' || base.sha !== manifest.baseSha
      || object(branch.repo).id !== REPO_ID || branch.ref !== manifest.branch || branch.sha !== head) {
      die('Existing PR is not the one approved open draft with matching repo, refs, and head.');
    }
    draftPr = ROOT + '/pull/' + manifest.receipts.prNumber;
  } else if (manifest.receipts.prNumber) die('Previously verified draft PR is missing.');
  return { branch: head || 'not found', issue, draftPr };
}
function exactHead(ref: PublicResponse, branch: string): string | null {
    if (ref.status === 404) return null;
    const value = object(decode(ref));
    if (value.ref !== 'refs/heads/' + branch || object(value.object).type !== 'commit') die('Assigned branch identity did not verify.');
    return match(object(value.object).sha, SHA);
}

function pullQuery(manifest: Manifest): string {
  return new URLSearchParams({ head: OWNER + ':' + manifest.branch, state: 'all', per_page: '2' }).toString();
}

function checkOperator(publisher: Publisher, ownerId: number): void {
  const who = object(publisher.inspect('user'));
  const repo = object(publisher.inspect(GH_REPO));
  if (who.login !== OWNER || who.id !== ownerId || repo.full_name !== REPO || repo.id !== REPO_ID
    || repo.private !== false || repo.visibility !== 'public' || repo.default_branch !== 'main'
    || repo.archived !== false || repo.disabled !== false || repo.has_issues !== true
    || object(repo.owner).id !== ownerId || object(repo.permissions).push !== true) {
    die('Authenticated GitHub actor or repository write prerequisites did not verify.');
  }
}

function requireNoIssue(publisher: Publisher, manifest: Manifest): void {
  const marker = '<!-- clanker-dot:' + manifest.branch.slice(5) + ' -->';
  for (let page = 1; page <= 6; page++) {
    // Direct listing of all issue states, not search-index absence. Bound and fail closed.
    const rows = publisher.inspect(ISSUE_ROUTE + '?state=all&sort=created&direction=desc&per_page=50&page=' + page);
    if (!Array.isArray(rows) || rows.length > 50) die('Issue listing is incomplete or ambiguous.');
    if (rows.some((item) => {
      const row = object(item);
      return !row.pull_request && typeof row.body === 'string' && row.body.includes(marker);
    })) die('That task marker already has an issue. Inspect it instead of creating another.');
    if (rows.length < 50) return;
  }
  die('Issue history exceeds the bounded duplicate check; no issue creation is allowed.');
}

function requireNoPr(publisher: Publisher, manifest: Manifest): void {
  const rows = publisher.inspect(PR_ROUTE + '?' + pullQuery(manifest));
  if (!Array.isArray(rows) || rows.length) die('A pull request already exists for the assigned branch or its state is ambiguous.');
}

// The mutation uses the GitHub compare-and-set head argument, never a push or force update.
const CREATE_COMMIT = 'mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }';

export async function publishOnce(manifest: Manifest, digest: string, prepared: VerifiedPatch, host: PublishHost) {
  if (manifest.repository !== REPO || manifest.repositoryId !== REPO_ID || manifest.operator !== OWNER
    || !DIGEST.test(digest) || !SHA.test(manifest.baseSha) || !BRANCH.test(manifest.branch)
    || !SHA.test(prepared.treeSha) || prepared.paths.join('\n') !== manifest.allowedFiles.join('\n')
    || [...prepared.changes.additions, ...prepared.changes.deletions].map(({ path }) => path).sort().join('\n') !== prepared.paths.join('\n')) {
    die('Prepared publication is outside the independently reviewed scope.');
  }
  if (Object.keys(manifest.receipts).length) die('Existing receipts are read-only; there is no automated follow-up or write retry.');
  const ownerId = await checkedMain(host.get, manifest);
  await checkEvidence(host.get, manifest);
  const readHead = async () => exactHead(await host.get(API + '/git/ref/heads/' + manifest.branch, 64 * 1024, true), manifest.branch);
  const pin = async (head: string | null) => {
    checkOperator(host.publisher, ownerId);
    if (await readHead() !== head) die('Assigned branch moved or appeared.');
    if (await checkedMain(host.get, manifest) !== ownerId) die('Public owner changed.');
  };
  if (await readHead() !== null) die('The assigned branch already exists. This publisher never changes an existing branch.');
  const phrase = 'Publish ' + REPO + ' ' + manifest.branch + ' ' + manifest.baseSha;
  if (!await host.confirm(phrase, {
    repository: REPO, repositoryId: REPO_ID, expectedOperator: OWNER,
    branch: manifest.branch, baseSha: manifest.baseSha, treeSha: prepared.treeSha,
    manifestSha256: digest, patchSha256: manifest.patchSha256, approvedFiles: prepared.paths,
    issueTitle: manifest.issue.title, issueBody: manifest.issue.body,
    draftTitle: manifest.draftPr.title, draftBody: manifest.draftPr.body,
    workflows: prepared.workflows,
    actions: 'Create one branch, one commit, one issue and one draft PR; issue and PR events may run repository workflows.',
    retry: 'One-shot per task. An ambiguous response stops and preserves the local receipt; never run it again to recover.',
  })) die('Operator did not confirm the exact publication.');

  checkOperator(host.publisher, ownerId);
  requireNoIssue(host.publisher, manifest);
  requireNoPr(host.publisher, manifest);
  await pin(null);
  const journal = host.reserve(manifest, digest, prepared.treeSha);
  let mutated = false;
  try {
    journal.record('branch-pending');
    mutated = true; // ambiguity starts before handing any request to the transport
    const branch = object(host.publisher.write(BRANCH_ROUTE, { ref: 'refs/heads/' + manifest.branch, sha: manifest.baseSha }));
    if (branch.ref !== 'refs/heads/' + manifest.branch || object(branch.object).sha !== manifest.baseSha) {
      die('Branch creation response did not match the reviewed base.');
    }
    journal.record('branch-created', { head: manifest.baseSha });
    await pin(manifest.baseSha);
    journal.record('commit-pending', { expectedHead: manifest.baseSha });
    const commit = object(host.publisher.write('graphql', {
      query: CREATE_COMMIT,
      variables: { input: {
        branch: { repositoryNameWithOwner: REPO, branchName: manifest.branch },
        expectedHeadOid: manifest.baseSha,
        message: { headline: 'Clanker review task ' + manifest.branch.slice(5) },
        fileChanges: prepared.changes,
      } },
    }));
    if (commit.errors) die('GitHub did not confirm the expected-head commit.');
    const head = match(object(object(object(commit.data).createCommitOnBranch).commit).oid, SHA);
    journal.record('commit-reported', { head });
    if (head === manifest.baseSha) die('No distinct reviewed feature commit was confirmed.');
    const actual = object(decode(await host.get(API + '/git/commits/' + head, 128 * 1024)));
    const author = object(object(host.publisher.inspect(GH_REPO + '/commits/' + head)).author);
    if (actual.sha !== head || object(actual.tree).sha !== prepared.treeSha || !Array.isArray(actual.parents)
      || actual.parents.length !== 1 || object(actual.parents[0]).sha !== manifest.baseSha
      || author.login !== OWNER || author.id !== ownerId) die('The feature tree, parent or author identity did not verify.');

    requireNoIssue(host.publisher, manifest);
    await pin(head);
    journal.record('issue-pending');
    const issue = object(host.publisher.write(ISSUE_ROUTE, manifest.issue));
    const issueNumber = id(issue.number);
    journal.record('issue-reported', { issueNumber });
    if (issue.state !== 'open' || object(issue.user).login !== OWNER || object(issue.user).id !== ownerId
      || issue.title !== manifest.issue.title || issue.body !== manifest.issue.body) die('The issue identity or approved text did not verify.');

    requireNoPr(host.publisher, manifest);
    await pin(head);
    journal.record('draft-pr-pending', { issueNumber, head });
    const pr = object(host.publisher.write(PR_ROUTE, { ...manifest.draftPr, base: 'main', head: manifest.branch, draft: true }));
    const prNumber = id(pr.number);
    journal.record('draft-pr-reported', { issueNumber, prNumber, head });
    const headState = object(pr.head), baseState = object(pr.base);
    if (pr.state !== 'open' || pr.draft !== true || pr.merged_at || object(pr.user).login !== OWNER || object(pr.user).id !== ownerId
      || pr.title !== manifest.draftPr.title || pr.body !== manifest.draftPr.body
      || object(headState.repo).id !== REPO_ID || headState.ref !== manifest.branch || headState.sha !== head
      || object(baseState.repo).id !== REPO_ID || baseState.ref !== 'main' || baseState.sha !== manifest.baseSha) {
      die('Draft PR identity or base/head did not verify. Do not merge it.');
    }
    await pin(head); // REST does not atomically bind PR creation to an expected base SHA.
    journal.record('verified', { issueNumber, prNumber, head });
    return { status: 'published-draft', issue: ROOT + '/issues/' + issueNumber, draftPr: ROOT + '/pull/' + prNumber, headSha: head,
      authenticatedOperator: OWNER, checks: 'unknown; repository event workflows may be running' };
  } catch (error) {
    try { journal.record('stopped'); } catch { /* an existing slot still blocks any automatic retry */ }
    if (mutated) die('Publication stopped after a possible write. Inspect GitHub and the retained one-shot receipt; do not retry or merge.'
      + (error instanceof Error ? ' ' + error.message : ''));
    throw error;
  } finally { journal.close(); }
}

function scopedGh(): Publisher {
  // Use only the operator's saved GitHub CLI session; do not import ambient token variables,
  // query OAuth token contents, or pass credentials to another process other than gh.
  const keys = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'PATHEXT',
    'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'XDG_CONFIG_HOME'];
  const env = Object.fromEntries(keys.flatMap((key) => process.env[key] ? [[key, process.env[key]]] : []));
  Object.assign(env, { GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1',
    GH_NO_EXTENSION_UPDATE_NOTIFIER: '1', GH_PAGER: 'cat', NO_COLOR: '1' });
  const call = (method: 'GET' | 'POST', route: string, payload?: Row) => {
    const result = spawnSync('gh', ['api', '--hostname', 'github.com', '--method', method, route,
      ...(payload ? ['--input', '-'] : [])], { env, input: payload ? JSON.stringify(payload) : undefined,
      shell: false, windowsHide: true, timeout: 25_000, maxBuffer: 2 * MAX_PATCH, encoding: 'utf8' });
    if (result.status !== 0 || result.error) die('GitHub CLI did not confirm the requested operation.');
    try { return JSON.parse(result.stdout); } catch { return die('GitHub CLI returned no verifiable receipt.'); }
  };
  return { inspect: (route) => call('GET', route), write: (route, payload) => call('POST', route, payload) };
}

export function reserveSlot(manifest: Manifest, manifestDigest: string, treeSha: string, home = homedir()): Journal {
  if (!BRANCH.test(manifest.branch)) die('Invalid one-shot receipt identity.');
  const root = join(home, '.clanker-operator-publications');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const directory = lstatSync(root);
  if (!directory.isDirectory() || directory.isSymbolicLink() || (directory.mode & 0o077)
    || directory.uid !== process.getuid?.()) die('Publication receipt directory is not private.');
  const filename = join(root, manifest.branch.slice(5) + '.jsonl');
  let file: number;
  try { file = openSync(filename, 'wx', 0o600); }
  catch { return die('This task already has a one-shot receipt, or the receipt could not be reserved. Do not retry writes.'); }
  const record = (phase: string, detail: Row = {}) => {
    writeFileSync(file, JSON.stringify({ phase, ...detail }) + '\n', 'utf8');
    fsyncSync(file);
  };
  try {
    record('reserved', { repositoryId: REPO_ID, branch: manifest.branch, manifestDigest, treeSha });
    for (const dir of [root, home]) {
      const parent = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { fsyncSync(parent); } finally { closeSync(parent); }
    }
    return { record, close: () => closeSync(file) };
  } catch {
    closeSync(file);
    return die('Could not durably reserve the publication receipt. No writes were attempted.');
  }
}

async function ttyConfirm(phrase: string, detail: Row): Promise<boolean> {
  if (process.platform === 'win32' || !process.stdin.isTTY || !process.stdout.isTTY) {
    die('Publishing requires an interactive Unix terminal with a durable receipt directory.');
  }
  console.log(JSON.stringify(detail, null, 2));
  const tty = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const response = await tty.question('One-shot public publication. Type exactly:\n' + phrase + '\n> ');
    return response === phrase;
  } finally { tty.close(); }
}

function boundedFile(path: string, limit: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) die('Input must be a bounded regular file.');
    const buffer = Buffer.alloc(limit + 1);
    let at = 0;
    for (let length; (length = readSync(fd, buffer, at, buffer.length - at, null)) > 0;) at += length;
    if (at > limit) die('Input exceeded the size limit.');
    return buffer.subarray(0, at);
  } finally { closeSync(fd); }
}

function safeGit(cwd: string, home: string, argv: string[], input?: Buffer): Buffer {
  const keys = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'PATHEXT', 'TEMP', 'TMP'];
  const env = Object.fromEntries(keys.flatMap((key) => process.env[key] ? [[key, process.env[key]]] : []));
  Object.assign(env, { HOME: home, USERPROFILE: home, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_COUNT: '0', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https' });
  const result = spawnSync('git', ['-c', 'core.hooksPath=' + devNull,
    '-c', 'credential.helper=', '-c', 'http.followRedirects=false', ...argv],
    { cwd, env, input, shell: false, maxBuffer: 2 * MAX_PATCH, timeout: 120_000, windowsHide: true });
  if (result.status !== 0 || result.error) die('Isolated Git preflight failed. Check the reviewed canonical patch and public base.');
  return result.stdout;
}

async function run(args: string[]): Promise<void> {
  if (!args.length || args.join(' ') === '--help') {
    console.log('Dry-run: node scripts/clanker-github-preflight.mts --manifest <file> --manifest-sha256 <approved hash> --patch <file>\nFor a fresh, reviewed task only: add --publish --allow-repo-workflows and explicitly confirm in the terminal.');
    return;
  }
  const values = new Map<Flag, string>();
  const switches = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    if (['--dry-run', '--publish', '--allow-repo-workflows'].includes(args[i])) {
      if (switches.has(args[i])) die('Duplicate mode flag.');
      switches.add(args[i]);
      continue;
    }
    const flag = args[i] as Flag;
    const value = args[++i];
    if (!flags.includes(flag) || values.has(flag) || !value || value.startsWith('--')) die('Unknown or incomplete operator input.');
    values.set(flag, value);
  }
  if (values.size !== flags.length) die('Manifest, independent approved manifest SHA-256, and patch are required.');
  const publish = switches.has('--publish');
  if (publish !== switches.has('--allow-repo-workflows') || (publish && switches.has('--dry-run'))) {
    die('Publishing requires explicit workflow opt-in; use dry-run by itself otherwise.');
  }
  if (publish && (process.platform === 'win32' || !process.stdin.isTTY || !process.stdout.isTTY)) {
    die('This one-shot publisher requires an interactive Unix terminal.');
  }
  const manifest = parseManifest(boundedFile(values.get('--manifest')!, MAX_MANIFEST), values.get('--manifest-sha256')!);
  const patch = boundedFile(values.get('--patch')!, MAX_PATCH);
  verifyPatchBytes(manifest, patch);
  const owner = await checkedMain(publicGet, manifest);
  if (!publish) await checkEvidence(publicGet, manifest);
  const scratch = mkdtempSync(join(tmpdir(), 'clanker-pub-preflight-'));
  try {
    safeGit(scratch, scratch, ['clone', '--bare', '--depth=1', '--filter=blob:none', '--no-tags',
      '--single-branch', '--branch=main', '--template=', '--', ROOT + '.git', 'source.git']);
    const git: Git = (argv, input) => safeGit(join(scratch, 'source.git'), scratch, argv, input);
    if (utf8.decode(git(['rev-parse', '--verify', 'refs/heads/main^{commit}'])).trim() !== manifest.baseSha) {
      die('Bare public fetch did not resolve to the reviewed SHA.');
    }
    const prepared = inspectPatch(git, manifest, patch);
    const observed = await inspectPublic(publicGet, manifest, prepared, owner);
    if (await checkedMain(publicGet, manifest) !== owner) die('Public owner changed during preflight.');
    if (publish) {
      const result = await publishOnce(manifest, values.get('--manifest-sha256')!, prepared,
        { get: publicGet, publisher: scopedGh(), confirm: ttyConfirm, reserve: reserveSlot });
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(JSON.stringify({ status: 'verified-preflight-only', repository: REPO, repositoryId: REPO_ID,
      expectedOperator: OWNER, authenticatedOperatorVerified: false, aiIdentity: 'operator-attested, not independently verified',
      baseRef: 'refs/heads/main', baseSha: manifest.baseSha, headRef: 'refs/heads/' + manifest.branch,
      manifestSha256: values.get('--manifest-sha256'), patchSha256: manifest.patchSha256,
      issueBodySha256: sha256(Buffer.from(manifest.issue.body)), draftPrBodySha256: sha256(Buffer.from(manifest.draftPr.body)),
      requestedPublication: { issue: 1, draftPr: 1, autoMerge: false },
      evidenceSha256: manifest.evidence.map((item) => item.sha256), treeSha: prepared.treeSha,
      paths: prepared.paths, workflows: prepared.workflows, observed,
      publishingEnabled: false, ciStatus: 'not queried or triggered',
      blockers: ['Verify authenticated actor, action permissions, and workflow side effects separately.',
        'No atomic expected PR base SHA or exactly-once issue creation is established.',
        'Absence in a public response is not authority to write or retry.'],
    }, null, 2));
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error && !/^(?:SyntaxError|TypeError)$/.test(error.name)
      && !/(?:\bENOENT\b|\bEACCES\b|\bENOTDIR\b|failed to fetch|timed out)/i.test(error.message)
      ? error.message : 'Could not verify the exact reviewed input or public metadata.';
    console.error('Preflight stopped: ' + message);
    process.exitCode = 1;
  });
}
