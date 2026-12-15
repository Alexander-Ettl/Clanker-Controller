// Opens the REAL chat page (the HTML the extension serves, with its real stylesheets and scripts) in a browser page,
// against the fake host. Nothing is sent to a CLI or a model.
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
    const webviewBundle = resolveWebviewBundle();
    const devOutDir = path.resolve(externalWebviewOutDir());
    cachedHtml.set(key, host.renderHtml({
      cspSource: origin,
      asWebviewUri(value) {
        const resolved = path.resolve(value.fsPath);
        if (resolved.startsWith(devOutDir + path.sep)) {
          return `${origin}/__webview_dist/${path.basename(resolved)}`;
        }
        if (webviewBundle && !webviewBundle.packaged && resolved.startsWith(path.resolve(webviewBundle.dir) + path.sep)) {
          return `${origin}/__webview_dist/${path.basename(resolved)}`;
        }
        return origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/');
      },
    }));
  } finally { Module._load = originalLoad; }
  return cachedHtml.get(key);
}

/** A page showing the chat window. `problems` collects page errors, console errors and failed requests as they happen. */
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
    if (pathname.startsWith('/__webview_dist/')) {
      const name = path.basename(pathname);
      const devFile = path.join(externalWebviewOutDir(), name);
      if (fs.existsSync(devFile)) {
        return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(devFile) });
      }
      const bundle = resolveWebviewBundle();
      if (bundle) {
        const bundledSibling = path.join(bundle.dir, name);
        if (fs.existsSync(bundledSibling)) {
          return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(bundledSibling) });
        }
      }
      problems.push({ kind: 'request-failed', detail: `404 ${pathname}` });
      return route.fulfill({ status: 404 });
    }
    const file = path.resolve(media, '.' + pathname);
    if (file.startsWith(media + path.sep) && fs.existsSync(file)) {
      return route.fulfill({ contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
    }
    if (pathname.endsWith('.js')) {
      const compiled = resolveMediaScriptPath(path.basename(pathname));
      if (compiled && fs.existsSync(compiled.file)) {
        return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(compiled.file) });
      }
    }
    problems.push({ kind: 'request-failed', detail: `404 ${pathname}` });
    return route.fulfill({ status: 404 });
  });
  // A pinned wall clock, so times and "in 20m" read the same on every run and pictures and trees can be compared.
  if (!realTime) await page.clock.install({ time: new Date(2026, 2, 2, 8, 0, 0) }); // realTime: benchmarks measure the real timers, not a fake clock's wrapper
  await page.addInitScript(installFakeHost);
  await page.goto(origin);
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  // The page stays inert (and invisible) until its styles are confirmed, two frames after start-up. Typing or clicking before
  // that goes nowhere: scenarios that filled the composer straight away lost the text in about one run in four.
  await page.waitForFunction(() => !document.body.inert && !document.documentElement.hasAttribute('data-ui-loading'));
  return { page, problems };
}
