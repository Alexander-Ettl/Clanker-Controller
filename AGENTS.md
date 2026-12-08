# Clanker Controller

This folder is its own Git repository, branch `main`, organized as a V1 monorepo:
- `core/` — Rust workspace (`clanker-core`, `clanker-stream`, `clanker-protocol`, `clanker-client`, `clankerd`, `protocol/` schemas & fixtures).
- `extensions/chat/` — Main Clanker Controller VS Code / Antigravity extension (`name: ai-chat-panel`).
- `extensions/usage/` — Usage & quota statusbar companion extension (`antigravity-usage-statusbar`).
- `extensions/theme/` — Clanker Paper & Ink theme extension (`clanker-theme`).
- `packages/voice-router/` — Shared voice capture, transcription, and prompt routing package.
- `apps/desktop/`, `apps/atlas/`, `apps/site/`, `apps/proposal/` — Standalone GPUI desktop workspace, UI Atlas, public site, and v1.0 proposal deck.
- `docs/` — Current guides and `docs/wiki/` (the field-guide wiki).
- `scripts/` — Build, packaging, installer, verification, and vendor-sync scripts.

Visor lives in `../Visor`; the website lives in `../Portfolio/2026`. Work and commit in the repository that owns the changed files. Never push unless the user asks, and never commit `.env`, user storage, recordings, dependencies or migration backups.

The main machine runs Kubuntu with VS Code (since 2026-11-24). Use bash with an explicit working directory and quoted paths, plus `npm`/`npx`. Windows is still supported and tested: on Windows use PowerShell with `-LiteralPath` and `npm.cmd`/`npx.cmd`. Don't introduce WSL or project Codex configuration. Prefer `rg`, focused reads, the existing helpers, and short working diffs. Preserve Liquid Glass styling, responsive motion, and the Dynamic Island rules in `docs/dynamic-island-composer-spec.md`. New `.sh` files need `chmod +x`; git keeps the bit.

Before merging or enabling auto-merge, check the PR's current draft status, labels, and title. Leave draft PRs and PRs marked **Work in Progress** or **WIP** open until the author marks them ready, even if they have approvals and passing checks.

Start with `README.md`. For remaining work, read the root `TODO.md`; it is the single backlog. Use `docs/README.md` to navigate current guides and `docs/wiki/` for the workflow field guide. Update the backlog when completing or deferring work. Project registration and chat histories belong to the extension's user storage; see `extensions/chat/PROJECTS.md` and `extensions/chat/lib/projects.js`. A chat currently has one primary project. Its project root must remain explicit across queued turns and scheduling.

Checks from this root: `npm run check`, `npm run typecheck`, `npm test`, `npm run verify:models`, and `cargo test --workspace --manifest-path core/Cargo.toml`. `npm run verify:bridge` also needs the compiled Visor extension; set `VISOR_DIR` if it isn't at `../Visor`. PDF.js runtime assets (`extensions/chat/media/vendor/pdfjs/`) are gitignored and synced from pinned `pdfjs-dist` via `npm run sync:pdfjs` (also run on `postinstall` and before packaging). Scope verification to the change and don't send test prompts to real CLIs.

GitHub CI & releases (mandatory wait):
- Before cutting or tagging a new release, push to `main` and **wait for the `CI` workflow (`ci.yml`) to report green** (measured duration: **~1m 10s – 1m 55s**; `ubuntu-latest` ~35–45s, `windows-latest` ~1m 20s – 1m 50s).
- Whenever a release tag (`v*`) is pushed, **wait for the `Release` workflow (`release.yml`) to finish and verify the release is live** before reporting done or starting follow-up work (measured duration: **~1m 45s – 2m 45s**, allow up to **4m** with runner queue). Watch it directly (`gh run watch <id>`) and confirm Open VSX, VS Code Marketplace, and the GitHub Release all succeeded so any publishing failure is caught and fixed immediately.

Keep extension IDs, command IDs and settings IDs stable across folder moves. The VS Code and Antigravity installs link to `extensions/chat/` (`node scripts/install-extension.mjs vscode --link`); reload the editor window after changes to extension-host code. A linked install runs from a symlinked path, so locate sibling/monorepo folders (`packages/voice-router/`, `core/`, `../Visor/`) from `fs.realpathSync(__dirname)`.

Shells launched from another app may inherit a broken `GIT_CONFIG_COUNT` without its `GIT_CONFIG_VALUE_n` entries, which makes every `git` call fail; unset `GIT_CONFIG_COUNT` and the `GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` variables, and start VS Code from the desktop launcher.

Never put SDKs, caches, dependencies or build output (`node_modules`, `dist`, `.gradle`, `.tools`, venvs) inside this repo or any other synced Nextcloud/OneDrive folder; use `~/dev` (`C:\Dev` on Windows) and point env vars there. Full rule: `ClaudeConfig/CLAUDE.md`.
