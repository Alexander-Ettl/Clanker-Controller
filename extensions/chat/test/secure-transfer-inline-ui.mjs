// The inline Secure Text Transfer box in the real chat page: renders from a clanker-ui block, explains itself behind the eye,
// hands key and text to the host (never into the chat), and empties the text once the host says it saved the file.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const out = process.env.CUI_SCREENSHOT_DIR ? path.resolve(process.env.CUI_SCREENSHOT_DIR) : path.resolve('out/ui-review/secure-transfer');
await fs.mkdir(out, { recursive: true });
const KEY = 'age1' + 'q'.repeat(58);
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const [width, theme] of [[820, 'dark'], [420, 'light']]) {
    const { page, problems } = await openChat(browser, { width, height: 760, scale: 2, realTime: true });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await page.evaluate((t) => { document.body.classList.remove('vscode-light', 'vscode-dark'); document.body.classList.add('vscode-' + t); }, theme);
    await send({ type: 'userMessage', text: 'I need to send a token to Sam.' });
    await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4' });
    await send({ type: 'delta', text: 'Use this box; the text is encrypted on your computer.\n\n```clanker-ui\n{"type":"secure"}\n```\n' });
    await send({ type: 'turn_complete' });

    const card = page.locator('.cui-type-secure');
    await card.waitFor();
    assert.equal(await card.locator('.cui-title').textContent(), 'Secure Text Transfer');
    const how = card.locator('.cui-secure-how');
    const eye = card.locator('.cui-secure-eye');
    assert.equal(await how.isVisible(), false, 'the explanation is hidden until the eye is clicked');
    await eye.click();
    assert.equal(await how.isVisible(), true);
    assert.equal(await eye.getAttribute('aria-expanded'), 'true');
    assert.match(await how.textContent(), /never enters the chat/);
    if (theme === 'dark') await card.screenshot({ path: path.join(out, 'secure-dark-open.png'), animations: 'disabled' });
    await eye.click();
    assert.equal(await how.isVisible(), false);

    // A bad key or empty text never reaches the host.
    await card.getByRole('button', { name: 'Encrypt and save' }).click();
    assert.match(await card.locator('.cui-secure-status').textContent(), /age public key/);
    await card.locator('input.cui-secure-input').fill(KEY);
    await card.getByRole('button', { name: 'Encrypt and save' }).click();
    assert.match(await card.locator('.cui-secure-status').textContent(), /Enter the text/);
    assert.equal(await page.evaluate(() => window.sent.filter((m) => m.type === 'secureTransferSave').length), 0);

    // The text is masked until Show is pressed; save posts key and text to the host once.
    const text = card.locator('textarea');
    await text.fill('gibberish xyzzy 123');
    assert.equal(await text.evaluate((node) => node.classList.contains('is-masked')), true);
    await card.getByRole('button', { name: 'Show' }).click();
    assert.equal(await text.evaluate((node) => node.classList.contains('is-masked')), false);
    await card.getByRole('button', { name: 'Encrypt and save' }).click();
    await page.waitForFunction(() => window.sent.some((m) => m.type === 'secureTransferSave'));
    const sent = await page.evaluate(() => window.sent.filter((m) => m.type === 'secureTransferSave'));
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0].recipient, sent[0].text], [KEY, 'gibberish xyzzy 123']);
    assert.equal(await card.getByRole('button', { name: 'Encrypt and save' }).isDisabled(), true, 'busy while the host works');

    await send({ type: 'secureTransferResult', id: sent[0].id, ok: true, file: '/home/me/Clanker Secure Transfer/secure-transfer-1.age' });
    await card.locator('.cui-secure-status.is-ok').waitFor();
    assert.match(await card.locator('.cui-secure-status').textContent(), /Saved encrypted file: .*secure-transfer-1\.age/);
    assert.equal(await text.inputValue(), '', 'the text is emptied after saving');
    assert.equal(await page.locator('body').evaluate((body) => body.textContent.includes('gibberish xyzzy')), false, 'the text is nowhere on the page');
    await card.screenshot({ path: path.join(out, `secure-${theme}-saved.png`), animations: 'disabled' });

    // A host error keeps the text so nothing is lost.
    await text.fill('second try');
    await card.getByRole('button', { name: 'Encrypt and save' }).click();
    await page.waitForFunction(() => window.sent.filter((m) => m.type === 'secureTransferSave').length === 2);
    const second = await page.evaluate(() => window.sent.filter((m) => m.type === 'secureTransferSave')[1]);
    await send({ type: 'secureTransferResult', id: second.id, ok: false, error: 'That is not a valid age public key. Check it for typos.' });
    await card.locator('.cui-secure-status.is-error').waitFor();
    assert.equal(await text.inputValue(), 'second try');

    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.cui-card')].some((c) => c.scrollWidth > c.clientWidth + 2)), false, `no overflow at ${width}px`);
    assert.deepEqual(problems, [], JSON.stringify(problems));
    await page.close();
  }
  console.log('secure-transfer-inline-ui: PASS (dark 820px + light 420px)');
} finally {
  await browser.close();
}
