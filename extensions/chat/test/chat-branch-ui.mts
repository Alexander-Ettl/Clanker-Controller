import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

// A non-interrupting send to another model forks a linked branch chat (ChatRun.branchTurn).
// The parent turn shows a branch card in the branch model's colour; the branch chat shows where it came from.
const outDir = path.resolve(process.env.CHAT_BRANCH_OUT || 'out/ui-review/chat-branch');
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

const branch = {
  chatId: 'branch-child', prompt: 'How is it going? Check what Gemini has changed so far.',
  modelId: 'gpt-6-3-astra-high', agent: 'codex', modelLabel: 'GPT 6.3 Astra High',
  parentAgent: 'gemini', parentLabel: 'Gemini Helium High', userIndex: 0, status: 'running',
};

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width: 660, height: 560 });
    const send = (data: any) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await applyTheme(page, theme);

    // 1. Live: the parent turn is still running when the branch starts.
    await send({
      type: 'chatLoaded',
      running: { agentId: 'gemini', modelLabel: 'Gemini Helium High', startedAt: Date.now() - 300_000 },
      chat: { id: `parent-${theme}`, modelId: 'gemini-helium-high', messages: [
        { role: 'user', text: 'Make the Atlas component map load at least twice as fast.' },
        { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini Helium High', text: 'Profiling the preview queue first.' },
      ] },
    });
    await page.clock.runFor(120);
    await send({ type: 'chatBranch', branch });
    await page.clock.runFor(120);
    const card = page.locator('.chat-branch[data-branch-chat="branch-child"]');
    await card.waitFor({ state: 'visible' });
    assert.equal(await card.getAttribute('data-status'), 'running');
    assert.equal(await card.getAttribute('data-agent'), 'codex');
    assert.match(await card.textContent() || '', /GPT 6\.3 Astra High/);
    assert.match(await card.textContent() || '', /Gemini Helium High keeps working/);
    assert.equal(await card.evaluate((el) => Boolean(el.closest('.turn')?.querySelector('.msg-group-user[data-user-index="0"]'))), true, 'card sits in the turn it branched from');
    const shot = async (name: string, el: any) => {
      const box = await el.boundingBox();
      assert.ok(box);
      await page.screenshot({ path: path.join(outDir, `${name}-${theme}.png`), clip: { x: 0, y: Math.max(0, box.y - 70), width: 660, height: Math.min(560 - Math.max(0, box.y - 70), box.height + 86) } });
    };
    await shot('running', card);

    // 2. The branch answered: the same card updates in place, no duplicate.
    await send({ type: 'chatBranch', branch: { ...branch, status: 'done', excerpt: 'Gemini has changed 6 files. The preview queue now loads 4 at a time; tests have not been run yet.' } });
    await page.clock.runFor(120);
    assert.equal(await page.locator('.chat-branch').count(), 1);
    assert.equal(await card.getAttribute('data-status'), 'done');
    assert.match(await card.textContent() || '', /6 files/);
    await shot('done', card);

    // 3. Opening the card switches to the branch chat.
    await page.evaluate(() => { (window as any).sent.length = 0; });
    await card.click();
    const sent = await page.evaluate(() => [...(window as any).sent]);
    assert.ok(sent.some((m: any) => m.type === 'restoreChat' && m.id === 'branch-child'));

    // 4. Reload: stored branches render without a live message.
    await send({ type: 'chatLoaded', chat: { id: `parent-${theme}`, modelId: 'gemini-helium-high', branches: [{ ...branch, status: 'stopped' }], messages: [
      { role: 'user', text: 'Make the Atlas component map load at least twice as fast.' },
      { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini Helium High', text: 'Done.' },
    ] } });
    await page.clock.runFor(120);
    assert.equal(await page.locator('.chat-branch[data-status="stopped"]').count(), 1);

    // 5. The branch chat names where it split off and links back.
    await send({ type: 'chatLoaded', chat: { id: 'branch-child', modelId: 'gpt-6-3-astra-high',
      branchOf: { chatId: `parent-${theme}`, userIndex: 0, agent: 'gemini', modelLabel: 'Gemini Helium High' },
      messages: [
        { role: 'user', text: 'Make the Atlas component map load at least twice as fast.' },
        { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini Helium High', text: 'Profiling the preview queue first.' },
        { role: 'user', text: branch.prompt, branch: true },
        { role: 'assistant', agent: 'codex', modelLabel: 'GPT 6.3 Astra High', text: 'Gemini has changed 6 files so far.' },
      ] } });
    await page.clock.runFor(150);
    const origin = page.locator('.chat-branch-origin');
    await origin.waitFor({ state: 'visible' });
    assert.match(await origin.textContent() || '', /Gemini Helium High/);
    assert.equal(await origin.evaluate((el) => (el.nextElementSibling?.matches('.turn, .model-handoff-divider') ?? false)), true, 'banner sits right before the branched prompt');
    await shot('origin', origin);
    await page.evaluate(() => { (window as any).sent.length = 0; });
    await origin.click();
    assert.ok((await page.evaluate(() => [...(window as any).sent])).some((m: any) => m.type === 'restoreChat' && m.id === `parent-${theme}`));

    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log(`Chat branch UI passed. Screenshots: ${outDir}`);
} finally {
  await browser.close();
}
