'use strict';

// Centralized, symlink-safe monorepo path resolution for extensions/chat.
// Linked VS Code / Antigravity installs run from ~/.vscode/extensions/local.ai-chat-panel-*,
// so sibling/monorepo folders must always be resolved from fs.realpathSync(__dirname).
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');

interface PathLookupOptions {
  env?: NodeJS.ProcessEnv;
  fromDir?: string;
}

function realDir(dir: string = __dirname): string {
  try { return fs.realpathSync(dir); } catch { return dir; }
}

/** Root of the chat extension (`extensions/chat` in source checkout, or VSIX install dir). */
function extensionRoot(fromDir: string = __dirname): string {
  const real = realDir(fromDir);
  const base = path.basename(real);
  if (base === 'lib' || base === 'out') {
    const parent = path.dirname(real);
    return path.basename(parent) === 'out' ? path.dirname(parent) : parent;
  }
  return real;
}

/** Monorepo root (`<repo>`) when running from `extensions/chat`, or parent fallback in packaged installs. */
function repoRoot(fromDir: string = __dirname): string {
  const ext = extensionRoot(fromDir);
  const parent = path.dirname(ext);
  if (path.basename(parent) === 'extensions') return path.dirname(parent);
  return parent;
}

/**
 * SHA-256 of the host code that is running: `extension.bundle.js` plus the shared bundle of a release, or
 * `out/extension.js` of a linked install. `null` when it runs from source, as in tests.
 */
function hostBuild(fromDir: string = __dirname): string | null {
  const root = extensionRoot(fromDir);
  const release = [path.join(root, 'extension.bundle.js'), path.join(root, 'lib', '_shared.bundle.js')];
  const linked = path.relative(root, realDir(fromDir)).split(path.sep)[0] === 'out';
  const files = release.every((file) => fs.existsSync(file)) ? release : linked ? [path.join(root, 'out', 'extension.js')] : [];
  if (!files.length) return null;
  try {
    const hash = require('node:crypto').createHash('sha256');
    for (const file of files) hash.update(fs.readFileSync(file));
    return hash.digest('hex');
  } catch { return null; }
}

/** Candidate directories for `packages/voice-router` (packaged bundle wins over monorepo checkout). */
function voiceRouterDir({ env = process.env, fromDir = __dirname }: PathLookupOptions = {}): string {
  const base = path.basename(fromDir);
  let extLogical = (base === 'lib' || base === 'out') ? path.dirname(fromDir) : fromDir;
  if (path.basename(extLogical) === 'out') extLogical = path.dirname(extLogical);
  const root = repoRoot(fromDir);
  const candidates = [
    env.VOICE_ROUTER_DIR,
    path.join(extLogical, 'voice-router'),
    path.join(root, 'packages', 'voice-router'),
    path.join(root, 'voice-router'),
  ];
  for (const dir of candidates) {
    if (!dir) continue;
    if (
      fs.existsSync(path.join(dir, 'lib', 'quota-reader.mts'))
      || fs.existsSync(path.join(dir, 'lib', 'native-capture.cts'))
      || fs.existsSync(path.join(dir, 'lib', 'quota-reader.mjs'))
      || fs.existsSync(path.join(dir, 'lib', 'native-capture.cjs'))
    ) {
      return dir;
    }
  }
  return path.join(root, 'packages', 'voice-router');
}

/** Candidate directories for dev Cargo builds of `clanker-core` / `clankerd`. */
function coreTargetDirs({ env = process.env, fromDir = __dirname }: PathLookupOptions = {}): string[] {
  const root = repoRoot(fromDir);
  const repoName = path.basename(root);
  const externalBase = process.platform === 'win32'
    ? path.join('C:\\Dev', 'tools', 'cargo-target', repoName)
    : path.join(os.homedir(), 'dev', 'tools', 'cargo-target', repoName);
  const dirs: string[] = [];
  if (env.CARGO_TARGET_DIR) {
    dirs.push(path.join(env.CARGO_TARGET_DIR, 'release'), path.join(env.CARGO_TARGET_DIR, 'debug'));
  }
  dirs.push(
    path.join(externalBase, 'release'),
    path.join(externalBase, 'debug'),
    path.join(root, 'core', 'target', 'release'),
    path.join(root, 'core', 'target', 'debug'),
  );
  return dirs;
}

/** Sibling Visor checkout, when present. */
function visorDir({ env = process.env, fromDir = __dirname }: PathLookupOptions = {}): string | null {
  const root = repoRoot(fromDir);
  for (const dir of [env.VISOR_DIR, path.resolve(root, '..', 'Visor')]) {
    if (!dir) continue;
    if (fs.existsSync(path.join(dir, 'scripts', 'scan.mjs'))) return dir;
  }
  return null;
}

/** Candidate `node_modules` directories for optional dev dependencies (e.g. Playwright). */
function nodeModulesDirs(fromDir: string = __dirname): string[] {
  const root = repoRoot(fromDir);
  const ext = extensionRoot(fromDir);
  return [...new Set([path.join(root, 'node_modules'), path.join(ext, 'node_modules')])];
}

module.exports = {
  realDir,
  extensionRoot,
  repoRoot,
  hostBuild,
  voiceRouterDir,
  coreTargetDirs,
  visorDir,
  nodeModulesDirs,
};
