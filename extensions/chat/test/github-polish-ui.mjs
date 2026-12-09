// Visual + behavioral verification for:
// 1. Refined PR/Issue hover card (light & dark)
// 2. Inspect modal matching Open in Stage layout at modal scale (with Markdown, images, timeline, highlight-to-quote)
// 3. GitHub Stage discussion rendering (proper GFM Markdown, viewable <img> attachments, GitHub timeline, Clanker quote bar)
// 4. Quoted snippet landing in Clanker's composer reply bud with Issue/PR iconography
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const require = createRequire(import.meta.url);
const { renderGithubStageHtml } = require('../lib/stage-manager.js');

const outDir = path.resolve(process.env.GH_POLISH_OUT || 'out/ui-review/github-polish');
fs.mkdirSync(outDir, { recursive: true });

// Render a crisp real PNG mimicking Jonas's "Thinking" screenshot attachment in Issue #17
const ATTACHMENT_URL = 'https://github.com/user-attachments/assets/c20ef4f0-25ab-4dcc-be7e-c93c7f874a36';
async function makeAttachmentPng(browser) {
  const p = await browser.newPage({ viewport: { width: 164, height: 44 }, deviceScaleFactor: 2 });
  await p.setContent(
    '<style>html,body{margin:0;padding:0;background:transparent;font-family:-apple-system,Segoe UI,sans-serif}</style>'
    + '<div style="width:162px;height:42px;border-radius:10px;background:#f5f4f0;border:1px solid #d4d1c9;display:flex;align-items:center;gap:10px;padding:0 14px;box-sizing:border-box;">'
    + '<span style="width:12px;height:12px;border-radius:50%;border:2px solid #c25934;border-top-color:transparent;display:inline-block"></span>'
    + '<span style="font-size:13px;font-weight:500;color:#444">Thinking…</span></div>',
  );
  const buf = await p.screenshot({ type: 'png' });
  await p.close();
  return buf;
}

const ISSUE_17 = {
  kind: 'issue',
  number: 17,
  token: '#17',
  title: 'enhance wording for running prompt',
  state: 'OPEN',
  author: 'jonas-hecht',
  authorAvatar: '',
  createdAt: '2026-12-08T19:40:00Z',
  updatedAt: '2026-12-08T20:27:12Z',
  url: 'https://github.com/Alexander-Ettl/Clanker-Controller/issues/17',
  labels: ['enhancement'],
  labelDetails: [{ name: 'enhancement', color: '#a2eeef', description: 'New feature or request' }],
  commentsCount: 2,
  reactions: [{ content: 'THUMBS_UP', emoji: '👍', count: 3 }],
  body: [
    '**What are you trying to do?**',
    '',
    `<img width="164" height="44" alt="Thinking indicator" src="${ATTACHMENT_URL}" />`,
    '',
    'when a prompt is running, only the term "thinking" is displayed next to the spinner. nothing fancy like on the claude CLI',
    '',
    '**What would help?**',
    '',
    'e.g. use claudes wording https://claudionary.com/',
    '',
    '**How do you work around it today?**',
    '',
    'I live with the pain',
  ].join('\n'),
  comments: [
    {
      author: 'Alexander-Ettl',
      authorAvatar: '',
      authorAssociation: 'OWNER',
      createdAt: '2026-12-08T20:17:31Z',
      url: 'https://github.com/Alexander-Ettl/Clanker-Controller/issues/17#issuecomment-1',
      reactions: [{ content: 'HEART', emoji: '❤️', count: 2 }],
      body: [
        'Thanks for filing this, @jonas-hecht — your pain has been heard!',
        '',
        'We implemented a Clanker-native take on running-prompt wording:',
        '',
        '- **Truthful state first:** Real actions always take priority (`Getting ready`, `Running command`, `Running tool · <Tool>`), followed by live orchestration states (`Reasoning`, `Writing reply`).',
        '- **Configurable & accessible:** Controlled via **Settings → Appearance → Running status wording** (`aiChatPanel.statusWording`).',
        '',
        'Will close this once the commits are pushed to `main`!',
      ].join('\n'),
    },
    {
      author: 'jonas-hecht',
      authorAvatar: '',
      authorAssociation: 'COLLABORATOR',
      createdAt: '2026-12-08T20:27:12Z',
      edited: true,
      url: 'https://github.com/Alexander-Ettl/Clanker-Controller/issues/17#issuecomment-2',
      body: 'I\'m not happy with the boring wording. How about this can be configurable? By default it\'s your lame examples, but there should be additional "wording modes" like **silly** and **unhinged**',
    },
  ],
};

const OTHER_ITEMS = [
  ISSUE_17,
  {
    kind: 'issue',
    number: 16,
    title: 'test 2',
    state: 'CLOSED',
    author: 'Alexander-Ettl',
    createdAt: '2026-12-06T11:00:00Z',
    url: 'https://github.com/Alexander-Ettl/Clanker-Controller/issues/16',
  },
  {
    kind: 'pr',
    number: 42,
    title: 'Add StageManager multi-slot CAD & GitHub views',
    state: 'OPEN',
    author: 'Alexander-Ettl',
    headRefName: 'feat/stage-manager',
    baseRefName: 'main',
    additions: 412,
    deletions: 28,
    changedFiles: 6,
    commentsCount: 3,
    labels: ['ui', 'stage'],
    labelDetails: [
      { name: 'ui', color: '#0ea5e9', description: '' },
      { name: 'stage', color: '#8b5cf6', description: '' },
    ],
    url: 'https://github.com/Alexander-Ettl/Clanker-Controller/pull/42',
    body: 'Projects interactive CAD models, loopback previews, and GitHub discussions onto center editor Stage panes.',
  },
];

async function makeAvatarPng(browser, bg, initials) {
  const p = await browser.newPage({ viewport: { width: 48, height: 48 }, deviceScaleFactor: 2 });
  await p.setContent(
    `<style>html,body{margin:0;padding:0;width:48px;height:48px;display:grid;place-items:center;background:${bg};color:#fff;font:700 18px/1 -apple-system,Segoe UI,sans-serif;}</style>${initials}`,
  );
  const buf = await p.screenshot({ type: 'png' });
  await p.close();
  return buf;
}

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const attachmentPng = await makeAttachmentPng(browser);
  const jonasAvatarPng = await makeAvatarPng(browser, '#0f766e', 'JH');
  const alexAvatarPng = await makeAvatarPng(browser, '#2563eb', 'AE');
  const routeGithubMedia = async (page) => {
    await page.route('https://github.com/user-attachments/**', (route) => route.fulfill({ contentType: 'image/png', body: attachmentPng }));
    await page.route('https://github.com/*.png*', (route) => {
      const isAlex = /alexander/i.test(route.request().url());
      return route.fulfill({ contentType: 'image/png', body: isAlex ? alexAvatarPng : jonasAvatarPng });
    });
  };

  // Part A: Chat webview — Hover card + Inspect modal + Quote into composer
  for (const theme of ['light', 'dark']) {
    const { page, problems } = await openChat(browser, { width: 860, height: 780, scale: 2, realTime: true });
    await routeGithubMedia(page);
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
        document.documentElement.style.setProperty('--vscode-editor-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-sideBar-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-editorWidget-background', '#ffffff');
        document.documentElement.style.setProperty('--vscode-editor-foreground', '#1f1f1f');
        document.documentElement.style.setProperty('--vscode-foreground', '#1f1f1f');
        document.documentElement.style.setProperty('--vscode-descriptionForeground', '#666666');
      });
    }
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await send({ type: 'githubRefs', items: OTHER_ITEMS });
    await send({ type: 'userMessage', text: 'jonas has reopened #17 — add his silly and unhinged mode' });
    await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4' });
    await send({ type: 'delta', text: 'Added **Silly** and **Unhinged** opt-in wording modes for #17.' });

    // 1. Hover #17 chip -> refined Liquid Glass hover card
    const chip = page.locator('.sent-mention[data-ref-num="17"]').first();
    await chip.hover();
    const hoverCard = page.locator('.gh-hover-card');
    await hoverCard.waitFor({ state: 'visible' });
    await page.waitForTimeout(80);

    // Assert no raw <img> HTML leaked into hover excerpt
    const hoverText = await hoverCard.innerText();
    assert.ok(!hoverText.includes('<img'), 'hover card excerpt must strip raw <img> HTML');
    assert.match(hoverText, /enhance wording for running prompt/);
    assert.match(hoverText, /enhancement/);

    const hBox = await hoverCard.boundingBox();
    await page.screenshot({
      path: path.join(outDir, `hover-${theme}.png`),
      clip: { x: Math.max(0, hBox.x - 14), y: Math.max(0, hBox.y - 14), width: Math.min(860, hBox.width + 28), height: hBox.height + 56 },
    });

    // 2. Click Inspect -> unified GitHub Stage-parity modal with rendered Markdown, real <img>, discussion timeline
    await hoverCard.locator('[data-gh-act="inspect"]').click();
    const modalSheet = page.locator('#refInspectModal .fs-modal-sheet');
    await modalSheet.waitFor({ state: 'visible' });
    await page.waitForTimeout(100);

    // Verify rendered Markdown & image (NOT raw ** or <img)
    const modalBodyText = await modalSheet.locator('.ref-inspect-body').innerText();
    assert.ok(!modalBodyText.includes('<img'), 'Inspect modal must render <img> as real image, not literal HTML');
    assert.ok(!modalBodyText.includes('**What are you trying to do?**'), 'Inspect modal must render Markdown bold');
    assert.equal(await modalSheet.locator('.ghv-img-frame img').count(), 1, 'Inspect modal renders image attachment');
    assert.equal(await modalSheet.locator('.ghv-card').count(), 3, 'Inspect modal renders OP + 2 discussion comments');
    assert.equal(await modalSheet.locator('.fs-modal-count').isVisible(), false, 'Empty modal count circle must be hidden');

    // Highlight text in the first discussion comment (keeping header, OP + image, and discussion in view)
    await page.evaluate(() => {
      const body = document.querySelector('#refInspectModal .ref-inspect-body');
      body.scrollTop = 0;
      const target = document.querySelectorAll('#refInspectModal .gh-comment-body')[1];
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      const node = walker.nextNode();
      const r = document.createRange();
      r.setStart(node, 0);
      r.setEnd(node, Math.min(44, node.textContent.length));
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await page.waitForTimeout(80);
    assert.equal(await page.locator('#ghInspectQuotePop').isVisible(), true, 'Clanker quote bar appears in Inspect modal');

    const mBox = await modalSheet.boundingBox();
    await page.screenshot({
      path: path.join(outDir, `inspect-${theme}.png`),
      clip: { x: Math.max(0, mBox.x - 10), y: Math.max(0, mBox.y - 10), width: Math.min(860, mBox.width + 20), height: Math.min(780, mBox.height + 20) },
    });

    // Click Ask Clanker -> adds Issue quote chip to composer & closes modal
    await page.locator('.ghv-quote-bar [data-ghv-act="ask"]').click();
    await page.waitForTimeout(80);
    assert.equal(await page.locator('#refInspectModal').isHidden(), true, 'Ask Clanker closes modal smoothly');
    const quoteChip = page.locator('.reply-quote-chip').first();
    const quoteChipText = await quoteChip.innerText();
    assert.match(quoteChipText, /Issue\s+#17/, 'Quote chip shows Issue #17 attribution in Clanker composer');
    if (theme === 'light') {
      const stripBox = await page.locator('.composer-context-strip').boundingBox();
      if (stripBox) {
        await page.screenshot({
          path: path.join(outDir, 'composer-quote-light.png'),
          clip: { x: Math.max(0, stripBox.x - 10), y: Math.max(0, stripBox.y - 8), width: Math.min(860, stripBox.width + 20), height: stripBox.height + 16 },
        });
      }
    }

    assert.deepEqual(problems, [], `zero console/page errors (${theme})`);
    await page.close();
  }

  // Part B: GitHub Stage full layout with Issue #17 (Markdown, <img>, Discussion timeline, floating Clanker quote bar)
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 1020, height: 760 }, deviceScaleFactor: 2 });
    await routeGithubMedia(page);
    const posted = [];
    await page.exposeFunction('__stagePost', (m) => posted.push(m));
    await page.addInitScript(() => {
      window.acquireVsCodeApi = () => ({ postMessage: (m) => window.__stagePost(m) });
    });
    const html = renderGithubStageHtml({
      repoName: 'Clanker-Controller',
      items: OTHER_ITEMS,
      releases: [],
      selectedDetail: ISSUE_17,
      activeTab: 'issues',
    });
    await page.goto('about:blank');
    await page.setContent(html, { waitUntil: 'load' });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.add('vscode-light');
        document.documentElement.style.setProperty('--vscode-editor-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-editorWidget-background', '#fbfaf7');
        document.documentElement.style.setProperty('--vscode-foreground', '#1f1f1f');
        document.documentElement.style.setProperty('--vscode-descriptionForeground', '#666666');
      });
    }
    await page.waitForTimeout(80);

    // Assert full Markdown + image + discussion rendering
    const stageText = await page.locator('#ghDetail').innerText();
    assert.ok(!stageText.includes('<img'), 'Stage must render <img> as real image');
    assert.ok(!stageText.includes('**Truthful state first:**'), 'Stage must render bold Markdown in comments');
    assert.equal(await page.locator('#ghDetail .ghv-img-frame img').count(), 1, 'Stage displays inline image');
    assert.equal(await page.locator('#ghDetail .ghv-card').count(), 3, 'Stage shows OP + 2 discussion comments');

    // Highlight text in the first discussion comment (keeping header, OP + image, and discussion in view)
    await page.evaluate(() => {
      const detail = document.querySelector('#ghDetail');
      detail.scrollTop = 0;
      const target = document.querySelectorAll('#ghDetail .gh-comment-body')[1];
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      const node = walker.nextNode();
      const r = document.createRange();
      r.setStart(node, 0);
      r.setEnd(node, Math.min(44, node.textContent.length));
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      detail.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await page.waitForTimeout(80);
    assert.equal(await page.locator('#ghQuotePop').isVisible(), true, 'Stage Clanker quote bar appears');

    await page.screenshot({ path: path.join(outDir, `stage-${theme}.png`) });

    // Click Quote to Clanker -> verifies postMessage + toast confirmation
    await page.locator('#ghQuotePop').click();
    await page.waitForTimeout(60);
    const msg = posted.at(-1);
    assert.equal(msg.type, 'quoteToChat');
    assert.equal(msg.sourceLabel, 'Issue #17');
    assert.equal(msg.kind, 'issue');
    assert.equal(await page.locator('.ghv-toast').isVisible(), true, 'Clanker confirmation toast appears');

    await page.close();
  }

  console.log('github-polish-ui: PASS');
} finally {
  await browser.close();
}
