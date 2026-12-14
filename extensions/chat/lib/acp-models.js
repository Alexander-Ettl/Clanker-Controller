// @ts-check
'use strict';

/**
 * ACP-03 · Individual model discovery and harness attribution for ACP v1 providers.
 *
 * Discovery paths (zero prompt tokens spent):
 *  1. ACP protocol metadata (`initialize` / `session/new` `configOptions` with
 *     `category === 'model'` or `id === 'model'`, plus `models.availableModels`).
 *  2. OpenCode CLI zero-prompt discovery (`opencode models`) + local OpenCode
 *     config (`opencode.json` / `opencode.jsonc`) for enabled providers & defaults.
 *
 * Every discovered model becomes an individually selectable `MODEL_CATALOG` entry
 * (e.g. `acp:opencode/anthropic/claude-sonnet-4-5`) with explicit `harness` attribution
 * (`harness: 'OpenCode'`, `harnessId: 'opencode'`) so the chat model picker, composer,
 * and message headers show the actual active model while identifying the ACP harness.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { resolveShim } = require('./binary-locator.js');
const { resolveAcpPreset } = require('./acp-catalog.js');
const { resolveCommandPath, AcpClient } = require('./acp-bridge.js');
const { acpModelEntry, defaultAcpLabel } = require('./acp-presets.js');

const DEFAULT_DISCOVERY_TIMEOUT_MS = 6000;
const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

/** Known upstream model-maker prefixes for multi-model harnesses like OpenCode. */
const UPSTREAM_PROVIDER_COMPANIES = Object.freeze({
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  gemini: 'Google',
  xai: 'xAI',
  deepseek: 'DeepSeek',
  mistral: 'Mistral AI',
  meta: 'Meta',
  'meta-llama': 'Meta',
  qwen: 'Alibaba Qwen',
  moonshot: 'Moonshot AI',
  kimi: 'Moonshot AI',
  groq: 'Groq',
  openrouter: 'OpenRouter',
  copilot: 'GitHub',
  'github-copilot': 'GitHub',
  bedrock: 'AWS Bedrock',
  vertex: 'Google Vertex',
  azure: 'Azure OpenAI',
  ollama: 'Ollama',
  opencode: 'OpenCode',
  zai: 'Z.AI',
  minimax: 'MiniMax',
});

/**
 * @typedef {{
 *   modelId: string,
 *   name?: string,
 *   description?: string,
 *   providerId?: string,
 *   isDefault?: boolean,
 * }} RawDiscoveredAcpModel
 */

/**
 * @typedef {{
 *   id: string,
 *   agent: string,
 *   model: string,
 *   label: string,
 *   shortLabel: string,
 *   company: string,
 *   harness: string,
 *   harnessId: string,
 *   hint: string,
 *   upstreamProvider?: string,
 *   description?: string,
 *   isDefault?: boolean,
 *   isAcp: true,
 *   acpCommand: string,
 *   acpArgs?: string[],
 *   acpMode?: string,
 * }} AcpCatalogModelEntry
 */

/**
 * @typedef {import('./acp-presets.js').AcpAgentSpec} AcpAgentSpec
 */

/**
 * Extract the command basename without extension (lowercase).
 * @param {string | undefined | null} command
 * @returns {string}
 */
function commandBasename(command) {
  const raw = String(command || '').trim();
  if (!raw) return '';
  const first = raw.replace(/^["']|["']$/g, '').split(/\s+/)[0] || '';
  const base = first.replace(/^.*[/\\]/, '');
  return base.replace(/\.(?:exe|cmd|bat|ps1|sh|mjs|cjs|js)$/i, '').toLowerCase();
}

/**
 * True when this ACP agent ID or command corresponds to OpenCode.
 * @param {string} id
 * @param {AcpAgentSpec | null | undefined} spec
 * @returns {boolean}
 */
function isOpenCodeAgent(id, spec) {
  const normId = String(id || '').trim().toLowerCase();
  if (normId === 'opencode' || normId.startsWith('opencode-')) return true;
  const base = commandBasename(spec?.command);
  return base === 'opencode';
}

/**
 * Strip `//` and `/* ... *\/` comments from JSONC safely without breaking URLs inside strings.
 * @param {string} raw
 * @returns {string}
 */
function stripJsoncComments(raw) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

/**
 * Turn a raw model slug (e.g. `anthropic/claude-sonnet-4-5` or `openai/gpt-5.1-codex`)
 * into a crisp human-readable model name (`Claude Sonnet 4.5`, `GPT-5.1 Codex`).
 * @param {string} modelId
 * @param {string} [explicitName]
 * @returns {{ label: string, shortLabel: string, upstreamProvider: string, company: string | null }}
 */
function formatModelIdentity(modelId, explicitName) {
  const raw = String(modelId || '').trim();
  const slashIdx = raw.indexOf('/');
  const prefix = slashIdx > 0 ? raw.slice(0, slashIdx).toLowerCase() : '';
  const tail = slashIdx > 0 ? raw.slice(slashIdx + 1) : raw;
  const company = prefix && Object.prototype.hasOwnProperty.call(UPSTREAM_PROVIDER_COMPANIES, prefix)
    ? UPSTREAM_PROVIDER_COMPANIES[/** @type {keyof typeof UPSTREAM_PROVIDER_COMPANIES} */ (prefix)]
    : null;

  let label = typeof explicitName === 'string' && explicitName.trim() ? explicitName.trim() : '';
  if (!label) {
    // Join numeric minor versions like `4-5` -> `4.5`, `2-5` -> `2.5` while keeping model words spaced.
    const versionJoined = tail
      .replace(/\b(\d+)-(\d+)\b/g, '$1.$2')
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    label = versionJoined
      .split(' ')
      .filter(Boolean)
      .map((word) => {
        if (/^gpt(?:\.?\d|$)/i.test(word)) return word.toUpperCase();
        if (/^(ai|llm|pro|max|mini|nano|flash|lite|ultra|codex)$/i.test(word)) {
          return /^(ai|llm)$/i.test(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
        }
        if (/^o\d/i.test(word)) return word.toLowerCase();
        if (/^\d/.test(word)) return word;
        return word.charAt(0).toUpperCase() + word.slice(1);
      })
      .join(' ') || raw;
    // Normalize `GPT 5` -> `GPT-5` when appropriate
    label = label.replace(/^GPT (\d)/, 'GPT-$1');
  }

  const shortLabel = label.length > 26
    ? label.replace(/^(Claude|Gemini|OpenAI|Anthropic)\s+/i, '').trim() || label
    : label;

  return {
    label,
    shortLabel,
    upstreamProvider: prefix,
    company,
  };
}

/**
 * Extract model entries from ACP `initialize`, `session/new`, `session/load`, or `config_option_update` payloads.
 * Supports:
 *  - `configOptions` entries where `category === 'model'` or `id === 'model'` (flat and grouped `options`)
 *  - `models` object (`{ currentModelId, availableModels: [...] }`) or direct array
 *
 * @param {unknown} payload
 * @returns {{ models: RawDiscoveredAcpModel[], currentModelId: string | null }}
 */
function extractModelsFromAcpResult(payload) {
  if (!payload || typeof payload !== 'object') {
    return { models: [], currentModelId: null };
  }
  const obj = /** @type {Record<string, any>} */ (payload);
  /** @type {Map<string, RawDiscoveredAcpModel>} */
  const byId = new Map();
  /** @type {string | null} */
  let currentModelId = null;

  /**
   * @param {string} rawId
   * @param {{ name?: string, description?: string, isDefault?: boolean }} [meta]
   */
  const add = (rawId, meta = {}) => {
    const modelId = String(rawId || '').trim();
    if (!modelId) return;
    const prev = byId.get(modelId);
    byId.set(modelId, {
      modelId,
      name: meta.name || prev?.name || undefined,
      description: meta.description || prev?.description || undefined,
      isDefault: Boolean(meta.isDefault || prev?.isDefault),
    });
  };

  // 1. ACP `configOptions` (standard ACP v1 model selector config option)
  const configOptions = Array.isArray(obj.configOptions) ? obj.configOptions : [];
  for (const opt of configOptions) {
    if (!opt || typeof opt !== 'object') continue;
    const cat = String(opt.category || '').toLowerCase();
    const optId = String(opt.id || '').toLowerCase();
    if (cat !== 'model' && optId !== 'model') continue;
    if (typeof opt.currentValue === 'string' && opt.currentValue.trim()) {
      currentModelId = opt.currentValue.trim();
    }
    const rawOptions = Array.isArray(opt.options) ? opt.options : [];
    for (const item of rawOptions) {
      if (!item || typeof item !== 'object') continue;
      if (Array.isArray(item.options)) {
        // Grouped config options: `{ group, name, options: [{ value, name, description }] }`
        for (const sub of item.options) {
          if (!sub || typeof sub !== 'object') continue;
          const val = sub.value ?? sub.id ?? sub.modelId;
          if (typeof val === 'string' && val.trim()) {
            add(val, {
              name: typeof sub.name === 'string' ? sub.name : undefined,
              description: typeof sub.description === 'string' ? sub.description : undefined,
              isDefault: currentModelId === val.trim(),
            });
          }
        }
      } else {
        const val = item.value ?? item.id ?? item.modelId;
        if (typeof val === 'string' && val.trim()) {
          add(val, {
            name: typeof item.name === 'string' ? item.name : undefined,
            description: typeof item.description === 'string' ? item.description : undefined,
            isDefault: currentModelId === val.trim(),
          });
        }
      }
    }
  }

  // 2. ACP `models` (`{ currentModelId, availableModels: [{ modelId, name, description }] }` or array)
  const rawModels = obj.models;
  if (rawModels && typeof rawModels === 'object' && !Array.isArray(rawModels)) {
    if (typeof rawModels.currentModelId === 'string' && rawModels.currentModelId.trim()) {
      currentModelId = currentModelId || rawModels.currentModelId.trim();
    }
    const avail = Array.isArray(rawModels.availableModels)
      ? rawModels.availableModels
      : (Array.isArray(rawModels.models) ? rawModels.models : []);
    for (const m of avail) {
      if (typeof m === 'string' && m.trim()) {
        add(m, { isDefault: currentModelId === m.trim() });
      } else if (m && typeof m === 'object') {
        const mid = m.modelId ?? m.id ?? m.value;
        if (typeof mid === 'string' && mid.trim()) {
          add(mid, {
            name: typeof m.name === 'string' ? m.name : (typeof m.label === 'string' ? m.label : undefined),
            description: typeof m.description === 'string' ? m.description : undefined,
            isDefault: currentModelId === mid.trim(),
          });
        }
      }
    }
  } else if (Array.isArray(rawModels)) {
    for (const m of rawModels) {
      if (typeof m === 'string' && m.trim()) add(m);
      else if (m && typeof m === 'object') {
        const mid = m.modelId ?? m.id ?? m.value;
        if (typeof mid === 'string' && mid.trim()) {
          add(mid, {
            name: typeof m.name === 'string' ? m.name : (typeof m.label === 'string' ? m.label : undefined),
            description: typeof m.description === 'string' ? m.description : undefined,
          });
        }
      }
    }
  }

  // Also accept direct `availableModels` array at top level (e.g. from `AcpClient` instance snapshot)
  if (Array.isArray(obj.availableModels)) {
    if (typeof obj.currentModelId === 'string' && obj.currentModelId.trim()) {
      currentModelId = currentModelId || obj.currentModelId.trim();
    }
    for (const m of obj.availableModels) {
      if (typeof m === 'string' && m.trim()) {
        add(m, { isDefault: currentModelId === m.trim() });
      } else if (m && typeof m === 'object') {
        const mid = m.modelId ?? m.id ?? m.value;
        if (typeof mid === 'string' && mid.trim()) {
          add(mid, {
            name: typeof m.name === 'string' ? m.name : undefined,
            description: typeof m.description === 'string' ? m.description : undefined,
            isDefault: currentModelId === mid.trim(),
          });
        }
      }
    }
  }

  if (currentModelId && !byId.has(currentModelId)) {
    add(currentModelId, { isDefault: true });
  }

  const models = [...byId.values()];
  if (models.length && !models.some((m) => m.isDefault)) {
    if (currentModelId) {
      const hit = models.find((m) => m.modelId === currentModelId);
      if (hit) hit.isDefault = true;
    }
  }

  return { models, currentModelId };
}

/**
 * Parse `opencode models` CLI output (plain `provider/model` lines, table lines, or JSON output).
 * @param {string} stdout
 * @returns {RawDiscoveredAcpModel[]}
 */
function parseOpenCodeModelsOutput(stdout) {
  const cleaned = String(stdout || '').replace(ANSI_ESCAPE_RE, '').trim();
  if (!cleaned) return [];

  /** @type {Map<string, RawDiscoveredAcpModel>} */
  const byId = new Map();
  /**
   * @param {string} rawId
   * @param {{ name?: string, description?: string }} [meta]
   */
  const add = (rawId, meta = {}) => {
    const modelId = String(rawId || '').trim();
    if (!modelId || !/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:@/-]*$/i.test(modelId)) return;
    if (!byId.has(modelId)) {
      byId.set(modelId, {
        modelId,
        ...(meta.name ? { name: meta.name } : {}),
        ...(meta.description ? { description: meta.description } : {}),
      });
    }
  };

  // Attempt JSON parse first (in case JSON output was emitted)
  if (cleaned.startsWith('[') || cleaned.startsWith('{')) {
    try {
      const parsed = JSON.parse(cleaned);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string') add(item);
          else if (item && typeof item === 'object') {
            const pid = typeof item.providerID === 'string' ? item.providerID : (typeof item.provider === 'string' ? item.provider : '');
            const rawMid = String(item.id || item.modelId || item.model || '').trim();
            const fullId = rawMid.includes('/') ? rawMid : (pid && rawMid ? `${pid}/${rawMid}` : '');
            if (fullId) add(fullId, { name: typeof item.name === 'string' ? item.name : undefined });
          }
        }
        if (byId.size > 0) return [...byId.values()];
      } else if (parsed && typeof parsed === 'object') {
        for (const [providerKey, providerVal] of Object.entries(parsed)) {
          if (Array.isArray(providerVal)) {
            for (const item of providerVal) {
              if (typeof item === 'string') add(item.includes('/') ? item : `${providerKey}/${item}`);
              else if (item && typeof item === 'object' && typeof item.id === 'string') {
                add(item.id.includes('/') ? item.id : `${providerKey}/${item.id}`, {
                  name: typeof item.name === 'string' ? item.name : undefined,
                });
              }
            }
          } else if (providerVal && typeof providerVal === 'object' && providerVal.models && typeof providerVal.models === 'object') {
            for (const [mid, mobj] of Object.entries(providerVal.models)) {
              add(mid.includes('/') ? mid : `${providerKey}/${mid}`, {
                name: mobj && typeof mobj === 'object' && typeof mobj.name === 'string' ? mobj.name : undefined,
              });
            }
          }
        }
        if (byId.size > 0) return [...byId.values()];
      }
    } catch {
      // Fall through to line-by-line parser (verbose `opencode models` mixes header lines + JSON blocks)
    }
  }

  // Standard `opencode models` emits one `provider/model` per line (or `provider/model  Display Name` / followed by indented JSON)
  const lines = cleaned.split(/\r?\n/);
  /** @type {string | null} */
  let currentLineModel = null;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    // Skip JSON metadata lines in `--verbose` mode, but peek at `"name": "..."` for the current model
    if (trimmed.startsWith('{') || trimmed.startsWith('}') || trimmed.startsWith('"') || trimmed.startsWith(']') || trimmed.startsWith('[')) {
      if (currentLineModel) {
        const nameMatch = /^"name"\s*:\s*"([^"]+)"/.exec(trimmed);
        if (nameMatch && byId.has(currentLineModel)) {
          const entry = byId.get(currentLineModel);
          if (entry && !entry.name) entry.name = nameMatch[1];
        }
      }
      continue;
    }
    // Ignore log/warning/status prefixes
    if (/^(?:info|warn|error|debug|usage:|options:|commands:)/i.test(trimmed)) continue;
    // Match `provider/model-id` as first whitespace token
    const tokenMatch = /^([a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:@/-]*)(?:\s+(.*))?$/i.exec(trimmed);
    if (tokenMatch) {
      const modelId = tokenMatch[1];
      const trailing = (tokenMatch[2] || '').trim();
      const name = trailing && !trailing.startsWith('{') && !trailing.startsWith('(') ? trailing : undefined;
      add(modelId, { name });
      currentLineModel = modelId;
    }
  }

  return [...byId.values()];
}

/**
 * Read OpenCode local configuration (`opencode.json` / `opencode.jsonc`) from workspace or XDG config dir
 * to discover the default model, explicitly configured provider models, and enabled/disabled provider filters.
 *
 * @param {{ home?: string, cwd?: string, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {{ defaultModel: string | null, smallModel: string | null, models: RawDiscoveredAcpModel[], enabledProviders: string[] | null, disabledProviders: string[], configPath: string | null }}
 */
function readOpenCodeLocalConfig({ home = os.homedir(), cwd = '', env = process.env } = {}) {
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const candidates = [
    ...(cwd ? [path.join(cwd, 'opencode.json'), path.join(cwd, 'opencode.jsonc')] : []),
    path.join(xdgConfig, 'opencode', 'opencode.json'),
    path.join(xdgConfig, 'opencode', 'opencode.jsonc'),
    path.join(home, '.opencode', 'opencode.json'),
  ];

  /** @type {string | null} */
  let defaultModel = null;
  /** @type {string | null} */
  let smallModel = null;
  /** @type {Map<string, RawDiscoveredAcpModel>} */
  const byId = new Map();
  /** @type {string[] | null} */
  let enabledProviders = null;
  /** @type {Set<string>} */
  const disabledProviders = new Set();
  /** @type {string | null} */
  let configPath = null;

  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(stripJsoncComments(raw));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      if (!configPath) configPath = file;
      if (!defaultModel && typeof parsed.model === 'string' && parsed.model.trim()) {
        defaultModel = parsed.model.trim();
      }
      if (!smallModel && typeof parsed.small_model === 'string' && parsed.small_model.trim()) {
        smallModel = parsed.small_model.trim();
      }
      if (Array.isArray(parsed.enabled_providers) && !enabledProviders) {
        enabledProviders = parsed.enabled_providers.map((/** @type {unknown} */ p) => String(p).toLowerCase()).filter(Boolean);
      }
      if (Array.isArray(parsed.disabled_providers)) {
        for (const p of parsed.disabled_providers) {
          const s = String(p || '').trim().toLowerCase();
          if (s) disabledProviders.add(s);
        }
      }
      if (parsed.provider && typeof parsed.provider === 'object') {
        for (const [providerId, provCfg] of Object.entries(parsed.provider)) {
          if (!provCfg || typeof provCfg !== 'object') continue;
          const modelsMap = /** @type {Record<string, any>} */ (provCfg).models;
          if (!modelsMap || typeof modelsMap !== 'object') continue;
          for (const [mid, mcfg] of Object.entries(modelsMap)) {
            const fullId = mid.includes('/') ? mid : `${providerId}/${mid}`;
            if (!byId.has(fullId)) {
              byId.set(fullId, {
                modelId: fullId,
                name: mcfg && typeof mcfg === 'object' && typeof mcfg.name === 'string' ? mcfg.name : undefined,
              });
            }
          }
        }
      }
    } catch {
      // Ignore unreadable or invalid user config files
    }
  }

  if (defaultModel && !byId.has(defaultModel)) {
    byId.set(defaultModel, { modelId: defaultModel, isDefault: true });
  }
  if (smallModel && !byId.has(smallModel)) {
    byId.set(smallModel, { modelId: smallModel });
  }

  return {
    defaultModel,
    smallModel,
    models: [...byId.values()],
    enabledProviders,
    disabledProviders: [...disabledProviders],
    configPath,
  };
}

/**
 * Convert raw discovered models into `MODEL_CATALOG`-ready entries with explicit harness attribution.
 * Falls back to the single default ACP entry (`acp:<id>`) if `rawModels` is empty.
 *
 * @param {ReadonlyArray<RawDiscoveredAcpModel>} rawModels
 * @param {{ id: string, spec: AcpAgentSpec, defaultModelId?: string | null }} opts
 * @returns {AcpCatalogModelEntry[]}
 */
function formatAcpModelEntries(rawModels, { id, spec, defaultModelId = null }) {
  const preset = resolveAcpPreset(id);
  const harness = spec.label || preset?.label || defaultAcpLabel(id);
  const fallbackVendor = preset?.vendor || 'ACP';

  if (!Array.isArray(rawModels) || rawModels.length === 0) {
    const base = acpModelEntry(id, spec);
    return [{
      ...base,
      isAcp: /** @type {const} */ (true),
      shortLabel: base.label,
      harness,
      harnessId: id,
      hint: `ACP · ${harness}`,
    }];
  }

  const preferredDefault = spec.model || defaultModelId || rawModels.find((m) => m.isDefault)?.modelId || rawModels[0].modelId;

  /** @type {Map<string, AcpCatalogModelEntry>} */
  const out = new Map();
  for (const raw of rawModels) {
    const modelId = String(raw?.modelId || '').trim();
    if (!modelId || out.has(modelId)) continue;
    const identity = formatModelIdentity(modelId, raw.name);
    const entryId = `acp:${id}/${modelId}`;
    const hintParts = [];
    if (identity.company && identity.company.toLowerCase() !== harness.toLowerCase()) {
      hintParts.push(identity.company);
    }
    hintParts.push(`via ${harness}`);
    out.set(modelId, {
      id: entryId,
      agent: id,
      model: modelId,
      label: identity.label,
      shortLabel: identity.shortLabel,
      company: identity.company || fallbackVendor,
      harness,
      harnessId: id,
      hint: hintParts.join(' · '),
      ...(identity.upstreamProvider ? { upstreamProvider: identity.upstreamProvider } : {}),
      ...(raw.description ? { description: raw.description } : {}),
      ...(modelId === preferredDefault ? { isDefault: true } : {}),
      isAcp: true,
      acpCommand: spec.command,
      ...(spec.args?.length ? { acpArgs: [...spec.args] } : {}),
      ...(spec.mode ? { acpMode: spec.mode } : {}),
    });
  }

  const list = [...out.values()];
  if (list.length && !list.some((m) => m.isDefault)) {
    list[0].isDefault = true;
  }
  return list;
}

/**
 * Run a CLI command asynchronously and capture stdout/stderr without throwing on exit code.
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number }} opts
 * @returns {Promise<{ ok: boolean, stdout: string, stderr: string, error?: string }>}
 */
function runCommandCapture(command, args, { cwd, env, timeoutMs = DEFAULT_DISCOVERY_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    try {
      let execBin = command;
      let execArgs = args;
      let useShell = false;
      if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command)) {
        const shim = resolveShim(command);
        if (shim) {
          execBin = shim.command;
          execArgs = [...shim.args, ...args];
        } else {
          execBin = `"${command}"`;
          useShell = true;
        }
      }
      execFile(execBin, execArgs, {
        cwd: cwd || process.cwd(),
        env: env || process.env,
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        ...(useShell ? { shell: true } : {}),
      }, (error, stdout, stderr) => {
        resolve({
          ok: !error,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          ...(error ? { error: error.message } : {}),
        });
      });
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: '', error: err instanceof Error ? err.message : String(err) });
    }
  });
}

/**
 * Discover individual selectable models for an ACP agent without sending any LLM prompt.
 *
 * Strategy:
 *  1. For OpenCode: run `opencode models` (zero-prompt CLI catalog) and merge with local `opencode.json`.
 *  2. If ACP probe/session discovery is enabled (or OpenCode CLI returned nothing), open a short-lived
 *     `AcpClient`, run `initialize()` + `newSession({ cwd })`, extract `configOptions` (`category === 'model'`
 *     or `id === 'model'`) and `models.availableModels`, and dispose cleanly.
 *  3. Always fall back gracefully to the configured default model entry if discovery returns nothing.
 *
 * @param {{
 *   id: string,
 *   spec: AcpAgentSpec,
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv,
 *   home?: string,
 *   timeoutMs?: number,
 *   probeResult?: Record<string, any> | null,
 *   skipAcpSession?: boolean,
 *   runCommand?: (cmd: string, args: string[], opts: { cwd?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number }) => Promise<{ ok: boolean, stdout: string, stderr: string, error?: string }>,
 *   createClient?: (opts: Record<string, any>) => any,
 *   resolvePath?: (cmd: string, env?: any) => { found: boolean, resolvedPath: string | null },
 * }} opts
 * @returns {Promise<{
 *   id: string,
 *   models: AcpCatalogModelEntry[],
 *   discoveredCount: number,
 *   currentModelId: string | null,
 *   source: 'acp-session' | 'opencode-cli' | 'opencode-config' | 'acp-initialize' | 'fallback',
 *   authMethods: any[],
 *   agentInfo: Record<string, any> | null,
 *   error: string | null,
 * }>}
 */
async function discoverAcpAgentModels({
  id,
  spec,
  cwd = process.cwd(),
  env = process.env,
  home = os.homedir(),
  timeoutMs = DEFAULT_DISCOVERY_TIMEOUT_MS,
  probeResult = null,
  skipAcpSession = false,
  runCommand = runCommandCapture,
  createClient = (clientOpts) => new AcpClient(clientOpts),
  resolvePath = resolveCommandPath,
}) {
  const mergedEnv = spec.env ? { ...env, ...spec.env } : env;
  const resolved = resolvePath(spec.command, mergedEnv);
  const execCmd = resolved.resolvedPath || spec.command;

  /** @type {Map<string, RawDiscoveredAcpModel>} */
  const collected = new Map();
  /** @type {string | null} */
  let currentModelId = spec.model || null;
  /** @type {'acp-session' | 'opencode-cli' | 'opencode-config' | 'acp-initialize' | 'fallback'} */
  let source = 'fallback';
  /** @type {any[]} */
  let authMethods = Array.isArray(probeResult?.authMethods) ? probeResult.authMethods : [];
  /** @type {Record<string, any> | null} */
  let agentInfo = probeResult?.agentInfo || null;
  /** @type {string | null} */
  let error = null;

  /** @param {ReadonlyArray<RawDiscoveredAcpModel>} list */
  const mergeModels = (list) => {
    for (const item of list) {
      if (!item?.modelId) continue;
      const prev = collected.get(item.modelId);
      collected.set(item.modelId, {
        modelId: item.modelId,
        name: item.name || prev?.name,
        description: item.description || prev?.description,
        isDefault: Boolean(item.isDefault || prev?.isDefault),
      });
    }
  };

  // 0. Extract any models already returned in an existing `probeResult`
  if (probeResult && typeof probeResult === 'object') {
    const fromProbe = extractModelsFromAcpResult(probeResult);
    if (fromProbe.models.length) {
      mergeModels(fromProbe.models);
      currentModelId = currentModelId || fromProbe.currentModelId;
      source = 'acp-initialize';
    }
  }

  // 1. OpenCode zero-prompt discovery: `opencode models` + local `opencode.json`
  const openCode = isOpenCodeAgent(id, spec);
  if (openCode) {
    const localCfg = readOpenCodeLocalConfig({ home, cwd, env: mergedEnv });
    if (localCfg.defaultModel && !currentModelId) currentModelId = localCfg.defaultModel;
    if (resolved.found) {
      const cliRes = await runCommand(execCmd, ['models'], { cwd, env: mergedEnv, timeoutMs });
      if (cliRes.ok && cliRes.stdout.trim()) {
        let parsed = parseOpenCodeModelsOutput(cliRes.stdout);
        if (localCfg.enabledProviders?.length) {
          const allowed = new Set(localCfg.enabledProviders);
          const filtered = parsed.filter((m) => {
            const p = m.modelId.split('/')[0]?.toLowerCase();
            return !p || allowed.has(p);
          });
          if (filtered.length) parsed = filtered;
        }
        if (localCfg.disabledProviders.length) {
          const blocked = new Set(localCfg.disabledProviders);
          parsed = parsed.filter((m) => !blocked.has(m.modelId.split('/')[0]?.toLowerCase() || ''));
        }
        if (parsed.length) {
          mergeModels(parsed);
          source = 'opencode-cli';
        }
      } else if (cliRes.error) {
        error = cliRes.error;
      }
    }
    if (localCfg.models.length) {
      mergeModels(localCfg.models);
      if (source === 'fallback') source = 'opencode-config';
    }
  }

  // 2. ACP protocol discovery (`initialize` + `session/new` `configOptions` / `models`)
  if (resolved.found && !skipAcpSession && (collected.size === 0 || !openCode)) {
    const client = createClient({
      agent: id,
      command: execCmd,
      args: Array.isArray(spec.args) ? [...spec.args] : [],
      env: mergedEnv,
      cwd,
      requestTimeoutMs: timeoutMs,
    });
    try {
      const initRes = await client.initialize();
      agentInfo = client.agentInfo || initRes?.agentInfo || agentInfo;
      if (Array.isArray(client.authMethods) && client.authMethods.length) {
        authMethods = client.authMethods;
      }
      const fromInit = extractModelsFromAcpResult(initRes);
      if (fromInit.models.length) {
        mergeModels(fromInit.models);
        currentModelId = currentModelId || fromInit.currentModelId;
        if (source === 'fallback') source = 'acp-initialize';
      }
      if (typeof client.newSession === 'function') {
        const sessRes = await client.newSession({ cwd });
        const fromSession = extractModelsFromAcpResult({
          configOptions: sessRes?.configOptions || client.configOptions,
          models: sessRes?.models,
          availableModels: client.availableModels,
          currentModelId: sessRes?.models?.currentModelId || client.currentModelId,
        });
        if (fromSession.models.length) {
          mergeModels(fromSession.models);
          currentModelId = fromSession.currentModelId || currentModelId;
          source = 'acp-session';
          error = null;
        }
      }
    } catch (err) {
      if (!collected.size) {
        error = err instanceof Error ? err.message : String(err);
      }
    } finally {
      try { client.dispose?.(); } catch { /* ignore */ }
    }
  }

  // Ensure explicit configured `spec.model` is always present if set
  if (spec.model && !collected.has(spec.model) && collected.size > 0) {
    collected.set(spec.model, { modelId: spec.model, isDefault: true });
  }

  const rawList = [...collected.values()];
  const formatted = formatAcpModelEntries(rawList, { id, spec, defaultModelId: currentModelId });

  return {
    id,
    models: formatted,
    discoveredCount: rawList.length,
    currentModelId: currentModelId || (rawList[0]?.modelId ?? null),
    source,
    authMethods,
    agentInfo,
    error: collected.size > 0 ? null : error,
  };
}

module.exports = {
  UPSTREAM_PROVIDER_COMPANIES,
  isOpenCodeAgent,
  formatModelIdentity,
  extractModelsFromAcpResult,
  parseOpenCodeModelsOutput,
  readOpenCodeLocalConfig,
  formatAcpModelEntries,
  discoverAcpAgentModels,
};
