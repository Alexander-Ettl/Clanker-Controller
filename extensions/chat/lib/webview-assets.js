'use strict';

// Resolves the compiled TypeScript webview foundation bundle (`chat-ui.js`).
// Obeys the repo build-hygiene rule: dev builds live outside the repository under
// ~/dev/clanker-build/webview/<checkout-key>/ (C:\Dev\clanker-build\webview\<checkout-key>\ on Windows),
// while packaged VSIXs bundle the asset under `extensions/chat/media/webview-bundle.js`.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { extensionRoot } = require('./paths');

const BUNDLE_FILE = 'chat-ui.js';
const PACKAGED_FILE = 'webview-bundle.js';

function realExtensionRoot(baseDir) {
  if (baseDir === undefined) return extensionRoot();
  let dir = baseDir;
  try { dir = fs.realpathSync(baseDir); } catch { /* keep lexical */ }
  return path.resolve(dir, '..');
}

function checkoutBuildKey(extRoot = realExtensionRoot()) {
  const norm = process.platform === 'win32' ? extRoot.toLowerCase() : extRoot;
  return crypto.createHash('sha1').update(norm).digest('hex').slice(0, 12);
}

function externalWebviewOutDir(extRoot = realExtensionRoot(), env = process.env) {
  if (env.CLANKER_WEBVIEW_OUT && env.CLANKER_WEBVIEW_OUT.trim()) {
    return path.resolve(env.CLANKER_WEBVIEW_OUT.trim());
  }
  const base = process.platform === 'win32'
    ? path.join('C:', 'Dev', 'clanker-build', 'webview')
    : path.join(os.homedir(), 'dev', 'clanker-build', 'webview');
  return path.join(base, checkoutBuildKey(extRoot));
}

/**
 * Returns `{ file, dir, packaged }` for the compiled webview foundation bundle,
 * or `null` if no build exists yet (legacy inline fallbacks keep working seamlessly).
 */
function resolveWebviewBundle(extRoot = realExtensionRoot(), env = process.env) {
  const packaged = path.join(extRoot, 'media', PACKAGED_FILE);
  if (fs.existsSync(packaged)) {
    return { file: packaged, dir: path.dirname(packaged), packaged: true };
  }
  const outDir = externalWebviewOutDir(extRoot, env);
  const devFile = path.join(outDir, BUNDLE_FILE);
  if (fs.existsSync(devFile)) {
    return { file: devFile, dir: outDir, packaged: false };
  }
  return null;
}

module.exports = {
  BUNDLE_FILE,
  PACKAGED_FILE,
  realExtensionRoot,
  checkoutBuildKey,
  externalWebviewOutDir,
  resolveWebviewBundle,
};
