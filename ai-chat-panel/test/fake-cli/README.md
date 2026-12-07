# Scripted Fake-CLI Differential Test Harness

End-to-end differential test suite that spawns real OS child processes (scripted fake CLIs for Claude, Copilot, Codex `app-server`, and Gemini `agy`) through a single engine-selection adapter so the exact same suite runs against both:

- **Node `StreamEngine`** (default, or `CLANKER_TEST_ENGINE=node`)
- **Rust `RustStreamEngine`** (Phase 3+: `CLANKER_TEST_ENGINE=rust` or `CLANKER_RUST_CORE=1`)

## Running

```bash
# Against Node StreamEngine (Phase 0 baseline)
node --test ai-chat-panel/test/fake-cli/*.test.js

# Against RustStreamEngine (Phase 3+)
CLANKER_RUST_CORE=1 node --test ai-chat-panel/test/fake-cli/*.test.js
```

## Architecture

- `engine-adapter.js` — selects `StreamEngine` vs `RustStreamEngine` (refusing silent fallback when Rust mode is requested) and creates cross-platform executable shims (POSIX `exec` wrapper / Windows npm-compatible `.cmd` shim) pointing to the Node scripts under `scripts/`.
- `scripts/fake-claude.js` — Claude Code `stream-json` (text, thinking, tool calls, reaction MCP, interactive `control_request` approvals & `AskUserQuestion`, grandchild spawn for kill-tree test, stderr + non-zero exit).
- `scripts/fake-copilot.js` — GitHub Copilot `--output-format json` (session, thought, tool progress/complete, usage, signed-out `exitCode: 1` + stderr).
- `scripts/fake-codex.js` — Codex `app-server --stdio` JSONL (initialize, persistent thread reuse, tool approval & `requestUserInput`, interrupt barrier, retired-turn stale notification injection, grandchild spawn).
- `scripts/fake-agy.js` — Antigravity `agy` `stream-json` (warm process reuse across turns, `activeChildPids`, `releaseIdleWarm`, hidden `ask_question` step via trajectory reader callback, grandchild spawn, quota stderr + exit 1).
- `scripts/grandchild-sleeper.js` — cross-platform long-lived grandchild process that writes its PID to a file so `Stop` / `interrupt()` tests can prove the entire process tree is reaped.
- `differential.test.js` — runs all scenarios and validates every emitted event against `rust/protocol/schema/events.schema.json`.
