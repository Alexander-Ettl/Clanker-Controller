# V1 Launch Readiness (`BRAND-01`, `LEGAL-01`, `STORE-01`)

Operational Go/No-Go checklist consolidating the three pre-launch gates for Clanker Controller v1.0. Nothing in this file grants legal clearance or invents approval status; open items requiring founder or legal counsel sign-off are explicitly marked.

## Gate Overview

| Gate | Scope | Current Status | Owner | Source of Truth |
| --- | --- | --- | --- | --- |
| **`BRAND-01`** | Product name, domain, publisher ID, display strings vs immutable IDs | **NO-GO** — final name & domain not selected | Alexander | This doc, [publishing.md](publishing.md) |
| **`LEGAL-01`** | German/EU law (GDPR, TDDDG, DDG, CRA, AI Act, BFSG) & provider terms | **NO-GO for commercial V1** — engineering baseline verified; legal/vendor sign-offs open | Alexander + German/EU counsel | [legal-launch-review.md](legal-launch-review.md), [compliance-eu.md](compliance-eu.md) |
| **`STORE-01`** | Storefront copy, screenshots, icon/metadata audit, `.vsix` dry-run | **IN PROGRESS** — root `README.md` refreshed; V1 screenshots & manifest polish open | Alexander / Release | [README.md](../README.md), [publishing.md](publishing.md) |

---

## 1. `BRAND-01` — Rebrand & Domain Gate

Renaming from **Clanker Controller** to the final V1 product name must change everything users read without breaking installed settings, keybindings, saved chat history, agent scripts, or Marketplace auto-updates.

### Immutable Technical IDs (DO NOT RENAME)

Changing any identifier below breaks existing installations, user configs, or automated tooling. Keep them frozen across V1:

| Technical ID / Path | Where It Lives | Why It Must Stay Immutable |
| --- | --- | --- |
| `ai-chat-panel` (`local.ai-chat-panel` in dev) | `extensions/chat/package.json` (`name`) | VS Code / Open VSX extension upgrade identity and dev symlink folder |
| `antigravity-usage-statusbar` / `clanker-usage-statusbar` | `extensions/usage/package.json`, `scripts/package-marketplace.mjs` | Published usage extension IDs (Open VSX vs VS Code Marketplace split) |
| `clanker-theme` | `extensions/theme/package.json` (`name`) | Installed colour-theme extension identity |
| `aiChatPanel.*` | `extensions/chat/package.json` (`commands`, `views`, `viewsContainers`, `configuration`, `keybindings`, `activationEvents`) | Preserves every user's `settings.json`, keybindings, and view placement (`aiChatPanel`, `aiChatPanelChat`, `aiChatPanel.mainView`, `aiChatPanel.chatView`, `aiChatPanel.chatWindow`) |
| `clanker-controller-data` (`User/globalStorage/clanker-controller-data/session`) | `extensions/chat/lib/session-dir.js` (`DATA_FOLDER`) | Stores chats, attachments, queues, and scheduler state outside the extension-ID folder so histories survive publisher/install changes |
| `AI_CHAT_PANEL_SESSION_DIR` | `extensions/chat/lib/session-dir.js`, `scripts/router.cjs` | Documented session override environment variable |
| `~/.clanker/clanker-ctl` (+ `.js`/`.cmd`), `~/.clanker/clanker-agent.js`, `~/.clanker/clanker-dictate` | `extensions/chat/lib/clanker-ctl.js`, `clanker-agent.js`, `scripts/linux/` | Keep working as compatibility shims even if a new brand alias CLI is added alongside them |
| ```` ```clanker-ui ```` fenced block language ID | `extensions/chat/media/clanker-ui-blocks.js`, `extensions/chat/skills/clanker-ui-blocks/SKILL.md` | Existing transcripts and bundled skills depend on the `clanker-ui` fence name |
| `clanker-core`, `clankerd`, `clanker-protocol`, `clanker-stream`, `clanker-client` | `core/Cargo.toml`, `scripts/build-rust-core.mjs`, `bin/manifest.json` | Sidecar/daemon binary and IPC compatibility across extension and `apps/desktop/` |

### Human-Visible Display Strings (Safe & Required to Update)

- [ ] `extensions/chat/package.json`: `displayName`, `description`, `viewsContainers.*.title`, `views.*.name`, `commands.*.title` & `category`, `configuration.title`
- [ ] `extensions/usage/package.json` and `extensions/theme/package.json`: `displayName`, `description`, `homepage`, and theme labels if rebranding themes
- [ ] Root [`README.md`](../README.md), [`apps/site/`](../apps/site/), [`apps/desktop/`](../apps/desktop/README.md) window title/metadata, and store banners in `docs/images/`
- [ ] Icons: `extensions/chat/media/icon.png` (256×256 PNG), `extensions/chat/media/clanker.svg`, `extensions/chat/media/clanker-dark.svg`, `extensions/usage/icon.png`, `extensions/theme/icon.png`
- [ ] Webview UI copy, onboarding guide, and Settings headings inside `extensions/chat/media/` (coordinate with UI maintainers)
- [ ] Legal pages (`/impressum/`, `/datenschutz/`) and `README.md` non-affiliation notice updated to reference the new brand name

### Domain, Publisher & Store Rename Mechanics

- [ ] **Name & trademark clearance:** Check German DPMA, EUIPO, GitHub org/repo availability, and primary domain (`.com` / `.dev`) before announcing the name.
- [ ] **Domain cutover:** Configure DNS + TLS on the new domain and set permanent 301 redirects from `clankercontroller.com` (including `/impressum/`, `/datenschutz/`, `/theme/`).
- [ ] **Decide Marketplace/Open VSX rename strategy (critical):**
  - **Option A — Keep publisher ID (`clanker-controller`), change `displayName` only (lowest friction):** Existing installs auto-update in place, download counts and reviews stay intact, and neither Trusted Publishing nor `OVSX_PAT` breaks. Only the URL slug retains `clanker-controller.ai-chat-panel`.
  - **Option B — New publisher ID (clean URL slug, breaking migration):** Changing `publisher` (or `name`) creates a *new* extension on both VS Code Marketplace and Open VSX. Existing users will **not** auto-upgrade. Requires:
    1. Creating the new publisher on Visual Studio Marketplace and configuring a new **Trusted Publishing** policy pointing at `release.yml`.
    2. Claiming the new namespace on Open VSX and updating the `OVSX_PAT` secret.
    3. Updating `env.PUBLISHER` in [`.github/workflows/release.yml`](../.github/workflows/release.yml) and [`docs/publishing.md`](publishing.md).
    4. Publishing a final deprecation update on the old `clanker-controller.ai-chat-panel` listing directing users to uninstall it and install the new ID (keeping `DATA_FOLDER = 'clanker-controller-data'` ensures their chats carry over automatically; remind users not to keep both extensions installed at once because both register `aiChatPanel.*`).

---

## 2. `LEGAL-01` — German/EU & Provider Terms Gate

Detailed legal research, citations, and verification limits live in [docs/legal-launch-review.md](legal-launch-review.md) and [docs/compliance-eu.md](compliance-eu.md). Treat this section as the sign-off checklist separating completed engineering controls from decisions that require Alexander and qualified German/EU legal counsel.

### Already Verified in Source / Repository (Engineering Baseline)

| Control | Evidence in Repository | Status |
| --- | --- | --- |
| Local execution of unmodified official CLIs (`claude`, `codex`, `agy`, `copilot`, `grok`); user owns sign-in | `extensions/chat/lib/providers/`, `extensions/chat/lib/stream-engine.js` | Verified in source |
| Removed undocumented Claude OAuth token quota read & subscription-token bucket upload | Working tree verified in [legal-launch-review.md](legal-launch-review.md#provider-and-platform-terms) | Verified in source |
| Claude Code kept single-account (no multi-account rate-limit cycling) | `extensions/chat/lib/provider-accounts.js`, [capabilities.md](capabilities.md#providers-and-handoffs) | Verified in source |
| Root license is MPL-2.0 and copied into every packaged `.vsix` | [`LICENSE`](../LICENSE), `scripts/package-marketplace.mjs` | Verified in source |
| Self-hosted webfont SIL OFL notices checked in | `apps/site/public/fonts/bricolage-grotesque-OFL.txt`, `jetbrains-mono-OFL.txt` | Verified in source |
| Live website Impressum & Datenschutz URLs reachable | `https://clankercontroller.com/impressum/`, `https://clankercontroller.com/datenschutz/` (checked Dec 3, 2026) | Verified live (review content below) |
| Documented "What leaves your computer" data-flow table | [compliance-eu.md](compliance-eu.md#what-leaves-your-computer) | Verified in source |
| Default-on loop personal-data redaction (`aiChatPanel.complianceRedact`) and non-auto-fixing EU indicator scout (`aiChatPanel.complianceScout`) | `extensions/chat/lib/loop-compliance.js`, [compliance-eu.md](compliance-eu.md#loops) | Verified in source |
| Offline-first `clanker-ui` `map` block (zero external map tile fetches/tracking; external links honor `aiChatPanel.confirmExternalLinks`) | `extensions/chat/media/clanker-ui-blocks.js`, [intelligent-ui.md](intelligent-ui.md) | Verified in source |
| Client-side AES-256-GCM encryption + secret/PII scrubbing for chat sharing | `extensions/chat/lib/share-crypto.js`, `extensions/chat/lib/share-redact.js` | Verified in source |
| Explicit non-affiliation trademark notice | [`README.md`](../README.md#not-affiliated) | Verified in source |

### Requires Alexander / Legal Counsel Sign-Off Before Commercial V1

| Area | Required Sign-Off Action | Gate Severity | Reference |
| --- | --- | --- | --- |
| **Operator entity & DDG §5** | Confirm final legal entity (Einzelunternehmen / UG / GmbH), postal address, contact details, and VAT/tax registration; update `/impressum/` before commercial launch. | **Blocker (Commercial V1)** | [legal-launch-review.md](legal-launch-review.md#germany-and-eu-release-work) |
| **App privacy notice (GDPR Art. 13)** | Publish a dedicated app privacy notice (separate from the website policy) covering local storage, optional cloud routing/classification (Cloudflare/Groq), voice, Telegram, encrypted share worker (`clanker-share-worker`), and GitHub feedback; add plain-language in-product notices at each opt-in toggle. | **Blocker (V1)** | [legal-launch-review.md](legal-launch-review.md#germany-and-eu-release-work), [compliance-eu.md](compliance-eu.md#what-leaves-your-computer) |
| **Provider subscription-vs-API terms** | Confirm Anthropic Commercial Terms for Clanker's local CLI installer/wrapper and paid distribution before marketing Claude subscription plans as cleared for commercial V1; confirm OpenAI, Google Antigravity, GitHub Copilot, and xAI Grok terms for each distribution tier, and keep an end-user-billed API path available. | **Blocker (Commercial V1)** | [legal-launch-review.md](legal-launch-review.md#provider-and-platform-terms) |
| **Undocumented quota/auth readers & warm-ups** | Audit `antigravity-quota.js` (private language-server RPC fallback), `copilot-usage.js` (undocumented endpoint / ambient `gh` token fallback), Codex JWT plan-label reader, optional Google Cloud Codex warm-up token upload, and recurring early-window pings; replace with documented surfaces or disable before paid distribution. | **Blocker (Commercial V1)** | [legal-launch-review.md](legal-launch-review.md#provider-and-platform-terms) |
| **Cyber Resilience Act (CRA)** | Free non-commercial open-source exclusion ends on paid software or commercial services (Art. 14 reporting took effect Sep 11, 2026; full application Dec 11, 2027). Confirm scope with counsel and establish a vulnerability contact (`SECURITY.md`), incident process, SBOM/dependency inventory, support lifecycle, and signed updates. | **Blocker (Commercial V1)** | [legal-launch-review.md](legal-launch-review.md#germany-and-eu-release-work) |
| **Consumer sales, pricing & BFSG** | Before selling to consumers: verify total pricing, withdrawal flow (BGB §356), digital update duties (BGB §327), online cancellation mechanism (BGB §312k if recurring), and BFSG scope/microenterprise applicability. Do not claim WCAG/BFSG conformance without an audit (`A11Y-01`). | **Blocker (Paid B2C)** | [legal-launch-review.md](legal-launch-review.md#germany-and-eu-release-work) |
| **Optional telemetry (`TELEMETRY-01`) & TDDDG §25** | Keep any optional analytics/telemetry strictly off until prior opt-in consent, separate from upstream CLI telemetry, and verify network silence before consent and after withdrawal. | **Blocker if telemetry ships** | [legal-launch-review.md](legal-launch-review.md#germany-and-eu-release-work) |
| **Remote transport (Cloudflare Tunnel)** | Cloudflare marks Quick Tunnels for development/testing only; replace with an authenticated production transport before marketing remote control in V1. | **Blocker for remote V1** | [legal-launch-review.md](legal-launch-review.md#provider-and-platform-terms) |
| **Asset & third-party provenance** | Complete full audit of provider logos/icons, fonts, bundled vendor assets (PDF.js, OCCT WASM), and media rights independently of the non-affiliation disclaimer. | **Required before V1** | [legal-launch-review.md](legal-launch-review.md#provider-and-platform-terms) |
| **Voice recording & EU AI Act** | Confirm StGB §201 user notice for recording nonpublic speech in Germany (obvious indicator + permission reminder) and verify intended general coding/productivity scope remains outside EU AI Act Annex III (with clear AI vs human labeling under Art. 50). | **Required before V1** | [legal-launch-review.md](legal-launch-review.md#germany-and-eu-release-work) |

---

## 3. `STORE-01` — Storefront & Packaging Gate

### Manifest, Icon & Copy Audit

Audited against current repository manifests on disk (`extensions/chat/package.json`, `extensions/usage/package.json`, `extensions/theme/package.json`):

| Item | Current Value | Pre-V1 Check / Action |
| --- | --- | --- |
| Chat extension version | `0.5.3` (`extensions/chat/package.json`) | Bump to target release version across shipped manifests before tagging |
| Chat `description` | `"One chat for Claude Code, Codex, Gemini and GitHub Copilot in VS Code and Antigravity IDE."` | Update before V1 tag to include Grok and core V1 differentiators (Routines, Stage, inline visual blocks) within Marketplace's ~200-char sweet spot |
| Chat `keywords` & `categories` | 11 keywords (`claude`, `codex`, `gemini`, `antigravity`, `copilot`, `grok`, `ai`, `chat`, `agent`, `scheduler`, `usage`); categories `["AI", "Chat", "Other"]` | Verify keyword relevance for Routines, worktrees, and CAD/GitHub Stage (Marketplace caps keywords; keep concise) |
| Chat `icon` & `galleryBanner` | `media/icon.png` (256×256 RGBA PNG), banner `#000000` (`dark`) | Meets VS Code Marketplace (≥128×128 PNG, no SVG) and Open VSX requirements; re-render if `BRAND-01` updates the mark |
| Storefront README | Root [`README.md`](../README.md) copied & absolutised into staged `extensions/chat/README.md` by `scripts/package-marketplace.mjs` | Refreshed for post-v0.5.3 capabilities; verify all images remain PNG (Marketplace rejects SVG in READMEs) |
| Usage extension `homepage` | `extensions/usage/package.json` currently points to `.../tree/main/antigravity-usage-statusbar#readme` | **Fix before V1:** update to `.../tree/main/extensions/usage#readme` so the store link doesn't 404 |
| Usage extension ID split | Open VSX: `antigravity-usage-statusbar`; Marketplace: `clanker-usage-statusbar` (`--store marketplace`) | Already automated in `scripts/package-marketplace.mjs` and `.github/workflows/release.yml` |
| Activation events | `extensions/chat/package.json` uses `"*"` (`--allow-star-activation` passed in packager) | Allowed for V1 packaging; narrowing activation events remains a separate performance task |

### V1 Screenshot Shot-List & Dimensions

Capture all shots as **PNG** at 2× pixel density with synthetic/redacted demo data (zero personal file paths, tokens, or real customer repos). Check legibility downscaled to ~800 px wide (Marketplace content column width).

| # | Asset Path | Target Dimensions | What Must Be Shown | Current State |
| --- | --- | --- | --- | --- |
| 1 | `docs/images/hero.png` | `2560 × 800` (16:5 banner) | Final product name/mark + concise value prop on dark background | Refreshed 2026-12-10 (`2560 × 800`, five provider chips); re-render after `BRAND-01` |
| 2 | `docs/images/hero-chat.png` | `2000 × 1500`–`1760` | Narrow portrait rail (~440 px) showing usage rings, Dynamic Island composer, multi-provider turn handoff, and clean reply typography | Refreshed 2026-12-10 from the Atlas `active` screen (`1436 × 1430`): step checklists, four-prompt queue, usage rings and rail |
| 3 | `docs/images/swarm-routines.png` *(new)* | `1800 × 1200` | Parallel worktree Routine lanes + compact inline book-spline swarm card (5+ / 20+ agents with progress bar) alongside the Agents icon rail | **To capture** |
| 4 | `docs/images/stage-cad-github.png` *(new)* | `2400 × 1400` | Portrait chat rail on the right paired with `StageManager` in `ViewColumn.One` showing a live 3D CAD model (or split CAD + native GitHub Stage PR with "Quote in Clanker" pill) | **To capture** |
| 5 | `docs/images/clanker-ui-blocks.png` *(new)* | `1600 × 1200` | Inline `clanker-ui` blocks rendered in chat (`chart`, `plot` with live sliders, `metric`, and offline SVG `map`) | **To capture** |
| 6 | `docs/images/queue.png`, `settings-windows.png` | `1200–1400 px` wide | Queue with reset + clock scheduling and **Pause before** barrier; Settings tabs/icon rail; API Value & Usage History breakdown | Refreshed 2026-12-10 from the Atlas: `queue.png` (`1320 × 670`) replaces `scheduler.png`; `settings-windows.png` is current. `settings-api-value.png` was dropped because the Atlas has no usage data to show. Also added: `start`, `acp-agents`, `agents`, `media`, `share`, `find`, `manage`, `settings-accounts`, `settings-safety`, `settings-remote`. |
| 7 | `docs/images/cost.png` | `2560 × 1040` | Subscriptions vs API prices visual matching the real maintainer table in `README.md` | Existing (`2560 × 1040`); keep numbers in sync with `README.md` |

### Dry-Run `.vsix` Packaging & Verification Commands

Run packaging into a staging folder outside synced directories (`~/dev/...` or `/tmp/...`; `scripts/package-marketplace.mjs` refuses Nextcloud/OneDrive paths). Never pass `--target win32-x64` for universal releases so Linux users aren't hidden.

```bash
# 1. Pre-flight repo checks
npm run check
npm run typecheck
npm run sync:pdfjs -- --check

# 2. Dry-run Open VSX universal .vsix staging (chat + usage + theme)
node scripts/package-marketplace.mjs \
  --publisher clanker-controller \
  --store ovsx \
  --stage /tmp/clanker-publish-ovsx

# 3. Dry-run VS Code Marketplace staging (applies clanker-usage-statusbar rename)
node scripts/package-marketplace.mjs \
  --publisher clanker-controller \
  --store marketplace \
  --stage /tmp/clanker-publish-marketplace

# 4. Inspect packaged chat extension tree (must exclude test/, types/, .env*, *.vsix, dev scripts)
(cd /tmp/clanker-publish-marketplace/chat && npx --yes @vscode/vsce ls --tree)

# 5. Verify absolutised README links in the staged chat package
grep -E 'raw\.githubusercontent\.com|github\.com/Alexander-Ettl/Clanker-Controller' \
  /tmp/clanker-publish-marketplace/chat/README.md | head -n 20
```

When bundling static Rust binaries (`clanker-core` and `clankerd`), pass `--bin-dir <dir>` containing `manifest.json` and platform folders produced by `scripts/build-rust-core.mjs`; `package-marketplace.mjs` verifies checksums and Unix executable bits automatically.

### Final Release Cutover Checklist

- [ ] `BRAND-01`, `LEGAL-01`, and `STORE-01` sign-offs above completed.
- [ ] All shipped manifests bumped (`extensions/chat/package.json`, and `usage`/`theme` if changed) and matching git tag prepared.
- [ ] `npm run check`, `npm run typecheck`, `npm test`, and `cargo test --workspace --manifest-path core/Cargo.toml` green locally.
- [ ] Push `main` and wait for **CI** (`ci.yml`) to pass on both `ubuntu-latest` and `windows-latest`.
- [ ] Push tag `v<version>`, watch **Release** (`release.yml`) via `gh run watch <run-id>`, and confirm Open VSX, VS Code Marketplace, and the GitHub Release assets all succeeded before announcing V1.
