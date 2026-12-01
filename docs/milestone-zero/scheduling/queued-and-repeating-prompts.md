# Queued, scheduled and repeating prompts

Queue a prompt to follow the current turn, schedule it for a clock time or usage reset, or use `/loop` to repeat it. The chat, project and chosen provider travel with the prompt.

The Auto routing and queue edit updates below describe unreleased behavior in this checkout.

## Queue order and Continue

An in-chat turn can enter the queue while another turn or question is active. Dispatch rechecks sign-in and queue order after planning, so pausing, deleting, editing or reordering a waiting prompt still takes effect during startup. On a provider limit, `aiChatPanel.autoContinueOnLimit` lets the host queue a continuation or preserve the original prompt if the turn never ran. A scheduled reset **Continue** is deduplicated per chat and provider and inserted ahead of that chat's pending work. A known reset time sets a lower bound even when quota is still available. If the earlier **Continue** row was interrupted by a reload, a new limit returns it to pending with the new deadline. Previously the panel reported it as scheduled while nothing would send. [Interrupted Continue regression](../../../ai-chat-panel/test/scheduler-attachments.test.js#L224-L240) [Chat dispatch gates](../../../ai-chat-panel/extension.js#L1480-L1518) · [Limit handling](../../../ai-chat-panel/extension.js#L1795-L1809) · [Scheduled task identity and insertion](../../../ai-chat-panel/lib/scheduler-queue.js#L116-L165)

Queued and scheduled rows share one order. A future scheduled row at the head holds later prompts in that chat. [Mixed-order regression](../../../ai-chat-panel/test/turn-queue.test.js#L66-L94)

A scheduled draft keeps the task ID and queue-owned attachments. Replacing the provider or switching Antigravity models clears the old reset deadline unless a new schedule is supplied. The task remains held while editing. [Scheduled draft update](../../../ai-chat-panel/lib/scheduler-queue.js#L333-L374) · [Staging, order and reset edit tests](../../../ai-chat-panel/test/scheduler-attachments.test.js#L10-L120)

Edit a row in the shared strip to change its text, attachments or model in place. The edit has its own draft and keeps the original slot. A quote added during the edit, including an answer quoted from chat, travels with the prompt on save. When a scheduled edit finishes staging a drop after the panel closes, the host clears the edit hold after a successful save so the row can run. [Queue editor](../../../ai-chat-panel/media/main.js#L3217-L3278) · [Closed-panel save handling](../../../ai-chat-panel/extension.js#L2134-L2169) · [Quote and attachment assertions](../../../ai-chat-panel/test/queue-edit.mjs#L197-L247)

## Pause, Stop and failed queue edits

**Pause** lets the running turn finish and keeps later turns held across reopening the chat. **Stop** interrupts the turn and pauses pending work, while an empty queue stays unpaused. If converting a queued prompt to a scheduled task fails, Clanker keeps the original row, releases its edit hold and reports the failure. A failed automatic reset conversion also keeps any rows it could not write. [Pause persistence and duplicate Play assertions](../../../ai-chat-panel/test/turn-queue.test.js#L1687-L1707) · [Stop assertions](../../../ai-chat-panel/test/turn-queue.test.js#L1863-L1874) · [Failed conversion assertions](../../../ai-chat-panel/test/turn-queue.test.js#L1657-L1666) · [Reset conversion order and failure handling](../../../ai-chat-panel/extension.js#L1248-L1305)

Automatic **Continue** is skipped on Stop, ordinary completion and rate-limit prose. The opt-out still permits a manual continuation. When a turn actually hits the limit, the front of the strip can contain **Continue**, the interrupted request if it never ran, and matching prompts moved from the chat queue. [Limit signal and opt-out assertions](../../../ai-chat-panel/test/turn-queue.test.js#L856-L899)

A prompt sent using **Auto** can switch pools when it hits a real usage limit. With automatic continuation on, Clanker puts **Continue** or the unrun original prompt at the front as Auto, then routes it and later Auto prompts as they reach dispatch. Matching pinned prompts keep their reset wait. If every eligible Auto model is out of usage, the queue waits for a fresh quota reading or reset and tries again without a manual **Play**. A network failure instead pauses the queue with its prompts intact. [Auto reroute and usage wait](../../../ai-chat-panel/extension.js#L1178-L1246) · [Queue start and pinned usage gate](../../../ai-chat-panel/extension.js#L1365-L1392) · [Reroute and exhausted-pool assertions](../../../ai-chat-panel/test/turn-queue.test.js#L2855-L2907) · [Network failure assertion](../../../ai-chat-panel/test/turn-queue.test.js#L2496-L2542)

## Early replacement of a quota window

The editor watchdog can release a reset deadline early if the relevant window ends more than two minutes beyond the saved deadline or a fresh undated window reports at least 99% remaining. An exhausted weekly window still blocks it. Clock schedules are excluded. A released deadline becomes due, and dispatch still checks quota and other gates. [Observed reset rule](../../../ai-chat-panel/lib/scheduler-queue.js#L440-L451) · [Editor deadline update](../../../ai-chat-panel/extension.js#L272-L282) · [Window and gate assertions](../../../ai-chat-panel/test/turn-queue.test.js#L336-L364)

## Retry, restart and editor ownership

A failed scheduled turn gets one- and four-minute retry delays before becoming failed on its third failure. An unfinished dispatched task becomes interrupted on reload, and a missing staged attachment is surfaced as a separate status. A user can reschedule a failed or interrupted task. Storage cleanup removes staged copies of done and cancelled prompts after the grace period. Those rows stay finished on reload instead of turning into a missing attachment, which had kept their chats counted as having scheduled work. [Finished staging regression](../../../ai-chat-panel/test/scheduler-attachments.test.js#L207-L222) [Queue reload](../../../ai-chat-panel/lib/scheduler-queue.js#L69-L112) · [Retry and reschedule rules](../../../ai-chat-panel/lib/scheduler-queue.js#L212-L229) · [Failure backoff](../../../ai-chat-panel/lib/scheduler-queue.js#L263-L274)

**Clanker Controller: Run Scheduled Prompts While the Editor Is Closed** opens a picker to set up, update or remove the optional Windows Task Scheduler or Linux systemd user entry. The runner checks project reachability, provider availability, queue order and quota. It saves the reply to the owning chat, resumes that provider's native session when present, and stops if a turn needs an answer or approval. [Timer picker](../../../ai-chat-panel/extension.js#L6432-L6444) · [Runner selection](../../../ai-chat-panel/lib/headless-runner.js#L122-L151) · [Headless interaction failure](../../../ai-chat-panel/lib/headless-runner.js#L73-L81) · [Chat and task persistence](../../../ai-chat-panel/lib/headless-runner.js#L157-L216) · [Editor handoff](editor-handoff.md)

When the editor watchdog successfully hands a task to a chat, the scheduler acknowledges it as **Sent into its chat**. The provider may still be waiting to start in the chat queue. The closed-editor runner saves the final reply and then acknowledges the task. The two writes can disagree after a failure. An injected acknowledgement failure left the completed reply in history and the task marked interrupted on reload. A second tick made no second send. The task card still allows an explicit retry. [In-editor acknowledgement](../../../ai-chat-panel/extension.js#L295-L311) · [Closed-editor save order](../../../ai-chat-panel/lib/headless-runner.js#L195-L217) · [Acknowledgement failure regression](../../../ai-chat-panel/test/headless-runner.test.js#L225-L240)

Shutdown while quotas are being read leaves the task pending. If shutdown arrives after the dispatched row was written and before the provider starts, the row becomes interrupted without a provider start. [Shutdown timing assertions](../../../ai-chat-panel/test/headless-runner.test.js#L476-L505)

If the editor writes the handoff to the chat queue and then fails to acknowledge the scheduler row, the scheduler row reloads as interrupted. The recovered chat queue retains the same task ID and sends its pending copy once. The interrupted row does not itself authorize a second automatic send. Explicitly choosing **Run now** is a separate request. [Editor acknowledgement failure test](../../../ai-chat-panel/test/turn-queue.test.js#L2763-L2788)

## Closed-editor scheduling rules

| When a scheduled prompt is due | What happens |
| --- | --- |
| The chat is manually paused or has an unanswered deferred question | The prompt stays pending. Unrelated eligible chats can run. |
| A quota-reset prompt has a future deadline | The runner checks for a replacement quota window under the same rule as the editor. Clock times and failure backoff still apply. |
| The chat was deleted | Its prompt stays pending for review in Scheduled. Only an originally unbound prompt can start a new chat. |
| A provider returns to a chat after another provider answered | The native session gets the turns since its saved cursor. A missing session can receive the full retained briefing. |

The editor checks saved holds even when the chat has no open panel. The runner checks them again before dispatch. Replies written while the editor is closed use the editor's signed recovery store when configured. [Pause, deferred question, early reset and deletion assertions](../../../ai-chat-panel/test/headless-runner.test.js#L252-L296) · [Mixed-provider handoff and signed archive recovery](../../../ai-chat-panel/test/headless-runner.test.js#L509-L537)

## Repeat limits

Completion of a clock-scheduled repeat creates the next instance one interval after completion, subject to expiry and run limits. Repeats reject attachments. `/loop stop` cancels waiting repeats in the chat and prevents an in-flight repeat from adding another copy. The confirmation explains that repeats can run while the editor is closed when its scheduled runner is enabled. [Due repeat and successor assertions](../../../ai-chat-panel/test/headless-runner.test.js#L328-L339) [Repeat confirmation](../../../ai-chat-panel/extension.js#L2852-L2869) · [Runner eligibility](../../../ai-chat-panel/lib/headless-runner.js#L124-L147)

The project scan/fix [Loops manager](../operations/investigations.md) is a separate workflow. [Recurrence implementation](../../../ai-chat-panel/lib/scheduler-queue.js#L227-L260) · [Recurrence, stop and reload tests](../../../ai-chat-panel/test/scheduler-recurrence.test.js#L28-L101)

## Evidence boundary

The closed-editor tests use a fake CLI and temporary chat storage. They check a missing worktree, two competing runners, stale locks, due-task filtering and failure recovery. SCHED-01 still owns installed timer delivery, overnight sleep and wake, and real editor reopening on Linux and Windows. [Closed-editor assertions](../../../ai-chat-panel/test/headless-runner.test.js#L105-L181)

A scheduled task whose project differs from its surviving chat cannot start a provider. The closed-editor runner records the failure and can still run an unrelated eligible task. It passes staged attachment paths to the engine even after the original file is gone. [Project mismatch and attachment assertions](../../../ai-chat-panel/test/headless-runner.test.js#L299-L326)

Two fake-engine cases exercise an approval request and a question. Both verify cancellation, the persisted retry and the second prompt staying queued. Removing the runner's cancellation in an isolated copy failed both cases. [Headless interaction regression](../../../ai-chat-panel/test/turn-queue.test.js#L2544-L2586)
