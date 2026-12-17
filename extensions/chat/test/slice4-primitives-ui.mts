import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = process.env.CUI_SCREENSHOT_DIR
  ? path.resolve(process.env.CUI_SCREENSHOT_DIR)
  : path.resolve('out/ui-review/slice4-primitives');
await fs.mkdir(out, { recursive: true });

function fence(obj: Record<string, unknown>) {
  return '```clanker-ui\n' + JSON.stringify(obj, null, 2) + '\n```';
}

const SHOWCASE_MESSAGE = [
  'Cross-profession interactive review package (mechatronics schedule, legal redline, clinical/DFM pre-flight):',
  '',
  fence({
    type: 'timeline',
    title: 'PLC & Film Rig Synchronization',
    subtitle: '400 ms motion-control shot cycle · <img src=x onerror=alert(1)>',
    unit: 'ms',
    tracks: [
      {
        label: 'Dolly Axis',
        items: [
          { label: 'Ramp in', start: 0, end: 110, status: 'done', note: 'S-curve 2.4 m/s²' },
          { label: 'Hero track', start: 110, end: 320, status: 'active', note: 'Constant velocity 1.2 m/s' },
          { label: 'Cue mark', start: 320, status: 'info', note: 'Shutter sync pulse' },
        ],
      },
      {
        label: 'Focus Motor',
        items: [
          { label: 'Rack 1.8m → 0.9m', start: 95, end: 245, status: 'risk', note: 'Tight torque margin at peak speed' },
          { label: 'Hold', start: 245, end: 380, status: 'done', note: 'Locked on subject' },
        ],
      },
    ],
  }),
  '',
  fence({
    type: 'diff',
    title: 'MSA Redline Review',
    subtitle: 'Counterparty markup against standard commercial template',
    beforeLabel: 'Standard Template',
    afterLabel: 'Counterparty Markup',
    items: [
      {
        id: 'clause-4.2',
        label: 'Clause 4.2 · Liability Cap',
        severity: 'high',
        before: 'Aggregate liability shall not exceed 12 months of fees paid under this Agreement.',
        after: 'Aggregate liability shall be unlimited for indirect, incidental, and consequential damages.',
        note: 'Removes standard consequential-damages exclusion.',
      },
      {
        id: 'clause-8.1',
        label: 'Clause 8.1 · Payment Terms',
        severity: 'low',
        before: 'Undisputed invoices are due within Net 30 calendar days.',
        after: 'Undisputed invoices are due within Net 45 calendar days.',
      },
    ],
    actions: [
      { label: 'Draft redline response', prompt: 'Draft a concise counter-proposal for the flagged MSA clauses.', variant: 'primary' },
    ],
  }),
  '',
  fence({
    type: 'checklist',
    title: 'Injection-Molding DFM Pre-Flight',
    subtitle: 'Housing Rev C · ABS-PC · 2-cavity tool',
    items: [
      {
        id: 'draft',
        label: 'Draft angle ≥ 1.5° on textured side walls',
        detail: 'SPI-B2 matte finish requires additional draft clearance',
        checked: true,
        severity: 'blocker',
        badge: 'CAD',
      },
      {
        id: 'wall',
        label: 'Uniform nominal wall thickness (2.2 mm ± 15%)',
        detail: 'Check boss-to-wall ratio ≤ 0.6× to prevent sink marks',
        checked: false,
        severity: 'blocker',
        badge: 'Moldflow',
      },
      {
        id: 'gate',
        label: 'Gate vestige placed outside cosmetic A-surface',
        checked: false,
        severity: 'warn',
      },
    ],
  }),
].join('\n');

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const [width, theme] of [[820, 'dark'], [420, 'light']] as const) {
    const { page, problems } = await openChat(browser, { width, height: 920, scale: 2, realTime: true });
    const send = (data: Record<string, unknown>) =>
      page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await page.evaluate((t) => {
      document.body.classList.remove('vscode-light', 'vscode-dark');
      document.body.classList.add('vscode-' + t);
    }, theme);

    await send({ type: 'userMessage', text: 'Prepare the cross-profession review widgets.' });
    await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4' });
    await send({ type: 'delta', text: SHOWCASE_MESSAGE });
    await send({ type: 'turn_complete' });

    const timelineCard = page.locator('.cui-card.cui-type-timeline');
    const diffCard = page.locator('.cui-card.cui-type-diff');
    const checklistCard = page.locator('.cui-card.cui-type-checklist');
    await checklistCard.waitFor();

    // Strict XSS check
    assert.equal(await page.locator('.cui-card img, .cui-card script, .cui-card iframe').count(), 0);
    assert.match(await timelineCard.locator('.cui-subtitle').textContent() || '', /<img src=x onerror=alert\(1\)>/);

    // 1. Timeline interaction: clicking a bar pins detail readout & spawns .ui-delta-chip
    const riskBar = timelineCard.locator('.cui-tl-item.is-risk');
    await riskBar.click();
    assert.equal(await riskBar.getAttribute('aria-pressed'), 'true');
    assert.match(await timelineCard.locator('.cui-tl-detail').textContent() || '', /Rack 1\.8m → 0\.9m/);

    const deltaChip = page.locator('.composer-context-strip .ui-delta-chip');
    await deltaChip.waitFor();
    assert.match(await deltaChip.textContent() || '', /UI delta/);
    assert.match(await deltaChip.textContent() || '', /Rack 1\.8m → 0\.9m/);

    // 2. Diff interaction: click Flag on Clause 4.2 + Accept on Clause 8.1
    assert.ok((await diffCard.locator('.cui-diff-del').count()) >= 1, 'redline deletions highlighted');
    assert.ok((await diffCard.locator('.cui-diff-ins').count()) >= 1, 'redline additions highlighted');
    const clause4 = diffCard.locator('.cui-diff-hunk[data-diff-id="clause-4.2"]');
    const clause8 = diffCard.locator('.cui-diff-hunk[data-diff-id="clause-8.1"]');
    await clause4.locator('.cui-diff-pill[data-diff-action="flag"]').click();
    await clause8.locator('.cui-diff-pill[data-diff-action="accept"]').click();
    assert.equal(await clause4.locator('.cui-diff-pill[data-diff-action="flag"]').getAttribute('aria-pressed'), 'true');
    assert.match(await diffCard.locator('.cui-diff-summary').textContent() || '', /1 flagged · 1 accepted/);
    assert.match(await deltaChip.textContent() || '', /1 flagged/);

    // 3. Checklist interaction: toggle second item -> 2 / 3 done & updates .ui-delta-chip
    assert.equal(await checklistCard.locator('.cui-check-progress-text').textContent(), '1 / 3 done');
    const wallRow = checklistCard.locator('.cui-check-row[data-check-id="wall"]');
    await wallRow.locator('input[type="checkbox"]').click();
    assert.equal(await checklistCard.locator('.cui-check-progress-text').textContent(), '2 / 3 done');
    assert.match(await deltaChip.textContent() || '', /2\/3 checked/);

    // Verify tooltip contains full structured details
    const tooltip = await deltaChip.getAttribute('title');
    assert.ok(tooltip && tooltip.includes('MSA Redline Review') && tooltip.includes('Injection-Molding DFM Pre-Flight'));

    // Capture tight individual card screenshots (centered cleanly away from top scroll fade)
    const centerAndShot = async (loc: ReturnType<typeof page.locator>, file: string) => {
      await loc.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.waitForTimeout(40);
      await loc.screenshot({ path: path.join(out, file), animations: 'disabled' });
    };
    if (theme === 'dark') {
      await centerAndShot(timelineCard, 'timeline-dark.png');
      await centerAndShot(diffCard, 'diff-dark.png');
      await centerAndShot(checklistCard, 'checklist-dark.png');
      const composeRow = page.locator('.compose-row');
      await composeRow.screenshot({ path: path.join(out, 'ui-delta-chip-dark.png'), animations: 'disabled' });
    } else {
      await centerAndShot(timelineCard, 'timeline-light.png');
      await centerAndShot(diffCard, 'diff-light.png');
      await centerAndShot(checklistCard, 'checklist-light.png');
    }

    // 4. Verify clear × button removes the chip cleanly, then re-toggle to test send attachment
    await deltaChip.locator('.ui-delta-chip-clear').click();
    assert.equal(await deltaChip.count(), 0, 'clearing UI delta chip removes it from composer');

    // Re-trigger one interaction (toggle gate item on checklist)
    await checklistCard.locator('.cui-check-row[data-check-id="gate"] input[type="checkbox"]').click();
    await deltaChip.waitFor();
    assert.match(await deltaChip.textContent() || '', /3\/3 checked/);

    // 5. Existing action prefill still works without auto-sending
    const sentBeforePrefill = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'send').length);
    await diffCard.locator('.cui-action-btn.is-primary').click();
    assert.equal(
      await page.locator('#promptInput').inputValue(),
      'Draft a concise counter-proposal for the flagged MSA clauses.',
    );
    const sentAfterPrefill = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'send').length);
    assert.equal(sentAfterPrefill, sentBeforePrefill, 'action button must prefill only');

    // 6. Sending the prompt attaches [UI state delta — ...] and clears .ui-delta-chip
    await page.locator('#promptInput').fill('Please proceed with the updated gate state.');
    await page.locator('#sendBtn').click();
    await page.waitForFunction((prev) => (window as any).sent.filter((m: any) => m.type === 'send').length > prev, sentAfterPrefill);
    const lastSent = await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'send'));
    assert.ok(lastSent, 'expected outgoing send message');
    assert.match(lastSent.text, /Please proceed with the updated gate state\./);
    assert.match(lastSent.text, /\[UI state delta — Injection-Molding DFM Pre-Flight: 3\/3 checked/);
    assert.equal(await deltaChip.count(), 0, 'UI delta chip clears automatically after send');

    // Zero horizontal overflow inside cards
    const overflows = await page.evaluate(() =>
      [...document.querySelectorAll('.cui-card')].some((c) => c.scrollWidth > c.clientWidth + 2),
    );
    assert.equal(overflows, false, `no card overflow in ${theme} (${width}px)`);

    assert.deepEqual(problems, [], `zero console/page errors in ${theme}: ${JSON.stringify(problems)}`);
    await page.close();
  }
  console.log('slice4-primitives-ui: PASS (dark 820px + light 420px)');
} finally {
  await browser.close();
}
