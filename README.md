<p align="center">
  <img src="docs/images/hero.png" alt="Clanker Controller: one chat for every coding agent, inside your editor. Claude Code, Codex, Antigravity, GitHub Copilot and Grok." width="100%">
</p>

**Clanker Controller** is one chat for every coding agent, inside **VS Code** and **Antigravity IDE**. Claude Code, Codex, Antigravity (Gemini), GitHub Copilot, Grok, and any [ACP v1](https://agentclientprotocol.com) agent share a single conversation. Pick a model per message, or let Auto routing choose from your live quota and public benchmarks.

It drives the official CLIs you already have installed, so your sign-ins, subscription plans and local setup stay exactly as they are. Clanker needs no API key for them and never sits in your billing.

<p align="center">
  <img src="docs/images/hero-chat.png" alt="The Clanker Controller chat: step checklists for a running turn, four queued prompts under it, and the usage rings and project rail on the right" width="560">
</p>

> Every screenshot here is the real chat renderer with synthetic demo data. No real chats, paths or tokens.

## Get started

1. **Install** Clanker Controller from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=clanker-controller.ai-chat-panel) (VS Code) or [Open VSX](https://open-vsx.org/extension/clanker-controller/ai-chat-panel) (Antigravity IDE).
2. **Have at least one CLI signed in:** `claude`, `codex`, `agy`, `copilot` or `grok`. The first-run **Setup guide** finds the ones you have, installs missing ones and signs you in. Reopen it any time from **Settings → General → Setup guide**.
3. **Click the Clanker icon** in the Activity Bar. The chat opens in the Secondary Side Bar on the right, so your Explorer stays open. If it does not open, use **Open chat in an editor tab** on the launcher.
4. **Pick a project and a model, type, press Enter.**

Optional companion: **Clanker Paper & Ink** (matching light and dark editor themes).

## What you get

| | |
|---|---|
| **One thread, five CLIs and more** | Switch model mid-chat and the next agent gets a condensed briefing that links to the full local transcript. Add OpenCode, Goose, Kimi Code, Cline, Cursor Agent, Kiro and 20+ more from 32 ACP registry presets. |
| **Never lose a night to a usage cap** | Live usage rings per provider. A prompt that hits a limit queues **Continue** for the exact reset, even with the editor closed. If a pool is spent, the card says "out of usage" and when it returns. |
| **Queue, schedule, reorder** | Stack follow-ups behind a running turn, schedule one for a clock time, drag to reorder, add a **Pause before** barrier. |
| **Parallel work without collisions** | `/worktree new` gives each chat its own git worktree. Councils, swarms and multi-lane **Markdown Routines** fan work out across vendors, with quota-budget gates. |
| **Safe by default** | Ask, Auto or Full Access per chat. One-click **Undo turn** restores only what that turn changed. Per-project Post-Turn Checks, redacted sharing, and encrypted Secure Text Transfer. |
| **More than text** | PDF, Office, audio, video and tables open inline. 3D and CAD models open in a live viewer that follows each revision. Mark up documents, images and models and send the markup back. |
| **Talk and type** | Local or Groq dictation with a personal dictionary and recoverable recordings. English and German spell-check offline. |
| **People & Agents** | Message your OpenAI Dot, send it selected prompts or whole queues, and review its work. Create encrypted chat and skill links for co-workers. |
| **Apps & MCP** | Choose which agents can use GitHub, Gmail, Notion and other integrations. Manage plugins and custom MCP servers in the same place. |
| **Reach it from anywhere** | Pair a phone over LAN or Tailscale with a QR code, or use Telegram. Share a chat as a file or an end-to-end encrypted link. |

**Before connecting a Dot**

The bridge is off by default. **People → Setup → Connect** uses Tailscale Funnel to publish an authenticated MCP endpoint over public HTTPS. A paired Dot can read chats, Git history and live files in selected projects, including uncommitted changes and new files Git doesn’t ignore. **Full Access** can apply clean edits without a second approval. Local job requests require approval in People.

**Disconnect** revokes the Dot’s access. Manage Funnel separately in Tailscale. See [v0.6.3 access, sharing and local measurements](docs/release-notes/v0.6.3.md) and the [full feature list](docs/features.md).

<table>
  <tr>
    <td width="50%"><img src="docs/images/acp-agents.png" alt="Settings, Models: 32 ACP v1 agent presets with brand icons and handshake testing"><br><sub><b>Any ACP v1 agent.</b> 32 registry presets with a live handshake test.</sub></td>
    <td width="50%"><img src="docs/images/agents.png" alt="The Agents panel listing a running researcher and two finished helper agents"><br><sub><b>Agents panel.</b> Subagents, Councils and Routines in one place.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/media.png" alt="An audio player, a PDF and a table opened inline in a reply"><br><sub><b>Files inline.</b> Audio, PDF and tables open in the reply.</sub></td>
    <td width="50%"><img src="docs/images/share.png" alt="The Share chat sheet with a secret highlighted for redaction before export"><br><sub><b>Share with redaction.</b> Secrets are highlighted before anything leaves.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/settings-accounts.png" alt="Settings, Accounts: Claude Code, Codex, Antigravity, GitHub Copilot and Grok connection status"><br><sub><b>Your CLIs.</b> Sign-in state and plan per provider.</sub></td>
    <td width="50%"><img src="docs/images/settings-remote.png" alt="Settings, Remote: local web companion, Telegram and Cloudflare tunnel"><br><sub><b>Remote.</b> Opt-in phone access over LAN, Tailscale or Telegram.</sub></td>
  </tr>
</table>

## A scheduler that works while you sleep

Hit a cap at 2 a.m.? Clanker queues **Continue** for the exact reset, in the same chat, model and project. You can also schedule any prompt for a clock time, stack follow-ups, set a one-shot **Pause before** barrier, or **Change model** on a waiting prompt to move it to another provider.

<p align="center">
  <img src="docs/images/queue.png" alt="Four queued prompts above the composer, each with its model and a send-now arrow" width="560">
</p>

Scheduled prompts run while the editor is open. To run due prompts with the editor closed, choose **Clanker Controller: Run Scheduled Prompts While the Editor Is Closed** from the Command Palette. It installs a removable local timer (`systemd --user` on Linux, Task Scheduler on Windows); nothing is installed unless you turn it on.

**Start usage windows early.** Subscription limits usually run in rolling 5-hour windows that begin with your first prompt. Turn on **Start usage windows early** and Clanker sends `"respond with 1"` every 5 hours to the cheapest model of each connected subscription CLI, from an empty temp folder with tools disabled. It skips any CLI billed per token through an API key.

<p align="center">
  <img src="docs/images/settings-windows.png" alt="Settings, Usage and Limits: automatic Continue after resets and starting usage windows early" width="520">
</p>

## Subscriptions versus API prices

Clanker prices every turn at each provider's published pay-per-token rates and shows it as **API value**: a comparison, not a bill. The work itself ran on your flat-rate plans.

<p align="center">
  <img src="docs/images/cost.png" alt="October 2026 at API prices: 989 dollars. The same work on subscriptions at 45 dollars a month, 22 times cheaper." width="100%">
</p>

A snapshot from the maintainer's own coding between Sep 22 and Nov 15, 2026 (285 chats, 2,545 priced turns):

| Measure | Value |
|---|---|
| At API prices | **$1,751** in total (±20%), roughly $1,000 a month |
| By provider | Claude Code $1,169 · Codex $423 · Antigravity $160 |
| October alone | **$989** at API prices |
| Subscriptions | Claude Pro $20 + ChatGPT Plus $20 + Gemini student plan $5 = **$45 a month** |
| Result | 989 ÷ 45 ≈ **22x cheaper**, about $940 saved in October |

Read it with care. API value carries a ±20% band, and models without a published rate count as zero rather than a guess. Plan prices vary, so use your own. Subscriptions trade pay-as-you-go flexibility for rolling windows, which is why the scheduler and early window starts exist. Open **Settings → Usage History** for your own numbers by provider, model, project and time range.

## Keep your Claude Code and Codex setup

- **Your sign-ins and plans stay native.** Optional extras, such as Groq cloud dictation or a Gemini API key pool beside an Antigravity subscription, are opt-in.
- **Sessions stay compatible.** Codex threads keep syncing with the ChatGPT app, and Claude Code sessions can still open in the Claude app through Remote Control.
- **Every chat has one explicit project root** that follows queued and scheduled turns, even when you switch tabs.
- **Adding a CLI takes one provider module.** GitHub Copilot is the worked example in [adding a provider](docs/adding-a-provider.md).

## Platforms

| Platform | Status |
|---|---|
| **Windows 10/11** | Supported. CI runs on Windows. For 0.5.7 the packaged VSIX was also installed into real VS Code on Windows Server 2025, Windows 11 ARM and a Windows 11 VM. |
| **Linux** | Supported. Verified on Ubuntu 24.04 (GNOME, X11 and Wayland) and Kubuntu (KDE Plasma, Wayland). The global dictation hotkey is Windows-only; on Linux bind a shortcut to [`~/.clanker/clanker-dictate`](scripts/linux/README.md) or use **Clanker Controller: Dictate** in the editor. |
| **macOS** | Preview since 0.8.0-beta.2. CI runs the tests on macOS and opens the package in real VS Code on Apple silicon and Intel. Not tried by a person yet: dictation, notifications and the sign-ins of the tools. |
| **Editors** | VS Code and Antigravity IDE. Cursor and VSCodium are not tested. |

## Where this is going

V1 is this extension, polished. A design and feature freeze is in place while the open items are finished and a pilot group tries it. The standalone desktop app in [`apps/desktop/`](apps/desktop/README.md) is a technical demo of the shared Rust core, not a release target.

- [**Version 0.6.5**](docs/release-notes/v0.6.5.md) redraws permissions, questions and charts, adds G-code, motion and scene viewing in 3D, and imports terminal sessions.
- [**Version 0.6.4**](docs/release-notes/v0.6.4.md) adds scroll-to-zoom in the Atlas, unifies skill shortcuts and keeps rendered images separate from live 3D models.
- [**Version 0.6.3**](docs/release-notes/v0.6.3.md) added People, the opt-in Dot bridge, Apps & MCP, side replies and faster STEP imports.
- **Toward V1:** overnight scheduler and voice verification on real hardware, the backend moving into Rust, a frontend rewrite, Secret Drop, and a shorter first run.
- **After V1:** lid-closed agents, multi-machine setups, more forges and JetBrains.

Every item, in plain language, is in the **[roadmap](docs/roadmap.md)**. The working backlog is [TODO.md](TODO.md).

## From source

Requires Node.js 24 or later.

```bash
git clone https://github.com/Alexander-Ettl/Clanker-Controller.git
cd Clanker-Controller
npm install
node scripts/install-extension.mts        # vscode, antigravity or all; add --link to develop live
```

Reload the editor window. On Windows you can also run `extensions/chat/install-into-antigravity.ps1 -Link`. To browse every screen without an editor, run `npm run ui:atlas`.

## Documentation

| Read | For |
|---|---|
| [Feature list](docs/features.md) | Everything Clanker does today |
| [Roadmap](docs/roadmap.md) | What is planned and what to expect |
| [Field-guide wiki](docs/wiki/README.md) | Workflow-by-workflow behavior (also rendered in the Atlas) |
| [Release notes](docs/release-notes/v0.6.5.md) | What changed, per version |
| [Documentation index](docs/README.md) | Architecture, publishing, legal and development guides |
| [Development guide](docs/development.md) and [AGENTS.md](AGENTS.md) | Working on the code |

## Repository

| Folder | What lives there |
|---|---|
| [`extensions/chat/`](extensions/chat/README.md) | The main extension: chat UI, StageManager, `clanker-ui` blocks, Routines, scheduler, projects, CLI runners |
| [`extensions/theme/`](extensions/theme/README.md) | Clanker Paper & Ink editor themes |
| [`core/`](core/README.md) | Pure-Rust core: `clanker-core`, `clanker-stream`, `clanker-protocol`, `clanker-client`, `clankerd` |
| [`apps/desktop/`](apps/desktop/README.md) | Standalone GPUI desktop shell (technical demo) |
| [`apps/atlas/`](apps/atlas/) | UI Atlas, style guide and interactive walkthroughs |
| [`packages/voice-router/`](packages/voice-router/README.md) | Native capture, transcription and prompt routing |
| [`docs/`](docs/README.md) | Guides, launch readiness and the wiki |

## Not affiliated

Clanker Controller is an independent open-source project. It is not affiliated with, endorsed by, or sponsored by Anthropic, OpenAI, Google, GitHub or xAI. Claude, Claude Code, Codex, ChatGPT, Gemini, Antigravity, GitHub Copilot and Grok are trademarks of their respective owners. Their names appear here only to describe which local CLI a feature drives; the extension runs the CLIs you installed and signed in to yourself.

Provider terms govern the accounts you connect. Review [what leaves your device](docs/compliance-eu.md#what-leaves-your-computer) and the [legal launch review](docs/legal-launch-review.md) before enabling optional cloud features or switching providers on confidential projects.

## License

[Mozilla Public License 2.0](LICENSE). Use Clanker Controller in any project, including closed-source work. If you modify one of its MPL-licensed files and distribute the result, that modified file stays under MPL-2.0 and its source stays available.

### Credits and third-party licenses

- **Council skill** ([`extensions/chat/skills/council/`](extensions/chat/skills/council/)): adapted from [t3dotgg/tstack](https://github.com/t3dotgg/tstack) by **Theo Browne (t3.gg)**, MIT License ([license](extensions/chat/skills/council/LICENSE)).
