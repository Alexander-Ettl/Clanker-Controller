# Clanker Controller roadmap to V1

What is planned, in what order, and what you can expect. [TODO.md](../TODO.md) is still the single working backlog; this page explains each item in plain language. Task IDs (`BIZ-01`, `SCHED-01`, …) match `TODO.md` and stay stable, so you can follow one item through both files and any future GitHub issue.

For what already works, see the [feature list](features.md). The Go/No-Go checklist is in [V1 launch readiness](v1-launch-readiness.md).

## The direction

**The VS Code extension is the product.** V1 is the extension, polished, not a new app.

- **Design and feature freeze.** Until a pilot group reports back, work goes into fixing and finishing what exists. No new surface areas.
- **Customers before more building.** Defining the buyer, the business model and funding comes before new features.
- **The standalone desktop app is a technical demo,** not a release target. It stays in the repository because it proves the shared Rust core works outside VS Code.
- **Extension IDs, command IDs and settings IDs stay stable** through any rename, so your settings and chats carry over.

## Shipped in v0.5.7

A stability and documentation release (2026-12-10).

| Item | What you get |
|---|---|
| **REL-0.5.7** | Fixes the chat never loading on a fresh Windows install: the extension is now allowed to start in an untrusted folder. The release test installs the VSIX with Workspace Trust on, so this cannot regress unnoticed. |
| **Launcher fallback** | If the sidebar chat does not open within a few seconds, the launcher opens the chat in an editor tab. |
| **Out-of-usage message** | A spent Antigravity Claude and GPT pool is reported as "out of usage" with the reset time, instead of "unavailable". |
| **Real-editor smoke test in CI** | Every build installs the VSIX into real VS Code on Windows and Linux and requires the chat to load. |
| **STORE-01** | New README, feature list, roadmap and store screenshots (this documentation set). |

Still open: whether agent runs should ask or refuse until a folder is trusted (`TRUST-01`), and confirming the fix on a real Windows desktop (`WIN-01`).

## Toward V1

Work that must be finished or decided before a V1 launch.

### Product and business

| ID | What it means for you |
|---|---|
| **BIZ-01** Customers, model, funding | Find who needs this, test willingness to pay, run a pilot of about 20 testers with structured feedback, and look for grants and programs. If you want to be a tester, say so in a [discussion or issue](https://github.com/Alexander-Ettl/Clanker-Controller/issues). |
| **FREEZE-01** Design and feature freeze | Existing features are ironed out; new ones wait for the pilot. |
| **BRAND-01** Final name and domain | The product may be renamed before V1. IDs stay stable; only what you read changes. |
| **LEGAL-01** Provider terms and EU review | Final check of provider terms, privacy notices (DSGVO, Impressum) and EU compliance. [Legal review](legal-launch-review.md) · [EU notes](compliance-eu.md) |
| **LEGAL-02** Contract review pilot | A source-linked review of contracts and documents on top of the PDF and Office annotations that already exist. |
| **STORE-01** Storefront | Final branded store screenshots after the name is locked. |

### Reliability, verified on real machines

| ID | What it means for you |
|---|---|
| **SCHED-01** Closed-editor soak test | Run the installed Linux timer and the Windows Task Scheduler job overnight through sleep, wake and reopening the editor. |
| **VOICE-01 / LINUX-01** Voice and desktop hardware | Verify the KDE Wayland shortcut portal, the Windows hotkey and clipboard, media pause and local Whisper on real hardware. |
| **PROVIDER-02 / AGENT-01** Live CLI recordings | Record real rate-limit behavior for Claude, Antigravity and Copilot and verify cross-vendor jobs, `/logout` and the duplicate sign-in guard. |
| **LOOP-01..05** Loops into Routines | The legacy Loops already run through the Routine runner; what is left is an overnight run with real quota budgets. |
| **ORCH-01** Multi-discipline orchestration | Keep dogfooding per-lane previews, supervisor steering and video and CAD presets. |
| **A11Y-01** Accessibility | Keyboard, focus and contrast work is done. Left: a screen-reader walkthrough (NVDA, VoiceOver, Orca) and a Stage modal audit. |

### Engineering

| ID | What it means for you |
|---|---|
| **CORE-01** Backend into Rust | Move the remaining host logic (chat store and search, scheduler, projects, billing and quotas, remote gateway) into the `core/` crates and `clankerd`. Faster, easier to verify, and shared by any future host. |
| **UI-01** Frontend rewrite | Rebuild the webview as plain HTML and CSS where VS Code allows, with the remaining script rewritten cleanly. Same look and shortcuts. |
| **ACP-01 / DAEMON-01** ACP and daemon clients | ACP v1 works today. Left: host callbacks for `fs/*` and `terminal/*` and clients for JetBrains and the web. |
| **STAGE-01** Stage parity | Stage, GitHub Stage and the attention rings have shipped. Left: parity with the standalone remote gateway. |
| **GENUI-01** `clanker-ui` blocks | All three phases have shipped; follow-up polish only. |
| **TS-01** Type checking | The strict checks cover 16 modules and keep growing. |
| **HARDEN-01** Contributor harness | An easier local setup and diagnostic bundles for bug reports. |
| **VERIFY-01** Tiered Rust verification | Property tests, fuzzing and a model check of the daemon core have shipped. Deeper proofs stay off the launch path. |

### New in the extension

| ID | What it means for you |
|---|---|
| **SECRET-01** Secret Drop | A masked field that stores a secret in your OS keychain, never in chat, history or logs. The agent only sees a name and runs a command with the value injected. Each use needs your approval. An approved run could still deliberately leak the secret, so this narrows the risk and does not remove it. |
| **ONBOARD-01..03** First run | A shorter setup, an optional walkthrough, and role presets. |

## After V1

Planned, not scheduled. Nothing here ships before the freeze ends.

| ID | What it means for you |
|---|---|
| **LID-01** Lid-closed agents | Keep active runs alive safely with the laptop lid closed. Today the closed-editor timer only runs due prompts while the machine is awake. |
| **SERVER-01** Multiple machines | A run-on switcher, personal server sync and agents across machines. |
| **VCS-01** More forges | Non-Git version control (jj, Perforce, Mercurial), GitLab, Forgejo and Bitbucket, and Linear and Jira. |
| **MAC-01** macOS and remote workspaces | Try dictation, notifications and the tools' sign-ins on a real Mac, and SSH and Dev Container workspaces. The tests run on macOS since 0.8.0-beta.2. |
| **IDE-01** JetBrains / Android Studio | A thin plugin that reuses the shared core and frontend. Not on the V1 path. |
| **HOST-UI-01** Cross-app look | One visual language across VS Code, JetBrains, Blender, Onshape and standalone hosts. |
| **HOST-01** Standalone desktop app | Revived only if funding allows. Left: match the extension's look and features, fix Linux packaging and provision signing certificates. |
| **I18N-01** Languages | English only for now, then German first and others after. |
| **ATT-02** More preview formats | More inline viewers beyond the current image, PDF, Office, audio, video, CAD and table set. |
| **QUOTA-01 / PROVIDER-01** More quota pools and runners | More daily and weekly provider windows and runner parity. |
| **BENCH-01** Benchmark | A reproducible multi-step workflow and auto-parallel orchestration benchmark. |
| **TELEMETRY-01** Optional telemetry | Privacy-first, opt-in, harmless product telemetry and confirmed Antigravity telemetry controls. |
| **COLAB-01** Batch GPU jobs | Asynchronous GPU workloads (renders, evals, fine-tuning) through `colab-mcp`. |
| **ENT-01** Enterprise | Open-core licensing, German sovereign hosting, and admin-locked policies. [Vision](enterprise-vision.md) |
| **DESKTOP-01 / DESKTOP-02** Desktop apps | Handoffs with the Codex and Claude desktop apps and update notifications. |

## Already shipped from the old backlog

Cross-chat message search (`SEARCH-01`), early compaction (`CONTEXT-03`) and per-project Post-Turn Checks (`POSTTURN-01`) are in 0.5.6. Their details are in the [feature list](features.md) and the [release notes](release-notes/v0.5.6.md).

## GitHub issues (decision pending)

There is no decision yet on moving the backlog into GitHub issues. This is the proposal, so the decision is quick.

**Recommendation: yes for items that need outside help, no for the rest.** Keep `TODO.md` as the working list while one person is working through it, and open an issue for each item that benefits from testers or comments.

| Open as an issue | Why |
|---|---|
| `SCHED-01`, `VOICE-01`, `LINUX-01`, `MAC-01` | Needs people with real hardware and other operating systems. |
| `BIZ-01` (pilot) | Testers sign up and give feedback. |
| `ONBOARD-01..03`, `I18N-01`, `A11Y-01` | Users can say what first run, language and accessibility should look like. |
| `SECRET-01`, `LID-01`, `VCS-01`, `IDE-01` | Feature requests worth voting on. |

| Keep in `TODO.md` only | Why |
|---|---|
| `CORE-01`, `UI-01`, `TS-01`, `VERIFY-01`, `HARDEN-01` | Internal engineering with no user-facing request. |
| `BRAND-01`, `LEGAL-01`, `ENT-01` | Business and legal decisions. |

**If yes:** one issue per ID, titled `<ID> · <name>` with the same text as `TODO.md`, labels `roadmap` plus `v1` or `post-v1`, and a milestone per release. `TODO.md` would then link each ID to its issue and stay the index.
