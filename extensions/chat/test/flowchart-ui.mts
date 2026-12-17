import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const dir = new URL('../../../out/ui-review/', import.meta.url);
await fs.mkdir(dir, { recursive: true });
const workflow = {
  type: 'flowchart', title: 'From prompt to main',
  nodes: [
    { id: 'queue', label: 'Clanker Controller', detail: 'Prompts and queue' },
    { id: 'local', label: 'Local harnesses', detail: 'Claude and Codex' },
    { id: 'remote', label: 'Dot and Astra', detail: 'GitHub issues' },
    { id: 'dev', label: 'Local development', detail: 'TODO.md and rapid iteration' },
    { id: 'branch', label: 'Feature branches', detail: 'Parallel workers and automated tests' },
    { id: 'pr', label: 'Pull requests', detail: 'Screenshots and recordings' },
    { id: 'review', label: 'Your review', kind: 'decision' },
    { id: 'main', label: 'Merge into main' },
  ],
  edges: [['queue', 'local'], ['queue', 'remote'], ['local', 'dev'], ['remote', 'branch'],
    ['branch', 'pr'], ['dev', 'review'], ['pr', 'review'], ['review', 'main', 'Approved']],
};
const fence = spec => '```clanker-ui\n' + JSON.stringify(spec) + '\n```';
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['light', 'dark']) {
    const { page, problems } = await openChat(browser, { width: 820, height: 1000, realTime: true, reducedEffects: theme === 'dark' });
    const send = data => page.evaluate(msg => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await page.evaluate(t => {
      document.body.classList.remove('vscode-light', 'vscode-dark');
      document.body.classList.add('vscode-' + t);
    }, theme);
    await send({ type: 'userMessage', text: 'Draw the workflow' });
    const raw = fence(workflow);
    await send({ type: 'delta', text: raw.slice(0, 100) });
    await send({ type: 'delta', text: raw.slice(100) });
    await send({ type: 'turn_complete' });
    const card = page.locator('.cui-type-flowchart').first();
    await page.waitForFunction(() => document.querySelectorAll('.cui-flow-links g path[d]').length === 16);
    assert.equal(await card.locator('.cui-flow-node').count(), 8);
    assert.equal(await card.locator('.cui-flow-slot').count(), 1);
    const screenshot = size => card.screenshot({ path: fileURLToPath(new URL('flowchart-' + theme + size + '.png', dir)), animations: 'disabled' });
    await screenshot('');
    const local = card.getByRole('button', { name: /Local harnesses\./ });
    await local.focus();
    await local.press('Enter');
    assert.equal(await card.locator('.cui-flow-node.is-muted').count(), 3);
    await local.press('Escape');
    assert.equal(await card.locator('.is-muted').count(), 0);
    await local.evaluate(el => el.blur());
    const wide = await card.locator('.cui-flow-links path').first().getAttribute('d');
    await page.setViewportSize({ width: 380, height: 1100 });
    await page.waitForFunction(d => document.querySelector('.cui-flow-links path')?.getAttribute('d') !== d, wide);
    await screenshot('-narrow');
    assert.ok(await card.locator('.cui-flow').evaluate(el => el.scrollWidth <= el.clientWidth + 1));

    // The host sends the offline lift before turn_complete, after tools have split the text.
    await send({ type: 'userMessage', text: 'Compare both paths' });
    const prefix = 'Checking both options.';
    const table = '| | Local | Remote |\n|---|---|---|\n| Host | IDE | GitHub |';
    await send({ type: 'delta', text: prefix });
    await send({ type: 'tool_start', toolId: 'read1', name: 'Read', file: 'TODO.md' });
    await send({ type: 'tool_end', toolId: 'read1', output: 'Ok' });
    await send({ type: 'delta', text: table });
    const compare = fence({ type: 'compare', columns: ['Local', 'Remote'], rows: [{ feature: 'Host', values: ['IDE', 'GitHub'] }] });
    await send({ type: 'visualUiPostPass', live: true, text: prefix + compare, originalText: prefix + table });
    await send({ type: 'turn_complete' });
    await page.locator('.cui-type-compare').waitFor({ timeout: 5000 });
    assert.equal(await page.getByText(prefix, { exact: true }).count(), 1);
    assert.equal(await card.locator('.cui-flow-node').count(), 8);
    await send({ type: 'visualUiPostPass', originalText: 'Unrelated answer' + compare, text: 'Late update' });
    assert.equal(await page.locator('.cui-type-compare').count(), 1);

    await send({ type: 'userMessage', text: 'Show the retry path' });
    const cycle = { type: 'flowchart', title: 'Release checks',
      nodes: [{ id: 'check', label: 'Tests pass?', kind: 'decision' }, { id: 'edit', label: 'Fix and rerun' }, { id: 'go', label: 'Release' }],
      edges: [['check', 'edit', 'No'], ['check', 'go', 'Yes'], ['edit', 'check', 'Retry']] };
    await send({ type: 'delta', text: fence(cycle) });
    await send({ type: 'turn_complete' });
    const decision = page.locator('.cui-type-flowchart').nth(1);
    await decision.locator('text[transform]').waitFor({ timeout: 5000 });
    await decision.screenshot({ path: fileURLToPath(new URL('flowchart-loop-' + theme + '.png', dir)), animations: 'disabled' });
    assert.equal(await decision.locator('.cui-flow-links text').count(), 3);
    assert.equal(await decision.locator('path[d*="NaN"]').count(), 0);
    assert.deepEqual(problems.filter(p => p.kind === 'page-error'), []);
    await page.close();
  }
} finally {
  await browser.close();
}
