'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { createCadLiveTracker, detectCadActivityStart, detectCadArtifact } = require('../lib/cad-live-preview.js');
const { resolveFileRef, isInsideRoot, clearFileListCache } = require('../lib/file-links.js');
const { publishLauncher } = require('../lib/clanker-ctl.js');
const { describeAppUpdate } = require('../lib/desktop-apps.js');
const { checkWorkspaceTrustForAgentRun } = require('../lib/repo-trust.ts');

test('LIVE3D-01: detectCadArtifact finds Blender 5.x basename-only .blend saves inside subfolders and silent script saves', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-live3d-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const sub = path.join(dir, 'renders', 'scene_v1');
  fs.mkdirSync(sub, { recursive: true });
  const blendPath = path.join(sub, 'product_hero.blend');

  const tracker = createCadLiveTracker();
  detectCadActivityStart({ name: 'bash', command: 'blender -b --python build_scene.py', toolId: 'bl1' }, tracker);
  fs.writeFileSync(blendPath, 'BLENDER-v501-fake-scene-bytes');

  // Blender 5.x prints only the basename: `Info: Saved as "product_hero.blend"`
  const hit1 = detectCadArtifact({
    toolId: 'bl1',
    name: 'bash',
    command: 'blender -b --python build_scene.py',
    output: 'Blender 5.0.1\nInfo: Saved as "product_hero.blend"\nBlender quit',
  }, tracker, dir);
  assert.ok(hit1, 'should find subfolder .blend from basename-only Blender 5 output');
  assert.equal(hit1.kind, '3d');
  assert.equal(hit1.engine, 'blender');
  assert.equal(hit1.filePath, blendPath);
  assert.equal(hit1.revision, 1);

  // Silent script save (stdout mentions no filename at all) still picks up newly written .blend in project subfolder.
  const blendPath2 = path.join(sub, 'product_v2.blend');
  detectCadActivityStart({ name: 'bash', command: 'blender -b --python build_v2.py', toolId: 'bl2' }, tracker);
  fs.writeFileSync(blendPath2, 'BLENDER-v501-second-scene-bytes');
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(blendPath2, future, future);

  const hit2 = detectCadArtifact({
    toolId: 'bl2',
    name: 'bash',
    command: 'blender -b --python build_v2.py',
    output: 'Done.',
  }, tracker, dir);
  assert.ok(hit2, 'should detect recently modified .blend even when stdout omits filename');
  assert.equal(hit2.filePath, blendPath2);
  assert.equal(hit2.revision, 2);
});

test('FILELINK-01: resolveFileRef resolves bare names against dirHint and enforces withinRootOnly', async (t) => {
  clearFileListCache();
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-filelink-'));
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));

  const root = path.join(outer, 'project');
  const drawings = path.join(root, 'Projekt', '05_Zeichnungen');
  const other = path.join(root, 'Archive');
  fs.mkdirSync(drawings, { recursive: true });
  fs.mkdirSync(other, { recursive: true });

  const pdfInDrawings = path.join(drawings, 'KT2_Konstruktionsreferenz_Mechanik.pdf');
  const pdfInArchive = path.join(other, 'KT2_Konstruktionsreferenz_Mechanik.pdf');
  const outsidePdf = path.join(outer, 'secret.pdf');
  fs.writeFileSync(pdfInDrawings, '%PDF-1.4\n');
  fs.writeFileSync(pdfInArchive, '%PDF-1.4\n');
  fs.writeFileSync(outsidePdf, '%PDF-1.4\n');
  // Make archive copy newer to prove dirHint takes precedence over global recency.
  const newer = new Date(Date.now() + 5000);
  fs.utimesSync(pdfInArchive, newer, newer);

  const hit = await resolveFileRef('KT2_Konstruktionsreferenz_Mechanik.pdf', root, {
    dirHint: 'Projekt/05_Zeichnungen',
    withinRootOnly: true,
  });
  assert.equal(hit, pdfInDrawings, 'dirHint resolves inside the named folder first');
  assert.equal(isInsideRoot(hit, root), true);

  // Absolute path or .. traversal outside root is rejected when withinRootOnly is true.
  assert.equal(await resolveFileRef(outsidePdf, root, { withinRootOnly: true }), null);
  assert.equal(await resolveFileRef('../secret.pdf', root, { withinRootOnly: true }), null);
  assert.equal(await resolveFileRef('missing.pdf', root, { dirHint: 'Projekt/05_Zeichnungen', withinRootOnly: true }), null);

  if (process.platform !== 'win32') {
    fs.symlinkSync(outsidePdf, path.join(drawings, 'escaped.pdf'));
    clearFileListCache();
    assert.equal(
      await resolveFileRef('escaped.pdf', root, { dirHint: 'Projekt/05_Zeichnungen', withinRootOnly: true }),
      null,
      'symlink escaping project root must be rejected when withinRootOnly is true',
    );
  }
});

test('TRUST-01: checkWorkspaceTrustForAgentRun blocks untrusted runs and prompts interactively', async () => {
  // Trusted workspace proceeds immediately without prompting.
  assert.deepEqual(await checkWorkspaceTrustForAgentRun({ isTrusted: true, workspaceDir: '/proj' }), { allowed: true });

  // Queued/background run in untrusted workspace is blocked silently (no modal).
  let prompted = false;
  const queuedRes = await checkWorkspaceTrustForAgentRun({
    isTrusted: false,
    queued: true,
    workspaceDir: '/tmp/untrusted-repo',
    showWarningMessage: async () => { prompted = true; return 'Manage Workspace Trust'; },
  });
  assert.equal(queuedRes.allowed, false);
  assert.equal(prompted, false);
  assert.match(queuedRes.notice, /Restricted Mode/);

  // Interactive run opens Manage Workspace Trust; if user trusts it, run proceeds.
  let trustedNow = false;
  let ranCmd = '';
  const approvedRes = await checkWorkspaceTrustForAgentRun({
    isTrusted: false,
    queued: false,
    workspaceDir: '/tmp/untrusted-repo',
    showWarningMessage: async () => 'Manage Workspace Trust',
    executeCommand: async (cmd) => { ranCmd = cmd; trustedNow = true; },
    recheckTrusted: () => trustedNow,
  });
  assert.equal(ranCmd, 'workbench.trust.manage');
  assert.deepEqual(approvedRes, { allowed: true });

  // Interactive run where user dismisses or leaves workspace untrusted stays blocked.
  const deniedRes = await checkWorkspaceTrustForAgentRun({
    isTrusted: false,
    queued: false,
    workspaceDir: '/tmp/untrusted-repo',
    showWarningMessage: async () => undefined,
    recheckTrusted: () => false,
  });
  assert.equal(deniedRes.allowed, false);
  assert.match(deniedRes.notice, /Restricted Mode/);
});

test('Launcher fallback: clanker-ctl.js uses realpath and recovers from a deleted target via installed extension dir', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-launcher-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const fakeHome = path.join(tmp, 'home');
  const clankerHome = path.join(fakeHome, '.clanker');
  const staleDir = path.join(tmp, 'stale-smoke');
  fs.mkdirSync(staleDir, { recursive: true });
  const staleTarget = path.join(staleDir, 'clanker-ctl.js');
  fs.writeFileSync(staleTarget, 'exports.main = () => console.log("FROM_STALE");\n');

  publishLauncher({ home: clankerHome, sourceFile: staleTarget });
  const launcher = path.join(clankerHome, 'clanker-ctl.js');

  // Remove the stale target (simulating deleted /tmp/clanker-vscode-smoke-*).
  fs.rmSync(staleDir, { recursive: true, force: true });

  // Without any installed extension, launcher exits 3 with a clear reload hint.
  assert.throws(
    () => execFileSync(process.execPath, [launcher], { env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome }, stdio: 'pipe' }),
    (err) => err.status === 3 && /Reload the editor window/.test(String(err.stderr)),
  );

  // With a real installed extension under ~/.vscode/extensions, launcher recovers automatically.
  const extLib = path.join(fakeHome, '.vscode', 'extensions', 'clanker-controller.ai-chat-panel-0.5.7', 'lib');
  fs.mkdirSync(extLib, { recursive: true });
  fs.writeFileSync(path.join(extLib, 'clanker-ctl.js'), 'exports.main = () => console.log("RECOVERED_FROM_EXT");\n');

  const out = execFileSync(process.execPath, [launcher], {
    env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
    encoding: 'utf8',
  });
  assert.match(out, /RECOVERED_FROM_EXT/);
});

test('AUTH-01: describeAppUpdate produces a plain-language message without shell commands', () => {
  const desc = describeAppUpdate({ name: 'ChatGPT', version: '1.2', latest: '1.3', repo: { uri: 'https://example.test/apt' } });
  assert.equal(desc.title, 'Clanker wants to update ChatGPT from 1.2 to 1.3.');
  assert.match(desc.detail, /Your system will ask for your password to do this/);
  assert.doesNotMatch(desc.detail, /pkexec|\/bin\/sh|apt-get/);
});
