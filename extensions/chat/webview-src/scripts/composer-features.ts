(function (root: any) {
  'use strict';

  const features: ReadonlyArray<readonly [string, string, string]> = [
  ['model', 'Model & routing', 'Choose a provider, model or automatic route.'],
  ['perm', 'Permissions', 'Choose the access mode for the selected provider.'],
  ['plan', 'Plan mode', 'Toggle read-only planning with Alt+Shift+P or /plan before edits start.'],
  ['agents', 'Agents', 'Inspect active agents and their progress.'],
  ['schedule', 'Schedule send', 'Set a time or wait for a usage reset.'],
  ['polish', 'Format with LLM', 'Restructure a draft before sending.'],
  ['mic', 'Dictate', 'Record, transcribe, correct or cancel voice input.'],
  ['files', 'Attach files', 'Pick files or drop and paste them into the composer.'],
  ['addMcp', 'Add MCP server', 'Configure a local command or remote endpoint.'],
  ['extensions', 'Plugins & MCPs', 'Inspect configuration and Claude runtime status.'],
  ['worktree', 'Git worktree', 'Create, inspect, diff, open or remove this chat’s worktree.'],
  ['manageSkills', 'Manage skills & icons', 'Choose favorites, icons and composer labels.'],
  ['plus', 'Pin & arrange controls', 'Pin from the + menu. Drag or use Alt + arrows to arrange either end.'],
  ['draft', 'Compose & restore drafts', 'Edit a multiline prompt and resume it when returning to the chat.'],
  ['mention', 'Mention files', 'Insert workspace references using @.'],
  ['slash', 'Slash commands', 'Browse commands advertised by Clanker and the active CLI.'],
  ['skills', 'Attach skills', 'Select installed skills for the next turn.'],
  ['preview', 'Preview & mark up attachments', 'Inspect images, documents and CAD. Attach a marked view or selection.'],
  ['quote', 'Quote a selection', 'Bring a reply, editor selection or audio range into the draft.'],
  ['send', 'Send or queue', 'Submit the draft or queue it behind the running turn.'],
  ['steer', 'Steer now', 'Interrupt the running turn and send the current draft immediately.'],
  ['stop', 'Stop generation', 'Interrupt the current turn.'],
  ['queue', 'Manage queued turns', 'Edit, reorder, pause, resume, steer or schedule pending prompts.'],
  ['verify', 'Auto-Verify', 'Choose a verification command with /verify.'],
  ['architect', 'Architect', 'Plan with one model and build with another using /architect.'],
  ['review', 'Local diff review', 'Review staged, working-tree, or branch diffs with /review for P0–P2 findings.'],
  ['hooks', 'Lifecycle hooks', 'Configure PrePrompt and PostTurn hooks and guards with /hooks.'],
  ['memory', 'Project rules & memory', 'Inspect and sync AGENTS.md, CLAUDE.md, GEMINI.md and Copilot rules with /memory.'],
  ['init', 'Init project rules', 'Scaffold AGENTS.md and project rule files with /init.'],
  ['agent', 'Custom agents', 'Select, create or edit .agent.md personas with /agent.'],
  ['tasks', 'Background tasks', 'Inspect and open offloaded shell terminals with /tasks (Ctrl+B).'],
  ['trust', 'Repo trust guard', 'Inspect, trust or revoke repo-local MCP and hook configs with /trust.'],
  ['loop', 'Repeat a prompt', 'Start or stop a recurring prompt with /loop.'],
  ['undo', 'Undo & per-hunk diff', 'Review turn diffs, keep or revert individual hunks, or rewind code + chat (Esc+Esc).'],
  ['remote-control', 'Claude Remote Control', 'Continue a Claude conversation from a paired device.'],
  ];
  if (typeof module === 'object' && module.exports) module.exports = features;
  else root.COMPOSER_FEATURES = features;
})(typeof window !== 'undefined' ? window : globalThis);
