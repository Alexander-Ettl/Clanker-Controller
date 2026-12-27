'use strict';


const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
require('./model-fixture.ts').seedModels();

const quotaCache = (name) => { process.env.AI_CHAT_PANEL_QUOTA_CACHE = path.join(os.tmpdir(), `ai-chat-panel-test-${name}-${process.pid}.json`); };
const SOON = Math.floor(Date.now() / 1000) + 3600;

test('missing quota readings report every provider as unknown', () => {
  process.env.AI_CHAT_PANEL_QUOTA_CACHE = path.join(os.tmpdir(), `ai-chat-panel-test-unknown-${process.pid}.json`);
  const { shapeQuotas } = require('../lib/quota-bridge.ts');
  assert.deepEqual(shapeQuotas({}), { claude: null, claudeWeekly: null, claudeOpus: null, opus: null, codex: null, gemini: null, copilot: null, grok: null, antigravityClaudeGpt: null, antigravityArgon: null, antigravityAccount: { id: 'default', label: '', needsVerify: false } });
});

test('quota-sources reads Codex rate limits from session logs, with no other extension', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-quota-codex-'));
  const now = new Date();
  const day = path.join(home, 'sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0'));
  fs.mkdirSync(day, { recursive: true });
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  fs.writeFileSync(path.join(day, 'rollout.jsonl'), JSON.stringify({ timestamp: now.toISOString(), payload: { rate_limits: { primary: { used_percent: 29, window_minutes: 300, resets_at: resetsAt } } } }) + '\n');
  const saved = { claude: process.env.CLAUDE_CONFIG_DIR, codex: process.env.CODEX_HOME };
  process.env.CLAUDE_CONFIG_DIR = home;
  process.env.CODEX_HOME = home;
  try {
    const { getQuotas } = require('../lib/quota-sources.ts');
    const { codex, gemini, claude } = await getQuotas({ readGemini: async () => null });
    assert.equal(codex.remaining, 71);
    assert.equal(codex.resetsAt, resetsAt);
    assert.equal(gemini, null);
    assert.equal(claude, null);
  } finally {
    for (const [name, key] of [['claude', 'CLAUDE_CONFIG_DIR'], ['codex', 'CODEX_HOME']]) {
      if (saved[name] === undefined) delete process.env[key]; else process.env[key] = saved[name];
    }
  }
});

test('quota-sources: a usage_limit_exceeded turn after a 99% reading means the window is spent, not 1% left', () => {
  const { findLatestCodexRateLimit } = require('../lib/quota-sources.ts');
  const reading = (primary, secondary = 45) => JSON.stringify({ timestamp: '2026-10-27T10:48:01.396Z', payload: { type: 'token_count', rate_limits: {
    limit_id: 'codex', primary: { used_percent: primary, window_minutes: 300, resets_at: 1793104807 }, secondary: { used_percent: secondary, window_minutes: 10080, resets_at: 1793607427 } } } });
  const premium = JSON.stringify({ timestamp: '2026-10-27T10:48:01.868Z', payload: { type: 'token_count', rate_limits: { limit_id: 'premium', primary: null, secondary: null } } });
  const limitError = JSON.stringify({ timestamp: '2026-10-27T10:48:01.897Z', payload: { type: 'task_complete', error: { message: 'You’ve hit your usage limit.', codex_error_info: 'usage_limit_exceeded' } } });
  const echoed = JSON.stringify({ payload: { type: 'function_call_output', output: 'match: "codex_error_info":"usage_limit_exceeded"' } });

  const spent = findLatestCodexRateLimit([reading(99), premium, limitError].join('\n'));
  assert.equal(spent.used, 100);
  assert.equal(spent.remaining, 0);
  assert.equal(spent.secondary.remaining, 55, 'the week is untouched');

  const weekSpent = findLatestCodexRateLimit([reading(20, 99), limitError].join('\n'));
  assert.equal(weekSpent.remaining, 80, 'the fuller window is the one that ran out');
  assert.equal(weekSpent.secondary.remaining, 0);

  assert.equal(findLatestCodexRateLimit([limitError, reading(40)].join('\n')).remaining, 60, 'an error from before the latest reading says nothing about it');
  assert.equal(findLatestCodexRateLimit([reading(99), echoed].join('\n')).remaining, 1, 'tool output that quotes the token is not an error');
});

test('quota bridge passes full 5h/7d windows per provider, Antigravity included', () => {
  quotaCache('windows');
  const { shapeQuotas } = require('../lib/quota-bridge.ts');
  assert.equal(shapeQuotas({ gemini: null }).gemini, null, 'no model-name placeholder when there is no quota, live or remembered');
  const shaped = shapeQuotas({
    claude: { used: 38, remaining: 62, resetsAt: SOON, windowMinutes: 300 },
    claudeWeekly: { used: 19, remaining: 81, resetsAt: SOON + 9000, windowMinutes: 10080 },
    codex: { used: 86, remaining: 14, resetsAt: SOON, windowMinutes: 300, secondary: { used: 45, remaining: 55, resetsAt: SOON + 7000, windowMinutes: 10080 } },
    gemini: { used: 20, remaining: 80, resetsAt: SOON, windowMinutes: 300, secondary: { used: 73, remaining: 27, resetsAt: SOON + 8000, windowMinutes: 10080 } },
  });
  assert.deepEqual(shaped.claude, { remaining: 62, used: 38, resetsAt: SOON, windowMinutes: 300, windowLabel: '5h', secondary: { remaining: 81, used: 19, resetsAt: SOON + 9000, windowMinutes: 10080, windowLabel: '7d' } });
  assert.equal(shaped.codex.secondary.remaining, 55);
  assert.equal(shaped.gemini.secondary.remaining, 27);
});

test('quota bridge: a CLI\'s limit notice spends its pool until the reset, unless a newer window shows up', () => {
  quotaCache('notice-limit');
  const { shapeQuotas, recordUsageLimit } = require('../lib/quota-bridge.ts');
  const stale = { codex: { used: 40, remaining: 60, resetsAt: SOON, windowMinutes: 300 }, claude: { used: 10, remaining: 90, resetsAt: SOON, windowMinutes: 300 } };
  recordUsageLimit('codex', { resetsAtMs: SOON * 1000 });
  const shaped = shapeQuotas(stale);
  assert.equal(shaped.codex.remaining, 0, 'the notice beats a usage file written before it');
  assert.equal(shaped.claude.remaining, 90, 'other pools are untouched');
  assert.equal(shapeQuotas({ codex: { used: 0, remaining: 100, resetsAt: SOON + 18000, windowMinutes: 300 } }).codex.remaining, 100, 'an early reset ends it');
  recordUsageLimit('opus', { resetsAtMs: (SOON + 9000) * 1000, weekly: true });
  const weekly = shapeQuotas(stale);
  assert.equal(weekly.opus.secondary.remaining, 0, 'a weekly limit lands on the week');
  assert.equal(weekly.claude.remaining, 90, 'Sonnet keeps its usage when only the Opus week is spent');
});

test('quota bridge: a window whose reset time has passed counts as fresh, even with no new reading', () => {
  quotaCache('reset');
  const { shapeQuotas } = require('../lib/quota-bridge.ts');
  const past = Math.floor(Date.now() / 1000) - 60;
  assert.equal(shapeQuotas({ claude: { used: 100, remaining: 0, resetsAt: past, windowMinutes: 300 } }).claude.remaining, 100, 'stale reading after its reset');
  shapeQuotas({ claude: { used: 100, remaining: 0, resetsAt: SOON, windowMinutes: 300 } });
  assert.equal(shapeQuotas({ claude: null }).claude.remaining, 0, 'no reading: the remembered one until its reset');
});

test('quota bridge: a fresh "0% used" reading with no reset time beats the status bar\'s stale "0% left"', () => {
  quotaCache('undated');
  const { shapeQuotas, recordClaudeUsage } = require('../lib/quota-bridge.ts');
  const stale = { claude: { used: 100, remaining: 0, resetsAt: null, windowMinutes: 300 } };
  assert.equal(shapeQuotas(stale).claude.remaining, 0, 'nothing newer: still 0% left');
  recordClaudeUsage({ fiveHour: { used: 0, resetsAt: null }, sevenDay: null });
  assert.equal(shapeQuotas(stale).claude.remaining, 100, 'after the probe: the new window, so a waiting task may fire');
});

test('P17-B: Opus shares Claude\'s 5h window and prefers the Opus-only weekly cap for its 7d gauge', () => {
  quotaCache('opus');
  const { shapeQuotas } = require('../lib/quota-bridge.ts');
  const claude = { used: 42, remaining: 58, resetsAt: SOON, windowMinutes: 300 };
  const claudeWeekly = { used: 19, remaining: 81, resetsAt: SOON + 9000, windowMinutes: 10080 };
  const withCap = shapeQuotas({ claude, claudeWeekly, claudeOpus: { used: 70, remaining: 30, resetsAt: SOON + 9500, windowMinutes: 10080 } });
  assert.equal(withCap.opus.remaining, 58);
  assert.equal(withCap.opus.secondary.remaining, 30);
  assert.equal(shapeQuotas({ claude, claudeWeekly }).opus.secondary.remaining, 81, 'no Opus cap on this plan: the all-models week');
  quotaCache('opus-never-seen');
  assert.equal(shapeQuotas({}).opus, null, 'nothing read and nothing remembered');
});

test('Claude usage: rate-limit events and /usage text both yield the 5h and weekly windows', () => {
  const { fromRateLimitEvent, parseUsageText } = require('../lib/claude-usage.ts');
  const event = { type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.79, resetsAt: 1790307600 }, seven_day: { utilization: 0.64, resetsAt: 1790341200 } } } };
  assert.deepEqual(fromRateLimitEvent(event), { fiveHour: { used: 79, resetsAt: 1790307600 }, sevenDay: { used: 64, resetsAt: 1790341200 } });
  assert.equal(fromRateLimitEvent({ type: 'rate_limit_event' }), null);

  const now = new Date(2026, 8, 25, 1, 0);
  const text = 'Current session: 77% used · resets Sep 25, 5:39am (Europe/Berlin)\nCurrent week (all models): 65% used · resets Sep 25, 2:59pm (Europe/Berlin)';
  const parsed = parseUsageText(text, now);
  assert.equal(parsed.fiveHour.used, 77);
  assert.equal(parsed.fiveHour.resetsAt, new Date(2026, 8, 25, 5, 39).getTime() / 1000);
  assert.equal(parsed.sevenDay.used, 65);
  assert.equal(parsed.sevenDay.resetsAt, new Date(2026, 8, 25, 14, 59).getTime() / 1000);
  assert.equal(parseUsageText('Unknown command', now), null);

  // Claude Code 2.1.358 puts the elapsed time in between and names the year.
  const elapsed = parseUsageText('Current session: 23% used · 42m of 5h · resets Dec 26, 6:10pm (Europe/Berlin)\nCurrent week (all models): 24% used · day 1 of 7 · resets Jan 1, 2027, 2pm (Europe/Berlin)', new Date(2026, 11, 26, 14, 0));
  assert.deepEqual(elapsed, {
    fiveHour: { used: 23, resetsAt: new Date(2026, 11, 26, 18, 10).getTime() / 1000 },
    sevenDay: { used: 24, resetsAt: new Date(2027, 0, 1, 14, 0).getTime() / 1000 },
  });

  const text24h = 'Current session: 80% used · resets Sep 25, 17:45 (Europe/Berlin)\nCurrent week (all models): 50% used · resets Sep 25, 22:00';
  const parsed24h = parseUsageText(text24h, now);
  assert.equal(parsed24h.fiveHour.used, 80);
  assert.equal(parsed24h.fiveHour.resetsAt, new Date(2026, 8, 25, 17, 45).getTime() / 1000);
  assert.equal(parsed24h.sevenDay.used, 50);
  assert.equal(parsed24h.sevenDay.resetsAt, new Date(2026, 8, 25, 22, 0).getTime() / 1000);
});

test('quota bridge: Claude\'s own recorded numbers beat a stale status-bar reading until their window ends', () => {
  quotaCache('claude-live');
  const { shapeQuotas, recordClaudeUsage } = require('../lib/quota-bridge.ts');
  recordClaudeUsage({ fiveHour: { used: 77, resetsAt: SOON }, sevenDay: { used: 65, resetsAt: SOON + 9000 } });
  const shaped = shapeQuotas({ claude: { used: 0, remaining: 100, resetsAt: SOON, windowMinutes: 300 } });
  assert.equal(shaped.claude.remaining, 23);
  assert.equal(shaped.claude.secondary.remaining, 35);
});

test('a prompt whose time has come goes out although the usage is unknown; a used-up or undated one waits', () => {
  const { quotaAvailable } = require('../lib/turn-record.ts');
  const past = new Date(Date.now() - 1000).toISOString();
  for (const model of ['claude', 'grok', 'auto']) {
    assert.equal(quotaAvailable({}, { model, dispatchTrigger: 'fixed-time', dispatchTime: past }, ['claude', 'grok']), true, model);
    assert.equal(quotaAvailable({}, { model, dispatchTrigger: 'quota-reset', notBefore: past }, ['claude', 'grok']), true, model);
    assert.equal(quotaAvailable({}, { model, dispatchTrigger: 'quota-reset' }, ['claude', 'grok']), false, `${model}: no number and no date`);
  }
  assert.equal(quotaAvailable({ claude: { remaining: 0 } }, { model: 'claude', dispatchTrigger: 'fixed-time', dispatchTime: past }), false);
  assert.equal(quotaAvailable({ claude: { remaining: 40, secondary: { remaining: 0 } } }, { model: 'claude', dispatchTrigger: 'fixed-time', dispatchTime: past }), false);
});
