# Design controls: size, joints and assembly steps

Part of the 3D viewer.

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
- `hinge` and `turn` rotate around an axis through `pivot`. `slide` translates on the axis. Repeat `~/.clanker/clanker-preview inspect assembly.step --controls controls.json --check clearance --json` at several settings. It samples distances between meshes; an exact check of the solids is a job for an [optional module](SKILL.md#optional-modules).
- Rebuild chosen dimensions in the source CAD and rerun checks. Reset discards the viewport preview. No code in a controls file runs.
- Export a four-tone A4 sheet with `~/.clanker/clanker-preview sheet assembly.step --mode technical --out assembly.pdf`. Views are individually fitted.
