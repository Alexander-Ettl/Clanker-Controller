---
name: clanker-ui
description: Design, implement, or visually verify Clanker Controller's chat panel and Settings using the current compact Clanker visual style and the real webview harness.
metadata:
  author: Alexander Ettl
---

# Clanker Controller UI

Work from the repository root. Start with the current renderer and a matching fixture. The Atlas shows the same renderer, so use it to check workflow coverage rather than as a separate design target.

## Design direction

- **Take out structure before shrinking type.** Start with flat, aligned rows on the parent surface. Use spacing, type weight and indentation for hierarchy. Remove repeated headings, decorative badges, redundant wrappers and outer padding before tightening gaps within a control. Give a container a job such as grouping controls, framing expanded output or separating a floating interaction.
- **Keep the established character.** Reuse the current IDE palette, typography, tokens, icons, radii and native-sized controls. Use the existing accent for selection, state and primary actions. In a dense view, keep labels readable and pointer and keyboard targets usable. Preserve focus, errors, approval states and access to collapsed details.
- **Give Liquid Glass a specific job.** Preserve the established treatment on floating controls where it communicates depth or shows what an interaction belongs to, especially the composer and its attached menus. Use quiet, mostly solid Settings surfaces and flat transcript rows. Avoid adding glass, blur, glow, or a shadow merely to make ordinary content look like a component. An expanded tool output can use one recessed surface without enclosing the entire step in a card.
- **Keep motion tied to interaction.** Reuse the composer’s shared silhouettes, layering and transitions when changing an attached menu or dock. Respect the shared reduced-effects policy for custom JavaScript motion. Other rendering paths should keep the same information and affordances on solid surfaces.

## Work and verify

- Find the affected component under `ai-chat-panel/media/` and reuse its patterns. Read the [composer spec](../../../docs/dynamic-island-composer-spec.md) for floating surfaces, stacking and the reduced-effects policy. For a broad redesign, use the [Atlas walkthroughs](../../../docs/milestone-zero/atlas/screens-and-walkthroughs.md) to check workflow coverage against the live app.
- Compare the same state and size before and after. Run the relevant scenario from `ai-chat-panel/test/ui-tester/scenarios.mjs` with `npm run test:ui -- --only=<scenario> --out=out/ui-review` (`npm.cmd` on Windows). Use focused fixtures such as `flat-steps.mjs` for repeated transcript rows. These render the actual webview against a fake host without model calls.
- Read the report and inspect saved crops directly. Check desktop and constrained widths, dark and light themes, and reduced effects when changing visuals or motion. Exercise open and collapsed states and keyboard or pointer behavior as relevant. Keep existing baselines during review, and distinguish browser evidence from installed-editor behavior. Report actual failures and attach a tight crop of the changed surface.
