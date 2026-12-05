# Projects and chat worktrees

A chat belongs to a registered project by ID. A folder-backed project supplies the working directory, and a planning project gets its own local folder. A chat worktree can replace the execution directory while preserving the project identity.

## Project selection and execution root

**Choose Project** and **Manage Projects** work with a user-local registry, including folders outside Explorer. Adding the same canonical folder returns the existing entry. Moving or renaming an entry keeps its ID. Unregistering it removes the registry entry and leaves the directory and saved chats intact. Missing projects, folders and worktrees block execution until repaired. [Registry and update rules](../../../ai-chat-panel/lib/projects.js#L89-L137) · [ProjectRegistry.context](../../../ai-chat-panel/lib/projects.js#L165-L176) · [Project identity and file scope tests](../../../ai-chat-panel/test/projects.test.js#L9-L69)

Type `@` to find a file under the chat’s execution root, which is the worktree when one is bound. The picker lists up to 5,000 files, skips generated directories and leaves symlinks out. Select a match to insert a path into the draft. The same context follows [scheduled turns](../scheduling/queued-and-repeating-prompts.md). [File enumeration](../../../ai-chat-panel/lib/projects.js#L180-L198) · [Picker host](../../../ai-chat-panel/extension.js#L3405-L3418) · [Project guide and storage](../../../ai-chat-panel/PROJECTS.md#L1-L22)

## Resize the sidebar

The sidebar in the secondary side bar defaults to a 58 px vertical dock with stacked controls. Drag its left divider to widen it: the toolbar buttons and usage rings grow with the width, and from 148 px the dock also lists project, folder and chat names with indent guides. Folders can nest up to 12 levels and open independently. Double-click the divider to return to 58 px, use **←/→** on the focused divider to resize, or push it nearly shut to hide the dock. The chosen width is remembered. When the IDE pane is too narrow for it, the dock shrinks for now and returns to the saved width once there is room. Chats opened as editor tabs have no sidebar. [Resize logic](../../../ai-chat-panel/media/main.js#L1518-L1656) · [Styles](../../../ai-chat-panel/media/launcher.css#L1922-L2019) · [Browser check](../../../ai-chat-panel/test/rail-resize.mjs#L1-L190)

`aiChatPanel.syncWorkspaceFolders` (off by default) keeps the project list and the editor's Explorer folders in two-way sync for additions, renames, relocations and removals. Isolated `/worktree open` windows are left out. **Clanker Controller: Sync Projects with Explorer** (`aiChatPanel.syncWorkspaceProjects`) runs one pass on demand. [Sync setting](../../../ai-chat-panel/package.json#L360-L364)

## Worktree lifecycle

Use `/worktree new` to bind a managed worktree and branch to the chat, then use `/worktree status`, `diff`, `open` or `remove`. The **+ → Git worktree…** menu also opens worktree actions for the chat. A disappeared worktree blocks new runs until the chat's binding is cleared. Removal preserves unmerged commits via their branch and requires force for dirty trees. Ignored shared essentials stay outside the per-turn diff and survive cleanup. [Chat worktree commands](../../../ai-chat-panel/extension.js#L3039-L3102) · [Composer menu](../../../ai-chat-panel/media/main.js#L2512-L2520) · [Isolation and cleanup tests](../../../ai-chat-panel/test/chat-worktree.test.js#L42-L142)

The tests use temporary Git repositories. Together with the [editor handoff](../scheduling/editor-handoff.md), they cover the worktree path through scheduling and re-entry without live provider calls.

Creation warns about uncommitted changes and refuses repositories with submodules. Removal refuses arbitrary unmanaged folders, and the status path can prune a record whose worktree was removed outside Clanker. [Creation restrictions](../../../ai-chat-panel/test/chat-worktree.test.js#L78-L87) · [Unsafe and missing-folder removal assertions](../../../ai-chat-panel/test/chat-worktree.test.js#L136-L153)
