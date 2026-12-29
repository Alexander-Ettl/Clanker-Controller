#!/usr/bin/env python3
"""Remote Blender GPU render worker executed inside a Google Colab VM via `colab exec`.

Reads configuration from environment variables (`CLANKER_*`) passed via `colab exec --env`:
- CLANKER_SCENE:         remote .blend path (default: /content/scene.blend)
- CLANKER_FRAMES:        comma-separated sorted frame numbers, e.g. "1,2,3,4"
- CLANKER_BLENDER_VER:   official Blender version to install, e.g. "5.0.1"
- CLANKER_BLENDER_URL:   optional explicit Linux x64 .tar.xz URL override
- CLANKER_ENGINE:        "CYCLES" (default) or "EEVEE"
- CLANKER_SAMPLES:       optional positive integer override for Cycles samples
- CLANKER_OUT_TAR:       output tar path for rendered PNG frames (default: /content/frames.tar)
"""

import glob
import os
import re
import shutil
import subprocess
import sys
import tarfile
import urllib.request


def run(cmd, **kwargs):
    print(f"[colab-blender] $ {' '.join(cmd)}", flush=True)
    return subprocess.run(cmd, check=True, **kwargs)


def blender_download_url(version: str) -> str:
    override = os.environ.get("CLANKER_BLENDER_URL", "").strip()
    if override:
        return override
    m = re.match(r"^(\d+\.\d+)\.(\d+)$", version.strip())
    if not m:
        version = "5.0.1"
        minor = "5.0"
    else:
        minor = m.group(1)
    return f"https://download.blender.org/release/Blender{minor}/blender-{version}-linux-x64.tar.xz"


def ensure_blender(version: str) -> str:
    install_root = f"/content/.clanker-blender-{version}"
    binary = os.path.join(install_root, "blender")
    if os.path.isfile(binary):
        return binary

    url = blender_download_url(version)
    archive = f"/tmp/blender-{version}-linux-x64.tar.xz"
    print(f"CLANKER_STAGE installing_blender {version}", flush=True)
    if not os.path.isfile(archive):
        try:
            run(["curl", "-fsSL", "-o", archive, url])
        except Exception:
            urllib.request.urlretrieve(url, archive)

    extract_dir = f"/tmp/blender-extract-{version}"
    shutil.rmtree(extract_dir, ignore_errors=True)
    os.makedirs(extract_dir, exist_ok=True)
    run(["tar", "-xf", archive, "-C", extract_dir])
    matches = glob.glob(os.path.join(extract_dir, "blender-*"))
    if not matches:
        raise RuntimeError(f"Extracted Blender archive from {url} did not contain blender-* directory")
    shutil.rmtree(install_root, ignore_errors=True)
    shutil.move(matches[0], install_root)
    try:
        os.remove(archive)
    except OSError:
        pass
    return binary


def log_gpu():
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader"],
            text=True,
        ).strip()
        print(f"CLANKER_GPU {out}", flush=True)
    except Exception:
        print("CLANKER_GPU none", flush=True)


def write_render_hook(path: str, engine: str, samples: str):
    script = f"""import bpy, os

scene = bpy.context.scene
engine = {engine!r}.upper()
samples_raw = {samples!r}

if engine == "EEVEE":
    for cand in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
        try:
            scene.render.engine = cand
            break
        except Exception:
            pass
else:
    scene.render.engine = "CYCLES"
    scene.cycles.device = "GPU"
    if hasattr(scene.cycles, "use_denoising"):
        scene.cycles.use_denoising = True
    prefs = bpy.context.preferences.addons["cycles"].preferences
    chosen = None
    for backend in ("OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = backend
            prefs.get_devices()
            gpu_devices = [d for d in prefs.devices if d.type == backend]
            if gpu_devices:
                for d in prefs.devices:
                    d.use = (d.type == backend)
                chosen = (backend, [d.name for d in gpu_devices])
                break
        except Exception:
            continue
    if chosen:
        print(f"CLANKER_CYCLES_DEVICE {{chosen[0]}} {{', '.join(chosen[1])}}", flush=True)
    else:
        print("CLANKER_CYCLES_DEVICE CPU_FALLBACK", flush=True)
        scene.cycles.device = "CPU"

if samples_raw:
    try:
        n = int(samples_raw)
        if n > 0 and scene.render.engine == "CYCLES":
            scene.cycles.samples = n
    except ValueError:
        pass

scene.render.image_settings.file_format = "PNG"
"""
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(script)


def parse_frames(raw: str):
    frames = []
    for part in raw.split(","):
        part = part.strip()
        if not part:
            continue
        frames.append(int(part))
    if not frames:
        raise ValueError("CLANKER_FRAMES is empty")
    return frames


def main() -> int:
    scene = os.environ.get("CLANKER_SCENE", "/content/scene.blend")
    frames = parse_frames(os.environ.get("CLANKER_FRAMES", ""))
    version = os.environ.get("CLANKER_BLENDER_VER", "5.0.1")
    engine = os.environ.get("CLANKER_ENGINE", "CYCLES")
    samples = os.environ.get("CLANKER_SAMPLES", "")
    out_tar = os.environ.get("CLANKER_OUT_TAR", "/content/frames.tar")

    if not os.path.isfile(scene):
        sys.stderr.write(f"Scene file not found on remote VM: {scene}\n")
        return 1

    log_gpu()
    blender = ensure_blender(version)

    out_dir = "/content/clanker_frames"
    shutil.rmtree(out_dir, ignore_errors=True)
    os.makedirs(out_dir, exist_ok=True)
    hook = "/tmp/clanker_setgpu.py"
    write_render_hook(hook, engine, samples)

    print(f"CLANKER_STAGE rendering {len(frames)} frames", flush=True)
    frame_expr = ",".join(str(f) for f in frames)
    cmd = [
        blender,
        "-b",
        scene,
        "-noaudio",
        "-P",
        hook,
        "-o",
        os.path.join(out_dir, "frame_####"),
        "-F",
        "PNG",
        "-f",
        frame_expr,
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    assert proc.stdout is not None
    saved_re = re.compile(r"Saved:\s*'([^']+frame_(\d+)\.png)'")
    rendered = set()
    for line in proc.stdout:
        sys.stdout.write(line)
        m = saved_re.search(line)
        if m:
            frame_num = int(m.group(2))
            rendered.add(frame_num)
            print(f"CLANKER_FRAME_DONE {frame_num} {len(rendered)}/{len(frames)}", flush=True)
    rc = proc.wait()
    if rc != 0:
        sys.stderr.write(f"Blender exited with status {rc}\n")
        return rc

    pngs = sorted(glob.glob(os.path.join(out_dir, "frame_*.png")))
    if not pngs:
        sys.stderr.write("Blender finished without producing any PNG frames.\n")
        return 1

    print(f"CLANKER_STAGE packaging {len(pngs)} frames", flush=True)
    with tarfile.open(out_tar, "w") as tf:
        for png in pngs:
            tf.add(png, arcname=os.path.basename(png))
    print(f"CLANKER_TAR_READY {out_tar} {len(pngs)} {os.path.getsize(out_tar)}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
