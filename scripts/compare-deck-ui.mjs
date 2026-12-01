// Proves the deck's copy of the chat page is the real one: renders the page the extension serves (ai-chat-panel/media, straight from
// the source) and the deck's built copy (site-v1-proposal/public/real-ui) with the same fake host, the same data and a pinned clock,
// then compares the screenshots pixel by pixel. Exit code 1 when they differ.
//   node scripts/compare-deck-ui.mjs [--out=/tmp/deck-compare] [--width=1000] [--height=1050]
import Module, { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const panel = path.join(root, 'ai-chat-panel');
const pub = path.join(root, 'site-v1-proposal', 'public');
const args = process.argv.slice(2);
const flag = (name, fallback) => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const outDir = flag('out', '/tmp/deck-compare'), width = +flag('width', 1000), height = +flag('height', 1050);
fs.mkdirSync(outDir, { recursive: true });

require('./deck-catalog.cjs').seed();
const uri = file => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require(path.join(panel, 'extension'));
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: { sidebar: true }, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex' });
const sourceHtml = host.renderHtml({ cspSource: '', asWebviewUri: value => '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') }).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '').replace('<head>', '<head>\n<script src="/deck-host.js"></script>');
Module._load = originalLoad;

const TYPES = { '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.wasm': 'application/wasm' };
const serve = (page, { html, base, prefix }) => page.route('http://deck.test/**', route => {
  const pathname = new URL(route.request().url()).pathname;
  const send = file => route.fulfill({ contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
  if (pathname === '/deck-host.js') return send(path.join(root, 'scripts', 'deck-host.js'));
  if (pathname === '/scenario.json') return send(path.join(pub, 'scenario.json'));
  if (pathname.startsWith('/img/')) return send(path.join(pub, pathname));
  const file = path.join(base, pathname.replace(prefix, ''));
  return fs.existsSync(file) && fs.statSync(file).isFile() ? send(file) : route.fulfill({ status: 404 });
});

async function shot(browser, name, source) {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
  await page.clock.install({ time: new Date(2026, 2, 2, 8, 0, 0) });
  await page.clock.pauseAt(new Date(2026, 2, 2, 8, 0, 1));
  await serve(page, source);
  await page.goto('http://deck.test/');
  for (let i = 0; i < 12; i++) { await page.clock.runFor(500); await page.waitForTimeout(150); }
  await page.waitForFunction(() => document.querySelectorAll('.tool-card').length > 5 && document.querySelectorAll('.project-icon').length >= 3);
  for (let i = 0; i < 8; i++) { await page.clock.runFor(500); await page.waitForTimeout(100); }
  const file = path.join(outDir, `${name}.png`);
  await page.screenshot({ path: file, animations: 'disabled' });
  await page.close();
  return file;
}

const deckIndex = fs.readFileSync(path.join(pub, 'real-ui', 'index.html'), 'utf8').replace('/real-ui/deck-host.js', '/deck-host.js').replaceAll('/real-ui/', '/');
const browser = await chromium.launch({ headless: true });
try {
  const a = await shot(browser, 'source', { html: sourceHtml, base: path.join(panel, 'media'), prefix: '' });
  const b = await shot(browser, 'deck', { html: deckIndex, base: path.join(pub, 'real-ui'), prefix: '' });
  const diffPath = path.join(outDir, 'diff.png');
  const result = JSON.parse(execFileSync('python3', ['-c', `
import json, sys
from PIL import Image, ImageChops
a = Image.open(sys.argv[1]).convert('RGB')
b = Image.open(sys.argv[2]).convert('RGB')
assert a.size == b.size, f'size mismatch: {a.size} vs {b.size}'
diff = ImageChops.difference(a, b)
pa, pb = a.tobytes(), b.tobytes()
differing = 0
worst = 0
out = bytearray(len(pa))
for i in range(0, len(pa), 3):
    d = max(abs(pa[i]-pb[i]), abs(pa[i+1]-pb[i+1]), abs(pa[i+2]-pb[i+2]))
    if d:
        differing += 1
        if d > worst: worst = d
        out[i] = 255
Image.frombytes('RGB', a.size, bytes(out)).save(sys.argv[3])
print(json.dumps({'width': a.size[0], 'height': a.size[1], 'total': a.size[0]*a.size[1], 'differing': differing, 'worst': worst}))
`, a, b, diffPath], { encoding: 'utf8' }));
  console.log(`compared ${result.width}x${result.height}: ${result.differing} of ${result.total} pixels differ (${(result.differing / result.total * 100).toFixed(4)}%), largest channel difference ${result.worst}/255`);
  console.log(`pictures: ${outDir}/source.png, deck.png, diff.png`);
  process.exitCode = result.differing === 0 ? 0 : 1;
} finally { await browser.close(); }
