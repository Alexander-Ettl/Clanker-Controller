# Ergonomics and intuitive use

Rules of thumb for adult users. They are starting points, not standards. For anything medical, safety-critical or sold, check the target population against ISO 7250, DIN 33402 or an anthropometric database (for example the CAESAR or ANSUR data sets) and test with a physical prototype.

## Dimensions (mm, adult range, approximate)

| Item | Value |
|---|---|
| Fingertip pad width | 10 to 14 |
| Index finger width | 16 to 20 |
| Thumb width | 18 to 24 |
| Pushbutton, finger-operated | 10 to 15 across; 12 minimum if used without looking |
| Spacing between adjacent buttons (edge to edge) | 6 to 10; wider for gloves |
| Touch target on a screen | 9 to 10 mm minimum, 7 mm absolute floor |
| Button travel | 0.5 to 2 mm for tactile switches; bigger for deliberate actions |
| Power-grip handle diameter | 30 to 45 |
| Precision-grip handle (pen, tool tip) | 8 to 15 |
| Handle length | at least 100 (palm width about 80 to 95), 120 to 130 with gloves |
| Finger clearance behind a handle | 25 minimum |
| Knob diameter, fingertip rotation | 15 to 30; add knurl or fins above 25 |
| Slot for fingers to lift a lid | 15 wide, 10 deep minimum |
| Reach with the thumb while gripping | about 55 from the grip centre |

## Intuitive-use rules (Rams 4)

1. **Affordance:** shape tells the action. Pressable is a pad; pullable is a loop or lip; turnable is a cylinder with grip; slidable is a rail.
2. **Signifier:** the most important control is the largest, in the strongest position, with the accent colour. Secondary controls are smaller and quieter.
3. **Mapping:** control layout follows the layout of what it controls (left control moves left, up is up, clockwise is more).
4. **Feedback:** every action has a response you can feel or see: detent, click, light, sound. In CAD: leave room for the click (tactile switch plunger travel), a light pipe, a speaker port.
5. **Constraint (poka-yoke):** wrong assembly is impossible. Asymmetric keying on connectors, boards and covers; one orientation only.
6. **Consistency:** the same gesture does the same thing everywhere; the same height for all buttons unless a difference means something.
7. **Reach and approach:** the hand must be able to get a tool or finger to every control and every screw. Check with a swept cylinder (Ø8 for a finger, Ø6 for a screwdriver) in CAD along the real approach path.
8. **Stability under use:** pressing a button must not tip or slide the product. Compute the base width against the push force line.
9. **Left and right hand:** unless the brief says otherwise, centre the primary control or make the product usable both ways.
10. **Forgiveness:** a wrong action is recoverable. Guard dangerous controls with recess or a cover, not just a label.

## Quick checks to run in the model

- Place a Ø18 mm cylinder (finger) on each control; it must touch only that control.
- Place a 95 mm wide block (palm) and a Ø35 cylinder (grip) where the hand holds the product; nothing sharp or protruding in that region.
- Check every cut-out the user must see into or reach into at the brief's viewing angle.
- For wearable or handheld products compute the mass and the centre of mass; the CoM should be inside the grip span.
