// @ts-check
'use strict';

/**
 * ACP-02 · Unified searchable provider catalog for Accounts and first-run onboarding.
 *
 * Combines built-in CLIs (`claude`, `codex`, `gemini`, `copilot`, `grok`) and ACP v1 agents
 * (promoting **OpenCode** as a flagship first-class provider alongside all 32 ACP presets
 * plus any custom `aiChatPanel.acpAgents` entries) behind one consistent 5-step lifecycle:
 *
 *   Discover / Search -> Install or Detect -> Sign in / Configure -> Verify -> Choose Model
 *
 * Raw transport / command / args details remain encapsulated under `.advanced` so Accounts
 * and Onboarding stay clean and accessible while preserving 100% of existing configurations.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ACP_CATALOG, resolveAcpIcon, resolveAcpPreset } = require('./acp-catalog.js');
const {
  BUILTIN_PROVIDER_IDS,
  DEFAULT_ACP_COLOR,
  defaultAcpLabel,
  formatArgsString,
  sanitizeAcpAgents,
} = require('./acp-presets.js');
const { resolveCommandPath } = require('./acp-bridge.js');

/**
 * Provider-specific auth/sign-in metadata for ACP agents that expose native CLI auth flows.
 * @type {Readonly<Record<string, { args: readonly string[], label: string, envVars: readonly string[], authHint: string }>>}
 */
const ACP_AUTH_SPECS = Object.freeze({
  opencode: Object.freeze({
    args: Object.freeze(['auth', 'login']),
    label: 'Sign in (opencode auth login)',
    envVars: Object.freeze([
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'GEMINI_API_KEY',
      'GOOGLE_GENERATIVE_AI_API_KEY',
      'OPENROUTER_API_KEY',
      'GROQ_API_KEY',
      'XAI_API_KEY',
      'DEEPSEEK_API_KEY',
    ]),
    authHint: 'Sign in with `opencode auth login` or set a provider API key.',
  }),
  goose: Object.freeze({
    args: Object.freeze(['configure']),
    label: 'Configure (goose configure)',
    envVars: Object.freeze(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY']),
    authHint: 'Run `goose configure` to select your provider and API key.',
  }),
  kimi: Object.freeze({
    args: Object.freeze(['login']),
    label: 'Sign in (kimi login)',
    envVars: Object.freeze(['MOONSHOT_API_KEY', 'KIMI_API_KEY']),
    authHint: 'Sign in with `kimi login` or set `MOONSHOT_API_KEY`.',
  }),
  cline: Object.freeze({
    args: Object.freeze(['auth']),
    label: 'Sign in (cline auth)',
    envVars: Object.freeze(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY']),
    authHint: 'Configure your provider with `cline auth`.',
  }),
  cursor: Object.freeze({
    args: Object.freeze(['login']),
    label: 'Sign in (cursor-agent login)',
    envVars: Object.freeze(['CURSOR_API_KEY']),
    authHint: 'Sign in with `cursor-agent login` or set `CURSOR_API_KEY`.',
  }),
  kiro: Object.freeze({
    args: Object.freeze(['login']),
    label: 'Sign in (kiro-cli login)',
    envVars: Object.freeze([]),
    authHint: 'Sign in with `kiro-cli login`.',
  }),
  'qwen-code': Object.freeze({
    args: Object.freeze([]),
    label: 'Sign in (qwen)',
    envVars: Object.freeze(['DASHSCOPE_API_KEY', 'OPENAI_API_KEY']),
    authHint: 'Authenticate in Qwen Code or set `DASHSCOPE_API_KEY`.',
  }),
});

/**
 * @typedef {'done' | 'action' | 'optional' | 'pending' | 'missing'} LifecycleStepState
 */

/**
 * @typedef {{
 *   discover: 'done',
 *   install: LifecycleStepState,
 *   signIn: LifecycleStepState,
 *   verify: LifecycleStepState,
 *   chooseModel: LifecycleStepState,
 *   nextAction: 'install' | 'detect' | 'add' | 'signin' | 'verify' | 'choose-model',
 * }} ProviderLifecycle
 */

/**
 * @typedef {{
 *   id: string,
 *   kind: 'builtin' | 'acp',
 *   name: string,
 *   vendor: string,
 *   description: string,
 *   tags: string[],
 *   featured: boolean,
 *   flagship: boolean,
 *   icon: string,
 *   color: string,
 *   command: string,
 *   args: string[],
 *   argsText: string,
 *   docsUrl: string,
 *   installCommand: string,
 *   installHint: string,
 *   authCommand: string[] | null,
 *   authLabel: string,
 *   authHint: string,
 *   configured: boolean,
 *   installed: boolean,
 *   resolvedPath: string,
 *   verified: boolean,
 *   authState: 'connected' | 'ready' | 'signin' | 'missing' | 'broken' | 'configured' | 'available' | 'unknown',
 *   modelCount: number,
 *   overridesBuiltin: boolean,
 *   lifecycle: ProviderLifecycle,
 *   advanced: {
 *     transport: 'builtin-cli' | 'acp-stdio',
 *     command: string,
 *     args: string[],
 *     argsText: string,
 *     model: string,
 *     mode: string,
 *     envKeys: string[],
 *   },
 * }} UnifiedProviderEntry
 */

/**
 * Return provider-specific sign-in/auth metadata for an ACP agent.
 * @param {string} id
 * @param {{ command?: string } | null | undefined} [spec]
 * @returns {{ command: string, args: string[], label: string, envVars: string[], authHint: string } | null}
 */
function getAcpAuthSpec(id, spec = null) {
  const key = String(id || '').trim().toLowerCase();
  const known = Object.prototype.hasOwnProperty.call(ACP_AUTH_SPECS, key)
    ? ACP_AUTH_SPECS[key]
    : null;
  if (!known) return null;
  const preset = resolveAcpPreset(key);
  return {
    command: spec?.command || preset?.command || key,
    args: [...known.args],
    label: known.label,
    envVars: [...known.envVars],
    authHint: known.authHint,
  };
}

/**
 * Check whether an ACP agent (especially OpenCode) has local credentials or provider API keys configured
 * without ever reading or returning secret values.
 *
 * @param {string} id
 * @param {{ env?: Record<string, string> } | null | undefined} [spec]
 * @param {{ env?: NodeJS.ProcessEnv, home?: string, probeResult?: Record<string, any> | null }} [opts]
 * @returns {{ configured: boolean, providers: string[], source: 'auth-file' | 'env' | 'probe' | 'none' }}
 */
function detectAcpAuthState(id, spec = null, { env = process.env, home = os.homedir(), probeResult = null } = {}) {
  const key = String(id || '').trim().toLowerCase();
  const mergedEnv = spec?.env ? { ...env, ...spec.env } : env;

  // 1. OpenCode stores auth credentials in `$XDG_DATA_HOME/opencode/auth.json` (or `~/.local/share/opencode/auth.json`)
  if (key === 'opencode' || key.startsWith('opencode-')) {
    const xdgData = mergedEnv.XDG_DATA_HOME || path.join(home, '.local', 'share');
    const authFiles = [
      path.join(xdgData, 'opencode', 'auth.json'),
      path.join(home, '.opencode', 'auth.json'),
    ];
    for (const file of authFiles) {
      try {
        if (!fs.existsSync(file)) continue;
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const keys = Object.keys(parsed).filter((k) => Boolean(parsed[k]));
          if (keys.length) return { configured: true, providers: keys, source: 'auth-file' };
        }
      } catch {
        // Ignore unreadable auth file
      }
    }
  }

  // 2. Check configured env var names (presence only; never read/return values)
  const authSpec = getAcpAuthSpec(key);
  if (authSpec?.envVars.length) {
    const found = authSpec.envVars.filter((name) => typeof mergedEnv[name] === 'string' && mergedEnv[name].trim().length > 0);
    if (found.length) return { configured: true, providers: found, source: 'env' };
  }

  // 3. Successful ACP probe with no mandatory sign-in block counts as ready
  if (probeResult?.ok === true) {
    return { configured: true, providers: [], source: 'probe' };
  }

  return { configured: false, providers: [], source: 'none' };
}

/**
 * Compute the consistent 5-step lifecycle state and recommended next action for a unified provider entry.
 * @param {{
 *   kind: 'builtin' | 'acp',
 *   configured: boolean,
 *   installed: boolean,
 *   verified: boolean,
 *   authState: UnifiedProviderEntry['authState'],
 *   modelCount: number,
 *   hasAuthCommand: boolean,
 * }} state
 * @returns {ProviderLifecycle}
 */
function getProviderLifecycle(state) {
  /** @type {LifecycleStepState} */
  const install = state.installed ? 'done' : 'missing';
  /** @type {LifecycleStepState} */
  const signIn = state.authState === 'connected' || state.authState === 'ready'
    ? 'done'
    : (!state.installed ? 'pending' : (state.hasAuthCommand || state.kind === 'builtin' ? 'action' : 'optional'));
  /** @type {LifecycleStepState} */
  const verify = state.verified
    ? 'done'
    : (state.installed && state.configured ? 'action' : 'pending');
  /** @type {LifecycleStepState} */
  const chooseModel = state.modelCount > 0 && state.configured
    ? 'done'
    : (state.verified ? 'action' : 'pending');

  /** @type {ProviderLifecycle['nextAction']} */
  let nextAction = 'choose-model';
  if (!state.installed) nextAction = 'install';
  else if (!state.configured) nextAction = 'add';
  else if (state.authState === 'signin' || state.authState === 'broken') nextAction = 'signin';
  else if (!state.verified) nextAction = 'verify';
  else nextAction = 'choose-model';

  return {
    discover: 'done',
    install,
    signIn,
    verify,
    chooseModel,
    nextAction,
  };
}

/**
 * Build a guided one-click terminal install command for a provider (without manual JSON editing).
 * @param {{ id: string, name?: string, kind?: string, installCommand?: string, installHint?: string, docsUrl?: string }} entry
 * @param {NodeJS.Platform} [platform]
 * @returns {{ command: string | null, docsUrl: string, description: string }}
 */
function buildInstallTerminalCommand(entry, platform = process.platform) {
  const hint = String(entry.installCommand || entry.installHint || '').trim();
  const docsUrl = String(entry.docsUrl || '').trim();
  const looksRunnable = /^(?:curl\b|npm\b|npx\b|pnpm\b|brew\b|pip\b|uv\b|winget\b|irm\b|powershell\b|git\b)/i.test(hint);
  if (looksRunnable) {
    // On Windows, `curl ... | bash` hints cannot run directly in PowerShell unless converted or opened in docs.
    if (platform === 'win32' && /\|\s*(?:ba)?sh\b/i.test(hint)) {
      if (entry.id === 'opencode') {
        return {
          command: 'npm install -g opencode-ai',
          docsUrl,
          description: 'Install OpenCode via npm (Windows)',
        };
      }
      return {
        command: null,
        docsUrl,
        description: `Install ${entry.name || entry.id} from its official documentation.`,
      };
    }
    return {
      command: hint,
      docsUrl,
      description: `Install ${entry.name || entry.id} in a setup terminal`,
    };
  }
  return {
    command: null,
    docsUrl,
    description: hint || `Install ${entry.name || entry.id} from its official documentation.`,
  };
}

/**
 * Build the unified searchable provider catalog combining built-in CLIs, OpenCode (flagship ACP),
 * all 32 ACP v1 presets, and any custom user entries in `aiChatPanel.acpAgents`.
 *
 * @param {{
 *   builtins?: ReadonlyArray<Record<string, any>>,
 *   acpAgents?: Record<string, import('./acp-presets.js').AcpAgentSpec> | null,
 *   connections?: Record<string, Record<string, any>> | null,
 *   probeResults?: Record<string, Record<string, any>> | null,
 *   discoveredModels?: ReadonlyArray<{ id?: string, agent?: string }> | null,
 *   env?: NodeJS.ProcessEnv,
 *   home?: string,
 *   platform?: NodeJS.Platform,
 *   resolvePath?: (cmd: string, env?: any) => { found: boolean, resolvedPath: string | null },
 * }} [opts]
 * @returns {UnifiedProviderEntry[]}
 */
function buildUnifiedProviderCatalog({
  builtins = [],
  acpAgents = {},
  connections = null,
  probeResults = null,
  discoveredModels = null,
  env = process.env,
  home = os.homedir(),
  platform = process.platform,
  resolvePath = resolveCommandPath,
} = {}) {
  const cleanAcp = sanitizeAcpAgents(acpAgents);
  /** @type {Map<string, number>} */
  const modelCounts = new Map();
  for (const m of discoveredModels || []) {
    if (!m?.agent) continue;
    modelCounts.set(m.agent, (modelCounts.get(m.agent) || 0) + 1);
  }

  /** @type {UnifiedProviderEntry[]} */
  const entries = [];
  /** @type {Set<string>} */
  const seenIds = new Set();

  // 1. Built-in CLI providers
  for (const provider of builtins) {
    if (!provider || provider.isAcp) continue;
    const id = String(provider.id || '').trim().toLowerCase();
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);

    const conn = connections?.[id] || {};
    const installed = Boolean(conn.installed);
    const configured = Boolean(conn.enabled);
    const auth = /** @type {UnifiedProviderEntry['authState']} */ (conn.auth || (installed ? 'unknown' : 'missing'));
    const verified = configured && ['connected', 'ready'].includes(auth) && !conn.fault;
    const modelCount = modelCounts.get(id) || 0;
    const installCmd = platform === 'win32'
      ? String(provider.install || '')
      : String(provider.installPosix || provider.install || '');
    const loginArgs = Array.isArray(provider.login) ? provider.login.map(String) : [];

    entries.push({
      id,
      kind: 'builtin',
      name: String(provider.accountName || provider.name || id),
      vendor: String(provider.company || ''),
      description: `Built-in ${provider.company || ''} CLI (${provider.cli || id})`.trim(),
      tags: ['built-in', 'cli', id, String(provider.company || '').toLowerCase(), String(provider.cli || '').toLowerCase()].filter(Boolean),
      featured: true,
      flagship: true,
      icon: typeof provider.icon === 'string' ? provider.icon : (resolveAcpIcon(id, provider.cli) || ''),
      color: String(provider.color || DEFAULT_ACP_COLOR),
      command: String(provider.cli || id),
      args: [],
      argsText: '',
      docsUrl: '',
      installCommand: installCmd,
      installHint: installCmd,
      authCommand: loginArgs.length ? loginArgs : null,
      authLabel: 'Sign in',
      authHint: `Sign in with ${provider.accountName || provider.name || id}.`,
      configured,
      installed,
      resolvedPath: '',
      verified,
      authState: auth,
      modelCount,
      overridesBuiltin: false,
      lifecycle: getProviderLifecycle({
        kind: 'builtin',
        configured,
        installed,
        verified,
        authState: auth,
        modelCount,
        hasAuthCommand: loginArgs.length > 0,
      }),
      advanced: {
        transport: 'builtin-cli',
        command: String(provider.cli || id),
        args: [],
        argsText: '',
        model: '',
        mode: '',
        envKeys: [],
      },
    });
  }

  /**
   * Build one ACP catalog entry from a preset and/or configured `aiChatPanel.acpAgents` spec.
   * @param {string} id
   * @param {import('./acp-catalog.js').AcpCatalogPreset | null} preset
   * @param {import('./acp-presets.js').AcpAgentSpec | null} spec
   * @returns {UnifiedProviderEntry}
   */
  const buildAcpEntry = (id, preset, spec) => {
    const command = spec?.command || preset?.command || '';
    const args = spec?.args ? [...spec.args] : (preset?.args ? [...preset.args] : []);
    const argsText = formatArgsString(args);
    const mergedEnv = spec?.env ? { ...env, ...spec.env } : env;
    const pathInfo = command ? resolvePath(command, mergedEnv) : { found: false, resolvedPath: null };
    const installed = Boolean(pathInfo.found);
    const configured = Boolean(spec);
    const probe = probeResults?.[id] || null;
    const verified = probe?.ok === true;
    const authSpec = getAcpAuthSpec(id, spec || (preset ? { command: preset.command } : null));
    const authDetect = detectAcpAuthState(id, spec, { env, home, probeResult: probe });
    const modelCount = modelCounts.get(id) || 0;

    /** @type {UnifiedProviderEntry['authState']} */
    let authState = 'available';
    if (!installed && command) authState = 'missing';
    else if (verified) authState = 'connected';
    else if (probe && probe.ok === false) authState = 'broken';
    else if (configured && authDetect.configured) authState = 'ready';
    else if (configured) authState = authSpec ? 'signin' : 'configured';
    else if (installed) authState = 'available';

    const name = spec?.label || preset?.label || defaultAcpLabel(id);
    const vendor = preset?.vendor || 'ACP';
    const flagship = id === 'opencode';

    return {
      id,
      kind: 'acp',
      name,
      vendor,
      description: preset?.description || 'ACP v1 JSON-RPC 2.0 stdio coding agent',
      tags: [
        'acp',
        'acp-v1',
        ...(flagship ? ['flagship', 'multi-model', 'open-source', 'recommended'] : []),
        ...(preset?.featured ? ['featured'] : []),
        id,
        vendor.toLowerCase(),
        command.toLowerCase(),
      ].filter(Boolean),
      featured: Boolean(preset?.featured || configured || flagship),
      flagship,
      icon: resolveAcpIcon(id, command) || preset?.icon || '',
      color: spec?.color || preset?.color || DEFAULT_ACP_COLOR,
      command,
      args,
      argsText,
      docsUrl: preset?.docsUrl || '',
      installCommand: preset?.installHint || '',
      installHint: preset?.installHint || '',
      authCommand: authSpec ? [...authSpec.args] : null,
      authLabel: authSpec?.label || 'Configure',
      authHint: authSpec?.authHint || (preset?.docsUrl ? `See ${preset.docsUrl} for authentication.` : 'Configure authentication via CLI or environment.'),
      configured,
      installed,
      resolvedPath: pathInfo.resolvedPath || '',
      verified,
      authState,
      modelCount,
      overridesBuiltin: BUILTIN_PROVIDER_IDS.has(id),
      lifecycle: getProviderLifecycle({
        kind: 'acp',
        configured,
        installed,
        verified,
        authState,
        modelCount,
        hasAuthCommand: Boolean(authSpec),
      }),
      advanced: {
        transport: 'acp-stdio',
        command,
        args,
        argsText,
        model: spec?.model || '',
        mode: spec?.mode || '',
        envKeys: spec?.env ? Object.keys(spec.env) : [],
      },
    };
  };

  // 2. All ACP v1 catalog presets (OpenCode is first in ACP_CATALOG)
  for (const preset of ACP_CATALOG) {
    if (seenIds.has(preset.id)) continue;
    seenIds.add(preset.id);
    entries.push(buildAcpEntry(preset.id, preset, cleanAcp[preset.id] || null));
  }

  // 3. Any custom user-configured ACP agents not in ACP_CATALOG (preserve 100% of existing configs)
  for (const [id, spec] of Object.entries(cleanAcp)) {
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    entries.push(buildAcpEntry(id, resolveAcpPreset(id), spec));
  }

  return entries;
}

/**
 * Search and filter the unified provider catalog by text query and optional filters.
 * Ranks exact ID/name matches, flagship providers (OpenCode), configured, and installed providers higher.
 *
 * @param {ReadonlyArray<UnifiedProviderEntry>} catalog
 * @param {string} [query]
 * @param {{ kind?: 'all' | 'builtin' | 'acp', configuredOnly?: boolean, installedOnly?: boolean, includeCustomPlaceholder?: boolean }} [filters]
 * @returns {UnifiedProviderEntry[]}
 */
function searchUnifiedProviders(catalog, query = '', {
  kind = 'all',
  configuredOnly = false,
  installedOnly = false,
  includeCustomPlaceholder = true,
} = {}) {
  const tokens = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);

  const filtered = (catalog || []).filter((entry) => {
    if (!includeCustomPlaceholder && entry.id === 'custom-acp') return false;
    if (kind !== 'all' && entry.kind !== kind) return false;
    if (configuredOnly && !entry.configured) return false;
    if (installedOnly && !entry.installed) return false;
    if (!tokens.length) return true;
    const haystack = [
      entry.id,
      entry.name,
      entry.vendor,
      entry.description,
      entry.command,
      entry.kind,
      ...(entry.tags || []),
    ].join(' ').toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });

  if (!tokens.length) {
    return filtered;
  }

  const fullQuery = tokens.join(' ');
  return [...filtered].sort((a, b) => {
    /** @param {UnifiedProviderEntry} e */
    const score = (e) => {
      let s = 0;
      if (e.id === fullQuery || e.name.toLowerCase() === fullQuery) s += 100;
      else if (e.id.startsWith(fullQuery) || e.name.toLowerCase().startsWith(fullQuery)) s += 50;
      if (e.flagship) s += 20;
      if (e.configured) s += 15;
      if (e.installed) s += 10;
      if (e.featured) s += 5;
      return s;
    };
    return score(b) - score(a);
  });
}

module.exports = {
  ACP_AUTH_SPECS,
  getAcpAuthSpec,
  detectAcpAuthState,
  getProviderLifecycle,
  buildInstallTerminalCommand,
  buildUnifiedProviderCatalog,
  searchUnifiedProviders,
};
