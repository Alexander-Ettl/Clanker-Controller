// @ts-check
'use strict';

// Dual-layer Google-side Spend Cap & billing reconciliation helpers for Gemini API keys.
//
// Google Cloud Billing does not expose a lightweight REST "current credit balance" endpoint
// without BigQuery Billing Export, so Clanker Controller combines:
//   1. Exact per-call token accounting priced against Google's own live pricing page (instant <1s stop).
//   2. Optional server-side Google Cloud Billing Spend Cap Budgets (`billingbudgets.googleapis.com/v1`,
//      `spendCap.inputState = "CONFIGURED"`) scoped strictly to the Gemini API service
//      (`generativelanguage.googleapis.com`, Service ID `AEFD-7695-64FA`).
//   3. Exact calibration from Google AI Studio's displayed credit balance (USD or EUR ratio).

const { execFile } = require('node:child_process');

const GEMINI_API_SERVICE = 'services/AEFD-7695-64FA';
const BILLING_BUDGETS_API = 'https://billingbudgets.googleapis.com/v1';
const AI_STUDIO_SPEND_URL = 'https://aistudio.google.com/spend';
const GCP_BUDGETS_URL = 'https://console.cloud.google.com/billing/budgets';
const DEFAULT_CREDIT_USD = 10;

const round = (/** @type {number} */ n) => Math.round(n * 10000) / 10000;

/**
 * Converts either a direct USD spent amount OR a remaining-of-total credit pair (e.g. 4.74 € of 9.11 €
 * for a $10 Google Developer Program credit) into an exact USD spent figure without guessing FX rates.
 * @param {{ spentUsd?: number, remainingAmount?: number, creditTotal?: number, creditTotalUsd?: number }} input
 * @returns {number | null}
 */
function computeCalibratedSpentUsd({ spentUsd, remainingAmount, creditTotal, creditTotalUsd = DEFAULT_CREDIT_USD } = {}) {
  const direct = Number(spentUsd);
  if (Number.isFinite(direct) && direct >= 0) return round(direct);
  const rem = Number(remainingAmount);
  const tot = Number(creditTotal);
  const usdTot = Number(creditTotalUsd);
  if (Number.isFinite(rem) && Number.isFinite(tot) && tot > 0 && rem >= 0 && rem <= tot && Number.isFinite(usdTot) && usdTot > 0) {
    return round(((tot - rem) / tot) * usdTot);
  }
  return null;
}

/**
 * Normalizes a billing account resource name (`billingAccounts/XXXXXX-XXXXXX-XXXXXX`).
 * @param {string} raw
 */
function normalizeBillingAccount(raw) {
  const clean = String(raw || '').trim().replace(/^billingAccounts\//i, '');
  return /^[A-Z0-9]{6}-[A-Z0-9]{6}-[A-Z0-9]{6}$/i.test(clean) ? `billingAccounts/${clean.toUpperCase()}` : null;
}

/**
 * Normalizes a GCP project resource name (`projects/<id-or-number>`).
 * @param {string} raw
 */
function normalizeProject(raw) {
  const clean = String(raw || '').trim().replace(/^projects\//i, '');
  return /^[a-z0-9][a-z0-9-]{2,62}$/i.test(clean) ? `projects/${clean}` : null;
}

/**
 * Builds a Cloud Billing Budgets v1 Spend Cap payload scoped strictly to Gemini API (`generativelanguage.googleapis.com`).
 * Per Google Cloud Billing Budgets API rules, `spendCap` requires `calendarPeriod: 'MONTH'` and
 * `creditTypesTreatment: 'EXCLUDE_ALL_CREDITS'`.
 * @param {{ projectId: string, capUsd: number, displayName?: string }} opts
 */
function buildSpendCapBudget({ projectId, capUsd, displayName = 'Clanker Controller Gemini API Spend Cap' }) {
  const project = normalizeProject(projectId);
  if (!project) throw new Error('Enter a valid Google Cloud project ID (for example my-gemini-project).');
  const amount = Number(capUsd);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10000) throw new Error('Enter a spend cap between $1 and $10,000.');
  const whole = Math.floor(amount);
  const nanos = Math.round((amount - whole) * 1e9);
  return {
    displayName: String(displayName || 'Clanker Controller Gemini API Spend Cap').slice(0, 60),
    budgetFilter: {
      projects: [project],
      services: [GEMINI_API_SERVICE],
      creditTypesTreatment: 'EXCLUDE_ALL_CREDITS',
      calendarPeriod: 'MONTH',
    },
    amount: {
      specifiedAmount: {
        currencyCode: 'USD',
        units: String(whole),
        ...(nanos ? { nanos } : {}),
      },
    },
    spendCap: {
      inputState: 'CONFIGURED',
    },
  };
}

/**
 * Finds an existing Gemini API spend-cap budget for `projectId` in a `budgets.list` response.
 * @param {Array<Record<string, any>>} budgets
 * @param {string} projectId
 */
function findGeminiSpendCapBudget(budgets, projectId) {
  const project = normalizeProject(projectId);
  if (!project || !Array.isArray(budgets)) return null;
  for (const budget of budgets) {
    const filter = budget?.budgetFilter || {};
    const projects = Array.isArray(filter.projects) ? filter.projects : [];
    const services = Array.isArray(filter.services) ? filter.services : [];
    const matchesProject = projects.includes(project) || projects.includes(project.replace(/^projects\//, ''));
    const matchesGemini = services.includes(GEMINI_API_SERVICE);
    if (!matchesProject || !matchesGemini || !budget.spendCap) continue;
    const spec = budget.amount?.specifiedAmount || {};
    const capUsd = round((Number(spec.units) || 0) + (Number(spec.nanos) || 0) / 1e9);
    return {
      name: String(budget.name || ''),
      displayName: String(budget.displayName || ''),
      capUsd: capUsd > 0 ? capUsd : null,
      inputState: String(budget.spendCap.inputState || ''),
      outputState: String(budget.spendCap.outputState || budget.spendCap.inputState || 'CONFIGURED'),
      reconciling: Boolean(budget.spendCap.reconciling),
    };
  }
  return null;
}

/**
 * Runs a short non-interactive `gcloud` command, resolving stdout or null on error/timeout.
 * @param {string[]} args
 * @param {{ execImpl?: typeof execFile, timeoutMs?: number }} [opts]
 * @returns {Promise<string | null>}
 */
function runGcloud(args, { execImpl = execFile, timeoutMs = 6000 } = {}) {
  const bin = process.platform === 'win32' ? 'gcloud.cmd' : 'gcloud';
  return new Promise((resolve) => {
    try {
      execImpl(bin, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
        if (err) resolve(null);
        else resolve(String(stdout || '').trim());
      });
    } catch {
      resolve(null);
    }
  });
}

/**
 * Checks whether `gcloud` CLI is installed and authenticated, plus default project/billing account if set.
 * Never throws.
 * @param {{ execImpl?: typeof execFile }} [opts]
 */
async function probeGcloud({ execImpl = execFile } = {}) {
  const account = await runGcloud(['auth', 'list', '--filter=status:ACTIVE', '--format=value(account)'], { execImpl });
  if (!account) return { available: false, account: null, projectId: null, billingAccount: null };
  const projectId = await runGcloud(['config', 'get-value', 'project'], { execImpl });
  let billingAccount = null;
  if (projectId && projectId !== '(unset)') {
    const raw = await runGcloud(['billing', 'projects', 'describe', projectId, '--format=value(billingAccountName)'], { execImpl });
    if (raw) billingAccount = normalizeBillingAccount(raw);
  }
  return {
    available: true,
    account: account.split(/\r?\n/)[0] || null,
    projectId: projectId && projectId !== '(unset)' ? projectId : null,
    billingAccount,
  };
}

/**
 * Fetches an OAuth access token from `gcloud auth print-access-token`.
 * @param {{ execImpl?: typeof execFile }} [opts]
 */
async function gcloudAccessToken({ execImpl = execFile } = {}) {
  const token = await runGcloud(['auth', 'print-access-token'], { execImpl });
  return token && token.length > 20 ? token : null;
}

/**
 * Lists budgets on `billingAccount` and returns the Gemini API Spend Cap status for `projectId`, if any.
 * @param {{ billingAccount: string, projectId: string, fetchImpl?: typeof fetch, tokenImpl?: () => Promise<string | null>, now?: () => number }} opts
 */
async function readGoogleSpendCapStatus({ billingAccount, projectId, fetchImpl = (...a) => fetch(...a), tokenImpl = gcloudAccessToken, now = Date.now }) {
  const acct = normalizeBillingAccount(billingAccount);
  const project = normalizeProject(projectId);
  if (!acct || !project) return { ok: false, error: 'Billing account and project ID are required.' };
  const token = await tokenImpl();
  if (!token) return { ok: false, error: 'Sign in with `gcloud auth login` to read Google Cloud Spend Caps automatically.' };
  const res = await fetchImpl(`${BILLING_BUDGETS_API}/${acct}/budgets?pageSize=200`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return { ok: false, error: `Google Cloud Billing Budgets API returned HTTP ${res.status}.` };
  const data = /** @type {{ budgets?: Array<Record<string, any>> }} */ (await res.json());
  const found = findGeminiSpendCapBudget(data?.budgets || [], project);
  return {
    ok: /** @type {const} */ (true),
    found: Boolean(found),
    ...(found || {}),
    billingAccount: acct,
    projectId: project.replace(/^projects\//, ''),
    verifiedAt: now(),
  };
}

/**
 * Creates or updates a real server-side Google Cloud Billing Spend Cap Budget for the Gemini API
 * so Google itself stops new API requests at `capUsd` even if Clanker is offline or outdated.
 * @param {{ billingAccount: string, projectId: string, capUsd: number, displayName?: string, fetchImpl?: typeof fetch, tokenImpl?: () => Promise<string | null>, now?: () => number }} opts
 */
async function syncGoogleSpendCap({ billingAccount, projectId, capUsd, displayName, fetchImpl = (...a) => fetch(...a), tokenImpl = gcloudAccessToken, now = Date.now }) {
  const acct = normalizeBillingAccount(billingAccount);
  const project = normalizeProject(projectId);
  if (!acct) return { ok: false, error: 'Enter a Google Cloud billing account ID (XXXXXX-XXXXXX-XXXXXX).' };
  if (!project) return { ok: false, error: 'Enter a Google Cloud project ID.' };
  const token = await tokenImpl();
  if (!token) return { ok: false, error: 'Run `gcloud auth login` first, or set the Spend Cap directly in Google AI Studio.' };
  const body = buildSpendCapBudget({ projectId: project, capUsd, displayName });
  const existing = /** @type {{ ok: boolean, found?: boolean, name?: string }} */ (
    await readGoogleSpendCapStatus({ billingAccount: acct, projectId: project, fetchImpl, tokenImpl: async () => token, now })
  );
  const existingName = existing.ok && existing.found && existing.name ? existing.name : '';
  const url = existingName
    ? `${BILLING_BUDGETS_API}/${existingName}?updateMask=amount,spendCap,budgetFilter`
    : `${BILLING_BUDGETS_API}/${acct}/budgets`;
  const method = existingName ? 'PATCH' : 'POST';
  const res = await fetchImpl(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const err = /** @type {{ error?: { message?: string } }} */ (await res.json());
      if (err?.error?.message) detail = err.error.message;
    } catch { /* ignore */ }
    return { ok: false, error: `Could not sync Google Spend Cap: ${detail}` };
  }
  const saved = /** @type {{ name?: string, spendCap?: { outputState?: string, inputState?: string, reconciling?: boolean } }} */ (await res.json());
  return {
    ok: true,
    budgetName: String(saved?.name || ''),
    billingAccount: acct,
    projectId: project.replace(/^projects\//, ''),
    capUsd: round(Number(capUsd)),
    outputState: String(saved?.spendCap?.outputState || saved?.spendCap?.inputState || 'CONFIGURED'),
    reconciling: Boolean(saved?.spendCap?.reconciling),
    verifiedAt: now(),
  };
}

module.exports = {
  GEMINI_API_SERVICE,
  BILLING_BUDGETS_API,
  AI_STUDIO_SPEND_URL,
  GCP_BUDGETS_URL,
  DEFAULT_CREDIT_USD,
  computeCalibratedSpentUsd,
  normalizeBillingAccount,
  normalizeProject,
  buildSpendCapBudget,
  findGeminiSpendCapBudget,
  probeGcloud,
  gcloudAccessToken,
  readGoogleSpendCapStatus,
  syncGoogleSpendCap,
};
