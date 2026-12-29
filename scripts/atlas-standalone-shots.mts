#!/usr/bin/env node
// Photographs the standalone versions and reports layout faults (text cut off, page scrolling, tiny or faint type).
// Usage: node scripts/atlas-standalone-shots.mts <slug> [screen ...] [--quick]
//        node scripts/atlas-standalone-shots.mts --watch
// --watch serves agents whose sandbox cannot start a browser: they write
//   _work/standalone/shots/<slug>.request   (optional text: screen names and/or "quick")
// and wait for _work/standalone/shots/<slug>/report.txt to carry the request's id line.
// No server and no network: pages are answered from disk, everything else is blocked.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { SCREENS, checkSite, standaloneDir } from './atlas-standalone.mts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rawCliArgs = process.argv.slice(2);
const isV2 = rawCliArgs.includes('--v2');
const sitesFolder = isV2 ? 'sites-v2' : 'sites';
const out = path.join(root, '_work', 'standalone', isV2 ? 'shots-v2' : 'shots');
const ORIGIN = 'http://atlas.local';
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.webm': 'video/webm', '.woff2': 'font/woff2', '.json': 'application/json', '.js': 'application/javascript; charset=utf-8',
};
const frame = esbuild.transformSync(fs.readFileSync(path.join(standaloneDir, 'kit', 'frame.ts'), 'utf8'), { loader: 'ts', target: 'es2022' }).code;

async function serve(context: BrowserContext): Promise<void> {
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const file = path.join(standaloneDir, decodeURIComponent(url.pathname));
    if (url.origin !== ORIGIN || !file.startsWith(standaloneDir + path.sep)) return route.abort();
    if (url.pathname.endsWith('/kit/frame.js')) return route.fulfill({ contentType: TYPES['.js'], body: frame });
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: TYPES[path.extname(file)] ?? 'application/octet-stream', body: fs.readFileSync(file) });
  });
}

/** Runs in the page. Only reports what a person could see. */
function inspect(): string[] {
  const found = new Set<string>();
  const label = (el: Element): string => `<${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).join('.') : ''}> "${(el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 48)}"`;
  const W = innerWidth, H = innerHeight;
  const doc = document.scrollingElement ?? document.documentElement;
  if (doc.scrollWidth > W + 1) found.add(`the page is ${doc.scrollWidth - W}px wider than the window`);
  if (doc.scrollHeight > H + 1) found.add(`the page is ${doc.scrollHeight - H}px taller than the window; let a pane scroll instead`);
  for (const img of document.images) if (img.complete && !img.naturalWidth) found.add(`picture does not load: ${img.getAttribute('src')}`);

  const parse = (c: string): number[] | null => {
    const m = c.match(/^rgba?\(([^)]+)\)$/);
    const v = m?.[1]?.split(/[ ,/]+/).map(Number);
    return v && v.length >= 3 && v.every((n) => !Number.isNaN(n)) ? [v[0]!, v[1]!, v[2]!, v[3] ?? 1] : null;
  };
  const lum = (c: number[]): number => {
    const [r, g, b] = c.slice(0, 3).map((n) => { const s = n / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const over = (a: number[], b: number[]): number[] => [0, 1, 2].map((i) => a[i]! * a[3]! + b[i]! * (1 - a[3]!)).concat(1);

  for (const el of document.querySelectorAll<HTMLElement>('body *')) {
    if (el.closest('svg, .sr, [aria-hidden="true"], [inert], [data-miniature]')) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
    if (!own || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height || box.right < 0 || box.bottom < 0 || box.left > W || box.top > H) continue;
    const style = getComputedStyle(el);
    const size = parseFloat(style.fontSize);
    if (size < 12) found.add(`text at ${size}px: ${label(el)}`);
    if ((style.overflowX === 'hidden' || style.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 1 && style.textOverflow !== 'ellipsis') found.add(`text is cut off: ${label(el)}`);
    if (style.position !== 'fixed' && (box.right > W + 1 || box.left < -1) && !scrollsSideways(el)) found.add(`runs out of the window: ${label(el)}`);
    // Contrast, only where the background is a plain colour all the way down.
    let bg: number[] | null = null;
    const layers: number[][] = [];
    for (let p: Element | null = el; p; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.backgroundImage !== 'none' || s.backdropFilter !== 'none' || parseFloat(s.opacity) < 1) { layers.length = 0; bg = null; break; }
      const c = parse(s.backgroundColor);
      if (!c) { bg = null; break; }
      if (c[3]! > 0) layers.push(c);
      if (c[3] === 1) { bg = layers.reduceRight((under, top) => over(top, under)); break; }
      if (s.position === 'absolute' || s.position === 'fixed') { bg = null; break; }
    }
    const fg = parse(style.color);
    if (bg && fg && !el.closest(':disabled')) {
      const a = lum(over(fg, bg)), b = lum(bg);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const large = size >= 24 || (size >= 18.6 && Number(style.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) found.add(`contrast ${ratio.toFixed(1)}:1: ${label(el)}`);
    }
  }
  for (const el of document.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [contenteditable]')) {
    if (!el.checkVisibility({ visibilityProperty: true })) continue;
    const name = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.getAttribute('title') || el.textContent?.trim()
      || (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ? el.labels?.length || el.getAttribute('placeholder') : '')
      || el.querySelector('img[alt]:not([alt=""])');
    if (!name) found.add(`control without a name: <${el.tagName.toLowerCase()} class="${el.getAttribute('class') ?? ''}">`);
  }
  return [...found];

  function scrollsSideways(node: Element): boolean {
    for (let p = node.parentElement; p; p = p.parentElement) if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX)) return true;
    return false;
  }
}

interface Job { screen: string; theme: 'light' | 'dark'; width: number; height: number; picture: string }

async function shoot(browser: Browser, slug: string, screens: readonly string[], quick: boolean): Promise<string> {
  const dir = path.join(out, slug);
  fs.mkdirSync(dir, { recursive: true });
  const sitesDir = path.join(standaloneDir, sitesFolder);
  const { site, problems } = checkSite(slug, sitesDir);
  const native = site?.theme ?? 'light';
  const other = native === 'light' ? 'dark' : 'light';
  const jobs: Job[] = [];
  for (const screen of screens) {
    if (!fs.existsSync(path.join(sitesDir, slug, `${screen}.html`))) continue;
    jobs.push({ screen, theme: native, width: 1440, height: 900, picture: `${screen}-${native}.png` });
    if (quick) continue;
    jobs.push({ screen, theme: other, width: 1440, height: 900, picture: `${screen}-${other}.png` });
    jobs.push({ screen, theme: native, width: 1280, height: 720, picture: `${screen}-small.png` });
    jobs.push({ screen, theme: native, width: 1920, height: 1080, picture: `${screen}-large.png` });
  }
  // One line per fault, however many sizes and themes show it.
  const faultsSeen = new Map<string, Set<string>>();
  const note = (screen: string, where: string, fault: string): void => {
    const key = `${screen}: ${fault}`;
    faultsSeen.set(key, (faultsSeen.get(key) ?? new Set()).add(where));
  };
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  await serve(context);
  const queue = [...jobs];
  const work = async (page: Page): Promise<void> => {
    let errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    for (let job = queue.shift(); job; job = queue.shift()) {
      errors = [];
      try {
        await page.setViewportSize({ width: job.width, height: job.height });
        await page.goto(`${ORIGIN}/${sitesFolder}/${slug}/${job.screen}.html?theme=${job.theme}`, { waitUntil: 'load', timeout: 10_000 });
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const faults = [...errors.map((e) => `script error: ${e}`), ...await page.evaluate(inspect)];
        await page.screenshot({ path: path.join(dir, job.picture) });
        for (const fault of faults) note(job.screen, `${job.theme} ${job.width}`, fault);
      } catch (error) {
        note(job.screen, `${job.theme} ${job.width}`, error instanceof Error ? error.message.split('\n')[0] ?? '' : String(error));
      }
    }
  };
  try {
    await Promise.all(await Promise.all([1, 2, 3].map(async () => work(await context.newPage()))));
    if (screens.length > 3) await contactSheet(context, dir, slug, native, quick ? [native] : [native, other], screens);
  } finally {
    await context.close();
  }
  const lines = [...faultsSeen].map(([fault, where]) => `${fault}  (${[...where].sort().join(', ')})`);
  return [
    `files: ${problems.length ? '\n  ' + problems.join('\n  ') : 'complete'}`,
    `pictures: ${path.relative(root, dir)}/<screen>-light.png, -dark.png (1440x900), -small.png (1280x720), -large.png (1920x1080), overview-<theme>.png`,
    `layout: ${lines.length ? '\n  ' + lines.sort().join('\n  ') : 'nothing found'}`,
  ].join('\n');
}

async function contactSheet(context: BrowserContext, dir: string, slug: string, native: string, themes: string[], screens: readonly string[]): Promise<void> {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1800, height: 1000 });
  for (const theme of themes) {
    const cells = screens.map((s) => path.join(dir, `${s}-${theme}.png`)).filter((f) => fs.existsSync(f))
      .map((f) => `<figure><img src="data:image/png;base64,${fs.readFileSync(f).toString('base64')}"><figcaption>${path.basename(f, '.png')}</figcaption></figure>`).join('');
    await page.setContent(`<style>body{margin:12px;background:#777;font:14px sans-serif;color:#fff;display:grid;grid-template-columns:repeat(3,1fr);gap:12px}figure{margin:0}img{width:100%;display:block}</style>${cells}`);
    await page.screenshot({ path: path.join(dir, `overview-${theme}.png`), fullPage: true });
  }
  await page.close();
}

const args = rawCliArgs.filter((a) => a !== '--v2');
const wanted = (words: string[]): { screens: readonly string[]; quick: boolean } => {
  const named = SCREENS.filter((s) => words.includes(s));
  return { screens: named.length ? named : SCREENS, quick: words.includes('quick') || words.includes('--quick') };
};
const launch = (): Promise<Browser> => chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });

if (args.includes('--watch')) {
  fs.mkdirSync(out, { recursive: true });
  console.log(`Darkroom open: ${path.relative(root, out)}/<slug>.request`);
  let browser = await launch();
  const busy = new Set<string>();
  for (;;) {
    if (!browser.isConnected()) browser = await launch();
    for (const name of fs.readdirSync(out)) {
      const slug = name.match(/^([a-z][a-z-]*)\.request$/)?.[1];
      // Two at a time keeps memory flat while many builders are waiting.
      if (!slug || busy.has(slug) || busy.size >= 2 || !fs.existsSync(path.join(standaloneDir, sitesFolder, slug))) continue;
      const request = path.join(out, name);
      const text = fs.readFileSync(request, 'utf8').trim();
      fs.rmSync(request);
      busy.add(slug);
      const started = Date.now();
      const { screens, quick } = wanted(text.split(/\s+/));
      void shoot(browser, slug, screens, quick)
        .catch((error: unknown) => `failed: ${error instanceof Error ? error.message : String(error)}`)
        .then((report) => {
          fs.writeFileSync(path.join(out, slug, 'report.tmp'), `request: ${text}\n${report}\n`);
          fs.renameSync(path.join(out, slug, 'report.tmp'), path.join(out, slug, 'report.txt'));
          console.log(`${new Date().toISOString().slice(11, 19)} ${slug} ${screens.length} screens in ${((Date.now() - started) / 1000).toFixed(1)}s`);
        })
        .finally(() => busy.delete(slug));
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
} else {
  const [slug] = args;
  if (!slug || !fs.existsSync(path.join(standaloneDir, sitesFolder, slug))) throw new Error(`Name a version from apps/atlas/standalone/${sitesFolder}`);
  const browser = await launch();
  const { screens, quick } = wanted(args.slice(1));
  console.log(await shoot(browser, slug, screens, quick));
  await browser.close();
}
