'use strict';

// Version checks, updates and model discovery for the agent CLIs. Everything here
// asks the CLI itself (`--version`, `update`, `debug models`, `models`) so it
// follows whatever the user installed; only "what is the newest release" needs
// the npm registry. Claude reports its models through the SDK initialization
// handshake, without sending a prompt or generating a response.

const { execFile } = require('node:child_process') as typeof import('node:child_process');
const https = require('node:https') as typeof import('node:https');
const { locate, resolveShim, headlessEnv } = require('./binary-locator.ts') as {
  locate: (agent: string) => { path: string | null };
  resolveShim: (file: string) => { command: string; args: string[] } | null;
  headlessEnv: (file: string) => Record<string, string>;
};
const { cliTelemetry } = require('./cli-telemetry.ts') as {
  cliTelemetry: (agent?: string) => { args: string[]; env: Record<string, string> };
};
const { accountEnv } = require('./gemini-accounts.ts') as {
  accountEnv: (agent?: string) => Record<string, string>;
};
const desktopApps = require('./desktop-apps.ts') as DesktopAppsModule;
const { MODEL_CATALOG, normalizeModels, setModelCatalog, setFavoriteModels, setEnabledAgents } = require('./model-catalog.ts') as ModelCatalogModule;
const { withPrompt, cleanPrompt, promptFor } = require('../webview-src/scripts/model-prompts.ts') as ModelPromptsModule;

const providers = require('./providers/index.ts') as ProvidersRegistry; // what to run per provider: lib/providers/<id>.js
const { parseVersion } = require('./providers/shared.ts') as { parseVersion: (text: string) => string | null };

interface ModelEntry {
  id: string;
  agent: string;
  model: string;
  label: string;
  effort?: string;
  isDefault?: boolean;
  isAcp?: boolean;
  [key: string]: unknown;
}

interface ModelPromptEntry {
  text: string;
  label: string;
}

type ModelPromptsMap = Record<string, ModelPromptEntry>;

interface ModelSettingEntry {
  permissionMode: 'ask' | 'auto' | 'fullAccess';
}

type ModelSettingsMap = Record<string, ModelSettingEntry>;

interface FetchResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<FetchResponseLike>;

interface CliRunResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  signal: NodeJS.Signals | null;
  spawnError: string | null;
}

interface ReleaseStatusResult {
  latest: string | null;
  error: string | null;
}

interface VersionInfo {
  version: string | null;
  latest: string | null;
  error: string | null;
  outdated: boolean;
}

interface DesktopAppInfo {
  name?: string;
  version?: string | null;
  latest?: string | null;
  outdated?: boolean;
  size?: number | null;
  [key: string]: unknown;
}

interface AppProgressUpdate {
  line?: string;
  progress?: number;
}

interface UpdateOutcome {
  ok: boolean;
  message: string;
  verifiedStatus?: VersionInfo;
}

interface UpdateNote {
  ok: boolean;
  text: string;
  completedAt: number;
}

interface UpdatingState {
  startedAt: number;
  estimateMs: number;
  line: string;
  background: boolean;
}

interface AppUpdatingState {
  startedAt: number;
  estimateMs: number;
  line: string;
  background: boolean;
  queued: boolean;
  progress: number | null;
}

interface DesktopAppsModule {
  isBundledBinary(agent: string, binPath: string | null): boolean;
  updateApp(
    agent: string,
    opts?: {
      onLine?: (update: string | AppProgressUpdate) => void;
      onProgress?: (update: string | AppProgressUpdate) => void;
      size?: number | null;
    },
  ): Promise<UpdateOutcome>;
  checkApps(opts: { fetchText: (url: string) => Promise<string> }): Promise<Record<string, DesktopAppInfo>>;
}

interface ModelCatalogModule {
  MODEL_CATALOG: ModelEntry[];
  normalizeModels(models: readonly ModelEntry[]): ModelEntry[];
  setModelCatalog(models: readonly ModelEntry[]): void;
  setFavoriteModels(models: readonly ModelEntry[]): void;
  setEnabledAgents(agents: readonly string[]): void;
}

interface ModelPromptsModule {
  withPrompt(prompts: ModelPromptsMap, model: string, label: string, text: string): ModelPromptsMap;
  cleanPrompt(text: string): string;
  promptFor(prompts: ModelPromptsMap, option: ModelEntry): string;
}

interface ProviderDef {
  id: string;
  name?: string;
  cli: string;
  isAcp?: boolean;
  versionArgs?: string[];
  updateArgs?: string[];
  npmPackage?: string;
  latestVersion?: (fetchImpl: FetchLike) => Promise<string | null>;
  parseModels: (text: string) => ModelEntry[];
  parseLatest: (text: string) => string | null;
  discoverModels: (ctx: {
    file: string;
    runCli: (
      binary: string,
      args: string[],
      timeout: number,
      onLine?: (line: string) => void,
      input?: string,
    ) => Promise<CliRunResult>;
  }) => Promise<ModelEntry[] | null>;
}

interface ProvidersRegistry {
  ids(): string[];
  all(): ProviderDef[];
  has(agent: string): boolean;
  get(agent: string): ProviderDef | undefined;
  displayList(): unknown;
  accentCss(): string;
}

interface ProviderBusyRun {
  starting?: boolean;
  planning?: boolean;
  startup?: { agent?: string };
  remote?: boolean;
  streamEngine?: { hasBackgroundAgents?: boolean };
  externalCodexTurn?: boolean;
  turnAgent?: string;
  turn?: { agentId?: string } | null;
  activeAssistantMessage?: { agent?: string };
}

interface ProviderBusyHost {
  typingAt?: number;
  activeAgent?: string;
}

interface ProviderBusyContext {
  runs?: Iterable<ProviderBusyRun>;
  hosts?: Iterable<ProviderBusyHost>;
  now?: number;
}

interface ValueStore<T> {
  get(): T;
  set(value: T): void;
}

interface AccountsLike {
  enabledAgents(): string[];
  isEnabled(agent: string): boolean;
}

type DiscoveredModelsEntry = ModelEntry[] | { error: string } | null;

interface UpdateTarget {
  agent: string;
  kind: 'cli' | 'app';
}

interface UpdateOptions {
  background?: boolean;
}

interface CliHubOptions {
  store: ValueStore<ModelEntry[]>;
  promptStore: ValueStore<ModelPromptsMap>;
  settingsStore?: ValueStore<ModelSettingsMap>;
  cacheStore?: ValueStore<ModelEntry[]>;
  seenProvidersStore?: ValueStore<string[]>;
  broadcast: (message: unknown) => void;
  discover?: (enabled?: string[]) => Promise<Record<string, DiscoveredModelsEntry>>;
  accounts?: AccountsLike | null;
  checkVersionsImpl?: () => Promise<Record<string, VersionInfo>>;
  autoUpdateEnabled?: () => boolean;
  autoUpdateAppsEnabled?: () => boolean;
  checkAppsImpl?: () => Promise<Record<string, DesktopAppInfo>>;
  updateAppImpl?: DesktopAppsModule['updateApp'];
  isBusy?: (agent: string) => boolean;
  beforeUpdate?: (agent: string) => Promise<void> | void;
  updateCliImpl?: (agent: string, onLine?: (line: string) => void) => Promise<UpdateOutcome>;
  installedVersionImpl?: (agent: string) => Promise<string | null>;
  releaseStatusImpl?: (agent: string) => Promise<ReleaseStatusResult>;
  now?: () => number;
}

interface CliStatusSnapshot {
  type: 'cliStatus';
  versions: Record<string, VersionInfo>;
  checking: boolean;
  updating: Record<string, UpdatingState>;
  notes: Record<string, UpdateNote | string>;
  apps: Record<string, DesktopAppInfo>;
  appUpdating: Record<string, AppUpdatingState>;
  appNotes: Record<string, UpdateNote | string>;
  bundled: string[];
  catalog: ModelEntry[];
  prompts: ModelPromptsMap;
  modelSettings: ModelSettingsMap;
  fetched: ModelEntry[];
  modelErrors: Record<string, string>;
  favorites: string[];
  modelsBusy: boolean;
  updates: string[];
}

const DEFAULT_UPDATE_MS = 20000; // no CLI reports how far along `update` is; the bar paces itself on the last run
const AUTO_RETRY_MS = 6 * 60 * 60 * 1000;

function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return String(error);
}

function errorCauseOrMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'cause' in error) {
    const cause = (error as { cause?: unknown }).cause;
    if (cause && typeof cause === 'object' && 'message' in cause && typeof (cause as { message?: unknown }).message === 'string' && (cause as { message: string }).message) {
      return (cause as { message: string }).message;
    }
  }
  return errorMessageOf(error);
}

// Pending prompts use the updated binary when they dispatch. Protect running
// work and a start in flight, where the CLI might already be opening.
function providerBusy(agent: string, { runs = [], hosts = [], now = Date.now() }: ProviderBusyContext = {}): boolean {
  for (const run of runs) {
    if ((run.starting || run.planning) && (!run.startup?.agent || run.startup.agent === agent)) return true;
    if ((run.remote || run.streamEngine?.hasBackgroundAgents) && agent === 'claude') return true;
    if (run.externalCodexTurn && agent === 'codex') return true;
    const active = run.turnAgent || run.turn?.agentId || run.activeAssistantMessage?.agent;
    if (run.turn && (!active || active === agent)) return true;
  }
  return [...hosts].some((host) => Boolean(host.typingAt && now - host.typingAt < 30000 && host.activeAgent === agent));
}

// Extension hosts can replace global fetch with their own network stack.
// Public release feeds also work through Node's native HTTPS transport.
async function fetchRelease(url: string): Promise<FetchResponseLike> {
  try { return await globalThis.fetch(url, { signal: AbortSignal.timeout(8000) }); }
  catch {
    return new Promise<FetchResponseLike>((resolve, reject) => {
      const request = https.get(url, (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => { text += chunk; });
        response.on('error', reject);
        response.on('end', () => {
          const status = response.statusCode ?? 0;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            text: async () => text,
            json: async () => JSON.parse(text) as unknown,
          });
        });
      });
      const timer = setTimeout(() => request.destroy(new Error('Release check timed out')), 8000);
      request.on('close', () => clearTimeout(timer));
      request.on('error', reject);
    });
  }
}

function isNewer(latest: string | null | undefined, current: string | null | undefined): boolean {
  const a = String(latest || '').split('.').map(Number);
  const b = String(current || '').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return false;
}

// Each provider parses its own CLI's model list (lib/providers/<id>.js); these hand back the normalized catalog entries.
const parseCodexModels = (text: string): ModelEntry[] => normalizeModels(providers.get('codex')!.parseModels(text));
const parseClaudeModels = (text: string): ModelEntry[] => normalizeModels(providers.get('claude')!.parseModels(text));
const parseAgyModels = (text: string): ModelEntry[] => normalizeModels(providers.get('gemini')!.parseModels(text));
const parseAgyLatest = (text: string): string | null => providers.get('gemini')!.parseLatest(text);

/**
 * Runs a CLI (npm .cmd shims included) headless; never rejects. stdin is closed at once: `codex update` and
 * `agy update` wait on an open stdin pipe and would sit there until the timeout. `onLine` hears each output line.
 */
function runCli(
  file: string,
  args: string[],
  timeout: number,
  onLine?: ((line: string) => void) | undefined,
  input: string = '',
  agent?: string,
  cwd?: string,
  envOverride: Record<string, string> | null = null,
): Promise<CliRunResult> {
  const telemetry = cliTelemetry(agent);
  const isCmd = /\.cmd$/i.test(file);
  const shim = isCmd ? resolveShim(file) : null;
  const shell = isCmd && !shim;
  return new Promise<CliRunResult>((resolve) => {
    const child = execFile(
      shim ? shim.command : shell ? `"${file}"` : file,
      [...(shim ? shim.args : []), ...telemetry.args, ...args],
      {
        cwd,
        windowsHide: true,
        timeout,
        shell,
        maxBuffer: 16 << 20,
        env: { ...process.env, ...headlessEnv(file), ...telemetry.env, ...(envOverride || accountEnv(agent)) },
      },
      (error, stdout, stderr) => resolve({
        ok: !error,
        code: error ? (typeof error.code === 'number' && Number.isInteger(error.code) ? error.code : null) : 0,
        stdout: String(stdout),
        stderr: String(stderr || error?.message || ''),
        timedOut: Boolean(error?.killed),
        signal: error?.signal || null,
        spawnError: error && typeof error.code === 'string' ? error.code : null,
      }),
    );
    child.stdin?.on('error', () => {}); // a CLI may exit before it reads initialization
    child.stdin?.end(input);
    if (onLine) {
      for (const stream of [child.stdout, child.stderr]) {
        stream?.on('data', (chunk: Buffer | string) => String(chunk).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).forEach(onLine));
      }
    }
  });
}

/**
 * The installed version, from `<cli> --version`. A slow first start (a cold disk, a virus scan) used to time the 8s
 * attempt out and leave the version blank until the next check hours later, so it gets a longer second try; and a
 * version printed to stderr, or with a non-zero exit, still counts.
 */
async function installedVersion(agent: string): Promise<string | null> {
  const file = locate(agent).path;
  if (!file) return null;
  const args = agent === 'grok' ? ['--no-auto-update', '--version'] : providers.get(agent)?.versionArgs || ['--version'];
  for (const timeout of [10000, 25000]) {
    const { stdout, stderr } = await runCli(file, args, timeout, undefined, '', agent);
    const version = parseVersion(stdout) || parseVersion(stderr);
    if (version) return version;
  }
  return null;
}

type GrokInstaller = 'internal' | 'npm' | 'gh-release' | 'winget';
type GrokStatus = VersionInfo & { installer: GrokInstaller | null };

const GROK_CHECK = ['--no-auto-update', 'update', '--check', '--json'];
const GROK_MANUAL_NPM = 'For an npm install, open a terminal with Node.js and npm on PATH and run npm install -g @xai-official/grok@latest.';
const GROK_MANUAL_WINGET = 'Quit Grok, then update it through WinGet (xAI.GrokBuild).';

function grokVersion(value: unknown): string | null {
  return typeof value === 'string' && value.length < 100
    && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.test(value) ? value : null;
}

function grokFailure(result: CliRunResult, installer: GrokInstaller | null, verb: 'check' | 'update', detail = ''): string {
  const hint = installer === 'npm' ? GROK_MANUAL_NPM : 'Close other Grok sessions, then retry or run grok update in a terminal.';
  // Use diagnostics to classify the failure, not to echo CLI output (which may contain private paths or credentials).
  const output = detail + '\n' + result.stderr;
  const reason = result.timedOut ? 'timed out'
    : result.spawnError === 'ENOENT' || /program not found|no such file or directory|command not found|os error 2\b/i.test(output) ? 'could not start a required program'
      : /permission denied|access is denied|eacces|eperm|sharing violation|os error (?:5|13|32)\b/i.test(output) ? 'could not access the installation'
        : result.code ? 'failed (exit ' + result.code + ')' : 'could not confirm the installed release';
  return 'Grok ' + verb + ' ' + reason + '. ' + hint;
}

// Ask the exact CLI we're using. A global npm dist-tag says nothing about a native,
// WinGet, alpha, or policy-pinned installation. xAI's JSON can carry "error" even on exit 0.
async function checkGrokUpdate(file: string, run: typeof runCli = runCli): Promise<GrokStatus> {
  const result = await run(file, GROK_CHECK, 20000, undefined, '', 'grok');
  let raw: Record<string, unknown> | null = null;
  try {
    const data: unknown = JSON.parse(result.stdout.trim());
    if (data && typeof data === 'object' && !Array.isArray(data)) raw = data as Record<string, unknown>;
  } catch { /* Older or broken launchers may not produce JSON. */ }
  const route = raw?.installer;
  const installer = route === 'internal' || route === 'npm' || route === 'gh-release' || route === 'winget' ? route : null;
  const version = grokVersion(raw?.currentVersion);
  const latest = grokVersion(raw?.latestVersion);
  const detail = typeof raw?.error === 'string' ? raw.error : '';
  if (!result.ok || !raw || detail || (raw.error != null && typeof raw.error !== 'string')
      || !version || !latest || typeof raw.updateAvailable !== 'boolean') {
    return { version, latest: null, outdated: false, installer, error: grokFailure(result, installer, 'check', detail) };
  }
  if (installer === 'winget' && raw.updateAvailable) return { version, latest: null, outdated: false, installer, error: GROK_MANUAL_WINGET };
  if (!installer && raw.updateAvailable) {
    return { version, latest: null, outdated: false, installer, error: 'Grok did not identify its installer. Update it using the original installation method.' };
  }
  return { version, latest, outdated: raw.updateAvailable, installer, error: null };
}

async function updateGrok(file: string, onLine?: (line: string) => void, run: typeof runCli = runCli): Promise<UpdateOutcome> {
  const snapshot = ({ version, latest, error, outdated }: GrokStatus): VersionInfo => ({ version, latest, error, outdated });
  const before = await checkGrokUpdate(file, run);
  if (before.error) return { ok: false, message: before.error, verifiedStatus: snapshot(before) };
  if (!before.outdated) {
    const message = before.version === before.latest ? 'Grok is already up to date' : 'No update available for this Grok installation';
    return { ok: true, message: message + ' (' + before.version + ').', verifiedStatus: snapshot(before) };
  }
  // Never run an installer script, select a different package or override xAI policy.
  const result = await run(file, ['--no-auto-update', 'update'], 180000, onLine ? line => {
    // Official progress can include personal paths. Keep the existing UI progress estimate and use safe phase labels.
    if (/download/i.test(line)) onLine('Downloading Grok…');
    else if (/install|extract/i.test(line)) onLine('Installing Grok…');
  } : undefined, '', 'grok');
  const after = await checkGrokUpdate(file, run);
  // A concurrent updater can succeed even if our invocation fails. Require a newly
  // observed version of the same kind, not just an exit code or a message.
  const changed = Boolean(after.version && before.version !== after.version && before.installer === after.installer);
  if (changed && (after.version === before.latest || (!after.error && !after.outdated))) {
    return { ok: true, message: 'Grok updated to ' + after.version + '.', verifiedStatus: snapshot(after) };
  }
  const verifiedStatus = snapshot(after.error && (!after.version || after.version === before.version) ? before : after);
  const sameInstall = before.installer === after.installer;
  if (!result.ok) return { ok: false, message: grokFailure(result, before.installer, 'update'), verifiedStatus };
  const message = after.error || !sameInstall
    ? 'Grok ran its updater, but the installed version could not be verified. Select Check, then retry if an update is still offered.'
    : 'Grok is still ' + (!changed ? 'on ' + before.version : 'below the available release')
      + '. Close other Grok sessions and retry. If it persists, run grok update in a terminal.';
  return { ok: false, message, verifiedStatus };
}

/** The newest release: the provider's own `latestVersion(fetch)` when it has one (agy is not on npm), else the npm registry. */
async function latestVersion(agent: string, fetchImpl: FetchLike = fetchRelease): Promise<string> {
  const provider = providers.get(agent);
  let latest: string | null | undefined;
  const checkedFetch: FetchLike = async (url, init) => {
    const res = await fetchImpl(url, init);
    if (!res.ok) throw new Error(`Release service returned HTTP ${res.status}`);
    return res;
  };
  if (provider?.latestVersion) latest = await provider.latestVersion(checkedFetch);
  else if (provider?.npmPackage) {
    const res = await checkedFetch(`https://registry.npmjs.org/${provider.npmPackage}/latest`, { signal: AbortSignal.timeout(8000) });
    const data = await res.json() as { version?: string };
    latest = parseVersion(String(data?.version || ''));
  }
  if (!latest) throw new Error('Release service did not report an available version');
  return latest;
}

async function releaseStatus(agent: string, fetchImpl?: FetchLike): Promise<ReleaseStatusResult> {
  if (agent === 'grok') {
    const file = locate(agent).path;
    if (!file) return { latest: null, error: null };
    const { latest, error } = await checkGrokUpdate(file);
    return { latest, error };
  }
  try { return { latest: await latestVersion(agent, fetchImpl), error: null }; }
  catch (error: unknown) { return { latest: null, error: errorCauseOrMessage(error) }; }
}

async function checkVersions(): Promise<Record<string, VersionInfo>> {
  const entries = await Promise.all(providers.ids().filter((agent) => !providers.get(agent)?.isAcp).map(async (agent): Promise<[string, VersionInfo]> => {
    if (agent === 'grok') {
      const file = locate(agent).path;
      if (!file) return [agent, { version: null, latest: null, error: null, outdated: false }];
      const { version, latest, error, outdated } = await checkGrokUpdate(file);
      return [agent, { version: version || await installedVersion(agent), latest, error, outdated }];
    }
    const [version, release] = await Promise.all([installedVersion(agent), releaseStatus(agent)]);
    return [agent, { version, ...release, outdated: Boolean(version && release.latest && isNewer(release.latest, version)) }];
  }));
  return Object.fromEntries(entries);
}

/** Every CLI updates itself, by default with `<cli> update`. */
async function updateCli(agent: string, onLine?: (line: string) => void): Promise<UpdateOutcome> {
  const file = locate(agent).path;
  if (!file) return { ok: false, message: 'CLI not found' };
  if (agent === 'grok') return updateGrok(file, onLine);
  const { ok, stdout, stderr } = await runCli(file, providers.get(agent)?.updateArgs || ['update'], 180000, onLine, '', agent);
  // npm's cleanup warnings are noise; the last line that is not one carries the outcome.
  const lines = (ok ? stdout : stderr || stdout).split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !/^npm warn/i.test(line));
  return { ok, message: lines.at(-1) || (ok ? 'Updated' : 'Update failed') };
}

/**
 * Each enabled provider's models, from its own discovery; null for an unavailable one: a failed refresh keeps its last
 * good cache. A discovery that throws gives `{ error }`: Settings shows the reason and that provider's list is emptied.
 */
async function fetchModels(enabled: string[] = providers.ids()): Promise<Record<string, DiscoveredModelsEntry>> {
  const entries = await Promise.all(providers.all().map(async (provider): Promise<[string, DiscoveredModelsEntry]> => {
    if (!enabled.includes(provider.id)) return [provider.id, null];
    const file = provider.isAcp ? (locate(provider.id).path || provider.cli) : locate(provider.id).path;
    if (!file) return [provider.id, null];
    try {
      const found = await provider.discoverModels({
        file,
        runCli: (binary, args, timeout, onLine, input) => runCli(binary, args, timeout, onLine, input, provider.id),
      });
      return [provider.id, found ? normalizeModels(found) : null];
    } catch (error: unknown) {
      (require('./log.ts') as { error: (...args: unknown[]) => void }).error('model discovery', `${provider.name || provider.id}:`, error);
      return [provider.id, { error: errorMessageOf(error) }];
    }
  }));
  return Object.fromEntries(entries);
}

/**
 * The shared state behind the update icon and Settings > Models: installed/latest versions, the models the CLIs
 * report, and the starred ones. `broadcast` posts to every open chat window; favourites persist through the store.
 */
class CliHub {
  autoUpdateEnabled: () => boolean;
  autoUpdateAppsEnabled: () => boolean;
  isBusy: (agent: string) => boolean;
  beforeUpdate: (agent: string) => Promise<void> | void;
  updateCli: (agent: string, onLine?: (line: string) => void) => Promise<UpdateOutcome>;
  installedVersion: (agent: string) => Promise<string | null>;
  releaseStatus: (agent: string) => Promise<ReleaseStatusResult>;
  now: () => number;
  autoAttempts: Record<string, number>;
  apps: Record<string, DesktopAppInfo>;
  appUpdating: Record<string, AppUpdatingState>;
  appNotes: Record<string, UpdateNote | string>;
  appAttempts: Record<string, number>;
  appPromises: Map<string, Promise<void>>;
  appQueue: Promise<void>;
  checkApps: () => Promise<Record<string, DesktopAppInfo>>;
  updateAppImpl: DesktopAppsModule['updateApp'];
  updatePromises: Map<string, Promise<void>>;
  accounts: AccountsLike | null;
  store: ValueStore<ModelEntry[]>;
  promptStore: ValueStore<ModelPromptsMap>;
  prompts: ModelPromptsMap;
  settingsStore: ValueStore<ModelSettingsMap> | undefined;
  modelSettings: ModelSettingsMap;
  broadcast: (message: unknown) => void;
  versions: Record<string, VersionInfo>;
  checkVersions: () => Promise<Record<string, VersionInfo>>;
  checking: boolean;
  versionCheck: Promise<void> | null;
  installedCheck: Promise<PromiseSettledResult<void>[]> | null;
  cacheStore: ValueStore<ModelEntry[]> | undefined;
  seenProvidersStore: ValueStore<string[]> | undefined;
  seenProviders: Set<string>;
  discover: (enabled?: string[]) => Promise<Record<string, DiscoveredModelsEntry>>;
  fetched: ModelEntry[];
  updating: Record<string, UpdatingState>;
  durations: Record<string, number>;
  notes: Record<string, UpdateNote | string>;
  modelsBusy: boolean;
  modelErrors: Record<string, string>;

  constructor({
    store,
    promptStore,
    settingsStore,
    cacheStore,
    seenProvidersStore,
    broadcast,
    discover = fetchModels,
    accounts = null,
    checkVersionsImpl = checkVersions,
    autoUpdateEnabled = () => false,
    autoUpdateAppsEnabled = () => false,
    checkAppsImpl,
    updateAppImpl = desktopApps.updateApp,
    isBusy = () => true,
    beforeUpdate = async () => {},
    updateCliImpl = updateCli,
    installedVersionImpl = installedVersion,
    releaseStatusImpl = releaseStatus,
    now = Date.now,
  }: CliHubOptions) {
    this.autoUpdateEnabled = autoUpdateEnabled;
    this.autoUpdateAppsEnabled = autoUpdateAppsEnabled;
    this.isBusy = isBusy;
    this.beforeUpdate = beforeUpdate;
    this.updateCli = updateCliImpl;
    this.installedVersion = installedVersionImpl;
    this.releaseStatus = releaseStatusImpl;
    this.now = now;
    this.autoAttempts = {};
    // Desktop apps (ChatGPT, Claude Desktop) installed from an apt repository: { [agent]: { name, version, latest, outdated } }.
    this.apps = {};
    this.appUpdating = {};
    this.appNotes = {};
    this.appAttempts = {};
    this.appPromises = new Map<string, Promise<void>>();
    this.appQueue = Promise.resolve();
    this.checkApps = checkAppsImpl || (async () => ({})); // the extension passes `checkDesktopApps`; tests never touch the system
    this.updateAppImpl = updateAppImpl;
    this.updatePromises = new Map<string, Promise<void>>();
    this.accounts = accounts;
    this.store = store; // { get(): entry[], set(entry[]) }
    this.promptStore = promptStore; // { get(): { [modelId]: { text, label } }, set(map) }: the per-model prompts (model-prompts.js)
    this.prompts = promptStore.get();
    this.settingsStore = settingsStore;
    this.modelSettings = settingsStore?.get() || {};
    this.broadcast = broadcast;
    this.versions = {};
    this.checkVersions = checkVersionsImpl;
    this.checking = false;
    this.versionCheck = null;
    this.installedCheck = null;
    this.cacheStore = cacheStore;
    this.seenProvidersStore = seenProvidersStore;
    this.seenProviders = new Set<string>(seenProvidersStore?.get() || []);
    this.discover = discover;
    this.fetched = normalizeModels(cacheStore?.get() || []);
    this.updating = {}; // agent -> { startedAt, estimateMs, line }: updates run side by side, each with its own entry
    this.durations = {}; // agent -> how long its last update took, the next progress bar's pace
    this.notes = {}; // the last update's outcome per agent
    this.modelsBusy = false;
    this.modelErrors = {}; // agent -> why its last model discovery failed
    const savedFavorites = this.store.get();
    this.rememberProviders([...this.fetched, ...savedFavorites]);
    const migratedFavorites = normalizeModels(savedFavorites);
    for (const entry of savedFavorites) {
      const migrated = migratedFavorites.find((model) => model.agent === entry.agent && model.model === entry.model && model.effort === entry.effort);
      if (!migrated || migrated.id === entry.id) continue;
      if (this.prompts[entry.id] && !this.prompts[migrated.id]) this.prompts = { ...this.prompts, [migrated.id]: this.prompts[entry.id] };
      if (this.modelSettings[entry.id] && !this.modelSettings[migrated.id]) this.modelSettings = { ...this.modelSettings, [migrated.id]: this.modelSettings[entry.id] };
    }
    if (savedFavorites.some((entry, i) => entry.id !== migratedFavorites[i]?.id)) {
      this.store.set(migratedFavorites);
      this.promptStore.set(this.prompts);
      this.settingsStore?.set(this.modelSettings);
    }
    setEnabledAgents(this.accounts?.enabledAgents() || providers.ids());
    setModelCatalog(this.fetched);
    setFavoriteModels(this.store.get());
  }

  snapshot(): CliStatusSnapshot {
    const favorites = this.store.get().map((entry) => entry.id);
    const bundled = Object.keys(this.apps).filter((agent) => this.usesBundledBinary(agent));
    const updates = [...new Set(this.updateTargets(bundled).map(({ agent }) => agent))];
    return {
      type: 'cliStatus',
      versions: this.versions,
      checking: this.checking,
      updating: this.updating,
      notes: this.notes,
      apps: this.apps,
      appUpdating: this.appUpdating,
      appNotes: this.appNotes,
      bundled,
      catalog: [...MODEL_CATALOG],
      prompts: this.prompts,
      modelSettings: this.modelSettings,
      fetched: this.available(),
      modelErrors: this.modelErrors,
      favorites,
      modelsBusy: this.modelsBusy,
      updates,
    };
  }

  push(): void {
    this.broadcast({ type: 'modelPrompts', models: this.available().filter((option) => promptFor(this.prompts, option)).map((option) => option.id) });
    this.broadcast(this.snapshot());
  }

  available(): ModelEntry[] { return this.fetched.filter((entry) => this.accounts?.isEnabled(entry.agent) !== false); }

  rememberProviders(models: readonly ModelEntry[]): void {
    const count = this.seenProviders.size;
    for (const { agent } of models) if (agent) this.seenProviders.add(agent);
    if (this.seenProviders.size !== count) this.seenProvidersStore?.set([...this.seenProviders]);
  }

  connectionsChanged(): void {
    setEnabledAgents(this.accounts?.enabledAgents() || providers.ids());
    this.broadcast({ type: 'modelCatalog', catalog: [...MODEL_CATALOG], available: this.available(), providers: providers.displayList(), accentCss: providers.accentCss() });
    this.push();
  }

  /** Re-read favorite models, per-model prompts and permission overrides after remote settings sync applies them. */
  reloadSyncedStores(): void {
    const savedFavorites = Array.isArray(this.store.get()) ? this.store.get() : [];
    const migratedFavorites = normalizeModels(savedFavorites);
    const rawPrompts = this.promptStore.get();
    this.prompts = rawPrompts && typeof rawPrompts === 'object' ? { ...rawPrompts } : {};
    const rawSettings = this.settingsStore?.get();
    this.modelSettings = rawSettings && typeof rawSettings === 'object' ? { ...rawSettings } : {};
    setFavoriteModels(migratedFavorites);
    this.broadcast({ type: 'modelCatalog', catalog: [...MODEL_CATALOG], available: this.available(), providers: providers.displayList(), accentCss: providers.accentCss() });
    this.push();
  }

  /** Merge live custom ACP agent models into the catalog + picker immediately on config changes. */
  syncAcpModels(acpModels: readonly ModelEntry[] = []): void {
    const prevAcpIds = new Set(this.fetched.filter((entry) => entry.isAcp).map((entry) => entry.id));
    const nonAcp = this.fetched.filter((entry) => !entry.isAcp);
    const normalizedAcp = normalizeModels(acpModels);
    const nextAcpIds = new Set(normalizedAcp.map((entry) => entry.id));

    this.fetched = normalizeModels([...nonAcp, ...normalizedAcp]);
    setEnabledAgents(this.accounts?.enabledAgents() || providers.ids());
    setModelCatalog(this.fetched);

    // Keep user-configured custom ACP agents directly selectable in the model picker:
    // drop removed ACP entries, update renamed/edited entries, and auto-favorite newly discovered ones.
    // When an agent discovers many models (e.g. OpenCode), auto-favorite its default + up to 4 models
    // on initial discovery so the picker stays focused while all models remain searchable in Settings > Models.
    const existingFavs = this.store.get();
    const keptFavs = existingFavs.filter((entry) => {
      if (entry.isAcp || String(entry.id || '').startsWith('acp:')) return nextAcpIds.has(entry.id);
      return true;
    }).map((entry) => normalizedAcp.find((m) => m.id === entry.id) || entry);
    const keptIds = new Set(keptFavs.map((entry) => entry.id));
    const agentsWithKeptFavs = new Set(keptFavs.filter((e) => e.isAcp).map((e) => e.agent));
    const addedFavs: ModelEntry[] = [];
    const byAgent = new Map<string, ModelEntry[]>();
    for (const entry of normalizedAcp) {
      let bucket = byAgent.get(entry.agent);
      if (!bucket) { bucket = []; byAgent.set(entry.agent, bucket); }
      bucket.push(entry);
    }
    for (const [agent, agentModels] of byAgent.entries()) {
      const freshModels = agentModels.filter((entry) => !keptIds.has(entry.id) && !prevAcpIds.has(entry.id));
      if (!freshModels.length) continue;
      if (agentsWithKeptFavs.has(agent)) continue;
      const defaults = freshModels.filter((m) => m.isDefault);
      const others = freshModels.filter((m) => !m.isDefault);
      const picked = [...defaults, ...others].slice(0, 4);
      addedFavs.push(...picked);
    }
    const nextFavs = normalizeModels([...keptFavs, ...addedFavs]);

    this.store.set(nextFavs);
    this.cacheStore?.set(this.fetched);
    setFavoriteModels(nextFavs);
    this.broadcast({ type: 'modelCatalog', catalog: [...MODEL_CATALOG], available: this.available(), providers: providers.displayList(), accentCss: providers.accentCss() });
    this.push();
  }

  check(): Promise<void> {
    if (this.versionCheck) return this.versionCheck;
    const previous = this.versions;
    this.checking = true;
    this.push();
    const appCheck = Promise.resolve().then(() => this.checkApps()).then((apps) => { if (!Object.keys(this.appUpdating).length) this.apps = apps || {}; }).catch(() => {});
    this.versionCheck = Promise.all([this.checkVersions(), appCheck]).then(([versions]) => {
      for (const [agent, info] of Object.entries(versions)) {
        // An update or a local version refresh may have completed while the
        // release service was responding. Never put its older version back.
        if (!this.updating[agent] && this.versions[agent] === previous[agent]) this.setVersion(agent, info);
      }
    }).finally(() => {
      this.checking = false;
      this.versionCheck = null;
      this.push();
    });
    return this.versionCheck;
  }

  setVersion(agent: string, info: VersionInfo, clearResolvedError = true): void {
    this.versions = { ...this.versions, [agent]: info };
    const existingNote = this.notes[agent];
    const current = agent === 'grok' ? info.version === info.latest && !info.error && !info.outdated : !isNewer(info.latest, info.version);
    if (clearResolvedError && info.version && info.latest && current && typeof existingNote === 'object' && existingNote?.ok === false) {
      const { [agent]: _staleNote, ...notes } = this.notes;
      this.notes = notes;
    }
  }

  // A CLI's own updater (or another IDE window) can finish after `update`
  // reports "already in progress". Re-read local versions without polling
  // release services or starting another update, even with auto-update off.
  refreshInstalled(): Promise<PromiseSettledResult<void>[]> {
    if (this.installedCheck) return this.installedCheck;
    const previous = this.versions;
    this.installedCheck = Promise.allSettled(Object.entries(previous)
      .filter(([agent, info]) => {
        const note = this.notes[agent];
        return !this.updating[agent] && (info.outdated || (typeof note === 'object' && note?.ok === false));
      })
      .map(async ([agent, info]) => {
        const version = await this.installedVersion(agent);
        if (!version || this.updating[agent] || this.versions[agent] !== info) return;
        const outdated = agent === 'grok' ? info.outdated && info.latest !== version : Boolean(info.latest && isNewer(info.latest, version));
        this.setVersion(agent, { ...info, version, outdated });
      })).finally(() => {
      this.installedCheck = null;
      this.push();
    });
    return this.installedCheck;
  }

  updateTargets(bundled: string[] = Object.keys(this.apps).filter((agent) => this.usesBundledBinary(agent))): UpdateTarget[] {
    return providers.ids().filter((agent) => this.accounts?.isEnabled(agent) !== false).flatMap((agent): UpdateTarget[] => [
      ...(this.versions[agent]?.outdated && !bundled.includes(agent) ? [{ agent, kind: 'cli' as const }] : []),
      ...(this.apps[agent]?.outdated ? [{ agent, kind: 'app' as const }] : []),
    ]);
  }

  async updateAll(): Promise<PromiseSettledResult<void>[]> {
    let targets = this.updateTargets();
    if (!targets.length && !Object.keys(this.versions).length) {
      await this.check();
      targets = this.updateTargets();
    }
    return Promise.allSettled(targets.map(({ agent, kind }) => (kind === 'cli' ? this.update(agent) : this.updateApp(agent))));
  }

  async autoUpdate(): Promise<PromiseSettledResult<void>[] | undefined> {
    if (!this.autoUpdateEnabled() || this.checking) return;
    return Promise.allSettled(this.updateTargets().filter(({ agent, kind }) => kind === 'cli' && !this.updating[agent]
      && !this.isBusy(agent) && this.now() >= (this.autoAttempts[agent] || 0))
      .map(({ agent }) => {
        this.autoAttempts[agent] = this.now() + AUTO_RETRY_MS;
        return this.update(agent, { background: true });
      }));
  }

  update(agent: string, options?: UpdateOptions): Promise<void> {
    // The copy Clanker runs lives inside the desktop app: only the app's own update replaces it (the CLI updater cannot).
    if (this.apps[agent] && this.usesBundledBinary(agent)) return this.updateApp(agent, options);
    const existing = this.updatePromises.get(agent);
    if (existing) return existing;
    const promise = this.performUpdate(agent, options).finally(() => this.updatePromises.delete(agent));
    this.updatePromises.set(agent, promise);
    return promise;
  }

  usesBundledBinary(agent: string): boolean { return desktopApps.isBundledBinary(agent, locate(agent).path); }

  pendingUpdate(agent: string): Promise<PromiseSettledResult<void>[]> | undefined {
    const cli = this.updatePromises.get(agent);
    const app = this.appPromises.get(agent);
    if (cli || app) return Promise.allSettled([cli, app]);
    return undefined;
  }

  /** Upgrades the provider's desktop app through the system password dialog; apt updates are serialized so they never collide on the dpkg lock. */
  updateApp(agent: string, options?: UpdateOptions): Promise<void> {
    const existing = this.appPromises.get(agent);
    if (existing) return existing;
    if (!this.apps[agent]) return Promise.resolve();
    const otherId = Object.keys(this.appUpdating).find((id) => id !== agent);
    const size = this.apps[agent]?.size || null;
    const estimateMs = this.durations[`app:${agent}`] || (size && size > 0 ? Math.max(90000, Math.round((size / 1.5e6) * 1000)) : 90000);
    let run: Promise<void>;
    if (otherId) {
      const otherName = this.apps[otherId]?.name || 'the other app';
      this.appUpdating = { ...this.appUpdating, [agent]: { startedAt: Date.now(), estimateMs, line: `Waiting for ${otherName} update to finish…`, background: Boolean(options?.background), queued: true, progress: null } };
      this.appNotes = { ...this.appNotes, [agent]: '' };
      this.push();
      run = this.appQueue.catch(() => {}).then(() => this.performAppUpdate(agent, options));
    } else {
      run = this.performAppUpdate(agent, options);
    }
    this.appQueue = run.catch(() => {});
    const promise = run.finally(() => this.appPromises.delete(agent));
    this.appPromises.set(agent, promise);
    return promise;
  }

  async performAppUpdate(agent: string, { background = false }: UpdateOptions = {}): Promise<void> {
    if (!this.apps[agent]) {
      if (this.appUpdating[agent]) {
        const { [agent]: _drop, ...rest } = this.appUpdating;
        this.appUpdating = rest;
        this.push();
      }
      return;
    }
    const startedAt = Date.now();
    const size = this.apps[agent]?.size || null;
    const estimateMs = this.durations[`app:${agent}`] || (size && size > 0 ? Math.max(90000, Math.round((size / 1.5e6) * 1000)) : 90000);
    let lastProgress = -1;
    const track = (update: string | AppProgressUpdate): void => {
      const current = this.appUpdating[agent];
      if (!current) return;
      const nextLine = typeof update === 'string' ? update : (update?.line ?? current.line);
      const nextProgress = typeof update === 'object' && typeof update?.progress === 'number'
        ? Math.max(0, Math.min(1, update.progress)) : current.progress;
      if (nextLine === current.line && (nextProgress == null || Math.abs(nextProgress - lastProgress) < 0.01)) return;
      if (typeof nextProgress === 'number') lastProgress = nextProgress;
      this.appUpdating = { ...this.appUpdating, [agent]: { ...current, line: nextLine, progress: nextProgress } };
      this.push();
    };
    this.appUpdating = { ...this.appUpdating, [agent]: { startedAt, estimateMs, line: '', background, queued: false, progress: null } };
    this.appNotes = { ...this.appNotes, [agent]: '' };
    this.push();
    let result: UpdateOutcome;
    try {
      await this.beforeUpdate(agent);
      result = await this.updateAppImpl(agent, { onLine: track, onProgress: track, size });
    } catch (error: unknown) { result = { ok: false, message: errorMessageOf(error) }; }
    this.durations[`app:${agent}`] = Date.now() - startedAt;
    const { [agent]: _done, ...rest } = this.appUpdating;
    this.appUpdating = rest;
    this.appNotes = { ...this.appNotes, [agent]: { ok: result.ok, text: result.message, completedAt: Date.now() } };
    try { this.apps = (await this.checkApps()) || this.apps; } catch { /* keep the last known state */ }
    // The app's bundled CLI changed with it.
    void this.refreshInstalled();
    this.push();
  }

  async autoUpdateApps(): Promise<PromiseSettledResult<void>[] | undefined> {
    if (!this.autoUpdateAppsEnabled() || this.checking) return;
    return Promise.allSettled(Object.keys(this.apps).filter((agent) => this.apps[agent].outdated
      && this.accounts?.isEnabled(agent) !== false && !this.appUpdating[agent]
      && !this.isBusy(agent) && this.now() >= (this.appAttempts[agent] || 0))
      .map((agent) => {
        this.appAttempts[agent] = this.now() + AUTO_RETRY_MS; // a dismissed password dialog is not shown again for hours
        return this.updateApp(agent, { background: true });
      }));
  }

  async performUpdate(agent: string, { background = false }: UpdateOptions = {}): Promise<void> {
    if (!providers.has(agent) || this.updating[agent]) return;
    const previousVersion = this.versions[agent]?.version || null;
    const startedAt = Date.now();
    const track = (line: string): void => {
      if (this.updating[agent]) {
        this.updating = { ...this.updating, [agent]: { ...this.updating[agent], line } };
        this.push();
      }
    };
    this.updating = { ...this.updating, [agent]: { startedAt, estimateMs: this.durations[agent] || DEFAULT_UPDATE_MS, line: '', background } };
    this.notes = { ...this.notes, [agent]: '' };
    this.push();
    let result: UpdateOutcome;
    let version: string | null;
    let release: ReleaseStatusResult;
    try {
      await this.beforeUpdate(agent);
      result = await this.updateCli(agent, background ? undefined : track);
      if (result.verifiedStatus) {
        version = result.verifiedStatus.version || previousVersion;
        release = result.verifiedStatus;
      } else {
        [version, release] = await Promise.all([this.installedVersion(agent), this.releaseStatus(agent)]);
      }
    } catch (error: unknown) {
      const message = errorMessageOf(error);
      result = { ok: false, message };
      version = this.versions[agent]?.version ?? null;
      release = { latest: this.versions[agent]?.latest ?? null, error: message };
    }
    this.durations[agent] = Date.now() - startedAt;
    const { [agent]: _done, ...rest } = this.updating;
    this.updating = rest;
    // Keep the last known release if a post-update network lookup fails.
    const latest = result.verifiedStatus ? release.latest : release.latest || this.versions[agent]?.latest || null;
    const outdated = result.verifiedStatus?.outdated ?? Boolean(version && latest && isNewer(latest, version));
    // A CLI updater can exit 0 without upgrading (e.g. channel lag or a mismatched release track): surface its message instead of claiming success.
    const unchanged = !result.verifiedStatus && Boolean(result.ok && outdated && previousVersion && version === previousVersion);
    const noteText = unchanged
      ? (result.message && result.message !== 'Updated' ? `${result.message} (still v${version}, latest v${latest})` : `Still on v${version} after update (latest v${latest})`)
      : result.message;
    this.notes = { ...this.notes, [agent]: { ok: result.ok && !unchanged, text: noteText, completedAt: Date.now() } };
    this.setVersion(agent, { version, latest, error: release.error, outdated }, !result.verifiedStatus);
    this.push();
  }

  async refreshModels(): Promise<void> {
    if (this.modelsBusy) return;
    this.modelsBusy = true;
    this.push();
    try {
      const discovered = await this.discover(this.accounts?.enabledAgents() || providers.ids());
      const previous = this.fetched;
      const errorOf = (agent: string): string | null => {
        const val = discovered[agent];
        return val && !Array.isArray(val) && typeof val.error === 'string' ? val.error : null;
      };
      const failed = (agent: string): boolean => errorOf(agent) !== null;
      this.modelErrors = Object.fromEntries(providers.ids().filter(failed).map((agent) => [agent, errorOf(agent)!]));
      this.fetched = normalizeModels(providers.ids().flatMap((agent) => {
        if (failed(agent)) return [];
        const found = discovered[agent];
        return Array.isArray(found) ? found : previous.filter((entry) => entry.agent === agent);
      }));
      // First discovery for a provider starts with its reported default. Every
      // heart remains editable even after an empty discovery result or a restart.
      const favorites = this.store.get();
      const defaults = this.fetched.filter((entry) => entry.isDefault && !this.seenProviders.has(entry.agent)
        && !favorites.some((favorite) => favorite.agent === entry.agent));
      const next = [...favorites, ...defaults];
      if (defaults.length) this.store.set(next);
      this.rememberProviders(this.fetched);
      this.cacheStore?.set(this.fetched);
      setModelCatalog(this.fetched);
      setFavoriteModels(next);
      this.broadcast({ type: 'modelCatalog', catalog: MODEL_CATALOG, available: this.available() });
    } finally { this.modelsBusy = false; }
    this.push();
  }

  /** Settings > Models: set (or, with empty text, clear) the prompt of one model; every window's picker re-marks its rows. */
  setPrompt(model: string, label: string, text: string): void {
    this.prompts = withPrompt(this.prompts, model, label, text);
    // An empty exact-model prompt overrides an older shared family prompt.
    if (!cleanPrompt(text) && this.fetched.some((entry) => entry.id === model)) this.prompts[model] = { text: '', label };
    this.promptStore.set(this.prompts);
    this.push();
  }

  setModelSettings(id: string, permissionMode: string): void {
    if (!this.store.get().some((entry) => entry.id === id) || !['inherit', 'ask', 'auto', 'fullAccess'].includes(permissionMode)) return;
    this.modelSettings = { ...this.modelSettings };
    if (permissionMode === 'inherit') delete this.modelSettings[id];
    else this.modelSettings[id] = { permissionMode: permissionMode as ModelSettingEntry['permissionMode'] };
    this.settingsStore?.set(this.modelSettings);
    this.push();
  }

  changeFavorite(id: string, nextId: string): void {
    const current = this.fetched.find((entry) => entry.id === id);
    const replacement = this.available().find((entry) => entry.id === nextId);
    const base = (entry: ModelEntry): string => entry.model.replace(/-(low|medium|high|xhigh|max|ultra)$/, '');
    if (!current || !replacement || current.agent !== replacement.agent || base(current) !== base(replacement)) return;
    const favorites = this.store.get();
    if (!favorites.some((entry) => entry.id === id)) return;
    if (this.modelSettings[id] && !this.modelSettings[nextId]) {
      this.modelSettings = { ...this.modelSettings, [nextId]: this.modelSettings[id] };
      this.settingsStore?.set(this.modelSettings);
    }
    if (!Object.prototype.hasOwnProperty.call(this.prompts, nextId)
      && (Object.prototype.hasOwnProperty.call(this.prompts, id) || promptFor(this.prompts, current))) {
      this.prompts = { ...this.prompts, [nextId]: { text: promptFor(this.prompts, current), label: replacement.label } };
      this.promptStore.set(this.prompts);
    }
    const next = favorites.filter((entry) => entry.id !== id && entry.id !== nextId);
    this.store.set([...next, replacement]);
    setFavoriteModels([...next, replacement]);
    this.broadcast({ type: 'modelCatalog', catalog: MODEL_CATALOG, available: this.available() });
    this.push();
  }

  toggleFavorite(id: string): void {
    const favorites = this.store.get();
    const found = this.fetched.find((entry) => entry.id === id);
    const next = favorites.some((entry) => entry.id === id)
      ? favorites.filter((entry) => entry.id !== id)
      : [...favorites, ...(found ? [found] : [])];
    this.store.set(next);
    setFavoriteModels(next);
    this.broadcast({ type: 'modelCatalog', catalog: MODEL_CATALOG, available: this.available() });
    this.push();
  }
}

/** The real app check for the extension: the apt-installed desktop apps and the repository's newest versions. */
const checkDesktopApps = (): Promise<Record<string, DesktopAppInfo>> => desktopApps.checkApps({
  fetchText: async (url: string) => {
    const res = await fetchRelease(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  },
});

module.exports = { checkDesktopApps, parseVersion, parseAgyLatest, isNewer, parseCodexModels, parseClaudeModels, parseAgyModels, checkVersions, releaseStatus, updateCli, fetchModels, installedVersion, runCli, CliHub, providerBusy, checkGrokUpdate, updateGrok };
