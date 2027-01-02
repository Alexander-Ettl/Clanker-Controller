# Your agents on another computer, in a cloud and on your phone

How to run chats somewhere else than on the computer in front of you, and what Clanker does and doesn't do with your accounts. The reasons behind it are in the [plan](plans/multi-machine.md), the state of the work in the [worksheet](plans/remote-cloud-worksheet.md).

## The idea

A **hub** is Clanker's background service (`clankerd`) on a computer of yours: a server at home, a second PC, or this computer. It runs the official agent tools there, each with the sign-in made on that computer, and it owns the chats that run on it. Your editor, your phone and invited people only send requests to it. A turn therefore goes on when your laptop sleeps.

| Where a chat runs | Whose sign-in | What you need |
|---|---|---|
| In your project folder | this computer's | nothing, as always |
| On another computer | that computer's own | SSH access, and one sign-in per tool there |
| In the cloud (Claude, Codex, Gemini, Copilot) | yours, through the provider's own command | a GitHub repository |

## Another computer

1. Make sure `ssh name` works in a terminal without a question. Windows, macOS, Linux x64 and Tailscale addresses are fine. On a Mac, switch on **System Settings → General → Sharing → Remote Login** first; on Windows, install the optional feature **OpenSSH Server**.
2. **Settings → Remote → Run chats on another computer → Add a computer…** Clanker copies its service to `~/.clanker` there and lists the agent tools it finds.
3. If a tool isn't signed in, press **Sign in**. A terminal opens on that computer with the tool's own sign-in. Clanker never copies one.
4. In a chat, choose the computer in the menu left of the composer.

What happens with your code:

- The project must be a Git repository. Clanker sends its current state, uncommitted work included, and each chat gets its own worktree over there.
- After the first transfer, Clanker checks what the hub still has and sends only missing changes. An unchanged project needs no new bundle, even if the previous merge had conflicts.
- In an idle remote chat with an already shared, trusted project, typing can preload saved project edits on the hub. The hub keeps them separate from the working files. Clearing the draft cancels pending work but does not retract an upload already underway. This step sends no draft text or attachments. **Send** checks for newer edits before applying the changes. Private chats, private projects and provider clouds skip preloading.
- Untracked media under the top-level `tmp/` and `temp/` folders stays local during automatic sync. Tracked assets, staged files and source code still travel. Attach a render directly or ask the agent to [fetch it on demand](wiki/integrations/remote-and-editor-bridges.md#run-a-chat-on-another-computer-or-cloud).
- New files that look like secrets, uncommitted changes to such files, files above 50 MB and nested repositories stay home, and you're told which. **What is committed travels**, as with any clone, even a committed `.env`; you're told about that too.
- Changes come back when you press **Apply**. Your own edits since then are kept, a conflict writes nothing, and **Undo** takes back only what was applied.
- Moving a chat home brings its changes along. If they can't be fetched, the chat stays where it is and asks whether to move without them. Waiting messages stay with it. After a move, the other computer starts nothing in that chat any more, not even from a phone. When it was away during the move, messages that reached it later come after the chat and wait until you start them. Files sent from a phone stay over there; Clanker says so and pauses the message that needs them.
- Deleting a chat removes its worktree over there. Files of the agent that Clanker never brings home, such as a new `.env`, are kept there in `~/.clanker/hub/kept/`, and you're told where. After 30 days they and the chat's result are cleared away. The tools' own session files stay with the tools.
- Both computers need Git 2.38 or newer.

**Start again when that computer restarts** sets up a user service on Linux with systemd, a task in your desktop session on Windows, or a login item on a Mac. In a container, add `~/.clanker/bin/clankerd hub start` to its start command. Set `PATH` there so that it contains the folder of the tools, usually `~/.local/bin`; otherwise the hub doesn't find them.

**Use my skills and instructions there** copies your personal skills, `CLAUDE.md` and `AGENTS.md` and keeps them current. It never overwrites a file that was written or changed over there, and switching it off removes only what it placed. Settings of Clanker itself travel with VS Code's Settings Sync.

## The same chats on all your computers

Close the laptop, open the desktop, go on in the same chat, and the other way round.

1. Add the computer that is always on, such as a home server, on each of your computers ([above](#another-computer)).
2. On each of them, **Settings → Remote → Same chats on all my computers**: choose that computer. On a desktop that keeps the chats itself, choose **This computer** there and the desktop's name on the laptop.

From then on chats are up to date a few seconds after a turn ends or the window comes to the front. Before a message goes out in a chat, Clanker looks for news for at most 2.5 seconds.

- **What travels:** your messages, the agents' answers and the chat's title, over SSH to your own computer only. The agents' steps, command output, files and images stay on the computer they were made on; the chat says how many steps there were and what the files are called. Sign-ins, waiting and scheduled messages, unfinished drafts, worktrees and an agent's own session stay too, so an agent goes on from the messages. Messages from very old chats that have no time stay as well. Chats that are marked private, belong to a private project or to one Clanker no longer knows, or match `never_send` in the routing rules never leave the computer. Chats that [run on another computer](#another-computer) are opened from the place menu as before.
- **Your code doesn't travel.** The project is recognised by its Git history. When the other computer had changes that aren't here, the chat says so, and the agent hears it with your next message. Commit and push there, pull here.
- **Closed in the middle of an answer:** the other computer shows your question and says that the answer isn't finished. An agent stops when its laptop sleeps. For long tasks, let the chat [run on another computer](#another-computer).
- **Written on both sides:** everything stays in the one chat, in the order it was asked. If something new arrives while your message is on its way, the message goes back into the input field so you can read the news first.
- **Very long messages:** of a message over 1 MB, only the first megabyte is on the other computers. A note marks where it was cut.
- **Turns that start by themselves:** Continue after a restart or a usage limit does not run when the chat went on on another computer. This also holds for scheduled prompts that run while the editor is closed.
- **Deleting** a chat puts it into Recently Deleted on the others too, unless something new was written there, messages wait there or the chat is open there.
- **Without a connection** everything works as usual and catches up later. When the disk of the computer in the middle is full, new chats still arrive from it, and the settings say that yours are not shared.
- The shared chats are in `~/.clanker/hub/shelf/` on the computer you chose, one readable text file per chat, and part of `clankerd hub backup`. Switching the setting off, or making a project private later, leaves them there. Deleting a chat while the setting is on removes it there too.

## Phone and browser

Turn on **Phone and browser** in the same settings card, then **Add a phone or browser** and scan the code. It works once and runs out after ten minutes. Every device has its own key and can be removed alone.

On a wide screen the page is the hub's **overview**, with all chats beside it:

- **Needs you**: what an agent asks, with the whole command. Allow, deny or answer right there. *Always allow* is only in the chat, where you see what led to it.
- **Working**: the step each agent is at, for how long, how many steps failed, whether it has full access, and when nothing was heard from it for more than three minutes.
- **Finished**: the last results, with what went wrong in the ones that failed.
- **Server**: memory, free disk, how many agents may work at once, and which tools are signed in. In a container these are the container's own figures. It can't see the array, other containers or the rest of the machine.

A phone shows the same in one list. A device that can only read sees all of it without the buttons; a guest sees only the shared chats. There is no terminal and no restart button, on purpose: a browser that was once paired must never be a way around the approvals.

From a computer that already has SSH access, the page needs no open port: run `ssh -N -L 8377:127.0.0.1:8377 name` and open `http://localhost:8377`. `~/.clanker/bin/clankerd hub web on` switches the page on in a terminal over there and prints a code; `hub web` prints another one, `hub web off` ends it.

| Reach | For |
|---|---|
| Your own devices in your Tailscale network | the normal choice: encrypted, nothing open to the internet |
| Everyone in that computer's networks | a home network you trust; traffic isn't encrypted |
| That computer only | `tailscale serve` or your own proxy with a certificate |

If you open the page under a name of your own, such as `https://hub.example.com`, enter it as the address for your devices. The page refuses other internet names, because a foreign web page could otherwise point its name at your hub. IP addresses, names without a dot, `.ts.net` and usual home network names always work.

A phone can read, send, approve, answer questions and start chats. It can't give full access; a chat that got it in the editor keeps it, and the page shows that.

A hub in a container with its own network needs the page's port (8377) published by the container. Choose "Everyone in that computer's networks" as its reach, which here means the container's own network, and enter the server's address for your devices. Publish the port on the server's Tailscale address only, for example `-p 100.64.0.7:8377:8377`, and the page stays inside your Tailscale network. On Unraid, `http://100.64.0.7:8377/` as the template's **WebUI** puts the page into the container's menu.

## Inviting somebody

Invite a person to single chats from the chat's menu. They see the conversation, but not the commands, the files or the project's name. **What an agent quotes in its answer, they can read.** What they write is a **suggestion**: you read it, change it if you like, and send it as your own message. Nothing they do starts an agent. Guests don't see each other's suggestions, and a suggestion you accept always asks before it does something, also in a chat with full access and after you changed it. In a provider's cloud there is nothing to ask: it works in the provider's own machine, on its own branch. If such a message comes home to this computer with the chat, it waits until you start it.

## Slack and Teams

**Slack and Teams** in the same card walks you through it.

- **News** (a chat is done or waits for you) needs an address the channel gives you: a Slack webhook or a Teams workflow.
- **Tasks**: a mention of @Clanker becomes a draft that waits for you. Slack uses an app of your own that Clanker creates from a template, and needs no address on the internet. Teams calls your hub, so it needs an `https` address. Only paths that begin with `/in/` have to be reachable from outside; every call is signed by Teams. A task gets its copy of the project when you accept it.

## The cloud

Choose **Cloud** in the menu left of the composer, write, and close the lid. The model you choose for a message decides who gets it: a Claude model goes to Anthropic, Codex to OpenAI, Gemini to Google's Antigravity, Copilot to GitHub. Change the model and the next message goes to that provider, with what was said so far. Each answer appears in the chat, also when several providers work at the same time.

Clanker calls the provider's own command with your default sign-in for that tool, not with another account you may have added in Clanker. All of them work on a copy of your project from GitHub.

| Model | Starts from | How the answer arrives | Your part |
|---|---|---|---|
| Codex | the default branch on GitHub | live, or fetched when your computer is back | **Get changes** fetches changed files with one short turn |
| Claude | your pushed branch | on a branch that Clanker names | A terminal opens once per chat; Claude may ask there whether it can use the folder |
| Gemini | the Antigravity project | on a branch that Clanker names | A terminal opens for every message. The first time you enter the name of the remote project in Antigravity that has this repository |
| Copilot | your pushed branch | as a pull request | One task per chat |

What to know before you close the lid:

- A message has left when its reply says so. Messages behind a running Codex reply wait for it, and go out when this computer is awake.
- The answer is written into the chat when this computer is awake again.
- Uncommitted work isn't in a cloud, and Clanker says so.
- A message for Gemini needs an editor that opens the terminal. Until then, further messages wait.
- When a Codex answer got lost with the connection, asking for it again can cost one more turn of your plan.
- The next provider starts from the branch the last one pushed. Changes by Codex stay in its cloud and in your folder, so the others don't see them.

**Public repositories:** Claude, Gemini and Copilot answer with commits or a pull request, which everybody can read there. Clanker asks once per repository before the first message. Codex answers only in the chat.

Codex and Claude have been tried with the real services. Gemini and Copilot have been tested only with stand-ins, so treat them as experimental.

## Looking after a hub

- **Is it well?** `~/.clanker/bin/clankerd hub health` says what is wrong and shows running chats and disk space.
- **Copy:** `clankerd hub backup /path/to/empty/folder` works while the hub runs. `clankerd hub restore /path` sets up an empty hub from it. Both check that nothing is missing and name every chat with a `problem`. The copy holds your projects and conversations, also new secret files of the agents such as `.env`, so keep it in a safe place. Files that Git ignores, sign-ins, connected phones and the keys of Slack and Teams aren't in it.
- **Updates:** a hub that is working takes the new version as soon as nothing runs. The connection is gone for a moment.
- **A full disk:** below 500 MB of free space nothing new starts, and you're told.
- **Record:** `~/.clanker/hub/record/` notes when agents started and ended, and which device answered or was added. It holds no messages.

To set limits, create `~/.clanker/hub/rules.json`, or name another file in the variable `CLANKER_HUB_RULES`. Every entry is optional. A file named in the variable has to be there:

| Entry | Meaning | Without it |
|---|---|---|
| `maxRunning` | agents at the same time; further messages wait their turn | 16 |
| `maxDiskMb` | most space for chats and projects | no limit |
| `minFreeMb` | space that always stays free | 500 |
| `agents` | the tools that may be used, such as `["claude", "codex"]` | all |
| `maxPermission` | the most an agent may do, such as `"ask"` | what the chat says |
| `onlyHubFolders` | agents work only in the hub's own copies | off |
| `promptCheck` | a command that gets every message and can refuse it | none |
| `keepDeletedDays`, `keepRecordDays` | how long results of deleted chats and the record stay | 30, 365 |

A file with a mistake in it stops new work until it is corrected. An agent runs as the same user as the hub, so these are limits for people, not a wall against an agent.

## Rules that protect your accounts

- Clanker runs the providers' unmodified tools and never copies a sign-in to another computer.
- Every computer signs in once by itself.
- Nobody works through your subscription. Messages from guests, Slack and Teams wait for you, and there is no "always approve".
- Clanker never moves to a second account of the same provider when a limit is reached. The queue pauses.

These follow the published terms as read in December 2026 and are not legal advice. No provider has confirmed the suggestion pattern in writing, so keep it to occasional input on your own work.

## When something doesn't work

| You see | Do this |
|---|---|
| "Clanker on that computer is too old to keep your chats" | Press **Update** next to it |
| The computer can't be reached | Run `ssh name` in a terminal. On Windows the "OpenSSH Server" service must run and start by itself |
| A tool "is not signed in" on Windows or a Mac although it is | Its sign-in belongs to the desktop session. Log in at that computer once, then connect again |
| "This name is not set as the address of this page" | Enter that name as the address for your devices |
| "Files in this folder keep changing" | Something writes to the project, such as a watcher. Stop it and apply again |
