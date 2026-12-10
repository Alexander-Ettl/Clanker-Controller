'use strict';

// Antigravity's `agy` CLI (the "gemini" provider id: its models are Gemini). See lib/providers/index.js for the fields.

/** `agy models` prints `<id>\t<label>`; the effort is part of the id, so one entry each (normalized by the caller). */
function parseModels(text) {
  return String(text || '').split(/\r?\n/).map((line) => line.split('\t')).filter((cols) => cols.length >= 2 && cols[0].trim())
    .map(([id, label], i) => ({ id: id.trim(), agent: 'gemini', model: id.trim(), effort: null, label: label.trim(), isDefault: i === 0 }));
}

// agy is not on npm. Its CLI checks this service itself; the landing page says "... Stable Version: 1.2.14. Rolled out to 100%".
// A changed response means an unknown latest version, never a false "Up to date".
const UPDATER = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app';

/** A release still rolling out to a fraction of users is not "available" yet: `agy update` would say it is current. */
function parseLatest(text) {
  const version = /Stable Version:\s*(\d+\.\d+\.\d+)/i.exec(String(text))?.[1];
  const rollout = Number(/Rolled out to\s*(\d+)%/i.exec(String(text))?.[1]);
  return version && rollout === 100 ? version : null;
}

/**
 * agy has no status command, but Antigravity's language server (running whenever the IDE is) lists the account's tier and the
 * tiers each model is allowed for. An account whose tier unlocks none of them cannot use the CLI. null when fine, undefined when it cannot be told.
 */
const NEEDS_VERIFY = /Verify your account|not eligible for Antigravity/i;

async function entitlement({ languageServer, result }) {
  const refused = `${result?.stderr || ''}\n${result?.stdout || ''}\n${(await languageServer?.('RetrieveUserQuotaSummary', { errors: true }))?.error || ''}`;
  if (NEEDS_VERIFY.test(refused)) {
    const { accountLabel, verifyUrl } = require('../gemini-accounts.js');
    const name = accountLabel() || 'This account';
    return { kind: 'verify', reason: `${name} needs verifying at Google.`, url: verifyUrl(),
      detail: `Google refuses every Antigravity request from ${name} until it is verified ("Verify your account to continue"). Verify it in the browser, or switch to another account.` };
  }
  const user = (await languageServer?.('GetUserStatus'))?.userStatus;
  const tier = user?.planStatus?.planInfo?.teamsTier;
  const models = user?.cascadeModelConfigData?.clientModelConfigs;
  if (!tier || !Array.isArray(models) || !models.length) return undefined;
  if (models.some((model) => !model.allowedTiers?.length || model.allowedTiers.includes(tier))) return null;
  return { kind: 'plan', reason: 'No Antigravity models on this plan.', detail: `Account tier ${tier} is not allowed for any model. If your plan changed, sign in to Antigravity again, then press Try again.` };
}

module.exports = {
  id: 'gemini',
  nativeAutoCompaction: true,
  name: 'Antigravity',
  accountName: 'Gemini / Antigravity',
  company: 'Google',
  color: '#0ea5e9',
  cli: 'agy',
  headlessApprovals: false, // run headless it cannot ask: in Ask and Auto mode it skips what would need an approval
  locate: ({ onPath, join, home, local }) => [onPath('agy'), join(local, 'agy', 'bin', 'agy.exe'), join(home, '.gemini', 'antigravity-ide', 'bin', 'agy.exe')].flat(),
  latestVersion: async (fetchImpl) => {
    const res = await fetchImpl(UPDATER, { signal: AbortSignal.timeout(8000) });
    return res.ok ? parseLatest(await res.text()) : null;
  },
  // agy has no `login` command: started bare while signed out it asks for a login method, and "Google OAuth" (the default) opens
  // the browser. It is the same everywhere; nothing depends on the Antigravity IDE being installed or signed in. The setup
  // terminal runs bare `agy`, Clanker presses Enter on that menu once it has started, and watches the status until it flips.
  login: [],
  // `agy acp --login` (1.5+) signs in without a terminal: it prints the Google link and reads the code back on stdin, so Clanker
  // opens the link and asks for the code itself (lib/paste-login.js). The setup terminal below is the fallback for older agy.
  pasteLogin: ['acp', '--login'],
  terminalLogin: true,
  autoSelectLogin: 3000,
  // No sign-out command: an added account keeps its token in this file (AGY_CLI_FORCE_FILE_TOKEN_STORAGE); the sign-in already on
  // the computer may sit in the system keyring instead, which only the CLI's own /logout clears.
  logout: { files: ['.gemini/antigravity-cli/antigravity-oauth-token'], command: '/logout' },
  watchSignIn: true,
  // agy has no separate auth-status command. A model-list response confirms CLI readiness, not account validity.
  authStatus: {
    args: ['models'],
    interpret(result) {
      if (result.ok && parseModels(result.stdout).length) return 'ready';
      const output = `${result.stderr || ''}\n${result.stdout || ''}`;
      // Signed in, but Google refuses the account until it is verified: "ready" lets the entitlement check raise the verify card.
      if (NEEDS_VERIFY.test(output)) return 'ready';
      if (/\b(?:please sign in to view available models|not (?:logged into|logged in to|signed in to) Antigravity|invalid_grant)\b/i.test(output)) return 'signin';
      return 'unknown';
    },
  },
  entitlement,
  installPosix: 'curl -fsSL https://antigravity.google/cli/install.sh | bash && "$HOME/.local/bin/agy"',
  install: 'Invoke-RestMethod https://antigravity.google/cli/install.ps1 | Invoke-Expression; & "$env:LOCALAPPDATA\\agy\\bin\\agy.exe"',
  discoverModels: async ({ file, runCli }) => {
    const result = await runCli(file, ['models'], 30000);
    return result.ok ? parseModels(result.stdout) : null;
  },
  parseModels,
  parseLatest,
};
