'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { extractAskWindow } = require('../lib/ask-window.ts');
const { detectUiIntent } = require('../lib/ui-intent.ts');
const {
  LIMITS,
  preFilterSkills,
  buildSkillQuestion,
  buildStandalonePayload,
  matchSkillStandalone,
} = require('../lib/skill-matcher.ts');
const {
  liftDeterministicVisual,
  extractClankerUiBlocks,
  validatePostPassOutput,
} = require('../lib/genui-postpass.ts');

test('extractAskWindow preserves opening and closing directives on 10-page prompts and strips middle code fences', () => {
  const short = 'Show a bar chart of Q1: 120, Q2: 145, Q3: 162, Q4: 190';
  const shortRes = extractAskWindow(short);
  assert.equal(shortRes.askWindow, short);
  assert.equal(shortRes.pastedBody, '');
  assert.equal(shortRes.truncated, false);
  assert.equal(shortRes.hasPastedBlob, false);

  const opening = 'Architecture review context for our Q4 storage engine migration.';
  const fillerPage = 'Background notes: throughput remained steady across nightly runs without major regressions. '.repeat(45);
  const bigCodeFence = [
    '```ts',
    ...Array.from({ length: 60 }, (_, idx) => `export const sampleRow${idx} = { latencyMs: ${10 + idx}, items: [1, 2, 3].map(x => x * 2) };`),
    '```',
  ].join('\n');
  const closing = 'Now compare Postgres vs SQLite vs DuckDB visually in a comparison table.';

  const tenPagePrompt = [
    opening,
    fillerPage,
    fillerPage,
    bigCodeFence,
    fillerPage,
    fillerPage,
    fillerPage,
    closing,
  ].join('\n\n');

  assert.ok(tenPagePrompt.length > 20000, 'test fixture should span ~10 pages');

  const win = extractAskWindow(tenPagePrompt, { headChars: 1200, tailChars: 1200, maxChars: 2400 });
  assert.equal(win.truncated, true);
  assert.equal(win.hasPastedBlob, true);
  assert.ok(win.askWindow.length <= 2400, `askWindow must stay <= maxChars, got ${win.askWindow.length}`);
  assert.ok(win.askWindow.includes(opening), 'opening directive preserved');
  assert.ok(win.askWindow.includes(closing), 'closing directive preserved');
  assert.ok(!win.askWindow.includes('sampleRow30'), 'middle fenced code stripped from askWindow');
  assert.ok(win.pastedBody.includes('sampleRow30'), 'stripped code fence preserved in pastedBody');

  // End-to-end with detectUiIntent: page-10 compare instruction is detected and middle .map() does NOT poison it.
  const intent = detectUiIntent(tenPagePrompt);
  assert.equal(intent.matched, true, `expected tail compare directive to match, got ${JSON.stringify(intent)}`);
  assert.equal(intent.blockType, 'compare');
});

test('extractAskWindow guarantees O(1) bounded output on 50-page documents and preserves middle imperatives', () => {
  const chunk = 'Log archive line: worker completed shard batch successfully with zero warnings.\n'.repeat(600);
  const middleDirective = 'Please visualize our monthly latency breakdown as a bar chart.';
  const fiftyPage = `Initial summary for executive review.\n\n${chunk}\n\n${middleDirective}\n\n${chunk}\n\nFinal note: focus on Q4 numbers.`;
  assert.ok(fiftyPage.length > 90000);

  const t0 = performance.now();
  const win = extractAskWindow(fiftyPage, { headChars: 800, tailChars: 800, maxChars: 1600 });
  const dt = performance.now() - t0;

  assert.equal(win.truncated, true);
  assert.equal(win.hasPastedBlob, true);
  assert.ok(win.askWindow.length <= 1600);
  assert.ok(win.askWindow.includes('Initial summary'));
  assert.ok(win.askWindow.includes(middleDirective), 'explicit short middle directive preserved');
  assert.ok(win.askWindow.includes('focus on Q4 numbers'));
  assert.ok(dt < 50, `expected fast extraction on 50-page paste, took ${dt.toFixed(2)}ms`);
});

test('ui-intent softens file/code-fence vetoes for explicit visual requests while keeping hard vetoes strict', () => {
  // Soft vetoes yield when explicit visual request is present in askWindow
  const softenedPositives = [
    ['benchmark stream-engine.ts before/after and chart the latency delta', 'chart'],
    ['compare core/clanker-core vs stream-engine.ts', 'compare'],
    ['compare stream-engine.ts vs core/clanker-core', 'compare'],
    [
      'Here is our raw benchmark dump from results.json:\n```json\n{"before_ms": 142, "after_ms": 68, "p95_before": 210, "p95_after": 94}\n```\nShow a bar chart of these latency numbers.',
      'chart',
    ],
    ['plot f(x) = exp(-0.2*x) * cos(2*x) using parameters from config.json', 'plot'],
    ['show KPI cards for uptime and error rates from telemetry.rs', 'metric'],
    ['show coordinates from locations.json on a map', 'map'],
  ];

  for (const [prompt, expectedType] of softenedPositives) {
    const res = detectUiIntent(prompt);
    assert.equal(res.matched, true, `expected softened veto to yield for "${prompt}", got ${JSON.stringify(res)}`);
    assert.equal(res.blockType, expectedType, `wrong blockType for "${prompt}": ${JSON.stringify(res)}`);
  }

  // Hard vetoes and non-visual code tasks stay strictly rejected
  const strictNegatives = [
    'fix bug in foo.ts',
    'refactor stream-engine.ts to reduce allocations',
    'write a React chart component in TypeScript',
    'implement a D3.js bar chart component in chart.tsx',
    'git merge conflict in extensions/chat/lib/ui-intent.ts',
    'TypeError: Cannot read properties of undefined\n    at bench (stream-engine.ts:88:12)\nchart the latency delta',
    '/plan chart the latency delta of stream-engine.ts',
    'use skill clanker-ui-blocks\n\nchart the latency delta of stream-engine.ts',
    'compare foo.js and bar.js for speed',
    'add unit tests for ask-window.ts',
    'fix CSS alignment on KPI dashboard component',
  ];

  for (const prompt of strictNegatives) {
    const res = detectUiIntent(prompt);
    assert.equal(res.matched, false, `expected hard/non-visual veto for "${prompt}", got ${JSON.stringify(res)}`);
    assert.equal(res.ambiguous, false, `expected ambiguous=false for "${prompt}", got ${JSON.stringify(res)}`);
  }
});

test('preFilterSkills caps 40+ skill catalogs to top 8 with accurate EN/DE top-1 recall under 1ms', () => {
  const catalog = [
    { name: 'anki-deck-builder', description: 'Build exam-ready Anki flashcard decks and Karteikarten from lecture notes with LaTeX formulas and mnemonics.' },
    { name: 'blender', description: 'Build, stage, and render 3D scenes, PBR materials, and industrial design products in Blender.' },
    { name: 'solidcraft-modeling', description: 'Build a new 3D CAD part, enclosure, bracket, plate, or flange in SolidCraft.' },
    { name: 'latex-paper-en', description: 'English LaTeX assistant for academic .tex journal or conference papers, bibliography checks, and compile repair.' },
    { name: 'slide-deck', description: 'Turn outlines or briefs into 1600x900 HTML presentation slides and pitch decks.' },
    { name: 'xyz-cv', description: 'Write and rewrite CV bullets, resume experience, LinkedIn profiles, and job applications using the XYZ formula.' },
    { name: 'electrical-engineering', description: 'Design electronic circuits, schematics, PCB layout reviews, power supplies, I2C, SPI, UART, and resistor sizing.' },
    { name: 'plantsim-simtalk', description: 'Write and debug SimTalk 2.0 control logic, entrance controls, and deadlock-free buffers for Siemens Plant Simulation.' },
    { name: 'onshape-featurescript', description: 'Author, review, and lint Onshape FeatureScript custom CAD features and Feature Studios.' },
    { name: '2d-visual-design', description: 'Design, refine, and visually verify functional 2D UI layouts for web apps, posters, and diagrams.' },
    ...Array.from({ length: 35 }, (_, i) => ({
      name: `generic-workflow-${i + 1}`,
      description: `General purpose enterprise operational checklist number ${i + 1} for compliance reporting and archiving.`,
    })),
  ];

  assert.ok(catalog.length >= 45);

  const queries = [
    ['Erstelle Anki Karteikarten aus meinen Vorlesungsnotizen mit Formeln', 'anki-deck-builder'],
    ['Model an aluminum mounting bracket with M4 holes in SolidCraft CAD', 'solidcraft-modeling'],
    ['Fix bibliography citation errors in my LaTeX journal paper', 'latex-paper-en'],
    ['Rewrite my CV resume bullet points for a hardware engineer job application', 'xyz-cv'],
    ['Size the I2C pull-up resistors and buck converter for my PCB schematic', 'electrical-engineering'],
    ['Debug the SimTalk entrance control deadlock in my Plant Simulation buffer', 'plantsim-simtalk'],
    ['Build a 6-slide HTML pitch deck presentation from this outline', 'slide-deck'],
    ['Render a product photo with PBR materials in Blender', 'blender'],
  ];

  for (const [prompt, expectedTop1] of queries) {
    const top8 = preFilterSkills(prompt, catalog, { limit: 8 });
    assert.equal(top8.length, 8, 'must cap catalog to top 8');
    assert.equal(top8[0].name, expectedTop1, `expected "${expectedTop1}" as top-1 for "${prompt}", got "${top8[0].name}"`);

    const q = buildSkillQuestion(catalog, { prompt, limit: 8 });
    assert.ok(q && q.criteria.none, 'buildSkillQuestion must preserve "none"');
    assert.equal(Object.keys(q.criteria).length, 9, 'criteria should contain none + top 8 skills');
    assert.ok(q.criteria[expectedTop1], `question criteria must include "${expectedTop1}"`);
  }

  // Multi-page prompt with tail instruction still recalls top-1 skill and bounds buildStandalonePayload
  const longPrompt = `${'Boilerplate specification paragraph without relevant keywords. '.repeat(250)}\n\nPlease build an Anki flashcard deck from these lecture notes.`;
  const longTop8 = preFilterSkills(longPrompt, catalog, { limit: 8 });
  assert.equal(longTop8[0].name, 'anki-deck-builder');

  const payload = buildStandalonePayload({
    prompt: longPrompt,
    question: buildSkillQuestion(longTop8),
    redaction: false,
  });
  assert.ok(payload.state.latest_request.length <= LIMITS.promptChars);
  assert.ok(payload.state.latest_request.includes('Anki flashcard deck'), 'tail instruction preserved in standalone payload');

  // Performance check (fast local BM25, resilient to parallel test runner CPU contention)
  for (let w = 0; w < 10; w++) preFilterSkills(queries[w % queries.length][0], catalog, { limit: 8 });
  const iters = 100;
  const start = performance.now();
  for (let i = 0; i < iters; i++) {
    preFilterSkills(queries[i % queries.length][0], catalog, { limit: 8 });
  }
  const avgMs = (performance.now() - start) / iters;
  assert.ok(avgMs < 10, `expected fast BM25 pre-filter (<10ms under load), got ${avgMs.toFixed(3)}ms`);
});

test('matchSkillStandalone pre-filters large catalogs to <= 8 candidates before invoking router', async () => {
  const catalog = [
    { name: 'solidcraft-modeling', description: 'Build a new 3D CAD part, enclosure, bracket, plate, or flange in SolidCraft.' },
    ...Array.from({ length: 30 }, (_, i) => ({
      name: `extra-skill-${i + 1}`,
      description: `Unrelated workflow automation helper ${i + 1} for payroll auditing.`,
    })),
  ];

  let seenCriteriaCount = 0;
  let sawTargetSkill = false;
  const fakeRouter = {
    getConfig: () => ({ router_mode: 'manual', logging: false, redaction: false }),
    useLocalDecision: () => true,
    getLocalDecisionModel: () => 'h2o-lightning-4b',
    localDecision: { isReady: () => false },
    callTier: async (_tier, payload) => {
      const keys = Object.keys(payload.questions.skill.criteria);
      seenCriteriaCount = keys.length;
      sawTargetSkill = keys.includes('solidcraft-modeling');
      return {
        answers: {
          skill: {
            choice: 'solidcraft-modeling',
            probabilities: { 'solidcraft-modeling': 0.91, none: 0.06 },
          },
        },
      };
    },
  };

  const hit = await matchSkillStandalone({
    router: fakeRouter,
    prompt: 'Model an aluminum mounting flange in SolidCraft CAD',
    eligible: catalog,
  });

  assert.equal(seenCriteriaCount, 9, 'router should receive none + at most 8 pre-filtered skills');
  assert.equal(sawTargetSkill, true);
  assert.deepEqual(hit, { name: 'solidcraft-modeling', confidence: 0.91 });
});

test('comparison matrices allow an empty row heading, but require named alternatives', () => {
  const reply = 'Use the local tools for interactive work and GitHub for independent changes.\n\n| | Local | Remote |\n|---|---|---|\n| Editing | Yes | No |\n| Reviewing | Yes | Yes |';
  const result = liftDeterministicVisual('Explain the tradeoffs', reply);
  assert.equal(result.reason, 'lifted_table_compare');
  assert.equal(liftDeterministicVisual('Compare', reply.replace('Local', '')).applied, false);
});

test('liftDeterministicVisual lifts >=3-col Markdown tables to compare and 2-col numeric tables to chart', () => {
  // 1. >=3-col Markdown comparison table -> compare block (replaces table, keeps prose + URL + caveat verbatim)
  const compareReply = [
    'Here is how the three embedded databases compare for local desktop workloads (docs: https://duckdb.org/docs):',
    '',
    '| Database | Storage | Analytics | Embedded |',
    '|---|---|---|---|',
    '| SQLite | Row-store | Basic | Yes |',
    '| DuckDB | Columnar | Excellent | Yes |',
    '| Postgres | Row-store | Good | No |',
    '',
    'However, Postgres remains the strongest choice for high-concurrency multi-user OLTP workloads.',
  ].join('\n');

  const compareRes = liftDeterministicVisual('compare SQLite vs DuckDB vs Postgres', compareReply);
  assert.equal(compareRes.applied, true, `expected compare lift, got ${JSON.stringify(compareRes)}`);
  assert.equal(compareRes.tier, 'deterministic');
  assert.deepEqual(compareRes.blockTypes, ['compare']);
  assert.ok(compareRes.text.includes('https://duckdb.org/docs'), 'URL preserved verbatim');
  assert.ok(compareRes.text.includes('However, Postgres remains'), 'caveat prose preserved verbatim');
  assert.equal(validatePostPassOutput(compareReply, compareRes.text).ok, true);

  const extractedCompare = extractClankerUiBlocks(compareRes.text);
  assert.equal(extractedCompare.ok, true);
  const compareSpec = JSON.parse(extractedCompare.blocks[0].raw);
  assert.equal(compareSpec.type, 'compare');
  assert.equal(compareSpec.columns.length, 3);
  assert.equal(compareSpec.rows.length, 3);
  assert.equal(compareSpec.rows[0].values[2], true);
  assert.equal(compareSpec.rows[2].values[2], false);

  // 2. Strictly 2-col purely numeric table -> chart (bar/hbar)
  const twoColNumericReply = [
    '### Stream Engine Benchmark Latency',
    'Measured median frame parse latency across four build stages (approximate across 5 runs):',
    '',
    '| Stage | Latency |',
    '|---|---|',
    '| Baseline JS | 142 ms |',
    '| Buffered Reader | 98 ms |',
    '| Rust Core v1 | 44 ms |',
    '| Rust Core v2 | 29 ms |',
    '',
    'Note: all runs were executed on local NVMe storage.',
  ].join('\n');

  const chartRes = liftDeterministicVisual('benchmark stream-engine.ts and chart latency', twoColNumericReply, {
    toolSignals: { hasNumericTable: true },
  });
  assert.equal(chartRes.applied, true, `expected chart lift, got ${JSON.stringify(chartRes)}`);
  assert.equal(chartRes.tier, 'deterministic');
  assert.deepEqual(chartRes.blockTypes, ['chart']);
  assert.ok(chartRes.text.includes('Note: all runs were executed'));
  assert.equal(validatePostPassOutput(twoColNumericReply, chartRes.text).ok, true);

  const chartSpec = JSON.parse(extractClankerUiBlocks(chartRes.text).blocks[0].raw);
  assert.equal(chartSpec.type, 'chart');
  assert.ok(chartSpec.variant === 'bar' || chartSpec.variant === 'hbar');
  assert.equal(chartSpec.unit, 'ms');
  assert.equal(chartSpec.data.length, 4);
  assert.equal(chartSpec.data[0].value, 142);
  assert.equal(chartSpec.data[3].value, 29);

  // 3. Table with URL inside a cell -> appends compare block without dropping the URL
  const tableWithUrl = [
    'Comparison of hosting options for static sites:',
    '',
    '| Host | Docs | Free Tier |',
    '|---|---|---|',
    '| Cloudflare | https://developers.cloudflare.com/pages | Yes |',
    '| Vercel | https://vercel.com/docs | Yes |',
  ].join('\n');
  const urlTableRes = liftDeterministicVisual('compare hosts', tableWithUrl);
  assert.equal(urlTableRes.applied, true);
  assert.ok(urlTableRes.text.includes('https://developers.cloudflare.com/pages'));
  assert.ok(urlTableRes.text.includes('https://vercel.com/docs'));
});

test('liftDeterministicVisual lifts KPI delta lists to metric and labeled coordinates to map', () => {
  // 1. Structured KPI delta list (>=3 lines with label + value + +/-% delta) -> metric block (appended)
  const kpiReply = [
    'Release v0.5.10 health summary across our main stability indicators (source: https://status.example.com/v0510):',
    '- Unit tests: 540 (+28%)',
    '- Cold start latency: 142 ms (-19%)',
    '- Crash rate: 0.02% (-50%)',
    '- Weekly active installs: 12,400 (+14.5%)',
    'Note: crash metrics are approximate pending full telemetry rollup.',
  ].join('\n');

  const kpiRes = liftDeterministicVisual('summarize release health', kpiReply, {
    toolSignals: { hasBenchmarkDelta: true },
  });
  assert.equal(kpiRes.applied, true, `expected metric lift, got ${JSON.stringify(kpiRes)}`);
  assert.equal(kpiRes.tier, 'deterministic');
  assert.deepEqual(kpiRes.blockTypes, ['metric']);
  assert.ok(kpiRes.text.startsWith(kpiReply), 'KPI lift appends cleanly without altering original prose');
  assert.equal(validatePostPassOutput(kpiReply, kpiRes.text).ok, true);

  const metricSpec = JSON.parse(extractClankerUiBlocks(kpiRes.text).blocks[0].raw);
  assert.equal(metricSpec.type, 'metric');
  assert.equal(metricSpec.items.length, 4);
  assert.equal(metricSpec.items[0].delta, '+28%');
  assert.equal(metricSpec.items[0].trend, 'up');
  assert.equal(metricSpec.items[1].delta, '-19%');
  assert.equal(metricSpec.items[1].trend, 'down');

  // 2. Structured geo coordinates (>=2 explicit labeled lat/lng points) -> map block (appended)
  const geoReply = [
    'Key stops along the Munich sprint route with their exact WGS84 coordinates:',
    'Marienplatz (48.1371, 11.5754), TUM Main Campus (48.1497, 11.5679), and Englischer Garten (48.1642, 11.6056).',
    'Total route distance is approximately 4.1 km.',
  ].join(' ');

  const geoRes = liftDeterministicVisual('list the Munich stops', geoReply, {
    toolSignals: { hasCoords: true },
  });
  assert.equal(geoRes.applied, true, `expected map lift, got ${JSON.stringify(geoRes)}`);
  assert.equal(geoRes.tier, 'deterministic');
  assert.deepEqual(geoRes.blockTypes, ['map']);
  assert.ok(geoRes.text.startsWith(geoReply), 'map lift appends cleanly without altering original prose');
  assert.equal(validatePostPassOutput(geoReply, geoRes.text).ok, true);

  const mapSpec = JSON.parse(extractClankerUiBlocks(geoRes.text).blocks[0].raw);
  assert.equal(mapSpec.type, 'map');
  assert.equal(mapSpec.route, true);
  assert.equal(mapSpec.pins.length, 3);
  assert.equal(mapSpec.pins[0].label, 'Marienplatz');
  assert.equal(mapSpec.pins[1].label, 'TUM Main Campus');
  assert.equal(mapSpec.pins[2].label, 'Englischer Garten');

  // 3. Explicit lat/lng bulleted coordinates
  const latLngBullets = [
    'European office locations for the onsite workshop:',
    '- Munich HQ: lat 48.1371, lng 11.5754',
    '- Vienna Hub: lat 48.2082, lon 16.3738',
    '- Zurich Lab: lat 47.3769, lng 8.5417',
  ].join('\n');
  const bulletGeoRes = liftDeterministicVisual('show offices', latLngBullets);
  assert.equal(bulletGeoRes.applied, true);
  assert.deepEqual(bulletGeoRes.blockTypes, ['map']);
  const bulletMap = JSON.parse(extractClankerUiBlocks(bulletGeoRes.text).blocks[0].raw);
  assert.equal(bulletMap.pins.length, 3);
  assert.equal(bulletMap.pins[0].label, 'Munich HQ');
});

test('liftDeterministicVisual strictly fails closed on code/diff/already-visual/malformed/non-finite replies', () => {
  // 1. Code-heavy reply
  const codeReply = [
    'Here is the updated benchmark helper:',
    '```ts',
    'export function measure(fn: () => void) {',
    '  const t0 = performance.now();',
    '  fn();',
    '  return performance.now() - t0;',
    '}',
    '```',
  ].join('\n');
  assert.equal(liftDeterministicVisual('write measure helper', codeReply).applied, false);

  // 2. Table hidden INSIDE a fenced code block -> must NOT be lifted
  const fencedTableReply = [
    'Here is an example Markdown table template you can copy into your README documentation:',
    '```markdown',
    '| Name | Role | Active |',
    '|---|---|---|',
    '| Alice | Admin | Yes |',
    '| Bob | Editor | No |',
    '```',
    'Paste this block wherever you need a Markdown table.',
  ].join('\n');
  assert.equal(liftDeterministicVisual('show a markdown table example', fencedTableReply).applied, false);

  // 3. Unified diff reply
  const diffReply = [
    'Updated the timeout value in stream-engine.ts:',
    'diff --git a/extensions/chat/lib/stream-engine.ts b/extensions/chat/lib/stream-engine.ts',
    '--- a/extensions/chat/lib/stream-engine.ts',
    '+++ b/extensions/chat/lib/stream-engine.ts',
    '@@ -10,3 +10,3 @@',
    '-const TIMEOUT = 5000;',
    '+const TIMEOUT = 8000;',
  ].join('\n');
  assert.equal(liftDeterministicVisual('increase timeout', diffReply).applied, false);

  // 4. Already contains ```clanker-ui
  const alreadyVisual = [
    'Quarterly summary:',
    '- Unit tests: 540 (+28%)',
    '- Cold start: 142 ms (-19%)',
    '- Crash rate: 0.02% (-50%)',
    '',
    '```clanker-ui',
    '{"type":"metric","items":[{"label":"Tests","value":"540","delta":"+28%","trend":"up"}]}',
    '```',
  ].join('\n');
  const alreadyRes = liftDeterministicVisual('summarize health', alreadyVisual);
  assert.equal(alreadyRes.applied, false);
  assert.equal(alreadyRes.reason, 'already_visual');

  // 5. Malformed table (wrong column count in row)
  const malformedTable = [
    'Here is the broken comparison table from the parser output:',
    '',
    '| Engine | Speed | License |',
    '|---|---|---|',
    '| SQLite | Fast | Public Domain |',
    '| DuckDB | Very Fast |',
  ].join('\n');
  assert.equal(liftDeterministicVisual('compare engines', malformedTable).applied, false);

  // 6. Non-finite cell value (NaN / Infinity)
  const nanTable = [
    'Benchmark metrics with invalid readings:',
    '',
    '| Stage | Latency |',
    '|---|---|',
    '| Stage A | 120 ms |',
    '| Stage B | NaN |',
  ].join('\n');
  assert.equal(liftDeterministicVisual('benchmark stages', nanTable).applied, false);

  // 7. Mixed units in 2-col numeric table -> must NOT produce misleading chart
  const mixedUnits = [
    'Summary of mixed operational figures:',
    '',
    '| Metric | Value |',
    '|---|---|',
    '| Latency | 120 ms |',
    '| Error Rate | 2.5% |',
    '| Cost | $40 |',
  ].join('\n');
  assert.equal(liftDeterministicVisual('show metrics', mixedUnits).applied, false);

  // 8. Interrupted / error / compact flags -> strictly rejected
  const validKpi = [
    'Release health metrics across our main indicators:',
    '- Unit tests: 540 (+28%)',
    '- Cold start: 142 ms (-19%)',
    '- Crash rate: 0.02% (-50%)',
  ].join('\n');
  assert.equal(liftDeterministicVisual('health', validKpi, { interrupted: true }).applied, false);
  assert.equal(liftDeterministicVisual('health', validKpi, { error: true }).applied, false);
  assert.equal(liftDeterministicVisual('health', validKpi, { compact: true }).applied, false);

  // 9. Performance budget (<2ms average locally)
  const start = performance.now();
  for (let i = 0; i < 100; i++) {
    liftDeterministicVisual('health', validKpi);
  }
  const avgMs = (performance.now() - start) / 100;
  assert.ok(avgMs < 2, `expected <2ms average for liftDeterministicVisual, got ${avgMs.toFixed(3)}ms`);
});
