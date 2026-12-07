#!/usr/bin/env python3
"""Fetch CC0 and open-licensed 3D models, PBR materials, and HDRIs for Blender.

Zero external dependencies (Python 3 stdlib only). Supports:
  - Poly Haven (no API key, CC0): models (gltf/blend + all include textures), hdris, textures
  - ambientCG  (no API key, CC0): Material, HDRI, 3DModel (ZIP extracted safely)
  - Sketchfab  (no key for search; free SKETCHFAB_API_TOKEN for download)
  - Poly Pizza (free POLY_PIZZA_API_KEY for search & GLB download)

Every download updates <out>/ATTRIBUTIONS.md and <out>/manifest.json so licenses
and local import paths are never lost.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

USER_AGENT = "ClankerController-BlenderSkill/1.0 (+https://github.com/Alexander-Ettl/Clanker-Controller)"
CACHE_TTL_SECONDS = 24 * 3600


def default_cache_dir() -> Path:
    base = os.environ.get("XDG_CACHE_HOME") or os.environ.get("LOCALAPPDATA") or str(Path.home() / ".cache")
    return Path(base) / "clanker-blender-assets"


def http_get_json(url: str, headers: dict[str, str] | None = None, timeout: int = 25) -> dict | list:
    req_headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, headers=req_headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace")[:300]
        except Exception:
            pass
        raise RuntimeError(f"HTTP {exc.code} for {url}: {body or exc.reason}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Network error for {url}: {exc.reason}") from exc


def md5_file(path: Path) -> str:
    h = hashlib.md5()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def download_file(url: str, dest: Path, expected_md5: str | None = None, headers: dict[str, str] | None = None, timeout: int = 60) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 0:
        if not expected_md5 or md5_file(dest) == expected_md5:
            return dest
    req_headers = {"User-Agent": USER_AGENT}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, headers=req_headers)
    tmp = dest.with_suffix(dest.suffix + ".part")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp, tmp.open("wb") as fh:
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                fh.write(chunk)
        tmp.replace(dest)
    except Exception:
        if tmp.exists():
            tmp.unlink(missing_ok=True)
        raise
    return dest


def safe_extract_zip(zip_path: Path, dest_dir: Path) -> list[Path]:
    dest_root = dest_dir.resolve()
    extracted: list[Path] = []
    with zipfile.ZipFile(zip_path, "r") as zf:
        for member in zf.infolist():
            if member.is_dir():
                continue
            target = (dest_root / member.filename).resolve()
            if dest_root != target and dest_root not in target.parents:
                raise RuntimeError(f"Refusing unsafe zip member path: {member.filename}")
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(member, "r") as src, target.open("wb") as dst:
                while True:
                    chunk = src.read(65536)
                    if not chunk:
                        break
                    dst.write(chunk)
            extracted.append(target)
    return extracted


def safe_slug(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", text).strip("._") or "asset"


# ---------------------------------------------------------------------------
# Poly Haven (CC0, no key)
# ---------------------------------------------------------------------------

PH_TYPE_MAP = {"model": "models", "models": "models", "material": "textures", "texture": "textures", "textures": "textures", "hdri": "hdris", "hdris": "hdris"}


def polyhaven_catalog(ph_type: str, cache_dir: Path) -> dict:
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_file = cache_dir / f"polyhaven_{ph_type}.json"
    if cache_file.exists() and (time.time() - cache_file.stat().st_mtime) < CACHE_TTL_SECONDS:
        try:
            return json.loads(cache_file.read_text(encoding="utf-8"))
        except Exception:
            pass
    data = http_get_json(f"https://api.polyhaven.com/assets?t={ph_type}")
    cache_file.write_text(json.dumps(data), encoding="utf-8")
    return data


def search_polyhaven(query: str, asset_type: str, limit: int, cache_dir: Path) -> list[dict]:
    types = ["models", "textures", "hdris"] if asset_type == "all" else [PH_TYPE_MAP[asset_type]]
    tokens = [t.lower() for t in re.split(r"[\s,_-]+", query.strip()) if t]
    hits: list[tuple[float, dict]] = []
    for ph_type in types:
        catalog = polyhaven_catalog(ph_type, cache_dir)
        norm_type = {"models": "model", "textures": "material", "hdris": "hdri"}[ph_type]
        for slug, meta in catalog.items():
            name = str(meta.get("name", slug))
            cats = [str(c).lower() for c in meta.get("categories", [])]
            tags = [str(t).lower() for t in meta.get("tags", [])]
            haystack = " ".join([slug.lower(), name.lower(), *cats, *tags])
            if tokens and not all(tok in haystack for tok in tokens):
                # Also allow partial match if at least half match for multi-word queries
                matched = sum(1 for tok in tokens if tok in haystack)
                if len(tokens) < 3 or matched < max(2, len(tokens) - 1):
                    continue
                score = matched * 10.0
            else:
                score = 50.0 if tokens else 10.0
            for tok in tokens:
                if tok == slug.lower() or tok == name.lower():
                    score += 40.0
                elif tok in slug.lower() or tok in name.lower():
                    score += 18.0
                if tok in cats:
                    score += 12.0
                if tok in tags:
                    score += 8.0
            dl_count = int(meta.get("download_count") or 0)
            score += min(dl_count / 50000.0, 15.0)
            hits.append((score, {
                "id": f"polyhaven:{slug}",
                "source": "polyhaven",
                "slug": slug,
                "name": name,
                "type": norm_type,
                "license": "CC0",
                "categories": meta.get("categories", []),
                "dimensions_mm": [round(float(v), 1) for v in meta["dimensions"]] if meta.get("dimensions") else None,
                "polycount": meta.get("polycount"),
                "downloads": dl_count,
                "url": f"https://polyhaven.com/a/{slug}",
            }))
    hits.sort(key=lambda item: (-item[0], -(item[1].get("downloads") or 0)))
    return [item for _, item in hits[:limit]]


def pick_resolution(available: dict, wanted: str) -> str:
    if not available:
        raise RuntimeError("No resolutions available for this asset")
    order = [wanted.lower(), "2k", "4k", "1k", "8k", "16k"]
    lower_map = {k.lower(): k for k in available}
    for candidate in order:
        if candidate in lower_map:
            return lower_map[candidate]
    return next(iter(available.keys()))


def download_polyhaven(slug: str, out_dir: Path, asset_type: str | None, res: str, fmt: str | None) -> dict:
    files = http_get_json(f"https://api.polyhaven.com/files/{urllib.parse.quote(slug)}")
    if not isinstance(files, dict) or not files:
        raise RuntimeError(f"Poly Haven asset not found: {slug}")

    detected = asset_type
    if not detected or detected == "all":
        if "hdri" in files:
            detected = "hdri"
        elif "gltf" in files and any(k in files for k in ("fbx", "usd")):
            detected = "model"
        elif "Diffuse" in files or "Rough" in files or "nor_gl" in files:
            detected = "material"
        elif "gltf" in files or "blend" in files:
            detected = "model"
        else:
            raise RuntimeError(f"Could not detect Poly Haven asset type from keys: {list(files.keys())}")

    asset_dir = out_dir / f"polyhaven_{safe_slug(slug)}"
    asset_dir.mkdir(parents=True, exist_ok=True)
    downloaded_files: list[str] = []
    primary: Path | None = None

    if detected == "hdri":
        hdri_res_map = files.get("hdri") or {}
        rk = pick_resolution(hdri_res_map, res)
        fmt_map = hdri_res_map[rk]
        chosen_fmt = fmt if (fmt and fmt in fmt_map) else ("exr" if "exr" in fmt_map else next(iter(fmt_map.keys())))
        entry = fmt_map[chosen_fmt]
        target = asset_dir / f"{safe_slug(slug)}_{rk}.{chosen_fmt}"
        download_file(entry["url"], target, expected_md5=entry.get("md5"))
        primary = target
        downloaded_files.append(str(target))

    elif detected == "model":
        chosen_fmt = fmt if (fmt and fmt in files) else ("gltf" if "gltf" in files else ("blend" if "blend" in files else "fbx"))
        if chosen_fmt not in files:
            raise RuntimeError(f"Format '{chosen_fmt}' not available for {slug}. Available: {list(files.keys())}")
        rk = pick_resolution(files[chosen_fmt], res)
        fmt_entry_map = files[chosen_fmt][rk]
        entry = fmt_entry_map.get(chosen_fmt) or next(iter(fmt_entry_map.values()))
        main_name = Path(urllib.parse.urlparse(entry["url"]).path).name
        primary = asset_dir / main_name
        tasks: list[tuple[str, Path, str | None]] = [(entry["url"], primary, entry.get("md5"))]
        for rel_path, inc in (entry.get("include") or {}).items():
            inc_dest = (asset_dir / rel_path).resolve()
            if asset_dir.resolve() not in inc_dest.parents and inc_dest != asset_dir.resolve():
                raise RuntimeError(f"Unsafe include path from API: {rel_path}")
            tasks.append((inc["url"], inc_dest, inc.get("md5")))
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            futs = [pool.submit(download_file, u, p, m) for u, p, m in tasks]
            for fut in futs:
                downloaded_files.append(str(fut.result()))

    elif detected == "material":
        map_specs = [
            ("Diffuse", "Color"),
            ("Rough", "Roughness"),
            ("nor_gl", "NormalGL"),
            ("Metal", "Metalness"),
            ("AO", "AmbientOcclusion"),
            ("Displacement", "Displacement"),
        ]
        tasks = []
        pref_exts = [fmt] if fmt in ("jpg", "png", "exr") else ["jpg", "png", "exr"]
        for api_key, canon in map_specs:
            if api_key not in files:
                continue
            rk = pick_resolution(files[api_key], res)
            ext_map = files[api_key][rk]
            ext = next((e for e in pref_exts if e in ext_map), next(iter(ext_map.keys())))
            entry = ext_map[ext]
            dest = asset_dir / f"{safe_slug(slug)}_{rk}_{canon}.{ext}"
            tasks.append((entry["url"], dest, entry.get("md5")))
        if not tasks:
            raise RuntimeError(f"No PBR texture maps found for {slug}")
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            for fut in [pool.submit(download_file, u, p, m) for u, p, m in tasks]:
                downloaded_files.append(str(fut.result()))
        primary = asset_dir

    return {
        "id": f"polyhaven:{slug}",
        "source": "polyhaven",
        "type": detected,
        "license": "CC0 1.0 Public Domain",
        "author": "Poly Haven",
        "url": f"https://polyhaven.com/a/{slug}",
        "directory": str(asset_dir),
        "primary_path": str(primary),
        "files": downloaded_files,
    }


# ---------------------------------------------------------------------------
# ambientCG v2 (CC0, no key)
# ---------------------------------------------------------------------------

ACG_TYPE_MAP = {"material": "Material", "texture": "Material", "hdri": "HDRI", "model": "3DModel"}


def search_ambientcg(query: str, asset_type: str, limit: int) -> list[dict]:
    types = ["Material", "HDRI", "3DModel"] if asset_type == "all" else [ACG_TYPE_MAP.get(asset_type, "Material")]
    results: list[dict] = []
    for acg_type in types:
        qs = urllib.parse.urlencode({"type": acg_type, "q": query, "limit": limit, "include": "downloadData"})
        data = http_get_json(f"https://ambientcg.com/api/v2/full_json?{qs}")
        norm_type = {"Material": "material", "HDRI": "hdri", "3DModel": "model"}.get(acg_type, "material")
        for asset in data.get("foundAssets", []):
            aid = asset.get("assetId")
            if not aid:
                continue
            results.append({
                "id": f"ambientcg:{aid}",
                "source": "ambientcg",
                "slug": aid,
                "name": asset.get("displayName") or aid,
                "type": norm_type,
                "license": "CC0",
                "categories": [asset.get("displayCategory")] if asset.get("displayCategory") else [],
                "downloads": asset.get("downloadCount"),
                "url": asset.get("shortLink") or f"https://ambientcg.com/view?id={aid}",
            })
    return results[:limit]


def download_ambientcg(asset_id: str, out_dir: Path, res: str, fmt: str | None) -> dict:
    qs = urllib.parse.urlencode({"id": asset_id, "include": "downloadData"})
    data = http_get_json(f"https://ambientcg.com/api/v2/full_json?{qs}")
    found = data.get("foundAssets") or []
    if not found:
        raise RuntimeError(f"ambientCG asset not found: {asset_id}")
    asset = found[0]
    cats = asset.get("downloadFolders", {}).get("default", {}).get("downloadFiletypeCategories", {})
    zip_list = (cats.get("zip") or {}).get("downloads") or []
    if not zip_list:
        # Some HDRIs expose direct exr/hdr lists instead of zip
        for v in cats.values():
            if v.get("downloads"):
                zip_list = v["downloads"]
                break
    if not zip_list:
        raise RuntimeError(f"No downloads listed for ambientCG asset: {asset_id}")

    wanted_res = res.upper()
    wanted_fmt = (fmt or "JPG").upper()
    candidates = [
        f"{wanted_res}-{wanted_fmt}",
        f"{wanted_res}-JPG",
        f"{wanted_res}-PNG",
        wanted_res,
        "2K-JPG",
        "2K-PNG",
        "2K",
        "1K-JPG",
        "1K",
    ]
    chosen = None
    for attr in candidates:
        for item in zip_list:
            if str(item.get("attribute", "")).upper() == attr:
                chosen = item
                break
        if chosen:
            break
    if not chosen:
        chosen = zip_list[0]

    dl_url = chosen.get("downloadLink") or chosen.get("fullDownloadPath")
    fname = chosen.get("fileName") or f"{asset_id}.zip"
    asset_dir = out_dir / f"ambientcg_{safe_slug(asset_id)}"
    asset_dir.mkdir(parents=True, exist_ok=True)
    archive = download_file(dl_url, asset_dir / fname)
    extracted: list[Path] = []
    if archive.suffix.lower() == ".zip":
        extracted = safe_extract_zip(archive, asset_dir)
    else:
        extracted = [archive]

    # Pick primary import path
    primary: Path = asset_dir
    for ext in (".glb", ".gltf", ".obj", ".fbx", ".exr", ".hdr"):
        matches = [p for p in extracted if p.suffix.lower() == ext]
        if matches:
            primary = matches[0]
            break

    return {
        "id": f"ambientcg:{asset_id}",
        "source": "ambientcg",
        "type": str(asset.get("dataType", "Material")).lower(),
        "license": "CC0 1.0 Public Domain",
        "author": "ambientCG",
        "url": asset.get("shortLink") or f"https://ambientcg.com/view?id={asset_id}",
        "directory": str(asset_dir),
        "primary_path": str(primary),
        "files": [str(p) for p in extracted],
    }


# ---------------------------------------------------------------------------
# Sketchfab (search without key; download with free SKETCHFAB_API_TOKEN)
# ---------------------------------------------------------------------------

def search_sketchfab(query: str, limit: int) -> list[dict]:
    qs = urllib.parse.urlencode({"type": "models", "q": query, "downloadable": "true", "count": limit})
    data = http_get_json(f"https://api.sketchfab.com/v3/search?{qs}")
    out: list[dict] = []
    for item in data.get("results", []):
        lic = item.get("license") or {}
        out.append({
            "id": f"sketchfab:{item['uid']}",
            "source": "sketchfab",
            "slug": item["uid"],
            "name": item.get("name") or item["uid"],
            "type": "model",
            "license": lic.get("slug") or lic.get("label") or "See Sketchfab page",
            "author": (item.get("user") or {}).get("displayName") or "",
            "polycount": item.get("faceCount"),
            "url": item.get("viewerUrl") or f"https://sketchfab.com/3d-models/{item['uid']}",
        })
    return out


def download_sketchfab(uid: str, out_dir: Path, token: str | None) -> dict:
    tok = token or os.environ.get("SKETCHFAB_API_TOKEN")
    if not tok:
        raise RuntimeError(
            "Sketchfab downloads require a free personal token in SKETCHFAB_API_TOKEN "
            "(get it from https://sketchfab.com/settings/password) or pass --token."
        )
    headers = {"Authorization": f"Token {tok}"}
    meta = http_get_json(f"https://api.sketchfab.com/v3/models/{urllib.parse.quote(uid)}", headers=headers)
    dl = http_get_json(f"https://api.sketchfab.com/v3/models/{urllib.parse.quote(uid)}/download", headers=headers)
    pick = dl.get("gltf") or dl.get("usdz") or dl.get("source")
    if not pick or not pick.get("url"):
        raise RuntimeError(f"Sketchfab model {uid} has no downloadable glTF/USDZ archive")
    asset_dir = out_dir / f"sketchfab_{safe_slug(uid)}"
    asset_dir.mkdir(parents=True, exist_ok=True)
    archive = download_file(pick["url"], asset_dir / f"{safe_slug(uid)}.zip")
    extracted = safe_extract_zip(archive, asset_dir)
    primary = next((p for p in extracted if p.suffix.lower() in (".gltf", ".glb", ".usdz")), asset_dir)
    lic = meta.get("license") or {}
    author = (meta.get("user") or {}).get("displayName") or "Unknown"
    return {
        "id": f"sketchfab:{uid}",
        "source": "sketchfab",
        "type": "model",
        "license": lic.get("label") or lic.get("slug") or "Creative Commons (check URL)",
        "author": author,
        "url": meta.get("viewerUrl") or f"https://sketchfab.com/3d-models/{uid}",
        "directory": str(asset_dir),
        "primary_path": str(primary),
        "files": [str(p) for p in extracted],
    }


# ---------------------------------------------------------------------------
# Poly Pizza (optional free POLY_PIZZA_API_KEY)
# ---------------------------------------------------------------------------

def search_polypizza(query: str, limit: int, token: str | None) -> list[dict]:
    tok = token or os.environ.get("POLY_PIZZA_API_KEY")
    if not tok:
        return []
    url = f"https://api.poly.pizza/v1.1/search/{urllib.parse.quote(query)}?Limit={limit}"
    data = http_get_json(url, headers={"x-auth-token": tok})
    results = data.get("results") if isinstance(data, dict) else []
    out: list[dict] = []
    for item in (results or [])[:limit]:
        mid = item.get("ID") or item.get("id")
        if not mid:
            continue
        out.append({
            "id": f"polypizza:{mid}",
            "source": "polypizza",
            "slug": mid,
            "name": item.get("Title") or mid,
            "type": "model",
            "license": item.get("Licence") or "CC-BY / CC0",
            "author": item.get("Attribution") or "",
            "polycount": item.get("Tri Count"),
            "download_url": item.get("Download"),
            "url": f"https://poly.pizza/m/{mid}",
        })
    return out


def download_polypizza(model_id: str, out_dir: Path, token: str | None) -> dict:
    tok = token or os.environ.get("POLY_PIZZA_API_KEY")
    if not tok:
        raise RuntimeError("Poly Pizza requires a free API key in POLY_PIZZA_API_KEY (from https://poly.pizza/settings) or --token.")
    meta = http_get_json(f"https://api.poly.pizza/v1.1/model/{urllib.parse.quote(model_id)}", headers={"x-auth-token": tok})
    dl_url = meta.get("Download")
    if not dl_url:
        raise RuntimeError(f"Poly Pizza model {model_id} has no Download URL")
    asset_dir = out_dir / f"polypizza_{safe_slug(model_id)}"
    target = asset_dir / f"{safe_slug(meta.get('Title') or model_id)}.glb"
    download_file(dl_url, target)
    return {
        "id": f"polypizza:{model_id}",
        "source": "polypizza",
        "type": "model",
        "license": meta.get("Licence") or "CC-BY 3.0",
        "author": meta.get("Attribution") or "Poly Pizza contributor",
        "url": f"https://poly.pizza/m/{model_id}",
        "directory": str(asset_dir),
        "primary_path": str(target),
        "files": [str(target)],
    }


# ---------------------------------------------------------------------------
# Attribution + manifest ledger
# ---------------------------------------------------------------------------

def record_download(out_dir: Path, record: dict) -> None:
    manifest_path = out_dir / "manifest.json"
    manifest: dict[str, dict] = {}
    if manifest_path.exists():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except Exception:
            manifest = {}
    manifest[record["id"]] = record
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    lines = ["# 3D Asset Attributions\n", "| Asset | Type | License | Author | Source | Local Path |", "|---|---|---|---|---|---|"]
    for rec in manifest.values():
        lines.append(
            f"| `{rec['id']}` | {rec.get('type', '')} | {rec.get('license', '')} | "
            f"{rec.get('author', '')} | {rec.get('url', '')} | `{rec.get('primary_path', '')}` |"
        )
    (out_dir / "ATTRIBUTIONS.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Search and download 3D models, PBR materials, and HDRIs for Blender.")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("search", help="Search open 3D asset libraries")
    s.add_argument("query", help="Search keywords (e.g., 'walnut chair', 'studio', 'brushed metal')")
    s.add_argument("--source", choices=["all", "polyhaven", "ambientcg", "sketchfab", "polypizza"], default="all")
    s.add_argument("--type", choices=["all", "model", "material", "hdri"], default="all")
    s.add_argument("--limit", type=int, default=8)
    s.add_argument("--token", default=None, help="Optional API key for Poly Pizza")
    s.add_argument("--cache-dir", type=Path, default=default_cache_dir())
    s.add_argument("--json", action="store_true", dest="as_json")

    d = sub.add_parser("download", help="Download an asset by <source>:<id> (e.g. polyhaven:ArmChair_01)")
    d.add_argument("asset", help="Asset specifier: polyhaven:<slug>, ambientcg:<id>, sketchfab:<uid>, polypizza:<id>")
    d.add_argument("--type", choices=["all", "model", "material", "hdri"], default=None)
    d.add_argument("--res", default="2k", help="Preferred resolution: 1k, 2k, 4k, 8k (default: 2k)")
    d.add_argument("--format", dest="fmt", default=None, help="Format override: gltf, blend, exr, hdr, jpg, png")
    d.add_argument("--out", type=Path, default=Path("./assets"), help="Output directory (default: ./assets)")
    d.add_argument("--token", default=None, help="Optional API token (Sketchfab or Poly Pizza)")
    d.add_argument("--json", action="store_true", dest="as_json")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.cmd == "search":
            sources = ["polyhaven", "ambientcg", "sketchfab", "polypizza"] if args.source == "all" else [args.source]
            results: list[dict] = []
            errors: list[str] = []
            for src in sources:
                try:
                    if src == "polyhaven":
                        results.extend(search_polyhaven(args.query, args.type, args.limit, args.cache_dir))
                    elif src == "ambientcg":
                        results.extend(search_ambientcg(args.query, args.type, args.limit))
                    elif src == "sketchfab" and args.type in ("all", "model"):
                        results.extend(search_sketchfab(args.query, args.limit))
                    elif src == "polypizza" and args.type in ("all", "model"):
                        results.extend(search_polypizza(args.query, args.limit, args.token))
                except Exception as exc:
                    errors.append(f"{src}: {exc}")
            if args.as_json:
                print(json.dumps({"query": args.query, "results": results, "errors": errors}, indent=2))
            else:
                if not results:
                    print(f"No assets found for '{args.query}'.")
                for item in results:
                    dims = f"  dims={item['dimensions_mm']}mm" if item.get("dimensions_mm") else ""
                    polys = f"  polys={item['polycount']}" if item.get("polycount") else ""
                    print(f"{item['id']:34s}  [{item['type']:8s}]  {item['license']:10s}  {item['name']}{dims}{polys}")
                for err in errors:
                    print(f"WARN: {err}", file=sys.stderr)
            return 0

        if args.cmd == "download":
            if ":" not in args.asset:
                raise RuntimeError("Asset must be prefixed with source, e.g. polyhaven:ArmChair_01 or ambientcg:Wood099")
            src, aid = args.asset.split(":", 1)
            src = src.lower().strip()
            aid = aid.strip()
            args.out.mkdir(parents=True, exist_ok=True)
            if src == "polyhaven":
                rec = download_polyhaven(aid, args.out, args.type, args.res, args.fmt)
            elif src == "ambientcg":
                rec = download_ambientcg(aid, args.out, args.res, args.fmt)
            elif src == "sketchfab":
                rec = download_sketchfab(aid, args.out, args.token)
            elif src == "polypizza":
                rec = download_polypizza(aid, args.out, args.token)
            else:
                raise RuntimeError(f"Unknown source '{src}'. Use polyhaven, ambientcg, sketchfab, or polypizza.")
            record_download(args.out, rec)
            if args.as_json:
                print(json.dumps(rec, indent=2))
            else:
                print(f"Downloaded {rec['id']} ({rec['license']})")
                print(f"  Primary: {rec['primary_path']}")
                print(f"  Files:   {len(rec['files'])} file(s) in {rec['directory']}")
            return 0
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
