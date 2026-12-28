# Clanker Controller features (v0.5.7)

The complete list of what Clanker Controller does today, checked against the code, the [field-guide wiki](wiki/README.md) and the interactive Atlas (`npm run ui:atlas`). Each row says **how to use it** and **where the details live**. What is still planned is in the [roadmap](roadmap.md).

**Status labels:** **Shipped** works in the released extension. **Preview** works, but has known gaps or is not part of the supported product. **Opt-in** is off until you turn it on.

Every screenshot in this repository is the real chat renderer fed with fixture data, so no real chats, paths or tokens appear in them.

- [Providers and models](#providers-and-models)
- [Chat and composer](#chat-and-composer)
- [Usage, quota and scheduling](#usage-quota-and-scheduling)
- [Agents, worktrees and Routines](#agents-worktrees-and-routines)
- [Safety, review and undo](#safety-review-and-undo)
- [Files, media, CAD and Stage](#files-media-cad-and-stage)
- [Voice and typing](#voice-and-typing)
- [Sharing, remote access and integrations](#sharing-remote-access-and-integrations)
- [Under the hood](#under-the-hood)
- [Platforms](#platforms)

## Providers and models

| Feature | Status | How it works |
|---|---|---|
| **Five CLIs in one thread** | Shipped | Claude Code, Codex, Antigravity (Gemini), GitHub Copilot and Grok. One model per message. Clanker drives the official CLIs headlessly with your own sign-ins; it needs no API key for them and does not bill you. [Providers wiki](wiki/providers/turns-and-handoffs.md) |
| **Custom ACP v1 agents** | Shipped | **Settings → Models → ACP v1 Agents** adds OpenCode, Goose, Kimi Code, Cline, Cursor Agent, Kiro, Qwen, Mistral Vibe and 20+ other agents from 32 official registry presets, with brand icons, a live handshake test, workspace-confined `fs/*` and `terminal/*`, and live `plan` checklists. [Guide](wiki/providers/turns-and-handoffs.md#custom-acp-v1-agents) |
| **Handoffs with a briefing** | Shipped | Switching model mid-chat gives the next agent a condensed briefing. Everything it shortens points to a line in a full local Markdown transcript. [Notes](design-notes/chat-extension.md#cross-agent-briefings-never-lose-what-they-shorten) |
| **Auto routing** | Shipped | Auto classifies the prompt and takes the cheapest of your favorite models whose benchmarks for that kind of work are close to the leader, skipping models whose quota is spent. LMArena and Epoch AI benchmarks refresh daily without a key. [Flowchart](model-selector-flow.html) · [Routing config](routing-config.md) |
| **`/architect`** | Shipped | Plan with one model, build with another. |
| **Cross-vendor agents** | Shipped | An agent in one CLI can start another vendor's model in the background through `clanker-load-agent`. [Agent bridge](agent-bridge.md) |
| **Accounts** | Shipped | Several accounts for Antigravity, Codex and Copilot. Right-click an account and choose **Sign in without switching**. Signed-out CLIs hold your queue instead of failing it, with a card and a one-click sign-in. |
| **Gemini API key pool** | Opt-in | Up to eight Google AI Studio keys with weekly or monthly spend caps, quota preflight and automatic failover next to your Antigravity subscription. |
| **Out-of-usage reporting** | Shipped (0.5.7) | When a provider pool (for example Antigravity's Claude and GPT models) is spent, the error card says "out of usage" with the reset time, and Clanker schedules **Continue** for the reset instead of reporting a generic outage. |

## Chat and composer

| Feature | Status | How it works |
|---|---|---|
| **Sidebar chat and rail** | Shipped | The chat lives in the Secondary Side Bar so your Explorer stays open. A narrow portrait rail holds projects, chats, usage rings, agents and settings. The Activity Bar icon opens a launcher with **Open chat in the sidebar** and **Open chat in an editor tab**. Detach a chat into its own panel or window any time. |
| **Dynamic Island composer** | Shipped | One composer for text, attachments, model, permissions, queue, schedule and dictation. [Spec](dynamic-island-composer-spec.md) |
| **Queue, schedule and reorder** | Shipped | Stack follow-ups behind a running turn, schedule a prompt for a clock time, drag to reorder, **Pause before** a row, or **Change model** on a waiting prompt. [Scheduling wiki](wiki/scheduling/queued-and-repeating-prompts.md) |
| **Readable transcript** | Shipped | Five detail levels, step counters, hover preview of a closed step, a continuous one-line status (dots or emoji) that moves quickly from step to step, tapback reactions, and replies-only **Find** (`Ctrl+F`). [History wiki](wiki/chat/history-and-recovery.md) |
| **Projects and history** | Shipped | Every chat binds to one explicit project root that follows queued and scheduled turns. Folders, pinned chats, cross-chat message search, chat forks and revert. [Projects](../extensions/chat/PROJECTS.md) |
| **Context control** | Shipped | Context meter, automatic compaction threshold (`aiChatPanel.autoCompactThresholdPercent`) and `/compact`. |
| **Side replies and reactions** | Shipped (0.6.3) | Ask a side question while the main turn continues. A reaction to an AI reply goes to the model once with a short excerpt on the next eligible turn. |
| **Visual hints** | On by default (0.6.3) | Clanker infers project type locally and tests visual suggestions on eligible turns. Run `/audit-scaffolding` for local results. See [settings and recorded fields](release-notes/v0.6.3.md#other-data-and-defaults). |
| **Open-file suggestion** | Shipped | A dashed chip suggests attaching the file open in the editor. |
| **Editor actions** | Shipped | **Add to Clanker Controller**, **Fix with Clanker Controller** (diagnostics), **Send to Clanker Controller** (terminal), **Review Diff**, and comments on selected diff lines. |
| **Intelligent UI blocks** | Shipped | Models can answer with local, sandboxed `clanker-ui` blocks: `chart`, `plot`, `calc`, `metric`, `compare`, `flowchart` and an offline `map`, all under a strict CSP. Every agent learns about them through linked skills, a short hint in each new session and a prompt matcher. [Guide](intelligent-ui.md) |
| **Agent capability map** | Shipped | The bundled `clanker-controller` skill is a one-page router to everything an agent can do here: visual blocks, preview renders (including `--mode cartoon`), file badges and the Stage, Secure Text Transfer (user side, never for secrets in chat), worktrees and routines, cross-vendor agents. Each new session gets a ~100-word index of it (`aiChatPanel.capabilitiesHint`), and the skill is linked into every installed agent CLI. [Guide](intelligent-ui.md#how-agents-learn-about-it) |
| **Skills and knowledge** | Shipped | Pin skills next to the composer. **Settings → Knowledge** clones GitHub or GitHub Enterprise repos offline and gates their `skills/` folders behind a per-repo review. |
| **Appearance** | Shipped | Liquid Glass chat in dark and light, reduced-effects mode, the Clanker Paper and Ink editor themes (separate extension), and a customizable sidebar. |

![The active chat: step checklists, a four-prompt queue and usage rings](images/hero-chat.png)

## Usage, quota and scheduling

| Feature | Status | How it works |
|---|---|---|
| **Usage rings** | Shipped | The percentage left and the reset time of each provider window, live in the rail. The optional **Usage** extension adds status-bar gauges. |
| **Continue after a reset** | Shipped | A prompt that hits a limit queues **Continue** for the exact reset, in the same chat, model and project. |
| **Closed-editor runner** | Opt-in | **Run Scheduled Prompts While the Editor Is Closed** installs a removable timer (`systemd --user` on Linux, Task Scheduler on Windows). |
| **Start usage windows early** | Opt-in | Every 5 hours a one-token ping starts each subscription window so one is already running when you sit down. |
| **API value meter** | Shipped | Every turn priced at pay-per-token rates as a comparison, not a bill. **Settings → Usage History** shows tokens and value by provider, model and project across 30+ projects. |
| **Repeating prompts** | Shipped | `/loop 5m <prompt>` repeats a prompt, bounded by run count and time. |

![Queued prompts waiting in the composer](images/queue.png)

## Agents, worktrees and Routines

| Feature | Status | How it works |
|---|---|---|
| **Parallel worktrees** | Shipped | `/worktree new` gives a chat its own git worktree and branch. Queued and scheduled turns follow it. |
| **Agent cards in the chat** | Shipped | Agents that run side by side each have a card. It says what the agent does right now with the same dot sign as the chat's own status line, and what it works on: *Reading style.css*, *Running tests*, *Web search* with the search. From detail level 4 on it also shows commands; below that they are in the tooltip. |
| **Agents panel** | Shipped | The top-right **Agents** button lists running subagents, Councils and Routines; narrow panels collapse into an icon rail with live status dots. |
| **Markdown Routines** | Shipped | Plain `.md` / `.routine.md` workflows with `turn`, `split`, `merge` and `gate` steps across isolated worktrees, retry caps and quota-budget gates. Legacy Loops run through the same runner. [Loops](loops.md) |
| **Councils and swarms** | Shipped | Ask several vendors the same question; 20+ worker fan-outs collapse into a compact progress grid. |
| **Loops (investigations)** | Shipped | Long scan, fix and verify cycles in a private worktree with token budgets and resumption. |
| **Post-Turn Checks** | Shipped | Per-project **Command** or **Skill** check after substantive turns, with bounce-back, `/verify` and a composer pill. |

![The Agents panel](images/agents.png)

## Safety, review and undo

| Feature | Status | How it works |
|---|---|---|
| **Permission modes** | Shipped | Ask, Auto or Full Access per chat, with each provider's real support shown. |
| **Undo turn** | Shipped | Each turn snapshots the working tree; **Undo** restores only what that turn changed. [Wiki](wiki/safety/permissions-and-turn-undo.md) |
| **What a turn changed** | Shipped | "N files changed +A −D" opens an editor diff against the pre-turn copy. |
| **Local Git review** | Shipped | `/review` and per-hunk diff review. |
| **Share redaction** | Shipped | Secrets and personal-data patterns are highlighted and scrubbed before any export. |
| **Secure Text Transfer** | Shipped | Encrypts text to a recipient's `age` public key and writes only ciphertext, outside chat history. Agents show it inline as a `secure` block (eye icon explains it), or use **+ → Secure Text Transfer…**. Built in: no `age` program needed to encrypt. |
| **Chat recovery** | Shipped | Automatic backups, restore and **Settings → Developer → Reset & repair**. [Recovery](chat-recovery.md) |
| **Workspace Trust** | Shipped (0.5.7) | The extension starts in an untrusted folder, so the chat opens on a fresh install. |

![Safety and privacy settings](images/settings-safety.png)

## Files, media, CAD and Stage

| Feature | Status | How it works |
|---|---|---|
| **Inline viewers** | Shipped | Images, PDF, Word/Excel/PowerPoint, audio, video (WebM/MKV through a cached MP4), tables and Markdown (with a **Source** toggle) open from a reply. |
| **Review and markup** | Shipped | Highlight, strike through and comment on PDFs, Word and text files; pin a comment to an image or 3D model; sketch with solid, dashed or dotted strokes, arrows and shapes. |
| **CAD Stage** | Shipped | STEP, STL, 3MF, OBJ, IGES, GLB and PLY open in a 3D viewer that hot-swaps live revisions and keeps your camera. A 50-program library sets the correct up-axis, and the creator is detected from file headers. The accelerated importer handles STEP files of 1 MB and up. STEP and IGES scenes are cached on disk. |
| **Optional modules** | Shipped | Tools that not everybody needs stay out of the installation. When a task calls for one, the agent asks: a card in the chat says what the module is for and what it does, Install fills a bar, and the agent goes on with the new tool. With full access it installs by itself and leaves a note. Settings > Skills switches modules on and off, installs one from a file and removes it. A company can block modules, forbid downloads or always ask ([rules and how to add one](../modules/README.md)). First modules: Simulation and Technical drawings. |
| **Technical drawings** | Shipped, optional module | `clanker-preview drawing` turns the STEP of any CAD program into ISO/DIN sheets as PDF, PNG and DXF: frame and zones, title block, ISO 3098 lettering, first-angle views, sections, details, dimensions measured on the model, hole callouts, datums and tolerances. Assemblies get coloured subassemblies, item numbers, a parts list and a step-by-step assembly plan. It reports missing and double dimensions, text on lines, wrong quantities and parts that cannot come in along the drawn way. Needs text-to-cad. It does not certify conformity; a person approves the sheet. |
| **3D viewer profiles** | Shipped | One viewer adapts to the file. Engineering (STEP, IGES): quarter and corner cuts, hover dimensions, mass and parts list, wall, draft and clearance checks, mass by density, version compare. The optional Simulation module adds strength studies with moments, bearing loads, bolt preload, friction, vehicle load cases and a fatigue estimate, and exact collisions through a movement (`clanker-preview fea`, `collisions`; both need text-to-cad). Look-Dev (Blender, GLB, OBJ): PBR textures, MatCaps, material channels, light rotation, scene cameras and animation. Print (STL, 3MF): mesh health, overhangs, layer scrubber, plates and filaments, open in slicer. Spatial (PLY, SPLAT, SPZ): point clouds, Gaussian splats and point-to-point measuring. The pill in the corner overrides the choice. |
| **Game and film scenes** | Shipped | Godot (`.tscn`, `.escn`) and Unity (`.unity`, `.prefab`) scenes open in the 3D viewer without the engine: placement, nested scenes, built-in shapes, baked meshes, grid maps, model files and basic materials. FBX, USD and `.blend` convert through Blender with skinned characters and animation clips; USD needs Blender from blender.org. glTF files keep the textures stored beside them, and VRM avatars open directly. `clanker-preview animate` films a clip or a turntable as MP4, WebM or GIF. Not shown: scripts, lights, terrain, particles and custom shaders. Unreal's own files need an export to GLB or FBX. |
| **Motion in the 3D viewer** | Shipped | A timeline along the bottom of the viewer animates solved loads, joints, exploded views, assembly steps, moving cuts, rig clips and the camera. Loads scale one linear static result, with ghost, force arrows, fixtures and legend; they do not show vibration, impact or fatigue. Joints have end stops and a collision check over the whole movement. Orbit, fly or walk, record the camera, and send the exact view and moment to the AI. Exports MP4, WebM, GIF, PNG frames, animated GLB and a motion file that `clanker-preview animate --motion` reads too. Video needs ffmpeg. |
| **G-code viewer** | Shipped | Mill, lathe, laser and 3D print programs (`.nc`, `.ngc`, `.cnc`, `.tap`, `.gcode`, `.gcode.3mf`) play in the 3D viewer. Milled blocks and turned bars lose material as the tool moves; cutters, holders, print head, laser head and chuck are modelled and cast real shadows; prints build up bead by bead with a layer slider. The panel shows the running line, the steps with their times, and problems such as a rapid move through material, a cut with the spindle off or a part cut free too early. Clicking a path or a problem jumps to its line. Colours by type, tool, speed, height or power. Exports video, and `clanker-preview` renders, inspects, validates and films the same files. View only: three axes, no clamps, tool holders or machine limits. |
| **StageManager** | Shipped | Up to four center-stage slots for CAD, multi-port web previews and **GitHub Stage** (PRs, issues, checks and releases, with select-to-quote). [Stage](stage-and-multiplexing.md) |
| **2D and PCB previews** | Shipped | Agents render and validate 3D and 2D files (STL, STEP, DXF, DWG, Gerber, Excellon, SVG) with the bundled `clanker-preview` tool and show the picture in the chat. |
| **Feedback** | Shipped | **Send feedback** captures the live view, lets you mark it up and files a GitHub issue under your own account. |

![Media, documents and tables in a reply](images/media.png)

## Voice and typing

| Feature | Status | How it works |
|---|---|---|
| **Dictation** | Shipped | Local Whisper or NVIDIA Parakeet, or Groq Whisper, with a personal dictionary, a live mic test, and recordings kept for 7 days so a failed transcription can be recovered. [Voice wiki](wiki/voice/dictation-and-recovery.md) |
| **Global hotkey** | Shipped (Windows) | System-wide on Windows. On Linux bind a desktop shortcut to `~/.clanker/clanker-dictate`. |
| **Typing assistance** | Shipped | Local English and German spelling, optional loopback LanguageTool grammar, and ghost-text suggestions with one master toggle. |

## Sharing, remote access and integrations

| Feature | Status | How it works |
|---|---|---|
| **Chats on another computer** | Pre-release (v0.7.0) | **Settings → Remote → Run chats on another computer** sets up a server or PC over SSH. Turns go on there when the laptop sleeps, with that computer's own sign-ins, and changes come back when you apply them. [Guide](remote-and-cloud.md) |
| **Same chats on all computers** | Pre-release (v0.7.3), opt-in | **Settings → Remote → Same chats on all my computers** keeps chats the same through one computer you reach over SSH. Close the laptop and go on at the desktop. Messages travel; steps, files and code stay where they are. [Guide](remote-and-cloud.md#the-same-chats-on-all-your-computers) |
| **Provider clouds** | Pre-release (v0.7.0) | Run a chat in the cloud of Codex, Claude or Copilot through the provider's own command. [Guide](remote-and-cloud.md#provider-clouds) |
| **Phone page, guests, Slack and Teams** | Pre-release (v0.7.0), opt-in | A hub serves a page for paired devices, with an overview of what every agent there is doing. Guests and channels can only suggest; you send. [Guide](remote-and-cloud.md#phone-and-browser) |
| **Chat sharing** | Shipped | **Manage Chats → Share chat…** saves a `.clanker-share` file or Markdown, or makes an end-to-end encrypted link whose key stays in the URL fragment. Recipients open it read-only or fork it. |
| **People & Agents** | Shipped (0.6.3) | See when a Dot checks in, track delivery, and send messages into a chat. Sharing a chat or skill with a co-worker copies an encrypted link for you to send. Anyone with the full link can open it until expiry. |
| **Dot agent bridge** | Opt-in (0.6.3) | **Connect** publishes an authenticated MCP endpoint through Tailscale Funnel. A Dot can read selected projects’ chats, Git history and live files, including untracked files Git doesn’t ignore. **Disconnect** revokes access and leaves Funnel configured. [Access and controls](release-notes/v0.6.3.md#what-connecting-a-dot-allows) |
| **Dot tasks and queues** | Opt-in (0.6.3) | Choose a Dot for one turn or send a queue to run unattended. Full Access can apply clean local edits automatically. Plan mode and GitHub tasks disable auto-apply. Approve local job requests separately. [Design](plans/dots-bridge-and-people.md) |
| **Apps & MCP** | Shipped (0.6.3) | Discover integrations, choose agents, manage plugins and add custom MCP servers. |
| **Local Remote Gateway** | Opt-in | Loopback, LAN or Tailscale web UI with QR pairing, expiring tokens and rate limiting. |
| **Telegram and tunnel** | Opt-in | Check long runs and approve tasks from your phone; optional Cloudflare tunnel. [Setup](telegram-setup.md) |
| **Atlas** | Shipped | `npm run ui:atlas` serves an interactive walkthrough of every screen, the style guide, and a provider comparison. [Atlas wiki](wiki/atlas/screens-and-walkthroughs.md) |
| **Visor bridge** | Shipped | The command surface used by sibling tools. [Interface](ai-bridge-interface.md) |

![Share a chat with highlighted redactions](images/share.png)

## Under the hood

- **Rust core.** `clanker-core` and the `clankerd` daemon are the default engine: stream parsing, the `ChatRun` state machine, routine reduction and multi-client replay, with zero C dependencies. [Core README](../core/README.md)
- **Bundled extension.** An `esbuild` bundle keeps the VSIX small and startup fast.
- **Tests.** About 1,900 unit tests, JS-to-Rust differential tests, Playwright UI suites, real-process provider fixtures, and a real-editor smoke test that installs the VSIX into VS Code on Windows and Linux.

## Platforms

| Platform | Status |
|---|---|
| Windows 10/11 | A Windows CI job runs the unit tests. For 0.5.7 the packaged VSIX was also installed into real VS Code on Windows Server 2025, Windows 11 ARM, a profile path with spaces and non-ASCII characters, and a Windows 11 virtual machine. |
| Linux | Verified on Ubuntu 24.04 (GNOME) and Kubuntu (KDE Plasma, Wayland): notifications, chimes, keep-awake, clipboard, dictation, process cleanup and Antigravity quota discovery. |
| macOS | Preview since 0.7.1. CI runs the tests on macOS and opens the package in real VS Code on Apple silicon and Intel. Not tried by a person yet: dictation, notifications and the sign-ins of the tools. |
| Editors | VS Code (smoke-tested from 1.90 to the current stable) and Antigravity IDE. Other VS Code forks (Cursor, VSCodium) are not tested. Details: [support matrix](support-matrix.md). |
| Standalone desktop app | **Preview** only: a GPUI technical demo of the shared core, not a release target. See [the roadmap](roadmap.md). |
