# Multi-agent detail levels

The transcript should answer four things before showing machinery: who is working, what they are doing, whether they are finished, and whether they need a decision. A failure is not automatically an approval request. A real verification failure, conflict or trust decision stays reachable even at level 1.

| Surface | 1 · Conversation | 2 · Progress | 3 · Work in context | 4 · Evidence | 5 · Everything |
| --- | --- | --- | --- | --- | --- |
| Subagent | Named agent, task and simple status; one Inspect entry. | Latest coarse activity if running; settled status otherwise. | BookSpline placement and step/time context. | Model label and detailed step evidence. | Full agent trace in Inspector, including the existing detail-5 log. |
| Council | Review team, topic, count and status; one Inspect entry. | Compact reviewer names and statuses. | Forked BookSpline reviewers, without model badges. | Model labels, reviewer outcome and step evidence. | Full reviewer logs in Inspector. |
| Parallel worktrees | One routine summary; genuine trust, conflict or verification decisions stay visible. | Named lanes and statuses, no forks. | Existing fork/merge spine and lane preview. | Model, branch and scope, and lane evidence. | Full diff/chat and workflow actions in Inspector. |
| Routine agent and steps | Named routine and plain status, with one Inspect entry. | Stage and worker progress. | BookSpline sequencing and transitions. | Step evidence and staging branch. | Full routine and lane actions in Inspector. |
| Dot/Astra | Dot task name, status and any blocker or overlap warning in People; review the diff from the result. | A concise update or outcome. | Prompt and explicitly selected attachment context. | Available checks and delivery/worktree metadata. | Overlap paths and existing review controls in People; secondary result actions are disclosed. |

Routine supervision, pause, resume, cancel, steer, pass, diff and retry are not transcript chrome. The **Inspect** button opens the existing Agents sheet. **Advanced actions** is collapsed by default below level 5; open it explicitly when needed. This is a keyboard-accessible escape hatch even at a low detail setting. The existing Agents log still starts at detail level 3 rather than making users change their chat preference just to inspect a worker.

The test fixture uses only invented events: a solo agent, two reviewers, a parallel split, a routine step and a Dot result. It captures dark and light at every level, including the narrow sidebar. No provider, repository, worktree or routine is actually started.
