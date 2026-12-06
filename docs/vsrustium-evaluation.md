# VSRustium evaluation (2026-12-05)

Question: does Clanker Controller run in [VSRustium](https://github.com/rokartur/vsrustium) (`rokartur/vscrs` redirects there), and is it a base for the standalone app?

Tested: release `v1.148.0.2-insider`, `linux-x64`, on Kubuntu (Wayland session, XWayland available, WebKitGTK 4.1). Clanker 0.3.0 from the GitHub Release VSIX and from the working tree via `--extensionDevelopmentPath`. Isolated session and `CLANKER_HOME`. No prompt was sent to any CLI.

## What the project is

- VS Code 1.148.0 rebuilt as a native Rust app on GPUI. Extensions run unchanged in VS Code's own extension host, on Bun. Apache-2.0, derived from VS Code (MIT notice kept in `NOTICE.txt`). Not affiliated with Microsoft.
- Created 2026-11-25, 1.2k stars. Releases are marked pre-release `-insider`. macOS and Linux only; Windows is paused. Linux is a preview: webviews in X11 sessions only, no self-update.
- The 174,450 commits are mostly Microsoft's VS Code history. The port itself is about 2,600 commits by one author plus bots, written by AI agents in 12 days (README: 130,005 model calls, about $9.5k). That is a risk as well as a head start: fast, but young and unproven.
- Left out on purpose: AI features, Microsoft services, telemetry, remote and tunnels.

## Result for Clanker

| Check | Result |
|---|---|
| Install the release VSIX with `--install-extension` | Works |
| Activation (`*`), `engines.vscode ^1.85.0`, no API proposals | Works; no errors in the host or Clanker log |
| All 44 `aiChatPanel.*` commands registered | Works |
| `aiChatPanel.newChatWindow` creates the editor webview panel | The host reports a `WebviewEditorTabInput` |
| A minimal control webview runs its script and posts a message to the host | Works on X11 (WebKitGTK) |
| Clanker's own chat UI renders and is usable | **Not verified** |
| Webviews on a Wayland session | **Do not appear.** The tab exists in the host but not in the window (README: X11 only) |

Why "not verified": with the app forced onto X11 (`env -u WAYLAND_DISPLAY GDK_BACKEND=x11`), spectacle and `x11grab` both return a blank white or black window, so the pixels could not be read, and Clanker's `webviewReady` flag is not observable from outside. The next step is a capture that works on that surface, or a probe inside Clanker's page.

Clanker uses only stable APIs (webview panels and views, terminals, tab groups, URI handler, quick pick, configuration), and `env.appName` only for display and logs. Nothing found that blocks it.

## Differences to fix or know

- `--extensions-dir`, `--user-data-dir` and `--shared-data-dir` were ignored by the GUI launch (data went to `~/.vsrustium`); only the CLI install honored `--extensions-dir`.
- Only the first `--extensionDevelopmentPath` was honored, and it was dropped entirely unless other `=` flags came first.
- Activity-bar icons did not draw (a blank tile instead of Explorer or Clanker), so the Clanker side-bar container could not be reached by icon. `workbench.view.extension.aiChatPanel` ran without effect.
- A folder opens in Restricted Mode. Clanker declares no `capabilities.untrustedWorkspaces`, so an installed copy stays disabled until the folder is trusted. VS Code behaves the same way; development extensions skip the check.
- Extension IDs follow the publisher (`clanker-controller.ai-chat-panel` installed, `local.ai-chat-panel` from a dev path); Clanker's storage lives next to `globalStorage`, so it needs `AI_CHAT_PANEL_SESSION_DIR` for an isolated run.

## For the standalone app

Reusable: the Rust workbench and GPUI shell, the Bun extension-host seam (`native/crates/exthost`), the VSIX and Open VSX install path, and the ledger and pixel-check approach of [port/](https://github.com/rokartur/vsrustium/tree/main/port).

Not a free lunch:
- Pre-release, one author, AI-written. Read the code before adopting it, and pin a commit.
- Webviews are native child views over GPUI (WKWebView on macOS, WebKitGTK on Linux). That is the layer Clanker's whole UI depends on and the weakest part on Linux today.
- Windows is paused; Clanker is tested on Windows.

Disclosure when we borrow: Apache-2.0 requires keeping the license and `NOTICE`, marking changed files, and keeping VS Code's MIT notice. Add the entry to the [legal launch review](legal-launch-review.md) before any code is copied, and keep a `THIRD_PARTY` list in the standalone repository.

## Next steps

1. Get a readable capture of Clanker's chat in VSRustium on X11 (or on macOS, where webviews are the main path) and open a settings page and a chat.
2. Report the flag handling and the missing activity-bar icons upstream with these steps.
3. Decide whether to track VSRustium as a supported host in CI (a smoke job that installs the VSIX and runs the probe).
