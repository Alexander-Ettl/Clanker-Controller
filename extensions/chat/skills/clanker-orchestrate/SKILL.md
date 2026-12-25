---
name: clanker-orchestrate
description: Orchestrate parallel git worktrees, Markdown routines, and live in-chat progress in Clanker Controller with minimal tokens via the clanker MCP tools or clanker-ctl.
---

# Clanker Orchestrate

Use Clanker Controller's host engine instead of manually juggling parallel branches or writing long status tables. All actions update the chat's live Routine Card, Queue Strip, and Git Tree automatically.

## CLI (`~/.clanker/clanker-ctl`)

- Inspect project state:
  - `clanker-ctl tree` — current branch, dirty count, active worktrees.
  - `clanker-ctl wt list` / `clanker-ctl wt status` / `clanker-ctl wt new <name>`
  - `clanker-ctl queue list` — queued prompts & active routine.
- Run parallel worktrees or a `.md` routine:
  - `clanker-ctl routine start <path/to/routine.md>`
  - `clanker-ctl queue split --title "<title>" --lanes-json '[{"id":"w1","title":"...","allow":["dir/**"],"prompt":"..."},{"id":"w2",...}]' --gate "npm test"`
- Track & control:
  - `clanker-ctl routine status [runId]` — terse JSON (~70 tokens).
  - `clanker-ctl routine wait [runId] --timeout 600` — blocks until settled (done / paused / conflict).
  - `clanker-ctl routine pause|resume|cancel|retry|skip [runId]`

## MCP tools (`clanker` server: Claude, Codex, Copilot and ACP agents)

Prefer these over the shell when your tool list has them. They reach the same host operations and check their arguments first.

- `clanker_inspect` — `target: routine|lanes|queue|tree|changes|wt|stage|media|people|vscode.commands|secrets`. `target: "routine"` with `waitSec` (up to 50) waits for a run; call it again while the run is still going.
- `clanker_routine_start` — a routine `file`, or `lanes` for parallel work.
- `clanker_routine_control` — pause, resume, cancel, retry or skip a run, or continue after a resolved conflict.
- `clanker_worktree_create`, `clanker_open` (show something on the Stage), `clanker_message` (People and Dots), `clanker_vscode_command`.

Use `clanker-ctl` for steering lanes, supervisors, delegation (`agent delegate`), waits longer than 50 seconds, and in agents without these tools (Gemini, Grok). Lane workers only get `clanker_inspect` and `clanker_open`.

## Allowlisted VS Code Commands (`vscode.command`)

- Discover allowed IDs: `clanker_inspect` with `target: "vscode.commands"` (optional `prefix`, e.g. `"arduino."`) or `clanker-ctl vscode commands --prefix arduino.`.
- Run a command: `clanker_vscode_command` with `id: "arduino.closeSerialMonitor"` (optional `args`) or `clanker-ctl vscode run arduino.closeSerialMonitor`.
- Security model: default-deny glob allowlist in user-only setting `aiChatPanel.allowedVscodeCommands` (agents cannot edit it in `clanker-settings.json`), immutable hard-deny list for terminal input/shell/delete/extension/settings commands, respects `permissionMode` (prompts in asking modes), and logs every call to the chat audit trail.

## Rules

- Keep lane `allow` globs disjoint so parallel merges into the staging trunk succeed without conflicts.
- Never target `main` directly; Clanker merges into an isolated staging branch and runs shell gates there.
- Keep your reply concise — the user already sees live lane cards, diff pills, and gate logs inline.
