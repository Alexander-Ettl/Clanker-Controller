# Stage Canvas, Multiplexing & Portrait-First Continuity

Roadmap synthesized from a 3-vendor architecture council (**Claude Opus High**, **GPT 6.2 Sol High**, **Gemini 4 Neon High**) and grounded in Clanker Controller's codebase (`extensions/chat/`, `core/clankerd/`, `apps/desktop/`).

## Design Invariant: Portrait Rail = Complete Product, Center Canvas = Optional Stage

Clanker Controller's narrow portrait sidebar (~420–480 px) is **the primary product**, not a stripped-down panel. That portrait aspect ratio maps directly onto a future **V1 iPhone / mobile companion**:

- **Every essential action lives in the portrait rail** — chat, Dynamic Island composer, approvals, queue, worktrees, and compact artifact cards.
- **The Stage is an optional desktop projection surface** occupying VS Code's large center editor area (`ViewColumn.One` / `Two` / `Three`) while leaving the right rail untouched.
- **Same artifact, adaptive surface:** A CAD model, live preview, diff, or GitHub PR has one canonical identity. On phone it opens as a full-screen sheet; on desktop it projects onto the Stage.

## Competitive Multiplexer Baseline

| Peer | Key Primitives Borrowed / Differentiated |
|---|---|
| **Rex** (Superlogical, `libghostty`) | Persistent daemon, stable pane/tab IDs, Lua/CLI pane control, iOS companion |
| **Herdr** (Rust) | Attention inbox ("Needs you / Done / Working / Idle"), agent socket API, mobile observation without resizing desktop panes |
| **Orca** (`orca.dev`) | Per-worktree restored layouts, embedded Chromium Design Mode (element + styles + crop → chat), mobile companion |
| **T3 Code** (`pingdotgg/t3code`) | Secondary canvas for diffs/PRs/browser, highlight-to-quote composer citation chips, host Chromium streaming to mobile |
| **cmux** (macOS, `libghostty`) | Notification rings + global unread jump (`Cmd+Shift+U`), scriptable browser, CLI/socket API |
| **Paradev** (formerly Superset) & **Conductor** | Isolated task worktrees, diff comments routed back to agent, mobile approval loop |

**Uncontested differentiator:** None of these multiplexers ship a presentation-grade interactive **3D CAD / 2D drawing / PCB Stage** coupled directly to live agent rebuilds and 3D point-to-chat quoting.

## Four Pillars

### 1. Multi-Slot `StageManager` & Big-Screen CAD Stage
- Upgrade `extensions/chat/lib/live-preview.js` from a singleton panel (`let panel = null`) to a keyed multi-slot **Stage Manager** (`extensions/chat/lib/stage-manager.js`, bounded to 4 slots by default) managing:
  - `cad:<key>` — **Big-Screen CAD / 2D Stage** (`aiChatPanel.cadStage`) mounting `media/cad-viewer.js` + `cad-parsers.js` + OCCT WASM directly in `ViewColumn.One`, preserving camera across live rebuilds, with 3D markup / snapshot / selection routed back to the originating chat.
  - `web:<port>` — Loopback web / Remotion / dev-server previews (reuses existing `live-preview.js` without closing sibling ports).
  - `gh:<ref>` — Native **GitHub Stage** (`aiChatPanel.githubStage`).
  - `diff:<key>` — Native `vscode.diff` review tabs.
- Always default to `preserveFocus: true` so the user's cursor stays in the portrait rail composer.

### 2. Guarded Agent-Controlled Multiplexing (`clanker-ctl stage`)
- Expose scoped Stage verbs in `extensions/chat/lib/clanker-ctl.js` and `extensions/chat/lib/ctl-socket.js`:
  - `clanker-ctl stage list`
  - `clanker-ctl stage open <cad|web|github|diff|file> <target> [--slot <id>] [--title "..."]`
  - `clanker-ctl stage close <slotId>`
- **Guardrails:**
  - `preserveFocus: true` always.
  - Ownership boundary: `stage close` and slot reuse may **only** touch panels created by `StageManager`, never user-owned code editors.
  - Worker isolation: parallel worker lanes (`WORKER_FORBIDDEN_OPS`) cannot close or rearrange layouts; only open/publish within their lane or defer to the main/supervisor agent.
  - Editor grid presets (`vscode.setEditorLayout`) remain user-triggered first (opt-in for agents later) to avoid clobbering user tabs.

### 3. Native GitHub Stage with Select-to-Quote
- Raw `<iframe>` embedding of `github.com` is blocked by `X-Frame-Options: DENY` and CSP `frame-ancestors`, and header-stripping proxies break auth/CSRF.
- VS Code's Integrated Browser renders `github.com` in Chromium, but exposes no stable third-party API to send DOM selections into Clanker.
- **Solution:** A Clanker-owned **GitHub Stage** webview backed by `gh` + `extensions/chat/lib/github-refs.js` (PRs, issues, review comments, checks, releases). Because Clanker owns the DOM, selecting *any* text reveals a **"Quote in Clanker"** pill that injects a structured reply-quote chip directly into the active chat composer — plus a 1-click **"Open in Browser"** fallback.

### 4. Portrait-First Mobile Continuity (V1 `clankerd` + `apps/desktop` + iPhone)
- `core/clankerd/src/hub.rs` already implements multi-client `SessionHub`, 512-event replay, and idempotent `ApprovalDisposition::AlreadySettled`, currently bound to local IPC only (`core/clankerd/src/transport/mod.rs`).
- Next for V1: durable history/queue authority, an opt-in authenticated remote gateway (LAN / Tailscale + QR pairing), protocol-level `Artifact` / `StageItem` + `Quote` types, and host-side CAD/preview streaming to the portrait iPhone client.

## Deliberate Anti-Patterns (Skip)
- Raw `github.com` iframes or header-stripping local proxies.
- Cloning a raw PTY terminal multiplexer grid inside VS Code.
- Wide-only Kanban/grid dashboards that break portrait/phone continuity.
- Unguarded agent `vscode.setEditorLayout` calls or closing user tabs.
- Embedding `wry` or `CEF` inside GPUI (`apps/desktop/`).
