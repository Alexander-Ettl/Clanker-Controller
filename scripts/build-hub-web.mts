// Builds the hub's web page (apps/hub-web) into a folder: node scripts/build-hub-web.mts <folder>.
// core/clankerd/build.rs runs it. Node removes the types itself, so the Rust build needs no npm packages.
import fs from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import path from 'node:path';

const out = process.argv[2];
if (!out) throw new Error('usage: node scripts/build-hub-web.mts <folder>');
const root = path.resolve(import.meta.dirname, '..');
const source = path.join(root, 'apps', 'hub-web');
fs.mkdirSync(out, { recursive: true });
for (const name of ['index.html', 'style.css', 'manifest.webmanifest']) fs.copyFileSync(path.join(source, name), path.join(out, name));
const media = path.join(root, 'extensions', 'chat', 'media');
fs.copyFileSync(path.join(media, 'icon.png'), path.join(out, 'icon.png'));
fs.writeFileSync(path.join(out, 'icon.svg'), fs.readFileSync(path.join(media, 'clanker-dark.svg'), 'utf8').replace('#C5C5C5', '#8a8f9c'));
// The same provider marks as in the editor, as files: the page's rules allow no markup from strings.
const scripts = path.join(root, 'extensions', 'chat');
const icons: { AGENT_ICONS?: Record<string, string> } = {};
new Function('window', stripTypeScriptTypes(fs.readFileSync(path.join(scripts, 'webview-src', 'scripts', 'agent-icons.ts'), 'utf8')))(icons);
const catalog = createRequire(import.meta.url)(path.join(scripts, 'lib', 'acp-catalog.ts'));
const logos: Record<string, string> = { ...icons.AGENT_ICONS, copilot: catalog.ACP_BRAND_ICONS.copilot };
const colors: Record<string, string> = { claude: '#f0925f' };
for (const agent of ['claude', 'codex', 'gemini', 'copilot', 'grok']) {
  const svg = logos[agent].replace('<svg', `<svg color="${colors[agent] || '#8a8f9c'}"`);
  fs.writeFileSync(path.join(out, `agent-${agent}.svg`), /xmlns=/.test(svg) ? svg : svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"'));
}
for (const name of ['app', 'dom', 'markdown', 'overview', 'view']) {
  const code = stripTypeScriptTypes(fs.readFileSync(path.join(source, `${name}.ts`), 'utf8'));
  // Types leave blanks behind; browsers load the file under its .js name.
  fs.writeFileSync(path.join(out, `${name}.js`), code.replace(/[ \t]+$/gm, '').replace(/(from '\.\/\w+)\.ts'/g, "$1.js'"));
}
