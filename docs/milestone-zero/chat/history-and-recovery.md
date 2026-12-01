# Chat history, search and recovery

Reopen a chat from the rail or **Manage Chats** to resume its saved conversation. The host loads recent turns first and fetches older pages, search results and full tool output on demand.

## Restore, search and fork

The rail supports opening, renaming, pinning and deleting chats. Chat folders have their own rename, pin and membership actions. **Search chats** in **Manage Chats** filters by title, project, preview, last message and displayed dates. You can combine it with project, model and status filters. [Rail and folder actions](../../../ai-chat-panel/extension.js#L2074-L2086) · [Search chats field](../../../ai-chat-panel/media/main.js#L9535-L9554) · [History filtering](../../../ai-chat-panel/media/main.js#L9775-L9790)

A fork creates a new chat ID with copied messages and the source project. It starts without the original native session or worktree binding. **Revert to here** forks the earlier conversation and restores the chosen prompt and copied attachments to the composer. [Fork handler](../../../ai-chat-panel/extension.js#L2327-L2336) · [Revert to message](../../../ai-chat-panel/extension.js#L2728-L2775)

### Find in the current chat

Click **Find in chat** or press **Ctrl/Cmd+F** in the chat. Type a phrase, then use **Enter** or **Shift+Enter** to move through matches, or **Esc** to close the bar. **Replies** narrows the search to assistant replies and changes the placeholder to **Find in replies**. The full search can match prompts, thoughts in the loaded transcript, file references and tool output, including output beyond a card’s preview. A jump opens folded steps as needed and loads a window around an older hit. Any skipped history remains available through the gap divider. [Find controls](../../../ai-chat-panel/media/chat-find.js#L28-L39) · [Keyboard shortcuts](../../../ai-chat-panel/media/chat-find.js#L409-L432) · [Visible text scope](../../../ai-chat-panel/media/chat-find.js#L6-L17) · [Host search scope](../../../ai-chat-panel/lib/chat-find.js#L82-L113) · [Jump and reveal](../../../ai-chat-panel/media/chat-find.js#L235-L270) · [History paging and tool output](../../../ai-chat-panel/extension.js#L2279-L2309)

## Read thoughts and steps

Change **Chat Settings → General → Content detail level** or drag the detail slider on the right rail. The transcript updates as you drag, and Clanker shares the selected level across open chat windows. **Minimal** keeps answers, media, approvals and the latest **Update Steps** checklist when present. **Clean** adds expandable **N steps** summaries. During work, its latest thought can appear after the latest checklist until a later checkpoint or reply. **Balanced**, the default, shows the current thought and active tools, with earlier work folded. **Detailed** opens step summaries and exposes secondary metadata. **Everything** also shows diagnostic flags when **Flag unrendered provider events** is enabled. These controls describe the unreleased working tree. [Setting labels](../../../ai-chat-panel/media/settings.js#L1958-L1964) · [Rail control](../../../ai-chat-panel/media/main.js#L251-L346) · [Cross-window setting](../../../ai-chat-panel/extension.js#L184-L190) · [Visibility rules](../../../ai-chat-panel/media/style.css#L4667-L4712) · [Diagnostic toggle](../../../ai-chat-panel/media/settings.js#L473-L475)

A provider thought starts open as **Thought process**. Starting a tool settles its animation while leaving the thought open to read. When a new thought arrives, earlier settled work can roll into **N steps**. The reply folds completed work, but the latest checklist can stay open. Click a summary to inspect the individual cards. Where a provider supplies only a short summary, that is the thought text Clanker can show. [Live thought state](../../../ai-chat-panel/media/main.js#L3439-L3492) · [Earlier steps and finished work](../../../ai-chat-panel/media/main.js#L7634-L7785)

## Drafts, checkpoints and other windows

The host checkpoints a streaming chat on a throttle and retains the serialized settled prefix until a full save invalidates it. Final save cancels the pending checkpoint. Tool output is stored separately and decoded on demand. An asynchronous write checks ownership again at commit, so a saved draft or final reply cannot resurrect a deleted chat or overwrite another live owner's work. [Store read, save and checkpoint](../../../ai-chat-panel/lib/chat-store.js#L343-L410) · [Final save and delete race test](../../../ai-chat-panel/test/chat-persistence.test.js#L77-L112) · [Cross-window ownership test](../../../ai-chat-panel/test/chat-persistence.test.js#L129-L164)

## Unsent drafts and empty chat cleanup

A draft can contain only attachments and still survive a restart. A late draft event addressed to a previous chat cannot overwrite the newly selected chat. Startup pruning preserves chats with messages, open runs, the remembered sidebar chat and pending scheduler work. If the scheduler file cannot be read, the pruning operation exits without deleting anything. An unsent draft can age out once it is displaced from the retained recent set, and its backup is removed too. [Pruning rules](../../../ai-chat-panel/extension.js#L4311-L4343) · [Unreadable scheduler and protected chat assertions](../../../ai-chat-panel/test/turn-queue.test.js#L1236-L1265) · [Attachment-only draft assertions](../../../ai-chat-panel/test/turn-queue.test.js#L1317-L1332) · [Draft eviction and backup assertions](../../../ai-chat-panel/test/turn-queue.test.js#L1373-L1390) · [Late draft isolation](../../../ai-chat-panel/test/turn-queue.test.js#L1440-L1456)

## Invalid snapshots and interrupted replies

Missing or corrupt chat snapshots use the recovery store or local backup. Explicit deletion removes a chat from recovery too. When a writer dies, unfinished replies are marked interrupted on recovery. Completed replies, user-stopped replies and replies owned by a live host retain their state. [Storage and recovery guide](../../../docs/chat-recovery.md#L1-L11) · [Corruption, interrupted write and live writer tests](../../../ai-chat-panel/test/chat-recovery.test.js#L17-L74)

A dead writer's last partial reply stays in history with an interrupted marker. Unfinished tool steps under that reply are marked interrupted too. Remaining queued prompts pause and reopening the chat does not execute them. Legacy inline tool output migrates to separate blobs on save. Forks can share blobs, so deleting the source chat must leave the fork's output readable. The store exposes unreadable blobs as errors. [Recovery state transition](../../../ai-chat-panel/lib/chat-store.js#L41-L69) · [Interrupted turn and queue pause assertions](../../../ai-chat-panel/test/turn-queue.test.js#L1926-L1942) · [Tool output migration, fork and corruption assertions](../../../ai-chat-panel/test/chat-persistence.test.js#L19-L75)

## Restoring marked attachments

Recovery preserves the flattened preview, editable marks and original when the original is staged in Clanker's attachment store. After losing the session directory, reopening the chat restores those files and the saved PDF page. An original referenced outside the attachment store stays at its source path. Older backups that only contain the preview and marks can still restore those files. [Asset backup and restore](../../../ai-chat-panel/lib/chat-recovery.js#L197-L235) · [Session loss and PDF markup test](../../../ai-chat-panel/test/chat-redundancy.test.js#L102-L132)

A backup write already in progress checks for deletion and a changed primary before publishing. If the chat was deleted, the archive keeps the deletion marker and removes the temporary snapshot. [Archive publication guard](../../../ai-chat-panel/lib/chat-recovery.js#L281-L297) · [Deletion during archive publication test](../../../ai-chat-panel/test/chat-redundancy.test.js#L134-L157)

A force-close with a real IDE and provider followed by reopen remains a live check for the accepted build.
