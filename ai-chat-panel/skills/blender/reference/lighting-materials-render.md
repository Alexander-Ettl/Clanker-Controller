# Lighting, Materials, Color Management & Rendering (Blender 4.x & 5.x)

## 1. Blender 4.x vs 5.x compatibility rules

Always prefer `scripts/blender_kit.py` helpers, which handle these breaking differences automatically:

| Area | Blender 4.2 – 4.5 | Blender 5.0+ | Safe pattern |
|---|---|---|---|
| EEVEE engine id | `BLENDER_EEVEE_NEXT` | `BLENDER_EEVEE` | `bk.configure_render(engine="EEVEE")` |
| AgX look names | `'AgX - Medium High Contrast'`, `'AgX - Punchy'` | `'Medium High Contrast'`, `'High Contrast'` | `bk.resolve_look_name(...)` / `bk.configure_render(color_look=...)` |
| `Material.use_nodes` | Required | Always enabled (deprecated for 6.0) | Check `if not mat.use_nodes: mat.use_nodes = True` |
| Smooth shading | `use_auto_smooth` removed in 4.1 | `use_smooth` per polygon + `WEIGHTED_NORMAL` | `bk.set_smooth(obj, True)` + `bk.add_bevel(...)` |
| Compositor File Output | `node.file_slots` | `node.directory`, `node.file_name`, `node.file_output_items.new(...)` | Avoid legacy `file_slots` in 5.0+ |
| RNA dict lookups | `scene['cycles']` worked | Raises error; use attribute access `scene.cycles` | Always use attributes (`scene.cycles`, `scene.eevee`) |
| Headless / no GPU | EEVEE & GPU compositor crash with `libEGL.so.1` exit 134 | Same | Draft in Cycles (`16–32` samples, OIDN) and set `scene.render.compositor_device = "CPU"` |

## 2. Draft -> Final render discipline

Never jump straight to 512 samples at 4K on an unverified camera:
1. **Composition draft** (`960×640` or `1280×720`, Cycles `16–24` samples with OIDN, or EEVEE if graphics driver present): takes ~2–8 seconds. Open and inspect framing, proportions, grounding, and shadow direction.
2. **Lookdev draft** (`1280×960`, Cycles `48–64` samples with OIDN): verify glass transmission, anodized speculars, bump strength, and exposure.
3. **Final hero render** (`1920×1080` or `2400×1800`, Cycles `128–256` samples, adaptive threshold `0.01–0.015`, OIDN denoiser): run with a generous timeout, and run one final per process if VRAM/RAM is tight.

## 3. Color management (AgX)

- Always use **`AgX`** (`view_transform = "AgX"`) instead of `Standard` (clips bright highlights harshly) or legacy `Filmic` (desaturates saturated accents weirdly).
- Recommended looks:
  - `Medium Contrast` — clean neutral starting point and best for **AI Photo Bridge** inputs.
  - `Medium High Contrast` — commercial product & industrial design hero renders.
  - `High Contrast` — dramatic dark-mode / anodized metal rim-light renders.
- Calibrate exposure (`scene.view_settings.exposure`, typically `-0.3` to `+0.5`) rather than cranking lights to extreme values.

## 4. Proven lighting recipes (editorial, zero spotlight cones)

Prefer **`bk.setup_editorial_studio(bounds, style=...)`** over generic spotlights. Amateur CGI renders fail because tight area lights cast round spotlight pools on the floor and leave aluminum flat grey. Editorial studios use **uniform diffused light + directional soft key + black negative-fill cards**:

1. **Daylight Editorial (`style="daylight_editorial"`)**: Pale warm-grey architectural plaster floor, wide soft sun key (`16°` angular diameter = velvety directional grounding shadow), broad overhead scrim, and off-camera black negative-fill flags (`visible_camera=False`) that carve dark metallic contrast ribbons into raw/gunmetal aluminum.
2. **KeyShot Clean (`style="keyshot_clean"`)**: Seamless uniform cool-neutral backdrop using a Cycles **Shadow Catcher** floor (`floor.is_shadow_catcher = True`) over a light-path-separated world background—zero horizon seam, zero vignette, pure grounded shadow.
3. **Obsidian Macro (`style="obsidian_macro"`)**: Deep matte charcoal floor with long vertical/horizontal feathered strip softboxes sweeping bright specular gradients across dark anodized bevels and knurling.
4. **Warm Tabletop (`style="warm_tabletop"`)**: Honed stone/concrete surface with grazing afternoon window sunlight (`6.5°` angle) and cool sky bounce opposite.
5. **HDRI + Studio Sweep**: Download a Poly Haven studio HDRI (`asset-fetch.py download polyhaven:studio_small_09 --res 2k --format exr`), call `bk.setup_hdri(path, strength=1.0, rotation_z_deg=..., visible_to_camera=False)` so glossy surfaces reflect real softbox panels while the background stays clean.

## 5. Multi-angle contact sheets & turntables

- **4-view product sheet**: render `azimuth = 35°` (hero 3/4), `0°` (front), `90°` (side), `215°` (rear 3/4) — keep camera distance constant so scale reads identically across views.
- **360° turntable**: parent camera to an `Empty` at `bounds["center"]`, keyframe `rotation_euler.z` from `0` to `2*pi` with `LINEAR` interpolation across `N` frames (`frame_end = N` so frame 1 and frame N+1 loop cleanly without a duplicate pause frame), then stitch PNGs with `ffmpeg -framerate 30 -i frame_%04d.png -c:v libx264 -pix_fmt yuv420p turntable.mp4`.

## 6. Fast troubleshooting

- **Black image**: camera is inside a mesh, clipped by `clip_start`/`clip_end`, facing away, or lights have 0 energy. Print `cam.location`, `bounds`, and light energies.
- **Pink / magenta material**: missing texture image file. For Poly Haven downloads, always use `scripts/asset-fetch.py` so every file in `include` is downloaded to its relative `textures/` path.
- **Dark / muddy glass**: `transmission_bounces` too low (keep `>= 8`), Base Color set too dark, or glass mesh lacks thickness (`Solidify` modifier needed on single-walled shells!).
- **Faceted curves or dark shading bands**: missing `WeightedNormal` modifier, unapplied non-uniform scale, or inverted face normals (fix via `bmesh.ops.recalc_face_normals`).
