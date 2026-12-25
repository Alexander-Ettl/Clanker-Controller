# Can you trust the strength studies?

This page is for the engineer who has to decide that. It covers `clanker-preview fea`: what was checked, against what, how far off it is, and what nobody has checked yet.

<!-- summary -->
Last full run 2026-12-25: **114 of 114 checks in 44 cases within their limits**. 24 of 24 planted faults noticed (2026-12-25).
<!-- /summary -->

**In one paragraph.** For linear static stress in solid metal parts, and for clamped or bolted joints that hold by friction, the readings listed below meet fixed limits against exact, published or independently computed solutions. That is *verification*: evidence that the equations are solved correctly in these cases. It is not *validation*: no physical part has been loaded to compare the tool with reality, and no outside body has reviewed or certified it. Use it to compare variants and to find weak spots, and check the results that decide a design independently. Do not use it as the only proof of a safety-relevant part.

## What it may be used for

| Question | Status | Evidence |
|---|---|---|
| Stress and deflection of solid parts, linear elastic, small movements | verified | `patch` to `hole`, `le1`, `le5`, `le10` |
| Force, pressure, moment, remote force, weight, steady acceleration | verified | `patch`, `lame`, `bend`, `offset`, `weight` |
| Nearly incompressible material (ν up to 0.4999), displacements | verified | `lame0.49` to `lame0.4999` |
| Contact pressure and contact size, frictionless, on flat, ball-on-plate and cylinder contact | verified within ±5 %. For the ball that is the radius; its area can then be about 7 % off | `stack`, `sphere`, `roller` |
| The load at which a flat clamped joint slides | verified within ±5 % | `block`, `clutch`, `guided`, `loose`, `hidden` |
| The load at which a ball or another curved seat slides | **consistency check only**: the reference uses the contact pressures of the same solve. Code_Aster confirms a lower bound | `ball` |
| Bearing load (a pin pressing on one side of a hole) | stress and movement verified for the assumed pressure, which follows the cosine of the angle to the load. A real pin with play presses on a narrower strip, with a higher peak: use a contact there | `pinload`, Lean `bearing_along` |
| Stress from tightening alone | verified | `tighten` |
| Bolts | a constant clamping force; bolt stiffness, prying, thread and shank are not modelled | none |
| Vehicle cases | the arithmetic is unit-tested; the accelerations are assumptions you have to confirm | none |
| Fatigue | rough Goodman estimate from one static case | formula only |
| The load at which a thin or slender part buckles, elastic and of perfect shape, also a thin wall on a thick part and with a constant preload | verified within ±2 %. Real parts are never quite straight and buckle earlier, thin tubes and shells far earlier, so the tool asks for a factor of 3. A column with a stiff collar halfway up reads about 2.5 % low. Not in studies with friction contacts | `euler`, `crushed`, `pulled`, `squeezed`, `panel`, `fin`, `collar` |
| Yielding beyond the first point, large movements, heat, vibration, impact, creep | **not covered** | none |
| Thin shells, composites, rubber, brittle materials, welds, threads, printed layers | **not covered** | none |

## Read the verdict, not `ok`

Every result carries one word:

| `verdict` | Meaning |
|---|---|
| `holds` | No failure, every margin kept, the mesh check has settled and no warning is open |
| `not_proven` | Nothing failed, but something was not shown. `open` lists what, for example `mesh_not_checked` |
| `below_margin` | Less reserve than asked for. If `open` lists more, holding the load has not been shown either |
| `fails` | Yields, slides, or could not be solved |

`ok: true` only means that nothing failed. An agent must not report a part as strong enough unless the verdict is `holds`, and even that covers only what the study contains: its loads, supports, friction and material are the user's responsibility.

## Limits

The classes were fixed before the new cases were run, and none was widened to make a case pass. Two things changed after a run. The older limits of this suite were tightened to these classes. The reference of `ball` was replaced after that case failed: the old one, 1.60, was only the last load step at which Code_Aster had converged, not the load at which the ball slides.

| Class | Limit | Used for | Why this much |
|---|---|---|---|
| A | ±0.1 % | Solutions the element can represent exactly | Anything more would be a programming error |
| B | ±2 % | Closed-form and published linear benchmarks | Tighter than the 3 % that [Ansys names as the general goal](https://ansyshelp.ansys.com/public/Views/Secured/corp/v261/en/pdf/Ansys_Workbench_Verification_Manual.pdf) of its own verification manual |
| C | ±3 % | Force, displacement and stress in contact problems | The same 3 % |
| D | ±5 % | Contact pressure and contact size at a point | Pressure at a point scatters with the mesh |
| S | ±5 % | The load at which a joint slides | Beyond the full load it is raised in steps of 5 % |

A few older cases have tighter limits of their own. No standard we found sets numbers for this: ASME V&V 10 and the NAFEMS quality documents ask for a documented process, not a percentage.

## Results

<!-- results -->
| Case | Reading | Tool | Reference | Error | Limit | Source of the reference |
|---|---|---|---|---|---|---|
| **patch** Patch test: one state of stress in a block turned to no axis | worst of 19 readings | 0.0048873 mm | 0.0048875 mm | -0.01 % | ±0.1 % | Hooke's law |
| **weight** Bar hanging under its own weight | σ_zz(top) | 19.62 MPa | 19.62 MPa | +0.00 % | ±0.1 % | ρgL |
|  | u_z(end) | -0.009343 mm | -0.0093429 mm | -0.00 % | ±0.1 % | ρgL²/2E |
|  | reaction | 7848 N | 7848 N | -0.00 % | ±0.1 % | weight |
| **bend** Pure bending by a moment load | σ_xx(fibre) | -150 MPa | -150 MPa | +0.00 % | ±0.1 % | Mc/I |
|  | u_z(end) | 0.35714 mm | 0.35714 mm | +0.00 % | ±0.1 % | ML²/2EI |
|  | reaction M | 100000 N·mm | 100000 N·mm | +0.00 % | ±0.1 % | the applied moment |
| **sound** A sound part, checked to the end, earns "holds" | verdict holds | 1 | 1 | as expected | exact | nothing left open |
|  | safety factor | 3.333 × | 3.3333 × | -0.01 % | ±0.1 % | yield / (Mc/I) |
| **pinload** Pin pressing on one side of a hole (bearing load) | σ_radial(front) | -99.741 MPa | -99.979 MPa | +0.24 % | ±2 % | exact series, cosine pressure |
|  | σ_hoop(front) | 19.971 MPa | 19.942 MPa | +0.14 % | ±2 % | exact series, cosine pressure |
|  | u_radial(front) | 0.013477 mm | 0.013477 mm | +0.00 % | ±2 % | exact series, cosine pressure |
|  | σ_hoop(before 90°) | 28.323 MPa | 28.36 MPa | -0.13 % | ±2 % | exact series, cosine pressure |
|  | σ_hoop(past 90°) | 21.76 MPa | 21.819 MPa | -0.27 % | ±2 % | exact series, cosine pressure |
|  | σ_radial(middle) | -30.581 MPa | -30.5 MPa | -0.26 % | ±2 % | exact series, cosine pressure |
| **euler** Column buckling, found without being asked | buckling factor | 2.008 × | 2 × | +0.40 % | ±2 % | Euler's column, π²EI/4L² |
|  | asks for more | 3 × | 3 × | as expected | exact | the margin unless told otherwise |
| **crushed** The same column under 100 times too much load | buckling factor | 0.01004 × | 0.01 × | +0.40 % | ±2 % | Euler's column, π²EI/4L² |
| **pulled** The same column pulled: nothing buckles | no factor | 1 | 1 | as expected | exact | tension |
|  | nothing left open | 0 | 0 | as expected | exact | tension |
| **squeezed** Constant preload uses up part of the column | factor on the load | 2.016 × | 2 × | +0.80 % | ±2 % | (Euler − preload) / load |
|  | factor of preload | 2.008 × | 2 × | +0.40 % | ±2 % | Euler / preload |
| **collar** Column with a collar halfway up, on a block | buckling factor | 2.083 × | 2.1377 × | -2.56 % | ±3 % | stepped column, exact stiffness of each piece |
| **panel** Square plate held at its four edges, pressed from two | buckling factor | 3.446 × | 3.4544 × | -0.24 % | ±2 % | Bryan 1891, k = 4 |
| **fin** Thin fin on a thick rail, found without being asked | buckling factor | 1.828 × | 1.8386 × | -0.58 % | ±2 % | Lévy, one edge clamped, one free |
|  | near the free edge | 60 mm | 60 mm | as expected | exact | mode shape |
| **offset** Pull beside the axis by a remote force | σ_xx(top) | 220 MPa | 220 MPa | +0.00 % | ±0.1 % | F/A + Mc/I |
|  | σ_xx(bottom) | -20 MPa | -20 MPa | +0.00 % | ±0.1 % | F/A − Mc/I |
|  | reaction | -20000 N | -20000 N | +0.00 % | ±0.1 % | statics |
| **twist** Round shaft under torque | τ(surface) | 63.994 MPa | 63.662 MPa | +0.52 % | ±2 % | Tr/J |
|  | von Mises | 110.84 MPa | 110.27 MPa | +0.52 % | ±2 % | √3·Tr/J |
|  | r·θ(end) | 0.063056 mm | 0.063056 mm | +0.00 % | ±2 % | TLr/GJ |
| **lame** Thick cylinder under inner pressure (ν = 0.3) | u_r(bore) | 4.582 mm | 4.5825 mm | -0.01 % | ±2 % | Lamé |
|  | σ_θ(bore) | 124.87 MPa | 125 MPa | -0.10 % | ±2 % | Lamé |
|  | σ_r(bore) | -99.776 MPa | -100 MPa | +0.22 % | ±2 % | Lamé |
| **lame0.49** Thick cylinder under inner pressure (ν = 0.49, MacNeal-Harder) | u_r(bore) | 5.0365 mm | 5.0399 mm | -0.07 % | ±2 % | Lamé |
| **lame0.499** Thick cylinder under inner pressure (ν = 0.499, MacNeal-Harder) | u_r(bore) | 5.0518 mm | 5.0602 mm | -0.17 % | ±2 % | Lamé |
| **lame0.4999** Thick cylinder under inner pressure (ν = 0.4999, MacNeal-Harder) | u_r(bore) | 5.0485 mm | 5.0623 mm | -0.27 % | ±2 % | Lamé |
| **plain** Thick cylinder, solved by cad and judged by Clanker | max von Mises | 195.75 MPa | 194.92 MPa | +0.42 % | ±2 % | Lamé |
|  | safety factor | 5108.6 × | 5130.3 × | -0.42 % | ±2 % | yield / stress |
|  | max u | 4.5846 mm | 4.5825 mm | +0.05 % | ±2 % | Lamé |
| **hole** Plate with a hole in tension | σ_xx(edge) | 303.27 MPa | 303 MPa | +0.09 % | ±2 % | Howland, d/W = 0.1 |
|  | settled | 1 | 1 | as expected | exact | --converge finds the peak |
|  | max von Mises | 270.19 MPa | 269.31 MPa | +0.33 % | ±2 % | Howland, plane strain |
| **beam** MacNeal-Harder straight cantilever | extension | 0.030071 mm | 0.03 mm | +0.24 % | ±2 % | MacNeal-Harder ×1000 |
|  | in plane | 107.83 mm | 108.1 mm | -0.25 % | ±2 % | MacNeal-Harder ×1000 |
|  | out of plane | 429.96 mm | 432.1 mm | -0.50 % | ±2 % | MacNeal-Harder ×1000 |
|  | reaction | -100000 N | -100000 N | +0.00 % | ±0.1 % | statics |
|  | reaction M | 60000000 N·mm | 60000000 N·mm | +0.00 % | ±0.1 % | statics |
| **curved** MacNeal-Harder curved cantilever | in plane | 88.494 mm | 87.34 mm | +1.32 % | ±2 % | MacNeal-Harder ×1000 |
|  | out of plane | 495.48 mm | 502.2 mm | -1.34 % | ±2 % | MacNeal-Harder ×1000 |
| **twisted** MacNeal-Harder twisted cantilever | along root | 1.7522 mm | 1.754 mm | -0.10 % | ±2 % | MacNeal-Harder ×1000 |
|  | across root | 5.4135 mm | 5.424 mm | -0.19 % | ±2 % | MacNeal-Harder ×1000 |
| **le5** NAFEMS LE5 Z-section cantilever | σ_xx(A) | -109.68 MPa | -108 MPa | -1.55 % | ±2 % | NAFEMS TNSB LE5 (107.9 by Vlasov) |
| **stack** Contact patch test: even pressure across a joint | σ_zz(above) | -100 MPa | -100 MPa | -0.00 % | ±3 % | uniform stress |
|  | σ_zz(below) | -100 MPa | -100 MPa | -0.00 % | ±3 % | uniform stress |
|  | peak pressure | 100.05 MPa | 100 MPa | +0.05 % | ±5 % | uniform pressure |
|  | force | 40000 N | 40000 N | +0.00 % | ±3 % | applied force |
| **sphere** Hertz: ball on a plate | force | 2500 N | 2500 N | +0.00 % | ±3 % | applied force |
|  | radius | 1.1056 mm | 1.0914 mm | +1.30 % | ±5 % | Hertz a |
|  | peak pressure | 4035.3 MPa | 4008.5 MPa | +0.67 % | ±5 % | Hertz p₀ |
| **clutch** Ring clutch: torque a clamped face holds | slip factor | 2 × | 2 × | +0.00 % | ±5 % | µF·⅔(R³−r³)/(R²−r²) |
| **loose** A block that slides from the start must be refused | slides at once | 0.2 × | 0.2 × | as expected | exact | exact µN/F = 0.1, first step 0.2 |
| **hidden** The same block beside a large load on the plate | slides at once | 0.2 × | 0.2 × | as expected | exact | exact µN/F = 0.1, first step 0.2 |
| **guided** Half a block guided by its symmetry plane | slip factor | 1.99 × | 2 × | -0.50 % | ±5 % | exact µN/F |
| **tighten** A part that yields while the bolt is tightened, relieved by the load | peak, tightening | 305.63 MPa | 300 MPa | +1.88 % | ±3 % | F/A |
|  | contact force | 59974 N | 60000 N | -0.04 % | ±3 % | statics |
| **corner** A sharp inside corner must not be called settled | settled | 0 | 0 | as expected | exact | the stress there has no limit |
| **rods** Hertz: two equal cylinders side by side | force | 20000 N | 20000 N | -0.00 % | ±3 % | applied force |
|  | half width | 1.51 mm | 1.4856 mm | +1.64 % | ±5 % | Hertz b |
|  | peak pressure | 8474.6 MPa | 8570.7 MPa | -1.12 % | ±5 % | Hertz p₀ |
| **le1** NAFEMS LE1 elliptic membrane | σ_yy(D) | 92.953 MPa | 92.7 MPa | +0.27 % | ±2 % | NAFEMS TNSB LE1 |
| **le10** NAFEMS LE10 thick elliptic plate | σ_yy(D) | -5.3578 MPa | -5.38 MPa | +0.41 % | ±2 % | NAFEMS TNSB LE10 |
| **bar** Slanted roller bar (*TRANSFORM + *CLOAD) | σ_xx(end) | 75 MPa | 75 MPa | +0.00 % | ±0.5 % | exact 100·cos²30° |
|  | σ_xy(end) | 43.301 MPa | 43.301 MPa | +0.00 % | ±0.5 % | exact 100·sin30°cos30° |
|  | \|u(end)\| | 0.028572 mm | 0.028571 mm | +0.00 % | ±0.5 % | exact FL/EA |
| **block** Flat block Coulomb slip (1 kN, µ=0.2) | normal_N | 1000 N | 1000 N | +0.00 % | ±1 % | exact preload; Code_Aster holds to 2.00 × (expected 1.9 to 2.1) |
|  | slip_factor | 2 × | 2 × | +0.00 % | ±5 % | exact µN/F = 2.0 |
| **roller** NAFEMS Contact 1 cylinder roller (Hertz) | normal_N | 34978 N | 35000 N | -0.06 % | ±1 % | applied 35 kN |
|  | area_mm2 | 12.04 mm² | 12.42 mm² | -3.06 % | ±5 % | Hertz b·t |
|  | peak_p | 3665.8 MPa | 3585.4 MPa | +2.24 % | ±5 % | Hertz p0 |
| **punch0** NAFEMS Contact 2 rounded punch (µ=0) | u_z(M) | -0.13366 mm | -0.13294 mm | -0.54 % | ±3 % | NAFEMS contact 2, SSNA122 B |
|  | σ_zz(M) | -87.219 MPa | -87.28 MPa | +0.07 % | ±3 % | Code_Aster 2D AXIS |
|  | σ_xx(M) | -58.146 MPa | -58.64 MPa | +0.84 % | ±3 % | Code_Aster 2D AXIS |
| **punch0.1** NAFEMS Contact 2 rounded punch (µ=0.1) | u_z(M) | -0.13145 mm | -0.13079 mm | -0.51 % | ±3 % | NAFEMS contact 2, SSNA122 B |
|  | σ_zz(M) | -88.636 MPa | -88.71 MPa | +0.08 % | ±3 % | Code_Aster 2D AXIS |
|  | σ_xx(M) | -35.407 MPa | -35.42 MPa | +0.04 % | ±3 % | Code_Aster 2D AXIS |
| **pin0** NAFEMS Contact 4 loaded pin (µ=0) | u_x(front) | 0.37927 mm | 0.3793 mm | -0.01 % | ±2 % | Code_Aster 2D D_PLAN |
|  | σ_xx(front) | -94.639 MPa | -95.59 MPa | +0.99 % | ±3 % | Code_Aster 2D D_PLAN |
|  | σ_yy(back) | -53.219 MPa | -53.64 MPa | +0.78 % | ±3 % | Code_Aster 2D D_PLAN |
| **pin0.1** NAFEMS Contact 4 loaded pin (µ=0.1) | u_x(front) | 0.36946 mm | 0.3693 mm | +0.04 % | ±2 % | Code_Aster 2D D_PLAN |
|  | σ_xx(front) | -79.226 MPa | -78.52 MPa | -0.90 % | ±3 % | Code_Aster 2D D_PLAN |
|  | holds | 1 bool | 1 bool | as expected | exact | form-fit must not false-slip |
| **ball** Ø50 ball clamp (10 kN, µ=0.15, 50 Nm) | slip_factor | 1.75 × | 1.75 × | +0.00 % | ±5 % | limit torque of the contact pressures; Code_Aster holds to 1.61 × (expected 1.5 to 1.85) |
<!-- /results -->

Notes on the references:

- **MacNeal-Harder** targets come from beam theory. We recomputed the twisted beam (1.746 and 5.426) and the curved beam out of plane (500.6) by hand; the last one is 0.3 % below the published 502.2. The loads are scaled, so the values are 1000 times the published ones.
- **LE5** was recomputed with Vlasov's theory of warping torsion: 107.9 MPa.
- **NAFEMS contact 2 (punch).** The [published stresses under the centre](https://demo-docaster.simvia-app.fr/versions/v17/manuals/man_v/v6/v6.01.122/index.html) differ among themselves: −91.1 and −94.1 MPa without friction, −88.7 and −95.5 MPa with it, depending on the mesh. The source calls its own uncertainty "important". We compare displacement with the published value, and stress with our own axisymmetric Code_Aster model. Against the published −94.1 MPa our −87.2 MPa would be 7 % off.
- **NAFEMS contact 4 (pin)** is a thinner slice with another load than the published one. Its reference is our own Code_Aster model, so it shows that two solvers agree, not that a published value is met.
- **ball** has no closed solution. The reference, 1.75, is the torque at which every contact point slides around the axis, summed over the contact pressures of the same solve. It checks how sliding is recognised, not the pressures, so it is not independent evidence. By hand, with a cosine-shaped pressure, the limit lies between 1.77 and 1.91. Code_Aster, on the same mesh and nodal forces, holds up to 1.61 with 94 % of the friction in use and does not converge beyond that, so it confirms a lower bound only.
- **NAFEMS LE2 to LE4 and LE6 to LE9** are mostly shell problems and **LE11** needs temperature. They do not apply to this tool.

### The error falls with the mesh

A right number on one mesh can be luck. For the thick cylinder the error (root mean square over 24 nodes) falls with every refinement. The measured orders are given below the table; both are a little under the theoretical ones, which hold for ideal meshes:

<!-- order -->
| Element size | Displacement error | Stress error |
|---|---|---|
| 7.68 mm | 0.1260 % | 1.4884 % |
| 5.57 mm | 0.0151 % | 0.7878 % |
| 3.29 mm | 0.0033 % | 0.2141 % |
| 1.59 mm | 0.0015 % | 0.1149 % |
| 0.95 mm | 0.0003 % | 0.0415 % |

Measured order: displacement 2.58 (theory 3), stress 1.65 (theory 2).
<!-- /order -->

## Can these checks fail?

We break a copy of the code on purpose, one fault at a time, and see whether a benchmark notices:

<!-- faults -->
| Planted fault | Case that has to notice | Noticed | How |
|---|---|---|---|
| Surface rule: one weight 1 % too high | patch | yes | σ_xx(corner) 18.0507 MPa vs 17.906 +0.81 % (limit 0.1 %) |
| Shear stresses xz and yz swapped | patch | yes | σ_xz(corner) -27.9688 MPa vs 28.6509 -197.62 % (limit 0.1 %) |
| Pressure pulls instead of pushing | lame | yes | u_r(bore) -4.58196 mm vs 4.5825 -199.99 % (limit 2 %) |
| Mid-side nodes of a turned face mixed up | lame | yes | u_r(bore) -1.29959 mm vs 4.5825 -128.36 % (limit 2 %) |
| Moment turns the wrong way | bend | yes | σ_xx(fibre) 150 MPa vs -150 +200.00 % (limit 0.1 %) |
| Stress extrapolated 4 % too weakly | bend | yes | σ_xx(fibre) -140.952 MPa vs -150 +6.03 % (limit 0.1 %) |
| Remote force without its lever arm | offset | yes | σ_xx(top) 100 MPa vs 220 -54.55 % (limit 0.1 %) |
| Weight 4 % too low | weight | yes | σ_zz(top) 18.8352 MPa vs 19.62 -4.00 % (limit 0.1 %) |
| Acceleration acts like gravity | weight | yes | σ_zz(top) 3.924 MPa vs 19.62 -80.00 % (limit 0.1 %) |
| Load on a held node counted as reaction | weight | yes | reaction 7717.2 N vs 7848 -1.67 % (limit 0.1 %) |
| Shear weighs too little in von Mises | twist | yes | von Mises 107.083 MPa vs 110.266 -2.89 % (limit 2 %) |
| Mesh check stops at one small change | hole | yes | σ_xx(edge) 293.269 MPa vs 303 -3.21 % (limit 2 %) |
| Friction 10 % too high | clutch | yes | slip factor 2.2 × vs 2 +10.00 % (limit 5 %) |
| Preload 10 % too high | clutch | yes | slip factor 2.2 × vs 2 +10.00 % (limit 5 %) |
| Sliding from the first step overlooked | loose | yes | ok is false: springs_carry, expected slips |
| Loads on other parts count for a loose body | hidden | yes | ok is true: no error, expected slips |
| Stress from tightening not judged | tighten | yes | ok is true: no error, expected yields; Cannot read properties of undefined (reading 'parts') |
| Two bulging faces treated as a fit | rods | yes | half width 1.82 mm vs 1.48558 +22.51 % (limit 5 %) |
| Bearing pressure 4 % too high | pinload | yes | σ_radial(front) -103.73 MPa vs -99.9789 -3.75 % (limit 2 %) |
| Thin wall on a thick part overlooked | fin | yes | buckling factor NaN × vs 1.83858 NaN % (limit 2 %) |
| Buckling length taken wall by wall | collar | yes | buckling factor NaN × vs 2.13772 NaN % (limit 3 %) |
| Buckling searched only near the given load | crushed | yes | ok is true: no error, expected buckles; Cannot read properties of undefined (reading 'factor') |
| Buckling forgets the preload | squeezed | yes | factor on the load 4.016 × vs 2 +100.80 % (limit 2 %) |
| Gap beside a line contact closed | roller | yes | peak_p 3940.16 MPa vs 3585.4 +9.89 % (limit 5 %) |
<!-- /faults -->

## What is proved

[`lean/ClankerFea.lean`](lean/ClankerFea.lean) contains 31 machine-checked theorems in Lean 4 with Mathlib. They rest only on Lean's three standard axioms; `Axioms.lean` prints that.

| Part of the code | Proved |
|---|---|
| Surface integration | The seven-point rule is exact for every polynomial up to degree five, on the flat reference triangle |
| Shape functions | They add up to one, are right at every node, and the coded derivatives are the true ones |
| Loads on a mesh | Nodal forces keep the total force **and** the total moment of the sum over the integration points. On curved faces that sum itself approximates the integral |
| Moment load | The traction has no net force and carries exactly the moment asked for |
| Bearing load | The force along its direction is exact. Nothing is proved about sideways force or the pressure shape |
| Own weight, stress at the nodes | The four-point rule is exact up to degree two; extrapolation is exact for any stress that is linear in the element. Both for elements with straight edges |
| Turned supports | Turning a load into local axes and back loses nothing |
| Judging | Von Mises stress matches its definition; the Goodman factor lands on the Goodman line |
| Sliding | Friction counted per point reaches its limit only when every point has. The code uses 99.5 % of the limit, the proof exact equality |
| Mesh check | The estimate of the error left is the sum of a geometric series. That the changes shrink like one is an assumption, checked on the last two or three meshes |

**What a proof does not say.** It is about formulas over real numbers. It does not cover rounding, the TypeScript around the formulas, the mesher, CalculiX or Code_Aster, and it cannot say whether a load, a support or a friction value is right. A unit test compares the constants in the code with the proved ones; the rest of the link between proof and code is by reading.

## What this review found

Two AI models from other vendors (GPT 6.3 Astra and Gemini Neon) read the code independently in two rounds and recomputed the references. They are no substitute for a human analyst. Before this review the tool had faults that made unsafe results look safe. The ones below are fixed; the second round found the faults marked 2, some of them in the fixes of the first:

| Fault | Effect |
|---|---|
| A joint that slides from the first load step was compared with its own sliding | A block that slides at 0.1 × the load was reported to hold |
| Yielding seen only in the raw element stress was a warning | `ok: true` although the part yields |
| `--converge` stopped after one small change, and looked at the highest stress instead of the weakest part | A hole read 5 % too low and was called settled |
| Head wind was added to braking, where it pushes against the load | The braking case was too favourable |
| Small gaps beside a line contact were closed | Contact pressure 10 % too high |
| Helper springs could carry load without a word | Now measured, reported and limited |
| Parts without a yield strength were left out silently | Now `no_yield` |
| Older limits of this suite were too wide (12 % for sliding, 15 % for pressure), and the ball clamp was checked against the tool's own earlier value, 1.55 | Faults stayed hidden. Limits are now 5 %, and the ball is compared with the limit torque of its contact pressures |
| A ball between two jaws: contact faces were counted for the wrong joint | The clamp was said to slide at 1.55 to 1.60 × the load instead of 1.75 (on the safe side here, not in general) |
| 2: Loads on other parts were counted for a loose body | A sliding body could hide behind a large load elsewhere |
| 2: Stress from tightening alone was not judged | A clamp that yields before the load arrives was not reported |
| 2: Two outward-curved faces of equal size counted as a fit | A real gap between them was closed |
| 2: Values were rounded before they were compared with a limit | A result just under a limit could pass |
| 2: `--converge` refined only the worst part of the worst case | Other weak spots stayed on a coarse mesh |
| 2: An empty list of friction values was accepted | No joint was solved, and nothing said so |
| 2: `below_margin` hid other open points | They are now always listed in `open` |
| Found on a real clamp afterwards: a solver ended from outside, for example by a full memory, was not recognised | Shortly before sliding it would have counted as sliding, otherwise the mesh was blamed. Now `not_solved` with the cause |

Results made with an older version should be solved again, above all friction joints and studies that relied on `--converge`.

## Known limits

- Contact needs memory, about 1.5 GB for 13,500 elements. The number of solves at a time follows the free memory.
- The peak at a sharp inside corner or the edge of a fixed face has no finite value. `peak_keeps_rising` says so; read the stress a little away from it.
- Stress within about one face width of a loaded or fixed face depends on how the load is spread there.
- `--converge` checks stress. Slip factor, contact pressure and deflection are not refined automatically.
- Friction is the least certain input. Solve a range, for example `[0.1, 0.15, 0.2]`.
- On curved elements own weight has a small integration error, in its total too. It shrinks with the mesh.
- Play of 0.001 to 0.02 mm in a round fit is closed before solving, so the real contact pressure is probably higher than the one reported (`clearance_closed`).
- Exactly where the pressure of a bearing load ends, 90° from its direction, the hoop stress has a sharp peak. With about 19 elements to a quarter of the hole it read 5 % too low, with twice as many 2 %. Refine there, or run with `--converge`.
- Buckling is solved without being asked only where a part looks slender for its stress and the mesh has at most 40,000 elements. The length taken is that of the whole structure, so a part held along the way may be checked without need. `buckling_not_checked` says when it was left out. Bending, twisting and buckling after the first yielding are not covered.
- Prying at a bolted flange cannot be checked, because bolts are constant forces. Partial slip inside a joint that still holds has no benchmark yet.

## Repeat it

Needs Node 24 and text-to-cad (`uv tool install cad`), which brings CalculiX and Netgen. Code_Aster is optional.

```bash
node --test modules/simulation/test/cad-fea.test.ts       # unit tests, seconds
node modules/simulation/test/fea-verify.mts               # all benchmarks, about six minutes
node modules/simulation/test/fea-verify.mts --aster block ball   # with Code_Aster
npm run verify:fea                                     # the same against the built program, before a release
node modules/simulation/test/fea-mutants.mts              # planted faults, about three minutes
cd docs/verification/lean && lake exe cache get && lake build && lake env lean Axioms.lean
```

The tables above are written by `fea-report.mts` from [`results/`](results/), not by hand.

| Tool | Version of the last run |
|---|---|
| text-to-cad | 0.11.30 |
| Netgen | 6.2.2608 |
| CalculiX | 2.23 |
| Code_Aster | 18.2.1 |
| Lean, Mathlib | 4.37.1 |

## Still missing before anyone should rely on it alone

1. **Validation:** measured parts (strain gauges, bolt force, slip torque) compared with the prediction.
2. **An outside review** by a qualified analyst who did not build the tool.
3. **A run of this suite for every release and on the user's own machine**, with the versions recorded. Today it is started by hand (`npm run verify:fea`).
4. **Material data with a source.** The user enters it, and nothing checks it.
