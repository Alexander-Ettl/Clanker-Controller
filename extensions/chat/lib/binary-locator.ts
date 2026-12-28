'use strict';

// P16-I: finds each agent CLI on *this* workstation instead of assuming one
// machine's layout. On a fresh sync nothing is guaranteed to be on PATH:
// Claude and Codex usually exist only inside the IDE's own extension folders
// (anthropic.claude-code-*/resources/native-binary/claude.exe,
// openai.chatgpt-*/bin/windows-x86_64/codex.exe). Resolved paths are cached;
// refresh() re-probes (extension activation, the "Auto-Locate" button).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const providers = require('./providers/index.ts');

const EXTENSION_ROOTS = ['.antigravity-ide', '.antigravity', '.vscode'].map((dir) => path.join(os.homedir(), dir, 'extensions'));

const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };

const isExecutable = (file) => { try { fs.accessSync(file, fs.constants.X_OK); return isFile(file); } catch { return false; } };
const WIN = process.platform === 'win32';

// P17-O: walks PATH in-process (what where.exe did, minus a console subprocess per lookup).
// Elsewhere the CLIs are bare executables (e.g. ~/.local/bin/claude from install.sh).
function onPath(name) {
  const dirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).map((dir) => dir.trim().replace(/^"|"$/g, '')).filter(Boolean);
  if (!WIN) return dirs.map((dir) => path.join(dir, name)).filter(isExecutable);
  return dirs.flatMap((dir) => ['.exe', '.cmd'].map((ext) => path.join(dir, name + ext))).filter(isFile);
}

/** Providers list Windows paths; off Windows `foo.exe` is just `foo`, and npm `.cmd` shims don't exist. */
const forPlatform = (file) => (WIN ? [file] : /\.cmd$/i.test(file) ? [] : [file.replace(/\.exe$/i, '').replace(/windows-x86_64/, `${process.platform === 'darwin' ? 'macos' : 'linux'}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`)]);

/** Newest-first `<extensions>/<prefix>*<rel>` across every IDE's extension dir. */
function inExtensions(prefix, rel) {
  const found = [];
  for (const root of EXTENSION_ROOTS) {
    let names;
    try { names = fs.readdirSync(root); } catch { continue; }
    for (const name of names) if (name.startsWith(prefix)) found.push({ name, file: path.join(root, name, rel) });
  }
  // Highest extension version first, whichever IDE's folder it sits in.
  return found.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true })).map((entry) => entry.file);
}

/** Where a provider's binary may be, best first: the provider's own `locate()` (lib/providers) given the helpers it needs. */
function candidates(agent) {
  const provider = providers.get(agent);
  if (!provider) return [];
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const npmGlobal = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'npm');
  const found = provider.locate({ onPath, inExtensions, join: path.join, home: os.homedir(), local, npmGlobal }).flatMap(forPlatform);
  // An IDE started from the desktop launcher does not read the shell's profile, so ~/.local/bin and npm's prefix are often not on its PATH.
  return WIN ? found : [...found, ...unixBinDirs().map((dir) => path.join(dir, provider.cli))];
}

/** nvm keeps one npm prefix per Node version, so `npm install -g` lands in `~/.nvm/versions/node/<version>/bin`; newest version first. */
function nvmBinDirs(home) {
  const root = path.join(process.env.NVM_DIR || path.join(home, '.nvm'), 'versions', 'node');
  try { return fs.readdirSync(root).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map((version) => path.join(root, version, 'bin')); } catch { return []; }
}

/** Where install scripts and `npm install -g` put executables on Linux and macOS, besides PATH. */
function unixBinDirs(home = os.homedir(), env = process.env) {
  return [path.join(home, '.local', 'bin'), path.join(home, '.npm-global', 'bin'), env.NPM_CONFIG_PREFIX && path.join(env.NPM_CONFIG_PREFIX, 'bin'),
    path.join(home, '.volta', 'bin'), path.join(home, '.bun', 'bin'), ...nvmBinDirs(home), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/snap/bin'].filter(Boolean);
}

/** A copy in a folder this user cannot write (the ChatGPT app's `/usr/lib/chatgpt/resources/codex`) cannot update itself or be updated by npm. */
const updatable = (file) => { try { fs.accessSync(path.dirname(file), fs.constants.W_OK); return true; } catch { return false; } };

const cache = new Map();

/** @returns {{ agent: string, path: string | null, checked: string[] }} */
function locate(agent) {
  if (!cache.has(agent)) {
    const checked = [...new Set(candidates(agent))];
    const usable = checked.filter(WIN ? isFile : isExecutable);
    // Off Windows an app-managed copy in a read-only folder only runs when no copy the user owns exists, so the CLI's own update works.
    // An npm Codex wins over the IDE's bundled binary: that one cannot update itself, and an IDE started from the launcher has no nvm on PATH.
    cache.set(agent, { agent, path: (WIN ? usable[0] : usable.find(isNpmCodex) || usable.find(updatable) || usable[0]) || null, checked });
  }
  return cache.get(agent);
}

function refresh() { cache.clear(); }

/**
 * P17-O: an npm .cmd shim only runs `node <pkg>/cli.js %*` or `<pkg>/bin/cli.exe %*`. Spawning that
 * directly skips the cmd.exe (and its console) a shell: true spawn needs.
 * Null when the shim isn't that shape or node isn't on PATH.
 */
function resolveShim(cmdFile) {
  let text;
  try { text = fs.readFileSync(cmdFile, 'utf8'); } catch { return null; }
  // Claude Code's npm package ships a native program: its shim runs that .exe itself, without node.
  const native = /"%dp0%\\([^"%]+\.exe)"[ \t]+%\*/i.exec(text)?.[1];
  if (native) {
    const program = path.join(path.dirname(cmdFile), native);
    return isFile(program) ? { command: program, args: [] } : null;
  }
  // xAI's Windows npm bin is extensionless, unlike most npm node launchers.
  const grok = /"%dp0%\\(node_modules\\@xai-official\\grok\\bin\\grok)"/i.exec(text)?.[1];
  const script = grok || /"%dp0%\\([^"%]+\.[cm]?js)"/i.exec(text)?.[1];
  const adjacent = path.join(path.dirname(cmdFile), 'node.exe');
  const node = grok && isFile(adjacent) ? adjacent : onPath('node').find((file) => /\.exe$/i.test(file));
  if (!script || !node) return null;
  const entry = path.join(path.dirname(cmdFile), script);
  return isFile(entry) ? { command: node, args: [entry] } : null;
}

/** Terminal line for a resolved binary: PowerShell's call operator on Windows, a quoted path elsewhere. */
function terminalCommand(agent, args = '') {
  const found = locate(agent).path;
  const bin = found ? (WIN ? `& "${found}"` : `'${found.replace(/'/g, `'\\''`)}'`) : providers.get(agent)?.cli || agent;
  return args ? `${bin} ${args}` : bin;
}

class BinaryNotFoundError extends Error {
  code: string;
  agent: any;
  checked: any;
  constructor(result) {
    super(`Agent binary not found: "${result.agent}"`);
    this.code = 'AGENT_BINARY_NOT_FOUND';
    this.agent = result.agent;
    this.checked = result.checked;
  }
}

/**
 * An npm CLI is a `#!/usr/bin/env node` script. An IDE started from the desktop launcher has no nvm on PATH, so the shebang
 * failed with exit 127 ("Not signed in"). npm puts `node` next to the CLI, so that folder goes first.
 */
const nodeNextTo = (file) => {
  if (WIN) return {};
  const dir = path.dirname(String(file));
  if (!path.isAbsolute(dir) || !isExecutable(path.join(dir, 'node'))) return {};
  const dirs = (process.env.PATH || '').split(path.delimiter);
  return dirs.includes(dir) ? {} : { PATH: [dir, ...dirs].filter(Boolean).join(path.delimiter) };
};
/**
 * Environment for running a CLI headless. Every agy start spawns its own background updater when the last check is over 15
 * minutes old, and on Windows that opens a visible terminal window. Clanker updates the CLIs itself (`agy update` still works
 * with this set), so agy is told not to. Only the exact value `true` counts: `1` is ignored.
 */
const headlessEnv = (file) => {
  const withNode = nodeNextTo(file);
  // ANTIGRAVITY_NO_CHIME silences ~/.gemini/config/hooks.json's Stop hook; Clanker plays the chime once when the reply renders.
  if (/(?:^|[\\/])agy(?:\.exe|\.cmd)?$/i.test(String(file))) return { ...withNode, AGY_CLI_DISABLE_AUTO_UPDATE: 'true', ANTIGRAVITY_NO_CHIME: '1' };
  // Older codex launchers only flag an npm install when npm itself started them, so `codex update` run from here
  // (no npm_config_user_agent) failed with "Could not detect the Codex installation method".
  // On Linux and macOS the npm shim is `<prefix>/bin/codex`, a symlink into node_modules/@openai/codex; the IDE's native
  // binary and a standalone install resolve elsewhere and keep their own update path.
  if (/(?:^|[\\/])codex\.cmd$/i.test(String(file)) || isNpmCodex(file)) return { ...withNode, CODEX_MANAGED_BY_NPM: '1' };
  if (!WIN && /(?:^|\/)grok$/.test(String(file))) {
    // Official npm packages may expose a native executable via symlink. Mark
    // this specific installation as npm before any stale Grok installer config.
    let npmGrok = false;
    try { npmGrok = /\/node_modules\/@xai-official\/grok(?:-(?:darwin|linux)-(?:arm64|x64))?\//.test(fs.realpathSync(file)); } catch {}
    if (npmGrok) {
      const dir = path.dirname(file);
      const dirs = (process.env.PATH || '').split(path.delimiter);
      const samePrefix = isExecutable(path.join(dir, 'node')) && isExecutable(path.join(dir, 'npm'));
      const npmPath = samePrefix ? { PATH: [dir, ...dirs.filter((entry) => entry && entry !== dir)].join(path.delimiter) } : withNode;
      return { ...npmPath, GROK_MANAGED_BY_NPM: '1' };
    }
  }
  return withNode;
};
const isNpmCodex = (file) => {
  if (!/(?:^|[\\/])codex$/.test(String(file))) return false;
  try { return /[\\/]node_modules[\\/]@openai[\\/]codex[\\/]/.test(fs.realpathSync(file)); } catch { return false; }
};

module.exports = { unixBinDirs, locate, refresh, resolveShim, terminalCommand, candidates, headlessEnv, BinaryNotFoundError };
