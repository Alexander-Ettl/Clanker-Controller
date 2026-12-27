#!/usr/bin/env node
// Packs every folder in modules/ into clanker-module-<id>-<version>.tgz and writes the catalog the extension ships with.
//   node scripts/build-modules.mts --out <dir>                       catalog.json names the archives beside it (development)
//   node scripts/build-modules.mts --out <dir> --base-url <url>      catalog.json names <url>/<archive> (release)
// The same sources give the same bytes, so every platform package of a release carries the same hashes. See modules/README.md.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
type Files = Map<string, Buffer>;

function addTree(files: Files, dir: string, prefix: string, keep: (name: string) => boolean = () => true): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__pycache__') continue;
    const full = path.join(dir, entry.name), rel = `${prefix}${entry.name}`;
    if (entry.isDirectory()) addTree(files, full, `${rel}/`, keep);
    else if (keep(entry.name)) files.set(rel, fs.readFileSync(full));
  }
}

/** Plain ustar with fixed owner, mode and time; the installer refuses anything else. */
function tar(files: Files): Buffer {
  const parts: Buffer[] = [];
  for (const [name, data] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (Buffer.byteLength(name) > 100) throw new Error(`Module file name is too long for the archive: ${name}`);
    const head = Buffer.alloc(512);
    head.write(name, 0); head.write('0000644\0', 100); head.write('0000000\0', 108); head.write('0000000\0', 116);
    head.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124); head.write('00000000000\0', 136);
    head.write('        ', 148); head.write('0', 156); head.write('ustar\x0000', 257, 'latin1');
    head.write(`${head.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, '0')}\0 `, 148);
    parts.push(head, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

export async function buildModules({ out, baseUrl = '' }: { out: string; baseUrl?: string }): Promise<{ id: string; archive: string; size: number }[]> {
  if (baseUrl && !/^https:\/\//.test(baseUrl)) throw new Error('--base-url must start with https://');
  fs.mkdirSync(out, { recursive: true });
  const catalog: object[] = [], built: { id: string; archive: string; size: number }[] = [];
  for (const folder of fs.readdirSync(path.join(root, 'modules')).sort()) {
    const dir = path.join(root, 'modules', folder), manifestFile = path.join(dir, 'plugin.json');
    if (!fs.existsSync(manifestFile)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')), own = manifest.clanker;
    if (own?.id !== folder) throw new Error(`modules/${folder}/plugin.json must have clanker.id "${folder}".`);
    for (const key of ['title', 'summary', 'useWhen', 'commands', 'permissions', 'programs']) if (!own[key]) throw new Error(`modules/${folder}/plugin.json lacks clanker.${key}.`);
    const program = await esbuild.build({
      entryPoints: [path.join(dir, 'src', 'main.ts')], bundle: true, minify: true, platform: 'node', format: 'cjs', target: 'node20', write: false, logLevel: 'warning', absWorkingDir: root,
      // A module may use its own files and Node. Reaching into the extension would tie it to one version of it.
      plugins: [{ name: 'module-boundary', setup(build) {
        build.onResolve({ filter: /.*/ }, (args) => {
          if (args.kind === 'entry-point' || args.path.startsWith('node:')) return null;
          const target = path.resolve(args.resolveDir, args.path);
          return args.path.startsWith('.') && target.startsWith(dir + path.sep) ? null : { errors: [{ text: `modules/${folder} may not import ${args.path}` }] };
        });
      } }],
    });
    const files: Files = new Map([['main.js', Buffer.from(program.outputFiles[0].contents)], ['plugin.json', fs.readFileSync(manifestFile)], ['LICENSE', fs.readFileSync(path.join(root, 'LICENSE'))]]);
    addTree(files, path.join(dir, 'src'), '', (name) => !name.endsWith('.ts'));
    addTree(files, path.join(dir, 'skills'), 'skills/');
    const bytes = zlib.gzipSync(tar(files), { level: 9 });
    bytes[9] = 255; // the gzip header names the operating system; "unknown" keeps the hash the same everywhere
    const name = `clanker-module-${own.id}-${manifest.version}.tgz`, archive = path.join(out, name);
    fs.writeFileSync(archive, bytes);
    const { schema: _schema, ...shown } = own;
    catalog.push({ ...shown, version: manifest.version, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), ...(baseUrl ? { url: `${baseUrl.replace(/\/$/, '')}/${name}` } : { file: name }) });
    built.push({ id: own.id, archive, size: bytes.length });
  }
  fs.writeFileSync(path.join(out, 'catalog.json'), `${JSON.stringify({ schema: 1, modules: catalog }, null, 1)}\n`);
  return built;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const opt = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : ''; };
  if (!opt('--out')) { console.error('usage: node scripts/build-modules.mts --out <dir> [--base-url https://...]'); process.exit(2); }
  for (const m of await buildModules({ out: path.resolve(opt('--out')), baseUrl: opt('--base-url') })) console.log(`${m.id}: ${m.archive} (${Math.round(m.size / 1024)} KB)`);
}
