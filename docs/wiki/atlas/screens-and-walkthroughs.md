# Atlas screens and walkthroughs

Run `npm run ui:atlas` and open the local address it prints. Atlas loads the extension’s chat renderer with sample conversations and makes no model calls. Pick a screen in the list, press the arrow keys to step through them, or press **T** to switch between the dark and light theme. **Open alone** loads the same screen in its own tab. [Screen definitions](../../../apps/atlas/atlas-app.ts#L65-L105) · [Screen selection](../../../apps/atlas/atlas-app.ts#L235-L272)

Each screen has a **Workflow guide** link to the matching chapter of this guide. The pages along the top are **Screens**, **Standalone app**, **Films**, **In other apps**, **Walkthrough**, **Style guide**, **Dot matrix**, **Context**, **Compare** and **Auto routing**.

## Standalone app & Films

**Standalone app** holds ten static versions of a possible widescreen app (Version 1 and Version 2), all showing the same ten moments with the same invented project. **All side by side** compares one moment across versions; click one to step inside and use its own links. Left and Right change the moment, Up and Down the version, **V** switches v1/v2, **F** switches to the narrated **Films** walkthrough (40 customer scenarios across all 10 concepts), and **T** flips the theme. Star the screens you like and use **Copy picks** to hand the list to an agent. These are design studies, not features. [How they are made](../../../apps/atlas/standalone/README.md#L1-L20)

## Screens

**Screens** lists one interaction per entry: starting a chat, an active chat, the running command pill with pulsating tool icon and dual timers, the composer, media and files, Find in chat, agents, **Unified ACP v1 providers**, **Safety, keys & Secret Drop**, loops, voice, chats and folders, chat share and redaction review, knowledge bases and team skills, **Remote computers & cloud**, Settings, and Reset and repair.

On desktop, the guide and screen list share the left column. Drag either edge of the chat to resize it. The opposite edge moves by the same amount, keeping the chat centered in the remaining space. The width in pixels appears at the top. Your width carries over when you switch screens. Double-click an edge to reset it.

With an edge focused, use Left or Right to adjust the width by 10 pixels, or hold Shift for one pixel. Home selects the minimum width, End the maximum and Enter the default.

On phones, tap the screen name at the top to open navigation, theme controls and the workflow guide. The preview fills the width and uses larger chat text. Opening and closing the menu keeps the current chat in place.

Choose **Dictation with reduced effects** to see how dictation signals microphone input when **Reduce visual effects** is on. The screen shows a steady **Listening…** label and an input-level indicator with simulated input. Press the microphone button to see **Transcribing…**, then press it again after processing finishes to restart the demo. [Recording feedback](../voice/dictation-and-recovery.md#recording-feedback)

## Build a radio

Follow the ten-turn radio chat from an industrial design sketch to a board layout, enclosure, firmware and wake-up chime. Select **Explore design stages** to change the finish, inspect the PCB, orbit the enclosure, review firmware or trim the chime. Scroll the chat to the PCB drawing or enclosure file to load its CAD preview. The browser fixture checks DXF, OBJ, STL and STEP previews, the OBJ part list and the **+** and model menus. [Radio walkthrough checks](../../../extensions/chat/test/atlas-stories.mts#L49-L124)

## Consultant brief

Select **Consultant brief** to follow a six-turn office workflow with pricing research, a financial workbook, a document redline and a presentation. The scenario supplies the conversation and example deliverables. [Scenario descriptions](../../../apps/atlas/atlas-app.ts#L78-L81) · [Consultant fixture](../../../apps/atlas/scenarios/consultant.json#L1-L38)

## Compare and inspect

**In other apps** shows Clanker beside Blender, Onshape and Ableton Live. **Highlight Clanker additions** outlines what Clanker adds, and holding Space shows the original screenshot. **Compare** lists provider capabilities and how Clanker covers each workflow. **Auto routing** is the flowchart for how Auto picks a model. For a control that operates a paired editor chat, use [Live Composer in Compare](../providers/composer-capabilities.md#use-live-compare).

Open the [Style guide](/atlas/#style) for the palette and a view-only map of component states. Use the map to compare appearances, then use **Screens** to follow a workflow. [How to compare components, including quota and retry cards](visual-baseline.md#review-a-component)

Open [Dot matrix](/atlas/#dot-matrix) to experiment with all 44 activity and UI glyphs across three animation families: the shipped sparse `<dot-matrix>` CSS set (**Current**), fixed LED pixel grids (**Static Matrix**), and free-flying dots (**Kinetic Fluid**). Click any glyph to morph the live status-line workbench, adjust playback speed or 1× preview size (14 / 16 / 20 px), toggle the LED grid backplate, or preview reduced motion. The same three families also live in the Component Map as **Dot matrix families** (`Uniform 1`–`Uniform 6`). [Dot matrix catalog](../../../apps/atlas/dot-matrix-catalog.ts#L1-L95) · [Dot matrix lab page](../../../apps/atlas/dot-matrix-page.ts#L1-L90) · [Browser check](../../../extensions/chat/test/atlas-dot-matrix.mts#L1-L95)

Open [Context](/atlas/#context) to audit every agent guidance note, local MCP tool schema, and bundled or module skill Clanker hands to agents, with live character/token totals, a multi-turn session tax simulator, verbatim text disclosures, and the prioritized compaction plan. [Agent guidance and skills](../providers/agent-context-and-skills.md) · [Inventory generator](../../../scripts/atlas-agent-context.mts#L1-L110)

## Feature coverage

The frame and the extension share one renderer, so every screen follows what the product does. **Settings** has all of its tabs in a responsive left icon rail, including **Accounts** (unified searchable CLI + **OpenCode** + 32 ACP v1 presets with individual `via OpenCode` model discovery and usage/quota telemetry), **Safety & Privacy** (**Secret Drop** OS keychain vault + audit log, and **Secure Text Transfer** public-key recipient directory, one-time X25519 keypair generator, and in-memory `.age` decryptor), **Models**, **Skills**, **Knowledge** (with team skills trust review), **Typing** (with the master Suggestions switch), **Voice** (with live mic loopback test), **Usage History** (30+ project distribution charts), **Remote** (SSH computers with OS tiles, skill sync, Slack/Teams and Local Remote Gateway QR pairing), **Sidebar** and **Developer** (agent terminal, settings file, and **Reset & repair** with a confirm and a backup). Favorite models open reasoning, permissions and instructions. The composer has Plan mode, `#postTurnPill`, and active editor file icons (`workbench.iconTheme`); the Auto router uses the Prism mark; **Active chat** shows inline click-to-collapse thought cards and the calm breathing active checklist ring; **Managing agents** shows the top-right Agents rail with inline parallel agent/Council splines, human-readable `send_message` role labels, inline subagent error notices, and narrow-width vertical icon rail; **Share and import chat** previews highlighted redactions; **Running command pill** shows the frosted tool pill with dual timers; and **Media and files** opens `.md` files formatted with a **Source** toggle and 3D previews with per-style Isometric/Perspective projection.
