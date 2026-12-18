# What you can do through Clanker Controller

Open a Clanker chat in VS Code or Antigravity IDE and choose a model. The chat runs the selected CLI in its project or worktree, using that provider’s account, available tools and permissions. Atlas Compare can operate the same composer and display new output from the paired chat.

## Which provider owns the work?

| Surface | Entry point in Clanker | Available through that route |
| --- | --- | --- |
| ChatGPT account | Select an installed Codex model and use the account signed into Codex | Eligible ChatGPT accounts authenticate the Codex harness. Clanker has no separate ChatGPT web-chat adapter. Web conversation history, custom GPTs, ChatGPT Projects and web-only apps have no Clanker dispatch route. |
| Codex | Model picker → Codex | Start or resume a native thread, synchronize externally written turns, request a review, inspect or change a goal, answer approvals and questions, and receive reasoning summaries, plans, shell output, changes, search and MCP tool cards. Installed App Server methods determine the command menu. |
| Claude Code | Model picker → Claude | Resume the Claude session, use provider tools, installed plugin commands, MCP tools and subagents, answer permission requests, follow hook errors, context compaction and quota notices. Remote Control can continue a session from the Claude app. |
| Antigravity | Model picker → Antigravity | Run the installed agy CLI, reuse its conversation, see text, available thoughts, steps, file operations, shell/search results, subagent activity and structured questions. Workspace skills and discovered commands appear in the composer. The Antigravity IDE can also host the Clanker extension. |
| GitHub Copilot | Model picker → Copilot | Use the configured Copilot CLI and its account, receive reply and reasoning deltas, shell and tool results, permissions, questions, subagent events and usage. |

Account entitlement, installed CLI version, model, organization policy and workspace trust affect individual operations. Clanker discovers models and does not promise a fixed provider catalog. [Codex authentication](https://developers.openai.com/codex/auth/) · [Provider connections and accounts](connections-and-usage.md) · [Native sessions and handoffs](turns-and-handoffs.md)

## Composer inventory

| Control or gesture | What you can do |
| --- | --- |
| Draft and send | Compose multiline text, restore an unsent draft, submit the next turn, or queue it while another runs. Shift+Enter inserts a newline. Stop interrupts the active turn. Ctrl/Cmd+Enter steers immediately. |
| Model and routing | Choose a provider, an installed model and its available effort variant. Use Auto, favorites and configured routing rules. Switch providers in one conversation with a briefing for the next agent. |
| Permissions | Choose a supported access profile. Answer interactive approvals in the chat. |
| Agents | Inspect running subagents, open their activity, and follow completion. |
| Plus and pins | Reach unpinned controls and skills, pin or unpin them, move items between both ends by drag or Alt+arrow, scroll crowded strips and show skill names. Layout preferences are shared across chat windows. |
| Files and mentions | Pick attachments, paste or drop files, add Explorer files or directories, and use @ to search workspace files. Open Explorer from the menu. |
| Attachment actions | Inspect, rename, copy, download or remove an attachment. View images, video, audio, tables, PDFs and supported CAD files. Mark images or PDF pages, capture a CAD view, or quote an audio range. Availability depends on the file type. |
| Quote context | Answer a message, quote a selection or bring editor code, diagnostics, selected terminal output and SCM diffs into the draft. |
| Dictate and format | Record, cancel or transcribe voice, correct terms and use the project dictionary. Format a typed or dictated draft with the configured model and undo the edit. |
| Time and queue | Send at a fixed time or quota reset, edit and reorder pending turns, pause/resume the queue, steer a waiting prompt, cancel a schedule, or return it to the composer. Repeat with /loop. Closed-editor runs require the scheduled runner. |
| Skills | Browse discovered skills with +, attach one or more, copy a skill shortcut, pin favorites and assign icons in Settings. |
| Plugins and MCP | Open Plugins & MCPs to inspect settings and the last Claude runtime inventory. Query the installed Claude CLI for connection status or installed plugins. Manage plugin installation, update, scope and enabled state, and authenticate or sign out an MCP server. Add MCP server writes the selected workspace/provider configuration. |
| Worktree | Create a branch and isolated directory for this chat. Inspect status, review diffs, open the folder or remove a clean worktree. Queued and scheduled turns keep the chat’s working directory. |
| Slash commands | Type / for the installed catalog. Clanker handles /worktree, /verify, /undo, /architect, /loop and [local Git review](../safety/permissions-and-turn-undo.md#local-git-review). Claude Remote Control has a dedicated path. Provider-owned commands are resolved for the chosen harness. |
| Codex queries | Supported installations expose /goal, /status, /model, /skills, /mcp, /hooks, /plugins, /apps, /permissions, /experimental and /usage. A list or status query reports the provider’s result; it does not install or enable the listed components. |

[Editor input and attachments](../chat/composer-and-editor-input.md) · [Worktrees](../chat/projects-and-worktrees.md) · [Queued and repeating prompts](../scheduling/queued-and-repeating-prompts.md) · [Voice recovery](../voice/dictation-and-recovery.md) · [Permission and undo rules](../safety/permissions-and-turn-undo.md)

## Find, use and pin skills

Open **Settings → Skills**. Use **Search skills…**, the scope filters or **Refresh** to find discovered `SKILL.md` entries. Discovery looks in the chat workspace, shared user and bundled skill directories, and provider-specific directories. Rows can show their origin, provider or model scope and author. Entries with the same name are combined in the catalog. [Skills settings](../../../extensions/chat/webview-src/scripts/settings.ts#L759-L776) · [Scope filters](../../../extensions/chat/webview-src/scripts/settings.ts#L3412-L3464) · [Discovery and duplicate names](../../../extensions/chat/lib/skills-catalog.ts#L413-L460)

Select **Use** to attach the skill to the current draft, select a command to copy it, or open the underlying skill file from the row. The catalog lists the invocation: `/skill-name` for every agent, Codex included, or a phrase to include in the prompt. A `$` never calls a skill, so `$1M` stays plain text. Use the pin to put a skill on the composer and **Show skill names in composer** to show text beside pinned icons. Select a skill's icon to choose a preset, **AI generate** or **Clear**. Icon generation uses the shared Groq key when available and has a local fallback. The pin layout and icon choices are shared across chat windows. [Use, copy, file and pin controls](../../../extensions/chat/webview-src/scripts/settings.ts#L3262-L3304) · [Invocation styles](../../../extensions/chat/lib/skills-catalog.ts#L327-L344) · [Icon controls](../../../extensions/chat/webview-src/scripts/settings.ts#L3307-L3363) · [Shared preferences and generation](../../../extensions/chat/extension.ts#L5547-L5604) · [Local fallback](../../../extensions/chat/lib/skill-prefs.ts#L184-L233)

`aiChatPanel.autoSkillMatch` (off by default) attaches at most one matching skill when you send, chosen by the configured decision model. Opt individual skills out in **Settings → Skills**. [Skill matching setting](../../../extensions/chat/package.json#L612-L617)

## Plugins, MCP servers and connection state

A saved MCP definition describes how to start or reach a server. A plugin can contribute servers, commands or skills at session startup. Under **+ → Plugins & MCPs**, the configured entries link to their source files. **Last Claude session in this chat** shows what Claude reported at initialization. **Check MCP connections** and **List installed plugins** query the installed executable in the chat’s current working directory and open its answer in an editor document.

Claude reads user, project and local settings. A project can disable a user-enabled plugin. Workspace MCP approval, OAuth and managed settings still belong to Claude. For a server visible in configuration but missing at runtime, check the project/worktree, run the native connection check, then check the next Claude session after any change. Browser-based authorization and native interactive-only plugin interfaces still require their respective UI. [Claude settings scopes](https://code.claude.com/docs/en/settings) · [MCP scopes, authentication and plugin servers](https://code.claude.com/docs/en/mcp)

## Use live Compare

1. Run `npm run ui:atlas` from the Clanker repository. Open **Compare → Live Composer → Connect chat** on the local Atlas.
2. In the editor with the intended Clanker chat active, run **Clanker: Connect this chat to Atlas Compare** from the command palette. Paste the code displayed by that browser tab.
3. Filter the catalog or select a feature. It operates the paired composer. Use its native pickers for files, scopes, models and permissions. A command selection prepares the draft for review. Send and Steer act on that chat’s current draft.
4. Follow new reply text, tool activity, notices and turn completion in Compare. Installed skills and slash commands populate after the host reports them. The browser keeps a rolling view of recent output. The full transcript and interactive approval cards stay in Clanker.
5. Select **Disconnect**, close the browser tab or switch the paired host to another chat to end sharing. Pair again to use a different chat.

The static provider matrix records verdicts and identified gaps. Live Composer lists implemented controls. A microphone recording, Git picker or setting change is a local action. Model turns produce provider output when an authenticated harness is available. Live pairing uses the loopback Atlas server on the machine running the extension host.

## Beyond the composer

Clanker also manages projects, worktrees, chat folders, history, forks, transcript search, backups and recovery. The rail exposes account connections, quota windows, settings and pending work. Investigations and cross-agent handoffs use their own workflows. Editor integrations include Telegram, Visor and detached agent jobs when configured. [History and recovery](../chat/history-and-recovery.md) · [Investigations](../operations/investigations.md) · [Remote and editor integrations](../integrations/remote-and-editor-bridges.md) · [Full command and settings inventory](../operations/entry-point-index.md)
