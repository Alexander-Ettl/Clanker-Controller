# G-code in the 3D viewer

Mill, lathe, laser and 3D print programs open like any other model: write the absolute path of the `.nc`, `.ngc`, `.cnc`, `.tap`, `.gcode` or `.gcode.3mf` file in the reply. The viewer plays the program line by line, removes the material and lists problems. It is view only. While you write the file, the live preview follows each save.

```bash
P=~/.clanker/clanker-preview
$P validate part.nc                              # exit 1 on a crash, a missing feed, a cut with the spindle off ...
$P inspect part.nc --json                        # steps, tools, times, block, findings with line numbers
$P render part.nc --line 84 --out line84.png     # or --layer 20, --progress 0.5
$P animate part.nc --out part.mp4 --seconds 15   # time lapse of the job
```

`--machine print|mill|lathe|laser` overrides the detection. `--color kind|speed|height|tool|power` changes the colours.

## Write these comments, or the checks have to guess

```gcode
(STOCK X0 Y0 Z-12 X100 Y60 Z0)     mill or laser: two corners of the block, program zero as in the cuts
(STOCK D42 L90 Z1)                 lathe: diameter, length, front face
(T1 D6 END MILL)                   also BALL, BULL R1, DRILL, V90; Fusion's tool list is read as it is
(T3 GROOVE W3)                     lathe: TURNING R0.8, BORING, GROOVE, THREAD, DRILL D10
(POCKET)                           a comment before the moves names the step
```

Without a stock comment the block is estimated from the path, so a crash into the raw block may be missed.

## Before you say a program is ready

1. Run `validate` and fix every error. Explain warnings you leave in.
2. Render the finished part and look at it. Compare the depths and sizes with the drawing or the CAD model.
3. Tell the user what was not checked: clamps, vises, the tool holder, machine travel limits, spindle power, and the machine's own post-processor dialect. The first run on the machine is a dry run above the part.

Not drawn: cutter compensation (G41/G42 follow the programmed line), macros, rotated coordinates (G68), lathe cycles G72 to G75, and fourth and fifth axes. A finding names each one the program uses. Binary `.bgcode` must be exported as text.

G-code can come from any source: a slicer, the CAM of Fusion or FreeCAD, LightBurn, or a script. SolidCraft has no CAM. For anything beyond simple facing, pockets, contours and holes, use a CAM program instead of writing the moves by hand.
