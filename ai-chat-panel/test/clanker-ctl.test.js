'use strict';

// Tests for Phase 3: authenticated clanker-ctl socket, atomic file-mailbox fallback,
// worker privilege restriction, terse routine/queue/wt/tree JSON, Claude MCP facade, and launcher publish.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { CtlSocketServer } = require('../lib/ctl-socket.js');
const clankerCtl = require('../lib/clanker-ctl.js');
const reactionMcp = require('../lib/reaction-mcp.js');
const { RoutineRunner } = require('../lib/routine-runner.js');
const { compileAdHocSplit } = require('../lib/routine-parser.js');
const chatWorktree = require('../lib/chat-worktree.js');

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function makeTempRepo(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ctl-test-')));
  const repo = path.join(base, 'repo');
  const sessionDir = path.join(base, 'session');
  const managed = path.join(base, 'managed');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  git(['init', '-q', '-b', 'main'], repo);
  git(['config', 'user.email', 't@t'], repo);
  git(['config', 'user.name', 'T'], repo);
  fs.writeFileSync(path.join(repo, 'README.md'), 'hi\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'init'], repo);
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* windows temp cleanup */ } });
  return { base, repo, sessionDir, gitEnv: { ...process.env, CLANKER_WORKTREES: managed } };
}

test('CtlSocketServer enforces token auth, worker privilege restriction, and supports mailbox fallback', async (t) => {
  const f = makeTempRepo(t);
  const runner = new RoutineRunner({
    sessionDir: f.sessionDir,
    hostAdapter: {
      gitEnv: f.gitEnv,
      async runTurn({ lane, workspaceDir }) {
        fs.writeFileSync(path.join(workspaceDir, `${lane.id}.txt`), 'ok\n');
        return { ok: true, summary: 'done' };
      },
    },
  });

  const server = new CtlSocketServer({
    async handler(op, params, ctx) {
      if (op === 'queue.split') {
        const ir = compileAdHocSplit({ title: params.title || 'Split', lanes: params.lanes || [], merge: params.merge !== false });
        const run = runner.start({ routine: ir, parentChatId: ctx.chatId, projectId: ctx.projectId, repoRoot: ctx.repoRoot });
        return { runId: run.runId, status: run.status };
      }
      if (op === 'routine.wait') {
        const settled = await runner.waitForSettled(params.runId, { timeoutMs: 10_000 });
        return { runId: settled.runId, status: settled.status, stagingBranch: settled.stagingBranch };
      }
      if (op === 'wt.list') {
        return { worktrees: await chatWorktree.listAllWorktreesAsync(ctx.repoRoot, f.gitEnv) };
      }
      return { op, chatId: ctx.chatId };
    },
  });
  await server.start();
  t.after(() => server.close());

  const mainTok = server.issueTurnToken({ chatId: 'c1', projectId: 'p1', repoRoot: f.repo, workspaceDir: f.repo, isWorker: false });
  const workerTok = server.issueTurnToken({ chatId: 'c-w1', projectId: 'p1', repoRoot: f.repo, workspaceDir: f.repo, isWorker: true });

  // 1. Bad token rejected
  const unauth = await clankerCtl.ctlRequest('wt.list', {}, { env: { CLANKER_CTL_SOCKET: server.socketPath, CLANKER_CTL_TOKEN: 'wrong' } });
  assert.equal(unauth.ok, false);
  assert.match(unauth.error, /Unauthorized/);

  // 2. Worker token cannot spawn routines or splits, but can inspect wt.list
  const forbidden = await clankerCtl.ctlRequest('queue.split', { lanes: [{ id: 'a', prompt: 'x' }] }, { env: workerTok.env });
  assert.equal(forbidden.ok, false);
  assert.match(forbidden.error, /not permitted from a routine worker lane/);
  const allowedRead = await clankerCtl.ctlRequest('wt.list', {}, { env: workerTok.env });
  assert.equal(allowedRead.ok, true);
  assert.equal(allowedRead.result.worktrees.length, 1);

  // 3. CLI `queue split` -> `routine wait` over socket
  let out = '';
  const code1 = await clankerCtl.runCli(
    ['queue', 'split', '--title', 'Two Lanes', '--lanes-json', JSON.stringify([{ id: 'w1', prompt: 'a' }, { id: 'w2', prompt: 'b' }])],
    { env: mainTok.env, stdout: { write: (s) => { out += s; } }, stderr: { write() {} } },
  );
  assert.equal(code1, 0);
  const splitRes = JSON.parse(out);
  assert.equal(splitRes.ok, true);

  let waitOut = '';
  const code2 = await clankerCtl.runCli(
    ['routine', 'wait', splitRes.result.runId, '--timeout', '30'],
    { env: mainTok.env, stdout: { write: (s) => { waitOut += s; } }, stderr: { write() {} } },
  );
  assert.equal(code2, 0);
  const waitRes = JSON.parse(waitOut);
  assert.equal(waitRes.ok, true);
  assert.equal(waitRes.result.status, 'done');

  // 4. Atomic file-mailbox fallback when socket path is unreachable
  const mailboxEnv = {
    CLANKER_CTL_SOCKET: process.platform === 'win32'
      ? `\\\\.\\pipe\\clanker-ctl-missing-${process.pid}-${Date.now()}`
      : path.join(f.base, 'nonexistent.sock'),
    CLANKER_CTL_TOKEN: mainTok.token,
    CLANKER_CTL_MAILBOX: mainTok.mailboxDir,
  };
  const viaMailbox = await clankerCtl.ctlRequest('wt.list', {}, { env: mailboxEnv, timeoutMs: 5000 });
  assert.equal(viaMailbox.ok, true, `mailbox fallback failed: ${viaMailbox.error}`);
  assert.ok(viaMailbox.result.worktrees.length >= 2);

  // 5. Claude MCP facade exposes clanker_inspect & clanker_apply only when CLANKER_CTL_* env is present
  assert.equal(reactionMcp.handle({ id: 1, method: 'tools/list' }, {}).tools.length, 1);
  assert.equal(reactionMcp.handle({ id: 1, method: 'tools/list' }, mainTok.env).tools.length, 3);
  const mcpRes = await reactionMcp.handle({ id: 2, method: 'tools/call', params: { name: 'clanker_inspect', arguments: { target: 'wt' } } }, mainTok.env);
  assert.equal(mcpRes.isError, undefined);
  assert.ok(JSON.parse(mcpRes.content[0].text).worktrees.length >= 2);

  // 6. Token revocation blocks subsequent calls
  server.revokeTurnToken(mainTok.token);
  const afterRevoke = await clankerCtl.ctlRequest('wt.list', {}, { env: mainTok.env });
  assert.equal(afterRevoke.ok, false);
});

test('publishLauncher creates clanker-ctl, clanker-ctl.js, and clanker-ctl.cmd in isolated home', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ctl-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = clankerCtl.publishLauncher({ home });
  assert.equal(fs.existsSync(bin), true);
  assert.equal(fs.existsSync(path.join(home, 'clanker-ctl.js')), true);
  assert.equal(fs.existsSync(path.join(home, 'clanker-ctl')), true);
  assert.equal(fs.existsSync(path.join(home, 'clanker-ctl.cmd')), true);
});
