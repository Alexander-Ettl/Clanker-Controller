const test: typeof import('node:test').default = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { engineSceneToGlb } = require('../lib/engine-scenes.ts');
const { parseGodotBinary, godotSurface, godotValue } = require('../lib/godot-binary.ts');
const { SceneGlb, packGltf, parseGlb, box } = require('../lib/scene-glb.ts');
const { parseArgs } = require('../lib/clanker-preview.ts');
const { detectLivePreview } = require('../lib/live-preview.ts');
const cad = require('../webview-src/scripts/cad-parsers.ts');

function project(files: Record<string, string | Buffer>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-scene-'));
  for (const [name, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), body); }
  test.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
const load = async (file: string) => fs.readFileSync(file);
/** Opens a scene the way the viewer does and returns each part's box in the engine's own Y-up axes. */
async function open(file: string) {
  const bytes = await engineSceneToGlb(file, load), scene = cad.parseGLTF(new Uint8Array(bytes), 'scene.glb'), tidy = (n: number) => Math.round(n * 1000) / 1000 + 0;
  // glTF (x, y, z) is shown as (x, -z, y).
  const yUp = (v: number[]) => [v[0], v[2], -v[1]].map(tidy);
  return { note: scene.stats.note, parts: scene.parts.map((p: any) => { const a = yUp(p.bounds.min), b = yUp(p.bounds.max); return { name: p.name, min: a.map((v, k) => Math.min(v, b[k])), max: a.map((v, k) => Math.max(v, b[k])) }; }) };
}
/** A small model file with two named boxes, as an exporter would write it. */
function twoBoxModel(): Buffer {
  const glb = new SceneGlb();
  return glb.finish([glb.node('Door', null, [], { mesh: glb.mesh(box([1, 2, 1])) }), glb.node('Wall', null, [], { mesh: glb.mesh(box([4, 1, 1])) })]);
}

const TRIANGLE = 'PackedByteArray(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 128, 63, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 128, 63, 0, 0, 0, 0)';

test('Godot scenes show shapes, nested scenes, model files and grids where the engine puts them', async () => {
  const root = project({
    'project.godot': '',
    'props/lamp.tscn': '[gd_scene format=3]\n[sub_resource type="CylinderMesh" id="1"]\ntop_radius = 0.5\nheight = 4.0\n\n[node name="Lamp" type="Node3D"]\n\n[node name="Post" type="MeshInstance3D" parent="."]\ntransform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0)\nmesh = SubResource("1")\n',
    'props/house.glb': twoBoxModel(), 'props/house.glb.import': '[params]\nnodes/root_scale=0.5\n',
    'level.tscn': `[gd_scene format=3]
[ext_resource type="PackedScene" path="res://props/lamp.tscn" id="1_a"]
[ext_resource type="PackedScene" path="res://props/house.glb" id="2_b"]
[ext_resource type="PackedScene" path="res://props/gone.glb" id="3_c"]
[sub_resource type="BoxMesh" id="Box"]
size = Vector3(1, 1, 3)
[sub_resource type="ArrayMesh" id="Baked"]
_surfaces = [{
"format": 34359738369,
"primitive": 3,
"vertex_count": 3,
"vertex_data": ${TRIANGLE}
}]
[sub_resource type="MeshLibrary" id="Tiles"]
item/2/mesh = SubResource("Box")

[node name="Level" type="Node3D"]

[node name="Turned" type="MeshInstance3D" parent="."]
transform = Transform3D(0, 0, 1, 0, 1, 0, -1, 0, 0, 10, 0, 5)
mesh = SubResource("Box")

[node name="Hidden" type="MeshInstance3D" parent="."]
visible = false
mesh = SubResource("Box")

[node name="Lamp" parent="." instance=ExtResource("1_a")]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, -6, 0, 0)

[node name="House" parent="Lamp" instance=ExtResource("2_b")]

[node name="Gone" parent="." instance=ExtResource("3_c")]

[node name="Baked" type="MeshInstance3D" parent="."]
mesh = SubResource("Baked")

[node name="Grid" type="GridMap" parent="."]
mesh_library = SubResource("Tiles")
cell_size = Vector3(4, 4, 4)
data = {
"cells": PackedInt32Array(65535, 0, 2, 2, 1, 1048578)
}
`,
  });
  const { parts, note } = await open(path.join(root, 'level.tscn')), named = (name: string) => parts.filter((p: any) => p.name === name);
  assert.deepEqual(named('Turned')[0], { name: 'Turned', min: [8.5, -0.5, 4.5], max: [11.5, 0.5, 5.5] }, 'a quarter turn swaps length and width');
  assert.equal(named('Hidden').length, 0);
  assert.deepEqual([named('Post')[0].min[1], named('Post')[0].max[1]], [0, 4]);
  assert.deepEqual(named('Door')[0], { name: 'Door', min: [-6.25, -0.5, -0.25], max: [-5.75, 0.5, 0.25] }, 'a model keeps its parent and import scale');
  assert.deepEqual(named('Baked')[0].max, [1, 1, 0]);
  assert.deepEqual(named('Tile').map((p: any) => [p.min, p.max]), [[[-2.5, 1.5, 0.5], [-1.5, 2.5, 3.5]], [[8.5, 1.5, 5.5], [11.5, 2.5, 6.5]]], 'cells hold signed positions and a rotation');
  assert.match(note, /^Not shown: gone\.glb$/);
});

test('Godot packed vertex data is read in the current, compressed and pre-4.2 layouts', () => {
  const text = (raw: string) => godotSurface(godotValue(raw));
  const plain = text(`{ "format": 34359738369, "primitive": 3, "vertex_count": 3, "vertex_data": ${TRIANGLE} }`);
  assert.deepEqual(plain.positions, [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.deepEqual(plain.indices, [0, 2, 1], 'front faces turn over between Godot and glTF');
  // Straight-up normal: octahedral (0.5, 0.5) is +Z in Godot's encoding.
  const up = Buffer.alloc(4); up.writeUInt16LE(32768, 0); up.writeUInt16LE(32768, 2);
  const at = (x: number, y: number) => { const b = Buffer.alloc(12); b.writeFloatLE(x, 0); b.writeFloatLE(y, 4); return b; };
  const corners = [at(0, 0), at(1, 0), at(0, 1)];
  for (const [label, format, data] of [
    ['current', 2 ** 35 + 3, Buffer.concat([...corners, up, up, up])],
    ['pre-4.2', 3, Buffer.concat(corners.flatMap((c) => [c, up]))],
  ] as [string, number, Buffer][]) {
    const s = godotSurface({ format, primitive: 3, vertex_count: 3, vertex_data: data });
    assert.deepEqual(s.positions, [0, 0, 0, 1, 0, 0, 0, 1, 0], label);
    assert.ok(s.normals[8] > 0.999, label);
  }
  // Compressed: 16-bit positions inside the box, then the frame as axis and angle. No turn leaves +Z.
  const small = Buffer.alloc(36);
  [[0, 0, 0], [65535, 0, 0], [0, 65535, 65535]].forEach((v, i) => { v.forEach((n, k) => small.writeUInt16LE(n, i * 8 + k * 2)); small.writeUInt16LE(32768, i * 8 + 6); small.writeUInt16LE(65535, 24 + i * 4); small.writeUInt16LE(32768, 26 + i * 4); });
  const s = godotSurface({ format: 2 ** 35 + 2 ** 29 + 3, primitive: 3, vertex_count: 3, vertex_data: small, aabb: { args: [-1, 0, 2, 4, 6, 8] } });
  assert.deepEqual(s.positions, [-1, 0, 2, 3, 0, 2, -1, 6, 10]);
  assert.ok(s.normals[2] > 0.999);
  assert.equal(godotSurface({ format: 1, primitive: 1, vertex_count: 3, vertex_data: Buffer.alloc(36) }), null, 'lines are not a surface');
  assert.equal(godotSurface({ format: 1, primitive: 3, vertex_count: 300, vertex_data: Buffer.alloc(36) }), null, 'short data is refused');
});

test('Godot binary resources and scenes read like their text versions', () => {
  const u32 = (...v: number[]) => { const b = Buffer.alloc(v.length * 4); v.forEach((n, i) => b.writeUInt32LE(n >>> 0, i * 4)); return b; };
  const str = (s: string) => Buffer.concat([u32(Buffer.byteLength(s) + 1), Buffer.from(`${s}\0`)]);
  const float = (...v: number[]) => { const b = Buffer.alloc(v.length * 4); v.forEach((n, i) => b.writeFloatLE(n, i * 4)); return b; };
  const names = ['size', '_bundled', 'names', 'variants', 'node_count', 'nodes'];
  const key = (n: string) => Buffer.concat([u32(5), str(n)]);
  const boxMesh = Buffer.concat([str('BoxMesh'), u32(1), u32(0, 12), float(1, 2, 3)]);
  const table = [-1, -1, 2, 0, -1, 0, 0, 0, 0, 3, 1, -1, 1, 4, 0, 0];
  const scene = Buffer.concat([str('PackedScene'), u32(1), u32(1, 26, 4),
    key('names'), u32(34, 5), ...['Root', 'Crate', 'Node3D', 'MeshInstance3D', 'mesh'].map(str), key('variants'), u32(30, 1, 24, 2, 0), key('node_count'), u32(3, 2), key('nodes'), u32(32, table.length, ...table)]);
  const build = (start: number) => Buffer.concat([Buffer.from('RSRC'), u32(0, 0, 4, 4, 5), str('PackedScene'), u32(0, 0, 0, 0, 0), Buffer.alloc(44), u32(names.length), ...names.map(str), u32(0), u32(2), str('local://1'), u32(start, 0), str('local://2'), u32(start + boxMesh.length, 0)]);
  const head = build(build(0).length), sections = parseGodotBinary(Buffer.concat([head, boxMesh, scene]));
  assert.equal(sections.find((s: any) => s.attrs.type === 'BoxMesh').props.size, 'Vector3(1, 2, 3)');
  assert.deepEqual(sections.filter((s: any) => s.kind === 'node').map((s: any) => [s.attrs, { ...s.props }]), [
    [{ name: 'Root', type: 'Node3D' }, {}], [{ name: 'Crate', parent: '.', type: 'MeshInstance3D' }, { mesh: 'SubResource("0")' }],
  ]);
  assert.throws(() => parseGodotBinary(Buffer.from('nope')), /Not a Godot/);
});

const meta = (guid: string, more = '') => `fileFormatVersion: 2\nguid: ${guid}\n${more}`;
const object = (id: number, name: string, mesh: string, at: string, more = '', parent = 0) => `--- !u!1 &${id}
GameObject:
  m_Name: ${name}
  m_IsActive: 1
--- !u!4 &${id + 1}
Transform:
  m_GameObject: {fileID: ${id}}
  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}
  m_LocalPosition: ${at}
  m_LocalScale: {x: 1, y: 1, z: 1}
  m_Father: {fileID: ${parent}}
--- !u!33 &${id + 2}
MeshFilter:
  m_GameObject: {fileID: ${id}}
  m_Mesh: ${mesh}
--- !u!23 &${id + 3}
MeshRenderer:
  m_GameObject: {fileID: ${id}}
  m_Enabled: 1
${more}`;
const CUBE = '{fileID: 10202, guid: 0000000000000000e000000000000000, type: 0}';

test('Unity scenes mirror into glTF, resolve prefabs and pick meshes by the import table', async () => {
  const [prefab, model, paint] = ['a', 'b', 'c'].map((c) => c.repeat(32)), yaml = '%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n';
  const root = project({
    'ProjectSettings/x.txt': '',
    'Assets/Crate.prefab': yaml + object(100, 'Crate', CUBE, '{x: 50, y: 0, z: 0}'), 'Assets/Crate.prefab.meta': meta(prefab),
    'Assets/House.glb': twoBoxModel(), 'Assets/House.glb.meta': meta(model, 'ModelImporter:\n  fileIDToRecycleName:\n    4300000: Door\n    4300002: Wall\n'),
    'Assets/Paint.mat': `${yaml}--- !u!21 &2100000\nMaterial:\n  m_Name: Paint\n  m_SavedProperties:\n    m_Floats:\n    - _Glossiness: 0.25\n    m_Colors:\n    - _Color: {r: 1, g: 0, b: 0, a: 1}\n`, 'Assets/Paint.mat.meta': meta(paint),
    'Assets/Main.unity': `${yaml}${object(200, 'Box', CUBE, '{x: 3, y: 1, z: 2}', `  m_Materials:\n  - {fileID: 2100000, guid: ${paint}, type: 2}\n`)}${object(300, 'Child', CUBE, '{x: 0, y: 2, z: 0}', '', 201)}${object(400, 'Entrance', `{fileID: 4300000, guid: ${model}, type: 3}`, '{x: 0, y: 0, z: 9}')}--- !u!1001 &500
PrefabInstance:
  m_Modification:
    m_TransformParent: {fileID: 0}
    m_Modifications:
    - target: {fileID: 101, guid: ${prefab}, type: 3}
      propertyPath: m_LocalPosition.x
      value: -7
    - target: {fileID: 100, guid: ${prefab}, type: 3}
      propertyPath: m_Name
      value: Placed
  m_SourcePrefab: {fileID: 100100000, guid: ${prefab}, type: 3}
`,
    'Assets/Baked.unity': Buffer.from([0, 0, 1, 2, 3, 4]),
  });
  const file = path.join(root, 'Assets/Main.unity'), { parts, note } = await open(file), named = (name: string) => parts.find((p: any) => p.name === name);
  assert.deepEqual(named('Box'), { name: 'Box', min: [-3.5, 0.5, 1.5], max: [-2.5, 1.5, 2.5] }, 'x flips, y and z stay');
  assert.deepEqual(named('Child').min, [-3.5, 2.5, 1.5]);
  assert.deepEqual(named('Door'), { name: 'Door', min: [-0.5, -1, 8.5], max: [0.5, 1, 9.5] }, 'the object is called Entrance, its mesh Door');
  assert.equal(named('Wall'), undefined);
  assert.deepEqual(named('Crate').min, [6.5, -0.5, -0.5], 'the instance position replaces the prefab position');
  assert.equal(note || '', '');
  const material = parseGlb(await engineSceneToGlb(file, load)).json.materials[0];
  assert.deepEqual([material.pbrMetallicRoughness.baseColorFactor, material.pbrMetallicRoughness.roughnessFactor], [[1, 0, 0, 1], 0.75]);
  await assert.rejects(engineSceneToGlb(path.join(root, 'Assets/Baked.unity'), load), /Force Text/);
});

test('a glTF with side files becomes one GLB and names textures it lacks', () => {
  const bin = Buffer.from(Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const json = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }], bufferViews: [{ buffer: 0, byteLength: 36 }], buffers: [{ uri: 'tri%20one.bin', byteLength: 36 }], images: [{ uri: 'skin.png' }] };
  const root = project({ 'tri.gltf': JSON.stringify(json), 'tri one.bin': bin, 'alone.gltf': JSON.stringify({ ...json, buffers: [{ uri: 'data:;base64,AAAA' }], images: [] }), 'far.gltf': JSON.stringify({ ...json, buffers: [{ uri: 'https://example.com/a.bin' }] }) });
  const scene = cad.parseGLTF(new Uint8Array(packGltf(path.join(root, 'tri.gltf'))), 'tri.glb');
  assert.equal(scene.stats.triangles, 1);
  assert.equal(scene.stats.note, 'Textures not shown: skin.png');
  assert.equal(packGltf(path.join(root, 'alone.gltf')), null, 'already self-contained');
  assert.throws(() => packGltf(path.join(root, 'far.gltf')), /points outside/);
});

test('a skinned mesh follows its joints', () => {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], floats = (v: number[]) => Buffer.from(Float32Array.from(v).buffer);
  const glb = new SceneGlb(), j = glb.json, raw = (bytes: Buffer, componentType: number, count: number, type: string) => j.accessors.push({ bufferView: glb.view(bytes), componentType, count, type }) - 1;
  const attributes = { POSITION: raw(floats([0, 0, 0, 1, 0, 0, 0, 1, 0]), 5126, 3, 'VEC3'), JOINTS_0: raw(Buffer.alloc(12), 5121, 3, 'VEC4'), WEIGHTS_0: raw(floats([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), 5126, 3, 'VEC4') };
  j.meshes.push({ primitives: [{ attributes }] });
  j.skins.push({ joints: [1], inverseBindMatrices: raw(floats(identity), 5126, 1, 'MAT4') });
  j.nodes.push({ name: 'Body', mesh: 0, skin: 0 }, { name: 'Bone' });
  j.animations.push({ name: 'Walk', samplers: [{ input: raw(floats([0, 1]), 5126, 2, 'SCALAR'), output: raw(floats([0, 0, 0, 0, 3, 0]), 5126, 2, 'VEC3') }], channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }] });
  const scene = cad.parseGLTF(new Uint8Array(glb.finish([0, 1])), 'walk.glb'), pose = cad.poseRig(scene, 0, 1);
  assert.ok(scene.positions.every(Number.isFinite));
  assert.ok(Math.abs(pose.positions[2] - 3) < 1e-6, 'the bone lifts the skin by 3');
});

test('animate accepts a clip, length and frame rate', () => {
  const { cmd, opts } = parseArgs(['animate', 'hero.fbx', '--clip', 'Wave', '--seconds', '2.5', '--fps', '24', '--out', 'x.mp4']);
  assert.deepEqual([cmd, opts.clip, opts.seconds, opts.fps, opts.out], ['animate', 'Wave', 2.5, 24, 'x.mp4']);
  assert.equal(parseArgs(['animate', 'a.glb', '--turntable']).opts.clip, 'none');
  assert.throws(() => parseArgs(['animate', 'a.glb', '--fps', '500']), /--fps/);
  const filmed = parseArgs(['animate', 'a.step', '--motion', 'lid.clanker-motion.json', '--check', 'clearance', '--limit', '0.2']).opts;
  assert.deepEqual([filmed.motion, filmed.check, filmed.limit], ['lid.clanker-motion.json', 'clearance', 0.2]);
});

test('a three.js project on a Vite dev server opens as a live web preview', () => {
  const found = detectLivePreview({ command: 'npm run dev', output: '\n  VITE v7.1.0  ready in 312 ms\n\n  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host to expose\n' });
  assert.match(JSON.stringify(found), /localhost:5173/);
});
