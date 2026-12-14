// On-demand script loader for heavy media/viewer modules (UI-01 Phase 3).
// Defers parsing ~722 KB of CAD/Office/GitHub scripts until a preview actually opens,
// while preserving strict CSP compliance (same-origin webview URI + inherited script nonce).

export interface LazyAssetMap {
  cadParsers?: string;
  cadViewer?: string;
  officeParsers?: string;
  githubView?: string;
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
  }
}

export interface LazyLoaderApi {
  loadScriptOnce: (key: LazyAssetKey, explicitUrl?: string) => Promise<void>;
  loadStylesheetOnce: (key: LazyAssetKey, explicitUrl?: string) => Promise<void>;
  loadAssetGroup: (scripts?: LazyAssetSpec[], styles?: LazyAssetSpec[]) => Promise<void>;
  ensureCadViewer: () => Promise<Record<string, unknown> | null>;
  ensureOfficeParsers: () => Promise<Record<string, unknown> | null>;
  ensureGithubView: () => Promise<Record<string, unknown> | null>;
  isLoaded: (key: LazyAssetKey) => boolean;
}

const inflightScripts = new Map<string, Promise<void>>();
const loadedScripts = new Set<string>();
const inflightStyles = new Map<string, Promise<void>>();
const loadedStyles = new Set<string>();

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
    document.head.append(link);
  });

  inflightStyles.set(key, promise);
  return promise;
}

export async function loadAssetGroup(
  scripts: LazyAssetSpec[] = [],
  styles: LazyAssetSpec[] = [],
): Promise<void> {
  const stylePromises = styles.map((spec) => {
    const { key, url } = resolveAssetSpec(spec);
    return loadStylesheetOnce(key, url);
  });
  const scriptRunner = (async () => {
    for (const spec of scripts) {
      const { key, url } = resolveAssetSpec(spec);
      await loadScriptOnce(key, url);
    }
  })();
  await Promise.all([...stylePromises, scriptRunner]);
}

export async function ensureCadViewer(): Promise<Record<string, unknown> | null> {
  if (window.cadViewer && typeof window.cadViewer.createViewport === 'function') {
    loadedScripts.add('cadParsers');
    loadedScripts.add('cadViewer');
    return window.cadViewer;
  }
  if (!window.cadParsers && window.CLANKER_LAZY_ASSETS?.cadParsers) {
    await loadScriptOnce('cadParsers');
  }
  if (!window.cadViewer && window.CLANKER_LAZY_ASSETS?.cadViewer) {
    await loadScriptOnce('cadViewer');
  }
  return window.cadViewer || null;
}

export async function ensureOfficeParsers(): Promise<Record<string, unknown> | null> {
  if (window.officeParsers) {
    loadedScripts.add('officeParsers');
    return window.officeParsers;
  }
  if (window.CLANKER_LAZY_ASSETS?.officeParsers) {
    await loadScriptOnce('officeParsers');
  }
  return window.officeParsers || null;
}

export async function ensureGithubView(): Promise<Record<string, unknown> | null> {
  if (window.ClankerGithubView) {
    loadedScripts.add('githubView');
    return window.ClankerGithubView;
  }
  if (window.CLANKER_LAZY_ASSETS?.githubView) {
    await loadScriptOnce('githubView');
  }
  return window.ClankerGithubView || null;
}

export function isLoaded(key: LazyAssetKey): boolean {
  if (loadedScripts.has(key) || loadedStyles.has(key)) return true;
  if (key === 'cadParsers') return Boolean(window.cadParsers);
  if (key === 'cadViewer') return Boolean(window.cadViewer);
  if (key === 'officeParsers') return Boolean(window.officeParsers);
  if (key === 'githubView') return Boolean(window.ClankerGithubView);
  return false;
}

export const lazyLoader: LazyLoaderApi = {
  loadScriptOnce,
  loadStylesheetOnce,
  loadAssetGroup,
  ensureCadViewer,
  ensureOfficeParsers,
  ensureGithubView,
  isLoaded,
};
