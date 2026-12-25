'use strict';

// Works on the mesh `cad step solve --deck` made: finds each CAD face in it, turns loads the solver front end does not offer
// (moments, remote and bearing loads) into consistent nodal forces, writes the CalculiX input and reads the answer back.
// Units throughout: mm, N, MPa, tonnes.

type Vec = [number, number, number];
type Force = Map<number, Vec>;
/** One six-node triangle of the skin: its nodes in outward order, and the element side it is. */
interface SkinTri { nodes: number[]; element: number; side: number; part: number; face: number }
interface FeaMesh {
  /** xyz by node number. */
  xyz: Float64Array;
  elements: { id: number; nodes: number[]; part: number }[];
  skin: SkinTri[];
  /** CAD face refs, indexed by `SkinTri.face`. */
  faces: string[];
  /** The deck from the first *MATERIAL up to *STEP: materials, sections, sets and any local axes. */
  model: string;
  boundary: string[];
  forces: Force;
  held: Set<number>;
  /** Local orthonormal basis [e1, e2, e3] for nodes carrying a CalculiX *TRANSFORM card. */
  transforms?: Map<number, [Vec, Vec, Vec]>;
  glb: GlbSkin | null;
  meta?: { bboxDiagonal: number; occurrenceRef: string; documentRef: string; connections: any[] | null; isAssembly: boolean };
}
interface GlbSkin { json: any; bin: Buffer; node: Int32Array; face: Float32Array }

const GRAVITY = 9810;
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec, s: number): Vec => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec): number => Math.hypot(a[0], a[1], a[2]);

/** Splits a CalculiX input into its cards: the keyword line and the data lines under it. */
function cards(text: string): { head: string; lines: string[] }[] {
  const out: { head: string; lines: string[] }[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('**')) continue;
    if (line.startsWith('*')) out.push({ head: line.toUpperCase(), lines: [] });
    else out.at(-1)?.lines.push(line);
  }
  return out;
}

function readGlb(bytes: Buffer): { json: any; bin: Buffer } {
  if (bytes.readUInt32LE(0) !== 0x46546c67) throw new Error('The solver returned no GLB result.');
  const jsonLength = bytes.readUInt32LE(12);
  const start = 20 + jsonLength;
  return { json: JSON.parse(bytes.subarray(20, start).toString('utf8')), bin: Buffer.from(bytes.subarray(start + 8, start + 8 + bytes.readUInt32LE(start))) };
}
function packGlb(json: any, bin: Buffer): Buffer {
  const text = Buffer.from(JSON.stringify(json)), head = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 32)]);
  const chunk = (type: number, data: Buffer) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.writeUInt32LE(type, 4); return Buffer.concat([h, data]); };
  const body = Buffer.concat([chunk(0x4e4f534a, head), chunk(0x004e4942, bin)]), start = Buffer.alloc(12);
  start.write('glTF', 0); start.writeUInt32LE(2, 4); start.writeUInt32LE(12 + body.length, 8);
  return Buffer.concat([start, body]);
}
/** A float accessor of the result as a view into `bin`, so writing it changes the file. Interleaved buffers are not produced by the solver. */
function floats(glb: { json: any; bin: Buffer }, index: number): Float32Array {
  const a = glb.json.accessors[index], v = glb.json.bufferViews[a.bufferView];
  if (a.componentType !== 5126 || v.byteStride) throw new Error('Unexpected layout in the solver result.');
  return new Float32Array(glb.bin.buffer, glb.bin.byteOffset + (v.byteOffset || 0) + (a.byteOffset || 0), a.count * { SCALAR: 1, VEC2: 2, VEC3: 3 }[a.type as 'SCALAR']);
}

// The four sides of a ten-node tetrahedron in CalculiX's numbering: corners, then the node between each two.
const SIDES = [[0, 1, 2, 4, 5, 6], [0, 3, 1, 7, 8, 4], [1, 3, 2, 8, 9, 5], [2, 3, 0, 9, 7, 6]];

/** Parses *TRANSFORM cards (rectangular or cylindrical) into per-node local orthonormal frames [e1, e2, e3]. */
function parseTransforms(deck: { head: string; lines: string[] }[], xyz: Float64Array): Map<number, [Vec, Vec, Vec]> {
  const nsets = new Map<string, number[]>(), out = new Map<number, [Vec, Vec, Vec]>();
  for (const c of deck) {
    if (!c.head.startsWith('*NSET')) continue;
    const m = /NSET=([^,\s]+)/.exec(c.head);
    if (!m) continue;
    const list = nsets.get(m[1]) || [];
    for (const s of c.lines.join(',').split(',')) { const n = Number(s.trim()); if (n > 0) list.push(n); }
    nsets.set(m[1], list);
  }
  const unit = (v: Vec): Vec => { const l = len(v); return l > 0 ? mul(v, 1 / l) : [1, 0, 0]; };
  for (const c of deck) {
    if (!c.head.startsWith('*TRANSFORM') || !c.lines.length) continue;
    const m = /NSET=([^,\s]+)/.exec(c.head), type = /TYPE=([RC])/.exec(c.head)?.[1] || 'R';
    if (!m) continue;
    const v = c.lines[0].split(',').map(Number);
    if (v.length < 6 || v.some(Number.isNaN)) continue;
    const a: Vec = [v[0], v[1], v[2]], b: Vec = [v[3], v[4], v[5]];
    for (const n of nsets.get(m[1]) || []) {
      if (type === 'R') {
        const e1 = unit(a), e3 = unit(cross(e1, b)), e2 = cross(e3, e1);
        out.set(n, [e1, e2, e3]);
      } else {
        const p: Vec = [xyz[n * 3], xyz[n * 3 + 1], xyz[n * 3 + 2]], e3 = unit(sub(b, a)), r = sub(p, a);
        const e1 = unit(sub(r, mul(e3, dot(r, e3)))), e2 = cross(e3, e1);
        out.set(n, [e1, e2, e3]);
      }
    }
  }
  return out;
}

function readMesh(deckText: string, glbBytes: Buffer): FeaMesh {
  const deck = cards(deckText), nodeCard = deck.find((c) => c.head.startsWith('*NODE,') || c.head === '*NODE')!;
  let top = 0;
  const rows = nodeCard.lines.map((l) => l.split(',').map(Number));
  for (const r of rows) if (r[0] > top) top = r[0];
  const xyz = new Float64Array((top + 1) * 3).fill(NaN);
  for (const [id, x, y, z] of rows) { xyz[id * 3] = x; xyz[id * 3 + 1] = y; xyz[id * 3 + 2] = z; }
  const elements: FeaMesh['elements'] = [];
  deck.filter((c) => c.head.startsWith('*ELEMENT') && /C3D10/.test(c.head)).forEach((card) => {
    const part = Number(/ELSET=PART(\d+)/.exec(card.head)?.[1] ?? 0);
    const flat = card.lines.join(',').split(',').filter((s) => s.trim()).map(Number);
    for (let i = 0; i + 10 < flat.length; i += 11) elements.push({ id: flat[i], nodes: flat.slice(i + 1, i + 11), part });
  });
  if (!elements.length) throw new Error('The solver input has no ten-node tetrahedra.');
  const stepAt = deck.findIndex((c) => c.head.startsWith('*STEP'));
  const transforms = parseTransforms(deck.slice(0, stepAt), xyz);
  const model = deck.slice(0, stepAt).filter((c) => !/^\*(NODE|ELEMENT)\b/.test(c.head)).map((c) => [c.head, ...c.lines].join('\n')).join('\n');
  const step = deck.slice(stepAt), forces: Force = new Map();
  for (const line of step.filter((c) => c.head.startsWith('*CLOAD')).flatMap((c) => c.lines)) {
    const [node, dof, value] = line.split(',').map(Number), f = forces.get(node) || [0, 0, 0] as Vec;
    f[dof - 1] += value; forces.set(node, f);
  }
  for (const [n, f] of forces) {
    const basis = transforms.get(n);
    if (basis) forces.set(n, add(add(mul(basis[0], f[0]), mul(basis[1], f[1])), mul(basis[2], f[2])));
  }
  const boundary = step.filter((c) => c.head.startsWith('*BOUNDARY')).flatMap((c) => c.lines);
  const held = new Set(boundary.map((l) => Number(l.split(',')[0])));

  // The coloured result carries the CAD face of every skin vertex. Its vertices are the mesh's own nodes, mid-side ones included.
  const glb = readGlb(glbBytes), mesh = glb.json.meshes[0], at = mesh.primitives[0].attributes;
  const pos = floats(glb, at.POSITION), face = floats(glb, at._FACE), part = at._PART === undefined ? null : floats(glb, at._PART);
  const move = floats(glb, at._DISPLACEMENT), scale = Number(mesh.extras.deformation_scale) || 0;
  const partOf = new Map<number, Set<number>>();
  const grid = new Map<string, number[]>(), cell = 0.01, key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  for (const e of elements) for (const n of e.nodes) {
    let owners = partOf.get(n);
    if (!owners) {
      partOf.set(n, owners = new Set());
      const k = key(Math.floor(xyz[n * 3] / cell), Math.floor(xyz[n * 3 + 1] / cell), Math.floor(xyz[n * 3 + 2] / cell)), list = grid.get(k);
      if (list) list.push(n); else grid.set(k, [n]);
    }
    owners.add(e.part);
  }
  const nearest = (p: Vec, owner: number): number => {
    const c = p.map((v) => Math.floor(v / cell));
    let best = -1, d2 = (0.6 * cell) ** 2;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) for (const n of grid.get(key(c[0] + i, c[1] + j, c[2] + k)) || []) {
      if (owner >= 0 && !partOf.get(n)!.has(owner)) continue;
      const d = (xyz[n * 3] - p[0]) ** 2 + (xyz[n * 3 + 1] - p[1]) ** 2 + (xyz[n * 3 + 2] - p[2]) ** 2;
      if (d < d2) { d2 = d; best = n; }
    }
    return best;
  };
  // glTF is Y-up and in metres; the solver either turns the coordinates or the node. Use whichever lands on the mesh.
  const turns: ((x: number, y: number, z: number) => Vec)[] = [(x, y, z) => [x, y, z], (x, y, z) => [x, -z, y]];
  const count = face.length, node = new Int32Array(count);
  const undeformed = (i: number, turn: (typeof turns)[number]): Vec => turn((pos[i * 3] - move[i * 3] * scale) * 1000, (pos[i * 3 + 1] - move[i * 3 + 1] * scale) * 1000, (pos[i * 3 + 2] - move[i * 3 + 2] * scale) * 1000);
  const turn = turns.find((t) => { let hits = 0; for (let i = 0; i < 12; i++) if (nearest(undeformed(Math.floor(i * count / 12), t), -1) >= 0) hits += 1; return hits >= 11; });
  if (!turn) throw new Error('The result surface does not match the solver mesh.');
  const facesOf = new Map<number, Set<number>>();
  for (let i = 0; i < count; i++) {
    node[i] = nearest(undeformed(i, turn), part ? Math.round(part[i]) : -1);
    if (node[i] < 0) throw new Error('A result vertex has no node in the solver mesh.');
    const set = facesOf.get(node[i]);
    if (set) set.add(Math.round(face[i])); else facesOf.set(node[i], new Set([Math.round(face[i])]));
  }

  const skin = buildSkin(xyz, elements, (tri) => {
    const shared = [...(facesOf.get(tri.nodes[3]) || [])].filter((f) => tri.nodes.every((n) => facesOf.get(n)?.has(f)));
    return shared.length ? shared[0] : -1;
  });
  return { xyz, elements, skin, faces: mesh.extras.faces || [], model, boundary, forces, held, transforms, glb: { ...glb, node, face } };
}

/** Open boundary triangles of ten-node tetrahedra, oriented outward with CalculiX's element and side numbers. */
function buildSkin(xyz: Float64Array, elements: FeaMesh['elements'], assignFace: (tri: SkinTri, key: string) => number): SkinTri[] {
  const open = new Map<string, SkinTri>();
  for (const e of elements) SIDES.forEach((side, s) => {
    const nodes = side.map((i) => e.nodes[i]), k = nodes.slice(0, 3).sort((a, b) => a - b).join();
    if (open.delete(k)) return; // shared by two elements: inside
    const p = nodes.map((n): Vec => [xyz[n * 3], xyz[n * 3 + 1], xyz[n * 3 + 2]]), inner = e.nodes.find((n) => !nodes.includes(n))!;
    const toInner = sub([xyz[inner * 3], xyz[inner * 3 + 1], xyz[inner * 3 + 2]], p[0]);
    const flip = dot(cross(sub(p[1], p[0]), sub(p[2], p[0])), toInner) > 0;
    open.set(k, { nodes: flip ? [0, 2, 1, 5, 4, 3].map((i) => nodes[i]) : nodes, element: e.id, side: s + 1, part: e.part, face: -1 });
  });
  for (const [k, tri] of open) tri.face = assignFace(tri, k);
  return [...open.values()];
}

/** Reads the binary mesh written by `cad_fea_mesh.py`, skipping text deck and GLB round-trips. */
function readBinaryMesh(dir: string, meta: { nNodes: number; nElements: number; nBoundary: number; model: string; boundary: string[]; faces: string[]; bboxDiagonal: number; occurrenceRef: string; documentRef: string; connections: any[] | null; partInfo: any[] }): FeaMesh {
  const fs = require('node:fs'), path = require('node:path');
  const readF64 = (name: string) => { const b = fs.readFileSync(path.join(dir, name)); return new Float64Array(b.buffer, b.byteOffset, b.byteLength / 8); };
  const readI32 = (name: string) => { const b = fs.readFileSync(path.join(dir, name)); return new Int32Array(b.buffer, b.byteOffset, b.byteLength / 4); };
  const rawNodes = readF64('nodes.bin'), rawElems = readI32('elements.bin'), rawParts = readI32('part_of.bin');
  const rawBnd = readI32('boundary.bin'), rawFace = readI32('face_of_tri.bin');
  const xyz = new Float64Array((meta.nNodes + 1) * 3);
  xyz[0] = xyz[1] = xyz[2] = NaN;
  xyz.set(rawNodes, 3);
  const elements: FeaMesh['elements'] = new Array(meta.nElements);
  for (let i = 0; i < meta.nElements; i++) {
    const o = i * 10;
    elements[i] = { id: i + 1, nodes: [rawElems[o], rawElems[o + 1], rawElems[o + 2], rawElems[o + 3], rawElems[o + 4], rawElems[o + 5], rawElems[o + 6], rawElems[o + 7], rawElems[o + 8], rawElems[o + 9]], part: rawParts[i] };
  }
  const faceOfKey = new Map<string, number>();
  for (let i = 0; i < meta.nBoundary; i++) {
    const o = i * 6, c = [rawBnd[o], rawBnd[o + 1], rawBnd[o + 2]].sort((a, b) => a - b);
    faceOfKey.set(`${c[0]},${c[1]},${c[2]}`, rawFace[i]);
  }
  const skin = buildSkin(xyz, elements, (_tri, k) => faceOfKey.get(k) ?? -1);
  const transforms = parseTransforms(cards(meta.model), xyz);
  const held = new Set(meta.boundary.map((l) => Number(l.split(',')[0])));
  return { xyz, elements, skin, faces: meta.faces, model: meta.model, boundary: meta.boundary, forces: new Map(), held, transforms, glb: null, meta: { bboxDiagonal: meta.bboxDiagonal, occurrenceRef: meta.occurrenceRef, documentRef: meta.documentRef, connections: meta.connections, isAssembly: meta.partInfo.length > 1 } };
}

// ---------- Surface integrals ----------
const S1 = 0.10128650732345633, S2 = 0.47014206410511505, W1 = 0.12593918054482717 / 2, W2 = 0.13239415278850616 / 2;
const TRI_RULE = [[1 / 3, 1 / 3, 0.1125], [S1, S1, W1], [1 - 2 * S1, S1, W1], [S1, 1 - 2 * S1, W1], [S2, S2, W2], [1 - 2 * S2, S2, W2], [S2, 1 - 2 * S2, W2]];

/** Visits every integration point of a surface: position, outward unit normal, area share and the six shape functions. */
function overSurface(mesh: FeaMesh, tris: SkinTri[], visit: (p: Vec, n: Vec, dA: number, N: number[], tri: SkinTri) => void) {
  for (const tri of tris) {
    const q = tri.nodes.map((n): Vec => [mesh.xyz[n * 3], mesh.xyz[n * 3 + 1], mesh.xyz[n * 3 + 2]]);
    for (const [r, s, w] of TRI_RULE) {
      const t = 1 - r - s;
      const N = [t * (2 * t - 1), r * (2 * r - 1), s * (2 * s - 1), 4 * t * r, 4 * r * s, 4 * s * t];
      const dr = [1 - 4 * t, 4 * r - 1, 0, 4 * (t - r), 4 * s, -4 * s], ds = [1 - 4 * t, 0, 4 * s - 1, -4 * r, 4 * r, 4 * (t - s)];
      let p: Vec = [0, 0, 0], u: Vec = [0, 0, 0], v: Vec = [0, 0, 0];
      for (let i = 0; i < 6; i++) { p = add(p, mul(q[i], N[i])); u = add(u, mul(q[i], dr[i])); v = add(v, mul(q[i], ds[i])); }
      const c = cross(u, v), l = len(c);
      if (l > 0) visit(p, mul(c, 1 / l), l * w, N, tri);
    }
  }
}

function facesOnMesh(mesh: FeaMesh, refs: string[]): SkinTri[] {
  const wanted = new Set(refs.map((r) => { const i = mesh.faces.indexOf(r); if (i < 0) throw new Error(`The mesh has no face "${r}".`); return i; }));
  const tris = mesh.skin.filter((t) => wanted.has(t.face));
  if (!tris.length) throw new Error(`Nothing of ${refs.join(', ')} is exposed in the mesh.`);
  return tris;
}
function areaCentre(mesh: FeaMesh, tris: SkinTri[]): { area: number; centre: Vec } {
  let area = 0, m: Vec = [0, 0, 0];
  overSurface(mesh, tris, (p, _n, dA) => { area += dA; m = add(m, mul(p, dA)); });
  return { area, centre: mul(m, 1 / area) };
}
const pushForce = (out: Force, node: number, f: Vec) => out.set(node, add(out.get(node) || [0, 0, 0], f));
/** Spreads a traction field over a surface as consistent nodal forces. */
function spread(mesh: FeaMesh, tris: SkinTri[], traction: (p: Vec, n: Vec) => Vec, out: Force) {
  overSurface(mesh, tris, (p, n, dA, N, tri) => { const t = traction(p, n); for (let i = 0; i < 6; i++) pushForce(out, tri.nodes[i], mul(t, N[i] * dA)); });
}
/** Solves a symmetric 3 × 3 system by Cramer's rule. */
function solve3(m: Vec[], b: Vec): Vec {
  const det = dot(m[0], cross(m[1], m[2]));
  if (Math.abs(det) <= 1e-12 * len(m[0]) * len(m[1]) * len(m[2])) throw new Error('This face is a line or a point: it cannot take a moment.');
  const col = (i: number) => [m[0][i], m[1][i], m[2][i]] as Vec;
  return [dot(b, cross(col(1), col(2))) / det, dot(col(0), cross(b, col(2))) / det, dot(col(0), cross(col(1), b)) / det];
}
/** A traction a × r that carries the moment and no net force: shear for a twist, tension and pressure for a bend. */
function addMoment(mesh: FeaMesh, tris: SkinTri[], centre: Vec, moment: Vec, out: Force) {
  const J: Vec[] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  overSurface(mesh, tris, (p, _n, dA) => { const r = sub(p, centre), rr = dot(r, r); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) J[i][j] += ((i === j ? rr : 0) - r[i] * r[j]) * dA; });
  const a = solve3(J, moment);
  spread(mesh, tris, (p) => cross(a, sub(p, centre)), out);
}

const TET_A = 0.5854101966249685, TET_B = 0.1381966011250105; // the four integration points of a tetrahedron
/** Volume integral of the shape functions, for weight and steady acceleration. */
function addBodyForce(mesh: FeaMesh, pull: Vec, density: (part: number) => number, out: Force) {
  const a = TET_A, b = TET_B;
  for (const e of mesh.elements) {
    const rho = density(e.part);
    if (!(rho > 0)) throw new Error('Gravity and acceleration need density_t_per_mm3 in the material of every part.');
    const q = e.nodes.map((n): Vec => [mesh.xyz[n * 3], mesh.xyz[n * 3 + 1], mesh.xyz[n * 3 + 2]]);
    for (let g = 0; g < 4; g++) {
      const L = [b, b, b, b]; L[g] = a;
      const N = [...L.map((l) => l * (2 * l - 1)), 4 * L[0] * L[1], 4 * L[1] * L[2], 4 * L[0] * L[2], 4 * L[0] * L[3], 4 * L[1] * L[3], 4 * L[2] * L[3]];
      // d/dL of the shape functions; the Jacobian uses L1 = 1 − L2 − L3 − L4.
      const D = [0, 1, 2, 3].map((k) => { const d = new Array(10).fill(0); d[k] = 4 * L[k] - 1; [[0, 1], [1, 2], [0, 2], [0, 3], [1, 3], [2, 3]].forEach(([i, j], m) => { if (i === k) d[4 + m] = 4 * L[j]; if (j === k) d[4 + m] = 4 * L[i]; }); return d; });
      const J = [1, 2, 3].map((k) => q.reduce<Vec>((s, p, i) => add(s, mul(p, D[k][i] - D[0][i])), [0, 0, 0]));
      const dV = Math.abs(dot(J[0], cross(J[1], J[2]))) / 24;
      for (let i = 0; i < 10; i++) pushForce(out, e.nodes[i], mul(pull, N[i] * dV * rho));
    }
  }
}

/** Nodal forces for one load of the study. */
function loadForces(mesh: FeaMesh, load: any, density: (part: number) => number, warnings: string[] = []): Force {
  const out: Force = new Map();
  if (load.type === 'gravity' || load.type === 'acceleration') {
    addBodyForce(mesh, mul(load.vector_g, GRAVITY * (load.type === 'gravity' ? 1 : -1)), density, out);
    return out;
  }
  for (const key of ['vector_N', 'vector_Nmm', 'at_mm', 'pressure_MPa']) if (load[key] !== undefined && ![load[key]].flat().every(Number.isFinite)) throw new Error(`${key} of a ${load.type} load is not a number.`);
  const tris = facesOnMesh(mesh, load.faces), { area, centre } = areaCentre(mesh, tris);
  if (load.type === 'force' || load.type === 'remote_force') {
    spread(mesh, tris, () => mul(load.vector_N, 1 / area), out);
    if (load.type === 'remote_force') addMoment(mesh, tris, centre, cross(sub(load.at_mm, centre), load.vector_N), out);
  } else if (load.type === 'pressure') spread(mesh, tris, (_p, n) => mul(n, -load.pressure_MPa), out);
  else if (load.type === 'moment') addMoment(mesh, tris, centre, load.vector_Nmm, out);
  else if (load.type === 'bearing') {
    const F = load.vector_N as Vec, size = len(F), dir = mul(F, 1 / size);
    if (!size) throw new Error('A bearing load needs a force above 0.');
    let share = 0;
    overSurface(mesh, tris, (_p, n, dA) => { share += Math.max(0, -dot(n, dir)) ** 2 * dA; });
    if (share < 1e-9 * area) throw new Error(`The bearing load pushes away from every point of ${load.faces.join(', ')}. Reverse vector_N or pick the face it presses on.`);
    spread(mesh, tris, (_p, n) => mul(n, -Math.max(0, -dot(n, dir)) * size / share), out);
    const got = resultant(mesh, out).force, off = len(sub(got, F)) / size;
    if (off > 0.02) warnings.push(`The bearing load on ${load.faces.join(', ')} is ${Math.round(off * 100)} % off its direction, because the face is not symmetric about it. The solve uses [${got.map((v) => v.toFixed(1)).join(', ')}] N.`);
  } else throw new Error(`Unknown load type "${load.type}".`);
  return out;
}

function resultant(mesh: FeaMesh, forces: Force, about: Vec = [0, 0, 0]): { force: Vec; moment: Vec } {
  let force: Vec = [0, 0, 0], moment: Vec = [0, 0, 0];
  for (const [n, f] of forces) { force = add(force, f); moment = add(moment, cross(sub([mesh.xyz[n * 3], mesh.xyz[n * 3 + 1], mesh.xyz[n * 3 + 2]], about), f)); }
  return { force, moment };
}
function addForces(into: Force, from: Force, factor = 1): Force {
  for (const [n, f] of from) pushForce(into, n, mul(f, factor));
  return into;
}

/** The triangles of two surfaces that lie against each other: a shaft's far side must not be paired with the jaw on its near side. */
function facing(mesh: FeaMesh, a: SkinTri[], b: SkinTri[]): [SkinTri[], SkinTri[]] {
  const look = (tris: SkinTri[]) => tris.map((t) => {
    const p = t.nodes.slice(0, 3).map((n) => [mesh.xyz[n * 3], mesh.xyz[n * 3 + 1], mesh.xyz[n * 3 + 2]] as Vec), n = cross(sub(p[1], p[0]), sub(p[2], p[0]));
    return { t, c: mul(add(add(p[0], p[1]), p[2]), 1 / 3), n: mul(n, 1 / (len(n) || 1)), r: Math.max(len(sub(p[1], p[0])), len(sub(p[2], p[1])), len(sub(p[0], p[2]))) };
  });
  const A = look(a), B = look(b);
  const keep = (from: typeof A, to: typeof A) => {
    if (!to.length) return [];
    let cell = 0; for (const x of from) if (x.r > cell) cell = x.r; for (const y of to) if (y.r > cell) cell = y.r;
    cell = Math.max(cell * 2, 1e-6);
    const grid = new Map<string, typeof to>();
    for (const y of to) {
      const k = `${Math.floor(y.c[0] / cell)},${Math.floor(y.c[1] / cell)},${Math.floor(y.c[2] / cell)}`, list = grid.get(k);
      if (list) list.push(y); else grid.set(k, [y]);
    }
    const out: SkinTri[] = [];
    for (const x of from) {
      const gx = Math.floor(x.c[0] / cell), gy = Math.floor(x.c[1] / cell), gz = Math.floor(x.c[2] / cell);
      let hit = false;
      outer: for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
        const list = grid.get(`${gx + i},${gy + j},${gz + k}`);
        if (!list) continue;
        for (const y of list) {
          if (dot(x.n, y.n) < -0.5 && Math.abs(dot(sub(y.c, x.c), x.n)) < 0.3 * Math.max(x.r, y.r) && len(sub(y.c, x.c)) < x.r + y.r) { hit = true; break outer; }
        }
      }
      if (hit) out.push(x.t);
    }
    return out;
  };
  const pair = [keep(A, B), keep(B, A)] as [SkinTri[], SkinTri[]];
  return pair[0].length && pair[1].length ? pair : [a, b];
}

/**
 * How far two meshed surfaces miss each other where they should lie together. Round faces meshed apart never fit exactly, and a
 * contact stiffer than pressure over misfit turns those microns into false pressure that keeps the solver from settling.
 * Across the average of both normals the distance between two points of one cylinder is zero, wherever they lie on it.
 */
function misfitOf(mesh: FeaMesh, a: SkinTri[], b: SkinTri[]): { typical: number; worst: number } {
  const points = (tris: SkinTri[]) => { const list: [Vec, Vec][] = []; overSurface(mesh, tris, (p, n) => { list.push([p, n]); }); return list; };
  const A = points(a), B = points(b);
  if (!A.length || !B.length) return { typical: 0, worst: 0 };
  // Spatial hash for B when surfaces are large. A hit farther than one cell may not be the nearest, so that point gets the full scan.
  let loX = Infinity, loY = Infinity, loZ = Infinity, hiX = -Infinity, hiY = -Infinity, hiZ = -Infinity;
  for (const [q] of B) { if (q[0] < loX) loX = q[0]; if (q[1] < loY) loY = q[1]; if (q[2] < loZ) loZ = q[2]; if (q[0] > hiX) hiX = q[0]; if (q[1] > hiY) hiY = q[1]; if (q[2] > hiZ) hiZ = q[2]; }
  const span = Math.hypot(hiX - loX, hiY - loY, hiZ - loZ), cell = Math.max(span / Math.max(4, Math.sqrt(B.length / 4)), 1e-3);
  const useGrid = B.length > 96;
  const grid = new Map<string, number[]>();
  if (useGrid) {
    for (let i = 0; i < B.length; i++) {
      const q = B[i][0], k = `${Math.floor(q[0] / cell)},${Math.floor(q[1] / cell)},${Math.floor(q[2] / cell)}`, list = grid.get(k);
      if (list) list.push(i); else grid.set(k, [i]);
    }
  }
  const off: number[] = [];
  for (const [p, n] of A) {
    let near2 = Infinity, at = -1;
    if (useGrid) {
      const gx = Math.floor(p[0] / cell), gy = Math.floor(p[1] / cell), gz = Math.floor(p[2] / cell);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
        const list = grid.get(`${gx + i},${gy + j},${gz + k}`);
        if (!list) continue;
        for (const idx of list) {
          const [q, m] = B[idx];
          if (dot(n, m) < -0.5) { const dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2], d2 = dx * dx + dy * dy + dz * dz; if (d2 < near2) { near2 = d2; at = idx; } }
        }
      }
    }
    if (near2 > cell * cell) {
      for (let i = 0; i < B.length; i++) {
        const [q, m] = B[i];
        if (dot(n, m) < -0.5) { const dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2], d2 = dx * dx + dy * dy + dz * dz; if (d2 < near2) { near2 = d2; at = i; } }
      }
    }
    if (at < 0) continue;
    const across = sub(n, B[at][1]);
    off.push(dot(sub(B[at][0], p), across) / len(across));
  }
  off.sort((x, y) => x - y);
  if (!off.length) return { typical: 0, worst: 0 };
  const middle = off[off.length >> 1], miss = off.map((v) => Math.abs(v - middle)).sort((x, y) => x - y);
  return { typical: miss[Math.floor(miss.length * 0.9)], worst: miss.at(-1)! };
}

// ---------- CalculiX input ----------
interface ContactPair { name: string; slave: SkinTri[]; master: SkinTri[]; friction: number; stiffness: number; adjust?: number }
const wrap = (ids: number[]) => { const rows: string[] = []; for (let i = 0; i < ids.length; i += 12) rows.push(ids.slice(i, i + 12).join(', ')); return rows; };
const cload = (forces: Force, transforms?: Map<number, [Vec, Vec, Vec]>) => {
  const rows: string[] = [];
  for (const [n, f] of forces) {
    const basis = transforms?.get(n), local: Vec = basis ? [dot(f, basis[0]), dot(f, basis[1]), dot(f, basis[2])] : f;
    local.forEach((v, c) => { if (Math.abs(v) > 1e-12) rows.push(`${n}, ${c + 1}, ${v.toExponential(9)}`); });
  }
  return rows;
};

/**
 * `steps` are solved one after the other, each ending at its own total load. With contact, a few very soft springs hold parts that
 * nothing else holds yet; their share of the load is read back, and a share that grows is what a slipping joint looks like.
 * A step with `buckle` asks for the load, times that number, at which the parts buckle; what the steps before it put on stays constant.
 */
function writeDeck(mesh: FeaMesh, { steps, boundary, contacts = [], springs = [], watch = [] }: {
  steps: { forces: Force; full: boolean; increment: number; start?: number; restartWrite?: boolean; buckle?: number }[]; boundary: string[]; contacts?: ContactPair[]; springs?: { nodes: number[]; rate: number }[]; watch?: number[];
}): string {
  const L: string[] = ['** Clanker Controller on a mesh by cad', '*NODE, NSET=NALL'];
  // CalculiX reads at most 20 characters per field; 12 exponential digits (<= 19 chars) preserves full precision safely.
  for (let n = 0; n * 3 < mesh.xyz.length; n++) if (!Number.isNaN(mesh.xyz[n * 3])) L.push(`${n}, ${mesh.xyz[n * 3].toExponential(12)}, ${mesh.xyz[n * 3 + 1].toExponential(12)}, ${mesh.xyz[n * 3 + 2].toExponential(12)}`);
  let part = -1, top = 0;
  for (const e of [...mesh.elements].sort((a, b) => a.part - b.part || a.id - b.id)) {
    if (e.part !== part) { part = e.part; L.push(`*ELEMENT, TYPE=C3D10, ELSET=PART${part}`); }
    L.push(`${e.id}, ${e.nodes.join(', ')}`);
    top = Math.max(top, e.id);
  }
  L.push(mesh.model);
  springs.forEach((s, i) => { for (let c = 1; c <= 3; c++) L.push(`*ELEMENT, TYPE=SPRING1, ELSET=SOFT${i}_${c}`, ...s.nodes.map((n) => `${++top}, ${n}`), `*SPRING, ELSET=SOFT${i}_${c}`, String(c), s.rate.toExponential(6)); });
  if (springs.length) L.push('*NSET, NSET=NSOFT', ...wrap([...new Set(springs.flatMap((s) => s.nodes))]));
  if (watch.length) L.push('*NSET, NSET=NWATCH', ...wrap([...new Set(watch)]));
  const parts = [...new Set(mesh.elements.map((e) => e.part))];
  contacts.forEach((c, i) => {
    L.push(`*SURFACE, NAME=SLAVE${i}, TYPE=ELEMENT`, ...c.slave.map((t) => `${t.element}, S${t.side}`), `*SURFACE, NAME=MASTER${i}, TYPE=ELEMENT`, ...c.master.map((t) => `${t.element}, S${t.side}`));
    L.push(`*SURFACE INTERACTION, NAME=TOUCH${i}`, '*SURFACE BEHAVIOR, PRESSURE-OVERCLOSURE=LINEAR', `${c.stiffness}`);
    if (c.friction > 0) L.push('*FRICTION', `${c.friction}, ${0.3 * c.stiffness}`);
    L.push(`*CONTACT PAIR, INTERACTION=TOUCH${i}, TYPE=SURFACE TO SURFACE${c.adjust ? `, ADJUST=${c.adjust}` : ''}`, `SLAVE${i}, MASTER${i}`);
  });
  const heldNodes = [...new Set(boundary.map((l) => Number(l.split(',')[0])))];
  if (!/NSET=NHELD/.test(mesh.model)) L.push('*NSET, NSET=NHELD', ...wrap(heldNodes));
  let hadFull = false;
  steps.forEach((step, i) => {
    if (step.buckle) {
      L.push('*STEP, PERTURBATION', '*BUCKLE', '5, 0.0001');
      if (!i) L.push('*BOUNDARY', ...boundary);
      L.push('*CLOAD, OP=NEW', ...cload(addForces(new Map(), step.forces, step.buckle), mesh.transforms), '*NODE PRINT, NSET=NALL, GLOBAL=YES', 'U', '*END STEP');
      return;
    }
    L.push(`*STEP, INC=${contacts.length ? 400 : 100}`, '*STATIC');
    if (contacts.length) L.push(`${step.start ?? step.increment}, 1., 1e-6, ${step.increment}`);
    if (!i) L.push('*BOUNDARY', ...boundary);
    L.push('*CLOAD, OP=NEW', ...cload(step.forces, mesh.transforms));
    // CalculiX inherits *NODE PRINT and *EL PRINT across steps unless cleared with FREQUENCY=0, which would dump stresses on every contact increment.
    const every = step.full ? 9999 : 1;
    if (step.full) {
      hadFull = true;
      L.push(`*NODE PRINT, NSET=NALL, FREQUENCY=9999, GLOBAL=YES`, 'U', '*NODE PRINT, NSET=NHELD, FREQUENCY=9999, TOTALS=NO, GLOBAL=YES', 'RF');
      for (const p of parts) L.push(`*EL PRINT, ELSET=PART${p}, FREQUENCY=9999`, 'S');
    } else if (hadFull) {
      hadFull = false;
      L.push('*NODE PRINT, NSET=NALL, FREQUENCY=0', 'U', '*NODE PRINT, NSET=NHELD, FREQUENCY=0', 'RF');
      for (const p of parts) L.push(`*EL PRINT, ELSET=PART${p}, FREQUENCY=0`, 'S');
    }
    for (const set of [springs.length && 'NSOFT', watch.length && 'NWATCH']) if (set) L.push(`*NODE PRINT, NSET=${set}, FREQUENCY=${every}, GLOBAL=YES`, 'U');
    // CSTR lists every contact element of the model, whichever pair is named, so it is asked for once. `jointTables` sorts it out.
    contacts.forEach((_c, k) => { const ask = [...(k ? [] : ['CSTR']), ...(step.full ? ['CF'] : [])]; if (ask.length) L.push(`*CONTACT PRINT, SLAVE=SLAVE${k}, MASTER=MASTER${k}, FREQUENCY=${every}`, ...ask); });
    // It stays on until told otherwise and would add the whole model to the file at every later increment.
    if (step.restartWrite) L.push('*RESTART, WRITE, FREQUENCY=1'); else if (steps[i - 1]?.restartWrite) L.push('*RESTART, WRITE, FREQUENCY=0');
    L.push('*END STEP');
  });
  return `${L.join('\n')}\n`;
}

/** Continuation deck starting from a saved CalculiX restart step, used to refine a coarse slip bracket in 0.05 steps. */
function writeRestartDeck(mesh: FeaMesh, { readStep, steps, contacts = [], springs = [], watch = [] }: {
  readStep: number; steps: { forces: Force; increment: number; start?: number }[]; contacts?: ContactPair[]; springs?: { nodes: number[]; rate: number }[]; watch?: number[];
}): string {
  const parts = [...new Set(mesh.elements.map((e) => e.part))];
  const L: string[] = [`*RESTART, READ, STEP=${readStep}`];
  steps.forEach((step, i) => {
    L.push('*STEP, INC=400', '*STATIC', `${step.start ?? step.increment}, 1., 1e-6, ${step.increment}`);
    L.push('*CLOAD, OP=NEW', ...cload(step.forces, mesh.transforms));
    if (!i) {
      L.push('*RESTART, WRITE, FREQUENCY=0'); // the checkpoint brings its own request along
      L.push('*NODE PRINT, NSET=NALL, FREQUENCY=0', 'U', '*NODE PRINT, NSET=NHELD, FREQUENCY=0', 'RF');
      for (const p of parts) L.push(`*EL PRINT, ELSET=PART${p}, FREQUENCY=0`, 'S');
    }
    for (const set of [springs.length && 'NSOFT', watch.length && 'NWATCH']) if (set) L.push(`*NODE PRINT, NSET=${set}, FREQUENCY=1, GLOBAL=YES`, 'U');
    if (contacts.length) L.push('*CONTACT PRINT, SLAVE=SLAVE0, MASTER=MASTER0, FREQUENCY=1', 'CSTR');
    L.push('*END STEP');
  });
  return `${L.join('\n')}\n`;
}

/** Parses one numeric row from a .dat line without regex overhead; returns null for non-numeric lines. */
function parseDatRow(line: string): number[] | null {
  const n = line.length;
  let i = 0;
  while (i < n && line.charCodeAt(i) <= 32) i++;
  if (i === n) return null;
  const c0 = line.charCodeAt(i);
  if (!((c0 >= 48 && c0 <= 57) || c0 === 45 || c0 === 43 || c0 === 46)) return null;
  const row: number[] = [];
  while (i < n) {
    const start = i;
    while (i < n && line.charCodeAt(i) > 32) i++;
    const v = Number(line.slice(start, i));
    if (Number.isNaN(v)) return null;
    row.push(v);
    while (i < n && line.charCodeAt(i) <= 32) i++;
  }
  return row.length ? row : null;
}

/** Incremental parser for growing .dat files: feeds newly appended chunks without re-reading earlier bytes. */
class DatStreamParser {
  tables: { title: string; time: number; rows: number[][] }[] = [];
  private tail = '';
  push(chunk: string, eof = false): void {
    const text = this.tail + chunk;
    let start = 0;
    for (let nl = text.indexOf('\n'); nl >= 0; nl = text.indexOf('\n', start)) {
      this.feedLine(text.slice(start, nl));
      start = nl + 1;
    }
    this.tail = text.slice(start);
    if (eof && this.tail) { this.feedLine(this.tail); this.tail = ''; }
  }
  private feedLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (this.tables.length) {
      const row = parseDatRow(trimmed);
      if (row) { this.tables[this.tables.length - 1].rows.push(row); return; }
    }
    const time = /time\s+([\d.E+-]+)\s*$/i.exec(trimmed);
    if (time) this.tables.push({ title: trimmed, time: Number(time[1]), rows: [] });
  }
}

/** Tables of a .dat file: what each holds, the time it was written at and its rows of numbers. */
function readDat(text: string): { title: string; time: number; rows: number[][] }[] {
  const parser = new DatStreamParser();
  parser.push(text, true);
  return parser.tables;
}

/** The factors of a buckling step in the order they were printed, and the movement (node, x, y, z) of the lowest one above 0. */
function readBuckling(text: string): { factors: number[]; shape: number[][] } {
  const list = /B U C K L I N G {3}F A C T O R[^\n]*\n([\s\S]*?)(?=E I G E N V A L U E|$)/.exec(text)?.[1] || '';
  const factors = [...list.matchAll(/^\s*\d+\s+(-?[\d.]+E[+-]\d+)\s*$/gm)].map((m) => Number(m[1])), pressed = factors.filter((f) => f > 0);
  const block = pressed.length ? text.split(/E I G E N V A L U E {4}N U M B E R\s+\d+/)[1 + factors.indexOf(Math.min(...pressed))] || '' : '';
  return { factors, shape: block.split('\n').map(parseDatRow).filter((r): r is number[] => r?.length === 4) };
}

/** The one contact stress table of each moment, split into a table per joint by the slave face each row belongs to. */
function jointTables(tables: { title: string; time: number; rows: number[][] }[], slaves: SkinTri[][]) {
  const of = new Map(slaves.flatMap((s, i) => s.map((t) => [`${t.element}/${t.side}`, i] as const)));
  return tables.flatMap((t) => {
    if (!/^contact stress/.test(t.title)) return [t];
    const split = slaves.map(() => ({ title: t.title, time: t.time, rows: [] as number[][] }));
    for (const r of t.rows) { const i = of.get(`${r[0]}/${r[1]}`); if (i !== undefined) split[i].rows.push(r); }
    return split;
  });
}

const mises = (s: number[]) => Math.sqrt(0.5 * ((s[0] - s[1]) ** 2 + (s[1] - s[2]) ** 2 + (s[2] - s[0]) ** 2) + 3 * (s[3] ** 2 + s[4] ** 2 + s[5] ** 2));
const EX_NEAR = 1.9270509831248424, EX_FAR = -0.30901699437494745;

/**
 * Stress at the nodes: each element's four integration points extrapolated to its corners, mid-side nodes halfway, averaged
 * within one part. `gauss` is the highest raw value at an integration point, which a coarse mesh can hide in that average.
 */
function nodalStress(mesh: FeaMesh, rows: number[][]) {
  const byElement = new Map<number, number[][]>();
  for (const [el, point, ...s] of rows) { let list = byElement.get(el); if (!list) byElement.set(el, list = []); list[point - 1] = s; }
  const parts = Math.max(...mesh.elements.map((e) => e.part)) + 1, n = mesh.xyz.length / 3;
  const nodal: Float64Array[] = Array.from({ length: parts }, () => new Float64Array(n * 6)), uses = Array.from({ length: parts }, () => new Uint16Array(n));
  const gauss = Array.from({ length: parts }, () => ({ value: 0, at: [0, 0, 0] as Vec }));
  for (const e of mesh.elements) {
    const g = byElement.get(e.id);
    if (!g || g.filter(Boolean).length !== 4) throw new Error(`CalculiX printed no stress for element ${e.id}.`);
    const sum = g[0].map((_v, c) => g[0][c] + g[1][c] + g[2][c] + g[3][c]);
    const corner = g.map((s) => s.map((v, c) => EX_NEAR * v + EX_FAR * (sum[c] - v)));
    const values = [...corner, ...[[0, 1], [1, 2], [0, 2], [0, 3], [1, 3], [2, 3]].map(([a, b]) => corner[a].map((v, c) => (v + corner[b][c]) / 2))];
    values.forEach((s, i) => { const at = e.nodes[i]; uses[e.part][at] += 1; for (let c = 0; c < 6; c++) nodal[e.part][at * 6 + c] += s[c]; });
    g.forEach((s, i) => { const v = mises(s); if (v > gauss[e.part].value) gauss[e.part] = { value: v, at: [0, 1, 2].map((c) => [0, 1, 2, 3].reduce((s, k) => s + (k === i ? TET_A : TET_B) * mesh.xyz[e.nodes[k] * 3 + c], 0)) as Vec }; });
  }
  const von = nodal.map((s, p) => { const out = new Float64Array(n); for (let i = 0; i < n; i++) if (uses[p][i]) out[i] = mises(Array.from(s.subarray(i * 6, i * 6 + 6), (v) => v / uses[p][i])); return out; });
  const peak = von.map((v) => { let at = 0; for (let i = 0; i < n; i++) if (v[i] > v[at]) at = i; return { value: v[at], at: [mesh.xyz[at * 3], mesh.xyz[at * 3 + 1], mesh.xyz[at * 3 + 2]] as Vec, node: at }; });
  /** xx, yy, zz, xy, xz, yz averaged at a node within one part. */
  const tensor = (part: number, node: number) => Array.from(nodal[part].subarray(node * 6, node * 6 + 6), (v) => v / uses[part][node]);
  return { von, peak, gauss, tensor };
}

const RAMP_STOPS: [number, [number, number, number]][] = [[0.0, [0.05, 0.10, 0.90]], [0.25, [0.05, 0.85, 0.95]], [0.5, [0.10, 0.85, 0.15]], [0.75, [0.98, 0.90, 0.10]], [1.0, [0.90, 0.08, 0.05]]];
let cachedRampPng: Buffer | null = null;
function rampPng(): Buffer {
  if (cachedRampPng) return cachedRampPng;
  const zlib = require('node:zlib'), W = 256, raw = Buffer.alloc(1 + W * 3);
  for (let x = 0; x < W; x++) {
    const t = x / (W - 1);
    let s = 0; while (s < RAMP_STOPS.length - 2 && t > RAMP_STOPS[s + 1][0]) s++;
    const [t0, c0] = RAMP_STOPS[s], [t1, c1] = RAMP_STOPS[s + 1], u = (t - t0) / (t1 - t0);
    for (let c = 0; c < 3; c++) raw[1 + x * 3 + c] = Math.round((c0[c] + u * (c1[c] - c0[c])) * 255);
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); crcTable[n] = c >>> 0; }
  const crc32 = (b: Buffer) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (kind: string, data: Buffer) => { const h = Buffer.alloc(8), k = Buffer.from(kind, 'ascii'), crc = Buffer.alloc(4); h.writeUInt32BE(data.length, 0); k.copy(h, 4); crc.writeUInt32BE(crc32(Buffer.concat([k, data])), 0); return Buffer.concat([h, data, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  return cachedRampPng = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Builds a binary glTF directly from the skin and fields, matching cad's outputs.write_glb without needing Python alive. */
function writeBinaryGlb(mesh: FeaMesh, von: Float64Array[], move: Float64Array, extras: Record<string, unknown>, name: string): Buffer {
  const meta = mesh.meta!, isAsm = meta.isAssembly;
  const vertIndex = new Map<string, number>(), vNode: number[] = [], vFace: number[] = [], vPart: number[] = [];
  const getV = (n: number, face: number, part: number) => {
    const key = isAsm ? `${n}:${face}:${part}` : `${n}:${face}`;
    let idx = vertIndex.get(key);
    if (idx === undefined) { idx = vNode.length; vertIndex.set(key, idx); vNode.push(n); vFace.push(face); vPart.push(part); }
    return idx;
  };
  const tris = new Uint32Array(mesh.skin.length * 4 * 3);
  let ti = 0;
  for (const t of mesh.skin) {
    const [c0, c1, c2, m01, m12, m20] = t.nodes.map((n) => getV(n, t.face, t.part));
    tris[ti++] = c0; tris[ti++] = m01; tris[ti++] = m20;
    tris[ti++] = m01; tris[ti++] = c1; tris[ti++] = m12;
    tris[ti++] = m20; tris[ti++] = m12; tris[ti++] = c2;
    tris[ti++] = m01; tris[ti++] = m12; tris[ti++] = m20;
  }
  const V = vNode.length;
  let maxDisp = 0, maxVm = 0;
  for (let i = 0; i < V; i++) {
    const n = vNode[i], d = Math.hypot(move[n * 3], move[n * 3 + 1], move[n * 3 + 2]), s = von[vPart[i]][n];
    if (d > maxDisp) maxDisp = d;
    if (s > maxVm) maxVm = s;
  }
  const rawScale = maxDisp > 0 ? 0.05 * meta.bboxDiagonal / maxDisp : 1;
  const scale = rawScale <= 1 ? 1 : Number(rawScale.toPrecision(2));
  const pos = new Float32Array(V * 3), disp = new Float32Array(V * 3), stress = new Float32Array(V), uv = new Float32Array(V * 2);
  const faceArr = new Float32Array(V), partArr = isAsm ? new Float32Array(V) : null;
  for (let i = 0; i < V; i++) {
    const n = vNode[i], mx = move[n * 3], my = move[n * 3 + 1], mz = move[n * 3 + 2];
    const px = mesh.xyz[n * 3] + scale * mx, py = mesh.xyz[n * 3 + 1] + scale * my, pz = mesh.xyz[n * 3 + 2] + scale * mz;
    pos[i * 3] = px / 1000; pos[i * 3 + 1] = pz / 1000; pos[i * 3 + 2] = -py / 1000;
    disp[i * 3] = mx / 1000; disp[i * 3 + 1] = mz / 1000; disp[i * 3 + 2] = -my / 1000;
    const s = von[vPart[i]][n], u = maxVm > 0 ? Math.max(0, Math.min(1, s / maxVm)) : 0;
    stress[i] = s; uv[i * 2] = (0.5 + u * 255) / 256; uv[i * 2 + 1] = 0.5;
    faceArr[i] = vFace[i]; if (partArr) partArr[i] = vPart[i];
  }
  const normals = new Float32Array(V * 3);
  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i] * 3, b = tris[i + 1] * 3, c = tris[i + 2] * 3;
    const ax = pos[b] - pos[a], ay = pos[b + 1] - pos[a + 1], az = pos[b + 2] - pos[a + 2];
    const bx = pos[c] - pos[a], by = pos[c + 1] - pos[a + 1], bz = pos[c + 2] - pos[a + 2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    for (const k of [a, b, c]) { normals[k] += nx; normals[k + 1] += ny; normals[k + 2] += nz; }
  }
  for (let i = 0; i < V * 3; i += 3) {
    const l = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= l; normals[i + 1] /= l; normals[i + 2] /= l;
  }
  const blobs: Buffer[] = [], views: any[] = [], accessors: any[] = [];
  let byteLen = 0;
  const pushBuf = (data: Buffer, target?: number) => {
    const pad = (4 - (data.length % 4)) % 4, off = byteLen;
    blobs.push(pad ? Buffer.concat([data, Buffer.alloc(pad)]) : data);
    byteLen += data.length + pad;
    views.push({ buffer: 0, byteOffset: off, byteLength: data.length, ...(target ? { target } : {}) });
    return views.length - 1;
  };
  const addAcc = (arr: Float32Array | Uint32Array, kind: string, count: number, componentType: number, target: number, bounds = false) => {
    const bv = pushBuf(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength), target);
    const acc: any = { bufferView: bv, componentType, count, type: kind };
    if (bounds) {
      const comps = kind === 'VEC3' ? 3 : 1, lo = Array(comps).fill(Infinity), hi = Array(comps).fill(-Infinity);
      for (let i = 0; i < arr.length; i++) { const c = i % comps; if (arr[i] < lo[c]) lo[c] = arr[i]; if (arr[i] > hi[c]) hi[c] = arr[i]; }
      acc.min = lo; acc.max = hi;
    }
    accessors.push(acc);
    return accessors.length - 1;
  };
  const attributes: Record<string, number> = {
    POSITION: addAcc(pos, 'VEC3', V, 5126, 34962, true),
    NORMAL: addAcc(normals, 'VEC3', V, 5126, 34962),
    TEXCOORD_0: addAcc(uv, 'VEC2', V, 5126, 34962),
    _VON_MISES: addAcc(stress, 'SCALAR', V, 5126, 34962),
    _DISPLACEMENT: addAcc(disp, 'VEC3', V, 5126, 34962),
    _FACE: addAcc(faceArr, 'SCALAR', V, 5126, 34962),
    ...(partArr ? { _PART: addAcc(partArr, 'SCALAR', V, 5126, 34962) } : {}),
  };
  const indices = addAcc(tris, 'SCALAR', tris.length, 5125, 34963);
  const imgView = pushBuf(rampPng());
  const gltf = {
    asset: { version: '2.0', generator: 'cad solve' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name }],
    meshes: [{ name, extras: { name, generator: 'cad solve', document: meta.documentRef, occurrence: meta.occurrenceRef, deformation_scale: scale, fields: [{ attribute: '_VON_MISES', name: 'von Mises stress', units: 'MPa', min: 0, max: maxVm, attribute_scale: 1 }, { attribute: '_DISPLACEMENT', name: 'displacement', units: 'mm', min: 0, max: maxDisp, attribute_scale: 1000 }], ramp: RAMP_STOPS.map(([s, c]) => [s, c]), faces: mesh.faces, ...(meta.connections ? { connections: meta.connections } : {}), ...extras }, primitives: [{ attributes, indices, material: 0, mode: 4 }] }],
    materials: [{ name: 'fea ramp', doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.85 } }],
    textures: [{ sampler: 0, source: 0, name: 'fea ramp' }],
    samplers: [{ magFilter: 9729, minFilter: 9729, wrapS: 33071, wrapT: 33071 }],
    images: [{ bufferView: imgView, mimeType: 'image/png', name: 'fea ramp' }],
    buffers: [{ byteLength: byteLen }], bufferViews: views, accessors,
  };
  return packGlb(gltf, Buffer.concat(blobs));
}

/** Writes the new fields into the solver's own coloured surface, so the viewer, its legend and its checks read it as any result. */
function writeResultGlb(mesh: FeaMesh, von: Float64Array[], move: Float64Array, extras: Record<string, unknown>, name = 'fea result'): Buffer {
  if (!mesh.glb) return writeBinaryGlb(mesh, von, move, extras, name);
  const { json, bin, node } = mesh.glb, prim = json.meshes[0].primitives[0], at = prim.attributes, old = json.meshes[0].extras;
  const pos = floats(mesh.glb, at.POSITION), disp = floats(mesh.glb, at._DISPLACEMENT), stress = floats(mesh.glb, at._VON_MISES), uv = floats(mesh.glb, at.TEXCOORD_0);
  const part = at._PART === undefined ? null : floats(mesh.glb, at._PART), wasScale = Number(old.deformation_scale) || 0;
  let size = 0, furthest = 0, top = 0;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const n of node) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], mesh.xyz[n * 3 + c]); hi[c] = Math.max(hi[c], mesh.xyz[n * 3 + c]); }
  size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  for (let i = 0; i < node.length; i++) {
    const n = node[i];
    furthest = Math.max(furthest, Math.hypot(move[n * 3], move[n * 3 + 1], move[n * 3 + 2]));
    top = Math.max(top, stress[i] = von[part ? Math.round(part[i]) : 0][n]);
  }
  const scale = furthest > 0 ? Number((size * 0.05 / furthest).toPrecision(2)) : 1;
  const yUp = Math.abs(pos[1] - disp[1] * wasScale - mesh.xyz[node[0] * 3 + 1] / 1000) > 1e-5;
  for (let i = 0; i < node.length; i++) {
    const n = node[i], u = [move[n * 3], move[n * 3 + 1], move[n * 3 + 2]].map((v) => v / 1000);
    const t = yUp ? [u[0], u[2], -u[1]] : u;
    for (let c = 0; c < 3; c++) { pos[i * 3 + c] += t[c] * scale - disp[i * 3 + c] * wasScale; disp[i * 3 + c] = t[c]; }
    uv[i * 2] = top ? stress[i] / top : 0;
  }
  for (const [name, view, n] of [['POSITION', pos, 3], ['_DISPLACEMENT', disp, 3], ['_VON_MISES', stress, 1]] as [string, Float32Array, number][]) {
    const a = json.accessors[at[name]];
    if (!a.min) continue;
    a.min = Array(n).fill(Infinity); a.max = Array(n).fill(-Infinity);
    for (let i = 0; i < view.length; i++) { a.min[i % n] = Math.min(a.min[i % n], view[i]); a.max[i % n] = Math.max(a.max[i % n], view[i]); }
  }
  Object.assign(old, { deformation_scale: scale, fields: old.fields.map((f: any) => ({ ...f, min: 0, max: f.attribute === '_VON_MISES' ? top : furthest })) }, extras);
  return packGlb(json, bin);
}

/** Changes what the result says about itself and leaves its geometry alone. */
function patchGlbExtras(bytes: Buffer, extras: Record<string, unknown>): Buffer {
  const { json, bin } = readGlb(bytes);
  Object.assign(json.meshes[0].extras, extras);
  return packGlb(json, bin);
}

module.exports = { readMesh, readBinaryMesh, parseTransforms, TRI_RULE, TET_A, TET_B, EX_NEAR, EX_FAR, facesOnMesh, areaCentre, facing, misfitOf, loadForces, resultant, addForces, writeDeck, writeRestartDeck, DatStreamParser, readDat, readBuckling, jointTables, nodalStress, writeResultGlb, patchGlbExtras, overSurface, mises, vec: { add, sub, mul, dot, cross, len } };
