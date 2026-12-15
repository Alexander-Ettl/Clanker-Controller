'use strict';

const crypto = require('node:crypto');
const net = require('node:net');

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const CAD_VIEW_LINE_RE = /\bview:\s*(https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/[^\s"'<>]+)/gi;
const CAD_JSON_URL_RE = /"url"\s*:\s*"(https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/[^"]+)"/gi;
const SERVER_READY_URL_RE = /\b(?:local|server|listening|running|serving|preview|open|ready|url|viewer|studio)\b[^\n\r]{0,48}?(https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+(?:\/[^\s"'<>)\]]*)?)/gi;
const VIDEO_STUDIO_RE = /\b(?:remotion(?:\s+studio)?|hyperframes(?:\s+(?:studio|preview))?|agentcut)\b/i;
const NON_UI_LINE_RE = /language server|\/api\/|\/v[0-9]+\/|\/graphql\b|\/health\b|\/metrics\b|\bcurl\s|\bwget\s|\bjsonrpc\b|\bmcp\b/i;
const NON_UI_EXT_RE = /\.(?:json|js|mjs|cjs|css|map|wasm|xml|txt|log)$/i;

/** Strict loopback-only check so privileged preview webviews never load remote or non-HTTP origins. */
function isLoopbackHttpUrl(raw) {
  if (typeof raw !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]' && host !== '::1') return false;
  const port = Number(parsed.port);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/** Strips query tokens from a preview URL for display while keeping host, port, and path. */
function redactPreviewUrl(raw) {
  try {
    const parsed = new URL(raw);
    if (parsed.searchParams.has('token')) parsed.searchParams.delete('token');
    const pathPart = parsed.pathname === '/' && !parsed.search ? '' : `${parsed.pathname}${parsed.search}`;
    return `${parsed.host}${pathPart}`;
  } catch {
    return String(raw || '');
  }
}

function cleanTitle(raw, fallback) {
  const trimmed = String(raw || '').replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed.slice(0, 72) : fallback;
}

function extractCadBuildTitle(output) {
  const built = /\bbuilt\s+([^\s:]+(?:::[^\s]+)?)/i.exec(output);
  if (built) {
    const label = built[1].includes('::') ? built[1].split('::').pop() : built[1];
    return cleanTitle(`CAD · ${label}`, 'Live CAD Viewer');
  }
  return 'Live CAD Viewer';
}

function createPreviewTracker() {
  return {
    byId: new Map(),
    lastCadBase: null,
    lastCadUrl: '',
    lastCadTitle: 'Live CAD Viewer',
  };
}

function rememberCadUrl(tracker, url, title = 'Live CAD Viewer') {
  if (!tracker || !isLoopbackHttpUrl(url)) return null;
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  const idMatch = UUID_RE.exec(parsed.pathname);
  const modelId = idMatch ? idMatch[0].toLowerCase() : '';
  const token = parsed.searchParams.get('token') || '';
  tracker.lastCadBase = { origin: parsed.origin, token };
  tracker.lastCadUrl = url;
  tracker.lastCadTitle = title || tracker.lastCadTitle || 'Live CAD Viewer';
  if (modelId) {
    tracker.byId.set(modelId, { url, title: tracker.lastCadTitle, modelId });
  }
  return { url, displayUrl: redactPreviewUrl(url), title: tracker.lastCadTitle, kind: 'cad', modelId };
}

/**
 * Inspects a finished tool event and returns a live preview descriptor when the tool opened,
 * updated, or launched a local CAD viewer or local web preview server.
 */
function detectLivePreview(event, tracker = null) {
  if (!event || event.error) return null;
  const name = String(event.name || '');
  const command = String(event.command || '');
  const output = typeof event.output === 'string' ? event.output : '';

  // 1. text-to-cad `view: http://127.0.0.1:PORT/UUID?token=...` lines (take the latest one in the output).
  let lastCadView = null;
  CAD_VIEW_LINE_RE.lastIndex = 0;
  for (let match; (match = CAD_VIEW_LINE_RE.exec(output));) {
    const candidate = match[1].replace(/[.,;)]+$/, '');
    if (isLoopbackHttpUrl(candidate)) lastCadView = candidate;
  }
  if (lastCadView) {
    const title = extractCadBuildTitle(output);
    const entry = tracker
      ? rememberCadUrl(tracker, lastCadView, title)
      : { url: lastCadView, displayUrl: redactPreviewUrl(lastCadView), title, kind: 'cad', modelId: (UUID_RE.exec(lastCadView) || [''])[0].toLowerCase() };
    return entry ? { ...entry, autoOpen: true } : null;
  }

  // 2. text-to-cad `cad viewer --json FILE` output (`"url": "http://127.0.0.1:..."`).
  if (/\bcad\b/i.test(`${name} ${command} ${output.slice(0, 400)}`)) {
    let lastJsonUrl = null;
    CAD_JSON_URL_RE.lastIndex = 0;
    for (let match; (match = CAD_JSON_URL_RE.exec(output));) {
      if (isLoopbackHttpUrl(match[1])) lastJsonUrl = match[1];
    }
    if (lastJsonUrl) {
      const entry = tracker
        ? rememberCadUrl(tracker, lastJsonUrl, 'Live CAD Viewer')
        : { url: lastJsonUrl, displayUrl: redactPreviewUrl(lastJsonUrl), title: 'Live CAD Viewer', kind: 'cad', modelId: (UUID_RE.exec(lastJsonUrl) || [''])[0].toLowerCase() };
      return entry ? { ...entry, autoOpen: true } : null;
    }
  }

  // 3. MCP `cad_open` / `cad_show` tool calls (with UUID in command/output, resolved via tracker).
  if (/(?:^|__)cad_(?:open|show)$/i.test(name)) {
    const isErrorHint = /no cad viewer is open/i.test(output);
    if (isErrorHint) return null;
    const direct = /https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/[^\s"'<>]+/i.exec(output);
    if (direct && isLoopbackHttpUrl(direct[0])) {
      const entry = tracker
        ? rememberCadUrl(tracker, direct[0], 'Live CAD Viewer')
        : { url: direct[0], displayUrl: redactPreviewUrl(direct[0]), title: 'Live CAD Viewer', kind: 'cad', modelId: '' };
      return entry ? { ...entry, autoOpen: true } : null;
    }
    const idMatch = UUID_RE.exec(`${command}\n${output}`);
    const modelId = idMatch ? idMatch[0].toLowerCase() : '';
    if (modelId && tracker?.byId?.has(modelId)) {
      const cached = tracker.byId.get(modelId);
      return { url: cached.url, displayUrl: redactPreviewUrl(cached.url), title: cached.title || 'Live CAD Viewer', kind: 'cad', modelId, autoOpen: true };
    }
    if (modelId && tracker?.lastCadBase?.origin) {
      const { origin, token } = tracker.lastCadBase;
      const url = `${origin}/${modelId}${token ? `?token=${encodeURIComponent(token)}` : ''}`;
      const entry = rememberCadUrl(tracker, url, tracker.lastCadTitle || 'Live CAD Viewer');
      return entry ? { ...entry, autoOpen: true } : null;
    }
    if (tracker?.lastCadUrl && isLoopbackHttpUrl(tracker.lastCadUrl)) {
      return { url: tracker.lastCadUrl, displayUrl: redactPreviewUrl(tracker.lastCadUrl), title: tracker.lastCadTitle || 'Live CAD Viewer', kind: 'cad', modelId, autoOpen: true };
    }
    return null;
  }

  // 4. Video Studio loopback servers (Remotion Studio, HyperFrames Studio, AgentCut): auto-open with Studio badge.
  const combinedHint = `${name} ${command} ${output.slice(0, 600)}`;
  const isVideoStudio = VIDEO_STUDIO_RE.test(combinedHint);
  const studioName = /remotion/i.test(combinedHint)
    ? 'Remotion Studio'
    : /hyperframes/i.test(combinedHint)
      ? 'HyperFrames Studio'
      : /agentcut/i.test(combinedHint)
        ? 'AgentCut Studio'
        : 'Video Studio';

  // 5. General local web / dev server URLs printed by tools (Remotion Studio, HyperFrames, Astro, Vite, Next, UI Atlas, etc.).
  for (const line of output.split(/\r?\n/)) {
    if (!line || NON_UI_LINE_RE.test(line)) continue;
    SERVER_READY_URL_RE.lastIndex = 0;
    const match = SERVER_READY_URL_RE.exec(line);
    if (!match) continue;
    const candidate = match[1].replace(/[.,;)]+$/, '');
    if (!isLoopbackHttpUrl(candidate)) continue;
    try {
      const parsed = new URL(candidate);
      if (NON_UI_EXT_RE.test(parsed.pathname)) continue;
      return {
        url: candidate,
        displayUrl: redactPreviewUrl(candidate),
        title: isVideoStudio
          ? cleanTitle(`${studioName} · :${parsed.port}`, studioName)
          : cleanTitle(`Live Preview · :${parsed.port}`, 'Live Preview'),
        kind: isVideoStudio ? 'video-studio' : 'web',
        modelId: '',
        autoOpen: isVideoStudio,
      };
    } catch { /* ignore */ }
  }
  return null;
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeScriptJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function renderLivePreviewHtml({ url, displayUrl, title, kind = 'web' }) {
  const safeTarget = isLoopbackHttpUrl(url) ? url : 'about:blank';
  const nonce = crypto.randomBytes(16).toString('base64');
  const safeTitle = escapeHtml(title || 'Live Preview');
  const safeDisplay = escapeHtml(displayUrl || redactPreviewUrl(safeTarget));
  const safeUrl = escapeHtml(safeTarget);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; frame-src http://127.0.0.1:* http://localhost:* https://127.0.0.1:* https://localhost:*;">
<style>
  :root { color-scheme: light dark; }
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: var(--vscode-editor-background, #111216); color: var(--vscode-editor-foreground, #e6e8ef); font: 12px/1.3 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
  body { display: flex; flex-direction: column; }
  .bar {
    height: 36px; flex: none; display: flex; align-items: center; gap: 8px; padding: 0 10px 0 12px;
    border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
    background: var(--vscode-editorGroupHeader-tabsBackground, rgba(128,128,128,0.06));
    user-select: none;
  }
  .dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: #34d399; box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.2); }
  .title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 240px; }
  .url {
    flex: 1; min-width: 0; padding: 3px 9px; border-radius: 999px;
    border: 1px solid rgba(128,128,128,0.2); background: rgba(128,128,128,0.08);
    color: var(--vscode-descriptionForeground, inherit); font: 11px/1.4 ui-monospace, 'Cascadia Mono', Consolas, monospace;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .btn {
    height: 24px; padding: 0 9px; border-radius: 999px; border: 1px solid rgba(128,128,128,0.24);
    background: rgba(128,128,128,0.1); color: inherit; font: 500 11.5px/1 inherit; cursor: pointer;
    display: inline-flex; align-items: center; gap: 5px; flex: none;
  }
  .btn:hover { background: rgba(128,128,128,0.2); }
  .btn svg { width: 12px; height: 12px; }
  iframe { flex: 1; width: 100%; border: 0; background: #fff; }
  body.is-cad iframe { background: var(--vscode-editor-background, #111216); }
</style>
</head>
<body class="${kind === 'cad' ? 'is-cad' : ''}">
  <header class="bar">
    <span class="dot" aria-hidden="true"></span>
    <span class="title" id="title">${safeTitle}</span>
    <span class="url" id="url" title="${safeDisplay}">${safeDisplay}</span>
    <button class="btn" id="reloadBtn" type="button" title="Reload live preview">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.4-3.5L13 6M13 2.5V6H9.5"/></svg>
      <span>Reload</span>
    </button>
    <button class="btn" id="openBtn" type="button" title="Open in external browser">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5H3.5v9h9v-3M9.5 2.5h4v4M13.5 2.5 7 9"/></svg>
      <span>Browser</span>
    </button>
  </header>
  <iframe id="frame" src="${safeUrl}" allow="local-network-access; fullscreen; clipboard-read; clipboard-write" title="${safeTitle}"></iframe>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const frame = document.getElementById('frame');
    const titleEl = document.getElementById('title');
    const urlEl = document.getElementById('url');
    let currentUrl = ${escapeScriptJson(safeTarget)};
    const isLoopback = (raw) => {
      try {
        const u = new URL(String(raw || '').trim());
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
        if (u.username || u.password) return false;
        const h = u.hostname.toLowerCase();
        return (h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1') && Number(u.port) > 0;
      } catch { return false; }
    };
    document.getElementById('reloadBtn').addEventListener('click', () => {
      if (!isLoopback(currentUrl)) return;
      const target = currentUrl;
      frame.src = 'about:blank';
      setTimeout(() => { frame.src = target; }, 20);
    });
    document.getElementById('openBtn').addEventListener('click', () => {
      if (!isLoopback(currentUrl)) return;
      vscode.postMessage({ type: 'openExternal', url: currentUrl });
    });
    window.addEventListener('message', (event) => {
      if (event.source === frame.contentWindow || event.origin !== window.location.origin) return;
      const msg = event.data;
      if (!msg || msg.type !== 'navigate' || typeof msg.url !== 'string' || !isLoopback(msg.url)) return;
      currentUrl = msg.url;
      if (msg.title) titleEl.textContent = msg.title;
      if (msg.displayUrl) { urlEl.textContent = msg.displayUrl; urlEl.title = msg.displayUrl; }
      document.body.classList.toggle('is-cad', msg.kind === 'cad');
      if (frame.src !== msg.url) frame.src = msg.url;
    });
  </script>
</body>
</html>`;
}

/** Manages one reusable VS Code editor-tab live preview beside the chat (never steals focus). */
function createLivePreviewManager(vscodeApi) {
  let panel = null;
  let activePort = 0;
  let activeUrl = '';

  const open = ({ url, title = 'Live Preview', displayUrl, kind = 'web', preserveFocus = true, viewColumn }: Record<string, any> = {}) => {
    if (!vscodeApi?.window?.createWebviewPanel || !isLoopbackHttpUrl(url)) return false;
    const parsed = new URL(url);
    const port = Number(parsed.port);
    const shownUrl = displayUrl || redactPreviewUrl(url);
    const targetColumn = viewColumn || vscodeApi.ViewColumn?.One || 1;

    if (panel && activePort === port) {
      panel.title = title;
      if (activeUrl !== url) {
        activeUrl = url;
        panel.webview.postMessage({ type: 'navigate', url, displayUrl: shownUrl, title, kind });
      }
      panel.reveal(targetColumn, preserveFocus);
      return true;
    }

    if (panel) {
      const stale = panel;
      panel = null;
      try { stale.dispose(); } catch {}
    }

    const next = vscodeApi.window.createWebviewPanel(
      'aiChatPanel.livePreview',
      title,
      { viewColumn: targetColumn, preserveFocus },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        portMapping: [{ webviewPort: port, extensionHostPort: port }],
      },
    );
    panel = next;
    activePort = port;
    activeUrl = url;
    next.webview.html = renderLivePreviewHtml({ url, displayUrl: shownUrl, title, kind });
    next.webview.onDidReceiveMessage((msg) => {
      if (msg?.type === 'openExternal' && isLoopbackHttpUrl(msg.url)) {
        void vscodeApi.env?.openExternal?.(vscodeApi.Uri.parse(msg.url));
      }
    });
    next.onDidDispose(() => {
      if (panel === next) { panel = null; activePort = 0; activeUrl = ''; }
    });
    return true;
  };

  const dispose = () => {
    if (!panel) return;
    const current = panel;
    panel = null;
    activePort = 0;
    activeUrl = '';
    try { current.dispose(); } catch {}
  };

  return {
    open,
    isOpen: () => Boolean(panel),
    currentUrl: () => activeUrl,
    dispose,
  };
}

function probeTcp(host, port, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch {}
      resolve(ok);
    };
    const socket = net.createConnection({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/**
 * Fast, side-effect-free loopback TCP liveness check (<2ms on localhost).
 * Returns true iff a local server is actually accepting connections on the URL's host:port.
 */
async function probeLoopbackLive(rawUrl, { timeoutMs = 350 } = {}) {
  if (!isLoopbackHttpUrl(rawUrl)) return false;
  let parsed;
  try { parsed = new URL(rawUrl.trim()); } catch { return false; }
  const port = Number(parsed.port);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost') {
    if (await probeTcp('127.0.0.1', port, timeoutMs)) return true;
    return probeTcp('::1', port, timeoutMs);
  }
  return probeTcp(host, port, timeoutMs);
}

/**
 * Tracks active live-preview loopback URLs and notifies callers when a server stops listening.
 * Stops polling automatically once a URL goes offline so stopped previews cost zero CPU.
 */
function createLivePreviewWatch({ probe = probeLoopbackLive, intervalMs = 3000, onChange = (_event?: any) => {} }: Record<string, any> = {}) {
  const entries = new Map(); // key = `${chatId}\0${url}` -> { chatId, url, live }
  let timer = null;
  let polling = false;

  const stopTimerIfIdle = () => {
    const anyLive = [...entries.values()].some((e) => e.live);
    if (!anyLive && timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  const ensureTimer = () => {
    if (timer) return;
    timer = setInterval(() => { void tick(); }, Math.max(250, intervalMs));
    timer.unref?.();
  };

  const tick = async () => {
    if (polling) return;
    const active = [...entries.entries()].filter(([, e]) => e.live);
    if (!active.length) { stopTimerIfIdle(); return; }
    polling = true;
    try {
      await Promise.all(active.map(async ([key, entry]) => {
        const ok = await probe(entry.url).catch(() => false);
        if (!entries.has(key)) return;
        if (!ok && entry.live) {
          entry.live = false;
          entries.delete(key);
          try { onChange({ chatId: entry.chatId, url: entry.url, live: false }); } catch {}
        }
      }));
    } finally {
      polling = false;
      stopTimerIfIdle();
    }
  };

  const watch = (url, { chatId = '' } = {}) => {
    if (!isLoopbackHttpUrl(url)) return false;
    const key = `${chatId}\0${url}`;
    entries.set(key, { chatId, url, live: true });
    ensureTimer();
    return true;
  };

  const checkNow = async (url, { chatId = '' } = {}) => {
    if (!isLoopbackHttpUrl(url)) return false;
    const ok = await probe(url).catch(() => false);
    const key = `${chatId}\0${url}`;
    if (ok) {
      entries.set(key, { chatId, url, live: true });
      ensureTimer();
    } else {
      entries.delete(key);
      stopTimerIfIdle();
    }
    try { onChange({ chatId, url, live: ok }); } catch {}
    return ok;
  };

  const unwatchChat = (chatId) => {
    const prefix = `${chatId}\0`;
    for (const key of [...entries.keys()]) {
      if (key.startsWith(prefix)) entries.delete(key);
    }
    stopTimerIfIdle();
  };

  const dispose = () => {
    entries.clear();
    if (timer) { clearInterval(timer); timer = null; }
  };

  return { watch, checkNow, tick, unwatchChat, dispose, size: () => entries.size };
}

module.exports = {
  isLoopbackHttpUrl,
  redactPreviewUrl,
  createPreviewTracker,
  detectLivePreview,
  renderLivePreviewHtml,
  createLivePreviewManager,
  probeLoopbackLive,
  createLivePreviewWatch,
};
