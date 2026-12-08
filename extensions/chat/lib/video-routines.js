'use strict';

// Built-in Slice 3 Multi-Model Video Routine templates (Markdown Routine IR v1).
// Exploits Clanker's cross-vendor advantage:
// - Gemini: shot-logging & visual QA (opt-in 540p proxy watching or contact-sheet + transcript fallback)
// - Claude / Codex: deterministic FFmpeg / Remotion / OpenTimelineIO (.otio) authoring & caption polish
// - Read-only CLANKER_MEDIA_DIR injected into lane env so parallel worktrees never duplicate multi-GB footage

const fs = require('node:fs');
const path = require('node:path');

const VIDEO_ROUTINE_TEMPLATES = Object.freeze([
  {
    id: 'video-rough-cut',
    filename: 'video-rough-cut.md',
    title: 'Rough Cut from Raw Bin',
    summary: 'Narration-first rough cut: Gemini shot log → parallel FFmpeg/OTIO cut & captions/audio lanes → validation + Gemini visual QA gate.',
    markdown: `---
title: Rough Cut from Raw Bin
maxParallel: 3
---

## [turn] plan: Narration-First Plan & Shot Log
> model: gemini:gemini-4-neon-high
> write: false

Inspect the project Media Bin manifest at \`$CLANKER_MEDIA_MANIFEST\` (source footage is read-only under \`$CLANKER_MEDIA_DIR\`) and \`VIDEO_HARNESS.md\` if present.
1. Read cached word-level transcripts and run \`clanker-preview video inspect\` / \`clanker-preview video sheet\` on registered clips (or watch 540p proxies if opted in).
2. Write a **narration-first script** and structured \`shots.json\` mapping each beat to exact source clip IDs and \`[start, end]\` timecodes.
3. Never modify or copy raw footage into git.

## [split] edit: Parallel Cut, Motion Graphics & Captions
> maxParallel: 2

### cut: Rough Cut & OTIO Assembly
> model: claude:claude-opus-5-5-high
> allow: renders/, timelines/, scripts/

Using \`shots.json\`, \`VIDEO_HARNESS.md\`, and read-only media in \`$CLANKER_MEDIA_DIR\`:
- Build a deterministic FFmpeg cut script and an OpenTimelineIO (\`timelines/rough-cut.otio\`) timeline using rational timestamps (VFR-safe).
- Render \`renders/rough-cut.mp4\` from source originals without touching raw files.

### audio_captions: Word Captions & Audio Polish
> model: codex:gpt-6.2-sol-high
> allow: captions/, renders/, scripts/

From the word-level transcripts referenced in \`$CLANKER_MEDIA_MANIFEST\`:
- Generate clean word-timed \`captions/rough-cut.srt\` matching the cut ranges in \`shots.json\`.
- Produce a loudness-normalized (\`-14 LUFS\`, \`-1.0 dBTP\`) audio polish filter graph ready for final muxing.

## [merge] assemble: Assemble Final Preview Cut
Merge both lanes cleanly, mux the polished audio + optional captions into \`renders/final-preview.mp4\`, and verify \`timelines/rough-cut.otio\` media links.

## [gate] verify: Deterministic Video Validation & Contact Sheet
> cmd: clanker-preview video validate renders/final-preview.mp4 --max-black 1.5 --target-lufs -14 --json
> cmd: clanker-preview video sheet renders/final-preview.mp4 --cols 4 --rows 3 --out renders/qa-sheet.png

## [turn] qa: Bounded Visual QA Critique
> model: gemini:gemini-4-neon-high
> write: false

Inspect \`renders/qa-sheet.png\` and the validation output against \`VIDEO_HARNESS.md\`.
Check for caption clipping, awkward jump cuts, framing issues, or black frames. Either approve for export or output exact \`@tc\` fix instructions for one bounded repair pass.
`,
  },
  {
    id: 'video-remotion-demo',
    filename: 'video-remotion-demo.md',
    title: 'Remotion Product Demo',
    summary: 'Storyboard → parallel Remotion TSX scenes & voiceover/SFX → Studio live preview, render, QA contact sheet, and .otio handoff.',
    markdown: `---
title: Remotion Product Demo
maxParallel: 2
---

## [turn] storyboard: Script & Scene Storyboard
> model: claude:claude-opus-5-5-high
> write: false

Read \`VIDEO_HARNESS.md\` and any clips in \`$CLANKER_MEDIA_MANIFEST\`. Draft a tight 30–60s scene-by-scene storyboard with exact durations, copy, motion beats, and audio cues.

## [split] build: Parallel Remotion Scenes & Voiceover
> maxParallel: 2

### scenes: Remotion TSX Composition
> model: claude:claude-opus-5-5-high
> allow: src/, remotion/, public/

Build the Remotion composition following Remotion Agent Skills best practices. Keep programmatic overlays cleanly layered for \`v4.0.544+\` OpenTimelineIO export.

### voice_sfx: Voiceover, Captions & Audio Bed
> model: codex:gpt-6.2-sol-high
> allow: public/audio/, captions/, scripts/

Prepare timed voiceover / ElevenLabs script cues (if opted in), normalized audio bed (\`-14 LUFS\`), and synchronized word captions.

## [merge] render: Merge, Preview & Export OTIO
Integrate the audio/captions into the Remotion composition, open Remotion Studio via \`clanker-ctl preview open\`, render \`renders/product-demo.mp4\`, and export an editable \`.otio\` bundle.

## [gate] verify: Validate Render & Contact Sheet
> cmd: clanker-preview video validate renders/product-demo.mp4 --max-black 1.5 --target-lufs -14 --json
> cmd: clanker-preview video sheet renders/product-demo.mp4 --cols 4 --rows 3 --out renders/demo-sheet.png

## [turn] qa: Visual Polish Review
> model: gemini:gemini-4-neon-high
> write: false

Inspect \`renders/demo-sheet.png\` for typography hierarchy, safe-zone margins, pacing, and contrast. Report any exact frame/timecode fixes needed before publishing.
`,
  },
  {
    id: 'video-shorts-repurposer',
    filename: 'video-shorts-repurposer.md',
    title: 'Shorts Repurposer (9:16)',
    summary: 'Extract best soundbites from long-form bin → parallel 9:16 vertical reframe & burned-in word captions → validate + A/B diff strip.',
    markdown: `---
title: Shorts Repurposer (9:16)
maxParallel: 2
---

## [turn] selects: Highlight Selects from Transcript
> model: gemini:gemini-4-neon-high
> write: false

Read word-level transcripts in \`$CLANKER_MEDIA_MANIFEST\` and identify the top 1–3 high-retention 20–45s hooks with exact \`[start, end]\` timecodes and framing notes.

## [split] reframe: Parallel 9:16 Reframe & Captions
> maxParallel: 2

### vertical: 9:16 Subject-Tracked Reframe
> model: claude:claude-opus-5-5-high
> allow: renders/, scripts/

Crop and reframe the selected ranges from read-only \`$CLANKER_MEDIA_DIR\` to \`1080x1920\` (9:16) with smooth subject centering and write \`renders/short-reframed.mp4\`.

### captions: Word-Level Highlight Captions
> model: codex:gpt-6.2-sol-high
> allow: captions/, scripts/

Generate punchy word-level ASS/SRT captions keeping all text strictly inside the 9:16 vertical safe zone (avoiding bottom 20% and right-edge UI overlays).

## [merge] finish: Burn Captions & Normalize Loudness
Mux the 9:16 vertical cut, captions, and \`-14 LUFS\` audio polish into \`renders/short-final.mp4\`.

## [gate] verify: Validate Short & Diff Strip
> cmd: clanker-preview video validate renders/short-final.mp4 --max-black 1.0 --target-lufs -14 --json
> cmd: clanker-preview video diff renders/short-reframed.mp4 renders/short-final.mp4 --samples 4 --out renders/short-diff.png
`,
  },
]);

function installVideoRoutineTemplate(workspaceDir, templateId, { overwrite = false } = {}) {
  const tpl = VIDEO_ROUTINE_TEMPLATES.find((t) => t.id === templateId);
  if (!tpl) throw new Error(`Unknown video routine template "${templateId}".`);
  if (!workspaceDir) throw new Error('Open a project folder first to install a routine template.');
  const dir = path.join(workspaceDir, '.clanker', 'routines');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, tpl.filename);
  if (!overwrite && fs.existsSync(target)) return { created: false, existed: true, path: target, template: tpl };
  fs.writeFileSync(target, tpl.markdown, 'utf8');
  return { created: true, existed: false, path: target, template: tpl };
}

module.exports = { VIDEO_ROUTINE_TEMPLATES, installVideoRoutineTemplate };
