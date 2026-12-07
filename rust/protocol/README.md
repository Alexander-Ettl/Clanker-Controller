# Clanker Core Option A Wire Protocol (v1)

Status: **Frozen for v0.4.0 (Option A — `StreamEngine` in Rust)**  
Transport: **Stdio NDJSON** (one UTF-8 JSON object per `\n`-terminated line; `\r\n` tolerated on read; max line length 16 MiB).

One long-lived `clanker-core` sidecar process serves all chats in the VS Code extension host, multiplexed by `chatId` (and optional `turnId`). Node remains the sole writer of `chat.messages`, `turnQueue`, storage, scheduling, Gemini API-key turns, Claude Remote Control (`live`), Groq/Ollama, and Grok.

## Schema Files

| File | Role |
|---|---|
| [envelope.schema.json](./schema/envelope.schema.json) | Top-level NDJSON frame (`cmd`, `event`, `req`, `res`) |
| [commands.schema.json](./schema/commands.schema.json) | Host → Core commands (`start_turn`, `stop_turn`, `respond_approval`, `respond_question`, `release_idle_warm`, `active_pids`, `dispose_chat`, `shutdown`) |
| [events.schema.json](./schema/events.schema.json) | Core → Host normalized events (exact `StreamEngine` parity + ACP v1 superset) |
| [capabilities.schema.json](./schema/capabilities.schema.json) | Core → Host capability RPC (`agy_trajectory_read`; `fs/*` & `terminal/*` reserved for v0.5) |
| [handshake.schema.json](./schema/handshake.schema.json) | `clanker-core --version` capability handshake |
| [routine.schema.json](./schema/routine.schema.json) | Routine IR v1 compiled from `.md` routines or parallel queue splits (`LOOP-05`) |
| [routine-run.schema.json](./schema/routine-run.schema.json) | Durable persisted routine run state (`<session>/routines/<runId>.json`) |
| [routine-events.schema.json](./schema/routine-events.schema.json) | Live routine snapshot, patch, and webview action wire events |

## Startup Handshake (`--version`)

Before opening the stdio session, the Node host runs `clanker-core --version` and parses a single JSON object validated by [handshake.schema.json](./schema/handshake.schema.json):

```json
{
  "name": "clanker-core",
  "version": "0.4.0",
  "protocolVersion": 1,
  "providers": ["claude", "codex", "copilot", "gemini"],
  "capabilities": {
    "hostRpc": ["agy_trajectory_read"],
    "reservedHostRpc": [
      "fs/read_text_file",
      "fs/write_text_file",
      "terminal/create",
      "terminal/output",
      "terminal/wait_for_exit",
      "terminal/kill",
      "terminal/release"
    ],
    "acpEvents": true,
    "acpClient": false
  }
}
```

## Envelope & Collision Safety

Every stdio line is an object with `v: 1` and discriminator `kind`:

- `cmd` (Host → Core): `{ "v": 1, "kind": "cmd", "id"?: string, "chatId"?: string, "turnId"?: string, "command": { "type": "...", ... } }`
- `event` (Core → Host): `{ "v": 1, "kind": "event", "chatId": string, "turnId"?: string, "event": { "type": "...", ... } }`
- `req` (Core → Host): `{ "v": 1, "kind": "req", "id": string, "chatId"?: string, "turnId"?: string, "method": string, "params": { ... } }`
- `res` (Bidirectional): `{ "v": 1, "kind": "res", "id": string, "ok": true, "result": ... }` or `{ "v": 1, "kind": "res", "id": string, "ok": false, "error": { "code": "...", "message": "..." } }`

Nesting `command` and `event` inside the envelope guarantees zero field collisions with `StreamEngine` event fields (`context_reset.kind`, `upstream_error.kind`, `tool_start.kind`, `subagent_start.id`) and ensures every inner `event` object matches `ai-chat-panel/test/fixtures/providers/**.expected.json` byte-for-byte.

## Commands (Host → Core)

| `command.type` | Scope | Ack (`res`) | Purpose |
|---|---|---|---|
| `start_turn` | `chatId` (+ `turnId`) | Optional | Start a CLI turn (`agent`, `prompt`, `cwd`, flags, resume, optional `binaryPath`). |
| `stop_turn` | `chatId` | Optional | Interrupt (`mode: "interrupt"`, emits `turn_complete { interrupted: true }`) or silently cancel (`mode: "cancel"`), reaping the entire child process tree. |
| `respond_approval` | `chatId` | Optional | Answer a pending `approval_required` by `actionId` + ACP-compatible `optionId` (or `outcome: "cancelled"`, or legacy `approved`/`always`). |
| `respond_question` | `chatId` | Optional | Answer a pending `question_required` by `actionId` + `answers` map. |
| `release_idle_warm` | Global or `chatId` | `{ closed, released }` | Close idle warm `agy` and idle Codex `app-server` processes for `oom-guard`. |
| `active_pids` | Global or `chatId` | `{ pids }` | Report live child OS PIDs tracked by `clanker-core` for `oom-guard`. |
| `dispose_chat` | `chatId` | `{ disposed }` | Tear down warm/active processes for one closed chat. |
| `shutdown` | Global | `{ ok: true }` | Terminate all children, flush stdout, and exit 0. |

Parent-death rule: when `clanker-core`'s stdin reaches EOF, it MUST reap all running child processes and exit cleanly without leaving orphans.

## Events (Core → Host)

Core → Host events preserve exact `StreamEngine` names so the frozen provider fixture oracle (`ai-chat-panel/test/fixtures/providers/**`) passes with zero changes to Node output:

- **Text & reasoning:** `delta` (assistant text output), `thought` (thinking/reasoning), `user_message` (replayed prompt).
- **Tools:** `tool_start`, `tool_progress`, `tool_end` — all carry optional ACP-ready fields `title`, `kind`, `status`, `locations`, and `content`.
- **Approvals & questions:** `approval_required` (carries optional ACP-ready `options: [{ optionId, name, kind }]` where `kind` is `allow_once | allow_always | reject_once | reject_always`), `approval_cancelled`, `question_required`.
- **ACP-ready session updates (unused by v0.4 built-in drivers, ready for v0.5):** `plan`, `mode_change`, `available_commands`.
- **Lifecycle, usage & telemetry:** `session`, `usage`, `token_usage`, `rate_limits`, `context_reset`, `notice`, `provider_notice`, `upstream_error`, `binary_missing`, `reaction`, `subagent_start`, `subagent_event`, `subagent_end`, `subagent_status`, `remote_prompt`, `remote_state`, `api_key_spend`, `api_cap`, `unrendered`, `diagnostic`, `turn_bases`, `error`, `turn_complete` (with optional ACP `stopReason`).

Forward-compatibility rule: unknown optional properties on event objects MUST round-trip without loss (`#[serde(flatten)]` extra map in Rust). Existing v0.4 providers omit new optional ACP fields when absent so Node `StreamEngine` output does not change.

## Host Capability RPC (Core → Host)

Host Capabilities use a generic named RPC (`{ method, params }`).

- **Implemented in v0.4:** `agy_trajectory_read` (modes: `question`, `thoughts`, `context`, `call_usage`, `latest_idx`), backed by Node's `ai-chat-panel/lib/agy-question.js` (`node:sqlite`) so `clanker-core` has zero SQLite/C dependencies.
- **Reserved for v0.5 (not implemented in v0.4):** `fs/read_text_file`, `fs/write_text_file`, `terminal/create`, `terminal/output`, `terminal/wait_for_exit`, `terminal/kill`, `terminal/release`. Any call to an unimplemented capability in v0.4 returns `{ ok: false, error: { code: "METHOD_NOT_IMPLEMENTED", message: "..." } }`.

See [ACP-MAPPING.md](./ACP-MAPPING.md) for the complete ACP v1 method/notification mapping and v0.5 gap list.

## Daemon Transport (`clankerd`, v0.5 Slice 2)

`clankerd` carries the same v1 envelope over an authenticated Unix domain socket (`0600`) or a Windows named pipe (current user and `SYSTEM` only) instead of stdio. The schema files above stay unchanged. The only addition is a transport handshake: the first frame on each connection must be a schema-valid `req` with `method: "clankerd/authenticate"` and `params: { "scheme": "bearer", "token": "…" }`. The daemon replies with a `res` carrying the same `id`. A wrong token, any other first frame, or a timeout gets `error.code: "UNAUTHENTICATED"` and the connection closes. Correlation ids starting with `clankerd:` are reserved for the daemon. See [`rust/clankerd/README.md`](../clankerd/README.md).
