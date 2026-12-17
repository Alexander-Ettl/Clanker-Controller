// On-demand script loader for heavy media/viewer modules (UI-01 Phase 3).
// Defers parsing ~722 KB of CAD/Office/GitHub scripts until a preview actually opens,
// while preserving strict CSP compliance (same-origin webview URI + inherited script nonce).

export interface LazyAssetMap {
  cadParsers?: string;
  cadViewer?: string;
  officeParsers?: string;
  githubView?: string;
  githubViewCss?: string;
  settings?: string;
  settingsCss?: string;
  apiValue?: string;
  modelPrompts?: string;
  voiceHotkey?: string;
  katex?: string;
  katexCss?: string;
  feedback?: string;
  feedbackCss?: string;
  gitTree?: string;
  gitTreeCss?: string;
  investigations?: string;
  investigationsCss?: string;
  scheduleTimer?: string;
  scheduleTimerCss?: string;
  logViewer?: string;
  chatFind?: string;
  uiBlocks?: string;
  uiBlocksCss?: string;
  routine?: string;
  routineCss?: string;
  attachmentDocs?: string;
  attachmentDocsCss?: string;
  attachmentMarkup?: string;
  attachmentPreview?: string;
  inlineMedia?: string;
  [key: string]: string | undefined;
}

export type LazyAssetKey = string;

export interface LazyAssetEntry {
  key: LazyAssetKey;
  url?: string;
}

export type LazyAssetSpec = LazyAssetKey | LazyAssetEntry;

declare global {
  interface Window {
    CLANKER_LAZY_ASSETS?: LazyAssetMap;
    clankerLazy?: LazyLoaderApi;
    cadParsers?: Record<string, unknown>;
    cadViewer?: Record<string, unknown>;
    officeParsers?: Record<string, unknown>;
    ClankerGithubView?: Record<string, unknown>;
    initChatSettings?: (...args: unknown[]) => Record<string, unknown>;
    initCliSetup?: (...args: unknown[]) => Record<string, unknown>;
    katex?: Record<string, unknown>;
    initFeedback?: (...args: unknown[]) => Record<string, unknown>;
    initGitTree?: (...args: unknown[]) => Record<string, unknown>;
    initInvestigations?: (...args: unknown[]) => Record<string, unknown>;
    initScheduleTimer?: (...args: unknown[]) => Record<string, unknown>;
    initLogViewer?: (...args: unknown[]) => Record<string, unknown>;
    createChatFind?: (...args: unknown[]) => Record<string, unknown>;
    ClankerUiBlocks?: Record<string, unknown>;
    createRoutineUI?: (...args: unknown[]) => Record<string, unknown>;
    attachmentPdf?: Record<string, unknown>;
    attachmentDocs?: Record<string, unknown>;
    attachmentMarkup?: Record<string, unknown>;
    inlineMedia?: Record<string, unknown>;
  }
}

export interface LazyLoaderApi {
  loadScriptOnce: (key: LazyAssetKey, explicitUrl?: string) => Promise<void>;
  loadStylesheetOnce: (key: LazyAssetKey, explicitUrl?: string) => Promise<void>;
  loadAssetGroup: (scripts?: LazyAssetSpec[], styles?: LazyAssetSpec[], opts?: { parallel?: boolean }) => Promise<void>;
  ensureCadViewer: () => Promise<Record<string, unknown> | null>;
  ensureOfficeParsers: () => Promise<Record<string, unknown> | null>;
  ensureGithubView: () => Promise<Record<string, unknown> | null>;
  ensureSettings: () => Promise<unknown>;
  ensureKatex: () => Promise<Record<string, unknown> | null>;
  ensureFeedback: () => Promise<unknown>;
  ensureGitTree: () => Promise<unknown>;
  ensureInvestigations: () => Promise<unknown>;
  ensureScheduleTimer: () => Promise<unknown>;
  ensureLogViewer: () => Promise<unknown>;
  ensureChatFind: () => Promise<unknown>;
  ensureUiBlocks: () => Promise<Record<string, unknown> | null>;
  ensureRoutineCard: () => Promise<unknown>;
  ensureRichMedia: () => Promise<Record<string, unknown> | null>;
  preloadSettings: () => void;
  isLoaded: (key: LazyAssetKey) => boolean;
}

const inflightScripts = new Map<string, Promise<void>>();
const loadedScripts = new Set<string>();
const inflightStyles = new Map<string, Promise<void>>();
const loadedStyles = new Set<string>();
const preloadedKeys = new Set<string>();

function preloadAsset(key: LazyAssetKey, as: 'script' | 'style'): void {
  if (preloadedKeys.has(key) || loadedScripts.has(key) || loadedStyles.has(key)) return;
  const url = window.CLANKER_LAZY_ASSETS?.[key];
  if (!url) return;
  preloadedKeys.add(key);
  const link = document.createElement('link');
  link.rel = 'preload';
  link.as = as;
  link.href = url;
  document.head.append(link);
}

export function preloadSettings(): void {
  preloadAsset('chatFind', 'script');
  if (window.initChatSettings) return;
  preloadAsset('settingsCss', 'style');
  for (const key of ['apiValue', 'modelPrompts', 'voiceHotkey', 'settings']) preloadAsset(key, 'script');
}

function activeScriptNonce(): string {
  const existing = document.querySelector<HTMLScriptElement>('script[nonce]');
  return existing?.nonce || existing?.getAttribute('nonce') || '';
}

function resolveAssetSpec(spec: LazyAssetSpec): { key: string; url?: string } {
  return typeof spec === 'string' ? { key: spec } : { key: spec.key, url: spec.url };
}

export function loadScriptOnce(key: LazyAssetKey, explicitUrl?: string): Promise<void> {
  if (loadedScripts.has(key)) return Promise.resolve();
  const pending = inflightScripts.get(key);
  if (pending) return pending;

  const url = explicitUrl || window.CLANKER_LAZY_ASSETS?.[key];
  if (!url) {
    return Promise.reject(new Error(`Lazy asset "${key}" URL is not registered.`));
  }

  const promise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.async = true;
    const nonce = activeScriptNonce();
    if (nonce) script.nonce = nonce;
    script.src = url;
    script.onload = () => {
      loadedScripts.add(key);
      inflightScripts.delete(key);
      resolve();
    };
    script.onerror = () => {
      inflightScripts.delete(key);
      script.remove();
      reject(new Error(`Failed to load lazy asset "${key}".`));
    };
    document.head.append(script);
  });

  inflightScripts.set(key, promise);
  return promise;
}

export function loadStylesheetOnce(key: LazyAssetKey, explicitUrl?: string): Promise<void> {
  if (loadedStyles.has(key)) return Promise.resolve();
  const pending = inflightStyles.get(key);
  if (pending) return pending;

  const url = explicitUrl || window.CLANKER_LAZY_ASSETS?.[key];
  if (!url) {
    return Promise.reject(new Error(`Lazy stylesheet "${key}" URL is not registered.`));
  }

  const existing = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].find(
    (link) => link.getAttribute('href') === url || link.href === url || link.dataset.lazyKey === key,
  );
  if (existing) {
    loadedStyles.add(key);
    return Promise.resolve();
  }

  const promise = new Promise<void>((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.dataset.lazyKey = key;
    link.href = url;
    link.onload = () => {
      loadedStyles.add(key);
      inflightStyles.delete(key);
      resolve();
    };
    link.onerror = () => {
      inflightStyles.delete(key);
      link.remove();
      reject(new Error(`Failed to load lazy stylesheet "${key}".`));
    };
    const glassLink = document.querySelector<HTMLLinkElement>(
      'link[rel="stylesheet"][data-clanker-glass], link[rel="stylesheet"][href*="glass-ui.css"]',
    );
    if (glassLink) glassLink.before(link);
    else document.head.append(link);
  });

  inflightStyles.set(key, promise);
  return promise;
}

export async function loadAssetGroup(
  scripts: LazyAssetSpec[] = [],
  styles: LazyAssetSpec[] = [],
  opts: { parallel?: boolean } = {},
): Promise<void> {
  const stylePromises = styles.map((spec) => {
    const { key, url } = resolveAssetSpec(spec);
    return loadStylesheetOnce(key, url);
  });
  if (opts.parallel) {
    const scriptPromises = scripts.map((spec) => {
      const { key, url } = resolveAssetSpec(spec);
      return loadScriptOnce(key, url);
    });
    await Promise.all([...stylePromises, ...scriptPromises]);
    return;
  }
  const scriptRunner = (async () => {
    for (const spec of scripts) {
      const { key, url } = resolveAssetSpec(spec);
      await loadScriptOnce(key, url);
    }
  })();
  await Promise.all([...stylePromises, scriptRunner]);
}

async function ensureBundle<T>(
  getGlobal: () => T | undefined,
  scripts: LazyAssetKey[],
  styles: LazyAssetKey[] = [],
  { awaitStyles = true }: { awaitStyles?: boolean } = {},
): Promise<T | null> {
  const assets = window.CLANKER_LAZY_ASSETS;
  const needStyles = styles.filter((k) => assets?.[k] && !loadedStyles.has(k));
  const existing = getGlobal();
  if (existing && !needStyles.length) {
    for (const k of scripts) loadedScripts.add(k);
    return existing;
  }
  const needScripts = existing ? [] : scripts.filter((k) => assets?.[k] && !loadedScripts.has(k));
  if (!awaitStyles && needStyles.length) {
    for (const k of needStyles) void loadStylesheetOnce(k).catch(() => {});
    if (needScripts.length) await loadAssetGroup(needScripts, [], { parallel: true });
  } else if (needScripts.length || needStyles.length) {
    await loadAssetGroup(needScripts, needStyles, { parallel: true });
  }
  return getGlobal() || null;
}

export async function ensureCadViewer(): Promise<Record<string, unknown> | null> {
  // The viewport rules (.cad-stage grid, canvas, HUD) live in attachment-docs.css. Live CAD cards
  // can mount before any other rich preview has loaded it, so load it alongside the scripts.
  const css = window.CLANKER_LAZY_ASSETS?.attachmentDocsCss
    ? loadStylesheetOnce('attachmentDocsCss').catch(() => {})
    : Promise.resolve();
  if (window.cadViewer && typeof window.cadViewer.createViewport === 'function') {
    loadedScripts.add('cadParsers');
    loadedScripts.add('cadViewer');
    await css;
    return window.cadViewer;
  }
  if (!window.cadParsers && window.CLANKER_LAZY_ASSETS?.cadParsers) {
    await loadScriptOnce('cadParsers');
  }
  if (!window.cadViewer && window.CLANKER_LAZY_ASSETS?.cadViewer) {
    await loadScriptOnce('cadViewer');
  }
  await css;
  return window.cadViewer || null;
}

export const ensureOfficeParsers = () => ensureBundle(() => window.officeParsers, ['officeParsers']);
export const ensureGithubView = () => ensureBundle(() => window.ClankerGithubView, ['githubView'], ['githubViewCss']);
export const ensureSettings = () => ensureBundle(() => window.initChatSettings, ['apiValue', 'modelPrompts', 'voiceHotkey', 'settings'], ['settingsCss'], { awaitStyles: false });
export const ensureKatex = () => ensureBundle(() => window.katex, ['katex'], ['katexCss']);
export const ensureFeedback = () => ensureBundle(() => window.initFeedback, ['feedback'], ['settingsCss', 'feedbackCss']);
export const ensureGitTree = () => ensureBundle(() => window.initGitTree, ['gitTree'], ['gitTreeCss']);
export const ensureInvestigations = () => ensureBundle(() => window.initInvestigations, ['investigations'], ['settingsCss', 'investigationsCss']);
export const ensureScheduleTimer = () => ensureBundle(() => window.initScheduleTimer, ['scheduleTimer'], ['scheduleTimerCss']);
export const ensureLogViewer = () => ensureBundle(() => window.initLogViewer, ['logViewer'], ['settingsCss']);
export const ensureChatFind = () => ensureBundle(() => window.createChatFind, ['chatFind']);
export const ensureUiBlocks = () => ensureBundle(() => window.ClankerUiBlocks, ['uiBlocks'], ['uiBlocksCss']);
export const ensureRoutineCard = () => ensureBundle(() => window.createRoutineUI, ['routine'], ['routineCss']);
export const ensureRichMedia = () => ensureBundle(
  () => (window.inlineMedia && window.attachmentDocs && window.attachmentMarkup && window.attachmentPdf ? window.inlineMedia : undefined),
  ['attachmentPreview', 'attachmentDocs', 'attachmentMarkup', 'inlineMedia'],
  ['attachmentDocsCss'],
);

const GLOBAL_CHECKS: Record<string, () => unknown> = {
  cadParsers: () => window.cadParsers,
  cadViewer: () => window.cadViewer,
  officeParsers: () => window.officeParsers,
  githubView: () => window.ClankerGithubView,
  settings: () => window.initChatSettings,
  katex: () => window.katex,
  feedback: () => window.initFeedback,
  gitTree: () => window.initGitTree,
  investigations: () => window.initInvestigations,
  scheduleTimer: () => window.initScheduleTimer,
  logViewer: () => window.initLogViewer,
  chatFind: () => window.createChatFind,
  uiBlocks: () => window.ClankerUiBlocks,
  routine: () => window.createRoutineUI,
  attachmentPreview: () => window.attachmentPdf,
  attachmentDocs: () => window.attachmentDocs,
  attachmentMarkup: () => window.attachmentMarkup,
  inlineMedia: () => window.inlineMedia,
};

export function isLoaded(key: LazyAssetKey): boolean {
  if (loadedScripts.has(key) || loadedStyles.has(key)) return true;
  return Boolean(GLOBAL_CHECKS[key]?.());
}

export const lazyLoader: LazyLoaderApi = {
  loadScriptOnce,
  loadStylesheetOnce,
  loadAssetGroup,
  ensureCadViewer,
  ensureOfficeParsers,
  ensureGithubView,
  ensureSettings,
  ensureKatex,
  ensureFeedback,
  ensureGitTree,
  ensureInvestigations,
  ensureScheduleTimer,
  ensureLogViewer,
  ensureChatFind,
  ensureUiBlocks,
  ensureRoutineCard,
  ensureRichMedia,
  preloadSettings,
  isLoaded,
};

if (typeof document !== 'undefined') {
  const schedulePreload = () => {
    setTimeout(() => {
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => preloadSettings(), { timeout: 2000 });
      } else {
        preloadSettings();
      }
    }, 600);
  };
  if (document.documentElement?.hasAttribute('data-ui-loading')) {
    document.addEventListener('clanker-ui-ready', schedulePreload, { once: true });
  } else {
    schedulePreload();
  }
}
