// Builds the REAL chat page (the HTML, stylesheets and scripts the extension serves) into the proposal deck, so the "Now" half of the
// Now vs Goal slide is the product's own UI, not a drawing of it. A tiny fake host feeds it invented data (public/scenario.json).
//   node scripts/build-deck-ui.mts
// Output: apps/proposal/public/real-ui/ (generated; rerun after changing extensions/chat/media). Hover works, clicks do nothing.
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const panel = path.join(root, 'extensions', 'chat');
const outArg = process.argv.find(arg => arg.startsWith('--out='));
const out = outArg ? path.resolve(outArg.slice('--out='.length)) : path.join(root, 'apps', 'proposal', 'public', 'real-ui');

require('./deck-catalog.cts').seed();
const uri = file => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  // Both Atlas and the standalone presentation use this synthetic host. Never discover
  // the builder's installed programs or embed their absolute paths in demo HTML.
  if (request === './lib/cad-programs.ts') {
    return { ...originalLoad.call(this, request, parent, isMain), detectInstalledCadPrograms: () => [] };
  }
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require(path.join(panel, 'extension.ts'));
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: { sidebar: true }, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex' });
const extraCopies = new Map();
let html = host.renderHtml({
  cspSource: '',
  asWebviewUri: value => {
    const rel = path.relative('/panel/media', value.fsPath).replaceAll('\\', '/');
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return '/real-ui/' + rel;
    const base = path.basename(value.fsPath);
    if (fs.existsSync(value.fsPath)) extraCopies.set(base, value.fsPath);
    return '/real-ui/' + base;
  },
});
Module._load = originalLoad;

if (!html.includes('window.CAD_DETECTED_PROGRAMS = [];')) throw new Error('Expected an empty CAD program list in the demo');
html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
html = html.replace('<head>', '<head>\n<script src="/real-ui/deck-host.js"></script>');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.cpSync(path.join(panel, 'media'), out, { recursive: true, filter: src => !src.includes(`${path.sep}vendor${path.sep}pdfjs`) && !src.endsWith('.test.js') });
for (const [base, src] of extraCopies) fs.copyFileSync(src, path.join(out, base));
const deckHostJs = esbuild.transformSync(fs.readFileSync(path.join(root, 'scripts', 'deck-host.ts'), 'utf8'), { loader: 'ts', target: 'es2022', sourcefile: 'deck-host.ts' }).code;
fs.writeFileSync(path.join(out, 'deck-host.js'), deckHostJs);
fs.writeFileSync(path.join(out, 'index.html'), html);
console.log('real-ui written:', path.relative(root, out), `(${Math.round(html.length / 1024)} KB html)`);
