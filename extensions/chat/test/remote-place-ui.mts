// Where a chat runs, as the person sees it: the chip with its list of computers, the strip above the composer, and
// Settings > Remote > Computers. node extensions/chat/test/remote-place-ui.mts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const { cloudRow, cloudNotices } = createRequire(import.meta.url)('../lib/cloud-place.ts');
const { elsewhereRow } = createRequire(import.meta.url)('../lib/remote-chats-elsewhere.ts');
const outDir = path.resolve(process.env.REMOTE_PLACE_OUT || 'out/ui-review/remote-place');
fs.mkdirSync(outDir, { recursive: true });

const place = { nodeId: 'n1', label: 'Home server', state: 'online', problem: '', code: true, running: false, branch: 'clanker/chat', result: null, applied: null, suggestions: [] };
const files = [{ path: 'src/header.ts', status: 'modified', added: 18, removed: 4 }, { path: 'src/nav.ts', status: 'added', added: 40, removed: 0 }];
const computers = {
  available: true, loaded: true, error: '', sshHosts: ['home-server', 'office-pc'],
  nodes: [
    { id: 'n1', label: 'Home server', host: 'home-server', port: null, identityFile: '', platform: 'linux-x64', busy: '', checkedAt: 1, state: 'online', problem: null, version: '0.5.7', update: true,
      personal: { on: true, busy: false, error: '', there: 214, kept: ['.codex/AGENTS.md', '.claude/skills/plot/SKILL.md'] },
      tools: [{ agent: 'claude', version: '2.1.358', signedIn: true }, { agent: 'codex', version: '0.180.0', signedIn: false }, { agent: 'gemini', version: '1.6.4' }] },
    { id: 'n2', label: 'Office PC', host: 'me@office-pc', port: 2222, identityFile: '~/.ssh/id_ed25519', platform: 'win32-x64', busy: '', checkedAt: 0, state: 'offline', version: '', update: false, tools: null,
      problem: { code: 'NODE_HOST_KEY', text: 'This computer has never connected to me@office-pc. Run "ssh me@office-pc" once in a terminal, check the fingerprint and confirm it.' } },
  ],
};

async function lightTheme(page: any) {
  await page.evaluate(() => {
    document.body.classList.remove('vscode-dark');
    document.body.classList.add('vscode-light');
    for (const [name, value] of [['editor-background', '#f2f1ed'], ['sideBar-background', '#f2f1ed'], ['editor-foreground', '#1f1f1f'], ['foreground', '#1f1f1f'], ['descriptionForeground', '#666666']]) document.documentElement.style.setProperty(`--vscode-${name}`, value);
  });
}

async function shoot(page: any, name: string, locators: any[]) {
  await page.clock.runFor(700);
  await page.evaluate(() => Promise.all(document.getAnimations().filter((entry) => entry.effect?.getTiming().iterations !== Infinity).map((entry) => entry.finished.catch(() => null))));
  const boxes = (await Promise.all(locators.map((locator) => locator.boundingBox()))).filter(Boolean);
  const x = Math.max(0, Math.min(...boxes.map((box) => box.x)) - 10), y = Math.max(0, Math.min(...boxes.map((box) => box.y)) - 10);
  const view = page.viewportSize();
  await page.screenshot({ path: path.join(outDir, `${name}.png`), animations: 'disabled', clip: { x, y, width: Math.min(view.width - x, Math.max(...boxes.map((box) => box.x + box.width)) - x + 10), height: Math.min(view.height - y, Math.max(...boxes.map((box) => box.y + box.height)) - y + 10) } });
}

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });

async function scene(theme: 'dark' | 'light', width: number, sidebar: boolean) {
  const { page, problems } = await openChat(browser, { width, height: 760, sidebar, scale: 2 });
  const send = (data: any) => page.evaluate((msg: any) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  const last = (type: string) => page.evaluate((name: string) => (window as any).sent.findLast((entry: any) => entry.type === name), type);
  if (theme === 'light') await lightTheme(page);
  const name = `${sidebar ? 'sidebar' : 'editor'}-${theme}`;
  await send({ type: 'chatLoaded', chat: { id: 'chat-1', title: 'Header links', messages: [{ role: 'user', text: 'Fix the header links' }, { role: 'assistant', agent: 'claude', text: 'Done. Both links point to the new pages.' }, { role: 'user', from: 'Kim', text: 'Could the menu also close with Escape?' }, { role: 'assistant', agent: 'claude', text: 'It does now.' }] } });
  await page.clock.runFor(200);
  const chip = page.locator('.place-chip:visible, .project-anchor-place:visible').first();
  const strip = page.locator('.place-strip');

  await send({ type: 'chatPlace', chatId: 'chat-1', place: null, others: 0 });
  assert.equal(await page.locator('.place-chip:visible, .project-anchor-place:visible').count(), 0, 'no chip without a second computer');
  assert.equal(await strip.isVisible(), false);

  await send({ type: 'project', project: { id: 'p', name: 'Website', root: '/work/website' }, projects: [{ id: 'p', name: 'Website', root: '/work/website' }] });
  await send({ type: 'chatPlace', chatId: 'another', place, others: 2 });
  assert.equal(await page.locator('.place-chip:visible, .project-anchor-place:visible').count(), 0, 'another chat’s place changes nothing here');
  await send({ type: 'chatPlace', chatId: 'chat-1', place: null, others: 0, cloud: true });
  assert.ok(await page.locator('.place-chip:visible, .project-anchor-place:visible').count(), 'a project can go to the cloud without a second computer');
  await send({ type: 'chatPlace', chatId: 'chat-1', place: null, others: 2 });
  await page.clock.runFor(100);
  await chip.click();
  assert.equal((await last('placeMenu'))?.type, 'placeMenu');
  const elsewhere = [elsewhereRow('n1', 'Home server', 2)];
  const nodes = computers.nodes.map((node) => ({ id: node.id, label: node.label, host: node.host, state: node.state, busy: '', problem: node.problem?.text || '' }));
  await send({ type: 'placePopover', chatId: 'chat-1', current: null, available: true, error: '', busy: false, nodes, elsewhere, cloud: cloudRow(false) });
  assert.equal(await page.locator('#worktreePopover [data-place="cloud"]').isDisabled(), true, 'without GitHub the row says why');
  await send({ type: 'placePopover', refresh: true, chatId: 'chat-1', current: null, available: true, error: '', busy: false, nodes, elsewhere, cloud: cloudRow(true) });
  const popover = page.locator('#worktreePopover');
  await popover.waitFor({ state: 'visible' });
  await shoot(page, `popover-${name}`, [popover, chip]);
  const kim = page.locator('.msg-group-user[data-from="Kim"]');
  assert.equal(await kim.count(), 1, 'a guest’s message carries the name');
  await shoot(page, `from-${name}`, [kim]);
  await popover.locator('[data-place="n1"]').click();
  assert.equal((await last('setPlace'))?.nodeId, 'n1');
  assert.equal(await popover.isVisible(), false, 'choosing closes the list');

  await send({ type: 'placeBusy', chatId: 'chat-1', text: 'Moving the chat…' });
  assert.match(await strip.innerText(), /Moving the chat/);
  await send({ type: 'placeBusy', chatId: 'chat-1', text: '' });
  await send({ type: 'chatPlace', chatId: 'chat-1', place: { ...place, result: { commit: 'a'.repeat(40), count: 2, files, applied: false }, suggestions: [{ id: 's1', text: 'Could the menu also close with Escape?', from: 'Kim' }] } });
  await strip.waitFor({ state: 'visible' });
  assert.match(await strip.innerText(), /2 files changed on Home server\.\s*\+58\s*−4/);
  await shoot(page, `strip-${name}`, [strip, page.locator('.composer'), chip].slice(0, 2));
  await strip.getByRole('button', { name: 'Send as mine' }).click();
  assert.deepEqual(await last('decideSuggestion'), { type: 'decideSuggestion', id: 's1', accept: true, chatId: 'chat-1' });
  await strip.getByRole('button', { name: 'Bring here' }).click();
  assert.equal((await last('placeAction'))?.action, 'apply');
  await send({ type: 'chatPlace', chatId: 'chat-1', place: { ...place, result: { commit: 'a'.repeat(40), count: 2, files, applied: true } } });
  assert.match(await strip.innerText(), /2 files from Home server are in your folder/);
  await strip.getByRole('button', { name: 'Undo' }).click();
  assert.equal((await last('placeAction'))?.action, 'undo');
  await strip.getByRole('button', { name: 'Hide' }).click();
  assert.equal(await strip.isVisible(), false);
  await send({ type: 'chatPlace', chatId: 'chat-1', place: { ...place, state: 'offline', problem: 'The connection timed out.' } });
  assert.match(await strip.innerText(), /Home server cannot be reached\. The connection timed out\./);
  await shoot(page, `offline-${name}`, [strip, page.locator('.composer')]);

  const inCloud = (...tasks: any[]) => ({ ...place, nodeId: 'cloud', label: 'Cloud', cloud: true, notices: cloudNotices(tasks, false) });
  await send({ type: 'chatPlace', chatId: 'chat-1', place: inCloud({ provider: 'codex', since: 1 }) });
  await shoot(page, `codex-${name}`, [strip, chip]);
  await strip.getByRole('button', { name: 'Get changes' }).click();
  assert.equal((await last('placeAction'))?.action, 'cloudFetch');
  await send({ type: 'chatPlace', chatId: 'chat-1', place: inCloud({ provider: 'gemini', since: 2, waiting: true }, { provider: 'claude', since: 1, waiting: true, url: 'https://claude.ai/code/session_x' }) });
  await shoot(page, `clouds-${name}`, [strip, chip]);
  await strip.locator('[data-cloud="claude"]').getByRole('button', { name: 'Check now' }).click();
  assert.deepEqual(await last('placeAction'), { type: 'placeAction', action: 'cloudLook', provider: 'claude', chatId: 'chat-1' });

  await send({ type: 'openSettingsTab', tab: 'remote' });
  await page.clock.runFor(400);
  const card = page.locator('[data-role="computersCard"]');
  await card.waitFor({ state: 'visible' });
  assert.equal((await last('remoteNodeAction'))?.action, 'list');
  await send({ type: 'remoteNodes', ...computers });
  await page.clock.runFor(100);
  await card.scrollIntoViewIfNeeded();
  await shoot(page, `settings-${name}`, [card]);
  await card.locator('[data-tool="codex"] button').click();
  assert.deepEqual(await last('remoteNodeAction'), { type: 'remoteNodeAction', action: 'signIn', nodeId: 'n1', agent: 'codex' });
  const personal = card.locator('[data-role="personal"]');
  assert.match(await personal.innerText(), /214 files are there[^]*2 files are different there and were left alone, such as \.codex\/AGENTS\.md/);
  await personal.getByRole('switch').click();
  assert.deepEqual(await last('remoteNodeAction'), { type: 'remoteNodeAction', action: 'personal', nodeId: 'n1', on: false });
  await card.locator('[data-role="addComputer"]').click();
  await card.locator('input[name="host"]').fill('me@new-box');
  await shoot(page, `form-${name}`, [card.locator('form')]);
  await card.locator('form button[type="submit"]').click();
  const saved = await last('remoteNodeAction');
  assert.deepEqual([saved.action, saved.node.host, saved.node.label], ['save', 'me@new-box', 'new-box']);
  // Phones and browsers of that computer.
  await card.locator('[data-computer="n1"] .cs-comp-channels button').click();
  assert.deepEqual(await last('remoteNodeAction'), { type: 'remoteNodeAction', action: 'channels', nodeId: 'n1' });
  const phone = card.locator('[data-computer="n1"] .cs-phone');
  await phone.locator('summary').click();
  await phone.getByText('Connecting…').waitFor();
  assert.deepEqual(await last('remoteNodeAction'), { type: 'remoteNodeAction', action: 'phone', nodeId: 'n1' });
  const web = { enabled: false, reach: 'tailscale', port: 8377, publicUrl: null, running: false, problem: null, url: null, tailscale: '100.64.0.7', devices: [] as any[], invites: [] };
  const part = { web, autostart: { on: false, possible: true, note: '' }, invite: null as any, busy: false, error: '' };
  const show = async (change: any) => { Object.assign(part, change); await send({ type: 'remoteNodes', ...computers, nodes: [{ ...computers.nodes[0], phone: part }, computers.nodes[1]] }); await page.clock.runFor(100); };
  await show({});
  await phone.getByRole('switch', { name: /on a phone/ }).click();
  assert.deepEqual((await last('remoteNodeAction')).change, { enabled: true });
  await show({ web: { ...web, enabled: true, running: true, url: 'http://100.64.0.7:8377', devices: [{ id: 'd1', name: 'Alex’s phone', role: 'owner', lastSeen: Date.now() }, { id: 'd2', name: 'Kitchen tablet', role: 'viewer', lastSeen: Date.now() - 8_000_000 }] } });
  await phone.getByRole('button', { name: 'Add a phone or browser' }).click();
  assert.deepEqual(await last('remoteNodeAction'), { type: 'remoteNodeAction', action: 'phoneInvite', nodeId: 'n1', role: 'owner' });
  const { renderQrSvg } = createRequire(import.meta.url)('../lib/qr-svg.ts');
  await show({ invite: { id: 'i1', code: 'K7QRM-3XW9A', url: 'http://100.64.0.7:8377/#pair=K7QRM3XW9A', role: 'owner', expiresAt: Date.now() + 600_000, qr: `data:image/svg+xml,${encodeURIComponent(renderQrSvg('http://100.64.0.7:8377/#pair=K7QRM3XW9A', { size: 220, quietZone: 2 }))}` } });
  await phone.locator('img').evaluate((img: HTMLImageElement) => img.decode());
  await phone.scrollIntoViewIfNeeded();
  await shoot(page, `phone-${name}`, [phone]);
  await phone.locator('[data-device="d2"]').getByRole('button', { name: 'Remove' }).click();
  assert.deepEqual(await last('remoteNodeAction'), { type: 'remoteNodeAction', action: 'phoneRemove', nodeId: 'n1', device: 'd2' });
  const wide = await page.evaluate(() => document.querySelector('[data-role="computersCard"]')!.scrollWidth - document.querySelector('[data-role="computersCard"]')!.clientWidth);
  assert.ok(wide <= 1, `the card fits its width (${wide}px too wide)`);
  assert.deepEqual(problems, []);
  await page.close();
}

try {
  await Promise.all([scene('dark', 980, false), scene('light', 980, false), scene('dark', 380, true)]);
  console.log('remote-place-ui.mts PASS');
} finally { await browser.close(); }
