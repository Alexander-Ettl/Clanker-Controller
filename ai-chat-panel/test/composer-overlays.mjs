import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const outDir = path.join(root, 'out', 'ui-review', 'composer-overlays');
fs.mkdirSync(outDir, { recursive: true });

const makeThumb = (bg, accent, label) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="112"><rect width="160" height="112" fill="${bg}"/><rect x="14" y="16" width="84" height="36" rx="6" fill="${accent}"/><rect x="14" y="62" width="132" height="10" rx="4" fill="#ffffff" fill-opacity="0.22"/><rect x="14" y="80" width="96" height="10" rx="4" fill="#ffffff" fill-opacity="0.14"/><text x="22" y="38" fill="#ffffff" font-family="sans-serif" font-size="13" font-weight="700">${label}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
};

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 820, height: 820, sidebar: false });
  await page.clock.resume();
  const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  const nowSec = Math.floor(Date.now() / 1000);

  await send({
    type: 'quotas',
    quotas: {
      claude: { remaining: 30, used: 70, windowMinutes: 300, resetsAt: nowSec + 10200, secondary: { remaining: 80, resetsAt: nowSec + 5 * 86400 } },
      codex: { remaining: 100, used: 0, windowMinutes: 300, resetsAt: nowSec + 18000, secondary: { remaining: 95, resetsAt: nowSec + 6 * 86400 } },
      gemini: { remaining: 24, used: 76, windowMinutes: 300, resetsAt: nowSec + 10217, secondary: { remaining: 80, resetsAt: nowSec + 6 * 86400 } },
    },
  });
  await send({
    type: 'skills',
    skills: [
      { name: 'clanker-load-agent', description: 'Hand a task to another vendor', favorite: true, insert: '/clanker-load-agent ' },
      { name: 'ponytail', description: 'Smallest change that solves the task', favorite: true, insert: '/ponytail ' },
      { name: 'ship-check', description: 'Verify consequential issues before release', favorite: true, insert: '/ship-check ' },
      { name: 'web-frontend-design', description: 'Design polished web interfaces', favorite: true, insert: '/web-frontend-design ' },
    ],
    favorites: [
      { name: 'clanker-load-agent', description: 'Hand a task to another vendor', favorite: true, insert: '/clanker-load-agent ' },
      { name: 'ponytail', description: 'Smallest change that solves the task', favorite: true, insert: '/ponytail ' },
      { name: 'ship-check', description: 'Verify consequential issues before release', favorite: true, insert: '/ship-check ' },
      { name: 'web-frontend-design', description: 'Design polished web interfaces', favorite: true, insert: '/web-frontend-design ' },
    ],
    presets: [],
    extensions: { mcps: [{ name: 'figma' }], plugins: [{ name: 'cad' }] },
  });
  await send({
    type: 'chatLoaded',
    running: { agentId: 'claude', modelLabel: 'Claude Sonnet 5.5 High', startedAt: Date.now() - 90000 },
    chat: {
      id: 'overlay-test',
      modelId: 'claude-sonnet-5-5-high',
      messages: [
        { role: 'user', text: 'Align the plus menu, model selector, scheduler, and attachments with the composer.' },
        { role: 'assistant', agent: 'claude', text: 'Checking glass slab opacity, collinear edges, and concentric attachment radii across the dock.' },
      ],
      turnQueue: {
        paused: false,
        turns: [
          { id: 'q1', text: 'Verify plus menu and model selector share the exact composer glass layer', modelId: 'claude-sonnet-5-5-high', attachments: [], files: [] },
          { id: 'q2', text: 'Confirm left edge is collinear with the composer and right edge aligns for the scheduler', modelId: 'claude-sonnet-5-5-high', attachments: [], files: [] },
        ],
      },
    },
  });
  await send({
    type: 'attachmentSaved',
    attachment: { path: '/tmp/mockup-a.png', name: 'mockup-a.png', mime: 'image/png', size: 42800, dims: '780×548', uri: makeThumb('#161c28', '#38bdf8', 'UI A') },
  });
  await send({
    type: 'attachmentSaved',
    attachment: { path: '/tmp/mockup-b.png', name: 'mockup-b.png', mime: 'image/png', size: 39100, dims: '780×548', uri: makeThumb('#1c1a28', '#f97316', 'UI B') },
  });
  await page.waitForTimeout(700);

  const composerBox = await page.locator('.composer').boundingBox();
  const dockBox = await page.locator('.compose-row').boundingBox();
  const attBox = await page.locator('.compose-row > .composer-context-strip').boundingBox();
  assert.ok(composerBox && dockBox && attBox, 'composer, dock and attachments visible');
  assert.ok(Math.abs(attBox.x - composerBox.x) <= 0.5, `attachments left (${attBox.x}) collinear with composer (${composerBox.x})`);
  assert.ok(Math.abs((attBox.x + attBox.width) - (composerBox.x + composerBox.width)) <= 0.5, 'attachments right collinear with composer');
  assert.equal(await page.locator('.compose-row > .composer-context-strip').evaluate((el) => getComputedStyle(el).borderTopLeftRadius), '20px');
  const readGlass = () => page.evaluate(() => {
    const lower = document.querySelector('.island-glass:not(.island-glass-upper)');
    const upper = document.querySelector('.island-glass-upper');
    const alphaOf = (el) => {
      const m = getComputedStyle(el.querySelector('.ig-tint')).backgroundColor.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/);
      return m ? parseFloat(m[1]) : 1;
    };
    const bodyRect = (id) => {
      const r = document.querySelector(`#${id} rect`);
      const glass = document.querySelector(id === 'ig-silhouette' ? '.island-glass:not(.island-glass-upper)' : '.island-glass-upper');
      if (!r || !glass) return null;
      const gb = glass.getBoundingClientRect();
      return { top: gb.top + parseFloat(r.getAttribute('y')), bottom: gb.top + parseFloat(r.getAttribute('y')) + parseFloat(r.getAttribute('height')) };
    };
    return {
      upperOpacity: getComputedStyle(upper).opacity,
      lowerAlpha: alphaOf(lower),
      upperAlpha: alphaOf(upper),
      composerAlpha: parseFloat(getComputedStyle(document.body).getPropertyValue('--ig-composer-alpha')),
      lowerBody: bodyRect('ig-silhouette'),
    };
  });
  const restGlass = await readGlass();
  assert.equal(restGlass.upperOpacity, '1', 'upper glass remains active on composer at rest');
  assert.ok(restGlass.upperAlpha > 0.3 && restGlass.upperAlpha < 0.65, `upper glass is translucent (${restGlass.upperAlpha})`);
  const composedAlpha = 1 - (1 - restGlass.lowerAlpha) * (1 - restGlass.upperAlpha);
  assert.ok(Math.abs(composedAlpha - restGlass.composerAlpha) < 0.015, `lower (${restGlass.lowerAlpha}) + upper (${restGlass.upperAlpha}) compose to composer alpha (${restGlass.composerAlpha})`);
  assert.ok(Math.abs(restGlass.lowerBody.bottom - (composerBox.y + composerBox.height)) <= 1, 'lower slab spans through composer at rest');

  const clipDock = {
    x: Math.max(0, Math.floor(composerBox.x - 14)),
    y: Math.max(0, Math.floor(dockBox.y - 16)),
    width: Math.min(820, Math.ceil(composerBox.width + 28)),
    height: Math.min(820 - Math.max(0, Math.floor(dockBox.y - 16)), Math.ceil(dockBox.height + 28)),
  };
  await page.screenshot({ path: path.join(outDir, '04-attachments-rest.png'), clip: clipDock });

  // 1. Plus menu open
  await page.locator('#attachBtn').click();
  await page.locator('#plusMenu.is-open').waitFor({ state: 'visible' });
  await page.waitForTimeout(800);
  const plusBox = await page.locator('#plusMenu').boundingBox();
  assert.ok(Math.abs(plusBox.x - composerBox.x) <= 0.5, `plusMenu left (${plusBox.x}) collinear with composer (${composerBox.x})`);
  assert.equal(await page.locator('#plusMenu').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', 'settled plusMenu is transparent over unified upper glass');
  assert.equal(await page.locator('.island-glass-upper').evaluate((el) => el.classList.contains('has-menu')), true);
  const plusText = await page.locator('#plusMenu').textContent();
  const clipPlus = {
    x: Math.max(0, Math.floor(composerBox.x - 14)),
    y: Math.max(0, Math.floor(Math.min(plusBox.y, dockBox.y) - 14)),
    width: Math.min(820, Math.ceil(composerBox.width + 28)),
    height: Math.min(820 - Math.max(0, Math.floor(Math.min(plusBox.y, dockBox.y) - 14)), Math.ceil((composerBox.y + composerBox.height) - Math.min(plusBox.y, dockBox.y) + 26)),
  };
  const plusPng = await page.screenshot({ path: path.join(outDir, '01-plus-menu.png'), clip: clipPlus });

  // 2. Model selector open
  await page.locator('#modelPill').click();
  await page.locator('#modelMenu.is-open').waitFor({ state: 'visible' });
  await page.waitForTimeout(800);
  const modelBox = await page.locator('#modelMenu').boundingBox();
  assert.ok(Math.abs(modelBox.x - composerBox.x) <= 0.5, `modelMenu left (${modelBox.x}) collinear with composer (${composerBox.x})`);
  assert.equal(await page.locator('#modelMenu').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', 'settled modelMenu is transparent over unified upper glass');
  const modelGlass = await readGlass();
  assert.ok(Math.abs(modelGlass.lowerBody.bottom - (composerBox.y + composerBox.height)) <= 1, 'lower slab keeps connecting buds through composer while menu is open');
  assert.equal(modelGlass.upperOpacity, '1', 'upper glass stays at full opacity when menu opens');
  const modelText = await page.locator('#modelMenu').textContent();
  assert.notEqual(plusText, modelText, 'plus menu and model selector render different content');
  const clipModel = {
    x: Math.max(0, Math.floor(composerBox.x - 14)),
    y: Math.max(0, Math.floor(Math.min(modelBox.y, dockBox.y) - 14)),
    width: Math.min(820, Math.ceil(composerBox.width + 28)),
    height: Math.min(820 - Math.max(0, Math.floor(Math.min(modelBox.y, dockBox.y) - 14)), Math.ceil((composerBox.y + composerBox.height) - Math.min(modelBox.y, dockBox.y) + 26)),
  };
  const modelPng = await page.screenshot({ path: path.join(outDir, '02-model-menu.png'), clip: clipModel });
  assert.notEqual(Buffer.compare(plusPng, modelPng), 0, 'rendered PNGs for plus menu and model selector differ');

  // 3. Scheduler open
  await page.locator('#scheduleBtn').click();
  await page.locator('.schedule-menu.is-open').waitFor({ state: 'visible' });
  await page.waitForTimeout(800);
  const schedBox = await page.locator('.schedule-menu').boundingBox();
  assert.ok(Math.abs((schedBox.x + schedBox.width) - (composerBox.x + composerBox.width)) <= 0.5, `scheduleMenu right (${schedBox.x + schedBox.width}) collinear with composer (${composerBox.x + composerBox.width})`);
  assert.equal(await page.locator('.schedule-menu').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', 'settled scheduleMenu is transparent over unified upper glass');
  await page.screenshot({ path: path.join(outDir, '03-schedule-menu.png'), clip: clipDock });

  // Compose a 2x2 visual proof sheet so all four views inspect together cleanly
  const toUri = (file) => `data:image/png;base64,${fs.readFileSync(path.join(outDir, file)).toString('base64')}`;
  const sheet = await browser.newPage({ viewport: { width: 1320, height: 920 }, deviceScaleFactor: 2 });
  await sheet.setContent(`
    <style>
      *{box-sizing:border-box;margin:0} body{background:#0e1014;color:#e5e7eb;font:600 13px system-ui,sans-serif;padding:12px}
      .grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
      .cell{background:#14171e;border:1px solid rgba(255,255,255,.1);border-radius:12px;padding:10px;display:flex;flex-direction:column;gap:8px}
      .cell img{width:100%;height:auto;border-radius:8px;display:block}
    </style>
    <div class="grid">
      <div class="cell"><span>1 · Plus menu (left edge collinear + unified upper glass)</span><img src="${toUri('01-plus-menu.png')}"></div>
      <div class="cell"><span>2 · Model selector (left edge collinear + unified upper glass)</span><img src="${toUri('02-model-menu.png')}"></div>
      <div class="cell"><span>3 · Scheduler (right edge collinear + unified upper glass)</span><img src="${toUri('03-schedule-menu.png')}"></div>
      <div class="cell"><span>4 · Attachments + Queue at rest (single unified glass slab)</span><img src="${toUri('04-attachments-rest.png')}"></div>
    </div>
  `);
  const gridBox = await sheet.locator('.grid').boundingBox();
  await sheet.screenshot({
    path: path.join(outDir, 'all-overlays-crop.png'),
    clip: { x: 0, y: 0, width: Math.ceil(gridBox.width + 24), height: Math.ceil(gridBox.height + 24) },
  });
  await sheet.close();

  assert.deepEqual(problems, []);
  console.log('composer-overlays ok (collinear edges, unified glass opacity/color, verified distinct plus/model/scheduler/attachments views)');
} finally {
  await browser.close();
}
