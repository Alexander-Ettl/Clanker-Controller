---
name: clanker-simulation
description: Check with numbers whether a part holds its load (stress, bending, buckling, friction joints, fatigue) and whether the parts of a STEP assembly collide, using `clanker-preview fea` and `clanker-preview collisions`. Use for load-bearing parts, clamps, fits and mechanisms. Not for showing or rendering a model.
---

# Simulation

Part of the Simulation module of Clanker Controller. Needs text-to-cad (`cad`, `uv tool install cad`).

## Check a load-bearing design before handing it over

Use the local `fea` skill and text-to-cad for a linear static estimate when the part carries a load. Identify the load path, load direction, restraint, material and deflection limit. If missing, ask about consequential unknowns or state a plausible **test case** and vary uncertain inputs. Never present an assumed strength as measured data.

1. With `cad` on PATH, start `cad server start` if needed. Run `~/.clanker/clanker-preview fea arm.step` for face references and centres. For an assembly add `--occurrence name` to list one part's faces. Name faces by part, direction or radius instead of number, so they survive a geometry edit.
2. Write a study JSON. This illustrative case describes a solid 100 × 10 × 10 mm cantilever, fixed at −X with a total 5 N force at +X. Replace the face references and example material numbers. Moments, bearing loads, bolt preload, friction, vehicle load cases and fatigue: [study file](fea-studies.md).

```json
{
  "material": {"name":"Benchmark", "E_MPa":2000, "nu":0.35, "yield_MPa":30},
  "fixtures": [{"type":"fixed", "faces":["COMPOUND/face 1"]}],
  "loads": [{"type":"force", "faces":["COMPOUND/face 2"], "vector_N":[0,0,-5]}],
  "mesh": {"size_mm":2.5}
}
```

3. Run `~/.clanker/clanker-preview fea arm.step --study study.json --out run-a`. Use a fresh folder per variant. Read JSON even on exit 1. Failed checks can write results. A failed setup may write none. Check reactions balance applied loads, peak stress location, displacement, yield factor and **all** findings. Add `--converge` before you quote a stress: one mesh alone can read 10 % too low at a hole. Compare to a hand calculation. For this beam, the [end-load formula](https://www.clemson.edu/cecas/departments/me/academics/graduate/qualifying_exams/media/solid_mechanics/solid-3.pdf#page=7) gives 1 mm deflection and the nominal root bending stress is 3 MPa.
4. Open the absolute path to `run-a/result.glb` in chat. Engineering → Inspect switches between stress and deflection. Use `~/.clanker/clanker-preview render run-a/result.glb --check displacement --out movement.png --json` or `--check stress`. The shape can be exaggerated. Read true mm and MPa from the fields. Use the original STEP for dimensions.
5. For a weak or uncertain design, change one feature and repeat at comparable mesh resolution. Report both cases and any unresolved warnings. Investigate fixture peaks that rise on refinement. The model is linear, and parts that touch are bonded unless the study names them under `contacts`. It checks slender parts for elastic buckling, but cannot certify failure loads, creep or impacts, and its fatigue figure is an estimate. For printed parts, account for [layer bonding](https://tsapps.nist.gov/publication/get_pdf.cfm?pub_id=958260), orientation, voids, temperature and process variation. Use tested directional strengths to bracket uncertainty and recommend a physical proof test.

## Check an assembly for collisions

```bash
P=~/.clanker/clanker-preview
$P collisions assembly.step                                  # exact shared volume, as built; exit 1 = something collides
$P collisions assembly.step --controls controls.json         # each slide, hinge or turn from end to end, 12 steps
```

- Name intended overlaps such as press fits and threads with `--allow-overlap Pin,Hub`. `--min-volume` ignores tiny ones.
- A collision between two steps can still be missed: raise `--steps`.
- The controls file is the one the 3D viewer uses: `design-controls.md` in the `clanker-controller` skill.
