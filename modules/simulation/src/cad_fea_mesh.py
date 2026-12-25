# /// script
# dependencies = ["cad[build123d,netgen,calculix]"]
# ///
"""Persistent CAD inspection, meshing and GLB export helper for `clanker-preview fea`, run via `cad run`.

Opens the STEP/XBF document once per study run, answers face/part/radius/pair queries in memory, meshes directly via
cad's Netgen wrapper without running a dummy CalculiX solve or offscreen PNG renders, and writes the final `result.glb`
once at the end. Speaks line-delimited JSON on stdin / dedicated stdout fd (redirecting fd 1 to stderr so OCCT/Netgen
messages never corrupt the protocol).
"""

from __future__ import annotations

import dataclasses
import gc
import json
import os
import sys
import traceback
from pathlib import Path

CHECKED_WITH = "0.11.30"  # the text-to-cad release the verification suite last ran on


def _face_radius_and_box(face, surface: str):
    """Radius (mm) and axis-aligned bounding box of a non-planar build123d face, matching `cad step inspect`."""
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    from OCP.GeomAbs import GeomAbs_Cylinder, GeomAbs_Sphere, GeomAbs_Torus

    radius = 0.0
    if surface != "plane":
        adapt = BRepAdaptor_Surface(face.wrapped, False)
        kind = adapt.GetType()
        if kind == GeomAbs_Cylinder:
            radius = float(adapt.Cylinder().Radius())
        elif kind == GeomAbs_Sphere:
            radius = float(adapt.Sphere().Radius())
        elif kind == GeomAbs_Torus:
            radius = float(adapt.Torus().MajorRadius())
    bb = face.bounding_box()
    box = {
        "min": [float(bb.min.X), float(bb.min.Y), float(bb.min.Z)],
        "max": [float(bb.max.X), float(bb.max.Y), float(bb.max.Z)],
    }
    return radius, box


def _handle_setup(state: dict) -> dict:
    from cad._internal.fea.mesh import face_area_center
    from cad._internal.fea.run import _open, list_assembly_parts
    from cad.calculix._program import find_ccx

    target: Path = state["target"]
    doc = state.get("doc")
    if doc is None:
        doc = _open(target)
        state["doc"] = doc

    _, parts, pairs = list_assembly_parts(target, document=doc)
    leaves = doc.leaves()
    faces_by_part: dict[str, list[dict]] = {}
    for leaf in leaves:
        rows = []
        for selection in leaf.entities("face"):
            face = selection.shape()
            area, centre = face_area_center(face)
            surface = str(getattr(face.geom_type, "name", face.geom_type)).lower()
            normal = None
            if surface == "plane":
                n = face.normal_at()
                normal = [round(float(n.X), 6), round(float(n.Y), 6), round(float(n.Z), 6)]
                radius_mm = 0.0
                box = None
            else:
                radius_mm, box = _face_radius_and_box(face, surface)
            row = {
                "ref": selection.ref,
                "area_mm2": round(float(area), 4),
                "center_mm": [round(float(c), 4) for c in centre],
                "surface": surface,
                "normal": normal,
                "radius_mm": radius_mm,
            }
            if box is not None:
                row["box"] = box
            rows.append(row)
        faces_by_part[leaf.ref] = rows

    ccx = find_ccx()
    state["ccx"] = ccx
    return {
        "ok": True,
        "parts": [dataclasses.asdict(p) for p in parts],
        "pairs": [dataclasses.asdict(p) for p in pairs],
        "faces": faces_by_part,
        "ccx": {"path": ccx.path, "version": ccx.version, "label": ccx.label},
    }


def _handle_mesh(state: dict, req: dict) -> dict:
    import numpy as np

    from cad._internal.fea.mesh import mesh_assembly, mesh_occurrence, require_fea_stack
    from cad._internal.fea.run import (
        Narration,
        _NotConnected,
        _connections,
        _document_ref,
        _mesh_assembly,
        _model_material,
        _not_connected,
        _open,
        _plan_assembly,
        _refuse_held_loads,
        _resolve_faces,
        _single_occurrence,
        _unheld_groups,
        _unsolved,
    )
    from cad._internal.fea.study import parse_study, refine_points
    from cad._internal.fea.supports import supports_of
    from cad.calculix._files import _REAL, c3d10_elements
    from cad.calculix._program import find_ccx

    require_fea_stack()
    target: Path = state["target"]
    doc = state.get("doc")
    if doc is None:
        doc = _open(target)
        state["doc"] = doc
    ccx = state.get("ccx") or find_ccx()
    state["ccx"] = ccx

    study = req["study"]
    out_dir = Path(req["out"])
    out_dir.mkdir(parents=True, exist_ok=True)
    parsed = parse_study(study)
    logger = Narration(verbose=False)

    resolved, owners = _resolve_faces(doc, tuple(dict.fromkeys((*parsed.face_refs, *parsed.check_faces))))
    _refuse_held_loads(parsed, resolved)

    plan = None
    is_assembly = len(doc.leaves()) > 1 or bool(parsed.parts) or bool(parsed.connections)
    if is_assembly:
        plan_key = json.dumps(
            {
                "tol": parsed.contact_tolerance_mm,
                "conns": [(c.between, c.type) for c in parsed.connections],
                "parts": {k: m.as_dict() for k, m in parsed.parts.items()},
                "mat": parsed.material.as_dict() if parsed.material else None,
            },
            sort_keys=True,
        )
        cached = state.get("plan_cache")
        if cached and cached[0] == plan_key:
            plan = cached[1]
        else:
            plan = _plan_assembly(doc, parsed, logger)
            state["plan_cache"] = (plan_key, plan)

    ordinal_of: dict[str, int] = {}
    if plan is None:
        occurrence = _single_occurrence(doc, owners)
        occurrence_ref = occurrence.ref
        if parsed.material is None:
            parsed = dataclasses.replace(
                parsed,
                material=_model_material(occurrence, occurrence.label or occurrence.ref, parsed),
            )
        ordinal_of.update({ref: int(selection.ordinal) for ref, selection in resolved.items()})
    else:
        occurrence_ref = doc.name
        part_index = {part.ref: i for i, part in enumerate(plan.parts)}
        held = {part_index[resolved[ref].occurrence_ref] for ref in parsed.fixed_refs}
        if unheld := _unheld_groups(plan, held):
            return {"ok": True, "unsolved": _unsolved(target, occurrence_ref, _not_connected(plan, unheld, logger)).as_data()}

    study_points = refine_points(parsed.mesh_refine)
    study_field = {"points": study_points, "radius_mm": 0.0} if study_points else None
    options: dict = {"size_field": study_field} if study_field else {}

    try:
        if plan is None:
            volume = mesh_occurrence(occurrence, max_h=parsed.mesh_size, refine=1.0, **options)
        else:
            volume = _mesh_assembly(
                mesh_assembly,
                doc,
                plan,
                parsed,
                resolved,
                ordinal_of,
                parsed.mesh_size,
                lambda _msg: None,
                1.0,
                **options,
            )
    except _NotConnected as exc:
        return {"ok": True, "unsolved": _unsolved(target, occurrence_ref, _not_connected(plan, exc.groups, logger)).as_data()}

    nodes = np.ascontiguousarray(volume.nodes, dtype=np.float64)
    tets = np.asarray(volume.tets)
    elements = np.ascontiguousarray(c3d10_elements(nodes, tets), dtype=np.int32)
    materials = list(plan.materials) if plan is not None else [parsed.material]
    part_of = (
        np.zeros(len(tets), dtype=np.int32)
        if volume.domain is None
        else np.ascontiguousarray(volume.domain, dtype=np.int32)
    )
    supports = supports_of(volume, parsed.fixtures, ordinal_of)

    # Face table in ordinal order, matching cad's GLB face indices.
    face_ordinals = sorted(volume.faces)
    face_index = {ordinal: idx for idx, ordinal in enumerate(face_ordinals)}
    faces_list = [volume.faces[o].ref for o in face_ordinals]
    face_of_triangle = np.array([face_index.get(int(o), -1) for o in volume.boundary_ordinal], dtype=np.int32)
    boundary_tri = np.ascontiguousarray(volume.boundary, dtype=np.int32)

    part_of_triangle = None
    if plan is not None:
        part_of_ref = {ref: i for i, part in enumerate(plan.parts) for ref in part.face_refs}
        owner = {position: part_of_ref[fp.ref] for position, fp in volume.faces.items()}
        part_of_triangle = np.array([owner[int(o)] for o in volume.boundary_ordinal], dtype=np.int32)

    # Model cards: materials, sections, *TRANSFORM frames (exact match to cad.calculix._files.write_inp).
    real = _REAL.format
    model_lines: list[str] = []
    for idx, material in enumerate(materials):
        if not np.any(part_of == idx):
            continue
        model_lines += [
            f"*MATERIAL, NAME=MATERIAL{idx}",
            "*ELASTIC",
            f"{real(material.E)}, {real(material.nu)}",
            f"*SOLID SECTION, ELSET=PART{idx}, MATERIAL=MATERIAL{idx}",
        ]
    for node in sorted(supports.frames):
        frame = supports.frames[node]
        model_lines += [
            f"*NSET, NSET=T{node + 1}",
            str(node + 1),
            f"*TRANSFORM, NSET=T{node + 1}, TYPE=R",
            ", ".join(real(v) for v in (*frame[:, 0], *frame[:, 1])),
        ]
    boundary_lines = [f"{node + 1}, {axis + 1}, {axis + 1}, 0." for node, axis in supports.held()]

    # Binary transfer (1-based node IDs for elements and boundary triangles).
    nodes.tofile(out_dir / "nodes.bin")
    (elements + 1).astype(np.int32).tofile(out_dir / "elements.bin")
    part_of.tofile(out_dir / "part_of.bin")
    (boundary_tri + 1).astype(np.int32).tofile(out_dir / "boundary.bin")
    face_of_triangle.tofile(out_dir / "face_of_tri.bin")

    if plan is not None:
        part_info = [
            {
                "ref": part.ref,
                "name": plan.names[i],
                "material": plan.materials[i].as_dict(),
                "yield_MPa": plan.materials[i].yield_strength,
            }
            for i, part in enumerate(plan.parts)
        ]
    else:
        part_info = [
            {
                "ref": occurrence.ref,
                "name": occurrence.label or occurrence.ref,
                "material": parsed.material.as_dict(),
                "yield_MPa": parsed.material.yield_strength,
            }
        ]

    connections = None
    if plan is not None:
        connections = [
            {"between": c["refs"], "names": c["between"], "type": c["type"], "area_mm2": c["area_mm2"],
             "gap_mm": c["gap_mm"], "faces": c["faces"]}
            for c in _connections(plan, volume)
        ]

    # Free heavy mesh/volume arrays immediately so memory stays low across --converge iterations.
    n_nodes, n_elements, n_boundary = int(len(nodes)), int(len(elements)), int(len(boundary_tri))
    straightened = int(volume.straightened)
    max_h = round(float(volume.max_h), 4)
    bbox_diag = float(volume.bbox_diagonal)
    del volume, nodes, tets, elements, part_of, boundary_tri, face_of_triangle, part_of_triangle
    gc.collect()

    return {
        "ok": True,
        "nNodes": n_nodes,
        "nElements": n_elements,
        "nBoundary": n_boundary,
        "model": "\n".join(model_lines),
        "boundary": boundary_lines,
        "faces": faces_list,
        "partInfo": part_info,
        "occurrenceRef": occurrence_ref,
        "documentRef": _document_ref(target, out_dir.parent / "result.glb"),
        "connections": connections,
        "meshInfo": {
            "elements": n_elements,
            "straightened": straightened,
            "nodes": n_nodes,
            "dofs": int(3 * n_nodes),
            "size_mm": max_h,
            "order": 2,
            "mesher": "netgen",
            "solver": ccx.label,
        },
        "bboxDiagonal": bbox_diag,
    }


def _handle_solve(state: dict, req: dict) -> dict:
    """`cad step solve --deck` without its two pictures, which took most of a small study's time. Same solver, same checks."""
    from cad._internal.fea import outputs
    from cad._internal.fea.run import solve_study

    outputs.draw_pictures = lambda *_args, **_kwargs: None
    return {"ok": True, "result": solve_study(state["target"], Path(req["out"]), study=req["study"], deck=True).as_data()}


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: cad_fea_mesh.py <step_or_xbf_file>", file=sys.stderr)
        return 2

    # Reserve original stdout for JSON responses; route any C++/OCCT/Netgen fd-1 noise to stderr.
    proto_fd = os.dup(1)
    os.dup2(2, 1)
    proto = os.fdopen(proto_fd, "w", encoding="utf-8", buffering=1)

    state: dict = {"target": Path(sys.argv[1])}
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        try:
            req = json.loads(raw)
            cmd = req.get("cmd")
            if cmd == "quit":
                proto.write(json.dumps({"ok": True}) + "\n")
                break
            elif cmd == "setup":
                resp = _handle_setup(state)
            elif cmd == "mesh":
                resp = _handle_mesh(state, req)
            elif cmd == "solve":
                resp = _handle_solve(state, req)
            else:
                resp = {"ok": False, "error": f"Unknown command: {cmd}"}
        except (ImportError, AttributeError) as exc:
            # This file uses cad's private modules, which may change with any release of it.
            resp = {"ok": False, "error": f"This version of text-to-cad does not fit the strength study ({exc}). Checked with {CHECKED_WITH}: uv tool install cad=={CHECKED_WITH}"}
        except Exception as exc:
            resp = {"ok": False, "error": str(exc), "trace": traceback.format_exc()}
        proto.write(json.dumps(resp) + "\n")
    proto.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
