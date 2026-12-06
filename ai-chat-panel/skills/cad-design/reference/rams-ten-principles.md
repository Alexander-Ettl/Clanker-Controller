# Dieter Rams' ten principles of good design, as CAD rules

The principles are Dieter Rams' (Braun, Vitsoe). This file paraphrases them and turns each into something you can build and check in a model. His own wording: https://www.vitsoe.com/gb/about/good-design

| # | Principle (paraphrased) | What to do in the model | How to check it |
|---|---|---|---|
| 1 | **Innovative**: new where new helps, not novelty | Ask what the brief needs that existing products do badly (fewer parts, one-handed use, tool-free service). Spend the novelty there. | Name the one improvement over the obvious design in the brief. If you cannot, the design is a copy; that is acceptable but say so. |
| 2 | **Useful**: serves the primary action, ignores the rest | Size the object around the hand and the task (`ergonomics.md`). Put the primary control where the hand already rests. Drop features the brief does not need. | List the primary action. Trace the hand path through the model: grip, press, release. Every control must be reachable in that path. |
| 3 | **Aesthetic**: beauty comes from order and finish | One radius family, one gap width, aligned edges and centres, proportions from a simple ratio (1:1, 1:2, 2:3, golden is optional). | Front and top views: do lines align across features? Count distinct radii (aim 3 or fewer) and gap widths (1). |
| 4 | **Understandable**: the object explains itself | Controls look like what they do: a pressable surface is recessed or raised and sized for a finger; a rotating one has a visible grip; a lid has a visible parting line and a thumb notch. Use mapping (control position matches effect) and constraint (a wrong assembly is physically impossible). | Show the render to someone who has not seen the brief: can they say how to use it? State the answer in the scorecard. |
| 5 | **Unobtrusive**: a tool, not decoration | Neutral surfaces, calm silhouette, no logos larger than needed, no styling lines without function. Let the material and one hero feature speak. | Squint test: at thumbnail size the object reads as one calm shape plus one accent. |
| 6 | **Honest**: does not pretend | No fake screws, fake vents or fake seams. Show the real joint. Do not imply capability (a button that does nothing) or strength (thin walls styled as solid). Surface finish matches the process (printed layers, machined faces). | Every visible feature maps to a function, joint, or process need. List any that do not and remove them. |
| 7 | **Long-lasting**: avoids fashion and wear | Timeless forms, generous radii on wear points, replaceable wear parts, fasteners that can be serviced, no thin tabs that snap in the first year, UV and moisture suited to the material. | Check thin features (< 1.2 mm in FDM, < wall in molding) and repeated-load snaps; use fillets at every snap root. |
| 8 | **Thorough down to the last detail**: nothing arbitrary | Every dimension is a named parameter with a reason. Chamfers or radii on every edge a user sees or feels. Clearances, drafts, text depth, screw heads, cable exits all designed. | `design_audit`/parameter review: no magic numbers. Zoom render on edges and corners: any raw sharp edge or accidental sliver is a defect. |
| 9 | **Environmentally friendly**: less material, longer life, repairable | Fewer parts and fasteners, one material per assembly where possible, uniform walls, no unnecessary mass, disassembly without destruction. | Report mass or volume and part count. Offer the lightest variant that still passes the strength and feel needs. |
| 10 | **As little design as possible**: back to purity and simplicity | Remove, then remove again. Merge parts. Prefer one gesture to three. | Delete each feature in turn mentally: if nothing is lost, delete it in the model. |

## Applying them in order

1 to 3 set the idea and the look; 4 to 6 decide whether it works for a person; 7 to 9 decide whether it should exist and last; 10 is the pass at the end that deletes. Principle 8 is where most AI models fail: it is checked with the camera close to the surface, not at arm's length.

## Scoring (used by `design-review.md`)

- **2** the model demonstrably meets it, with evidence you can point to.
- **1** partly: a known gap, or evidence missing.
- **0** it fails, or you did not check.
