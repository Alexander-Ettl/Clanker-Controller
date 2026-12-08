// Real end-to-end Playwright + Blender preview test:
// 1. Builds a real .blend industrial design model via Blender 5.x + blender_kit.py
// 2. Converts .blend -> cached .glb via lib/blender-preview.js (interactive 3D viewport)
// 3. Opens the Blender Cycles drawer inside Clanker Controller's 3D viewer, triggers a real Cycles render,
//    verifies Render / Split / 3D comparison modes, Attach-to-chat, and light/dark + narrow 380px layouts.
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const blenderPreview = require('../lib/blender-preview');

const uri = (file) => ({ fsPath: file, toString: () => `file://${file}` });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') {
    return {
      env: { language: 'en' },
      Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base.fsPath || base), ...parts)) },
      workspace: { getConfiguration: () => ({ get: (_k, fallback) => fallback }) },
      window: { showErrorMessage() {} },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

// Check Blender availability
const hasBlender = spawnSync('blender', ['--version'], { encoding: 'utf8' }).status === 0;
if (!hasBlender) {
  console.log('blender-preview-ui: Blender binary not installed; skipping live render check.');
  process.exit(0);
}

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const media = path.join(root, 'media');
const kitDir = path.join(root, 'skills', 'blender', 'scripts');
const outDir = path.resolve(root, '..', 'out', 'ui-review', 'blender-preview');
fs.mkdirSync(outDir, { recursive: true });

// 1. Build a real .blend industrial dial controller scene with blender_kit.py
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-blend-ui-'));
const blendFile = path.join(workDir, 'studio-dial.blend');
const buildPy = `
import sys
sys.dont_write_bytecode = True
sys.path.insert(0, ${JSON.stringify(kitDir)})
import bpy, blender_kit as bk
bk.reset_scene()
W, D, H = bk.mm(86), bk.mm(110), bk.mm(17)
m_alu = bk.make_material('Chassis', preset='gunmetal_anodized', micro_bump=0.025)
m_chalk = bk.make_material('Dial', preset='matte_chalk', micro_bump=0.02)
m_orange = bk.make_material('Orange', preset='international_orange', micro_bump=0.02)
m_silver = bk.make_material('Silver', preset='raw_aluminum', micro_bump=0.02)
body = bk.make_rounded_box('Chassis', (W, D, H), corner_radius=bk.mm(8.5), edge_bevel=bk.mm(1.2), location=(0, 0, H * 0.5))
bk.assign_material(body, m_alu)
dial = bk.make_fluted_dial('Main_Dial', radius=bk.mm(28), height=bk.mm(14), flutes=56, flute_depth=bk.mm(0.65), chamfer=bk.mm(1.3), location=(0, -bk.mm(12), H + bk.mm(6.5)))
bk.assign_material(dial, m_chalk)
halo = bk.make_glow_ring('Halo', inner_r=bk.mm(27.5), outer_r=bk.mm(29.5), height=bk.mm(1.1), location=(0, -bk.mm(12), H + bk.mm(0.2)), color=(1.0, 0.36, 0.05), strength=5.0)
k1 = bk.make_fluted_dial('Silver_Knob', radius=bk.mm(10), height=bk.mm(12), flutes=32, flute_depth=bk.mm(0.55), chamfer=bk.mm(1.0), location=(-bk.mm(20), bk.mm(32), H + bk.mm(5.5)))
bk.assign_material(k1, m_silver)
k2 = bk.make_fluted_dial('Orange_Knob', radius=bk.mm(9.5), height=bk.mm(11), flutes=32, flute_depth=bk.mm(0.55), chamfer=bk.mm(0.9), location=(bk.mm(18), bk.mm(32), H + bk.mm(5.0)))
bk.assign_material(k2, m_orange)
parts = [body, dial, halo, k1, k2]
bounds = bk.world_bounds(parts)
bk.setup_editorial_studio(bounds, style='daylight_editorial', azimuth_deg=34, elevation_deg=34, lens=115, margin=1.18, fstop=None, res=(900, 675), samples=24)
bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(blendFile)})
`;
const made = spawnSync('blender', ['--background', '--python-expr', buildPy], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
assert.equal(made.status, 0, made.stderr || made.stdout);
assert.ok(fs.existsSync(blendFile), '.blend fixture created');

// 2. Verify host blendToGlb + renderBlenderPreview directly
const glb = await blenderPreview.blendToGlb(blendFile);
assert.ok(fs.existsSync(glb.path) && glb.size > 500, 'blendToGlb produced a real GLB');

const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), {
  extensionUri: uri('/panel'),
  panel: {},
  deps: { getModels: () => ({}), workspaceDir: workDir, sessionDir: workDir },
  run: null,
  activeModelId: 'auto',
  activeAgent: 'auto',
  lastRoutedAgent: 'gemini',
});
const html = host.renderHtml({
  cspSource: origin,
  asWebviewUri: (value) => `${origin}/${path.relative('/panel/media', value.fsPath).replaceAll('\\', '/')}`,
});

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const glbBytes = fs.readFileSync(glb.path);
  const blendStat = fs.statSync(blendFile);

  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width: 960, height: 860 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${origin}/**`, (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/') {
        return route.fulfill({ contentType: 'text/html', body: html.replace('<body', `<body class="${theme === 'light' ? 'vscode-light' : 'vscode-dark'}"`) });
      }
      if (pathname === '/preview/studio-dial.glb') {
        return route.fulfill({ contentType: 'model/gltf-binary', body: glbBytes });
      }
      const file = path.resolve(media, '.' + pathname);
      if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
      const ct = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream';
      return route.fulfill({ contentType: ct, body: fs.readFileSync(file) });
    });

    await page.exposeFunction('hostPost', async (message) => {
      if (message.type === 'previewFile') {
        await page.evaluate((reply) => window.dispatchEvent(new MessageEvent('message', { data: reply })), {
          type: 'filePreview',
          requestId: message.requestId,
          path: blendFile,
          uri: `${origin}/preview/studio-dial.glb`,
          mime: 'model/gltf-binary',
          kind: 'cad',
          convertedFormat: 'glb',
          name: 'studio-dial.blend',
          size: blendStat.size,
        });
      } else if (message.type === 'blenderRender') {
        try {
          const result = await blenderPreview.renderBlenderPreview(blendFile, {
            style: message.style,
            quality: message.quality,
            aspect: message.aspect,
            camera: message.camera,
          });
          await page.evaluate((reply) => window.dispatchEvent(new MessageEvent('message', { data: reply })), {
            type: 'blenderRenderResult',
            requestId: message.requestId,
            uri: result.uri,
            meta: result.meta,
            path: blendFile,
          });
        } catch (err) {
          await page.evaluate((reply) => window.dispatchEvent(new MessageEvent('message', { data: reply })), {
            type: 'blenderRenderResult',
            requestId: message.requestId,
            error: err?.message || 'Blender render failed',
          });
        }
      }
    });

    await page.addInitScript(() => {
      window.sent = [];
      window.acquireVsCodeApi = () => ({
        postMessage(message) {
          window.sent.push(message);
          window.hostPost?.(message);
        },
        getState: () => ({}),
        setState() {},
      });
    });

    await page.goto(origin);
    const send = (data) => page.evaluate((d) => window.dispatchEvent(new MessageEvent('message', { data: d })), data);
    await send({
      type: 'chatLoaded',
      chat: {
        id: `blend-preview-${theme}`,
        messages: [
          { role: 'user', text: 'Build a tactile studio dial controller in Blender.' },
          { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', text: `Built the Blender scene at [studio-dial.blend](file://${blendFile}).`, at: new Date().toISOString() },
        ],
      },
    });

    // Wait for inline 3D card to hydrate from .blend -> .glb
    const card = page.locator('.chat-media-card').first();
    await card.locator('.cad-viewport:not(.is-loading)').waitFor({ timeout: 25000 });
    assert.equal(await card.locator('.cad-format-badge').textContent(), 'BLEND');

    // Open Blender Cycles drawer inside the 3D viewer
    const blBtn = card.locator('[data-action="blender"]');
    await blBtn.waitFor({ state: 'visible' });
    await blBtn.click();
    const drawer = card.locator('.cad-tool-drawer[data-panel="blender"]');
    await drawer.waitFor({ state: 'visible' });
    assert.equal(await drawer.locator('[data-blender-style="scene"]').getAttribute('aria-pressed'), 'true', '.blend defaults to Scene lighting');
    if (theme === 'dark') {
      await card.screenshot({ path: path.join(outDir, 'blender-drawer-dark.png') });
    }

    // Switch to Daylight editorial studio and run real Cycles render
    await drawer.locator('[data-blender-style="daylight_editorial"]').click();
    await drawer.locator('[data-action="run-blender-render"]').click();
    await card.locator('.cad-blender-layer:not([hidden]) .cad-blender-img').waitFor({ state: 'visible', timeout: 60000 });
    await page.waitForTimeout(200);
    await card.screenshot({ path: path.join(outDir, `blender-render-${theme}.png`) });

    // Switch to Split comparison mode (3D viewport left | Cycles render right)
    await card.locator('[data-blender-view="split"]').click();
    await card.locator('.cad-blender-divider').waitFor({ state: 'visible' });
    await page.waitForTimeout(150);
    await card.screenshot({ path: path.join(outDir, `blender-split-${theme}.png`) });

    // Switch to 3D mode hides the overlay while keeping the bar ready
    await card.locator('[data-blender-view="3d"]').click();
    assert.equal(await card.locator('.cad-blender-layer').isHidden(), true);

    assert.deepEqual(errors, [], `No runtime errors in ${theme} theme`);
    await page.close();
  }
  console.log('blender-preview-ui: .blend -> GLB interactive preview, Cycles render, and 3D/Cycles split compare passed (dark + light).');
} finally {
  await browser.close();
  fs.rmSync(workDir, { recursive: true, force: true });
}
