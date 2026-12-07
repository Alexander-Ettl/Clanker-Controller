---
name: blender
description: Build, stage, and render industrial design products, characters, and 3D scenes in Blender (4.x and 5.x), download CC0/free 3D models, PBR materials, and HDRIs (Poly Haven, ambientCG, Sketchfab, Poly Pizza), and run the Blender-to-AI product photography workflow with geometry checks (Gemini Nano Banana, OpenAI gpt-image-1, Google Flow gflow, or image-generator). Works headless via blender -b or live via blender-mcp.
metadata:
  author: Clanker Controller
---

# Blender 3D, Asset Kitbashing & AI Product Photography

Build scenes with **real-world metric dimensions (1 Blender unit = 1 m)**, visually inspect every milestone render, and choose the right tool for each part: download photorealistic props/materials/HDRIs instead of reinventing them, model bespoke industrial products and stylized characters with clean non-destructive modifier stacks, and use either **Cycles** for physically exact renders or the **Blender-to-AI Photo Bridge** to evaluate a photographic finish against the measured render.

## Pick the workflow

| Goal | Start here | Reference |
|---|---|---|
| Download ready-made 3D models, PBR textures, or HDRIs | `python3 -I scripts/asset-fetch.py search ...` then `download ...` | [Assets & kitbashing](#1-download-ready-made-models-materials--hdris) |
| Model an industrial design product or render CAD (STEP/GLB/STL) | Real-world mm parameters + `blender_kit` bevel/CMF/studio | [reference/industrial-design.md](reference/industrial-design.md) |
| Build a character or full 3D environment/scene | Macro blockout -> real ergonomic scale -> kitbash + lighting | [reference/characters-and-scenes.md](reference/characters-and-scenes.md) |
| Studio lighting, AgX color, Cycles/EEVEE finals, turntables | Draft fast -> inspect -> Cycles + OIDN final | [reference/lighting-materials-render.md](reference/lighting-materials-render.md) |
| **AI product photography using measured geometry** | Model at real mm -> `render_ai_bridge_bundle()` -> `scripts/ai-photo.py` | [reference/photo-ai-bridge.md](reference/photo-ai-bridge.md) |

Pair with `cad-design` when designing a manufacturable mechanical enclosure from scratch (Dieter Rams review, DFM clearances, wall thickness), then bring the exported GLB/STL into this skill for lookdev, staging, and rendering.

## Runtime: Headless CLI or Live `blender-mcp`

Check Blender once at the start (`blender --version`; Blender 4.2+ and 5.0+ are both supported).

- **Default (zero setup, reproducible):** Write a self-contained scene script (e.g. `scene.py`) that imports `scripts/blender_kit.py` and run it headless:
  ```bash
  blender --background --python scene.py
  ```
  Always pass `-b` / `--background` and start scripts with `bk.reset_scene()` so user startup files never pollute renders. Save a `.blend` (`bpy.ops.wm.save_as_mainfile(filepath=...)`) whenever the user may open or tweak the scene in Blender's GUI.
- **Live `blender-mcp` (when connected):** Call `get_scene_info` first, import `blender_kit.py` inside `execute_blender_code`, keep edits in small chunks, and verify with `get_viewport_screenshot` or a render.

## 1. Download ready-made models, materials & HDRIs

Use `scripts/asset-fetch.py` (Python 3 stdlib only; paths relative to this skill folder). Every download logs license & author to `<out>/ATTRIBUTIONS.md` and `<out>/manifest.json`.

```bash
# Search across Poly Haven (CC0), ambientCG (CC0), Sketchfab, and Poly Pizza
python3 -I scripts/asset-fetch.py search "walnut chair" --type model --limit 8
python3 -I scripts/asset-fetch.py search "studio" --type hdri --source polyhaven
python3 -I scripts/asset-fetch.py search "brushed metal" --type material --source ambientcg

# Download (Poly Haven models automatically fetch all textures + .bin include files)
python3 -I scripts/asset-fetch.py download polyhaven:ArmChair_01 --res 2k --format gltf --out ./assets
python3 -I scripts/asset-fetch.py download polyhaven:studio_small_09 --res 2k --format exr --out ./assets
python3 -I scripts/asset-fetch.py download ambientcg:Wood099 --res 2k --out ./assets
python3 -I scripts/asset-fetch.py download sketchfab:<uid> --out ./assets   # needs SKETCHFAB_API_TOKEN
```

Source selection rule:
- **Poly Haven** (no key, CC0): first choice for photorealistic hero props, furniture, studio/outdoor HDRIs, and PBR textures.
- **ambientCG** (no key, CC0): huge library of seamless PBR materials (`Material`), HDRIs, and 3D models.
- **Sketchfab** (search needs no key; download uses free `SKETCHFAB_API_TOKEN`): huge catalog of specific props, vehicles, and characters — always check license & polycount before importing.
- **Poly Pizza** (free `POLY_PIZZA_API_KEY`): lightweight stylized/low-poly CC0/CC-BY GLBs.

## 2. Core scene script (`scripts/blender_kit.py`)

Import `blender_kit.py` so every script automatically handles Blender 4.x vs 5.x differences (`BLENDER_EEVEE` vs `BLENDER_EEVEE_NEXT`, AgX look names, GPU->CPU fallback, Principled BSDF v2 sockets):

```python
import sys
from pathlib import Path
import bpy

SKILL_SCRIPTS = Path("<path-to-blender-skill>/scripts")
sys.path.insert(0, str(SKILL_SCRIPTS))
import blender_kit as bk

bk.reset_scene()
bk.configure_render(engine="CYCLES", samples=48, res=(1280, 960), color_look="Medium High Contrast")

# Import a downloaded model or CAD export at real height, grounded on z = 0
chair = bk.import_asset("./assets/polyhaven_ArmChair_01/ArmChair_01_2k.gltf", target_height=0.82, ground=True)

# One-call Pinterest / LeManoosh editorial studio (zero spotlight cones, negative-fill contrast, 4:5 telephoto crop)
# Styles: 'daylight_editorial' | 'keyshot_clean' | 'obsidian_macro' | 'warm_tabletop'
bk.setup_editorial_studio(chair["bounds"], style="daylight_editorial", lens=115.0, margin=1.15, fstop=None, res=(1200, 1600), samples=96)

# Always audit dimensions, grounding, scale, and overlaps before final render
report = bk.audit_scene(chair["meshes"])
print(report)

bpy.context.scene.render.filepath = str(Path("./renders/hero.png").resolve())
bpy.ops.render.render(write_still=True)
bpy.ops.wm.save_as_mainfile(filepath=str(Path("./scene.blend").resolve()))
```

## 3. Blender -> AI Product Photography

When the user supplies a preferred image, compare it with a native render at the
same crop before the AI pass. Check silhouette and transitions first, then key
light direction, shadow depth, highlight roll-off, and material separation.
Fix the scene until the native image holds up as a product photograph. Use an
AI pass for photographic finishing if requested or if it improves the native
image. Review both side by side for visual quality and align their silhouettes
for geometry drift. Use the 3D scene as the dimensional source.

When the user wants a **photorealistic commercial or lifestyle photo** with exact product proportions, scale against nearby objects (a hand, desk, mug, table), and camera perspective — without spending hours authoring complex environments or waiting on 512-sample raytracing:

1. **Model or import at exact real dimensions** (use `bk.mm(...)` / `bk.cm(...)`). Place real-scale context props (tabletop, downloaded mug/book/plant) and set the true commercial camera lens (`50mm` lifestyle, `85mm`–`105mm` hero product).
2. **Assign distinct, material-hinting base colors** (dark matte aluminum, warm walnut, tinted glass) and **set the real key light direction** so shadows, reflections, and refraction cues guide the AI accurately.
3. **Render the fast bridge bundle** (takes a few seconds at 32 samples, preserving editorial studio exposure and `3:4` portrait crop—universally supported across all AI image generators):
   ```python
   meta = bk.render_ai_bridge_bundle("./renders/bridge", prefix="hero", res=(1200, 1600), samples=32, include_clay=True)
   ```
   Open `hero_blockout.png` and verify framing, proportions, tactile detail, and `meta["qa"]` before calling any image generator.
4. **Hand off to an AI image generator** with `scripts/ai-photo.py` using an editorial `--style` preset (`daylight-editorial`, `obsidian-macro`, `warm-tabletop`, `tactile-minimal`, `translucent-tech`) — auto-selects `GEMINI_API_KEY` Nano Banana -> `OPENAI_API_KEY` `gpt-image-1` -> installed `gflow` -> `dry-run` prompt-pack for Antigravity `image-generator` or web UI:
   ```bash
   python3 -I scripts/ai-photo.py generate \
     --ref ./renders/bridge/hero_blockout.png \
     --meta ./renders/bridge/hero_meta.json \
     --style daylight-editorial \
     --prompt "Bead-blasted 6061 raw aluminum chassis, fine CNC-fluted chalk-white encoder dial, matte international orange accent knob, restrained warm amber under-dial halo." \
     --out ./renders/hero_photo.png --provider auto
   ```
   If the user has a real product photo or logo, pass it as a second `--ref` and label both with `--ref-role`.
5. **Verify proportions against the 3D render** (`ai-photo.py compare --before hero_blockout.png --after hero_photo.png --out compare.png --overlay overlay.png`). Open both images; reject and tighten the prompt if silhouette, scale, or label geometry drifted.

Full guide, prompt recipes, and multi-ref patterns: [reference/photo-ai-bridge.md](reference/photo-ai-bridge.md).

## 4. Mandatory QA & visual review loop (never skip)

1. **Numeric QA (`bk.audit_scene`)**: confirm real-world bounding boxes in mm, zero floating or sinking parts (`min_z_mm ≈ 0`), no unapplied non-uniform scales (they warp bevels and normals), and no unintended AABB interpenetrations.
2. **Fast draft before final**: inspect a fast low-sample Cycles (24–32 samples) or EEVEE draft first. Open the rendered PNG and check silhouette, framing margin, contact shadows, blown highlights, and material readability.
3. **Fix defects in order**: geometry & scale -> grounding & framing -> lighting & contrast -> materials & micro-texture -> final samples.
4. **Deliver**: share the tightly cropped hero image (and before/after comparison for AI-bridge shots), file paths (`.blend`, `.py`, `.png`, `ATTRIBUTIONS.md`), exact dimensions in mm, render settings, and any unverified assumptions.
