---
name: clanker-colab
description: Run Python workloads and parallel multi-account Blender Cycles GPU animation renders on Google Colab via `clanker-preview colab`. Use when a task needs cloud NVIDIA GPUs (T4/L4/A100/H100), multi-account Colab compute-unit pooling, or background Blender rendering while continuing other work.
---

# Google Colab GPU

Part of the Google Colab module of Clanker Controller. Uses official `google-colab-cli` (`uv tool install google-colab-cli`) with isolated per-account credentials under `~/.clanker/colab/accounts/<name>/`.

## Multi-account setup (human one-time step)

Each Google account gets its own `adc.json` (`0600`) and `sessions.json` so 5+ accounts run concurrently without touching the OS keyring:

```bash
P=~/.clanker/clanker-preview
$P colab login acct1          # repeat for acct2..acct5 (interactive browser code paste)
$P colab accounts --usage     # verify emails, compute-unit balances, and active sessions
```

Never run `colab login` autonomously without the user present at a terminal — it prints a Google authorization URL and waits for the pasted code.

## Parallel Blender GPU rendering (recommended background workflow)

Offload heavy Cycles animations across all configured accounts so you can keep working while Colab GPUs render:

```bash
P=~/.clanker/clanker-preview
$P colab render scene.blend --out renders/shot.mp4 --gpu L4 --frames 1-240 --background --json
$P colab status <job-id> --json      # check per-account shard progress anytime
$P colab status <job-id> --wait      # block until frames are downloaded and stitched
$P colab jobs                        # list recent/running background render jobs
```

- **Auto-packing:** External textures/HDRIs are packed into a temporary `.blend` copy automatically (source file is never modified).
- **Contiguous frame sharding:** Frames are split into balanced contiguous chunks (e.g. 5 × 48 frames across 5 accounts). If one account hits quota/capacity, a healthy account automatically steals and retries that shard.
- **GPU Cycles:** Each VM downloads headless Linux Blender matching the local version (or `--blender-version 5.0.1`), enables Cycles `OPTIX` (with `CUDA` fallback) + denoising, packs frames into one `.tar`, downloads them, and stops the VM immediately in `finally`.
- Pass `--out frames/` (no video extension) to collect PNG frames without stitching, or add `--keep-frames` with `.mp4`/`.webm` output.

## Zero-local-install build123d CAD on Colab

Run any `build123d` Python script on a Colab CPU runtime with zero local Python/OpenCASCADE install — exported `.step`, `.3mf`, and `.stl` files download directly into your project and open inline in Clanker's 3D viewer:

```bash
P=~/.clanker/clanker-preview
$P colab cad bracket.py --out models/bracket.step --formats step,3mf,stl --keep
```

- **Zero boilerplate:** Either export files explicitly inside `bracket.py` (to `CLANKER_OUT_DIR` or cwd) or assign a `build123d` `Part`/`Compound`/`BuildPart` to `result` (or `part`/`assembly`/`model`) and the worker auto-exports all requested `--formats`.
- **Fast iterations with `--keep`:** Keeps the lightweight CPU runtime warm so `build123d` is installed once and follow-up edits rebuild in seconds. Stop when finished with `$P colab stop --all`.
- **Extra packages & helpers:** Pass `--pip bd_warehouse` or `--include helpers.py`. Pass `--json` for machine-readable output paths and bounding-box dimensions.

## Running general GPU Python scripts

```bash
$P colab exec --gpu A100 --account acct1 train.py -- --epochs 10
```

- Auto-provisions a fresh VM, runs `train.py`, streams stdout/stderr, and tears down the VM automatically on exit (add `--keep` to retain the session).
- Always clean up stray sessions with `$P colab stop --all` if a run was killed externally.
