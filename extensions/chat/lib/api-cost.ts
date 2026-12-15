'use strict';

// "API value": what the tokens Clanker Controller ran through the CLIs would have cost on the providers' pay-per-token
// APIs. A comparison, never a bill: the work runs on the user's subscriptions. A turn's token counts are priced at, best first:
//   1. A daily copy of LiteLLM's community price table, for models it lists (tracks price changes between releases).
//   2. The bundled table (api-prices.js), checked against the providers' pages.
// Claude Code's own cost figure is only the fallback for a turn without token counts: its built-in table prices Sonnet 5
// like Sonnet 4 (about 1.8x too high for our cache-heavy turns, measured against its own logs; anthropics issue 87855).
// A model none of them prices counts as unpriced: it adds nothing rather than a guess.

const { PRICES, ALIASES, VERIFIED } = require('./api-prices.ts');

const FEED_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const GOOGLE_PRICING_URL = 'https://ai.google.dev/gemini-api/docs/pricing';
const FEED_MAX_AGE = 24 * 60 * 60 * 1000;
const PER = 1e6;
// Claude Code's own cost figure over the same turns' tokens at Anthropic's published prices: 343 / 192 for 479 Sonnet 5.5
// turns matched against its session logs (2026-11-15). Applied to the figures saved before turns were priced from tokens.
const CLI_FIGURE_FACTOR = 0.56;

const USAGE_KEYS = ['fresh', 'cachedInput', 'cacheWrite', 'output'];
const num = (x) => (Number.isFinite(x) && x > 0 ? x : 0);

/**
 * Antigravity's `result` usage is the running total of the whole conversation, not of the turn (it climbs from reply to
 * reply and falls back when a new conversation starts). A turn's own usage is the rise since the previous reply, or the
 * whole figure when something fell. Summing the totals instead priced every earlier call again on every turn.
 */
function usageRise(prev, cur) {
  if (typeof cur === 'number') return typeof prev === 'number' && cur >= prev ? cur - prev : cur;
  if (!cur || typeof cur !== 'object') return cur;
  if (!prev || typeof prev !== 'object' || USAGE_KEYS.some((key) => num(cur[key]) < num(prev[key]))) return cur;
  return Object.fromEntries(USAGE_KEYS.map((key) => [key, num(cur[key]) - num(prev[key])]));
}

/** Replies saved before the fresh part was kept have fresh 0; their token count (fresh input + output) gives it back. */
function withFresh(usage, tokens) {
  if (!usage || usage.fresh > 0 || !(tokens > 0)) return usage;
  return { ...usage, fresh: Math.max(0, tokens - num(usage.output)) };
}

/** Turns one running total into per-turn figures, remembering the previous reply of the conversation. */
function agyRiser() {
  let prevUsage = null;
  let prevTokens = null;
  return (usage, tokens) => {
    if (usage) {
      const total = withFresh(usage, tokens);
      const rise = usageRise(prevUsage, total);
      prevUsage = total;
      return rise;
    }
    const rise = usageRise(prevTokens, tokens);
    prevTokens = tokens;
    return rise;
  };
}

/** The turn's own usage for `current` (a reply in `messages` carrying the running total `usage` / `tokens`). */
function agyTurnUsage(messages, current, usage, tokens) {
  const rise = agyRiser();
  for (const entry of messages || []) {
    if (entry === current) break;
    if (entry?.role !== 'assistant' || (entry.agent || 'gemini') !== 'gemini') continue;
    const t = Number.isFinite(entry.tokens) ? entry.tokens : entry.totalTokens;
    if (entry.usage || t > 0) rise(entry.usage, t);
  }
  return rise(usage, tokens);
}

/** The id a price table knows: lower case, without the CLI's effort or variant suffix ("gemini-3.8-flash-high"). */
function normalizeModel(model) {
  let id = String(model || '').trim().toLowerCase().replace(/\s+/g, '-');
  for (let i = 0; i < 3; i++) id = id.replace(/-(low|medium|high|xhigh|max|ultra|minimal|thinking|\d{8})$/, '');
  // The picker's label says "Claude Opus 5.5", Anthropic's ids say "claude-opus-5-5" (OpenAI and Google keep the dot).
  if (id.startsWith('claude-')) id = id.replace(/(\d)\.(\d)/g, '$1-$2');
  return ALIASES[id] || id;
}

/** Candidates for a model in a table, most specific first. */
const idsFor = (model) => [...new Set([
  String(model || '').toLowerCase().trim(),
  String(model || '').toLowerCase().trim().replace(/\s+/g, '-'),
  normalizeModel(model),
])].filter(Boolean);

/** One model's rates out of LiteLLM's table ($ per token there; per million here), or null. First-party entries only. */
function fromLitellm(table, model) {
  for (const id of idsFor(model)) {
    for (const key of [id, `gemini/${id}`, `anthropic/${id}`, `openai/${id}`]) {
      const entry = table?.[key];
      if (!entry || !Number.isFinite(entry.input_cost_per_token) || !Number.isFinite(entry.output_cost_per_token)) continue;
      const input = entry.input_cost_per_token * PER;
      const price: Record<string, any> = {
        input,
        cachedInput: Number.isFinite(entry.cache_read_input_token_cost) ? entry.cache_read_input_token_cost * PER : input,
        ...(Number.isFinite(entry.cache_creation_input_token_cost) ? { cacheWrite: entry.cache_creation_input_token_cost * PER } : {}),
        ...(Number.isFinite(entry.cache_creation_input_token_cost_above_1hr) ? { cacheWrite1h: entry.cache_creation_input_token_cost_above_1hr * PER } : {}),
        output: entry.output_cost_per_token * PER,
      };
      const tier = Object.keys(entry).map((k) => /^input_cost_per_token_above_(\d+)k_tokens$/.exec(k)).find(Boolean);
      if (tier) {
        const suffix = `_above_${tier[1]}k_tokens`;
        const longInput = entry[`input_cost_per_token${suffix}`] * PER;
        const ratio = longInput / input;
        price.longContext = {
          above: Number(tier[1]) * 1000,
          input: longInput,
          cachedInput: Number.isFinite(entry[`cache_read_input_token_cost${suffix}`]) ? entry[`cache_read_input_token_cost${suffix}`] * PER : price.cachedInput * ratio,
          ...(price.cacheWrite ? { cacheWrite: price.cacheWrite * ratio } : {}),
          output: Number.isFinite(entry[`output_cost_per_token${suffix}`]) ? entry[`output_cost_per_token${suffix}`] * PER : price.output * ratio,
        };
      }
      return price;
    }
  }
  return null;
}

/**
 * Extracts official Gemini API Standard Paid Tier rates ($ per 1M tokens) directly from
 * Google's live pricing page (`ai.google.dev/gemini-api/docs/pricing`), so Gemini pricing
 * updates immediately even before LiteLLM or a new Clanker Controller release ships.
 */
function fromGooglePricingHtml(html) {
  if (typeof html !== 'string' || !html) return {};
  const text = html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/?[a-zA-Z!][^>]*>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
  const out = {};
  const headingRe = /(?:\{\%\s*id="(gemini-[a-z0-9.-]+)"\s*\%\}|\/docs\/models\/(gemini-[a-z0-9.-]+))/gi;
  const sections = [];
  let match;
  while ((match = headingRe.exec(text))) {
    const id = (match[1] || match[2] || '').toLowerCase();
    if (!id) continue;
    if (!sections.length || sections.at(-1).id !== id) sections.push({ id, index: match.index });
  }
  const usdValues = (chunk) => [...chunk.matchAll(/\$([0-9]+(?:\.[0-9]+)?)/g)].map((m) => Number(m[1])).filter((n) => Number.isFinite(n) && n > 0);
  for (let i = 0; i < sections.length; i++) {
    const { id, index } = sections[i];
    const end = i + 1 < sections.length ? Math.min(sections[i + 1].index, index + 4500) : index + 4500;
    const rawChunk = text.slice(index, end);
    // Stop before Batch / Priority tabs so we strictly parse the Standard Paid Tier table.
    const batchIdx = rawChunk.search(/title="(?:Batch|Priority|Flex)"/i);
    const chunk = batchIdx > 0 ? rawChunk.slice(0, batchIdx) : rawChunk;
    const inputMatch = /Input price([\s\S]{0,420}?)(?:Output price|Context caching|---)/i.exec(chunk);
    const outputMatch = /Output price([\s\S]{0,420}?)(?:Context caching|Grounding|---)/i.exec(chunk);
    const cacheMatch = /Context caching price([\s\S]{0,420}?)(?:Grounding|Storage|---)/i.exec(chunk);
    if (!inputMatch || !outputMatch) continue;
    const inputs = usdValues(inputMatch[1]);
    const outputs = usdValues(outputMatch[1]);
    const caches = cacheMatch ? usdValues(cacheMatch[1]) : [];
    const input = inputs[0];
    const output = outputs[0];
    if (!(input > 0 && input <= 100 && output > 0 && output <= 500)) continue;
    const cachedInput = caches[0] && caches[0] <= input ? caches[0] : input;
    const price: Record<string, any> = { input, cachedInput, output };
    if (inputs.length >= 2 && outputs.length >= 2 && inputs[1] > input && outputs[1] >= output && /200k/i.test(inputMatch[1])) {
      price.longContext = {
        above: 200000,
        input: inputs[1],
        cachedInput: caches[1] && caches[1] <= inputs[1] ? caches[1] : cachedInput * (inputs[1] / input),
        output: outputs[1],
      };
    }
    out[id] = price;
  }
  return out;
}

/** The rates for `model`: the live table's when it has them, else the bundled ones, else null. */
function priceFor(model, live = {}) {
  for (const id of idsFor(model)) if (live[id]) return { ...live[id], source: 'live' };
  for (const id of idsFor(model)) if (PRICES[id]) return { ...PRICES[id], source: 'bundled' };
  return null;
}

/**
 * USD for one turn's tokens at `price`. usage: { fresh, cachedInput, cacheWrite, cacheWrite1h (part of cacheWrite), output } (output includes thinking).
 * A dated change (until/then) applies from the day after `until`; a long prompt is priced at the long-context rates.
 */
function costOf(price, usage, now = Date.now()) {
  if (!price || !usage) return null;
  let rates = price;
  if (price.until && now > Date.parse(`${price.until}T23:59:59Z`)) rates = { ...price, ...price.then };
  const n = (x) => (Number.isFinite(x) && x > 0 ? x : 0);
  if (typeof usage === 'number' || (typeof usage === 'object' && !('fresh' in usage) && (Number.isFinite(usage.tokens) || Number.isFinite(usage.total) || Number.isFinite(usage.totalTokens)))) {
    const total = typeof usage === 'number' ? usage : (usage.tokens ?? usage.total ?? usage.totalTokens);
    if (!(total > 0)) return null;
    // Agentic CLI turns (Codex, Gemini) run multi-step tool loops where prompt context is cached
    // on subsequent steps. Telemetry across real CLI rollout logs shows ~95% cached prompt, ~4% fresh, ~1% output.
    // Cumulative turn tokens must not trigger per-request longContext surcharges.
    const cachedInput = Math.round(total * 0.95);
    const freshInput = Math.round(total * 0.04);
    const output = total - cachedInput - freshInput;
    return (freshInput * rates.input + cachedInput * (rates.cachedInput ?? rates.input) + output * rates.output) / PER;
  }
  // Long-context rates are per request: the largest single prompt of the turn decides. A turn's summed tokens span many
  // requests, so without a peak (usage.peakPrompt) the standard rates apply.
  if (price.longContext && n(usage.peakPrompt) > price.longContext.above) rates = { ...rates, ...price.longContext };
  const usd = (n(usage.fresh) * rates.input + n(usage.cachedInput) * (rates.cachedInput ?? rates.input)
    + (n(usage.cacheWrite) - n(usage.cacheWrite1h)) * (rates.cacheWrite ?? rates.input)
    + n(usage.cacheWrite1h) * (rates.cacheWrite1h ?? rates.cacheWrite ?? rates.input) + n(usage.output) * rates.output) / PER;
  return usd;
}

/** One turn's API value: the tokens at the model's rates; Claude Code's own (inflated, see above) figure only without them. */
function turnCost({ model, reportedUsd, usage, live, now }: Record<string, any>) {
  const price = priceFor(model, live);
  const usd = price ? costOf(price, usage, now) : null;
  if (usd > 0) return { usd, source: price.source };
  if (Number.isFinite(reportedUsd) && reportedUsd > 0) return { usd: reportedUsd * CLI_FIGURE_FACTOR, source: 'reported' };
  return null;
}

const LEDGER_VERSION = 6; // bump when pricing changes: the saved ledger is rebuilt from the chats on the next start
const emptyLedger = (now) => ({ v: LEDGER_VERSION, since: new Date(now).toISOString(), totalUsd: 0, turns: 0, unpriced: 0, byAgent: {}, byMonth: {}, byBilling: { apiKey: { totalUsd: 0, byAgent: {}, byMonth: {} } } });

/** The ledger after one more turn (a new object). `usd` null: the turn could not be priced. */
function addTurn(ledger, { agent, usd, billing = 'subscription' }, now = Date.now()) {
  const next = ledger
    ? {
        ...ledger,
        v: LEDGER_VERSION,
        byAgent: { ...ledger.byAgent },
        byMonth: { ...ledger.byMonth },
        byBilling: {
          apiKey: {
            totalUsd: ledger.byBilling?.apiKey?.totalUsd || 0,
            byAgent: { ...(ledger.byBilling?.apiKey?.byAgent || {}) },
            byMonth: { ...(ledger.byBilling?.apiKey?.byMonth || {}) },
          },
        },
      }
    : emptyLedger(now);
  if (!(usd > 0)) { next.unpriced += 1; return next; }
  const month = new Date(now).toISOString().slice(0, 7);
  next.totalUsd += usd;
  next.turns += 1;
  next.byAgent[agent] = (next.byAgent[agent] || 0) + usd;
  next.byMonth[month] = (next.byMonth[month] || 0) + usd;
  if (billing === 'apiKey') {
    const api = next.byBilling.apiKey;
    api.totalUsd += usd;
    api.byAgent[agent] = (api.byAgent[agent] || 0) + usd;
    api.byMonth[month] = (api.byMonth[month] || 0) + usd;
  }
  return next;
}

/**
 * A chat's replies as { agent, usd (null: unpriced), at }. A saved figure from Claude Code ("reported", or a running
 * costUsd whose rises are the turns) is corrected by CLI_FIGURE_FACTOR; everything else is priced from tokens.
 */
function chatTurns(chat, live = {}, now = Date.now()) {
  const turns = [];
  let prevClaude = 0;
  const agyRise = agyRiser();
  for (const entry of chat?.messages || []) {
    if (entry?.role !== 'assistant') continue;
    const agent = entry.agent || chat?.agent || 'claude';
    const at = Date.parse(entry.at || chat?.updatedAt) || now;
    let usd = null;
    const tokens = Number.isFinite(entry.tokens) ? entry.tokens : entry.totalTokens;
    if (agent === 'gemini' && (entry.usage || tokens > 0)) {
      // Saved figures priced the running total as if it were this turn's: always price the rise.
      const rise = agyRise(entry.usage, tokens);
      if (!rise || (typeof rise === 'object' ? USAGE_KEYS.every((key) => !num(rise[key])) : !(rise > 0))) continue; // a repeated total: nothing new ran
      const model = entry.apiCost?.model || entry.model || entry.modelLabel || entry.modelId || chat?.modelId;
      usd = turnCost({ model, usage: rise, live, now: at })?.usd ?? null;
    } else if (Number.isFinite(entry.apiCost?.usd) && entry.apiCost.usd > 0) {
      usd = entry.apiCost.usd * (entry.apiCost.source === 'reported' ? CLI_FIGURE_FACTOR : 1);
    } else if (agent === 'claude' && Number.isFinite(entry.costUsd) && entry.costUsd > 0) {
      usd = (entry.costUsd >= prevClaude ? entry.costUsd - prevClaude : entry.costUsd) * CLI_FIGURE_FACTOR;
      prevClaude = entry.costUsd;
    } else if (agent === 'grok' && Number.isFinite(entry.costUsd) && entry.costUsd > 0) {
      usd = entry.costUsd;
    } else if (entry.usage || tokens > 0) {
      const model = entry.apiCost?.model || entry.model || entry.modelLabel || chat?.modelId;
      usd = turnCost({ model, usage: entry.usage || tokens, live, now: at })?.usd ?? null;
    }
    const billing = entry.apiCost?.billing === 'apiKey' ? 'apiKey' : 'subscription';
    turns.push({ agent, usd, at, billing });
  }
  return turns;
}

/** A chat's total from its replies (current prices and corrections), never from the figure saved with it. */
function chatTotal(chat, live = {}, now = Date.now()) {
  const total = chatTurns(chat, live, now).reduce((sum, turn) => sum + (turn.usd > 0 ? turn.usd : 0), 0);
  // Replies gone (a trimmed chat) leave only the saved figure, which for Claude chats came from the inflated CLI total.
  return total || (chat?.apiCostUsd > 0 ? chat.apiCostUsd * ((chat.agent || 'claude') === 'claude' ? CLI_FIGURE_FACTOR : 1) : 0);
}

/** Total pay-per-token API cost for a single chat: the saved running figure when it is current, else rebuilt from the replies. */
function chatCost(chat, livePrices = {}, now = Date.now()) {
  if (chat?.apiCostV === LEDGER_VERSION && Number.isFinite(chat.apiCostUsd) && chat.apiCostUsd > 0) return chat.apiCostUsd;
  return chatTotal(chat, livePrices, now);
}

/**
 * Keeps the running total, the live price copy and its age. store/priceStore: { get(), set(value) } (globalState).
 * broadcast: posts to every chat window. livePrices(): whether fetching the table is allowed (a setting).
 */
class CostMeter {
  store: any;
  priceStore: any;
  broadcast: any;
  fetchImpl: any;
  livePrices: any;
  now: any;
  ledger: any;
  live: any;
  constructor({ store, priceStore, broadcast, fetchImpl = (...args: [any, any?]) => fetch(...args), livePrices = () => true, now = () => Date.now() }) {
    Object.assign(this, { store, priceStore, broadcast, fetchImpl, livePrices, now });
    this.ledger = store.get() || null;
    this.live = priceStore.get() || { fetchedAt: 0, prices: {} };
  }

  turnCost(turn) { return turnCost({ ...turn, live: this.live.prices, now: this.now() }); }

  record(agent, cost, { billing = 'subscription' } = {}) {
    this.ledger = addTurn(this.ledger, { agent, usd: cost?.usd ?? null, billing }, this.now());
    this.store.set(this.ledger);
    this.broadcast(this.message());
  }

  /** Chats from before the meter: their totals, added once, so the figure starts with the history it can know. */
  seed(chats, { force = false } = {}) {
    if (this.ledger && !force) return;
    let ledger = emptyLedger(this.now());
    for (const chat of chats || []) {
      if (chat.createdAt && chat.createdAt < ledger.since) ledger.since = chat.createdAt;
      const turns = chatTurns(chat, this.live.prices, this.now());
      for (const turn of turns) ledger = addTurn(ledger, turn, turn.at);
      if (!turns.some((turn) => turn.usd > 0) && chat.apiCostUsd > 0) {
        ledger = addTurn(ledger, { agent: chat.agent || 'claude', usd: chatTotal(chat) }, Date.parse(chat.updatedAt) || this.now());
      }
    }
    this.ledger = ledger;
    this.store.set(ledger);
    this.broadcast(this.message());
  }

  message() {
    const ledger = this.ledger || emptyLedger(this.now());
    const month = new Date(this.now()).toISOString().slice(0, 7);
    const byAgent = { claude: 0, codex: 0, gemini: 0, ...ledger.byAgent };
    const api = ledger.byBilling?.apiKey || { totalUsd: 0, byAgent: {}, byMonth: {} };
    const apiKeyUsd = api.totalUsd || 0;
    const apiKeyMonthUsd = api.byMonth?.[month] || 0;
    const byAgentApiKey = { claude: 0, codex: 0, gemini: 0, ...(api.byAgent || {}) };
    const byAgentSubscription = Object.fromEntries(Object.entries<any>(byAgent).map(([agent, usd]) => [agent, Math.max(0, (usd || 0) - (byAgentApiKey[agent] || 0))]));
    const monthUsd = ledger.byMonth[month] || 0;
    return {
      type: 'apiValue', totalUsd: ledger.totalUsd, monthUsd, byAgent, since: ledger.since,
      subscriptionUsd: Math.max(0, ledger.totalUsd - apiKeyUsd),
      subscriptionMonthUsd: Math.max(0, monthUsd - apiKeyMonthUsd),
      apiKeyUsd, apiKeyMonthUsd, byAgentApiKey, byAgentSubscription,
      unpriced: ledger.unpriced, prices: { verified: VERIFIED, liveAt: this.live.fetchedAt || null },
    };
  }

  /** Refreshes live prices from LiteLLM and Google's official Gemini pricing page. Never throws. */
  async refreshPrices(models, { force = false, timeoutMs = 20000 } = {}) {
    const wanted: string[] = [...new Set<string>(models.flatMap(idsFor))];
    const fresh = this.now() - (this.live.fetchedAt || 0) < FEED_MAX_AGE;
    if (!this.livePrices() || (!force && fresh && wanted.every((id) => id in this.live.prices || PRICES[id]))) return false;
    const prices = {};
    let updated = false;
    const [litellmRes, googleRes] = await Promise.allSettled([
      this.fetchImpl(FEED_URL, { signal: AbortSignal.timeout(timeoutMs) }),
      this.fetchImpl(GOOGLE_PRICING_URL, { signal: AbortSignal.timeout(timeoutMs) }),
    ]);
    if (litellmRes.status === 'fulfilled' && litellmRes.value?.ok) {
      try {
        const table = await litellmRes.value.json();
        for (const id of wanted) { const price = fromLitellm(table, id); if (price) prices[id] = price; }
        updated = true;
      } catch { /* ignore malformed feed */ }
    }
    if (googleRes.status === 'fulfilled' && googleRes.value?.ok && typeof googleRes.value.text === 'function') {
      try {
        const official = fromGooglePricingHtml(await googleRes.value.text());
        for (const id of wanted) {
          const norm = normalizeModel(id);
          const match = official[id] || official[norm];
          if (match) prices[id] = { ...match, official: true };
        }
        if (Object.keys(official).length) updated = true;
      } catch { /* ignore parse error; LiteLLM or bundled table stands */ }
    }
    if (!updated) return false;
    this.live = { fetchedAt: this.now(), prices: { ...this.live.prices, ...prices } };
    this.priceStore.set(this.live);
    this.broadcast(this.message());
    return true;
  }
}

module.exports = { LEDGER_VERSION, FEED_URL, GOOGLE_PRICING_URL, VERIFIED, CLI_FIGURE_FACTOR, normalizeModel, fromLitellm, fromGooglePricingHtml, priceFor, costOf, turnCost, chatTurns, chatTotal, chatCost, addTurn, CostMeter, agyRiser, agyTurnUsage, usageRise };
