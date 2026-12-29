#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { resolveMediaScriptPath } = require('../lib/webview-assets.ts');
const { blendToGlb, candidateBlenderBinaries } = require('../lib/blender-preview.ts');

const media = path.resolve(import.meta.dirname, '../media');
const outDir = path.resolve(import.meta.dirname, '../out/ui-review/cad-focus');
fs.mkdirSync(outDir, { recursive: true });

let blenderBin = '';
for (const cand of candidateBlenderBinaries()) {
  try { execFileSync(cand, ['--version'], { stdio: 'pipe' }); blenderBin = cand; break; } catch {}
}
if (!blenderBin) {
  console.log('cad-focus-ui.mts SKIP (Blender not installed)');
  process.exit(0);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-cad-focus-'));
const buildPy = path.join(tmpDir, 'make_scenes.py');
fs.writeFileSync(buildPy, `
import math, sys
from pathlib import Path
import bpy

out = Path(sys.argv[-1])
def mat(name, color, metallic=0.0, roughness=0.45):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (*color, 1.0)
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
    return m
def assign(obj, m):
    if obj.data.materials: obj.data.materials[0] = m
    else: obj.data.materials.append(m)

# Scene 1: 80x80m floor + detailed tabletop hero product
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_plane_add(size=80.0, location=(0.0, 0.0, 0.0))
floor = bpy.context.active_object; floor.name = "Floor"
assign(floor, mat("Floor_Mat", (0.86, 0.87, 0.89), 0.0, 0.9))
m_alu = mat("Aluminum", (0.72, 0.74, 0.78), 0.85, 0.28)
m_dark = mat("Charcoal", (0.12, 0.13, 0.16), 0.15, 0.42)
m_accent = mat("Orange", (0.94, 0.34, 0.12), 0.05, 0.35)
m_screen = mat("Screen", (0.08, 0.42, 0.62), 0.1, 0.18)
bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.0, 0.36))
chassis = bpy.context.active_object; chassis.name = "Hero_Chassis"; chassis.scale = (0.58, 0.42, 0.72)
bpy.ops.object.transform_apply(scale=True)
bev = chassis.modifiers.new("Bevel", "BEVEL"); bev.width = 0.035; bev.segments = 4
assign(chassis, m_alu)
bpy.ops.mesh.primitive_cube_add(size=1.0, location=(-0.06, -0.215, 0.48))
screen = bpy.context.active_object; screen.name = "Hero_Display"; screen.scale = (0.34, 0.02, 0.26)
bpy.ops.object.transform_apply(scale=True); assign(screen, m_screen)
bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=0.075, depth=0.07, location=(0.17, -0.22, 0.46), rotation=(math.pi / 2, 0, 0))
dial = bpy.context.active_object; dial.name = "Hero_Dial"; assign(dial, m_accent)
bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=0.14, depth=0.05, location=(0.0, 0.0, 0.745))
cap = bpy.context.active_object; cap.name = "Hero_TopCap"; assign(cap, m_dark)
for idx, (fx, fy) in enumerate([(-0.22, -0.15), (0.22, -0.15), (-0.22, 0.15), (0.22, 0.15)]):
    bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.028, depth=0.04, location=(fx, fy, 0.02))
    foot = bpy.context.active_object; foot.name = f"Hero_Foot_{idx+1}"; assign(foot, m_dark)
bpy.ops.wm.save_as_mainfile(filepath=str(out / "floor_80m_hero.blend"))

# Scene 2: 180m neighborhood + hero house + authored detail camera
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_plane_add(size=180.0, location=(0.0, 0.0, 0.0))
site = bpy.context.active_object; site.name = "Site_Ground"
assign(site, mat("Grass", (0.34, 0.42, 0.30), 0.0, 0.95))
m_ctx = mat("Context_Block", (0.58, 0.60, 0.64), 0.0, 0.85)
m_wall = mat("Stucco_Wall", (0.90, 0.88, 0.84), 0.0, 0.72)
m_roof = mat("Slate_Roof", (0.18, 0.21, 0.27), 0.1, 0.55)
m_wood = mat("Warm_Cedar", (0.56, 0.34, 0.18), 0.0, 0.62)
m_glass = mat("Window_Glass", (0.20, 0.52, 0.74), 0.2, 0.15)
for i, (nx, ny) in enumerate([(-58,-50),(-22,-62),(28,-56),(62,-32),(65,18),(52,58),(12,64),(-38,60),(-64,24),(-60,-14),(42,-26),(-42,34)]):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(nx, ny, 3.6))
    blk = bpy.context.active_object; blk.name = f"Neighbor_House_{i+1}"; blk.scale = (11.0, 9.0, 7.2)
    bpy.ops.object.transform_apply(scale=True); assign(blk, m_ctx)
bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.0, 3.2))
house = bpy.context.active_object; house.name = "Hero_House_Walls"; house.scale = (11.0, 9.0, 6.4)
bpy.ops.object.transform_apply(scale=True); assign(house, m_wall)
bpy.ops.mesh.primitive_cone_add(vertices=4, radius1=8.6, radius2=0.0, depth=3.2, location=(0.0, 0.0, 8.0), rotation=(0, 0, math.pi / 4))
roof = bpy.context.active_object; roof.name = "Hero_House_Roof"; assign(roof, m_roof)
bpy.ops.mesh.primitive_cube_add(size=1.0, location=(2.2, -5.0, 4.4))
balcony = bpy.context.active_object; balcony.name = "Dormer_Balcony_Deck"; balcony.scale = (3.4, 1.4, 0.24)
bpy.ops.object.transform_apply(scale=True); assign(balcony, m_wood)
bpy.ops.mesh.primitive_cube_add(size=1.0, location=(2.2, -4.55, 5.4))
wf = bpy.context.active_object; wf.name = "Dormer_Window_Frame"; wf.scale = (2.6, 0.35, 1.9)
bpy.ops.object.transform_apply(scale=True); assign(wf, m_wood)
bpy.ops.mesh.primitive_cube_add(size=1.0, location=(2.2, -4.72, 5.4))
wg = bpy.context.active_object; wg.name = "Dormer_Window_Glass"; wg.scale = (2.2, 0.08, 1.55)
bpy.ops.object.transform_apply(scale=True); assign(wg, m_glass)
tgt = bpy.data.objects.new("Dormer_Target", None); tgt.location = (2.2, -4.7, 5.1)
bpy.context.scene.collection.objects.link(tgt)
cam_data = bpy.data.cameras.new("Detail_Camera"); cam_data.lens = 50.0
cam_obj = bpy.data.objects.new("Detail_Camera", cam_data); cam_obj.location = (6.4, -10.8, 6.8)
bpy.context.scene.collection.objects.link(cam_obj)
con = cam_obj.constraints.new("TRACK_TO"); con.target = tgt; con.track_axis = "TRACK_NEGATIVE_Z"; con.up_axis = "UP_Y"
bpy.context.scene.camera = cam_obj
bpy.ops.wm.save_as_mainfile(filepath=str(out / "neighborhood_detail.blend"))
`);
execFileSync(blenderBin, ['--background', '--factory-startup', '-noaudio', '--python', buildPy, '--', tmpDir], { stdio: 'pipe' });

const floorGlb = await blendToGlb(path.join(tmpDir, 'floor_80m_hero.blend'));
const hoodGlb = await blendToGlb(path.join(tmpDir, 'neighborhood_detail.blend'));
const files: Record<string, Buffer> = {
  'floor_80m_hero.glb': fs.readFileSync(floorGlb.path),
  'neighborhood_detail.glb': fs.readFileSync(hoodGlb.path),
};

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width: 760, height: 480 } });
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.stack || e.message));
  await page.route('https://cad.test/**', (route: any) => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/') {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/media/style.css"><link rel="stylesheet" href="/media/attachment-docs.css"><style>body{margin:0;background:#15171d}.cad-viewport,.cad-stage{width:760px;height:480px!important;max-height:none!important}.cad-canvas{height:100%!important}</style><body class="vscode-dark"><div id="host"></div><script>window.OBJ_PREVIEW_LIMIT=window.ATTACHMENT_UPLOAD_LIMIT=2e8;window.CAD_UP_AXIS='z';window.CAD_AUTO_ORIENT=false</script><script src="/media/cad-parsers.js"></script><script src="/media/cad-lookdev.js"></script><script src="/media/cad-analysis.js"></script><script src="/media/cad-motion.js"></script><script src="/media/cad-panels.js"></script><script src="/media/cad-viewer.js"></script>`,
      });
    }
    if (p.startsWith('/f/')) return route.fulfill({ contentType: 'application/octet-stream', body: files[path.basename(p)] });
    const rel = p.replace('/media/', ''), file = path.join(media, rel);
    const hit = fs.existsSync(file) && fs.statSync(file).isFile() ? file : rel.endsWith('.js') ? resolveMediaScriptPath(path.basename(rel))?.file : null;
    return hit ? route.fulfill({ path: hit }) : route.fulfill({ status: 404 });
  });
  await page.goto('https://cad.test/');

  const openGlb = (file: string, displayName: string) => page.evaluate(async ({ file, displayName }: any) => {
    const w = window as any;
    w.vp?.dispose();
    w.vp = w.cadViewer.createViewport({
      uri: `https://cad.test/f/${file}`,
      name: displayName,
      formatOverride: 'glb',
      sourceHint: 'blender',
    });
    document.getElementById('host')!.replaceChildren(w.vp.element);
    const scene = await w.vp.ready;
    if (!scene) throw new Error(w.vp.element.textContent);
    return {
      parts: scene.parts.length,
      sceneRadius: scene.bounds.radius,
      frameSource: w.vp.state.frame?.source || null,
      frameRadius: w.vp.state.frame?.radius || null,
      frameSize: w.vp.state.frame?.bounds?.size || null,
      cameras: scene.cameras?.length || 0,
    };
  }, { file, displayName: file.replace(/\.glb$/, '.blend') });

  const shot = async (name: string) => {
    await page.waitForTimeout(260);
    await page.locator('.cad-viewport').screenshot({ path: path.join(outDir, `${name}.png`) });
  };

  // 1. 80x80m studio floor + hero product
  const floorInfo = await openGlb('floor_80m_hero.glb', 'floor_80m_hero.blend');
  assert.equal(floorInfo.frameSource, 'foreground-filter', JSON.stringify(floorInfo));
  assert.ok(floorInfo.sceneRadius > 50 && floorInfo.frameRadius < 1.2, JSON.stringify(floorInfo));
  await shot('floor80m-after-autofocus');

  // Verify deep zoom goes way past the old 12x cap!
  await page.mouse.move(380, 240);
  for (let i = 0; i < 24; i++) await page.mouse.wheel(0, -120);
  await page.waitForTimeout(180);
  const deepZoom = await page.evaluate(() => (window as any).vp.state.zoom);
  assert.ok(deepZoom > 18, `expected zoom past old 12x cap, got ${deepZoom}`);
  await shot('floor80m-zoomed-closeup');

  // Verify zooming OUT works smoothly all the way past the old 0.25 cap to show the 80m floor!
  for (let i = 0; i < 55; i++) await page.mouse.wheel(0, 120);
  await page.waitForTimeout(180);
  const wideZoom = await page.evaluate(() => (window as any).vp.state.zoom);
  assert.ok(wideZoom < 0.05, `expected dynamic minZoom < 0.05 to view full 80m floor, got ${wideZoom}`);

  // Capture old full-scene behavior (frame = null) for visual before/after comparison!
  await page.evaluate(() => {
    const vp = (window as any).vp;
    vp.state.frame = null;
    vp.state.zoom = 1;
    vp.state.panX = 0;
    vp.state.panY = 0;
    vp.state.yaw = 0.56;
    vp.state.pitch = 0.54;
    vp.setRenderMode(vp.state.renderMode);
  });
  await shot('floor80m-before-fullscene');

  // 2. 180m neighborhood + hero house + authored Detail_Camera
  const hoodInfo = await openGlb('neighborhood_detail.glb', 'neighborhood_detail.blend');
  assert.equal(hoodInfo.frameSource, 'scene-camera', JSON.stringify(hoodInfo));
  assert.ok(hoodInfo.sceneRadius > 100 && hoodInfo.frameRadius < 15, JSON.stringify(hoodInfo));
  assert.ok(hoodInfo.frameSize && hoodInfo.frameSize[0] < 20 && hoodInfo.frameSize[1] < 20, `expected focused detail dimensions < 20m, got ${JSON.stringify(hoodInfo.frameSize)}`);
  await shot('neighborhood-after-autofocus');

  await page.evaluate(() => {
    const vp = (window as any).vp;
    vp.state.frame = null;
    vp.state.zoom = 1;
    vp.state.panX = 0;
    vp.state.panY = 0;
    vp.state.yaw = 0.56;
    vp.state.pitch = 0.54;
    vp.setRenderMode(vp.state.renderMode);
  });
  await shot('neighborhood-before-fullscene');

  assert.deepEqual(errors, [], `Unexpected page errors: ${JSON.stringify(errors)}`);
  console.log('cad-focus-ui.mts PASS', JSON.stringify({ floorInfo, hoodInfo, deepZoom: Number(deepZoom.toFixed(1)), wideZoom: Number(wideZoom.toFixed(4)) }));
} finally {
  await browser.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
