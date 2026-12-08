'use strict';

// Unified consolidation bridge for legacy Investigation Loops (LOOP-01..05) -> Routine Engine.
// Compiles legacy loop/investigation configs into canonical Routine IR v1 specs runnable by
// RoutineRunner & SchedulerQueue, projects RoutineRunner run state back to the legacy Loop
// summary shape, evaluates live quota + token/USD budget gates, and exports round-trip
// .routine.md files compatible with parseRoutineMarkdown().

const { DEFAULTS: ROUTINE_DEFAULTS, sha256, slugId } = require('./routine-parser.js');

const OVERNIGHT_DEFAULTS = Object.freeze({
  everyMinutes: 10,
  maxRuns: 12,
  maxWallMinutes: 150,
  reservePercent: 25,
  editorReservePercent: 15,
  maxRetries: 2,
});

const KNOWN_DISCIPLINE_PROMPTS = Object.freeze({
  bugs: 'Inspect for behavioral bugs, edge cases, invalid state transitions, and unhandled null/empty inputs.',
  async: 'Inspect for concurrency races, missing awaits, leaked listeners/timers, and broken cancellation paths.',
  security: 'Inspect for concrete security vulnerabilities (injection, path traversal, auth bypass, secret exposure, unsafe HTML/webview handling).',
  errors: 'Inspect for swallowed errors, non-atomic persistence, missing crash recovery, and unsafe parsing.',
  regression: 'Inspect recent changes for broken callers, signature mismatches, and incomplete refactors.',
  tests: 'Inspect failing checks, weak tests, and high-risk uncovered branches.',
  contracts: 'Inspect contract mismatches across exports, schemas, CLI flags, and documentation.',
  ui: 'Inspect interface layout, accessibility, focus handling, overflow, and state resets.',
  performance: 'Inspect hot paths for quadratic loops, sync I/O, unbounded caches, and redundant work.',
  simplify: 'Identify dead code, duplication, and needless complexity without changing behavior.',
  compliance: 'Identify technical indicators of EU/GDPR/TDDDG/accessibility compliance risks (report only, no auto-fix).',
});

const ROUTINE_TO_LOOP_STATUS = Object.freeze({
  pending: 'pending',
  running: 'running',
  done: 'completed',
  failed: 'failed',
  cancelled: 'cancelled',
  capped: 'capped',
  paused: 'paused',
  waiting_conflict: 'paused',
  awaiting_gate_trust: 'paused',
  waiting_quota: 'waiting_quota',
});

const KNOWN_QUOTA_KEYS = [
  'gemini',
  'claude',
  'codex',
  'opus',
  'copilot',
  'antigravityClaudeGpt',
  'antigravityArgon',
];

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function finiteOrNull(val) {
  if (val === undefined || val === null || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function normalizeWorktreeMode(cfg) {
  if (!cfg || typeof cfg !== 'object') return 'isolated';
  if (cfg.worktree === false || cfg.worktree === 'shared') return 'shared';
  if (cfg.worktree && typeof cfg.worktree === 'object') {
    if (cfg.worktree.isolated === false || cfg.worktree.mode === 'shared') return 'shared';
    if (cfg.worktree.isolated === true || cfg.worktree.mode === 'isolated') return 'isolated';
  }
  if (cfg.worktreeMode === 'shared') return 'shared';
  if (cfg.worktreeMode === 'isolated') return 'isolated';
  return 'isolated';
}

function normalizeVerifyCommands(cfg) {
  const out = [];
  const push = (val) => {
    if (Array.isArray(val)) {
      for (const item of val) push(item);
    } else if (typeof val === 'string' && val.trim()) {
      out.push(val.trim());
    }
  };
  push(cfg?.verifyCommand);
  push(cfg?.verifyCommands);
  push(cfg?.gateCommands);
  return out;
}

function normalizeAreas(cfg) {
  const raw = cfg?.areas ?? cfg?.disciplines ?? cfg?.aspects ?? cfg?.lenses ?? null;
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const used = new Set();
  const areas = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (!trimmed) continue;
      let id = slugId(trimmed, `area-${i + 1}`);
      if (used.has(id)) id = `${id}-${i + 1}`;
      used.add(id);
      areas.push({
        id,
        title: trimmed,
        prompt: KNOWN_DISCIPLINE_PROMPTS[id] || `Investigate the "${trimmed}" area thoroughly and cite concrete file paths and line numbers.`,
        model: null,
        allow: [],
        deny: [],
        worktree: null,
      });
    } else if (item && typeof item === 'object') {
      const rawId = item.id || item.name || item.title || item.label || `area-${i + 1}`;
      let id = slugId(rawId, `area-${i + 1}`);
      if (used.has(id)) id = `${id}-${i + 1}`;
      used.add(id);
      const title = String(item.title || item.label || item.name || id).trim();
      const prompt = String(item.prompt || item.task || KNOWN_DISCIPLINE_PROMPTS[id] || `Investigate the "${title}" area thoroughly and cite concrete file paths and line numbers.`).trim();
      areas.push({
        id,
        title,
        prompt,
        model: item.model ? String(item.model).trim() : null,
        allow: Array.isArray(item.allow) ? item.allow.filter(Boolean).map(String) : [],
        deny: Array.isArray(item.deny) ? item.deny.filter(Boolean).map(String) : [],
        worktree: item.worktree === 'shared' || item.worktree === 'isolated' ? item.worktree : null,
      });
    }
  }
  return areas;
}

function normalizeRoles(cfg) {
  const src = {
    ...(cfg?.models && typeof cfg.models === 'object' ? cfg.models : {}),
    ...(cfg?.roles && typeof cfg.roles === 'object' ? cfg.roles : {}),
  };
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (typeof v === 'string' && v.trim() && v.trim() !== 'auto') out[k] = v.trim();
  }
  return out;
}

function normalizeBudget(cfg, overnight) {
  const b = cfg?.budget && typeof cfg.budget === 'object' ? cfg.budget : {};
  const lim = cfg?.limits && typeof cfg.limits === 'object' ? cfg.limits : {};

  const maxTokens = finiteOrNull(
    b.maxTokens ?? b.tokenCap ?? cfg?.tokenCap ?? cfg?.maxTokens ?? lim.maxTokensPerRun
  );
  const maxUsd = finiteOrNull(b.maxUsd ?? b.usdCap ?? cfg?.maxUsd ?? cfg?.usdCap);
  const reserveRaw = finiteOrNull(
    b.reservePercent ?? b.quotaReservePct ?? cfg?.quotaReservePct ?? cfg?.reservePercent ?? lim.reservePercent
  );
  const editorReserveRaw = finiteOrNull(
    b.editorReservePercent ?? cfg?.editorReservePercent ?? lim.editorReservePercent
  );
  const hourlyTokens = finiteOrNull(b.hourlyTokens ?? cfg?.hourlyTokens ?? lim.hourlyTokens);

  const reservePercent = reserveRaw !== null
    ? Math.min(95, Math.max(0, reserveRaw))
    : (overnight ? OVERNIGHT_DEFAULTS.reservePercent : null);
  const editorReservePercent = editorReserveRaw !== null
    ? Math.min(95, Math.max(0, editorReserveRaw))
    : (overnight ? OVERNIGHT_DEFAULTS.editorReservePercent : null);

  if (
    maxTokens === null &&
    maxUsd === null &&
    reservePercent === null &&
    editorReservePercent === null &&
    hourlyTokens === null
  ) {
    return null;
  }

  return {
    maxTokens: maxTokens !== null ? Math.max(0, Math.round(maxTokens)) : null,
    maxUsd: maxUsd !== null ? Math.max(0, maxUsd) : null,
    reservePercent,
    editorReservePercent,
    hourlyTokens: hourlyTokens !== null ? Math.max(0, Math.round(hourlyTokens)) : null,
  };
}

function normalizeSchedule(cfg, overnight, opts = {}) {
  const sched = cfg?.schedule && typeof cfg.schedule === 'object' ? cfg.schedule : null;
  const lim = cfg?.limits && typeof cfg.limits === 'object' ? cfg.limits : {};

  const rawEvery = finiteOrNull(
    sched?.everyMinutes ?? cfg?.everyMinutes ?? cfg?.intervalMinutes ?? lim.intervalMinutes
  );
  const hasSchedule = Boolean(overnight || (rawEvery !== null && rawEvery > 0) || sched);
  if (!hasSchedule) return null;

  const everyMinutes = clampInt(
    rawEvery !== null && rawEvery > 0 ? rawEvery : OVERNIGHT_DEFAULTS.everyMinutes,
    1,
    1440,
    OVERNIGHT_DEFAULTS.everyMinutes
  );
  const maxRuns = clampInt(
    sched?.maxRuns ?? cfg?.maxCycles ?? cfg?.maxRuns ?? lim.maxRuns ?? (overnight ? OVERNIGHT_DEFAULTS.maxRuns : 24),
    1,
    500,
    overnight ? OVERNIGHT_DEFAULTS.maxRuns : 24
  );

  let expiresAt = sched?.expiresAt || cfg?.expiresAt || null;
  if (typeof expiresAt === 'number' && Number.isFinite(expiresAt)) {
    expiresAt = new Date(expiresAt).toISOString();
  } else if (!expiresAt && finiteOrNull(cfg?.forMinutes) !== null && Number(cfg.forMinutes) > 0) {
    const baseNow = Number.isFinite(opts.now) ? opts.now : Date.now();
    expiresAt = new Date(baseNow + Number(cfg.forMinutes) * 60_000).toISOString();
  }

  return {
    everyMinutes,
    maxRuns,
    expiresAt: expiresAt ? String(expiresAt) : null,
  };
}

function buildScoutPrompt({ topic, area, customPrompt }) {
  const lines = [];
  if (customPrompt) {
    lines.push(customPrompt);
  } else {
    lines.push(`Investigate: ${topic}.`);
  }
  if (area) {
    lines.push(`Focus area: ${area.title}.`);
    if (area.prompt) lines.push(area.prompt);
  }
  lines.push('Report concrete, evidence-backed findings with file paths, line numbers, observed vs. expected behavior, and minimal fix guidance.');
  return lines.join('\n');
}

function buildFixPrompt({ topic, areas, verifyCommands }) {
  const scopeNote = areas.length ? ` across ${areas.map((a) => a.title).join(', ')}` : '';
  const verifyNote = verifyCommands.length
    ? ` Ensure the verification commands pass: ${verifyCommands.join(' && ')}.`
    : '';
  return [
    `Apply minimal, targeted fixes for confirmed findings from the investigation of "${topic}"${scopeNote}.`,
    'Preserve existing behavior and interfaces, avoid unrelated refactors, and add or update regression tests where practical.',
    verifyNote.trim(),
  ].filter(Boolean).join('\n');
}

/**
 * Compiles any legacy Investigation Loop configuration (LOOP-01..05) into a canonical
 * Routine IR v1 spec directly consumable by RoutineRunner and SchedulerQueue.
 *
 * @param {object} loopConfig
 * @param {object} [opts]
 * @returns {object} Canonical compiled Routine spec
 */
function investigationToRoutine(loopConfig, opts = {}) {
  const cfg = loopConfig && typeof loopConfig === 'object' ? loopConfig : {};
  const recipe = String(cfg.recipe || (cfg.fixLoop ? 'fixloop' : 'diagnose')).trim() || 'diagnose';
  const overnight = Boolean(cfg.overnight || cfg.preset === 'overnight');
  const fixLoop = cfg.fixLoop !== undefined
    ? Boolean(cfg.fixLoop)
    : (recipe === 'fixloop' || (recipe === 'full' && cfg.mode !== 'find'));

  const topic = String(cfg.topic || cfg.prompt || cfg.title || cfg.name || 'Project investigation').trim();
  const name = String(cfg.name || cfg.title || `Loop: ${topic}`).trim().slice(0, 120);
  const id = slugId(cfg.id || opts.id || name, 'loop-routine');
  const description = String(
    cfg.description || `Compiled from legacy ${recipe} investigation loop${overnight ? ' (overnight)' : ''}: ${topic}`
  ).replace(/\s+/g, ' ').trim();

  const worktreeMode = normalizeWorktreeMode(cfg);
  const baseBranch = (cfg.baseBranch || cfg.worktree?.baseBranch || opts.baseBranch || null);
  const stagingBranch = (cfg.stagingBranch || cfg.worktree?.stagingBranch || opts.stagingBranch || null);
  const roles = normalizeRoles(cfg);
  const defaultModel = String(cfg.model || roles.scout || roles.scouts || opts.model || ROUTINE_DEFAULTS.model).trim() || 'auto';
  const scoutModel = roles.scout || roles.scouts || roles.investigator || (cfg.model && cfg.model !== 'auto' ? cfg.model : null);
  const editorModel = roles.editor || roles.fixer || roles.backend || roles.visual || cfg.fixModel || null;

  const normalizedAreas = normalizeAreas(cfg);
  const verifyCommands = normalizeVerifyCommands(cfg);
  const budget = normalizeBudget(cfg, overnight);
  const schedule = normalizeSchedule(cfg, overnight, opts);
  const lim = cfg.limits && typeof cfg.limits === 'object' ? cfg.limits : {};

  const maxCycles = clampInt(
    cfg.maxCycles ?? schedule?.maxRuns ?? cfg.maxRuns ?? lim.maxRuns ?? (overnight ? OVERNIGHT_DEFAULTS.maxRuns : 1),
    1,
    500,
    1
  );
  const maxParallel = clampInt(
    cfg.maxParallel ?? cfg.options?.agents ?? (normalizedAreas.length > 1 ? normalizedAreas.length : ROUTINE_DEFAULTS.maxParallel),
    1,
    6,
    ROUTINE_DEFAULTS.maxParallel
  );
  const maxWallMinutes = clampInt(
    cfg.maxWallMinutes ?? lim.maxRunMinutes ?? (overnight ? OVERNIGHT_DEFAULTS.maxWallMinutes : ROUTINE_DEFAULTS.maxWallMinutes),
    1,
    1440,
    ROUTINE_DEFAULTS.maxWallMinutes
  );
  const maxRetries = clampInt(
    cfg.maxRetries ?? (overnight ? OVERNIGHT_DEFAULTS.maxRetries : ROUTINE_DEFAULTS.maxRetries),
    0,
    10,
    ROUTINE_DEFAULTS.maxRetries
  );

  const allow = Array.isArray(cfg.allow) ? cfg.allow.filter(Boolean).map(String) : [];
  const deny = Array.isArray(cfg.deny) ? cfg.deny.filter(Boolean).map(String) : [];
  const defaultEnv = cfg.env && typeof cfg.env === 'object' ? { ...cfg.env } : {};

  const steps = [];

  // 1. Investigation / Scout step(s)
  if (normalizedAreas.length > 1) {
    const lanes = normalizedAreas.map((area) => ({
      id: area.id,
      title: `Scout: ${area.title}`,
      model: area.model || scoutModel || null,
      worktree: area.worktree || worktreeMode,
      allow: area.allow.length ? area.allow : [...allow],
      deny: area.deny.length ? area.deny : [...deny],
      env: {},
      retries: null,
      timeoutMinutes: null,
      prompt: buildScoutPrompt({ topic, area, customPrompt: cfg.prompt && cfg.topic ? cfg.prompt : null }),
      promptFile: null,
    }));
    steps.push({
      kind: 'split',
      id: 'scouts',
      title: `Investigate: ${topic}`,
      maxParallel: Math.min(6, Math.max(1, Math.min(maxParallel, lanes.length))),
      onFail: 'pause',
      lanes,
    });
    steps.push({
      kind: 'merge',
      id: 'merge-scouts',
      title: 'Consolidate scout branches into staging',
      from: lanes.map((l) => l.id),
      strategy: 'no-ff',
      onConflict: 'pause',
      prompt: null,
    });
  } else {
    const onlyArea = normalizedAreas[0] || null;
    steps.push({
      kind: 'turn',
      id: onlyArea ? `scout-${onlyArea.id}` : 'investigate',
      title: onlyArea ? `Investigate (${onlyArea.title}): ${topic}` : `Investigate: ${topic}`,
      model: onlyArea?.model || scoutModel || null,
      worktree: onlyArea?.worktree || worktreeMode,
      allow: onlyArea?.allow?.length ? onlyArea.allow : [...allow],
      deny: onlyArea?.deny?.length ? onlyArea.deny : [...deny],
      env: {},
      retries: null,
      timeoutMinutes: null,
      prompt: buildScoutPrompt({
        topic,
        area: onlyArea,
        customPrompt: cfg.prompt && !onlyArea ? String(cfg.prompt).trim() : null,
      }),
      promptFile: null,
    });
  }

  // 2. Optional Fix step
  if (fixLoop) {
    steps.push({
      kind: 'turn',
      id: 'fix',
      title: `Apply confirmed fixes: ${topic}`,
      model: editorModel || null,
      worktree: worktreeMode,
      allow: [...allow],
      deny: [...deny],
      env: {},
      retries: Math.min(5, maxRetries),
      timeoutMinutes: clampInt(lim.fixMinutes ?? cfg.fixMinutes, 1, 240, null),
      prompt: buildFixPrompt({ topic, areas: normalizedAreas, verifyCommands }),
      promptFile: null,
    });
  }

  // 3. Optional Verification Gate step
  if (verifyCommands.length > 0) {
    steps.push({
      kind: 'gate',
      id: 'verify',
      title: 'Verify checks',
      commands: verifyCommands,
      env: {},
      onFail: fixLoop ? 'retry' : 'pause',
      retries: Math.min(5, maxRetries),
      timeoutMinutes: clampInt(cfg.verifyTimeoutMinutes, 1, 120, 15),
    });
  }

  const perCycleTurns = steps.reduce((acc, s) => {
    if (s.kind === 'split') return acc + s.lanes.length;
    if (s.kind === 'turn') return acc + 1;
    return acc;
  }, 0);
  const maxTurns = clampInt(
    cfg.maxTurns ?? Math.max(ROUTINE_DEFAULTS.maxTurns, perCycleTurns * Math.min(maxCycles, 8)),
    1,
    100,
    ROUTINE_DEFAULTS.maxTurns
  );

  const sourceHash = sha256(JSON.stringify({ id, name, recipe, topic, schedule, budget, worktreeMode, steps }));

  return {
    version: 1,
    id,
    name,
    title: name,
    description,
    source: 'loop-bridge',
    sourcePath: opts.sourcePath || null,
    sourceHash,
    baseBranch: baseBranch ? String(baseBranch) : null,
    stagingBranch: stagingBranch ? String(stagingBranch) : null,
    defaults: {
      model: defaultModel,
      maxParallel,
      maxTurns,
      maxWallMinutes,
      maxRetries,
      worktreeMode,
      env: defaultEnv,
    },
    schedule,
    budget,
    worktree: {
      mode: worktreeMode,
      isolated: worktreeMode === 'isolated',
      baseBranch: baseBranch ? String(baseBranch) : null,
      stagingBranch: stagingBranch ? String(stagingBranch) : null,
    },
    steps,
    metadata: {
      recipe,
      topic,
      areas: normalizedAreas.map((a) => a.id),
      fixLoop,
      overnight,
      maxCycles,
      roles,
    },
  };
}

/**
 * Projects a live or completed RoutineRunner state back into the legacy Loop summary shape
 * so existing Loop UI/status consumers work transparently with zero duplication.
 *
 * @param {object} routineRunState
 * @returns {object}
 */
function routineToLoopSummary(routineRunState) {
  const run = routineRunState && typeof routineRunState === 'object' ? routineRunState : {};
  const rawStatus = String(run.status || 'pending');
  const status = ROUTINE_TO_LOOP_STATUS[rawStatus] || rawStatus;
  const lanes = run.lanes && typeof run.lanes === 'object' ? Object.values(run.lanes) : [];
  const stepStates = run.stepStates && typeof run.stepStates === 'object' ? Object.values(run.stepStates) : [];

  const gatesPassed = stepStates.some((s) => s.kind === 'gate' && s.status === 'done');
  const findings = [];
  const fixes = [];

  if (Array.isArray(run.findings)) {
    for (const f of run.findings) findings.push(f);
  }

  for (const lane of lanes) {
    if (!lane || typeof lane !== 'object') continue;
    const isFixLane = lane.id === 'fix' || lane.stepId === 'fix' || /^fix[-_]/.test(String(lane.id || ''));
    if (isFixLane) {
      if (lane.status !== 'pending') {
        fixes.push({
          laneId: lane.id,
          stepId: lane.stepId || lane.id,
          title: lane.title || lane.id,
          status: lane.status,
          summary: lane.summary || null,
          changedFiles: Array.isArray(lane.changedFiles) ? [...lane.changedFiles] : [],
          headCommit: lane.headCommit || null,
          verified: lane.status === 'done' && gatesPassed,
          error: lane.error || null,
        });
      }
    } else if (Array.isArray(lane.findings) && lane.findings.length > 0) {
      for (const f of lane.findings) findings.push(f);
    } else if (lane.summary && (lane.status === 'done' || lane.status === 'merged')) {
      findings.push({
        laneId: lane.id,
        stepId: lane.stepId || lane.id,
        title: lane.title || lane.id,
        summary: lane.summary,
        status: lane.status,
        changedFiles: Array.isArray(lane.changedFiles) ? [...lane.changedFiles] : [],
      });
    }
  }

  const counters = run.counters && typeof run.counters === 'object' ? run.counters : {};
  const usage = run.budgetUsage && typeof run.budgetUsage === 'object' ? run.budgetUsage : {};
  const laneTokens = lanes.reduce((sum, l) => sum + (Number.isFinite(l?.tokensUsed) ? l.tokensUsed : 0), 0);
  const laneUsd = lanes.reduce((sum, l) => sum + (Number.isFinite(l?.costUsd) ? l.costUsd : 0), 0);

  const tokensUsed = Number.isFinite(usage.tokens) ? usage.tokens : (Number.isFinite(counters.tokensUsed) ? counters.tokensUsed : laneTokens);
  const usdUsed = Number.isFinite(usage.usd) ? usage.usd : (Number.isFinite(counters.usdUsed) ? counters.usdUsed : laneUsd);

  const firstLaneWorktree = lanes.find((l) => l?.worktree?.path)?.worktree?.path || null;
  const worktreePath = run.stagingWorktree?.path || firstLaneWorktree || run.repoRoot || null;
  const quotaBlocked = rawStatus === 'waiting_quota' || Boolean(run.quotaHold);

  const cycle = Number.isInteger(run.cycle)
    ? run.cycle
    : (Number.isInteger(run.routine?.metadata?.cycle)
      ? run.routine.metadata.cycle
      : (counters.turnsDispatched > 0 || run.startedAt ? 1 : 0));

  return {
    runId: run.runId || null,
    routineId: run.routineId || run.routine?.id || null,
    title: run.title || run.routine?.title || null,
    status,
    cycle,
    findings,
    fixes,
    budgetUsed: {
      tokens: tokensUsed,
      usd: usdUsed,
      turnsDispatched: Number(counters.turnsDispatched || 0),
      gatesRun: Number(counters.gatesRun || 0),
      retriesUsed: Number(counters.retriesUsed || 0),
    },
    quotaBlocked,
    quotaHold: run.quotaHold || null,
    worktreePath,
    endReason: run.endReason || null,
    error: run.error || null,
    startedAt: run.startedAt || null,
    endedAt: run.endedAt || null,
    updatedAt: run.updatedAt || null,
  };
}

function resolveProviderKey(agent) {
  const s = String(agent || '').trim().toLowerCase();
  if (!s || s === 'auto') return null;
  if (s === 'opus' || s.includes('opus')) return 'opus';
  if (s === 'claude' || s.includes('claude') || s.includes('sonnet') || s.includes('haiku')) return 'claude';
  if (s === 'codex' || s.includes('codex') || s.startsWith('gpt-') || s.startsWith('o3') || s.startsWith('o4')) return 'codex';
  if (s === 'gemini' || s.includes('gemini') || s.includes('flash') || s.includes('hydrogen')) return 'gemini';
  if (s === 'copilot' || s.includes('copilot')) return 'copilot';
  return s;
}

function normalizeResetIso(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // quota-bridge stores epoch seconds (< 1e12); handle both seconds and milliseconds
    const ms = raw > 1e12 ? raw : raw * 1000;
    return new Date(ms).toISOString();
  }
  return null;
}

function collectWindowsForAgent(quotas, providerKey) {
  if (!quotas || typeof quotas !== 'object') return [];

  // Direct single-window reading: { remaining: 40, secondary?: { ... }, resetsAt?: ... }
  if (typeof quotas.remaining === 'number' || quotas.remaining === null) {
    return [quotas, quotas.secondary].filter(Boolean).map((w) => ({ provider: providerKey || 'provider', window: w }));
  }

  const pushEntry = (key, entry, list) => {
    if (entry === undefined || entry === null) return;
    if (typeof entry === 'number') {
      list.push({ provider: key, window: { remaining: entry, resetsAt: null } });
    } else if (typeof entry === 'object') {
      list.push({ provider: key, window: entry });
      if (entry.secondary && typeof entry.secondary === 'object') {
        list.push({ provider: `${key} (secondary)`, window: entry.secondary });
      }
    }
  };

  const out = [];
  if (providerKey) {
    if (Object.prototype.hasOwnProperty.call(quotas, providerKey) && quotas[providerKey] != null) {
      pushEntry(providerKey, quotas[providerKey], out);
      if (providerKey === 'claude' && quotas.claudeWeekly && !quotas.claude?.secondary) {
        pushEntry('claudeWeekly', quotas.claudeWeekly, out);
      }
      return out;
    }
    // Fallback: opus shares claude pool when opus key is absent
    if (providerKey === 'opus' && quotas.claude != null) {
      pushEntry('claude', quotas.claude, out);
      return out;
    }
    return [];
  }

  for (const key of KNOWN_QUOTA_KEYS) {
    if (Object.prototype.hasOwnProperty.call(quotas, key) && quotas[key] != null) {
      pushEntry(key, quotas[key], out);
    }
  }
  return out;
}

/**
 * Unified live quota & token/USD budget gate for overnight/unattended runs.
 * Checks both token/dollar caps (hard stop) and provider remaining quota floor
 * (waitForReset pause).
 *
 * @param {object} params
 * @param {object|null} [params.quotas]
 * @param {object|null} [params.budget]
 * @param {number} [params.spentTokens]
 * @param {number} [params.spentUsd]
 * @param {string} [params.agent]
 * @param {string} [params.role] - optional 'scout' | 'editor'
 * @returns {{ allow: boolean, reason: string, waitForReset: boolean, resetsAt: string|null }}
 */
function evaluateQuotaBudgetGate({
  quotas = null,
  budget = null,
  spentTokens = 0,
  spentUsd = 0,
  agent = 'auto',
  role = null,
} = {}) {
  const b = budget && typeof budget === 'object' ? budget : {};
  const tokens = Math.max(0, Number(spentTokens ?? b.spentTokens ?? 0) || 0);
  const usd = Math.max(0, Number(spentUsd ?? b.spentUsd ?? 0) || 0);

  // 1. Hard budget caps (token cap / USD cap) — waiting for quota reset does not replenish these.
  const maxTokens = finiteOrNull(b.maxTokens ?? b.tokenCap ?? b.maxTokensPerRun);
  if (maxTokens !== null && maxTokens >= 0 && tokens >= maxTokens) {
    return {
      allow: false,
      reason: `Token budget exhausted (${tokens}/${maxTokens} tokens).`,
      waitForReset: false,
      resetsAt: null,
    };
  }

  const maxUsd = finiteOrNull(b.maxUsd ?? b.usdCap);
  if (maxUsd !== null && maxUsd >= 0 && usd >= maxUsd) {
    return {
      allow: false,
      reason: `Spend budget exhausted ($${usd.toFixed(4)}/$${maxUsd.toFixed(2)}).`,
      waitForReset: false,
      resetsAt: null,
    };
  }

  // 2. Live provider quota floor (reservePercent / editorReservePercent).
  const isEditorRole = role === 'editor' || role === 'fixer';
  const reservePercent = finiteOrNull(
    isEditorRole
      ? (b.editorReservePercent ?? b.reservePercent ?? b.quotaReservePct)
      : (b.reservePercent ?? b.quotaReservePct)
  );

  if (reservePercent === null || reservePercent <= 0) {
    return {
      allow: true,
      reason: 'Within token/USD budget; no quota reserve floor configured.',
      waitForReset: false,
      resetsAt: null,
    };
  }

  const providerKey = resolveProviderKey(agent);
  const entries = collectWindowsForAgent(quotas, providerKey);
  if (!entries.length) {
    return {
      allow: false,
      reason: `Live quota reading unavailable for ${providerKey || 'provider'} (reserve floor ${reservePercent}%).`,
      waitForReset: true,
      resetsAt: null,
    };
  }

  let lowest = Infinity;
  for (const { provider, window } of entries) {
    const remaining = finiteOrNull(window?.remaining);
    if (remaining === null) {
      return {
        allow: false,
        reason: `Unreadable quota window for ${provider} (reserve floor ${reservePercent}%).`,
        waitForReset: true,
        resetsAt: normalizeResetIso(window?.resetsAt),
      };
    }
    if (remaining < lowest) lowest = remaining;
    if (remaining < reservePercent) {
      return {
        allow: false,
        reason: `Quota below reserve floor for ${provider} (${remaining}% remaining < ${reservePercent}% reserve).`,
        waitForReset: true,
        resetsAt: normalizeResetIso(window?.resetsAt),
      };
    }
  }

  return {
    allow: true,
    reason: `Quota and budget healthy (${lowest}% remaining >= ${reservePercent}% reserve).`,
    waitForReset: false,
    resetsAt: null,
  };
}

function escapeFrontmatterValue(str) {
  const clean = String(str ?? '').replace(/\r?\n/g, ' ').trim();
  if (/[:#"'`]/.test(clean) || clean.startsWith(' ') || clean.endsWith(' ')) {
    return `"${clean.replace(/"/g, "'")}"`;
  }
  return clean;
}

function formatPromptBody(prompt) {
  const body = String(prompt || '').trim();
  if (!body) return 'Investigate the repository.';
  const needsFence = /^(?:##\s|###\s|>\s|```)/m.test(body);
  if (!needsFence) return body;
  return `\`\`\`text\n${body}\n\`\`\``;
}

function pushEnvDirectives(lines, envMap) {
  for (const [k, v] of Object.entries(envMap || {})) {
    if (!k) continue;
    lines.push(`> env.${k}: ${escapeFrontmatterValue(v)}`);
  }
}

/**
 * Exports any legacy loop preset (or compiled loop routine) into a clean Markdown
 * `.routine.md` file compatible with parseRoutineMarkdown() (round-trip verified).
 *
 * @param {object} loopConfig
 * @param {object} [opts]
 * @returns {string}
 */
function renderLoopAsRoutineMarkdown(loopConfig, opts = {}) {
  const routine = (loopConfig && loopConfig.version === 1 && Array.isArray(loopConfig.steps))
    ? loopConfig
    : investigationToRoutine(loopConfig, opts);

  const lines = ['---'];
  lines.push(`id: ${routine.id}`);
  lines.push(`title: ${escapeFrontmatterValue(routine.title || routine.name || routine.id)}`);
  if (routine.description) lines.push(`description: ${escapeFrontmatterValue(routine.description)}`);
  lines.push(`model: ${routine.defaults?.model || ROUTINE_DEFAULTS.model}`);
  lines.push(`maxParallel: ${routine.defaults?.maxParallel ?? ROUTINE_DEFAULTS.maxParallel}`);
  lines.push(`maxTurns: ${routine.defaults?.maxTurns ?? ROUTINE_DEFAULTS.maxTurns}`);
  lines.push(`maxWallMinutes: ${routine.defaults?.maxWallMinutes ?? ROUTINE_DEFAULTS.maxWallMinutes}`);
  lines.push(`maxRetries: ${routine.defaults?.maxRetries ?? ROUTINE_DEFAULTS.maxRetries}`);
  lines.push(`worktreeMode: ${routine.defaults?.worktreeMode || ROUTINE_DEFAULTS.worktreeMode}`);
  if (routine.baseBranch) lines.push(`baseBranch: ${routine.baseBranch}`);
  if (routine.stagingBranch) lines.push(`stagingBranch: ${routine.stagingBranch}`);

  if (routine.schedule) {
    lines.push(`schedule.everyMinutes: ${routine.schedule.everyMinutes}`);
    if (routine.schedule.maxRuns != null) lines.push(`schedule.maxRuns: ${routine.schedule.maxRuns}`);
    if (routine.schedule.expiresAt) lines.push(`schedule.expiresAt: ${routine.schedule.expiresAt}`);
  }

  if (routine.budget) {
    if (routine.budget.maxTokens != null) lines.push(`budget.maxTokens: ${routine.budget.maxTokens}`);
    if (routine.budget.maxUsd != null) lines.push(`budget.maxUsd: ${routine.budget.maxUsd}`);
    if (routine.budget.reservePercent != null) lines.push(`budget.reservePercent: ${routine.budget.reservePercent}`);
    if (routine.budget.editorReservePercent != null) lines.push(`budget.editorReservePercent: ${routine.budget.editorReservePercent}`);
    if (routine.budget.hourlyTokens != null) lines.push(`budget.hourlyTokens: ${routine.budget.hourlyTokens}`);
  }

  for (const [k, v] of Object.entries(routine.defaults?.env || {})) {
    if (!k) continue;
    lines.push(`env.${k}: ${escapeFrontmatterValue(v)}`);
  }
  lines.push('---', '');

  for (const step of routine.steps) {
    if (step.kind === 'turn') {
      lines.push(`## [turn] ${step.id}: ${step.title}`);
      if (step.model) lines.push(`> model: ${step.model}`);
      lines.push(`> worktree: ${step.worktree || 'shared'}`);
      if (step.allow?.length) lines.push(`> allow: ${step.allow.join(', ')}`);
      if (step.deny?.length) lines.push(`> deny: ${step.deny.join(', ')}`);
      if (step.retries != null) lines.push(`> retries: ${step.retries}`);
      if (step.timeoutMinutes != null) lines.push(`> timeoutMinutes: ${step.timeoutMinutes}`);
      pushEnvDirectives(lines, step.env);
      lines.push('', formatPromptBody(step.prompt), '');
      continue;
    }

    if (step.kind === 'split') {
      lines.push(`## [split] ${step.id}: ${step.title}`);
      if (step.maxParallel != null) lines.push(`> maxParallel: ${step.maxParallel}`);
      lines.push(`> onFail: ${step.onFail || 'pause'}`);
      lines.push('');
      for (const lane of step.lanes) {
        lines.push(`### ${lane.id}: ${lane.title}`);
        if (lane.model) lines.push(`> model: ${lane.model}`);
        lines.push(`> worktree: ${lane.worktree || 'isolated'}`);
        if (lane.allow?.length) lines.push(`> allow: ${lane.allow.join(', ')}`);
        if (lane.deny?.length) lines.push(`> deny: ${lane.deny.join(', ')}`);
        if (lane.retries != null) lines.push(`> retries: ${lane.retries}`);
        if (lane.timeoutMinutes != null) lines.push(`> timeoutMinutes: ${lane.timeoutMinutes}`);
        pushEnvDirectives(lines, lane.env);
        lines.push('', formatPromptBody(lane.prompt), '');
      }
      continue;
    }

    if (step.kind === 'merge') {
      lines.push(`## [merge] ${step.id}: ${step.title}`);
      if (step.from?.length) lines.push(`> from: ${step.from.join(', ')}`);
      lines.push(`> strategy: ${step.strategy || 'no-ff'}`);
      lines.push(`> onConflict: ${step.onConflict || 'pause'}`);
      if (step.prompt) lines.push('', formatPromptBody(step.prompt));
      lines.push('');
      continue;
    }

    if (step.kind === 'gate') {
      lines.push(`## [gate] ${step.id}: ${step.title}`);
      for (const cmd of step.commands || []) {
        lines.push(`> cmd: ${cmd}`);
      }
      lines.push(`> onFail: ${step.onFail || 'pause'}`);
      if (step.retries != null) lines.push(`> retries: ${step.retries}`);
      if (step.timeoutMinutes != null) lines.push(`> timeoutMinutes: ${step.timeoutMinutes}`);
      pushEnvDirectives(lines, step.env);
      lines.push('');
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

module.exports = {
  OVERNIGHT_DEFAULTS,
  KNOWN_DISCIPLINE_PROMPTS,
  investigationToRoutine,
  routineToLoopSummary,
  evaluateQuotaBudgetGate,
  renderLoopAsRoutineMarkdown,
};
