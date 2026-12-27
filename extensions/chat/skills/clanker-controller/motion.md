# Motion in the 3D viewer

One motion file drives the viewer's timeline, the video, the animated GLB and the collision check.

```bash
P=~/.clanker/clanker-preview
$P animate case.step --motion explode --out case.mp4      # also assemble, section, turntable, clip, joints, load
$P animate run-a/result.glb --motion load --out bend.mp4  # a cad solve result
$P animate case.step --motion lid.clanker-motion.json --check clearance --limit 0.2 --json --out lid.mp4
$P animate case.step --motion explode --out start.json    # write a preset as a file, then edit it
```

`--out` picks the format: `.mp4`, `.webm`, `.gif`, `.glb` or `.json`. The user opens the same file in the viewer: Motion button → Load motion.

```json
{"version":1, "name":"Open lid", "duration":4,
 "tracks":[
  {"type":"joint", "name":"Lid", "joint":"hinge", "axis":"x", "bodies":[3], "pivot":[0,50,30], "min":-110, "max":0,
   "keys":[{"t":0,"v":0},{"t":2,"v":-100},{"t":4,"v":0}]},
  {"type":"camera", "keys":[{"t":0,"eye":[200,-200,140],"target":[40,25,15],"yfov":0.6}]}],
 "markers":[{"t":2,"label":"Open"}]}
```

- Time is in seconds. Joint pivots and slides are in mm, angles in degrees. `bodies` are the indexes `inspect` prints, from 0.
- Joints: `hinge`, `turn` (both need a `pivot`) and `slide`. Use one track per joint, with as many joints as needed; other track types appear once. `min`/`max` are end stops.
- `load` keys: `v` 1 is the solved load, and `scale` is how much the shape is exaggerated. `explode` and `assemble` run from 0 to 1. `ease` may be `linear` or `hold`.
- Take pivots from the CAD source. Do not guess them from the picture.
- `--check clearance` moves the parts through the whole film and lists the times where bodies collide. It samples positions, so a very thin part moving fast can slip between two samples. An exact check of the solids of a STEP file is a job for an [optional module](SKILL.md#optional-modules).
- A load film scales one linear static result. Never describe it as vibration, impact or fatigue.
- GLB carries bodies, joints, rigs, the load as a morph target, and the camera. It cannot carry a moving cut, force arrows, the ghost or changing stress colours; use a video for those.

When the user sends a view, you get the exact camera, hidden parts and the moment of the motion. Put that camera in a `camera` key to film from the same place.
