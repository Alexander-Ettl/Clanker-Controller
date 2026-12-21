# Atlas design variants

One design = one file. Resolve the requested call signs together with `node scripts/atlas-callsigns.mts "Alpha 1, Echo 1"`. Use the printed component ID, e.g. `composer-empty`. Give each agent a unique short slug such as `iris-frost`. Add only `apps/atlas/variants/<component-id>/<slug>.css` **or** `<slug>.html`. Use lowercase letters, digits and hyphens. No registry, generated files or product edits.

- **CSS** is cheapest. Target `[data-atlas-target]` and its children inside the real specimen. Use `.vscode-light [data-atlas-target]` for light mode. See `composer-empty/frost.css`.
- **HTML** is a static fragment with inline styles for a new layout. Match the specimen's content and visible actions. Use normal flow, fluid width and intrinsic height. Atlas supplies 12px padding, system type and `html[data-theme=light]`. Inline SVG works. No scripts, external dependencies or real data. See `quota-antigravity/hourglass.html`.

In a coordinated redesign round, your brief and `../redesign/README.md` set the `fb-`/`mono-`/`v1-`/`x-` filename prefixes; the same filename in every member's folder makes a family-wide direction that the cluster header switches at once. Run `node scripts/atlas-variants.mts` to validate names and list numbers. Numbers follow filename order within each card. Keep filenames stable for favorites. Preview via `npm run ui:atlas` → `/atlas/#style` → Components with variants. Reload after edits. Check both themes. Agents in separate worktrees must bring their files into the same checkout before publishing.

The coordinator runs `npm run test:atlas` and `node extensions/chat/test/atlas-variants.mts` once for the batch. Only on a deployment request, run `npm run sync:dashboard -- --deploy` from that checkout. This publishes the dashboard including all variant sources. To retire a draft remove its file. Starred choices never change the product.

To capture each draft in both themes, set `ATLAS_EVIDENCE_OUT=out/ui-review/atlas-variants` when running the variant test.
