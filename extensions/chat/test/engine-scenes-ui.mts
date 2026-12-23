// Browser check for game scenes: a Godot and a Unity scene linked in a reply open as 3D cards through the real
// host code, a scene with nothing to show says why, and `clanker-preview animate` films a moving model.

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { unwatchFile } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { SceneGlb, box } = require('../lib/scene-glb.ts');
const outDir = path.resolve('out/ui-review');
await fs.mkdir(outDir, { recursive: true });
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-scenes-ui-'));
const write = async (name: string, body: string | Buffer) => { await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true }); await fs.writeFile(path.join(root, name), body); };

await write('game/project.godot', '');
await write('game/arena.tscn', `[gd_scene format=3]
[sub_resource type="StandardMaterial3D" id="Grass"]
albedo_color = Color(0.25, 0.6, 0.3, 1)
[sub_resource type="StandardMaterial3D" id="Gold"]
albedo_color = Color(0.95, 0.7, 0.15, 1)
metallic = 0.8
roughness = 0.3
[sub_resource type="BoxMesh" id="Ground"]
material = SubResource("Grass")
size = Vector3(12, 0.5, 12)
[sub_resource type="CylinderMesh" id="Pillar"]
height = 4.0
[sub_resource type="TorusMesh" id="Ring"]
material = SubResource("Gold")
[node name="Arena" type="Node3D"]
[node name="Ground" type="MeshInstance3D" parent="."]
mesh = SubResource("Ground")
${[[-4, -4], [4, -4], [-4, 4], [4, 4]].map(([x, z], i) => `[node name="Pillar${i}" type="MeshInstance3D" parent="."]\ntransform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, ${x}, 2.25, ${z})\nmesh = SubResource("Pillar")\n`).join('')}[node name="Ring" type="MeshInstance3D" parent="."]
transform = Transform3D(1.5, 0, 0, 0, 0, -1.5, 0, 1.5, 0, 0, 2.5, 0)
mesh = SubResource("Ring")
[node name="Sparks" type="GPUParticles3D" parent="."]
`);
await write('game/menu.tscn', '[gd_scene format=3]\n[node name="Menu" type="Control"]\n');
await write('unity/ProjectSettings/x.txt', '');
await write('unity/Assets/Stairs.unity', `%YAML 1.1\n${[0, 1, 2, 3].map((i) => `--- !u!1 &${i}1\nGameObject:\n  m_Name: Step ${i + 1}\n  m_IsActive: 1\n--- !u!4 &${i}2\nTransform:\n  m_GameObject: {fileID: ${i}1}\n  m_LocalPosition: {x: 0, y: ${i * 0.5}, z: ${i}}\n  m_LocalScale: {x: 3, y: 0.5, z: 1}\n  m_Father: {fileID: 0}\n--- !u!33 &${i}3\nMeshFilter:\n  m_GameObject: {fileID: ${i}1}\n  m_Mesh: {fileID: 10202, guid: 0000000000000000e000000000000000, type: 0}\n--- !u!23 &${i}4\nMeshRenderer:\n  m_GameObject: {fileID: ${i}1}\n  m_Enabled: 1\n`).join('')}`);

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 760, height: 1300, realTime: true });
  const { ChatWindowHost } = require('../extension.ts');
  const replies: any[] = [];
  const emit = (data: any) => { replies.push(data); return page.evaluate((msg: any) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data); };
  const served = new Map<string, string>();
  await page.route('http://127.0.0.1/scene-test/**', (route: any) => {
    const target = served.get(route.request().url());
    return target ? route.fulfill({ contentType: 'model/gltf-binary', path: target }) : route.abort();
  });
  const host = Object.assign(Object.create(ChatWindowHost.prototype), {
    deps: { workspaceDir: root, sessionDir: root },
    panel: { webview: { postMessage: emit, asWebviewUri(uri: any) { const url = `http://127.0.0.1/scene-test/${encodeURIComponent(path.basename(uri.fsPath))}`; served.set(url, uri.fsPath); return url; } } },
  });
  try {
    await page.exposeFunction('serveScene', (m: any) => host.previewFile(m.path, m.requestId, false, false, m.fallbackPaths, m.imageSize === true, m.bare === true));
    await page.evaluate(() => {
      const w = window as any, orig = w.sent.push.bind(w.sent);
      w.sent.push = (...msgs: any[]) => { for (const m of msgs) if (m?.type === 'previewFile') void w.serveScene(m); return orig(...msgs); };
    });
    const files = ['game/arena.tscn', 'unity/Assets/Stairs.unity', 'game/menu.tscn'].map((f) => path.join(root, f));
    await emit({ type: 'chatLoaded', chat: { id: 'scenes', modelId: 'auto', messages: [{ role: 'assistant', text: `The level and the stairs are ready:\n\n- \`${files[0]}\`\n- \`${files[1]}\`\n\nThe menu has no 3D:\n\n- \`${files[2]}\`` }] } });
    for (const ext of ['tscn', 'unity']) await page.locator(`.chat-media-card[data-ext="${ext}"].is-ready`).first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(700);
    assert.deepEqual(replies.filter((m) => m.error).map((m) => m.error), ['menu.tscn has no 3D content to preview.']);
    assert.equal(await page.locator('.chat-media-card').count(), 2, 'a scene without 3D leaves only its link');
    const [note, bar] = await page.evaluate(() => ['.cad-note-badge', '.cad-hud > .cad-hud-group:last-child'].map((s) => document.querySelector(`.chat-media-card[data-ext="tscn"] ${s}`)!.getBoundingClientRect().toJSON()));
    assert.ok(note.height > 0 && note.bottom <= bar.top, 'the note stays clear of the toolbar');
    assert.match(await page.locator('.chat-media-card[data-ext="tscn"]').first().textContent() || '', /Not shown: GPUParticles3D/);
    await page.locator('.msg-assistant').first().screenshot({ path: path.join(outDir, 'engine-scenes-chat.png') });
    assert.deepEqual(problems, []);
  } finally {
    host.panelDisposed = true;
    for (const [file, watch] of host.documentPreviewWatches || []) unwatchFile(file, watch);
    await page.close();
  }
} finally { await browser.close(); }

if (spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0) {
  const glb = new SceneGlb(), j = glb.json;
  const floats = (v: number[], type: string, count: number) => j.accessors.push({ bufferView: glb.view(Buffer.from(Float32Array.from(v).buffer)), componentType: 5126, count, type }) - 1;
  const node = glb.node('Lift', null, [], { mesh: glb.mesh(box([1, 1, 1])) });
  j.animations.push({ name: 'Rise', samplers: [{ input: floats([0, 1], 'SCALAR', 2), output: floats([0, 0, 0, 0, 3, 0], 'VEC3', 2) }], channels: [{ sampler: 0, target: { node, path: 'translation' } }] });
  await write('lift.glb', glb.finish([node]));
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../lib/clanker-preview.ts'), film = path.join(root, 'lift.mp4');
  const run = spawnSync(process.execPath, [cli, 'animate', path.join(root, 'lift.glb'), '--out', film, '--fps', '8', '--size', '240x240', '--json'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout).motion, { clip: 'Rise', clips: ['Rise'], tracks: ['clip'], seconds: 1, fps: 8, frames: 8 });
  const hashes = spawnSync('ffmpeg', ['-v', 'error', '-i', film, '-f', 'framemd5', '-'], { encoding: 'utf8' }).stdout.split('\n').filter((l) => /^0,/.test(l)).map((l) => l.split(',').at(-1));
  assert.equal(new Set(hashes).size, 8, 'every frame shows a different moment');
}
await fs.rm(root, { recursive: true, force: true });
console.log('engine scenes UI: ok');
