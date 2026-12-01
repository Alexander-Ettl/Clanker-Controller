# Remote control, Visor and cross-vendor agents

Clanker can receive prompts through optional integrations. Telegram routes to chats, Visor calls editor commands, and the cross-vendor agent launcher captures a separate job and result.

## Telegram and Cloudflare tunnel

**Configure Telegram** pairs a bot and owner before saving the connection. The optional **Start Tunnel** and **Stop Tunnel** commands manage remote access. Telegram can use polling or a webhook. For a configured owner, other senders cannot run actions. A forum topic maps to one chat within its group, so the same topic ID in another group cannot inherit its route. Messages can queue a prompt, switch chat or model, and answer an outstanding question or approval. [Pairing and forum setup](../../../docs/telegram-setup.md#L1-L63) · [Webhook and sender handling](../../../ai-chat-panel/lib/telegram-bridge.js#L548-L666) · [Topic restart and approval assertions](../../../ai-chat-panel/test/telegram.test.js#L406-L545) · [Owner rejection assertions](../../../ai-chat-panel/test/telegram.test.js#L665-L705)

Telegram approval callbacks are single-use and scoped to their originating chat and request. A stale button cannot approve a later turn that reused the same engine action ID. Webhook delivery rejects a wrong secret, deduplicates retries and still processes distinct out-of-order updates. [Approval and reused action ID assertions](../../../ai-chat-panel/test/telegram.test.js#L31-L60) · [Webhook ordering assertions](../../../ai-chat-panel/test/telegram.test.js#L137-L150)

## Visor and the editor command bridge

Visor detects `aiChatPanel.bridge.info` and capability names before sending. Its Ask AI flow can create a separate chat, queue an exact favorite and report delivery to the caller. If the bridge is absent it can copy the prompt instead. `aiChatPanel.injectPrompt` supports staging without submitting, and `aiChatPanel.summarize` returns an answer without a chat. **Run Next Batch in Clean Session** requires a separate confirmation before clearing the native terminal and sending a micro-handoff. [Bridge command contract](../../../docs/ai-bridge-interface.md#L13-L57) · [Injection, routing and summary handlers](../../../ai-chat-panel/extension.js#L6555-L6581) · [Confirmed batch reset](../../../ai-chat-panel/extension.js#L6593-L6626)

An explicit Visor site root is resolved against the registered projects and overrides the active chat's project. An unregistered site is rejected. For the image handoff, a missing, unsupported, outside-project or oversized file rejects the request before opening a chat or staging any part of the attachment set. [Site ownership and paused queue assertions](../../../ai-chat-panel/test/turn-queue.test.js#L1506-L1527) · [Image validation assertions](../../../ai-chat-panel/test/turn-queue.test.js#L1555-L1569)

## Editor context and project rules

For the unreleased editor commands in this checkout, see [Bring in editor context](../chat/composer-and-editor-input.md#bring-in-editor-context) for staging selections, diagnostics, terminal output and diffs. **Review Diff in Clanker Controller** stages a quote in the active composer. When invoked on a Source Control resource, it scopes the diff to that file and resolves the workspace from the resource first. Use [local Git review](../safety/permissions-and-turn-undo.md#local-git-review) to send a ranked review request directly. [Editor menu and shortcut registrations](../../../ai-chat-panel/package.json#L205-L271) · [Terminal and Source Control handlers](../../../ai-chat-panel/extension.js#L6505-L6546)

Run `/init` to create and open an `AGENTS.md` in the chat's working folder with checks inferred from the project files. If it exists, the command opens it. `/memory` shows which of `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` and `.github/copilot-instructions.md` exist and which differ. The first nonempty file in that order is the source. Selecting a missing file creates and opens it. Choosing **Sync … to all 4 provider files** copies the source over the other files, including existing divergent instructions. [Editor pickers](../../../ai-chat-panel/extension.js#L3068-L3110) · [File order, comparison, writes and scaffolding](../../../ai-chat-panel/lib/project-memory.js#L6-L82)

Use `/agent` to select or create a custom profile for the chat and `/agent clear` to remove the selection. Clanker discovers Markdown profiles in the workspace's Clanker, Claude and GitHub agent directories and the user's Clanker agent directory. The selected profile adds its body and tool preferences to the prompt. [Discovery and file locations](../../../ai-chat-panel/lib/custom-agents.js#L48-L75) · [Profile picker](../../../ai-chat-panel/extension.js#L3112-L3151) · [Prompt prefix](../../../ai-chat-panel/extension.js#L1485-L1494)

## Live Atlas pairing

For the checkout's unreleased [Live Composer workflow](../providers/composer-capabilities.md#use-live-compare), use **Clanker: Connect this chat to Atlas Compare** while the intended chat is active. Pairing binds the code to that chat and the local Atlas tab. Switching the panel to a different chat or closing it ends the connection. [Palette handler](../../../ai-chat-panel/extension.js#L6351-L6371) · [Chat switch](../../../ai-chat-panel/extension.js#L2641-L2648) · [Panel disposal](../../../ai-chat-panel/extension.js#L1917-L1923) · [Browser session](../../../scripts/atlas-compare-stream.mjs#L5-L26)

## Cross-vendor job lifecycle

`clanker-agent` starts or waits for a detached job in a chosen project, with model and permission information. The job writes status and `result.md`, preserving partial output on failure or cancellation. The chat's **Agents** view restores jobs and can show Copilot tool activity under the originating chat. [Launcher and artifact contract](../../../docs/agent-bridge.md#L21-L65) · [Detached run, cancellation and sign-in checks](../../../ai-chat-panel/test/clanker-agent.test.js#L136-L246) · [Chat ownership and restored events](../../../ai-chat-panel/test/bridge-agents.test.js#L10-L87)

These are fake CLI and HTTP fixtures. Integration owners still need Telegram pairing and delivery through a real tunnel, the installed Visor handshake, and cross-vendor jobs on each live CLI. Claude's native **Remote Control** uses the separate [provider session workflow](../providers/turns-and-handoffs.md#live-stream-and-native-sessions).
