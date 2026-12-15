#!/usr/bin/env node
// Compiles the TypeScript extension host (`extensions/chat/extension.ts`) and standalone CLI/worker
// entrypoints into gitignored `extensions/chat/out/` for linked VS Code / Antigravity dev installs.
// Usage: node scripts/build-host.mts
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chatDir = path.join(root, 'extensions', 'chat');
const libDir = path.join(chatDir, 'lib');
const outRoot = path.join(chatDir, 'out');
const outLibDir = path.join(outRoot, 'lib');

const STANDALONES = [
  'clanker-agent.ts',
  'clanker-ctl.ts',
  'clanker-preview.ts',
  'clanker-secret.ts',
  'loop-workspace.ts',
  'reaction-mcp.ts',
  'run-due-cli.ts',
  'spell-worker.ts',
];

const VERBATIM_FILES = new Set([
  path.join(libDir, 'vendor', 'hunspell', 'index.js'),
  path.join(libDir, 'vendor', 'pdf-lib', 'pdf-lib.min.js'),
]);

const EXTERNAL_ASSET_PREFIXES = [
  path.join(chatDir, 'media') + path.sep,
  path.join(chatDir, 'cloud-warmup') + path.sep,
];

const standaloneSrcSet = new Set(STANDALONES.map((name) => path.join(libDir, name)));
const standaloneOutOf = (srcFile: string) => path.join(outLibDir, path.basename(srcFile).replace(/\.ts$/, '.js'));

function toRelImport(fromDir: string, targetFile: string) {
  const rel = path.relative(fromDir, targetFile).split(path.sep).join('/');
  return rel.startsWith('.') ? rel : `./${rel}`;
}

function resolveLocal(fromFile: string, spec: string): string | null {
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const c of [base, `${base}.ts`, `${base}.js`, `${base}.cjs`, `${base}.json`, path.join(base, 'index.ts'), path.join(base, 'index.js')]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

function createPlugin(emitDir: string, selfEntry: string): esbuild.Plugin {
  return {
    name: 'clanker-dev-host',
    setup(build) {
      build.onResolve({ filter: /^\./ }, (args) => {
        if (!args.importer) return null;
        const base = path.resolve(path.dirname(args.importer), args.path);
        if (EXTERNAL_ASSET_PREFIXES.some((p) => base.startsWith(p))) {
          const target = resolveLocal(args.importer, args.path) || (/\.[a-z0-9]+$/i.test(base) ? base : `${base}.js`);
          return { path: toRelImport(emitDir, target), external: true };
        }
        const resolved = resolveLocal(args.importer, args.path);
        if (!resolved || resolved === selfEntry) return null;
        if (standaloneSrcSet.has(resolved)) {
          return { path: toRelImport(emitDir, standaloneOutOf(resolved)), external: true };
        }
        if (VERBATIM_FILES.has(resolved)) {
          return { path: toRelImport(emitDir, resolved), external: true };
        }
        return null;
      });
    },
  };
}

export async function buildHost() {
  const t0 = performance.now();
  fs.mkdirSync(outLibDir, { recursive: true });

  const extEntry = path.join(chatDir, 'extension.ts');
  const extOut = path.join(outRoot, 'extension.js');
  await esbuild.build({
    entryPoints: [extEntry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: extOut,
    external: ['vscode', 'esbuild'],
    plugins: [createPlugin(outRoot, extEntry)],
    logLevel: 'warning',
  });
  new vm.Script(fs.readFileSync(extOut, 'utf8'), { filename: 'extension.js' });

  for (const name of STANDALONES) {
    const src = path.join(libDir, name);
    const outFile = standaloneOutOf(src);
    await esbuild.build({
      entryPoints: [src],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      outfile: outFile,
      external: ['vscode', 'esbuild'],
      plugins: [createPlugin(outLibDir, src)],
      logLevel: 'warning',
    });
    new vm.Script(fs.readFileSync(outFile, 'utf8'), { filename: path.basename(outFile) });
    if (process.platform !== 'win32') {
      try { fs.chmodSync(outFile, 0o755); } catch { /* ignore */ }
    }
  }

  const ms = Math.round(performance.now() - t0);
  console.log(`Built host bundle -> ${path.relative(root, outRoot)} (extension.js + ${STANDALONES.length} standalones in ${ms}ms)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  await buildHost();
}
