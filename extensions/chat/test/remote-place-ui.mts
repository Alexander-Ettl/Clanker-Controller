// Where a chat runs, as the person sees it: the button in the composer with its list of computers, the strip above the composer, and
// Settings > Remote > Computers. node extensions/chat/test/remote-place-ui.mts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const { CLOUDS, cloudRow, cloudNotices } = createRequire(import.meta.url)('../lib/cloud-place.ts');
const { elsewhereRow } = createRequire(import.meta.url)('../lib/remote-chats-elsewhere.ts');
const outDir = path.resolve(process.env.REMOTE_PLACE_OUT || 'out/ui-review/remote-place');
fs.mkdirSync(outDir, { recursive: true });

const clouds = Object.keys(CLOUDS);
const place = { nodeId: 'n1', platform: 'linux-x64', label: 'Home server', state: 'online', problem: '', code: true, running: false, branch: 'clanker/chat', result: null, applied: null, suggestions: [] };
const files = [{ path: 'src/header.ts', status: 'modified', added: 18, removed: 4 }, { path: 'src/nav.ts', status: 'added', added: 40, removed: 0 }];
const computers = {
  available: true, loaded: true, error: '', sshHosts: ['home-server', 'office-pc'],
  chats: { through: 'n1', busy: false, at: 1, left: 0, chats: 114, problem: '', code: '' },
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
  const chip = page.locator('.composer #placeBtn');
  const strip = page.locator('.place-strip');

  await send({ type: 'chatPlace', chatId: 'chat-1', place: null, others: 0 });
  assert.equal(await chip.isVisible(), false, 'no button without a second computer');
  assert.equal(await strip.isVisible(), false);

  await send({ type: 'project', project: { id: 'p', name: 'Website', root: '/work/website' }, projects: [{ id: 'p', name: 'Website', root: '/work/website' }] });
  await send({ type: 'chatPlace', chatId: 'another', place, others: 2 });
  assert.equal(await chip.isVisible(), false, 'another chat’s place changes nothing here');
  await send({ type: 'chatPlace', chatId: 'chat-1', place: null, others: 0, cloud: true });
  assert.ok(await chip.isVisible(), 'a project can go to the cloud without a second computer');
  assert.equal(await page.locator('.project-toolbar .place-btn, .project-anchor .place-btn, .place-chip').count(), 0, 'it is in the composer only');
  await send({ type: 'chatPlace', chatId: 'chat-1', place: null, others: 2 });
  await page.clock.runFor(100);
  await chip.click();
  assert.equal((await last('placeMenu'))?.type, 'placeMenu');
  const elsewhere = [elsewhereRow('n1', 'Home server', 2)];
  const nodes = computers.nodes.map((node) => ({ id: node.id, label: node.label, host: node.host, platform: node.platform, state: node.state, busy: '', problem: node.problem?.text || '', code: node.problem?.code || '' }));
  await send({ type: 'placePopover', chatId: 'chat-1', current: null, available: true, error: '', busy: false, nodes, elsewhere, cloud: cloudRow(false), clouds });
  assert.equal(await page.locator('#placeMenu [data-place="cloud"]').isDisabled(), true, 'without GitHub the row says why');
  await send({ type: 'placePopover', refresh: true, chatId: 'chat-1', current: null, available: true, error: '', busy: false, nodes, elsewhere, cloud: cloudRow(true), clouds });
  const popover = page.locator('#placeMenu');
  await popover.waitFor({ state: 'visible' });
  await shoot(page, `popover-${name}`, [popover, chip]);
  const kim = page.locator('.msg-group-user[data-from="Kim"]');
  assert.equal(await kim.count(), 1, 'a guest’s message carries the name');
  await shoot(page, `from-${name}`, [kim]);
  const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.place);
  assert.equal(await focused(), 'here', 'the keyboard starts at the place the chat is in');
  const way: any[] = [];
  for (const key of ['ArrowRight', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'Home']) { await page.keyboard.press(key); way.push(await focused()); }
  assert.deepEqual(way, ['cloud', 'n1', 'open:n1', 'n2', 'here', 'n2', 'here'], 'the arrows visit every place');
  await page.keyboard.press('End');
  const menu = (change: any) => send({ type: 'placePopover', refresh: true, chatId: 'chat-1', current: null, available: true, error: '', busy: false, nodes, elsewhere, cloud: cloudRow(true), clouds, ...change });
  await menu({});
  assert.equal(await focused(), 'n2', 'newer states leave the keyboard where it is');
  await popover.locator('[data-key="fix-n2"]').focus();
  await page.keyboard.press('ArrowUp');
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.key), 'fix-n2', 'arrow keys on action buttons do not jump into the place list');
  assert.match(await popover.locator('[data-node="n2"]').innerText(), /Confirm its fingerprint once[^]*Fix…/);
  assert.match(await popover.locator('[data-place="n2"] .place-sub').getAttribute('title'), /never connected to me@office-pc/, 'the whole sentence is one hover away');
  const tooWide = () => popover.evaluate((el) => [...el.querySelectorAll<HTMLElement>('button, div, p, .place-words')].filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.className));
  assert.deepEqual(await tooWide(), [], 'nothing sticks out');
  await menu({ cloud: cloudRow(false), current: { ...place, nodeId: 'n2', label: 'Office PC', platform: 'win32-x64', state: 'offline', problem: nodes[1].problem } });
  assert.deepEqual(await tooWide(), [], 'disabled cloud and active problem node fit without overflow');
  if (name === 'editor-dark' || name === 'sidebar-dark') await shoot(page, `popover-edge-${name}`, [popover]);
  await menu({ current: place, busy: true, nodes: [nodes[0], { ...nodes[1], problem: '', code: '', busy: 'Setting up Clanker…' }, { id: 'n3', label: 'Mac mini in the workshop with a long name', host: 'workshop.local', platform: 'darwin-arm64', state: 'offline', busy: '', problem: '' }] });
  assert.equal(await popover.locator('[data-place="cloud"]').isDisabled(), true, 'nothing moves during a turn');
  assert.deepEqual(await tooWide(), [], 'a long name is shortened');
  await shoot(page, `popover-busy-${name}`, [popover]);
  await menu({ nodes: [], elsewhere: [], current: { ...place, nodeId: 'cloud', cloud: true } });
  assert.equal(await popover.locator('[data-place="cloud"]').getAttribute('aria-current'), 'true');
  await shoot(page, `popover-empty-${name}`, [popover]);
  await popover.getByRole('button', { name: /Add a computer/ }).click();
  assert.equal((await last('placeAction'))?.action, 'settings');
  await popover.waitFor({ state: 'hidden' }); // an action closes the menu
  // It is one of the composer's menus: opening another closes it, Escape gives the keyboard back to the button.
  const settled = () => page.evaluate(() => Promise.all(document.getAnimations().filter((entry) => entry.effect?.getTiming().iterations !== Infinity).map((entry) => entry.finished.catch(() => null))));
  const openMenu = async () => {
    await chip.click();
    await send({ type: 'placePopover', chatId: 'chat-1', current: null, available: true, error: '', busy: false, nodes, elsewhere, cloud: cloudRow(true), clouds });
    await popover.waitFor({ state: 'visible' });
    await settled();
  };
  await openMenu();
  const [menuBox, composerBox] = [await popover.boundingBox(), await page.locator('.composer').boundingBox()];
  assert.ok(Math.abs(menuBox!.y + menuBox!.height - composerBox!.y) < 14, 'the menu stands on the composer');
  assert.ok(menuBox!.x >= composerBox!.x - 1.5 && menuBox!.x + menuBox!.width <= composerBox!.x + composerBox!.width + 1.5, 'and is never wider than it');
  await page.keyboard.press('Escape');
  await popover.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'placeBtn');
  await openMenu();
  await page.locator('#modelPill').click();
  await popover.waitFor({ state: 'hidden' }); // two menus are never open
  await page.keyboard.press('Escape');
  await page.clock.runFor(500);
  // Unpinned it leaves the bar, but a chat that runs somewhere else still says so; the + menu always has it.
  await send({ type: 'composerLayout', layout: { pins: ['model'], pinsRight: ['mic'] } });
  assert.equal(await chip.isVisible(), false);
  await send({ type: 'chatPlace', chatId: 'chat-1', place, others: 2 });
  assert.ok(await chip.isVisible(), 'the other computer stays visible');
  await send({ type: 'chatPlace', chatId: 'chat-1', place: null, others: 2 });
  await page.locator('#attachBtn').click();
  await page.locator('#plusMenu [data-plus-control="place"]').click();
  assert.equal((await last('placeMenu'))?.type, 'placeMenu');
  await send({ type: 'composerLayout', layout: { pins: ['model', 'place'], pinsRight: ['mic'] } });
  await openMenu();
  await popover.locator('[data-place="n1"]').click();
  assert.equal((await last('setPlace'))?.nodeId, 'n1');
  await popover.waitFor({ state: 'hidden' }); // choosing closes the list

  await send({ type: 'placeBusy', chatId: 'chat-1', text: 'Moving the chat…' });
  assert.match(await strip.innerText(), /Moving the chat/);
  await send({ type: 'placeBusy', chatId: 'chat-1', text: '' });
  // Same-chat reload (e.g. moving a chat between a remote host and this computer) clears stale placeBusy and startWaiting.
  await send({ type: 'placeBusy', chatId: 'chat-1', text: 'Bringing the work from Home server here…' });
  await send({ type: 'startWaiting', chatId: 'chat-1', source: 'turn', stage: 'remote', label: 'Connecting to Home server…', since: Date.now() - 5000 });
  assert.match(await strip.innerText(), /Bringing the work from Home server here/);
  assert.equal(await page.locator('#transcript .msg-pending').isVisible(), true);
  await send({ type: 'chatLoaded', chat: { id: 'chat-1', title: 'Header links', messages: [{ role: 'user', text: 'Fix the header links' }] } });
  await page.clock.runFor(200);
  assert.equal(await strip.isVisible(), false, 'same-chat chatLoaded clears stale placeBusy');
  assert.equal(await page.locator('#transcript .msg-pending').isVisible(), false, 'same-chat chatLoaded clears stale startWaiting');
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

  // The same chats on every computer, now in Settings > Sync.
  await send({ type: 'openSettingsTab', tab: 'sync' });
  await page.clock.runFor(400);
  const syncCard = page.locator('[data-role="syncHubCard"]');
  await syncCard.waitFor({ state: 'visible' });
  await send({ type: 'remoteNodes', ...computers });
  await page.clock.runFor(100);
  const same = syncCard.locator('[data-role="sameChats"]');
  assert.match(await same.innerText(), /114 chats are shared through Home server\./);
  assert.equal(await same.locator('[aria-pressed="true"]').innerText(), 'Home server');
  await shoot(page, `same-chats-${name}`, [same]);
  await same.getByRole('button', { name: 'Off', exact: true }).click();
  assert.deepEqual(await last('remoteNodeAction'), { type: 'remoteNodeAction', action: 'chatsThrough', nodeId: '' });
  await send({ type: 'remoteNodes', ...computers, chats: { ...computers.chats, problem: 'Clanker on that computer is too old to keep your chats.', code: 'SHELF_OLD_HUB' } });
  await shoot(page, `same-chats-old-${name}`, [same]);
  await same.getByRole('button', { name: 'Update Home server' }).click();
  assert.deepEqual(await last('remoteNodeAction'), { type: 'remoteNodeAction', action: 'update', nodeId: 'n1' });
  await send({ type: 'remoteNodes', ...computers, chats: { ...computers.chats, through: '', at: 0 } });
  assert.equal(await same.locator('[role="status"]').count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
}

try {
  // Verify Settings > Remote loads place-menu.css on its own without the place popover ever opening first.
  const settingsFirst = async () => {
    const { page, problems } = await openChat(browser, { width: 980, height: 760, scale: 1 });
    const send = (data: any) => page.evaluate((msg: any) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await send({ type: 'openSettingsTab', tab: 'remote' });
    await page.clock.runFor(400);
    const card = page.locator('[data-role="computersCard"]');
    await card.waitFor({ state: 'visible' });
    await send({ type: 'remoteNodes', ...computers });
    await page.waitForFunction(() => Boolean(document.querySelector<HTMLLinkElement>('link[data-lazy-key="placeMenuCss"]')?.sheet));
    await page.evaluate(() => Promise.all(document.getAnimations().filter((entry) => entry.effect?.getTiming().iterations !== Infinity).map((entry) => entry.finished.catch(() => null)))); // the sheet grows while it opens
    const tileBox = await card.locator('.place-tile').first().boundingBox();
    assert.ok(tileBox && Math.round(tileBox.width) === 30 && Math.round(tileBox.height) === 30, `Settings computer tile styled without opening popover first (got ${JSON.stringify(tileBox)})`);
    assert.deepEqual(problems, []);
    await page.close();
  };
  // What was said on another computer: its steps and files are named, not shown.
  const wordsFromElsewhere = async (theme: 'dark' | 'light') => {
    const { page, problems } = await openChat(browser, { width: 760, height: 760, scale: 2 });
    if (theme === 'light') await lightTheme(page);
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();
    const from = (more: any) => ({ elsewhere: { device: 'Laptop', computer: 'c', ...more } });
    const messages = [
      { role: 'user', text: 'Check the parts list in this plan', at: at(1), ...from({ files: ['plan.pdf'] }) },
      { role: 'assistant', agent: 'claude', text: 'Two screws are missing from the list.', at: at(2), ...from({ steps: 12 }) },
      { role: 'user', text: 'Add them, please', at: at(3), ...from({}) },
    ];
    await page.evaluate((all: any) => window.dispatchEvent(new MessageEvent('message', { data: { type: 'chatLoaded', chat: { id: 'chat-2', title: 'Plan', messages: all } } })), messages);
    await page.clock.runFor(300);
    const notes = page.locator('.elsewhere-note');
    // Turns further up are laid out a moment later (content-visibility), and have no visible text until then.
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.elsewhere-note')].every((note) => note.innerText));
    assert.deepEqual(await notes.allInnerTexts(), ['Answered on Laptop · 12 steps there', 'Asked on Laptop. The answer appears here when it is finished.']);
    assert.equal(await page.locator('.msg-group-user').first().getAttribute('data-elsewhere'), 'plan.pdf is on Laptop');
    assert.equal(await page.getByText(/No completed reply|without a reply/i).count(), 0);
    await shoot(page, `elsewhere-${theme}`, [page.locator('.msg-group-user').first(), notes.last(), notes.first()]);
    assert.deepEqual(problems, []);
    await page.close();
  };
  await Promise.all([scene('dark', 980, false), scene('light', 980, false), scene('dark', 380, true), settingsFirst(), wordsFromElsewhere('dark'), wordsFromElsewhere('light')]);
  console.log('remote-place-ui.mts PASS');
} finally { await browser.close(); }
