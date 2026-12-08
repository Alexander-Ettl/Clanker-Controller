# clankerd

Local Clanker daemon (v0.5 Slice 2). It hosts the `clanker-core` multiplexer behind an authenticated local endpoint instead of stdio, so several clients can attach and detach while child CLIs keep running. Pure Rust; the only platform crates are `libc` and `windows-sys`.

## Run

```bash
CLANKERD_TOKEN="$(openssl rand -hex 32)" clankerd --parent-pid "$PPID"
```

| Flag | Default | Meaning |
|---|---|---|
| `--socket <ENDPOINT>` | `$TMPDIR/clankerd-<uid>-<pid>.sock` / `\\.\pipe\clankerd-<pid>` | Unix socket path or Windows pipe name |
| `--token-file <PATH>` | `$TMPDIR/clankerd-…token` | Read the token from PATH, or create it (`0600`, `O_EXCL`) with a fresh 256-bit token and delete it on exit |
| `--parent-pid <PID>` | none | Shut down as soon as PID exits (pidfd on Linux, process handle on Windows, polling elsewhere) |
| `--idle-timeout-ms <MS>` | `600000` | Shut down after MS with no authenticated client **and** no child CLI; `0` disables |
| `--auth-timeout-ms <MS>` | `5000` | Close connections that have not authenticated by then |

`CLANKERD_TOKEN` takes precedence over `--token-file`. The daemon removes it from its own environment at startup, so child CLIs never inherit it.

Once listening, the daemon prints one JSON line on stdout:

```json
{"name":"clankerd","version":"0.4.0","protocolVersion":1,"pid":4242,"transport":"unix_socket","endpoint":"/tmp/clankerd-1000-4242.sock","authMethod":"clankerd/authenticate","tokenFile":null}
```

## Wire

NDJSON (16 MiB max line, CRLF tolerated) carrying the frozen v1 envelope from [`rust/protocol/schema/envelope.schema.json`](../protocol/schema/envelope.schema.json). Every connection starts with a bearer handshake:

```json
→ {"v":1,"kind":"req","id":"auth-1","method":"clankerd/authenticate","params":{"scheme":"bearer","token":"…"}}
← {"v":1,"kind":"res","id":"auth-1","ok":true,"result":{"daemon":"clankerd","version":"0.4.0","protocolVersion":1,"pid":4242,"core":{…clanker-core handshake…}}}
```

A wrong token, any other first frame, or silence past the auth timeout gets `ok:false` with error code `UNAUTHENTICATED`, and then the connection closes. Frames sent before authentication never reach the multiplexer.

After authentication:

- `cmd` and `res` frames go to the multiplexer. A command's `id` is namespaced per client inside the daemon, so its `res` reaches only the client that sent it.
- `event` and `req` frames from the multiplexer are broadcast to every authenticated client.
- A rejected frame gets an error `res` and the session stays open. The error codes are `INVALID_FRAME` (bad JSON, not a v1 envelope, or a client-sent `event`/`req`), `UNSUPPORTED_VERSION`, `RESERVED_ID` (ids starting with `clankerd:`) and `FRAME_TOO_LARGE`. After 32 rejected frames in a row the client is disconnected.
- A client whose 4096-frame outbound queue fills up is disconnected instead of stalling the multiplexer.

## Endpoint security

- **Unix:** the socket is created under `umask 0177` and then set to `0600`. Peers must have the daemon's effective UID (`SO_PEERCRED` / `getpeereid`). A live socket at the path is never taken over. A stale socket is replaced, and a non-socket file is left alone.
- **Windows:** the pipe has a protected DACL that grants access only to `SYSTEM` and the current user's SID. It uses `PIPE_REJECT_REMOTE_CLIENTS` and `FILE_FLAG_FIRST_PIPE_INSTANCE` (the name can't be squatted), plus overlapped I/O so reads and writes never serialize.

## Shutdown

These all go through one teardown:

- the `shutdown` command
- the parent exiting
- the idle timer
- SIGTERM/SIGINT/SIGHUP or a console Ctrl event

The teardown sends EOF to the multiplexer, which kills every child process tree, flushes queued client frames, then removes the socket and any token file the daemon generated. The process exits `0`, and the reason (`shutdown_command`, `parent_exited`, `idle_timeout`, `signal`) is logged on stderr.

The idle timer asks the multiplexer for `active_pids` and keeps that probe internal. A detached daemon therefore stays up while a turn is still running.

## Test

```bash
cargo test --manifest-path rust/Cargo.toml -p clankerd
cargo clippy --manifest-path rust/Cargo.toml -p clankerd --all-targets -- -D warnings
```

The integration tests in `tests/` start the real binary. On Unix they also check, with a fake provider CLI, that the child is reaped and never sees the token.
