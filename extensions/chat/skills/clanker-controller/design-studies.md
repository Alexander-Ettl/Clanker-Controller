# Design studies in Clanker

## Check a load-bearing design before handing it over

Use the local `fea` skill and text-to-cad for a linear static estimate when the part carries a load. Identify the load path, load direction, restraint, material and deflection limit. If missing, ask about consequential unknowns or state a plausible **test case** and vary uncertain inputs. Never present an assumed strength as measured data.

1. With `cad` on PATH, start `cad server start` if needed. Run `~/.clanker/clanker-preview fea arm.step` for face references and centres. For an assembly add `--occurrence name` to list one part's faces. Verify the loaded and supported faces by location after each geometry edit.
2. Write a study JSON. This illustrative case describes a solid 100 × 10 × 10 mm cantilever, fixed at −X with a total 5 N force at +X. Replace the face references and example material numbers.

```json
{
  "material": {"name":"Benchmark", "E_MPa":2000, "nu":0.35, "yield_MPa":30},
  "fixtures": [{"type":"fixed", "faces":["COMPOUND/face 1"]}],
  "loads": [{"type":"force", "faces":["COMPOUND/face 2"], "vector_N":[0,0,-5]}],
  "mesh": {"size_mm":2.5}
}
```

3. Run `~/.clanker/clanker-preview fea arm.step --study study.json --out run-a`. Use a fresh folder per variant. Read JSON even on exit 1. Failed checks can write results. A failed setup may write none. Check reactions balance applied loads, peak stress location, displacement, yield factor, mesh refinement and **all** findings. Compare to a hand calculation. For this beam, the [end-load formula](https://www.clemson.edu/cecas/departments/me/academics/graduate/qualifying_exams/media/solid_mechanics/solid-3.pdf#page=7) gives 1 mm deflection and the nominal root bending stress is 3 MPa.
4. Open the absolute path to `run-a/result.glb` in chat. Engineering → Inspect switches between stress and deflection. Use `~/.clanker/clanker-preview render run-a/result.glb --check displacement --out movement.png --json` or `--check stress`. The shape can be exaggerated. Read true mm and MPa from the fields. Use the original STEP for dimensions.
5. For a weak or uncertain design, change one feature and repeat at comparable mesh resolution. Report both cases and any unresolved warnings. Investigate fixture peaks that rise on refinement. This model assumes linear elasticity and bonded contacts. It cannot certify failure loads, buckling, creep, fatigue or impacts. For printed parts, account for [layer bonding](https://tsapps.nist.gov/publication/get_pdf.cfm?pub_id=958260), orientation, voids, temperature and process variation. Use tested directional strengths to bracket uncertainty and recommend a physical proof test.

## Explore size, joints and assembly

Open **Design** in Engineering or Print on a static mesh. Size stretches the mesh. Joints moves one body and can sample clearance at that pose. Steps highlights the current body and hides later bodies. File order is a starting point. Use **Load JSON** for a specified sequence, pivot or dimension range.

```json
{
  "order": [0,1],
  "controls": [
    {"name":"Width","type":"stretch","axis":"x","bodies":[0,1],"start":10,"value":40,"min":30,"max":50,"step":1},
    {"name":"Lid","type":"hinge","axis":"x","bodies":[1],"pivot":[0,5,4],"value":0,"min":0,"max":110,"step":1,"at":30}
  ]
}
```

- Body indices start at zero. Use physical bodies, including disconnected STL shells. Optional `order` lists each index once. `controls` may be empty. Use up to 32 controls in 64 KB.
- Controls run in array order on the original mesh. Positions and distances use mm in viewer coordinates, rotations use degrees. `value` is the rest setting. Optional `at` sets the initial slider position. A stretch varies the length of the band from `start` through `start + value`, shifting vertices after the band. It cannot add vertices or reconstruct CAD features.
- `hinge` and `turn` rotate around an axis through `pivot`. `slide` translates on the axis. Repeat `~/.clanker/clanker-preview inspect assembly.step --controls controls.json --check clearance --json` at several settings. Sampled triangle gaps can miss collisions between poses or between rays.
- Rebuild chosen dimensions in the source CAD and rerun checks. Reset discards the viewport preview. No code in a controls file runs.
- Export a four-tone A4 sheet with `~/.clanker/clanker-preview sheet assembly.step --mode technical --out assembly.pdf`. Views are individually fitted.
