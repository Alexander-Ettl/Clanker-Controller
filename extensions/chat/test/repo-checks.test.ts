'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../../..');
const run = (binary: string, args: string[], cwd: string, env = process.env) =>
  spawnSync(binary, args, { cwd, env, encoding: 'utf8' });
const put = (dir: string, rel: string, contents: string | Buffer) => {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, contents);
};
function fixture(t: any, rel: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  put(dir, 'package.json', '{}');
  put(dir, rel, fs.readFileSync(path.join(root, rel)));
  return dir;
}

test('repo check rejects first-party JS in tracked public, media and hidden directories; vendored and ignored output pass', (t) => {
  const checker = 'extensions/chat/test/check.ts';
  const dir = fixture(t, checker);
  const git = (...args: string[]) => {
    const r = run('git', args, dir);
    assert.equal(r.status, 0, r.stderr);
  };
  git('init', '-q');
  put(dir, '.gitignore', 'out/\n');
  put(dir, 'out/scratch.js', 'ignored');
  put(dir, 'extensions/chat/media/vendor/katex/katex.min.js', 'void 0');
  put(dir, 'extensions/chat/lib/vendor/pdf-lib/pdf-lib.min.js', 'void 0');
  git('add', '.');
  let r = run(process.execPath, [checker], dir);
  assert.equal(r.status, 0, r.stderr);

  const firstParty = ['apps/site/public/new.js', 'extensions/chat/media/new.mjs', '.github/workflows/new.cjs'];
  for (const rel of firstParty) put(dir, rel, 'void 0');
  git('add', firstParty[0], firstParty[1]);
  put(dir, 'out/forced.js', 'void 0');
  git('add', '-f', 'out/forced.js');
  r = run(process.execPath, [checker], dir);
  assert.equal(r.status, 1, r.stderr);
  for (const rel of [...firstParty, 'out/forced.js']) assert.ok(r.stderr.includes(rel), r.stderr);
  assert.ok(!r.stderr.includes('katex.min.js') && !r.stderr.includes('out/scratch.js'), r.stderr);
});

test('typecheck fails when any declared project config disappears', (t) => {
  const cli = 'scripts/typecheck.mts';
  const dir = fixture(t, cli);
  const tools = path.join(dir, 'tools');
  put(tools, 'node_modules/typescript/bin/tsc', 'process.exitCode = 0;');
  const configs = ['tsconfig.json', 'tsconfig.host-lib.json', 'tsconfig.host-migrated.json',
    'tsconfig.extension.json', 'extensions/chat/webview-src/tsconfig.json', 'extensions/chat/webview-src/tsconfig.scripts.json',
    'apps/atlas/tsconfig.json'];
  for (const rel of configs) put(dir, rel, '{}');
  const env = { ...process.env, TS_TOOLS: tools };
  assert.equal(run(process.execPath, [cli], dir, env).status, 0);
  fs.unlinkSync(path.join(dir, configs[1]));
  const r = run(process.execPath, [cli], dir, env);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes(configs[1]), r.stderr);
});

test('the offline UI tester entry point parses before launching Chromium', () => {
  const script = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts['test:ui'];
  const [, entry] = script.match(/^node (\S+)$/) ?? [];
  assert.ok(entry, 'expected a Node entry point for test:ui');
  const r = run(process.execPath, ['--check', entry], root);
  assert.equal(r.status, 0, r.stderr);
});

test('the offline UI command rejects a mistyped scenario rather than passing with zero states', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ui-selector-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = run(process.execPath, ['extensions/chat/test/ui-tester/run.mts', '--only=nonexistent-fixture-id',
    '--out=' + path.join(dir, 'out'), '--baseline=' + path.join(dir, 'baseline')], root);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /Unknown UI scenario: nonexistent-fixture-id/);
  assert.equal(fs.existsSync(path.join(dir, 'out')), false);
});
