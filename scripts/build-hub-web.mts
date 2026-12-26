// Builds the hub's web page (apps/hub-web) into a folder: node scripts/build-hub-web.mts <folder>.
// core/clankerd/build.rs runs it. Node removes the types itself, so the Rust build needs no npm packages.
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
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
for (const name of ['app', 'dom', 'markdown', 'view']) {
  const code = stripTypeScriptTypes(fs.readFileSync(path.join(source, `${name}.ts`), 'utf8'));
  // Types leave blanks behind; browsers load the file under its .js name.
  fs.writeFileSync(path.join(out, `${name}.js`), code.replace(/[ \t]+$/gm, '').replace(/(from '\.\/\w+)\.ts'/g, "$1.js'"));
}
