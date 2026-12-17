# GitHub-First Agent Workflow (Dot & Astra)

When working on `Alexander-Ettl/Clanker-Controller` remotely via **Dot** and **Astra** (or any delegated agent operating through Alexander's GitHub account), treat **GitHub as the primary workspace** and local checkouts as secondary.

## 1. Mandatory AI Identity Disclosure (Every GitHub Post)

Every GitHub **issue**, **pull request description**, **comment**, **review**, **discussion reply**, or **release note** authored by an AI agent via `@Alexander-Ettl`'s GitHub account **MUST** start at the very top with an explicit disclosure callout:

```markdown
> *Posted by **<Exact Model Name> via Dot** on behalf of @Alexander-Ettl (AI-authored — not written directly by Alexander).*
```

Example for Astra running through Dot:

```markdown
> *Posted by **GPT 6.3 Astra via Dot** on behalf of @Alexander-Ettl (AI-authored — not written directly by Alexander).*
```

Rules:
1. Always name the exact active model and harness (`<Model> via Dot` for Dot-dispatched agents; `<Exact Model Name>` for local Clanker agents). Never use vague labels like "an AI" and never invent a model name.
2. Never impersonate Alexander (`@Alexander-Ettl`): no first-person human claims ("I noticed on my laptop...") and never sign off as `— Alex` or `Alexander`. Clearly separate Alexander's decisions from AI-authored code or analysis.
3. Keep the disclosure visible at the top of the post — never hide it inside `<details>` blocks or footnotes.
4. If a template enforces a top `# Heading`, place the callout directly beneath that first heading.

## 2. GitHub-First Execution Loop

1. **Pick work from open GitHub issues** (or unreviewed Dot deliverables) — branch cleanly from current `origin/main` using `dots/issue-<N>-<short-slug>` (or `dots/<slug>`).
2. **Never push directly to `main`** and **never merge PRs** without Alexander's explicit review and approval.
3. **Link every PR to its issue** with `Closes #<N>` (for full implementations) or `Refs #<N>` (for partial/concept explorations).
4. **Mark unfinished work as Draft** (`WIP` / Draft PR); convert to Ready for Review only after tests, builds, and visual proof pass.
5. **Rebase stale branches** onto current `origin/main` before marking ready so Alexander can review and merge in one click.
6. **Keep commits and PRs clean:** follow `AGENTS.md` (Rust-first for `core/`, TypeScript-only with 0% first-party `.js`/`.mjs`/`.cjs` outside vendor bundles; never commit `.env`, user storage, recordings, `out/`, or local paths).

## 3. Mandatory Visual Proof (Review-Ready PRs & Issues)

Alexander reviews work primarily from GitHub — every user-visible change **MUST** include clear, tightly cropped visual evidence directly in the PR description (or issue comment):

- **UI / CSS / Webview changes:** tightly cropped **dark + light** screenshots (and **narrow 380–420px** sidebar view where layout or wrapping is affected).
- **Animations / loading / status motion:** an animated **GIF** (or short WebP/MP4 loop) showing the real rendered motion in the webview harness, plus reduced-motion verification.
- **Multi-concept requests (e.g. "5 concepts / variants"):** render **all variants** and present them side-by-side or in a clearly numbered visual comparison section so Alexander can pick a winner directly on GitHub.
- **Performance / importer changes (e.g. STEP/CAD):** before-vs-after benchmark summary table/chart, first-visible-frame + total-time + peak-RSS metrics, and visual parity confirmation.
- **Hosted URLs only:** push screenshots/GIFs to an orphan evidence branch (e.g. `evidence/<slug>`) and embed them with pinned commit URLs:
  `![Caption](https://raw.githubusercontent.com/Alexander-Ettl/Clanker-Controller/<evidence-commit-sha>/<file>.png)`
  Never embed local paths (`file://`, `/home/...`, `/Users/...`, `/tmp/...`, `C:\...`), and redact personal paths, tokens, or private user data before uploading.
- **Non-visual changes:** state explicitly that there are no UI changes and summarize the exact unit/Rust/CI checks run.

## 4. Verification Before Marking Ready

- TypeScript / Webview: `npm run build:webview`, `npm run build:host`, `npm run check`, `npm run typecheck`, scoped `node --test <file>`, and relevant Playwright `*-ui.mts` suites.
- Rust: `cargo fmt --manifest-path core/Cargo.toml --all -- --check`, `cargo clippy --manifest-path core/Cargo.toml --workspace --all-targets -- -D warnings`, and `cargo test --manifest-path core/Cargo.toml --workspace`.
- Never send test prompts to real paid/interactive CLIs.
