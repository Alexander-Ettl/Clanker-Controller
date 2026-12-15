'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cad = require('../webview-src/scripts/cad-parsers.ts');
const { cleanMarkup, writeMarkup, markupPrompt } = require('../lib/markup.js');

function makeBinaryStlCube(size = 20) {
  const s = size / 2;
  const tris = [
    [[-s, -s, s], [s, -s, s], [s, s, s]], [[-s, -s, s], [s, s, s], [-s, s, s]],
    [[-s, -s, -s], [s, s, -s], [s, -s, -s]], [[-s, -s, -s], [-s, s, -s], [s, s, -s]],
    [[-s, -s, -s], [s, -s, -s], [s, -s, s]], [[-s, -s, -s], [s, -s, s], [-s, -s, s]],
    [[-s, s, -s], [s, s, s], [s, s, -s]], [[-s, s, -s], [-s, s, s], [s, s, s]],
    [[s, -s, -s], [s, s, -s], [s, s, s]], [[s, -s, -s], [s, s, s], [s, -s, s]],
    [[-s, -s, -s], [-s, s, s], [-s, s, -s]], [[-s, -s, -s], [-s, -s, s], [-s, s, s]],
  ];
  const buf = new Uint8Array(84 + tris.length * 50);
  const dv = new DataView(buf.buffer);
  dv.setUint32(80, tris.length, true);
  tris.forEach((t, i) => {
    const o = 84 + i * 50;
    for (let v = 0; v < 3; v++) {
      dv.setFloat32(o + 12 + v * 12, t[v][0], true);
      dv.setFloat32(o + 16 + v * 12, t[v][1], true);
      dv.setFloat32(o + 20 + v * 12, t[v][2], true);
    }
  });
  return buf;
}

test('parses binary and multi-solid ASCII STL', () => {
  const bin = cad.parseSTL(makeBinaryStlCube(20), 'cube.stl');
  assert.equal(bin.mode, '3d');
  assert.equal(bin.format, 'STL');
  assert.equal(bin.stats.triangles, 12);
  assert.equal(bin.parts.length, 6);
  assert.deepEqual([...new Set(bin.triGroups)], [0], 'directional regions belong to the same connected shell');
  assert.deepEqual(bin.bounds.size, [20, 20, 20]);

  const ascii = `
solid Bracket_Base
  facet normal 0 0 1
    outer loop
      vertex 0 0 0
      vertex 10 0 0
      vertex 10 10 0
    endloop
  endfacet
endsolid Bracket_Base
solid Flange_Top
  facet normal 0 0 1
    outer loop
      vertex 0 0 5
      vertex 10 0 5
      vertex 0 10 5
    endloop
  endfacet
endsolid Flange_Top
`;
  const asc = cad.parseSTL(ascii, 'bracket.stl');
  assert.equal(asc.stats.triangles, 2);
  assert.deepEqual(asc.parts.map((p) => p.name), ['Bracket_Base', 'Flange_Top']);
});

test('parses multi-part OBJ with quads and negative indices', () => {
  const obj = `
o Housing
v 0 0 0
v 10 0 0
v 10 10 0
v 0 10 0
f 1 2 3 4
o Cover
v 0 0 5
v 10 0 5
v 10 10 5
v 0 10 5
f -4 -3 -2 -1
`;
  const scene = cad.parseOBJ(obj, 'enclosure.obj');
  assert.equal(scene.format, 'OBJ');
  assert.equal(scene.stats.triangles, 4);
  assert.deepEqual(scene.parts.map((p) => p.name), ['Housing', 'Cover']);
});

test('streams OBJ across split lines and preserves local indices and KeyShot colors', async () => {
  const chunks = ['# OBJ Export by Luxion KeyShot\ng Assembly\r', '\nusemtl color:12:34:56\nv 0 0 0\nv 1',
    ' 0 0\nv 0 1 0\nf -3/-3 -2/-2 -1/-1\ng Assembly\nusemtl color:56:34:12\nf 1 2 3'];
  const stream = new ReadableStream({ start(controller) {
    for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
    controller.close();
  } });
  const scene = await cad.parseOBJStream(stream, 'assembly.obj');
  assert.equal(scene.stats.triangles, 2);
  assert.deepEqual(scene.parts.map(part => part.color), ['#0c2238', '#38220c']);
  assert.deepEqual([...scene.triParts], [0, 1]);
  assert.deepEqual([...scene.positions.subarray(0, 9)], [0, 0, 0, 1, 0, 0, 0, 1, 0]);
});

test('parses STEP ISO 10303-21 solid faces and circular arcs', () => {
  const step = `ISO-10303-21;
HEADER;
FILE_NAME('plate.step','2026-11-28',(''),(''),'','','');
ENDSEC;
DATA;
#1 = CARTESIAN_POINT('',(0.,0.,0.));
#2 = CARTESIAN_POINT('',(40.,0.,0.));
#3 = CARTESIAN_POINT('',(40.,20.,0.));
#4 = CARTESIAN_POINT('',(0.,20.,0.));
#5 = VERTEX_POINT('',#1);
#6 = VERTEX_POINT('',#2);
#7 = VERTEX_POINT('',#3);
#8 = VERTEX_POINT('',#4);
#10 = EDGE_CURVE('',#5,#6,#100,.T.);
#11 = EDGE_CURVE('',#6,#7,#101,.T.);
#12 = EDGE_CURVE('',#7,#8,#102,.T.);
#13 = EDGE_CURVE('',#8,#5,#103,.T.);
#20 = ORIENTED_EDGE('',*,*,#10,.T.);
#21 = ORIENTED_EDGE('',*,*,#11,.T.);
#22 = ORIENTED_EDGE('',*,*,#12,.T.);
#23 = ORIENTED_EDGE('',*,*,#13,.T.);
#30 = EDGE_LOOP('',(#20,#21,#22,#23));
#31 = FACE_OUTER_BOUND('',#30,.T.);
#40 = ADVANCED_FACE('Top_Plate',(#31),#99,.T.);
#50 = CLOSED_SHELL('',(#40));
#60 = MANIFOLD_SOLID_BREP('Enclosure_Body',#50);
ENDSEC;
END-ISO-10303-21;`;
  const scene = cad.parseSTEP(step, 'plate.step');
  assert.equal(scene.format, 'STEP');
  assert.equal(scene.stats.triangles, 2);
  assert.equal(scene.stats.edges, 4);
  assert.equal(scene.parts[0].name, 'Enclosure_Body');
  assert.deepEqual(scene.bounds.size, [40, 20, 0]);
});

test('parses IGES lines, arcs, and NURBS surfaces with labels', () => {
  const pad72 = (s) => s.padEnd(72, ' ');
  const pad64 = (s, ptr) => s.padEnd(64, ' ') + String(ptr).padStart(8, ' ');
  const dLine = (cols, seq) => cols.map((c) => String(c).padStart(8, ' ')).join('') + 'D' + String(seq).padStart(7, ' ');
  const iges = [
    pad72('1H,,1H;,10Hsample.igs;') + 'G      1',
    dLine([110, 1, 0, 0, 1, 0, 0, 0, 0], 1),
    dLine([110, 0, 0, 1, 0, 0, 0, 'RIB_EDGE', 0], 2),
    dLine([100, 2, 0, 0, 2, 0, 0, 0, 0], 3),
    dLine([100, 0, 0, 1, 0, 0, 0, 'BOSS_ARC', 0], 4),
    pad64('110,0.,0.,0.,30.,0.,10.;', 1) + 'P      1',
    pad64('100,5.,15.,10.,20.,10.,20.,10.;', 3) + 'P      2',
  ].join('\n');
  const scene = cad.parseIGES(iges, 'sample.igs');
  assert.equal(scene.format, 'IGES');
  assert.equal(scene.stats.edges, 2);
  assert.deepEqual(scene.parts.map((p) => p.name), ['RIB_EDGE', 'BOSS_ARC']);
});

test('parses DXF layers, blocks, lines, polylines, circles, and text', () => {
  const dxf = [
    '0', 'SECTION', '2', 'TABLES',
    '0', 'LAYER', '2', 'OUTLINE', '62', '4',
    '0', 'LAYER', '2', 'HOLES', '62', '1',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', 'OUTLINE', '70', '1', '10', '0', '20', '0', '10', '100', '20', '0', '10', '100', '20', '60', '10', '0', '20', '60',
    '0', 'CIRCLE', '8', 'HOLES', '10', '20', '20', '30', '40', '8',
    '0', 'TEXT', '8', 'OUTLINE', '10', '5', '20', '5', '40', '3', '1', 'FRONT PANEL 100x60',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');
  const scene = cad.parseDXF(dxf, 'panel.dxf');
  assert.equal(scene.mode, '2d');
  assert.equal(scene.format, 'DXF');
  assert.equal(scene.stats.edges, 2);
  assert.equal(scene.texts.length, 1);
  assert.deepEqual(scene.parts.map((p) => p.name), ['OUTLINE', 'HOLES']);
});

test('parses DWG header version and extracts embedded PNG preview sentinel', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(32).fill(0)]);
  const sentinel = [0x1f, 0x25, 0x6d, 0x07, 0xd4, 0x36, 0x28, 0x28, 0x9d, 0x57, 0xca, 0x3f, 0x9d, 0x44, 0x10, 0x2b];
  const dwg = new Uint8Array(256);
  dwg.set(new TextEncoder().encode('AC1032'), 0);
  dwg.set(sentinel, 32);
  dwg[32 + 20] = 1;
  dwg[32 + 21] = 6;
  const dv = new DataView(dwg.buffer);
  dv.setUint32(32 + 22, 128, true);
  dv.setUint32(32 + 26, png.length, true);
  dwg.set(png, 128);
  const scene = cad.parseDWG(dwg, 'floorplan.dwg');
  assert.equal(scene.format, 'DWG');
  assert.match(scene.stats.version, /AC1032/);
  assert.ok(scene.previewImage?.startsWith('data:image/png;base64,'));
});

test('markupPrompt formats CAD camera view, highlighted parts, 3D paint, measurements, and marks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-cad-markup-'));
  const img = path.join(dir, 'housing-cad-edited.png');
  fs.writeFileSync(img, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const clean = cleanMarkup({
    width: 1280,
    height: 800,
    cad: {
      format: 'STEP',
      mode: '3d',
      view: 'yaw 35°, pitch 25°, zoom 1.0x (shaded)',
      selectedParts: ['Housing_Top', 'Rib_2'],
      bounds: '120 × 68 × 44 mm',
      measurements: [{ label: 'Hole Ø', text: 'Ø 12.000 mm' }, { label: 'Face–Face', text: '122.000 mm' }],
      paintedRegions: [{ tool: 'brush', color: 'yellow', parts: ['Front_Face'], center: [10, 0, 20], unit: 'mm' }],
    },
    items: [{ kind: 'pen', color: '#ff3b30', size: 8, points: [[300, 200], [500, 360]] }],
  });
  writeMarkup(img, '/proj/housing.step', clean);
  const prompt = markupPrompt(img);
  assert.match(prompt, /CAD markup:/);
  assert.match(prompt, /STEP 3D/);
  assert.match(prompt, /highlighted parts: Housing_Top, Rib_2/);
  assert.match(prompt, /3D measurements: Hole Ø: Ø 12\.000 mm; Face–Face: 122\.000 mm\./);
  assert.match(prompt, /3D surface paint: yellow brush on Front_Face near \(10, 0, 20\) mm\./);
  assert.match(prompt, /source CAD file is at \/proj\/housing\.step/);
  assert.match(prompt, /red pen marks around/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('parses STEP cylindrical hole, planar face with inner hole, and complex rational NURBS surface', () => {
  const step = `ISO-10303-21;
DATA;
#1 = CARTESIAN_POINT('',(0.,0.,0.));
#2 = CARTESIAN_POINT('',(40.,0.,0.));
#3 = CARTESIAN_POINT('',(40.,40.,0.));
#4 = CARTESIAN_POINT('',(0.,40.,0.));
#5 = CARTESIAN_POINT('',(20.,20.,0.));
#500 = CARTESIAN_POINT('',(20.,20.,10.));
#6 = CARTESIAN_POINT('',(26.,20.,0.));
#7 = CARTESIAN_POINT('',(26.,20.,10.));
#8 = DIRECTION('',(0.,0.,1.));
#9 = DIRECTION('',(1.,0.,0.));
#10 = AXIS2_PLACEMENT_3D('',#5,#8,#9);
#100 = AXIS2_PLACEMENT_3D('',#500,#8,#9);
#11 = VERTEX_POINT('',#1); #12 = VERTEX_POINT('',#2); #13 = VERTEX_POINT('',#3); #14 = VERTEX_POINT('',#4);
#15 = VERTEX_POINT('',#6); #16 = VERTEX_POINT('',#7);
#20 = CIRCLE('',#10,6.);
#200 = CIRCLE('',#100,6.);
#21 = EDGE_CURVE('',#11,#12,#0,.T.); #22 = EDGE_CURVE('',#12,#13,#0,.T.); #23 = EDGE_CURVE('',#13,#14,#0,.T.); #24 = EDGE_CURVE('',#14,#11,#0,.T.);
#25 = EDGE_CURVE('',#15,#15,#20,.T.);
#26 = EDGE_CURVE('',#16,#16,#200,.T.);
#31 = ORIENTED_EDGE('',*,*,#21,.T.); #32 = ORIENTED_EDGE('',*,*,#22,.T.); #33 = ORIENTED_EDGE('',*,*,#23,.T.); #34 = ORIENTED_EDGE('',*,*,#24,.T.);
#35 = ORIENTED_EDGE('',*,*,#25,.T.); #36 = ORIENTED_EDGE('',*,*,#26,.T.);
#40 = EDGE_LOOP('',(#31,#32,#33,#34));
#41 = EDGE_LOOP('',(#35));
#42 = EDGE_LOOP('',(#36));
#50 = FACE_OUTER_BOUND('',#40,.T.);
#51 = FACE_BOUND('',#41,.T.);
#52 = FACE_OUTER_BOUND('',#42,.T.);
#60 = PLANE('',#10);
#61 = CYLINDRICAL_SURFACE('',#10,6.);
#62 = ADVANCED_FACE('Top_Plate',(#50,#51),#60,.T.);
#63 = ADVANCED_FACE('Bore_Wall',(#51,#52),#61,.F.);
#70 = CARTESIAN_POINT('',(0.,0.,12.)); #71 = CARTESIAN_POINT('',(20.,0.,15.));
#72 = CARTESIAN_POINT('',(0.,20.,12.)); #73 = CARTESIAN_POINT('',(20.,20.,15.));
#74 = ( BOUNDED_SURFACE() B_SPLINE_SURFACE(1,1,((#70,#72),(#71,#73)),.UNSPECIFIED.,.F.,.F.,.F.) B_SPLINE_SURFACE_WITH_KNOTS((2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.) RATIONAL_B_SPLINE_SURFACE(((1.,1.),(1.,1.))) SURFACE() );
#75 = ADVANCED_FACE('Nurbs_Patch',(#50),#74,.T.);
#80 = CLOSED_SHELL('',(#62,#63,#75));
#90 = MANIFOLD_SOLID_BREP('Block_With_Hole',#80);
ENDSEC;
END-ISO-10303-21;`;
  const scene = cad.parseSTEP(step, 'hole.step');
  assert.equal(scene.format, 'STEP');
  assert.ok(scene.stats.triangles > 30, `expected cylinder + bridged hole + NURBS triangles, got ${scene.stats.triangles}`);
  const cyl = scene.cadFeatures.faces.find((f) => f.kind === 'cylinder');
  assert.ok(cyl, 'cylinder B-Rep feature extracted');
  assert.equal(cyl.diameter, 12);
  assert.equal(cyl.isHole, true);
  assert.ok(scene.cadFeatures.faces.some((f) => f.kind === 'nurbs'), 'complex rational NURBS face extracted');
  assert.ok(scene.cadFeatures.circles.some((c) => c.diameter === 12), 'exact circular hole diameter extracted');
});

test('parses IGES Fortran D exponents, NURBS surface (128), and surface of revolution (120)', () => {
  const pad72 = (s) => s.padEnd(72, ' ');
  const pad64 = (s, ptr) => s.padEnd(64, ' ') + String(ptr).padStart(8, ' ');
  const dLine = (cols, seq) => cols.map((c) => String(c).padStart(8, ' ')).join('') + 'D' + String(seq).padStart(7, ' ');
  const iges = [
    pad72('1H,,1H;,6Hrev.igs,1H1,1H1,32,38,6,308,15,1H1,1.0,2,2HMM;') + 'G      1',
    dLine([110, 1, 0, 0, 1, 0, 0, 0, 10000], 1),
    dLine([110, 0, 0, 1, 0, 0, 0, 'AXIS', 0], 2),
    dLine([110, 2, 0, 0, 1, 0, 0, 0, 10000], 3),
    dLine([110, 0, 0, 1, 0, 0, 0, 'GEN', 0], 4),
    dLine([120, 3, 0, 0, 1, 0, 0, 0, 0], 5),
    dLine([120, 0, 0, 1, 0, 0, 0, 'BOSS', 0], 6),
    pad64('110,0.0D+00,0.0D+00,0.0D+00,0.0D+00,0.0D+00,2.0D+01;', 1) + 'P      1',
    pad64('110,5.0D+00,0.0D+00,0.0D+00,5.0D+00,0.0D+00,2.0D+01;', 3) + 'P      2',
    pad64('120,1,3,0.0D+00,6.2831853D+00;', 5) + 'P      3',
  ].join('\n');
  const scene = cad.parseIGES(iges, 'rev.igs');
  assert.equal(scene.format, 'IGES');
  assert.equal(scene.unit, 'mm');
  assert.ok(scene.stats.triangles >= 24, 'surface of revolution tessellated');
  const cyl = scene.cadFeatures.faces.find((f) => f.kind === 'cylinder');
  assert.ok(cyl && Math.abs(cyl.diameter - 10) < 0.05, `expected exact Ø 10 cylinder, got ${cyl?.diameter}`);
});

test('parses deflated 3MF archive, ASCII/binary PLY, binary GLB, OFF, and AMF', () => {
  const zlib = require('node:zlib');
  // 1. Deflated 3MF ZIP archive
  const modelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter">
  <resources>
    <basematerials id="1"><base name="Teal" displaycolor="#1F9D97"/></basematerials>
    <object id="2" name="Clock_Shell" pid="1" pindex="0"><mesh>
      <vertices><vertex x="0" y="0" z="0"/><vertex x="20" y="0" z="0"/><vertex x="20" y="10" z="0"/><vertex x="0" y="10" z="5"/></vertices>
      <triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="0" v2="2" v3="3"/></triangles>
    </mesh></object>
  </resources>
  <build><item objectid="2"/></build>
</model>`;
  const rawXml = Buffer.from(modelXml, 'utf8');
  const comp = zlib.deflateRawSync(rawXml);
  const fname = Buffer.from('3D/3dmodel.model', 'utf8');
  const local = Buffer.alloc(30 + fname.length);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(rawXml.length, 22);
  local.writeUInt16LE(fname.length, 26); fname.copy(local, 30);
  const cdOff = local.length + comp.length;
  const cd = Buffer.alloc(46 + fname.length);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(rawXml.length, 24);
  cd.writeUInt16LE(fname.length, 28); cd.writeUInt32LE(0, 42); fname.copy(cd, 46);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(cdOff, 16);
  const zip = new Uint8Array(Buffer.concat([local, comp, cd, eocd]));
  const mf = cad.parseCad(zip, 'clock.3mf');
  assert.equal(mf.format, '3MF');
  assert.equal(mf.stats.triangles, 2);
  assert.equal(mf.parts[0].name, 'Clock_Shell');
  assert.equal(mf.parts[0].color, '#1f9d97');

  // 2. PLY ASCII
  const ply = `ply\nformat ascii 1.0\nelement vertex 4\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n10 0 0\n10 10 0\n0 10 0\n4 0 1 2 3\n`;
  const plyScene = cad.parseCad(ply, 'plate.ply');
  assert.equal(plyScene.format, 'PLY');
  assert.equal(plyScene.stats.triangles, 2);

  // 3. Binary GLB (glTF 2.0)
  const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]);
  const binPad = Buffer.from(positions.buffer);
  const gltfJson = Buffer.from(JSON.stringify({
    asset: { version: '2.0' },
    buffers: [{ byteLength: binPad.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binPad.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.2, 0.6, 0.8, 1] } }],
    meshes: [{ name: 'Tri_Part', primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
  }), 'utf8');
  const pad4 = (buf, fill) => {
    const r = (4 - (buf.length % 4)) % 4;
    return r ? Buffer.concat([buf, Buffer.alloc(r, fill)]) : buf;
  };
  const jBuf = pad4(gltfJson, 0x20), bBuf = pad4(binPad, 0);
  const glb = Buffer.alloc(12 + 8 + jBuf.length + 8 + bBuf.length);
  glb.write('glTF', 0); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(jBuf.length, 12); glb.writeUInt32LE(0x4e4f534a, 16); jBuf.copy(glb, 20);
  const bOff = 20 + jBuf.length;
  glb.writeUInt32LE(bBuf.length, bOff); glb.writeUInt32LE(0x004e4942, bOff + 4); bBuf.copy(glb, bOff + 8);
  const glbScene = cad.parseCad(new Uint8Array(glb), 'part.glb');
  assert.equal(glbScene.format, 'GLB');
  assert.equal(glbScene.stats.triangles, 1);
  assert.equal(glbScene.parts[0].name, 'Tri_Part');

  // 4. OFF & AMF
  const offScene = cad.parseCad('OFF\n4 1 0\n0 0 0\n8 0 0\n8 8 0\n0 8 0\n4 0 1 2 3\n', 'quad.off');
  assert.equal(offScene.format, 'OFF');
  assert.equal(offScene.stats.triangles, 2);

  const amfScene = cad.parseCad('<amf unit="millimeter"><object id="0"><mesh><vertices><vertex><coordinates><x>0</x><y>0</y><z>0</z></coordinates></vertex><vertex><coordinates><x>5</x><y>0</y><z>0</z></coordinates></vertex><vertex><coordinates><x>0</x><y>5</y><z>0</z></coordinates></vertex></vertices><volume><triangle><v1>0</v1><v2>1</v2><v3>2</v3></triangle></volume></mesh></object></amf>', 'tri.amf');
  assert.equal(amfScene.format, 'AMF');
  assert.equal(amfScene.stats.triangles, 1);
});

test('parses indexed GLB primitives sharing one POSITION accessor (Blender live-preview export)', () => {
  // A quad (4 verts) split into two material primitives with uint16 indices, plus a strided copy of the
  // vertices that takes the DataView fallback path. The node is translated in glTF Y-up space.
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
  const idx = new Uint16Array([0, 1, 2, 0, 2, 3]);
  const strided = new Float32Array([0, 0, 0, 9, 1, 0, 0, 9, 1, 1, 0, 9]); // 3 verts, stride 16 bytes
  const bin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(idx.buffer), Buffer.from(strided.buffer)]);
  const json = Buffer.from(JSON.stringify({
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 48 },
      { buffer: 0, byteOffset: 48, byteLength: 12 },
      { buffer: 0, byteOffset: 60, byteLength: 48, byteStride: 16 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
      { bufferView: 1, byteOffset: 6, componentType: 5123, count: 3, type: 'SCALAR' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC3' },
    ],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }, { pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 1] } }],
    meshes: [
      { name: 'Quad', primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }, { attributes: { POSITION: 0 }, indices: 2, material: 1 }] },
      { name: 'Strided', primitives: [{ attributes: { POSITION: 3 } }] },
    ],
    nodes: [{ name: 'Quad', mesh: 0, translation: [10, 20, 30] }, { name: 'Strided', mesh: 1 }],
    scenes: [{ nodes: [0, 1] }],
  }), 'utf8');
  const pad4 = (buf, fill) => {
    const r = (4 - (buf.length % 4)) % 4;
    return r ? Buffer.concat([buf, Buffer.alloc(r, fill)]) : buf;
  };
  const jBuf = pad4(json, 0x20);
  const glb = Buffer.alloc(12 + 8 + jBuf.length + 8 + bin.length);
  glb.write('glTF', 0); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(jBuf.length, 12); glb.writeUInt32LE(0x4e4f534a, 16); jBuf.copy(glb, 20);
  const bOff = 20 + jBuf.length;
  glb.writeUInt32LE(bin.length, bOff); glb.writeUInt32LE(0x004e4942, bOff + 4); bin.copy(glb, bOff + 8);

  const scene = cad.parseGLTF(new Uint8Array(glb), 'live.glb');
  assert.equal(scene.stats.triangles, 3);
  assert.deepEqual(scene.parts.map((p) => [p.name, p.color, p.triCount]), [['Quad', '#ff0000', 1], ['Quad', '#0000ff', 1], ['Strided', scene.parts[2].color, 1]]);
  // glTF (x, y, z) + translation -> CAD Z-up (x, -z, y): vertex 2 (1, 1, 0) lands at (11, -30, 21).
  const tri = (i) => Array.from(scene.positions.slice(i * 9, i * 9 + 9), (v) => v + 0); // drop -0
  assert.deepEqual(tri(0), [10, -30, 20, 11, -30, 20, 11, -30, 21]);
  assert.deepEqual(tri(1), [10, -30, 20, 11, -30, 21, 10, -30, 21]);
  assert.deepEqual(tri(2), [0, 0, 0, 1, 0, 0, 1, 0, 1]);
});

test('parses STEP SURFACE_CURVE arcs and trims toroidal/conical corner fillets cleanly', () => {
  const stepPath = path.join(__dirname, '..', '..', '..', 'apps', 'atlas', 'assets', 'takt-r1-enclosure-rev2.step');
  const raw = fs.readFileSync(stepPath, 'utf8');
  assert.match(raw, /SURFACE_CURVE/);
  assert.match(raw, /TOROIDAL_SURFACE/);
  const scene = cad.parseSTEP(raw, 'takt-r1-enclosure-rev2.step');
  assert.equal(scene.format, 'STEP');
  assert.equal(scene.parts.length, 7);
  assert.deepEqual(
    scene.parts.map((p) => p.name),
    ['Housing_Body_Rev2', 'Front_Bezel', 'Speaker_Baffle_2_4mm', 'Snooze_Bar', 'Tuning_Knob', 'OLED_Display', 'OLED_Clock_0715'],
  );
  assert.equal(scene.parts[0].color, '#dfd6c7');
  assert.equal(scene.parts[5].color, '#141820');
  assert.equal(scene.parts[6].color, '#ffa66b');
  assert.ok(scene.stats.triangles >= 4000, `expected smooth SolidCraft B-Rep mesh, got ${scene.stats.triangles}`);
  const size = scene.bounds.size.slice().sort((a, b) => a - b);
  assert.ok(size[0] > 50 && size[0] < 65, `expected depth ~56 mm, got ${size[0]}`);
  assert.ok(size[1] > 54 && size[1] < 66, `expected height ~59 mm, got ${size[1]}`);
  assert.ok(size[2] > 128 && size[2] < 142, `expected width ~134 mm, got ${size[2]}`);
});

test('parses DXF text-only layers, 2D SOLID fills, NURBS SPLINE, HATCH, DIMENSION, nested INSERT, OCS mirror, units, and TrueColor', () => {
  const dxf = [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$INSUNITS', '70', '1',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'TABLES',
    '0', 'LTYPE', '2', 'CENTER', '49', '1.25', '49', '-0.25', '49', '0.25', '49', '-0.25',
    '0', 'LAYER', '2', 'NOTES', '62', '4',
    '0', 'LAYER', '2', 'HIDDEN_L', '62', '-1', '6', 'DASHED',
    '0', 'LAYER', '2', 'TRUECOL', '62', '7', '420', String(0x12ab34),
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'BLOCKS',
    '0', 'BLOCK', '2', 'INNER_BLK', '10', '2', '20', '3', '30', '0',
    '0', 'POLYLINE', '8', '0', '62', '0', '70', '1',
    '0', 'VERTEX', '10', '2', '20', '3', '42', '1',
    '0', 'VERTEX', '10', '12', '20', '3', '42', '1',
    '0', 'SEQEND',
    '0', 'ENDBLK',
    '0', 'BLOCK', '2', 'OUTER_BLK', '10', '0', '20', '0', '30', '0',
    '0', 'INSERT', '8', '0', '2', 'INNER_BLK', '10', '10', '20', '20', '41', '1', '42', '1', '50', '0',
    '0', 'ENDBLK',
    '0', 'BLOCK', '2', '*D1', '10', '0', '20', '0', '30', '0',
    '0', 'LINE', '8', 'DIMS', '10', '0', '20', '-5', '11', '40', '21', '-5',
    '0', 'TEXT', '8', 'DIMS', '10', '20', '20', '-4', '40', '2', '1', '40.00%%c',
    '0', 'ENDBLK',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    // Text-only layer NOTES must survive finalizeScene and keep aligned part index
    '0', 'MTEXT', '8', 'NOTES', '10', '5', '20', '25', '40', '2.5', '71', '5', '50', '90', '3', 'LINE1\\P', '1', '45%%d %%p0.1',
    // 2D SOLID (bowtie order A, B, C, D -> perimeter A, B, D, C) must remain 2D
    '0', 'SOLID', '8', 'TRUECOL', '10', '0', '20', '0', '11', '10', '21', '0', '12', '0', '22', '5', '13', '10', '23', '5',
    // SPLINE with both control points (10) and fit points (11) must evaluate smooth NURBS curve
    '0', 'SPLINE', '8', 'TRUECOL', '70', '0', '71', '3',
    '40', '0', '40', '0', '40', '0', '40', '0', '40', '1', '40', '1', '40', '1', '40', '1',
    '10', '0', '20', '0', '10', '10', '20', '20', '10', '30', '20', '20', '10', '40', '20', '0',
    '11', '0', '21', '0', '11', '20', '21', '15', '11', '40', '21', '0',
    // HATCH solid polyline fill
    '0', 'HATCH', '8', 'TRUECOL', '70', '1', '91', '1', '92', '2', '72', '0', '73', '1', '93', '4',
    '10', '50', '20', '0', '10', '60', '20', '0', '10', '60', '20', '10', '10', '50', '20', '10',
    // Mirrored circle via OCS extrusion (0, 0, -1): x=15 in OCS -> x=-15 in WCS
    '0', 'CIRCLE', '8', 'HIDDEN_L', '10', '15', '20', '5', '40', '3', '210', '0', '220', '0', '230', '-1',
    // Nested INSERT with layer inheritance + ATTRIB
    '0', 'INSERT', '8', 'TRUECOL', '66', '1', '2', 'OUTER_BLK', '10', '5', '20', '5',
    '0', 'ATTRIB', '8', 'TRUECOL', '10', '5', '20', '3', '40', '2', '1', 'REV-B',
    '0', 'SEQEND',
    // DIMENSION referencing *D1
    '0', 'DIMENSION', '8', 'DIMS', '2', '*D1',
    // POINT
    '0', 'POINT', '8', 'TRUECOL', '10', '25', '20', '25',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');

  const scene = cad.parseDXF(dxf, 'full.dxf');
  assert.equal(scene.mode, '2d', '2D SOLID must not force DXF into 3D mode');
  assert.equal(scene.unit, 'in', '$INSUNITS=1 parses as inches');
  const notesIdx = scene.parts.findIndex((p) => p.name === 'NOTES');
  assert.ok(notesIdx >= 0, 'text-only layer NOTES is preserved');
  const mtext = scene.texts.find((t) => t.text.includes('LINE1'));
  assert.equal(mtext.part, notesIdx, 'text part index matches remapped NOTES layer');
  assert.equal(mtext.text, 'LINE1\n45° ±0.1', 'MTEXT preserves multiline \\P and decodes %%d/%%p');
  assert.equal(mtext.hAlign, 'center');
  assert.equal(mtext.vAlign, 'middle');
  assert.ok(Math.abs(mtext.rotation - Math.PI / 2) < 1e-6);

  const trueColPart = scene.parts.find((p) => p.name === 'TRUECOL');
  assert.equal(trueColPart.color, '#12ab34', 'group 420 TrueColor parsed');
  const hiddenPart = scene.parts.find((p) => p.name === 'HIDDEN_L');
  assert.equal(hiddenPart.hidden, true, 'negative ACI marks layer hidden');

  // Mirrored circle center should be at x = -15
  const mirroredCircle = scene.cadFeatures.circles.find((c) => Math.abs(c.radius - 3) < 1e-6);
  assert.ok(mirroredCircle && Math.abs(mirroredCircle.center[0] + 15) < 1e-4, `expected mirrored circle at x=-15, got ${mirroredCircle?.center}`);

  // 2D SOLID bowtie order: (0,0) -> (10,0) -> (10,5) -> (0,5)
  assert.equal(scene.fills.length, 2, 'SOLID and HATCH produce 2D fills');
  assert.deepEqual(scene.fills[0].rings[0].map((p) => [p[0], p[1]]), [[0, 0], [10, 0], [10, 5], [0, 5]]);

  // SPLINE evaluated smoothly (>16 points, monotonic X from 0 to 40, no zig-zag)
  const splineEdge = scene.edges.find((e) => e.points.length >= 20 && Math.abs(e.points[0][0]) < 1e-4 && Math.abs(e.points[e.points.length - 1][0] - 40) < 1e-4);
  assert.ok(splineEdge, 'NURBS spline evaluated smoothly');
  for (let i = 1; i < splineEdge.points.length; i++) {
    assert.ok(splineEdge.points[i][0] >= splineEdge.points[i - 1][0] - 1e-6, 'spline X must not zig-zag between ctrl and fit points');
  }

  // Nested INSERT with block base point + bulge polyline -> translated to (15, 25)..(25, 25)
  const blkPoly = scene.edges.find((e) => e.points.length >= 16 && e.part === scene.parts.indexOf(trueColPart) && Math.abs(e.points[0][0] - 15) < 1e-3 && Math.abs(e.points[0][1] - 25) < 1e-3);
  assert.ok(blkPoly, 'nested INSERT applies block base point, inherits layer 0, and expands bulge POLYLINE');

  // ATTRIB + DIMENSION text
  assert.ok(scene.texts.some((t) => t.text === 'REV-B'), 'ATTRIB after INSERT parsed');
  assert.ok(scene.texts.some((t) => t.text === '40.00Ø'), 'DIMENSION anonymous block expanded with %%c -> Ø');
  assert.equal(scene.points.length, 1, 'POINT entity parsed');
});

test('parses takt-r1-pcb.dxf with all 10 layers including text-only RF_ANTENNA and ACI 10 color', () => {
  const dxfPath = path.join(__dirname, '..', '..', '..', 'apps', 'atlas', 'assets', 'takt-r1-pcb.dxf');
  const scene = cad.parseDXF(fs.readFileSync(dxfPath, 'utf8'), 'takt-r1-pcb.dxf');
  assert.equal(scene.mode, '2d');
  assert.equal(scene.parts.length, 10);
  assert.equal(scene.stats.entities, 762);
  const antIdx = scene.parts.findIndex((p) => p.name === 'RF_ANTENNA');
  assert.ok(antIdx >= 0, 'RF_ANTENNA text-only layer preserved');
  const antText = scene.texts.find((t) => t.text === 'ANTENNA KEEP-OUT');
  assert.equal(antText.part, antIdx);
  const mountLayer = scene.parts.find((p) => p.name === 'MOUNT_HOLES');
  assert.equal(mountLayer.color, '#ff1414', 'ACI 10 resolves via full AutoCAD palette');
});

test('parses Gerber RS-274X/X2 (traces, arcs, macros, regions, paste, and %LPC* clear polarity)', () => {
  const gerber = [
    '%TF.FileFunction,Copper,L1,Top*%',
    '%FSLAX46Y46*%',
    '%MOMM*%',
    '%LPD*%',
    '%AMRoundRect*',
    '4,1,4,$2,$3,$4,$5,$6,$7,$8,$9,$2,$3,0*',
    '1,1,$1+$1,$2,$3*',
    '%',
    '%TA.AperFunction,SMDPad,CuDef*%',
    '%ADD10RoundRect,0.200000X-0.500000X-0.300000X0.500000X-0.300000X0.500000X0.300000X-0.500000X0.300000*%',
    '%TD*%',
    '%TA.AperFunction,ViaPad*%',
    '%ADD11C,0.600000X0.300000*%',
    '%TD*%',
    '%TA.AperFunction,Conductor*%',
    '%ADD12C,0.250000*%',
    '%TD*%',
    'G36*',
    'X0Y0D02*',
    'G01*X40000000Y0D01*X40000000Y20000000D01*X0Y20000000D01*X0Y0D01*',
    'G37*',
    'D10*X5000000Y10000000D03*',
    'D11*X20000000Y10000000D03*',
    'D12*X5000000Y10000000D02*G01*X20000000Y10000000D01*',
    'G75*G02*X25000000Y15000000I5000000J0D01*',
    '%LPC*%',
    'D11*X30000000Y10000000D03*',
    '%LPD*%',
    'M02*',
  ].join('\n');
  const scene = cad.parseCad(gerber, 'board-F_Cu.gtl');
  assert.equal(scene.mode, '2d');
  assert.equal(scene.format, 'GERBER');
  assert.equal(scene.unit, 'mm');
  assert.equal(scene.hasClear, true, '%LPC* sets hasClear for polarity compositing');
  assert.ok(scene.parts.some((p) => p.name === 'SMD Pads'), 'extracts Gerber X2 SMD Pads sub-layer');
  assert.ok(scene.parts.some((p) => p.name === 'Via Pads'), 'extracts Via Pads sub-layer');
  assert.ok(scene.parts.some((p) => p.name === 'Conductor'), 'extracts Conductor sub-layer');
  assert.ok(scene.parts.some((p) => p.name === 'Copper Pour'), 'extracts G36/G37 Copper Pour sub-layer');
  assert.ok(scene.cadFeatures.circles.some((c) => Math.abs(c.diameter - 0.6) < 1e-4), 'registers circular via pad for 2D snapping');
  assert.ok(Math.abs(scene.bounds.size[0] - 40) < 0.05 && Math.abs(scene.bounds.size[1] - 20) < 0.05);

  const paste = cad.parseCad('%FSLAX46Y46*%\n%MOMM*%\n%ADD10R,1.2X0.8*%\nD10*X10000000Y5000000D03*\nM02*\n', 'stencil.gtp');
  assert.equal(paste.format, 'PASTE');
  assert.equal(paste.fills.length, 1);

  const emptyPaste = cad.parseCad('%FSLAX46Y46*%\n%MOMM*%\n%LPD*%\nM02*\n', 'empty.gbp');
  assert.equal(emptyPaste.format, 'PASTE');
  assert.match(emptyPaste.stats.note, /Empty/);
});

test('parses Excellon NC Drill (.drl/.xln) with metric/inch, PTH/NPTH tools, and G85 routed slots', () => {
  const drl = [
    'M48',
    'FMAT,2',
    'METRIC',
    '; #@! TA.AperFunction,Plated,PTH,ViaDrill',
    'T1C0.300',
    '; #@! TA.AperFunction,NonPlated,NPTH,ComponentDrill',
    'T2C3.200',
    '%',
    'G90',
    'T01',
    'X10.5Y-20.0',
    'X15.5Y-20.0',
    'T02',
    'X5.0Y-5.0',
    'X30.0Y-5.0G85X34.0Y-5.0',
    'M30',
  ].join('\n');
  const scene = cad.parseCad(drl, 'board-PTH.drl');
  assert.equal(scene.mode, '2d');
  assert.equal(scene.format, 'DRILL');
  assert.equal(scene.unit, 'mm');
  assert.equal(scene.parts.length, 2, 'splits drill tools into per-diameter layers');
  assert.match(scene.parts[0].name, /T1 · Ø 0\.30 mm \(Via\)/);
  assert.match(scene.parts[1].name, /T2 · Ø 3\.20 mm \(NPTH\)/);
  assert.equal(scene.cadFeatures.circles.length, 3, 'registers 3 circular drill hits for center snapping');
  assert.equal(scene.fills.length, 4, '3 circular hits + 1 G85 routed slot');
});

test('parses Pick-and-Place / Centroid (.pos) in both KiCad ASCII and CSV formats', () => {
  const asciiPos = [
    '### Footprint positions - created on 2026-12-01',
    '## Unit = mm, Angle = deg.',
    '# Ref     Val       Package            PosX       PosY       Rot  Side',
    'U1        ESP32-S3  ESP32-S3-WROOM-1  20.0000  -15.0000    0.0000  top',
    'R1        10k       R_0603_1608Metric 40.5000  -15.0000   90.0000  top',
    'C1        100nF     C_0603_1608Metric 45.0000  -20.0000  180.0000  bottom',
  ].join('\n');
  const s1 = cad.parseCad(asciiPos, 'board-all.pos');
  assert.equal(s1.mode, '2d');
  assert.equal(s1.format, 'CPL');
  assert.equal(s1.unit, 'mm');
  assert.deepEqual(s1.parts.map((p) => p.name), ['Top Placement', 'Bottom Placement']);
  assert.deepEqual(s1.texts.map((t) => t.text), ['U1', 'R1', 'C1']);
  assert.equal(s1.points.length, 3);

  const csvPos = [
    'Designator,Mid X,Mid Y,Layer,Rotation',
    'U1,67.0000mm,-63.8000mm,Top,0',
    'C1,54.5000mm,-59.0000mm,Bottom,90',
  ].join('\n');
  const s2 = cad.parseCad(csvPos, 'cpl.pos');
  assert.equal(s2.format, 'CPL');
  assert.equal(s2.parts.length, 2);
  assert.equal(s2.texts.length, 2);
});

test('parses a ZIP64 3MF with production-extension components and transforms', () => {
  const { sample3mf } = require('./sample-3mf.js');
  const scene = cad.parseCad(new Uint8Array(sample3mf()), 'frame.3mf');
  assert.equal(scene.format, '3MF');
  assert.equal(scene.stats.triangles, 36, 'three component instances of a 12-triangle box');
  assert.equal(scene.parts[0].color, '#1f9d97');
  // Bounds: x 5..(5+40+10)=60 for the second post, rotated third post reaches x 5+50-10..; z up to 30+30 offset for the rotated post.
  assert.ok(Math.abs(scene.bounds.min[0] - 5) < 1e-6 && Math.abs(scene.bounds.min[1] - 5) < 1e-6);
  assert.ok(Math.abs(scene.bounds.max[0] - 55) < 1e-6, `max x ${scene.bounds.max[0]}`);
});

test('Gerber G36/G37 sets union=true and finalizeScene remaps cadFeatures.circles parts after pruning empty layers', () => {
  const gerber = [
    '%FSLAX46Y46*%',
    '%MOMM*%',
    '%LPD*%',
    '%TA.AperFunction,ViaPad*%',
    '%ADD10C,1.000000*%',
    '%TD*%',
    'G36*',
    'X0Y0D02*G01*X10000000Y0D01*X10000000Y10000000D01*X0Y10000000D01*X0Y0D01*',
    'X5000000Y0D02*G01*X15000000Y0D01*X15000000Y10000000D01*X5000000Y10000000D01*X5000000Y0D01*',
    'G37*',
    'D10*X20000000Y5000000D03*',
    'M02*',
  ].join('\n');
  const gScene = cad.parseCad(gerber, 'pour.gtl');
  const pourFill = gScene.fills.find((f) => f.rings.length === 2);
  assert.ok(pourFill, 'emits multi-contour G36/G37 region fill');
  assert.equal(pourFill.union, true, 'marks G36/G37 region fill with union: true for nonzero winding');

  // DXF with empty layers before a CIRCLE layer so finalizeScene prunes empty parts and must remap circle.part
  const dxf = [
    '0', 'SECTION', '2', 'TABLES',
    '0', 'TABLE', '2', 'LAYER',
    '0', 'LAYER', '2', 'EMPTY_A', '62', '1',
    '0', 'LAYER', '2', 'EMPTY_B', '62', '2',
    '0', 'LAYER', '2', 'HOLES', '62', '3',
    '0', 'ENDTAB', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'CIRCLE', '8', 'HOLES', '10', '12.5', '20', '7.5', '40', '2.0',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');
  const dScene = cad.parseCad(dxf, 'remapped-circle.dxf');
  assert.equal(dScene.parts.length, 1);
  assert.equal(dScene.parts[0].name, 'HOLES');
  assert.equal(dScene.cadFeatures.circles.length, 1);
  assert.equal(dScene.cadFeatures.circles[0].part, 0, 'circle.part is remapped to pruned part index 0');
});

test('extracts hierarchical assemblyTree from 3MF components and slash-delimited OBJ paths', () => {
  // 1. 3MF nested component subassembly -> assemblyTree
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" name="Spring"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="4" y="0" z="0"/><vertex x="0" y="4" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>
    <object id="2" name="Triangle"><mesh><vertices><vertex x="0" y="0" z="2"/><vertex x="4" y="0" z="2"/><vertex x="0" y="4" z="2"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>
    <object id="3" name="Sub_Sub_Assembly"><components><component objectid="1"/><component objectid="2"/></components></object>
    <object id="4" name="Frame"><mesh><vertices><vertex x="0" y="0" z="6"/><vertex x="6" y="0" z="6"/><vertex x="0" y="6" z="6"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>
    <object id="5" name="Main_Assembly"><components><component objectid="3"/><component objectid="4"/></components></object>
  </resources>
  <build><item objectid="5"/></build>
</model>`;
  const mfScene = cad.parseCad(xml, 'nested.3mf');
  assert.equal(mfScene.parts.length, 3);
  assert.ok(Array.isArray(mfScene.assemblyTree), '3MF emits assemblyTree');
  assert.equal(mfScene.assemblyTree[0].kind, 'assembly');
  assert.equal(mfScene.assemblyTree[0].name, 'Main_Assembly');
  assert.equal(mfScene.assemblyTree[0].children[0].kind, 'assembly');
  assert.equal(mfScene.assemblyTree[0].children[0].name, 'Sub_Sub_Assembly');
  assert.equal(mfScene.assemblyTree[0].children[0].children.length, 2);

  // 2. OBJ path-delimited subassemblies -> inferred assemblyTree
  const obj = [
    'v 0 0 0', 'v 5 0 0', 'v 0 5 0',
    'v 0 0 5', 'v 5 0 5', 'v 0 5 5',
    'v 0 0 10', 'v 5 0 10', 'v 0 5 10',
    'o Assembly/Sub_Assembly/Spring',
    'f 1 2 3',
    'o Assembly/Sub_Assembly/Pentagon',
    'f 4 5 6',
    'o Assembly/Part_1',
    'f 7 8 9',
  ].join('\n');
  const objScene = cad.parseCad(obj, 'nested.obj');
  assert.equal(objScene.parts.length, 3);
  assert.equal(objScene.assemblyTree?.[0]?.name, 'Assembly');
  assert.equal(objScene.assemblyTree?.[0]?.children?.[0]?.name, 'Sub_Assembly');
  assert.equal(objScene.assemblyTree?.[0]?.children?.[0]?.children?.length, 2);
});

test('assigns identical colors to identical 3D parts regardless of translation, rotation, or naming while preserving explicit colors', () => {
  const pushBox = (triList, partIdx, sx, sy, sz, transform) => {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const raw = [
      [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
      [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz],
    ];
    const pts = raw.map(transform);
    const faces = [
      [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
      [0, 1, 5], [0, 5, 4], [2, 3, 7], [2, 7, 6],
      [0, 4, 7], [0, 7, 3], [1, 2, 6], [1, 6, 5],
    ];
    for (const [a, b, c] of faces) {
      triList.push(
        pts[a][0], pts[a][1], pts[a][2],
        pts[b][0], pts[b][1], pts[b][2],
        pts[c][0], pts[c][1], pts[c][2],
        partIdx,
      );
    }
  };
  const pushScrew = (triList, partIdx, shankLen, transform) => {
    // Two-stage socket-head cap screw approximation (head + shank)
    pushBox(triList, partIdx, 5.5, 5.5, 3.0, ([x, y, z]) => transform([x, y, z + shankLen / 2 + 1.5]));
    pushBox(triList, partIdx, 3.0, 3.0, shankLen, transform);
  };
  const rotZ = (deg) => {
    const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    return ([x, y, z]) => [x * c - y * s, x * s + y * c, z];
  };
  const rotX90 = ([x, y, z]) => [x, -z, y];
  const compose = (f, g) => (p) => f(g(p));
  const translate = (dx, dy, dz) => ([x, y, z]) => [x + dx, y + dy, z + dz];

  // 1. Assembly with explicit-colored motor & plate, 4 identical M3x10 screws (2 rotated arbitrarily), and 2 longer M3x16 screws
  const parts = [
    { name: 'Motor Body', color: '#55606e' },
    { name: 'Mounting Plate', color: '#cfd5de' },
    { name: 'Screw TL', color: '' },
    { name: 'Screw TR', color: '' },
    { name: 'Screw BL', color: '' },
    { name: 'Screw BR', color: '' },
    { name: 'Bottom Bolt A', color: '' },
    { name: 'Bottom Bolt B', color: '' },
  ];
  const triList = [];
  pushBox(triList, 0, 42, 42, 40, translate(0, 0, -25));
  pushBox(triList, 1, 46, 46, 5, translate(0, 0, 0));
  pushScrew(triList, 2, 10, translate(-15.5, 15.5, 5));
  pushScrew(triList, 3, 10, compose(translate(15.5, 15.5, 5), rotZ(37)));
  pushScrew(triList, 4, 10, compose(translate(-15.5, -15.5, 5), rotX90));
  pushScrew(triList, 5, 10, compose(translate(15.5, -15.5, 5), compose(rotZ(123), rotX90)));
  pushScrew(triList, 6, 16, compose(translate(-8, -26, 8), rotX90));
  pushScrew(triList, 7, 16, compose(translate(8, -26, 8), compose(rotZ(45), rotX90)));

  const scene = cad.finalizeScene({ mode: '3d', format: 'STEP', parts, triList });
  assert.equal(scene.parts[0].color, '#55606e', 'preserves explicit motor color');
  assert.equal(scene.parts[1].color, '#cfd5de', 'preserves explicit plate color');
  assert.equal(scene.parts[2].color, scene.parts[3].color, 'rotated identical screw shares color');
  assert.equal(scene.parts[2].color, scene.parts[4].color, '90-deg rotated identical screw shares color');
  assert.equal(scene.parts[2].color, scene.parts[5].color, 'arbitrarily rotated identical screw shares color');
  assert.equal(scene.parts[6].color, scene.parts[7].color, 'both longer M3x16 bolts share one color');
  assert.notEqual(scene.parts[2].color, scene.parts[6].color, 'M3x10 screws and M3x16 bolts get distinct colors');
  assert.notEqual(scene.parts[2].color, '#55606e', 'avoids clashing with explicit motor color');
  assert.notEqual(scene.parts[2].color, '#cfd5de', 'avoids clashing with explicit plate color');

  // 2. 3MF instanced components share color via protoKey even under different transforms
  const xml3mf = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" name="Plate"><mesh><vertices>
      <vertex x="0" y="0" z="0"/><vertex x="40" y="0" z="0"/><vertex x="40" y="40" z="0"/><vertex x="0" y="40" z="0"/>
      <vertex x="0" y="0" z="4"/><vertex x="40" y="0" z="4"/><vertex x="40" y="40" z="4"/><vertex x="0" y="40" z="4"/>
    </vertices><triangles>
      <triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/>
      <triangle v1="4" v2="5" v3="6"/><triangle v1="4" v2="6" v3="7"/>
      <triangle v1="0" v2="1" v3="5"/><triangle v1="0" v2="5" v3="4"/>
      <triangle v1="2" v2="3" v3="7"/><triangle v1="2" v2="7" v3="6"/>
      <triangle v1="0" v2="4" v3="7"/><triangle v1="0" v2="7" v3="3"/>
      <triangle v1="1" v2="2" v3="6"/><triangle v1="1" v2="6" v3="5"/>
    </triangles></mesh></object>
    <object id="2" name="M3 Screw"><mesh><vertices>
      <vertex x="0" y="0" z="0"/><vertex x="3" y="0" z="0"/><vertex x="3" y="3" z="0"/><vertex x="0" y="3" z="0"/>
      <vertex x="0" y="0" z="10"/><vertex x="3" y="0" z="10"/><vertex x="3" y="3" z="10"/><vertex x="0" y="3" z="10"/>
    </vertices><triangles>
      <triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/>
      <triangle v1="4" v2="5" v3="6"/><triangle v1="4" v2="6" v3="7"/>
      <triangle v1="0" v2="1" v3="5"/><triangle v1="0" v2="5" v3="4"/>
      <triangle v1="2" v2="3" v3="7"/><triangle v1="2" v2="7" v3="6"/>
      <triangle v1="0" v2="4" v3="7"/><triangle v1="0" v2="7" v3="3"/>
      <triangle v1="1" v2="2" v3="6"/><triangle v1="1" v2="6" v3="5"/>
    </triangles></mesh></object>
    <object id="3" name="Asm"><components>
      <component objectid="1"/>
      <component objectid="2" transform="1 0 0 0 1 0 0 0 1 5 5 4"/>
      <component objectid="2" transform="1 0 0 0 1 0 0 0 1 32 5 4"/>
      <component objectid="2" transform="0 -1 0 1 0 0 0 0 1 32 32 4"/>
      <component objectid="2" transform="1 0 0 0 0 -1 0 1 0 5 32 4"/>
    </components></object>
  </resources>
  <build><item objectid="3"/></build>
</model>`;
  const mf = cad.parseCad(xml3mf, 'fasteners.3mf');
  assert.equal(mf.parts.length, 5);
  assert.notEqual(mf.parts[0].color, mf.parts[1].color, 'plate and screws have distinct colors');
  assert.equal(mf.parts[1].color, mf.parts[2].color);
  assert.equal(mf.parts[1].color, mf.parts[3].color);
  assert.equal(mf.parts[1].color, mf.parts[4].color);
});
