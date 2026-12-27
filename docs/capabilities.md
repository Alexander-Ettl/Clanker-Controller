# What Clanker already does

One list, one place per capability. The README, the site and the store page copy their short version from here; if you change a line, change it here first. Checked against the code and tests on 2026-11-25. "Verified" below means exercised on that platform, not "shipped".

## Providers and handoffs

- **Claude Code, Codex, Antigravity (Gemini) and GitHub Copilot in one chat**, one model per message. Clanker runs the official CLIs headlessly and parses their structured streams, using your own sign-ins. Code: `extensions/chat/lib/providers/`, `lib/stream-engine.js`. Guide: [adding a provider](adding-a-provider.md).
- **Handoffs with a briefing.** The next agent gets a condensed summary of what the others did; shortened parts point to a full transcript. Code: `lib/chat-history.js`, `lib/chat-recovery.js` ([recovery](chat-recovery.md)).
- **Cross-vendor agents.** `clanker-load-agent` starts a Claude, Codex, Antigravity or GitHub Copilot task from inside another agent. The chat's **Agents** sheet shows the running tasks and Copilot tool activity. Bridge tests use fake CLIs. [Agent bridge guide](agent-bridge.md)
- **`/architect <task>`**: one model plans and another builds ([`aiChatPanel.architectModel`, `editorModel`](../extensions/chat/package.json)). Other slash commands: `/undo`, `/verify`, `/loop` (repeat a prompt, see Quota and scheduling), `/remote-control`, `/grillme`.
- **Sign-in help.** A signed-out CLI shows a red ring, a card in the chat and a sign-in action (on Linux, Antigravity's browser sign-in runs in a setup terminal). Code: `lib/auth-gate.js`, `lib/cli-accounts.js`.
- **Multiple accounts for ToS-permitted providers.** Add, switch, rename, and remove accounts for **Antigravity (Gemini)**, **Codex**, and **GitHub Copilot** under Settings → Your CLIs, or run **Switch Provider Account** / **Switch Gemini Account** from the Command Palette. Any account can be removed while another is left, including the sign-in already on the computer (it only leaves the list, the CLI keeps it); the first one left takes over. **Sign out** / **Sign in** act on the chosen account, and right-clicking an account offers Use, Rename, Sign out and Remove. Hovering an account shows the email (or GitHub login) it is signed in to, accounts signed in to the same one are marked, and a new sign-in to an account already on the list is turned away with "Account already exists". **Show usage** in the same menu reads what is left on any Antigravity, Codex or Copilot account without switching to it. Each added account keeps its credentials isolated (`HOME` + file token storage for Antigravity, `CODEX_HOME` for Codex, `COPILOT_HOME` for Copilot) while sharing rules/skills; quotas and idle app servers switch cleanly with the account. **Claude Code** stays single-account in line with Anthropic's Consumer Terms of Service against multi-account rate-limit cycling. Code: `lib/provider-accounts.js`, `lib/gemini-accounts.js`.

## Quota and scheduling

- **Usage rings** per provider with the percentage left in the 5-hour window and the reset time (`lib/quota*.js`, the rail).
- **Scheduler.** A prompt that hits a limit queues **Continue** for the reset; you can schedule prompts for a clock time, queue them behind the running turn, reorder them and move one to another provider. Prompts run while the editor is open (`lib/scheduler-queue.js`); an optional timer (Command Palette: *Run Scheduled Prompts While the Editor Is Closed*) runs due ones with the editor closed through `lib/headless-runner.js`, in the chat's own project root, and steps aside when an editor opens (`lib/runner-lock.js`). The headless run has no Telegram or approval prompts: a turn that needs an answer is stopped and says so in the chat.
- **Repeating prompts.** `/loop 5m <prompt>` repeats a prompt in the chat (bounded by `--max` runs and `--for` time; `/loop stop` ends it) through the scheduler queue's recurrence (`lib/loop-command.js`).
- **Early usage windows.** A tiny ping every 5 hours starts each subscription window (`lib/session-warmup.ts`).
- **API value meter and per-turn reply cost**: every turn priced at pay-per-token rates, as a comparison and not a bill (`lib/cost-meter.js`).

## Safety and undo

- **Undo turn.** Each turn snapshots the working tree (`git stash create`); `/undo` or the button restores what the turn changed and leaves other files alone (`lib/turn-undo.js`).
- **What a turn changed.** Under a reply, "N files changed +A −D" opens to the files; a file opens the editor's diff against the pre-turn copy (`lib/turn-diff.js`).
- **Auto-verify.** After a turn Clanker can run your check (`/verify`, `aiChatPanel.verifyCommand`) and report the result.
- **Permission modes** per chat (`aiChatPanel.permissionMode`) and a log viewer for every CLI run (**Show Logs**).
- **Compliance options** for loops: scout redaction and an EU compliance guide ([compliance](compliance-eu.md)).

## Voice

- **Dictation** with Groq Whisper: record in the chat or by hotkey, cleanup, a personal dictionary, long recordings kept 7 days and recoverable (**Recover Voice Recording**). Needs a free Groq key (Settings > Voice). Code: `packages/voice-router/`, `lib/voice-*.js`.
- **Hotkey.** System-wide on Windows (`voiceHotkey`). On Linux a desktop shortcut runs `~/.clanker/clanker-dictate`, which talks to the editor through a Unix socket (`lib/dictate-socket.js`).
- **Model routing** by prompt and quota ([routing](routing-config.md)).

## Projects and loops

- **Projects.** Register folders; a chat has one primary project root that stays explicit across queued and scheduled turns (`extensions/chat/PROJECTS.md`).
- **A worktree per chat.** `/worktree new` gives a chat its own git worktree and branch so two agents in one repository can't overwrite each other; queued and scheduled turns follow it (`lib/chat-worktree.js`, `ProjectRegistry.context`; [how](../extensions/chat/PROJECTS.md)).
- **Loops.** A durable scan, fix and verify pipeline over a project, fixes made in an isolated worktree, with budgets and resumption ([loops](loops.md), `lib/loop-engine.js`).
- **Chats on your other computers, in provider clouds and on your phone** ([guide](remote-and-cloud.md)): the turn goes on when the laptop sleeps, code travels over SSH and comes back with Apply and Undo, guests and Slack or Teams only suggest.
- **Remote control.** Telegram ([setup](telegram-setup.md), [risks](telegram-security-and-risks.md)) and an optional Cloudflare tunnel.
- **UI.** Liquid Glass chat windows, a launcher rail, pinned chats, a composer that behaves like a Dynamic Island, attachment previews, and the Clanker Paper and Ink colour themes (`extensions/theme/`).

## Platforms

| Platform | Status |
|---|---|
| Windows 10/11 | Primary; a Windows CI job runs the unit tests. |
| Linux | Verified on Ubuntu 24.04 (GNOME) and Kubuntu (KDE Plasma, Wayland, VS Code), an Ubuntu CI job runs the unit tests: notifications, chime, keep-awake, clipboard, media pause, dictation, process cleanup. The system-wide hotkey is replaced by `~/.clanker/clanker-dictate`. |
| macOS | Preview since 0.8.0-beta.2. CI runs the tests on macOS and opens the package in real VS Code on Apple silicon and Intel. Not tried by a person yet: dictation, notifications and the sign-ins of the tools. |
| Editors | VS Code and Antigravity IDE. |

## Not built yet

See [`TODO.md`](../TODO.md): provider contract tests against recorded CLI output, live checks of the cross-vendor agents, and the loop redo.
