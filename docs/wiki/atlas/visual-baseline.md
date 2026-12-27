# Atlas visual baseline

The local Atlas shows the public checkout’s chat renderer using invented examples. Use it to compare the same screen in dark and light without changing the product.

## Review a component

Say the highlighted word and number before each change. For example, “Alpha seven, make Retry wider. Echo one, give the empty composer more space.” Each card and icon has a unique call sign. The jump list shows the signs beside the component names.

To find all the targets in a transcript, run `node scripts/atlas-callsigns.mts "Alpha seven, Echo 1, Acorn four"` from the repository root. The results follow speaking order. Keep card references in `apps/atlas/component-specimens.ts` when reorganizing the map. In `apps/atlas/icon-callsigns.json`, each row starts with the icon family followed by slots 1 through 9. Append new names or start a new word. Leave an empty string in a retired slot.

Open the [Style guide](/atlas/#style). Start with the palette and design principles, then move around the component map. The map is a review surface, not an editor: moving the view does not move components. **Original** shows the current interface. Under **Components with variants** in the jump list, use a card’s arrows to cycle through the original and numbered proposals. Left and right keys also cycle when a design control has focus.

Press and hold **Hold for original** on a card to compare it with the current interface. Use **Hold for originals** beside the family arrows to compare the whole family. Release to restore each card’s selection, including any you changed individually. With either button focused, hold Space or Enter to compare.

Star one choice per card, including the original. Star it again to clear it. Reloading restores favorites in this browser on this site. **Favorites → Copy picks** gives you the call signs and source filenames to send to an agent. Include the filename when discussing changes across builds because adding a file can shift the numbers. Choosing a design leaves the chat UI unchanged.

Use the jump list to go straight to a component or icon family. Scroll or pinch to zoom around the pointer, or use the plus and minus controls. Drag to pan in any direction. Shift+scroll or a sideways trackpad swipe pans horizontally. With the map focused, arrow keys pan and Home resets. The percentage button also resets the view. Zoom out for the group labels and back in to inspect the live specimens. The map keeps up to 24 previews active at once. Expand opens a full-screen view where supported.

Originals and CSS variants use the TypeScript webview, cropped around the live element. HTML variants are isolated static mockups. Only nearby specimens load. The icon index covers named entries found in the bundled sources, including independent provider, tool and attachment sets. Custom provider marks, user-selected editor icon themes and data-generated graphics are not a finite part of that index. The map is not an exhaustive cross-product of every host, hover, modal, permission and provider state.

In **Files and previews**, the inline image uses the same edge-to-edge card as chat. A separate expanded viewer shows the filename and markup, download, and open controls without changing the product’s inline styling. The video shows the native player with a short synthetic clip. The map shows these controls without opening files, playing clips or downloading anything.

In **Dot matrix families** (`Uniform 1`–`Uniform 6`), the Component Map groups all 44 activity glyphs into three side-by-side families split between the 13 shipped live `<dot-matrix>` states and 31 extended Clanker states (**Current · Sparse CSS**, **Static Matrix · LED Grid**, and **Kinetic Fluid · Free Dots**). Use **Dot matrix lab** (or open [Dot matrix](/atlas/#dot-matrix)) for interactive playback controls, live status-line morphing, and 1× size checks. [Dot matrix catalog](../../../apps/atlas/dot-matrix-catalog.ts#L1-L95) · [Component Map verification](../../../extensions/chat/test/atlas-dot-matrix.mts#L130-L185)

When reporting a problem, identify the component, its state, the theme and the panel width. “The Antigravity quota card overflows in light mode at 390 px” is more useful than “Retry looks wrong.” Check whether the same text also wraps in dark mode. To try the interaction instead of inspecting its appearance, open [Screens](/atlas/#screens).

### Quota, network, or sign-in?

| What happened | What to look for |
| --- | --- |
| The provider reports exhausted quota | The card says the provider is **out of usage**. Its details can contain a reset interval. This is not a failed network connection. |
| A connection times out | The heading says Clanker **could not reach** the provider. A retry countdown can appear while a connection retry is active. |
| The device is offline | The offline card names the connection problem; it can switch to **Back online** after connectivity returns. |
| The account is no longer signed in | The sign-in hold offers recovery choices. It is not the card for verifying an account at Google. |

[How the shipped renderer chooses the error state](../../../extensions/chat/webview-src/scripts/main.ts#L23523-L23565) · [Why a quota reset can be recognized](../../../extensions/chat/webview-src/scripts/limit-notice.ts#L6-L18) · [The sign-in hold](../../../extensions/chat/webview-src/scripts/main.ts#L24038-L24069).

## Run the Atlas locally

Install the checkout’s locked dependencies, then run `npm run ui:atlas`. Open the local address it prints. The [screen walkthroughs](screens-and-walkthroughs.md) use the built chat renderer and synthetic events. Nothing in a specimen establishes that a provider was contacted or that a user’s real account is in this state.

## Capture a comparison

With Playwright Chromium installed, run `npm run capture:atlas` from the checkout. The command writes a local gallery, contact sheet and capture manifest under `out/ui-review/atlas-baseline/`. Open the generated gallery to see the representative pair for each workflow and expand Companion captures for additional states.

The manifest groups related states under one workflow. The same turn at detail levels 1–5, a narrow copy of a layout, and related preview types belong together. Add a companion capture before adding a new workflow group.

## What this checks

The runner uses synthetic examples, both themes, narrow viewport widths where relevant, and the renderer from the checkout. It checks visible bounds and reports failures. This is a review baseline, not a claim that every variation or installed editor was tested.
