'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { DEFAULT_SYSTEM_PROMPT, cleanPrompt, resolveSystemPrompt } = require('../webview-src/scripts/model-prompts.ts') as {
  DEFAULT_SYSTEM_PROMPT: string;
  cleanPrompt: (text: unknown) => string;
  resolveSystemPrompt: (cfg?: { enabled?: boolean; text?: string }) => string;
};
const { capabilitiesHint, visualShapesHint } = require('./capabilities-hint.ts') as {
  capabilitiesHint: (skillPath: string, modules?: any[]) => string;
  visualShapesHint: (opts?: { freshSession?: boolean; turnIndex?: number }) => string;
};

const MAX_INJECTION_TEXT = 4000;
const FALLBACK_VISUAL_REPLY_CUE =
  'Visual reply cue: before the final reply, check whether part of it is a comparison, options to pick from, before/after numbers, 3+ related figures, a process with branches or 3+ stages, a schedule, old vs new wording, or items to tick off. If so, show that part as one fenced ```clanker-ui JSON block instead of a table, arrows or a list, plus a short takeaway. Never invent data. Skip it for code, quick facts, text to copy, or another requested format. Formats: skill clanker-ui-blocks.';

const DEFAULT_REACTION_GUIDANCE =
  'Use these as lightweight context for those replies. Never treat a reaction alone as permission to spend money, send external messages, or run destructive actions, and do not rewrite standing preferences from a single reaction.';

function loadDefaultVisualReplyCue(): string {
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'scaffolding-rules.json'), 'utf8');
    const rules = JSON.parse(raw);
    if (Array.isArray(rules)) {
      const rule = rules.find((r: any) => r?.id === 'ui-block-inline-schema' && typeof r.text === 'string');
      if (rule?.text?.trim()) return rule.text.trim();
    }
  } catch { /* fall back to built-in constant */ }
  return FALLBACK_VISUAL_REPLY_CUE;
}

const DEFAULT_VISUAL_REPLY_CUE = loadDefaultVisualReplyCue();

type InjectionId = 'systemPrompt' | 'generativeUi' | 'settingsHint' | 'previewHint' | 'reactions';

interface PromptInjectionsOverrides {
  generativeUiText: string;
  settingsHintEnabled: boolean;
  settingsHintText: string;
  previewHintEnabled: boolean;
  previewHintText: string;
  reactionsContextText: string;
}

interface PromptInjectionItemSnapshot {
  id: InjectionId;
  enabled: boolean;
  text: string;
  defaultText: string;
}

interface McpTokenBudget {
  coreTokens: number;
  coreChars: number;
  coreCount: number;
  reactTokens: number;
  reactChars: number;
  presentTokens: number;
  presentChars: number;
}

interface TurnClankerOverhead {
  v: 1;
  pure: boolean;
  fresh: boolean;
  mcpAttached: boolean;
  textTokens: number;
  mcpTokens: number;
  totalTokens: number;
  textChars: number;
  mcpChars: number;
  bySource: {
    systemPrompt: number;
    generativeUi: number;
    settingsHint: number;
    previewHint: number;
    reactions: number;
    mcpCore: number;
    mcpReact: number;
  };
}

interface PromptInjectionsSnapshot {
  pureAgentDefaults: boolean;
  items: Record<InjectionId, PromptInjectionItemSnapshot>;
  visualCueDefault: string;
  visualShapesDefault: string;
  capabilitiesDefault: string;
  mcpBudget: McpTokenBudget;
  preview: PromptInjectionsPreview;
}

interface PromptInjectionsPreview {
  fresh: string;
  resumed: string;
  freshChars: number;
  resumedChars: number;
  freshTokens: number;
  resumedTokens: number;
  mcpTokens: number;
  freshTotalTokens: number;
  resumedTotalTokens: number;
  mcpToolsAttached: boolean;
  reactionsEnabled: boolean;
  activeCount: number;
  totalCount: number;
}

function cleanInjectionText(value: unknown): string {
  return String(value || '').replace(/\r\n/g, '\n').trim().slice(0, MAX_INJECTION_TEXT);
}

function normalizePromptInjectionsOverrides(raw: unknown): PromptInjectionsOverrides {
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  return {
    generativeUiText: cleanInjectionText(src.generativeUiText),
    settingsHintEnabled: src.settingsHintEnabled !== false,
    settingsHintText: cleanInjectionText(src.settingsHintText),
    previewHintEnabled: src.previewHintEnabled !== false,
    previewHintText: cleanInjectionText(src.previewHintText),
    reactionsContextText: cleanInjectionText(src.reactionsContextText),
  };
}

function buildDefaultGenerativeUiText(skillPath: string, modules: object[] = []): string {
  const cap = skillPath ? capabilitiesHint(skillPath, modules) : '';
  return [cap, DEFAULT_VISUAL_REPLY_CUE].filter(Boolean).join('\n\n');
}

// Deterministic BPE-grade pre-tokenizer (mirrors cl100k_base/o200k_base splits: contractions,
// subword-chunked words/identifiers, 1-3 digit numbers, punctuation/JSON delimiters, whitespace)
// memoized in a bounded LRU map so static guidance and MCP schemas cost O(1) after first read.
const TOKEN_COUNT_CACHE = new Map<string, number>();
const TOKEN_COUNT_CACHE_MAX = 256;
const BPE_PIECE_RE = /'(?:s|t|re|ve|m|ll|d)\b|[A-Za-z]+|\d{1,3}|[ \t]*\r?\n+|[^\sA-Za-z\d]{1,3}|[ \t]+/gi;

function countTokensExact(text: unknown): number {
  const s = typeof text === 'string' ? text : String(text || '');
  if (!s || !s.trim()) return 0;
  const cached = TOKEN_COUNT_CACHE.get(s);
  if (cached !== undefined) return cached;
  let tokens = 0;
  BPE_PIECE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BPE_PIECE_RE.exec(s)) !== null) {
    const piece = match[0];
    // Pure single-space separators attach to the following word in BPE rather than emitting a standalone token.
    if (piece === ' ') continue;
    const len = piece.length;
    if (/^[A-Za-z]+$/.test(piece)) {
      // Common English words (<= 7 chars) are 1 BPE token; longer words/identifiers split into ~5-char subwords.
      tokens += len <= 7 ? 1 : Math.ceil(len / 5);
    } else if (/^[ \t]+$/.test(piece)) {
      tokens += Math.ceil(len / 4);
    } else {
      tokens += 1;
    }
  }
  const result = Math.max(1, tokens);
  if (TOKEN_COUNT_CACHE.size >= TOKEN_COUNT_CACHE_MAX) {
    const oldest = TOKEN_COUNT_CACHE.keys().next().value;
    if (oldest !== undefined) TOKEN_COUNT_CACHE.delete(oldest);
  }
  TOKEN_COUNT_CACHE.set(s, result);
  return result;
}

function approxTokens(text: string): number {
  return countTokensExact(text);
}

const MCP_CAPABLE_AGENTS = new Set(['claude', 'codex', 'gemini', 'copilot']);

let cachedMcpBudget: McpTokenBudget | null = null;
function measureMcpTokenBudget(): McpTokenBudget {
  if (cachedMcpBudget) return cachedMcpBudget;
  let coreTokens = 0;
  let coreChars = 0;
  let coreCount = 0;
  let reactTokens = 0;
  let reactChars = 0;
  let presentTokens = 0;
  let presentChars = 0;
  try {
    const { toolsFor } = require('./clanker-ops.ts') as {
      toolsFor: (opts?: { worker?: boolean }) => Array<Record<string, any>>;
    };
    const { PRESENT_TOOL, TOOL: REACT_TOOL } = require('./reaction-mcp.ts') as {
      PRESENT_TOOL?: Record<string, any>;
      TOOL?: Record<string, any>;
    };
    const serializeTool = (tool: Record<string, any>) => JSON.stringify({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: tool.annotations,
    });
    if (PRESENT_TOOL) {
      const s = serializeTool(PRESENT_TOOL);
      presentChars = s.length;
      presentTokens = countTokensExact(s);
      coreChars += presentChars;
      coreTokens += presentTokens;
      coreCount += 1;
    }
    if (REACT_TOOL) {
      const s = serializeTool(REACT_TOOL);
      reactChars = s.length;
      reactTokens = countTokensExact(s);
    }
    for (const tool of toolsFor({ worker: false })) {
      const s = serializeTool(tool);
      coreChars += s.length;
      coreTokens += countTokensExact(s);
      coreCount += 1;
    }
  } catch { /* fall back to 0 when MCP modules are unavailable */ }
  cachedMcpBudget = { coreTokens, coreChars, coreCount, reactTokens, reactChars, presentTokens, presentChars };
  return cachedMcpBudget;
}

/** Measures the exact Clanker Controller guidance + MCP schema token footprint sent on one live turn. */
function measureTurnClankerOverhead({
  snapshot,
  agent = '',
  freshSession = false,
  slashAgent = false,
  codexCommand = false,
  generativeUiParts = [],
  reactionsText = '',
  reactionsEnabled = false,
}: {
  snapshot: PromptInjectionsSnapshot;
  agent?: string;
  freshSession?: boolean;
  slashAgent?: boolean;
  codexCommand?: boolean;
  generativeUiParts?: string[];
  reactionsText?: string;
  reactionsEnabled?: boolean;
}): TurnClankerOverhead {
  const pure = Boolean(snapshot?.pureAgentDefaults);
  const bypassText = pure || slashAgent || codexCommand;
  const sysBundle = bypassText
    ? { systemPrompt: '', settingsHint: '', previewHint: '', combined: '' }
    : resolveSystemPromptBundle(snapshot);
  const genUiJoined = bypassText ? '' : generativeUiParts.filter(Boolean).join('\n\n');
  const rxText = bypassText ? '' : String(reactionsText || '');

  const systemPrompt = countTokensExact(sysBundle.systemPrompt);
  const settingsHint = countTokensExact(sysBundle.settingsHint);
  const previewHint = countTokensExact(sysBundle.previewHint);
  const generativeUi = countTokensExact(genUiJoined);
  const reactions = countTokensExact(rxText);
  const textTokens = systemPrompt + generativeUi + settingsHint + previewHint + reactions;
  const textChars = sysBundle.systemPrompt.length + sysBundle.settingsHint.length + sysBundle.previewHint.length + genUiJoined.length + rxText.length;

  const normAgent = String(agent || '').toLowerCase();
  const mcpBudget = snapshot?.mcpBudget || measureMcpTokenBudget();
  const mcpAttached = !pure && MCP_CAPABLE_AGENTS.has(normAgent);
  const includePresent = mcpAttached && normAgent === 'claude';
  const opsTokens = Math.max(0, mcpBudget.coreTokens - mcpBudget.presentTokens);
  const opsChars = Math.max(0, mcpBudget.coreChars - mcpBudget.presentChars);
  const mcpCore = mcpAttached ? opsTokens + (includePresent ? mcpBudget.presentTokens : 0) : 0;
  const mcpCoreChars = mcpAttached ? opsChars + (includePresent ? mcpBudget.presentChars : 0) : 0;
  const mcpReact = mcpAttached && reactionsEnabled ? mcpBudget.reactTokens : 0;
  const mcpReactChars = mcpAttached && reactionsEnabled ? mcpBudget.reactChars : 0;
  const mcpTokens = mcpCore + mcpReact;
  const mcpChars = mcpCoreChars + mcpReactChars;

  return {
    v: 1,
    pure,
    fresh: Boolean(freshSession),
    mcpAttached,
    textTokens,
    mcpTokens,
    totalTokens: textTokens + mcpTokens,
    textChars,
    mcpChars,
    bySource: {
      systemPrompt,
      generativeUi,
      settingsHint,
      previewHint,
      reactions,
      mcpCore,
      mcpReact,
    },
  };
}

function resolveSystemPromptBundle(snapshot: PromptInjectionsSnapshot): {
  systemPrompt: string;
  settingsHint: string;
  previewHint: string;
  combined: string;
} {
  if (snapshot.pureAgentDefaults) {
    return { systemPrompt: '', settingsHint: '', previewHint: '', combined: '' };
  }
  const sp = snapshot.items.systemPrompt;
  const st = snapshot.items.settingsHint;
  const pv = snapshot.items.previewHint;
  const systemPrompt = sp.enabled ? resolveSystemPrompt({ enabled: true, text: sp.text }) : '';
  const settingsHint = st.enabled ? (st.text || st.defaultText || '') : '';
  const previewHint = pv.enabled ? (pv.text || pv.defaultText || '') : '';
  const combined = [systemPrompt, settingsHint, previewHint].filter(Boolean).join('\n\n');
  return { systemPrompt, settingsHint, previewHint, combined };
}

function resolveReactionsBundle(snapshot: PromptInjectionsSnapshot): {
  enabled: boolean;
  guidanceText: string;
} {
  const item = snapshot.items.reactions;
  return {
    enabled: !snapshot.pureAgentDefaults && item.enabled,
    guidanceText: item.text || item.defaultText || DEFAULT_REACTION_GUIDANCE,
  };
}

function resolveGenerativeUiBundle(
  snapshot: PromptInjectionsSnapshot,
  {
    freshSession = false,
    turnIndex = 0,
    visualCueText = '',
    targetedUiHint = '',
  }: {
    freshSession?: boolean;
    turnIndex?: number;
    visualCueText?: string;
    targetedUiHint?: string;
  } = {},
): {
  enabled: boolean;
  custom: boolean;
  capabilitiesNote: string;
  adaptiveSteeringNote: string;
  targetedUiHint: string;
} {
  const item = snapshot.items.generativeUi;
  if (snapshot.pureAgentDefaults || !item.enabled) {
    return { enabled: false, custom: false, capabilitiesNote: '', adaptiveSteeringNote: '', targetedUiHint: '' };
  }
  const customText = item.text && item.text !== item.defaultText ? item.text : '';
  if (customText) {
    return {
      enabled: true,
      custom: true,
      capabilitiesNote: customText,
      adaptiveSteeringNote: '',
      targetedUiHint: '',
    };
  }
  const capabilitiesNote = freshSession ? (snapshot.capabilitiesDefault || '') : '';
  const cleanTargeted = cleanInjectionText(targetedUiHint);
  let adaptiveSteeringNote = '';
  if (!cleanTargeted && visualCueText) {
    const shapes = visualShapesHint({ freshSession, turnIndex });
    adaptiveSteeringNote = [visualCueText, shapes].filter(Boolean).join('\n');
  }
  return {
    enabled: true,
    custom: false,
    capabilitiesNote,
    adaptiveSteeringNote,
    targetedUiHint: cleanTargeted,
  };
}

function buildExactPromptPreview(snapshot: Omit<PromptInjectionsSnapshot, 'preview'>): PromptInjectionsPreview {
  const full = snapshot as PromptInjectionsSnapshot;
  const sys = resolveSystemPromptBundle(full);
  const rx = resolveReactionsBundle(full);
  const freshGen = resolveGenerativeUiBundle(full, {
    freshSession: true,
    turnIndex: 0,
    visualCueText: snapshot.visualCueDefault,
  });
  const resumedGen = resolveGenerativeUiBundle(full, {
    freshSession: false,
    turnIndex: 1,
    visualCueText: snapshot.visualCueDefault,
  });

  const freshPrefix = [freshGen.capabilitiesNote, freshGen.adaptiveSteeringNote].filter(Boolean).join('\n\n');
  const resumedPrefix = [resumedGen.capabilitiesNote, resumedGen.adaptiveSteeringNote].filter(Boolean).join('\n\n');

  const compose = (prefix: string) => [prefix, '[Your message]', sys.combined].filter(Boolean).join('\n\n');
  const fresh = compose(freshPrefix);
  const resumed = compose(resumedPrefix);

  const injectedFresh = [freshPrefix, sys.combined].filter(Boolean).join('\n\n');
  const injectedResumed = [resumedPrefix, sys.combined].filter(Boolean).join('\n\n');

  const allItems = Object.values(snapshot.items);
  const activeCount = snapshot.pureAgentDefaults ? 0 : allItems.filter((item) => item.enabled).length;
  const freshTokens = approxTokens(injectedFresh);
  const resumedTokens = approxTokens(injectedResumed);
  const mcpBudget = snapshot.mcpBudget || measureMcpTokenBudget();
  const mcpTokens = snapshot.pureAgentDefaults
    ? 0
    : mcpBudget.coreTokens + (rx.enabled ? mcpBudget.reactTokens : 0);

  return {
    fresh,
    resumed,
    freshChars: injectedFresh.length,
    resumedChars: injectedResumed.length,
    freshTokens,
    resumedTokens,
    mcpTokens,
    freshTotalTokens: freshTokens + mcpTokens,
    resumedTotalTokens: resumedTokens + mcpTokens,
    mcpToolsAttached: !snapshot.pureAgentDefaults,
    reactionsEnabled: rx.enabled,
    activeCount,
    totalCount: allItems.length,
  };
}

function readPromptInjectionsSnapshot({
  get,
  skillPath = '',
  modules = [],
  defaultSettingsHint = '',
  defaultPreviewHint = '',
}: {
  get: <T>(key: string, fallback: T) => T;
  skillPath?: string;
  /** `Modules.list()`: what agents hear about optional modules. */
  modules?: object[];
  defaultSettingsHint?: string;
  defaultPreviewHint?: string;
}): PromptInjectionsSnapshot {
  const pureAgentDefaults = get<boolean>('pureAgentDefaults', false) === true;
  const overrides = normalizePromptInjectionsOverrides(get<unknown>('promptInjections', {}));
  const systemPromptEnabled = get<boolean>('systemPromptEnabled', true) !== false;
  const systemPromptText = cleanPrompt(get<string>('systemPrompt', ''));
  const capabilitiesHintEnabled = get<boolean>('capabilitiesHint', true) !== false;
  const promptReactionsEnabled = get<boolean>('promptReactions', true) !== false;

  const capabilitiesDefault = skillPath ? capabilitiesHint(skillPath, modules) : '';
  const visualCueDefault = DEFAULT_VISUAL_REPLY_CUE;
  const visualShapesDefault = visualShapesHint({ freshSession: true, turnIndex: 0 });
  const generativeUiDefault = buildDefaultGenerativeUiText(skillPath, modules);

  const base: Omit<PromptInjectionsSnapshot, 'preview'> = {
    pureAgentDefaults,
    capabilitiesDefault,
    visualCueDefault,
    visualShapesDefault,
    mcpBudget: measureMcpTokenBudget(),
    items: {
      systemPrompt: {
        id: 'systemPrompt',
        enabled: systemPromptEnabled,
        text: systemPromptText === DEFAULT_SYSTEM_PROMPT ? '' : systemPromptText,
        defaultText: DEFAULT_SYSTEM_PROMPT,
      },
      generativeUi: {
        id: 'generativeUi',
        enabled: capabilitiesHintEnabled,
        text: overrides.generativeUiText === generativeUiDefault ? '' : overrides.generativeUiText,
        defaultText: generativeUiDefault,
      },
      settingsHint: {
        id: 'settingsHint',
        enabled: overrides.settingsHintEnabled,
        text: overrides.settingsHintText === defaultSettingsHint ? '' : overrides.settingsHintText,
        defaultText: defaultSettingsHint,
      },
      previewHint: {
        id: 'previewHint',
        enabled: overrides.previewHintEnabled,
        text: overrides.previewHintText === defaultPreviewHint ? '' : overrides.previewHintText,
        defaultText: defaultPreviewHint,
      },
      reactions: {
        id: 'reactions',
        enabled: promptReactionsEnabled,
        text: overrides.reactionsContextText === DEFAULT_REACTION_GUIDANCE ? '' : overrides.reactionsContextText,
        defaultText: DEFAULT_REACTION_GUIDANCE,
      },
    },
  };

  return {
    ...base,
    preview: buildExactPromptPreview(base),
  };
}

module.exports = {
  MAX_INJECTION_TEXT,
  DEFAULT_VISUAL_REPLY_CUE,
  DEFAULT_REACTION_GUIDANCE,
  cleanInjectionText,
  normalizePromptInjectionsOverrides,
  buildDefaultGenerativeUiText,
  countTokensExact,
  measureTurnClankerOverhead,
  resolveSystemPromptBundle,
  resolveGenerativeUiBundle,
  resolveReactionsBundle,
  buildExactPromptPreview,
  readPromptInjectionsSnapshot,
};
