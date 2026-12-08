# Clanker Core Rust Workspace (v0.5+ — `core/`)

Pure-Rust workspace (zero C dependencies, zero dynamic glibc on Linux musl, `+crt-static` on Windows) implementing the `StreamEngine`, `ChatRun` state machine, routine reducer, and `clankerd` IPC daemon behind the frozen protocol in [`core/protocol/`](./protocol/README.md).

## Crates

- `clanker-protocol` — Typed `serde` structs/enums matching `core/protocol/schema/`, 16 MiB length/newline-safe NDJSON framing, and a generic bidirectional JSON-RPC 2.0 peer (shared by Codex `app-server` and ACP v1).
- `clanker-stream` — Frozen `common/` helpers (event builders, tool-name normalization, path/diff, ANSI/limit text helpers, usage accounting, line buffering), the provider-neutral `ProviderDriver` trait, and the 4 CLI stream parsers (`claude`, `copilot`, `codex`, `gemini`).
- `clanker-core` — Multiplexed stdio sidecar (`clanker-core`), Codex `app-server` driver, `ChatRun` state machine, routine reducer, cross-platform process/kill-tree/warm-`agy` supervision, and `--version` capability handshake.
- `clanker-client` — Pure-Rust IPC client (`UnixStream` / Windows Named Pipe + `clankerd/authenticate` bearer handshake + split reader/writer + `DaemonHandle` spawner) shared by `apps/desktop/` and future native clients.
- `clankerd` — Local IPC daemon (Unix Domain Socket `0700` / Windows Named Pipe ACL) with auth token, parent-death watchdog, and multi-client fan-out.

## `CARGO_TARGET_DIR` (Required Outside Synced Folders)

Never build into a synced folder. Always set `CARGO_TARGET_DIR` under `~/dev/tools/cargo-target/` (Linux/macOS) or `C:\Dev\tools\cargo-target\` (Windows):

```bash
# Linux / macOS
export CARGO_TARGET_DIR="$HOME/dev/tools/cargo-target/cc-core"
cargo fmt --manifest-path core/Cargo.toml --all -- --check
cargo clippy --manifest-path core/Cargo.toml --workspace --all-targets -- -D warnings
cargo test --manifest-path core/Cargo.toml --workspace
```

```powershell
# Windows PowerShell
$env:CARGO_TARGET_DIR = "C:\Dev\tools\cargo-target\cc-core"
cargo fmt --manifest-path core/Cargo.toml --all -- --check
cargo clippy --manifest-path core/Cargo.toml --workspace --all-targets -- -D warnings
cargo test --manifest-path core/Cargo.toml --workspace
```
