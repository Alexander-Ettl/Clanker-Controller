import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const TABS = ['accounts', 'models', 'routing', 'skills', 'look', 'chats', 'typing', 'voice', 'usage', 'safety', 'remote', 'developer'];
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [780, 980]) {
    const { page } = await openChat(browser, { width, height: 840, sidebar: true });
    const tops = new Set(), heights = new Set();
    for (const tab of TABS) {
      await page.evaluate((tab) => window.dispatchEvent(new MessageEvent('message', { data: { type: 'openSettings', tab } })), tab);
      await page.waitForTimeout(tops.size ? 150 : 500);
      const m = await page.evaluate(() => {
        const cs = document.querySelector('#settingsModal .cs');
        const nav = cs.querySelector(':scope > .cs-tabs');
        return { top: Math.round(nav.getBoundingClientRect().top * 2) / 2, heights: [...nav.querySelectorAll('.cs-tab')].map((t) => Math.round(t.getBoundingClientRect().height * 2) / 2) };
      });
      tops.add(m.top);
      m.heights.forEach((h) => heights.add(h));
    }
    assert.equal(tops.size, 1, `the rail must not move between tabs at ${width}px: ${[...tops]}`);
    assert.equal(heights.size, 1, `every rail row must be the same height at ${width}px: ${[...heights]}`);
  }
  console.log('Settings rail stays put and rows are equal across tabs.');
} finally { await browser.close(); }
