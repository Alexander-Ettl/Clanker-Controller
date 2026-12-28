'use strict';


const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

test('P16-I: binary-locator finds the newest bundled CLI across IDE extension dirs and reports every path checked', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'locator-'));
  const win = process.platform === 'win32';
  const native = (rel) => (win ? rel : rel.replace(/\.exe$/, '').replace('windows-x86_64', `${process.platform === 'darwin' ? 'macos' : 'linux'}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`));
  const make = (rel) => { const file = path.join(home, native(rel)); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '', { mode: 0o755 }); return file; };
  make('.antigravity/extensions/anthropic.claude-code-2.1.99-win32-x64/resources/native-binary/claude.exe');
  const newest = make('.antigravity-ide/extensions/anthropic.claude-code-2.1.280-win32-x64/resources/native-binary/claude.exe');
  const codex = make('.vscode/extensions/openai.chatgpt-26.7.1-win32-x64/bin/windows-x86_64/codex.exe');
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA, APPDATA: process.env.APPDATA, PATH: process.env.PATH };
  Object.assign(process.env, { HOME: home, USERPROFILE: home, LOCALAPPDATA: path.join(home, 'Local'), APPDATA: path.join(home, 'Roaming'), PATH: '' });
  const resolved = require.resolve('../lib/binary-locator.ts');
  delete require.cache[resolved];
  try {
    const locator = require('../lib/binary-locator.ts');
    assert.equal(locator.locate('claude').path, newest);
    assert.equal(locator.locate('codex').path, codex);
    const gemini = locator.locate('gemini');
    assert.equal(gemini.path, null);
    assert.ok(gemini.checked.some((file) => file.endsWith(path.join('agy', 'bin', native('agy.exe')))));
    assert.equal(locator.terminalCommand('claude'), win ? `& "${newest}"` : `'${newest}'`);
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    delete require.cache[resolved];
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('codex installed by npm on Linux/macOS is flagged so `codex update` knows its installation method', { skip: process.platform === 'win32' }, () => {
  const { headlessEnv } = require('../lib/binary-locator.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-codex-npm-'));
  try {
    const target = path.join(root, 'lib/node_modules/@openai/codex/bin/codex.js');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, '');
    fs.mkdirSync(path.join(root, 'bin'));
    fs.symlinkSync(target, path.join(root, 'bin/codex'));
    const standalone = path.join(root, 'local/codex');
    fs.mkdirSync(path.dirname(standalone));
    fs.writeFileSync(standalone, '');
    assert.deepEqual(headlessEnv(path.join(root, 'bin/codex')), { CODEX_MANAGED_BY_NPM: '1' });
    assert.deepEqual(headlessEnv(standalone), {});
    assert.deepEqual(headlessEnv(path.join(root, 'missing/codex')), {});
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an npm Codex in nvm beats the IDE-bundled binary when the IDE PATH lacks nvm', { skip: process.platform === 'win32' }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'locator-npm-'));
  const ide = path.join(home, '.vscode/extensions/openai.chatgpt-26.7.1-linux-x64/bin', `${process.platform === 'darwin' ? 'macos' : 'linux'}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`, 'codex');
  const pkg = path.join(home, '.nvm/versions/node/v24.0.0/lib/node_modules/@openai/codex/bin/codex.js');
  const shim = path.join(home, '.nvm/versions/node/v24.0.0/bin/codex');
  for (const file of [ide, pkg]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '', { mode: 0o755 }); }
  fs.mkdirSync(path.dirname(shim), { recursive: true });
  fs.symlinkSync(pkg, shim);
  const saved = { HOME: process.env.HOME, PATH: process.env.PATH, NVM_DIR: process.env.NVM_DIR };
  Object.assign(process.env, { HOME: home, PATH: '' });
  delete process.env.NVM_DIR;
  const resolved = require.resolve('../lib/binary-locator.ts');
  delete require.cache[resolved];
  try { assert.equal(require('../lib/binary-locator.ts').locate('codex').path, shim); } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    delete require.cache[resolved];
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('headlessEnv puts the npm CLI folder on PATH so its `env node` shebang works from an IDE without nvm', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-next-'));
  const saved = process.env.PATH;
  try {
    fs.writeFileSync(path.join(dir, 'node'), '', { mode: 0o755 });
    process.env.PATH = '/usr/bin:/bin';
    const { headlessEnv } = require('../lib/binary-locator.ts');
    assert.equal(headlessEnv(path.join(dir, 'tool')).PATH.split(path.delimiter)[0], dir);
    assert.equal(headlessEnv('/usr/bin/tool').PATH, undefined);
  } finally { process.env.PATH = saved; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('codex provider locate includes macOS ChatGPT.app and Codex.app bundled binaries', () => {
  const codex = require('../lib/providers/codex.ts');
  const candidates = codex.locate({
    onPath: () => [],
    inExtensions: () => [],
    join: path.posix.join,
    home: '/Users/tester',
    npmGlobal: '/Users/tester/.npm',
  });
  assert.ok(candidates.includes('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'));
  assert.ok(candidates.includes('/Users/tester/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'));
  assert.ok(candidates.includes('/Applications/Codex.app/Contents/Resources/codex'));
});
