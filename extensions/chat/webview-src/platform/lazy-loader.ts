// On-demand script loader for heavy media/viewer modules (UI-01 Phase 3).
// Defers parsing ~722 KB of CAD/Office/GitHub scripts until a preview actually opens,
// while preserving strict CSP compliance (same-origin webview URI + inherited script nonce).

export interface LazyAssetMap {
  cadParsers?: string;
  cadViewer?: string;
  officeParsers?: string;
  githubView?: string;
}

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
  loadScriptOnce: (key: keyof LazyAssetMap, explicitUrl?: string) => Promise<void>;
  ensureCadViewer: () => Promise<Record<string, unknown> | null>;
  ensureOfficeParsers: () => Promise<Record<string, unknown> | null>;
  ensureGithubView: () => Promise<Record<string, unknown> | null>;
  isLoaded: (key: keyof LazyAssetMap) => boolean;
}

const inflight = new Map<string, Promise<void>>();
const loaded = new Set<string>();

function activeScriptNonce(): string {
  const existing = document.querySelector<HTMLScriptElement>('script[nonce]');
  return existing?.nonce || existing?.getAttribute('nonce') || '';
}

export function loadScriptOnce(key: keyof LazyAssetMap, explicitUrl?: string): Promise<void> {
  if (loaded.has(key)) return Promise.resolve();
  const pending = inflight.get(key);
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
      loaded.add(key);
      inflight.delete(key);
      resolve();
    };
    script.onerror = () => {
      inflight.delete(key);
      script.remove();
      reject(new Error(`Failed to load lazy asset "${key}".`));
    };
    document.head.append(script);
  });

  inflight.set(key, promise);
  return promise;
}

export async function ensureCadViewer(): Promise<Record<string, unknown> | null> {
  if (window.cadViewer && typeof window.cadViewer.createViewport === 'function') {
    loaded.add('cadParsers');
    loaded.add('cadViewer');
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
    loaded.add('officeParsers');
    return window.officeParsers;
  }
  if (window.CLANKER_LAZY_ASSETS?.officeParsers) {
    await loadScriptOnce('officeParsers');
  }
  return window.officeParsers || null;
}

export async function ensureGithubView(): Promise<Record<string, unknown> | null> {
  if (window.ClankerGithubView) {
    loaded.add('githubView');
    return window.ClankerGithubView;
  }
  if (window.CLANKER_LAZY_ASSETS?.githubView) {
    await loadScriptOnce('githubView');
  }
  return window.ClankerGithubView || null;
}

export function isLoaded(key: keyof LazyAssetMap): boolean {
  if (loaded.has(key)) return true;
  if (key === 'cadParsers') return Boolean(window.cadParsers);
  if (key === 'cadViewer') return Boolean(window.cadViewer);
  if (key === 'officeParsers') return Boolean(window.officeParsers);
  if (key === 'githubView') return Boolean(window.ClankerGithubView);
  return false;
}

export const lazyLoader: LazyLoaderApi = {
  loadScriptOnce,
  ensureCadViewer,
  ensureOfficeParsers,
  ensureGithubView,
  isLoaded,
};
