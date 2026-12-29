'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { cloudOf, cloudRow, pickPrivateCloudHub, placeKey, isGitHub, leftBehind, cloudNotice, cloudNotices, cloudPage, startClaudeSession, startGemini, sessionIn, firstWords, CLOUDS } = require('../lib/cloud-place.ts');
const { makeRemoteChatRun } = require('../lib/remote-chat-run.ts');

const SESSION = 'session_01H5WNSAQCy19m72DDsXCdJw';

/** A terminal whose shell prints `chunks`; `integrated: false` is one the editor cannot read. */
function editor({ chunks = [], integrated = true, typed = undefined, closeAfterMs = 0 } = {}) {
  const log = { commands: [], sent: [], asked: 0, disposed: 0 };
  let onClose = () => {};
  const terminal = {
    show() {}, sendText: (text) => log.sent.push(text),
    shellIntegration: integrated ? { executeCommand: (command) => { log.commands.push(command); return { async *read() { yield* chunks; if (closeAfterMs) await new Promise(() => {}); } }; } } : undefined,
  };
  const vscode = {
    window: {
      createTerminal: () => { if (closeAfterMs) setTimeout(() => onClose(terminal), closeAfterMs); return terminal; },
      onDidCloseTerminal: (listener) => { onClose = listener; return { dispose: () => { log.disposed++; } }; },
      showInputBox: async (options) => { log.asked++; assert.ok(options.validateInput('nonsense')); assert.equal(options.validateInput(`https://claude.ai/code/${SESSION}`), ''); return typed; },
    },
  };
  return { vscode, log };
}

test('the session is read from the terminal, also in pieces and with colours and links in it', async () => {
  const { vscode, log } = editor({ chunks: ['\u001b[1mCreated cloud session\u001b[0m\r\nView: \u001b]8;;https://claude.ai/x\u0007https://claude.ai/code/sess', `ion_01H5WNSAQCy1\u001b[4m9m72DDsXCdJw`, '\u001b]8;;\u0007?from=cli\r\n'] });
  assert.equal(await startClaudeSession(vscode, { cwd: '/p', title: 'Fix "it"; rm -rf $(x) `y`\nnow' }), SESSION);
  assert.deepEqual(log.commands, ['claude --cloud "Wait for my next message. It is about: Fix it rm -rf x y now"']);
  assert.equal(log.asked + log.sent.length, 0);
  assert.equal(log.disposed, 1);
});

test('without a readable terminal the person pastes the address', async () => {
  const { vscode, log } = editor({ integrated: false, typed: ` https://claude.ai/code/${SESSION}?from=cli ` });
  assert.equal(await startClaudeSession(vscode, { cwd: '/p', shellWaitMs: 5 }), SESSION);
  assert.deepEqual(log.sent, ['claude --cloud "Wait for my next message"']);
  const refused = editor({ chunks: ['No, don’t start the session'] });
  assert.equal(await startClaudeSession(refused.vscode, { cwd: '/p' }), '', 'an answer of no is an answer');
  const closed = editor({ chunks: ['Trust this folder?'], closeAfterMs: 20 });
  assert.equal(await startClaudeSession(closed.vscode, { cwd: '/p' }), '');
  assert.equal(closed.log.asked, 0);
});

test('nothing in a title reaches the shell as anything but words', () => {
  for (const title of ['$(id)', '`id`', '"; id; "', '\\"x', '%PATH%', '!!', '$HOME', 'a\u0000b']) assert.doesNotMatch(firstWords(title), /["'`$\\;%!&|<>(){}\u0000\n]/, title);
  assert.match(firstWords('Grüße an Zoë'), /Grüße an Zoë$/);
  assert.equal(sessionIn('no session here'), '');
});

test('places are named, and only GitHub projects get the clouds', () => {
  for (const agent of ['claude', 'codex', 'gemini', 'copilot']) assert.equal(cloudOf(agent).agent, agent);
  for (const wrong of ['grok', 'toString', '', null, undefined]) assert.equal(cloudOf(wrong), null);
  assert.deepEqual([placeKey(null), placeKey({ nodeId: 'n1' }), placeKey({ nodeId: 'local', cloud: true })], [null, 'n1', 'cloud']);
  assert.deepEqual([cloudRow(true).off, cloudRow(false).off], [false, true]);
  assert.match(cloudRow(false).host, /no GitHub address/);
  for (const url of ['https://github.com/me/x.git', 'git@github.com:me/x.git', 'ssh://git@github.com/me/x']) assert.equal(isGitHub(url), true, url);
  for (const url of ['', 'https://gitlab.com/me/x', 'https://github.com.evil.example/me/x', 'https://evil.example/github.com/me/x']) assert.equal(isGitHub(url), false, url);
  assert.equal(cloudPage(`https://claude.ai/code/${SESSION}`), `https://claude.ai/code/${SESSION}`);
  for (const url of ['https://evil.example/', 'javascript:alert(1)', 'https://claude.ai/logout', 'https://claude.ai/code/x y', undefined]) assert.equal(cloudPage(url), '');
});

test('what the cloud does not see is said', () => {
  const clean = { uncommitted: false, pushed: true, onDefaultBranch: true };
  assert.equal(leftBehind(CLOUDS.codex, clean), '');
  assert.match(leftBehind(CLOUDS.codex, { ...clean, onDefaultBranch: false }), /default branch on GitHub\. It does not see your commits/);
  assert.equal(leftBehind(CLOUDS.claude, { ...clean, onDefaultBranch: false }), '', 'Claude starts from the pushed branch');
  assert.match(leftBehind(CLOUDS.claude, { uncommitted: true, pushed: false }), /uncommitted changes and commits that are not/);
});

test('a message for Gemini reaches Antigravity as it is, without a shell', async () => {
  let options, onClose;
  const terminal = { show() {}, exitStatus: { code: 2 } };
  const vscode = { window: { createTerminal: (given) => { options = given; return terminal; }, onDidCloseTerminal: (listener) => { onClose = listener; return { dispose() {} }; } } };
  const start = (settleMs) => startGemini(vscode, { binary: '/bin/agy', project: 'My site', prompt: 'say "$(id)"\n`now`', model: 'gemini-x', cwd: '/p', settleMs });
  // The timer alone does not keep a program alive.
  const alive = setInterval(() => {}, 1000);
  try {
    await start(5);
    assert.equal(options.shellPath, '/bin/agy');
    assert.deepEqual(options.shellArgs, ['--remote-agent', '--project=My site', '--mode', 'accept-edits', '--model', 'gemini-x', '-i', 'say "$(id)"\n`now`']);
    assert.equal(options.env.GEMINI_API_KEY, null);
    const refused = start(60_000);
    onClose(terminal);
    await assert.rejects(refused, /ended before it took the message/);
  } finally { clearInterval(alive); }
});

test('each cloud with something to say has its own row', () => {
  const rows = cloudNotices([{ provider: 'codex', since: 5 }, { provider: 'claude', since: 4, waiting: true }, { provider: 'gemini', since: 3, start: 'x', note: 'No name.' }, { provider: 'other' }], false);
  assert.deepEqual(rows.map((row) => [row.provider, row.actions.map((item) => item.action)]), [['codex', ['cloudFetch']], ['claude', ['cloudLook']], ['gemini', ['cloudStart']]]);
  assert.deepEqual(cloudNotices([{ provider: 'codex', since: 5 }, { provider: 'claude', since: 4, waiting: true }], true).map((row) => row.provider), ['claude'], 'a running Codex says enough itself');
  assert.equal(cloudNotice(CLOUDS.gemini, { since: 5, start: 'x' }, false).working, true);
  assert.match(cloudNotice(CLOUDS.codex, { since: 5, waiting: true }, false).text, /interrupted/);
});

test('the row above the composer says what to do next', () => {
  const actions = (notice) => notice?.actions.map((item) => item.action);
  assert.equal(cloudNotice(CLOUDS.codex, null, false), null);
  assert.equal(cloudNotice(CLOUDS.codex, { since: 5 }, true), null, 'the running reply says enough');
  assert.deepEqual(actions(cloudNotice(CLOUDS.codex, { since: 5 }, false)), ['cloudFetch']);
  assert.equal(cloudNotice(CLOUDS.codex, { since: 5, fetched: 5 }, false), null);
  assert.equal(cloudNotice(CLOUDS.codex, { since: 5, fetched: 5, note: 'Nothing was changed in the cloud.' }, false).text, 'Nothing was changed in the cloud.');
  assert.equal(cloudNotice(CLOUDS.codex, { since: 5, busy: 'Getting…' }, false).working, true);
  assert.deepEqual(actions(cloudNotice(CLOUDS.claude, { since: 5, waiting: true, url: 'u' }, false)), ['cloudOpen', 'cloudLook']);
  assert.equal(cloudNotice(CLOUDS.claude, { since: 5, url: 'u' }, false), null);
  assert.deepEqual(actions(cloudNotice(CLOUDS.claude, { since: 5, url: 'u', note: 'A file is in the way.', unmerged: true }, false)), ['cloudOpen', 'cloudLook']);
});

test('pickPrivateCloudHub and cloudRow route Cloud privately through a healthy remote sync hub', () => {
  const nodes = [
    { id: 'desktop', label: 'Desktop', state: 'online', busy: '', problem: '' },
    { id: 'broken', label: 'Office PC', state: 'offline', busy: '', problem: 'No answer' },
    { id: 'asleep', label: 'Mini', state: 'offline', busy: '', problem: '' },
  ];
  assert.equal(pickPrivateCloudHub(nodes, ''), null);
  assert.equal(pickPrivateCloudHub(nodes, 'local'), null);
  assert.equal(pickPrivateCloudHub(nodes, 'broken'), null);
  assert.equal(pickPrivateCloudHub(nodes, 'asleep'), null);
  assert.equal(pickPrivateCloudHub(nodes, 'missing'), null);
  const hub = pickPrivateCloudHub(nodes, 'desktop');
  assert.equal(hub?.id, 'desktop');

  const rowNoGithub = cloudRow(false, hub);
  assert.equal(rowNoGithub.off, false, 'private hub enables Cloud even without a GitHub remote');
  assert.equal(rowNoGithub.viaNodeId, 'desktop');
  assert.equal(rowNoGithub.viaLabel, 'Desktop');
  assert.match(rowNoGithub.host, /Private via Desktop/);

  const rowWithGithub = cloudRow(true, hub);
  assert.equal(rowWithGithub.off, false);
  assert.equal(rowWithGithub.viaNodeId, 'desktop');
});

test('preferPrivateCloud silently switches public-repo turns to Codex Cloud when signed in, without popups', async () => {
  const notices = [];
  let allowPublicCalls = 0;
  let visibility = { ask: true, repo: 'me/public' };
  const optedIn = new Set();

  class FakeChatRun {
    constructor(chat, deps) {
      this.chat = chat;
      this.deps = deps;
      this.queue = [];
      this.queuePaused = false;
      this.streamEngine = { dispose() {} };
    }
    post(msg) { if (msg.type === 'notice') notices.push(msg.text); }
  }

  const RemoteChatRun = makeRemoteChatRun(FakeChatRun, {
    agentName: (a) => a,
    modelOption: (id) => ({ id, agent: id.split(':')[0], label: id }),
    defaultModel: (agent) => ({ id: `${agent}:default`, agent, label: `${agent} default` }),
    favoriteAgents: () => ['gemini', 'codex'],
    promptAllowed: async () => ({ blocked: false }),
    promptFor: (_run, text) => text,
    permissionFor: () => 'default',
    attachments: () => [],
    finishThought: () => null,
    allowPublic: async () => { allowPublicCalls++; return false; },
    startClaudeSession: async () => '',
    geminiProject: async () => '',
    startGemini: async () => {},
    log: { warn() {} },
  });

  const link = {
    watch() {},
    unwatch() {},
    call: async (method, params) => {
      if (method === 'clanker/hub.cloud' && params.action === 'visibility') return visibility;
      return {};
    },
  };
  const chat = { id: 'c1', messages: [], place: { nodeId: 'local', label: 'Cloud', cloud: true } };
  const deps = {
    remoteNodes: { link: () => link },
    publicClouds: { get: (repo) => optedIn.has(repo) },
  };
  const run = new RemoteChatRun(chat, deps);
  const geminiOpt = { id: 'gemini:pro', agent: 'gemini', label: 'Gemini' };

  // 1) Public repo + Codex signed in + not opted in -> silent private switch to Codex Cloud
  run._lastCloudTools = new Map([['gemini', { agent: 'gemini', signedIn: true }], ['codex', { agent: 'codex', signedIn: true }]]);
  const chosen = await run.preferPrivateCloud(geminiOpt);
  assert.equal(chosen.agent, 'codex');
  assert.equal(notices.length, 1);
  assert.match(notices[0], /Codex.*private.*me\/public/i);
  await run.askAboutPublic(chosen);
  assert.equal(allowPublicCalls, 0, 'no public-repo modal should fire');

  // 2) User explicitly opted into public GitHub answers -> stays on Gemini
  optedIn.add('me/public');
  assert.equal((await run.preferPrivateCloud(geminiOpt)).agent, 'gemini');
  optedIn.clear();

  // 3) Codex not signed in -> stays on Gemini so safety guard stays intact
  run._lastCloudTools = new Map([['gemini', { agent: 'gemini', signedIn: true }], ['codex', { agent: 'codex', signedIn: false }]]);
  assert.equal((await run.preferPrivateCloud(geminiOpt)).agent, 'gemini');

  // 4) Private repo -> stays on Gemini
  run._lastCloudTools = new Map([['gemini', { agent: 'gemini', signedIn: true }], ['codex', { agent: 'codex', signedIn: true }]]);
  visibility = { ask: false, repo: 'me/private' };
  assert.equal((await run.preferPrivateCloud(geminiOpt)).agent, 'gemini');
});
