---
id: slice2-demo
title: Slice 2 Parallel Implementation Demo
baseBranch: main
model: claude-opus-4-6-high
maxParallel: 3
maxTurns: 12
maxWallMinutes: 60
maxRetries: 2
env.CARGO_TARGET_DIR: ${HOME}/dev/tools/cargo-target/Clanker-Controller
---

## [split] workers: Parallel crate implementation
> maxParallel: 3
> onFail: pause

### w1: Daemon transport & lifecycle
> model: claude-opus-4-6-high
> allow: rust/clankerd/**, rust/protocol/**
> deny: ai-chat-panel/media/**

Implement the Unix socket / named pipe framing loop and parent-death watchdog in `rust/clankerd`.

### w2: ChatRun state machine
> model: gpt-6.2-sol-high
> allow: rust/clanker-core/**
> deny: ai-chat-panel/media/**
> env.CARGO_TARGET_DIR: ${CARGO_TARGET_DIR}-${LANE}

Port the turn queue and event persistence state machine into `rust/clanker-core`.

## [merge] integrate: Merge worker branches into staging
> from: w1, w2
> strategy: no-ff
> onConflict: pause

## [gate] verify: Build & test staging trunk
> cmd: cargo test --workspace
> cmd: npm run check
> onFail: pause
> timeoutMinutes: 15
