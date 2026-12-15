'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const qc = require('../lib/queue-compress.ts');

function loadExtension() {
  const uri = (file) => ({ fsPath: file, toString: () => `file://${file}` });
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return {
        env: { language: 'en' },
        Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base.fsPath || base), ...parts)) },
        workspace: { getConfiguration: () => ({ get: (_k, fallback) => fallback }) },
        window: { showErrorMessage() {}, showInformationMessage() {} },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return require('../extension.ts');
  } finally {
    Module._load = originalLoad;
  }
}

function makeTurn(id, text, extra = {}) {
  return {
    id,
    queued: true,
    text,
    modelId: extra.modelId ?? 'claude-sonnet-4-6',
    planMode: Boolean(extra.planMode),
    pipeline: Boolean(extra.pipeline),
    verify: Boolean(extra.verify),
    attachments: extra.attachments || [],
    editing: Boolean(extra.editing),
    combined: extra.combined || undefined,
  };
}

test('eligibilityOf rejects slash commands, auto, editing, and empty prompts', () => {
  assert.equal(qc.eligibilityOf(makeTurn('1', '/undo')).ok, false);
  assert.equal(qc.eligibilityOf(makeTurn('2', 'Fix bug', { modelId: 'auto' })).ok, false);
  assert.equal(qc.eligibilityOf(makeTurn('3', 'Fix bug', { editing: true })).ok, false);
  assert.equal(qc.eligibilityOf(makeTurn('4', '   ')).ok, false);
  assert.equal(qc.eligibilityOf(makeTurn('5', 'Fix sidebar spacing')).ok, true);
});

test('checkCombineCompatibility enforces model, planMode, pipeline, verify, and skills', () => {
  const a = makeTurn('a', 'Fix header padding');
  const b = makeTurn('b', 'Fix footer margin');
  assert.equal(qc.checkCombineCompatibility([a, b], [a, b]).ok, true);

  assert.equal(qc.checkCombineCompatibility([a, makeTurn('c', 'Other', { modelId: 'gemini-3-pro' })]).ok, false);
  assert.equal(qc.checkCombineCompatibility([a, makeTurn('c', 'Plan it', { planMode: true })]).ok, false);
  assert.equal(qc.checkCombineCompatibility([a, makeTurn('c', 'Pipe it', { pipeline: true })]).ok, false);
  assert.equal(qc.checkCombineCompatibility([a, makeTurn('c', 'Verify it', { verify: true })]).ok, false);
  assert.equal(qc.checkCombineCompatibility([
    makeTurn('s1', 'use skill clanker-ui\n\nCheck spacing'),
    makeTurn('s2', 'use skill ponytail\n\nCheck spacing'),
  ]).ok, false);

  // Same skill set is compatible
  assert.equal(qc.checkCombineCompatibility([
    makeTurn('s1', 'use skill clanker-ui\n\nCheck spacing'),
    makeTurn('s2', 'use skill clanker-ui\n\nCheck contrast'),
  ]).ok, true);

  // Non-adjacent selection warns about reordering
  const mid = makeTurn('m', 'Unrelated middle task');
  const nonAdj = qc.checkCombineCompatibility([a, b], [a, mid, b]);
  assert.equal(nonAdj.ok, true);
  assert.ok(nonAdj.warnings.some((w) => /intervening/i.test(w)));
});

test('buildCombinedPrompt produces lossless checklist, hoists skills, anchors attachments, and appends status table instruction', () => {
  const t1 = makeTurn('1', 'use skill clanker-ui\n\nFix button alignment in header', {
    attachments: ['/tmp/1796000001_header-bug.png'],
  });
  const t2 = makeTurn('2', 'use skill clanker-ui\n\nFix dark mode hover border in header', {
    attachments: ['/tmp/1796000002_hover-bug.png'],
  });
  const built = qc.buildCombinedPrompt([t1, t2], { title: 'Header fixes' });

  assert.ok(built.text.startsWith('use skill clanker-ui\n\n'), 'shared skill should be hoisted once at top');
  assert.match(built.text, /1\. Fix button alignment in header/);
  assert.match(built.text, /Attachments for item 1: .*header-bug\.png/);
  assert.match(built.text, /2\. Fix dark mode hover border in header/);
  assert.match(built.text, /Attachments for item 2: .*hover-bug\.png/);
  assert.match(built.text, /\| Item \| Status \| Files \| Verification \|/);
  assert.deepEqual(built.attachments, ['/tmp/1796000001_header-bug.png', '/tmp/1796000002_hover-bug.png']);
  assert.equal(built.sources.length, 2);
});

test('manual Combine keeps three Auto to-dos paired with their own quoted replies', () => {
  const requests = ['write this down as a possible todo', 'write into todo', 'add as todo'];
  const turns = requests.map((request, index) => {
    const id = String(index + 1);
    return makeTurn(id, `> [Earlier reply](#reply-${id}-1)\n> Proposal ${id}\n\n${request}`, { modelId: 'auto' });
  });
  assert.equal(qc.checkCombineCompatibility(turns).ok, true);
  assert.equal(qc.checkCombineCompatibility([turns[0], makeTurn('fixed', 'Add a to-do')]).ok, false);
  assert.deepEqual(qc.suggestGroupsDeterministic(turns).groups.map(group => group.sourceIds), [['1','2','3']]);

  const { text, sources } = qc.buildCombinedPrompt(turns);
  assert.match(text, /^Add these 3 to-dos, one for each quoted reply below\./);
  for (const [index, turn] of turns.entries()) {
    assert.ok(text.includes(`${turn.id}. ${requests[index]}\n   \n   > [Earlier reply](#reply-${turn.id}-1)\n   > Proposal ${turn.id}`));
  }
  assert.deepEqual(sources.map(({ modelId, text }) => [modelId, text]), turns.map(({ modelId, text }) => [modelId, text]));

  const run = Object.assign(Object.create(loadExtension().ChatRun.prototype), {
    queue: turns.slice(), queueOrder: [], deps: { attachmentsDir: __dirname }, queueChanged() {}, drain() {},
  });
  const sourceIds = turns.map(({ id }) => id);
  assert.equal(run.replaceQueuedTurns({ groups: [{ sourceIds, text }] }).ok, true);
  assert.equal(run.queue.length, 1);
  assert.equal(run.queue[0].modelId, 'auto');
  assert.equal(run.queue[0].text, text);
});

test('suggestGroupsDeterministic groups adjacent similar turns and caps cluster size at MAX_AUTO_CLUSTER', () => {
  const turns = Array.from({ length: 7 }, (_, i) =>
    makeTurn(`t${i}`, `Fix CSS layout spacing bug in sidebar card #${i + 1}`)
  );
  const res = qc.suggestGroupsDeterministic(turns);
  assert.equal(res.provider, 'local');
  assert.ok(res.groups.length >= 1);
  for (const g of res.groups) {
    assert.ok(g.sourceIds.length >= 2 && g.sourceIds.length <= qc.MAX_AUTO_CLUSTER);
  }
});

test('validateProposedGroups rejects cross-bucket, non-adjacent (by default), and duplicate indices', () => {
  const t0 = makeTurn('t0', 'Fix CSS bug 1', { modelId: 'claude-sonnet-4-6' });
  const t1 = makeTurn('t1', 'Fix CSS bug 2', { modelId: 'gemini-3-pro' });
  const t2 = makeTurn('t2', 'Fix CSS bug 3', { modelId: 'claude-sonnet-4-6' });
  const turns = [t0, t1, t2];

  // Cross-model group must be rejected
  const crossModel = qc.validateProposedGroups([{ title: 'Bad', indices: [0, 1] }], turns);
  assert.equal(crossModel.length, 0);

  // Non-adjacent same-model group rejected when allowCrossOrder=false
  const nonAdjBlocked = qc.validateProposedGroups([{ title: 'Non-adj', indices: [0, 2] }], turns, { allowCrossOrder: false });
  assert.equal(nonAdjBlocked.length, 0);

  // Allowed when allowCrossOrder=true, with reorder warning
  const nonAdjAllowed = qc.validateProposedGroups([{ title: 'Non-adj', indices: [0, 2], superseded: ['#3 clarifies #1'] }], turns, { allowCrossOrder: true });
  assert.equal(nonAdjAllowed.length, 1);
  assert.ok(nonAdjAllowed[0].warnings.some((w) => /intervening/i.test(w)));
  assert.doesNotMatch(nonAdjAllowed[0].text, /clarifies/);
});

test('suggestGroups respects privateProject and calls mocked router with redacted text otherwise', async () => {
  const turns = [
    makeTurn('t0', 'Fix auth token leak sk-1234567890abcdef1234567890 in login header'),
    makeTurn('t1', 'Fix auth token spacing in login header'),
  ];

  let routerCalls = 0;
  let sentPayload = '';
  const fakeRouter = {
    async call(_provider, opts) {
      routerCalls++;
      sentPayload = JSON.stringify(opts.messages || []);
      return {
        tier: 'groq',
        text: JSON.stringify({
          groups: [{ title: 'Login header fixes', indices: [0, 1], reason: 'Both edit the login header' }],
        }),
      };
    },
  };

  // Private project: must NOT call external router
  const priv = await qc.suggestGroups(turns, {
    router: fakeRouter,
    routingConfig: { never_send: ['SecretProj'] },
    projectName: 'SecretProj',
  });
  assert.equal(routerCalls, 0);
  assert.equal(priv.provider, 'local');
  assert.match(priv.note, /never_send|privacy/i);

  // Public project: calls router, redacts secret, returns validated group
  const pub = await qc.suggestGroups(turns, {
    router: fakeRouter,
    routingConfig: { never_send: [] },
    projectName: 'PublicProj',
  });
  assert.equal(routerCalls, 1);
  assert.doesNotMatch(sentPayload, /sk-1234567890abcdef1234567890/, 'secret token must be redacted before cloud call');
  assert.equal(pub.provider, 'groq');
  assert.equal(pub.groups.length, 1);
  assert.equal(pub.groups[0].title, 'Login header fixes');
});

test('local groups fill gaps when the model finds no matches, without crossing scheduled items', async () => {
  const turns = [
    makeTurn('a', 'Adjust spacing in media/settings.css', { modelId: 'auto' }),
    makeTurn('b', 'Fix hover contrast in media/settings.css', { modelId: 'auto' }),
    { id: 'later', scheduled: true },
    makeTurn('c', 'Adjust padding in media/settings.css', { modelId: 'auto' }),
  ];
  const router = { async call() { return { text: '{"groups":[]}' }; } };
  const result = await qc.suggestGroups(turns, { router });
  assert.deepEqual(result.groups.map(group => group.sourceIds), [['a', 'b']]);
  assert.deepEqual(qc.validateProposedGroups([{ indices: [1, 3] }], turns, { allowCrossOrder: true }), []);
  assert.deepEqual(qc.suggestGroupsDeterministic([turns[0], makeTurn('other', 'Update the README badge'), turns[1]], { allowCrossOrder: true }).groups.map(group => group.sourceIds), [['a', 'b']]);
});

test('tightenCombinedPrompt accepts valid numbered rewrite and rejects broken/private calls', async () => {
  const sources = [makeTurn('a', 'Fix A'), makeTurn('b', 'Fix B')];
  const verbatim = qc.buildCombinedPrompt(sources).text;

  await assert.rejects(
    () => qc.tightenCombinedPrompt(sources, verbatim, {
      router: { call: async () => ({ text: '1. Fix A\n2. Fix B', tier: 'groq' }) },
      routingConfig: { never_send: ['Priv'] },
      projectName: 'Priv',
    }),
    /privacy/i
  );

  // Rejects rewrite that drops item #2
  await assert.rejects(
    () => qc.tightenCombinedPrompt(sources, verbatim, {
      router: { call: async () => ({ text: 'Just do everything together carefully without skipping any details at all.', tier: 'groq' }) },
      routingConfig: {},
      projectName: 'Pub',
    }),
    /did not preserve/i
  );

  // Accepts clean numbered rewrite
  const ok = await qc.tightenCombinedPrompt(sources, verbatim, {
    router: {
      call: async () => ({
        tier: 'cloudflare-chat',
        text: 'Complete both items:\n\n1. Fix A cleanly.\n2. Fix B cleanly.\n\n| Item | Status | Files | Verification |\n|---|---|---|---|',
      }),
    },
    routingConfig: {},
    projectName: 'Pub',
  });
  assert.equal(ok.provider, 'cloudflare');
  assert.match(ok.text, /1\. Fix A cleanly\./);
  assert.match(ok.text, /2\. Fix B cleanly\./);
});

test('parseCombinedOutcome extracts per-item status table and unfinished items', () => {
  const sources = [
    { id: 's1', text: 'Fix sidebar spacing', modelId: 'claude-sonnet-4-6', planMode: false, pipeline: false, verify: false, attachments: [] },
    { id: 's2', text: 'Add dark mode border', modelId: 'claude-sonnet-4-6', planMode: false, pipeline: false, verify: false, attachments: [] },
    { id: 's3', text: 'Update README badge', modelId: 'claude-sonnet-4-6', planMode: false, pipeline: false, verify: false, attachments: [] },
  ];
  const reply = [
    'All done on the first item, partial on the second, blocked on the third.',
    '',
    '| Item | Status | Files | Verification |',
    '| --- | --- | --- | --- |',
    '| #1 | done | media/style.css | npm test passed |',
    '| #2 | partial | media/style.css | light mode pending |',
    '| #3 | blocked | README.md | missing badge URL |',
  ].join('\n');

  const out = qc.parseCombinedOutcome(reply, sources);
  assert.equal(out.items.length, 3);
  assert.equal(out.items[0].status, 'done');
  assert.equal(out.items[1].status, 'partial');
  assert.equal(out.items[2].status, 'blocked');
  assert.equal(out.unfinished.length, 2);
  assert.equal(out.unfinished[0].source.id, 's2');
  assert.equal(out.unfinished[1].source.id, 's3');
});

test('ChatRun atomic replaceQueuedTurns, splitCombinedTurn, restoreQueuedBatch, and planMode + queueOrder persistence', () => {
  const { ChatRun } = loadExtension();
  const posted = [];
  const run = Object.assign(Object.create(ChatRun.prototype), {
    chat: { id: 'chat-1', messages: [], queueOrder: [] },
    queue: [],
    queueOrder: [],
    queuePaused: true,
    turn: { id: 'running' },
    deps: {
      chatStore: { save() {} },
      workspaceDir: process.cwd(),
      sessionDir: process.cwd(),
      attachmentsDir: process.cwd(),
    },
    post(msg) { posted.push(msg); },
    queueChanged() { this.chat.queueOrder = this.queueOrder.slice(); },
    drain() {},
  });

  // Phase 0: enqueue preserves planMode and combined metadata
  run.enqueue({ id: 'q1', text: 'Fix bug A', modelId: 'claude-sonnet-4-6', planMode: true, attachments: [], queued: true });
  run.enqueue({ id: 'q2', text: 'Fix bug B', modelId: 'claude-sonnet-4-6', planMode: true, attachments: [], queued: true });
  run.enqueue({ id: 'q3', text: 'Unrelated task', modelId: 'gemini-3-pro', planMode: false, attachments: [], queued: true });
  assert.equal(run.queue[0].planMode, true);
  assert.equal(run.queue[1].planMode, true);

  // Atomic combine q1 + q2
  const res = run.replaceQueuedTurns({
    by: 'manual',
    groups: [{ sourceIds: ['q1', 'q2'], title: 'Bug fixes' }],
  });
  assert.equal(res.ok, true);
  assert.equal(res.beforeCount, 3);
  assert.equal(res.afterCount, 2);
  assert.equal(run.queue.length, 2);
  const combined = run.queue[0];
  assert.equal(combined.planMode, true);
  assert.equal(combined.combined.sources.length, 2);
  assert.equal(combined.combined.title, 'Bug fixes');
  assert.equal(run.queue[1].id, 'q3');

  // Split back restores exact original turns in place
  const split = run.splitCombinedTurn(combined.id);
  assert.equal(split.ok, true);
  assert.equal(run.queue.length, 3);
  assert.deepEqual(run.queue.map((t) => t.id), ['q1', 'q2', 'q3']);
  assert.equal(run.queue[0].planMode, true);

  // Combining a bundle with another prompt nests it: each Split peels off exactly the last combine, newest first.
  assert.equal(run.replaceQueuedTurns({ groups: [{ sourceIds: ['q1', 'q2'] }] }).ok, true);
  const inner = run.queue[0];
  assert.equal(run.replaceQueuedTurns({ groups: [{ sourceIds: [inner.id, 'q3'] }] }).ok, false); // different models
  run.enqueue({ id: 'q4', text: 'Fix bug C', modelId: 'claude-sonnet-4-6', planMode: true, attachments: [], queued: true });
  assert.equal(run.replaceQueuedTurns({ groups: [{ sourceIds: [inner.id, 'q4'] }] }).ok, true);
  const outer = run.queue[0];
  assert.deepEqual(outer.combined.sources.map((s) => s.id), [inner.id, 'q4']);
  assert.equal(run.splitCombinedTurn(outer.id).ok, true);
  assert.deepEqual(run.queue.map((t) => t.id).filter((id) => id !== 'q3'), [inner.id, 'q4']);
  assert.deepEqual(run.queue[0].combined.sources.map((s) => s.id), ['q1', 'q2']);
  assert.equal(run.splitCombinedTurn(inner.id).ok, true);
  assert.deepEqual(run.queue.map((t) => t.id), ['q1', 'q2', 'q4', 'q3']);
  assert.equal(run.queue.some((t) => t.combined), false);
  run.removeQueuedTurn('q4');

  // Re-combine and test atomic batch undo (restoreQueuedBatch)
  const res2 = run.replaceQueuedTurns({
    by: 'auto',
    groups: [{ sourceIds: ['q1', 'q2'], title: 'Auto bundle' }],
  });
  assert.equal(res2.ok, true);
  assert.equal(run.queue.length, 2);
  run.queue[1].text = 'Changed while grouped';
  assert.equal(run.restoreQueuedBatch(res2).ok, false);
  assert.equal(run.queue[1].text, 'Changed while grouped');
  run.queue[1].text = 'Unrelated task';
  const undone = run.restoreQueuedBatch({
    beforeTurns: res2.beforeTurns,
    beforeOrder: res2.beforeOrder,
    afterIds: res2.afterIds,
    afterRevision: res2.afterRevision,
  });
  assert.equal(undone.ok, true);
  assert.deepEqual(run.queue.map((t) => t.id), ['q1', 'q2', 'q3']);

  // Phase 0: restoreQueuedTurn writes this.queueOrder and preserves planMode
  run.queue = [];
  run.queueOrder = [];
  run.restoreQueuedTurn({
    turn: { id: 'q9', text: 'Plan carefully', modelId: 'claude-sonnet-4-6', planMode: true, attachments: [] },
    index: 0,
    order: ['turn:q9'],
  });
  assert.equal(run.queue[0].planMode, true);
  assert.deepEqual(run.queueOrder, ['turn:q9']);

  // Phase 3: requeueCombinedSources re-queues unfinished items cleanly
  const count = run.requeueCombinedSources([
    { text: 'Retry item #2', modelId: 'claude-sonnet-4-6', planMode: true, pipeline: false, verify: true, attachments: [] },
  ]);
  assert.equal(count, 1);
  assert.equal(run.queue[run.queue.length - 1].text, 'Retry item #2');
  assert.equal(run.queue[run.queue.length - 1].planMode, true);
  assert.equal(run.queue[run.queue.length - 1].verify, true);
});

test('Group similar previews before applying and rejects a changed queue', async () => {
  const { ChatRun, ChatWindowHost } = loadExtension();
  const turns = [
    makeTurn('a', 'Adjust spacing in media/settings.css', { modelId: 'auto' }),
    makeTurn('b', 'Fix hover contrast in media/settings.css', { modelId: 'auto' }),
    makeTurn('c', 'Update the README badge'),
  ];
  const run = Object.assign(Object.create(ChatRun.prototype), {
    chat: { id: 'group-auto' }, queue: turns.slice(), queueOrder: [], queuePaused: true,
    deps: { attachmentsDir: process.cwd() }, queueChanged() {}, drain() {},
  });
  const posted = [];
  const host = Object.assign(Object.create(ChatWindowHost.prototype), {
    run, deps: { chatWindowManager: { runFor: () => run } },
    panel: { webview: { postMessage: message => posted.push(message) } },
  });
  await host.suggestQueueGroups({ chatId: run.chat.id, requestId: 'group' });
  assert.equal(posted[0].type, 'queueCompressPreview');
  assert.deepEqual(run.queue.map(turn => turn.id), ['a', 'b', 'c']);
  const apply = preview => host.applyQueueCombine({ chatId: run.chat.id, requestId: preview.requestId, groups: preview.groups, by: 'auto' });
  apply(posted[0]);
  assert.equal(posted[1].type, 'queueCombineApplied');
  assert.equal(run.queuePaused, true);
  assert.deepEqual(run.queue[0].combined.sources.map(source => source.id), ['a', 'b']);
  assert.equal(run.restoreQueuedBatch(posted[1]).ok, true);
  assert.deepEqual(run.queue.map(turn => turn.id), ['a', 'b', 'c']);
  assert.equal(run.queuePaused, true);

  await host.suggestQueueGroups({ chatId: run.chat.id, requestId: 'stale-preview' });
  run.queue[2].text += ' and check links';
  apply(posted.at(-1));
  assert.match(posted.at(-1).error, /queue changed/i);

  host.deps.routing = { router: { async call() {
    run.queue[0].text = 'Changed during grouping';
    return { text: '{"groups":[{"indices":[0,1]}]}' };
  } } };
  await host.suggestQueueGroups({ chatId: run.chat.id, requestId: 'stale' });
  assert.match(posted.at(-1).error, /queue changed/i);
  assert.deepEqual(run.queue.map(turn => turn.id), ['a', 'b', 'c']);
  assert.equal(run.queue[0].text, 'Changed during grouping');
});

test('adjacent grouping compares overlapping suggestions to find the better complete plan', async () => {
  const turns = [
    'Adjust spacing in settings.css', 'Fix hover in settings.css', 'Check settings.css overflow',
    'Update labels in footer.js', 'Add shortcuts in footer.js', 'Check focus in footer.js',
  ].map((text, index) => makeTurn(String(index), text));
  const router = { call: async () => JSON.stringify({ groups: [{ indices: [1, 2, 3, 4], title: 'UI fixes' }] }) };
  const result = await qc.suggestGroups(turns, { router });
  assert.deepEqual(result.groups.map(group => group.indices), [[0, 1, 2], [3, 4, 5]]);
});
