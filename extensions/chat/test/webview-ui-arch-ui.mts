// Real Playwright verification for UI-01:
// 1. Compiled TypeScript webview foundation (`window.ClankerUi`) loads under strict CSP with zero errors.
// 2. Extracted TS `stableCut` / `NO_INCREMENTAL` streaming cut parity.
// 3. Native `<dialog>.showModal()` confirm dialog (Escape + Confirm + focus restore + tight crop).
// 4. Native `<details class="cs-prompt-row">` in Settings -> Models (open/close + tight crop).
// 5. Native `popover="auto"` + CSS Anchor Positioning on `#worktreePopover`.

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve('out/ui-review/ui-01-modern');
await fs.mkdir(outDir, { recursive: true });

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 900, height: 820, realTime: true });
  const emit = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

  // 1. Verify TypeScript + Preact/@preact/signals runtime + Phase 2/3 lazy-loader loaded cleanly under real CSP
  const runtimeInfo = await page.evaluate(() => {
    let cssRules = 0;
    for (const s of document.styleSheets) {
      try { cssRules += s.cssRules.length; } catch {}
    }
    return {
      version: window.ClankerUi?.version,
      framework: window.ClankerUi?.framework,
      features: window.ClankerUi?.features,
      hasStableCut: typeof window.ClankerUi?.markdown?.stableCut === 'function',
      hasDialog: typeof window.ClankerUi?.dialog?.showConfirmDialog === 'function',
      hasWorktreeIsland: typeof window.ClankerUi?.worktreePopover?.mount === 'function',
      hasSettingsPromptsIsland: typeof window.ClankerUi?.settingsPrompts?.mount === 'function',
      hasSettingsRemoteIsland: typeof window.ClankerUi?.settingsRemote?.mount === 'function',
      hasSettingsDeveloperIsland: typeof window.ClankerUi?.settingsDeveloper?.mount === 'function',
      hasClankerWebviewAlias: window.clankerWebview === window.ClankerUi,
      hasLazy: typeof window.clankerLazy?.ensureCadViewer === 'function',
      hasLazyCss: typeof window.clankerLazy?.loadStylesheetOnce === 'function',
      hasLazyGroup: typeof window.clankerLazy?.loadAssetGroup === 'function',
      settingsBodyChildrenAtStartup: document.querySelector('#settingsModal .fs-modal-body')?.childElementCount ?? -1,
      eagerScripts: document.querySelectorAll('script[src]').length,
      eagerStyles: document.querySelectorAll('link[rel="stylesheet"]').length,
      cssRules,
      cadEager: Boolean(window.cadViewer),
      officeEager: Boolean(window.officeParsers),
      githubEager: Boolean(window.ClankerGithubView),
      settingsEager: Boolean(window.initChatSettings),
      katexEager: Boolean(window.katex),
      feedbackEager: Boolean(window.initFeedback),
      gitTreeEager: Boolean(window.initGitTree),
      investigationsEager: Boolean(window.initInvestigations),
      scheduleTimerEager: Boolean(window.initScheduleTimer),
      logViewerEager: Boolean(window.initLogViewer),
      chatFindEager: Boolean(window.createChatFind),
      uiBlocksEager: Boolean(window.ClankerUiBlocks),
      routineEager: Boolean(window.createRoutineUI),
      inlineMediaEager: Boolean(window.inlineMedia),
      attachmentDocsEager: Boolean(window.attachmentDocs),
      attachmentMarkupEager: Boolean(window.attachmentMarkup),
      attachmentPdfEager: Boolean(window.attachmentPdf),
      burnRateEager: Boolean(window.burnRate),
      ringSegmentsEager: Boolean(window.ringSegments),
    };
  });
  assert.equal(runtimeInfo.version, 3, 'window.ClankerUi Phase 3 Preact + lazy-loader runtime must be loaded');
  assert.equal(runtimeInfo.framework, 'preact+signals');
  assert.equal(runtimeInfo.hasStableCut, true);
  assert.equal(runtimeInfo.hasDialog, true);
  assert.equal(runtimeInfo.hasWorktreeIsland, true);
  assert.equal(runtimeInfo.hasSettingsPromptsIsland, true);
  assert.equal(runtimeInfo.hasSettingsRemoteIsland, true);
  assert.equal(runtimeInfo.hasSettingsDeveloperIsland, true);
  assert.equal(runtimeInfo.hasClankerWebviewAlias, true);
  assert.equal(runtimeInfo.hasLazy, true);
  assert.equal(runtimeInfo.hasLazyCss, true, 'clankerLazy.loadStylesheetOnce must be exposed');
  assert.equal(runtimeInfo.hasLazyGroup, true, 'clankerLazy.loadAssetGroup must be exposed');
  assert.equal(runtimeInfo.settingsBodyChildrenAtStartup, 0, 'Settings DOM must be deferred lazily until first open');
  assert.ok(runtimeInfo.eagerScripts <= 20, `expected <= 20 eager scripts, got ${runtimeInfo.eagerScripts}`);
  assert.ok(runtimeInfo.eagerStyles <= 3, `expected <= 3 eager stylesheets, got ${runtimeInfo.eagerStyles}`);
  assert.ok(runtimeInfo.cssRules <= 3800, `expected <= 3800 eager CSS rules, got ${runtimeInfo.cssRules}`);
  for (const [k, label] of [
    ['cadEager', 'cad-viewer.js'],
    ['officeEager', 'office-parsers.js'],
    ['githubEager', 'github-view.js'],
    ['settingsEager', 'settings.js'],
    ['katexEager', 'katex.min.js'],
    ['feedbackEager', 'feedback.js'],
    ['gitTreeEager', 'git-tree.js'],
    ['investigationsEager', 'investigations.js'],
    ['scheduleTimerEager', 'schedule-timer.js'],
    ['logViewerEager', 'log-viewer.js'],
    ['chatFindEager', 'chat-find.js'],
    ['uiBlocksEager', 'clanker-ui-blocks.js'],
    ['routineEager', 'routine-card.js'],
    ['inlineMediaEager', 'inline-media.js'],
    ['attachmentDocsEager', 'attachment-docs.js'],
    ['attachmentMarkupEager', 'attachment-markup.js'],
    ['attachmentPdfEager', 'attachment-preview.js'],
    ['burnRateEager', 'burn-rate.js (non-rail)'],
    ['ringSegmentsEager', 'ring-segments.js (non-rail)'],
  ]) {
    assert.equal(runtimeInfo[k], false, `${label} must be lazy-loaded, not parsed eagerly on startup`);
  }
  assert.equal(runtimeInfo.features?.nativeDialog, true);
  assert.equal(runtimeInfo.features?.nativePopover, true);

  // 1b. Verify inline CAD card lazy-hydration path (ensureRichMedia -> hydrateCard -> ensureCadViewer -> hydrateCard)
  const inlineCadHydrated = await page.evaluate(async () => {
    await window.clankerLazy.ensureRichMedia();
    const card = window.inlineMedia.buildCard({ file: '/tmp/cube.stl', ext: 'stl', label: 'cube.stl', kind: 'cad' });
    document.body.append(card);
    const stl = 'solid c\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid c\n';
    const uri = 'data:application/octet-stream;base64,' + btoa(stl);
    const started = window.inlineMedia.hydrateCard(card, { kind: 'cad', ext: 'stl', name: 'cube.stl', path: '/tmp/cube.stl', uri, size: stl.length });
    const deadline = Date.now() + 5000;
    while (!card.classList.contains('is-ready') && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 30));
    }
    const ready = card.classList.contains('is-ready');
    card.remove();
    return { started, ready, hasCad: typeof window.cadViewer?.createViewport === 'function' };
  });
  assert.deepEqual(inlineCadHydrated, { started: true, ready: true, hasCad: true }, 'inline CAD card must lazy-load rich media + cadViewer and finish hydrating');

  // 1c. Verify on-demand lazy loading hydrates officeParsers and ClankerGithubView (+ github-view.css before glass-ui.css) cleanly
  const lazyLoaded = await page.evaluate(async () => {
    const [office, gh, cad] = await Promise.all([
      window.clankerLazy.ensureOfficeParsers(),
      window.clankerLazy.ensureGithubView(),
      window.clankerLazy.ensureCadViewer(),
    ]);
    const links = [...document.querySelectorAll('link[rel="stylesheet"]')];
    const ghCssIdx = links.findIndex((l) => l.dataset.lazyKey === 'githubViewCss');
    const glassCssIdx = links.findIndex((l) => l.dataset.clankerGlass === '1' || (l.getAttribute('href') || '').includes('glass-ui.css'));
    return {
      hasOffice: typeof office?.parseDoc === 'function',
      hasGithub: typeof gh?.renderDetailHtml === 'function',
      hasCad: typeof cad?.createViewport === 'function',
      ghCssBeforeGlass: ghCssIdx >= 0 && glassCssIdx > ghCssIdx,
    };
  });
  assert.deepEqual(lazyLoaded, { hasOffice: true, hasGithub: true, hasCad: true, ghCssBeforeGlass: true });

  // 1e. Verify KaTeX lazy-loads and hydrates math nodes automatically when a message contains math delimiters
  await emit({
    type: 'chatLoaded',
    chat: {
      id: 'katex-lazy-test',
      messages: [
        { role: 'user', text: 'Write Euler identity' },
        { role: 'assistant', text: 'Here it is: $$e^{i\\pi} + 1 = 0$$ and inline \\(E = mc^2\\).', agent: 'codex' },
      ],
    },
  });
  await page.locator('.katex').first().waitFor({ state: 'visible', timeout: 5000 });
  const katexCheck = await page.evaluate(() => ({
    loaded: Boolean(window.katex),
    renderedNodes: document.querySelectorAll('.katex').length,
    remainingFallback: document.querySelectorAll('code.math-fallback[data-math-tex]').length,
  }));
  assert.equal(katexCheck.loaded, true, 'KaTeX must lazy-load when math delimiters appear');
  assert.ok(katexCheck.renderedNodes >= 2, 'Both block and inline math must hydrate into .katex nodes');
  assert.equal(katexCheck.remainingFallback, 0, 'No pending math fallbacks should remain after hydration');

  // 1f. Verify Chat Find lazy-loads cleanly on Find button click
  await page.locator('#findBtn').click();
  await page.locator('.chat-find-input').waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await page.evaluate(() => typeof window.createChatFind === 'function'), true);
  await page.keyboard.press('Escape');

  // 1d. Verify loadStylesheetOnce & loadAssetGroup reuse already-loaded stylesheets without duplicating <link> tags
  const lazyCssCheck = await page.evaluate(async () => {
    const firstSheet = document.querySelector('link[rel="stylesheet"]');
    const href = firstSheet?.getAttribute('href') || '';
    const before = document.querySelectorAll('link[rel="stylesheet"]').length;
    await window.clankerLazy.loadStylesheetOnce('existingStyleProbe', href);
    await window.clankerLazy.loadAssetGroup([], [{ key: 'existingStyleProbe', url: href }]);
    const after = document.querySelectorAll('link[rel="stylesheet"]').length;
    return { before, after, isLoaded: window.clankerLazy.isLoaded('existingStyleProbe') };
  });
  assert.equal(lazyCssCheck.after, lazyCssCheck.before, 'loadStylesheetOnce must not duplicate an already-loaded stylesheet');
  assert.equal(lazyCssCheck.isLoaded, true);

  // 2. Streaming cut parity via TS stableCut
  const cutChecks = await page.evaluate(() => {
    const { stableCut, NO_INCREMENTAL } = window.ClankerUi.markdown;
    const closedFence = 'Intro paragraph\n\n```js\nconst x = 1;\n```\n\nTail still streaming';
    const openFence = 'Intro paragraph\n\n```js\nconst x = 1;';
    const mathBlock = '$$\na + b\n\n= c\n$$\n\nAfter';
    const listText = '- one\n\n- two\n\nNext paragraph';
    return {
      closedCut: closedFence.slice(0, stableCut(closedFence, 0)),
      openCut: openFence.slice(0, stableCut(openFence, 0)),
      mathCut: stableCut(mathBlock, 0),
      listCut: listText.slice(0, stableCut(listText, 0)),
      footnoteFlag: NO_INCREMENTAL.test('See note[^1]'),
      detailsFlag: NO_INCREMENTAL.test('<details><summary>Hi</summary></details>'),
    };
  });
  assert.equal(cutChecks.closedCut, 'Intro paragraph\n\n```js\nconst x = 1;\n```\n');
  assert.equal(cutChecks.openCut, 'Intro paragraph\n\n');
  assert.equal(cutChecks.listCut, '- one\n\n- two\n\n');
  assert.equal(cutChecks.footnoteFlag, true);
  assert.equal(cutChecks.detailsFlag, true);

  // 3. Native <dialog>.showModal() confirm modal + Escape + Confirm + visual crop
  await page.evaluate(() => {
    window.__confirmResult = window.showClankerConfirm({
      title: 'Delete archived chat?',
      body: 'This removes the saved conversation from local storage.',
      confirmText: 'Delete',
      cancelText: 'Cancel',
      danger: true,
    });
  });
  const dialog = page.locator('dialog.clanker-confirm-dialog');
  await dialog.waitFor({ state: 'visible' });
  const isModalOpen = await dialog.evaluate((el) => el.tagName === 'DIALOG' && el.open && el.matches(':modal'));
  assert.equal(isModalOpen, true, 'confirm dialog must be a native top-layer <dialog> opened via showModal()');
  await page.waitForTimeout(180);
  await dialog.screenshot({ path: path.join(outDir, 'confirm-dialog-native-dark.png') });
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.__confirmResult), false, 'Escape cancels native <dialog>');
  assert.equal(await dialog.count(), 0, 'native <dialog> removed after close');

  // Confirm button resolves true
  await page.evaluate(() => {
    window.__confirmResult2 = window.showClankerConfirm({ title: 'Proceed?', confirmText: 'Yes' });
  });
  await dialog.waitFor({ state: 'visible' });
  await dialog.locator('[data-action="confirm"]').click();
  assert.equal(await page.evaluate(() => window.__confirmResult2), true);

  // 4. Native <details class="cs-prompt-row"> in Settings -> Models
  await emit({ type: 'openSettings', tab: 'models' });
  await page.locator('#settingsModal').waitFor({ state: 'visible' });
  await emit({
    type: 'cliStatus',
    versions: {},
    updating: {},
    notes: {},
    updates: [],
    catalog: [
      { id: 'claude-opus-5-5-high', agent: 'claude', model: 'claude-opus-5-5', effort: 'high', label: 'Claude Opus High', company: 'Anthropic' },
      { id: 'gemini-4-neon-high', agent: 'gemini', model: 'gemini-4-neon', effort: 'high', label: 'Gemini 4 Neon High', company: 'Google' },
    ],
    fetched: [
      { id: 'claude-opus-5-5-high', agent: 'claude', model: 'claude-opus-5-5', effort: 'high', label: 'Claude Opus High', company: 'Anthropic' },
      { id: 'gemini-4-neon-high', agent: 'gemini', model: 'gemini-4-neon', effort: 'high', label: 'Gemini 4 Neon High', company: 'Google' },
    ],
    prompts: { 'claude-opus-5-5-high': 'Keep replies concise and cite file paths.' },
    modelSettings: {},
  });
  const firstPromptRow = page.locator('details.cs-prompt-row').first();
  await firstPromptRow.waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await firstPromptRow.evaluate((el) => el.tagName === 'DETAILS' && !el.open), true);
  await firstPromptRow.locator('summary.cs-prompt-head').click();
  assert.equal(await firstPromptRow.evaluate((el) => el.open), true, 'clicking <summary> opens native <details>');
  // Verify Preact/@preact/signals reactive Save button state when editing model prompt
  const saveBtn = firstPromptRow.locator('button.cs-btn.is-primary');
  assert.equal(await saveBtn.isDisabled(), true, 'Save is disabled while draft equals saved prompt');
  const promptArea = firstPromptRow.locator('textarea.cs-prompt-text');
  await promptArea.fill('Keep replies concise, cite file paths, and verify visually.');
  assert.equal(await saveBtn.isDisabled(), false, 'Save enables reactively via @preact/signals on input');
  await page.waitForTimeout(220);
  await firstPromptRow.screenshot({ path: path.join(outDir, 'settings-prompt-details-dark.png') });
  await firstPromptRow.locator('summary.cs-prompt-head').click();
  assert.equal(await firstPromptRow.evaluate((el) => el.open), false, 'clicking <summary> again closes native <details>');

  // 4b. Preact/@preact/signals Settings -> Remote (Mobile Continuity Local Gateway island) in dark + light
  await page.locator('.cs-tab[data-tab="remote"]').click();
  const rgCard = page.locator('[data-role="remoteGatewayCard"][data-island="settings-remote"]');
  await rgCard.waitFor({ state: 'visible', timeout: 5000 });
  assert.equal((await rgCard.locator('[data-role="rgTag"]').textContent())?.trim(), 'Off');
  assert.equal(await rgCard.locator('[data-rg-scope="loopback"]').getAttribute('aria-checked'), 'true');
  await emit({
    type: 'remoteGateway',
    targets: {
      loopback: { available: true, host: '127.0.0.1' },
      tailscale: { available: true, host: '100.64.0.12', interfaceName: 'tailscale0' },
      lan: { available: true, host: '192.168.1.42', interfaceName: 'wlan0' },
    },
  });
  await rgCard.locator('[data-rg-scope="lan"]').click();
  assert.equal(await rgCard.locator('[data-rg-scope="lan"]').getAttribute('aria-checked'), 'true');
  await emit({
    type: 'remoteGateway',
    status: {
      running: true,
      scope: 'tailscale',
      url: 'http://100.64.0.12:41820',
      pairUrl: 'http://100.64.0.12:41820/#pair=tok123',
      qrSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><rect width="21" height="21" fill="#fff"/><rect x="2" y="2" width="7" height="7" fill="#111"/><rect x="12" y="2" width="7" height="7" fill="#111"/><rect x="2" y="12" width="7" height="7" fill="#111"/></svg>',
      activeSessions: 1,
      expiresAt: Date.now() + 4 * 60_000,
    },
    notice: 'Gateway live on Tailscale.',
  });
  assert.equal((await rgCard.locator('[data-role="rgTag"]').textContent())?.trim(), 'Tailscale');
  assert.equal(await rgCard.locator('[data-role="rgTag"]').evaluate((el) => el.classList.contains('is-ok')), true);
  assert.equal((await rgCard.locator('[data-role="rgToggle"]').textContent())?.trim(), 'Stop gateway');
  assert.equal(await rgCard.locator('[data-role="rgQrBox"] svg').count(), 1, 'QR SVG must render safely inside rgQrBox');
  assert.equal((await rgCard.locator('[data-role="rgStatus"]').textContent())?.trim(), 'Gateway live on Tailscale.');
  await rgCard.screenshot({ path: path.join(outDir, 'settings-remote-island-dark.png') });
  await page.evaluate(() => { document.body.classList.add('vscode-light'); document.body.classList.remove('vscode-dark'); });
  await page.waitForTimeout(80);
  await rgCard.screenshot({ path: path.join(outDir, 'settings-remote-island-light.png') });
  await page.evaluate(() => { document.body.classList.remove('vscode-light'); document.body.classList.add('vscode-dark'); });

  // 4c. Preact/@preact/signals Settings -> Developer island (Diagnostics + Configuration & Recovery) in dark + light
  await page.locator('.cs-tab[data-tab="developer"]').click();
  const devIsland = page.locator('[data-pane="developer"][data-island="settings-developer"]');
  await devIsland.waitFor({ state: 'visible', timeout: 5000 });
  const flagSwitch = devIsland.locator('[data-role="flagUnrenderedEvents"]');
  assert.equal(await flagSwitch.getAttribute('aria-checked'), 'false');
  await flagSwitch.click();
  assert.equal(await flagSwitch.getAttribute('aria-checked'), 'true');
  assert.equal((await page.locator('[data-role="tabMetaDeveloper"]').textContent())?.trim(), 'Flagging on');
  const fmtSwitch = devIsland.locator('[data-role="formattingLog"]');
  await fmtSwitch.click();
  assert.equal(await fmtSwitch.getAttribute('aria-checked'), 'true');

  // Reset confirmation dialog renders reactively and dismisses cleanly on Escape with focus restore
  const resetBtn = devIsland.locator('[data-role="resetClanker"]');
  await resetBtn.click();
  const resetConfirm = devIsland.locator('.cs-confirm[data-for="reset"][role="alertdialog"]');
  await resetConfirm.waitFor({ state: 'visible', timeout: 3000 });
  await page.keyboard.press('Escape');
  assert.equal(await resetConfirm.count(), 0, 'Escape dismisses inline reset alertdialog');
  assert.equal(await resetBtn.evaluate((el) => document.activeElement === el), true, 'Escape restores focus to resetClanker button');

  await emit({ type: 'settingsFileResult', action: 'export', ok: true, path: '/tmp/clanker-settings.json' });
  assert.equal((await devIsland.locator('[data-role="settingsFileStatus"]').textContent())?.trim(), 'Exported to clanker-settings.json.');
  assert.equal(await devIsland.locator('[data-role="settingsFileStatus"]').evaluate((el) => el.classList.contains('is-ok')), true);
  await emit({ type: 'repairResult', action: 'repair', ok: true, fixed: ['cleared 1 stale lock'] });
  assert.match((await devIsland.locator('[data-role="repairStatus"]').textContent()) || '', /Repaired: cleared 1 stale lock/);
  assert.equal(await devIsland.locator('[data-role="repairStatus"]').evaluate((el) => el.classList.contains('is-ok')), true);
  await devIsland.screenshot({ path: path.join(outDir, 'settings-developer-island-dark.png') });
  await page.evaluate(() => { document.body.classList.add('vscode-light'); document.body.classList.remove('vscode-dark'); });
  await page.waitForTimeout(80);
  await devIsland.screenshot({ path: path.join(outDir, 'settings-developer-island-light.png') });
  await page.evaluate(() => { document.body.classList.remove('vscode-light'); document.body.classList.add('vscode-dark'); });

  await page.keyboard.press('Escape');

  // 5. Native popover="auto" + Preact/@preact/signals WorktreePopover island (including live filter)
  const wtInfo = await page.evaluate(() => {
    const el = document.getElementById('worktreePopover');
    return { exists: Boolean(el), popover: el?.getAttribute('popover') };
  });
  assert.equal(wtInfo.exists, true);
  assert.equal(wtInfo.popover, 'auto', '#worktreePopover must use native popover="auto"');
  await emit({
    type: 'worktreePopover',
    repoRoot: '/workspace',
    canCreate: true,
    current: { branch: 'clanker/rust-core', path: '/workspace-wt', isMain: false, isCurrent: true, managed: true, dirty: 2, ahead: 1 },
    worktrees: [
      { branch: 'main', path: '/workspace', isMain: true, isCurrent: false, managed: true, dirty: 0, ahead: 0 },
      { branch: 'clanker/rust-core', path: '/workspace-wt', isMain: false, isCurrent: true, managed: true, dirty: 2, ahead: 1, linkedChats: [{ title: 'Rust Tier 2' }] },
      { branch: 'clanker/ui-preact', path: '/workspace-ui', isMain: false, isCurrent: false, managed: true, dirty: 1, ahead: 0, linkedChats: [{ title: 'Preact islands' }] },
      { branch: 'clanker/live3d-fix', path: '/workspace-3d', isMain: false, isCurrent: false, managed: true, dirty: 0, ahead: 0 },
      { branch: 'feature/external-branch', path: '/ext/wt', isMain: false, isCurrent: false, managed: false, dirty: 3, ahead: 2 },
    ],
  });
  const wtPop = page.locator('#worktreePopover');
  await wtPop.waitFor({ state: 'visible', timeout: 5000 });
  const wtOpen = await wtPop.evaluate((el) => el.matches(':popover-open'));
  assert.equal(wtOpen, true, '#worktreePopover opens in native top-layer :popover-open state');
  const filterInput = wtPop.locator('.wt-pop-filter-input');
  await filterInput.waitFor({ state: 'visible' });
  await wtPop.screenshot({ path: path.join(outDir, 'worktree-popover-preact-dark.png') });
  await filterInput.fill('preact');
  assert.equal(await wtPop.locator('.wt-pop-row').count(), 1, 'Preact signal filter narrows worktree rows live');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(80);
  assert.equal(await wtPop.evaluate((el) => el.matches(':popover-open')), false, 'native popover light-dismisses on Escape');

  assert.deepEqual(problems, []);
  console.log('webview-ui-arch-ui: Preact/@preact/signals islands (WorktreePopover + SettingsModelPrompts + SettingsRemote + SettingsDeveloper), stableCut, native <dialog>, <details>, and popover="auto" passed.');
} finally {
  await browser.close();
}
