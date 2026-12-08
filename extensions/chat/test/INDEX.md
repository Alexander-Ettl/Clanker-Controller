# Chat Extension Test Map

Run one unit test file fast (avoid full 73s `npm test` for scoped edits):
```bash
node --test extensions/chat/test/<file>.test.js
node --test --test-name-pattern "pattern" extensions/chat/test/<file>.test.js
```
Playwright UI tests use `.mjs` (usually `*-ui.mjs`, e.g. `node extensions/chat/test/typing-assist-ui.mjs`). Never guess `<name>.mjs`—check with `ls extensions/chat/test/*<topic>*`.

## Consolidated `domain-*.test.js` suites
| File | Covers (`lib/` & `media/` modules) |
|---|---|
| `domain-chat.test.js` | `chat-find`, `chat-folders`, `chat-history`, `chat-store`, `chat-time`, `chat-title`, `chat-transcript`, `chat-trash`, `project-folders`, `git-env`, `git-tree` |
| `domain-media.test.js` | `blender-preview`, `cad-live-preview`, `cad-orientation`, `copy-targets`, `drop-zone`, `file-links`, `markup`, `media-pause`, `office-parsers`, `preview-image-size`, `video-compat`, `video-harness` |
| `domain-orchestration.test.js` | `agent-titles`, `investigation-bridge`, `investigation-fixloop`, `investigations`, `loop-command`, `loop-compliance`, `loop-workspace`, `routine-parser`, `routine-reducer`, `scheduler-queue`, `subagent-details`, `turn-diff`, `clanker-ctl`, `orch-supervisor`, `routine-runner`, `routine-schedule` |
| `domain-platform.test.js` | `active-editor-file`, `bundled-voice-router`, `burn-rate`, `cloud-warmup`, `composer-layout`, `composer-mentions`, `context-reset`, `context-tracking`, `glass-ui`, `liquid-glass`, `live-preview`, `load-skill`, `notify`, `package-manifest`, `protocol-schema`, `reaction-mcp`, `reset-credits`, `ring-segments`, `router-evaluate`, `settings-file`, `storage-gc`, `summarize`, `theme-palette`, `theme`, `tool-format`, `tool-quote`, `tool-targets`, `ui-tester`, `unrendered-tracker`, `workspace-sync`, `compare-gaps` |
| `domain-providers.test.js` | `agy-limit`, `agy-question`, `agy-step-output`, `agy-subagents`, `agy-wrapper`, `auth-gate`, `billing-mode`, `claude-files`, `cli-tools`, `codex-app-server-fixtures`, `codex-thread-titles`, `gemini-api-keys`, `grok`, `limit-notice`, `model-discovery`, `model-prompts`, `provider-access`, `provider-flags`, `provider-health`, `providers`, `usage-history` |
| `domain-routing.test.js` | `local-chat`, `local-decision`, `routing-benchmark`, `routing-config`, `routing-image`, `work-context` |
| `domain-skills-safety.test.js` | `feedback`, `skill-files`, `skill-import`, `skill-matcher`, `skill-prefs`, `skills-catalog` |
| `domain-voice-typing.test.js` | `dictate-command`, `dictate-socket`, `voice-capture`, `voice-dictionary-limits`, `voice-dictionary-projects`, `voice-hotkey-diagnostics`, `voice-learn`, `voice-scan` |

Standalone unit tests (e.g. `typing-assist.test.js`, `turn-queue.test.js`, `auth-hold.test.js`, `api-cost.test.js`, `chat-share.test.js`, `chat-run-contract.test.js`, `cli-accounts.test.js`, `agy-thoughts.test.js`) keep their own `extensions/chat/test/<name>.test.js` files.
