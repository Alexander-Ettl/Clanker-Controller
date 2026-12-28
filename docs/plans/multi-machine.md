# Clanker on many machines and clouds

Agreed direction for SERVER-01 · 2026-12-25 · Built up to step 6 on the branch `feat/remote-cloud`, not released. How to use it is in [Another computer, clouds and phone](../remote-and-cloud.md), what was tested where in the [worksheet](remote-cloud-worksheet.md). The background research is in [Personal cloud and mobile clients](cloud-and-mobile.md).

**Clanker is the hub that connects people, machines and agents. The providers' own tools do the work, each under its owner's own login.**

## The whole picture

```mermaid
flowchart TD
  you[You: laptop, phone, browser] --> shared[Shared chat]
  you -->|New device| pair[Pair with a one-time code] --> shared
  mate[Colleague with their own Clanker] --> shared
  guest[Guest with a link] --> shared
  slack[Slack / Teams] --> conn[Connector: drafts tasks, never starts them] --> shared
  shared --> who{Who sent it?}
  who -->|You| hub[Clanker hub: chats, queue, handoffs]
  who -->|Colleague| theirs[Their agent, machine, login and Git branch]
  who -->|Guest or Slack / Teams| approve{Owner approves?}
  approve -->|Yes| hub
  approve -->|No| drop[Dismissed]
  hub --> sync[Settings sync: never logins]
  hub --> where{Where should it run?}
  where -->|Hub| cli[Official agent tools on that machine]
  where -->|Another own machine| cli
  where -->|Provider cloud| cloud[Claude, Codex or Copilot cloud]
  where -->|Company| api[Company API key, paid by usage]
  cli --> result[Code to a Git branch, reply to the chat]
  cloud --> result
  api --> result
  theirs --> result
  result --> next{Another agent continues?}
  next -->|Yes| brief[Handoff briefing] --> where
  next -->|No| live[Live on all devices, notification to Slack / Teams]
  live -->|Release| check{Passes on Windows, Mac and Linux?}
  check -->|Yes| ship[Release]
  check -->|No| brief
```

## How it works

- **One program everywhere.** The hub is the same `clankerd` that runs on a laptop. A "cloud" is a hub that never sleeps: a home server first, a hosted one later. Hosted means a virtual machine per customer, never several customers in one hub.
- **One owner per chat.** Exactly one hub writes a chat; every other device shows it and sends commands to it. A chat moves to another hub only while it is idle. There is no merging of two diverged copies.
- **Devices are remote controls.** A new device is paired with a one-time code or QR and gets its own key, which can be revoked on its own. A phone needs no provider login.
- **What syncs:** chats between the user's own computers through one hub, only when switched on (`hub_shelf.rs`, `shelf_sync.rs`, `lib/chat-sync.ts`; one list of messages per chat that only grows, compared by checksum, so what both sides wrote ends up in one chat; steps, files and images stay); skills and instructions, one way and only when switched on; Clanker's settings through VS Code's Settings Sync; the list of projects through the code that was sent. Code travels as Git objects over SSH, what is committed included. Provider logins, permissions and machine-specific paths do not sync.
- **Network:** Tailscale and SSH to begin with. A built-in peer-to-peer connection can follow in a separate program.

## Where work runs

| Place | Login used | Notes |
|---|---|---|
| The hub | The official tool's own login on the hub | Continues with the laptop closed when the hub is a server |
| Another machine you own | That machine's own login | For another operating system or special hardware |
| Provider cloud | Your subscription, started through the official tool | Claude, Codex, Copilot and Gemini, always with the computer's default sign-in for that tool. Antigravity's remote agents take a message only in a terminal (tried 2026-12-26), so one opens for every message to Gemini |
| Company account | The company's own API key | Billed by usage, for its authorised users |

When one agent hands over to another, Clanker passes the goal, progress, open points and Git branch. This also works between providers.

## Rules that protect users' accounts

These follow the published terms as read in December 2026. They are not legal advice.

1. Clanker runs the unmodified official tools and never reads, copies, stores or passes on a provider login.
2. Each machine signs in once by itself. Login files are never copied between machines.
3. Nobody uses another person's subscription. A colleague's message runs on the colleague's own agent.
4. A message from a guest, Slack or Teams is a suggestion. The owner reads and sends it. There is no "always approve" and no automatic sending. No provider has confirmed this pattern in writing, so it is meant for occasional input on the owner's own work.
5. Clanker never switches to a second account of the same provider to get around a limit. It may offer another provider.
6. Hosting Clanker for customers waits for written answers from the providers and for the data protection work in [EU compliance](../compliance-eu.md). How it would work: [Selling hosting](hosting.md).

Sources: [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) · [Anthropic consumer terms](https://www.anthropic.com/legal/consumer-terms) · [OpenAI EU terms](https://openai.com/policies/eu-terms-of-use/) · [Antigravity terms](https://antigravity.google/terms/). See also the [legal launch review](../legal-launch-review.md).

## Working together

- **Shared chat:** everyone sees the same live chat, with comments and @mentions. Each message either runs on the sender's own agent and branch or goes to the owner as a suggestion.
- **Slack and Teams first:** notifications, approval cards and drafted tasks go to the tool a company already uses.
- **Own messenger later:** only if people start using shared chats as one. The hard part is push notifications, offline delivery, group rights, deletion, abuse handling and data protection, not the messages.

## Build order

1. **Fix lost Google sign-ins.** Added accounts' login folders disappear from the extension's storage (`AGY-HUB-TOKEN` in [TODO.md](../../TODO.md); fixed, not released yet).
2. **Release check on real machines** (`LAB-08`): built as `scripts/verify-release-nodes.mts`, Windows and Linux first. macOS follows once Clanker is confirmed to work there.
3. **`clankerd` becomes the only writer of chats**, so two devices can't overwrite each other. Built for chats on a hub; a chat in the local folder is still written by the editor.
4. **Home hub:** pairing, skills and phone access. Built.
5. **Other machines and provider clouds**, with handoffs between them. Built.
6. **Shared chats, Slack and Teams.** Built with guests who suggest; colleagues whose own agents work in the same chat are open.
7. **Later:** [hosting](hosting.md), own messenger.

Steps 4 to 7 are new product features and fall under `FREEZE-01`. Setting up machines for testing does not.

## Tried on real machines

On 2026-12-25, in an unprivileged Debian container on an Unraid server, reached over Tailscale and SSH:

- The v0.6.6 Linux package passed `vscode-smoke.mts` in a clean VS Code 1.151.1, on the Rust engine.
- `clankerd` kept running after the SSH connection closed. It answered a laptop in 2 to 3 ms on the same home network and refused a wrong token.
- Claude Code, Codex and Antigravity were each signed in on the server through their own login. Started over SSH without Clanker, each finished a one-file task after the laptop had disconnected.
- Since 2026-12-26 Clanker chats run there and on the Windows computer, see the [worksheet](remote-cloud-worksheet.md).

On the same day, over SSH on a Windows 11 Pro x64 desktop that was in use: the v0.6.6 Windows package passed `vscode-smoke.mts` in a clean VS Code 1.151.1 on the Rust engine, and the test suite passed (2,259 passed, 63 skipped). Both ran without a visible window. This is a first manual version of the release check in step 2.

**Gap found:** the extension declares `"extensionKind": ["ui"]`, so it always runs on the computer in front of you. Opening the server through VS Code Remote-SSH does not move the work there. That connection exists now: `clankerd link` over SSH.

## Not proven yet

- **A reply from Claude's cloud back into Clanker.** It comes on a branch that Clanker names. Starting a session and sending messages worked with the real service; the way back was tested only with a stand-in.
- **Copilot's cloud, Slack and Teams** were tested only with stand-ins.
- **Copilot's cloud interface** is a preview and may change.
- **Clanker on macOS** has never been run by us.
- **The way a guest suggests and the owner sends** has not been confirmed by a provider in writing.
