// Visual + interaction test for the sidebar Tree button and Onshape-style Versions & History modal.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const require = createRequire(import.meta.url);
const gitTree = require('../lib/git-tree.js');

const out = process.argv[2] || 'out/ui-review/git-tree';
fs.mkdirSync(out, { recursive: true });

const now = Date.now();
const commits = [
  { sha: 'a111111111111111', shortSha: 'a111111', parents: ['a222222222222222'], author: 'Alex Ettl', at: now - 2 * 60e3, subject: 'ECO23-04: refine housing clearance', isHead: true, refs: [{ name: 'ECO23-04', isRemote: false, isCurrent: true, worktreePath: null }] },
  { sha: 'b111111111111111', shortSha: 'b111111', parents: ['c222222222222222'], author: 'Alex Ettl', at: now - 5 * 60e3, subject: 'Mainline release prep v0.2.4', isHead: false, refs: [{ name: 'main', isRemote: false, isCurrent: false, worktreePath: null }, { name: 'origin/main', isRemote: true, isCurrent: false, worktreePath: null }] },
  { sha: 'd111111111111111', shortSha: 'd111111', parents: ['c111111111111111'], author: 'Alex Ettl', at: now - 14 * 60e3, subject: 'Rear features & snap-fit tabs', isHead: false, refs: [{ name: 'clanker/rear-features', isRemote: false, isCurrent: false, worktreePath: '/workspace/.clanker/worktrees/rear-features', worktreeManaged: true, worktreeDirty: 2, worktreeIsMain: false }] },
  { sha: 'c111111111111111', shortSha: 'c111111', parents: ['a222222222222222'], author: 'Alex Ettl', at: now - 25 * 60e3, subject: 'Rect cutout tolerance pass', isHead: false, refs: [{ name: 'rect-cutout', isRemote: false, isCurrent: false, worktreePath: null }] },
  { sha: 'a222222222222222', shortSha: 'a222222', parents: ['c222222222222222'], author: 'Alex Ettl', at: now - 45 * 60e3, subject: 'Top & side vent slots', isHead: false, refs: [] },
  { sha: 'c222222222222222', shortSha: 'c222222', parents: ['e111111111111111'], author: 'Alex Ettl', at: now - 95 * 60e3, subject: 'Shell wall thickness 2.4 mm', isHead: false, refs: [] },
  { sha: 'e111111111111111', shortSha: 'e111111', parents: [], author: 'Alex Ettl', at: now - 24 * 3600e3, subject: 'Initial block', isHead: false, refs: [] },
];
const lanes = gitTree.computeLanes(commits, { headSha: commits[0].sha, mainSha: commits[1].sha });

const mockTree = {
  mode: 'git',
  workspaceDir: '/workspace/Clanker-Controller',
  repoRoot: '/workspace/Clanker-Controller',
  headBranch: 'ECO23-04',
  headSha: commits[0].sha,
  detached: false,
  dirtyFiles: [
    { status: 'M', staged: true, unstaged: false, path: 'ai-chat-panel/extension.js' },
    { status: 'A', staged: false, unstaged: true, path: 'ai-chat-panel/lib/git-tree.js' },
    { status: 'M', staged: false, unstaged: true, path: 'ai-chat-panel/media/style.css' },
  ],
  branches: [
    { name: 'ECO23-04', sha: commits[0].sha, isRemote: false, isCurrent: true },
    { name: 'main', sha: commits[1].sha, isRemote: false, isCurrent: false },
    { name: 'clanker/rear-features', sha: commits[2].sha, isRemote: false, isCurrent: false },
    { name: 'rect-cutout', sha: commits[3].sha, isRemote: false, isCurrent: false },
  ],
  worktrees: [
    { path: '/workspace/Clanker-Controller', head: commits[0].sha, branch: 'ECO23-04', detached: false, isMain: true, managed: false, missing: false, isCurrentCheckout: true, dirtyCount: 3, linkedChatIds: ['chat-eco'] },
    { path: '/workspace/.clanker/worktrees/rear-features', head: commits[2].sha, branch: 'clanker/rear-features', detached: false, isMain: false, managed: true, missing: false, isCurrentCheckout: false, dirtyCount: 2, linkedChatIds: ['chat-rear'] },
    { path: '/workspace/external-review-wt', head: commits[3].sha, branch: null, detached: true, isMain: false, managed: false, missing: false, isCurrentCheckout: false, dirtyCount: 1, linkedChatIds: [] },
  ],
  commits,
  lanes,
  chats: [
    { id: 'chat-eco', title: 'Housing clearance fork', updatedAt: new Date(now - 60e3).toISOString(), messageCount: 14, latestAgent: 'claude', forkedFrom: 'chat-main', forkedAtIndex: 3, forkedAtCommit: commits[0].sha, gitBranch: 'ECO23-04', gitCommit: commits[0].sha, active: true },
    { id: 'chat-rear', title: 'Snap-fit tabs', updatedAt: new Date(now - 12 * 60e3).toISOString(), messageCount: 9, latestAgent: 'codex', forkedFrom: 'chat-main', forkedAtIndex: 2, forkedAtCommit: commits[2].sha, worktreeBranch: 'clanker/rear-features', active: false },
    { id: 'chat-main', title: 'Mainline release prep', updatedAt: new Date(now - 30 * 60e3).toISOString(), messageCount: 22, latestAgent: 'gemini', gitBranch: 'main', gitCommit: commits[1].sha, active: false },
  ],
  hasMore: false,
};

const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['light', 'dark']) {
    const { page, problems } = await openChat(browser, { width: 1020, height: 740, scale: 2, rail: true });
    if (theme === 'light') {
      await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    }
    await page.clock.resume();
    await page.evaluate(({ tree }) => {
      const orig = window.vscode?.postMessage;
      // Intercept tree requests so the modal renders our deterministic fixture cleanly
      const api = window.acquireVsCodeApi?.();
      if (api) {
        const realPost = api.postMessage.bind(api);
        api.postMessage = (msg) => {
          realPost(msg);
          if (msg?.type === 'requestGitTree') {
            setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'gitTreeData', tree } })), 20);
          } else if (msg?.type === 'requestCommitChanges') {
            setTimeout(() => window.dispatchEvent(new MessageEvent('message', {
              data: {
                type: 'gitCommitChanges',
                sha: msg.sha,
                files: [
                  { status: 'M', path: 'cad/housing.step', add: 42, del: 11 },
                  { status: 'A', path: 'cad/clearance-notes.md', add: 18, del: 0 },
                ],
              },
            })), 20);
          }
        };
      }
      return Boolean(orig);
    }, { tree: mockTree });

    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'sidebarControls', value: [...window.SIDEBAR_ENABLED, 'tree'] } })));
    const treeBtn = page.locator('#treeBtn');
    assert.equal(await treeBtn.isVisible(), true, 'sidebar Tree button is visible');
    await treeBtn.click();
    await page.locator('#treeModal .gt-row').first().waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(200);

    // Verify Active Worktrees strip & clickable worktree pills + Open worktree button
    assert.equal(await page.locator('#treeModal .gt-wt-strip').isVisible(), true, 'Active worktrees strip is visible');
    assert.equal(await page.locator('#treeModal .gt-wt-row').count(), 2, 'Active worktrees strip shows managed and external detached worktrees');
    const wtPill = page.locator('#treeModal button.gt-pill.is-worktree', { hasText: 'clanker/rear-features' });
    assert.equal(await wtPill.isVisible(), true, 'Worktree branch pill is a clickable button');
    assert.equal(await page.locator('#treeModal .gt-mini-btn', { hasText: 'Open worktree' }).count(), 1, 'Worktree branch offers Open worktree instead of broken Switch');

    // Expand "Show changes..." on the first commit row to verify lazy diff list
    await page.locator('#treeModal .gt-changes-btn').nth(1).click();
    await page.locator('#treeModal .gt-file-row').first().waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(150);

    // Screenshot the modal sheet tightly
    const sheet = page.locator('#treeModal .fs-modal-sheet');
    await sheet.screenshot({ path: path.join(out, `tree-modal-${theme}.png`) });

    // Clicking the worktree pill emits openWorktreeChat
    await wtPill.click();
    const lastAction = await page.evaluate(() => window.sent.findLast((m) => m.type === 'gitTreeAction'));
    assert.deepEqual(lastAction, { type: 'gitTreeAction', action: 'openWorktreeChat', worktreePath: '/workspace/.clanker/worktrees/rear-features', branch: 'clanker/rear-features' });
    await treeBtn.click();
    await page.locator('#treeModal .gt-row').first().waitFor({ state: 'visible', timeout: 5000 });

    // Also test Chats tab renders the conversation fork tree cleanly
    await page.locator('#treeModal .gt-tab', { hasText: 'Chats' }).click();
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#treeModal .gt-row').count(), 3, 'Chats tab shows all 3 conversation nodes');

    // Test inline Commit drawer opens cleanly
    await page.locator('#treeModal .gt-tab', { hasText: 'All branches' }).click();
    await page.waitForTimeout(120);
    await page.locator('#treeModal .gt-btn', { hasText: 'Commit (3)' }).click();
    assert.equal(await page.locator('#treeModal .gt-composer').isVisible(), true, 'Commit drawer opens inline');

    // Test merged routine lanes in "This chat": active badge drops to hidden (1 branch) and header reads "1 branch · 3 merged"
    const dispatch = (d) => page.evaluate((payload) => window.dispatchEvent(new MessageEvent('message', { data: payload })), d);
    await dispatch({ type: 'chatLoaded', chat: { id: 'c1', branchCount: 1, messages: [] } });
    assert.equal(await page.locator('#treeBadge').isHidden(), true, '#treeBadge hides when merged lanes drop active branchCount back to 1');
    if (await page.locator('#treeModal').isHidden()) await treeBtn.click();
    await page.waitForTimeout(80);
    await dispatch({
      type: 'gitTreeData',
      tree: {
        ...mockTree,
        focusChatId: 'c1',
        familyChatIds: ['c1', 'w1', 'w2', 'w3'],
        chats: [
          { id: 'c1', title: 'Clef Model Selector Benchmarks', active: true, latestAgent: 'gemini', updatedAt: '2026-12-08T00:32:00Z' },
          { id: 'w1', title: 'Slice 2 · clankerd IPC daemon', forkedFrom: 'c1', mergedInto: 'c1', worktreeBranch: 'clanker/rtn-ca67c0-w1', latestAgent: 'claude', updatedAt: '2026-12-08T00:09:00Z' },
          { id: 'w2', title: 'Slice 2 · ChatRun state machine', forkedFrom: 'c1', mergedInto: 'c1', worktreeBranch: 'clanker/rtn-ca67c0-w2', latestAgent: 'codex', updatedAt: '2026-12-08T00:04:00Z' },
          { id: 'w3', title: 'Slice 2 · ACP v1 client adapter', forkedFrom: 'c1', mergedInto: 'c1', worktreeBranch: 'clanker/rtn-ca67c0-w3', latestAgent: 'gemini', updatedAt: '2026-12-08T00:01:00Z' },
        ],
      },
    });
    await page.locator('#treeModal .gt-tab', { hasText: 'This chat' }).click();
    await page.waitForTimeout(120);
    assert.equal((await page.locator('#treeModal .gt-tab', { hasText: 'This chat' }).innerText()).trim(), 'This chat', 'no (4) count on This chat tab once merged');
    assert.equal((await page.locator('#treeModal .fs-modal-count').innerText()).trim(), '1 branch · 3 merged');
    assert.equal(await page.locator('#treeModal .gt-row-wrap.is-merged .gt-merged-tag').count(), 3, 'all 3 merged lanes display merged tag');
    await sheet.screenshot({ path: path.join(out, `tree-merged-family-${theme}.png`) });

    assert.deepEqual(problems, [], `No browser errors in ${theme} theme`);
    await page.close();
  }
  console.log('git-tree-ui ok');
} finally {
  await browser.close();
}
