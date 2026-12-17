'use strict';

const test = require('node:test') as typeof import('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');

const {
  DOMAIN_IDS,
  getDomainLens,
  listDomainLenses,
  fingerprintWorkspace,
  fingerprintWorkspaceSync,
} = require('../lib/domains/index.ts') as {
  DOMAIN_IDS: readonly string[];
  getDomainLens: (id: unknown) => {
    id: string;
    label: string;
    benchmarkFocus: string;
    defaultVisuals: string[];
    suppressCapabilities: string[];
    preferredSkills: string[];
    maxSkills: number;
    lensNote: string;
  };
  listDomainLenses: () => Array<{
    id: string;
    label: string;
    benchmarkFocus: string;
    defaultVisuals: string[];
    suppressCapabilities: string[];
    preferredSkills: string[];
    maxSkills: number;
    lensNote: string;
  }>;
  fingerprintWorkspace: (
    root: string | null | undefined,
    opts?: { daemonClient?: { sendRpc: (m: string, p?: Record<string, unknown>) => Promise<unknown>; supportsService?: (n: string, v?: number) => boolean } | null },
  ) => Promise<{ domain: string; confidence: number; signals: string[]; scanned_files: number; duration_ms: number }>;
  fingerprintWorkspaceSync: (
    root: string | null | undefined,
  ) => { domain: string; confidence: number; signals: string[]; scanned_files: number; duration_ms: number };
};

const {
  FRESH_SESSION_MAX_TOKENS,
  RESUMED_SESSION_MAX_TOKENS,
  TELEMETRY_FILENAME,
  loadDefaultScaffoldingRules,
  capabilityBandForModel,
  selectHoldoutArm,
  composeTurnSteering,
  recordScaffoldingOutcome,
  runScaffoldingAudit,
  formatAuditReport,
} = require('../lib/scaffolding.ts') as {
  FRESH_SESSION_MAX_TOKENS: number;
  RESUMED_SESSION_MAX_TOKENS: number;
  TELEMETRY_FILENAME: string;
  loadDefaultScaffoldingRules: () => Array<Record<string, unknown>>;
  capabilityBandForModel: (model: unknown, benchmarks?: Record<string, unknown> | null) => 'T1' | 'T2' | 'T3';
  selectHoldoutArm: (sessionId: string, turnIndex: number, ruleId: string, holdoutRate: number) => 'hinted' | 'holdout';
  composeTurnSteering: (params: Record<string, unknown>) => {
    domainId: string;
    band: 'T1' | 'T2' | 'T3';
    modelFamily: string;
    budget: number;
    usedTokens: number;
    text: string;
    evaluated: Array<{ rule_id: string; arm: string; mode: string; included: boolean; token_cost: number; text: string }>;
    hintedRuleIds: string[];
    holdoutRuleIds: string[];
  };
  recordScaffoldingOutcome: (sessionDir: string, event: Record<string, unknown>) => {
    filePath: string;
    event: Record<string, unknown>;
  };
  runScaffoldingAudit: (sessionDir: string, opts?: Record<string, unknown>) => Promise<{
    now_ym: string;
    total_rules: number;
    total_events: number;
    rows: Array<{
      rule_id: string;
      model_family: string;
      band?: string;
      hinted_rate: number;
      holdout_rate: number;
      lift: number;
      sample_hinted: number;
      sample_holdout: number;
      verdict: string;
      reason: string;
    }>;
  }>;
  formatAuditReport: (report: Record<string, unknown>) => string;
};

function makeTmpDir(label: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `clanker-slice3-${label}-`));
}

function touch(root: string, rel: string): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, 'fixture', 'utf8');
}

test('domains/index.ts loads all 6 declarative lenses with required fields', () => {
  const lenses = listDomainLenses();
  assert.equal(lenses.length, 6);
  assert.deepEqual(
    lenses.map((l) => l.id),
    ['software', 'mechatronics', 'filmmaking', 'legal', 'clinical', 'general'],
  );
  for (const id of DOMAIN_IDS) {
    const lens = getDomainLens(id);
    assert.equal(lens.id, id);
    assert.ok(lens.label.length > 0);
    assert.ok(lens.benchmarkFocus.length > 0);
    assert.ok(Array.isArray(lens.defaultVisuals) && lens.defaultVisuals.length > 0);
    assert.ok(Array.isArray(lens.suppressCapabilities));
    assert.ok(Array.isArray(lens.preferredSkills));
    assert.ok(lens.maxSkills >= 1);
    assert.ok(lens.lensNote.length > 10);
  }
  assert.equal(getDomainLens('unknown-domain').id, 'general');
});

test('fingerprintWorkspace classifies all 6 professions offline and delegates to daemonClient when available', async () => {
  const cases: Array<[string, string[]]> = [
    ['software', ['Cargo.toml', 'package.json', 'src/index.ts', 'src/main.rs']],
    ['mechatronics', ['platformio.ini', 'cad/box.step', 'pcb/main.kicad_pcb', 'src/fw.cpp']],
    ['filmmaking', ['edit/cut.fcpxml', 'edit/seq.otio', 'footage/A001.braw', 'audio/mix.wav']],
    ['legal', ['Vendor_MSA_2026.docx', 'Client_NDA.pdf', 'Anlage1_redline.docx']],
    ['clinical', ['scans/mri.dcm', 'fhir/patient.fhir.json', 'docs/IRB_protocol.pdf', 'docs/Arztbrief.docx']],
    ['general', ['README.md', 'notes.txt', 'photo.jpg']],
  ];

  for (const [expected, files] of cases) {
    const dir = makeTmpDir(expected);
    try {
      for (const f of files) touch(dir, f);
      const fp = await fingerprintWorkspace(dir);
      assert.equal(fp.domain, expected, `expected ${expected}, got ${fp.domain} (${JSON.stringify(fp.signals)})`);
      assert.ok(fp.signals.length <= 5);
      assert.equal(fp.scanned_files, files.length);
      assert.equal(fingerprintWorkspaceSync(dir).domain, expected);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Daemon RPC delegation path.
  const mocked = await fingerprintWorkspace('/tmp/anything', {
    daemonClient: {
      supportsService: (name) => name === 'workspace',
      sendRpc: async (method) => {
        assert.equal(method, 'clanker/workspace.fingerprint');
        return { domain: 'mechatronics', confidence: 0.94, signals: ['.step (4)'], scanned_files: 4, duration_ms: 1 };
      },
    },
  });
  assert.equal(mocked.domain, 'mechatronics');
  assert.equal(mocked.confidence, 0.94);
});

test('capabilityBandForModel maps Luna to T1, Sol/Sonnet to T2, and Astra to T3 dynamically', () => {
  assert.equal(capabilityBandForModel('Luna'), 'T1');
  assert.equal(capabilityBandForModel('gpt-6-luna'), 'T1');
  assert.equal(capabilityBandForModel('claude-haiku-4-5'), 'T1');

  assert.equal(capabilityBandForModel('gpt-6-sol'), 'T2');
  assert.equal(capabilityBandForModel('claude-sonnet-5-5'), 'T2');
  assert.equal(capabilityBandForModel('gemini-4-hydrogen'), 'T2');

  assert.equal(capabilityBandForModel('Astra'), 'T3');
  assert.equal(capabilityBandForModel('gpt-6.2-astra'), 'T3');
  assert.equal(capabilityBandForModel('claude-fable-5-2'), 'T3');
  assert.equal(capabilityBandForModel('gemini-4-neon'), 'T3');

  // Dynamic override support via benchmark table.
  assert.equal(
    capabilityBandForModel('custom-mini', { 'custom-mini': { intelligence: 36, coding: 64, terminal: 38 } }),
    'T1',
  );
  assert.equal(
    capabilityBandForModel('custom-frontier', { 'custom-frontier': { intelligence: 65, coding: 97, terminal: 68 } }),
    'T3',
  );
});

test('composeTurnSteering enforces fresh/resumed budgets, band fallbacks, lens suppression, and deterministic 15% holdouts', () => {
  const defaultRules = loadDefaultScaffoldingRules();
  assert.equal(defaultRules.length, 5);

  // Zero-holdout copy to verify exact token budget & band fallback determinism.
  const deterministicRules = defaultRules.map((r) => ({ ...r, holdoutRate: 0 }));

  const freshT1 = composeTurnSteering({
    domainId: 'mechatronics',
    model: 'Luna',
    freshSession: true,
    triggers: ['visual_opportunity', 'cad_workspace', 'visual_check'],
    sessionId: 'sess-1',
    turnIndex: 0,
    rules: deterministicRules,
  });
  assert.equal(freshT1.band, 'T1');
  assert.equal(freshT1.budget, FRESH_SESSION_MAX_TOKENS);
  assert.ok(freshT1.usedTokens <= FRESH_SESSION_MAX_TOKENS, `usedTokens=${freshT1.usedTokens}`);
  assert.ok(freshT1.hintedRuleIds.includes('cad-preview-cue'));
  assert.ok(freshT1.hintedRuleIds.includes('ui-block-inline-schema'));
  assert.ok(freshT1.text.includes('Mechatronics & Hardware'));

  // Resumed session strictly enforces <= 140 token budget.
  const resumedT1 = composeTurnSteering({
    domainId: 'mechatronics',
    model: 'Luna',
    freshSession: false,
    triggers: ['visual_opportunity', 'cad_workspace', 'visual_check'],
    sessionId: 'sess-1',
    turnIndex: 1,
    rules: deterministicRules,
  });
  assert.equal(resumedT1.budget, RESUMED_SESSION_MAX_TOKENS);
  assert.ok(resumedT1.usedTokens <= RESUMED_SESSION_MAX_TOKENS, `usedTokens=${resumedT1.usedTokens}`);
  assert.ok(!resumedT1.hintedRuleIds.includes('domain-lens-pointer'));

  // Frontier T3 degrades ui-block-inline-schema to pointer_only and skips visual-screenshot-cue.
  const freshT3 = composeTurnSteering({
    domainId: 'legal',
    model: 'Astra',
    freshSession: true,
    triggers: ['visual_opportunity', 'cad_workspace', 'visual_check'],
    sessionId: 'sess-1',
    turnIndex: 0,
    rules: deterministicRules,
  });
  assert.equal(freshT3.band, 'T3');
  const uiEval = freshT3.evaluated.find((r) => r.rule_id === 'ui-block-inline-schema');
  assert.ok(uiEval);
  assert.equal(uiEval.mode, 'pointer_only');
  assert.ok(uiEval.token_cost < 30);
  // Legal lens suppresses cad-preview-cue and visual-screenshot-cue.
  assert.ok(!freshT3.hintedRuleIds.includes('cad-preview-cue'));
  assert.ok(!freshT3.hintedRuleIds.includes('visual-screenshot-cue'));

  // Deterministic 15% holdout stability & distribution.
  assert.equal(
    selectHoldoutArm('sess-holdout', 17, 'ui-block-inline-schema', 0.15),
    selectHoldoutArm('sess-holdout', 17, 'ui-block-inline-schema', 0.15),
  );
  let holdouts = 0;
  for (let turn = 0; turn < 500; turn += 1) {
    const res = composeTurnSteering({
      domainId: 'software',
      model: 'Luna',
      freshSession: true,
      triggers: ['visual_opportunity'],
      sessionId: 'sess-dist',
      turnIndex: turn,
    });
    if (res.holdoutRuleIds.includes('ui-block-inline-schema')) holdouts += 1;
  }
  assert.ok(holdouts >= 45 && holdouts <= 110, `expected ~75 holdouts out of 500, got ${holdouts}`);
});

test('recordScaffoldingOutcome writes anonymized JSONL with zero prompt text, and runScaffoldingAudit + formatAuditReport produce all verdicts and clanker-ui compare block', async () => {
  const sessionDir = makeTmpDir('telemetry');
  try {
    const rules = [
      { id: 'r-prune', tier: 'inline', domains: ['*'], minBand: 'T1', maxBand: 'T3', trigger: 'always', tokenCost: 50, text: 'x', fallbackAboveMax: 'skip', introducedIn: '2026-01', reviewAfterMonths: 6, holdoutRate: 0.15, sunsetWhen: { naturalAdoptionRate: 0.80, minSampleTurns: 20 } },
      { id: 'r-lower', tier: 'inline', domains: ['*'], minBand: 'T1', maxBand: 'T3', trigger: 'always', tokenCost: 50, text: 'x', fallbackAboveMax: 'pointer_only', introducedIn: '2026-01', reviewAfterMonths: 6, holdoutRate: 0.15, sunsetWhen: { naturalAdoptionRate: 0.80, minSampleTurns: 20 } },
      { id: 'r-rewrite', tier: 'cue', domains: ['*'], minBand: 'T1', maxBand: 'T2', trigger: 'always', tokenCost: 40, text: 'x', fallbackAboveMax: 'skip', introducedIn: '2026-01', reviewAfterMonths: 6, holdoutRate: 0.15, sunsetWhen: { naturalAdoptionRate: 0.80, minSampleTurns: 20 } },
      { id: 'r-expired', tier: 'cue', domains: ['*'], minBand: 'T1', maxBand: 'T2', trigger: 'always', tokenCost: 40, text: 'x', fallbackAboveMax: 'skip', introducedIn: '2026-01', reviewAfterMonths: 6, holdoutRate: 0.15, sunsetWhen: { naturalAdoptionRate: 0.80, minSampleTurns: 20 } },
      { id: 'r-keep', tier: 'cue', domains: ['*'], minBand: 'T1', maxBand: 'T2', trigger: 'always', tokenCost: 40, text: 'x', fallbackAboveMax: 'skip', introducedIn: '2026-01', reviewAfterMonths: 6, holdoutRate: 0.15, sunsetWhen: { naturalAdoptionRate: 0.80, minSampleTurns: 20 } },
    ];

    const recordMany = (
      rule_id: string,
      model_family: string,
      band: 'T1' | 'T2' | 'T3',
      hintedOk: number,
      hintedNo: number,
      holdoutOk: number,
      holdoutNo: number,
    ) => {
      for (let i = 0; i < hintedOk; i += 1) {
        recordScaffoldingOutcome(sessionDir, {
          at: '2026-06-01T12:00:00Z',
          model_family,
          band,
          rule_id,
          arm: 'hinted',
          adopted: true,
          schema_valid: true,
          user_interacted: true,
          user_collapsed: false,
          prompt: 'SECRET USER PROMPT MUST NEVER BE WRITTEN',
          response: 'SECRET RESPONSE MUST NEVER BE WRITTEN',
        });
      }
      for (let i = 0; i < hintedNo; i += 1) {
        recordScaffoldingOutcome(sessionDir, { at: '2026-06-01T12:00:00Z', model_family, band, rule_id, arm: 'hinted', adopted: false, schema_valid: true, user_interacted: false, user_collapsed: false });
      }
      for (let i = 0; i < holdoutOk; i += 1) {
        recordScaffoldingOutcome(sessionDir, { at: '2026-06-01T12:00:00Z', model_family, band, rule_id, arm: 'holdout', adopted: true, schema_valid: true, user_interacted: true, user_collapsed: false });
      }
      for (let i = 0; i < holdoutNo; i += 1) {
        recordScaffoldingOutcome(sessionDir, { at: '2026-06-01T12:00:00Z', model_family, band, rule_id, arm: 'holdout', adopted: false, schema_valid: true, user_interacted: false, user_collapsed: false });
      }
    };

    // PRUNE: holdout 90% >= 80%
    recordMany('r-prune', 'gpt-6.2-astra', 'T3', 18, 2, 9, 1);
    // LOWER_MAX_BAND: T3 lift 0%, T1 lift +40%
    recordMany('r-lower', 'gpt-6.2-astra', 'T3', 16, 4, 8, 2);
    recordMany('r-lower', 'gpt-6-luna', 'T1', 16, 4, 4, 6);
    // REWRITE: hinted 30% < 45%
    recordMany('r-rewrite', 'gpt-6-luna', 'T1', 6, 14, 1, 4);
    // KEEP: hinted 80% vs holdout 30% (+50% lift)
    recordMany('r-keep', 'gpt-6-luna', 'T1', 16, 4, 3, 7);
    // EXPIRED_UNMEASURED: 0 events and 7 months old (>= 6)

    // Verify strict privacy: zero prompt/response leakage in JSONL file.
    const rawLog = fs.readFileSync(path.join(sessionDir, TELEMETRY_FILENAME), 'utf8');
    assert.ok(!rawLog.includes('SECRET USER PROMPT'));
    assert.ok(!rawLog.includes('SECRET RESPONSE'));
    assert.ok(!rawLog.includes('"prompt"'));

    const report = await runScaffoldingAudit(sessionDir, { rules, nowYm: '2026-08' });
    assert.equal(report.total_rules, 5);
    assert.ok(report.total_events > 100);

    const byKey = (id: string, model?: string) => report.rows.find((r) => r.rule_id === id && (!model || r.model_family === model));
    assert.equal(byKey('r-prune')?.verdict, 'PRUNE');
    assert.equal(byKey('r-lower', 'gpt-6.2-astra')?.verdict, 'LOWER_MAX_BAND');
    assert.equal(byKey('r-lower', 'gpt-6-luna')?.verdict, 'KEEP');
    assert.equal(byKey('r-rewrite')?.verdict, 'REWRITE');
    assert.equal(byKey('r-expired')?.verdict, 'EXPIRED_UNMEASURED');
    assert.equal(byKey('r-keep')?.verdict, 'KEEP');

    const md = formatAuditReport(report);
    assert.ok(md.includes('## Scaffolding Audit (2026-08)'));
    assert.ok(md.includes('PRUNE'));
    assert.ok(md.includes('LOWER_MAX_BAND'));
    assert.ok(md.includes('REWRITE'));
    assert.ok(md.includes('EXPIRED_UNMEASURED'));

    const uiMatch = /```clanker-ui\n([\s\S]*?)\n```/.exec(md);
    assert.ok(uiMatch, 'expected fenced clanker-ui compare block');
    const parsedUi = JSON.parse(uiMatch[1]) as {
      type: string;
      title: string;
      columns: string[];
      rows: Array<{ feature: string; values: string[] }>;
    };
    assert.equal(parsedUi.type, 'compare');
    assert.equal(parsedUi.columns.length, 7);
    assert.equal(parsedUi.rows.length, report.rows.length);
    for (const row of parsedUi.rows) {
      assert.equal(row.values.length, parsedUi.columns.length);
    }
  } finally {
    fs.rmSync(sessionDir, { recursive: true, force: true });
  }
});
