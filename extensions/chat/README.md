# Clanker Controller (`extensions/chat/`)

The main extension (`clanker-controller.ai-chat-panel`). It puts Claude Code, Codex, Antigravity (Gemini), GitHub Copilot, Grok and any ACP v1 agent into one chat inside VS Code and Antigravity IDE, by driving the official CLIs headlessly with your own sign-ins.

This page is for people working on the extension. For what it does, read the [feature list](../../docs/features.md); for what is planned, the [roadmap](../../docs/roadmap.md); for workflow-by-workflow behavior, the [field-guide wiki](../../docs/wiki/README.md). The marketplace page is the [root README](../../README.md).

> **Names.** The product was called "AI Chat Panel" until 2026-09-29. Only what people read changed. The internal IDs keep the old name on purpose (`aiChatPanel.*` commands, views and settings, the `ai-chat-panel` folder), so existing settings and other tools keep working. Do not rename them (see [AGENTS.md](../../AGENTS.md)).

## Where it appears in the editor

| Surface | What it is |
|---|---|
| **Activity Bar icon** (`aiChatPanel.mainView`) | A launcher. It opens the chat in the Secondary Side Bar, or in an editor tab if the sidebar has not opened after a few seconds. |
| **Secondary Side Bar** (`aiChatPanel.chatView`) | The chat: transcript, Dynamic Island composer, queue, and a narrow rail with projects, chats, usage rings, agents and settings. |
| **Detached panels** | Any chat can move into an editor group or its own window (`aiChatPanel.chatWindow`). |
| **Stage** | Center-editor slots for CAD, web previews and GitHub (`lib/stage-manager.js`). |
| **Settings sheet** | Accounts, Models, Auto-Routing, Skills, Knowledge, Appearance, Sidebar, Chats & Sound, Typing, Voice, Usage & Limits, Usage History, Safety & Privacy, Remote, Developer. |

## Run it

From the repository root:

```bash
npm install
node scripts/install-extension.mjs vscode --link    # or: antigravity | all
```

`--link` installs a symlink, so edits apply after **Developer: Reload Window**. Resolve sibling folders from `fs.realpathSync(__dirname)` when you add host code, because the extension runs through that link. On Windows you can also run `extensions/chat/install-into-antigravity.ps1 -Link`.

To press `F5` instead, open this folder in VS Code and choose **Run → Start Debugging**.

At least one provider CLI must be installed and signed in. The first-run Setup guide finds binaries on `PATH`, in common install folders and in the Claude Code and Codex IDE extensions, and offers **Install** and **Sign in** for the rest.

## Layout

| Path | Contents |
|---|---|
| `extension.js` | Extension host: activation, commands, `ChatRun` (one chat's turns), webview wiring |
| `lib/providers/` | One module per CLI (`claude.js`, `codex.js`, `gemini.js` for Antigravity, `copilot.js`, `grok.js`); ACP v1 agents live in `lib/acp-*.js` |
| `lib/stream-engine.js`, `lib/rust-engine.js`, `lib/clankerd-client.js` | Headless CLI streams, and the default-on Rust core path |
| `lib/` (other) | Scheduler and queue, projects and worktrees, quota and billing, routing, post-turn checks, Routines, share and redaction, voice, typing assist, remote gateway |
| `media/main.js`, `media/settings.js`, `media/style.css` | The chat and Settings webviews |
| `media/launcher.js` | The Activity Bar launcher |
| `test/` | Unit tests (`*.test.js`), Playwright UI suites (`*.mjs`), fake CLIs; see [`test/INDEX.md`](test/INDEX.md) |
| `skills/`, `cloud-warmup/`, `bin/` | Bundled skills, the optional Google Cloud warm-up, and staged Rust binaries |

Projects and chat histories live in extension user storage: [`PROJECTS.md`](PROJECTS.md).

## Check your change

```bash
npm run check                                   # lint and format
npm run typecheck                               # strict JS checks on the typed modules
node --test extensions/chat/test/<file>.test.js # one unit test file
node extensions/chat/test/<name>-ui.mjs         # one Playwright UI suite
npm test                                        # everything (about 1,900 tests)
```

Never send test prompts to real CLIs; the fixtures replay recorded streams. Look at a UI change without an editor with `npm run ui:atlas` (the real renderer on fixture data), and read [the UI tester guide](../../docs/ui-tester.md).

**Real-editor smoke test.** `test/vscode-smoke.mjs` installs a packaged VSIX into a throwaway VS Code and requires the chat to load. It runs with Workspace Trust on, the way a fresh install behaves:

```bash
node extensions/chat/test/vscode-smoke.mjs --vsix <ai-chat-panel-x.y.z.vsix> [--vscode-exe <path>]
```

## Packaging

`node scripts/package-marketplace.mjs --publisher <id>` builds the Marketplace and Open VSX packages from a staging copy, using the root `README.md` as the store page. The steps and the release workflow are in [Publishing](../../docs/publishing.md).

## More

- [Design notes](../../docs/design-notes/chat-extension.md): why the chat does not run through `node-pty`, how cross-agent briefings stay lossless, signed-out CLIs holding the queue, voice input, typing assistance and Secure Text Transfer.
- [Adding a provider](../../docs/adding-a-provider.md) · [Agent bridge](../../docs/agent-bridge.md) · [Routing config](../../docs/routing-config.md) · [Settings file](../../docs/settings-file.md)
- [Rust core](../../core/README.md)
