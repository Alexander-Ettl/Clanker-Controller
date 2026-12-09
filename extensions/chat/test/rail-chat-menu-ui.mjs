import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const out = process.env.RAIL_MENU_OUT
  ? path.resolve(process.env.RAIL_MENU_OUT)
  : path.resolve('out/ui-review/rail-chat-menu');
await fs.mkdir(out, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['light', 'dark']) {
    const { page, problems } = await openChat(browser, { width: 820, height: 740, scale: 2, realTime: true, sidebar: true });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const now = new Date().toISOString();

    await send({
      type: 'project',
      project: { id: 'proj-clanker', name: 'Clanker Controller', root: '/workspace/clanker-controller' },
      projects: [
        { id: 'proj-clanker', name: 'Clanker Controller', root: '/workspace/clanker-controller' },
        { id: 'proj-visor', name: 'Visor', root: '/workspace/visor' },
      ],
      pinnedProjectIds: ['proj-clanker'],
      chatId: 'chat-main',
    });
    await send({
      type: 'history',
      chatFoldersEnabled: true,
      sessions: [
        {
          id: 'chat-main',
          title: 'Build Intelligent UI & Pop-out Menu',
          selected: true,
          pinned: true,
          state: 'running',
          branchCount: 3,
          projectId: 'proj-clanker',
          projectName: 'Clanker Controller',
          latestAgent: 'gemini',
          updatedAt: now,
        },
        {
          id: 'chat-idle',
          title: 'Optimize Rust daemon memory',
          selected: false,
          pinned: false,
          projectId: 'proj-clanker',
          projectName: 'Clanker Controller',
          latestAgent: 'claude',
          updatedAt: now,
        },
      ],
      folders: [
        { id: 'folder-sprint', name: 'Sprint', chatIds: ['chat-main'], pinned: false },
        { id: 'folder-ideas', name: 'Ideas', chatIds: [], pinned: false },
      ],
    });

    await page.waitForTimeout(120);
    const folderTile = page.locator('.history-item[data-folder-id="folder-sprint"]');
    if (await folderTile.count()) await folderTile.first().click();
    const target = page.locator('.history-item[data-id="chat-main"]').first();
    await target.waitFor({ state: 'visible', timeout: 8000 });

    await target.click({ button: 'right' });
    const menu = page.locator('.image-context-menu.is-chat-menu');
    await menu.waitFor({ state: 'visible' });

    const audit = await page.evaluate(() => {
      const m = document.querySelector('.image-context-menu.is-chat-menu');
      const rect = m.getBoundingClientRect();
      const headTitle = m.querySelector('.image-context-chat-title')?.textContent?.trim();
      const headSub = m.querySelector('.image-context-chat-sub')?.textContent?.trim();
      const headBadge = m.querySelector('.image-context-chat-badge')?.textContent?.trim();
      const items = [...m.querySelectorAll('.image-context-item')].map((el) => ({
        action: el.dataset.action,
        text: el.querySelector('.image-context-label')?.textContent?.trim() || el.textContent.trim(),
        hint: el.querySelector('.image-context-hint')?.textContent?.trim() || '',
        svg: el.querySelector('svg')?.innerHTML || '',
        height: Math.round(el.getBoundingClientRect().height),
        disabled: el.disabled,
      }));
      return {
        inViewport: rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        dividers: m.querySelectorAll('.image-context-divider').length,
        pairs: m.querySelectorAll('.image-context-pair').length,
        headTitle,
        headSub,
        headBadge,
        items,
      };
    });

    assert.equal(audit.inViewport, true, `${theme}: menu must stay within viewport`);
    assert.equal(audit.headTitle, 'Build Intelligent UI & Pop-out Menu');
    assert.equal(audit.headBadge, 'Running');
    assert.match(audit.headSub, /Clanker Controller/);
    assert.equal(audit.dividers, 2, `${theme}: expected 2 section dividers`);
    assert.equal(audit.pairs, 1, `${theme}: expected 1 compact Rename/Pin pair`);

    const byAction = Object.fromEntries(audit.items.map((i) => [i.action, i]));
    assert.equal(audit.items[0].action, 'popOutChat', `${theme}: Pop out should be the first item`);
    assert.equal(byAction.popOutChat.text, 'Pop out');
    assert.ok(byAction.renameChat && byAction.pinChat && byAction.setChatCategory && byAction.moveChatToFolder && byAction.moveChatToProject);
    assert.ok(byAction.forkChat && byAction.viewBranches && byAction.shareChat && byAction.stopChat && byAction.deleteChat);
    assert.equal(byAction.viewBranches.hint, '3');
    assert.notEqual(byAction.shareChat.svg, byAction.forkChat.svg, `${theme}: Share chat must not reuse Fork icon`);
    assert.notEqual(byAction.viewBranches.svg, byAction.forkChat.svg, `${theme}: View branches should have its own icon`);
    assert.ok(byAction.popOutChat.height <= 34, `${theme}: desktop row height should be compact (got ${byAction.popOutChat.height}px)`);

    // Hover Pop out cleanly for visual inspection
    await menu.locator('[data-action="popOutChat"]').hover();
    await page.waitForTimeout(140);

    const mBox = await menu.boundingBox();
    const padX = 16;
    const padY = 14;
    const clipX = Math.max(0, Math.floor(mBox.x - padX));
    const clipY = Math.max(0, Math.floor(mBox.y - padY));
    const clipW = Math.min(820 - clipX, Math.ceil(mBox.width + padX * 2 + 54));
    const clipH = Math.min(740 - clipY, Math.ceil(mBox.height + padY * 2));
    await page.screenshot({
      path: path.join(out, `chat-menu-${theme}.png`),
      clip: { x: clipX, y: clipY, width: clipW, height: clipH },
      animations: 'disabled',
    });

    // Click Pop out -> verify popOutChat message posted
    await page.evaluate(() => { window.sent.length = 0; });
    await menu.locator('[data-action="popOutChat"]').click();
    const popMsg = await page.evaluate(() => window.sent.find((m) => m.type === 'popOutChat'));
    assert.deepEqual(popMsg, { type: 'popOutChat', id: 'chat-main' }, `${theme}: Pop out posts popOutChat`);

    // Reopen and verify Work category… posts setChatCategory
    await target.click({ button: 'right' });
    await menu.locator('[data-action="setChatCategory"]').click();
    const catMsg = await page.evaluate(() => window.sent.find((m) => m.type === 'setChatCategory'));
    assert.deepEqual(catMsg, { type: 'setChatCategory', id: 'chat-main' }, `${theme}: Work category posts setChatCategory`);

    // Reopen and verify Move to folder… opens submenu with selected checkmark + Remove from folder
    await target.click({ button: 'right' });
    await menu.locator('[data-action="moveChatToFolder"]').click();
    const folderMenu = page.locator('.image-context-menu.is-chat-menu');
    await folderMenu.waitFor({ state: 'visible' });
    assert.equal(await folderMenu.locator('[data-action="setChatFolder:folder-sprint"].is-selected').count(), 1);
    await folderMenu.locator('[data-action="removeChatFromFolder"]').click();
    const folderMsg = await page.evaluate(() => window.sent.find((m) => m.type === 'setChatFolder'));
    assert.deepEqual(folderMsg, { type: 'setChatFolder', chatId: 'chat-main', folderId: null });

    assert.deepEqual(problems, [], `${theme}: zero page/console errors`);
    await page.close();
  }
  console.log('PASS: sidebar chat context menu verified in light & dark themes');
} finally {
  await browser.close();
}
