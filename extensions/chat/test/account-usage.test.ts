'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readAccountUsage, accountUsage } = require('../lib/account-usage.ts');

const manager = (active = 'a1') => ({ active, has: (id) => ['default', 'a1', 'a2'].includes(id), envOf: (id) => ({ HOME: `/profiles/${id}` }), identityDir: (id) => `/profiles/${id}` });
const summary = { groups: [
  { displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', remainingFraction: 0.91, resetTime: '2026-12-02T18:00:00Z', description: 'used' }, { bucketId: 'gemini-weekly', remainingFraction: 0.05, resetTime: '2026-12-08T18:00:00Z', description: 'used' }] },
  { displayName: 'Claude and GPT models', buckets: [{ bucketId: '3p-weekly', remainingFraction: 1 }] },
  { displayName: 'Gemini 4 Argon', buckets: [{ bucketId: 'argon-weekly', remainingFraction: 0.6, resetTime: '2026-12-08T18:00:00Z', description: 'used' }] },
] };

test('another Antigravity account is read once under its own profile, never by switching', async () => {
  const calls = [];
  const result = await readAccountUsage({ agent: 'gemini', manager: manager(), id: 'a2' }, {
    quotaOnce: async (args) => { calls.push(args); return summary; },
    quotaActive: async () => { throw new Error('the active hub must not be used'); },
  });
  assert.deepEqual(calls, [{ account: 'a2', env: { HOME: '/profiles/a2' } }]);
  assert.deepEqual(result.windows.map((w) => [w.group, w.span, w.remaining]), [
    ['Gemini models', '5-hour', 91],
    ['Gemini models', 'Weekly', 5],
    ['Claude and GPT models', 'Weekly', 100],
    ['Gemini 4 Argon', 'Weekly', 60],
  ]);
});

test('the active account uses the readers the usage rings already use', async () => {
  const result = await readAccountUsage({ agent: 'gemini', manager: manager('a2'), id: 'a2' }, {
    quotaOnce: async () => { throw new Error('no second hub for the active account'); },
    quotaActive: async () => ({ data: summary }),
  });
  assert.equal(result.windows.length, 4);
});

test('Codex reads the other account through its own CODEX_HOME; failures become a reason, not a throw', async () => {
  let env = null;
  const ok = await readAccountUsage({ agent: 'codex', manager: manager(), id: 'a2' }, {
    codexOnce: async (args) => { env = args.env; return { remaining: 40, windowMinutes: 300, resetsAt: 1, planType: 'plus', secondary: { remaining: 70, windowMinutes: 10080, resetsAt: 2 } }; },
  });
  assert.deepEqual(env, { HOME: '/profiles/a2' });
  assert.deepEqual(ok, { windows: [{ group: 'Codex', span: '5-hour', remaining: 40, resetsAt: 1 }, { group: 'Codex', span: 'Weekly', remaining: 70, resetsAt: 2 }], plan: 'plus' });
  const failed = await readAccountUsage({ agent: 'gemini', manager: manager(), id: 'a2' }, { quotaOnce: async () => { throw new Error('This account is not signed in.'); } });
  assert.deepEqual(failed, { error: 'This account is not signed in.' });
  assert.match((await readAccountUsage({ agent: 'claude', manager: manager(), id: 'a2' })).error, /does not report/);
  assert.match((await readAccountUsage({ agent: 'codex', manager: manager(), id: 'gone' })).error, /no longer/);
});

test('two clicks while a read runs share it', async () => {
  let reads = 0, release;
  const deps = { quotaOnce: () => { reads += 1; return new Promise((resolve) => { release = () => resolve(summary); }); } };
  const first = accountUsage({ agent: 'gemini', manager: manager(), id: 'a2' }, deps);
  const second = accountUsage({ agent: 'gemini', manager: manager(), id: 'a2' }, deps);
  await new Promise((resolve) => setImmediate(resolve));
  release();
  assert.equal(await first, await second);
  assert.equal(reads, 1);
});
