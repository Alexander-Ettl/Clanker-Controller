// @ts-check
'use strict';

/**
 * Custom ACP v1 agent presets, validation, and dynamic provider/model-picker helpers.
 *
 * Configured entries live in VS Code setting `aiChatPanel.acpAgents` as:
 *   { "<id>": { "label"?: "OpenCode", "command": "opencode", "args"?: ["acp"], "model"?: "...", "mode"?: "...", "env"?: {...}, "color"?: "#14b8a6" } }
 *
 * Non-built-in IDs are registered dynamically in `lib/providers` with `isAcp: true`
 * and surfaced immediately in the chat model picker without requiring a built-in CLI login.
 */

const { ACP_CATALOG, ACP_BRAND_ICONS, resolveAcpPreset, resolveAcpIcon } = require('./acp-catalog.js');
const { resolveCommandPath } = require('./acp-bridge.js');

const ACP_AGENT_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ACP_COLOR_RE = /^#[0-9a-f]{6}$/i;
const DEFAULT_ACP_COLOR = '#14b8a6';
const BUILTIN_PROVIDER_IDS = new Set(['claude', 'codex', 'gemini', 'copilot', 'grok']);

/**
 * @typedef {{
 *   id: string,
 *   label: string,
 *   vendor?: string,
 *   command: string,
 *   args: readonly string[],
 *   defaultModel?: string,
 *   defaultMode?: string,
 *   model?: string,
 *   mode?: string,
 *   color?: string,
 *   description: string,
 *   docsUrl?: string,
 *   installHint?: string,
 *   featured?: boolean,
 *   icon?: string,
 * }} AcpStarterPreset
 */

/**
 * @typedef {{
 *   command: string,
 *   args?: string[],
 *   env?: Record<string, string>,
 *   model?: string,
 *   mode?: string,
 *   label?: string,
 *   color?: string,
 * }} AcpAgentSpec
 */

/** @type {ReadonlyArray<AcpStarterPreset>} */
const ACP_STARTER_PRESETS = ACP_CATALOG;

/**
 * Human-readable fallback label from an agent slug (`my-agent` -> `My Agent`).
 * @param {string} id
 * @returns {string}
 */
function defaultAcpLabel(id) {
  return String(id || '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((w) => (/^(acp|ai|cli|llm)$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ') || 'ACP Agent';
}

/**
 * Validate and normalize an ACP agent ID slug.
 * @param {unknown} raw
 * @returns {string | null}
 */
function normalizeAcpAgentId(raw) {
  const slug = String(raw || '').trim().toLowerCase();
  return ACP_AGENT_ID_RE.test(slug) ? slug : null;
}

/**
 * Parse a whitespace-separated CLI argument string with single/double quote support.
 * @param {unknown} input
 * @returns {string[]}
 */
function parseArgsString(input) {
  if (Array.isArray(input)) {
    return input.map((v) => String(v)).filter((v) => v.length > 0);
  }
  const text = String(input || '').trim();
  if (!text) return [];
  /** @type {string[]} */
  const out = [];
  let cur = '';
  /** @type {string | null} */
  let quote = null;
  let escape = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) {
      cur += ch;
      escape = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escape = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length) {
        out.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * Format an args array back into a clean editable string.
 * @param {unknown} args
 * @returns {string}
 */
function formatArgsString(args) {
  if (!Array.isArray(args)) return '';
  return args
    .map((raw) => {
      const s = String(raw);
      return /\s|["']/.test(s) ? `"${s.replace(/(["\\])/g, '\\$1')}"` : s;
    })
    .join(' ');
}

/**
 * Validate and normalize a single ACP agent entry.
 * Returns `null` when required fields (`id`, `command`) are invalid.
 * @param {unknown} rawId
 * @param {unknown} rawSpec
 * @returns {{ id: string, spec: AcpAgentSpec } | null}
 */
function sanitizeAcpAgentEntry(rawId, rawSpec) {
  const id = normalizeAcpAgentId(rawId);
  if (!id || !rawSpec || typeof rawSpec !== 'object' || Array.isArray(rawSpec)) return null;
  const obj = /** @type {Record<string, unknown>} */ (rawSpec);
  const command = typeof obj.command === 'string' ? obj.command.trim() : '';
  if (!command) return null;

  /** @type {AcpAgentSpec} */
  const spec = { command };
  if (Array.isArray(obj.args)) {
    const args = obj.args.map((a) => String(a)).filter((a) => a.length > 0);
    if (args.length) spec.args = args;
  } else if (typeof obj.args === 'string' && obj.args.trim()) {
    const args = parseArgsString(obj.args);
    if (args.length) spec.args = args;
  }
  if (obj.env && typeof obj.env === 'object' && !Array.isArray(obj.env)) {
    /** @type {Record<string, string>} */
    const env = {};
    let hasEnv = false;
    for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (obj.env))) {
      if (k && typeof v === 'string') {
        env[k] = v;
        hasEnv = true;
      }
    }
    if (hasEnv) spec.env = env;
  }
  if (typeof obj.model === 'string' && obj.model.trim()) spec.model = obj.model.trim();
  if (typeof obj.mode === 'string' && obj.mode.trim()) spec.mode = obj.mode.trim();
  if (typeof obj.label === 'string' && obj.label.trim()) spec.label = obj.label.trim();
  if (typeof obj.color === 'string' && ACP_COLOR_RE.test(obj.color.trim())) spec.color = obj.color.trim();

  return { id, spec };
}

/**
 * Sanitize an entire `aiChatPanel.acpAgents` map.
 * @param {unknown} raw
 * @returns {Record<string, AcpAgentSpec>}
 */
function sanitizeAcpAgents(raw) {
  /** @type {Record<string, AcpAgentSpec>} */
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [rawId, rawSpec] of Object.entries(/** @type {Record<string, unknown>} */ (raw))) {
    const clean = sanitizeAcpAgentEntry(rawId, rawSpec);
    if (clean) out[clean.id] = clean.spec;
  }
  return out;
}

/**
 * Build the model-catalog entry for a custom ACP agent.
 * @param {string} id
 * @param {AcpAgentSpec} spec
 */
function acpModelEntry(id, spec) {
  const preset = resolveAcpPreset(id);
  const label = spec.label || preset?.label || defaultAcpLabel(id);
  const modelId = spec.model || id;
  return {
    id: `acp:${id}`,
    agent: id,
    model: modelId,
    label,
    company: preset?.vendor || 'ACP',
    harness: label,
    harnessId: id,
    hint: `ACP · ${label}`,
    isDefault: true,
    isAcp: true,
    acpCommand: spec.command,
    ...(spec.args?.length ? { acpArgs: [...spec.args] } : {}),
    ...(spec.mode ? { acpMode: spec.mode } : {}),
  };
}

/**
 * Build a runtime provider descriptor accepted by `lib/providers/index.js`.
 * @param {string} id
 * @param {AcpAgentSpec} spec
 */
function buildAcpProviderDescriptor(id, spec) {
  const preset = resolveAcpPreset(id);
  const name = spec.label || preset?.label || defaultAcpLabel(id);
  const command = spec.command;
  const presetColor = preset?.color && ACP_COLOR_RE.test(preset.color) ? preset.color : DEFAULT_ACP_COLOR;
  const color = spec.color && ACP_COLOR_RE.test(spec.color) ? spec.color : presetColor;
  const icon = resolveAcpIcon(id, command);
  return {
    id,
    name,
    accountName: `${name} (ACP)`,
    company: preset?.vendor || 'ACP',
    cli: command,
    color,
    icon,
    optional: true,
    isAcp: true,
    headlessApprovals: true,
    /** @param {{ onPath?: (cmd: string) => string[] }} helpers */
    locate(helpers) {
      const fromPath = typeof helpers?.onPath === 'function' ? helpers.onPath(command) : [];
      return [command, ...fromPath];
    },
    login: [],
    install: preset?.installHint || '',
    authStatus: {
      args: ['--version'],
      /** @param {{ missing?: boolean } | null | undefined} result */
      interpret(result) {
        return result?.missing ? 'missing' : 'connected';
      },
    },
    latestVersion: async () => null,
    discoverModels: async () => {
      try {
        const { discoverAcpAgentModels } = require('./acp-models.js');
        const res = await discoverAcpAgentModels({ id, spec });
        if (Array.isArray(res?.models) && res.models.length) return res.models;
      } catch {
        // Fall back to default single ACP entry
      }
      return [acpModelEntry(id, spec)];
    },
  };
}

/**
 * Synchronize custom (non-built-in) ACP agents into the runtime provider registry.
 * Built-in provider IDs (claude, codex, gemini, copilot, grok) are left intact in
 * `providers` so built-in descriptors are never clobbered, while `RustStreamEngine`
 * can still route them through `acpAgents` if explicitly configured in JSON.
 *
 * @param {Record<string, AcpAgentSpec> | null | undefined} acpAgents
 * @param {{ all: () => Array<{ id: string, isAcp?: boolean }>, register: (p: any) => any, unregister: (id: string) => boolean }} providersMod
 * @param {Record<string, ReadonlyArray<Record<string, any>>> | null} [discoveredByAgent]
 */
function syncAcpProviders(acpAgents, providersMod, discoveredByAgent = null) {
  const clean = sanitizeAcpAgents(acpAgents);
  const customIds = Object.keys(clean).filter((id) => !BUILTIN_PROVIDER_IDS.has(id));
  const wanted = new Set(customIds);

  for (const existing of providersMod.all()) {
    if (existing.isAcp && !wanted.has(existing.id)) {
      providersMod.unregister(existing.id);
    }
  }

  /** @type {Array<Record<string, any>>} */
  const models = [];
  for (const id of customIds) {
    const spec = clean[id];
    providersMod.register(buildAcpProviderDescriptor(id, spec));
    const discovered = discoveredByAgent && Array.isArray(discoveredByAgent[id]) && discoveredByAgent[id].length
      ? discoveredByAgent[id]
      : [acpModelEntry(id, spec)];
    models.push(...discovered);
  }

  return { agents: clean, customIds, models };
}

/**
 * Return a UI-friendly array of configured ACP agents for Settings.
 * @param {Record<string, AcpAgentSpec> | null | undefined} acpAgents
 */
function listAcpAgentsForUi(acpAgents) {
  const clean = sanitizeAcpAgents(acpAgents);
  return Object.entries(clean).map(([id, spec]) => {
    const preset = resolveAcpPreset(id);
    const presetColor = preset?.color && ACP_COLOR_RE.test(preset.color) ? preset.color : DEFAULT_ACP_COLOR;
    const resolved = resolveCommandPath(spec.command, spec.env || null);
    const resolvedPath = resolved?.resolvedPath || '';
    return {
      id,
      label: spec.label || preset?.label || defaultAcpLabel(id),
      vendor: preset?.vendor || 'ACP',
      command: spec.command,
      args: spec.args ? [...spec.args] : [],
      argsText: formatArgsString(spec.args || []),
      model: spec.model || '',
      mode: spec.mode || '',
      color: spec.color || presetColor,
      icon: resolveAcpIcon(id, spec.command),
      installed: Boolean(resolved?.found),
      resolvedPath,
      installHint: preset?.installHint || '',
      docsUrl: preset?.docsUrl || '',
      envKeys: spec.env ? Object.keys(spec.env) : [],
      overridesBuiltin: BUILTIN_PROVIDER_IDS.has(id),
    };
  });
}

module.exports = {
  ACP_AGENT_ID_RE,
  DEFAULT_ACP_COLOR,
  BUILTIN_PROVIDER_IDS,
  ACP_STARTER_PRESETS,
  ACP_CATALOG,
  ACP_BRAND_ICONS,
  resolveAcpPreset,
  resolveAcpIcon,
  defaultAcpLabel,
  normalizeAcpAgentId,
  parseArgsString,
  formatArgsString,
  sanitizeAcpAgentEntry,
  sanitizeAcpAgents,
  acpModelEntry,
  buildAcpProviderDescriptor,
  syncAcpProviders,
  listAcpAgentsForUi,
};
