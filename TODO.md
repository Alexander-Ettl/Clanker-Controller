# TODO


Single source of open work for Clanker Controller. Reviewed 2026-10-22 against the working tree and project docs. Status here distinguishes user requests from older research; it doesn't certify unfinished code as complete.

- [x] Prepared the v0.2.3 release with provider account controls, settings backup and repair, composer updates, and richer attachment previews.
- [x] Ship the contextual sidebar rail. Everyday actions are pinned, updates and other relevant shortcuts appear automatically, and users can customize the rail in Settings or More. [Webview verification](ai-chat-panel/test/sidebar-refresh.mjs)
- [x] Remove the chat webview's left divider so the editor theme draws the boundary. [Webview verification](ai-chat-panel/test/recent-context.mjs)
- [x] Add a sidebar-only project folder switch under Settings > Sidebar. Flat mode shows projects at the top level and keeps the folder tree in All projects. [Webview verification](ai-chat-panel/test/rail-nested-folders.mjs)
- [x] Align sent file cards and their download buttons across rows, including cards with shorter names. [Webview verification](ai-chat-panel/test/ui-tester/scenarios.mjs)
- [x] Center icons in sent skill cards by applying label padding only outside the icon tile. [Webview verification](ai-chat-panel/test/plus-menu-skills.mjs)
- [x] Keep the compact project tree when widening the sidebar. Reveal project and chat names continuously beside the right-aligned spine. [Resize verification](ai-chat-panel/test/rail-resize.mjs)
- [x] Show memory alerts, reconnect progress, and other passive transcript notices inline with distinct icons. [Transcript notice fixture](ai-chat-panel/test/ui-tester/scenarios.mjs)
- [x] Show the active tool and its elapsed time while its step is folded, including at Detail 3 and below. [Running command fixture](ai-chat-panel/test/ui-tester/scenarios.mjs)
- [x] Use the standard tool hover card on the running-command row, with the full command and live output above the composer. [Webview check](ai-chat-panel/test/tool-hover-ui.mjs)
- [x] Keep quota-blocked prompts on a countdown when the saved reset expires and the provider reports a later reset. [Queue reset verification](ai-chat-panel/test/queue-reset.mjs)
- [x] Review PDFs, Word documents, and plain text as annotated PDF copies. Pin comments to document content, image pixels, and CAD model coordinates for chat handoff. [Preview verification](ai-chat-panel/test/preview-review-ui.mjs)
- [x] Suggest attaching the file currently open in VS Code as a click-to-attach ghost chip above the composer, hidden when no file is open or already attached, with a **Suggest open file** (`aiChatPanel.suggestActiveFile`) setting in Settings > Chats & Sound. [Open-file suggestion verification](ai-chat-panel/test/suggest-active-file-ui.mjs)

- [x] Add **Preview** and **Jump to message** to sent reply quote menus. [Webview verification](ai-chat-panel/test/quote-reply-markup.mjs)

## How to answer "What's left?"

Read this file after the root [README](README.md). Summarize **Interrupted**, **Ready**, **Deferred** and **Needs investigation** separately, using task IDs. Follow only the linked documents needed for the question. Don't promote archived proposals or unchecked spec lists into new commitments. Before implementing, inspect current code and uncommitted changes; don't send test prompts to real CLIs.

## Ready

### LEGAL-01 · Provider terms and German/EU V1 release review

- [x] Remove direct Claude OAuth quota polling from both extensions and remove Claude subscription-token support from new Google Cloud warm-up deployments. Document cleanup for previously deployed jobs.
- [x] Limit Groq chat naming to the explicit Groq setting and describe the transfer in Settings.
- [ ] Resolve the provider and privacy release gates in the [December 3 review](docs/legal-launch-review.md), starting with private quota interfaces, community accounts, and the Codex cloud experiment.
- [x] Verify MPL license and repository metadata in all three v0.2.6 release archives and confirm that the website legal pages resolve. Add the self-hosted font licenses to the site source.
- [ ] Finish the third-party asset inventory, confirm publisher/controller and contact details, and review the app privacy notice and checkout against the deployment as shipped.

### LEGAL-02 · Source-linked contract review pilot

- [ ] Pilot one playbook clause on synthetic and public material. Open each finding at the original clause or page, support accept/correct/reject/missing, and measure omissions, wrong anchors and reviewer time against manual review.
- [ ] Define and test one isolated execution route before confidential use. Require firm approval, matter-scoped filesystem and network enforcement, and policy rechecks across queue, resume and headless dispatch.
- [ ] Add a version-bound approval record and verified Word comments only after anchors pass. Extend to native tracked revisions after Word round-trip tests.

[Council decision, fact-check and release gates](docs/legal-launch-review.md#professional-legal-work-pilot-december-5-2026).


### BRAND-01 · Rebrand away from "Clanker Controller" (2026-12-06)

The name suits edgy nerds. Lawyers and other professional customers (see LEGAL-02) can't say "I have to ask Clanker Controller about this" to a boss or client. It reads as unserious in a high-prestige setting.

- [ ] Pick a neutral, professional product name. Shortlist 3-5, then check domain, trademark (EUIPO/DPMA/USPTO), Open VSX, VS Code Marketplace and GitHub availability before deciding.
- [ ] Decide what keeps the playful voice: a quiet internal codename, or a professional edition next to a "Clanker" hobbyist one.
- [ ] Plan the rename without breaking installs. Extension, command and settings IDs must stay stable (`aiChatPanel.*`), so change only display names, README, store listings, icon/banner, website copy, legal pages and the CLI preview launcher text.
- [ ] Check the user-facing wording that says "Clanker": `package.json` displayName, prompts that tell agents they run in Clanker Controller, the `~/.clanker` folder, and the storage folder name `clanker-controller-data`. Keep the folders stable or ship a migration.
- [ ] Update the legal review's publisher and trademark items in [LEGAL-01](#legal-01--provider-terms-and-germaneu-v1-release-review) once the name is chosen.

### M0-01 · Milestone Zero behavior wiki

- [x] 2026-12-05: Brought the wiki and the Atlas to 0.3. The Atlas shows one frame (the chat renderer, rebuilt from `ai-chat-panel/media` on every start) and one style guide; the Today/Target split, the v0.3 mockup views and `v03-views.html` are gone, and the bridge and component page lost their `v02` names. The wiki drops the dated change tables and "unreleased" wording, uses the current Settings tabs (Accounts, Auto-Routing, Usage & Limits, Safety & Privacy and so on), and gains chapters for the step hover card, open-file suggestion, document review, Send feedback, video playback and prompt reactions. Evidence links were moved to the current source lines; `atlas-stories.mjs` and `atlas-wiki.mjs` were rewritten for the single frame, and the Compare matrix has 36 rows. [Field guide](docs/milestone-zero/README.md) · [Atlas chapter](docs/milestone-zero/atlas/screens-and-walkthroughs.md)
- [x] Markdown-to-Atlas framework and [first verified workflow](docs/milestone-zero/scheduling/editor-handoff.md).
- [x] 2026-11-28: Verified the local [0.2.1 working-tree capability baseline and Atlas overview](docs/milestone-zero/README.md), including the [entry-point inventory](docs/milestone-zero/operations/entry-point-index.md), headless interaction coverage and a temporary dashboard build.
- [x] 2026-11-28: Added [offline evidence](docs/milestone-zero/README.md#evidence-limits) for account switches and missing sessions, late drops after navigation, and editor handoff acknowledgement failure. Fixed Codex thread rollover and late mention delivery.
- [x] 2026-11-28: Added executable [closed-editor baseline cases](docs/milestone-zero/scheduling/queued-and-repeating-prompts.md#closed-editor-scheduling-rules) and fixed the watchdog publication retry after a transient read failure.
- [x] 2026-11-28: Reproduced and fixed stale runner dispatch after lock takeover in two Node processes. Added [handoff and shutdown checks](docs/milestone-zero/scheduling/editor-handoff.md#runner-wakes-after-losing-the-lock).
- [x] 2026-11-28: Preserved [staged originals for marked attachments](docs/milestone-zero/chat/history-and-recovery.md#restoring-marked-attachments) and [undelivered drops in saved drafts](docs/milestone-zero/chat/composer-and-editor-input.md#drops-that-finish-after-panel-closure). Added checks for deletion during a pending drop or archive write.
- [x] 2026-11-28: Covered [panel closure after drop delivery](docs/milestone-zero/chat/composer-and-editor-input.md#drops-that-finish-after-panel-closure), including draft acknowledgement, a drop during queued or scheduled editing, and cancellation before the scheduled write.
- [x] 2026-11-28: [URI drop and clipboard batches](docs/milestone-zero/chat/composer-and-editor-input.md#sending-while-files-are-being-dropped) now block send and queue until staging finishes. Verified mixed items, failure, timeout and chat switching.
- [x] 2026-11-29: Updated the [Atlas field guide](docs/milestone-zero/README.md#november-29-local-changes) for current working-tree behavior, including chat detail, attachments, shared Groq sign-in and Auto benchmark refresh.
- [x] Refreshed the [interactive Atlas](docs/milestone-zero/atlas/screens-and-walkthroughs.md) with current chat examples, workflow links and a Today/Target switch for narrow screens.
- [ ] Reconcile at the accepted daily-driver revision and collect the [live evidence](docs/milestone-zero/README.md#live-evidence), including the four-provider recordings and Android Studio JCEF gate.


### CONTEXT-01 Â· Recent chat work-context icons (free only)

- [x] 24 SVG icons (`ai-chat-panel/media/context-icons/`, contact sheet in [docs/plans](docs/plans/recent-chat-context-icons-sheet.html)), the Clef Flash classifier (`lib/work-context.js`), the latest-agent fix and the rail badge are built per the [contract](docs/plans/recent-chat-context-icons.md); categories live in `lib/work-context-categories.json`.
- [x] 2026-11-18: Recent tiles glide (260 ms, FLIP) when the list reorders, so an opened chat visibly swaps with the old first one. Rendered in dark and light; not yet seen in the live IDE.
- [x] Enabled `aiChatPanel.workContextIcons` in Antigravity user settings on 2026-10-29 after the requested live check passed. Reload the IDE to load the integrated extension code.
- [ ] Watch whether icons match real chats over a few days; synthetic checks do not establish real-chat accuracy.
- [x] Fixed the category badge protruding below the Recent hover preview: hide it during hover/focus and restore it after retraction, while keeping the category icon in the preview label. Recent items share one click/keyboard target. Initial classification now uses the last substantive request when a saved chat ends in an acknowledgement; established icons still survive â€œcontinueâ€. Verified with 17 classifier tests, the sidebar browser regression, syntax checks and the UI scenario at 900/420/320px (zero measured errors or warnings); inspected the motion screenshot. Remaining missing icons can still reflect confidence abstention; their individual causes are not recorded in saved chat data.
- [x] Recent tiles now lead with the chat's project icon (favicon or initials) instead of the provider logo; the provider shows as the tint of the work-icon badge. A chat without a project keeps the logo. Verified in the sidebar browser test (`recent-context.mjs`, `project-rail.mjs`) and screenshots. Requires an IDE reload.
- [x] Fixed startup integration after enabled icons remained invisible: restored runs resolve routing through their manager, the five recent nonempty chats request missing categories on startup or enable, and opening older chats requests their first category. Regression coverage restores a run before routing initialization. Requires an IDE reload for this extension-host fix.
- [x] Categories are now read when a task finishes: 10 s after the chime and last reply, skipped if a new turn began, a turn failed or was stopped, or the task was already read; the 5-minute cooldown and the turn-start trigger are gone. A chat with no category now takes Clef's top pick (only changes of an existing category need 0.70/0.20); that bar was why only 2 of ~446 saved chats had ever received one. Covered by `work-context.test.js` and a `ChatRun` turn-complete check in `recent-context.mjs`. Requires an IDE reload; chats that are already finished get theirs when opened (or among the five newest at startup), not retroactively for older ones.
- [x] Categories are now predicted from your prompt, not read from the finished answer: Clef gets the latest prompt plus a few earlier prompts (no AI replies) and the request goes out the moment the prompt is sent, so the icon updates while the answer is still being written. This replaces the 10 s after-the-chime wait above (`settleMs`, the idle check and `cancel` are gone). Covered by `work-context.test.js` and a `ChatRun.begin` check in `recent-context.mjs`. Requires an IDE reload.
- [x] agy file steps now show what they open: the card said only "View" because newer agy builds send `read_file`/`write_file`/`edit_file` with other parameter names than `view_file`'s `AbsolutePath`. `geminiToolTarget` now takes any path-like parameter (`path`, `file_path`, `DirectoryPath`, `paths`). The real parameter names of the new build are not captured anywhere yet; if a card still shows no target, check the step's parameters in `agy`'s stream. Older saved chats keep their empty cards (the path was never stored).
- [x] 8 non-coding categories (Studying, Notes and minutes, Organizing, Schedule and tasks, Math and numbers, Language, Ideas, Everyday life) are wired in after your rating: icons in `media/context-icons/`, categories in `work-context-categories.json`, the three description tweaks and one classifier sentence applied, and `LIMITS.inputTokens` raised from 1500 to 2000 (about 4 Neurons per call; roughly 250 classifications a day under the 1,000 cap, still free). Offline only: not yet run against the real endpoint with 24 categories, so a live check (`CLANKER_LIVE=1 node ai-chat-panel/test/work-context.live.mjs`, about 100 Neurons) is still open if you want one.
- [x] Manual category selection is available in Manage Chats (Choose work category), with Automatic to resume classification; Settings > General includes the work-context icon switch. Offline classifier and browser checks verified 2026-11-16.

- [x] Expanded automatic topic symbols from 24 to 40 and made all 96 bundled skill icons available in Manage Chats → Choose work category. [Webview verification](ai-chat-panel/test/recent-context.mjs)

**Built 2026-10-29:** offline tests (`work-context.test.js`, `recent-context.mjs`, `context-icons.mjs`) and one live run of `work-context.live.mjs` against the real endpoint: 19/19 synthetic requests picked the right category, 16 cleared the 0.70/0.20 thresholds, none wrongly; 52.6 Neurons in total (about 2.8 per call, so the 1,000/day cap allows roughly 350 classifications). Synthetic prompts only: accuracy on your real chats is unmeasured.

**Done when:** you have run it on real chats for a while and the icons are right often enough to keep it on.

**24-category live check 2026-10-29:** 27/27 synthetic requests chose the expected category, including all eight non-coding categories; 24 cleared confidence thresholds, zero wrong applications. The three abstentions were Writing, Everyday life and a context-dependent Visual design request. Used 106.27 Neurons of the test's 160 cap. All 16 focused unit tests, the 24-icon asset check and the real-rail browser check passed. The live script now covers all 24 categories and exits unsuccessfully on missing results or misclassification.

### 2026-11-24 outside review: what we take from it

An outside reviewer sent a six-pillar roadmap (cross-platform, ACP adapters, worktrees, checkpoints and diff review, background daemon, contributor hardening). Reviewed against the code on 2026-11-24; several of its premises were stale (Linux support, one-click turn undo, loop worktrees and structured Claude and Codex streams already exist), which is task DOCS-01. Decision: take the safety and reliability pieces, then chat worktrees, and skip the platform-expansion and rewrite pieces for now (see Deferred: MAC-01, ACP-01, DAEMON-01, LOOP-04, and the SQLite note). Order below is a suggested sequence, not a release commitment. Estimates are focused working days with AI assistance, including verification.

### DOCS-01 · Say what Clanker already does (first)

The review called Clanker Windows-only, said rolling back a turn "needs manual Git" and called provider handling "stdout scraping". All three are wrong today, so our own pages undersell the product. `site/public/index.html` still lists "Linux and macOS are untested" (Linux is verified on Ubuntu 24.04, see the README Platform paragraph, which sits below the fold). The README never mentions undo turn, auto-verify, `/architect`, per-turn reply cost, the Agents sheet or the cross-vendor `clanker-load-agent` bridge.

- [x] 2026-12-05: hover card on steps. A second on a closed step floats its opened view (code, terminal, diff, pictures, players) instead of the plain tooltip; the next row switches after ~180 ms (`test/tool-hover-ui.mjs`). Not yet on thought folds or the step strip.
- [x] 2026-11-25: inventory written as [docs/capabilities.md](docs/capabilities.md) from the command list, settings, slash commands and `lib/` (the single source the README and site copy from).
- [x] 2026-11-25: site platform line, README platform paragraph and four Windows-only setting descriptions in `ai-chat-panel/package.json` fixed (Windows, Ubuntu 24.04 and Kubuntu verified; macOS untested; only the system-wide hotkey is Windows-only). The Marketplace page text comes from the README at the next release. Not deployed: the site change goes live with `site/deploy.sh`.
- [x] 2026-11-25: "What it already does" added to the README, grouped as listed, linking to docs/capabilities.md.
- [ ] Mirror the list on the site (only its platform line is fixed so far) and re-render the real-UI screenshots for undo and the reply-cost row (`docs/images/`, `node scripts/readme-shots.mjs` rewrites every screenshot, so review that diff). docs/capabilities.md is the one source.
- [ ] Consider the in-product side: Settings > General help or the onboarding (ONBOARD-01) should show the same list, so users find features without reading the README.

**Estimate (AI-assisted):** 2-4 hours (the screenshots dominate).

**Done when:** a first-time reader of the README, the site and the store page can name Clanker's safety, platform and scheduling features without opening the code, and none of the three pages contradicts the others or the code. Re-run the reviewer's checklist against the pages as a test.

### CI-01 · Run the tests on Ubuntu too

Linux support (2026-11-22) has no regression guard: `.github/workflows/ci.yml` runs only on `windows-latest`.

- [x] 2026-11-25: `ci.yml` runs a `windows-latest` and `ubuntu-latest` matrix (`npm run check`, `npm test`); the Windows-only and tool-dependent tests now skip with a reason string. Every `powershell.exe`/`taskkill` call in `lib/` was read and sits behind a `win32` branch.
- [ ] Watch the first pull request's Ubuntu run (it has not run on GitHub yet) and fix whatever a clean runner shows. Locally on Kubuntu 770 of 773 unit tests pass; the 3 failures are `loop-engine` cases that need `npm`, which this PC lacks and a runner has.

**Estimate (AI-assisted):** 1-2 hours, mostly waiting for CI runs. **Done when:** pull requests run both jobs and a Linux-only break turns the check red.

### HOST-01 · Run Clanker in VSRustium and learn from it for the standalone app (2026-12-05)

First pass in [VSRustium evaluation](docs/vsrustium-evaluation.md): the release VSIX installs, activates, registers all 44 commands and creates its webview panel in VSRustium 1.148.0.2 on Linux. The chat UI itself was not seen.

- [ ] Get a readable capture of Clanker's chat and settings in VSRustium (X11 session on Linux, or macOS), and fix what breaks. Yours: needs a session where the window can be captured.
- [ ] Report to upstream: GUI ignores `--user-data-dir`, `--extensions-dir`, `--shared-data-dir`; only the first `--extensionDevelopmentPath` counts; activity-bar icons do not draw.
- [ ] Before copying any code for the standalone app: add the Apache-2.0 and MIT disclosure to [legal-launch-review](docs/legal-launch-review.md) and keep a third-party list.

**Done when:** the three items above are closed or dropped with a reason.

### LINUX-01 · Make Linux the development host (Kubuntu, from 2026-11-24)

The main machine moves from Windows 11 to Kubuntu 26.04 (KDE Plasma 6, Wayland). Linux was only verified on Ubuntu 24.04 GNOME, so Kubuntu is untested. Do this together with CI-01.

- [x] 2026-11-25: `C:/Dev` defaults became `~/dev` on Linux in `scripts/typecheck.mjs` (it now passes `--typeRoots`, so `tsconfig.json` needs no path), `scripts/theme-shots.mjs` (uses `code`, kills the process group instead of `taskkill`) and the three `*-performance.mjs` tests. Not run: `theme-shots.mjs` needs a display and a VS Code launch.
- [x] 2026-11-25: `ai-chat-panel/install-into-antigravity.sh` (wraps `scripts/install-extension.mjs`), `site/deploy.sh`, `router.sh` added; `patch-sidebar-width.ps1` deleted. `voice-router/daemon.ps1` and `start-daemon.bat` stay Windows-only on purpose: it is a tray hotkey app that the in-editor dictation and `scripts/linux/clanker-dictate` replace. `deploy.sh` has not been run (it deploys the live site).
- [x] 2026-11-25: media pause (MPRIS via `busctl`) and capture (`ffmpeg`/`pactl`) were already Linux-ready; verified on this Kubuntu/Wayland desktop with `scripts/linux/system-check.cjs` (clipboard, keep-awake, media pause, tree kill pass; notification toast is sent but cannot be read back without dunst). The dictation hotkey is now a Unix socket per editor window (`lib/dictate-socket.js`, `test/dictate-socket.test.js`) plus `scripts/linux/clanker-dictate` for a KDE shortcut. Not done: binding the shortcut in System Settings (yours), and a real end-to-end dictation (needs your Groq key in Settings > Voice).
- [x] 2026-11-25: `AGENTS.md`, `docs/publishing.md` and `docs/development.md` now describe npm, bash and `~/dev` (Windows kept as a second path). `core.autocrlf` is unset, which on Linux already means no conversion; the `.sh` files are executable and git keeps the bit.
- [ ] Re-add every project in Clanker (stored roots are `C:\Users\...` paths); old chats keep their Windows paths. Yours: it needs the Projects UI and your folders.
- [x] 2026-11-25: `scripts/linux/` holds `system-check.cjs`, `fake-mpris.py`, `vscode-run.sh`, `vscode-dictate.sh` and a README (`clanker-dictate` moved to `ai-chat-panel/lib/` on 2026-11-25 so the package carries it; the extension copies it to `~/.clanker/clanker-dictate`). `vscode-run.sh` and `vscode-dictate.sh` need `xvfb xdotool imagemagick`, which this PC lacks, so they are syntax-checked only.

- [x] 2026-11-25, first days in VS Code on Kubuntu: Antigravity sign-in no longer assumes the Antigravity IDE. "Sign in" opens a setup terminal with bare `agy`, presses Enter on its "Google OAuth" menu so the browser opens, watches `agy models` and closes the terminal once the account works (`autoSelectLogin`, `watchSignIn` in `lib/providers/gemini.js`, `CliAccounts.autoSelectLogin`). The Linux install line for `agy` (`antigravity.google/cli/install.sh`) is wired in. Covered by `cli-accounts.test.js`, `auth-gate.test.js`, `auth-hold-ui.mjs`; not yet run end to end with a real browser sign-in.
- [x] 2026-11-25: the VS Code install is now a link (`node scripts/install-extension.mjs vscode --link`), not a stale `.vsix` copy; reload the window after code changes.
- [x] 2026-11-25: opening a chat. Long tool outputs now arrive as a 1,200-character preview and the full text is fetched when the card is opened (`requestToolOutput`/`toolOutput`, `test/tool-output-lazy.mjs`). The Codex title repair re-parsed every saved Codex chat on each start and logged 22 "no rollout found" warnings for threads that only exist on the old PC; it now remembers settled names in `codex-thread-titles.json`. The browser's harmless ResizeObserver note is no longer logged as an error. Opens slower than 150 ms are logged as `chat open` with the split. A headless render of this 144-record chat took about 230 ms, so the remaining cost is unmeasured in the real window: if it is still slow, read that log line first.
- [ ] Known on this host: no system Node/npm (only the ChatGPT app's bundled Node), so three `loop-engine.test.js` cases that need `npm` fail; `chat-performance.mjs` times out at its scroll wait on Linux (same before and after these changes). Clanker-spawned shells inherit `GIT_CONFIG_COUNT=10` without `GIT_CONFIG_VALUE_0` from the launching app, which makes every `git` call fail there; unset it, and check where VS Code is launched from.

**Estimate (AI-assisted):** 3-5 hours plus checking each item on KDE. **Done when:** a fresh clone under `~/dev` passes `npm run check` and `npm test`, and voice, notifications, clipboard and keep-awake are checked on Plasma.

### GEMINI-01 · Show what Gemini is doing (2026-11-25)

Gemini's headless stream says a tool step started and ended, nothing more, so its cards had no result and `ManageTask` showed a bare conversation id. agy keeps the rest on disk under `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/` (`steps/<n>/output.txt`, `tasks/task-<n>.log`, `logs/transcript_full.jsonl`).

- [x] Finished Gemini cards carry the step's result (`lib/agy-step-output.js`, `StreamEngine#enrichAgyStep`), like Claude and Codex cards.
- [x] `ManageTask` names its task: "kill Run the enroll tool (task-262)", from the call's own summary or the command that started the background task, else the first line of its log.
- [x] Each call's own one-line `toolSummary` is the row of a shell card ("Hash release artifacts and check pam-auth-update flags"); the command is the first line inside.
- [x] Checked against a real conversation's files on this machine; `test/agy-step-output.test.js`, `test/gemini-tool-cards.mjs`.
- [x] 2026-11-25: newer agy calls its file tool `write_file` (`Path`, `Content`) and `edit_file` (`Path`, `Target`, `Replacement`); both were unmapped, so they showed the clock icon, no diff and no way to open the file. They are edit cards now, old chats too.
- Not plan files: agy 1.5 writes no `task.md`/`implementation_plan.md` (the old IDE did). Its plan is the `update_steps` call, already a checklist card.
- [ ] Not built: a live tail of a running background task's log on its card (the file is there; the card would need polling), and reading these files for the stream's `ACTIVE` state of a long `run_command`. Not seen in the live IDE: reload the window and run a Gemini turn.

### THOUGHT-01 · Thought process cards (2026-11-25)

- [x] Thoughts open from the first word and render as gray text under a brain icon in Clanker. Live text aligns with the reply. Tool calls leave the current thought open, and `update_steps` checklists stay open until a newer checklist arrives. Completed tools between thoughts and checklists bundle into `N steps` rows. When a reply arrives or the turn finishes, thoughts and tool steps collapse into summaries while the latest checklist stays visible. Covered by `test/thought-cards.mjs` and the `gemini-thought-bundling` and `gemini-update-steps` UI scenarios.
- [x] 2026-12-06: Thoughts are persisted cleanly as `{ role: 'thought', text, offset, startedAt, durationMs, done, interrupted?, truncated? }` (`lib/turn-record.js`, `types/chat.d.ts`, `lib/chat-store.js`, `lib/chat-find.js`, `lib/notify.js`, `lib/headless-runner.js`, `extension.js`, `media/main.js`, `media/style.css`). Thoughts are capped at 16 KiB (12 KiB head + 4 KiB tail), skipped in briefings/checkpoints/export/summaries/model lists, searchable in `Ctrl+F` unless Replies-only is on, and restore collapsed with deferred Markdown hydration on first expand (plus copy button & truncation notice). Also fixed three latent role-filter slices (`extension.js` `chooseAutoModel`/`checkTyping`, `media/main.js` `restoreChat`). Verified with `test/thought-persistence.test.js`, `test/thought-cards.mjs`, `test/thought-restore-ui.mjs`, and dark/light renders; needs a window reload for live turns.

### TOOLS-01 · Failed tool steps stay folded (2026-11-25)

- [x] Codex web cards show queries and page URLs supplied at completion, retain them in chat history, and list batched queries when expanded.
- [x] A failed tool step no longer opens by itself; its row still turns red and says Failed, and one click shows the error. Setting `aiChatPanel.openFailedToolCards` (default off), switch "Open failed steps" in Chat Settings > General, applied live to open windows. `test/failed-tool-cards.mjs`.

### REACT-01 · Agent emoji reactions on prompts (2026-12-04)

- [x] Claude can react to a prompt with one emoji, shown as a tapback on the user bubble and saved on the message (`user.reaction`). Clanker gives interactive Claude runs a built-in one-tool MCP server (`lib/reaction-mcp.js`, `--mcp-config` plus `--allowedTools mcp__clanker__react`), and any tool ending in `__react`/`__add_reaction` becomes a `reaction` event instead of a tool row (`lib/stream-engine.js`). Setting `aiChatPanel.promptReactions` (on by default). Covered by `reaction-mcp.test.js` and `prompt-reaction-ui.mjs`. Open: not yet run against the live Claude CLI (how often Claude chooses to react is up to the model); Codex, Antigravity and Copilot have no reaction tool yet.

### MODELS-01 · Shared system prompt toggle & skills overview (2026-11-27)

- [x] Shared Clanker Controller system prompt (`aiChatPanel.systemPromptEnabled`, on by default; `aiChatPanel.systemPrompt` optional override) sent to every model (chat turns, scheduled watchdog, headless runner), with a built-in default instructing tightly cropped inline screenshots for visual changes, path links, and concise replies. Configurable in Chat Settings > Models.
- [x] Skills overview in Chat Settings > Models (`lib/skills-catalog.js`, `media/settings.js`, `media/settings.css`): scans global, workspace, bundled, and provider-specific skill folders (`claude`, `codex`, `gemini`, `copilot`) plus optional `providers`/`models` frontmatter, groups skills into Global, Model-specific, and Provider-specific sections, shows exact call syntax per provider, and supports search, filtering, copy, open file, and one-click Use in chat. Verified with `model-prompts.test.js`, `skills-catalog.test.js`, `models-settings-ui.mjs`, `settings-search.mjs`, and `settings-models` UI harness. Requires an editor reload.
- [x] 2026-12-02: Provider accounts: the default account (the CLI's own sign-in) can be removed from the list while another is left, and the first one left becomes active (`defaultHidden` in `lib/provider-accounts.js`). **Sign out** shows next to Rename when the chosen account is signed in, **Sign in** when it is not, and right-click on an account pill opens Use / Rename / Sign out / Remove (`media/settings.js`). Sign-out is the CLI's own: `codex logout`, `grok logout`, `claude auth logout`, deleting an added Antigravity profile's file token, or typing `/logout` into `agy`/`copilot` in a terminal when the token is in the system keyring (`CliAccounts.signOut`, provider `logout`). Covered by `provider-accounts.test.js`, `cli-accounts.test.js`, `provider-accounts-ui.mjs`. Not yet run against the real CLIs: the terminal `/logout` for the keyring sign-in (Antigravity default, Copilot) needs a live check, and signing out the Antigravity default also signs out plain `agy` on this computer.
- [x] 2026-12-02: Hovering an account pill shows who it is signed in as (`lib/account-identity.js`: agy's token file, or the newest "authenticated successfully as" log line for the keyring sign-in; Codex `id_token` email; Copilot `lastLoggedInUser`; Grok `auth.json` email). Pills signed in to the same account turn amber with "Same account as …". A sign-in made in Clanker that lands on an account already listed is undone (`ProviderAccounts.duplicateSignIn`, `turnAwayDuplicates` in `extension.js`): a new account is removed again and the previous one comes back, Sign in on an existing one signs it out, and the card plus a warning say "Account already exists". Not yet run with a real second sign-in.
- [x] 2026-12-02: **Show usage** in an account's right-click menu reads what is left on that account without switching (`lib/account-usage.js`, popover in `media/settings.js`): the active account through the usage-ring readers, another Antigravity profile through a one-off `agy --hub` under its own HOME that is stopped once it answers (`readQuotaOnce` in `lib/antigravity-quota.js`, Linux), Codex through its app server with that `CODEX_HOME`, Copilot with that login's own `gh` token. No second sign-in and no token refresh is forced; checked live on another Antigravity profile (1.3 s, token file unchanged). Open: Windows has no own hub, so a non-selected Antigravity account there only works for the default when the IDE is running; Codex and Copilot non-selected reads not yet run live.
- [x] Multi-account support for ToS-permitted providers (`lib/provider-accounts.js`, `lib/gemini-accounts.js`, `extension.js`, `media/settings.js`): manual account add/switch/rename/remove for Antigravity, Codex (`CODEX_HOME`), and GitHub Copilot (`COPILOT_HOME`), with isolated credentials/quotas and shared rules/skills; Claude Code stays single-account per Anthropic ToS. Added **Switch Provider Account** command. Verified with `provider-accounts.test.js`, `gemini-accounts.test.js`, `provider-accounts-ui.mjs`, and `settings-gemini-*` UI scenarios. Requires an editor reload.

### FIND-01 · Search within a chat (2026-11-26)

- [x] PDF-style Find in chat (`Ctrl+F` / `F3`, or the Search button in Clanker's sidebar rail, and Clanker's editor topbar): `lib/chat-find.js`, `media/chat-find.js`, `lib/chat-history.js`, `extension.js`, `media/main.js`, `media/style.css`.
- [x] Typing matches loaded turns immediately while the host scans the full stored chat (cached normalised plain text per message, skipping hidden compaction turns). Matches paint via the CSS Custom Highlight API only within one viewport of the visible area so no messages re-render.
- [x] Jumping to a match in unloaded history fetches only a small turn window around the target (`historyWindow`) instead of loading the entire stretch, leaving any skipped range as a lazy `.history-gap` divider that loads a page on click or scroll (forward or backward via `historyPageForward`/`historyPage`). Measured on the 2,918-record (88-turn) chat: jumping to turn 0 dropped from 8,485 KB / 88 rendered turns / 43 MB heap to 219 KB / 8 rendered turns / 13 MB heap, with 0.6 ms median synchronous stepping.
- [x] Verified with `test/chat-find.test.js` (5/5), `test/chat-find.mjs` (including header-clearance and gap-splitting checks), `test/popout-header.mjs`, `npm run check`, `npm test` (994/997 pass, 2 skipped, 1 pre-existing `auto-router` failure), and visual inspection in Clanker (sidebar dark, editor light). Not yet seen in the live IDE: reload the window to load the extension-host handler.

### MEM-01 · Keep VS Code alive when memory runs out (2026-11-26)

On 2026-11-26 at 01:08 RAM and the 512 MB swap ran out; the kernel OOM-killed VS Code's Pylance server (3.5 GB) and systemd, whose default `OOMPolicy` is `stop`, then stopped VS Code's whole app scope with every queued prompt (journal: `app-code-466155.scope: Failed with result 'oom-kill'`).

- [x] `lib/oom-guard.js`, on by default (`aiChatPanel.oomGuard`), Linux only, no root: writes `OOMPolicy=continue` drop-ins for `app-code-*.scope` and `app-code@*.service` (plus the editor's own unit when it was started another way, under `$XDG_RUNTIME_DIR`); puts VS Code and the CLIs at the lowest `oom_score_adj` the user may set (100 here) and language servers at 500 so they go first inside VS Code; while prompts run, wait or are scheduled, raises launched desktop apps (`app.slice/app-*`: ChatGPT, Bitwarden, browsers; never Plasma, terminals, editors or user services) to 1000 and restores them afterwards. Idle warm agy sessions close when memory is short (`StreamEngine.releaseIdleWarm`), and a queued or scheduled prompt waits up to 10 minutes while less than max(700 MB, 5% of RAM) is available. Verified: a matching test scope whose allocator the kernel OOM-killed kept its other process running; under the default policy the scope failed with `oom-kill`. The drop-ins are live on this machine and the running VS Code scope reports `OOMPolicy=continue`. `test/oom-guard.test.js`, `agy-wrapper.test.js`.
- [ ] Not root-free, so not done: more swap or zram (the 512 MB swapfile filled), and earlyoom with `--avoid` for VS Code, which would act before the kernel does. The kernel can still pick VS Code when nothing else is left to free.
- [ ] Pylance remains a large resident process in the 28-folder workspace. Disabled workspace indexing on 2026-12-04. Measure a fresh editor session to establish the savings.
- [x] Work-context startup skips opening recent chats with a saved icon. Use their summary metadata so a closed chat does not retain its full history for an icon it already has.

### UI-MIN-01 · Minimal appearance mode (2026-11-25)

- [x] 2026-12-05: Halo, the second look built from the minimal-appearance mockups, is removed: `aiChatPanel.appearance`, the Settings > Appearance > Look row, `media/halo.css` and `halo.js`, the `halo-*` UI scenarios, the Halo mockup and its docs. Clanker is the only look. Quiet and Ledger stay static mockups in `docs/plans/minimal-appearance`.

### UI-06 · Sidebar hover labels that merge out of the sidebar (prototype for 0.3.1, 2026-12-05)

Built (2026-12-05): a hover label that reaches past the sidebar divider is fused to it by two concave fillets, like a dock bud. They spring out of the divider on hover and drop back quicker when it ends. Code: `drawNeck` in `ai-chat-panel/media/liquid-glass.js` (inside the existing `drawRail` loop, no new animation system), `.rail-neck` in `launcher.css`. Needs a window reload. Opt out with `localStorage['clanker.railNeck'] = 'off'`.

- [x] Reuses the dock's emerge spring (`cubic-bezier(0.34, 1.36, 0.64, 1)`, 300ms) and the label's own fill, rim and glass.
- [x] Division line: kept the hairline and fuse the label to it; there is no extra neck at rest, so the compact rail stays uncrowded. Labels that stay inside a widened rail show no fillets.
- [x] Recent, usage, queue and project labels all get it (they share the `drawRail` selector). Pointer hover only: keyboard focus, high contrast and reduced transparency keep the plain pill; reduced motion shows the fillets without the spring.
- [x] Checked at 760, 420 and 320 px, dark and light (`ai-chat-panel/test/rail-neck.mjs`, pictures in `out/ui-review/rail-neck/`). `rail-resize.mjs` and `sidebar-refresh.mjs` still pass.
- [ ] Live check in the editor after a reload, then decide: adopt (add a section to `docs/dynamic-island-composer-spec.md`) or drop with a reason.
- [ ] `project-rail.mjs` fails on a cost assertion (`$0, $0` vs `$0`), before and after this change. Unrelated; needs its own fix.

**Done when:** adopted (spec updated) or dropped with a reason noted here.

### UI-05 · Overlap sweep, 2026-11-25

- [x] The sidebar starts as the original 58px vertical dock. Drag its left edge to grow the usage rings and, from 148px, show project, folder and chat names with indent guides. The width follows the drag and returns to the saved preference after the IDE pane has more room. Double-click the divider to reset, use ←/→ to resize, or push it nearly shut to hide it. Browser coverage in `rail-resize.mjs`, `rail-nested-folders.mjs` and `rail-project-tree.mjs`. Requires a window reload.
- [ ] Refresh `rail-glide.mjs` and `chat-folders-ui.mjs` fixtures that still target the former Recent list.
- [x] Project folders nest to any depth (`parentId` in `lib/project-folders.js`, loops refused, 12-level safety cap). In the sidebar any number of folders open at once like the VS Code Explorer: the rail shows chevron rows with indent guides; ←/→ close/open and step to the parent. Drag a folder onto a folder to nest it (or onto empty rail space for the top level; see the pointer drag entry below), or use the right-click menu (New subfolder, Move into…, Move out to top level); deleting a folder lifts its contents one level; a waiting/running chat rolls up through every level. All projects shows subfolders as indented sections with a Location picker in the folder editor. Verified with `project-folders.test.js` and `rail-nested-folders.mjs` (dark/light). Requires a window reload. `project-rail.mjs` still fails on an unrelated cost-text assertion.

- [x] 2026-12-06: Sidebar drag and drop for projects and folders is pointer-driven (`media/rail-drag.js`) instead of HTML5 drag. The lifted tile rides beside the pointer with a caption that says what releasing does ("Move into Homework", "Move out of Homework", "Hold to make a folder"), and the target swells with an accent rim. A project now leaves its folder when dropped on that folder's header, on a top-level project, or on empty rail (the folder group used to swallow those drops). A new folder needs a ~0.5 s hold on another project, so quick drops no longer make folders by accident. A closed folder springs open after the same hold. A drag that leaves a folder with one project or none dissolves it (`dissolveIfLonely` in `lib/project-folders.js`; pinned folders and folders with subfolders stay), and the caption says so first. Every drop shows an Undo pill (Ctrl/Cmd+Z works too) that restores the folders exactly (`restoreProjectFolders`). Escape cancels. The rail auto-scrolls in its faded edges. Verified with `test/rail-drag.mjs` (dark/light), `rail-nested-folders.mjs` and `project-folders.test.js`. Requires a window reload.
- [x] 2026-12-06: Chats under a project can now be dragged onto another project (or moved via the right-click **Move to project…** menu) via `ChatWindowManager.moveChatToProject` / `undoChatProjectMove` (`extension.js`, `media/rail-drag.js`, `media/main.js`, `media/launcher.js`, `media/launcher.css`). Moves are atomic across a chat's fork family, enforce guardrails (refusing running/waiting turns, active worktrees, scheduled prompts, or active other-window locks with clear `blocked` drag captions), copy message/draft/queued attachments non-destructively into the destination project, reset native CLI sessions (`sessions = {}`, `codexSync = null`), pause non-empty queues, mark old-repo undo records spent, and offer a host-owned Undo toast restoring exact state while untouched. Verified with `test/turn-queue.test.js` and `test/rail-chat-drag.mjs` (dark/light); needs a window reload to try live.
- [x] Optional chat folders in Manage Chats and the sidebar Recent rail (`lib/chat-folders.js`, `aiChatPanel.chatFolders` switch in Settings > General): create folders, bundle or drag chats in/out, pin/rename/delete folders (keeping chats), and expand iOS-style 2×2 folder tiles to the top of Recent with all member chats listed below. Verified with `chat-folders.test.js`, `chat-folders-ui.mjs`, `chat-pins.mjs`, `history-filter.mjs`, `rail-glide.mjs`, and `chat-folders-manage`/`chat-folders-rail` UI scenarios in dark and light themes.

- [x] Local Atlas Compare pairs with a chat to show its Composer catalog and stream. Fixed the empty worktree picker and added native Claude plugin/MCP inventory and management. [Usage and capability guide](docs/milestone-zero/providers/composer-capabilities.md).
- [x] Chat attachment previews tile by aspect ratio alongside audio and CAD controls. Adjacent Markdown photos share a row across blank lines.
- [x] Refresh cached SVGs in chat cards and open previews after edits to the same file path, including atomic saves. [Webview check](ai-chat-panel/test/svg-preview-refresh.mjs)
- [x] Prefetch inline previews farther ahead in the transcript. Read image header dimensions before decoding and keep the visible loading frame stable when content arrives.
- [x] Inline file references use muted blue text with their existing icons and keyboard support. Composer attachment and mention controls keep their distinct styling.

- [x] Copilot's usage ring: the "Month" label ran into its bar and a stray "7d" row showed, because `.ring-row { display: grid }` beat the `hidden` attribute. Fixed (`.ring-row[hidden]`, a wider name column for Copilot); `test/rail-copilot.mjs` fails without the fix.
- [ ] Not confirmed or left: `node ai-chat-panel/test/ui-tester/run.mjs` crashed part-way on this host (a `page.goto` timeout in the Loops scenarios, which cannot be set up from the editor layout). From the states that ran: the settings search bar floats over scrolled rows by design (the covered-control findings are the scenario scrolling a row under it); `message-dock-hover` is the known attachment-chip overlap (UI-04); `queue-strip-dense` at 320 px reports the Move-down buttons overlapping the composer, not yet checked by eye; the queue Move buttons are 22x14 px targets (info only); `chat-paged-history` "unnamed" summaries are text the probe cannot read inside content-visibility turns.

### CONTEXT-02 · A false "Context shrank" divider on Gemini (2026-11-25)

- [x] Context handoff divider shows the previous and newly routed models at detail levels 4 and 5 and restores with chat history.

- [x] Current harnesses manage their own compaction thresholds. Clanker keeps its automatic checkpoint fallback for harnesses without active native auto-compaction and removes the composer warning and manual `/compact` entry points. The Thinking meter and history dividers remain available.

- [x] A Gemini chat at 153k was told it had "shrunk to 4k" and then climbed to 190k. agy saves a model call's usage in stages, so a read between them weighed only the fresh input and output (3,375 + 346 = 3.7k). `StreamEngine#emitAgyContext` now believes a fall of more than half only when a second read agrees (a real compaction stays low, a half-saved row fills in), and the stream's fresh-only usage no longer stands in for the gauge while agy's record is readable. Real compactions on this machine (511k to 16k, at agy's 512k budget) still show the divider, one read later. `test/context-tracking.test.js`.
- [ ] Not seen in the live IDE. agy also writes a CHECKPOINT step ("Resuming from a compaction") when it really compacts; a divider driven by that step would not depend on the gauge at all.

### RAIL-01 · Every usage ring "Not available" after a starved check (2026-11-25)

- [x] A spent weekly allowance empties its own pool’s 5h sidebar ring and shows the weekly reset. Hover still shows the provider’s 5h reading. Weekly-only Antigravity pools appear as 7d.
- [x] Antigravity keeps its last known sign-in when `agy models` fails without an explicit login error. Clanker retries the check.

All four rings showed "Not available" at once on a machine with 412 MB free, a full 512 MB swap and a load of 31 (the kernel's OOM killer had already ended VS Code once, at 12:48, 3.5 GB). The CLI status checks (`claude auth status`, `agy models`, ...) have an 8 s timeout; when a starved machine could not answer in time the check read as "not signed in", and the next check was up to 30 minutes away.

- [x] A check that timed out, was killed or could not spawn for want of memory (`timedOut`, `signal`, `ENOMEM`/`EAGAIN` from `runCli`) is inconclusive: the known state stays, no ring turns red, and `CliAccounts` asks again after 15 s, 45 s, 2 min, then every 5 min until every CLI gives a real answer. `test/cli-accounts.test.js`.
- [ ] Not seen in the live IDE: reload the window to load it. Underneath it all is memory: Pylance held 3.3 GB and the swap is only 512 MB (zram or a larger swapfile would give the kernel room before it kills things). A background daemon would not have prevented this (the checks gave a wrong answer, they were not lost); it would only help the runner survive when the editor itself is killed.

### PROVIDER-02 · Provider contract tests against recorded CLI output

Upstream CLI releases can change flags or event shapes overnight; today only hand-written fakes guard this.

- [ ] **Yours: record the fixtures.** For each provider (Claude, Codex, Antigravity, Copilot) record real, anonymized output from a short turn per CLI version (text turn, tool call, error, rate limit, sign-out) as fixtures under `ai-chat-panel/test/fixtures/providers/<provider>/<version>/`. Redact tokens, paths and account names; never commit transcripts of real chats.
- [x] 2026-11-25: `test/provider-fixtures.test.js` replays every `fixtures/providers/<provider>/<version>/<case>.jsonl` through the stream engine against a golden `.expected.json` (`UPDATE_FIXTURES=1` writes it), and fails a fixture that holds a home path, email or token. It skips with a reason until recordings exist; the recording steps are in `fixtures/providers/README.md`. Self-tested with a throwaway fixture.
- [x] 2026-11-25: `.github/workflows/cli-drift.yml` (Mondays, plus manual) installs the latest Claude Code and Codex, runs `scripts/verify-cli-flags.mjs` (flags listed in `test/fixtures/provider-flags.json`, only `--version` and `--help`) and opens or updates an issue on drift. Locally it passes for claude 2.1.325, codex 0.171 and agy 1.5.16 (`npm run verify:cli-flags`). Not run on GitHub yet; `agy` and Copilot are checked on a dev machine only.
- [x] 2026-11-25: a CLI that ends with no reply and printed lines Clanker doesn't recognise now says so (signed out or changed format, update the CLI and Clanker, open Show Logs) instead of an empty reply (`lib/provider-health.js`, `test/provider-health.test.js`). It doesn't yet link the sign-in action: the existing auth gate still handles the signed-out messages the CLIs print themselves.

**Estimate (AI-assisted):** 0.5-1 day including the weekly job. Recording real CLI output needs your logins and a few real prompts, so that part is yours. **Done when:** a CLI flag or event rename fails a named fixture test or the weekly job, and one broken provider never stops the others.

### DIFF-01 · Show what a turn changed, and open it as a diff

One-click undo exists (`lib/turn-undo.js`, snapshots from `git stash create` in `stream-engine.js`). What's missing is seeing the change before deciding.

- [x] 2026-11-25: after a turn that changed files, a collapsible "N files changed +A −D" line sits under the reply's actions, per repo, computed from the pre-turn snapshot (`lib/turn-diff.js`, `media/main.js` `turnDiffList`). Rendered in dark and light (`test/turn-diff-ui.mjs`, `SHOT_DIR=` saves pictures); not yet seen in the live editor.
- [x] 2026-11-25: clicking a file runs `vscode.diff` with the snapshot copy on the left through a `clanker-snapshot:` document provider; created files have an empty left side, deleted ones an empty right side (`ChatWindowHost.openTurnDiff`, `test/turn-diff-host.test.js`). The page sends only a list index; the host rebuilds the paths from the turn's own record.
- [x] 2026-11-25: it reads `planUndo`'s set, so the list and undo always agree (tested), and shows nothing when git pruned the snapshot. Not covered: a file that was untracked before the turn and edited by it (undo ignores it too).
- [x] 2026-12-06: Inline diff line review comments (`lib/turn-diff.js`, `extension.js`, `package.json`, `media/main.js`, `media/style.css`): expanded turn hunks render numbered 3-column rows (`[gutter +] [sign] [code]`) with click / Shift+click range selection, keyboard arrow navigation, `"Show all N lines"` expansion, and a compact inline comment editor that stages `diff-review` chips (cap raised to 20, dynamic backtick fences, note placed before diff, pure-deletion `old L.. (removed)` labels, sendable with empty composer text, and automatic `"Reverted"` stale badge if the hunk is reverted). Also registered editor diff context-menu command `aiChatPanel.commentDiffLines`. Verified with `test/turn-diff.test.js`, `test/turn-diff-host.test.js`, `test/turn-diff-ui.mjs`, and `test/turn-diff-review-ui.mjs` (dark/light); needs a window reload for live editor diff testing.

**Estimate (AI-assisted):** 3-6 hours including the rendered light and dark check. **Done when:** a turn that edits, creates and deletes files lists all three, each opens a correct diff, and undo still restores exactly the same set. Keep Liquid Glass styling.

### WORKTREE-01 · Optional git worktree per chat

The loop engine already creates a worktree per fix (`lib/loop-workspace.js`); chats couldn't, so two agents on one repo overwrote each other.

**Status 2026-11-25: built and tested; not yet tried in the live editor.** Git side: `ai-chat-panel/lib/chat-worktree.js` (creates `clanker/<slug>` worktrees under `~/.clanker/worktrees/<repo>/`, outside the repo and refused inside Nextcloud/OneDrive; `.env`, `.env.local`, `node_modules` linked and kept out of `git add -A`; refuses submodules; warns about uncommitted work in the base; status, changes against base, list, prune, safe remove). Chat side: the chat keeps `chat.worktree`, and `ProjectRegistry.context(id, { worktree })` is the one place that turns it into the working root (`workspaceDir`; `projectRoot` stays the project), used by turns, the queue, the editor's scheduler, the headless runner, the project terminal and the cached run check. `/worktree new | status | diff | open | remove [--force]` (`ChatWindowHost.worktreeCommand`), a chip beside the project (branch and uncommitted count, menu on click), the hint when a second chat starts in a repo that already has a running one, and clean-up on delete chat (a dirty tree stays, with a message). Tests: `test/chat-worktree.test.js` (13, real repos, two worktrees editing one file), `test/worktree-chat.test.js` (6, real chat manager and git: new, queued turn cwd, refusals, remove dirty and clean, delete chat, hint, chip state), `test/projects.test.js`, two cases in `test/headless-runner.test.js`, and `test/worktree-ui.mjs` (chip in tab and rail, dark and light).

- [x] An opt-in worktree for a chat (`/worktree new`) with ignored essentials linked, not copied. A start-of-chat checkbox was not added; the command and the hint do the job without more composer UI.
- [x] The chat's project root stays explicit: the worktree path is the working root for every queued and scheduled turn, and the project stays its parent. The agent's old session is dropped (it belongs to the other folder) and the next turn is briefed with the chat.
- [x] Chip with branch and dirty count; open in new window, show changes against base (as diffs through the DIFF-01 snapshot provider), remove. Merge and cherry-pick stay in git.
- [x] Single-root chat stays the default; a hint appears once when another chat is running in the same project.
- [x] Clean-up on delete chat; the record is part of the chat, so it survives restarts and recovery. A worktree folder deleted by hand shows as "worktree missing" and blocks sending with a clear message until `/worktree remove`.
- [ ] Try it in the live editor: `/worktree new` in a real chat, run a turn, `/worktree diff`, `/worktree remove`; also the chip's menu (a native quick pick, not covered by tests).
- [ ] Not done: no worktree for a chat that has no project folder (planning projects); the chip's dirty count refreshes after a turn and when the chat opens, not while a turn is writing; `git worktree` entries made by hand are not adopted.

**Done when:** two chats edit the same file in one repo at once with no overwrites or index-lock errors (covered at the git level), and either worktree can be diffed or removed from the UI without leaving a stale `git worktree` entry (covered through the chat manager; the live click-through is open).

### SCHED-01 · Headless runner for due scheduled turns

Scheduled prompts and quota-reset continuations used to fire only while the IDE was open (`scheduler-queue.js`). A full daemon is out of scope (DAEMON-01); a small runner covers the 2 a.m. case.

**Status 2026-11-25: built and tested with a fake CLI; not yet run in the live editor, and not left running overnight.** `lib/headless-runner.js` reads the same disk-backed queue and chat store, runs each due task through the real `StreamEngine` in the chat's project root (resuming the chat's own agent session, or briefing it when it has none), and writes the reply into the chat (a new "Scheduled: ..." chat for a task without one), then marks the task and shows a desktop notification (`notify.js`, which works without the editor). `lib/runner-lock.js`: every editor window writes `ide.<pid>.lock`, and the runner exits at once while one is fresh; the runner holds `runner.lock` (exclusive create, heartbeat, dead or silent holders are taken over); the editor's queue refuses to load while it is held and the watchdog reloads the file afterwards. `lib/run-due-cli.js` is the entry (`~/.clanker/clanker-run-due.js`, rewritten at each editor start, with the settings the runner cannot read from VS Code in `~/.clanker/runner.json`). `lib/runner-service.js` installs the timer (systemd `--user` every 5 minutes, or a Task Scheduler task) only from the Command Palette entry *Run Scheduled Prompts While the Editor Is Closed*, and removes it. Tests: `test/headless-runner.test.js` (11 cases on a temp session folder: reply in chat, resume, editor open, two runners at once, dead lock, not due, no quota, CLI removed, failing turn, missing project, busy chat) and `test/runner-service.test.js`.

- [x] `clanker-run-due` entry that runs due turns in the chat's explicit project root and writes the result into the chat store.
- [x] Runner lock and editor presence coordinate dispatch. Two-process tests cover a former runner waking before dispatch or during a turn after takeover.
- [x] Opt-in registration with Task Scheduler (Windows) and `systemd --user` (Linux); nothing is installed silently. (Windows path only unit-tested with a fake `schtasks`.)
- [x] OS notification when a headless turn ends. Telegram is not wired: its token lives in the editor's secret storage, which a process without the editor cannot read.
- [x] 2026-11-28: M0 pilot covers reopening the editor during the first of two scheduled turns. The real watchdog picks up the second in the same chat, worktree and provider session. Disabling its queue reload reproduces a duplicate dispatch in the [offline test](ai-chat-panel/test/turn-queue.test.js).
- [ ] Try it for real once: reload the editor, run the Command Palette entry, close the editor, schedule a prompt a few minutes ahead and check `journalctl --user -u clanker-run-due` and the chat afterwards.
- [x] Applied the [closed-editor scheduling rules](docs/milestone-zero/scheduling/queued-and-repeating-prompts.md#closed-editor-scheduling-rules) to paused, waiting and deleted chats, early resets, handoff context and reply recovery. The runner yields if the editor opens during a quota read.
- [x] The chat queue shows Pause for scheduled prompts before they are due, including Continue at quota reset. Resume dispatches eligible prompts in queue order.
- [x] 2026-11-28: Done and cancelled prompts stay finished after storage cleanup removes their staged files, and a new limit puts an interrupted **Continue** back to pending instead of reporting it as scheduled.
- [ ] Confirm installed timer delivery and real provider shutdown on Linux and Windows.
- [ ] Verify closed-editor behavior with the installed timer. A newly raised approval or question stops the turn. Staged attachments are passed to the runner, and the editor's sign-in prompt requires the editor. Test reopening while the queue is still owned by the runner.

**Done when:** with the IDE closed, a prompt scheduled for a quota reset runs on time, appears in the chat after reopening, and never runs twice. Test with fake CLIs, not real prompts. The first half is covered by the tests above; the live run is the open item.

### VOICE-01 · Dictation per chat, a working and configurable hotkey
- [x] Keep local media paused until the microphone recorder closes so resumed playback cannot enter the dictation tail.
- [x] Trim the tail of short and long dictations with local Silero or the quiet-audio fallback. Keep the recovered WAV and provide a raw transcription comparison script.
- [x] Add an offline comparison of the existing tail trim, target-speaker verification, and VoxLock extraction. Keep the original audio as a baseline for recovery.
- [ ] Compare Turbo and Large v3 on the same consented room recordings. Evaluate speaker filters on those recordings for background leakage, lost final words, missed speech, and latency before adding an opt-in F9 mode.


Plan: [dictation focus, hotkey and desktop apps](docs/plans/dictation-focus-hotkey-and-desktop-apps.md). Researched 2026-11-25; the animation part is built, the hotkey part is not.

- [x] Recording and transcribing animate **only the chat that receives the text** (2026-11-25, uncommitted; reload the window). Other chats are told `idle`; the mirror echo is gone. A click on the mic of another chat only moves the animation there and does not stop the recording. `test/voice-targets.mjs` rewritten. Not yet tried in the live editor.
- [x] F9 works in the editor on every platform (2026-11-25, uncommitted; reload the window): the command `aiChatPanel.dictateToggle` is bound to F9 when no text editor has focus (F9 stays Toggle Breakpoint while typing in an editor); rebindable in Keyboard Shortcuts. `test/dictate-command.test.js`. Not yet tried in the live editor.
- [x] 2026-12-06: KDE/GNOME global shortcut support via XDG `org.freedesktop.portal.GlobalShortcuts` (`lib/clanker-shortcuts.py`, `lib/linux-portal-shortcuts.js`, `lib/dictate-socket.js`, `lib/hotkey-dispatch.js`, `extension.js`) with single-instance lock, `dev.clanker.Controller.desktop` registration, `down portal` / `up portal` hold support, 250 ms cross-source dedupe, and clean fallback to `~/.clanker/clanker-dictate`. Verified with `test/voice-hotkey-diagnostics.test.js`, `test/dictate-socket.test.js`, `test/dictate-command.test.js`; needs a live Plasma/GNOME reload to verify real portal activation end to end.
- [x] 2026-12-06: Settings > Voice hotkey diagnostics & live probe (`media/voice-hotkey.js`, `lib/hotkey-conflicts.js`, `lib/hotkey-dispatch.js`, `media/settings.js`, `media/settings.css`): works on all platforms with instant `classify()` feedback, conflict scanner (user `keybindings.json` with `-command` removals, installed extensions, VS Code defaults, OS reserved combos, and KDE `~/.config/kglobalshortcutsrc` plus an explicit unchecked-sources note), and a 15 s **Test** probe showing which delivery layer fired without triggering recording. Verified with `test/voice-hotkey-diagnostics.test.js` and `test/voice-hotkey-ui.mjs` (dark 780 px & light 380 px).

### DESKTOP-01 · Desktop apps vs CLIs, and the Codex re-login

Findings in the same plan: the CLIs expose the same engine as the apps (Codex shares the app-server), so no capability is app-only except computer use and cloud tasks. The re-login is a shared `~/.codex/auth.json` with rotating refresh tokens and several refreshing processes (the ChatGPT app runs its own app-server here).

- [ ] Show one clear message when Codex says the refresh token was revoked, and restart Clanker's Codex server after a login so it reloads the file.
- [ ] Try `cli_auth_credentials_store = "keyring"` (KDE Wallet) with the desktop app running, then consider one shared app-server for all Clanker chats.
- [ ] Update from the Clanker panel failed for the app-bundled Codex; the locator now prefers a copy the user owns (2026-11-25, uncommitted). Still open: a clear message when only the root-owned bundled copy exists.

### DESKTOP-02 · Update the desktop apps from Clanker

Design in section 4 of the same plan. **Linux apt apps built 2026-11-25 (uncommitted; reload the window):** `lib/desktop-apps.js` finds the ChatGPT app (`chatgpt`) and Claude Desktop (`claude-desktop`) through `dpkg-query` and `apt-cache policy`, reads the newest version from the repository's public `Packages` index (apt's own candidate if offline), and updates through `pkexec` with a source-limited `apt-get update` plus `--only-upgrade`. `CliHub` carries `apps`, an `updateApp` button action, and `aiChatPanel.autoUpdateApps` (off by default: each update asks for the system password; a dismissed dialog is not retried for 6 hours). When the CLI copy in use is the one bundled in the app, the CLI's Update button upgrades the app. Tests: `test/desktop-apps.test.js`, `test/desktop-app-row.mjs`. Checked on this machine against the real ChatGPT install (26.1120.41243, 26.1120.50957 available): detection and version check work, and the source-limited `apt-get update` works into a scratch directory. **The `pkexec` upgrade itself has not been run**: it needs the password dialog, so try the button once by hand.

- [x] Provider app detection, version check, `pkexec` update, Settings button with progress and restart note, toolbar badge, opt-in auto-update (Linux apt).
- [x] Claude Desktop (2026-11-25): package name, repository line (`https://downloads.claude.ai/claude-desktop/apt/stable stable main`, a one-line `.list` with `[arch=… signed-by=…]`) and the update command are from Anthropic's Linux page; the live `Packages` index parses (newest 6.28899.6, picked over older releases listed first). Still not run on an installed copy: it is not installed here.
- [x] Antigravity from apt (2026-11-25): `gemini` has an app entry (`antigravity-ide`, `antigravity`; all installed ones are upgraded in one `apt-get install --only-upgrade`). Google ships 2.x only as a tarball (its own apt repo stops at 1.x), so this applies only to a copy the user installed from a third-party repository such as `apt.x3m.industries`. Tested with a fake `apt-get` through a real `sh`; no such copy is installed here, so the row has not been seen live.
- [x] Agy telemetry (2026-11-25): agy 1.5.17 has no telemetry flag or variable in print mode; `--disable-telemetry` exists only on `agy acp`, and `--settings` rejects `enableTelemetry` ("unknown setting"). "Enable Telemetry" is saved with the Google account (`/settings` in agy). Clanker now passes `--settings '{"showFeedbackSurvey":false}'` (accepted) while the CLI telemetry switch is off. Still open: set the account toggle for the user, which needs a non-interactive way agy does not offer yet.
- [ ] Antigravity IDE tarball (`~/.local/opt/antigravity-ide-*`, this machine), Windows (Store/winget) and macOS (the apps update themselves): nothing built. The tarball would replace 270 MB from a download with no checksum source, so it stays a decision for the user.
- [x] The update button follows the copy Clanker actually runs (`CliHub.update` sends a bundled copy to `updateApp`; tested in `test/desktop-apps.test.js`).
- [ ] Windows (winget/Store) and macOS (the apps update themselves; Homebrew cask when installed that way). Antigravity IDE tarball install: decide after the apt case works.

### AGENT-01 Â· Cross-vendor agents: live check and chat integration

Built 2026-11-11 (see [agent-bridge](docs/agent-bridge.md)): `lib/clanker-agent.js`, launcher `~/.clanker/clanker-agent.js` written by the extension, global skill `ClaudeConfig/skills/clanker-load-agent`, tests in `test/clanker-agent.test.js`. Only fake CLIs were run.

- [x] 2026-11-18: the Agents button never showed for tasks started with a `--cwd` outside the chat's folder (a Codex chat running five Gemini searches). Tasks now leave a `~/.clanker/jobs/<chat>/` pointer that the viewer follows (`lib/bridge-agents.js`, test in `test/bridge-agents.test.js`). Not yet seen in the live IDE.
- [ ] Run the smoke task once per vendor (a few tokens each, command in the doc). Confirm Antigravity `--mode plan` returns the findings and Codex `web_search="live"` is accepted; fix the recipes in `researchSpec` if not.
- [ ] Start a task from inside a Codex chat and check that its sandbox allows the background worker and the other CLIs' sign-in files; if not, decide between `run`-only for Codex and a broker in the extension.
- [x] Running tasks already show in the chat's Agents sheet (`lib/bridge-agents.js` polls the job folders and keeps the turn open while one works). [ ] Still open: queue a "task finished: <path>" turn into the chat that started it when its turn has already ended.
- [x] 2026-11-25: a signed-out or unusable CLI fails at once with the sidebar's text. The extension publishes each CLI's `CliAccounts.fault` into `~/.clanker/agent-bridge.json` (on every connection change and every 10 minutes); `start` reads it, ignores it when older than an hour, and ends the task as `failed` with the sign-in hint and no worker. Unit-tested; not yet seen live (reload the editor).
- [x] Agents use recorded launch and completion times for bridge jobs and group launches that happened together, including Council reviews.
- [x] Copilot is selectable through the Agents bridge in read and edit modes. Clanker's Copilot chats load the bundled skill across projects. Fixture tests cover terminal output, edits, MCP results, skills, usage and native subagents in the chat and Agents viewer. Live Copilot prompts remain untested.

**Done when:** a Claude chat starts a Codex and an Antigravity task, sees both finish with tagged sources, and a deliberately signed-out CLI ends as `failed` with a hint, with no manual file hunting.

### STORE-01 · Ship the new icon, banner and theme to the stores

Done 2026-11-19 (uncommitted): `ai-chat-panel/media/icon.png` is now white on black with a squircle (superellipse) outline instead of the orange tile with circular corners; `galleryBanner` is `#000000`/dark; `docs/images/*.png` re-rendered from the current Liquid Glass 2.0 UI (`node scripts/readme-shots.mjs`, `node scripts/render-store-assets.mjs`); `clanker-theme/` (Clanker Paper and Clanker Ink, generated from the site's colours by `clanker-theme/build.mjs`) is rendered in real VS Code with `node scripts/theme-shots.mjs`, built by `package-marketplace.mjs --only theme`, and live at https://clankercontroller.com/theme/ with the `.vsix` for download. The Marketplace page cannot follow the viewer's colour theme, so the page is fixed dark.

- [x] 2026-11-19: version bumped to 0.1.1, `.github/workflows/release.yml` restored (tag `v*` publishes chat, usage and theme to Open VSX, and to the Marketplace when `VSCE_PAT` is set), attachment grid and sidebar divider shipped, "Antigravity IDE" used for the host editor.
- [x] The Marketplace Trusted Publishing policy for `Alexander-Ettl/Clanker-Controller` and `release.yml` is active. The 2026-11-18 `v0.1.0` run published with this policy. `v0.1.1` reverted to `VSCE_PAT` and skipped the Marketplace step. The local workflow restores Trusted Publishing.
- [ ] Verify Marketplace and Open VSX publishing on the next tag that includes the restored workflow. See [publishing](docs/publishing.md).
- [ ] The Impressum and Datenschutz pages hold a private address and phone number, so `site/public/impressum/` and `datenschutz/` are gitignored and deploy only from this machine (`site/deploy.ps1`).

### SHIP-01 · Open items from the ship-check before the public push (2026-11-29)

- [ ] **Privacy blocker.** The commits containing a personal contact link and private proposal captures are reachable from public `origin/main`. The current proposal page’s contact link has been removed locally. Historical cleanup requires separate authorization. Review proposal assets before republishing.
- [ ] **Secret scanner.** Two `sk-ant-a...` matches sit in the now-ignored `_work/` agent logs. Confirm whether they are fixtures or live keys, and rotate if live. `gitleaks` is not installed here; a custom redacted regex scan was used.
- [ ] **Partial `ui-tester`.** The 80-scenario run was stopped after a timeout in `chat-paged-history` and an overlap/fade finding in `message-dock-hover`. Re-run after committing and stabilizing.
- [ ] **Not exercised:** live VS Code / Antigravity extension-host reload, `npm run verify:bridge` (Visor), Windows CI.
- [ ] **Optional, deck demos:** `real-ui/` differs from `media/` in 8 files (`chat-find.js`, `composer-features.js`, `launcher.js`, `main.js`, `settings.js`, `launcher.css`, `settings.css`, `style.css`).

### GEMINI-API-01 · Spend the monthly Google API credit on Gemini 4 Neon (v1 candidate, 2026-12-04)

Decision: build it for V1 as an opt-in, off by default, per Google account; nothing is built yet. Findings: the installed `agy` supports `modelProvider: "gemini"` plus `GEMINI_API_KEY` and then lists Gemini 4 Neon (Low to XHigh), and `agy --settings '<json>'` is per session, so no global file change is needed. Sources say the credit ($10/month) comes with Google AI Pro/Ultra (standalone Developer Program Premium is reported as retired), must be claimed in AI Studio against a billing account, and each grant is valid 12 months, so unused credit does not vanish monthly. Neon API price is $3 in / $0.15 cached / $15 out per million tokens (secondary sources, no free tier). Measured on 782 of your Neon turns at those prices: median $0.78, mean $1.14, p90 $2.50, so $10 buys about 13 median, 9 average or 4 heavy agentic prompts per account.

- [ ] Verify current credit eligibility, currency, expiry, and any minimum prepaid balance on one account. Confirm whether Google rejects calls at zero balance or charges a fallback payment method. Treat pricing, credit terms, and the prompt counts above as provisional until verified.
- [ ] After explicit approval, run one real-key probe with an estimated cost under $0.50. Confirm that `agy` runs Neon High in API-key mode, reports usage, and exposes enough data to reconcile the turn against the per-key ledger. Verify zero-balance behavior separately if the probe cannot establish it.
- [x] Settings (built 2026-12-06): Settings > Accounts > Antigravity has a key pool (up to 8 Google AI Studio keys, secret storage only, never `settings.json`), a cap per key (default $8) per week (Monday reset) or month, and one switch, "Use API keys for Gemini 4 Neon". Instead of a separate model entry, the switch makes every Neon turn run on the key with the most room left. The key goes only into that turn's `agy` environment with `--settings {"modelProvider":"gemini"}` (`lib/gemini-api-keys.js`, `StreamEngine#commandFor`); `billing-mode.js` still sees a subscription, so warm-up pings stay off. Tests: `gemini-api-keys.test.js`, `gemini-api-engine.test.js`, `gemini-api-keys-ui.mjs`.
- [x] 2026-12-06: Guards completed (`lib/agy-question.js`, `lib/gemini-api-keys.js`, `lib/stream-engine.js`, `extension.js`, `media/main.js`): fixed missing `geminiApiKeys` dep on `ChatWindowManager`, stale `turnApiKeyId` leakage across turns, and triple `plan()` calls; added per-call trajectory usage reader, in-flight reservation (`MIN_START_USD = $0.25`) + mid-turn cap enforcement stopping runaway turns early, `allowAutomation` opt-in (default off so Auto/scheduled/queued prompts stay off paid keys unless opted in), and a structured `.cap-hold` ask-before-subscription card with one-click fallback/switch-key/Settings choices. Verified offline with `test/gemini-api-keys.test.js`, `test/gemini-api-engine.test.js`, `test/api-cost.test.js`, and `test/gemini-api-keys-ui.mjs` (real-key live probe still gated above).
- [x] 2026-12-06: UI completed (`lib/api-cost.js`, `media/settings.js`, `media/settings.css`): optional account linkage per API key with remaining-credit / `capped` chips next to each Antigravity account pill (+ unlinked pool chip), and an upgraded Settings > Usage & Limits > **API value** two-stat split separating **Subscription value** from **Paid API keys**. Verified in dark 900 px and light 420 px via `test/gemini-api-keys-ui.mjs`.

- [x] 2026-12-07: Accept Google AI Studio authorization keys (`AQ.`) alongside existing keys and use a format-neutral placeholder in Settings. Local tests cover storage and routing.

### KNOW-01 · GitHub repos as knowledge bases (2026-12-07)

A company repo of AI context (specs, skills, Markdown) linked to projects and usable offline. github.com and GitHub Enterprise; read-only unless the user asks an agent to change it; per project or for every project.

- [x] Phase 1: `lib/knowledge.js` registry (`knowledge.json`), shallow full clones in `~/.clanker/knowledge` (`CLANKER_KNOWLEDGE`), sign-in through `gh auth git-credential` for every gh host, `ls-remote` change check, interval 15 min–4 h or manual, offline/sign-in/missing states, local edits never overwritten (**Discard changes…** after a confirm), sync waits during turns of linked projects, Git LFS pulled when `git-lfs` exists. Claude Code `--add-dir`, Antigravity folder list, a read-only note per turn (top level on new sessions), scheduled tasks too. **Settings → Knowledge** tab. Tests: `test/knowledge.test.js` (real git, `file://` remotes), `test/knowledge-settings-ui.mjs` (dark 900 px, light 400 px). Wiki: [Knowledge bases](docs/milestone-zero/chat/projects-and-worktrees.md#knowledge-bases).
- [ ] Live check with a company Enterprise repo: size and download time, whether it uses LFS, Enterprise sign-in with `gh auth login --hostname`, and that agents find and use the files.
- [x] Phase 2: project-scoped team skills in `skills/` and `.agents/skills/` appear in the Skills catalog after per-repo review and trust. Changes to reviewed files suspend access until a fresh review. The review shows changed lines and full instructions and scripts.
- [ ] Consider sparse checkout for big knowledge bases and a picker from `gh repo list`.
- [ ] Phase 3: a local `clanker-knowledge` MCP server with offline search and read, so every CLI (Codex, Copilot, Grok included) uses the knowledge the same way.
- [ ] Check whether Claude Code loads `CLAUDE.md` from `--add-dir` folders natively, and use it if so.

**Done when:** usable daily offline against a company knowledge repo and the open items are closed or dropped with a reason.

### SHARE-01 · Local chat sharing (v0.3.x)

- [x] Share completed turns from Manage Chats or the command palette. Review highlighted redactions before saving a `.clanker-share` or copying Markdown. Private projects are blocked by the host. Tool output, thoughts and local text attachments are off by default.
- [x] Open a received share or Markdown file read-only. **Fork into new chat** creates a fresh local conversation.
- [x] Share the scrubber between chat sharing, feedback and loop compliance. Cover credentials in PEM keys, JWTs, AWS IDs and connection strings.
- [ ] Evaluate opt-in binary attachments and inline single-file skill links. Public pinned skill links already have an import and review flow.

### TYPE-01 · Composer typing assistance

- [x] Add English and German spelling, corrections, and one dictionary for typing and dictation.
- [x] Add local vocabulary and prompt suggestions with pills, ghost text, or both. Add optional Qwen3 0.6B and 1.7B phrase prediction, private-project controls for Groq and Workers AI fallback, and loopback LanguageTool grammar.
- [x] Style inline predictions as muted gray italics. Prefer vocabulary and prompt history over model guesses, give Qwen draft-only prompt context, and drop numeric guesses and repeated phrases. [Webview check](ai-chat-panel/test/typing-assist-ui.mjs)
- [x] Benchmark both models on Linux CPU using `node scripts/benchmark-typing.mjs`. Cached first tokens took 27–32 ms for 0.6B and 43–46 ms for 1.7B. Startup measured about 2 s and 24 s respectively in this run. Recommend 0.6B first.
- [ ] Improve next-word prediction quality and UX so suggestions feel helpful instead of intrusive (disabled by default in `aiChatPanel.typingAssist.prediction: "off"` until revisited).
- [ ] Repeat the CPU benchmark on Windows and check grammar against a running LanguageTool server in the editor.


## Deferred

### SKILLS-01 · Skills Browser redesign

- [x] Build a [static Settings prototype](docs/prototypes/skills-browser.html) with the installed grid, Discover view, and import review.
- [x] Ship the live Installed grid, skills.sh discovery and confirmed GitHub import with one shared copy linked to the five agent folders.
- [x] Copy a public skill’s pinned share link from its review. Opening the link prefills the recipient’s Skills Browser and leaves review and installation to them.
- [x] 2026-12-04: Discover shows installs, GitHub stars, a weekly trend line, last push, the Official mark and an Installed state on every card. It browses the all-time and trending rankings, and sorts by installs, stars, weekly growth, freshness, best match or name. It can also filter by minimum installs and official-only. Stars come from the GitHub API after the cards (cached 6 h; `GITHUB_TOKEN` lifts the 60/hour anonymous limit).
- [ ] Add GitHub-backed project membership and an authenticated inbox with offline delivery. Add recipient-authorized private sources and revocable private file shares.
- [ ] Verify when already-running provider sessions refresh newly installed skills, and expose import in the authenticated phone interface.
- [ ] Keep skills current: versions are tracked by hand in `../dev-sync/skills/VERSIONS.md` (first pass 2026-12-05; `gflow` guide is 30 releases behind, `council` and `anti-ai-slop-writing` have diverged from upstream). Re-check monthly, and consider showing the installed vs. latest version on Skills Browser cards.

### SKILLS-02 · Engineering skills bundled with Clanker (2026-12-05)

- [x] Three bundled skills in `ai-chat-panel/skills/`: `cad-design` (industrial design on top of `solidcraft-*` and the build123d MCP skills: brief, Dieter Rams scorecard, form language, ergonomics, DFM numbers, `scripts/review-shots.sh` render set), `electrical-engineering` (workflow, checklists, interface notes, `scripts/ee-calc.py`) and `onshape-featurescript` (hybrid Onshape workflow with `scripts/onshape-fs.js`: init, pull, status, diff, push with conflict detection, new, features, lint; offline `fs-lint.js`; template checked against std 2960). `node scripts/link-bundled-skills.mjs` links them into every installed agent's skills folder. Verified with `ai-chat-panel/test/design-skills.test.js` (fake Onshape, linter run over all 265 std files, calculator examples) and a render of a real STEP through `review-shots.sh`.
- [ ] Run `onshape-fs` against a real Onshape document: no API keys were available, so the REST paths (Feature Studio read/write, `featurespecs`, Part Studio `features`) follow Onshape's documented endpoints but have only run against the in-memory fake. Check the update response (`notices`) and the `new` response id on the first live run, then tighten `cmdNew` and `reportNotices`.
- [ ] Decide whether to connect Onshape's official FeatureScript MCP server (Labs, `https://fs-mcp.labs.onshape.app/mcp`, OAuth) next to the CLI; its tool names were not verified.
- [ ] A marketplace install of the extension changes the bundled folder on every update, so `link-bundled-skills.mjs` has to be re-run (a linked dev install keeps working). Consider doing it on activation, as for the `~/.clanker` launchers.
- [ ] Try the three skills on real work (an enclosure, a small board, a custom feature) and tune the thresholds in `cad-design/reference` from what the renders show.

### Rough ideas from 2026-12-03

- [x] 2026-12-03: **Send feedback** button in the sidebar (Settings > Sidebar can hide it; command `Clanker: Report a Bug or Request a Feature`). A form for bugs and feature requests with text, screenshots/files and an opt-out diagnostics preview, filed as a GitHub issue under the user's own account: GitHub CLI when it is signed in and there are no files, otherwise the prefilled new-issue page. Your reports lists them with live status; edit and withdraw (close) work through the CLI, else open the issue. GitHub never lets authors delete an issue, so Withdraw closes it as not planned. Why not a bot or Action relay: no public image-upload API, a shipped token leaks, and an anonymous relay would own every issue. Still open: a live run against GitHub (the CLI create/patch path and the `template=` label behaviour are only tested with fakes) and the triage workflow's first real run.
- [ ] Review Jonas's new GitHub issue and record the next steps toward resolving it.
- [ ] Restore a compact, static sidebar that stays visible without crowding or covering the main view. Keep one project-management button and decide whether it belongs at the top or on the right.
- [x] Add a searchable Keyboard shortcuts entry in Settings, keyboard navigation and actions for projects, chats and queued prompts, modal focus containment, touch queue actions and scrolling, and keyboard and pinch camera controls for CAD. Move Plan Mode to Alt+Shift+P so Shift+Tab can navigate backward.
- [ ] Verify keyboard and touch on a physical hybrid device in the IDE. Audit the remaining precision workflows for keyboard alternatives, especially freehand markup and picking exact CAD points.

Decided on 2026-11-24 after the outside review (see "2026-11-24 outside review" under Ready). These are not forgotten, just not now; don't re-propose them without new information.

### LOOP-02 and LOOP-03 · Parked until the loop redo

Decided 2026-11-25: skip every loop item for now; the loop feature will be redone from scratch at some point, so nothing here gets built on the current loop engine. The two sections below are kept verbatim as input for that redesign (together with LOOP-04). The one finished piece, `/loop <interval> <prompt>` on the Scheduled queue, is a scheduler feature and stays.

#### LOOP-02 Â· Headless end-to-end exploration with 10 Gemini scouts (was high priority, parked)

User request recorded 2026-10-22. Integrate this into the loop alongside LOOP-01; record the feature now, without starting scout runs.

- [ ] Add a system of **10 Antigravity Gemini scouts** that open the target software headlessly and operate its real UI like human users, navigating controls and completing workflows rather than only inspecting source or fixed screenshots.
- [ ] Give scouts distinct exploration goals and isolated sessions so they can discover and compare navigation paths, recommend the clearest successful routes, and identify confusing interactions, dead ends, broken layouts and functional bugs.
- [ ] Report each scout's results, including successful journeys, snags and usability feedback. Capture reproducible action sequences, expected versus observed behavior, screenshots and relevant runtime errors; distinguish confirmed defects from subjective feedback and blocked exploration.
- [ ] Feed deduplicated findings and their evidence into the loop's verification/repair queue, retaining the original reproduction for checks after a fix. Report coverage and failures explicitly so an incomplete run cannot appear to be a clean pass.

**Next:** design the headless interaction/tool contract for Antigravity Gemini, building on the [UI tester](docs/ui-tester.md), [loop guide](docs/loops.md) and [redesign proposal](docs/plans/loop-redesign.md). Establish how scouts access the actual application and its backend, share coverage, and manage concurrency, quotas and timeouts. Existing diagnostic roles' no-tool constraints must not prevent this new interactive role from navigating the software; define its permitted tools explicitly.

**Done when:** a loop run can launch all 10 scouts, exercise real user journeys through the application, compare navigation routes and produce an evidence-linked report with actionable defects and usability feedback. Replaying a reported sequence must reproduce the issue or clearly mark it inconclusive; repaired issues must be checked again through the same UI journey.

**Inspiration:** the user cites similar functionality at companies such as Anthropic; review relevant computer-use approaches during design. Expected benefit: reduce manual exploration and loop review time.

#### LOOP-03 · Borrow ideas from Claude Code's `/loop`

Comparison recorded 2026-11-17 (read from the bundled text of `claude.exe` v2.1.326; nothing built yet). The two share a name but differ: Clanker's loops are a durable scan-and-fix pipeline over a registered project (`loop-engine.js`, `investigation-manager.js`), Claude Code's `/loop` is a skill that re-runs any one prompt on a timer through `CronCreate` and `ScheduleWakeup`. Clanker is ahead on resuming after a crash, quota and token accounting, isolated worktrees and verification before anything reaches the project. What it lacks is cheap, general repetition. Extracted text for reference: `C:/Dev/loop-compare/`. The `CronCreate` internals (jitter, exact expiry) were not read.

- [x] **Repeat a prompt.** 2026-11-25: `/loop 5m <prompt>` (units s, m, h; `--max N` runs, `--for 2h` expiry, defaults 24 runs and 7 days, so a forgotten loop ends) schedules the prompt in this chat, and every finished run leaves the next one an interval later (`recurrence` on the Scheduled queue, `SchedulerQueue.repeat`, `lib/loop-command.js`). `/loop stop` or cancelling the waiting row ends it; the queue row reads "repeats every 5 min, run 2 of 24". Fixed-time only, no attachments, shortest interval 1 minute. The confirmation explains the optional closed-editor runner. The [runner fixture](docs/milestone-zero/scheduling/queued-and-repeating-prompts.md#repeat-limits) executes the repeat and creates its successor with the editor closed. Tested with a real queue on a temp folder (`test/scheduler-recurrence.test.js`, `test/loop-command.test.js`); not yet run in the live editor. The Antigravity `schedule` tool is still only drawn as a card.
- [ ] **Model-chosen delay.** Overnight loops wait a fixed 10 minutes (`intervalMinutes`) even when nothing changed. Let a cycle end with a next delay (clamped, for example 1 to 60 minutes), a one-line reason and a "nothing changed" flag, as `ScheduleWakeup` does with `delaySeconds`, `reason` and `noop`. The identical-source-hash skip already covers the unchanged-source case, so this is about quiet nights costing less, not correctness.
- [ ] **Event wake-ups.** A loop waiting on a CI run or an editor's quota reset should wake on the event, with the timer only as a long fallback (Claude Code arms a `Monitor` and keeps a 20 to 30 minute heartbeat). Today it only polls on `nextRunAt` and watches quota.
- [ ] **Re-arm as a decision.** Make "run another cycle?" an explicit per-cycle decision with a stated reason, instead of a default that the four-clean-cycles rule and the run cap end. Claude Code treats re-arming this way.
- [ ] **Outcome message on stop.** A stopped loop has no next tick to explain itself. `docs/plans/loop-redesign.md` already asks for explicit end states ("Verified patch ready", "Waiting for quota", "Budget exhausted"); make the run card always show one, and state the outcome in the chat or notification.
- [ ] **Check, don't assume:** whether a prompt sent through Clanker to the Claude CLI can use `/loop` or the `ScheduleWakeup` tool, and whether a session loop would survive the extension's headless runs. Not tested.

**Next:** start with the recurrence field on the Scheduled queue; the other four reuse the same "next run" decision. Keep the loop engine's resumability, budgets and worktree isolation; none of this should weaken them.

**Done when:** a scheduled prompt can repeat on an interval and be cancelled from the queue, an overnight loop can choose a shorter or longer wait and records why, and every stop shows a specific end state. Cover each with a test; don't send real prompts to CLIs.

### LOOP-04 · Loop guardrails (with the loop rewrite)

Per-loop caps for wall-clock time, files touched and "stop on test regression", plus OS or per-CLI sandbox modes for unattended runs. Skipped on 2026-11-24 because the current loop setup will be replaced by a complete rewrite; building on it would be thrown away. Fold these into the rewrite's design: explicit end states, caps in the run card, and each CLI's own read-only versus workspace-write flag by mode. Anthropic's `sandbox-runtime` covers macOS and Linux only, so it doesn't help on the primary platform.

- [ ] When the rewrite is planned, make the guardrail caps part of its first spec, not a later add-on.

**Done when:** the rewrite's design names its caps and sandbox levels and the run card shows them.

### SERVER-01 · Your own server: personal cloud & lid-closed continuity (v1 target, updated 2026-12-02)

Design exploration. Prioritize an open-source runner on a machine the user controls, such as a home server or rented VPS. A paid managed workspace is a separate pilot hypothesis, subject to funding sequencing, provider terms, security and demand. Two operating models to weigh for v1:

1. **Server-first ("your own cloud" thin client):** Agents, builds, tests, headless browsers, and heavy 2D/3D CAD preview rendering run directly on the user's home server (using its RAM and GPU), while the laptop runs Clanker Controller as a lightweight live UI over Tailscale/WireGuard/tunnel. Closing the laptop lid requires zero handoff and zero file sync; reopening the lid simply reconnects the live stream. Keeps thin/low-RAM/weak-iGPU laptops quiet and cool.
2. **Local-first with fast lid-close handoff:** Work runs on the laptop while open, hands off to the home server when the lid closes, and auto-syncs back when the laptop wakes. Supports offline laptop work, at the cost of dirty-tree/conflict sync and handoff latency.

**Recommended V1 direction (2026-12-04):** Start with option 1. Give each project an explicit execution location, **This laptop** or **My server**, and show it beside the project. Consider **Clanker Cloud** after validating demand for managed hosting. T3 Code and Codex Remote are references for reconnecting to a fixed host. Claude Code and Cursor are references for explicit session transfer. The competitor review found no documented example of automatic lid-close migration followed by bidirectional workspace reconciliation.

- [ ] Prototype the open-source runner on Unraid with Docker, persistent storage, and Tailscale. For a server project, keep the checkout, provider session, queue, and transcript on the server. Reuse the disk-backed scheduler and chat worktrees where practical.
- [ ] On reconnect, catch the client up on missed events and surface pending approvals. Give queue submissions stable IDs so retrying after a network drop cannot enqueue the same prompt twice.
- [ ] Let phone users approve a step, inspect a diff, and open server-rendered screenshots and CAD previews.
- [ ] Explore real-time collaboration beyond CliHub. Show teammates in the sidebar with their avatars. Click an avatar to see what they're working on. Try dragging a skill or file onto their view to send it over Wi-Fi, with an accept/decline prompt.
- [ ] Evaluate **Continue on another machine** as an explicit action between turns for offline work. Preview the branch, uncommitted changes, and selected files before transferring. Defer automatic lid-close migration and bidirectional sync beyond V1.
- [ ] Acceptance test: start a build from the laptop, close the lid, approve the next step from a phone, then reopen the laptop to the same chat, queue, and diff. Test server reboot separately, since it interrupts running processes.
- [ ] Core design questions: what runs in the container (`clankerd` + CLIs + optional GPU passthrough for headless Playwright/CAD previews), pairing/tunneling (Tailscale/WireGuard/Cloudflare Tunnel), how the server signs in to Claude Code, Codex, Antigravity and Copilot (and keeps OAuth tokens alive), how it accesses git remotes, conflict handling if local-first sync is included, security, limits, and container updates.
- [ ] Decide whether it needs the Rust core (v0.4) first or can start from the current Node code.
- [ ] Validate the [managed workspace proposal](docs/plans/funding-and-business-model.html) with SCE and early users. Verify the proposed Copilot setup and measure infrastructure and support costs before charging.

Shown in the proposal deck as slide 12 ("Close the lid. The agents keep working"), marked "not designed yet".

### A11Y-01 · Full accessibility compliance for v1 (v1 requirement, 2026-11-28)

Parked for the v1 build, not being implemented yet. Design and verify Clanker Controller v1 so people who are blind or visually impaired, deaf or hard of hearing, mute or speech-impaired, motor-impaired, or neurodivergent can use every core workflow without barriers. Follow the applicable standards and legal frameworks: **WCAG 2.2 AA**, **EN 301 549** (EU Accessibility Act / German **BFSG**), and **Section 508 / ADA**.

- [ ] **Vision & screen readers:** full semantic landmarks, ARIA live regions for streaming replies and tool status, complete keyboard-only navigation with visible focus rings and proper modal focus traps, high-contrast / `forced-colors` support, 200%+ text zoom without overlap, and non-color-only state indicators.
- [ ] **Hearing:** visual/notification equivalents for all chimes and audio cues, plus transcripts/captions and visual indicators for voice and inline audio features.
- [ ] **Speech & motor:** ensure every voice/dictation workflow has a first-class non-voice equivalent, generous interactive targets, no timing traps, and full `prefers-reduced-motion` support across Liquid Glass animations.
- [ ] **Verification:** automated axe/Playwright accessibility checks plus real assistive-tech testing (NVDA/Orca/VoiceOver and keyboard-only passes) before shipping v1.

**Done when:** v1 passes an EN 301 549 / WCAG 2.2 AA audit (automated + screen-reader and keyboard-only passes) across chat, composer, media/CAD previews, settings, and rail controls.

### LID-01 · Lid-closed headless agent mode (v1 feature request, 2026-11-29)

Parked for the v1 build, not being implemented yet. A switch that lets Clanker Controller keep running active, queued, and scheduled agent work when the user closes their laptop lid — without keeping the whole machine in full interactive mode. Today `ai-chat-panel/lib/keep-awake.js` only blocks idle sleep (`systemd-inhibit --what=sleep`, Windows `ES_SYSTEM_REQUIRED`, macOS `caffeinate -i`), so closing a laptop lid still suspends. Complements `SERVER-01` (always-on remote box) for local laptops.

- [x] 2026-12-06 · Linux display-off: while a keep-awake hold is active, `lib/keep-awake.js` watches `/proc/acpi/button/lid`; lid closed turns the display off (`kscreen-doctor --dpms off`, `xset` on X11) and locks the session, re-asserts every 30 s, and lid open turns it back on. Skipped if an external monitor is still enabled. Windows/macOS and UI pausing remain open below.
- [ ] **Agent-only background footprint:** when the lid closes (or headless mode engages), turn off/allow OS shutoff of human-facing surfaces — display/backlight off, session locked, webview animations/Liquid Glass/UI polling paused, audio chimes muted — while keeping only the `clankerd` agent runner, turn/scheduler queues, quota checks, and optional remote bridge alive.
- [ ] **Platform lid-switch integration & safe teardown:**
  - **Linux (`systemd-logind`):** hold `handle-lid-switch` + `sleep` inhibit only while work is active and the switch is on, letting DPMS blank and lock the screen; document/check polkit permissions where required.
  - **Windows:** keep `ES_DISPLAY_REQUIRED` off so the panel powers down; handle OS lid-close power policy (`LIDACTION` / Modern Standby S0ix constraints) cleanly and always restore the user's original power setting on exit, crash, or idle.
  - **macOS:** investigate clamshell / lid-closed execution without an external display (privileged `pmset` helper or explicit user setup) with guaranteed sleep restoration.
- [ ] **Battery, thermal & auto-sleep guardrails:** default to **AC power only** (optional battery cutoff threshold) with thermal/backpack safety warning, and automatically release the lid/sleep hold as soon as the queue finishes so the laptop suspends normally.

**Done when:** enabling the lid-closed switch lets queued/running agents finish on a closed laptop with the display off and locked, minimal background CPU/UI overhead, AC/battery guardrails, and automatic return to normal sleep once work completes.

### TELEMETRY-01 · Opt-out harmless product telemetry (v1 feature request, 2026-12-02)

Parked for the v1 build. The requested opt-out design needs review under [LEGAL-01](#legal-01--provider-terms-and-germaneu-v1-release-review). Use opt-in for optional collection involving terminal storage or access unless a documented legal exception applies. Keep the payload public and let users stop collection in Settings.

- [ ] **Reference schema first:** Before designing or implementing this feature, **ask the user for the telemetry file** that Theo (T3 Code) / the Codex lead released on Twitter/X during the T3 Code telemetry controversy, and use it as the concrete reference for which harmless fields to collect.
- [ ] **Strict non-sensitive scope:** Collect only harmless product-usage signals (no prompts, chat transcripts, code, file paths, project names, emails, or secrets). Document the exact payload schema publicly so users can inspect everything sent.
- [ ] **One-click disable in Settings:** Add a clear toggle in Chat Settings (separate from the existing CLI provider telemetry switch) to disable Clanker Controller's own telemetry immediately.

**Done when:** harmless telemetry is defined against the user-provided reference file, publicly documented, ships with a verified one-click disable switch in Settings, and never transmits sensitive user or project data.

### BENCH-01 · v1 head-to-head workflow benchmark & auto-parallel orchestration (v1 target, 2026-12-02)

Parked for the v1 build, not being implemented yet. Measure—rather than assume—whether Clanker Controller's multi-provider automation (bundling queued prompts, splitting independent subtasks across best-fit providers in parallel git worktrees, and merging/verifying) actually beats sequential single-harness runs (plain Claude Code, plain Codex CLI, etc.) on quality, wall-clock time, token overhead, and effective API value. Also produces honest, reproducible side-by-side demos/reels.

- [ ] **Pipeline prototype:** Combine existing pieces (`ai-chat-panel/lib/queue-compress.js`, `lib/auto-router.js`, `lib/chat-worktree.js`, `lib/bridge-agents.js`) into an automatic bundle → split-by-file-ownership → parallel worktrees → merge-and-verify flow, only parallelizing when subtasks have disjoint file scopes.
- [ ] **Four benchmark modes.** Compare plain Claude Code, plain Codex CLI, Clanker in single-model sequential mode, and Clanker in Auto mode with bundling, splitting across up to three worktrees, merging, and verification. Match the Claude model and effort in the sequential Clanker control to plain Claude Code to measure the wrapper's overhead.
- [ ] **Three five-prompt batches.** Start each run from the same Git commit and use the same prompts across modes. Test independent changes across modules, semi-coupled changes that share types or API contracts, and small rapid tweaks where Auto may stay sequential.
- [ ] **Measurements.** Record automated test pass rate and blind rubric-based diff quality, end-to-end wall-clock time, fresh input/cached input/output tokens, estimated API value in USD (`lib/api-cost.js`) and the share of each provider's five-hour quota used where measurable, plus merge conflict and retry counts.
- [ ] **Benchmark reel.** Use real runs in a split-screen replay at 20× with elapsed time, API value, and quota visible. Show commits or worktrees, merge and test results, and any quota stop that actually occurs. Include a small-task run where Auto stays sequential if observed. Publish the full results alongside the clips.

**Done when:** a repeatable benchmark script and report show exact numbers (quality, speed, token/USD cost, and overhead) for Clanker Controller vs. plain Claude Code and Codex across independent, coupled, and small workloads.

### CONTEXT-03 · Optional early compaction

Benchmark prototype ready in [scripts/benchmark-compaction.mjs](scripts/benchmark-compaction.mjs). It uses the same synthetic evidence for Codex defaults, native compaction at the same boundary, and a fresh thread with a structured brief. Offline fixture, scoring, and simulated protocol checks pass. The provider comparison is pending and the production default stays provider-managed.

- [ ] Compare native harness compaction with opt-in compaction at an estimated 40K–80K tokens or a one-click `/compact` at a natural task boundary. Test both on multi-step tasks and measure task success, fresh and cached input tokens, summary output tokens, and latency. Trigger only between turns so active tool loops can keep using the same prompt prefix.
- [ ] Try a structured brief that quotes the user's goal and constraints verbatim, records current state, decisions, and next steps, and points to exact file paths and transcript lines. Reuse the cross-vendor handoff's transcript pointers so an agent can reopen details as needed.

### MAC-01 · macOS and remote workspaces

macOS is untested and WSL, SSH and Dev Containers are unsupported; the extension reads local `~/.codex`, Antigravity's local language server and local hotkeys, so a remote extension host breaks its premise. Estimate if revived: macOS 3-5 days plus a Mac (the Windows and Linux paths are done, the blocker is hardware), remote 1-2 weeks and uncertain. Webview `getUserMedia` for dictation isn't needed while ffmpeg and PulseAudio work, and VS Code webviews don't reliably grant microphone access (not verified here).

- [ ] Revisit when someone with a Mac offers to test, or users on WSL or SSH ask.

**Done when:** a go/no-go note names who tests macOS and which remote setups matter.

### ACP-01 · Shared ACP transport and harness presets (v1 target)

Use Agent Client Protocol (ACP) to add harnesses through one shared transport. Keep the native Claude Code, Codex, Antigravity, Copilot, and Grok drivers and their existing quota, warm-up, and session integrations where supported.

- [ ] After the first Rust runner slice proves streaming, cancellation, and transcript restore through the existing webview, add ACP v1 as the next provider adapter. Keep the runner boundary provider-neutral so ACP session and permission messages can map to the same commands and events as native providers. Exercise one ACP harness end to end before expanding the preset list.
- [ ] Build a generic ACP client over stdio JSON-RPC 2.0 and a lightweight preset registry. Let users add ACP-compatible commands in Settings.
- [ ] Verify and add presets for OpenCode, Gemini CLI, Cursor Agent, Cline CLI, Goose, Qwen Code, and Kiro CLI. Check each harness's launch command, sign-in or subscription flow, streaming, approvals, cancellation, and session resume where available.
- [ ] Evaluate thin adapters for non-ACP harnesses. Start with Pi's native JSON-RPC and consider Amp's `--stream-json` if it makes the v1 cut.

**Done when:** the shared client, v1 presets, and custom entries work through the normal chat flow, with verified capabilities documented per harness.

### DAEMON-01 · Background daemon with an IDE client

Splitting the 4.5k-line `extension.js` into a daemon and thin client (IPC, state ownership, Telegram bridge, service installers) is 4-8 weeks, doubles the failure modes, and Antigravity quota discovery needs the IDE running anyway. SCHED-01 covers the overnight case cheaply. Revisit only if SCHED-01 proves too limited or users ask for phone-only use.

- [ ] Reassess after SCHED-01 has run for a few weeks.

**Done when:** a note records what SCHED-01 couldn't do and whether that justifies a daemon.

### HARDEN-01 · Contributor harness and diagnostics

A packaged mock-CLI provider (`npm run dev:mock`: streaming, handoff, quota exhaustion, reset) and a *Clanker: Export Diagnostic Report* command that zips OS, IDE and CLI versions and logs with tokens, keys and repo contents scrubbed. 3-5 days together; the fake CLIs in `ai-chat-panel/test/` are the starting point. Worth doing once outside contributors appear. SQLite storage is rejected for now: it needs a native or experimental dependency in the extension host and solves no shown problem; atomic writes and a lock would be cheaper if chat-store corruption is ever observed.

- [ ] Build the diagnostic export first; it also helps with bug reports on Linux.

**Done when:** an exported bundle contains no secrets (tested with planted fake ones) and a contributor on any OS can run a chat against the mock provider.

### TS-01 Â· Adopt TypeScript incrementally

User request recorded 2026-11-16, following Jonas's recommendation. Start with shared contracts and selected modules; avoid a repository-wide rename or broad `any`/suppression shortcuts.

- [x] Pilot JavaScript type checking with JSDoc and `// @ts-check`, using a scoped TypeScript configuration and a repeatable check command. Done 2026-11-17: `tsconfig.json` (strict, `noEmit`, only `// @ts-check` files), `npm.cmd run typecheck` (`scripts/typecheck.mjs`, TypeScript in `C:/Dev/tools/ts`, skipped with a hint when absent), shared types in `ai-chat-panel/types/chat.d.ts`, and `lib/chat-store.js` plus `lib/tool-output-store.js` pass under strict. Next candidates, smallest first: `lib/chat-history.js`, `lib/chat-handoff.js`, `lib/scheduler-queue.js`, then the stream engine's event types.
- [ ] Define shared types for provider descriptors, normalized CLI events, chat messages, attachments, queue/scheduler entries and extension/webview messages. Keep runtime validation for external data.
- [ ] Establish mixed JavaScript/TypeScript build and watch support before converting runtime files. Keep dependencies, caches and compiled output under `C:\Dev`, outside Nextcloud; preserve extension entry points, installed junctions and browser-test asset loading.
- [ ] Convert small modules as they change, with meaningful strict checking. Leave the large `extension.js` and `media/main.js` conversions until the shared contracts and build path work; retain lifecycle and browser tests.

**Decision 2026-11-17:** no runtime file is converted to `.ts` yet. The installed extensions are junctions to `ai-chat-panel/` and run `extension.js` and `media/*.js` directly, so a compiled language would need generated output in a folder this repo forbids in Nextcloud, plus a build step before every reload and a path rewrite for the browser harness. Typed JavaScript gets the checking without that cost and does not change what runs. Revisit when the shared contracts below cover the extension/webview messages.

**Next:** pilot the provider descriptor contract and one small module, measure the diagnostics and workflow cost, then choose the next boundary. Type checking should catch incompatible fields and missing event cases; GitHub's language percentages aren't a migration goal.

**Done when:** the pilot passes type checking and existing checks without broad escape hatches, the extension and browser harness load the intended runtime files, and the documented workflow supports further module-by-module conversion. Track remaining conversions explicitly; finishing the pilot doesn't mean the whole repository uses TypeScript.

### ONBOARD-01 Â· First-install setup and configuration

User request recorded 2026-10-22; design before implementation.

- [ ] Define a repository configuration file covering Clanker settings, including filename, format and relationship to existing settings and user storage.
- [x] First opening Clanker offers CLI connections, favorite models, and optional editor and CLI integrations. Startup focus, Explorer sync, built-in editor shortcuts, memory protection, automatic CLI updates, and usage-window warm-ups default off. Existing explicit values still apply.
- [x] Show the local practice chat on the welcome screen with the sample edit open, an Undo action, and a single path into setup.
- [ ] Give that model the feature list, documentation links and configuration format so it can ask about preferences and generate the configuration.
- [ ] Provide a feature help section/wiki accessible from Settings or another suitable location, and include it in onboarding context.

**Next:** map existing settings and decide precedence, secret handling and what stays in per-user storage.

**Done when:** first-install onboarding produces a valid configuration, existing installations retain their settings, and help documents supported features.

### ONBOARD-02 · Optional first-run walkthrough (V1)

- [ ] Verify first-run sign-in reuse on a clean editor profile with signed-in Claude Code and Codex extensions and no standalone CLIs on `PATH`. Check that Clanker finds both bundled binaries and shows them as ready. Check **Install** when a binary is missing, **Sign in** when a CLI has no session, and the Antigravity paste-code flow.
- [ ] After the [existing setup guide](ai-chat-panel/media/settings.js#L268) finishes and Clanker confirms at least one usable CLI connection, show a small invitation with **Start walkthrough** and **Maybe later**. If the user deferred connecting a CLI, offer the walkthrough when setup is complete and the first connection is ready.
- [ ] Use a local practice chat to demonstrate what Clanker adds to a regular Claude Code workflow. Cover the composer (attach a file or skill, quote a reply, switch models), the sidebar (show, hide, and reorder actions), and the prompt queue (edit, reorder, and schedule a follow-up). Show how to inspect a tool step and undo a turn. Keep the examples separate from the user's chats, files, and provider usage.
- [ ] Offer **Skip** and **Close** throughout. Remember the first-run invitation state so it does not keep reopening. Keep **Start walkthrough** in Settings and show a small reminder there after dismissal so the user can return on their own time.

**Done when:** a first-time user with one connected CLI sees the invitation after setup, can dismiss it at any point, and can restart from Settings after reloading the editor.

### HOST-UI-01 · Decide how Clanker should look across apps (V1)

The [Atlas host mockups](tools/ui-atlas/index.html) show Clanker styled for Onshape, Blender, and Ableton Live. Matching the host can help someone who already knows Onshape and uses Clanker only there. Someone who switches hosts may have to relearn where Clanker's controls live, and a separate interface for each app adds design and maintenance work.

- [ ] Ask both single-app users and people who switch between apps to try the same short workflow in two Atlas examples. See whether they can find the composer, attachments, and queue on the second try without guidance.
- [ ] Compare the host-specific designs with a shared Clanker interface and a middle option that keeps controls and behavior consistent while borrowing the host's colors, typography, and panel placement.

**Decision open.** Use the conversations to agree on which parts of Clanker should carry across apps and where each host can differ.

### SEARCH-01 Â· Search full conversation messages

Older research, not a started implementation. [Plan](docs/plans/manage-chats-search-plan.md).

- [ ] Benchmark a cached asynchronous scan before choosing an indexing dependency; then implement message search and navigation if taken up.

**Next:** recheck the plan against current paged history and compressed tool-output storage.

**Done when:** older visible messages can produce excerpts and open at the matching message, with stale-result handling and explicit project roots preserved.

### ATT-02 Â· Additional preview formats

- [x] Audio/video controls and video thumbnails implemented in composer and bubbles. Validated in a real VS Code 1.147 webview: its ffmpeg has no WebM/MKV demuxer and no AAC decoder, so `lib/video-compat.js` serves a cached H.264/MP3 MP4 for anything it cannot play (WebM, MKV, VP9/HEVC/AV1, AAC sound).
- [x] AVIF recognized for picked and restored attachments.
- [x] Image file links open the chat lightbox. SVG previews show transparency, and APNG, BMP and ICO preview in chat and attachments.
- [x] Read-only Office previews for DOC, DOCX, PPTX, XLS and XLSX open from chat links and attachments. LibreOffice renders page layouts locally. DOCX text and XLSX sheet views also work without it.

**Next:** verify actual media playback/codecs and complex Office documents after restoration in the IDE; bounded previews are implemented.

**Done when:** each implemented format works after restoration and preserves its original file.

### QUOTA-01 Â· Other services and daily usage windows (low priority)

User idea recorded 2026-10-22; research only when revisited. The benefit may be small.

- [ ] Clarify which Nextcloud service/integration the user means and whether scheduling helps there or with Grok.
- [ ] Establish whether each service uses first-request, fixed-boundary or rolling limits. If a controllable 24-hour start exists, assess a midnight start and spreading work across providers; distinguish added allowance from shifted timing.

**Next:** name the intended service and check its actual quota documentation. Don't issue unnecessary warmup requests or paid API calls during research.

**Done when:** a documented go/no-go decision names the service, billing and actual reset rules.

### PROVIDER-01 Â· Finish provider runner and quota integration

Existing technical follow-up from [adding a provider](docs/adding-a-provider.md); descriptor runner hooks (`commandFor`, `normalizeEvent`) and the GitHub Copilot CLI (`ai-chat-panel/lib/providers/copilot.js`) foundation are now wired into `StreamEngine`.

- [x] Add descriptor-level `commandFor` and `normalizeEvent` hooks in `lib/stream-engine.js` and ship a foundational `copilot` provider descriptor (`@github/copilot`) plus modernized onboarding (`Setup guide`, `Voice`, `Routing`, and `Set up with AI` in `#cliSetupModal`).
- [ ] Fine-tune `copilot` pricing against a live `@github/copilot` installation. (Turn output and tool/session events: done 2026-11-17, see the log below.)
- [x] 2026-11-25: Copilot usage ring. `lib/copilot-usage.js` reads the monthly allowance from `GET /copilot_internal/user` (premium requests, else chat messages on the free plan) using the GitHub CLI's token for the account the Copilot CLI is signed in as. It is an undocumented endpoint, so a failed read just shows "no live quota". Checked against this account only (Copilot Free, 0 of 200 chat messages, reset 1 Dec); a paid plan's premium-request path is covered by a test fixture, not a live account. Open: look at the Copilot ring in the launcher, and whether the free plan's chat quota is what a CLI turn actually spends.
- [x] The Copilot usage ring reports AI credits when GitHub marks the allowance as credit-based, including fractional usage. Older quota responses retain their request or message units.
- [x] The usage rail follows model favorites. Removing a provider’s last favorite hides its ring, and rediscovery preserves that choice.
- [x] 2026-11-25: Agents chip counted test fixtures. `test/clanker-agent.test.js` wrote its fake jobs into the real `~/.clanker/jobs/<chat>` because the chat's shell exports `CLANKER_CHAT_ID`; 47 test runs left 376 "agents" in one chat. The test now uses its own `CLANKER_HOME` and chat id and removes its temp folders.

**Next:** choose an actual provider before extracting interfaces.

**Done when:** the selected provider runs through the real turn lifecycle and reports supported usage without fabricated prices or reset rules.

## Needs investigation

### TELEMETRY-01 · Agy telemetry in Clanker

- [ ] Extend the CLI telemetry switch when Agy offers a launch override for its headless stream, or when Clanker adopts ACP (see ACP-01). Re-checked on `agy 1.5.18` (2026-11-26): headless `agy` still rejects `--disable-telemetry` (ACP-only), `settings.json` schema explicitly ignores `enableTelemetry`, and no telemetry env var exists. All Clanker `agy` launches (including `session-warmup.js`) pass `--settings '{"showFeedbackSurvey":false}'` while the switch is off; Google saves [Enable Telemetry](https://antigravity.google/docs/settings#ai-credits-and-feedback) with the account. Verify both toggle states without changing the account preference.


These come from recent performance reviews, not new confirmed defects. Reproduce or measure before changing behavior.

| ID | Follow-up and next action | Completion criterion / evidence |
|---|---|---|
| PERF-RAM-01 | (Requested 2026-11-25) Investigate why VS Code + Clanker Controller are very RAM-intensive on low-RAM machines and propose/implement drastic RAM reductions without reducing quality. Profile extension-host heap (retained chat sessions, transcripts, tool outputs, file watchers, timers), webview renderer processes (multi-window `retainContextWhenHidden`, Liquid Glass SVG/canvas caches, DOM/history accumulation), spawned CLI processes, and VS Code / language-server contributors; design aggressive safe cleanup/eviction lifecycle for idle chats and caches. | Measured RSS/heap breakdown across VS Code, extension host, webviews, and CLIs before and after cleanup optimizations, with concrete drastic RAM reduction and zero loss of quality, drafts, or active work. |
| UI-01 | Reproduce controls reported as covered at the fixed composer's lower edge at 900, 420 and 320 px. Distinguish detector errors from product defects. | Resolve or disprove each finding using the same scenario. [Chat performance](docs/chat-performance.md); local reports may be absent on another checkout. |
| VOICE-01 | Long dictation (built 2026-11-08: 5-minute segments, 7-day archive, recovery command, then transcription and cleanup while recording, silence trimming and per-chunk cleanup fallback; see [Voice input](ai-chat-panel/README.md)) is verified with unit tests, real ffmpeg and a dry run over a real 30-minute recording, but the live pipeline has not run inside the IDE yet. After a reload, record 10+ minutes, check `meta.json` `finishMs` in the recording folder, and note Groq's audio-seconds-per-hour limit (free tier believed to be 7,200 s). Possible follow-ups: `reasoning_effort: low` for the cleanup call (needs the router to forward it; unverified against Groq), a pause button, and overlap at segment boundaries. | A real long recording ends up complete in the composer with a short wait after the hotkey, or the failing step is recorded here. |
| VOICE-02 | Composer learning now requires replacing typed or transcribed text. Skill selections and repeated mentions do not auto-add words. Per-project voice dictionary (built 2026-11-18, no AI: see [Managing the dictionary](docs/microphone-dictionary-review.md)) is verified with unit tests, a browser test of Settings and a copy of the real dictionary, but not in the live IDE. After a reload, open Settings → Voice → Dictionary, click **Scan all projects**, read the per-project list, then dictate in two projects and note which names still need correcting. If the ranking stays noisy, tune `lib/voice-scan.js` first; only then consider an optional AI rerank of a short candidate list (no project files uploaded). | Fewer project terms need correcting in real dictation, or the noisy words are recorded here. |
| PERF-01 | Whole-reply Markdown parsing while streaming is done (incremental, see the overnight pass above). Still open: collapsed tool-body allocation, accumulation of older history pages, lists (a list with blank lines keeps its whole block in the re-rendered tail until a paragraph follows). | Record a representative measurement; optimize only the demonstrated bottleneck while preserving scroll, selection and tool state. [Audit priority 5](docs/performance-opportunities.md). |
| PERF-02 | Measure retained hidden views and original-image thumbnail decoding; consider further suspension, lazy initialization or smaller image previews. | Document measured tradeoffs and preserve drafts, attachments and host-owned running work. [Audit priorities 3 and 6](docs/performance-opportunities.md). |
| PERF-03 | Per-frame image rebuilding fixed; settling masks now encode asynchronously and reuse eight settled geometries, with shared bounded lens tiles. Inner control animations no longer keep stationary geometry polling. Fresh geometry still has readback/map construction and browser raster cost; menu GPU sample max105ms. | **2026-11-25:** releasing a window edge no longer rebuilds dock-sized canvases (narrow lens tiles cut straight into small rim pieces; 2.6 M to 0.6 M encoded pixels per release; see [docs/resize-performance.md](docs/resize-performance.md); byte-identical pieces, pixel-parity render check). Not yet seen in the live IDE: reload the window and drag the divider between a sidebar and a pop-out chat; headless numbers show CPU and allocation, not GPU cost. Still open: GPU cost of the refracted backdrop filters and the goo mask re-rasterising on every drag frame (needs a real display). Regression: `node ai-chat-panel/test/dock-motion.mjs`; benchmark: `node ai-chat-panel/test/dock-performance.mjs --gpu --sidebar --phases=menu`. See `docs/interaction-performance.md`. |
| PERF-04 | A 212-chat history dialog still builds/renders every card on first open. Locale formatting, bubble-read batching and filter-card reuse reduce work, but final repeated samples still have 326–355ms worst frames. | Profile viewport/chunked materialization while preserving complete search/filter/sort, keyboard focus, rename/delete actions, scroll position and release on close. Fixture: `chat-dialog-budget`; timing: `test/interaction-performance.mjs --only=chat-dialog-budget --repeat=3`. |
| PERF-LINUX | Removed perpetual idle status motion and defaulted Linux to lightweight dock glass. A fresh VS Code webview measured 0.5% renderer CPU and 0.1% GPU-process CPU at rest. | [Wayland benchmark and repro](docs/chat-performance.md#linux-wayland-glass). Refractive drag cost remains tracked in PERF-03. |
| UI-04 | The `glass-depth-*` scenarios assert that `.compose-row` has the old goo drop-shadow `filter` (`/10px 26px/`), but under `body.lg-island` the row is `filter: none`, so they stop at that assertion. The probe also reports the transcript running under the top bar and dock (`streamed-reply-chunks`), which is the glass design, and an overlap in `message-dock-hover`. All fail identically on the dock code from before the 2026-11-17 optimization. | Update the assertion to the island state, whitelist the intentional transcript-under-dock overlap in `probe.js`, and re-run the three scenarios clean at 900, 420 and 320 px. |
| STORAGE-01 | Design reviewable retention for completed investigations, reports, shared tool-output blobs and attachment caches. Trace snapshots, backups, forks, schedules and drafts before removal. | Cleanup preserves active/resumable work, originals still referenced and recoverable snapshots. [Storage implementation](docs/performance-implementation.md). |
| HANDOFF-01 | Decide whether a tool call may keep more than the 16,000 characters `recordToolEnd` stores; about 1,100 of 22,800 outputs in real chats stop exactly there, so the chat transcript (`<session>/chats/transcripts/`) can only show them truncated. `tool-output-store.js` could hold longer output losslessly. Only Codex reports an exit code; Claude and Gemini give an error flag, so their failures read `failed: <first line>`. | Measure chat size and save time with a higher cap or blob-backed output before raising it; the transcript marks truncated output until then. [Cross-agent briefings](ai-chat-panel/README.md). |
| PACKAGE-01 | Review an extension packaging allowlist or `.vscodeignore`. **2026-11-25 static audit** (no `vsce` here, so no real `.vsix` listed): the `require` closure from `extension.js` is 112 files, none in `test/`, `types/` or `out/`, all present; `voice-router/lib` is bundled by `package-marketplace.mjs` and covers what the extension reads from it. Found and fixed: the Linux dictation shortcut script lived outside the package (now `lib/clanker-dictate`, published to `~/.clanker/`). Still open: `lib/usage.js` is not required by anything (dead code?), `lib/loop-visual.js` needs `test/ui-tester/site.mjs` and reports "not installed" in a packaged build (intended), and the real `.vsix` file list should be read once with `vsce ls` on a machine with npm. | Verify the packaged file list includes runtime modules, vendor assets and licenses while excluding tests and generated output. [Audit priority 7](docs/performance-opportunities.md). |
| COST-01 | API value follow-ups after the 2026-11-15 price audit: Codex turns saved without token detail still assume 95/4/1 (your logs show 98.4/1.3/0.3, about $25 too high); Gemini 4 Argon doubles on 2026-12-01 per secondary sources only (confirm on Google's page); check whether Antigravity counts cached input as fresh; 342 turns on unlisted models are uncounted. | Each point confirmed or fixed against logs or the provider page; the Â±20% band stays only if the recomputed total still holds it. |

### RUST-01 · Gather evidence for the Rust rewrite

**2026-12-04 · Discovery in progress.** For the next four days, keep improving Clanker in small steps. Ship useful features, fix bugs that affect daily use, and check that the changes work. As v0.2 and v0.3 evolve, use them as a reference for the rewrite. Capture or extend fake-provider fixtures for queue order, quota resets, provider handoff, cancellation, and crash recovery.

- [x] [Recover a crashed IDE turn](docs/milestone-zero/chat/history-and-recovery.md#invalid-snapshots-and-interrupted-replies) with Continue ahead of the queue. Cover saved session reuse, scheduled order, opt-out, and an intentional pause with fake-provider fixtures.
- [ ] After the Gemini usage reset, use the Claude skill and other agents to map how the current app works, compare migration boundaries, and propose a mostly hands-off workflow. Use their findings to choose a first slice and a release target.
- [ ] **Candidate: start with [ChatRun](ai-chat-panel/extension.js#L945).** Keep the compact v0.2 webview and IDE integrations. Put the turn lifecycle behind typed commands and events, then use an existing provider fixture to prove that a prompt can send and stream, stop or finish, and reopen its transcript. Use [the queue tests](ai-chat-panel/test/turn-queue.test.js) as a starting point. Keep v0.2 available as a fallback and leave storage migration, the remote daemon, and broader provider expansion outside this slice.

The earlier estimate for the candidate slice was 320k–900k tokens. Use that as a planning range. If the slice goes ahead, record actual token use and Gemini quota movement separately, then re-estimate the rest. The release target is open, including whether the Rust work starts in v0.3 or follows the tentative v0.4 timing in SERVER-01.

## Planning rules

- [ ] Measure local text quality and latency on Clanker tasks before changing the hosted default. Compare Qwen 3.8 27B on Groq and Ollama with hosted GPT-OSS 120B, then try local GPT-OSS 20B and Qwen 3.5 9B. Use the same English, German and mixed-language dictations, typed prompts, queue examples and routing choices. Track preservation of filenames and measurements, decision accuracy, schema failures, cold and warm timings, and peak memory. [Provider setup](ai-chat-panel/README.md#voice-input)

Consider providers beyond the main coding CLIs, including **Groq**. Keep **Groq** distinct from **Grok** and check billing, quota scope and reset rules per service; don't apply one universal five-hour or 24-hour timer. This is a design constraint, not a task to mark complete.

## Recently closed / reconciled

- [x] Antigravity account chips show OAuth log emails as historical. Only identities read from account storage can trigger a duplicate warning or reject a sign-in.

- [x] Updated the [Clanker UI skill](.agents/skills/clanker-ui/SKILL.md) for the compact Clanker direction. The Atlas shows the same renderer, so it checks workflow coverage rather than a separate design.


- [x] Give queued and scheduled prompts width-aware prompt excerpts, Markdown previews and separate rename metadata. Offer explicit, budgeted cloud title generation and an opt-in single-call Polish/dictation pilot.
- [x] 2026-12-06: Queued prompts now name themselves while they wait (`ChatRun.autoNameQueuedTurns`, only with Chat names = Model fallback, skipped for private projects, one-liners under 36 characters, and combined bundles; `use skill …` lines are stripped first). Fixed the Groq/Cloudflare title fallback: `generateTopicTitle` and Auto's `selectFavoriteModel` asked reasoning models (gpt-oss) for 300 tokens, so the answer was cut off (`finish_reason: length`) or empty; they now get 1024 with `reasoning_effort: low`, and `Groq returned no content` falls over to Cloudflare. Failures are logged (`title`) instead of swallowed. Tests: `chat-title`, `voice-dictation`, `turn-queue`. Not yet seen live (reload the window).
- [ ] Before enabling the title pilot by default, compare cleanup fidelity and latency against plain cleanup on bilingual prompts, filenames, measurements and long recordings.
- [x] Extend transcript drag-selection at the visible edge above the resizable prompt queue.
- [x] Allow multi-select and batch reorder for scheduled and mixed queue rows independently of Combine eligibility.
- [x] Reworked **Group similar prompts** to include Auto and quoted to-dos, apply compatible bundles in one click, and keep the queue paused for visible Undo and Ctrl+Z. Added tests for local fallback, scheduled boundaries, stale queues and restore. [Queue behavior](docs/milestone-zero/scheduling/queued-and-repeating-prompts.md#group-similar-prompts).


- 2026-12-03 · **Reduce visual effects** in Settings > Appearance applies to open chats immediately. It uses solid surfaces and suppresses visual motion, and stops Liquid Glass drawing and observers. Dictation shows a steady Listening label and an input-level indicator, then a Transcribing label. Browser coverage checks persisted startup and toggling in both directions. [Shared policy](docs/dynamic-island-composer-spec.md#reduce-visual-effects).


- 2026-12-03 · Send feedback: rail button and command open a bug/feature form (text, files, diagnostics preview) that files a GitHub issue as the user, tracks it in Your reports with status, and can edit or close it. Issues carry a hidden marker that `.github/workflows/feedback-triage.yml` turns into `bug`/`enhancement` + `from-app` labels, and that the app uses to find a browser-submitted issue again. [Library](ai-chat-panel/lib/feedback.js) · [Form](ai-chat-panel/media/feedback.js) · [Tests](ai-chat-panel/test/feedback.test.js), [UI](ai-chat-panel/test/feedback-ui.mjs).

- 2026-12-03 · Videos play in the editor: VS Code's bundled ffmpeg cannot open WebM/MKV and plays AAC in MP4 silently, so the host probes each clip and serves a cached MP4 (H.264 copied when possible, MP3 sound); without ffmpeg the player says "Needs ffmpeg". Onboarding gains Step 1 · Setup style: Recommended (all six integrations on, opt out in step 4, with a note on what it changes in VS Code and the system) or Custom (all off, opt in). A return to Custom undoes only what Recommended switched on. [Tests](ai-chat-panel/test/video-compat.test.js) · [Onboarding test](ai-chat-panel/test/cli-setup.mjs).

- 2026-12-03 · Settings > Sidebar lets users toggle optional rail controls and preview the real sidebar in place. Tree, Pop out, and Refresh start off. Project and chat limits moved into the same tab. [Sidebar guide](ai-chat-panel/PROJECTS.md).

- 2026-12-03 · Reviewed the unrendered-event ledger across the five provider adapters. Codex search cards keep source links and Detailed shows MCP startup failures. Claude permission denials, retry status and published changes now appear at their respective detail levels. [Audit](docs/provider-outputs-wiki.md#ledger-review--2026-12-03).

- 2026-12-03 · Dictation uses a separate visual meter with an adaptive noise floor and a faster syllable response. Pauses settle to dots, louder syllables keep more height, and hands-free stop still uses the original speech detector. [Browser test](ai-chat-panel/test/voice-start.mjs).
- 2026-12-03 · Manual queue Combine supports Auto prompts and keeps each to-do next to its quoted reply. Selected rows use a tint, and their right-click menu stays open through live tool updates. [Browser scenario](ai-chat-panel/test/ui-tester/scenarios.mjs).
- 2026-12-02 · **Secure Text Transfer** in the composer’s + menu opens a disposable local editor panel and writes an encrypted age file. The recipient keeps their private key outside the agent environment. Plaintext app setup needs a separate credential broker or an age-aware consumer.
- 2026-12-02 · Updated the Milestone Zero wiki (December 2 changes, Secure Text Transfer, sidebar width, Ctrl+B only) and added two rows to the Atlas Compare matrix. [Wiki check](ai-chat-panel/test/atlas-wiki.mjs), [Compare check](ai-chat-panel/test/atlas-compare.mjs).
- 2026-12-01 · Settings > Developer > **Reset & repair** (uncommitted; reload the window). **Repair** (`lib/repair.js`, `repairClanker`) removes temp files older than an hour and lock files of dead processes, sets state files that no longer parse aside as `<name>.broken-<time>` (restoring `projects.json.bak` when it is good), does the same for a typo-ridden `clanker-settings.json`, then re-resolves CLI paths, CLI status and models. **Reset…** asks in place, saves the current settings as `clanker-settings.backup-<time>.json` (Import restores it), resets every `aiChatPanel.*` setting including the protected ones, and clears the saved composer pins and queue height. Neither touches chats, projects, accounts or secrets; both offer a window reload. Tests: `repair.test.js`, `repair-ui.mjs`. Host handlers not exercised in a live window. Open: chat snapshots that fail to parse are still left to `ChatStore`'s own recovery, not reported here.
- 2026-12-01 · Detail level 3 shows the current stretch of steps as one Atlas v0.3 line: chevron, step count, commands, failures and time, plus one bar per step (green done, red failed, pulsing running). Click to unfold the steps under the same rule; folded "N steps" rows share the look, and other levels are unchanged. [Browser check](ai-chat-panel/test/step-strip.mjs).
- 2026-12-01 · 3MF opens in the 3D viewer for ZIP64 archives too (Bambu Studio and PrusaSlicer exports whose model was reported as empty); a model over ~500 MB of XML now says it is too large instead of throwing a string error. Checked against 80 real 3MF files. `ai-chat-panel/test/cad-parsers.test.js`, `ai-chat-panel/test/chat-cad-viewer.mjs`, fixture `ai-chat-panel/test/sample-3mf.js`.

- 2026-12-01 · Steps and the Update Steps checklist now render as flat rows like Atlas v0.3: no card, fill, shadow, icon chip or dividers; only an opened step's output sits on a recessed surface, indented under the row. [Browser check](ai-chat-panel/test/flat-steps.mjs).

- 2026-11-30 · Queued prompts and scheduler polling let idle providers update. The update button lists pending versions on hover and shows progress in the same pill. [Regression](ai-chat-panel/test/cli-auto-update.test.js), [browser check](ai-chat-panel/test/cli-update-animation.mjs).

- 2026-11-30 · Auto checks favorite providers before routing and skips signed-out, missing, or blocked providers. A running Auto turn that loses access requeues its retry ahead of follow-ups when another provider can take it.

- 2026-11-30 · Regenerated the Atlas radio STL from the Rev 2 STEP with OCCT. The STL preserves all seven named solids and the assembly dimensions.

- 2026-12-01 · Smart Fill in the 3D attachment viewer previews the candidate region on hover and commits it on click. [Browser regression](ai-chat-panel/test/cad-3d-tools.mjs).

- 2026-11-30 · Added hatched X/Y/Z sections and size-scaled, animated exploded views to the 3D attachment viewer. Verified both tools on the six Audi R8, Arduino Uno and planetary gearbox stress models, including WebGPU on AMD Vulkan for the gearbox. [Viewer](ai-chat-panel/media/cad-viewer.js), [browser test](ai-chat-panel/test/chat-cad-viewer.mjs).

- Tested Audi R8, Arduino Uno and planetary gearbox in the attachment viewer. OBJ streams up to 512 MiB from disk, dense meshes simplify off the UI thread, and STEP assemblies and IGES use Open CASCADE. SOLIDWORKS and Parasolid need an exchange-format export. [CAD import worker](ai-chat-panel/media/cad-import-worker.js), [Smart Fill and Measure browser check](ai-chat-panel/test/cad-3d-tools.mjs).

- Clipboard uploads, other file-manager drops and scheduled attachments accept up to 64 MiB per file. Oversized uploads show the limit in the composer. [Upload and drop](ai-chat-panel/extension.js), [scheduler](ai-chat-panel/lib/scheduler-queue.js).

- Account notices on the Settings button can be dismissed: × on each error or "switched" row, or Delete on the focused button. A dismissed notice stays hidden while the same problem lasts and shows again once it changes or clears and returns. [launcher.js](ai-chat-panel/media/launcher.js), scenario `settings-notice-dismiss`.

- Settings has its own **Skills** tab (after Models) with search, scope filters, pins and the composer-names switch; the + menu's skill shortcut opens it. [settings.js](ai-chat-panel/media/settings.js), [browser check](ai-chat-panel/test/models-settings-ui.mjs).

- Settings → Accounts now holds the Cloudflare Workers AI sign-in (Account ID, API token, Save and test) next to Groq; Smart routing links to it. Available Models moved to the Models tab above the favorite prompts. [settings.js](ai-chat-panel/media/settings.js).

- A new chat turn dismisses the previous sign-in banner. The provider's pending retry stays queued until sign-in. The development dashboard includes a simulated Gemini-to-Claude send and rebuilds the chat preview from the current panel. [Regression](ai-chat-panel/test/auth-hold.test.js).

- Detail level 2 keeps the latest **Update Steps** checklist per turn. Earlier checklists remain visible at higher detail levels. [Browser check](ai-chat-panel/test/detail-level.mjs).

- 2026-11-29 · Clicking a sent reply quote jumps to the original message, including in paged history. [Browser regression](ai-chat-panel/test/quote-reply-markup.mjs).

- 2026-11-28 · Codex usage now reads live from `codex app-server` (`account/rateLimits/read`, `ai-chat-panel/lib/codex-live-usage.js`), so a reset redeemed outside Clanker shows at once instead of waiting for the next turn's session log (10 s re-read while a window is dry, 60 s otherwise). The same reply lists earned reset credits; `lib/reset-credits.js` stores them with hand-added ones (Claude, Groq and the rest have no source) and Settings > General > **Usage resets** lists them. One reminder each when a reset is 2 days from expiring and when a week is nearly spent with 3+ days left and a reset in hand (`aiChatPanel.resetNotifications`). Verified via `test/reset-credits.test.js`, `test/reset-credits-settings.mjs`, and a live read. Claude's gauge was stale on Linux because `lib/quota-sources.js` read `~/Nextcloud/ClaudeConfig` while Claude Code keeps `~/.claude.json` (`claudeFiles()` now follows `CLAUDE_CONFIG_DIR`, then the home install, then the synced folder). Claude's usage payload carries no reset credits. Antigravity's quota summary has a `bankedResets` list (label, expiry, remaining count; field names read from the agy binary, `parseAntigravityResets`), synced like Codex's; the live account holds none, so only the empty case and a fixture are verified. Open: no "use this reset" button yet (`account/rateLimitResetCredit/consume` exists); Claude and Groq expose no reset credits, so those stay manual.
- 2026-11-28 · Upgraded the composer `+` button (`#attachBtn`) into an upward-opening Liquid Glass menu (`#plusMenu`) featuring pinned favorite skills with custom icons (24 preset SVGs or AI-generated icons via `lib/skill-prefs.js`), **Attach files…** (`Shift+click` direct shortcut), **Add MCP server…**, **Plugins & MCP configs…** across Claude Code, Codex, Antigravity, and Copilot (`lib/cli-extensions.js`), Git worktrees, and quick jump to the Skills browser (now with favorite stars, preset icon grid, and AI icon generator). Selected skills appear as removable attachments and send one instruction line each. Verified via `test/skill-prefs.test.js` and `test/plus-menu-skills.mjs`.

- 2026-11-28 · Reworked the **v0.3 mockup** (`site-v1-proposal/public/v1-ui.html`) into one flat Ink/Paper shell that loads every Atlas screen as a `view=` of the same chat the v0.2 side shows (`tools/ui-atlas/index.html` no longer uses `v03-views.html`): rail with New chat / Manage chats / Find / Settings on top, the detail slider below, projects, folders and recent chats centred, usage at the bottom beside the composer; quieter hover previews (no magnification), reorderable queue, Full Access / schedule / queue-mode buttons back in the composer, the v0.2 model menu, the real Clanker rig on the start screen, a working Find bar, and Agents / Loops / Manage chats / Settings (all six tabs, every v0.2 setting) as flat sheets. Verified with `node ai-chat-panel/test/atlas-v03-shell.mjs` and `atlas-stories.mjs`.
- 2026-12-01 · Built the Takt-R1 radio for real in `~/dev/takt-r1` (own repo, uncommitted): routed 4-layer KiCad board with DRC 0/0/0, JLCPCB zip + BOM + CPL, PlatformIO firmware that builds. Not powered up on hardware. The Atlas "Build a radio" turns 3, 4, 7 and 10 and `tools/ui-atlas/assets/takt-r1-pcb.dxf` now show the real board; the enclosure/STL/STEP/OBJ assets are still illustrative and do not match this board's mounting holes. Open: order the board, check passive LCSC numbers and CPL rotations, bring up on hardware, then regenerate the enclosure from `pcb/takt-r1.kicad_pcb`.
- 2026-11-28 · Reworked the Clanker Atlas **Walkthroughs** so both the 10-turn **Build a radio** hardware story (`tools/ui-atlas/scenarios/radio.json`: Figma -> KiCad PCB & JLCPCB Gerbers -> 3D printable STL enclosure -> ESP32-S3 firmware -> trimmed WAV chime) and the 6-turn **Consultant brief** story (`tools/ui-atlas/scenarios/consultant.json`) live directly inside **Atlas → Screens** (with the `Walkthrough` tab button opening the exact same side-by-side Today v0.2 + Target v0.3 Clanker chat screens via `site-v1-proposal/public/v1-ui.html` and `tools/ui-atlas/atlas-v02-bridge.js`). Verified with `node ai-chat-panel/test/atlas-stories.mjs`.

- 2026-11-28 · Added interactive **3D & 2D CAD support** (`STL` binary/ASCII, `OBJ`, `STEP`/`STP`, `IGES`/`IGS`, `DXF`, and `DWG` with embedded preview + optional `dwg2dxf` conversion) via `ai-chat-panel/media/cad-parsers.js`, `ai-chat-panel/media/cad-viewer.js`, `inline-media.js`, `attachment-docs.js`, `main.js`, `extension.js`, and `lib/markup.js`. Supports inline cards, expanded lightbox, and composer attachments with drag-to-orbit/pan, zoom, view presets (`Iso`/`Front`/`Top`/`Right`), Shaded/Wireframe/X-Ray modes, clickable part/layer highlighting, box area highlighting, one-click selection quoting, and direct **Paint / Mark up** annotation attaching the current CAD view with camera + highlighted part metadata for agents. Verified with `cad-parsers.test.js`, `theme.test.js`, `chat-cad-viewer.mjs`, `chat-inline-media.mjs`, and `npm run check`.

- 2026-11-28 · Added an interactive **Compare** competitor feature matrix tab (`#compare`) to Clanker Atlas (`tools/ui-atlas/atlas-data.js`, `tools/ui-atlas/index.html`) benchmarking 30 daily workflows across Claude Code, Codex, Antigravity / Gemini, and GitHub Copilot against Clanker Controller (grouped into 10 prioritized gaps to add, 5 partial coverages, 5 parity items, 6 Clanker-only edges, and 4 intentional cuts) with verdict/category/provider filters, search, and Ink/Paper theme parity. Verified with `node ai-chat-panel/test/atlas-compare.mjs`.

- 2026-11-27 · Refined the right-rail Detail slider geometry (`32×98px` pill, `66px` track, `22px` thumb) so the thumb sits mathematically concentric (`4px` even margin on all sides at Levels 1 and 5), added glossy Liquid Glass 2.0 specular optics to the pill and thumb, and restyled the hover flyout as a frosted Liquid Glass 2.0 popover. Verified with concentricity geometry assertions and captures in `detail-level.mjs`.

- 2026-11-27 · Failed tool cards (`.tool-card.is-error`) are now hidden at detail level 1 (Minimal), and when a failed tool card stands alone (including at level 2 between hidden siblings) it renders as a pill with zero negative top margin so it never overlaps the model name. Verified in `detail-level.mjs`.

- 2026-11-27 · Detail level 1 (Minimal) now keeps only the latest live `update_steps` checklist visible alongside text replies while hiding earlier `update_steps` calls, step bundles, thoughts, and regular tool cards. Verified with `gemini-update-steps` UI scenario and `detail-level.mjs`.

- 2026-11-28 · Update Steps marks the active item with a glowing dot and bold text. Removed the row fill and outline.

- 2026-11-28 · Removed the model picker’s scrollbar arrows and kept the draggable thumb.

- 2026-11-28 · Draft and sent attachments now share the reply carousel controls. File previews use fixed webview resource roots so opening a file from another folder no longer reloads the chat.

- 2026-11-28 · Image previews support wheel zoom and drag-to-pan. Markup opens at the previewed detail and records strokes in original image coordinates.

- 2026-11-28 · The composer is a taskbar: + and send fixed, pinned tools and skills scroll between them. The + menu lists every control, action and skill with a pin; pins, order and *Show skill names in composer* persist (`composerLayout`). Settings' skill star became the same pin. Verified with `composer-pins.mjs`, `narrow-layout.mjs`, `plus-menu-skills.mjs`.

- 2026-11-29 · Find in chat (`Ctrl+F`) now has a `Replies` filter pill to search only final assistant reply text and exclude tool outputs, diffs, thoughts, questions, and user prompts across both loaded turns and unloaded history (`lib/chat-find.js`, `extension.js`, `media/chat-find.js`, `media/style.css`; verified with `chat-find.test.js` and `chat-find.mjs`).

- 2026-11-29 · Live image generation loading animation for Gemini (`image-generator` subagent / `generate_image`) and Codex (built-in `imageGeneration` / `$imagegen` CLI). Renders a Gemini/ChatGPT-style glowing dot-matrix wave inside Clanker's Liquid Glass image card with a frosted `Generating` + elapsed-time pill (dark/light + provider-tinted), then cross-fades blur-to-sharp into the finished image and deduplicates when markdown repeats the image path. `lib/stream-engine.js`, `media/main.js`, `media/style.css`; verified with `provider-renderings.test.js`, `image-gen-loading.mjs`, `chat-inline-images.mjs`.

- 2026-11-29 · The composer taskbar has two ends: pins on the left and pins next to send (`pinsRight`, dictate by default). Drag across the gap or Alt+←/→ past an end to switch sides; older layouts keep dictate next to send.

- 2026-11-29 · Composer pins show their kind: skills in violet tiles (icon or abbreviation, filled when attached), MCP teal, plugins amber, Clanker tools bare; legend swatches in the + menu heads, tooltips start with "Skill ·". `media/main.js`, `media/style.css`, spec updated; `composer-pins.mjs` asserts it. Individual MCP servers and plugins are not pinnable yet (only the two actions).

- 2026-11-29 · Antigravity signs in without a terminal (uncommitted; reload the window). `agy acp --login` prints and opens the Google link itself (honoring `confirmExternalLinks` before launching, without a duplicate VS Code prompt) and reads the code/callback URL on stdin via `lib/paste-login.js`. The code input now lives inline on the Antigravity card in Settings > General (and onboarding), auto-opened and focused on `loginWaiting`; adding a new Gemini account skips the unsigned-in quota/multi-CLI stall and starts sign-in immediately. After code submission, `CliAccounts` clears the sign-in fault at once, forces a fresh hub/quota connection (`resetConnection(..., { force: true })`), and spins the rail usage ring until a live post-sign-in reading arrives. Tests: `cli-accounts.test.js`, `paste-login-ui.mjs`, `provider-accounts-ui.mjs`. Not yet run end to end against a real Google sign-in.

- 2026-11-30 · The Auto routing flowchart is in the Atlas (**Auto routing** tab, `/atlas/#auto`), and the wiki's [routing benchmark feed](docs/milestone-zero/providers/turns-and-handoffs.md#routing-benchmark-feed) section now describes the new benchmark focus and feeds (uncommitted; the router itself shipped in #12).

- 2026-11-29 · Auto re-decides at the right moments (uncommitted; reload the window). An Auto turn that hits a limit no longer pins "continue" and the queued Auto prompts to that CLI's reset: the limit marks its pool spent at once (`recordUsageLimit` in `lib/quota-bridge.js`), and `ChatRun.rerouteAfterLimit` queues Continue as an Auto turn routed by the request it continues. With every model spent the queue waits (`waitForUsage`, re-checked on each usage reading) instead of pausing. The router (`lib/routing.js`) re-picks among the chat's current CLI every turn (session kept, no handoff) and leaves that CLI only when none of its models can take the turn, the session would be dropped anyway, or the selector's own score gap exceeds `hysteresis`. Tests: `routing.test.js`, `turn-queue.test.js`, `session.test.js`. Not run live against real CLI limits.

- 2026-11-27 · Added the **v0.2 vs v0.3 Style Guide** comparison to Clanker Atlas (`tools/ui-atlas/atlas-data.js`, `tools/ui-atlas/index.html`) covering live component specimens, dark/light tokens, typography, radii/motion, and provider accents, and deployed the free Cloudflare Worker dev dashboard backed by the separate private repo `Alexander-Ettl/clanker-dev-dashboard` and `npm run sync:dashboard` (`scripts/build-dev-dashboard.mjs`), serving `/` (dashboard), `/atlas/`, and `/presentation/`. Verified with `node ai-chat-panel/test/audits/dashboard-and-style-guide.mjs --url=<dashboard-url>`.

- 2026-11-27 · Wi-Fi, network, and non-limit upstream errors now pause the queue with all queued prompts unchanged (preventing follow-ups on other providers from launching automatically) and always output an error card/notice even if retries exit silently. Covered by `provider-access.test.js`, `turn-queue.test.js`, and `session.test.js`.
- 2026-12-06 · An Antigravity result marked ERROR reports the failure and pauses queued follow-ups even when it carries partial reply text. Quota errors retain their reset flow. Covered by `stream-engine.test.js` and `turn-queue.test.js`.

- 2026-11-27 · Usage-reset schedule notices (`.chat-notice.is-schedule`) and context handoff dividers (`.model-handoff-divider`) now appear live while active across all detail levels, then settle and disappear in retrospect at detail levels 1–3 once the model writes back or finishes its task (still visible at levels 4–5). Verified via `model-handoff-divider` UI scenario and `detail-level.mjs`.

- 2026-11-27 · Added the interactive **Takt 01** alarm clock 5-stage Walkthrough to Clanker Atlas (`tools/ui-atlas/alarm-clock.html`, wired into `tools/ui-atlas/index.html` under `#walkthrough/<stage>`), backed by the story in [docs/plans/alarm-clock-atlas-story.md](docs/plans/alarm-clock-atlas-story.md) (Figma industrial design, KiCad 4-layer PCB inspector, interactive 3D STEP enclosure viewer, marked-line C firmware diff, and playable `.wav` ringtone tail trimmer across Ink/Paper themes). Verified with `node ai-chat-panel/test/atlas-alarm-clock.mjs`.

- 2026-11-27 · Find in chat also searches file badges and attachment names, link and file targets, image captions, tool steps (command, output, diffs, questions) and thoughts on screen. A match in a collapsed step or hidden image opens it; a match past a long output's preview loads the full output. `test/chat-find.test.js`, `test/chat-find.mjs`.
- 2026-11-27 · Email addresses and `mailto:` links in chat open the default mail app, including Markdown links whose destination is a bare address. Local `.ics` invite links open through the system calendar association.
- 2026-11-27 · Right-click an HTML file link in chat and choose **Edit** to open it in VS Code. A regular click opens the browser.
- 2026-11-27 · Assistant replies open a mixed-attachment gallery from image previews or media expand buttons. Its arrows include collapsed images and continue through playable audio, video, PDFs, tables and other local files. Files without a preview can be opened in the editor.
- 2026-11-27 · The chat photo editor uses **Attach to Message** to confirm markup and return the edited image to the draft.
- 2026-11-27 · Replaced the Atlas Blender demo with a storybook mushroom cottage material study. Both views were captured in Blender with the same scene and lighting. The comparison highlights the new roof glaze, the material slot and the Clanker sidebar.
- 2026-11-27 · Clanker Atlas highlights the additions in Blender, Onshape and Ableton Live. Hold Space to see the original screenshot, or toggle **Original view** on touchscreens. Verified both views and their highlights in Chromium at desktop and mobile sizes.
- 2026-11-27 · Links and files in a reply are clickable however the model wraps them. An address in bold (`**http://127.0.0.1:4173**`) was plain text, because a bare link was only recognised after a space or `(`. Now links, `www.` addresses, `localhost:5173` and `127.0.0.1:4173`, e-mail addresses, `<angle bracket>` links and file paths (with `:12`, `:12-30` and `#L12` suffixes) are linked after bold, italic, strikethrough, quotes and brackets too, and a trailing `**`, `.` or `)` stays outside the link. `/wiki/Rust_(language)` keeps its closing bracket. Test: `node ai-chat-panel/test/link-formats.mjs` (44 formats). Not yet seen in the live editor: reload the window.
- 2026-11-27 · Three "point, don't explain" shortcuts. (1) **Editor hooks** (`lib/editor-hooks.js`): right-click or `Ctrl+Alt+Shift+L` puts the selected code in the reply bud as `file:42–68`. A red squiggle offers the Quick Fix **Fix with Clanker Controller** (diagnostic, marked context lines, "Fix this error." draft). The terminal context menu sends the selection plus the last command and its exit code. Source Control sends a file's or the repo's Git diff. The binding avoids `Ctrl+Shift+L` because that one is VS Code's Select All Occurrences. (2) **Audio waveform**: chat audio shows a decoded waveform. Click to seek, drag to pick a range, then play it or **Answer** it as `file @ 1:14.2–1:22.8`. (3) **PDF page markup**: a PDF card or its preview can **Mark up page**. The drawing is saved as `<doc>-p<N>-edited.png`, and its sidecar names the source PDF and the page. Tests: `test/editor-hooks.test.js` and `node ai-chat-panel/test/chat-inline-media.mjs`. Not yet seen in the live editor: reload the window and try the Quick Fix, terminal and SCM menus (no headless VS Code host here).
- 2026-11-27 · The Gemini usage ring now shows 0% as soon as Antigravity CLI confirms an individual quota is exhausted and gives its reset time. The confirmation is scoped to the model's pool, survives a stale poll or editor restart, and expires at the reported reset. Covered by the Antigravity quota, stream and queue tests and the sidebar browser fixture.

- 2026-12-06 · Auto no longer asks Clef to pick the model. Clef answers which of the 20 benchmark focuses a request belongs to and how demanding it is; the router picks the cheapest model within a difficulty margin of the leader's fit score (`policy.margin_*`, `cost_tolerance`) in `lib/routing.js`. Clef never sees model names, benchmarks, prices, quotas or the project path (~990 input tokens instead of ~3,600). Why: with the old pick question Clef's choice was near-uniform (1–4 % confidence; 109 of 115 logged decisions fell below the gate) because a decision model scores options in one pass and fell back to model-name priors. Live Clef-flash on 22 + 36 labelled prompts: pick accuracy 23 % → 72–86 %; on 20 held-out prompts 88 % (category 90 %, difficulty 65 % exact, 100 % within one level). Richer category descriptions and an example-based difficulty rubric looked better on the prompts they were written from but not on held-out prompts, so the short labels stay. A model with only a speed label no longer gets a fit score. Docs: [routing-config](docs/routing-config.md#third-party-benchmarks), the wiki chapter [Provider turns, model routing and handoffs](docs/milestone-zero/providers/turns-and-handoffs.md#routing-benchmark-feed) (with refreshed evidence ranges) and the Atlas Auto page (Clef's step now comes before the score table, which shows writing fit and price). Harness (not committed): `out/clef-bench/`. Open: difficulty is the main error source (routine read as complex makes picks pricier); tune margins or the rubric against more held-out prompts.
- 2026-12-01 · v0.3 now carries every v0.2 feature (`site-v1-proposal/public/v1-ui.html`): Settings gained Skills and Developer tabs (agent terminal, settings file, Reset & repair with confirm and status), the 3D viewer axis, per-favorite reasoning/permissions/instructions, Codex and Antigravity account switching, Architect/Editor models, the Auto-Verify command and Auto-scan; the composer has Plan mode and the Auto Prism mark, the model menu offers Copilot sign-in, **Ask** shows an approval row, and agent changes show a hand-off line; the media screen opens `.md` formatted. Verified with `node ai-chat-panel/test/atlas-v03-shell.mjs` (new parity assertions), `atlas-stories`, `atlas-compare`, `atlas-wiki`. Not mocked: agent questions, turn undo/diff beyond the existing buttons, and the sign-in card inside the chat.
- 2026-12-01 · Wiki and Atlas now cover Reset & repair, the Markdown file preview, the gliding Settings/Agents tabs and the light-mode glass. Wiki: new December 1 table in the [field guide](docs/milestone-zero/README.md), a [Reset and repair](docs/milestone-zero/operations/host-and-background-services.md#reset-and-repair) section and a [Markdown preview](docs/milestone-zero/chat/composer-and-editor-input.md#preview-markdown-files) section. Atlas: a **Reset and repair** screen (`settings-developer`, with a simulated result) and a Markdown attachment in **Media and files**. The Atlas's "Today" UI comes from the generated `site-v1-proposal/public/real-ui`, rebuilt with `node scripts/build-deck-ui.mjs`. The target design has no Developer tab yet.
- 2026-12-01 · Upgraded the Auto router's benchmark pipeline (`lib/benchmark-feeds.js`, `lib/model-benchmarks.js`, `lib/routing.js`, `lib/routing-runtime.js`) to a two-tier daily + weekly schedule: daily BenchLeader (300+ benchmarks per reasoning effort + live blended API pricing and output speed), expanded Epoch AI (+FrontierSWE, FrontierCode, SciCode, APEX-Agents), LMArena (parallelized with `llm.ing` CC-BY-4.0 fallback) and Artificial Analysis; weekly BenchCAD 2.1, EEBench, PCBBench (complete 120/120 runs only), Spline Arena and Design Arena (`llm.ing` 3D/GameDev/UI/DataViz). Preserved per-effort variant scores (`efforts`), switched `Cost` to live blended pricing when available, added 4 engineering/3D/gamedev focuses (20 total), added per-feed `stale` retention, and updated the Milestone Zero wiki (`docs/milestone-zero/providers/turns-and-handoffs.md`), `docs/routing-config.md`, and `docs/model-selector-flow.html`. Requires an editor reload.
- 2026-12-01 · Auto routing reads attachments and quotes correctly. Scheduled and queued Auto tasks with an image now require a vision model and send Clef the image, like live chats. GIF and WebP count as images, and the routing copy converts them with ffmpeg (Windows keeps System.Drawing for PNG, JPEG and GIF). A quoted answer (`>` lines) no longer drives the keyword hint or `latest_request`: Clef gets it as `quoted_reply` context, and the offline fallback ignores it. Claude and GPT through Antigravity are judged by Antigravity's Claude and GPT pool only, not the Gemini pool or Claude Code's Opus window (`lib/routing.js`, `lib/routing-runtime.js`, `lib/auto-router.js`).
- 2026-11-30 · Auto's model choice uses many more benchmarks, and only for models you can select. The router detects the kind of work (16 focuses: visual, backend, devops, security, research, planning, writing, language, math, studying, legal, medicine, finance, data, builds, general) and gives Clef only the 3–5 benchmarks that matter for it, for eligible candidates only. New free daily feeds (`lib/benchmark-feeds.js`): LMArena categories (CC-BY, no key), Epoch AI (GPQA Diamond, FrontierMath, SimpleQA Verified, CursorBench, ARC-AGI-2; CC-BY, no key) and the Artificial Analysis free tier (now `/models/free`; the old endpoint needed Pro). Data is kept only for model families in the catalog, and each feed keeps its previous values if a refresh fails. Saved former default classifier prompts now upgrade to the current default, and `routing-config.json` stores only customized prompts. Gemini 4 Hydrogen is added to the bundled table. Security has no current free benchmark (AA's cyber index needs Pro). See the [flowchart](docs/model-selector-flow.html). Requires an editor reload.
- 2026-12-04 · Resuming a scheduled-only queue shows its usage and sign-in checks in the transcript at every detail level. Slow queue loads, Codex sync and network checks also use the existing preparation status.
- 2026-11-26 · A prompt waiting after a cold start now says so. A queued (or sent) prompt could wait a minute on the model list, the usage numbers, a CLI updating itself, free memory or a sign-in check, with no sign in the chat. `ChatRun.gate` (extension.js) announces any wait longer than 400 ms (`startWaiting`: stage, label, since) and withdraws it; the page shows a "Getting ready" bud between the queue and the composer with what it waits for, "your prompt sends as soon as this finishes", a moving bar (determinate when the host sends `progress`) and the elapsed seconds. Quick waits stay silent. Tests: `test/turn-queue.test.js` (last test) and `node ai-chat-panel/test/start-waiting.mjs`. Not seen in the live editor: reload the window and start VS Code with a queued prompt. The waits are not measured individually yet; the bud's label says which one it is.
- 2026-11-26 · Sending a prompt no longer jumps. Rendered at a fixed 60 fps, the conversation moved 130px in one frame to a new message (idle chat), 94px when the first prompt was queued and 48px for the next, because the queue strip took its full height at once and `--dock-h` caught up a frame later. Now the strip tweens its height, `--dock-h` follows in the same frame (on `.transcript`, so it no longer wakes the theme palette observer every frame), a new message is reached with a damped-spring scroll, and the sent text's box settles. Peak is about 15px per frame over 215 to 335ms. Regression: `node ai-chat-panel/test/send-motion.mjs` (fails with the old numbers on the old code); see [Sending a prompt](docs/dynamic-island-composer-spec.md). Not yet seen in the live editor: reload the window; headless frames show geometry, not GPU cost.
- 2026-11-25 | Chat links use a single opener and open directly by default. Chat Settings > General has an optional confirmation.
- 2026-11-25 · Sidebar screenshot checks and startup and interaction benchmarks now run headlessly by default. Use `--headed` for an explicitly visible run.
- 2026-11-25 · CONTEXT-RESET: the context gauge fell back to a few tens of thousands of tokens because Clanker's router assumed a 128k window for models with no configured window and started a new CLI session at 80% of that (14 times in one chat, logged in `session/routing.jsonl` as "target context threshold"); it now measures against the window the panel knows ([routing.js](ai-chat-panel/lib/routing.js), test in `turn-queue.test.js`). Every context loss the user did not ask for now leaves the compaction divider with the reason: the CLI's own compaction (Claude `compact_boundary`, Codex `contextCompaction`), a fresh session from routing, a refused resume, and an unexplained fall of the gauge ([context-reset.js](ai-chat-panel/lib/context-reset.js), `test/context-reset-divider.mjs`). Not yet seen in the live editor. Open: the "provider changed" route clears the sessions of every agent, not just the target's.

- 2026-11-27 · Changed `aiChatPanel.cliTelemetry` default to `true` so Clanker respects each CLI's own telemetry settings by default; turning it off still injects opt-out overrides for Codex, Claude Code, and Agy feedback surveys. [CLI launch overrides](ai-chat-panel/lib/cli-telemetry.js).

- 2026-11-22 · LINUX: every Windows-only code path now has a Linux counterpart (see README, Platform), including `antigravity-usage-statusbar` `/proc` + `ss` discovery, and is verified on an Ubuntu 24.04 QEMU VM (VS Code 1.147 installed via `install-extension.mjs`, full unit suite 785/785 pass + 1 Windows-only skip, `npm run check`, `verify:models`, 11 real-tool X11/PulseAudio/MPRIS/dunst/systemd-inhibit/proc/killTree/ffmpeg checks, and 6 Wayland Sway `wl-copy`/`wl-paste`, statusbar RPC, `StreamEngine` turn/cancel, and XDG recovery checks). Fixed `image-shrink.js` nested `min()`, `keep-awake.js` `--what=sleep`, `antigravity-usage-statusbar/antigravity.js` Linux discovery, and Voice Settings narrow-sidebar wrapping / unsupported hotkey button hiding. **Open (physical hardware only):** sign in to real CLIs and dictate with a real physical microphone on a Linux desktop.

- 2026-11-19 · CHAT-RECOVERY: Antigravity package cleanup coincided with loss of chat history and project icon settings. The live store moved outside the extension-ID directory. Signed chat snapshots and independent local backups recover overwritten and missing history and preserve deliberate deletion. [Storage and recovery](docs/chat-recovery.md).

| Date | Item | Evidence |
|---|---|---|
| 2026-11-17 | Copilot chat output: turns ran `copilot -p` in text mode and the provider's `normalizeEvent` had only placeholder mappings, so every stdout line became a delta with its line break stripped. Tool-call log lines and the reply ran together in one paragraph. Turns now run with `--output-format json --stream off`; `session.start`, `assistant.message`, `assistant.reasoning`, `tool.execution_start`/`_complete` (edit/create with diffs, `report_intent` hidden, subagent-internal steps skipped), `session.error`/`warning` and the final `result` record map to session, text blocks, thoughts, tool cards, notices and turn completion. | `lib/providers/copilot.js` (`commandFor`, `normalizeEvent`); tests in `test/providers.test.js`. |
| 2026-11-17 | Copilot models: discovery ran `copilot models --json`, a command the CLI does not have, so Settings always showed the five hard-coded fallbacks. It now asks the CLI's ACP server (`copilot --acp`: `initialize` + `session/new`, no prompt) for the account's model list, the same one `/model` and VS Code's Copilot show; disabled models are left out, the account's current model is the default. The empty probe session folder is removed again. There is no fallback list: when discovery fails, Settings > Models shows the reason under Copilot (also in the log) and drops its cached models. | `lib/providers/copilot.js` (`discoverModels`, `parseAcpModels`, `removeProbeSession`), `lib/cli-tools.js` (`fetchModels`, `CliHub.modelErrors`), `media/settings.js`; tests in `test/providers.test.js`, `test/cli-tools.test.js`. |
| 2026-11-17 | Copilot sign-in: VS Code's `copilot` shim on PATH (without the real CLI behind it, it exits 127 with "GitHub Copilot CLI was not found") is now treated as *not installed*, not *not signed in*. Its button reads **Install & sign in** and runs the shim in a setup terminal, where it offers the install. `copilot login` always runs in a visible terminal (device code, token storage prompt), never as a hidden background run; closing the terminal checks again. The CLI's own install places are tried before PATH. | `lib/providers/copilot.js` (`terminalLogin`, `missing`), `lib/cli-accounts.js` (`fix`, `connect({ force })`, `terminalClosed`); test in `test/cli-accounts.test.js`. Requires an IDE reload. Open: `copilot --version` cannot tell a signed-out account, so that only shows after a failed turn. |
| 2026-11-17 | Log viewer: Settings › General › **Logs** (or the *Clanker Controller: Show Logs* command) lists extension errors, webview messages whose handler threw, uncaught webview errors and rejections, console warnings and every error/warning notification the extension shows; Debug level adds each click and each webview message, and errors name the click just before them. Entries expand to their stack, can be copied or put into the composer (*Ask in chat*). The same log goes to the "Clanker Controller" output channel (*Show Log in Output Panel*). | `ai-chat-panel/lib/log.js` (shared logger, 2000 newest entries in memory), `media/error-report.js` (loaded first in the webview), `media/log-viewer.js`; `ChatWindowHost.receive` wraps every webview message; `test/log.test.js`. Requires an IDE reload. |
| 2026-11-17 | Sluggishness: typing in the composer ran at 11 to 15 frames per second in a long chat because the dock's rim refraction was one full-size SVG filter (displace, blur, then mask), which re-ran on every keystroke. It is now thin strips along each shape's edge with CSS masks, so typing damages no backdrop filter (about 64 to 96 ms per frame down to about 17 ms, the same as having no dock glass). Also: the island follow loop checks `getAnimations` every sixth frame instead of every frame, big images are set on elements instead of inherited custom properties, `--dock-h` is only written when it changes, the glass scan ignores the transcript, and lens tiles copy their identical middle columns. Dark, light and a high-contrast stripe test render within 13/765 of the old dock. | [Chat performance](docs/chat-performance.md), "Dock glass"; `ai-chat-panel/test/liquid-glass.test.js` (strip coverage, byte-identical column copy). |
| 2026-11-16 | Light mode: the chat, rail and settings webviews follow the IDE's colour theme live (`body.vscode-light` / `vscode-high-contrast-light`). The dark palette is unchanged; colours now go through tokens at the top of `style.css` (`--ink`/`--sheen` channels, `--charcoal`, `--panel*`, `--fg-*`, `--shadow-k`/`--well-k`) or `light-dark()`, and the painted message bubbles repaint on a theme switch. | `ai-chat-panel/media/*.css`, `bubble-shape.js`; `test/theme.test.js` guards against new dark-only literals; `node scripts/readme-shots.mjs --theme=light` renders the README shots light (dark renders pixel-identical to before). Requires an IDE reload. |
| 2026-11-15 | API value corrected: Claude turns are priced from token counts (Claude Code's own figure ran about 1.8x too high for Sonnet 5.x), Sonnet cache-read price fixed, 1-hour cache writes and Gemini 4 Argon added; saved chats rebuild their totals on next start. Total $2,314 to $1,751, October $1,465 to $989. | `ai-chat-panel/lib/api-cost.js`, `ai-chat-panel/lib/api-prices.js`, `ai-chat-panel/test/api-cost.test.js`; README and `docs/images/cost.svg` updated. |
| 2026-11-14 | Modernized onboarding modal (`#cliSetupModal` with Voice, Routing, and `Set up with AI` shortcuts plus `Setup guide` in Settings > General) and added the GitHub Copilot CLI provider foundation (`ai-chat-panel/lib/providers/copilot.js`) with descriptor runner hooks (`commandFor`, `normalizeEvent`) in `StreamEngine`. | `ai-chat-panel/lib/providers/copilot.js`, `ai-chat-panel/lib/providers/index.js`, `ai-chat-panel/lib/stream-engine.js`, `ai-chat-panel/media/settings.js`, `ai-chat-panel/media/main.js`; verified with `providers.test.js`, `cli-accounts.test.js`, `cli-setup.mjs`, and `settings-general` UI tester. |
| 2026-11-14 | Live elapsed timer on running tool cards (`.tool-card .tool-time`) plus persisted `startedAt` and `durationMs` across reloads, completion, and interruption, and right-click Copy / Download actions on attached images and lightboxes preserving original or renamed filenames. | `ai-chat-panel/extension.js`, `ai-chat-panel/media/main.js`, `ai-chat-panel/media/style.css`; unit tests in `turn-queue.test.js`, `message-dock.mjs`, and UI scenarios `tool-running-timer`, `attachment-image-actions`. |
| 2026-10-26 | ATT-03: Click PDF references and attachment chips to open them in the editor, like Explorer, including Markdown links and filenames shown as code. Verified Codex's `[label](</C:/.../file.pdf>)` format with spaces and Unicode against the supplied screenshot. Uses the editor?s registered viewer for every document size. | `ai-chat-panel/media/main.js`, `ai-chat-panel/extension.js`; host regression in `turn-queue.test.js` and browser scenarios `pdf-file-links`, `codex-pdf-file-links`. |
| 2026-10-22 | Repository organization and backlog review requested by the user; replaces the old â€œremind me to clean up laterâ€ task. | README navigation, documentation index, archive labels and generated screenshot relocation. Runtime folders retain their installed paths. |
| 2026-10-22 | Earlier performance audit's hidden-dialog rendering, lazy highlighting, byte-bounded caches/logs, compressed tool output and serialized checkpoints already have implementation records. | [Rendering and persistence improvements](docs/performance-implementation.md). Remaining investigation is listed above; don't repeat the audit's original implementation order. |
| 2026-10-22 | Original loop-manager frontend brief already says it was superseded by the built UI. | [Historical brief](docs/archive/claude-investigation-manager-prompt.md); LOOP-01 tracks subsequent loop work. |

## Maintaining this file

Give each new task a stable ID, status section, concrete next action and completion criterion. Record the request date when known; don't invent dates or priorities. Keep detailed designs in `docs/plans/` and link them here. Deferred means wait until selected; needs investigation means no confirmed fix yet.

When work finishes, remove its open checkbox and leave a short dated evidence link in Recently closed. Keep that section short; Git retains older history. Move superseded plans to `docs/archive/`, update incoming links and label them historical. Never silently drop an unresolved user request because it is old.
- [x] **Prompt combiner:** the preview now staggers originals into the combined prompt, uses a new stacked-prompts-into-one-card icon, and the local fallback chains related neighbours (synthetic 20-prompt queue: 20 → 10). Combined text opens with "Combined from N queued prompts" and a one-line status-table instruction.
- [ ] **Combiner benchmark:** measure one combined prompt against 2–3 sequential prompts on real tasks (tokens, time, completion quality). Only the prompt text was measured so far; the saving comes from skipping repeated per-turn context, which needs live CLI runs.
