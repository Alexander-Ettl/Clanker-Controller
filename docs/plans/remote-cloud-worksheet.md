# Remote and cloud: worksheet

Working sheet for building [the multi-machine plan](multi-machine.md) · started 2026-12-25 · branch `feat/remote-cloud` · local commits only, nothing pushed.

Alexander asked for steps 3 to 6 of the plan to be built in one long unattended session, so `FREEZE-01` does not apply to this branch. Budget under R11: that one session. Stop rule: every step below is either proven on a real machine or listed under "Not done" with the reason.

## Decisions

| Question | Decision | Why |
|---|---|---|
| How does a computer reach a hub? | SSH. The hub runs `clankerd link`, which joins the SSH channel to its own daemon | No open port and no new login. Removing one device's SSH key revokes that device. The daemon's token never leaves the hub |
| Who holds the connection? | The local `clankerd`. It offers one local endpoint per machine, and every client uses that | VS Code, the desktop app and later clients get remote machines without their own SSH code |
| How does code travel? | Git bundles over the same link, into refs under `refs/clanker/` | Works without GitHub, includes uncommitted work, and never moves a branch or touches your files by itself |
| Where does the agent work? | In its own worktree on the hub, one per chat | Two chats can't overwrite each other |
| Which tools and logins? | The hub finds its own `claude`, `codex` and so on. A client can't send a program path, an environment or an account folder | A login never travels, and a paired device can't run any program it likes |
| Who writes the chat? | Only the hub that runs it. Devices send requests (`clanker/hub.send`, `hub.stop`, `hub.approve`), the hub writes and tells every device the new revision | There is nothing to merge, and a device can't send a program path or a login. This replaced the first idea, refusing outdated saves |
| How does a phone connect? | The hub's own web page, over Tailscale, paired with a one-time code. Each device has its own key and role | One phone can be revoked alone. A guest can only suggest |
| Who hands work to a provider cloud? | The hub of this computer, which clients reach without SSH | Queue, phone, guests and code transfer work there as for any other chat, and nothing had to be built twice |
| How do changes come out of Codex’s cloud? | The same thread prints a patch with the full hashes of every file; Clanker applies it and compares the hashes | There is no command for it since 0.175. A patch with one wrong character is refused |
| How does Claude answer from its cloud? | It pushes to a branch Clanker names, with the answer as commit message; the hub asks GitHub for that branch | Uses only documented steps. Its transcript can’t be read by a script |
| Which cloud gets a message? | The one of its model. "Cloud" is one place, and a chat can have work at several providers | Choosing a provider twice, as a place and as a model, was one step too many |
| How does Gemini work in the cloud? | Antigravity's remote agents, started in a terminal for every message with the whole conversation; the answer comes on a branch, as with Claude | `agy --remote-agent` takes a first message in a terminal but has no print mode ([request](https://github.com/google-antigravity/antigravity-cli/issues/2114)). Jules, Google's older cloud agent, ends on 2026-12-31 |
| How do Slack and Teams reach a hub? | The hub asks Slack for new mentions through the owner's own Slack app; Teams calls the hub's page with a signed request | Slack then needs no address on the internet. Teams offers no way without one |
| How is a provider cloud used? | Only through the vendor's own command, on a machine where you are signed in | Rule 1 of the plan |
| How is hosting for customers built? | One virtual machine per customer with this same hub, never several customers in one hub ([decision paper](hosting.md)) | An agent has the rights of the hub's user, so only a machine of its own separates customers |
| Does the hub need a database? | No, files | Measured with 30 agents: saving takes 1 to 4 ms. See the paper for when to look again |
| Who makes a copy of a busy hub? | The hub itself, chat by chat, with the files that belong to each | A copy from outside caught half-written files and results of another moment |

## Steps

Status: ☐ open · ◐ in progress · ☑ built and tested · ★ also proven on a real machine

- ★ **1. Link.** `clankerd link`, machine list, local endpoint per machine, reconnect
- ★ **2. Hub.** `clankerd hub` that stays up; reports system, tools and sign-in state; finds its own tools
- ★ **3. Code transfer.** Send a snapshot, prepare a worktree, bring the result back
- ★ **4. A chat turn on another machine.** From the editor; survives a closed laptop; approvals; stop. Codex and Gemini on Windows and Linux, Claude on Linux
- ☑ **5. One writer per chat.** The hub writes, devices ask; session id and text kept after a turn that ended without an editor
- ★ **6. Editor UI.** Machines in Settings, "Run on" in the composer, result strip with apply, undo and conflicts
- ★ **7. Phone and browser.** Pairing, devices, roles, live chat, approvals, questions, queue, files, new chat; starts again after a reboot
- ☑ **8. Guests.** Invite somebody to one chat from the editor; they read and suggest, the owner sends
- ★ **9. Provider clouds.** Codex (proven end to end), Claude (start in a terminal and messages proven; the answer through a branch tested with a stand-in), Copilot and Gemini (tested with stand-ins)
- ☑ **9b. One place for all clouds.** The model decides who gets a message; a Codex answer that a sleeping computer missed is fetched
- ☑ **10. Handoff.** Any place to any other with the conversation and the code; a chat started on the phone opens in the editor; deleting or moving a chat tidies up over there
- ☑ **11. Slack and Teams.** News when a chat is done or waits; a mention becomes a draft that only the owner starts; tested with stand-ins for both services
- ★ **12. Release check** on several computers with one command: code, tests and hub pass on Windows and two Linux computers, VS Code on Windows and Kubuntu. The server has no hidden display, so VS Code is skipped there
- ☑ **13. Account safety.** A test for each rule of the plan; the Google Cloud warm-up, which stored a Codex sign-in in a bucket, can no longer be set up or prolonged, only paused and removed
- ★ **13b. Skills and instructions.** A switch per computer: personal skills, `CLAUDE.md` and `AGENTS.md` go there and stay current. Nothing written over there is overwritten; off takes back only what was placed
- ★ **14. Review and docs.** Two review rounds by Astra and Neon on the code, full suites on three systems, [guide](../remote-and-cloud.md) and support matrix

## Findings

- 2026-12-25 · Codex removed `codex cloud` in 0.175. The replacement is `codex exec --cloud [--env ID] --json`, and `codex exec resume <id> --cloud` continues a task. Seen in the help of 0.180.0.
- 2026-12-25 · `claude --cloud "task"` starts a cloud session; `claude -p "message" --cloud <id> --output-format json` sends a follow-up without waiting for the reply ([docs](https://code.claude.com/docs/en/claude-code-on-the-web)).
- 2026-12-25 · `agy` has a `--remote-agent` flag, so the plan's sentence that Antigravity's remote agents can't be scripted needs checking.
- 2026-12-25 · Bug: after a turn finished with the editor closed, the daemon stored the provider's session id as `cliSessions`, which nothing reads. The next turn could not resume. Fixed in step 5.
- 2026-12-25 · Bug: the daemon looked for `<chatId>.json`, but the editor names its files `<createdMs>_<chatId>.json` and signs them. A queued prompt that ran with the editor closed was therefore never saved, and only the last reply came back. The daemon now finds the file and signs what it writes.
- 2026-12-25 · Tool offsets in the daemon's snapshot counted bytes, the editor counts UTF-16 units. After an umlaut a restored step sat in the wrong place. Fixed.
- 2026-12-25 · Windows: a program started over SSH can't read sign-ins stored in the Credential Manager. The hub is therefore started through a scheduled task inside your desktop session. Without a desktop session it starts detached, and tools that keep their login there report "not signed in".
- 2026-12-25 · Real turns: Claude and Codex on the hub (approval asked and answered), Codex on Windows. Uncommitted work arrived, `.env` stayed home, and the result was applied locally.
- 2026-12-26 · Bug: undoing an applied result put the old files back and lost edits made since. Undo is now a three-way merge that takes out only what was applied.
- 2026-12-26 · `agy` has no sign-in status, but `agy models` lists the models only when signed in. The hub uses that for both.
- 2026-12-26 · A spent limit or a lost sign-in arrives as an ordinary reply. The hub's queue now pauses on it, so waiting messages don't hammer an account that was told to stop.
- 2026-12-26 · Existing behaviour, not changed: when Claude's process crashes after its first words, the reply ends without a note (`core/clanker-stream/src/claude.rs`).
- 2026-12-26 · Browsers send cookies to every port of a computer. The page's cookie therefore carries the hub's own name, so two hubs on one computer don't sign each other out.
- 2026-12-26 · Bug: a suggestion the owner accepted carried the owner's device as its author and vanished when sending failed. It now keeps the guest's name and waits again after a failure.
- 2026-12-26 · Codex Cloud streams like a local run, with model and effort, and starts from GitHub’s default branch. Without a GitHub origin its workspace is empty and read-only.
- 2026-12-26 · Stopping `codex exec --cloud` only stops the listening. The step goes on in the cloud, and the stop button says so.
- 2026-12-26 · `claude --cloud` refuses to start outside a terminal and asks there before it trusts a folder or uploads a repository. Clanker opens a visible terminal and types no answers.
- 2026-12-26 · Claude’s cloud may push to any branch (its documentation), so Clanker can name the branch the answer comes on.
- 2026-12-26 · `agy --remote-agent` answers “does not support --print yet”. The plan’s sentence stands: Antigravity runs on your own machines.
- 2026-12-26 · Bug: after a chat was deleted on the other computer the editor kept its last reply running for ever. It now ends it, and the next message brings the conversation there again.
- 2026-12-26 · A chat finds its project on another computer through the first commit, not through the folder name. A chat whose project is missing can still go on; its changes stay where they are.
- 2026-12-26 · Slack's low limit for reading messages (one request a minute) applies to apps sold outside its marketplace. An app of one's own workspace is exempt ([docs](https://docs.slack.dev/changelog/2025/05/29/rate-limit-changes-for-non-marketplace-apps)).
- 2026-12-26 · Microsoft retired the old Teams connectors in May 2026. News goes through a Workflows address, tasks through an outgoing webhook, which works only in public channels ([docs](https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-outgoing-webhook)).
- 2026-12-26 · A tool that ends with an error code no longer lets the hub's queue go on, and its reply is marked as failed.
- 2026-12-26 · The Google Cloud warm-up copied a separate Codex sign-in into a storage bucket and refreshed it there, which breaks rules 1 and 2. A running one is left alone, its owner is told once, and it ends by itself within 30 days because prolonging is gone.
- 2026-12-26 · Nine existing files read a provider's sign-in file on this computer, to show the account or the plan. None sends it anywhere. `test/account-rules.test.ts` names them and fails when a tenth appears.
- 2026-12-26 · The code transfer held back `auth.json` but not the sign-in files of Antigravity and Gemini CLI. Now it does.
- 2026-12-26 · The plan promised that skills and settings sync, and no step covered it. Clanker's own settings already travel with VS Code's Settings Sync, so step 13b covers skills and instructions, and leaves permissions, hooks and `settings.json` out.
- 2026-12-26 · The release check found two faults of this branch: a test that did not know the phone page's config, and VS Code looking for the visible Wayland desktop instead of the hidden one.
- 2026-12-26 · Bug, also on `main`: on a standard Windows, PowerShell refuses scripts, so shrinking images before they go to a model never worked there. The release check on the Windows PC found it.
- 2026-12-26 · Reviewing took two rounds with four reviewers each and brought more than 50 findings, some of them twice. The gravest ones of round 2: another computer could send the editor any control message, a silent stranger could occupy every place of the phone page, and staged secrets travelled.
- 2026-12-26 · Only the events of a turn are taken from another computer now, by a list of what is allowed instead of what is not.
- 2026-12-26 · Bug: a hub that was started right after `hub stop` found the address still in use and gave up. Starting now waits for the old one.
- 2026-12-26 · Bug: after a restart without a shutdown the state file still held the key of the hub before, and the first connection failed with "invalid bearer token". Found when the Windows PC had restarted. Starting now tries until the new hub answers with its own key.
- 2026-12-26 · Intended: a committed `.env` travels with the repository (the user is told); full access given in the editor stays when the phone continues the chat (the page shows it).
- 2026-12-26 · Bug: `hub stop`, and every update of a hub, waited for tools that stay ready after a reply, such as Antigravity, and kept the address taken meanwhile. A hub that is ending now lets them go.
- 2026-12-26 · Antigravity's own `auto` mode refused a plain edit in the one try and ended without a word. The failed step shows it. "Ask" and "full access" worked. The same happens without another computer.
- 2026-12-26 · Every release check left about 230 temporary folders on each computer. They now go into one folder that is removed.

- 2026-12-26 · Bug: Codex streams its answer, so a computer that went to sleep lost it although the work went on. The hub now notices a broken or silent connection after waking up and asks the same thread for its answer.
- 2026-12-26 · The menu for the place of a chat was hidden without a second computer, so the clouds could hardly be found. It now shows for every project.
- 2026-12-26 · Council, round 1 (Claude Opus 5.6, GPT 6.3 Astra, Gemini 4 Neon: 6, 5 and 6 of 10): messages could be lost on a full disk, text from others could get full access, nothing limited or cleared the hub, updates never reached a busy hub, one stuck computer blocked all.
- 2026-12-26 · Council, round 2 (6, 5 and 7 of 10): the health check added after round 1 took its locks in another order than the rest and **froze the whole hub**. Reproduced with a test, `hub_care.rs` `asking_how_it_is_never_stops_the_hub`. Three locks in one expression are held until its end.
- 2026-12-26 · Round 2 also found: clearing up could remove another chat's folder when one note was damaged; a copy of a busy hub could be useless; an accepted suggestion got full access after an edit; a phone message sent during a move was dropped; a moved chat ran twice when its computer was away; a second Gemini message replaced the first. Each has a test in `hub_care.rs`, `cloud.rs` or `remote-chat.test.ts`.
- 2026-12-26 · Kept as it is: an accepted suggestion that goes to a provider's cloud works there without questions, because it runs in the provider's machine on a branch of its own. When more than 5,000 messages arrive in a Slack channel between two looks, the oldest are left out, and the log says so.
- 2026-12-26 · Council, round 3 (7, 7 and 8 of 10): when the answer to a move got lost, the waiting messages were lost with it; now the hub keeps them until the other place confirms. New edits that did not fit moved the name of the old state, so a copy could not be restored. A copy left out large, secret and nested files without a word. An expired Gemini claim could send a message twice. "Steer", undo and "continue" dropped the mark of text from others, also for turns on this computer. Tests: `hub_care.rs`, `cloud.rs`, `hub_channels.rs`, `remote-chat.test.ts`, `auth-hold.test.ts`.
- 2026-12-26 · Council, round 4 (7, 7 and 8 of 10): a chat that came back to a computer it had been on did not bring what was said meanwhile. The receipt of a move went to the new computer instead of the old one. “Continue”, a repeat and a spent limit gave text from others full access again, so the hub itself now decides who wrote a message. One unreadable file stopped a whole copy. A new chat refused on the phone stayed behind empty.
- 2026-12-26 · The first fix for the returning chat had a fault of its own, seen as a test that failed one time in three: the answer “unknown chat” to a question asked just before a chat was created marked it as not created, and the editor stopped listening to it. A question is now only asked about a chat that is open there.
- 2026-12-26 · Council, look at the fixes of round 4 (8.5, 7 and 8 of 10): messages that came late were not offered again when another window worked in the chat; what was said at home was lost when a turn still ran over there; a line that dropped while changes were fetched left the queue paused; a guest’s text repeated after a move had the owner’s rights. Fixed and tested, not reviewed again. Left as it is: a chat that is open but idle in a second window can write over a late message, and a prompt whose files stayed on another computer can be scheduled after its notice.
- 2026-12-26 · Bug, also on `main`: on Windows, ending a stuck service reported failure because Windows removes a process a moment later. The release check on the Windows PC found it.
- 2026-12-26 · Bug, also on `main`: on a busy Windows PC `taskkill` needs 2.1 to 2.7 seconds (0.8 when idle, measured) and was cut off after 2, so a stuck service lived on. It is now ended directly as well.

## Rules and their tests

| Rule | Where it is tested |
|---|---|
| Only the vendor's own tool, run as it is; a sign-in is never read for, or sent to, another computer | `account-rules.test.ts`; `remote_nodes.rs` `a_message_cannot_bring_a_program_or_a_sign_in`; `code_transfer.rs` `new_secret_files_stay_home_and_are_named`, `a_staged_secret_is_as_new_as_any_other`; `personal.rs` `a_link_does_not_lead_to_keys_and_conversations` |
| Each computer signs in once by itself | `sign_in.rs` starts the official sign-in over there; nothing else exists |
| Nobody uses another person's subscription: guests, Slack and Teams only suggest | `remote_nodes.rs` `a_guest_only_suggests`; `hub_web.rs` `guests_viewers_and_other_pages_are_kept_in_their_place`; `hub_channels.rs` |
| No second account of the same provider to get around a limit | `account-rules.test.ts` `only a click changes the account of a provider`; the hub's queue pauses on a limit |
| Another computer cannot steer this one | `remote-chat.test.ts` `a computer that is not what it seems cannot steer the editor` |
| Strangers in the network lock nobody out | `hub_web.rs` `whoever_only_holds_connections_open_locks_nobody_out` |

## Not done

| What | Why | What it takes |
|---|---|---|
| Claude on Windows as a remote computer | Claude isn't signed in there | one sign-in, then one short chat |
| The answer from Claude's cloud, and Copilot's cloud, with the real services | both need a real GitHub repository to push to | a small private test repository |
| Gemini in Antigravity's cloud with the real service | not tried: whether a remote agent may push to GitHub without asking is not documented | a remote project with a test repository |
| Slack and Teams with the real services | need a workspace and its administrator | an app in a test workspace |
| Notifications on a locked phone | browsers allow them only over HTTPS | decide on `tailscale serve`, then build web push |
| Changes from Codex's cloud without a short turn | Codex has no command for it | wait for one, see `cloud.rs` |
| Linux on ARM as a hub | no binary | one more entry in the build matrix |
| Real tools signed in on a Mac | only stand-ins ran there, in CI | a Mac, one sign-in per tool, one short chat |
| A hub hosted for customers | rule 6: written answers of the providers come first | ask them |
| A hub that starts again after a real restart | the switch works on Windows, but no computer was restarted with it on; the container has to start the hub itself | restart once with it on |
