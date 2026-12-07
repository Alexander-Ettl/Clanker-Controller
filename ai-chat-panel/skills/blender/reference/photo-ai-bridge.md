# Dimension-Accurate Blender -> AI Product Photography Pipeline

Pure text-to-image models guess proportions, warp product geometry, invent extra buttons, and get relative sizes wrong (making an 80 mm earbud case look the size of a toaster). Raytracing a hyper-realistic lifestyle kitchen or café scene in pure Cycles takes hours of asset work and render time.

This hybrid workflow gets the best of both worlds: **Blender establishes the geometry, relative scale, camera, and lighting.** An image-to-image pass can improve a surface or lighting treatment, but can also shift controls, alter markings, or distort the silhouette. Use it as a candidate, and keep the native render for dimension-sensitive work.

## Pipeline Overview

```
1. Model / Import in Blender (exact mm dimensions + real-scale context props)
        │
        ▼
2. Fast Structural Render (2–8 sec via bk.render_ai_bridge_bundle)
   -> shot_blockout.png (color-coded materials + real shadows)
   -> shot_clay.png     (optional neutral clay backup)
   -> shot_meta.json    (exact mm sizes, lens mm, f-stop, QA report)
        │
        ▼
3. AI Image-to-Image Pass (scripts/ai-photo.py)
   -> Gemini Nano Banana / OpenAI gpt-image-1 / Google Flow gflow / image-generator
   -> Optional Ref 2: real product photo, brand logo, or material swatch
        │
        ▼
4. Proportion Verification (scripts/ai-photo.py compare)
   -> Side-by-side + 50/50 silhouette overlay check against Blender render
```

## Step 1: Build the proportion-locked Blender scene

1. **Use exact real-world dimensions (`bk.mm(...)`)** for the hero product AND every nearby scale anchor:
   - Tabletop thickness (`32 mm`), coffee mug (`82 mm dia × 95 mm H`), notebook (`148 × 210 × 15 mm`), smartphone (`72 × 147 × 8 mm`), human hand/prop if needed.
   - Relative scale anchors are what make the final photograph immediately believable.
2. **Color-code materials intentionally (better than plain grey clay for Gemini/OpenAI/gflow)**:
   - Give each material zone a distinct, realistic base albedo & roughness: matte charcoal anodized housing, warm walnut table, translucent amber/clear glass, satin copper accent dial, matte cream ceramic mug.
   - Modern multimodal image models (Nano Banana, `gpt-image-1`, Flow) preserve boundaries dramatically better when the structural render already distinguishes parts by color and specular response rather than uniform grey clay.
   - Keep `shot_clay.png` as an optional secondary pass for pure-form exploration or ControlNet depth/clay workflows.
3. **Match the target photographic lighting & camera in Blender**:
   - Put the key light on the **exact side** you want sunlight/softbox light in the final photo so cast shadows and specular falloff agree with your prompt!
   - Use true commercial lenses (`50 mm` lifestyle, `85 mm` hero product, `105 mm` macro) and avoid extreme focal lengths that distort geometry.
   - Keep framing generous enough (`margin=1.25..1.45`) for environment breathing room.

## Step 2: Render the fast editorial bridge bundle

Use **`bk.setup_editorial_studio(...)`** first so the Blender pass already has zero spotlight cones, tight `4:5` telephoto framing, negative-fill metal contrast, and real tactile geometry (flutes, recesses, chamfers, screws). Then export the bridge bundle:

```python
bk.setup_editorial_studio(
    bounds,
    style="daylight_editorial",  # or keyshot_clean | obsidian_macro | warm_tabletop
    lens=115.0,
    azimuth_deg=34.0,
    elevation_deg=24.0,
    margin=1.15,
    fstop=None,
    res=(1200, 1600),
)
meta = bk.render_ai_bridge_bundle(
    "./renders/bridge",
    prefix="controller_hero",
    res=(1200, 1600),   # 3:4 portrait ratio (exact match across Gemini, OpenAI, gflow, image-generator)
    samples=32,         # fast (~5-12s), clean shadows, bevels, and metal roll-off
    include_clay=True,
)
```

**Always open `controller_hero_blockout.png` and inspect `meta["qa"]` before generating with AI.** If the Blender render looks like a plain floating primitive or has a spotlight cone, fix the 3D scene first—great AI product photography starts from a clean, well-framed editorial 3D pass.

## Step 3: Pick an art-direction `--style` & run `scripts/ai-photo.py`

Match `ai-photo.py --style` to the Blender studio style so the AI enhances micro-texture, lighting subtlety, and photographic honesty instead of fighting the 3D lighting:

| `--style` preset | Best for | Look |
|---|---|---|
| `daylight-editorial` | General ID heroes, aluminum + orange/chalk hardware | LeManoosh / Braun / Teenage Engineering: pale warm-grey seamless concrete, soft North-window daylight, long soft shadow, crisp bead-blasted aluminum |
| `obsidian-macro` | Dark anodized dials, audio gear, backlit keys | Low-key matte obsidian studio, sweeping strip-softbox chamfer ribbons, restrained warm amber under-dial halo, `f/3.2` macro focus |
| `warm-tabletop` | Architectural desk objects, stainless/concrete/oak | Real honed stone or brushed steel desk beside oblique afternoon window sunlight |
| `tactile-minimal` | Matte polymers, sage/putty/white consumer goods | Diffused overcast Scandinavian/Japanese gallery study with deep soft seam AO |
| `translucent-tech` | Frosted polycarbonate & exposed precision internals | Diffused milky transmission, visible internal ribs, crisp brushed metal fasteners |

| Provider | Flag | Best strength | Requirements |
|---|---|---|---|
| **Google Gemini / Nano Banana** | `--provider gemini` (`gemini-2.5-flash-image`, `gemini-3.1-flash-image-preview`, `gemini-3-pro-image-preview`) | Best structural silhouette lock, natural photorealism, glass/metal/condensation, native high-res | `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) |
| **OpenAI Image Edit** | `--provider openai` (`gpt-image-1`, `gpt-image-1.5`) | Best typography, product labels, logos, and fine-grained iterative instructions | `OPENAI_API_KEY` |
| **Google Flow (`gflow`)** | `--provider gflow` (`--model nano-pro` or `nano2`, `--profile <name>`) | Uses existing Google Flow session via `gflow-cli` (also follow `gflow` skill rules) | `gflow` installed & logged in |
| **Antigravity `image-generator` / Web UI / ComfyUI** | `--provider dry-run` | Emits locked `.prompt.txt` + `.manifest.json` with ordered `--ref` paths to hand straight to `image-generator` or any UI | None (offline safe) |

### Single-reference command (Blender editorial blockout -> Pinterest-grade photograph)
```bash
python3 -I scripts/ai-photo.py generate \
  --ref ./renders/bridge/controller_hero_blockout.png \
  --meta ./renders/bridge/controller_hero_meta.json \
  --style daylight-editorial \
  --provider auto \
  --prompt "Bead-blasted 6061 raw silver aluminum body with recessed micro hex screws, precision CNC-fluted chalk-white main rotary dial over a subtle warm amber under-dial halo, anodized international orange knurled secondary knob, and tiny laser-etched Swiss grotesk dots beside the status pips." \
  --out ./renders/controller_photo.png
```

### Multi-reference command (Blender proportion render + real product photo / logo)
When the product already exists (or has exact printed packaging/artwork), pass **both** images in order and declare each role explicitly:
```bash
python3 -I scripts/ai-photo.py generate \
  --ref ./renders/bridge/bottle_blockout.png \
  --ref-role "Exact 3D scene geometry, bottle proportions, cap height, camera angle, table placement, and lighting direction to lock strictly" \
  --ref ./client/real_bottle_label.png \
  --ref-role "Exact brand typography, logo artwork, and label colorway to apply accurately onto the front cylinder of the bottle" \
  --meta ./renders/bridge/bottle_meta.json \
  --provider auto \
  --prompt "Luxury skincare campaign photograph on wet dark slate beside a smooth river stone, subtle water droplets on the frosted amber glass, crisp studio key light from camera left." \
  --out ./renders/bottle_campaign.png
```

## Step 4: Verify proportions (never trust the first AI output blindly)

Run the built-in comparison check:
```bash
python3 -I scripts/ai-photo.py compare \
  --before ./renders/bridge/espresso_hero_blockout.png \
  --after ./renders/espresso_photo.png \
  --out ./renders/espresso_compare.png \
  --overlay ./renders/espresso_overlay.png
```

Open `espresso_compare.png` and `espresso_overlay.png` and check:
1. **Silhouette match**: do edges, height-to-width ratio, and part boundaries line up on the 50/50 overlay?
2. **Feature fidelity**: did the AI preserve exact button count, port locations, handle curves, and proportions without hallucinating extra dials?
3. **Shadow agreement**: do cast shadows follow the Blender light direction without double/contradictory shadows?
4. **Surface & text realism**: no melted typography, no waxy CG sheen, natural contact shadows where parts meet the table.

### Fixing common AI-bridge failures
- **AI warped or stretched the product**: make the Blender blockout slightly more detailed (add key bevels, parting lines, and realistic material colors), keep camera margin moderate (`1.2–1.35`), and explicitly name fixed features in the prompt ("exact 3 buttons on the top bevel, no screen").
- **AI kept the render looking too CG/flat**: lower roughness contrast in Blender slightly or describe real photographic imperfections (micro-grain, subtle anisotropic machining marks, dust-free softbox reflections, natural room bounce, filmic roll-off).
- **Text/logo came out garbled**: switch to `--provider openai --model gpt-image-1` or `--provider gemini --model gemini-3-pro-image-preview` with a sharp high-res logo reference as Reference Image 2.
- **Wrong aspect ratio**: pass `--aspect` explicitly (`3:2`, `4:5`, `16:9`, `1:1`) matching the Blender render resolution (`ai-photo.py` derives it automatically from `--meta`).
