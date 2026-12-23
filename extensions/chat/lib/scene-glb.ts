'use strict';

// Assembles one self-contained GLB from meshes, materials and other GLB files, for engine scenes that only
// reference their assets (engine-scenes.ts) and for .gltf files with side files (scene-convert.ts).

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

type Mat4 = number[]; // column-major, as in glTF
interface Geometry { positions: number[]; normals: number[]; uvs: number[]; indices: number[] }
interface PbrInput {
  name: string; color?: number[]; metallic?: number; roughness?: number; emissive?: number[];
  colorTexture?: string; normalTexture?: string; doubleSided?: boolean; alpha?: 'blend' | 'cut' | '';
}
interface GlbAsset { nodes: any[]; skins: any[]; animations: any[]; roots: number[] }

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const MAX_IMAGE = 8 * 1048576;

function mul(a: Mat4, b: Mat4): Mat4 {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}

/** Inverse of an affine matrix; null when it collapses space. */
function invert(m: Mat4): Mat4 | null {
  const [a, b, c, , d, e, f, , g, h, i, , x, y, z] = m;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-18) return null;
  const r = [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((v) => v / det);
  return [r[0], r[1], r[2], 0, r[3], r[4], r[5], 0, r[6], r[7], r[8], 0,
    -(r[0] * x + r[3] * y + r[6] * z), -(r[1] * x + r[4] * y + r[7] * z), -(r[2] * x + r[5] * y + r[8] * z), 1];
}

function compose(t: number[], q: number[], s: number[]): Mat4 {
  const [x, y, z, w] = q;
  const rot = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)];
  return [rot[0] * s[0], rot[1] * s[0], rot[2] * s[0], 0, rot[3] * s[1], rot[4] * s[1], rot[5] * s[1], 0, rot[6] * s[2], rot[7] * s[2], rot[8] * s[2], 0, t[0], t[1], t[2], 1];
}

const srgbToLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

// ---------- Primitive meshes ----------
function box([sx, sy, sz]: number[]): Geometry {
  const g: Geometry = { positions: [], normals: [], uvs: [], indices: [] };
  for (const [n, u, v] of [[[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]]]) {
    const at = g.positions.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      g.positions.push(...[sx, sy, sz].map((size, k) => (n[k] + u[k] * a + v[k] * b) * size / 2));
      g.normals.push(...n); g.uvs.push((a + 1) / 2, (1 - b) / 2);
    }
    g.indices.push(at, at + 1, at + 2, at, at + 2, at + 3);
  }
  return g;
}

function plane(w: number, h: number, facing: 'x' | 'y' | 'z' = 'y'): Geometry {
  const at = (a: number, b: number): number[] => (facing === 'y' ? [a, 0, -b] : facing === 'z' ? [a, b, 0] : [0, b, -a]);
  const n = facing === 'y' ? [0, 1, 0] : facing === 'z' ? [0, 0, 1] : [1, 0, 0];
  return { positions: [[-w, -h], [w, -h], [w, h], [-w, h]].flatMap(([a, b]) => at(a / 2, b / 2)), normals: [...n, ...n, ...n, ...n], uvs: [0, 1, 1, 1, 1, 0, 0, 0], indices: [0, 1, 2, 0, 2, 3] };
}

/** Surface of revolution around Y. Each profile point is [radius, height, normal out, normal up], bottom to top. */
function lathe(profile: number[][], segments = 32): Geometry {
  const g: Geometry = { positions: [], normals: [], uvs: [], indices: [] };
  const rows = profile.length;
  profile.forEach(([r, y, out, up], row) => {
    for (let s = 0; s <= segments; s++) {
      const a = s / segments * 2 * Math.PI, sin = Math.sin(a), cos = Math.cos(a);
      g.positions.push(r * sin, y, r * cos); g.normals.push(out * sin, up, out * cos); g.uvs.push(s / segments, 1 - row / (rows - 1));
      if (row < rows - 1 && s < segments) {
        const i = row * (segments + 1) + s, j = i + segments + 1;
        g.indices.push(i, i + 1, j + 1, i, j + 1, j);
      }
    }
  });
  return g;
}

function sphere(radius: number, height = radius * 2): Geometry {
  return lathe(Array.from({ length: 17 }, (_, i) => { const a = (i / 16 - 0.5) * Math.PI; return [Math.cos(a) * radius, Math.sin(a) * height / 2, Math.cos(a), Math.sin(a)]; }));
}

function cylinder(top: number, bottom: number, height: number): Geometry {
  const h = height / 2, slope = Math.hypot(height, bottom - top) || 1, out = height / slope, up = (bottom - top) / slope;
  return lathe([[0, -h, 0, -1], [bottom, -h, 0, -1], [bottom, -h, out, up], [top, h, out, up], [top, h, 0, 1], [0, h, 0, 1]]);
}

function capsule(radius: number, height: number): Geometry {
  const mid = Math.max(0, height / 2 - radius);
  const cap = (from: number, shift: number): number[][] => Array.from({ length: 9 }, (_, i) => { const a = (from + i / 16) * Math.PI; return [Math.cos(a) * radius, Math.sin(a) * radius + shift, Math.cos(a), Math.sin(a)]; });
  return lathe([...cap(-0.5, -mid), ...cap(0, mid)]);
}

function torus(inner: number, outer: number): Geometry {
  const tube = (outer - inner) / 2, centre = inner + tube;
  return lathe(Array.from({ length: 17 }, (_, i) => { const a = i / 16 * 2 * Math.PI - Math.PI; return [centre + Math.cos(a) * tube, Math.sin(a) * tube, Math.cos(a), Math.sin(a)]; }));
}

// ---------- GLB ----------
function parseGlb(bytes: Buffer): { json: any; bin: Buffer } {
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67) throw new Error('Not a GLB file.');
  let json: any = null, bin: Buffer = Buffer.alloc(0);
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(at), type = bytes.readUInt32LE(at + 4), body = bytes.subarray(at + 8, at + 8 + size);
    if (type === 0x4e4f534a) json = JSON.parse(body.toString('utf8'));
    else if (type === 0x004e4942 && !bin.length) bin = body;
    at += 8 + size;
  }
  if (!json) throw new Error('The GLB file has no scene data.');
  return { json, bin };
}

function writeGlb(json: any, chunks: Buffer[], length: number): Buffer {
  const out = { ...json, asset: { version: '2.0', generator: 'ClankerController-Scene', ...(json.asset?.extras ? { extras: json.asset.extras } : {}) }, buffers: length ? [{ byteLength: length }] : [] };
  for (const key of Object.keys(out)) if (Array.isArray(out[key]) && !out[key].length) delete out[key];
  const text = Buffer.from(JSON.stringify(out)), head = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 32)]);
  const top = Buffer.alloc(20), mid = Buffer.alloc(8), padded = length + (4 - length % 4) % 4;
  top.writeUInt32LE(0x46546c67, 0); top.writeUInt32LE(2, 4); top.writeUInt32LE(28 + head.length + padded, 8);
  top.writeUInt32LE(head.length, 12); top.writeUInt32LE(0x4e4f534a, 16);
  mid.writeUInt32LE(padded, 0); mid.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([top, head, mid, ...chunks, Buffer.alloc(padded - length)]);
}

function imageMime(bytes: Buffer): string {
  if (bytes.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  return bytes.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : '';
}

class SceneGlb {
  json: any = { scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], materials: [], textures: [], images: [], accessors: [], bufferViews: [], cameras: [], skins: [], animations: [] };
  chunks: Buffer[] = [];
  length = 0;
  images = new Map<string, number>();

  private push(bytes: Buffer): number {
    const pad = (4 - this.length % 4) % 4, at = this.length + pad;
    if (pad) this.chunks.push(Buffer.alloc(pad));
    this.chunks.push(bytes);
    this.length = at + bytes.length;
    return at;
  }

  view(bytes: Buffer): number {
    return this.json.bufferViews.push({ buffer: 0, byteOffset: this.push(bytes), byteLength: bytes.length }) - 1;
  }

  private floats(data: number[], type: 'VEC2' | 'VEC3'): number {
    const size = type === 'VEC2' ? 2 : 3, f = Float32Array.from(data);
    const range = (pick: (...v: number[]) => number): number[] => Array.from({ length: size }, (_, c) => { let v = f[c]; for (let i = c; i < f.length; i += size) v = pick(v, f[i]); return v; });
    return this.json.accessors.push({ bufferView: this.view(Buffer.from(f.buffer)), componentType: 5126, count: f.length / size, type, min: range(Math.min), max: range(Math.max) }) - 1;
  }

  /** A mesh reused by several objects stays unnamed, so each shows its own object's name. */
  mesh(surfaces: Geometry | Geometry[], materials: (number | null | undefined)[] = []): number {
    const primitives = [surfaces].flat().map((g, i) => {
      const attributes = { POSITION: this.floats(g.positions, 'VEC3'), ...(g.normals.length ? { NORMAL: this.floats(g.normals, 'VEC3') } : {}), ...(g.uvs.length ? { TEXCOORD_0: this.floats(g.uvs, 'VEC2') } : {}) };
      const indices = this.json.accessors.push({ bufferView: this.view(Buffer.from(Uint32Array.from(g.indices).buffer)), componentType: 5125, count: g.indices.length, type: 'SCALAR' }) - 1;
      return { attributes, indices, ...(materials[i] != null ? { material: materials[i] } : {}) };
    });
    return this.json.meshes.push({ primitives }) - 1;
  }

  texture(file: string): number | null {
    if (!this.images.has(file)) {
      let index = -1;
      try {
        const bytes = fs.statSync(file).size <= MAX_IMAGE ? fs.readFileSync(file) : Buffer.alloc(16), mimeType = imageMime(bytes);
        if (mimeType) {
          const source = this.json.images.push({ name: path.basename(file), bufferView: this.view(bytes), mimeType }) - 1;
          index = this.json.textures.push({ source }) - 1;
        }
      } catch { /* a missing texture leaves the plain colour */ }
      this.images.set(file, index);
    }
    const index = this.images.get(file)!;
    return index < 0 ? null : index;
  }

  material(m: PbrInput): number {
    const map = m.colorTexture ? this.texture(m.colorTexture) : null, normal = m.normalTexture ? this.texture(m.normalTexture) : null;
    const color = m.color || [1, 1, 1, 1];
    return this.json.materials.push({
      name: m.name, doubleSided: Boolean(m.doubleSided),
      pbrMetallicRoughness: { baseColorFactor: [...color.slice(0, 3).map(srgbToLinear), color[3] ?? 1], metallicFactor: m.metallic ?? 0, roughnessFactor: m.roughness ?? 1, ...(map != null ? { baseColorTexture: { index: map } } : {}) },
      ...(normal != null ? { normalTexture: { index: normal } } : {}),
      ...(m.emissive ? { emissiveFactor: m.emissive.slice(0, 3).map((v) => Math.min(1, srgbToLinear(v))) } : {}),
      ...(m.alpha && (map != null || (color[3] ?? 1) < 1) ? (m.alpha === 'cut' ? { alphaMode: 'MASK', alphaCutoff: 0.5 } : { alphaMode: 'BLEND' }) : {}),
    }) - 1;
  }

  node(name: string, matrix: Mat4 | null, children: number[] = [], extra: any = {}): number {
    return this.json.nodes.push({ name, ...(matrix && matrix.some((v, i) => v !== IDENTITY[i]) ? { matrix } : {}), ...(children.length ? { children } : {}), ...extra }) - 1;
  }

  /** Copies a GLB's data in once. `rename` replaces materials by name. Use place() for each occurrence. */
  asset(bytes: Buffer, rename: (material: string) => number | null = () => null): GlbAsset {
    const { json: src, bin } = parseGlb(bytes), to = this.json, base = this.push(bin);
    const at = { view: to.bufferViews.length, accessor: to.accessors.length, image: to.images.length, texture: to.textures.length, material: to.materials.length, mesh: to.meshes.length, camera: to.cameras.length };
    for (const v of src.bufferViews || []) to.bufferViews.push({ ...v, buffer: 0, byteOffset: base + (v.byteOffset || 0) });
    for (const a of src.accessors || []) {
      to.accessors.push({ ...a, ...(a.bufferView != null ? { bufferView: a.bufferView + at.view } : {}), ...(a.sparse ? { sparse: { ...a.sparse, indices: { ...a.sparse.indices, bufferView: a.sparse.indices.bufferView + at.view }, values: { ...a.sparse.values, bufferView: a.sparse.values.bufferView + at.view } } } : {}) });
    }
    for (const i of src.images || []) to.images.push(i.bufferView != null ? { ...i, bufferView: i.bufferView + at.view } : i);
    for (const t of src.textures || []) {
      const webp = t.extensions?.EXT_texture_webp?.source;
      to.textures.push({ source: (webp ?? t.source ?? 0) + at.image });
    }
    // Texture slots sit at several depths (core, extensions, Clanker's split channels); all are `{ index }`.
    const shift = (v: any): any => (Array.isArray(v) || !v || typeof v !== 'object' ? v
      : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'index' && typeof x === 'number' ? x + at.texture : shift(x)])));
    for (const m of src.materials || []) to.materials.push(shift(m));
    for (const m of src.meshes || []) {
      to.meshes.push({
        ...m, primitives: m.primitives.map((p: any) => ({
          ...p, attributes: Object.fromEntries(Object.entries(p.attributes).map(([k, v]) => [k, Number(v) + at.accessor])),
          ...(p.indices != null ? { indices: p.indices + at.accessor } : {}),
          ...(p.material != null ? { material: rename(src.materials?.[p.material]?.name || '') ?? p.material + at.material } : {}),
          targets: undefined,
        })),
      });
    }
    for (const c of src.cameras || []) to.cameras.push(c);
    return {
      nodes: (src.nodes || []).map((n: any) => ({ ...n, ...(n.mesh != null ? { mesh: n.mesh + at.mesh } : {}), ...(n.camera != null ? { camera: n.camera + at.camera } : {}) })),
      skins: (src.skins || []).map((s: any) => ({ ...s, ...(s.inverseBindMatrices != null ? { inverseBindMatrices: s.inverseBindMatrices + at.accessor } : {}) })),
      animations: (src.animations || []).map((a: any) => ({ ...a, samplers: a.samplers.map((s: any) => ({ ...s, input: s.input + at.accessor, output: s.output + at.accessor })) })),
      roots: src.scenes?.[src.scene || 0]?.nodes || [],
    };
  }

  /** Adds one copy of an asset's node tree and returns its top nodes. */
  place(asset: GlbAsset): number[] {
    const to = this.json, base = to.nodes.length, skin = to.skins.length;
    for (const n of asset.nodes) to.nodes.push({ ...n, ...(n.children ? { children: n.children.map((c: number) => c + base) } : {}), ...(n.skin != null ? { skin: n.skin + skin } : {}) });
    for (const s of asset.skins) to.skins.push({ ...s, joints: s.joints.map((j: number) => j + base), ...(s.skeleton != null ? { skeleton: s.skeleton + base } : {}) });
    asset.animations.forEach((a, i) => {
      const name = a.name || `Clip ${i + 1}`;
      // Copies of one character play their shared clip together.
      let clip = to.animations.find((c: any) => c.name === name);
      if (!clip) to.animations.push(clip = { name, samplers: [], channels: [] });
      const offset = clip.samplers.length;
      clip.samplers.push(...a.samplers);
      clip.channels.push(...a.channels.filter((c: any) => c.target.node != null).map((c: any) => ({ sampler: c.sampler + offset, target: { ...c.target, node: c.target.node + base } })));
    });
    return asset.roots.map((r) => r + base);
  }

  finish(roots: number[], note = ''): Buffer {
    this.json.scenes[0].nodes = roots;
    if (note) this.json.asset = { extras: { clankerNote: note } };
    return writeGlb(this.json, this.chunks, this.length);
  }
}

/** Packs a .gltf and the .bin and image files next to it into one GLB. Returns null when it has no side files. */
function packGltf(file: string): Buffer | null {
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  const external = (uri: unknown): uri is string => typeof uri === 'string' && !/^data:/i.test(uri);
  if (![...(json.buffers || []), ...(json.images || [])].some((x: any) => external(x.uri))) return null;
  const read = (uri: string): Buffer => {
    if (/^[a-z][a-z0-9+.-]*:|^[\\/]/i.test(uri)) throw new Error(`${path.basename(file)} points outside its folder (${uri.slice(0, 80)}).`);
    const target = path.resolve(path.dirname(file), decodeURIComponent(uri));
    if (!fs.existsSync(target)) throw new Error(`${path.basename(file)} needs ${uri}, which is missing.`);
    return fs.readFileSync(target);
  };
  const starts: number[] = [];
  const chunks: Buffer[] = [];
  let length = 0;
  const add = (bytes: Buffer): number => { const pad = (4 - length % 4) % 4; chunks.push(Buffer.alloc(pad), bytes); const at = length + pad; length = at + bytes.length; return at; };
  for (const b of json.buffers || []) starts.push(add(external(b.uri) ? read(b.uri) : Buffer.from(String(b.uri || '').split(',')[1] || '', 'base64')));
  json.bufferViews = (json.bufferViews || []).map((v: any) => ({ ...v, buffer: 0, byteOffset: starts[v.buffer || 0] + (v.byteOffset || 0) }));
  const missing: string[] = [];
  json.images = (json.images || []).map((image: any) => {
    if (!external(image.uri)) return image;
    try {
      const bytes = read(image.uri), mimeType = imageMime(bytes);
      if (!mimeType) throw new Error('format');
      const { uri: _uri, ...rest } = image;
      return { ...rest, mimeType, bufferView: json.bufferViews.push({ buffer: 0, byteOffset: add(bytes), byteLength: bytes.length }) - 1 };
    } catch { missing.push(path.basename(image.uri)); return { name: image.name }; }
  });
  if (missing.length) json.asset = { ...json.asset, extras: { ...json.asset?.extras, clankerNote: `Textures not shown: ${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ` +${missing.length - 4}` : ''}` } };
  return writeGlb(json, chunks, length);
}

module.exports = { SceneGlb, packGltf, parseGlb, mul, invert, compose, IDENTITY, box, plane, sphere, cylinder, capsule, torus };
