/* global cadParsers, occtimportjs, MeshoptSimplifier */
'use strict';

function importBrep(occt, bytes, format) {
  const read = format === 'IGES' ? occt.ReadIgesFile : occt.ReadStepFile;
  const result = read(bytes, { linearDeflection: 0.001, angularDeflection: 0.5 });
  if (!result.success || !result.meshes.length) return null;
  const parts = [];
  const triList = [];
  for (const mesh of result.meshes) {
    const index = parts.length;
    const color = mesh.color?.map(channel => Math.round(channel * 255).toString(16).padStart(2, '0')).join('');
    parts.push({ name: mesh.name || `Part ${index + 1}`, color: color ? `#${color}` : cadParsers.partColor(index) });
    const positions = mesh.attributes.position.array;
    const indices = mesh.index.array;
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
      triList.push(positions[a], positions[a + 1], positions[a + 2], positions[b], positions[b + 1], positions[b + 2], positions[c], positions[c + 1], positions[c + 2], index);
    }
  }
  return cadParsers.finalizeScene({ mode: '3d', format, parts, triList });
}

async function simplifyScene(scene) {
  const budget = 160000;
  const count = scene.stats.triangles;
  if (count <= budget || scene.cadFeatures.faces.length || !MeshoptSimplifier.supported) return scene;
  await MeshoptSimplifier.ready;
  // Simplifying across shell boundaries can weld vertices that must move independently.
  const buckets = new Map();
  const shellIds = scene.triGroups;
  const partCount = scene.parts.length;
  for (let i = 0; i < count; i++) {
    const part = scene.triParts[i];
    const shell = shellIds?.[i] ?? 0;
    const key = shell * partCount + part;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { part, shell, count: 0, start: 0, next: 0 };
      buckets.set(key, bucket);
    }
    bucket.count++;
  }
  let start = 0;
  for (const bucket of buckets.values()) {
    bucket.start = bucket.next = start;
    start += bucket.count;
  }
  const positions = new Float32Array(scene.positions.length);
  for (let i = 0; i < count; i++) {
    const key = (shellIds?.[i] ?? 0) * partCount + scene.triParts[i];
    const target = buckets.get(key).next++;
    positions.set(scene.positions.subarray(i * 9, i * 9 + 9), target * 9);
  }
  const triList = [];
  const triGroupsList = shellIds ? [] : null;
  const modelSize = Math.max(...scene.bounds.size);
  for (const { part, shell, count: triCount, start, next } of buckets.values()) {
    const vertices = positions.subarray(start * 9, next * 9);
    const target = Math.min(triCount, Math.max(256, Math.floor(triCount * budget / count)));
    let indices = Uint32Array.from({ length: triCount * 3 }, (_, index) => index);
    if (target < triCount) {
      const scale = shellIds ? MeshoptSimplifier.getScale(vertices, 3) : Math.max(...scene.parts[part].bounds.size);
      const error = Math.min(0.05, 0.004 * modelSize / Math.max(1e-6, scale));
      const [simplified] = MeshoptSimplifier.simplifySloppy(indices, vertices, 3, null, target * 3, error);
      if (simplified.length) indices = simplified;
    }
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
      triList.push(vertices[a], vertices[a + 1], vertices[a + 2], vertices[b], vertices[b + 1], vertices[b + 2], vertices[c], vertices[c + 1], vertices[c + 2], part);
      if (triGroupsList) triGroupsList.push(shell);
    }
  }
  if (triList.length / 10 >= count) return scene;
  const reduced = cadParsers.finalizeScene({
    mode: scene.mode, format: scene.format, unit: scene.unit, parts: scene.parts, triList, triGroupsList, edges: scene.edges,
    note: 'Simplified preview · approximate measurements',
  });
  reduced.bounds = scene.bounds;
  return reduced;
}

globalThis.onmessage = async ({ data: { body, name, formatOverride, wasmUrl, wasmBinary } }) => {
  try {
    const ext = (formatOverride || name.split('.').at(-1)).replace(/^\./, '').toLowerCase();
    let scene;
    if (ext === 'obj') scene = await cadParsers.parseOBJStream(body, name);
    else {
      const bytes = new Uint8Array(await new Response(body).arrayBuffer());
      const format = /^(igs|iges)$/.test(ext) ? 'IGES' : /^(stp|step)$/.test(ext) ? 'STEP' : '';
      const assembly = format === 'STEP' && /\b(?:NEXT_ASSEMBLY_USAGE_OCCURRENCE|CONTEXT_DEPENDENT_SHAPE_REPRESENTATION|MAPPED_ITEM)\s*\(/i.test(new TextDecoder().decode(bytes));
      if (format === 'IGES' || assembly) {
        const occt = await occtimportjs({ ...(wasmBinary ? { wasmBinary } : { locateFile: () => wasmUrl }), print() {}, printErr() {} });
        scene = importBrep(occt, bytes, format);
      }
      scene ||= cadParsers.parseCad(bytes, name, formatOverride);
    }
    scene = await simplifyScene(scene);
    if (!scene.stats.triangles && !scene.stats.edges && !scene.previewImage && !scene.texts.length && !(scene.fills?.length) && !(scene.points?.length) && !scene.stats.note) throw new Error('No displayable geometry in this CAD file.');
    const transfer = [scene.positions, scene.normals, scene.triParts, scene.triFaces, scene.triGroups].filter(Boolean).map(array => array.buffer);
    globalThis.postMessage({ scene }, transfer);
  } catch (error) { globalThis.postMessage({ error: error.message }); }
};
