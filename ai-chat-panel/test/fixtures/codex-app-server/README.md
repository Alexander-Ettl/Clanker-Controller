# Codex `app-server` Bidirectional JSON-RPC Fixtures

Deterministic, zero-PII bidirectional transcripts for the Codex `app-server --stdio` JSONL protocol. Each JSON fixture drives both Node's `StreamEngine` + `CodexAppServer` (`ai-chat-panel/test/codex-app-server-fixtures.test.js`) and Phase 2's Rust `clanker-core::codex_server` unit tests.

> **Do not modify `ai-chat-panel/test/fixtures/providers/**`.** Those are real recorded stdout streams; this folder covers the bidirectional JSON-RPC `app-server` lifecycle.

## Fixture Format

Each `*.json` file contains:

- `name` & `description`: case metadata.
- `engineOptions`: initial engine flags (`interactive`, `permissionMode`).
- `steps`: ordered deterministic scenario actions:
  - `{ "action": "start_turn", "turn": { ... } }` — host calls `engine.start({ agent: "codex", ... })`.
  - `{ "action": "expect_request", "method": "...", "paramsMatch"?: { ... }, "reply"?: { ... }, "holdAs"?: "key" }` — waits for the client to write a JSONL request matching `method` (asserting no `"jsonrpc"` header), optionally checks subset fields in `params`, and either replies immediately with `{ id, result: reply }` or holds the request ID under `holdAs` for a later `reply_held` step (used to test the interrupt barrier!).
  - `{ "action": "expect_notification", "method": "...", "paramsMatch"?: { ... } }` — waits for a client→server notification (e.g. `initialized`).
  - `{ "action": "expect_response", "id": ..., "result"?: { ... }, "errorMessageMatch"?: "..." }` — waits for a client→server response to an earlier server request (approvals, questions, or rejected stale requests).
  - `{ "action": "assert_no_request", "method": "..." }` — asserts the client has NOT sent `method` yet (proves the interrupt barrier holds `turn/start` until `turn/interrupt` completes).
  - `{ "action": "reply_held", "key": "...", "reply": { ... } }` — releases a held client request with `{ id, result: reply }`.
  - `{ "action": "server_notify", "method": "...", "params": { ... } }` — server writes a JSONL notification line to stdout.
  - `{ "action": "server_request", "id": ..., "method": "...", "params": { ... } }` — server writes a JSONL server→client request line to stdout.
  - `{ "action": "respond_approval", "actionId": "...", "approved": true|false, "always"?: true|false }` — host answers a pending approval card.
  - `{ "action": "respond_question", "actionId": "...", "answers": { ... } }` — host answers a pending question card.
  - `{ "action": "interrupt" }` — host clicks Stop (`engine.interrupt()`).
  - `{ "action": "wait_event", "type": "...", "match"?: { ... } }` — synchronizes until the engine emits a matching event before continuing.
- `expectedEvents`: exact golden array of `StreamEngine` events emitted across the entire scenario (must match `deepEqual` and validate against `rust/protocol/schema/events.schema.json`).
- `expectedRequestOrder`: exact ordered list of client→server JSONL methods sent during the scenario.
