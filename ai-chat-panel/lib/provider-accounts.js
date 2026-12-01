'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT = 'default';
const MAX_LABEL = 40;
const MULTI_ACCOUNT_PROVIDERS = ['gemini', 'codex', 'copilot'];
const ACCOUNT_POLICIES = {
  gemini: 'Manual sequential switching between your own separate accounts.',
  codex: 'Switch between your own separate accounts (for example personal and work).',
  copilot: 'Switch between distinct accounts (for example personal and work; GitHub allows one free account per person).',
};

function linkPath(target, at) {
  try {
    fs.lstatSync(at);
  } catch {
    try {
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.symlinkSync(target, at, process.platform === 'win32' && fs.statSync(target).isDirectory() ? 'junction' : undefined);
    } catch {}
  }
}

const cleanLabel = (label) => String(label || '').trim().slice(0, MAX_LABEL);

class ProviderAccounts {
  constructor({ store, root, home = os.homedir(), onSwitch = async () => {}, onChange = () => {} }) {
    Object.assign(this, { store, root, home, onSwitch, onChange });
    const saved = store.get() || {};
    this.accounts = (saved.accounts || []).filter((a) => a?.id && a.id !== DEFAULT && typeof a.label === 'string');
    this.active = this.accounts.some((a) => a.id === saved.active) ? saved.active : DEFAULT;
    this.defaultLabel = cleanLabel(saved.defaultLabel) || 'Default';
  }

  has(id) { return id === DEFAULT || this.accounts.some((a) => a.id === id); }

  snapshot() {
    return { active: this.active, switching: Boolean(this.switching), accounts: [{ id: DEFAULT, label: this.defaultLabel }, ...this.accounts] };
  }

  labelOf(id = this.active) { return this.snapshot().accounts.find((a) => a.id === id)?.label || ''; }

  dirOf(id) { return path.join(this.root, id, 'profile'); }

  prepare(id) {
    const dir = this.dirOf(id);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  envFor(_dir) { return {}; }

  env() {
    if (this.active === DEFAULT) return {};
    return this.envFor(this.prepare(this.active));
  }

  async save() {
    await this.store.set({ active: this.active, accounts: this.accounts, defaultLabel: this.defaultLabel });
    this.onChange();
  }

  async add(label) {
    const name = cleanLabel(label) || `Account ${this.accounts.length + 2}`;
    const id = `a${crypto.randomBytes(4).toString('hex')}`;
    this.accounts.push({ id, label: name });
    this.prepare(id);
    this.active = id;
    await this.save();
    return id;
  }

  async use(id) {
    if (!this.has(id) || id === this.active) return false;
    this.active = id;
    await this.save();
    return true;
  }

  async next() {
    const ids = this.snapshot().accounts.map((a) => a.id);
    return this.use(ids[(ids.indexOf(this.active) + 1) % ids.length]);
  }

  async rename(id, label) {
    const name = cleanLabel(label);
    if (!name || !this.has(id) || name === this.labelOf(id)) return false;
    if (id === DEFAULT) this.defaultLabel = name;
    else this.accounts.find((a) => a.id === id).label = name;
    await this.save();
    return true;
  }

  async remove(id) {
    if (!this.accounts.some((a) => a.id === id)) return false;
    this.accounts = this.accounts.filter((a) => a.id !== id);
    if (this.active === id) this.active = DEFAULT;
    fs.rmSync(path.join(this.root, id), { recursive: true, force: true });
    await this.save();
    return true;
  }

  async act({ op, id, label } = {}) {
    const before = this.active;
    const switching = (op === 'add' || ['use', 'next', 'remove'].includes(op)) ? Symbol('switch') : null;
    if (switching) this.switching = switching;
    if (op === 'add') await this.add(label);
    else if (op === 'use') await this.use(id);
    else if (op === 'next') await this.next();
    else if (op === 'remove') await this.remove(id);
    else if (op === 'rename') await this.rename(id, label);
    const done = () => { if (this.switching === switching) { this.switching = null; this.onChange(); } };
    if (this.active !== before) {
      const active = this.active;
      this.switched = Promise.resolve().then(() => this.onSwitch(op === 'add' ? 'add' : 'use', active)).catch(() => {}).finally(done);
    } else done();
    return this.active;
  }
}

class CodexAccounts extends ProviderAccounts {
  dirOf(id) { return path.join(this.root, id, 'codex-home'); }

  prepare(id) {
    const dir = super.prepare(id);
    const source = this.baseDir || process.env.CODEX_HOME || path.join(this.home, '.codex');
    for (const item of ['AGENTS.md', 'skills', 'plugins']) {
      const target = path.join(source, item);
      if (fs.existsSync(target)) linkPath(target, path.join(dir, item));
    }
    const srcConfig = path.join(source, 'config.toml');
    const dstConfig = path.join(dir, 'config.toml');
    if (fs.existsSync(srcConfig) && !fs.existsSync(dstConfig)) {
      try { fs.copyFileSync(srcConfig, dstConfig); } catch {}
    }
    return dir;
  }

  envFor(dir) { return { CODEX_HOME: dir }; }
}

class CopilotAccounts extends ProviderAccounts {
  dirOf(id) { return path.join(this.root, id, 'copilot-home'); }

  prepare(id) {
    const dir = super.prepare(id);
    const source = this.baseDir || process.env.COPILOT_HOME || path.join(this.home, '.copilot');
    for (const item of ['skills', 'installed-plugins', 'mcp-config.json']) {
      const target = path.join(source, item);
      if (fs.existsSync(target)) linkPath(target, path.join(dir, item));
    }
    return dir;
  }

  envFor(dir) { return { COPILOT_HOME: dir }; }
}

const managers = new Map();

function setAccountManager(agent, instance) {
  if (!MULTI_ACCOUNT_PROVIDERS.includes(agent)) return;
  if (instance) managers.set(agent, instance);
  else managers.delete(agent);
}

const getAccountManager = (agent) => managers.get(agent) || null;
const accountEnv = (agent) => (managers.get(agent)?.env() || {});
const accountId = (agent) => (managers.get(agent)?.active || DEFAULT);
const accountLabel = (agent = 'gemini') => {
  const manager = managers.get(agent);
  return manager && manager.active !== DEFAULT ? manager.labelOf() : '';
};

module.exports = {
  DEFAULT,
  MULTI_ACCOUNT_PROVIDERS,
  ACCOUNT_POLICIES,
  ProviderAccounts,
  CodexAccounts,
  CopilotAccounts,
  linkPath,
  cleanLabel,
  setAccountManager,
  getAccountManager,
  accountEnv,
  accountId,
  accountLabel,
};
