# Strength studies: the study file

`P=~/.clanker/clanker-preview`

```bash
$P fea part.step                       # parts, faces, what touches (JSON). Add --occurrence NAME for one part of an assembly
$P fea part.step --study s.json --out run-a [--converge]
```

The summary goes to stderr, the full result to stdout and `run-a/result.json`. Exit 1 means a check failed; the result is still written. Open `run-a/result.glb` in the chat to see it. Units: mm, N, MPa, N·mm, kg.

## Keys

| Key | Meaning |
|---|---|
| `material` or `parts.{name}.material` | `{name, E_MPa, nu, yield_MPa, density_t_per_mm3}` |
| `fixtures` | `[{faces, type: "fixed"\|"roller"\|"hold"\|"edge", axes?: "xy"}]` (`hold` locks listed axes on faces; `edge` locks listed axes on the edge shared by two faces) |
| `loads` | Act in every case. Types below |
| `cases` | `[{name, loads}]`: solved separately, the worst one is shown. Every name must differ |
| `contacts` | `[{between: [A, B], friction: 0.15}]`: the parts may open and slide. Everything else that touches is bonded. A list such as `[0.1, 0.15, 0.2]` solves each value; give every joint a list of the same length |
| `slip_margin` | How far beyond the load the joint must hold (default 1.5, at least 1.1, because the sliding load is only good to 5 %) |
| `margin` | Safety factor asked for against yield (default 2) |
| `fatigue` | `{ultimate_MPa, kind: steel\|stainless\|aluminium\|cast_iron, load_ratio: -1, surface_factor, endurance_MPa, margin}`, per part under `parts` |
| `buckling` | Leave it out: a part that looks slender is checked by itself. `true` always checks, `{"margin": 4}` asks for another factor than 3, `false` never checks. Not together with `contacts` |
| `vehicle` | Makes braking, accelerating, cornering and bump cases for something carried on a vehicle |
| `mesh` | `{size_mm, refine: [{center_mm, radius_mm, size_mm}]}`. Leave it out at first |
| `checks` | `[{kind: "displacement", limit_mm, faces}]` |
| `probes` | `[{name, at_mm: [x, y, z], part?}]`: stress tensor and displacement at the nearest mesh node |

| Load type | Fields |
|---|---|
| `force` | `faces, vector_N` (total) |
| `pressure` | `faces, pressure_MPa` |
| `moment` | `faces, vector_Nmm` |
| `remote_force` | `faces, vector_N, at_mm`: a force that acts away from the face, with its moment |
| `bearing` | `faces, vector_N`: a pin pressing on one side of a hole |
| `preload` | `between: [[faces], [faces]], force_N`: a bolt or clamp squeezing the two outer faces. Constant, never scaled. Belongs in `loads` |
| `gravity`, `acceleration` | `vector_g`, e.g. `[0, 0, -1]`: own weight, or the part being accelerated. Needs a density |

## Name faces by what they are

Face numbers change when the geometry changes. Select instead, anywhere a face is expected:

```json
{"part": "Jaw", "normal": "+y"}
{"part": "Hub", "surface": "cylinder", "radius_mm": 10, "near_mm": [0, 0, 5]}
```

Also `area_mm2` and `count` (a number or `"all"`). A selector that fits more than one face equally well is refused. `--pin-faces pinned.json` rewrites a study that uses numbers into this form.

## Will the clamp slip?

```json
{
  "material": {"name": "S355", "E_MPa": 210000, "nu": 0.3, "yield_MPa": 355},
  "fixtures": [{"faces": [{"part": "Ball", "normal": "-z"}]}],
  "contacts": [{"between": ["JawP", "Ball"], "friction": 0.15}, {"between": ["JawN", "Ball"], "friction": 0.15}],
  "loads": [{"type": "preload", "between": [[{"part": "JawP", "normal": "+y"}], [{"part": "JawN", "normal": "-y"}]], "force_N": 10000}],
  "cases": [{"name": "twist", "loads": [{"type": "moment", "faces": [{"part": "JawP", "normal": "+x"}, {"part": "JawN", "normal": "+x"}], "vector_Nmm": [0, 0, 50000]}]}]
}
```

The load is raised after the solve until the joint slides, and the answer is that factor. A contact study takes about a minute per case and friction value. Friction is the least certain input: give a range, and compare with µ·N by hand. On round seats the factor moves by a few percent with the mesh. Friction on the seat also takes part of the clamping force while it closes: read `contact[].force_N`, the whole force a joint passes on.

For a real assembly, keep only the parts in the load path, remove small holes and fillets away from it, and load the washer or nut, not a slotted seat face. Aim for under 15,000 elements and run one or two contact solves at a time: Clanker ends the largest helper process when memory is nearly full.

## Vehicle loads

```json
"vehicle": {"mass_kg": 45, "cog_mm": [-300, 0, 600], "faces": [{"part": "Post", "normal": "+z"}],
            "forward": "+x", "up": "+z", "wind": {"front_m2": 0.4, "side_m2": 0.5, "speed_kmh": 130}}
```

Override the accelerations with `g: {braking, accelerating, cornering, bump}`. The result lists every assumed value: repeat them to the user, the 3 g bump above all, which is an assumption and no standard value. The other accelerations come from EN 12195-1, which is for cargo on vehicles above 3.5 t: ask which standard covers the product. Head wind is left out of braking, where it would help, and no case lifts the load off. Without `wind` there is no wind load.

## Read the result

- **`verdict` first**, then `open`: `holds`, `not_proven`, `below_margin` or `fails`. `ok: true` only means that nothing failed. Say "strong enough" only for `holds`; for `not_proven` tell the user what is open. How far the numbers can be trusted, and what is not covered: `docs/verification/README.md` in the Clanker Controller repository.
- Two stresses per part: averaged at the nodes, and raw at the integration points. The safety factor uses the higher one.
- `mesh_not_checked`: solved on one mesh only. Run with `--converge` before you quote a number. It refines around the peaks of the weakest parts, in up to five steps, until the estimated error left is under 2 % (`convergence.steps[].error_estimate_pct`).
- `peak_keeps_rising`: a sharp corner or the edge of a fixture. The peak there has no meaning; read the stress a little away from it.
- `measurements.buckling.factor`: at how many times the load the parts buckle, and where (`part`, `at_mm`); `null` means that this load pulls and buckles nothing. `buckles` (under 1) fails, `buckling_margin_low` is under the margin. It holds for a perfect shape: real parts buckle earlier, thin tubes far earlier.
- `buckling_not_checked`: a slender part whose buckling was not solved, with the reason. With friction contacts, repeat the study without `contacts` and with `"buckling": true`.
- `no_yield`: a part without `yield_MPa` is not judged at all.
- `springs_carry`: loose parts sit on very soft helper springs, and these carry more than 2 % of the load. Something is hardly held.
- `clearance_closed`: play under 0.02 mm between two radii is closed, so the contact pressure is a lower bound. `preload_off_axis`: the two clamped faces are not opposite each other.
- The row `tightening only` is the preload without the load: a clamp can yield before the load arrives. `joint_open`: a joint passes on no force.
- `slips`, `slip_margin_low`, `preload_not_seated`, `not_solved`: about the joint. `not_solved` says nothing about sliding. If it says the solver was ended from outside, memory was full: solve that case alone.
- `measurements.cases[].fixtures` has the force and moment at every support. Check them against your own free-body sum.

## Limits

Linear material, small movements, static loads. Bolts are a clamping force, not a modelled thread or shank. Fatigue is a Goodman estimate from the peak: no welds, threads, corrosion or printed layers. Buckling is elastic only. No impact, creep or vibration. A load-bearing part still needs a physical proof test.
