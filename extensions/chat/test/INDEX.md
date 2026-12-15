# Chat Extension Test Map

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
