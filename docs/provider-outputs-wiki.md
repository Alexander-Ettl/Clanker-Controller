# CLI Provider Outputs Wiki & Priority Layer Matrix

This reference maps known stream events from Claude Code, Codex, Gemini / Antigravity, GitHub Copilot and Grok Build to the chat surfaces that display them. The detail controls below describe Clanker Controller 0.3.3. [Stream dispatch](../extensions/chat/lib/stream-engine.js#L2045-L2095)

Clanker deduplicates detected gaps by provider, kind and signature in `<sessionDir>/unrendered-events.json`. It records structural schemas and can refresh the [Auto-Flagged Unrendered Events](#3-auto-flagged-unrendered-events) table below. Those rows reflect the tracker version that recorded each event. A signature may have a renderer in the current tree. [Tracker record](../extensions/chat/lib/unrendered-tracker.js#L271-L294) · [Wiki sync](../extensions/chat/lib/unrendered-tracker.js#L61-L77)

---

## 1. The Five Priority Layers (Detail Level 1 → 5)

Change **Chat Settings → General → Content detail level** or drag the vertical slider on the right rail. The transcript updates live. Click **N steps** to inspect a folded group. The table describes default visibility. A tool result inside a folded or hidden parent card follows that card’s visibility. [Setting labels](../extensions/chat/media/settings.js#L1958-L1964) · [Detail slider and automatic expansion](../extensions/chat/media/main.js#L241-L346) · [Transcript visibility](../extensions/chat/media/style.css#L4667-L4712)

| Level | Name | What is visible | What you can do |
| :---: | :--- | :--- | :--- |
| **1** | **Minimal** | Replies and their files and media, approvals and questions, error notices and the latest **Update Steps** checklist when present. | Follow the reply and current checklist. |
| **2** | **Clean** | The latest checklist per turn, collapsed **N steps** summaries and standalone failed tool cards. The newest top-level thought can appear after a checklist while it remains the latest checkpoint. | Open a summary to inspect earlier activity. |
| **3** | **Balanced** *(Default)* | Current thought and active tools, with earlier work folded into step summaries. | Read the active thought or expand completed work. |
| **4** | **Detailed** | Automatically opened step summaries, more secondary metadata and additional dividers such as automatic compaction. | Review tool durations, counts and timestamps across a turn. |
| **5** | **Everything** | Detailed view with diagnostic gap badges when flagging is enabled. | Enable **Flag unrendered provider events**, then click a badge to open Logs and inspect the recorded schema. |

When the provider starts a new thought or checklist, earlier work can fold into **N steps**. The final reply folds completed work around the latest checklist. At level 5, gap badges include the provider and signature, with schema keys in the tooltip when available. [Thought and checklist transitions](../extensions/chat/media/main.js#L10776-L10812) · [Final step folding](../extensions/chat/media/main.js#L7756-L7785) · [Diagnostic toggle](../extensions/chat/media/settings.js#L473-L475) · [Gap badge and Logs action](../extensions/chat/media/main.js#L9145-L9157)

---

## 2. Complete Provider Output Inventory

### 2.1 Claude Code (`claude --output-format stream-json`)

| Raw Event / Block | Normalized Event | Priority Layer | Rendering Treatment | Status |
| :--- | :--- | :---: | :--- | :---: |
| `assistant` → `text` block | `delta` | **L1** | Markdown prose, code, KaTeX, file badges, inline images/media | Rendered |
| `assistant` → `thinking` | `thought` | **L2 conditional / L3** | Collapsible **Thought process** card when the event supplies text | [Rendered](../extensions/chat/lib/stream-engine.js#L501-L510) |
| `assistant` → `tool_use` (Read/Edit/Write/Bash/Grep/Glob/Web/MCP) | `tool_start` | **L3** | 1-line tool card with icon, target link/peek, syntax-highlighted body | Rendered |
| `assistant` → `tool_use` (`TodoWrite` / `TaskCreate` / `TaskUpdate`) | `tool_start` (`todo`) | **L2** | Clean checklist card (`.tool-todo`) | Rendered |
| `assistant` → `tool_use` (`Agent` / `Task`) | `subagent_start` | **L3** | Subagent chip + Agents modal entry | Rendered |
| `user` → `tool_result` (text) | `tool_end` | **L3** | Structured tool view (numbered code, diff, ANSI shell, grep, JSON) | Rendered |
| `user` → `tool_result` (`image` base64) | `tool_end.images` | **Tool card** | Inline image thumbnail and preview inside its parent tool card | [Rendered](../extensions/chat/lib/stream-engine.js#L540-L559) |
| `user` → `tool_result` (`resource` / `tool_reference`) | `tool_end` | **L3** | Linkified resource / tool reference note | Rendered |
| `control_request` (permission / tool approval) | `approval_request` | **L1** | Interactive Approval card (Allow / Allow session / Deny) | Rendered |
| `system:api_retry` | `provider_notice` | **L5** | Retry delay and attempt count when supplied | Rendered |
| `system:permission_denied` | `provider_notice` | **L1+** | Names the tool Claude declined. The denial is final for that call. | Rendered |
| `system:code_change_published` | `provider_notice` | **L4+** | Open the published change through the usual external-link action | Rendered |
| `system:task_started` / `task_progress` / `task_notification` | `subagent_*` | **L3** | Subagent live status & completion summary | Rendered |
| `system:compact_boundary` / `status` / `files_persisted` | Benign / compact divider | **L5** | Context compaction divider when triggered; silent otherwise | Rendered |
| `system:init` / `hook_*` / `ping` / `keep_alive` / `rate_limit_event` | Metadata / Benign | **L5** | Feeds session ID & usage gauges; hidden from transcript | Deliberate |
| `result` (usage, cost, error, limit) | `turn_complete` / `limit` | **L1 / L4** | Ends turn, shows limit card if hit, records usage | Rendered |

### 2.2 Codex (`codex exec --json` & `app-server` JSON-RPC)

| Raw Event / Item | Normalized Event | Priority Layer | Rendering Treatment | Status |
| :--- | :--- | :---: | :--- | :---: |
| `agent_message` / `agentMessage` / `item/agentMessage/delta` | `delta` | **L1** | Streamed Markdown prose, file badges, inline images/media | Rendered |
| `reasoning` / `item/reasoning/summaryTextDelta` | `thought` | **L2 conditional / L3** | Collapsible reasoning card with the text supplied by Codex | [Rendered](../extensions/chat/lib/stream-engine.js#L394-L401) |
| `command_execution` / `commandExecution` + `outputDelta` | `tool_start/progress/end` | **L3** | ANSI shell tool card with live output tail | Rendered |
| `file_change` / `fileChange` | `tool_start/end` (`edit`) | **L3** | Unified diff view with `+N/-M` stats & file jump | Rendered |
| `mcp_tool_call` / `mcpToolCall` | `tool_start/end` | **L3** | MCP tool card (formatted JSON/text output) | Rendered |
| `web_search` / `webSearch` | `tool_start/end` (`web`) | **Tool card** | Reuses the search card for up to eight distinct result links. Page opens and find-in-page retain their existing views. | Rendered |
| `mcpServer/startupStatus/updated` | `provider_notice` for failures | **L4+** | Names the unavailable server and suggests checking its configuration or signing in again. Successful startup transitions stay quiet. | Rendered |
| `image_view` / `imageView` | `tool_start/end` (`read`) | **Tool card** | Tool card with inline image thumbnail and preview when image data is available | Rendered |
| `plan` / `turn/plan/updated` | `tool_start/end` (`todo`) | **L2** | In-place `Update Steps` checklist card | Rendered |
| `collab_agent_tool_call` / `collabAgentToolCall` | `subagent_*` | **L3** | Subagent card + Agents modal | Rendered |
| `contextCompaction` / `thread/compacted` | Compaction divider | **L4** | Subtle context-compacted divider | Rendered |
| `enteredReviewMode` / `exitedReviewMode` | Review notice | **L5** | Review-mode status marker | Benign |
| `thread/*`, `turn/started`, `account/*`, `tokenUsage/updated` | Metadata / Benign | **L5** | Feeds thread ID & quota gauges | Deliberate |
| `error` / `turn.failed` | `error` / `limit` | **L1** | Error notice or quota-reset card | Rendered |

### 2.3 Gemini / Antigravity (`agy`)

| Raw Event / Step Type | Normalized Event | Priority Layer | Rendering Treatment | Status |
| :--- | :--- | :---: | :--- | :---: |
| `step_update` (`text` / `model_response` / `assistant`) | `delta` | **L1** | Markdown prose, code, KaTeX, inline images & media players | Rendered |
| `step_update` (`thinking` / `thought`) + trajectory `.pbtxt` field 20 | `thought` | **L2 conditional / L3** | **Thought process** card ahead of the step it explains | Rendered |
| `step_update` (`tool`: `read_file`, `edit_file`, `write_file`, `run_command`, `search_web`, `grep`, etc.) | `tool_start/end` | **L3** | Structured tool cards + inline summary (`toolSummary`) | Rendered |
| `step_update` (`tool`: `update_steps`) | `tool_start/end` (`todo`) | **L2** | Live checklist card with subtle corner collapse | Rendered |
| `step_update` (`tool`: `ask_question`) | `question_request` | **L1** | Interactive single/multi-choice Question card | Rendered |
| `step_update` (`tool`: `invoke_subagent`) | `subagent_*` | **L3** | Subagent card + live transcript viewer in Agents modal | Rendered |
| `step_update` (`tool`: `manage_task` / `command_status`) | `tool_start/end` | **L3** | Named after the running command + folded spinner log | Rendered |
| `init` / `checkpoint` / `system_message` | Metadata / Benign | **L5** | Conversation ID & resume state | Deliberate |
| `result` (completion, error, quota reset) | `turn_complete` / `limit` | **L1** | Completes turn; `status: "ERROR"` reports failure and pauses queued follow-ups even with partial reply text, while quota errors enter the reset flow | Rendered |

### 2.4 GitHub Copilot (`copilot` JSONL)

| Raw Event | Normalized Event | Priority Layer | Rendering Treatment | Status |
| :--- | :--- | :---: | :--- | :---: |
| `assistant.message` / `assistant.message_delta` | `delta` | **L1** | Streamed Markdown prose, links, inline media | Rendered |
| `assistant.reasoning` / `assistant.reasoning_delta` | `thought` | **L2 conditional / L3** | Collapsible reasoning card | Rendered |
| `tool.execution_start` / `partial_result` / `complete` | `tool_start/progress/end` | **L3** | Tool card + live progress + embedded image results | Rendered |
| `tool.shell_output` | `tool_progress` | **L3** | Streaming ANSI terminal output inside shell card | Rendered |
| `subagent.started` / `completed` / `failed` | `subagent_*` | **L3** | Subagent card + Agents modal tracking | Rendered |
| `permission.requested` | `approval_request` | **L1** | Interactive Approval card | Rendered |
| `user_input.requested` | `question_request` | **L1** | Interactive Question card | Rendered |
| `session.warning` / `abort` / `error` | `notice` / `error` | **L1 / L5** | Warning/error notice in transcript | Rendered |
| `session.usage_info` / `assistant.usage` / `hook.*` / `session.idle` | Metadata / Benign | **L5** | Feeds quota/usage meters; silent in transcript | Deliberate |
| `result` (exit code) | `turn_complete` | **L1** | Ends turn when `exitCode === 0`; non-zero `exitCode` defers to exit handler so stderr auth/CLI errors surface instead of a blank reply | Rendered |

---

### 2.5 Grok Build

Grok normalizes reply text, thoughts, plans, tool calls and output, subagent activity, context compaction, and errors. Its command inventory and ordinary usage events feed internal state. [Grok stream adapter](../extensions/chat/lib/providers/grok.js)

### Ledger review · 2026-12-03

Reviewed all 34 recorded signatures against the current normalizers and display paths. The ledger contains event shapes and counts, so it cannot establish that an error or status carries user-facing text unless the recorded keys and adapter support it.

| Provider | Signatures | Disposition |
| :--- | ---: | :--- |
| Claude Code | 12 | Surface retry, permission denial, and published-change events. Tool heartbeats duplicate the existing elapsed timer. Image and tool-reference blocks already have renderers. Keep thinking estimates, session titles, command inventory, VCS state and task snapshots out of the transcript. Generic notifications lack a tested user-facing classification. |
| Codex | 16 | Keep search links and surface MCP startup failures. Shell output deltas already update the existing card. File changes show on completion, and user-message events echo the prompt. Leave read state, thread settings, moderation metadata, remote status, skill invalidations and cleared goals as diagnostics. Terminal input payloads can contain passwords. Generic warnings and deprecation messages remain candidates once their payloads and deduplication are verified. |
| Gemini / Antigravity | 6 | Checkpoints and subprocess activity already have display paths. Agent response, system message and user-input rows in the ledger carry timing or state. The recorded error step has no message field. The model's terminal result already reports errors and limits. |
| GitHub Copilot | 0 | Reviewed the adapter for warnings, approvals, shell output and results. The local ledger had no sampled gaps for Copilot. |
| Grok Build | 0 | Reviewed the adapter for tool updates, plans, subagents and failures. The local ledger had no sampled gaps for Grok. |

Provider notices survive history replay. The named MCP failure notice omits the raw transport error, and Codex search cards keep titles and URLs without inserting source snippets into the transcript.

### Reply media and generated images

Reply file cards can preview images, play audio and video, open PDFs and tables, or display supported CAD files. A recognized running image-generation action can show a loading card before its image arrives. The fixture covers Gemini’s image-generator subagent and Codex’s image-generation tool. [Media format routing](../extensions/chat/media/inline-media.js#L7-L40) · [Live image placeholder](../extensions/chat/media/main.js#L6986-L7010) · [Gemini and Codex image-generation fixture](../extensions/chat/test/image-gen-loading.mjs#L65-L127) · [File and media workflows](milestone-zero/chat/composer-and-editor-input.md#open-files-and-media-from-a-reply)

<a id="auto-flagged-unrendered-events"></a>

## 3. Auto-Flagged Unrendered Events

Automatically populated from `unrendered-events.json` (privacy-safe schema signatures only) whenever a CLI introduces a new event type, dropped content block, or unmapped tool parameter.

<!-- AUTO-FLAGGED-START -->
| Provider | Kind | Signature | Count | Last Seen | Schema Keys |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `claude` | `unmapped_event` | `system:thinking_tokens` | 11835 | 2026-12-03 | `type, subtype, estimated_tokens, estimated_tokens_delta, session_id, uuid` |
| `codex` | `unmapped_event` | `turn/moderationMetadata` | 2926 | 2026-12-03 | `threadId, turnId, metadata` |
| `claude` | `unmapped_event` | `tool_progress` | 670 | 2026-12-07 | `type, tool_use_id, tool_name, parent_tool_use_id, elapsed_time_seconds, heartbeat` |
| `codex` | `unmapped_event` | `item/started:fileChange` | 559 | 2026-12-07 | `type, id, changes, status, startedAtMs, completedAtMs` |
| `codex` | `unmapped_event` | `mcpServer/startupStatus/updated` | 472 | 2026-12-03 | `threadId, name, environmentId, status, error, failureReason` |
| `claude` | `unmapped_event` | `system:session_title_changed` | 265 | 2026-12-07 | `type, subtype, title, uuid, session_id` |
| `codex` | `unmapped_event` | `item/commandExecution/outputDelta` | 265 | 2026-11-27 | `threadId, turnId, itemId, delta` |
| `gemini` | `unmapped_event` | `step_update:agent_response` | 199 | 2026-11-27 | `conversation_id, step_index, state, step_type, duration_seconds, usage` |
| `claude` | `unmapped_event` | `system:notification` | 196 | 2026-12-07 | `type, subtype, key, text, priority, session_id` |
| `codex` | `unmapped_event` | `item/commandExecution/terminalInteraction` | 170 | 2026-12-07 | `threadId, turnId, itemId, processId, stdin` |
| `gemini` | `unmapped_event` | `step_update:error_message` | 130 | 2026-12-08 | `conversation_id, step_index, state, step_type` |
| `codex` | `unmapped_event` | `thread/readState/changed` | 129 | 2026-12-03 | `threadId, readState` |
| `codex` | `unmapped_event` | `thread/settings/updated` | 119 | 2026-12-07 | `threadId, threadSettings` |
| `codex` | `unmapped_event` | `remoteControl/status/changed` | 114 | 2026-12-07 | `status, serverName, installationId, environmentId` |
| `claude` | `unmapped_event` | `system:commands_changed` | 100 | 2026-12-05 | `type, subtype, commands, uuid, session_id` |
| `codex` | `unmapped_event` | `deprecationNotice` | 81 | 2026-12-07 | `summary, details` |
| `codex` | `unmapped_event` | `thread/goal/cleared` | 81 | 2026-12-07 | `threadId` |
| `claude` | `unmapped_event` | `system:background_tasks_changed` | 70 | 2026-12-07 | `type, subtype, tasks, uuid, session_id` |
| `gemini` | `unmapped_event` | `step_update:system_message` | 60 | 2026-11-27 | `conversation_id, step_index, state, step_type, duration_seconds` |
| `claude` | `dropped_block` | `tool_result:image` | 36 | 2026-11-27 | `contentTypes` |
| `gemini` | `unmapped_event` | `step_update:subagent` | 34 | 2026-12-07 | `conversation_id, step_index, state, step_type, tool_name, subagent_info` |
| `codex` | `unmapped_event` | `skills/changed` | 32 | 2026-12-07 | — |
| `claude` | `unmapped_event` | `system:vcs_state_changed` | 27 | 2026-12-07 | `type, subtype, kind, cwd, uuid, session_id` |
| `gemini` | `unmapped_event` | `step_update:user_input` | 17 | 2026-11-27 | `conversation_id, step_index, state, step_type` |
| `claude` | `unmapped_event` | `system:api_retry` | 11 | 2026-11-30 | `type, subtype, attempt, max_retries, retry_delay_ms, error_status` |
| `codex` | `unmapped_event` | `item/completed:webSearch` | 10 | 2026-11-27 | `type, id, query, action, results, startedAtMs` |
| `codex` | `unmapped_event` | `item/started:webSearch` | 10 | 2026-11-27 | `type, id, query, action, results, startedAtMs` |
| `codex` | `unmapped_event` | `warning` | 5 | 2026-12-05 | `threadId, message` |
| `codex` | `unmapped_event` | `item/completed:userMessage` | 4 | 2026-11-27 | `type, id, clientId, content, startedAtMs, completedAtMs` |
| `codex` | `unmapped_event` | `item/started:userMessage` | 4 | 2026-11-27 | `type, id, clientId, content, startedAtMs, completedAtMs` |
| `claude` | `unmapped_event` | `system:code_change_published` | 3 | 2026-11-30 | `type, subtype, provider, url, repo, identifier` |
| `gemini` | `unmapped_event` | `step_update:checkpoint` | 3 | 2026-11-27 | `conversation_id, step_index, state, step_type, duration_seconds, usage` |
| `claude` | `dropped_block` | `tool_result:tool_reference` | 1 | 2026-11-27 | `contentTypes` |
| `claude` | `unmapped_event` | `system:permission_denied` | 1 | 2026-12-01 | `type, subtype, tool_name, tool_use_id, decision_reason_type, decision_reason` |
<!-- AUTO-FLAGGED-END -->
