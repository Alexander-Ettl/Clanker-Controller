'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanEmoji } = require('../lib/reaction-mcp.ts');
const {
  DEFAULT_EMOTE_MODEL,
  TAPBACK_ALLOWLIST,
  deterministicEmote,
  parseEmoteResponse,
  TurnEmoteTracker,
} = require('../lib/turn-emote.ts');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('exports expected defaults and tapback allowlist', () => {
  assert.equal(DEFAULT_EMOTE_MODEL, 'openai/gpt-oss-20b');
  assert.deepEqual([...TAPBACK_ALLOWLIST], ['👍', '👀', '💡', '🎉', '🔥', '🙏']);
  for (const emoji of TAPBACK_ALLOWLIST) {
    assert.equal(cleanEmoji(emoji), emoji);
  }
});

test('deterministicEmote maps all tool kinds, tool names, and states accurately', () => {
  const cases = [
    [{ toolKind: 'read' }, '📖'],
    [{ toolKind: 'view' }, '📖'],
    [{ toolName: 'view_file' }, '📖'],
    [{ toolKind: 'search' }, '🔍'],
    [{ toolKind: 'grep' }, '🔍'],
    [{ toolKind: 'glob' }, '🔍'],
    [{ toolName: 'grep_search' }, '🔍'],
    [{ toolKind: 'web' }, '🌐'],
    [{ toolKind: 'search', toolName: 'search_web' }, '🌐'],
    [{ toolKind: 'read', toolName: 'read_url_content' }, '🌐'],
    [{ toolKind: 'edit' }, '🔨'],
    [{ toolKind: 'write' }, '🔨'],
    [{ toolKind: 'patch' }, '🔨'],
    [{ toolKind: 'edit', toolName: 'edit_test_file' }, '🔨'],
    [{ toolName: 'replace_file_content' }, '🔨'],
    [{ toolKind: 'shell' }, '⚡'],
    [{ toolKind: 'bash' }, '⚡'],
    [{ toolName: 'run_command' }, '⚡'],
    [{ toolKind: 'test' }, '🧪'],
    [{ toolKind: 'shell', toolName: 'pytest' }, '🧪'],
    [{ toolName: 'run_tests' }, '🧪'],
    [{ toolKind: 'cad' }, '📐'],
    [{ toolKind: '3d' }, '📐'],
    [{ toolName: 'solidcraft_batch' }, '📐'],
    [{ toolKind: 'image' }, '🎨'],
    [{ toolKind: 'render' }, '🎨'],
    [{ toolName: 'generate_image' }, '🎨'],
    [{ toolKind: 'todo' }, '🗺️'],
    [{ toolKind: 'plan' }, '🗺️'],
    [{ toolKind: 'steps' }, '🗺️'],
    [{ toolName: 'update_steps' }, '🗺️'],
    [{ toolKind: 'error' }, '🐛'],
    [{ toolKind: 'shell', error: true }, '🐛'],
    [{ state: 'error' }, '🐛'],
    [{ state: 'reasoning' }, '💡'],
    [{ state: 'writing' }, '✍️'],
    [{}, '💡'],
  ];

  for (const [input, expected] of cases) {
    const res = deterministicEmote(input);
    assert.equal(res.emoji, expected, `expected ${expected} for ${JSON.stringify(input)}, got ${res.emoji}`);
    assert.equal(cleanEmoji(res.emoji), res.emoji, `emitted emoji ${res.emoji} must pass cleanEmoji`);
    assert.ok(typeof res.label === 'string' && res.label.length > 0);
  }
});

test('deterministicEmote scans thought cues only when no active tool is matched', () => {
  const cues = [
    ['Hit an unexpected error in the parser', '🐛'],
    ['Found a subtle bug in the reducer', '🐛'],
    ['This will crash under null input', '🐛'],
    ['Warning: deleting this table is irreversible', '⚠️'],
    ['Be careful about the race risk here', '⚠️'],
    ['Let me fix the timeout calculation', '💡'],
    ['We solved the deadlock cleanly', '💡'],
    ['I found the config file in lib/', '💡'],
    ['Bingo! That explains the double render', '🎯'],
    ['Aha, the timer was never cleared', '🎯'],
    ['I agree, that is a good idea and makes sense', '👍'],
    ['Success! All tests passed and shipped cleanly', '🎉'],
    ['Let us inspect the latency benchmark chart and graph', '📊'],
  ];

  for (const [thoughtText, expected] of cues) {
    const res = deterministicEmote({ state: 'reasoning', thoughtText });
    assert.equal(res.emoji, expected, `expected ${expected} for "${thoughtText}", got ${res.emoji}`);
    assert.equal(cleanEmoji(res.emoji), res.emoji);
  }

  // Active tool wins over thought cues.
  assert.equal(
    deterministicEmote({ toolKind: 'edit', thoughtText: 'All tests passed and shipped!' }).emoji,
    '🔨',
  );
});

test('parseEmoteResponse handles valid JSON, fenced JSON, bare emoji, rejections, and tapback allowlist', () => {
  assert.deepEqual(
    parseEmoteResponse('{"emoji":"🔬","tapback":"👍"}'),
    { emoji: '🔬', tapback: '👍' },
  );

  assert.deepEqual(
    parseEmoteResponse('```json\n{"emoji":"🧠","tapback":"👀"}\n```'),
    { emoji: '🧠', tapback: '👀' },
  );

  assert.deepEqual(
    parseEmoteResponse('```\n{"emoji":"⚡","tapback":""}\n```'),
    { emoji: '⚡', tapback: '' },
  );

  assert.deepEqual(
    parseEmoteResponse('Result: {"emoji":"🛠️","tapback":"🎉"}'),
    { emoji: '🛠️', tapback: '🎉' },
  );

  // Bare emoji fallback (including JSON-quoted emoji)
  assert.deepEqual(parseEmoteResponse(' 🎯 '), { emoji: '🎯', tapback: '' });
  assert.deepEqual(parseEmoteResponse('"🔍"'), { emoji: '🔍', tapback: '' });

  // Non-emoji rejections
  for (const bad of ['', '   ', 'thinking', ':thumbsup:', 'ok', '123', 'two 🎉 emojis', null, undefined, 42]) {
    assert.deepEqual(parseEmoteResponse(bad), { emoji: '', tapback: '' }, `expected rejection for ${String(bad)}`);
  }
  assert.deepEqual(
    parseEmoteResponse('{"emoji":"not-an-emoji","tapback":":fire:"}'),
    { emoji: '', tapback: '' },
  );

  // Tapback allowlist enforcement
  for (const allowed of TAPBACK_ALLOWLIST) {
    assert.equal(parseEmoteResponse(JSON.stringify({ emoji: '💡', tapback: allowed })).tapback, allowed);
  }
  for (const disallowed of ['💀', '🐛', '❤️', '😂', '🚀', '🤖']) {
    assert.equal(
      parseEmoteResponse(JSON.stringify({ emoji: '💡', tapback: disallowed })).tapback,
      '',
      `disallowed tapback ${disallowed} must be stripped`,
    );
  }
});

test('TurnEmoteTracker emits deterministic tool emotes immediately and dedupes consecutive duplicates', () => {
  const emotes: Array<{ emoji: string; label?: string; source: string }> = [];
  const tracker = new TurnEmoteTracker({
    onEmote: (ev: { emoji: string; label?: string; source: string }) => emotes.push(ev),
  });

  tracker.observeTool({ toolKind: 'read', toolName: 'read_file' });
  tracker.observeTool({ toolKind: 'view', toolName: 'view_file' }); // same emoji 📖 -> deduped
  tracker.observeTool({ toolKind: 'edit', toolName: 'edit_file' });
  tracker.observeTool({ toolKind: 'edit', toolName: 'edit_file', error: true }); // error -> 🐛

  assert.deepEqual(emotes, [
    { emoji: '📖', label: 'Reading', source: 'deterministic' },
    { emoji: '🔨', label: 'Editing', source: 'deterministic' },
    { emoji: '🐛', label: 'Error', source: 'deterministic' },
  ]);
  tracker.dispose();
});

test('TurnEmoteTracker sends compact 250-char payload, enforces debounce, maxCallsPerTurn=3, and deduping', async () => {
  let clock = 0;
  const payloads: Array<Record<string, any>> = [];
  const emotes: Array<{ emoji: string; label?: string; source: string }> = [];
  const responses = [
    '{"emoji":"🔬","tapback":""}',
    '{"emoji":"🔬","tapback":""}', // duplicate emoji -> should not re-emit
    '{"emoji":"🚀","tapback":""}',
    '{"emoji":"🎉","tapback":""}', // would be 4th call -> blocked by cap
  ];

  const tracker = new TurnEmoteTracker({
    debounceMs: 4500,
    maxCallsPerTurn: 3,
    minThoughtChars: 40,
    timeoutMs: 2500,
    now: () => clock,
    complete: async (payload: Record<string, any>) => {
      payloads.push(payload);
      return responses[payloads.length - 1] || '{"emoji":"💡","tapback":""}';
    },
    onEmote: (ev: { emoji: string; label?: string; source: string }) => emotes.push(ev),
  });

  // Short thought (< 40 chars): emits instant deterministic emote, makes 0 LLM calls.
  tracker.observeThought('Checking files...');
  assert.equal(payloads.length, 0);
  assert.deepEqual(emotes, [{ emoji: '💡', label: 'Thinking', source: 'deterministic' }]);

  // Long thought (> 250 chars): fires call #1 immediately with only the last 250 chars.
  const longThought = `${'A'.repeat(300)}TAIL_MARKER_${'b'.repeat(60)}`;
  tracker.observeThought(longThought);
  await sleep(10);

  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].model, 'openai/gpt-oss-20b');
  assert.equal(payloads[0].reasoning_effort, 'low');
  assert.equal(payloads[0].temperature, 0);
  assert.equal(payloads[0].max_tokens, 48);
  assert.equal(payloads[0].timeout_ms, 2500);
  assert.equal(payloads[0].messages[1].content.length, 250);
  assert.ok(payloads[0].messages[1].content.includes('TAIL_MARKER_'));

  // Same tail again after debounce window -> fingerprint unchanged -> no new LLM call.
  clock = 5000;
  tracker.observeThought(longThought);
  await sleep(10);
  assert.equal(payloads.length, 1);

  // Within debounce window (< 4500ms after call #1 at t=0) -> does not fire synchronously.
  clock = 2000;
  tracker.observeThought('Second distinct reasoning thought that is definitely over forty characters long.');
  assert.equal(payloads.length, 1);

  // Advance clock past debounceMs -> cancels timer and fires call #2 (returns same emoji 🔬 -> deduped).
  clock = 5000;
  tracker.observeThought('Third distinct reasoning thought that is definitely over forty characters long.');
  await sleep(10);
  assert.equal(payloads.length, 2);

  // Advance clock past debounceMs -> fires call #3 (returns 🚀 -> emitted).
  clock = 10000;
  tracker.observeThought('Fourth distinct reasoning thought that is definitely over forty characters long.');
  await sleep(10);
  assert.equal(payloads.length, 3);

  // Advance clock again -> capped at maxCallsPerTurn = 3 (no 4th call).
  clock = 20000;
  tracker.observeThought('Fifth distinct reasoning thought that should be capped and never sent to cloud.');
  await sleep(10);
  assert.equal(payloads.length, 3);

  assert.deepEqual(emotes, [
    { emoji: '💡', label: 'Thinking', source: 'deterministic' },
    { emoji: '🔬', source: 'llm' },
    { emoji: '🚀', source: 'llm' },
  ]);

  // reset() restores full per-turn budget.
  tracker.reset();
  clock = 21000;
  tracker.observeThought('Fresh turn reasoning thought that is well over forty characters long to trigger.');
  await sleep(10);
  assert.equal(payloads.length, 4);
  tracker.dispose();
});

test('TurnEmoteTracker coalesces rapid streaming chunks via real debounce timer', async () => {
  const sent: string[] = [];
  const tracker = new TurnEmoteTracker({
    debounceMs: 35,
    maxCallsPerTurn: 3,
    minThoughtChars: 20,
    complete: async (payload: Record<string, any>) => {
      sent.push(payload.messages[1].content);
      return '{"emoji":"🧭","tapback":""}';
    },
  });

  tracker.observeThought('First thought chunk long enough to trigger call 1');
  await sleep(5);
  assert.equal(sent.length, 1);

  // Rapid burst within debounceMs: only the latest tail should be sent once the timer fires.
  tracker.observeThought('Intermediate chunk A long enough to queue');
  tracker.observeThought('Intermediate chunk B long enough to replace A');
  tracker.observeThought('Final coalesced chunk C long enough to send');
  assert.equal(sent.length, 1);

  await sleep(60);
  assert.equal(sent.length, 2);
  assert.equal(sent[1], 'Final coalesced chunk C long enough to send');
  tracker.dispose();
});

test('TurnEmoteTracker caps early tapback to at most 1 per turn and ignores late tapbacks', async () => {
  let clock = 1000;
  const tapbacks: Array<{ emoji: string; source: string }> = [];
  let calls = 0;

  const tracker = new TurnEmoteTracker({
    debounceMs: 1000,
    maxCallsPerTurn: 3,
    minThoughtChars: 20,
    now: () => clock,
    complete: async () => {
      calls += 1;
      if (calls === 1) return '{"emoji":"👀","tapback":"👍"}';
      if (calls === 2) return '{"emoji":"💡","tapback":"🎉"}';
      return '{"emoji":"🔥","tapback":"🙏"}';
    },
    onTapback: (ev: { emoji: string; source: string }) => tapbacks.push(ev),
  });

  // Late thought (isEarly: false) must NOT trigger tapback even if LLM returns one.
  tracker.observeThought('Late thought before early check that is long enough', { isEarly: false });
  await sleep(10);
  assert.equal(tapbacks.length, 0);

  // Early thought (isEarly: true) triggers tapback once.
  clock = 3000;
  tracker.observeThought('Early thought agreeing with the user idea clearly!', { isEarly: true });
  await sleep(10);
  assert.deepEqual(tapbacks, [{ emoji: '🎉', source: 'llm' }]);

  // Another early thought in the same turn must NOT emit a second tapback.
  clock = 6000;
  tracker.observeThought('Second early thought still in the very same turn!', { isEarly: true });
  await sleep(10);
  assert.equal(tapbacks.length, 1);

  // After reset(), a new turn may emit 1 tapback again.
  tracker.reset();
  calls = 0;
  clock = 9000;
  tracker.observeThought('Brand new turn early thought that agrees strongly!', { isEarly: true });
  await sleep(10);
  assert.deepEqual(tapbacks, [
    { emoji: '🎉', source: 'llm' },
    { emoji: '👍', source: 'llm' },
  ]);
  tracker.dispose();
});

test('TurnEmoteTracker respects allowCloud() === false private-project guard while still emitting deterministic emotes', async () => {
  let llmCalls = 0;
  const emotes: Array<{ emoji: string; label?: string; source: string }> = [];
  const tapbacks: Array<{ emoji: string; source: string }> = [];

  const tracker = new TurnEmoteTracker({
    debounceMs: 10,
    minThoughtChars: 10,
    allowCloud: () => false,
    complete: async () => {
      llmCalls += 1;
      return '{"emoji":"🚀","tapback":"👍"}';
    },
    onEmote: (ev: { emoji: string; label?: string; source: string }) => emotes.push(ev),
    onTapback: (ev: { emoji: string; source: string }) => tapbacks.push(ev),
  });

  tracker.observeThought('Thinking privately about this confidential codebase...', { isEarly: true });
  tracker.observeThought('Wait, found a crash bug in the private module!', { isEarly: true });
  tracker.observeTool({ toolKind: 'edit', toolName: 'edit_file' });
  await sleep(30);

  assert.equal(llmCalls, 0);
  assert.equal(tapbacks.length, 0);
  assert.deepEqual(emotes, [
    { emoji: '💡', label: 'Thinking', source: 'deterministic' },
    { emoji: '🐛', label: 'Debugging', source: 'deterministic' },
    { emoji: '🔨', label: 'Editing', source: 'deterministic' },
  ]);
  tracker.dispose();
});

test('TurnEmoteTracker is strictly fail-open on timeouts, rejected errors, invalid JSON, and stale resets', async () => {
  let clock = 1000;
  let attempt = 0;
  const emotes: Array<{ emoji: string; label?: string; source: string }> = [];

  const tracker = new TurnEmoteTracker({
    debounceMs: 500,
    maxCallsPerTurn: 4,
    minThoughtChars: 20,
    timeoutMs: 30,
    now: () => clock,
    complete: async () => {
      attempt += 1;
      if (attempt === 1) {
        // Hung call -> should time out after 30ms and clear inFlight.
        return await new Promise<string>(() => {});
      }
      if (attempt === 2) {
        throw new Error('ECONNREFUSED');
      }
      if (attempt === 3) {
        return 'not valid json or emoji at all';
      }
      return '{"emoji":"✨","tapback":""}';
    },
    onEmote: (ev: { emoji: string; label?: string; source: string }) => emotes.push(ev),
  });

  // Attempt 1: times out cleanly without throwing.
  tracker.observeThought('Attempt one thought that triggers a hung cloud call');
  await sleep(55);
  assert.equal(tracker.inFlight, false);

  // Attempt 2: rejects cleanly without throwing.
  clock = 2000;
  tracker.observeThought('Attempt two thought that triggers a rejected error');
  await sleep(15);
  assert.equal(tracker.inFlight, false);

  // Attempt 3: malformed non-emoji output is ignored.
  clock = 3000;
  tracker.observeThought('Attempt three thought that gets garbage text output');
  await sleep(15);
  assert.equal(tracker.inFlight, false);

  // Attempt 4: tracker still recovers and emits valid LLM emoji.
  clock = 4000;
  tracker.observeThought('Attempt four thought that succeeds after prior errors');
  await sleep(15);

  assert.deepEqual(emotes, [
    { emoji: '💡', label: 'Thinking', source: 'deterministic' },
    { emoji: '✨', source: 'llm' },
  ]);

  // Stale in-flight response after reset() must be discarded.
  let resolveStale: (value: string) => void = () => {};
  const staleEmotes: Array<{ emoji: string; source: string }> = [];
  const staleTracker = new TurnEmoteTracker({
    minThoughtChars: 10,
    timeoutMs: 500,
    complete: () => new Promise<string>((resolve) => { resolveStale = resolve; }),
    onEmote: (ev: { emoji: string; source: string }) => staleEmotes.push(ev),
  });
  staleTracker.observeThought('In-flight thought before turn reset happens');
  staleTracker.reset();
  resolveStale('{"emoji":"🔥","tapback":"👍"}');
  await sleep(15);
  assert.equal(staleEmotes.filter((e) => e.source === 'llm').length, 0);

  tracker.dispose();
  staleTracker.dispose();
});
