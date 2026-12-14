// @ts-check
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/**
 * @typedef {{ root: string, files: string[], fingerprint: string }} RepoConfigInfo
 * @typedef {{ fingerprint: string, files: string[], trustedAt: number }} RepoTrustEntry
 * @typedef {Record<string, RepoTrustEntry>} RepoTrustLedger
 * @typedef {RepoConfigInfo & { needsTrust: boolean, trusted: boolean, changed: boolean }} RepoTrustStatus
 */

const SENSITIVE_REL_PATHS = [
  '.mcp.json',
  path.join('.claude', 'settings.json'),
  path.join('.claude', 'settings.local.json'),
  path.join('.clanker', 'hooks.json'),
];

/** @param {string} [workspaceDir] */
function canonicalRoot(workspaceDir) {
  if (!workspaceDir) return '';
  try { return fs.realpathSync(workspaceDir); } catch { return path.resolve(workspaceDir); }
}

/**
 * Finds repo-local MCP/hook config files and hashes their contents so any tampering re-triggers trust.
 * @param {string} [workspaceDir]
 * @returns {RepoConfigInfo}
 */
function inspectRepoConfigs(workspaceDir) {
  const root = canonicalRoot(workspaceDir);
  if (!root) return { root: '', files: [], fingerprint: '' };
  /** @type {string[]} */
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

/**
 * @param {string} storeFile
 * @returns {RepoTrustLedger}
 */
function readLedger(storeFile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

/**
 * @param {string} storeFile
 * @param {RepoTrustLedger} ledger
 */
function writeLedger(storeFile, ledger) {
  fs.mkdirSync(path.dirname(storeFile), { recursive: true });
  const tmp = `${storeFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, storeFile);
}

/**
 * Checks whether the repo's local MCP/hook configs match a previously trusted fingerprint.
 * @param {string} storeFile
 * @param {string} [workspaceDir]
 * @returns {RepoTrustStatus}
 */
function checkRepoTrust(storeFile, workspaceDir) {
  const info = inspectRepoConfigs(workspaceDir);
  if (!info.files.length) return { ...info, needsTrust: false, trusted: true, changed: false };
  const record = readLedger(storeFile)[info.root];
  const trusted = Boolean(record && record.fingerprint === info.fingerprint);
  return { ...info, needsTrust: !trusted, trusted, changed: Boolean(record && record.fingerprint !== info.fingerprint) };
}

/**
 * @param {string} storeFile
 * @param {string} [workspaceDir]
 * @returns {RepoConfigInfo}
 */
function trustRepo(storeFile, workspaceDir) {
  const info = inspectRepoConfigs(workspaceDir);
  if (!info.root || !info.fingerprint) return info;
  const ledger = readLedger(storeFile);
  ledger[info.root] = { fingerprint: info.fingerprint, files: info.files, trustedAt: Date.now() };
  writeLedger(storeFile, ledger);
  return info;
}

/**
 * @param {string} storeFile
 * @param {string} [workspaceDir]
 * @returns {boolean}
 */
function revokeRepoTrust(storeFile, workspaceDir) {
  const root = canonicalRoot(workspaceDir);
  if (!root) return false;
  const ledger = readLedger(storeFile);
  if (!ledger[root]) return false;
  delete ledger[root];
  writeLedger(storeFile, ledger);
  return true;
}

/**
 * Workspace Trust gate for agent runs (TRUST-01).
 * The chat panel may load in Restricted Mode (`capabilities.untrustedWorkspaces: limited`),
 * but running an AI agent executes tools and edits files, so agent runs are blocked until the
 * workspace is trusted (`vscode.workspace.isTrusted === true`).
 * @param {{
 *   isTrusted?: boolean | undefined,
 *   queued?: boolean,
 *   workspaceDir?: string,
 *   showWarningMessage?: ((msg: string, opts: { modal: boolean, detail: string }, ...items: string[]) => PromiseLike<string | undefined>) | null,
 *   executeCommand?: ((cmd: string) => PromiseLike<unknown>) | null,
 *   recheckTrusted?: () => boolean | undefined,
 * }} [options]
 * @returns {Promise<{ allowed: boolean, notice?: string }>}
 */
async function checkWorkspaceTrustForAgentRun(options = {}) {
  const {
    isTrusted,
    queued = false,
    workspaceDir = '',
    showWarningMessage = null,
    executeCommand = null,
    recheckTrusted = () => isTrusted,
  } = options;
  if (isTrusted !== false) return { allowed: true };
  const folder = workspaceDir ? path.basename(workspaceDir) : 'this folder';
  if (queued || !showWarningMessage) {
    return {
      allowed: false,
      notice: `Agent run blocked: ${folder} is open in Restricted Mode. Trust the workspace in VS Code before running agents.`,
    };
  }
  const choice = await showWarningMessage(
    `Trust ${folder} before running an agent?`,
    {
      modal: true,
      detail: 'This workspace is in Restricted Mode. Agents can run commands and edit files, so Clanker Controller will not start a run until you trust this workspace.',
    },
    'Manage Workspace Trust',
  );
  if (choice === 'Manage Workspace Trust' && executeCommand) {
    try { await executeCommand('workbench.trust.manage'); } catch { /* editor closed or command unavailable */ }
    if (recheckTrusted() === true) return { allowed: true };
  }
  return {
    allowed: false,
    notice: `Workspace is still in Restricted Mode. Trust ${folder} in VS Code to run agents.`,
  };
}

module.exports = { SENSITIVE_REL_PATHS, inspectRepoConfigs, checkRepoTrust, trustRepo, revokeRepoTrust, checkWorkspaceTrustForAgentRun };
