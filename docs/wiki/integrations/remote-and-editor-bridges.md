# Remote control, Visor and cross-vendor agents

Clanker can receive prompts through optional integrations. Telegram routes to chats, Visor calls editor commands, and the cross-vendor agent launcher captures a separate job and result.

## Telegram and Cloudflare tunnel

**Configure Telegram** pairs a bot and owner before saving the connection. The optional **Start Tunnel** and **Stop Tunnel** commands manage remote access. Telegram can use polling or a webhook. For a configured owner, other senders cannot run actions. A forum topic maps to one chat within its group, so the same topic ID in another group cannot inherit its route. Messages can queue a prompt, switch chat or model, and answer an outstanding question or approval. [Pairing and forum setup](../../../docs/telegram-setup.md#L1-L63) · [Webhook and sender handling](../../../extensions/chat/lib/telegram-bridge.js#L548-L666) · [Topic restart and approval assertions](../../../extensions/chat/test/telegram.test.js#L406-L545) · [Owner rejection assertions](../../../extensions/chat/test/telegram.test.js#L665-L705)

Telegram approval callbacks are single-use and scoped to their originating chat and request. A stale button cannot approve a later turn that reused the same engine action ID. Webhook delivery rejects a wrong secret, deduplicates retries and still processes distinct out-of-order updates. [Approval and reused action ID assertions](../../../extensions/chat/test/telegram.test.js#L31-L60) · [Webhook ordering assertions](../../../extensions/chat/test/telegram.test.js#L137-L150)

## Visor and the editor command bridge

Visor detects `aiChatPanel.bridge.info` and capability names before sending. Its Ask AI flow can create a separate chat, queue an exact favorite and report delivery to the caller. If the bridge is absent it can copy the prompt instead. `aiChatPanel.injectPrompt` supports staging without submitting, and `aiChatPanel.summarize` returns an answer without a chat. **Run Next Batch in Clean Session** requires a separate confirmation before clearing the native terminal and sending a micro-handoff. [Bridge command contract](../../../docs/ai-bridge-interface.md#L13-L57) · [Injection, routing and summary handlers](../../../extensions/chat/extension.js#L6877-L6903) · [Confirmed batch reset](../../../extensions/chat/extension.js#L6920-L6956)

An explicit Visor site root is resolved against the registered projects and overrides the active chat's project. An unregistered site is rejected. For the image handoff, a missing, unsupported, outside-project or oversized file rejects the request before opening a chat or staging any part of the attachment set. [Site ownership and paused queue assertions](../../../extensions/chat/test/turn-queue.test.js#L1552-L1573) · [Image validation assertions](../../../extensions/chat/test/turn-queue.test.js#L1601-L1615)

## Editor context and project rules

For the editor commands, see [Bring in editor context](../chat/composer-and-editor-input.md#bring-in-editor-context) for staging selections, diagnostics, terminal output and diffs. **Review Diff in Clanker Controller** stages a quote in the active composer. When invoked on a Source Control resource, it scopes the diff to that file and resolves the workspace from the resource first. Use [local Git review](../safety/permissions-and-turn-undo.md#local-git-review) to send a ranked review request directly. [Editor menu and shortcut registrations](../../../extensions/chat/package.json#L210-L276) · [Terminal and Source Control handlers](../../../extensions/chat/extension.js#L6827-L6868)

Run `/init` to create and open an `AGENTS.md` in the chat's working folder with checks inferred from the project files. If it exists, the command opens it. `/memory` shows which of `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` and `.github/copilot-instructions.md` exist and which differ. The first nonempty file in that order is the source. Selecting a missing file creates and opens it. Choosing **Sync … to all 4 provider files** copies the source over the other files, including existing divergent instructions. [Editor pickers](../../../extensions/chat/extension.js#L3236-L3277) · [File order, comparison, writes and scaffolding](../../../extensions/chat/lib/project-memory.js#L6-L82)

Use `/agent` to select or create a custom profile for the chat and `/agent clear` to remove the selection. Clanker discovers Markdown profiles in the workspace's Clanker, Claude and GitHub agent directories and the user's Clanker agent directory. The selected profile adds its body and tool preferences to the prompt. [Discovery and file locations](../../../extensions/chat/lib/custom-agents.js#L48-L75) · [Profile picker](../../../extensions/chat/extension.js#L3280-L3319) · [Prompt prefix](../../../extensions/chat/extension.js#L1594-L1605)

## Live Atlas pairing

For the [Live Composer workflow](../providers/composer-capabilities.md#use-live-compare), use **Clanker: Connect this chat to Atlas Compare** while the intended chat is active. Pairing binds the code to that chat and the local Atlas tab. Switching the panel to a different chat or closing it ends the connection. [Palette handler](../../../extensions/chat/extension.js#L6673-L6693) · [Chat switch](../../../extensions/chat/extension.js#L2794-L2801) · [Panel disposal](../../../extensions/chat/extension.js#L2043-L2049) · [Browser session](../../../scripts/atlas-compare-stream.mjs#L5-L26)

## StageManager and Local Remote Gateway

**StageManager** manages multi-slot side-by-side workspace stages—including the big-screen **CAD Stage** (with live model updates and quote actions) and **Native GitHub Stage** (for inspecting PRs, issues and diffs directly in Clanker)—controlled from chat cards or `clanker-ctl` stage verbs.

Under **Settings → Remote**, the opt-in **Local Remote Gateway** (`remote-gateway.js`, loopback-only by default with explicit LAN/Tailscale bind targets) serves a portrait-friendly web companion secured by single-use QR pairing (`qr-svg.js`), expiring bearer tokens, and per-IP rate limiting. [Local Remote Gateway](../../../extensions/chat/lib/remote-gateway.js#L1-L80) · [Settings Remote UI](../../../extensions/chat/extension.js#L10600-L10615)

## Multi-lane Routines and Agents panel

Write multi-step parallel workflows as Markdown Routines (compiled by `routine-parser.js`) and run them through `RoutineRunner` with isolated Git worktrees per lane, workspace gates, optional recurring schedules, and automatic pruning of merged lane worktrees. Inside the chat, Routines and Councils render as inline book-spline fork/merge cards synced live with the **Agents** panel (opened from the top-right header button). When the Agents panel is narrower than 600 px, its agent list collapses into a left-side vertical icon rail that preserves running spinners, completion dots, worktree/Council indicators and hover tooltips. Agents and supervisors coordinate through the minimal-token `clanker-ctl` control plane with mailbox fallback. [Routine Markdown compiler](../../../extensions/chat/lib/routine-parser.js#L185-L220) · [Parallel routine runner](../../../extensions/chat/lib/routine-runner.js#L136-L180) · [Agents narrow rail](../../../extensions/chat/media/style.css#L1369-L1410) · [Inline agent splines check](../../../extensions/chat/test/inline-agents-ui.mjs#L1-L60) · [Agents narrow rail check](../../../extensions/chat/test/agents-narrow-rail.mjs#L1-L60)

## Cross-vendor job lifecycle

`clanker-agent` starts or waits for a detached job in a chosen project, with model and permission information. The job writes status and `result.md`, preserving partial output on failure or cancellation. The chat's **Agents** view restores jobs and can show Copilot tool activity under the originating chat. [Launcher and artifact contract](../../../docs/agent-bridge.md#L21-L65) · [Detached run, cancellation and sign-in checks](../../../extensions/chat/test/clanker-agent.test.js#L136-L246) · [Chat ownership and restored events](../../../extensions/chat/test/bridge-agents.test.js#L10-L90)

These are fake CLI and HTTP fixtures. Integration owners still need Telegram pairing and delivery through a real tunnel, the installed Visor handshake, and cross-vendor jobs on each live CLI. Claude's native **Remote Control** uses the separate [provider session workflow](../providers/turns-and-handoffs.md#live-stream-and-native-sessions).
