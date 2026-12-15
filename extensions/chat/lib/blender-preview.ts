'use strict';

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const fsp = require('node:fs/promises') as typeof import('node:fs/promises');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { spawn } = require('node:child_process') as typeof import('node:child_process');
const { extensionRoot } = require('./paths.ts') as { extensionRoot: (fromDir?: string) => string };

interface RunBlenderOptions {
  timeoutMs?: number;
  signal?: AbortSignal | null;
}

interface RunBlenderResult {
  stdout: string;
  stderr: string;
  bin: string;
}

interface BlendToGlbOptions {
  limit?: number;
  signal?: AbortSignal | null;
}

interface BlendToGlbResult {
  path: string;
  size: number;
  cached: boolean;
}

interface CameraOptions {
  azimuthDeg?: number;
  elevationDeg?: number;
  zoom?: number;
  lens?: number;
  relEye?: unknown;
  relTarget?: unknown;
  up?: unknown;
  fovDeg?: number;
  projection?: string;
  orthoScale?: number;
}

interface RenderOptions {
  style?: string;
  quality?: string;
  aspect?: number;
  camera?: CameraOptions | null;
  signal?: AbortSignal | null;
}

interface ViewportCamera {
  relEye: number[];
  relTarget: number[];
  up: number[];
  fovDeg: number;
  projection: 'isometric' | 'perspective';
  orthoScale?: number;
}

interface NormalizedRenderOptions {
  ext: string;
  isBlend: boolean;
  style: string;
  quality: 'editorial' | 'draft';
  width: number;
  height: number;
  samples: number;
  azimuthDeg: number;
  elevationDeg: number;
  zoom: number;
  margin: number;
  lens: number;
  viewportCam: ViewportCamera | null;
}

interface RenderMeta {
  width: number;
  height: number;
  samples: number;
  style: string;
  engine: string;
  device?: string;
  blender?: string;
  elapsedMs?: number;
  cached?: boolean;
  [key: string]: unknown;
}

interface RenderBlenderPreviewResult {
  pngPath: string;
  uri: string;
  meta: RenderMeta;
}

const BLENDER_RENDER_EXTS = new Set<string>([
  '.blend', '.glb', '.gltf', '.stl', '.obj', '.ply', '.fbx', '.usd', '.usda', '.usdc', '.usdz',
]);

const BLENDER_STYLES = new Set<string>([
  'scene', 'daylight_editorial', 'keyshot_clean', 'obsidian_macro', 'warm_tabletop',
]);

const pendingGlb = new Map<string, Promise<BlendToGlbResult>>();
const pendingRender = new Map<string, Promise<RenderBlenderPreviewResult>>();

function isEnoent(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT');
}

function cacheRoot(): string {
  const uid = typeof process.getuid === 'function' ? `-${process.getuid()}` : '';
  const dir = path.join(os.tmpdir(), `clanker-blender-preview${uid}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

async function ensureDriverScript(prefix: string, content: string): Promise<string> {
  const hash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 12);
  const scriptPath = path.join(cacheRoot(), `${prefix}_${hash}.py`);
  try {
    const stat = await fsp.stat(scriptPath);
    if (stat.isFile() && stat.size === Buffer.byteLength(content, 'utf8')) return scriptPath;
  } catch { /* write below */ }
  const tmp = `${scriptPath}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, content, { encoding: 'utf8', mode: 0o600 });
  await fsp.rename(tmp, scriptPath);
  return scriptPath;
}

function blenderKitScriptsDir(): string {
  return path.join(extensionRoot(), 'lib');
}

function candidateBlenderBinaries(): string[] {
  const list: string[] = [];
  if (process.env.BLENDER_BIN) list.push(process.env.BLENDER_BIN);
  if (process.platform === 'win32') {
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter((v): v is string => Boolean(v))) {
      const root = path.join(base, 'Blender Foundation');
      try {
        const dirs = fs.readdirSync(root, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
        for (const name of dirs) list.push(path.join(root, name, 'blender.exe'));
      } catch { /* not installed here */ }
    }
    list.push('blender.exe', 'blender');
  } else if (process.platform === 'darwin') {
    list.push('/Applications/Blender.app/Contents/MacOS/Blender', 'blender');
  } else {
    list.push('blender', '/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender');
  }
  return [...new Set(list)];
}

function runBlender(args: readonly string[], { timeoutMs = 120000, signal = null }: RunBlenderOptions = {}): Promise<RunBlenderResult> {
  const bins = candidateBlenderBinaries();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('Blender render cancelled.'), { code: 'ABORT_ERR' }));
      return;
    }
    let idx = 0;
    const tryNext = (): void => {
      if (idx >= bins.length) {
        reject(new Error('Blender is not installed on this machine. Install Blender 4.2+ or set BLENDER_BIN to enable Blender 3D rendering preview.'));
        return;
      }
      const bin = bins[idx++];
      let child: import('node:child_process').ChildProcess;
      try {
        child = spawn(bin, args, {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
        });
      } catch (err: unknown) {
        if (isEnoent(err)) { tryNext(); return; }
        reject(err);
        return;
      }

      let stdout = '';
      let stderr = '';
      let settled = false;
      const cleanup = (): void => {
        clearTimeout(timer);
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      };
      const succeed = (val: RunBlenderResult): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      };
      const fail = (err: unknown): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const killChild = (): void => {
        try { child.kill('SIGKILL'); } catch {
          try { child.kill(); } catch {}
        }
      };
      const onAbort = (): void => {
        killChild();
        fail(Object.assign(new Error('Blender render cancelled.'), { code: 'ABORT_ERR' }));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => {
        killChild();
        fail(new Error('Blender timed out while preparing this preview.'));
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => { if (stdout.length < 32768) stdout += chunk.toString('utf8'); });
      child.stderr?.on('data', (chunk: Buffer) => { if (stderr.length < 32768) stderr += chunk.toString('utf8'); });
      child.once('error', (err: NodeJS.ErrnoException) => {
        if (isEnoent(err)) {
          cleanup();
          tryNext();
          return;
        }
        fail(err);
      });
      child.once('close', (code) => {
        if (code === 0) succeed({ stdout, stderr, bin });
        else {
          const detail = (stderr || stdout).trim().split('\n').slice(-4).join(' ').slice(0, 260);
          fail(new Error(`Blender exited with code ${code}${detail ? `: ${detail}` : ''}`));
        }
      });
    };
    tryNext();
  });
}

const GLB_CACHE_KEEP = 24;

/** Live previews write one GLB per saved revision; keep only the most recent ones. */
async function pruneGlbCache(keepPath: string): Promise<void> {
  try {
    const dir = cacheRoot();
    const names = (await fsp.readdir(dir)).filter((n) => /^[0-9a-f]{16}\.glb$/.test(n));
    if (names.length <= GLB_CACHE_KEEP) return;
    const entries = await Promise.all(names.map(async (n) => {
      const p = path.join(dir, n);
      const st = await fsp.stat(p).catch(() => null);
      return { p, t: st ? st.mtimeMs : 0 };
    }));
    entries.sort((a, b) => b.t - a.t);
    await Promise.all(entries.slice(GLB_CACHE_KEEP)
      .filter((e) => e.p !== keepPath)
      .map((e) => fsp.rm(e.p, { force: true }).catch(() => {})));
  } catch { /* best effort */ }
}

/** Exports a `.blend` file to a cached `.glb` so Clanker's interactive 3D viewer can orbit, measure, and inspect it. */
async function blendToGlb(blendPath: string, { limit = 64 * 1048576, signal = null }: BlendToGlbOptions = {}): Promise<BlendToGlbResult> {
  const resolved = path.resolve(blendPath);
  if (path.extname(resolved).toLowerCase() !== '.blend') throw new Error('Expected a .blend file.');
  const stat = await fsp.stat(resolved);
  if (!stat.isFile()) throw new Error('Blend file not found.');
  if (stat.size > limit) throw new Error('Blend file exceeds the preview size limit.');

  const tag = crypto.createHash('sha1').update(`glb-v3:${resolved}:${stat.size}:${stat.mtimeMs}`).digest('hex').slice(0, 16);
  const outPath = path.join(cacheRoot(), `${tag}.glb`);
  try {
    const cached = await fsp.stat(outPath);
    if (cached.size > 64) return { path: outPath, size: cached.size, cached: true };
  } catch { /* cache miss */ }

  const existing = pendingGlb.get(tag);
  if (existing) return existing;
  const tmpOut = `${outPath}.${process.pid}.${Date.now()}.tmp.glb`;
  const exportScript = `
import array, json, struct, sys
import bpy
from mathutils import Matrix

# Lean GLB for Clanker's 3D viewer: it reads only POSITION, indices, and the material base color
# (normals are rebuilt from triangles), so the whole export stays in Blender's C API:
# Mesh.transform() bakes the world + Z-up -> Y-up matrix and foreach_get() copies vertices and
# triangle indices straight into byte buffers. No numpy needed, no per-vertex Python loop.
out = sys.argv[-1]
TO_Y_UP = Matrix(((1, 0, 0, 0), (0, 0, 1, 0), (0, -1, 0, 0), (0, 0, 0, 1)))
dg = bpy.context.evaluated_depsgraph_get()
bin_chunks = bytearray()
buffer_views = []
accessors = []
meshes_json = []
nodes_json = []
materials_json = []
mat_index_map = {}

def add_view(raw, target):
    pad = (4 - (len(bin_chunks) % 4)) % 4
    if pad:
        bin_chunks.extend(b"\\x00" * pad)
    buffer_views.append({"buffer": 0, "byteOffset": len(bin_chunks), "byteLength": len(raw), "target": target})
    bin_chunks.extend(raw)
    return len(buffer_views) - 1

def add_indices(idx, vcount):
    if vcount <= 65535:
        idx = array.array("H", idx)
        ctype = 5123
    else:
        ctype = 5125
    accessors.append({"bufferView": add_view(idx.tobytes(), 34963), "componentType": ctype, "count": len(idx), "type": "SCALAR"})
    return len(accessors) - 1

def get_mat_index(mat):
    key = mat.name if mat else "__default__"
    if key in mat_index_map:
        return mat_index_map[key]
    pbr = {"baseColorFactor": [0.72, 0.74, 0.76, 1.0], "metallicFactor": 0.1, "roughnessFactor": 0.45}
    emissive = None
    if mat and mat.use_nodes and mat.node_tree:
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf:
            c = bsdf.inputs["Base Color"].default_value
            pbr["baseColorFactor"] = [float(c[0]), float(c[1]), float(c[2]), float(c[3])]
            pbr["metallicFactor"] = float(bsdf.inputs["Metallic"].default_value)
            pbr["roughnessFactor"] = float(bsdf.inputs["Roughness"].default_value)
            if "Emission Strength" in bsdf.inputs and float(bsdf.inputs["Emission Strength"].default_value) > 0.1:
                ec = bsdf.inputs["Emission Color"].default_value if "Emission Color" in bsdf.inputs else c
                emissive = [min(1.0, float(ec[0])), min(1.0, float(ec[1])), min(1.0, float(ec[2]))]
    m_def = {"name": key, "pbrMetallicRoughness": pbr, "doubleSided": True}
    if emissive:
        m_def["emissiveFactor"] = emissive
    materials_json.append(m_def)
    mat_index_map[key] = len(materials_json) - 1
    return mat_index_map[key]

for obj in bpy.context.scene.objects:
    if obj.type != "MESH" or obj.hide_render or obj.hide_viewport:
        continue
    if hasattr(obj, "visible_camera") and not obj.visible_camera:
        continue
    if obj.name.lower() in ("studio_floor", "studio_cyclorama") or obj.name.lower().startswith("negfill"):
        continue
    # Staging helpers: shadow catchers and camera-only backdrops (sweeps, cards) that cast no shadow and
    # are invisible to diffuse and glossy rays. Exporting them would frame the backdrop instead of the model.
    if getattr(obj, "is_shadow_catcher", False):
        continue
    if not getattr(obj, "visible_shadow", True) and not getattr(obj, "visible_diffuse", True) and not getattr(obj, "visible_glossy", True):
        continue
    eval_obj = obj.evaluated_get(dg)
    me = eval_obj.to_mesh()
    try:
        nv = len(me.vertices)
        if not nv:
            continue
        # Triangulate in object space first (as Blender itself does) so n-gons keep their diagonals.
        me.calc_loop_triangles()
        nt = len(me.loop_triangles)
        if not nt:
            continue
        tri = array.array("i", bytes(nt * 12))
        me.loop_triangles.foreach_get("vertices", tri)
        mats = array.array("i", bytes(nt * 4))
        me.loop_triangles.foreach_get("material_index", mats)
        xf = TO_Y_UP @ eval_obj.matrix_world
        me.transform(xf)
        co = array.array("f", bytes(nv * 12))
        me.vertices.foreach_get("co", co)
        if xf.determinant() < 0:
            # Mirrored objects: keep counter-clockwise winding so face normals still point outward.
            tri[1::3], tri[2::3] = tri[2::3], tri[1::3]
        xs, ys, zs = co[0::3], co[1::3], co[2::3]
        accessors.append({
            "bufferView": add_view(co.tobytes(), 34962), "componentType": 5126, "count": nv, "type": "VEC3",
            "min": [min(xs), min(ys), min(zs)], "max": [max(xs), max(ys), max(zs)],
        })
        p_acc = len(accessors) - 1
        slots = obj.material_slots
        if min(mats) == max(mats):
            groups = {mats[0]: tri}
        else:
            groups = {}
            for t, m in enumerate(mats):
                g = groups.get(m)
                if g is None:
                    g = groups[m] = array.array("i")
                g.extend(tri[t * 3:t * 3 + 3])
        primitives = []
        for slot, idx in sorted(groups.items()):
            mat = slots[slot].material if 0 <= slot < len(slots) else None
            primitives.append({"attributes": {"POSITION": p_acc}, "indices": add_indices(idx, nv), "material": get_mat_index(mat)})
        meshes_json.append({"name": obj.name, "primitives": primitives})
        nodes_json.append({"name": obj.name, "mesh": len(meshes_json) - 1})
    finally:
        eval_obj.to_mesh_clear()

if not nodes_json:
    sys.exit(2)

pad_bin = (4 - (len(bin_chunks) % 4)) % 4
if pad_bin:
    bin_chunks.extend(b"\\x00" * pad_bin)

gltf = {
    "asset": {"version": "2.0", "generator": "ClankerController-BlenderPreview"},
    "scene": 0,
    "scenes": [{"nodes": list(range(len(nodes_json)))}],
    "nodes": nodes_json,
    "meshes": meshes_json,
    "materials": materials_json,
    "accessors": accessors,
    "bufferViews": buffer_views,
    "buffers": [{"byteLength": len(bin_chunks)}],
}
json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
pad_json = (4 - (len(json_bytes) % 4)) % 4
if pad_json:
    json_bytes += b" " * pad_json

total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_chunks)
with open(out, "wb") as fh:
    fh.write(struct.pack("<4sII", b"glTF", 2, total_len))
    fh.write(struct.pack("<I4s", len(json_bytes), b"JSON"))
    fh.write(json_bytes)
    fh.write(struct.pack("<I4s", len(bin_chunks), b"BIN\\x00"))
    fh.write(bin_chunks)
`;
  const scriptPath = await ensureDriverScript('blend_to_glb_driver', exportScript);

  const job: Promise<BlendToGlbResult> = (async () => {
    try {
      await runBlender(['--background', '--factory-startup', '-noaudio', '--disable-autoexec', resolved, '--python', scriptPath, '--', tmpOut], { timeoutMs: 60000, signal });
      const outStat = await fsp.stat(tmpOut).catch(() => null);
      if (!outStat?.size || outStat.size < 64) throw new Error('Blender exported an empty GLB for this .blend file.');
      if (outStat.size > limit) {
        await fsp.rm(tmpOut, { force: true });
        throw new Error('Exported GLB exceeds the preview size limit.');
      }
      await fsp.rename(tmpOut, outPath);
      void pruneGlbCache(outPath);
      return { path: outPath, size: outStat.size, cached: false };
    } catch (err) {
      await fsp.rm(tmpOut, { force: true }).catch(() => {});
      throw err;
    } finally {
      pendingGlb.delete(tag);
    }
  })();

  pendingGlb.set(tag, job);
  return job;
}

function clampInt(n: number, lo: number, hi: number, fallback: number): number {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, v));
}

function normalizeRenderOptions(filePath: string, opts: RenderOptions = {}): NormalizedRenderOptions {
  const ext = path.extname(filePath).toLowerCase();
  const isBlend = ext === '.blend';
  const rawStyle = String(opts.style || '').trim().toLowerCase();
  const style = BLENDER_STYLES.has(rawStyle) && (rawStyle !== 'scene' || isBlend)
    ? rawStyle
    : (isBlend ? 'scene' : 'daylight_editorial');
  const quality: 'editorial' | 'draft' = opts.quality === 'editorial' || opts.quality === 'final' ? 'editorial' : 'draft';
  const maxDim = quality === 'editorial' ? 1200 : 768;
  const aspect = Number(opts.aspect) > 0.25 && Number(opts.aspect) < 4 ? Number(opts.aspect) : (4 / 3);
  let width: number;
  let height: number;
  if (aspect >= 1) {
    width = maxDim;
    height = clampInt(maxDim / aspect, 280, maxDim, Math.round(maxDim * 0.75));
  } else {
    height = maxDim;
    width = clampInt(maxDim * aspect, 280, maxDim, Math.round(maxDim * 0.75));
  }
  const samples = quality === 'editorial' ? 64 : 24;
  const cam: CameraOptions = opts.camera && typeof opts.camera === 'object' ? opts.camera : {};
  const azimuthDeg = Number.isFinite(Number(cam.azimuthDeg)) ? Math.round(Number(cam.azimuthDeg) * 10) / 10 : 34;
  const elevationDeg = Number.isFinite(Number(cam.elevationDeg))
    ? Math.max(-80, Math.min(85, Math.round(Number(cam.elevationDeg) * 10) / 10))
    : 24;
  const zoom = Number.isFinite(Number(cam.zoom)) ? Math.max(0.35, Math.min(4.0, Number(cam.zoom))) : 1.0;
  const margin = Math.max(0.45, Math.min(2.6, Math.round((1.18 / zoom) * 100) / 100));
  const lens = Number.isFinite(Number(cam.lens)) ? Math.max(24, Math.min(200, Number(cam.lens))) : 110;
  const vec3 = (arr: unknown): number[] | null => (Array.isArray(arr) && arr.length === 3 && arr.every((v) => Number.isFinite(Number(v)))
    ? arr.map((v) => Math.round(Number(v) * 10000) / 10000)
    : null);
  const relEye = vec3(cam.relEye);
  const relTarget = vec3(cam.relTarget);
  const up = vec3(cam.up);
  const fovDeg = Number.isFinite(Number(cam.fovDeg))
    ? Math.max(5, Math.min(120, Math.round(Number(cam.fovDeg) * 100) / 100))
    : null;
  const projection: 'isometric' | 'perspective' = cam.projection === 'isometric' ? 'isometric' : 'perspective';
  const orthoScale = Number.isFinite(Number(cam.orthoScale)) && Number(cam.orthoScale) > 0
    ? Math.max(0.05, Math.min(100, Math.round(Number(cam.orthoScale) * 10000) / 10000))
    : null;
  const viewportCam: ViewportCamera | null = relEye && relTarget && fovDeg
    ? { relEye, relTarget, up: up || [0, 0, 1], fovDeg, projection, ...(orthoScale ? { orthoScale } : {}) }
    : null;
  return { ext, isBlend, style, quality, width, height, samples, azimuthDeg, elevationDeg, zoom, margin, lens, viewportCam };
}

function buildRenderScript(): string {
  return `
import json, math, os, sys, time
from pathlib import Path
import bpy
from mathutils import Matrix, Vector

argv = sys.argv
cfg_json = argv[argv.index("--") + 1]
cfg = json.loads(cfg_json)
sys.dont_write_bytecode = True
sys.path.insert(0, cfg["kit_dir"])
import blender_kit as bk

t0 = time.perf_counter()
file_path = Path(cfg["file"])
out_png = Path(cfg["out"])
style = cfg["style"]
width, height = int(cfg["width"]), int(cfg["height"])
samples = int(cfg["samples"])

if cfg["is_blend"] and style == "scene":
    # Preserve the .blend scene's own materials, lights, world, and active camera.
    scene = bpy.context.scene
    meshes = [o for o in scene.objects if o.type == "MESH" and not o.hide_render]
    if not scene.camera and meshes:
        bounds = bk.world_bounds(meshes)
        bk.setup_camera_framing(bounds, lens=cfg["lens"], azimuth_deg=cfg["azimuthDeg"], elevation_deg=cfg["elevationDeg"], margin=cfg["margin"])
    look = scene.view_settings.look if hasattr(scene.view_settings, "look") else "Medium High Contrast"
    exp = float(scene.view_settings.exposure) if hasattr(scene.view_settings, "exposure") else 0.0
    info = bk.configure_render(engine="CYCLES", samples=samples, res=(width, height), gpu=True, denoise=True, color_look=look, exposure=exp)
else:
    bk.reset_scene()
    if cfg["is_blend"]:
        # Append only mesh objects from the .blend file so our editorial studio lights & camera take over cleanly.
        before = set(bpy.data.objects)
        with bpy.data.libraries.load(str(file_path), link=False) as (src, dst):
            dst.objects = list(src.objects)
        imported = [o for o in dst.objects if o is not None]
        meshes = []
        for o in imported:
            low = o.name.lower()
            is_studio_helper = low in ("studio_floor", "studio_cyclorama") or low.startswith("negfill") or (hasattr(o, "visible_camera") and not o.visible_camera) \\
                or getattr(o, "is_shadow_catcher", False) \\
                or not (getattr(o, "visible_shadow", True) or getattr(o, "visible_diffuse", True) or getattr(o, "visible_glossy", True))
            if o.type == "MESH" and not o.hide_render and not o.hide_viewport and not is_studio_helper:
                if o.name not in bpy.context.scene.collection.objects:
                    bpy.context.scene.collection.objects.link(o)
                meshes.append(o)
            elif o not in before:
                bpy.data.objects.remove(o, do_unlink=True)
        bpy.context.view_layer.update()
        root = bpy.data.objects.new("ImportedBlend", None)
        bpy.context.scene.collection.objects.link(root)
        mesh_set = set(meshes)
        for m in meshes:
            if m.parent not in mesh_set:
                mw = m.matrix_world.copy()
                m.parent = root
                m.matrix_world = mw
        bpy.context.view_layer.update()
        if meshes:
            b = bk.world_bounds(meshes)
            if max(b["size"].x, b["size"].y, b["size"].z) > 10.0:
                root.scale = (0.001, 0.001, 0.001)
                bpy.context.view_layer.update()
            bk.ground_objects(root, meshes, z=0.0, center_xy=True)
        bounds = bk.world_bounds(meshes)
    else:
        asset = bk.import_asset(file_path, ground=True, center_xy=True)
        meshes = asset["meshes"]
        root = asset["root"]
        bounds = asset["bounds"]
        # Raw CAD meshes (STL/OBJ/PLY) exported in mm often import 1000x too large; normalize to metres for physical studio lights.
        if meshes and max(bounds["size"].x, bounds["size"].y, bounds["size"].z) > 10.0:
            root.scale = (0.001, 0.001, 0.001)
            bpy.context.view_layer.update()
            bounds = bk.ground_objects(root, meshes, z=0.0, center_xy=True)
        # Assign calibrated industrial prototype material only to meshes with no material assigned.
        default_mat = None
        for m in meshes:
            if not m.data.materials:
                if default_mat is None:
                    preset = "gunmetal_anodized" if style == "obsidian_macro" else "raw_aluminum"
                    default_mat = bk.make_material("Clanker_Studio_Default", preset=preset, micro_bump=0.025)
                bk.assign_material(m, default_mat)
                bk.set_smooth(m, True)
                if not any(mod.type == "EDGE_SPLIT" for mod in m.modifiers):
                    es = m.modifiers.new("SmoothAngle", "EDGE_SPLIT")
                    es.use_edge_angle = True
                    es.split_angle = math.radians(34.0)

    studio = bk.setup_editorial_studio(
        bounds,
        style=style,
        azimuth_deg=cfg["azimuthDeg"],
        elevation_deg=cfg["elevationDeg"],
        lens=cfg["lens"],
        margin=cfg["margin"],
        fstop=None,
        res=(width, height),
        samples=samples,
    )
    vcam = cfg.get("viewportCam")
    cam_obj = studio.get("camera")
    if vcam and cam_obj and meshes:
        bc = bounds["center"]
        r_norm = max(1e-6, bounds["size"].length * 0.5)
        eye = bc + Vector(vcam["relEye"]) * r_norm
        target = bc + Vector(vcam["relTarget"]) * r_norm
        z_axis = eye - target
        if z_axis.length > 1e-6:
            z_axis.normalize()
            up_vec = Vector(vcam.get("up") or (0.0, 0.0, 1.0))
            if up_vec.length < 1e-6:
                up_vec = Vector((0.0, 0.0, 1.0))
            else:
                up_vec.normalize()
            x_axis = up_vec.cross(z_axis)
            if x_axis.length < 1e-6:
                x_axis = Vector((1.0, 0.0, 0.0))
            else:
                x_axis.normalize()
            y_axis = z_axis.cross(x_axis).normalized()
            cam_obj.matrix_world = Matrix((
                (x_axis.x, y_axis.x, z_axis.x, eye.x),
                (x_axis.y, y_axis.y, z_axis.y, eye.y),
                (x_axis.z, y_axis.z, z_axis.z, eye.z),
                (0.0, 0.0, 0.0, 1.0),
            ))
            if vcam.get("projection") == "isometric" and float(vcam.get("orthoScale") or 0) > 0:
                cam_obj.data.type = "ORTHO"
                cam_obj.data.ortho_scale = float(vcam["orthoScale"]) * r_norm
            else:
                cam_obj.data.type = "PERSP"
                cam_obj.data.sensor_fit = "VERTICAL"
                cam_obj.data.sensor_height = 24.0
                cam_obj.data.angle_y = math.radians(float(vcam["fovDeg"]))
            cam_obj.data.clip_start = max(1e-4, r_norm * 0.005)
            cam_obj.data.clip_end = max(100.0, (eye - target).length + r_norm * 40.0)
            cam_obj.data.dof.use_dof = False
    info = studio["render"]

out_png.parent.mkdir(parents=True, exist_ok=True)
bpy.context.scene.render.filepath = str(out_png)
bpy.ops.render.render(write_still=True)
elapsed_ms = int((time.perf_counter() - t0) * 1000)
print("CLANKER_BLENDER_META:" + json.dumps({
    "width": width,
    "height": height,
    "samples": samples,
    "style": style,
    "engine": info.get("engine", "CYCLES"),
    "device": info.get("device", "CPU"),
    "blender": info.get("blender", bpy.app.version_string),
    "elapsedMs": elapsed_ms,
}))
`;
}

/** Renders a photorealistic Cycles studio preview of a 3D file (`.blend`, `.glb`, `.stl`, `.obj`, `.ply`, `.fbx`, `.usd`). */
async function renderBlenderPreview(filePath: string, opts: RenderOptions = {}): Promise<RenderBlenderPreviewResult> {
  const resolved = path.resolve(filePath);
  const ext = path.extname(resolved).toLowerCase();
  if (!BLENDER_RENDER_EXTS.has(ext)) {
    throw new Error(`Blender rendering supports ${[...BLENDER_RENDER_EXTS].join(', ')} files (got ${ext || 'unknown'}). Export STEP/3MF to GLB or STL first.`);
  }
  const stat = await fsp.stat(resolved);
  if (!stat.isFile()) throw new Error('3D model file not found.');

  const norm = normalizeRenderOptions(resolved, opts);
  const key = crypto.createHash('sha1').update(JSON.stringify([
    'render-v3', resolved, stat.size, stat.mtimeMs,
    norm.style, norm.quality, norm.width, norm.height,
    norm.style === 'scene' ? 'scene-cam' : [norm.azimuthDeg, norm.elevationDeg, norm.margin, norm.lens, norm.viewportCam],
  ])).digest('hex').slice(0, 18);

  const outPng = path.join(cacheRoot(), `${key}.png`);
  const outMeta = path.join(cacheRoot(), `${key}.json`);
  try {
    const [pngStat, metaText] = await Promise.all([fsp.stat(outPng), fsp.readFile(outMeta, 'utf8')]);
    if (pngStat.size > 128) {
      const bytes = await fsp.readFile(outPng);
      return {
        pngPath: outPng,
        uri: `data:image/png;base64,${bytes.toString('base64')}`,
        meta: { ...(JSON.parse(metaText) as RenderMeta), cached: true },
      };
    }
  } catch { /* cache miss */ }

  const existingRender = !opts.signal ? pendingRender.get(key) : undefined;
  if (existingRender) return existingRender;

  const tmpPng = `${outPng}.${process.pid}.${Date.now()}.tmp.png`;
  const scriptPath = await ensureDriverScript('render_preview_driver', buildRenderScript());

  const cfg = {
    file: resolved,
    out: tmpPng,
    kit_dir: blenderKitScriptsDir(),
    is_blend: norm.isBlend,
    style: norm.style,
    width: norm.width,
    height: norm.height,
    samples: norm.samples,
    azimuthDeg: norm.azimuthDeg,
    elevationDeg: norm.elevationDeg,
    margin: norm.margin,
    lens: norm.lens,
    viewportCam: norm.viewportCam,
  };

  const args = norm.isBlend && norm.style === 'scene'
    ? ['--background', '--disable-autoexec', resolved, '--python', scriptPath, '--', JSON.stringify(cfg)]
    : ['--background', '--disable-autoexec', '--python', scriptPath, '--', JSON.stringify(cfg)];

  const job: Promise<RenderBlenderPreviewResult> = (async () => {
    try {
      const { stdout } = await runBlender(args, { timeoutMs: norm.quality === 'editorial' ? 180000 : 90000, signal: opts.signal || null });
      const pngStat = await fsp.stat(tmpPng).catch(() => null);
      if (!pngStat?.size || pngStat.size < 128) throw new Error('Blender finished without writing a preview image.');
      await fsp.rename(tmpPng, outPng);
      const match = /CLANKER_BLENDER_META:(\{[^\n]+\})/.exec(stdout);
      const meta: RenderMeta = match ? (JSON.parse(match[1]) as RenderMeta) : {
        width: norm.width, height: norm.height, samples: norm.samples, style: norm.style, engine: 'CYCLES',
      };
      await fsp.writeFile(outMeta, JSON.stringify(meta), 'utf8').catch(() => {});
      const bytes = await fsp.readFile(outPng);
      return {
        pngPath: outPng,
        uri: `data:image/png;base64,${bytes.toString('base64')}`,
        meta: { ...meta, cached: false },
      };
    } catch (err) {
      await fsp.rm(tmpPng, { force: true }).catch(() => {});
      throw err;
    } finally {
      pendingRender.delete(key);
    }
  })();

  pendingRender.set(key, job);
  return job;
}

module.exports = {
  BLENDER_RENDER_EXTS,
  BLENDER_STYLES,
  candidateBlenderBinaries,
  normalizeRenderOptions,
  blendToGlb,
  renderBlenderPreview,
};
