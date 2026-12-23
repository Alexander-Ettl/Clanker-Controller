'use strict';

// Godot's own data formats: binary resources and scenes (.res, .scn) and the packed vertex buffers of an
// ArrayMesh. Binary files are rewritten as the sections of the text format, so engine-scenes.ts reads one shape.
// Layouts follow core/io/resource_format_binary.cpp and servers/rendering_server.cpp in Godot 4.

const zlib = require('node:zlib') as typeof import('node:zlib');

interface GodotSection { kind: string; attrs: Record<string, string>; props: Record<string, string> }
interface GodotSurface { positions: number[]; normals: number[]; uvs: number[]; indices: number[]; material: string }

// ---------- Text values ----------
/** One value of the text format: numbers, strings, arrays, dictionaries, or `{ type, args, raw }` for a constructor. */
function godotValue(raw: string): any {
  let at = 0;
  const space = (): void => { while (at < raw.length && /[\s,]/.test(raw[at])) at++; };
  const read = (): any => {
    space();
    const start = at, ch = raw[at];
    if (ch === '"') {
      for (at++; at < raw.length && raw[at] !== '"'; at++) if (raw[at] === '\\') at++;
      const text = raw.slice(start + 1, at++);
      return text.includes('\\') ? text.replace(/\\(.)/gs, '$1') : text;
    }
    if (ch === '[' || ch === '{') {
      const close = ch === '[' ? ']' : '}', list: any[] = [], dict: Record<string, any> = {};
      for (at++; ;) {
        space();
        if (at >= raw.length) break;
        if (raw[at] === close) { at++; break; }
        const value = read();
        if (ch === '[') { list.push(value); continue; }
        space();
        if (raw[at] === ':') at++;
        dict[String(value)] = read();
      }
      return ch === '[' ? list : dict;
    }
    if (ch === '&' || ch === '^') { at++; return read(); }
    const word = /[^\s,()[\]{}:"]+/y;
    word.lastIndex = at;
    const token = word.exec(raw)?.[0];
    if (!token) { at++; return null; }
    at += token.length;
    if (raw[at] === '[' && /^(Array|Dictionary)$/.test(token)) at = raw.indexOf(']', at) + 1; // Array[Type](…)
    if (raw[at] !== '(') return token === 'true' ? true : token === 'false' ? false : token === 'null' ? null : Number.isNaN(Number(token)) ? token : Number(token);
    if (/^Packed(Byte|Int32|Int64|Float32|Float64)Array$/.test(token)) {
      const end = raw.indexOf(')', at), body = raw.slice(at + 1, end).trim();
      at = end + 1;
      if (body.startsWith('"')) return Buffer.from(body.slice(1, -1), 'base64');
      const values = body ? body.split(',').map(Number) : [];
      return token === 'PackedByteArray' ? Buffer.from(values) : values;
    }
    const args: any[] = [];
    for (at++; ;) { space(); if (at >= raw.length) break; if (raw[at] === ')') { at++; break; } args.push(read()); }
    return token === 'Array' || token === 'Dictionary' ? args[0] : { type: token, args, raw: raw.slice(start, at) };
  };
  return read();
}

// ---------- ArrayMesh ----------
const FORMAT = { normal: 2, tangent: 4, color: 8, uv: 16, uv2: 32, flat: 2 ** 25, compressed: 2 ** 29 };

/** Unpacks one entry of an ArrayMesh's `_surfaces`; null when it is not a triangle surface this reads. */
function godotSurface(surface: any): GodotSurface | null {
  const count = surface?.vertex_count | 0, format = Number(surface?.format) || 0, low = format % 2 ** 32, bytes = surface?.vertex_data;
  const has = (flag: number): boolean => Math.floor(low / flag) % 2 === 1;
  if (surface?.primitive !== 3 || !count || !Buffer.isBuffer(bytes) || has(FORMAT.flat)) return null;
  const packed = has(FORMAT.compressed), current = Math.floor(format / 2 ** 35) % 256 > 0;
  const lead = packed ? 8 : 12, frame = (has(FORMAT.normal) ? 4 : 0) + (has(FORMAT.tangent) && !packed ? 4 : 0);
  // Since 4.2 all positions come first and the normals follow; before that each vertex kept them together.
  const stride = current ? lead : lead + frame, frameAt = current ? lead * count : lead, frameStride = current ? frame : stride;
  if (bytes.length < (current ? frameAt + frameStride * count : stride * count)) return null;
  const box = surface.aabb?.args || [0, 0, 0, 1, 1, 1], unit = (at: number): number => bytes.readUInt16LE(at) / 65535;
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [];
  for (let i = 0; i < count; i++) {
    const at = i * stride;
    for (let k = 0; k < 3; k++) positions.push(packed ? box[k] + box[k + 3] * unit(at + k * 2) : bytes.readFloatLE(at + k * 4));
    if (!has(FORMAT.normal)) continue;
    const n = frameAt + i * frameStride, x = unit(n) * 2 - 1, y = unit(n + 2) * 2 - 1, z = 1 - Math.abs(x) - Math.abs(y), fold = Math.max(0, -z);
    const v = [x + (x >= 0 ? -fold : fold), y + (y >= 0 ? -fold : fold), z], len = Math.hypot(...v) || 1;
    let [a, b, c] = v.map((value) => value / len);
    if (packed) {
      // The three axes are stored as one rotation: axis here, angle beside the position.
      const angle = Math.abs(unit(at + 6) * 2 - 1) * Math.PI, cos = Math.cos(angle), sin = Math.sin(angle), k = (1 - cos) * c;
      [a, b, c] = [k * a - sin * b, k * b + sin * a, k * c + cos];
    }
    normals.push(a, b, c);
  }
  const attributes = surface.attribute_data, scale = surface.uv_scale?.args || [0, 0];
  if (has(FORMAT.uv) && Buffer.isBuffer(attributes)) {
    const skip = has(FORMAT.color) ? 4 : 0, step = attributes.length / count;
    for (let i = 0; i < count; i++) {
      const at = i * step + skip;
      for (let k = 0; k < 2; k++) {
        const v = packed ? attributes.readUInt16LE(at + k * 2) / 65535 : attributes.readFloatLE(at + k * 4);
        uvs.push(packed && scale[k] ? (v - 0.5) * scale[k] : v);
      }
    }
  }
  const total = surface.index_count | 0, index = surface.index_data, wide = count > 65536, indices: number[] = [];
  const pick = total && Buffer.isBuffer(index) ? (i: number): number => (wide ? index.readUInt32LE(i * 4) : index.readUInt16LE(i * 2)) : (i: number): number => i;
  // Godot's front faces run clockwise, glTF's the other way.
  for (let i = 0; i + 2 < (total || count); i += 3) indices.push(pick(i), pick(i + 2), pick(i + 1));
  return { positions, normals, uvs, indices, material: surface.material?.raw || '' };
}

// ---------- Binary files ----------
function unpackResource(bytes: Buffer): Buffer {
  const magic = bytes.toString('latin1', 0, 4);
  if (magic === 'RSRC') return bytes;
  if (magic !== 'RSCC') throw new Error('Not a Godot binary resource.');
  const mode = bytes.readUInt32LE(4), size = bytes.readUInt32LE(8), total = bytes.readUInt32LE(12), blocks = Math.floor(total / size) + 1;
  const inflate = mode === 2 ? (zlib as any).zstdDecompressSync : mode === 1 ? zlib.inflateSync : mode === 3 ? zlib.gunzipSync : null;
  if (!inflate || total > 256 * 1048576) throw new Error('This compressed Godot resource cannot be read.');
  const parts: Buffer[] = [];
  let at = 16 + blocks * 4;
  for (let i = 0; i < blocks; i++) { const length = bytes.readUInt32LE(16 + i * 4); if (length) parts.push(inflate(bytes.subarray(at, at + length))); at += length; }
  // The unpacked data has no magic of its own, and offsets inside it count from its start.
  return Buffer.concat(parts).subarray(0, total);
}

const quote = (text: string): string => `"${text.replace(/[\\"]/g, '\\$&')}"`;

/** Sections of a .res or .scn file, as parseGodot() gives them for the text formats. */
function parseGodotBinary(file: Buffer): GodotSection[] {
  const bytes = unpackResource(file);
  let at = bytes === file ? 4 : 0;
  const u32 = (): number => { const v = bytes.readUInt32LE(at); at += 4; return v; };
  if (u32()) throw new Error('Big-endian Godot resources are not supported.');
  at += 4 + 4 + 4; // real64, engine major and minor
  const version = u32();
  const text = (length = u32()): string => { const s = bytes.toString('utf8', at, at + length); at += length; return s.replace(/\0+$/, ''); };
  const type = text();
  at += 8;
  const flags = u32(), wide = Boolean(flags & 4);
  at += 8;
  if (flags & 8) text();
  at += 44;
  const names = Array.from({ length: u32() }, () => text());
  const external = Array.from({ length: u32() }, () => { const kind = text(), path = text(); if (flags & 2) at += 8; return { kind, path }; });
  const internal = Array.from({ length: u32() }, () => { const path = text(), offset = Number(bytes.readBigUInt64LE(at)); at += 8; return { path, offset }; });
  const name = (): string => { const id = u32(); return id >= 2 ** 31 ? text(id - 2 ** 31) : names[id] ?? ''; };
  const float = (): number => { const v = bytes.readFloatLE(at); at += 4; return v; };
  const double = (): number => { const v = bytes.readDoubleLE(at); at += 8; return v; };
  const int = (): number => { const v = bytes.readInt32LE(at); at += 4; return v; };
  const long = (): bigint => { const v = bytes.readBigInt64LE(at); at += 8; return v; };
  const real = wide ? double : float;
  const many = <T>(count: number, read: () => T): T[] => { if (count > bytes.length) throw new Error('This Godot resource is damaged.'); return Array.from({ length: count }, read); };
  const made = (kind: string, count: number, read: () => any): string => `${kind}(${many(count, read).join(', ')})`;
  const value = (): string => {
    const kind = u32();
    switch (kind) {
      case 1: return 'null';
      case 2: return u32() ? 'true' : 'false';
      case 3: return String(int());
      case 4: return String(float());
      case 5: case 44: return quote(text());
      case 10: return made('Vector2', 2, real);
      case 11: return made('Rect2', 4, real);
      case 12: return made('Vector3', 3, real);
      case 13: return made('Plane', 4, real);
      case 14: return made('Quaternion', 4, real);
      case 15: return made('AABB', 6, real);
      case 16: return made('Basis', 9, real);
      case 17: return made('Transform3D', 12, real);
      case 18: return made('Transform2D', 6, real);
      case 20: return made('Color', 4, float);
      case 22: { const head = u32(), count = head % 65536, sub = Math.floor(head / 65536) % 32768 + (version < 3 ? 1 : 0); return `NodePath(${quote(many(count + sub, name).join('/'))})`; }
      case 23: return String(u32());
      case 24: {
        const ref = u32();
        if (ref === 2) return `SubResource("${u32()}")`;
        if (ref === 3) return `ExtResource("${u32()}")`;
        if (ref === 1) { const kindName = text(); return `ExtResource("${external.push({ kind: kindName, path: text() }) - 1}")`; }
        return 'null';
      }
      case 26: return `{${many(u32() % 2 ** 31, () => `${value()}: ${value()}`).join(', ')}}`;
      case 30: return `[${many(u32() % 2 ** 31, value).join(', ')}]`;
      case 31: { const length = u32(), data = bytes.toString('base64', at, at + length); at += length + (4 - length % 4) % 4; return `PackedByteArray("${data}")`; }
      case 32: return made('PackedInt32Array', u32(), int);
      case 33: return made('PackedFloat32Array', u32(), float);
      case 34: return `[${many(u32(), () => quote(text())).join(', ')}]`;
      case 35: return made('PackedVector3Array', u32() * 3, real);
      case 36: return made('PackedColorArray', u32() * 4, float);
      case 37: return made('PackedVector2Array', u32() * 2, real);
      case 40: return String(long());
      case 41: return String(double());
      case 42: case 43: return 'null';
      case 45: return made('Vector2i', 2, int);
      case 46: return made('Rect2i', 4, int);
      case 47: return made('Vector3i', 3, int);
      case 48: return made('PackedInt64Array', u32(), long);
      case 49: return made('PackedFloat64Array', u32(), double);
      case 50: return made('Vector4', 4, real);
      case 51: return made('Vector4i', 4, int);
      case 52: return made('Projection', 16, real);
      case 53: return made('PackedVector4Array', u32() * 4, real);
      default: throw new Error(`Unknown value type ${kind} in a Godot resource.`);
    }
  };
  const resources = internal.map(({ offset }, i): GodotSection => {
    at = offset;
    const kind = text(), props: Record<string, string> = {};
    for (let n = u32(); n > 0; n--) { const key = name(); props[key] = value(); }
    return { kind: 'sub_resource', attrs: { id: String(i), type: kind }, props };
  });
  const main = resources[resources.length - 1];
  if (!main) throw new Error('This Godot resource is empty.');
  return [
    { kind: 'gd_resource', attrs: { type }, props: {} },
    ...external.map(({ kind, path }, i) => ({ kind: 'ext_resource', attrs: { id: String(i), type: kind, path }, props: {} })),
    ...resources, { kind: 'resource', attrs: {}, props: main.props },
    ...(main.attrs.type === 'PackedScene' ? sceneNodes(godotValue(main.props._bundled || '{}')) : []),
  ];
}

/** The node sections of a PackedScene, from its flat integer table. */
function sceneNodes(bundle: any): GodotSection[] {
  const { names = [], variants = [], nodes = [], node_paths: paths = [] } = bundle, out: GodotSection[] = [], where: string[] = [];
  const raw = (v: any): string => (v && typeof v === 'object' && 'raw' in v ? v.raw : typeof v === 'string' ? quote(v) : rawValue(v));
  for (let at = 0, i = 0; i < bundle.node_count && at < nodes.length; i++) {
    const [parent, , type, label, instance] = nodes.slice(at, at + 5), attrs: Record<string, string> = { name: names[label & 0x3ffff] || 'Node' }, props: Record<string, string> = {};
    const root = parent < 0 || parent === 0x7fffffff;
    if (!root) attrs.parent = parent & 0x40000000 ? String(paths[parent & 0xffffff]?.args?.[0] || '.') : where[parent] ?? '.';
    where.push(root ? '.' : attrs.parent === '.' ? attrs.name : `${attrs.parent}/${attrs.name}`);
    if (type !== 0x7fffffff && type >= 0) attrs.type = names[type] || '';
    if (instance >= 0) attrs.instance = raw(variants[instance & 0xffffff]);
    else if (root && bundle.base_scene != null) attrs.instance = raw(variants[bundle.base_scene]);
    at += 5;
    for (let n = nodes[at++]; n > 0; n--, at += 2) props[names[nodes[at] & 0x3fffffff]] = raw(variants[nodes[at + 1]]);
    at += 1 + nodes[at];
    out.push({ kind: 'node', attrs, props });
  }
  return out;
}

const rawValue = (v: any): string => (Buffer.isBuffer(v) ? `PackedByteArray("${v.toString('base64')}")`
  : Array.isArray(v) ? (v.length && v.every((n) => typeof n === 'number') ? `PackedInt32Array(${v.join(', ')})` : `[${v.map(rawValue).join(', ')}]`)
    : v && typeof v === 'object' ? ('raw' in v ? v.raw : `{${Object.entries(v).map(([k, value]) => `${quote(k)}: ${rawValue(value)}`).join(', ')}}`) : typeof v === 'string' ? quote(v) : String(v));

module.exports = { parseGodotBinary, godotSurface, godotValue };
