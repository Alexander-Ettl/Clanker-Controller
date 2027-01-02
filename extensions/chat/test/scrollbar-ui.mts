#!/usr/bin/env node
// Every scrollbar is the same floating pill: horizontal like vertical, with no arrows and no box behind it.
// Usage: node scrollbar-ui.mts [out dir]. Screenshots go to out/ui-review/scrollbars.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { renderGithubStageHtml } = require('../lib/stage-manager.ts');
const media = path.resolve(import.meta.dirname, '../media');
const out = path.resolve(process.argv[2] || path.resolve(import.meta.dirname, '../../../out/ui-review/scrollbars'));
fs.mkdirSync(out, { recursive: true });

// `scrollbar-width: thin` or a scrollbar-color makes Chromium ignore ::-webkit-scrollbar and draw its native bar.
const native = fs.readdirSync(media).filter((f) => f.endsWith('.css')).flatMap((f) => fs.readFileSync(path.join(media, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, '')).split('\n')
  .map((line, i) => (/scrollbar-width:\s*thin|scrollbar-color:(?!\s*auto)/.test(line) ? `${f}:${i + 1}` : '')).filter(Boolean));

const image = (w: number, fill: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="200"><rect width="${w}" height="200" fill="${fill}"/></svg>`)}`;
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, ignoreDefaultArgs: ['--hide-scrollbars'] });

/** What the bar takes up, and its painted pixels at the start of the bar, on the thumb and at the empty end. */
async function bar(page: any, selector: string, axis: 'x' | 'y') {
  const el = page.locator(selector).first();
  await el.evaluate((n: HTMLElement) => n.scrollIntoView({ block: 'center' })); // the composer covers the lower end of the chat
  await page.mouse.move(0, 0);
  const m = await el.evaluate((n: HTMLElement, axis: string) => {
    const r = n.getBoundingClientRect(), s = getComputedStyle(n);
    if (axis === 'x') n.scrollLeft = 0; else n.scrollTop = 0;
    const size = axis === 'x' ? n.offsetHeight - n.clientHeight - parseFloat(s.borderTopWidth) - parseFloat(s.borderBottomWidth) : n.offsetWidth - n.clientWidth - parseFloat(s.borderLeftWidth) - parseFloat(s.borderRightWidth);
    return { x: r.x, y: r.y, w: r.width, h: r.height, size, overflows: axis === 'x' ? n.scrollWidth > n.clientWidth : n.scrollHeight > n.clientHeight };
  }, axis);
  await page.waitForTimeout(80);
  const png = (await page.screenshot({ animations: 'disabled' })).toString('base64');
  const paint = await page.evaluate(async ({ png, m, axis }: any) => {
    const img = new Image(); img.src = `data:image/png;base64,${png}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d')!; ctx.drawImage(img, 0, 0);
    const k = img.width / innerWidth, at = (x: number, y: number) => [...ctx.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].slice(0, 3);
    const mid = 5.5, point = (along: number, across = mid) => (axis === 'x' ? at(m.x + along, m.y + m.h - across) : at(m.x + m.w - across, m.y + along));
    const far = (axis === 'x' ? m.w : m.h) - 9, same = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 6);
    return { arrowFree: same(point(4), point(far)), boxFree: same(point(far), point(far, 1.5)), thumb: !same(point(30), point(far)) };
  }, { png, m, axis });
  return { ...m, ...paint };
}

async function chat(light: boolean) {
  const { page, problems } = await openChat(browser, { width: 380, height: 620, scale: 2, realTime: true });
  await page.evaluate((light: boolean) => {
    // VS Code's own webview default, which must not win either.
    const style = document.createElement('style'); style.textContent = 'html { scrollbar-color: #797979 #333; }'; document.head.prepend(style);
    if (light) { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); }
    document.body.dataset.detailLevel = '3';
  }, light);
  await page.evaluate((images: string[]) => {
    const sent = (window as any).sent, push = sent.push.bind(sent);
    sent.push = (...items: any[]) => {
      for (const m of items) if (m?.type === 'previewFile') setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: m.requestId, path: m.path, name: m.path, uri: images[Number(m.path[1])], mime: 'image/svg+xml', kind: 'image' } })), 5);
      return push(...items);
    };
  }, [image(420, '#7c8fa8'), image(380, '#a8927c'), image(420, '#7ca88d')]);
  const send = (data: any) => page.evaluate((data: any) => window.dispatchEvent(new MessageEvent('message', { data })), data);
  await send({ type: 'userMessage', text: 'Compare the renders.' });
  for (const i of [0, 1, 2]) {
    await send({ type: 'tool_start', toolId: `v${i}`, name: 'view_file', command: `v${i}.png`, file: `v${i}.png`, agent: 'codex' });
    await send({ type: 'tool_end', toolId: `v${i}`, output: '', agent: 'codex' });
  }
  const wide = 'one two three four five six seven eight nine ten '.repeat(3);
  await send({ type: 'delta', model: 'codex', text: `Renders compared.\n\n\`\`\`sh\necho ${wide}\n\`\`\`\n\n${'A line of text to make the chat scroll.\n\n'.repeat(12)}` });
  await send({ type: 'turn_complete', durationMs: 900 });
  await page.waitForFunction(() => document.querySelectorAll('.viewed-images-tile.is-loaded img').length === 3, null, { timeout: 8000 });
  // A finished turn folds its steps, and the images in them.
  await page.getByText('3 steps').click();
  await page.getByText('Viewed 3 images').click();
  const bars = { vertical: await bar(page, '.transcript', 'y'), images: await bar(page, '.viewed-images-strip', 'x'), code: await bar(page, '.transcript pre:has(code), .transcript pre code', 'x') };
  await page.evaluate(() => { document.querySelector('.transcript')!.scrollTop = 0; });
  await page.waitForTimeout(80);
  const strip = await page.locator('.tool-viewed-images').boundingBox();
  await page.screenshot({ path: path.join(out, `images${light ? '-light' : ''}.png`), clip: { x: Math.max(0, strip.x - 4), y: strip.y - 4, width: strip.width + 8, height: strip.height + 10 } });
  await page.screenshot({ path: path.join(out, `chat${light ? '-light' : ''}.png`) });
  assert.deepEqual(problems, []);
  await page.close();
  return bars;
}

async function github() {
  const page = await browser.newPage({ viewport: { width: 760, height: 420 }, deviceScaleFactor: 2 });
  const detail = { kind: 'issue', number: 1, title: 'Wide log', state: 'OPEN', author: 'fixture', url: 'https://review.example.invalid/1', body: `Log:\n\n\`\`\`\n${'column '.repeat(60)}\n\`\`\`\n\n${'More text.\n\n'.repeat(20)}` };
  await page.setContent(renderGithubStageHtml({ repoName: 'example/repo', items: [detail], releases: [], selectedDetail: detail, activeTab: 'issues' }), { waitUntil: 'load' });
  await page.addStyleTag({ content: 'html { scrollbar-color: #797979 #333; }' });
  await page.locator('.ghv-code-block pre').first().waitFor({ timeout: 5000 });
  const bars = { vertical: await bar(page, '.gh-detail', 'y'), code: await bar(page, '.ghv-code-block pre', 'x') };
  await page.screenshot({ path: path.join(out, 'github-stage.png') });
  await page.close();
  return bars;
}

try {
  const [dark, light, stage] = await Promise.all([chat(false), chat(true), github()]);
  const failed: string[] = native.map((at) => `${at} asks for a native scrollbar`);
  for (const [surface, bars] of Object.entries({ dark, light, stage })) for (const [name, b] of Object.entries(bars)) {
    const covered = surface !== 'stage' && name === 'vertical'; // the composer floats over the lower end of the chat's bar
    if (!(b.overflows && b.size === 11 && b.thumb && (covered || (b.arrowFree && b.boxFree)))) failed.push(`${surface} ${name}: ${JSON.stringify(b)}`);
  }
  assert.deepEqual(failed, []);
  console.log('scrollbar-ui ok');
} finally {
  await browser.close();
}
