// End-to-end verification: chin-free 3D CAD viewer, top-left Assembly button, dropdown below it, and expandable subassemblies.
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const uri = (file) => ({ fsPath: file, toString: () => `file://${file}` });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base.fsPath || base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) }, window: { showErrorMessage() {} } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-cad-tree-'));
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), {
  extensionUri: uri('/panel'),
  panel: {},
  deps: { getModels: () => ({}), workspaceDir: tmpDir, sessionDir: tmpDir },
  run: null,
  activeModelId: 'auto',
  activeAgent: 'auto',
  lastRoutedAgent: 'gemini',
});
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

// Synthetic multi-level 3MF assembly matching real CAD nesting (Assembly -> Sub assembly -> Sub Sub Assembly -> parts).
const nested3mf = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <basematerials id="10">
      <base name="Steel" displaycolor="#64748b"/>
      <base name="Cobalt" displaycolor="#3b82f6"/>
      <base name="Amber" displaycolor="#f59e0b"/>
      <base name="Teal" displaycolor="#14b8a6"/>
    </basematerials>
    <object id="1" name="spring" pid="10" pindex="1"><mesh><vertices>
      <vertex x="-12" y="0" z="0"/><vertex x="-4" y="0" z="0"/><vertex x="-4" y="8" z="0"/><vertex x="-12" y="8" z="0"/>
      <vertex x="-12" y="0" z="16"/><vertex x="-4" y="0" z="16"/><vertex x="-4" y="8" z="16"/><vertex x="-12" y="8" z="16"/>
    </vertices><triangles>
      <triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/><triangle v1="4" v2="5" v3="6"/><triangle v1="4" v2="6" v3="7"/>
      <triangle v1="0" v2="1" v3="5"/><triangle v1="0" v2="5" v3="4"/><triangle v1="2" v2="3" v3="7"/><triangle v1="2" v2="7" v3="6"/>
      <triangle v1="0" v2="4" v3="7"/><triangle v1="0" v2="7" v3="3"/><triangle v1="1" v2="2" v3="6"/><triangle v1="1" v2="6" v3="5"/>
    </triangles></mesh></object>
    <object id="2" name="Pentagon" pid="10" pindex="2"><mesh><vertices>
      <vertex x="4" y="0" z="0"/><vertex x="14" y="0" z="0"/><vertex x="14" y="10" z="0"/><vertex x="4" y="10" z="0"/>
      <vertex x="4" y="0" z="10"/><vertex x="14" y="0" z="10"/><vertex x="14" y="10" z="10"/><vertex x="4" y="10" z="10"/>
    </vertices><triangles>
      <triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/><triangle v1="4" v2="5" v3="6"/><triangle v1="4" v2="6" v3="7"/>
      <triangle v1="0" v2="1" v3="5"/><triangle v1="0" v2="5" v3="4"/><triangle v1="2" v2="3" v3="7"/><triangle v1="2" v2="7" v3="6"/>
      <triangle v1="0" v2="4" v3="7"/><triangle v1="0" v2="7" v3="3"/><triangle v1="1" v2="2" v3="6"/><triangle v1="1" v2="6" v3="5"/>
    </triangles></mesh></object>
    <object id="3" name="Triangle" pid="10" pindex="3"><mesh><vertices>
      <vertex x="0" y="14" z="0"/><vertex x="12" y="14" z="0"/><vertex x="6" y="24" z="0"/>
      <vertex x="0" y="14" z="8"/><vertex x="12" y="14" z="8"/><vertex x="6" y="24" z="8"/>
    </vertices><triangles>
      <triangle v1="0" v2="2" v3="1"/><triangle v1="3" v2="4" v3="5"/>
      <triangle v1="0" v2="1" v3="4"/><triangle v1="0" v2="4" v3="3"/>
      <triangle v1="1" v2="2" v3="5"/><triangle v1="1" v2="5" v3="4"/>
      <triangle v1="2" v2="0" v3="3"/><triangle v1="2" v2="3" v3="5"/>
    </triangles></mesh></object>
    <object id="4" name="Sub Sub Assembly"><components><component objectid="1"/><component objectid="2"/><component objectid="3"/></components></object>
    <object id="5" name="Part with hole" pid="10" pindex="0"><mesh><vertices>
      <vertex x="-20" y="-12" z="-6"/><vertex x="20" y="-12" z="-6"/><vertex x="20" y="-4" z="-6"/><vertex x="-20" y="-4" z="-6"/>
      <vertex x="-20" y="-12" z="0"/><vertex x="20" y="-12" z="0"/><vertex x="20" y="-4" z="0"/><vertex x="-20" y="-4" z="0"/>
    </vertices><triangles>
      <triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/><triangle v1="4" v2="5" v3="6"/><triangle v1="4" v2="6" v3="7"/>
      <triangle v1="0" v2="1" v3="5"/><triangle v1="0" v2="5" v3="4"/><triangle v1="2" v2="3" v3="7"/><triangle v1="2" v2="7" v3="6"/>
      <triangle v1="0" v2="4" v3="7"/><triangle v1="0" v2="7" v3="3"/><triangle v1="1" v2="2" v3="6"/><triangle v1="1" v2="6" v3="5"/>
    </triangles></mesh></object>
    <object id="6" name="Sub assembly"><components><component objectid="4"/><component objectid="5"/></components></object>
    <object id="7" name="Cylinder" pid="10" pindex="1"><mesh><vertices>
      <vertex x="-24" y="14" z="0"/><vertex x="-16" y="14" z="0"/><vertex x="-16" y="22" z="0"/><vertex x="-24" y="22" z="0"/>
      <vertex x="-24" y="14" z="14"/><vertex x="-16" y="14" z="14"/><vertex x="-16" y="22" z="14"/><vertex x="-24" y="22" z="14"/>
    </vertices><triangles>
      <triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/><triangle v1="4" v2="5" v3="6"/><triangle v1="4" v2="6" v3="7"/>
      <triangle v1="0" v2="1" v3="5"/><triangle v1="0" v2="5" v3="4"/><triangle v1="2" v2="3" v3="7"/><triangle v1="2" v2="7" v3="6"/>
      <triangle v1="0" v2="4" v3="7"/><triangle v1="0" v2="7" v3="3"/><triangle v1="1" v2="2" v3="6"/><triangle v1="1" v2="6" v3="5"/>
    </triangles></mesh></object>
    <object id="8" name="Assembly"><components><component objectid="6"/><component objectid="7"/></components></object>
  </resources>
  <build><item objectid="8"/></build>
</model>`;

const optionalStepPath = process.env.CAD_STEP_FIXTURE || '';
const hasOptionalStep = Boolean(optionalStepPath && fs.existsSync(optionalStepPath));

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 960, height: 680 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${origin}/**`, (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (pathname === '/__test/nested.3mf') return route.fulfill({ contentType: 'application/octet-stream', body: Buffer.from(nested3mf, 'utf8') });
      if (pathname === '/__test/sample.step' && hasOptionalStep) return route.fulfill({ contentType: 'application/octet-stream', body: fs.readFileSync(optionalStepPath) });
      const file = path.resolve(media, '.' + pathname);
      if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({
        contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.wasm') ? 'application/wasm' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream',
        body: fs.readFileSync(file),
      });
    });
    await page.addInitScript(({ light }) => {
      if (light) document.addEventListener('DOMContentLoaded', () => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
      window.acquireVsCodeApi = () => ({ postMessage() {}, getState: () => ({}), setState() {} });
    }, { light: theme === 'light' });

    await page.goto(`${origin}/`);
    await page.waitForFunction(() => Boolean(window.cadViewer?.createViewport && window.attachmentDocs?.viewer));

    // Mount the full doc-preview CAD viewer (same frame as expanded lightbox) to verify NO chin & NO doc-preview-note!
    await page.evaluate(({ url, name }) => {
      document.body.replaceChildren();
      const host = document.createElement('div');
      host.style.cssText = 'padding: 16px; width: 780px; margin: 0 auto;';
      const view = window.attachmentDocs.viewer(
        { uri: url, name, path: name, size: 42000 },
        name,
        (n) => `${(n / 1024).toFixed(1)} KB`,
        { onAnswerSelection() {}, onAttachView() {} },
      );
      view.element.style.width = '100%';
      host.append(view.element);
      document.body.append(host);
    }, { url: `${origin}/__test/${hasOptionalStep && theme === 'light' ? 'sample.step' : 'nested.3mf'}`, name: hasOptionalStep && theme === 'light' ? 'sample-assembly.step' : 'Mechanism_Assembly.3mf' });

    await page.locator('.cad-assembly-btn').waitFor({ timeout: 20000 });
    await page.waitForFunction(() => !document.querySelector('.cad-viewport')?.classList.contains('is-loading'), null, { timeout: 20000 });
    await page.waitForTimeout(250);

    // 1. Verify zero chin: no .cad-footer and .doc-preview-note stays hidden!
    assert.equal(await page.locator('.cad-footer').count(), 0, 'cad-footer chin must be removed');
    assert.equal(await page.locator('.doc-preview-note:visible').count(), 0, 'bottom hint chin must be hidden on CAD preview');

    // 2. Verify Assembly button sits in the TOP-LEFT of .cad-stage!
    const stageBox = await page.locator('.cad-stage').boundingBox();
    const btnBox = await page.locator('.cad-assembly-btn').boundingBox();
    assert.ok(btnBox.x - stageBox.x < 24, `Assembly button should be top-left X (offset ${(btnBox.x - stageBox.x).toFixed(1)}px)`);
    assert.ok(btnBox.y - stageBox.y < 24, `Assembly button should be top-left Y (offset ${(btnBox.y - stageBox.y).toFixed(1)}px)`);

    // 3. Open dropdown -> verify it opens directly BELOW the Assembly button!
    await page.locator('.cad-assembly-btn').click();
    await page.locator('.cad-assembly-menu').waitFor({ state: 'visible' });
    const menuBox = await page.locator('.cad-assembly-menu').boundingBox();
    assert.ok(menuBox.y >= btnBox.y + btnBox.height, `Assembly menu should drop down below button (menu.y=${menuBox.y.toFixed(1)}, btn.bottom=${(btnBox.y + btnBox.height).toFixed(1)})`);
    assert.ok(Math.abs(menuBox.x - btnBox.x) <= 4, 'Assembly menu aligns with top-left button');

    // 4. Verify hierarchical subassemblies exist, start collapsed at depth 1+, and expand on twist click!
    const subNodes = page.locator('.cad-tree-node[data-depth="1"]');
    assert.ok(await subNodes.count() >= 1, 'expected nested subassembly nodes');
    const firstSub = subNodes.first();
    assert.equal(await firstSub.evaluate((el) => el.classList.contains('is-open')), false, 'subassembly starts collapsed');
    await firstSub.locator(':scope > .cad-tree-row > .cad-tree-twist').click();
    assert.equal(await firstSub.evaluate((el) => el.classList.contains('is-open')), true, 'clicking twist opens subassembly');

    // If depth 2 exists (nested.3mf), open it too!
    const depth2 = page.locator('.cad-tree-node[data-depth="2"]');
    if (await depth2.count() > 0) {
      await depth2.first().locator(':scope > .cad-tree-row > .cad-tree-twist').click();
      assert.equal(await depth2.first().evaluate((el) => el.classList.contains('is-open')), true, 'nested sub-subassembly expands');
    }

    // 5. Click subassembly name to highlight all its parts -> floating selection pill appears!
    await firstSub.locator(':scope > .cad-tree-row > .cad-tree-group-btn').click();
    assert.equal(await page.locator('.cad-sel-actions').isVisible(), true, 'floating selection pill appears when selecting subassembly');
    assert.equal(await firstSub.locator(':scope > .cad-tree-row > .cad-tree-group-btn').getAttribute('aria-pressed'), 'true');

    // Capture tightly cropped screenshot of the chin-free 3D viewer with open top-left Assembly dropdown!
    await page.waitForTimeout(150);
    await page.locator('.doc-preview').screenshot({ path: path.join(outDir, `cad-assembly-tree-${theme}.png`) });

    // 6. Test subassembly eye toggle hides all descendant parts & shows "Show all", then restore!
    await firstSub.locator(':scope > .cad-tree-row > .cad-layer-eye').click();
    assert.equal(await firstSub.locator(':scope > .cad-tree-row').evaluate((el) => el.classList.contains('is-hidden')), true, 'eye button hides whole subassembly');
    assert.equal(await page.locator('.cad-layers-showall').isVisible(), true);
    await page.locator('.cad-layers-showall').click();
    assert.equal(await firstSub.locator(':scope > .cad-tree-row').evaluate((el) => el.classList.contains('is-hidden')), false, 'Show all restores hidden subassembly');

    // 7. Clear selection -> floating pill hides again!
    if (await page.locator('.cad-clear-btn').isVisible()) await page.locator('.cad-clear-btn').click();
    assert.equal(await page.locator('.cad-sel-actions').isVisible(), false);

    assert.deepEqual(errors, [], `unexpected errors: ${errors.join('; ')}`);
    await page.close();
  }
  console.log(`PASS: chin-free 3D viewer + top-left Assembly tree dropdown (${hasOptionalStep ? 'STEP fixture + nested 3MF' : 'nested 3MF'})`);
} finally {
  await browser.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
