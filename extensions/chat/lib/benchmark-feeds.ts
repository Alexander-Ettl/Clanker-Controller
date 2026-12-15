'use strict';

// Free third-party benchmark feeds for the Auto router, filtered to the user's own model families.
//
// Two-tier cadence (per-feed failure isolation with `stale: true` fallback to last known good values):
//   Daily (24h):
//     BenchLeader                  (CC-BY-4.0, no key)  https://www.benchleader.com/data/leaderboard.json
//     Epoch AI Benchmarking Hub    (CC-BY, no key)      https://epoch.ai/data/benchmark_data.zip
//     LMArena leaderboard dataset  (CC-BY-4.0, no key)  https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset
//     Artificial Analysis API      (optional free key)  https://artificialanalysis.ai/data-api
//   Weekly (7d) engineering, 3D & Design Arena boards:
//     BenchCAD 2.1                 (parametric CAD)     https://www.benchcad.com
//     EEBench (atopile)            (SPICE circuits)     https://eebench.org/src/leaderboard-data.js
//     PCBBench                     (KiCad 120/120)      https://pcbbench.org/
//     Spline Arena                 (3D scenes)          https://spline.design/arena
//     Design Arena via llm.ing     (3D/Game/UI/DataViz) https://llm.ing/benchmarks/design-arena-*
//
// Every feed yields `{ [family]: { metrics: { key: { v, s } }, efforts?: { [effort]: { key: { v, s } } }, pricePerMtok?, speed? } }`:
// `v` is the published value, `s` a 0..100 score where 0 is the median of the fetched population and 100 its leader.
// Families the user has no model for are dropped.

const zlib = require('node:zlib');
const {
  FEED_MAX_AGE_MS,
  WEEKLY_FEED_MAX_AGE_MS,
  fetchArtificialAnalysis,
  normalizeBenchmarkId,
  parseModelVariant,
  scorePopulation,
} = require('./model-benchmarks.ts');

const BENCHLEADER_URL = 'https://www.benchleader.com/data/leaderboard.json';
const ARENA_ROWS_URL = 'https://datasets-server.huggingface.co/filter';
const ARENA_DATASET = 'lmarena-ai/leaderboard-dataset';
const EPOCH_ZIP_URL = 'https://epoch.ai/data/benchmark_data.zip';
const BENCHCAD_URL = 'https://www.benchcad.com';
const EEBENCH_URL = 'https://eebench.org/src/leaderboard-data.js';
const PCBBENCH_URL = 'https://pcbbench.org/';
const SPLINE_URL = 'https://spline.design/arena';
const LLMING_ARENA_URL = 'https://llm.ing/api/v1/leaderboard.json';
const LLMING_DESIGN_BASE = 'https://llm.ing/benchmarks/';

const ARENA_MAX_RANK = 150;
const ARENA_LANGUAGES = Object.freeze({ de: 'german', fr: 'french', es: 'spanish', ja: 'japanese', ko: 'korean', zh: 'chinese', ru: 'russian', pl: 'polish', en: 'english' });

// Arena config -> { category: metric key }. `language` is filled in from the editor's display language.
const ARENA_METRICS = Object.freeze({
  text: {
    overall: 'arena_overall', coding: 'arena_coding', math: 'arena_math', creative_writing: 'writing',
    instruction_following: 'instructions', hard_prompts: 'hard_prompts', expert: 'expert', multi_turn: 'multi_turn',
    longer_query: 'long_query', industry_legal_and_government: 'arena_legal',
    industry_medicine_and_healthcare: 'arena_medical',
    industry_business_and_management_and_financial_operations: 'arena_business',
    industry_life_and_physical_and_social_science: 'arena_science',
  },
  webdev: { overall: 'webdev', image_to_webdev: 'screenshot_to_ui' },
  vision: { overall: 'vision' },
  search: { overall: 'search' },
  document: { overall: 'documents' },
});

// Epoch CSV -> metric key. Only files that track current frontier releases.
const EPOCH_METRICS = Object.freeze({
  'gpqa_diamond.csv': 'science',
  'frontiermath_tiers_1_3_v2.csv': 'math',
  'simpleqa_verified.csv': 'factuality',
  'cursorbench_external.csv': 'cursorbench',
  'arc_agi_2_external.csv': 'arc_agi_2',
  'frontierswe_external.csv': 'frontierswe',
  'frontiercode_external.csv': 'frontiercode',
  'scicode_external.csv': 'scicode',
  'apex_agents_external.csv': 'apex_agents',
});

// BenchLeader row field -> metric key.
const BENCHLEADER_METRICS = Object.freeze({
  index: 'bl_index',
  reasoning: 'bl_reasoning',
  coding: 'bl_coding',
  agentic: 'bl_agentic',
  math: 'bl_math',
  knowledge: 'bl_knowledge',
});

// llm.ing Design Arena category slug -> metric key.
const DESIGN_ARENA_SLUGS = Object.freeze({
  'design-arena-3d': 'design_3d',
  'design-arena-gamedev': 'gamedev',
  'design-arena-uicomponent': 'design_ui',
  'design-arena-dataviz': 'dataviz',
});

const FEED_CADENCE = Object.freeze({
  benchleader: FEED_MAX_AGE_MS,
  epoch: FEED_MAX_AGE_MS,
  arena: FEED_MAX_AGE_MS,
  aa: FEED_MAX_AGE_MS,
  benchcad: WEEKLY_FEED_MAX_AGE_MS,
  eebench: WEEKLY_FEED_MAX_AGE_MS,
  pcbbench: WEEKLY_FEED_MAX_AGE_MS,
  spline: WEEKLY_FEED_MAX_AGE_MS,
  designarena: WEEKLY_FEED_MAX_AGE_MS,
});

const FEED_ORDER = Object.freeze([
  'benchcad', 'eebench', 'pcbbench', 'spline', 'designarena',
  'epoch', 'arena', 'benchleader', 'aa',
]);

const ORGS = Object.freeze({ gemini: 'google', claude: 'anthropic', gpt: 'openai' });

/** Benchmark family keys for the models in the user's catalog. */
function catalogFamilies(models) {
  const out = new Set();
  for (const m of models || []) {
    for (const raw of [m?.model, m?.id, m?.label]) {
      const id = raw ? normalizeBenchmarkId(raw) : '';
      if (id) out.add(id);
    }
  }
  return out;
}

/** Arena names look like `Claude Opus 5.5 (High)` or `GPT-5.5`; Epoch uses `claude-opus-5-5_max`. */
const familyOf = (name) => parseModelVariant(name).family;

const keepFamilies = (models, families) => (families?.size
  ? Object.fromEntries(Object.entries(models).filter(([id]) => families.has(id)))
  : models);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const speedTierFromTps = (tps) => (Number.isFinite(tps) && tps > 0 ? (tps >= 85 ? 'fast' : tps >= 40 ? 'medium' : 'slow') : null);

/** GET JSON, retrying transient 5xx/429/timeouts (notably Hugging Face datasets-server). */
async function getJson(fetchImpl, url, { attempts = 3, timeout = 30000, delayMs = 2500 } = {}) {
  let error;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt) await wait(delayMs * attempt);
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeout) });
      if (response.ok) return await response.json();
      error = new Error(`HTTP ${response.status}`);
      if (response.status < 500 && response.status !== 429) break;
    } catch (e) { error = e; }
  }
  throw error;
}

async function getText(fetchImpl, url, { timeout = 20000 } = {}) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return typeof response.text === 'function' ? await response.text() : JSON.stringify(await response.json());
}

/** BenchLeader: top 100 configurations (per reasoning effort), aggregated from 300+ benchmarks, plus live API pricing & speed. */
async function fetchBenchLeader({ families, fetchImpl = globalThis.fetch, delayMs }: Record<string, any> = {}) {
  const payload = await getJson(fetchImpl, BENCHLEADER_URL, { attempts: 2, timeout: 20000, delayMs: delayMs ?? 1000 });
  const rows = Array.isArray(payload?.rows) ? payload.rows : [];
  if (!rows.length) throw new Error('BenchLeader returned no rows');
  const entries = [];
  const meta = {};
  for (const row of rows) {
    const { family, effort } = parseModelVariant(row?.configuration_id || row?.model || '', row?.effort || '');
    if (!family) continue;
    for (const [field, metric] of Object.entries(BENCHLEADER_METRICS)) {
      const value = Number(row?.[field]);
      if (row?.[field] != null && Number.isFinite(value)) entries.push({ family, effort, metric, value });
    }
    const price = Number(row?.price_blended_usd_per_mtok);
    const speed = speedTierFromTps(Number(row?.output_tokens_per_second));
    if (!meta[family]) meta[family] = {};
    if (Number.isFinite(price) && price > 0 && meta[family].pricePerMtok == null) meta[family].pricePerMtok = price;
    if (speed && !meta[family].speed) meta[family].speed = speed;
  }
  const scored = scorePopulation(entries);
  for (const [family, info] of Object.entries(meta)) {
    if (scored[family]) Object.assign(scored[family], info);
  }
  return keepFamilies(scored, families);
}

/** LMArena: only the categories Clanker scores, the top ranks, and the organisations the user has models from. */
async function fetchArena({ families, language = '', fetchImpl = globalThis.fetch, delayMs }: Record<string, any> = {}) {
  const lang = ARENA_LANGUAGES[String(language).slice(0, 2).toLowerCase()];
  const configs = { ...ARENA_METRICS, text: { ...ARENA_METRICS.text, [lang && lang !== 'english' ? lang : 'non_english']: 'language' } };
  const orgs = [...new Set([...(families || [])].map((f) => ORGS[f.split('-')[0]]).filter(Boolean))];
  const or = (field, values) => `(${values.map((v) => `"${field}"='${v}'`).join(' OR ')})`;
  const entries = [];
  const failures = [];
  // Fetch configs in parallel; one arena failing (the row API is flaky) must not discard the others.
  await Promise.all(Object.entries(configs).map(async ([config, categories]) => {
    const where = [`"rank" <= ${ARENA_MAX_RANK}`, or('category', Object.keys(categories)), ...(orgs.length ? [or('organization', orgs)] : [])].join(' AND ');
    try {
      const rows = [];
      for (let offset = 0, total = Infinity, page = 0; offset < total && page < 30; offset += 100, page++) {
        const url = `${ARENA_ROWS_URL}?dataset=${encodeURIComponent(ARENA_DATASET)}&config=${config}&split=latest&where=${encodeURIComponent(where)}&offset=${offset}&length=100`;
        const payload = await getJson(fetchImpl, url, { timeout: 15000, delayMs });
        total = Number(payload?.num_rows_total) || 0;
        rows.push(...(payload?.rows || []).map((r) => r?.row));
      }
      for (const row of rows) {
        const metric = categories[row?.category];
        if (!metric) continue;
        const { family, effort } = parseModelVariant(row.model_name);
        entries.push({ family, effort, metric, value: Number(row.rating) });
      }
    } catch (error) {
      failures.push(`${config}: ${error?.message || error}`);
    }
  }));
  if (!entries.length && failures.length) {
    // Hugging Face datasets-server can stall or 5xx; fall back to llm.ing's CC-BY-4.0 LMArena mirror for core arenas.
    try {
      const mirror = await getJson(fetchImpl, LLMING_ARENA_URL, { attempts: 1, timeout: 15000 });
      const map = { 'lmarena-text': 'arena_overall', 'lmarena-webdev': 'webdev', 'lmarena-vision': 'vision' };
      for (const item of mirror?.models || []) {
        const { family, effort } = parseModelVariant(item?.id || item?.name || '');
        if (!family) continue;
        for (const [slug, metric] of Object.entries(map)) {
          const val = Number(item?.scores?.[slug]?.value);
          if (Number.isFinite(val)) entries.push({ family, effort, metric, value: val });
        }
      }
    } catch { /* rethrow original HF failures below */ }
  }
  if (!entries.length && failures.length) throw new Error(failures.join('; '));
  return keepFamilies(scorePopulation(entries), families);
}

/** Minimal ZIP reader (stored + deflate) so the Epoch archive needs no dependency. */
function unzipEntries(buffer, wanted) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip archive');
  const count = buffer.readUInt16LE(eocd + 10);
  let p = buffer.readUInt32LE(eocd + 16);
  const out = {};
  for (let n = 0; n < count && buffer.readUInt32LE(p) === 0x02014b50; n++) {
    const method = buffer.readUInt16LE(p + 10);
    const size = buffer.readUInt32LE(p + 20);
    const nameLen = buffer.readUInt16LE(p + 28);
    const local = buffer.readUInt32LE(p + 42);
    const name = buffer.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + buffer.readUInt16LE(p + 30) + buffer.readUInt16LE(p + 32);
    if (!wanted.has(name)) continue;
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const data = buffer.subarray(start, start + size);
    out[name] = (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
  }
  return out;
}

/** RFC 4180 CSV -> array of objects keyed by header. */
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [header = [], ...body] = rows;
  return body.filter((r) => r.length > 1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

async function fetchEpoch({ families, fetchImpl = globalThis.fetch }: Record<string, any> = {}) {
  const response = await fetchImpl(EPOCH_ZIP_URL, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`Epoch AI HTTP ${response.status}`);
  const files = unzipEntries(Buffer.from(await response.arrayBuffer()), new Set(Object.keys(EPOCH_METRICS)));
  const entries = [];
  for (const [file, metric] of Object.entries(EPOCH_METRICS)) {
    for (const row of parseCsv(files[file] || '')) {
      const rawStr = row.mean_score || row.Score || row['Accuracy mean'] || row['Main score'] || row['Pass@1 score'];
      const raw = Number(rawStr);
      if (rawStr === '' || rawStr == null || !Number.isFinite(raw)) continue;
      const { family, effort } = parseModelVariant(row['Model version'], row['Reasoning effort'] || row['Reasoning level'] || '');
      entries.push({ family, effort, metric, value: raw <= 1 ? raw * 100 : raw });
    }
  }
  return keepFamilies(scorePopulation(entries), families);
}

/** BenchCAD 2.1: parses per-effort parametric CAD scores from the published SVG benchmark points. */
async function fetchBenchCAD({ families, fetchImpl = globalThis.fetch }: Record<string, any> = {}) {
  const html = await getText(fetchImpl, BENCHCAD_URL);
  const entries = [];
  for (const m of html.matchAll(/<title>([^<·]+?)\s*·\s*([^<·]+?)\s*·[^<]*?score\s+([0-9.]+)/gi)) {
    const rawModel = m[1].trim();
    if (/internal model|baseline|control/i.test(rawModel)) continue;
    const score = Number(m[3]);
    if (!Number.isFinite(score)) continue;
    const { family, effort } = parseModelVariant(rawModel, m[2].trim());
    entries.push({ family, effort, metric: 'cad', value: score <= 1 ? score * 100 : score });
  }
  if (!entries.length) throw new Error('BenchCAD returned no parseable scores');
  return keepFamilies(scorePopulation(entries), families);
}

/** EEBench (atopile): parses SPICE-verified electrical engineering scores from the static leaderboard JS payload. */
async function fetchEEBench({ families, fetchImpl = globalThis.fetch }: Record<string, any> = {}) {
  const text = await getText(fetchImpl, EEBENCH_URL);
  const start = text.indexOf('{');
  if (start < 0) throw new Error('EEBench payload missing JSON');
  const payload = JSON.parse(text.slice(start).replace(/;\s*$/, ''));
  const models = Array.isArray(payload?.models) ? payload.models : [];
  const entries = [];
  for (const item of models) {
    const score = Number(item?.score_pct);
    if (!Number.isFinite(score)) continue;
    const { family, effort } = parseModelVariant(item?.name || item?.model || '', item?.reasoning_effort || '');
    entries.push({ family, effort, metric: 'ee', value: score });
  }
  if (!entries.length) throw new Error('EEBench returned no parseable scores');
  return keepFamilies(scorePopulation(entries), families);
}

/** PCBBench: parses KiCad PCB design pass rates, keeping only complete runs (e.g. 120 / 120) per spec. */
async function fetchPCBBench({ families, fetchImpl = globalThis.fetch }: Record<string, any> = {}) {
  const html = await getText(fetchImpl, PCBBENCH_URL);
  const entries = [];
  for (const m of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const text = m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (/partial results|access blocked|needs attention/i.test(text)) continue;
    const comp = /(\d+)\s*\/\s*(\d+)/.exec(text);
    if (!comp || Number(comp[1]) < 100 || comp[1] !== comp[2]) continue;
    const rate = /(\d+(?:\.\d+)?)%/.exec(text);
    if (!rate) continue;
    const rawModel = text.split('↗')[0].trim();
    if (!rawModel) continue;
    const effMatch = /\b(none|minimal|low|medium|high|xhigh|max|ultra)\s+effort\b/i.exec(text);
    const { family, effort } = parseModelVariant(rawModel, effMatch?.[1] || '');
    entries.push({ family, effort, metric: 'pcb', value: Number(rate[1]) });
  }
  if (!entries.length) throw new Error('PCBBench returned no complete runs');
  return keepFamilies(scorePopulation(entries), families);
}

/** Spline Arena: parses 3D scene building Elo ratings from Next.js `__NEXT_DATA__`. */
async function fetchSplineArena({ families, fetchImpl = globalThis.fetch }: Record<string, any> = {}) {
  const html = await getText(fetchImpl, SPLINE_URL);
  const match = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!match) throw new Error('Spline Arena missing __NEXT_DATA__');
  const payload = JSON.parse(match[1]);
  const rows = payload?.props?.pageProps?.rankings?.rows;
  if (!Array.isArray(rows) || !rows.length) throw new Error('Spline Arena returned no rankings');
  const entries = [];
  for (const row of rows) {
    const elo = Number(row?.elo);
    if (!Number.isFinite(elo)) continue;
    const { family, effort } = parseModelVariant(row?.label || row?.model || '');
    entries.push({ family, effort, metric: 'spatial_3d', value: elo });
  }
  if (!entries.length) throw new Error('Spline Arena returned no parseable scores');
  return keepFamilies(scorePopulation(entries), families);
}

/** Design Arena categories mirrored cleanly by llm.ing (3D, GameDev, UI Component, DataViz). */
async function fetchDesignArena({ families, fetchImpl = globalThis.fetch }: Record<string, any> = {}) {
  const entries = [];
  const failures = [];
  await Promise.all(Object.entries(DESIGN_ARENA_SLUGS).map(async ([slug, metric]) => {
    try {
      const html = await getText(fetchImpl, `${LLMING_DESIGN_BASE}${slug}`);
      for (const m of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const rowHtml = m[1];
        const href = /href="\/models\/([^"]+)"/i.exec(rowHtml);
        if (!href) continue;
        const cells = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
        const score = Number(cells[2]);
        if (!Number.isFinite(score)) continue;
        const { family, effort } = parseModelVariant(href[1]);
        entries.push({ family, effort, metric, value: score });
      }
    } catch (error) {
      failures.push(`${slug}: ${error?.message || error}`);
    }
  }));
  if (!entries.length) throw new Error(failures.join('; ') || 'Design Arena returned no parseable scores');
  return keepFamilies(scorePopulation(entries), families);
}

async function fetchAA({ apiKey, families, fetchImpl = globalThis.fetch }: Record<string, any> = {}) {
  if (!apiKey) return null;
  return keepFamilies(await fetchArtificialAnalysis(apiKey, fetchImpl) || {}, families);
}

/** Merges source maps into one override map: later sources win per field, metrics and per-effort metrics are unioned. */
function mergeFeeds(...maps) {
  const out = {};
  for (const map of maps) {
    for (const [id, row] of Object.entries<any>(map || {})) {
      const prev = out[id] || {};
      const efforts = {};
      for (const src of [prev.efforts, row?.efforts]) {
        for (const [effort, metrics] of Object.entries<any>(src || {})) {
          efforts[effort] = { ...(efforts[effort] || {}), ...(metrics || {}) };
        }
      }
      out[id] = {
        ...prev,
        ...row,
        metrics: { ...(prev.metrics || {}), ...(row?.metrics || {}) },
        ...(Object.keys(efforts).length ? { efforts } : {}),
      };
    }
  }
  return out;
}

/**
 * Refreshes feeds according to their cadence (daily vs weekly). A failing feed keeps its previous data
 * (`previous.sources[name]`) and marks `stale: true`. Fresh weekly feeds reuse cached values without network calls.
 * Returns the new cache object `{ fetchedAt, families, sources }`.
 */
async function refreshFeeds({ models, language, aaKey, previous = null, fetchImpl = globalThis.fetch, now = Date.now(), force = false, delayMs }: Record<string, any> = {}) {
  const families = catalogFamilies(models);
  const prevFamilies = new Set(previous?.families || []);
  const newFamily = [...families].some((f) => !prevFamilies.has(f));
  const jobs = {
    benchleader: () => fetchBenchLeader({ families, fetchImpl, delayMs }),
    arena: () => fetchArena({ families, language, fetchImpl, delayMs }),
    epoch: () => fetchEpoch({ families, fetchImpl }),
    aa: () => fetchAA({ apiKey: aaKey, families, fetchImpl }),
    benchcad: () => fetchBenchCAD({ families, fetchImpl }),
    eebench: () => fetchEEBench({ families, fetchImpl }),
    pcbbench: () => fetchPCBBench({ families, fetchImpl }),
    spline: () => fetchSplineArena({ families, fetchImpl }),
    designarena: () => fetchDesignArena({ families, fetchImpl }),
  };
  const sources = {};
  await Promise.all(Object.entries(jobs).map(async ([name, job]) => {
    const prev = previous?.sources?.[name];
    const maxAge = FEED_CADENCE[name] || FEED_MAX_AGE_MS;
    if (!force && !newFamily && prev?.at && !prev.error && now - prev.at < maxAge) {
      sources[name] = { ...prev, stale: false, models: keepFamilies(prev.models || {}, families) };
      return;
    }
    try {
      const data = await job();
      // Keep previous values for anything this run missed (e.g. one flaky arena), but only for current families.
      sources[name] = data ? { at: now, stale: false, models: mergeFeeds(keepFamilies(prev?.models || {}, families), data) } : null;
    } catch (error) {
      sources[name] = { ...(prev || {}), stale: true, error: String(error?.message || error).slice(0, 200), failedAt: now };
    }
  }));
  return { fetchedAt: now, families: [...families].sort(), sources };
}

/** Combined override map from a cache object. */
const feedModels = (cache) => mergeFeeds(...FEED_ORDER.map((k) => cache?.sources?.[k]?.models));

module.exports = {
  ARENA_METRICS,
  BENCHCAD_URL,
  BENCHLEADER_METRICS,
  BENCHLEADER_URL,
  DESIGN_ARENA_SLUGS,
  EEBENCH_URL,
  EPOCH_METRICS,
  EPOCH_ZIP_URL,
  FEED_CADENCE,
  FEED_ORDER,
  PCBBENCH_URL,
  SPLINE_URL,
  catalogFamilies,
  familyOf,
  feedModels,
  fetchArena,
  fetchBenchCAD,
  fetchBenchLeader,
  fetchDesignArena,
  fetchEEBench,
  fetchEpoch,
  fetchPCBBench,
  fetchSplineArena,
  mergeFeeds,
  parseCsv,
  refreshFeeds,
  unzipEntries,
};
