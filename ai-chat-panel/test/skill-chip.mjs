import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const { PRESET_LIST, presetIcons } = require('../lib/skill-prefs.js');

const uri = (file) => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') {
    return {
      env: { language: 'en' },
      Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) },
      workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), {
  extensionUri: '/panel',
  panel: { sidebar: true },
  deps: { getModels: () => ({}) },
  run: null,
  activeModelId: 'auto',
  activeAgent: 'auto',
  lastRoutedAgent: 'claude',
});
const html = host.renderHtml({
  cspSource: origin,
  asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/'),
});
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review/skill-chip', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const presetsMap = presetIcons();
const png = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1202" height="972"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1e293b"/><stop offset="1" stop-color="#7c3aed"/></linearGradient></defs><rect width="1202" height="972" fill="url(#g)"/></svg>').toString('base64');
const skills = [
  { name: 'web-frontend-design', description: 'Design and build polished web interfaces.', scope: 'global', origin: 'user', providers: ['claude'], calls: [], insert: '/web-frontend-design ', insertByAgent: {}, favorite: true, icon: { kind: 'preset', id: 'frontend' }, iconSvg: presetsMap.frontend },
  { name: 'ship-check', description: 'Investigate, fix and verify.', scope: 'global', origin: 'user', providers: ['claude'], calls: [], insert: '/ship-check ', insertByAgent: {}, favorite: true, icon: { kind: 'preset', id: 'testing' }, iconSvg: presetsMap.testing },
  { name: 'anki-deck-builder', description: 'Anki decks.', scope: 'global', origin: 'user', providers: ['claude'], calls: [], insert: '/anki-deck-builder ', insertByAgent: {}, favorite: false, icon: null, iconSvg: '' },
];

const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width: 700, height: 560 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.route(`${origin}/**`, (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const file = path.resolve(media, '.' + pathname);
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
    });
    await page.addInitScript(() => {
      window.sent = [];
      window.acquireVsCodeApi = () => ({ postMessage(m) { window.sent.push(m); }, getState: () => ({}), setState() {} });
    });
    await page.goto(origin);
    await page.locator('#attachBtn').waitFor({ state: 'visible' });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await page.evaluate((t) => { document.body.classList.toggle('vscode-light', t === 'light'); document.body.classList.toggle('vscode-dark', t === 'dark'); }, theme);
    await send({ type: 'chatLoaded', chat: { id: 'skill-chips', messages: [
      { role: 'user', text: 'use skill web-frontend-design\nuse skill ship-check\nUse the attached screenshot as the reference.', files: [{ name: 'rail-live-preview.png', uri: png, mime: 'image/png', dims: '1202×972' }] },
      { role: 'assistant', agent: 'claude', text: 'Done.' },
    ] } });
    await send({ type: 'skills', skills, favorites: skills.filter(s => s.favorite), presets: [], summary: { total: 3 }, extensions: { mcps: [], plugins: [] } });
    // Composer strip: two skills (one with no icon of its own) beside a photo.
    await send({ type: 'attachmentSaved', attachment: { name: 'rail-live-preview.png', uri: png, mime: 'image/png', dims: '1202×972', size: 20480, path: '/tmp/rail-live-preview.png' } });
    await page.locator('#promptInput').fill('/web-frontend-design ');
    await page.locator('#promptInput').fill('/ship-check ');
    await page.locator('#promptInput').fill('/anki-deck-builder ');
    await page.waitForTimeout(350);
    assert.equal(await page.locator('.compose-row .skill-chip').count(), 3);
    const strip = await page.locator('.compose-row > .composer-context-strip').boundingBox();
    await page.screenshot({ path: path.join(outDir, `composer-${theme}.png`), clip: { x: Math.max(0, strip.x - 8), y: Math.max(0, strip.y - 8), width: Math.min(700, strip.width + 16), height: strip.height + 16 } });
    const bubble = await page.locator('.msg-attachments').first().boundingBox();
    await page.screenshot({ path: path.join(outDir, `sent-${theme}.png`), clip: { x: Math.max(0, bubble.x - 10), y: Math.max(0, bubble.y - 10), width: Math.min(700, bubble.width + 20), height: bubble.height + 20 } });

    // Geometry: every icon sits in the exact middle of its tile; skill tiles match the photo tile's size.
    const geo = await page.evaluate(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height }; };
      const out = [];
      for (const chip of document.querySelectorAll('.compose-row .skill-chip')) {
        const tile = chip.querySelector('.skill-chip-mark'), glyph = tile?.querySelector('svg');
        out.push({ tile: tile && box(tile), glyph: glyph && box(glyph), chip: box(chip) });
      }
      const img = document.querySelector('.compose-row .attachment-chip img');
      return { skills: out, img: img && box(img), photoChip: box(img.closest('.attachment-chip')) };
    });
    for (const skill of geo.skills) {
      assert.equal(skill.tile.w, geo.img.w, 'the skill tile is the photo thumbnail size');
      assert.equal(skill.chip.h, geo.photoChip.h, 'skill and photo chips are the same height');
      if (skill.glyph) assert.ok(Math.abs(skill.glyph.cx - skill.tile.cx) < 0.5 && Math.abs(skill.glyph.cy - skill.tile.cy) < 0.5, 'the icon sits dead centre in its tile');
      assert.ok(skill.glyph ? skill.glyph.w >= 18 : true, 'the icon is no smaller than 18px');
    }
    assert.match(await page.locator('.compose-row .skill-chip .attachment-meta').first().innerText(), /Skill/);

    await send({ type: 'chatLoaded', chat: { id: 'mixed-context', messages: [] } });
    await page.locator('#promptInput').fill('/web-frontend-design ');
    await send({ type: 'addReplyQuote', source: 'GPT 6.2 Sol Medium', text: 'Invite Jonas to the project and show him the exact skill revision before he installs it.' });
    const mixed = page.locator('.composer-context-strip');
    const contextGeometry = () => mixed.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const chips = [...el.querySelectorAll('.skill-chip, .reply-quote-chip')].map(chip => {
        const { top, right } = chip.getBoundingClientRect();
        return { top, right, shape: getComputedStyle(chip).cornerShape };
      });
      return { chips, right: bounds.right, radius: getComputedStyle(el).borderTopLeftRadius };
    });
    await page.setViewportSize({ width: 620, height: 560 });
    await send({ type: 'reducedEffects', enabled: true });
    await mixed.locator('.reply-quote-chip').waitFor();
    const mixedGeo = await contextGeometry();
    assert.equal(mixedGeo.chips.length, 2);
    assert.ok(Math.abs(mixedGeo.chips[0].top - mixedGeo.chips[1].top) < 3, 'a skill and a reply share the available row');
    assert.equal(mixedGeo.radius, '20px');
    await mixed.screenshot({ path: path.join(outDir, `mixed-composer-${theme}.png`) });

    await page.setViewportSize({ width: 420, height: 560 });
    const sidebarGeo = await contextGeometry();
    assert.ok(Math.abs(sidebarGeo.chips[0].top - sidebarGeo.chips[1].top) < 3, 'the reply excerpt yields space when a narrower row can still fit both');

    await page.setViewportSize({ width: 320, height: 560 });
    await send({ type: 'addReplyQuote', source: 'Claude', text: 'Keep another reply in context without clipping its remove button.' });
    const narrow = await contextGeometry();
    assert.equal(narrow.chips.length, 3);
    assert.ok(narrow.chips.every(chip => chip.right <= narrow.right + 1), 'all chips stay inside the composer');
    assert.ok(narrow.chips[2].top > narrow.chips[0].top, 'chips wrap when the composer runs out of space');
    for (const chip of narrow.chips) if (chip.shape) assert.match(chip.shape, /^(squircle|superellipse\(2\))$/);
    await mixed.getByRole('button', { name: 'Remove quoted text' }).first().click();
    assert.equal(await mixed.locator('.reply-quote-chip').count(), 1);
    assert.equal(await mixed.locator('.skill-chip').count(), 1);
    assert.deepEqual(errors, [], 'no page errors');
    await page.close();
  }
  console.log('skill-chip ok');
} finally {
  await browser.close();
}
