'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cadParsers = require('../webview-src/scripts/cad-parsers.ts');

function boxBounds(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number) {
  const min = [cx - sx / 2, cy - sy / 2, cz - sz / 2];
  const max = [cx + sx / 2, cy + sy / 2, cz + sz / 2];
  const size = [sx, sy, sz];
  const center = [cx, cy, cz];
  const radius = Math.max(1e-4, Math.hypot(sx, sy, sz) / 2);
  return { min, max, size, center, radius };
}

function makeScene(parts: Array<{ name: string; triCount: number; bounds: any; focus?: boolean }>, cameras: any[] = []) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) {
    for (let a = 0; a < 3; a++) {
      if (p.bounds.min[a] < lo[a]) lo[a] = p.bounds.min[a];
      if (p.bounds.max[a] > hi[a]) hi[a] = p.bounds.max[a];
    }
  }
  const size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const center = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const radius = Math.max(1e-4, Math.hypot(size[0], size[1], size[2]) / 2);
  return {
    mode: '3d',
    format: 'GLB',
    unit: 'm',
    parts,
    cameras,
    bounds: { min: lo, max: hi, size, center, radius },
  };
}

test('resolveSceneFocus excludes 80x80m studio floor and focuses tightly on center hero assembly', () => {
  const parts = [
    { name: 'Floor', triCount: 2, bounds: boxBounds(0, 0, 0, 80, 80, 0.002) },
    { name: 'Chassis', triCount: 4200, bounds: boxBounds(0, 0, 0.45, 0.52, 0.38, 0.90) },
    { name: 'Dial', triCount: 1800, bounds: boxBounds(0.12, -0.05, 0.92, 0.08, 0.08, 0.076) },
    { name: 'Button_A', triCount: 600, bounds: boxBounds(-0.14, 0.04, 0.91, 0.04, 0.04, 0.04) },
  ];
  const scene = makeScene(parts);
  const focus = cadParsers.resolveSceneFocus(scene, { upAxis: 'z' });
  assert.ok(focus, 'should compute focus frame');
  assert.equal(focus.source, 'foreground-filter');
  assert.equal(focus.excludedParts.has(0), true, '80x80m floor excluded from camera framing');
  assert.equal(focus.focusParts.size, 3);
  assert.ok(focus.radius < 1.0, `expected hero radius < 1m, got ${focus.radius}`);
  assert.ok(focus.bounds.size[0] < 1.0 && focus.bounds.size[1] < 1.0);
});

test('resolveSceneFocus excludes generic Plane floor and enclosing SkyDome together', () => {
  const parts = [
    { name: 'SkyDome', triCount: 512, bounds: boxBounds(0, 0, 50, 220, 220, 140) },
    { name: 'Plane.001', triCount: 8, bounds: boxBounds(0, 0, 0, 100, 100, 0) },
    { name: 'Lamp_Base', triCount: 2400, bounds: boxBounds(0, 0, 0.15, 0.25, 0.25, 0.3) },
    { name: 'Lamp_Shade', triCount: 3100, bounds: boxBounds(0, 0, 0.45, 0.36, 0.36, 0.3) },
  ];
  const scene = makeScene(parts);
  const focus = cadParsers.resolveSceneFocus(scene, { upAxis: 'z' });
  assert.ok(focus);
  assert.equal(focus.excludedParts.has(0), true, 'SkyDome excluded');
  assert.equal(focus.excludedParts.has(1), true, 'Plane.001 excluded');
  assert.equal(focus.focusParts.size, 2);
  assert.ok(focus.radius < 0.6);
});

test('resolveSceneFocus focuses on detailed hero house inside sparse surrounding neighborhood (no camera)', () => {
  const parts: Array<{ name: string; triCount: number; bounds: any }> = [];
  // Hero house at origin: 18 detailed parts inside 12 x 10 x 8 m
  for (let i = 0; i < 18; i++) {
    const x = ((i % 3) - 1) * 3.5;
    const y = (Math.floor(i / 6) - 1) * 3.0;
    const z = 1.5 + (i % 2) * 3.5;
    parts.push({ name: `Hero_Element_${i}`, triCount: 3500, bounds: boxBounds(x, y, z, 3.2, 2.8, 3.0) });
  }
  // 14 surrounding neighborhood massing blocks spread over 180 x 180 m
  const ring = [
    [-70, -60], [-30, -75], [35, -70], [75, -45], [80, 15], [65, 70],
    [15, 80], [-45, 75], [-80, 30], [-75, -15], [50, -35], [-55, 45], [45, 50], [-45, -45],
  ];
  ring.forEach(([x, y], idx) => {
    parts.push({ name: `Block_${idx}`, triCount: 24, bounds: boxBounds(x, y, 4, 14, 12, 8) });
  });
  const scene = makeScene(parts);
  const focus = cadParsers.resolveSceneFocus(scene, { upAxis: 'z' });
  assert.ok(focus, 'should isolate hero house from neighborhood');
  assert.equal(focus.source, 'detail-cluster');
  assert.ok(focus.radius < 15, `expected hero house radius < 15m, got ${focus.radius}`);
  assert.equal(focus.focusParts.size, 18, 'all 18 hero house parts kept');
});

test('resolveSceneFocus honors authored Blender camera aimed at a specific house detail inside a neighborhood', () => {
  const parts = [
    { name: 'Ground_Site', triCount: 8, bounds: boxBounds(0, 0, 0, 200, 200, 0.1) },
    { name: 'Neighbor_North', triCount: 24, bounds: boxBounds(0, 60, 4, 15, 12, 8) },
    { name: 'Neighbor_South', triCount: 24, bounds: boxBounds(0, -60, 4, 15, 12, 8) },
    { name: 'House_Shell', triCount: 8000, bounds: boxBounds(0, 0, 4, 12, 10, 8) },
    { name: 'Dormer_Window', triCount: 4500, bounds: boxBounds(2.5, -5.2, 6.2, 1.8, 1.2, 1.6) },
  ];
  const eye = [5.5, -9.2, 7.4];
  const target = [2.5, -5.2, 6.2];
  const fwd = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
  const fl = Math.hypot(fwd[0], fwd[1], fwd[2]);
  const scene = makeScene(parts, [{
    name: 'Detail_Camera',
    active: true,
    eye,
    forward: [fwd[0] / fl, fwd[1] / fl, fwd[2] / fl],
    up: [0, 0, 1],
    yfov: (35 * Math.PI) / 180,
    target,
  }]);
  const focus = cadParsers.resolveSceneFocus(scene, { upAxis: 'z' });
  assert.ok(focus);
  assert.equal(focus.source, 'scene-camera');
  assert.ok(Math.hypot(focus.center[0] - 2.5, focus.center[1] - (-5.2), focus.center[2] - 6.2) < 1e-4, 'orbit pivot matches camera target');
  assert.ok(Math.abs(focus.customDist - fl) < 1e-3, 'camera distance preserved');
  assert.ok(Number.isFinite(focus.yaw) && Number.isFinite(focus.pitch));
});

test('resolveSceneFocus ignores untouched Blender factory default camera and falls back to foreground geometry', () => {
  const parts = [
    { name: 'Floor', triCount: 2, bounds: boxBounds(0, 0, 0, 80, 80, 0) },
    { name: 'Product', triCount: 5000, bounds: boxBounds(0, 0, 0.25, 0.4, 0.4, 0.5) },
  ];
  const scene = makeScene(parts, [{
    name: 'Camera',
    active: true,
    isDefault: true,
    eye: [7.358891, -6.925791, 4.958309],
    forward: [-0.65, 0.61, -0.45],
    up: [0, 0, 1],
    yfov: 0.69,
  }]);
  const focus = cadParsers.resolveSceneFocus(scene, { upAxis: 'z' });
  assert.ok(focus);
  assert.equal(focus.source, 'foreground-filter', 'default camera ignored in favor of tight foreground product');
  assert.ok(focus.radius < 0.6);
});

test('resolveSceneFocus respects explicit clanker_focus tag and focusHint', () => {
  const parts = [
    { name: 'Neighborhood', triCount: 500, bounds: boxBounds(0, 0, 0, 150, 150, 10) },
    { name: 'House_Main', triCount: 4000, bounds: boxBounds(0, 0, 4, 10, 10, 8) },
    { name: 'Kitchen_Island', triCount: 2200, bounds: boxBounds(1.2, 0.5, 0.9, 2.4, 1.0, 0.9), focus: true },
  ];
  const scene = makeScene(parts);
  const tagged = cadParsers.resolveSceneFocus(scene, { upAxis: 'z' });
  assert.ok(tagged);
  assert.equal(tagged.source, 'explicit-focus');
  assert.deepEqual([...tagged.focusParts], [2]);

  const hinted = cadParsers.resolveSceneFocus(scene, { upAxis: 'z', focusHint: 'House_Main' });
  assert.ok(hinted);
  assert.equal(hinted.source, 'focus-hint');
  assert.deepEqual([...hinted.focusParts], [1]);
});

test('resolveSceneFocus does NOT crop normal CAD assemblies (baseplate + corner bolts or bracket + high-poly screw)', () => {
  // 1. Baseplate with 4 corner M3 bolts
  const baseplateAssembly = makeScene([
    { name: 'BasePlate', triCount: 1600, bounds: boxBounds(0, 0, 2.5, 200, 200, 5) },
    { name: 'Bolt_FL', triCount: 600, bounds: boxBounds(-85, -85, 6, 6, 6, 12) },
    { name: 'Bolt_FR', triCount: 600, bounds: boxBounds(85, -85, 6, 6, 6, 12) },
    { name: 'Bolt_BL', triCount: 600, bounds: boxBounds(-85, 85, 6, 6, 6, 12) },
    { name: 'Bolt_BR', triCount: 600, bounds: boxBounds(85, 85, 6, 6, 6, 12) },
  ]);
  assert.equal(cadParsers.resolveSceneFocus(baseplateAssembly, { upAxis: 'z' }), null, 'must keep full baseplate assembly');

  // 2. Simple bracket with 1 dense threaded screw
  const bracketScrew = makeScene([
    { name: 'Bracket', triCount: 180, bounds: boxBounds(0, 0, 10, 120, 60, 20) },
    { name: 'M4_Screw', triCount: 6000, bounds: boxBounds(40, 0, 22, 8, 8, 16) },
  ]);
  assert.equal(cadParsers.resolveSceneFocus(bracketScrew, { upAxis: 'z' }), null, 'must not zoom onto single screw');
});
