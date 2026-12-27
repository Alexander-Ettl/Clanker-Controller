# Agent guidance, context and bundled skills

Clanker Controller hands instructions to every AI turn across three layers: agent guidance notes, local MCP tool schemas, and linked skill files. Open [Context](/atlas/#context) in Atlas to inspect the live character and token totals computed directly from this checkout, read every guidance note and skill verbatim, and simulate multi-turn savings.

## Baseline token budget

Numbers below are measured from the current source tree using the same ~4 chars/token approximation as `prompt-injections.ts` (`Pure agent defaults` off, all default guidance notes and local MCP tools active, 2 optional modules available). As a compact-skill reference point, Google’s Deep Research skill is 21 lines total (~10 agent-facing instruction lines).

| Layer | Cadence | Items | Characters | Est. tokens | Share of resumed turn |
| --- | --- | --- | ---: | ---: | ---: |
| Local `clanker` MCP tool schemas | Every turn | 10 tools | 10,516 | ~2,633 | 73% |
| Linked `SKILL.md` frontmatter index | Every turn | 7 skills | 2,082 | ~523 | 14% |
| Always-on agent guidance notes | Every turn | 4 notes | 1,877 | ~471 | 13% |
| **Resumed turn total (always-on)** | **Every turn** | **21 items** | **14,475** | **~3,627** | **100%** |
| Turn-1 extra guidance (`capabilitiesHint` + `visualShapesHint`) | Turn 1 (+ every 8th turn for shapes) | 2 notes | 2,670 | ~668 | — |
| **Turn 1 total** | **First turn** | **23 items** | **17,145** | **~4,295** | — |
| **20-turn session cumulative overhead** | **Turn 1 + 19 resumed + 2 periodic** | — | **~295,000** | **~73,908** | — |
| On-demand skill bodies + companions | Only when opened | 12 files (816 lines) | 54,133 | ~13,534 | On demand |

Turning on **Settings → Models → Pure agent defaults** (`aiChatPanel.pureAgentDefaults`) zeroes out Clanker’s agent guidance and disconnects the local MCP server (only user-installed skills remain). [Agent guidance builder](../../../extensions/chat/lib/prompt-injections.ts#L180-L280) · [Live Atlas inventory generator](../../../scripts/atlas-agent-context.mts#L1-L110)

## Agent guidance notes

| Guidance note | Cadence | Lines | Chars | ~Tokens | Source |
| --- | --- | ---: | ---: | ---: | --- |
| `previewHint` (`Clanker 2D/3D preview: …`) | Every turn | 1 | 610 | 153 | [extension.ts](../../../extensions/chat/extension.ts#L18744-L18748) |
| `settingsHint` (`Clanker settings: …`) | Every turn | 1 | 521 | 131 | [extension.ts](../../../extensions/chat/extension.ts#L18743-L18743) |
| `visualReplyCue` (`Visual reply cue: …`) | Every turn | 1 | 488 | 122 | [scaffolding-rules.json](../../../extensions/chat/lib/scaffolding-rules.json#L22-L38) |
| `systemPrompt` (`DEFAULT_SYSTEM_PROMPT`) | Every turn | 1 | 258 | 65 | [model-prompts.ts](../../../extensions/chat/webview-src/scripts/model-prompts.ts#L10-L12) |
| `visualShapesHint` (11 inline JSON block formats) | Turn 1 + every 8th turn | 12 | 1,400 | 350 | [capabilities-hint.ts](../../../extensions/chat/lib/capabilities-hint.ts#L33-L56) |
| `capabilitiesHint` (host capability index) | Turn 1 only | 1 | 1,255 | 314 | [capabilities-hint.ts](../../../extensions/chat/lib/capabilities-hint.ts#L19-L31) |
| `reactionsContext` (emoji reaction guidance) | Conditional (when user reacted) | 1 | 226 | 57 | [prompt-injections.ts](../../../extensions/chat/lib/prompt-injections.ts#L18-L20) |

Targeted UI hints (`extensions/chat/lib/ui-intent.ts`) replace `visualReplyCue` (~60–86 tokens) only when a prompt matches a chart, plot, calculator, metric, comparison, flowchart or map intent.

## Local MCP tool schemas

Every active chat attaches the local `clanker` stdio MCP server (`reaction-mcp.ts` + `clanker-ops.ts`), sending up to 10 tool schemas on every API call (~2,633 tokens/turn — nearly three-quarters of the recurring harness budget).

| Tool | Desc chars | Schema chars | ~Tokens/turn | Gating & compaction opportunity |
| --- | ---: | ---: | ---: | --- |
| `clanker_routine_start` | 255 | 1,824 | 456 | Condense nested lane descriptions; omit outside git repos |
| `clanker_inspect` | 532 | 1,817 | 455 | Replace 532-char prose with concise enum list |
| `clanker_present` | 614 | 1,238 | 310 | Drop inline per-kind field list (validator returns exact hints on error) |
| `clanker_message` | 276 | 1,138 | 285 | Omit when no People contacts or paired Dots exist (0 tok in solo chats) |
| `clanker_open` | 264 | 957 | 240 | Trim description to ~90 chars |
| `clanker_module_install` | 330 | 881 | 221 | Omit when all modules are installed or policy-blocked |
| `clanker_vscode_command` | 223 | 855 | 214 | Omit when `allowedVscodeCommands` is empty (0 tok by default) |
| `clanker_routine_control` | 156 | 808 | 202 | Omit when no routine run is active |
| `react` | 400 | 761 | 191 | Shorten emoji examples to one sentence |
| `clanker_worktree_create` | 130 | 651 | 163 | Omit outside git repositories |

[MCP tool definitions](../../../extensions/chat/lib/clanker-ops.ts#L77-L234) · [Present and react MCP schemas](../../../extensions/chat/lib/reaction-mcp.ts#L50-L87)

## Bundled and optional module skills

Clanker links its 5 bundled skills (plus up to 2 optional module skills when enabled) into `~/.agents/skills` and each agent CLI’s `skills/` directory. Every turn pays the frontmatter index cost (~523 tokens across all 7 `SKILL.md` files); the file bodies (~13,534 tokens across 12 files) load only when an agent reads them.

| File | Kind | Total lines (body) | Index ~tok | Full ~tok | Source |
| --- | --- | ---: | ---: | ---: | --- |
| `clanker-ui-blocks/SKILL.md` | Bundled | 402 (398) | 129 | 4,588 | [SKILL.md](../../../extensions/chat/skills/clanker-ui-blocks/SKILL.md#L1-L60) |
| `clanker-simulation/fea-studies.md` | Module companion | 94 (94) | — | 1,924 | [fea-studies.md](../../../modules/simulation/skills/clanker-simulation/fea-studies.md#L1-L60) |
| `clanker-drawings/SKILL.md` | Optional module | 58 (54) | 75 | 1,086 | [SKILL.md](../../../modules/drawings/skills/clanker-drawings/SKILL.md#L1-L58) |
| `clanker-controller/SKILL.md` | Bundled | 32 (28) | 88 | 1,068 | [SKILL.md](../../../extensions/chat/skills/clanker-controller/SKILL.md#L1-L31) |
| `clanker-simulation/SKILL.md` | Optional module | 41 (37) | 85 | 1,014 | [SKILL.md](../../../modules/simulation/skills/clanker-simulation/SKILL.md#L1-L41) |
| `clanker-orchestrate/SKILL.md` | Bundled | 46 (41) | 49 | 810 | [SKILL.md](../../../extensions/chat/skills/clanker-orchestrate/SKILL.md#L1-L46) |
| `council/SKILL.md` | Bundled | 24 (17) | 41 | 699 | [SKILL.md](../../../extensions/chat/skills/council/SKILL.md#L1-L23) |
| `clanker-controller/gcode.md` | Companion | 36 (36) | — | 610 | [gcode.md](../../../extensions/chat/skills/clanker-controller/gcode.md#L1-L36) |
| `clanker-controller/motion.md` | Companion | 33 (33) | — | 591 | [motion.md](../../../extensions/chat/skills/clanker-controller/motion.md#L1-L33) |
| `clanker-controller/design-controls.md` | Companion | 24 (24) | — | 474 | [design-controls.md](../../../extensions/chat/skills/clanker-controller/design-controls.md#L1-L24) |
| `clanker-load-agent/SKILL.md` | Bundled | 14 (9) | 56 | 413 | [SKILL.md](../../../extensions/chat/skills/clanker-load-agent/SKILL.md#L1-L13) |
| `clanker-controller/modules.md` | Companion | 12 (12) | — | 257 | [modules.md](../../../extensions/chat/skills/clanker-controller/modules.md#L1-L12) |

[Skill auto-linker](../../../extensions/chat/lib/skills-link.ts#L1-L78)

## Compaction roadmap

Compacting these five areas brings recurring per-turn harness overhead from **~3,627 tokens/turn** down to **~1,048 tokens/turn** (a **~71% reduction**, saving **~52,800 tokens over a 20-turn session**) without removing any capability:

1. **Conditionally attach & tighten MCP tool schemas** (~2,633 → ~805 tok/turn; **~36,560 tok saved / 20 turns**): Omit tools that have no valid target in the current workspace/session (`clanker_vscode_command`, `clanker_message`, `clanker_routine_control`, `clanker_module_install`) and trim verbose descriptions on `clanker_inspect`, `clanker_present`, and `clanker_routine_start`.
2. **Stop repeating `previewHint` and `settingsHint` every turn** (~284 → 0 tok/turn; **~5,680 tok saved / 20 turns**): Both currently repeat in the system prompt on every single turn even in pure code or writing chats. Keep a 1-line turn-1 pointer in `capabilitiesHint` and full CLI flags in `clanker-controller/SKILL.md` + `--help`.
3. **Use the 24-token visual pointer & drop 11-shape re-injections** (~122 tok/turn + 350 tok every 8th turn → ~30 tok/turn; **~2,890 tok saved / 20 turns**): `scaffolding-rules.json` already ships `pointerText`, and `clanker_present` returns the exact schema on mismatch, removing 3× duplication of the JSON shapes.
4. **Trim `SKILL.md` frontmatter descriptions to ~90–110 chars** (~523 → ~178 tok/turn; **~6,900 tok saved / 20 turns**): Shorten `clanker-ui-blocks` (485 chars), `clanker-controller` (317 chars), `clanker-simulation` (309 chars), and `clanker-drawings` (269 chars) so the always-on skill index stays lean.
5. **Split `clanker-ui-blocks/SKILL.md` (402 lines → ~25-line index + `schemas.md`)** (~4,588 → ~980 tok on load): Keeps the trigger table lightweight like Google’s 21-line Deep Research skill while loading per-type JSON examples only when needed.
