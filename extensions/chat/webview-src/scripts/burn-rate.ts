// Average pace in the current quota window. Pure, shared by the rail and tests.
(function (root) {
  'use strict';
  const HOUR_MS = 3600000;
  const MIN_SAMPLE_MS = 120000;
  const MAX_LOOKBACK_MS = 480000;
  const MAX_AGE_MS = 120000;

  // Provider readings (not agent counts) drive the forecast. One rounded
  // percentage point can be quantization noise; use the conservative delta.
  function createRecentTracker() {
    const history = new Map();
    return (key, quota, now = Date.now()) => {
      const at = quota?.observedAtMs;
      const remaining = quota?.remaining;
      const reset = quota?.resetsAt * 1000;
      const windowMs = quota?.windowMinutes * 60000;
      if (!key || quota?.stale || quota?.assumedReset || quota?.fromCache || quota?.fromNotice ||
          !Number.isFinite(remaining) || remaining < 0 || remaining > 100 ||
          !Number.isFinite(reset) || reset <= now || !(windowMs > 0) ||
          !Number.isFinite(at) || at > now || at < reset - windowMs || now - at > MAX_AGE_MS) return quota;
      let state = history.get(key);
      // Do not allow late responses from a previous window to replace the current one.
      if (state && at < state.samples.at(-1).at) return quota;
      if (!state || state.reset !== reset || state.windowMs !== windowMs) {
        state = { reset, windowMs, samples: [] };
        if (history.size >= 32 && !history.has(key)) history.delete(history.keys().next().value);
        history.set(key, state);
      }
      const last = state.samples.at(-1);
      if (last && last.at === at && last.remaining !== remaining) return quota;
      if (last && remaining > last.remaining) state.samples = []; // reset credit / corrected reading
      if (!last || last.at !== at) state.samples.push({ at, remaining });
      state.samples = state.samples.filter((s) => at - s.at <= MAX_LOOKBACK_MS).slice(-128);
      const anchor = state.samples[0];
      const elapsed = at - anchor.at;
      const drop = anchor.remaining - remaining - 1;
      if (elapsed < MIN_SAMPLE_MS || drop <= 0) return quota;
      return { ...quota, recentBurn: { perHour: drop * HOUR_MS / elapsed, observedAtMs: at } };
    };
  }
  function estimate(quota, now = Date.now()) {
    if (!quota || quota.stale || quota.assumedReset ||
        !Number.isFinite(quota.remaining) || !Number.isFinite(quota.resetsAt) ||
        !(quota.windowMinutes > 0)) return null;
    const reset = quota.resetsAt * 1000;
    const elapsed = now - (reset - quota.windowMinutes * 60000);
    if (reset <= now || elapsed < 60000) return null;
    const remaining = Math.max(0, Math.min(100, quota.remaining));
    const spent = 100 - remaining;
    if (spent === 0) return null;
    const recent = quota.recentBurn;
    const age = now - recent?.observedAtMs;
    const recentRate = age >= 0 && age <= MAX_AGE_MS && Number.isFinite(recent?.perHour) ? recent.perHour : 0;
    const perHour = Math.max(spent * HOUR_MS / elapsed, recentRate);
    const minutesLeft = remaining / perHour * 60;
    return { perHour, minutesLeft, resetsFirst: minutesLeft * 60000 >= reset - now };
  }
  // 95 -> "1h 35m", 40 -> "40m", 3000 -> "2d 2h"
  function duration(minutes) {
    const total = Math.max(1, Math.round(minutes));
    const days = Math.floor(total / 1440), hours = Math.floor(total % 1440 / 60), mins = total % 60;
    if (days) return `${days}d${hours ? ` ${hours}h` : ''}`;
    return hours ? `${hours}h${mins ? ` ${mins}m` : ''}` : `${mins}m`;
  }
  function describe(quota, now = Date.now()) {
    const burn = estimate(quota, now);
    if (!burn) return 'Measuring burn rate…';
    if (burn.minutesLeft === 0) return 'Usage exhausted';
    const rate = `${Number(burn.perHour.toFixed(1))}%/h`;
    return burn.resetsFirst ? `Lasts until reset · ${rate}` : `≈ ${duration(burn.minutesLeft)} left · ${rate}`;
  }
  const api = { estimate, describe, duration, createRecentTracker };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.burnRate = api;
})(typeof window === 'object' ? window : globalThis);
