# Projects and chat worktrees

A chat belongs to a registered project by ID. A folder-backed project supplies the working directory, and a planning project gets its own local folder. A chat worktree can replace the execution directory while preserving the project identity.

## Project selection and execution root

**Choose Project** and **Manage Projects** work with a user-local registry, including folders outside Explorer. Adding the same canonical folder returns the existing entry. Moving or renaming an entry keeps its ID. Unregistering it removes the registry entry and leaves the directory and saved chats intact. Missing projects, folders and worktrees block execution until repaired. [Registry and update rules](../../../ai-chat-panel/lib/projects.js#L89-L137) · [ProjectRegistry.context](../../../ai-chat-panel/lib/projects.js#L165-L176) · [Project identity and file scope tests](../../../ai-chat-panel/test/projects.test.js#L9-L69)

Type `@` to find a file under the chat’s execution root, which is the worktree when one is bound. The picker lists up to 5,000 files, skips generated directories and leaves symlinks out. Select a match to insert a path into the draft. The same context follows [scheduled turns](../scheduling/queued-and-repeating-prompts.md). [File enumeration](../../../ai-chat-panel/lib/projects.js#L180-L198) · [Picker host](../../../ai-chat-panel/extension.js#L3237-L3250) · [Project guide and storage](../../../ai-chat-panel/PROJECTS.md#L1-L22)

## Worktree lifecycle

Use `/worktree new` to bind a managed worktree and branch to the chat, then use `/worktree status`, `diff`, `open` or `remove`. The **+ → Git worktree…** menu also opens worktree actions for the chat. A disappeared worktree blocks new runs until the chat's binding is cleared. Removal preserves unmerged commits via their branch and requires force for dirty trees. Ignored shared essentials stay outside the per-turn diff and survive cleanup. [Chat worktree commands](../../../ai-chat-panel/extension.js#L2876-L2934) · [Composer menu](../../../ai-chat-panel/media/main.js#L2501-L2509) · [Isolation and cleanup tests](../../../ai-chat-panel/test/chat-worktree.test.js#L42-L142)

The tests use temporary Git repositories. Together with the [editor handoff](../scheduling/editor-handoff.md), they cover the worktree path through scheduling and re-entry without live provider calls.

Creation warns about uncommitted changes and refuses repositories with submodules. Removal refuses arbitrary unmanaged folders, and the status path can prune a record whose worktree was removed outside Clanker. [Creation restrictions](../../../ai-chat-panel/test/chat-worktree.test.js#L78-L87) · [Unsafe and missing-folder removal assertions](../../../ai-chat-panel/test/chat-worktree.test.js#L136-L153)
