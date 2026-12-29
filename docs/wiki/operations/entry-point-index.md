# Commands, settings and workflow ownership

Use this index to find the workflow behind an extension command or setting. The manifest defines the contributed names and defaults. The host handlers connect the editor menus, webview and background services to those workflows.

## Contributed commands

| Owning workflow | Editor command IDs |
| --- | --- |
| [Composer and editor input](../chat/composer-and-editor-input.md) | `aiChatPanel.open`, `aiChatPanel.newChatWindow`, `aiChatPanel.addToChat`, `aiChatPanel.addSelectionToChat`, `aiChatPanel.fixDiagnostic`, `aiChatPanel.sendTerminalToChat`, `aiChatPanel.reviewGitDiff`, `aiChatPanel.commentDiffLines`, `aiChatPanel.sendFeedback`, `aiChatPanel.focusActiveActivity`, `aiChatPanel.jumpToWaitingAgent` |
| [Projects and worktrees](../chat/projects-and-worktrees.md) | `aiChatPanel.chooseProject`, `aiChatPanel.manageProjects`, `aiChatPanel.syncWorkspaceProjects`, `aiChatPanel.findProjectFile`, `aiChatPanel.openProjectWindow`, `aiChatPanel.addProjectToWindow`, `aiChatPanel.revealProjectFile`, `aiChatPanel.refreshProjectFiles`, `aiChatPanel.shareChat`, `aiChatPanel.importChatShare`, `aiChatPanel.openChatFromComputer` |
| [History and compaction](../chat/history-and-recovery.md) | `aiChatPanel.compactContext` |
| [Atlas Compare pairing](../integrations/remote-and-editor-bridges.md#live-atlas-pairing) | `aiChatPanel.connectCompare` |
| [CLI connections](../providers/connections-and-usage.md) | `aiChatPanel.switchGeminiAccount`, `aiChatPanel.switchProviderAccount` |
| [Native provider sessions](../providers/turns-and-handoffs.md) | `aiChatPanel.focusClaude`, `aiChatPanel.focusCodex`, `aiChatPanel.focusGemini`, `aiChatPanel.focusOpus` |
| [Scheduled prompts](../scheduling/queued-and-repeating-prompts.md) | `aiChatPanel.headlessRunner` |
| [Dictation](../voice/dictation-and-recovery.md) | `aiChatPanel.toggleMic`, `aiChatPanel.dictateToggle`, `aiChatPanel.recoverVoiceRecording`, `aiChatPanel.openVoiceRecordings`, `aiChatPanel.installVoiceSpeechDetection` |
| [Investigations](investigations.md) | `aiChatPanel.investigationsManage`, `aiChatPanel.investigationsOvernight`, `aiChatPanel.investigationsStop`, `aiChatPanel.investigationsResults` |
| [Logs and diagnostics](../safety/permissions-and-turn-undo.md) | `aiChatPanel.showLogs`, `aiChatPanel.showLogOutput` |
| [Remote and editor bridges](../integrations/remote-and-editor-bridges.md) | `aiChatPanel.configureTelegram`, `aiChatPanel.startTunnel`, `aiChatPanel.stopTunnel`, `aiChatPanel.injectPrompt`, `aiChatPanel.routePrompt`, `aiChatPanel.summarize`, `aiChatPanel.runNextBatchInCleanSession`, `aiChatPanel.runRoutine`, `aiChatPanel.openGithubStage`, `aiChatPanel.claude3dBuilds` |

[Manifest commands](../../../extensions/chat/package.json#L61-L221) · [Menus and keybindings](../../../extensions/chat/package.json#L223-L295)

## Contributed settings

### Chat, rail and history settings

- [Composer and navigation](../chat/composer-and-editor-input.md) owns `aiChatPanel.reducedEffects`, `aiChatPanel.glassRendering`, `aiChatPanel.timeFormat`, `aiChatPanel.detailLevel`, `aiChatPanel.statusWording`, `aiChatPanel.openFailedToolCards`, `aiChatPanel.suggestActiveFile`, `aiChatPanel.linkIcons`, `aiChatPanel.typingAssist`, `aiChatPanel.sidebarControls`, `aiChatPanel.railProjectFolders`, `aiChatPanel.railProjects`, `aiChatPanel.railChats`, `aiChatPanel.cadUpAxis`, `aiChatPanel.cadAutoOrient`, `aiChatPanel.cadProgramOrientations`, `aiChatPanel.cadStyleProjections`, `aiChatPanel.experimentalFreeformUi`, `aiChatPanel.openChatOnStartup`, `aiChatPanel.enableEditorShortcuts`, `aiChatPanel.confirmExternalLinks`, `aiChatPanel.linkBundledSkills` and `aiChatPanel.capabilitiesHint`.
- [History](../chat/history-and-recovery.md) owns `aiChatPanel.chatNames`, `aiChatPanel.chatFolders`, `aiChatPanel.workContextIcons`, `aiChatPanel.promptReactions`, `aiChatPanel.continueAfterCrash`, `aiChatPanel.autoCompactThresholdPercent` and `aiChatPanel.shareEndpoint`.

### Models, permissions and usage settings

- [Provider turns](../providers/turns-and-handoffs.md) owns `aiChatPanel.models`, `aiChatPanel.acpAgents`, `aiChatPanel.systemPromptEnabled`, `aiChatPanel.systemPrompt`, `aiChatPanel.decisionBackend`, `aiChatPanel.localDecisionModel`, `aiChatPanel.localTextModel`, `aiChatPanel.groqTextModel`, `aiChatPanel.autoSkillMatch`, `aiChatPanel.experimentalRustCore` and `aiChatPanel.experimentalClankerd`.
- [Permissions and verification](../safety/permissions-and-turn-undo.md) owns `aiChatPanel.permissionMode`, `aiChatPanel.verifyCommand`, `aiChatPanel.allowedVscodeCommands`, `aiChatPanel.architectModel` and `aiChatPanel.editorModel`.
- [CLI connections and usage](../providers/connections-and-usage.md) owns `aiChatPanel.antigravityRing`, `aiChatPanel.resetNotifications`, `aiChatPanel.livePrices`, `aiChatPanel.showStatusBar` and `aiChatPanel.sessionWarmup`.
- [Scheduled prompts](../scheduling/queued-and-repeating-prompts.md) owns `aiChatPanel.autoContinueOnLimit` and `aiChatPanel.promptTitlePilot`.
- [Host services](host-and-background-services.md) owns `aiChatPanel.oomGuard`, `aiChatPanel.maxRamPercent`, `aiChatPanel.mediaVolume`, `aiChatPanel.syncWorkspaceFolders`, `aiChatPanel.cliTelemetry`, `aiChatPanel.flagUnrenderedEvents`, `aiChatPanel.autoUpdateClis`, `aiChatPanel.autoUpdateApps`, `aiChatPanel.completionSound`, `aiChatPanel.droidSounds` and `aiChatPanel.taskbarIndicator`.

### Voice and investigation settings

- [Dictation](../voice/dictation-and-recovery.md) owns `aiChatPanel.voiceAutoStopSeconds`, `aiChatPanel.voiceHotkey`, `aiChatPanel.voiceHotkeyMode`, `aiChatPanel.voiceSounds`, `aiChatPanel.voicePauseMedia`, `aiChatPanel.voiceMicDevice`, `aiChatPanel.voiceProvider`, `aiChatPanel.voiceGroqModel`, `aiChatPanel.voiceLocalModel`, `aiChatPanel.voiceDictionaryAutoScan`, `aiChatPanel.formattingLog`, `aiChatPanel.formattingPrompt`, `aiChatPanel.customProviderBaseUrl`, `aiChatPanel.customProviderWhisperModel` and `aiChatPanel.customProviderChatModel`.
- [Investigations](investigations.md) owns `aiChatPanel.investigationsMaxParallel`, `aiChatPanel.investigationsMaxAgents`, `aiChatPanel.investigationsModels`, `aiChatPanel.investigationsVisualAgent`, `aiChatPanel.investigationsBackendAgent`, `aiChatPanel.complianceScout` and `aiChatPanel.complianceRedact`.

[Chat, scheduling and maintenance settings](../../../extensions/chat/package.json#L298-L470) · [Loops, voice, typing and model settings](../../../extensions/chat/package.json#L471-L708)

## Runtime entry points

| Surface | Owner |
| --- | --- |
| Chat webview send, stop, queue edits, scheduling, auth, answers, attachments, diff, history, search, fork | [Composer](../chat/composer-and-editor-input.md), [turn queue](../scheduling/queued-and-repeating-prompts.md), [permissions](../safety/permissions-and-turn-undo.md), [history](../chat/history-and-recovery.md). |
| Launcher, Settings and project icons | [Composer and navigation](../chat/composer-and-editor-input.md), [project registry](../chat/projects-and-worktrees.md), [connections](../providers/connections-and-usage.md), [dictation](../voice/dictation-and-recovery.md). |
| Native slash commands, compaction, session sync, model instructions, provider-specific displays | [Provider turns](../providers/turns-and-handoffs.md). |
| Clanker composer commands | [Plan, undo and verification](../safety/permissions-and-turn-undo.md) for `/plan`, `/undo`, `/verify` and `/architect`. [Local review](../safety/permissions-and-turn-undo.md#local-git-review) for `/review`, [hooks and trust](../safety/permissions-and-turn-undo.md#lifecycle-hooks-and-repo-trust) for `/hooks` and `/trust`, [project rules](../integrations/remote-and-editor-bridges.md#editor-context-and-project-rules) for `/memory`, `/init` and `/agent`, [Claude 3D Builds](../integrations/remote-and-editor-bridges.md#claude-3d-builds-and-colab-cad-bridges) for `/3d-build` (and `/claude-3d`), [background shell commands](../chat/composer-and-editor-input.md#background-shell-commands) for `/tasks`, [scheduler](../scheduling/queued-and-repeating-prompts.md#repeat-limits) for `/loop` and [worktrees](../chat/projects-and-worktrees.md#worktree-lifecycle) for `/worktree`. |
| Host commands for callers | [Bridges](../integrations/remote-and-editor-bridges.md#visor-and-the-editor-command-bridge) for `aiChatPanel.bridge.info`, `aiChatPanel.favoriteModels`, `aiChatPanel.routingMode` and `aiChatPanel.listProjects`. |
| Atlas server and dashboard build | [Atlas and the development dashboard](host-and-background-services.md#atlas-and-the-development-dashboard) for `npm run ui:atlas`, `npm run sync:dashboard` and the wiki renderer. |
| Background queue, auth checks, discovery, account/quota updates, warmups, notifications, voice sweep, loop restart | [Scheduler](../scheduling/editor-handoff.md), [host services](host-and-background-services.md), [connections](../providers/connections-and-usage.md), [dictation](../voice/dictation-and-recovery.md), [investigations](investigations.md). |
| Visor capability commands, raw terminal focus and batch reset, Telegram, optional tunnel, detached jobs, standalone voice and usage status bar | [Bridges](../integrations/remote-and-editor-bridges.md), [provider sessions](../providers/turns-and-handoffs.md), [dictation](../voice/dictation-and-recovery.md), [connections](../providers/connections-and-usage.md). |
| Registry and chat store, worktree binding, scheduler state, archives, reports and restart | [Projects](../chat/projects-and-worktrees.md), [chat recovery](../chat/history-and-recovery.md), [scheduler](../scheduling/queued-and-repeating-prompts.md), [dictation](../voice/dictation-and-recovery.md), [investigations](investigations.md). |

[Webview registration](../../../extensions/chat/extension.ts#L6672-L6696) · [Send, stop and answer dispatch](../../../extensions/chat/extension.ts#L2129-L2184) · [Launcher entry points](../../../extensions/chat/extension.ts#L5130-L5153) · [Background settings publication](../../../extensions/chat/extension.ts#L6477-L6490)

The runtime entries cover every registered command, setting and slash command. [Clanker slash command catalog](../../../extensions/chat/lib/slash-commands.ts#L278-L295) · [Host-only registrations](../../../extensions/chat/extension.ts#L6786-L6788) · [Bridge registrations](../../../extensions/chat/extension.ts#L6877-L6903) · [Atlas and dashboard scripts](../../../package.json#L23-L24)
