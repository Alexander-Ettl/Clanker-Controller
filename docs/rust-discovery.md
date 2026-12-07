# RUST-01 · Rust Rewrite Discovery & Slice 1 Contract

**Status:** Discovery gate complete (2026-12-07).  
**Locked Slice 1:** `ChatRun` turn-lifecycle state machine + `StreamEngine` CLI stream parser behind a typed stdio NDJSON command/event protocol, keeping the existing v0.3 webview, IDE integrations, and JSON storage intact.  
**Release target recommendation:** Develop and shadow-test Slice 1 during **v0.3.x** behind an opt-in setting (`aiChatPanel.experimentalRustCore`, default `false`) with the Node `ChatRun` as an instant fallback; promote to default in **v0.4** alongside `SERVER-01` (`clankerd`).

---

## 1. Current Architecture Map

Measured against `main` (`v0.3.3` + reconciled working tree, 2026-12-07):

| Subsystem | Location | Lines | Role | Slice 1? |
|---|---|---:|---|---|
| Extension host entry & orchestrator | `ai-chat-panel/extension.js` | 10,312 | `SchedulerWatchdog`, `TunnelManager`, **`ChatRun`**, `ChatWindowHost`, `ChatWindowManager`, `LauncherViewProvider`, `activate()` | **`ChatRun` only** (L1050–L2668) |
| Host libraries | `ai-chat-panel/lib/*.js` | 39,252 | `stream-engine.js` (2,726), `chat-store.js` (945), `scheduler-queue.js` (556), `routing.js` (559), `cli-accounts.js` (574), `oom-guard.js` (589), `loop-engine.js` (580), `telegram-*` (1,590), `clanker-preview.js` (1,151), `skills-catalog.js` (616), `chat-recovery.js` (348), etc. | **`stream-engine.js` parser & process runner** |
| Provider adapter specs | `ai-chat-panel/lib/providers/*.js` | 966 | `claude.js` (91), `codex.js` (66), `copilot.js` (236), `gemini.js` (88), `grok.js` (381), `index.js` (87), `shared.js` (17) | **Provider parsing contracts** (Claude, Codex, Gemini, Copilot) |
| Webview UI & styling | `ai-chat-panel/media/*.{js,css}` | 69,865 | Compact Liquid Glass chat webview, composer, queue strip, Settings, Atlas | **No** (stays JS/CSS) |
| Voice router & batch CLI | `voice-router/` | 1,734 | Groq/Ollama routing, dictation cleanup, batch synthesizer | **No** |
| Usage statusbar extension | `antigravity-usage-statusbar/extension.js` | 478 | Independent VS Code statusbar item | **No** |

### `ai-chat-panel/extension.js` Class Boundaries

| Class / Section | Lines | Responsibility |
|---|---:|---|
| Helpers, prompt/handoff builders, `planTurn()` | 1–1049 | Routing plan construction, briefing assembly, model lookup, slash command resolution |
| `SchedulerWatchdog` | 315–575 | Polls `scheduler-queue.json`, dispatches due scheduled/quota-reset/loop prompts |
| `TunnelManager` | 576–617 | Dev/remote tunnel lifecycle |
| **`ChatRun`** | **1050–2668** | **Single-chat turn lifecycle, queue, retries, quota reset scheduling, auth holds, compaction, crash recovery, live stream state** |
| `ChatWindowHost` | 2679–6349 | One `vscode.WebviewPanel` (sidebar or pop-out); renders a `ChatRun`, handles UI commands, replay, worktree/git/preview actions |
| `ChatWindowManager` | 6350–7398 | Owns `runs` map (`chatId -> ChatRun`), LRU idle chat cache, project-root enforcement, session pruning |
| `LauncherViewProvider` | 7399–8596 | Activity bar launcher/sidebar host |
| `activate()` / `deactivate()` | 8696–10312 | VS Code commands, settings wiring, sidecars, background services |

### `ChatRun` Dependency Surface & VS Code Coupling

`ChatRun` (`1,619` lines) is already cleanly separated from the webview DOM. All UI updates flow through `this.post(message)` to attached `ChatWindowHost` instances, and all external services enter via `this.deps`:

- **Workspace & storage (`deps`):** `workspaceDir`, `projects`, `schedulerQueue`, `chatStore`, `sessionDir`, `attachmentsDir`.
- **Providers, routing & guards (`deps`):** `cliAccounts`, `routing`, `authGate`, `checkOnline`, `waitForMemory`, `waitForCliUpdate`, `slashCommands`, `knowledge`, `getPermissionMode`, `getModels`, `getCostMeter`, `ensureModels`.
- **Host sidecars & notifications (`deps`):** `notifyHistory`, `chatWindowManager`, `onQueueResumed`, `livePreview`, `codexChatSync`, `onTelegramEvent`, `notifySchedulerQueue`, `notify`, `keepAwake`.
- **Direct `vscode` API couplings inside `ChatRun` (only two):**
  1. `vscode.workspace.getConfiguration('aiChatPanel')` reads six keys: `promptReactions`, `verifyCommand`, `architectModel`, `editorModel`, `continueAfterCrash`, `autoContinueOnLimit` (plus `droidSounds`).
  2. One modal confirmation: `vscode.window.showWarningMessage(...)` at `ai-chat-panel/extension.js#L2057` for untrusted repo MCP/hook files before launching a CLI.

Because `ChatRun` has virtually zero UI or editor coupling, it is the cleanest extraction seam in the repository.

---

## 2. Migration Boundary & Transport Comparison

### Candidate Slice 1 Boundaries

| Option | Scope | Pros | Cons / Risks | Verdict |
|---|---|---|---|---|
| **A. `StreamEngine` parser only** | Rust parses CLI stdout JSONL into normalized events; Node keeps `ChatRun` | Smallest initial crate; immediately verified by `provider-fixtures.test.js` | Leaves queue/retry/handoff/recovery complexity in JS; does not validate the host-to-core command protocol needed for `SERVER-01` | Too narrow on its own — include inside Option B |
| **B. `ChatRun` + `StreamEngine` behind typed NDJSON stdio** | Rust owns CLI process execution, stream parsing, and the `ChatRun` turn/queue/handoff/recovery state machine; Node host keeps VS Code APIs, webview, `ChatStore` JSON files, `SchedulerQueue`, routing & auth UI | Directly exercises the exact process/protocol shape `SERVER-01` (`clankerd`) will later expose; immediately testable against both real 4-provider CLI fixtures and fake-provider `ChatRun` parity oracle; zero storage or UI risk; instant Node fallback | Requires a thin host-capability callback channel during Slice 1 while storage/routing/auth remain in Node | **Recommended (Locked Slice 1)** |
| **C. Full `clankerd` daemon + SQLite/storage migration** | Rewrite `ChatRun`, `ChatStore`, `SchedulerQueue`, `ProjectRegistry`, HTTP/WS API in one pass | Avoids temporary host callbacks | High blast radius on user chat history & recovery seals; blocks daily shipping; cannot cleanly fall back to v0.3 Node storage | **Deferred to `SERVER-01` (v0.4)** |
| **D. Webview / desktop UI rewrite** | Replace VS Code webview or build native UI | Potential long-term RAM reduction | 69.8k lines of tuned Liquid Glass & Atlas UI; no parity oracle; orthogonal to backend reliability | **Out of scope** |

### IPC Transport: Child-Process Stdio NDJSON vs. N-API Native Addon

| Criterion | Child-process stdio NDJSON (Recommended) | N-API (`napi-rs`) native addon |
|---|---|---|
| **VS Code / Electron ABI stability** | Immune to Electron/Node ABI upgrades across VS Code & Antigravity releases | Must track Electron Node ABI and distribute per-ABI `.node` binaries |
| **Crash isolation** | Rust panic exits child cleanly; Node host catches exit, runs `recoverInterruptedChat`, or falls back to Node `ChatRun` | Segfault/abort takes down the entire VS Code extension host |
| **Path to `SERVER-01` (`clankerd`)** | Same typed JSON frames move directly onto Unix socket / named pipe / WebSocket | In-process FFI does not map to a multi-client daemon |
| **Latency overhead** | ~0.1–0.3 ms per NDJSON frame (negligible vs. CLI streaming & 16 ms webview frames) | Microseconds (only matters for tight loops, not turn events) |

**Decision:** Use **stdio NDJSON** (one long-lived `clanker-core` child process managed by `ChatWindowManager`, multiplexed by `chatId`, with JSON Schema fixtures shared by Node and Rust).

---

## 3. Locked Slice 1 Contract

Slice 1 places `ChatRun` + `StreamEngine` behind a strict three-channel NDJSON envelope (`{ id?, chatId, kind, type, ... }`):

### 3.1 Host → Core Commands (`kind: "cmd"`)

| Command | Payload (key fields) | Semantics |
|---|---|---|
| `open_chat` | `chatId`, `chat` (snapshot), `projectRoot`, `permissionMode`, `config` | Restores `ChatRun` state, runs `recoverInterruptedChat` + `restartRecovery` queue insertion if applicable, wipes `sessions` if `chat.projectRoot !== projectRoot` |
| `start_turn` | `chatId`, `text`, `modelId`, `attachments`, `planMode`, `verify`, `pipeline`, `steer`, `clientTurnId`, `scheduled` | Plans and starts a turn (or enqueues if busy and `steer === false`) |
| `enqueue` | `chatId`, `turn` (`id`, `text`, `modelId`, `attachments`, `queued`, `priority`, `restartRecovery`) | Appends turn (or unshifts bare `"continue"`), persists `turnQueue`, triggers drain |
| `edit_queued` | `chatId`, `turn` (`id`, `text`, `modelId`, `attachments`, `planMode`), `editing` | Updates queued turn in place; removes if saved empty (`!editing && !text.trim() && !attachments.length`) |
| `reorder_queue` | `chatId`, `ids` / `order` (`"turn:<id>"` / `"scheduled:<id>"`) | Reorders queued turns or combined queue strip order |
| `remove_queued` | `chatId`, `id` | Removes queued turn and emits updated `turn_queue` |
| `restore_queued` | `chatId`, `turn`, `index`, `order` | Undo delete at original slot |
| `pause_queue` | `chatId`, `paused` | Pauses or resumes queue draining; resuming clears `usageWait` and drains immediately |
| `stop` | `chatId` | Emergency stop: increments `startVersion`, pauses waiting queue, clears `afterCompact`, interrupts active CLI |
| `respond_action` | `chatId`, `actionId`, `decision`, `answer` | Answers pending approval/question card |
| `auth_resolved` | `chatId`, `agent` | Clears `authHold` for `agent` and drains held queue |
| `usage_changed` | `chatId`, `quotas` | Clears `usageWait` when a waiting model has quota again and drains |
| `close_chat` | `chatId` | Releases idle run (rejects or detaches cleanly without killing running CLI unless `dispose: true`) |

### 3.2 Core → Host Events (`kind: "event"`)

`routing`, `start_waiting`, `user_message`, `delta`, `thought`, `tool_start`, `tool_progress`, `tool_end`, `approval_required`, `approval_cancelled`, `question_required`, `session`, `usage`, `rate_limits`, `context_reset`, `notice`, `upstream_error`, `auth_hold`, `turn_queue`, `turn_complete`, `chat_snapshot` (checkpoint/final save payload).

All stream events match the normalized contract already verified by `ai-chat-panel/test/provider-fixtures.test.js` across Claude, Codex, Gemini (`agy`), and Copilot.

### 3.3 Core → Host Capability Requests (`kind: "req"` / `"res"`)

Because storage, VS Code dialogs, routing models, and `SchedulerQueue` remain in Node during Slice 1, the core calls back to the host for six narrow capabilities:

1. `save_chat` / `checkpoint_chat` — persist chat snapshot via existing `ChatStore` (preserving `.bak` + HMAC recovery seals untouched).
2. `schedule_tasks` / `list_scheduled` — read/enqueue/reorder quota-reset tasks in existing `SchedulerQueue`.
3. `check_auth` / `report_auth_failure` — query `AuthGate` / `cliAccounts` and open sign-in incidents.
4. `route_turn` — invoke existing `routing.router` / `chooseAutoModel` when `modelId === 'auto'`.
5. `check_guards` — `confirm_repo_trust` (modal prompt), `wait_cli_update`, `wait_memory`, `check_online`.
6. `read_quotas` / `record_limit` — query quota bridge and mark exhausted pools.

When `SERVER-01` lands in v0.4, capabilities 1–4 move into `clankerd` without changing the Host ↔ Core command/event contract.

### 3.4 Subtle Behavioral Invariants Locked by the Oracle

Verified directly against `ChatRun` (`ai-chat-panel/extension.js`) and `ChatStore` (`ai-chat-panel/lib/chat-store.js`) while building the parity oracle:

1. **Project-root pinning & session invalidation (`extension.js#L1122`, `#L6423`):** Every chat keeps its explicit `projectRoot` across queued turns even when another workspace opens; if the project's registered folder actually moves (`chat.projectRoot !== scoped.workspaceDir`), saved native CLI `sessions` are intentionally wiped before spawning so a CLI never resumes in the wrong directory.
2. **Interrupted tools vs. thoughts (`extension.js#L2450`, `lib/chat-store.js#L64`):**
   - On `Stop`: an open tool stays `done: false` (it did not complete normally) with its elapsed `durationMs` frozen, while `reply.interrupted = true` and `reply.inProgress` is deleted.
   - On crash recovery (`recoverInterruptedChat`): an open `thought` becomes `done: true, interrupted: true`, whereas an open `tool` stays `done: false, interrupted: true`, and `reply.interruptionReason = 'host_shutdown'`.
3. **Quota-limit detection (`media/limit-notice.js#L8`):** `isLimitNotice` checks only the **last non-empty line** (≤ 400 chars) so a long partial reply ending in a CLI limit line still triggers auto-Continue scheduling behind the reset time, preserving queued follow-ups in order and honoring `autoContinueOnLimit: false`.
4. **Cross-provider handoff (`extension.js#L1017`):** Switching from provider A → B sends a briefing of prior turns with `resume: null`; returning B → A passes A's saved `session.id` in `resume`, briefs only missed turns (`from = session.seen`), and always attaches a `freshPrompt` fallback containing the full history in case native resume fails.
5. **Cancellation & auth-hold safety (`extension.js#L1413`, `#L1945`):** `Stop` is an emergency brake that always pauses a non-empty queue (`queuePaused = true`); a signed-out CLI holds queued prompts without dropping them and drains automatically on `authResolved(agent)`.
6. **Provider failure-boundary rules (`providers/copilot.js#L125`, `stream-engine.js#L783`):** A failed Copilot run that still prints a `result` line with a non-zero `exitCode` leaves the turn open to the exit handler so stderr auth/CLI errors are reported instead of a blank reply; an Antigravity `result` with `status: "ERROR"` reports the failure and pauses queued follow-ups even when it carries partial reply text (quota errors still enter the reset flow).
7. **Gemini API key billing & live cap guard (`gemini-api-keys.js#L197`, `stream-engine.js#L1530`):** Gemini 4 Neon turns respect `priority` (`auto`, `api-first`, `subscription-first`) and `autoSwitch` (default `true`), settle once per turn from per-call trajectory usage (falling back only to a per-turn `usageRise` delta of cumulative `result.usage`), and stop promptly mid-turn when `alreadySpent + reserve >= capUsd`.

### 3.5 Explicit Non-Goals for Slice 1

- **No storage migration** (chat JSON format, `ChatRecovery` HMAC seals, `projects.json`, `scheduler-queue.json` stay untouched).
- **No `SERVER-01` network daemon, HTTP/WS server, or multi-device sync.**
- **No `ACP-01` protocol adoption** (Slice 1 parses the 4 existing headless CLI streams verified by `PROVIDER-02`).
- **No webview/DOM, Liquid Glass, voice capture, or VS Code editor hook rewrites.**
- **No removal of Node `ChatRun`** — Node remains the default fallback throughout v0.3.x.

---

## 4. Executable Parity Oracle

Rust Slice 1 has a deterministic, zero-network, zero-real-CLI parity suite from day one:

| Verification Layer | Suite | Coverage | Current Status |
|---|---|---|---|
| **Unified `ChatRun` contract oracle** | `ai-chat-panel/test/chat-run-contract.test.js` | 7 end-to-end state-machine contracts: (1) send/stream/tool/reload, (2) queue order/edit/reorder/pause/pinned root, (3) quota-limit auto-Continue + opt-out, (4) cross-provider handoff + native resume, (5) `Stop` cancellation & partial reply, (6) crash recovery + session reuse + pause/opt-out, (7) auth-hold + `authResolved` drain | **7/7 passing** (~0.7 s) |
| **Real 4-provider CLI stream fixtures (`PROVIDER-02`)** | `ai-chat-panel/test/provider-fixtures.test.js` + `test/fixtures/providers/{claude,codex,copilot,gemini}/` | 13 anonymized real CLI recordings (`claude`: `text`/`tool`/`signed-out`, `gemini`: `text`/`tool`/`signed-out`, `copilot`: `text`/`tool`/`signed-out`, `codex`: `text`/`tool`/`rate-limit`/`signed-out`) with golden `.expected.json` event traces | **27/27 passing** (0 skipped) |
| **Deep queue & scheduling edge cases** | `ai-chat-panel/test/turn-queue.test.js` | Combined queue strip, reorder/combine/split/undo, quota-reset deferral, crash recovery, restart opt-out, Auto reroute | Existing suite (passing) |
| **Auth hold & Auto failover** | `ai-chat-panel/test/auth-hold.test.js` | Signed-out holds, Auto provider failover, Send Now safety, multi-window replay | Existing suite (passing) |
| **Handoff & crash snapshot recovery** | `ai-chat-panel/test/chat-handoff.test.js`, `ai-chat-panel/test/chat-recovery.test.js` | Cross-provider briefing, compaction checkpoints, HMAC snapshot restore | Existing suites (passing) |

A Rust `clanker-core` binary reaches Slice 1 parity when:
1. Its stream parser passes every `.jsonl` → `.expected.json` golden fixture under `ai-chat-panel/test/fixtures/providers/`.
2. The `ChatRun` adapter wired to `clanker-core` passes `chat-run-contract.test.js` (7/7), `turn-queue.test.js`, and `auth-hold.test.js` using a deterministic fake CLI runner.

---

## 5. Mostly Hands-Off Implementation Workflow & Effort Estimate

### Phased Workflow (Machine-Verified Gates)

Each phase ends with an automated test gate so implementation can run mostly hands-off with minimal manual review until Phase 5:

1. **Phase 1 · Protocol & Workspace Scaffold (~50k–120k tokens)**
   - Create `rust/Cargo.toml` workspace (`clanker-protocol`, `clanker-stream`, `clanker-core`) and shared JSON fixtures for the Section 3 commands/events.
   - Gate: `cargo test` round-trips every command/event schema; zero changes to Node runtime.
2. **Phase 2 · Rust `StreamEngine` Parser (~80k–200k tokens)**
   - Port Claude, Codex, Gemini (`agy`), and Copilot stream parsers into `clanker-stream`.
   - Gate: Rust integration test reads all 13 `ai-chat-panel/test/fixtures/providers/**.jsonl` files and diffs byte-for-byte against `*.expected.json` (100% parity with `provider-fixtures.test.js`).
3. **Phase 3 · Rust `ChatRun` State Machine (~120k–350k tokens)**
   - Port turn lifecycle, queue mutations, `Stop`, quota-limit scheduling requests, handoff prompt assembly, auth-hold, and crash recovery into `clanker-core` over stdio NDJSON.
   - Gate: Node `RustChatRunAdapter` passes all 7 tests in `ai-chat-panel/test/chat-run-contract.test.js` with `CLANKER_RUST_CORE=1`.
4. **Phase 4 · Full Regression Parity & Fallback (~50k–150k tokens)**
   - Run `turn-queue.test.js` and `auth-hold.test.js` against `RustChatRunAdapter`; add crash-fallback so an unexpected `clanker-core` exit safely falls back to Node `ChatRun` and notifies the user once.
   - Gate: `npm run check`, `npm test`, and `CLANKER_RUST_CORE=1 node --test ai-chat-panel/test/{chat-run-contract,turn-queue,auth-hold}.test.js` all green on Linux and Windows CI.
5. **Phase 5 · Opt-In Daily-Driver Shadow Rollout (~20k–80k tokens)**
   - Wire `aiChatPanel.experimentalRustCore` (default `false`) in Settings > Developer, package optional prebuilt binary per platform, and daily-drive on Linux + Windows before promoting to default in `v0.4` alongside `SERVER-01`.

### Planning Range & Telemetry Rule

- **Total Slice 1 planning range:** **320k–900k tokens** (unchanged from initial estimate; now decomposed across the 5 gated phases above).
- **Tracking rule:** Record actual token consumption and quota movement per phase when Phase 1 starts, and re-estimate `SERVER-01` (storage + daemon) from measured Phase 1–3 burn rate before committing to `v0.4` scope.

### Release Target Recommendation

- **Start in `v0.3.x` behind `aiChatPanel.experimentalRustCore` (default `false`)** rather than waiting for `v0.4`:
  - Daily-driving the stdio NDJSON core in v0.3.x de-risks process lifecycle, Windows path/pipe quirks, and stream parsing early while keeping Node `ChatRun` as a zero-risk fallback.
  - **`v0.4` (`SERVER-01`)** then promotes the already-proven Rust core to default and wraps it in `clankerd` + storage migration instead of shipping two risky rewrites simultaneously.
