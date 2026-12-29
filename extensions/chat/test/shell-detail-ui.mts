import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Locator } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const width = 390;
const out = process.env.SHELL_DETAIL_OUT;
if (out) fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width, height: 660, scale: 2 });
    const send = (data: object) => page.evaluate(msg => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
        document.documentElement.style.setProperty('--vscode-editor-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-sideBar-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-editor-foreground', '#1f1f1f');
        document.documentElement.style.setProperty('--vscode-foreground', '#1f1f1f');
      });
    }
    const now = () => page.evaluate(() => Date.now());
    const setLevel = async (level: number) => {
      await send({ type: 'detailLevel', level });
      await page.clock.runFor(40);
      assert.equal(await page.locator('body').getAttribute('data-detail-level'), String(level));
    };
    const loadTurn = async (name: string) => {
      await send({
        type: 'chatLoaded',
        chat: { id: `shell-detail-${theme}-${name}`, modelId: 'auto', messages: [{ role: 'user', text: 'Run the demo fixture.' }] },
        running: { agentId: 'claude', startedAt: (await now()) - 5900 },
      });
    };
    async function shot(locator: Locator, name: string) {
      const box = await locator.boundingBox();
      assert.ok(box);
      assert.ok(box.x >= 0 && box.x + box.width <= width + 1, JSON.stringify(box));
      if (!out) return;
      const x = Math.max(0, Math.floor(box.x) - 5);
      const y = Math.max(0, Math.floor(box.y) - 5);
      await page.screenshot({ path: path.join(out, `${name}-${theme}.png`), animations: 'disabled', clip: {
        x, y, width: Math.min(width - x, Math.ceil(box.x + box.width + 5) - x),
        height: Math.min(660 - y, Math.ceil(box.y + box.height + 5) - y),
      } });
    }
    const status = page.locator('#transcript .msg-pending.is-tool');
    const hover = page.locator('#tool-hover-card');
    const transcript = page.locator('#transcript');
    await send({ type: 'statusWording', mode: 'plain' });

    // #33: only the live shell presentation changes; existing hover/focus details remain reachable.
    await setLevel(1);
    await loadTurn('running');
    const liveCommand = 'node demo-check.mjs --preview';
    await send({ type: 'tool_start', name: 'Bash', toolId: 'fixture-running', command: liveCommand, startedAt: (await now()) - 4100 });
    for (const level of [1, 2, 3, 4, 5]) {
      await setLevel(level);
      await status.waitFor({ state: 'visible' });
      const detail = status.locator('.pending-detail');
      const inline = level >= 4;
      assert.equal(await status.locator('.pending-label').textContent(), 'Running command');
      assert.equal(await status.locator('.pending-live').textContent(), 'Running command');
      assert.match((await status.locator('.pending-time').textContent())!, /\bs\b|\d+s/);
      assert.equal(await detail.isVisible(), inline);
      assert.equal((await transcript.innerText()).includes(liveCommand), inline);
      if (level === 3 || level === 4) await shot(status, `running-level${level}`);

      await status.hover();
      await page.clock.runFor(1100);
      await hover.waitFor({ state: 'visible' });
      assert.ok((await hover.locator('.tv-cmd').innerText()).includes(liveCommand));
      assert.equal(await status.getAttribute('aria-describedby'), 'tool-hover-card');
      if (level === 3) await shot(hover, 'running-level3-hover');
      await page.keyboard.press('Escape');
      assert.equal(await hover.isVisible(), false);
      assert.equal(await status.getAttribute('aria-describedby'), null);
      await page.mouse.move(2, 2);

      await status.focus();
      await hover.waitFor({ state: 'visible' });
      assert.ok((await hover.locator('.tv-cmd').innerText()).includes(liveCommand));
      assert.equal(await status.getAttribute('aria-describedby'), 'tool-hover-card');
      await status.blur();
      assert.equal(await hover.isVisible(), false);
    }
    await send({ type: 'tool_end', toolId: 'fixture-running', output: 'Fixture complete.' });
    await status.waitFor({ state: 'detached' });
    await send({ type: 'turn_complete' });

    // A shell card before it is promoted into the pill must not briefly leak the command either.
    await setLevel(3);
    await loadTurn('new-shell');
    await send({ type: 'tool_start', name: 'Bash', toolId: 'fixture-new', command: liveCommand, startedAt: await now() });
    const newShell = transcript.locator('[data-tool-id="fixture-new"]');
    assert.equal(await newShell.locator('summary .tool-shell-running').isVisible(), true);
    assert.equal(await newShell.locator('summary .tool-label').isVisible(), false);
    await newShell.locator('summary').click();
    assert.equal(await newShell.locator('.tv-cmd').isVisible(), false);
    await send({ type: 'tool_end', toolId: 'fixture-new', output: 'Fixture complete.' });
    await send({ type: 'turn_complete' });

    // Non-shell descriptions still appear below their live status.
    await setLevel(3);
    await loadTurn('read');
    await send({ type: 'tool_start', name: 'Read', toolId: 'fixture-read', command: 'fixtures/sample.txt', startedAt: (await now()) - 4100 });
    await status.waitFor();
    assert.equal(await status.locator('.pending-detail').isVisible(), true);
    assert.ok((await status.locator('.pending-detail').textContent())!.includes('sample.txt'));
    await send({ type: 'tool_end', toolId: 'fixture-read', output: '1\tFixture contents' });
    await send({ type: 'turn_complete' });

    // Level 1 and Level 2 omit failed tool rows (commands, edits, etc.) from the main transcript;
    // levels 3–5 keep them with full diagnostics.
    await setLevel(2);
    await send({ type: 'toolPrefs', openFailed: true });
    await loadTurn('failure');
    const failedCommand = '/bin/bash -lc "node demo-check.mjs --missing-fixture"';
    const failure = 'Missing fixture inputs.';
    await send({ type: 'tool_start', name: 'Bash', toolId: 'fixture-failed', command: failedCommand, startedAt: (await now()) - 2800 });
    await send({ type: 'tool_end', toolId: 'fixture-failed', error: true, output: failure });
    const failed = transcript.locator('[data-tool-id="fixture-failed"]');
    const row = failed.locator('> summary');
    const raw = row.locator('.tool-label');
    const quiet = row.locator('.tool-shell-failed');
    const body = failed.locator('> .tool-body');
    assert.equal(await failed.isVisible(), false, 'level 2 omits standalone failed command rows');

    for (const level of [1, 2, 3, 4, 5]) {
      await setLevel(level);
      assert.equal(await failed.isVisible(), level >= 3, `failed command row visibility at level ${level}`);
      assert.equal(await quiet.isVisible(), false);
      assert.equal(await raw.isVisible(), level >= 3);
      if (level >= 3) assert.equal((await raw.textContent())?.trim(), failedCommand);
      if (level === 4) await shot(row, 'failed-level4-row');
    }
    assert.equal(await failed.getAttribute('open'), '');
    assert.equal(await body.locator('.tv-cmd').isVisible(), true);
    assert.ok((await body.innerText()).includes(failure));
    assert.equal(await body.getByRole('button', { name: 'View larger' }).count(), 1);
    await send({ type: 'turn_complete' });

    // Failed Edit rows follow the exact same cutoff: hidden at levels 1–2, visible at levels 3–5.
    await setLevel(2);
    await loadTurn('edit-failure');
    await send({ type: 'tool_start', name: 'Edit', toolId: 'fixture-failed-edit', command: 'extensions/chat/lib/media-fullscreen.ts', startedAt: (await now()) - 1400 });
    await send({ type: 'tool_end', toolId: 'fixture-failed-edit', error: true, output: 'Target text not found in file.' });
    const failedEdit = transcript.locator('[data-tool-id="fixture-failed-edit"]');
    for (const level of [1, 2, 3, 4, 5]) {
      await setLevel(level);
      assert.equal(await failedEdit.isVisible(), level >= 3, `failed edit row visibility at level ${level}`);
      if (level === 2 || level === 3) await shot(transcript.locator('.turn').last(), `failed-edit-level${level}`);
    }
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('shell-detail-ui passed: #26 failure hidden at L1–L2 + #33 live shell, levels 1–5 in both themes at 390px');
} finally {
  await browser.close();
}
