import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve(fileURLToPath(new URL('../out/ui-review/inline-file-baseline', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width: 780, height: 320, scale: 2, realTime: true });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }
    const emit = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await emit({
      type: 'chatLoaded',
      chat: {
        id: `baseline-${theme}`,
        modelId: 'auto',
        messages: [
          {
            role: 'assistant',
            text: 'I designed the new Dark-Mode Table IDE screen ([code.html](./code.html)) showing `billing-api` with [ledger.ts](./ledger.ts) unified diff hunks, an integrated terminal, [.env](./.env) context lockout, and [API docs](https://example.com/docs) inline.',
          },
        ],
      },
    });

    await page.locator('.msg-body .file-badge').first().waitFor({ state: 'visible' });
    await page.waitForTimeout(150);

    const metrics = await page.evaluate(() => {
      const p = document.querySelector('.msg-body p');
      // Find plain text node right after the first file-badge ("showing") to measure reference line baseline
      const badges = [...p.querySelectorAll('.file-badge')];
      const link = p.querySelector('a[data-external-url]');
      const textTop = (node) => {
        const r = document.createRange();
        r.selectNodeContents(node);
        return r.getBoundingClientRect();
      };
      const results = [];
      for (const b of badges) {
        const lbl = b.querySelector('.file-badge-label') || b.querySelector('span:not(.editor-file-icon)');
        const lblRect = textTop(lbl);
        // Find adjacent text node on the same line (previousSibling or nextSibling)
        const sib = b.nextSibling && b.nextSibling.nodeType === Node.TEXT_NODE && b.nextSibling.textContent.trim()
          ? b.nextSibling
          : b.previousSibling;
        const sibRange = document.createRange();
        const txt = sib.textContent || '';
        const idx = txt.search(/\S/);
        sibRange.setStart(sib, Math.max(0, idx));
        sibRange.setEnd(sib, Math.min(txt.length, Math.max(0, idx) + 4));
        const refRect = sibRange.getBoundingClientRect();
        results.push({
          label: lbl.textContent,
          display: getComputedStyle(b).display,
          deltaY: +(lblRect.top - refRect.top).toFixed(2),
          lblTop: +lblRect.top.toFixed(2),
          refTop: +refRect.top.toFixed(2),
        });
      }
      let linkDelta = 0;
      if (link && link.previousSibling) {
        const lr = textTop(link);
        const sr = document.createRange();
        const t = link.previousSibling.textContent || '';
        const i = t.search(/\S/);
        sr.setStart(link.previousSibling, Math.max(0, i));
        sr.setEnd(link.previousSibling, Math.min(t.length, Math.max(0, i) + 3));
        linkDelta = +(lr.top - sr.getBoundingClientRect().top).toFixed(2);
      }
      const pRect = p.getBoundingClientRect();
      return { results, linkDelta, box: { x: pRect.left, y: pRect.top, w: pRect.width, h: pRect.height } };
    });

    for (const item of metrics.results) {
      assert.equal(item.display, 'inline', `${theme} ${item.label}: display must be inline`);
      assert.ok(Math.abs(item.deltaY) <= 0.5, `${theme} ${item.label}: baseline aligned (deltaY=${item.deltaY}px)`);
    }
    assert.ok(Math.abs(metrics.linkDelta) <= 0.5, `${theme} link: baseline aligned (deltaY=${metrics.linkDelta}px)`);

    await page.screenshot({
      path: path.join(outDir, `inline-baseline-${theme}.png`),
      clip: {
        x: Math.max(0, Math.floor(metrics.box.x - 14)),
        y: Math.max(0, Math.floor(metrics.box.y - 10)),
        width: Math.ceil(metrics.box.w + 28),
        height: Math.ceil(metrics.box.h + 20),
      },
    });

    assert.deepEqual(problems, [], `no page/console errors in ${theme}`);
    console.log(`inline-file-baseline (${theme}): PASS`, metrics.results);
    await page.close();
  }
} finally {
  await browser.close();
}
