// Visual & functional verification for narrow Settings two-column icon rail + hover tooltip.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['light', 'dark']) {
    for (const width of [480, 380]) {
      const { page, problems } = await openChat(browser, { width, height: 820, sidebar: false });
      if (theme === 'light') {
        await page.evaluate(() => {
          document.body.classList.remove('vscode-dark');
          document.body.classList.add('vscode-light');
        });
      }
      const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
      await send({ type: 'openSettings', tab: 'accounts' });
      await send({
        type: 'cliConnections',
        setupNeeded: false,
        checking: false,
        providers: {
          claude: { enabled: true, installed: true, auth: 'connected', note: '' },
          codex: { enabled: true, installed: true, auth: 'connected', note: '' },
          gemini: { enabled: true, installed: true, auth: 'connected', note: '' },
          copilot: { enabled: true, installed: true, auth: 'connected', note: '' },
        },
      });
      await send({ type: 'skillsList', skills: Array.from({ length: 12 }, (_, i) => ({ name: `skill-${i}`, description: 'Demo skill', path: `/skills/${i}` })) });
      await page.waitForTimeout(240);

      // 1. Two-column narrow layout: search spans top, vertical icon rail on left, active settings pane on right.
      const layout = await page.evaluate(() => {
        const sheet = document.querySelector('#settingsModal .fs-modal-sheet');
        const search = sheet.querySelector('.cs-settings-search').getBoundingClientRect();
        const nav = sheet.querySelector('.cs-tabs').getBoundingClientRect();
        const pane = sheet.querySelector('.cs-pane:not([hidden])').getBoundingClientRect();
        const firstTab = sheet.querySelector('.cs-tab[data-tab="accounts"]');
        const secondTab = sheet.querySelector('.cs-tab[data-tab="models"]');
        const r1 = firstTab.getBoundingClientRect();
        const r2 = secondTab.getBoundingClientRect();
        const iconRect = firstTab.querySelector('.cs-tab-icon').getBoundingClientRect();
        const copyDisplay = getComputedStyle(firstTab.querySelector('.cs-tab-copy')).display;
        return {
          sheetWidth: Math.round(sheet.clientWidth),
          searchAboveNav: search.bottom <= nav.top + 2,
          searchAbovePane: search.bottom <= pane.top + 2,
          sideBySide: nav.right < pane.left,
          verticalTabs: r2.top > r1.top + 10 && Math.abs(r2.left - r1.left) <= 1,
          iconVisible: iconRect.width >= 20 && iconRect.height >= 20,
          copyHidden: copyDisplay === 'none',
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });
      assert.equal(layout.searchAboveNav, true, `${theme} ${width}px: search bar sits above icon rail`);
      assert.equal(layout.searchAbovePane, true, `${theme} ${width}px: search bar sits above settings pane`);
      assert.equal(layout.sideBySide, true, `${theme} ${width}px: icon rail and settings pane stay two-column`);
      assert.equal(layout.verticalTabs, true, `${theme} ${width}px: tabs stack vertically in left column`);
      assert.equal(layout.iconVisible, true, `${theme} ${width}px: tab icons remain visible`);
      assert.equal(layout.copyHidden, true, `${theme} ${width}px: tab text names hide in narrow icon rail`);
      assert.equal(layout.overflowX, false, `${theme} ${width}px: zero horizontal overflow`);

      // 2. Hovering an icon reveals the floating tooltip cleanly to the right of the icon rail.
      const skillsTab = page.locator('#settingsModal .cs-tab[data-tab="skills"]');
      await skillsTab.hover();
      await page.waitForTimeout(140);
      const tipCheck = await page.evaluate(() => {
        const tip = document.querySelector('#settingsModal .cs-tab-tip');
        const tab = document.querySelector('#settingsModal .cs-tab[data-tab="skills"]');
        const tr = tab.getBoundingClientRect();
        const pr = tip.getBoundingClientRect();
        return {
          hidden: tip.hidden,
          text: tip.textContent.trim(),
          rightOfTab: pr.left >= tr.right,
          verticallyAligned: Math.abs((pr.top + pr.height / 2) - (tr.top + tr.height / 2)) <= 3,
          inViewport: pr.right <= window.innerWidth && pr.top >= 0 && pr.bottom <= window.innerHeight,
        };
      });
      assert.equal(tipCheck.hidden, false, `${theme} ${width}px: hover tooltip appears`);
      assert.match(tipCheck.text, /Skills/, `${theme} ${width}px: tooltip shows hovered tab name`);
      assert.equal(tipCheck.rightOfTab, true, `${theme} ${width}px: tooltip sits cleanly to the right of icon rail`);
      assert.equal(tipCheck.verticallyAligned, true, `${theme} ${width}px: tooltip centers vertically on icon`);
      assert.equal(tipCheck.inViewport, true, `${theme} ${width}px: tooltip stays inside viewport`);

      if (width === 480) {
        const sheetBox = await page.locator('#settingsModal .fs-modal-sheet').boundingBox();
        await page.screenshot({
          path: path.join(outDir, `settings-narrow-rail-${theme}.png`),
          clip: {
            x: Math.max(0, Math.floor(sheetBox.x)),
            y: Math.max(0, Math.floor(sheetBox.y)),
            width: Math.min(width - Math.max(0, Math.floor(sheetBox.x)), Math.ceil(sheetBox.width)),
            height: Math.min(640, Math.ceil(sheetBox.height)),
          },
        });
      }

      // 3. Clicking a tab switches the right-hand pane cleanly and dismisses hover tooltip.
      await skillsTab.click();
      await page.waitForTimeout(160);
      assert.equal(await page.locator('#settingsModal .cs-pane[data-pane="skills"]').isVisible(), true, `${theme} ${width}px: clicking icon opens pane`);
      assert.equal(await page.locator('#settingsModal .cs-pane[data-pane="accounts"]').isHidden(), true, `${theme} ${width}px: previous pane hides`);

      assert.deepEqual(problems.filter(p => p.kind === 'page-error'), [], `${theme} ${width}px: no page errors`);
      await page.close();
    }
  }

  // 4. Wide width (780px): full labels visible and hover tooltip stays hidden.
  const { page: widePage, problems: wideProblems } = await openChat(browser, { width: 780, height: 820, sidebar: false });
  await widePage.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'openSettings', tab: 'accounts' } })));
  await widePage.waitForTimeout(220);
  await widePage.locator('#settingsModal .cs-tab[data-tab="skills"]').hover();
  await widePage.waitForTimeout(120);
  const wideCheck = await widePage.evaluate(() => ({
    copyVisible: getComputedStyle(document.querySelector('#settingsModal .cs-tab[data-tab="skills"] .cs-tab-copy')).display !== 'none',
    tipHidden: document.querySelector('#settingsModal .cs-tab-tip').hidden,
  }));
  assert.equal(wideCheck.copyVisible, true, 'wide: full tab names stay visible');
  assert.equal(wideCheck.tipHidden, true, 'wide: narrow hover tooltip stays hidden');
  assert.deepEqual(wideProblems.filter(p => p.kind === 'page-error'), []);
  await widePage.close();

  console.log('Narrow settings icon-rail two-column layout & hover tooltips passed (light/dark, 480px/380px/780px).');
} finally {
  await browser.close();
}
