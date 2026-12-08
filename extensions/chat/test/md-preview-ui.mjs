import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

// A .md attachment opens formatted (headings, bold, tables, code); "Source" shows the numbered lines.
const shots = path.resolve(fileURLToPath(new URL('../../../out/ui-review/', import.meta.url)));
fs.mkdirSync(shots, { recursive: true });
const MD = '# Agent Handoff Specification\n\n**Last Verified:** December 1, 2026\n\n---\n\n## 1. Overview\n\nUse a **two-tier** strategy with `code`:\n\n1. **Tier 1** — hubs\n2. **Tier 2** — feeds\n\n| Hub | Endpoint | Cadence |\n| :--- | :--- | :--- |\n| **BenchLeader** | `https://www.benchleader.com/data.json` | Hourly |\n| **llm.ing** | `https://llm.ing/benchmarks` | Daily |\n\n<script>unsafe()</script>\n';
const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 900, height: 760 });
    if (theme === 'light') await page.evaluate(() => document.body.classList.add('vscode-light'));
    await page.evaluate((text) => {
      const file = { name: 'spec.md', path: 'spec.md', size: text.length, uri: `data:text/markdown;base64,${btoa(unescape(encodeURIComponent(text)))}` };
      const post = (data) => window.dispatchEvent(new MessageEvent('message', { data }));
      post({ type: 'userMessage', text: 'Spec', files: [file] });
      post({ type: 'attachmentSaved', attachment: file });
    }, MD);
    await page.locator('.msg-attachments .attachment-chip').first().click();
    await page.waitForSelector('.doc-md h1');
    assert.equal(await page.locator('.doc-md table').count(), 1);
    assert.equal(await page.locator('.doc-md strong').count() > 0, true);
    assert.equal(await page.locator('.doc-md script').count(), 0);
    assert.equal(await page.locator('.doc-code').count(), 0);
    await page.locator('.doc-preview').first().screenshot({ path: path.join(shots, `md-preview-${theme}.png`) });
    await page.getByRole('button', { name: 'Source', exact: true }).click();
    assert.equal(await page.locator('.doc-line').count() > 10, true);
    assert.equal(await page.locator('.doc-md').count(), 0);
    if (theme === 'dark') await page.locator('.doc-preview').first().screenshot({ path: path.join(shots, 'md-preview-source.png') });
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('md-preview-ui ok');
} finally { await browser.close(); }
