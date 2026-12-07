// Reduce visual effects drops the goo filter that fuses the composer menus into the composer. Without it the menu must
// float as an ordinary rounded popover above the composer: no square foot, no stray fillet, no clipped bottom.
// Run: node ai-chat-panel/test/model-menu-reduced.mjs   (pictures in out/ui-review/model-menu-reduced/)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const out = path.resolve(fileURLToPath(new URL('../../out/ui-review/model-menu-reduced/', import.meta.url)));
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const [name, width, scheme, reducedEffects] of [['reduced-dark', 760, 'dark', true], ['reduced-light-narrow', 380, 'light', true], ['full-dark', 760, 'dark', false]]) {
    const { page, problems } = await openChat(browser, { width, height: 760, scale: 2, reducedEffects });
    await page.evaluate((light) => {
      document.body.classList.toggle('vscode-light', light);
      document.body.classList.toggle('vscode-dark', !light);
    }, scheme === 'light');
    await page.locator('#modelPill').click();
    const menu = page.locator('.model-menu.is-open').first();
    await menu.waitFor();
    await page.waitForTimeout(500);
    const g = await page.evaluate(() => {
      const m = document.querySelector('.model-menu.is-open');
      const s = getComputedStyle(m);
      const stage = getComputedStyle(m.parentElement);
      const fillets = getComputedStyle(m.parentElement.querySelector('.model-menu-fillets'));
      const r = m.getBoundingClientRect(), c = document.querySelector('.composer').getBoundingClientRect();
      return { gap: c.top - r.bottom, bl: parseFloat(s.borderBottomLeftRadius), br: parseFloat(s.borderBottomRightRadius), clip: stage.clipPath, fillets: fillets.display, left: r.left, right: r.right, vw: innerWidth };
    });
    const box = await menu.boundingBox();
    const composer = await page.locator('.composer').boundingBox();
    await page.screenshot({ path: path.join(out, `${name}.png`), clip: { x: 0, y: box.y - 8, width: Math.min(width, Math.max(box.x + box.width + 60, 360)), height: composer.y + 70 - (box.y - 8) } });
    if (reducedEffects) {
      assert.ok(g.gap >= 4 && g.gap <= 12, `${name}: menu floats just above the composer (gap ${g.gap})`);
      assert.ok(g.bl > 0 && g.br > 0, `${name}: bottom corners are rounded`);
      assert.equal(g.fillets, 'none', `${name}: no fillets without the goo filter`);
      assert.equal(g.clip, 'none', `${name}: the menu foot is not clipped`);
    } // With effects the glass renderer owns the menu's shape; full-dark.png is the comparison picture.
    assert.ok(g.left >= 0 && g.right <= g.vw, `${name}: menu stays inside the pane`);
    assert.deepEqual(problems, [], `${name}: no page errors`);
    await page.close();
  }
  console.log(`Reduced-effects composer menus float as rounded popovers. Pictures: ${out}`);
} finally {
  await browser.close();
}
