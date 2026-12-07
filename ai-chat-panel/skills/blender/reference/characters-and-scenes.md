# Characters & 3D Scenes in Blender

## Part A: Characters — choose the right build strategy

Code-generated `bpy` scripts excel at stylized, geometric, and hard-surface characters, and fail badly at trying to assemble realistic human faces out of primitive spheres and cubes. Pick the right path immediately:

| Character type | Best strategy | Why |
|---|---|---|
| **Stylized / mascot / toy / chibi / low-poly / robot / mech** | Build procedurally in `bpy` with clean Subsurf/Bevel/Mirror stacks or Metaballs -> Voxel Remesh | Clean proportions, readable silhouette, deliberate design language |
| **Realistic human / anatomical figure / lifestyle hand** | Download/import a proper base mesh (Sketchfab CC0/CC-BY, Mixamo FBX, MakeHuman/MPFB2, Poly Haven) OR use a proportionate mannequin blockout + the **AI Photo Bridge** | Avoids uncanny primitive faces; preserves real human ergonomics and scale |

### Rules for great stylized & robot characters in `bpy`
1. **Proportion sheet first** (in metres):
   - Chibi / vinyl toy: 2.0–2.5 heads tall (head = 40–45% of total height, crisp simple eyes, smooth matte-satin vinyl shaders).
   - Stylized hero / animated character: 5.5–6.5 heads tall.
   - Realistic human reference: 1.72–1.78 m tall (7.5–8 heads; shoulder width ~0.44 m; eye level ~1.62 m; seated desk height 0.75 m).
2. **Symmetry & clean mirroring**: build half the limbs/accessories and apply a `MIRROR` modifier across X so spacing and angles are exact.
3. **Shape hierarchy (Big -> Medium -> Small)**:
   - Big: torso, head, limbs establish an unmistakable silhouette in pure black.
   - Medium: collar, visor, jacket lapels, joints, shoes.
   - Small: fasteners, pupils with glossy cornea highlights (`Roughness 0.02`, `Coat 1.0`), seams, emblems.
4. **Pose for life (never leave a final render in T-pose)**: slight contrapposto hip/shoulder counter-tilt (`3°–6°`), relaxed fingers, head turned `8°–15°` toward camera, feet firmly grounded at `z = 0`.
5. **Skin & character shaders**: for stylized skin/vinyl, add subtle `Subsurface Weight` (`0.15–0.35`, warm reddish `Subsurface Radius (1.0, 0.35, 0.2)`) and `Roughness 0.40–0.52` so ears and cheeks softly catch rim light instead of looking like chalk.

---

## Part B: Full 3D Scenes (Interiors, Environments, Product Sets)

Build every scene from **macro to micro** with real ergonomic measurements so nothing feels miniature or oversized.

### 1. Real-world architectural & prop scale reference
| Element | Real dimension |
|---|---|
| Ceiling height (residential / studio) | `2.60 – 3.00 m` |
| Standard doorway | `0.90 m W × 2.10 m H` |
| Dining / work desk height | `0.74 – 0.76 m` (top thickness `25–40 mm`) |
| Kitchen counter height | `0.90 m` (`0.60 m` deep) |
| Chair seat height | `0.45 m` |
| Coffee mug / smartphone / 14" laptop | `82×95 mm` / `72×147×8 mm` / `312×221×15 mm` |
| Standard wine / skincare bottle | `75×300 mm` / `48×145 mm` |

### 2. Kitbashing workflow (fast + photorealistic)
Never model background chairs, potted plants, books, or wood grain from primitives when CC0 scans exist:
1. **Block out architecture & hero camera first** (floor, walls, window openings, table, hero placeholder). Render a 5-second draft to lock framing and camera height.
2. **Fetch background props, materials & HDRI** with `scripts/asset-fetch.py` (Poly Haven models + ambientCG surface materials + Poly Haven HDRI).
3. **Import and ground every asset** via `bk.import_asset(..., ground=True)` or `bk.stack_on_top(prop, table)`. Never eyeball `z` coordinates—tiny 3 mm floating gaps ruin photorealism immediately.
4. **Apply PBR textures with real texel scale**: use `bk.make_pbr_from_folder(..., uv_scale=...)` and ensure wood grain runs along the long axis of planks/tabletops.

### 3. Depth layering & visual storytelling
- **Foreground**: subtle framing element (edge of a tray, leaf, tabletop edge) slightly softened by shallow DoF (`f/2.8–f/4`).
- **Midground**: hero subject on a rule-of-thirds intersection, highest contrast and sharpest focus.
- **Background**: architectural surface (plaster wall, window blinds, bookshelf) 1.5–4 m behind the subject so natural light falloff and bokeh separate the hero cleanly.
- **Imperfection breaks CG stiffness**: rotate casual props (books, mugs, cushions) by `4°–18°` off-axis instead of aligning everything to 0°/90°.

### 4. Scene QA before final render
Run `bk.audit_scene()` and verify:
- Every grounded object has `min_z_mm` within `±0.5 mm` of its floor or support surface.
- Zero unintentional AABB overlaps (`warnings` empty or explained for intentionally nested parts).
- Camera focal length matches scene scale: `24–35 mm` for architecture/rooms, `50 mm` for editorial/tabletop scenes, `85–105 mm` for hero products & portraits.
- No lights accidentally placed inside a wall or clipping through geometry.
