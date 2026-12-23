'use strict';

// One entry point that turns the 3D files the viewer cannot parse itself into a GLB it can.

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const fsp = require('node:fs/promises') as typeof import('node:fs/promises');
const path = require('node:path') as typeof import('node:path');
const { BLENDER_CONVERT_EXTS, blendToGlb, cacheRoot, pruneGlbCache } = require('./blender-preview.ts');
const { ENGINE_SCENE_EXTS, engineSceneToGlb } = require('./engine-scenes.ts');
const { packGltf } = require('./scene-glb.ts');

interface ConvertOptions { limit?: number; signal?: AbortSignal | null }

async function keep(bytes: Buffer): Promise<{ path: string; size: number }> {
  const file = path.join(cacheRoot(), `${crypto.createHash('sha1').update(bytes).digest('hex').slice(0, 16)}.glb`);
  if (!fs.existsSync(file)) {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, bytes, { mode: 0o600 });
    await fsp.rename(tmp, file);
    void pruneGlbCache(file);
  }
  return { path: file, size: bytes.length };
}

/** GLB bytes of a model an engine scene refers to. */
async function loadModel(file: string, options: ConvertOptions): Promise<Buffer> {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.glb' || ext === '.vrm') return fsp.readFile(file);
  const converted = ext === '.gltf' ? await toPreviewGlb(file, options) : await blendToGlb(file, options);
  if (!converted) throw new Error(`${path.basename(file)} cannot be embedded.`);
  return fsp.readFile(converted.path);
}

/** Null when the viewer reads the file directly. Throws with a reason fit for the preview card. */
async function toPreviewGlb(file: string, options: ConvertOptions = {}): Promise<{ path: string; size: number } | null> {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.vrm') return { path: file, size: (await fsp.stat(file)).size };
  let bytes: Buffer | null = null;
  if (ext === '.gltf') bytes = packGltf(file);
  else if (ENGINE_SCENE_EXTS.has(ext)) bytes = await engineSceneToGlb(file, (model: string) => loadModel(model, options));
  else if (ext !== '.obj' && BLENDER_CONVERT_EXTS.has(ext)) return blendToGlb(file, options);
  if (!bytes) return null;
  if (options.limit && bytes.length > options.limit) throw new Error(`${path.basename(file)} is too large to preview with its models (${Math.round(bytes.length / 1048576)} MB).`);
  return keep(bytes);
}

module.exports = { toPreviewGlb };
