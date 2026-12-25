---
name: clanker-drawings
description: Make ISO/DIN technical drawings, parts lists and assembly plans from the STEP of any CAD program with `clanker-preview drawing` - PDF, PNG and DXF, measured on the model and checked. Use when a part has to be made, inspected or assembled from paper. Not for renderings.
---

# Drawings to ISO/DIN from any STEP

`P=~/.clanker/clanker-preview`

```bash
$P drawing part.step --init part.drawing.json     # finds holes, slots, radii; writes a first drawing file
$P drawing part.drawing.json --png [--dxf]        # part.pdf, a picture per sheet, findings; exit 1 = something is missing
```

Works on the STEP of any program (needs `cad`). Every value is measured on the model. The tool does frame, title block, lettering, projection method 1, line types, spacing and checks. You decide what to show. `--init` dimensions every hole from one corner: replace that with what function and manufacture need. **Open the PNG, fix, repeat until it reads well.**

## Part

```json
{"source": "part.step", "lang": "de", "origin": [0, 0, 0],
 "title": {"title": "Lagerbock", "subtitle": "", "number": "LB-001", "owner": "", "logo": "x.png", "creator": "", "approver": "", "date": "2026-01-31", "revision": "A",
   "material": "EN AW-6082 T6", "density": 2.7, "tolerances": "ISO 22081\nDIN 2769", "surface": "Ra 6,3", "edges": ["−0,3", "+0,3"]},
 "sheets": [{"size": "A3", "scale": "1:1", "views": [], "dims": [], "notes": []}]}
```

`origin` is the datum corner; all coordinates below count from it. Without `size` and `scale` the tool picks them. Leave names empty that you do not know.

| View | |
|---|---|
| Main view first | `{"id": "front"}`; also `back`, `left`, `right`, `top`, `bottom`. The others line up with it |
| Picture | `{"id": "iso"}`, `"look": "iso-back"` or `[1,-1,0.8]` |
| Section | `{"id": "A", "cut": {"x": 45}}`; stepped: `"cut": [[x,y,z], …], "of": "top"` |
| Detail | `{"id": "Z", "detail": {"of": "A", "at": [x,y,z], "r": 6}, "scale": "2:1"}` |
| Flat pattern | `{"id": "flat", "flat": "part.dxf"}`, bend lines on a layer called BEND…; own origin at its lower left |
| Any | `scale`, `label`, `hidden: true`, `at: [x, y]` on paper, `free: true` (not in line) |

| Dimension (`"view"` always) | |
|---|---|
| Length | `"x": [0, 90]`, `y`, `z`; longer lists make a chain, `"style": "baseline"` or `"running"` (many holes). `side`: below, above, left, right. `tol`: `"±0,1"`, `"H7"`, `"+0,1/0"`. `ref: true` for (…). `"text": "⌀<>"` on turned shapes |
| Hole, slot, boss | `"hole": [x, y]` (the two axes the view shows), `"boss"`; count, depth, counterbore and countersink are found. `tol`, `thread: "M6"`, `note`, `tolerance` |
| Radius, angle | `"radius": [x, y], "r": 2, "count": 4`; `"angle": [p, corner, p]` |
| Datum, tolerance, surface | `"datum": "A", "point": […]`; `"tolerance": ["position", "⌀0,2", "A"], "point"`; `"surface": "Ra 1,6", "point"`; `"note": "…", "point"` |

Good sheets: main view as installed or as made. Each dimension once, in the view that shows the shape, from the datum faces. A section only where it answers a question. Diameters of turned shapes in the side view. No closed chains. Tolerances, material and process are not in the STEP: ask, never invent them.

## Assembly

`"assembly": true`, then:

- `groups`: `[{"id": "B", "name": "Drive", "explode": [0, 0, 110]}]`. One group per real subassembly; each gets a colour.
- `items`: `[{"pos": 1, "name": "", "spec": "ISO 4762 M4×8", "qty": 4, "parts": ["Screw_M4*"], "group": "B", "explode": [0, 0, 30]}]`. `parts` are names from the STEP. The tool reports parts without an item and wrong quantities.
- Sheets:
  - `{"size": "A2", "views": [{"id": "iso", "explode": true}], "list": true}`: item numbers, parts list, legend. A view takes `groups`, `hide`, `ghost`, `color: false`, `balloons: false`.
  - `{"size": "A3", "list": true}`: parts list alone.
  - `{"size": "A3", "steps": [{"title": "", "items": [4, "44:*Bracket*"], "from": {"4": [0, 0, 40], "*": [0, 0, 60]}}]}`: assembly plan. `from` is where a part comes from. The tool checks that straight way against everything already there, and names free directions. It cannot judge snaps, threads or tool access.

The checks cover completeness, collisions of text and the listed rules. They do not certify a standard or release a part: a person approves.
