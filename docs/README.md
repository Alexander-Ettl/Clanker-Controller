# Documentation Index

Start at the [root README](../README.md). For remaining work, use [TODO.md](../TODO.md), the single backlog. For what the product does, read the [feature list](features.md); for what is planned, the [roadmap](roadmap.md). For workflow-by-workflow behavior, use the [field-guide wiki](wiki/README.md) (also rendered in Clanker Atlas).

## Working on the project

| Read | When |
|---|---|
| [Agent instructions](../AGENTS.md) | Before edits or commands |
| [Development guide](development.md) | Repository map, install, checks, usage windows and CLI maintenance |
| [Legal launch review](legal-launch-review.md) | Provider terms, data flows and German/EU release decisions |
| [V1 launch readiness](v1-launch-readiness.md) | Go/No-Go checklist for `BRAND-01`, `LEGAL-01`, and `STORE-01` |
| [Publishing](publishing.md) | Marketplace and Open VSX packages, publisher setup and release steps |
| [Chat extension](../extensions/chat/README.md) | Layout, install, checks and packaging; [design notes](design-notes/chat-extension.md) for architecture decisions, voice input and typing assistance |
| [Projects and storage](../extensions/chat/PROJECTS.md) | Project selection, chat ownership and repository boundaries |
| [Another computer, clouds and phone](remote-and-cloud.md) | Running chats on a hub, in a provider’s cloud, from a phone, with guests, Slack and Teams |
| [Chat storage and recovery](chat-recovery.md) | Backup location, automatic restore, and protection against Full Access tools |
| [Rust core](../core/README.md) | `clanker-core`, `clanker-stream`, `clanker-protocol`, `clankerd` daemon |
| [V1 GPUI & 3D architecture](architecture-v1-gpui.md) | Decided standalone GPUI desktop + `clankerd` + hybrid 3D `PreviewSurface` + sharing roadmap |
| [Desktop installers](desktop-installers.md) | Standalone GPUI desktop packaging, installers and code signing (`HOST-01` M5) |
| [Voice router](../packages/voice-router/README.md) | CLI/daemon setup, capture, routing and batch commands |
| [UI tester](ui-tester.md) | Browser fixtures, reports and visual verification |

## Current guides and contracts

| Area | Documents |
|---|---|
| Product capabilities | [Feature list](features.md), [Roadmap](roadmap.md), [Capabilities inventory (code map)](capabilities.md) |
| UI and composer | [Dynamic Island composer rules](dynamic-island-composer-spec.md), [Stage canvas, multiplexing & portrait continuity](stage-and-multiplexing.md), [Intelligent UI blocks (`GENUI-01`)](intelligent-ui.md) |
| Provider integration | [Adding a provider](adding-a-provider.md), [provider outputs wiki & priority layers](provider-outputs-wiki.md), [routing configuration](routing-config.md), [Visor bridge](ai-bridge-interface.md), [cross-vendor agents](agent-bridge.md) |
| Settings | [Settings file: export, edit, import, agent edits](settings-file.md) |
| Supported systems | [What is tested on which system and editor](support-matrix.md) |
| Optional modules | [What they are, rules for a company, how to add one](../modules/README.md) |
| Strength studies (FEA) | [What is verified, how exactly, and what is not](verification/README.md) |
| Loops | [Loop guide](loops.md) |
| Remote access & compliance | [Telegram setup](telegram-setup.md), [EU compliance notes](compliance-eu.md), [Enterprise & sovereign hosting vision](enterprise-vision.md) |
| Visual reference | [Auto model selection flowchart](model-selector-flow.html) (served in Atlas) |
