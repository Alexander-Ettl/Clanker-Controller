/** Build and capture the local Atlas and its separate Stage fixtures without editor/provider calls. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { ATLAS_BASELINE, ATLAS_EXTRA_SCREENS } from '../../../apps/atlas/baseline-manifest.ts';
import { startAtlasServer } from './atlas-test-server.mts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const out = path.resolve(process.env.CLANKER_ATLAS_CAPTURE_OUT || path.join(root, 'out/ui-review/atlas-baseline'));
const requested = process.argv[2]?.split(',') ?? [];
const themes = ['dark', 'light'];
type Result = { group: string; id: string; theme: string; file?: string; width?: number; height?: number; clippedDocumentOverflow?: number; error?: string };
const ids = ATLAS_BASELINE.map(group => group.id);
const cases = ATLAS_BASELINE.flatMap(group => group.shots.map(shot => ({ group: group.id, ...shot })));
assert.equal(new Set(ids).size, ids.length, 'duplicate workflow ID');
assert.equal(new Set(cases.map(c => c.id)).size, cases.length, 'duplicate capture ID');
assert.ok(requested.every(id => ids.includes(id) || cases.some(c => c.id === id)), 'unknown capture filter');
const selected = cases.filter(spec => !requested.length || requested.includes(spec.group) || requested.includes(spec.id));
const runStage = !requested.length || requested.includes('stage');
await fs.mkdir(out, { recursive: true });

const { origin, close } = await startAtlasServer();
const results: Result[] = [];
let browser;
try {
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
  // Verify the ordinary Atlas navigator reaches each new manifest route.
  const navigation = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  await navigation.goto(origin + '/atlas/#screens/empty');
  await navigation.locator('#screenList [data-id="empty"]').waitFor();
  for (const screen of ATLAS_EXTRA_SCREENS) {
    await navigation.locator('#screenList [data-id="' + screen.id + '"]').click();
    assert.equal(await navigation.locator('#screenTitle').textContent(), screen.title);
    const frameSource = await navigation.locator('#chatFrame').getAttribute('src');
    assert.equal(new URL(frameSource!, origin).searchParams.get('state'), screen.state);
  }
  await navigation.close();

  const jobs = selected.flatMap(spec => themes.map(theme => ({ spec, theme })));
  async function worker() {
    const page = await browser.newPage({ viewport: { width: 560, height: 800 }, reducedMotion: 'reduce', deviceScaleFactor: 1 });
    await page.route(/^https?:\/\//, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.clock.setFixedTime(new Date('2026-03-02T08:00:00Z'));
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text() + ' (' + m.location().url + ')'); });
    for (let job; (job = jobs.shift());) {
      const { spec, theme } = job, width = spec.width ?? 560, height = spec.height ?? 800;
      errors.length = 0;
      const result: Result = { group: spec.group, id: spec.id, theme, width, height };
      try {
        await page.setViewportSize({ width, height });
        await page.goto(origin + '/real-ui/?state=' + encodeURIComponent(spec.state) + '&theme=' + theme, { waitUntil: 'load' });
        await page.locator('body.vscode-' + theme + '[data-atlas-ready="' + spec.state + '"]').waitFor({ timeout: 8000 });
        if (spec.click) await page.locator(spec.click).first().click({ timeout: 5000 });
        if (spec.cadFile) {
          const card = page.locator('.chat-media-card[data-path*="' + spec.cadFile + '"]').first();
          await card.scrollIntoViewIfNeeded();
          // "Wait for hidden" alone passes before a lazy viewport even exists. Require the
          // viewer's explicit successful render state, not just a canvas with a painted backdrop.
          await card.locator('.cad-viewport:not(.is-loading) .cad-status[hidden]').waitFor({ state: 'attached', timeout: 25000 });
          assert.ok(await card.locator('.cad-canvas').evaluate((node: HTMLCanvasElement) =>
            node.width > 100 && node.height > 100 && node.toDataURL('image/png').length > 2000), 'real fixture geometry did not draw');
        }
        let ready = page.locator(spec.ready);
        if (spec.match) ready = ready.filter({ hasText: spec.match });
        // Some real fixtures initialize while a sheet is being shown; wait on content, not a sleep.
        await ready.first().waitFor({ timeout: 9000 });
        await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
        // The clipped usage rail keeps labels off-canvas while collapsed. Its scrollWidth is not a
        // horizontal scrollbar: check reading/action surfaces and record the clipped root diagnostic.
        const geometry = await page.evaluate(() => ({
          root: document.documentElement.scrollWidth - innerWidth,
          clipped: getComputedStyle(document.body).overflowX === 'hidden',
          overflow: ['#transcript', '.composer', '.fs-modal-sheet', '#peopleModal .pp-scroll', '#appsModal .ah-view']
            .flatMap(selector => [...document.querySelectorAll<HTMLElement>(selector)]
              .filter(node => node.clientWidth > 0 && node.checkVisibility())
              .map(node => ({ selector, overflow: node.scrollWidth - node.clientWidth,
                edge: node.getBoundingClientRect().right - innerWidth, start: node.getBoundingClientRect().left })))
            .filter(row => row.overflow > 2 || row.edge > 2 || row.start < -2),
        }));
        assert.ok(geometry.clipped || geometry.root <= 1, 'unclipped document overflow at ' + width);
        assert.deepEqual(geometry.overflow, [], 'visible surface overflow at ' + width);
        result.clippedDocumentOverflow = geometry.root;
        const file = spec.id + '-' + theme + '.png';
        if (spec.crop) {
          const crop = page.locator(spec.crop).first();
          await crop.scrollIntoViewIfNeeded();
          await crop.screenshot({ path: path.join(out, file), animations: 'disabled', timeout: 9000 });
        } else {
          await page.screenshot({ path: path.join(out, file), animations: 'disabled' });
        }
        assert.deepEqual(errors, [], 'browser/errors');
        results.push({ ...result, file });
        console.log('Captured', file);
      } catch (error) {
        results.push({ ...result, error: String(error) + (errors.length ? '\n' + errors.join('\n') : '') });
        console.error('Atlas capture failed:', spec.id, theme, String(error).split('\n')[0]);
      }
    }
    await page.close();
  }
  await Promise.all(Array.from({ length: Math.min(3, jobs.length) }, worker));
  if (runStage) {
    try {
      execFileSync(process.execPath, ['extensions/chat/test/stage-ui.mts'], {
        cwd: root, env: { ...process.env, CLANKER_STAGE_SCREENSHOTS: out }, stdio: 'inherit',
      });
      for (const id of ['github-stage', 'cad-stage']) for (const theme of themes) {
        const file = id + '-' + theme + '.png';
        await fs.access(path.join(out, file));
        results.push({ group: 'stage', id, theme, file });
      }
    } catch (error) { results.push({ group: 'stage', id: 'stage', theme: 'both', error: String(error) }); }
  }
  const sequence = [...cases.map(c => c.id), 'github-stage', 'cad-stage'];
  results.sort((a, b) => sequence.indexOf(a.id) - sequence.indexOf(b.id) || a.theme.localeCompare(b.theme));
  await fs.writeFile(path.join(out, 'captures.json'), JSON.stringify(results, null, 2) + '\n');

  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const sections = ATLAS_BASELINE.map(group => {
    const actual = results.filter(r => r.group === group.id && r.file);
    if (!actual.length) return '';
    const representative = group.id === 'walkthroughs' && actual.some(r => r.id === 'cad-3d') ? 'cad-3d' : actual[0].id;
    const figure = (r: Result) => '<figure><a href="' + r.file + '"><img src="' + r.file + '" alt="' + escape(group.title + ' · ' + r.id + ' · ' + r.theme) + '"></a><figcaption>' + escape(r.id + ' · ' + r.theme) + '</figcaption></figure>';
    const extras = actual.filter(r => r.id !== representative);
    return '<section><h2>' + escape(group.title) + '</h2><p>' + escape(group.covers) + '</p><div class="pair">' + actual.filter(r => r.id === representative).map(figure).join('') + '</div>' +
      (extras.length ? '<details><summary>' + extras.length + ' companion captures</summary><div class="pair">' + extras.map(figure).join('') + '</div></details>' : '') + '</section>';
  }).join('');
  const gallery = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Clanker UI Atlas baseline</title><style>' +
    '*{box-sizing:border-box}body{margin:0;padding:24px;background:#111419;color:#f2f4f8;font:14px/1.45 system-ui,sans-serif}h1{font-size:36px;margin:0}header p,p,figcaption{color:#bec6d4}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(520px,100%),1fr));gap:16px}section{border:1px solid #343d48;border-radius:12px;padding:13px}h2{font-size:16px;margin:0}p{margin:5px 0 10px}.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}figure{margin:0;min-width:0}img{width:100%;height:220px;object-fit:contain;object-position:top;background:#191e26;border-radius:8px}summary{cursor:pointer;margin-top:8px}a{color:inherit}</style><header><h1>Clanker UI Atlas</h1><p>Real renderer · synthetic workflows · dark and light · 390 px where relevant</p></header><main>' + sections + '</main></html>';
  const galleryPath = path.join(out, 'gallery.html');
  await fs.writeFile(galleryPath, gallery);
  if (!requested.length && sections) {
    const board = await browser.newPage({ viewport: { width: 1740, height: 900 }, reducedMotion: 'reduce' });
    await board.goto(pathToFileURL(galleryPath).href);
    await board.screenshot({ path: path.join(out, 'contact-sheet.png'), fullPage: true, animations: 'disabled' });
    await board.close();
  }
  const failed = results.filter(r => r.error);
  console.log(`Atlas baseline: ${results.filter(r => r.file).length} screenshots, ${failed.length} failures; ${out}`);
  assert.equal(failed.length, 0, 'see captures.json for failed fixture states');
} finally {
  await browser?.close();
  close();
}
