'use strict';

// High-signal regression tests for critical modules that previously had zero unit coverage:
//   - lib/routing-command.js  (authenticated local IPC server, oversize frame drop, smoke gate, busy lock, cleanup)
//   - lib/pdf-review.js       (untrusted review mark sanitization, real pdf-lib annotation embedding, prompt budgeting)
//   - lib/editor-theme.js     (JSONC parsing with URLs/comments/BOM, include cycle guard, theme customization merge)
//   - lib/pty-session.js      (AgentSession & TerminalSessionManager start/reuse/recreate/chaining/dispose)
//   - lib/api-prices.js       (pricing table & alias referential/rate integrity)
//   - lib/paths.js            (monorepo path resolution invariants)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const routingCommand = require('../lib/routing-command.js');
const { cleanReview, annotatePdf, reviewPrompt } = require('../lib/pdf-review.js');
const { parseJsonc, loadThemeFile, customizationRules, resolveEditorTheme } = require('../lib/editor-theme.js');
const { TerminalSessionManager, AgentSession } = require('../lib/pty-session.js');
const { VERIFIED, PRICES, ALIASES } = require('../lib/api-prices.js');
const paths = require('../lib/paths.js');

function sendIpc(pipePath, payload) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(pipePath, () => {
      client.write(typeof payload === 'string' ? payload : JSON.stringify(payload) + '\n');
    });
    let data = '';
    client.on('data', (chunk) => { data += chunk.toString('utf8'); });
    client.on('end', () => resolve(data));
    client.on('close', () => resolve(data));
    client.on('error', reject);
  });
}

test('routing-command IPC enforces token auth, frame limits, smoke precondition, and clean dispose', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-routing-cmd-'));
  const state = new Map();
  const context = {
    globalState: {
      get: (k, d) => (state.has(k) ? state.get(k) : d),
      update: async (k, v) => { state.set(k, v); },
    },
  };
  const handle = routingCommand.serve(context, { router: {} }, () => [], dir, async () => ({}));
  t.after(() => {
    handle.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Wait for endpoint JSON to be written
  const endpointFile = path.join(dir, 'router-endpoint.json');
  for (let i = 0; i < 40 && !fs.existsSync(endpointFile); i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  const { pipe, token } = JSON.parse(fs.readFileSync(endpointFile, 'utf8'));
  assert.ok(token && token.length === 64, '64-hex-char random token generated');

  // 1. Wrong token rejected
  const unauth = JSON.parse(await sendIpc(pipe, { token: 'wrong', command: 'confirm-smoke' }));
  assert.match(unauth.error, /Unauthorized/);

  // 2. Oversize frame (>4096 bytes) dropped cleanly without crashing server
  const oversize = await sendIpc(pipe, 'x'.repeat(5000));
  assert.equal(oversize, '');

  // 3. confirm-smoke blocked until a smoke report exists
  const noReport = JSON.parse(await sendIpc(pipe, { token, command: 'confirm-smoke' }));
  assert.match(noReport.error, /smoke report first/i);

  // 4. confirm-smoke succeeds once smoke report is present
  state.set('routingSmokeReport', '/tmp/report.html');
  const ok = JSON.parse(await sendIpc(pipe, { token, command: 'confirm-smoke' }));
  assert.equal(state.get('routingSmokeConfirmed'), true);
  assert.ok(Array.isArray(ok.checklist) && ok.checklist.length === 1);

  // 5. Unknown command rejected cleanly
  const unknown = JSON.parse(await sendIpc(pipe, { token, command: 'exec-shell' }));
  assert.match(unknown.error, /Unknown command/);

  // 6. dispose removes endpoint file
  handle.dispose();
  assert.equal(fs.existsSync(endpointFile), false, 'endpoint cleaned up on dispose');
});

test('pdf-review sanitizes untrusted marks, embeds real PDF annotations, and enforces prompt budget', async () => {
  // 1. cleanReview strips invalid kinds, non-positive pages, NaN/out-of-bounds coords, missing quads/comments
  const cleaned = cleanReview([
    { kind: 'javascript', page: 1, quads: [[0, 0, 10, 0, 0, 10, 10, 10]] },
    { kind: 'highlight', page: 0, quads: [[0, 0, 10, 0, 0, 10, 10, 10]] },
    { kind: 'highlight', page: 1, quads: [[NaN, 0, 10, 0, 0, 10, 10, 10], [1e9, 0, 1, 0, 0, 1, 1, 1]] },
    { kind: 'comment', page: 1, comment: '   ', point: [10, 20] },
    { kind: 'highlight', page: 1, text: '  hello   world  ', quads: [[10, 20, 60, 20, 10, 32, 60, 32]] },
    { kind: 'strike', page: 1, text: 'remove me', quads: [[10, 40, 80, 40, 10, 52, 80, 52]] },
    { kind: 'comment', page: 1, comment: 'Fix typo here', point: [100, 200] },
  ]);
  assert.equal(cleaned.length, 3);
  assert.equal(cleaned[0].text, 'hello world');
  assert.equal(cleaned[2].kind, 'comment');

  // 2. Real pdf-lib round-trip embedding Highlight, StrikeOut, and Comment
  const { PDFDocument } = require('../lib/vendor/pdf-lib/pdf-lib.min.js');
  const src = await PDFDocument.create();
  src.addPage([612, 792]);
  const bytes = await src.save();
  const annotatedBytes = await annotatePdf(bytes, cleaned);
  const reloaded = await PDFDocument.load(annotatedBytes);
  const annots = reloaded.getPages()[0].node.Annots();
  assert.equal(annots.size(), 3, 'all 3 review annotations embedded in PDF');

  // 3. Out-of-range page throws explicit error
  await assert.rejects(
    () => annotatePdf(bytes, [{ kind: 'comment', page: 99, comment: 'bad', point: [1, 1] }]),
    /page no longer exists/i,
  );

  // 4. reviewPrompt prioritizes comments first and truncates cleanly at 3600-char budget
  const prompt = reviewPrompt(cleaned);
  const lines = prompt.split('\n');
  assert.match(lines[1], /comment: Fix typo here/, 'comments ordered before highlights');
  const huge = Array.from({ length: 80 }, (_, i) => ({
    kind: 'comment',
    page: 1,
    comment: `Note ${i}: ${'detail '.repeat(12)}`,
    point: [10, 20 + i],
  }));
  const truncated = reviewPrompt(huge);
  assert.match(truncated, /See the PDF annotations for the remaining marks\./);
  assert.ok(truncated.length <= 3800);
});

test('editor-theme parses JSONC safely, guards include cycles, and merges customizations', (t) => {
  // 1. parseJsonc preserves // and /* inside strings, strips comments, trailing commas, and UTF-8 BOM
  const parsed = parseJsonc(`{
    // line comment
    "url": "https://example.com/*not-a-comment*/",
    "escaped": "quote \\" // still string",
    /* block
       comment */
    "items": [1, 2, ],
  }`);
  assert.equal(parsed.url, 'https://example.com/*not-a-comment*/');
  assert.equal(parsed.escaped, 'quote " // still string');
  assert.deepEqual(parsed.items, [1, 2]);

  // 2. loadThemeFile follows includes and stops safely on circular include chains (depth < 8)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-theme-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseFile = path.join(dir, 'base.json');
  const childFile = path.join(dir, 'child.json');
  const cycleFile = path.join(dir, 'cycle.json');
  fs.writeFileSync(baseFile, '\uFEFF{ "type": "dark", "colors": { "editor.background": "#101010", "editor.foreground": "#eeeeee" }, "tokenColors": [{ "scope": "comment", "settings": { "foreground": "#666666" } }] }');
  fs.writeFileSync(childFile, '{ "include": "./base.json", "colors": { "editor.background": "#181818" }, "tokenColors": [{ "scope": "string", "settings": { "foreground": "#00ff00" } }] }');
  fs.writeFileSync(cycleFile, '{ "include": "./cycle.json", "colors": { "editor.background": "#222222" } }');

  const loaded = loadThemeFile(childFile);
  assert.equal(loaded.colors['editor.background'], '#181818');
  assert.equal(loaded.colors['editor.foreground'], '#eeeeee');
  assert.equal(loaded.tokenColors.length, 2);
  assert.equal(loadThemeFile(cycleFile).colors['editor.background'], '#222222');

  // 3. customizationRules + resolveEditorTheme merges global + per-theme overrides
  assert.equal(customizationRules(null).length, 0);
  const mockVscode = {
    workspace: {
      getConfiguration: (section) => ({
        get: (key) => {
          if (section === 'workbench' && key === 'colorTheme') return 'My Dark';
          if (section === 'editor' && key === 'tokenColorCustomizations') {
            return { comments: '#777777', '[My Dark]': { strings: '#22cc88' } };
          }
          return undefined;
        },
      }),
    },
    extensions: {
      all: [{
        extensionPath: dir,
        packageJSON: { contributes: { themes: [{ id: 'My Dark', label: 'My Dark', uiTheme: 'vs-dark', path: 'child.json' }] } },
      }],
    },
  };
  const resolved = resolveEditorTheme(mockVscode);
  assert.equal(resolved.type, 'dark');
  assert.equal(resolved.bg, '#181818');
  assert.equal(resolved.fg, '#eeeeee');
  assert.ok(resolved.tokenColors.some((r) => r.settings?.foreground === '#777777'));
  assert.ok(resolved.tokenColors.some((r) => r.settings?.foreground === '#22cc88'));
});

test('pty-session manages terminal lifecycle, reuse, recreation on close, and supervised batch chaining', () => {
  const terminals = [];
  const sentByTerm = new Map();
  const mockVscode = {
    window: {
      terminals,
      createTerminal(opts) {
        const term = {
          name: opts.name,
          shown: 0,
          disposed: false,
          sendText(text, submit) {
            if (!sentByTerm.has(term)) sentByTerm.set(term, []);
            sentByTerm.get(term).push({ text, submit });
          },
          show() { this.shown += 1; },
          dispose() {
            this.disposed = true;
            const idx = terminals.indexOf(term);
            if (idx >= 0) terminals.splice(idx, 1);
          },
        };
        terminals.push(term);
        return term;
      },
    },
  };

  const mgr = new TerminalSessionManager(mockVscode, [
    { id: 'claude', label: 'Claude', command: 'claude' },
    { id: 'codex', label: 'Codex', command: 'codex' },
  ]);
  const claude = mgr.get('claude');
  assert.ok(claude instanceof AgentSession);

  // Start + reuse
  const t1 = claude.ensureStarted();
  assert.equal(claude.ensureStarted(), t1, 'reuses live terminal');
  claude.focus();
  assert.equal(t1.shown, 1);
  claude.send('hello', false);
  assert.deepEqual(sentByTerm.get(t1).at(-1), { text: 'hello', submit: false });

  // Supervised fresh-session chaining sends /clear then handoff + batch prompt
  claude.runNextBatchInCleanSession('Summary of batch 1', 'Start batch 2');
  const tail = sentByTerm.get(t1).slice(-2);
  assert.deepEqual(tail[0], { text: '/clear', submit: true });
  assert.equal(tail[1].text, 'Summary of batch 1\n\n---\n\nStart batch 2');

  // Closing terminal + refreshing command recreates with updated command on next start
  terminals.splice(terminals.indexOf(t1), 1);
  mgr.handleTerminalClosed(t1);
  mgr.refreshCommands([{ id: 'claude', command: '/usr/local/bin/claude' }]);
  const t2 = claude.ensureStarted();
  assert.notEqual(t2, t1);
  assert.deepEqual(sentByTerm.get(t2)[0], { text: '/usr/local/bin/claude', submit: true });

  mgr.dispose();
  assert.equal(t2.disposed, true);
  assert.equal(claude.terminal, null);
});

test('api-prices has zero dangling aliases and every rate schedule is valid and non-negative', () => {
  assert.match(VERIFIED, /^\d{4}-\d{2}-\d{2}$/);
  for (const [alias, target] of Object.entries(ALIASES)) {
    assert.ok(Object.hasOwn(PRICES, target), `dangling alias "${alias}" -> "${target}"`);
  }
  for (const [model, rate] of Object.entries(PRICES)) {
    assert.ok(Number.isFinite(rate.input) && rate.input >= 0, `${model}.input invalid`);
    assert.ok(Number.isFinite(rate.output) && rate.output >= 0, `${model}.output invalid`);
    if (rate.cachedInput != null) {
      assert.ok(Number.isFinite(rate.cachedInput) && rate.cachedInput >= 0 && rate.cachedInput <= rate.input, `${model}.cachedInput invalid`);
    }
    if (rate.longContext) {
      assert.ok(rate.longContext.above > 0 && rate.longContext.input >= rate.input, `${model}.longContext invalid`);
    }
    if (rate.until) {
      assert.match(rate.until, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(rate.then && Number.isFinite(rate.then.input) && Number.isFinite(rate.then.output), `${model}.then invalid`);
    }
  }
});

test('monorepo path helper resolves repoRoot, voiceRouterDir, and coreTargetDirs cleanly', () => {
  const root = paths.repoRoot();
  assert.equal(path.basename(paths.extensionRoot()), 'chat');
  assert.ok(paths.voiceRouterDir().endsWith(path.join('packages', 'voice-router')));
  const targets = paths.coreTargetDirs({ env: {} });
  assert.ok(targets.some((d) => d.endsWith(path.join('core', 'target', 'release'))));
  assert.ok(paths.nodeModulesDirs().includes(path.join(root, 'node_modules')));
});

test('GitHub Actions workflows preserve concurrency, surgical path filters, complete CI gate, and release safety rails', () => {
  const wfDir = path.join(paths.repoRoot(), '.github', 'workflows');
  const ci = fs.readFileSync(path.join(wfDir, 'ci.yml'), 'utf8');
  const release = fs.readFileSync(path.join(wfDir, 'release.yml'), 'utf8');
  const desktopRelease = fs.readFileSync(path.join(wfDir, 'desktop-release.yml'), 'utf8');

  // No deprecated Node 20 GitHub actions or invalid `if: ... secrets.*` across any workflow
  for (const name of fs.readdirSync(wfDir).filter((f) => f.endsWith('.yml'))) {
    const src = fs.readFileSync(path.join(wfDir, name), 'utf8');
    assert.doesNotMatch(src, /actions\/(checkout|setup-node|cache|upload-artifact|download-artifact)@v4\b/, `${name}: deprecated Node 20 action`);
    assert.doesNotMatch(src, /^\s*if:.*secrets\./m, `${name}: invalid secrets.* reference in if: expression`);
  }

  // ci.yml: concurrency, path filter, npm cache, and ci-gate covers EVERY non-gate job
  assert.match(ci, /^concurrency:\s*\n\s+group:/m, 'ci.yml defines concurrency group');
  assert.match(ci, /cancel-in-progress:/, 'ci.yml cancels superseded PR runs');
  assert.match(ci, /cache:\s*npm/, 'ci.yml enables npm cache');
  const jobsSection = ci.slice(ci.indexOf('\njobs:\n'));
  const jobIds = [...jobsSection.matchAll(/^  ([a-z0-9-]+):\s*$/gm)].map((m) => m[1]).filter((id) => id !== 'ci-gate');
  const gateBlock = ci.slice(ci.indexOf('  ci-gate:'));
  const needsMatch = gateBlock.match(/needs:\s*\[([^\]]+)\]/);
  assert.ok(needsMatch, 'ci-gate declares needs list');
  const gateNeeds = needsMatch[1].split(',').map((s) => s.trim());
  for (const id of jobIds) {
    assert.ok(gateNeeds.includes(id), `ci-gate must depend on "${id}" so skipped downstream jobs cannot mask failures`);
  }

  // release.yml: preserves every release gate & shares Rust cache key with ci.yml
  assert.match(release, /docs\/release-notes\/\$\{GITHUB_REF_NAME\}\.md/, 'release.yml requires release notes file');
  assert.match(release, /no-visual-changes/, 'release.yml enforces hosted visual collage or explicit no-visual opt-out');
  assert.match(release, /ovsx publish/, 'release.yml publishes to Open VSX');
  assert.match(release, /@vscode\/vsce publish --oidc/, 'release.yml publishes to VS Code Marketplace');
  assert.match(release, /gh release (create|upload)/, 'release.yml attaches to GitHub Release');
  assert.match(release, /key:\s*clanker-core-\$\{\{\s*matrix\.target\s*\}\}/, 'release.yml shares Rust cache key with ci.yml');

  // desktop-release.yml: caches Rust workspace
  assert.match(desktopRelease, /Swatinem\/rust-cache@v2/, 'desktop-release.yml caches Rust dependencies');
});
