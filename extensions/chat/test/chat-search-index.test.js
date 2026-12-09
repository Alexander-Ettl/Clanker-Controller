'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const { ChatStore } = require('../lib/chat-store.js');
const { ChatSearchIndex, matchMessages, tokenizeQuery } = require('../lib/chat-search-index.js');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-search-idx-'));
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {}
  });
  return dir;
}

test('SEARCH-01: matchMessages supports exact phrases, multi-term AND across turns, and excludes tool output', () => {
  const msgs = [
    { role: 'user', text: 'Verify clankerd HubCore with stateright BFS' },
    { role: 'tool', name: 'bash', text: 'SECRET_TOOL_OUTPUT_ONLY' },
    { role: 'assistant', agent: 'gemini', text: 'Exhaustive model checking passed with ring eviction.' },
    { role: 'assistant', compact: true, text: 'COMPACT_HIDDEN_TEXT' },
  ];

  // Exact substring
  const exact = matchMessages(msgs, 'ring eviction');
  assert.equal(exact?.role, 'assistant');
  assert.equal(exact?.agent, 'gemini');
  assert.match(exact?.snippet || '', /ring eviction/i);

  // Multi-term AND across user + assistant messages
  const multi = matchMessages(msgs, 'stateright eviction');
  assert.ok(multi);
  assert.equal(multi.matchCount, 2);

  // Prefix typing on last term
  const prefix = matchMessages(msgs, 'hubcore state');
  assert.ok(prefix);

  // Tool output and compact turns are never matched
  assert.equal(matchMessages(msgs, 'SECRET_TOOL_OUTPUT_ONLY'), null);
  assert.equal(matchMessages(msgs, 'COMPACT_HIDDEN_TEXT'), null);
  assert.deepEqual(tokenizeQuery('  Stateright, HubCore! a '), ['stateright', 'hubcore']);
});

test('SEARCH-01: ChatStore persistent inverted index avoids re-reading unchanged chats on restart and benchmarks fast across 200 chats', async (t) => {
  const dir = makeTempDir(t);
  const store = new ChatStore(dir);

  // Populate 200 synthetic chats; only 2 contain the target multi-term tokens.
  for (let i = 0; i < 200; i++) {
    const chat = store.create();
    chat.messages.push(
      { role: 'user', text: `Routine discussion number ${i} about widgets and layouts.` },
      { role: 'assistant', agent: 'claude', text: `Finished reviewing item ${i} with clean results.` },
    );
    if (i === 42) {
      chat.messages.push({ role: 'user', text: 'Configure tailscale continuity gateway with QR pairing.' });
    }
    if (i === 177) {
      chat.messages.push({ role: 'assistant', agent: 'codex', text: 'Tailscale subnet pairing verified cleanly.' });
    }
    store.save(chat);
  }
  store.searchIndex.flushSync();
  assert.ok(fs.existsSync(path.join(dir, 'chat-search-index.json')), 'search index persisted on disk');

  // Fresh ChatStore (cold restart) loads persisted index and skips non-matching chat files!
  const reloaded = new ChatStore(dir);
  let snapshotReads = 0;
  const origRead = reloaded.readSnapshotAsync.bind(reloaded);
  reloaded.readSnapshotAsync = async (...args) => {
    snapshotReads++;
    return origRead(...args);
  };

  const t0 = performance.now();
  const hits = await reloaded.searchMessages('tailscale pairing');
  const elapsedMs = performance.now() - t0;

  assert.equal(hits.size, 2);
  assert.ok(snapshotReads <= 2, `expected <= 2 candidate snapshot reads on cold restart, got ${snapshotReads}`);
  assert.ok(elapsedMs < 250, `expected fast indexed query across 200 chats, took ${elapsedMs.toFixed(1)}ms`);

  // Verify standalone ChatSearchIndex candidate narrowing + pruning
  const idx = new ChatSearchIndex(path.join(dir, 'chat-search-index.json'));
  const cands = idx.candidateFiles('tailscale qr');
  assert.equal(cands?.size, 1);
  idx.prune(new Set());
  assert.equal(idx.candidateFiles('tailscale')?.size, 0);
});
