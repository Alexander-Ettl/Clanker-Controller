import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installFakeHost } from './fake-host.mts';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
export const media = path.resolve(here, '..', '..', 'media');
export const origin = 'http://127.0.0.1';
const { resolveWebviewBundle, externalWebviewOutDir, resolveMediaScriptPath } = require(path.join(here, '..', '..', 'lib', 'webview-assets.ts'));
const TYPES = { '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png' };

// The webview bundle is built outside the checkout (see lib/webview-assets.ts), so a page that only serves media/ boots
// without its script. Every harness maps and serves assets through these two helpers.
export function webviewUri(value) {
  const resolved = path.resolve(value.fsPath);
  const bundle = resolveWebviewBundle();
  if (resolved.startsWith(path.resolve(externalWebviewOutDir()) + path.sep) || (bundle && !bundle.packaged && resolved.startsWith(path.resolve(bundle.dir) + path.sep))) {
    return `${origin}/__webview_dist/${path.basename(resolved)}`;
  }
  return origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/');
}

/** Fulfills a webview asset request, or returns null so the caller can 404 or serve its own fixture. */
export function serveAsset(route, pathname) {
  const send = (file, type = TYPES[path.extname(file)] || 'application/octet-stream') => route.fulfill({ contentType: type, body: fs.readFileSync(file) });
  if (pathname.startsWith('/__webview_dist/')) {
    const name = path.basename(pathname);
    const devFile = path.join(externalWebviewOutDir(), name);
    if (fs.existsSync(devFile)) return send(devFile, 'text/javascript');
    const bundle = resolveWebviewBundle();
    const bundledSibling = bundle && path.join(bundle.dir, name);
    return bundledSibling && fs.existsSync(bundledSibling) ? send(bundledSibling, 'text/javascript') : null;
  }
  const file = path.resolve(media, '.' + pathname);
  if (file.startsWith(media + path.sep) && fs.existsSync(file)) return send(file);
  const compiled = pathname.endsWith('.js') && resolveMediaScriptPath(path.basename(pathname));
  return compiled && fs.existsSync(compiled.file) ? send(compiled.file, 'text/javascript') : null;
}

const cachedHtml = new Map();
function chatHtml(sidebar, glassRendering, reducedEffects) {
  const key = `${sidebar}:${glassRendering}:${reducedEffects}`;
  if (cachedHtml.has(key)) return cachedHtml.get(key);
  require(path.join(here, '..', 'model-fixture.ts')).seedModels();
  const uri = file => ({ fsPath: file, toString: () => file });
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (name, fallback) => ({ glassRendering, reducedEffects })[name] || fallback }) } };
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const { ChatWindowHost } = require(path.join(here, '..', '..', 'extension.ts'));
    const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: { sidebar }, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex' });
    cachedHtml.set(key, host.renderHtml({ cspSource: origin, asWebviewUri: webviewUri }));
  } finally { Module._load = originalLoad; }
  return cachedHtml.get(key);
}

export async function openChat(browser, { width, height, sidebar = false, scale = 1, queueLoading, realTime = false, glassRendering = 'auto', reducedEffects = false, hasTouch = false }) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale, hasTouch });
  const problems = [];
  page.on('pageerror', error => problems.push({ kind: 'page-error', detail: error.message.slice(0, 300) }));
  page.on('console', message => { if (message.type() === 'error') problems.push({ kind: 'console-error', detail: message.text().slice(0, 300) }); });
  await page.route(`${origin}/**`, route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/') {
      const html = chatHtml(sidebar, glassRendering, reducedEffects);
      return route.fulfill({ contentType: 'text/html', body: queueLoading === undefined ? html : html.replace(/window\.INITIAL_QUEUE_LOADING = [^;]*;/, `window.INITIAL_QUEUE_LOADING = ${JSON.stringify(queueLoading)};`) });
    }
    const served = serveAsset(route, pathname);
    if (served) return served;
    problems.push({ kind: 'request-failed', detail: `404 ${pathname}` });
    return route.fulfill({ status: 404 });
  });
  if (!realTime) await page.clock.install({ time: new Date(2026, 2, 2, 8, 0, 0) }); // realTime: benchmarks measure the real timers, not a fake clock's wrapper
  await page.addInitScript(installFakeHost);
  await page.goto(origin);
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  await page.waitForFunction(() => !document.body.inert && !document.documentElement.hasAttribute('data-ui-loading'));
  return { page, problems };
}
