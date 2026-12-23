# Clanker Intelligent UI (`GENUI-01`)

Architecture brief for optional, inline, interactive visual blocks inside Clanker Controller chats — inspired by ChatGPT's Intelligent UI and evaluated by a 3-vendor council (Claude Opus High, GPT 6.2 Sol High, Gemini 4 Neon High).

## Core Principle

**Visual clarity without external CDNs, React bloat, MCP fragility, or CSP weakening.**

Any model (Claude Code, Codex, Gemini, GitHub Copilot, or local models) emits a single fenced JSON block:

````markdown
```clanker-ui
{ "type": "chart", ... }
```
````

Clanker Controller validates the payload strictly, renders native Vanilla JS/SVG inside the chat transcript with zero `eval` / `new Function` / `innerHTML` untrusted injection, and degrades gracefully to a normal code block if malformed or incomplete.

### Inspect and export in the chat webview

Right-click a finished visual or focus it and press **Shift+F10**. **Inspect JSON** shows the original block and lets you copy its source. For a group, inspection covers the full group so shared parameters stay intact.

**Download SVG** opens the editor’s Save dialog for a chart, plot, flowchart or timeline. In a group, right-click the specific chart you want. The file captures the current theme and plotted values, including slider changes. Labels, legends and bars remain vectors. Sliders and action buttons stay in the chat.

## Phase 1 (Shipped) — Strict-CSP Renderer + Universal Skill

- **Renderer:** `extensions/chat/media/clanker-ui-blocks.js` + `extensions/chat/media/clanker-ui-blocks.css` (loaded directly inside the webview with strict CSP, dark/light theme tokens, compact Clanker styling, and zero third-party runtime dependencies).
- **Universal Skill:** `extensions/chat/skills/clanker-ui-blocks/SKILL.md` (automatically discovered across Claude, Codex, Gemini, and Copilot via `skills-catalog.js`).
- **Six composable visual types:**
  1. **`chart`** — Bar, horizontal bar, line, area, and donut SVG charts with interactive hover tooltips, value formatting, and multi-series legends.
  2. **`plot`** — Interactive 2D math function plotter (`y = f(x)`) powered by a bounded, **CSP-safe recursive-descent math expression evaluator** (no `eval` or `Function`), supporting multiple curves, live crosshair readout, and interactive parameter sliders (`params`).
  3. **`calc`** — Interactive formula/calculator card with sliders & numeric inputs and instant client-side recomputation (`outputs`).
  4. **`metric`** — Compact KPI stat grid with formatted values, semantic deltas (`up`/`down`/`flat`), and optional inline SVG sparklines.
  5. **`compare`** — Structured side-by-side comparison matrix with column highlight/badge support and clean narrow-rail scrolling.
  6. **`map`** — **Offline-first SVG coordinate/route map** (zero external map tiles, zero tracking, DSGVO-safe) with auto-fitted coordinate graticule, named pins, optional route polyline + haversine distance calculation, and **keyless 1-click handoff links** to Google Maps, Apple Maps, and OpenStreetMap (zero API key, zero MCP server).

## Security & Reliability Guardrails

- **Zero dynamic code execution:** Math expressions (`plot`, `calc`) run in a strict recursive-descent AST evaluator supporting only numeric literals, declared variables/parameters, standard arithmetic (`+ - * / ^ %`), and whitelisted `Math` functions (`sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `sqrt`, `abs`, `log`, `ln`, `exp`, `floor`, `ceil`, `round`, `min`, `max`, `pow`, `sign`), with hard token/depth/length limits.
- **Zero XSS:** Every user/model string is rendered via `textContent` / SVG `createElementNS`.
- **Progressive streaming & forgiving recovery:** Unclosed ```` ```clanker-ui ```` fences heal partial JSON prefixes (`healPartialJson`) and progressively render a read-only `Live` card as items arrive (or a typed `Rendering <type>…` pill before the first valid item). On fence close or turn completion, controls activate; broken individual items/curves/pins are skipped with a compact `N skipped` badge instead of failing the entire card, while structurally invalid or cut-off blocks degrade cleanly to a standard code block.
- **UTF-8 byte cap & shared conformance fixtures:** Payloads are capped at 64 KiB UTF-8 bytes and validated against language-agnostic JSON fixtures under `extensions/chat/test/fixtures/clanker-ui/` (`valid`, `streaming`, `recovery`, `security`) ready for future Rust/GPUI parity.
- **Keyless external map handoff:** Map links are constructed strictly from finite clamped latitude/longitude numbers (`[-90, 90]`, `[-180, 180]`) and opened via Clanker's existing `openUrl` handler (honoring `aiChatPanel.confirmExternalLinks`).

## Phase 2 (Shipped) — Composable Groups, Shared Numeric State, Prefill Actions & Compare Sorting

- **`group` container (`"layout": "stack" | "grid" | "tabs"`):** Composes up to 6 child `clanker-ui` blocks inside one unified card with accessible `role="tablist"` keyboard navigation (`ArrowLeft`/`ArrowRight`/`Home`/`End`), flat max depth 1 (nested groups safely rejected/skipped), and rolled-up per-child error recovery.
- **Group-scoped reactive numeric state (`"state": { ... }`):** Changing any slider/number input in a `calc` or `plot` synchronously updates sibling `plot` curves, `calc` outputs, and live `metric` KPIs (`"expr"`) in real time with zero `eval`.
- **Composer-prefill actions (`"actions"`):** Up to 4 action buttons per block or group that interpolate `{{var}}` from live numeric state and prefill `#promptInput` without auto-sending (disabled while streaming).
- **Interactive `compare` sorting:** Clickable column headers with `aria-sort` and unit-/currency-/boolean-aware comparison cycling `asc → desc → original`.

## Phase 3 (Shipped) — Native Rust Engine & GPUI Renderer (`apps/desktop/`)

- **Pure-Rust parser & evaluator (`apps/desktop/src/clanker_ui.rs`):** Zero extra dependencies; mirrors the strict 64 KiB UTF-8 byte cap, JSON depth cap (32), partial streaming JSON healer, recursive-descent math AST evaluator, per-item recovery, and all 7 block types (`chart`, `plot`, `calc`, `metric`, `compare`, `map`, `group`).
- **Shared cross-language conformance:** Rust tests execute directly against `extensions/chat/test/fixtures/clanker-ui/{valid,streaming,recovery,security,phase2}.json` alongside Node tests for byte-for-byte parity.
- **Native GPUI rendering (`apps/desktop/src/ui.rs`):** Renders assistant `clanker-ui` blocks natively inside GPUI transcripts (Ink & Paper palette, live streaming badges, sparklines, comparison matrices, map coordinate summaries, and composer-prefill action buttons) with zero webview/React overhead.

## How agents learn about it

A block only appears when the agent decides to write one, so four things tell it the feature exists:

1. **Skill links.** At every start the extension links the bundled skills (`clanker-ui-blocks`, `clanker-orchestrate`, …) into `~/.agents/skills` and the skills folder of each installed agent (Claude Code, Codex, Antigravity, Copilot, Grok) with `extensions/chat/lib/skills-link.js`. An existing skill is never replaced; a link left dangling by an older install is repaired. Turn off with `aiChatPanel.linkBundledSkills`. `node scripts/link-bundled-skills.mjs` does the same by hand.
2. **Session hint.** The first prompt of every new agent session carries a capability index of about 100 words (`extensions/chat/lib/capabilities-hint.js`): visual `clanker-ui` blocks, preview renders, Secure Text Transfer, `clanker-ctl`, `clanker-agent`, and the path of the `clanker-controller` skill. A resumed session already knows. Turn off with `aiChatPanel.capabilitiesHint`.
3. **Prompt matcher.** `extensions/chat/lib/ui-intent.js` still prefixes `use skill clanker-ui-blocks` when the prompt clearly asks for a visual. Besides chart, plot, map, KPI and calculator wording it now matches a two-way comparison that names what to compare (`Compare A and B on price and speed`, `Vergleiche A und B nach Preis`, `A vs B: features`) and a what-if with numbers (`How much would this cost per month at 10M tokens a day?`, `Wie viel kostet das pro Monat bei 10M Tokens am Tag?`). Code, git and file-path prompts stay excluded.
4. **Per-turn cue.** The matcher rarely fires, because what is worth drawing shows in the reply and not in the prompt. In 2,599 local turns up to 2026-12-21 it matched 20 prompts, while about 650 replies held a table, a step chain or a list of figures; agents wrote 9 blocks themselves. So every ordinary turn without a matcher hint now carries the `ui-block-inline-schema` rule from `extensions/chat/lib/scaffolding-rules.json` (about 107 tokens). The first turn of a session and every eighth turn add the block formats (`visualShapesHint` in `extensions/chat/lib/capabilities-hint.ts`). 15% of turns go without as a control, and `scaffolding-telemetry.jsonl` in the user storage records whether the agent used a block. It is off when `aiChatPanel.capabilitiesHint` is off or `clanker-ui-blocks` is excluded from auto-matching.

## Future (V1+)

- **Optional local UI-intent decision pass:** Reuse `extensions/chat/lib/local-decision.js` to optionally suggest visual blocks when a prompt asks for data comparison, math plots, or calculations.
