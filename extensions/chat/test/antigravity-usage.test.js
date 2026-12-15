'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseAntigravityQuota } = require('../lib/quota-sources');
const { shapeQuotas, recordAntigravityLimit } = require('../lib/quota-bridge');
const { pickLanguageServer, hubCommand } = require('../lib/antigravity-quota');
const { normalizeModels } = require('../lib/model-catalog');
const { capped } = require('../lib/routing.ts');

test('a confirmed Antigravity limit overrides a stale poll until the reported reset', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agy-quota-'));
  const previous = process.env.AI_CHAT_PANEL_QUOTA_CACHE;
  process.env.AI_CHAT_PANEL_QUOTA_CACHE = path.join(dir, 'quota.json');
  t.after(() => {
    if (previous === undefined) delete process.env.AI_CHAT_PANEL_QUOTA_CACHE;
    else process.env.AI_CHAT_PANEL_QUOTA_CACHE = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const resetsAt = now / 1000 + 1641;
  const fiveHour = { remaining: 2, resetsAt, windowMinutes: 300 };
  const weekly = { remaining: 40, resetsAt: now / 1000 + 86400, windowMinutes: 10080 };
  const raw = { gemini: { ...fiveHour, secondary: weekly }, antigravityClaudeGpt: fiveHour, antigravityArgon: weekly };
  assert.equal(shapeQuotas(raw).gemini.remaining, 2);
  recordAntigravityLimit('gemini', 'RESOURCE_EXHAUSTED: Temporary capacity limit. Resets in 27m21s.');
  assert.equal(shapeQuotas(raw).gemini.remaining, 2, 'a generic throttle does not spend a pool');
  recordAntigravityLimit('gemini', 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 27m21s.');
  const spent = shapeQuotas(raw);
  assert.equal(spent.gemini.remaining, 0);
  assert.equal(spent.gemini.resetsAt, resetsAt);
  assert.equal(spent.gemini.secondary.remaining, 40);
  assert.equal(spent.antigravityClaudeGpt.remaining, 2);
  assert.equal(spent.antigravityArgon.remaining, 40);
  assert.equal(shapeQuotas({}).gemini.remaining, 0, 'a missing poll cannot clear the limit');
  t.mock.timers.setTime(now + 1641000);
  assert.equal(shapeQuotas(raw).gemini.remaining, 100);
  recordAntigravityLimit('gemini', 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 23h32m39s.');
  assert.equal(shapeQuotas(raw).gemini.remaining, 100, 'a weekly limit keeps the short window intact');
  assert.equal(shapeQuotas({ gemini: fiveHour }).gemini.secondary.remaining, 0, 'a missing weekly reading cannot move the limit to the short window');
});

test('Gemini 4 Argon is a weekly-only pool of its own, found by name', () => {
  const resetTime = new Date(Date.now() + 3600000).toISOString();
  const data = { groups: [
    { displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', remainingFraction: .9, resetTime }, { bucketId: 'gemini-weekly', remainingFraction: .8, resetTime }] },
    { displayName: 'Gemini 4 Argon', buckets: [{ bucketId: 'gemini-argon-wtu-weekly', window: 'weekly', remainingFraction: .3, resetTime }] },
  ] };
  const argon = parseAntigravityQuota(data, 'Gemini 4 Argon');
  assert.equal(argon.remaining, 30);
  assert.equal(argon.windowMinutes, 10080);
  assert.equal(parseAntigravityQuota(data).remaining, 90, 'the Gemini pool is not mistaken for Argon');
  data.groups[0].buckets[1].remainingFraction = 0.001;
  assert.equal(parseAntigravityQuota(data).secondary.remaining, 1, 'positive weekly quota never looks exhausted');
  assert.equal(shapeQuotas({ antigravityArgon: argon }).antigravityArgon.windowLabel, '7d');
  assert.equal(parseAntigravityQuota({ groups: [data.groups[0]] }, 'Gemini 4 Argon'), null);
  const idle = parseAntigravityQuota({ groups: [{ displayName: 'Gemini 4 Argon', buckets: [{ bucketId: 'gemini-argon-wtu-weekly', window: 'weekly', remainingFraction: 1, resetTime }] }] }, 'Gemini 4 Argon');
  assert.equal(idle.resetsAt, null, 'an untouched Antigravity bucket has no running window yet');
});

test('routing judges Argon models by the Argon pool, not by the Flash windows', () => {
  const models = normalizeModels([
    { id: 'gemini-4-argon-high', model: 'gemini-4-argon-high', label: 'Gemini 4 Argon (High)', agent: 'gemini' },
    { id: 'gemini-3.8-flash-high', model: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)', agent: 'gemini' },
  ]);
  const argon = models.find(m => /argon/.test(m.id)), flash = models.find(m => /flash/.test(m.id));
  assert.equal(argon.brand, 'antigravityArgon');
  assert.equal(flash.brand, undefined);
  const spentFlash = { gemini: { remaining: 0 }, antigravityArgon: { remaining: 55 } };
  assert.equal(capped(argon, spentFlash), false);
  assert.equal(capped(flash, spentFlash), true);
  assert.equal(capped(argon, { gemini: { remaining: 100 }, antigravityArgon: { remaining: 0 } }), true);
  // No Argon pool listed (Ultra shares the Gemini one): the agent's windows apply.
  assert.equal(capped(argon, { gemini: { remaining: 0 } }), true);
});

test('language server discovery accepts the agy hub and the classic process', () => {
  const hub = { ProcessId: 9312, CommandLine: 'C:\\Users\\x\\.gemini\\bin\\agy.exe --hub --hub-port=58386 --app_data_dir=antigravity --csrf_token=0a1b2c3d-1111-2222-3333-444455556666 "--add-dir=c:\\p"' };
  assert.deepEqual(pickLanguageServer([hub]), { pid: '9312', csrfToken: '0a1b2c3d-1111-2222-3333-444455556666', hubPort: 58386 });
  const classic = { ProcessId: 4, CommandLine: 'language_server_windows_x64.exe --enable_lsp --csrf_token abcdef-12' };
  assert.deepEqual(pickLanguageServer([{ ProcessId: 7, CommandLine: 'agy.exe chat' }, classic]), { pid: '4', csrfToken: 'abcdef-12', hubPort: null });
  assert.equal(pickLanguageServer([{ ProcessId: 7, CommandLine: 'agy.exe chat' }]), null);
});

test('Antigravity Claude/GPT pool keeps its own 5h and weekly quota through the bridge', (t) => {
  // Not the shared /tmp cache: a real limit noted there by a running editor would override the readings below.
  const previous = process.env.AI_CHAT_PANEL_QUOTA_CACHE;
  process.env.AI_CHAT_PANEL_QUOTA_CACHE = path.join(os.tmpdir(), `ai-chat-panel-test-pool-${process.pid}.json`);
  t.after(() => { fs.rmSync(process.env.AI_CHAT_PANEL_QUOTA_CACHE, { force: true }); if (previous === undefined) delete process.env.AI_CHAT_PANEL_QUOTA_CACHE; else process.env.AI_CHAT_PANEL_QUOTA_CACHE = previous; });
  const resetTime = new Date(Date.now() + 3600000).toISOString();
  const group = (displayName, five, week) => ({ displayName, buckets: [
    { bucketId: '5h', remainingFraction: five, resetTime },
    { bucketId: 'weekly', remainingFraction: week, resetTime },
  ] });
  const data = { response: { groups: [group('Gemini Models', .8, .65), group('Claude and GPT models', .18, .42)] } };
  const raw = { gemini: parseAntigravityQuota(data), antigravityClaudeGpt: parseAntigravityQuota(data, 'Claude and GPT models') };
  const shaped = shapeQuotas(raw);
  assert.equal(shaped.gemini.remaining, 80);
  assert.equal(shaped.antigravityClaudeGpt.remaining, 18);
  assert.equal(shaped.antigravityClaudeGpt.secondary.remaining, 42);
  assert.equal(shaped.antigravityClaudeGpt.secondary.windowLabel, '7d');
  assert.equal(parseAntigravityQuota({ groups: [] }, 'Claude and GPT models'), null);
  const weeklyOnly = parseAntigravityQuota({ groups: [{ ...data.response.groups[1], buckets: [data.response.groups[1].buckets[1]] }] }, 'Claude and GPT models');
  assert.equal(shapeQuotas({ antigravityClaudeGpt: weeklyOnly }).antigravityClaudeGpt.windowLabel, '7d');
});

test('with only the agy CLI running, the quota comes from a hub Clanker starts under a pty', () => {
  const { file, args } = hubCommand("/home/me/it's/agy", 45871, 'abc-123');
  assert.equal(file, 'script');
  assert.deepEqual([args[0], args[2]], ['-qfc', '/dev/null']);
  assert.equal(args[1], `'/home/me/it'\\''s/agy' --hub --hub-port 45871 --csrf_token abc-123`);
  // The hub is found again by its own command line, so a leftover one is reused rather than started twice.
  const found = pickLanguageServer([{ ProcessId: 7, CommandLine: '/home/me/.local/bin/agy --hub --hub-port 45871 --csrf_token abc-123' }]);
  assert.equal(found.hubPort, 45871);
  assert.equal(found.csrfToken, 'abc-123');
});

test('Claude/GPT pool parses proto3 zero-omitted 0%, untouched buckets without resetTime, and renamed 3p groups', () => {
  const future = new Date(Date.now() + 3600000).toISOString();
  // Proto3 JSON omits 0-valued remainingFraction when the 5h window is exhausted.
  const protoZero = {
    response: {
      groups: [{
        displayName: 'Claude and GPT models',
        buckets: [
          { bucketId: '3p-5h', window: '5h', resetTime: future, description: 'You have hit your 5-hour limit, it will refresh in 4 hours, 36 minutes.' },
          { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.5, resetTime: future },
        ],
      }],
    },
  };
  const spent = parseAntigravityQuota(protoZero, 'Claude and GPT models');
  assert.equal(spent.remaining, 0);
  assert.equal(spent.used, 100);
  assert.ok(spent.resetsAt > 0);
  assert.equal(spent.secondary.remaining, 50);

  // Untouched bucket with remainingFraction: 1 and no resetTime still reads as 100% (not null / "—").
  const untouched = {
    response: {
      groups: [{
        displayName: 'Third-party models',
        description: 'Models within this group: Claude Opus 5.5, GPT-OSS 120B',
        buckets: [
          { bucketId: '3p-5h', window: '5h', remainingFraction: 1 },
          { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 1 },
        ],
      }],
    },
  };
  const fresh = parseAntigravityQuota(untouched, 'Claude and GPT models');
  assert.equal(fresh.remaining, 100);
  assert.equal(fresh.resetsAt, null);
  assert.equal(fresh.secondary.remaining, 100);
  assert.equal(fresh.secondary.resetsAt, null);
});
