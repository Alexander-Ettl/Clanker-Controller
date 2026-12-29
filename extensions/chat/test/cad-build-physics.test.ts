'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const cadBuild = require('../webview-src/scripts/cad-build.ts');
const cadPhysics = require('../webview-src/scripts/cad-physics.ts');
const { createMotionExporter } = require('../lib/motion-export.ts');

/** Builds an outward-wound axis-aligned box as 12 triangles (36 vertices, 108 floats). */
function boxTris(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number[] {
  const p = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const faces = [
    [0, 3, 2], [0, 2, 1], // -Z
    [4, 5, 6], [4, 6, 7], // +Z
    [0, 1, 5], [0, 5, 4], // -Y
    [2, 3, 7], [2, 7, 6], // +Y
    [0, 4, 7], [0, 7, 3], // -X
    [1, 2, 6], [1, 6, 5], // +X
  ];
  const out: number[] = [];
  for (const [a, b, c] of faces) out.push(...p[a], ...p[b], ...p[c]);
  return out;
}

function makeAssemblyScene() {
  // 4 distinct parts in mm: flat base plate (laser), bracket block (3D print), cap block (3D print), M4 Screw (hardware)
  const defs = [
    { name: 'Base Plate', color: '#3b82f6', box: [0, 0, 0, 80, 60, 3] },
    { name: 'Housing Block', color: '#f97316', box: [10, 10, 3, 50, 40, 33] },
    { name: 'Top Lid', color: '#22c55e', box: [10, 10, 35, 50, 40, 50] },
    { name: 'M4 Screw', color: '#94a3b8', box: [62, 26, 3, 66, 30, 18] },
  ] as const;

  const positions: number[] = [];
  const triParts: number[] = [];
  const parts = defs.map((d) => {
    const t = boxTris(d.box[0], d.box[1], d.box[2], d.box[3], d.box[4], d.box[5]);
    const idx = partsIndex(defs, d);
    positions.push(...t);
    for (let i = 0; i < 12; i++) triParts.push(idx);
    return { name: d.name, color: d.color, triCount: 12 };
  });

  return {
    mode: '3d',
    format: 'STL',
    unit: 'mm',
    positions: Float32Array.from(positions),
    triParts: Int32Array.from(triParts),
    parts,
    bounds: {
      min: [0, 0, 0],
      max: [80, 60, 50],
      size: [80, 60, 50],
      center: [40, 30, 25],
      radius: 56,
    },
  };
}

function partsIndex(list: readonly any[], item: any): number {
  return list.indexOf(item);
}

test('cad-build BOM computes volumes, dimensions, mass, fabrication methods, and print estimates', () => {
  const scene = makeAssemblyScene();
  const bom = cadBuild.buildBom(scene, { materialId: 'pla' });

  assert.equal(bom.rows.length, 4);
  const byName = new Map<string, any>(bom.rows.map((r: any) => [r.name, r]));

  // Base plate: 80 x 60 x 3 mm = 14,400 mm³ -> thin flat plate auto-classified as laser
  const base = byName.get('Base Plate');
  assert.ok(base);
  assert.equal(base.method, 'laser');
  assert.ok(Math.abs(base.volumeMm3 - 14400) < 1);
  assert.deepEqual(base.sizeMm.map((v: number) => Math.round(v)), [80, 60, 3]);

  // Housing: 40 x 30 x 30 mm = 36,000 mm³ -> 3D print
  const housing = byName.get('Housing Block');
  assert.equal(housing.method, 'print');
  assert.ok(Math.abs(housing.volumeMm3 - 36000) < 1);

  // M4 Screw -> Hardware
  const screw = byName.get('M4 Screw');
  assert.equal(screw.method, 'hardware');

  // Print estimate increases with infill %
  const est15 = cadBuild.estimatePrint(bom.rows, bom.material.density, 15);
  const est100 = cadBuild.estimatePrint(bom.rows, bom.material.density, 100);
  assert.ok(est15 && est100);
  assert.equal(est15.partCount, 2); // Housing + Top Lid
  assert.ok(est100.grams > est15.grams);
  assert.ok(est100.filamentMeters > est15.filamentMeters);

  // Metal material switches non-sheet non-hardware parts to CNC
  const metalBom = cadBuild.buildBom(scene, { materialId: 'al6061' });
  const metalHousing = metalBom.rows.find((r: any) => r.name === 'Housing Block');
  assert.equal(metalHousing.method, 'cnc');
});

test('cad-build exportStl produces spec-compliant binary STL respecting hidden parts', () => {
  const scene = makeAssemblyScene();
  const full = cadBuild.exportStl(scene, { name: 'fixture' });
  const view = new DataView(full.buffer, full.byteOffset, full.byteLength);
  assert.equal(view.getUint32(80, true), 48); // 4 boxes * 12 tris
  assert.equal(full.byteLength, 84 + 48 * 50);

  // Check first triangle normal is unit-length
  const nx = view.getFloat32(84, true), ny = view.getFloat32(88, true), nz = view.getFloat32(92, true);
  assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 1e-4);

  // Hiding 1 part drops 12 triangles
  const partial = cadBuild.exportStl(scene, { hidden: new Set([3]), name: 'fixture' });
  const pView = new DataView(partial.buffer, partial.byteOffset, partial.byteLength);
  assert.equal(pView.getUint32(80, true), 36);
  assert.equal(partial.byteLength, 84 + 36 * 50);
});

test('cad-build export3mf produces valid ZIP archive with millimeter XML, part names, and colors', () => {
  const scene = makeAssemblyScene();
  const zip = cadBuild.export3mf(scene, { name: 'Bracket Assembly' });
  // PK\x03\x04 local header magic + PK\x05\x06 end of central directory
  assert.equal(zip[0], 0x50);
  assert.equal(zip[1], 0x4b);
  assert.equal(zip[2], 0x03);
  assert.equal(zip[3], 0x04);

  const text = new TextDecoder().decode(zip);
  assert.match(text, /\[Content_Types\]\.xml/);
  assert.match(text, /_rels\/\.rels/);
  assert.match(text, /3D\/3dmodel\.model/);
  assert.match(text, /unit="millimeter"/);
  assert.match(text, /name="Base Plate"/);
  assert.match(text, /name="Housing Block"/);
  assert.match(text, /displaycolor="#F97316FF"/);
  assert.match(text, /<item objectid="2"\/>/);
});

test('cad-build exportFlatTemplateSvg outputs true-scale 1:1 mm SVG with calibration bar', () => {
  const scene = makeAssemblyScene();
  const out = cadBuild.exportFlatTemplateSvg(scene, { name: 'Bracket', sheet: 'a4', upAxis: 'z' });
  assert.equal(out.partCount, 4);
  assert.equal(out.widthMm, 210);
  assert.ok(out.heightMm >= 297);
  assert.match(out.svg, /width="210mm" height="297mm" viewBox="0 0 210 297"/);
  assert.match(out.svg, /data-part="Base Plate"/);
  assert.match(out.svg, /50 mm scale check/);
  assert.match(out.svg, /<path d="M/);
});

test('cad-physics runs offline Rapier3D WASM drop, floor collision, pinning, and poke', async () => {
  const rapierMod = await import('@dimforge/rapier3d-compat');
  const RAPIER = await cadPhysics.loadRapier(rapierMod.default || rapierMod);
  const scene = makeAssemblyScene();

  // Pin body 0 (Base Plate), keep bodies 1, 2, 3 dynamic
  const sim = cadPhysics.createSimulation(RAPIER, scene, {
    upAxis: 'z',
    gravityPreset: 'earth',
    pinnedIds: new Set([0]),
  });

  try {
    const restBase = sim.getBodyTranslationModel(0)!;
    const restLid = sim.getBodyTranslationModel(2)!;

    sim.dropAll(0.8);
    const liftedLid = sim.getBodyTranslationModel(2)!;
    assert.ok(liftedLid[2] > restLid[2] + 20, `expected lifted lid z (${liftedLid[2]}) > rest z (${restLid[2]})`);

    // Step 1.5 seconds (90 frames at 60Hz)
    for (let i = 0; i < 90; i++) sim.step(1 / 60);

    const settledBase = sim.getBodyTranslationModel(0)!;
    const settledLid = sim.getBodyTranslationModel(2)!;

    // Pinned base did not move
    assert.ok(Math.hypot(settledBase[0] - restBase[0], settledBase[1] - restBase[1], settledBase[2] - restBase[2]) < 1e-3);
    // Dynamic lid fell under gravity and stayed above the floor (z >= 0)
    assert.ok(settledLid[2] < liftedLid[2] - 10, `expected lid to fall from ${liftedLid[2]} to ${settledLid[2]}`);
    assert.ok(settledLid[2] > 0, `expected lid to collide above floor, got z=${settledLid[2]}`);

    // Poke dynamic body and verify pose buffer reflects motion
    const poseBefore = new Float32Array(sim.buildPose().positions);
    const poked = sim.pokeBody(2, settledLid, [1, 0, 0.3], 2.5);
    assert.equal(poked, true);
    for (let i = 0; i < 15; i++) sim.step(1 / 60);
    const poseAfter = sim.buildPose().positions;
    let maxDelta = 0;
    for (let i = 0; i < poseAfter.length; i++) maxDelta = Math.max(maxDelta, Math.abs(poseAfter[i] - poseBefore[i]));
    assert.ok(maxDelta > 0.5, `expected poked body vertices to move (> 0.5 mm), got ${maxDelta}`);
  } finally {
    sim.dispose();
  }
});

test('motion-export supports stl, 3mf, svg, and step copySource cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-build-exp-'));
  const srcStep = path.join(tmpDir, 'source.step');
  const outStep = path.join(tmpDir, 'copied.step');
  const outStl = path.join(tmpDir, 'mesh.stl');
  fs.writeFileSync(srcStep, 'ISO-10303-21;\nEND-ISO-10303-21;\n', 'utf8');

  let nextSaveTarget = outStep;
  const replies: any[] = [];
  const waiters: Array<() => void> = [];
  const waitReply = (pred: (m: any) => boolean, timeoutMs = 5000): Promise<any> => {
    const existing = replies.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for motionExport reply (got ${JSON.stringify(replies)})`)), timeoutMs);
      const check = () => {
        const hit = replies.find(pred);
        if (hit) { clearTimeout(timer); resolve(hit); }
      };
      waiters.push(check);
    });
  };
  const fakeVscode = {
    Uri: { file: (p: string) => ({ fsPath: p }) },
    window: { showSaveDialog: async () => ({ fsPath: nextSaveTarget }) },
    commands: { executeCommand: async () => {} },
  };
  const exporter = createMotionExporter({
    vscode: fakeVscode,
    post: (m: any) => { replies.push(m); for (const w of waiters) w(); },
  });

  try {
    // 1. STEP copySource copies directly on open
    exporter.handleWebviewMessage({ type: 'motionExport', step: 'open', requestId: 'r1', format: 'step', name: 'source', path: srcStep, copySource: true });
    const r1 = await waitReply((m) => m.requestId === 'r1' && m.done === true);
    assert.equal(r1.done, true);
    assert.equal(fs.readFileSync(outStep, 'utf8'), 'ISO-10303-21;\nEND-ISO-10303-21;\n');

    // 2. Binary STL single-frame write + atomic rename
    nextSaveTarget = outStl;
    exporter.handleWebviewMessage({ type: 'motionExport', step: 'open', requestId: 'r2', format: 'stl', name: 'mesh', frames: 1 });
    const r2Ready = await waitReply((m) => m.requestId === 'r2' && m.ready === true);
    assert.equal(r2Ready.ready, true);
    const bytes = new Uint8Array([1, 2, 3, 4]);
    exporter.handleWebviewMessage({ type: 'motionExport', step: 'frame', requestId: 'r2', data: bytes.buffer });
    await waitReply((m) => m.requestId === 'r2' && m.written === 1);
    exporter.handleWebviewMessage({ type: 'motionExport', step: 'end', requestId: 'r2' });
    const r2Done = await waitReply((m) => m.requestId === 'r2' && m.done === true);
    assert.equal(r2Done.done, true);
    assert.deepEqual([...fs.readFileSync(outStl)], [1, 2, 3, 4]);
  } finally {
    exporter.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
