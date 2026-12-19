# Agent rules

These rules are meant to be challenged. Models and tools change monthly, so every rule names the incident it prevents, what enforces it, and a review date. At review, keep a rule only if it caught something or still guards a named risk; otherwise delete it. Prose rules are debt: turn them into a check or remove them. Keep this table at 15 rows or fewer: adding one means merging or removing another. Anyone (human or agent) may open a PR that changes this table; cite evidence.

| ID | Rule | Prevents (incident) | Enforced by | Added | Review by |
|---|---|---|---|---|---|
| R1 | Changes reach `main` only through a pull request. Nobody pushes to `main` directly, including the owner. | Two fixes pushed straight to `main` (`7dce859`, `63723cb`). | Ruleset "Protect main" (admin bypass: pull requests only) | 2026-12-18 | 2027-03-18 |
| R2 | A PR merges only when `CI Gate` is green on a branch that is up to date with `main`. | Five PRs merged in 46 s; their combination was never tested before `main` went red. | Ruleset required status check (strict) | 2026-12-18 | 2027-03-18 |
| R3 | `CI Gate` fails when a job the change classifier asked for did not run and succeed. | The gate treated every skipped job as a pass, so a classifier miss turned green. | `ci.yml` → `ci-gate` | 2026-12-18 | 2027-03-18 |
| R4 | CI on `main` diffs against the last commit CI fully passed, not the previous push. | Superseded `main` runs left their `core/` changes without Rust or VSIX tests. | `ci.yml` → `changes` | 2026-12-18 | 2027-03-18 |
| R5 | PRs over 1,500 changed lines or 60 files go to the owner lane. | PR #42: 385 files in one auto-mergeable change. | `owner-lane.yml` (label, auto-merge off) | 2026-12-18 | 2027-03-18 |
| R6 | PRs touching `.github/CODEOWNERS` paths go to the owner lane. For any owner-lane PR, Alexander merges it or adds `owner-approved` to allow auto-merge. Only Alexander adds that label. An explicit release request also authorizes the agent to merge the corresponding release PR under R7 and publish that version. | A pinned WASM no one else could rebuild (#35). | `owner-lane.yml` + direct instruction from Alexander | 2026-12-18 | 2027-03-18 |
| R7 | Use `gh pr merge <N> --auto --squash` for the auto lane. The only owner-lane PR an agent may merge directly is the release PR Alexander explicitly asked it to publish. Verify the current head and green, up-to-date `CI Gate` first. Leave drafts and WIP PRs open. Wait for green CI on the merged `main` commit before tagging. | Accidental merges and redundant owner action on an explicitly requested release (#54). | Repo settings, R2 and [release instructions](github-first-agent-workflow.md#release-authorization) | 2026-12-18 | 2027-03-18 |
| R8 | Only CI-built artifacts are tested or shipped. Binaries we build ourselves come from `occt-fast-kernel.yml` with a provenance attestation and are pinned by SHA-256. Never hand over a build from a chat or a private sandbox. | A laptop test VSIX that existed only in Dot's chat; a WASM pin claimed as "reproduced byte-for-byte". | `occt-fast-kernel.yml`; prose for other artifacts | 2026-12-18 | 2027-03-18 |
| R9 | A test that fails without a code change is fixed, or quarantined with a linked issue, in the same PR. Never rerun until green. | Three timing/log flakes turned `main` red (`7dce859`, `63723cb`). | Prose (debt) | 2026-12-18 | 2027-01-31 |
| R10 | An agent's result carries an evidence block (below). A claim without a SHA, run or digest counts as unknown. | #35's reproduction claim was a sentence, not a check. | Prose (debt) | 2026-12-18 | 2027-01-31 |
| R11 | Open-ended goals (speedups, "keep going") carry a budget on the issue: max rounds or days and a stop rule, e.g. stop after 2 rounds that gain less than the measurement noise, then report the profile. | #20 ran many rounds toward 3× with no stop rule. | Prose (debt) | 2026-12-18 | 2027-01-31 |
| R12 | Every AI-authored post starts with the compact callout, and every AI-written commit carries a `Co-authored-by: <model>` trailer. Everything runs through one GitHub account, so these are the attribution record. | Agents posting and committing as the owner with no trace of which model wrote what. | Prose; `owner-lane.yml` labels callout PRs `ai-authored` | 2026-12-17 | 2027-03-18 |
| R13 | One GitHub account for everyone. Checks that matter (R1–R4) bind every actor equally; the lanes and labels are a safety net against honest mistakes, not a security boundary. Revisit only if outside contributors' agents need separate trust. | Separate bot accounts were too much overhead for one maintainer. | Decision | 2026-12-18 | 2027-03-18 |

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
