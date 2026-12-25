import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = path.resolve('out/ui-review/rail-hover-fix');
await fs.mkdir(out, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  args: ['--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader'],
});

try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, {
      width: 520,
      height: 640,
      scale: 2,
      realTime: true,
      sidebar: true,
    });
    await page.evaluate((t) => {
      document.body.classList.toggle('vscode-light', t === 'light');
      document.body.classList.toggle('vscode-dark', t === 'dark');
    }, theme);

    const send = (data: unknown) =>
      page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const now = new Date().toISOString();

    await send({
      type: 'chatLoaded',
      chat: {
        id: 'chat-main',
        projectId: 'proj-clanker',
        messages: [
          { id: 'u1', role: 'user', text: 'Check the sidebar rail hover animation over transcript text.' },
          {
            id: 'a1',
            role: 'assistant',
            agent: 'claude',
            text:
              'Here is a long detailed paragraph of assistant prose sitting right behind where the hover pill emerges from the right rail.\n\n' +
              'Fix up the guard regex and add the missing test coverage for the sidebar divider line.\n\n' +
              'On the last pass we updated the glass frosting and checked how the hover capsule floats above the divider and underlying text line.\n\n' +
              'Next I am checking both selected and idle chat tiles as well as the project tiles in dark and light themes.',
          },
          {
            id: 'a2',
            role: 'assistant',
            agent: 'claude',
            text: 'One more paragraph below so the transcript fills the middle of the viewport right next to the active chat icons in the rail.',
          },
        ],
        turnQueue: { turns: [], paused: false },
      },
    });

    await send({
      type: 'project',
      project: { id: 'proj-clanker', name: 'Clanker Controller', root: '/w/clanker' },
      projects: [
        { id: 'proj-clanker', name: 'Clanker Controller', root: '/w/clanker' },
        { id: 'proj-visor', name: 'Visor Studio', root: '/w/visor' },
      ],
      pinnedProjectIds: ['proj-clanker'],
      chatId: 'chat-main',
    });
    await send({ type: 'railLimits', value: { projects: 6, chats: 6 } });
    await send({
      type: 'history',
      sessions: [
        {
          id: 'chat-main',
          title: 'Understanding Dotos Execution',
          selected: true,
          state: 'running',
          projectId: 'proj-clanker',
          projectName: 'Clanker Controller',
          latestAgent: 'claude',
          lastMessage: {
            role: 'assistant',
            agent: 'claude',
            text: 'The screenshot shows it well: the main line underneath collides with the corners.',
          },
          updatedAt: now,
        },
        {
          id: 'chat-idle',
          title: 'Optimize Rust daemon memory',
          selected: false,
          projectId: 'proj-clanker',
          projectName: 'Clanker Controller',
          latestAgent: 'claude',
          lastMessage: {
            role: 'assistant',
            agent: 'claude',
            text: 'Reduced RSS by 42% using arena allocation.',
          },
          updatedAt: now,
        },
        {
          id: 'chat-wait',
          title: 'Waiting for approval on PR #184',
          selected: false,
          state: 'waiting',
          projectId: 'proj-clanker',
          projectName: 'Clanker Controller',
          latestAgent: 'gemini',
          lastMessage: {
            role: 'assistant',
            agent: 'gemini',
            text: 'Ready for your go-ahead to run the migration.',
          },
          updatedAt: now,
        },
      ],
    });
    await page.waitForTimeout(260);

    // 1. Assert broken .rail-neck element is completely gone
    assert.equal(await page.locator('.rail-neck').count(), 0, `${theme}: .rail-neck must not exist`);

    // 2. Hover selected running chat inside .project-chats-tray
    const mainItem = page.locator('.project-chats-tray .history-item[data-id="chat-main"]').first();
    const mainBox = await mainItem.boundingBox();
    assert.ok(mainBox, `${theme}: selected chat item visible`);
    await page.mouse.move(mainBox.x + mainBox.width / 2, mainBox.y + mainBox.height / 2);
    await page.waitForFunction(() => {
      const peek = document.querySelector('.project-chats-tray .history-item[data-id="chat-main"] .history-peek') as HTMLElement | null;
      const glass = document.querySelector('.rail-glass') as HTMLElement | null;
      if (!peek || !glass || glass.hidden) return false;
      const p = peek.getBoundingClientRect();
      const g = glass.getBoundingClientRect();
      return Math.abs(g.left - p.left) <= 1.5 && Math.abs(g.top - p.top) <= 1.5 && getComputedStyle(peek).opacity === '1';
    }, { timeout: 3000 });
    await page.waitForTimeout(260);

    const selectedDiag = await page.evaluate(() => {
      const rail = document.querySelector('.rail') as HTMLElement;
      const peek = document.querySelector('.project-chats-tray .history-item[data-id="chat-main"] .history-peek') as HTMLElement;
      const glass = document.querySelector('.rail-glass') as HTMLElement;
      const rRect = rail.getBoundingClientRect();
      const pRect = peek.getBoundingClientRect();
      const gRect = glass.getBoundingClientRect();
      const maskDecoded = decodeURIComponent(glass.style.maskImage || '');
      const pathMatch = maskDecoded.match(/d="([^"]+)"/);
      const pathD = pathMatch ? pathMatch[1] : '';
      return {
        hasHoverCut: rail.classList.contains('has-hover-cut'),
        cutTop: parseFloat(rail.style.getPropertyValue('--rail-cut-top')),
        cutBottom: parseFloat(rail.style.getPropertyValue('--rail-cut-bottom')),
        expectedTop: pRect.top - rRect.top,
        expectedBottom: pRect.bottom - rRect.top,
        glassHidden: glass.hidden,
        glassBackdrop: getComputedStyle(glass).backdropFilter,
        glassDeltaX: Math.abs(gRect.left - pRect.left),
        glassDeltaY: Math.abs(gRect.top - pRect.top),
        glassDeltaW: Math.abs(gRect.width - pRect.width),
        glassDeltaH: Math.abs(gRect.height - pRect.height),
        maskHasTailCurve: pathD.includes('Q'),
      };
    });

    assert.equal(selectedDiag.glassHidden, false, `${theme}: .rail-glass visible on hover`);
    assert.match(selectedDiag.glassBackdrop, /blur\(16px\)/, `${theme}: frosted 16px Liquid Glass backdrop`);
    assert.ok(selectedDiag.glassDeltaX <= 1.5 && selectedDiag.glassDeltaY <= 1.5, `${theme}: .rail-glass aligned to peek`);
    assert.ok(selectedDiag.glassDeltaW <= 1.5 && selectedDiag.glassDeltaH <= 1.5, `${theme}: .rail-glass matches peek size`);
    assert.equal(selectedDiag.maskHasTailCurve, false, `${theme}: tray chat mask must use tail=0 (full 38px squircle)`);
    assert.equal(selectedDiag.hasHoverCut, true, `${theme}: rail divider cut active when capsule crosses divider`);
    assert.ok(Math.abs(selectedDiag.cutTop - selectedDiag.expectedTop) <= 1.5, `${theme}: cutTop matches peek top`);
    assert.ok(Math.abs(selectedDiag.cutBottom - selectedDiag.expectedBottom) <= 1.5, `${theme}: cutBottom matches peek bottom`);

    const peekBox = await page
      .locator('.project-chats-tray .history-item[data-id="chat-main"] .history-peek')
      .boundingBox();
    assert.ok(peekBox);
    const clipY = Math.max(0, Math.round(peekBox.y - 75));
    await page.screenshot({
      path: path.join(out, `after-selected-${theme}.png`),
      clip: { x: 80, y: clipY, width: 440, height: 220 },
    });

    // 3. Also test high-contrast custom divider theme (like the user's beige border theme) in dark mode
    if (theme === 'dark') {
      await page.evaluate(() => {
        document.body.style.setProperty('--eo-border', '#b7aea0');
      });
      await page.waitForTimeout(80);
      await page.screenshot({
        path: path.join(out, 'after-bright-divider-dark.png'),
        clip: { x: 80, y: clipY, width: 440, height: 220 },
      });
      await page.evaluate(() => {
        document.body.style.removeProperty('--eo-border');
      });
    }

    // 4. Smooth pointer sweep down to waiting chat & verify glass + divider cut follow
    const waitItem = page.locator('.project-chats-tray .history-item[data-id="chat-wait"]').first();
    const waitBox = await waitItem.boundingBox();
    assert.ok(waitBox);
    await page.mouse.move(waitBox.x + waitBox.width / 2, waitBox.y + waitBox.height / 2, { steps: 6 });
    await page.waitForFunction(() => {
      const peek = document.querySelector('.project-chats-tray .history-item[data-id="chat-wait"] .history-peek') as HTMLElement | null;
      const glass = document.querySelector('.rail-glass') as HTMLElement | null;
      if (!peek || !glass || glass.hidden) return false;
      const p = peek.getBoundingClientRect();
      const g = glass.getBoundingClientRect();
      return Math.abs(g.left - p.left) <= 1.5 && Math.abs(g.top - p.top) <= 1.5 && getComputedStyle(peek).opacity === '1';
    }, { timeout: 3000 });
    await page.waitForTimeout(260);

    const waitDiag = await page.evaluate(() => {
      const rail = document.querySelector('.rail') as HTMLElement;
      const peek = document.querySelector('.project-chats-tray .history-item[data-id="chat-wait"] .history-peek') as HTMLElement;
      const glass = document.querySelector('.rail-glass') as HTMLElement;
      const rRect = rail.getBoundingClientRect();
      const pRect = peek.getBoundingClientRect();
      const gRect = glass.getBoundingClientRect();
      return {
        hasHoverCut: rail.classList.contains('has-hover-cut'),
        cutTop: parseFloat(rail.style.getPropertyValue('--rail-cut-top')),
        expectedTop: pRect.top - rRect.top,
        glassDeltaY: Math.abs(gRect.top - pRect.top),
      };
    });
    assert.equal(waitDiag.hasHoverCut, true, `${theme}: divider cut follows waiting chat`);
    assert.ok(waitDiag.glassDeltaY <= 1.5, `${theme}: .rail-glass tracks dock wave onto waiting chat`);
    assert.ok(Math.abs(waitDiag.cutTop - waitDiag.expectedTop) <= 1.5, `${theme}: cutTop tracks waiting chat`);

    await page.screenshot({
      path: path.join(out, `after-waiting-${theme}.png`),
      clip: { x: 80, y: clipY, width: 440, height: 220 },
    });

    // 5. Hover project tile and verify project-peek works cleanly too
    const projItem = page.locator('.project-item[data-id="proj-clanker"]').first();
    const projBox = await projItem.boundingBox();
    assert.ok(projBox);
    await page.mouse.move(projBox.x + projBox.width / 2, projBox.y + projBox.height / 2, { steps: 6 });
    await page.waitForTimeout(360);
    await page.screenshot({
      path: path.join(out, `after-project-${theme}.png`),
      clip: { x: 80, y: clipY, width: 440, height: 220 },
    });

    // 6. Move pointer off the rail and verify divider cut & glass hide cleanly
    await page.mouse.move(40, 40, { steps: 4 });
    await page.waitForTimeout(350);
    const cleanDiag = await page.evaluate(() => {
      const rail = document.querySelector('.rail') as HTMLElement;
      const glass = document.querySelector('.rail-glass') as HTMLElement;
      return {
        hasHoverCut: rail.classList.contains('has-hover-cut'),
        glassHidden: glass.hidden,
      };
    });
    assert.equal(cleanDiag.hasHoverCut, false, `${theme}: divider cut clears on pointer leave`);
    assert.equal(cleanDiag.glassHidden, true, `${theme}: .rail-glass hides on pointer leave`);
    assert.deepEqual(problems, [], `${theme}: zero runtime errors`);

    await page.close();
  }
  console.log('rail-hover-ui: OK (dark + light)');
} finally {
  await browser.close();
}
