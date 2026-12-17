import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve(process.env.POLICY_HOOK_OUT || 'out/ui-review/policy-hook');
fs.mkdirSync(outDir, { recursive: true });

async function applyTheme(page: any, theme: 'dark' | 'light') {
  if (theme !== 'light') return;
  await page.evaluate(() => {
    document.body.classList.remove('vscode-dark');
    document.body.classList.add('vscode-light');
    document.documentElement.style.setProperty('--vscode-editor-background', '#f2f1ed');
    document.documentElement.style.setProperty('--vscode-sideBar-background', '#f2f1ed');
    document.documentElement.style.setProperty('--vscode-editor-foreground', '#1f1f1f');
    document.documentElement.style.setProperty('--vscode-foreground', '#1f1f1f');
    document.documentElement.style.setProperty('--vscode-descriptionForeground', '#666666');
  });
}

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width: 920, height: 740 });
    const send = (data: any) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await applyTheme(page, theme);

    // Open Settings -> Safety & Privacy
    await send({ type: 'openSettingsTab', tab: 'safety' });
    await page.clock.runFor(160);

    const toggle = page.locator('[data-role="policyHookEnabled"]');
    await toggle.waitFor({ state: 'visible' });
    const configRow = page.locator('[data-role="policyHookConfig"]');
    assert.equal(await configRow.isVisible(), false, 'Policy script command row hidden when disabled');

    // Toggle ON -> reveals script input, Browse, and Save
    await page.evaluate(() => { (window as any).sent.length = 0; });
    await toggle.click();
    await page.clock.runFor(100);
    assert.equal(await configRow.isVisible(), true, 'Policy script command row visible when enabled');

    const cmdInput = page.locator('[data-role="policyHookCommand"]');
    await cmdInput.fill('./scripts/check-policy.sh');
    await page.locator('[data-role="policyHookSave"]').click();
    await page.clock.runFor(80);

    const saved = await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'setPolicyHook'));
    assert.equal(saved?.enabled, true);
    assert.equal(saved?.command, './scripts/check-policy.sh');

    const group = toggle.locator('xpath=ancestor::div[contains(@class,"cs-grp")]');
    await group.scrollIntoViewIfNeeded();
    await page.clock.runFor(80);
    const box = await group.boundingBox();
    assert.ok(box, 'Policy Verification group bounding box present');
    await page.screenshot({
      path: path.join(outDir, `policy-verification-${theme}.png`),
      clip: {
        x: Math.max(0, box.x - 10),
        y: Math.max(0, box.y - 10),
        width: Math.min(920 - Math.max(0, box.x - 10), box.width + 20),
        height: Math.min(740 - Math.max(0, box.y - 10), box.height + 20),
      },
    });

    assert.deepEqual(problems, [], `Unexpected console/page errors (${theme}): ${JSON.stringify(problems)}`);
    await page.close();
  }
  console.log('policy-hook-ui.mts PASS');
} finally {
  await browser.close();
}
