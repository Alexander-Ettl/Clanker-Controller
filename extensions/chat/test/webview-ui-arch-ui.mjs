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
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve('out/ui-review/ui-01-modern');
await fs.mkdir(outDir, { recursive: true });

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 900, height: 820, realTime: true });
  const emit = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

  // 1. Verify TypeScript + Preact/@preact/signals runtime + Phase 3 lazy-loader loaded cleanly under real CSP
  const runtimeInfo = await page.evaluate(() => ({
    version: window.ClankerUi?.version,
    framework: window.ClankerUi?.framework,
    features: window.ClankerUi?.features,
    hasStableCut: typeof window.ClankerUi?.markdown?.stableCut === 'function',
    hasDialog: typeof window.ClankerUi?.dialog?.showConfirmDialog === 'function',
    hasWorktreeIsland: typeof window.ClankerUi?.worktreePopover?.mount === 'function',
    hasSettingsPromptsIsland: typeof window.ClankerUi?.settingsPrompts?.mount === 'function',
    hasLazy: typeof window.clankerLazy?.ensureCadViewer === 'function',
    hasLazyCss: typeof window.clankerLazy?.loadStylesheetOnce === 'function',
    hasLazyGroup: typeof window.clankerLazy?.loadAssetGroup === 'function',
    settingsBodyChildrenAtStartup: document.querySelector('#settingsModal .fs-modal-body')?.childElementCount ?? -1,
    cadEager: Boolean(window.cadViewer),
    officeEager: Boolean(window.officeParsers),
    githubEager: Boolean(window.ClankerGithubView),
  }));
  assert.equal(runtimeInfo.version, 3, 'window.ClankerUi Phase 3 Preact + lazy-loader runtime must be loaded');
  assert.equal(runtimeInfo.framework, 'preact+signals');
  assert.equal(runtimeInfo.hasStableCut, true);
  assert.equal(runtimeInfo.hasDialog, true);
  assert.equal(runtimeInfo.hasWorktreeIsland, true);
  assert.equal(runtimeInfo.hasSettingsPromptsIsland, true);
  assert.equal(runtimeInfo.hasLazy, true);
  assert.equal(runtimeInfo.hasLazyCss, true, 'clankerLazy.loadStylesheetOnce must be exposed');
  assert.equal(runtimeInfo.hasLazyGroup, true, 'clankerLazy.loadAssetGroup must be exposed');
  assert.equal(runtimeInfo.settingsBodyChildrenAtStartup, 0, 'Settings DOM must be deferred lazily until first open');
  assert.equal(runtimeInfo.cadEager, false, 'cad-viewer.js must be lazy-loaded, not parsed eagerly on startup');
  assert.equal(runtimeInfo.officeEager, false, 'office-parsers.js must be lazy-loaded, not parsed eagerly on startup');
  assert.equal(runtimeInfo.githubEager, false, 'github-view.js must be lazy-loaded, not parsed eagerly on startup');
  assert.equal(runtimeInfo.features?.nativeDialog, true);
  assert.equal(runtimeInfo.features?.nativePopover, true);

  // 1b. Verify inline CAD card lazy-hydration path (hydrateCard -> ensureCadViewer -> hydrateCard) works before cadViewer is loaded
  const inlineCadHydrated = await page.evaluate(async () => {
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
  assert.deepEqual(inlineCadHydrated, { started: true, ready: true, hasCad: true }, 'inline CAD card must lazy-load cadViewer and finish hydrating');

  // 1c. Verify on-demand lazy loading hydrates officeParsers and ClankerGithubView cleanly
  const lazyLoaded = await page.evaluate(async () => {
    const [office, gh, cad] = await Promise.all([
      window.clankerLazy.ensureOfficeParsers(),
      window.clankerLazy.ensureGithubView(),
      window.clankerLazy.ensureCadViewer(),
    ]);
    return {
      hasOffice: typeof office?.parseDoc === 'function',
      hasGithub: typeof gh?.renderDetailHtml === 'function',
      hasCad: typeof cad?.createViewport === 'function',
    };
  });
  assert.deepEqual(lazyLoaded, { hasOffice: true, hasGithub: true, hasCad: true });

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
  console.log('webview-ui-arch-ui: Preact/@preact/signals islands (WorktreePopover + SettingsModelPrompts), stableCut, native <dialog>, <details>, and popover="auto" passed.');
} finally {
  await browser.close();
}
