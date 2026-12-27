import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = process.env.CUI_COMPARE_SHOT_DIR
  ? path.resolve(process.env.CUI_COMPARE_SHOT_DIR)
  : path.resolve('out/ui-review/compare-pick');
await fs.mkdir(out, { recursive: true });

function fence(obj: Record<string, unknown>) {
  return '```clanker-ui\n' + JSON.stringify(obj, null, 2) + '\n```';
}

const COMPARE_SPEC = {
  type: 'compare',
  title: 'Replacement names for “Prompt Injections”',
  columns: [
    { label: 'Agent Guidance', badge: 'Pick', highlight: true },
    { label: 'Host Instructions' },
    { label: 'Host Context' },
    { label: 'Capability Notes' },
  ],
  rows: [
    { feature: 'Tone', values: ['Helpful & collaborative', 'Literal & transparent', 'Clean & technical', 'Light & minimal'] },
    { feature: 'Signals token discipline', values: ['Strong', 'Moderate', 'Moderate', 'Very strong'] },
    { feature: 'Fits Settings → Models', values: ['Agent Guidance', 'Host Instructions', 'Host Context', 'Capability Notes'] },
    {
      feature: 'Fits with Pure Agent Defaults',
      values: [
        'Disable all Clanker guidance…',
        'Disable all host instructions…',
        'Disable all host context…',
        'Disable all capability notes…',
      ],
    },
    { feature: 'Collision risk in Clanker', values: ['None', 'Low (Custom instructions)', 'Low (Context compaction)', 'None'] },
  ],
  actions: [
    { label: 'Use Agent Guidance', prompt: 'Rename all user-facing Prompt Injections labels to Agent Guidance across Settings, Atlas, and Wiki.' },
    { label: 'Use Host Instructions', prompt: 'Rename all user-facing Prompt Injections labels to Host Instructions across Settings, Atlas, and Wiki.' },
    { label: 'Use Host Context', prompt: 'Rename all user-facing Prompt Injections labels to Host Context across Settings, Atlas, and Wiki.' },
    { label: 'Use Capability Notes', prompt: 'Rename all user-facing Prompt Injections labels to Capability Notes across Settings, Atlas, and Wiki.' },
  ],
};

const browser = await chromium.launch({
  headless: true,
  args: ['--disable-dev-shm-usage', '--disable-gpu'],
});

try {
  for (const { theme, width, height, tag } of [
    { theme: 'dark', width: 820, height: 760, tag: 'dark-820' },
    { theme: 'light', width: 820, height: 760, tag: 'light-820' },
    { theme: 'dark', width: 360, height: 760, tag: 'dark-360' },
  ]) {
    const { page, problems } = await openChat(browser, { width, height, scale: 2, realTime: true });
    const send = (data: Record<string, unknown>) =>
      page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await page.evaluate((t) => {
      document.body.classList.remove('vscode-light', 'vscode-dark');
      document.body.classList.add('vscode-' + t);
    }, theme);

    await send({ type: 'userMessage', text: 'Compare replacement names for Prompt Injections.' });
    await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4' });
    await send({ type: 'delta', text: fence(COMPARE_SPEC) });
    await send({ type: 'turn_complete' });

    const card = page.locator('.cui-type-compare').first();
    await card.waitFor();

    // 1. Buttons live inside tfoot of the compare table, with zero external .cui-actions bar.
    assert.equal(await card.locator('.cui-actions').count(), 0, `${tag}: no external .cui-actions bar`);
    const footBtns = card.locator('table.cui-compare-table.has-col-actions tfoot.cui-compare-actions .cui-action-btn');
    assert.equal(await footBtns.count(), 4, `${tag}: 4 buttons aligned inside table footer`);

    // 2. Highlighted column button is automatically marked recommended + distinct accent color.
    const recBtn = card.locator('tfoot td.is-highlight .cui-action-btn.is-recommended.is-primary');
    assert.equal(await recBtn.count(), 1, `${tag}: recommended column button has .is-recommended.is-primary`);
    assert.equal((await recBtn.textContent())?.trim(), 'Use Agent Guidance');

    const contrastCheck = await card.evaluate((el) => {
      const rec = el.querySelector<HTMLElement>('tfoot td.is-highlight .cui-action-btn');
      const alt = el.querySelector<HTMLElement>('tfoot td:not(.is-highlight) .cui-action-btn');
      if (!rec || !alt) return null;
      const rcs = getComputedStyle(rec);
      const acs = getComputedStyle(alt);
      return {
        recBg: rcs.backgroundColor,
        recColor: rcs.color,
        altBg: acs.backgroundColor,
        altBorder: acs.borderTopColor,
        cardOverflow: el.scrollWidth > el.clientWidth + 2,
      };
    });
    assert.ok(contrastCheck, `${tag}: buttons exist`);
    assert.notEqual(contrastCheck.recBg, contrastCheck.altBg, `${tag}: recommended button stands out from secondary buttons`);
    assert.equal(contrastCheck.cardOverflow, false, `${tag}: zero card overflow`);

    await card.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.waitForTimeout(40);
    await card.screenshot({ path: path.join(out, `compare-${tag}.png`), animations: 'disabled' });

    // 3. Clicking when idle auto-fires immediately without wiping an unrelated composer draft.
    await page.locator('#promptInput').fill('Unrelated draft in progress');
    const sendsBefore = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'send').length);
    await recBtn.click();
    await page.waitForFunction((n) => (window as any).sent.filter((m: any) => m.type === 'send').length > n, sendsBefore);
    const lastSend = await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'send'));
    assert.equal(lastSend?.text, COMPARE_SPEC.actions[0].prompt, `${tag}: clicking choice when idle auto-sends`);
    assert.equal(await page.locator('#promptInput').inputValue(), 'Unrelated draft in progress', `${tag}: composer draft preserved`);

    // 4. While busy (the first send just made the chat busy), clicking another option auto-queues with a "1 pick" badge.
    const queuesBefore = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'queueTurn').length);
    await footBtns.nth(1).click();
    await page.waitForFunction((n) => (window as any).sent.filter((m: any) => m.type === 'queueTurn').length > n, queuesBefore);
    const queuedMsg = await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'queueTurn'));
    assert.equal(queuedMsg?.turn?.text, COMPARE_SPEC.actions[1].prompt, `${tag}: clicking choice while busy queues it`);
    assert.equal(queuedMsg?.turn?.uiPick?.count, 1, `${tag}: queued turn carries uiPick.count = 1`);

    const queueRow = page.locator('.turn-queue-item:not(.turn-queue-skeleton)').first();
    await queueRow.waitFor();
    const pickBadge = queueRow.locator('.turn-queue-attach-part.is-pick');
    await pickBadge.waitFor();
    assert.match((await pickBadge.textContent()) || '', /1\s*pick/, `${tag}: queue row shows "1 pick" badge`);
    assert.match((await pickBadge.getAttribute('title')) || '', /Use Host Instructions/, `${tag}: tooltip names the picked choice`);

    if (width >= 700) {
      const queueStrip = page.locator('.turn-queue-strip');
      await queueStrip.screenshot({ path: path.join(out, `queue-pick-${theme}.png`), animations: 'disabled' });
    }

    // 5. User can manually edit the queued pick prompt in the composer (double-click row).
    await queueRow.locator('.turn-queue-text').dblclick();
    assert.equal(
      await page.locator('#promptInput').inputValue(),
      COMPARE_SPEC.actions[1].prompt,
      `${tag}: clicking queued pick opens its prompt for manual editing`,
    );
    await page.locator('#promptInput').fill('Rename to Host Instructions and also update README.');
    await page.keyboard.press('Enter');
    const editedMsg = await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'editQueuedTurn'));
    assert.equal(editedMsg?.turn?.text, 'Rename to Host Instructions and also update README.');
    assert.equal(editedMsg?.turn?.uiPick?.count, 1, `${tag}: uiPick preserved after manual edit`);

    assert.deepEqual(problems, [], `zero console/page errors in ${tag}: ${JSON.stringify(problems)}`);
    await page.close();
  }
  console.log('clanker-ui-compare-pick-ui: PASS (dark 820px + light 820px + dark 360px)');
} finally {
  await browser.close();
}
