'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fromGooglePricingHtml, CostMeter, GOOGLE_PRICING_URL } = require('../lib/api-cost.js');
const {
  GEMINI_API_SERVICE,
  parseDecimal,
  parseGoogleSpendPaste,
  computeCalibratedSpentUsd,
  buildSpendCapBudget,
  findGeminiSpendCapBudget,
  syncGoogleSpendCap,
  readGoogleSpendCapStatus,
} = require('../lib/google-spend-cap.js');
const { GeminiApiKeys } = require('../lib/gemini-api-keys.js');

const SAMPLE_GOOGLE_HTML = `
  ## Gemini 4 Neon {% id="gemini-4-neon" %}
  {% tab title="Standard" %}
  * Input price * Not available * $3.00 ---
  * Output price (including thinking tokens) * Not available * $15.00 ---
  * Context caching price * Not available * $0.15 Implicit caching only ---
  {% tab title="Batch" %}
  * Input price * Not available * $1.50 ---
  * Output price * Not available * $7.50 ---
  ## Gemini 3.1 Pro {% id="gemini-3.1-pro-preview" %}
  {% tab title="Standard" %}
  * Input price * $2.00, prompts <= 200k tokens $4.00, prompts > 200k tokens ---
  * Output price * $12.00, prompts <= 200k tokens $18.00, prompts > 200k tokens ---
  * Context caching price * $0.20, prompts <= 200k tokens $0.40, prompts > 200k tokens ---
`;

test('fromGooglePricingHtml extracts official Standard Paid Tier rates and ignores Batch tier', () => {
  const parsed = fromGooglePricingHtml(SAMPLE_GOOGLE_HTML);
  assert.deepEqual(parsed['gemini-4-neon'], { input: 3, cachedInput: 0.15, output: 15 });
  assert.deepEqual(parsed['gemini-3.1-pro-preview'], {
    input: 2,
    cachedInput: 0.2,
    output: 12,
    longContext: { above: 200000, input: 4, cachedInput: 0.4, output: 18 },
  });
});

test('CostMeter.refreshPrices prefers live Google official pricing page over LiteLLM for Gemini models', async () => {
  let savedPrices = null;
  const meter = new CostMeter({
    store: { get: () => null, set: () => {} },
    priceStore: { get: () => savedPrices, set: (v) => { savedPrices = v; } },
    broadcast: () => {},
    now: () => Date.UTC(2026, 11, 8),
    fetchImpl: async (url) => {
      if (url === GOOGLE_PRICING_URL) {
        return {
          ok: true,
          text: async () => SAMPLE_GOOGLE_HTML.replace('$3.00', '$2.50').replace('$15.00', '$12.50'),
        };
      }
      return {
        ok: true,
        json: async () => ({
          'gemini/gemini-4-neon': {
            input_cost_per_token: 3 / 1e6,
            cache_read_input_token_cost: 0.15 / 1e6,
            output_cost_per_token: 15 / 1e6,
          },
        }),
      };
    },
  });
  const ok = await meter.refreshPrices(['gemini-4-neon-high'], { force: true });
  assert.equal(ok, true);
  assert.equal(savedPrices.prices['gemini-4-neon'].input, 2.5);
  assert.equal(savedPrices.prices['gemini-4-neon'].output, 12.5);
  assert.equal(savedPrices.prices['gemini-4-neon'].official, true);
});

test('computeCalibratedSpentUsd and paste parser convert USD, EUR ratios, and comma decimals cleanly', () => {
  assert.equal(computeCalibratedSpentUsd({ spentUsd: 5.35 }), 5.35);
  assert.equal(computeCalibratedSpentUsd({ spentUsd: '5,35' }), 5.35);
  assert.equal(parseDecimal('4,74 €'), 4.74);
  assert.deepEqual(parseGoogleSpendPaste('4,74 € / 9,11 €'), { mode: 'credit', remainingAmount: 4.74, creditTotal: 9.11 });
  assert.deepEqual(parseGoogleSpendPaste('$4.20 / $10'), { mode: 'credit', remainingAmount: 4.2, creditTotal: 10, creditTotalUsd: 10 });
  assert.deepEqual(parseGoogleSpendPaste('$5.35'), { mode: 'spent', spentUsd: 5.35 });
  // Google Developer Program $10 credit displayed in EUR as 9.11 €, with 4.74 € left -> $4.7969 spent
  assert.equal(computeCalibratedSpentUsd({ remainingAmount: 4.74, creditTotal: 9.11, creditTotalUsd: 10 }), 4.7969);
  assert.equal(computeCalibratedSpentUsd({ remainingAmount: '4,24', creditTotal: '9,11', creditTotalUsd: '10' }), 5.3458);
  assert.equal(computeCalibratedSpentUsd({ remainingAmount: 12, creditTotal: 9.11 }), null);
});

test('Cloud Billing Budgets Spend Cap builder, sync, and status enforce Gemini service scope', async () => {
  const payload = buildSpendCapBudget({ projectId: 'my-gemini-proj', capUsd: 9.5 });
  assert.deepEqual(payload.budgetFilter, {
    projects: ['projects/my-gemini-proj'],
    services: [GEMINI_API_SERVICE],
    creditTypesTreatment: 'EXCLUDE_ALL_CREDITS',
    calendarPeriod: 'MONTH',
  });
  assert.deepEqual(payload.amount.specifiedAmount, { currencyCode: 'USD', units: '9', nanos: 500000000 });
  assert.deepEqual(payload.spendCap, { inputState: 'CONFIGURED' });
  // Rounding near the next whole dollar must carry into units instead of emitting invalid nanos === 1e9.
  const carried = buildSpendCapBudget({ projectId: 'my-gemini-proj', capUsd: 1.9999999999 });
  assert.deepEqual(carried.amount.specifiedAmount, { currencyCode: 'USD', units: '2' });

  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET' });
    if (!opts.method || opts.method === 'GET') {
      return { ok: true, json: async () => ({ budgets: [] }) };
    }
    return {
      ok: true,
      json: async () => ({
        name: 'billingAccounts/012345-6789AB-CDEF01/budgets/b-1',
        spendCap: { inputState: 'CONFIGURED', outputState: 'CONFIGURED', reconciling: false },
      }),
    };
  };
  const synced = await syncGoogleSpendCap({
    billingAccount: '012345-6789AB-CDEF01',
    projectId: 'my-gemini-proj',
    capUsd: 9,
    fetchImpl,
    tokenImpl: async () => 'ya29.fake-access-token-1234567890',
    now: () => 1700000000000,
  });
  assert.equal(synced.ok, true);
  assert.equal(synced.outputState, 'CONFIGURED');
  assert.equal(calls[1].method, 'POST');

  const status = await readGoogleSpendCapStatus({
    billingAccount: '012345-6789AB-CDEF01',
    projectId: 'my-gemini-proj',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        budgets: [{
          name: 'billingAccounts/012345-6789AB-CDEF01/budgets/b-1',
          budgetFilter: { projects: ['projects/my-gemini-proj'], services: [GEMINI_API_SERVICE] },
          amount: { specifiedAmount: { currencyCode: 'USD', units: '9' } },
          spendCap: { inputState: 'CONFIGURED', outputState: 'ENFORCED' },
        }],
      }),
    }),
    tokenImpl: async () => 'ya29.fake-access-token-1234567890',
    now: () => 1700000001000,
  });
  assert.equal(status.ok, true);
  assert.equal(status.outputState, 'ENFORCED');
  assert.equal(findGeminiSpendCapBudget([], 'my-gemini-proj'), null);
});

test('GeminiApiKeys calibration snaps ledger to Google and dual-cap honors Google ENFORCED state', async () => {
  let state = null;
  const secrets = new Map();
  const keys = new GeminiApiKeys({
    store: { get: () => state, set: async (v) => { state = v; } },
    secrets: {
      get: async (k) => secrets.get(k),
      store: async (k, v) => { secrets.set(k, v); },
      delete: async (k) => { secrets.delete(k); },
    },
    now: () => Date.UTC(2026, 11, 8, 12),
  });
  const a = await keys.add('ettl3', 'AIzaSyAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1');
  const b = await keys.add('ettl2', 'AIzaSyBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2');
  await keys.setCap(9);
  await keys.record(a.id, 9.71);
  assert.equal(keys.snapshot().keys[0].state, 'capped');
  assert.equal(keys.snapshot().keys[0].capSource, 'clanker');

  // Calibrate key A to Google AI Studio's actual 4.24 € left of 9.11 € (= $5.3458 spent)
  const cal = await keys.calibrate(a.id, { remainingAmount: 4.24, creditTotal: 9.11, creditTotalUsd: 10 });
  assert.equal(cal.ok, true);
  assert.equal(cal.spentUsd, 5.3458);
  assert.equal(keys.snapshot().keys[0].state, 'ok');

  // When Google's server-side Spend Cap becomes ENFORCED on key A, Clanker immediately locks key A and picks key B!
  await keys.setGoogleCap(a.id, { capUsd: 9, outputState: 'ENFORCED', projectId: 'proj-a', billingAccount: 'billingAccounts/012345-6789AB-CDEF01', source: 'api' });
  const snap = keys.snapshot();
  assert.equal(snap.keys[0].state, 'capped');
  assert.equal(snap.keys[0].capSource, 'google');
  assert.equal(keys.pick().id, b.id, 'must skip Google-ENFORCED key and route to healthy key B');
});
