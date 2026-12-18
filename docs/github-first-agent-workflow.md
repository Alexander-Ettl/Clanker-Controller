# GitHub-first agent workflow (Dot, Astra and other remote agents)

GitHub is the shared source of truth; local checkouts are secondary. The binding rules, with the incident behind each and its review date, are in [agent-rules.md](agent-rules.md). This page is how to work within them.

## 1. Disclose who wrote it

Everything runs through `@Alexander-Ettl`'s one account, so attribution lives in the text. Every issue, PR description, comment, review or release note an agent posts starts with:

```markdown
> [!NOTE]
> 🤖 **<Exact Model Name>[ via Dot]** for @Alexander-Ettl · AI-authored
```

Every commit an agent writes ends with `Co-authored-by: <Exact Model Name> <noreply@<vendor domain>>`. Name the real model and harness (`GPT 6.3 Astra via Dot`, `Claude Opus 5.5`); never invent one, never sign as Alexander, never hide the callout in `<details>`.

## 2. From issue to `main`

1. Branch from current `origin/main` (`dots/issue-<N>-<slug>`). Link the issue (`Closes #<N>` or `Refs #<N>`).
2. Keep work in progress as a draft. When it is done and proven, mark it ready.
3. **Auto lane (default):** enable auto-merge with `gh pr merge <N> --auto --squash`. It merges by itself once `CI Gate` is green on an up-to-date branch.
4. **Owner lane:** the `Owner lane` workflow labels PRs that touch `.github/CODEOWNERS` paths or exceed 1,500 lines / 60 files, and switches their auto-merge off. Alexander merges those. Say so in the description.
5. If the branch falls behind `main`, rebase or update it; do not merge `main` into it by hand repeatedly.
6. If Alexander pushes back on a ready PR, convert it to draft and turn auto-merge off (`gh pr merge <N> --disable-auto`) before changing anything.
7. Never push to `main`, never enable auto-merge on a draft, never merge an owner-lane PR yourself, never add the `owner-approved` label.

## 3. PR layout

````markdown
> [!NOTE]
> 🤖 **<Exact Model Name>[ via Dot]** for @Alexander-Ettl · AI-authored

<The problem in one or two sentences, in the user's terms. Then the fix, briefly. Not an inventory of changed files.>

**Verification:** <what proved it: command output, test run, before/after screenshots>. Tests kept: <names or "none">.

```evidence
...
```
````

Title: what the change achieves for the user (`Keep long agent activity inside its tile`), not the mechanism.

## 4. Prove it

- End the description with the evidence block from [agent-rules.md](agent-rules.md#evidence-block).
- Artifacts to test or ship come from CI runs (`ci-ai-chat-panel-vsix`) or a pinned, attested release asset. Not from a chat attachment or a sandbox.
- UI changes: tightly cropped dark + light screenshots (and 380–420 px where wrapping changes), GIFs for motion, all variants side by side when asked for several. Host them on an `evidence/<slug>` branch with pinned commit URLs; never local paths.
- Performance claims: before/after table with run counts and machine; same-session comparisons only.
- Non-visual changes: say there is no UI change and list the checks that ran.

## 5. Budgets

Open-ended goals carry a budget on the issue: rounds or days, and a stop rule. When it runs out, stop and report the best result, the profile showing where the time goes, and the next hypothesis. Another round needs a new hypothesis, not just more effort.

## 6. Checks before marking ready

- TypeScript/webview: `npm run build:webview`, `npm run build:host`, `npm run check`, `npm run typecheck`, scoped `node --test <file>`, relevant `*-ui.mts` suites.
- Rust: `cargo fmt --all --manifest-path core/Cargo.toml -- --check`, `cargo clippy --workspace --all-targets --manifest-path core/Cargo.toml -- -D warnings`, `cargo test --workspace --manifest-path core/Cargo.toml`.
- Never send test prompts to real paid or interactive CLIs.
