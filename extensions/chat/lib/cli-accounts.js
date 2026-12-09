'use strict';

// Clanker stores provider choices, never credentials. The CLIs own account creation and browser sign-in.
const { locate, refresh, resolveShim, unixBinDirs } = require('./binary-locator');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runCli } = require('./cli-tools');
const { callLanguageServer } = require('./antigravity-quota');
const providers = require('./providers'); // name, sign-in, install line and auth check per provider: lib/providers/<id>.js
const { launchFailure } = require('./providers/shared.js');
const { accountEnv } = require('./gemini-accounts.js');
const { pasteLogin } = require('./paste-login.js');

/**
 * `bash -c` is not an interactive shell, so it never reads ~/.bashrc, where nvm, volta and the like put node and npm on PATH.
 * The setup line gets the same folders the binary locator searches, so `npm install -g` runs and its result is found again.
 */
function posixPathPrefix() {
  const dirs = unixBinDirs().filter((dir) => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } });
  return dirs.length ? `export PATH="${dirs.join(':')}:$PATH"; ` : '';
}

function terminalSpec(agent, file, platform = process.platform, args = providers.get(agent)?.login || []) {
  const provider = providers.get(agent);
  if (!provider) throw new Error('Unknown CLI');
  if (!file) {
    if (platform !== 'win32') {
      if (!provider.installPosix) throw new Error('Install this CLI from its official website, then check connections.');
      // The terminal stays open afterwards, like -NoExit does for PowerShell.
      const shell = process.env.SHELL || '/bin/sh';
      return { shellPath: shell, shellArgs: ['-c', `${posixPathPrefix()}${provider.installPosix}; exec "${shell}"`] };
    }
    return { shellPath: 'powershell.exe', shellArgs: ['-NoLogo', '-NoProfile', '-NoExit', '-Command', provider.install] };
  }
  const shim = /\.cmd$/i.test(file) ? resolveShim(file) : null;
  if (/\.cmd$/i.test(file) && !shim) {
    return { shellPath: 'powershell.exe', shellArgs: ['-NoLogo', '-NoProfile', '-NoExit', '-Command', `& '${file.replace(/'/g, "''")}' ${args.join(' ')}`] };
  }
  return { shellPath: shim?.command || file, shellArgs: [...(shim?.args || []), ...args] };
}

// A status check the machine could not finish (killed on its timeout, a spawn that failed for want of memory) says nothing about the
// sign-in. It is asked again after these waits, the last one repeating, until a check gives a real answer.
const RECHECK_MS = [15000, 45000, 120000, 300000];
const BUSY_ERRORS = new Set(['ENOMEM', 'EAGAIN', 'EMFILE', 'ENFILE']);

class CliAccounts {
  constructor({ vscode, store, home = os.homedir(), languageServer = callLanguageServer, existingUser = false, cwd, broadcast, onChange, onChecked, profiles = {}, find = locate, reset = refresh, run = runCli, spec = terminalSpec, now = Date.now, recheckMs = RECHECK_MS, loginWithCode = pasteLogin, confirmOpen = null, onLoginShown = null, onSignedIn = null }) {
    Object.assign(this, { vscode, store, profiles, home, languageServer, cwd, broadcast, onChange, onChecked, find, reset, run, spec, now, loginWithCode, confirmOpen, onLoginShown, onSignedIn });
    // A paste sign-in under way (agent -> { stage: starting | waiting | verifying | failed, url, error }), drawn by Settings as
    // the code field on the provider's card. usagePending: signed in, the first usage reading has not arrived (the ring spins).
    this.logins = new Map(); this.usagePending = new Map(); this.usageTimers = new Map();
    const saved = store.get();
    const coreIds = () => providers.ids().filter(agent => !providers.get(agent)?.optional);
    this.enabled = new Set((saved?.enabled || (existingUser ? coreIds() : [])).filter(agent => providers.has(agent)));
    // Added but unusable: the plan ended, credits ran out, the sign-in was rejected. agent -> { kind, reason, detail, at }
    this.unavailable = Object.fromEntries(Object.entries(saved?.unavailable || {}).filter(([agent]) => this.enabled.has(agent)));
    this.completed = saved?.completed === true || (!saved && existingUser);
    this.auth = {}; this.codes = {}; this.damage = {}; this.notes = {}; this.terminals = new Map(); this.terminalMeta = new WeakMap(); this.checking = false; this.pendingCheck = null;
    // Sign-in ended while Clanker was working: the status command may still say "logged in" for a token the server dropped, so
    // this stays until a sign-in is seen (agent -> { detail, sawBad }). checkedAt: when each CLI's status was last read.
    this.expired = {}; this.checkedAt = {}; this.looking = new Map(); this.signingIn = new Set();
    this.recheckMs = recheckMs; this.recheckCount = 0; this.recheckTimer = null; this.inconclusive = new Set();
  }
  // Why an added CLI cannot be used, or null when it works. The one answer behind the rail's red ring, the chat's sign-in banner,
  // the Windows popup and the gate that holds unattended prompts (lib/auth-gate.js). `code` is the exit code of the CLI's own
  // status command (null when there is none), `action` the message the ring's button sends, `steps` what fixes it. Raw CLI
  // output is never included here: only the damaged-install line, which is the point of showing it.
  fault(agent) {
    if (providers.get(agent)?.isAcp) return null;
    if (!this.enabled.has(agent)) return null;
    const { accountName, login } = providers.get(agent);
    const code = this.codes[agent] > 0 ? this.codes[agent] : null;
    const out = this.unavailable[agent];
    if (out?.kind === 'blocked') return { kind: 'blocked', code: 403, title: out.reason, detail: out.detail,
      action: 'restoreCli', label: 'Allow a retry', steps: ['The provider returned a Cloudflare security block; a local sign-in status check cannot confirm recovery.', 'Check https://status.claude.com/ and wait for the provider to recover. Then allow a retry and resume the paused queue manually.'] };
    if (out?.kind === 'verify') return { kind: 'verify', code: null, title: out.reason, detail: out.detail, url: out.url || 'https://support.google.com/accounts?p=al_alert',
      action: 'verifyAccount', label: 'Verify account', steps: ['Press the button and verify the account in your browser. Clanker checks again a minute later.'] };
    if (out) return { kind: out.kind === 'credits' ? 'credits' : 'plan', code: out.code > 0 ? out.code : null, title: out.reason || `${accountName} is not available.`, detail: out.detail || '', action: 'restoreCli', label: 'Try again', steps: ['Fix the plan or subscription, then press the button.'] };
    switch (this.auth[agent]) {
      case 'missing': return { kind: 'missing', code: null, title: 'Not installed', detail: `${accountName} is not installed on this PC. Install it, then sign in.`, action: 'connectCli', label: 'Install & sign in', steps: ['Press the button to install it and sign in.'] };
      case 'broken': return { kind: 'broken', code, title: 'Cannot start', detail: this.damage[agent] || `${accountName} crashed on launch.`, action: 'connectCli', label: 'Repair & sign in', steps: ['Press the button to repair it in a setup terminal and sign in.'] };
      default: break;
    }
    const expired = this.expired[agent];
    if (!expired && this.auth[agent] !== 'signin') return null;
    // Antigravity has no sign-in command: its bare CLI asks for a login method (terminalLogin), and the next look notices.
    const provider = providers.get(agent);
    const inTerminal = !login.length && provider.terminalLogin;
    return { kind: 'signin', expired: Boolean(expired), code, title: expired ? 'Sign-in expired' : 'Not signed in',
      detail: expired ? `${accountName} ended your sign-in while Clanker was working. Sign in with your browser and it works again.` : `${accountName} has no signed-in account. Sign in with your browser and it works again.`,
      action: login.length || inTerminal ? 'fixCli' : 'connectCli', label: 'Sign in',
      steps: login.length || inTerminal ? ['Press the button to open your browser and sign in.'] : [`Sign in to ${accountName} in its own app.`] };
  }
  // "Enabled" is what the rest of Clanker asks (picker, Auto, scheduler, rail): added and not known to be out of access.
  // `connectedAgents` is what you added, which Settings lists and the setup flow checks.
  // Custom ACP agents (`isAcp: true`) are explicitly user-configured and enabled immediately without a built-in CLI sign-in.
  connectedAgents() { return providers.ids().filter(agent => !providers.get(agent)?.isAcp && this.enabled.has(agent)); }
  enabledAgents() {
    const builtin = this.connectedAgents().filter(agent => !this.unavailable[agent]);
    const acp = providers.ids().filter(agent => providers.get(agent)?.isAcp && !this.unavailable[agent]);
    return [...builtin, ...acp];
  }
  isEnabled(agent) {
    if (providers.get(agent)?.isAcp) return !this.unavailable[agent];
    return this.enabled.has(agent) && !this.unavailable[agent];
  }
  isUnavailable(agent) { return Boolean(this.unavailable[agent]); }
  autoAgents(agents) { return agents.filter(agent => this.isEnabled(agent) && this.find(agent).path && !this.fault(agent)); }
  async checkAutoAgents(agents) {
    await Promise.all(agents.filter(agent => this.isEnabled(agent) && this.find(agent).path).map(agent => this.ensureFresh(agent)));
    return this.autoAgents(agents);
  }
  async markUnavailable(agent, failure) {
    if (!this.enabled.has(agent) || this.unavailable[agent]) return;
    this.unavailable[agent] = { ...failure, at: Date.now() };
    await this.save();
  }
  async restore(agent) {
    if (!this.unavailable[agent]) return;
    delete this.unavailable[agent];
    await this.save();
    await this.check(); // a plan that is still missing is flagged again straight away
  }
  snapshot() {
    return { type: 'cliConnections', setupNeeded: !this.completed, checking: this.checking,
      profiles: Object.fromEntries(Object.entries(this.profiles).map(([agent, profile]) => [agent, profile.snapshot()])),
      geminiApi: require('./gemini-api-keys.js').getCurrent()?.snapshot() || null,
      providers: Object.fromEntries(providers.ids().map(agent => [agent, { enabled: this.enabled.has(agent), unavailable: this.unavailable[agent] || null, installed: Boolean(this.find(agent).path) && this.auth[agent] !== 'missing', auth: this.auth[agent] || 'unknown', settingUp: this.terminals.has(agent) || this.signingIn.has(agent), note: this.notes[agent] || '', fault: this.fault(agent),
        login: this.logins.has(agent) ? (({ stage, url, error, accountId, accountLabel, background }) => ({
          stage, url, error,
          ...(accountId ? { accountId, accountLabel: accountLabel || '', background: Boolean(background) } : {}),
        }))(this.logins.get(agent)) : null, usagePending: this.usagePending.has(agent) }])) };
  }
  push() { this.broadcast(this.snapshot()); }
  async save() { await this.store.set({ enabled: this.connectedAgents(), unavailable: this.unavailable, completed: this.completed }); this.onChange?.(); this.push(); }
  async accountChanged(agent, { signedOut = false } = {}) {
    this.cancelLogin(agent, { quiet: true });
    this.usageArrived(agent, { quiet: true });
    const terminal = this.terminals.get(agent);
    this.terminals.delete(agent);
    terminal?.dispose();
    delete this.auth[agent]; delete this.expired[agent]; delete this.unavailable[agent]; this.notes[agent] = '';
    if (signedOut) { this.auth[agent] = 'signin'; await this.save(); return; }
    await this.save();
    await this.check();
  }
  profileTarget(agent, accountId = null) {
    const manager = this.profiles[agent] || null;
    if (accountId && manager?.has(accountId)) {
      return {
        id: accountId,
        label: manager.labelOf(accountId) || '',
        background: accountId !== manager.active,
        env: manager.envOf(accountId),
        manager,
      };
    }
    return {
      id: manager?.active || null,
      label: manager?.labelOf?.() || '',
      background: false,
      env: manager ? manager.env() : accountEnv(agent),
      manager,
    };
  }
  async complete() { this.completed = true; await this.save(); }
  // `force`: open the setup terminal even if the status check says signed in (an ended sign-in the check cannot see).
  // `accountId`: sign into a specific profile without switching the active account when it differs from `manager.active`.
  async connect(agent, { force = false, accountId = null } = {}) {
    if (!providers.has(agent)) return;
    const target = this.profileTarget(agent, accountId);
    if (!target.background) {
      this.enabled.add(agent);
      delete this.unavailable[agent]; // signing in again is how an account gets fixed; the next failed turn would flag it anew
      await this.save();
      if (!force && ['connected', 'ready'].includes(this.auth[agent])) return;
    } else if (!this.enabled.has(agent)) {
      this.enabled.add(agent);
      await this.save();
    }
    const login = this.logins.get(agent);
    if (login && login.stage !== 'failed') {
      if (!target.id || login.accountId === target.id) { this.onLoginShown?.(agent); return; } // the code field is already waiting: show it again
      this.cancelLogin(agent, { quiet: true });
    }
    const previous = this.terminals.get(agent);
    if (previous && this.vscode.window.terminals.includes(previous)) {
      const prevMeta = this.terminalMeta.get(previous);
      if (!target.id || prevMeta?.accountId === target.id) { previous.show(true); return; }
      this.terminals.delete(agent);
      this.terminalMeta.delete(previous);
      previous.dispose();
    }
    // A damaged install cannot sign in: the CLI dies before it asks anything. Show why, and run the install line to repair it.
    const file = this.find(agent).path;
    // Just found signed out (not broken), or signing into another account while active is ready: skip second status run.
    const skipProbe = this.auth[agent] === 'signin' || (target.background && ['connected', 'ready'].includes(this.auth[agent]));
    const damage = file && !skipProbe ? await this.probe(agent, file) : '';
    // A CLI that prints its sign-in link and reads the code back signs in without a terminal; one that does not falls through.
    // This returns once the link is up: the code is waited for in the background (an account switch must not wait on you).
    if (!damage && file && providers.get(agent).pasteLogin && !(await this.pasteSignIn(agent, file, target)).noLink) return;
    try {
      const env = target.env;
      const title = target.background && target.label
        ? `Clanker sign-in · ${providers.get(agent).accountName} (${target.label})`
        : `Clanker setup · ${providers.get(agent).accountName}`;
      const terminal = this.vscode.window.createTerminal({ name: title, cwd: this.cwd, ...this.spec(agent, damage ? null : file), ...(Object.keys(env).length ? { env } : {}) });
      const initialKey = target.background && target.manager ? (target.manager.identity(target.id, { fresh: true })?.key || null) : null;
      this.terminals.set(agent, terminal);
      this.terminalMeta.set(terminal, { agent, accountId: target.id, label: target.label, background: target.background, env, manager: target.manager, initialKey });
      if (!target.background) {
        this.notes[agent] = damage ? `${providers.get(agent).accountName} cannot start: ${damage} Repairing it in the setup terminal, then signing in.` : 'Finish sign-in in your browser or setup terminal, then check connections.';
      }
      terminal.show(true);
      if (!damage && file) this.autoSelectLogin(agent, terminal, { ...target, initialKey });
    } catch {
      this.terminals.delete(agent);
      if (!damage && !target.background) this.notes[agent] = 'Setup could not open. Try again, or install the CLI from its official website.';
    }
    this.push();
  }
  /**
   * Browser sign-in with the code pasted into Clanker (provider `pasteLogin`, e.g. `agy acp --login`). The CLI prints the Google
   * link and opens it itself (with "ask before opening external links" on, Clanker asks first); Settings shows the code field on
   * the provider's card (`logins`), and the CLI stores the token as it always does. Resolves once the link is up ({ started })
   * or the attempt ended before it ({ noLink } for a CLI without this, { cancelled }, { ok: false, error }).
   */
  pasteSignIn(agent, file, target = this.profileTarget(agent)) {
    const provider = providers.get(agent);
    return new Promise((resolveStart) => {
      void (async () => {
        if (this.confirmOpen && !(await this.confirmOpen(agent))) { resolveStart({ cancelled: true }); return; }
        const login = {
          stage: 'starting', url: '', error: '', resolve: null,
          accountId: target.id || null, accountLabel: target.label || '', background: Boolean(target.background),
        };
        this.logins.set(agent, login); this.signingIn.add(agent);
        if (!target.background) this.notes[agent] = '';
        this.push();
        const askCode = (url) => new Promise((resolve) => {
          if (this.logins.get(agent) !== login) { resolve(''); return; }
          Object.assign(login, { stage: 'waiting', url, resolve });
          this.push(); this.onLoginShown?.(agent); resolveStart({ started: true });
        });
        let result;
        try { result = await this.loginWithCode({ file, args: provider.pasteLogin, cwd: this.cwd, env: { ...process.env, ...target.env }, askCode }); }
        catch (error) { result = { ok: false, error: String(error?.message || error) }; }
        if (this.logins.get(agent) !== login) { resolveStart(result); return; } // cancelled, or the account changed meanwhile
        this.signingIn.delete(agent);
        if (result.ok) {
          this.logins.delete(agent);
          if (target.id) target.manager?.identities?.delete(target.id);
          if (target.background) {
            await Promise.resolve(this.onSignedIn?.(agent, target.id, { background: true })).catch(() => {});
          } else {
            if (this.auth[agent] === 'signin' || !this.auth[agent]) this.auth[agent] = 'ready';
            this.trustSignIn(agent); this.waitForUsage(agent); this.push();
            this.onSignedIn?.(agent, target.id, { background: false });
            await this.verify(agent).catch(() => {}); await this.check();
          }
        } else if (result.noLink || result.cancelled) this.logins.delete(agent);
        else Object.assign(login, { stage: 'failed', error: result.error || 'The sign-in did not finish.', resolve: null });
        this.push();
        resolveStart(result);
      })();
    });
  }
  /** The code (or callback address) pasted into Settings. False when no sign-in is waiting for one. */
  submitLoginCode(agent, code) {
    const login = this.logins.get(agent), value = String(code || '').trim();
    if (login?.stage !== 'waiting' || !value) return false;
    const resolve = login.resolve;
    Object.assign(login, { stage: 'verifying', resolve: null });
    this.push(); resolve(value);
    return true;
  }
  cancelLogin(agent, { quiet = false } = {}) {
    const login = this.logins.get(agent);
    if (!login) return;
    this.logins.delete(agent); this.signingIn.delete(agent);
    login.resolve?.(''); // ends the CLI's wait (lib/paste-login.js kills it)
    if (!quiet) this.push();
  }
  /** Signed in: the rail's ring spins until a live usage reading arrives (usageArrived), or 90s at most. */
  waitForUsage(agent, ms = 90_000) {
    this.usagePending.set(agent, this.now());
    clearTimeout(this.usageTimers.get(agent));
    const timer = setTimeout(() => this.usageArrived(agent), ms); timer.unref?.();
    this.usageTimers.set(agent, timer);
  }
  usageArrived(agent, { quiet = false } = {}) {
    clearTimeout(this.usageTimers.get(agent)); this.usageTimers.delete(agent);
    if (this.usagePending.delete(agent) && !quiet) this.push();
  }
  // A CLI whose bare start asks for a login method: press Enter on the default (browser sign-in) once it is up, then watch the
  // CLI's own status and close the terminal when the account works, so you never have to find the terminal at all.
  autoSelectLogin(agent, terminal, target = null) {
    const provider = providers.get(agent);
    if (provider.autoSelectLogin && !provider.login.length && (target?.background || !['connected', 'ready'].includes(this.auth[agent]))) {
      const timer = setTimeout(() => { if (this.vscode.window.terminals.includes(terminal)) terminal.sendText('', true); }, provider.autoSelectLogin);
      timer.unref?.();
    }
    if (provider.watchSignIn) this.watchSignIn(agent, terminal, { target });
  }
  watchSignIn(agent, terminal, { everyMs = 4000, forMs = 10 * 60 * 1000, target = null } = {}) {
    const until = this.now() + forMs;
    const step = async () => {
      if (this.disposed || this.terminals.get(agent) !== terminal) return;
      if (this.now() > until) return;
      if (target?.background) {
        let ready = false;
        const freshKey = target.manager?.identity(target.id, { fresh: true })?.key || null;
        if (target.initialKey) {
          ready = Boolean(freshKey && freshKey !== target.initialKey);
        } else {
          const file = this.find(agent).path;
          const { authStatus } = providers.get(agent);
          if (file && authStatus) {
            const res = await this.run(file, authStatus.args, authStatus.timeoutMs || 8000, undefined, authStatus.input || '', agent, undefined, target.env).catch(() => null);
            ready = Boolean(res && ['connected', 'ready'].includes(authStatus.interpret(res, { env: target.env, home: this.home })));
          }
        }
        if (this.disposed || this.terminals.get(agent) !== terminal) return;
        if (ready) {
          this.terminals.delete(agent);
          this.terminalMeta.delete(terminal);
          terminal.dispose();
          target.manager?.identities?.delete(target.id);
          await Promise.resolve(this.onSignedIn?.(agent, target.id, { background: true })).catch(() => {});
          this.push();
          return;
        }
        const timer = setTimeout(step, everyMs); timer.unref?.();
        return;
      }
      const state = await this.verify(agent).catch(() => 'unknown');
      if (this.disposed || this.terminals.get(agent) !== terminal) return;
      if (['connected', 'ready'].includes(state)) {
        this.trustSignIn(agent); this.notes[agent] = ''; this.terminals.delete(agent);
        this.terminalMeta.delete(terminal);
        terminal.dispose(); await this.check(); return;
      }
      const timer = setTimeout(step, everyMs); timer.unref?.();
    };
    const timer = setTimeout(step, everyMs); timer.unref?.();
  }
  // Runs the CLI's own status check. Returns the real error when the CLI cannot start at all, '' otherwise (signed out is not damage).
  async probe(agent, file) {
    try {
      const { authStatus } = providers.get(agent);
      const result = await this.run(file, authStatus.args, authStatus.timeoutMs || 8000, undefined, authStatus.input || '', agent);
      const failure = authStatus.interpret(result, { env: { ...process.env, ...accountEnv(agent) }, home: this.home }) === 'broken' ? launchFailure(result.stderr || result.stdout) : '';
      if (failure) { this.auth[agent] = 'broken'; this.codes[agent] = result.code; this.damage[agent] = failure; this.notes[agent] = `${providers.get(agent).accountName} cannot start: ${failure}`; }
      return failure;
    } catch { return ''; }
  }
  async connectAll() {
    for (const agent of providers.ids()) {
      if (providers.get(agent)?.optional && (!this.find(agent).path || this.auth[agent] === 'missing')) continue;
      await this.connect(agent);
    }
  }
  async remove(agent) {
    if (!providers.has(agent)) return;
    this.enabled.delete(agent);
    delete this.unavailable[agent];
    const terminal = this.terminals.get(agent);
    this.terminals.delete(agent);
    terminal?.dispose();
    this.notes[agent] = '';
    await this.save();
  }
  /**
   * Signs the active (or explicit `accountId`) account of a CLI out, the CLI's own way (provider `logout`): `files` it keeps the token in under the account's
   * home, `args` for a sign-out command, or `command`, typed into the CLI's own session in a terminal when the token lives somewhere
   * Clanker cannot reach (the system keyring). The card then offers "Sign in" again. { ok } once the CLI reports signed out.
   */
  async signOut(agent, { accountId = null } = {}) {
    const out = providers.get(agent)?.logout;
    const file = this.find(agent).path;
    if (!out || !file) return { ok: false };
    const target = this.profileTarget(agent, accountId);
    if (target.background) {
      const home = target.env.HOME || this.home;
      for (const rel of out.files || []) {
        const at = path.join(home, rel);
        try { if (!fs.lstatSync(at).isSymbolicLink()) fs.unlinkSync(at); } catch {}
      }
      if (out.args) await this.run(file, out.args, 15000, undefined, '', agent, undefined, target.env);
      target.manager?.identities?.delete(target.id);
      this.push();
      return { ok: true };
    }
    this.cancelLogin(agent, { quiet: true });
    this.usageArrived(agent, { quiet: true });
    delete this.expired[agent];
    const home = accountEnv(agent).HOME || this.home;
    for (const rel of out.files || []) {
      const at = path.join(home, rel);
      try { if (!fs.lstatSync(at).isSymbolicLink()) fs.unlinkSync(at); } catch {}
    }
    if (out.args) await this.run(file, out.args, 15000, undefined, '', agent);
    const signedOut = () => !['connected', 'ready'].includes(this.auth[agent]);
    if (await this.verify(agent) === 'signin' || (!out.command && signedOut())) { this.notes[agent] = ''; this.push(); return { ok: true }; }
    if (!out.command) { this.notes[agent] = 'Sign-out did not finish. Try again.'; this.push(); return { ok: false }; }
    const previous = this.terminals.get(agent);
    this.terminals.delete(agent);
    previous?.dispose();
    try {
      const env = accountEnv(agent);
      const terminal = this.vscode.window.createTerminal({ name: `Clanker sign-out · ${providers.get(agent).accountName}`, cwd: this.cwd, ...this.spec(agent, file, process.platform, []), ...(Object.keys(env).length ? { env } : {}) });
      this.terminals.set(agent, terminal);
      this.notes[agent] = `Signing out in the terminal. If it asks something first, answer it, then type ${out.command}.`;
      terminal.show(true);
      const typed = setTimeout(() => { if (this.vscode.window.terminals.includes(terminal)) terminal.sendText(out.command, true); }, out.delayMs || 3000);
      typed.unref?.();
      this.watchSignOut(agent, terminal);
    } catch { this.notes[agent] = `Could not open a terminal. Run ${providers.get(agent).cli} and type ${out.command}.`; }
    this.push();
    return { ok: false };
  }
  watchSignOut(agent, terminal, { everyMs = 4000, forMs = 2 * 60 * 1000 } = {}) {
    const until = this.now() + forMs;
    const step = async () => {
      if (this.disposed || this.terminals.get(agent) !== terminal || this.now() > until) return;
      if (await this.verify(agent).catch(() => 'unknown') === 'signin') {
        if (this.terminals.get(agent) !== terminal) return;
        this.notes[agent] = ''; this.terminals.delete(agent); terminal.dispose(); this.push(); return;
      }
      const timer = setTimeout(step, everyMs); timer.unref?.();
    };
    const timer = setTimeout(step, everyMs); timer.unref?.();
  }
  check() {
    if (this.disposed) return Promise.resolve();
    if (this.pendingCheck) return this.pendingCheck;
    this.reset(); this.checking = true; this.push();
    this.pendingCheck = this.checkAccounts().finally(() => { this.checking = false; this.pendingCheck = null; this.push(); });
    return this.pendingCheck;
  }
  // The plan behind a sign-in (providers' `entitlement`). What it finds is shown like a failed-turn flag, but it clears itself
  // once the plan is back, so only a flag that came from a failed turn waits for "Try again".
  async checkEntitlement(agent, result) {
    let found = null;
    try { found = ['connected', 'ready'].includes(this.auth[agent]) ? await providers.get(agent).entitlement?.({ result, home: this.home, env: { ...process.env, ...accountEnv(agent) }, languageServer: this.languageServer }) : null; } catch { found = undefined; }
    if (found === undefined) return;
    if (found && !this.unavailable[agent]) { this.unavailable[agent] = { ...found, at: Date.now(), source: 'plan' }; this.usageArrived(agent, { quiet: true }); }
    else if (!found && this.unavailable[agent]?.source === 'plan') delete this.unavailable[agent];
    else return;
    this.dirty = true;
  }
  async checkAgent(agent) {
    const file = this.find(agent).path;
    if (!file) { this.inconclusive.delete(agent); this.auth[agent] = 'missing'; return; }
    try {
      const { authStatus } = providers.get(agent);
      const result = await this.run(file, authStatus.args, authStatus.timeoutMs || 8000, undefined, authStatus.input || '', agent);
      // Keep the last known sign-in when the check itself fails or the provider cannot tell.
      const interrupted = result?.timedOut || result?.signal || BUSY_ERRORS.has(result?.spawnError);
      const status = interrupted ? 'unknown' : authStatus.interpret(result, { env: { ...process.env, ...accountEnv(agent) }, home: this.home });
      if (status === 'unknown') {
        if (!this.auth[agent]) this.auth[agent] = 'unknown';
        this.inconclusive.add(agent);
        this.notes[agent] = interrupted ? 'Could not check this CLI: the computer is too busy. Clanker will look again shortly.'
          : 'Could not check this CLI. Clanker will look again shortly.';
        return;
      }
      this.inconclusive.delete(agent);
      this.auth[agent] = status;
      this.codes[agent] = result.code;
      this.checkedAt[agent] = this.now();
      const gone = this.expired[agent]; // a sign-in that really ended is over once the CLI has been seen signed out and then signed in again
      if (gone) { if (!['connected', 'ready'].includes(this.auth[agent])) gone.sawBad = true; else if (gone.sawBad) delete this.expired[agent]; }
      await this.checkEntitlement(agent, result);
      if (['connected', 'ready'].includes(this.auth[agent])) this.notes[agent] = '';
      else {
        this.usageArrived(agent, { quiet: true });
        if (this.auth[agent] === 'broken') { this.damage[agent] = launchFailure(result.stderr || result.stdout); this.notes[agent] = `${providers.get(agent).accountName} cannot start: ${this.damage[agent]}`; }
      }
    } catch { if (!this.auth[agent]) this.auth[agent] = 'unknown'; this.inconclusive.add(agent); this.notes[agent] = 'Could not check this CLI. Try again.'; }
  }
  /** Asks again after the next wait of the schedule; a real answer from every CLI starts the schedule over. */
  scheduleRecheck() {
    if (this.disposed || this.recheckTimer) return;
    const wait = this.recheckMs[Math.min(this.recheckCount++, this.recheckMs.length - 1)];
    this.recheckTimer = setTimeout(() => { this.recheckTimer = null; void this.check(); }, wait);
    this.recheckTimer.unref?.();
  }
  // One CLI's sign-in, checked now (the CLI's own status command, no prompt sent). 'unknown' means the check itself failed.
  verify(agent) {
    if (!this.looking.has(agent)) this.looking.set(agent, this.look(agent).finally(() => this.looking.delete(agent)));
    return this.looking.get(agent);
  }
  async look(agent) {
    await this.checkAgent(agent);
    const inconclusive = this.inconclusive.has(agent);
    if (inconclusive) this.scheduleRecheck();
    if (this.dirty) { this.dirty = false; await this.save(); } else this.push();
    return inconclusive ? 'unknown' : this.auth[agent];
  }
  // Same, but not again if the last look is recent: most of the time you are signed in, so a send costs one look, not one per prompt.
  async ensureFresh(agent, maxAgeMs = 30000) {
    const known = this.auth[agent];
    if (known && known !== 'unknown' && this.now() - (this.checkedAt[agent] || 0) < maxAgeMs) return known;
    return this.verify(agent);
  }
  // A turn failed with a login error although the status command said "logged in": the rail shows the same fault from now on.
  markSignedOut(agent, detail = '') {
    if (!this.enabled.has(agent)) return;
    this.expired[agent] = { detail, sawBad: false };
    this.push(); this.onChange?.();
  }
  // "I signed in myself": believe it without waiting for the status command to change its mind.
  trustSignIn(agent) { if (this.expired[agent]) { delete this.expired[agent]; this.push(); } }
  // Signs in without a terminal: the CLI opens the browser itself and exits once the sign-in has been handed back to it.
  async signIn(agent, { timeoutMs = 300000 } = {}) {
    const file = this.find(agent).path;
    const { login } = providers.get(agent) || {};
    if (!file || !login?.length) return { ok: false };
    const result = await this.run(file, login, timeoutMs, undefined, '', agent);
    return { ok: result.ok };
  }
  // The one button behind the fault, wherever it is pressed (rail, chat banner, Windows popup): sign in through the browser,
  // repair or install in the setup terminal, or try the plan again. { ok: true } once the CLI works; `error` only for a
  // browser sign-in that did not finish. The caller keeps watching for the rest.
  async fix(agent) {
    const fault = this.fault(agent);
    if (!fault) return { ok: true };
    if (fault.action === 'restoreCli') { await this.restore(agent); return { ok: !this.fault(agent) }; }
    if (fault.action === 'verifyAccount') {
      await this.vscode.env.openExternal(this.vscode.Uri.parse(fault.url));
      clearTimeout(this.verifyTimer);
      this.verifyTimer = setTimeout(() => void this.check(), 60_000);
      return { ok: false };
    }
    if (fault.action !== 'fixCli') { await this.connect(agent); return { ok: false }; }
    // A sign-in that asks questions (device code, where to store the token) runs in the setup terminal; closing it checks again.
    if (providers.get(agent).terminalLogin) { await this.connect(agent, { force: true }); return { ok: !this.fault(agent) }; } // a pasted code has finished by now
    this.signingIn.add(agent); this.push();
    let result;
    try { result = await this.signIn(agent); } finally { this.signingIn.delete(agent); }
    if (!result.ok) { this.push(); return { ok: false, error: `The sign-in did not finish. Try again, or run "${providers.get(agent).cli} ${providers.get(agent).login.join(' ')}" in a terminal.` }; }
    this.trustSignIn(agent);
    await this.verify(agent);
    return { ok: !this.fault(agent) };
  }
  async checkAccounts() {
    await Promise.all(this.connectedAgents().map(agent => this.checkAgent(agent)));
    if (this.inconclusive.size) this.scheduleRecheck(); else this.recheckCount = 0;
    if (this.dirty) { this.dirty = false; await this.save(); } else this.onChange?.();
    await this.onChecked?.();
  }
  terminalClosed(terminal) {
    const meta = this.terminalMeta.get(terminal);
    this.terminalMeta.delete(terminal);
    for (const [agent, current] of this.terminals) {
      if (current !== terminal) continue;
      this.terminals.delete(agent);
      if (meta?.background) {
        meta.manager?.identities?.delete(meta.accountId);
        void Promise.resolve(this.onSignedIn?.(agent, meta.accountId, { background: true })).catch(() => {}).finally(() => this.push());
        continue;
      }
      // A terminal sign-in finishing clears a reactive "expired" flag; the check() right after confirms the actual sign-in state.
      if (providers.get(agent)?.terminalLogin) delete this.expired[agent];
      void this.check();
    }
  }
  dispose() {
    this.disposed = true;
    clearTimeout(this.recheckTimer);
    clearTimeout(this.verifyTimer);
    for (const agent of [...this.logins.keys()]) this.cancelLogin(agent, { quiet: true });
    for (const timer of this.usageTimers.values()) clearTimeout(timer);
    const terminals = [...this.terminals.values()];
    this.terminals.clear();
    terminals.forEach(terminal => terminal.dispose());
  }
}

module.exports = { CliAccounts, terminalSpec };
