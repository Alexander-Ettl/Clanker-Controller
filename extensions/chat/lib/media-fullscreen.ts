'use strict';

// One player for the native monitor window, the in-chat fallback, and Explorer.

const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createMediaWindow } = require('./media-window.ts');

const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.webm', '.mov', '.ogv', '.mkv', '.avi', '.m2ts']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.ico', '.svg']);

function mediaKindForPath(filePath: string): 'video' | 'image' | null {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (IMAGE_EXTS.has(ext)) return 'image';
  return null;
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

interface MediaFullscreenInputItem {
  kind?: 'video' | 'image';
  path?: string;
  uri?: string;
  name?: string;
  mime?: string;
  fps?: number;
  width?: number;
  height?: number;
  size?: number;
  proxy?: boolean;
  fallbackPaths?: string[];
}

interface MediaFullscreenPlayback {
  path?: string;
  currentTime?: number;
  playing?: boolean;
  playbackRate?: number;
  muted?: boolean;
  volume?: number;
  loop?: boolean;
}

interface MediaFullscreenOpenRequest {
  items: MediaFullscreenInputItem[];
  owner?: object;
  requestId?: string;
  index?: number;
  playback?: MediaFullscreenPlayback;
  resolveFile?: (ref: string, fallbackPaths?: string[]) => Promise<string | null>;
  onClosed?: (playback: MediaFullscreenPlayback | null) => void;
  onFallback?: () => void;
}

interface ResolvedFullscreenItem {
  kind: 'video' | 'image';
  uri: string;
  path: string;
  name: string;
  ext: string;
  fps?: number;
  width?: number;
  height?: number;
  size?: number;
  proxy?: boolean;
}

interface MediaFullscreenManagerOptions {
  nativeWindow?: {
    warm(): Promise<boolean>;
    send(msg: any): boolean;
    listen(fn: ((msg: any) => void) | null): void;
    dispose(): void;
  };
  extensionUri?: any;
  sessionDir?: string;
  resolveFile?: (ref: string, fallbackPaths?: string[]) => Promise<string | null>;
  resolveVideo?: (filePath: string, stat: any) => Promise<{
    path: string;
    converted?: boolean;
    proxy?: boolean;
    probe?: { fps?: number; width?: number; height?: number; duration?: number };
  }>;
  openFile?: (filePath: string) => Promise<void> | void;
  downloadFile?: (item: { path?: string; name?: string; uri?: string }) => Promise<void> | void;
  onClosed?: (playback: MediaFullscreenPlayback | null) => void;
  logger?: (...args: any[]) => void;
}

interface PreparedEntry {
  kind: 'video' | 'image';
  servePath: string;
  serveRevision?: string;
  originalPath: string;
  dataUri: string;
  name: string;
  ext: string;
  fps?: number;
  width?: number;
  height?: number;
  size?: number;
  proxy?: boolean;
}

function renderFullscreenHtml(cspSource: string, payload: {
  items: ResolvedFullscreenItem[];
  index: number;
  playback: MediaFullscreenPlayback;
}, nonce = randomBytes(18).toString('base64')): string {
  const initialJson = safeJsonForScript(payload);
  const csp = [
    "default-src 'none'",
    `img-src ${cspSource} data: blob:`,
    `media-src ${cspSource} data: blob:`,
    `style-src 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(payload.items[payload.index]?.name || 'Media Fullscreen')}</title>
<style nonce="${nonce}">
  :root {
    color-scheme: dark;
    --bg: #07080a;
    --glass: rgba(18, 20, 24, 0.78);
    --glass-hover: rgba(255, 255, 255, 0.14);
    --border: rgba(255, 255, 255, 0.14);
    --ink: #f5f7fa;
    --muted: rgba(245, 247, 250, 0.68);
    --accent: #4ea1ff;
    --ease: cubic-bezier(0.22, 1, 0.36, 1);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--bg);
    color: var(--ink);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
    user-select: none;
    -webkit-user-select: none;
  }
  .fs-root {
    position: fixed;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg);
    outline: none;
  }
  .fs-root.is-idle { cursor: none; }
  .fs-root.is-idle .fs-hud { opacity: 0; pointer-events: none; transform: translateY(6px); }
  .fs-root.is-idle .fs-top { transform: translateY(-6px); }
  .fs-root.is-idle .fs-edge { opacity: 0; pointer-events: none; }

  .fs-stage {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  }
  .fs-stage.is-panning { cursor: grabbing; }
  .fs-stage.is-zoomed:not(.is-panning) { cursor: grab; }

  .fs-video {
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #000;
    display: block;
    outline: none;
  }
  .fs-image {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
    transform-origin: center center;
    will-change: transform;
    pointer-events: none;
  }
  .fs-stage.is-checker {
    background: repeating-conic-gradient(#1f2228 0% 25%, #15181d 0% 50%) 0 0 / 24px 24px;
  }
  .fs-stage.is-light-bg {
    background: #f4f6f9;
  }

  .fs-center-flash {
    position: fixed;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%) scale(0.86);
    width: 68px;
    height: 68px;
    border-radius: 50%;
    background: rgba(12, 14, 18, 0.72);
    border: 1px solid rgba(255, 255, 255, 0.16);
    backdrop-filter: blur(18px);
    -webkit-backdrop-filter: blur(18px);
    display: grid;
    place-items: center;
    color: #fff;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.24s var(--ease), transform 0.24s var(--ease);
    z-index: 8;
  }
  .fs-center-flash.is-visible {
    opacity: 1;
    transform: translate(-50%, -50%) scale(1);
  }
  .fs-center-flash svg { width: 28px; height: 28px; }

  .fs-hud {
    position: fixed;
    z-index: 10;
    transition: opacity 0.22s var(--ease), transform 0.22s var(--ease);
  }
  .fs-top {
    top: 14px;
    left: 16px;
    right: 16px;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 12px;
    pointer-events: none;
  }
  .fs-pill {
    pointer-events: auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 8px;
    border-radius: 999px;
    background: var(--glass);
    border: 1px solid var(--border);
    backdrop-filter: blur(22px) saturate(150%);
    -webkit-backdrop-filter: blur(22px) saturate(150%);
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.42);
    max-width: min(68vw, 720px);
  }

  .fs-btn {
    appearance: none;
    border: 0;
    background: transparent;
    color: var(--ink);
    height: 30px;
    min-width: 30px;
    padding: 0 6px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    font: 500 12px/1 inherit;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease;
    flex-shrink: 0;
  }
  .fs-btn[hidden] { display: none; }
  .fs-btn:hover { background: var(--glass-hover); }
  .fs-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .fs-btn.is-active { background: rgba(78, 161, 255, 0.24); color: #9fd0ff; }
  .fs-btn svg { width: 15px; height: 15px; display: block; }
  .fs-btn.is-close { padding: 0 10px; }
  .fs-btn.is-close:hover { background: rgba(255, 92, 92, 0.28); }

  .fs-edge {
    position: fixed;
    top: 50%;
    transform: translateY(-50%);
    z-index: 9;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    border: 1px solid var(--border);
    background: var(--glass);
    backdrop-filter: blur(18px);
    -webkit-backdrop-filter: blur(18px);
    color: var(--ink);
    display: grid;
    place-items: center;
    cursor: pointer;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
    transition: opacity 0.2s var(--ease), background 0.14s ease, transform 0.14s ease;
  }
  .fs-edge:hover { background: rgba(34, 38, 46, 0.92); transform: translateY(-50%) scale(1.05); }
  .fs-edge.is-prev { left: 18px; }
  .fs-edge.is-next { right: 18px; }
  .fs-edge[hidden] { display: none; }
  .fs-edge svg { width: 18px; height: 18px; }

  .fs-bottom {
    bottom: 18px;
    left: 50%;
    transform: translateX(-50%);
    width: min(860px, calc(100vw - 36px));
    display: flex;
    justify-content: center;
    pointer-events: none;
  }
  .fs-root.is-idle .fs-bottom { transform: translate(-50%, 8px); }
  .fs-controls {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 7px 12px;
    border-radius: 999px;
    background: var(--glass);
    border: 1px solid var(--border);
    backdrop-filter: blur(22px) saturate(150%);
    -webkit-backdrop-filter: blur(22px) saturate(150%);
    box-shadow: 0 12px 34px rgba(0, 0, 0, 0.46);
  }
  .fs-controls.is-video { width: 100%; }
  .fs-scrub-wrap {
    flex: 1 1 auto;
    min-width: 120px;
    display: flex;
    align-items: center;
    position: relative;
    height: 24px;
  }
  .fs-seek {
    width: 100%;
    margin: 0;
    accent-color: var(--accent);
    cursor: pointer;
    height: 4px;
  }
  .fs-time {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    font-weight: 520;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.01em;
    color: var(--ink);
    white-space: nowrap;
    padding: 0 5px;
    flex-shrink: 0;
  }
  .fs-time-sep { color: rgba(255, 255, 255, 0.42); font-weight: 400; }
  .fs-time-dur { color: rgba(255, 255, 255, 0.66); }
  .fs-vol-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    border-radius: 999px;
    background: transparent;
    transition: background 0.16s ease;
  }
  .fs-vol-wrap:is(:hover, :focus-within, .is-dragging) {
    background: rgba(255, 255, 255, 0.14);
  }
  .fs-vol-wrap:is(:hover, :focus-within, .is-dragging) .fs-btn:hover {
    background: transparent;
  }
  .fs-vol-pop {
    display: inline-flex;
    align-items: center;
    width: 0;
    padding: 0;
    opacity: 0;
    overflow: hidden;
    pointer-events: none;
    transition:
      width 0.2s cubic-bezier(0.22, 1, 0.36, 1),
      padding 0.2s cubic-bezier(0.22, 1, 0.36, 1),
      opacity 0.15s ease;
  }
  .fs-vol-wrap:is(:hover, :focus-within, .is-dragging) .fs-vol-pop {
    width: 82px;
    padding: 0 11px 0 6px;
    opacity: 1;
    pointer-events: auto;
  }
  .fs-vol-slider {
    --vol-pct: 100%;
    position: relative;
    width: 100%;
    height: 24px;
    display: flex;
    align-items: center;
    border-radius: 999px;
    cursor: pointer;
    user-select: none;
    touch-action: none;
    outline: none;
  }
  .fs-vol-track {
    position: relative;
    width: 100%;
    height: 3px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.28);
  }
  .fs-vol-fill {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: var(--vol-pct);
    border-radius: 999px;
    background: #fff;
  }
  .fs-vol-thumb {
    position: absolute;
    left: var(--vol-pct);
    top: 50%;
    transform: translate(-50%, -50%);
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.45);
    transition: transform 0.14s ease;
    pointer-events: none;
  }
  .fs-vol-wrap.is-dragging .fs-vol-thumb,
  .fs-vol-slider:hover .fs-vol-thumb {
    transform: translate(-50%, -50%) scale(1.15);
  }
  @media (max-width: 600px) {
    .fs-bottom { width: calc(100vw - 16px); bottom: 8px; }
    .fs-controls { gap: 2px; padding: 5px 6px; }
    .fs-scrub-wrap, .fs-seek { min-width: 0; }
    .fs-time { padding: 0 2px; }
    .fs-controls .fs-sep, .fs-controls .fs-sep + button { display: none; }
    .fs-vol-wrap .fs-vol-pop { position: absolute; right: 0; bottom: 100%; background: var(--glass); border-radius: 999px; }
    .fs-pill { max-width: 100%; gap: 2px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .fs-vol-wrap, .fs-vol-pop, .fs-vol-thumb { transition: none; }
  }
  .fs-sep {
    width: 1px;
    height: 16px;
    background: rgba(255, 255, 255, 0.14);
    margin: 0 2px;
    flex-shrink: 0;
  }
  .fs-error {
    padding: 16px 22px;
    border-radius: 14px;
    background: var(--glass);
    border: 1px solid var(--border);
    color: var(--muted);
    font-size: 13px;
  }
</style>
</head>
<body>
<div class="fs-root" id="root" tabindex="-1">
  <div class="fs-stage" id="stage"></div>
  <div class="fs-center-flash" id="flash" aria-hidden="true"></div>

  <div class="fs-hud fs-top" id="topHud">
    <div class="fs-pill">
      <button type="button" class="fs-btn" id="btnBg" title="Cycle image backdrop (B)" aria-label="Cycle image backdrop" hidden>Backdrop</button>
      <button type="button" class="fs-btn" id="btnDownload" title="Download" aria-label="Download"></button>
      <button type="button" class="fs-btn" id="btnOpen" title="Open in VS Code" aria-label="Open in VS Code"></button>
      <button type="button" class="fs-btn is-close" id="btnExit" title="Exit Fullscreen (Esc / F)" aria-label="Exit Fullscreen"></button>
    </div>
  </div>

  <button type="button" class="fs-edge is-prev" id="btnPrev" title="Previous ([)" aria-label="Previous media" hidden></button>
  <button type="button" class="fs-edge is-next" id="btnNext" title="Next (])" aria-label="Next media" hidden></button>

  <div class="fs-hud fs-bottom" id="bottomHud">
    <div class="fs-controls" id="controls"></div>
  </div>
</div>

<script nonce="${nonce}">
(() => {
  'use strict';
  const native = window.chrome?.webview;
  const embedded = !native && typeof acquireVsCodeApi !== 'function' && parent !== window;
  let session = 0;
  const vscode = native ? { postMessage: msg => native.postMessage({ ...msg, session }) }
    : embedded ? { postMessage: msg => parent.postMessage({ type: 'clankerMediaEvent', msg }, '*') }
    : typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage: () => {} };
  const initial = ${initialJson};

  const svg = (b) => '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + b + '</svg>';
  const ICONS = {
    play: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5.15 3.35c0-.66.72-1.05 1.28-.7l6.25 4.0a.84.84 0 0 1 0 1.4l-6.25 4.0a.84.84 0 0 1-1.28-.7V3.35Z"/></svg>',
    pause: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="4" y="3.25" width="3" height="9.5" rx="1"/><rect x="9" y="3.25" width="3" height="9.5" rx="1"/></svg>',
    stepBack: svg('<path d="M9.75 4.25 6 8l3.75 3.75"/>'),
    stepFwd: svg('<path d="M6.25 4.25 10 8l-3.75 3.75"/>'),
    volume: svg('<path d="M2.75 6.25h2.4L8.5 3.5v9l-3.35-2.75h-2.4z"/><path d="M10.7 5.9a2.8 2.8 0 0 1 0 4.2"/><path d="M12.5 4.2a5.2 5.2 0 0 1 0 7.6"/>'),
    volumeLow: svg('<path d="M2.75 6.25h2.4L8.5 3.5v9l-3.35-2.75h-2.4z"/><path d="M11 5.6a3.4 3.4 0 0 1 0 4.8"/>'),
    muted: svg('<path d="M2.75 6.25h2.4L8.5 3.5v9l-3.35-2.75h-2.4z"/><path d="m11 6 3 4m0-4-3 4"/>'),
    loop: svg('<path d="M11.5 3.5H5.25A2.75 2.75 0 0 0 2.5 6.25v.5"/><path d="m10 2 1.75 1.5L10 5"/><path d="M4.5 12.5h6.25a2.75 2.75 0 0 0 2.75-2.75v-.5"/><path d="m6 14-1.75-1.5L6 11"/>'),
    download: svg('<path d="M8 2.5v7.25M5.25 7.25 8 10l2.75-2.75M3.25 12.75h9.5"/>'),
    popout: svg('<path d="M6.5 3.5H3.75a1 1 0 0 0-1 1v7.75a1 1 0 0 0 1 1h7.75a1 1 0 0 0 1-1V9.5"/><path d="M9 2.75h4.25V7M7 9l6.25-6.25"/>'),
    exitFs: svg('<path d="M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5"/>'),
    prev: svg('<path d="M10 3.5 5.5 8l4.5 4.5"/>'),
    next: svg('<path d="M6 3.5 10.5 8 6 12.5"/>'),
    zoomIn: svg('<circle cx="7.2" cy="7.2" r="4.5"/><path d="m13.5 13.5-3.1-3.1M7.2 5v4.4M5 7.2h4.4"/>'),
    zoomOut: svg('<circle cx="7.2" cy="7.2" r="4.5"/><path d="m13.5 13.5-3.1-3.1M5 7.2h4.4"/>'),
  };

  const SPEEDS = [1, 1.5, 2, 0.5];
  const root = document.getElementById('root');
  const stage = document.getElementById('stage');
  const flash = document.getElementById('flash');
  const btnBg = document.getElementById('btnBg');
  const btnDownload = document.getElementById('btnDownload');
  const btnOpen = document.getElementById('btnOpen');
  const btnExit = document.getElementById('btnExit');
  const btnPrev = document.getElementById('btnPrev');
  const btnNext = document.getElementById('btnNext');
  const controls = document.getElementById('controls');
  const topHud = document.getElementById('topHud');
  const bottomHud = document.getElementById('bottomHud');

  btnDownload.innerHTML = ICONS.download;
  btnOpen.innerHTML = ICONS.popout;
  btnExit.innerHTML = ICONS.exitFs + '<span>Exit</span>';
  btnPrev.innerHTML = ICONS.prev;
  btnNext.innerHTML = ICONS.next;

  let items = Array.isArray(initial.items) ? initial.items : [];
  let index = Math.max(0, Math.min(items.length - 1, Number(initial.index) || 0));
  let initialPlayback = initial.playback || {};
  let activeVideo = null;
  let activeImage = null;
  let imgScale = 1, imgTx = 0, imgTy = 0, imgBgMode = 0; // 0: dark, 1: checker, 2: light
  let zoomLabelBtn = null;
  let idleTimer = null;
  let flashTimer = null;
  let hudHover = false;

  const formatTime = (sec) => {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const whole = Math.floor(sec);
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = String(whole % 60).padStart(2, '0');
    return h ? h + ':' + String(m).padStart(2, '0') + ':' + s : m + ':' + s;
  };

  function showFlash(iconHtml) {
    flash.innerHTML = iconHtml;
    flash.classList.add('is-visible');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => flash.classList.remove('is-visible'), 420);
  }

  function bumpHud() {
    root.classList.remove('is-idle');
    clearTimeout(idleTimer);
    if (hudHover) return;
    const isPlayingVideo = activeVideo && !activeVideo.paused;
    idleTimer = setTimeout(() => {
      if (!hudHover && (isPlayingVideo || activeImage)) root.classList.add('is-idle');
    }, isPlayingVideo ? 2000 : 3200);
  }

  for (const hud of [topHud, bottomHud, btnPrev, btnNext]) {
    hud.addEventListener('mouseenter', () => { hudHover = true; root.classList.remove('is-idle'); clearTimeout(idleTimer); });
    hud.addEventListener('mouseleave', () => { hudHover = false; bumpHud(); });
  }
  root.addEventListener('pointermove', bumpHud, { passive: true });
  root.addEventListener('pointerdown', bumpHud, { passive: true });

  function currentPlaybackSnapshot() {
    const cur = items[index];
    if (!activeVideo || !cur) return null;
    return {
      path: cur.path || '',
      currentTime: Number((activeVideo.currentTime || 0).toFixed(3)),
      playing: !activeVideo.paused,
      playbackRate: activeVideo.playbackRate || 1,
      muted: activeVideo.muted,
      volume: activeVideo.volume,
      loop: activeVideo.loop,
    };
  }

  // Avoid flashing a loading label for cached files. For a slow conversion,
  // present the viewer promptly so the user can navigate or cancel.
  let presentationTimer;
  function present() {
    if (!presentationTimer) return;
    clearTimeout(presentationTimer);
    presentationTimer = undefined;
    vscode.postMessage({ type: 'present' });
  }

  function closeViewer(openPath) {
    const playback = currentPlaybackSnapshot();
    clearTimeout(presentationTimer);
    presentationTimer = undefined;
    clearMedia();
    items = [];
    initialPlayback = {};
    if (typeof openPath === 'string') vscode.postMessage({ type: 'openFile', path: openPath, playback });
    else vscode.postMessage({ type: 'close', playback });
  }

  function applyImageTransform() {
    if (!activeImage) return;
    if (imgScale <= 1.001) { imgScale = 1; imgTx = 0; imgTy = 0; }
    activeImage.style.transform = 'translate(' + imgTx.toFixed(1) + 'px, ' + imgTy.toFixed(1) + 'px) scale(' + imgScale.toFixed(4) + ')';
    stage.classList.toggle('is-zoomed', imgScale > 1.001);
    if (zoomLabelBtn) zoomLabelBtn.textContent = imgScale <= 1.001 ? 'Fit' : Math.round(imgScale * 100) + '%';
  }

  function zoomImage(factor, cx = window.innerWidth / 2, cy = window.innerHeight / 2) {
    if (!activeImage) return;
    const next = Math.max(1, Math.min(12, imgScale * factor));
    if (next <= 1.001) {
      imgScale = 1; imgTx = 0; imgTy = 0;
    } else {
      const ratio = next / imgScale;
      const dx = cx - window.innerWidth / 2;
      const dy = cy - window.innerHeight / 2;
      imgTx = dx - (dx - imgTx) * ratio;
      imgTy = dy - (dy - imgTy) * ratio;
      imgScale = next;
    }
    applyImageTransform();
  }

  function cycleImageBackdrop() {
    if (!activeImage || btnBg.hidden) return;
    imgBgMode = (imgBgMode + 1) % 3;
    stage.classList.toggle('is-checker', imgBgMode === 1);
    stage.classList.toggle('is-light-bg', imgBgMode === 2);
  }

  function detectImageTransparency(img, uri) {
    const sample = (source, nw, nh) => {
      const scale = Math.min(1, 256 / Math.max(nw, nh, 1));
      const w = Math.max(1, Math.round(nw * scale));
      const h = Math.max(1, Math.round(nh * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return false;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(source, 0, 0, w, h);
      const { data } = ctx.getImageData(0, 0, w, h);
      for (let i = 3; i < data.length; i += 4) if (data[i] < 245) return true;
      return false;
    };
    try {
      return Promise.resolve(sample(img, img.naturalWidth, img.naturalHeight));
    } catch {
      if (!uri) return Promise.resolve(false);
      return fetch(uri).then((r) => r.blob()).then((blob) => createImageBitmap(blob)).then((bm) => {
        try { return sample(bm, bm.width, bm.height); } finally { bm.close(); }
      }).catch(() => false);
    }
  }

  function updateMeta(item) {
    document.title = item.name || 'Media';
    const multi = items.length > 1;
    btnPrev.hidden = !multi;
    btnNext.hidden = !multi;
    btnOpen.hidden = !item.path;
    btnDownload.hidden = !item.path && !item.uri;
    btnBg.hidden = item.kind !== 'image' || item.ext !== 'svg';
  }

  function clearMedia() {
    if (activeVideo) {
      const old = activeVideo;
      activeVideo = null;
      old.pause();
      old.removeAttribute('src');
      old.load();
    }
    activeImage = null;
    zoomLabelBtn = null;
    imgScale = 1; imgTx = 0; imgTy = 0;
    stage.classList.remove('is-zoomed', 'is-panning', 'is-checker', 'is-light-bg');
    stage.replaceChildren();
    controls.replaceChildren();
    controls.classList.remove('is-video');
    flash.classList.remove('is-visible');
    root.classList.remove('is-idle');
    clearTimeout(idleTimer);
    hudHover = false;
  }

  function renderCurrent(useInitialPlayback = false) {
    clearMedia();
    const item = items[index];
    if (!item) {
      const err = document.createElement('div');
      err.className = 'fs-error';
      err.textContent = 'Media unavailable';
      stage.append(err);
      updateMeta({ name: 'Media', kind: 'image' });
      return;
    }
    if (!item.uri && item.path && !item.error) {
      const loading = document.createElement('div');
      loading.className = 'fs-error';
      loading.textContent = 'Loading ' + (item.name || 'media') + '…';
      stage.append(loading);
      updateMeta(item);
      vscode.postMessage({ type: 'resolveItem', index, useInitialPlayback });
      return;
    }
    if (!item.uri) {
      const err = document.createElement('div');
      err.className = 'fs-error';
      err.textContent = item.error || 'Media unavailable';
      stage.append(err);
      updateMeta(item);
      return;
    }

    document.title = item.name || 'Media Fullscreen';
    if (item.kind === 'video') {
      renderVideo(item, useInitialPlayback ? initialPlayback : {});
    } else {
      renderImage(item);
    }
    const media = activeVideo || activeImage;
    media.addEventListener(activeVideo ? 'loadeddata' : 'load', () => {
      if (media === activeImage || media === activeVideo) present();
    }, { once: true });
    media.addEventListener('error', () => {
      if (media !== activeImage && media !== activeVideo) return;
      item.uri = '';
      item.error = 'Could not load ' + (item.name || 'media');
      renderCurrent();
      present();
    }, { once: true });
    bumpHud();
    if (!embedded) root.focus({ preventScroll: true });
  }

  function renderVideo(item, handoff) {
    controls.classList.add('is-video');
    const fps = Number(item.fps) > 0 ? Number(item.fps) : 30;
    const frameStep = 1 / fps;
    const video = document.createElement('video');
    video.className = 'fs-video';
    video.src = item.uri;
    video.playsInline = true;
    video.preload = 'auto';
    if (typeof handoff.volume === 'number' && Number.isFinite(handoff.volume)) video.volume = Math.max(0, Math.min(1, handoff.volume));
    if (handoff.muted === true) video.muted = true;
    if (handoff.loop === true) video.loop = true;
    if (typeof handoff.playbackRate === 'number' && handoff.playbackRate > 0) video.playbackRate = handoff.playbackRate;
    activeVideo = video;
    stage.append(video);

    const playBtn = document.createElement('button');
    playBtn.type = 'button'; playBtn.className = 'fs-btn'; playBtn.title = 'Play / Pause (Space / K)'; playBtn.innerHTML = ICONS.play;
    const scrubWrap = document.createElement('div');
    scrubWrap.className = 'fs-scrub-wrap';
    const seek = document.createElement('input');
    seek.type = 'range'; seek.className = 'fs-seek'; seek.min = '0'; seek.max = '1000'; seek.value = '0'; seek.step = '1';
    seek.setAttribute('aria-label', 'Seek');
    scrubWrap.append(seek);
    const timeEl = document.createElement('span');
    timeEl.className = 'fs-time';
    timeEl.innerHTML = '<span>0:00</span><span class="fs-time-sep">/</span><span class="fs-time-dur">0:00</span>';
    const speedBtn = document.createElement('button');
    speedBtn.type = 'button'; speedBtn.className = 'fs-btn'; speedBtn.title = 'Playback speed';
    speedBtn.textContent = (video.playbackRate || 1) + '×';
    const loopBtn = document.createElement('button');
    loopBtn.type = 'button'; loopBtn.className = 'fs-btn'; loopBtn.title = 'Loop'; loopBtn.innerHTML = ICONS.loop;
    loopBtn.classList.toggle('is-active', video.loop);
    const volWrap = document.createElement('div');
    volWrap.className = 'fs-vol-wrap';
    const muteBtn = document.createElement('button');
    muteBtn.type = 'button'; muteBtn.className = 'fs-btn'; muteBtn.title = 'Mute (M)';
    muteBtn.setAttribute('aria-pressed', String(video.muted));
    muteBtn.innerHTML = video.muted ? ICONS.muted : ICONS.volume;
    const volPop = document.createElement('div');
    volPop.className = 'fs-vol-pop';
    const volSlider = document.createElement('div');
    volSlider.className = 'fs-vol-slider';
    volSlider.setAttribute('role', 'slider');
    volSlider.setAttribute('tabindex', '0');
    volSlider.setAttribute('aria-label', 'Volume');
    volSlider.setAttribute('aria-orientation', 'horizontal');
    volSlider.setAttribute('aria-valuemin', '0');
    volSlider.setAttribute('aria-valuemax', '100');
    const volTrack = document.createElement('div');
    volTrack.className = 'fs-vol-track';
    const volFill = document.createElement('div');
    volFill.className = 'fs-vol-fill';
    const volThumb = document.createElement('div');
    volThumb.className = 'fs-vol-thumb';
    volTrack.append(volFill, volThumb);
    volSlider.append(volTrack);
    volPop.append(volSlider);
    volWrap.append(muteBtn, volPop);
    const sep = document.createElement('span');
    sep.className = 'fs-sep';
    const exitSmall = document.createElement('button');
    exitSmall.type = 'button'; exitSmall.className = 'fs-btn'; exitSmall.title = 'Exit Fullscreen (Esc / F)';
    exitSmall.innerHTML = ICONS.exitFs;

    controls.append(playBtn, scrubWrap, timeEl, speedBtn, loopBtn, volWrap, sep, exitSmall);

    let scrubbing = false;
    const syncTime = () => {
      const cur = video.currentTime || 0;
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      if (!scrubbing && dur) seek.value = String(Math.round((cur / dur) * 1000));
      timeEl.innerHTML = dur
        ? '<span>' + formatTime(cur) + '</span><span class="fs-time-sep">/</span><span class="fs-time-dur">' + formatTime(dur) + '</span>'
        : '<span>' + formatTime(cur) + '</span>';
    };
    const syncPlay = () => {
      const playing = !video.paused;
      playBtn.innerHTML = playing ? ICONS.pause : ICONS.play;
      playBtn.title = playing ? 'Pause (Space)' : 'Play (Space)';
      bumpHud();
    };
    const togglePlay = () => {
      if (video.paused) {
        void video.play().catch(() => {});
        showFlash(ICONS.play);
      } else {
        video.pause();
        showFlash(ICONS.pause);
      }
    };
    const stepBy = (delta) => {
      video.pause();
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
      video.currentTime = Math.max(0, Math.min(dur, (video.currentTime || 0) + delta * frameStep));
      syncTime();
    };
    let lastAudibleVol = video.volume > 0 ? video.volume : 0.8;
    const syncMute = () => {
      if (!video.muted && video.volume > 0) lastAudibleVol = video.volume;
      const effective = video.muted ? 0 : Math.round(video.volume * 100);
      const isMuted = video.muted || effective === 0;
      muteBtn.innerHTML = isMuted ? ICONS.muted : (effective < 50 ? ICONS.volumeLow : ICONS.volume);
      muteBtn.setAttribute('aria-pressed', String(isMuted));
      muteBtn.title = isMuted ? 'Unmute (M)' : 'Mute (' + effective + '%, M)';
      volSlider.style.setProperty('--vol-pct', effective + '%');
      volSlider.setAttribute('aria-valuenow', String(effective));
      volSlider.setAttribute('aria-valuetext', effective + '%');
    };
    syncMute();

    video._fsTogglePlay = togglePlay;
    video._fsStepBy = stepBy;
    video._fsSyncMute = syncMute;
    video._fsToggleLoop = () => {
      video.loop = !video.loop;
      loopBtn.classList.toggle('is-active', video.loop);
    };

    playBtn.addEventListener('click', togglePlay);
    video.addEventListener('click', togglePlay);
    video.addEventListener('dblclick', (event) => { event.stopPropagation(); closeViewer(); });
    seek.addEventListener('pointerdown', () => { scrubbing = true; });
    seek.addEventListener('pointerup', () => { scrubbing = false; });
    seek.addEventListener('input', () => {
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      if (dur) video.currentTime = (Number(seek.value) / 1000) * dur;
      syncTime();
    });
    speedBtn.addEventListener('click', () => {
      const idx = SPEEDS.indexOf(video.playbackRate);
      const next = SPEEDS[(idx + 1) % SPEEDS.length];
      video.playbackRate = next;
      speedBtn.textContent = next + '×';
    });
    loopBtn.addEventListener('click', () => video._fsToggleLoop());
    muteBtn.addEventListener('click', () => {
      if (video.muted || video.volume === 0) {
        video.muted = false;
        if (video.volume === 0) video.volume = lastAudibleVol || 0.8;
      } else {
        video.muted = true;
      }
      syncMute();
    });
    const volFromClientX = (clientX) => {
      const rect = volTrack.getBoundingClientRect();
      if (!rect.width) return Math.round((video.muted ? 0 : video.volume) * 100);
      return Math.max(0, Math.min(100, Math.round(((clientX - rect.left) / rect.width) * 100)));
    };
    const applySliderPct = (pct) => {
      video.volume = pct / 100;
      video.muted = pct <= 0;
      syncMute();
    };
    let volDragging = false;
    volSlider.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      volDragging = true;
      volWrap.classList.add('is-dragging');
      try { volSlider.setPointerCapture(event.pointerId); } catch {}
      applySliderPct(volFromClientX(event.clientX));
    });
    volSlider.addEventListener('pointermove', (event) => {
      if (!volDragging) return;
      applySliderPct(volFromClientX(event.clientX));
    });
    const finishVolDrag = (event) => {
      if (!volDragging) return;
      volDragging = false;
      volWrap.classList.remove('is-dragging');
      try { if (volSlider.hasPointerCapture(event.pointerId)) volSlider.releasePointerCapture(event.pointerId); } catch {}
    };
    volSlider.addEventListener('pointerup', finishVolDrag);
    volSlider.addEventListener('pointercancel', finishVolDrag);
    volSlider.addEventListener('keydown', (event) => {
      const cur = video.muted ? 0 : Math.round(video.volume * 100);
      let next = null;
      if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = Math.min(100, cur + 5);
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = Math.max(0, cur - 5);
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = 100;
      if (next === null) return;
      event.preventDefault();
      event.stopPropagation();
      applySliderPct(next);
    });
    exitSmall.addEventListener('click', closeViewer);

    video.addEventListener('play', syncPlay);
    video.addEventListener('pause', syncPlay);
    video.addEventListener('ended', syncPlay);
    video.addEventListener('timeupdate', syncTime);
    video.addEventListener('loadedmetadata', () => {
      if (activeVideo !== video) return;
      updateMeta(item);
      if (typeof handoff.currentTime === 'number' && handoff.currentTime > 0 && Number.isFinite(video.duration)) {
        video.currentTime = Math.min(video.duration, handoff.currentTime);
      }
      syncTime();
      if (handoff.playing !== false) {
        void video.play().catch(() => {});
      }
    });

    updateMeta(item);
  }

  function renderImage(item) {
    const img = document.createElement('img');
    img.className = 'fs-image';
    if (item.ext === 'svg') { imgBgMode = 1; stage.classList.add('is-checker'); }
    else imgBgMode = 0;
    img.src = item.uri;
    img.alt = item.name || '';
    img.draggable = false;
    activeImage = img;
    stage.append(img);

    const outBtn = document.createElement('button');
    outBtn.type = 'button'; outBtn.className = 'fs-btn'; outBtn.title = 'Zoom out (-)'; outBtn.innerHTML = ICONS.zoomOut;
    const pctBtn = document.createElement('button');
    pctBtn.type = 'button'; pctBtn.className = 'fs-btn'; pctBtn.title = 'Toggle Fit / 100% (0)'; pctBtn.textContent = 'Fit';
    zoomLabelBtn = pctBtn;
    const inBtn = document.createElement('button');
    inBtn.type = 'button'; inBtn.className = 'fs-btn'; inBtn.title = 'Zoom in (+)'; inBtn.innerHTML = ICONS.zoomIn;
    const sep = document.createElement('span');
    sep.className = 'fs-sep';
    const exitSmall = document.createElement('button');
    exitSmall.type = 'button'; exitSmall.className = 'fs-btn'; exitSmall.title = 'Exit Fullscreen (Esc / F)';
    exitSmall.innerHTML = ICONS.exitFs;
    controls.append(outBtn, pctBtn, inBtn, sep, exitSmall);

    outBtn.addEventListener('click', () => zoomImage(1 / 1.35));
    inBtn.addEventListener('click', () => zoomImage(1.35));
    pctBtn.addEventListener('click', () => {
      if (imgScale > 1.001) { imgScale = 1; imgTx = 0; imgTy = 0; applyImageTransform(); }
      else zoomImage(2);
    });
    exitSmall.addEventListener('click', closeViewer);

    img.addEventListener('load', () => {
      if (activeImage !== img) return;
      updateMeta(item);
      if (item.ext !== 'svg' && /^(?:png|webp|gif|apng|ico|avif)$/i.test(item.ext || '')) {
        void detectImageTransparency(img, item.uri).then((transparent) => {
          if (activeImage !== img || !transparent) return;
          btnBg.hidden = false;
          imgBgMode = 1;
          stage.classList.add('is-checker');
          stage.classList.remove('is-light-bg');
        });
      }
    });
    updateMeta(item);
  }

  let panning = false, panX = 0, panY = 0;
  stage.addEventListener('wheel', (event) => {
    if (!activeImage) return;
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.18 : 1 / 1.18;
    zoomImage(factor, event.clientX, event.clientY);
    bumpHud();
  }, { passive: false });
  stage.addEventListener('dblclick', (event) => {
    if (!activeImage) return;
    if (imgScale > 1.001) { imgScale = 1; imgTx = 0; imgTy = 0; applyImageTransform(); }
    else zoomImage(2.2, event.clientX, event.clientY);
  });
  stage.addEventListener('pointerdown', (event) => {
    if (!activeImage || imgScale <= 1.001 || event.button !== 0) return;
    panning = true; panX = event.clientX; panY = event.clientY;
    stage.classList.add('is-panning');
    stage.setPointerCapture?.(event.pointerId);
  });
  stage.addEventListener('pointermove', (event) => {
    if (!panning) return;
    imgTx += event.clientX - panX;
    imgTy += event.clientY - panY;
    panX = event.clientX; panY = event.clientY;
    applyImageTransform();
  });
  stage.addEventListener('pointerup', () => { panning = false; stage.classList.remove('is-panning'); });

  function stepGallery(delta) {
    if (items.length <= 1) return;
    index = (index + delta + items.length) % items.length;
    renderCurrent(false);
  }

  btnPrev.addEventListener('click', () => stepGallery(-1));
  btnNext.addEventListener('click', () => stepGallery(1));
  btnExit.addEventListener('click', closeViewer);
  btnBg.addEventListener('click', cycleImageBackdrop);
  btnOpen.addEventListener('click', () => {
    const cur = items[index];
    if (cur?.path) closeViewer(cur.path);
  });
  btnDownload.addEventListener('click', () => {
    const cur = items[index];
    if (cur) vscode.postMessage({ type: 'download', path: cur.path, name: cur.name, uri: cur.uri });
  });

  window.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const key = event.key;
    if (key === 'Escape' || key === 'f' || key === 'F') {
      event.preventDefault();
      if (!event.repeat) closeViewer();
      return;
    }
    if (key === '[' || (event.shiftKey && key === 'ArrowLeft')) {
      event.preventDefault(); stepGallery(-1); return;
    }
    if (key === ']' || (event.shiftKey && key === 'ArrowRight')) {
      event.preventDefault(); stepGallery(1); return;
    }
    if (activeVideo) {
      if (key === ' ' || key === 'k' || key === 'K') { event.preventDefault(); activeVideo._fsTogglePlay?.(); return; }
      if (key === 'j' || key === 'J') { event.preventDefault(); activeVideo.currentTime = Math.max(0, (activeVideo.currentTime || 0) - 10); bumpHud(); return; }
      if (key === 'l' || key === 'L') { event.preventDefault(); activeVideo.currentTime = Math.min(activeVideo.duration || Infinity, (activeVideo.currentTime || 0) + 10); bumpHud(); return; }
      if (key === ',' || key === '<') { event.preventDefault(); activeVideo._fsStepBy?.(-1); return; }
      if (key === '.' || key === '>') { event.preventDefault(); activeVideo._fsStepBy?.(1); return; }
      if (key === 'ArrowLeft') { event.preventDefault(); activeVideo.currentTime = Math.max(0, (activeVideo.currentTime || 0) - 5); bumpHud(); return; }
      if (key === 'ArrowRight') { event.preventDefault(); activeVideo.currentTime = Math.min(activeVideo.duration || Infinity, (activeVideo.currentTime || 0) + 5); bumpHud(); return; }
      if (key === 'ArrowUp') { event.preventDefault(); activeVideo.muted = false; activeVideo.volume = Math.min(1, activeVideo.volume + 0.1); activeVideo._fsSyncMute?.(); bumpHud(); return; }
      if (key === 'ArrowDown') { event.preventDefault(); activeVideo.volume = Math.max(0, activeVideo.volume - 0.1); activeVideo.muted = activeVideo.volume <= 0; activeVideo._fsSyncMute?.(); bumpHud(); return; }
      if (key === 'm' || key === 'M') { event.preventDefault(); activeVideo.muted = !activeVideo.muted; activeVideo._fsSyncMute?.(); bumpHud(); return; }
    } else if (activeImage) {
      if (key === 'ArrowLeft') { event.preventDefault(); stepGallery(-1); return; }
      if (key === 'ArrowRight') { event.preventDefault(); stepGallery(1); return; }
      if (key === '+' || key === '=') { event.preventDefault(); zoomImage(1.35); bumpHud(); return; }
      if (key === '-' || key === '_') { event.preventDefault(); zoomImage(1 / 1.35); bumpHud(); return; }
      if (key === '0') { event.preventDefault(); imgScale = 1; imgTx = 0; imgTy = 0; applyImageTransform(); bumpHud(); return; }
      if (key === 'b' || key === 'B') { event.preventDefault(); cycleImageBackdrop(); bumpHud(); return; }
    }
  });

  (native || window).addEventListener('message', (event) => {
    if (embedded && event.source !== parent) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'update') {
      session = msg.session || 0;
      items = Array.isArray(msg.items) ? msg.items : items;
      index = Math.max(0, Math.min(items.length - 1, Number(msg.index) || 0));
      initialPlayback = msg.playback || {};
      clearTimeout(presentationTimer);
      if (native) presentationTimer = setTimeout(present, 120);
      renderCurrent(true);
    } else if (msg.type === 'close') {
      closeViewer();
    } else if (msg.type === 'itemResolved' && typeof msg.index === 'number' && msg.item) {
      if (!items[msg.index] || items[msg.index].uri || (native && msg.session !== session)) return;
      items[msg.index] = msg.item;
      if (msg.index === index) renderCurrent(Boolean(msg.useInitialPlayback));
    }
  });

  if (!embedded) window.addEventListener('focus', () => root.focus({ preventScroll: true }));
  if (items.length) renderCurrent(true);
  vscode.postMessage({ type: 'mounted' });
})();
</script>
</body>
</html>`;
}

function createMediaFullscreenManager(vscodeApi: any, options: MediaFullscreenManagerOptions = {}) {
  const log = (...args: any[]) => { try { options.logger?.('[media-fullscreen]', ...args); } catch {} };
  const native = options.nativeWindow;
  let generation = 0;
  let nativeActive = false;
  let current: MediaFullscreenOpenRequest | null = null;
  let activePanel: any = null;
  let closingPlayback: MediaFullscreenPlayback | null = null;

  async function prepareEntries(
    rawItems: MediaFullscreenInputItem[],
    eagerIndex: number,
    resolveFileFn = options.resolveFile,
  ): Promise<{ entries: PreparedEntry[]; index: number }> {
    const out: PreparedEntry[] = [];
    let resolvedIndex = -1;
    const safeItems = Array.isArray(rawItems) ? rawItems : [];
    for (let i = 0; i < safeItems.length; i++) {
      const raw = safeItems[i];
      if (!raw || typeof raw !== 'object') continue;
      let resolvedPath = '';
      if (typeof raw.path === 'string' && raw.path.trim()) {
        try {
          const found = resolveFileFn
            ? await resolveFileFn(raw.path.trim(), Array.isArray(raw.fallbackPaths) ? raw.fallbackPaths : undefined)
            : (fs.existsSync(raw.path.trim()) ? raw.path.trim() : null);
          if (found) resolvedPath = await fs.promises.realpath(found).catch(() => found);
        } catch {}
      }

      const inferredKind = raw.kind === 'video' || raw.kind === 'image'
        ? raw.kind
        : (resolvedPath ? mediaKindForPath(resolvedPath) : (typeof raw.uri === 'string' && raw.uri.startsWith('data:image/') ? 'image' : null));
      if (!inferredKind) continue;

      if (resolvedPath) {
        let stat: any = null;
        try { stat = await fs.promises.stat(resolvedPath); } catch {}
        if (!stat?.isFile()) continue;
        let servePath = inferredKind === 'video' && i !== eagerIndex ? '' : resolvedPath;
        let fps = Number(raw.fps) > 0 ? Number(raw.fps) : undefined;
        let width = Number(raw.width) > 0 ? Number(raw.width) : undefined;
        let height = Number(raw.height) > 0 ? Number(raw.height) : undefined;
        let proxy = raw.proxy === true;
        if (inferredKind === 'video' && i === eagerIndex && options.resolveVideo) {
          try {
            const playable = await options.resolveVideo(resolvedPath, stat);
            if (playable?.path && fs.existsSync(playable.path)) {
              servePath = await fs.promises.realpath(playable.path).catch(() => playable.path);
            }
            if (playable?.proxy) proxy = true;
            if (playable?.probe?.fps) fps = playable.probe.fps;
            if (playable?.probe?.width) width = playable.probe.width;
            if (playable?.probe?.height) height = playable.probe.height;
          } catch (err) {
            log('resolveVideo fallback:', err);
          }
        }
        if (i === eagerIndex) resolvedIndex = out.length;
        const serveStat = servePath && servePath !== resolvedPath ? await fs.promises.stat(servePath).catch(() => stat) : stat;
        const serveRevision = serveStat ? `preview=${serveStat.ino || 0}-${serveStat.mtimeMs}-${serveStat.ctimeMs || 0}-${serveStat.size}` : '';
        out.push({
          kind: inferredKind,
          servePath,
          serveRevision,
          originalPath: resolvedPath,
          dataUri: '',
          name: String(raw.name || path.basename(resolvedPath)),
          ext: path.extname(resolvedPath).replace(/^\./, '').toLowerCase(),
          fps,
          width,
          height,
          size: stat.size,
          proxy,
        });
      } else if (typeof raw.uri === 'string' && /^data:(image|video)\//i.test(raw.uri)) {
        if (i === eagerIndex) resolvedIndex = out.length;
        out.push({
          kind: inferredKind,
          servePath: '',
          originalPath: '',
          dataUri: raw.uri,
          name: String(raw.name || (inferredKind === 'video' ? 'Video' : 'Image')),
          ext: '',
          fps: Number(raw.fps) > 0 ? Number(raw.fps) : undefined,
          width: Number(raw.width) > 0 ? Number(raw.width) : undefined,
          height: Number(raw.height) > 0 ? Number(raw.height) : undefined,
          size: Number(raw.size) > 0 ? Number(raw.size) : undefined,
        });
      }
    }
    return { entries: out, index: resolvedIndex >= 0 ? resolvedIndex : 0 };
  }

  function collectResourceRoots(entries: PreparedEntry[]): any[] {
    if (!vscodeApi?.Uri?.file) return [];
    const seen = new Set<string>();
    const roots: any[] = [];
    const addDir = (dir: string | undefined) => {
      if (!dir) return;
      const abs = path.resolve(dir);
      if (seen.has(abs)) return;
      seen.add(abs);
      roots.push(vscodeApi.Uri.file(abs));
    };
    if (options.extensionUri) roots.push(options.extensionUri);
    addDir(options.sessionDir);
    addDir(os.tmpdir());
    for (const folder of vscodeApi.workspace?.workspaceFolders || []) {
      if (folder?.uri?.fsPath) addDir(folder.uri.fsPath);
    }
    for (const entry of entries) {
      if (entry.servePath) addDir(path.dirname(entry.servePath));
      if (entry.originalPath) addDir(path.dirname(entry.originalPath));
    }
    return roots;
  }

  function resolveForWebview(webview: any, entries: PreparedEntry[]): ResolvedFullscreenItem[] {
    return entries.map((entry) => {
      let uri = entry.dataUri;
      if (entry.servePath && webview?.asWebviewUri && vscodeApi?.Uri?.file) {
        const fileUri = vscodeApi.Uri.file(entry.servePath);
        const targetUri = entry.serveRevision && typeof fileUri?.with === 'function' ? fileUri.with({ query: entry.serveRevision }) : fileUri;
        uri = String(webview.asWebviewUri(targetUri));
        if (entry.serveRevision && typeof fileUri?.with !== 'function' && !uri.includes('?')) uri += `?${entry.serveRevision}`;
      }
      return {
        kind: entry.kind,
        uri,
        path: entry.originalPath,
        name: entry.name,
        ext: entry.ext,
        ...(entry.fps ? { fps: entry.fps } : {}),
        ...(entry.width ? { width: entry.width } : {}),
        ...(entry.height ? { height: entry.height } : {}),
        ...(entry.size ? { size: entry.size } : {}),
        ...(entry.proxy ? { proxy: true } : {}),
      };
    });
  }

  // Show the window without probing, transcoding, or walking the whole transcript.
  // Resolve only the requested item. A late reply cannot reopen a closed window.
  async function openNative(request: MediaFullscreenOpenRequest, session: number): Promise<boolean> {
    if (!native || !await native.warm()) return false;
    if (session !== generation) return true;
    const items = request.items.map((item) => ({
      kind: item.kind || mediaKindForPath(item.path || '') || 'image',
      name: item.name || path.basename(item.path || ''),
      path: item.path || '',
      uri: !item.path && /^data:(image|video)\//i.test(item.uri || '') ? item.uri : '',
      ext: path.extname(item.path || item.name || '').slice(1).toLowerCase(),
      fps: item.fps,
    }));
    const resolved = new Map<number, Promise<ResolvedFullscreenItem | null>>();
    const resolve = (index: number) => {
      if (!resolved.has(index)) {
        resolved.set(index, prepareEntries([request.items[index]], 0, request.resolveFile || options.resolveFile).then(({ entries }) => {
          const entry = entries[0];
          if (!entry) return null;
          const [item] = resolveForWebview(null, entries);
          if (entry.servePath) item.uri = pathToFileURL(entry.servePath).href;
          return item;
        }));
      }
      return resolved.get(index)!;
    };
    let presented = false;
    const finish = (playback: MediaFullscreenPlayback | null, failed = false) => {
      nativeActive = false;
      current = null;
      generation++;
      native.listen(null);
      if (failed && !presented && request.onFallback) request.onFallback();
      else (request.onClosed || options.onClosed)?.(playback);
    };
    native.listen(async (msg) => {
      if (session !== generation) return;
      if (msg.type === 'closed') { finish(null, true); return; }
      if (msg.session !== session) return;
      if (msg.type === 'present') {
        presented = true;
      } else if (msg.type === 'close' || msg.type === 'openFile') {
        finish(msg.playback || null);
        if (msg.type === 'openFile' && msg.path) await options.openFile?.(msg.path);
      } else if (msg.type === 'download') {
        await options.downloadFile?.({ path: msg.path, name: msg.name, uri: msg.uri });
      } else if (msg.type === 'resolveItem' && Number.isInteger(msg.index) && items[msg.index]) {
        const item = await resolve(msg.index).catch(() => null);
        if (session !== generation) return;
        native.send({ type: 'itemResolved', session, index: msg.index, useInitialPlayback: msg.useInitialPlayback,
          item: item || { ...items[msg.index], error: 'Media unavailable' } });
      }
    });
    nativeActive = native.send({ type: 'update', session, items, index: request.index, playback: request.playback });
    if (!nativeActive) native.listen(null);
    return nativeActive;
  }

  async function open(request: MediaFullscreenOpenRequest): Promise<boolean> {
    if (!request?.items?.length) return false;
    current?.onClosed?.(null);
    current = request;
    const session = ++generation;
    if (native && await openNative(request, session)) return true;
    if (session !== generation) return true;
    current = null;
    if (request.onFallback) { request.onFallback(); return true; }
    // Explorer commands can be invoked with no chat to host the viewer.
    if (!vscodeApi?.window?.createWebviewPanel) return false;
    const rawItems = Array.isArray(request?.items) ? request.items : [];
    const requestedIndex = Math.max(0, Math.min(Math.max(0, rawItems.length - 1), Number(request?.index) || 0));
    const prepared = await prepareEntries(rawItems, requestedIndex, request.resolveFile || options.resolveFile);
    const entries = prepared.entries;
    if (!entries.length) return false;
    const clampedIndex = Math.max(0, Math.min(entries.length - 1, prepared.index));
    const playback = request?.playback && typeof request.playback === 'object' ? request.playback : {};

    // Dispose any prior fullscreen panel cleanly so localResourceRoots cover every new item
    // and the new auxiliary window cleanly enters compact OS fullscreen.
    if (activePanel) {
      const old = activePanel;
      activePanel = null;
      try { old.dispose(); } catch {}
    }
    closingPlayback = null;

    const title = entries[clampedIndex].name || 'Media Fullscreen';
    const panel = vscodeApi.window.createWebviewPanel(
      'clankerMediaFullscreen',
      title,
      vscodeApi.ViewColumn?.Active ?? 1,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: collectResourceRoots(entries),
      },
    );
    activePanel = panel;

    const resolvedItems = resolveForWebview(panel.webview, entries);
    let resolveMounted: (() => void) | null = null;
    const mountedPromise = new Promise<void>((resolve) => { resolveMounted = resolve; });

    panel.webview.onDidReceiveMessage(async (msg: any) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'mounted') {
        resolveMounted?.();
        resolveMounted = null;
      } else if (msg.type === 'close') {
        closingPlayback = msg.playback || null;
        if (activePanel === panel) activePanel = null;
        try { panel.dispose(); } catch {}
      } else if (msg.type === 'openFile' && typeof msg.path === 'string' && msg.path) {
        if (activePanel === panel) activePanel = null;
        try { panel.dispose(); } catch {}
        await Promise.resolve(options.openFile?.(msg.path)).catch(() => {});
      } else if (msg.type === 'download') {
        await Promise.resolve(options.downloadFile?.({ path: msg.path, name: msg.name, uri: msg.uri })).catch(() => {});
      } else if (msg.type === 'resolveItem' && typeof msg.index === 'number') {
        const entry = entries[msg.index];
        if (!entry || !entry.originalPath || activePanel !== panel) return;
        let servePath = entry.originalPath;
        let fps = entry.fps;
        let width = entry.width;
        let height = entry.height;
        let proxy = entry.proxy;
        if (entry.kind === 'video' && options.resolveVideo) {
          try {
            const stat = await fs.promises.stat(entry.originalPath);
            const playable = await options.resolveVideo(entry.originalPath, stat);
            if (playable?.path && fs.existsSync(playable.path)) {
              servePath = await fs.promises.realpath(playable.path).catch(() => playable.path);
            }
            if (playable?.proxy) proxy = true;
            if (playable?.probe?.fps) fps = playable.probe.fps;
            if (playable?.probe?.width) width = playable.probe.width;
            if (playable?.probe?.height) height = playable.probe.height;
          } catch (err) {
            log('lazy resolveVideo fallback:', err);
          }
        }
        entry.servePath = servePath;
        const serveStat = await fs.promises.stat(servePath).catch(() => null);
        entry.serveRevision = serveStat ? `preview=${serveStat.ino || 0}-${serveStat.mtimeMs}-${serveStat.ctimeMs || 0}-${serveStat.size}` : '';
        entry.fps = fps;
        entry.width = width;
        entry.height = height;
        entry.proxy = proxy;
        const resolved = resolveForWebview(panel.webview, [entry])[0];
        if (activePanel === panel) {
          void panel.webview.postMessage({ type: 'itemResolved', index: msg.index, item: resolved });
        }
      }
    });

    panel.webview.html = renderFullscreenHtml(panel.webview.cspSource || '', {
      items: resolvedItems,
      index: clampedIndex,
      playback,
    });

    panel.onDidDispose(() => {
      resolveMounted?.();
      resolveMounted = null;
      if (activePanel === panel) activePanel = null;
      const pb = closingPlayback;
      closingPlayback = null;
      try { (request.onClosed || options.onClosed)?.(pb); } catch {}
    });

    // Detach into a dedicated Auxiliary Window, switch to compact chrome (zero titlebar/tabs/status bar),
    // then put ONLY that auxiliary window into true OS monitor fullscreen.
    let movedToAux = false;
    try {
      await vscodeApi.commands.executeCommand('workbench.action.moveEditorToNewWindow');
      movedToAux = true;
    } catch (err) {
      log('moveEditorToNewWindow unavailable:', err);
    }

    if (movedToAux && activePanel === panel) {
      // Wait for the moved webview to finish mounting (or short settle) so the auxiliary window is active.
      await Promise.race([
        mountedPromise.then(() => new Promise<void>((r) => setTimeout(r, 60))),
        new Promise<void>((r) => setTimeout(r, 180)),
      ]);
      if (activePanel !== panel) return true;
      try {
        await vscodeApi.commands.executeCommand('workbench.action.enableCompactAuxiliaryWindow');
      } catch { /* VS Code < 1.92 fallback: keeps clean auxiliary window */ }
      try {
        await vscodeApi.commands.executeCommand('workbench.action.toggleFullScreen');
      } catch (err) {
        log('toggleFullScreen failed:', err);
      }
    } else if (activePanel === panel) {
      try {
        await vscodeApi.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
      } catch {}
    }

    return true;
  }

  /** Opens a file (from VS Code Editor titlebar or Explorer context menu) + sibling media in its folder. */
  async function openFileWithSiblings(filePath: string): Promise<boolean> {
    const resolved = options.resolveFile
      ? await options.resolveFile(filePath)
      : (fs.existsSync(filePath) ? filePath : null);
    if (!resolved || !mediaKindForPath(resolved)) return false;
    const realTarget = await fs.promises.realpath(resolved).catch(() => resolved);
    const dir = path.dirname(realTarget);
    let siblings: MediaFullscreenInputItem[] = [];
    try {
      const names = (await fs.promises.readdir(dir))
        .filter((name) => Boolean(mediaKindForPath(name)))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
      siblings = names.slice(0, 200).map((name) => ({
        path: path.join(dir, name),
        name,
        kind: mediaKindForPath(name)!,
      }));
    } catch {}
    let idx = siblings.findIndex((s) => path.resolve(s.path || '') === path.resolve(realTarget));
    if (idx < 0) {
      siblings = [{ path: realTarget, name: path.basename(realTarget), kind: mediaKindForPath(realTarget)! }];
      idx = 0;
    }
    return open({ items: siblings, index: idx });
  }

  function cancel(owner: object, requestId?: string) {
    if (current?.owner !== owner || (requestId && current.requestId !== requestId)) return;
    generation++;
    current = null;
    if (nativeActive) {
      nativeActive = false;
      native?.send({ type: 'close' });
      native?.listen(null);
    }
  }

  function dispose() {
    generation++;
    current = null;
    native?.dispose();
    nativeActive = false;
    if (activePanel) {
      const p = activePanel;
      activePanel = null;
      try { p.dispose(); } catch {}
    }
  }

  return { open, warm: () => native?.warm(), hasNative: () => Boolean(native), cancel, openFileWithSiblings, dispose, isOpen: () => nativeActive || Boolean(activePanel) };
}

module.exports = {
  createNativeMediaWindow: (logger: (...args: any[]) => void) => createMediaWindow(
    () => renderFullscreenHtml('file:', { items: [], index: 0, playback: {} }), logger),
  VIDEO_EXTS,
  IMAGE_EXTS,
  mediaKindForPath,
  renderFullscreenHtml,
  createMediaFullscreenManager,
};
