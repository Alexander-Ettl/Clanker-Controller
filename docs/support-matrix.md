# Support matrix

What has been tested on which system, by which test, and which engine it has to run on. **Untested means untested**, not "should work". Last checked 2026-12-27 (v0.7.2).

## Engine by package

The release builds six packages. The editor picks its own platform's package first and the universal one otherwise.

| System | Package | Expected engine |
|---|---|---|
| Linux x64 | `linux-x64` | Rust (`clankerd`) |
| Windows x64 | `win32-x64` | Rust (`clankerd`) |
| Windows ARM64 | `win32-arm64` | Rust (`clankerd`) |
| macOS, Apple silicon | `darwin-arm64` | Rust (`clankerd`) |
| macOS, Intel | `darwin-x64` | Rust (`clankerd`) |
| Linux ARM64 | universal | JavaScript, untested |

`vscode-smoke.mts` fails when a package brings the Rust engine and the chat does not run on it.

## Editors

The test installs the package into a clean editor, opens the chat, checks the engine and reads the logs for errors.

| Test ID | System | Editor | Where | State |
|---|---|---|---|---|
| `editor-smoke (ubuntu-latest, vscode stable)` | Linux x64 | VS Code stable | every pull request that touches the package | passes; the engine check has not run on GitHub yet |
| `editor-smoke (windows-latest, vscode stable)` | Windows Server x64 | VS Code stable | as above | as above |
| `editor-smoke (windows-latest, vscode 1.100.0)` | Windows Server x64 | VS Code 1.100.0 | as above | as above |
| `editor-smoke (ubuntu-latest, vscode 1.90.0)` | Linux x64 | VS Code 1.90.0 | as above | new; passes on Kubuntu, has not run on GitHub yet |
| `editor-smoke (windows-11-arm, vscode stable)` | Windows 11 ARM64 | VS Code stable | as above | new in v0.7.1 |
| `editor-smoke (macos-26, vscode stable)` | macOS 26, Apple silicon | VS Code stable | off since 2026-12-28 | last passed with v0.7.2 |
| `editor-smoke (macos-15-intel, vscode stable)` | macOS 15, Intel | VS Code stable | off since 2026-12-28 | last passed with v0.7.2 |
| `Editor smoke` by hand | Windows 11 ARM64; Windows with Defender on and a path with spaces and umlauts | VS Code stable | started by hand for a release | last passed on 2026-12-10 (v0.5.7) |
| `vscode-smoke.mts` by hand | Kubuntu x64, hidden display | VS Code 1.90.0, 1.100.0, 1.150.0 | 2026-12-25 | pass, Rust engine |
| `vscode-smoke.mts` by hand, v0.6.6 | Windows 11 Pro x64 desktop, over SSH; Debian 13 container on Unraid, hidden display | VS Code 1.151.1 | 2026-12-25 | pass, Rust engine |
| none | any | Antigravity IDE | in daily use, no automatic test | untested by a script |
| none | Linux ARM64; Cursor; VSCodium; Windsurf; SideX | | | **untested** |

`package.json` allows VS Code from 1.90, the oldest version this test can open the chat in. An editor refuses an extension that asks for more than its own VS Code version. As of 2026-12-25 the forks are above that: Antigravity IDE 1.107 (user reports of September and October; the copy on Kubuntu runs an extension that needs 1.106), [SideX](https://github.com/Sidenai/sidex) 1.110 (its source), Cursor 1.105 (user reports), VSCodium 1.143 (its last release). SideX calls its extension host unfinished, so installing there does not mean the chat works. Up to v0.6.5 the extension broke off its start on versions where the terminal API was still a proposal (seen on 1.90.0; the API became final in 1.93).

## Chats on other computers

Checked with `scripts/verify-release-nodes.mts` and by hand with real agents on 2026-12-26, before a release. How it works: [remote and cloud](remote-and-cloud.md).

| What | Linux x64 | Windows 11 x64 | macOS |
|---|---|---|---|
| Computer that chats run on | Debian 13 container on Unraid: Claude, Codex, Gemini | desktop PC: Codex, Gemini; Copilot is found, Claude **untested** | `remote (macos-26)`: a chat over real SSH with a stand-in for Claude; real tools **untested** |
| Editor that sends them there | Kubuntu | **untested**, the same code | **untested** |
| Start again with the computer | systemd user service, **untested** after a restart; containers start it themselves | task at sign-in, **untested** after a restart | launchd at login; `remote (macos-26)` loads it as a login does, **untested** after a restart |
| Page for phones | pass, in Chromium with a phone's screen | pass, the same | **untested** |

| Cloud or service | State |
|---|---|
| Codex Cloud | pass with a real account, start to applied changes |
| Claude's cloud | start and messages pass with a real account; the answer through a branch only with a stand-in |
| Gemini in Antigravity's cloud, Copilot's cloud, Slack, Teams | only with stand-ins |

## Features that depend on the system

"Unit" means that the code for that system is tested with a simulated platform. Nobody has clicked it there.

| Feature | Linux | Windows | macOS | Test |
|---|---|---|---|---|
| Notifications and chimes | used on Kubuntu and Ubuntu | unit | unit | `check (…)` |
| Taskbar badge and progress | used on Kubuntu | unit | none | `check (…)` |
| Keep the computer awake | used on Kubuntu | unit | `check (macos-15-intel)` asks `pmset` | `check (…)` |
| Scheduled prompts with the editor closed | systemd timer | Task Scheduler, unit | none | `check (…)` |
| Global dictation key | only by a desktop shortcut or the portal | yes | none | `check (…)` |
| Copy images and files | used on Kubuntu (Wayland) | unit | images only, never run | `check (…)` |
| End a helper when memory is nearly full | yes | none | none | `check (ubuntu-latest)` |
| 3D and 2D preview | `preview-e2e (ubuntu-latest)` | untested in an editor | untested | `preview-e2e` |
| Strength studies (optional module) | [benchmarks on Kubuntu](verification/README.md) | untested | untested | `npm run verify:fea` |
| Rust engine | `rust`, `vsix-smoke (ubuntu-latest)` | `rust`, `vsix-smoke`, x64 and ARM64 | `remote` on Apple silicon, `rust` and `vsix-smoke` on Intel, `editor-smoke` on both | |

## Keep it true

Change this page together with `ci.yml`, `editor-smoke.yml` or `release.yml`. A row moves to "passes" only with a run that can be opened.
