'use strict';

// Filled from CLI discovery and its persisted cache. Keep these arrays stable:
// the picker, scheduler and running chats all hold references to them.
const AVAILABLE_MODELS = [];
const MODEL_CATALOG = [];
let favorites = [];
const providers = require('./providers/index.ts'); // which agents exist; read at use, so one registered later counts
let enabledAgents = new Set(providers.ids());
const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const effortRank = (entry) => EFFORTS.indexOf(entry.effort || /-(none|minimal|low|medium|high|xhigh|max|ultra)$/.exec(entry.model)?.[1]);

// These image-capable families are often discovered without modality metadata.
// Explicit discovery/config values still win; hosted text-only models remain excluded.
const visionSupported = entry => entry.vision ?? /^(?:claude-(?:opus|sonnet|haiku)-|gemini-|gpt-[56](?:[.-]|$))/i.test(entry.model || entry.id || '');

function displayName(name) {
  return String(name || '').replace(/[-_]+/g, ' ').replace(/\((low|medium|high|xhigh|max|ultra)\)/gi, '$1')
    .replace(/\s+/g, ' ').trim().split(' ').map((word) => /^(gpt|ai)$/i.test(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

function modelSortKey(entry) {
  const base = displayName(String(entry.model || entry.label || '').replace(/-(none|minimal|low|medium|high|xhigh|max|ultra)$/i, ''));
  const cleaned = base.replace(/\b20\d{6}\b/g, '').replace(/\b\d+[bB]\b/g, '');
  const ver = /(?:^|\s)(\d{1,2})(?:[.\s](\d{1,2}))?(?=\s|$)/.exec(cleaned);
  return {
    base,
    brand: (base.split(/\s+/)[0] || '').toLowerCase(),
    major: ver ? Number(ver[1]) : -1,
    minor: ver && ver[2] != null ? Number(ver[2]) : (ver ? 0 : -1),
  };
}

function compareModelsNewestFirst(a, b, order = providers.ids()) {
  const agentDiff = order.indexOf(a.agent) - order.indexOf(b.agent);
  if (agentDiff) return agentDiff;
  const providerCompany = providers.get(a.agent)?.company;
  const nativeDiff = (providerCompany && a.company === providerCompany ? 0 : 1) - (providerCompany && b.company === providerCompany ? 0 : 1);
  if (nativeDiff) return nativeDiff;
  const ka = modelSortKey(a);
  const kb = modelSortKey(b);
  return ka.brand.localeCompare(kb.brand, 'en')
    || (kb.major - ka.major)
    || (kb.minor - ka.minor)
    || kb.base.localeCompare(ka.base, 'en', { numeric: true })
    || (effortRank(a) - effortRank(b));
}

function normalizeModels(entries) {
  const unique = new Map();
  const owners = providers.all();
  const routes = new Map();
  for (const entry of entries || []) {
    if (!entry?.id || !entry.model || !providers.has(entry.agent)) continue;
    if (!routes.has(entry.id)) routes.set(entry.id, new Set());
    routes.get(entry.id).add(entry.agent);
  }
  for (const entry of entries || []) {
    if (!entry?.id || !entry.model || !providers.has(entry.agent)) continue;
    // The CLI is a route, not the model's maker. Cross-provider models may
    // share their upstream id with a native route; keep both addressable.
    const owner = owners.find((provider) => [provider.id, provider.cli].some((prefix) => entry.model === prefix || entry.model.startsWith(`${prefix}-`)));
    const qualify = owner ? owner.id !== entry.agent : routes.get(entry.id).size > 1;
    const alreadyQualified = entry.id.startsWith(`${entry.agent}:`) || entry.id.startsWith(`acp:${entry.agent}`);
    const id = qualify && !alreadyQualified ? `${entry.agent}:${entry.id}` : entry.id;
    const label = entry.isAcp && typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : displayName(entry.label || entry.model);
    const base = label.replace(/\s+(none|minimal|low|medium|high|xhigh|max|ultra)$/i, '');
    const family = base.replace(/^(Claude\s+|(?:GPT|Gemini)\s+[\d.]+\s+)/i, '').split(' ')[0];
    const shortLabel = entry.isAcp && typeof entry.shortLabel === 'string' && entry.shortLabel.trim()
      ? entry.shortLabel.trim()
      : (/^(GPT|Gemini)$/.test(family) ? base : family);
    unique.set(id, { ...entry, ...(entry.vision == null && visionSupported(entry) ? { vision: true } : {}), id, company: owner?.company || entry.company || providers.get(entry.agent).company, label, shortLabel, ...(/^opus$/i.test(family) ? { brand: 'opus' } : {}), ...(/argon/i.test(entry.model) ? { brand: 'antigravityArgon' } : {}) });
  }
  const order = providers.ids();
  return [...unique.values()].sort((a, b) => compareModelsNewestFirst(a, b, order));
}

function rebuildPicker() {
  const available = new Map(AVAILABLE_MODELS.map((entry) => [entry.id, entry]));
  const entries = favorites.filter((entry) => enabledAgents.has(entry.agent)).map((entry) => {
    const found = available.get(entry.id);
    return found?.agent === entry.agent ? found : AVAILABLE_MODELS.find((model) => model.agent === entry.agent && model.model === entry.model && model.effort === entry.effort)
      || (!AVAILABLE_MODELS.some((model) => model.agent === entry.agent) ? entry : null);
  }).filter(Boolean);
  MODEL_CATALOG.splice(0, MODEL_CATALOG.length, ...normalizeModels(entries));
}

function setModelCatalog(entries) {
  AVAILABLE_MODELS.splice(0, AVAILABLE_MODELS.length, ...normalizeModels(entries));
  rebuildPicker();
}

function setFavoriteModels(entries) {
  favorites = normalizeModels(entries);
  rebuildPicker();
}

function setEnabledAgents(agents) {
  enabledAgents = new Set(agents.filter((agent) => providers.has(agent)));
  rebuildPicker();
}

function modelOption(id) {
  return AVAILABLE_MODELS.find((option) => option.id === id) || MODEL_CATALOG.find((option) => option.id === id) || null;
}

function defaultModel(agent) {
  if (!enabledAgents.has(agent)) return null;
  return MODEL_CATALOG.find((option) => option.agent === agent && option.isDefault)
    || MODEL_CATALOG.find((option) => option.agent === agent)
    || AVAILABLE_MODELS.find((option) => option.agent === agent && option.isDefault)
    || AVAILABLE_MODELS.find((option) => option.agent === agent) || null;
}

/** The model a scheduled task runs on. A chosen model that is gone throws: another one would run unasked, with nobody there to notice. */
function taskModel(task) {
  if (!task.modelId) return defaultModel(task.model) || {};
  const chosen = modelOption(task.modelId);
  if (chosen?.agent !== task.model) throw new Error(`Selected model ${task.modelId} is unavailable, so this prompt was not run. Refresh Models or choose another model for it.`);
  return chosen;
}

function resolveModel(name) {
  const query = displayName(name).toLowerCase();
  return modelOption(name) || [...MODEL_CATALOG, ...AVAILABLE_MODELS].find((option) => option.label.toLowerCase() === query
    || option.label.replace(/\s+(none|minimal|low|medium|high|xhigh|max|ultra)$/i, '').toLowerCase() === query
    || displayName(option.model).toLowerCase() === query || option.shortLabel.toLowerCase() === query) || null;
}

function quotaPoolKey(optionOrId, fallbackAgent) {
  const option = typeof optionOrId === 'string' ? modelOption(optionOrId) : optionOrId;
  const agent = option?.agent || fallbackAgent;
  if (!option) return agent;
  if (agent === 'gemini') {
    if (/argon/i.test(option.model || option.id || '')) return 'antigravityArgon';
    if ((option.company && option.company !== 'Google') || /^(?:gemini:)?(?:claude|gpt)-/i.test(option.id || option.model || '')) return 'antigravityClaudeGpt';
    return 'gemini';
  }
  return agent === 'claude' && option.brand === 'opus' ? 'opus' : agent;
}

function quotaFor(quotas, optionOrId, fallbackAgent) {
  const option = typeof optionOrId === 'string' ? modelOption(optionOrId) : optionOrId;
  const agent = option?.agent || fallbackAgent;
  const key = quotaPoolKey(option, agent);
  return (key && quotas?.[key]) || (agent && quotas?.[agent]) || null;
}

module.exports = { MODEL_CATALOG, AVAILABLE_MODELS, displayName, normalizeModels, visionSupported, setModelCatalog, setFavoriteModels, setEnabledAgents, defaultModel, modelOption, taskModel, resolveModel, quotaPoolKey, quotaFor };
