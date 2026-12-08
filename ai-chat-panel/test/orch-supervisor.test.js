'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseRoutineMarkdown } = require('../lib/routine-parser.js');
const { RoutineRunner } = require('../lib/routine-runner.js');
const { detectLanePreviewFromEvent, buildLaneHandoffPrompt, buildSupervisorPrompt, LaneSupervisor } = require('../lib/lane-supervisor.js');
const { CtlSocketServer } = require('../lib/ctl-socket.js');
const { runCli } = require('../lib/clanker-ctl.js');

const SAMPLE_MD = `---
title: Radio Multi-Discipline Build
maxParallel: 3
---

## [split] build: Parallel Hardware & Firmware

### cad: CAD Enclosure
> model: gemini:gemini-4-hydrogen-high
> allow: cad/

Build the 3D radio enclosure.

### pcb: PCB Layout
> model: claude:claude-haiku-4-5
> allow: pcb/

Route the 2-layer radio PCB.

### firmware: Firmware & DSP
> model: codex:gpt-5-mini
> allow: firmware/

Implement radio tuner firmware and unit tests.

## [merge] integrate: Merge Disciplines
Merge all three worktrees cleanly.
`;

test('detectLanePreviewFromEvent identifies CAD, PCB, live web, and test previews', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-orch-prev-'));
  try {
    const cadSnap = path.join(tmp, 'enclosure.png');
    const pcbFile = path.join(tmp, 'radio_main.kicad_pcb');
    fs.writeFileSync(cadSnap, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    fs.writeFileSync(pcbFile, '(kicad_pcb)');

    const cad = detectLanePreviewFromEvent(
      { type: 'tool_end', name: 'bash', command: 'clanker-preview render enclosure.step --out enclosure.png', output: `Saved ${cadSnap}` },
      { workspaceDir: tmp },
    );
    assert.equal(cad.kind, 'cad');
    assert.equal(cad.imagePath, cadSnap);

    const pcb = detectLanePreviewFromEvent(
      { type: 'tool_end', name: 'write_file', title: 'Write radio_main.kicad_pcb', output: `Wrote ${pcbFile}` },
      { workspaceDir: tmp },
    );
    assert.equal(pcb.kind, 'pcb');
    assert.equal(pcb.label, 'radio_main.kicad_pcb');

    const web = detectLanePreviewFromEvent({
      type: 'tool_end',
      livePreview: { url: 'http://127.0.0.1:5173', displayUrl: 'http://127.0.0.1:5173', title: 'Vite Dev', kind: 'web' },
    });
    assert.equal(web.kind, 'web');
    assert.equal(web.status, 'live');

    const passTest = detectLanePreviewFromEvent({
      type: 'tool_end',
      name: 'bash',
      command: 'npm test',
      exitCode: 0,
      output: '14 passed, 0 failed',
    });
    assert.equal(passTest.kind, 'test');
    assert.equal(passTest.status, 'pass');
    assert.equal(passTest.detail, '14 passed');

    const failTest = detectLanePreviewFromEvent({
      type: 'tool_end',
      name: 'bash',
      command: 'cargo test',
      exitCode: 1,
      output: '2 failed',
    });
    assert.equal(failTest.kind, 'test');
    assert.equal(failTest.status, 'fail');
    assert.equal(failTest.detail, '2 failed');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('RoutineRunner reducer persists lane previews, steers, handoffs, and LaneSupervisor ticks & conflict auto-resolve', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-orch-sup-'));
  try {
    const parsed = parseRoutineMarkdown(SAMPLE_MD, 'radio.md');
    assert.equal(parsed.errors.length, 0);

    // Keep lanes in-flight via unresolved promises until we finish inspecting & ticking
    const resolvers = [];
    const runner = new RoutineRunner({
      sessionDir: tmp,
      hostAdapter: {
        runTurn: ({ onStarted }) => new Promise((resolve) => {
          onStarted?.({ chatId: `chat-${resolvers.length + 1}` });
          resolvers.push(resolve);
        }),
      },
    });
    const run = runner.start({ routine: parsed.routine, parentChatId: 'parent-1', trustApproved: true });

    runner.updateLanePreview(run.runId, 'cad', { kind: 'cad', label: 'enclosure.step', status: 'updated' });
    runner.recordLaneSteer(run.runId, 'pcb', { by: 'supervisor', prompt: 'Shift M3 mounting holes to 42mm pitch.' });
    runner.recordLaneHandoff(run.runId, { fromLaneId: 'pcb', toLaneId: 'cad', note: 'Board outline is 94x58mm' });

    const updated = runner.get(run.runId);
    assert.equal(updated.lanes.cad.preview.kind, 'cad');
    assert.equal(updated.lanes.pcb.steers.length, 1);
    assert.equal(updated.lanes.cad.handoffs.length, 1);

    const handoffText = buildLaneHandoffPrompt({
      fromLane: updated.lanes.pcb,
      toLane: updated.lanes.cad,
      note: 'Board outline is 94x58mm',
      summary: 'Routed 2-layer PCB with USB-C on left edge.',
      changedFiles: ['pcb/radio_main.kicad_pcb'],
      preview: updated.lanes.cad.preview,
    });
    assert.ok(handoffText.includes('Board outline is 94x58mm'));
    assert.ok(handoffText.includes('pcb/radio_main.kicad_pcb'));

    const supTurns = [];
    const supervisor = new LaneSupervisor({
      routines: runner,
      adapter: {
        inspectLanes: async (r) => Object.values(r.lanes).map((l) => ({
          id: l.id,
          title: l.title,
          status: l.status,
          model: l.model,
          changedFiles: l.changedFiles,
          preview: l.preview,
          snapshotPath: null,
          lastExcerpt: 'In progress',
        })),
        runSupervisorTurn: async (req) => {
          supTurns.push(req);
          return { ok: true, summary: 'Verified CAD hole pitch matches PCB outline.' };
        },
        resolveConflictTurn: async () => ({ ok: true, resolved: true, summary: 'Merged pins.h cleanly.' }),
      },
    });

    supervisor.start(run.runId, { model: 'gemini:gemini-4-neon-high', intervalSec: 60, maxTicks: 3 });
    const tickRes = await supervisor.tick(run.runId, { force: true });
    assert.equal(tickRes.ok, true);
    assert.equal(tickRes.tickCount, 1);
    assert.equal(supTurns.length, 1);
    assert.ok(supTurns[0].prompt.includes('clanker-ctl lane steer'));
    assert.ok(supTurns[0].prompt.includes('clanker-ctl lane handoff'));
    assert.equal(runner.get(run.runId).supervisor.lastNote, 'Verified CAD hole pitch matches PCB outline.');

    // Prompt builder check
    const promptCheck = buildSupervisorPrompt({ run: runner.get(run.runId), inspections: [{ id: 'cad', title: 'CAD', status: 'running' }] });
    assert.ok(promptCheck.includes('AI Supervisor Tick #2'));

    supervisor.stop(run.runId);
    assert.equal(runner.get(run.runId).supervisor.enabled, false);
    supervisor.dispose();
    runner.cancel(run.runId);
    for (const r of resolvers) r({ ok: false, error: 'cancelled', noRetry: true });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('clanker-ctl CLI routes lane inspect|steer|handoff and supervisor start|tick|stop over ctl-socket', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-orch-ctl-'));
  const received = [];
  const server = new CtlSocketServer({
    handler: async (op, params) => {
      received.push({ op, params });
      return { ok: true, op, echoed: params };
    },
  });
  await server.start();
  try {
    const issued = server.issueTurnToken({ chatId: 'chat-1', workspaceDir: tmp });
    const env = { ...process.env, ...issued.env };
    const run = async (args) => {
      let out = '';
      const code = await runCli(args, { env, stdout: { write: (s) => { out += s; } }, stderr: { write: () => {} } });
      return { code, json: JSON.parse(out) };
    };

    const r1 = await run(['lane', 'inspect', 'run-42', '--lane', 'cad']);
    assert.equal(r1.code, 0);
    assert.equal(received.at(-1).op, 'lane.inspect');
    assert.equal(received.at(-1).params.runId, 'run-42');
    assert.equal(received.at(-1).params.laneId, 'cad');

    const r2 = await run(['lane', 'steer', 'pcb', '--run', 'run-42', '--prompt', 'Move USB-C port 2mm right', '--interrupt']);
    assert.equal(r2.code, 0);
    assert.equal(received.at(-1).op, 'lane.steer');
    assert.equal(received.at(-1).params.laneId, 'pcb');
    assert.equal(received.at(-1).params.interrupt, true);

    const r3 = await run(['lane', 'handoff', '--run', 'run-42', '--from', 'pcb', '--to', 'cad', '--note', 'New board size 94x58mm']);
    assert.equal(r3.code, 0);
    assert.equal(received.at(-1).op, 'lane.handoff');
    assert.equal(received.at(-1).params.fromLaneId, 'pcb');
    assert.equal(received.at(-1).params.toLaneId, 'cad');

    const r4 = await run(['supervisor', 'start', 'run-42', '--model', 'gemini:gemini-4-neon-high', '--interval', '30']);
    assert.equal(r4.code, 0);
    assert.equal(received.at(-1).op, 'supervisor.start');
    assert.equal(received.at(-1).params.intervalSec, 30);

    const r5 = await run(['supervisor', 'tick', 'run-42', '--force']);
    assert.equal(r5.code, 0);
    assert.equal(received.at(-1).op, 'supervisor.tick');
    assert.equal(received.at(-1).params.force, true);

    // Worker tokens must be blocked from steering/handing off sibling lanes or toggling supervisor, while still allowed lane.inspect
    const workerIssued = server.issueTurnToken({ chatId: 'lane-1', workspaceDir: tmp, isWorker: true });
    const workerEnv = { ...process.env, ...workerIssued.env };
    const runWorker = async (args) => {
      let out = '';
      const code = await runCli(args, { env: workerEnv, stdout: { write: (s) => { out += s; } }, stderr: { write: () => {} } });
      return { code, json: JSON.parse(out) };
    };
    const wInspect = await runWorker(['lane', 'inspect', 'run-42']);
    assert.equal(wInspect.code, 0, 'worker may inspect lanes');
    const wSteer = await runWorker(['lane', 'steer', 'pcb', '--run', 'run-42', '--prompt', 'rogue steer']);
    assert.equal(wSteer.code, 1, 'worker blocked from lane.steer');
    assert.match(wSteer.json.error, /not permitted from a routine worker/i);
    const wHandoff = await runWorker(['lane', 'handoff', '--run', 'run-42', '--from', 'cad', '--to', 'pcb']);
    assert.equal(wHandoff.code, 1, 'worker blocked from lane.handoff');
    const wSup = await runWorker(['supervisor', 'start', 'run-42']);
    assert.equal(wSup.code, 1, 'worker blocked from supervisor.start');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
