'use strict';

// Shapes the raw readings from lib/quota-sources.js (Gemini, Claude, Codex) into the windows the
// launcher gauges, chat headers and scheduler read, and keeps the last-known store on disk.

const { getQuotas, cachedQuotas: rawCachedQuotas, onDidChangeQuotas: onRawQuotas, republishQuotas, pollQuotas } = require('./quota-sources.ts');
const { DEFAULT: DEFAULT_ACCOUNT, accountId, accountLabel } = require('./gemini-accounts.ts');
const { resetsInMs } = require('../webview-src/scripts/limit-notice.ts');
const { createRecentTracker } = require('../webview-src/scripts/burn-rate.ts');
const trackRecentBurn = createRecentTracker();

// Our own reset clock. A provider's usage file only updates when that CLI runs,
// so after a limit it can say "0% left, resets 18:30" (or nothing at all) long
// past 18:30, and a scheduled task waiting for quota never fires. So every
// window's last reading is remembered (on disk, surviving a restart); once its
// resetsAt has passed, the window counts as fresh (100% left) until the
// provider reports something newer.
const fs = require('node:fs');
const path = require('node:path');
const cacheFile = () => process.env.AI_CHAT_PANEL_QUOTA_CACHE || path.join(require('node:os').tmpdir(), 'ai-chat-panel-quota-resets.json');
let resetCache = null;
let resetCacheFile = null;
function cache() {
  if (!resetCache || resetCacheFile !== cacheFile()) {
    resetCacheFile = cacheFile();
    try { resetCache = JSON.parse(fs.readFileSync(resetCacheFile, 'utf8')); } catch { resetCache = {}; }
  }
  return resetCache;
}
function remember(key, window) {
  const persisted = { ...window };
  delete persisted.live;
  delete persisted.observedAtMs;
  const known = cache()[key];
  if (known && known.resetsAt === persisted.resetsAt && known.remaining === persisted.remaining && known.recordedAt === persisted.recordedAt) return;
  cache()[key] = persisted;
  try { fs.writeFileSync(resetCacheFile, JSON.stringify(resetCache)); } catch { /* best effort */ }
}
function forget(key) {
  if (!Object.hasOwn(cache(), key)) return;
  delete cache()[key];
  try { fs.writeFileSync(resetCacheFile, JSON.stringify(resetCache)); } catch { /* best effort */ }
}
const LIVE_LIMIT_GRACE_MS = 15_000;
/**
 * A real provider measurement beats our own synthetic 0% limit hold when it proves the pool
 * actually has headroom:
 *  - An untouched/fresh window (`remaining >= 100` with no active reset clock, e.g. "Not used yet"),
 *  - A different reset window (`|resetsAt - limit.resetsAt| > 120s`, e.g. early reset, redeemed credit,
 *    or a different account's window), or
 *  - A live server measurement taken strictly after the limit notice (past brief backend propagation lag).
 * Stale pre-limit caches/logs (without a newer live measurement on the same window) remain overridden.
 */
function liveReadingSupersedesLimit(reading, limit) {
  if (!reading || !limit || reading.assumedReset || reading.fromCache) return false;
  if (typeof reading.remaining !== 'number' || reading.remaining <= 0) return false;
  if (reading.resetsAt == null && reading.remaining >= 100) return true;
  if (typeof reading.resetsAt === 'number' && typeof limit.resetsAt === 'number' && Math.abs(reading.resetsAt - limit.resetsAt) > 120) {
    return true;
  }
  if (reading.live === true && typeof reading.observedAtMs === 'number') {
    if (!Number.isFinite(limit.recordedAt) || reading.observedAtMs > limit.recordedAt + LIVE_LIMIT_GRACE_MS) {
      return true;
    }
  }
  return false;
}
const UNDATED_READING_MS = 20 * 60 * 1000;
const resetPassed = (window) => typeof window?.resetsAt === 'number' && window.resetsAt * 1000 <= Date.now();
const fresh = (window) => ({ ...window, remaining: 100, used: 0, resetsAt: null, assumedReset: true });

/**
 * Claude's own numbers (lib/claude-usage.js: each turn's rate-limit event, or the free
 * `/usage` probe), remembered on disk with when they were read. While their window is
 * still running they beat the status bar's cache, which only refreshes when Claude
 * Code's /usage screen runs and so often reads stale after a restart.
 */
function recordClaudeUsage(windows, at = Date.now()) {
  if (!windows?.fiveHour && !windows?.sevenDay) return;
  cache().claudeLive = { ...cache().claudeLive, ...Object.fromEntries(Object.entries(windows).filter(([, w]) => w)), at };
  try { fs.writeFileSync(resetCacheFile, JSON.stringify(resetCache)); } catch { /* best effort */ }
}
/** Last real reading's age in ms (Infinity if none): the extension probes /usage when it's old or a window has rolled over. */
function claudeUsageAge() {
  const live = cache().claudeLive;
  if (!live?.at) return Infinity;
  const rolled = [live.fiveHour, live.sevenDay].some((w) => w && w.resetsAt * 1000 <= Date.now() && live.at < w.resetsAt * 1000);
  return rolled ? Infinity : Date.now() - live.at;
}
function withClaudeLive(quotas) {
  const live = cache().claudeLive;
  if (!live) return quotas;
  // A reading with a reset time counts until that time. One without (`/usage` right after a reset says "0% used" and no
  // "resets ..." yet: the next window has not started) counts for a while; dropping it left the stale "0% left" from the
  // status bar in charge, and a task waiting for the reset never fired.
  const fresh = (w) => w.resetsAt == null ? Date.now() - live.at < UNDATED_READING_MS : w.resetsAt * 1000 > Date.now();
  const asWindow = (w, windowMinutes) => w && fresh(w) ? { used: w.used, remaining: 100 - w.used, resetsAt: w.resetsAt ?? null, windowMinutes, live: true, observedAtMs: live.at } : null;
  return {
    ...quotas,
    claude: asWindow(live.fiveHour, 300) || quotas.claude,
    claudeWeekly: asWindow(live.sevenDay, 10080) || quotas.claudeWeekly,
  };
}

// Antigravity readings are remembered per account, so a switch shows that account's last numbers at once.
const lastAntigravityWindows = new Map();
const scopedKey = (base, account) => (account === DEFAULT_ACCOUNT ? base : `${base}@${account}`);
const agyKey = (pool, account = accountId('gemini')) => scopedKey(pool, account);

function recordAntigravityLimit(pool, detail, { account }: Record<string, any> = {}) {
  if (!['gemini', 'antigravityClaudeGpt', 'antigravityArgon'].includes(pool) || !/\b(?:individual|third-party) quota reached\b/i.test(detail)) return;
  const delay = resetsInMs(detail);
  if (!(delay > 0) || !Number.isFinite(delay)) return;
  const targetAccount = account || accountId('gemini');
  const now = Date.now();
  const resetsAt = (now + delay) / 1000;
  const { primary, secondary } = lastAntigravityWindows.get(agyKey(pool, targetAccount)) || {};
  const distance = (window) => window?.resetsAt == null ? Infinity : Math.abs(window.resetsAt - resetsAt);
  // The error names the reset but not the window. Use the provider's bucket clocks when they identify it.
  const weekly = pool === 'antigravityArgon' || primary?.windowMinutes === 10080 || delay > 5 * 3600_000
    || (distance(secondary) <= 120 && distance(secondary) < distance(primary));
  const windowMinutes = weekly ? 10080 : 300;
  remember(`agyLimit:${agyKey(pool, targetAccount)}`, { remaining: 0, used: 100, resetsAt, windowMinutes, windowLabel: weekly ? '7d' : '5h', recordedAt: now });
  republishQuotas();
}

/**
 * Any CLI's own "you've hit your limit" ends that pool's usage now, even while its usage file still reads the last
 * number (Claude's status cache, a Codex file written before the error): Auto then routes past it at once instead of
 * trying it again. Held until the reset the notice or the reading names, else UNKNOWN_RESET_HOLD_MS, then re-read.
 */
const UNKNOWN_RESET_HOLD_MS = 30 * 60 * 1000;
const AGENT_OF_POOL = { claude: 'claude', opus: 'claude', codex: 'codex', copilot: 'copilot', grok: 'grok' };
const limitKey = (pool, account?) => {
  if (Object.hasOwn(AGENT_OF_POOL, pool)) {
    const resolved = pool === 'codex' || pool === 'copilot' || pool === 'grok' ? (account || accountId(pool)) : DEFAULT_ACCOUNT;
    return `usageLimit:${scopedKey(pool, resolved)}`;
  }
  return `agyLimit:${agyKey(pool, account || accountId('gemini'))}`;
};
function recordUsageLimit(pool, { resetsAtMs = null, weekly = false, account = null } = {}) {
  if (!Object.hasOwn(AGENT_OF_POOL, pool) && !['gemini', 'antigravityClaudeGpt', 'antigravityArgon'].includes(pool)) return;
  const now = Date.now();
  const until = Number.isFinite(resetsAtMs) && resetsAtMs > now ? resetsAtMs : now + UNKNOWN_RESET_HOLD_MS;
  remember(limitKey(pool, account), { remaining: 0, used: 100, resetsAt: until / 1000, windowMinutes: weekly ? 10080 : 300, windowLabel: weekly ? '7d' : '5h', fromNotice: true, recordedAt: now });
  republishQuotas();
}
function withUsageLimit(pool, window) {
  const key = limitKey(pool);
  const limit = cache()[key];
  if (!limit || resetPassed(limit)) return window;
  const target = limit.windowMinutes === 10080 ? window?.secondary : window;
  if (liveReadingSupersedesLimit(target, limit)) {
    forget(key);
    return window;
  }
  if (limit.windowMinutes === 10080) return { ...(window || {}), secondary: { ...(window?.secondary || {}), ...limit } };
  return { ...(window || {}), ...limit, secondary: window?.secondary ?? null };
}

function withAntigravityLimit(pool, primary, secondary) {
  if (primary) lastAntigravityWindows.set(agyKey(pool), { primary, secondary });
  const key = `agyLimit:${agyKey(pool)}`;
  const limit = cache()[key];
  if (!limit || resetPassed(limit)) return primary && { ...primary, secondary };
  const target = (primary && primary.windowMinutes !== 10080 && limit.windowMinutes === 10080) ? secondary : primary;
  if (liveReadingSupersedesLimit(target, limit)) {
    forget(key);
    return primary && { ...primary, secondary };
  }
  if (primary && primary.windowMinutes !== 10080 && limit.windowMinutes === 10080) {
    return { ...primary, secondary: { ...secondary, ...limit } };
  }
  return { ...primary, ...limit, secondary };
}

// P16-M: the full window objects (used, remaining, resetsAt, windowMinutes),
// not just a percentage, so the launcher can draw 5h and 7d gauges with
// reset countdowns. `remaining`/`windowLabel` stay for the chat header.
function windowOf(raw, windowLabel, key?) {
  const live = raw && typeof raw.remaining === 'number'
    ? {
        remaining: raw.remaining,
        used: raw.used,
        resetsAt: raw.resetsAt ?? null,
        windowMinutes: raw.windowMinutes ?? null,
        windowLabel: raw.windowLabel || windowLabel,
        ...(raw.detail ? { detail: raw.detail } : {}),
        ...(raw.live === true ? { live: true } : {}),
        ...(typeof raw.observedAtMs === 'number' ? { observedAtMs: raw.observedAtMs } : {}),
      }
    : null;
  if (!key) return live && resetPassed(live) ? fresh(live) : live;
  // No reset time in the reading, and it is exactly what was remembered before whose reset has since passed: the same
  // stale number (a provider file that only updates when its CLI runs), so the window has rolled over.
  const known = cache()[key];
  const unchanged = live && live.resetsAt == null && known && resetPassed(known) && known.remaining === live.remaining;
  if (live && !unchanged && !resetPassed(live)) { remember(key, live); return live; }
  if (unchanged) return fresh(known);
  // Stale or missing: the last reading, reset by our own clock once its time has come.
  const cached = !live && cache()[key] ? { ...cache()[key], fromCache: true } : null;
  const last = live || cached || null;
  return last && resetPassed(last) ? fresh(last) : last;
}

// Grok Build reports three distinct states (finite including 0% exhausted, unlimited with hidden ring,
// and unavailable with an explicit reason); keep them cleanly separated instead of conflating null/0%.
function shapeGrokQuota(rawGrok, key) {
  if (rawGrok?.unlimited === true || rawGrok?.state === 'unlimited') {
    return {
      state: 'unlimited',
      unlimited: true,
      unavailable: false,
      exhausted: false,
      hideRing: true,
      remaining: null,
      used: null,
      remainingPercent: null,
      remainingFraction: null,
      resetsAt: null,
      windowMinutes: null,
      windowLabel: null,
      plan: rawGrok.plan || null,
      reason: null,
    };
  }
  if (rawGrok?.unavailable === true || rawGrok?.state === 'unavailable') {
    const base = {
      state: 'unavailable',
      unlimited: false,
      unavailable: true,
      exhausted: false,
      hideRing: false,
      remaining: null,
      used: null,
      remainingPercent: null,
      remainingFraction: null,
      resetsAt: null,
      windowMinutes: null,
      windowLabel: null,
      plan: rawGrok.plan || null,
      reason: rawGrok.reason || 'Grok usage is unavailable.',
    };
    const limited = withUsageLimit('grok', base);
    return limited?.fromNotice
      ? { ...limited, state: 'finite', unlimited: false, unavailable: false, exhausted: true, hideRing: false, remainingPercent: 0, remainingFraction: 0 }
      : base;
  }
  const rawFinite = rawGrok && typeof (rawGrok.remaining ?? rawGrok.remainingPercent) === 'number'
    ? {
        ...rawGrok,
        remaining: typeof rawGrok.remaining === 'number' ? rawGrok.remaining : rawGrok.remainingPercent,
        used: typeof rawGrok.used === 'number' ? rawGrok.used : (100 - (rawGrok.remaining ?? rawGrok.remainingPercent)),
      }
    : null;
  const win = windowOf(rawFinite, rawFinite?.windowLabel || 'quota', key);
  if (!win) {
    const limited = withUsageLimit('grok', null);
    return limited?.fromNotice
      ? { ...limited, state: 'finite', unlimited: false, unavailable: false, exhausted: true, hideRing: false, remainingPercent: 0, remainingFraction: 0, plan: null, reason: null }
      : null;
  }
  const secondary = rawGrok?.secondary ? windowOf(rawGrok.secondary, rawGrok.secondary.windowLabel || '7d') : null;
  const withLimit = withUsageLimit('grok', secondary ? { ...win, secondary } : win);
  const rem = typeof withLimit.remaining === 'number' ? withLimit.remaining : 0;
  const exhausted = rem <= 0 && !withLimit.assumedReset;
  return {
    ...withLimit,
    state: 'finite',
    unlimited: false,
    unavailable: false,
    exhausted,
    hideRing: false,
    remainingPercent: rem,
    remainingFraction: exhausted
      ? 0
      : (typeof rawGrok?.remainingFraction === 'number' && !withLimit.assumedReset && !withLimit.fromNotice
          ? rawGrok.remainingFraction
          : Number((rem / 100).toFixed(4))),
    plan: rawGrok?.plan || withLimit.detail?.plan || null,
    reason: null,
  };
}

// P17-B: Opus runs on the same Anthropic account, so its 5h window is
// Claude's; its 7d gauge is the account's Opus-only weekly cap when one is
// reported, else the all-models week.
function shapeQuotas(raw) {
  const account = accountId('gemini');
  // A reading taken for the previous account is dropped; the active account's remembered one stands in.
  const stale = raw?.antigravityAccount && raw.antigravityAccount !== account;
  const quotas = withClaudeLive(stale ? { ...raw, gemini: null, antigravityClaudeGpt: null, antigravityArgon: null } : raw || {});
  const claude = windowOf(quotas.claude, '5h', 'claude');
  // Remembered only for the 5h windows that gate scheduled tasks; a missing weekly/Opus cap means "none on this plan".
  const claudeWeekly = windowOf(quotas.claudeWeekly, '7d');
  const claudeOpus = windowOf(quotas.claudeOpus, '7d');
  const codexAccount = accountId('codex');
  const codexKey = scopedKey('codex', codexAccount);
  const codex = windowOf(quotas.codex, '5h', codexKey);
  const codexWeek = windowOf(quotas.codex?.secondary, '7d');
  // Forecast only, scoped to the account that supplied the reading. No booking
  // of speculative usage, no extra provider requests, no scheduler changes.
  const forecast = (key, window) => raw?.codexForecastAccount === codexAccount ? trackRecentBurn(key, window) : window;
  const gemini = windowOf(quotas.gemini, '5h', agyKey('gemini', account));
  const copilot = windowOf(quotas.copilot, 'month', scopedKey('copilot', accountId('copilot')));
  const grok = shapeGrokQuota(quotas.grok, scopedKey('grok', accountId('grok')));
  const antigravityClaudeGpt = windowOf(quotas.antigravityClaudeGpt, quotas.antigravityClaudeGpt?.windowMinutes === 10080 ? '7d' : '5h', agyKey('antigravityClaudeGpt', account));
  const antigravityArgon = windowOf(quotas.antigravityArgon, quotas.antigravityArgon?.windowMinutes === 10080 ? '7d' : '5h');
  const RESERVED_QUOTA_KEYS = new Set([
    'claude', 'claudeWeekly', 'claudeOpus', 'opus', 'codex', 'gemini', 'copilot', 'grok',
    'antigravityClaudeGpt', 'antigravityArgon', 'antigravityAccount', 'resetCredits', 'acp',
  ]);
  const shapedAcp = {};
  if (raw?.acp && typeof raw.acp === 'object') {
    for (const [agentId, entry] of Object.entries(raw.acp) as Array<[string, any]>) {
      if (!agentId || !entry || typeof entry !== 'object') continue;
      if (entry.available && typeof entry.remaining === 'number') {
        const win = windowOf(entry, entry.windowLabel || '5h');
        shapedAcp[agentId] = {
          ...(win || {}),
          agent: agentId,
          isAcp: true,
          available: true,
          reason: null,
          plan: entry.plan || null,
          source: entry.source || null,
          context: entry.context || null,
          sessionCost: entry.sessionCost || null,
          rateLimited: Boolean(entry.rateLimited),
          rateLimitDetail: entry.rateLimitDetail || null,
          rateLimitResetsAt: entry.rateLimitResetsAt ?? null,
        };
      } else {
        shapedAcp[agentId] = {
          agent: agentId,
          isAcp: true,
          available: false,
          reason: entry.reason || 'Quota not reported by provider',
          remaining: null,
          used: null,
          resetsAt: null,
          windowMinutes: null,
          windowLabel: null,
          context: entry.context || null,
          sessionCost: entry.sessionCost || null,
          rateLimited: Boolean(entry.rateLimited),
          rateLimitDetail: entry.rateLimitDetail || null,
          rateLimitResetsAt: entry.rateLimitResetsAt ?? null,
        };
      }
    }
  }
  const acpTopLevel = Object.fromEntries(
    Object.entries(shapedAcp).filter(([agentId]) => !RESERVED_QUOTA_KEYS.has(agentId))
  );
  return {
    claude: withUsageLimit('claude', claude && { ...claude, secondary: claudeWeekly }),
    claudeWeekly,
    claudeOpus,
    opus: withUsageLimit('opus', claude && { ...claude, secondary: claudeOpus || claudeWeekly }),
    codex: withUsageLimit('codex', codex && {
      ...forecast(codexKey + ':primary', codex),
      secondary: forecast(codexKey + ':secondary', codexWeek),
    }),
    gemini: withAntigravityLimit('gemini', gemini, windowOf(quotas.gemini?.secondary, '7d')),
    copilot: withUsageLimit('copilot', copilot),
    grok,
    antigravityClaudeGpt: withAntigravityLimit('antigravityClaudeGpt', antigravityClaudeGpt, windowOf(quotas.antigravityClaudeGpt?.secondary, '7d')),
    antigravityArgon: withAntigravityLimit('antigravityArgon', antigravityArgon, windowOf(quotas.antigravityArgon?.secondary, '7d')),
    ...acpTopLevel,
    ...(Object.keys(shapedAcp).length ? { acp: shapedAcp } : {}),
    // Google refuses the quota summary of an unverified account: only the Gemini limit can be read, so the rings say why the rest is blank.
    antigravityAccount: { id: account, label: accountLabel(), needsVerify: require('./antigravity-quota.ts').isBlocked(account) },
    ...(raw?.resetCredits ? { resetCredits: raw.resetCredits } : {}),
  };
}

/** Snapshot for the panel header: Claude 5h/7d, Codex 5h/7d, Antigravity 5h/7d (live language-server quota). */
async function readQuotas(sources) {
  return shapeQuotas(await getQuotas(sources));
}

/** Last polled snapshot when fresh within `maxAgeMs`, or null before the first read completes. */
function cachedQuotas(maxAgeMs) {
  const raw = rawCachedQuotas(maxAgeMs);
  return raw ? shapeQuotas(raw) : null;
}

/** Live updates from one shared poll, so gauges move as tokens are spent. */
function onDidChangeQuotas(listener) {
  return onRawQuotas((quotas) => listener(shapeQuotas(quotas), quotas));
}

/** Redraw every gauge from what is known now, then fetch fresh readings; used right after an account switch. */
function refreshQuotas() { republishQuotas(); void pollQuotas(); }

module.exports = { readQuotas, cachedQuotas, onDidChangeQuotas, shapeQuotas, recordClaudeUsage, claudeUsageAge, recordAntigravityLimit, recordUsageLimit, refreshQuotas, republishQuotas };
