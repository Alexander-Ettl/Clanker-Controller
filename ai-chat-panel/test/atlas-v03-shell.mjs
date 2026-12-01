// The v0.3 mockup (site-v1-proposal/public/v1-ui.html) loads every Atlas screen as a view of one chat: rail order, queue
// reordering, find and each sheet. Run: node ai-chat-panel/test/atlas-v03-shell.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => resolve(p)); }); });
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [path.join(root, 'scripts', 'ui-atlas.mjs'), `--port=${port}`], { cwd: root, stdio: 'ignore' });
let browser;
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${origin}/v1-ui.html`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 120)); }
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1180, height: 760 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const open = async (view) => { await page.goto(`${origin}/v1-ui.html?embed=1${view ? `&view=${view}` : ''}`, { waitUntil: 'networkidle' }); await page.waitForTimeout(300); };

  await open();
  const ys = await page.evaluate(() => ['#railTop', '#detail', '#railMid', '#usageStack'].map((s) => document.querySelector(s).getBoundingClientRect().top));
  assert.deepEqual([...ys].sort((a, b) => a - b), ys, 'rail runs actions, detail, chats, usage from top to bottom');
  const rail = await page.evaluate(() => { const r = document.querySelector('#rail').getBoundingClientRect(); const u = document.querySelector('#usageStack').getBoundingClientRect(); const m = document.querySelector('#railMid'); const items = [...m.querySelectorAll('.rail-item')].map((e) => e.getBoundingClientRect()); return { bottomGap: r.bottom - u.bottom, midCentre: (items[0].top + items.at(-1).bottom) / 2, railMid: (m.getBoundingClientRect().top + m.getBoundingClientRect().bottom) / 2 }; });
  assert.ok(rail.bottomGap < 24, 'usage sits at the bottom of the rail, beside the composer');
  assert.ok(Math.abs(rail.midCentre - rail.railMid) < 2, 'chats, folders and projects are centred in the rail');
  assert.equal(await page.locator('#railTop .rb').count(), 4, 'new chat, manage chats, find, settings');

  const first = await page.locator('.qf-row .t').first().textContent();
  await page.locator('.qf-row').first().hover();
  await page.locator('.qf-row').first().locator('[data-q="down"]').click();
  assert.equal(await page.locator('.qf-row .t').nth(1).textContent(), first, 'a queued prompt moves down');
  await page.locator('.qf-row').nth(1).dragTo(page.locator('.qf-row').nth(0));
  assert.equal(await page.locator('.qf-row .t').first().textContent(), first, 'and can be dragged back');

  const dot = await page.evaluate(() => { const f = document.querySelector('.tool-fold').getBoundingClientRect(); const d = document.querySelector('.pulse').getBoundingClientRect(); return Math.abs((d.left + d.width / 2) - (f.left + 1)); });
  assert.ok(dot <= 0.5, `the thinking dot is centred on the step bar (off by ${dot}px)`);

  await page.locator('#detailTrack').focus();
  await page.keyboard.press('ArrowDown');
  const work = page.locator('.turn-ai').filter({ has: page.locator('.tool-fold') }).last();
  assert.ok(await work.locator('.checklist').count() > 1);
  assert.equal(await work.locator('.checklist:visible').count(), 1, 'Clean shows the latest checklist');
  assert.equal(await work.locator('.think-flat').isVisible(), true, 'the thought after the update is visible');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.body.dataset.detail), '1');
  assert.equal(await page.locator('.tool-fold').isVisible(), false, 'level 1 hides the steps');

  await open('find');
  assert.match(await page.locator('#findCount').textContent(), /^1 of \d+$/);
  assert.equal(await page.locator('#findReplies').getAttribute('aria-pressed'), 'true');
  assert.ok(await page.locator('.ai-reply mark.fh').count() > 0);
  const replies = await page.locator('mark.fh').count();
  await page.locator('#findReplies').click();
  assert.ok(await page.locator('mark.fh').count() > replies);
  await open('composer');
  assert.equal(await page.locator('#modelPop').isVisible(), true);
  assert.match(await page.locator('#modelPop').textContent(), /Auto-Verify/);
  await page.keyboard.press('Escape');
  const quote = page.locator('button[data-quote-target]').first();
  const reply = await quote.getAttribute('data-quote-target');
  await quote.click();
  assert.equal(await page.locator('.quote-target').getAttribute('id'), reply);
  await open('empty');
  assert.equal(await page.locator('.empty-state .clanker-rig').count(), 1, 'the real Clanker rig on the start screen');
  for (const [view, text] of [['agents', 'Codebase Researcher'], ['loops', 'Pause and cancel run'], ['manage', 'Worktree per chat'], ['settings', 'Your CLIs'], ['voice', 'Dictation hotkey']]) {
    await open(view);
    assert.match(await page.locator('#sheet').textContent(), new RegExp(text), `${view} sheet`);
  }
  await page.locator('#settingsSearch').fill('telegram');
  assert.match(await page.locator('#settingsList').textContent(), /Remote · Telegram/, 'settings search spans every tab');
  // Parity with v0.2: Developer (agent terminal, settings file, Reset & repair), Skills, Plan mode, the Prism for Auto,
  // Markdown files and the hand-off line.
  await open('settings&tab=developer');
  assert.match(await page.locator('#sheet').textContent(), /Settings file[\s\S]*Reset & repair/);
  await page.locator('[data-rr="reset"]').click();
  assert.equal(await page.locator('[data-rr-confirm]').isVisible(), true, 'Reset asks first');
  await page.locator('[data-rr="reset-no"]').click();
  await page.locator('[data-rr="repair"]').click();
  await page.locator('[data-rr-status] .st.ok').waitFor();
  await open('settings&tab=skills');
  await page.locator('[data-skill-pin="ship-check"]').click();
  assert.ok(await page.locator('#composerBar [data-pin="skill:ship-check"]').count() > 0, 'pinning a skill puts it in the composer');
  await open('settings&tab=models');
  await page.locator('[data-fav-edit]').first().click();
  assert.equal(await page.locator('.fav-edit:visible').count(), 1, 'per-favorite reasoning, permissions and instructions');
  await open('composer');
  assert.ok(await page.locator('#modelPop .comp-pop-item[data-model-id="auto"] svg linearGradient').count() > 0, 'Auto uses the Prism');
  await page.keyboard.press('Escape');
  await page.locator('#plusBtn').click();
  assert.match(await page.locator('#plusPop').textContent(), /Plan mode/);
  await page.keyboard.press('Escape');
  await open('media');
  assert.match(await page.locator('[data-md-card] .md-doc h1').textContent(), /Release notes/);
  await page.locator('[data-md-view="source"]').click();
  assert.equal(await page.locator('[data-md-card] .md-src').isVisible(), true, 'Source toggle shows the numbered lines');
  await open('&scenario=radio');
  assert.ok(await page.locator('.handoff').count() > 0, 'a change of agent shows a hand-off line');
  assert.deepEqual(errors, []);
  console.log('atlas-v03-shell ok');
} finally {
  await browser?.close();
  server.kill();
}
