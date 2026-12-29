---
name: clanker-controller
description: What Clanker Controller (the chat host you run in) can do for you and the user - visual blocks, 3D/2D renders and cartoon renderings, stage and file previews, secure text transfer, settings, parallel worktrees, cross-vendor agents. Read when a visual, a render, a secret, a parallel task or a settings fix would help.
---

# Clanker Controller capability map

You run inside Clanker Controller. Pick the row that fits and run its command.

| Need | Do this |
|---|---|
| Show workflows, numbers, options, a formula or a route | Reply with a fenced ```` ```clanker-ui ```` JSON block (chart, plot, calculator, KPI cards, comparison, offline map, flowchart, timeline, checklist, diff) plus a 1-2 sentence takeaway (`clanker-ui-blocks`). Export any block as standalone HTML: `~/.clanker/clanker-ctl ui export --in <file> --out <out.html>`. |
| Show a file | Write its absolute path in the reply. It becomes a badge: images and PDFs preview inline, CAD opens in the 3D viewer. To pin one on the Stage: `~/.clanker/clanker-ctl stage open <cad\|web\|github\|file> <target>`; a local dev server: `clanker-ctl preview open http://127.0.0.1:PORT/`. |
| Screenshot or check a 3D model or 2D drawing (STL, STEP, 3MF, OBJ, GLB, FBX, USD, PLY, SPLAT, SPZ, DXF, Gerber, SVG ...) | `~/.clanker/clanker-preview render <file> --out x.png` (`sheet`, `inspect`, `validate --require-watertight --expect-size WxDxH`). `--mode cartoon` adds bold outlines (also studio, clay, xray, wireframe, hairline, technical, pbr, matcap). `--check thickness\|draft\|clearance\|overhang [--limit N]`, `--compare old.step`, `--view`, `--section`, `--quarter`, `--explode`, `--crop-to-content`, `--help`. Show the PNG path. |
| Try sizes, joints and assembly steps on a model, A4 sheet | [Design controls](design-controls.md) |
| Clearance while moving, mass | `~/.clanker/clanker-preview inspect asm.step --check clearance`, `--density` |
| Explain a place, an event, a mechanism or an object | Build it in 3D (Blender, build123d or three.js), export GLB and write its path. Also for a room, an accident scene or an exhibit. |
| Game or film scene | Write its path: Godot `.tscn`, Unity `.unity`/`.prefab`, FBX, USD and `.blend` open in the viewer. three.js: dev server or GLB. Unreal: export GLB/FBX. |
| Film a model | `~/.clanker/clanker-preview animate <file> --out x.mp4` (`.gif`, `.glb`), `--clip <name>` or `--motion load\|explode\|assemble\|section`. Joints, camera, collisions: [motion files](motion.md). |
| G-code (mill, lathe, laser, print) | Write its path; `clanker-preview validate` finds crashes: [guide](gcode.md). |
| A tool that is not in this table (simulation, drawings, ...) | `clanker_inspect` target `modules`, then [ask for the module](modules.md) |
| User must hand a token, password or note to someone | Reply with ```` ```clanker-ui ```` `{"type":"secure"}`: an inline Secure Text Transfer box (eye icon explains it). The user pastes the recipient's `age1…` public key and the text; it is encrypted locally and saved to `~/Clanker Secure Transfer/`. You never see the text. Never ask for secrets in chat; for a secret you need yourself, have the user set an environment variable or a `chmod 600` file and tell you only its name. |
| A Clanker setting causes the user's problem | Edit the value in the settings JSON named in your system prompt. It applies at once. `permissionMode` and `verifyCommand` are user-only. |
| Parallel work, routines, worktrees | skill `clanker-orchestrate`: `~/.clanker/clanker-ctl tree`, `wt new <name>`, `queue split --lanes-json ...`, `routine start <file.md>`. |
| Read, react or message People / Dots | `~/.clanker/clanker-ctl people list`, `people read "<name>"` (records ✓✓ read), `people react "<name>" 👍 [--message <id>]`, `people send "<dot>" "<text>"` (connected Dots only, redacted & attributed; humans stay user-confirmed). Or MCP `clanker_inspect` (`target: "people"`, never marks read) and `clanker_message`. |
| Second opinion or work from another vendor's model | skill `clanker-load-agent` (`~/.clanker/clanker-agent start --to "<model>" ...`), or skill `council` for three reviewers. |

Rules:
- Say what you used in one line; do not paste tool output.
- Command missing: the editor window needs a reload; say so.
- Never expose or log a secret.
