'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const bridgeMod = require('../lib/claude-3d-bridge.ts');
const { SlashCommandCatalog } = require('../lib/slash-commands.ts');
const { CtlSocketServer } = require('../lib/ctl-socket.ts');
const mcp = require('../lib/reaction-mcp.ts');
const { runCli } = require('../lib/clanker-ctl.ts');

test('parse3dBuildArgs handles handoff prompt, --out flag, watch, status, open, stop, and help', () => {
  assert.deepEqual(bridgeMod.parse3dBuildArgs(''), { action: 'help', prompt: '', outDir: '' });
  assert.deepEqual(bridgeMod.parse3dBuildArgs('stop'), { action: 'stop', prompt: '', outDir: '' });
  assert.deepEqual(bridgeMod.parse3dBuildArgs('status'), { action: 'status', prompt: '', outDir: '' });
  assert.deepEqual(bridgeMod.parse3dBuildArgs('open'), { action: 'open', prompt: '', outDir: '' });
  assert.deepEqual(bridgeMod.parse3dBuildArgs('watch --out cad/imports'), { action: 'watch', prompt: '', outDir: 'cad/imports' });
  assert.deepEqual(
    bridgeMod.parse3dBuildArgs('Snap-fit Pi 5 enclosure --out "parts/3d"'),
    { action: 'handoff', prompt: 'Snap-fit Pi 5 enclosure', outDir: 'parts/3d' },
  );
});

test('formatClaude3dPrompt & buildClaude3dUrl build valid pre-filled claude.ai URLs', () => {
  const prompt = bridgeMod.formatClaude3dPrompt('M4 cable clip');
  assert.match(prompt, /3D Build/i);
  assert.match(prompt, /M4 cable clip/);
  assert.match(prompt, /3MF, STL, or STEP/);

  const { url, truncated } = bridgeMod.buildClaude3dUrl(prompt);
  assert.equal(truncated, false);
  assert.ok(url.startsWith('https://claude.ai/new?q='));
  assert.equal(decodeURIComponent(url.split('?q=')[1]), prompt);

  // Preserves explicit 3D Build wording without double-wrapping
  const custom = 'Build a 3D Build hinge with 2mm pin';
  assert.equal(bridgeMod.formatClaude3dPrompt(custom), custom);
});

test('resolveTargetDir rejects path traversal outside the active project', () => {
  const proj = path.join(os.tmpdir(), 'clanker-proj-test');
  assert.equal(bridgeMod.resolveTargetDir(proj, ''), path.join(proj, 'models', 'claude-3d'));
  assert.equal(bridgeMod.resolveTargetDir(proj, 'cad/exports'), path.join(proj, 'cad', 'exports'));
  assert.throws(() => bridgeMod.resolveTargetDir(proj, '../../outside'), /must stay inside the active project/);
});

test('Claude3dBridge watches Downloads, ignores pre-existing and temp files, auto-copies .3mf/.stl/.step, and deduplicates names', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-c3d-'));
  const downloads = path.join(tmp, 'Downloads');
  const project = path.join(tmp, 'project');
  fs.mkdirSync(downloads, { recursive: true });
  fs.mkdirSync(project, { recursive: true });

  // Pre-existing file in Downloads must NOT be imported.
  fs.writeFileSync(path.join(downloads, 'old-export.stl'), 'solid old\nendsolid old\n');

  const imported: any[] = [];
  const statuses: any[] = [];
  const bridge = new bridgeMod.Claude3dBridge({ pollIntervalMs: 50, stableTicks: 2, ttlMs: 10_000 });

  try {
    const snap = bridge.start({
      chatId: 'chat-1',
      prompt: 'Desk cable organizer',
      projectRoot: project,
      downloadsDir: downloads,
      onImport: (rec: any) => imported.push(rec),
      onStatus: (st: any) => statuses.push(st),
    });
    assert.equal(snap.active, true);
    assert.ok(snap.url.startsWith('https://claude.ai/new?q='));

    // Browser temp file (.crdownload) must be ignored until renamed to .3mf
    const crPath = path.join(downloads, 'organizer.3mf.crdownload');
    const finalPath = path.join(downloads, 'organizer.3mf');
    fs.writeFileSync(crPath, Buffer.from('partial-bytes'));
    await new Promise((r) => setTimeout(r, 160));
    assert.equal(imported.length, 0);

    // Rename temp file -> final .3mf (mirrors Chrome/Edge download completion)
    fs.renameSync(crPath, finalPath);
    await new Promise((r) => setTimeout(r, 260));
    assert.equal(imported.length, 1);
    assert.equal(imported[0].fileName, 'organizer.3mf');
    assert.equal(imported[0].relPath, 'models/claude-3d/organizer.3mf');
    assert.equal(fs.existsSync(imported[0].targetPath), true);

    // Second export with a different extension (.step) + collision-safe duplicate name
    fs.writeFileSync(path.join(downloads, 'bracket.step'), 'ISO-10303-21;\nEND-ISO-10303-21;\n');
    // Touch organizer.3mf with new content to simulate re-download with same filename
    fs.writeFileSync(finalPath, Buffer.from('updated-3mf-payload-v2'));
    await new Promise((r) => setTimeout(r, 320));
    assert.equal(imported.length, 3);
    const names = imported.map((r) => r.fileName).sort();
    assert.deepEqual(names, ['bracket.step', 'organizer-2.3mf', 'organizer.3mf']);

    // Stopping halts further imports
    assert.equal(bridge.stop('chat-1'), true);
    assert.equal(bridge.status('chat-1'), null);
    fs.writeFileSync(path.join(downloads, 'after-stop.stl'), 'solid x\nendsolid x\n');
    await new Promise((r) => setTimeout(r, 180));
    assert.equal(imported.length, 3);
  } finally {
    bridge.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('/3d-build is listed in SlashCommandCatalog and clanker_3d_build + clanker-ctl dispatch to builds.*', async (t: any) => {
  const catalog = new SlashCommandCatalog({
    codexCommands: { list: async () => [] },
    workspaceDir: os.tmpdir(),
    cacheFile: path.join(os.tmpdir(), `clanker-slash-test-${process.pid}.json`),
    probe: async () => [],
    probeGemini: async () => [],
  });
  const list = await catalog.list();
  const cmd = list.find((c: any) => c.name === '3d-build');
  assert.ok(cmd && cmd.panel === true);

  const calls: any[] = [];
  const server = new CtlSocketServer({ handler: async (op: string, params: any) => { calls.push({ op, params }); return { ok: true, op }; } });
  await server.start();
  t.after(() => server.close());
  const { env } = server.issueTurnToken({ chatId: 'c3d' });

  // MCP tool call
  const res = await mcp.handle({
    id: 1,
    method: 'tools/call',
    params: { name: 'clanker_3d_build', arguments: { prompt: 'Phone stand', outDir: 'models/stands' } },
  }, { env });
  assert.equal(res.isError, undefined);
  assert.deepEqual(calls.at(-1), { op: 'builds.handoff', params: { prompt: 'Phone stand', outDir: 'models/stands', openBrowser: true } });

  // CLI call
  let out = '';
  const code = await runCli(['builds', 'stop'], { env, stdout: { write: (s: string) => { out += s; } } });
  assert.equal(code, 0);
  assert.deepEqual(calls.at(-1), { op: 'builds.stop', params: {} });
  assert.match(out, /"ok":true/);
});
