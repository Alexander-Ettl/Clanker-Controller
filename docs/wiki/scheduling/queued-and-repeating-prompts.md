# Queued, scheduled and repeating prompts

Queue a prompt to follow the current turn, schedule it for a clock time or usage reset, or use `/loop` to repeat it. The chat, project and chosen provider travel with the prompt.

Auto routing and queue editing are described below.

## Prompt titles

Queued and scheduled rows show the saved title or as much of the prompt as fits beside the controls and attachments. Hover or tab to the prompt to read the full Markdown prompt. Search still checks the full text. Titles are saved separately from the text sent to the agent. When **Chat names** is set to model fallback, unnamed queued prompts name themselves sequentially while they wait (`ChatRun.autoNameQueuedTurns`), skipping private projects, short one-liners under 36 characters and combined bundles, stripping leading `use skill …` lines, and falling over from Groq to Cloudflare if Groq returns no content. Click a queued row to edit it in place; right-click opens a compact action menu focused on ordering, model switching, **Pause before**, and inline **Schedule prompt** controls. [Queued auto-naming](../../../extensions/chat/extension.ts#L1873-L1920) · [Compact queue menu](../../../extensions/chat/webview-src/scripts/main.ts#L10305-L10395)

The optional `aiChatPanel.promptTitlePilot` setting asks Groq for cleaned text and a title in the same request for short dictations and short drafts run through **Polish**. If the structured request fails, regular cleanup handles the draft. Long dictations receive a local label from the assembled prompt.

## Group similar prompts

**Group similar prompts** pauses the queue while it groups related items using the same model, mode, verification setting
and skills. This includes Auto prompts. Each bundle keeps the original instructions, quotes and attachments in a numbered
checklist. Eligible prompts that do not fit remain in their original slots. Independent scheduled rows are boundaries.

After a successful grouping, click **Undo** or press **Ctrl+Z** outside a text editor to restore the previous prompts and
order. Click **Resume queue** when ready to run the grouped prompts. If the queue changes after grouping, **Split** can still
restore the prompts from an individual unstarted bundle. When cloud grouping is unavailable or finds no match, local grouping
checks shared files, shared topics and requests to record quoted to-dos.

## Queue order and Continue

An in-chat turn can enter the queue while another turn or question is active. Dispatch rechecks sign-in and queue order after planning, so pausing, deleting, editing or reordering a waiting prompt still takes effect during startup. On a provider limit, `aiChatPanel.autoContinueOnLimit` lets the host queue a continuation or preserve the original prompt if the turn never ran. A scheduled reset **Continue** is deduplicated per chat and provider and inserted ahead of that chat's pending work. A known reset time sets a lower bound even when quota is still available. If the earlier **Continue** row was interrupted by a reload, a new limit returns it to pending with the new deadline. Previously the panel reported it as scheduled while nothing would send. [Interrupted Continue regression](../../../extensions/chat/test/scheduler-attachments.test.ts#L224-L240) [Chat dispatch gates](../../../extensions/chat/extension.ts#L1589-L1629) · [Limit handling](../../../extensions/chat/extension.ts#L1916-L1930) · [Scheduled task identity and insertion](../../../extensions/chat/lib/scheduler-queue.ts#L116-L166)

Use **Ctrl-click** (**Cmd-click** on macOS) to select individual rows, or **Shift-click** to select a range. Scheduled and queued rows can move together. Drag a selected row to move the group, or choose **Move to top**. Combine remains available for compatible queued prompts.

Queued and scheduled rows share one order. A future scheduled row at the head holds later prompts in that chat. When synced via `clankerd`, live workspace sync mirrors prompt queues, drafts, active agent presence, and scheduled prompts (`scheduler-queue.json`) across paired editors and the Hub Web UI in near real time. [Mixed-order regression](../../../extensions/chat/test/turn-queue.test.ts#L108-L136) · [Live workspace sync](../../../core/clankerd/src/workspace_sync.rs#L1-L80) · [Extension workspace sync client](../../../extensions/chat/lib/live-workspace-sync.ts#L1-L80)

A scheduled draft keeps the task ID and queue-owned attachments. Replacing the provider or switching Antigravity models clears the old reset deadline unless a new schedule is supplied. The task remains held while editing. [Scheduled draft update](../../../extensions/chat/lib/scheduler-queue.ts#L361-L402) · [Staging, order and reset edit tests](../../../extensions/chat/test/scheduler-attachments.test.ts#L10-L120)

Edit a row in the shared strip to change its text, attachments or model in place. The edit has its own draft and keeps the original slot. A quote added during the edit, including an answer quoted from chat, travels with the prompt on save. When a scheduled edit finishes staging a drop after the panel closes, the host clears the edit hold after a successful save so the row can run. [Queue editor](../../../extensions/chat/webview-src/scripts/main.ts#L3585-L3646) · [Closed-panel save handling](../../../extensions/chat/extension.ts#L2273-L2308) · [Quote and attachment assertions](../../../extensions/chat/test/queue-edit.mts#L196-L242)

## Pause, Stop and failed queue edits

**Pause** lets the running turn finish and keeps later turns held across reopening the chat. Right-click any queued or scheduled row and toggle **Pause before** to place a one-shot barrier on that row: earlier prompts auto-fire normally, then the queue pauses right before the marked prompt and clears the barrier so the next **Play** runs it. Right-click **Schedule prompt** opens an inline 3-mode schedule popover (quota reset, specific time, or relative delay) directly in the queue, and **Unschedule to queue** moves a scheduled row back to the turn queue while preserving its attachments, `pauseBefore` barrier and exact mixed slot order. Arming the composer's scheduler highlights its icon brightly in both light and dark themes. **Stop** interrupts the turn and pauses pending work, while an empty queue stays unpaused. When a Gemini prompt is backed by available [Gemini API key budget](../providers/connections-and-usage.md#gemini-api-key-pool) under the active billing policy, Clanker sends it instead of auto-forcing it into a scheduled quota-wait just because subscription quota reads 0%. If converting a queued prompt to a scheduled task fails, Clanker keeps the original row, releases its edit hold and reports the failure. A failed automatic reset conversion also keeps any rows it could not write. [Pause-before barrier](../../../extensions/chat/extension.ts#L1804-L1816) · [Unschedule to queue](../../../extensions/chat/extension.ts#L4316-L4361) · [Pause-before and unschedule tests](../../../extensions/chat/test/turn-queue.test.ts#L3530-L3592) · [Pause persistence and duplicate Play assertions](../../../extensions/chat/test/turn-queue.test.ts#L1727-L1746) · [Stop assertions](../../../extensions/chat/test/turn-queue.test.ts#L1901-L1912) · [Failed conversion assertions](../../../extensions/chat/test/turn-queue.test.ts#L1697-L1706) · [Reset conversion order and failure handling](../../../extensions/chat/extension.ts#L1333-L1393)

Automatic **Continue** is skipped on Stop, ordinary completion and rate-limit prose. `isLimitNotice` checks only the last non-empty line (≤ 400 characters) so a long partial reply ending in a CLI limit line still schedules auto-Continue behind the reset time while preserving queued follow-ups in order. When a turn actually hits the limit, the front of the strip can contain **Continue**, the interrupted request if it never ran, and matching prompts moved from the chat queue. [Limit detection rule](../../../extensions/chat/webview-src/scripts/limit-notice.ts#L8-L25) · [Limit signal and opt-out assertions](../../../extensions/chat/test/turn-queue.test.ts#L896-L940) · [ChatRun limit contract](../../../extensions/chat/test/chat-run-contract.test.ts#L140-L215)

A prompt sent using **Auto** can switch pools when it hits a real usage limit. With automatic continuation on, Clanker puts **Continue** or the unrun original prompt at the front as Auto, then routes it and later Auto prompts as they reach dispatch. Matching pinned prompts keep their reset wait. If every eligible Auto model is out of usage, the queue waits for a fresh quota reading or reset and tries again without a manual **Play**. A network failure instead pauses the queue with its prompts intact. [Auto reroute and usage wait](../../../extensions/chat/extension.ts#L1267-L1331) · [Queue start and pinned usage gate](../../../extensions/chat/extension.ts#L1461-L1488) · [Reroute and exhausted-pool assertions](../../../extensions/chat/test/turn-queue.test.ts#L2972-L3024) · [Network failure assertion](../../../extensions/chat/test/turn-queue.test.ts#L2592-L2638)

## Early replacement of a quota window

The editor watchdog can release a reset deadline early if the relevant window ends more than two minutes beyond the saved deadline or a fresh undated window reports at least 99% remaining. An exhausted weekly window still blocks it. Clock schedules are excluded. A released deadline becomes due, and dispatch still checks quota and other gates. [Observed reset rule](../../../extensions/chat/lib/scheduler-queue.ts#L471-L482) · [Editor deadline update](../../../extensions/chat/extension.ts#L396-L410) · [Window and gate assertions](../../../extensions/chat/test/turn-queue.test.ts#L377-L405)

## Retry, restart and editor ownership

A failed scheduled turn gets one- and four-minute retry delays before becoming failed on its third failure. An unfinished dispatched task becomes interrupted on reload, and a missing staged attachment is surfaced as a separate status. A user can reschedule a failed or interrupted task. Storage cleanup removes staged copies of done and cancelled prompts after the grace period. Those rows stay finished on reload instead of turning into a missing attachment, which had kept their chats counted as having scheduled work. [Finished staging regression](../../../extensions/chat/test/scheduler-attachments.test.ts#L207-L222) [Queue reload](../../../extensions/chat/lib/scheduler-queue.ts#L69-L112) · [Retry and reschedule rules](../../../extensions/chat/lib/scheduler-queue.ts#L240-L257) · [Failure backoff](../../../extensions/chat/lib/scheduler-queue.ts#L291-L302)

**Clanker Controller: Run Scheduled Prompts While the Editor Is Closed** opens a picker to set up, update or remove the optional Windows Task Scheduler or Linux systemd user entry. The runner checks project reachability, provider availability, queue order and quota. It saves the reply to the owning chat, resumes that provider's native session when present, and stops if a turn needs an answer or approval. [Timer picker](../../../extensions/chat/extension.ts#L6754-L6766) · [Runner selection](../../../extensions/chat/lib/headless-runner.ts#L122-L151) · [Headless interaction failure](../../../extensions/chat/lib/headless-runner.ts#L73-L81) · [Chat and task persistence](../../../extensions/chat/lib/headless-runner.ts#L157-L216) · [Editor handoff](editor-handoff.md)

When the editor watchdog successfully hands a task to a chat, the scheduler acknowledges it as **Sent into its chat**. The provider may still be waiting to start in the chat queue. The closed-editor runner saves the final reply and then acknowledges the task. The two writes can disagree after a failure. An injected acknowledgement failure left the completed reply in history and the task marked interrupted on reload. A second tick made no second send. The task card still allows an explicit retry. [In-editor acknowledgement](../../../extensions/chat/extension.ts#L296-L313) · [Closed-editor save order](../../../extensions/chat/lib/headless-runner.ts#L195-L217) · [Acknowledgement failure regression](../../../extensions/chat/test/headless-runner.test.ts#L220-L235)

Shutdown while quotas are being read leaves the task pending. If shutdown arrives after the dispatched row was written and before the provider starts, the row becomes interrupted without a provider start. [Shutdown timing assertions](../../../extensions/chat/test/headless-runner.test.ts#L471-L500)

If the editor writes the handoff to the chat queue and then fails to acknowledge the scheduler row, the scheduler row reloads as interrupted. The recovered chat queue retains the same task ID and sends its pending copy once. The interrupted row does not itself authorize a second automatic send. Explicitly choosing **Run now** is a separate request. [Editor acknowledgement failure test](../../../extensions/chat/test/turn-queue.test.ts#L2883-L2907)

## Closed-editor scheduling rules

| When a scheduled prompt is due | What happens |
| --- | --- |
| The chat is manually paused or has an unanswered deferred question | The prompt stays pending. Unrelated eligible chats can run. |
| A quota-reset prompt has a future deadline | The runner checks for a replacement quota window under the same rule as the editor. Clock times and failure backoff still apply. |
| The chat was deleted | Its prompt stays pending for review in Scheduled. Only an originally unbound prompt can start a new chat. |
| The prompt's model is not available | The prompt is not run on another model. It is tried again like any failure, then stops with a message naming the model. |
| A project rule blocks the prompt, or the hooks file is broken | The prompt stops at once with the reason. See [lifecycle hooks](../safety/permissions-and-turn-undo.md#lifecycle-hooks-and-repo-trust). |
| A provider returns to a chat after another provider answered | The native session gets the turns since its saved cursor. A missing session can receive the full retained briefing. |

The editor checks saved holds even when the chat has no open panel. The runner checks them again before dispatch. Replies written while the editor is closed use the editor's signed recovery store when configured. [Pause, deferred question, early reset and deletion assertions](../../../extensions/chat/test/headless-runner.test.ts#L247-L291) · [Mixed-provider handoff and signed archive recovery](../../../extensions/chat/test/headless-runner.test.ts#L504-L532)

## Repeat limits

Completion of a clock-scheduled repeat creates the next instance one interval after completion, subject to expiry and run limits. Repeats reject attachments. `/loop stop` cancels waiting repeats in the chat and prevents an in-flight repeat from adding another copy. The confirmation explains that repeats can run while the editor is closed when its scheduled runner is enabled. [Due repeat and successor assertions](../../../extensions/chat/test/headless-runner.test.ts#L323-L334) [Repeat confirmation](../../../extensions/chat/extension.ts#L3015-L3032) · [Runner eligibility](../../../extensions/chat/lib/headless-runner.ts#L124-L147)

The project scan/fix [Loops manager](../operations/investigations.md) is a separate workflow. [Recurrence implementation](../../../extensions/chat/lib/scheduler-queue.ts#L255-L288) · [Recurrence, stop and reload tests](../../../extensions/chat/test/scheduler-recurrence.test.ts#L26-L99)

## Evidence boundary

The closed-editor tests use a fake CLI and temporary chat storage. They check a missing worktree, two competing runners, stale locks, due-task filtering and failure recovery. SCHED-01 still owns installed timer delivery, overnight sleep and wake, and real editor reopening on Linux and Windows. [Closed-editor assertions](../../../extensions/chat/test/headless-runner.test.ts#L100-L176)

A scheduled task whose project differs from its surviving chat cannot start a provider. The closed-editor runner records the failure and can still run an unrelated eligible task. It passes staged attachment paths to the engine even after the original file is gone. [Project mismatch and attachment assertions](../../../extensions/chat/test/headless-runner.test.ts#L294-L321)

Two fake-engine cases exercise an approval request and a question. Both verify cancellation, the persisted retry and the second prompt staying queued. Removing the runner's cancellation in an isolated copy failed both cases. [Headless interaction regression](../../../extensions/chat/test/turn-queue.test.ts#L2640-L2707)
