'use strict';

const fs = require('node:fs');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');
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
  ...(fs.existsSync(path.join(repoRoot, 'modules')) ? fs.readdirSync(path.join(repoRoot, 'modules')).flatMap((id) => ['src', 'test'].flatMap((part) => {
    const full = path.join(repoRoot, 'modules', id, part);
    return fs.existsSync(full) ? fs.readdirSync(full).filter((name) => name.endsWith('.ts')).map((name) => path.relative(root, path.join(full, name))) : [];
  })) : []),
];

const isVendoredBundle = (rel: string) => /^(?:extensions\/chat\/(?:lib|media)\/vendor)\//.test(rel);

const UNPACKED_BUILD_DIRS = new Set([
  '.git',
  '.vscode-test',
  '.worktrees',
  '.wrangler',
  'node_modules',
  'out',
  'dist',
  'target',
]);

function checkNoNewJsPolicy(): string[] {
  const violations: string[] = [];
  if (!fs.existsSync(path.join(repoRoot, 'package.json'))) return violations;
  if (fs.existsSync(path.join(repoRoot, '.git'))) {
    // Committed files must still be checked when they match an ignore rule.
    const paths: string = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
      '*.js', '*.mjs', '*.cjs'], { cwd: repoRoot, encoding: 'utf8' });
    return paths.split('\0').filter((rel) => rel && !isVendoredBundle(rel));
  }
  const walk = (dir: string, relPrefix: string) => {
    let entries: import('node:fs').Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (UNPACKED_BUILD_DIRS.has(entry.name)) continue;
        const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (isVendoredBundle(nextRel + '/') || nextRel === 'apps/proposal/public/real-ui') continue;
        walk(path.join(dir, entry.name), nextRel);
      } else if (/\.(?:js|mjs|cjs)$/.test(entry.name)) {
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        violations.push(rel);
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

// Another computer is offered an update when this computer's service has a higher version, so a release has to raise both.
const textOf = (file: string): string => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
const extensionVersion = JSON.parse(textOf(path.join(root, 'package.json')) || '{}').version;
const coreVersion = /^version = "([^"]+)"/m.exec(textOf(path.join(repoRoot, 'core', 'Cargo.toml')))?.[1];
if (coreVersion !== extensionVersion) {
  failed += 1;
  console.error(`core/Cargo.toml: version ${coreVersion} differs from extensions/chat/package.json (${extensionVersion})`);
}

if (failed) process.exitCode = 1;
