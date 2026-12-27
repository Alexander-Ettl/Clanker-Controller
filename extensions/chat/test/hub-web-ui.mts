// The hub's web page in a browser, against a real hub with a scripted agent: pairing, a chat that runs, an approval, a
// question, the queue, a new chat, a guest. node extensions/chat/test/hub-web-ui.mts
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Page } from 'playwright';

const { findClankerd, until, git } = createRequire(import.meta.url)('./remote-world.ts');
const binary = findClankerd();
if (!binary) { console.log('SKIP: build clankerd first (cargo build -p clankerd)'); process.exit(0); }
const outDir = path.resolve(process.env.HUB_WEB_OUT || 'out/ui-review/hub-web');
fs.mkdirSync(outDir, { recursive: true });

const AGENT = String.raw`#!/usr/bin/env node
const [flag] = process.argv.slice(2);
if (flag === '--version') { console.log('2.1.0 (Claude Code)'); process.exit(0); }
if (flag === 'auth') { console.log('{"loggedIn": true}'); process.exit(0); }
const fs = require('node:fs');
const lines = require('node:readline').createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const out = (value) => console.log(JSON.stringify(value));
const say = (text) => out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const use = (id, name, input) => out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const used = (id, content, is_error = false) => out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } });
const go = async (name) => { while (!fs.existsSync(process.env.HOME + '/' + name)) await new Promise((r) => setTimeout(r, 20)); };
(async () => {
  const prompt = (await lines.next()).value;
  out({ type: 'system', subtype: 'init', session_id: 's1', model: 'sonnet' });
  if (/header links/.test(prompt)) {
    say('I’ll check where the links are built.\n\n');
    use('t1', 'Bash', { command: 'rg "href" src/header.ts' });
    used('t1', 'src/header.ts:12  href="/old-shop"\nsrc/header.ts:18  href="/old-help"');
    use('t2', 'Bash', { command: 'npm test' });
    used('t2', '2 failed, 40 passed', true);
    await go('one');
    out({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm install --save-dev linkcheck' }, permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits' }] } });
    const answer = JSON.parse((await lines.next()).value);
    fs.writeFileSync(process.env.HOME + '/answer.json', JSON.stringify(answer));
    out({ type: 'control_request', request_id: 'r2', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Where should “Help” point?', options: [{ label: 'The new help page', description: '/support' }, { label: 'The contact form' }] }] } } });
    fs.writeFileSync(process.env.HOME + '/question.json', (await lines.next()).value);
    fs.writeFileSync('header.ts', 'export const help = "/support";\n');
    say('**Both links work again.**\n\n| Link | Before | Now |\n|---|---|---|\n| Shop | /old-shop | /shop |\n| Help | /old-help | /support |\n\n1. Changed ' + '\u0060src/header.ts\u0060' + '\n2. Added a check that runs with the tests\n\n<img src=x onerror="document.title=\'hacked\'"> stays text, and so does [this](javascript:alert(1)).');
  } else if (/slow tests/.test(prompt)) {
    say('First the unit tests.\n\n**Now** the browser tests, one suite after the other.\n\n');
    use('t1', 'Bash', { command: 'npm run lint' });
    used('t1', 'one warning', true);
    use('t2', 'Bash', { command: 'npm run test:browser -- --workers 2' });
    await go('two');
    used('t2', 'ok');
  } else if (/old server/.test(prompt)) {
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 's1', result: 'The address does not answer.' });
    process.exit(1);
  } else say('Done: ' + 'a short answer.');
  out({ type: 'result', subtype: 'success', is_error: false, session_id: 's1', result: 'x' });
  process.exit(0);
})();
`;

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-hub-web-'));
fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
fs.writeFileSync(path.join(home, '.local', 'bin', 'claude'), AGENT.replace('/usr/bin/env node', process.execPath), { mode: 0o755 });
const hub = spawn(binary, ['hub'], { env: { HOME: home, PATH: '/usr/bin:/bin' }, stdio: 'ignore' });
const browser = await chromium.launch({ headless: true });
let link: net.Socket | null = null;
const pages: Page[] = [];
const problems: string[] = [];

try {
  const state = await until(() => { try { return JSON.parse(fs.readFileSync(path.join(home, '.clanker', 'hub', 'daemon.json'), 'utf8')); } catch { return null; } }, 'the hub');
  link = net.connect(state.endpoint);
  let rest = '';
  const answers = new Map<string, (value: any) => void>();
  link.on('data', (data) => {
    rest += data;
    const all = rest.split('\n');
    rest = all.pop() || '';
    for (const line of all) { const frame = JSON.parse(line); answers.get(frame.id)?.(frame); }
  });
  let count = 0;
  const call = async (method: string, params: any = {}): Promise<any> => {
    const id = `c${count++}`;
    const frame: any = await new Promise((resolve) => { answers.set(id, resolve); link!.write(`${JSON.stringify({ v: 1, kind: 'req', id, method, params })}\n`); });
    if (!frame.ok) throw new Error(`${method}: ${JSON.stringify(frame.error)}`);
    return frame.result;
  };
  await call('clankerd/authenticate', { token: state.token });
  await call('clanker/hub.web', { action: 'set', enabled: true, reach: 'local', port: 0 });
  // The same from a terminal on that computer, where there may be no editor.
  const terminal = (...words: string[]): string => execFileSync(binary, ['hub', 'web', ...words], { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8', stdio: 'pipe' });
  assert.equal(terminal('off'), 'The page is off.\n');
  assert.throws(() => terminal(), /the page is off/);
  const shown = terminal('on');
  assert.match(shown, /^Address {2}http:\/\/\S+:\d+\nCode {5}\w{5}-\w{5} /);

  // A project that was sent here, the way the editor does it.
  const repo = path.join(home, 'site');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'header.ts'), 'export const help = "/old-help";\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start');
  git(repo, 'bundle', 'create', '-q', path.join(home, 'x.bundle'), 'main');
  const { upload } = await call('clanker/code.put', { offset: 0, data: fs.readFileSync(path.join(home, 'x.bundle')).toString('base64') });
  const commit = git(repo, 'rev-parse', 'HEAD');
  await call('clanker/code.prepare', { project: 'a'.repeat(20), name: 'Website', chatId: 'chat-1', upload, commit, head: commit });
  await call('clanker/hub.open', { chatId: 'chat-1', title: 'Header links', project: 'Website' });
  for (const [id, text] of [['chat-2', 'Write release notes for 0.6'], ['chat-3', 'Why is the build slow?']]) await call('clanker/hub.send', { chatId: id, id: `${id}-m`, text, agent: 'claude', model: 'sonnet', modelLabel: 'Claude Sonnet 5.5', permissionMode: 'ask' });

  const open = async (options: any): Promise<Page> => {
    const context = await browser.newContext({ deviceScaleFactor: 2, ...options });
    context.setDefaultTimeout(8000);
    const page = await context.newPage();
    pages.push(page);
    page.on('pageerror', (error) => problems.push(String(error)));
    page.on('console', (message) => { if (message.type() === 'error' && !/401|ERR_|400 /.test(message.text())) problems.push(message.text()); });
    return page;
  };
  const shoot = async (page: Page, name: string): Promise<void> => {
    await page.waitForTimeout(250);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, `${name}: nothing is wider than the screen`);
    await page.screenshot({ path: path.join(outDir, `${name}.png`), animations: 'disabled' });
  };
  const pairWith = async (page: Page, invite: any): Promise<void> => {
    const { url } = await call('clanker/hub.web', { action: 'invite', ...invite });
    await page.goto(url);
    await page.getByRole('button', { name: 'Connect' }).click();
    await page.locator('.list').waitFor();
    assert.equal(new URL(page.url()).hash, '#/', 'the used code leaves the address');
  };

  const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' });
  const { url } = await call('clanker/hub.web', { action: 'status' });
  await phone.goto(url);
  await phone.getByLabel('Code').fill('WRONG-CODE2');
  await phone.getByRole('button', { name: 'Connect' }).click();
  await phone.getByText('This code does not work.').waitFor();
  await shoot(phone, 'phone-pair');
  await pairWith(phone, { role: 'owner', name: 'My phone' });
  await phone.locator('.card', { hasText: 'Header links' }).click();

  // Send from the phone, follow along, answer the approval and the question.
  await phone.getByLabel('Message', { exact: true }).fill('Fix the header links');
  await phone.getByRole('button', { name: 'Send', exact: true }).click();
  // Without an agent of its own yet, the chat says what is missing instead of losing the text.
  await phone.getByText('Choose an agent for this chat first.').waitFor();
  await phone.getByRole('button', { name: 'Discard' }).click();
  await call('clanker/hub.send', { chatId: 'chat-1', id: 'm1', text: 'Fix the header links', agent: 'claude', model: 'sonnet', modelLabel: 'Claude Sonnet 5.5', permissionMode: 'ask' });
  await phone.getByText('I’ll check where the links are built.').waitFor();
  await phone.getByText('2 steps, 1 failed').click();
  await phone.locator('details.step', { hasText: 'npm test' }).locator('summary').last().click();
  await phone.getByText('2 failed, 40 passed').waitFor();
  await phone.getByLabel('Message', { exact: true }).fill('Then update the sitemap');
  await phone.getByRole('button', { name: 'Send', exact: true }).click();
  await phone.locator('.queued', { hasText: 'Then update the sitemap' }).waitFor();
  await shoot(phone, 'phone-running');
  fs.writeFileSync(path.join(home, 'one'), '');
  const ask = phone.locator('.ask');
  await ask.getByText('npm install --save-dev linkcheck').waitFor();
  assert.equal(await phone.getByText('2 failed, 40 passed').isVisible(), true, 'what was opened stays open while the reply grows');
  await shoot(phone, 'phone-approval');
  await ask.getByRole('button', { name: 'Allow', exact: true }).click();
  await phone.getByText('Where should “Help” point?').waitFor();
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'answer.json'), 'utf8')).response.response.behavior, 'allow');
  assert.equal(await ask.getByRole('button', { name: 'Answer' }).isDisabled(), true);
  await ask.getByRole('button', { name: /The new help page/ }).click();
  await shoot(phone, 'phone-question');
  await ask.getByRole('button', { name: 'Answer' }).click();
  await phone.locator('.messages').getByText('Both links work again.').waitFor();
  assert.match(fs.readFileSync(path.join(home, 'question.json'), 'utf8'), /"Where should “Help” point\?":"The new help page"/);
  await phone.locator('.messages').getByText('Done: a short answer.').waitFor();
  assert.equal(await phone.locator('.queued').count(), 0, 'the waiting message went out by itself');
  assert.notEqual(await phone.title(), 'hacked');
  assert.equal(await phone.locator('.messages img:not(header > .mark), .messages a').count(), 0, 'text from an agent is never markup');
  await phone.locator('.msg.agent').first().evaluate((node) => node.scrollIntoView({ block: 'end' }));
  await shoot(phone, 'phone-reply');
  await phone.getByRole('button', { name: 'Changed files' }).click();
  await phone.locator('.sheet .add', { hasText: '/support' }).waitFor();
  await shoot(phone, 'phone-changes');
  await phone.getByRole('button', { name: 'Close' }).click();

  // The connection drops while the page is open.
  const cdp = await phone.context().newCDPSession(phone);
  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await phone.getByLabel('Message', { exact: true }).fill('Sent in a tunnel');
  await phone.getByRole('button', { name: 'Send', exact: true }).click();
  await phone.waitForTimeout(400);
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await phone.locator('.msg.user:not(.sending)', { hasText: 'Sent in a tunnel' }).waitFor();
  await until(async () => (await phone.locator('.msg.user', { hasText: 'Sent in a tunnel' }).count()) === 1, 'the message once');

  // A new chat in a project that was sent here before.
  await phone.getByRole('button', { name: 'All chats' }).click();
  await shoot(phone, 'phone-list');
  await phone.getByRole('button', { name: 'New chat' }).click();
  await phone.getByLabel('Message').fill('Tidy up the footer');
  await shoot(phone, 'phone-new');
  await phone.getByRole('button', { name: 'Start' }).click();
  await phone.locator('.messages').getByText('Done: a short answer.').waitFor();
  assert.match(await phone.locator('.title').innerText(), /Tidy up the footer[\s\S]*Website · Claude Sonnet 5.5/);

  // A guest sees one chat, no commands, and can only suggest.
  const guest = await open({ viewport: { width: 390, height: 844 }, colorScheme: 'light', hasTouch: true, isMobile: true });
  await pairWith(guest, { role: 'guest', name: 'Sam', chats: ['chat-1'] });
  await guest.locator('.card').first().waitFor();
  assert.equal(await guest.locator('.card').count(), 1);
  assert.equal(await guest.getByRole('button', { name: 'New chat' }).count(), 0);
  await guest.locator('.card').click();
  await guest.locator('.messages').getByText('Both links work again.').waitFor();
  await guest.getByText('2 steps, 1 failed').click();
  assert.equal(await guest.getByText('npm test').count(), 0, 'commands stay with the owner');
  await guest.getByLabel('Suggestion', { exact: true }).fill('Could the logo link to the start page too?');
  await guest.getByRole('button', { name: 'Send suggestion' }).click();
  await guest.getByText('Waiting for the owner.').waitFor();
  await guest.locator('.toast').evaluate((node) => node.remove());
  await shoot(guest, 'guest-light');

  // The owner sees it on a wide screen, changes a word and sends it.
  const wide = await open({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  await pairWith(wide, { role: 'owner', name: 'Laptop browser' });
  await wide.locator('.card', { hasText: 'Header links' }).click();
  await wide.getByText('Sam suggests').waitFor();
  await shoot(wide, 'wide-light');
  // Clearing the field must not send what was there, and a second suggestion must not undo the rewording.
  const idea = wide.locator('.idea', { hasText: 'Sam suggests' }).first();
  await idea.getByLabel('Suggested message').fill(' ');
  assert.equal(await idea.getByRole('button', { name: 'Send as my message' }).isDisabled(), true);
  await idea.getByLabel('Suggested message').fill('Link the logo to the start page');
  await guest.getByLabel('Suggestion', { exact: true }).fill('And a darker footer?');
  await guest.getByRole('button', { name: 'Send suggestion' }).click();
  await wide.locator('.idea').nth(1).waitFor();
  assert.equal(await idea.getByLabel('Suggested message').evaluate((node) => node === document.activeElement), true, 'typing goes on');
  assert.equal(await idea.getByLabel('Suggested message').inputValue(), 'Link the logo to the start page');
  await idea.getByRole('button', { name: 'Send as my message' }).click();
  await wide.locator('.msg.user', { hasText: 'Link the logo to the start page' }).waitFor();
  await guest.locator('.msg.user', { hasText: 'Link the logo to the start page' }).waitFor();

  // The start screen: who needs a person, what is worked on and what ended, with one chat in each state.
  await wide.setViewportSize({ width: 1440, height: 900 });
  await wide.getByRole('link', { name: os.hostname() }).click();
  await wide.locator('.need').getByText('A guest suggested a message.').waitFor();
  await wide.locator('.need .row-head').click();
  await wide.locator('.idea').getByRole('button', { name: 'Dismiss' }).click();
  await wide.getByRole('link', { name: os.hostname() }).click();
  await wide.locator('.overview').getByText('Nothing is running.').waitFor();
  const send = (chatId: string, text: string, more: any = {}): Promise<any> => call('clanker/hub.send', { chatId, id: `${chatId}-${text.length}`, text, agent: 'claude', model: 'sonnet', modelLabel: 'Claude Sonnet 5.5', permissionMode: 'ask', ...more });
  await send('chat-5', 'Copy the files from the old server');
  await send('chat-6', 'Run the slow tests', { permissionMode: 'fullAccess' });
  fs.rmSync(path.join(home, 'one'), { force: true });
  await send('chat-7', 'Fix the header links again');
  fs.writeFileSync(path.join(home, 'one'), '');
  const need = wide.locator('.need', { hasText: 'Fix the header links again' });
  await need.getByText('npm install --save-dev linkcheck').waitFor();
  await need.getByText('I’ll check where the links are built.').waitFor();
  assert.equal(await need.getByRole('button', { name: 'Always allow' }).count(), 0, 'for good is decided in the chat');
  const work = wide.locator('.work', { hasText: 'Run the slow tests' });
  await work.getByText('npm run test:browser -- --workers 2').waitFor();
  assert.match(await work.innerText(), /Full access[^]*2 steps[^]*1 failed/);
  const broken = wide.locator('.ended', { hasText: 'Copy the files from the old server' });
  await broken.getByText('Failed').waitFor();
  await broken.getByText('The address does not answer.').waitFor();
  assert.equal(await wide.locator('.overview img.mark').first().evaluate((node: any) => node.complete && node.naturalWidth > 0), true, 'the mark of the agent is a picture that loads');
  await wide.locator('.server-facts').getByText(/^2 of \d+$/).waitFor();
  await wide.locator('.main .server-state').waitFor();
  await shoot(wide, 'overview-light');
  await wide.emulateMedia({ colorScheme: 'dark' });
  await shoot(wide, 'overview-dark');
  await wide.locator('.main .server-state').click();
  await wide.locator('.sheet').getByText('Signed in', { exact: true }).waitFor();
  await shoot(wide, 'server-dark');
  await wide.getByRole('button', { name: 'Close' }).click();
  await phone.goto(`${url}/#/`);
  await phone.locator('.card', { hasText: 'Run the slow tests' }).getByText('npm run test:browser -- --workers 2').waitFor();
  await phone.locator('.card', { hasText: 'Fix the header links again' }).getByText('Wants to run npm install --save-dev linkcheck').waitFor();
  await shoot(phone, 'phone-overview');

  // Somebody who may only read sees the question but cannot answer it. A guest gets nothing of all this.
  const typed = await open({ viewport: { width: 1280, height: 800 } });
  await typed.goto(url);
  await typed.getByLabel('Code').fill(/Code +(\S+)/.exec(terminal())![1]);
  await typed.getByRole('button', { name: 'Connect' }).click();
  await typed.locator('.overview').waitFor();
  const viewer = await open({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  await pairWith(viewer, { role: 'viewer', name: 'Wall screen' });
  await viewer.locator('.need').getByText('Waiting for the owner.').waitFor();
  assert.equal(await viewer.locator('.need').getByRole('button').count(), 0);
  for (const what of ['server', 'tools']) assert.ok((await guest.request.get(`${url}/api/${what}`)).status() >= 400, `a guest cannot ask for ${what}`);
  const heard = await guest.evaluate(() => new Promise<string>((resolve) => { const from = new EventSource('/api/events'); let all = ''; for (const name of ['chats', 'now']) from.addEventListener(name, (event) => { all += name + (event as MessageEvent).data; }); setTimeout(() => { from.close(); resolve(all); }, 1500); }));
  assert.ok(/^chats/.test(heard) && !/now\{|linkcheck|slow tests|permissionMode|does not answer/.test(heard), 'a guest hears only of the shared chat');

  // Allow from here. A half-typed answer to the question that follows survives news from the other chat.
  await need.getByRole('button', { name: 'Allow', exact: true }).click();
  await need.getByText('Where should “Help” point?').waitFor();
  await need.getByLabel('Your own answer').fill('Nowh');
  fs.writeFileSync(path.join(home, 'two'), '');
  await wide.locator('.ended', { hasText: 'Run the slow tests' }).waitFor();
  assert.equal(await need.getByLabel('Your own answer').evaluate((node: any) => node === document.activeElement && node.value), 'Nowh', 'typing goes on');
  await need.getByLabel('Your own answer').fill('Nowhere');
  await need.getByRole('button', { name: 'Answer' }).click();
  await wide.locator('.ended', { hasText: 'Fix the header links again' }).getByText('Done').waitFor();
  await wide.locator('.overview').getByText('Nothing is running.').waitFor();
  assert.match(fs.readFileSync(path.join(home, 'question.json'), 'utf8'), /Nowhere/);

  // Taking the phone away signs it out while it is open.
  const { devices } = await call('clanker/hub.web', { action: 'status' });
  await call('clanker/hub.web', { action: 'remove', id: devices.find((d: any) => d.name === 'My phone').id });
  await phone.getByText('Connect this device').waitFor();
  assert.deepEqual(await phone.evaluate(() => Object.keys(localStorage)), [], 'nothing stays for the next person');
  assert.equal((await phone.context().cookies()).length > 0 && (await phone.request.get(`${url}/api/me`)).status(), 401);
  assert.deepEqual(problems, []);
  console.log(`PASS hub web page (screenshots in ${path.relative(process.cwd(), outDir)})`);
} catch (error) {
  for (const [n, page] of pages.entries()) await page.screenshot({ path: path.join(outDir, `failed-${n}.png`) }).catch(() => {});
  if (problems.length) console.error(problems);
  throw error;
} finally {
  await browser.close();
  link?.destroy();
  hub.kill();
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
