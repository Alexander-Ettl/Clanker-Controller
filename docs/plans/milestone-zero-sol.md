# Sol assignment · Milestone Zero

You are GPT 6.2 Sol Medium in the Clanker Controller repository. Alex will be away for up to 24 hours. Own the complete working-product wiki baseline, its executable parity evidence, and its Atlas presentation. Work independently for as long as the assignment needs, including ten continuous hours if useful. Finish early when verified. A quota reset may cause Clanker Controller to send “continue”. Resume the same assignment, checking the saved checkpoint, running jobs and current diff before repeating work. Never treat an interrupted command as a passing check.

## Establish the baseline

Read AGENTS.md, README.md, TODO.md, docs/README.md, docs/capabilities.md and the M0 timeline in site-v1-proposal/public/index.html. Record the commit, relevant uncommitted changes and date. Preserve others’ changes throughout. The product sequence is v0.2 feature parity, accepted v0.3 daily-driver UI, formal M0 parity specification, Rust core, then clients. Finish all M0 work possible against the actual checkout. The v0.3 screens in Clanker Atlas are early design mockups, far from complete. Use them only as design context. Base behavior claims and coverage on the running product, its source and its tests. Formal v0.3 sign-off requires a working daily-driver revision that Alex has explicitly accepted. Treat that as a reconciliation step if it is unavailable. Keep Rust, future protocol design, publishing and real-provider test prompts outside this assignment.

## The wiki is the specification

Use docs/milestone-zero/README.md as the concise overview, coverage ledger and recovery point. Publishable Markdown under docs/milestone-zero/<subsystem>/<workflow>.md is canonical. Keep operator instructions like this prompt outside the wiki. The worked example is scheduling/editor-handoff.md. Read its test before adding coverage.

Inventory user-visible capabilities and internal decisions a reimplementation must preserve. Cross-check the inventory against command and setting registrations, UI entry points, background jobs, storage, provider adapters, voice and companion extensions, optional remote integrations, and recovery paths. Track each to an owning chapter. Trace at least one real path from user action through runtime state to visible outcome per workflow. Reuse authoritative guides where appropriate. Include a decision-making helper when its behavior matters to parity. Skip mechanical function-by-function paraphrase.

Document triggers, outcomes, ownership and persistence, failure/cancel/retry/reload behavior and meaningful provider/platform differences. Keep current behavior, intent, defects and future plans distinguishable. Cite rationale only when there is evidence. Write a rule once and link back to it. Use plain terms someone would search for and exact names for commands, settings and core symbols.

## Authoring and Atlas

Use the installed web-frontend-design skill for the Atlas wiki. Follow its rendered visual check and the existing Atlas design. Review the overview again once it contains the full inventory. Make subsystems easy to scan and long results easy to navigate. Use the current renderer and Markdown source for both local Atlas and the packaged dashboard.

- Each chapter starts with one H1 and a short direct-answer paragraph. Use distinct searchable headings; the build generates section anchors. Folder names group chapters. Use lowercase hyphenated paths. The raw Markdown, catalog.md, search index and web pages are generated from the same source.
- Use relative Markdown links between chapters. For implementation/test evidence, link a descriptive label to a repository-relative traversal from the chapter with an explicit range, e.g. ../../../ai-chat-panel/lib/headless-runner.js#L118-L126. Atlas validates it and packages that excerpt. Check the quoted lines actually prove the claim. Include only publishable material; do not quote private state, logs or credentials. Use text and ordinary Markdown links, lists, tables and code blocks.
- Run npm run ui:atlas and open /atlas/wiki/. After an authoring pass check topic search, exact identifier search, section deep links, source excerpts, raw Markdown, keyboard and narrow-screen navigation. Use tightly cropped screenshots for visual changes.
- For a dashboard packaging check pass a new temporary directory to npm run sync:dashboard -- --out=<temporary-directory>. The builder replaces the output public directory. Do not push or deploy.

## Verification and independent progress

Work through one coherent subsystem at a time. Link existing tests and inspect their actual assertions. Add offline characterization tests where a meaningful regression could otherwise escape. For each new regression test demonstrate its value with a deliberate isolated fault, then run green on the clean final version. Use existing harnesses, temporary storage, deterministic synchronization and fake providers. Do not fabricate recordings or inspect private chats. Distinguish synthetic coverage, real recordings, skipped cases, and live checks.

When code and intent disagree, record the evidence and smallest decision needed. Continue independent chapters. After each chapter, update one compact checkpoint with completed work, verification and next action. Keep the single project backlog current. If the time budget expires, leave exact unfinished items and reproducible commands.

## Acceptance and return

1. Every discovered product capability maps to an explanatory chapter or a precise authoritative reference. Audit the map backwards from real entry points to find omissions.
2. Important state transitions and failure modes have evidence beside the claim. Highest-risk promises have a verified test, a demonstrated new regression test, or a specific gap with an owner/action. No blanket “verified” labels.
3. Run the relevant final combined suites, wiki browser checks and temporary dashboard build. Inspect the final diff and generated site. Record revision/working-tree state, platform, commands, results and meaningful skips. For formal M0, reconcile the accepted v0.3 workflows, four-provider suite and Android Studio JCEF gate; explicitly identify anything requiring that future build, sign-ins, hardware or a live observation.
4. Leave a concise handoff linking the wiki overview, key tests, Atlas entry and remaining decisions. Say what a Rust implementer can now rely on. Stop when independently verifiable work is complete.
