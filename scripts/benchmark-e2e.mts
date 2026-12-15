#!/usr/bin/env node
// Comprehensive end-to-end performance & footprint benchmark for Clanker Controller.
// Measures codebase footprint, host cold-load & RAM, backend ops (ChatStore/Search/Scheduler/Icons/Settings),
// and real-webview Playwright E2E timings (startup, chatLoaded, streaming deltas, chat switching,
// Settings open/tabs, composer mentions, Find in chat, Seti icon apply), flagging anything > 20ms.
// Usage: node scripts/benchmark-e2e.mts [--out out/benchmarks/baseline.json] [--compare out/benchmarks/baseline.json]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { chromium } from 'playwright';
import { openChat } from '../extensions/chat/test/ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const outPath = opt('out', path.join(root, 'out/benchmarks/latest.json'));
const comparePath = opt('compare', null);

function locateSetiThemeDir() {
  const candidates = [
    process.env.VSCODE_SETI_DIR,
    '/usr/share/code/resources/app/extensions/theme-seti',
    '/usr/share/code-insiders/resources/app/extensions/theme-seti',
    '/usr/share/antigravity/resources/app/extensions/theme-seti',
  ].filter(Boolean);
  const localOpt = path.join(os.homedir(), '.local', 'opt');
  if (fs.existsSync(localOpt)) {
    try {
      for (const entry of fs.readdirSync(localOpt)) {
        if (/^(?:vscode|code|antigravity)/i.test(entry)) {
          candidates.push(path.join(localOpt, entry, 'resources', 'app', 'extensions', 'theme-seti'));
        }
      }
    } catch { /* ignore unreadable opt dir */ }
  }
  return candidates.find((dir) => fs.existsSync(path.join(dir, 'package.json'))) || null;
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return Number((s[Math.floor(s.length / 2)] || 0).toFixed(2));
}
function p95(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return Number((s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] || 0).toFixed(2));
}
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'target' || e.name === '.git' || e.name === 'out') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function measureFootprint() {
  const groups = {
    extensionJs: ['extensions/chat/extension.js'],
    chatLib: walk(path.join(root, 'extensions/chat/lib')),
    chatMediaJs: walk(path.join(root, 'extensions/chat/media')).filter(f => /\.(js|mjs)$/.test(f) && !f.includes('/vendor/')),
    chatMediaCss: walk(path.join(root, 'extensions/chat/media')).filter(f => f.endsWith('.css') && !f.includes('/vendor/')),
    chatMediaVendor: walk(path.join(root, 'extensions/chat/media/vendor')),
    webviewSrc: walk(path.join(root, 'extensions/chat/webview-src')),
    coreRust: walk(path.join(root, 'core')).filter(f => f.endsWith('.rs')),
    voiceRouter: walk(path.join(root, 'packages/voice-router')),
  };
  const summary = {};
  let prodLines = 0, prodBytes = 0;
  for (const [key, list] of Object.entries(groups)) {
    let lines = 0, bytes = 0;
    for (const relOrAbs of list) {
      const f = path.isAbsolute(relOrAbs) ? relOrAbs : path.join(root, relOrAbs);
      if (!fs.existsSync(f)) continue;
      const buf = fs.readFileSync(f);
      bytes += buf.length;
      if (/\.(js|mjs|cjs|ts|mts|cts|tsx|css|rs|html|json)$/.test(f)) lines += buf.toString('utf8').split('\n').length;
    }
    summary[key] = { files: list.length, lines, kb: Number((bytes / 1024).toFixed(1)) };
    if (key !== 'chatMediaVendor') { prodLines += lines; prodBytes += bytes; }
  }
  summary.prodTotal = { lines: prodLines, kb: Number((prodBytes / 1024).toFixed(1)) };
  return summary;
}

function measureHostColdLoad() {
  const probe = `
    const Module = require('node:module');
    const orig = Module._load;
    const noop = () => ({ dispose() {} });
    const fakeVscode = {
      env: { language: 'en', appName: 'Visual Studio Code', machineId: 'bench' },
      version: '1.100.0',
      Uri: { file: (p) => ({ fsPath: p, path: p, toString: () => p }), joinPath: (b, ...p) => ({ fsPath: require('path').join(b.fsPath || String(b), ...p), toString: () => require('path').join(b.fsPath || String(b), ...p) }) },
      window: { activeColorTheme: { kind: 2 }, createOutputChannel: () => ({ appendLine(){}, show(){}, dispose(){} }), createStatusBarItem: () => ({ show(){}, hide(){}, dispose(){} }), registerWebviewViewProvider: noop, registerWebviewPanelSerializer: noop },
      workspace: { isTrusted: true, workspaceFolders: [], getConfiguration: () => ({ get: (_, d) => d, inspect: () => ({}) }), onDidChangeConfiguration: noop, onDidChangeWorkspaceFolders: noop },
      commands: { registerCommand: noop, executeCommand: async () => undefined },
      extensions: { all: [] },
      StatusBarAlignment: { Left: 1, Right: 2 },
      ViewColumn: { Active: -1, Beside: -2 },
      ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    };
    Module._load = function (req, parent, isMain) {
      if (req === 'vscode') return fakeVscode;
      return orig.call(this, req, parent, isMain);
    };
    const mem0 = process.memoryUsage();
    const t0 = performance.now();
    require('./extensions/chat/extension.js');
    const ms = performance.now() - t0;
    const mem1 = process.memoryUsage();
    console.log(JSON.stringify({
      requireMs: Number(ms.toFixed(2)),
      rssMb: Number((mem1.rss / 1048576).toFixed(2)),
      heapUsedMb: Number((mem1.heapUsed / 1048576).toFixed(2)),
      heapDeltaMb: Number(((mem1.heapUsed - mem0.heapUsed) / 1048576).toFixed(2)),
      modulesLoaded: Object.keys(require.cache).length,
    }));
  `;
  const samples = [];
  for (let i = 0; i < 3; i++) {
    const raw = execFileSync(process.execPath, ['-e', probe], { cwd: root, encoding: 'utf8' }).trim();
    samples.push(JSON.parse(raw));
  }
  return {
    requireMs: median(samples.map(s => s.requireMs)),
    rssMb: median(samples.map(s => s.rssMb)),
    heapUsedMb: median(samples.map(s => s.heapUsedMb)),
    heapDeltaMb: median(samples.map(s => s.heapDeltaMb)),
    modulesLoaded: samples[0].modulesLoaded,
  };
}

function historyFixture(turns = 60) {
  return Array.from({ length: turns }, (_, i) => [
    { role: 'user', text: `Review module ${i} in extensions/chat/media/main.js and verify edge case ${i}.`, at: '2026-03-02T07:00:00Z' },
    { role: 'assistant', text: `Checked change **${i}** across [main.js](file:///repo/extensions/chat/media/main.js#L10-L20) and [style.css](file:///repo/extensions/chat/media/style.css).\n\n\`\`\`js\nfunction step_${i}(x) {\n  return x * ${i + 1};\n}\n\`\`\`\n\n| Metric | Value |\n| --- | --- |\n| Latency | ${i} ms |\n| Status | OK |\n`, agent: 'codex', modelLabel: 'GPT 6.1 Sol Medium', at: '2026-03-02T07:01:00Z' },
    ...Array.from({ length: 3 }, (_, j) => ({ role: 'tool', event: { name: 'Read', file: `extensions/chat/lib/mod-${i}-${j}.js`, toolId: `t-${i}-${j}`, output: 'line ok\n'.repeat(20) }, done: true, offset: 18 })),
  ]).flat();
}

async function measureHostOps() {
  const { ChatStore } = require(path.join(root, 'extensions/chat/lib/chat-store.ts'));
  const { SchedulerQueue } = require(path.join(root, 'extensions/chat/lib/scheduler-queue.ts'));
  const editorIcons = require(path.join(root, 'extensions/chat/lib/editor-file-icons.ts'));
  const { schemaFrom } = require(path.join(root, 'extensions/chat/lib/settings-file.ts'));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'extensions/chat/package.json'), 'utf8'));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-e2e-bench-'));
  try {
    const store = new ChatStore(tmp);
    const msgs = historyFixture(60);
    const ids = [];
    for (let i = 0; i < 30; i++) {
      const c = { ...store.create(), title: `Chat ${i}`, messages: msgs };
      store.save(c);
      ids.push(c.id);
    }

    const time = (fn, n = 5) => {
      const out = [];
      for (let i = 0; i < n; i++) {
        const t0 = performance.now();
        fn();
        out.push(performance.now() - t0);
      }
      return median(out);
    };

    const chatListColdMs = time(() => new ChatStore(tmp).list(), 5);
    const chatListWarmMs = time(() => store.list(), 5);
    const chatLoadMs = time(() => store.load(ids[0]), 5);
    const chatSaveMs = time(() => { const loaded = store.load(ids[0]); store.save(loaded?.chat || loaded); }, 5);

    const searchCold = [];
    for (let i = 0; i < 3; i++) {
      const fresh = new ChatStore(tmp);
      const t0 = performance.now();
      await fresh.searchMessages('edge case 42');
      searchCold.push(performance.now() - t0);
    }
    const searchWarm = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      await store.searchMessages('edge case 42');
      searchWarm.push(performance.now() - t0);
    }

    const sched = new SchedulerQueue({ workspaceDir: tmp, sessionDir: tmp });
    await sched.load();
    for (let i = 0; i < 40; i++) {
      await sched.enqueue({ prompt: `Task ${i}`, model: 'claude', dispatchTrigger: 'fixed-time', dispatchTime: new Date(Date.now() + (i - 10) * 60000).toISOString() });
    }
    const schedLoadSamples = [];
    for (let i = 0; i < 5; i++) {
      const s2 = new SchedulerQueue({ workspaceDir: tmp, sessionDir: tmp });
      const t0 = performance.now();
      await s2.load();
      schedLoadSamples.push(performance.now() - t0);
    }

    const schemaGenMs = time(() => schemaFrom(pkg), 5);

    let setiLoadMs = null;
    const setiExt = locateSetiThemeDir();
    if (setiExt) {
      const setiPkg = JSON.parse(fs.readFileSync(path.join(setiExt, 'package.json'), 'utf8'));
      const exts = [{ extensionPath: setiExt, packageJSON: setiPkg }];
      setiLoadMs = time(() => editorIcons.loadIconThemePayload({ themeId: 'vs-seti', themeKind: 'dark', extensions: exts }), 5);
    }

    return {
      chatListColdMs,
      chatListWarmMs,
      chatLoadMs,
      chatSaveMs,
      searchColdMs: median(searchCold),
      searchWarmMs: median(searchWarm),
      schedulerLoad50Ms: median(schedLoadSamples),
      settingsSchemaMs: schemaGenMs,
      setiIconThemeLoadMs: setiLoadMs,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function measureWebviewE2E() {
  const { historyPage } = require(path.join(root, 'extensions/chat/lib/chat-history.ts'));
  const browser = await chromium.launch({ headless: true });
  try {
    // 1. Cold startup (3 fresh pages)
    const startupSamples = [];
    let staticMetrics = null;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const { page, problems } = await openChat(browser, { width: 1100, height: 900, realTime: true });
      const interactiveMs = performance.now() - t0;
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Performance.enable');
      const perfMetrics = (await cdp.send('Performance.getMetrics')).metrics;
      const metricMap = Object.fromEntries(perfMetrics.map(m => [m.name, m.value]));
      const domStats = await page.evaluate(() => {
        let cssRules = 0;
        for (const s of document.styleSheets) {
          try { cssRules += s.cssRules.length; } catch {}
        }
        const scripts = [...document.querySelectorAll('script[src]')].map(s => s.getAttribute('src'));
        const styles = [...document.querySelectorAll('link[rel="stylesheet"]')].map(l => l.getAttribute('href'));
        const nav = performance.getEntriesByType('navigation')[0];
        return {
          domNodes: document.querySelectorAll('*').length,
          cssRules,
          scriptCount: scripts.length,
          styleCount: styles.length,
          domContentLoadedMs: nav ? Number(nav.domContentLoadedEventEnd.toFixed(2)) : 0,
          loadEventMs: nav ? Number(nav.loadEventEnd.toFixed(2)) : 0,
        };
      });
      startupSamples.push({
        interactiveMs,
        domContentLoadedMs: domStats.domContentLoadedMs,
        jsHeapUsedMb: Number(((metricMap.JSHeapUsedSize || 0) / 1048576).toFixed(2)),
        jsHeapTotalMb: Number(((metricMap.JSHeapTotalSize || 0) / 1048576).toFixed(2)),
        problems: problems.length,
      });
      staticMetrics = domStats;
      await page.close();
    }

    // 2. Interactive operations on one live page
    const { page, problems } = await openChat(browser, { width: 1100, height: 900, realTime: true });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const raf = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

    const msgs100 = historyFixture(100);
    const paged100 = { id: 'bench-paged', ...historyPage(msgs100) };
    const full100 = { id: 'bench-full', messages: msgs100 };

    // 2a. chatLoaded (paged 100 turns)
    const pagedSamples = [];
    for (let i = 0; i < 5; i++) {
      await send({ type: 'chatLoaded', chat: { id: 'empty', messages: [] } });
      await raf();
      const ms = await page.evaluate(async (chat) => {
        const t0 = performance.now();
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'chatLoaded', chat } }));
        await new Promise(r => requestAnimationFrame(r));
        return performance.now() - t0;
      }, paged100);
      pagedSamples.push(ms);
    }

    // 2b. chatLoaded (full 100 turns)
    const fullSamples = [];
    for (let i = 0; i < 3; i++) {
      await send({ type: 'chatLoaded', chat: { id: 'empty', messages: [] } });
      await raf();
      const ms = await page.evaluate(async (chat) => {
        const t0 = performance.now();
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'chatLoaded', chat } }));
        await new Promise(r => requestAnimationFrame(r));
        return performance.now() - t0;
      }, full100);
      fullSamples.push(ms);
    }

    // 2c. Live streaming (60 chunks on top of paged 100-turn chat)
    await send({ type: 'chatLoaded', chat: paged100, running: { agentId: 'codex', modelLabel: 'GPT 6.1 Sol Medium', startedAt: Date.now() } });
    await raf();
    const chunks = [
      'Analyzing the hot path in `extensions/chat/media/main.js` and `extensions/chat/extension.js`.\n\n',
      '### Findings\n\n',
      ...Array.from({ length: 28 }, (_, i) => `- Step **${i + 1}**: inspect [mod-${i}.js](file:///repo/extensions/chat/lib/mod-${i}.js) and check render cost.\n`),
      '\n```js\n',
      ...Array.from({ length: 20 }, (_, i) => `export function fastPath_${i}(items) { return items.filter(Boolean).length + ${i}; }\n`),
      '```\n\n',
      ...Array.from({ length: 9 }, (_, i) => `Paragraph ${i + 1}: summarizing benchmark timings and confirming frame stability across dark and light themes.\n\n`),
    ];
    const deltaTimes = await page.evaluate(async (parts) => {
      const times = [];
      for (const text of parts) {
        const t0 = performance.now();
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'delta', model: 'codex', text } }));
        await new Promise(r => requestAnimationFrame(r));
        times.push(performance.now() - t0);
      }
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'turn_complete', agent: 'codex' } }));
      await new Promise(r => requestAnimationFrame(r));
      return times;
    }, chunks);

    // 2d. Chat switching (chatLoading -> chatLoaded x 5)
    const switchSamples = [];
    for (let i = 0; i < 5; i++) {
      const target = { ...paged100, id: `switch-${i}` };
      const ms = await page.evaluate(async (chat) => {
        const t0 = performance.now();
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'chatLoading', queueCount: 0 } }));
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'chatLoaded', chat } }));
        await new Promise(r => requestAnimationFrame(r));
        return performance.now() - t0;
      }, target);
      switchSamples.push(ms);
    }

    // 2e. Find in chat
    const findMs = await page.evaluate(async () => {
      const t0 = performance.now();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));
      const inp = document.querySelector('#chatFindInput');
      if (inp) {
        inp.value = 'Latency';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const elapsed = performance.now() - t0;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return elapsed;
    });

    // 2f. Settings modal open (cold lazy-load + warm reopen) + tab switches
    const settingsTiming = await page.evaluate(async () => {
      const t0 = performance.now();
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'openSettings' } }));
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline) {
        const visibleTabs = [...document.querySelectorAll('.cs-tab, [role="tab"]')].filter(el => el.offsetParent !== null);
        if (visibleTabs.length > 0) break;
        await new Promise(r => requestAnimationFrame(r));
      }
      await new Promise(r => requestAnimationFrame(r));
      const openMs = performance.now() - t0;
      const tabs = [...document.querySelectorAll('.cs-tab, [role="tab"]')].filter(el => el.offsetParent !== null).slice(0, 6);
      const tabTimes = [];
      for (const tab of tabs) {
        const ts = performance.now();
        tab.click();
        await new Promise(r => requestAnimationFrame(r));
        tabTimes.push(performance.now() - ts);
      }
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise(r => requestAnimationFrame(r));
      // Warm reopen
      const tw0 = performance.now();
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'openSettings' } }));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const warmOpenMs = performance.now() - tw0;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise(r => requestAnimationFrame(r));
      return { openMs: Number(openMs.toFixed(2)), warmOpenMs: Number(warmOpenMs.toFixed(2)), tabTimes };
    });

    // 2g. Composer @ mention popup with 2000 workspace files
    const fakeFiles = Array.from({ length: 2000 }, (_, i) => `src/module-${Math.floor(i / 20)}/component-${i}.ts`);
    await send({ type: 'workspaceFiles', root: '/repo', files: fakeFiles });
    const mentionMs = await page.evaluate(async () => {
      const inp = document.querySelector('#promptInput');
      if (!inp) return null;
      const t0 = performance.now();
      inp.focus();
      inp.value = '@component-15';
      inp.selectionStart = inp.selectionEnd = inp.value.length;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => requestAnimationFrame(r));
      const ms = performance.now() - t0;
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return Number(ms.toFixed(2));
    });

    // 2h. Editor file icon theme push on 12-turn rendered transcript
    let iconApplyMs = null;
    const setiExt = locateSetiThemeDir();
    if (setiExt) {
      const editorIcons = require(path.join(root, 'extensions/chat/lib/editor-file-icons.ts'));
      const setiPkg = JSON.parse(fs.readFileSync(path.join(setiExt, 'package.json'), 'utf8'));
      const { payload } = editorIcons.loadIconThemePayload({ themeId: 'vs-seti', themeKind: 'dark', extensions: [{ extensionPath: setiExt, packageJSON: setiPkg }] });
      iconApplyMs = await page.evaluate(async (theme) => {
        const t0 = performance.now();
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'editorFileIconTheme', theme } }));
        await new Promise(r => requestAnimationFrame(r));
        return Number((performance.now() - t0).toFixed(2));
      }, payload);
    }

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const endMetrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
    await page.close();

    return {
      static: staticMetrics,
      startupInteractiveMs: median(startupSamples.map(s => s.interactiveMs)),
      startupDomContentLoadedMs: median(startupSamples.map(s => s.domContentLoadedMs)),
      startupJsHeapMb: median(startupSamples.map(s => s.jsHeapUsedMb)),
      afterSessionJsHeapMb: Number(((endMetrics.JSHeapUsedSize || 0) / 1048576).toFixed(2)),
      chatLoadedPaged100Ms: median(pagedSamples),
      chatLoadedFull100Ms: median(fullSamples),
      streamDeltaMedianMs: median(deltaTimes),
      streamDeltaP95Ms: p95(deltaTimes),
      streamDeltaMaxMs: Number(Math.max(...deltaTimes).toFixed(2)),
      chatSwitchMs: median(switchSamples),
      findInChatMs: Number(findMs.toFixed(2)),
      settingsOpenMs: settingsTiming.openMs,
      settingsWarmOpenMs: settingsTiming.warmOpenMs ?? null,
      settingsTabSwitchMs: settingsTiming.tabTimes?.length ? median(settingsTiming.tabTimes) : null,
      mention2000FilesMs: mentionMs,
      setiIconApplyMs: iconApplyMs,
      pageProblems: problems.length,
    };
  } finally {
    await browser.close();
  }
}

const report = {
  timestamp: new Date().toISOString(),
  commit: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  footprint: measureFootprint(),
  hostColdLoad: measureHostColdLoad(),
  hostOps: await measureHostOps(),
  webviewE2E: await measureWebviewE2E(),
};

// Collect every timing > 20ms for immediate visibility
const over20ms = [];
const scanTimings = (section, obj) => {
  for (const [k, v] of Object.entries(obj)) {
    if (k.endsWith('Ms') && typeof v === 'number' && v > 20) over20ms.push({ metric: `${section}.${k}`, ms: v });
  }
};
scanTimings('hostColdLoad', report.hostColdLoad);
scanTimings('hostOps', report.hostOps);
scanTimings('webviewE2E', report.webviewE2E);
over20ms.sort((a, b) => b.ms - a.ms);
report.over20ms = over20ms;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

console.log(`Saved benchmark report: ${outPath}`);
console.log('=== FOOTPRINT ===');
console.log(JSON.stringify(report.footprint, null, 2));
console.log('=== HOST COLD LOAD ===');
console.log(JSON.stringify(report.hostColdLoad, null, 2));
console.log('=== HOST OPS (ms) ===');
console.log(JSON.stringify(report.hostOps, null, 2));
console.log('=== WEBVIEW E2E (ms / MB) ===');
console.log(JSON.stringify(report.webviewE2E, null, 2));
console.log('=== OPERATIONS > 20ms ===');
console.log(JSON.stringify(report.over20ms, null, 2));

if (comparePath && fs.existsSync(comparePath)) {
  const base = JSON.parse(fs.readFileSync(comparePath, 'utf8'));
  console.log(`\n=== DELTA vs ${comparePath} ===`);
  const diffSection = (name, a, b) => {
    for (const k of Object.keys(b)) {
      if (typeof a?.[k] === 'number' && typeof b[k] === 'number' && a[k] > 0) {
        const pct = (((b[k] - a[k]) / a[k]) * 100).toFixed(1);
        console.log(`${(name + '.' + k).padEnd(38)} ${String(a[k]).padStart(8)} -> ${String(b[k]).padStart(8)}  (${pct > 0 ? '+' : ''}${pct}%)`);
      }
    }
  };
  diffSection('footprint.prodTotal', base.footprint?.prodTotal, report.footprint?.prodTotal);
  diffSection('hostColdLoad', base.hostColdLoad, report.hostColdLoad);
  diffSection('hostOps', base.hostOps, report.hostOps);
  diffSection('webviewE2E', base.webviewE2E, report.webviewE2E);
}
