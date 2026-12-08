# Clanker Controller v1.0 Architecture — GPUI Desktop + `clankerd` Core

**Status:** Decided (2026-12-08, Council-reviewed across Claude Sonnet High & GPT 6.1 Sol High; Gemini 4 Neon High unavailable due to 429 quota).

## 1. Core Architectural Split

Clanker Controller v1.0 runs **one shared Rust runtime** (`core/clankerd`) serving **multiple native and IDE clients**:

```
┌───────────────────────────┐   ┌───────────────────────────────┐   ┌───────────────────────┐
│  apps/desktop (GPUI)      │   │  extensions/chat (VS Code /   │   │  Future Clients       │
│  Standalone native GPU UI │   │  Antigravity IDE Webview)     │   │  (JetBrains, CLI)     │
└─────────────┬─────────────┘   └───────────────┬───────────────┘   └───────────┬───────────┘
              │ UDS (0700) / Named Pipe (ACL)   │                               │
              └─────────────────────────────────┼───────────────────────────────┘
                                                ▼
                          ┌───────────────────────────────────────────┐
                          │  core/clankerd (Rust static daemon)       │
                          │  • Auth token + idle/parent-death watch   │
                          │  • ChatRun state machine & Routine reducer│
                          │  • ACP v1 + 4 official CLI drivers        │
                          │  • Zero C deps (musl / +crt-static)       │
                          └───────────────────────────────────────────┘
```

### Cargo Workspace Boundary (Hard Rule)
- **`core/`** stays a **pure-Rust, zero-C-dependency** workspace (`clanker-protocol`, `clanker-stream`, `clanker-core`, `clankerd`, plus a future pure-`std` `clanker-client` crate). It builds static `x86_64-unknown-linux-musl` and `x86_64-pc-windows-msvc` (`+crt-static`) binaries bundled into the universal VSIX.
- **`apps/desktop/`** is an **independent Cargo workspace** with its own `Cargo.toml`, `Cargo.lock`, and GNU/Linux + Windows/macOS build jobs. It imports `clanker-protocol` (and later `clanker-client`) via path dependency (`../../core/clanker-protocol`) so GPU/windowing/font crates never pollute `core/` or break musl VSIX builds.

## 2. 3D & CAD Rendering Decision: **Hybrid (Option C)**

**Decision:** Keep our proven 14,000+ line WebGPU/WebGL2 CAD + OCCT WASM + Blender Cycles pipeline (`extensions/chat/media/cad-viewer.js`, `cad-parsers.js`, `lib/blender-preview.js`) for v1.0 behind a clean `PreviewSurface` abstraction in `apps/desktop/`, rather than rewriting STEP/IGES/DXF/Gerber in Rust.

| Dimension | Native Rust `wgpu` Rewrite (Option B) | Hybrid `PreviewSurface` (Option C — Chosen) |
| --- | --- | --- |
| **Format parity (STEP, IGES, DXF, Gerber, 3MF, GLB, BLEND)** | Months of work; STEP/IGES requires C++ OCCT bindings (breaks zero-C core) or unproven crates | **100% day-one parity** via existing `cad-viewer.js` + `occt-import-js` + `meshoptimizer` + Cycles |
| **6 render modes, section/explode/measure, 3D markup** | Must rebuild ~9.4k LOC viewer | **Reused intact** |
| **Linux Wayland / GPUI safety** | Upstream GPUI `0.2.2` has no built-in `wgpu` surface element | **No child-webview clipping bugs** (cached raster cards in GPUI + dedicated local browser/top-level inspector window) |
| **v1.1 upgrade path** | N/A | Plug pure-Rust `wgpu` offscreen render-to-texture for STL/OBJ/GLB turntable cards behind the exact same `PreviewSurface` trait |

### `PreviewSurface` Contract (`apps/desktop`)
- `thumbnail(asset_path) -> CachedImage | Pending` — shows instant cached PNG/contact-sheet card in GPUI.
- `open_inspector(asset_path)` — opens the interactive WebGPU/WebGL2 `cad-viewer.js` inspector window with camera/section/explode/measure/markup tools.
- `inspect_metadata(asset_path)` — dimensions, triangle/part counts, watertightness, and up-axis profile.

## 3. Collaborator Sharing Architecture (Jonas & Teams)

All sharing flows through one audited redaction boundary (`extensions/chat/lib/chat-share.js` + `share-redact.js`):
1. **Strict redaction everywhere:** `extraRules` applies consistently across titles, user prompts, assistant replies, tool outputs, diffs, thoughts, and text attachments — never assistant-only.
2. **Zero-account standalone HTML export (`Save HTML…`):** Single self-contained Liquid Glass HTML file (dark/light toggle, zero external JS, inert HTML escaping, embedded `.clanker-share` JSON download) so Jonas or any teammate can open a reviewed chat immediately in any browser.
3. **Zero-knowledge encrypted share links (v1.0 Worker):** Client-side AES-256-GCM encryption + upload of ciphertext to Cloudflare Worker with TTL + revoke token; decryption key stays in the URL `#k=<key>` fragment (never sent to the server).
4. **Live V1 Progress Hub (`/progress/`):** Auto-generated from `TODO.md` and `git log` inside `clanker-dev-dashboard` so Jonas can inspect milestone status, Atlas screens, and the v0.5.2+ wiki in one place.

## 4. Five-Milestone Critical Path to v1.0

| Milestone | Scope | Exit Gate |
| --- | --- | --- |
| **M1 · Foundation & E2E Hardening** | Fix E2E bugs from full Playwright sweep; unify monorepo paths (`lib/paths.js`), add `buildWiki()` CI test, enforce PDF.js in VSIX smoke check, fix `chat-share.js` `extraRules` & add standalone HTML share export, add `/progress/` page to dashboard. | Full `npm test`, `cargo test`, `atlas-wiki`, and Playwright suites green; `ship-check` verified. |
| **M2 · GPUI Desktop Skeleton (`apps/desktop/`)** | Independent GPUI Cargo workspace + `clanker-client` crate talking to `clankerd` IPC, `PreviewSurface` trait, live streaming chat + composer + sidebar + model picker. | Compiles & passes tests on Linux and Windows without touching `core/` musl VSIX builds. |
| **M3 · Shared Authoritative Sessions** | Shared per-user `clankerd` mode (survives UI close), `ChatRun` history/queue/approval ownership over IPC so VS Code and GPUI observe the same live chat cleanly. | Closing/reconnecting either client causes zero duplicate execution or lost approvals. |
| **M4 · Daily Workflow Parity & Encrypted Share Links** | Routine start/stop & status in GPUI, diff cards, cached 3D preview cards + inspector launch, LOOP-01..05 consolidation, AES-GCM `#k=` Worker share links, updated proposal deck. | Real multi-provider workflow + Jonas external share verified end-to-end. |
| **M5 · Launch Readiness (v1.0)** | `BRAND-01`, `LEGAL-01`, `SCHED-01` overnight soak, `VOICE-01`/`LINUX-01` hardware checks, `A11Y-01` keyboard/focus pass, `ONBOARD-01`, `STORE-01`, installers & code signing. | CI green on Ubuntu + Windows; Release workflow verified across all channels. |

**Deferred to v1.1:** Native `wgpu` STL/OBJ/GLB turntable fast path, JetBrains client (`HOST-01`), `SERVER-01` personal cloud, `LID-01`, `VCS-01`, `COLAB-01`, `SEARCH-01`, `TELEMETRY-01`.
