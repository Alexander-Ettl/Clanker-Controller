# Clanker Controller — Backlog (v1 Roadmap)

Single source of truth for open work after **v0.5.3**. Shipped v0.1–v0.5.3 items live in Git history and the field-guide wiki ([docs/wiki/README.md](docs/wiki/README.md)).

## Priority — Ready for V1

- **BRAND-01 · Rebrand away from "Clanker Controller"** — Choose final product name and domain before v1 launch while keeping extension IDs, command IDs, and settings IDs stable.
- **LEGAL-01 · Provider terms & German/EU V1 launch review** — Complete final provider ToS, DSGVO/Impressum, and EU compliance sign-off ([docs/legal-launch-review.md](docs/legal-launch-review.md), [docs/compliance-eu.md](docs/compliance-eu.md)).
- **LEGAL-02 · Source-linked contract review pilot** — Pilot source-linked document/contract review workflow on top of PDF/Office review annotations.
- **SCHED-01 · Live closed-editor runner soak test** — Exercise installed Linux systemd user timer and Windows Task Scheduler overnight through sleep, wake, and editor reopen.
- **VOICE-01 & LINUX-01 · Live desktop/voice hardware verification** — Verify KDE Wayland `GlobalShortcuts` portal focus, Windows native hotkey/clipboard, media pause/resume, and local Whisper on real hardware.
- **PROVIDER-02 & AGENT-01 · Remaining live CLI recordings & cross-vendor checks** — Capture anonymized `rate-limit` recordings for Claude, Antigravity, and Copilot as encountered; verify live terminal `/logout`, duplicate sign-in guard, and cross-vendor jobs.
- **LOOP-01..05 · Consolidate legacy Loops into Routines** — Core consolidation shipped via `extensions/chat/lib/loop-routine-bridge.js` + `RoutineRunner` live quota-budget gate + round-trip `.routine.md` export; remaining: verify an overnight live run with quota budgets.
- **ORCH-01 · Multi-discipline orchestration polish** — Continue live dogfooding of per-lane previews, AI supervisor steering/handoffs, and video/CAD workflow presets.
- **STAGE-01 · Center-stage Canvas, Multi-Slot `StageManager` & Native GitHub Stage** — Unlock VS Code's empty center editor canvas while preserving the narrow portrait rail (iPhone-ready): multi-slot `StageManager` (CAD Stage reusing `cad-viewer.js`, multi-port live previews, native GitHub PR/Issue/Release Stage with select-to-quote), guarded `clanker-ctl stage` verbs, attention-state rings / jump-to-waiting-agent, and V1 `clankerd` mobile continuity ([docs/stage-and-multiplexing.md](docs/stage-and-multiplexing.md)).
- **HOST-01 · Standalone GPUI Desktop App (`apps/desktop/`)** — Architecture ([docs/architecture-v1-gpui.md](docs/architecture-v1-gpui.md)), shared per-user `clankerd --shared` sessions + multi-client attach/replay (`core/clankerd`, `core/clanker-client`, `extensions/chat/lib/clankerd-client.js`), and `apps/desktop/` GPUI streaming composer, approvals, diff cards, 3D `PreviewSurface` cards, and routine strip are shipped; remaining: real-GPU visual polish, installers & code signing (M5).
- **SHARE-02 · Zero-account Collaborator Sharing (Jonas & Teams)** — Redaction fix (`extraRules` across all fields), standalone Liquid Glass HTML export (`Save HTML…`), `/progress/` tracker on `clanker-dev-dashboard`, and live AES-256-GCM `#k=` encrypted share Worker (`apps/share-worker/`, deployed on Cloudflare Workers + KV) are shipped; remaining: wire 1-click "Copy encrypted link" button directly into the Share modal UI.
- **DESKTOP-01 & DESKTOP-02 · Desktop apps vs CLIs & updates** — Track Codex/Claude desktop app handoffs and optional desktop update notifications.
- **STORE-01 · Storefront polish** — Refresh VS Code Marketplace and Open VSX screenshots, icon, and listing copy for v1.

## V1 Feature Targets & Deferred

- **LID-01 · Lid-closed headless agent mode** — Closing the editor and closing the laptop lid are separate operations today (Linux `systemd-inhibit` blanks/locks the display while awake; the optional closed-editor timer runs due scheduled tasks while awake). A full lid-closed agent mode that keeps active runs alive safely without thermal/sleep hazards is planned for a later release.
- **SERVER-01 · Multi-machine Environments & personal cloud** — Run-on switcher, personal server sync, lid-closed continuity, and cross-machine agent orchestration.
- **VCS-01 · Multi-VCS, forges & issue trackers** — Support non-Git VCS (jj/Perforce/Mercurial), GitLab/Forgejo/Bitbucket, and Linear/Jira trackers beyond Git + GitHub.
- **A11Y-01 · Full accessibility compliance** — Complete WCAG AA keyboard, screen-reader, focus-trap, and high-contrast audit for v1.
- **ONBOARD-01..03 · First-run setup & role presets** — Streamlined first-install onboarding, optional walkthrough, and profession/role-based presets.
- **HOST-UI-01 · Cross-app visual language** — Define native integration look & feel across VS Code, JetBrains, Blender, Onshape, and standalone hosts.
- **ACP-01 & DAEMON-01 · Shared ACP v1 & daemon client ecosystem** — Expand `clankerd` + ACP v1 beyond VS Code to JetBrains and CLI/web clients.
- **BENCH-01 · v1 head-to-head workflow benchmark** — Reproducible multi-step workflow and auto-parallel orchestration benchmark suite.
- **SEARCH-01 · Full conversation message search** — Indexed cross-chat message search in Manage Chats (benchmark before adding dependencies).
- **MAC-01 · macOS & remote workspaces** — Verify `caffeinate`, macOS dictation hotkeys, keychain sign-out, and SSH/DevContainer remote workspaces.
- **TELEMETRY-01 · Opt-out harmless product telemetry & Agy telemetry controls** — Define privacy-first optional telemetry and confirm Antigravity telemetry flags.
- **TS-01 · Incremental TypeScript / JSDoc strictness** — Expand `npm run typecheck` coverage across core extension modules.
- **CONTEXT-03 · Optional early compaction** — Let users trigger proactive context compaction before hitting provider limits.
- **ATT-02 · Additional preview formats** — Expand inline viewers beyond current image/PDF/Office/audio/video/CAD/table set.
- **QUOTA-01 & PROVIDER-01 · Additional quota pools & provider runners** — Support additional daily/weekly provider usage windows and runner parity.
- **HARDEN-01 · Contributor harness & diagnostics** — Streamline local contributor setup and diagnostic bundles.
- **COLAB-01 · Remote GPU/TPU compute integration** — Explore Colab Pro / remote GPU offload for Blender rendering and local model hosting.
- **ENT-01 · Enterprise licensing, German sovereign hosting & governance** — Define open-core/enterprise licensing, Hetzner-hosted German/EU open-weights model tier (Qwen/DeepSeek), admin-locked security policies (provider/egress allowlists, permission ceilings, four-eyes approvals, audit logs), and safe org extension surface ([docs/enterprise-vision.md](docs/enterprise-vision.md)).
- **I18N-01 · Localization & German-first multi-language support** — Stay English-only for now, then add clean i18n for V1+ (VS Code `package.nls*.json` + `vscode.l10n`, webview string catalogs, and Rust/GPUI locale tables in `apps/desktop/`) starting with **German (`de`)** tailored for non-technical clients and enterprise buyers before expanding to additional languages.
- **VERIFY-01 · Tiered Rust verification (`proptest` → fuzz/Stateright → Kani → conditional `ENT-01` Lean 4)** — Council-agreed formal verification ladder (keep off V1 launch critical path):
  - **Phase 0 (Pre-V1, <30–60s PR CI):** Fix council-spotted edge cases (`framing.rs` `NdjsonReader` double-`\r` strip & `max_line_bytes + 1` overflow, `chat_run.rs` attachment-only `SaveEdit` head-of-line deadlock, `routine_reducer.rs` `RetryStep`/`SkipStep` bypassing `AwaitingGateTrust` & `started_at`, `auth.rs` `subtle::ConstantTimeEq`, `google-spend-cap.js` `nanos == 1e9` rounding) and add Rust `proptest` (MSRV-compatible with Rust 1.82) for `framing.rs`, `chat_run.rs`, `routine_reducer.rs` + `clock.rs`, and `auth.rs`.
  - **Phase 1 (V1 Stabilization, nightly Linux ≤10m):** Add JS↔Rust random-trace differential tests + invariants for `routine_reducer` (with attempt/epoch IDs on lane events), `bolero`/`cargo-fuzz` targets (`framing`, `auth`, `clock`, `Envelope`), and an extracted pure `HubCore` tested with `stateright` (zero-gap attach/replay/broadcast, at-most-once approval forward, safe idle shutdown).
  - **Phase 2 (Post-V1 Freeze, path-filtered Linux Kani ≤5–10m):** Pilot `#[kani::proof]` on a tiny extracted byte-only `NdjsonByteFramer` (~60 LOC: panic-freedom, `buf.len() <= max + 1`, chunk-split equivalence) and on future kernel-first integer-only `ENT-01` spend-cap & policy kernels (no `String`/`BTreeMap`/`serde`).
  - **Phase 3 (Post-V1 `ENT-01` Optional, 2-day–2-week timebox, path-filtered ≤5m):** Only if `ENT-01` enterprise governance / authoritative Rust billing ledger ships: write one **Cedar-style standalone Lean 4 executable spec** (~200–350 LOC, proving unbounded policy-ceiling, fail-closed egress, four-eyes approval, and `committed + reserved <= cap` invariants) exporting checked-in JSON golden vectors verified by plain `cargo test` (zero Lean toolchain in default CI).
  - **Guardrails:** Never use Aeneas/Charon, Verus, or Creusot on production `core/` modules; never write formal proofs for Rust modules whose JS twin is still authoritative; keep solver/fuzz jobs off default PR CI; fix or delete any red proof within 2 weeks; state exact verified kernel + assumptions in any enterprise claim.

## Maintaining This File

- Keep this backlog concise and scannable; move shipped items out rather than accumulating historical changelogs (Git tags and [docs/wiki/](docs/wiki/README.md) hold shipped history).
- Keep task IDs stable across edits so external docs and issues remain traceable.
