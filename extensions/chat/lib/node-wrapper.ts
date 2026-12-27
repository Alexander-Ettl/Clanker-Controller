'use strict';

const fs = require('node:fs');
const path = require('node:path');

function writeIfChanged(file: string, content: string, mode: number | null = null) {
  let same = false;
  try { same = fs.readFileSync(file, 'utf8') === content; } catch { /* not written yet */ }
  if (!same) fs.writeFileSync(file, content, 'utf8');
  if (mode != null && process.platform !== 'win32') {
    try { fs.chmodSync(file, mode); } catch { /* a read-only home keeps the old mode */ }
  }
}

/**
 * Writes `<home>/<name>` (and `<name>.cmd` on Windows) next to `<name>.js`. Agents call these from shells whose PATH has no Node.
 * The recorded binary can be the editor itself, which only acts as Node with ELECTRON_RUN_AS_NODE set; without it a window opens.
 */
function writeNodeWrappers(home: string, name: string, nodeBin: string = process.execPath) {
  const recorded = nodeBin && fs.existsSync(nodeBin) ? fs.realpathSync(nodeBin) : '';
  const shEsc = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  writeIfChanged(path.join(home, name), [
    '#!/usr/bin/env bash',
    '# Written by Clanker Controller; self-resolves Node even in non-login subshells.',
    'set -euo pipefail',
    'SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"',
    'NODE_BIN=""',
    'if command -v node >/dev/null 2>&1; then',
    '  NODE_BIN="$(command -v node)"',
    'else',
    '  for candidate in "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.fnm/node-versions/*/installation/bin/node "$HOME"/.volta/bin/node /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do',
    '    if [ -x "$candidate" ]; then NODE_BIN="$candidate"; fi',
    '  done',
    'fi',
    ...(recorded ? [
      `if [ -z "$NODE_BIN" ] && [ -x ${shEsc(recorded)} ]; then`,
      `  NODE_BIN=${shEsc(recorded)}`,
      '  export ELECTRON_RUN_AS_NODE=1',
      'fi',
    ] : []),
    'if [ -z "$NODE_BIN" ]; then',
    `  echo "${name}: could not locate a node binary. Install Node.js or add it to PATH." >&2`,
    '  exit 127',
    'fi',
    `exec "$NODE_BIN" "$SCRIPT_DIR/${name}.js" "$@"`,
    '',
  ].join('\n'), 0o755);
  if (process.platform === 'win32') {
    writeIfChanged(path.join(home, `${name}.cmd`), [
      '@echo off',
      'setlocal',
      `set "NODE_BIN=${recorded}"`,
      'set "ELECTRON_RUN_AS_NODE=1"',
      'where node >nul 2>nul && set "NODE_BIN=node"',
      'if not defined NODE_BIN (',
      `  echo ${name}: could not locate node.exe >&2`,
      '  exit /b 127',
      ')',
      `"%NODE_BIN%" "%~dp0${name}.js" %*`,
      '',
    ].join('\r\n'));
  }
}

module.exports = { writeIfChanged, writeNodeWrappers };
