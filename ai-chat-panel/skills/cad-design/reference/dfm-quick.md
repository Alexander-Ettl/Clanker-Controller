# Design for manufacturing: quick numbers

Rules of thumb. Confirm with the actual shop, material datasheet or a test print before committing; tolerances vary a lot by machine. When the user names a process, use its row; otherwise assume FDM and state that.

## FDM (0.4 mm nozzle)

| Item | Value |
|---|---|
| Wall thickness | 1.2 minimum (3 perimeters of 0.4); 2.0 to 2.4 for structural shells |
| Smallest feature | 0.8 mm; text strokes at least 1.0 mm wide, 0.4 to 0.6 deep |
| Overhang without support | 45 degrees from vertical; bridges up to about 20 mm |
| Clearance, sliding fit | 0.2 to 0.3 per side; press fit 0.0 to 0.1 |
| Hole diameter | print 0.2 to 0.4 smaller than needed and drill, or add 0.2 for loose |
| Gap between mating parts | 0.3 to 0.5 |
| Ribs | 50 to 60% of the wall, height up to 3x wall |
| Bottom edge | 0.5 to 1 mm chamfer against elephant's foot |
| Screws into plastic | M3: pilot hole 2.5 mm for self-tapping, or heat-set insert (hole about 4.0 mm for M3 inserts, check the insert's datasheet) |
| Orientation | Pick the print orientation first; layers are the weak direction. Do not put a snap hook's bending axis across layers |
| Bed contact | Largest flat face down; add print faces (see `solidcraft-checking`) |

## Injection molding (ABS, PC, PP)

| Item | Value |
|---|---|
| Wall | 1.5 to 3.0 uniform; transitions gradual (3:1 taper) |
| Draft | 1 to 2 degrees on walls; add about 1 degree per 0.025 mm texture depth |
| Ribs | 50 to 60% of the wall, height up to 3x wall, draft 0.5 to 1 degree |
| Inside radius | 0.5 to 1 x wall; outside radius = inside + wall |
| Bosses | outer diameter about 2 to 2.5 x screw core; connect to a wall with ribs, not a solid mass |
| Sink and warp | avoid thick blocks; core out to uniform wall |
| Undercuts | avoid (side actions cost money); snap fits and clips that need them are designed as lifters only if volume pays |
| Parting line | on a straight edge, outside the grip and the visible hero surface |
| Snap hook | root fillet at least 0.5 x hook thickness; length to thickness at least 5:1 |

## CNC machining (metal)

| Item | Value |
|---|---|
| Inside corner radius | at least 1/3 of cavity depth; add a clearance radius over the tool radius |
| Thin wall | 0.8 minimum aluminium, 1.5 for stability |
| Hole depth | up to 4x diameter standard, 10x with special drills |
| Tolerance | ISO 2768-m default (about +/-0.1 for small features); call tighter only where fit demands |
| Thread | tapped hole 1.5x diameter depth; thread callout on the drawing, hole sized to the tap drill |
| Sharp edges | break all with 0.2 to 0.5 mm |
| Fixturing | at least one flat face and a way to hold it; avoid features on all six sides |

## Sheet metal (laser and brake)

| Item | Value |
|---|---|
| Inside bend radius | at least equal to thickness (material dependent) |
| Flange length | at least 4x thickness |
| Hole to bend | at least 2x thickness plus bend radius |
| Hole to edge | at least 1.5x thickness |
| Bend relief | at least thickness wide, depth bend radius plus thickness |
| Minimum hole | diameter at least the thickness |
| K-factor | about 0.33 to 0.5 by method; use the fabricator's bend table when given |
| Hardware | PEM or similar nut and stud sizes from the vendor's catalogue |

Use `solidcraft-sheetmetal` for the model and the vendor skill (for example `text-to-cad:sendcutsend`) for ordering checks.

## Assembly and fit

- Screw clearance hole: M2 2.4, M2.5 3.0, M3 3.4 to 3.5, M4 4.5, M5 5.5. Countersink and counterbore from the head diameter plus 0.4 to 0.6.
- Two-part shell with screws: four corner bosses minimum; lip (tongue and groove) 1.0 to 1.5 wide to align and hide the seam.
- Magnets: pocket 0.1 to 0.2 larger than the magnet diameter, with a 0.4 to 0.6 floor.
- Press-fit bearings: pocket equal to the bearing OD minus 0.05 in machined parts; for FDM print 0.1 to 0.15 oversize and test.
- Always model mating parts (board, battery, connector) as simple blocks at their real size plus tolerance, in the assembly, so interference is checked.
