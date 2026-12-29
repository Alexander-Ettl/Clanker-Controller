#!/usr/bin/env python3
"""Remote build123d CAD worker executed inside a Google Colab VM via `colab exec`.

Reads configuration from environment variables (`CLANKER_*`) passed via `colab exec --env`:
  - CLANKER_CAD_SCRIPT    : remote path to user Python build123d script (e.g. /content/work/part.py)
  - CLANKER_CAD_WORKDIR   : remote working directory (default /content/work)
  - CLANKER_CAD_OUT_DIR   : remote export directory (default /content/out)
  - CLANKER_CAD_OUT_TAR   : remote tar archive path to pack outputs (default /content/cad-out.tar)
  - CLANKER_CAD_STEM      : default filename stem for auto-exported shapes (default 'model')
  - CLANKER_CAD_FORMATS   : comma-separated formats to auto-export (e.g. 'step,3mf,stl')
  - CLANKER_CAD_EXTRA_PIP : optional comma-separated extra pip packages (e.g. 'bd_warehouse,numpy')
  - CLANKER_CAD_ARGS_JSON : optional JSON array of CLI args forwarded to sys.argv of the script
"""

import json
import os
import runpy
import shutil
import subprocess
import sys
import tarfile
import time
import traceback
from pathlib import Path

CAD_EXTS = {".step", ".stp", ".3mf", ".stl", ".glb", ".gltf", ".obj", ".brep", ".svg", ".dxf"}


def stage(msg: str) -> None:
    print(f"CLANKER_STAGE {msg}", flush=True)


def run_checked(cmd: list[str]) -> None:
    print(f"[colab-cad] $ {' '.join(cmd)}", flush=True)
    subprocess.run(cmd, check=True)


def ensure_build123d(extra_pkgs: list[str]) -> None:
    need_b3d = False
    try:
        import build123d  # noqa: F401
    except Exception:
        need_b3d = True

    pkgs: list[str] = []
    if need_b3d:
        pkgs.append("build123d")
    for p in extra_pkgs:
        clean = p.strip()
        if clean and clean not in pkgs:
            pkgs.append(clean)

    if not pkgs:
        stage("build123d already warm in session")
        return

    stage(f"Installing {', '.join(pkgs)} on Colab")
    uv = shutil.which("uv")
    if uv:
        try:
            run_checked([uv, "pip", "install", "--system", "--quiet", *pkgs])
            return
        except Exception as err:
            print(f"[colab-cad] uv pip fallback to pip: {err}", flush=True)
    run_checked([sys.executable, "-m", "pip", "install", "-q", *pkgs])


def snapshot_cad_files(dirs: list[Path]) -> dict[Path, tuple[int, int]]:
    snap: dict[Path, tuple[int, int]] = {}
    for d in dirs:
        if not d.exists():
            continue
        for p in d.rglob("*"):
            if p.is_file() and p.suffix.lower() in CAD_EXTS:
                st = p.stat()
                snap[p.resolve()] = (st.st_size, st.st_mtime_ns)
    return snap


def find_shape_candidate(ns: dict):
    import build123d as b3d

    shape_types = tuple(
        t for t in (
            getattr(b3d, "Shape", None),
            getattr(b3d, "Compound", None),
            getattr(b3d, "Part", None),
            getattr(b3d, "Solid", None),
            getattr(b3d, "Shell", None),
            getattr(b3d, "Face", None),
            getattr(b3d, "Sketch", None),
        )
        if t is not None
    )
    builder_types = tuple(
        t for t in (
            getattr(b3d, "BuildPart", None),
            getattr(b3d, "BuildSketch", None),
            getattr(b3d, "BuildLine", None),
        )
        if t is not None
    )

    def unwrap(val):
        if val is None:
            return None
        if shape_types and isinstance(val, shape_types):
            return val
        if builder_types and isinstance(val, builder_types):
            for attr in ("part", "sketch", "line"):
                inner = getattr(val, attr, None)
                if inner is not None and shape_types and isinstance(inner, shape_types):
                    return inner
        if isinstance(val, (list, tuple)) and val and all(shape_types and isinstance(x, shape_types) for x in val):
            return b3d.Compound(children=list(val))
        return None

    # Preferred canonical variable names first
    for name in ("result", "assembly", "model", "part", "body", "output", "shape", "obj", "p"):
        if name in ns:
            hit = unwrap(ns[name])
            if hit is not None:
                return hit, name

    # Fallback: last user-defined Shape / BuildPart in script globals
    for name in reversed(list(ns.keys())):
        if name.startswith("_"):
            continue
        hit = unwrap(ns[name])
        if hit is not None:
            return hit, name
    return None, ""


def auto_export_shape(shape, out_dir: Path, stem: str, formats: list[str]) -> list[Path]:
    import build123d as b3d

    written: list[Path] = []
    out_dir.mkdir(parents=True, exist_ok=True)
    for fmt in formats:
        ext = fmt.lower().lstrip(".")
        if ext == "stp":
            ext = "step"
        target = out_dir / f"{stem}.{ext}"
        if ext == "step":
            b3d.export_step(shape, str(target))
            written.append(target)
        elif ext == "stl":
            b3d.export_stl(shape, str(target))
            written.append(target)
        elif ext == "3mf":
            exporter = b3d.Mesher()
            exporter.add_shape(shape)
            exporter.write(str(target))
            written.append(target)
        elif ext == "glb" or ext == "gltf":
            if hasattr(b3d, "export_gltf"):
                b3d.export_gltf(shape, str(target), binary=(ext == "glb"))
                written.append(target)
        elif ext == "brep":
            b3d.export_brep(shape, str(target))
            written.append(target)
    return written


def describe_shape(shape) -> dict:
    info: dict = {}
    try:
        bb = shape.bounding_box()
        info["boundsMm"] = {
            "min": [round(float(bb.min.X), 3), round(float(bb.min.Y), 3), round(float(bb.min.Z), 3)],
            "max": [round(float(bb.max.X), 3), round(float(bb.max.Y), 3), round(float(bb.max.Z), 3)],
            "size": [round(float(bb.size.X), 3), round(float(bb.size.Y), 3), round(float(bb.size.Z), 3)],
        }
    except Exception:
        pass
    try:
        solids = list(shape.solids()) if hasattr(shape, "solids") else []
        if solids:
            info["solids"] = len(solids)
    except Exception:
        pass
    try:
        vol = float(shape.volume)
        if vol > 0:
            info["volumeMm3"] = round(vol, 2)
    except Exception:
        pass
    return info


def main() -> int:
    t0 = time.time()
    script_path = Path(os.environ.get("CLANKER_CAD_SCRIPT", "/content/work/model.py")).resolve()
    work_dir = Path(os.environ.get("CLANKER_CAD_WORKDIR", str(script_path.parent))).resolve()
    out_dir = Path(os.environ.get("CLANKER_CAD_OUT_DIR", "/content/out")).resolve()
    out_tar = Path(os.environ.get("CLANKER_CAD_OUT_TAR", "/content/cad-out.tar")).resolve()
    stem = os.environ.get("CLANKER_CAD_STEM", script_path.stem or "model").strip() or "model"
    raw_formats = os.environ.get("CLANKER_CAD_FORMATS", "step,3mf,stl")
    formats = [f.strip().lower().lstrip(".") for f in raw_formats.split(",") if f.strip()]
    extra_pip = [p.strip() for p in os.environ.get("CLANKER_CAD_EXTRA_PIP", "").split(",") if p.strip()]
    try:
        script_args = json.loads(os.environ.get("CLANKER_CAD_ARGS_JSON", "[]"))
        if not isinstance(script_args, list):
            script_args = []
    except Exception:
        script_args = []

    if not script_path.exists():
        print(f"CLANKER_ERROR Script not found on Colab VM: {script_path}", file=sys.stderr, flush=True)
        return 2

    out_dir.mkdir(parents=True, exist_ok=True)
    # Clean stale outputs from previous runs on a warm --keep session
    for stale in out_dir.iterdir():
        if stale.is_file():
            stale.unlink(missing_ok=True)

    ensure_build123d(extra_pip)

    before = snapshot_cad_files([work_dir, out_dir])
    stage(f"Running {script_path.name} with build123d")

    prev_argv = sys.argv[:]
    prev_cwd = os.getcwd()
    os.chdir(str(work_dir))
    if str(work_dir) not in sys.path:
        sys.path.insert(0, str(work_dir))
    os.environ["CLANKER_OUT_DIR"] = str(out_dir)
    if formats:
        os.environ["CLANKER_OUT_FILE"] = str(out_dir / f"{stem}.{formats[0]}")
    sys.argv = [str(script_path), *[str(a) for a in script_args]]

    try:
        ns = runpy.run_path(str(script_path), run_name="__main__")
    except SystemExit as exc:
        code = exc.code if isinstance(exc.code, int) else (0 if exc.code is None else 1)
        if code != 0:
            print(f"CLANKER_ERROR Script exited with code {code}", file=sys.stderr, flush=True)
            return code
        ns = {}
    except Exception:
        traceback.print_exc()
        return 1
    finally:
        sys.argv = prev_argv
        os.chdir(prev_cwd)

    after = snapshot_cad_files([work_dir, out_dir])
    produced: list[Path] = []
    for p, meta in after.items():
        if p not in before or before[p] != meta:
            produced.append(p)

    shape_info: dict = {}
    auto_var = ""
    if not produced:
        shape, auto_var = find_shape_candidate(ns)
        if shape is not None:
            stage(f"Exporting {auto_var} -> {', '.join(formats)}")
            shape_info = describe_shape(shape)
            produced = auto_export_shape(shape, out_dir, stem, formats)
    else:
        shape, auto_var = find_shape_candidate(ns)
        if shape is not None:
            shape_info = describe_shape(shape)

    if not produced:
        print(
            "CLANKER_ERROR Script finished without exporting any .step/.3mf/.stl file or defining a build123d Part/Compound (e.g. `result`).",
            file=sys.stderr,
            flush=True,
        )
        return 3

    stage(f"Packing {len(produced)} CAD file(s)")
    seen_names: set[str] = set()
    manifest_files: list[dict] = []
    with tarfile.open(str(out_tar), "w") as tf:
        for p in sorted(produced, key=lambda x: x.name):
            arc = p.name
            if arc in seen_names:
                arc = f"{p.stem}-{len(seen_names)}{p.suffix}"
            seen_names.add(arc)
            tf.add(str(p), arcname=arc)
            manifest_files.append({"name": arc, "ext": p.suffix.lower(), "size": p.stat().st_size})
            print(f"CLANKER_CAD_OUT {arc} {p.stat().st_size}", flush=True)

        manifest = {
            "script": script_path.name,
            "elapsedSec": round(time.time() - t0, 2),
            "autoExportedVar": auto_var,
            "files": manifest_files,
            **shape_info,
        }
        manifest_path = out_dir / "_clanker_cad_manifest.json"
        manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        tf.add(str(manifest_path), arcname="_clanker_cad_manifest.json")

    stage(f"Done in {time.time() - t0:.1f}s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
