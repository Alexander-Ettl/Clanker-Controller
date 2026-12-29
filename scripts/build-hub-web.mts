// Builds the hub's web page (apps/hub-web) into a folder: node scripts/build-hub-web.mts <folder>.
// core/clankerd/build.rs runs it. Uses esbuild when available to bundle & minify into a single app.js
// and minified style.css, adds content-hash ?v= query strings for immutable caching, and pre-gzips
// assets at level 9 so clankerd serves them with zero runtime compression CPU.
// Falls back to Node's built-in stripTypeScriptTypes when esbuild is absent.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import zlib from 'node:zlib';

const out = process.argv[2];
if (!out) throw new Error('usage: node scripts/build-hub-web.mts <folder>');
const root = path.resolve(import.meta.dirname, '..');
const source = path.join(root, 'apps', 'hub-web');
const req = createRequire(import.meta.url);

fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(path.join(source, 'manifest.webmanifest'), path.join(out, 'manifest.webmanifest'));

const media = path.join(root, 'extensions', 'chat', 'media');
fs.copyFileSync(path.join(media, 'icon.png'), path.join(out, 'icon.png'));
fs.writeFileSync(
  path.join(out, 'icon.svg'),
  fs.readFileSync(path.join(media, 'clanker-dark.svg'), 'utf8').replace('#C5C5C5', '#8a8f9c'),
);

// The same provider marks as in the editor, as files: the page's rules allow no markup from strings.
const scripts = path.join(root, 'extensions', 'chat');
const icons: { AGENT_ICONS?: Record<string, string> } = {};
new Function(
  'window',
  stripTypeScriptTypes(fs.readFileSync(path.join(scripts, 'webview-src', 'scripts', 'agent-icons.ts'), 'utf8')),
)(icons);
const catalog = req(path.join(scripts, 'lib', 'acp-catalog.ts'));
const logos: Record<string, string> = { ...icons.AGENT_ICONS, copilot: catalog.ACP_BRAND_ICONS.copilot };
const colors: Record<string, string> = { claude: '#f0925f' };
for (const agent of ['claude', 'codex', 'gemini', 'copilot', 'grok']) {
  const svg = logos[agent].replace('<svg', `<svg color="${colors[agent] || '#8a8f9c'}"`);
  fs.writeFileSync(
    path.join(out, `agent-${agent}.svg`),
    /xmlns=/.test(svg) ? svg : svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"'),
  );
}

let esbuild: typeof import('esbuild') | null = null;
try {
  esbuild = req('esbuild');
} catch {
  esbuild = null;
}

if (esbuild) {
  esbuild.buildSync({
    entryPoints: [path.join(source, 'app.ts')],
    outfile: path.join(out, 'app.js'),
    bundle: true,
    minify: true,
    format: 'esm',
    target: ['es2022', 'safari16'],
    charset: 'utf8',
    legalComments: 'none',
  });
  const cssRaw = fs.readFileSync(path.join(source, 'style.css'), 'utf8');
  const cssMin = esbuild.transformSync(cssRaw, { loader: 'css', minify: true, target: ['es2022', 'safari16'] });
  fs.writeFileSync(path.join(out, 'style.css'), cssMin.code);
} else {
  fs.copyFileSync(path.join(source, 'style.css'), path.join(out, 'style.css'));
  for (const name of ['app', 'dom', 'markdown', 'overview', 'view']) {
    const code = stripTypeScriptTypes(fs.readFileSync(path.join(source, `${name}.ts`), 'utf8'));
    // Types leave blanks behind; browsers load the file under its .js name.
    fs.writeFileSync(
      path.join(out, `${name}.js`),
      code.replace(/[ \t]+$/gm, '').replace(/(from '\.\/\w+)\.ts'/g, "$1.js'"),
    );
  }
}

const tagOf = (file: string): string =>
  crypto.createHash('sha256').update(fs.readFileSync(path.join(out, file))).digest('hex').slice(0, 16);

// Stamp content-hash query strings onto index.html links so clankerd can serve them with immutable caching.
let html = fs.readFileSync(path.join(source, 'index.html'), 'utf8');
for (const asset of ['style.css', 'app.js', 'icon.svg', 'icon.png', 'manifest.webmanifest']) {
  if (fs.existsSync(path.join(out, asset))) {
    const tag = tagOf(asset);
    html = html.replace(`"/${asset}"`, `"/${asset}?v=${tag}"`);
  }
}
fs.writeFileSync(path.join(out, 'index.html'), html);

// Pre-compress text/SVG assets at gzip level 9 so clankerd serves pre-compressed bytes with zero runtime CPU.
for (const file of fs.readdirSync(out)) {
  if (!/\.(html|js|css|svg|webmanifest)$/.test(file)) continue;
  const raw = fs.readFileSync(path.join(out, file));
  if (raw.length < 256) continue;
  const gz = zlib.gzipSync(raw, { level: 9 });
  if (gz.length + 24 < raw.length) {
    fs.writeFileSync(path.join(out, `${file}.gz`), gz);
  }
}
