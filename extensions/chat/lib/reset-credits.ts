'use strict';

// Usage resets you hold across providers (a reset restores a spent window early, and unused ones expire), kept so they
// are not missed while you are away from the provider's own app. Codex reports its credits, so those are synced on every
// live read; other providers have no source, so you add theirs by hand. Alerts (2 days to expiry, a nearly spent week
// with a reset in hand) are decided here and shown once each.

const DAY_MS = 86_400_000;
const EXPIRY_WARN_MS = 2 * DAY_MS;
const WEEK_LOW_LEFT = 10; // percent left that counts as "almost out"
const WEEK_MIN_LEFT_MS = 3 * DAY_MS;
const NOTIFIED_KEEP_MS = 30 * DAY_MS;

const PROVIDERS = Object.freeze({ codex: 'Codex', claude: 'Claude', groq: 'Groq', grok: 'Grok', antigravity: 'Antigravity', gemini: 'Gemini', copilot: 'Copilot', other: 'Other' });
const providerName = (id) => PROVIDERS[id] || PROVIDERS.other;

const clean = (state) => ({
  credits: Array.isArray(state?.credits) ? state.credits.filter((credit) => credit && credit.id && credit.provider) : [],
  notified: state?.notified && typeof state.notified === 'object' ? state.notified : {},
});
const live = (credit, now) => credit.expiresAt == null || credit.expiresAt * 1000 > now;
const byExpiry = (a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity) || a.provider.localeCompare(b.provider);

/** `store` is `{ get(), set(state) }`, e.g. over the extension's globalState. */
class ResetCredits {
  store: any;
  now: () => number;
  constructor({ store, now = () => Date.now() }) {
    this.store = store;
    this.now = now;
  }

  read() { return clean(this.store.get()); }

  write(state) {
    const now = this.now();
    const notified = Object.fromEntries(Object.entries(state.notified).filter(([, at]) => now - (at as number) < NOTIFIED_KEEP_MS));
    this.store.set({ credits: state.credits.filter((credit) => live(credit, now)), notified });
  }

  /** Unexpired credits, soonest expiry first. */
  list() {
    const now = this.now();
    return this.read().credits.filter((credit) => live(credit, now)).sort(byExpiry);
  }

  /** Replace what a provider reports (credits it no longer lists were redeemed). `null` means no reading: keep what is stored. */
  sync(provider, rows) {
    if (!Array.isArray(rows)) return false;
    const state = this.read();
    const next = rows.map((row) => ({ ...row, provider, source: 'synced' }));
    const before = JSON.stringify(state.credits.filter((credit) => credit.provider === provider && credit.source !== 'manual'));
    if (before === JSON.stringify(next)) return false;
    state.credits = [...state.credits.filter((credit) => credit.provider !== provider || credit.source === 'manual'), ...next];
    this.write(state);
    return true;
  }

  /** @param {{ provider: string, title?: string, expiresAt?: number|null }} entry expiresAt is in seconds. */
  addManual({ provider, title, expiresAt }) {
    const state = this.read();
    const id = `manual-${this.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const credit = {
      id, provider: PROVIDERS[provider] ? provider : 'other', source: 'manual',
      title: String(title || '').trim().slice(0, 80) || `${providerName(provider)} usage reset`,
      description: '', grantedAt: Math.floor(this.now() / 1000), expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? Math.floor(expiresAt) : null,
    };
    state.credits.push(credit);
    this.write(state);
    return credit;
  }

  /** Only hand-added entries can be removed; synced ones go when the provider stops listing them. */
  remove(id) {
    const state = this.read();
    const kept = state.credits.filter((credit) => credit.id !== id || credit.source !== 'manual');
    if (kept.length === state.credits.length) return false;
    state.credits = kept;
    this.write(state);
    return true;
  }

  /** Alerts not yet shown; they count as shown from this call on, so each appears once. */
  takeAlerts(quotas) {
    const state = this.read();
    const now = this.now();
    const due = dueAlerts({ credits: this.list(), quotas, now, notified: state.notified });
    if (!due.length) return [];
    for (const alert of due) state.notified[alert.key] = now;
    this.write(state);
    return due;
  }
}

// The weekly window of each provider that reports one.
const emptiest = (...windows) => windows.filter((w) => typeof w?.remaining === 'number' && w.resetsAt != null).sort((a, b) => a.remaining - b.remaining)[0] || null;
const weeklyWindow = (quotas, provider) => ({
  codex: quotas?.codex?.secondary, claude: quotas?.claudeWeekly, gemini: quotas?.gemini?.secondary,
  antigravity: emptiest(quotas?.gemini?.secondary, quotas?.antigravityClaudeGpt?.secondary),
})[provider] || null;

function span(ms) {
  const hours = Math.max(1, Math.round(ms / 3_600_000));
  return hours >= 48 ? `${Math.round(hours / 24)} days` : hours >= 24 ? `1 day` : `${hours} h`;
}

/** Pure: what to tell the user now. `notified` maps alert keys already shown. */
function dueAlerts({ credits, quotas, now, notified = {} }) {
  const alerts = [];
  for (const credit of credits) {
    if (credit.expiresAt == null) continue;
    const left = credit.expiresAt * 1000 - now;
    const key = `expiring:${credit.id}`;
    if (left > 0 && left <= EXPIRY_WARN_MS && !notified[key]) alerts.push({ key, kind: 'expiring', provider: credit.provider, text: `A ${providerName(credit.provider)} usage reset expires in ${span(left)}.` });
  }
  for (const provider of new Set(credits.map((credit) => credit.provider))) {
    const week = weeklyWindow(quotas, provider);
    if (!week || typeof week.remaining !== 'number' || week.resetsAt == null) continue;
    const toReset = week.resetsAt * 1000 - now;
    const key = `weekly-low:${provider}:${week.resetsAt}`;
    if (week.remaining <= WEEK_LOW_LEFT && toReset >= WEEK_MIN_LEFT_MS && !notified[key]) {
      alerts.push({ key, kind: 'weekly-low', provider, text: `${providerName(provider)} weekly usage is nearly spent (${week.remaining}% left) with ${span(toReset)} to go. You have a reset you could use.` });
    }
  }
  return alerts;
}

module.exports = { ResetCredits, dueAlerts, providerName, PROVIDERS };
