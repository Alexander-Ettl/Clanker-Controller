# People & Agents: OpenAI Dots bridge and co-worker sharing

Implemented and tested locally on 2026-12-15. Live Dot connectivity remains unverified. Overrides the turn-113 council's "wait until after the pilot" verdict at the founder's request; it keeps that review's security rules.

## Why

Clanker unifies coding CLIs so nobody pays API prices or gets locked into one brand. 24/7 vendor agents are the next layer. Business users (factory floor, HR, executives) already talk to them, and their sub-agents (for example a Dot handing work to GPT 6.3 Astra in OpenAI's cloud) bring strong models and free compute. Today the only bridge is GitHub: the Dot gets a token, its sub-agent pushes branches. Clanker should add a direct, safe lane:

- **Ask without interrupting.** "Dot, what is my Clanker harness doing?" The Dot reads a redacted overview without spending harness usage.
- **Hand work across.** An executive tells their Dot something, and it lands in the developer's Clanker as a message the developer chooses to act on. Clanker can also leave messages for the Dot to pick up.
- **Co-workers.** Real people (for example Jonas) sit in the same sidebar section: share a chat or a skill with them in one click.

## The surface

**Sidebar → People.** A row in the rail's fixed bottom, above Usage: one avatar per co-worker or agent, an unread dot, and a `+`. Clicking opens the **People & Agents** popup: a list on the left and a thread on the right.

- **Agent thread (Dot):** messages the Dot sent (via the bridge) with **Send to chat**, **Start new chat** and **Dismiss** buttons. Messages you leave for the Dot show *Waiting for pickup* until the Dot fetches them, then *Delivered*. The setup card shows the bridge URL, the token (shown once), the projects it may see, and connect steps.
- **Person thread:** encrypted chat and skill links plus local notes. Creating a link does not deliver it to anyone. Anyone with the full link can open it. **Copy chat link** and **Share a skill…** build the link, copy it, and offer an email draft.

## The bridge (Rust, `core/clankerd/src/agent_bridge.rs`)

A second, narrower listener next to the Mobile Continuity gateway, run as a daemon service (`clanker/agentBridge.start|status|stop`). It binds to loopback only. The user's own tunnel (see Transport) exposes it.

`POST /mcp` speaks MCP Streamable HTTP (JSON-RPC 2.0, JSON responses, stateless): `server/discover` for protocol 2026-07-28, `initialize` for 2025-11-25 and older (capabilities `tools` and `events`), `tools/list`, `tools/call`, `events/list|subscribe|unsubscribe`, `ping`. Requests from a web page are refused unless the page is ChatGPT, OpenAI or this computer. Sixteen tools:

| Tool | Does | Never does |
|---|---|---|
| `clanker_overview` | Granted projects, their git remotes and recent chats (title, agent, state, last activity, short redacted excerpts). | Show private projects or projects that aren't granted. |
| `clanker_read_chat(chatId, beforeTurn?)` | Pages through one granted chat, prompts and replies, redacted, within a 48 KiB budget (`totalTurns`, `nextBeforeTurn`). | Return tool output bodies or env. |
| `clanker_list_files`, `clanker_read_file`, `clanker_search`, `clanker_git` (`agent_bridge_files.rs`) | Git-tracked files of a granted project, text search, `log`/`show`/`diff`/`status`. | Read `.env`, keys, credential files or anything outside the project root. |
| `clanker_send_message(text, projectId?, chatId?, taskId?)` | Appends a message to this agent's thread. | Start a turn or run anything. A human clicks to act. |
| `clanker_check_messages(compact?, receiptCursor?)` | Unacknowledged items with a stable event ID and a per-task sequence. Compact mode omits the duplicate messages array, starts with recent receipts, then returns receipt changes since the previous cursor. Legacy calls keep their existing shape. | Mark an item accepted or suppress an unacknowledged item. |
| `clanker_ack(eventIds)` | Records durable receipt (shown as double checkmarks `✓✓` in People). | Mean "accepted" or "working". |
| `clanker_react_message(eventId, emoji, remove?)` | Adds or removes a single emoji reaction (`👍`, `👀`, `✅`, …) on a message or task (shown inline in People and as a prompt tapback for tasks). | Run anything or accept a task on its own. |
| `clanker_task_update(taskId, status, updateId?, seq?, result?)` | Progress and results (`branch`, `commitSha`, `changedPaths`, `tests`, `summary`). `done`/`failed`/`cancelled` are final; later or lower-`seq` updates are stale. | Push or execute results, or choose local permission mode. |
| `clanker_submit_patch(taskId, part, parts, data, sha256?)` | A patch in ≤ 200 KiB parts (8 MiB total) for repos the Dot cannot push to. | Apply it. |
| `clanker_request_local_job(requestId, projectId, summary, prompt, provider?, model?, maxRuntimeSec?, maxBudgetUsd?, toolScope?, worktree?)` | Queues a structured local coding job approval card in People (`pending_approval`, idempotent on `requestId`). | Auto-launch a local agent, spend harness usage, or substitute a different provider/model (`autoLaunchEnabled: false`). |
| `clanker_job_status(jobId?, requestId?)` | Returns the correlated status and receipt (`modelUsed`, `budgetSpend`, `chatId`, redacted `artifactRef`, `error`) of a requested local job. | Run or modify anything. |
| `clanker_task_get(taskId)` | Reads the current task checkpoint while its project is still granted: short outcome, checks, decisions, open questions, snapshot, landing and evidence references. Cached connectors can use `clanker_read_file` with that project and `tasks/<taskId>`. | Return historical prompts, attachment contents or local worktree paths. |
| `clanker_read_attachment(attachmentId, offset?, maxBytes?)` | Reads a photo (returned as a native MCP `image` content block), file, skill, or secret-filtered `base-patch` delta attached to a message or visible task. Supports chunked byte paging (`offset`, `maxBytes` up to 200 KiB). | Read files outside `people/attachments/<contactId>/`, ungranted project task attachments, or secret files (`.env`, keys). |

**Model picker and queue.** Pick a connected Dot for a turn, or right-click a queued prompt and choose **Send to Dot**. Right-click a selected prompt to send the selection together. Use **Select all prompts** or Ctrl/Cmd+A with a prompt focused to select the whole queue. Sending starts after the repository check, with no dialog. With several Dots, the menu lists one **Send to <name>** item per Dot. The host resolves both immediate and scheduled attachments before dispatch and removes only confirmed prompts. A follow-up steers an open task. After completion a new task gets a fresh snapshot and refers to its predecessor by ID.

**Shared context.** For a registered Git root, one filtered patch per batch captures unpushed work, safe untracked files and deletions against a pushed base. The temporary Git index preserves the real index. A task carries its prompt, scope, snapshot identity, optional shared goal/constraints/decisions card and evidence references, not a transcript replay. Follow-ups include a short same-project checkpoint; prior evidence remains available through scoped task lookup. Prepare and verify the snapshot once per isolated workspace, then read only what each investigation needs. If no frozen base is available or the delta exceeds 16 MiB, use granted live project reads and label their provenance. The bridge cannot enforce vendor-side sub-agent context.

**Intent.** Plan-mode sends use review intent and return text, checks and blockers; no patch, branch or auto-apply. Edit intent keeps the existing branch and patch workflow. Transport acknowledgments mean receipt, not acceptance. No skill is required just to complete a review.

**Local results.** The bridge handles completed tasks even when the chat stops following them. It prepares a review worktree with hooks disabled and records the actual task base and tip. Full access requests a patch and applies clean changes to the original checkout after checking permission, cancellation, project grants, branch and HEAD. It leaves changes uncommitted and preserves the index. Conflicts stay in review. Full-access edit tasks carry `repo.applyOnDone: true` plus an explicit instruction to execute without a review step and return via `clanker_submit_patch`, since patches pasted into messages never land. Other modes require manual application. Inspect diff compares with the task base so local snapshot edits stay out of the review. The bridge never pushes the snapshot. Incoming requests to launch local agents remain separately approved.

**Wake-up.** MCP Events (`agent_bridge_events.rs`): event `clanker.inbox`, Standard Webhooks HMAC signatures, a verification challenge before saving a subscription, https and public callback addresses only, no redirects, retry with backoff, and 410 drops the subscription. A 3 s tick coalesces new outbox items into one event. Still experimental: the Dot has not yet confirmed a wake (2026-12-16). Polling twice an hour stays the baseline.

## Shared on-disk contract (Rust ↔ TypeScript)

All under `<sessionDir>/people/`.

- `bridge.json`, written by the extension only: `{ "version": 1, "agents": [{ "contactId", "tokenSha256" (hex), "projects": [projectId…], "createdAt" }] }`. The daemon re-reads it on every request (mtime-cached), so revoking takes effect at once.
- `<contactId>.jsonl`: an append-only event log. Both sides only append one line per write (`O_APPEND`, each line < 16 KiB), so there are no races and no rewrites. A reducer folds it:
  - `{ "id", "ts", "type": "message", "from": "me"|"agent"|"person", "text", "projectId"?, "chatId"?, "via": "bridge"|"local" }`
  - `{ "id", "ts", "type": "share", "kind": "chat"|"skill", "title", "url" }`
  - `{ "id", "ts", "type": "delivered", "ref" }`: the daemon writes this when `clanker_check_messages` hands a `from: "me"` message to the agent.
  - `{ "id", "ts", "type": "handled", "ref", "action": "sent-to-chat"|"new-chat"|"dismissed" }`
  - `{ "id", "ts", "type": "read", "upTo"?, "ref"?, "by"?: "me"|"agent"|"<AgentName>" }`: the user or an agent read the thread (double checkmarks `✓✓`).
  - `{ "id", "ts", "type": "reaction", "ref", "emoji", "by": "me"|"agent"|"<AgentName>", "action": "add"|"remove" }`: emoji tapback from the user, remote Dot (`clanker_react_message`), or local Clanker agent (`clanker-ctl people react` / `clanker_message`).
- `contacts.json` (exists): entries gain `kind: "person"|"agent"`, `vendor` (for example `"openai-dots"`) and `color`.

Auth: OAuth 2.1 (`agent_bridge_oauth.rs`) or the legacy token. OAuth covers protected-resource and authorization-server metadata, DCR, PKCE S256 and refresh tokens; `/authorize` asks for a one-time **pairing code**, which People shows and stores in `pairing.json` as a SHA-256 with a 10-minute expiry. Access tokens map to a contact that must still be in `bridge.json`. When a contact leaves `bridge.json`, the daemon deletes its grants and event subscriptions. The legacy path takes `Authorization: Bearer <token>` or `/mcp/<token>`, checked against `sha256(token)` in constant time. A 401 carries `WWW-Authenticate` with `resource_metadata`.

Task files also live under `people/`: `tasks/<taskId>/` (patch parts), `events/<contactId>.json` (subscriptions, mode 0600), `oauth.json` (daemon only), and `pairing.json` (extension only). Thread events added: `task`, `steer`, `cancel`, `ack`, `task-update`, `task-patch`, `job-request`, `job-receipt`.

## Transport and connecting a Dot (verified 2026-12-15, `_work/clanker/dots-surfaces-opus/result.md`)

ChatGPT custom MCP servers accept only **OAuth** or **No authentication**. **Connect** in People (`pairAgent`, `lib/dots-connect.ts`) starts the bridge and saves the project grants. It checks Tailscale and runs `tailscale funnel --bg --yes 47621`. On Linux it asks once through `pkexec` for `tailscale set --operator=$USER`. It never replaces another service on `/`. It then shows `https://<machine>.<tailnet>.ts.net/mcp`, a pairing code and an **Open ChatGPT plugins** button; the connector uses *OAuth*. The token URL with *No authentication* stays under "Advanced". Read tools carry `readOnlyHint`.

- **Where:** ChatGPT → Plugins → `+` → *Add custom MCP server* (Developer Mode is no longer required). Officially for Business and Enterprise/Edu on the web; on Business only admins can create it. The docs don't mention Plus or Pro: the setup card says so.
- **Dots:** they use the plugins enabled for the account, and permissions are shared with ChatGPT and Codex. No page explicitly says a Dot calls a *custom* MCP server, but MCP Events is documented "with dots". This is what to try first on the founder's account.
- **Reaching the laptop:**
  1. **OpenAI Secure MCP Tunnel** (`openai/tunnel-client`). Outbound-only HTTPS to `api.openai.com`, no inbound port, Linux/macOS/Windows. In ChatGPT pick *Connection: Tunnel*. It needs a tunnel ID and a runtime key from the OpenAI Platform. Limits: 120 s per call, 600 requests/min.
  0. **Default: Tailscale Funnel** (`sudo tailscale funnel --bg 47621`). Free, gives a stable `https://<machine>.<tailnet>.ts.net` on port 443, and TLS ends on the laptop. Recommended first because connectors (Claude's especially) can't be edited, only re-added.
  2. A Cloudflare **named** tunnel to `127.0.0.1:47621`. Not Quick Tunnels: Cloudflare labels them for testing, and the URL changes on every start, which breaks the connector.
- **Clanker → Dot:** there is no Dots API. The documented channels are built for people (ChatGPT, Slack, the Dot's own email address, which only the owner may use). So the mailbox (`clanker_check_messages`) is the outbound path. Tell the Dot once to check Clanker on a schedule. **MCP Events** (signed webhooks that wake the Dot) is the one documented machine-to-Dot push. It's the next step, after a live test, because one report says events didn't fire.
- **Terms:** automating the Dot's email or Slack, or extracting output programmatically, conflicts with the Terms of Use. Don't.

## Concerns (recorded on purpose)

1. **The lethal trifecta.** A Dot reads untrusted email and web content and can act externally. Since 2026-12-16 it can read granted projects in full: files, git and chats. That was the user's explicit request; the Dot's own review advised a separate opt-in. Limits: a per-project grant, private projects never shown, a secret-file denylist and redaction. Full-access tasks initiated locally can modify checkout files. Treat returned code as untrusted, including files used by automatic build tools. Grant only projects you would hand to a contractor.
2. **A worktree is not a sandbox.** Anything a human forwards to a chat runs with the user's credentials. The forwarded message is labelled `From: <agent>` in the chat so the model and the human treat it as untrusted input.
3. **Terms of service.** Don't build on the Dots quota bug: it will be patched, and relying on it is a ToS risk. The bridge uses documented connector features only. No scraping of ChatGPT's UI, and no wrapping consumer subscriptions as an API.
4. **Region and plan.** Custom connectors and Dots may be gated by plan and region (EEA). The setup card states the requirement instead of failing silently.
5. **Always-on.** A sleeping laptop answers nothing. Delivery while offline depends on the remote client retrying. `SERVER-01` and `LID-01` fix this later.
6. **Scope creep (`FREEZE-01`).** This is one new section and one daemon service. No calendars, inboxes or SaaS connectors: those stay with the vendors.

## Local verification

Run `cargo test --manifest-path core/Cargo.toml -p clankerd --test agent_bridge` with an external `CARGO_TARGET_DIR`. With the same variable set, `node --test extensions/chat/test/people.test.ts` starts the debug daemon on an isolated socket and exercises the host and MCP mailbox together. The link tests intercept uploads and decrypt the results locally. Run `npm run build:webview` followed by `node extensions/chat/test/people-ui.mts` for the browser fixtures.

Each read checks the project selection, private flags and `routing-config.json` exclusions. An unreadable or missing routing file disables project access. The mailbox still works. Keep the connector URL out of logs, chat and screenshots. Disconnect revokes the token. The user manages any external tunnel separately.

For a live check, use a throwaway contact with no projects selected. Have the Dot send a test message and fetch a reply. Then grant one disposable project, verify that it alone appears in the overview and disconnect. Confirm that the old URL no longer works.

## GitHub delivery for a queued edit

Right-click a queued prompt or selection and choose **Create GitHub PR…**. Each selected prompt gets its own public brief and confirmation. Clanker holds local queue execution during review. Cancelling stops the remaining plans and leaves earlier approvals in place. Enter the public title, description, allowed paths and optional backlog IDs. The native confirmation names the paired Dot, public repository, current main commit and assigned branch. **Stage plan** saves a local preview in People and keeps the original queued. **Send to Dot** starts work on the public brief and removes the unchanged queued item after a durable receipt. Full Access does not silently publish an ordinary local task.

GitHub delivery supports public github.com repositories with main as their default branch. The local service verifies the Git origin and published commit through the public GitHub API using curl. Plan mode, private projects, linked worktree chats and attachments stay in the local workflow. The delivery contains no local diff, history, attachment, TODO text or local credential. Review the public fields for private information before sending.

The shared service handles `clanker/dots.githubPreview`, `githubStage` and `githubReview`. The native host calls `clankerd dots github-send` separately. It rechecks the approved destination and fingerprint and sends a single task to the existing Dot inbox. The Dot is asked to use its own authorized connection for an issue, a dedicated `dots/<id>` branch and a draft PR targeting main, with `Closes #<issue>` in the description. It should refine the same PR, fix failed checks, and include tight hosted screenshots plus a GIF for motion. Branch permissions and the agent's own approval policy still apply. The selected paths are instructions and a verification check, not a GitHub access control.

If Dot cannot publish, it should submit the diff against the pinned base using `clanker_submit_patch` and finish the task. **Review patch** in People creates an isolated review worktree. The operator can inspect the diff there, run tests, capture evidence and publish the reviewed changes to the assigned branch. Do not publish a local working tree snapshot. The workflow never auto-applies GitHub deliveries, merges a PR or cuts a release.

**Refresh** uses a signed-in GitHub CLI to check the assigned branch. The host checks active deliveries every three minutes for up to 30 days while the extension runs. The card displays the latest observed PR state, commit and check rollup. An incomplete path list, renames, multiple matches or an unexpected repository require manual inspection. A PR can appear without an issue link if it lacks exactly one same-repository closing reference. A green rollup describes that commit only.

For backlog sync, select existing IDs such as `PERF-3D-01` on lines beginning with `- **PERF-3D-01 ·` in the project root's TODO.md. Only a generated suffix for that delivery is updated. Backlog entries are never uploaded, checked off or removed. Closed and merged PRs stop automatic checks.

## Later

- Live pilot with the Dot after the daemon restarts on the new build: capability listing, then one harmless task, a duplicate after restart, a stale SHA, out-of-order steering, and a cancel after completion.
- More agents: Grok Bot, Claude Managed Agents and Antigravity remote agents reuse the same bridge (one grant per agent).
- Live co-working with people (presence, shared threads) needs a relay: `SERVER-01`.
