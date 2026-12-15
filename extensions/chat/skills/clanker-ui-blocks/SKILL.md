---
name: clanker-ui-blocks
description: Render rich interactive charts, math plots, live calculators, KPI metric cards, comparison matrices, and offline coordinate/route maps directly inside Clanker Controller replies using strict-CSP fenced `clanker-ui` JSON blocks. Use when a visual, interactive control, data comparison, function curve, or location/route preview communicates better than plain prose or Markdown tables.
---

# Clanker UI Blocks

Emit a fenced ```` ```clanker-ui ```` block containing a single valid JSON object (≤ 64 KiB) to render an interactive native widget inside Clanker Controller's chat transcript. Works identically across Claude, Codex, Gemini, and Copilot.

## When to Use (and When Not to)

- **Use** when the user asks to compare options, visualize numbers, plot a function, explore a formula with sliders, inspect KPIs, or view coordinates/routes.
- **Skip** for plain prose, code snippets, or tiny 2-number answers where a sentence is faster to read.
- Always pair the block with a concise 1–2 sentence takeaway outside the fence; never repeat every table cell or chart number in prose.
- Every block includes a built-in `JSON` toggle and falls back cleanly to a plain code block if malformed.

## Supported Types

Every spec accepts optional `"title"` and `"subtitle"` strings.

### 1. `chart` — Executive Charts (`bar`, `hbar`, `line`, `area`, `donut`, `stacked`, `waterfall`, `dumbbell`)

Single-series (`data`) or multi-series (`labels` + `series`). Optional executive header & annotation keys:
- `"headline"` (hero KPI number, e.g. `"42 ms"`), `"delta"` (pill badge, e.g. `"-77%"`), `"deltaTrend"` (`"up"|"down"|"info"|"neutral"`), `"badge"` (right-hand context pill, e.g. `"23–28E"`), `"note"` (bottom takeaway caption)
- `"prefix"`, `"unit"`, `"decimals"`, `"highlightIndex"`
- On `line`/`area`: `"target": { "value": 50, "label": "50 ms SLA target" }` and `"annotations": [{ "index": 3, "label": "Rust kernel shipped" }]`
- On `stacked`: `"forecastFrom": 4` (diagonal-hatched `EST.` forecast zone) + automatic bottom proportional split bar
- On `waterfall`: `data: [{ "label": "FY25", "value": 18.4, "kind": "baseline" }, { "label": "Price", "value": 4.2, "kind": "delta" }, { "label": "FY26", "value": 23.0, "kind": "total" }]`
- On `dumbbell`: `data: [{ "label": "p95 latency", "before": 410, "after": 82, "unit": " ms", "delta": "-80%", "positive": true }]`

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

### 7. `group` — Composable Layouts, Shared Numeric State & Prefill Actions

Compose up to 6 child blocks (`items`) in `"layout": "stack"` (default), `"grid"`, or `"tabs"` (set optional `"tabLabel"` per child). Declare `"state": { "d": 0.2, "w": 2.2 }` so sliders in a `calc` or `plot` dynamically update sibling `plot` curves, `calc` outputs, and live `metric` items (`"expr"`).

Any block or `group` can also declare up to 4 `"actions"` buttons (`{ "label", "prompt", "variant": "primary" | "secondary" }`) that interpolate `{{var}}` from live numeric state and prefill the composer (never auto-sending).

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

## Safe Math Expression Syntax (`plot` & `calc`)

Expressions are parsed by a strict recursive-descent AST evaluator (no `eval`).
- **Operators:** `+`, `-`, `*`, `/`, `%`, `^` (right-associative power, `-x^2` = `-(x^2)`), parentheses `(...)`, implicit multiplication (`2x`, `2(x+1)`).
- **Constants:** `pi`, `e`, `tau`.
- **Functions:** `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `sinh`, `cosh`, `tanh`, `sqrt`, `cbrt`, `abs`, `ln`, `log`, `log10`, `log2`, `exp`, `floor`, `ceil`, `round`, `trunc`, `sign`, `pow`, `min`, `max`, `clamp`.
