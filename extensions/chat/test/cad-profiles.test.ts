const test: typeof import('node:test').default = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const zlib: typeof import('node:zlib') = require('node:zlib');
const cad = require('../webview-src/scripts/cad-parsers.ts');
const analysis = require('../webview-src/scripts/cad-analysis.ts');

type Corner = [number, number, number];

/** Axis-aligned box as an outward-facing triangle soup in ASCII STL. */
function boxFacets(min: Corner, max: Corner, skipTop = false): string {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const quads: Corner[][] = [
    [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]],
    ...(skipTop ? [] : [[[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]] as Corner[]]),
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
    [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]],
    [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]],
  ];
  const facet = (a: Corner, b: Corner, c: Corner): string => `facet normal 0 0 0\nouter loop\n${[a, b, c].map((v) => `vertex ${v.join(' ')}`).join('\n')}\nendloop\nendfacet`;
  return quads.flatMap(([a, b, c, d]) => [facet(a, b, c), facet(a, c, d)]).join('\n');
}
const stl = (...solids: string[]) => cad.parseSTL(solids.map((s, i) => `solid part${i}\n${s}\nendsolid part${i}`).join('\n'), 'box.stl');

function glb(json: Record<string, any>, bin: Buffer): Uint8Array {
  const pad = (b: Buffer, fill: number) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, fill)]);
  const body = pad(bin, 0), head = pad(Buffer.from(JSON.stringify({ asset: { version: '2.0' }, buffers: [{ byteLength: body.length }], ...json })), 32);
  const chunk = (type: number, data: Buffer) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.writeUInt32LE(type, 4); return Buffer.concat([h, data]); };
  const chunks = Buffer.concat([chunk(0x4e4f534a, head), chunk(0x004e4942, body)]);
  const top = Buffer.alloc(12); top.write('glTF', 0); top.writeUInt32LE(2, 4); top.writeUInt32LE(12 + chunks.length, 8);
  return new Uint8Array(Buffer.concat([top, chunks]));
}
/** Packs float arrays into one buffer with matching bufferViews and accessors. */
function packed(...arrays: { data: number[]; type: string }[]) {
  let at = 0;
  const size: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  const bufferViews = arrays.map(({ data }) => { const v = { buffer: 0, byteOffset: at, byteLength: data.length * 4 }; at += data.length * 4; return v; });
  const accessors = arrays.map(({ data, type }, i) => ({ bufferView: i, componentType: 5126, count: data.length / size[type], type }));
  return { bufferViews, accessors, bin: Buffer.concat(arrays.map(({ data }) => Buffer.from(Float32Array.from(data).buffer))) };
}
const near = (a: number, b: number, tol = 1e-3) => assert.ok(Math.abs(a - b) <= tol, `${a} should be within ${tol} of ${b}`);

test('profiles follow the file: format first, then content and exporter', () => {
  const box = stl(boxFacets([0, 0, 0], [10, 10, 10]));
  assert.equal(analysis.detectProfile(box, 'part.stl'), 'print');
  assert.equal(analysis.detectProfile(box, 'part.step'), 'engineering');
  assert.equal(analysis.detectProfile(box, 'hero.glb'), 'lookdev');
  assert.equal(analysis.detectProfile({ ...box, sourceProgram: { id: 'cadquery', category: 'CAD' } }, 'live.glb'), 'engineering');
  const cloud = cad.parsePLY('ply\nformat ascii 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n1 1 1\n', 'scan.ply');
  assert.equal(analysis.detectProfile(cloud, 'scan.ply'), 'spatial');
  assert.equal(analysis.defaultModeFor('lookdev', box), 'matcap', 'untextured sculpts open with a MatCap');
  assert.equal(analysis.defaultModeFor('engineering', box), 'studio');
});

test('glTF keeps normals, UVs, vertex colours, PBR materials, textures and cameras', () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const p = packed({ data: [0, 0, 0, 1, 0, 0, 0, 1, 0], type: 'VEC3' }, { data: [0, 0, 1, 0, 0, 1, 0, 0, 1], type: 'VEC3' }, { data: [0, 0, 1, 0, 0, 1], type: 'VEC2' }, { data: [1, 0, 0, 0, 1, 0, 0, 0, 1], type: 'VEC3' });
  const scene = cad.parseGLTF(glb({
    scene: 0, scenes: [{ nodes: [0, 1] }],
    nodes: [{ mesh: 0 }, { camera: 0, name: 'Hero', translation: [0, 0, 5] }],
    cameras: [{ type: 'perspective', perspective: { yfov: 0.6, znear: 0.1 } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, COLOR_0: 3 }, material: 0 }] }],
    materials: [{ name: 'Gold', pbrMetallicRoughness: { baseColorFactor: [1, 0.8, 0.3, 1], metallicFactor: 0.9, roughnessFactor: 0.2, baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }], images: [{ mimeType: 'image/png', uri: `data:image/png;base64,${png.toString('base64')}` }],
    bufferViews: p.bufferViews, accessors: p.accessors,
  }, p.bin), 'gold.glb');
  assert.deepEqual([...scene.vertexNormals.slice(0, 3)].map((v: number) => v + 0), [0, -1, 0], 'Y-up +Z normal becomes -Y in the Z-up viewer');
  assert.deepEqual([...scene.uvs], [0, 0, 1, 0, 0, 1]);
  assert.deepEqual([...scene.vertexColors.slice(0, 4)], [255, 0, 0, 255]);
  assert.equal(scene.materials[scene.triMaterials[0]].name, 'Gold');
  assert.equal(scene.materials[0].roughness, 0.2);
  assert.deepEqual([...scene.images[0].bytes], [...png]);
  assert.deepEqual(scene.cameras[0].eye.map((v: number) => v + 0), [0, -5, 0]);
  assert.deepEqual(scene.cameras[0].forward.map((v: number) => v + 0), [0, 1, 0]);
  assert.equal(analysis.defaultModeFor('lookdev', scene), 'pbr');
});

test('node animation moves the mesh and leaves the rest pose untouched', () => {
  const p = packed({ data: [0, 0, 0, 1, 0, 0, 0, 1, 0], type: 'VEC3' }, { data: [0, 2], type: 'SCALAR' }, { data: [0, 0, 0, 0, 4, 0], type: 'VEC3' });
  const scene = cad.parseGLTF(glb({
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    animations: [{ name: 'Lift', samplers: [{ input: 1, output: 2 }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }],
    bufferViews: p.bufferViews, accessors: p.accessors,
  }, p.bin), 'lift.glb');
  assert.equal(scene.rig.clips[0].duration, 2);
  const pose = cad.poseRig(scene, 0, 1);
  near(pose.positions[2], 2);
  near(scene.positions[2], 0);
});

test('OBJ keeps UVs, normals, vertex colours and quad edges', () => {
  const scene = cad.parseOBJ('v 0 0 0 1 0 0\nv 1 0 0 0 1 0\nv 1 1 0 0 0 1\nv 0 1 0 1 1 1\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nvn 0 0 1\nf 1/1/1 2/2/1 3/3/1 4/4/1\n', 'quad.obj');
  assert.equal(scene.uvs.length, 12);
  assert.deepEqual([...scene.uvs.slice(0, 2)], [0, 1], 'OBJ counts V from the bottom');
  assert.deepEqual([...scene.vertexNormals.slice(0, 3)], [0, 0, 1]);
  assert.deepEqual([...scene.vertexColors.slice(0, 4)], [255, 0, 0, 255]);
  assert.ok(scene.wireEdges.length < 5 * 6, 'the quad diagonal is not a wire edge');
});

test('coloured scan PLY opens as a point cloud with true colours', () => {
  const head = 'ply\nformat binary_little_endian 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n';
  const body = Buffer.alloc(45);
  [[0, 0, 0, 255, 0, 0], [10, 0, 0, 0, 255, 0], [0, 5, 2, 0, 0, 255]].forEach((r, i) => { for (let c = 0; c < 3; c++) { body.writeFloatLE(r[c], i * 15 + c * 4); body[i * 15 + 12 + c] = r[3 + c]; } });
  const scene = cad.parsePLY(new Uint8Array(Buffer.concat([Buffer.from(head), body])), 'scan.ply');
  assert.equal(scene.cloud.kind, 'points');
  assert.equal(scene.stats.points, 3);
  assert.deepEqual(scene.bounds.size, [10, 5, 2]);
  const i = [0, 1, 2].find((k) => scene.cloud.positions[k * 3] === 10);
  assert.deepEqual([...scene.cloud.colors.slice(i! * 4, i! * 4 + 3)], [0, 255, 0], 'colours follow their points through the shuffle');
});

test('Gaussian splats load from PLY, .splat and SPZ with one Z-up frame', () => {
  const props = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
  const ply = cad.parsePLY(`ply\nformat ascii 1.0\nelement vertex 1\n${props.map((p) => `property float ${p}`).join('\n')}\nend_header\n1 2 3 0 0 0 0 ${Math.log(0.5)} 0 0 2 0 0 0\n`, 'a.ply');
  assert.equal(ply.cloud.kind, 'splat');
  assert.deepEqual([...ply.cloud.positions], [1, 3, -2], 'training frames are Y-down');
  near(ply.cloud.scales[0], 0.5);
  assert.equal(ply.cloud.colors[3], 128, 'opacity logit 0 is half transparent');
  near(Math.hypot(...ply.cloud.rotations), 1);

  const raw = Buffer.alloc(32);
  [1, 2, 3, 0.5, 1, 1].forEach((v, i) => raw.writeFloatLE(v, i * 4));
  raw.set([10, 20, 30, 40, 255, 128, 128, 128], 24);
  const splat = cad.parseCad(new Uint8Array(raw), 'a.splat');
  assert.deepEqual([...splat.cloud.positions], [1, 3, -2]);
  assert.deepEqual([...splat.cloud.colors], [10, 20, 30, 40]);

  const spz = Buffer.alloc(16 + 20);
  spz.writeUInt32LE(0x5053474e, 0); spz.writeUInt32LE(3, 4); spz.writeUInt32LE(1, 8); spz[13] = 12;
  [1, -2, 3].forEach((v, c) => spz.writeIntLE(v * 4096, 16 + c * 3, 3));
  spz[25] = 200; spz.set([128, 128, 128, 160, 160, 160], 26); spz.writeUInt32LE((3 << 30) >>> 0, 32);
  const packedScene = cad.parseCad(new Uint8Array(zlib.gzipSync(spz)), 'a.spz');
  assert.deepEqual([...packedScene.cloud.positions], [1, -3, -2], 'SPZ is Y-up');
  assert.equal(packedScene.cloud.colors[3], 200);
  near(packedScene.cloud.scales[0], 1);
  spz.writeUInt32LE(4, 4);
  assert.throws(() => cad.parseSPZ(new Uint8Array(spz), 'b.spz'), /SPZ version 4 is not supported/);
});

test('SPZ made of incompressible data survives stored deflate blocks', () => {
  const count = 6000, spz = Buffer.alloc(16 + 20 * count);
  let seed = 7;
  for (let i = 16; i < spz.length; i++) { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; spz[i] = seed >>> 16; }
  spz.writeUInt32LE(0x5053474e, 0); spz.writeUInt32LE(3, 4); spz.writeUInt32LE(count, 8); spz[13] = 12;
  assert.equal(cad.parseSPZ(new Uint8Array(zlib.gzipSync(spz)), 'n.spz').cloud.count, count);
});

test('mass properties, centre of gravity and grouped bill of materials', () => {
  const scene = stl(boxFacets([0, 0, 0], [10, 20, 30]), boxFacets([20, 0, 0], [22, 2, 2]), boxFacets([30, 0, 0], [32, 2, 2]));
  const mass = analysis.massProperties(scene);
  near(mass.parts[0].volume, 6000, 0.01); near(mass.parts[0].area, 2200, 0.01);
  assert.deepEqual(mass.parts[0].center.map((v: number) => Math.round(v * 100) / 100), [5, 10, 15]);
  near(analysis.massProperties(scene, { hidden: new Set([0]) }).total.volume, 16, 0.001);
  scene.parts[1].name = 'Screw 1'; scene.parts[2].name = 'Screw 2'; delete scene._bodies;
  const bom = analysis.billOfMaterials(analysis.massProperties(scene), 1.24);
  assert.equal(bom.length, 2);
  assert.equal(bom[1].name, 'Screw'); assert.equal(bom[1].count, 2);
  near(bom[0].mass, 7.44, 0.001);
});

test('mesh health finds holes, flipped faces and inside-out bodies', () => {
  const solid = analysis.meshHealth(stl(boxFacets([0, 0, 0], [10, 10, 10])));

  assert.equal(solid.printable, true); assert.equal(solid.total.shells, 1);
  const open = analysis.meshHealth(stl(boxFacets([0, 0, 0], [10, 10, 10], true)));
  assert.equal(open.watertight, false); assert.equal(open.total.open, 4); assert.equal(open.segments.length, 24);
  const reversed = stl(boxFacets([0, 0, 0], [10, 10, 10]).replace(/(vertex [^\n]+)\n(vertex [^\n]+)\n(vertex [^\n]+)/g, '$1\n$3\n$2'));
  assert.equal(analysis.meshHealth(reversed).total.inverted, 1);
  const oneFlipped = stl(boxFacets([0, 0, 0], [10, 10, 10]).replace(/(vertex [^\n]+)\n(vertex [^\n]+)\n(vertex [^\n]+)/, '$1\n$3\n$2'));
  assert.equal(analysis.meshHealth(oneFlipped).total.flipped, 3);
});

test('overhang map separates bed contact, ceilings and floating starts', () => {
  const single = analysis.overhangMap(stl(boxFacets([0, 0, 0], [10, 10, 10])));
  near(single.stats.bedContact, 100, 0.01); assert.equal(single.stats.severe, 0); assert.equal(single.stats.islands, 0);
  const floating = analysis.overhangMap(stl(boxFacets([0, 0, 0], [10, 10, 10]), boxFacets([20, 0, 5], [30, 10, 8])));
  near(floating.stats.severe, 100, 0.01); assert.equal(floating.stats.islands, 1);
  assert.equal(floating.paint.length, 24 * 12);
  const resting = analysis.overhangMap(stl(boxFacets([0, 0, 0], [20, 20, 4]), boxFacets([5, 5, 4], [15, 15, 9])));
  assert.equal(resting.stats.islands, 0, 'a body standing on another body is not floating');
  near(resting.stats.severe, 0);
  const sunk = analysis.overhangMap(stl(boxFacets([0, 0, 0], [20, 20, 4]), boxFacets([5, 5, 2], [15, 15, 9])));
  assert.equal(sunk.stats.islands, 0, 'nor is one sunk into it');
});

test('draft, wall thickness and part clearance read real distances', async () => {
  const plate = stl(boxFacets([0, 0, 0], [40, 40, 1]));
  near(analysis.draftMap(plate).stats.zeroDraft, 160, 0.01);
  const thick = await analysis.thicknessMap(plate, { minWall: 1.2 });
  near(thick.stats.thinnest, 1, 0.001);
  assert.ok(thick.stats.thinArea >= 3199);
  const parts = (gap: number) => analysis.clearanceMap(stl(boxFacets([0, 0, 0], [10, 10, 10]), boxFacets([10 + gap, 0, 0], [20, 10, 10])), { gap: 0.2 });
  assert.equal((await parts(0.1)).stats.tight.length, 1);
  assert.equal((await parts(0.5)).stats.tight.length, 0);
  assert.equal((await parts(0)).stats.interference.length, 0, 'touching faces are not an overlap');
  assert.equal((await parts(-1)).stats.interference.length, 1);
});

test('clearance tells contact, gap and overlap apart, however far the model reaches', async () => {
  const box = (x: number, y = 0, z = 0) => boxFacets([x, y, z], [x + 10, y + 10, z + 10]), far = boxFacets([1400, 0, 0], [1410, 10, 10]);
  const check = (...solids: string[]) => analysis.clearanceMap(stl(...solids), { gap: 0.3 }).then((r: any) => r.stats);
  const touching = await check(box(0), box(10));
  assert.deepEqual([touching.touching.length, touching.tight.length, touching.interference.length], [1, 0, 0], 'parts that touch have no gap');
  for (const extra of [[], [far]]) {
    const gap = await check(box(0), box(10.1), ...extra);
    assert.equal(gap.tight.length, 1, `a 0.1 mm gap is found${extra.length ? ' with a part 1.4 m away' : ''}`);
    assert.ok(Math.abs(gap.tight[0].gap - 0.1) < 0.002, `${gap.tight[0].gap}`);
  }
  const deep = await check(box(0), box(9.5));
  assert.equal(deep.interference.length, 1); assert.ok(Math.abs(deep.interference[0].depth - 0.5) < 0.01);
  for (const [what, min, max, depth] of [['a smaller box pushed in', [9, 2, 2], [20, 8, 8], 1], ['a box swallowed whole', [3, 3, 3], [6, 6, 6], 3], ['a corner in a corner', [9.5, 9.5, 9.5], [20, 20, 20], 0.5]] as [string, Corner, Corner, number][]) {
    const found = (await check(box(0), boxFacets(min, max))).interference;
    assert.equal(found.length, 1, what); assert.ok(found[0].depth > depth * 0.9, `${what}: ${found[0].depth}`);
  }
  // Measuring the depth of one pair searches the model again; that must not cut short the search for the next pair.
  const crowd = (await check(boxFacets([3.5, 5, 10], [14, 12, 19]), boxFacets([5.5, 11, 10.5], [15, 14.8, 14.3]), boxFacets([5.5, 11, 9], [10, 17, 11.8]), boxFacets([9, 9.5, 3], [19.5, 12.5, 12.5]))).interference;
  assert.deepEqual(crowd.map((o: any) => o.parts.replace(/part/g, '')).sort(), ['0 ↔ 1', '0 ↔ 2', '0 ↔ 3', '1 ↔ 2', '1 ↔ 3', '2 ↔ 3']);
  const twins = stl(box(0), box(10.1));
  for (const part of twins.parts) part.name = 'Cheek';
  assert.equal((await analysis.clearanceMap(twins, { gap: 0.3 })).stats.tight[0].parts, 'Cheek #0 ↔ Cheek #1', 'two bodies of one name are told apart');
});

test('mass and its centre follow the densities given per part, and name what has none', () => {
  const mass = analysis.massProperties(stl(boxFacets([0, 0, 0], [10, 10, 10]), boxFacets([20, 0, 0], [30, 10, 10])));
  const weighed = analysis.weigh(mass, [['part0', 1], ['part1', 3]]);
  assert.ok(Math.abs(weighed.grams - 4) < 1e-6); assert.ok(Math.abs(weighed.centerOfMass[0] - 20) < 1e-6, '1 g at 5 mm and 3 g at 25 mm');
  const partly = analysis.weigh(mass, [['part0', 1], ['nothing', 1]]);
  assert.equal(partly.unweighed.length, 1); assert.equal(partly.unused.length, 1);
});

test('revision diff marks only what changed', async () => {
  const before = stl(boxFacets([0, 0, 0], [10, 10, 10]));
  const same = await analysis.diffScenes(before, stl(boxFacets([0, 0, 0], [10, 10, 10])));
  assert.equal(same.summary, 'No visible change');
  const grown = await analysis.diffScenes(before, stl(boxFacets([0, 0, 0], [10, 10, 10]), boxFacets([12, 0, 0], [14, 2, 2])));
  near(grown.stats.volumeDelta, 8, 0.01); near(grown.stats.addedArea, 24, 0.01);
  assert.equal(grown.stats.removedArea, 0); assert.equal(grown.ghost.length, 0);
  const taller = await analysis.diffScenes(before, stl(boxFacets([0, 0, 0], [10, 10, 14])));
  near(taller.stats.removedArea, 100, 0.01);
});

test('3MF brings plates, filaments, painted colours, modifiers and the bed', () => {
  const tetra = '<vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/><vertex x="0" y="0" z="10"/></vertices>';
  const tris = (extra = '') => `<triangles><triangle v1="0" v2="2" v3="1"${extra}/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/></triangles>`;
  const model = `<model unit="millimeter"><resources><object id="1" type="model"><mesh>${tetra}${tris(' paint_color="8"')}</mesh></object><object id="2" type="model"><mesh>${tetra}${tris()}</mesh></object><object id="3" type="model"><components><component objectid="1"/><component objectid="2"/></components></object></resources><build><item objectid="3"/></build></model>`;
  const files: Record<string, string> = {
    '3D/3dmodel.model': model,
    'Metadata/project_settings.config': JSON.stringify({ filament_colour: ['#FF0000', '#00FF00'], filament_type: ['PLA', 'PETG'], layer_height: '0.16', printable_area: ['0x0', '256x0', '256x256', '0x256'], printer_model: 'Bambu Lab P1S' }),
    'Metadata/model_settings.config': '<config><object id="3"><metadata key="name" value="Bracket"/><metadata key="extruder" value="1"/><part id="1" subtype="normal_part"><metadata key="name" value="Body"/></part><part id="2" subtype="modifier_part"><metadata key="name" value="Dense zone"/></part></object><plate><metadata key="plater_id" value="2"/><metadata key="plater_name" value="Left"/><model_instance><metadata key="object_id" value="3"/></model_instance></plate></config>',
  };
  const locals: Buffer[] = [], central: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text), id = Buffer.from(name), crc = zlib.crc32(data);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt32LE(crc, 14); l.writeUInt32LE(data.length, 18); l.writeUInt32LE(data.length, 22); l.writeUInt16LE(id.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(id.length, 28); c.writeUInt32LE(at, 42);
    locals.push(l, id, data); central.push(c, id); at += 30 + id.length + data.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(3, 8); end.writeUInt16LE(3, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  const scene = cad.parse3MF(new Uint8Array(Buffer.concat([...locals, dir, end])), 'bracket.3mf');
  assert.deepEqual(scene.print.bed, [256, 256]);
  assert.equal(scene.print.layerHeight, 0.16);
  assert.deepEqual(scene.print.filaments[1], { color: '#00ff00', type: 'PETG' });
  assert.deepEqual(scene.print.plates, [{ id: 2, name: 'Left', objects: 1 }]);
  assert.equal(scene.parts[0].name, 'Body'); assert.equal(scene.parts[0].plate, 2);
  assert.equal(scene.parts[1].role, 'modifier'); assert.equal(scene.parts[1].hidden, true);
  assert.deepEqual([...scene.vertexColors.slice(0, 3)], [0, 255, 0], 'painted with filament 2');
  assert.deepEqual([...scene.vertexColors.slice(12, 15)], [255, 0, 0], 'unpainted triangles keep filament 1');
  assert.equal(analysis.layerInfo(scene).count, 63);
});

test('splat depth order is back to front and picking finds the nearest point', () => {
  const positions = Float32Array.from([0, 0, 1, 0, 0, 3, 0, 0, 2]);
  assert.deepEqual([...analysis.sortByDepth(positions, 3, [0, 0, 1], new Uint32Array(3))], [1, 2, 0]);
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  assert.equal(analysis.pickCloud({ kind: 'points', count: 3, positions, colors: new Uint8Array(12).fill(255) }, identity, 50, 50, 100, 100), 0);
  assert.equal(analysis.pickCloud({ kind: 'points', count: 3, positions, colors: new Uint8Array(12).fill(255) }, identity, 5, 5, 100, 100), -1);
});

test('a binary STL is one body, so its picking regions do not read as open edges', () => {
  const text = `solid box\n${boxFacets([0, 0, 0], [10, 20, 30])}\nendsolid box`;
  const v = [...text.matchAll(/vertex (\S+) (\S+) (\S+)/g)].map((m) => m.slice(1, 4).map(Number));
  const bytes = Buffer.alloc(84 + (v.length / 3) * 50);
  bytes.writeUInt32LE(v.length / 3, 80);
  v.forEach((p, i) => p.forEach((n, c) => bytes.writeFloatLE(n, 84 + Math.floor(i / 3) * 50 + 12 + (i % 3) * 12 + c * 4)));
  const scene = cad.parseSTL(new Uint8Array(bytes), 'box.stl'), health = analysis.meshHealth(scene);
  assert.equal(scene.parts.length, 6);
  assert.deepEqual([health.watertight, health.total.open, health.total.shells], [true, 0, 1]);
  near(analysis.massProperties(scene).total.volume, 6000, 0.01);
});

test('build plates follow the slicer project: one bed under each plate', () => {
  const scene = stl(boxFacets([0, 0, 2], [10, 10, 10]), boxFacets([300, 0, 2], [320, 10, 10]));
  assert.equal(analysis.platesOf(scene).length, 1);
  scene.parts[1].plate = 2;
  assert.deepEqual(analysis.platesOf(scene).map((p: { size: number[] }) => p.size.map(Math.round)), [[10, 10, 8], [20, 10, 8]]);
  scene.print = { bed: [180, 180] };
  const lines = analysis.bedLines(scene, 'z');
  assert.ok([...lines].every((v: number, i: number) => i % 3 !== 2 || v === 2), 'the grid sits on the lowest layer');
  near(Math.min(...lines), -85);
});

test('cad solve GLB fields retain true displacement in mm and a volume peak above the skin', () => {
  const { bin, ...buffers } = packed(
    { type: 'VEC3', data: [0,0,0, 1,0,0, 0,1,0] },
    { type: 'SCALAR', data: [0,5,10] },
    { type: 'VEC3', data: [0,0,0, 0.003,0.004,0, 0,0,0.001] },
  );
  const read = (generator: string) => cad.parseGLTF(glb({
    ...buffers, meshes: [{ extras: { generator, deformation_scale: 12, safety_factor: 1.5, fields: [{ attribute: '_VON_MISES', max: 20 }] },
      primitives: [{ attributes: { POSITION: 0, _VON_MISES: 1, _DISPLACEMENT: 2 } }] }],
  }, bin));
  const scene = read('cad solve');
  assert.equal(analysis.detectProfile(scene, 'result.glb'), 'engineering');
  const stress = analysis.simulationMap(scene, 'stress');
  assert.equal(stress.stats.peak, 20);
  assert.equal(stress.stats.surfaceMax, 10);
  assert.equal(stress.stats.safetyFactor, 1.5);
  assert.equal(stress.paint.length, 12);
  near(analysis.simulationMap(scene, 'displacement').stats.peak, 5);
  assert.equal(analysis.simulationMap(read('unrelated'), 'stress'), null);
});

test('mesh controls use physical bodies, a fixed pivot and immutable rest geometry', () => {
  const scene = stl(boxFacets([0,0,0], [1,1,1]), boxFacets([2,0,0], [4,1,1]));
  const controls = [
    { type: 'stretch', axis: 'x', name: 'Width', bodies: [1], start: 2, min: 1, max: 4, value: 2, step: 1 },
    { type: 'hinge', axis: 'z', name: 'Lid', bodies: [1], pivot: [2,0,0], min: 0, max: 90, value: 0, step: 1 },
    { type: 'slide', axis: 'z', name: 'Lift', bodies: [1], min: 0, max: 10, value: 0, step: 1 },
  ];
  const spec = analysis.designSpec(scene, { controls, order: [1,0] });
  const result = cad.finalizeScene({ mode: '3d', parts: structuredClone(scene.parts), triList: analysis.designMesh(scene, spec.controls, [4,90,5]) });
  assert.deepEqual(result.parts[0].bounds, scene.parts[0].bounds);
  assert.deepEqual(result.parts[1].bounds.max, [2,4,6]);
  assert.deepEqual(scene.parts[1].bounds.max, [4,1,1]);
  assert.throws(() => analysis.designSpec(scene, { controls, order: [1,1] }), /every body/);
  assert.throws(() => analysis.designSpec(scene, { controls: [{ ...controls[0], bodies: [2] }] }), /Invalid/);
});
