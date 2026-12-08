'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CM = require('../media/composer-mentions.js');
const { GithubRefService, parseGitHubUrl } = require('../lib/github-refs.js');
const contacts = require('../lib/contacts.js');
const { scrubWithStats } = require('../lib/share-redact.js');
const { buildShare, buildPostTurnPreview } = require('../lib/chat-share.js');
const voiceDictionary = require('../lib/voice-dictionary.js');
const { CtlSocketServer, WORKER_FORBIDDEN_OPS } = require('../lib/ctl-socket.js');

const SAMPLE_MODELS = [
  { id: 'claude-opus-5-5-high', agent: 'claude', model: 'claude-opus-5-5', effort: 'high', label: 'Claude Opus 5.5 High' },
  { id: 'gpt-6.2-sol-high', agent: 'codex', model: 'gpt-6.2-sol', effort: 'high', label: 'GPT 6.2 Sol High' },
  { id: 'gemini:gemini-4-neon-high', agent: 'gemini', model: 'gemini-4-neon', effort: 'high', label: 'Gemini 4 Neon High' },
];

test('Slice 1: isPathWord blocks Unix/file paths while allowing real slash commands', () => {
  assert.equal(CM.isPathWord('/home/user/dev'), true);
  assert.equal(CM.isPathWord('/src/app.ts'), true);
  assert.equal(CM.isPathWord('/README.md'), true);
  assert.equal(CM.isPathWord('/../secret'), true);
  assert.equal(CM.isPathWord('/plan'), false);
  assert.equal(CM.isPathWord('/worktree'), false);
  assert.equal(CM.isPathWord('/'), false);
});

test('Slice 1: MentionStore tracks typed spans across edits and atomic Backspace', () => {
  const store = CM.createMentionStore();
  store.add({ kind: 'file', token: '@src/app.js', label: 'app.js', meta: { path: 'src/app.js' } });
  store.add({ kind: 'model', token: '@Claude-Opus-5.5-High', label: 'Claude Opus 5.5 High', meta: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' } });
  const text = 'Check @src/app.js with @Claude-Opus-5.5-High and #142 plus @selection';
  const synced = store.syncWithText(text);
  assert.equal(synced.entities.length, 2);
  assert.deepEqual(synced.spans.map((s) => [s.kind, s.token]), [
    ['file', '@src/app.js'],
    ['model', '@Claude-Opus-5.5-High'],
    ['pr', '#142'],
    ['context', '@selection'],
  ]);
  const bs = store.entityBeforeCaret('Check @src/app.js ', 'Check @src/app.js '.length);
  assert.equal(bs.span.token, '@src/app.js');
  assert.equal(bs.start, 6);
});

test('Slice 1: buildMentionDirectives compiles single @model, multi-model fan-out, and @council', () => {
  const single = CM.buildMentionDirectives({
    text: 'Ask @Claude-Opus-5.5-High about the architecture',
    entities: [{ kind: 'model', token: '@Claude-Opus-5.5-High', label: 'Claude Opus 5.5 High', meta: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' } }],
    models: SAMPLE_MODELS,
  });
  assert.match(single, /MODEL CONSULTATION DIRECTIVE/);
  assert.match(single, /claude:claude-opus-5-5/);

  const multi = CM.buildMentionDirectives({
    text: 'Compare @Claude-Opus-5.5-High and @GPT-6.2-Sol-High',
    entities: [
      { kind: 'model', token: '@Claude-Opus-5.5-High', label: 'Claude Opus 5.5 High', meta: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' } },
      { kind: 'model', token: '@GPT-6.2-Sol-High', label: 'GPT 6.2 Sol High', meta: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' } },
    ],
    models: SAMPLE_MODELS,
  });
  assert.match(multi, /PARALLEL MODEL DELEGATION DIRECTIVE/);

  const council = CM.buildMentionDirectives({ text: 'Run @council on this design', entities: [], models: SAMPLE_MODELS });
  assert.match(council, /MULTI-MODEL COUNCIL DIRECTIVE/);
});

test('Slice 2: GithubRefService supports gh lookup, SWR disk cache, offline local git fallback, and PR inspect', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-gh-refs-'));
  try {
    const cacheFile = path.join(tmp, 'github-refs-cache.json');
    let offline = false;
    const fakeExec = async (cmd, args) => {
      if (cmd === 'gh') {
        if (offline) throw new Error('network unreachable');
        if (args[0] === 'pr' && args[1] === 'list') {
          return JSON.stringify([{ number: 142, title: 'Add typed mentions', state: 'OPEN', author: { login: 'dev' }, headRefName: 'feat/mentions', baseRefName: 'main', additions: 420, deletions: 30, changedFiles: 6, url: 'https://github.com/acme/repo/pull/142' }]);
        }
        if (args[0] === 'issue' && args[1] === 'list') {
          return JSON.stringify([{ number: 88, title: 'Slash menu hijacks paths', state: 'OPEN', author: { login: 'sam' }, url: 'https://github.com/acme/repo/issues/88' }]);
        }
        if (args[0] === 'pr' && args[1] === 'view') {
          return JSON.stringify({ number: 142, title: 'Add typed mentions', state: 'OPEN', author: { login: 'dev' }, headRefName: 'feat/mentions', baseRefName: 'main', body: 'Implements Slices 1-4.', files: [{ path: 'main.js', additions: 120, deletions: 10 }], url: 'https://github.com/acme/repo/pull/142' });
        }
        if (args[0] === 'pr' && args[1] === 'diff') {
          return '--- a/main.js\n+++ b/main.js\n@@ -1,2 +1,3 @@\n+const mentions = true;\n';
        }
      }
      if (cmd === 'git' && args[0] === 'for-each-ref') return 'main\tabc1234\tInitial commit\n';
      if (cmd === 'git' && args[0] === 'log') return 'abc1234\tInitial commit\tAlex\t2026-12-08T10:00:00Z\n';
      return '';
    };

    const svc = new GithubRefService({ cacheFile, exec: fakeExec });
    const first = await svc.query(tmp, '');
    assert.equal(first.offline, false);
    assert.equal(first.items.some((i) => i.kind === 'pr' && i.number === 142), true);
    assert.equal(first.items.some((i) => i.kind === 'issue' && i.number === 88), true);
    assert.equal(first.items.some((i) => i.kind === 'branch' && i.label === 'main'), true);

    const detail = await svc.inspect(tmp, { kind: 'pr', number: 142 });
    assert.equal(detail.number, 142);
    assert.match(detail.diff, /\+const mentions = true;/);

    // Offline reload from disk cache + local git fallback
    offline = true;
    const svc2 = new GithubRefService({ cacheFile, exec: fakeExec });
    const cached = await svc2.query(tmp, '142');
    assert.equal(cached.items[0].number, 142);
    const offlineDetail = await svc2.inspect(tmp, { kind: 'pr', number: 142 });
    assert.equal(offlineDetail.stale, true);
    assert.match(offlineDetail.diff, /mentions/);

    assert.deepEqual(parseGitHubUrl('https://github.com/acme/repo/pull/142/files'), {
      kind: 'pr', owner: 'acme', repo: 'repo', number: 142, url: 'https://github.com/acme/repo/pull/142',
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 3: voice "add ..." resolver, voiceDictionary.seedEntityTerms, and ctl-socket agent.delegate guard', async () => {
  const cands = CM.extractVoiceMentionCandidates(
    'Please add style.css and add Claude Opus 5.5 and share with add Sam',
    {
      files: ['ai-chat-panel/media/style.css'],
      models: SAMPLE_MODELS,
      contacts: [{ handle: 'Sam', name: 'Sam' }],
      skills: [{ name: 'council' }],
      worktrees: [{ branch: 'feat/voice', path: '/tmp/wt' }],
    },
  );
  assert.deepEqual(cands.map((c) => [c.kind, c.token]), [
    ['file', '@ai-chat-panel/media/style.css'],
    ['model', '@Claude-Opus-5.5-High'],
    ['person', '@Sam'],
  ]);

  const seeded = voiceDictionary.seedEntityTerms(['Clanker'], {
    models: SAMPLE_MODELS,
    contacts: [{ handle: 'Sam', name: 'Sam' }],
  });
  assert.equal(seeded.includes('Sam'), true);
  assert.equal(seeded.includes('Claude Opus 5.5 High'), true);

  assert.equal(WORKER_FORBIDDEN_OPS.has('agent.delegate'), true);
  const srv = new CtlSocketServer({ handler: async (op, params) => ({ op, to: params.to }) });
  const workerTok = srv.issueTurnToken({ chatId: 'c1', isWorker: true });
  const parentTok = srv.issueTurnToken({ chatId: 'c1', isWorker: false });
  const blocked = await srv.dispatchRequest({ token: workerTok.token, op: 'agent.delegate', params: { to: 'claude', prompt: 'hi' } });
  assert.equal(blocked.ok, false);
  const allowed = await srv.dispatchRequest({ token: parentTok.token, op: 'agent.delegate', params: { to: 'claude', prompt: 'hi' } });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.result.op, 'agent.delegate');
  srv.close();
});

test('Slice 4: contacts registry, share-with detector, extra redaction rules, and replyOnly share', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-contacts-'));
  try {
    const file = path.join(tmp, 'contacts.json');
    contacts.add(file, { handle: 'Sam', name: 'Sam M.', email: 'sam@example.org' });
    assert.equal(contacts.list(file).length, 1);
    assert.equal(contacts.findByHandle(file, '@sam')?.name, 'Sam M.');

    const intent = CM.detectShareDirective('Analyze this diff and share with @Sam', contacts.list(file));
    assert.equal(intent.handle, 'Sam');
    assert.equal(intent.contact.name, 'Sam M.');

    const scrubbed = scrubWithStats(
      'Host 192.168.1.42 file:///home/user/secret.txt https://hooks.slack.com/services/T000/B000/XXXX ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKeyDataHere1234567890 user@host',
      { extraRules: true },
    );
    assert.equal(scrubbed.text.includes('192.168.1.42'), false);
    assert.equal(scrubbed.text.includes('hooks.slack.com'), false);
    assert.equal(scrubbed.text.includes('ssh-ed25519'), false);
    assert.equal(scrubbed.text.includes('file:///home'), false);
    assert.ok(scrubbed.total >= 4);

    const chat = {
      title: 'Test Share',
      messages: [
        { role: 'user', text: 'Private prompt with 10.0.0.5' },
        { role: 'assistant', text: 'Clean answer referencing /work/repo/file.js and 192.168.0.10' },
      ],
    };
    const { bundle } = await buildShare(chat, [0], { replyOnly: true, extraRules: true }, { workspaceDir: '/work/repo' });
    assert.equal(bundle.turns[0][0].text, 'Shared reply');
    assert.match(bundle.turns[0][1].text, /\[workspace\]\/file\.js/);
    assert.match(bundle.turns[0][1].text, /\[lan-ip\]/);

    const prev = buildPostTurnPreview('Answer at /work/repo/a.js with 10.1.2.3', { workspaceDir: '/work/repo' });
    assert.match(prev.text, /\[workspace\]\/a\.js/);
    assert.match(prev.text, /\[lan-ip\]/);
    assert.ok(prev.total >= 2);

    assert.equal(contacts.remove(file, 'Sam'), true);
    assert.equal(contacts.list(file).length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
