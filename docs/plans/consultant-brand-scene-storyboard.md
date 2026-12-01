# Fictional Scene Storyboard: The Consultant's 48-Hour Brand & Pitch

A complete end-to-end fictional scene showing a non-software-engineer using Clanker Controller as a multi-vendor creative and strategy workbench. Every beat maps to a real, shipped Clanker Controller capability.

## Cast & Fictional Brand

- **User:** Maya Lindholm, independent brand & go-to-market consultant (Munich).
- **Client:** A mid-sized European thermal-battery startup turning waste heat from industrial bakeries and breweries into local district heating.
- **Invented Brand:** **Kilnline** — *"Industrial waste heat, banked and delivered."*
- **Palette:** Furnace Charcoal (`#181A1F`), Kiln Brick (`#C84B31`), Warm Limestone (`#F3EFE6`), Brass Gauge (`#D4A359`).
- **Workspace:** Pinned project `kilnline-pitch/` containing `brief-notes.md`, `heat-recovery-audit.csv`, and output folders `brand/` and `deck/`.

---

## Storyboard (8 Beats)

### Beat 1 · Voice Brief to Brand Architecture
- **Action:** Maya opens a new chat pinned to `kilnline-pitch/`, holds **F9**, and dictates messy voice notes from her client site visit (mentioning `ORC turbine`, `MWh_th`, and `Fernwärme`).
- **Model:** **Claude Opus 5.5**
- **Output:** Claude proposes three naming territories, recommends **Kilnline**, defines four positioning pillars, and parses `heat-recovery-audit.csv` into an inline preview table showing payback economics.
- **Clanker Edge:** System-wide **F9 dictation** + **personal project dictionary** (spells niche industrial terms accurately on the first try) + **explicit project root** + **inline CSV table preview**.

### Beat 2 · Surgical Feedback Without Copy-Paste
- **Action:** Maya spots one sharp line buried in Claude's positioning table, highlights it, right-clicks **Answer**, and replies: *"Lead the whole pitch with this. Cut the generic sustainability clichés."*
- **Model:** **Claude Opus 5.5**
- **Output:** Tightened 1-page narrative arc and 8-slide outline tailored for municipal utility buyers.
- **Clanker Edge:** **Highlight → Answer** social-style quote-reply docked in the Dynamic Island bud above the composer (no re-explaining which paragraph you meant).

### Beat 3 · Logo Generation in the Same Chat (Cross-Vendor Handoff)
- **Action:** Maya switches the model picker to **GPT-6.1-Sol (Codex)** without opening a new chat and invokes **`$imagegen`** (listed in **Settings > Models > Skills**) to create four distinct logo directions for Kilnline.
- **Model:** **GPT-6.1-Sol (Codex)**
- **Output:** Codex receives Clanker's condensed handoff briefing of Claude's naming and color decisions automatically and outputs four raster logo studies (`kilnline-mark-01.png` through `04.png`). Maya clicks the first thumbnail and taps **→ → →** to inspect all four at full scale.
- **Clanker Edge:** **Zero-friction cross-vendor handoff** (Claude strategy → Codex image generation in one thread), **Skills overview** showing exact `$imagegen` syntax, and **full-scale ← / → attachment gallery** without leaving chat.

### Beat 4 · 4-Second Visual Markup on the Logo
- **Action:** Mark #3 (a geometric brick-arch `K`) is 90% there, but the crossbar looks too spindly and the wordmark sits too tight. Maya clicks the **Pen** icon right inside the image preview, circles the thin crossbar in red, draws a spacing arrow beneath the wordmark, types `"thicker arch · warm brick #C84B31"`, and hits **Done**.
- **Model:** **GPT-6.1-Sol (Codex)**
- **Output:** Clanker automatically attaches `kilnline-mark-03-edited.png` alongside the untouched original path and exact `%` bounding-box coordinates. Codex returns the tightened `kilnline-logo-v2.png`, monochrome lockups (`kilnline-lockup-dark.svg`, `kilnline-lockup-light.svg`), and a tightly cropped before/after visual diff.
- **Clanker Edge:** **In-chat image markup round-trip** (`-edited.png` + original + `%` coords) + **shared Clanker system prompt** (automatically prompts tightly cropped inline screenshots for visual changes).

### Beat 5 · Building the Deck + Queuing Ahead Around Quota
- **Action:** Maya switches to **Claude Sonnet 5.5** to generate the 8-slide presentation (`deck/kilnline-pitch.html`) combining the Kilnline lockups and real figures from `heat-recovery-audit.csv`. While Claude builds the deck, Maya queues three follow-up turns behind the running turn:
  1. Export print-ready `deck/kilnline-pitch.pdf` and verify slide margins.
  2. Run a skeptical municipal-CFO stress-test on Slide 05's payback math.
  3. Draft the client handoff email and a Thursday 10:00 review invite.
  Noticing Claude's **usage ring** at 14% while Antigravity sits at 86%, Maya clicks **Change model** on queued Turn #2 and routes the CFO audit to **Gemini 4 Hydrogen**.
- **Models:** **Claude Sonnet 5.5** → **Gemini 4 Hydrogen**
- **Clanker Edge:** **Dynamic Island turn queue** (work ahead while a turn streams), **live per-provider usage rings**, and **per-queued-turn model switching** without interrupting the active run.

### Beat 6 · Live Browser Preview, Quick Edit & Safe Rollback
- **Action:** Maya left-clicks `deck/kilnline-pitch.html` in the reply to open the live deck in her browser, right-clicks the same link and chooses **Edit** to fine-tune one subtitle directly in VS Code, then asks Claude to try an experimental full-bleed dark layout on Slide 06. The experiment feels heavy, so she hits **Undo turn** to revert only Slide 06 cleanly.
- **Output:** Final `deck/kilnline-pitch.pdf` previews inline in the chat lightbox.
- **Clanker Edge:** **Left-click browser preview + right-click Edit in VS Code** for HTML files, **one-click Undo turn** (`git stash create` per turn), and **inline PDF viewer**.

### Beat 7 · Instant Retrieval & Client Handoff
- **Action:** Ready to ship, Maya presses **Ctrl+F** and searches `.svg` to grab the exact dark lockup badge from Turn 4 (jumping directly into the collapsed tool step). In Turn 8's reply, she clicks the client's email address to open a pre-addressed mail draft and clicks `kilnline-pitch-review.ics` to add the review session to her calendar.
- **Clanker Edge:** **Find in Chat (`Ctrl+F`)** matching file badges, link targets, and collapsed tool outputs + **clickable `mailto:` email drafts and `.ics` calendar invites**.

### Beat 8 · Partner Review Mode & Economics
- **Action:** Maya's managing partner walks over to walk through the story. She drags the right-rail **Detail Slider** down to **Level 1 (Minimal)** — all thoughts, shell commands, and diffs vanish in under 1 ms, leaving only clean narrative copy, the Kilnline logo progression, and the embedded PDF. Later, **Settings > General > API value** shows ~$38 of multi-vendor work completed across Claude, Codex, and Gemini at $0 extra beyond flat subscriptions.
- **Clanker Edge:** **5-level live detail cutoff** (clean presentation mode in one drag) + **API value meter** showing flat-rate subscription leverage.

---

## Visual Assets Needed When We Build This Scene

1. **Logo exploration grid** (`kilnline-mark-01..04.png`, generated with Codex `$imagegen`): four clean industrial-brand marks on light/dark backgrounds.
2. **Marked-up logo feedback shot** (`kilnline-mark-03-edited.png`): red circle on the thin crossbar + spacing arrow + short callout label over Mark #3.
3. **Final refined lockup** (`kilnline-logo-v2.png` + `kilnline-lockup-dark.svg`): crisp Kilnline arch mark + geometric wordmark in Furnace Charcoal & Kiln Brick.
4. **Hero slide preview** (`kilnline-deck-slide.png`): clean 16:9 Kilnline pitch slide showing the brand mark, headline, and brewery heat-recovery chart.
5. **Staged UI capture or interactive scene data** (`scenario` JSON or Atlas / Proposal deck integration, depending on target surface).
