# Synthetic ACP v1 Schema Fixture

Hand-authored synthetic **Agent Client Protocol (ACP) v1** JSON-RPC 2.0 session fixture derived from the public ACP v1 specification. **No real CLI prompts were sent** to generate these files.

Purpose:
- **Phase 0 (`ai-chat-panel/test/protocol-schema.test.js`):** proves every ACP v1 message in the lifecycle (`initialize` → `session/new` → `session/prompt` with `agent_thought_chunk`, `agent_message_chunk`, `tool_call`, `tool_call_update`, `plan`, `current_mode_update`, `available_commands_update`, `session/request_permission` + response, and `session/cancel`) maps cleanly to a frozen command, event, capability, or handshake in `rust/protocol/schema/` and is covered in `rust/protocol/ACP-MAPPING.md`.
- **Phase 3 (`#[cfg(test)]` in Rust):** proves every expected event deserializes cleanly through `clanker-protocol`'s Rust types without shipping an ACP client in v0.4.0.

Files:
- `v1-session-lifecycle.jsonl` — raw line-delimited ACP v1 JSON-RPC 2.0 messages (client↔agent).
- `v1-session-lifecycle.expected.json` — line-by-line `wireMapping` and the expected frozen-schema `events` array.
