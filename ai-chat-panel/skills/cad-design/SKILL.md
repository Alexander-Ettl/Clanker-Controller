---
name: cad-design
description: Use when designing or reviewing a physical product, enclosure, housing, bracket, handle, fixture or mechanism in CAD and it must look and feel professional - industrial design quality, intuitive to use, manufacturable. Wraps the SolidCraft (solidcraft-*) and build123d modeling skills with a design brief, Dieter Rams' ten principles, form-language and ergonomics rules, and a render-and-critique loop. Also use to critique or improve an AI-generated CAD model that works but looks crude.
metadata:
  author: Clanker Controller
---

# CAD design

A correct solid is not yet a good product. This skill adds the design layer on top of the modeling skills: decide what the object should be and feel like, build it with numbers, then look at it and criticise it against Dieter Rams' ten principles until it holds up.

It does not replace a modeling skill. Pick the backend, load its skill, and follow it for commands, ids and traps:

| Backend | Load first | Also |
|---|---|---|
| SolidCraft MCP (`batch`, `execute`, `measure`) | `solidcraft-modeling`; `solidcraft-editing` for changes; `solidcraft-sheetmetal`, `solidcraft-mechanisms`, `solidcraft-checking` as the part needs | Parametric `.sc` designs, sheet metal flat patterns, joints |
| build123d MCP (`execute`, `measure`, `render_view`, `validate`) | `b123d-modeling` (`install_skill` or `build123d://skill/modeling`); `b123d-edit` for changes | `analyze_printability`, `design_audit`, `export` gate |
| Onshape | `onshape-featurescript` | Custom features that carry the design rules into Onshape |
| Circuit board inside the product | `electrical-engineering` | Board outline, connector and mounting-hole hand-off |

If none is connected, say so and ask which tool to use. Do not fall back to loose scripts that nobody can re-run.

## 1. Brief (before any geometry)

Ask only what you cannot infer, in one message. Write the answers into a 6-line brief and keep it at the top of the model script or `DESIGN.md`:

1. **Who and where:** the user, the environment (desk, workshop, outdoors, wet, gloved), one-handed or two.
2. **Primary action:** the one thing the object is for. Everything else is secondary.
3. **Process and material:** FDM, resin, injection molding, CNC, sheet metal, cast. This sets radii, walls, draft and parting lines (`reference/dfm-quick.md`). Default to FDM PETG/PLA when unstated and say so.
4. **Hard numbers:** envelope, mating parts (board, battery, motor, screws), loads, quantity.
5. **Character:** three adjectives (for example *calm, precise, friendly*). They decide radii and details, not decoration.
6. **Hero view:** the angle people will see first (usually front three-quarter, or the hand position).

Name the product's **one hero feature** (a single large radius, a light slot, a visible grip). Every other surface supports it quietly.

## 2. Design intent, then numbers

Before the first call write, in plain words: the silhouette (what shape from 3 m away), the stance (how it sits or hangs), the form language (`reference/form-language.md`: one radius family, one gap width, one parting-line logic), and the interaction map (what the hand touches, in which order).

Then the parameter block, all dimensions named: envelope, wall, the **radius family** (`R_OUT`, `R_IN = R_OUT - wall`, `R_EDGE`), gap and shadow-line width, button size and pitch, screw boss sizes, clearances. Derive instead of retyping: inner radii come from outer radii and wall, so a change stays coherent. SolidCraft: parameters with ranges in the comment; build123d: top-level named numbers (`design_audit` then shows which are brittle).

Look up human dimensions in `reference/ergonomics.md` rather than guessing.

For a revision against a preferred reference, identify the few visible geometry
decisions that define it, such as a continuous corner rollover, an inset control
surface, or the way an opening blends into the shell. Compare those features
in matched untextured or neutral studio views before adding detail. Specify
which dimensions and interfaces govern the revision when the reference differs
from the brief.

## 3. Build

Follow the backend skill's staging. Design-specific order:

1. Main volume and silhouette. Check proportions before detail.
2. Outer fillets and the radius family, then shell. Fillet before shell so wall thickness stays uniform.
3. Parting line and joint (lip, snap, screw bosses), then openings and controls.
4. Surface details last: grip texture, vents, light slots, text. Cut each detail with one feature so it can be changed alone.
5. Fasteners and fits: use the clearance table in `reference/dfm-quick.md`; never put a nominal-size hole where a screw must slide or a part must press.

Rules that apply at every step:
- No sharp external edge on anything a hand touches (minimum `R_EDGE`). A deliberate crisp edge is allowed on one feature and must be intentional.
- Every feature needs a reason in the brief (function, assembly, process, or the hero). A feature without one is deleted, not softened (Rams 10).
- Symmetry is the default; asymmetry must be visible and purposeful (a cable exit, a thumb rest).
- Keep a single global gap and shadow-line width. Two near-equal gaps look like a mistake.

## 4. Look, measure, critique (never skip)

Verify numerically first, then visually:

- Backend checks: `measure` (volume, bbox), `validate` or the export gate, wall-thickness and printability (`analyze_printability` on build123d; `solidcraft-checking` walks for SolidCraft).
- Visual: run `bash scripts/review-shots.sh <model.step|stl|3mf> <outdir>` (relative to this skill folder). It writes four clay views, an x-ray (internals, wall uniformity), a section and a validation report using the Clanker preview. Open the PNGs. Do not judge a model you have not looked at; state any view you could not render.
- Score it with `reference/design-review.md`: Rams' ten principles, 0 to 2 each, with one line of evidence per score. Fix every 0 and any 1 on principles 2, 4, 6 and 8, then re-render. Stop after three rounds and report what is left.

Typical failures of AI-generated CAD (fix on sight): one fillet radius on everything; fillets that fail or vanish at small edges; boxes with a lid line but no real joint; holes with no clearance for the part they take; buttons flush with the surface and unlabeled; uneven wall thickness; floating or disconnected bodies; decorative detail with no function; text too small to print; inner and outer radii that do not nest; parts that cannot be removed from a mold or printed without supports.

## 5. Deliver

Report: the brief in two lines, the files (path), the key numbers (envelope, wall, radii, mass or volume), the scorecard table, the process assumptions, and what you could not verify (real print, real hand test, mating parts not measured). Include one tightly cropped hero image. Offer the next step: a print test, an exploded view, a sheet-metal or injection variant.

## Principles in one line each

Rams: innovative, useful, aesthetic, understandable, unobtrusive, honest, long-lasting, thorough in every detail, environmentally friendly, as little design as possible. The working rules for each are in `reference/rams-ten-principles.md`. Rams' principles are paraphrased there; read his own words at https://www.vitsoe.com/gb/about/good-design before quoting anything.
