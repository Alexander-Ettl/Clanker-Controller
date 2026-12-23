'use strict';

// ORCH-01: Live Multi-Discipline Orchestration, Per-Lane Previews & AI Supervisor Engine.
// - Detects CAD, PCB, Web, Video, and Test previews from worker lane tool events.
// - Builds structured cross-lane context handoffs and supervisor inspection prompts.
// - Runs a bounded supervisor tick loop so a frontier model (Neon / Opus / Sol) can watch
//   parallel worker lanes, intervene via `clanker-ctl lane steer|handoff`, and auto-resolve
//   merge conflicts cleanly.

const fs = require('node:fs');
const path = require('node:path');
const { TERMINAL_RUN_STATUSES } = require('./routine-reducer.ts');

const CAD_EXT_RE = /\.(?:stl|step|stp|igs|iges|3mf|obj|glb|gltf|fbx|usd[acz]?|tscn|unity|prefab|ply|off|blend|scad)$/i;
const PCB_EXT_RE = /\.(?:gbr|gtl|gbl|gts|gbs|gto|gbo|gko|drl|xln|pos|kicad_pcb|kicad_sch|dxf|dwg)$/i;
const VIDEO_EXT_RE = /\.(?:mp4|mov|webm|mkv|otio)$/i;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|svg)$/i;
const TEST_CMD_RE = /\b(?:npm\s+(?:run\s+)?test|node\s+--test|pytest|cargo\s+test|vitest|jest|go\s+test|ctest|pio\s+test)\b/i;

function firstMatchingPath(text, re) {
  const raw = String(text || '');
  const matches = raw.match(/(?:[A-Za-z]:)?[A-Za-z0-9_./\\-]+\.[A-Za-z0-9_]{2,10}/g) || [];
  for (const cand of matches) {
    if (re.test(cand)) return cand;
  }
  return '';
}

function resolveIfExists(rawPath, workspaceDir) {
  if (!rawPath) return '';
  if (path.isAbsolute(rawPath)) return fs.existsSync(rawPath) ? rawPath : '';
  if (workspaceDir) {
    const joined = path.resolve(workspaceDir, rawPath);
    if (fs.existsSync(joined)) return joined;
  }
  return '';
}

/**
 * Infers a live discipline preview descriptor (`cad` | `pcb` | `web` | `video` | `test`)
 * from a child lane's streaming tool event.
 */
function detectLanePreviewFromEvent(event, { workspaceDir = '', cadRenderPath = '' } = {}) {
  if (!event || typeof event !== 'object') return null;

  // 1. Live loopback preview (web dev server, Remotion Studio, live CAD viewer)
  if (event.livePreview?.url) {
    const k = event.livePreview.kind === 'cad' ? 'cad' : event.livePreview.kind === 'video-studio' ? 'video' : 'web';
    return {
      kind: k,
      label: event.livePreview.title || (k === 'cad' ? 'Live CAD' : k === 'video' ? 'Studio' : 'Web Preview'),
      url: event.livePreview.url,
      imagePath: cadRenderPath && fs.existsSync(cadRenderPath) ? cadRenderPath : null,
      status: 'live',
      detail: event.livePreview.displayUrl || event.livePreview.url,
    };
  }

  const command = String(event.command || '');
  const output = String(event.output || '');
  const title = String(event.title || event.name || '');
  const combined = `${title}\n${command}\n${output.slice(-2000)}`;

  // 2. Test command result (`tool_end`)
  if (event.type === 'tool_end' && TEST_CMD_RE.test(`${title} ${command}`)) {
    const failed = Boolean(event.error || event.isError || (Number.isFinite(event.exitCode) && event.exitCode !== 0));
    const passMatch = output.match(/(\d+)\s+pass(?:ed|ing)?/i) || output.match(/✔\s*(\d+)/);
    const failMatch = output.match(/(\d+)\s+fail(?:ed|ing)?/i);
    const summary = failed
      ? (failMatch ? `${failMatch[1]} failed` : 'Failed')
      : (passMatch ? `${passMatch[1]} passed` : 'Passing');
    return {
      kind: 'test',
      label: 'Tests',
      status: failed ? 'fail' : 'pass',
      detail: summary,
    };
  }

  // 3. Rendered image snapshot (e.g. clanker-preview render/sheet or KiCad/CAD export)
  const imgCandidate = firstMatchingPath(combined, IMAGE_EXT_RE);
  const resolvedImg = resolveIfExists(imgCandidate, workspaceDir) || (cadRenderPath && fs.existsSync(cadRenderPath) ? cadRenderPath : '');
  const pcbFile = firstMatchingPath(combined, PCB_EXT_RE);
  const cadFile = firstMatchingPath(combined, CAD_EXT_RE);
  const videoFile = firstMatchingPath(combined, VIDEO_EXT_RE);

  if (pcbFile) {
    return {
      kind: 'pcb',
      label: path.basename(pcbFile),
      path: resolveIfExists(pcbFile, workspaceDir) || pcbFile,
      imagePath: resolvedImg || null,
      status: 'updated',
      detail: resolvedImg ? path.basename(resolvedImg) : 'Board updated',
    };
  }
  if (cadFile) {
    return {
      kind: 'cad',
      label: path.basename(cadFile),
      path: resolveIfExists(cadFile, workspaceDir) || cadFile,
      imagePath: resolvedImg || null,
      status: 'updated',
      detail: resolvedImg ? path.basename(resolvedImg) : 'Model updated',
    };
  }
  if (videoFile) {
    return {
      kind: 'video',
      label: path.basename(videoFile),
      path: resolveIfExists(videoFile, workspaceDir) || videoFile,
      imagePath: resolvedImg || null,
      status: 'rendered',
      detail: path.basename(videoFile),
    };
  }
  if (resolvedImg && /preview|render|sheet|pcb|cad|board|enclosure|screenshot/i.test(combined)) {
    const kind = /pcb|gerber|board|schematic/i.test(combined) ? 'pcb'
      : /cad|stl|step|enclosure|3d|solid/i.test(combined) ? 'cad'
        : 'web';
    return {
      kind,
      label: path.basename(resolvedImg),
      path: resolvedImg,
      imagePath: resolvedImg,
      status: 'snapshot',
      detail: path.basename(resolvedImg),
    };
  }
  return null;
}

/** Formats a concise cross-lane context transfer injected into a target worker lane. */
function buildLaneHandoffPrompt({
  fromLane,
  toLane,
  note = '',
  summary = '',
  changedFiles = [],
  preview = null,
}: Record<string, any> = {}) {
  const fromLabel = fromLane?.title || fromLane?.id || 'sibling lane';
  const toLabel = toLane?.title || toLane?.id || 'this lane';
  const lines = [
    `[Cross-Lane Context Handoff from "${fromLabel}" (${fromLane?.id || 'source'}) → "${toLabel}"]`,
  ];
  if (note) lines.push(`Instruction: ${String(note).trim()}`);
  if (fromLane?.worktree?.branch) lines.push(`Source branch: ${fromLane.worktree.branch}`);
  if (Array.isArray(changedFiles) && changedFiles.length) {
    lines.push(`Changed files (${changedFiles.length}): ${changedFiles.slice(0, 12).join(', ')}`);
  }
  if (preview) {
    const bits = [preview.kind?.toUpperCase(), preview.label, preview.status, preview.path || preview.url].filter(Boolean);
    if (bits.length) lines.push(`Latest preview: ${bits.join(' · ')}`);
    if (preview.imagePath) lines.push(`Snapshot image: ${preview.imagePath}`);
  }
  if (summary) lines.push(`Latest summary from ${fromLabel}:\n${String(summary).trim().slice(0, 1200)}`);
  lines.push('Incorporate any relevant interface dimensions, pinouts, contracts, or constraints into your current worktree.');
  return lines.join('\n\n');
}

/** Builds a bounded supervisor review prompt for the frontier supervisor model. */
function buildSupervisorPrompt({ run, inspections = [], conflict = null }: Record<string, any> = {}) {
  const lines = [
    `[AI Supervisor Tick #${(run?.supervisor?.tickCount || 0) + 1} for Routine "${run?.title || run?.runId}"]`,
    `Status: ${run?.status || 'running'} · Run ID: ${run?.runId || ''}`,
  ];
  if (conflict) {
    lines.push(
      `ACTIVE MERGE CONFLICT on lane "${conflict.laneId}" (${conflict.branch || 'branch'}):`,
      conflict.files?.length ? `Conflicted files: ${conflict.files.join(', ')}` : (conflict.message || 'Unresolved conflict.'),
      'Inspect the staging worktree, resolve the merge conflict cleanly preserving all lanes\' intent, and report what was fixed.',
    );
  }
  lines.push('Current worker lanes:');
  for (const item of inspections) {
    const parts = [
      `- **${item.id}** (${item.title || item.id}) · status=${item.status} · model=${item.model || 'auto'}`,
      item.currentTool ? `tool=${item.currentTool}` : '',
      item.changedFiles?.length ? `files=[${item.changedFiles.slice(0, 6).join(', ')}]` : '',
      item.preview ? `preview=${item.preview.kind}:${item.preview.label || item.preview.status || ''}` : '',
      item.snapshotPath ? `snapshot=${item.snapshotPath}` : '',
    ].filter(Boolean);
    lines.push(parts.join(' | '));
    if (item.lastExcerpt) lines.push(`  latest: ${item.lastExcerpt.slice(0, 260).replace(/\s+/g, ' ')}`);
  }
  lines.push(
    '',
    'Your role as AI Supervisor:',
    '1. Check for cross-discipline mismatches (e.g. CAD mounting dimensions vs PCB outline, firmware pinout vs schematic, API contract drift, failing tests, or stuck loops).',
    '2. If a lane needs a course correction, run: `clanker-ctl lane steer <laneId> --run ' + (run?.runId || '') + ' --prompt "<concise fix>"`',
    '3. If one lane needs context from another, run: `clanker-ctl lane handoff --run ' + (run?.runId || '') + ' --from <src> --to <dst> --note "<key constraint>"`',
    '4. If everything looks aligned and progressing cleanly, reply with a 1-sentence "All lanes aligned" status note without interrupting workers.',
  );
  return lines.join('\n');
}

class LaneSupervisor {
  routines: any;
  adapter: any;
  now: any;
  timers: Map<any, any>;
  inFlight: Set<any>;

  /**
   * @param {object} opts
   * @param {object} opts.routines - RoutineRunner instance
   * @param {object} opts.adapter - `{ inspectLanes, runSupervisorTurn, resolveConflictTurn? }`
   * @param {() => number} [opts.now]
   */
  constructor({ routines, adapter, now = () => Date.now() }: Record<string, any> = {}) {
    if (!routines) throw new Error('LaneSupervisor requires routines.');
    if (!adapter || typeof adapter.inspectLanes !== 'function' || typeof adapter.runSupervisorTurn !== 'function') {
      throw new Error('LaneSupervisor requires adapter.inspectLanes and adapter.runSupervisorTurn.');
    }
    this.routines = routines;
    this.adapter = adapter;
    this.now = now;
    this.timers = new Map(); // runId -> timer
    this.inFlight = new Set(); // runId
  }

  start(runId, { model = 'gemini:gemini-4-neon-high', intervalSec = 45, maxTicks = 12, autoResolveConflicts = true, immediate = false } = {}) {
    const run = this.routines.get(runId);
    if (!run) throw new Error(`Unknown routine run "${runId}".`);
    if (TERMINAL_RUN_STATUSES.has(run.status)) throw new Error(`Routine "${runId}" has already finished (${run.status}).`);
    this.stopTimer(runId);
    const clampedSec = Math.max(10, Math.min(600, Math.round(Number(intervalSec) || 45)));
    const clampedMax = Math.max(1, Math.min(60, Math.round(Number(maxTicks) || 12)));
    this.routines.updateSupervisor(runId, {
      enabled: true,
      model: model || run.supervisor?.model || 'gemini:gemini-4-neon-high',
      intervalSec: clampedSec,
      maxTicks: clampedMax,
      autoResolveConflicts: Boolean(autoResolveConflicts),
      status: 'watching',
    });
    const timer = setInterval(() => {
      void this.tick(runId).catch(() => {});
    }, clampedSec * 1000);
    timer.unref?.();
    this.timers.set(runId, timer);
    if (immediate) void this.tick(runId).catch(() => {});
    return this.routines.get(runId)?.supervisor;
  }

  stopTimer(runId) {
    const t = this.timers.get(runId);
    if (t) {
      clearInterval(t);
      this.timers.delete(runId);
    }
  }

  stop(runId, reason = 'Stopped') {
    this.stopTimer(runId);
    const run = this.routines.get(runId);
    if (run) {
      this.routines.updateSupervisor(runId, { enabled: false, status: 'stopped', lastNote: reason });
    }
    return this.routines.get(runId)?.supervisor || null;
  }

  status(runId) {
    const run = this.routines.get(runId);
    if (!run) return null;
    return {
      ...(run.supervisor || {}),
      runningTimer: this.timers.has(runId),
      tickInFlight: this.inFlight.has(runId),
    };
  }

  async tick(runId, { force = false } = {}) {
    const run = this.routines.get(runId);
    if (!run) throw new Error(`Unknown routine run "${runId}".`);
    if (TERMINAL_RUN_STATUSES.has(run.status)) {
      this.stopTimer(runId);
      if (run.supervisor?.enabled) {
        this.routines.updateSupervisor(runId, { enabled: false, status: 'done' });
      }
      return { ok: true, skipped: true, reason: `Run is ${run.status}.` };
    }
    if (!force && run.status === 'paused') {
      return { ok: true, skipped: true, reason: 'Run is paused.' };
    }
    const sup = run.supervisor || {};
    if (!force && sup.tickCount >= (sup.maxTicks || 12)) {
      this.stop(runId, `Reached max supervisor ticks (${sup.maxTicks || 12}).`);
      return { ok: true, skipped: true, reason: 'Max supervisor ticks reached.' };
    }
    if (this.inFlight.has(runId)) {
      return { ok: true, skipped: true, reason: 'Supervisor tick already in progress.' };
    }

    this.inFlight.add(runId);
    try {
      // Auto-resolve merge conflicts when in waiting_conflict and enabled
      if (run.status === 'waiting_conflict' && run.conflict && sup.autoResolveConflicts !== false && typeof this.adapter.resolveConflictTurn === 'function') {
        this.routines.updateSupervisor(runId, { status: 'resolving_conflict' });
        const res = await this.adapter.resolveConflictTurn({ run, conflict: run.conflict, modelId: sup.model || 'gemini:gemini-4-neon-high' });
        const nextCount = (this.routines.get(runId)?.supervisor?.tickCount || 0) + 1;
        this.routines.updateSupervisor(runId, {
          tickCount: nextCount,
          lastTickAt: new Date(this.now()).toISOString(),
          status: res?.resolved ? 'watching' : 'conflict_needs_user',
          lastNote: res?.summary || (res?.resolved ? 'Resolved merge conflict automatically.' : 'Conflict needs manual review.'),
        });
        if (res?.resolved) {
          this.routines.conflictResolved(runId);
        }
        return { ok: Boolean(res?.ok !== false), resolvedConflict: Boolean(res?.resolved), summary: res?.summary || '' };
      }

      this.routines.updateSupervisor(runId, { status: 'inspecting' });
      const inspections = await this.adapter.inspectLanes(run, { withSnapshots: true });
      const attachments = inspections.map((i) => i.snapshotPath).filter((p) => typeof p === 'string' && p && fs.existsSync(p));
      const prompt = buildSupervisorPrompt({ run, inspections, conflict: run.conflict || null });
      const res = await this.adapter.runSupervisorTurn({
        run,
        modelId: sup.model || 'gemini:gemini-4-neon-high',
        prompt,
        attachments,
        inspections,
      });
      const current = this.routines.get(runId);
      const nextCount = (current?.supervisor?.tickCount || 0) + 1;
      const stillActive = current && !TERMINAL_RUN_STATUSES.has(current.status);
      this.routines.updateSupervisor(runId, {
        tickCount: nextCount,
        lastTickAt: new Date(this.now()).toISOString(),
        status: stillActive && current.supervisor?.enabled ? 'watching' : 'idle',
        lastNote: String(res?.summary || 'Supervisor inspection complete.').trim().slice(0, 200),
      });
      return { ok: Boolean(res?.ok !== false), tickCount: nextCount, summary: res?.summary || '', snapshots: attachments.length };
    } catch (error) {
      this.routines.updateSupervisor(runId, {
        status: 'error',
        lastNote: String(error?.message || error).slice(0, 200),
      });
      return { ok: false, error: String(error?.message || error) };
    } finally {
      this.inFlight.delete(runId);
    }
  }

  dispose() {
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
    this.inFlight.clear();
  }
}

module.exports = {
  detectLanePreviewFromEvent,
  buildLaneHandoffPrompt,
  buildSupervisorPrompt,
  LaneSupervisor,
};
