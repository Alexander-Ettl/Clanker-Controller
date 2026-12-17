---
name: clanker-controller
description: What Clanker Controller (the chat host you run in) can do for you and the user - visual blocks, 3D/2D renders and cartoon renderings, stage and file previews, secure text transfer, settings, parallel worktrees, cross-vendor agents. Read when a visual, a render, a secret, a parallel task or a settings fix would help.
---

# Clanker Controller capability map

You run inside Clanker Controller. Pick the row that fits, run the one command, and read the linked skill or `--help` only when you need more. Paths use `~/.clanker/`.

| Need | Do this |
|---|---|
| Show workflows, numbers, options, a formula or a route | Reply with a fenced ```` ```clanker-ui ```` JSON block (chart, plot, calculator, KPI cards, comparison, offline map, flowchart for processes and decisions) plus a 1-2 sentence takeaway. Format: skill `clanker-ui-blocks`. Skip it for code and quick facts. |
| Show a file | Write its absolute path in the reply. It becomes a badge: images and PDFs preview inline, CAD opens in the 3D viewer. To pin one on the Stage: `~/.clanker/clanker-ctl stage open <cad\|web\|github\|file> <target>`; a local dev server: `clanker-ctl preview open http://127.0.0.1:PORT/`. |
| Screenshot or check a 3D model or 2D drawing (STL, STEP, 3MF, OBJ, GLB, DXF, Gerber, SVG ...) | `~/.clanker/clanker-preview render <file> --out x.png` (`sheet` = 4 angles, `inspect`, `validate --require-watertight --expect-size WxDxH`). `--mode cartoon` gives a flat cartoon render with bold outlines; others: studio, clay, xray, wireframe, hairline. Also `--view`, `--section`, `--explode`, `--crop-to-content`. `--help` lists every flag. Then show the PNG path. |
| User must hand a token, password or note to someone | Reply with ```` ```clanker-ui ```` `{"type":"secure"}`: an inline Secure Text Transfer box (eye icon explains it). The user pastes the recipient's `age1…` public key and the text; it is encrypted locally and saved to `~/Clanker Secure Transfer/`. You never see the text and cannot read the file. Never ask for secrets in chat; for a secret you need yourself, have the user set an environment variable or a `chmod 600` file and tell you only its name. |
| A Clanker setting causes the user's problem | Edit the value in the settings JSON named in your system prompt. It applies at once. `permissionMode` and `verifyCommand` are user-only. |
| Parallel work, routines, worktrees | skill `clanker-orchestrate`: `~/.clanker/clanker-ctl tree`, `wt new <name>`, `queue split --lanes-json ...`, `routine start <file.md>`. |
| Read, react or message People / Dots | `~/.clanker/clanker-ctl people list`, `people read "<name>"` (records ✓✓ read), `people react "<name>" 👍 [--message <id>]`, `people send "<dot>" "<text>"` (connected Dots only, redacted & attributed; humans stay user-confirmed). Or MCP `clanker_inspect` (`people`) / `clanker_apply` (`people.react`, `people.send`). |
| Second opinion or work from another vendor's model | skill `clanker-load-agent` (`node ~/.clanker/clanker-agent.js start --to "<model>" ...`), or skill `council` for three reviewers. |

Rules:
- Say what you used in one line; do not paste tool output.
- If a command is missing, the editor window needs a reload; report that instead of guessing.
- Never expose or log a secret, whichever route you take.
