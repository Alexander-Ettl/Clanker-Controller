# Set up a project in Clanker Controller

1. Open Clanker Controller. Click the project name at the top of the chat, or **Choose project**.
2. Select **Add project…**, choose your folder wherever it lives, and give the project a name. Folders already open in VS Code are listed automatically.
3. Write your prompt. This conversation, its queue, and its CLI sessions stay with that project.
   Clicking a project on the rail moves a chat nothing was sent in yet to that project, so the model you picked stays and you can run a `/` command right there. A chat that already has messages stays with its project; clicking another project opens that project's latest chat.
4. To work on another project alongside this one, run **Clanker Controller:New Chat Window** from the Command Palette, then select its project. Switching editor tabs won't change a chat's destination.
5. To mirror your folder-backed projects into VS Code Explorer, turn on **Sync projects with Explorer** in the Setup guide or Settings (`aiChatPanel.syncWorkspaceFolders`, off by default). When enabled, additions, renames, relocations and removals can mirror both ways. Isolated `/worktree open` windows are excluded. Use **Open in Explorer** to add and reveal a single project when sync is off, or run **Clanker Controller: Sync Projects with Explorer** for a one-time sync. Turning off automatic sync leaves the folders already in Explorer.

Use **Manage projects…** in the project menu to rename a project or locate its folder after a move. Stop its running work before changing folders; chat history stays, while native CLI sessions restart in the new location.

The sidebar shows the three most recently used projects by default in the scrollable middle dock (Settings > Sidebar > Projects in the sidebar, `aiChatPanel.railProjects`, default 3, or up to All). The current project always stays; pinned favorites (up to two) come next, then the projects with the most recent chat activity. The same section sets how many recent chats each expanded project shows (`aiChatPanel.railChats`, default 3, or up to All). **All projects** (the grid button below those tiles) opens a visual list with icons, names and running status. Unpin a favorite there to pin another. Your favorites survive reloads and are shared across chat windows. Hidden projects, chats and scheduled prompts remain open and keep running. A green dot on All projects indicates running work in a hidden project. Add and Manage projects are available inside the grid.

**Settings > Sidebar** also shows or hides shortcuts, the detail slider, and usage rings, with the live rail visible beside the panel. Tree, Pop out, and Refresh start off. Settings, New chat, and project navigation stay in the rail. Hiding a control affects the rail only. Scheduled prompts and loops still run.

**Two chats in one repository.** Type `/worktree new` in a chat to give it its own git worktree on a branch `clanker/<name>`, under `~/.clanker/worktrees/` (never inside Nextcloud or OneDrive; `CLANKER_WORKTREES` moves it). From then on every turn of that chat, queued and scheduled ones too, runs there, and the project stays its parent. `.env` and `node_modules` are linked, not copied. A chip beside the project shows the branch and the number of uncommitted files; `/worktree diff` opens a changed file against where the worktree started, `/worktree open` opens it in a new window, `/worktree remove` deletes it (a dirty tree or an unmerged branch is kept unless you add `--force`). Deleting the chat removes a clean worktree and tells you where a dirty one stayed. Merging the branch is left to git. The agent starts a fresh session in the worktree and is briefed with the chat. Clanker suggests this once when a second chat starts in a project where another chat is already running.

Choose **New planning project…** if you don't have a folder yet. Attach one later through **Manage projects… → Locate / attach folder**.

Older conversations ask you to choose their project once. Select the folder those conversations actually belonged to. Clanker keeps their messages and available attachments, and starts fresh CLI sessions for that folder.

Projects are stored locally for each extension user. Names and paths come from their choices; no shared parent directory or cloud account is required. Registration and separate histories aren't a filesystem sandbox: CLI access still follows the permission mode you select.

**Knowledge bases.** **Settings → Knowledge** links GitHub repos (github.com or GitHub Enterprise, through your `gh` sign-in) to every project or to chosen ones. They are cloned to `~/.clanker/knowledge`, kept up to date in the background and read by agents as reference, also offline. The links are stored in `knowledge.json` in Clanker's session folder.

See [Chat storage and recovery](../docs/chat-recovery.md) for automatic backup and restoration of chat history and project settings.
