'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { DEFAULT_SYSTEM_PROMPT, cleanPrompt, resolveSystemPrompt } = require('../webview-src/scripts/model-prompts.ts') as {
  DEFAULT_SYSTEM_PROMPT: string;
  cleanPrompt: (text: unknown) => string;
  resolveSystemPrompt: (cfg?: { enabled?: boolean; text?: string }) => string;
};
const { capabilitiesHint, visualShapesHint } = require('./capabilities-hint.ts') as {
  capabilitiesHint: (skillPath: string) => string;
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

interface PromptInjectionsSnapshot {
  pureAgentDefaults: boolean;
  items: Record<InjectionId, PromptInjectionItemSnapshot>;
  visualCueDefault: string;
  visualShapesDefault: string;
  capabilitiesDefault: string;
  preview: PromptInjectionsPreview;
}

interface PromptInjectionsPreview {
  fresh: string;
  resumed: string;
  freshChars: number;
  resumedChars: number;
  freshTokens: number;
  resumedTokens: number;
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

function buildDefaultGenerativeUiText(skillPath: string): string {
  const cap = skillPath ? capabilitiesHint(skillPath) : '';
  return [cap, DEFAULT_VISUAL_REPLY_CUE].filter(Boolean).join('\n\n');
}

function approxTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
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

  return {
    fresh,
    resumed,
    freshChars: injectedFresh.length,
    resumedChars: injectedResumed.length,
    freshTokens: approxTokens(injectedFresh),
    resumedTokens: approxTokens(injectedResumed),
    mcpToolsAttached: rx.enabled,
    reactionsEnabled: rx.enabled,
    activeCount,
    totalCount: allItems.length,
  };
}

function readPromptInjectionsSnapshot({
  get,
  skillPath = '',
  defaultSettingsHint = '',
  defaultPreviewHint = '',
}: {
  get: <T>(key: string, fallback: T) => T;
  skillPath?: string;
  defaultSettingsHint?: string;
  defaultPreviewHint?: string;
}): PromptInjectionsSnapshot {
  const pureAgentDefaults = get<boolean>('pureAgentDefaults', false) === true;
  const overrides = normalizePromptInjectionsOverrides(get<unknown>('promptInjections', {}));
  const systemPromptEnabled = get<boolean>('systemPromptEnabled', true) !== false;
  const systemPromptText = cleanPrompt(get<string>('systemPrompt', ''));
  const capabilitiesHintEnabled = get<boolean>('capabilitiesHint', true) !== false;
  const promptReactionsEnabled = get<boolean>('promptReactions', true) !== false;

  const capabilitiesDefault = skillPath ? capabilitiesHint(skillPath) : '';
  const visualCueDefault = DEFAULT_VISUAL_REPLY_CUE;
  const visualShapesDefault = visualShapesHint({ freshSession: true, turnIndex: 0 });
  const generativeUiDefault = buildDefaultGenerativeUiText(skillPath);

  const base: Omit<PromptInjectionsSnapshot, 'preview'> = {
    pureAgentDefaults,
    capabilitiesDefault,
    visualCueDefault,
    visualShapesDefault,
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
  resolveSystemPromptBundle,
  resolveGenerativeUiBundle,
  resolveReactionsBundle,
  buildExactPromptPreview,
  readPromptInjectionsSnapshot,
};
