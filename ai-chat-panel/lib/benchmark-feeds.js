'use strict';

// Free third-party benchmark feeds for the Auto router, cached daily and filtered to the user's own model families.
//
//   LMArena leaderboard dataset (CC-BY-4.0, no key)  https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset
//   Epoch AI Benchmarking Hub   (CC-BY, no key)      https://epoch.ai/benchmarks/use-this-data
//   Artificial Analysis free tier (free key, internal use with attribution)  https://artificialanalysis.ai/data-api
//
// Every feed yields `{ [family]: { metrics: { key: { v, s } } } }`: `v` is the published value, `s` a 0..100 score
// where 0 is the median of the fetched population and 100 its leader. Families the user has no model for are dropped.

const zlib = require('node:zlib');
const { fetchArtificialAnalysis, normalizeBenchmarkId, scorePopulation } = require('./model-benchmarks');

const ARENA_ROWS_URL = 'https://datasets-server.huggingface.co/filter';
const ARENA_DATASET = 'lmarena-ai/leaderboard-dataset';
const EPOCH_ZIP_URL = 'https://epoch.ai/data/benchmark_data.zip';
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
});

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
const familyOf = (name) => normalizeBenchmarkId(String(name || '').replace(/\s*\(.*$/, '').replace(/_.*$/, ''));

const keepFamilies = (models, families) => (families?.size
  ? Object.fromEntries(Object.entries(models).filter(([id]) => families.has(id)))
  : models);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** GET JSON, retrying the Hugging Face datasets-server's frequent transient 5xx/timeouts. */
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

/** LMArena: only the categories Clanker scores, the top ranks, and the organisations the user has models from. */
async function fetchArena({ families, language = '', fetchImpl = globalThis.fetch, delayMs } = {}) {
  const lang = ARENA_LANGUAGES[String(language).slice(0, 2).toLowerCase()];
  const configs = { ...ARENA_METRICS, text: { ...ARENA_METRICS.text, [lang && lang !== 'english' ? lang : 'non_english']: 'language' } };
  const orgs = [...new Set([...(families || [])].map((f) => ORGS[f.split('-')[0]]).filter(Boolean))];
  const or = (field, values) => `(${values.map((v) => `"${field}"='${v}'`).join(' OR ')})`;
  const entries = [];
  const failures = [];
  // One arena failing (the row API is flaky) must not discard the others.
  for (const [config, categories] of Object.entries(configs)) {
    const where = [`"rank" <= ${ARENA_MAX_RANK}`, or('category', Object.keys(categories)), ...(orgs.length ? [or('organization', orgs)] : [])].join(' AND ');
    try {
      const rows = [];
      for (let offset = 0, total = Infinity, page = 0; offset < total && page < 30; offset += 100, page++) {
        const url = `${ARENA_ROWS_URL}?dataset=${encodeURIComponent(ARENA_DATASET)}&config=${config}&split=latest&where=${encodeURIComponent(where)}&offset=${offset}&length=100`;
        const payload = await getJson(fetchImpl, url, { delayMs });
        total = Number(payload?.num_rows_total) || 0;
        rows.push(...(payload?.rows || []).map((r) => r?.row));
      }
      for (const row of rows) {
        const metric = categories[row?.category];
        if (metric) entries.push({ family: familyOf(row.model_name), metric, value: Number(row.rating) });
      }
    } catch (error) {
      failures.push(`${config}: ${error?.message || error}`);
    }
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

async function fetchEpoch({ families, fetchImpl = globalThis.fetch } = {}) {
  const response = await fetchImpl(EPOCH_ZIP_URL, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`Epoch AI HTTP ${response.status}`);
  const files = unzipEntries(Buffer.from(await response.arrayBuffer()), new Set(Object.keys(EPOCH_METRICS)));
  const entries = [];
  for (const [file, metric] of Object.entries(EPOCH_METRICS)) {
    for (const row of parseCsv(files[file] || '')) {
      const raw = Number(row.mean_score || row.Score || row['Accuracy mean']);
      if (Number.isFinite(raw)) entries.push({ family: familyOf(row['Model version']), metric, value: raw <= 1 ? raw * 100 : raw });
    }
  }
  return keepFamilies(scorePopulation(entries), families);
}

async function fetchAA({ apiKey, families, fetchImpl = globalThis.fetch } = {}) {
  if (!apiKey) return null;
  return keepFamilies(await fetchArtificialAnalysis(apiKey, fetchImpl) || {}, families);
}

/** Merges source maps into one override map: later sources win per field, metrics are unioned. */
function mergeFeeds(...maps) {
  const out = {};
  for (const map of maps) {
    for (const [id, row] of Object.entries(map || {})) {
      const prev = out[id] || {};
      out[id] = { ...prev, ...row, metrics: { ...(prev.metrics || {}), ...(row?.metrics || {}) } };
    }
  }
  return out;
}

/**
 * Refreshes every feed independently. A failing feed keeps its previous data (`previous.sources[name]`).
 * Returns the new cache object `{ fetchedAt, families, sources: { arena, epoch, aa } }`.
 */
async function refreshFeeds({ models, language, aaKey, previous = null, fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const families = catalogFamilies(models);
  const jobs = {
    arena: () => fetchArena({ families, language, fetchImpl }),
    epoch: () => fetchEpoch({ families, fetchImpl }),
    aa: () => fetchAA({ apiKey: aaKey, families, fetchImpl }),
  };
  const sources = {};
  await Promise.all(Object.entries(jobs).map(async ([name, job]) => {
    try {
      const data = await job();
      // Keep yesterday's values for anything this run missed (e.g. one flaky arena), but only for current families.
      sources[name] = data ? { at: now, models: mergeFeeds(keepFamilies(previous?.sources?.[name]?.models || {}, families), data) } : null;
    } catch (error) {
      sources[name] = { ...(previous?.sources?.[name] || {}), error: String(error?.message || error).slice(0, 200), failedAt: now };
    }
  }));
  return { fetchedAt: now, families: [...families].sort(), sources };
}

/** Combined override map from a cache object. */
const feedModels = (cache) => mergeFeeds(...['epoch', 'arena', 'aa'].map((k) => cache?.sources?.[k]?.models));

module.exports = {
  ARENA_METRICS,
  EPOCH_METRICS,
  EPOCH_ZIP_URL,
  catalogFamilies,
  familyOf,
  feedModels,
  fetchArena,
  fetchEpoch,
  mergeFeeds,
  parseCsv,
  refreshFeeds,
  unzipEntries,
};
