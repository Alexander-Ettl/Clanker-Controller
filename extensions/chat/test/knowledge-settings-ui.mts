// Settings > Knowledge: add form, linked repos in every state (synced, downloading, offline, sign-in needed on GitHub
// Enterprise, local changes, chosen projects) and the actions they send. Pictures: out/ui-review/knowledge/.
// Run: node extensions/chat/test/knowledge-settings-ui.mts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve(fileURLToPath(new URL('../../../out/ui-review/knowledge/', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });
const minutesAgo = (m) => new Date(Date.now() - m * 60000).toISOString();
const STATE = {
  type: 'knowledge', syncMinutes: 30, root: '/home/user/.clanker/knowledge', currentProjectId: 'p1',
  projects: [{ id: 'p1', name: 'Clanker Controller' }, { id: 'p2', name: 'Design System' }, { id: 'p3', name: 'Website' }],
  sources: [
    { id: 's1', host: 'github.com', owner: 'acme', repo: 'ai-context', branch: '', resolvedBranch: 'main', scope: 'all', projects: [], status: 'ready', message: '', lastSync: minutesAgo(5), commit: 'a1b2c3d', subject: 'Add API spec v3', sizeBytes: 182 * 1024 ** 2, sizeApproximate: false, usesLfs: true, lfsMissing: false, syncing: false, deferred: false, dir: '/home/user/.clanker/knowledge/github.com/acme/ai-context@default' },
    { id: 's2', host: 'ghe.acme-corp.com', owner: 'platform', repo: 'engineering-specs', branch: 'release', resolvedBranch: '', scope: 'projects', projects: ['p1', 'p2'], status: 'auth', message: 'Sign-in needed. Run `gh auth login --hostname ghe.acme-corp.com` in a terminal, then Sync now.', lastSync: null, commit: '', subject: '', sizeBytes: null, syncing: false, deferred: false, dir: '' },
    { id: 's3', host: 'github.com', owner: 'acme', repo: 'design-system-docs', branch: '', resolvedBranch: 'main', scope: 'projects', projects: ['p3'], status: 'offline', message: 'Offline. Using the last downloaded copy.', lastSync: minutesAgo(190), commit: '9f8e7d6', subject: 'Tokens', sizeBytes: 12.4 * 1024 ** 2, lfsMissing: true, syncing: false, deferred: false, dir: '' },
    { id: 's4', host: 'github.com', owner: 'acme', repo: 'agent-skills', skillsTrust: 'changed', branch: '', resolvedBranch: 'main', scope: 'all', projects: [], status: 'local-changes', message: '2 local changes. Updates wait until they are pushed or discarded.', lastSync: minutesAgo(60 * 26), commit: '4c5d6e7', sizeBytes: 3.1 * 1024 ** 2, syncing: false, deferred: false, dir: '' },
    { id: 's5', host: 'github.com', owner: 'acme', repo: 'handbook', branch: '', resolvedBranch: '', scope: 'all', projects: [], status: 'pending', message: '', lastSync: null, commit: '', sizeBytes: null, syncing: true, deferred: false, dir: '' },
  ],
};

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const [width, theme] of [[900, 'dark'], [400, 'light']]) {
    const { page, problems } = await openChat(browser, { width, height: 1100, scale: 2, realTime: true });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await page.evaluate((t) => { document.body.classList.toggle('vscode-light', t === 'light'); document.body.classList.toggle('vscode-dark', t === 'dark'); }, theme);
    await send({ type: 'openSettings', tab: 'knowledge' });
    const pane = page.locator('.cs-pane[data-pane="knowledge"]');
    await pane.waitFor({ state: 'visible' });
    assert.ok(await page.evaluate(() => window.sent.some((m) => m.type === 'requestKnowledge')), 'opening the tab asks the host for the list');
    await send(STATE);

    const rows = pane.locator('.cs-kb-row');
    assert.equal(await rows.count(), 5);
    assert.match(await rows.nth(0).locator('.cs-desc').innerText(), /main · a1b2c3d · synced 5 min ago · 182 MB/);
    assert.equal(await rows.nth(0).locator('.cs-kb-status').count(), 0, 'a synced repo needs no status line');
    assert.match(await rows.nth(1).locator('.cs-kb-host').innerText(), /ghe\.acme-corp\.com/);
    assert.equal(await rows.nth(1).locator('.cs-kb-status code').innerText(), 'gh auth login --hostname ghe.acme-corp.com');
    assert.equal(await rows.nth(1).locator('.cs-skill-chip[aria-pressed="true"]').count(), 2, 'two chosen projects are pressed');
    assert.match(await rows.nth(2).locator('.cs-kb-status').first().innerText(), /Offline/);
    assert.match(await rows.nth(2).locator('.cs-kb-status').nth(1).innerText(), /git-lfs/);
    assert.equal(await rows.nth(3).locator('.cs-kb-discard').count(), 1);
    assert.match(await rows.nth(4).locator('.cs-kb-status').innerText(), /Downloading/);
    assert.equal(await rows.nth(4).locator('.cs-kb-icon-btn').first().isDisabled(), true, 'Sync now is off while it downloads');
    assert.match(await page.locator('[data-role="tabMetaKnowledge"]').innerText(), /5 repos · 1 needs attention/);

    if (width === 900) {
      await pane.screenshot({ path: path.join(outDir, `pane-${theme}.png`) });
      // Unlinking a project, switching to All projects, Sync now, Discard and Remove go to the host.
      await rows.nth(1).locator('.cs-skill-chip', { hasText: 'Design System' }).click();
      await rows.nth(1).locator('.cs-skill-chip', { hasText: 'All projects' }).click();
      await rows.nth(0).locator('.cs-kb-icon-btn').first().click();
      await rows.nth(3).locator('.cs-kb-discard').click();
      await rows.nth(0).locator('.cs-kb-icon-btn').nth(2).click();
      const sent = await page.evaluate(() => window.sent.filter((m) => m.type === 'knowledge'));
      assert.deepEqual(sent.map((m) => m.action), ['links', 'links', 'sync', 'discard', 'remove']);
      assert.deepEqual(sent[0], { type: 'knowledge', action: 'links', id: 's2', scope: 'projects', projects: ['p1'] });
      assert.deepEqual(sent[1], { type: 'knowledge', action: 'links', id: 's2', scope: 'all' });

      // Add form: empty input is refused in place; chosen projects start with this chat's project.
      await pane.locator('.cs-kb-add button[type="submit"]').click();
      assert.match(await pane.locator('[data-role="kbAddError"]').innerText(), /Enter a repo/);
      await pane.locator('[data-role="kbUrl"]').fill('https://ghe.acme-corp.com/platform/engineering-specs');
      await pane.locator('[data-role="kbBranch"]').fill('release');
      await pane.locator('[data-scope="projects"]').click();
      assert.equal(await pane.locator('[data-role="kbAddProjects"] .cs-skill-chip[aria-pressed="true"]').innerText(), 'Clanker Controller');
      await pane.locator('.cs-kb-add').screenshot({ path: path.join(outDir, `add-${theme}.png`) });
      await pane.locator('.cs-kb-add button[type="submit"]').click();
      const add = await page.evaluate(() => window.sent.findLast((m) => m.type === 'knowledge'));
      assert.deepEqual(add, { type: 'knowledge', action: 'add', url: 'https://ghe.acme-corp.com/platform/engineering-specs', branch: 'release', scope: 'projects', projects: ['p1'] });
      await send({ type: 'knowledgeError', text: 'That does not look like a GitHub repo address.' });
      assert.match(await pane.locator('[data-role="kbAddError"]').innerText(), /does not look like/);

      // Empty state.
      await send({ ...STATE, sources: [] });
      assert.match(await pane.locator('.cs-kb-empty').innerText(), /No repos yet/);
      await send(STATE);
    } else {
      // Narrow and light: nothing spills past the card.
      const overflow = await pane.evaluate((root) => [...root.querySelectorAll('.cs-kb-row, .cs-kb-add')].some((node) => node.scrollWidth > node.clientWidth + 1));
      assert.equal(overflow, false, 'rows fit at 400 px');
      await pane.screenshot({ path: path.join(outDir, `pane-${theme}-narrow.png`) });
    }
    const review = rows.nth(3).getByRole('button', { name: 'Review skills…' });
    await review.click();
    assert.equal(await page.evaluate(() => window.sent.findLast(m => m.type === 'knowledge').action), 'reviewTeamSkills');
    await rows.nth(3).screenshot({ path: path.join(outDir, theme === 'light' ? 'team-skills.png' : 'team-skills-dark.png') });
    await send({ ...STATE, sources: STATE.sources.map(source => source.id === 's4' ? { ...source, skillsTrust: 'trusted' } : source) });
    if (theme === 'dark') await rows.nth(3).screenshot({ path: path.join(outDir, 'team-skills-trusted-dark.png') });
    await rows.nth(3).getByRole('button', { name: 'Revoke trust' }).click();
    assert.equal(await page.evaluate(() => window.sent.findLast(m => m.type === 'knowledge').action), 'revokeTeamSkills');
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log(`Knowledge settings render and send their actions. Pictures: ${outDir}`);
} finally {
  await browser.close();
}
