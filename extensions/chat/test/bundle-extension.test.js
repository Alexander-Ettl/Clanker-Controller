'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('bundleStagedChatExtension deduplicates lib modules into a shared bundle, bundles standalones, and preserves runtime behavior', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-bundle-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const chatSrc = path.join(repoRoot, 'extensions', 'chat');
  const staged = path.join(tmp, 'chat');
  fs.mkdirSync(staged, { recursive: true });
  fs.copyFileSync(path.join(chatSrc, 'extension.js'), path.join(staged, 'extension.js'));
  if (fs.existsSync(path.join(chatSrc, 'extension.ts'))) {
    fs.copyFileSync(path.join(chatSrc, 'extension.ts'), path.join(staged, 'extension.ts'));
  }
  fs.copyFileSync(path.join(chatSrc, 'package.json'), path.join(staged, 'package.json'));
  fs.cpSync(path.join(chatSrc, 'lib'), path.join(staged, 'lib'), { recursive: true });
  fs.cpSync(path.join(chatSrc, 'media'), path.join(staged, 'media'), { recursive: true });
  fs.cpSync(path.join(chatSrc, 'skills'), path.join(staged, 'skills'), { recursive: true });
  fs.cpSync(path.join(chatSrc, 'webview-src'), path.join(staged, 'webview-src'), { recursive: true });

  const { bundleStagedChatExtension } = await import(pathToFileURL(path.join(repoRoot, 'scripts', 'bundle-extension.mjs')).href);
  const stats = await bundleStagedChatExtension(staged);
  // Mirror `.vscodeignore` (VSIX excludes `webview-src/`): prove bundles have zero runtime dependency on `webview-src/`.
  fs.rmSync(path.join(staged, 'webview-src'), { recursive: true, force: true });

  assert.ok(fs.existsSync(stats.bundleFile), 'extension.bundle.js must exist');
  assert.ok(stats.sharedBundleFile && fs.existsSync(stats.sharedBundleFile), 'lib/_shared.bundle.js must exist');
  assert.ok(!fs.existsSync(path.join(staged, 'extension.js')), 'unbundled extension.js should be removed');
  assert.ok(!fs.existsSync(path.join(staged, 'extension.ts')), 'unbundled extension.ts should be removed');
  assert.ok(stats.prunedCount >= 180, `expected >= 180 lib modules pruned, got ${stats.prunedCount}`);
  assert.ok(stats.afterJsCount <= 20, `expected <= 20 JS files remaining across root+lib, got ${stats.afterJsCount}`);

  const manifest = JSON.parse(fs.readFileSync(path.join(staged, 'package.json'), 'utf8'));
  assert.equal(manifest.main, './extension.bundle.js');

  // Standalone CLIs, worker, copied runtime files, and vendor bundles must remain intact on disk.
  for (const rel of [
    '_shared.bundle.js',
    'clanker-agent.js',
    'clanker-ctl.js',
    'clanker-preview.js',
    'clanker-secret.js',
    'cloud-warmup-plan.js',
    'loop-workspace.js',
    'reaction-mcp.js',
    'run-due-cli.js',
    'spell-worker.js',
    path.join('vendor', 'hunspell', 'index.js'),
    path.join('vendor', 'pdf-lib', 'pdf-lib.min.js'),
  ]) {
    assert.ok(fs.existsSync(path.join(staged, 'lib', rel)), `expected lib/${rel} preserved`);
  }

  // Zero `.ts` files (excluding `.d.ts` if any) should remain in staged `lib/` after bundling.
  const remainingTs = [];
  const walkTs = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkTs(full);
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) remainingTs.push(path.relative(staged, full));
    }
  };
  walkTs(path.join(staged, 'lib'));
  assert.deepEqual(remainingTs, [], `expected 0 .ts files in staged lib/, found: ${remainingTs.join(', ')}`);

  // Path-lookup modules refactored to paths.js (and migrated .ts modules) must be absorbed and pruned (no loose duplicates on disk).
  for (const rel of ['notify.js', 'auth-prompt.js', 'skills-catalog.js', 'skills-link.js', 'skill-prefs.js', 'stage-manager.js', 'stage-manager.ts', 'stream-engine.ts', 'rust-engine.ts', 'typing-assist.js']) {
    assert.ok(!fs.existsSync(path.join(staged, 'lib', rel)), `expected refactored lib/${rel} pruned`);
  }

  // Smoke-import the bundled extension.bundle.js and lib/_shared.bundle.js in a clean child Node process.
  const smokeScript = `
    'use strict';
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const Module = require('node:module');
    const path = require('node:path');
    const staged = fs.realpathSync(process.argv[1]);

    const origLoad = Module._load;
    Module._load = function (req, parent, isMain) {
      if (req === 'vscode') {
        return {
          version: '1.99.0',
          env: { appName: 'VS Code', uriScheme: 'vscode' },
          workspace: { getConfiguration: () => ({ get: (_, d) => d }), workspaceFolders: [] },
          window: { createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }) },
          commands: { registerCommand: () => ({ dispose() {} }) },
          Uri: { file: (p) => ({ fsPath: p }), joinPath: (...p) => ({ fsPath: path.join(...p.map(String)) }) },
        };
      }
      return origLoad.apply(this, arguments);
    };

    const ext = require(path.join(staged, 'extension.bundle.js'));
    assert.equal(typeof ext.activate, 'function');
    assert.equal(typeof ext.deactivate, 'function');

    const shared = require(path.join(staged, 'lib', '_shared.bundle.js'));
    const pathsMod = shared['paths.ts']();
    assert.equal(pathsMod.extensionRoot(), staged, 'paths.extensionRoot() must resolve staged root');

    const rustEngine = shared['rust-engine.ts']();
    const { StreamEngine } = shared['stream-engine.ts']();
    assert.equal(typeof rustEngine.resolveCoreBinary, 'function');
    assert.equal(typeof StreamEngine, 'function');
    assert.equal(rustEngine.isRealStreamEngine(StreamEngine), true);

    const reactionMcp = require(path.join(staged, 'lib', 'reaction-mcp.js'));
    const mcpCfg = JSON.parse(reactionMcp.reactionMcpConfig());
    const mcpScript = Object.values(mcpCfg.mcpServers)[0].args[0];
    assert.equal(fs.realpathSync(mcpScript), path.join(staged, 'lib', 'reaction-mcp.js'));

    const runDue = require(path.join(staged, 'lib', 'run-due-cli.js'));
    let helpOut = '';
    runDue.main(['--help'], { out: (s) => { helpOut += s; } }).then((code) => {
      assert.equal(code, 0);
      assert.match(helpOut, /Usage: clanker-run-due/);
    });
  `;
  execFileSync(process.execPath, ['-e', smokeScript, staged], { stdio: 'pipe' });

  // Smoke-run standalone CLI entrypoints directly from staged lib/.
  for (const [script, expected] of [
    ['clanker-ctl.js', /clanker-ctl/i],
    ['clanker-agent.js', /clanker-agent/i],
    ['clanker-preview.js', /clanker-preview/i],
    ['clanker-secret.js', /clanker-secret/i],
  ]) {
    const out = execFileSync(process.execPath, [path.join(staged, 'lib', script), '--help'], { encoding: 'utf8' });
    assert.match(out, expected, `expected ${script} --help output`);
  }
});
