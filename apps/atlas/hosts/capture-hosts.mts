#!/usr/bin/env node
// Renders the host composites (compose.html) at each screenshot's native size into apps/proposal/public/img/hosts/.
// Needs the atlas server: npm run ui:atlas (default port 4173, or ATLAS_PORT).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const out = path.join(root, 'apps/proposal/public/img/hosts');
const base = `http://127.0.0.1:${process.env.ATLAS_PORT || 4173}/hosts/compose.html`;
const hosts: Record<string, readonly [number, number]> = {
  onshape: [1930, 937],
  ableton: [2559, 1364],
};
const layers = ['after', 'before'] as const;

const browser = await chromium.launch();
try {
  for (const [host, [width, height]] of Object.entries(hosts)) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    for (const layer of layers) {
      await page.goto(`${base}?host=${host}&layer=${layer}`);
      await page.waitForSelector('body[data-ready="1"]');
      const file = layer === 'before' ? `${host}-before.png` : `${host}.png`;
      await page.screenshot({ path: path.join(out, file) });
      console.log(`${file} ${width}x${height}`);
    }
    if (errors.length) throw new Error(`${host}: ${errors.join('; ')}`);
    await page.close();
  }
} finally { await browser.close(); }
