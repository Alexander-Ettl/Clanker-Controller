# Clanker Controller 0.3.3 field guide

This guide describes what Clanker Controller 0.3.3 does, workflow by workflow, and serves as the reconciled daily-driver baseline for the v0.4 Rust core. Start with a workflow or search by command, setting or code identifier.

## Version and coverage

This edition describes the accepted Clanker Controller **0.3.3** daily-driver baseline (`main` + reconciled working-tree fixes on 2026-12-07). [Product inventory](../capabilities.md#L7-L48) · [Command and settings index](operations/entry-point-index.md) · [Rust Slice 1 contract](../rust-discovery.md#L1-L185)

### Highlights

| Task | How it works |
| --- | --- |
| Read a step without opening it | Rest the pointer on a closed step for a second. A card shows the command and output, code, diff, pictures or players the opened step would show. [Preview a step on hover](chat/history-and-recovery.md#preview-a-step-on-hover) |
| Attach the file you have open | A dashed chip above the composer suggests the open editor file. Click it to attach. **Settings → Chats & Sound → Suggest open file** turns it off. [Suggest the open file](chat/composer-and-editor-input.md#suggest-the-open-file) |
| Review a document, image or model | **Review in preview** highlights, strikes through and comments on a PDF, Word document or text file and attaches an annotated PDF copy. **Comment on a spot** pins a note to an image or 3D model. [Review](chat/composer-and-editor-input.md#review-a-document-image-or-model) |
| Report a bug or ask for a feature | **Send feedback** on the rail files a GitHub issue under your account and tracks it under **Your reports**. [Send feedback](chat/composer-and-editor-input.md#send-feedback) |
| Save a token as an encrypted file | **+ → Secure Text Transfer…** asks you to choose a new `.age` file, then opens a separate panel for an `age1…` public key and the text. Only ciphertext is written, and the text stays out of chat history, drafts and provider requests. [Secure Text Transfer](chat/composer-and-editor-input.md#secure-text-transfer) |
| Customize, drag and widen the sidebar | **Settings → Sidebar** pins everyday actions and toggles nested folders vs. a flat project list (`aiChatPanel.railProjectFolders`). Drag the left divider to widen the rail (from 148 px it shows project, folder and chat names), use pointer drag-and-drop to group projects or move chats across projects with Undo. [Sidebar width and drag](chat/projects-and-worktrees.md#resize-the-sidebar) |
| Send a running command to the background | Press **Ctrl/Cmd+B**. [Background shell commands](chat/composer-and-editor-input.md#background-shell-commands) |
| Fix a broken install | **Settings → Developer → Reset & repair**. **Repair** clears crash leftovers and sets damaged state files aside. **Reset…** returns every setting to its default after you confirm. Chats, projects and accounts stay. [Reset and repair](operations/host-and-background-services.md#reset-and-repair) |
| Read a Markdown file | A `.md` file opens formatted in the preview, with a **Source** toggle for the numbered lines. [Markdown preview](chat/composer-and-editor-input.md#preview-markdown-files) |
| Play a video | WebM, MKV and phone clips play from a cached MP4 copy made with ffmpeg. [Open files and media](chat/composer-and-editor-input.md#open-files-and-media-from-a-reply) |
| Follow a long task | At the default detail level the current steps are one line with a bar per step. Thoughts show as gray text under a brain icon, persist across reloads and `Ctrl+F` search, and a running command keeps the frosted Thinking pill with a softly pulsating tool icon and both command and total prompt timers. [Thoughts and steps](chat/history-and-recovery.md#read-thoughts-and-steps) |
| Watch 3D and CAD models build live | When an agent builds or renders in Blender, SolidCraft, build123d, CadQuery, OpenSCAD or FreeCAD, an interactive 3D preview card hot-swaps revisions (`v1 → v2…`) while keeping your camera angle, with Cycles studio renders and a **3D \| Render** toggle. [Open files and media](chat/composer-and-editor-input.md#open-files-and-media-from-a-reply) |
| Share or import a chat locally | **Manage Chats → Share chat…** selects completed turns, highlights scrubbed secrets and personal data, blocks private projects, and saves `.clanker-share` or copies Markdown. **Open shared chat** opens received files read-only with **Fork into new chat**. [Share a chat](chat/projects-and-worktrees.md#share-a-chat) |
| Mix Antigravity subscription and Gemini API keys | Under **Settings → Accounts → Antigravity**, store up to eight Google AI Studio keys with weekly or monthly spend caps, choose **Billing priority** (**Auto — save API budget**, **API first**, or **Subscription first**), and auto-switch when capped or limited while per-call mid-turn guards stop runs before exceeding the cap. [Gemini API key pool](providers/connections-and-usage.md#gemini-api-key-pool) |
| Sign into another account without switching | Right-click a non-active account pill and choose **Sign in without switching** to authenticate in its isolated profile and inspect usage while active prompts keep running. [Sign-in and accounts](providers/connections-and-usage.md#sign-in-setup-and-account-changes) |
| See Claude's reaction to a prompt | Claude can answer with one emoji, shown on your message like a tapback. [Prompt reactions](chat/history-and-recovery.md#prompt-reactions) |
| Find an answer in a long chat | Use **Ctrl+F → Replies** to skip prompts and tool output, including in older turns. [Chat history and search](chat/history-and-recovery.md) |
| Reuse a skill or attach a file | Pin controls and skills on either side of the composer, or use the Explorer’s **Add to Clanker Controller** action. [Composer and editor input](chat/composer-and-editor-input.md) |
| Connect Groq and Cloudflare once | Set the Groq key and the Cloudflare token in **Settings → Accounts** for dictation, routing and skill icons. **Auto-Routing** links back to the same accounts. [Groq setup](providers/connections-and-usage.md#groq-key-and-background-usage) |
| Use company docs and team skills offline | **Settings → Knowledge** links GitHub or GitHub Enterprise repos to all projects or chosen ones, clones them offline and gates `skills/` and `.agents/skills/` behind a per-repo diff and script review. [Knowledge bases](chat/projects-and-worktrees.md#knowledge-bases) |
| Check spelling and grammar while typing | **Settings → Typing** enables local English/German spelling and optional loopback LanguageTool grammar; next-word suggestions are opt-in (off by default). [Typing assistance](chat/composer-and-editor-input.md#typing-assistance) |
| Understand an Auto pick | Clef says what kind of work a prompt is and how hard. Clanker then takes the cheapest of your models whose benchmarks for that work are close enough to the leader; harder work allows a smaller gap. LMArena and Epoch AI refresh daily without a key. See the [flowchart](/atlas/#auto) and [Auto routing and benchmark refresh](providers/turns-and-handoffs.md#routing-benchmark-feed). |
| Switch Settings or Agents tabs | The active tab marker glides to the next tab and the pane slides in the direction you moved. Reduced-motion settings turn both off. [Appearance](chat/composer-and-editor-input.md#appearance-and-navigation) |
| Use light mode | Liquid Glass has a lighter rim and softer shadows in light themes, and sliders and switches keep the accent bright. [Appearance](chat/composer-and-editor-input.md#appearance-and-navigation) |

Closing the editor and closing the laptop lid are separate operations. The optional [scheduled runner](scheduling/queued-and-repeating-prompts.md) handles due work while the editor is closed and the machine is awake, and on Linux a keep-awake hold blanks and locks the display while the lid is closed. A full lid-closed agent mode is planned for a later release. [LID-01](../../TODO.md#L528-L541)

| Area | Behaviors to preserve |
| --- | --- |
| [Atlas](atlas/screens-and-walkthroughs.md) | Browse every chat screen and the radio and consultant walkthroughs, and read the style guide and provider comparison. |
| [Chat](chat/history-and-recovery.md) | Project and worktree identity, composer input, transcript rendering, restore and search. |
| [Scheduling](scheduling/queued-and-repeating-prompts.md) | In-chat order, clock and reset gates, durable queue, recurrence and editor handoff. |
| [Providers](providers/turns-and-handoffs.md) | Discovery and identity, session resume, handoffs, output translation, authentication and quota. |
| [Safety](safety/permissions-and-turn-undo.md) | Permission resolution, approvals, diff and undo boundaries, verification instructions and logs. |
| [Voice](voice/dictation-and-recovery.md) | Capture ownership, vocabulary, draft delivery, partial retry and recording retention. |
| [Integrations](integrations/remote-and-editor-bridges.md) | Telegram routing, the Visor command surface, terminal batch confirmation and detached jobs. |
| [Operations](operations/host-and-background-services.md) | Investigation stages, budgets and restart, platform helpers and maintenance. |

## Find a setting

Open **Chat Settings** to choose Accounts, Models, Auto-Routing, Skills, Knowledge, Appearance, Sidebar, Chats & Sound, Typing, Voice, Usage & Limits, Safety & Privacy, Remote or Developer. At 600 px of sheet width the categories move into a sidebar beside the selected pane. Narrower sheets put the tabs above the settings. Search for a control across categories and select a result to open its pane and highlight the row. [Settings tabs](../../ai-chat-panel/media/settings.js#L442-L465) · [Responsive layout](../../ai-chat-panel/media/settings.css#L355-L372) · [Search results](../../ai-chat-panel/media/settings.js#L2028-L2084)

## Evidence limits

The command and settings inventory covers the registered surface. Workflow chapters record the transitions checked so far. Edge-case coverage is still open, especially at boundaries between processes, provider accounts and on-disk state. Executable fixtures cover the [closed-editor scheduling rules](scheduling/queued-and-repeating-prompts.md#closed-editor-scheduling-rules) and recovery after a saved reply outlives a failed scheduler acknowledgement.

The offline pass also exercises [editor handoff acknowledgement failure](scheduling/queued-and-repeating-prompts.md#retry-restart-and-editor-ownership), [active-turn account switching and missing sessions](providers/connections-and-usage.md#sign-in-setup-and-account-changes), [drops after panel closure](chat/composer-and-editor-input.md#drops-that-finish-after-panel-closure), and [markup recovery and deletion during backup](chat/history-and-recovery.md#restoring-marked-attachments).

## Verification ledger

The checks below ran on Ubuntu 26.04, Linux x64, Node 24.22.3. They use temporary stores, Git repositories, simulated CLI streams and browser fixtures, and send no prompts to real CLIs. See each chapter for the assertions behind its claims. Chromium fixtures run against the webview with a fake host, so live editor focus, terminal clipboard, OS file handling and JCEF paste and drag-drop stay in [Live evidence](#live-evidence).

| Check | Result |
| --- | --- |
| `npm run check`, `npm run typecheck`, `npm run verify:models` | Passed. |
| `npm test` | 1,623 passed, 0 failed, 2 skipped (includes 7/7 `chat-run-contract.test.js` parity oracle and 27/27 `provider-fixtures.test.js` across 13 real 4-provider CLI recordings). |
| `node ai-chat-panel/test/atlas-wiki.mjs` | Passed workflow navigation, section and identifier search, keyboard use, source excerpts, raw Markdown, the reduced-effects dictation screen and narrow layouts. |
| `node ai-chat-panel/test/atlas-stories.mjs` | Passed the radio and consultant walkthroughs in the single chat frame: DXF, OBJ, STL and STEP previews, the OBJ part list, the **+** and model menus and a 390 px layout. |
| `node ai-chat-panel/test/atlas-compare.mjs`, `node ai-chat-panel/test/atlas-alarm-clock.mjs` | Passed the 36-row provider matrix with its filters and Live Composer (37 controls), and the five Takt 01 design stages in dark and light themes. |

Every evidence link in this guide points to a line range of the current source. A wiki build fails on a link whose file or range does not exist, but it cannot tell whether a range still shows the code the sentence describes, so a change to the source needs a read of the links into it.

## Live evidence

| Owner or backlog item | Evidence still needed |
| --- | --- |
| Alex, daily-driver acceptance | Reconciled against **v0.3.3** + working-tree fixes on 2026-12-07 as the v0.4 Rust core baseline (`chat-run-contract.test.js` 7/7 + 13 real 4-provider CLI recordings). Ongoing live host checks remain for OS drop delivery, panel closure and shadow-testing `experimentalRustCore` once Slice 1 builds. |
| Provider owner, PROVIDER-02 and AGENT-01 | Thirteen anonymized real CLI recordings (`claude 2.1.332` `text`/`tool`/`signed-out`, `gemini 1.5.25` `text`/`tool`/`signed-out`, `copilot 1.0.121` `text`/`tool`/`signed-out`, `codex 0.174.0` `text`/`tool`/`rate-limit`/`signed-out`) replay in `provider-fixtures.test.js` (27/27 passing). Still open: `rate-limit` recordings for Claude, Antigravity and Copilot as encountered, live interactive native resume/approval/account-switching runs, and live Codex mirror and cross-vendor jobs. |
| Scheduler owner, SCHED-01 | Exercise installed Windows and Linux timers overnight through sleep, wake and editor reopen. The two-process fixture covers stale lock takeover. The installed timer and real provider shutdown still need observation. |
| Platform and voice owners, LINUX-01 and VOICE-01 | Test real mic and audio recovery, KDE Wayland GlobalShortcuts portal and focus, native Windows hotkey and clipboard, IPC re-entry and restart. macOS remains untested. |
| Integration and loop owners, LOOP-01 | Observe Telegram pairing and webhook delivery, Visor in an installed editor, and quota exhaustion and resumption in an overnight loop. |
| Android Studio owner (v0.5 JetBrains client) | Android Studio is not installed on this Kubuntu host. When preparing the v0.5 Android Studio client, pin the Android Studio and JBR versions and probe JCEF webview loading, typing/focus, shortcuts, clipboard, drag-and-drop and the proposed UDS host path. Does not block the VS Code / v0.4 Rust core (`RUST-01` Slice 1). |

Until these are observed in an installed editor, the guide supplies the transition rules, storage boundaries and offline checks that any later rewrite can compare against. [Planned milestones and gates](../../site-v1-proposal/public/index.html#L2070-L2108)
