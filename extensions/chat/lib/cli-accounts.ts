'use strict';

// Clanker stores provider choices, never credentials. The CLIs own account creation and browser sign-in.
const { locate, refresh, resolveShim, unixBinDirs } = require('./binary-locator.ts') as {
  locate: (agent: string) => { path: string | null };
  refresh: () => void;
  resolveShim: (file: string) => { command: string; args: string[] } | null;
  unixBinDirs: () => string[];
};
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { runCli } = require('./cli-tools.ts') as { runCli: RunCliFn };
const { callLanguageServer } = require('./antigravity-quota.ts') as {
  callLanguageServer: (...args: unknown[]) => Promise<unknown>;
};
const providers = require('./providers/index.ts') as ProvidersRegistry; // name, sign-in, install line and auth check per provider: lib/providers/<id>.js
const { launchFailure } = require('./providers/shared.ts') as { launchFailure: (text: string) => string };
const { accountEnv } = require('./gemini-accounts.ts') as { accountEnv: (agent: string) => Record<string, string> };
const { pasteLogin } = require('./paste-login.ts') as { pasteLogin: PasteLoginFn };

interface CliRunResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  signal?: NodeJS.Signals | null;
  spawnError?: string | null;
}

type RunCliFn = (
  file: string,
  args: string[],
  timeout: number,
  onLine?: ((line: string) => void) | undefined,
  input?: string,
  agent?: string,
  cwd?: string,
  envOverride?: Record<string, string> | null,
) => Promise<CliRunResult>;

interface ProviderAuthStatus {
  args: string[];
  timeoutMs?: number;
  input?: string;
  interpret: (result: CliRunResult, ctx: { env: NodeJS.ProcessEnv; home: string }) => string;
}

interface ProviderLogoutSpec {
  files?: string[];
  args?: string[];
  command?: string;
  delayMs?: number;
}

interface ProviderDef {
  id: string;
  cli: string;
  accountName: string;
  optional?: boolean;
  isAcp?: boolean;
  autoEnabled?: boolean;
  login: string[];
  install: string;
  installPosix?: string;
  terminalLogin?: boolean;
  pasteLogin?: string[];
  autoSelectLogin?: number;
  watchSignIn?: boolean;
  authStatus: ProviderAuthStatus;
  logout?: ProviderLogoutSpec;
  entitlement?: (ctx: {
    result: CliRunResult;
    home: string;
    env: NodeJS.ProcessEnv;
    languageServer: (...args: unknown[]) => Promise<unknown>;
  }) => Promise<UnavailableFailure | null | undefined> | UnavailableFailure | null | undefined;
}

interface ProvidersRegistry {
  ids(): string[];
  has(agent: string): boolean;
  get(agent: string): ProviderDef | undefined;
}

interface TerminalSpecResult {
  shellPath: string;
  shellArgs: string[];
}

interface VscodeTerminalLike {
  show(preserveFocus?: boolean): void;
  sendText(text: string, addNewLine?: boolean): void;
  dispose(): void;
}

interface VscodeLike {
  window: {
    terminals: readonly VscodeTerminalLike[];
    createTerminal(options: Record<string, unknown>): VscodeTerminalLike;
  };
  env: {
    openExternal(uri: unknown): Promise<boolean> | unknown;
  };
  Uri: {
    parse(value: string): unknown;
  };
}

interface UnavailableFailure {
  kind?: string;
  code?: number | null;
  reason?: string;
  detail?: string;
  url?: string;
  source?: string;
  [key: string]: unknown;
}

interface UnavailableRecord extends UnavailableFailure {
  at: number;
}

interface AccountsStoreData {
  enabled?: string[];
  unavailable?: Record<string, UnavailableRecord>;
  completed?: boolean;
}

interface AccountsStoreLike {
  get(): AccountsStoreData | null | undefined;
  set(data: AccountsStoreData): Promise<void> | void;
}

interface ProfileManagerLike {
  active: string | null;
  identities?: Map<string, unknown>;
  snapshot(): unknown;
  has(accountId: string): boolean;
  labelOf(accountId?: string | null): string | undefined;
  envOf(accountId: string): Record<string, string>;
  env(): Record<string, string>;
  identity(accountId: string | null, opts?: { fresh?: boolean }): { key?: string | null } | null | undefined;
}

interface ProfileTarget {
  id: string | null;
  label: string;
  background: boolean;
  env: Record<string, string>;
  manager: ProfileManagerLike | null;
}

interface ActiveLoginState {
  stage: 'starting' | 'waiting' | 'verifying' | 'failed';
  url: string;
  error: string;
  resolve: ((value: string) => void) | null;
  accountId: string | null;
  accountLabel: string;
  background: boolean;
}

interface TerminalMeta {
  agent: string;
  accountId: string | null;
  label: string;
  background: boolean;
  env: Record<string, string>;
  manager: ProfileManagerLike | null;
  initialKey: string | null;
}

interface ExpiredState {
  detail: string;
  sawBad: boolean;
}

interface PasteLoginResult {
  ok?: boolean;
  started?: boolean;
  noLink?: boolean;
  cancelled?: boolean;
  error?: string;
}

type PasteLoginFn = (opts: {
  file: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  askCode: (url: string) => Promise<string>;
}) => Promise<PasteLoginResult>;

interface AccountFault {
  kind: 'blocked' | 'verify' | 'credits' | 'plan' | 'missing' | 'broken' | 'signin';
  code: number | null;
  title: string;
  detail: string;
  url?: string;
  expired?: boolean;
  action: 'restoreCli' | 'verifyAccount' | 'connectCli' | 'fixCli';
  label: string;
  steps: string[];
}

interface CliAccountsOptions {
  vscode: VscodeLike;
  store: AccountsStoreLike;
  home?: string;
  languageServer?: (...args: unknown[]) => Promise<unknown>;
  existingUser?: boolean;
  cwd: string;
  broadcast: (message: unknown) => void;
  onChange?: () => void;
  onChecked?: () => Promise<void> | void;
  profiles?: Record<string, ProfileManagerLike>;
  find?: (agent: string) => { path: string | null };
  reset?: () => void;
  run?: RunCliFn;
  spec?: (agent: string, file: string | null, platform?: NodeJS.Platform | string, args?: string[]) => TerminalSpecResult;
  now?: () => number;
  recheckMs?: readonly number[];
  loginWithCode?: PasteLoginFn;
  confirmOpen?: ((agent: string) => Promise<boolean> | boolean) | null;
  onLoginShown?: ((agent: string) => void) | null;
  onSignedIn?: ((agent: string, accountId: string | null, opts: { background: boolean }) => Promise<void> | void) | null;
}

interface ProviderLoginSnapshot {
  stage: ActiveLoginState['stage'];
  url: string;
  error: string;
  accountId?: string;
  accountLabel?: string;
  background?: boolean;
}

interface ProviderSnapshot {
  enabled: boolean;
  unavailable: UnavailableRecord | null;
  installed: boolean;
  auth: string;
  settingUp: boolean;
  note: string;
  fault: AccountFault | null;
  login: ProviderLoginSnapshot | null;
  usagePending: boolean;
}

interface CliConnectionsSnapshot {
  type: 'cliConnections';
  setupNeeded: boolean;
  checking: boolean;
  profiles: Record<string, unknown>;
  geminiApi: unknown;
  providers: Record<string, ProviderSnapshot>;
}

/**
 * `bash -c` is not an interactive shell, so it never reads ~/.bashrc, where nvm, volta and the like put node and npm on PATH.
 * The setup line gets the same folders the binary locator searches, so `npm install -g` runs and its result is found again.
 */
function posixPathPrefix(): string {
  const dirs = unixBinDirs().filter((dir) => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } });
  return dirs.length ? `export PATH="${dirs.join(':')}:$PATH"; ` : '';
}

function terminalSpec(agent: string, file: string | null, platform: NodeJS.Platform | string = process.platform, args: string[] = providers.get(agent)?.login || []): TerminalSpecResult {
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
const RECHECK_MS: readonly number[] = [15000, 45000, 120000, 300000];
const BUSY_ERRORS = new Set<string>(['ENOMEM', 'EAGAIN', 'EMFILE', 'ENFILE']);

class CliAccounts {
  vscode: VscodeLike;
  store: AccountsStoreLike;
  profiles: Record<string, ProfileManagerLike>;
  home: string;
  languageServer: (...args: unknown[]) => Promise<unknown>;
  cwd: string;
  broadcast: (message: unknown) => void;
  onChange: (() => void) | undefined;
  onChecked: (() => Promise<void> | void) | undefined;
  find: (agent: string) => { path: string | null };
  reset: () => void;
  run: RunCliFn;
  spec: (agent: string, file: string | null, platform?: NodeJS.Platform | string, args?: string[]) => TerminalSpecResult;
  now: () => number;
  loginWithCode: PasteLoginFn;
  confirmOpen: ((agent: string) => Promise<boolean> | boolean) | null;
  onLoginShown: ((agent: string) => void) | null;
  onSignedIn: ((agent: string, accountId: string | null, opts: { background: boolean }) => Promise<void> | void) | null;
  logins: Map<string, ActiveLoginState>;
  usagePending: Map<string, number>;
  usageTimers: Map<string, ReturnType<typeof setTimeout>>;
  enabled: Set<string>;
  unavailable: Record<string, UnavailableRecord>;
  completed: boolean;
  auth: Record<string, string>;
  codes: Record<string, number | null>;
  damage: Record<string, string>;
  notes: Record<string, string>;
  terminals: Map<string, VscodeTerminalLike>;
  terminalMeta: WeakMap<VscodeTerminalLike, TerminalMeta>;
  checking: boolean;
  pendingCheck: Promise<void> | null;
  expired: Record<string, ExpiredState>;
  checkedAt: Record<string, number>;
  looking: Map<string, Promise<string>>;
  signingIn: Set<string>;
  recheckMs: readonly number[];
  recheckCount: number;
  recheckTimer: ReturnType<typeof setTimeout> | null;
  verifyTimer: ReturnType<typeof setTimeout> | null;
  inconclusive: Set<string>;
  dirty: boolean;
  disposed: boolean;

  constructor({
    vscode,
    store,
    home = os.homedir(),
    languageServer = callLanguageServer,
    existingUser = false,
    cwd,
    broadcast,
    onChange,
    onChecked,
    profiles = {},
    find = locate,
    reset = refresh,
    run = runCli,
    spec = terminalSpec,
    now = Date.now,
    recheckMs = RECHECK_MS,
    loginWithCode = pasteLogin,
    confirmOpen = null,
    onLoginShown = null,
    onSignedIn = null,
  }: CliAccountsOptions) {
    this.vscode = vscode;
    this.store = store;
    this.profiles = profiles;
    this.home = home;
    this.languageServer = languageServer;
    this.cwd = cwd;
    this.broadcast = broadcast;
    this.onChange = onChange;
    this.onChecked = onChecked;
    this.find = find;
    this.reset = reset;
    this.run = run;
    this.spec = spec;
    this.now = now;
    this.loginWithCode = loginWithCode;
    this.confirmOpen = confirmOpen;
    this.onLoginShown = onLoginShown;
    this.onSignedIn = onSignedIn;
    // A paste sign-in under way (agent -> { stage: starting | waiting | verifying | failed, url, error }), drawn by Settings as
    // the code field on the provider's card. usagePending: signed in, the first usage reading has not arrived (the ring spins).
    this.logins = new Map<string, ActiveLoginState>();
    this.usagePending = new Map<string, number>();
    this.usageTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const saved = store.get();
    const coreIds = (): string[] => providers.ids().filter((agent) => !providers.get(agent)?.optional);
    this.enabled = new Set((saved?.enabled || (existingUser ? coreIds() : [])).filter((agent) => providers.has(agent)));
    // Added but unusable: the plan ended, credits ran out, the sign-in was rejected. agent -> { kind, reason, detail, at }
    this.unavailable = Object.fromEntries(Object.entries(saved?.unavailable || {}).filter(([agent]) => this.enabled.has(agent)));
    this.completed = saved?.completed === true || (!saved && existingUser);
    this.auth = {};
    this.codes = {};
    this.damage = {};
    this.notes = {};
    this.terminals = new Map<string, VscodeTerminalLike>();
    this.terminalMeta = new WeakMap<VscodeTerminalLike, TerminalMeta>();
    this.checking = false;
    this.pendingCheck = null;
    // Sign-in ended while Clanker was working: the status command may still say "logged in" for a token the server dropped, so
    // this stays until a sign-in is seen (agent -> { detail, sawBad }). checkedAt: when each CLI's status was last read.
    this.expired = {};
    this.checkedAt = {};
    this.looking = new Map<string, Promise<string>>();
    this.signingIn = new Set<string>();
    this.recheckMs = recheckMs;
    this.recheckCount = 0;
    this.recheckTimer = null;
    this.verifyTimer = null;
    this.inconclusive = new Set<string>();
    this.dirty = false;
    this.disposed = false;
  }

  // Why an added CLI cannot be used, or null when it works. The one answer behind the rail's red ring, the chat's sign-in banner,
  // the Windows popup and the gate that holds unattended prompts (lib/auth-gate.js). `code` is the exit code of the CLI's own
  // status command (null when there is none), `action` the message the ring's button sends, `steps` what fixes it. Raw CLI
  // output is never included here: only the damaged-install line, which is the point of showing it.
  fault(agent: string): AccountFault | null {
    const provider = providers.get(agent);
    if (provider?.isAcp) return null;
    if (!this.enabled.has(agent) || !provider) return null;
    const { accountName, login } = provider;
    const rawCode = this.codes[agent];
    const code = typeof rawCode === 'number' && rawCode > 0 ? rawCode : null;
    const out = this.unavailable[agent];
    if (out?.kind === 'blocked') {
      return {
        kind: 'blocked',
        code: 403,
        title: out.reason || '',
        detail: out.detail || '',
        action: 'restoreCli',
        label: 'Allow a retry',
        steps: [
          'The provider returned a Cloudflare security block; a local sign-in status check cannot confirm recovery.',
          'Check https://status.claude.com/ and wait for the provider to recover. Then allow a retry and resume the paused queue manually.',
        ],
      };
    }
    if (out?.kind === 'verify') {
      return {
        kind: 'verify',
        code: null,
        title: out.reason || '',
        detail: out.detail || '',
        url: out.url || 'https://support.google.com/accounts?p=al_alert',
        action: 'verifyAccount',
        label: 'Verify account',
        steps: ['Press the button and verify the account in your browser. Clanker checks again a minute later.'],
      };
    }
    if (out) {
      const outCode = typeof out.code === 'number' && out.code > 0 ? out.code : null;
      return {
        kind: out.kind === 'credits' ? 'credits' : 'plan',
        code: outCode,
        title: out.reason || `${accountName} is not available.`,
        detail: out.detail || '',
        action: 'restoreCli',
        label: 'Try again',
        steps: ['Fix the plan or subscription, then press the button.'],
      };
    }
    switch (this.auth[agent]) {
      case 'missing':
        return { kind: 'missing', code: null, title: 'Not installed', detail: `${accountName} is not installed on this PC. Install it, then sign in.`, action: 'connectCli', label: 'Install & sign in', steps: ['Press the button to install it and sign in.'] };
      case 'broken':
        return { kind: 'broken', code, title: 'Cannot start', detail: this.damage[agent] || `${accountName} crashed on launch.`, action: 'connectCli', label: 'Repair & sign in', steps: ['Press the button to repair it in a setup terminal and sign in.'] };
      default:
        break;
    }
    const expired = this.expired[agent];
    if (!expired && this.auth[agent] !== 'signin') return null;
    // Antigravity has no sign-in command: its bare CLI asks for a login method (terminalLogin), and the next look notices.
    const inTerminal = !login.length && Boolean(provider.terminalLogin);
    return {
      kind: 'signin',
      expired: Boolean(expired),
      code,
      title: expired ? 'Sign-in expired' : 'Not signed in',
      detail: expired
        ? `${accountName} ended your sign-in while Clanker was working. Sign in with your browser and it works again.`
        : `${accountName} has no signed-in account. Sign in with your browser and it works again.`,
      action: login.length || inTerminal ? 'fixCli' : 'connectCli',
      label: 'Sign in',
      steps: login.length || inTerminal
        ? ['Press the button to open your browser and sign in.']
        : [`Sign in to ${accountName} in its own app.`],
    };
  }

  // "Enabled" is what the rest of Clanker asks (picker, Auto, scheduler, rail): added and not known to be out of access.
  // `connectedAgents` is what you added, which Settings lists and the setup flow checks.
  // Custom ACP agents (`isAcp: true`) are explicitly user-configured and enabled immediately without a built-in CLI sign-in.
  connectedAgents(): string[] { return providers.ids().filter((agent) => !providers.get(agent)?.isAcp && this.enabled.has(agent)); }
  enabledAgents(): string[] {
    const builtin = this.connectedAgents().filter((agent) => !this.unavailable[agent]);
    // ACP agents and self-enabling providers (Dots: enabled while People has a connected agent) need no sign-in here.
    const acp = providers.ids().filter((agent) => (providers.get(agent)?.isAcp || providers.get(agent)?.autoEnabled) && !this.unavailable[agent]);
    return [...builtin, ...acp];
  }
  isEnabled(agent: string): boolean {
    if (providers.get(agent)?.isAcp || providers.get(agent)?.autoEnabled) return !this.unavailable[agent];
    return this.enabled.has(agent) && !this.unavailable[agent];
  }
  isUnavailable(agent: string): boolean { return Boolean(this.unavailable[agent]); }
  autoAgents(agents: readonly string[]): string[] { return agents.filter((agent) => this.isEnabled(agent) && this.find(agent).path && !this.fault(agent)); }
  async checkAutoAgents(agents: readonly string[]): Promise<string[]> {
    await Promise.all(agents.filter((agent) => this.isEnabled(agent) && this.find(agent).path).map((agent) => this.ensureFresh(agent)));
    return this.autoAgents(agents);
  }
  async markUnavailable(agent: string, failure: UnavailableFailure): Promise<void> {
    if (!this.enabled.has(agent) || this.unavailable[agent]) return;
    this.unavailable[agent] = { ...failure, at: Date.now() };
    await this.save();
  }
  async restore(agent: string): Promise<void> {
    if (!this.unavailable[agent]) return;
    delete this.unavailable[agent];
    await this.save();
    await this.check(); // a plan that is still missing is flagged again straight away
  }
  snapshot(): CliConnectionsSnapshot {
    const geminiApiKeys = require('./gemini-api-keys.ts') as { getCurrent?: () => { snapshot(): unknown } | null };
    return {
      type: 'cliConnections',
      setupNeeded: !this.completed,
      checking: this.checking,
      profiles: Object.fromEntries(Object.entries(this.profiles).map(([agent, profile]) => [agent, profile.snapshot()])),
      geminiApi: geminiApiKeys.getCurrent?.()?.snapshot() || null,
      providers: Object.fromEntries(providers.ids().map((agent) => {
        const activeLogin = this.logins.get(agent);
        const login: ProviderLoginSnapshot | null = activeLogin
          ? {
            stage: activeLogin.stage,
            url: activeLogin.url,
            error: activeLogin.error,
            ...(activeLogin.accountId ? { accountId: activeLogin.accountId, accountLabel: activeLogin.accountLabel || '', background: Boolean(activeLogin.background) } : {}),
          }
          : null;
        return [agent, {
          enabled: this.enabled.has(agent),
          unavailable: this.unavailable[agent] || null,
          installed: Boolean(this.find(agent).path) && this.auth[agent] !== 'missing',
          auth: this.auth[agent] || 'unknown',
          settingUp: this.terminals.has(agent) || this.signingIn.has(agent),
          note: this.notes[agent] || '',
          fault: this.fault(agent),
          login,
          usagePending: this.usagePending.has(agent),
        }];
      })),
    };
  }
  push(): void { this.broadcast(this.snapshot()); }
  async save(): Promise<void> {
    await this.store.set({ enabled: this.connectedAgents(), unavailable: this.unavailable, completed: this.completed });
    this.onChange?.();
    this.push();
  }
  async accountChanged(agent: string, { signedOut = false }: { signedOut?: boolean } = {}): Promise<void> {
    this.cancelLogin(agent, { quiet: true });
    this.usageArrived(agent, { quiet: true });
    const terminal = this.terminals.get(agent);
    this.terminals.delete(agent);
    terminal?.dispose();
    delete this.auth[agent];
    delete this.expired[agent];
    delete this.unavailable[agent];
    this.notes[agent] = '';
    if (signedOut) { this.auth[agent] = 'signin'; await this.save(); return; }
    await this.save();
    await this.check();
  }
  profileTarget(agent: string, accountId: string | null = null): ProfileTarget {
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
  async complete(): Promise<void> { this.completed = true; await this.save(); }
  // `force`: open the setup terminal even if the status check says signed in (an ended sign-in the check cannot see).
  // `accountId`: sign into a specific profile without switching the active account when it differs from `manager.active`.
  async connect(agent: string, { force = false, accountId = null }: { force?: boolean; accountId?: string | null } = {}): Promise<void> {
    const provider = providers.get(agent);
    if (!providers.has(agent) || !provider) return;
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
    if (!damage && file && provider.pasteLogin && !(await this.pasteSignIn(agent, file, target)).noLink) return;
    try {
      const env = target.env;
      const title = target.background && target.label
        ? `Clanker sign-in · ${provider.accountName} (${target.label})`
        : `Clanker setup · ${provider.accountName}`;
      const terminal = this.vscode.window.createTerminal({ name: title, cwd: this.cwd, ...this.spec(agent, damage ? null : file), ...(Object.keys(env).length ? { env } : {}) });
      const initialKey = target.background && target.manager ? (target.manager.identity(target.id, { fresh: true })?.key || null) : null;
      this.terminals.set(agent, terminal);
      this.terminalMeta.set(terminal, { agent, accountId: target.id, label: target.label, background: target.background, env, manager: target.manager, initialKey });
      if (!target.background) {
        this.notes[agent] = damage ? `${provider.accountName} cannot start: ${damage} Repairing it in the setup terminal, then signing in.` : 'Finish sign-in in your browser or setup terminal, then check connections.';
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
  pasteSignIn(agent: string, file: string, target: ProfileTarget = this.profileTarget(agent)): Promise<PasteLoginResult> {
    const provider = providers.get(agent)!;
    return new Promise<PasteLoginResult>((resolveStart) => {
      void (async () => {
        if (this.confirmOpen && !(await this.confirmOpen(agent))) { resolveStart({ cancelled: true }); return; }
        const login: ActiveLoginState = {
          stage: 'starting',
          url: '',
          error: '',
          resolve: null,
          accountId: target.id || null,
          accountLabel: target.label || '',
          background: Boolean(target.background),
        };
        this.logins.set(agent, login);
        this.signingIn.add(agent);
        if (!target.background) this.notes[agent] = '';
        this.push();
        const askCode = (url: string): Promise<string> => new Promise<string>((resolve) => {
          if (this.logins.get(agent) !== login) { resolve(''); return; }
          Object.assign(login, { stage: 'waiting' as const, url, resolve });
          this.push();
          this.onLoginShown?.(agent);
          resolveStart({ started: true });
        });
        let result: PasteLoginResult;
        try { result = await this.loginWithCode({ file, args: provider.pasteLogin || [], cwd: this.cwd, env: { ...process.env, ...target.env }, askCode }); }
        catch (error: unknown) { result = { ok: false, error: String(error instanceof Error ? error.message : error) }; }
        if (this.logins.get(agent) !== login) { resolveStart(result); return; } // cancelled, or the account changed meanwhile
        this.signingIn.delete(agent);
        if (result.ok) {
          this.logins.delete(agent);
          if (target.id) target.manager?.identities?.delete(target.id);
          if (target.background) {
            await Promise.resolve(this.onSignedIn?.(agent, target.id, { background: true })).catch(() => {});
          } else {
            if (this.auth[agent] === 'signin' || !this.auth[agent]) this.auth[agent] = 'ready';
            this.trustSignIn(agent);
            this.waitForUsage(agent);
            this.push();
            this.onSignedIn?.(agent, target.id, { background: false });
            await this.verify(agent).catch(() => {});
            await this.check();
          }
        } else if (result.noLink || result.cancelled) this.logins.delete(agent);
        else Object.assign(login, { stage: 'failed' as const, error: result.error || 'The sign-in did not finish.', resolve: null });
        this.push();
        resolveStart(result);
      })();
    });
  }
  /** The code (or callback address) pasted into Settings. False when no sign-in is waiting for one. */
  submitLoginCode(agent: string, code: string): boolean {
    const login = this.logins.get(agent);
    const value = String(code || '').trim();
    if (login?.stage !== 'waiting' || !value || !login.resolve) return false;
    const resolve = login.resolve;
    Object.assign(login, { stage: 'verifying' as const, resolve: null });
    this.push();
    resolve(value);
    return true;
  }
  cancelLogin(agent: string, { quiet = false }: { quiet?: boolean } = {}): void {
    const login = this.logins.get(agent);
    if (!login) return;
    this.logins.delete(agent);
    this.signingIn.delete(agent);
    login.resolve?.(''); // ends the CLI's wait (lib/paste-login.js kills it)
    if (!quiet) this.push();
  }
  /** Signed in: the rail's ring spins until a live usage reading arrives (usageArrived), or 90s at most. */
  waitForUsage(agent: string, ms: number = 90_000): void {
    this.usagePending.set(agent, this.now());
    const prevTimer = this.usageTimers.get(agent);
    if (prevTimer) clearTimeout(prevTimer);
    const timer = setTimeout(() => this.usageArrived(agent), ms);
    timer.unref?.();
    this.usageTimers.set(agent, timer);
  }
  usageArrived(agent: string, { quiet = false }: { quiet?: boolean } = {}): void {
    const prevTimer = this.usageTimers.get(agent);
    if (prevTimer) clearTimeout(prevTimer);
    this.usageTimers.delete(agent);
    if (this.usagePending.delete(agent) && !quiet) this.push();
  }
  // A CLI whose bare start asks for a login method: press Enter on the default (browser sign-in) once it is up, then watch the
  // CLI's own status and close the terminal when the account works, so you never have to find the terminal at all.
  autoSelectLogin(agent: string, terminal: VscodeTerminalLike, target: (ProfileTarget & { initialKey?: string | null }) | null = null): void {
    const provider = providers.get(agent);
    if (!provider) return;
    if (provider.autoSelectLogin && !provider.login.length && (target?.background || !['connected', 'ready'].includes(this.auth[agent]))) {
      const timer = setTimeout(() => { if (this.vscode.window.terminals.includes(terminal)) terminal.sendText('', true); }, provider.autoSelectLogin);
      timer.unref?.();
    }
    if (provider.watchSignIn) this.watchSignIn(agent, terminal, { target });
  }
  watchSignIn(
    agent: string,
    terminal: VscodeTerminalLike,
    { everyMs = 4000, forMs = 10 * 60 * 1000, target = null }: { everyMs?: number; forMs?: number; target?: (ProfileTarget & { initialKey?: string | null }) | null } = {},
  ): void {
    const until = this.now() + forMs;
    const step = async (): Promise<void> => {
      if (this.disposed || this.terminals.get(agent) !== terminal) return;
      if (this.now() > until) return;
      if (target?.background) {
        let ready = false;
        const freshKey = target.manager?.identity(target.id, { fresh: true })?.key || null;
        if (target.initialKey) {
          ready = Boolean(freshKey && freshKey !== target.initialKey);
        } else {
          const file = this.find(agent).path;
          const authStatus = providers.get(agent)?.authStatus;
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
          if (target.id) target.manager?.identities?.delete(target.id);
          await Promise.resolve(this.onSignedIn?.(agent, target.id, { background: true })).catch(() => {});
          this.push();
          return;
        }
        const timer = setTimeout(step, everyMs);
        timer.unref?.();
        return;
      }
      const state = await this.verify(agent).catch(() => 'unknown');
      if (this.disposed || this.terminals.get(agent) !== terminal) return;
      if (['connected', 'ready'].includes(state)) {
        this.trustSignIn(agent);
        this.notes[agent] = '';
        this.terminals.delete(agent);
        this.terminalMeta.delete(terminal);
        terminal.dispose();
        await this.check();
        return;
      }
      const timer = setTimeout(step, everyMs);
      timer.unref?.();
    };
    const timer = setTimeout(step, everyMs);
    timer.unref?.();
  }
  // Runs the CLI's own status check. Returns the real error when the CLI cannot start at all, '' otherwise (signed out is not damage).
  async probe(agent: string, file: string): Promise<string> {
    try {
      const provider = providers.get(agent);
      if (!provider) return '';
      const { authStatus } = provider;
      const result = await this.run(file, authStatus.args, authStatus.timeoutMs || 8000, undefined, authStatus.input || '', agent);
      const failure = authStatus.interpret(result, { env: { ...process.env, ...accountEnv(agent) }, home: this.home }) === 'broken' ? launchFailure(result.stderr || result.stdout) : '';
      if (failure) {
        this.auth[agent] = 'broken';
        this.codes[agent] = result.code;
        this.damage[agent] = failure;
        this.notes[agent] = `${provider.accountName} cannot start: ${failure}`;
      }
      return failure;
    } catch { return ''; }
  }
  async connectAll(): Promise<void> {
    for (const agent of providers.ids()) {
      if (providers.get(agent)?.optional && (!this.find(agent).path || this.auth[agent] === 'missing')) continue;
      await this.connect(agent);
    }
  }
  async remove(agent: string): Promise<void> {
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
  async signOut(agent: string, { accountId = null }: { accountId?: string | null } = {}): Promise<{ ok: boolean }> {
    const provider = providers.get(agent);
    const out = provider?.logout;
    const file = this.find(agent).path;
    if (!provider || !out || !file) return { ok: false };
    const target = this.profileTarget(agent, accountId);
    if (target.background) {
      const home = target.env.HOME || this.home;
      for (const rel of out.files || []) {
        const at = path.join(home, rel);
        try { if (!fs.lstatSync(at).isSymbolicLink()) fs.unlinkSync(at); } catch {}
      }
      if (out.args) await this.run(file, out.args, 15000, undefined, '', agent, undefined, target.env);
      if (target.id) target.manager?.identities?.delete(target.id);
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
    const signedOut = (): boolean => !['connected', 'ready'].includes(this.auth[agent]);
    if (await this.verify(agent) === 'signin' || (!out.command && signedOut())) { this.notes[agent] = ''; this.push(); return { ok: true }; }
    const logoutCommand = out.command;
    if (!logoutCommand) { this.notes[agent] = 'Sign-out did not finish. Try again.'; this.push(); return { ok: false }; }
    const previous = this.terminals.get(agent);
    this.terminals.delete(agent);
    previous?.dispose();
    try {
      const env = accountEnv(agent);
      const terminal = this.vscode.window.createTerminal({ name: `Clanker sign-out · ${provider.accountName}`, cwd: this.cwd, ...this.spec(agent, file, process.platform, []), ...(Object.keys(env).length ? { env } : {}) });
      this.terminals.set(agent, terminal);
      this.notes[agent] = `Signing out in the terminal. If it asks something first, answer it, then type ${logoutCommand}.`;
      terminal.show(true);
      const typed = setTimeout(() => { if (this.vscode.window.terminals.includes(terminal)) terminal.sendText(logoutCommand, true); }, out.delayMs || 3000);
      typed.unref?.();
      this.watchSignOut(agent, terminal);
    } catch { this.notes[agent] = `Could not open a terminal. Run ${provider.cli} and type ${logoutCommand}.`; }
    this.push();
    return { ok: false };
  }
  watchSignOut(agent: string, terminal: VscodeTerminalLike, { everyMs = 4000, forMs = 2 * 60 * 1000 }: { everyMs?: number; forMs?: number } = {}): void {
    const until = this.now() + forMs;
    const step = async (): Promise<void> => {
      if (this.disposed || this.terminals.get(agent) !== terminal || this.now() > until) return;
      if (await this.verify(agent).catch(() => 'unknown') === 'signin') {
        if (this.terminals.get(agent) !== terminal) return;
        this.notes[agent] = '';
        this.terminals.delete(agent);
        terminal.dispose();
        this.push();
        return;
      }
      const timer = setTimeout(step, everyMs);
      timer.unref?.();
    };
    const timer = setTimeout(step, everyMs);
    timer.unref?.();
  }
  check(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.pendingCheck) return this.pendingCheck;
    this.reset();
    this.checking = true;
    this.push();
    this.pendingCheck = this.checkAccounts().finally(() => { this.checking = false; this.pendingCheck = null; this.push(); });
    return this.pendingCheck;
  }
  // The plan behind a sign-in (providers' `entitlement`). What it finds is shown like a failed-turn flag, but it clears itself
  // once the plan is back, so only a flag that came from a failed turn waits for "Try again".
  async checkEntitlement(agent: string, result: CliRunResult): Promise<void> {
    const provider = providers.get(agent);
    let found: UnavailableFailure | null | undefined = null;
    try {
      found = ['connected', 'ready'].includes(this.auth[agent])
        ? await provider?.entitlement?.({ result, home: this.home, env: { ...process.env, ...accountEnv(agent) }, languageServer: this.languageServer })
        : null;
    } catch { found = undefined; }
    if (found === undefined) return;
    if (found && !this.unavailable[agent]) {
      this.unavailable[agent] = { ...found, at: Date.now(), source: 'plan' };
      this.usageArrived(agent, { quiet: true });
    } else if (!found && this.unavailable[agent]?.source === 'plan') {
      delete this.unavailable[agent];
    } else {
      return;
    }
    this.dirty = true;
  }
  async checkAgent(agent: string): Promise<void> {
    const file = this.find(agent).path;
    if (!file) { this.inconclusive.delete(agent); this.auth[agent] = 'missing'; return; }
    try {
      const provider = providers.get(agent);
      if (!provider) return;
      const { authStatus } = provider;
      const result = await this.run(file, authStatus.args, authStatus.timeoutMs || 8000, undefined, authStatus.input || '', agent);
      // Keep the last known sign-in when the check itself fails or the provider cannot tell.
      const interrupted = Boolean(result?.timedOut || result?.signal || (result?.spawnError && BUSY_ERRORS.has(result.spawnError)));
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
        if (this.auth[agent] === 'broken') {
          this.damage[agent] = launchFailure(result.stderr || result.stdout);
          this.notes[agent] = `${provider.accountName} cannot start: ${this.damage[agent]}`;
        }
      }
    } catch {
      if (!this.auth[agent]) this.auth[agent] = 'unknown';
      this.inconclusive.add(agent);
      this.notes[agent] = 'Could not check this CLI. Try again.';
    }
  }
  /** Asks again after the next wait of the schedule; a real answer from every CLI starts the schedule over. */
  scheduleRecheck(): void {
    if (this.disposed || this.recheckTimer) return;
    const wait = this.recheckMs[Math.min(this.recheckCount++, this.recheckMs.length - 1)];
    this.recheckTimer = setTimeout(() => { this.recheckTimer = null; void this.check(); }, wait);
    this.recheckTimer.unref?.();
  }
  // One CLI's sign-in, checked now (the CLI's own status command, no prompt sent). 'unknown' means the check itself failed.
  verify(agent: string): Promise<string> {
    const existing = this.looking.get(agent);
    if (existing) return existing;
    const pending = this.look(agent).finally(() => this.looking.delete(agent));
    this.looking.set(agent, pending);
    return pending;
  }
  async look(agent: string): Promise<string> {
    await this.checkAgent(agent);
    const inconclusive = this.inconclusive.has(agent);
    if (inconclusive) this.scheduleRecheck();
    if (this.dirty) { this.dirty = false; await this.save(); } else this.push();
    return inconclusive ? 'unknown' : this.auth[agent];
  }
  // Same, but not again if the last look is recent: most of the time you are signed in, so a send costs one look, not one per prompt.
  async ensureFresh(agent: string, maxAgeMs: number = 30000): Promise<string> {
    const known = this.auth[agent];
    if (known && known !== 'unknown' && this.now() - (this.checkedAt[agent] || 0) < maxAgeMs) return known;
    return this.verify(agent);
  }
  // A turn failed with a login error although the status command said "logged in": the rail shows the same fault from now on.
  markSignedOut(agent: string, detail: string = ''): void {
    if (!this.enabled.has(agent)) return;
    this.expired[agent] = { detail, sawBad: false };
    this.push();
    this.onChange?.();
  }
  // "I signed in myself": believe it without waiting for the status command to change its mind.
  trustSignIn(agent: string): void { if (this.expired[agent]) { delete this.expired[agent]; this.push(); } }
  // Signs in without a terminal: the CLI opens the browser itself and exits once the sign-in has been handed back to it.
  async signIn(agent: string, { timeoutMs = 300000 }: { timeoutMs?: number } = {}): Promise<{ ok: boolean }> {
    const file = this.find(agent).path;
    const login = providers.get(agent)?.login;
    if (!file || !login?.length) return { ok: false };
    const result = await this.run(file, login, timeoutMs, undefined, '', agent);
    return { ok: result.ok };
  }
  // The one button behind the fault, wherever it is pressed (rail, chat banner, Windows popup): sign in through the browser,
  // repair or install in the setup terminal, or try the plan again. { ok: true } once the CLI works; `error` only for a
  // browser sign-in that did not finish. The caller keeps watching for the rest.
  async fix(agent: string): Promise<{ ok: boolean; error?: string }> {
    const fault = this.fault(agent);
    if (!fault) return { ok: true };
    if (fault.action === 'restoreCli') { await this.restore(agent); return { ok: !this.fault(agent) }; }
    if (fault.action === 'verifyAccount') {
      await this.vscode.env.openExternal(this.vscode.Uri.parse(fault.url || ''));
      if (this.verifyTimer) clearTimeout(this.verifyTimer);
      this.verifyTimer = setTimeout(() => void this.check(), 60_000);
      return { ok: false };
    }
    if (fault.action !== 'fixCli') { await this.connect(agent); return { ok: false }; }
    const provider = providers.get(agent);
    // A sign-in that asks questions (device code, where to store the token) runs in the setup terminal; closing it checks again.
    if (provider?.terminalLogin) { await this.connect(agent, { force: true }); return { ok: !this.fault(agent) }; } // a pasted code has finished by now
    this.signingIn.add(agent);
    this.push();
    let result: { ok: boolean };
    try { result = await this.signIn(agent); } finally { this.signingIn.delete(agent); }
    if (!result.ok) {
      this.push();
      return { ok: false, error: `The sign-in did not finish. Try again, or run "${provider?.cli || agent} ${(provider?.login || []).join(' ')}" in a terminal.` };
    }
    this.trustSignIn(agent);
    await this.verify(agent);
    return { ok: !this.fault(agent) };
  }
  async checkAccounts(): Promise<void> {
    await Promise.all(this.connectedAgents().map((agent) => this.checkAgent(agent)));
    if (this.inconclusive.size) this.scheduleRecheck(); else this.recheckCount = 0;
    if (this.dirty) { this.dirty = false; await this.save(); } else this.onChange?.();
    await this.onChecked?.();
  }
  terminalClosed(terminal: VscodeTerminalLike): void {
    const meta = this.terminalMeta.get(terminal);
    this.terminalMeta.delete(terminal);
    for (const [agent, current] of this.terminals) {
      if (current !== terminal) continue;
      this.terminals.delete(agent);
      if (meta?.background) {
        if (meta.accountId) meta.manager?.identities?.delete(meta.accountId);
        void Promise.resolve(this.onSignedIn?.(agent, meta.accountId, { background: true })).catch(() => {}).finally(() => this.push());
        continue;
      }
      // A terminal sign-in finishing clears a reactive "expired" flag; the check() right after confirms the actual sign-in state.
      if (providers.get(agent)?.terminalLogin) delete this.expired[agent];
      void this.check();
    }
  }
  dispose(): void {
    this.disposed = true;
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    if (this.verifyTimer) clearTimeout(this.verifyTimer);
    for (const agent of [...this.logins.keys()]) this.cancelLogin(agent, { quiet: true });
    for (const timer of this.usageTimers.values()) clearTimeout(timer);
    const terminals = [...this.terminals.values()];
    this.terminals.clear();
    terminals.forEach((terminal) => terminal.dispose());
  }
}

module.exports = { CliAccounts, terminalSpec };
