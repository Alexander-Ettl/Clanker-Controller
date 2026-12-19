# Clanker Controller

Git repo (`main`), V1 monorepo. Skip `README.md` for coding tasks—go straight to this map and `rg`:
- `extensions/chat/` — Main VS Code/Antigravity extension (`ai-chat-panel`): `extension.ts` (host, compiled to gitignored `out/extension.js` via `npm run build:host`), `lib/*.ts` (providers, stream/rust engines, billing, queue, projects, typing-assist), `webview-src/` + `media/style.css` (webview), `test/` (`*.test.ts` unit via `node --test <file>`, `*-ui.mts`/`*.mts` Playwright via `node <file>`; see `extensions/chat/test/INDEX.md` for consolidated `domain-*.test.ts` suites).
- `core/` — Rust workspace (`clanker-core`, `clanker-stream`, `clanker-protocol`, `clanker-client`, `clankerd`, `protocol/`).
- `extensions/theme/` (`clanker-theme`), `packages/voice-router/`.
- `apps/{desktop,atlas,site,proposal}/`, `docs/` (`docs/README.md`, `docs/wiki/`), `scripts/`, root `TODO.md` (single backlog; update when completing/deferring work).
- For dictated Atlas changes, resolve all references together with `node scripts/atlas-callsigns.mts "Alpha seven, Echo 1, Acorn four"`. Keep existing call signs attached to their targets.

## Environment & Git
- Kubuntu + VS Code (primary): bash with explicit `cd`, quoted paths, `npm`/`npx`. Windows supported: PowerShell `-LiteralPath`, `npm.cmd`/`npx.cmd`. No WSL or project Codex config. New `.sh` files need `chmod +x`.
- Sibling repos: Visor (`../Visor`), website (`../Portfolio/2026`). Commit in the owning repo. Never push unless asked; never commit `.env`, user storage, recordings, dependencies, or migration backups.
- Never put SDKs, caches, `node_modules`, `dist`, `target`, or venvs inside this repo or synced Nextcloud/OneDrive folders—point env vars (`CARGO_TARGET_DIR`, etc.) to `~/dev` (`C:\Dev` on Windows). Full rule: `ClaudeConfig/CLAUDE.md`.
- Broken inherited `GIT_CONFIG_COUNT`: unset `GIT_CONFIG_COUNT` and `GIT_CONFIG_{KEY,VALUE}_*` before `git`/`gh`.
- Before merging or enabling auto-merge, check draft status, labels, and title: leave draft and **WIP / Work in Progress** PRs open until marked ready.
- **Agent rules:** `docs/agent-rules.md` is the binding, dated rule table (PRs only, green up-to-date `CI Gate`, auto lane vs owner lane via `.github/CODEOWNERS` and `owner-lane.yml`, CI-built artifacts, evidence blocks, budgets); challenge a rule by PR with evidence. **GitHub-first remote agents (Dot / Astra) & AI disclosure:** Follow `docs/github-first-agent-workflow.md`. Every AI-authored GitHub issue, PR, review, or comment posted via `@Alexander-Ettl`'s account MUST begin with the callout `> [!NOTE]` / `> 🤖 **<Exact Model Name>[ via Dot]** for @Alexander-Ettl · AI-authored`, every AI-written commit carries a `Co-authored-by: <model>` trailer (one shared account, so this is the attribution record), and include hosted visual proof (`evidence/*` branch URLs) for any UI/visual change. Never push directly to `main` from remote agent branches.

## Coding, Architecture & Verification
- **Language Policy (Rust first, TypeScript only):** Always implement new core/backend logic, daemons, stream/protocol handlers, reducers, indexing, and performance-sensitive or cross-host services in **Rust (`core/`)** first whenever feasible. Use **TypeScript (`.ts`/`.tsx`/`.mts`/`.cts`)** exclusively for VS Code host glue, webview UI, scripts, packages, workers, and tests (host/lib `.ts` modules stay CJS + `erasableSyntaxOnly: true` with explicit `.ts` requires and no `@ts-ignore`/`@ts-nocheck`). **Zero first-party `.js`/`.mjs`/`.cjs` files are allowed** outside vendored third-party bundles (enforced by `npm run check` in `extensions/chat/test/check.ts`).
- Use names and types for what the code does; pin observable behavior with focused tests or lint. Keep comments that explain non-obvious ordering, upstream constraints or deliberate tradeoffs; keep license, tool and public API documentation intact. Update the explanation with the change, not to justify a workaround.
- Prefer `rg`, focused line-range reads, existing helpers, and short diffs. Preserve Liquid Glass styling, responsive motion, and Dynamic Island rules (`docs/dynamic-island-composer-spec.md`).
- Keep extension IDs, command IDs, and settings IDs stable. Linked install (`node scripts/install-extension.mts vscode --link`) runs via symlink—resolve sibling folders from `fs.realpathSync(__dirname)`, run `npm run build:host` after host edits, and reload the editor window.
- Project registration & chat histories live in extension user storage (`extensions/chat/PROJECTS.md`, `extensions/chat/lib/projects.ts`). Keep each chat's primary project root explicit across queued turns and scheduling.
- Fast scoped checks from root: `npm run check`, `npm run typecheck`, `node --test <file>` (avoid full `npm test` for single-file edits), `npm run verify:models`, `cargo test -p <crate> --manifest-path core/Cargo.toml`. Full checks: `npm test`, `cargo test --workspace --manifest-path core/Cargo.toml`, `npm run verify:bridge` (needs `../Visor` or `VISOR_DIR`). PDF.js assets (`extensions/chat/media/vendor/pdfjs/`) are gitignored (`npm run sync:pdfjs`). Never send test prompts to real CLIs.

## CI & Releases (mandatory wait)
- Alexander's explicit instruction to publish or release authorizes merging that version's ready release PR, including in the owner lane, without another confirmation or label. Follow [release authorization](docs/github-first-agent-workflow.md#release-authorization) and R2, R6–R7.
- Before tagging, merge through the PR and wait for green `CI` (`ci.yml`) on the merged `main` commit.
- After pushing any `v*` tag: watch `Release` (`release.yml`, ~2–4m) via `gh run watch <id>` and confirm Open VSX, VS Code Marketplace, and GitHub Release all succeeded before finishing.
