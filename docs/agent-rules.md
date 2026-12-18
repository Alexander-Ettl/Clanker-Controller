# Agent rules

These rules are meant to be challenged. Models and tools change monthly, so every rule names the incident it prevents, what enforces it, and a review date. At review, keep a rule only if it caught something or still guards a named risk; otherwise delete it. Prose rules are debt: turn them into a check or remove them. Keep this table at 15 rows or fewer: adding one means merging or removing another. Anyone (human or agent) may open a PR that changes this table; cite evidence.

| ID | Rule | Prevents (incident) | Enforced by | Added | Review by |
|---|---|---|---|---|---|
| R1 | Changes reach `main` only through a pull request. The owner may merge a PR past its checks, but nobody pushes to `main` directly. | Two fixes pushed straight to `main` with the owner's token (`7dce859`, `63723cb`). | Ruleset "Protect main" (bypass: pull requests only) | 2026-12-18 | 2027-03-18 |
| R2 | A PR merges only when `CI Gate` is green on a branch that is up to date with `main`. | Five PRs merged in 46 s; their combination was never tested before `main` went red. | Ruleset required status check (strict) | 2026-12-18 | 2027-03-18 |
| R3 | `CI Gate` fails when a job the change classifier asked for did not run and succeed. | The gate treated every skipped job as a pass, so a classifier miss turned green. | `ci.yml` → `ci-gate` | 2026-12-18 | 2027-03-18 |
| R4 | CI on `main` diffs against the last commit CI fully passed, not the previous push. | Superseded `main` runs left their `core/` changes without Rust or VSIX tests. | `ci.yml` → `changes` | 2026-12-18 | 2027-03-18 |
| R5 | PRs over 1,500 changed lines or 60 files go to the owner lane (the owner merges after a look). | PR #42: 385 files in one auto-mergeable change. | `ci.yml` → `size` | 2026-12-18 | 2027-03-18 |
| R6 | Workflows, release and packaging scripts, pinned binaries and patches, the protocol, and these rules need the owner. | A pinned WASM no one else could rebuild (#35). | `.github/CODEOWNERS` + ruleset code-owner review | 2026-12-18 | 2027-03-18 |
| R7 | Everything else auto-merges: the authoring agent marks a finished, green PR ready and enables auto-merge (`gh pr merge --auto --squash`). Drafts and `WIP:` PRs never auto-merge. | Owner clicking through PRs without testing anything. | Repo setting (auto-merge) + R2 | 2026-12-18 | 2027-03-18 |
| R8 | Only CI-built artifacts are tested or shipped. Binaries we build ourselves come from `occt-fast-kernel.yml` with a provenance attestation and are pinned by SHA-256. Never hand over a build from a chat or a private sandbox. | A laptop test VSIX that existed only in Dot's chat; a WASM pin claimed as "reproduced byte-for-byte". | `occt-fast-kernel.yml`; prose for other artifacts | 2026-12-18 | 2027-03-18 |
| R9 | A test that fails without a code change is fixed, or quarantined with a linked issue, in the same PR. Never rerun until green. | Three timing/log flakes turned `main` red (`7dce859`, `63723cb`). | Prose (debt) | 2026-12-18 | 2027-01-31 |
| R10 | An agent's result carries an evidence block (below). A claim without a SHA, run or digest counts as unknown. | #35's reproduction claim was a sentence, not a check. | Prose (debt) | 2026-12-18 | 2027-01-31 |
| R11 | Open-ended goals (speedups, "keep going") carry a budget on the issue: max rounds or days and a stop rule, e.g. stop after 2 rounds that gain less than the measurement noise, then report the profile. | #20 ran many rounds toward 3× with no stop rule. | Prose (debt) | 2026-12-18 | 2027-01-31 |
| R12 | Every AI-authored GitHub post starts with the disclosure line (`docs/github-first-agent-workflow.md`). | Agents posting as the owner. | Prose until R13 lands | 2026-12-17 | 2027-03-18 |
| R13 | Agents act through their own GitHub identity (a GitHub App or bot account without admin rights). The owner's token stays out of agent environments. | Every agent shares `@Alexander-Ettl`, so no per-actor policy or attribution is possible. | **Pending:** needs the owner to create the App | 2026-12-18 | 2027-01-31 |

## Evidence block

Put this at the end of a PR description or result. Automation and reviewers resolve each line on their own; anything missing is unknown.

````markdown
```evidence
head: <full commit SHA the claims are about>
ci: <URL of the CI run on that SHA>
artifacts: <file> sha256:<digest> [<file> sha256:<digest> ...]   # CI-built only
measured: <metric> <before> -> <after> (<n> runs, <machine>)       # optional
unverified: <what was not checked>                                 # say it, don't omit it
```
````
