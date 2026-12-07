'use strict';

// A pool of Google AI Studio API keys for Gemini 4 Neon, billed per token against each key's own spending cap.
// Keys live in SecretStorage only; this file keeps their labels, optional Google account link, automation opt-in,
// and a per-period ledger (what each key has spent, priced by api-cost.js). While the pool is on, a manual Neon turn
// runs `agy` with the key that has the most room left, and that key goes into that one process's environment only,
// never process.env, so billing-mode.js keeps warm-up pings off.

const crypto = require('node:crypto');

const DEFAULT_CAP_USD = 8;
const MIN_START_USD = 0.25; // never start a turn on a key with only pennies left
const WARN_AT = 0.7;
const MAX_KEYS = 8;
const MAX_LABEL = 40;
const UNPRICED_TURN_USD = 0.8; // charged when a turn reports no usable usage (median Neon turn, 2026-12-04), so a key never goes uncounted
const KEY_SHAPE = /^(?:AQ\.[A-Za-z0-9_-]{27,}|[A-Za-z0-9_-]{30,})$/;
const NEON = /^(?:gemini:)?gemini-4-neon(?:-|$)/i;

const round = (n) => Math.round(n * 10000) / 10000;
const secretName = (id) => `geminiApiKey.${id}`;

/** The model ids the pool pays for. Only Neon has a price in api-prices.js, so only Neon can be counted. */
const covers = (model) => NEON.test(String(model || ''));

/** Start of the ledger period containing `now`: Monday 00:00 local for a week, the 1st for a month. */
function periodStart(period, now) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (period === 'month') d.setDate(1);
  else d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

function periodEnd(period, now) {
  const d = periodStart(period, now);
  if (period === 'month') d.setMonth(d.getMonth() + 1);
  else d.setDate(d.getDate() + 7);
  return d;
}

class GeminiApiKeys {
  constructor({ store, secrets, now = Date.now, onChange = () => {} }) {
    Object.assign(this, { store, secrets, now, onChange });
    const saved = store.get() || {};
    this.enabled = saved.enabled === true;
    this.allowAutomation = saved.allowAutomation === true;
    this.capUsd = Number.isFinite(saved.capUsd) && saved.capUsd > 0 ? saved.capUsd : DEFAULT_CAP_USD;
    this.period = saved.period === 'month' ? 'month' : 'week';
    this.keys = (saved.keys || []).filter((k) => k?.id && typeof k.label === 'string').slice(0, MAX_KEYS);
    this.ledger = saved.ledger && typeof saved.ledger === 'object' ? saved.ledger : {}; // id -> { since, usd, turns, estimated }
    this.secretsCache = new Map(); // id -> key; filled by load(), so a turn can pick a key synchronously
    this.inflight = new Map(); // turnId -> { keyId, usd }
    this.recordedTurns = new Set(); // idempotent settlement guard per turnId
  }

  /** Reads every key from SecretStorage once at start-up. A key missing there (a cleared keychain) drops off the list. */
  async load() {
    const missing = [];
    for (const { id } of this.keys) {
      const key = await this.secrets.get(secretName(id));
      if (key) this.secretsCache.set(id, key); else missing.push(id);
    }
    if (missing.length) { this.keys = this.keys.filter((k) => !missing.includes(k.id)); await this.save(); }
    return this;
  }

  save() {
    const result = this.store.set({
      enabled: this.enabled, allowAutomation: this.allowAutomation,
      capUsd: this.capUsd, period: this.period, keys: this.keys, ledger: this.ledger,
    });
    this.onChange();
    return result;
  }

  since() { return periodStart(this.period, this.now()).toISOString(); }

  /** One key's row of the ledger for the current period; a row from an earlier period counts as empty. */
  row(id) {
    const row = this.ledger[id];
    return row && row.since === this.since() ? row : { since: this.since(), usd: 0, turns: 0, estimated: 0 };
  }

  spent(id) { return this.row(id).usd; }

  /** Total live in-flight spend reserved on `id`, optionally excluding one turnId (the caller's own turn). */
  inflightForKey(id, excludeTurnId = null) {
    let sum = 0;
    for (const [turnId, entry] of this.inflight) {
      if (entry.keyId === id && turnId !== excludeTurnId) sum += entry.usd;
    }
    return round(sum);
  }

  remaining(id, { includeInflight = true, excludeTurnId = null } = {}) {
    const busy = includeInflight ? this.inflightForKey(id, excludeTurnId) : 0;
    return Math.max(0, round(this.capUsd - this.spent(id) - busy));
  }

  reserve(keyId, turnId, initialUsd = 0) {
    if (!keyId || !turnId) return;
    this.inflight.set(turnId, { keyId, usd: Math.max(0, round(Number(initialUsd) || 0)) });
  }

  updateInflight(turnId, usd) {
    const entry = this.inflight.get(turnId);
    if (!entry) return;
    entry.usd = Math.max(entry.usd, round(Number(usd) || 0));
  }

  release(turnId) {
    if (turnId) this.inflight.delete(turnId);
  }

  async add(label, key, accountId = null) {
    const secret = String(key || '').trim();
    if (!KEY_SHAPE.test(secret)) return { ok: false, error: 'Enter the full Google AI Studio API key without spaces (AQ. or AIza).' };
    if (this.keys.length >= MAX_KEYS) return { ok: false, error: `At most ${MAX_KEYS} keys.` };
    const twin = [...this.secretsCache].find(([, value]) => value === secret);
    if (twin) return { ok: false, error: `This key is already in the pool as ${this.keys.find((k) => k.id === twin[0])?.label}.` };
    const id = `k${crypto.randomBytes(4).toString('hex')}`;
    const name = String(label || '').trim().slice(0, MAX_LABEL) || `Key ${this.keys.length + 1}`;
    const linked = typeof accountId === 'string' && accountId.trim() ? accountId.trim() : null;
    await this.secrets.store(secretName(id), secret);
    this.secretsCache.set(id, secret);
    this.keys.push({ id, label: name, hint: secret.slice(-4), ...(linked ? { accountId: linked } : {}) });
    if (this.keys.length === 1) this.enabled = true; // the first key is the user's request to use it
    await this.save();
    return { ok: true, id };
  }

  async remove(id) {
    if (!this.keys.some((k) => k.id === id)) return false;
    this.keys = this.keys.filter((k) => k.id !== id);
    delete this.ledger[id];
    this.secretsCache.delete(id);
    for (const [turnId, entry] of this.inflight) if (entry.keyId === id) this.inflight.delete(turnId);
    await this.secrets.delete(secretName(id));
    if (!this.keys.length) this.enabled = false;
    await this.save();
    return true;
  }

  async rename(id, label) {
    const key = this.keys.find((k) => k.id === id);
    const name = String(label || '').trim().slice(0, MAX_LABEL);
    if (!key || !name || key.label === name) return false;
    key.label = name;
    await this.save();
    return true;
  }

  async linkAccount(id, accountId) {
    const key = this.keys.find((k) => k.id === id);
    if (!key) return false;
    const next = typeof accountId === 'string' && accountId.trim() ? accountId.trim() : null;
    if (next) key.accountId = next;
    else delete key.accountId;
    await this.save();
    return true;
  }

  async setEnabled(on) { this.enabled = Boolean(on) && this.keys.length > 0; await this.save(); }
  async setAllowAutomation(on) { this.allowAutomation = Boolean(on); await this.save(); }

  async setCap(usd) {
    const value = Number(usd);
    if (!Number.isFinite(value) || value <= 0 || value > 1000) return false;
    this.capUsd = round(value);
    await this.save();
    return true;
  }

  async setPeriod(period) { this.period = period === 'month' ? 'month' : 'week'; await this.save(); }

  /** The key the next Neon turn uses: the one with the most room left (>= MIN_START_USD when cap permits), or null. */
  pick({ excludeId = null } = {}) {
    const floor = Math.min(MIN_START_USD, this.capUsd);
    let best = null;
    for (const { id, label } of this.keys) {
      if (excludeId && id === excludeId) continue;
      const key = this.secretsCache.get(id);
      const left = this.remaining(id);
      if (key && left >= floor && (!best || left > best.left)) best = { id, label, key, left };
    }
    return best;
  }

  /**
   * What a turn on `model` does:
   * - `{ use: false }` when the pool is off, doesn't cover `model`, `skipApiKey` is set, or an automated turn runs with `allowAutomation` off.
   * - `{ use: true, id, label, key, left, capUsd }` with the selected key.
   * - `{ use: false, blocked, resetsAt, capUsd, period }` when every key is at its cap on a manual turn (asks before falling back).
   * - `{ use: false, fallbackNotice, resetsAt }` when every key is capped on an automated turn (falls back to subscription quietly).
   */
  plan(model, { source = 'manual', skipApiKey = false, keyId = null } = {}) {
    if (skipApiKey || !this.enabled || !this.keys.length || !covers(model)) return { use: false };
    const isAutomated = source !== 'manual';
    if (isAutomated && !this.allowAutomation) return { use: false };
    const resets = periodEnd(this.period, this.now());
    const resetsAt = resets.toISOString();
    if (keyId) {
      const target = this.keys.find((k) => k.id === keyId);
      const secret = target && this.secretsCache.get(keyId);
      const left = target ? this.remaining(keyId) : 0;
      const floor = Math.min(MIN_START_USD, this.capUsd);
      if (target && secret && left >= floor) return { use: true, id: target.id, label: target.label, key: secret, left, capUsd: this.capUsd };
    }
    const key = this.pick();
    if (key) return { use: true, id: key.id, label: key.label, key: key.key, left: key.left, capUsd: this.capUsd };
    if (isAutomated) {
      return { use: false, fallbackNotice: 'Ran on subscription: every Gemini API key reached its cap.', resetsAt };
    }
    return {
      use: false,
      resetsAt,
      capUsd: this.capUsd,
      period: this.period,
      blocked: `Every Gemini API key has reached its $${this.capUsd} cap this ${this.period}. The caps reset ${resets.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}.`,
    };
  }

  /**
   * Adds a finished or stopped turn's cost to its key, idempotent by `turnId`.
   * `usd` null/0 (no usable usage) is charged at UNPRICED_TURN_USD ($0.80) and marked estimated.
   */
  async record(id, usd, { turnId = null, estimated = false } = {}) {
    if (turnId) {
      this.release(turnId);
      if (this.recordedTurns.has(turnId)) return null;
      this.recordedTurns.add(turnId);
      if (this.recordedTurns.size > 500) {
        const first = this.recordedTurns.values().next().value;
        this.recordedTurns.delete(first);
      }
    }
    if (!this.keys.some((k) => k.id === id)) return null;
    const row = { ...this.row(id) };
    const guessed = !(usd > 0);
    const amount = round(guessed ? UNPRICED_TURN_USD : usd);
    row.usd = round(row.usd + amount);
    row.turns += 1;
    if (guessed || estimated) row.estimated = (row.estimated || 0) + 1;
    this.ledger[id] = row;
    await this.save();
    return { id, usd: amount, estimated: guessed || Boolean(estimated), spentUsd: row.usd, capUsd: this.capUsd };
  }

  /** The Settings card's actions. */
  async act({ op, id, label, key, accountId, on, usd, period } = {}) {
    if (op === 'add') return this.add(label, key, accountId);
    if (op === 'remove') return { ok: await this.remove(id) };
    if (op === 'rename') return { ok: await this.rename(id, label) };
    if (op === 'link') return { ok: await this.linkAccount(id, accountId) };
    if (op === 'enable') return { ok: (await this.setEnabled(on), true) };
    if (op === 'allowAutomation') return { ok: (await this.setAllowAutomation(on), true) };
    if (op === 'cap') return (await this.setCap(usd)) ? { ok: true } : { ok: false, error: 'Enter a cap in dollars, for example 8.' };
    if (op === 'period') return { ok: (await this.setPeriod(period), true) };
    return { ok: false };
  }

  snapshot() {
    const now = this.now();
    const byAccount = {};
    const keys = this.keys.map(({ id, label, hint, accountId }) => {
      const spentUsd = this.spent(id);
      const remainingUsd = this.remaining(id, { includeInflight: false });
      const ratio = spentUsd / this.capUsd;
      const state = remainingUsd < Math.min(MIN_START_USD, this.capUsd) || ratio >= 1 ? 'capped' : ratio >= WARN_AT ? 'warn' : 'ok';
      if (accountId) {
        const cur = byAccount[accountId] || { remainingUsd: 0, spentUsd: 0, capUsd: 0, count: 0, state: 'ok' };
        cur.remainingUsd = round(cur.remainingUsd + remainingUsd);
        cur.spentUsd = round(cur.spentUsd + spentUsd);
        cur.capUsd = round(cur.capUsd + this.capUsd);
        cur.count += 1;
        byAccount[accountId] = cur;
      }
      return {
        id, label, hint: hint || '', ...(accountId ? { accountId } : {}),
        spentUsd: round(spentUsd), remainingUsd: round(remainingUsd), capUsd: this.capUsd,
        turns: this.row(id).turns, estimated: this.row(id).estimated || 0, state,
      };
    });
    for (const acc of Object.values(byAccount)) {
      const ratio = acc.capUsd > 0 ? acc.spentUsd / acc.capUsd : 1;
      acc.state = acc.remainingUsd < Math.min(MIN_START_USD, this.capUsd) || ratio >= 1 ? 'capped' : ratio >= WARN_AT ? 'warn' : 'ok';
    }
    const spentUsd = round(keys.reduce((sum, k) => sum + k.spentUsd, 0));
    const budgetUsd = round(this.capUsd * keys.length);
    const remainingUsd = round(keys.reduce((sum, k) => sum + k.remainingUsd, 0));
    const unlinkedRemainingUsd = round(keys.filter((k) => !k.accountId).reduce((sum, k) => sum + k.remainingUsd, 0));
    return {
      enabled: this.enabled, allowAutomation: this.allowAutomation, capUsd: this.capUsd, period: this.period,
      resetsAt: periodEnd(this.period, now).toISOString(), keys, byAccount,
      spentUsd, budgetUsd, remainingUsd, unlinkedRemainingUsd,
    };
  }
}

let current = null;
const setCurrent = (instance) => { current = instance; };
const getCurrent = () => current;

module.exports = { GeminiApiKeys, covers, periodStart, periodEnd, setCurrent, getCurrent, DEFAULT_CAP_USD, MIN_START_USD, UNPRICED_TURN_USD, MAX_KEYS };
