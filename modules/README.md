# Optional modules

Tools that not everybody needs. They are not part of the installed extension: an agent asks for one when a task needs it, or a person installs it in Settings > Skills > Modules.

| Module | Commands | Needs |
|---|---|---|
| [simulation](simulation/skills/clanker-simulation/SKILL.md) | `clanker-preview fea`, `clanker-preview collisions` | text-to-cad |
| [drawings](drawings/skills/clanker-drawings/SKILL.md) | `clanker-preview drawing` | text-to-cad |
| [colab](colab/skills/clanker-colab/SKILL.md) | `clanker-preview colab` | google-colab-cli |

3D viewing, rendering, films and mesh checks are part of the core and always there.

## What happens when an agent asks

1. Notes for agents list only modules that are on as tools. The others are listed as something to ask for.
2. The agent calls `clanker_module_install` (or `clanker-ctl module install <id> --reason "…"`) and says what it needs the module for.
3. With *Full access* the module installs at once and the chat says so. In every other mode, in plan mode, and when the organisation wants it, the chat shows a card with Install and Not now. The permission comes from the user's settings, never from the request.
4. The archive is downloaded from the GitHub release of this version and must have the SHA-256 that the extension was shipped with. The Rust service (`clanker-core modules`) checks, unpacks and records it. Where there is no Rust binary, `lib/modules.ts` does the same.
5. The waiting agent gets the answer. If it had stopped waiting, the chat continues with a message ahead of the queue.

"Not now" holds for the rest of that request. Modules live in `~/.clanker/modules`. An extension update brings its own module versions; modules that are on are updated after the start.

A module runs as its own process with the user's rights. It is not a sandbox: only modules from this repository are in the catalog.

## Rules for a company

A file that only an administrator can write:

| System | File |
|---|---|
| Linux | `/etc/clanker/policy.json` |
| Windows | `%ProgramData%\Clanker\policy.json` |
| macOS | `/Library/Application Support/Clanker/policy.json` |

```json
{ "modules": { "blocked": ["simulation"], "downloads": false, "alwaysAsk": true } }
```

- `blocked`: module ids, or `"*"` for all. Agents never hear of a blocked module, and one that is installed stops working. Settings shows it as blocked.
- `downloads: false`: nothing is loaded from the internet. People install the release's `clanker-module-<id>-<version>.tgz` with *From file…*.
- `alwaysAsk: true`: no silent installation, also with full access.

Every key is optional. A file with a mistake in it blocks all modules, and Settings says why.

## Adding a module

A folder here with this content is enough; the build, settings, hints and commands follow from the manifest.

| Path | Content |
|---|---|
| `plugin.json` | An [Agent Plugins](https://agent-plugins.org) manifest with a `clanker` block: `id` (the folder name), `title`, `summary`, `useWhen` (one clause agents read), `commands`, `permissions` (what it does, in words for the card), `programs` it needs |
| `src/main.ts` | The program. `clanker-preview <command> …` starts it with these arguments |
| `src/*` | Other files it needs at run time, e.g. Python scripts or fonts. They lie beside `main.js` in the archive |
| `skills/<name>/SKILL.md` | The guide for agents, linked into the skill folders while the module is on |
| `test/*.test.ts` | Run by `npm test` |

- Import only the module's own files and `node:` packages; the build refuses anything else. For a browser, call `clanker-preview print <job.json>` as `drawings` does.
- Write for Node 20, which VS Code 1.90 has.
- Raise `version` with every change of the module.
- `npm run build:host` packs all modules into `extensions/chat/out/modules`, and a linked install uses those. `node --test modules/*/test/*.test.ts` runs their tests.

Code: `scripts/build-modules.mts` (archives and catalog), `extensions/chat/lib/modules.ts` and `core/clanker-core/src/modules.rs` (state, policy, installation), `lib/module-host.ts` (requests and cards), `webview-src/scripts/modules-ui.ts` (what people see).
