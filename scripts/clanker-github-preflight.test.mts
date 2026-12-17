import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkEvidence, inspectPatch, inspectPublic, parseManifest, publishOnce, reserveSlot } from './clanker-github-preflight.mts';

const repo = 'Alexander-Ettl/Clanker-Controller';
const owner = 'Alexander-Ettl';
const id = 1404296145;
const ownerId = 24;
const base = '1'.repeat(40);
const head = '2'.repeat(40);
const tree = '3'.repeat(40);
const branch = 'dots/' + 'a'.repeat(24);
const body = 'Reviewed change.\nAI assistance: verified test provider / model.\n<!-- clanker-dot:' + branch.slice(5) + ' -->';
const digest = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const name = 'README.md';
const file = 'docs/example.md';
const change = { additions: [{ path: file, contents: 'YWJjCg==' }], deletions: [] };
const prep = { treeSha: tree, paths: [file], workflows: ['.github/workflows/ci.yml'], changes: change };

function input(patch: Buffer = Buffer.from('unused'), sha = base) {
  return { version: 1, repository: repo, repositoryId: id, operator: owner,
    baseSha: sha, branch, patchSha256: digest(patch), allowedFiles: [file],
    aiDisclosure: 'AI assistance: verified test provider / model.',
    issue: { title: 'Reviewed issue', body }, draftPr: { title: 'Reviewed draft', body },
    evidence: [], receipts: {},
  };
}
function parse(value: unknown = input()) {
  const raw = Buffer.from(JSON.stringify(value));
  return parseManifest(raw, digest(raw));
}
const response = (value: unknown, status = 200) =>
  ({ status, type: 'application/json', bytes: Buffer.from(JSON.stringify(value)) });

test('manifest locks exact owner, public destination, branch, reviewed file set and approved prose', () => {
  const value = input();
  assert.equal(parse(value).branch, branch);
  assert.throws(() => parseManifest(Buffer.from(JSON.stringify(value)), 'a'.repeat(64)), /operator-reviewed/);
  assert.throws(() => parse({ ...value, repository: 'other/Other' }), /exact public/);
  assert.throws(() => parse({ ...value, branch: 'main' }), /syntax/);
  assert.throws(() => parse({ ...value, allowedFiles: ['.github/workflows/ci.yml'] }), /permitted/);
  assert.throws(() => parse({ ...value, draftPr: { title: 'Review', body: 'Owner exact body is missing' } }), /task marker/);
  assert.throws(() => parse({ ...value, issue: { ...value.issue, body: body + '\nFixes #42' } }), /automatic-action/);
  assert.throws(() => parse({ ...value, issue: { ...value.issue, body: body + '\n/home/operator/notes.txt' } }), /private/);
});


test('optional public evidence is checked against the exact approved media hash', async () => {
  const clean = input();
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0]);
  const url = 'https://raw.githubusercontent.com/' + repo + '/' + base + '/docs/screenshot_crop.png';
  const manifest = parse({ ...clean,
    draftPr: { ...clean.draftPr, body: body + '\n![Reviewed crop](' + url + ')' },
    evidence: [{ url, sha256: digest(png), kind: 'png', inspectedBy: owner }],
  });
  const reply = (bytes: Buffer) => async (actual: string) => {
    assert.equal(actual, url);
    return { status: 200, type: 'image/png', bytes };
  };
  await checkEvidence(reply(png), manifest);
  await assert.rejects(() => checkEvidence(reply(Buffer.concat([png, Buffer.of(1)])), manifest), /did not match/);
  assert.throws(() => parse({ ...clean, draftPr: { ...clean.draftPr, body: body + '\n![Crop](' + url + ')' } }), /outside|not approved/);
});

test('the actual command rejects noninteractive or implicit publication without opening files or credentials', () => {
  const script = fileURLToPath(new URL('./clanker-github-preflight.mts', import.meta.url));
  const args = ['--manifest', 'not-read.json', '--manifest-sha256', 'a'.repeat(64), '--patch', 'not-read.patch', '--publish'];
  const missingOptIn = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  assert.equal(missingOptIn.status, 1);
  assert.match(missingOptIn.stderr, /explicit workflow opt-in/);
  const notTty = spawnSync(process.execPath, [script, ...args, '--allow-repo-workflows'], { encoding: 'utf8' });
  assert.equal(notTty.status, 1);
  assert.match(notTty.stderr, /interactive Unix terminal/);
});

test('isolated bare-index fixture checks only the exact canonical feature patch', t => {
  const root = mkdtempSync(join(tmpdir(), 'clanker-pub-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const gitAt = (cwd: string) => (args: string[], stdin?: Buffer): Buffer => {
    const res = spawnSync('git', ['-c', 'core.hooksPath=' + devNull, '-c', 'core.autocrlf=false', ...args],
      { cwd, input: stdin, shell: false });
    assert.equal(res.status, 0, res.stderr?.toString());
    return res.stdout;
  };
  const git = gitAt(root);
  git(['init', '-q', '--template=']);
  git(['config', 'user.name', 'Fixture']);
  git(['config', 'user.email', 'fixture@example.com']);
  writeFileSync(join(root, 'README.md'), 'public base\n');
  git(['add', 'README.md']);
  git(['commit', '-qm', 'fixture']);
  const sha = git(['rev-parse', 'HEAD']).toString().trim();
  writeFileSync(join(root, 'README.md'), 'public feature\n');
  git(['add', 'README.md']);
  const patch = git(['diff', '--cached', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-renames', sha, '--']);
  git(['clone', '--bare', '--template=', root, 'fixture.git']);
  const bare = gitAt(join(root, 'fixture.git'));
  const manifest = parse({ ...input(patch, sha), allowedFiles: [name] });
  const result = inspectPatch(bare, manifest, patch);
  assert.deepEqual(result.paths, [name]);
  assert.equal(Buffer.from(result.changes.additions[0].contents, 'base64').toString(), 'public feature\n');
  assert.throws(() => inspectPatch(bare, parse(input(patch, sha)), patch), /unapproved file/);
  assert.throws(() => inspectPatch(bare, manifest, Buffer.from('different')), /approved SHA-256/);
});

function fake(setup: { movedAfterPr?: boolean; issueAckLost?: boolean; canPush?: boolean; cancel?: boolean; existingIssue?: boolean } = {}) {
  const phases: Array<[string, Record<string, unknown> | undefined]> = [];
  const writes: Array<[string, Record<string, unknown>]> = [];
  let remoteHead: string | null = null;
  let main = base;
  let claimed = false;
  const repoRecord = { full_name: repo, id, visibility: 'public', private: false, default_branch: 'main',
    archived: false, disabled: false, has_issues: true, owner: { login: owner, id: ownerId },
    permissions: { push: setup.canPush ?? true } };
  const createdIssue = { number: 7, state: 'open', title: 'Reviewed issue', body, user: repoRecord.owner };
  const createdPr = { number: 9, state: 'open', merged_at: null, draft: true, title: 'Reviewed draft', body,
    user: repoRecord.owner, base: { repo: { id }, ref: 'main', sha: base },
    head: { repo: { id }, ref: branch, sha: head } };
  const get = async (url: string) => {
    const api = 'https://api.github.com/repos/' + repo;
    if (url === api) return response(repoRecord);
    if (url === api + '/git/ref/heads/main') return response({ ref: 'refs/heads/main', object: { type: 'commit', sha: main } });
    if (url === api + '/git/ref/heads/' + branch) return remoteHead ?
      response({ ref: 'refs/heads/' + branch, object: { type: 'commit', sha: remoteHead } }) : response({}, 404);
    if (url === api + '/git/commits/' + head) return response({ sha: head, tree: { sha: tree }, parents: [{ sha: base }] });
    if (url === api + '/issues/7') return response(createdIssue);
    if (url.startsWith(api + '/pulls?')) return response(remoteHead === head ? [createdPr] : []);
    assert.fail('Unexpected public lookup ' + url);
  };
  const host = { get, publisher: {
    inspect(route: string) {
      if (route === 'user') return repoRecord.owner;
      if (route === 'repos/' + repo) return repoRecord;
      if (route.endsWith('/commits/' + head)) return { author: repoRecord.owner };
      if (route.includes('/issues?')) return setup.existingIssue ? [createdIssue] : [];
      if (route.includes('/pulls?')) return [];
      assert.fail('Unexpected read');
    },
    write(route: string, payload: Record<string, unknown>) {
      assert.equal(claimed, true);
      writes.push([route, payload]);
      if (route.endsWith('/git/refs')) {
        assert.equal(remoteHead, null);
        remoteHead = base;
        return { ref: 'refs/heads/' + branch, object: { sha: base } };
      }
      if (route === 'graphql') {
        assert.equal(remoteHead, base);
        remoteHead = head;
        return { data: { createCommitOnBranch: { commit: { oid: head } } } };
      }
      if (route.endsWith('/issues')) {
        if (setup.issueAckLost) throw new Error('Mock response lost.');
        return createdIssue;
      }
      if (route.endsWith('/pulls')) {
        if (setup.movedAfterPr) main = '4'.repeat(40);
        return createdPr;
      }
      assert.fail('Unexpected write');
    },
  }, confirm: async (phrase: string, detail: Record<string, unknown>) => {
    assert.equal(phrase, 'Publish ' + repo + ' ' + branch + ' ' + base);
    assert.deepEqual(detail.workflows, prep.workflows);
    return !setup.cancel;
  }, reserve: () => {
    assert.equal(claimed, false);
    claimed = true;
    return { record: (phase: string, detail?: Record<string, unknown>) => phases.push([phase, detail]), close: () => {} };
  } };
  return { host, phases, writes };
}

test('mocked manual publish authenticates the owner and makes exactly one bounded draft flow', async () => {
  const fixture = fake();
  const result = await publishOnce(parse(), 'b'.repeat(64), prep, fixture.host);
  assert.equal(result.status, 'published-draft');
  const routes = fixture.writes.map(([route]) => route);
  assert.deepEqual(routes, ['repos/' + repo + '/git/refs', 'graphql', 'repos/' + repo + '/issues', 'repos/' + repo + '/pulls']);
  assert.deepEqual(fixture.writes[0][1], { ref: 'refs/heads/' + branch, sha: base });
  const mutation = fixture.writes[1][1] as { variables: { input: Record<string, unknown> } };
  assert.equal(mutation.variables.input.expectedHeadOid, base);
  assert.deepEqual(mutation.variables.input.fileChanges, change);
  assert.deepEqual(fixture.writes[3][1], { title: 'Reviewed draft', body, base: 'main', head: branch, draft: true });
  assert.equal(fixture.phases.at(-1)?.[0], 'verified');

  const resumed = parse({ ...input(), receipts: { headSha: head, issueNumber: 7, prNumber: 9 } });
  const readback = await inspectPublic(fixture.host.get, resumed, prep, ownerId);
  assert.equal(readback.draftPr, 'https://github.com/' + repo + '/pull/9');
  await assert.rejects(() => publishOnce(resumed, 'b'.repeat(64), prep, fixture.host), /read-only/);
  assert.equal(fixture.writes.length, 4);
});

test('wrong authority, no confirmation or existing issue produce zero writes', async () => {
  for (const setup of [{ canPush: false }, { cancel: true }, { existingIssue: true }]) {
    const fixture = fake(setup);
    await assert.rejects(() => publishOnce(parse(), 'b'.repeat(64), prep, fixture.host));
    assert.deepEqual(fixture.writes, []);
    assert.deepEqual(fixture.phases, []);
  }
});

test('lost receipt or draft base drift stops with pending journal, no automated retry', async () => {
  for (const [setup, count, pending] of [
    [{ issueAckLost: true }, 3, 'issue-pending'], [{ movedAfterPr: true }, 4, 'draft-pr-reported'],
  ] as const) {
    const fixture = fake(setup);
    await assert.rejects(() => publishOnce(parse(), 'b'.repeat(64), prep, fixture.host), /possible write.*do not retry or merge/);
    assert.equal(fixture.writes.length, count);
    assert.ok(fixture.phases.some(([record]) => record === pending));
    assert.equal(fixture.phases.at(-1)?.[0], 'stopped');
    await assert.rejects(() => publishOnce(parse(), 'b'.repeat(64), prep, fixture.host));
    assert.equal(fixture.writes.length, count);
  }
});

test('one-shot slot persists an interrupted attempt and cannot be reopened', { skip: process.platform === 'win32' }, t => {
  const home = mkdtempSync(join(tmpdir(), 'clanker-pub-receipt-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const receipt = reserveSlot(parse(), 'b'.repeat(64), tree, home);
  receipt.record('issue-pending');
  receipt.close();
  assert.throws(() => reserveSlot(parse(), 'b'.repeat(64), tree, home), /already has a one-shot receipt/);
  const bytes = readFileSync(join(home, '.clanker-operator-publications', branch.slice(5) + '.jsonl'), 'utf8');
  assert.match(bytes, /issue-pending/);
});
