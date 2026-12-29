'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { identityOf } = require('./account-identity.ts');

const DEFAULT = 'default';
const MAX_LABEL = 40;
const MULTI_ACCOUNT_PROVIDERS = ['gemini', 'codex', 'copilot', 'grok'];
const ACCOUNT_POLICIES = {
  gemini: 'Manual sequential switching between your own separate accounts.',
  codex: 'Switch between your own separate accounts (for example personal and work).',
  copilot: 'Switch between distinct accounts (for example personal and work; GitHub allows one free account per person).',
  grok: 'Switch between distinct xAI / Grok Build accounts (each profile uses its own GROK_HOME).',
};

function linkPath(target, at) {
  try {
    fs.lstatSync(at);
  } catch {
    try {
      fs.mkdirSync(path.dirname(at), { recursive: true });
      const resolved = path.resolve(path.dirname(at), target);
      let isDir = false;
      try { isDir = fs.statSync(resolved).isDirectory(); } catch {}
      try {
        fs.symlinkSync(target, at, process.platform === 'win32' && isDir ? 'junction' : undefined);
      } catch (err) {
        // Non-elevated Windows processes without Developer Mode get EPERM on file symlinks:
        // hardlink (shared live on NTFS) or copy so .gitconfig, history.jsonl, etc. still work.
        if (process.platform === 'win32' && !isDir && (err?.code === 'EPERM' || err?.code === 'EACCES') && fs.existsSync(resolved)) {
          try { fs.linkSync(resolved, at); } catch { fs.copyFileSync(resolved, at); }
        }
      }
    } catch {}
  }
}

const cleanLabel = (label) => String(label || '').trim().slice(0, MAX_LABEL);

class ProviderAccounts {
  declare agent: string;
  declare baseDir: any;
  declare store: any;
  declare root: any;
  declare home: string;
  declare onSwitch: (...args: any[]) => any;
  declare onChange: () => void;
  declare onSignOut: (...args: any[]) => any;
  declare onSignIn: (...args: any[]) => any;
  declare onSwitched: (...args: any[]) => any;
  declare accounts: any[];
  declare defaultLabel: string;
  declare defaultHidden: boolean;
  declare active: string;
  declare pending: Map<any, any>;
  declare identities: Map<any, any>;
  declare notice: string;
  declare switching: any;
  declare switched: any;

  constructor({ store, root, home = os.homedir(), onSwitch = async () => {}, onChange = () => {}, onSignOut = async () => {}, onSignIn = async () => {}, onSwitched = async () => {} }: Record<string, any>) {
    Object.assign(this, { store, root, home, onSwitch, onChange, onSignOut, onSignIn, onSwitched });
    const saved = store.get() || {};
    this.accounts = (saved.accounts || []).filter((a) => a?.id && a.id !== DEFAULT && typeof a.label === 'string');
    this.defaultLabel = cleanLabel(saved.defaultLabel) || 'Default';
    // The sign-in already on this computer can be taken off the list (its credentials stay with the CLI); one account always remains.
    this.defaultHidden = saved.defaultHidden === true && this.accounts.length > 0;
    this.active = this.has(saved.active) ? saved.active : this.fallback();
    // Sign-ins made here that are not yet checked against the other accounts (id -> { previous, added }), the identity cache,
    // and the last thing to tell the user about this list (a turned-away duplicate), shown on the card until the next action.
    this.pending = new Map(); this.identities = new Map(); this.notice = '';
  }

  // The directory the CLI keeps this account's sign-in in: the account's own home, or the CLI's usual one for the default.
  sourceDir() { return null; }
  identityDir(id) { return id === DEFAULT ? this.sourceDir() : this.dirOf(id); }

  /** The account a profile is signed in to ({ key, text }) or null; cached for a few seconds, since Settings asks on every push. */
  identity(id, { fresh = false } = {}) {
    const cached = this.identities.get(id);
    if (!fresh && cached && Date.now() - cached.at < 5000) return cached.value;
    let value = null;
    try { value = identityOf(this.agent, this.identityDir(id), { keyring: id === DEFAULT }); } catch {}
    this.identities.set(id, { at: Date.now(), value });
    return value;
  }

  /**
   * A sign-in made in Clanker (a new account, or Sign in on an existing one) that turned out to be an account already on the
   * list: { id, text, existing, added, previous }, once. Null while it is not signed in yet, or when it is a new account.
   */
  duplicateSignIn(targetId = null) {
    const id = targetId || this.active;
    const pending = this.pending.get(id);
    if (!pending) return null;
    const mine = this.identity(id, { fresh: true });
    if (!mine) return null;
    this.pending.delete(id);
    if (!mine.key) return null;
    const twin = this.list().find((a) => a.id !== id && this.identity(a.id, { fresh: true })?.key === mine.key);
    return twin ? { id, text: mine.text, existing: twin.label, ...pending } : null;
  }

  has(id) { return id === DEFAULT ? !this.defaultHidden : this.accounts.some((a) => a.id === id); }

  // The account that takes over when the active one goes: the first one left on the list.
  fallback() { return this.defaultHidden ? this.accounts[0]?.id || DEFAULT : DEFAULT; }

  list() { return [...(this.defaultHidden ? [] : [{ id: DEFAULT, label: this.defaultLabel }]), ...this.accounts]; }

  snapshot() {
    return { active: this.active, switching: Boolean(this.switching), notice: this.notice,
      accounts: this.list().map((a) => {
        const identity = this.identity(a.id);
        return { ...a, signedInAs: identity?.text || '', ...(identity?.verified === false ? { identityVerified: false } : {}) };
      }) };
  }

  labelOf(id = this.active) { return this.snapshot().accounts.find((a) => a.id === id)?.label || ''; }

  dirOf(id) { return path.join(this.root, id, 'profile'); }

  // The environment a CLI runs with for one account (not only the active one): its own home, or nothing for the default.
  envOf(id) { return id === DEFAULT ? {} : this.envFor(this.prepare(id)); }

  prepare(id) {
    const dir = this.dirOf(id);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  envFor(_dir) { return {}; }

  env() { return this.envOf(this.active); }

  async save() {
    await this.store.set({ active: this.active, accounts: this.accounts, defaultLabel: this.defaultLabel, defaultHidden: this.defaultHidden });
    this.onChange();
  }

  async add(label) {
    const name = cleanLabel(label) || `Account ${this.accounts.length + 2}`;
    const id = `a${require('node:crypto').randomBytes(4).toString('hex')}`;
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
    const ids = this.list().map((a) => a.id);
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

  // Any account can go while another is left. The default only leaves the list: its sign-in belongs to the CLI outside Clanker.
  async remove(id) {
    if (!this.has(id) || this.list().length < 2) return false;
    if (id === DEFAULT) this.defaultHidden = true;
    else {
      this.accounts = this.accounts.filter((a) => a.id !== id);
      const at = path.join(this.root, id);
      // The folder can be a link to where it lay before (see resolveAccountsRoot): the sign-in itself has to go, not only the link.
      try { fs.rmSync(fs.realpathSync(at), { recursive: true, force: true }); } catch { /* already gone */ }
      fs.rmSync(at, { recursive: true, force: true });
    }
    if (this.active === id) this.active = this.fallback();
    await this.save();
    return true;
  }

  async act({ op, id, label }: Record<string, any> = {}) {
    const before = this.active;
    this.notice = '';
    const switching = (op === 'add' || ['use', 'next', 'remove'].includes(op)) ? Symbol('switch') : null;
    if (switching) this.switching = switching;
    if (op === 'add') this.pending.set(await this.add(label), { previous: before, added: true });
    else if (op === 'use') await this.use(id);
    else if (op === 'next') await this.next();
    else if (op === 'remove') await this.remove(id);
    else if (op === 'rename') await this.rename(id, label);
    else if (op === 'signOut' && this.has(id)) { await this.use(id); await this.onSignOut(this.active); } // signed out, it stays chosen for the next sign-in
    else if (op === 'signIn' && (!id || this.has(id))) {
      const target = id || this.active;
      this.pending.set(target, { previous: null, added: false });
      await this.onSignIn(target);
    }
    const done = () => { if (this.switching === switching) { this.switching = null; this.onChange(); } };
    if (this.active !== before) {
      const active = this.active;
      this.switched = Promise.resolve().then(() => this.onSwitch(op === 'add' ? 'add' : 'use', active)).then(() => op === 'add' ? null : this.onSwitched(active)).catch(() => {}).finally(done);
    } else done();
    return this.active;
  }
}

class CodexAccounts extends ProviderAccounts {
  agent = 'codex';
  dirOf(id) { return path.join(this.root, id, 'codex-home'); }
  sourceDir() { return this.baseDir || process.env.CODEX_HOME || path.join(this.home, '.codex'); }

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
  agent = 'copilot';
  dirOf(id) { return path.join(this.root, id, 'copilot-home'); }
  sourceDir() { return this.baseDir || process.env.COPILOT_HOME || path.join(this.home, '.copilot'); }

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

class GrokAccounts extends ProviderAccounts {
  agent = 'grok';
  dirOf(id) { return path.join(this.root, id, 'grok-home'); }
  sourceDir() { return this.baseDir || process.env.GROK_HOME || path.join(this.home, '.grok'); }

  prepare(id) {
    const dir = super.prepare(id);
    const source = this.baseDir || process.env.GROK_HOME || path.join(this.home, '.grok');
    for (const item of ['skills', 'installed-plugins', 'personas']) {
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

  envFor(dir) { return { GROK_HOME: dir }; }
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
  GrokAccounts,
  linkPath,
  cleanLabel,
  setAccountManager,
  getAccountManager,
  accountEnv,
  accountId,
  accountLabel,
};
