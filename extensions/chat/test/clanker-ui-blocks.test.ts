const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const os = require('node:os');

const {
  SUPPORTED_TYPES,
  MAX_JSON_BYTES,
  utf8ByteLength,
  compileMath,
  evalMath,
  haversineKm,
  buildMapLinks,
  healPartialJson,
  parseSpec,
  parsePartialSpec,
  prepareSpec,
  interpolateTemplate,
  parseCompareSortKey,
  createNumericStore,
} = require('../webview-src/scripts/clanker-ui-blocks.ts');
const { discoverSkills, resolveAttachedSkillNotes } = require('../lib/skills-catalog.ts');

const FIXTURES_DIR = path.join(__dirname, 'fixtures', 'clanker-ui');
const loadFixture = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8'));

function preparedPrimaryCount(norm) {
  if (norm.type === 'chart') return norm.labels.length;
  if (norm.type === 'plot') return norm.compiled.length;
  if (norm.type === 'calc') return norm.outputs.length;
  if (norm.type === 'metric') return norm.items.length;
  if (norm.type === 'compare') return norm.rows.length;
  if (norm.type === 'map') return norm.pins.length;
  return 0;
}

test('compileMath & evalMath: operator precedence, unary minus vs power, implicit mul, functions, constants', () => {
  assert.equal(evalMath('2 + 3 * 4'), 14);
  assert.equal(evalMath('(2 + 3) * 4'), 20);
  assert.equal(evalMath('2^3^2'), 512);
  assert.equal(evalMath('-x^2', { x: 3 }), -9);
  assert.equal(evalMath('(-x)^2', { x: 3 }), 9);
  assert.equal(evalMath('2x + 3(x - 1)', { x: 4 }), 17);
  assert.equal(evalMath('2pi', {}), 2 * Math.PI);
  assert.ok(Math.abs(evalMath('sin(pi / 2) + cos(0)') - 2) < 1e-12);
  assert.ok(Math.abs(evalMath('exp(-d*x) * cos(w*x)', { d: 0.2, w: 2, x: 0 }) - 1) < 1e-12);
  assert.equal(evalMath('clamp(x, 0, 10)', { x: 42 }), 10);
  assert.equal(evalMath('clamp(x, 0, 10)', { x: -5 }), 0);
  assert.equal(evalMath('sqrt(9) + abs(-4) + max(1, 5, 3)'), 12);
  assert.ok(Math.abs(evalMath('log(8, 2)') - 3) < 1e-12);
  assert.equal(evalMath('1e3 + 2.5e2'), 1250);
  assert.equal(evalMath('10 % 3'), 1);

  const compiled = compileMath('a*x^2 + b*x + c');
  assert.equal(compiled({ a: 2, b: -3, c: 5, x: 4 }), 25);
});

test('compileMath: rejects forbidden identifiers, unknown functions, syntax errors, and DoS payloads', () => {
  for (const bad of [
    '',
    '   ',
    '__proto__',
    'constructor',
    'eval(1)',
    'Function("return 1")',
    'window',
    'globalThis',
    'alert(1)',
    'x + * 2',
    '(1 + 2',
    '1 + 2)',
    '1; 2',
    'x[0]',
    'a'.repeat(400),
    '('.repeat(40) + '1' + ')'.repeat(40),
  ]) {
    assert.throws(() => compileMath(bad), `expected "${bad.slice(0, 30)}" to throw`);
  }
  assert.equal(Number.isFinite(evalMath('1 / 0')), false);
  assert.equal(Number.isNaN(evalMath('sqrt(-1)')), true);
});

test('flowcharts retain branching, labels and cycles, rejecting malformed or oversized graphs', () => {
  const nodes = [{ id: 'check', label: 'Ready?', kind: 'decision' }, { id: 'retry', label: 'Retry' }, { id: 'send', label: 'Send' }];
  const spec = { type: 'flowchart', nodes, edges: [['check', 'retry', 'No'], { from: 'check', to: 'send', label: 'Yes' }, ['retry', 'check']] };
  const flow = prepareSpec(spec);
  assert.equal(flow.ok, true);
  assert.equal(flow.normalized.nodes[0].decision, true);
  assert.deepEqual(flow.normalized.edges.map(e => e.label), ['No', 'Yes', '']);
  assert.equal(prepareSpec({ type: 'group', items: [spec] }).ok, true);
  for (const invalid of [
    { nodes: [...nodes, nodes[0]] }, { nodes: Array.from({ length: 33 }, (_, i) => ({ id: String(i), label: 'X' })) },
    { edges: [] }, { edges: [['check', 'missing']] }, { edges: [['check', 'check']] },
    { edges: [null] }, { edges: [['check', 'send', {}]] }, { edges: Array(65).fill(['check', 'retry']) },
    { edges: [['check', 'send'], ['check', 'send']] }, { nodes: [null, nodes[0]] },
  ]) assert.equal(prepareSpec({ ...spec, ...invalid }).ok, false);
});

test('parseSpec: validates types, object shape, JSON syntax, and 64 KiB cap', () => {
  assert.deepEqual([...SUPPORTED_TYPES].sort(), ['board', 'calc', 'cards', 'chart', 'checklist', 'compare', 'diff', 'flowchart', 'group', 'heatmap', 'map', 'metric', 'plot', 'secure', 'sequence', 'slider', 'svg', 'timeline', 'widget']);

  const ok = parseSpec(JSON.stringify({ type: 'Chart', variant: 'bar', data: [{ label: 'A', value: 1 }] }));
  assert.equal(ok.ok, true);
  assert.equal(ok.spec.type, 'chart');

  assert.equal(parseSpec('').ok, false);
  assert.equal(parseSpec('not json').ok, false);
  assert.equal(parseSpec('[]').ok, false);
  assert.equal(parseSpec('{"type":"iframe"}').ok, false);
  assert.equal(parseSpec('{"type":"chart","pad":"' + 'a'.repeat(65 * 1024) + '"}').ok, false);
});

test('freeformUiLabHint exposes the Clanker Widget Design Kit classes, tokens, motion presets, and stays in sync with window.clanker API', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { freeformUiLabHint } = require('../lib/capabilities-hint.ts');
  const hint = freeformUiLabHint();
  for (const token of [
    '.ck-field', '.ck-field-head', '.ck-label', '.ck-val', '.ck-hint',
    '.ck-chips', '.ck-chip', '.ck-toggle', '.ck-canvas-head',
    '.ck-seg', '.ck-tabs', '.ck-kpis', '.ck-list', '.ck-stagger', '.ck-grow-y',
    'input[type=color]', '340–760px', 'WebAudio', 'NO nested bordered cards',
  ]) {
    assert.ok(hint.includes(token), `freeformUiLabHint missing ${token}`);
  }
  // Prevent prompt/runtime drift: every method on window.clanker in clanker-ui-blocks.ts must appear in freeformUiLabHint().
  const src = fs.readFileSync(path.join(__dirname, '..', 'webview-src', 'scripts', 'clanker-ui-blocks.ts'), 'utf8');
  const apiBlock = src.split('window.clanker={')[1]?.split('        };')[0] || '';
  const methods = [...apiBlock.matchAll(/^\s{10}([a-zA-Z0-9_]+):/gm)].map((m) => m[1]);
  assert.ok(methods.length >= 14, `expected >= 14 window.clanker methods, found ${methods.length}: ${methods.join(', ')}`);
  for (const name of methods) {
    assert.ok(hint.includes(name), `window.clanker.${name} is implemented in bridgeScript but missing from freeformUiLabHint()`);
  }
});

test('haversineKm & buildMapLinks: accurate distance and keyless https handoff URLs', () => {
  const munich = { label: 'Marienplatz', lat: 48.1371, lng: 11.5754 };
  const berlin = { label: 'Brandenburg Gate', lat: 52.5163, lng: 13.3777 };
  const dist = haversineKm(munich, berlin);
  assert.ok(dist > 495 && dist < 515, `Munich–Berlin straight-line should be ~504 km, got ${dist}`);

  const singleLinks = buildMapLinks([munich], { route: false });
  assert.deepEqual(singleLinks.map((l) => l.id), ['google', 'apple', 'osm']);
  for (const link of singleLinks) {
    assert.match(link.url, /^https:\/\//);
    assert.doesNotMatch(link.url, /key=|token=|apikey=/i);
  }
  assert.match(singleLinks[0].url, /google\.com\/maps\/search\/\?api=1&query=48\.137100%2C11\.575400/);
  assert.match(singleLinks[1].url, /maps\.apple\.com\/\?ll=48\.137100%2C11\.575400/);
  assert.match(singleLinks[2].url, /openstreetmap\.org\/\?mlat=48\.137100&mlon=11\.575400/);

  const routeLinks = buildMapLinks([munich, { label: 'Nuremberg', lat: 49.4521, lng: 11.0767 }, berlin], { route: true });
  assert.match(routeLinks[0].url, /google\.com\/maps\/dir\/\?api=1&origin=48\.137100%2C11\.575400&destination=52\.516300%2C13\.377700&waypoints=49\.452100%2C11\.076700/);
  assert.match(routeLinks[1].url, /maps\.apple\.com\/\?saddr=48\.137100%2C11\.575400&daddr=52\.516300%2C13\.377700/);
  assert.match(routeLinks[2].url, /openstreetmap\.org\/directions\?engine=fossgis_osrm_car&route=48\.137100%2C11\.575400%3B52\.516300%2C13\.377700/);

  assert.deepEqual(buildMapLinks([{ label: 'Bad', lat: 999, lng: 10 }]), []);
});

test('bundled clanker-ui-blocks skill is discovered and delivered to all providers via resolveAttachedSkillNotes', () => {
  const bundledDir = path.join(__dirname, '..', 'skills');
  const skillFile = path.join(bundledDir, 'clanker-ui-blocks', 'SKILL.md');
  assert.equal(fs.existsSync(skillFile), true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ui-skill-'));
  try {
    const emptyHome = path.join(tmp, 'home');
    fs.mkdirSync(emptyHome, { recursive: true });
    const opts = { bundledDir, workspaceDir: '', home: emptyHome, env: {} };

    const catalog = discoverSkills(opts);
    const found = (catalog.skills || catalog).find((s) => s.name === 'clanker-ui-blocks');
    assert.ok(found, 'clanker-ui-blocks should appear in bundled skill catalog');
    assert.equal(found.origin, 'bundled');
    assert.equal(found.author, 'Clanker Controller');
    assert.match(found.description, /clanker-ui/i);

    for (const provider of ['claude', 'codex', 'gemini', 'copilot']) {
      const note = resolveAttachedSkillNotes('use skill clanker-ui-blocks\n\nPlot sin(x)', provider, opts);
      assert.ok(note.includes('Attached skill "clanker-ui-blocks":'), `bundled skill path must be injected for ${provider}`);
      assert.ok(note.includes(skillFile), `expected exact SKILL.md path for ${provider}`);
    }

    const claudeSkillDir = path.join(emptyHome, '.claude', 'skills', 'clanker-ui-blocks');
    fs.mkdirSync(claudeSkillDir, { recursive: true });
    fs.writeFileSync(path.join(claudeSkillDir, 'SKILL.md'), '---\nname: clanker-ui-blocks\ndescription: Local override\n---\n', 'utf8');
    assert.equal(resolveAttachedSkillNotes('use skill clanker-ui-blocks\n\nPlot sin(x)', 'claude', opts), '');
    assert.ok(resolveAttachedSkillNotes('use skill clanker-ui-blocks\n\nPlot sin(x)', 'codex', opts).includes('SKILL.md'));
    assert.ok(resolveAttachedSkillNotes('use skill clanker-ui-blocks\n\nPlot sin(x)', 'gemini', opts).includes('SKILL.md'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('conformance fixtures: valid specs across all 6 block types', () => {
  const { cases } = loadFixture('valid.json');
  for (const c of cases) {
    const parsed = parseSpec(JSON.stringify(c.input));
    assert.equal(parsed.ok, true, `${c.id}: parseSpec should succeed`);
    const prepared = prepareSpec(parsed.spec);
    assert.equal(prepared.ok, true, `${c.id}: prepareSpec should succeed`);
    assert.equal(prepared.normalized.type, c.expected.type, `${c.id}: type`);
    assert.equal(prepared.skipped, c.expected.skipped, `${c.id}: skipped`);
    if (c.expected.variant !== undefined) assert.equal(prepared.normalized.variant, c.expected.variant, `${c.id}: variant`);
    if (c.expected.seriesCount !== undefined) assert.equal(prepared.normalized.series.length, c.expected.seriesCount, `${c.id}: seriesCount`);
    if (c.expected.labelCount !== undefined) assert.equal(prepared.normalized.labels.length, c.expected.labelCount, `${c.id}: labelCount`);
    if (c.expected.curveCount !== undefined) assert.equal(prepared.normalized.compiled.length, c.expected.curveCount, `${c.id}: curveCount`);
    if (c.expected.paramCount !== undefined) assert.equal(prepared.normalized.params.length, c.expected.paramCount, `${c.id}: paramCount`);
    if (c.expected.inputCount !== undefined) assert.equal(prepared.normalized.inputs.length, c.expected.inputCount, `${c.id}: inputCount`);
    if (c.expected.outputCount !== undefined) assert.equal(prepared.normalized.outputs.length, c.expected.outputCount, `${c.id}: outputCount`);
    if (c.expected.itemCount !== undefined) assert.equal(prepared.normalized.items.length, c.expected.itemCount, `${c.id}: itemCount`);
    if (c.expected.colCount !== undefined) assert.equal(prepared.normalized.cols.length, c.expected.colCount, `${c.id}: colCount`);
    if (c.expected.rowCount !== undefined) assert.equal(prepared.normalized.rows.length, c.expected.rowCount, `${c.id}: rowCount`);
    if (c.expected.pinCount !== undefined) assert.equal(prepared.normalized.pins.length, c.expected.pinCount, `${c.id}: pinCount`);
    if (c.expected.isRoute !== undefined) assert.equal(prepared.normalized.isRoute, c.expected.isRoute, `${c.id}: isRoute`);
  }
});

test('conformance fixtures: progressive streaming chunks and batch parity', () => {
  const { cases } = loadFixture('streaming.json');
  for (const c of cases) {
    let acc = '';
    for (let idx = 0; idx < c.chunks.length; idx += 1) {
      acc += c.chunks[idx];
      const step = c.steps.find((s) => s.afterChunk === idx);
      if (!step) continue;
      const parsed = parsePartialSpec(acc);
      assert.equal(parsed.ok, step.parseOk, `${c.id} chunk ${idx}: parseOk`);
      if (step.type) assert.equal(parsed.spec.type, step.type, `${c.id} chunk ${idx}: type`);
      if (step.partial !== undefined) assert.equal(parsed.partial, step.partial, `${c.id} chunk ${idx}: partial`);
      const prepared = parsed.ok ? prepareSpec(parsed.spec) : { ok: false };
      assert.equal(prepared.ok, step.prepareOk, `${c.id} chunk ${idx}: prepareOk`);
      if (step.count !== undefined) {
        assert.equal(preparedPrimaryCount(prepared.normalized), step.count, `${c.id} chunk ${idx}: count`);
      }
    }
    // Final stream result must match strict batch parseSpec
    const batch = parseSpec(acc);
    const streamed = parsePartialSpec(acc);
    assert.equal(batch.ok, true, `${c.id}: batch parseSpec should succeed on complete stream`);
    assert.deepEqual(streamed.spec, batch.spec, `${c.id}: streamed final spec must equal batch spec`);
  }
});

test('conformance fixtures: forgiving per-item error recovery', () => {
  const { cases } = loadFixture('recovery.json');
  for (const c of cases) {
    const parsed = parseSpec(JSON.stringify(c.input));
    assert.equal(parsed.ok, true, `${c.id}: parseSpec`);
    const prepared = prepareSpec(parsed.spec);
    assert.equal(prepared.ok, c.expected.ok, `${c.id}: prepareSpec ok`);
    if (c.expected.ok) {
      assert.equal(preparedPrimaryCount(prepared.normalized), c.expected.count, `${c.id}: valid item count`);
      assert.equal(prepared.skipped, c.expected.skipped, `${c.id}: skipped count`);
      assert.ok(prepared.warnings.length > 0, `${c.id}: warnings populated`);
    }
  }
});

test('conformance fixtures: security limits and UTF-8 byte cap', () => {
  const { cases } = loadFixture('security.json');
  for (const c of cases) {
    if (c.kind === 'utf8-limit') {
      const payload = JSON.stringify({ type: 'metric', title: c.repeatChar.repeat(c.repeatCount), items: [{ label: 'X', value: '1' }] });
      assert.ok(payload.length < MAX_JSON_BYTES, `${c.id}: UTF-16 length should be under cap to prove UTF-8 check`);
      assert.ok(utf8ByteLength(payload) > MAX_JSON_BYTES, `${c.id}: UTF-8 byte length must exceed cap`);
      assert.equal(parseSpec(payload).ok, false, `${c.id}: parseSpec must reject >64 KiB UTF-8`);
      assert.equal(parsePartialSpec(payload).ok, false, `${c.id}: parsePartialSpec must reject >64 KiB UTF-8`);
    } else if (c.kind === 'parse-reject') {
      assert.equal(parseSpec(c.raw).ok, false, `${c.id}: parseSpec must reject`);
    } else if (c.kind === 'partial-reject') {
      assert.equal(healPartialJson(c.raw), null, `${c.id}: healPartialJson must reject`);
      assert.equal(parsePartialSpec(c.raw).ok, false, `${c.id}: parsePartialSpec must reject`);
    } else if (c.kind === 'depth-reject') {
      const deep = '{"type":"metric","a":' + '['.repeat(c.depth) + '1';
      assert.equal(healPartialJson(deep), null, `${c.id}: excessive nesting must be rejected`);
    }
  }
});

test('Phase 2 conformance fixtures: group layouts, shared state, actions, and compare sorting', () => {
  assert.ok(SUPPORTED_TYPES.has('group'));
  const { cases } = loadFixture('phase2.json');
  for (const c of cases) {
    const parsed = parseSpec(JSON.stringify(c.input));
    assert.equal(parsed.ok, true, `${c.id}: parseSpec`);
    const prepared = prepareSpec(parsed.spec);
    assert.equal(prepared.ok, c.expected.ok, `${c.id}: prepareSpec ok`);
    assert.equal(prepared.skipped, c.expected.skipped, `${c.id}: skipped`);
    const norm = prepared.normalized;
    assert.equal(norm.type, c.expected.type, `${c.id}: type`);
    if (c.expected.layout) assert.equal(norm.layout, c.expected.layout, `${c.id}: layout`);
    if (c.expected.itemCount !== undefined) assert.equal(norm.items.length, c.expected.itemCount, `${c.id}: itemCount`);
    if (c.expected.colCount !== undefined) assert.equal(norm.cols.length, c.expected.colCount, `${c.id}: colCount`);
    if (c.expected.rowCount !== undefined) assert.equal(norm.rows.length, c.expected.rowCount, `${c.id}: rowCount`);
    if (c.expected.sortable !== undefined) assert.equal(norm.sortable, c.expected.sortable, `${c.id}: sortable`);
    if (c.expected.actionCount !== undefined) assert.equal(norm.actions.length, c.expected.actionCount, `${c.id}: actionCount`);
    if (c.expected.interpolatedPrompt) {
      assert.equal(interpolateTemplate(norm.actions[0].prompt, norm.state), c.expected.interpolatedPrompt);
    }
  }
});

test('Phase 2 helpers: numeric store pub/sub, template interpolation, and compare sort keys', () => {
  const store = createNumericStore({ d: 0.2, __proto__: 999 });
  assert.equal(store.read('d'), 0.2);
  assert.equal(store.read('__proto__'), undefined);
  const seen = [];
  store.subscribe((k, v) => seen.push([k, v]));
  store.seed('d', 0.9);
  assert.equal(store.read('d'), 0.2);
  store.seed('w', 2.5);
  store.set('d', 0.5);
  assert.deepEqual(seen, [['d', 0.5]]);
  assert.equal(interpolateTemplate('d={{d}}, w={{w}}, raw={{unknown}}', store.get()), 'd=0.5, w=2.5, raw={{unknown}}');

  assert.ok(parseCompareSortKey(true).num > parseCompareSortKey(false).num);
  assert.ok(parseCompareSortKey('15 KB').num < parseCompareSortKey('2.3 MB').num);
  assert.ok(parseCompareSortKey('8 ms').num < parseCompareSortKey('125 ms').num);
  assert.ok(parseCompareSortKey('$12.50').num < parseCompareSortKey('$40').num);
});

test('prepareSpec: the secure box keeps only a valid public key, drops actions and cannot sit in a group', () => {
  const key = 'age1' + 'q'.repeat(58);
  const ok = prepareSpec({ type: 'secure', recipient: ` ${key} `, note: 'for Sam', actions: [{ label: 'x', prompt: 'y' }] });
  assert.equal(ok.ok, true);
  assert.equal(ok.normalized.title, 'Secure Text Transfer');
  assert.equal(ok.normalized.recipient, key);
  assert.deepEqual(ok.normalized.actions, []);
  assert.equal(prepareSpec({ type: 'secure', recipient: 'age1plugin1abc' }).normalized.recipient, '');
  assert.equal(prepareSpec({ type: 'secure', recipient: 42, note: 7 }).normalized.recipient, '');
  const grouped = prepareSpec({ type: 'group', items: [{ type: 'secure' }, { type: 'metric', items: [{ label: 'a', value: '1' }] }] });
  assert.equal(grouped.normalized.items.length, 1);
  assert.equal(grouped.skipped, 1);
});

test('prepareSpec: compare actions keep optional column mapping', () => {
  const res = prepareSpec({
    type: 'compare',
    title: 'Pick a label',
    columns: [{ label: 'Agent Guidance', badge: 'Pick', highlight: true }, { label: 'Host Context' }],
    rows: [{ feature: 'Tone', values: ['Helpful', 'Technical'] }],
    actions: [
      { label: 'Use Agent Guidance', prompt: 'Go with Agent Guidance.', column: 0 },
      { label: 'Use Host Context', prompt: 'Go with Host Context.', column: 'Host Context' },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.normalized.actions.length, 2);
  assert.equal(res.normalized.actions[0].column, 0);
  assert.equal(res.normalized.actions[1].column, 'Host Context');
});

test('map-tiles: validates coordinates, builds keyless Esri/OSM URLs, caches to memory & disk, and rejects invalid images', async () => {
  const { normalizeTileRequest, tileUrls, fetchMapTile, clearMapTileCache } = require('../lib/map-tiles.ts');
  clearMapTileCache();

  assert.deepEqual(normalizeTileRequest({ theme: 'dark', z: 4, x: 8, y: 5 }), { theme: 'dark', z: 4, x: 8, y: 5 });
  assert.equal(normalizeTileRequest({ theme: 'evil', z: 4, x: 8, y: 5 }), null);
  assert.equal(normalizeTileRequest({ theme: 'dark', z: 2, x: 4, y: 1 }), null);
  assert.equal(normalizeTileRequest({ theme: 'light', z: -1, x: 0, y: 0 }), null);
  assert.equal(normalizeTileRequest({ theme: 'light', z: 1.5, x: 0, y: 0 }), null);

  const urls = tileUrls(4, 8, 5);
  assert.equal(urls[0], 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/4/5/8');
  assert.equal(urls[1], 'https://tile.openstreetmap.org/4/8/5.png');

  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-map-tiles-'));
  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    return {
      ok: true,
      headers: { get: () => 'image/png' },
      arrayBuffer: async () => fakePng.buffer.slice(fakePng.byteOffset, fakePng.byteOffset + fakePng.byteLength),
    };
  };

  try {
    const first = await fetchMapTile({ theme: 'dark', z: 4, x: 8, y: 5 }, { cacheDir, fetchImpl: mockFetch });
    assert.equal(first.ok, true);
    assert.ok(first.dataUrl.startsWith('data:image/png;base64,'));
    assert.equal(calls, 1);

    const second = await fetchMapTile({ theme: 'dark', z: 4, x: 8, y: 5 }, { cacheDir, fetchImpl: mockFetch });
    assert.equal(second.ok, true);
    assert.equal(second.dataUrl, first.dataUrl);
    assert.equal(calls, 1);

    clearMapTileCache();
    await new Promise((r) => setTimeout(r, 40));
    const third = await fetchMapTile({ theme: 'dark', z: 4, x: 8, y: 5 }, { cacheDir, fetchImpl: mockFetch });
    assert.equal(third.ok, true);
    assert.equal(third.dataUrl, first.dataUrl);
    assert.equal(calls, 1);

    const badBuf = Buffer.from('not-a-png');
    const badFetch = async () => ({
      ok: true,
      headers: { get: () => 'image/png' },
      arrayBuffer: async () => badBuf.buffer.slice(badBuf.byteOffset, badBuf.byteOffset + badBuf.byteLength),
    });
    const bad = await fetchMapTile({ theme: 'light', z: 3, x: 1, y: 1 }, { cacheDir, fetchImpl: badFetch });
    assert.equal(bad.ok, false);
  } finally {
    clearMapTileCache();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('prepareSpec: supports executive chart variants (stacked, waterfall, dumbbell) and annotations', () => {
  const stacked = prepareSpec({
    type: 'chart',
    variant: 'stacked',
    title: 'Addressable market',
    headline: '$23.2B',
    delta: '+24% Est.',
    deltaTrend: 'info',
    badge: '23–28E',
    forecastFrom: 4,
    prefix: '$',
    unit: 'B',
    labels: ['23', '24', '25', '26', '27E', '28E'],
    series: [
      { name: 'Enterprise', values: [3.2, 4.4, 5.8, 7.2, 8.8, 10.6] },
      { name: 'Mid-market', values: [2.6, 3.2, 4.1, 5.0, 5.9, 6.9] },
      { name: 'Edge', values: [1.8, 2.4, 3.1, 3.8, 4.3, 5.7] },
    ],
  });
  assert.equal(stacked.ok, true);
  assert.equal(stacked.normalized.variant, 'stacked');
  assert.equal(stacked.normalized.headline, '$23.2B');
  assert.equal(stacked.normalized.forecastFrom, 4);
  assert.equal(stacked.normalized.badge, '23–28E');

  const waterfall = prepareSpec({
    type: 'chart',
    variant: 'waterfall',
    title: 'Margin bridge',
    headline: '18.4%',
    delta: '+4.6pp',
    unit: '%',
    data: [
      { label: 'FY25', value: 18.4, kind: 'baseline' },
      { label: 'Price', value: 4.2, kind: 'delta' },
      { label: 'R&D', value: -1.9, kind: 'delta' },
      { label: 'FY26', kind: 'total' },
    ],
  });
  assert.equal(waterfall.ok, true);
  assert.equal(waterfall.normalized.variant, 'waterfall');
  assert.equal(waterfall.normalized.waterfallSteps.length, 4);
  assert.equal(waterfall.normalized.waterfallSteps[0].kind, 'baseline');
  assert.equal(waterfall.normalized.waterfallSteps[3].kind, 'total');

  const dumbbell = prepareSpec({
    type: 'chart',
    variant: 'dumbbell',
    title: 'Platform modernization',
    data: [
      { label: 'p95 latency', before: 410, after: 82, unit: 'ms', delta: '-80%', positive: true },
      { label: 'Throughput', before: 240, after: 2100, beforeLabel: '240/s', afterLabel: '2.1k/s', delta: '9×', positive: true },
      { label: 'Broken row', before: 'bad', after: 10 },
    ],
  });
  assert.equal(dumbbell.ok, true);
  assert.equal(dumbbell.skipped, 1);
  assert.equal(dumbbell.normalized.dumbbellRows.length, 2);

  const annotatedLine = prepareSpec({
    type: 'chart',
    variant: 'line',
    title: 'Inference latency',
    headline: '42 ms',
    delta: '-77%',
    deltaTrend: 'up',
    target: { value: 50, label: '50 ms SLA target' },
    annotations: [{ index: 3, label: 'Rust kernel shipped' }],
    labels: ['v1.0', 'v1.4', 'v1.8', 'v2.0', 'v2.6'],
    series: [{ name: 'p95', values: [182, 160, 146, 84, 42] }],
  });
  assert.equal(annotatedLine.ok, true);
  assert.equal(annotatedLine.normalized.target.value, 50);
  assert.equal(annotatedLine.normalized.annotations.length, 1);
});
