# Agent activity in the transcript

All five transcript levels show the same available agent facts: name, task, model, state, progress, branch and evidence. Levels **1–2** use aligned columns without connector lines. Levels **3–5** add fork and rejoin lines only for actual groups of agents or parallel worktree lanes. Ordinary turns and serial steps have no connecting rail. Selecting a row opens the relevant agent, changes or review. A status is not a button.

Optional routine and worktree actions belong in the row’s context menu (right-click, Context Menu key or Shift+F10). The selected task’s current state determines which actions exist. Enter opens the primary item, never applies or merges. Required trust, conflict and verification decisions stay visible and explicit, regardless of permission mode. A state update does not trigger an action.

The Dot handoff reads as a change note: state, title, source or branch, outcome, checks, attachments and blockers. The title opens the PR or diff when available. Queued and running notes with no openable artifact do not pretend to be links.

Tests exercise the extension webview with synthetic events. They do not start providers or operate on a real worktree.
