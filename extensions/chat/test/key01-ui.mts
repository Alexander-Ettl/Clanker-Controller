// Playwright visual + behavioral verification for KEY-01 (Settings -> Safety & Privacy -> Secure Text Transfer,
// Create my key pair one-time dialog, Open an encrypted file in-memory decryptor, and inline secure block dropdown).
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { generateIdentity, encryptToRecipient, decryptWithIdentity } = require('../lib/age-x25519.ts');

const out = process.env.KEY01_SCREENSHOT_DIR
  ? path.resolve(process.env.KEY01_SCREENSHOT_DIR)
  : path.resolve('out/ui-review/key01');
await fs.mkdir(out, { recursive: true });

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });

try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 920, height: 800, scale: 2, realTime: true });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await page.evaluate((t) => {
      document.body.classList.remove('vscode-light', 'vscode-dark');
      document.body.classList.add('vscode-' + t);
    }, theme);

    const samId = generateIdentity();
    const myId = generateIdentity();
    const savedRecipients = [
      { id: 'rec-sam', name: 'Sam', recipient: samId.recipient, createdAt: 1700000000000 },
    ];

    // 1. Open Settings -> Safety & Privacy
    await send({ type: 'openSettings', tab: 'safety' });
    await page.locator('#settingsModal').waitFor({ state: 'visible' });
    const group = page.locator('#settingsModal [data-pane="safety"] [data-role="secureTransferGroup"]');
    await group.waitFor({ state: 'visible' });
    await send({ type: 'secureRecipientsList', recipients: savedRecipients });

    // Live validation refuses private keys in the Recipients form
    const nameInput = group.locator('[data-role="stAddName"]');
    const keyInput = group.locator('[data-role="stAddKey"]');
    const addBtn = group.locator('[data-role="stAddBtn"]');
    const addStatus = group.locator('[data-role="stAddStatus"]');

    await nameInput.fill('Accidental');
    await keyInput.fill(samId.secretKey);
    assert.equal(await addBtn.isDisabled(), true, 'Add button must stay disabled when a private key is pasted');
    assert.match(await addStatus.textContent(), /Never paste a private key/);

    // Clear and test valid key live validation
    const alexId = generateIdentity();
    await nameInput.fill('Alex');
    await keyInput.fill(alexId.recipient);
    assert.equal(await addBtn.isDisabled(), false, 'Add button enables for valid age1 public key');
    await addBtn.click();
    await page.waitForFunction(() => window.sent.some((m) => m.type === 'secureRecipientsAdd'));
    const addMsg = await page.evaluate(() => window.sent.find((m) => m.type === 'secureRecipientsAdd'));
    assert.equal(addMsg.name, 'Alex');
    assert.equal(addMsg.recipient, alexId.recipient);

    const twoRecipients = [
      ...savedRecipients,
      { id: 'rec-alex', name: 'Alex', recipient: alexId.recipient, createdAt: 1700000001000 },
    ];
    await send({
      type: 'secureRecipientsList',
      requestId: addMsg.requestId,
      added: twoRecipients[1],
      recipients: twoRecipients,
    });
    assert.equal(await group.locator('.cs-st-item').count(), 2);

    // Screenshot 1: Settings -> Safety & Privacy -> Secure Text Transfer card
    await group.scrollIntoViewIfNeeded();
    await group.screenshot({
      path: path.join(out, `settings-secure-transfer-${theme}.png`),
      animations: 'disabled',
    });

    // 2. Create my key pair: one-time dialog, checkbox gating, public-key-only save, and wipe on close
    await group.locator('[data-role="stCreateKeyBtn"]').click();
    await page.waitForFunction(() => window.sent.some((m) => m.type === 'secureKeygen'));
    await send({
      type: 'secureKeygenResult',
      ok: true,
      requestId: 'st-keygen',
      recipient: myId.recipient,
      secretKey: myId.secretKey,
      suggestedName: 'Me',
    });

    const keyDialog = page.locator('[data-role="stKeypairDialog"]');
    await keyDialog.waitFor({ state: 'visible' });
    assert.equal(await keyDialog.locator('[data-role="stKeypairSecret"]').textContent(), myId.secretKey);
    assert.match(await keyDialog.textContent(), /never stores this private key/i);

    const confirmBox = keyDialog.locator('[data-role="stKeypairConfirm"]');
    const saveKeyBtn = keyDialog.locator('[data-role="stKeypairSave"]');
    assert.equal(await saveKeyBtn.isDisabled(), true, 'Save public key button must be disabled before confirmation');

    // Screenshot 2: Create Key Pair one-time modal
    await keyDialog.screenshot({
      path: path.join(out, `keypair-dialog-${theme}.png`),
      animations: 'disabled',
    });

    await confirmBox.check();
    assert.equal(await saveKeyBtn.isDisabled(), false, 'Save public key button enables after checking confirmation');
    await saveKeyBtn.click();

    await page.waitForFunction(() => window.sent.filter((m) => m.type === 'secureRecipientsAdd').length === 2);
    const saveMeMsg = await page.evaluate(() => window.sent.filter((m) => m.type === 'secureRecipientsAdd')[1]);
    assert.equal(saveMeMsg.recipient, myId.recipient, 'Only the public key is sent to save');
    assert.equal(JSON.stringify(saveMeMsg).includes('AGE-SECRET-KEY-'), false, 'Secret key must never be sent to recipients store');

    const threeRecipients = [
      ...twoRecipients,
      { id: 'rec-me', name: 'Me', recipient: myId.recipient, createdAt: 1700000002000 },
    ];
    await send({
      type: 'secureRecipientsList',
      requestId: saveMeMsg.requestId,
      added: threeRecipients[2],
      recipients: threeRecipients,
    });
    await keyDialog.waitFor({ state: 'detached' });

    // Verify private key is completely wiped from DOM after dialog closes
    const bodyAfterKeygen = await page.evaluate(() => document.body.textContent || '');
    assert.equal(bodyAfterKeygen.includes(myId.secretKey), false, 'Private key must be wiped from DOM on close');

    // 3. Open an encrypted file: masked private key, real in-memory decrypt, copy, wipe on close
    const sampleSecret = 'CANARY-DEPLOY-TOKEN-99182\nENV=production';
    const ciphertext = encryptToRecipient(myId.recipient, Buffer.from(sampleSecret, 'utf8'));

    await group.locator('[data-role="stOpenFileBtn"]').click();
    const decryptDialog = page.locator('[data-role="stDecryptDialog"]');
    await decryptDialog.waitFor({ state: 'visible' });

    const decryptSubmit = decryptDialog.locator('[data-role="stDecryptSubmit"]');
    const decryptKeyInput = decryptDialog.locator('[data-role="stDecryptKeyInput"]');
    assert.equal(await decryptKeyInput.getAttribute('type'), 'password', 'Private key input must be masked');
    assert.equal(await decryptSubmit.isDisabled(), true);

    await decryptDialog.locator('[data-role="stPickFileBtn"]').click();
    await page.waitForFunction(() => window.sent.some((m) => m.type === 'secureDecryptPickFile'));
    await send({
      type: 'secureDecryptFilePicked',
      ok: true,
      requestId: 'st-pick',
      token: 'tok-mem-1',
      fileName: 'deploy-token.age',
      size: ciphertext.length,
    });
    assert.equal(await decryptDialog.locator('[data-role="stPickedFile"]').textContent(), 'deploy-token.age');

    await decryptKeyInput.fill(myId.secretKey);
    assert.equal(await decryptSubmit.isDisabled(), false);
    await decryptSubmit.click();
    await page.waitForFunction(() => window.sent.some((m) => m.type === 'secureDecryptRun'));
    const decReq = await page.evaluate(() => window.sent.find((m) => m.type === 'secureDecryptRun'));
    assert.equal(decReq.token, 'tok-mem-1');

    // Decrypt with real crypto right here to simulate host response
    const decryptedText = decryptWithIdentity(ciphertext, decReq.secretKey).toString('utf8');
    assert.equal(decryptedText, sampleSecret);
    await send({
      type: 'secureDecryptResult',
      ok: true,
      requestId: decReq.requestId,
      plaintext: decryptedText,
      fileName: 'deploy-token.age',
    });

    const outArea = decryptDialog.locator('[data-role="stDecryptOutput"]');
    await outArea.waitFor({ state: 'visible' });
    assert.equal(await outArea.inputValue(), sampleSecret);

    // Screenshot 3: Open Encrypted File decrypted modal
    await decryptDialog.screenshot({
      path: path.join(out, `decrypt-dialog-${theme}.png`),
      animations: 'disabled',
    });

    // Close wipes key & plaintext immediately and notifies host to drop ciphertext cache
    await decryptDialog.locator('[data-role="stDecryptCancel"]').click();
    await decryptDialog.waitFor({ state: 'detached' });
    await page.waitForFunction(() => window.sent.some((m) => m.type === 'secureDecryptClose'));

    const domAfterDecrypt = await page.evaluate(() => ({
      text: document.body.textContent || '',
      inputs: [...document.querySelectorAll('input, textarea')].map((el) => el.value).join('\n'),
    }));
    assert.equal(domAfterDecrypt.text.includes(sampleSecret), false, 'Plaintext must not remain in DOM text');
    assert.equal(domAfterDecrypt.inputs.includes(sampleSecret), false, 'Plaintext must not remain in any input');
    assert.equal(domAfterDecrypt.inputs.includes(myId.secretKey), false, 'Secret key must not remain in any input');

    // 4. Close Settings and verify inline `secure` block shows saved-recipients dropdown & pre-selects by name
    await page.locator('#settingsModal .fs-modal-close').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden' });

    await send({ type: 'userMessage', text: 'Send Sam a token.' });
    await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4' });
    await send({
      type: 'delta',
      text: 'Encrypt to Sam:\n\n```clanker-ui\n{"type":"secure","recipient":"Sam"}\n```\n',
    });
    await send({ type: 'turn_complete' });

    const card = page.locator('.cui-type-secure');
    await card.waitFor({ state: 'visible' });
    const dropdown = card.locator('select.cui-secure-select');
    await dropdown.waitFor({ state: 'visible' });
    assert.equal(await dropdown.inputValue(), samId.recipient, 'Inline secure block pre-selects saved recipient by name');
    assert.equal(await card.locator('input.cui-secure-input').isHidden(), true, 'Custom paste input hidden when saved recipient selected');

    await dropdown.selectOption('__custom__');
    assert.equal(await card.locator('input.cui-secure-input').isVisible(), true, 'Custom paste input appears when choosing Paste another key');

    // No horizontal overflow or runtime errors
    const hasOverflow = await page.evaluate(() => {
      const sheet = document.querySelector('#settingsModal .fs-modal-sheet');
      const cards = [...document.querySelectorAll('.cui-card')];
      return cards.some((c) => c.scrollWidth > c.clientWidth + 2) || (sheet ? sheet.scrollWidth > sheet.clientWidth + 2 : false);
    });
    assert.equal(hasOverflow, false, `no horizontal overflow in ${theme} theme`);
    assert.deepEqual(problems, [], `runtime errors in ${theme}: ${JSON.stringify(problems)}`);

    await page.close();
  }
  console.log(`key01-ui: PASS (dark + light, screenshots in ${out})`);
} finally {
  await browser.close();
}
