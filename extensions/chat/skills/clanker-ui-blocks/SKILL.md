---
name: clanker-ui-blocks
description: Render rich interactive flowcharts, charts, math plots, live calculators, KPI metric cards, comparison matrices, timelines, clause diffs, stateful checklists, and offline coordinate/route maps directly inside Clanker Controller replies using strict-CSP fenced `clanker-ui` JSON blocks. Use when a visual, interactive control, data comparison, schedule, redline review, triage checklist, function curve, or location/route preview communicates better than plain prose or Markdown tables.
---

# Clanker UI Blocks

Emit a fenced ```` ```clanker-ui ```` block containing a single valid JSON object (≤ 64 KiB) to render an interactive native widget inside Clanker Controller's chat transcript. Works identically across Claude, Codex, Gemini, and Copilot.

## When to Use (and When Not to)

- **Use** whenever the reply itself contains material from the table below, even if the user never asked for a visual. Check once before writing the final reply.
- **Skip** for plain prose, code snippets, or tiny 2-number answers where a sentence is faster to read.
- Always pair the block with a concise 1–2 sentence takeaway outside the fence; never repeat every table cell or chart number in prose.
- Every block includes a built-in `JSON` toggle and falls back cleanly to a plain code block if malformed.

### What to draw when

| Your reply contains | Block |
|---|---|
| Options with trade-offs, "which one should I take" | `compare` with one `highlight` column; add `actions` so the user picks with one click |
| Before/after numbers: speed, size, cost, error count | `chart` · `dumbbell` |
| Test, build, benchmark or audit totals | `metric` |
| Why something broke: trigger, steps, failure, fix | `flowchart` |
| Who talks to whom across services, daemons, agents or APIs | `sequence` |
| How parts of a system branch and merge | `flowchart` |
| Before/after visual screenshots or renders | `slider` |
| Test results, pass rates, latency matrices or activity over time | `heatmap` |
| Brand names/wordmarks, color palettes, typography specimens, material/finish boards, shortcut walls or visual concepts | `board` |
| Where time, tokens, money or disk space goes | `chart` · `donut` or `hbar`; `waterfall` if parts add up to a total |
| Plan, roadmap, release history, incident or deadline chronology | `timeline` |
| What the user still has to do or check by hand | `checklist` |
| Changed wording: prompt, contract, email, spec | `diff` (use a normal code diff for code) |
| "What if" with a number the user may change | `calc`, or a `group` of `calc` + `plot` |
| Physical behaviour: curves, tolerances, loads, filters | `plot` with `params` |
| Two or more places | `map` |
| Places, entities, downloadable deliverables, link rows, or review/rating breakdowns | `cards` |
| Bespoke vector diagrams, schematics, or live slider-driven geometry | `svg` (with optional `params`) |
| Custom interactive explanations, simulations, configurators, or bespoke mini-tools | `widget` (sandboxed HTML/CSS/JS) |

Use real values from the work only. Prefer structured blocks for standard data, `cards`/`svg` for custom editorial layouts and illustrated diagrams, and `widget` whenever an interactive bespoke visual explains or surprises better than text or rigid templates. Keep every visual flat, calm, and unboxed (use `seamless: true` on `group` to fuse sections with hairlines instead of nested cards).

## Supported Types

Every spec accepts optional `"title"` and `"subtitle"` strings — omit `"title"` whenever surrounding prose already introduces the visual.

### 1. `chart` — Executive Charts (`bar`, `hbar`, `line`, `area`, `donut`, `stacked`, `waterfall`, `dumbbell`)

Single-series (`data`) or multi-series (`labels` + `series`). Optional executive header & annotation keys:
- `"headline"` (hero KPI number, e.g. `"42 ms"`), `"delta"` (pill badge, e.g. `"-77%"`), `"deltaTrend"` (`"up"|"down"|"info"|"neutral"`), `"badge"` (right-hand context pill, e.g. `"23–28E"`), `"note"` (bottom takeaway caption)
- `"prefix"`, `"unit"`, `"decimals"`, `"highlightIndex"`
- On `line`/`area`: `"target": { "value": 50, "label": "50 ms SLA target" }` and `"annotations": [{ "index": 3, "label": "Rust kernel shipped" }]`
- On `stacked`: `"forecastFrom": 4` (diagonal-hatched `EST.` forecast zone) + automatic bottom proportional split bar
- On `waterfall`: `data: [{ "label": "FY25", "value": 18.4, "kind": "baseline" }, { "label": "Price", "value": 4.2, "kind": "delta" }, { "label": "FY26", "value": 23.0, "kind": "total" }]`
- On `dumbbell` (an animated dashed arrow runs from `before` to `after`): `data: [{ "label": "p95 latency", "before": 410, "after": 82, "unit": " ms", "delta": "-80%", "positive": true }]`

```clanker-ui
{
  "type": "chart",
  "variant": "line",
  "title": "Inference latency",
  "headline": "42 ms",
  "delta": "-77%",
  "deltaTrend": "up",
  "subtitle": "v2.6 · Quantized KV cache",
  "unit": " ms",
  "target": { "value": 50, "label": "50 ms SLA target" },
  "annotations": [{ "index": 3, "label": "Rust kernel shipped" }],
  "labels": ["v1.0", "v1.4", "v1.8", "v2.0", "v2.2", "v2.4", "v2.6"],
  "series": [{ "name": "p95 latency", "values": [182, 160, 146, 84, 62, 48, 42] }]
}
```

Single-series shorthand (ideal for `"hbar"` or `"donut"`):

```clanker-ui
{
  "type": "chart",
  "variant": "donut",
  "title": "Token Share",
  "unit": "k",
  "data": [
    { "label": "Context", "value": 42 },
    { "label": "Output", "value": 18 },
    { "label": "Tools", "value": 12 }
  ]
}
```

### 2. `plot` — Interactive 2D Math Plotter

Plots one or more expressions of `x` with crosshair readout and optional live parameter sliders (`params`).

```clanker-ui
{
  "type": "plot",
  "title": "Damped Oscillation",
  "domain": [0, 12],
  "range": [-1.2, 1.2],
  "curves": [
    { "label": "exp(-d*x) * cos(w*x)", "expr": "exp(-d*x) * cos(w*x)" },
    { "label": "envelope", "expr": "exp(-d*x)" }
  ],
  "params": [
    { "name": "d", "label": "Damping (d)", "min": 0.05, "max": 0.8, "step": 0.05, "value": 0.2 },
    { "name": "w", "label": "Frequency (w)", "min": 0.5, "max": 5, "step": 0.1, "value": 2.2 }
  ]
}
```

### 3. `calc` — Live Formula Calculator

Sliders (`"type": "slider"`, default) or numeric inputs (`"type": "number"`) driving one or more computed outputs.

```clanker-ui
{
  "type": "calc",
  "title": "LLM Monthly Spend",
  "inputs": [
    { "name": "mtok", "label": "Input tokens / day", "min": 1, "max": 50, "step": 1, "value": 10, "unit": "M" },
    { "name": "price", "label": "Price / 1M tokens", "min": 0.5, "max": 15, "step": 0.5, "value": 3, "prefix": "$" }
  ],
  "outputs": [
    { "label": "Monthly total", "expr": "mtok * price * 30", "prefix": "$", "decimals": 0, "highlight": true },
    { "label": "Daily cost", "expr": "mtok * price", "prefix": "$", "decimals": 2 }
  ]
}
```

### 4. `metric` — KPI Cards with Deltas & Sparklines

```clanker-ui
{
  "type": "metric",
  "title": "Release v0.5.3 Health",
  "items": [
    { "label": "Unit tests", "value": "512", "delta": "+24", "trend": "up", "sparkline": [420, 445, 470, 488, 512] },
    { "label": "Cold start", "value": "148 ms", "delta": "-19%", "trend": "up", "note": "Local Rust daemon" }
  ]
}
```

### 5. `compare` — Sortable Comparison Matrix

Use booleans (`true` / `false`) for automatic `✓` / `—` badges, and `"highlight": true` + `"badge"` on a recommended column. Tables with 2+ rows are automatically column-sortable (set `"sortable": false` to lock row order).

```clanker-ui
{
  "type": "compare",
  "title": "Renderer Architecture",
  "featureLabel": "Property",
  "columns": [
    { "label": "Vanilla SVG", "badge": "Recommended", "highlight": true },
    { "label": "Sandboxed iframe" }
  ],
  "rows": [
    { "feature": "Strict CSP safe", "values": [true, true] },
    { "feature": "Zero CDN / offline", "values": [true, false] },
    { "feature": "Bundle cost", "values": ["~15 KB", "> 500 KB"] }
  ]
}
```

### 6. `map` — Offline Coordinate & Route Map (Zero API Key)

Renders a local SVG coordinate map with graticule, scale, straight-line distance (when `"route": true`), and 1-click Google Maps, Apple Maps, and OpenStreetMap handoff buttons.

```clanker-ui
{
  "type": "map",
  "title": "Munich Sprint Route",
  "route": true,
  "pins": [
    { "label": "Marienplatz", "lat": 48.1371, "lng": 11.5754, "note": "Start" },
    { "label": "TUM Main Campus", "lat": 48.1497, "lng": 11.5679, "note": "Stop 1" },
    { "label": "Englischer Garten", "lat": 48.1642, "lng": 11.6056, "note": "Finish" }
  ]
}
```

### 7. `group` — Composable Layouts, Seamless Fusion, Shared State & Quick-Pick Actions

Compose up to 6 child blocks (`items`) in `"layout": "stack"` (default), `"grid"`, or `"tabs"` (set optional `"tabLabel"` per child). Set `"seamless": true` to fuse stacked blocks onto one quiet surface separated by hairlines instead of nested sub-cards. Declare `"state": { "d": 0.2, "w": 2.2 }` so sliders in a `calc`, `plot`, or `svg` dynamically update sibling `plot` curves, `svg` bindings, `calc` outputs, and live `metric` items (`"expr"`).

Any block or `group` can also declare up to 4 `"actions"` buttons (`{ "label", "prompt", "variant": "primary" | "secondary" }`) that interpolate `{{var}}` from live numeric state and send immediately when idle or queue automatically (tagged `1 pick`) when busy. On a `compare` block whose actions match its columns, the buttons sit directly inside their columns at the bottom of the table, with the `highlight` column's button emphasized as the recommended pick.

```clanker-ui
{
  "type": "group",
  "layout": "grid",
  "title": "Damped Filter Explorer",
  "state": { "d": 0.2, "w": 2.2 },
  "items": [
    {
      "type": "calc",
      "title": "Parameters",
      "inputs": [
        { "name": "d", "label": "Damping (d)", "min": 0.05, "max": 0.8, "step": 0.05, "value": 0.2 },
        { "name": "w", "label": "Frequency (w)", "min": 0.5, "max": 5, "step": 0.1, "value": 2.2 }
      ],
      "outputs": [
        { "label": "Decay @ t=5", "expr": "exp(-d*5)", "decimals": 3, "highlight": true }
      ]
    },
    {
      "type": "plot",
      "title": "Impulse Response",
      "domain": [0, 10],
      "curves": [{ "label": "y(t)", "expr": "exp(-d*x) * cos(w*x)" }]
    }
  ],
  "actions": [
    { "label": "Apply parameters", "prompt": "Tune the filter with d={{d}} and w={{w}}.", "variant": "primary" }
  ]
}
```

### 8. `secure` — Secure Text Transfer box (top level only)

Shows an inline box where the user pastes a recipient's `age1…` public key and some private text. Clanker encrypts it on the user's machine and saves only the ciphertext to `~/Clanker Secure Transfer/`. The text never enters the chat or your context, and you cannot read it. Use it whenever the user needs to hand someone a token, password or note securely. Never ask for the secret in chat instead. Optional: `"recipient"` (a public key you know), `"note"` (one short line). It takes no actions and cannot sit inside a `group`.

```clanker-ui
{ "type": "secure" }
```

### 9. `timeline` — Interactive Multi-Track Schedule or Milestone Chronology

Use for film shot-lists/beats, PLC/mechatronics timing diagrams, legal case chronologies, or clinical treatment courses. Supports either multi-track Gantt/range `"tracks"` (numeric, `HH:MM`, or ISO `YYYY-MM-DD` `start`/`end`) OR flat milestone `"events"` (`at`). Clicking any bar or event pins its detail readout and emits a live UI state delta.

```clanker-ui
{
  "type": "timeline",
  "title": "PLC Pick-and-Place Cycle",
  "subtitle": "Single 400 ms cycle · servo + pneumatic gripper",
  "unit": "ms",
  "tracks": [
    {
      "label": "X-Axis Servo",
      "items": [
        { "label": "Move to pick", "start": 0, "end": 120, "status": "done", "note": "S-curve accel 4 m/s²" },
        { "label": "Transit", "start": 160, "end": 310, "status": "active", "note": "Clearance z = +45 mm" }
      ]
    },
    {
      "label": "Gripper",
      "items": [
        { "label": "Close", "start": 115, "end": 165, "status": "risk", "note": "Verify 6 bar pressure switch" },
        { "label": "Release", "start": 310, "end": 350, "status": "info" }
      ]
    }
  ]
}
```

Flat chronology shorthand (`"events"`):

```clanker-ui
{
  "type": "timeline",
  "title": "Contract Dispute Chronology",
  "events": [
    { "label": "MSA executed", "at": "2025-11-04", "status": "done", "note": "Signed by both parties" },
    { "label": "SLA breach notice", "at": "2026-02-18", "status": "risk", "note": "14-day cure window triggered" },
    { "label": "Cure deadline", "at": "2026-03-04", "status": "active" }
  ]
}
```

### 10. `diff` — Side-by-Side Redline Clause & Revision Comparison

Use for legal redlines, medical protocol revisions, or engineering spec changes. Highlights word-level removals/additions and adds per-item **Accept / Flag** pills that emit live UI state deltas back to the composer. Supports `"items"` (multi-clause) or top-level `"before"` / `"after"` shorthand.

```clanker-ui
{
  "type": "diff",
  "title": "MSA Redline Review",
  "beforeLabel": "Standard Template",
  "afterLabel": "Counterparty Markup",
  "items": [
    {
      "id": "clause-4.2",
      "label": "Clause 4.2 · Liability Cap",
      "severity": "high",
      "before": "Aggregate liability shall not exceed 12 months of fees paid.",
      "after": "Aggregate liability shall be unlimited for indirect and consequential damages.",
      "note": "Removes standard consequential-damages exclusion."
    },
    {
      "id": "clause-8.1",
      "label": "Clause 8.1 · Payment Terms",
      "severity": "low",
      "before": "Invoices are due Net 30 days.",
      "after": "Invoices are due Net 45 days."
    }
  ]
}
```

### 11. `checklist` — Interactive Stateful Triage & Pre-Flight Checklist

Use for clinical SOAP/triage gates, DFM pre-flight checks, contract sign-off, or film call-sheets. Live checkboxes update the progress bar (`3 / 5 done`, open blockers) and emit a UI state delta on every toggle.

```clanker-ui
{
  "type": "checklist",
  "title": "Injection-Molding DFM Pre-Flight",
  "subtitle": "Housing Rev C · ABS-PC",
  "items": [
    { "id": "draft", "label": "Draft angle ≥ 1.5° on textured walls", "detail": "SPI-B2 matte finish requires extra draft", "checked": true, "severity": "blocker", "badge": "CAD" },
    { "id": "wall", "label": "Uniform nominal wall thickness (2.2 mm ± 15%)", "checked": false, "severity": "blocker", "badge": "Moldflow" },
    { "id": "gate", "label": "Gate vestige outside cosmetic A-surface", "checked": false, "severity": "warn" }
  ]
}
```

### 12. `flowchart` — Illustrated Workflows & Architecture Pipelines

Prefer a flowchart over a text diagram when steps branch, rejoin, loop, or form an architecture pipeline. Supports `"direction": "TB"` (default) or `"LR"`. Each node takes `id`, `label`, and optional `subtitle` (or `detail`), `tone` (`"accent" | "ok" | "warn" | "risk" | "violet" | "neutral"`), `kind: "decision"`, `chips: string[]`, or a custom miniature inline `svg` illustration rendered cleanly above the node title. Select a step to highlight its paths and press Escape to clear.

```clanker-ui
{
  "type": "flowchart",
  "title": "Change review",
  "nodes": [
    {"id":"plan","label":"Plan"},
    {"id":"local","label":"Local edits"},
    {"id":"remote","label":"Pull request"},
    {"id":"review","label":"Ready?","kind":"decision"},
    {"id":"merge","label":"Merge"}
  ],
  "edges": [["plan","local"],["plan","remote"],["local","review"],["remote","review"],["review","remote","Revise"],["review","merge","Yes"]]
}
```

### 13. `slider` — Before / After Image Comparison Slider

Compare two local screenshots or renders inline with a draggable wiper (`Split`), a 2-up view (`Side by side`), or an opacity crossfade (`Onion`). Supports local absolute paths (resolved safely through Clanker's preview bridge) or `data:image/*` URIs; external `http(s)` URLs are blocked under strict CSP. Optional `"beforeLabel"`, `"afterLabel"`, `"initial"` (0–100, default 50), `"orientation"` (`"horizontal" | "vertical"`), `"mode"` (`"split" | "side-by-side" | "onion"`), and `"note"`.

```clanker-ui
{
  "type": "slider",
  "title": "Status Line Redesign",
  "before": "/abs/path/to/before.png",
  "after": "/abs/path/to/after.png",
  "beforeLabel": "Old pill",
  "afterLabel": "Bare line",
  "initial": 50
}
```

### 14. `sequence` — Interactive Sequence Diagram

Shows who talks to whom over time (e.g., Webview, Extension Host, `clankerd`, and an Agent CLI). Accepts `"actors"` (2–10 strings or `{ "id", "label", "detail" }`) and `"messages"` (1–40 objects `{ "from", "to", "label", "detail", "kind": "sync" | "async" | "reply", "status": "ok" | "warn" | "error" | "info" }`, `{ "divider": "Phase" }`, or compact tuples `["from", "to", "label", "reply"]`). Supports self-calls (`from === to`). Click an actor to filter its messages, click a step for its detail readout, or press Escape to clear.

```clanker-ui
{
  "type": "sequence",
  "title": "Prompt Dispatch Flow",
  "actors": [
    { "id": "webview", "label": "Webview", "detail": "Composer" },
    { "id": "host", "label": "Extension", "detail": "Node host" },
    { "id": "daemon", "label": "clankerd", "detail": "Rust daemon" },
    { "id": "agent", "label": "Agent CLI", "detail": "Claude / Gemini" }
  ],
  "messages": [
    { "from": "webview", "to": "host", "label": "sendTurn", "detail": "Prompt + attachments" },
    { "from": "host", "to": "daemon", "label": "StartTurn RPC" },
    { "from": "daemon", "to": "agent", "label": "Spawn stream", "kind": "async" },
    { "from": "agent", "to": "daemon", "label": "delta chunks", "kind": "reply" },
    { "from": "daemon", "to": "webview", "label": "Live tokens", "kind": "reply", "status": "ok" }
  ]
}
```

### 15. `heatmap` — Interactive 2D Matrix & Activity Heatmap

Visualizes test results, pass rates, latency grids, or activity over time. Use either 2D matrix mode (`"xLabels"`, `"yLabels"`, `"values": number[][]`) or calendar activity mode (`"cells": [{ "date": "YYYY-MM-DD", "value": 12, "note": "..." }]`). Supports `"scale"`: `"blue"` (default), `"positive"` (green), `"risk"` (amber→red), or `"diverging"` (red↔green around `"midpoint"`), plus `"unit"`, `"prefix"`, `"decimals"`, `"showValues"`, and `"note"`. Hover or click any cell to inspect and pin its exact value.

```clanker-ui
{
  "type": "heatmap",
  "title": "Suite Pass Rate",
  "xLabels": ["Mon", "Tue", "Wed", "Thu", "Fri"],
  "yLabels": ["Unit", "Voice", "UI", "Bridge"],
  "values": [
    [100, 100, 98, 100, 100],
    [92, 95, 100, 100, 100],
    [88, 91, 94, 96, 100],
    [100, 84, 90, 95, 100]
  ],
  "unit": "%",
  "scale": "positive"
}
```

### 16. `board` — Visual Exploration & Specimen Grid

A flexible tile grid designed for visual exploration, creative direction, and scannable reference walls:
- **Brand / wordmark & logo naming:** custom `bg`, `fg`, `font` presets, `weight`, `italic`, `uppercase`, `tracking`, `stretch`, and optional inline `svg` marks.
- **Color palettes & design tokens:** auto-picks readable `fg` when omitted, computes live WCAG contrast (`AAA` / `AA` / `Low`) in the hover inspector, and offers 1-click Copy.
- **Typography & font specimens:** compare families, weights, tracking, and light/dark pairings side by side.
- **Material / finish / RAL / mood boards:** tile swatches with `eyebrow` codes, `sub` captions, and `note` readouts.
- **Shortcut walls, flashcards & component/status boards:** scannable grids (`aspect`: `"wide" | "card" | "square" | "tall" | "auto"`, `showMeta`: `"hover" | "always" | "none"`).

Click tiles to shortlist favorites (`selectable: true`, default) — selections emit a live UI state delta and populate `{{selected}}` in `"actions"`. Built-in offline font presets: `"geometric"`, `"grotesk"`, `"heavy"`, `"condensed"`, `"wide"`, `"serif"`, `"editorial-italic"`, `"slab"`, `"script"`, `"rounded"`, `"blackletter"`, `"mono"` (common Google Font names also map to matching local stacks).

```clanker-ui
{
  "type": "board",
  "title": "Brand Wordmark Exploration",
  "columns": 4,
  "aspect": "wide",
  "gap": "tight",
  "items": [
    { "text": "YOVVO", "bg": "#FFCC33", "fg": "#18181B", "font": "geometric", "tracking": "wide" },
    { "text": "Vusto", "bg": "#0F4C5C", "fg": "#F5D9A6", "font": "editorial-italic" },
    { "text": "Mokvo", "bg": "#EAFF87", "fg": "#1C1F14", "font": "slab", "weight": 800 },
    { "text": "Ploovi", "bg": "#243B2E", "fg": "#E6EFE9", "font": "script" }
  ],
  "actions": [
    { "label": "Refine selected", "prompt": "Develop these directions further: {{selected}}", "variant": "primary" }
  ]
}
```

### 17. `cards` — Editorial Entities, Deliverables & Review Breakdowns

Unboxed, hairline-separated media-object rows (`layout: "list"` or `"grid"`) for places, generated assets/downloads, products, links, or structured review cards. Supports `thumb` (local path or data URI) or sanitized inline `svg` (`thumbStyle: "photo" | "contain" | "badge"`, `thumbBg`), `title`, `subtitle`, `meta[]`, `description`, `source: { label, url? }`, `rating: { value, max?, count? }`, `bars: [{ label, value, text?, tone? }]`, `verified: { text, tone? }`, and direct `link` / `download` / `file` / `action` links. Missing images collapse cleanly without broken icons.

```clanker-ui
{
  "type": "cards",
  "items": [
    {
      "title": "Trusted Shops",
      "thumbStyle": "badge",
      "thumbBg": "#FFDC00",
      "rating": { "value": 4.91, "max": 5, "count": "Over 2,360 reviews since May 2015" },
      "bars": [
        { "label": "5 Stars", "value": 91, "text": "91 %", "tone": "gold" },
        { "label": "4 Stars", "value": 9, "text": "9 %", "tone": "gold" }
      ],
      "verified": { "text": "Valid trustmark since Dec 2016", "tone": "ok" },
      "link": { "label": "Verify reviews", "url": "https://www.trustedshops.de" }
    }
  ]
}
```

### 18. `svg` — Declarative & Reactive Inline Vector Canvas

Sanitized inline `<svg viewBox="...">…</svg>` rendered natively in the DOM with Clanker theme CSS variables (`var(--cui-blue)`, `var(--cui-pos)`, `var(--cui-amber)`, `var(--cui-neg)`, `var(--text-primary)`, `var(--text-secondary)`). Add `"params"` sliders (or place inside a `group` with `state`) and write `{{expr}}` inside SVG attributes or `<text>` for smooth 60fps interactive schematics, ray diagrams, and mechanical drawings with zero iframe overhead.

```clanker-ui
{
  "type": "svg",
  "title": "Beam Deflection",
  "svg": "<svg viewBox=\"0 0 360 120\"><line x1=\"30\" y1=\"40\" x2=\"330\" y2=\"40\" stroke=\"var(--cui-hairline)\" stroke-dasharray=\"4 4\"/><path d=\"M30 40 Q180 {{40 + load * 0.6}} 330 40\" fill=\"none\" stroke=\"var(--cui-blue)\" stroke-width=\"3\" stroke-linecap=\"round\"/><text x=\"180\" y=\"108\" text-anchor=\"middle\" fill=\"var(--text-secondary)\" font-size=\"12\">Deflection: {{load * 0.12}} mm</text></svg>",
  "params": [{ "name": "load", "label": "Load (N)", "min": 10, "max": 100, "step": 5, "value": 45 }]
}
```

### 19. `widget` — Sandboxed Generative HTML / CSS / JS

When no preset fits and an interactive bespoke visual, simulation, configurator, or explainer will genuinely delight or clarify, emit a fenced ```` ```clanker-widget ```` block (or `"type": "widget"` with `"html"`, optional `"css"`, `"js"`). Runs inside a zero-network `<iframe sandbox="allow-scripts">` with Clanker's live dark/light tokens **and a built-in Clanker-native CSS kit** already pre-injected so you need almost zero boilerplate CSS while keeping full freedom to invent custom SVG, Canvas, or layouts:

- **Unboxed layout & width:** `.ck-stack`, `.ck-stack-sm`, `.ck-row`, `.ck-between`, `.ck-split`, `.ck-grid`, `.ck-well` (borderless tonal surface — use sparingly only when a figure/canvas needs contrast), and `.ck-canvas-head` (compact legend + controls above a canvas). Typical chat pane width is `340–760px` (with a built-in host **Expand** button for full-width view and **Reset** button to restore defaults); add `@media (max-width: 480px)` rules for dense control bars.
- **Controls & forms:** `.ck-field` > `.ck-field-head` (`.ck-label` + `.ck-val` mono tabular readout) + `.ck-hint`, `.ck-chips` > `.ck-chip` (`.is-active` preset pills), `.ck-toggle` (inline checkbox), `.ck-seg` (pill segmented tabs), `.ck-tabs` (underline tabs), `button` (default borderless tonal; `.primary` high-contrast neutral pill; `.accent` calm blue; `.ghost`), Clanker-styled `input[type=range]`, `input[type=color]`, `select`, `input`.
- **Data & tones:** `.ck-kpis > .ck-kpi` (`.ck-kpi-label`, `.ck-kpi-val`, `.ck-kpi-sub` — unboxed hairline-divided KPIs, never boxes), `.ck-list > .ck-item` (flat hairline rows), `.ck-badge` (`.is-ok`, `.is-warn`, `.is-neg`, `.is-accent`), semantic text tones (`.is-ok`, `.is-warn`, `.is-neg`, `.is-accent` directly on `.ck-kpi-val`, `.ck-val`, or `td.num`), `pre` / `.ck-code`, `table`, `.ck-bar > .ck-bar-fill`.
- **Motion (pick built-in presets or author custom keyframes/rAF):** `.ck-in` (gentle rise), `.ck-pop` (scale-in), `.ck-slide-l` / `.ck-slide-r` (directional tab enter), `.ck-grow-x` / `.ck-grow-y` (bars/meters growing from 0), `.ck-draw` (SVG stroke draw with `pathLength="100"`), `.ck-pulse`, `.ck-shimmer`, and `.ck-stagger` on any parent container (auto-staggers child entrances & `.ck-bar-fill` sweeps at 42 ms steps). Fixed `clanker-ui` blocks (`chart`, `metric`, `flowchart`, `board`, `cards`, `compare`, `timeline`, `checklist`, `heatmap`, `sequence`) also animate in smoothly once on first load automatically (pass `"animate": false` to disable).
- **Runtime API:** `window.clanker`: `watchCanvas(canvas, cssHeight, (ctx, w, h, tokens, dpr) => ...)` (recommended: auto-runs `fitCanvas`, `ResizeObserver`, and `onTheme` redraws; returns `{ redraw, dispose }`), `fitCanvas(canvas, cssHeight)`, `alpha(cssColor, opacity)` (converts any CSS/token color to `rgba(...)` for canvas fills), `tokens()` (includes `fontSans` & `fontMono`), `onTheme(fn)`, `getState()` / `setState(obj)` (persists user controls across reloads), `setDelta(summary, values)` (auto-debounced ~120 ms), `copy(text, triggerBtn?)` (flashes `"Copied ✓"` on the button + host toast), `download(filename, textOrBlob, mimeType?)` (1-click native save for `.svg`, `.png`, `.csv`, `.json`, `.txt`, `.md`, `.html`, `.wav`), `tween(from, to, ms, onFrame, ease?)`, `countUp(el, to, opts?)`, `loop(fn)` (clamped-dt `rAF` that auto-pauses when hidden), `replay(root?)`, `ease` (`spring`, `out`, `inOut`, `linear`), `sendPrompt(prompt, label)`, `openFile(path)`. Zero-network **WebAudio** (`AudioContext`) is supported inside the sandbox.
- **Taste discipline:** Sit directly on the chat canvas. Avoid nested bordered cards, bordered KPI boxes, uppercase tracked eyebrows, and colored badge borders.

## Bidirectional UI State Deltas

Whenever the user adjusts a `calc` or `plot` slider, toggles a `checklist` box, clicks **Accept / Flag** on a `diff`, or selects a `timeline` item, Clanker surfaces a compact `UI delta` chip in the composer and automatically attaches `[UI state delta — <title>: <summary>]` to the user's next message.

## Exporting to Standalone HTML, SVG, or JSON

Every rendered `clanker-ui` block and `clanker-widget` supports direct sharing & presentation export (except `secure` blocks, which are never exportable):

- **In the UI (right-click anywhere on a block or inside a `clanker-widget`):**
  - **Export standalone HTML…** — builds a zero-network, single-file `.html` with Clanker's full runtime, CSS tokens, interactive controls, Dark/Light theme toggle, SVG/PNG download, and print styling.
  - **Download SVG…** / **Download PNG…** — exports PowerPoint-ready vector SVGs (charts, plots, flowcharts, timelines, reactive SVGs, sequences, heatmaps, maps, and widget `<svg>` elements) or solid-background HiDPI PNGs from widget `<canvas>` elements.
  - **Export JSON…** / **Export code block…** / **Copy code block** / **Inspect source** — saves or copies the raw JSON spec or fenced ```` ```clanker-ui ```` / ```` ```clanker-widget ```` snippet.
- **From any AI agent (single-file HTML builder with all dependencies bundled automatically):**
  Run `~/.clanker/clanker-ctl ui export` directly (runs offline, no daemon required):
  ```bash
  # From a clanker-ui JSON file, a raw clanker-widget HTML/CSS/JS file, or a Markdown file with fenced blocks:
  ~/.clanker/clanker-ctl ui export --in spec.json --out simulator.html --theme dark
  ~/.clanker/clanker-ctl ui export --in widget.html --kind widget --title "Hardware Unit Economics" --out simulator.html
  ~/.clanker/clanker-ctl ui export --in transcript.md --block -1 --out simulator.html

  # Or pipe directly from stdin (no temporary file needed):
  ~/.clanker/clanker-ctl ui export --out simulator.html --stdin < spec.json

  # Export raw JSON or fenced Markdown code block instead of HTML:
  ~/.clanker/clanker-ctl ui export --in transcript.md --format json --out spec.json
  ~/.clanker/clanker-ctl ui export --in spec.json --format markdown --out block.md

  # Print exact on-disk paths of clanker-ui-blocks.css and compiled clanker-ui-blocks.js:
  ~/.clanker/clanker-ctl ui assets
  ```
  When the user asks you to turn a visual you rendered inside Clanker Controller into a standalone single `.html` file they can send to colleagues or open in a presentation, run `~/.clanker/clanker-ctl ui export` and reply with the resulting absolute `.html` path.

## Safe Math Expression Syntax (`plot` & `calc`)

Expressions are parsed by a strict recursive-descent AST evaluator (no `eval`).
- **Operators:** `+`, `-`, `*`, `/`, `%`, `^` (right-associative power, `-x^2` = `-(x^2)`), parentheses `(...)`, implicit multiplication (`2x`, `2(x+1)`).
- **Constants:** `pi`, `e`, `tau`.
- **Functions:** `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `sinh`, `cosh`, `tanh`, `sqrt`, `cbrt`, `abs`, `ln`, `log`, `log10`, `log2`, `exp`, `floor`, `ceil`, `round`, `trunc`, `sign`, `pow`, `min`, `max`, `clamp`.
