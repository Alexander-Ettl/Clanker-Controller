'use strict';

// Multi-slot Stage Manager for Clanker Controller's center VS Code editor canvas.
// Keeps the narrow portrait sidebar rail 100% self-sufficient (iPhone-ready) while letting users
// and guarded agents project big-screen interactive 3D/2D CAD models, multi-port loopback web
// previews, and a native GitHub PR/Issue/Release viewer with select-to-quote onto the center canvas.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isLoopbackHttpUrl, redactPreviewUrl, renderLivePreviewHtml } = require('./live-preview.js');

const MAX_STAGE_SLOTS = 4;

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeScriptJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function makeNonce() {
  return crypto.randomBytes(16).toString('base64');
}

function sanitizeSlotId(raw, fallback) {
  const clean = String(raw || '').trim().replace(/[^a-zA-Z0-9._:-]+/g, '-').slice(0, 64);
  return clean || fallback;
}

/** Minimal, safe HTML shell for the Big-Screen CAD / 2D Stage reusing media/cad-viewer.js. */
function renderCadStageHtml({
  cspSource = '',
  styleUri = '',
  cadParsersUri = '',
  cadViewerUri = '',
  occtJsUri = '',
  occtWasmUri = '',
  model = {},
  upAxis = 'z',
  autoOrient = true,
  programOrientations = {},
  revision = 1,
} = {}) {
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
    revision,
    occtJsUri,
    occtWasmUri,
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${title} — Clanker Stage</title>
${styleUri ? `<link rel="stylesheet" href="${escapeHtml(styleUri)}">` : ''}
<style>
  html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; background: var(--vscode-editor-background, #141519); color: var(--vscode-foreground, #e5e7eb); --stage-font: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-family: var(--stage-font); }
  .cad-stage-root { display: flex; flex-direction: column; height: 100%; width: 100%; }
  .cad-stage-bar {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 8px 14px; border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.18));
    background: var(--vscode-editorWidget-background, rgba(128,128,128,0.06));
    flex-shrink: 0;
  }
  .cad-stage-ident { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .cad-stage-badge {
    font: 600 10px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.06em; text-transform: uppercase;
    padding: 3px 7px; border-radius: 999px;
    border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
    color: var(--vscode-descriptionForeground, #9ca3af);
  }
  .cad-stage-title { font: 600 13px/1.3 var(--stage-font); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cad-stage-rev {
    font: 500 11px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums;
    color: var(--vscode-descriptionForeground, #9ca3af);
    padding: 2px 6px; border-radius: 6px; background: rgba(128,128,128,0.12);
  }
  .cad-stage-actions { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .cad-stage-btn {
    appearance: none; height: 26px; padding: 0 10px; border-radius: 7px; cursor: pointer;
    border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.24));
    background: transparent; color: inherit; font: 500 11.5px/1 var(--stage-font);
    transition: background 0.14s ease, border-color 0.14s ease;
  }
  .cad-stage-btn:hover { background: rgba(128,128,128,0.12); }
  .cad-stage-btn.is-primary {
    border-color: var(--vscode-focusBorder, #0ea5e9);
    background: color-mix(in srgb, var(--vscode-focusBorder, #0ea5e9) 14%, transparent);
  }
  .cad-stage-canvas { position: relative; flex: 1 1 auto; min-height: 0; display: flex; }
  .cad-stage-canvas > * { flex: 1 1 auto; width: 100%; height: 100%; min-height: 0; }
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
        <span class="cad-stage-badge">CAD Stage</span>
        <span class="cad-stage-title" id="cadStageTitle">${title}</span>
        <span class="cad-stage-rev" id="cadStageRev">rev ${Number(revision) || 1}</span>
      </div>
      <div class="cad-stage-actions">
        <button type="button" class="cad-stage-btn" id="cadReloadBtn" title="Reload model from disk">Reload</button>
        <button type="button" class="cad-stage-btn" id="cadFileBtn" title="Open file in editor">Open file</button>
        <button type="button" class="cad-stage-btn is-primary" id="cadQuoteBtn" title="Send current view snapshot to Clanker chat">Send view to chat</button>
      </div>
    </header>
    <main class="cad-stage-canvas" id="cadStageCanvas">
      <div class="cad-stage-empty" id="cadStageEmpty">Loading interactive 3D/2D Stage…</div>
    </main>
  </div>
  ${cadParsersUri ? `<script nonce="${nonce}" src="${escapeHtml(cadParsersUri)}"></script>` : ''}
  ${cadViewerUri ? `<script nonce="${nonce}" src="${escapeHtml(cadViewerUri)}"></script>` : ''}
  <script nonce="${nonce}">
    const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage() {} };
    const INIT = ${initPayload};
    if (INIT.occtJsUri) window.__CLANKER_OCCT_JS__ = INIT.occtJsUri;
    if (INIT.occtWasmUri) window.__CLANKER_OCCT_WASM__ = INIT.occtWasmUri;
    const canvasEl = document.getElementById('cadStageCanvas');
    const titleEl = document.getElementById('cadStageTitle');
    const revEl = document.getElementById('cadStageRev');
    let currentModel = INIT.model || {};
    let currentRev = Number(INIT.revision) || 1;
    let viewport = null;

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
      titleEl.textContent = model.name || 'CAD Stage';
      revEl.textContent = 'rev ' + currentRev;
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
        initialCamera: prevCam,
        sourceHint: model.sourceHint || '',
        onAttachView: (snap) => vscode.postMessage({ type: 'attachCadView', path: model.filePath || '', name: model.name || 'Model', snap }),
        onAnswerSelection: (cad) => vscode.postMessage({ type: 'quoteCadSelection', path: model.filePath || '', name: model.name || 'Model', cad }),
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
    });
    mountModel(currentModel, currentRev);
  </script>
</body>
</html>`;
}

/** Calm, Liquid Glass Native GitHub Stage with PRs, Issues, Releases, and Select-to-Quote into Clanker. */
function renderGithubStageHtml({
  cspSource = '',
  repoName = 'GitHub Stage',
  items = [],
  releases = [],
  selectedDetail = null,
  activeTab = 'prs',
} = {}) {
  const nonce = makeNonce();
  const csp = cspSource
    ? `default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';`
    : `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';`;
  const payload = escapeScriptJson({ repoName, items, releases, selectedDetail, activeTab });

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${escapeHtml(repoName)} — GitHub Stage</title>
<style>
  :root {
    --gh-font: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --gh-bg: var(--vscode-editor-background, #141519);
    --gh-surface: var(--vscode-editorWidget-background, rgba(255,255,255,0.035));
    --gh-fg: var(--vscode-foreground, #e5e7eb);
    --gh-muted: var(--vscode-descriptionForeground, #9ca3af);
    --gh-border: var(--vscode-panel-border, rgba(128,128,128,0.18));
    --gh-accent: var(--vscode-textLink-foreground, #3b82f6);
    --gh-open: #22c55e;
    --gh-merged: #a855f7;
    --gh-closed: #ef4444;
  }
  body.vscode-light {
    --gh-bg: var(--vscode-editor-background, #f6f6f7);
    --gh-surface: var(--vscode-editorWidget-background, #ffffff);
    --gh-fg: var(--vscode-foreground, #111827);
    --gh-muted: var(--vscode-descriptionForeground, #6b7280);
    --gh-border: var(--vscode-panel-border, rgba(15,23,42,0.1));
    --gh-accent: var(--vscode-textLink-foreground, #0969da);
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; padding: 0; background: var(--gh-bg); color: var(--gh-fg); font: 400 13px/1.5 var(--gh-font); }
  .gh-app { display: flex; flex-direction: column; height: 100%; }
  .gh-top {
    display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;
    padding: 9px 16px; border-bottom: 1px solid var(--gh-border); background: var(--gh-surface);
  }
  .gh-brand { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .gh-repo { font: 600 13px/1.2 var(--gh-font); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .gh-tabs {
    display: inline-flex; padding: 2px; border-radius: 8px; border: 1px solid var(--gh-border);
    background: color-mix(in srgb, var(--gh-fg) 4%, transparent);
  }
  .gh-tab {
    appearance: none; border: 0; background: transparent; color: var(--gh-muted); cursor: pointer;
    padding: 4px 10px; border-radius: 6px; font: 550 11.5px/1.2 var(--gh-font);
  }
  .gh-tab[aria-selected='true'] { background: var(--gh-surface); color: var(--gh-fg); box-shadow: 0 1px 2px rgba(0,0,0,0.12); }
  .gh-tools { display: flex; align-items: center; gap: 6px; }
  .gh-search {
    height: 27px; width: 170px; padding: 0 9px; border-radius: 7px;
    border: 1px solid var(--gh-border); background: transparent; color: var(--gh-fg); font: 400 12px var(--gh-font);
  }
  .gh-search:focus { outline: none; border-color: var(--gh-accent); }
  .gh-btn {
    appearance: none; height: 27px; padding: 0 10px; border-radius: 7px; cursor: pointer;
    border: 1px solid var(--gh-border); background: transparent; color: var(--gh-fg); font: 500 11.5px/1 var(--gh-font);
  }
  .gh-btn:hover { background: color-mix(in srgb, var(--gh-fg) 8%, transparent); }
  .gh-btn.is-accent { color: var(--gh-accent); border-color: color-mix(in srgb, var(--gh-accent) 36%, var(--gh-border)); }
  .gh-main { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: 265px minmax(0, 1fr); }
  @media (max-width: 680px) {
    .gh-main { grid-template-columns: 1fr; grid-template-rows: 190px minmax(0, 1fr); }
    .gh-list { border-right: 0 !important; border-bottom: 1px solid var(--gh-border); }
  }
  .gh-list { overflow-y: auto; border-right: 1px solid var(--gh-border); padding: 8px; display: flex; flex-direction: column; gap: 3px; }
  .gh-item {
    appearance: none; width: 100%; text-align: left; border: 1px solid transparent; border-radius: 8px;
    background: transparent; color: var(--gh-fg); padding: 8px 10px; cursor: pointer;
    display: flex; flex-direction: column; gap: 3px; transition: background 0.12s ease;
  }
  .gh-item:hover { background: color-mix(in srgb, var(--gh-fg) 5%, transparent); }
  .gh-item.is-active { background: color-mix(in srgb, var(--gh-accent) 11%, transparent); border-color: color-mix(in srgb, var(--gh-accent) 28%, transparent); }
  .gh-item-top { display: flex; align-items: center; gap: 6px; font: 550 12px/1.3 var(--gh-font); }
  .gh-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--gh-muted); }
  .gh-dot.is-open { background: var(--gh-open); }
  .gh-dot.is-merged { background: var(--gh-merged); }
  .gh-dot.is-closed { background: var(--gh-closed); }
  .gh-item-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1 1 auto; }
  .gh-item-sub { font: 450 11px/1.25 var(--gh-font); color: var(--gh-muted); font-variant-numeric: tabular-nums; display: flex; gap: 6px; }
  .gh-detail { position: relative; overflow-y: auto; padding: 18px 24px 48px; }
  .gh-detail-head { display: flex; flex-direction: column; gap: 8px; padding-bottom: 14px; border-bottom: 1px solid var(--gh-border); }
  .gh-detail-title-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
  .gh-detail-title { margin: 0; font: 650 17px/1.3 var(--gh-font); letter-spacing: -0.015em; }
  .gh-detail-num { color: var(--gh-muted); font-weight: 500; margin-left: 6px; font-variant-numeric: tabular-nums; }
  .gh-meta-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; font: 450 12px/1.3 var(--gh-font); color: var(--gh-muted); }
  .gh-state {
    display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 999px;
    font: 600 11px/1.3 var(--gh-font); text-transform: capitalize;
    background: color-mix(in srgb, var(--gh-fg) 8%, transparent); color: var(--gh-fg);
  }
  .gh-state.is-open { background: color-mix(in srgb, var(--gh-open) 16%, transparent); color: var(--gh-open); }
  .gh-state.is-merged { background: color-mix(in srgb, var(--gh-merged) 16%, transparent); color: var(--gh-merged); }
  .gh-state.is-closed { background: color-mix(in srgb, var(--gh-closed) 16%, transparent); color: var(--gh-closed); }
  .gh-chip { padding: 1px 7px; border-radius: 999px; font: 500 11px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace; border: 1px solid var(--gh-border); color: var(--gh-muted); }
  .gh-hint { font: 450 11px/1.3 var(--gh-font); color: var(--gh-muted); margin-top: 2px; }
  .gh-section { margin-top: 16px; }
  .gh-section-title { font: 600 11px/1.2 var(--gh-font); text-transform: uppercase; letter-spacing: 0.06em; color: var(--gh-muted); margin: 0 0 8px; }
  .gh-body {
    padding: 13px 15px; border-radius: 10px; border: 1px solid var(--gh-border); background: var(--gh-surface);
    white-space: pre-wrap; word-break: break-word; font: 400 13px/1.6 var(--gh-font);
  }
  .gh-body code { font: 500 12px ui-monospace, SFMono-Regular, Menlo, monospace; padding: 1px 4px; border-radius: 4px; background: color-mix(in srgb, var(--gh-fg) 8%, transparent); }
  .gh-files { display: flex; flex-direction: column; gap: 4px; }
  .gh-file-row { display: flex; justify-content: space-between; gap: 10px; padding: 5px 10px; border-radius: 7px; background: var(--gh-surface); border: 1px solid var(--gh-border); font: 450 12px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; }
  .gh-add { color: var(--gh-open); }
  .gh-del { color: var(--gh-closed); }
  .gh-diff {
    margin-top: 8px; padding: 10px 12px; border-radius: 9px; border: 1px solid var(--gh-border); background: var(--gh-surface);
    font: 400 11.5px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-x: auto; white-space: pre;
  }
  .gh-comments { display: flex; flex-direction: column; gap: 8px; }
  .gh-comment { padding: 11px 14px; border-radius: 10px; border: 1px solid var(--gh-border); background: var(--gh-surface); }
  .gh-comment-head { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 6px; font: 600 12px/1.2 var(--gh-font); }
  .gh-comment-time { font-weight: 400; color: var(--gh-muted); }
  .gh-comment-body { white-space: pre-wrap; word-break: break-word; }
  .gh-quote-pop {
    position: fixed; z-index: 50; display: inline-flex; align-items: center; gap: 6px;
    padding: 5px 11px; border-radius: 999px; cursor: pointer;
    border: 1px solid color-mix(in srgb, var(--gh-accent) 45%, var(--gh-border));
    background: var(--gh-fg); color: var(--gh-bg);
    font: 600 11.5px/1.2 var(--gh-font); box-shadow: 0 6px 20px rgba(0,0,0,0.28);
  }
  .gh-quote-pop[hidden] { display: none; }
  .gh-empty { padding: 28px 16px; text-align: center; color: var(--gh-muted); }
</style>
</head>
<body>
  <div class="gh-app">
    <header class="gh-top">
      <div class="gh-brand">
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
      <main class="gh-detail" id="ghDetail" aria-live="polite"></main>
    </div>
  </div>
  <button type="button" class="gh-quote-pop" id="ghQuotePop" hidden>Quote to Clanker</button>
  <script nonce="${nonce}">
    const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage() {} };
    const state = Object.assign({ repoName: 'GitHub Stage', items: [], releases: [], selectedDetail: null, activeTab: 'prs', query: '' }, ${payload});
    const listEl = document.getElementById('ghList');
    const detailEl = document.getElementById('ghDetail');
    const searchEl = document.getElementById('ghSearch');
    const extBtn = document.getElementById('ghExternalBtn');
    const quotePop = document.getElementById('ghQuotePop');
    const repoEl = document.getElementById('ghRepoName');
    let pendingQuoteText = '';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const fmtDate = (iso) => {
      if (!iso) return '';
      try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }
      catch { return String(iso).slice(0, 10); }
    };
    const stateCls = (st) => {
      const s = String(st || '').toLowerCase();
      return s === 'merged' ? 'is-merged' : s === 'closed' ? 'is-closed' : 'is-open';
    };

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
          return '<button type="button" class="gh-item' + (key === activeKey ? ' is-active' : '') + '" data-kind="release" data-tag="' + esc(row.tagName) + '">'
            + '<span class="gh-item-top"><span class="gh-dot is-open"></span><span class="gh-item-title">' + esc(row.name || row.tagName) + '</span></span>'
            + '<span class="gh-item-sub"><span>' + esc(row.tagName) + '</span>' + (row.publishedAt ? '<span>' + esc(fmtDate(row.publishedAt)) + '</span>' : '') + '</span></button>';
        }
        const key = row.kind + ':' + row.number;
        const diff = row.kind === 'pr' && (row.additions || row.deletions) ? '<span class="gh-add">+' + row.additions + '</span><span class="gh-del">-' + row.deletions + '</span>' : '';
        return '<button type="button" class="gh-item' + (key === activeKey ? ' is-active' : '') + '" data-kind="' + esc(row.kind) + '" data-number="' + esc(row.number) + '" data-url="' + esc(row.url || '') + '">'
          + '<span class="gh-item-top"><span class="gh-dot ' + stateCls(row.state) + '"></span><span class="gh-item-title">' + esc(row.title) + '</span></span>'
          + '<span class="gh-item-sub"><span>#' + esc(row.number) + '</span>' + (row.author ? '<span>@' + esc(row.author) + '</span>' : '') + diff + '</span></button>';
      }).join('');
    }

    function renderDetail() {
      const d = state.selectedDetail;
      extBtn.hidden = !(d && d.url);
      if (!d) {
        detailEl.innerHTML = '<div class="gh-empty">Select a PR, issue, or release on the left.<br>Highlight any text to quote it straight into Clanker.</div>';
        return;
      }
      if (d.kind === 'release') {
        detailEl.innerHTML = '<div class="gh-detail-head"><div class="gh-detail-title-row"><h1 class="gh-detail-title">' + esc(d.name || d.tagName) + '<span class="gh-detail-num">' + esc(d.tagName) + '</span></h1><button type="button" class="gh-btn is-accent" id="ghQuoteWholeBtn">Quote release</button></div><div class="gh-meta-row">' + (d.isLatest ? '<span class="gh-state is-open">Latest</span>' : '') + (d.publishedAt ? '<span>Published ' + esc(fmtDate(d.publishedAt)) + '</span>' : '') + '</div><div class="gh-hint">Select any text below to send a quote directly into Clanker chat.</div></div><div class="gh-section"><div class="gh-body">' + esc(d.body || 'No release notes.') + '</div></div>';
      } else {
        const branch = d.kind === 'pr' && d.headRefName ? '<span class="gh-chip">' + esc(d.headRefName) + ' → ' + esc(d.baseRefName || 'main') + '</span>' : '';
        const labels = (d.labels || []).map((l) => '<span class="gh-chip">' + esc(l) + '</span>').join('');
        const checks = Array.isArray(d.checks) && d.checks.length
          ? '<div class="gh-section"><h2 class="gh-section-title">Checks</h2><div class="gh-meta-row">' + d.checks.map((c) => '<span class="gh-chip">' + esc((c.conclusion || c.state || '').toLowerCase() === 'success' ? '✓ ' : '• ') + esc(c.name) + '</span>').join('') + '</div></div>'
          : '';
        const files = Array.isArray(d.files) && d.files.length
          ? '<div class="gh-section"><h2 class="gh-section-title">Changed files (' + d.files.length + ')</h2><div class="gh-files">' + d.files.slice(0, 20).map((f) => '<div class="gh-file-row"><span>' + esc(f.path) + '</span><span><span class="gh-add">+' + (f.additions || 0) + '</span> <span class="gh-del">-' + (f.deletions || 0) + '</span></span></div>').join('') + '</div></div>'
          : '';
        const comments = Array.isArray(d.comments) && d.comments.length
          ? '<div class="gh-section"><h2 class="gh-section-title">Discussion (' + d.comments.length + ')</h2><div class="gh-comments">' + d.comments.map((c) => '<article class="gh-comment"><div class="gh-comment-head"><span>@' + esc(c.author || 'unknown') + '</span><span class="gh-comment-time">' + esc(fmtDate(c.createdAt)) + '</span></div><div class="gh-comment-body">' + esc(c.body || '') + '</div></article>').join('') + '</div></div>'
          : '';
        const diff = d.diff
          ? '<details class="gh-section"><summary class="gh-section-title" style="cursor:pointer">Unified diff</summary><pre class="gh-diff">' + esc(d.diff) + '</pre></details>'
          : '';
        detailEl.innerHTML = '<div class="gh-detail-head"><div class="gh-detail-title-row"><h1 class="gh-detail-title">' + esc(d.title) + '<span class="gh-detail-num">#' + esc(d.number) + '</span></h1><button type="button" class="gh-btn is-accent" id="ghQuoteWholeBtn">Quote #' + esc(d.number) + '</button></div><div class="gh-meta-row"><span class="gh-state ' + stateCls(d.state) + '">' + esc(d.isDraft ? 'Draft' : d.state || 'Open') + '</span>' + (d.author ? '<span>by @' + esc(d.author) + '</span>' : '') + branch + labels + '</div><div class="gh-hint">Highlight any text below to quote it straight into Clanker.</div></div>'
          + '<div class="gh-section"><div class="gh-body">' + esc(d.body || 'No description provided.') + '</div></div>'
          + checks + files + comments + diff;
      }
      document.getElementById('ghQuoteWholeBtn')?.addEventListener('click', () => {
        const label = d.kind === 'release' ? ('Release ' + d.tagName) : ((d.kind === 'pr' ? 'PR #' : 'Issue #') + d.number + ': ' + d.title);
        const snippet = [label, d.url, (d.body || '').slice(0, 600)].filter(Boolean).join('\\n');
        vscode.postMessage({ type: 'quoteToChat', text: snippet, sourceLabel: label, sourceUrl: d.url || '', kind: d.kind, number: d.number || null });
      });
    }

    function hideQuotePop() {
      quotePop.hidden = true;
      pendingQuoteText = '';
    }

    function updateSelectionQuote() {
      const sel = window.getSelection?.();
      const text = sel ? sel.toString().trim() : '';
      if (!text || text.length < 2 || !sel.rangeCount || !detailEl.contains(sel.anchorNode)) {
        hideQuotePop();
        return;
      }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) { hideQuotePop(); return; }
      pendingQuoteText = text.slice(0, 2000);
      quotePop.hidden = false;
      const top = Math.max(8, rect.top - 36);
      const left = Math.max(12, Math.min(window.innerWidth - 150, rect.left + rect.width / 2 - 64));
      quotePop.style.top = top + 'px';
      quotePop.style.left = left + 'px';
    }

    quotePop.addEventListener('mousedown', (e) => e.preventDefault());
    quotePop.addEventListener('click', () => {
      if (!pendingQuoteText) return;
      const d = state.selectedDetail;
      const sourceLabel = d ? (d.kind === 'release' ? ('Release ' + d.tagName) : ((d.kind === 'pr' ? 'PR #' : 'Issue #') + d.number)) : 'GitHub';
      vscode.postMessage({
        type: 'quoteToChat',
        text: pendingQuoteText,
        sourceLabel,
        sourceUrl: d?.url || '',
        kind: d?.kind || 'github',
        number: d?.number || null,
      });
      hideQuotePop();
      window.getSelection?.()?.removeAllRanges?.();
    });

    detailEl.addEventListener('mouseup', () => setTimeout(updateSelectionQuote, 10));
    detailEl.addEventListener('keyup', () => setTimeout(updateSelectionQuote, 10));
    document.addEventListener('selectionchange', () => {
      if (!window.getSelection?.()?.toString().trim()) hideQuotePop();
    });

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
      }
    });

    renderTabs();
    renderList();
    renderDetail();
  </script>
</body>
</html>`;
}

/**
 * Multi-slot Stage Manager owning VS Code center editor panels (web previews, interactive CAD,
 * and native GitHub Stage). Enforces preserveFocus, bounded slot eviction, and ownership guardrails.
 */
function createStageManager(vscodeApi, opts = {}) {
  const slots = new Map(); // slotId -> { slot, kind, title, target, port, chatId, owner, revision, createdAt, updatedAt, panel }
  const maxSlots = Math.max(1, Number(opts.maxSlots) || MAX_STAGE_SLOTS);

  const defaultColumn = (viewColumn) => viewColumn || vscodeApi?.ViewColumn?.One || 1;

  const evictIfFull = (incomingSlot) => {
    if (slots.has(incomingSlot) || slots.size < maxSlots) return;
    let oldest = null;
    for (const rec of slots.values()) {
      if (!oldest || rec.updatedAt < oldest.updatedAt) oldest = rec;
    }
    if (oldest) {
      slots.delete(oldest.slot);
      try { oldest.panel.dispose(); } catch {}
    }
  };

  const trackPanel = (record) => {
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
  } = {}) => {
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
      if (msg?.type === 'openExternal' && isLoopbackHttpUrl(msg.url)) {
        void vscodeApi.env?.openExternal?.(vscodeApi.Uri.parse(msg.url));
      }
    });
    const now = Date.now();
    const record = { slot: slotId, kind: 'web', title, target: url, port, chatId, owner, revision: 1, createdAt: now, updatedAt: now, panel };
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
  } = {}) => {
    if (!vscodeApi?.window?.createWebviewPanel || !filePath) return null;
    const slotId = sanitizeSlotId(slot, 'cad:primary');
    const targetColumn = defaultColumn(viewColumn);
    const resolved = uri ? { uri, name: name || path.basename(filePath), ext, size, path: filePath }
      : (opts.resolveCadFile ? await opts.resolveCadFile(filePath) : null);
    if (!resolved || !resolved.uri) return null;

    const modelName = resolved.name || name || path.basename(filePath);
    const model = {
      uri: resolved.uri,
      name: modelName,
      filePath: resolved.path || filePath,
      ext: resolved.convertedFormat || resolved.ext || ext || path.extname(filePath).slice(1).toLowerCase(),
      size: resolved.size || size || 0,
      sourceHint,
    };

    const existing = slots.get(slotId);
    if (existing && existing.kind === 'cad') {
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
    const localResourceRoots = [mediaUri].filter(Boolean);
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
    const assetUri = (...segs) => (mediaUri && webview.asWebviewUri ? String(webview.asWebviewUri(vscodeApi.Uri.joinPath(mediaUri, ...segs))) : '');
    const cadSettings = opts.getCadSettings?.() || {};
    webview.html = renderCadStageHtml({
      cspSource: webview.cspSource || '',
      styleUri: assetUri('style.css'),
      cadParsersUri: assetUri('cad-parsers.js'),
      cadViewerUri: assetUri('cad-viewer.js'),
      occtJsUri: assetUri('vendor', 'occt-import-js', 'occt-import-js.js'),
      occtWasmUri: assetUri('vendor', 'occt-import-js', 'occt-import-js.wasm'),
      model,
      upAxis: cadSettings.upAxis || 'z',
      autoOrient: cadSettings.autoOrient !== false,
      programOrientations: cadSettings.programOrientations || {},
      revision: 1,
    });
    webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'openFile' && msg.path) {
        opts.onOpenFile?.(msg.path);
      } else if (msg.type === 'reloadCad' && msg.path) {
        await openCad({ filePath: msg.path, slot: slotId, preserveFocus: true, viewColumn: panel.viewColumn, chatId: record.chatId, owner: record.owner });
      } else if (msg.type === 'attachCadView') {
        opts.onAttachCadView?.({ chatId: record.chatId, path: msg.path || record.target, name: msg.name || record.title, snap: msg.snap || null });
      } else if (msg.type === 'quoteCadSelection') {
        const cad = msg.cad || {};
        const nameLabel = msg.name || record.title;
        const summary = [
          `CAD Stage (${nameLabel}${cad.format ? ` · ${cad.format}` : ''})`,
          Array.isArray(cad.point) ? `Point: (${cad.point.map((n) => Number(n).toFixed(2)).join(', ')})` : '',
          cad.view ? `View: ${cad.view}` : '',
          cad.bounds ? `Bounds: ${cad.bounds}` : '',
          cad.note || '',
        ].filter(Boolean).join(' · ');
        opts.onQuoteToChat?.({ chatId: record.chatId, text: summary, sourceLabel: `${nameLabel} (CAD Stage)`, filePath: msg.path || record.target, kind: 'cad' });
      }
    });
    const now = Date.now();
    const record = { slot: slotId, kind: 'cad', title: modelName, target: model.filePath, port: 0, chatId, owner, revision: 1, createdAt: now, updatedAt: now, panel };
    trackPanel(record);
    return summarize(record);
  };

  const updateCadIfOpen = async (update) => {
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
  } = {}) => {
    if (!vscodeApi?.window?.createWebviewPanel) return null;
    const slotId = sanitizeSlotId(slot, 'gh:hub');
    const targetColumn = defaultColumn(viewColumn);
    const svc = opts.getGithubRefs?.();
    const displayRepo = repoName || (repoRoot ? path.basename(repoRoot) : 'GitHub Stage');

    const loadBundle = async (targetRepoRoot = repoRoot, targetOpts = { kind, number, url, tab }) => {
      const [refRes, releases] = await Promise.all([
        svc && targetRepoRoot ? svc.query(targetRepoRoot, '').catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
        svc && targetRepoRoot && typeof svc.listReleases === 'function' ? svc.listReleases(targetRepoRoot).catch(() => []) : Promise.resolve([]),
      ]);
      let selectedDetail = null;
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

    const panel = vscodeApi.window.createWebviewPanel(
      'aiChatPanel.githubStage',
      `${displayRepo} · GitHub`,
      { viewColumn: targetColumn, preserveFocus },
      { enableScripts: true, retainContextWhenHidden: true },
    );
    panel.webview.html = renderGithubStageHtml({
      cspSource: panel.webview.cspSource || '',
      repoName: displayRepo,
      ...bundle,
    });
    const now = Date.now();
    const record = {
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
      if (msg.type === 'selectItem' && svc && record.repoRoot && msg.number) {
        const detail = await svc.inspect(record.repoRoot, { kind: msg.kind || 'pr', number: msg.number, url: msg.url || '' }).catch(() => null);
        if (detail) panel.webview.postMessage({ type: 'githubStageDetail', detail });
      } else if (msg.type === 'refresh' && svc && record.repoRoot) {
        await svc.refresh(record.repoRoot).catch(() => {});
        const refreshed = await loadBundle(record.repoRoot, { kind: '', number: null, url: '', tab: '' });
        panel.webview.postMessage({ type: 'githubStageData', repoName: record.repoName || displayRepo, ...refreshed });
      } else if (msg.type === 'openExternal' && typeof msg.url === 'string' && /^https?:\/\//i.test(msg.url)) {
        void vscodeApi.env?.openExternal?.(vscodeApi.Uri.parse(msg.url));
      } else if (msg.type === 'quoteToChat' && msg.text) {
        opts.onQuoteToChat?.({
          chatId: record.chatId,
          text: String(msg.text),
          sourceLabel: String(msg.sourceLabel || 'GitHub'),
          sourceUrl: String(msg.sourceUrl || ''),
          kind: msg.kind || 'github',
          number: msg.number || null,
        });
      }
    });
    trackPanel(record);
    return summarize(record);
  };

  const close = (slotId, { requesterOwner = '', isWorker = false } = {}) => {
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

  const list = () => [...slots.values()].map(summarize);

  const dispose = () => {
    for (const rec of slots.values()) {
      try { rec.panel.dispose(); } catch {}
    }
    slots.clear();
  };

  const summarize = (rec) => ({
    slot: rec.slot,
    kind: rec.kind,
    title: rec.title,
    target: rec.target,
    chatId: rec.chatId,
    owner: rec.owner,
    revision: rec.revision,
    updatedAt: rec.updatedAt,
  });

  // Backwards-compatible adapter for existing this.deps.livePreview callers.
  const asLivePreviewAdapter = () => ({
    open: (args) => Boolean(openWeb(args)),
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
