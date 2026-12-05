import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

// The composer is a taskbar: + and send are fixed, the pinned tools scroll between them, and the + menu lists everything with
// a pin per row. Pins persist through the host (setComposerLayout); an unpinned control still works from the menu.
const outDir = path.resolve(process.argv[2] || 'out/ui-review/composer-pins');
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 560, height: 720 });
  const send = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
  const lastLayout = () => page.evaluate(() => window.sent.findLast(m => m.type === 'setComposerLayout')?.layout);
  const shown = () => page.evaluate(() => [...document.querySelectorAll('.composer-tools [data-pin]')]
    .filter(el => el.offsetParent).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map(el => el.dataset.pin));
  const skill = (name, extra = {}) => ({ name, description: `${name} skill`, scope: 'global', providers: ['claude'], calls: [{ command: `/${name}` }], iconSvg: '', ...extra });

  await send({ type: 'chatLoaded', chat: { id: 'pins', messages: [] } });
  await send({ type: 'skills', skills: [skill('web-frontend-design', { iconSvg: '<svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12"/></svg>', iconSource: 'default' }), skill('anki-deck-builder'), skill('ponytail')], favorites: [], extensions: { mcps: [], plugins: [] } });
  await send({ type: 'composerLayout', layout: { pins: ['model', 'mic'], showSkillNames: false } });
  assert.deepEqual(await shown(), ['model', 'mic'], 'only the pinned controls sit in the bar');
  for (const id of ['#permBtn', '#scheduleBtn', '#polishBtn']) assert.equal(await page.locator(id).isVisible(), false, `${id} is unpinned`);

  // The + menu: every control, action and skill, each with a pin; pinning keeps the menu open and updates the bar at once.
  await page.locator('#attachBtn').click();
  await page.locator('#plusMenu.is-open').waitFor();
  await page.waitForTimeout(450);
  const heads = await page.locator('#plusMenu .model-group-head > span:first-child').allTextContents();
  assert.deepEqual(heads, ['Composer', 'Attach & CLI tools', 'Skills']);
  assert.equal(await page.locator('#plusMenu .plus-row').count(), 7 + 7 + 3, 'controls, actions and skills are all listed');
  assert.equal(await page.locator('#plusMenu .plus-row .plus-pin').count(), 16, 'every row has a pin');
  assert.equal(await page.locator('#plusMenu .plus-option-hint').count(), 0, 'the pins replace the old hints');
  const permPin = page.locator('#plusMenu .plus-pin[data-pin="perm"]');
  assert.equal(await permPin.getAttribute('aria-pressed'), 'false');
  await permPin.click();
  assert.equal(await page.locator('#plusMenu').evaluate(el => el.classList.contains('is-open')), true, 'the menu stays open');
  assert.equal(await permPin.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await shown(), ['model', 'mic', 'perm']);
  assert.deepEqual((await lastLayout()).pins, ['model', 'mic', 'perm'], 'the host is told, so it persists');
  await page.locator('#plusMenu .plus-pin[data-pin="skill:anki-deck-builder"]').click();
  await page.locator('#plusMenu .plus-pin[data-pin="skill:web-frontend-design"]').click();
  await page.locator('#plusMenu .plus-pin[data-pin="mic"]').click(); // unpin
  assert.deepEqual(await shown(), ['model', 'perm', 'skill:anki-deck-builder', 'skill:web-frontend-design']);
  await page.locator('#plusMenu').screenshot({ path: path.join(outDir, 'plus-menu.png') });

  // Keyboard: → reaches a row's pin, Enter toggles it, ↓ walks on.
  await page.locator('#plusMenu .plus-option[data-plus-action="files"]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.pin), 'files');
  await page.keyboard.press('Enter');
  assert.ok((await shown()).includes('files'));
  await page.keyboard.press('Enter');
  assert.ok(!(await shown()).includes('files'));
  await page.keyboard.press('Escape');

  // A skill without an icon shows its abbreviation; the full name is its tooltip; clicking attaches it to the draft.
  const anki = page.locator('.composer-skill[data-pin="skill:anki-deck-builder"]');
  assert.equal(await anki.locator('.skill-mark.is-monogram').textContent(), 'AD');
  // Kinds at a glance: a skill sits in its tile whatever its icon; MCP and plugin actions get their own tiles; tools stay bare.
  assert.equal(await anki.locator('.kind-tile[data-kind="skill"]').count(), 1);
  assert.equal(await page.locator('.composer-skill[data-pin="skill:web-frontend-design"] .kind-tile[data-kind="skill"] svg').count(), 1, 'an icon skill is tiled too');
  assert.match(await anki.getAttribute('title'), /^Skill · anki-deck-builder/);
  assert.match(await anki.getAttribute('title'), /anki-deck-builder/);
  await anki.click();
  assert.equal(await anki.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.compose-row .skill-chip .attachment-name').textContent(), 'anki-deck-builder');
  assert.equal(await page.locator('.composer-skill[data-pin="skill:web-frontend-design"] .skill-mark svg').count(), 1, 'a skill with an icon draws it');

  // Unpinned controls keep working from the menu: Permissions opens its picker over +.
  await page.locator('#attachBtn').click();
  await page.locator('#plusMenu [data-plus-control="model"]').waitFor();
  await page.locator('#plusMenu .plus-pin[data-pin="perm"]').click(); // unpin again
  await page.locator('#plusMenu [data-plus-control="perm"]').click();
  await page.locator('#permMenu.is-open').waitFor();
  await page.keyboard.press('Escape');

  // A live control shows while it is live, even unpinned: dictation.
  assert.equal(await page.locator('#micBtn').isVisible(), false);
  await send({ type: 'micState', state: 'recording' });
  assert.equal(await page.locator('#micBtn').isVisible(), true, 'recording shows the microphone');
  await send({ type: 'micState', state: 'idle' });
  assert.equal(await page.locator('#micBtn').isVisible(), false);

  // Names on: icon and name; reorder with Alt+← and by dragging.
  await send({ type: 'composerLayout', layout: { pins: ['model', 'skill:anki-deck-builder', 'skill:web-frontend-design', 'mic'], showSkillNames: true } });
  assert.equal(await anki.locator('.composer-skill-name').isVisible(), true);
  await page.locator('#micBtn').focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await page.waitForTimeout(300); // the neighbours glide into place
  assert.deepEqual(await shown(), ['model', 'skill:anki-deck-builder', 'mic', 'skill:web-frontend-design']);
  assert.deepEqual((await lastLayout()).pins, ['model', 'skill:anki-deck-builder', 'mic', 'skill:web-frontend-design']);
  const from = await page.locator('.composer-skill[data-pin="skill:web-frontend-design"]').boundingBox();
  const to = await page.locator('#modelPill').boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 8; i += 1) await page.mouse.move(from.x + (to.x + 4 - from.x) * i / 8, from.y + from.height / 2);
  await page.mouse.up();
  await page.waitForTimeout(300);
  assert.deepEqual(await shown(), ['skill:web-frontend-design', 'model', 'skill:anki-deck-builder', 'mic'], 'dragged to the front');
  assert.deepEqual((await lastLayout()).pins, ['skill:web-frontend-design', 'model', 'skill:anki-deck-builder', 'mic']);
  assert.equal(await page.locator('.compose-row .skill-chip').count(), 1, 'the drop is not a click: nothing else was attached');
  await page.locator('.composer').screenshot({ path: path.join(outDir, 'names.png') });

  // Two ends, like a desktop taskbar: drag dictate across the gap and it sticks next to send.
  await send({ type: 'composerLayout', layout: { pins: ['model', 'perm', 'mic'], pinsRight: [], showSkillNames: false } });
  const side = () => page.evaluate(() => ({
    left: [...document.querySelector('.composer-tools:not(.composer-tools-end)').children].filter(el => el.dataset.pin && el.offsetParent).map(el => el.dataset.pin),
    right: [...document.querySelector('.composer-tools-end').children].filter(el => el.dataset.pin && el.offsetParent).map(el => el.dataset.pin),
  }));
  const mic = await page.locator('#micBtn').boundingBox();
  const sendBox = await page.locator('.composer-actions').boundingBox();
  await page.mouse.move(mic.x + mic.width / 2, mic.y + mic.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i += 1) await page.mouse.move(mic.x + (sendBox.x - 12 - mic.x) * i / 10, mic.y + mic.height / 2);
  await page.locator('.composer-bar').screenshot({ path: path.join(outDir, 'drop-slot.png') });
  await page.mouse.up();
  await page.waitForTimeout(300);
  assert.deepEqual(await side(), { left: ['model', 'perm'], right: ['mic'] }, 'dictate moved to the right end');
  assert.deepEqual(await lastLayout(), { pins: ['model', 'perm'], pinsRight: ['mic'], showSkillNames: false });
  const gap = await page.evaluate(() => document.querySelector('.composer-actions').getBoundingClientRect().left - document.getElementById('micBtn').getBoundingClientRect().right);
  assert.ok(gap >= 0 && gap <= 6, `dictate sits right next to send (${gap}px)`);
  await page.locator('.composer-bar').screenshot({ path: path.join(outDir, 'two-ends.png') });
  // Alt+← from the first item on the right end crosses back to the left end, and Alt+→ returns it.
  await page.locator('#permBtn').focus();
  await page.keyboard.press('Alt+ArrowRight');
  await page.waitForTimeout(300);
  assert.deepEqual(await side(), { left: ['model'], right: ['perm', 'mic'] });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'permBtn', 'focus stays on the moved item');
  await page.keyboard.press('Alt+ArrowLeft');
  await page.waitForTimeout(300);
  assert.deepEqual(await side(), { left: ['model', 'perm'], right: ['mic'] });
  // Pinning from the + menu adds to the left end; the right end keeps its place.
  await page.locator('#attachBtn').click();
  await page.locator('#plusMenu .plus-pin[data-pin="polish"]').click();
  await page.keyboard.press('Escape');
  assert.deepEqual(await side(), { left: ['model', 'perm', 'polish'], right: ['mic'] });

  // Everything pinned: one line, the composer no wider, the model name stays visible, the strip scrolls; + and send stay put.
  await page.locator('#promptInput').focus();
  const composerWidth = (await page.locator('.composer').boundingBox()).width;
  await send({ type: 'composerLayout', layout: { pins: ['model', 'skill:anki-deck-builder', 'skill:web-frontend-design', 'skill:ponytail', 'agents', 'perm', 'files', 'addMcp', 'extensions', 'worktree', 'manageSkills'], pinsRight: ['polish', 'schedule', 'mic'], showSkillNames: true } });
  await page.waitForTimeout(300); // the bar settles its fit steps
  await page.evaluate(() => { const s = document.querySelector('.composer-tools:not(.composer-tools-end)'); if (s) { s.scrollLeft = 0; s.dispatchEvent(new Event('scroll')); } });
  await page.waitForTimeout(50);
  const modelVisible = await page.locator('.model-picker-label').evaluate(el => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0);
  assert.equal(modelVisible, true, 'the selected model name stays visible even when many pins overflow the bar');
  await page.locator('.composer').screenshot({ path: path.join(outDir, 'crowded-model-visible.png') });
  const full = await page.evaluate(() => {
    const strip = document.querySelector('.composer-tools:not(.composer-tools-end)');
    const box = el => el.getBoundingClientRect();
    const items = [...strip.querySelectorAll('[data-pin]')].filter(el => el.offsetParent).map(box);
    return { scrolls: strip.scrollWidth > strip.clientWidth + 1, rows: new Set(items.map(b => Math.round((b.top + b.bottom) / 2))).size, fade: strip.classList.contains('fade-end'), composer: box(document.querySelector('.composer')).width, plus: box(document.getElementById('attachBtn')).left, send: box(document.querySelector('.composer-actions')).right };
  });
  assert.ok(full.scrolls && full.fade, 'the strip scrolls, fading at its end');
  assert.equal(full.rows, 1, 'no wrapping');
  assert.equal(Math.round(full.composer), Math.round(composerWidth), 'pins never widen the composer');
  await page.locator('.composer-tools:not(.composer-tools-end)').hover();
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(100);
  assert.ok(await page.locator('.composer-tools:not(.composer-tools-end)').evaluate(el => el.scrollLeft > 0 && el.classList.contains('fade-start')), 'the wheel scrolls it sideways');
  const after = await page.evaluate(() => ({ plus: document.getElementById('attachBtn').getBoundingClientRect().left, send: document.querySelector('.composer-actions').getBoundingClientRect().right }));
  assert.deepEqual(after, { plus: full.plus, send: full.send }, '+ and send do not move');
  await page.locator('.composer').screenshot({ path: path.join(outDir, 'scrolling.png') });

  // Nothing pinned: + and send alone.
  await send({ type: 'composerLayout', layout: { pins: [], showSkillNames: false } });
  assert.deepEqual(await shown(), []);
  await page.locator('.composer').screenshot({ path: path.join(outDir, 'minimal.png') });

  // Very narrow: the strip folds away, + and send remain.
  await send({ type: 'composerLayout', layout: { pins: ['model', 'mic'], showSkillNames: false } });
  await page.setViewportSize({ width: 120, height: 720 });
  await page.waitForTimeout(200);
  const narrow = await page.evaluate(() => ({ collapsed: document.querySelector('.composer').classList.contains('strip-collapsed'), plus: document.getElementById('attachBtn').getBoundingClientRect().width > 0, send: document.querySelector('.composer-actions').getBoundingClientRect().width > 0 }));
  assert.deepEqual(narrow, { collapsed: true, plus: true, send: true });

  // Deleted/unknown pinned skills vanish from the composer bar immediately when the skill catalog updates,
  // and renamed skills replace the old pin in-place (plus keep + menu counts in sync).
  await page.setViewportSize({ width: 560, height: 720 });
  const frontendSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9.5 4v16"/><path d="M13 8.5h5"/><rect x="13" y="13" width="5.5" height="3.5" rx="1.4"/></svg>';
  const shieldSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6l-7-3z"/><path d="m9 12 2 2 4-4"/></svg>';
  const councilSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="2.5"/><path d="M7.5 18v-1a4.5 4.5 0 0 1 9 0v1"/><circle cx="5.5" cy="10" r="1.8"/><circle cx="18.5" cy="10" r="1.8"/></svg>';
  await send({ type: 'composerLayout', layout: { pins: ['model', 'skill:ship-check', 'skill:web-frontend-design', 'skill:council', 'skill:2d-visual-design'], pinsRight: ['mic'], showSkillNames: false } });
  await send({
    type: 'skills',
    skills: [
      skill('ship-check', { iconSvg: shieldSvg, iconSource: 'default' }),
      skill('council', { iconSvg: councilSvg, iconSource: 'default' }),
      skill('2d-visual-design', { iconSvg: frontendSvg, iconSource: 'default' }),
    ],
    favorites: [],
    extensions: { mcps: [], plugins: [] },
  });
  assert.deepEqual(await shown(), ['model', 'skill:ship-check', 'skill:council', 'skill:2d-visual-design', 'mic'], 'unknown/deleted web-frontend-design pin disappears immediately');
  assert.equal(await page.locator('.composer-skill[data-pin="skill:web-frontend-design"]').count(), 0, 'no ghost WF button remains in DOM');
  const reqCountBefore = await page.evaluate(() => window.sent.filter(m => m.type === 'requestSkills').length);
  await page.locator('#attachBtn').click();
  await page.locator('#plusMenu.is-open').waitFor();
  const reqCountAfter = await page.evaluate(() => window.sent.filter(m => m.type === 'requestSkills').length);
  assert.equal(reqCountAfter, reqCountBefore + 1, 'opening + menu refreshes skills in the background');
  const skillCountMeta = await page.locator('#plusMenu .model-group').nth(2).locator('.model-group-quota').textContent();
  assert.equal(skillCountMeta, '3 pinned', '+ menu pinned count matches the 3 skill pins on the bar');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  await page.locator('.composer-bar').screenshot({ path: path.join(outDir, 'deleted-skill-cleaned.png') });

  // Renaming an attached & pinned skill updates both the bar slot and the attached chip cleanly.
  await page.locator('.composer-skill[data-pin="skill:council"]').click();
  assert.equal(await page.locator('.compose-row .skill-chip .attachment-name').last().textContent(), 'council');
  await send({ type: 'composerLayout', layout: { pins: ['model', 'skill:ship-check', 'skill:review-council', 'skill:2d-visual-design'], pinsRight: ['mic'], showSkillNames: false } });
  await send({
    type: 'skills',
    skills: [
      skill('ship-check', { iconSvg: shieldSvg, iconSource: 'default' }),
      skill('review-council', { iconSvg: councilSvg, iconSource: 'default' }),
      skill('2d-visual-design', { iconSvg: frontendSvg, iconSource: 'default' }),
    ],
    renamedSkills: { council: 'review-council' },
    favorites: [],
    extensions: { mcps: [], plugins: [] },
  });
  assert.deepEqual(await shown(), ['model', 'skill:ship-check', 'skill:review-council', 'skill:2d-visual-design', 'mic'], 'renamed skill takes the exact slot');
  assert.equal(await page.locator('.compose-row .skill-chip .attachment-name').last().textContent(), 'review-council', 'attached draft chip follows rename');

  assert.deepEqual(problems, [], 'no page errors');
  console.log(`composer-pins ok (${outDir})`);
} finally { await browser.close(); }
