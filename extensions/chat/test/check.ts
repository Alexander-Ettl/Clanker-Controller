'use strict';

// P17-U: syntax check for every extension, lib, media, and TypeScript script, plus
// the Rust-first / TypeScript-only policy guard (rejects unallowlisted .js/.mjs/.cjs files).
// Parses in-process (no `node --check` subprocess per file), prints nothing on
// success, and names the file and error on failure.

const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const repoRoot = path.resolve(root, '..', '..');
const dirs = ['lib', 'lib/providers', 'media', 'webview-src/scripts', 'test', 'test/fake-cli', 'test/fake-cli/scripts'];
const files = [
  ...(fs.existsSync(path.join(root, 'extension.js')) ? ['extension.js'] : []),
  ...(fs.existsSync(path.join(root, 'extension.ts')) ? ['extension.ts'] : []),
  ...dirs.flatMap((dir) => {
    const full = path.join(root, dir);
    if (!fs.existsSync(full)) return [];
    return fs.readdirSync(full)
      .filter((name) => /\.(?:js|ts)$/.test(name) && !name.endsWith('.d.ts'))
      .map((name) => `${dir}/${name}`);
  }),
];

// Strict zero-JS policy: zero first-party .js/.mjs/.cjs files are allowed anywhere outside vendored assets.
const ALLOWED_JS_FILES = new Set<string>([]);

const SKIP_POLICY_DIRS = new Set([
  '.git',
  '.vscode-test',
  '.worktrees',
  '.wrangler',
  'node_modules',
  'out',
  'dist',
  'target',
  'vendor',
  'public',
]);

function checkNoNewJsPolicy(): string[] {
  const violations: string[] = [];
  if (!fs.existsSync(path.join(repoRoot, 'package.json'))) return violations;
  const walk = (dir: string, relPrefix: string) => {
    let entries: import('node:fs').Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_POLICY_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        // Skip generated/gitignored webview runtime outputs under extensions/chat/media
        const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (nextRel === 'extensions/chat/media') continue;
        walk(path.join(dir, entry.name), nextRel);
      } else if (/\.(?:js|mjs|cjs)$/.test(entry.name)) {
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (!ALLOWED_JS_FILES.has(rel)) violations.push(rel);
      }
    }
  };
  walk(repoRoot, '');
  return violations;
}

let failed = 0;
for (const file of files) {
  let source = fs.readFileSync(path.join(root, file), 'utf8').replace(/^#!.*/, '');
  try {
    if (file.endsWith('.ts')) {
      if (typeof Module.stripTypeScriptTypes === 'function') {
        source = Module.stripTypeScriptTypes(source, { mode: 'strip' });
      } else {
        continue;
      }
    }
    // The CommonJS wrapper, so top-level `return` and `require` parse as they do in Node.
    new vm.Script(`(function (exports, require, module, __filename, __dirname) {${source}\n})`, { filename: file });
  } catch (error: any) {
    failed += 1;
    console.error(`${file}: ${error.message}`);
  }
}

for (const rel of checkNoNewJsPolicy()) {
  failed += 1;
  console.error(`${rel}: violates Rust-first / TypeScript-only policy (migrate to Rust or .ts/.mts/.cts)`);
}

if (failed) process.exitCode = 1;
