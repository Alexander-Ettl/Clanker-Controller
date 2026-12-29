'use strict';

// Isolates added agy accounts in per-account home directories with file token storage.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  DEFAULT,
  ProviderAccounts,
  linkPath,
  setAccountManager,
  getAccountManager,
  accountEnv,
  accountId,
  accountLabel,
} = require('./provider-accounts.ts');

const SHARED = {
  '.gemini/config': ['rules', 'skills', 'hooks.json', 'mcp_config.json'],
  '.gemini/antigravity-cli': ['conversations', 'brain', 'implicit', 'scratch', 'history.jsonl', 'bin', 'builtin', 'installation_id'],
};
const SEEDED = ['.gemini/config/config.json', '.gemini/antigravity-cli/settings.json'];
// agy >= 1.5.32 in `--hub` mode reads the file token from `.gemini/jetski-standalone-oauth-token`, while sign-in still writes
// `.gemini/antigravity-cli/antigravity-oauth-token`; without this link an added account's quota hub reports "not logged in".
const HUB_TOKEN = 'jetski-standalone-oauth-token';
const CLI_TOKEN = 'antigravity-cli/antigravity-oauth-token';
// Sign-in files of the default account must never be linked into an added account's home.
const isToken = (name) => /oauth-token/i.test(name);
const modified = (file) => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };

/**
 * Gives the hub this account's sign-in. Windows only lets elevated or developer-mode processes create file symlinks, so the token
 * is copied there: again after a newer sign-in, never over a token the hub refreshed itself, and removed after a sign-out.
 */
function shareTokenWithHub(gemini, platform = process.platform) {
  const hub = path.join(gemini, HUB_TOKEN);
  if (platform !== 'win32') { linkPath(CLI_TOKEN, hub); return; }
  const cli = path.join(gemini, CLI_TOKEN);
  const signedIn = modified(cli);
  try {
    if (!signedIn) fs.rmSync(hub, { force: true });
    else if (signedIn > modified(hub)) fs.copyFileSync(cli, hub);
  } catch (error) { console.error(`[clanker] Gemini usage: the account's sign-in could not be shared with the agy hub: ${error.message}`); }
}
const names = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };

class GeminiAccounts extends ProviderAccounts {
  agent = 'gemini';
  homeOf(id) { return path.join(this.root, id, 'home'); }
  sourceDir() { return this.home; }
  dirOf(id) { return this.homeOf(id); }

  prepare(id) {
    const dir = this.homeOf(id);
    for (const name of names(this.home)) if (name !== '.gemini') linkPath(path.join(this.home, name), path.join(dir, name));
    const gemini = path.join(this.home, '.gemini');
    for (const name of names(gemini)) if (name !== 'config' && name !== 'antigravity-cli' && !isToken(name)) linkPath(path.join(gemini, name), path.join(dir, '.gemini', name));
    for (const [folder, files] of Object.entries(SHARED)) {
      fs.mkdirSync(path.join(dir, folder), { recursive: true });
      for (const name of files) if (fs.existsSync(path.join(this.home, folder, name))) linkPath(path.join(this.home, folder, name), path.join(dir, folder, name));
    }
    shareTokenWithHub(path.join(dir, '.gemini'));
    const db = path.join(dir, '.gemini/antigravity-cli/conversation_summaries.db');
    try { if (fs.lstatSync(db).isSymbolicLink()) fs.unlinkSync(db); } catch {}
    for (const rel of SEEDED) {
      const src = path.join(this.home, rel);
      const dst = path.join(dir, rel);
      if (fs.existsSync(src) && !fs.existsSync(dst)) try { fs.copyFileSync(src, dst); } catch {}
    }
    return dir;
  }

  envFor(dir) {
    return { HOME: dir, USERPROFILE: dir, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' };
  }
}

const VERIFY_URL = /"validation_url":\s*"(https:\/\/(?:accounts|support)\.google\.com\/[^"\s]+)"/g;
function verifyUrl(id = accountId('gemini')) {
  const current = getAccountManager('gemini');
  const home = !current || id === DEFAULT ? (current?.home || os.homedir()) : current.homeOf(id);
  const dir = path.join(home, '.gemini/antigravity-cli/log');
  for (const name of names(dir).filter((n) => n.endsWith('.log')).sort().slice(-4).reverse()) {
    try {
      const file = path.join(dir, name);
      const size = fs.statSync(file).size;
      const fd = fs.openSync(file, 'r');
      const buffer = Buffer.alloc(Math.min(size, 512 * 1024));
      fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
      fs.closeSync(fd);
      const found = [...buffer.toString('utf8').matchAll(VERIFY_URL)].at(-1)?.[1];
      if (found) return found.replace(/\\u0026/g, '&');
    } catch {}
  }
  return null;
}

const setCurrent = (instance) => setAccountManager('gemini', instance);

module.exports = { GeminiAccounts, shareTokenWithHub, DEFAULT, setCurrent, accountEnv, accountId, accountLabel, verifyUrl };
