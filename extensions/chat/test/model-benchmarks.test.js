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

test('Clef classifies the work and the router picks the cheapest good-enough model from live benchmarks', async () => {
  const cfCalls = [];
  const secrets = { get: async (k) => (k === 'routingCloudflareAccount' ? 'a'.repeat(32) : 'secret') };
  const liveBenchmarks = {
    'gemini-4-neon': { metrics: { writing: { v: 1521, s: 80 }, science: { v: 96.3, s: 100 } } },
    'claude-opus-5-5': { metrics: { writing: { v: 1532, s: 100 } } },
  };
  let complexity = 1;
  const router = new Router({
    getConfig: () => ({ router_mode: 'auto' }),
    getBenchmarks: () => liveBenchmarks,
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
              focus: { choice: 'writing', confidence: 0.92, probabilities: { writing: 0.92, general: 0.08 } },
              complexity: { score: complexity },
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
  // Writing fit: Sol 84, Neon 83, Sonnet 83, Opus 79, Flash 70. Routine work allows 20 points, so the cheapest (Flash) is good enough.
  const result = await router.route({ prompt: 'Draft an email to the client about the delay' }, FLEET, quotas);
  assert.equal(result.pick, 'gemini-3.8-flash-high');
  assert.equal(result.benchmark_focus, 'writing');
  assert.equal(result.focus_source, 'clef');
  assert.equal(result.task_hint, null);
  assert.equal(cfCalls.length, 1);
  const { state, questions } = cfCalls[0];
  assert.equal('task_hint' in state, false, 'Clef does not receive a local keyword task_hint');
  assert.equal('benchmarks' in state, false, 'Clef never compares models');
  assert.equal(questions.pick, undefined);
  // Expert work allows 5 points: Flash and Opus drop out, and Sonnet or Sol (same price) beat the pricier Neon.
  complexity = 3;
  assert.ok(['claude-sonnet-5-5-high', 'gpt-6.2-sol-high'].includes((await router.route({ prompt: 'Draft an email to the client about the delay' }, FLEET, quotas)).pick));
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
  assert.match(writing.table, /^Model \| Arena-CreativeWriting \| Arena-InstructionFollowing \| AA-Intelligence \| Speed \| Cost \| Quota-Left/);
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
  assert.equal(cache.sources.epoch.stale, true, 'failed feed marks stale while preserving cached values');
});

test('canonical normalization, per-effort scores, live pricing and new engineering/3D/gamedev focuses', () => {
  const { benchmarkFocus, costLabel, parseModelVariant, scorePopulation } = require('../lib/model-benchmarks.js');

  // OpenRouter, BenchLeader and PCBBench identifiers normalize to canonical family keys with effort preserved.
  assert.deepEqual(parseModelVariant('gpt-6-2-astra@max'), { family: 'gpt-6.2-astra', effort: 'max' });
  assert.deepEqual(parseModelVariant('anthropic/claude-opus-5.5', 'high'), { family: 'claude-opus-5-5', effort: 'high' });
  assert.equal(normalizeBenchmarkId('openai/gpt-6.2-sol'), 'gpt-6.2-sol');
  assert.equal(normalizeBenchmarkId('gpt-6-1-sol'), 'gpt-6.1-sol');

  // New professional focuses from the benchmark spec.
  assert.equal(benchmarkFocus('Model a parametric gear enclosure in build123d and export .3mf'), 'cad');
  assert.equal(benchmarkFocus('Route the ESP32 buck converter schematic in KiCad and run DRC'), 'pcb');
  assert.equal(benchmarkFocus('Build an interactive Three.js WebGPU shader scene'), '3d');
  assert.equal(benchmarkFocus('Implement a 2D physics engine tilemap in Godot'), 'gamedev');

  // Per-effort scores distinguish effort variants of the same family instead of collapsing them.
  const scored = scorePopulation([
    { family: 'gpt-6.2-astra', effort: 'max', metric: 'cad', value: 82.5 },
    { family: 'gpt-6.2-astra', effort: 'low', metric: 'cad', value: 42.6 },
    { family: 'claude-sonnet-5-5', effort: 'high', metric: 'cad', value: 16.5 },
  ]);
  scored['gpt-6.2-astra'].pricePerMtok = 16;
  scored['claude-sonnet-5-5'].pricePerMtok = 4;

  const astraMax = { id: 'gpt-6.2-astra-max', model: 'gpt-6.2-astra', agent: 'codex', effort: 'max' };
  const astraLow = { id: 'gpt-6.2-astra-low', model: 'gpt-6.2-astra', agent: 'codex', effort: 'low' };
  const astraHigh = { id: 'gpt-6.2-astra-high', model: 'gpt-6.2-astra', agent: 'codex', effort: 'high' };
  const sonnetHigh = { id: 'claude-sonnet-5-5-high', model: 'claude-sonnet-5-5', agent: 'claude', effort: 'high' };

  assert.equal(benchmarkFor(astraMax, scored).metrics.cad.v, 82.5);
  assert.equal(benchmarkFor(astraLow, scored).metrics.cad.v, 42.6);
  assert.equal(benchmarkFor(astraHigh, scored).metrics.cad.v, 82.5, 'unmeasured effort falls back to family best');

  // Live blended API pricing drives proportional cost labels (instead of static x5 for every flagship).
  assert.equal(costLabel(astraMax, scored), 'x12.8');
  assert.equal(costLabel(sonnetHigh, scored), 'x2.9');
  const cadTable = benchmarkTable([astraMax, astraLow, sonnetHigh], { overrides: scored, focus: 'cad', quotaPctFor: () => 80 });
  assert.match(cadTable.table, /gpt-6\.2-astra-max \| 82\.5% \| .* \| x12\.8 \| 80%/);
  assert.match(cadTable.table, /gpt-6\.2-astra-low \| 42\.6% \| .* \| x9 \| 80%/);
  assert.ok(categoryFitScore(astraMax, { focus: 'cad', overrides: scored }) > categoryFitScore(astraLow, { focus: 'cad', overrides: scored }) + 20);
});

test('two-tier feeds: BenchLeader, BenchCAD, EEBench, PCBBench (120/120 filter), Spline, Design Arena, weekly cadence and Arena fallback', async () => {
  const feeds = require('../lib/benchmark-feeds.js');
  const catalog = [
    { id: 'gpt-6.2-astra-max', model: 'gpt-6.2-astra', effort: 'max' },
    { id: 'gpt-6.2-astra-low', model: 'gpt-6.2-astra', effort: 'low' },
    { id: 'claude-opus-5-5-max', model: 'claude-opus-5-5', effort: 'max' },
    { id: 'gemini-4-neon-high', model: 'gemini-4-neon-high', effort: 'high' },
  ];
  const families = feeds.catalogFamilies(catalog);

  // BenchLeader JSON
  const bl = await feeds.fetchBenchLeader({
    families,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        rows: [
          { configuration_id: 'gpt-6-2-astra@max', model: 'GPT-6.2 Astra', effort: 'max', index: 68.5, reasoning: 73.3, coding: 73.4, agentic: 67.2, math: 70.9, knowledge: 74.1, price_blended_usd_per_mtok: 16, output_tokens_per_second: 42 },
          { configuration_id: 'gpt-6-2-astra@low', model: 'GPT-6.2 Astra', effort: 'low', index: 61.0, reasoning: 67.0, coding: 62.0, agentic: 59.0, math: 70.9, knowledge: 65.0, price_blended_usd_per_mtok: 16, output_tokens_per_second: 42 },
          { configuration_id: 'other-model@high', model: 'Other', effort: 'high', index: 50, coding: 50, price_blended_usd_per_mtok: 2, output_tokens_per_second: 100 },
        ],
      }),
    }),
  });
  assert.equal(bl['gpt-6.2-astra'].pricePerMtok, 16);
  assert.equal(bl['gpt-6.2-astra'].speed, 'medium');
  assert.equal(bl['gpt-6.2-astra'].efforts.max.bl_coding.v, 73.4);
  assert.equal(bl['gpt-6.2-astra'].efforts.low.bl_coding.v, 62);
  assert.equal(bl['other-model'], undefined);

  // BenchCAD 2.1 HTML SVG titles
  const cad = await feeds.fetchBenchCAD({
    families,
    fetchImpl: async () => ({
      ok: true,
      text: async () => '<svg><title>OpenAI internal model · setting 1 · $10 per case · score 0.900</title><title>GPT-6.2 Astra · max · $5.43 per case · score 0.825</title><title>GPT-6.2 Astra · low · $0.98 per case · score 0.426</title></svg>',
    }),
  });
  assert.equal(cad['gpt-6.2-astra'].efforts.max.cad.v, 82.5);
  assert.equal(cad['gpt-6.2-astra'].efforts.low.cad.v, 42.6);

  // EEBench static JS payload
  const ee = await feeds.fetchEEBench({
    families,
    fetchImpl: async () => ({
      ok: true,
      text: async () => 'window.EEBENCH_LEADERBOARD = {"models":[{"name":"Gemini 4 Neon","reasoning_effort":"high","score_pct":79.2},{"name":"Claude Opus 5.5","reasoning_effort":"max","score_pct":75.0}]};',
    }),
  });
  assert.equal(ee['gemini-4-neon'].efforts.high.ee.v, 79.2);
  assert.equal(ee['claude-opus-5-5'].efforts.max.ee.v, 75);

  // PCBBench HTML: keeps complete 120 / 120 runs and drops partial 118 / 120 runs
  const pcb = await feeds.fetchPCBBench({
    families,
    fetchImpl: async () => ({
      ok: true,
      text: async () => '<table><tr><td>Claude Opus 5.5 ↗ Anthropic · Public pass complete</td><td>120 / 120</td><td>Claude Code · max effort</td><td>89.2%</td></tr><tr><td>Gemini 4 Neon ↗ Google · Partial results</td><td>118 / 120</td><td>Antigravity CLI · high effort</td><td>70.3%</td></tr></table>',
    }),
  });
  assert.equal(pcb['claude-opus-5-5'].efforts.max.pcb.v, 89.2);
  assert.equal(pcb['gemini-4-neon'], undefined, 'partial PCBBench runs are excluded');

  // Spline Arena __NEXT_DATA__
  const spline = await feeds.fetchSplineArena({
    families,
    fetchImpl: async () => ({
      ok: true,
      text: async () => '<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"rankings":{"rows":[{"label":"Gemini 4 Neon","elo":1641},{"label":"Claude Opus 5.5","elo":1566}]}}}}</script>',
    }),
  });
  assert.equal(spline['gemini-4-neon'].metrics.spatial_3d.v, 1641);

  // Design Arena via llm.ing
  const design = await feeds.fetchDesignArena({
    families,
    fetchImpl: async () => ({
      ok: true,
      text: async () => '<table><tr><td>1</td><td><a href="/models/google/gemini-4-neon">Gemini 4 Neon</a></td><td class="num">1488</td></tr></table>',
    }),
  });
  assert.equal(design['gemini-4-neon'].metrics.design_3d.v, 1488);
  assert.equal(design['gemini-4-neon'].metrics.gamedev.v, 1488);

  // Arena fallback to llm.ing when HF datasets-server fails
  const arenaFallback = await feeds.fetchArena({
    families,
    delayMs: 0,
    fetchImpl: async (url) => {
      if (url.includes('huggingface.co')) return { ok: false, status: 503 };
      return {
        ok: true,
        json: async () => ({
          models: [{ id: 'google/gemini-4-neon', scores: { 'lmarena-text': { value: 1510 }, 'lmarena-webdev': { value: 1765 }, 'lmarena-vision': { value: 1490 } } }],
        }),
      };
    },
  });
  assert.equal(arenaFallback['gemini-4-neon'].metrics.webdev.v, 1765);
  assert.equal(arenaFallback['gemini-4-neon'].metrics.vision.v, 1490);

  // Weekly cadence skips fresh weekly feeds while refreshing daily feeds
  const hitUrls = [];
  const dayMs = 24 * 60 * 60 * 1000;
  const previous = {
    fetchedAt: 1000,
    families: [...families].sort(),
    sources: {
      benchcad: { at: 1000, stale: false, models: { 'gpt-6.2-astra': { metrics: { cad: { v: 82.5, s: 100 } } } } },
      eebench: { at: 1000, stale: false, models: {} },
      pcbbench: { at: 1000, stale: false, models: {} },
      spline: { at: 1000, stale: false, models: {} },
      designarena: { at: 1000, stale: false, models: {} },
    },
  };
  const refreshed = await feeds.refreshFeeds({
    models: catalog,
    previous,
    now: 1000 + 2 * dayMs, // 2 days later: daily feeds due, weekly feeds still fresh
    delayMs: 0,
    fetchImpl: async (url) => {
      hitUrls.push(url);
      return { ok: false, status: 503 };
    },
  });
  assert.equal(hitUrls.some((u) => u.includes('benchcad.com') || u.includes('eebench.org') || u.includes('pcbbench.org') || u.includes('spline.design')), false, 'fresh weekly feeds are not refetched after 2 days');
  assert.equal(refreshed.sources.benchcad.stale, false);
  assert.equal(refreshed.sources.benchcad.models['gpt-6.2-astra'].metrics.cad.v, 82.5);
  assert.equal(refreshed.sources.benchleader.stale, true);
});

test('a speed label alone gives no fit score, so an unmeasured model never leads', () => {
  const overrides = { 'mystery-model': { speed: 'fast' } };
  for (const focus of ['writing', 'backend', 'general']) assert.equal(categoryFitScore({ id: 'mystery-model' }, { focus, overrides }), null);
  assert.ok(categoryFitScore({ id: 'claude-opus-5-5-high' }, { focus: 'backend' }) > 0);
});
