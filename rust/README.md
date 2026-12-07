# Clanker Core Rust Workspace (Option A — v0.4.0)

Pure-Rust workspace (zero C dependencies, zero dynamic glibc on Linux musl, `+crt-static` on Windows) implementing the `StreamEngine` mechanism behind the frozen stdio NDJSON protocol in [`rust/protocol/`](./protocol/README.md).

## Crates

- `clanker-protocol` — Typed `serde` structs/enums matching `rust/protocol/schema/`, 16 MiB length/newline-safe NDJSON framing, and a generic bidirectional JSON-RPC 2.0 peer (shared by Codex `app-server` now and ACP v1 in v0.5).
- `clanker-stream` — Frozen `common/` helpers (event builders, tool-name normalization, path/diff, ANSI/limit text helpers, usage accounting, line buffering), the provider-neutral `ProviderDriver` trait, and the 4 CLI stream parsers (`claude`, `copilot`, `codex`, `gemini`).
- `clanker-core` — Single multiplexed stdio sidecar (`clanker-core`), Codex `app-server` driver, cross-platform process/kill-tree/warm-`agy` supervision, and `--version` capability handshake.

## `CARGO_TARGET_DIR` (Required Outside Synced Folders)

Never build into a synced folder. Always set `CARGO_TARGET_DIR` under `~/dev/tools/cargo-target/` (Linux/macOS) or `C:\Dev\tools\cargo-target\` (Windows):

```bash
# Linux / macOS
export CARGO_TARGET_DIR="$HOME/dev/tools/cargo-target/cc-v04"
cargo fmt --manifest-path rust/Cargo.toml --all -- --check
cargo clippy --manifest-path rust/Cargo.toml --workspace --all-targets -- -D warnings
cargo test --manifest-path rust/Cargo.toml --workspace
```

```powershell
# Windows PowerShell
$env:CARGO_TARGET_DIR = "C:\Dev\tools\cargo-target\cc-v04"
cargo fmt --manifest-path rust/Cargo.toml --all -- --check
cargo clippy --manifest-path rust/Cargo.toml --workspace --all-targets -- -D warnings
cargo test --manifest-path rust/Cargo.toml --workspace
```
