'use strict';

// Multi-slot Stage Manager for Clanker Controller's center VS Code editor canvas.
// Keeps the narrow portrait sidebar rail 100% self-sufficient (iPhone-ready) while letting users
// and guarded agents project big-screen interactive 3D/2D CAD models, multi-port loopback web
// previews, and a native GitHub PR/Issue/Release viewer with select-to-quote onto the center canvas.

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

interface LivePreviewModule {
  isLoopbackHttpUrl: (url: unknown) => url is string;
  redactPreviewUrl: (url: string) => string;
  renderLivePreviewHtml: (opts: { url: string; displayUrl: string; title: string; kind: string }) => string;
}

interface GithubRefsModule {
  fetchGithubImageDataUrl: (url: string, opts?: { cwd?: string }) => Promise<string>;
}

interface PathsModule {
  extensionRoot: () => string;
}

const { isLoopbackHttpUrl, redactPreviewUrl, renderLivePreviewHtml } = require('./live-preview.ts') as LivePreviewModule;
const { fetchGithubImageDataUrl } = require('./github-refs.ts') as GithubRefsModule;
const { extensionRoot } = require('./paths.ts') as PathsModule;
type FastOcctManifest = { jsSha256: string; wasmSha256: string };
const { readFastOcctManifest } = require('./cad-fast-occt.ts') as {
  readFastOcctManifest: (extRoot: string) => FastOcctManifest | null;
};
// Webview scripts live in media/ only in a packaged VSIX; a dev/linked checkout builds them to ~/dev/clanker-build.
const { resolveMediaScriptPath, externalWebviewOutDir } = require('./webview-assets.ts') as {
  resolveMediaScriptPath: (name: string) => { file: string; packaged: boolean } | null;
  externalWebviewOutDir: () => string;
};
function devScriptRoot(): string | null {
  const dir = externalWebviewOutDir();
  return fs.existsSync(dir) ? dir : null;
}

interface GithubViewAssets {
  css: string;
  js: string;
}

interface CadStageModel {
  uri?: string;
  name?: string;
  filePath?: string;
  ext?: string;
  size?: number;
  sourceHint?: string;
}

interface InstalledSlicerInfo {
  id: string;
  label: string;
  icon?: string;
}

interface RenderCadStageHtmlOptions {
  cspSource?: string;
  styleUri?: string;
  attachmentDocsCssUri?: string;
  cadParsersUri?: string;
  cadAnalysisUri?: string;
  cadLookdevUri?: string;
  cadPanelsUri?: string;
  cadViewerUri?: string;
  occtJsUri?: string;
  occtWasmUri?: string;
  /** media/ root (trailing slash) the viewer resolves vendor/occt and meshoptimizer against. */
  mediaRootUri?: string;
  fastOcct?: FastOcctManifest | null;
  model?: CadStageModel;
  upAxis?: string;
  autoOrient?: boolean;
  programOrientations?: Record<string, unknown>;
  slicers?: InstalledSlicerInfo[];
  revision?: number;
}

interface GithubItemLike {
  kind?: string;
  number?: number;
  title?: string;
  author?: string;
  url?: string;
  additions?: number;
  deletions?: number;
  commentsCount?: number;
  [key: string]: unknown;
}

interface GithubReleaseLike {
  tagName?: string;
  name?: string;
  publishedAt?: string;
  url?: string;
  [key: string]: unknown;
}

interface RenderGithubStageHtmlOptions {
  cspSource?: string;
  githubViewCssUri?: string;
  githubViewJsUri?: string;
  repoName?: string;
  items?: GithubItemLike[];
  releases?: GithubReleaseLike[];
  selectedDetail?: GithubItemLike | GithubReleaseLike | null;
  activeTab?: string;
}

interface VscodeUriLike {
  toString(): string;
}

interface VscodeWebviewLike {
  html: string;
  cspSource?: string;
  asWebviewUri?: (uri: VscodeUriLike) => VscodeUriLike;
  postMessage: (message: unknown) => unknown;
  onDidReceiveMessage: (listener: (msg: Record<string, unknown>) => unknown) => unknown;
}

interface VscodeWebviewPanelLike {
  title: string;
  viewColumn?: number;
  webview: VscodeWebviewLike;
  reveal: (viewColumn?: number, preserveFocus?: boolean) => void;
  dispose: () => void;
  onDidDispose: (listener: () => void) => unknown;
}

interface VscodeApiLike {
  ViewColumn?: { One?: number };
  Uri?: {
    parse: (value: string) => VscodeUriLike;
    joinPath?: (base: VscodeUriLike, ...pathSegments: string[]) => VscodeUriLike;
    file?: (filePath: string) => VscodeUriLike;
  };
  env?: {
    openExternal?: (uri: VscodeUriLike) => unknown;
  };
  window?: {
    createWebviewPanel?: (
      viewType: string,
      title: string,
      showOptions: { viewColumn: number; preserveFocus: boolean },
      options: Record<string, unknown>,
    ) => VscodeWebviewPanelLike;
  };
}

interface ResolvedCadFile {
  uri?: string;
  servePath?: string;
  serveMime?: string;
  name?: string;
  path?: string;
  convertedFormat?: string;
  ext?: string;
  size?: number;
}

interface CadSettings {
  upAxis?: string;
  autoOrient?: boolean;
  programOrientations?: Record<string, unknown>;
  slicers?: InstalledSlicerInfo[];
}

interface GithubRefsServiceLike {
  query: (repoRoot: string, query: string) => Promise<{ items?: GithubItemLike[] }>;
  listReleases?: (repoRoot: string) => Promise<GithubReleaseLike[]>;
  inspect: (repoRoot: string, target: { kind?: string; number?: number; url?: string }) => Promise<GithubItemLike | null>;
  refresh: (repoRoot: string) => Promise<unknown>;
}

interface VendorAssetCacheLike {
  cacheRootDir?: string;
  handleWebviewMessage?: (msg: Record<string, unknown>, ctx: { webview: VscodeWebviewLike; vscodeApi: VscodeApiLike }) => boolean;
}

interface CadSceneCacheLike {
  dir?: string;
  handleWebviewMessage?: (msg: Record<string, unknown>, ctx: { webview: VscodeWebviewLike; vscodeApi: VscodeApiLike }) => boolean;
}

interface StageManagerOptions {
  maxSlots?: number;
  extensionUri?: VscodeUriLike;
  vendorAssetCache?: VendorAssetCacheLike;
  cadSceneCache?: CadSceneCacheLike;
  resolveCadFile?: (filePath: string) => Promise<ResolvedCadFile | null>;
  getCadSettings?: () => CadSettings | null | undefined;
  getGithubRefs?: () => GithubRefsServiceLike | null | undefined;
  onOpenFile?: (filePath: string) => void;
  onOpenSlicer?: (payload: { path: string; slicer: string }) => Promise<{ id?: string; message?: string }>;
  onAttachCadView?: (payload: { chatId: string; path: string; name: string; snap: unknown }) => void;
  onQuoteToChat?: (payload: {
    chatId: string;
    text: string;
    sourceLabel: string;
    filePath?: string;
    sourceUrl?: string;
    kind: string;
    number?: number | null;
    focusComposer?: boolean;
  }) => void;
}

type StageSlotKind = 'web' | 'cad' | 'github';

interface StageSlotRecord {
  slot: string;
  kind: StageSlotKind;
  title: string;
  target: string;
  port: number;
  chatId: string;
  owner: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  panel: VscodeWebviewPanelLike;
  repoName?: string;
  repoRoot?: string;
}

interface StageSlotSummary {
  slot: string;
  kind: StageSlotKind;
  title: string;
  target: string;
  chatId: string;
  owner: string;
  revision: number;
  updatedAt: number;
}

interface OpenWebOptions {
  url?: string;
  title?: string;
  displayUrl?: string;
  kind?: string;
  slot?: string;
  preserveFocus?: boolean;
  viewColumn?: number;
  chatId?: string;
  owner?: string;
}

interface OpenCadOptions {
  filePath?: string;
  uri?: string;
  name?: string;
  ext?: string;
  size?: number;
  sourceHint?: string;
  slot?: string;
  preserveFocus?: boolean;
  viewColumn?: number;
  chatId?: string;
  owner?: string;
}

interface UpdateCadPayload {
  filePath?: string;
  name?: string;
  ext?: string;
  size?: number;
  engine?: string;
}

interface OpenGithubOptions {
  repoRoot?: string;
  repoName?: string;
  kind?: string;
  number?: number | null;
  url?: string;
  tab?: string;
  slot?: string;
  preserveFocus?: boolean;
  viewColumn?: number;
  chatId?: string;
  owner?: string;
}

interface CloseSlotOptions {
  requesterOwner?: string;
  isWorker?: boolean;
}

interface CloseSlotResult {
  closed: boolean;
  reason?: 'not_found' | 'forbidden';
  slot?: string;
  kind?: StageSlotKind;
}

interface LivePreviewAdapter {
  open: (args?: OpenWebOptions) => boolean;
  isOpen: () => boolean;
  currentUrl: () => string;
  dispose: () => void;
}

interface StageManager {
  openWeb: (opts?: OpenWebOptions) => StageSlotSummary | null;
  openCad: (opts?: OpenCadOptions) => Promise<StageSlotSummary | null>;
  updateCadIfOpen: (update: UpdateCadPayload | null | undefined) => Promise<StageSlotSummary | null>;
  openGithub: (opts?: OpenGithubOptions) => Promise<StageSlotSummary | null>;
  close: (slotId: string, opts?: CloseSlotOptions) => CloseSlotResult;
  list: () => StageSlotSummary[];
  dispose: () => void;
  asLivePreviewAdapter: () => LivePreviewAdapter;
}

const MEDIA_DIR = path.join(extensionRoot(), 'media');
let cachedGithubViewAssets: GithubViewAssets | null = null;

function readInlineGithubViewAssets(): GithubViewAssets {
  if (cachedGithubViewAssets) return cachedGithubViewAssets;
  try {
    cachedGithubViewAssets = {
      css: fs.readFileSync(path.join(MEDIA_DIR, 'github-view.css'), 'utf8'),
      js: fs.readFileSync(resolveMediaScriptPath('github-view.js')?.file || path.join(MEDIA_DIR, 'github-view.js'), 'utf8'),
    };
  } catch {
    cachedGithubViewAssets = { css: '', js: '' };
  }
  return cachedGithubViewAssets;
}

const MAX_STAGE_SLOTS = 4;

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function makeNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

function sanitizeSlotId(raw: unknown, fallback: string): string {
  const clean = String(raw || '').trim().replace(/[^a-zA-Z0-9._:-]+/g, '-').slice(0, 64);
  return clean || fallback;
}

// Drawn on the viewer's own 16px grid and stroke so the header and the toolbar below it read as one set.
const stageIcon = (paths: string): string => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const STAGE_ICONS = {
  reload: stageIcon('<path d="M13 8a5 5 0 1 1-1.5-3.6L13 5.9"/><path d="M13 2.8v3.1H9.9"/>'),
  open: stageIcon('<path d="M9 2.5h4.5V7M13.5 2.5l-6 6M11.5 9.5v3a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h3"/>'),
  camera: stageIcon('<path d="M2.2 5.4a1.5 1.5 0 0 1 1.5-1.5h1.4L6 2.5h4l.9 1.4h1.4a1.5 1.5 0 0 1 1.5 1.5v6.4a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5z"/><circle cx="8" cy="8.6" r="2.4"/>'),
};

/** Minimal, safe HTML shell for the Big-Screen CAD / 2D Stage reusing media/cad-viewer.js. */
function renderCadStageHtml({
  cspSource = '',
  styleUri = '',
  attachmentDocsCssUri = '',
  cadParsersUri = '',
  cadAnalysisUri = '',
  cadLookdevUri = '',
  cadPanelsUri = '',
  cadViewerUri = '',
  occtJsUri = '',
  occtWasmUri = '',
  mediaRootUri = '',
  fastOcct = null,
  model = {},
  upAxis = 'z',
  autoOrient = true,
  programOrientations = {},
  slicers = [],
  revision = 1,
}: RenderCadStageHtmlOptions = {}): string {
  const nonce = makeNonce();
  const title = escapeHtml(model.name || 'CAD Stage');
  const csp = cspSource
    ? `default-src 'none'; img-src ${cspSource} data: blob:; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${cspSource} 'wasm-unsafe-eval'; connect-src ${cspSource} data: blob:; worker-src blob: ${cspSource};`
    : `default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}' 'wasm-unsafe-eval'; connect-src data: blob:;`;
  const initPayload = escapeScriptJson({
    model,
    upAxis,
    autoOrient,
    programOrientations,
    slicers,
    revision,
    occtJsUri,
    occtWasmUri,
    fastOcct,
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${title} — Clanker Stage</title>
${styleUri ? `<link rel="stylesheet" href="${escapeHtml(styleUri)}">` : ''}
${attachmentDocsCssUri ? `<link rel="stylesheet" href="${escapeHtml(attachmentDocsCssUri)}">` : ''}
<style>
  html, body, body:not(.has-rail) { height: 100%; margin: 0; padding: 0; overflow: hidden; background: var(--vscode-editor-background, #141519); color: var(--vscode-foreground, #e5e7eb); --stage-font: var(--vscode-font-family, var(--font-text, system-ui, sans-serif)); font-family: var(--stage-font); }
  /* Same accent source as the chat, so pressed tools match in both places. */
  body, body.vscode-light { --accent: var(--vscode-textLink-foreground, var(--vscode-focusBorder, #0a84ff)); }
  .cad-stage-root { position: relative; height: 100%; width: 100%; container-type: inline-size; }
  /* The model fills the whole tab; the file name and actions float over it. */
  .cad-stage-canvas { position: absolute; inset: 0; --cad-top: 38px; }
  .cad-stage-bar {
    --scrim: 13 16 23;
    position: absolute; inset: 0 0 auto; z-index: 6; display: flex; align-items: center; justify-content: space-between; gap: 14px;
    padding: 10px 10px 26px 14px; pointer-events: none;
    background: linear-gradient(rgb(var(--scrim) / 0.62), rgb(var(--scrim) / 0));
  }
  body.vscode-light .cad-stage-bar, body.vscode-high-contrast-light .cad-stage-bar { --scrim: 255 255 255; }
  .cad-stage-ident { display: flex; align-items: baseline; gap: 10px; min-width: 0; pointer-events: auto; }
  .cad-stage-title { margin: 0; font: 600 14px/1.4 var(--stage-font); letter-spacing: -0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cad-stage-ext, .cad-stage-rev { color: var(--vscode-descriptionForeground, #9ca3af); font-weight: 450; }
  .cad-stage-rev { font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .cad-stage-actions, .cad-stage-slicers { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .cad-stage-actions { pointer-events: auto; }
  .cad-stage-slicers:empty, .cad-stage-rev[hidden] { display: none; }
  .cad-stage-btn { display: inline-flex; align-items: center; gap: 6px; font-family: var(--stage-font); white-space: nowrap; cursor: pointer; }
  .cad-stage-btn svg { width: 15px; height: 15px; flex-shrink: 0; }
  .cad-stage-btn [data-logo] svg { display: block; border-radius: 4px; }
  .cad-stage-btn.is-primary {
    border-color: transparent; box-shadow: none;
    background: var(--vscode-button-background, var(--accent)); color: var(--vscode-button-foreground, #fff);
  }
  .cad-stage-btn.is-primary:hover { background: var(--vscode-button-hoverBackground, var(--accent)); }
  @container (max-width: 620px) {
    .cad-stage-btn:not(.is-busy) .cad-stage-label { display: none; }
    .cad-stage-btn:not(.is-busy) { width: 28px; padding: 0; justify-content: center; }
  }
  .cad-stage-empty {
    margin: auto; text-align: center; padding: 28px; color: var(--vscode-descriptionForeground, #9ca3af);
    font: 450 13px/1.5 var(--stage-font);
  }
</style>
</head>
<body>
  <div class="cad-stage-root">
    <header class="cad-stage-bar">
      <div class="cad-stage-ident">
        <h1 class="cad-stage-title" id="cadStageTitle">${title}</h1>
        <span class="cad-stage-rev" id="cadStageRev"></span>
      </div>
      <div class="cad-stage-actions">
        <span class="cad-stage-slicers" id="cadStageSlicers"></span>
        <span class="cad-hud-group cad-hud-seg">
          <button type="button" class="cad-hud-btn is-icon" id="cadReloadBtn" title="Reload from disk" aria-label="Reload from disk">${STAGE_ICONS.reload}</button>
          <button type="button" class="cad-hud-btn is-icon" id="cadFileBtn" title="Open file in editor" aria-label="Open file in editor">${STAGE_ICONS.open}</button>
        </span>
        <button type="button" class="cad-hud-btn cad-stage-btn is-primary" id="cadQuoteBtn" title="Send this view to the chat">${STAGE_ICONS.camera}<span class="cad-stage-label">Send view to chat</span></button>
      </div>
    </header>
    <main class="cad-stage-canvas" id="cadStageCanvas">
      <div class="cad-stage-empty" id="cadStageEmpty">Loading model…</div>
    </main>
  </div>
  <script nonce="${nonce}">{ if (typeof acquireVsCodeApi === 'function') { const api = acquireVsCodeApi(); window.acquireVsCodeApi = () => api; } }${mediaRootUri ? ` window.CLANKER_LAZY_ASSETS = Object.assign(window.CLANKER_LAZY_ASSETS || {}, { mediaRoot: ${escapeScriptJson(mediaRootUri)} });` : ''}</script>
  ${cadParsersUri ? `<script nonce="${nonce}" src="${escapeHtml(cadParsersUri)}"></script>` : ''}
  ${cadAnalysisUri ? `<script nonce="${nonce}" src="${escapeHtml(cadAnalysisUri)}"></script>` : ''}
  ${cadLookdevUri ? `<script nonce="${nonce}" src="${escapeHtml(cadLookdevUri)}"></script>` : ''}
  ${cadPanelsUri ? `<script nonce="${nonce}" src="${escapeHtml(cadPanelsUri)}"></script>` : ''}
  ${cadViewerUri ? `<script nonce="${nonce}" src="${escapeHtml(cadViewerUri)}"></script>` : ''}
  <script nonce="${nonce}">
    (() => {
    const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage() {} };
    const INIT = ${initPayload};
    if (INIT.occtJsUri) window.__CLANKER_OCCT_JS__ = INIT.occtJsUri;
    if (INIT.occtWasmUri) window.__CLANKER_OCCT_WASM__ = INIT.occtWasmUri;
    window.CLANKER_FAST_OCCT = INIT.fastOcct;
    window.INSTALLED_SLICERS = Array.isArray(INIT.slicers) ? INIT.slicers : [];
    const canvasEl = document.getElementById('cadStageCanvas');
    const titleEl = document.getElementById('cadStageTitle');
    const revEl = document.getElementById('cadStageRev');
    const slicersEl = document.getElementById('cadStageSlicers');
    const SLICER_EXT_RE = /\\.(?:stl|3mf|obj|amf|step|stp)$/i;
    const slicerWaiting = new Map();
    let slicerSeq = 0;
    let currentModel = INIT.model || {};
    let currentRev = Number(INIT.revision) || 1;
    let viewport = null;

    function showIdentity(name) {
      const dot = name.lastIndexOf('.');
      const ext = document.createElement('span');
      ext.className = 'cad-stage-ext';
      ext.textContent = dot > 0 ? name.slice(dot) : '';
      titleEl.replaceChildren(dot > 0 ? name.slice(0, dot) : name, ext);
      titleEl.title = currentModel.filePath || name;
      revEl.textContent = 'Revision ' + currentRev;
      revEl.title = 'Goes up each time the file is updated while this tab is open';
      revEl.hidden = currentRev < 2;
    }

    function requestOpenSlicer(filePath, slicer = '') {
      const requestId = 'stage-sl-' + (++slicerSeq);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { slicerWaiting.delete(requestId); reject(new Error('The slicer did not start')); }, 15000);
        slicerWaiting.set(requestId, (reply) => { clearTimeout(timer); if (reply.error) reject(new Error(reply.error)); else resolve(reply); });
        vscode.postMessage({ type: 'openInSlicer', requestId, path: filePath, slicer });
      });
    }

    function renderSlicerButtons(model) {
      if (!slicersEl) return;
      slicersEl.replaceChildren();
      const file = model?.filePath || model?.name || '';
      if (!file || !SLICER_EXT_RE.test(file)) return;
      const list = Array.isArray(INIT.slicers) ? INIT.slicers.filter((s) => s && s.id && s.label) : [];
      for (const s of list) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cad-hud-btn cad-stage-btn';
        btn.dataset.slicer = s.id;
        if (typeof s.icon === 'string' && s.icon.startsWith('<svg')) {
          const iconWrap = document.createElement('span');
          iconWrap.dataset.logo = '';
          iconWrap.innerHTML = s.icon;
          btn.append(iconWrap);
        }
        const labelEl = document.createElement('span');
        labelEl.className = 'cad-stage-label';
        labelEl.textContent = s.label;
        btn.append(labelEl);
        btn.title = 'Open ' + (model.name || 'model') + ' in ' + s.label;
        btn.addEventListener('click', async () => {
          const report = (text, ms) => {
            labelEl.textContent = text;
            setTimeout(() => { labelEl.textContent = s.label; btn.classList.remove('is-busy'); }, ms);
          };
          btn.disabled = true;
          btn.classList.add('is-busy'); // shows the label even where the header is icons only
          labelEl.textContent = 'Opening…';
          try {
            const res = await requestOpenSlicer(currentModel.filePath || '', s.id);
            report(res?.message || ('Opened in ' + s.label), 2400);
          } catch (err) {
            report(err?.message || 'Could not open slicer', 3200);
          }
          btn.disabled = false;
        });
        slicersEl.append(btn);
      }
    }

    function applyCadSettings() {
      if (!window.cadViewer) return;
      try {
        window.cadViewer.setDefaultUpAxis?.(INIT.upAxis || 'z');
        window.cadViewer.setAutoOrient?.(INIT.autoOrient !== false);
        window.cadViewer.setProgramOrientations?.(INIT.programOrientations || {});
      } catch {}
    }

    function mountModel(model, rev) {
      if (!model || !model.uri) {
        canvasEl.innerHTML = '<div class="cad-stage-empty">No CAD geometry URI available.</div>';
        return;
      }
      const prevCam = viewport && currentModel.filePath === model.filePath ? viewport.getCamera?.() : null;
      currentModel = model;
      if (rev) currentRev = rev;
      showIdentity(model.name || 'Untitled model');
      renderSlicerButtons(model);
      if (!window.cadViewer?.createViewport) {
        const empty = document.createElement('div');
        empty.className = 'cad-stage-empty';
        empty.textContent = 'CAD viewer ready (preview harness). Model: ' + (model.name || '');
        canvasEl.replaceChildren(empty);
        return;
      }
      applyCadSettings();
      const next = window.cadViewer.createViewport({
        uri: model.uri,
        name: model.name || 'Model',
        filePath: model.filePath || '',
        formatOverride: model.ext || '',
        size: model.size || 0,
        compact: false,
        autoCenter: true,
        initialCamera: prevCam,
        sourceHint: model.sourceHint || '',
        onAttachView: (snap) => vscode.postMessage({ type: 'attachCadView', path: model.filePath || '', name: model.name || 'Model', snap }),
        onAnswerSelection: (cad) => vscode.postMessage({ type: 'quoteCadSelection', path: model.filePath || '', name: model.name || 'Model', cad }),
        onOpenSlicer: ({ path: filePath, slicer }) => requestOpenSlicer(filePath || model.filePath || '', slicer || ''),
      });
      const prev = viewport;
      canvasEl.replaceChildren(next.element);
      viewport = next;
      try { prev?.dispose?.(); } catch {}
    }

    document.getElementById('cadReloadBtn').addEventListener('click', () => {
      vscode.postMessage({ type: 'reloadCad', path: currentModel.filePath || '' });
    });
    document.getElementById('cadFileBtn').addEventListener('click', () => {
      if (currentModel.filePath) vscode.postMessage({ type: 'openFile', path: currentModel.filePath });
    });
    document.getElementById('cadQuoteBtn').addEventListener('click', async () => {
      let snap = null;
      try {
        snap = (await viewport?.captureView?.()) || null;
      } catch {}
      if (!snap && viewport?.metadata) {
        try { snap = { metadata: viewport.metadata() }; } catch {}
      }
      vscode.postMessage({ type: 'attachCadView', path: currentModel.filePath || '', name: currentModel.name || 'Model', snap });
    });

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'updateCad' && msg.model) mountModel(msg.model, msg.revision || currentRev + 1);
      else if (msg.type === 'openInSlicerResult' && msg.requestId) {
        const done = slicerWaiting.get(msg.requestId);
        if (done) { slicerWaiting.delete(msg.requestId); done(msg); }
      }
    });
    mountModel(currentModel, currentRev);
    })();
  </script>
</body>
</html>`;
}

/** Calm, Liquid Glass Native GitHub Stage with PRs, Issues, Releases, and Select-to-Quote into Clanker. */
function renderGithubStageHtml({
  cspSource = '',
  githubViewCssUri = '',
  githubViewJsUri = '',
  repoName = 'GitHub Stage',
  items = [],
  releases = [],
  selectedDetail = null,
  activeTab = 'prs',
}: RenderGithubStageHtmlOptions = {}): string {
  const nonce = makeNonce();
  const inlineAssets = (!githubViewCssUri || !githubViewJsUri) ? readInlineGithubViewAssets() : null;
  const csp = cspSource
    ? `default-src 'none'; img-src ${cspSource} https: data: blob:; style-src ${cspSource} 'unsafe-inline'; script-src ${cspSource} 'nonce-${nonce}'; font-src ${cspSource} data:;`
    : `default-src 'none'; img-src https: data: blob:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src data:;`;
  const payload = escapeScriptJson({ repoName, items, releases, selectedDetail, activeTab });
  const viewCssTag = githubViewCssUri
    ? `<link rel="stylesheet" href="${escapeHtml(githubViewCssUri)}">`
    : `<style>${inlineAssets?.css || ''}</style>`;
  const viewJsTag = githubViewJsUri
    ? `<script nonce="${nonce}" src="${escapeHtml(githubViewJsUri)}"></script>`
    : `<script nonce="${nonce}">${(inlineAssets?.js || '').replace(/<\/script/gi, '<\\/script')}</script>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${escapeHtml(repoName)} — GitHub Stage</title>
${viewCssTag}
<style>
  :root {
    --gh-font: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    --gh-bg: var(--vscode-editor-background, #141519);
    --gh-surface: var(--vscode-editorWidget-background, rgba(255,255,255,0.035));
    --gh-fg: var(--vscode-foreground, #e5e7eb);
    --gh-muted: var(--vscode-descriptionForeground, #9ca3af);
    --gh-border: color-mix(in srgb, var(--gh-fg) 12%, transparent);
    --gh-accent: var(--vscode-textLink-foreground, #0a84ff);
    --gh-open: #3fb950;
    --gh-merged: #a371f7;
    --gh-closed: #f85149;
    --gh-draft: #8b949e;
  }
  body.vscode-light {
    --gh-bg: var(--vscode-editor-background, #f6f6f7);
    --gh-surface: var(--vscode-editorWidget-background, #ffffff);
    --gh-fg: var(--vscode-foreground, #1f2328);
    --gh-muted: var(--vscode-descriptionForeground, #656d76);
    --gh-border: color-mix(in srgb, #1f2328 12%, transparent);
    --gh-accent: var(--vscode-textLink-foreground, #0969da);
    --gh-open: #1a7f37;
    --gh-merged: #8250df;
    --gh-closed: #cf222e;
    --gh-draft: #656d76;
  }
  /* The chat's floating pill scrollbar (media/style.css), which this page does not load. High contrast stays native. */
  html:has(> body:not(.vscode-high-contrast, .vscode-high-contrast-light)), body:not(.vscode-high-contrast, .vscode-high-contrast-light) * { scrollbar-color: auto; }
  body:not(.vscode-high-contrast, .vscode-high-contrast-light) *::-webkit-scrollbar { width: 11px; height: 11px; background: transparent; }
  body:not(.vscode-high-contrast, .vscode-high-contrast-light) *::-webkit-scrollbar-track { margin: 6px 0; background: transparent; }
  body:not(.vscode-high-contrast, .vscode-high-contrast-light) *::-webkit-scrollbar-track:horizontal { margin: 0 6px; }
  body:not(.vscode-high-contrast, .vscode-high-contrast-light) *::-webkit-scrollbar-thumb { min-width: 32px; min-height: 32px; border: 3px solid transparent; border-radius: 999px; background: color-mix(in srgb, var(--gh-fg) 22%, transparent) padding-box; }
  body:not(.vscode-high-contrast, .vscode-high-contrast-light) *::-webkit-scrollbar-thumb:hover { background-color: color-mix(in srgb, var(--gh-fg) 38%, transparent); }
  body:not(.vscode-high-contrast, .vscode-high-contrast-light) *::-webkit-scrollbar-thumb:active { background-color: color-mix(in srgb, var(--gh-fg) 52%, transparent); }
  body:not(.vscode-high-contrast, .vscode-high-contrast-light) *::-webkit-scrollbar-button { display: none; }
  body:not(.vscode-high-contrast, .vscode-high-contrast-light) *::-webkit-scrollbar-corner { background: transparent; }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; padding: 0; background: var(--gh-bg); color: var(--gh-fg); font: 400 13px/1.5 var(--gh-font); }
  .gh-app { display: flex; flex-direction: column; height: 100%; }
  .gh-top {
    display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;
    padding: 9px 16px; border-bottom: 1px solid var(--gh-border); background: var(--gh-surface);
  }
  .gh-brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .gh-mark { display: inline-grid; place-items: center; width: 22px; height: 22px; color: var(--gh-fg); opacity: 0.85; flex: none; }
  .gh-mark svg { width: 16px; height: 16px; }
  .gh-repo { font: 650 13px/1.2 var(--gh-font); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; letter-spacing: -0.01em; }
  .gh-tabs {
    display: inline-flex; padding: 2px; border-radius: 999px; border: 1px solid var(--gh-border);
    background: color-mix(in srgb, var(--gh-fg) 4%, transparent);
  }
  .gh-tab {
    appearance: none; border: 0; background: transparent; color: var(--gh-muted); cursor: pointer;
    padding: 4px 11px; border-radius: 999px; font: 550 11.5px/1.2 var(--gh-font);
    transition: background 0.14s ease, color 0.14s ease;
  }
  .gh-tab:hover { color: var(--gh-fg); }
  .gh-tab[aria-selected='true'] { background: var(--gh-surface); color: var(--gh-fg); box-shadow: 0 1px 3px rgba(0,0,0,0.14); }
  .gh-tools { display: flex; align-items: center; gap: 6px; }
  .gh-search {
    height: 28px; width: 180px; padding: 0 10px; border-radius: 999px;
    border: 1px solid var(--gh-border); background: color-mix(in srgb, var(--gh-fg) 3%, transparent); color: var(--gh-fg); font: 400 12px var(--gh-font);
  }
  .gh-search:focus { outline: none; border-color: var(--gh-accent); background: var(--gh-bg); }
  .gh-btn {
    appearance: none; height: 28px; padding: 0 11px; border-radius: 999px; cursor: pointer;
    border: 1px solid var(--gh-border); background: color-mix(in srgb, var(--gh-fg) 3%, transparent); color: var(--gh-fg); font: 550 11.5px/1 var(--gh-font);
    transition: background 0.14s ease, border-color 0.14s ease;
  }
  .gh-btn:hover { background: color-mix(in srgb, var(--gh-fg) 8%, transparent); }
  .gh-btn.is-accent { color: var(--gh-accent); border-color: color-mix(in srgb, var(--gh-accent) 34%, var(--gh-border)); background: color-mix(in srgb, var(--gh-accent) 8%, transparent); }
  .gh-btn.is-accent:hover { background: color-mix(in srgb, var(--gh-accent) 15%, transparent); }
  .gh-main { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: 278px minmax(0, 1fr); }
  @media (max-width: 700px) {
    .gh-main { grid-template-columns: 1fr; grid-template-rows: 196px minmax(0, 1fr); }
    .gh-list { border-right: 0 !important; border-bottom: 1px solid var(--gh-border); }
  }
  .gh-list { overflow-y: auto; border-right: 1px solid var(--gh-border); padding: 8px; display: flex; flex-direction: column; gap: 3px; }
  .gh-item {
    appearance: none; width: 100%; text-align: left; border: 1px solid transparent; border-radius: 10px;
    background: transparent; color: var(--gh-fg); padding: 8px 10px; cursor: pointer;
    display: flex; flex-direction: column; gap: 4px; transition: background 0.12s ease, border-color 0.12s ease;
  }
  .gh-item:hover { background: color-mix(in srgb, var(--gh-fg) 5%, transparent); }
  .gh-item.is-active { background: color-mix(in srgb, var(--gh-accent) 11%, transparent); border-color: color-mix(in srgb, var(--gh-accent) 28%, transparent); }
  .gh-item-top { display: flex; align-items: flex-start; gap: 7px; font: 550 12.5px/1.32 var(--gh-font); }
  .gh-item-ico { display: inline-grid; place-items: center; width: 14px; height: 14px; margin-top: 1px; flex: none; color: var(--gh-muted); }
  .gh-item-ico svg { width: 14px; height: 14px; }
  .gh-item-ico.is-open { color: var(--gh-open); }
  .gh-item-ico.is-merged { color: var(--gh-merged); }
  .gh-item-ico.is-closed { color: var(--gh-closed); }
  .gh-item-ico.is-draft { color: var(--gh-draft); }
  .gh-item-title { overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; flex: 1 1 auto; }
  .gh-item-sub { font: 450 11px/1.25 var(--gh-font); color: var(--gh-muted); font-variant-numeric: tabular-nums; display: flex; align-items: center; gap: 6px; padding-left: 21px; }
  .gh-add { color: var(--gh-open); }
  .gh-del { color: var(--gh-closed); }
  .gh-detail { position: relative; overflow-y: auto; padding: 20px 26px 64px; }
  .gh-detail-inner { max-width: 860px; margin: 0 auto; }
  .gh-empty { padding: 36px 18px; text-align: center; color: var(--gh-muted); font-size: 13px; line-height: 1.6; }
</style>
</head>
<body>
  <div class="gh-app">
    <header class="gh-top">
      <div class="gh-brand">
        <span class="gh-mark" aria-hidden="true"><svg viewBox="0 0 16 16" fill="currentColor"><path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg></span>
        <span class="gh-repo" id="ghRepoName">${escapeHtml(repoName)}</span>
        <div class="gh-tabs" role="tablist" aria-label="GitHub views">
          <button type="button" class="gh-tab" data-tab="prs" role="tab">PRs</button>
          <button type="button" class="gh-tab" data-tab="issues" role="tab">Issues</button>
          <button type="button" class="gh-tab" data-tab="releases" role="tab">Releases</button>
        </div>
      </div>
      <div class="gh-tools">
        <input type="search" class="gh-search" id="ghSearch" placeholder="Filter # or title…" aria-label="Filter GitHub items">
        <button type="button" class="gh-btn" id="ghRefreshBtn">Refresh</button>
        <button type="button" class="gh-btn is-accent" id="ghExternalBtn" hidden>Open on GitHub ↗</button>
      </div>
    </header>
    <div class="gh-main">
      <aside class="gh-list" id="ghList" aria-label="GitHub items"></aside>
      <main class="gh-detail" id="ghDetail" aria-live="polite"><div class="gh-detail-inner" id="ghDetailInner"></div></main>
    </div>
  </div>
  ${viewJsTag}
  <script nonce="${nonce}">
    (() => {
    const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage() {} };
    const GHV = window.ClankerGithubView;
    const state = Object.assign({ repoName: 'GitHub Stage', items: [], releases: [], selectedDetail: null, activeTab: 'prs', query: '' }, ${payload});
    const listEl = document.getElementById('ghList');
    const detailEl = document.getElementById('ghDetail');
    const detailInner = document.getElementById('ghDetailInner');
    const searchEl = document.getElementById('ghSearch');
    const extBtn = document.getElementById('ghExternalBtn');
    const repoEl = document.getElementById('ghRepoName');
    const pendingImages = new Map();
    let imgReqSeq = 0;

    function requestGithubImage(url) {
      return new Promise((resolve) => {
        const requestId = ++imgReqSeq;
        pendingImages.set(requestId, resolve);
        vscode.postMessage({ type: 'fetchGithubImage', requestId, url });
        setTimeout(() => {
          if (pendingImages.has(requestId)) {
            pendingImages.delete(requestId);
            resolve('');
          }
        }, 9000);
      });
    }

    const viewCtrl = GHV.createController({
      container: detailEl,
      quoteBarId: 'ghQuotePop',
      getDetail: () => state.selectedDetail,
      onOpenExternal: (url) => vscode.postMessage({ type: 'openExternal', url }),
      onFetchImage: requestGithubImage,
      onQuote: (q) => {
        vscode.postMessage({
          type: 'quoteToChat',
          text: q.text,
          sourceLabel: q.sourceLabel,
          sourceUrl: q.sourceUrl || '',
          kind: q.kind || 'github',
          number: q.number || null,
          focusComposer: Boolean(q.focusComposer),
        });
      },
    });

    function filteredList() {
      const q = (state.query || '').trim().toLowerCase().replace(/^#/, '');
      if (state.activeTab === 'releases') {
        return (state.releases || []).filter((r) => !q || String(r.tagName || '').toLowerCase().includes(q) || String(r.name || '').toLowerCase().includes(q));
      }
      const wantKind = state.activeTab === 'issues' ? 'issue' : 'pr';
      return (state.items || []).filter((it) => {
        if (it.kind !== wantKind) return false;
        if (!q) return true;
        return String(it.number || '').includes(q) || String(it.title || '').toLowerCase().includes(q) || String(it.author || '').toLowerCase().includes(q);
      });
    }

    function renderTabs() {
      for (const btn of document.querySelectorAll('.gh-tab')) {
        btn.setAttribute('aria-selected', String(btn.dataset.tab === state.activeTab));
      }
    }

    function renderList() {
      const rows = filteredList();
      if (!rows.length) {
        listEl.innerHTML = '<div class="gh-empty">No items match this view.</div>';
        return;
      }
      const activeKey = state.selectedDetail ? (state.selectedDetail.kind === 'release' ? 'rel:' + state.selectedDetail.tagName : state.selectedDetail.kind + ':' + state.selectedDetail.number) : '';
      listEl.innerHTML = rows.map((row) => {
        if (state.activeTab === 'releases') {
          const key = 'rel:' + row.tagName;
          return '<button type="button" class="gh-item' + (key === activeKey ? ' is-active' : '') + '" data-kind="release" data-tag="' + GHV.esc(row.tagName) + '">'
            + '<span class="gh-item-top"><span class="gh-item-ico is-open">' + GHV.OCTICONS.tag + '</span><span class="gh-item-title">' + GHV.esc(row.name || row.tagName) + '</span></span>'
            + '<span class="gh-item-sub"><span>' + GHV.esc(row.tagName) + '</span>' + (row.publishedAt ? '<span>' + GHV.esc(GHV.formatDate(row.publishedAt)) + '</span>' : '') + '</span></button>';
        }
        const key = row.kind + ':' + row.number;
        const st = GHV.stateInfo(row);
        const diff = row.kind === 'pr' && (row.additions || row.deletions) ? '<span class="gh-add">+' + row.additions + '</span><span class="gh-del">−' + row.deletions + '</span>' : '';
        const comments = Number(row.commentsCount) > 0 ? '<span>· ' + row.commentsCount + '</span>' : '';
        return '<button type="button" class="gh-item' + (key === activeKey ? ' is-active' : '') + '" data-kind="' + GHV.esc(row.kind) + '" data-number="' + GHV.esc(row.number) + '" data-url="' + GHV.esc(row.url || '') + '">'
          + '<span class="gh-item-top"><span class="gh-item-ico ' + st.cls + '">' + st.icon + '</span><span class="gh-item-title">' + GHV.esc(row.title) + '</span></span>'
          + '<span class="gh-item-sub"><span>#' + GHV.esc(row.number) + '</span>' + (row.author ? '<span>@' + GHV.esc(row.author) + '</span>' : '') + diff + comments + '</span></button>';
      }).join('');
    }

    function renderDetail() {
      const d = state.selectedDetail;
      extBtn.hidden = !(d && d.url);
      viewCtrl.hideBar();
      detailInner.innerHTML = GHV.renderDetailHtml(d, { mode: 'stage' });
      viewCtrl.hydrateMedia();
    }

    listEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.gh-item');
      if (!btn) return;
      const kind = btn.dataset.kind;
      if (kind === 'release') {
        const rel = (state.releases || []).find((r) => r.tagName === btn.dataset.tag);
        if (rel) { state.selectedDetail = { kind: 'release', ...rel }; renderList(); renderDetail(); }
        return;
      }
      const num = Number(btn.dataset.number);
      const url = btn.dataset.url || '';
      const summary = (state.items || []).find((it) => it.kind === kind && it.number === num);
      if (summary) { state.selectedDetail = summary; renderList(); renderDetail(); }
      vscode.postMessage({ type: 'selectItem', kind, number: num, url });
    });

    for (const tabBtn of document.querySelectorAll('.gh-tab')) {
      tabBtn.addEventListener('click', () => {
        state.activeTab = tabBtn.dataset.tab;
        renderTabs();
        renderList();
      });
    }
    searchEl.addEventListener('input', () => { state.query = searchEl.value; renderList(); });
    document.getElementById('ghRefreshBtn').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));
    extBtn.addEventListener('click', () => {
      if (state.selectedDetail?.url) vscode.postMessage({ type: 'openExternal', url: state.selectedDetail.url });
    });

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'githubStageData') {
        if (msg.repoName) { state.repoName = msg.repoName; repoEl.textContent = msg.repoName; }
        if (Array.isArray(msg.items)) state.items = msg.items;
        if (Array.isArray(msg.releases)) state.releases = msg.releases;
        if (msg.activeTab) state.activeTab = msg.activeTab;
        if (msg.selectedDetail !== undefined) state.selectedDetail = msg.selectedDetail;
        renderTabs();
        renderList();
        renderDetail();
      } else if (msg.type === 'githubStageDetail' && msg.detail) {
        state.selectedDetail = msg.detail;
        renderList();
        renderDetail();
      } else if (msg.type === 'githubImageData' && msg.requestId != null) {
        const resolve = pendingImages.get(msg.requestId);
        if (resolve) {
          pendingImages.delete(msg.requestId);
          resolve(msg.dataUrl || '');
        }
      }
    });

    renderTabs();
    renderList();
    renderDetail();
    })();
  </script>
</body>
</html>`;
}

/**
 * Multi-slot Stage Manager owning VS Code center editor panels (web previews, interactive CAD,
 * and native GitHub Stage). Enforces preserveFocus, bounded slot eviction, and ownership guardrails.
 */
function createStageManager(vscodeApi: VscodeApiLike | null | undefined, opts: StageManagerOptions = {}): StageManager {
  const slots = new Map<string, StageSlotRecord>();
  const maxSlots = Math.max(1, Number(opts.maxSlots) || MAX_STAGE_SLOTS);

  const defaultColumn = (viewColumn?: number): number => viewColumn || vscodeApi?.ViewColumn?.One || 1;

  const summarize = (rec: StageSlotRecord): StageSlotSummary => ({
    slot: rec.slot,
    kind: rec.kind,
    title: rec.title,
    target: rec.target,
    chatId: rec.chatId,
    owner: rec.owner,
    revision: rec.revision,
    updatedAt: rec.updatedAt,
  });

  const evictIfFull = (incomingSlot: string): void => {
    if (slots.has(incomingSlot) || slots.size < maxSlots) return;
    let oldest: StageSlotRecord | null = null;
    for (const rec of slots.values()) {
      if (!oldest || rec.updatedAt < oldest.updatedAt) oldest = rec;
    }
    if (oldest) {
      slots.delete(oldest.slot);
      try { oldest.panel.dispose(); } catch {}
    }
  };

  const trackPanel = (record: StageSlotRecord): void => {
    slots.set(record.slot, record);
    record.panel.onDidDispose(() => {
      if (slots.get(record.slot)?.panel === record.panel) slots.delete(record.slot);
    });
  };

  const openWeb = ({
    url,
    title = 'Live Preview',
    displayUrl,
    kind = 'web',
    slot,
    preserveFocus = true,
    viewColumn,
    chatId = '',
    owner = 'user',
  }: OpenWebOptions = {}): StageSlotSummary | null => {
    if (!vscodeApi?.window?.createWebviewPanel || !isLoopbackHttpUrl(url)) return null;
    const parsed = new URL(url);
    const port = Number(parsed.port);
    const slotId = sanitizeSlotId(slot, `web:${port}`);
    const shownUrl = displayUrl || redactPreviewUrl(url);
    const targetColumn = defaultColumn(viewColumn);
    const existing = slots.get(slotId);

    if (existing && existing.kind === 'web' && existing.port === port) {
      existing.title = title;
      existing.updatedAt = Date.now();
      if (chatId) existing.chatId = chatId;
      existing.panel.title = title;
      if (existing.target !== url) {
        existing.target = url;
        existing.panel.webview.postMessage({ type: 'navigate', url, displayUrl: shownUrl, title, kind });
      }
      existing.panel.reveal(targetColumn, preserveFocus);
      return summarize(existing);
    }

    if (existing) {
      slots.delete(slotId);
      try { existing.panel.dispose(); } catch {}
    } else {
      evictIfFull(slotId);
    }

    const panel = vscodeApi.window.createWebviewPanel(
      'aiChatPanel.livePreview',
      title,
      { viewColumn: targetColumn, preserveFocus },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        portMapping: [{ webviewPort: port, extensionHostPort: port }],
      },
    );
    panel.webview.html = renderLivePreviewHtml({ url, displayUrl: shownUrl, title, kind });
    panel.webview.onDidReceiveMessage((msg) => {
      if (msg?.type === 'openExternal' && isLoopbackHttpUrl(msg.url) && vscodeApi.Uri) {
        void vscodeApi.env?.openExternal?.(vscodeApi.Uri.parse(msg.url));
      }
    });
    const now = Date.now();
    const record: StageSlotRecord = { slot: slotId, kind: 'web', title, target: url, port, chatId, owner, revision: 1, createdAt: now, updatedAt: now, panel };
    trackPanel(record);
    return summarize(record);
  };

  const openCad = async ({
    filePath,
    uri = '',
    name = '',
    ext = '',
    size = 0,
    sourceHint = '',
    slot = 'cad:primary',
    preserveFocus = true,
    viewColumn,
    chatId = '',
    owner = 'user',
  }: OpenCadOptions = {}): Promise<StageSlotSummary | null> => {
    if (!vscodeApi?.window?.createWebviewPanel || !filePath) return null;
    const slotId = sanitizeSlotId(slot, 'cad:primary');
    const targetColumn = defaultColumn(viewColumn);
    const resolved: ResolvedCadFile | null = uri
      ? { uri, name: name || path.basename(filePath), ext, size, path: filePath }
      : (opts.resolveCadFile ? await opts.resolveCadFile(filePath) : null);
    if (!resolved || (!resolved.uri && !resolved.servePath)) return null;

    const stageCacheDir = (() => {
      try { return (require('./blender-preview.ts') as { cacheRoot: () => string }).cacheRoot(); } catch { return ''; }
    })();
    const isUnderDir = (rootDir: string, candidate: string): boolean => {
      if (!rootDir) return false;
      const rel = path.relative(rootDir, candidate);
      return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
    };
    const resolveCadWebviewUri = async (webview: VscodeWebviewLike | null): Promise<string> => {
      if (resolved.uri) return resolved.uri;
      const servePath = resolved.servePath || '';
      if (!servePath) return '';
      if (webview?.asWebviewUri && vscodeApi.Uri?.file && stageCacheDir) {
        try {
          const realServe = await fs.promises.realpath(servePath);
          const stat = await fs.promises.stat(realServe);
          const version = `stage=${stat.ino}-${stat.mtimeMs}-${stat.size}`;
          if (isUnderDir(stageCacheDir, realServe)) {
            const rawUri = vscodeApi.Uri.file(realServe);
            return String(webview.asWebviewUri(rawUri)) + `?${version}`;
          }
          const copyKey = crypto.createHash('sha1').update(JSON.stringify([realServe, stat.ino, stat.size, stat.mtimeMs])).digest('hex').slice(0, 20);
          const target = path.join(stageCacheDir, `stage-${copyKey}${path.extname(realServe)}`);
          if (!fs.existsSync(target)) {
            await fs.promises.copyFile(realServe, target, fs.constants.COPYFILE_FICLONE);
          }
          return String(webview.asWebviewUri(vscodeApi.Uri.file(target)));
        } catch { /* fall through to data URI */ }
      }
      const bytes = await fs.promises.readFile(servePath);
      return `data:${resolved.serveMime || 'application/octet-stream'};base64,${bytes.toString('base64')}`;
    };

    const modelName = resolved.name || name || path.basename(filePath);
    const makeModel = (cadUri: string) => ({
      uri: cadUri,
      name: modelName,
      filePath: resolved.path || filePath,
      ext: resolved.convertedFormat || resolved.ext || ext || path.extname(filePath).slice(1).toLowerCase(),
      size: resolved.size || size || 0,
      sourceHint,
    });

    const existing = slots.get(slotId);
    if (existing && existing.kind === 'cad') {
      const cadUri = await resolveCadWebviewUri(existing.panel.webview);
      if (!cadUri) return null;
      const model = makeModel(cadUri);
      existing.title = modelName;
      existing.target = model.filePath;
      existing.revision += 1;
      existing.updatedAt = Date.now();
      if (chatId) existing.chatId = chatId;
      existing.panel.title = `${modelName} · CAD Stage`;
      existing.panel.webview.postMessage({ type: 'updateCad', model, revision: existing.revision });
      existing.panel.reveal(targetColumn, preserveFocus);
      return summarize(existing);
    }

    if (existing) {
      slots.delete(slotId);
      try { existing.panel.dispose(); } catch {}
    } else {
      evictIfFull(slotId);
    }

    const mediaUri = opts.extensionUri && vscodeApi.Uri?.joinPath
      ? vscodeApi.Uri.joinPath(opts.extensionUri, 'media')
      : null;
    const vendorCacheUri = opts.vendorAssetCache?.cacheRootDir && vscodeApi.Uri?.file
      ? vscodeApi.Uri.file(opts.vendorAssetCache.cacheRootDir)
      : null;
    const sceneCacheUri = opts.cadSceneCache?.dir && vscodeApi.Uri?.file ? vscodeApi.Uri.file(opts.cadSceneCache.dir) : null;
    const stageCacheUri = stageCacheDir && vscodeApi.Uri?.file ? vscodeApi.Uri.file(stageCacheDir) : null;
    const devRoot = devScriptRoot();
    const devRootUri = devRoot && vscodeApi.Uri?.file ? vscodeApi.Uri.file(devRoot) : null;
    const localResourceRoots = [mediaUri, vendorCacheUri, sceneCacheUri, stageCacheUri, devRootUri].filter((u): u is VscodeUriLike => Boolean(u));
    const panel = vscodeApi.window.createWebviewPanel(
      'aiChatPanel.cadStage',
      `${modelName} · CAD Stage`,
      { viewColumn: targetColumn, preserveFocus },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots,
      },
    );
    const webview = panel.webview;
    const cadUri = await resolveCadWebviewUri(webview);
    if (!cadUri) { try { panel.dispose(); } catch {} return null; }
    const model = makeModel(cadUri);
    const assetUri = (...segs: string[]): string => (mediaUri && webview.asWebviewUri && vscodeApi.Uri?.joinPath
      ? String(webview.asWebviewUri(vscodeApi.Uri.joinPath(mediaUri, ...segs)))
      : '');
    const scriptUri = (name: string): string => {
      const dev = resolveMediaScriptPath(name);
      return dev && !dev.packaged && webview.asWebviewUri && vscodeApi.Uri?.file ? String(webview.asWebviewUri(vscodeApi.Uri.file(dev.file))) : assetUri(name);
    };
    const cadSettings = opts.getCadSettings?.() || {};
    webview.html = renderCadStageHtml({
      cspSource: webview.cspSource || '',
      styleUri: assetUri('style.css'),
      attachmentDocsCssUri: assetUri('attachment-docs.css'),
      cadParsersUri: scriptUri('cad-parsers.js'),
      cadAnalysisUri: scriptUri('cad-analysis.js'),
      cadLookdevUri: scriptUri('cad-lookdev.js'),
      cadPanelsUri: scriptUri('cad-panels.js'),
      cadViewerUri: scriptUri('cad-viewer.js'),
      mediaRootUri: mediaUri ? `${assetUri().replace(/\/+$/, '')}/` : '',
      fastOcct: readFastOcctManifest(extensionRoot()),
      occtJsUri: assetUri('vendor', 'occt', 'occt-import-js.js'),
      occtWasmUri: assetUri('vendor', 'occt', 'occt-import-js.wasm'),
      model,
      upAxis: cadSettings.upAxis || 'z',
      autoOrient: cadSettings.autoOrient !== false,
      programOrientations: cadSettings.programOrientations || {},
      slicers: Array.isArray(cadSettings.slicers) ? cadSettings.slicers : [],
      revision: 1,
    });
    const now = Date.now();
    const record: StageSlotRecord = { slot: slotId, kind: 'cad', title: modelName, target: model.filePath, port: 0, chatId, owner, revision: 1, createdAt: now, updatedAt: now, panel };
    const motionExport = require('./motion-export.ts').createMotionExporter({ vscode: vscodeApi, post: (message: unknown) => webview.postMessage(message) });
    panel.onDidDispose?.(() => motionExport.dispose());
    webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (motionExport.handleWebviewMessage(msg)) return;
      if (opts.vendorAssetCache?.handleWebviewMessage?.(msg, { webview, vscodeApi })) return;
      if (opts.cadSceneCache?.handleWebviewMessage?.(msg, { webview, vscodeApi })) return;
      if (msg.type === 'openFile' && typeof msg.path === 'string' && msg.path) {
        opts.onOpenFile?.(msg.path);
      } else if (msg.type === 'openInSlicer' && typeof msg.requestId === 'string') {
        const targetPath = typeof msg.path === 'string' && msg.path ? msg.path : record.target;
        const slicer = typeof msg.slicer === 'string' ? msg.slicer : '';
        try {
          const openFn = opts.onOpenSlicer || ((p: { path: string; slicer: string }) => require('./slicer.ts').openInSlicer(p.path, p.slicer));
          const res = await openFn({ path: targetPath, slicer });
          webview.postMessage({ type: 'openInSlicerResult', requestId: msg.requestId, ...(res || {}) });
        } catch (err) {
          webview.postMessage({ type: 'openInSlicerResult', requestId: msg.requestId, error: (err as Error)?.message || 'The slicer did not start' });
        }
      } else if (msg.type === 'reloadCad' && typeof msg.path === 'string' && msg.path) {
        await openCad({ filePath: msg.path, slot: slotId, preserveFocus: true, viewColumn: panel.viewColumn, chatId: record.chatId, owner: record.owner });
      } else if (msg.type === 'attachCadView') {
        opts.onAttachCadView?.({
          chatId: record.chatId,
          path: typeof msg.path === 'string' && msg.path ? msg.path : record.target,
          name: typeof msg.name === 'string' && msg.name ? msg.name : record.title,
          snap: msg.snap ?? null,
        });
      } else if (msg.type === 'quoteCadSelection') {
        const cad = (msg.cad && typeof msg.cad === 'object' ? msg.cad : {}) as {
          format?: string;
          point?: unknown[];
          view?: string;
          bounds?: string;
          note?: string;
        };
        const nameLabel = typeof msg.name === 'string' && msg.name ? msg.name : record.title;
        const summary = [
          `CAD Stage (${nameLabel}${cad.format ? ` · ${cad.format}` : ''})`,
          Array.isArray(cad.point) ? `Point: (${cad.point.map((n) => Number(n).toFixed(2)).join(', ')})` : '',
          cad.view ? `View: ${cad.view}` : '',
          cad.bounds ? `Bounds: ${cad.bounds}` : '',
          cad.note || '',
        ].filter(Boolean).join(' · ');
        opts.onQuoteToChat?.({
          chatId: record.chatId,
          text: summary,
          sourceLabel: `${nameLabel} (CAD Stage)`,
          filePath: typeof msg.path === 'string' && msg.path ? msg.path : record.target,
          kind: 'cad',
        });
      }
    });
    trackPanel(record);
    return summarize(record);
  };

  const updateCadIfOpen = async (update: UpdateCadPayload | null | undefined): Promise<StageSlotSummary | null> => {
    if (!update?.filePath) return null;
    const norm = path.resolve(update.filePath);
    for (const rec of slots.values()) {
      if (rec.kind === 'cad' && (path.resolve(rec.target) === norm || rec.slot === 'cad:primary')) {
        return openCad({
          filePath: update.filePath,
          name: update.name,
          ext: update.ext,
          size: update.size,
          sourceHint: update.engine || '',
          slot: rec.slot,
          preserveFocus: true,
          viewColumn: rec.panel.viewColumn,
          chatId: rec.chatId,
          owner: rec.owner,
        });
      }
    }
    return null;
  };

  const openGithub = async ({
    repoRoot = '',
    repoName = '',
    kind = '',
    number = null,
    url = '',
    tab = '',
    slot = 'gh:hub',
    preserveFocus = true,
    viewColumn,
    chatId = '',
    owner = 'user',
  }: OpenGithubOptions = {}): Promise<StageSlotSummary | null> => {
    if (!vscodeApi?.window?.createWebviewPanel) return null;
    const slotId = sanitizeSlotId(slot, 'gh:hub');
    const targetColumn = defaultColumn(viewColumn);
    const svc = opts.getGithubRefs?.();
    const displayRepo = repoName || (repoRoot ? path.basename(repoRoot) : 'GitHub Stage');

    const loadBundle = async (
      targetRepoRoot = repoRoot,
      targetOpts: { kind: string; number: number | null; url: string; tab: string } = { kind, number, url, tab },
    ): Promise<{
      items: GithubItemLike[];
      releases: GithubReleaseLike[];
      selectedDetail: GithubItemLike | null;
      activeTab: string;
    }> => {
      const [refRes, releases] = await Promise.all([
        svc && targetRepoRoot ? svc.query(targetRepoRoot, '').catch(() => ({ items: [] as GithubItemLike[] })) : Promise.resolve({ items: [] as GithubItemLike[] }),
        svc && targetRepoRoot && typeof svc.listReleases === 'function' ? svc.listReleases(targetRepoRoot).catch(() => [] as GithubReleaseLike[]) : Promise.resolve([] as GithubReleaseLike[]),
      ]);
      let selectedDetail: GithubItemLike | null = null;
      if (svc && targetRepoRoot && targetOpts.number) {
        selectedDetail = await svc.inspect(targetRepoRoot, { kind: targetOpts.kind || 'pr', number: targetOpts.number, url: targetOpts.url }).catch(() => null);
      } else if (refRes.items?.length) {
        const first = refRes.items.find((i) => i.kind === (targetOpts.tab === 'issues' ? 'issue' : 'pr')) || refRes.items[0];
        if (first?.number && svc) {
          selectedDetail = await svc.inspect(targetRepoRoot, { kind: first.kind, number: first.number, url: first.url }).catch(() => first);
        } else {
          selectedDetail = first || null;
        }
      }
      const activeTab = targetOpts.tab || (selectedDetail?.kind === 'issue' ? 'issues' : 'prs');
      return { items: refRes.items || [], releases: releases || [], selectedDetail, activeTab };
    };

    const bundle = await loadBundle();
    const existing = slots.get(slotId);
    if (existing && existing.kind === 'github') {
      existing.title = `${displayRepo} · GitHub`;
      existing.repoName = displayRepo;
      existing.target = url || (number ? `#${number}` : repoRoot);
      existing.repoRoot = repoRoot;
      existing.updatedAt = Date.now();
      if (chatId) existing.chatId = chatId;
      existing.panel.title = existing.title;
      existing.panel.webview.postMessage({ type: 'githubStageData', repoName: displayRepo, ...bundle });
      existing.panel.reveal(targetColumn, preserveFocus);
      return summarize(existing);
    }

    if (existing) {
      slots.delete(slotId);
      try { existing.panel.dispose(); } catch {}
    } else {
      evictIfFull(slotId);
    }

    const mediaUri = opts.extensionUri && vscodeApi.Uri?.joinPath
      ? vscodeApi.Uri.joinPath(opts.extensionUri, 'media')
      : null;
    const ghDevRoot = devScriptRoot();
    const panel = vscodeApi.window.createWebviewPanel(
      'aiChatPanel.githubStage',
      `${displayRepo} · GitHub`,
      { viewColumn: targetColumn, preserveFocus },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [mediaUri, ghDevRoot && vscodeApi.Uri?.file ? vscodeApi.Uri.file(ghDevRoot) : null].filter(Boolean) },
    );
    const assetUri = (...segs: string[]): string => (mediaUri && panel.webview.asWebviewUri && vscodeApi.Uri?.joinPath
      ? String(panel.webview.asWebviewUri(vscodeApi.Uri.joinPath(mediaUri, ...segs)))
      : '');
    const scriptUri = (name: string): string => {
      const dev = resolveMediaScriptPath(name);
      return dev && !dev.packaged && panel.webview.asWebviewUri && vscodeApi.Uri?.file ? String(panel.webview.asWebviewUri(vscodeApi.Uri.file(dev.file))) : assetUri(name);
    };
    panel.webview.html = renderGithubStageHtml({
      cspSource: panel.webview.cspSource || '',
      githubViewCssUri: assetUri('github-view.css'),
      githubViewJsUri: scriptUri('github-view.js'),
      repoName: displayRepo,
      ...bundle,
    });
    const now = Date.now();
    const record: StageSlotRecord = {
      slot: slotId,
      kind: 'github',
      title: `${displayRepo} · GitHub`,
      repoName: displayRepo,
      target: url || (number ? `#${number}` : repoRoot),
      repoRoot,
      port: 0,
      chatId,
      owner,
      revision: 1,
      createdAt: now,
      updatedAt: now,
      panel,
    };
    panel.webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'selectItem' && svc && record.repoRoot && typeof msg.number === 'number') {
        const detail = await svc.inspect(record.repoRoot, {
          kind: typeof msg.kind === 'string' && msg.kind ? msg.kind : 'pr',
          number: msg.number,
          url: typeof msg.url === 'string' ? msg.url : '',
        }).catch(() => null);
        if (detail) panel.webview.postMessage({ type: 'githubStageDetail', detail });
      } else if (msg.type === 'refresh' && svc && record.repoRoot) {
        await svc.refresh(record.repoRoot).catch(() => {});
        const refreshed = await loadBundle(record.repoRoot, { kind: '', number: null, url: '', tab: '' });
        panel.webview.postMessage({ type: 'githubStageData', repoName: record.repoName || displayRepo, ...refreshed });
      } else if (msg.type === 'openExternal' && typeof msg.url === 'string' && /^https?:\/\//i.test(msg.url) && vscodeApi.Uri) {
        void vscodeApi.env?.openExternal?.(vscodeApi.Uri.parse(msg.url));
      } else if (msg.type === 'fetchGithubImage' && typeof msg.url === 'string') {
        const dataUrl = await fetchGithubImageDataUrl(msg.url, { cwd: record.repoRoot || process.cwd() }).catch(() => '');
        panel.webview.postMessage({ type: 'githubImageData', requestId: msg.requestId, url: msg.url, dataUrl });
      } else if (msg.type === 'quoteToChat' && msg.text) {
        opts.onQuoteToChat?.({
          chatId: record.chatId,
          text: String(msg.text),
          sourceLabel: String(msg.sourceLabel || 'GitHub'),
          sourceUrl: String(msg.sourceUrl || ''),
          kind: typeof msg.kind === 'string' && msg.kind ? msg.kind : 'github',
          number: typeof msg.number === 'number' ? msg.number : null,
          focusComposer: Boolean(msg.focusComposer),
        });
      }
    });
    trackPanel(record);
    return summarize(record);
  };

  const close = (slotId: string, { requesterOwner = '', isWorker = false }: CloseSlotOptions = {}): CloseSlotResult => {
    const key = String(slotId || '').trim();
    const rec = slots.get(key);
    if (!rec) return { closed: false, reason: 'not_found' };
    if (isWorker && (!requesterOwner || rec.owner !== requesterOwner)) {
      return { closed: false, reason: 'forbidden' };
    }
    slots.delete(key);
    try { rec.panel.dispose(); } catch {}
    return { closed: true, slot: key, kind: rec.kind };
  };

  const list = (): StageSlotSummary[] => [...slots.values()].map(summarize);

  const dispose = (): void => {
    for (const rec of slots.values()) {
      try { rec.panel.dispose(); } catch {}
    }
    slots.clear();
  };

  // Backwards-compatible adapter for existing this.deps.livePreview callers.
  const asLivePreviewAdapter = (): LivePreviewAdapter => ({
    open: (args?: OpenWebOptions) => Boolean(openWeb(args)),
    isOpen: () => [...slots.values()].some((r) => r.kind === 'web'),
    currentUrl: () => {
      const webs = [...slots.values()].filter((r) => r.kind === 'web').sort((a, b) => b.updatedAt - a.updatedAt);
      return webs[0]?.target || '';
    },
    dispose,
  });

  return {
    openWeb,
    openCad,
    updateCadIfOpen,
    openGithub,
    close,
    list,
    dispose,
    asLivePreviewAdapter,
  };
}

module.exports = {
  MAX_STAGE_SLOTS,
  renderCadStageHtml,
  renderGithubStageHtml,
  createStageManager,
};
