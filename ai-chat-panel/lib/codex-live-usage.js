'use strict';

// Codex's account usage read live from its app server (`account/rateLimits/read`). The session logs only change when a
// turn runs, so a usage reset redeemed on the website or in the Codex app stays invisible there: the gauge kept saying
// "0% left" and nothing could start. This read also lists the earned reset credits with their expiry.
// Every failure (no CLI, signed out, older CLI without the method) is "no reading"; callers then use the logs.

const { CodexAppServer } = require('./codex-app-server.js');
const { accountEnv } = require('./provider-accounts.js');

const FRESH_MS = 60_000;
const EXHAUSTED_FRESH_MS = 10_000; // a dry window is the one a reset changes, so look often
const RETRY_MS = 5 * 60_000;
const READ_TIMEOUT_MS = 8_000;

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

function toWindow(window) {
  const used = finite(window?.usedPercent);
  if (used === null) return null;
  const clamped = Math.round(Math.min(100, Math.max(0, used)));
  return { used: clamped, remaining: 100 - clamped, windowMinutes: finite(window.windowDurationMins), resetsAt: finite(window.resetsAt) };
}

function toCredits(summary) {
  if (!summary) return null;
  const rows = Array.isArray(summary.credits)
    ? summary.credits.filter((credit) => credit?.status === 'available' && credit.id)
      .map((credit) => ({ id: String(credit.id), title: credit.title || 'Codex usage reset', description: credit.description || '', grantedAt: finite(credit.grantedAt), expiresAt: finite(credit.expiresAt) }))
    : [];
  // Only the count is known: show one undated row per credit rather than hiding them.
  for (let index = rows.length; index < (finite(summary.availableCount) || 0) && !Array.isArray(summary.credits); index += 1) {
    rows.push({ id: `codex-undetailed-${index}`, title: 'Codex usage reset', description: '', grantedAt: null, expiresAt: null });
  }
  return rows;
}

/** One `account/rateLimits/read` reply as the shape quota-sources uses for Codex, plus the reset credits. */
function parseCodexLive(reply, now = Date.now()) {
  const snapshot = reply?.rateLimitsByLimitId?.codex || reply?.rateLimits;
  const primary = toWindow(snapshot?.primary);
  if (!primary || primary.windowMinutes === null || primary.resetsAt === null) return null;
  const secondary = toWindow(snapshot.secondary);
  return {
    ...primary,
    secondary: secondary && secondary.windowMinutes !== null && secondary.resetsAt !== null ? secondary : null,
    observedAt: new Date(now).toISOString(),
    observedAtMs: now,
    planType: snapshot.planType ?? null,
    source: 'codex app-server',
    resetCredits: toCredits(reply.rateLimitResetCredits),
  };
}

const exhausted = (usage, now) => [usage, usage?.secondary].some((window) => window && window.remaining <= 1 && window.resetsAt * 1000 > now);

async function fetchLive({ now, env = accountEnv('codex') }) {
  const server = new CodexAppServer({ env: { ...process.env, ...env }, timeoutMs: READ_TIMEOUT_MS });
  server.on('error', () => {});
  try {
    return parseCodexLive(await server.request('account/rateLimits/read', null), now);
  } finally {
    server.dispose();
  }
}

let cached = null; // { at, value, key }
let inflight = null; // { key, promise }

/**
 * The live Codex reading, or null. `read` is for tests. Cached for a minute (ten seconds while a window is dry,
 * five minutes after a failure), and `force` skips the cache.
 */
async function readCodexLiveUsage({ read = fetchLive, now = Date.now(), force = false } = {}) {
  const key = JSON.stringify(accountEnv('codex'));
  const ttl = cached?.value ? (exhausted(cached.value, now) ? EXHAUSTED_FRESH_MS : FRESH_MS) : RETRY_MS;
  if (!force && cached?.key === key && now - cached.at < ttl) return cached.value;
  if (!inflight || inflight.key !== key) {
    const entry = { key, promise: null };
    entry.promise = (async () => {
      let value = null;
      try { value = await read({ now }); } catch { /* no CLI, signed out, or too old: no reading */ }
      if (inflight === entry) cached = { at: now, value, key };
      return value;
    })().finally(() => { if (inflight === entry) inflight = null; });
    inflight = entry;
  }
  return inflight.promise;
}

const resetCodexLiveCache = () => { cached = null; inflight = null; };

module.exports = { readCodexLiveUsage, parseCodexLive, resetCodexLiveCache, fetchLive };
