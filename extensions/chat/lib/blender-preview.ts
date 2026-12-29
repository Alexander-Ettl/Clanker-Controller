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

/** Formats Blender opens for the viewer. `.blend` loads directly, the rest are imported into an empty scene. */
const BLENDER_CONVERT_EXTS = new Set<string>(['.blend', '.fbx', '.usd', '.usda', '.usdc', '.usdz', '.obj']);

interface PendingRenderEntry {
  promise: Promise<RenderBlenderPreviewResult>;
  controller: AbortController;
  waiters: number;
}
const pendingGlb = new Map<string, Promise<BlendToGlbResult>>();
const pendingRender = new Map<string, PendingRenderEntry>();

function isEnoent(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT');
}

let cachedCacheRoot: string | null = null;
function cacheRoot(): string {
  if (cachedCacheRoot) return cachedCacheRoot;
  const uid = typeof process.getuid === 'function' ? `-${process.getuid()}` : '';
  const dir = path.join(os.tmpdir(), `clanker-blender-preview${uid}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  cachedCacheRoot = dir;
  return dir;
}

async function ensureDriverScript(prefix: string, content: string): Promise<string> {
  const hash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 12);
  const scriptPath = path.join(cacheRoot(), `${prefix}_${hash}.py`);
  try {
    const stat = await fsp.stat(scriptPath);
    if (stat.isFile() && stat.size === Buffer.byteLength(content, 'utf8')) return scriptPath;
  } catch {   }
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
      } catch {   }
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
        reject(new Error('Blender is not installed on this machine. Install Blender 4.2+ or set BLENDER_BIN to preview Blender, FBX and USD files.'));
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
          const plain = /^CLANKER: (.+)$/m.exec(stderr);
          if (plain) { fail(new Error(plain[1])); return; }
          const detail = (stderr || stdout).trim().split('\n').slice(-4).join(' ').slice(0, 260);
          fail(new Error(`Blender exited with code ${code}${detail ? `: ${detail}` : ''}`));
        }
      });
    };
    tryNext();
  });
}

const GLB_CACHE_KEEP = 24;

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
  } catch {   }
}

async function blendToGlb(blendPath: string, { limit = 64 * 1048576, signal = null }: BlendToGlbOptions = {}): Promise<BlendToGlbResult> {
  const resolved = path.resolve(blendPath);
  const ext = path.extname(resolved).toLowerCase();
  if (!BLENDER_CONVERT_EXTS.has(ext)) throw new Error(`Blender cannot convert ${ext || 'this file'} for the 3D preview.`);
  const stat = await fsp.stat(resolved);
  if (!stat.isFile()) throw new Error('3D file not found.');
  if (stat.size > limit) throw new Error(`${path.basename(resolved)} exceeds the preview size limit.`);

  const tag = crypto.createHash('sha1').update(`glb-v6:${resolved}:${stat.ino || 0}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs || 0}`).digest('hex').slice(0, 16);
  const outPath = path.join(cacheRoot(), `${tag}.glb`);
  try {
    const cached = await fsp.stat(outPath);
    if (cached.size > 64) return { path: outPath, size: cached.size, cached: true };
  } catch {   }

  const existing = pendingGlb.get(tag);
  if (existing) return existing;
  const tmpOut = `${outPath}.${process.pid}.${Date.now()}.tmp.glb`;
  const exportScript = `
import array, itertools, json, math, os, struct, sys, tempfile, time
import bpy
from mathutils import Matrix, Vector

# Self-contained GLB for Clanker's 3D viewer (Blender's own exporter needs numpy, which distro builds lack).
# Keeps split normals, UVs, image textures, authored polygon edges, cameras, object motion and skeletons. All bulk
# data moves through foreach_get and C-level map/slice copies; past RICH_LOOPS corners a mesh is exported lean
# (positions only, normals rebuilt by the viewer) so huge scenes still open quickly.
source, out = sys.argv[-2:]
kind_in = os.path.splitext(source)[1].lower()
if kind_in != ".blend":
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if kind_in == ".fbx":
        bpy.ops.wm.fbx_import(filepath=source)
    elif kind_in == ".obj":
        bpy.ops.wm.obj_import(filepath=source)
    else:
        if not bpy.app.build_options.usd:
            print("CLANKER: This Blender build cannot read USD files. Install Blender from blender.org, or point BLENDER_BIN at it.", file=sys.stderr)
            sys.exit(3)
        bpy.ops.wm.usd_import(filepath=source)
    if bpy.data.actions and not kind_in.startswith(".usd"):
        spans = [a.frame_range for a in bpy.data.actions]
        bpy.context.scene.frame_start = int(min(f[0] for f in spans))
        bpy.context.scene.frame_end = max(bpy.context.scene.frame_start + 1, int(math.ceil(max(f[1] for f in spans))))
        bpy.context.scene.frame_set(bpy.context.scene.frame_start)
RICH_LOOPS = 900000
IMAGE_BYTES = 28 * 1048576
TO_Y_UP = Matrix(((1, 0, 0, 0), (0, 0, 1, 0), (0, -1, 0, 0), (0, 0, 0, 1)))
scene = bpy.context.scene
dg = bpy.context.evaluated_depsgraph_get()
bin_chunks = bytearray()
buffer_views, accessors, meshes_json, nodes_json, materials_json = [], [], [], [], []
images_json, textures_json, cameras_json = [], [], []
mat_index_map, texture_map = {}, {}
rich_left = RICH_LOOPS
wire_left = 1200000
image_left = IMAGE_BYTES

def add_view(raw, target=None):
    pad = (4 - (len(bin_chunks) % 4)) % 4
    if pad:
        bin_chunks.extend(b"\\x00" * pad)
    view = {"buffer": 0, "byteOffset": len(bin_chunks), "byteLength": len(raw)}
    if target:
        view["target"] = target
    buffer_views.append(view)
    bin_chunks.extend(raw)
    return len(buffer_views) - 1

def add_floats(data, kind, bounds=False, target=34962):
    size = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[kind]
    acc = {"bufferView": add_view(data.tobytes(), target), "componentType": 5126, "count": len(data) // size, "type": kind}
    if bounds:
        acc["min"] = [min(data[c::size]) for c in range(size)]
        acc["max"] = [max(data[c::size]) for c in range(size)]
    accessors.append(acc)
    return len(accessors) - 1

def add_joints(data):
    accessors.append({"bufferView": add_view(data.tobytes(), 34962), "componentType": 5123, "count": len(data) // 4, "type": "VEC4"})
    return len(accessors) - 1

def add_indices(idx, vcount):
    if vcount <= 65535:
        idx = array.array("H", idx)
        ctype = 5123
    else:
        ctype = 5125
    accessors.append({"bufferView": add_view(idx.tobytes(), 34963), "componentType": ctype, "count": len(idx), "type": "SCALAR"})
    return len(accessors) - 1

# ---------- materials ----------
CHANNELS = {"Red": 0, "R": 0, "X": 0, "Green": 1, "G": 1, "Y": 1, "Blue": 2, "B": 2, "Z": 2, "Alpha": 3}
MAX_SIDE = 2048 if len(bpy.data.images) <= 10 else 1024

def find_image(socket, channel=0, depth=0):
    """First image texture feeding a socket, looking through colour, mix, separate and reroute nodes."""
    if not socket or not socket.is_linked or depth > 8:
        return None
    link = socket.links[0]
    node = link.from_node
    if node.type == "TEX_IMAGE":
        if not node.image:
            return None
        return node.image, 3 if link.from_socket.name == "Alpha" else channel
    if node.type in ("SEPARATE_COLOR", "SEPRGB", "SEPXYZ"):
        channel = CHANNELS.get(link.from_socket.name, 0)
    for inp in node.inputs:
        found = find_image(inp, channel, depth + 1)
        if found:
            return found
    return None

def image_bytes(img):
    global image_left
    w, h = img.size
    raw = None
    if img.source == "FILE" and max(w, h) <= MAX_SIDE:
        if img.packed_file:
            raw = bytes(img.packed_file.data)
        else:
            src = bpy.path.abspath(img.filepath, library=img.library)
            if os.path.isfile(src) and os.path.getsize(src) < 6 * 1048576:
                with open(src, "rb") as fh:
                    raw = fh.read()
    if raw and not (raw[:8] == b"\\x89PNG\\r\\n\\x1a\\n" or raw[:3] == b"\\xff\\xd8\\xff"):
        raw = None
    if raw is None or len(raw) > 6 * 1048576:
        copy = img.copy()
        try:
            if max(w, h) > MAX_SIDE:
                k = MAX_SIDE / max(w, h)
                copy.scale(max(1, int(w * k)), max(1, int(h * k)))
            keep_alpha = img.depth in (32, 64, 128) and img.alpha_mode != "NONE"
            copy.file_format = "PNG" if keep_alpha else "JPEG"
            fd, tmp = tempfile.mkstemp(suffix=".png" if keep_alpha else ".jpg")
            os.close(fd)
            try:
                copy.filepath_raw = tmp
                copy.save()
                with open(tmp, "rb") as fh:
                    raw = fh.read()
            finally:
                os.unlink(tmp)
        finally:
            bpy.data.images.remove(copy)
    if not raw or len(raw) > image_left:
        return None
    image_left -= len(raw)
    return raw

def texture_index(img):
    if img.name in texture_map:
        return texture_map[img.name]
    index = None
    try:
        raw = image_bytes(img) if img.size[0] and img.size[1] else None
        if raw:
            images_json.append({"name": img.name, "bufferView": add_view(raw), "mimeType": "image/png" if raw[:4] == b"\\x89PNG" else "image/jpeg"})
            textures_json.append({"source": len(images_json) - 1})
            index = len(textures_json) - 1
    except Exception as err:
        print("texture skipped:", img.name, err)
    texture_map[img.name] = index
    return index

def get_mat_index(mat, textured):
    key = (mat.name if mat else "__default__", textured)
    if key in mat_index_map:
        return mat_index_map[key]
    pbr = {"baseColorFactor": [0.72, 0.74, 0.76, 1.0], "metallicFactor": 0.1, "roughnessFactor": 0.45}
    m_def = {"name": key[0], "pbrMetallicRoughness": pbr, "doubleSided": True}
    if mat and mat.node_tree and getattr(mat, "use_nodes", True):
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf:
            def linked(name):
                found = find_image(bsdf.inputs.get(name)) if textured else None
                index = texture_index(found[0]) if found else None
                return (index, found[1]) if index is not None else None
            c = bsdf.inputs["Base Color"].default_value
            alpha = float(bsdf.inputs["Alpha"].default_value) if "Alpha" in bsdf.inputs else 1.0
            pbr["baseColorFactor"] = [float(c[0]), float(c[1]), float(c[2]), alpha]
            pbr["metallicFactor"] = float(bsdf.inputs["Metallic"].default_value)
            pbr["roughnessFactor"] = float(bsdf.inputs["Roughness"].default_value)
            base = linked("Base Color")
            if base:
                pbr["baseColorFactor"] = [1.0, 1.0, 1.0, alpha]
                pbr["baseColorTexture"] = {"index": base[0]}
            split = {}
            for name, slot in (("Roughness", "roughness"), ("Metallic", "metallic")):
                tex = linked(name)
                if tex:
                    split[slot] = {"index": tex[0], "channel": min(2, tex[1])}
                    pbr[slot + "Factor"] = 1.0
            if split:
                m_def["extras"] = {"clankerTextures": split}
            normal = bsdf.inputs.get("Normal")
            if textured and normal and normal.is_linked and normal.links[0].from_node.type == "NORMAL_MAP":
                node = normal.links[0].from_node
                found = find_image(node.inputs["Color"])
                index = texture_index(found[0]) if found else None
                if index is not None:
                    m_def["normalTexture"] = {"index": index, "scale": float(node.inputs["Strength"].default_value)}
            if alpha < 0.999 or (base and bsdf.inputs["Alpha"].is_linked):
                m_def["alphaMode"] = "BLEND" if alpha < 0.999 else "MASK"
            strength = float(bsdf.inputs["Emission Strength"].default_value) if "Emission Strength" in bsdf.inputs else 0.0
            if strength > 0.1:
                ec = bsdf.inputs["Emission Color"].default_value if "Emission Color" in bsdf.inputs else c
                m_def["emissiveFactor"] = [min(1.0, float(ec[k])) for k in range(3)]
                glow = linked("Emission Color")
                if glow:
                    m_def["emissiveFactor"] = [1.0, 1.0, 1.0]
                    m_def["emissiveTexture"] = {"index": glow[0]}
    materials_json.append(m_def)
    mat_index_map[key] = len(materials_json) - 1
    return mat_index_map[key]

# ---------- meshes ----------
def gather(data, idx, size):
    """Per-corner copy of per-vertex data without a Python loop."""
    res = array.array("f", bytes(len(idx) * size * 4))
    for c in range(size):
        res[c::size] = array.array("f", map(data[c::size].__getitem__, idx))
    return res

def corner_normals(me, count):
    res = array.array("f", bytes(count * 12))
    if hasattr(me, "corner_normals"):
        me.corner_normals.foreach_get("vector", res)
    else:
        me.calc_normals_split()
        me.loops.foreach_get("normal", res)
    return res

# ---------- skeletons ----------
# Skinned meshes are exported in rest pose with weights, and the bones as a flat list of joints whose world
# matrices are sampled per clip. Without actions the mesh is simply exported in its current pose.
SKIN_VERTS = 200000
rigs = {}
def rig_for(obj):
    arm = obj.find_armature() if len(bpy.data.actions) else None
    if not arm or arm.name not in scene.objects or len(arm.data.bones) > 512 or len(obj.data.vertices) > SKIN_VERTS:
        return None
    if arm not in rigs:
        rigs[arm] = {"bones": [b.name for b in arm.data.bones], "nodes": [], "skin": None, "pose": arm.data.pose_position}
    return arm

skinned = {o: rig_for(o) for o in scene.objects if o.type == "MESH"}
def bone_worlds(arm):
    base = TO_Y_UP @ arm.matrix_world
    pose = arm.pose.bones
    return [base @ pose[name].matrix for name in rigs[arm]["bones"]]

skins_json = []
def node_trs(m):
    loc, rot, scl = m.decompose()
    return {"translation": list(loc), "rotation": [rot.x, rot.y, rot.z, rot.w], "scale": list(scl)}

for arm, rig in rigs.items():
    rig["rest"] = bone_worlds(arm)
    for name, m in zip(rig["bones"], rig["rest"]):
        rig["nodes"].append(len(nodes_json))
        nodes_json.append({"name": name, **node_trs(m)})
    inverse = array.array("f")
    base = TO_Y_UP @ arm.matrix_world
    for name in rig["bones"]:
        inv = (base @ arm.data.bones[name].matrix_local).inverted_safe()
        inverse.extend(inv[r][c] for c in range(4) for r in range(4))
    accessors.append({"bufferView": add_view(inverse.tobytes()), "componentType": 5126, "count": len(rig["bones"]), "type": "MAT4"})
    skins_json.append({"joints": rig["nodes"], "inverseBindMatrices": len(accessors) - 1})
    rig["skin"] = len(skins_json) - 1
for arm in rigs:
    arm.data.pose_position = "REST"
if rigs:
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()

def skin_weights(obj, me, arm):
    """Four strongest bones per vertex, as flat joint and weight arrays."""
    bone_index = {name: i for i, name in enumerate(rigs[arm]["bones"])}
    groups = {g.index: bone_index[g.name] for g in obj.vertex_groups if g.name in bone_index}
    joints = array.array("H", bytes(len(me.vertices) * 8))
    weights = array.array("f", bytes(len(me.vertices) * 16))
    for v in me.vertices:
        best = sorted(((g.weight, groups[g.group]) for g in v.groups if g.group in groups and g.weight > 0), reverse=True)[:4]
        total = sum(w for w, _ in best)
        for k, (w, j) in enumerate(best):
            joints[v.index * 4 + k] = j
            weights[v.index * 4 + k] = w / total
    return joints, weights

exported = []
scene_focus_raw = scene.get("clanker_focus")
if isinstance(scene_focus_raw, str):
    scene_focus_names = {s.strip().lower() for s in scene_focus_raw.split(",") if s.strip()}
elif scene_focus_raw is not None:
    try:
        scene_focus_names = {str(s).strip().lower() for s in scene_focus_raw if str(s).strip()}
    except TypeError:
        scene_focus_names = set()
else:
    scene_focus_names = set()

def is_explicit_focus(obj):
    if bool(obj.get("clanker_focus", False)):
        return True
    if not scene_focus_names:
        return False
    if obj.name.lower() in scene_focus_names:
        return True
    for col in getattr(obj, "users_collection", ()):
        if col.name.lower() in scene_focus_names:
            return True
    return False

for obj in scene.objects:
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
        nl = len(me.loops)
        rich = nl <= rich_left
        if rich:
            rich_left -= nl
        tri = array.array("i", bytes(nt * 12))
        me.loop_triangles.foreach_get("loops" if rich else "vertices", tri)
        mats = array.array("i", bytes(nt * 4))
        me.loop_triangles.foreach_get("material_index", mats)
        xf = TO_Y_UP @ eval_obj.matrix_world
        mirrored = xf.determinant() < 0
        me.transform(xf)
        co = array.array("f", bytes(nv * 12))
        me.vertices.foreach_get("co", co)
        if mirrored:
            # Mirrored objects: keep counter-clockwise winding so face normals still point outward.
            tri[1::3], tri[2::3] = tri[2::3], tri[1::3]
        attributes = {}
        count = nv
        uv_layer = None
        if rich:
            corners = array.array("i", bytes(nl * 4))
            me.loops.foreach_get("vertex_index", corners)
            attributes["POSITION"] = add_floats(gather(co, corners, 3), "VEC3", bounds=True)
            normals = corner_normals(me, nl)
            if mirrored:
                normals = array.array("f", map(float.__neg__, normals))
            attributes["NORMAL"] = add_floats(normals, "VEC3")
            uv_layer = next((l for l in me.uv_layers if l.active_render), None) or me.uv_layers.active
            if uv_layer:
                uv = array.array("f", bytes(nl * 8))
                uv_layer.data.foreach_get("uv", uv)
                uv[1::2] = array.array("f", map((1.0).__sub__, uv[1::2]))
                attributes["TEXCOORD_0"] = add_floats(uv, "VEC2")
            count = nl
            if skinned.get(obj):
                joints, weights = skin_weights(obj, me, skinned[obj])
                spread = array.array("H", bytes(nl * 8))
                for c in range(4):
                    spread[c::4] = array.array("H", map(joints[c::4].__getitem__, corners))
                attributes["JOINTS_0"] = add_joints(spread)
                attributes["WEIGHTS_0"] = add_floats(gather(weights, corners, 4), "VEC4")
        else:
            attributes["POSITION"] = add_floats(co, "VEC3", bounds=True)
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
            primitives.append({"attributes": attributes, "indices": add_indices(idx, count), "material": get_mat_index(mat, bool(uv_layer))})
        # Quads and n-gons: keep the modelled edges so the wire view shows topology, not triangulation.
        ne = len(me.edges)
        if rich and len(me.polygons) < nt and ne <= wire_left:
            wire_left -= ne
            edges = array.array("i", bytes(ne * 8))
            me.edges.foreach_get("vertices", edges)
            primitives.append({"mode": 1, "attributes": {"POSITION": add_floats(co, "VEC3", bounds=True)}, "indices": add_indices(edges, nv), "extras": {"clankerWire": True}})
        meshes_json.append({"name": obj.name, "primitives": primitives})
        node = {"name": obj.name, "mesh": len(meshes_json) - 1}
        # Geometry is baked in world space; engine scenes need the matrix it was baked with.
        node_extras = {"clankerWorld": [float(xf[r][c]) for c in range(4) for r in range(4)], "clankerChild": bool(obj.parent)}
        if is_explicit_focus(obj):
            node_extras["clankerFocus"] = True
        node["extras"] = node_extras
        nodes_json.append(node)
        if "JOINTS_0" in attributes:
            node["skin"] = rigs[skinned[obj]]["skin"]
        else:
            exported.append((obj, len(nodes_json) - 1, xf.copy()))
    finally:
        eval_obj.to_mesh_clear()

# ---------- cameras ----------
def flat(m):
    return [float(m[r][c]) for c in range(4) for r in range(4)]

for arm, rig in rigs.items():
    arm.data.pose_position = rig["pose"]
if rigs:
    bpy.context.view_layer.update()

if meshes_json:
    cams = sorted((o for o in scene.objects if o.type == "CAMERA"), key=lambda o: o != scene.camera)
    res_x = scene.render.resolution_x * scene.render.pixel_aspect_x
    res_y = scene.render.resolution_y * scene.render.pixel_aspect_y
    for obj in cams[:12]:
        cam = obj.data
        # Blender's angle and ortho scale describe the longer render side; glTF wants the vertical one.
        fit = cam.sensor_fit if cam.sensor_fit != "AUTO" else ("HORIZONTAL" if res_x >= res_y else "VERTICAL")
        ratio = res_y / res_x if fit == "HORIZONTAL" else 1.0
        if cam.type == "ORTHO":
            half = cam.ortho_scale * 0.5 * ratio
            cameras_json.append({"type": "orthographic", "orthographic": {"xmag": half * res_x / res_y, "ymag": half, "znear": cam.clip_start, "zfar": cam.clip_end}})
        else:
            angle = cam.angle_y if cam.sensor_fit == "VERTICAL" else cam.angle
            cameras_json.append({"type": "perspective", "perspective": {"yfov": 2 * math.atan(math.tan(angle / 2) * ratio), "znear": cam.clip_start, "zfar": cam.clip_end}})
        cam_extras = {"clankerActive": bool(obj == scene.camera)}
        track_target = None
        for con in getattr(obj, "constraints", ()):
            if con.type in ("TRACK_TO", "DAMPED_TRACK", "LOCKED_TRACK") and not getattr(con, "mute", False) and getattr(con, "target", None) is not None:
                track_target = con.target
                break
        dof = getattr(cam, "dof", None)
        dof_target = getattr(dof, "focus_object", None) if (dof and getattr(dof, "use_dof", False)) else None
        focus_obj = track_target or dof_target
        if focus_obj is not None:
            tgt_yup = TO_Y_UP @ focus_obj.matrix_world.translation
            cam_extras["clankerTarget"] = [float(tgt_yup.x), float(tgt_yup.y), float(tgt_yup.z)]
            if focus_obj.type == "MESH":
                cam_extras["clankerTargetName"] = focus_obj.name
        dof_dist = float(getattr(dof, "focus_distance", 0.0) or 0.0) if dof else 0.0
        if dof_dist > 0.0 and (getattr(dof, "use_dof", False) or abs(dof_dist - 10.0) > 1e-3):
            cam_extras["clankerFocusDistance"] = dof_dist
        loc = obj.matrix_world.translation
        rot = obj.matrix_world.to_euler("XYZ")
        if focus_obj is None and not getattr(obj, "constraints", ()) and (loc - Vector((7.358891, -6.925791, 4.958309))).length < 0.05 and abs(math.degrees(rot.x) - 63.559) < 0.5 and abs(math.degrees(rot.z) - 46.692) < 0.5:
            cam_extras["clankerDefaultCamera"] = True
        nodes_json.append({"name": obj.name, "camera": len(cameras_json) - 1, "matrix": flat(TO_Y_UP @ obj.matrix_world.normalized()), "extras": cam_extras})

# ---------- motion ----------
# One clip for the scene as saved, plus one per extra action of a single skeleton (idle, walk, run ...).
animations_json = []
deadline = time.monotonic() + 14

def pose_clips():
    clips = [("Scene", None, scene.frame_start, scene.frame_end)]
    if len(rigs) != 1:
        return clips
    arm = next(iter(rigs))
    data = arm.animation_data
    current = data.action if data else None
    actions = [a for a in bpy.data.actions if a.frame_range[1] > a.frame_range[0] and poses_bones(a)]
    if current in actions:
        clips = [(current.name, None, *current.frame_range)] if kind_in != ".blend" else [(current.name, None, scene.frame_start, scene.frame_end)]
    if len(actions) > 1:
        clips += [(a.name, a, *a.frame_range) for a in actions if a != current][:15]
    return clips

def poses_bones(action):
    curves = getattr(action, "fcurves", None)
    if curves is None:
        curves = [c for layer in action.layers for strip in layer.strips for bag in strip.channelbags for c in bag.fcurves]
    return any(c.data_path.startswith("pose.bones") for c in itertools.islice(curves, 40))

def play(action):
    arm = next(iter(rigs))
    data = arm.animation_data or arm.animation_data_create()
    data.action = action
    slots = getattr(action, "slots", None)
    if slots and data.action_slot is None:
        data.action_slot = next((s for s in slots if s.target_id_type in ("OBJECT", "UNSPECIFIED")), slots[0])

def bake_clip(name, action, first, last):
    if action:
        play(action)
    fps = scene.render.fps / scene.render.fps_base
    steps = max(1, min(48 if exported else 120, int(math.ceil(last - first))))
    tracks = [(node, Matrix.Identity(4), []) for _, node, _ in exported] if len(exported) <= 400 else []
    movers = [(t, obj, rest.inverted()) for t, (obj, _, rest) in zip(tracks, exported)]
    bones = {arm: [(node, rest, []) for node, rest in zip(rig["nodes"], rig["rest"])] for arm, rig in rigs.items()}
    times = array.array("f")
    for i in range(steps + 1):
        if time.monotonic() > deadline:
            break
        frame = first + (last - first) * i / steps
        scene.frame_set(int(math.floor(frame)), subframe=frame - math.floor(frame))
        times.append((frame - first) / fps)
        for (_, _, mats), obj, rest_inv in movers:
            try:
                mats.append((TO_Y_UP @ obj.matrix_world) @ rest_inv)
            except ValueError:
                mats.append(Matrix.Identity(4))
        for arm, joints in bones.items():
            for (_, _, mats), m in zip(joints, bone_worlds(arm)):
                mats.append(m)
    if len(times) < 2:
        return
    samplers, channels = [], []
    t_acc = None
    for node, rest, mats in tracks + [j for joints in bones.values() for j in joints]:
        if all(abs(m[r][c] - rest[r][c]) < 1e-5 for m in mats for r in range(3) for c in range(4)):
            continue
        if t_acc is None:
            t_acc = add_floats(times, "SCALAR", bounds=True, target=None)
        move, turn, size = array.array("f"), array.array("f"), array.array("f")
        prev = None
        for m in mats:
            loc, rot, scl = m.decompose()
            if prev and prev.dot(rot) < 0:
                rot.negate()
            prev = rot
            move.extend(loc)
            turn.extend((rot.x, rot.y, rot.z, rot.w))
            size.extend(scl)
        for path, data, kind in (("translation", move, "VEC3"), ("rotation", turn, "VEC4"), ("scale", size, "VEC3")):
            samplers.append({"input": t_acc, "output": add_floats(data, kind, target=None)})
            channels.append({"sampler": len(samplers) - 1, "target": {"node": node, "path": path}})
    if channels:
        animations_json.append({"name": name.split("|")[-1] or name, "samplers": samplers, "channels": channels})

if meshes_json and len(bpy.data.actions):
    for clip in pose_clips():
        bake_clip(*clip)

if not meshes_json:
    print("CLANKER: " + os.path.basename(source) + " contains no visible 3D meshes.", file=sys.stderr)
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
for key, value in (("images", images_json), ("textures", textures_json), ("cameras", cameras_json), ("skins", skins_json), ("animations", animations_json)):
    if value:
        gltf[key] = value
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
      // Command-line files other than .blend would need Blender's import handlers; the driver imports them itself.
      await runBlender(['--background', '--factory-startup', '-noaudio', '--disable-autoexec', ...(ext === '.blend' ? [resolved] : []), '--python-exit-code', '4', '--python', scriptPath, '--', resolved, tmpOut], { timeoutMs: 60000, signal });
      const outStat = await fsp.stat(tmpOut).catch(() => null);
      if (!outStat?.size || outStat.size < 64) throw new Error(`${path.basename(resolved)} contains no visible 3D meshes.`);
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
  } catch {   }

  const attachWaiter = (entry: PendingRenderEntry): Promise<RenderBlenderPreviewResult> => {
    entry.waiters += 1;
    const sig = opts.signal;
    if (!sig) return entry.promise;
    if (sig.aborted) {
      entry.waiters -= 1;
      if (entry.waiters <= 0) entry.controller.abort();
      return Promise.reject(Object.assign(new Error('Blender render cancelled.'), { name: 'AbortError' }));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        entry.waiters -= 1;
        if (entry.waiters <= 0) entry.controller.abort();
        reject(Object.assign(new Error('Blender render cancelled.'), { name: 'AbortError' }));
      };
      sig.addEventListener('abort', onAbort, { once: true });
      entry.promise.then(
        (res) => { if (!settled) { settled = true; sig.removeEventListener('abort', onAbort); resolve(res); } },
        (err) => { if (!settled) { settled = true; sig.removeEventListener('abort', onAbort); reject(err); } },
      );
    });
  };

  const existingRender = pendingRender.get(key);
  if (existingRender) return attachWaiter(existingRender);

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

  const controller = new AbortController();
  const job: Promise<RenderBlenderPreviewResult> = (async () => {
    try {
      const { stdout } = await runBlender(args, { timeoutMs: norm.quality === 'editorial' ? 180000 : 90000, signal: controller.signal });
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

  const entry: PendingRenderEntry = { promise: job, controller, waiters: 0 };
  pendingRender.set(key, entry);
  return attachWaiter(entry);
}

module.exports = {
  BLENDER_CONVERT_EXTS,
  BLENDER_RENDER_EXTS,
  BLENDER_STYLES,
  candidateBlenderBinaries,
  normalizeRenderOptions,
  blendToGlb,
  cacheRoot,
  pruneGlbCache,
  renderBlenderPreview,
};
