# ACP v1 → Clanker Core Protocol Mapping

Status: **Design-locked for v0.4.0 (ACP-ready, ACP-free)**  
No ACP client, presets, or settings ship in v0.4.0. This table verifies that every ACP v1 message maps cleanly onto the frozen v1 protocol in [`rust/protocol/schema/`](./schema/) so an ACP v1 `ProviderDriver` can be added in v0.5 alongside `ChatRun` and `clankerd` without breaking the wire schema.

## Mapping Table

| ACP v1 Method / Notification | Direction | Frozen Clanker Core Target | Notes & Field Mapping |
|---|---|---|---|
| `initialize` | Client → Agent | Driver startup / `handshake` | Driver runs `initialize` once per ACP child (`protocolVersion: 1`, `clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }` in minimal mode). Core advertises ACP support via `--version` `providers` / `capabilities.acpClient: true` in v0.5. |
| `session/new` | Client → Agent | `cmd: start_turn` (no `resume`) → `event: session` (+ optional `mode_change`) | Driver calls `session/new { cwd, mcpServers }` when no session is open; emits `session { sessionId, agent }`. If `result.modes` is returned, also emits `mode_change { modeId, availableModes }`. |
| `session/load` | Client → Agent | `cmd: start_turn` (with `resume`) → `event: session` + replayed `user_message`/`delta`/`thought`/`tool_*` | Driver calls `session/load { sessionId, cwd, mcpServers }` when `agentCapabilities.loadSession` is true; replay notifications map onto existing events (`user_message`, `delta`, `thought`, `tool_*`). |
| `session/prompt` (request) | Client → Agent | `cmd: start_turn` | Maps `prompt` (+ text/image attachments) into ACP `prompt: ContentBlock[]` for the active `sessionId`. |
| `session/prompt` (response) | Agent → Client | `event: turn_complete` | Maps `result.stopReason` (`end_turn`, `max_tokens`, `max_turn_requests`, `refusal`, `cancelled`) to `turn_complete { stopReason, interrupted: stopReason === "cancelled", agent }`. |
| `session/cancel` | Client → Agent (notification) | `cmd: stop_turn` | Driver sends JSON-RPC notification `session/cancel { sessionId }` (falling back to process-tree kill if the agent fails to settle within a grace timeout). |
| `session/update` · `agent_message_chunk` | Agent → Client | `event: delta` | `content.text` → `delta { text, model: agent, agent }`. Non-text blocks (images/resources) → v0.5 gap below. |
| `session/update` · `agent_thought_chunk` | Agent → Client | `event: thought` | `content.text` → `thought { text, agent }`. |
| `session/update` · `user_message_chunk` | Agent → Client | `event: user_message` | `content.text` → `user_message { text, agent }` (used during `session/load` history replay). |
| `session/update` · `tool_call` | Agent → Client | `event: tool_start` | `toolCallId` → `toolId`; `title` → `title` & fallback `command`; `kind` → `kind` & normalized `name`; `status` → `status`; `locations` → `locations` (first path → `file`); `content` → `content`; `rawInput` command/path extraction → `command`/`file`. |
| `session/update` · `tool_call_update` (non-terminal: `pending`, `in_progress`, or status omitted) | Agent → Client | `event: tool_progress` | `toolCallId` → `toolId`; forwards optional `title`, `kind`, `status`, `locations`, `content`, plus extracted text output → `output`. |
| `session/update` · `tool_call_update` (terminal: `completed`, `failed`) | Agent → Client | `event: tool_end` | `toolCallId` → `toolId`; `status: "failed"` → `error: true`; preserves `title`, `kind`, `status`, `locations`, `content`; extracts plain text → `output` and `diff` blocks → `diff`. |
| `session/update` · `plan` | Agent → Client | `event: plan` | `entries[]` (`{ content, priority, status }`) → `plan { entries, agent }`. |
| `session/update` · `current_mode_update` | Agent → Client | `event: mode_change` | `currentModeId` → `mode_change { modeId, agent }`. |
| `session/update` · `available_commands_update` | Agent → Client | `event: available_commands` | `availableCommands[]` (`{ name, description, input }`) → `available_commands { commands, agent }`. |
| `session/request_permission` (request) | Agent → Client (request) | `event: approval_required` | JSON-RPC `id` → `actionId`; `toolCall.{toolCallId, title, kind, locations}` → `toolId`, `description`, `kind`, `locations`, `file`/`command`; `options[]` (`{ optionId, name, kind }`) → `options[]`; `canAlwaysAllow` derived from presence of `allow_always`. |
| `session/request_permission` (response) | Client → Agent (response) | `cmd: respond_approval` | `optionId` (with `outcome: "selected"`) → `{ outcome: { outcome: "selected", optionId } }`; `outcome: "cancelled"` → `{ outcome: { outcome: "cancelled" } }`. |
| `fs/read_text_file` | Agent → Client (request) | `req` Host Capability `fs/read_text_file` *(reserved)* | Reserved name in [capabilities.schema.json](./schema/capabilities.schema.json). Advertised `false` in v0.4; implemented in v0.5 Host/VS Code editor bridge. |
| `fs/write_text_file` | Agent → Client (request) | `req` Host Capability `fs/write_text_file` *(reserved)* | Reserved name in [capabilities.schema.json](./schema/capabilities.schema.json). Advertised `false` in v0.4; implemented in v0.5 Host/VS Code editor bridge. |
| `terminal/create`, `terminal/output`, `terminal/wait_for_exit`, `terminal/kill`, `terminal/release` | Agent → Client (requests) | `req` Host Capabilities `terminal/*` *(reserved)* | Reserved names in [capabilities.schema.json](./schema/capabilities.schema.json). Advertised `false` in v0.4; implemented in v0.5 Host terminal broker. |

## Gaps Intentionally Deferred to v0.5

These items require `ChatRun` / Settings / Host IDE wiring and are **out of scope for v0.4.0**:

1. **ACP client driver (`ProviderDriver` implementation):** spawning generic ACP stdio agents, running `initialize` / `session/new` / `session/load`, and registering user-configured ACP presets in Settings (`ACP-01`).
2. **Authentication (`authenticate` method & `authMethods`):** invoking ACP `authenticate` when `initialize` reports required auth methods, and wiring it into `AuthGate`.
3. **Interactive mode & config-option switching (`session/set_mode`, `session/set_model`, `session/set_config_option`, `config_option_update`):** adding Host → Core commands to switch ACP session modes/models/config options mid-session.
4. **Host `fs/*` and `terminal/*` capability implementations:** wiring `fs/read_text_file`, `fs/write_text_file`, and `terminal/*` RPC callbacks to VS Code documents/terminals (with workspace trust & path-containment enforcement).
5. **Non-text `agent_message_chunk` content blocks:** rendering inline image/audio/resource-link chunks directly inside assistant `delta` events (v0.4 `delta` carries text; inline images currently live on `tool_end.images`).
6. **Webview rendering for `plan`, `mode_change`, and `available_commands`:** v0.4 freezes the protocol events; v0.5 updates `ChatRun` and the webview to render live ACP plan cards, mode pills, and dynamic slash commands alongside existing providers.
7. **MCP server passthrough (`mcpServers` on `session/new` / `session/load`):** forwarding workspace/extension MCP definitions to ACP agents.
8. **LSP-style `$/cancel_request`:** cancelling individual in-flight JSON-RPC requests independently of `session/cancel`.
