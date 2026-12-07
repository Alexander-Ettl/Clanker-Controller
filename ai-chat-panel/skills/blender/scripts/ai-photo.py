#!/usr/bin/env python3
"""Hand a fast, dimension-accurate Blender render to an AI image generator.

Supports (auto-detected or explicitly selected):
  - gemini   : Google Gemini / Nano Banana REST API (GEMINI_API_KEY / GOOGLE_API_KEY)
  - openai   : OpenAI Images Edit API gpt-image-1 / gpt-image-1.5 (OPENAI_API_KEY)
  - gflow    : Installed gflow-cli (`gflow image i2i`) using existing Google Flow session
  - dry-run  : Writes the locked prompt + manifest without making network calls

Zero external pip dependencies (Python 3 stdlib only). Optional Pillow is used
only by the `compare` subcommand to build side-by-side / silhouette overlay checks.
"""

from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path


def guess_mime(path: Path) -> str:
    mt, _ = mimetypes.guess_type(str(path))
    return mt or "image/png"


def aspect_from_res(width: int, height: int) -> str:
    ratio = width / max(height, 1)
    presets = [
        ("1:1", 1.0),
        ("4:3", 4 / 3),
        ("3:4", 3 / 4),
        ("3:2", 3 / 2),
        ("2:3", 2 / 3),
        ("4:5", 4 / 5),
        ("5:4", 5 / 4),
        ("16:9", 16 / 9),
        ("9:16", 9 / 16),
    ]
    return min(presets, key=lambda kv: abs(kv[1] - ratio))[0]


STYLE_PRESETS: dict[str, str] = {
    "daylight-editorial": (
        "Editorial industrial design studio photography in the tradition of LeManoosh, Braun, and Teenage Engineering. "
        "Set on a clean, uniform pale warm-grey matte architectural concrete or seamless studio surface with ZERO spotlight cones "
        "and ZERO vignette. Soft diffused North-window studio daylight from one side creates a single long, softly feathered grounding "
        "shadow and rich light-to-dark negative-fill reflections across machined aluminum chamfers, knurled flutes, and recessed seams. "
        "Captured on Hasselblad X2D 100C with a 90mm or 120mm macro lens: authentic fine glass-bead-blasted metal micro-grain, "
        "crisp lathe-turned circular highlights on dials, honest hairline parting gaps, and ultra-clean minimal tonal restraint."
    ),
    "obsidian-macro": (
        "Low-key luxury hardware macro photography on a deep matte charcoal-obsidian surface. "
        "Controlled feathered strip-softbox specular ribbons glide smoothly across bead-blasted black anodized aluminum chamfers "
        "and precision CNC-fluted knurling, revealing crisp metallic edges against quiet dark negative space. "
        "If an underlit indicator ring or backlit key is present, render a restrained, physically scattered warm amber glow inside the "
        "recessed collar without bloom blowout. Shot on Phase One IQ4 150MP 120mm macro at f/3.2 with razor focus on the hero dial."
    ),
    "warm-tabletop": (
        "Architectural studio tabletop photography on a real tactile surface (honed travertine, warm concrete, or brushed raw steel) "
        "beside an off-frame daylight window. Oblique natural afternoon sunlight casts a crisp yet softly feathered directional shadow "
        "with subtle cool sky bounce in the shadow side. Authentic tactile materiality—micro-grain anodizing, faint CNC machining lines, "
        "natural surface micro-texture—shot on medium-format 90mm lens with honest documentary color."
    ),
    "tactile-minimal": (
        "Ultra-clean Scandinavian/Japanese industrial design study (LeManoosh / Muji / Teenage Engineering). "
        "Diffused overcast gallery lighting over an evenly lit off-white or pale putty seamless background. "
        "Matte micro-textured molded PBT, bead-blasted aluminum, and muted architectural tones paired with one restrained accent color; "
        "deep soft ambient occlusion inside every seam, recess, and flute groove. Crisp telephoto compression, zero harsh glare."
    ),
    "translucent-tech": (
        "Contemporary precision industrial hardware photography highlighting frosted translucent polycarbonate, exposed internal structural "
        "ribs, brushed raw aluminum, and recessed Torx/hex fasteners. Soft directional studio light transmits gently through frosted shells "
        "with realistic subsurface diffusion while crisp specular edges define every machined bevel. Clean neutral gallery backdrop."
    ),
}


def build_locked_prompt(
    user_prompt: str,
    meta: dict | None = None,
    ref_roles: list[str] | None = None,
    lock_geometry: bool = True,
    style: str = "daylight-editorial",
) -> str:
    """Wrap the creative photography brief with strict geometry/proportion lock + editorial art direction."""
    parts: list[str] = []
    if lock_geometry:
        parts.append(
            "Photorealistic editorial industrial design photograph strictly preserving the exact 3D geometry, "
            "silhouette, proportions, relative sizes, part count, fastener/port positions, camera angle, and perspective "
            "from Reference Image 1 (the dimension-accurate Blender render). Do not resize, reshape, reposition, "
            "or invent extra buttons, screens, or decorative greebles."
        )
    if style and style != "none" and style in STYLE_PRESETS:
        parts.append("Art direction: " + STYLE_PRESETS[style])
    if ref_roles:
        role_lines = [f"- Reference Image {i + 1}: {role}" for i, role in enumerate(ref_roles)]
        parts.append("Reference roles:\n" + "\n".join(role_lines))
    if meta:
        cam = meta.get("camera") or {}
        lens = cam.get("lens_mm")
        fstop = cam.get("dof_fstop")
        dims_summary = []
        for obj in (meta.get("subjects") or [])[:10]:
            name = obj.get("name", "")
            low = name.lower()
            if low in ("studio_cyclorama", "studio_floor", "floor", "backdrop") or low.startswith("negfill"):
                continue
            d = obj.get("dims_mm")
            if d:
                dims_summary.append(f"{name} ({d[0]:.0f}x{d[1]:.0f}x{d[2]:.0f} mm)")
        tech = []
        if lens:
            tech.append(f"{lens}mm lens" + (f" at f/{fstop}" if fstop else ""))
        if dims_summary:
            tech.append("real-world scale: " + ", ".join(dims_summary))
        if tech:
            parts.append("Camera & real-world scale context: " + "; ".join(tech) + ".")
    parts.append(user_prompt.strip())
    parts.append(
        "Photographic finish: authentic physical micro-texture (bead-blasted aluminum grain, subtle radial lathe marks on machined dials, "
        "matte mold-spark on polymers), crisp recessed ambient occlusion, natural contact shadows, restrained filmic contrast. "
        "Avoid generic 3D render spotlight cones, plastic CGI gloss, over-saturated neon bloom, watermarks, or warped typography."
    )
    return "\n\n".join(p for p in parts if p)


def detect_provider(env: dict[str, str] | None = None) -> str:
    e = env if env is not None else os.environ
    if e.get("GEMINI_API_KEY") or e.get("GOOGLE_API_KEY"):
        return "gemini"
    if e.get("OPENAI_API_KEY"):
        return "openai"
    if shutil.which("gflow"):
        return "gflow"
    return "dry-run"


# ---------------------------------------------------------------------------
# Provider 1: Google Gemini / Nano Banana REST API (stdlib only)
# ---------------------------------------------------------------------------

def run_gemini(
    refs: list[Path],
    prompt: str,
    out_path: Path,
    model: str,
    aspect: str | None,
    api_key: str,
) -> dict:
    parts: list[dict] = []
    for ref in refs:
        b64 = base64.b64encode(ref.read_bytes()).decode("ascii")
        parts.append({"inline_data": {"mime_type": guess_mime(ref), "data": b64}})
    parts.append({"text": prompt})

    gen_cfg: dict = {"responseModalities": ["IMAGE", "TEXT"]}
    if aspect:
        gen_cfg["imageConfig"] = {"aspectRatio": aspect}
    payload = {"contents": [{"parts": parts}], "generationConfig": gen_cfg}
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:400]
        raise RuntimeError(f"Gemini API HTTP {exc.code}: {body}") from exc

    text_notes: list[str] = []
    saved = False
    for cand in data.get("candidates", []):
        for part in (cand.get("content") or {}).get("parts", []):
            inline = part.get("inlineData") or part.get("inline_data")
            if inline and inline.get("data"):
                raw = base64.b64decode(inline["data"])
                out_path.parent.mkdir(parents=True, exist_ok=True)
                out_path.write_bytes(raw)
                saved = True
                break
            if part.get("text"):
                text_notes.append(part["text"])
        if saved:
            break
    if not saved:
        raise RuntimeError(f"Gemini returned no image. Text: {' '.join(text_notes)[:300]}")
    return {"provider": "gemini", "model": model, "output": str(out_path.resolve()), "notes": text_notes}


# ---------------------------------------------------------------------------
# Provider 2: OpenAI Images Edit API (gpt-image-1 / gpt-image-1.5, stdlib only)
# ---------------------------------------------------------------------------

def _multipart_form(fields: list[tuple[str, str]], files: list[tuple[str, str, str, bytes]]) -> tuple[str, bytes]:
    boundary = f"----ClankerBoundary{uuid.uuid4().hex}"
    chunks: list[bytes] = []
    for key, val in fields:
        chunks.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{val}\r\n".encode("utf-8"))
    for field_name, filename, content_type, data in files:
        header = (
            f"--{boundary}\r\n"
            f"Content-Disposition: form-data; name=\"{field_name}\"; filename=\"{filename}\"\r\n"
            f"Content-Type: {content_type}\r\n\r\n"
        ).encode("utf-8")
        chunks.append(header + data + b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))
    return f"multipart/form-data; boundary={boundary}", b"".join(chunks)


def run_openai(
    refs: list[Path],
    prompt: str,
    out_path: Path,
    model: str,
    size: str,
    api_key: str,
) -> dict:
    fields = [("model", model), ("prompt", prompt), ("n", "1"), ("size", size)]
    field_key = "image[]" if len(refs) > 1 else "image"
    files = [(field_key, ref.name, guess_mime(ref), ref.read_bytes()) for ref in refs]
    ctype, body = _multipart_form(fields, files)
    req = urllib.request.Request(
        "https://api.openai.com/v1/images/edits",
        data=body,
        headers={"Content-Type": ctype, "Authorization": f"Bearer {api_key}"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err = exc.read().decode("utf-8", errors="replace")[:400]
        raise RuntimeError(f"OpenAI Images API HTTP {exc.code}: {err}") from exc

    item = (data.get("data") or [{}])[0]
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if item.get("b64_json"):
        out_path.write_bytes(base64.b64decode(item["b64_json"]))
    elif item.get("url"):
        with urllib.request.urlopen(item["url"], timeout=60) as r:
            out_path.write_bytes(r.read())
    else:
        raise RuntimeError("OpenAI response contained neither b64_json nor url")
    return {"provider": "openai", "model": model, "output": str(out_path.resolve()), "size": size}


# ---------------------------------------------------------------------------
# Provider 3: Google Flow via gflow-cli
# ---------------------------------------------------------------------------

def run_gflow(
    refs: list[Path],
    prompt: str,
    out_path: Path,
    model: str | None,
    aspect: str,
    profile: str | None,
) -> dict:
    exe = shutil.which("gflow")
    if not exe:
        raise RuntimeError("gflow-cli is not on PATH. Install gflow-cli or use --provider gemini|openai|dry-run.")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [exe, "image", "i2i", prompt]
    for ref in refs:
        cmd.extend(["--ref", str(ref.resolve())])
    if model:
        cmd.extend(["--model", model])
    cmd.extend(["--aspect", aspect, "--count", "1", "--output", str(out_path.resolve()), "--json"])
    if profile:
        cmd.extend(["--profile", profile])
    proc = subprocess.run(cmd, capture_output=True, text=True, shell=False)
    if proc.returncode != 0:
        raise RuntimeError(f"gflow failed (exit {proc.returncode}): {(proc.stderr or proc.stdout).strip()[:400]}")
    return {"provider": "gflow", "model": model or "default", "output": str(out_path.resolve()), "stdout": proc.stdout.strip()}


# ---------------------------------------------------------------------------
# Proportion verification helper (side-by-side + 50/50 silhouette overlay)
# ---------------------------------------------------------------------------

def compare_images(before_path: Path, after_path: Path, out_path: Path, overlay_path: Path | None = None) -> dict:
    try:
        from PIL import Image, ImageChops
    except ImportError as exc:
        raise RuntimeError("Pillow (PIL) is required for `compare`. Install pillow or visually inspect both PNGs directly.") from exc

    img_a = Image.open(before_path).convert("RGB")
    img_b = Image.open(after_path).convert("RGB")
    if img_b.size != img_a.size:
        img_b = img_b.resize(img_a.size, Image.Resampling.LANCZOS)

    w, h = img_a.size
    canvas = Image.new("RGB", (w * 2 + 8, h), (24, 24, 28))
    canvas.paste(img_a, (0, 0))
    canvas.paste(img_b, (w + 8, 0))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path)

    result = {"side_by_side": str(out_path.resolve()), "size": [w, h]}
    if overlay_path:
        blend = Image.blend(img_a, img_b, alpha=0.5)
        overlay_path.parent.mkdir(parents=True, exist_ok=True)
        blend.save(overlay_path)
        result["overlay"] = str(overlay_path.resolve())
    return result


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Turn a fast Blender proportion render into photorealistic product photography.")
    sub = p.add_subparsers(dest="cmd", required=True)

    g = sub.add_parser("generate", help="Run AI image-to-image refinement on a Blender structural render")
    g.add_argument("--ref", action="append", required=True, help="Ordered reference images; first should be the Blender render")
    g.add_argument("--ref-role", action="append", default=[], help="Optional role description for each --ref in order")
    g.add_argument("--prompt", default=None, help="Creative photography prompt (materials, lighting, setting, mood)")
    g.add_argument("--prompt-file", type=Path, default=None, help="Read prompt text from a file")
    g.add_argument("--meta", type=Path, default=None, help="Optional *_meta.json from blender_kit.render_ai_bridge_bundle")
    g.add_argument("--out", type=Path, required=True, help="Output image path (e.g. ./renders/hero_photo.png)")
    g.add_argument("--style", choices=["daylight-editorial", "obsidian-macro", "warm-tabletop", "tactile-minimal", "translucent-tech", "none"], default="daylight-editorial", help="Editorial industrial design art-direction preset (default: daylight-editorial)")
    g.add_argument("--provider", choices=["auto", "gemini", "openai", "gflow", "dry-run"], default="auto")
    g.add_argument("--model", default=None, help="Model override (e.g. gemini-2.5-flash-image, gemini-3-pro-image-preview, gpt-image-1, nano-pro)")
    g.add_argument("--aspect", default=None, help="Aspect ratio (e.g. 4:5, 3:4, 1:1, 3:2, 16:9)")
    g.add_argument("--size", default="1024x1536", help="OpenAI output size (1024x1536 portrait, 1024x1024, 1536x1024)")
    g.add_argument("--profile", default=None, help="gflow profile name (when using --provider gflow)")
    g.add_argument("--no-lock", action="store_true", help="Do not prepend strict geometry-lock wrapper")
    g.add_argument("--json", action="store_true", dest="as_json")

    c = sub.add_parser("compare", help="Create a side-by-side and optional 50/50 overlay to verify proportions")
    c.add_argument("--before", type=Path, required=True, help="Blender blockout/clay render")
    c.add_argument("--after", type=Path, required=True, help="AI-generated product photograph")
    c.add_argument("--out", type=Path, required=True, help="Output side-by-side PNG path")
    c.add_argument("--overlay", type=Path, default=None, help="Optional 50/50 silhouette overlay PNG path")
    c.add_argument("--json", action="store_true", dest="as_json")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.cmd == "compare":
            res = compare_images(args.before, args.after, args.out, args.overlay)
            print(json.dumps(res, indent=2) if args.as_json else f"Saved comparison: {res['side_by_side']}")
            return 0

        refs = [Path(r) for r in args.ref]
        for r in refs:
            if not r.exists():
                raise FileNotFoundError(f"Reference image not found: {r}")

        user_prompt = args.prompt_file.read_text(encoding="utf-8") if args.prompt_file else (args.prompt or "")
        if not user_prompt.strip():
            raise RuntimeError("Provide --prompt or --prompt-file.")

        meta = json.loads(args.meta.read_text(encoding="utf-8")) if args.meta and args.meta.exists() else None
        aspect = args.aspect
        if not aspect and meta and meta.get("resolution"):
            aspect = aspect_from_res(meta["resolution"][0], meta["resolution"][1])
        aspect = aspect or "3:4"

        roles = list(args.ref_role) if args.ref_role else None
        final_prompt = build_locked_prompt(
            user_prompt, meta=meta, ref_roles=roles, lock_geometry=not args.no_lock, style=args.style
        )

        provider = detect_provider() if args.provider == "auto" else args.provider
        result: dict
        if provider == "gemini":
            key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
            if not key:
                raise RuntimeError("GEMINI_API_KEY (or GOOGLE_API_KEY) is not set.")
            model = args.model or "gemini-2.5-flash-image"
            result = run_gemini(refs, final_prompt, args.out, model=model, aspect=aspect, api_key=key)
        elif provider == "openai":
            key = os.environ.get("OPENAI_API_KEY")
            if not key:
                raise RuntimeError("OPENAI_API_KEY is not set.")
            model = args.model or "gpt-image-1"
            result = run_openai(refs, final_prompt, args.out, model=model, size=args.size, api_key=key)
        elif provider == "gflow":
            result = run_gflow(refs, final_prompt, args.out, model=args.model, aspect=aspect, profile=args.profile)
        else:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            prompt_path = args.out.with_suffix(".prompt.txt")
            prompt_path.write_text(final_prompt + "\n", encoding="utf-8")
            result = {
                "provider": "dry-run",
                "model": args.model or "none",
                "prompt_file": str(prompt_path.resolve()),
                "output": str(args.out.resolve()),
                "note": "No API key or gflow-cli active (or dry-run selected). Hand prompt_file + refs to image-generator subagent, Gemini, OpenAI, or gflow.",
            }

        manifest = {
            "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "provider": result["provider"],
            "model": result.get("model"),
            "style": args.style,
            "aspect": aspect,
            "refs": [str(r.resolve()) for r in refs],
            "prompt": final_prompt,
            "result": result,
        }
        manifest_path = args.out.with_suffix(".manifest.json")
        manifest_path.parent.mkdir(parents=True, exist_ok=True)
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

        if args.as_json:
            print(json.dumps(manifest, indent=2))
        else:
            print(f"[{result['provider']}] manifest: {manifest_path}")
            if result["provider"] == "dry-run":
                print(f"  Prompt pack: {result['prompt_file']}")
            else:
                print(f"  Output:      {result['output']}")
        return 0
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
