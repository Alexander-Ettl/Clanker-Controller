"""Stage a real Blender session with a Clanker Controller sidebar panel built from native Blender widgets.

Run: blender --enable-event-simulate --factory-startup --window-geometry 0 0 2560 1440 --python tools/ui-atlas/hosts/blender_clanker.py
Set CLANKER_SHOT=/path.png to save the window and quit (see capture-blender.sh). Nothing here talks to a model.
"""
import os
import random
import textwrap
from math import cos, pi, sin

import bmesh
import bpy
from mathutils import Vector

PLAIN = os.environ.get("CLANKER_PLAIN") == "1"

# ---------- scene: an illustrated mushroom cottage on a mossy island ----------
for obj in list(bpy.data.objects):
    bpy.data.objects.remove(obj, do_unlink=True)

rng = random.Random(17)


def material(name, rgb, roughness=0.65):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*rgb, 1)
    shader = mat.node_tree.nodes.get('Principled BSDF')
    shader.inputs['Base Color'].default_value = mat.diffuse_color
    shader.inputs['Roughness'].default_value = roughness
    return mat


def glaze(name, shades):
    mat = material(name, shades[-1], 0.47)
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    noise = nodes.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 5.5
    noise.inputs['Detail'].default_value = 3.5
    ramp = nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].position = 0.16
    ramp.color_ramp.elements[0].color = (*shades[0], 1)
    ramp.color_ramp.elements[1].position = 0.85
    ramp.color_ramp.elements[1].color = (*shades[1], 1)
    links.new(noise.outputs['Fac'], ramp.inputs[0])
    links.new(ramp.outputs[0], nodes.get('Principled BSDF').inputs['Base Color'])
    return mat


moss = material('Moss', (0.085, 0.22, 0.13))
grass = [material('Grass', rgb) for rgb in [(0.19, 0.37, 0.13), (0.12, 0.29, 0.18), (0.29, 0.39, 0.12)]]
soil = glaze('Peat', [(0.037, 0.021, 0.027), (0.21, 0.09, 0.05)])
stone = [material('Path stone', rgb) for rgb in [(0.34, 0.29, 0.20), (0.24, 0.25, 0.20), (0.48, 0.38, 0.27)]]
cream = material('Ivory plaster', (0.83, 0.58, 0.32))
wood = material('Carved walnut', (0.14, 0.048, 0.029))
door_mat = material('Painted teal', (0.03, 0.25, 0.23))
brass = material('Brass', (0.66, 0.33, 0.065), 0.35)
glass = material('Honey glass', (0.94, 0.59, 0.16))
shader = glass.node_tree.nodes.get('Principled BSDF')
shader.inputs['Emission Color'].default_value = (1, 0.39, 0.055, 1)
shader.inputs['Emission Strength'].default_value = 1.6
flower = [material('Petals', rgb) for rgb in [(0.82, 0.23, 0.32), (0.93, 0.68, 0.36), (0.50, 0.36, 0.71)]]
base_glaze = glaze('Muted rose clay', [(0.22, 0.065, 0.07), (0.40, 0.18, 0.17)])
painted_glaze = glaze('Poppy red glaze', [(0.38, 0.025, 0.018), (0.94, 0.16, 0.052)])
freckle = material('Ivory glaze freckles', (0.95, 0.75, 0.48))


orb_meshes = {}


def orb(name, location, scale, mat, detail=2):
    key = (mat.name, detail)
    if key not in orb_meshes:
        mesh = bpy.data.meshes.new(mat.name)
        sphere = bmesh.new()
        bmesh.ops.create_icosphere(sphere, subdivisions=detail, radius=1)
        sphere.to_mesh(mesh)
        sphere.free()
        mesh.materials.append(mat)
        for poly in mesh.polygons:
            poly.use_smooth = True
        orb_meshes[key] = mesh
    obj = bpy.data.objects.new(name, orb_meshes[key])
    bpy.context.collection.objects.link(obj)
    obj.location = location
    obj.scale = scale
    return obj


def profile(name, rings, mat, wobble=0.0):
    sides = 64
    vertices = []
    for z, rx, ry in rings:
        for i in range(sides):
            angle = 2 * pi * i / sides
            ripple = 1 + wobble * (sin(3 * angle) + 0.45 * cos(7 * angle))
            vertices.append((rx * ripple * cos(angle), ry * ripple * sin(angle), z + wobble * sin(2 * angle)))
    faces = [tuple(reversed(range(sides)))]
    for start in range(0, len(vertices) - sides, sides):
        for i in range(sides):
            a, b = start + i, start + (i + 1) % sides
            faces.append((a, b, b + sides, a + sides))
    faces.append(tuple(range(len(vertices) - sides, len(vertices))))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    for poly in mesh.polygons:
        poly.use_smooth = True
    obj.modifiers.new('Soft sculpted edges', 'SUBSURF').levels = 2
    return obj


profile('Moss island', [(-0.49, 1.38, 1.10), (-0.43, 2.13, 1.72), (-0.08, 2.36, 1.91), (0.12, 2.30, 1.86), (0.22, 2.08, 1.73), (0.24, 1.62, 1.38)], soil, 0.035)
profile('Moss carpet', [(0.06, 2.25, 1.82), (0.14, 2.32, 1.89), (0.24, 2.13, 1.76), (0.28, 1.69, 1.40), (0.28, 0.15, 0.15)], moss, 0.038)
profile('Cottage stem', [(0.20, 0.74, 0.65), (0.29, 0.77, 0.66), (0.64, 0.65, 0.58), (1.16, 0.57, 0.52), (1.50, 0.65, 0.56), (1.62, 0.57, 0.47)], cream, 0.025)
profile('Pleated cap underside', [(1.29, 0.66, 0.55), (1.31, 0.95, 0.77), (1.42, 1.20, 1.02), (1.49, 1.24, 1.06), (1.54, 1.12, 0.96)], cream, 0.052)
cap = profile('Mushroom Cap', [(1.43, 1.12, 0.96), (1.48, 1.32, 1.12), (1.61, 1.35, 1.16), (1.84, 1.22, 1.03), (2.10, 0.98, 0.88), (2.35, 0.68, 0.62), (2.51, 0.34, 0.32), (2.55, 0.08, 0.08)], base_glaze, 0.058)

if not PLAIN:
    cap.data.materials[0] = painted_glaze
    # Small hand-painted dabs conform to the evaluated curved cap.
    paint_rng = random.Random(31)
    depsgraph = bpy.context.evaluated_depsgraph_get()
    surface = cap.evaluated_get(depsgraph)
    for i in range(34):
        angle = i * 2.39996 + paint_rng.uniform(-0.18, 0.18)
        radius = 1.22 * ((i + 0.65) / 34) ** 0.5
        hit, location, normal, _ = surface.ray_cast(Vector((radius * cos(angle), 0.86 * radius * sin(angle), 3)), Vector((0, 0, -1)))
        if hit:
            size = paint_rng.uniform(0.043, 0.109)
            spot = orb('Glaze freckle', location - 0.007 * normal, (size, size * paint_rng.uniform(0.58, 0.94), 0.018), freckle)
            spot.rotation_euler = normal.to_track_quat('Z', 'Y').to_euler()
            spot.parent = cap


def window(name, location, angle, size):
    # The discs face away from the stem, with raised framing and a glowing inset.
    center = Vector(location)
    normal = Vector((cos(angle), sin(angle), 0))
    for label, offset, radius, mat in [('frame', 0, 1, wood), ('glass', 0.029, 0.77, glass), ('crossbar', 0.056, 0.78, wood)]:
        scale = (size * radius, size * radius, 0.046) if label != 'crossbar' else (size * radius, 0.016, 0.014)
        obj = orb(f'{name} {label}', center + offset * normal, scale, mat, 3)
        obj.rotation_euler = normal.to_track_quat('Z', 'Y').to_euler()


for label, loc, scale, mat in [
    ('Arched door frame', (0.00, -0.557, 0.62), (0.267, 0.145, 0.414), wood),
    ('Painted cottage door', (0.00, -0.655, 0.63), (0.207, 0.075, 0.332), door_mat),
    ('Door latch', (-0.114, -0.722, 0.63), (0.032, 0.022, 0.032), brass),
    ('Doorstep', (0.015, -0.76, 0.304), (0.37, 0.24, 0.085), stone[0]),
]:
    orb(label, loc, scale, mat, 3)
window('Door porthole', (0, -0.727, 0.79), -pi / 2, 0.105)
window('Side window', (0.493, -0.40, 0.96), -0.65, 0.171)
window('High window', (-0.40, -0.429, 1.14), -2.2, 0.116)

for x, y, size in [(-0.02, -0.94, 0.21), (0.10, -1.17, 0.19), (0.30, -1.34, 0.21), (0.53, -1.48, 0.23), (0.76, -1.59, 0.19)]:
    slab = orb('Cobblestone path', (x, y, 0.268), (size, size * 0.63, 0.070), rng.choice(stone))
    slab.rotation_euler.z = rng.uniform(-0.65, 0.65)

for i in range(40):
    angle = i * 2.39996
    radius = rng.uniform(1.14, 2.0)
    x, y = radius * cos(angle), 0.78 * radius * sin(angle)
    if -0.35 < x < 1.06 and y < -0.79:
        continue
    height = rng.uniform(0.07, 0.19)
    mound = orb('Moss tuft', (x, y, 0.218), (height * 1.22, height * 0.81, height * 0.62), rng.choice(grass))
    mound.rotation_euler.z = angle

for x, y, height, petal in [(-0.83, -0.83, 0.36, 0), (-1.16, -0.55, 0.48, 1), (-1.35, -0.62, 0.29, 0),
                              (1.29, -0.65, 0.32, 0), (1.54, -0.30, 0.42, 2), (1.35, -0.38, 0.26, 1),
                              (-0.98, 0.41, 0.33, 2), (1.53, 0.39, 0.38, 1)]:
    orb('Flower stem', (x, y, 0.23 + height / 2), (0.016, 0.016, height / 2), grass[0])
    for i in range(5):
        angle = i * 2 * pi / 5
        orb('Petal', (x + 0.065 * cos(angle), y + 0.065 * sin(angle), 0.23 + height), (0.053, 0.052, 0.031), flower[petal])
    orb('Pollen', (x, y, 0.253 + height), (0.045, 0.045, 0.035), brass)

for x, y, size in [(-1.62, 0.22, .18), (-1.50, 0.37, .12), (1.48, 0.59, .21), (1.63, 0.49, .13), (-0.71, -1.33, .12)]:
    orb('Small mushroom stalk', (x, y, 0.24 + size * 0.55), (size * 0.25, size * 0.25, size * 0.65), cream)
    orb('Small mushroom cap', (x, y, 0.24 + size * 1.1), (size, size * 0.88, size * 0.50), base_glaze)

# Group the hand-built dressing so the selected roof stays easy to find in the Outliner.
dressing = bpy.data.collections.new('Garden and cottage')
bpy.context.scene.collection.children.link(dressing)
for obj in list(bpy.context.collection.objects):
    if obj == cap or obj.parent == cap:
        continue
    bpy.context.collection.objects.unlink(obj)
    dressing.objects.link(obj)

scene = bpy.context.scene
scene.render.engine = 'BLENDER_EEVEE'
environment = scene.world.node_tree.nodes.get('Background')
environment.inputs['Color'].default_value = (0.045, 0.073, 0.085, 1)
environment.inputs['Strength'].default_value = 0.65
lighting = bpy.data.collections.new('Studio lights')
scene.collection.children.link(lighting)
for name, location, power, color, size in [
    ('Warm key', (1.1, -4.0, 5.2), 530, (1.0, 0.84, 0.72), 4.0),
    ('Sky fill', (4.4, -1.7, 2.9), 320, (0.72, 0.86, 1.0), 4.5),
    ('Warm rim', (-2.0, 3.1, 4.4), 575, (1.0, 0.77, 0.53), 3.2),
]:
    lamp = bpy.data.lights.new(name, 'AREA')
    lamp.energy = power
    lamp.color = color
    lamp.size = size
    obj = bpy.data.objects.new(name, lamp)
    lighting.objects.link(obj)
    obj.location = location
    obj.rotation_euler = (Vector((0, 0, 1)) - obj.location).to_track_quat('-Z', 'Y').to_euler()

bpy.ops.object.select_all(action='DESELECT')
bpy.context.view_layer.objects.active = cap
cap.select_set(True)

# ---------- the add-on: a Clanker tab in the 3D viewport sidebar ----------
class CLANKER_PG(bpy.types.PropertyGroup):
    prompt: bpy.props.StringProperty(name="", default="Try a softer glaze on the small caps")
    model: bpy.props.EnumProperty(name="", items=[("sonnet", "Claude Sonnet 5.5", ""), ("gpt", "GPT-6.1", ""), ("gemini", "Gemini 3.8 Flash", "")])
    views: bpy.props.BoolProperty(name="Attach viewport captures", default=True)
    nondestructive: bpy.props.BoolProperty(name="Keep original material", default=True)
    detail: bpy.props.IntProperty(name="Detail", default=3, min=1, max=5)

def wrapped(layout, text, width=37, icon='NONE', active=True):
    col = layout.column(align=True); col.active = active; col.scale_y = 0.82
    for i, line in enumerate(textwrap.wrap(text, width)):
        col.label(text=line, icon=icon if i == 0 else 'BLANK1' if icon != 'NONE' else 'NONE')

class CLANKER_OT_noop(bpy.types.Operator):
    bl_idname = "clanker.noop"; bl_label = "Clanker"
    def execute(self, context): return {'FINISHED'}

class CLANKER_PT_chat(bpy.types.Panel):
    bl_space_type = 'VIEW_3D'; bl_region_type = 'UI'; bl_category = "Clanker"; bl_label = "Clanker Controller"
    def draw_header(self, context):
        self.layout.label(icon='OUTLINER_OB_ARMATURE')
    def draw(self, context):
        p = context.scene.clanker; L = self.layout
        row = L.row(align=True); row.prop(p, "model", icon='LIGHT_SUN'); row.operator("clanker.noop", text="", icon='FILE_NEW')
        box = L.box(); box.label(text="You", icon='USER')
        wrapped(box, "Give the cottage a storybook roof. Try poppy red with ivory freckles, and keep the garden as it is.")
        box = L.box(); box.label(text="Claude Sonnet 5.5", icon='LIGHT_SUN')
        wrapped(box, "I gave the cap a poppy-red glaze and scattered ivory dabs along its curve.")
        wrapped(box, "I kept the rose clay material so you can compare the two looks.")
        r = box.row(align=True); r.operator("clanker.noop", text="Keep glaze", icon='CHECKMARK'); r.operator("clanker.noop", text="Compare", icon='MATERIAL')

class CLANKER_PT_context(bpy.types.Panel):
    bl_space_type = 'VIEW_3D'; bl_region_type = 'UI'; bl_category = "Clanker"; bl_label = "Pointing at"; bl_parent_id = "CLANKER_PT_chat"
    def draw(self, context):
        p = context.scene.clanker; L = self.layout
        col = L.column(align=True)
        col.label(text="Mushroom Cap · 1 object", icon='FACESEL')
        col.label(text="Material: Poppy red glaze", icon='BLANK1')
        col.label(text="Capture: perspective viewport", icon='IMAGE_DATA')
        L.prop(p, "views"); L.prop(p, "nondestructive"); L.prop(p, "detail", slider=True)

class CLANKER_PT_compose(bpy.types.Panel):
    bl_space_type = 'VIEW_3D'; bl_region_type = 'UI'; bl_category = "Clanker"; bl_label = "Ask"; bl_parent_id = "CLANKER_PT_chat"
    def draw(self, context):
        p = context.scene.clanker; L = self.layout
        L.prop(p, "prompt", icon='GREASEPENCIL')
        r = L.row(align=True); r.scale_y = 1.3
        r.operator("clanker.noop", text="Send", icon='PLAY'); r.operator("clanker.noop", text="", icon='REC')

if not PLAIN:
    for cls in (CLANKER_PG, CLANKER_OT_noop, CLANKER_PT_chat, CLANKER_PT_context, CLANKER_PT_compose):
        bpy.utils.register_class(cls)
    bpy.types.Scene.clanker = bpy.props.PointerProperty(type=CLANKER_PG)

# ---------- UI layout: sidebar open on the Clanker tab, framed viewport, readable scale ----------
bpy.context.preferences.view.ui_scale = 1.35
bpy.context.preferences.view.show_splash = False

def stage():
    win = bpy.context.window_manager.windows[0]
    for area in win.screen.areas:
        if area.type != 'VIEW_3D':
            continue
        space = area.spaces.active
        space.show_region_ui = True
        space.shading.type = 'RENDERED'
        space.overlay.show_overlays = False
        r3d = space.region_3d
        r3d.view_rotation = Vector((4.8, -9, 5.1)).to_track_quat('Z', 'Y')
        r3d.view_location = Vector((0.26, 0.0, 1.02))
        r3d.view_distance = 6.65
        r3d.view_perspective = 'PERSP'
    for area in win.screen.areas:
        if area.type == 'PROPERTIES':
            area.spaces.active.context = 'MATERIAL'
    return None

def ui_region():
    win = bpy.context.window_manager.windows[0]
    for area in win.screen.areas:
        if area.type == 'VIEW_3D':
            for region in area.regions:
                if region.type == 'UI': return win, region
    return win, None

# Needs --enable-event-simulate: drag the sidebar wider, then click its "Clanker" tab.
_steps = []
def simulate():
    win, region = ui_region()
    if region is None or not hasattr(win, "event_simulate"): return None
    if not _steps:
        edge_x, mid_y = region.x + 9, region.y + region.height // 2
        target = int(os.environ.get("CLANKER_SIDEBAR_W", "560"))
        _steps.extend([
            ('MOUSEMOVE', 'NOTHING', edge_x, mid_y), ('LEFTMOUSE', 'PRESS', edge_x, mid_y),
            ('MOUSEMOVE', 'NOTHING', edge_x - 80, mid_y), ('MOUSEMOVE', 'NOTHING', region.x + region.width - target, mid_y),
            ('LEFTMOUSE', 'RELEASE', region.x + region.width - target, mid_y), 'TAB'])
    step = _steps.pop(0)
    if step == 'TAB':
        if PLAIN: return None
        win, region = ui_region()
        # Tabs run down the region's right edge; ours is registered last, below Item, Tool, View and Animation.
        tx = region.x + region.width - 12
        ty = region.y + region.height - int(os.environ.get("CLANKER_TAB_Y", "313"))
        for ev in (('MOUSEMOVE', 'NOTHING', tx, ty), ('LEFTMOUSE', 'PRESS', tx, ty), ('LEFTMOUSE', 'RELEASE', tx, ty), ('MOUSEMOVE', 'NOTHING', region.x - 400, region.y + 300)):
            win.event_simulate(type=ev[0], value=ev[1], x=ev[2], y=ev[3])
        return None
    win.event_simulate(type=step[0], value=step[1], x=step[2], y=step[3])
    return 0.15

bpy.app.timers.register(stage, first_interval=1.0)
bpy.app.timers.register(simulate, first_interval=3.0)

# ---------- optional self-capture: CLANKER_SHOT=/path.png makes Blender save its own window and quit ----------
_shot = os.environ.get("CLANKER_SHOT")
if _shot:
    def _capture():
        win = bpy.context.window_manager.windows[0]
        with bpy.context.temp_override(window=win, screen=win.screen, area=win.screen.areas[0]):
            bpy.ops.screen.screenshot(filepath=_shot, check_existing=False)
        bpy.ops.wm.quit_blender()
        return None
    bpy.app.timers.register(_capture, first_interval=float(os.environ.get("CLANKER_SHOT_DELAY", "8")))
