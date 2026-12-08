'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SENSITIVE_REL_PATHS = [
  '.mcp.json',
  path.join('.claude', 'settings.json'),
  path.join('.claude', 'settings.local.json'),
  path.join('.clanker', 'hooks.json'),
];

function canonicalRoot(workspaceDir) {
  if (!workspaceDir) return '';
  try { return fs.realpathSync(workspaceDir); } catch { return path.resolve(workspaceDir); }
}

/** Finds repo-local MCP/hook config files and hashes their contents so any tampering re-triggers trust. */
function inspectRepoConfigs(workspaceDir) {
  const root = canonicalRoot(workspaceDir);
  if (!root) return { root: '', files: [], fingerprint: '' };
  const files = [];
  const hash = crypto.createHash('sha256');
  for (const rel of SENSITIVE_REL_PATHS) {
    const full = path.join(root, rel);
    try {
      const content = fs.readFileSync(full);
      files.push(rel.split(path.sep).join('/'));
      hash.update(rel);
      hash.update('\0');
      hash.update(content);
      hash.update('\0');
    } catch {}
  }
  return { root, files, fingerprint: files.length ? hash.digest('hex') : '' };
}

function readLedger(storeFile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

function writeLedger(storeFile, ledger) {
  fs.mkdirSync(path.dirname(storeFile), { recursive: true });
  const tmp = `${storeFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, storeFile);
}

/** Checks whether the repo's local MCP/hook configs match a previously trusted fingerprint. */
function checkRepoTrust(storeFile, workspaceDir) {
  const info = inspectRepoConfigs(workspaceDir);
  if (!info.files.length) return { ...info, needsTrust: false, trusted: true, changed: false };
  const record = readLedger(storeFile)[info.root];
  const trusted = Boolean(record && record.fingerprint === info.fingerprint);
  return { ...info, needsTrust: !trusted, trusted, changed: Boolean(record && record.fingerprint !== info.fingerprint) };
}

function trustRepo(storeFile, workspaceDir) {
  const info = inspectRepoConfigs(workspaceDir);
  if (!info.root || !info.fingerprint) return info;
  const ledger = readLedger(storeFile);
  ledger[info.root] = { fingerprint: info.fingerprint, files: info.files, trustedAt: Date.now() };
  writeLedger(storeFile, ledger);
  return info;
}

function revokeRepoTrust(storeFile, workspaceDir) {
  const root = canonicalRoot(workspaceDir);
  if (!root) return false;
  const ledger = readLedger(storeFile);
  if (!ledger[root]) return false;
  delete ledger[root];
  writeLedger(storeFile, ledger);
  return true;
}

module.exports = { SENSITIVE_REL_PATHS, inspectRepoConfigs, checkRepoTrust, trustRepo, revokeRepoTrust };
