---
name: clanker-load-agent
description: Delegate a task to another model through Clanker Controller. Use when the user asks for a second opinion, cross-vendor research or a task delegated to Claude, Codex, Antigravity or GitHub Copilot.
author: Alexander Ettl
---

Use Clanker's launcher `~/.clanker/clanker-agent` (PowerShell: `& "$HOME\.clanker\clanker-agent.cmd"`). It finds Node itself. The editor writes it on activation. Pass the chat's project root explicitly as `--cwd`.

1. Run `~/.clanker/clanker-agent models` to find the installed providers' available models. For Copilot, use `--to copilot` for the selected default or `--to 'copilot:<model-id>'` for a specific model.
2. Start the job with `~/.clanker/clanker-agent start --to '<target>' --cwd '<project-root>' --task '<short-name>' --prompt-file '<task-file>'`. Use the default read mode for research and reviews. Read mode cannot open files outside `--cwd`; copy reference material into the project first. Add `--mode edit` only if the user asked for changes. Give exact file paths in the prompt, never placeholders or patterns: Gemini cannot list folders or run commands there and only sees the file list Clanker sends along.
3. Call `~/.clanker/clanker-agent wait '<short-name>' --cwd '<project-root>' --timeout 45`. If the job is still running, check it again; it shows the text so far, or the last step the agent took. Read the reported `result.md` when the job finishes, and carry any reported failures or incomplete work into your answer.

Use the permissions granted by the calling session. If it cannot run the launcher, report the blocker and keep any work already completed.
