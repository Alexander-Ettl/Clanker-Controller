'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  UI_SKILL_NAME,
  UI_BLOCK_TYPES,
  UI_BLOCK_HINTS,
  detectUiIntent,
  matchUiBlocksIntent,
  formatUiBlockHint,
  resolveUiBlockHint,
  buildLocalUiPrompt,
  parseLocalUiDecision,
} = require('../lib/ui-intent.ts');
const skillMatcher = require('../lib/skill-matcher.ts');

const SAMPLE_SKILLS = [
  {
    name: 'clanker-ui-blocks',
    description: 'Render rich interactive charts, math plots, live calculators, KPI metric cards, comparison matrices, and offline coordinate/route maps.',
    origin: 'bundled',
  },
  {
    name: '2d-visual-design',
    description: 'Design, refine, and visually verify 2D layouts.',
    origin: 'global',
  },
];

test('exports expected constants and API surface from ui-intent and skill-matcher', () => {
  assert.equal(UI_SKILL_NAME, 'clanker-ui-blocks');
  assert.deepEqual(UI_BLOCK_TYPES, ['chart', 'plot', 'calc', 'metric', 'compare', 'map', 'flowchart']);
  assert.equal(skillMatcher.UI_SKILL_NAME, 'clanker-ui-blocks');
  assert.equal(skillMatcher.detectUiIntent, detectUiIntent);
  assert.equal(skillMatcher.matchUiBlocksIntent, matchUiBlocksIntent);
});

test('detectUiIntent matches English and German positive cases for all routed block types', () => {
  const cases = [
    ['Draw a flowchart of the pull request workflow', 'flowchart'],
    ['Show the workflow from idea to release', 'flowchart'],
    ['What should the workflow look like?', 'flowchart'],
    ['Zeichne ein Flussdiagramm für die Freigabe', 'flowchart'],
    ['Is our current approach the best one, or would it be better to delegate through GitHub?', 'compare'],
    ['Explain what these buttons do. Why do we have them at lower detail levels?', 'compare'],
    // plot (EN + DE)
    ['plot sin(x) from -pi to pi', 'plot'],
    ['graph y = x^2 - 4x + 3', 'plot'],
    ['plot f(x) = exp(-0.2*x) * cos(2*x)', 'plot'],
    ['sketch the derivative of x^3 - 3x', 'plot'],
    ['visualize the damped oscillation parametric curve', 'plot'],
    ['zeichne f(x) = sin(x) / x', 'plot'],
    ['Funktionsgraph für y = 2x^2 + 1', 'plot'],
    ['Plotte die Ableitung von cos(x)', 'plot'],

    // calc (EN + DE)
    ['build an interactive calculator for compound interest', 'calc'],
    ['loan calculator for 250k at 4.5% over 20 years', 'calc'],
    ['mortgage slider to explore monthly payments', 'calc'],
    ['what-if calculator for cloud LLM monthly spend', 'calc'],
    ['erstelle einen Zinseszinsrechner mit Schiebereglern', 'calc'],
    ['interaktiver Kreditrechner für 300.000 Euro', 'calc'],
    ['mach mir einen Brutto-Netto-Rechner', 'calc'],
    ['Rechner mit Schiebereglern für monatliche Kosten', 'calc'],

    // chart (EN + DE)
    ['show a bar chart of Q1: 120, Q2: 145, Q3: 162, Q4: 190', 'chart'],
    ['make a pie chart of our cloud budget split', 'chart'],
    ['donut chart of token share: context 42k, output 18k, tools 12k', 'chart'],
    ['line chart of monthly latency from Jan to Jun', 'chart'],
    ['visualize these numbers: Jan 10, Feb 25, Mar 40, Apr 32', 'chart'],
    ['erstelle ein Balkendiagramm für die Umsätze 2023-2026', 'chart'],
    ['zeige mir ein Kreisdiagramm der Ausgabenverteilung', 'chart'],
    ['Diagramm für unsere monatlichen Verkaufszahlen', 'chart'],

    // compare (EN + DE)
    ['compare Postgres vs SQLite vs DuckDB', 'compare'],
    ['comparison table of React, Vue, and Svelte', 'compare'],
    ['pros and cons matrix for monolith vs microservices', 'compare'],
    ['compare Next.js vs Astro vs SvelteKit', 'compare'],
    ['Vergleichstabelle für Elektroauto vs Hybrid vs Verbrenner', 'compare'],
    ['Vergleiche Claude, Codex und Gemini in einer Tabelle', 'compare'],
    ['Pro- und Contra-Matrix für AWS, GCP und Cloudflare', 'compare'],

    // metric (EN + DE)
    ['show KPI cards for our v0.5.3 release health', 'metric'],
    ['dashboard metrics for uptime 99.98%, p95 140ms, errors 0.02%', 'metric'],
    ['sparkline summary of weekly signups and churn', 'metric'],
    ['zeige KPI-Karten für unsere wichtigsten Kennzahlen', 'metric'],
    ['Kennzahlen-Dashboard für Umsatz, Marge und Konversionsrate', 'metric'],
    ['Sparkline-Übersicht der wöchentlichen Aktivität', 'metric'],

    // map (EN + DE)
    ['show Munich, Vienna, and Prague on a map', 'map'],
    ['route from Munich to Berlin', 'map'],
    ['distance between Paris and London on a map', 'map'],
    ['plot coordinates 48.1371, 11.5754 and 52.5200, 13.4050 on a map', 'map'],
    ['zeige die Route von München nach Berlin auf einer Karte', 'map'],
    ['Entfernung zwischen Hamburg und Zürich auf der Karte', 'map'],
    ['Strecke von Frankfurt nach Köln mit Zwischenstopp', 'map'],
  ];

  for (const [prompt, expectedType] of cases) {
    const res = detectUiIntent(prompt);
    assert.equal(res.matched, true, `expected matched=true for "${prompt}", got ${JSON.stringify(res)}`);
    assert.equal(res.blockType, expectedType, `expected blockType="${expectedType}" for "${prompt}", got "${res.blockType}"`);
    assert.equal(res.ambiguous, false, `expected ambiguous=false for "${prompt}"`);
    assert.ok(res.confidence >= 0.85 && res.confidence <= 1, `expected high confidence for "${prompt}", got ${res.confidence}`);
    assert.ok(typeof res.reason === 'string' && res.reason.length > 0);
  }
});

test('detectUiIntent enforces strict false-positive guardrails (0 false positives on code/git/debug/paths)', () => {
  const negatives = [
    '',
    '   ',
    'fix the chart component CSS',
    'fix the flowchart renderer',
    'add flowcharts to the generative UI',
    'What is a flowchart?',
    'Draw the workflow as Mermaid',
    'Show the pipeline in ASCII',
    'update our CI workflow',
    'refactor map() in array',
    'git diff compare branches',
    'unit test for calc.js',
    'check this stack trace for the chart crash',
    'TypeError: Cannot read properties of undefined (reading "map")\n    at renderChart (extensions/chat/media/main.js:42:10)',
    'update clanker-ui-blocks.js to support custom themes',
    'why does this fail?\n```js\nconst out = items.map(x => x * 2);\n```',
    'implement a React bar chart component with Tailwind',
    'write a Python script to plot sin(x) using matplotlib',
    'debug the route handler in server.ts',
    'git merge conflict in extensions/chat/lib/ui-intent.js',
    'compare commit abc123 and def456',
    'compare file a.js and b.js',
    'add Prometheus metrics middleware to the API',
    'fix CSS alignment on KPI dashboard component',
    'refactor HashMap lookup in core/clanker-core/src/lib.rs',
    'mein Rechner stürzt beim Booten ab',
    'erstelle Anki-Karteikarten für Biologie',
    'Speisekarte auf Deutsch übersetzen',
    'what is a bar chart?',
    'was ist ein Balkendiagramm?',
    '/plan plot sin(x)',
    'use skill clanker-ui-blocks\n\nplot sin(x)',
    'explain async/await in JavaScript',
    '> Earlier reply with a bar chart\n\nthanks looks good',
  ];

  for (const prompt of negatives) {
    const res = detectUiIntent(prompt);
    assert.equal(res.matched, false, `false positive matched=true for "${prompt}": ${JSON.stringify(res)}`);
    assert.equal(res.ambiguous, false, `unexpected ambiguous=true for "${prompt}": ${JSON.stringify(res)}`);
    assert.equal(res.blockType, null, `expected blockType=null for "${prompt}", got ${res.blockType}`);
  }
});

test('detectUiIntent matches two-way comparisons that name criteria, and quantity what-ifs, in English and German', () => {
  const positives = [
    ['Compare Claude Opus and GPT-6 for coding: price, context window, speed', 'compare'],
    ['Vergleiche Claude und Codex nach Preis und Geschwindigkeit', 'compare'],
    ['Postgres vs MySQL: features and performance', 'compare'],
    ['Wie viel kostet das pro Monat bei 10M Tokens am Tag? Rechner', 'calc'],
    ['how much would it cost per month at 10M tokens a day with Sonnet?', 'calc'],
    ['Berechne die monatlichen Kosten bei 200 Anfragen', 'calc'],
  ];
  for (const [prompt, blockType] of positives) {
    const res = detectUiIntent(prompt);
    assert.equal(res.matched, true, `expected a match for "${prompt}": ${JSON.stringify(res)}`);
    assert.equal(res.blockType, blockType, `wrong block for "${prompt}": ${JSON.stringify(res)}`);
  }
});

test('the broader comparison and what-if rules keep plain-text prompts plain', () => {
  const negatives = [
    'compare these two files',
    'compare the two branches on price',
    'Postgres vs MySQL',
    'What is 15% of 240?',
    'Ich brauche einen Rechner mit 8GB RAM',
    'compare foo.js and bar.js for speed',
    'Fix the pricing bug in the checkout',
    'how much does this repo weigh',
    'Why is my laptop slow vs yesterday',
    'compare the performance of these two functions in my code',
    'explain the difference between let and const',
    'Wie viel kostet ein Kaffee?',
  ];
  for (const prompt of negatives) {
    const res = detectUiIntent(prompt);
    assert.equal(res.matched, false, `false positive for "${prompt}": ${JSON.stringify(res)}`);
  }
});

test('detectUiIntent marks borderline prompts as ambiguous without falsely matching', () => {
  const ambiguousCases = [
    ['help me decide between Postgres, SQLite, and DuckDB', 'compare'],
    ['break down our Q1-Q4 numbers visually', 'chart'],
    ['hilf mir bei der Entscheidung zwischen React, Vue und Svelte', 'compare'],
    ['let me play around with interest rate and monthly savings', 'calc'],
    ['what does y = x^3 - 3x look like', 'plot'],
    ['how far apart are Munich, Vienna, and Prague', 'map'],
  ];

  for (const [prompt, expectedHint] of ambiguousCases) {
    const res = detectUiIntent(prompt);
    assert.equal(res.matched, false, `ambiguous prompt should not hard-match: "${prompt}"`);
    assert.equal(res.ambiguous, true, `expected ambiguous=true for "${prompt}", got ${JSON.stringify(res)}`);
    assert.equal(res.blockType, expectedHint, `expected candidate blockType="${expectedHint}" for "${prompt}"`);
  }
});

test('detectUiIntent runs well under 1ms per call', () => {
  const sample = [
    'plot sin(x) from 0 to 2pi',
    'fix the chart component CSS',
    'help me decide between Postgres, SQLite, and DuckDB',
    'zeige die Route von München nach Berlin auf einer Karte',
  ];
  const iterations = 200;
  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    detectUiIntent(sample[i % sample.length]);
  }
  const elapsedMs = performance.now() - start;
  const avgMs = elapsedMs / iterations;
  assert.ok(avgMs < 1, `expected <1ms average, got ${avgMs.toFixed(4)}ms`);
});

test('matchUiBlocksIntent returns immediate heuristic match without calling localDecision', async () => {
  let localCalls = 0;
  const localDecision = {
    async decide() {
      localCalls++;
      throw new Error('should not be called for clear heuristic match');
    },
  };

  const hit = await matchUiBlocksIntent({
    prompt: 'plot sin(x) from -pi to pi',
    skills: SAMPLE_SKILLS,
    autoMatch: {},
    usedSkills: new Set(),
    localDecision,
    allowLocalModel: true,
  });

  assert.equal(localCalls, 0);
  assert.equal(hit.name, UI_SKILL_NAME);
  assert.equal(hit.blockType, 'plot');
  assert.equal(hit.source, 'heuristic');
  assert.ok(hit.confidence >= 0.9);
});

test('matchUiBlocksIntent escalates ambiguous prompts to localDecision (true, false, System-One, error, timeout)', async () => {
  const ambiguousPrompt = 'help me decide between Postgres, SQLite, and DuckDB';

  // 1. allowLocalModel: false skips localDecision and returns null
  let skippedCalls = 0;
  const noModelRes = await matchUiBlocksIntent({
    prompt: ambiguousPrompt,
    skills: SAMPLE_SKILLS,
    localDecision: { async decide() { skippedCalls++; return { useUi: true, blockType: 'compare' }; } },
    allowLocalModel: false,
  });
  assert.equal(noModelRes, null);
  assert.equal(skippedCalls, 0);

  // 2. Bounded JSON object response -> true
  let seenPayload = null;
  const jsonTrue = await matchUiBlocksIntent({
    prompt: ambiguousPrompt,
    skills: SAMPLE_SKILLS,
    localDecision: {
      async decide(payload) {
        seenPayload = payload;
        return '{"useUi": true, "blockType": "compare"}';
      },
    },
    allowLocalModel: true,
  });
  assert.ok(seenPayload && typeof seenPayload.prompt === 'string');
  assert.match(seenPayload.prompt, /"useUi"/);
  assert.deepEqual(jsonTrue, {
    name: UI_SKILL_NAME,
    confidence: 0.8,
    blockType: 'compare',
    source: 'local-decision',
    reason: 'local_model_confirmed',
  });

  // 3. Bounded JSON response -> false
  const jsonFalse = await matchUiBlocksIntent({
    prompt: ambiguousPrompt,
    skills: SAMPLE_SKILLS,
    localDecision: { async decide() { return '{"useUi": false, "blockType": null}'; } },
    allowLocalModel: true,
  });
  assert.equal(jsonFalse, null);

  // 4. System-One answers.ui_block response -> confirmed
  const sysOneTrue = await matchUiBlocksIntent({
    prompt: 'break down our Q1-Q4 numbers visually',
    skills: SAMPLE_SKILLS,
    localDecision: {
      async decide(payload) {
        assert.ok(payload.questions.ui_block.criteria.chart);
        assert.ok(payload.questions.ui_block.criteria.none);
        return {
          answers: {
            ui_block: {
              choice: 'chart',
              probabilities: { chart: 0.88, metric: 0.07, none: 0.05 },
            },
          },
        };
      },
    },
    allowLocalModel: true,
  });
  assert.deepEqual(sysOneTrue, {
    name: UI_SKILL_NAME,
    confidence: 0.88,
    blockType: 'chart',
    source: 'local-decision',
    reason: 'local_model_confirmed',
  });

  // 5. System-One low-margin / none -> null
  const sysOneNone = await matchUiBlocksIntent({
    prompt: 'break down our Q1-Q4 numbers visually',
    skills: SAMPLE_SKILLS,
    localDecision: {
      async decide() {
        return { answers: { ui_block: { choice: 'none', probabilities: { none: 0.82, chart: 0.18 } } } };
      },
    },
    allowLocalModel: true,
  });
  assert.equal(sysOneNone, null);

  // 6. Error / unavailable model -> fail-open (returns null)
  const errored = await matchUiBlocksIntent({
    prompt: ambiguousPrompt,
    skills: SAMPLE_SKILLS,
    localDecision: {
      async decide() {
        throw new Error('Local decision runtime (llama-server) is not installed.');
      },
    },
    allowLocalModel: true,
  });
  assert.equal(errored, null);

  // 7. Hung model timeout -> fail-open (returns null within timeoutMs)
  const t0 = performance.now();
  const timedOut = await matchUiBlocksIntent({
    prompt: ambiguousPrompt,
    skills: SAMPLE_SKILLS,
    localDecision: {
      decide() {
        return new Promise(() => {}); // never resolves
      },
    },
    allowLocalModel: true,
    timeoutMs: 40,
  });
  const dt = performance.now() - t0;
  assert.equal(timedOut, null);
  assert.ok(dt < 500, `expected quick timeout fail-open, took ${dt.toFixed(1)}ms`);
});

test('matchUiBlocksIntent respects opt-out, skill availability, usedSkills dedup, slash commands, and manual skills', async () => {
  const prompt = 'show a bar chart of Q1: 10, Q2: 20, Q3: 30';

  // Opt-out via autoMatch['clanker-ui-blocks'] === false
  assert.equal(
    await matchUiBlocksIntent({
      prompt,
      skills: SAMPLE_SKILLS,
      autoMatch: { [UI_SKILL_NAME]: false },
    }),
    null,
  );

  // Missing skill in discovered skills list
  assert.equal(
    await matchUiBlocksIntent({
      prompt,
      skills: [{ name: '2d-visual-design', description: 'Layouts' }],
    }),
    null,
  );

  // Already used in active session (Set and Array)
  assert.equal(
    await matchUiBlocksIntent({
      prompt,
      skills: SAMPLE_SKILLS,
      usedSkills: new Set(['clanker-ui-blocks']),
    }),
    null,
  );
  assert.equal(
    await matchUiBlocksIntent({
      prompt,
      skills: SAMPLE_SKILLS,
      usedSkills: ['CLANKER-UI-BLOCKS'],
    }),
    null,
  );

  // Slash command bypass
  assert.equal(
    await matchUiBlocksIntent({
      prompt: '/plan show a bar chart of Q1-Q4',
      skills: SAMPLE_SKILLS,
    }),
    null,
  );

  // Manual skill attachment bypass
  assert.equal(
    await matchUiBlocksIntent({
      prompt: 'use skill 2d-visual-design\n\nshow a bar chart of Q1-Q4',
      skills: SAMPLE_SKILLS,
    }),
    null,
  );
});

test('skill-matcher.matchSkillStandalone fast-paths clear UI intents without invoking remote/local router', async () => {
  let routerCalls = 0;
  const fakeRouter = {
    getConfig: () => ({ router_mode: 'manual', logging: false }),
    useLocalDecision: () => false,
    getLocalModel: () => '',
    callTier: async () => {
      routerCalls++;
      return {};
    },
  };

  const hit = await skillMatcher.matchSkillStandalone({
    router: fakeRouter,
    prompt: 'Vergleichstabelle für Postgres vs SQLite vs DuckDB',
    eligible: SAMPLE_SKILLS,
  });

  assert.equal(routerCalls, 0);
  assert.equal(hit.name, UI_SKILL_NAME);
  assert.equal(hit.blockType, 'compare');
  assert.equal(hit.source, 'heuristic');
});

test('buildLocalUiPrompt bounds input length and parseLocalUiDecision rejects malformed output', () => {
  const longPrompt = 'a'.repeat(2000);
  const built = buildLocalUiPrompt(longPrompt, 'chart');
  assert.ok(built.length < 900, `expected tight bounded prompt, got length ${built.length}`);
  assert.equal(parseLocalUiDecision('not json at all'), null);
  assert.equal(parseLocalUiDecision('{"useUi": true, "blockType": "chart", "confidence": 0.3}'), null);
  assert.equal(parseLocalUiDecision('```json\n{"useUi": true, "blockType": "map"}\n```')?.blockType, 'map');
});

test('LocalDecisionManager.suggestUiBlocks uses local decide() on borderline prompts when ready and skips when not ready', async () => {
  const { LocalDecisionManager } = require('../lib/local-decision.ts');
  let decideCalls = 0;

  // Ready via external loopback URL
  const readyMgr = new LocalDecisionManager({
    env: { CLANKER_LOCAL_DECISION_URL: 'http://127.0.0.1:18080' },
    fetchImpl: async (url, opts) => {
      assert.match(String(url), /\/v1\/systemone$/);
      decideCalls++;
      const body = JSON.parse(opts.body);
      assert.ok(body.questions?.ui_block);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          answers: { ui_block: { choice: 'compare', probabilities: { compare: 0.91, none: 0.05 } } },
        }),
      };
    },
  });

  const hit = await readyMgr.suggestUiBlocks({
    prompt: 'help me decide between Postgres or SQLite for my notes app',
    skills: SAMPLE_SKILLS,
  });
  assert.equal(decideCalls, 1);
  assert.equal(hit?.name, UI_SKILL_NAME);
  assert.equal(hit?.blockType, 'compare');
  assert.equal(hit?.source, 'local-decision');

  // Not ready (no external URL, no installed weights) -> skips model call cleanly
  const unreadyMgr = new LocalDecisionManager({ env: {}, rootDir: '/tmp/clanker-nonexistent-ld-test' });
  const miss = await unreadyMgr.suggestUiBlocks({
    prompt: 'help me decide between Postgres or SQLite for my notes app',
    skills: SAMPLE_SKILLS,
  });
  assert.equal(miss, null);
});

test('skill-matcher.matchSkillStandalone escalates borderline UI intents to router.localDecision when enabled', async () => {
  let localDecideCalls = 0;
  let tierCalls = 0;
  const fakeRouter = {
    getConfig: () => ({ router_mode: 'manual', logging: false }),
    useLocalDecision: () => true,
    getLocalDecisionModel: () => 'h2o-lightning-4b',
    localDecision: {
      isReady: () => true,
      async decide() {
        localDecideCalls++;
        return { answers: { ui_block: { choice: 'chart', probabilities: { chart: 0.89, none: 0.06 } } } };
      },
    },
    callTier: async () => {
      tierCalls++;
      return {};
    },
  };

  const hit = await skillMatcher.matchSkillStandalone({
    router: fakeRouter,
    prompt: 'break down our Q1-Q4 numbers visually',
    eligible: SAMPLE_SKILLS,
  });
  assert.equal(localDecideCalls, 1);
  assert.equal(tierCalls, 0);
  assert.equal(hit?.name, UI_SKILL_NAME);
  assert.equal(hit?.blockType, 'chart');
  assert.equal(hit?.source, 'local-decision');
});

test('formatUiBlockHint returns ultra-compact (~40-60 token) inline directives for all routed block types', () => {
  for (const type of UI_BLOCK_TYPES) {
    const hint = formatUiBlockHint(type);
    assert.ok(hint.includes(`type "${type}"`), `hint for ${type} should name the matched blockType`);
    assert.ok(hint.includes('```clanker-ui'), `hint for ${type} should mention fenced clanker-ui`);
    assert.ok(hint.includes('clanker-ui-blocks'), `hint for ${type} should mention clanker-ui-blocks for groups`);
    assert.ok(hint.length <= 340, `hint for ${type} should stay compact (~40-60 tokens), got ${hint.length} chars`);
    assert.equal(hint, UI_BLOCK_HINTS[type]);
  }
  assert.equal(formatUiBlockHint(null), '');
  assert.ok(formatUiBlockHint(null, { allowGeneric: true }).includes('```clanker-ui'));
});

test('resolveUiBlockHint fires deterministically for visual prompts, respects opt-out and non-UI skills, and adds 0 tokens on code prompts', () => {
  // 1. Direct match via autoSkill
  const chartHint = resolveUiBlockHint({
    prompt: 'show a bar chart of Q1: 10, Q2: 20',
    autoSkill: { name: UI_SKILL_NAME, blockType: 'chart' },
    skills: SAMPLE_SKILLS,
    autoMatch: {},
  });
  assert.match(chartHint, /type "chart"/);

  // 2. Follow-up visual prompt when autoSkill is null (e.g., usedSkills suppressed duplicate skill chip)
  const followUpPlot = resolveUiBlockHint({
    prompt: 'plot sin(x)',
    autoSkill: null,
    skills: SAMPLE_SKILLS,
    autoMatch: {},
  });
  assert.match(followUpPlot, /type "plot"/);

  // 3. Leading chart / coordinate-pair map deterministic detection
  assert.equal(detectUiIntent('chart Q1: 120, Q2: 145, Q3: 162, Q4: 190').blockType, 'chart');
  assert.equal(detectUiIntent('map Munich (48.1371, 11.5754) and Berlin (52.5200, 13.4050)').blockType, 'map');

  // 4. Ordinary code/debugging/prose prompts -> 0 tokens
  assert.equal(resolveUiBlockHint({ prompt: 'fix the chart component CSS', autoSkill: null, skills: SAMPLE_SKILLS, autoMatch: {} }), '');
  assert.equal(resolveUiBlockHint({ prompt: 'explain async/await in JavaScript', autoSkill: null, skills: SAMPLE_SKILLS, autoMatch: {} }), '');

  // 5. Explicit user opt-out (autoMatch['clanker-ui-blocks'] === false) -> strictly 0 tokens
  assert.equal(
    resolveUiBlockHint({
      prompt: 'plot sin(x) from -pi to pi',
      autoSkill: { name: UI_SKILL_NAME, blockType: 'plot' },
      skills: SAMPLE_SKILLS,
      autoMatch: { [UI_SKILL_NAME]: false },
    }),
    '',
  );

  // 6. Another matched skill takes precedence -> 0 tokens
  assert.equal(
    resolveUiBlockHint({
      prompt: 'compare layout A vs layout B on spacing and contrast',
      autoSkill: { name: '2d-visual-design' },
      skills: SAMPLE_SKILLS,
      autoMatch: {},
    }),
    '',
  );
});
