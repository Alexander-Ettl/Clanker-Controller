'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const {
  extractFencedUiBlocks,
  normalizeUiExportInput,
  resolveUiExportAssets,
  buildStandaloneHtml,
  exportUiBlockContent,
  exportUiBlockToFile,
} = require('../lib/clanker-ui-export.ts');
const { runCli } = require('../lib/clanker-ctl.ts');

const SAMPLE_CALC_SPEC = {
  type: 'group',
  layout: 'grid',
  title: 'Hardware Unit Economics',
  subtitle: 'BOM & margin simulator',
  state: { price: 149, bom: 42, units: 5000 },
  items: [
    {
      type: 'calc',
      title: 'Assumptions',
      inputs: [
        { name: 'price', label: 'ASP', min: 50, max: 350, step: 5, value: 149, prefix: '$' },
        { name: 'bom', label: 'BOM Cost', min: 15, max: 150, step: 1, value: 42, prefix: '$' },
        { name: 'units', label: 'Annual Units', min: 500, max: 25000, step: 500, value: 5000 },
      ],
      outputs: [
        { label: 'Gross Margin', expr: '(price - bom) / price * 100', unit: '%', decimals: 1, highlight: true },
        { label: 'Gross Profit', expr: '(price - bom) * units', prefix: '$', decimals: 0 },
      ],
    },
    {
      type: 'metric',
      title: 'Unit Summary',
      items: [
        { label: 'Unit Contribution', expr: 'price - bom', prefix: '$', decimals: 0 },
        { label: 'Annual Revenue', expr: 'price * units', prefix: '$', decimals: 0 },
      ],
    },
  ],
};

const SAMPLE_WIDGET_CODE = [
  '<style>.demo-val{font-weight:700;color:var(--accent);}</style>',
  '<div class="ck-stack">',
  '  <div class="ck-kpis"><div class="ck-kpi"><div class="ck-kpi-label">Margin</div><div class="ck-kpi-val demo-val" id="m">72%</div></div></div>',
  '  <svg viewBox="0 0 200 60" width="200" height="60"><rect x="4" y="10" width="120" height="36" rx="6" fill="var(--accent)"/></svg>',
  '</div>',
  '<script>document.getElementById("m").textContent="71.8%";</script>',
].join('\n');

test('extractFencedUiBlocks parses multiple clanker-ui and clanker-widget blocks from Markdown', () => {
  const md = [
    'Intro text',
    '',
    '```clanker-ui',
    JSON.stringify({ type: 'metric', title: 'First', items: [{ label: 'A', value: '1' }] }),
    '```',
    '',
    '````clanker-widget title="Unit Simulator"',
    SAMPLE_WIDGET_CODE,
    '````',
  ].join('\n');

  const blocks = extractFencedUiBlocks(md);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].kind, 'ui');
  assert.equal(blocks[1].kind, 'widget');
  assert.equal(blocks[1].title, 'Unit Simulator');
  assert.match(blocks[1].raw, /demo-val/);

  const first = normalizeUiExportInput(md, { blockIndex: 0 });
  assert.equal(first.kind, 'ui');
  assert.equal(first.title, 'First');

  const last = normalizeUiExportInput(md, { blockIndex: -1 });
  assert.equal(last.kind, 'widget');
  assert.equal(last.title, 'Unit Simulator');
  assert.equal(last.defaultFileBase, 'Unit-Simulator');
});

test('refuses to export Secure Transfer blocks', () => {
  assert.throws(
    () => normalizeUiExportInput(JSON.stringify({ type: 'secure', title: 'Secret' })),
    /Secure Transfer blocks cannot be exported/,
  );
  assert.throws(
    () => exportUiBlockContent(JSON.stringify({ type: 'secure' }), { format: 'html' }),
    /Secure Transfer blocks cannot be exported/,
  );
});

test('buildStandaloneHtml produces self-contained offline HTML for clanker-ui JSON specs and escapes </script>', () => {
  const trickySpec = {
    ...SAMPLE_CALC_SPEC,
    subtitle: 'Safe </script><script>alert(1)</script> check',
  };
  const assets = resolveUiExportAssets();
  assert.equal(assets.hasCss, true, 'clanker-ui-blocks.css exists');
  assert.equal(assets.hasRuntimeJs, true, 'compiled clanker-ui-blocks.js exists');

  const html = buildStandaloneHtml(JSON.stringify(trickySpec), { theme: 'dark' });
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
  assert.match(html, /<body class="vscode-dark">/);
  assert.match(html, /id="clanker-ui-spec" type="application\/json"/);
  assert.match(html, /id="clanker-toggle-theme"/);
  assert.match(html, /id="clanker-download-svg"/);
  assert.equal(html.includes('</script><script>alert(1)</script>'), false, 'embedded JSON must escape </script>');
  assert.match(html, /\\u003c\/script\\u003e/);
});

test('buildStandaloneHtml produces self-contained offline HTML for clanker-widget blocks with kit CSS and clanker API shim', () => {
  const widgetJson = JSON.stringify({
    type: 'widget',
    title: 'Margin Lab',
    code: SAMPLE_WIDGET_CODE + '\n<script>const x = "</script>";</script>',
    note: 'Interactive offline demo',
  });
  const html = buildStandaloneHtml(widgetJson, { theme: 'light' });
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<body class="vscode-light">/);
  assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
  assert.match(html, /\.ck-kpis\{/);
  assert.match(html, /window\.clanker=\{/);
  assert.match(html, /id="clanker-widget-root"/);
  assert.match(html, /Margin Lab/);
  assert.match(html, /Interactive offline demo/);
  assert.equal(html.includes('const x = "</script>"'), false, 'script closing tags inside widget JS must be escaped');
});

test('exportUiBlockContent supports json and markdown code block exports', () => {
  const jsonOut = exportUiBlockContent(JSON.stringify(SAMPLE_CALC_SPEC), { format: 'json' });
  assert.equal(jsonOut.extension, 'json');
  assert.equal(jsonOut.suggestedName, 'Hardware-Unit-Economics.json');
  assert.deepEqual(JSON.parse(jsonOut.content), SAMPLE_CALC_SPEC);

  const mdOut = exportUiBlockContent(JSON.stringify({ type: 'widget', title: 'Margin Lab', code: SAMPLE_WIDGET_CODE }), { format: 'markdown' });
  assert.equal(mdOut.extension, 'md');
  assert.equal(mdOut.suggestedName, 'Margin-Lab.md');
  assert.match(mdOut.content, /^```clanker-widget title="Margin Lab"\n/);
  assert.match(mdOut.content, /demo-val/);
});

test('clanker-ctl ui export and ui assets work locally with zero daemon or token', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ui-export-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const run = async (argv: string[], stdinText?: string) => {
    let out = '';
    let err = '';
    const stdin = stdinText !== undefined ? Readable.from([stdinText]) : Readable.from([]);
    (stdin as any).isTTY = stdinText === undefined;
    const code = await runCli(argv, {
      env: {},
      stdout: { write: (s: string) => { out += s; return true; } } as any,
      stderr: { write: (s: string) => { err += s; return true; } } as any,
      stdin,
    });
    return { code, out, err };
  };

  // 1. ui assets
  const assetsRes = await run(['ui', 'assets']);
  assert.equal(assetsRes.code, 0);
  const assetsJson = JSON.parse(assetsRes.out);
  assert.equal(assetsJson.ok, true);
  assert.equal(assetsJson.result.hasCss, true);
  assert.equal(assetsJson.result.hasRuntimeJs, true);

  // 2. Export clanker-ui JSON file -> standalone HTML
  const specFile = path.join(tmpDir, 'spec.json');
  const htmlOut = path.join(tmpDir, 'simulator.html');
  fs.writeFileSync(specFile, JSON.stringify(SAMPLE_CALC_SPEC), 'utf8');
  const exp1 = await run(['ui', 'export', '--in', specFile, '--out', htmlOut]);
  assert.equal(exp1.code, 0, exp1.out + exp1.err);
  const exp1Json = JSON.parse(exp1.out);
  assert.equal(exp1Json.ok, true);
  assert.equal(exp1Json.result.format, 'html');
  assert.equal(exp1Json.result.kind, 'ui');
  assert.ok(fs.existsSync(htmlOut));
  assert.ok(fs.readFileSync(htmlOut, 'utf8').includes('Hardware Unit Economics'));

  // 3. Pipe clanker-widget on stdin -> standalone HTML
  const widgetHtmlOut = path.join(tmpDir, 'widget.html');
  const exp2 = await run(['ui', 'export', '--out', widgetHtmlOut, '--stdin', '--kind', 'widget', '--title', 'Sales Margin'], SAMPLE_WIDGET_CODE);
  assert.equal(exp2.code, 0, exp2.out + exp2.err);
  const exp2Json = JSON.parse(exp2.out);
  assert.equal(exp2Json.ok, true);
  assert.equal(exp2Json.result.kind, 'widget');
  assert.equal(exp2Json.result.title, 'Sales Margin');
  assert.ok(fs.readFileSync(widgetHtmlOut, 'utf8').includes('Sales Margin'));

  // 4. Direct helper exportUiBlockToFile infers format from .json extension
  const jsonCopy = path.join(tmpDir, 'copy.json');
  const resCopy = exportUiBlockToFile(JSON.stringify(SAMPLE_CALC_SPEC), jsonCopy);
  assert.equal(resCopy.format, 'json');
  assert.deepEqual(JSON.parse(fs.readFileSync(jsonCopy, 'utf8')), SAMPLE_CALC_SPEC);

  // 5. Works even on a fresh source checkout before build:webview runs (strips clanker-ui-blocks.ts on the fly)
  const emptyBuildDir = path.join(tmpDir, 'no-webview-build');
  fs.mkdirSync(emptyBuildDir, { recursive: true });
  const unbuiltAssets = resolveUiExportAssets({ env: { ...process.env, CLANKER_WEBVIEW_OUT: emptyBuildDir } });
  assert.equal(unbuiltAssets.hasRuntimeJs, true);
  const unbuiltHtml = buildStandaloneHtml(JSON.stringify(SAMPLE_CALC_SPEC), {
    env: { ...process.env, CLANKER_WEBVIEW_OUT: emptyBuildDir },
  });
  assert.match(unbuiltHtml, /ClankerUiBlocks/);
  assert.match(unbuiltHtml, /Hardware Unit Economics/);
});
