// PERF-3D-01 benchmark (opt-in, not part of npm test): loads real CAD files through the real chat page and
// host preview path, then reports first-frame timing, main-thread long tasks while loading, frame pacing while
// orbiting and idle rendering afterwards.
//   node extensions/chat/test/cad-perf-bench.mts <file.step|stl|...> [more files] [--runs 3] [--json out.json] [--no-scene-cache] [--revisions N]
// --revisions N: after each run's first load, open N byte-edited copies in the same page (a live edit loop:
// every copy misses the scene cache, so this times repeat imports with a warm page).
// STEP/IGES go through the real persistent scene cache (lib/cad-scene-cache.ts) in a fresh temp dir per file:
// run 0 is the cold import that fills it, later runs are reopens that should hit it.
import fs from 'node:fs/promises';
import os from 'node:os';
import { unwatchFile } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : fallback; };
const runs = Number(flag('--runs', '3'));
const jsonOut = flag('--json', '');
const profile = args.includes('--profile') ? (args.splice(args.indexOf('--profile'), 1), true) : false;
const useSceneCache = !args.includes('--no-scene-cache');
const revisions = Number(flag('--revisions', '0'));
const shotsDir = flag('--shots', ''); // canvas screenshot per run, to compare cold vs cached renders
const files = args.filter(a => !a.startsWith('--'));
if (!files.length) { console.error('usage: cad-perf-bench.mts <cad files...> [--runs N] [--json out.json]'); process.exit(2); }

const pct = (xs: number[], p: number) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; };
const round = (n: number) => Math.round(n * 10) / 10;
function printTopSelf(title: string, prof: any) {
  const byId = new Map(prof.nodes.map(n => [n.id, n]));
  const self = new Map();
  const total = new Map();
  const parent = new Map();
  for (const n of prof.nodes) for (const c of n.children || []) parent.set(c, n.id);
  const keyOf = (n) => { const f = n.callFrame; return `${f.functionName || '(anon)'} ${path.basename(f.url)}:${f.lineNumber + 1}`; };
  prof.samples.forEach((id, i) => {
    const ms = (prof.timeDeltas[i] || 0) / 1000;
    const n = byId.get(id);
    self.set(keyOf(n), (self.get(keyOf(n)) || 0) + ms);
    const seen = new Set();
    for (let cur = id; cur != null; cur = parent.get(cur)) { const k = keyOf(byId.get(cur)); if (!seen.has(k)) { seen.add(k); total.set(k, (total.get(k) || 0) + ms); } }
  });
  const skip = /^\((idle|program|root|garbage collector)\)/;
  console.log(title);
  for (const [k, v] of [...self].filter(([k]) => !skip.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log(`  self ${v.toFixed(1).padStart(8)}  ${k}`);
  for (const [k, v] of [...total].filter(([k]) => !skip.test(k) && /cad-viewer|cad-parsers|main\.js/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log(`  total ${v.toFixed(1).padStart(7)}  ${k}`);
}

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, args: ['--use-angle=gl', '--enable-gpu', '--ignore-gpu-blocklist'] /* real GPU; the default is SwiftShader (CPU) */ });
const report: any[] = [];
try {
  for (const file of files) {
    const abs = path.resolve(file);
    const size = (await fs.stat(abs)).size;
    const { createCadSceneCache } = require('../lib/cad-scene-cache.ts');
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cad-scene-cache-bench-'));
    const sceneCache = createCadSceneCache({ dir: cacheDir });
    // Revision copies live beside a copy of the file so the host resolves them like the original.
    const served = new Map([[path.basename(abs), abs]]);
    const workDir = revisions > 0 ? await fs.mkdtemp(path.join(os.tmpdir(), 'cad-bench-rev-')) : path.dirname(abs);
    if (revisions > 0) {
      const original = await fs.readFile(abs);
      await fs.copyFile(abs, path.join(workDir, path.basename(abs)));
      const { name: stem, ext } = path.parse(abs);
      for (let k = 1; k <= revisions; k++) {
        const revName = `${stem}-rev${k}${ext}`;
        await fs.writeFile(path.join(workDir, revName), Buffer.concat([original, Buffer.from(`\n/* bench revision ${k} */\n`)]));
        served.set(revName, path.join(workDir, revName));
      }
    }
    for (let run = 0; run < runs; run++) {
      const { page, problems } = await openChat(browser, { width: 900, height: 900, realTime: true });
      const { ChatWindowHost } = require('../extension.ts');
      const emit = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
      await page.route('http://127.0.0.1/cad-bench/**', route => route.fulfill({ path: served.get(decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() || '')) || abs, contentType: 'application/octet-stream' }));
      const host = Object.assign(Object.create(ChatWindowHost.prototype), {
        deps: { workspaceDir: workDir, sessionDir: workDir },
        panel: { webview: { postMessage: emit, asWebviewUri: (uri) => `http://127.0.0.1/cad-bench/${encodeURIComponent(path.basename(uri.fsPath))}` } },
      });
      await page.exposeFunction('serveCadPreview', message => host.previewFile(message.path, message.requestId, false, false, message.fallbackPaths, message.imageSize));
      // Scene cache over HTTP routes: exposeFunction would JSON-encode a 50 MB buffer.
      await page.route('http://127.0.0.1/cad-scene-cache/**', async (route) => {
        const key = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() || '');
        if (route.request().method() === 'POST') {
          const ok = await sceneCache.store(key, route.request().postDataBuffer());
          return route.fulfill({ status: ok ? 204 : 500 });
        }
        const file = await sceneCache.lookup(key);
        return file ? route.fulfill({ path: file, contentType: 'application/octet-stream' }) : route.fulfill({ status: 404 });
      });
      await page.exposeFunction('cadSceneCacheHas', async key => Boolean(await sceneCache.lookup(key)));
      await page.evaluate((useSceneCache) => {
        window.CLANKER_CAD_FRAME_TIMING = true;
        window.CLANKER_FAKE_SCENE_CACHE = false;
        window._benchPuts = [];
        window._benchCache = [];
        document.addEventListener('clanker:cad-scene-cache', (e) => window._benchCache.push(e.detail));
        window._bench = { longTasks: [], frames: [], first: null };
        new PerformanceObserver((list) => { for (const e of list.getEntries()) window._bench.longTasks.push({ start: e.startTime, dur: e.duration }); }).observe({ type: 'longtask', buffered: true });
        document.addEventListener('clanker:cad-first-frame-submitted', (e) => { window._bench.first ??= { ...e.detail, at: performance.now() }; });
        const push = window.sent.push.bind(window.sent);
        window.sent.push = (...messages) => {
          for (const message of messages) {
            if (message.type === 'previewFile') void window.serveCadPreview(message);
            else if (message.type === 'cadSceneCacheGet') {
              const reply = uri => window.dispatchEvent(new MessageEvent('message', { data: { type: 'cadSceneCacheResult', requestId: message.requestId, key: message.key, uri } }));
              if (!useSceneCache) continue; // the webview times out to a miss, like a host without the cache
              void window.cadSceneCacheHas(message.key).then(has => reply(has ? `http://127.0.0.1/cad-scene-cache/${message.key}` : null));
            } else if (message.type === 'cadSceneCachePut' && useSceneCache) {
              window._benchPuts.push(fetch(`http://127.0.0.1/cad-scene-cache/${message.key}`, { method: 'POST', body: message.bytes }).then(r => r.status, () => 0));
            }
          }
          return push(...messages.map(m => m.type === 'cadSceneCachePut' ? { type: m.type, key: m.key, byteLength: m.bytes?.byteLength } : m));
        };
      }, useSceneCache);
      const name = path.basename(abs);
      const loadCdp = profile ? await page.context().newCDPSession(page) : null;
      if (loadCdp) { await loadCdp.send('Profiler.enable'); await loadCdp.send('Profiler.setSamplingInterval', { interval: 200 }); await loadCdp.send('Profiler.start'); }
      const t0 = await page.evaluate(() => performance.now());
      await emit({ type: 'chatLoaded', chat: { id: 'cad-bench', modelId: 'auto', messages: [{ role: 'assistant', text: `Model: [${name}](./${name})` }] } });
      await page.waitForFunction(() => window._bench.first, null, { timeout: 180000 });
      const loaded = await page.evaluate(() => ({ now: performance.now(), first: window._bench.first, lt: window._bench.longTasks.slice() }));
      const loadLong = loaded.lt.filter(t => t.start >= t0);
      if (loadCdp) {
        const { profile: prof } = await loadCdp.send('Profiler.stop');
        printTopSelf('top self time during load, main thread (ms):', prof);
        await loadCdp.detach();
      }

      // Orbit for ~2 s with a pointer drag and record frame intervals plus long tasks.
      const canvas = page.locator('.cad-canvas').first();
      if (shotsDir) { await page.waitForTimeout(600); await canvas.screenshot({ path: path.join(shotsDir, `${path.basename(abs)}-run${run}.png`) }); }
      const box = await canvas.boundingBox();
      await page.evaluate(() => {
        window._bench.frames = [];
        let last = performance.now();
        const tick = (t) => { window._bench.frames.push(t - last); last = t; if (!window._bench.stopFrames) requestAnimationFrame(tick); };
        window._bench.stopFrames = false; requestAnimationFrame(tick);
      });
      const cdp = profile ? await page.context().newCDPSession(page) : null;
      if (cdp) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start'); }
      const orbitStart = await page.evaluate(() => performance.now());
      const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      for (let i = 0; i < 120; i++) await page.mouse.move(cx + Math.sin(i / 9) * box.width * 0.3, cy + Math.cos(i / 13) * box.height * 0.2, { steps: 1 });
      await page.mouse.up();
      const orbit = await page.evaluate((start) => { window._bench.stopFrames = true; return { frames: window._bench.frames.slice(2), lt: window._bench.longTasks.filter(t => t.start >= start), end: performance.now() }; }, orbitStart);

      if (cdp) {
        const { profile: prof } = await cdp.send('Profiler.stop');
        printTopSelf('top self time during orbit (ms):', prof);
      }
      // Hover sweep without buttons: picking runs on pointermove.
      const hoverStart = await page.evaluate(() => performance.now());
      for (let i = 0; i < 60; i++) await page.mouse.move(box.x + 10 + (i / 60) * (box.width - 20), cy + Math.sin(i / 5) * 30);
      const hover = await page.evaluate((start) => ({ lt: window._bench.longTasks.filter(t => t.start >= start), dur: performance.now() - start }), hoverStart);

      // Idle: does anything keep the main thread busy after interaction stops?
      await page.waitForTimeout(400);
      const idle = await page.evaluate(async () => {
        const start = performance.now();
        let busy = 0, n = 0;
        await new Promise(resolve => { const end = start + 2000; const loop = () => { const t = performance.now(); n++; if (t < end) setTimeout(loop, 0); else resolve(null); }; loop(); });
        busy = window._bench.longTasks.filter(t => t.start >= start).reduce((a, t) => a + t.dur, 0);
        return { busyMs: busy, turns: n };
      });
      const revisionMs: number[] = [];
      for (let k = 1; k <= revisions; k++) {
        const revName = `${path.parse(abs).name}-rev${k}${path.parse(abs).ext}`;
        await page.evaluate(() => { window._bench.first = null; });
        const r0 = await page.evaluate(() => performance.now());
        await emit({ type: 'chatLoaded', chat: { id: `cad-bench-rev${k}`, modelId: 'auto', messages: [{ role: 'assistant', text: `Model: [${revName}](./${revName})` }] } });
        await page.waitForFunction(() => window._bench.first, null, { timeout: 180000 });
        revisionMs.push(round(await page.evaluate((r0) => window._bench.first.at - r0, r0)));
      }
      const row = {
        file: name, bytes: size, run,
        ...(revisions > 0 ? { revisionFirstFrameMs: revisionMs } : {}),
        firstFrameMs: round(loaded.first.at - t0),
        sceneAvailableMs: round(loaded.first.sceneAvailableMs),
        triangles: loaded.first.triangles,
        renderer: loaded.first.renderer,
        loadLongTaskMs: round(loadLong.reduce((a, t) => a + t.dur, 0)),
        loadLongestTaskMs: round(Math.max(0, ...loadLong.map(t => t.dur))),
        orbitFrameP50: round(pct(orbit.frames, 0.5)), orbitFrameP95: round(pct(orbit.frames, 0.95)),
        orbitLongTaskMs: round(orbit.lt.reduce((a, t) => a + t.dur, 0)),
        hoverLongTaskMs: round(hover.lt.reduce((a, t) => a + t.dur, 0)), hoverMs: round(hover.dur),
        idleBusyMs: round(idle.busyMs),
        // The viewer's own decode outcome (clanker:cad-scene-cache), plus whether a miss was actually stored.
        sceneCache: await page.evaluate(async () => {
          await new Promise(r => setTimeout(r, 0));
          const puts = await Promise.all(window._benchPuts);
          const seen = window._benchCache.map(d => d.outcome + (d.reason ? `(${d.reason})` : '')).join(',') || 'n/a';
          return puts.length ? `${seen}→stored(${puts.join(',')})` : seen;
        }),
        problems: problems.length,
      };
      report.push(row);
      console.log(JSON.stringify(row));
      host.panelDisposed = true;
      for (const [f, onChange] of host.documentPreviewWatches || []) unwatchFile(f, onChange);
      await page.close();
    }
    await fs.rm(cacheDir, { recursive: true, force: true });
    if (revisions > 0) await fs.rm(workDir, { recursive: true, force: true });
  }
} finally {
  await browser.close();
}
if (jsonOut) await fs.writeFile(jsonOut, JSON.stringify(report, null, 2));
