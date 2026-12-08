# Scheduled turn handoff

When the editor reopens during a scheduled turn, the background runner finishes that turn. The editor takes the next eligible prompt in the same chat.

## When the editor reopens mid-turn

The background runner checks for an editor before taking another task. While the runner owns the queue, the editor’s `SchedulerWatchdog` waits. When the runner exits, the watchdog reloads the queue before deciding what to dispatch. [Runner ownership check](../../../extensions/chat/lib/headless-runner.js#L124-L133) · [SchedulerWatchdog reload](../../../extensions/chat/extension.js#L250-L258)

## What the offline test proves

Two scheduled prompts share a chat, project, worktree and provider session. The editor reopens while the first reply is pending. Both prompts run once, their replies appear in order, and another scheduler tick makes no third dispatch. Removing the queue reload caused the editor to send the first prompt twice. [Read the regression test](../../../extensions/chat/test/turn-queue.test.js#L140-L194)

## Queue read failure and late editor startup

If the first reload fails, the watchdog retains the pending handoff. On the next successful reload it publishes the runner's completed row to the UI without starting a provider turn. [Transient queue-read assertion](../../../extensions/chat/test/turn-queue.test.js#L2922-L2949)

If the editor opens during a quota read, the runner yields both the current candidate and later tasks before starting a provider. A turn already underway can finish. [Late editor startup assertions](../../../extensions/chat/test/headless-runner.test.js#L358-L373)

## Runner wakes after losing the lock

The runner lock can expire while its PID is still alive. Each acquisition has a token. A runner that sees a different token stops renewing or releasing the lock. It also checks the token before dispatch, after the quota read, during provider events, and before acknowledging the task. [Heartbeat and release rules](../../../extensions/chat/lib/runner-lock.js#L78-L109) · [Dispatch checks](../../../extensions/chat/lib/headless-runner.js#L124-L166) · [Ownership check on provider events](../../../extensions/chat/lib/headless-runner.js#L49-L60) · [Checkpoint cancellation and completion](../../../extensions/chat/lib/headless-runner.js#L193-L217)

Two real Node processes with fake engines exercise takeover before dispatch and during a turn. A former owner waking from the quota read leaves the queue untouched. If it had already dispatched, the replacement reloads that task as interrupted, and late tool or reply events from the former owner stay out of history. The fixture controls the ordering and ages the lock on disk. Side effects already performed by an external CLI remain possible, and the lock checks and disk writes are separate operations. [Two-process and heartbeat assertions](../../../extensions/chat/test/headless-runner.test.js#L375-L475)

## What still needs a live check

The test uses a controllable provider in a temporary workspace. Overnight execution through the installed OS timer and a real editor reopening remain separate checks under SCHED-01.
