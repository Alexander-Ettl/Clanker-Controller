import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const mediaDir = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review/cad-2d-v1', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

// 1. Gerber test board:
//    - Two overlapping G36/G37 contours (one CCW, one CW) -> must UNION (no XOR hole at overlap!)
//    - Two overlapping flashed SMD pads -> must UNION (no XOR hole!)
//    - One holed via pad (2.4mm OD, 1.0mm ID) -> center hole must stay hollow!
//    - %LPC* clear cutout punched into copper pour, followed by %LPD* dark island inside clear cutout!
const gerberTest = [
  '%TF.FileFunction,Copper,L1,Top*%',
  '%FSLAX46Y46*%',
  '%MOMM*%',
  '%LPD*%',
  '%TA.AperFunction,SMDPad,CuDef*%',
  '%ADD10R,8.000000X6.000000*%',
  '%TD*%',
  '%TA.AperFunction,ViaPad*%',
  '%ADD11C,3.600000X1.600000*%',
  '%TD*%',
  '%TA.AperFunction,Conductor*%',
  '%ADD12C,1.200000*%',
  '%TD*%',
  '%ADD13C,6.000000*%',
  '%ADD14C,2.200000*%',
  // Overlapping G36/G37 contours: left rect [0..14, 0..14] CCW, right rect [8..22, 0..14] CW (opposite winding!)
  // Overlap region is x=[8..14], y=[0..14]; center is (11, 7).
  'G36*',
  'X0Y0D02*G01*X14000000Y0D01*X14000000Y14000000D01*X0Y14000000D01*X0Y0D01*',
  'X8000000Y0D02*G01*X8000000Y14000000D01*X22000000Y14000000D01*X22000000Y0D01*X8000000Y0D01*',
  'G37*',
  // Separate copper pour on right [28..44, 0..14] where we punch a %LPC* clear hole at (36, 7) and place a dark island at (36, 7)
  'G36*',
  'X28000000Y0D02*G01*X44000000Y0D01*X44000000Y14000000D01*X28000000Y14000000D01*X28000000Y0D01*',
  'G37*',
  // Clear circle r=3 at (36, 7) -> clears ring around (36, 7)
  '%LPC*%',
  'D13*X36000000Y7000000D03*',
  // Dark island r=1.1 at (36, 7) -> fills center back in!
  '%LPD*%',
  'D14*X36000000Y7000000D03*',
  // Two overlapping SMD pads centered at (8, 22) and (13, 22) -> overlap center at (10.5, 22)
  'D10*X8000000Y22000000D03*',
  'D10*X13000000Y22000000D03*',
  // Holed via pad centered at (25, 22) -> hole at (25, 22), ring copper at (26.3, 22)
  'D11*X25000000Y22000000D03*',
  // Conductor trace connecting (13, 22) down around the via to (36, 17) so it doesn't paint over the via drill hole
  'D12*X13000000Y22000000D02*G01*X19000000Y22000000D01*X22000000Y18000000D01*X36000000Y18000000D01*',
  'M02*',
].join('\n');

// 2. Large-coordinate civil DXF centered around (500000, 4800000) mm
const largeCoordDxf = [
  '0', 'SECTION', '2', 'TABLES',
  '0', 'TABLE', '2', 'LAYER',
  '0', 'LAYER', '2', 'SURVEY_GRID', '62', '4',
  '0', 'LAYER', '2', 'MONUMENT', '62', '1',
  '0', 'ENDTAB', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LWPOLYLINE', '8', 'SURVEY_GRID', '70', '1',
  '10', '499999.0', '20', '4799999.0',
  '10', '500001.0', '20', '4799999.0',
  '10', '500001.0', '20', '4800001.0',
  '10', '499999.0', '20', '4800001.0',
  '0', 'LINE', '8', 'MONUMENT', '10', '499999.5', '20', '4799999.5', '11', '500000.5', '21', '4800000.5',
  '0', 'LINE', '8', 'MONUMENT', '10', '499999.5', '20', '4800000.5', '11', '500000.5', '21', '4799999.5',
  '0', 'ENDSEC', '0', 'EOF',
].join('\n');

const styleCss = fs.readFileSync(path.join(mediaDir, 'style.css'), 'utf8');
const cadCss = fs.readFileSync(path.join(mediaDir, 'attachment-docs.css'), 'utf8');

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 640 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (err) => { errors.push(err.message); console.error('PAGEERROR:', err); });

  const origin = 'http://127.0.0.1';
  const virtualFiles = {
    '/gerber-test.gtl': gerberTest,
    '/large-coord.dxf': largeCoordDxf,
  };
  await page.route(`${origin}/**`, async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/' || pathname === '/index.html') {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    ${styleCss}
    ${cadCss}
    body { margin: 0; padding: 16px; background: #0e1017; font-family: Inter, system-ui, sans-serif; }
    #host { width: 640px; height: 400px; position: relative; }
    .cad-viewport { width: 640px; height: 400px; }
    .cad-stage { height: 356px; }
  </style>
</head>
<body>
  <div id="host"></div>
  <script src="/cad-parsers.js"></script>
  <script src="/cad-viewer.js"></script>
</body>
</html>`,
      });
      return;
    }
    if (virtualFiles[pathname]) {
      await route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: virtualFiles[pathname] });
      return;
    }
    const fp = path.join(mediaDir, pathname.slice(1));
    if (fs.existsSync(fp)) {
      const ext = path.extname(fp);
      const ct = ext === '.js' ? 'application/javascript; charset=utf-8' : ext === '.css' ? 'text/css; charset=utf-8' : 'application/octet-stream';
      await route.fulfill({ status: 200, contentType: ct, body: fs.readFileSync(fp) });
      return;
    }
    await route.fulfill({ status: 404, body: 'not found' });
  });

  await page.goto(`${origin}/`);

  // --- TEST 1: Pixel correctness for Gerber union, holed vias, and %LPC* dark->clear->dark ---
  const gerberResults = await page.evaluate(async () => {
    const host = document.getElementById('host');
    host.innerHTML = '';
    const vp = window.cadViewer.createViewport({ uri: 'http://127.0.0.1/gerber-test.gtl', name: 'gerber-test.gtl' });
    host.appendChild(vp.element);
    const scene = await vp.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    const canvas = vp.element.querySelector('canvas.cad-canvas');
    const overlay = vp.element.querySelector('canvas.cad-overlay');
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const view = window.cadViewer._internal.compute2DView(scene, vp.state, Math.round(rect.width), Math.round(rect.height));
    const ctx = canvas.getContext('2d');

    const sampleWorld = (wx, wy) => {
      const [sx, sy] = view.toScreen(wx, wy);
      const px = Math.round(sx * dpr);
      const py = Math.round(sy * dpr);
      const d = ctx.getImageData(px, py, 1, 1).data;
      return [d[0], d[1], d[2], d[3]];
    };
    const colorDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

    const bgNearVia = sampleWorld(30.3, 22.3); // local background near via, off integer grid lines
    const bgNearPour = sampleWorld(25.3, 7.3); // local background between pours, off integer grid lines
    const pourOverlap = sampleWorld(11, 7); // overlap of opposite-winding G36/G37 contours
    const padOverlap = sampleWorld(10.5, 22); // overlap of two flashed SMD pads
    const viaCenter = sampleWorld(25.2, 22.2); // hollow interior of via pad (slightly off x=25 grid line)
    const viaRing = sampleWorld(26.3, 22); // copper annular ring of via pad
    const clearRing = sampleWorld(38.1, 7.2); // inside %LPC* clear circle (r=3 around 36,7), outside dark island (r=1.1)
    const darkIsland = sampleWorld(36, 7); // %LPD* dark island inside %LPC* clear zone
    const rightPour = sampleWorld(42, 7); // solid copper pour outside clear circle

    // Verify hover moves trigger ZERO static redraws!
    const statsBeforeHover = vp.get2DStats();
    for (let i = 0; i < 20; i++) {
      const wx = 2 + i * 2;
      const wy = i % 2 === 0 ? 7 : 22;
      const [sx, sy] = view.toScreen(wx, wy);
      canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: rect.left + sx, clientY: rect.top + sy, bubbles: true }));
      await new Promise((r) => requestAnimationFrame(r));
    }
    const statsAfterHover = vp.get2DStats();

    // Hover over SMD pad so we can capture a screenshot with hover highlight + coordinate pill
    const [padSx, padSy] = view.toScreen(10.5, 22);
    canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: rect.left + padSx, clientY: rect.top + padSy, bubbles: true }));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const statsAfterPadHover = vp.get2DStats();

    // Check overlay canvas actually drew non-transparent pixels
    const ovData = overlay.getContext('2d').getImageData(0, 0, overlay.width, overlay.height).data;
    let overlayNonZeroAlpha = 0;
    for (let i = 3; i < ovData.length; i += 4) if (ovData[i] > 20) overlayNonZeroAlpha++;

    // Verify BVH picking: interior of SMD pad (10.5, 22) picks SMD Pads part, interior of copper pour picks Copper Pour
    const pickedPad = window.cadViewer._internal.pick2DPartAt(scene, vp.state, view, padSx, padSy);
    const [pourSx, pourSy] = view.toScreen(11, 7);
    const pickedPour = window.cadViewer._internal.pick2DPartAt(scene, vp.state, view, pourSx, pourSy);

    return {
      pourOverlapDist: colorDist(pourOverlap, bgNearPour),
      padOverlapDist: colorDist(padOverlap, bgNearVia),
      viaCenterDist: colorDist(viaCenter, bgNearVia),
      viaRingDist: colorDist(viaRing, bgNearVia),
      clearRingDist: colorDist(clearRing, bgNearPour),
      darkIslandDist: colorDist(darkIsland, bgNearPour),
      rightPourDist: colorDist(rightPour, bgNearPour),
      statsBeforeHover,
      statsAfterHover,
      statsAfterPadHover,
      overlayNonZeroAlpha,
      pickedPadName: scene.parts[pickedPad]?.name || '',
      pickedPourName: scene.parts[pickedPour]?.name || '',
    };
  });

  // Capture tightly cropped screenshot of the Gerber test stage (shows union pours, union pads, holed via, %LPC* dark->clear->dark, hover pill)
  await page.locator('.cad-stage').screenshot({ path: path.join(outDir, 'gerber-parity-hover.png') });

  assert.ok(gerberResults.pourOverlapDist > 45, `G36/G37 opposite-winding overlap must be filled (dist=${gerberResults.pourOverlapDist.toFixed(1)})`);
  assert.ok(gerberResults.padOverlapDist > 45, `Overlapping flashed SMD pads must be filled without XOR hole (dist=${gerberResults.padOverlapDist.toFixed(1)})`);
  assert.ok(gerberResults.viaCenterDist < 18, `Holed via center must remain hollow background (dist=${gerberResults.viaCenterDist.toFixed(1)})`);
  assert.ok(gerberResults.viaRingDist > 45, `Holed via annular ring must be copper (dist=${gerberResults.viaRingDist.toFixed(1)})`);
  assert.ok(gerberResults.clearRingDist < 18, `%LPC* clear circle must subtract copper pour (dist=${gerberResults.clearRingDist.toFixed(1)})`);
  assert.ok(gerberResults.darkIslandDist > 45, `%LPD* dark island after %LPC* must restore copper (dist=${gerberResults.darkIslandDist.toFixed(1)})`);
  assert.ok(gerberResults.rightPourDist > 45, `Copper pour outside clear circle must remain copper (dist=${gerberResults.rightPourDist.toFixed(1)})`);
  assert.equal(gerberResults.statsBeforeHover.staticDraws, 1, 'initial render performs 1 static draw');
  assert.equal(gerberResults.statsAfterHover.staticDraws, 1, '20 hover moves perform 0 additional static draws');
  assert.equal(gerberResults.statsAfterPadHover.staticDraws, 1, 'pad hover highlight performs 0 static draws');
  assert.ok(gerberResults.overlayNonZeroAlpha > 200, `overlay canvas rendered hover highlight + readout (${gerberResults.overlayNonZeroAlpha} px)`);
  assert.equal(gerberResults.pickedPadName, 'SMD Pads', 'BVH interior fill pick hits SMD Pads');
  assert.equal(gerberResults.pickedPourName, 'Copper Pour', 'BVH interior fill pick hits Copper Pour');

  // --- TEST 2: Large-coordinate civil DXF (x=500,000, y=4,800,000) at 40x zoom + last-vertex snap ---
  const largeCoordResults = await page.evaluate(async () => {
    const host = document.getElementById('host');
    host.innerHTML = '';
    const vp = window.cadViewer.createViewport({ uri: 'http://127.0.0.1/large-coord.dxf', name: 'large-coord.dxf' });
    host.appendChild(vp.element);
    const scene = await vp.ready;
    vp.state.zoom = 16;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    const canvas = vp.element.querySelector('canvas.cad-canvas');
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const view = window.cadViewer._internal.compute2DView(scene, vp.state, Math.round(rect.width), Math.round(rect.height));
    const ctx = canvas.getContext('2d');
    const [cx, cy] = view.toScreen(500000.0, 4800000.0);
    const px = Math.round(cx * dpr), py = Math.round(cy * dpr);
    const centerPx = Array.from(ctx.getImageData(px, py, 1, 1).data);
    const bgPx = Array.from(ctx.getImageData(px + 20, py, 1, 1).data);
    const dist = Math.hypot(centerPx[0] - bgPx[0], centerPx[1] - bgPx[1], centerPx[2] - bgPx[2]);

    const [cornerSx, cornerSy] = view.toScreen(500000.5, 4800000.5);
    const snap = window.cadViewer._internal.find2DSnap(scene, vp.state, view, cornerSx + 1, cornerSy - 1);
    const picked = window.cadViewer._internal.pick2DPartAt(scene, vp.state, view, cx, cy);

    // Also test last-vertex snap on an 18-point polyline (18 % floor(18/4) !== 0!)
    const pts18 = Array.from({ length: 18 }, (_, i) => [i * 10, i === 17 ? 50 : 0]);
    const polyScene = {
      mode: '2d',
      format: 'DXF',
      unit: 'mm',
      parts: [{ id: 'p0', name: 'POLY', color: '#38bdf8' }],
      edges: [{ part: 0, color: '#38bdf8', points: pts18 }],
      fills: [],
      points: [],
      texts: [],
      cadFeatures: { faces: [], circles: [] },
      bounds: { min: [0, 0, 0], max: [170, 50, 0], size: [170, 50, 0], center: [85, 25, 0], radius: 90 },
    };
    const polyState = { zoom: 1, panX: 0, panY: 0, hiddenParts: new Set(), selectedParts: new Set() };
    const polyView = window.cadViewer._internal.compute2DView(polyScene, polyState, 640, 356);
    const [lastSx, lastSy] = polyView.toScreen(170, 50);
    const lastSnap = window.cadViewer._internal.find2DSnap(polyScene, polyState, polyView, lastSx + 2, lastSy - 1);

    vp.dispose();
    return {
      centerCrossDist: dist,
      snapWx: snap?.wx,
      snapWy: snap?.wy,
      pickedName: scene.parts[picked]?.name || '',
      lastSnapWx: lastSnap?.wx,
      lastSnapWy: lastSnap?.wy,
    };
  });

  assert.ok(largeCoordResults.centerCrossDist > 40, `large-coordinate (500k, 4.8M) cross renders crisply at center (dist=${largeCoordResults.centerCrossDist.toFixed(1)})`);
  assert.ok(Math.abs(largeCoordResults.snapWx - 500000.5) < 1e-6 && Math.abs(largeCoordResults.snapWy - 4800000.5) < 1e-6, 'snaps accurately at 500k/4.8M coords');
  assert.equal(largeCoordResults.pickedName, 'MONUMENT', 'BVH pick works accurately at 500k/4.8M coords');
  assert.equal(largeCoordResults.lastSnapWx, 170, 'snaps to final vertex of 18-point polyline');
  assert.equal(largeCoordResults.lastSnapWy, 50, 'snaps to final vertex Y of 18-point polyline');

  // --- TEST 3: Dense 20,000-entity PCB benchmark (compile + 1x pan/zoom + 8x pan/zoom + BVH pick/snap) ---
  const bench = await page.evaluate(() => {
    const edges = [];
    const fills = [];
    const circles = [];
    const parts = [
      { id: 'p0', name: 'Top Copper', color: '#e05a3a' },
      { id: 'p1', name: 'Bottom Copper', color: '#3b82f6' },
      { id: 'p2', name: 'SMD Pads', color: '#f59e0b' },
      { id: 'p3', name: 'Via Pads', color: '#10b981' },
    ];
    // 12,000 traces across 100x80mm board
    for (let i = 0; i < 12000; i++) {
      const gx = (i % 120) * 0.8 + 1;
      const gy = Math.floor(i / 120) * 0.78 + 1;
      const part = i & 1;
      edges.push({
        part,
        color: parts[part].color,
        width: 0.18,
        points: [[gx, gy], [gx + 0.55, gy], [gx + 0.7, gy + 0.25]],
      });
    }
    // 6,000 single-ring SMD pads
    for (let i = 0; i < 6000; i++) {
      const x = (i % 100) * 0.96 + 2;
      const y = Math.floor(i / 100) * 1.25 + 2;
      const hw = 0.28, hh = 0.18;
      fills.push({
        part: 2,
        color: parts[2].color,
        opacity: 0.85,
        rings: [[[x - hw, y - hh], [x + hw, y - hh], [x + hw, y + hh], [x - hw, y + hh]]],
      });
    }
    // 2,000 holed via pads (2 rings each -> tests sweep-line AABB-disjoint evenodd packer!)
    const segs = 12;
    for (let i = 0; i < 2000; i++) {
      const x = (i % 50) * 1.9 + 2.5;
      const y = Math.floor(i / 50) * 1.9 + 2.5;
      const outer = [], inner = [];
      for (let k = 0; k < segs; k++) {
        const a = (k / segs) * Math.PI * 2;
        outer.push([x + Math.cos(a) * 0.35, y + Math.sin(a) * 0.35]);
        inner.push([x + Math.cos(a) * 0.15, y + Math.sin(a) * 0.15]);
      }
      fills.push({ part: 3, color: parts[3].color, opacity: 0.9, rings: [outer, inner] });
      circles.push({ center: [x, y, 0], diameter: 0.7, part: 3 });
    }

    const scene = {
      mode: '2d',
      format: 'GERBER',
      unit: 'mm',
      parts,
      edges,
      fills,
      points: [],
      texts: [],
      cadFeatures: { faces: [], circles },
      bounds: { min: [0, 0, 0], max: [100, 80, 0], size: [100, 80, 0], center: [50, 40, 0], radius: 64 },
    };

    const tComp0 = performance.now();
    const compiled = window.cadViewer._internal.compile2DScene(scene);
    const compileMs = performance.now() - tComp0;

    let fillBatchCount = 0, edgeBatchCount = 0;
    for (const ch of compiled.chunks) {
      fillBatchCount += ch.fillBatches.length;
      edgeBatchCount += ch.edgeBatches.length;
    }

    const canvas = document.createElement('canvas');
    const state = { zoom: 1, panX: 0, panY: 0, hiddenParts: new Set(), selectedParts: new Set(), measurements: [], regions: [] };
    // Warm up
    window.cadViewer._internal.render2DStatic(canvas, scene, state, 960, 600, 2, { light: false });

    const runFrames = (zoom, count) => {
      const times = [];
      state.zoom = zoom;
      for (let i = 0; i < count; i++) {
        state.panX = (i - count / 2) * 6;
        state.panY = ((i % 5) - 2) * 4;
        const t0 = performance.now();
        window.cadViewer._internal.render2DStatic(canvas, scene, state, 960, 600, 2, { light: false });
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      return {
        median: Number(times[Math.floor(times.length / 2)].toFixed(2)),
        p95: Number(times[Math.min(times.length - 1, Math.floor(times.length * 0.95))].toFixed(2)),
      };
    };

    const fit1x = runFrames(1, 25);
    const zoom8x = runFrames(8, 25);

    // Build BVH & time 100 pick + snap queries
    const tBvh0 = performance.now();
    window.cadViewer._internal.get2DSpatialIndex(scene);
    const bvhBuildMs = performance.now() - tBvh0;

    state.zoom = 2; state.panX = 0; state.panY = 0;
    const view = window.cadViewer._internal.compute2DView(scene, state, 960, 600);
    const pickTimes = [];
    let pickHits = 0, snapHits = 0;
    for (let i = 0; i < 100; i++) {
      const sx = 200 + (i % 10) * 50;
      const sy = 100 + Math.floor(i / 10) * 40;
      const t0 = performance.now();
      if (window.cadViewer._internal.pick2DPartAt(scene, state, view, sx, sy) >= 0) pickHits++;
      if (window.cadViewer._internal.find2DSnap(scene, state, view, sx, sy)) snapHits++;
      pickTimes.push(performance.now() - t0);
    }
    pickTimes.sort((a, b) => a - b);

    // Render one nice zoomed-in snapshot of the 20k PCB onto #host so we can visually inspect it
    const host = document.getElementById('host');
    host.innerHTML = '';
    canvas.style.width = '640px';
    canvas.style.height = '356px';
    state.zoom = 3.2; state.panX = 0; state.panY = 0;
    window.cadViewer._internal.render2DStatic(canvas, scene, state, 640, 356, 2, { light: false });
    host.appendChild(canvas);

    return {
      entities: edges.length + fills.length,
      chunks: compiled.chunks.length,
      fillBatchCount,
      edgeBatchCount,
      compileMs: Number(compileMs.toFixed(1)),
      bvhBuildMs: Number(bvhBuildMs.toFixed(1)),
      fit1x,
      zoom8x,
      queryMedianMs: Number(pickTimes[50].toFixed(3)),
      pickHits,
      snapHits,
    };
  });

  await page.locator('#host canvas').screenshot({ path: path.join(outDir, 'dense-20k-pcb-zoom.png') });

  assert.ok(bench.chunks > 1, `20k-entity scene must be spatially chunked (got ${bench.chunks})`);
  assert.ok(bench.fillBatchCount < 100, `8,000 fills (incl. 2,000 holed vias) should collapse to <100 Path2D batches (got ${bench.fillBatchCount})`);
  assert.ok(bench.queryMedianMs < 2.0, `BVH pick+snap query should be sub-2ms (got ${bench.queryMedianMs}ms)`);
  assert.equal(errors.length, 0, `no uncaught page errors: ${errors.join('; ')}`);

  console.log('cad-2d-renderer ok:', JSON.stringify(bench));
} finally {
  await browser.close();
}
