import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const svgUri = (fill, shape) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${shape.replace('FILL', fill)}</svg>`).toString('base64')}`;
const now = Date.now();
const iso = (minAgo) => new Date(now - minAgo * 60000).toISOString();

const projects = [
  { id: 'clanker', name: 'Clanker Controller', root: '/workspace/Clanker-Controller', iconUri: svgUri('#f97316', '<rect width="32" height="32" rx="8" fill="FILL"/><path d="M9 12h14v8H9z" fill="#fff"/>') },
  { id: 'visor', name: 'Visor', root: '/workspace/Visor', iconUri: svgUri('#38bdf8', '<rect width="32" height="32" rx="8" fill="FILL"/><circle cx="16" cy="16" r="6" fill="#0f172a"/>') },
  { id: 'portfolio', name: 'Portfolio 2026', root: '/workspace/Portfolio' },
];
const sessions = [
  { id: 'c1', projectId: 'clanker', touchedProjectIds: ['clanker'], projectName: 'Clanker Controller', projectNames: ['Clanker Controller'], title: 'Sidebar drag resize', lastMessage: { role: 'assistant', agent: 'claude', text: 'Resizable rail ready.' }, latestAgent: 'claude', models: ['claude'], updatedAt: iso(1), selected: true, state: null, pinned: true },
  { id: 'c2', projectId: 'clanker', touchedProjectIds: ['clanker'], projectName: 'Clanker Controller', projectNames: ['Clanker Controller'], title: 'Bridge quota sync', lastMessage: { role: 'assistant', agent: 'codex', text: 'Updated polling loop.' }, latestAgent: 'codex', models: ['codex'], updatedAt: iso(6), state: 'running' },
  { id: 'c3', projectId: 'clanker', touchedProjectIds: ['clanker'], projectName: 'Clanker Controller', projectNames: ['Clanker Controller'], title: 'Liquid glass polish', lastMessage: { role: 'assistant', agent: 'gemini', text: 'Matched surface depth.' }, latestAgent: 'gemini', models: ['gemini'], updatedAt: iso(18), state: null },
  { id: 'v1', projectId: 'visor', touchedProjectIds: ['visor'], projectName: 'Visor', projectNames: ['Visor'], title: 'Overlay focus ring', lastMessage: { role: 'assistant', agent: 'claude', text: 'Waiting on approval.' }, latestAgent: 'claude', models: ['claude'], updatedAt: iso(10), state: 'waiting' },
];
const quotaWindow = (remaining, seconds, windowMinutes = 300) => ({ remaining, used: 100 - remaining, resetsAt: Math.floor(now / 1000) + seconds, windowMinutes });
const quotas = {
  claude: { ...quotaWindow(78, 7200), secondary: quotaWindow(84, 250000, 10080) },
  codex: { ...quotaWindow(94, 10800), secondary: quotaWindow(90, 320000, 10080) },
  gemini: { ...quotaWindow(88, 5400), secondary: quotaWindow(92, 400000, 10080) },
  antigravityClaudeGpt: { ...quotaWindow(72, 9600), secondary: quotaWindow(86, 360000, 10080) },
};

const outDir = path.resolve('out/ui-review/rail-neck');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
try {
  const { page, problems } = await openChat(browser, { width: 760, height: 850, sidebar: true, realTime: true, scale: 2 });
  const send = (data) => page.evaluate((d) => window.dispatchEvent(new MessageEvent('message', { data: d })), data);
  await page.evaluate(() => {
    document.body.classList.remove('vscode-light');
    document.body.classList.add('vscode-dark');
    localStorage.removeItem('clanker.railSize.v1');
  });
  await send({ type: 'chatLoaded', chat: { id: 'c1', projectId: 'clanker', messages: [], turnQueue: { turns: [], paused: false } } });
  await send({ type: 'project', project: projects[0], projects, projectFolders: [], pinnedProjectIds: ['visor'], chatId: 'c1', required: false });
  await send({ type: 'history', sessions });
  await send({ type: 'quotas', quotas });
  await page.waitForTimeout(250);


  const neck = page.locator('.rail-neck');
  const state = () => neck.evaluate((el) => {
    const rail = document.querySelector('.rail').getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const arm = (side) => getComputedStyle(el.querySelector(`.is-${side}`)).transform;
    return { open: el.classList.contains('is-open'), opacity: +getComputedStyle(el).opacity, right: Math.round(box.right - rail.left), top: arm('top'), shown: getComputedStyle(el).display !== 'none' };
  });
  const tile = page.locator('.project-item[data-id="visor"]');
  const edge = async () => (await page.locator('.rail').boundingBox()).x;
  const crop = async (name, locator, pad = 24) => {
    const b = await locator.boundingBox(); const x = await edge();
    await page.screenshot({ path: path.join(outDir, name), clip: { x: Math.max(0, x - 140), y: Math.max(0, b.y - pad), width: Math.min(260, x + 120 > 0 ? 260 : 260), height: b.height + pad * 2 } });
  };
  assert.equal((await state()).open, false, 'closed at rest');

  for (const width of [760, 420, 320]) {
    await page.setViewportSize({ width, height: 850 });
    await page.waitForTimeout(300);
    await page.mouse.move(40, 120); await page.waitForTimeout(250);
    await tile.hover();
    await page.waitForTimeout(60);
    const early = await state();
    await page.waitForTimeout(450);
    const settled = await state();
    assert.equal(settled.open, true, `the neck opens at ${width}px`);
    assert.equal(settled.top, 'none', 'and settles at full size');
    assert.equal(settled.right, 1, 'its fillets end on the divider');
    await crop(`hover-${width}.png`, page.locator('.project-item[data-id="visor"] .project-peek'));
    await page.mouse.move(40, 120); await page.waitForTimeout(400);
    assert.equal((await state()).open, false, `it retracts when the pointer leaves at ${width}px`);
    console.log(width, 'early', early.opacity, early.top);
  }

  await page.setViewportSize({ width: 760, height: 850 });
  await page.waitForTimeout(300);
  // Usage ring label, light theme.
  await page.evaluate(() => { document.body.classList.replace('vscode-dark', 'vscode-light'); });
  await page.locator('.model-card-gemini .ring').hover();
  await page.waitForTimeout(500);
  assert.equal((await state()).open, true, 'the usage label gets its neck too');
  await crop('ring-light.png', page.locator('.model-card-gemini .ring-pill'));
  await page.mouse.move(40, 120); await page.waitForTimeout(300);
  await page.evaluate(() => { document.body.classList.replace('vscode-light', 'vscode-dark'); });

  // Keyboard focus keeps the plain pill.
  await page.locator('.model-card-gemini .ring').focus();
  await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
  await page.waitForTimeout(400);
  assert.equal((await state()).open, false, 'keyboard focus shows no neck');
  await page.evaluate(() => document.activeElement?.blur());

  // High contrast keeps the plain pill.
  await page.evaluate(() => document.body.classList.add('vscode-high-contrast'));
  await tile.hover(); await page.waitForTimeout(450);
  assert.equal((await state()).shown, false, 'high contrast hides the neck');
  await page.evaluate(() => document.body.classList.remove('vscode-high-contrast'));
  await page.mouse.move(40, 120); await page.waitForTimeout(300);

  // Reduced motion: no movement, still fused.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await tile.hover(); await page.waitForTimeout(80);
  const reduced = await state();
  assert.equal(reduced.open, true); assert.equal(reduced.top, 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.mouse.move(40, 120); await page.waitForTimeout(300);

  // A wide rail: the label stays inside it, so there is nothing to fuse.
  const resizer = page.locator('.rail-resizer'); const rb = await resizer.boundingBox();
  await page.mouse.move(rb.x + rb.width / 2, 400); await page.mouse.down(); await page.mouse.move(rb.x - 3, 400); await page.mouse.move(rb.x - 330, 400, { steps: 8 }); await page.mouse.up();
  await page.mouse.move(40, 120); await page.waitForTimeout(300);
  await tile.hover(); await page.waitForTimeout(450);
  console.log('wide rail', await page.locator('.rail').evaluate((el) => el.getBoundingClientRect().width), await state());
  assert.deepEqual(problems, []);
  console.log('rail-neck ok');
} finally { await browser.close(); }
