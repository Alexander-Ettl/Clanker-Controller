'use strict';

// Aggregates historical token consumption (input, output, cache read/write) and equivalent pay-per-token API cost
// across stored chats — broken down by provider, model, project, time bucket, and work-context component.

const path = require('node:path');
const {
  VERIFIED,
  CLI_FIGURE_FACTOR,
  normalizeModel,
  priceFor,
  turnCost,
  agyRiser,
} = require('./api-cost.ts');
const categoryManifest = require('./work-context-categories.json');

const PER_MILLION = 1e6;
const DAY_MS = 24 * 60 * 60 * 1000;
const USAGE_KEYS = ['fresh', 'cachedInput', 'cacheWrite', 'output'];

const PROVIDER_LABELS = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Antigravity',
  copilot: 'Copilot',
  grok: 'Grok',
};

const CATEGORY_LABELS = new Map(
  (categoryManifest.categories || []).map((c) => [c.id, c.label]),
);

const num = (x) => (Number.isFinite(x) && x > 0 ? x : 0);

function niceModelLabel(raw, provider) {
  const s = String(raw || '').trim();
  if (!s) return PROVIDER_LABELS[provider] || provider || 'Unknown';
  return s
    .replace(/^gemini:/i, '')
    .replace(/(\d)-(\d)/g, '$1.$2')
    .replace(/^claude-/i, 'Claude ')
    .replace(/^gpt-/i, 'GPT ')
    .replace(/^gemini-/i, 'Gemini ')
    .replace(/[-_]+/g, ' ')
    .replace(/\b([a-z])/g, (ch) => ch.toUpperCase())
    .replace(/\bGpt\b/g, 'GPT');
}

function resolveComponent(chat) {
  const cat = typeof chat?.workContext === 'string'
    ? chat.workContext
    : (chat?.workContext?.category || chat?.workContext?.id || '');
  const id = CATEGORY_LABELS.has(cat) ? cat : 'general';
  return { id, label: CATEGORY_LABELS.get(id) || 'General' };
}

function buildProjectNameMap(projects) {
  const map = new Map();
  if (!Array.isArray(projects)) return map;
  for (const p of projects) {
    if (!p?.id) continue;
    const label = String(p.name || '').trim() || (p.root ? path.basename(String(p.root)) : '') || String(p.id);
    map.set(String(p.id), { id: String(p.id), label, root: p.root || '' });
  }
  return map;
}

function resolveProject(chat, projectMap) {
  const rawId = String(chat?.projectId || '').trim();
  if (rawId && projectMap?.has(rawId)) {
    const info = projectMap.get(rawId);
    return { id: info.id, label: info.label };
  }
  const explicit = String(chat?.projectName || '').trim();
  const rootBase = chat?.workspaceDir ? path.basename(String(chat.workspaceDir)) : '';
  if (rawId) {
    return { id: rawId, label: explicit || rootBase || rawId };
  }
  if (explicit || rootBase) {
    const label = explicit || rootBase;
    return { id: `ws:${label.toLowerCase()}`, label };
  }
  return { id: 'unassigned', label: 'Unassigned' };
}

/** Splits either a structured usage object or a legacy scalar token count into { input, output, cacheRead, cacheWrite, estimated }. */
function extractTokens(usage, scalarTokens) {
  if (usage && typeof usage === 'object' && ('fresh' in usage || 'cachedInput' in usage || 'cacheWrite' in usage || 'output' in usage)) {
    let input = num(usage.fresh);
    const cacheRead = num(usage.cachedInput);
    const cacheWrite = num(usage.cacheWrite);
    const output = num(usage.output);
    // Replies saved before `fresh` was stored separately still carry scalar `tokens` (fresh input + output).
    if (input === 0 && num(scalarTokens) > output) {
      input = Math.max(0, num(scalarTokens) - output);
    }
    return { input, output, cacheRead, cacheWrite, estimated: false };
  }
  const total = typeof usage === 'number'
    ? num(usage)
    : num(usage?.tokens ?? usage?.total ?? usage?.totalTokens ?? scalarTokens);
  if (!(total > 0)) return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, estimated: false };
  // Matches api-cost.js documented telemetry split for legacy scalar-only turns (95% cache, 4% fresh input, 1% output).
  const cacheRead = Math.round(total * 0.95);
  const input = Math.round(total * 0.04);
  const output = Math.max(0, total - cacheRead - input);
  return { input, output, cacheRead, cacheWrite: 0, estimated: true };
}

/** Estimates USD saved by prompt caching (cachedInput at discounted rate vs. full input rate). */
function computeCacheSavings(price, cacheRead) {
  if (!price || !(cacheRead > 0)) return 0;
  const fullRate = num(price.input);
  const cachedRate = Number.isFinite(price.cachedInput) ? price.cachedInput : fullRate;
  if (fullRate <= cachedRate) return 0;
  return (cacheRead * (fullRate - cachedRate)) / PER_MILLION;
}

const OVERHEAD_SOURCES = [
  { id: 'mcpCore', label: 'Clanker MCP tools (core)', kind: 'mcp' },
  { id: 'generativeUi', label: 'Generative UI & visual cue', kind: 'text' },
  { id: 'mcpReact', label: 'Emoji reactions (MCP tool)', kind: 'mcp' },
  { id: 'previewHint', label: '2D/3D Preview CLI hint', kind: 'text' },
  { id: 'settingsHint', label: 'Settings self-edit hint', kind: 'text' },
  { id: 'systemPrompt', label: 'Shared system prompt', kind: 'text' },
  { id: 'reactions', label: 'Emoji reactions context', kind: 'text' },
];

/** Computes exact cache-aware USD cost for one turn's recorded clankerOverhead payload. */
function extractTurnOverhead(raw, price, tok) {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw.bySource && typeof raw.bySource === 'object' ? raw.bySource : {};
  const bySource: Record<string, number> = {
    systemPrompt: num(src.systemPrompt),
    generativeUi: num(src.generativeUi),
    settingsHint: num(src.settingsHint),
    previewHint: num(src.previewHint),
    reactions: num(src.reactions),
    mcpCore: num(src.mcpCore),
    mcpReact: num(src.mcpReact),
  };
  const srcTextSum = bySource.systemPrompt + bySource.generativeUi + bySource.settingsHint + bySource.previewHint + bySource.reactions;
  const srcMcpSum = bySource.mcpCore + bySource.mcpReact;
  const textTokens = num(raw.textTokens) || srcTextSum;
  const mcpTokens = num(raw.mcpTokens) || srcMcpSum;
  const totalTokens = textTokens + mcpTokens;
  const fresh = raw.fresh === true;
  const mcpCached = !fresh && tok.cacheRead > 0 && mcpTokens > 0;
  const inputRate = price ? num(price.input) : 0;
  const cachedRate = price ? (Number.isFinite(price.cachedInput) ? num(price.cachedInput) : inputRate) : 0;
  const cacheWriteRate = price ? (Number.isFinite(price.cacheWrite) ? num(price.cacheWrite) : inputRate) : 0;
  const mcpRate = mcpCached ? cachedRate : (tok.cacheWrite > 0 && cacheWriteRate > 0 ? cacheWriteRate : inputRate);
  const textUsd = (textTokens * inputRate) / PER_MILLION;
  const mcpUsd = (mcpTokens * mcpRate) / PER_MILLION;
  const sourceUsd: Record<string, number> = {
    systemPrompt: (bySource.systemPrompt * inputRate) / PER_MILLION,
    generativeUi: (bySource.generativeUi * inputRate) / PER_MILLION,
    settingsHint: (bySource.settingsHint * inputRate) / PER_MILLION,
    previewHint: (bySource.previewHint * inputRate) / PER_MILLION,
    reactions: (bySource.reactions * inputRate) / PER_MILLION,
    mcpCore: (bySource.mcpCore * mcpRate) / PER_MILLION,
    mcpReact: (bySource.mcpReact * mcpRate) / PER_MILLION,
  };
  return {
    pure: raw.pure === true,
    fresh,
    textTokens,
    mcpTokens,
    cachedMcpTokens: mcpCached ? mcpTokens : 0,
    totalTokens,
    textChars: num(raw.textChars),
    mcpChars: num(raw.mcpChars),
    textUsd,
    mcpUsd,
    usd: textUsd + mcpUsd,
    bySource,
    sourceUsd,
  };
}

/** Extracts normalized per-turn token + cost records from one stored chat snapshot. */
function extractChatRecords(chat, livePrices = {}, now = Date.now(), { projectMap = null } = {}) {
  const records = [];
  if (!chat || !Array.isArray(chat.messages)) return records;
  const comp = resolveComponent(chat);
  const proj = resolveProject(chat, projectMap);
  let prevClaudeCost = 0;
  const agyRise = agyRiser();

  for (const [replyIndex, entry] of chat.messages.entries()) {
    if (entry?.role !== 'assistant') continue;
    const provider = String(entry.agent || chat.agent || 'claude').toLowerCase();
    const at = Date.parse(entry.at || chat.updatedAt || chat.createdAt) || now;
    const rawModel = entry.apiCost?.model || entry.model || entry.modelLabel || entry.modelId || chat.modelId || '';
    const modelId = normalizeModel(rawModel) || provider;
    const modelLabel = niceModelLabel(rawModel || modelId, provider);
    const scalarTokens = Number.isFinite(entry.tokens) ? entry.tokens : entry.totalTokens;

    let usageObj = entry.usage || null;
    let tok;
    let usd = null;

    if (provider === 'gemini' && (entry.usage || num(scalarTokens) > 0)) {
      const rise = agyRise(entry.usage, scalarTokens);
      if (!rise || (typeof rise === 'object' ? USAGE_KEYS.every((k) => !num(rise[k])) : !(rise > 0))) continue;
      usageObj = rise;
      tok = extractTokens(rise, typeof rise === 'number' ? rise : 0);
      usd = turnCost({ model: rawModel || modelId, usage: rise, live: livePrices, now: at })?.usd ?? null;
    } else {
      tok = extractTokens(entry.usage, scalarTokens);
      if (Number.isFinite(entry.apiCost?.usd) && entry.apiCost.usd > 0) {
        usd = entry.apiCost.usd * (entry.apiCost.source === 'reported' ? CLI_FIGURE_FACTOR : 1);
      } else if (provider === 'claude' && Number.isFinite(entry.costUsd) && entry.costUsd > 0) {
        usd = (entry.costUsd >= prevClaudeCost ? entry.costUsd - prevClaudeCost : entry.costUsd) * CLI_FIGURE_FACTOR;
        prevClaudeCost = entry.costUsd;
      } else if (provider === 'grok' && Number.isFinite(entry.costUsd) && entry.costUsd > 0) {
        usd = entry.costUsd;
      } else if (usageObj || num(scalarTokens) > 0) {
        usd = turnCost({ model: rawModel || modelId, usage: usageObj || scalarTokens, live: livePrices, now: at })?.usd ?? null;
      }
    }

    const cache = tok.cacheRead + tok.cacheWrite;
    const total = tok.input + tok.output + cache;
    if (total === 0 && !(usd > 0)) continue;

    const price = priceFor(rawModel || modelId, livePrices);
    const cacheSavingsUsd = computeCacheSavings(price, tok.cacheRead);
    const billing = entry.apiCost?.billing === 'apiKey' ? 'apiKey' : 'subscription';
    const clankerOverhead = extractTurnOverhead(entry.clankerOverhead, price, tok);

    const t = entry.runTelemetry;
    const runKey = entry.historyRunId ? `id:${entry.historyRunId}`
      : Number.isSafeInteger(t?.startedAt) && Number.isSafeInteger(t?.endedAt) && t.endedAt > t.startedAt
        ? `legacy:${t.startedAt}:${t.endedAt}:${provider}:${t.model || ''}` : null;
    records.push({
      chatId: chat.id || null,
      forkedFrom: chat.forkedFrom || null,
      replyIndex,
      runKey,
      at,
      provider,
      modelId,
      modelLabel,
      componentId: comp.id,
      componentLabel: comp.label,
      projectId: proj.id,
      projectLabel: proj.label,
      input: tok.input,
      output: tok.output,
      cacheRead: tok.cacheRead,
      cacheWrite: tok.cacheWrite,
      cache,
      total,
      usd: usd > 0 ? usd : 0,
      unpriced: !(usd > 0) && total > 0,
      cacheSavingsUsd,
      billing,
      estimated: tok.estimated,
      clankerOverhead,
    });
  }
  return records;
}

function zeroUsage() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cache: 0, total: 0, usd: 0 };
}

function addUsage(target, r) {
  target.input += r.input;
  target.output += r.output;
  target.cacheRead += r.cacheRead;
  target.cacheWrite += r.cacheWrite;
  target.cache += r.cache;
  target.total += r.total;
  target.usd += r.usd;
}

function emptyBucket(key, label) {
  return { key, label, ...zeroUsage(), byProvider: {} };
}

function dayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function monthKey(ms) {
  return new Date(ms).toISOString().slice(0, 7);
}

function shortDayLabel(isoDay) {
  const [, m, d] = isoDay.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[(m || 1) - 1]} ${d}`;
}

function shortMonthLabel(isoMonth) {
  const [y, m] = isoMonth.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[(m || 1) - 1]} '${String(y || '').slice(-2)}`;
}

/** Builds the complete Usage History snapshot for a given time range (`7d`, `30d`, `all`). */
function summarizeRecords(records, { range = '30d', now = Date.now(), liveAt = null, projects = [] } = {}) {
  const normalizedRange = ['7d', '30d', 'all'].includes(range) ? range : '30d';
  const cutoff = normalizedRange === '7d'
    ? now - 7 * DAY_MS
    : normalizedRange === '30d'
      ? now - 30 * DAY_MS
      : 0;

  const filtered = cutoff > 0 ? records.filter((r) => r.at >= cutoff) : records;
  const projectMap = buildProjectNameMap(projects);

  const totals = {
    ...zeroUsage(),
    subscriptionUsd: 0,
    apiKeyUsd: 0,
    cacheSavingsUsd: 0,
    turns: 0,
    chats: 0,
    estimatedTurns: 0,
    unpricedTurns: 0,
  };

  const chatSet = new Set();
  const providerMap = new Map();
  const modelMap = new Map();
  const compMap = new Map();
  const projectAggMap = new Map();
  const bucketMap = new Map();
  const ov = {
    trackedTurns: 0,
    untrackedTurns: 0,
    pureTurns: 0,
    textTokens: 0,
    mcpTokens: 0,
    cachedMcpTokens: 0,
    totalTokens: 0,
    textChars: 0,
    mcpChars: 0,
    textUsd: 0,
    mcpUsd: 0,
    usd: 0,
    trackedTotalTokens: 0,
    trackedTotalUsd: 0,
    bySourceTokens: Object.fromEntries(OVERHEAD_SOURCES.map((s) => [s.id, 0])),
    bySourceUsd: Object.fromEntries(OVERHEAD_SOURCES.map((s) => [s.id, 0])),
  };

  // Pre-seed continuous daily buckets for 7d / 30d so empty days render cleanly on the timeline axis.
  const useMonthly = normalizedRange === 'all';
  if (!useMonthly) {
    const days = normalizedRange === '7d' ? 7 : 30;
    for (let i = days - 1; i >= 0; i--) {
      const k = dayKey(now - i * DAY_MS);
      bucketMap.set(k, emptyBucket(k, shortDayLabel(k)));
    }
  }

  let earliest = Infinity;
  const seenRuns = new Set();
  // Match untimed copies only against their direct parent, if still available.
  const originals = new Map();
  for (const r of filtered) {
    if (!r.runKey && r.chatId) originals.set(`${r.chatId}:${r.replyIndex}`, r);
  }
  let tokenTurns = 0;
  let peak = null;
  for (const r of filtered) {
    if (!r.runKey && r.forkedFrom && r.forkedFrom !== r.chatId) {
      const p = originals.get(`${r.forkedFrom}:${r.replyIndex}`);
      if (p?.total > 0 && p.at === r.at && p.provider === r.provider && p.modelId === r.modelId
        && p.input === r.input && p.output === r.output && p.cacheRead === r.cacheRead && p.cacheWrite === r.cacheWrite) continue;
    }
    if (r.runKey && seenRuns.has(r.runKey)) continue;
    if (r.runKey) seenRuns.add(r.runKey);
    if (r.total > 0) {
      tokenTurns++;
      if (!peak || r.total > peak.total || (r.total === peak.total && r.at > peak.at)) peak = r;
    }
    if (r.at < earliest) earliest = r.at;
    if (r.chatId) chatSet.add(r.chatId);
    addUsage(totals, r);
    if (r.billing === 'apiKey') totals.apiKeyUsd += r.usd;
    else totals.subscriptionUsd += r.usd;
    totals.cacheSavingsUsd += r.cacheSavingsUsd;
    totals.turns += 1;
    if (r.estimated) totals.estimatedTurns += 1;
    if (r.unpriced) totals.unpricedTurns += 1;
    if (r.clankerOverhead) {
      const c = r.clankerOverhead;
      ov.trackedTurns += 1;
      if (c.pure) ov.pureTurns += 1;
      ov.textTokens += c.textTokens;
      ov.mcpTokens += c.mcpTokens;
      ov.cachedMcpTokens += c.cachedMcpTokens;
      ov.totalTokens += c.totalTokens;
      ov.textChars += c.textChars;
      ov.mcpChars += c.mcpChars;
      ov.textUsd += c.textUsd;
      ov.mcpUsd += c.mcpUsd;
      ov.usd += c.usd;
      ov.trackedTotalTokens += r.total;
      ov.trackedTotalUsd += r.usd;
      for (const s of OVERHEAD_SOURCES) {
        ov.bySourceTokens[s.id] += num(c.bySource?.[s.id]);
        ov.bySourceUsd[s.id] += num(c.sourceUsd?.[s.id]);
      }
    } else {
      ov.untrackedTurns += 1;
    }

    // Provider aggregation
    let prov = providerMap.get(r.provider);
    if (!prov) {
      prov = {
        provider: r.provider,
        label: PROVIDER_LABELS[r.provider] || r.provider,
        ...zeroUsage(),
        subscriptionUsd: 0,
        apiKeyUsd: 0,
        turns: 0,
        models: new Set(),
      };
      providerMap.set(r.provider, prov);
    }
    addUsage(prov, r);
    if (r.billing === 'apiKey') prov.apiKeyUsd += r.usd;
    else prov.subscriptionUsd += r.usd;
    prov.turns += 1;
    prov.models.add(r.modelId);

    // Model aggregation
    const mKey = `${r.provider}:${r.modelId}`;
    let mod = modelMap.get(mKey);
    if (!mod) {
      mod = { id: r.modelId, label: r.modelLabel, provider: r.provider, ...zeroUsage(), turns: 0 };
      modelMap.set(mKey, mod);
    }
    addUsage(mod, r);
    mod.turns += 1;

    // Work-context component aggregation
    let comp = compMap.get(r.componentId);
    if (!comp) {
      comp = { id: r.componentId, label: r.componentLabel, ...zeroUsage(), turns: 0, chats: new Set() };
      compMap.set(r.componentId, comp);
    }
    addUsage(comp, r);
    comp.turns += 1;
    if (r.chatId) comp.chats.add(r.chatId);

    // Project aggregation (resolving latest display name from projectMap if registered)
    const pId = r.projectId || 'unassigned';
    const pLabel = projectMap.get(pId)?.label || r.projectLabel || (pId === 'unassigned' ? 'Unassigned' : pId);
    let proj = projectAggMap.get(pId);
    if (!proj) {
      proj = { id: pId, label: pLabel, ...zeroUsage(), turns: 0, chats: new Set(), byProvider: {}, lastAt: 0 };
      projectAggMap.set(pId, proj);
    }
    addUsage(proj, r);
    proj.turns += 1;
    if (r.chatId) proj.chats.add(r.chatId);
    proj.byProvider[r.provider] = (proj.byProvider[r.provider] || 0) + r.total;
    if (r.at > proj.lastAt) proj.lastAt = r.at;

    // Timeline bucket
    const bKey = useMonthly ? monthKey(r.at) : dayKey(r.at);
    let bucket = bucketMap.get(bKey);
    if (!bucket) {
      bucket = emptyBucket(bKey, useMonthly ? shortMonthLabel(bKey) : shortDayLabel(bKey));
      bucketMap.set(bKey, bucket);
    }
    addUsage(bucket, r);
    const pb = bucket.byProvider[r.provider] || (bucket.byProvider[r.provider] = { total: 0, usd: 0 });
    pb.total += r.total;
    pb.usd += r.usd;
  }

  totals.chats = chatSet.size;

  const byProvider = [...providerMap.values()]
    .map((p) => ({ ...p, modelCount: p.models.size, models: undefined }))
    .sort((a, b) => b.total - a.total || b.usd - a.usd);

  const byModel = [...modelMap.values()]
    .sort((a, b) => b.total - a.total || b.usd - a.usd);

  const byComponent = [...compMap.values()]
    .map((c) => ({ ...c, chats: c.chats.size }))
    .sort((a, b) => b.total - a.total || b.usd - a.usd);

  const grandTotal = Math.max(1, totals.total);
  const byProject = [...projectAggMap.values()]
    .sort((a, b) => b.total - a.total || b.usd - a.usd || a.label.localeCompare(b.label))
    .map((p, idx) => {
      const topProv = (Object.entries(p.byProvider) as Array<[string, number]>).sort((a, b) => b[1] - a[1])[0]?.[0] || 'claude';
      return {
        id: p.id,
        label: p.label,
        rank: idx + 1,
        provider: topProv,
        input: p.input,
        output: p.output,
        cacheRead: p.cacheRead,
        cacheWrite: p.cacheWrite,
        cache: p.cache,
        total: p.total,
        share: totals.total > 0 ? p.total / grandTotal : 0,
        usd: p.usd,
        turns: p.turns,
        chats: p.chats.size,
        lastAt: p.lastAt || null,
      };
    });

  const activeProjects = byProject.filter((p) => p.total > 0);
  const idleProjects = [];
  for (const [id, info] of projectMap.entries()) {
    if (!projectAggMap.has(id)) idleProjects.push({ id, label: info.label });
  }
  idleProjects.sort((a, b) => a.label.localeCompare(b.label));

  const top3Tokens = activeProjects.slice(0, 3).reduce((sum, p) => sum + p.total, 0);
  const mid = Math.floor(activeProjects.length / 2);
  const medianTokens = activeProjects.length === 0
    ? 0
    : activeProjects.length % 2 === 1
      ? activeProjects[mid].total
      : Math.round((activeProjects[mid - 1].total + activeProjects[mid].total) / 2);

  const projectStats = {
    activeCount: activeProjects.length,
    registeredCount: Math.max(projectMap.size, activeProjects.length),
    idleCount: idleProjects.length,
    top3Share: totals.total > 0 ? top3Tokens / grandTotal : 0,
    medianTokens,
    most: activeProjects[0] ? { id: activeProjects[0].id, label: activeProjects[0].label, total: activeProjects[0].total, share: activeProjects[0].share, usd: activeProjects[0].usd } : null,
    least: activeProjects.length > 0 ? {
      id: activeProjects[activeProjects.length - 1].id,
      label: activeProjects[activeProjects.length - 1].label,
      total: activeProjects[activeProjects.length - 1].total,
      share: activeProjects[activeProjects.length - 1].share,
      usd: activeProjects[activeProjects.length - 1].usd,
    } : null,
  };

  const series = [...bucketMap.values()].sort((a, b) => a.key.localeCompare(b.key));
  const ovDenom = Math.max(1, ov.totalTokens);
  const ovBySource = OVERHEAD_SOURCES
    .map((s) => {
      const tokens = ov.bySourceTokens[s.id] || 0;
      const usd = ov.bySourceUsd[s.id] || 0;
      return {
        id: s.id,
        label: s.label,
        kind: s.kind,
        tokens,
        usd,
        share: ov.totalTokens > 0 ? tokens / ovDenom : 0,
        avgPerTurn: ov.trackedTurns > 0 ? tokens / ov.trackedTurns : 0,
      };
    })
    .filter((s) => s.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens || b.usd - a.usd);

  const clankerOverhead = {
    trackedTurns: ov.trackedTurns,
    untrackedTurns: ov.untrackedTurns,
    pureTurns: ov.pureTurns,
    textTokens: ov.textTokens,
    mcpTokens: ov.mcpTokens,
    cachedMcpTokens: ov.cachedMcpTokens,
    totalTokens: ov.totalTokens,
    textChars: ov.textChars,
    mcpChars: ov.mcpChars,
    textUsd: ov.textUsd,
    mcpUsd: ov.mcpUsd,
    usd: ov.usd,
    trackedTotalTokens: ov.trackedTotalTokens,
    trackedTotalUsd: ov.trackedTotalUsd,
    shareOfTokens: ov.trackedTotalTokens > 0 ? ov.totalTokens / ov.trackedTotalTokens : 0,
    shareOfUsd: ov.trackedTotalUsd > 0 ? ov.usd / ov.trackedTotalUsd : 0,
    avgPerTurn: ov.trackedTurns > 0 ? ov.totalTokens / ov.trackedTurns : 0,
    bySource: ovBySource,
  };

  return {
    range: normalizedRange,
    bucketUnit: useMonthly ? 'month' : 'day',
    since: Number.isFinite(earliest) ? new Date(earliest).toISOString() : null,
    generatedAt: new Date(now).toISOString(),
    prices: { verified: VERIFIED, liveAt },
    totals,
    turnStats: {
      count: tokenTurns,
      average: tokenTurns ? totals.total / tokenTurns : null,
      peak: peak && {
        chatId: peak.chatId, replyIndex: peak.replyIndex, at: peak.at,
        modelLabel: peak.modelLabel, projectLabel: peak.projectLabel,
        total: peak.total, input: peak.input, output: peak.output, cache: peak.cache, estimated: peak.estimated,
      },
    },
    clankerOverhead,
    byProvider,
    byModel,
    byComponent,
    byProject,
    idleProjects,
    projectStats,
    series,
  };
}

/**
 * Memoizes per-chat extracted turn records by `(chatId, updatedAt, messageCount)` so reopening
 * Settings or toggling ranges never re-parses unchanged chat files from disk.
 */
class UsageHistoryAggregator {
  declare cache: Map<string, any>;
  declare lastPriceStamp: string;

  constructor() {
    this.cache = new Map(); // chatId -> { stamp, records }
    this.lastPriceStamp = '';
  }

  _prepareCache(liveAt, livePrices) {
    const priceStamp = `${liveAt || 0}:${Object.keys(livePrices || {}).length}`;
    if (priceStamp !== this.lastPriceStamp) {
      this.cache.clear();
      this.lastPriceStamp = priceStamp;
    }
  }

  _sessionStamp(s) {
    return `${s.updatedAt || ''}:${s.messageCount || 0}:${s.workContext?.category || s.workContext || ''}:${s.projectId || ''}`;
  }

  _pruneCache(seen) {
    for (const id of this.cache.keys()) {
      if (!seen.has(id)) this.cache.delete(id);
    }
  }

  computeFromStore({ chatStore, projects = [], livePrices = {}, liveAt = null, range = '30d', now = Date.now() }) {
    this._prepareCache(liveAt, livePrices);
    const projectMap = buildProjectNameMap(projects);
    const seen = new Set();
    const allRecords = [];
    for (const s of chatStore.list()) {
      if (!s?.id) continue;
      seen.add(s.id);
      const stamp = this._sessionStamp(s);
      const hit = this.cache.get(s.id);
      if (hit && hit.stamp === stamp) {
        allRecords.push(...hit.records);
        continue;
      }
      const chat = chatStore.load(s.id);
      const records = chat ? extractChatRecords(chat, livePrices, now, { projectMap }) : [];
      this.cache.set(s.id, { stamp, records });
      allRecords.push(...records);
    }
    this._pruneCache(seen);
    return summarizeRecords(allRecords, { range, now, liveAt, projects });
  }

  /** Non-blocking counterpart to computeFromStore: delegates to Rust `clankerd` when connected, else loads asynchronously in JS. */
  async computeFromStoreAsync({ chatStore, projects = [], livePrices = {}, liveAt = null, range = '30d', now = Date.now(), isCancelled = () => false, daemonClient = null }) {
    const svc = daemonClient || (() => {
      try { return require('./clankerd-client.ts').getActiveServiceClient('usage', 1); } catch { return null; }
    })();
    const hasRecoveryOnly = typeof chatStore?.hasRecoveryOnlySnapshots === 'function'
      ? chatStore.hasRecoveryOnlySnapshots()
      : Boolean(chatStore?.recovery?.list?.().length);
    if (svc && typeof svc.usageSummarize === 'function' && chatStore?.dir && !hasRecoveryOnly) {
      try {
        const res = await svc.usageSummarize({
          sessionDir: path.resolve(chatStore.dir),
          projects: (Array.isArray(projects) ? projects : []).map((p) => ({
            id: String(p?.id || ''),
            name: p?.name ? String(p.name) : null,
            root: p?.root ? String(p.root) : null,
          })).filter((p) => p.id),
          livePrices: livePrices || {},
          liveAt: Number.isFinite(liveAt) ? liveAt : null,
          range,
          now,
        });
        if (isCancelled()) return null;
        // Older daemons omit whole sections. Count locally rather than displaying a misleading zero.
        if (res?.totals && res.clankerOverhead && res.turnStats) return res;
        throw new Error('no usable answer');
      } catch (error) { require('./log.ts').fallback('usage', 'The Rust usage history failed; the JavaScript one ran instead', error); }
    }
    this._prepareCache(liveAt, livePrices);
    const projectMap = buildProjectNameMap(projects);
    const seen = new Set();
    const allRecords = [];
    for (const s of chatStore.list()) {
      if (isCancelled()) return null;
      if (!s?.id) continue;
      seen.add(s.id);
      const stamp = this._sessionStamp(s);
      const hit = this.cache.get(s.id);
      if (hit && hit.stamp === stamp) {
        allRecords.push(...hit.records);
        continue;
      }
      let chat = null;
      try {
        chat = typeof chatStore.loadAsync === 'function' ? await chatStore.loadAsync(s.id) : chatStore.load(s.id);
      } catch { /* skip unreadable snapshot */ }
      if (isCancelled()) return null;
      const records = chat ? extractChatRecords(chat, livePrices, now, { projectMap }) : [];
      this.cache.set(s.id, { stamp, records });
      allRecords.push(...records);
      await new Promise((resolve) => setImmediate(resolve));
    }
    this._pruneCache(seen);
    return summarizeRecords(allRecords, { range, now, liveAt, projects });
  }
}

// Keep text out of usage RPCs and the per-chat aggregates. Resolve only the winning
// turn in the local host, after the time range is known.
async function peakPromptPreview(chatStore, peak) {
  if (!peak?.chatId || !Number.isSafeInteger(peak.replyIndex) || peak.replyIndex < 1) return null;
  try {
    const chat = typeof chatStore.loadAsync === 'function' ? await chatStore.loadAsync(peak.chatId) : chatStore.load(peak.chatId);
    const reply = chat?.messages?.[peak.replyIndex];
    if (reply?.role !== 'assistant' || (reply.at && Date.parse(reply.at) !== peak.at)) return null;
    for (let i = peak.replyIndex - 1; i >= 0; i--) {
      const m = chat.messages[i];
      if (m?.role !== 'user') continue;
      if (m.compact) return 'Conversation compaction';
      const text = require('./share-redact.ts').redactSecrets(String(m.text || '')).replace(/\s+/g, ' ').trim();
      if (!text) return m.attachments?.length ? 'Attachment only' : null;
      const preview = Array.from(text.slice(0, 480)).slice(0, 240).join('');
      return preview.length < text.length ? preview + '…' : preview;
    }
  } catch { /* A deleted or inaccessible chat should not hide usage totals. */ }
  return null;
}

module.exports = {
  peakPromptPreview,
  extractChatRecords,
  summarizeRecords,
  UsageHistoryAggregator,
};
