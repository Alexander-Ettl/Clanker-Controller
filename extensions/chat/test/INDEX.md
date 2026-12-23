# Chat Extension Test Map

From `extensions/chat/`, `npm test` runs only the offline repository-guard smoke tests. Run `npm test` at the repository root for the full CI unit and fake-CLI suites.

Run one unit test file fast (avoid full 73s `npm test` for scoped edits):
```bash
node --test extensions/chat/test/<file>.test.ts
node --test --test-name-pattern "pattern" extensions/chat/test/<file>.test.ts
```
Playwright UI tests use `.mts` (usually `*-ui.mts`, e.g. `node extensions/chat/test/typing-assist-ui.mts`). Never guess `<name>.mts`—check with `ls extensions/chat/test/*<topic>*`.

## Consolidated `domain-*.test.ts` suites
| File | Covers (`lib/` & `webview-src/` modules) |
|---|---|
| `domain-chat.test.ts` | `chat-find`, `chat-folders`, `chat-history`, `chat-store`, `chat-time`, `chat-title`, `chat-transcript`, `chat-trash`, `project-folders`, `git-env`, `git-tree` |
| `domain-media.test.ts` | `blender-preview`, `cad-live-preview`, `cad-orientation`, `copy-targets`, `drop-zone`, `file-links`, `markup`, `media-pause`, `office-parsers`, `preview-image-size`, `video-compat`, `video-harness` |
| `domain-orchestration.test.ts` | `agent-titles`, `investigation-bridge`, `investigation-fixloop`, `investigations`, `loop-command`, `loop-compliance`, `loop-workspace`, `routine-parser`, `routine-reducer`, `scheduler-queue`, `subagent-details`, `turn-diff`, `clanker-ctl`, `orch-supervisor`, `routine-runner`, `routine-schedule` |
| `domain-platform.test.ts` | `active-editor-file`, `bundled-voice-router`, `burn-rate`, `cloud-warmup`, `composer-layout`, `composer-mentions`, `context-reset`, `context-tracking`, `glass-ui`, `liquid-glass`, `live-preview`, `load-skill`, `notify`, `package-manifest`, `protocol-schema`, `reaction-mcp`, `reset-credits`, `ring-segments`, `router-evaluate`, `settings-file`, `storage-gc`, `summarize`, `theme-palette`, `theme`, `tool-format`, `tool-quote`, `tool-targets`, `ui-tester`, `unrendered-tracker`, `workspace-sync`, `compare-gaps` |
| `domain-providers.test.ts` | `agy-limit`, `agy-question`, `agy-step-output`, `agy-subagents`, `agy-wrapper`, `auth-gate`, `billing-mode`, `claude-files`, `cli-tools`, `codex-app-server-fixtures`, `codex-thread-titles`, `gemini-api-keys`, `grok`, `limit-notice`, `model-discovery`, `model-prompts`, `provider-access`, `provider-flags`, `provider-health`, `providers`, `usage-history` |
| `domain-routing.test.ts` | `local-chat`, `local-decision`, `routing-benchmark`, `routing-config`, `routing-image`, `work-context` |
| `domain-skills-safety.test.ts` | `feedback`, `skill-files`, `skill-import`, `skill-matcher`, `skill-prefs`, `skills-catalog` |
| `domain-voice-typing.test.ts` | `dictate-command`, `dictate-socket`, `voice-capture`, `voice-dictionary-limits`, `voice-dictionary-projects`, `voice-hotkey-diagnostics`, `voice-learn`, `voice-scan` |

Standalone unit tests (e.g. `typing-assist.test.ts`, `turn-queue.test.ts`, `auth-hold.test.ts`, `api-cost.test.ts`, `chat-share.test.ts`, `chat-run-contract.test.ts`, `cli-accounts.test.ts`, `agy-thoughts.test.ts`) keep their own `extensions/chat/test/<name>.test.ts` files.

## Feature tests outside the domain suites

| File | Covers |
|---|---|
| `pending-line-ui.mts`, `status-words-ui.mts`, `compact-activity-ui.mts` | Status line of a running turn: no capsule, one row, moving dots, words and emoji, wording modes, emoji only at level 1. |
| `clanker-ui-chart-stress-ui.mts` | Inline charts with dense, long, negative and all-zero data: no colliding labels, clipped text or hidden values |
| `decision-cards-ui.mts` | Permission and question cards: exact command always shown, Enter and Escape, several questions, one-row settled state, 340 px layout |
| `flowchart-ui.mts` | Flowchart routing, branch highlighting, narrow themes and live visual conversion after tools |
| `people.test.ts`, `people-ui.mts`, `dots-connect.test.ts`, `dots-provider.test.ts`, `cargo test -p clankerd --test dots_flow --test agent_bridge` (from `core/`) | People & Dot bridge: contact UI, pairing, provider handoff, and daemon integration. |
| `clankerd-reload-survival.test.ts` | Daemon lifecycle: reload, reattach, drain, and restart. |
| `cad-scene-cache.test.ts`, `occt-loader-csp.test.ts`, `cad-perf-bench.mts` | CAD scene caching and OCCT under CSP. The opt-in real-GPU benchmark supports `--revisions N`, `--profile`, and `--shots DIR`. |
| `cad-profiles.test.ts`, `cad-profiles-ui.mts`, `slicer.test.ts` | 3D viewer profiles: detection, parsers for clouds, splats and materials, mesh controls, assembly steps, static FEA fields, A4 sheets, print checks, version compare, CLI flags, slicer launch. Set `CLANKER_FEA_GLB` to a cad solve result for the optional stress and displacement screenshots. |
| `engine-scenes.test.ts`, `engine-scenes-ui.mts` | Godot and Unity scenes, Godot binary and baked meshes, glTF side files, skinned characters, `clanker-preview animate` flags. |
| `cad-motion.test.ts`, `cad-motion-ui.mts` | 3D viewer timeline: motion files, joints, load films, assembly, collision check, camera paths, fly and walk, view for the AI, video and GLB export, narrow layouts. Pass suite names (`timeline camera load export compact`) to run only those. |
| `cad-gcode.test.ts`, `cad-gcode-ui.mts` | G-code viewer: parser, arcs and cycles, times, stock removal and wall accuracy, machine part meshes, checks, colours, picking, `clanker-preview` flags, playback, panel and narrow layouts. Sample programs: `cad-gcode-samples.ts`. Pass suite names (`mill lathe laser print narrow errors`) to run only those. |
| `clanker-agent.test.ts` | Background agents. |
| `policy-hook-okf.test.ts`, `policy-hook-ui.mts` | Policy hook behavior and UI. |
| `reply-reactions.test.ts`, `reply-reactions-ui.mts`, `side-reply.test.ts` | Reply reactions and side replies. |
| `chat-branch.test.ts`, `chat-branch-ui.mts` | Parallel branches: a mid-turn send to another model forks a linked read-only chat. |
| `apps-hub.test.ts`, `apps-hub-ui.mts` | Apps Hub behavior and UI. |
| `whisper-filter.test.ts` | Voice: Whisper transcript filtering in `packages/voice-router`. |
