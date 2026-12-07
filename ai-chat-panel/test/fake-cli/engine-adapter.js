'use strict';

// Engine-selection interface for the fake-CLI differential test suite.
// Runs the exact same tests against Node `StreamEngine` (default) or
// `RustStreamEngine` (`CLANKER_TEST_ENGINE=rust` or `CLANKER_RUST_CORE=1`).

const fs = require('node:fs');
const path = require('node:path');
const { StreamEngine } = require('../../lib/stream-engine.js');
const { CodexAppServer } = require('../../lib/codex-app-server.js');

const SCRIPTS_DIR = path.join(__dirname, 'scripts');

const FAKE_SCRIPTS = Object.freeze({
  claude: path.join(SCRIPTS_DIR, 'fake-claude.js'),
  copilot: path.join(SCRIPTS_DIR, 'fake-copilot.js'),
  codex: path.join(SCRIPTS_DIR, 'fake-codex.js'),
  gemini: path.join(SCRIPTS_DIR, 'fake-agy.js'),
});

function selectedEngineKind() {
  const explicit = String(process.env.CLANKER_TEST_ENGINE || '').trim().toLowerCase();
  if (explicit === 'node' || explicit === 'rust') return explicit;
  if (process.env.CLANKER_RUST_CORE === '1') return 'rust';
  return 'node';
}

function loadRustEngineConstructor() {
  const rustEnginePath = path.resolve(__dirname, '..', '..', 'lib', 'rust-engine.js');
  if (!fs.existsSync(rustEnginePath)) {
    throw new Error(`Rust engine requested (${selectedEngineKind()}), but ${rustEnginePath} does not exist yet (expected in Phase 3). Refusing silent fallback to Node.`);
  }
  const mod = require(rustEnginePath);
  const Ctor = mod.RustStreamEngine || mod.StreamEngine;
  if (typeof Ctor !== 'function') {
    throw new Error(`${rustEnginePath} did not export RustStreamEngine. Refusing silent fallback to Node.`);
  }
  return Ctor;
}

/**
 * Materializes real OS-executable shims in `binDir` so both Node `StreamEngine`
 * and Rust `clanker-core` spawn the exact same fake CLIs via OS process creation.
 */
function createFakeCliBins(binDir) {
  fs.mkdirSync(binDir, { recursive: true });
  const binaryPaths = {};
  for (const [agent, scriptPath] of Object.entries(FAKE_SCRIPTS)) {
    if (process.platform === 'win32') {
      const entryName = `fake-${agent}-entry.js`;
      const entryPath = path.join(binDir, entryName);
      fs.writeFileSync(entryPath, `'use strict';\nrequire(${JSON.stringify(scriptPath)});\n`, 'utf8');
      const cmdPath = path.join(binDir, `fake-${agent}.cmd`);
      // Compatible with both cmd.exe and binary-locator.js#resolveShim (`"%dp0%\<file>.js"`).
      fs.writeFileSync(cmdPath, `@ECHO off\r\nSET "dp0=%~dp0"\r\n"${process.execPath}" "%dp0%\\${entryName}" %*\r\n`, 'utf8');
      binaryPaths[agent] = cmdPath;
    } else {
      const shPath = path.join(binDir, `fake-${agent}`);
      const quotedNode = process.execPath.replace(/'/g, `'\\''`);
      const quotedScript = scriptPath.replace(/'/g, `'\\''`);
      fs.writeFileSync(shPath, `#!/bin/sh\nexec '${quotedNode}' '${quotedScript}' "$@"\n`, { mode: 0o755 });
      fs.chmodSync(shPath, 0o755);
      binaryPaths[agent] = shPath;
    }
  }
  return binaryPaths;
}

function createDifferentialEngine({
  engineKind = selectedEngineKind(),
  binaryPaths,
  cwd,
  attachmentsDir = null,
  chatId = null,
  models = {},
  interactive = true,
  permissionMode = 'fullAccess',
  keepAgyWarm = true,
  agyIdleMs = 60000,
  codexIdleMs = 60000,
  promptReactions = false,
  agyQuestionReader = () => null,
  agyThoughtReader = () => [],
  agyContextReader = () => null,
  agyUsageReader = () => null,
  agyLatestIdxReader = () => -1,
  agyHome = undefined,
} = {}) {
  const locateImpl = (agent) => {
    const found = binaryPaths?.[agent] || null;
    return { agent, path: found, checked: found ? [found] : [] };
  };

  const commonOptions = {
    cwd,
    attachmentsDir,
    chatId,
    models,
    interactive,
    permissionMode,
    keepAgyWarm,
    agyIdleMs,
    codexIdleMs,
    promptReactions,
    locateImpl,
    agyQuestionReader,
    agyThoughtReader,
    agyContextReader,
    agyUsageReader,
    agyLatestIdxReader,
    agyHome,
  };

  if (engineKind === 'rust') {
    const RustStreamEngine = loadRustEngineConstructor();
    return new RustStreamEngine({
      ...commonOptions,
      binaryPaths,
      requireRustCore: true,
    });
  }

  return new StreamEngine({
    ...commonOptions,
    codexServerFactory: (options) => new CodexAppServer({ ...options, locateImpl }),
  });
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

async function waitUntil(fn, { timeoutMs = 5000, intervalMs = 25, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

module.exports = {
  FAKE_SCRIPTS,
  selectedEngineKind,
  createFakeCliBins,
  createDifferentialEngine,
  isPidAlive,
  waitUntil,
};
