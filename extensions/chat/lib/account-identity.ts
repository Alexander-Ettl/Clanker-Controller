'use strict';

// Which account a CLI profile is signed in as, read from the files the CLI itself keeps (never a token, only the name in it).
// Shown on hover over an account in Settings and used to turn away a second profile signed in to the same account.
const fs = require('node:fs');
const path = require('node:path');

const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, '')); } catch { return null; }
};
const jwtClaims = (token) => {
  try { return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8')); } catch { return null; }
};
const email = (value) => (typeof value === 'string' && /^[^\s@]+@[^\s@]+$/.test(value.trim()) ? value.trim() : null);

// agy keeps an added profile's token in a file (with its email); the sign-in already on the computer sits in the system keyring,
// so for that one the newest log line "authenticated successfully as …" names it.
const AUTH_LINE = /authenticated successfully as (\S+@\S+)/g;
function geminiLogEmail(dir) {
  let names;
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.log')).sort().reverse().slice(0, 8); } catch { return null; }
  for (const name of names) {
    try {
      const file = path.join(dir, name);
      const size = fs.statSync(file).size;
      const fd = fs.openSync(file, 'r');
      const buffer = Buffer.alloc(Math.min(size, 2 << 20));
      fs.readSync(fd, buffer, 0, buffer.length, 0);
      fs.closeSync(fd);
      const found = [...buffer.toString('utf8').matchAll(AUTH_LINE)].at(-1)?.[1];
      if (email(found)) return email(found);
    } catch {}
  }
  return null;
}

/** { key, text } for the account a profile directory is signed in to, or null. `dir`: HOME (gemini) or the CLI's own home. */
function identityOf(agent, dir, { keyring = false } = {}) {
  if (!dir) return null;
  let text = null;
  if (agent === 'gemini') {
    const cli = path.join(dir, '.gemini', 'antigravity-cli');
    text = email(readJson(path.join(cli, 'antigravity-oauth-token'))?.id_token_email);
    if (!text && keyring) {
      const lastSignIn = geminiLogEmail(path.join(cli, 'log'));
      // The OAuth log records who signed in at the time, not who the keyring is using now.
      if (lastSignIn) return { text: lastSignIn, verified: false };
    }
  } else if (agent === 'codex') {
    const auth = readJson(path.join(dir, 'auth.json'));
    text = email(jwtClaims(auth?.tokens?.id_token)?.email);
  } else if (agent === 'copilot') {
    const user = readJson(path.join(dir, 'config.json'))?.lastLoggedInUser;
    if (typeof user?.login === 'string' && user.login) text = `${user.login} (${String(user.host || 'https://github.com').replace(/^https?:\/\//, '')})`;
  } else if (agent === 'grok') {
    const auth = readJson(path.join(dir, 'auth.json'));
    text = Object.values(auth || {}).map((entry: any) => email(entry?.email)).find(Boolean) || null;
  }
  return text ? { key: text.toLowerCase(), text } : null;
}

module.exports = { identityOf };
