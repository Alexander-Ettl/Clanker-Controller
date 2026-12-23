// Playwright visual & functional verification for Native GitHub Stage (with Select-to-Quote)
// and Big-Screen CAD Stage webviews in both dark and light themes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const { renderGithubStageHtml, renderCadStageHtml } = require('../lib/stage-manager.ts');
const { SLICER_ICONS } = require('../lib/slicer.ts');

const outDir = path.resolve(process.env.CLANKER_STAGE_SCREENSHOTS || 'out/ui-review/stage');
fs.mkdirSync(outDir, { recursive: true });

const SAMPLE_ITEMS = [
  {
    kind: 'pr', number: 1, title: 'vscode and linux support', state: 'MERGED', author: 'fixture-reviewer',
    headRefName: 'vscode-and-linux-support', baseRefName: 'main', additions: 223, deletions: 2, changedFiles: 5,
    url: 'https://review.example.invalid/atlas-fixture/pull/1',
  },
  {
    kind: 'pr', number: 3, title: 'add light theme, follow theme of IDE', state: 'MERGED', author: 'fixture-reviewer',
    headRefName: 'light-theme', baseRefName: 'main', additions: 622, deletions: 474, changedFiles: 9,
    url: 'https://review.example.invalid/atlas-fixture/pull/3',
  },
  {
    kind: 'issue', number: 17, title: 'enhance wording for running prompt', state: 'OPEN', author: 'fixture-reviewer',
    url: 'https://review.example.invalid/atlas-fixture/issues/17',
    body: 'Instead of only showing "Thinking", rotate friendly running verbs while waiting for the model.',
  },
];
const SAMPLE_DETAIL = {
  ...SAMPLE_ITEMS[1],
  body: 'Adds full VS Code light theme parity so Clanker Controller adapts cleanly to both dark and light IDE surfaces.\n\nIncludes contrast fixes for cards, buttons, and subtle dividers.',
  labels: ['ui', 'theme'],
  checks: [{ name: 'CI / check & test', conclusion: 'SUCCESS' }, { name: 'typecheck', conclusion: 'SUCCESS' }],
  files: [
    { path: 'extensions/chat/media/style.css', additions: 410, deletions: 320 },
    { path: 'extensions/chat/media/settings.css', additions: 142, deletions: 98 },
    { path: 'extensions/chat/media/main.js', additions: 70, deletions: 56 },
  ],
  comments: [
    { author: 'fixture-reviewer', createdAt: '2026-12-01T10:15:00Z', body: 'Tested in VS Code Light Modern and Light High Contrast — cards and buttons look crisp.' },
    { author: 'fixture-owner', createdAt: '2026-12-01T11:40:00Z', body: 'Merged! Love how clean the light surfaces feel now.' },
  ],
  diff: 'diff --git a/extensions/chat/media/style.css b/extensions/chat/media/style.css\n@@ -12,2 +12,4 @@\n+body.vscode-light { --chat-bg: #f6f6f7; }',
};
const SAMPLE_RELEASES = [
  { kind: 'release', tagName: 'v0.5.2', name: 'Clanker Controller v0.5.2', isLatest: true, publishedAt: '2026-12-06T18:00:00Z', body: 'Live CAD previews, multi-vendor councils, and faster streaming.' },
];

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width: 880, height: 640 } });
    const postedMessages = [];
    await page.exposeFunction('__recordPostMessage', (m) => postedMessages.push(m));
    await page.addInitScript(() => {
      window.acquireVsCodeApi = () => ({ postMessage: (m) => window.__recordPostMessage(m) });
    });
    await page.goto('about:blank');
    const html = renderGithubStageHtml({
      repoName: 'example-org/atlas-fixture',
      items: SAMPLE_ITEMS,
      releases: SAMPLE_RELEASES,
      selectedDetail: SAMPLE_DETAIL,
      activeTab: 'prs',
    });
    await page.setContent(html, { waitUntil: 'load' });
    if (theme === 'light') await page.evaluate(() => document.body.classList.add('vscode-light'));
    await page.waitForTimeout(80);

    // Programmatically select a sentence inside the PR comment and verify the floating "Quote to Clanker" bar appears!
    await page.evaluate(() => {
      const commentBody = document.querySelectorAll('.gh-comment-body')[1] || document.querySelector('.gh-comment-body');
      commentBody.scrollIntoView({ block: 'center' });
      const walker = document.createTreeWalker(commentBody, NodeFilter.SHOW_TEXT);
      const textNode = walker.nextNode();
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, Math.min(48, textNode.textContent.length));
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.querySelector('#ghDetail').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await page.waitForTimeout(60);
    const popVisible = await page.locator('#ghQuotePop').isVisible();
    assert.equal(popVisible, true, `${theme}: floating Quote to Clanker pill appears on selection`);

    await page.screenshot({ path: path.join(outDir, `github-stage-${theme}.png`) });

    // Click "Quote to Clanker" and verify exact postMessage payload!
    await page.locator('#ghQuotePop').click();
    await page.waitForTimeout(40);
    const posted = postedMessages.at(-1);
    assert.equal(posted.type, 'quoteToChat');
    assert.equal(posted.sourceLabel, 'PR #3');
    assert.match(posted.text, /Tested in VS Code Light Modern/);

    // Switch to Releases tab and verify release list renders cleanly.
    await page.locator('.gh-tab[data-tab="releases"]').click();
    assert.match(await page.locator('#ghList').innerText(), /v0\.5\.2/);

    // Also render CAD Stage shell check (no script errors, crisp header + action buttons + slicer handoff).
    const cadHtml = renderCadStageHtml({
      model: { name: 'enclosure_v4.3mf', filePath: '/tmp/enclosure_v4.3mf', ext: '3mf', uri: 'data:text/plain;base64,QUFB' },
      slicers: [
        { id: 'bambu-studio', label: 'Bambu Studio', icon: SLICER_ICONS['bambu-studio'] },
        { id: 'orcaslicer', label: 'OrcaSlicer', icon: SLICER_ICONS.orcaslicer },
      ],
      revision: 3,
    });
    await page.goto('about:blank');
    await page.setContent(cadHtml, { waitUntil: 'load' });
    if (theme === 'light') await page.evaluate(() => document.body.classList.add('vscode-light'));
    assert.equal(await page.locator('#cadStageTitle').textContent(), 'enclosure_v4.3mf');
    assert.equal(await page.locator('#cadStageRev').textContent(), 'rev 3');
    assert.deepEqual(await page.locator('#cadStageSlicers button').allTextContents(), ['Open in Bambu Studio', 'Open in OrcaSlicer']);
    assert.equal(await page.locator('#cadStageSlicers button svg').count(), 2, 'each slicer button renders its official SVG');
    await page.locator('#cadStageSlicers button[data-slicer="bambu-studio"]').click();
    assert.ok(postedMessages.some((m) => m?.type === 'openInSlicer' && m.path === '/tmp/enclosure_v4.3mf' && m.slicer === 'bambu-studio'), 'Stage slicer button posts openInSlicer');
    await page.evaluate(() => {
      const btn = document.querySelector('#cadStageSlicers button[data-slicer="bambu-studio"]') as HTMLButtonElement | null;
      const lbl = btn?.querySelector('span:last-child');
      if (btn) btn.disabled = false;
      if (lbl) lbl.textContent = 'Open in Bambu Studio';
    });
    await page.screenshot({ path: path.join(outDir, `cad-stage-${theme}.png`) });

    await page.close();
  }
  console.log('stage-ui ok');
} finally {
  await browser.close();
}
