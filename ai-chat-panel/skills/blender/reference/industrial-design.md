# Industrial Design Modeling & CAD Rendering in Blender

A product render looks designed—not "AI box with random fillets"—when its geometry follows real dimensions, a coherent radius family, real part seams, and calibrated Color-Material-Finish (CMF).

## 1. Before modeling: write the 5-number spec

Always define top-level metric parameters at the top of the Python script (using `bk.mm(...)`):
- **Envelope**: exact `W x D x H` in mm (e.g. `W = bk.mm(84)`, `D = bk.mm(84)`, `H = bk.mm(165)`).
- **Radius family** (3 or fewer distinct radii):
  - `R_OUT`: primary body corner radius (8–15% of shortest side for friendly consumer goods; 2–4% for technical/precision tools).
  - `R_EDGE`: secondary chamfer or bevel (0.5–2.0 mm). Never leave razor-sharp 0 mm edges on machined/molded parts—even a `0.4 mm` bevel catches specular light and sells realism.
- **Shadow line / parting seam**: `0.5–1.5 mm` wide and deep where two housings meet. Real products are assemblies, never one seamless blob.
- **CMF palette**: 1 neutral base material + 1 contrasting trim + at most 1 accent on the primary interaction point (button, dial, collar).

## 2. Hard-surface modeling rules in `bpy` (Pinterest / LeManoosh tactile standard)

Never deliver bare smooth cylinders or sharp boxes. Iconic industrial design renders (LeManoosh, Braun, Teenage Engineering) read as real manufactured hardware because of **tactile secondary geometry**:

1. **Macro silhouette first, tactile detail second**: build main chassis (`bk.make_rounded_box`) -> establish stance/feet (`1–2 mm` lift for hairline contact shadow) -> cut countersunk dial wells & parting-line shadow seams (`0.8–1.5 mm` gap) -> build fluted/knurled dials (`bk.make_fluted_dial`) & underlit acrylic halos (`bk.make_glow_ring`) -> add recessed micro-fasteners (`bk.make_micro_screw`), pill-shaped USB-C ports, and `0.8 mm` micro-drilled LED pips.
2. **Non-destructive modifier stack** (in exact order):
   - `BOOLEAN` (countersunk wells, ports, parting-line grooves) -> `BEVEL` (angle limit `30°–35°`, 3–5 segments, `use_clamp_overlap = True`) -> `WEIGHTED_NORMAL` (`keep_sharp = True`) + smooth shading.
   - Use `bk.add_bevel(obj, width=bk.mm(1.2), segments=4)` so bevels and normals stay clean across Blender 4.x and 5.x.
3. **Real 3D knurling & fluting**: never fake a smooth knob with a noisy bump map. Call `bk.make_fluted_dial(name, radius, height, flutes=48..72, flute_depth=bk.mm(0.6..0.9), chamfer=bk.mm(1.2))` so telephoto studio light catches every vertical rib cleanly.
4. **Apply scale before beveling**: non-uniform `obj.scale` stretches bevel widths asymmetrically. Construct geometry at exact dimensions in `bmesh` (or apply scale `bpy.ops.object.transform_apply(scale=True)`) before adding modifiers.
5. **High-segment curved silhouettes**: use 64–96 vertices on hero cylinders/circles so close-up 110–135 mm macro shots show zero polygonal faceting.
6. **SubD organic products** (mice, earbuds, kettles, handles): model a clean quad cage with `bmesh`, use `bk.add_subsurf(obj, levels=2, render_levels=3)` and edge creases for crisp character lines.

## 3. Importing CAD models (STEP, GLB, STL, 3MF)

- Prefer **GLB/GLTF** (preserves assembly hierarchy, smooth normals, and per-part materials) or fine-tessellated **STL/OBJ** (`0.02 mm` chord tolerance, `5°` angle tolerance for hand-sized parts).
- For STEP files: convert with `cad step export part.step part.glb --tolerance 0.02 --angle 5` (if `cad` is installed) or FreeCAD/cadquery before importing into Blender.
- After `bk.import_asset(...)`:
  - Check `dims_mm` in `bk.audit_scene()` — STL files are often authored in millimetres while Blender expects metres (`scale = 0.001` if a 100 mm part imports as 100 m!).
  - Apply smooth shading + `WEIGHTED_NORMAL` on faceted STL imports if normals look blocky.
  - Keep CAD faces separated by finish (housing, grip, glass, lens, fastener) so each receives its own calibrated CMF material.

## 4. Calibrated CMF stories & materials

Never leave raw default Principled BSDF plastic on every part. Start from `bk.make_material(..., micro_bump=0.025..0.05)` presets (which also break up roughness microscopically):

**Proven Pinterest / LeManoosh CMF palettes (pick ONE, never mix 5 colors):**
- **Braun / Teenage Engineering**: `raw_aluminum` or `gunmetal_anodized` chassis + `matte_chalk` hero dial + `international_orange` secondary accent knob + dark `soft_touch_rubber` collar.
- **Obsidian Audio Hardware**: `obsidian_anodized` body + `machined_silver` bevel ring or `gunmetal_anodized` fluted dial + restrained warm amber `make_glow_ring` under-dial halo.
- **Scandinavian Tactile Minimal**: `sage_olive` or `stone_putty` matte powder coat + `matte_chalk` trim + single tiny orange index pip.
- **Translucent Lab Tech**: `frosted_polycarb` outer shell revealing dark internal chassis ribs + `raw_aluminum` fasteners.

| Preset / Finish | Metallic | Roughness | Extra |
|---|---|---|---|
| `raw_aluminum` / `gunmetal_anodized` | `0.92–0.94` | `0.30–0.34` | Subtle `Coat 0.06–0.08`, `micro_bump=0.03` (glass-bead blast) |
| `obsidian_anodized` | `0.88` | `0.36` | `Coat 0.10`, linear albedo `0.055` (never pure `0.0`) |
| `machined_silver` / `brushed_steel` | `1.0` | `0.18–0.24` | `Anisotropic 0.65–0.72` for radial lathe / linear brush sheen |
| `matte_chalk` / `stone_putty` / `sage_olive` | `0.0` | `0.46–0.56` | `IOR 1.49`, `micro_bump=0.03` (fine mold-spark texture) |
| `international_orange` | `0.08` | `0.36` | `Coat 0.14`, restrained accent on ONE primary/secondary control |
| `frosted_polycarb` / `smoked_glass` | `0.0` | `0.04–0.28` | `Transmission 0.88–1.0`, `IOR 1.52–1.58` |

Avoid pure black `(0, 0, 0)` (crushes all bevel highlights) and pure white `(1, 1, 1)` (clips under studio lights; use `0.78–0.86` linear).

## 5. Pinterest-grade framing & studio lighting

- **Zero spotlight cones**: never aim a narrow area light down onto a small floor (it creates an amateur grey spotlight pool). Use `bk.setup_editorial_studio(bounds, style=...)`:
  - `daylight_editorial`: Uniform pale warm-grey plaster floor, wide-angle diffused sun key (`16°` softness = long, velvety directional shadow), overhead scrim, and **off-camera black negative-fill flags** so silver/gunmetal aluminum gets crisp dark specular roll-off.
  - `keyshot_clean`: Seamless neutral studio grey via Cycles shadow-catcher floor + negative-fill strips.
  - `obsidian_macro`: Matte charcoal floor + long sweeping strip softbox reflections for dark anodized hardware close-ups.
  - `warm_tabletop`: Matte architectural stone surface with grazing afternoon window sunlight (`6.5°` soft shadow edge).
- **Bold portrait framing**: Use `4:5` (`1200×1500`) or `1:1` (`1200×1200`) with a telephoto **`105 mm – 135 mm`** lens (`margin=1.10–1.20` so the product commands **65–80%** of the frame). Keep **`fstop=None` (focus-stacked studio sharpness) or `f/9–f/11`** on tabletop products—at `30 cm` camera distance, `f/2.8–f/4` blurs corners, screws, and secondary knobs.
- **Editorial camera angles**: Front-left 3/4 hero (`azimuth -32°..38°`, `elevation 20°–35°`), dramatic low-profile rim (`elevation 8°–16°`), or tight diagonal macro crop focused squarely on a fluted dial and its chamfered well.

## 6. Design review gate

Before delivering a bespoke industrial design render, check:
- Does the silhouette read cleanly at thumbnail size?
- Are all parting lines, feet, ports, and buttons grounded with real clearances?
- Do specular highlights trace smooth bevels without shading pinches?
- If the part will be manufactured, cross-check against `cad-design` (`reference/dfm-quick.md` and `reference/ergonomics.md`).
