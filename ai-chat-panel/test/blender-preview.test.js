'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const blenderPreview = require('../lib/blender-preview');

test('blender-preview normalizes styles, quality, aspect ratio, and camera framing', () => {
  const blendDef = blenderPreview.normalizeRenderOptions('/tmp/hero.blend', {});
  assert.equal(blendDef.isBlend, true);
  assert.equal(blendDef.style, 'scene');
  assert.equal(blendDef.quality, 'draft');
  assert.equal(blendDef.samples, 24);
  assert.equal(blendDef.width, 768);

  const glbDef = blenderPreview.normalizeRenderOptions('/tmp/part.glb', { style: 'scene', quality: 'editorial', aspect: 0.75, camera: { azimuthDeg: 42.34, elevationDeg: 18.7, zoom: 1.5 } });
  assert.equal(glbDef.isBlend, false);
  assert.equal(glbDef.style, 'daylight_editorial', 'non-.blend files fall back from scene to daylight_editorial');
  assert.equal(glbDef.samples, 64);
  assert.equal(glbDef.height, 1200);
  assert.equal(glbDef.width, 900);
  assert.equal(glbDef.azimuthDeg, 42.3);
  assert.equal(glbDef.elevationDeg, 18.7);
  assert.ok(glbDef.margin < 1.0, 'higher zoom reduces framing margin');

  const clamped = blenderPreview.normalizeRenderOptions('/tmp/part.stl', { style: 'obsidian_macro', camera: { elevationDeg: 140, zoom: 99 } });
  assert.equal(clamped.style, 'obsidian_macro');
  assert.equal(clamped.elevationDeg, 85);
  assert.ok(clamped.margin >= 0.45);
});

test('blender-preview exposes supported 3D extensions including .blend', () => {
  for (const ext of ['.blend', '.glb', '.gltf', '.stl', '.obj', '.ply', '.fbx', '.usd']) {
    assert.ok(blenderPreview.BLENDER_RENDER_EXTS.has(ext), `${ext} supported`);
  }
  assert.ok(blenderPreview.candidateBlenderBinaries().length >= 1);
});
