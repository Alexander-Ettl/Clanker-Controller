'use strict';

// "Show usage" on an account pill: how much is left on one account, read without switching to it. The active account
// uses the same readers as the usage rings; another one gets a one-off read under its own profile (its own token, its
// own home), which is closed again straight after. Nothing here signs in, refreshes a second token or changes the
// active account.
const { DEFAULT } = require('./provider-accounts.ts');
const { readQuotaOnce, fetchQuotaSummary } = require('./antigravity-quota.ts');
const { parseAntigravityQuota } = require('./quota-sources.ts');
const { readCodexLiveUsage, fetchLive } = require('./codex-live-usage.ts');
const { readCopilotUsage, fetchCopilotUsage, copilotLogin } = require('./copilot-usage.ts');
const { readGrokUsage, fetchGrokUsage } = require('./grok-usage.ts');

const SUPPORTED = new Set(['gemini', 'codex', 'copilot', 'grok']);
const span = (minutes) => (minutes >= 40000 ? 'This month' : minutes >= 7 * 1440 - 60 ? 'Weekly' : minutes >= 1440 ? `${Math.round(minutes / 1440)}-day` : `${Math.round(minutes / 60)}-hour`);
const spanFor = (usage) => {
  if (usage.windowLabel === 'month') return 'This month';
  if (usage.windowLabel === '7d') return 'Weekly';
  if (usage.windowLabel === '24h') return 'Daily';
  if (typeof usage.windowMinutes === 'number' && usage.windowMinutes > 0) return span(usage.windowMinutes);
  return usage.windowLabel && usage.windowLabel !== 'quota' ? usage.windowLabel : 'Allowance';
};
const row = (group, usage) => (usage && typeof usage.remaining === 'number' ? { group, span: spanFor(usage), remaining: usage.remaining, resetsAt: usage.resetsAt ?? null } : null);

function geminiWindows(data) {
  const rows = [];
  for (const [name, group] of [['Gemini models', 'Gemini Models'], ['Claude and GPT models', 'Claude'], ['Gemini 4 Argon', 'Gemini 4 Argon']]) {
    const quota = parseAntigravityQuota(data, group);
    if (!quota) continue;
    rows.push(row(name, quota.primary), row(name, quota.secondary));
  }
  return rows.filter(Boolean);
}

/**
 * { windows: [{ group, span, remaining (percent left), resetsAt (unix s | null) }], plan } for one account, or
 * { error } with a reason the card can show. `deps` is for tests.
 */
async function readAccountUsage({ agent, manager, id }: Record<string, any>, deps: Record<string, any> = {}) {
  const { quotaOnce = readQuotaOnce, quotaActive = fetchQuotaSummary, codexOnce = fetchLive, codexActive = readCodexLiveUsage,
    copilotOnce = fetchCopilotUsage, copilotActive = readCopilotUsage,
    grokOnce = fetchGrokUsage, grokActive = readGrokUsage } = deps;
  if (!SUPPORTED.has(agent)) return { error: 'This CLI does not report its usage to Clanker.' };
  if (!manager?.has(id)) return { error: 'This account is no longer on the list.' };
  const active = manager.active === id;
  try {
    if (agent === 'gemini') {
      const data = active ? (await quotaActive())?.data : await quotaOnce({ account: id, env: manager.envOf(id) });
      const windows = data ? geminiWindows(data) : [];
      return windows.length ? { windows } : { error: 'Antigravity did not report usage for this account.' };
    }
    if (agent === 'codex') {
      const usage = active ? await codexActive({ force: true }) : await codexOnce({ now: Date.now(), env: manager.envOf(id) });
      if (!usage) return { error: 'Codex did not report usage. Is this account signed in?' };
      return { windows: [row('Codex', usage), row('Codex', usage.secondary)].filter(Boolean), plan: usage.planType || '' };
    }
    if (agent === 'grok') {
      const usage = active ? await grokActive({ force: true }) : await grokOnce({ env: manager.envOf(id) });
      if (!usage || usage.unavailable) {
        return {
          unavailable: true,
          unlimited: false,
          error: usage?.reason || 'Grok did not report usage for this account.',
          ...(usage?.plan ? { plan: usage.plan } : {}),
        };
      }
      if (usage.unlimited) {
        return {
          unlimited: true,
          unavailable: false,
          windows: [],
          plan: usage.plan || '',
        };
      }
      return {
        unlimited: false,
        unavailable: false,
        exhausted: Boolean(usage.exhausted || usage.remaining === 0),
        windows: [row(usage.detail?.what ? `Grok ${usage.detail.what}` : 'Grok', usage), row('Grok', usage.secondary)].filter(Boolean),
        plan: usage.plan || usage.detail?.plan || '',
      };
    }
    const login = copilotLogin(undefined, manager.identityDir(id));
    if (!login) return { error: 'This Copilot account is not signed in.' };
    const usage = active ? await copilotActive({ login }) : await copilotOnce({ login });
    if (!usage) return { error: `No usage for ${login}. Clanker reads it with the GitHub CLI: run "gh auth login" for this account.` };
    return { windows: [row(usage.detail?.what ? `Copilot ${usage.detail.what}` : 'Copilot', usage)], plan: usage.detail?.plan || '' };
  } catch (error) {
    return { error: String(error?.message || error) || 'Usage could not be read.' };
  }
}

// One read per account at a time: a second click while it loads waits for the same answer.
const inflight = new Map();
function accountUsage(request, deps) {
  const key = `${request.agent}:${request.id}`;
  if (!inflight.has(key)) inflight.set(key, readAccountUsage(request, deps).finally(() => inflight.delete(key)));
  return inflight.get(key);
}

module.exports = { accountUsage, readAccountUsage, geminiWindows, SUPPORTED, DEFAULT };
