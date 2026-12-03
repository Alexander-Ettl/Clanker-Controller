# Clanker Controller field guide

Milestone Zero describes what the working Clanker Controller does before the Rust rebuild. Start with a workflow or search by command, setting or code identifier.

## Baseline and coverage

This edition describes release 0.2.6 on 2026-12-03 (built on 0.2.5, commit `ffe794b`). Features labeled below as local changes may be ahead of an installed release. [Product inventory](../capabilities.md#L7-L48) · [Command and settings index](operations/entry-point-index.md)

### December 2 local changes

| Task | How it works |
| --- | --- |
| Save a token as an encrypted file | **+ → Secure Text Transfer…** asks you to choose a new `.age` file, then opens a separate panel for an `age1…` public key and the text. Only ciphertext is written, and the text stays out of chat history, drafts and provider requests. [Secure Text Transfer](chat/composer-and-editor-input.md#secure-text-transfer) |
| Widen the sidebar | The sidebar starts as the slim 58 px dock. Drag its left edge to grow the buttons and usage rings. From 148 px it also shows project, folder and chat names with indent guides. [Sidebar width](chat/projects-and-worktrees.md#resize-the-sidebar) |
| Send a running command to the background | Press **Ctrl/Cmd+B**. The **Background** button on the shell card is gone. [Background shell commands](chat/composer-and-editor-input.md#background-shell-commands) |

### December 1 local changes

| Task | How it works |
| --- | --- |
| Fix a broken install | **Settings → Developer → Reset & repair**. **Repair** clears crash leftovers and sets damaged state files aside. **Reset…** returns every setting to its default after you confirm. Chats, projects and accounts stay. [Reset and repair](operations/host-and-background-services.md#reset-and-repair) |
| Read a Markdown file | A `.md` file opens formatted in the preview, with a **Source** toggle for the numbered lines. [Markdown preview](chat/composer-and-editor-input.md#preview-markdown-files) |
| Switch Settings or Agents tabs | The active tab marker glides to the next tab and the pane slides in the direction you moved. Reduced-motion settings turn both off. [Appearance](chat/composer-and-editor-input.md#appearance-and-navigation) |
| Use light mode | Liquid Glass has a lighter rim and softer shadows in light themes, and sliders and switches keep the accent bright. [Appearance](chat/composer-and-editor-input.md#appearance-and-navigation) |

### November 29 local changes

| Task | How it works |
| --- | --- |
| Find an answer in a long chat | Use **Ctrl+F → Replies** to skip prompts and tool output, including in older turns. [Chat history and search](chat/history-and-recovery.md) |
| Follow Gemini at detail level 2 | The steps stay visible. A newer thought can appear until the next steps update or reply. [Thoughts and steps](chat/history-and-recovery.md#read-thoughts-and-steps) |
| Reuse a skill or attach a file | Pin controls and skills on either side of the composer, or use the Explorer’s **Add to Clanker Controller** action. [Composer and editor input](chat/composer-and-editor-input.md) |
| Connect Groq once | Set the key in **Settings → General** for dictation, routing and skill icons. **Routing** links back to the same account. [Groq setup](providers/connections-and-usage.md#groq-key-and-background-usage) |
| Understand an Auto pick | Auto spots the kind of work and compares only the benchmarks that matter for it, for the models you can use. LMArena and Epoch AI refresh daily without a key. See the [flowchart](/atlas/#auto) and [Auto routing and benchmark refresh](providers/turns-and-handoffs.md#routing-benchmark-feed). |

Closing the editor and closing the laptop lid are separate operations. The optional [scheduled runner](scheduling/queued-and-repeating-prompts.md) handles due work while the editor is closed and the machine is awake. The lid-closed agent mode is a v1 proposal. [LID-01](../../TODO.md#L352-L363)

| Area | Behaviors to preserve |
| --- | --- |
| [Atlas](atlas/screens-and-walkthroughs.md) | Compare the current and proposed chat screens using the same radio and consultant walkthroughs. |
| [Chat](chat/history-and-recovery.md) | Project and worktree identity, composer input, transcript rendering, restore and search. |
| [Scheduling](scheduling/queued-and-repeating-prompts.md) | In-chat order, clock and reset gates, durable queue, recurrence and editor handoff. |
| [Providers](providers/turns-and-handoffs.md) | Discovery and identity, session resume, handoffs, output translation, authentication and quota. |
| [Safety](safety/permissions-and-turn-undo.md) | Permission resolution, approvals, diff and undo boundaries, verification instructions and logs. |
| [Voice](voice/dictation-and-recovery.md) | Capture ownership, vocabulary, draft delivery, partial retry and recording retention. |
| [Integrations](integrations/remote-and-editor-bridges.md) | Telegram routing, the Visor command surface, terminal batch confirmation and detached jobs. |
| [Operations](operations/host-and-background-services.md) | Investigation stages, budgets and restart, platform helpers and maintenance. |

## Find a setting

Open **Chat Settings** to choose General, Models, Routing, Voice, Remote, Loops or Developer. At 600 px of sheet width the categories move into a sidebar beside the selected pane. Narrower sheets put the tabs above the settings. Search for a control across categories and select a result to open its pane and highlight the row. [Settings navigation](../../ai-chat-panel/media/settings.js#L239-L252) · [Responsive layout](../../ai-chat-panel/media/settings.css#L91-L154) · [Search selection](../../ai-chat-panel/media/settings.js#L1130-L1154)

## Evidence limits

The command and settings inventory covers the registered surface. Workflow chapters record the transitions checked so far. Edge-case coverage is still open, especially at boundaries between processes, provider accounts and on-disk state. Executable fixtures cover the [closed-editor scheduling rules](scheduling/queued-and-repeating-prompts.md#closed-editor-scheduling-rules) and recovery after a saved reply outlives a failed scheduler acknowledgement.

The offline pass also exercises [editor handoff acknowledgement failure](scheduling/queued-and-repeating-prompts.md#retry-restart-and-editor-ownership), [active-turn account switching and missing sessions](providers/connections-and-usage.md#sign-in-setup-and-account-changes), [drops after panel closure](chat/composer-and-editor-input.md#drops-that-finish-after-panel-closure), and [markup recovery and deletion during backup](chat/history-and-recovery.md#restoring-marked-attachments).

## Verification ledger

The December 2 changes were checked in Chromium: `rail-resize.mjs`, `rail-nested-folders.mjs` and `rail-project-tree.mjs` for the sidebar in dark and light themes, and the Secure Text Transfer panel at three widths plus an age encryption round trip. `rail-glide.mjs`, `chat-folders-ui.mjs` and `project-rail.mjs` have older failures that [TODO.md](../../TODO.md#L151-L153) tracks.

The November 29 update passed 363 focused unit checks covering routing, account and voice settings, editor input, chat search, scheduling and investigations. Chromium exercised detail levels, sign-in, model settings, the voice dictionary and the Atlas walkthroughs. The wiki browser fixture checked search, navigation, source excerpts, raw Markdown and narrow layouts in both the local server and a temporary packaged dashboard.

The table records the November 28 baseline. That pass used temporary stores, Git repositories, simulated CLI streams and browser fixtures. See each chapter for the assertions behind its claims. The new [headless approval and question checks](scheduling/queued-and-repeating-prompts.md#evidence-boundary) failed when cancellation was removed in an isolated copy and passed in the final checkout.

| Check on Ubuntu 26.04.1, Linux x64, Node 24.22.3 | Result |
| --- | --- |
| `npm run check`, `npm run typecheck`, `npm run verify:models`, `npm run verify:bridge` | Passed. The bridge used the compiled Visor checkout and a simulated host. |
| `npm test` | 1,131 passed, zero failed after the installed-version fixes. Two skips covered recorded provider replay with an empty fixture directory and the Windows-only native screenshot clipboard case. |
| Chat browser fixtures | Provider output, queue editing, paste, Find in chat, inline media, CAD, provider accounts, Models settings, Skills, turn diff, compliance, voice and auth passed on Chromium. |
| `npm run test:loops-ui` | 34 passed. Chromium checked delayed options and incoming run updates, keyboard selection, launcher and Settings placement, resumed stages and saved Find only configuration. |
| `npm run ui:atlas`, `node ai-chat-panel/test/atlas-wiki.mjs`, `npm run sync:dashboard -- --out=<new-temp-dir>` | Atlas and the packaged dashboard passed workflow navigation, section and identifier search, keyboard, narrow viewport, raw Markdown and source excerpt checks. |

The closed-editor fixes cover saved chat holds, early resets, missed turns and signed recovery. Other regressions cover [Codex account selection during retry](providers/connections-and-usage.md#sign-in-setup-and-account-changes), [partial undo](safety/permissions-and-turn-undo.md#file-changes-and-rollback) and [cancelled dictation](voice/dictation-and-recovery.md#retry-and-retain-the-original-audio).

## Live evidence

| Owner or backlog item | Evidence still needed |
| --- | --- |
| Alex, v0.3 acceptance | Name the working daily-driver revision. Recheck navigation, queue, editor hooks and recovery in the installed host, including OS drop delivery and panel closure. The Atlas v0.3 screens are design mockups. |
| Provider owner, PROVIDER-02 and AGENT-01 | Collect redacted recordings and run all four signed-in CLI workflows, including native resume, tool or approval, expiry, rate limit and account switching where supported. Verify live Codex mirror and cross-vendor jobs. |
| Scheduler owner, SCHED-01 | Exercise installed Windows and Linux timers overnight through sleep, wake and editor reopen. The two-process fixture covers stale lock takeover. The installed timer and real provider shutdown still need observation. |
| Platform and voice owners, LINUX-01 and VOICE-01 | Test real mic and audio recovery, KDE Wayland shortcut and focus, native Windows hotkey and clipboard, IPC re-entry and restart. macOS remains untested. |
| Integration and loop owners, LOOP-01 | Observe Telegram pairing and webhook delivery, Visor in an installed editor, and quota exhaustion and resumption in an overnight loop. |
| Android Studio owner | Pin the Android Studio and JBR versions. Probe JCEF webview loading, typing/focus, shortcuts, clipboard, drag-and-drop and the proposed UDS host path. |

The proposal orders the work as v0.2 feature parity, working and accepted v0.3 UI, formal M0, Rust core, then clients. Formal M0 requires the accepted revision, the four-provider suite and the Android Studio JCEF probe. Until then, the wiki supplies the current transition rules, storage boundaries and offline checks that a Rust implementer can compare against. [Milestone timeline and gates](../../site-v1-proposal/public/index.html#L2070-L2108)
