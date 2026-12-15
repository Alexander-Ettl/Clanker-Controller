'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const grokProvider = require('../lib/providers/grok.ts');
const { ACP_CATALOG, ACP_BRAND_ICONS, resolveAcpIcon } = require('../lib/acp-catalog.ts');
const {
  parseGrokUsageJson,
  parseGrokUsageText,
  parseGrokUsage,
  resolveGrokSpawn,
  fetchGrokUsage,
  readGrokUsage,
  resetGrokUsageCache,
} = require('../lib/grok-usage.ts');
const { getQuotas } = require('../lib/quota-sources.ts');
const { shapeQuotas } = require('../lib/quota-bridge.ts');
const { readAccountUsage, SUPPORTED } = require('../lib/account-usage.ts');

const OFFICIAL_GROK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" class="agent-logo" aria-hidden="true" focusable="false"><path d="M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815"/></svg>';
const NOW = Date.parse('2026-12-14T18:00:00Z');
const FUTURE_ISO = '2099-01-01T00:00:00Z';
const FUTURE_SEC = Math.floor(Date.parse(FUTURE_ISO) / 1000);

const quotaCache = (name) => {
  process.env.AI_CHAT_PANEL_QUOTA_CACHE = path.join(os.tmpdir(), `ai-chat-panel-grok-${name}-${process.pid}.json`);
};

test('GROK-01: official xAI Grok SVG mark is consistent across provider, ACP catalog, and webview agent-icons.js', () => {
  assert.equal(grokProvider.icon, OFFICIAL_GROK_SVG);
  assert.equal(ACP_BRAND_ICONS['grok-acp'], OFFICIAL_GROK_SVG);
  assert.equal(ACP_CATALOG.find((p) => p.id === 'grok-acp')?.icon, OFFICIAL_GROK_SVG);
  assert.equal(resolveAcpIcon('grok'), OFFICIAL_GROK_SVG);
  assert.equal(resolveAcpIcon('grok-build'), OFFICIAL_GROK_SVG);
  assert.equal(resolveAcpIcon('grok-acp'), OFFICIAL_GROK_SVG);
  const agentIconsSource = fs.readFileSync(path.join(__dirname, '..', 'webview-src', 'scripts', 'agent-icons.ts'), 'utf8');
  assert.ok(agentIconsSource.includes('M9.27 15.29l7.978-5.897'), 'webview-src/scripts/agent-icons.ts includes official xAI Grok path');
  assert.ok(!agentIconsSource.includes('M18.92 3.45'), 'legacy approximate Grok SVG is gone');
});

test('GROK-01: parses finite JSON allowances (65% left) and exhausted finite allowances (0% left)', () => {
  const finite = parseGrokUsageJson({
    plan: 'Grok Build Pro',
    remainingPercent: 65,
    resetAt: FUTURE_ISO,
    window: '5h',
  }, NOW);
  assert.equal(finite.state, 'finite');
  assert.equal(finite.remaining, 65);
  assert.equal(finite.remainingPercent, 65);
  assert.equal(finite.remainingFraction, 0.65);
  assert.equal(finite.used, 35);
  assert.equal(finite.unlimited, false);
  assert.equal(finite.unavailable, false);
  assert.equal(finite.exhausted, false);
  assert.equal(finite.hideRing, false);
  assert.equal(finite.resetsAt, FUTURE_SEC);
  assert.equal(finite.windowMinutes, 300);
  assert.equal(finite.windowLabel, '5h');
  assert.equal(finite.plan, 'Grok Build Pro');

  // Exhausted via remaining: 0, limit: 100
  const zeroRemaining = parseGrokUsageJson({
    plan: 'Grok Build Free',
    remaining: 0,
    limit: 100,
    resetTime: FUTURE_ISO,
    period: 'daily',
  }, NOW);
  assert.equal(zeroRemaining.state, 'finite');
  assert.equal(zeroRemaining.remaining, 0);
  assert.equal(zeroRemaining.remainingPercent, 0);
  assert.equal(zeroRemaining.remainingFraction, 0);
  assert.equal(zeroRemaining.used, 100);
  assert.equal(zeroRemaining.unlimited, false);
  assert.equal(zeroRemaining.unavailable, false);
  assert.equal(zeroRemaining.exhausted, true);
  assert.equal(zeroRemaining.hideRing, false);
  assert.equal(zeroRemaining.windowLabel, '24h');
  assert.equal(zeroRemaining.detail?.entitlement, 100);
  assert.equal(zeroRemaining.detail?.used, 100);
  assert.equal(zeroRemaining.detail?.remaining, 0);

  // Exhausted via used: 50, limit: 50 (no reset time)
  const usedAtLimit = parseGrokUsageJson({
    usage: { used: 50, limit: 50, unit: 'requests' },
    plan: 'Grok Starter',
  }, NOW);
  assert.equal(usedAtLimit.state, 'finite');
  assert.equal(usedAtLimit.remaining, 0);
  assert.equal(usedAtLimit.remainingPercent, 0);
  assert.equal(usedAtLimit.remainingFraction, 0);
  assert.equal(usedAtLimit.unlimited, false);
  assert.equal(usedAtLimit.unavailable, false);
  assert.equal(usedAtLimit.exhausted, true);
  assert.equal(usedAtLimit.hideRing, false);
  assert.equal(usedAtLimit.resetsAt, null);
});

test('GROK-01: parses unlimited JSON & text plans cleanly with hideRing: true', () => {
  for (const payload of [
    { unlimited: true, plan: 'SuperGrok Heavy' },
    { isUnlimited: true, tier: 'Enterprise' },
    { limit: null, status: 'unlimited', plan: 'xAI Unlimited' },
    { usage: { hasLimit: false }, plan: 'Unlimited Dev' },
  ]) {
    const reading = parseGrokUsageJson(payload, NOW);
    assert.equal(reading.state, 'unlimited');
    assert.equal(reading.unlimited, true);
    assert.equal(reading.unavailable, false);
    assert.equal(reading.exhausted, false);
    assert.equal(reading.hideRing, true);
    assert.equal(reading.remaining, null);
    assert.equal(reading.remainingPercent, null);
    assert.equal(reading.remainingFraction, null);
  }

  const unlimitedText = parseGrokUsageText('Plan: SuperGrok Heavy\nUsage: Unlimited (no limit)\n', NOW);
  assert.equal(unlimitedText.state, 'unlimited');
  assert.equal(unlimitedText.unlimited, true);
  assert.equal(unlimitedText.unavailable, false);
  assert.equal(unlimitedText.hideRing, true);
  assert.equal(unlimitedText.remainingPercent, null);
  assert.equal(unlimitedText.plan, 'SuperGrok Heavy');
});

test('GROK-01: parses plain text finite (65% and exhausted 0%) and unavailable outputs', () => {
  const textFinite = parseGrokUsageText('Plan: Grok Pro\n5h window: 65% left (resets in 2h 30m)\n', NOW);
  assert.equal(textFinite.state, 'finite');
  assert.equal(textFinite.remainingPercent, 65);
  assert.equal(textFinite.remainingFraction, 0.65);
  assert.equal(textFinite.exhausted, false);
  assert.equal(textFinite.windowLabel, '5h');
  assert.equal(textFinite.resetsAt, Math.floor(NOW / 1000) + 9000);

  const textExhaustedRatio = parseGrokUsageText('Plan: Grok Free\nUsage: 50 / 50 requests used\n', NOW);
  assert.equal(textExhaustedRatio.state, 'finite');
  assert.equal(textExhaustedRatio.remainingPercent, 0);
  assert.equal(textExhaustedRatio.remainingFraction, 0);
  assert.equal(textExhaustedRatio.exhausted, true);
  assert.equal(textExhaustedRatio.unlimited, false);
  assert.equal(textExhaustedRatio.hideRing, false);

  const textExhaustedZeroRem = parseGrokUsageText('Remaining: 0 / 100\n', NOW);
  assert.equal(textExhaustedZeroRem.state, 'finite');
  assert.equal(textExhaustedZeroRem.remainingPercent, 0);
  assert.equal(textExhaustedZeroRem.exhausted, true);

  const planUnsupported = parseGrokUsageText("Sorry, we can't show your plan's usage here yet.\n", NOW);
  assert.equal(planUnsupported.state, 'unavailable');
  assert.equal(planUnsupported.unavailable, true);
  assert.equal(planUnsupported.unlimited, false);
  assert.equal(planUnsupported.hideRing, false);
  assert.equal(planUnsupported.remainingPercent, null);
  assert.match(planUnsupported.reason, /can't show your plan's usage here yet/i);

  const malformed = parseGrokUsage('{ not-valid-json', '', { nowMs: NOW });
  assert.equal(malformed.state, 'unavailable');
  assert.equal(malformed.unavailable, true);
  assert.equal(malformed.unlimited, false);

  // Ambiguous limit: null without any unlimited signal MUST be unavailable, never unlimited!
  const ambiguousNull = parseGrokUsageJson({ limit: null, remaining: null }, NOW);
  assert.equal(ambiguousNull.state, 'unavailable');
  assert.equal(ambiguousNull.unavailable, true);
  assert.equal(ambiguousNull.unlimited, false);
});

test('GROK-01: fetchGrokUsage handles --json fallback, missing binary, timeouts, caching, and Windows .cmd shims', async () => {
  const calls = [];
  const fallbackResult = await fetchGrokUsage({
    binary: '/usr/local/bin/grok',
    now: NOW,
    runCliImpl: async (file, args) => {
      calls.push([file, ...args]);
      if (args.includes('--json')) {
        return { ok: false, code: 2, stdout: '', stderr: 'error: unknown option --json' };
      }
      return { ok: true, code: 0, stdout: 'Plan: Grok Build\nRemaining: 65%\nResets in 1h 15m\n', stderr: '' };
    },
  });
  assert.deepEqual(calls, [
    ['/usr/local/bin/grok', 'usage', '--json'],
    ['/usr/local/bin/grok', 'usage'],
  ]);
  assert.equal(fallbackResult.state, 'finite');
  assert.equal(fallbackResult.remainingPercent, 65);

  const missing = await fetchGrokUsage({ binary: null, now: NOW });
  assert.equal(missing.state, 'unavailable');
  assert.equal(missing.unavailable, true);
  assert.equal(missing.unlimited, false);
  assert.match(missing.reason, /not installed/i);

  const timedOut = await fetchGrokUsage({
    binary: '/usr/local/bin/grok',
    now: NOW,
    runCliImpl: async () => ({ ok: false, code: null, stdout: '', stderr: '', timedOut: true }),
  });
  assert.equal(timedOut.state, 'unavailable');
  assert.match(timedOut.reason, /timed out/i);

  // Windows .cmd shim resolution unwraps to node.exe + entry script without shell: true
  const resolved = resolveGrokSpawn(
    'C:\\Users\\alex\\AppData\\Roaming\\npm\\grok.cmd',
    ['usage', '--json'],
    () => ({ command: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\Users\\alex\\AppData\\Roaming\\npm\\node_modules\\@xai-official\\grok\\cli.js'] }),
  );
  assert.equal(resolved.shell, false);
  assert.equal(resolved.command, 'C:\\Program Files\\nodejs\\node.exe');
  assert.deepEqual(resolved.args, [
    'C:\\Users\\alex\\AppData\\Roaming\\npm\\node_modules\\@xai-official\\grok\\cli.js',
    'usage',
    '--json',
  ]);

  // Caching avoids repeated CLI invocations within TTL
  resetGrokUsageCache();
  let runCount = 0;
  const runCliImpl = async () => {
    runCount += 1;
    return { ok: true, code: 0, stdout: JSON.stringify({ unlimited: true, plan: 'SuperGrok' }), stderr: '' };
  };
  const first = await readGrokUsage({ binary: '/usr/local/bin/grok', env: { GROK_HOME: '/tmp/g1' }, runCliImpl, now: NOW });
  const second = await readGrokUsage({ binary: '/usr/local/bin/grok', env: { GROK_HOME: '/tmp/g1' }, runCliImpl, now: NOW + 60_000 });
  assert.equal(first.unlimited, true);
  assert.equal(second.unlimited, true);
  assert.equal(runCount, 1);
  resetGrokUsageCache();
});

test('GROK-01: quota-sources, quota-bridge, and account-usage never conflate unlimited, unavailable, and 0% exhausted', async () => {
  quotaCache('three-states');

  // 1. Finite 65%
  const rawFinite = await getQuotas({
    readGemini: async () => null,
    readGrok: async () => parseGrokUsageJson({ remainingPercent: 65, resetAt: FUTURE_ISO, plan: 'Grok Pro' }, NOW),
  });
  const shapedFinite = shapeQuotas(rawFinite);
  assert.equal(shapedFinite.grok.state, 'finite');
  assert.equal(shapedFinite.grok.remaining, 65);
  assert.equal(shapedFinite.grok.remainingPercent, 65);
  assert.equal(shapedFinite.grok.exhausted, false);
  assert.equal(shapedFinite.grok.unlimited, false);
  assert.equal(shapedFinite.grok.unavailable, false);
  assert.equal(shapedFinite.grok.hideRing, false);

  // 2. Finite exhausted 0% (remains visible, NOT hidden, NOT unavailable)
  const rawExhausted = await getQuotas({
    readGemini: async () => null,
    readGrok: async () => parseGrokUsageJson({ remaining: 0, limit: 100, plan: 'Grok Free' }, NOW),
  });
  const shapedExhausted = shapeQuotas(rawExhausted);
  assert.equal(shapedExhausted.grok.state, 'finite');
  assert.equal(shapedExhausted.grok.remaining, 0);
  assert.equal(shapedExhausted.grok.remainingPercent, 0);
  assert.equal(shapedExhausted.grok.remainingFraction, 0);
  assert.equal(shapedExhausted.grok.exhausted, true);
  assert.equal(shapedExhausted.grok.unlimited, false);
  assert.equal(shapedExhausted.grok.unavailable, false);
  assert.equal(shapedExhausted.grok.hideRing, false);

  // 3. Unlimited (beats prior cached finite reading; hideRing: true)
  const rawUnlimited = await getQuotas({
    readGemini: async () => null,
    readGrok: async () => parseGrokUsageJson({ unlimited: true, plan: 'SuperGrok Heavy' }, NOW),
  });
  const shapedUnlimited = shapeQuotas(rawUnlimited);
  assert.equal(shapedUnlimited.grok.state, 'unlimited');
  assert.equal(shapedUnlimited.grok.unlimited, true);
  assert.equal(shapedUnlimited.grok.unavailable, false);
  assert.equal(shapedUnlimited.grok.hideRing, true);
  assert.equal(shapedUnlimited.grok.remaining, null);
  assert.equal(shapedUnlimited.grok.remainingPercent, null);

  // 4. Unavailable (distinct from unlimited and 0% exhausted)
  const rawUnavailable = await getQuotas({
    readGemini: async () => null,
    readGrok: async () => parseGrokUsageText("We can't show your plan's usage here yet.", NOW),
  });
  const shapedUnavailable = shapeQuotas(rawUnavailable);
  assert.equal(shapedUnavailable.grok.state, 'unavailable');
  assert.equal(shapedUnavailable.grok.unavailable, true);
  assert.equal(shapedUnavailable.grok.unlimited, false);
  assert.equal(shapedUnavailable.grok.hideRing, false);
  assert.equal(shapedUnavailable.grok.remaining, null);
  assert.match(shapedUnavailable.grok.reason, /can't show your plan's usage here yet/i);

  // 5. account-usage.js integration for all 3 states
  assert.equal(SUPPORTED.has('grok'), true);
  const manager = {
    active: 'a1',
    has: (id) => ['a1', 'a2'].includes(id),
    envOf: (id) => ({ GROK_HOME: `/profiles/${id}` }),
    identityDir: (id) => `/profiles/${id}`,
  };

  let receivedEnv = null;
  const acctUnlimited = await readAccountUsage({ agent: 'grok', manager, id: 'a2' }, {
    grokOnce: async ({ env }) => {
      receivedEnv = env;
      return parseGrokUsageJson({ unlimited: true, plan: 'SuperGrok Heavy' }, NOW);
    },
  });
  assert.deepEqual(receivedEnv, { GROK_HOME: '/profiles/a2' });
  assert.equal(acctUnlimited.unlimited, true);
  assert.equal(acctUnlimited.unavailable, false);
  assert.equal(acctUnlimited.plan, 'SuperGrok Heavy');
  assert.deepEqual(acctUnlimited.windows, []);

  const acctExhausted = await readAccountUsage({ agent: 'grok', manager, id: 'a1' }, {
    grokActive: async () => parseGrokUsageJson({ used: 50, limit: 50, window: '5h', plan: 'Grok Free' }, NOW),
  });
  assert.equal(acctExhausted.unlimited, false);
  assert.equal(acctExhausted.unavailable, false);
  assert.equal(acctExhausted.exhausted, true);
  assert.equal(acctExhausted.windows.length, 1);
  assert.equal(acctExhausted.windows[0].remaining, 0);
  assert.equal(acctExhausted.windows[0].span, '5-hour');

  const acctUnavailable = await readAccountUsage({ agent: 'grok', manager, id: 'a1' }, {
    grokActive: async () => parseGrokUsageText("can't show your plan's usage here yet", NOW),
  });
  assert.equal(acctUnavailable.unlimited, false);
  assert.equal(acctUnavailable.unavailable, true);
  assert.match(acctUnavailable.error, /can't show your plan's usage here yet/i);
});
