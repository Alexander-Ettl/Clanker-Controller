'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { LiveSync, compactToolStep, expandCompactStep, expandLiveChat } = require('../lib/live-sync.ts');
const { insertWords } = require('../lib/chat-sync.ts');

test('compactToolStep strips large outputs/diffs while preserving visual metadata and todos', () => {
  const bigOut = 'z'.repeat(50_000);
  const bash = compactToolStep(
    { toolId: 't1', name: 'Bash', command: 'npm test', output: bigOut, durationMs: 320 },
    { offset: 12, done: true },
  );
  assert.equal(bash.t, 'tl');
  assert.equal(bash.o, 12);
  assert.equal(bash.n, 'Bash');
  assert.equal(bash.out, undefined, 'folded bash output stays off the wire');
  assert.equal(bash.ot, 50_000);

  const todo = compactToolStep(
    { toolId: 't2', name: 'update_steps', output: '- [x] Step 1\n- [ ] Step 2' },
    { offset: 0, done: false },
  );
  assert.equal(todo.out, '- [x] Step 1\n- [ ] Step 2');
  assert.equal(todo.dn, false);

  const bigDiff = Array.from({ length: 200 }, (_, i) => `-old line ${i}\n+new line ${i}`).join('\n');
  const edit = compactToolStep(
    { toolId: 't3', name: 'edit_file', file: 'main.ts', diff: bigDiff },
    { offset: 0, done: true },
  );
  assert.equal(edit.da, 200);
  assert.equal(edit.dr, 200);
  assert.equal(edit.df, undefined);
  assert.ok(edit.dt > 2048);

  const expanded = expandCompactStep(edit, 'Desktop', 'gemini');
  assert.equal(expanded.role, 'tool');
  assert.equal(expanded.syncedFrom, 'Desktop');
  assert.equal(expanded.event.diffAdded, 200);
  assert.equal(expanded.event.diffRemoved, 200);
  assert.equal(expanded.event.diffTruncated, edit.dt);
});

test('LiveSync publishes incremental deltas and delivers live updates + completion to subscriber', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-live-sync-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const puts = [];
  const pub = new LiveSync({
    nodes: {
      call: async (method, payload) => {
        assert.equal(method, 'clanker/nodes.live');
        if (payload.op === 'put') puts.push(payload);
        return { rev: puts.length, epoch: 'ep1', unchanged: true };
      },
    },
    sessionDir: dir,
    device: 'Desktop',
    through: () => 'hub-1',
    debounceMs: 10,
    longPollWaitMs: 0,
  });
  t.after(() => pub.dispose());

  pub.startTurn('chat-1', { turnId: 'turn-1', agent: 'gemini', modelLabel: 'Gemini Neon High', userText: 'Inspect shot.png' });
  pub.noteEvent('chat-1', { type: 'thought', text: 'Looking at the image...' });
  pub.noteEvent('chat-1', { type: 'tool_start', toolId: 'r1', name: 'read_file', command: 'shot.png' });
  await new Promise((r) => setTimeout(r, 80));
  pub.noteEvent('chat-1', { type: 'tool_end', toolId: 'r1', name: 'read_file', durationMs: 42, output: 'x'.repeat(20_000) });
  pub.noteEvent('chat-1', { type: 'delta', text: 'Looks crisp.' });
  pub.endTurn('chat-1');
  await new Promise((r) => setTimeout(r, 80));

  assert.ok(puts.length >= 2, `expected batched incremental puts, got ${puts.length}`);
  assert.equal(puts[0].reset, true);
  assert.equal(puts[0].userText, 'Inspect shot.png');
  assert.ok(puts.some((p) => p.done === true), 'final put marks turn done');
  assert.ok(!JSON.stringify(puts).includes('xxxx'), 'heavy tool output never crosses the wire');

  // Subscriber side: receives expanded live snapshot and triggers permanent sync when done.
  const received = [];
  const finished = [];
  let pollStep = 0;
  const sub = new LiveSync({
    nodes: {
      call: async (_method, payload) => {
        if (payload.op !== 'poll') return {};
        pollStep++;
        if (pollStep === 1) {
          return {
            rev: 2,
            epoch: 'ep1',
            unchanged: false,
            active: [{ id: 'chat-1', turnId: 'turn-1', device: 'Desktop', agent: 'gemini', phase: 'thinking', done: false, rev: 2 }],
            chat: {
              id: 'chat-1',
              turnId: 'turn-1',
              device: 'Desktop',
              agent: 'gemini',
              modelLabel: 'Gemini Neon High',
              startedAt: 1000,
              updatedAt: 1500,
              rev: 2,
              userText: 'Inspect shot.png',
              text: '',
              steps: [
                { t: 'th', o: 0, x: 'Looking at the image...', dn: false },
                { t: 'tl', o: 0, id: 'r1', n: 'read_file', c: 'shot.png', dn: true, im: [{ m: 'image/jpeg', d: 'AA==' }] },
              ],
              done: false,
            },
          };
        }
        return {
          rev: 3,
          epoch: 'ep1',
          unchanged: false,
          active: [{ id: 'chat-1', turnId: 'turn-1', device: 'Desktop', agent: 'gemini', phase: 'done', done: true, rev: 3 }],
        };
      },
    },
    sessionDir: dir,
    device: 'Laptop',
    through: () => 'hub-1',
    activeChatId: () => 'chat-1',
    longPollWaitMs: 0,
    onLiveChat: (id, live) => received.push([id, live]),
    onRemoteTurnDone: (id) => finished.push(id),
  });
  t.after(() => sub.dispose());

  await sub.pollNow();
  assert.equal(received.length, 1);
  assert.equal(received[0][0], 'chat-1');
  assert.equal(received[0][1].steps.length, 2);
  assert.equal(received[0][1].steps[0].role, 'thought');
  assert.equal(received[0][1].steps[1].event.images[0].data, 'AA==');
  assert.equal(sub.activeRemoteTurns().length, 1);

  await sub.pollNow();
  assert.deepEqual(finished, ['chat-1']);
  assert.equal(sub.liveFor('chat-1'), null);
});

test('insertWords attaches synced stepsFor cleanly and never overwrites native local steps', () => {
  const chat = {
    messages: [
      { role: 'user', text: 'Run checks', at: '2026-12-01T10:00:00.000Z', elsewhere: { key: 'u|2026-12-01T10:00:00.000Z', device: 'Desktop' } },
      { role: 'assistant', text: 'All green.', at: '2026-12-01T10:00:05.000Z', elsewhere: { key: 'a|2026-12-01T10:00:05.000Z', device: 'Desktop' } },
    ],
  };
  insertWords(chat, {
    insert: [],
    change: [],
    stepsFor: [{
      at: 1,
      key: 'a|2026-12-01T10:00:05.000Z',
      device: 'Desktop',
      steps: [
        { role: 'thought', text: 'Running unit tests', offset: 0, done: true, syncedFrom: 'Desktop' },
        { role: 'tool', offset: 0, done: true, syncedFrom: 'Desktop', event: { type: 'tool_start', name: 'Bash', command: 'npm test', output: '', outputTruncated: 8000 } },
      ],
    }],
  });
  assert.equal(chat.messages.length, 4);
  assert.equal(chat.messages[2].role, 'thought');
  assert.equal(chat.messages[3].role, 'tool');

  // Re-applying updated synced steps replaces prior synced block idempotently without duplicates.
  insertWords(chat, {
    insert: [],
    change: [],
    stepsFor: [{
      at: 1,
      key: 'a|2026-12-01T10:00:05.000Z',
      device: 'Desktop',
      steps: [
        { role: 'thought', text: 'Updated summary', offset: 0, done: true, syncedFrom: 'Desktop' },
      ],
    }],
  });
  assert.equal(chat.messages.length, 3);
  assert.equal(chat.messages[2].text, 'Updated summary');

  // Native local steps (without `syncedFrom`) are never clobbered by remote `stepsFor`.
  const nativeChat = {
    messages: [
      { role: 'user', text: 'Local' },
      { role: 'assistant', text: 'Done', elsewhere: { key: 'a|local' } },
      { role: 'tool', done: true, event: { name: 'Bash', output: 'full local output' } },
    ],
  };
  insertWords(nativeChat, {
    insert: [],
    change: [],
    stepsFor: [{
      at: 1,
      key: 'a|local',
      device: 'Other',
      steps: [{ role: 'tool', done: true, syncedFrom: 'Other', event: { name: 'Bash', output: '' } }],
    }],
  });
  assert.equal(nativeChat.messages[2].event.output, 'full local output');
  assert.equal(expandLiveChat(null), null);
});
