'use strict';

const STANDALONE_ENTRY_FILE = require('node:path').join(__dirname, 'clanker-secret.js');
// Standalone CLI bridge for SECRET-01 · Secret Drop.
// Publishes ~/.clanker/clanker-secret (+ .js + .cmd on Windows) on extension activation.
// Connects to the running Clanker Controller host over the authenticated clanker-ctl IPC socket/mailbox.
// Security invariant: secret values never cross this CLI; only secret names and scrubbed command outputs do.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ctlRequest } = require('./clanker-ctl');
const { validateSecretName } = require('./secret-drop.ts');

const HOME_DIR = () => path.join(os.homedir(), '.clanker');

const HELP_TEXT = [
  'Usage:',
  '  clanker-secret list [--json]',
  '  clanker-secret run <NAME> [--cwd <dir>] [--timeout <sec>] -- <command...>',
  '',
  'Runs a single command inside Clanker Controller with secret <NAME> injected',
  'into that process only (requires per-use editor approval; output is scrubbed).',
].join('\n');

/**
 * Parses `clanker-secret` CLI arguments cleanly, preserving everything after `--` verbatim.
 * @param {string[]} rawArgs
 */
function parseSecretArgs(rawArgs) {
  const args = [...rawArgs];
  const cmd = args[0] || '';
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    return { cmd: 'help' };
  }
  if (cmd === 'list') {
    return { cmd: 'list', json: args.includes('--json') };
  }
  if (cmd === 'run') {
    const dashIdx = args.indexOf('--');
    const head = dashIdx >= 0 ? args.slice(1, dashIdx) : args.slice(1);
    const tail = dashIdx >= 0 ? args.slice(dashIdx + 1) : [];
    let name = '';
    let cwd = '';
    let timeoutSec = 0;
    let json = false;
    for (let i = 0; i < head.length; i++) {
      const tok = head[i];
      if (tok === '--cwd' && i + 1 < head.length) {
        cwd = head[++i];
      } else if (tok.startsWith('--cwd=')) {
        cwd = tok.slice('--cwd='.length);
      } else if (tok === '--timeout' && i + 1 < head.length) {
        timeoutSec = Number(head[++i]) || 0;
      } else if (tok.startsWith('--timeout=')) {
        timeoutSec = Number(tok.slice('--timeout='.length)) || 0;
      } else if (tok === '--json') {
        json = true;
      } else if (!tok.startsWith('-') && !name) {
        name = tok;
      } else if (!tok.startsWith('-') && dashIdx < 0) {
        // Allow omitting `--` only if not ambiguous: treat remaining args as command
        tail.push(...head.slice(i));
        break;
      }
    }
    return { cmd: 'run', name, cwd, timeoutSec, json, argv: tail };
  }
  return { cmd: 'unknown', raw: cmd };
}

/**
 * Executes `clanker-secret` CLI logic and returns the desired process exit code.
 * @param {string[]} argv
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   cwd?: string,
 *   stdout?: { write: (chunk: string) => any },
 *   stderr?: { write: (chunk: string) => any },
 *   requestImpl?: typeof ctlRequest,
 * }} [io]
 * @returns {Promise<number>}
 */
async function runCli(argv, io: Record<string, any> = {}) {
  const env = io.env || process.env;
  const defaultCwd = io.cwd || process.cwd();
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const request = io.requestImpl || ctlRequest;

  const parsed = parseSecretArgs(argv);
  if (parsed.cmd === 'help') {
    stdout.write(`${HELP_TEXT}\n`);
    return 0;
  }

  if (parsed.cmd === 'list') {
    const res = await request('secret.list', {}, { env, timeoutMs: 30_000 });
    if (!res?.ok) {
      stderr.write(`${res?.error || 'Could not list Secret Drop entries.'}\n`);
      return 1;
    }
    const items = Array.isArray(res.result?.secrets) ? res.result.secrets : [];
    if (parsed.json) {
      stdout.write(`${JSON.stringify({ ok: true, secrets: items })}\n`);
      return 0;
    }
    if (!items.length) {
      stdout.write('No secrets stored in Secret Drop.\n');
      return 0;
    }
    for (const item of items) {
      const desc = item.description ? `\t${item.description}` : '';
      stdout.write(`${item.name}${desc}\n`);
    }
    return 0;
  }

  if (parsed.cmd === 'run') {
    const check = validateSecretName(parsed.name);
    if (!check.ok) {
      stderr.write(`${check.error}\n`);
      return 2;
    }
    if (!Array.isArray(parsed.argv) || parsed.argv.length === 0) {
      stderr.write('Usage: clanker-secret run <NAME> [--cwd <dir>] [--timeout <sec>] -- <command...>\n');
      return 2;
    }
    const runCwd = path.resolve(parsed.cwd || defaultCwd);
    const timeoutMs = parsed.timeoutSec > 0 ? Math.min(600_000, Math.max(1_000, Math.round(parsed.timeoutSec * 1000))) : 60_000;
    // Allow generous IPC wait time so the user can review and click the editor approval modal.
    const ipcTimeoutMs = Math.max(timeoutMs + 120_000, 300_000);
    const res = await request('secret.run', {
      name: check.name,
      argv: parsed.argv,
      cwd: runCwd,
      timeoutMs,
    }, { env, timeoutMs: ipcTimeoutMs });

    if (!res?.ok) {
      if (parsed.json) {
        stdout.write(`${JSON.stringify({ ok: false, error: res?.error || 'Secret Drop request failed.' })}\n`);
      } else {
        stderr.write(`${res?.error || 'Secret Drop request failed.'}\n`);
      }
      return 1;
    }

    const r = res.result || {};
    if (parsed.json) {
      stdout.write(`${JSON.stringify({
        ok: Boolean(r.ok),
        outcome: r.outcome,
        exitCode: typeof r.exitCode === 'number' ? r.exitCode : (r.ok ? 0 : 1),
        stdout: r.stdout || '',
        stderr: r.stderr || '',
        ...(r.error ? { error: r.error } : {}),
      })}\n`);
      return typeof r.exitCode === 'number' ? r.exitCode : (r.ok ? 0 : 1);
    }

    if (r.stdout) stdout.write(r.stdout);
    if (r.stderr) stderr.write(r.stderr);
    if (!r.ok && r.error && !String(r.stderr || '').includes(r.error)) {
      stderr.write(`${r.error}\n`);
    }
    return typeof r.exitCode === 'number' ? r.exitCode : (r.ok ? 0 : 1);
  }

  stderr.write(`Unknown command "${parsed.raw}". Run "clanker-secret --help" for usage.\n`);
  return 2;
}

function writeIfChanged(filePath, content, mode = null) {
  try {
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') === content) {
      if (mode !== null && process.platform !== 'win32') fs.chmodSync(filePath, mode);
      return;
    }
  } catch { /* rewrite */ }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  if (mode !== null && process.platform !== 'win32') {
    try { fs.chmodSync(filePath, mode); } catch { /* ignore */ }
  }
}

/** Publishes ~/.clanker/clanker-secret (+ .js + .cmd) alongside clanker-ctl so every CLI agent can invoke it reliably. */
function publishLauncher({ home = HOME_DIR(), sourceFile = STANDALONE_ENTRY_FILE } = {}) {
  let target = path.resolve(sourceFile);
  try { target = fs.realpathSync(sourceFile); } catch { /* keep resolved */ }
  const scriptBase = path.basename(target);
  const jsContent = [
    '#!/usr/bin/env node',
    '// Written by Clanker Controller; it rewrites this file at every start.',
    "'use strict';",
    'const fs = require("node:fs");',
    'const os = require("node:os");',
    'const path = require("node:path");',
    `const target = ${JSON.stringify(target)};`,
    `const scriptBase = ${JSON.stringify(scriptBase)};`,
    'function findFallback() {',
    '  const h = os.homedir();',
    '  const roots = [',
    '    path.join(h, ".vscode", "extensions"),',
    '    path.join(h, ".vscode-insiders", "extensions"),',
    '    path.join(h, ".antigravity", "extensions"),',
    '    path.join(h, ".cursor", "extensions"),',
    '  ];',
    '  const hits = [];',
    '  for (const root of roots) {',
    '    let entries;',
    '    try { entries = fs.readdirSync(root); } catch { continue; }',
    '    for (const name of entries) {',
    '      if (!name.startsWith("clanker-controller.ai-chat-panel-")) continue;',
    '      const cand = path.join(root, name, "lib", scriptBase);',
    '      try {',
    '        const st = fs.statSync(cand);',
    '        if (st.isFile()) hits.push({ cand, mtime: st.mtimeMs, name });',
    '      } catch {}',
    '    }',
    '  }',
    '  hits.sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name, undefined, { numeric: true }));',
    '  return hits[0]?.cand || "";',
    '}',
    'let cli;',
    'try {',
    '  cli = require(target);',
    '} catch (error) {',
    '  if (error?.code !== "MODULE_NOT_FOUND") throw error;',
    '  const fallback = findFallback();',
    '  if (fallback) {',
    '    cli = require(fallback);',
    '  } else {',
    '    process.stderr.write(`Clanker Controller is not at ${target} any more. Reload the editor window once so it rewrites this launcher.\\n`);',
    '    process.exit(3);',
    '  }',
    '}',
    'cli.main();',
    '',
  ].join('\n');
  writeIfChanged(path.join(home, 'clanker-secret.js'), jsContent, 0o755);

  const posix = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
    'NODE_BIN="$(command -v node || true)"',
    'if [ -z "$NODE_BIN" ]; then',
    '  for c in "$HOME/.nvm/versions/node"/*/bin/node /usr/local/bin/node /usr/bin/node; do',
    '    if [ -x "$c" ]; then NODE_BIN="$c"; break; fi',
    '  done',
    'fi',
    'exec "$NODE_BIN" "$SCRIPT_DIR/clanker-secret.js" "$@"',
    '',
  ].join('\n');
  writeIfChanged(path.join(home, 'clanker-secret'), posix, 0o755);

  const cmd = [
    '@echo off',
    'setlocal',
    'node "%~dp0clanker-secret.js" %*',
    '',
  ].join('\r\n');
  writeIfChanged(path.join(home, 'clanker-secret.cmd'), cmd);
  return path.join(home, process.platform === 'win32' ? 'clanker-secret.cmd' : 'clanker-secret');
}

function main() {
  void runCli(process.argv.slice(2)).then((code) => process.exit(code), (err) => {
    process.stderr.write(`${String(err?.message || err)}\n`);
    process.exit(1);
  });
}

if (require.main === module) main();

module.exports = {
  parseSecretArgs,
  runCli,
  publishLauncher,
  main,
};
