import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

// The "Waiting for computer resources" notice shows briefly, never splits or counts as a step, then moves under the steps.
const out = process.env.MEMORY_NOTICE_OUT || 'out/ui-review/memory-notice';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  channel: process.platform === 'win32' ? 'msedge' : undefined,
  args: ['--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader'],
});
const CHROMIUM_FLAGS =
  'chrome-headless-shell --type=renderer --headless=old --no-sandbox --disable-dev-shm-usage ' +
  '--disable-back-forward-cache --disable-background-timer-throttling --force-color-profile=srgb ' +
  '--remote-debugging-pipe --ozone-platform=headless --disable-gpu-compositing --num-raster-threads=4';
const run = async (theme: string, level: number) => {
  const { page, problems } = await openChat(browser, { width: 560, height: 640, scale: 2 });
  const send = (data) => page.evaluate((m) => window.dispatchEvent(new MessageEvent('message', { data: m })), data);
  const tool = async (toolId: string) => {
    await send({ type: 'tool_start', toolId, name: 'read_file', command: `src/${toolId}.ts` });
    await send({ type: 'tool_end', toolId, output: 'ok' });
  };
  const memory = () => send({
    type: 'notice',
    kind: 'memory',
    text: `Clanker stopped ${CHROMIUM_FLAGS} to keep the editor responsive.`,
    detail: 'RAM use reached 96% (limit 95%). Process chrome-headless-shell (pid 41289) was using 1569 MB.',
  });
  const visible = () => page.locator('.chat-notice.is-memory:visible').count();
  const shot = (name: string) => page.locator('.turn').last().screenshot({ path: `${out}/${name}-${theme}.png` });
  if (theme === 'light') await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });

  await memory();
  assert.equal(await page.locator('.chat-notice.is-memory').count(), 0, 'an empty chat keeps its welcome screen');

  await send({ type: 'detailLevel', level });
  await send({ type: 'userMessage', text: 'Check all controls.' });
  await send({ type: 'routing', agentId: 'claude', modelLabel: 'Claude' });
  await tool('a');
  await tool('b');
  await memory();
  await tool('c');
  await memory();
  await page.clock.runFor(100);
  assert.equal(await visible(), 1, 'a newer notice replaces the older one');
  if (level === 3) assert.equal(await page.locator('.step-strip .step-count').textContent(), '3 steps', 'notices do not split the running steps');
  await send({ type: 'delta', text: 'The controls are ', model: 'claude' });
  await page.clock.runFor(100);
  assert.equal(await visible(), 1, 'the notice stays while it is fresh');

  // Verify detail-level copy: levels 1-3 hide technical process/flags; levels 4-5 show concise process name (never raw flags).
  const activeNotice = page.locator('.chat-notice.is-memory:visible').first();
  const inlineText = (await activeNotice.locator('.chat-notice-text').innerText()).trim();
  if (level <= 3) {
    assert.match(inlineText, /^Waiting for computer resources\s+Clanker stopped a background process to keep the editor responsive\.$/);
    assert.doesNotMatch(inlineText, /chrome-headless-shell|--type=renderer/);
  } else {
    assert.match(inlineText, /^Waiting for computer resources\s+Clanker stopped chrome-headless-shell to keep the editor responsive\.$/);
    assert.doesNotMatch(inlineText, /--type=renderer/);
  }
  if (level === 3) {
    await shot('fresh');
    // Hovering reveals the Liquid Glass popover with the exact stopped process, RAM info, and raw command.
    await activeNotice.hover();
    await page.clock.runFor(250);
    const pop = activeNotice.locator('.chat-notice-popover');
    assert.equal(await pop.evaluate((el) => getComputedStyle(el).visibility), 'visible', 'popover opens on hover');
    const popText = await pop.innerText();
    assert.match(popText, /What happened/i);
    assert.match(popText, /Clanker stopped chrome-headless-shell to keep the editor responsive\./);
    assert.match(popText, /RAM use reached 96%/);
    assert.match(popText, /--type=renderer/);
    // Capture a tight clip enclosing both the notice and its floating popover.
    const nBox = await activeNotice.boundingBox();
    const pBox = await pop.boundingBox();
    assert.ok(nBox && pBox);
    const clipTop = Math.max(0, Math.floor(Math.min(nBox.y, pBox.y) - 12));
    const clipBottom = Math.min(640, Math.ceil(Math.max(nBox.y + nBox.height, pBox.y + pBox.height) + 14));
    await page.screenshot({
      path: `${out}/fresh-hover-${theme}.png`,
      clip: { x: 12, y: clipTop, width: 536, height: clipBottom - clipTop },
    });
    await page.mouse.move(4, 4);
    await page.clock.runFor(250);
  }
  if (level === 4 && theme === 'dark') {
    const nBox = await activeNotice.boundingBox();
    assert.ok(nBox);
    await page.screenshot({
      path: `${out}/fresh-level4-${theme}.png`,
      clip: { x: 12, y: Math.max(0, Math.floor(nBox.y - 12)), width: 536, height: Math.ceil(nBox.height + 24) },
    });
  }

  await page.clock.runFor(8000);
  assert.equal(await visible(), 0, 'the notice leaves the transcript');
  await send({ type: 'delta', text: 'all centered.', model: 'claude' });
  await page.clock.runFor(200);
  assert.equal(await page.locator('.msg-assistant').count(), 1, 'a notice never splits a reply');
  assert.deepEqual(await page.locator('.turn > .work-summary > summary .work-label').allTextContents(), ['3 steps']);
  assert.equal(await page.locator('.work-steps > .chat-notice.is-memory').count(), 2, 'both notices are under the steps');
  if (level === 3) await shot('settled');

  // Settled before any fold follows it: hidden until its steps fold.
  await tool('d');
  await memory();
  await page.clock.runFor(8100);
  assert.equal(await visible(), 0);
  await tool('e');
  await send({ type: 'delta', text: 'Done.', model: 'claude' });
  await page.clock.runFor(200);
  await send({ type: 'turn_complete' });
  await page.clock.runFor(1000);
  const labels = await page.locator('.turn > .work-summary:not(.is-empty) > summary .work-label').allTextContents();
  assert.deepEqual(labels, ['3 steps', '2 steps']);
  assert.equal(await page.locator('.work-steps > .chat-notice.is-memory').count(), 3);
  assert.equal(await visible(), 0, 'closed folds hide them');
  await page.locator('.turn > .work-summary:not(.is-empty) > summary').first().click();
  await page.mouse.move(4, 4);
  await page.clock.runFor(600);
  assert.ok(await visible() >= 2, 'opening the steps shows them');
  if (level === 3) await shot('opened');
  assert.deepEqual(problems, []);
  await page.close();
};
try {
  await Promise.all([run('dark', 3), run('light', 3)]);
  await Promise.all([run('dark', 2), run('dark', 4)]);
  console.log('memory-notice-ui ok');
} finally {
  await browser.close();
}
