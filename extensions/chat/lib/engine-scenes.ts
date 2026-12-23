'use strict';

// Godot (.tscn, .escn) and Unity (.unity, .prefab) scenes are text that points at meshes elsewhere in the
// project. This rebuilds the visible 3D part as one GLB, without the engine: node transforms, built-in shapes,
// baked meshes, grid maps, model files, nested scenes, basic materials and cameras. Scripts, lights, terrain and
// shaders are left out.

const fs = require('node:fs') as typeof import('node:fs');
const fsp = require('node:fs/promises') as typeof import('node:fs/promises');
const path = require('node:path') as typeof import('node:path');
const { SceneGlb, mul, invert, compose, box, plane, sphere, cylinder, capsule, torus } = require('./scene-glb.ts');
const { parseGodotBinary, godotSurface, godotValue } = require('./godot-binary.ts');

type Mat4 = number[];
type LoadModel = (file: string) => Promise<Buffer>;
interface SceneContext {
  glb: any;
  load: LoadModel;
  root: string;
  missing: Map<string, number>;
  assets: Map<string, Promise<any>>;
  cache: Map<string, any>;
}

const MODEL_EXTS = new Set(['.glb', '.gltf', '.fbx', '.obj', '.blend', '.usd', '.usda', '.usdc', '.usdz', '.vrm']);
const GODOT_SCENE_EXTS = new Set(['.tscn', '.escn', '.scn']);
const GODOT_RESOURCE_EXTS = new Set(['.tres', '.res']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const MAX_NODES = 20000;
const MAX_DEPTH = 8;

const skip = (ctx: SceneContext, what: string): void => { ctx.missing.set(what, (ctx.missing.get(what) || 0) + 1); };
const readFile = (file: string): Buffer => {
  if (fs.statSync(file).size > 64 * 1048576) throw new Error(`${path.basename(file)} is too large to preview.`);
  return fs.readFileSync(file);
};
const readText = (file: string): string => readFile(file).toString('utf8');
const checkSize = (ctx: SceneContext): void => { if (ctx.glb.json.nodes.length > MAX_NODES) throw new Error(`This scene has more than ${MAX_NODES.toLocaleString('en-US')} objects, too many for a preview.`); };

function findUp(file: string, marker: string): string {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, marker))) return dir;
    if (path.dirname(dir) === dir) return '';
  }
}

/** A model file's data, copied into the scene once however often it is placed. */
function modelAsset(ctx: SceneContext, file: string, rename?: (material: string) => number | null): Promise<any> {
  let asset = ctx.assets.get(file);
  if (!asset) ctx.assets.set(file, asset = ctx.load(file).then((bytes) => ctx.glb.asset(bytes, rename)));
  return asset;
}

// ================= Godot =================
interface GodotSection { kind: string; attrs: Record<string, string>; props: Record<string, string> }

/** Sections of a .tscn/.tres file. Values stay raw text; multi-line arrays and dictionaries are kept whole. */
function parseGodot(text: string): GodotSection[] {
  const sections: GodotSection[] = [];
  let current: GodotSection | null = null, key = '', value = '', depth = 0, quoted = false;
  const scan = (line: string): void => {
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) { if (ch === '\\') i++; else if (ch === '"') quoted = false; } else if (ch === '"') quoted = true;
      else if ('([{'.includes(ch)) depth++;
      else if (')]}'.includes(ch)) depth--;
    }
  };
  const finish = (): void => {
    if (key === '[') {
      const head = /^\[(\w+)\s*([\s\S]*)\]\s*$/.exec(value.trim());
      if (head) {
        const attrs: Record<string, string> = {};
        for (const m of head[2].matchAll(/([\w/]+)\s*=\s*("(?:[^"\\]|\\.)*"|\w+\([^)]*\)|\[[^\]]*\]|[^\s\]]+)/g)) attrs[m[1]] = m[2].startsWith('"') ? m[2].slice(1, -1).replace(/\\(.)/g, '$1') : m[2];
        sections.push(current = { kind: head[1], attrs, props: {} });
      }
    } else if (current && key) current.props[key] = value.trim();
    key = ''; value = '';
  };
  for (const line of text.split(/\r?\n/)) {
    if (key) { value += `\n${line}`; scan(line); } else if (line.startsWith('[')) { key = '['; value = line; scan(line); } else {
      const eq = line.indexOf('=');
      if (eq < 1 || /^\s*;/.test(line)) continue;
      key = line.slice(0, eq).trim(); value = line.slice(eq + 1); scan(value);
    }
    if (depth <= 0 && !quoted) { depth = 0; finish(); }
  }
  return sections;
}

const nums = (raw: string | undefined): number[] => (raw ? [...raw.replace(/^\s*\w+\(/, '').matchAll(/-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi)].map((m) => Number(m[0])) : []);
const num = (raw: string | undefined, fallback: number): number => { const v = Number(raw); return raw != null && Number.isFinite(v) ? v : fallback; };
const vec = (raw: string | undefined, fallback: number[]): number[] => { const v = nums(raw); return v.length >= fallback.length ? v : fallback; };
const godotRef = (raw: string | undefined): { kind: string; id: string } | null => { const m = /^\s*(Ext|Sub)Resource\(\s*"?([^")\s]+)"?\s*\)/.exec(raw || ''); return m ? { kind: m[1], id: m[2] } : null; };

/** Column-major from Godot's order: the basis row by row, then the origin. */
const rows = (v: number[]): Mat4 => [v[0], v[3], v[6], 0, v[1], v[4], v[7], 0, v[2], v[5], v[8], 0, v[9] || 0, v[10] || 0, v[11] || 0, 1];

function godotTransform(props: Record<string, string>): Mat4 {
  const t = nums(props.transform);
  if (t.length === 12) return rows(t);
  const pos = vec(props.position ?? props.translation, [0, 0, 0]), scale = vec(props.scale, [1, 1, 1]);
  const [x, y, z] = props.rotation_degrees ? vec(props.rotation_degrees, [0, 0, 0]).map((v) => v * Math.PI / 180) : vec(props.rotation, [0, 0, 0]);
  const axis = (k: number, a: number): Mat4 => compose([0, 0, 0], [0, 1, 2].map((i) => (i === k ? Math.sin(a / 2) : 0)).concat(Math.cos(a / 2)), [1, 1, 1]);
  return mul(mul(mul(compose(pos, [0, 0, 0, 1], [1, 1, 1]), axis(1, y)), mul(axis(0, x), axis(2, z))), compose([0, 0, 0], [0, 0, 0, 1], scale));
}

function godotShape(type: string, p: Record<string, string>): any {
  switch (type) {
    case 'BoxMesh': case 'CSGBox3D': return box(vec(p.size, [1, 1, 1]));
    case 'CubeMesh': return box(vec(p.size, [2, 2, 2]));
    case 'PrismMesh': return box(vec(p.size, [1, 1, 1]));
    case 'SphereMesh': return sphere(num(p.radius, 0.5), num(p.height, 1));
    case 'CSGSphere3D': return sphere(num(p.radius, 0.5));
    case 'CylinderMesh': return cylinder(num(p.top_radius, 0.5), num(p.bottom_radius, 0.5), num(p.height, 2));
    case 'CSGCylinder3D': return cylinder(p.cone === 'true' ? 0 : num(p.radius, 0.5), num(p.radius, 0.5), num(p.height, 2));
    case 'CapsuleMesh': return capsule(num(p.radius, 0.5), num(p.height, 2));
    case 'TorusMesh': case 'CSGTorus3D': return torus(num(p.inner_radius, 0.5), num(p.outer_radius, 1));
    case 'QuadMesh': { const [w, h] = vec(p.size, [1, 1]); return plane(w, h, 'z'); }
    case 'PlaneMesh': { const [w, h] = vec(p.size, [2, 2]); return plane(w, h, p.orientation === '0' ? 'x' : p.orientation === '2' ? 'z' : 'y'); }
    default: return null;
  }
}

/** Places a model file at the scale chosen in Godot's import settings, which sit beside it. */
async function godotModel(ctx: SceneContext, file: string): Promise<number[]> {
  const nodes = ctx.glb.place(await modelAsset(ctx, file)), settings = `${file}.import`;
  const scale = fs.existsSync(settings) ? Number(/^nodes\/root_scale=(.+)$/m.exec(readText(settings))?.[1] ?? 1) : 1;
  return scale > 0 && scale !== 1 ? [ctx.glb.node(path.basename(file), compose([0, 0, 0], [0, 0, 0, 1], [scale, scale, scale]), nodes)] : nodes;
}

/** Resources of one scene or resource file, with res:// paths resolved. */
function godotFile(ctx: SceneContext, file: string): any {
  if (ctx.cache.has(file)) return ctx.cache.get(file);
  const sections: GodotSection[] = /\.(scn|res)$/i.test(file) ? parseGodotBinary(readFile(file)) : parseGodot(readText(file)), ext = new Map<string, string>(), sub = new Map<string, GodotSection>();
  for (const s of sections) {
    if (s.kind === 'ext_resource' && s.attrs.path) {
      const raw = s.attrs.path;
      ext.set(s.attrs.id, raw.startsWith('res://') ? path.join(ctx.root, raw.slice(6)) : path.resolve(path.dirname(file), raw));
    } else if (s.kind === 'sub_resource') sub.set(s.attrs.id, s);
  }
  const parsed = { file, sections, ext, sub, surfaces: new Map<string, any[]>(), shapes: new Map<string, number>(), materials: new Map<string, number | null>() };
  ctx.cache.set(file, parsed);
  return parsed;
}

function godotMaterial(ctx: SceneContext, doc: any, raw: string | undefined): number | null {
  const ref = godotRef(raw);
  if (!ref) return null;
  const key = `${ref.kind}:${ref.id}`;
  if (doc.materials.has(key)) return doc.materials.get(key);
  let owner = doc, props: Record<string, string> | undefined, type = '', name = ref.id, index: number | null = null;
  try {
    if (ref.kind === 'Sub') { const s = doc.sub.get(ref.id); props = s?.props; type = s?.attrs.type || ''; } else {
      const file = doc.ext.get(ref.id) || '';
      if (GODOT_RESOURCE_EXTS.has(path.extname(file).toLowerCase())) {
        owner = godotFile(ctx, file); name = path.basename(file, path.extname(file));
        props = owner.sections.find((s: GodotSection) => s.kind === 'resource')?.props;
        type = owner.sections.find((s: GodotSection) => s.kind === 'gd_resource')?.attrs.type || '';
      }
    }
  } catch { /* unreadable material: use the default */ }
  if (props && /^(Standard|ORM|Spatial)Material(3D)?$/.test(type)) {
    const image = (value: string | undefined): string | undefined => {
      const r = godotRef(value), f = r?.kind === 'Ext' ? owner.ext.get(r.id) : '';
      if (f && IMAGE_EXTS.has(path.extname(f).toLowerCase())) return f;
      if (r) skip(ctx, 'some textures');
      return undefined;
    };
    index = ctx.glb.material({
      name: props.resource_name?.replace(/^"|"$/g, '') || name, color: vec(props.albedo_color, [1, 1, 1, 1]), metallic: num(props.metallic, 0), roughness: num(props.roughness, 1),
      colorTexture: image(props.albedo_texture), normalTexture: image(props.normal_texture),
      emissive: props.emission_enabled === 'true' ? vec(props.emission, [0, 0, 0]).map((v) => v * Math.min(2, num(props.emission_energy_multiplier ?? props.emission_energy, 1))) : undefined,
      doubleSided: props.cull_mode === '2', alpha: ['', 'blend', 'cut', 'cut', 'blend'][num(props.transparency, 0)] || (props.flags_transparent === 'true' ? 'blend' : ''),
    });
  } else skip(ctx, type === 'ShaderMaterial' ? 'custom shaders' : 'materials');
  doc.materials.set(key, index);
  return index;
}

/** The mesh a property refers to, or the nodes of a model file. `override` lists replacement materials per surface. */
async function godotMesh(ctx: SceneContext, doc: any, raw: string | undefined, override: (string | undefined)[]): Promise<{ mesh?: number; nodes?: number[] }> {
  const ref = godotRef(raw);
  if (!ref) return {};
  let owner = doc, type = '', props: Record<string, string> = {}, key = `${ref.kind}:${ref.id}`;
  if (ref.kind === 'Sub') { const s = doc.sub.get(ref.id); type = s?.attrs.type || ''; props = s?.props || {}; } else {
    const file = doc.ext.get(ref.id) || '', ext = path.extname(file).toLowerCase();
    if (MODEL_EXTS.has(ext)) {
      try { return { nodes: await godotModel(ctx, file) }; } catch { skip(ctx, path.basename(file)); return {}; }
    }
    try {
      if (!GODOT_RESOURCE_EXTS.has(ext)) throw new Error('format');
      owner = godotFile(ctx, file);
    } catch { skip(ctx, path.basename(file) || 'meshes'); return {}; }
    key = 'self';
    props = owner.sections.find((s: GodotSection) => s.kind === 'resource')?.props || {};
    type = owner.sections.find((s: GodotSection) => s.kind === 'gd_resource')?.attrs.type || '';
  }
  if (!owner.surfaces.has(key)) {
    const baked = type === 'ArrayMesh' && props._surfaces ? godotValue(props._surfaces) : null, shape = baked ? null : godotShape(type, props);
    owner.surfaces.set(key, Array.isArray(baked) ? baked.map(godotSurface).filter(Boolean) : shape ? [{ ...shape, material: props.material }] : []);
  }
  const surfaces = owner.surfaces.get(key);
  if (!surfaces.length) { skip(ctx, type || 'meshes'); return {}; }
  const materials = surfaces.map((s: any, i: number) => godotMaterial(ctx, doc, override[i]) ?? godotMaterial(ctx, owner, s.material)), cacheKey = `${key}|${materials}`;
  if (!owner.shapes.has(cacheKey)) owner.shapes.set(cacheKey, ctx.glb.mesh(surfaces, materials));
  return { mesh: owner.shapes.get(cacheKey) };
}

/** Godot's 24 right-angle rotations in its own order, row by row. */
const GRID_TURNS = ['100010001', '0n0100001', 'n000n0001', '010n00001', '10000n010', '001100010', 'n00001010', '00nn00010', '1000n000n', '01010000n', 'n0001000n', '0n0n0000n', '1000010n0', '00n1000n0', 'n0000n0n0', '001n000n0', '001010n00', '0n0001n00', '00n0n0n00', '01000nn00', '0010n0100', '010001100', '00n010100', '0n000n100']
  .map((turn) => [...turn].map((c) => (c === 'n' ? -1 : Number(c))));

async function godotGrid(ctx: SceneContext, doc: any, props: Record<string, string>): Promise<number[]> {
  const ref = godotRef(props.mesh_library), cells = godotValue(props.data || '{}')?.cells || [];
  let library = doc, items: Record<string, string> | undefined;
  try {
    if (ref?.kind === 'Sub') items = doc.sub.get(ref.id)?.props;
    else if (ref) { library = godotFile(ctx, doc.ext.get(ref.id) || ''); items = library.sections.find((s: GodotSection) => s.kind === 'resource')?.props; }
  } catch { /* reported below */ }
  if (!items) { skip(ctx, 'GridMap'); return []; }
  const size = vec(props.cell_size, [2, 2, 2]), scale = num(props.cell_scale, 1), out: number[] = [];
  const centre = ['x', 'y', 'z'].map((axis) => (props[`cell_center_${axis}`] === 'false' ? 0 : 0.5));
  for (let i = 0; i + 2 < cells.length; i += 3) {
    checkSize(ctx);
    const short = (v: number): number => (v << 16) >> 16, item = cells[i + 2] & 0xffff, turn = GRID_TURNS[(cells[i + 2] >>> 16) & 31];
    const built = turn && await godotMesh(ctx, library, items[`item/${item}/mesh`], []);
    if (!built || (built.mesh == null && !built.nodes)) continue;
    const at = [short(cells[i]), cells[i] >> 16, short(cells[i + 1])].map((v, k) => (v + centre[k]) * size[k]);
    const own = nums(items[`item/${item}/mesh_transform`]);
    out.push(ctx.glb.node(items[`item/${item}/name`]?.replace(/"/g, '') || 'Tile', mul(rows([...turn.map((v) => v * scale), ...at]), own.length === 12 ? rows(own) : rows(GRID_TURNS[0])), built.nodes || [], built.mesh != null ? { mesh: built.mesh } : {}));
  }
  return out;
}

async function godotMultiMesh(ctx: SceneContext, doc: any, props: Record<string, string>, name: string): Promise<number[]> {
  const ref = godotRef(props.multimesh);
  let owner = doc, data: Record<string, string> | undefined;
  try {
    if (ref?.kind === 'Sub') data = doc.sub.get(ref.id)?.props;
    else if (ref) { owner = godotFile(ctx, doc.ext.get(ref.id) || ''); data = owner.sections.find((s: GodotSection) => s.kind === 'resource')?.props; }
  } catch { /* reported below */ }
  const buffer = data?.buffer ? godotValue(data.buffer) : [], floats = Buffer.isBuffer(buffer) ? [] : buffer;
  const step = 12 + (data?.use_colors === 'true' ? 4 : 0) + (data?.use_custom_data === 'true' ? 4 : 0), count = Math.floor(floats.length / step);
  if (!data || data.transform_format !== '1' || !count || count > 4000) { skip(ctx, 'MultiMeshInstance3D'); return []; }
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    checkSize(ctx);
    const built = await godotMesh(ctx, owner, data.mesh, []), t = floats.slice(i * step, i * step + 12);
    if (built.mesh != null || built.nodes) out.push(ctx.glb.node(name, [t[0], t[4], t[8], 0, t[1], t[5], t[9], 0, t[2], t[6], t[10], 0, t[3], t[7], t[11], 1], built.nodes || [], built.mesh != null ? { mesh: built.mesh } : {}));
  }
  return out;
}

/** Emits a scene's node tree and returns its top nodes. */
async function godotScene(ctx: SceneContext, file: string, depth = 0): Promise<number[]> {
  if (depth > MAX_DEPTH) { skip(ctx, 'deeply nested scenes'); return []; }
  const doc = godotFile(ctx, file);
  interface Item { name: string; section: GodotSection; children: Item[]; hidden: boolean }
  const byPath = new Map<string, Item>();
  let top: Item | null = null;
  for (const section of doc.sections as GodotSection[]) {
    if (section.kind !== 'node') continue;
    const item: Item = { name: section.attrs.name || 'Node', section, children: [], hidden: section.props.visible === 'false' };
    const parent = section.attrs.parent;
    if (parent == null) { top ||= item; byPath.set('.', item); continue; }
    byPath.set(parent === '.' ? item.name : `${parent}/${item.name}`, item);
    // A parent inside an instanced scene is not listed here; hang the node on its nearest listed ancestor.
    let at = parent;
    while (!byPath.has(at) && at.includes('/')) at = at.slice(0, at.lastIndexOf('/'));
    (byPath.get(at) || top)?.children.push(item);
  }
  if (!top) return [];
  const emit = async (item: Item): Promise<number | null> => {
    if (item.hidden) return null;
    checkSize(ctx);
    const { attrs, props } = item.section, children: number[] = [], extra: any = {};
    const type = attrs.type || '';
    const instance = godotRef(attrs.instance);
    if (instance) {
      const source = (instance.kind === 'Ext' && doc.ext.get(instance.id)) || '', ext = path.extname(source).toLowerCase();
      try {
        if (!fs.existsSync(source)) throw new Error('missing');
        if (GODOT_SCENE_EXTS.has(ext)) children.push(...await godotScene(ctx, source, depth + 1));
        else if (MODEL_EXTS.has(ext)) children.push(...await godotModel(ctx, source));
        else throw new Error('format');
      } catch (err: any) { if (/too many|more than/.test(err?.message || '')) throw err; skip(ctx, path.basename(source) || 'instanced scenes'); }
    } else if (/^MeshInstance(3D)?$/.test(type)) {
      const built = await godotMesh(ctx, doc, props.mesh, Array.from({ length: 32 }, (_, i) => props.material_override ?? props[`surface_material_override/${i}`] ?? props[`material/${i}`]));
      if (built.mesh != null) extra.mesh = built.mesh;
      if (built.nodes) children.push(...built.nodes);
    } else if (/^CSG(Box|Sphere|Cylinder|Torus)3D$/.test(type)) {
      if (num(props.operation, 0) === 0) extra.mesh = ctx.glb.mesh(godotShape(type, props), [godotMaterial(ctx, doc, props.material_override ?? props.material)]);
      else skip(ctx, 'CSG cut-outs');
    } else if (/^Camera(3D)?$/.test(type)) {
      const ortho = props.projection === '1', far = num(props.far, 4000), near = num(props.near, 0.05), half = num(props.size, 1) / 2;
      extra.camera = ctx.glb.json.cameras.push(ortho ? { type: 'orthographic', orthographic: { xmag: half, ymag: half, znear: near, zfar: far } } : { type: 'perspective', perspective: { yfov: num(props.fov, 75) * Math.PI / 180, znear: near, zfar: far } }) - 1;
    } else if (type === 'GridMap') children.push(...await godotGrid(ctx, doc, props));
    else if (type === 'MultiMeshInstance3D') children.push(...await godotMultiMesh(ctx, doc, props, item.name));
    else if (/^(GPUParticles3D|CPUParticles3D|HeightMapShape3D|CSGPolygon3D|CSGMesh3D)$/.test(type)) skip(ctx, type);
    for (const child of item.children) { const index = await emit(child); if (index != null) children.push(index); }
    return ctx.glb.node(item.name, godotTransform(props), children, extra);
  };
  const root = await emit(top);
  return root == null ? [] : [root];
}

// ================= Unity =================
interface UnityDoc { type: number; id: string; stripped: boolean; data: any }

/** The subset of YAML Unity writes: block maps and lists by indent, inline `{a: b}` maps, plain scalars. */
function parseUnityYaml(lines: string[]): any {
  let at = 0;
  const scalar = (raw: string): any => {
    const v = raw.trim();
    if (v.startsWith('{')) return Object.fromEntries([...v.slice(1, -1).matchAll(/([^:,{}]+):\s*([^,}]*)/g)].map((m) => [m[1].trim(), m[2].trim()]));
    if (v === '[]') return [];
    return /^(['"]).*\1$/.test(v) ? v.slice(1, -1) : v;
  };
  const indentOf = (line: string): number => line.length - line.trimStart().length;
  const block = (indent: number): any => {
    let out: any = null;
    while (at < lines.length) {
      const line = lines[at], here = indentOf(line), text = line.trim();
      if (!text) { at++; continue; }
      if (here < indent) break;
      if (text.startsWith('- ') || text === '-') {
        if (out && !Array.isArray(out)) break;
        out ||= [];
        const rest = text.slice(1).trimStart();
        if (/^[\w.[\] ]+:(\s|$)/.test(rest) && !rest.startsWith('{')) { lines[at] = `${' '.repeat(here + 2)}${rest}`; out.push(block(here + 2)); } else { at++; out.push(scalar(rest)); }
        continue;
      }
      if (Array.isArray(out)) break;
      out ||= {};
      const split = /^(.+?):(?:\s(.*)|$)/.exec(text);
      at++;
      if (!split) continue;
      if (split[2]?.trim()) { out[split[1]] = scalar(split[2]); continue; }
      while (at < lines.length && !lines[at].trim()) at++;
      const next = at < lines.length ? indentOf(lines[at]) : -1;
      out[split[1]] = next > here || (next === here && lines[at].trimStart().startsWith('-')) ? block(next) : '';
    }
    return out;
  };
  return block(0) || {};
}

function parseUnity(text: string): Map<string, UnityDoc> {
  const docs = new Map<string, UnityDoc>();
  if (!/^%YAML|^---/m.test(text)) throw new Error('This Unity file is saved in binary form. Set Project Settings > Editor > Asset Serialization to Force Text to preview it.');
  for (const part of text.split(/^--- /m).slice(1)) {
    const head = /^!u!(\d+) &(-?\d+)( stripped)?/.exec(part);
    if (!head) continue;
    const lines: string[] = [];
    // Unity wraps long inline maps onto the next line.
    for (const line of part.split(/\r?\n/).slice(1)) {
      const last = lines[lines.length - 1];
      if (last && (last.match(/\{/g)?.length || 0) > (last.match(/\}/g)?.length || 0)) lines[lines.length - 1] = `${last} ${line.trim()}`;
      else lines.push(line);
    }
    const body = parseUnityYaml(lines);
    docs.set(head[2], { type: Number(head[1]), id: head[2], stripped: Boolean(head[3]), data: Object.values(body)[0] || {} });
  }
  return docs;
}

const UNITY_GUID_CACHE = new Map<string, { at: number; guids: Map<string, string> }>();
const UNITY_GUID_TTL_MS = 15_000;

/** Read only the first 512 bytes of a .meta file — Unity always writes `guid:` on line 2. */
async function readMetaGuid(meta: string): Promise<string | null> {
  let fh: any;
  try {
    fh = await fsp.open(meta, 'r');
    const buf = Buffer.allocUnsafe(512);
    const { bytesRead } = await fh.read(buf, 0, 512, 0);
    const text = buf.toString('utf8', 0, bytesRead);
    const m = /^guid: ([0-9a-f]{32})/m.exec(text);
    return m ? m[1] : null;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** guid → asset path, from the .meta file beside every asset. */
async function unityGuids(root: string): Promise<Map<string, string>> {
  const now = Date.now();
  const cached = UNITY_GUID_CACHE.get(root);
  if (cached && now - cached.at < UNITY_GUID_TTL_MS) return cached.guids;
  const guids = new Map<string, string>(), queue = ['Assets', 'Packages'].map((d) => path.join(root, d));
  const wanted = /\.(prefab|unity|mat|shader|shadergraph|fbx|obj|blend|glb|gltf|png|jpe?g|webp)\.meta$/i, metas: string[] = [];
  while (queue.length && metas.length < 60000) {
    const dir = queue.pop()!;
    for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory() && !e.name.startsWith('.') && !e.name.endsWith('~')) queue.push(path.join(dir, e.name));
      else if (wanted.test(e.name)) metas.push(path.join(dir, e.name));
    }
  }
  for (let i = 0; i < metas.length; i += 64) {
    await Promise.all(metas.slice(i, i + 64).map(async (meta) => {
      const guid = await readMetaGuid(meta);
      if (guid) guids.set(guid, meta.slice(0, -5));
    }));
  }
  if (UNITY_GUID_CACHE.size >= 8) UNITY_GUID_CACHE.delete(UNITY_GUID_CACHE.keys().next().value!);
  UNITY_GUID_CACHE.set(root, { at: now, guids });
  return guids;
}

const UNITY_BUILTIN: Record<string, () => any> = {
  10202: () => box([1, 1, 1]), 10206: () => cylinder(0.5, 0.5, 2), 10207: () => sphere(0.5), 10208: () => capsule(0.5, 2), 10209: () => plane(10, 10),
  // Unity's quad faces -Z.
  10210: () => { const q = plane(1, 1, 'z'); return { ...q, positions: q.positions.map((v: number, i: number) => (i % 3 === 0 ? -v : v)), normals: q.normals.map((v: number) => -v) }; },
};
// Unity is left-handed: mirroring X turns its positions and rotations into glTF's.
const unityMatrix = (t: any): Mat4 => {
  const n = (v: any, f: number): number => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : f);
  const p = t.m_LocalPosition || {}, q = t.m_LocalRotation || {}, s = t.m_LocalScale || {};
  return compose([-n(p.x, 0), n(p.y, 0), n(p.z, 0)], [n(q.x, 0), -n(q.y, 0), -n(q.z, 0), n(q.w, 1)], [n(s.x, 1), n(s.y, 1), n(s.z, 1)]);
};

/** Metres per file unit; Unity bakes this into imported meshes. */
function fbxFileScale(file: string): number {
  if (path.extname(file).toLowerCase() !== '.fbx') return 1;
  const parseScale = (bytes: Buffer, at: number): number => {
    const type = bytes.indexOf('Number', at), value = bytes.indexOf('D', type + 6);
    const parsed = bytes.toString('latin1', 0, 5) === 'Kayda' && value > 0 && value + 9 < bytes.length
      ? bytes.readDoubleLE(value + 1)
      : Number(/UnitScaleFactor"[^\n]*?,([\d.]+)\s*$/m.exec(bytes.toString('latin1', at, Math.min(bytes.length, at + 160)))?.[1]);
    return Number.isFinite(parsed) && parsed > 0 && parsed < 1e6 ? parsed / 100 : 0.01;
  };
  // UnitScaleFactor sits in the FBX GlobalSettings header; inspect the first 64 KiB before reading multi-MB files.
  let fd = -1;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.allocUnsafe(65536);
    const read = fs.readSync(fd, head, 0, head.length, 0);
    const slice = head.subarray(0, read);
    const at = slice.indexOf('UnitScaleFactor');
    if (at >= 0 && at + 160 <= read) return parseScale(slice, at);
    if (read < head.length) return at >= 0 ? parseScale(slice, at) : 0.01;
  } finally {
    if (fd >= 0) fs.closeSync(fd);
  }
  const bytes = fs.readFileSync(file), at = bytes.indexOf('UnitScaleFactor');
  if (at < 0) return 0.01;
  return parseScale(bytes, at);
}

function unityMaterial(ctx: SceneContext, guids: Map<string, string>, guid: string): number | null {
  const key = `mat:${guid}`;
  if (ctx.cache.has(key)) return ctx.cache.get(key);
  const file = guids.get(guid);
  let index: number | null = null;
  if (file?.toLowerCase().endsWith('.mat')) {
    try {
      const m = [...parseUnity(readText(file)).values()].find((d) => d.type === 21)?.data, saved = m?.m_SavedProperties || {};
      const flat = (list: any): Record<string, any> => Object.assign({}, ...(Array.isArray(list) ? list : []));
      const colors = flat(saved.m_Colors), floats = flat(saved.m_Floats), textures = flat(saved.m_TexEnvs);
      const rgba = (c: any): number[] | undefined => (c ? [c.r, c.g, c.b, c.a].map((v) => Math.max(0, Math.min(1, Number(v) || 0))) : undefined);
      const image = (...names: string[]): string | undefined => {
        const used = names.map((n) => textures[n]?.m_Texture?.guid).filter((guid) => /[1-9a-f]/.test(guid || ''));
        const file = used.map((guid) => guids.get(guid)).find((f) => f && IMAGE_EXTS.has(path.extname(f).toLowerCase()));
        if (used.length && !file) skip(ctx, 'some textures');
        return file;
      };
      if (guids.has(m?.m_Shader?.guid || '')) skip(ctx, 'custom shaders');
      const glow = rgba(colors._EmissionColor), color = rgba(colors._BaseColor || colors._Color) || [1, 1, 1, 1];
      index = ctx.glb.material({
        name: m?.m_Name || path.basename(file, '.mat'), color, metallic: num(floats._Metallic, 0), roughness: 1 - num(floats._Smoothness ?? floats._Glossiness, 0.5),
        colorTexture: image('_BaseMap', '_MainTex', '_BaseColorMap'), normalTexture: image('_BumpMap', '_NormalMap'),
        emissive: glow && Math.max(...glow.slice(0, 3)) > 0.02 ? glow : undefined, alpha: num(floats._Surface, 0) === 1 || num(floats._Mode, 0) >= 2 ? 'blend' : num(floats._AlphaClip, 0) === 1 || num(floats._Mode, 0) === 1 ? 'cut' : '',
      });
    } catch { skip(ctx, 'materials'); }
  }
  ctx.cache.set(key, index);
  return index;
}

/** A model file plus what Unity's importer adds: extracted materials and the file's unit scale. */
async function unityModel(ctx: SceneContext, guids: Map<string, string>, file: string): Promise<any> {
  const key = `unityModel:${file}`;
  if (ctx.cache.has(key)) return ctx.cache.get(key);
  let mapped: Record<string, string> = {}, names: Record<string, string> = {};
  try {
    const importer = parseUnityYaml(readText(`${file}.meta`).split(/\r?\n/)).ModelImporter, list = importer?.externalObjects, table = importer?.internalIDToNameTable;
    // Projects started before Unity 2019 list which mesh an ID stands for; later ones only store a hash.
    names = Array.isArray(table) ? Object.fromEntries(table.map((x: any) => [Object.values(x.first || {})[0], x.second])) : importer?.fileIDToRecycleName || {};
    mapped = Object.fromEntries((Array.isArray(list) ? list : []).filter((x: any) => /Material/.test(x.first?.type || '')).map((x: any) => [x.first.name, x.second?.guid]));
  } catch { /* no import settings */ }
  const res = { ...await modelAsset(ctx, file, (name) => (mapped[name] ? unityMaterial(ctx, guids, mapped[name]) : null)), fileScale: fbxFileScale(file), names };
  ctx.cache.set(key, res);
  return res;
}

async function unityScene(ctx: SceneContext, guids: Map<string, string>, file: string, depth = 0): Promise<{ roots: number[]; rootTransform: string }> {
  if (depth > MAX_DEPTH) { skip(ctx, 'deeply nested prefabs'); return { roots: [], rootTransform: '' }; }
  let docs: Map<string, UnityDoc> = ctx.cache.get(file);
  if (!docs) ctx.cache.set(file, docs = parseUnity(readText(file)));
  const children = new Map<string, string[]>(), components = new Map<string, UnityDoc[]>();
  const add = (map: Map<string, any[]>, key: string, value: any): void => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]); };
  for (const d of docs.values()) {
    if (d.stripped) continue;
    if (d.type === 4 || d.type === 224) add(children, d.data.m_Father?.fileID || '0', d.id);
    else if (d.type === 1001) add(children, d.data.m_Modification?.m_TransformParent?.fileID || '0', d.id);
    else if (d.data.m_GameObject?.fileID) add(components, d.data.m_GameObject.fileID, d);
  }
  // Objects added below a nested prefab refer to a placeholder ("stripped") transform of that prefab.
  const placeholders = new Map<string, string[]>();
  for (const d of docs.values()) if (d.stripped && d.type === 4 && d.data.m_PrefabInstance?.fileID) add(placeholders, d.data.m_PrefabInstance.fileID, d.id);

  const meshOf = async (owner: UnityDoc[], name: string, extra: any, inner: number[]): Promise<void> => {
    const renderer = owner.find((c) => c.type === 23 || c.type === 137), ref = (owner.find((c) => c.type === 33) || owner.find((c) => c.type === 137))?.data.m_Mesh;
    if (!renderer || renderer.data.m_Enabled === '0' || !ref?.fileID || ref.fileID === '0') return;
    const materials = (Array.isArray(renderer.data.m_Materials) ? renderer.data.m_Materials : []).map((m: any) => (m.guid ? unityMaterial(ctx, guids, m.guid) : null));
    if (/^0{16}e0{15}$/.test(ref.guid || '')) {
      const make = UNITY_BUILTIN[ref.fileID], key = `shape:${ref.fileID}|${materials[0]}`;
      if (!make) { skip(ctx, 'built-in meshes'); return; }
      if (!ctx.cache.has(key)) ctx.cache.set(key, ctx.glb.mesh(make(), materials));
      extra.mesh = ctx.cache.get(key);
      return;
    }
    const source = guids.get(ref.guid || '') || '';
    if (!MODEL_EXTS.has(path.extname(source).toLowerCase())) { skip(ctx, source ? path.basename(source) : 'meshes outside the project'); return; }
    try {
      const model = await unityModel(ctx, guids, source), meshes = model.nodes.filter((n: any) => n.mesh != null);
      // Without a listed ID: the object placing a mesh nearly always keeps the mesh's own name.
      const plain = (v: string): string => v.replace(/[ ._](\(?\d+\)?)$/, '').toLowerCase();
      const pick = meshes.length === 1 ? meshes[0] : meshes.find((n: any) => n.name === model.names[ref.fileID]) || meshes.find((n: any) => n.name === name) || meshes.find((n: any) => plain(n.name || '') === plain(name));
      if (!pick) { skip(ctx, `parts of ${path.basename(source)}`); return; }
      const world = pick.extras?.clankerWorld, back = world && invert(world), s = model.fileScale;
      const mesh = ctx.glb.json.meshes[pick.mesh];
      // The renderer's own materials win over the model's, slot by slot.
      const own = materials.some((m: number | null) => m != null)
        ? ctx.glb.json.meshes.push({ ...mesh, primitives: mesh.primitives.map((p: any, i: number) => (p.mode === 1 || materials[Math.min(i, materials.length - 1)] == null ? p : { ...p, material: materials[Math.min(i, materials.length - 1)] })) }) - 1 : pick.mesh;
      inner.push(ctx.glb.node(pick.name || name, back ? mul(compose([0, 0, 0], [0, 0, 0, 1], [s, s, s]), back) : null, [], { mesh: own }));
    } catch { skip(ctx, path.basename(source)); }
  };

  const emit = async (id: string): Promise<number | null> => {
    const doc = docs.get(id);
    if (!doc) return null;
    checkSize(ctx);
    if (doc.type === 1001) return emitPrefab(doc);
    const object = docs.get(doc.data.m_GameObject?.fileID)?.data || {};
    if (object.m_IsActive === '0') return null;
    const name = object.m_Name || 'GameObject', owner = components.get(doc.data.m_GameObject?.fileID) || [], extra: any = {}, inner: number[] = [];
    await meshOf(owner, name, extra, inner);
    const camera = owner.find((c) => c.type === 20)?.data;
    if (camera) {
      const near = num(camera['near clip plane'], 0.3), far = num(camera['far clip plane'], 1000), half = num(camera['orthographic size'], 5);
      const index = ctx.glb.json.cameras.push(camera.orthographic === '1' ? { type: 'orthographic', orthographic: { xmag: half, ymag: half, znear: near, zfar: far } } : { type: 'perspective', perspective: { yfov: num(camera['field of view'], 60) * Math.PI / 180, znear: near, zfar: far } }) - 1;
      inner.push(ctx.glb.node(name, compose([0, 0, 0], [0, 1, 0, 0], [1, 1, 1]), [], { camera: index })); // Unity looks along +Z, glTF along -Z
    }
    if (owner.some((c) => c.type === 218)) skip(ctx, 'terrain');
    for (const child of children.get(id) || []) { const index = await emit(child); if (index != null) inner.push(index); }
    return ctx.glb.node(name, unityMatrix(doc.data), inner, extra);
  };

  const emitPrefab = async (doc: UnityDoc): Promise<number | null> => {
    const guid = doc.data.m_SourcePrefab?.guid || '', source = guids.get(guid) || '', ext = path.extname(source).toLowerCase();
    const changes = Array.isArray(doc.data.m_Modification?.m_Modifications) ? doc.data.m_Modification.m_Modifications : [];
    let roots: number[] = [], rootId = '', rest: any = {}, model: any = null;
    try {
      if (ext === '.prefab') {
        const nested = await unityScene(ctx, guids, source, depth + 1);
        roots = nested.roots; rootId = nested.rootTransform; rest = (ctx.cache.get(source) as Map<string, UnityDoc>).get(rootId)?.data || {};
      } else if (MODEL_EXTS.has(ext)) { model = await unityModel(ctx, guids, source); roots = ctx.glb.place(model); } else throw new Error('missing');
    } catch (err: any) { if (/more than/.test(err?.message || '')) throw err; skip(ctx, path.basename(source) || 'missing prefabs'); }
    rootId ||= changes.find((c: any) => c.propertyPath === 'm_LocalPosition.x')?.target?.fileID || '';
    const own = changes.filter((c: any) => c.target?.fileID === rootId), local: any = { m_LocalPosition: { ...rest.m_LocalPosition }, m_LocalRotation: { ...rest.m_LocalRotation }, m_LocalScale: { ...rest.m_LocalScale } };
    for (const c of own) { const [group, axis] = String(c.propertyPath).split('.'); if (local[group] && axis) local[group][axis] = c.value; }
    if (changes.some((c: any) => c.propertyPath === 'm_IsActive' && c.value === '0')) return null;
    const name = changes.find((c: any) => c.propertyPath === 'm_Name')?.value || path.basename(source, path.extname(source)) || 'Prefab';
    let matrix = unityMatrix(local);
    if (ext === '.prefab') {
      // The nested scene already applied its root's own transform; swap it for this instance's.
      const back = invert(unityMatrix(rest));
      if (back) matrix = mul(matrix, back);
    } else if (model) {
      // A model with one top object: Unity replaces that object's transform instead of adding a parent.
      const tops = model.nodes.filter((n: any) => n.extras?.clankerWorld && !n.extras.clankerChild), world = tops.length === 1 ? tops[0].extras.clankerWorld : null, back = world && invert(world);
      if (back) {
        const s = model.fileScale;
        if (!own.some((c: any) => String(c.propertyPath).startsWith('m_LocalScale'))) local.m_LocalScale = { x: Math.hypot(world[0], world[1], world[2]) / s, y: Math.hypot(world[4], world[5], world[6]) / s, z: Math.hypot(world[8], world[9], world[10]) / s };
        matrix = mul(unityMatrix(local), mul(compose([0, 0, 0], [0, 0, 0, 1], [s, s, s]), back));
      }
    }
    const added: number[] = [];
    for (const placeholder of placeholders.get(doc.id) || []) for (const child of children.get(placeholder) || []) { const index = await emit(child); if (index != null) added.push(index); }
    const inner = ctx.glb.node(name, matrix, roots);
    return added.length ? ctx.glb.node(name, null, [inner, ctx.glb.node(`${name} children`, unityMatrix(local), added)]) : inner;
  };

  const roots: number[] = [];
  const top = (children.get('0') || []).filter((id) => docs.get(id)?.type !== 224);
  for (const id of top) { const index = await emit(id); if (index != null) roots.push(index); }
  return { roots, rootTransform: top[0] || '' };
}

const ENGINE_SCENE_EXTS = new Set(['.tscn', '.escn', '.unity', '.prefab']);

/** One GLB for an engine scene. `load` turns a referenced model file into GLB bytes. */
async function engineSceneToGlb(file: string, load: LoadModel): Promise<Buffer> {
  const godot = /\.(tscn|escn)$/i.test(file);
  const root = godot ? findUp(file, 'project.godot') || path.dirname(file) : findUp(file, 'ProjectSettings') || path.dirname(file);
  const ctx: SceneContext = { glb: new SceneGlb(), load, root, missing: new Map(), assets: new Map(), cache: new Map() };
  const roots = godot ? await godotScene(ctx, file) : (await unityScene(ctx, await unityGuids(root), file)).roots;
  const missing = [...ctx.missing.keys()];
  const list = `${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ` +${missing.length - 4} more` : ''}`;
  if (!ctx.glb.json.nodes.some((n: any) => n.mesh != null)) {
    throw new Error(missing.length ? `No previewable 3D models in this scene. Not available: ${list}.` : `${path.basename(file)} has no 3D content to preview.`);
  }
  return ctx.glb.finish(roots, missing.length ? `Not shown: ${list}` : '');
}

module.exports = { ENGINE_SCENE_EXTS, engineSceneToGlb, parseGodot, parseUnity, godotTransform };
