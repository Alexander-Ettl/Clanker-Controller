// Playwright visual + behavioral verification for SECRET-01:
// 1. Composer + menu -> Secret Drop… item next to Secure Text Transfer…
// 2. Safe reference insertion & in-chat audit notices (zero secret values)
// 3. Settings -> Safety & Privacy -> Secret Drop card (dark + light screenshots)
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = process.env.SECRET01_SCREENSHOT_DIR
  ? path.resolve(process.env.SECRET01_SCREENSHOT_DIR)
  : path.resolve('out/ui-review/secret01');
await fs.mkdir(out, { recursive: true });

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });

try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 920, height: 820, scale: 2, realTime: true });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await page.evaluate((t) => {
      document.body.classList.remove('vscode-light', 'vscode-dark');
      document.body.classList.add('vscode-' + t);
    }, theme);

    // 1. Composer + menu has Secret Drop… right next to Secure Text Transfer…
    await page.locator('#attachBtn').click();
    const plusMenu = page.locator('#plusMenu');
    await plusMenu.waitFor({ state: 'visible' });
    const secretDropItem = plusMenu.locator('[data-plus-action="secretDrop"]');
    await secretDropItem.waitFor({ state: 'visible' });
    assert.match(await secretDropItem.textContent(), /Secret Drop…/);

    if (theme === 'dark') {
      await plusMenu.screenshot({
        path: path.join(out, 'plus-menu-secret-drop-dark.png'),
        animations: 'disabled',
      });
    }

    await secretDropItem.click();
    await page.waitForFunction(() => window.sent.some((m) => m.type === 'openSecretDrop'));

    // 2. Safe reference insertion into composer (name only, never value) + in-chat audit notices
    await send({ type: 'insertSecretDropRef', name: 'WINDOWS_VM_PW' });
    const composerValue = await page.locator('#promptInput').inputValue();
    assert.match(composerValue, /Secret `WINDOWS_VM_PW` stored in Secret Drop \(use `clanker-secret run WINDOWS_VM_PW -- <command>`\)/);

    await send({
      type: 'secretDropAudit',
      entry: { at: Date.now() - 120_000, name: 'WINDOWS_VM_PW', command: 'ssh-copy-id admin@vm.local', outcome: 'approved', exitCode: 0 },
    });
    await send({
      type: 'secretDropAudit',
      entry: { at: Date.now() - 30_000, name: 'STRIPE_TEST_KEY', command: 'curl https://api.stripe.com/v1/charges', outcome: 'denied', exitCode: 126 },
    });
    const transcriptText = await page.locator('#transcript').textContent();
    assert.match(transcriptText, /Secret Drop: WINDOWS_VM_PW/);
    assert.match(transcriptText, /Secret Drop: STRIPE_TEST_KEY/);

    // 3. Open Settings -> Safety & Privacy -> Secret Drop
    await send({ type: 'openSettings', tab: 'safety' });
    await page.locator('#settingsModal').waitFor({ state: 'visible' });
    await page.waitForFunction(() => window.sent.some((m) => m.type === 'secretDropList'));

    const group = page.locator('#settingsModal [data-pane="safety"] [data-role="secretDropGroup"]');
    await group.waitFor({ state: 'visible' });

    const now = Date.now();
    const initialSecrets = [
      {
        name: 'STRIPE_TEST_KEY',
        description: 'Sandbox billing API key',
        createdAt: now - 86_400_000 * 4,
        lastUsedAt: now - 420_000,
        useCount: 3,
      },
      {
        name: 'WINDOWS_VM_PW',
        description: 'Local Windows VM admin password',
        createdAt: now - 86_400_000 * 2,
        lastUsedAt: now - 3_600_000 * 5,
        useCount: 1,
      },
      {
        name: 'DEPLOY_SSH_PASSPHRASE',
        description: 'Staging deploy key passphrase',
        createdAt: now - 600_000,
        useCount: 0,
      },
    ];
    const initialAudit = [
      { at: now - 86_400_000, name: 'OLD_STAGING_TOKEN', command: '', outcome: 'revoked' },
      { at: now - 3_600_000 * 5, name: 'WINDOWS_VM_PW', command: 'xfreerdp /v:192.168.122.10 /u:admin', outcome: 'approved', exitCode: 0 },
      { at: now - 600_000, name: 'STRIPE_TEST_KEY', command: 'curl -s https://api.stripe.com/v1/balance', outcome: 'denied', exitCode: 126 },
      { at: now - 420_000, name: 'STRIPE_TEST_KEY', command: 'node scripts/verify-stripe-sandbox.mjs', outcome: 'approved', exitCode: 0 },
    ];

    await send({ type: 'secretDropState', secrets: initialSecrets, audit: initialAudit });
    assert.equal(await group.locator('.cs-sd-item').count(), 3);

    // Expand Recent audit log so visual review covers both stored secrets and audit entries
    const auditDetails = group.locator('[data-role="sdAuditDetails"]');
    await auditDetails.locator('summary').click();
    assert.equal(await group.locator('.cs-sd-audit-row').count(), 4);

    // Tight crop screenshot of Settings -> Safety & Privacy -> Secret Drop
    await group.scrollIntoViewIfNeeded();
    await group.screenshot({
      path: path.join(out, `settings-secret-drop-${theme}.png`),
      animations: 'disabled',
    });

    // Verify Add secret… button posts openSecretDrop with fromSettings: true
    await group.locator('[data-role="sdAddBtn"]').click();
    await page.waitForFunction(() => window.sent.some((m) => m.type === 'openSecretDrop' && m.fromSettings === true));

    // Verify Revoke button posts secretDropRevoke and UI updates cleanly
    await group.locator('[data-role="sdRevokeBtn"][data-name="DEPLOY_SSH_PASSPHRASE"]').click();
    await page.waitForFunction(() => window.sent.some((m) => m.type === 'secretDropRevoke' && m.name === 'DEPLOY_SSH_PASSPHRASE'));

    await send({
      type: 'secretDropState',
      revokedName: 'DEPLOY_SSH_PASSPHRASE',
      secrets: initialSecrets.filter((s) => s.name !== 'DEPLOY_SSH_PASSPHRASE'),
      audit: [
        ...initialAudit,
        { at: now, name: 'DEPLOY_SSH_PASSPHRASE', command: '', outcome: 'revoked' },
      ],
    });
    assert.equal(await group.locator('.cs-sd-item').count(), 2);
    assert.match(await group.locator('[data-role="sdStatus"]').textContent(), /Revoked "DEPLOY_SSH_PASSPHRASE"/);

    // Verify no horizontal overflow or runtime errors
    const hasOverflow = await page.evaluate(() => {
      const sheet = document.querySelector('#settingsModal .fs-modal-sheet');
      const card = document.querySelector('[data-role="secretDropCard"]');
      return (sheet ? sheet.scrollWidth > sheet.clientWidth + 2 : false)
        || (card ? card.scrollWidth > card.clientWidth + 2 : false);
    });
    assert.equal(hasOverflow, false, `no horizontal overflow in ${theme} theme`);
    assert.deepEqual(problems, [], `runtime errors in ${theme}: ${JSON.stringify(problems)}`);

    await page.close();
  }
  console.log(`secret01-ui: PASS (dark + light, screenshots in ${out})`);
} finally {
  await browser.close();
}
