'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  benchmarkFor,
  benchmarkTable,
  categoryFitScore,
  fetchArtificialAnalysis,
  loadOverrideFile,
  normalizeBenchmarkId,
  parseArtificialAnalysisResponse,
} = require('../lib/model-benchmarks.js');
const { Router } = require('../lib/routing.js');
const { route } = require('../lib/auto-router.js');
const { setModelCatalog, setFavoriteModels } = require('../lib/model-catalog.js');

const FLEET = [
  { id: 'gemini-4-neon-high', model: 'gemini-4-neon-high', agent: 'gemini', effort: 'high', label: 'Gemini 4 Neon High', context: 1000000, vision: true },
  { id: 'gemini-3.8-flash-high', model: 'gemini-3.8-flash-high', agent: 'gemini', effort: 'high', label: 'Gemini 3.8 Flash High', context: 1000000, vision: true },
  { id: 'claude-opus-5-5-max', model: 'claude-opus-5-5', agent: 'claude', effort: 'max', label: 'Claude Opus 5.5 Max', context: 200000, vision: true, brand: 'opus' },
  { id: 'claude-sonnet-5-5-high', model: 'claude-sonnet-5-5', agent: 'claude', effort: 'high', label: 'Claude Sonnet 5.5 High', context: 200000, vision: true },
  { id: 'gpt-6.2-sol-high', model: 'gpt-6.2-sol', agent: 'codex', effort: 'high', label: 'GPT-6.2 Sol High', context: 272000, vision: true },
];

test('normalizeBenchmarkId strips provider prefixes, effort suffixes and handles unknown synthetic IDs', () => {
  assert.equal(normalizeBenchmarkId('gemini-4-neon-high'), 'gemini-4-neon');
  assert.equal(normalizeBenchmarkId('gemini:claude-sonnet-5.5-high'), 'claude-sonnet-5-5');
  assert.equal(normalizeBenchmarkId('GPT-6.2 Sol (High)'), 'gpt-6.2-sol');
  assert.equal(benchmarkFor({ id: 'synthetic-test-model', agent: 'codex' }), null);
  const neon = benchmarkFor(FLEET[0]);
  assert.ok(neon && neon.coding >= 90 && neon.intelligence >= 60);
});

test('Clef and Groq both receive an objective benchmark + quota table and enriched candidate criteria', async () => {
  const cfCalls = [];
  const secrets = { get: async (k) => (k === 'routingCloudflareAccount' ? 'a'.repeat(32) : 'secret') };
  const router = new Router({
    getConfig: () => ({ router_mode: 'auto' }),
    secrets,
    store: { get: () => ({}), set: () => {} },
    fetchImpl: async (_url, req) => {
      cfCalls.push(JSON.parse(req.body));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          result: {
            answers: {
              pick: { choice: 'gemini-4-neon-high', confidence: 0.92, probabilities: { 'gemini-4-neon-high': 0.92, 'claude-opus-5-5-max': 0.08 } },
              complexity: { score: 2.6 },
              needs_vision: { noul: 0 },
              needs_long_context: { noul: 0 },
              continuation: { noul: 1 },
            },
          },
        }),
      };
    },
  });

  const quotas = { gemini: { remaining: 88 }, claude: { remaining: 72 }, opus: { remaining: 65 }, codex: { remaining: 64 } };
  const result = await router.route({ prompt: 'Implement the new websocket reconnection state machine' }, FLEET, quotas);
  assert.equal(result.pick, 'gemini-4-neon-high');
  assert.equal(cfCalls.length, 1);
  const { state, questions } = cfCalls[0];
  assert.ok(state.benchmarks && typeof state.benchmarks.table === 'string');
  // Unspecified work: general focus, bundled columns only (no live feeds in this test).
  assert.equal(state.benchmarks.focus, 'General');
  assert.match(state.benchmarks.table, /^Model \| AA-Intelligence \| Coding \| Speed \| Quota-Left/);
  assert.match(state.benchmarks.table, /gemini-4-neon-high \| .* \| 88%/);
  assert.match(state.benchmarks.table, /claude-opus-5-5-max \| .* \| 65%/);
  assert.match(questions.pick.criteria['gemini-4-neon-high'], /Benchmarks: AA-Intelligence .* Coding .* quota 88% left/);
  assert.doesNotMatch(Object.values(questions.pick.criteria).join(' '), /capacity/i);
});

test('categoryFitScore and deterministic routing match categories to relevant benchmarks and respect quota health', async () => {
  const quotas = { gemini: { remaining: 90 }, claude: { remaining: 90 }, opus: { remaining: 90 }, codex: { remaining: 90 } };
  const neonBuild = categoryFitScore(FLEET[0], { purpose: 'build', difficulty: 0.85, quotaPct: 90 });
  const flashBuild = categoryFitScore(FLEET[1], { purpose: 'build', difficulty: 0.85, quotaPct: 90 });
  assert.ok(neonBuild > flashBuild + 15, `Neon (${neonBuild}) should clearly beat Flash (${flashBuild}) on complex builds`);

  const opusVisual = categoryFitScore(FLEET[2], { purpose: 'visual', difficulty: 0.5, quotaPct: 90 });
  const flashVisual = categoryFitScore(FLEET[1], { purpose: 'visual', difficulty: 0.5, quotaPct: 90 });
  assert.ok(opusVisual > flashVisual + 15, `Opus (${opusVisual}) should clearly beat Flash (${flashVisual}) on visual UI work`);

  const router = new Router({
    getConfig: () => ({ router_mode: 'auto', tiers: ['deterministic'], balance_providers: false }),
    store: { get: () => ({}), set: () => {} },
  });

  // Visual design picks top WebDev Arena model (Opus 5.5 Max).
  const vis = await router.route({ prompt: 'Redesign the visual layout and CSS styling to look beautiful' }, FLEET, quotas);
  assert.equal(vis.pick, 'claude-opus-5-5-max');

  // Complex build with Neon vs Flash (both high effort!) picks Neon, never Flash.
  const build = await router.route({ prompt: 'Build a new app from scratch with initial architecture' }, [FLEET[1], FLEET[0]], quotas);
  assert.equal(build.pick, 'gemini-4-neon-high');

  // Quick documentation lookup prefers a fast model (Neon/Sonnet/Sol/Flash) over slow Opus.
  const info = await router.route({ prompt: 'Search documentation and look up the config options' }, FLEET, quotas);
  assert.notEqual(info.pick, 'claude-opus-5-5-max');

  // When Gemini quota is depleted (0%), router excludes Gemini models and picks the next strongest model.
  const lowQ = await router.route({ prompt: 'Build a new app from scratch' }, FLEET, { ...quotas, gemini: { remaining: 0 } });
  assert.notEqual(lowQ.pick, 'gemini-4-neon-high');
  assert.equal(lowQ.excluded_models['gemini-4-neon-high'], 'quota exhausted');
});

test('auto-router offline fallback uses benchmark ranking rather than blind effort', () => {
  setModelCatalog([FLEET[1], FLEET[0]]);
  setFavoriteModels([FLEET[1], FLEET[0]]);
  const picked = route('Build a complex new backend architecture from scratch', { gemini: { remaining: 85 } }, 'auto');
  assert.equal(picked.modelId, 'gemini-4-neon-high');
});

test('Artificial Analysis API parser and routing-benchmarks.json override file update scores immediately', async () => {
  const parsed = parseArtificialAnalysisResponse({
    data: [
      {
        slug: 'gemini-4-neon',
        evaluations: { artificial_analysis_intelligence_index: 67, artificial_analysis_coding_index: 97, terminal_bench_hard: 0.71 },
        median_output_tokens_per_second: 120,
      },
    ],
  });
  assert.equal(parsed['gemini-4-neon'].intelligence, 67);
  assert.equal(parsed['gemini-4-neon'].coding, 97);
  assert.equal(parsed['gemini-4-neon'].terminal, 71);
  assert.equal(parsed['gemini-4-neon'].speed, 'fast');

  const live = await fetchArtificialAnalysis('aa-test-key', async (url, opts) => {
    assert.match(url, /artificialanalysis\.ai\/api\/v2\/language\/models/);
    assert.match(url, /\/language\/models\/free/, 'free keys must use the free endpoint');
    assert.equal(opts.headers['x-api-key'], 'aa-test-key');
    return { ok: true, status: 200, json: async () => ({ data: [{ slug: 'brand-new-model', evaluations: { intelligence_index: 70, coding_index: 99 }, median_output_tokens_per_second: 110 }] }) };
  });
  assert.equal(live['brand-new-model'].coding, 99);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-bench-'));
  try {
    const file = path.join(dir, 'routing-benchmarks.json');
    fs.writeFileSync(file, JSON.stringify({
      models: {
        'my-new-release': { intelligence: 68, coding: 98, terminal: 72, frontend: 1850, speed: 'fast' },
      },
    }));
    const overrides = loadOverrideFile(file);
    const table = benchmarkTable([{ id: 'my-new-release-high', model: 'my-new-release', agent: 'gemini' }], { overrides, quotaPctFor: () => 95 });
    assert.match(table.table, /my-new-release-high \| .*98\.8|my-new-release-high \| .*98/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('benchmarkFocus picks domain focuses first, then the task profile, then softer cues', () => {
  const { benchmarkFocus } = require('../lib/model-benchmarks.js');
  assert.equal(benchmarkFocus('Check the GDPR wording of our privacy policy', 'backend'), 'legal');
  assert.equal(benchmarkFocus('Übersetze die Release Notes ins Englische'), 'language');
  assert.equal(benchmarkFocus('Solve this integral and explain the proof steps'), 'math');
  assert.equal(benchmarkFocus('Fix the layout of the settings page', 'visual'), 'visual');
  assert.equal(benchmarkFocus('Look up the docs', 'information'), 'research');
  assert.equal(benchmarkFocus('Draft an email to the client about the delay'), 'writing');
  assert.equal(benchmarkFocus('Deploy the worker with wrangler'), 'devops');
  assert.equal(benchmarkFocus('write a function that adds numbers'), 'general');
  assert.equal(benchmarkFocus('Check the health endpoint'), 'general', 'a health check is not medicine');
});

test('live metrics: the table shows only focus benchmarks, falls back to bundled axes, and ranks by the focus', () => {
  const overrides = {
    'gemini-4-neon': { metrics: { writing: { v: 1450, s: 40 }, instructions: { v: 1460, s: 50 }, science: { v: 96.3, s: 80 } } },
    'claude-opus-5-5': { metrics: { writing: { v: 1532, s: 100 }, instructions: { v: 1533, s: 100 } } },
  };
  const models = [FLEET[0], FLEET[2]];
  const writing = benchmarkTable(models, { overrides, focus: 'writing', quotaPctFor: () => 50 });
  assert.equal(writing.focus, 'Writing and documentation');
  assert.match(writing.table, /^Model \| Arena-CreativeWriting \| Arena-InstructionFollowing \| AA-Intelligence \| Speed \| Quota-Left/);
  assert.match(writing.table, /gemini-4-neon-high \| 1450 \| 1460 \|/);
  assert.doesNotMatch(writing.table, /GPQA|Terminal-Bench/, 'benchmarks for other kinds of work stay out of the prompt');
  assert.deepEqual(writing.sources, ['LMArena', 'Artificial Analysis Intelligence Index']);
  const opus = categoryFitScore(FLEET[2], { focus: 'writing', overrides });
  const neon = categoryFitScore(FLEET[0], { focus: 'writing', overrides });
  assert.ok(opus > neon, `Opus (${opus}) leads the writing arenas over Neon (${neon})`);

  // A model with no live data still scores on its bundled fallback axes.
  assert.ok(categoryFitScore(FLEET[1], { focus: 'writing', overrides }) != null);
  // Missing values print as "-", never as zero.
  const research = benchmarkTable(models, { overrides, focus: 'research' });
  assert.match(research.table, /claude-opus-5-5-max \| - \|/);
});

test('Artificial Analysis free tier: domain indexes become metrics, performance_v3 drives speed, pages are followed', async () => {
  const parsed = parseArtificialAnalysisResponse({ data: [
    { slug: 'claude-opus-5-5', evaluations: { artificial_analysis_intelligence_index: 60, artificial_analysis_legal_index: 70, artificial_analysis_agentic_index: 55 }, performance_v3: { mean_output_tokens_per_second: 30 } },
    { slug: 'gpt-6-luna', evaluations: { artificial_analysis_intelligence_index: 40, artificial_analysis_legal_index: 40, artificial_analysis_agentic_index: 30 }, performance_v3: { mean_output_tokens_per_second: 140 } },
  ] });
  assert.equal(parsed['claude-opus-5-5'].speed, 'slow');
  assert.equal(parsed['gpt-6-luna'].speed, 'fast');
  assert.deepEqual(parsed['claude-opus-5-5'].metrics.legal, { v: 70, s: 100 });
  assert.equal(parsed['gpt-6-luna'].metrics.legal.s, 0);

  const urls = [];
  await fetchArtificialAnalysis('k', async (url) => {
    urls.push(url);
    const page = urls.length;
    return { ok: true, status: 200, json: async () => ({ data: [{ slug: `m-${page}`, evaluations: { artificial_analysis_intelligence_index: 50 } }], pagination: { has_more: page < 2 } }) };
  });
  assert.deepEqual(urls.map((u) => u.replace(/^.*\/models\/free/, '')), ['', '?page=2']);
});

test('benchmark feeds: Epoch zip/CSV and LMArena rows are scored, filtered to catalog families, and survive failures', async () => {
  const zlib = require('node:zlib');
  const feeds = require('../lib/benchmark-feeds.js');

  // Build a one-file deflate zip in memory.
  const csv = 'Model version,mean_score,Notes\n"gemini-4-neon_high",0.96,"a, b"\nclaude-opus-5-5_max,0.90,\nclaude-opus-5-5_low,0.70,\nsome-other-model_high,0.50,\n';
  const name = Buffer.from('gpqa_diamond.csv');
  const data = zlib.deflateRawSync(Buffer.from(csv));
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(0, 42);
  const cdOffset = local.length + name.length + data.length;
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(central.length + name.length, 12); eocd.writeUInt32LE(cdOffset, 16);
  const zip = Buffer.concat([local, name, data, central, name, eocd]);

  assert.equal(feeds.parseCsv(csv)[0].Notes, 'a, b');
  const catalog = [{ id: 'gemini-4-neon-high', model: 'gemini-4-neon-high' }, { id: 'claude-opus-5-5-max', model: 'claude-opus-5-5' }];
  const families = feeds.catalogFamilies(catalog);
  const epoch = await feeds.fetchEpoch({ families, fetchImpl: async () => ({ ok: true, arrayBuffer: async () => zip }) });
  assert.deepEqual(Object.keys(epoch).sort(), ['claude-opus-5-5', 'gemini-4-neon'], 'models the user does not have are dropped');
  assert.equal(epoch['claude-opus-5-5'].metrics.science.v, 90, 'best effort variant wins');
  assert.equal(epoch['gemini-4-neon'].metrics.science.s, 100);

  const arenaUrls = [];
  const arenaFetch = async (url) => {
    arenaUrls.push(decodeURIComponent(url));
    if (/config=document/.test(url)) return { ok: false, status: 400 };
    const rows = /config=text/.test(url)
      ? [{ row: { model_name: 'Claude Opus 5.5 (High)', category: 'creative_writing', rating: 1532 } }, { row: { model_name: 'Gemini 4 Neon (High)', category: 'creative_writing', rating: 1521 } }, { row: { model_name: 'GPT-5.5', category: 'creative_writing', rating: 1400 } }, { row: { model_name: 'Claude Opus 5.5 (High)', category: 'german', rating: 1525 } }]
      : [];
    return { ok: true, status: 200, json: async () => ({ rows, num_rows_total: rows.length }) };
  };
  const arena = await feeds.fetchArena({ families, language: 'de-DE', fetchImpl: arenaFetch, delayMs: 0 });
  assert.equal(arena['claude-opus-5-5'].metrics.writing.v, 1532);
  assert.equal(arena['claude-opus-5-5'].metrics.language.v, 1525, 'the editor language picks the Arena language category');
  assert.equal(arena['gpt-5.5'], undefined);
  assert.ok(arenaUrls.some((u) => /"organization"='google' OR "organization"='anthropic'/.test(u)), 'only organisations the user has models from are requested');
  assert.ok(!arenaUrls.some((u) => /'openai'/.test(u)));

  // A failing feed keeps its previous data; others refresh.
  const previous = { sources: { epoch: { at: 1, models: { 'claude-opus-5-5': { metrics: { math: { v: 91, s: 90 } } } } } } };
  const cache = await feeds.refreshFeeds({ models: catalog, previous, now: 5, fetchImpl: async (url) => (/epoch/.test(url) ? { ok: false, status: 503 } : arenaFetch(url)) });
  assert.equal(cache.sources.epoch.error, 'Epoch AI HTTP 503');
  assert.equal(cache.sources.epoch.models['claude-opus-5-5'].metrics.math.v, 91);
  assert.equal(cache.sources.aa, null, 'no key, no Artificial Analysis call');
  const merged = feeds.feedModels(cache);
  assert.equal(merged['claude-opus-5-5'].metrics.math.v, 91);
  assert.equal(merged['claude-opus-5-5'].metrics.writing.v, 1532);
});
