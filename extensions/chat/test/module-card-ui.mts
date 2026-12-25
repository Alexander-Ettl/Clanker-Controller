// The card an agent's module request puts into the chat, and the list in Settings > Skills.
//   MODULES_OUT=<dir> node extensions/chat/test/module-card-ui.mts   also saves cropped pictures
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = process.env.MODULES_OUT;
if (out) await fs.mkdir(out, { recursive: true });
const event = { type: 'module_card', actionId: 'module-1', id: 'simulation', title: 'Simulation', summary: 'Checks whether a part holds its load and whether the parts of an assembly collide.',
  reason: 'Check that the wall bracket carries 40 kg', size: 53_000, permissions: ['Runs text-to-cad and its CalculiX solver on this computer', 'Reads the model you name and writes results to the folder you name'],
  missing: [{ title: 'text-to-cad', install: 'uv tool install cad' }], state: 'asking' };

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  await Promise.all(([['dark', 720], ['light', 720], ['dark', 320], ['light', 320]] as const).map(async ([theme, width]) => {
    const { page, problems } = await openChat(browser, { width, height: 900, scale: 2, realTime: true });
    page.setDefaultTimeout(8000);
    const send = (data: object) => page.evaluate((msg) => { window.dispatchEvent(new MessageEvent('message', { data: msg })); }, data);
    const sent = (type: string) => page.evaluate((t) => (window as any).sent.filter((m: any) => m.type === t), type);
    const card = page.locator('.module-card[data-action-id="module-1"]'), title = card.locator('.decision-title');
    const fits = async (what: string) => assert.equal(await card.evaluate((el) => el.scrollWidth > el.clientWidth + 1), false, `${what}: nothing sticks out at ${width}`);
    const shot = async (name: string, target = card) => { if (out) await target.screenshot({ path: path.join(out, `${name}-${theme}-${width}.png`) }); };
    await page.evaluate((t) => { document.body.classList.remove('vscode-light', 'vscode-dark'); document.body.classList.add('vscode-' + t); }, theme);
    await send({ type: 'userMessage', text: 'Will this bracket hold my shelf?' });
    await send({ type: 'routing', agentId: 'claude', modelLabel: 'Claude' });
    await page.locator('#promptInput').focus();

    await send(event);
    await card.waitFor();
    assert.equal(await title.textContent(), 'Install Simulation?');
    assert.match(await card.innerText(), /wall bracket carries 40 kg[\s\S]*CalculiX[\s\S]*Also needs text-to-cad/);
    assert.deepEqual(await card.locator('button').allTextContents(), ['Install (53 KB)', 'Not now']);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'promptInput', 'a card never takes the text cursor');
    await fits('asking'); await page.waitForTimeout(400); await shot('1-asking');

    // The turn ends while the user is still thinking: the card stays open and answerable.
    await send({ type: 'delta', text: 'I would like to simulate it.' });
    await send({ type: 'turn_complete' });
    assert.ok(await card.locator('.approval-approve').isVisible(), 'the card does not fold away with the steps');
    await card.locator('.approval-approve').click();
    assert.deepEqual(await sent('moduleAnswer'), [{ type: 'moduleAnswer', actionId: 'module-1', install: true }]);
    assert.equal(await card.locator('.approval-approve').isDisabled(), true, 'one click is enough');

    await send({ ...event, state: 'installing', progress: 0 });
    await send({ ...event, state: 'installing', progress: 0.62 });
    const bar = card.locator('[role="progressbar"]');
    assert.deepEqual([await title.textContent(), await bar.getAttribute('aria-valuenow')], ['Installing Simulation', '62']);
    await page.waitForTimeout(300);
    const [track, fill] = await Promise.all([bar.boundingBox(), bar.locator('i').boundingBox()]);
    assert.ok(Math.abs(fill!.width / track!.width - 0.62) < 0.02, 'the bar is as long as it says');
    await fits('installing'); await shot('2-installing');

    await send({ ...event, state: 'on' });
    assert.equal(await title.textContent(), 'Simulation installed');
    assert.ok((await card.boundingBox())!.height <= 40, 'a finished card is one row');
    assert.equal(await page.locator('.module-card').count(), 1, 'one card through all states');
    await shot('3-on');

    await send({ ...event, actionId: 'module-2', state: 'failed', error: 'No connection to github.com.' });
    const failed = page.locator('.module-card[data-action-id="module-2"]');
    assert.match(await failed.innerText(), /could not be installed[\s\S]*No connection/);
    assert.deepEqual(await failed.locator('button').allTextContents(), ['Try again', 'Not now']);
    await shot('4-failed', failed);
    await send({ ...event, actionId: 'module-2', state: 'declined' });
    assert.equal(await failed.locator('.decision-title').textContent(), 'Simulation not installed');
    await send({ ...event, actionId: 'module-3', state: 'on', silent: true });
    const silent = page.locator('.module-card[data-action-id="module-3"]');
    assert.match(await silent.innerText(), /Simulation installed[\s\S]*Added automatically/);
    await shot('5-silent', silent);

    // Reopening the chat brings an unanswered card back, ready to be answered.
    await send({ type: 'chatLoaded', running: null, chat: { id: 'c9', messages: [{ role: 'user', text: 'Hi', at: new Date().toISOString() }, { role: 'assistant', text: 'Asking.', at: new Date().toISOString(), modelLabel: 'Claude' }, { role: 'tool', event, offset: 7, done: true }, { role: 'user', text: 'Later', at: new Date().toISOString() }, { role: 'assistant', text: 'Fine.', at: new Date().toISOString(), modelLabel: 'Claude' }] } });
    await card.waitFor();
    assert.ok(await card.locator('.approval-approve').isVisible());

    // Settings > Skills.
    const row = (over: object) => ({ id: 'simulation', title: 'Simulation', summary: event.summary, status: 'available', size: 53_000, permissions: event.permissions, missing: event.missing, update: false, ...over });
    const drawings = { id: 'drawings', title: 'Technical drawings', summary: 'Makes dimensioned ISO drawings from a STEP.', status: 'on', size: 143_000, permissions: [], missing: [], update: true };
    const state = (over: object, policy = { downloads: true, error: null }) => send({ type: 'modulesState', policy, modules: [drawings, row(over)] });
    await send({ type: 'openSettings', tab: 'skills' });
    await page.waitForFunction(() => (window as any).sent.some((m: any) => m.type === 'modulesList'));
    assert.equal((await sent('modulesList')).length, 1, 'opening the page asks for the list');
    const list = page.locator('[data-role="modulesList"]'), sim = list.locator('[data-module-id="simulation"]');
    await state({});
    await sim.waitFor();
    assert.deepEqual(await sim.locator('button').allTextContents(), ['Install (53 KB)', 'From file…']);
    assert.ok((await sim.locator('.cs-info').boundingBox())!.width >= 150, 'the text keeps room beside the buttons');
    await list.scrollIntoViewIfNeeded(); await shot('6-settings', list);
    await sim.locator('button').first().click();
    await state({ progress: 0.4 });
    assert.equal(await sim.locator('[role="progressbar"]').getAttribute('aria-valuenow'), '40');
    await shot('7-settings-installing', list);
    await state({ status: 'on' });
    assert.match(await sim.innerText(), /Also needs text-to-cad/);
    await sim.getByRole('switch').click();
    await list.locator('[data-module-id="drawings"]').getByText('Update').click();
    await sim.getByText('Remove').click();
    assert.deepEqual((await sent('moduleAction')).map((m: any) => [m.id, m.action]), [['simulation', 'install'], ['simulation', 'disable'], ['drawings', 'install'], ['simulation', 'remove']]);
    await state({}, { downloads: false, error: null });
    assert.deepEqual(await sim.locator('button').allTextContents(), ['From file…'], 'no downloads: only a file');
    await state({ status: 'blocked' });
    assert.match(await sim.innerText(), /Blocked by your organisation/);
    assert.equal(await sim.locator('button').count(), 0);
    assert.equal(await list.evaluate((el) => el.scrollWidth > el.clientWidth + 1), false, `the list fits at ${width}`);
    assert.deepEqual(problems, []);
    await page.close();
  }));
} finally { await browser.close(); }
console.log('module card and settings: ok');
