#!/usr/bin/env python3
"""Reusable, version-safe Blender 4.x / 5.x scene, material, studio, and QA kit.

Import from any headless Blender script (`blender -b --python scene.py`) or live
`blender-mcp` session:

    import sys
    sys.path.insert(0, "<skill-dir>/scripts")
    import blender_kit as bk

Pure-Python math helpers work outside Blender for unit tests; `bpy` functions
activate inside Blender.
"""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
from typing import Iterable, Sequence

try:
    import bpy
    import bmesh
    from mathutils import Euler, Matrix, Vector
    HAS_BPY = True
except ImportError:
    bpy = None  # type: ignore
    bmesh = None  # type: ignore
    Euler = Matrix = Vector = None  # type: ignore
    HAS_BPY = False


# ---------------------------------------------------------------------------
# Pure unit & framing math (also unit-tested outside Blender)
# ---------------------------------------------------------------------------

def mm(value: float) -> float:
    """Convert millimetres to Blender metres."""
    return float(value) / 1000.0


def cm(value: float) -> float:
    """Convert centimetres to Blender metres."""
    return float(value) / 100.0


def compute_camera_distance(
    size_xyz: tuple[float, float, float],
    lens_mm: float = 85.0,
    sensor_width_mm: float = 36.0,
    res_x: int = 1920,
    res_y: int = 1080,
    margin: float = 1.2,
) -> float:
    """Compute camera distance so a bounding box fits cleanly inside the shorter frame edge."""
    radius = math.sqrt(size_xyz[0] ** 2 + size_xyz[1] ** 2 + size_xyz[2] ** 2) / 2.0
    radius = max(radius, 1e-4)
    aspect = max(res_x, 1) / max(res_y, 1)
    # Horizontal FOV from 36mm sensor; vertical FOV derived from aspect
    hfov = 2.0 * math.atan((sensor_width_mm / 2.0) / max(lens_mm, 1.0))
    vfov = 2.0 * math.atan(math.tan(hfov / 2.0) / aspect)
    min_fov = min(hfov, vfov)
    return (radius / math.sin(min_fov / 2.0)) * margin


def spherical_offset(distance: float, azimuth_deg: float, elevation_deg: float) -> tuple[float, float, float]:
    """Return (x, y, z) offset in Blender Z-up coordinates. Azimuth 0 = front (-Y)."""
    az = math.radians(azimuth_deg)
    el = math.radians(elevation_deg)
    horiz = distance * math.cos(el)
    x = horiz * math.sin(az)
    y = -horiz * math.cos(az)
    z = distance * math.sin(el)
    return (x, y, z)


def resolve_look_name(available: Sequence[str], preferred: str = "Medium High Contrast") -> str:
    """Match an AgX/Filmic look name safely across Blender 4.x ('AgX - ...') and 5.x ('...')."""
    if not available:
        return "None"
    avail_list = list(available)
    candidates = [
        preferred,
        f"AgX - {preferred}",
        preferred.replace("AgX - ", ""),
        "Medium High Contrast",
        "AgX - Medium High Contrast",
        "High Contrast",
        "AgX - Punchy",
        "Base Contrast",
        "None",
    ]
    for cand in candidates:
        if cand in avail_list:
            return cand
    return avail_list[0]


def aabb_overlap_mm(box_a: tuple[tuple[float, float, float], tuple[float, float, float]],
                    box_b: tuple[tuple[float, float, float], tuple[float, float, float]]) -> tuple[float, float, float] | None:
    """Return penetration (dx, dy, dz) in mm if two AABBs strictly overlap on all 3 axes, else None."""
    overlaps = []
    for i in range(3):
        ov = min(box_a[1][i], box_b[1][i]) - max(box_a[0][i], box_b[0][i])
        if ov <= 1e-5:
            return None
        overlaps.append(round(ov * 1000.0, 2))
    return (overlaps[0], overlaps[1], overlaps[2])


# ---------------------------------------------------------------------------
# Blender scene & render setup
# ---------------------------------------------------------------------------

def _require_bpy() -> None:
    if not HAS_BPY:
        raise RuntimeError("This function must be run inside Blender (bpy not available).")


def reset_scene(scale_length: float = 1.0) -> "bpy.types.Scene":
    """Start from a clean factory-empty scene with metric units (1 BU = 1 m)."""
    _require_bpy()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = scale_length
    scene.unit_settings.length_unit = "MILLIMETERS"
    if not scene.world:
        scene.world = bpy.data.worlds.new("World")
    return scene


def _resolve_engine(scene, engine: str) -> str:
    req = engine.upper().strip()
    if req == "EEVEE":
        for cand in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
            try:
                scene.render.engine = cand
                return cand
            except TypeError:
                continue
    if req == "WORKBENCH":
        scene.render.engine = "BLENDER_WORKBENCH"
        return "BLENDER_WORKBENCH"
    scene.render.engine = req
    return scene.render.engine


def configure_cycles_device(scene, prefer_gpu: bool = True) -> str:
    """Enable GPU compute if a real GPU exists; cleanly fall back to CPU."""
    _require_bpy()
    if not prefer_gpu:
        scene.cycles.device = "CPU"
        return "CPU"
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for dev_type in ("OPTIX", "CUDA", "HIP", "METAL", "ONEAPI"):
            try:
                prefs.compute_device_type = dev_type
                prefs.get_devices()
                gpu_devs = [d for d in prefs.devices if d.type != "CPU"]
                if gpu_devs:
                    for d in prefs.devices:
                        d.use = d.type != "CPU"
                    scene.cycles.device = "GPU"
                    return dev_type
            except Exception:
                continue
    except Exception:
        pass
    scene.cycles.device = "CPU"
    return "CPU"


def configure_render(
    engine: str = "CYCLES",
    samples: int = 128,
    res: tuple[int, int] = (1920, 1080),
    gpu: bool = True,
    denoise: bool = True,
    transparent: bool = False,
    color_look: str = "Medium High Contrast",
    exposure: float = 0.0,
    file_format: str = "PNG",
) -> dict:
    """Configure render engine, AgX color management, resolution, and safe denoising."""
    _require_bpy()
    scene = bpy.context.scene
    actual_engine = _resolve_engine(scene, engine)
    scene.render.resolution_x = int(res[0])
    scene.render.resolution_y = int(res[1])
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = bool(transparent)
    scene.render.image_settings.file_format = file_format
    if file_format == "PNG":
        scene.render.image_settings.color_mode = "RGBA" if transparent else "RGB"
        scene.render.image_settings.color_depth = "8"

    # Headless-safe compositor device
    if hasattr(scene.render, "compositor_device"):
        scene.render.compositor_device = "CPU"

    device_used = "GPU/Raster"
    denoiser_used = "none"
    if actual_engine == "CYCLES":
        device_used = configure_cycles_device(scene, prefer_gpu=gpu)
        avail_denoisers = [i.identifier for i in scene.cycles.bl_rna.properties["denoiser"].enum_items]
        has_denoiser = bool(denoise and avail_denoisers)
        # If Blender was built without OIDN (common on Linux distro packages), compensate with cleaner clamping
        scene.cycles.samples = int(samples)
        scene.cycles.use_adaptive_sampling = True
        scene.cycles.adaptive_threshold = 0.012 if samples >= 64 else 0.035
        scene.cycles.use_denoising = has_denoiser
        if has_denoiser:
            denoiser_used = "OPENIMAGEDENOISE" if "OPENIMAGEDENOISE" in avail_denoisers else avail_denoisers[0]
            scene.cycles.denoiser = denoiser_used
        scene.cycles.sample_clamp_direct = 10.0
        scene.cycles.sample_clamp_indirect = 4.0
        scene.cycles.max_bounces = 8
        scene.cycles.diffuse_bounces = 4
        scene.cycles.glossy_bounces = 4
        scene.cycles.transmission_bounces = 8
        scene.cycles.transparent_max_bounces = 8
    elif actual_engine in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
        if hasattr(scene.eevee, "taa_render_samples"):
            scene.eevee.taa_render_samples = max(16, int(samples))
        if hasattr(scene.eevee, "use_raytracing"):
            scene.eevee.use_raytracing = True

    # Color management: AgX with version-safe look lookup
    vs = scene.view_settings
    for vt in ("AgX", "Filmic", "Standard"):
        try:
            vs.view_transform = vt
            break
        except Exception:
            continue
    try:
        avail_looks = [item.identifier for item in vs.bl_rna.properties["look"].enum_items]
        vs.look = resolve_look_name(avail_looks, color_look)
    except Exception:
        pass
    vs.exposure = float(exposure)

    return {
        "blender": bpy.app.version_string,
        "engine": actual_engine,
        "device": device_used,
        "denoiser": denoiser_used,
        "resolution": [scene.render.resolution_x, scene.render.resolution_y],
        "view_transform": vs.view_transform,
        "look": vs.look,
    }


# ---------------------------------------------------------------------------
# Bounds, grounding, stacking, and asset import
# ---------------------------------------------------------------------------

def world_bounds(objects: Iterable) -> dict:
    """Compute evaluated world-space bounding box for one or more mesh/hierarchy objects."""
    _require_bpy()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    pts: list[Vector] = []
    for obj in objects:
        if obj.type != "MESH":
            continue
        eval_obj = obj.evaluated_get(depsgraph)
        for corner in eval_obj.bound_box:
            pts.append(eval_obj.matrix_world @ Vector(corner))
    if not pts:
        zero = Vector((0.0, 0.0, 0.0))
        return {"min": zero, "max": zero, "center": zero, "size": zero, "radius": 0.0}
    min_v = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    max_v = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    size = max_v - min_v
    center = (min_v + max_v) * 0.5
    return {"min": min_v, "max": max_v, "center": center, "size": size, "radius": size.length * 0.5}


def ground_objects(root, meshes: Sequence, z: float = 0.0, center_xy: bool = False) -> dict:
    """Translate root so lowest mesh point sits exactly at z (and optionally centered on XY)."""
    _require_bpy()
    bpy.context.view_layer.update()
    b = world_bounds(meshes)
    dx = -b["center"].x if center_xy else 0.0
    dy = -b["center"].y if center_xy else 0.0
    dz = z - b["min"].z
    root.location.x += dx
    root.location.y += dy
    root.location.z += dz
    bpy.context.view_layer.update()
    return world_bounds(meshes)


def stack_on_top(obj_root, obj_meshes: Sequence, support_meshes: Sequence, gap: float = 0.0) -> dict:
    """Rest obj_root directly on top of support_meshes (+ optional gap in metres)."""
    _require_bpy()
    sup = world_bounds(support_meshes)
    return ground_objects(obj_root, obj_meshes, z=sup["max"].z + gap, center_xy=False)


def import_asset(
    path: str | Path,
    name: str | None = None,
    target_height: float | None = None,
    ground: bool = True,
    center_xy: bool = True,
    location: tuple[float, float, float] = (0.0, 0.0, 0.0),
    rotation_deg: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> dict:
    """Import GLB/GLTF/BLEND/OBJ/FBX/STL/USD under a clean root empty with real-world grounding."""
    _require_bpy()
    p = Path(path).resolve()
    if not p.exists():
        raise FileNotFoundError(f"Asset file not found: {p}")

    before = set(bpy.data.objects)
    ext = p.suffix.lower()
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=str(p))
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=str(p))
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=str(p))
    elif ext == ".stl":
        bpy.ops.wm.stl_import(filepath=str(p))
    elif ext in (".usd", ".usda", ".usdc", ".usdz"):
        bpy.ops.wm.usd_import(filepath=str(p))
    elif ext == ".blend":
        with bpy.data.libraries.load(str(p), link=False) as (data_from, data_to):
            data_to.objects = list(data_from.objects)
        for obj in data_to.objects:
            if obj is not None and obj.name not in bpy.context.scene.collection.objects:
                bpy.context.scene.collection.objects.link(obj)
    else:
        raise ValueError(f"Unsupported 3D asset extension: {ext}")

    imported = [obj for obj in bpy.data.objects if obj not in before]
    meshes = [obj for obj in imported if obj.type == "MESH"]
    root_name = name or p.stem
    root = bpy.data.objects.new(root_name, None)
    bpy.context.scene.collection.objects.link(root)

    # Parent top-level imported objects to root preserving world transforms
    imported_set = set(imported)
    for obj in imported:
        if obj.parent not in imported_set:
            mw = obj.matrix_world.copy()
            obj.parent = root
            obj.matrix_world = mw

    bpy.context.view_layer.update()
    if target_height is not None and meshes:
        b = world_bounds(meshes)
        if b["size"].z > 1e-6:
            s = float(target_height) / b["size"].z
            root.scale = (s, s, s)
            bpy.context.view_layer.update()

    if ground and meshes:
        ground_objects(root, meshes, z=0.0, center_xy=center_xy)

    root.rotation_euler = Euler(tuple(math.radians(a) for a in rotation_deg), "XYZ")
    root.location.x += location[0]
    root.location.y += location[1]
    root.location.z += location[2]
    bpy.context.view_layer.update()

    return {"root": root, "objects": imported, "meshes": meshes, "bounds": world_bounds(meshes)}


# ---------------------------------------------------------------------------
# Hard-surface / industrial design modeling helpers
# ---------------------------------------------------------------------------

def set_smooth(obj, smooth: bool = True) -> None:
    """Version-safe smooth shading across Blender 4.x and 5.x."""
    _require_bpy()
    if obj.type != "MESH" or not obj.data:
        return
    mesh = obj.data
    mesh.polygons.foreach_set("use_smooth", [smooth] * len(mesh.polygons))
    mesh.update()


def make_rounded_box(
    name: str,
    size_xyz: tuple[float, float, float],
    corner_radius: float = 0.008,
    edge_bevel: float = 0.0012,
    corner_segments: int = 12,
    bevel_segments: int = 4,
    location: tuple[float, float, float] = (0.0, 0.0, 0.0),
):
    """Build a true rounded-rectangle industrial enclosure resting cleanly with Z centered at location.z."""
    _require_bpy()
    wx, dy, hz = float(size_xyz[0]), float(size_xyz[1]), float(size_xyz[2])
    r = min(float(corner_radius), wx * 0.45, dy * 0.45)
    hx, hy = wx * 0.5 - r, dy * 0.5 - r

    pts_2d: list[tuple[float, float]] = []
    corners = [
        (hx, hy, 0.0, math.pi * 0.5),
        (-hx, hy, math.pi * 0.5, math.pi),
        (-hx, -hy, math.pi, math.pi * 1.5),
        (hx, -hy, math.pi * 1.5, math.pi * 2.0),
    ]
    for cx, cy, a0, a1 in corners:
        for i in range(corner_segments + 1):
            a = a0 + (a1 - a0) * (i / corner_segments)
            pts_2d.append((cx + r * math.cos(a), cy + r * math.sin(a)))

    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)

    bm = bmesh.new()
    bot = [bm.verts.new((x, y, -hz * 0.5)) for x, y in pts_2d]
    top = [bm.verts.new((x, y, hz * 0.5)) for x, y in pts_2d]
    n = len(pts_2d)
    bm.faces.new(list(reversed(bot)))
    bm.faces.new(top)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((bot[i], bot[j], top[j], top[i]))
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()

    obj.location = Vector(location)
    if edge_bevel > 0:
        add_bevel(obj, width=edge_bevel, segments=bevel_segments, angle_deg=35.0, weighted_normal=True)
    else:
        set_smooth(obj, True)
    return obj


def make_fluted_dial(
    name: str,
    radius: float,
    height: float,
    flutes: int = 56,
    flute_depth: float = 0.0007,
    chamfer: float = 0.0014,
    top_dish: float = 0.0,
    location: tuple[float, float, float] = (0.0, 0.0, 0.0),
):
    """Build a precision CNC-fluted / knurled industrial rotary dial with clean chamfers."""
    _require_bpy()
    r = float(radius)
    h = float(height)
    d = min(float(flute_depth), r * 0.12)
    ch = min(float(chamfer), h * 0.35, r * 0.25)
    # 4 points per flute gives smooth sculpted ribs without jagged triangles
    segs = max(int(flutes), 12) * 4

    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)

    bm = bmesh.new()
    z_levels = [
        (-h * 0.5, r - ch * 0.7, False),
        (-h * 0.5 + ch * 0.7, r, True),
        (h * 0.5 - ch, r, True),
        (h * 0.5, r - ch, False),
    ]
    rings = []
    for z, base_r, fluted in z_levels:
        ring = []
        for i in range(segs):
            a = 2.0 * math.pi * (i / segs)
            if fluted and d > 0:
                # Smooth raised rib with slight flat crest
                wave = 0.5 - 0.5 * math.cos(flutes * a)
                rr = base_r - d * (wave ** 1.35)
            else:
                rr = base_r
            ring.append(bm.verts.new((rr * math.cos(a), rr * math.sin(a), z)))
        rings.append(ring)

    for r0, r1 in zip(rings, rings[1:]):
        for i in range(segs):
            j = (i + 1) % segs
            bm.faces.new((r0[i], r0[j], r1[j], r1[i]))

    # Bottom cap
    bm.faces.new(list(reversed(rings[0])))

    # Top cap (optional subtle concave finger dish)
    if top_dish > 0.0:
        inner_r = max((r - ch) * 0.65, r * 0.3)
        mid_ring = [bm.verts.new((inner_r * math.cos(2.0 * math.pi * i / segs), inner_r * math.sin(2.0 * math.pi * i / segs), h * 0.5 - top_dish * 0.55)) for i in range(segs)]
        center_v = bm.verts.new((0.0, 0.0, h * 0.5 - top_dish))
        for i in range(segs):
            j = (i + 1) % segs
            bm.faces.new((rings[-1][i], rings[-1][j], mid_ring[j], mid_ring[i]))
            bm.faces.new((mid_ring[i], mid_ring[j], center_v))
    else:
        bm.faces.new(rings[-1])

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()

    obj.location = Vector(location)
    set_smooth(obj, True)
    wn = obj.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
    wn.keep_sharp = True
    return obj


def make_glow_ring(
    name: str,
    inner_r: float,
    outer_r: float,
    height: float = 0.0012,
    segments: int = 72,
    location: tuple[float, float, float] = (0.0, 0.0, 0.0),
    color: tuple[float, float, float] = (1.0, 0.38, 0.08),
    strength: float = 5.5,
):
    """Create a recessed underlit frosted acrylic halo ring (e.g. under a rotary dial)."""
    _require_bpy()
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)

    bm = bmesh.new()
    hz = float(height) * 0.5
    b_in, b_out, t_in, t_out = [], [], [], []
    for i in range(segments):
        a = 2.0 * math.pi * (i / segments)
        ca, sa = math.cos(a), math.sin(a)
        b_in.append(bm.verts.new((inner_r * ca, inner_r * sa, -hz)))
        b_out.append(bm.verts.new((outer_r * ca, outer_r * sa, -hz)))
        t_in.append(bm.verts.new((inner_r * ca, inner_r * sa, hz)))
        t_out.append(bm.verts.new((outer_r * ca, outer_r * sa, hz)))
    for i in range(segments):
        j = (i + 1) % segments
        bm.faces.new((b_out[i], b_out[j], t_out[j], t_out[i]))
        bm.faces.new((t_in[i], t_in[j], b_in[j], b_in[i]))
        bm.faces.new((t_out[i], t_out[j], t_in[j], t_in[i]))
        bm.faces.new((b_in[i], b_in[j], b_out[j], b_out[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()

    obj.location = Vector(location)
    set_smooth(obj, True)
    assign_material(obj, make_material(f"{name}_Mat", preset="emission", color=color, emission_strength=strength))
    return obj


def make_micro_screw(
    name: str,
    head_radius: float = 0.0020,
    height: float = 0.0007,
    location: tuple[float, float, float] = (0.0, 0.0, 0.0),
    material=None,
):
    """Create a precision recessed socket-head micro-fastener for authentic industrial detailing."""
    _require_bpy()
    bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=head_radius, depth=height, location=location)
    head = bpy.context.active_object
    head.name = name
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=6,
        radius=head_radius * 0.52,
        depth=height * 1.1,
        location=(location[0], location[1], location[2] + height * 0.25),
    )
    socket = bpy.context.active_object
    socket.name = f"{name}_Socket"
    boolean_cut(head, socket, operation="DIFFERENCE", hide_cutter=True)
    add_bevel(head, width=head_radius * 0.12, segments=2, angle_deg=35.0, weighted_normal=True)
    if material is not None:
        assign_material(head, material)
    return head


def add_bevel(
    obj,
    width: float = 0.002,
    segments: int = 4,
    angle_deg: float = 30.0,
    weighted_normal: bool = True,
    harden_normals: bool = False,
):
    """Add a clean non-destructive Bevel + smooth-angle shading stack (optically flat machined faces)."""
    _require_bpy()
    set_smooth(obj, True)
    bev = obj.modifiers.new("Bevel", "BEVEL")
    bev.width = float(width)
    bev.segments = int(segments)
    bev.limit_method = "ANGLE"
    bev.angle_limit = math.radians(angle_deg)
    bev.use_clamp_overlap = True
    bev.harden_normals = bool(harden_normals)
    if weighted_normal:
        # EdgeSplit at a crisp threshold keeps curved bevels silky smooth while preventing
        # diagonal shading bands across flat boolean-cut n-gon aluminum top plates.
        es = obj.modifiers.new("SmoothAngle", "EDGE_SPLIT")
        es.use_edge_angle = True
        es.split_angle = math.radians(max(angle_deg, 32.0))
        wn = obj.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
        wn.keep_sharp = True
    return bev


def add_subsurf(obj, levels: int = 2, render_levels: int = 3):
    _require_bpy()
    set_smooth(obj, True)
    mod = obj.modifiers.new("Subsurf", "SUBSURF")
    mod.levels = int(levels)
    mod.render_levels = int(render_levels)
    return mod


def add_solidify(obj, thickness: float = 0.002, offset: float = -1.0):
    _require_bpy()
    mod = obj.modifiers.new("Solidify", "SOLIDIFY")
    mod.thickness = float(thickness)
    mod.offset = float(offset)
    mod.use_even_offset = True
    return mod


def boolean_cut(target, cutter, operation: str = "DIFFERENCE", solver: str = "EXACT", hide_cutter: bool = True):
    _require_bpy()
    mod = target.modifiers.new(f"Bool_{cutter.name}", "BOOLEAN")
    mod.operation = operation
    mod.object = cutter
    if hasattr(mod, "solver"):
        try:
            mod.solver = solver
        except Exception:
            pass
    if hide_cutter:
        cutter.hide_viewport = True
        cutter.hide_render = True
    return mod


# ---------------------------------------------------------------------------
# Physically calibrated PBR material presets & texture-folder loader
# ---------------------------------------------------------------------------

def _set_bsdf(bsdf, names: Sequence[str], value) -> None:
    for n in names:
        if n in bsdf.inputs:
            bsdf.inputs[n].default_value = value
            return


MATERIAL_PRESETS: dict[str, dict] = {
    "anodized_aluminum":    {"color": (0.14, 0.15, 0.17), "metallic": 0.92, "roughness": 0.34, "coat": 0.10},
    "gunmetal_anodized":    {"color": (0.20, 0.21, 0.23), "metallic": 0.92, "roughness": 0.32, "coat": 0.08},
    "obsidian_anodized":    {"color": (0.055, 0.058, 0.064), "metallic": 0.88, "roughness": 0.36, "coat": 0.10},
    "raw_aluminum":         {"color": (0.72, 0.74, 0.76), "metallic": 0.94, "roughness": 0.30, "coat": 0.06},
    "silver_aluminum":      {"color": (0.76, 0.78, 0.80), "metallic": 0.95, "roughness": 0.26},
    "machined_silver":      {"color": (0.80, 0.82, 0.84), "metallic": 1.0,  "roughness": 0.18, "anisotropic": 0.72},
    "brushed_steel":        {"color": (0.64, 0.66, 0.68), "metallic": 1.0,  "roughness": 0.24, "anisotropic": 0.65},
    "bead_blasted_ti":      {"color": (0.48, 0.47, 0.45), "metallic": 0.88, "roughness": 0.40},
    "chrome":               {"color": (0.90, 0.91, 0.92), "metallic": 1.0,  "roughness": 0.04},
    "brass":                {"color": (0.82, 0.64, 0.28), "metallic": 1.0,  "roughness": 0.22},
    "international_orange": {"color": (0.86, 0.14, 0.025), "metallic": 0.08, "roughness": 0.36, "coat": 0.14, "ior": 1.49},
    "matte_chalk":          {"color": (0.78, 0.77, 0.74), "metallic": 0.0,  "roughness": 0.46, "ior": 1.49},
    "stone_putty":          {"color": (0.50, 0.48, 0.45), "metallic": 0.0,  "roughness": 0.56, "ior": 1.49},
    "sage_olive":           {"color": (0.20, 0.25, 0.17), "metallic": 0.0,  "roughness": 0.50, "coat": 0.08, "ior": 1.49},
    "matte_plastic":        {"color": (0.12, 0.12, 0.13), "metallic": 0.0,  "roughness": 0.52, "ior": 1.49},
    "satin_plastic":        {"color": (0.86, 0.86, 0.84), "metallic": 0.0,  "roughness": 0.30, "coat": 0.18, "ior": 1.49},
    "soft_touch_rubber":    {"color": (0.045, 0.047, 0.052), "metallic": 0.0, "roughness": 0.78, "sheen": 0.25},
    "clear_glass":          {"color": (0.97, 0.99, 0.98), "metallic": 0.0,  "roughness": 0.02, "transmission": 1.0, "ior": 1.52},
    "frosted_glass":        {"color": (0.95, 0.97, 0.98), "metallic": 0.0,  "roughness": 0.22, "transmission": 1.0, "ior": 1.52},
    "frosted_polycarb":     {"color": (0.92, 0.94, 0.95), "metallic": 0.0,  "roughness": 0.28, "transmission": 0.88, "ior": 1.58, "coat": 0.14},
    "smoked_glass":         {"color": (0.35, 0.38, 0.42), "metallic": 0.0,  "roughness": 0.04, "transmission": 1.0, "ior": 1.52},
    "ceramic":              {"color": (0.90, 0.88, 0.84), "metallic": 0.0,  "roughness": 0.14, "coat": 0.5, "coat_roughness": 0.05},
    "walnut_wood":          {"color": (0.16, 0.08, 0.04), "metallic": 0.0,  "roughness": 0.45, "coat": 0.15},
    "studio_sweep":         {"color": (0.78, 0.77, 0.75), "metallic": 0.0,  "roughness": 0.88},
    "clay":                 {"color": (0.42, 0.42, 0.44), "metallic": 0.0,  "roughness": 0.75},
    "blockout":             {"color": (0.55, 0.62, 0.70), "metallic": 0.0,  "roughness": 0.55},
    "emission":             {"color": (1.0, 0.98, 0.94),  "metallic": 0.0,  "roughness": 0.5,  "emission": 5.0},
}


def make_material(
    name: str,
    preset: str = "matte_plastic",
    color: tuple[float, float, float] | None = None,
    roughness: float | None = None,
    metallic: float | None = None,
    specular: float | None = None,
    micro_bump: float = 0.0,
    emission_strength: float | None = None,
):
    """Create a physically calibrated Principled BSDF material from a named CMF preset."""
    _require_bpy()
    spec = dict(MATERIAL_PRESETS.get(preset, MATERIAL_PRESETS["matte_plastic"]))
    mat = bpy.data.materials.new(name=name)
    if not mat.use_nodes:
        mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    rgb = color or spec["color"]
    _set_bsdf(bsdf, ("Base Color",), (rgb[0], rgb[1], rgb[2], 1.0))
    _set_bsdf(bsdf, ("Metallic",), metallic if metallic is not None else spec.get("metallic", 0.0))
    _set_bsdf(bsdf, ("Roughness",), roughness if roughness is not None else spec.get("roughness", 0.45))
    if specular is not None:
        _set_bsdf(bsdf, ("Specular IOR Level", "Specular"), float(specular))
    if "ior" in spec:
        _set_bsdf(bsdf, ("IOR",), spec["ior"])
    if "transmission" in spec:
        _set_bsdf(bsdf, ("Transmission Weight", "Transmission"), spec["transmission"])
    if "coat" in spec:
        _set_bsdf(bsdf, ("Coat Weight", "Clearcoat"), spec["coat"])
    if "coat_roughness" in spec:
        _set_bsdf(bsdf, ("Coat Roughness", "Clearcoat Roughness"), spec["coat_roughness"])
    if "anisotropic" in spec:
        _set_bsdf(bsdf, ("Anisotropic",), spec["anisotropic"])
    if "sheen" in spec:
        _set_bsdf(bsdf, ("Sheen Weight", "Sheen"), spec["sheen"])

    em = emission_strength if emission_strength is not None else spec.get("emission")
    if em:
        _set_bsdf(bsdf, ("Emission Color", "Emission"), (rgb[0], rgb[1], rgb[2], 1.0))
        _set_bsdf(bsdf, ("Emission Strength",), float(em))

    # Optional fine procedural bead-blast / mold-grain micro-texture + subtle roughness break-up
    if micro_bump > 0.0:
        tex_coord = nt.nodes.new("ShaderNodeTexCoord")
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 1400.0
        noise.inputs["Detail"].default_value = 8.0
        noise.inputs["Roughness"].default_value = 0.65
        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = float(micro_bump)
        bump.inputs["Distance"].default_value = 0.00018
        nt.links.new(tex_coord.outputs["Object"], noise.inputs["Vector"])
        nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

        # Subtle roughness micro-variation around base roughness so reflections look physical
        base_r = float(roughness if roughness is not None else spec.get("roughness", 0.45))
        map_r = nt.nodes.new("ShaderNodeMapRange")
        map_r.inputs["From Min"].default_value = 0.35
        map_r.inputs["From Max"].default_value = 0.65
        map_r.inputs["To Min"].default_value = max(0.02, base_r - 0.04)
        map_r.inputs["To Max"].default_value = min(0.96, base_r + 0.04)
        nt.links.new(noise.outputs["Fac"], map_r.inputs["Value"])
        nt.links.new(map_r.outputs["Result"], bsdf.inputs["Roughness"])

    return mat


def assign_material(obj, mat) -> None:
    _require_bpy()
    if obj.type != "MESH":
        return
    if obj.data.materials:
        obj.data.materials[0] = mat
    else:
        obj.data.materials.append(mat)


def make_pbr_from_folder(
    name: str,
    folder: str | Path,
    uv_scale: tuple[float, float, float] = (1.0, 1.0, 1.0),
    normal_strength: float = 1.0,
    displacement_scale: float = 0.0,
    use_box_mapping: bool = False,
):
    """Build a Principled BSDF shader from a Poly Haven or ambientCG texture folder."""
    _require_bpy()
    root = Path(folder)
    if not root.is_dir():
        raise FileNotFoundError(f"Texture folder not found: {root}")
    imgs = [p for p in root.rglob("*") if p.suffix.lower() in (".png", ".jpg", ".jpeg", ".exr", ".tif", ".tiff")]
    if not imgs:
        raise FileNotFoundError(f"No texture images found in {root}")

    def find_map(*keywords: str) -> Path | None:
        for kw in keywords:
            for p in imgs:
                if kw in p.stem.lower():
                    return p
        return None

    mat = bpy.data.materials.new(name=name)
    if not mat.use_nodes:
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = uv_scale
    nt.links.new(tc.outputs["Object" if use_box_mapping else "UV"], mp.inputs["Vector"])

    def add_tex(path: Path, non_color: bool):
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = bpy.data.images.load(str(path), check_existing=True)
        if non_color:
            node.image.colorspace_settings.name = "Non-Color"
        if use_box_mapping:
            node.projection = "BOX"
            node.projection_blend = 0.25
        nt.links.new(mp.outputs["Vector"], node.inputs["Vector"])
        return node

    col_p = find_map("color", "col", "diff", "albedo", "basecolor")
    ao_p = find_map("ambientocclusion", "_ao", "ao_")
    rough_p = find_map("roughness", "rough")
    metal_p = find_map("metalness", "metallic", "metal")
    nor_gl_p = find_map("normalgl", "nor_gl", "normal_gl")
    nor_dx_p = None if nor_gl_p else find_map("normaldx", "nor_dx", "normal")
    disp_p = find_map("displacement", "disp", "height")

    if col_p:
        col_node = add_tex(col_p, non_color=False)
        if ao_p:
            ao_node = add_tex(ao_p, non_color=True)
            mix = nt.nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = 0.5
            nt.links.new(col_node.outputs["Color"], mix.inputs["A"])
            nt.links.new(ao_node.outputs["Color"], mix.inputs["B"])
            nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])
        else:
            nt.links.new(col_node.outputs["Color"], bsdf.inputs["Base Color"])

    if rough_p:
        nt.links.new(add_tex(rough_p, non_color=True).outputs["Color"], bsdf.inputs["Roughness"])
    if metal_p:
        nt.links.new(add_tex(metal_p, non_color=True).outputs["Color"], bsdf.inputs["Metallic"])

    if nor_gl_p or nor_dx_p:
        n_tex = add_tex(nor_gl_p or nor_dx_p, non_color=True)
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = float(normal_strength)
        if nor_dx_p and "dx" in nor_dx_p.stem.lower():
            sep = nt.nodes.new("ShaderNodeSeparateColor")
            inv = nt.nodes.new("ShaderNodeMath")
            inv.operation = "SUBTRACT"
            inv.inputs[0].default_value = 1.0
            comb = nt.nodes.new("ShaderNodeCombineColor")
            nt.links.new(n_tex.outputs["Color"], sep.inputs["Color"])
            nt.links.new(sep.outputs["Red"], comb.inputs["Red"])
            nt.links.new(sep.outputs["Green"], inv.inputs[1])
            nt.links.new(inv.outputs["Value"], comb.inputs["Green"])
            nt.links.new(sep.outputs["Blue"], comb.inputs["Blue"])
            nt.links.new(comb.outputs["Color"], nmap.inputs["Color"])
        else:
            nt.links.new(n_tex.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    if disp_p and displacement_scale > 0.0:
        d_tex = add_tex(disp_p, non_color=True)
        disp = nt.nodes.new("ShaderNodeDisplacement")
        disp.inputs["Scale"].default_value = float(displacement_scale)
        nt.links.new(d_tex.outputs["Color"], disp.inputs["Height"])
        nt.links.new(disp.outputs["Displacement"], out.inputs["Displacement"])

    return mat


# ---------------------------------------------------------------------------
# Studio cyclorama, HDRI, lighting presets, and framing camera
# ---------------------------------------------------------------------------

def add_cyclorama(
    width: float = 4.0,
    depth: float = 4.0,
    height: float = 2.2,
    radius: float = 0.65,
    color: tuple[float, float, float] = (0.86, 0.86, 0.88),
    roughness: float = 0.84,
    name: str = "Studio_Cyclorama",
):
    """Create a seamless curved photo studio sweep resting at z = 0."""
    _require_bpy()
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)

    bm = bmesh.new()
    segs = 20
    half_w = width * 0.5
    front_y = -depth * 0.45
    curve_start_y = depth * 0.55 - radius
    back_y = depth * 0.55

    profile_yz: list[tuple[float, float]] = [(front_y, 0.0)]
    for i in range(segs + 1):
        theta = (math.pi * 0.5) * (i / segs)
        y = curve_start_y + radius * math.sin(theta)
        z = radius - radius * math.cos(theta)
        profile_yz.append((y, z))
    profile_yz.append((back_y, max(height, radius + 0.2)))

    prev_pair = None
    for y, z in profile_yz:
        v_l = bm.verts.new((-half_w, y, z))
        v_r = bm.verts.new((half_w, y, z))
        if prev_pair is not None:
            bm.faces.new((prev_pair[0], prev_pair[1], v_r, v_l))
        prev_pair = (v_l, v_r)
    bm.to_mesh(mesh)
    bm.free()

    set_smooth(obj, True)
    mat = make_material(f"{name}_Mat", preset="studio_sweep", color=color, roughness=roughness)
    assign_material(obj, mat)
    return obj


def setup_hdri(
    hdri_path: str | Path,
    strength: float = 1.0,
    rotation_z_deg: float = 0.0,
    visible_to_camera: bool = False,
    bg_color: tuple[float, float, float] = (0.04, 0.04, 0.05),
):
    """Wire an HDRI world environment with Z-rotation and optional clean camera background."""
    _require_bpy()
    scene = bpy.context.scene
    if not scene.world:
        scene.world = bpy.data.worlds.new("StudioWorld")
    world = scene.world
    if not world.use_nodes:
        world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputWorld")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(rotation_z_deg))
    env = nt.nodes.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(str(Path(hdri_path).resolve()), check_existing=True)
    bg_hdri = nt.nodes.new("ShaderNodeBackground")
    bg_hdri.inputs["Strength"].default_value = float(strength)

    nt.links.new(tc.outputs["Generated"], mp.inputs["Vector"])
    nt.links.new(mp.outputs["Vector"], env.inputs["Vector"])
    nt.links.new(env.outputs["Color"], bg_hdri.inputs["Color"])

    if visible_to_camera:
        nt.links.new(bg_hdri.outputs["Background"], out.inputs["Surface"])
    else:
        lp = nt.nodes.new("ShaderNodeLightPath")
        bg_cam = nt.nodes.new("ShaderNodeBackground")
        bg_cam.inputs["Color"].default_value = (*bg_color, 1.0)
        bg_cam.inputs["Strength"].default_value = 1.0
        mix = nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(lp.outputs["Is Camera Ray"], mix.inputs["Fac"])
        nt.links.new(bg_hdri.outputs["Background"], mix.inputs[1])
        nt.links.new(bg_cam.outputs["Background"], mix.inputs[2])
        nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])
    return world


def _add_area_light(name: str, loc, target, energy: float, size_x: float, size_y: float, color=(1.0, 1.0, 1.0), spread_deg: float = 90.0):
    ldata = bpy.data.lights.new(name=name, type="AREA")
    ldata.shape = "RECTANGLE"
    ldata.size = float(size_x)
    ldata.size_y = float(size_y)
    ldata.energy = float(energy)
    ldata.color = color
    if hasattr(ldata, "spread"):
        ldata.spread = math.radians(spread_deg)
    obj = bpy.data.objects.new(name, ldata)
    obj.location = Vector(loc)
    direction = Vector(target) - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.collection.objects.link(obj)
    return obj


def _add_negative_fill_flag(name: str, loc, target, size_x: float, size_y: float):
    """Add an off-camera matte black reflector card so metals show rich dark specular contrast bands."""
    bpy.ops.mesh.primitive_plane_add(size=1.0, location=loc)
    flag = bpy.context.active_object
    flag.name = name
    flag.scale = (size_x, size_y, 1.0)
    direction = Vector(target) - flag.location
    flag.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    # Visible to glossy/diffuse reflections on metal, invisible to camera & shadows
    flag.visible_camera = False
    flag.visible_shadow = False
    mat = make_material(f"{name}_Mat", preset="soft_touch_rubber", color=(0.005, 0.005, 0.005), roughness=0.95)
    assign_material(flag, mat)
    return flag


def _add_feathered_softbox(name: str, loc, target, energy: float, size_x: float, size_y: float, color=(1.0, 1.0, 1.0), spread_deg: float = 135.0):
    """Area light with soft wide spread (eliminates harsh spotlight cones on studio floors)."""
    obj = _add_area_light(name, loc, target, energy, size_x, size_y, color=color, spread_deg=spread_deg)
    obj.visible_camera = False
    return obj


def setup_editorial_studio(
    bounds: dict,
    style: str = "daylight_editorial",
    azimuth_deg: float = 34.0,
    elevation_deg: float = 26.0,
    lens: float = 115.0,
    margin: float = 1.15,
    fstop: float | None = None,
    res: tuple[int, int] = (1200, 1600),
    samples: int = 96,
    floor_z: float = 0.0,
) -> dict:
    """One-call Pinterest / LeManoosh industrial design studio: zero spotlight cones, negative fill, tight telephoto crop.

    Note: `fstop=None` (default) keeps the entire tabletop product razor-sharp like focus-stacked studio shots.
    Use `fstop=8.0..11.0` for subtle natural tabletop DoF or `fstop=5.6` for extreme macro close-ups.

    Styles:
      - 'daylight_editorial' : Bright pale architectural plaster/concrete (#E2E1DD), crisp soft window key shadow, black negative fill
      - 'keyshot_clean'      : Ultra-clean cool neutral (#E2E4E7) seamless shadow-catcher floor + studio softbox dome
      - 'obsidian_macro'     : Deep velvet matte charcoal (#0B0C0E) low-key macro studio with sweeping chamfer reflections
      - 'warm_tabletop'      : Matte warm architectural stone (#C4BDB2) with grazing afternoon window sunlight
    """
    _require_bpy()
    scene = bpy.context.scene
    center = bounds["center"]
    size = bounds["size"]
    s = max(size.length, 0.08)
    tx, ty, tz = float(center.x), float(center.y), float(center.z)
    e_scale = (s / 0.25) ** 2

    # Clean large flat infinite floor (no curved horizon banding or spotlight pool)
    floor_size = max(s * 35.0, 6.0)
    bpy.ops.mesh.primitive_plane_add(size=floor_size, location=(tx, ty, floor_z))
    floor = bpy.context.active_object
    floor.name = "Studio_Floor"

    if not scene.world:
        scene.world = bpy.data.worlds.new("EditorialWorld")
    world = scene.world
    if not world.use_nodes:
        world.use_nodes = True
    wnt = world.node_tree
    wnt.nodes.clear()
    w_out = wnt.nodes.new("ShaderNodeOutputWorld")
    w_bg = wnt.nodes.new("ShaderNodeBackground")
    wnt.links.new(w_bg.outputs["Background"], w_out.inputs["Surface"])

    lights = []
    flags = []

    if style == "obsidian_macro":
        # Deep velvety matte obsidian floor (low specular prevents grey washout at grazing camera angles)
        assign_material(
            floor,
            make_material("Obsidian_Floor_Mat", preset="soft_touch_rubber", color=(0.006, 0.007, 0.009), roughness=0.92, specular=0.06),
        )
        w_bg.inputs["Color"].default_value = (0.010, 0.011, 0.014, 1.0)
        w_bg.inputs["Strength"].default_value = 0.14
        # Tightly controlled sweeping rim + chamfer softboxes aimed across the product (not blasting the floor)
        lights.append(_add_feathered_softbox("Hero_Strip_Key", (tx - 1.7 * s, ty - 0.6 * s, tz + 1.25 * s), (tx, ty, tz), 4.2 * e_scale, 0.45 * s, 2.8 * s, (0.98, 0.99, 1.0), spread_deg=85))
        lights.append(_add_feathered_softbox("Rim_Back_Edge",  (tx + 1.4 * s, ty + 1.6 * s, tz + 0.75 * s), (tx, ty, tz), 3.6 * e_scale, 2.2 * s, 0.35 * s, (0.88, 0.94, 1.0), spread_deg=80))
        lights.append(_add_feathered_softbox("Subtle_Fill",    (tx + 2.0 * s, ty - 1.8 * s, tz + 0.95 * s), (tx, ty, tz), 0.7 * e_scale, 2.0 * s, 1.4 * s, (0.92, 0.95, 1.0), spread_deg=120))
        flags.append(_add_negative_fill_flag("NegFill_Front", (tx + 0.35 * s, ty - 1.3 * s, tz + 0.65 * s), (tx, ty, tz), 1.6 * s, 1.2 * s))
        look = "High Contrast"
        exposure = 0.05

    elif style == "warm_tabletop":
        # Architectural sunlit desk (board 1 brushed aluminum / books / sunlit concrete)
        assign_material(floor, make_material("Stone_Table_Mat", preset="stone_putty", color=(0.54, 0.51, 0.47), roughness=0.78, specular=0.18, micro_bump=0.04))
        w_bg.inputs["Color"].default_value = (0.62, 0.66, 0.72, 1.0)
        w_bg.inputs["Strength"].default_value = 0.38
        sun_data = bpy.data.lights.new("Window_Sun", type="SUN")
        sun_data.energy = 3.2
        sun_data.angle = math.radians(6.0)
        sun_data.color = (1.0, 0.94, 0.85)
        sun_obj = bpy.data.objects.new("Window_Sun", sun_data)
        sun_obj.rotation_euler = Euler((math.radians(60), math.radians(8), math.radians(-52)), "XYZ")
        scene.collection.objects.link(sun_obj)
        lights.append(sun_obj)
        lights.append(_add_feathered_softbox("Window_Sky_Fill", (tx - 2.4 * s, ty - 1.2 * s, tz + 1.6 * s), (tx, ty, tz), 3.0 * e_scale, 3.0 * s, 2.0 * s, (0.86, 0.93, 1.0), spread_deg=165))
        flags.append(_add_negative_fill_flag("NegFill_Right", (tx + 1.5 * s, ty - 0.4 * s, tz + 0.55 * s), (tx, ty, tz), 1.8 * s, 1.4 * s))
        look = "Medium High Contrast"
        exposure = 0.15

    elif style == "keyshot_clean":
        # Seamless LeManoosh / KeyShot light-grey gallery shot using Cycles Shadow Catcher
        floor.is_shadow_catcher = True
        assign_material(floor, make_material("ShadowCatcher_Mat", preset="studio_sweep", color=(0.86, 0.86, 0.87), roughness=0.92, specular=0.12))
        wnt.nodes.clear()
        w_out = wnt.nodes.new("ShaderNodeOutputWorld")
        lp = wnt.nodes.new("ShaderNodeLightPath")
        bg_light = wnt.nodes.new("ShaderNodeBackground")
        bg_light.inputs["Color"].default_value = (0.86, 0.87, 0.89, 1.0)
        bg_light.inputs["Strength"].default_value = 0.55
        bg_cam = wnt.nodes.new("ShaderNodeBackground")
        bg_cam.inputs["Color"].default_value = (0.84, 0.85, 0.86, 1.0)
        bg_cam.inputs["Strength"].default_value = 1.0
        mix = wnt.nodes.new("ShaderNodeMixShader")
        wnt.links.new(lp.outputs["Is Camera Ray"], mix.inputs["Fac"])
        wnt.links.new(bg_light.outputs["Background"], mix.inputs[1])
        wnt.links.new(bg_cam.outputs["Background"], mix.inputs[2])
        wnt.links.new(mix.outputs["Shader"], w_out.inputs["Surface"])

        sun_data = bpy.data.lights.new("Gallery_Sun_Key", type="SUN")
        sun_data.energy = 3.0
        sun_data.angle = math.radians(10.0)
        sun_data.color = (1.0, 0.985, 0.96)
        sun_obj = bpy.data.objects.new("Gallery_Sun_Key", sun_data)
        sun_obj.rotation_euler = Euler((math.radians(52), math.radians(-10), math.radians(48)), "XYZ")
        scene.collection.objects.link(sun_obj)
        lights.append(sun_obj)
        lights.append(_add_feathered_softbox("Top_Diffuser", (tx - 0.5 * s, ty - 0.3 * s, tz + 2.6 * s), (tx, ty, tz), 3.0 * e_scale, 3.2 * s, 2.6 * s, (0.98, 0.99, 1.0), spread_deg=165))
        flags.append(_add_negative_fill_flag("NegFill_Right", (tx + 1.35 * s, ty - 0.55 * s, tz + 0.55 * s), (tx, ty, tz), 1.8 * s, 1.4 * s))
        flags.append(_add_negative_fill_flag("NegFill_TopLeft", (tx - 0.85 * s, ty + 1.25 * s, tz + 0.95 * s), (tx, ty, tz), 1.4 * s, 1.0 * s))
        look = "Medium High Contrast"
        exposure = 0.05

    else:  # daylight_editorial (default: bright airy LeManoosh architectural gallery)
        assign_material(
            floor,
            make_material("Daylight_Floor_Mat", preset="studio_sweep", color=(0.84, 0.835, 0.82), roughness=0.92, specular=0.14, micro_bump=0.012),
        )
        w_bg.inputs["Color"].default_value = (0.86, 0.86, 0.85, 1.0)
        w_bg.inputs["Strength"].default_value = 0.42
        # High key-to-fill directional sun gives crisp sculptural grounding shadow + bright airy gallery floor
        sun_data = bpy.data.lights.new("Soft_Daylight_Key", type="SUN")
        sun_data.energy = 3.2
        sun_data.angle = math.radians(9.5)  # crisp yet velvety shadow penumbra
        sun_data.color = (1.0, 0.985, 0.96)
        sun_obj = bpy.data.objects.new("Soft_Daylight_Key", sun_data)
        sun_obj.rotation_euler = Euler((math.radians(54), math.radians(-10), math.radians(46)), "XYZ")
        scene.collection.objects.link(sun_obj)
        lights.append(sun_obj)
        lights.append(_add_feathered_softbox("Overhead_Scrim", (tx - 0.6 * s, ty - 0.5 * s, tz + 2.6 * s), (tx, ty, tz), 2.4 * e_scale, 3.6 * s, 3.0 * s, (1.0, 0.995, 0.98), spread_deg=170))
        flags.append(_add_negative_fill_flag("NegFill_Right", (tx + 1.35 * s, ty - 0.65 * s, tz + 0.55 * s), (tx, ty, tz), 1.8 * s, 1.5 * s))
        flags.append(_add_negative_fill_flag("NegFill_BackLeft", (tx - 1.25 * s, ty + 1.15 * s, tz + 0.7 * s), (tx, ty, tz), 1.5 * s, 1.2 * s))
        look = "Medium High Contrast"
        exposure = 0.18

    render_info = configure_render(engine="CYCLES", samples=samples, res=res, gpu=True, denoise=True, color_look=look, exposure=exposure)
    cam, aim = setup_camera_framing(bounds, lens=lens, azimuth_deg=azimuth_deg, elevation_deg=elevation_deg, margin=margin, fstop=fstop)
    return {"style": style, "floor": floor, "lights": lights, "flags": flags, "camera": cam, "aim": aim, "render": render_info}


def setup_studio_lights(
    target: tuple[float, float, float] = (0.0, 0.0, 0.1),
    scale: float = 0.5,
    preset: str = "product_softbox",
    world_strength: float = 0.12,
) -> list:
    """Place physically scaled studio softboxes around `target` (`scale` = subject diameter in m)."""
    _require_bpy()
    s = max(float(scale), 0.1)
    # Energy scales roughly with distance^2
    e_scale = (s / 0.5) ** 2
    tx, ty, tz = target
    lights = []

    if preset == "dramatic_rim":
        lights.append(_add_area_light("Key_Softbox", (tx + 1.8 * s, ty - 1.5 * s, tz + 1.3 * s), target, 4.5 * e_scale, 1.4 * s, 1.0 * s, (1.0, 0.96, 0.91), 75))
        lights.append(_add_area_light("Rim_Strip",   (tx - 1.4 * s, ty + 1.9 * s, tz + 0.85 * s), target, 6.5 * e_scale, 0.35 * s, 1.8 * s, (0.86, 0.93, 1.0), 60))
        lights.append(_add_area_light("Fill_Card",   (tx - 2.2 * s, ty - 1.2 * s, tz + 0.8 * s), target, 1.5 * e_scale, 2.0 * s, 1.4 * s, (0.90, 0.94, 1.0), 115))
        world_strength = 0.03
    elif preset == "high_key":
        lights.append(_add_area_light("Key_Softbox", (tx + 2.0 * s, ty - 1.8 * s, tz + 1.6 * s), target, 7.5 * e_scale, 2.2 * s, 1.6 * s, (1.0, 0.99, 0.97), 105))
        lights.append(_add_area_light("Fill_Softbox",(tx - 2.2 * s, ty - 1.6 * s, tz + 1.3 * s), target, 4.5 * e_scale, 2.4 * s, 1.8 * s, (0.96, 0.98, 1.0), 115))
        lights.append(_add_area_light("Top_Scrim",   (tx,           ty + 0.2 * s, tz + 2.1 * s), target, 3.5 * e_scale, 2.6 * s, 2.2 * s, (1.0, 1.0, 1.0), 120))
        world_strength = 0.18
    else:  # product_softbox / three_point
        lights.append(_add_area_light("Key_Softbox", (tx + 1.9 * s, ty - 1.7 * s, tz + 1.5 * s), target, 5.5 * e_scale, 1.8 * s, 1.2 * s, (1.0, 0.97, 0.93), 90))
        lights.append(_add_area_light("Fill_Softbox",(tx - 2.2 * s, ty - 1.3 * s, tz + 1.0 * s), target, 2.5 * e_scale, 2.2 * s, 1.5 * s, (0.90, 0.95, 1.0), 110))
        lights.append(_add_area_light("Rim_Light",   (tx - 0.8 * s, ty + 2.1 * s, tz + 1.1 * s), target, 4.5 * e_scale, 1.6 * s, 0.5 * s, (0.95, 0.97, 1.0), 75))

    scene = bpy.context.scene
    if scene.world:
        if not scene.world.use_nodes:
            scene.world.use_nodes = True
        bg = scene.world.node_tree.nodes.get("Background")
        if bg:
            bg.inputs["Color"].default_value = (0.14, 0.15, 0.17, 1.0)
            bg.inputs["Strength"].default_value = float(world_strength)
    return lights


def setup_camera_framing(
    bounds: dict,
    lens: float = 85.0,
    azimuth_deg: float = 35.0,
    elevation_deg: float = 18.0,
    margin: float = 1.22,
    fstop: float | None = None,
    sensor_width: float = 36.0,
    name: str = "Camera",
):
    """Create and aim a camera that cleanly frames `bounds` with real-world lens and optional DoF."""
    _require_bpy()
    scene = bpy.context.scene
    center = bounds["center"]
    size = bounds["size"]
    dist = compute_camera_distance(
        (size.x, size.y, size.z),
        lens_mm=lens,
        sensor_width_mm=sensor_width,
        res_x=scene.render.resolution_x,
        res_y=scene.render.resolution_y,
        margin=margin,
    )
    off = spherical_offset(dist, azimuth_deg, elevation_deg)

    aim = bpy.data.objects.new(f"{name}_Aim", None)
    aim.location = center
    scene.collection.objects.link(aim)

    cam_data = bpy.data.cameras.new(name)
    cam_data.lens = float(lens)
    cam_data.sensor_width = float(sensor_width)
    cam_data.clip_start = max(0.001, dist * 0.01)
    cam_data.clip_end = max(100.0, dist * 50.0)
    if fstop is not None:
        cam_data.dof.use_dof = True
        cam_data.dof.focus_object = aim
        cam_data.dof.aperture_fstop = float(fstop)

    cam = bpy.data.objects.new(name, cam_data)
    cam.location = center + Vector(off)
    track = cam.constraints.new("TRACK_TO")
    track.target = aim
    track.track_axis = "TRACK_NEGATIVE_Z"
    track.up_axis = "UP_Y"
    scene.collection.objects.link(cam)
    scene.camera = cam
    bpy.context.view_layer.update()
    return cam, aim


# ---------------------------------------------------------------------------
# Fast AI-Photo Bridge renderer + Scene QA auditor
# ---------------------------------------------------------------------------

def render_ai_bridge_bundle(
    out_dir: str | Path,
    prefix: str = "shot",
    res: tuple[int, int] = (1200, 1600),
    samples: int = 32,
    include_clay: bool = True,
    subjects: Sequence | None = None,
    notes: str = "",
    preserve_color_settings: bool = True,
) -> dict:
    """Render fast dimension-locked structural image(s) + metadata JSON for AI product photography."""
    _require_bpy()
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    if not scene.camera:
        raise RuntimeError("No active scene.camera set before render_ai_bridge_bundle().")

    # Preserve editorial exposure/look if already configured by setup_editorial_studio()
    prev_look = scene.view_settings.look if preserve_color_settings else "Medium Contrast"
    prev_exp = float(scene.view_settings.exposure) if preserve_color_settings else 0.0
    configure_render(engine="CYCLES", samples=samples, res=res, gpu=True, denoise=True, color_look=prev_look, exposure=prev_exp)
    blockout_path = out / f"{prefix}_blockout.png"
    scene.render.filepath = str(blockout_path)
    bpy.ops.render.render(write_still=True)

    clay_path = None
    if include_clay:
        vl = bpy.context.view_layer
        prev_override = vl.material_override
        clay_mat = make_material("_AI_Bridge_Clay", preset="clay")
        vl.material_override = clay_mat
        clay_path = out / f"{prefix}_clay.png"
        scene.render.filepath = str(clay_path)
        bpy.ops.render.render(write_still=True)
        vl.material_override = prev_override

    mesh_objs = list(subjects) if subjects else [o for o in scene.objects if o.type == "MESH" and not o.hide_render]
    qa = audit_scene(mesh_objs)
    cam = scene.camera
    meta = {
        "prefix": prefix,
        "blockout_image": str(blockout_path.resolve()),
        "clay_image": str(clay_path.resolve()) if clay_path else None,
        "resolution": [scene.render.resolution_x, scene.render.resolution_y],
        "camera": {
            "lens_mm": round(float(cam.data.lens), 1),
            "sensor_width_mm": round(float(cam.data.sensor_width), 1),
            "location_m": [round(float(v), 4) for v in cam.matrix_world.translation],
            "dof_fstop": round(float(cam.data.dof.aperture_fstop), 2) if cam.data.dof.use_dof else None,
        },
        "subjects": qa["objects"],
        "qa": {"ok": qa["ok"], "warnings": qa["warnings"]},
        "notes": notes,
    }
    meta_path = out / f"{prefix}_meta.json"
    meta_path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    return meta


def audit_scene(
    objects: Sequence | None = None,
    floor_z: float = 0.0,
    expected_dims_mm: dict[str, tuple[float, float, float]] | None = None,
    ignore_names: Sequence[str] = ("Studio_Cyclorama", "Studio_Floor", "Floor", "Backdrop", "NegFill_Right", "NegFill_Front", "NegFill_TopLeft", "NegFill_BackLeft"),
) -> dict:
    """Inspect geometry dimensions, grounding, unapplied scale, and interpenetration."""
    _require_bpy()
    scene = bpy.context.scene
    bpy.context.view_layer.update()
    meshes = list(objects) if objects is not None else [o for o in scene.objects if o.type == "MESH" and not o.hide_render]
    ignore_set = {n.lower() for n in ignore_names}

    records = []
    warnings = []
    boxes: list[tuple[str, tuple[tuple[float, float, float], tuple[float, float, float]]]] = []

    for obj in meshes:
        b = world_bounds([obj])
        dims_mm = [round(b["size"].x * 1000.0, 2), round(b["size"].y * 1000.0, 2), round(b["size"].z * 1000.0, 2)]
        min_z_mm = round((b["min"].z - floor_z) * 1000.0, 2)
        sx, sy, sz = obj.scale
        non_uniform = (max(abs(sx - sy), abs(sy - sz), abs(sx - sz)) > 1e-3)
        rec = {
            "name": obj.name,
            "dims_mm": dims_mm,
            "min_z_mm": min_z_mm,
            "center_m": [round(b["center"].x, 4), round(b["center"].y, 4), round(b["center"].z, 4)],
            "verts": len(obj.data.vertices),
            "faces": len(obj.data.polygons),
            "non_uniform_scale": non_uniform,
        }
        records.append(rec)

        if non_uniform:
            warnings.append(f"{obj.name}: unapplied non-uniform scale ({sx:.3f}, {sy:.3f}, {sz:.3f}) distorts bevels/normals")
        if obj.name.lower() not in ignore_set:
            if min_z_mm < -0.5:
                warnings.append(f"{obj.name}: sinks {abs(min_z_mm):.1f} mm below floor z={floor_z}")
            boxes.append((obj.name, ((b["min"].x, b["min"].y, b["min"].z), (b["max"].x, b["max"].y, b["max"].z))))
        if expected_dims_mm and obj.name in expected_dims_mm:
            exp = expected_dims_mm[obj.name]
            for axis, got, want in zip(("X", "Y", "Z"), dims_mm, exp):
                if abs(got - want) > max(1.0, want * 0.02):
                    warnings.append(f"{obj.name}: {axis} dimension is {got} mm (expected {want} mm)")

    # Pairwise AABB overlap check among foreground subjects
    for i in range(len(boxes)):
        for j in range(i + 1, len(boxes)):
            ov = aabb_overlap_mm(boxes[i][1], boxes[j][1])
            if ov and min(ov) > 1.0:
                warnings.append(f"AABB overlap between {boxes[i][0]} and {boxes[j][0]}: {ov} mm")

    if not scene.camera:
        warnings.append("No active camera in scene")

    return {"ok": len(warnings) == 0, "objects": records, "warnings": warnings}
