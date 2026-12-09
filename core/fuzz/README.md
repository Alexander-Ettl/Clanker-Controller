# `cargo-fuzz` Targets (`VERIFY-01` Phase 1)

Standalone `cargo-fuzz` crate excluded from the default `core/` workspace so default PR CI stays fast and stable-only.

## Targets
- `framing` — `NdjsonFramer` chunk-split equivalence & `NdjsonReader` bounded panic-freedom.
- `auth` — `clankerd::auth::{Token, authenticate}` constant-time comparison and handshake parser fuzzing.
- `envelope` — `clanker_protocol::Envelope` JSON + NDJSON round-trip fuzzing.

## Running (nightly Linux)
```bash
export CARGO_TARGET_DIR="$HOME/dev/clanker-fuzz-target"
cd core
cargo +nightly fuzz run framing -- -max_total_time=60
cargo +nightly fuzz run auth -- -max_total_time=60
cargo +nightly fuzz run envelope -- -max_total_time=60
```
