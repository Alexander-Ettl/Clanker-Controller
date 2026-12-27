"""Geometry for `clanker-preview drawing`, run by `cad run`. Reads a STEP, answers a JSON request with 2D geometry in model millimetres.

A view looks at the part from `dir`. Its axes are u = up x dir and v = up, both measured from the model origin, so a dimension on a
standard view is a difference of model coordinates. Layout, dimensions and checks are in cad-drawing.ts and never touch the solid.
"""
import base64
import fnmatch
import hashlib
import io
import json
import math
import os
import sys
import tempfile
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

import build123d as bd
import ezdxf
import numpy as np
import scipy.ndimage as ndi
from OCP.BRep import BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon
from OCP.BRepClass3d import BRepClass3d_SolidClassifier
from OCP.BRepLib import BRepLib
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepPrimAPI import BRepPrimAPI_MakePrism
from OCP.GCPnts import GCPnts_TangentialDeflection
from OCP.GeomAbs import GeomAbs_Circle, GeomAbs_Cone, GeomAbs_Cylinder, GeomAbs_Line, GeomAbs_Plane
from OCP.HLRAlgo import HLRAlgo_Projector
from OCP.HLRBRep import HLRBRep_Algo, HLRBRep_HLRToShape
from OCP.TopAbs import TopAbs_IN, TopAbs_REVERSED
from OCP.TopLoc import TopLoc_Location
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt, gp_Vec
from PIL import Image
from cad import step

R = lambda x, n=5: round(float(x), n) + 0.0


def leaves(node, where=None, out=None):
    out = [] if out is None else out
    here = node.location if where is None else where * node.location
    kids = list(node.children)
    for kid in kids:
        leaves(kid, here, out)
    if not kids:
        moved = node.wrapped.Located(here.wrapped)
        color = getattr(node, "color", None)
        out.append({"label": node.label or f"part{len(out) + 1}", "shape": moved, "color": list(tuple(color))[:3] if color else None})
    return out


def frame(view):
    d = np.array(view["dir"], float)
    d /= np.linalg.norm(d)
    up = np.array(view["up"], float)
    u = np.cross(up, d)
    u /= np.linalg.norm(u)
    return u, np.cross(d, u), d


# --- exact curves -------------------------------------------------------------------------------------------------------------
def curve(edge, flat=lambda p: (p.X(), p.Y())):
    """An edge as ("l", x1, y1, x2, y2), ("a", cx, cy, r, from, to in degrees counter-clockwise) or ("p", [[x, y], ...])."""
    c = BRepAdaptor_Curve(edge)
    a, b = c.FirstParameter(), c.LastParameter()
    p, q = flat(c.Value(a)), flat(c.Value(b))
    if c.GetType() == GeomAbs_Line:
        return ("l", *p, *q)
    if c.GetType() == GeomAbs_Circle:
        o, r, m = flat(c.Circle().Location()), c.Circle().Radius(), flat(c.Value((a + b) / 2))
        if all(abs(math.hypot(s[0] - o[0], s[1] - o[1]) - r) < 1e-4 for s in (p, m, q)):
            if b - a > 2 * math.pi - 1e-6:
                return ("a", *o, r, 0.0, 360.0)
            t = [math.degrees(math.atan2(s[1] - o[1], s[0] - o[0])) for s in (p, m, q)]
            lo, hi = (t[0], t[2]) if (t[1] - t[0]) % 360 < (t[2] - t[0]) % 360 else (t[2], t[0])
            return ("a", *o, r, lo % 360, lo % 360 + (hi - lo) % 360)
    points = GCPnts_TangentialDeflection(c, 0.08, 0.01)
    pts = [flat(points.Value(i + 1)) for i in range(points.NbPoints())]
    chord = math.hypot(pts[-1][0] - pts[0][0], pts[-1][1] - pts[0][1])
    if chord > 1e-6 and all(abs((pts[-1][0] - pts[0][0]) * (y - pts[0][1]) - (pts[-1][1] - pts[0][1]) * (x - pts[0][0])) / chord < 2e-3 for x, y in pts):
        return ("l", *pts[0], *pts[-1])
    return ("p", pts)


def spans_union(spans):
    out = []
    for lo, hi in sorted(spans):
        if out and lo <= out[-1][1] + 1e-4:
            out[-1][1] = max(out[-1][1], hi)
        else:
            out.append([lo, hi])
    return out


def spans_minus(spans, cut):
    out = []
    for lo, hi in spans:
        for a, b in cut:
            if b <= lo or a >= hi:
                continue
            if a > lo + 1e-4:
                out.append([lo, a])
            lo = max(lo, b)
        if hi > lo + 1e-4:
            out.append([lo, hi])
    return out


def merge(curves, minus=()):
    """Joins the pieces hidden-line removal leaves of one line or circle, and takes away what `minus` already draws."""
    def sort(items):
        lines, arcs, free = defaultdict(list), defaultdict(list), {}
        for c in items:
            if c[0] == "l":
                x1, y1, x2, y2 = c[1:]
                n = math.hypot(x2 - x1, y2 - y1)
                if n < 1e-4:
                    continue
                dx, dy = (x2 - x1) / n, (y2 - y1) / n
                if dx < -1e-7 or (abs(dx) <= 1e-7 and dy < 0):
                    dx, dy = -dx, -dy
                key = (round(dx, 4) + 0.0, round(dy, 4) + 0.0, round(x1 * -dy + y1 * dx, 3) + 0.0)
                s = sorted((x1 * dx + y1 * dy, x2 * dx + y2 * dy))
                lines[key].append(s)
            elif c[0] == "a":
                key = (round(c[1], 3) + 0.0, round(c[2], 3) + 0.0, round(c[3], 3))
                lo, hi = c[4], c[5]
                arcs[key] += [[lo, hi]] if hi <= 360 + 1e-6 else [[lo, 360.0], [0.0, hi - 360]]
            else:
                ends = sorted([tuple(round(v, 2) for v in c[1][0]), tuple(round(v, 2) for v in c[1][-1])])
                free[(*ends, round(sum(p[0] + p[1] for p in c[1]) / len(c[1]), 1))] = c
        return lines, arcs, free
    lines, arcs, free = sort(curves)
    m_lines, m_arcs, m_free = sort(minus)
    out = []
    for (dx, dy, off), spans in lines.items():
        for lo, hi in spans_minus(spans_union(spans), spans_union(m_lines.get((dx, dy, off), []))):
            out.append(["l", *(R(v) for v in (lo * dx - off * dy, lo * dy + off * dx, hi * dx - off * dy, hi * dy + off * dx))])
    for (cx, cy, r), spans in arcs.items():
        done = spans_minus(spans_union(spans), spans_union(m_arcs.get((cx, cy, r), [])))
        if len(done) > 1 and done[0][0] < 1e-4 and done[-1][1] > 360 - 1e-4:
            first = done.pop(0)
            done[-1][1] += first[1]
        out += [["a", R(cx), R(cy), R(r), R(lo), R(hi)] for lo, hi in done]
    out += [["p", [[R(x, 4), R(y, 4)] for x, y in c[1]]] for k, c in free.items() if k not in m_free]
    return out


def hidden_lines(shape, axes, hidden):
    u, _, d = axes
    algo = HLRBRep_Algo()
    algo.Add(shape)
    algo.Projector(HLRAlgo_Projector(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(*d), gp_Dir(*u))))
    algo.Update()
    algo.Hide()
    to = HLRBRep_HLRToShape(algo)

    def take(*names):
        out = []
        for name in names:
            comp = getattr(to, name)()
            if comp is None or comp.IsNull():
                continue
            BRepLib.BuildCurves3d_s(comp)
            out += [curve(e.wrapped) for e in bd.Compound(comp).edges()]
        return out
    seen = take("VCompound", "OutLineVCompound")
    return merge(seen), merge(take("HCompound", "OutLineHCompound"), seen) if hidden else []


def loop(wire, axes, tol=0.05):
    """A wire as one closed polyline in the view."""
    u, v, _ = axes
    pts = []
    for e in bd.Wire(wire).order_edges():
        c = BRepAdaptor_Curve(e.wrapped)
        g = GCPnts_TangentialDeflection(c, 0.12, tol)
        part = [(g.Value(i + 1).X(), g.Value(i + 1).Y(), g.Value(i + 1).Z()) for i in range(g.NbPoints())]
        part = [(float(np.dot(p, u)), float(np.dot(p, v))) for p in part]
        if pts and math.dist(pts[-1], part[0]) > math.dist(pts[-1], part[-1]):
            part.reverse()
        if len(pts) == len(part) and math.dist(pts[-1], part[0]) > 1e-3 and math.dist(pts[0], part[0]) < 1e-3:
            pts.reverse()
        pts += part if not pts else part[1:]
    return [[R(x, 4), R(y, 4)] for x, y in pts]


def cut_away(shape, view, axes, size):
    """Takes off what lies between the viewer and the cutting line; the line is given in model points across the parent view."""
    _, _, d = axes
    line = [np.array(p, float) for p in view["cut"]]
    along = np.array(view["cutDir"], float)
    along /= np.linalg.norm(along)
    span = np.cross(d, along)
    span *= np.sign(np.dot(span, line[-1] - line[0]))
    ends = [line[0] - span * size, *line[1:-1], line[-1] + span * size]
    ring = [*ends, ends[-1] + d * size, ends[0] + d * size]
    poly = BRepBuilderAPI_MakePolygon()
    for p in ring:
        poly.Add(gp_Pnt(*(p - along * size)))
    poly.Close()
    tool = BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(poly.Wire()).Face(), gp_Vec(*(along * 2 * size))).Shape()
    return BRepAlgoAPI_Cut(shape, tool).Shape(), [float(np.dot(p, d)) for p in line]


def cut_faces(shape, depths, axes):
    u, v, d = axes
    out = []
    for f in bd.Shape.cast(shape).faces():
        s = BRepAdaptor_Surface(f.wrapped)
        if s.GetType() != GeomAbs_Plane:
            continue
        n = s.Plane().Axis().Direction()
        if abs(abs(np.dot((n.X(), n.Y(), n.Z()), d)) - 1) > 1e-6:
            continue
        o = s.Plane().Location()
        if min(abs(np.dot((o.X(), o.Y(), o.Z()), d) - t) for t in depths) > 1e-4:
            continue
        nf = f.normal_at()
        if np.dot((nf.X, nf.Y, nf.Z), d) < 0:
            continue
        out.append([loop(f.outer_wire().wrapped, axes), *(loop(w.wrapped, axes) for w in f.inner_wires())])
    return out


# --- features -----------------------------------------------------------------------------------------------------------------
def features(shape):
    """Holes, slots, bosses, radii and flat faces, read from the exact surfaces."""
    cyl, cones, planes = defaultdict(list), [], defaultdict(float)
    solid = bd.Shape.cast(shape)
    for f in solid.faces():
        s = BRepAdaptor_Surface(f.wrapped)
        if s.GetType() == GeomAbs_Plane:
            n = f.normal_at()
            for i, name in enumerate("xyz"):
                if abs(abs((n.X, n.Y, n.Z)[i]) - 1) < 1e-6:
                    c = f.center()
                    planes[(name, R((c.X, c.Y, c.Z)[i], 3), 1 if (n.X, n.Y, n.Z)[i] > 0 else -1)] += f.area
        elif s.GetType() in (GeomAbs_Cylinder, GeomAbs_Cone):
            g = s.Cylinder() if s.GetType() == GeomAbs_Cylinder else s.Cone()
            a = np.array([getattr(g.Axis().Direction(), k)() for k in "XYZ"])
            if a[np.argmax(abs(a))] < 0:
                a = -a
            o = np.array([getattr(g.Axis().Location(), k)() for k in "XYZ"])
            o = o - a * np.dot(o, a)
            box = [np.dot((p.X, p.Y, p.Z), a) for p in (v.center() for v in f.vertices())] or [0, 0]
            sweep = math.degrees(abs(s.LastUParameter() - s.FirstUParameter()))
            mid = s.Value((s.FirstUParameter() + s.LastUParameter()) / 2, (s.FirstVParameter() + s.LastVParameter()) / 2)
            m = np.array([mid.X(), mid.Y(), mid.Z()])
            out = m - o - a * np.dot(m - o, a)
            n = f.normal_at(bd.Vector(*m))
            hollow = float(np.dot((n.X, n.Y, n.Z), out)) < 0
            if s.GetType() == GeomAbs_Cylinder:
                key = (*(round(x, 3) + 0.0 for x in a), *(round(x, 2) + 0.0 for x in o), round(g.Radius(), 3), hollow)
                cyl[key].append((min(box), max(box), sweep, out / (np.linalg.norm(out) or 1)))
            else:
                cones.append({"axis": a, "o": o, "lo": min(box), "hi": max(box), "angle": R(2 * abs(math.degrees(g.SemiAngle())), 2), "hollow": hollow,
                              "d": R(2 * max(np.linalg.norm(np.cross(np.array([v.center().X, v.center().Y, v.center().Z]) - o, a)) for v in f.vertices()), 3)})
    inside = BRepClass3d_SolidClassifier(shape)

    def solid_at(p):
        inside.Perform(gp_Pnt(*(float(x) for x in p)), 1e-5)
        return inside.State() == TopAbs_IN
    holes, bosses, radii, halves = [], [], defaultdict(int), []
    for key, group in cyl.items():
        a, o, r, hollow = np.array(key[:3]), np.array(key[3:6]), key[6], key[7]
        for lo, hi in spans_union([[g[0], g[1]] for g in group]):
            here = [g for g in group if g[0] >= lo - 1e-3 and g[1] <= hi + 1e-3]
            turn = sum(g[2] for g in here if abs(g[0] - here[0][0]) < 1e-3) if len(here) > 1 else here[0][2]
            item = {"axis": [R(x, 4) for x in a], "at": [R(x, 4) for x in o + a * (lo + hi) / 2], "d": R(2 * r, 3), "from": R(lo, 3), "to": R(hi, 3)}
            if turn > 350:
                if hollow:
                    item["through"] = not solid_at(o + a * (lo - 0.05)) and not solid_at(o + a * (hi + 0.05))
                    for c in cones:
                        if c["hollow"] and abs(np.dot(c["axis"], a)) > 0.9999 and np.linalg.norm(c["o"] - o) < 0.02 and c["lo"] < hi + 0.01 and c["hi"] > lo - 0.01 and c["d"] > 2 * r + 0.05:
                            item["sink"] = {"d": c["d"], "angle": c["angle"]}
                    holes.append(item)
                else:
                    bosses.append(item)
            elif hollow and 170 < turn < 190:
                halves.append((a, o, r, lo, hi, here[0][3], item))
            else:
                radii[(R(r, 3), hollow)] += 1
    # A wider hole on the same axis that starts where the narrow one ends is its counterbore, not a hole of its own.
    for wide in sorted(list(holes), key=lambda x: -x["d"]):
        for thin in holes:
            if thin["d"] < wide["d"] - 0.05 and "bore" not in thin and np.allclose(thin["axis"], wide["axis"], atol=1e-3) and np.linalg.norm(np.cross(np.array(thin["at"]) - wide["at"], thin["axis"])) < 0.02 and min(abs(thin["to"] - wide["from"]), abs(thin["from"] - wide["to"])) < 0.02:
                thin["bore"] = {"d": wide["d"], "depth": R(wide["to"] - wide["from"], 3)}
                holes.remove(wide)
                break
    slots = []
    while halves:
        a, o, r, lo, hi, out, item = halves.pop(0)
        best = min((h for h in halves if abs(h[2] - r) < 1e-3 and np.linalg.norm(h[0] - a) < 1e-3 and abs(h[3] - lo) < 0.01 and np.dot(h[5], out) < -0.999 and abs(np.dot((h[1] - o) / (np.linalg.norm(h[1] - o) or 1), out)) > 0.999),
                   key=lambda h: np.linalg.norm(h[1] - o), default=None)
        if best is None:
            radii[(R(r, 3), True)] += 1
            continue
        halves = [h for h in halves if h is not best]
        slots.append({**item, "at": [R(x, 4) for x in (o + best[1]) / 2 + a * (lo + hi) / 2], "w": R(2 * r, 3), "l": R(np.linalg.norm(best[1] - o) + 2 * r, 3), "along": [R(x, 4) for x in out],
                      "through": not solid_at((o + best[1]) / 2 + a * (lo - 0.05)) and not solid_at((o + best[1]) / 2 + a * (hi + 0.05))})
    b = solid.bounding_box()
    return {"box": [[R(b.min.X), R(b.min.Y), R(b.min.Z)], [R(b.max.X), R(b.max.Y), R(b.max.Z)]], "volume": R(solid.volume, 3), "solids": len(solid.solids()), "valid": bool(solid.is_valid),
            "holes": holes, "slots": slots, "bosses": bosses, "radii": [{"r": r, "inside": h, "count": n} for (r, h), n in sorted(radii.items())],
            "planes": [{"axis": k[0], "at": k[1], "side": k[2], "area": R(v, 2)} for k, v in sorted(planes.items())]}


def flat_dxf(file):
    """A flat pattern: cut lines are visible, lines on a layer named like BEND are bend lines."""
    seen, bends = [], []
    for e in ezdxf.readfile(file).modelspace():
        kind, to = e.dxftype(), bends if "BEND" in e.dxf.layer.upper() or "BIEG" in e.dxf.layer.upper() else seen
        parts = list(e.virtual_entities()) if kind in ("LWPOLYLINE", "POLYLINE") else [e]
        for p in parts:
            if p.dxftype() == "LINE":
                to.append(("l", p.dxf.start.x, p.dxf.start.y, p.dxf.end.x, p.dxf.end.y))
            elif p.dxftype() == "CIRCLE":
                to.append(("a", p.dxf.center.x, p.dxf.center.y, p.dxf.radius, 0.0, 360.0))
            elif p.dxftype() == "ARC":
                lo = p.dxf.start_angle % 360
                to.append(("a", p.dxf.center.x, p.dxf.center.y, p.dxf.radius, lo, lo + (p.dxf.end_angle - p.dxf.start_angle) % 360))
            elif p.dxftype() in ("SPLINE", "ELLIPSE"):
                to.append(("p", [(q.x, q.y) for q in p.flattening(0.01)]))
    return merge(seen), merge(bends)


# --- assemblies: depth buffer for colour and visibility, exact edges for the lines ------------------------------------------------
def mesh(shape):
    """Triangles, their normals and the sharp edges and outline candidates of one part, in its own place."""
    BRepLib.EncodeRegularity_s(shape, 0.02)
    BRepMesh_IncrementalMesh(shape, 0.08, False, 0.25, True)
    tri, lines, sides = [], [], []
    solid = bd.Shape.cast(shape)
    for f in solid.faces():
        loc = TopLoc_Location()
        t = BRep_Tool.Triangulation_s(f.wrapped, loc)
        if t is None:
            continue
        m = loc.Transformation()
        nodes = np.array([(p.X(), p.Y(), p.Z()) for p in (t.Node(i + 1).Transformed(m) for i in range(t.NbNodes()))])
        idx = np.array([t.Triangle(i + 1).Get() for i in range(t.NbTriangles())]) - 1
        if f.wrapped.Orientation() == TopAbs_REVERSED:
            idx = idx[:, ::-1]
        tri.append(nodes[idx])
        if BRepAdaptor_Surface(f.wrapped).GetType() != GeomAbs_Plane:
            pairs = defaultdict(list)
            for k, (a, b, c) in enumerate(idx):
                for e in ((a, b), (b, c), (c, a)):
                    pairs[tuple(sorted(e))].append(k)
            n = np.cross(nodes[idx][:, 1] - nodes[idx][:, 0], nodes[idx][:, 2] - nodes[idx][:, 0])
            sides += [np.concatenate([nodes[a], nodes[b], n[ks[0]], n[ks[1]]]) for (a, b), ks in pairs.items() if len(ks) == 2]
    owner = defaultdict(list)
    for f in solid.faces():
        for e in f.edges():
            owner[e.wrapped.TShape().__hash__()].append((e, f))
    for own in owner.values():
        e = own[0][0]
        if BRep_Tool.Degenerated_s(e.wrapped):
            continue
        if len(own) == 2 and (own[0][1].wrapped.IsSame(own[1][1].wrapped) or BRep_Tool.Continuity_s(e.wrapped, own[0][1].wrapped, own[1][1].wrapped).value > 0):
            continue
        g = GCPnts_TangentialDeflection(BRepAdaptor_Curve(e.wrapped), 0.15, 0.03)
        lines.append(np.array([(g.Value(i + 1).X(), g.Value(i + 1).Y(), g.Value(i + 1).Z()) for i in range(g.NbPoints())]))
    return (np.concatenate(tri) if tri else np.zeros((0, 3, 3))), lines, np.array(sides).reshape(-1, 12)


def load_meshes(file):
    st = os.stat(file)
    key = hashlib.sha256(f"3|{os.path.abspath(file)}|{st.st_size}|{st.st_mtime_ns}".encode()).hexdigest()[:24]
    store = os.path.join(tempfile.gettempdir(), f"clanker-drawing-{os.getuid() if hasattr(os, 'getuid') else 'u'}")
    os.makedirs(store, mode=0o700, exist_ok=True)
    path = os.path.join(store, key + ".npz")
    if os.path.exists(path):
        with np.load(path) as z:  # allow_pickle stays off: the cache holds plain arrays
            names, out = json.loads(str(z["names"])), []
            for i, (label, color) in enumerate(names):
                pts, cuts = z[f"l{i}"], z[f"c{i}"]
                out.append({"label": label, "color": color, "tri": z[f"t{i}"], "lines": np.split(pts, cuts) if len(pts) else [], "sides": z[f"s{i}"]})
        return out
    out = []
    for leaf in leaves(step.read(file)):
        tri, lines, sides = mesh(leaf["shape"])
        out.append({"label": leaf["label"], "color": leaf["color"], "tri": tri, "lines": lines, "sides": sides})
    data = {"names": np.array(json.dumps([[p["label"], p["color"]] for p in out]))}
    for i, p in enumerate(out):
        data |= {f"t{i}": p["tri"].astype("f4"), f"s{i}": p["sides"].astype("f4"), f"l{i}": np.concatenate(p["lines"]).astype("f4") if p["lines"] else np.zeros((0, 3), "f4"),
                 f"c{i}": np.cumsum([len(q) for q in p["lines"]])[:-1].astype("i4") if p["lines"] else np.zeros(0, "i4")}
    np.savez(path + ".part.npz", **data)
    os.replace(path + ".part.npz", path)
    return out


def raster(tri, w, h):
    """Nearest triangle and its depth for every pixel. tri: (n, 3, 3) in pixels, depth towards the viewer."""
    depth, near = np.full(w * h, -1e9, "f4"), np.full(w * h, -1, "i4")
    who = np.arange(len(tri))
    while True:  # halve long triangles across their longest side, so that no box is mostly empty
        low, high = tri[:, :, :2].min(1), tri[:, :, :2].max(1)
        inside = (high > 0).all(1) & (low < [w, h]).all(1)
        tri, who = tri[inside], who[inside]
        big = (high - low).max(1)[inside] > 24
        if not big.any():
            break
        t, o = tri[big], who[big]
        side = np.argmax(np.linalg.norm(t[:, [1, 2, 0], :2] - t[:, :, :2], axis=2), axis=1)
        n = np.arange(len(t))
        p, q, r = t[n, side], t[n, (side + 1) % 3], t[n, (side + 2) % 3]
        m = (p + q) / 2
        tri, who = np.concatenate([tri[~big], np.stack([p, m, r], 1), np.stack([m, q, r], 1)]), np.concatenate([who[~big], o, o])
    lo = np.floor(tri[:, :, :2].min(1)).astype(int)
    tri = tri.astype("f4")
    size = (np.ceil(tri[:, :, :2].max(1)).astype(int) - lo).max(1) + 1
    a, b, c = tri[:, 0], tri[:, 1], tri[:, 2]
    area = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])

    def cover(job):
        """The pixels a batch of equally sized triangles covers: place, depth, triangle."""
        t, k = job
        gy, gx = (g.ravel() for g in np.mgrid[0:k, 0:k])
        x, y = lo[t, 0, None] + gx, lo[t, 1, None] + gy
        px, py = (x + 0.5 - a[t, 0, None]).astype("f4"), (y + 0.5 - a[t, 1, None]).astype("f4")
        w1 = (px * (c[t, 1] - a[t, 1])[:, None] - py * (c[t, 0] - a[t, 0])[:, None]) / area[t, None]
        w2 = ((b[t, 0] - a[t, 0])[:, None] * py - (b[t, 1] - a[t, 1])[:, None] * px) / area[t, None]
        row, col = np.nonzero((w1 >= -1e-5) & (w2 >= -1e-5) & (w1 + w2 <= 1 + 1e-5) & (x >= 0) & (y >= 0) & (x < w) & (y < h))
        t = t[row]
        return y[row, col] * w + x[row, col], a[t, 2] + w1[row, col] * (b[t, 2] - a[t, 2]) + w2[row, col] * (c[t, 2] - a[t, 2]), who[t]

    jobs, sizes = [], (0, 2, 3, 4, 6, 8, 12, 16, 20, 26)
    for small, k in zip(sizes, sizes[1:]):
        pick = np.nonzero((size <= k) & (size > small) & (abs(area) > 1e-9))[0]
        batch = 1_000_000 // (k * k)
        jobs += [(pick[s:s + batch], k) for s in range(0, len(pick), batch)]
    with ThreadPoolExecutor(min(6, os.cpu_count() or 1)) as pool:
        for at, z, owner in pool.map(cover, jobs):
            np.maximum.at(depth, at, z)
            win = z >= depth[at]
            near[at[win]] = owner[win]
    return depth.reshape(h, w), near.reshape(h, w)


def visible(lines, whole, pix, behind, edge, bias, mm):
    """The parts of all lines that nothing covers, as pixel polylines: (between two parts, inside one part). All lines are tested in one go."""
    if not lines:
        return [], []
    q, count = pix(np.concatenate(lines)), np.array([len(line) for line in lines])
    owner = np.repeat(np.arange(len(lines)), count)
    a = np.nonzero(owner[1:] == owner[:-1])[0]  # segment i runs from point a[i] to a[i] + 1
    long = np.linalg.norm(q[a + 1, :2] - q[a, :2], axis=1)
    total = np.bincount(owner[a], long, len(lines))
    a = a[(total >= np.where(whole, 0.5, 0.05) * mm)[owner[a]]]
    if not len(a):
        return [], []
    long = np.linalg.norm(q[a + 1, :2] - q[a, :2], axis=1)
    steps = np.maximum(1, np.ceil(long / 2).astype(int))
    seg = np.repeat(np.arange(len(a)), steps)
    k = np.arange(len(seg)) - np.repeat(np.cumsum(steps) - steps, steps)
    f = lambda t: q[a[seg]] + (q[a[seg] + 1] - q[a[seg]]) * (t / steps[seg])[:, None]
    mid, h, w = f(k + 0.5), *behind.shape
    x, y = np.clip(mid[:, 0].astype(int), 0, w - 1), np.clip(mid[:, 1].astype(int), 0, h - 1)
    kind = np.where(mid[:, 2] + bias >= behind[y, x], 1 + (ndi.uniform_filter1d(edge[y, x].astype("f4"), 9) > 0.5), 0)
    own = owner[a[seg]]
    start = np.concatenate([[True], (kind[1:] != kind[:-1]) | (own[1:] != own[:-1])])
    first, begin, end = np.nonzero(start)[0], f(k), f(k + 1)
    last = np.concatenate([first[1:], [len(seg)]]) - 1
    corner = k == 0
    out = ([], [])
    for i, j in zip(first, last):
        if not kind[i] or (whole[own[i]] and j - i < 1):
            continue
        run = begin[i:j + 1][corner[i:j + 1] | (np.arange(i, j + 1) == i)]
        out[2 - kind[i]].append(np.concatenate([run[:, :2], end[j:j + 1, :2]]))
    return out


def facing(tri):
    """Which triangles of a closed body look at the viewer; all of them when the body is open."""
    x = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    mid = tri.reshape(-1, 3).mean(0)
    if np.linalg.norm(x.sum(0)) > 1e-3 * np.linalg.norm(x, axis=1).sum():
        return np.ones(len(tri), bool)
    return x[:, 2] * np.sign(np.einsum("ij,ij->", tri[:, 0] - mid, x)) > 0


def assembly_view(parts, view):
    """view.parts: per part {item, shift: [x, y, z], fill: "#rrggbb"} or null when it is left out."""
    axes = frame(view)
    m = np.array(axes)
    use = [(p, s) for p, s in zip(parts, view["parts"]) if s and len(p["tri"])]
    if not use:
        raise ValueError(f"view {view['id']} shows no part")
    tris = [(p["tri"] + np.array(s["shift"])) @ m.T for p, s in use]
    allp = np.concatenate([t.reshape(-1, 3) for t in tris])
    lo, hi = allp[:, :2].min(0), allp[:, :2].max(0)
    if view.get("measure"):
        return {"box": [*(R(x, 3) for x in lo), *(R(x, 3) for x in hi)]}
    ppm = min(view["scale"] * 9, 3400 / max(hi - lo))  # 9 pixels per paper millimetre: only the flat colour is a picture, the lines are vectors
    w, h = (int(x) + 9 for x in np.ceil((hi - lo) * ppm))
    pix = lambda q: np.stack([(q[..., 0] - lo[0]) * ppm + 4, (hi[1] - q[..., 1]) * ppm + 4, q[..., 2]], -1)
    big = pix(np.concatenate(tris))
    of = np.repeat(np.arange(len(use)), [len(t) for t in tris])
    front = np.concatenate([facing(t) for t in tris])
    depth, near = raster(big[front], w, h)
    near = np.where(near >= 0, np.nonzero(front)[0][near], -1)
    item_ids = np.array([s["item"] for _, s in use])
    items = np.where(near >= 0, item_ids[of[np.maximum(near, 0)]], -1)
    # Flat colour with a little shading: enough to read a form, light enough for black lines on top.
    world = np.concatenate(tris)
    n = np.cross(world[:, 1] - world[:, 0], world[:, 2] - world[:, 0])
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    light = 0.80 + 0.20 * np.clip(abs(n @ np.array([-0.35, 0.55, 0.76])), 0, 1)
    fill = np.array([[int(s["fill"][i:i + 2], 16) for i in (1, 3, 5)] for _, s in use], float)
    rgba = np.zeros((h, w, 4), "u1")
    on = near >= 0
    rgba[on, :3] = np.clip(fill[of[near[on]]] * light[near[on], None], 0, 255).astype("u1")
    rgba[on, 3] = 255
    png = io.BytesIO()
    Image.fromarray(rgba).quantize(128, method=Image.Quantize.FASTOCTREE).save(png, "PNG", optimize=True)

    behind = ndi.minimum_filter(np.where(on, depth, -1e9), 3)
    edge = np.zeros((h, w), bool)
    for ax in (0, 1):
        d = np.diff(items, axis=ax) != 0
        edge[(slice(None, -1), slice(None))[ax] if ax == 0 else slice(None), slice(None) if ax == 0 else slice(None, -1)] |= d
    edge = ndi.binary_dilation(edge, iterations=2)
    lines, whole = [], []
    for p, s in use:
        shift = np.array(s["shift"])
        lines += [line + shift for line in p["lines"]]
        whole += [True] * len(p["lines"])
        sd = p["sides"]
        if len(sd):  # the outline of a curved face runs where it turns away from the viewer
            turn = sd[(sd[:, 6:9] @ m[2]) * (sd[:, 9:12] @ m[2]) < 0, :6].reshape(-1, 2, 3) + shift
            lines += list(turn)
            whole += [False] * len(turn)
    wide, thin = visible(lines, np.array(whole, bool), lambda q: pix(q @ m.T), behind, edge, 2.5 / ppm, ppm / view["scale"])
    place = lambda run: [[R(x, 3), R(y, 3)] for x, y in np.stack([(run[:, 0] - 4) / ppm + lo[0], hi[1] - (run[:, 1] - 4) / ppm], -1)]
    wide, thin = [place(r) for r in wide], [place(r) for r in thin]
    anchors = {}
    small = items[::3, ::3]
    for item in np.unique(small[small >= 0]):
        ys, xs = np.nonzero(small == item)
        y0, x0 = ys.min(), xs.min()
        mask = np.pad(small[y0:ys.max() + 1, x0:xs.max() + 1] == item, 1)
        dist = ndi.distance_transform_edt(mask)
        y, x = np.unravel_index(np.argmax(dist), dist.shape)
        anchors[int(item)] = [R(((x + x0 - 1) * 3 - 4) / ppm + lo[0], 3), R(hi[1] - ((y + y0 - 1) * 3 - 4) / ppm, 3), R(dist[y, x] * 3 / ppm, 3)]
    centres = {}
    for i, (p, s) in enumerate(use):
        c = (p["tri"].reshape(-1, 3).min(0) + p["tri"].reshape(-1, 3).max(0)) / 2
        a, b = m @ (c + np.array(s.get("home", [0, 0, 0]))), m @ (c + np.array(s["shift"]))
        centres.setdefault(int(s["item"]), []).append([[R(a[0], 3), R(a[1], 3)], [R(b[0], 3), R(b[1], 3)]])
    return {"box": [*(R(x, 3) for x in lo), *(R(x, 3) for x in hi)], "image": base64.b64encode(png.getvalue()).decode(), "imageBox": [R(lo[0] - 4 / ppm, 4), R(hi[1] + 4 / ppm - h / ppm, 4), R(w / ppm, 4), R(h / ppm, 4)],
            "wide": wide, "thin": thin, "anchors": anchors, "centres": centres}


def in_the_way(parts, moving, fixed, direction):
    """Fixed parts that stop `moving` from coming in from `direction`. Seen from there, nothing may lie in front of the back of a part."""
    d = np.array(direction, float)
    m = np.array(frame({"dir": d, "up": [0, 0, 1] if abs(d[2]) < 0.99 * np.linalg.norm(d) else [0, 1, 0]}))
    blocked = set()
    for p in moving:
        own = parts[p]["tri"] @ m.T
        lo, hi = own.reshape(-1, 3).min(0), own.reshape(-1, 3).max(0)
        ppm = min(8, 320 / max(*(hi - lo)[:2], 1))
        w, h = (int(x) + 3 for x in np.ceil((hi - lo)[:2] * ppm))
        pix = lambda q: np.stack([(q[..., 0] - lo[0]) * ppm + 1, (q[..., 1] - lo[1]) * ppm + 1, q[..., 2]], -1)
        near = []
        for f in fixed:
            q = parts[f]["tri"] @ m.T
            a, b = q.reshape(-1, 3).min(0), q.reshape(-1, 3).max(0)
            if (a[:2] < hi[:2]).all() and (b[:2] > lo[:2]).all() and b[2] > lo[2] + 0.3:
                keep = (q[..., :2].min(1) < hi[:2]).all(1) & (q[..., :2].max(1) > lo[:2]).all(1)
                if keep.any():
                    near.append((f, q[keep]))
        if not near:
            continue
        back, _ = raster(pix(own) * [1, 1, -1], w, h)
        back = np.where(back > -1e8, -back, 1e9)
        front, who = raster(pix(np.concatenate([q for _, q in near])), w, h)
        # Threads, press fits and touching walls overlap in a thin ring; an obstacle is thicker than 1.2 mm.
        core = ndi.distance_transform_edt(np.pad(front > back + 0.3, 1))[1:-1, 1:-1] > 0.6 * ppm
        if core.any():
            owner = np.repeat([f for f, _ in near], [len(q) for _, q in near])
            blocked |= {int(f) for f in np.unique(owner[who[core]])}
    return sorted(blocked)


def paths(parts, steps):
    out = []
    for step_ in steps:
        found = []
        for move in step_["moves"]:
            if not any(move["dir"]) or not move["parts"] or not step_["fixed"]:
                continue
            by = in_the_way(parts, move["parts"], step_["fixed"], move["dir"])
            if by:
                axes = {s + "xyz"[i]: [(1 if s == "+" else -1) * (k == i) for k in range(3)] for i in range(3) for s in "+-"}
                found.append({"item": move["item"], "dir": move["dir"], "by": by, "free": [n for n, d in axes.items() if not in_the_way(parts, move["parts"], step_["fixed"], d)]})
        out.append(found)
    return out


def main(request, answer):
    with open(request, encoding="utf8") as f:
        req = json.load(f)
    out, shapes = {"views": {}}, {}
    if req["kind"] == "parts":
        st = load_meshes(req["file"])
        out["parts"] = [{"label": p["label"], "color": p["color"], "size": [R(x, 2) for x in np.ptp(p["tri"].reshape(-1, 3), 0)] if len(p["tri"]) else [0, 0, 0], "triangles": len(p["tri"]),
                         "box": [[R(x, 2) for x in p["tri"].reshape(-1, 3).min(0)], [R(x, 2) for x in p["tri"].reshape(-1, 3).max(0)]] if len(p["tri"]) else None} for p in st]
    if req["kind"] == "paths":
        out["steps"] = paths(load_meshes(req["file"]), req["steps"])
    if req["kind"] == "assembly":
        parts = load_meshes(req["file"])
        for view in req["views"]:
            out["views"][view["id"]] = assembly_view(parts, view)
    if req["kind"] == "part":
        def shape_of(file):
            if file not in shapes:
                node = step.read(file)
                found = leaves(node)
                one = found[0]["shape"] if len(found) == 1 else bd.Compound([bd.Shape.cast(x["shape"]) for x in found]).wrapped
                BRepLib.EncodeRegularity_s(one, 0.02)
                shapes[file] = one
            return shapes[file]
        out["features"] = features(shape_of(req["file"]))
        lo, hi = (np.array(p) for p in out["features"]["box"])
        size = float(np.linalg.norm(hi - lo)) * 2 + 10
        for view in req["views"]:
            if view.get("file", "").lower().endswith(".dxf"):
                seen, bends = flat_dxf(view["file"])
                out["views"][view["id"]] = {"visible": seen, "hidden": [], "bends": bends, "cuts": []}
                continue
            axes, body, faces = frame(view), shape_of(view.get("file") or req["file"]), []
            if view.get("cut"):
                body, depths = cut_away(body, view, axes, size)
                BRepLib.EncodeRegularity_s(body, 0.02)
                faces = cut_faces(body, depths, axes)
            seen, hid = hidden_lines(body, axes, view.get("hidden", False))
            out["views"][view["id"]] = {"visible": seen, "hidden": hid, "bends": [], "cuts": faces}
    with open(answer, "w", encoding="utf8") as f:
        json.dump(out, f, separators=(",", ":"))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
