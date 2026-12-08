// Playwright visual & interactive verification for ORCH-01:
// - 3-discipline parallel split (CAD Enclosure, PCB Layout, Firmware & DSP) with per-lane live preview thumbnails & test badge
// - Animated book-spline fork/converge manifold paths
// - 1-click Steer Lane popover + Pass Context -> Sibling Lane popover (Liquid Glass floating overlay)
// - AI Supervisor header pill + inline status note + conflict auto-resolve action
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

// Crisp synthetic SVG data URIs representing a 3D CAD enclosure render and a 2-layer radio PCB layout
const cadThumbSvg = `data:image/svg+xml;utf8,${encodeURIComponent(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1b2636"/><stop offset="100%" stop-color="#0f1722"/></linearGradient>
    <linearGradient id="body" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#d7dee8"/><stop offset="100%" stop-color="#8b9ab0"/></linearGradient>
  </defs>
  <rect width="240" height="120" fill="url(#bg)"/>
  <g transform="translate(36,16)">
    <polygon points="24,18 148,10 166,24 42,32" fill="#eef3f8" stroke="#64748b" stroke-width="1"/>
    <polygon points="24,18 42,32 42,84 24,70" fill="#94a3b8" stroke="#475569" stroke-width="1"/>
    <polygon points="42,32 166,24 166,76 42,84" fill="url(#body)" stroke="#475569" stroke-width="1"/>
    <circle cx="74" cy="56" r="14" fill="#1e293b" stroke="#38bdf8" stroke-width="1.5"/>
    <circle cx="74" cy="56" r="6" fill="#475569"/>
    <rect x="104" y="42" width="44" height="22" rx="3" fill="#0f172a" stroke="#38bdf8" stroke-width="1"/>
    <line x1="110" y1="53" x2="142" y2="53" stroke="#38bdf8" stroke-width="1.4" stroke-dasharray="3 2"/>
  </g>
</svg>`)}`;

const pcbThumbSvg = `data:image/svg+xml;utf8,${encodeURIComponent(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120">
  <rect width="240" height="120" fill="#0b1f18"/>
  <rect x="18" y="14" width="204" height="92" rx="8" fill="#114232" stroke="#34d399" stroke-width="1.6"/>
  <g stroke="#f59e0b" stroke-width="1.8" fill="none" opacity="0.9">
    <path d="M40 36 H82 L94 48 H134"/>
    <path d="M40 50 H76 L88 62 H134"/>
    <path d="M40 64 H70 L82 76 H148"/>
    <path d="M168 42 H198 V78 H174"/>
  </g>
  <rect x="134" y="34" width="34" height="34" rx="3" fill="#1f2937" stroke="#e2e8f0" stroke-width="1"/>
  <circle cx="30" cy="26" r="4" fill="#0b1f18" stroke="#fbbf24" stroke-width="1.8"/>
  <circle cx="210" cy="26" r="4" fill="#0b1f18" stroke="#fbbf24" stroke-width="1.8"/>
  <circle cx="30" cy="94" r="4" fill="#0b1f18" stroke="#fbbf24" stroke-width="1.8"/>
  <circle cx="210" cy="94" r="4" fill="#0b1f18" stroke="#fbbf24" stroke-width="1.8"/>
</svg>`)}`;

const sampleRun = {
  version: 1,
  runId: 'radio-orch-1',
  routineId: 'radio-build',
  title: 'Portable Radio · Multi-Discipline Build',
  parentChatId: 'chat-orch',
  status: 'running',
  stagingBranch: 'clanker/staging/radio-v2',
  currentStepIndex: 0,
  supervisor: {
    enabled: true,
    model: 'gemini:gemini-4-neon-high',
    intervalSec: 45,
    maxTicks: 12,
    tickCount: 2,
    status: 'watching',
    autoResolveConflicts: true,
    lastNote: 'Aligned M3 standoff pitch (42mm) between CAD enclosure and PCB outline.',
  },
  routine: {
    id: 'radio-build',
    title: 'Portable Radio · Multi-Discipline Build',
    defaults: { model: 'gemini:gemini-4-hydrogen-high', maxParallel: 3 },
    steps: [
      {
        id: 'build',
        kind: 'split',
        title: 'Parallel Hardware & Firmware',
        lanes: [
          { id: 'cad', title: 'CAD Enclosure', model: 'gemini:gemini-4-hydrogen-high', allow: ['cad/'] },
          { id: 'pcb', title: 'PCB Layout', model: 'claude:claude-haiku-4-5', allow: ['pcb/'] },
          { id: 'firmware', title: 'Firmware & DSP', model: 'codex:gpt-5-mini', allow: ['firmware/'] },
        ],
      },
      { id: 'integrate', kind: 'merge', title: 'Merge Disciplines' },
      { id: 'verify', kind: 'gate', title: 'DRC & Unit Tests', commands: ['npm test'] },
    ],
  },
  stepStates: {
    build: { id: 'build', kind: 'split', status: 'running' },
    integrate: { id: 'integrate', kind: 'merge', status: 'pending' },
    verify: { id: 'verify', kind: 'gate', status: 'pending', gateResults: [] },
  },
  lanes: {
    cad: {
      id: 'cad',
      stepId: 'build',
      title: 'CAD Enclosure',
      model: 'gemini:gemini-4-hydrogen-high',
      chatId: 'lane-cad',
      status: 'running',
      currentTool: 'clanker-preview render',
      changedFiles: ['cad/enclosure.step', 'cad/knob.scad'],
      worktree: { branch: 'clanker/radio/cad', path: '/repo/.worktrees/cad' },
      preview: { kind: 'cad', label: 'enclosure.step', imageUri: cadThumbSvg, status: 'updated' },
      handoffs: [{ fromLaneId: 'pcb', note: 'Board outline 94x58mm, M3 @ 42mm', at: '2026-12-08T13:20:00Z' }],
      steers: [],
    },
    pcb: {
      id: 'pcb',
      stepId: 'build',
      title: 'PCB Layout',
      model: 'claude:claude-haiku-4-5',
      chatId: 'lane-pcb',
      status: 'running',
      currentTool: 'edit_file',
      changedFiles: ['pcb/radio_main.kicad_pcb', 'pcb/gerbers/top.gtl'],
      worktree: { branch: 'clanker/radio/pcb', path: '/repo/.worktrees/pcb' },
      preview: { kind: 'pcb', label: 'radio_main.kicad_pcb', imageUri: pcbThumbSvg, status: 'updated' },
      handoffs: [],
      steers: [{ by: 'supervisor', note: 'Keep USB-C 2mm clear of boss', at: '2026-12-08T13:19:00Z' }],
    },
    firmware: {
      id: 'firmware',
      stepId: 'build',
      title: 'Firmware & DSP',
      model: 'codex:gpt-5-mini',
      chatId: 'lane-fw',
      status: 'done',
      changedFiles: ['firmware/src/tuner.rs', 'firmware/tests/dsp.rs'],
      worktree: { branch: 'clanker/radio/fw', path: '/repo/.worktrees/fw' },
      preview: { kind: 'test', label: 'Tests', status: 'pass', detail: '14 passed' },
      handoffs: [],
      steers: [],
    },
  },
};

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 820, height: 780, sidebar: false });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

    await send({
      type: 'chatLoaded',
      chat: {
        id: 'chat-orch',
        modelId: 'gemini:gemini-4-neon-high',
        messages: [{ id: 'u1', role: 'user', text: 'Build the portable radio across CAD, PCB, and firmware in parallel with live previews.' }],
      },
    });
    await send({ type: 'routineSnapshot', chatId: 'chat-orch', run: sampleRun });
    await page.waitForSelector('.routine-block .rtn-lane-preview', { timeout: 5000 });
    await page.waitForTimeout(250);

    // 1. Verify all 3 discipline previews, animated pulse paths, supervisor pill & note
    assert.equal(await page.locator('.rtn-lane-preview.has-thumb').count(), 2, `${theme}: 2 image thumbnails (CAD + PCB) rendered`);
    assert.equal(await page.locator('.rtn-lane-preview.is-strip.is-pass').count(), 1, `${theme}: 1 passing test preview strip rendered`);
    assert.ok((await page.locator('.rtn-manifold-pulse').count()) >= 2, `${theme}: animated fork/merge pulse paths rendered`);
    assert.equal(await page.locator('.rtn-sup-btn.is-watching').count(), 1, `${theme}: Supervisor watching pill visible`);
    assert.equal(await page.locator('.rtn-sup-note').count(), 1, `${theme}: Supervisor inline status note visible`);

    // Capture tight crop of the full 3-discipline routine card
    const cardBox = await page.locator('.routine-block').first().boundingBox();
    assert.ok(cardBox && cardBox.width > 300 && cardBox.height > 150);
    await page.screenshot({
      path: path.join(outDir, `orch-lanes-card-${theme}.png`),
      clip: {
        x: Math.max(0, cardBox.x - 10),
        y: Math.max(0, cardBox.y - 10),
        width: Math.min(820 - Math.max(0, cardBox.x - 10), cardBox.width + 20),
        height: Math.min(780 - Math.max(0, cardBox.y - 10), cardBox.height + 20),
      },
    });

    // 2. Test 1-click Steer Lane popover -> dispatches routineAction: steerLane
    const cadCol = page.locator('.rtn-lane-col[data-lane-id="cad"]');
    await cadCol.locator('.rtn-orch-btn:has-text("Steer")').click();
    await page.waitForSelector('.rtn-orch-popover:not([hidden])', { timeout: 3000 });
    await page.locator('.rtn-orch-input').fill('Widen speaker grill opening by 3mm');
    if (theme === 'dark') {
      const popBox = await page.locator('.rtn-orch-popover').boundingBox();
      await page.screenshot({
        path: path.join(outDir, 'orch-steer-popover-dark.png'),
        clip: {
          x: Math.max(0, Math.min(cardBox.x, popBox.x) - 10),
          y: Math.max(0, cardBox.y - 10),
          width: Math.min(820 - Math.max(0, Math.min(cardBox.x, popBox.x) - 10), Math.max(cardBox.width, popBox.width) + 24),
          height: Math.min(780 - Math.max(0, cardBox.y - 10), popBox.y + popBox.height - cardBox.y + 24),
        },
      });
    }
    await page.locator('.rtn-orch-popover button:has-text("Steer lane")').click();
    const steerMsg = await page.evaluate(() => window.sent.findLast((m) => m.type === 'routineAction' && m.action === 'steerLane'));
    assert.equal(steerMsg?.laneId, 'cad', `${theme}: steerLane targets cad`);
    assert.equal(steerMsg?.prompt, 'Widen speaker grill opening by 3mm', `${theme}: steerLane carries prompt`);

    // 3. Test 1-click Pass Context -> Sibling Lane popover -> dispatches routineAction: handoffLane
    const pcbCol = page.locator('.rtn-lane-col[data-lane-id="pcb"]');
    await pcbCol.locator('.rtn-orch-btn:has-text("Pass")').click();
    await page.waitForSelector('.rtn-orch-popover:not([hidden])', { timeout: 3000 });
    await page.locator('.rtn-orch-target[data-target-lane="firmware"]').click();
    await page.locator('.rtn-orch-note').fill('SPI CS moved to GPIO15');
    await page.locator('.rtn-orch-popover button:has-text("Pass context")').click();
    const handoffMsg = await page.evaluate(() => window.sent.findLast((m) => m.type === 'routineAction' && m.action === 'handoffLane'));
    assert.equal(handoffMsg?.fromLaneId, 'pcb', `${theme}: handoffLane source is pcb`);
    assert.equal(handoffMsg?.toLaneId, 'firmware', `${theme}: handoffLane target is firmware`);
    assert.equal(handoffMsg?.note, 'SPI CS moved to GPIO15', `${theme}: handoffLane carries note`);

    assert.deepEqual(problems, [], `${theme}: zero uncaught page/console errors`);
    await page.close();
  }
  console.log('orch-lanes-ui.mjs passed (dark + light, 3-discipline previews + animated splines + Steer & Pass popovers + Supervisor)');
} finally {
  await browser.close();
}
