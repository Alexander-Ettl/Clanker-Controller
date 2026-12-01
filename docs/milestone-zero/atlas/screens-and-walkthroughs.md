# Compare chat screens and walkthroughs

Run `npm run ui:atlas`, open the local address it prints and select **Walkthrough**. Both panes show the same scripted chat. **Today (v0.2)** uses Clanker's chat renderer with fixture data. **Target (v0.3)** shows the proposed interface. [Screen definitions](../../../tools/ui-atlas/index.html#L485-L508) · [Frame selection](../../../tools/ui-atlas/index.html#L563-L575)

Open **Screens** to try a single interaction. On a narrow screen, switch between **Today** and **Target** above the preview. Each screen’s **Workflow guide** links to the matching field guide.

## Build a radio

Follow the ten-turn radio chat from an industrial design sketch to a board layout, enclosure, firmware and wake-up chime. Select **Explore design stages** to change the finish, inspect the PCB, orbit the enclosure, review firmware or trim the chime. Scroll through the chat to the PCB drawing or enclosure file to load its CAD preview. The browser fixture checks DXF, OBJ, STL and STEP previews in both panes. [Radio walkthrough checks](../../../ai-chat-panel/test/atlas-stories.mjs#L49-L100)

## Consultant brief

Select **Consultant brief** to follow a six-turn office workflow with pricing research, a financial workbook, a document redline and a presentation. The shared scenario supplies the conversation and example deliverables to both layouts. [Scenario descriptions](../../../tools/ui-atlas/index.html#L495-L498) · [Consultant fixture](../../../tools/ui-atlas/scenarios/consultant.json#L1-L38)

## Check that v0.3 keeps every v0.2 feature

The **Target (v0.3)** pane carries each Today feature. **Settings** has all eight tabs, including **Skills** and **Developer** (agent terminal, settings file, and **Reset & repair** with the same confirm and backup). Favorite models open reasoning, permissions and instructions. The composer has Plan mode, the Auto router uses the Prism mark, a signed-out Copilot offers sign-in from the model menu, and **Ask** permissions show an approval row. A change of agent shows a hand-off line, and **Media and files** opens a `.md` file formatted with a Source toggle.

## Inspect one control

Use **Style guide** to compare Ink and Paper colors, typography and component examples. The version selector can show either design on its own. For a control that operates a paired editor chat, use [Live Composer in Compare](../providers/composer-capabilities.md#use-live-compare). [Style guide controls](../../../tools/ui-atlas/index.html#L334-L367)
