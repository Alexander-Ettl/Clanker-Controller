<p align="center">
  <img src="docs/images/hero.png" alt="Clanker Controller: one chat for all your AI harnesses, built on flat-rate subscriptions" width="100%">
</p>

**Clanker Controller** puts your coding agents into one chat window inside **VS Code** and **Antigravity IDE** (with a native GPUI desktop shell in preview). Claude Code, Codex, Antigravity (Gemini), GitHub Copilot, and Grok sit side by side. Pick a model per message or let Auto routing choose based on live quota and benchmarks. Because Clanker drives the official CLIs you already installed, your sign-ins, subscription plans, and local setup stay untouched.

<p align="center">
  <img src="docs/images/hero-chat.png" alt="One chat where Claude Opus writes a fix, GPT-6.1-Sol reviews it and Gemini writes the changelog. The usage rings for all three sit on the right." width="900">
</p>

> The screenshot above is the real chat UI populated with synthetic demo data.

## What ships today

A short map of what actually runs in the repo today. The longer inventory with exact module paths lives in [docs/capabilities.md](docs/capabilities.md), and workflow details live in the [field-guide wiki](docs/wiki/README.md).

- **Five providers in one thread:** Claude Code, Codex, Antigravity (Gemini), GitHub Copilot, and Grok share a single conversation. Switching mid-chat gives the next agent a condensed handoff briefing where every omitted section links back to the full local transcript. Use `/architect` to plan with one model and build with another, or spawn cross-vendor workers through the [agent bridge](docs/agent-bridge.md).
- **Dynamic Island composer & portrait rail:** The narrow right-hand sidebar holds the full workflow (composer, queue, approvals, worktrees, usage rings, and attachments) without stealing your Explorer pane. Detach chats into floating editor panels whenever you want more room; local English/German spell-check and open-file attachment chips stay out of the way until you need them.
- **Parallel git worktrees & 20+ agent swarms:** Run `/worktree new` so each chat works on its own branch without clobbering sibling edits. When a task fans out into a 3-vendor Council or a 20+ worker swarm, inline dashed book-spline cards automatically switch to a compact grid with a live progress bar so the transcript stays readable.
- **Markdown Routines:** Compile plain `.md` / `.routine.md` workflows (`turn`, `split`, `merge`, `gate`) across isolated git worktrees with retry caps and live quota-budget gates, alongside legacy [Loops](docs/loops.md) bridged into the same runner.
- **Native CAD, 2D & GitHub Stage (`StageManager`):** Keep your chat in the portrait rail while projecting bigger artifacts into VS Code's center editor area (`StageManager`, up to 4 managed slots, plus guarded `clanker-ctl stage` verbs). Inspect live-rebuilding 3D/2D CAD models (Blender, SolidCraft, build123d, CadQuery, OpenSCAD, FreeCAD, OCCT WASM) with 3D pin comments, watch multi-port loopback web previews, or open a native **GitHub Stage** for PRs, issues, checks, and releases where selecting any text drops a quote chip straight into the composer. See [Stage and multiplexing](docs/stage-and-multiplexing.md).
- **Inline interactive `clanker-ui` blocks:** Any connected model can output a fenced `clanker-ui` JSON block rendered locally in Vanilla JS and SVG under strict CSP (zero `eval`, zero external CDNs). Six block types ship today: `chart`, `plot` (safe recursive-descent math evaluator with interactive parameter sliders), `calc`, `metric`, `compare`, and an offline-first SVG `map` with keyless handoff links to Google Maps, Apple Maps, and OpenStreetMap. See [Intelligent UI](docs/intelligent-ui.md).
- **Encrypted E2EE chat sharing:** Share selected completed turns as local `.clanker-share` files, clean Markdown, or end-to-end encrypted AES-256-GCM share links where the decryption key stays client-side in the URL fragment. Secrets and personal-data patterns are highlighted and scrubbed before export, and recipients can open shares read-only or fork them into a fresh chat.
- **Quota rings, scheduler & early windows:** Live usage rings show what's left in each provider's window, the scheduler automatically queues **Continue** after a limit resets (even with the editor closed via an optional OS timer), and an API value meter tracks what the same work would have cost at pay-per-token rates.
- **Local Rust core (`clanker-core` & `clankerd`):** A pure-Rust, zero-C-dependency sidecar and local IPC daemon (Unix domain sockets on Linux, Named Pipes on Windows) handle stream parsing, the `ChatRun` state machine, routine reduction, and multi-client session replay.
- **Standalone GPUI desktop preview:** [`apps/desktop/`](apps/desktop/README.md) is a native Rust GPUI window attached to the same `clankerd` daemon, shipping a streaming composer, approvals, diff cards, 3D `PreviewSurface` cards, and a routine strip (desktop installers and code signing are still in progress).
- **Undo, voice & remote access:** One-click **Undo turn** restores only the files changed by that turn; dictation runs locally (`whisper.cpp`) or via Groq Whisper with a personal dictionary and recoverable recordings; optional Telegram and tunnel controls let you check long runs from your phone.

## Keep your Claude Code and Codex setup

Clanker doesn't replace your tools or sit in the middle of your billing. It invokes the real `claude`, `codex`, `agy`, `copilot`, and `grok` CLIs headlessly and renders their structured streams in one place.

- **Your own sign-ins and plans stay native.** Coding agents run on the CLI accounts already signed in on your machine, so Clanker needs no API key for them and doesn't bill you. Optional extras (like Groq cloud dictation or Gemini API key pools alongside an Antigravity subscription) are strictly opt-in.
- **Sessions remain compatible.** Codex threads continue syncing with the ChatGPT app, and Claude Code sessions can still open in the Claude app through Remote Control.
- **Mix providers on the same project.** Every chat binds to one explicit project root (and optional git worktree) that follows queued and scheduled turns even when you switch tabs.
- **Extensible by design.** Adding another CLI takes one provider module; GitHub Copilot is the worked example in [docs/adding-a-provider.md](docs/adding-a-provider.md).

## A scheduler that works while you sleep

Hit a usage cap at 2 a.m.? Clanker queues **Continue** for the exact reset time in the same chat, model, and project. You can also schedule any prompt for a clock time, stack follow-up prompts behind a running turn, set a one-shot **Pause before** barrier on a queue row, drag to reorder, or move a waiting task onto another provider with **Change model**.

<p align="center">
  <img src="docs/images/scheduler.png" alt="Three scheduled prompts waiting in the composer: two for the Claude reset in one and a half hours, one for a clock time" width="620">
</p>

Scheduled prompts run automatically while the editor is open. If you want due prompts to fire after closing the editor, run **Clanker Controller: Run Scheduled Prompts While the Editor Is Closed** from the Command Palette. It installs a removable local timer (`systemd --user` on Linux, Task Scheduler on Windows) that steps aside whenever an editor window opens, leaving the reply ready in your chat when you come back. Nothing is installed unless you turn it on.

## Start usage windows early

Subscription limits usually work in rolling 5-hour windows starting from your first prompt. Enable **Start usage windows early** in Settings or the Setup guide and Clanker sends `"respond with 1"` every 5 hours to the cheapest model of each connected subscription CLI, from an empty temp folder with tools disabled. It uses a handful of tokens and skips any CLI billed per token through an API key.

<p align="center">
  <img src="docs/images/settings-windows.png" alt="Settings rows for automatic continue, automatic CLI updates and starting usage windows early, with the last warm-up per provider" width="560">
</p>

If your machine isn't running all day, an optional Codex-only experiment runs warm-ups inside your own Google Cloud project on a weekly schedule (see `extensions/chat/cloud-warmup/`).

## The math: subscriptions vs API prices

Clanker tracks an **API value** estimate alongside every turn by pricing observed tokens at each provider's published pay-per-token rates. That number is a comparison, not a bill; the actual work ran on your flat-rate subscriptions.

<p align="center">
  <img src="docs/images/cost.png" alt="October 2026 at API prices: 989 dollars. The same work on subscriptions at 45 dollars a month, 22 times cheaper." width="100%">
</p>

These figures come directly from the maintainer's own coding usage and actual monthly plans:

| Measure | Value |
|---|---|
| Work measured | Sep 22 to Nov 15, 2026, 285 chats, 2,545 priced turns |
| At API prices | **$1,751** in total (±20%), roughly $1,000 a month |
| By provider | Claude Code $1,169 · Codex $423 · Antigravity $160 |
| October alone | **$989** at API prices |
| Subscriptions | Claude Pro $20 + ChatGPT Plus $20 + Gemini student plan $5 = **$45 a month** |
| Result | 989 ÷ 45 ≈ **22x cheaper**, roughly $940 saved in October |

Read that table with care. API value carries a ±20% estimate band, and models without a published rate count as zero rather than a guess. Claude turns are priced from token counts at Anthropic's list rates because Claude Code's reported cost figure ran roughly 1.8x high for Sonnet 5.x when prices were checked on 2026-11-15. Plan prices vary, so plug your own into the math; subscriptions trade pay-as-you-go flexibility for rolling rate windows, which is why the scheduler and early window starts exist.

<p align="center">
  <img src="docs/images/settings-api-value.png" alt="The API value card in settings: about 1.8 thousand dollars in total, split by provider, 300 dollars this month" width="520">
</p>

Open **Chat Settings > General > API value** (or **Settings > Usage History**) to inspect your own breakdown by provider, model, and time range.

## Install

You need **VS Code** or **Antigravity IDE** plus at least one supported CLI (`claude`, `codex`, `agy`, `copilot`, or `grok`).

**Platforms:** Windows 10/11 and Linux both have CI jobs. Linux is verified on Ubuntu 24.04 (GNOME, X11 and Wayland) and Kubuntu (KDE Plasma, Wayland), covering notifications (`notify-send`), chimes (`paplay`/`pw-play`/`ffplay`), keep-awake (`systemd-inhibit`), clipboard (`wl-copy`/`xclip`), image shrinking (`ffmpeg`), microphone capture (`ffmpeg`/`pactl`), MPRIS media pause (`busctl`), process cleanup, and Antigravity quota discovery (`/proc`, `ss`). The global dictation hotkey is Windows-only; on Linux, bind a desktop shortcut to [`~/.clanker/clanker-dictate`](scripts/linux/README.md) or bind **Clanker Controller: Dictate** inside the editor. macOS remains untested.

**From the store:** Install **Clanker Controller** from the VS Code Marketplace (VS Code) or Open VSX (Antigravity IDE). Install the optional **Gemini, Claude & Codex Usage** extension if you want quota gauges in the status bar, and **Clanker Paper & Ink** if you want the matching light/dark editor themes.

**From source** (requires Node.js):

```bash
git clone https://github.com/Alexander-Ettl/Clanker-Controller.git
cd Clanker-Controller
npm install
node scripts/install-extension.mjs        # vscode, antigravity or all; add --link to develop live
```

Reload your editor window. The first-run Setup guide detects existing CLIs (including binaries bundled with the Claude Code or Codex IDE extensions), connects accounts, and sets up optional voice or routing. Reopen it anytime from **Chat Settings > General > Setup guide**. See [provider setup details](extensions/chat/README.md#cli-discovery-and-sign-in).

On Windows you can also run `extensions/chat/install-into-antigravity.ps1 -Link`.

## Repository

| Folder | What lives there |
|---|---|
| [`core/`](core/README.md) | Pure-Rust core (`clanker-core`, `clanker-stream`, `clanker-protocol`, `clanker-client`, `clankerd`) |
| [`extensions/chat/`](extensions/chat/README.md) | Main extension: chat UI, `StageManager`, `clanker-ui` blocks, Routines, scheduler, projects, CLI runners |
| [`extensions/usage/`](extensions/usage/README.md) | Usage and quota statusbar extension |
| [`extensions/theme/`](extensions/theme/README.md) | Clanker Paper & Ink IDE themes |
| [`apps/desktop/`](apps/desktop/README.md) | Standalone native Rust GPUI desktop shell preview |
| [`apps/atlas/`](apps/atlas/) | UI Atlas, Style Guide, and interactive walkthroughs |
| [`packages/voice-router/`](packages/voice-router/README.md) | Native capture, transcription, and prompt routing |
| [`docs/`](docs/README.md) | Architecture guides, [V1 launch readiness](docs/v1-launch-readiness.md), and [field-guide wiki](docs/wiki/README.md) |

Contributing or hacking locally? Start with [docs/development.md](docs/development.md), [AGENTS.md](AGENTS.md), and the single backlog in [TODO.md](TODO.md).

## Not affiliated

Clanker Controller is an independent open-source project. It is not affiliated with, endorsed by, or sponsored by Anthropic, OpenAI, Google, GitHub, or xAI. Claude, Claude Code, Codex, ChatGPT, Gemini, Antigravity, GitHub Copilot, and Grok are trademarks of their respective owners. Their names appear here solely to describe which local CLI a feature drives; the extension runs the CLIs you installed and signed in to yourself.

Provider terms govern the accounts you connect. Review [what leaves your device](docs/compliance-eu.md#what-leaves-your-computer) and the [legal launch review](docs/legal-launch-review.md) before enabling optional cloud features or switching providers on confidential projects.

## License

[Mozilla Public License 2.0](LICENSE). You can use Clanker Controller in any project, including closed-source work. If you modify one of its MPL-licensed files and distribute the result, that modified file stays under MPL-2.0 and its source must remain available.

### Credits & Third-Party Licenses

- **Council skill** ([`extensions/chat/skills/council/`](extensions/chat/skills/council/)): adapted from [t3dotgg/tstack](https://github.com/t3dotgg/tstack) by **Theo Browne (t3.gg)**, licensed under the [MIT License](extensions/chat/skills/council/LICENSE).
