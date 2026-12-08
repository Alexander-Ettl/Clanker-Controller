# Routing configuration

Open **Settings → Routing**. Task profiles define task names, matching keywords, excluded keywords, priority (higher wins), and fallback complexity. Assign preferred tasks and excluded tasks to any favorite model. Assignments use the current model IDs; the router does not interpret model names as task rules.

Claude Code, Codex, Antigravity and Copilot manage their own compaction thresholds. The router's **Start a new session at** setting applies to harnesses without active native auto-compaction. Clanker can still create a checkpoint for those harnesses using the context window reported by the CLI or configured for the model.

**Open config** opens the shared `routing-config.json` in Clanker's private session storage. Settings writes this same file. External edits are read on the next routing request or Settings refresh, without a reload. Invalid JSON or invalid values leave the last valid configuration active and show an error in Settings. Credentials stay in SecretStorage.

**Edit with AI** opens an unsent chat draft containing the config path. Add the changes you want, then send it using your selected model. The AI should read the current file, preserve unrelated values, and validate before saving. There is no automatic feedback training or background AI editing.

Example request: “Add a translation profile and assign it to my new favorite model. Give Gemini twice the target task share of the other providers. Keep my confidence threshold.”

## Third-party benchmarks

Every Auto routing request filters to the **eligible candidates only** (disabled, manual-only, no-vision, too-small-context and exhausted models never appear). Clef then answers only what a decision model is good at: which of the 20 benchmark focuses the request belongs to (`prompts.focus`), how demanding it is (trivial, routine, complex, expert), and the vision, long-context and continuation questions. It never sees model names, benchmarks, prices, quotas or the project path. The router then picks in code: each candidate's `categoryFitScore` for that focus, every candidate within a difficulty margin of the leader counts as good enough (`policy.margin_trivial` .3, `margin_routine` .2, `margin_complex` .1, `margin_expert` .05 of the 0–100 fit scale), and the cheapest of those wins (anything within `policy.cost_tolerance`, 15 %, of the cheapest price ties). Ties go to models assigned to the matched task profile, then the least-used provider when `balance_providers` is on. When Clef's category confidence is below `confidence`, the keyword focus replaces it (and `default_model`, if set, is used); Clef's difficulty is still used. Groq, Ollama and the offline fallback use `benchmarkFocus` in [model-benchmarks.js](../extensions/chat/lib/model-benchmarks.js) and get the 3–5 most heavily weighted benchmarks for that focus; `-` means no published result, not zero.

Clef used to pick the model itself from a table of every benchmark column. Measured on 2026-12-06 (22 labelled prompts, live benchmarks), its choice was almost uniform across six models (confidence 1–4 %, 109 of 115 logged decisions below the gate), because a decision model scores each option in one pass: with overlapping model descriptions it falls back to name priors and cannot weigh relevance, many numbers and price together. Asked only for the category, it answered with 0.84–0.95 probability. Cloudflare's guidance is the same: mutually exclusive options, arithmetic and rules in code. [Decision models](https://developers.cloudflare.com/workers-ai/concepts/decision-models/)

Relative turn cost (`modelCost`) uses live blended API pricing from BenchLeader or Artificial Analysis when available ($1.50/M blended = `x1`, scaled up for higher reasoning effort) and falls back to static tiers (light `x1`, standard `x3`, premium `x5`) when offline. Reasoning-effort variants (`low`, `medium`, `high`, `xhigh`, `max`) keep their own published per-effort scores under `efforts` instead of collapsing into one family score.

Focuses (20 total): visual design, backend/debugging, new builds, build/deploy/setup, security, mechanical/parametric CAD, PCB design/electronics, 3D scenes/spatial, game development, research, planning/ideas, writing, language/translation, math, studying/science, legal, medicine, finance/business, data analysis and general. Domain words (for example `build123d`, `KiCad`, `GDPR`, `invoice`, `integral`, `übersetzen`) take precedence over task profiles; otherwise the matched task profile decides (`visual`, `backend`, `build`, `information` → research), and softer cues refine an unspecified request. A custom task profile whose ID equals a focus ID uses that focus. The same weights drive the local fallback ranking (`categoryFitScore`).

Sources, refreshed on a two-tier schedule by [benchmark-feeds.js](../extensions/chat/lib/benchmark-feeds.js) and **kept only for model families in your catalog** (a new family triggers a refresh within an hour):

| Source | Cadence & Access | Used for |
|---|---|---|
| [BenchLeader](https://www.benchleader.com/data/leaderboard.json) | daily, free, no key, CC-BY-4.0 | Top 100 per-effort configurations across 300+ benchmarks: Index, Reasoning, Coding, Agentic, Math, Knowledge, live blended API pricing ($/M) and output speed |
| [Epoch AI Benchmarking Hub](https://epoch.ai/benchmarks/use-this-data) | daily, free, no key, CC-BY | GPQA Diamond, FrontierMath (tiers 1–3), SimpleQA Verified, CursorBench, ARC-AGI-2, FrontierSWE, FrontierCode, SciCode, APEX-Agents |
| [LMArena leaderboard dataset](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset) | daily, free, no key, CC-BY-4.0 | Text categories (overall, coding, math, creative writing, instruction following, hard prompts, expert, multi-turn, longer query, your editor language, legal, medicine, business, science), WebDev, image-to-WebDev, Vision, Search, Document (falls back to `llm.ing`'s CC-BY-4.0 mirror if Hugging Face fails) |
| [Artificial Analysis](https://artificialanalysis.ai/data-api) free tier | daily, free key (`ARTIFICIAL_ANALYSIS_API_KEY`), internal use with attribution | Intelligence, Coding and Agentic indexes; legal, healthcare, finance, engineering, economics and strategy indexes; pricing and output speed. Pro keys also add Terminal-Bench, cyber, long-context and multilingual indexes |
| [BenchCAD 2.1](https://www.benchcad.com) | weekly, free, no key | Parametric CAD score per reasoning effort |
| [EEBench (atopile)](https://eebench.org/) | weekly, free, no key | SPICE-verified electrical engineering circuit design score per reasoning effort |
| [PCBBench](https://pcbbench.org/) | weekly, free, no key | Native KiCad PCB design pass rate (filtered to complete 120/120 runs) |
| [Spline Arena](https://spline.design/arena) | weekly, free, no key | Interactive 3D scene building Elo rating |
| [Design Arena via llm.ing](https://llm.ing/benchmarks) | weekly, free, no key | Design Arena Elo for 3D, GameDev, UI Components and DataViz |
| Bundled table (verified 2026-12-01) | built in | AA Intelligence, Coding, Terminal-Bench 4.1, WebDev Arena, speed tier; stands in when a live value is missing |

Each feed refreshes independently; fresh weekly feeds reuse cached data without hitting the network, and any failed feed retains its last known good values with `stale: true`. Live values are stored with a 0–100 score relative to the fetched family population (0 = median, 100 = leader) for local ranking; Clef sees the published value (Elo or %).

To update scores immediately when a new model drops without waiting for an extension update, drop overrides into `<session>/routing-benchmarks.json` (keyed by model family id). Bundled axes take raw values; live metrics go under `metrics` (and optional per-effort maps under `efforts`) as 0–100 scores: `"gemini-4-neon": { "intelligence": 61, "coding": 94, "terminal": 65.2, "frontend": 1765, "speed": "fast", "pricePerMtok": 6, "metrics": { "writing": 80 }, "efforts": { "high": { "cad": 75 } } }`.

## Editable fields

- `models`: keyed by favorite ID. Overrides include `description`, `tasks`, `avoid_tasks`, `context`, `vision`, `complexity` (0–1), `speed`, `costTier`, `enabled`, and `auto_enabled`. Empty `tasks` means no preferred task profile. `avoid_tasks` excludes a model from Auto when that profile matches; manual selection still wins.
- `task_profiles`: keyed by arbitrary IDs. Each profile has `label`, `keywords`, `exclude_keywords`, `priority`, and `complexity`. Matching uses word/phrase boundaries. Several matches resolve by priority. Profiles are advisory context for Clef and explicit preferences for local fallback.
- `fallback_order`: ordered list of `profiles`, `probabilities`, and `capacity`. Unavailable steps are skipped. An explicitly configured eligible `default_model` wins in low-confidence fallback. API failures use the local steps, since probabilities are unavailable. If the list produces no candidate, capacity ranking remains the final safety net.
- `provider_weights`: provider IDs and positive weights. Omitted providers have weight 1. All weights 1 target equal task shares; a weight of 2 targets twice the share. Balancing is among similarly suitable candidates, not forced allocation. Counts include real manual sends, exclude benchmarks, and reset daily UTC. They measure task count, not token usage.
- `policy`: `default_complexity` and `groq_max_complexity` (0?1), `quota_low` (remaining percent), `probability_margin` and `fit_margin` (0–1), `default_context` and `long_context` (tokens), `prompt_chars`, `prompt_head`, `recent_messages`, `recent_chars`, `description_chars`. Input limits bound what is sent to the classifier; original destination attachments are preserved.
- `prompts`: editable `choice`, `complexity`, `vision`, `long_context`, `continuation`, and `groq` instructions. Preserve the requested output format in the Groq prompt. The choice schema and returned candidate IDs remain validated.
- `groq_spill` (0–1, default 0.8): the share of any Groq limit (tokens or requests, a day or a minute) past which Groq's text work (summaries, the Groq routing tier, the Groq destination, dictation cleanup and titles) goes to GPT OSS 120B on Cloudflare Workers AI instead. The same work also moves to Cloudflare whenever Groq refuses or fails, and Groq is skipped for a minute after a 429. Cloudflare chat uses the shared `cloudflare_neurons` budget (about 0.032 Neurons per input token and 0.068 per output token). Calls reserve the maximum output before dispatch and reconcile reported usage afterwards. Dictation and titles share both providers' counters and budget checks. Saved `openrouter` tiers and primary become `cloudflare` on load.

Cloudflare says it does not train on Customer Content or share it with other customers; content may be stored if a storage service is used with Workers AI ([data policy](https://developers.cloudflare.com/workers-ai/platform/data-usage/)). Clanker calls Workers AI directly without a Cloudflare storage service. Use the Workers Free plan for a provider-enforced free cap; Clanker's counters cover calls made here, not other applications using the account.
- Existing confidence, retry, tier order, session thresholds, screenshot, privacy, retention and budget controls remain available. Advanced JSON exposes every supported field. Provider API formats, secret handling, and free-tier safety ceilings remain code constraints.

New installations use generic routing defaults. The one-time migration preserves the existing Opus/build, Sonnet/visual, Sol/backend, and Flash/information preferences as editable assignments; Sol High remains manual-only until changed. Reset clears those model-specific assignments.

## Free-tier rates (verified 2026-10-29)

Clef Flash costs **3,455 input Neurons per million tokens** (previous estimate: 8,182); regular Clef remains 21,818. Neither charges for output tokens. See [Cloudflare pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/). Existing spent counters are retained when rates change; new reservations and reported-token reconciliation use the corrected rate.

Groq GPT-OSS-120B's published free ceiling is **8,000 tokens/minute**, 200,000 tokens/day, 30 requests/minute and 1,000 requests/day ([source](https://console.groq.com/docs/rate-limits)). Saved integer `groq_tpm` values between 8,001 and the formerly accepted 18,000 migrate down to 8,000; lower custom limits stay unchanged. Settings enforce the same ceiling. Cloudflare remains capped locally at 10,000 Neurons/day. Use Workers Free for a provider-enforced zero-spend cap; local estimates cannot track other applications or guarantee zero charges on a paid account. No billing settings are changed by this correction.

The optional recent-chat context classifier ([contract](plans/recent-chat-context-icons.md)) uses Clef Flash with its own 1,000-Neuron daily sub-budget (stops at 8,000 shared) and no paid fallback. It is off until `aiChatPanel.workContextIcons` is set.

## Validate an AI edit

Run this from the Clanker Controller repository, replacing the path with the config path shown in Settings:

```powershell
node -e "const fs=require('fs'); const {config}=require('./extensions/chat/lib/routing'); config(JSON.parse(fs.readFileSync(process.argv[1],'utf8'))); console.log('Valid routing config');" 'C:/path/to/routing-config.json'
```

Do not optimize confidence numbers alone. Compare final choices with independent user labels, and separately inspect classifier errors, retries, exclusions, fallback decisions and provider distribution.
