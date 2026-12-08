---
name: clanker-orchestrate
description: Orchestrate parallel git worktrees, Markdown routines, and live in-chat progress in Clanker Controller with minimal tokens via clanker-ctl or Claude MCP tools.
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

## Claude MCP (`clanker` server)

Prefer `clanker_inspect` (`target: routine|queue|wt|tree`) and `clanker_apply` (`op: routine.start|routine.wait|routine.control|queue.split|wt.new`) when available — identical responses, zero shell overhead.

## Rules

- Keep lane `allow` globs disjoint so parallel merges into the staging trunk succeed without conflicts.
- Never target `main` directly; Clanker merges into an isolated staging branch and runs shell gates there.
- Keep your reply concise — the user already sees live lane cards, diff pills, and gate logs inline.
