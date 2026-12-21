# Atlas redesign feedback ledger

Alexander's verdict on every Atlas component, kept by the coordinating agent while he reviews the map. Process: [README.md](README.md).
Every component gets variants. The verdict sets how far they may move: `redesign` (he dislikes it), `tweak` (mostly fine, named fix), `keep` (he likes it: vary it, keep what he likes), empty = not reviewed yet.
Each section is a **family**: its members share family-wide design directions, switched together in Atlas. Bullets under a section heading are family notes.
"Alexander said" keeps his words (trimmed, not reworded). "Direction" is the coordinator's brief. Rows are refreshed by `node scripts/atlas-redesign.mts sync`.

## Cross-cutting

- **Round 1 rejected (2026-12-21):** "Not because they are bad individually, but because they're just not different enough at all. I said I want a variation that is monochrome; now literally everything is monochrome. I said I want some with boxes and some without; now pretty much none have boxes. Some icons the AI made look terrible, and it reused the same icon for every version. I'm trying to spam quantity until quality sticks. Every single version has to really look different and feel different: some monochrome, some really bold, some that don't belong to Clanker Controller at all." (→ round 2: fixed per-direction profiles and one prompt per element.)
- Clanker Controller is very colorful. Make one iteration where everything is monochromatic, as little colour as possible. Keep colour for the model provider's icon and the little cloud icon; the rest about 95% monochromatic. (→ `mono-` direction in every family.)
- "We have all the AI power in the world, so we can mass-spam and make variations for everything, even the ones I'm not giving feedback on. Those aren't bad, but I still need some variation." (→ every component gets variants.)
- Group things into families (e.g. all Alphas and Bravos look the same). Navigate left and right per member and also switch the whole family at once, "so I don't have to click 20 times". (→ family switcher in the Atlas cluster header; family-wide filenames.)
- Too many button styles: "We have so many different types of buttons; it all feels different." One shared button system, icons on buttons. (Said at Bravo 3–4 and Charlie 1.)
- Avoid the AI-generated look: gradients, glowing status dots, off colours and unnecessary boxes read as "AI slop". It must feel premium. (Said at Alpha 1, Alpha 3–6 and Charlie 1.)
- Containers: within one family either every member has a container or none does. "We're mixing and matching." (Said at Juliet 2–3.)
- Detail level may become a **proficiency level**: level 1 explains with plain words, icons and help links for non-developers; level 5 shows bare icons for experts. (Said at the icon review; see Lima 3.)

## Errors and recovery

- **FB2 remix (2026-12-21).** Keep FB2 inline and the original. “The retry button is too small and it looks weird inline.” Keep the explanation inline, make every action a distinct button and use colour to distinguish an urgent error from a normal response. Use one collapsible heading per message so the header and body don’t repeat each other. Applies only to this family.
- "All in all, I think the errors and recovery are some of the weakest elements we have."
- Every Alpha and Bravo is one family and must look consistent; Bravo 6–9 currently use a different design.
- Yet the error types all look exactly the same. Make each type recognisable within the one system.
- Errors should be collapsible so they don't get in the way.
- Keep: a visible error state, Error details (copied to AI often), Retry and Cancel retry.

| Sign | Component | ID | Verdict | Alexander said | Direction |
|---|---|---|---|---|---|
| Alpha 1 | Antigravity usage limit | `quota-antigravity` | redesign | Really not a big fan. The gradient looks so AI generated, the colors feel off, it does not feel premium at all, it looks like literal AI slop. I like that you can see there's an error. I like that you can click on error details: I've done that quite a bit and copied the details over to AI to fix it, so this is very important for me as a developer. The retry button is obviously needed. For most of these errors there should be a way to collapse them so they don't get in your way. The design as a whole I'm just not liking at all. | Premium and calm: no gradient, no off colours. Keep a clear error state, Error details and Retry. Add collapse. |
| Alpha 2 | Usage limit · error details | `quota-details` | redesign | I like that you can click on error details: I've done that quite a bit and copied them over to AI to fix it. Very important for me as a developer. | Details stay one click away and are easy to copy whole (visible copy action). Same system as Alpha 1. |
| Alpha 3 | Network retry · initial burst | `retry-countdown` | redesign | These look very AI generated. No one's really going to check 'okay, it's now retrying'. The glowing dot is a giveaway for AI generation, and there's an unnecessary box around it. I like that you can cancel the retry, but there should be an icon for that as well. This should tie in with the aesthetic we make for Alpha 1 so everything fits together; right now it's not good. | Quiet retry status without glow dot or box. Cancel retry keeps its label and gains an icon. Same system as Alpha 1. |
| Alpha 4 | Network retry · polling | `poll` | redesign | These look very AI generated. No one's really going to check 'okay, it's now retrying'. The glowing dot is a giveaway for AI generation, and there's an unnecessary box around it. I like that you can cancel the retry, but there should be an icon for that as well. This should tie in with the aesthetic we make for Alpha 1 so everything fits together; right now it's not good. | Quiet retry status without glow dot or box. Cancel retry keeps its label and gains an icon. Same system as Alpha 1. |
| Alpha 5 | Network retry · paused | `paused` | redesign | These look very AI generated. No one's really going to check 'okay, it's now retrying'. The glowing dot is a giveaway for AI generation, and there's an unnecessary box around it. I like that you can cancel the retry, but there should be an icon for that as well. This should tie in with the aesthetic we make for Alpha 1 so everything fits together; right now it's not good. | Quiet retry status without glow dot or box. Cancel retry keeps its label and gains an icon. Same system as Alpha 1. |
| Alpha 6 | Network retry · now | `retrying` | redesign | These look very AI generated. No one's really going to check 'okay, it's now retrying'. The glowing dot is a giveaway for AI generation, and there's an unnecessary box around it. I like that you can cancel the retry, but there should be an icon for that as well. This should tie in with the aesthetic we make for Alpha 1 so everything fits together; right now it's not good. | Quiet retry status without glow dot or box. Cancel retry keeps its label and gains an icon. Same system as Alpha 1. |
| Alpha 7 | Offline | `offline` | redesign | Alpha 7 and Alpha 8 belong in the same family as all the other errors. | Same system as Alpha 1. |
| Alpha 8 | Back online | `restored` | redesign | I do not like the Wi-Fi icon. It's green, but it has a strike-through, which suggests you don't have Wi-Fi when you actually do. Very confusing. | Back online uses a connected icon without strike-through. Strike-through only means offline (Alpha 7). |
| Bravo 1 | Model at capacity | `capacity` | redesign | We have so many errors, like the model at capacity and so on, but they all visually look exactly the same, which is not good. | One family look, but each error type is recognisable at a glance (icon, title, severity). |
| Bravo 2 | Provider unavailable | `service` | redesign | We have so many errors, like the model at capacity and so on, but they all visually look exactly the same, which is not good. | One family look, but each error type is recognisable at a glance (icon, title, severity). |
| Bravo 3 | Account verification | `verify` | redesign | Bravo 3 and 4 have buttons without any icon, and that doesn't feel consistent. Verify account is something you do inline right now, but you can also do it inside Settings, so it should feel consistent. | Every button has an icon. The inline Verify action looks like the account flow in Settings. |
| Bravo 4 | Agent binary missing | `missing` | redesign | Bravo 3 and 4 have buttons without any icon, and that doesn't feel consistent. | Every button has an icon. Distinct from the other error types. |
| Bravo 5 | Agent binary found | `located` | redesign |  | Part of the error family. A resolved, positive state that is distinguishable from the errors. |
| Bravo 6 | Sign-in expired | `auth-hold` | redesign | A complete design change: these look very different. They're a bit prettier than the other ones, but why should they be different? It needs to be consistent. What's obviously not beautiful is the way the text simply escapes the button. The text goes beyond the buttons, which looks very bad. | Bring them into the one error family. Button labels must fit: wrap or shorten, never overflow. |
| Bravo 7 | Per-key budget reached | `budget` | redesign | A complete design change: these look very different. They're a bit prettier than the other ones, but why should they be different? It needs to be consistent. What's obviously not beautiful is the way the text simply escapes the button. The text goes beyond the buttons, which looks very bad. | Bring them into the one error family. Button labels must fit: wrap or shorten, never overflow. |
| Bravo 8 | Provider spending limit | `provider-budget` | redesign | A complete design change: these look very different. They're a bit prettier than the other ones, but why should they be different? It needs to be consistent. What's obviously not beautiful is the way the text simply escapes the button. The text goes beyond the buttons, which looks very bad. | Bring them into the one error family. Button labels must fit: wrap or shorten, never overflow. |
| Bravo 9 | All keys at cap | `keys-exhausted` | redesign | A complete design change: these look very different. They're a bit prettier than the other ones, but why should they be different? It needs to be consistent. What's obviously not beautiful is the way the text simply escapes the button. The text goes beyond the buttons, which looks very bad. | Bring them into the one error family. Button labels must fit: wrap or shorten, never overflow. |

## Permissions and questions

- "This already looks quite a bit better." A permission request must still grab attention: the person has to know they need to act now.

| Sign | Component | ID | Verdict | Alexander said | Direction |
|---|---|---|---|---|---|
| Charlie 1 | Permission request | `approval-pending` | redesign | I do not really like the Allow button. We have so many different types of buttons, it all feels different, and here's a different color again. What I do like about this color is that it draws a lot of attention: with a permission request the person should know 'I need to do something now'. But this button does not fit our aesthetic and looks a bit cheap and AI generated. | Keep the strong call to action, but within the shared button system and without a cheap one-off colour. |
| Charlie 2 | Permission granted | `approval-allowed` | keep | I think this already looks quite a bit better. Make a couple of different iterations for these different Charlies as well. | Vary while keeping the current quality. Buttons follow the same system as Charlie 1. |
| Charlie 3 | Permission denied | `approval-denied` | keep | I think this already looks quite a bit better. Make a couple of different iterations for these different Charlies as well. | Vary while keeping the current quality. Buttons follow the same system as Charlie 1. |
| Charlie 4 | Choose one answer | `question-one` | keep | I think this already looks quite a bit better. Make a couple of different iterations for these different Charlies as well. | Vary while keeping the current quality. Buttons follow the same system as Charlie 1. |
| Charlie 5 | Choose several answers | `question-many` | keep | I think this already looks quite a bit better. Make a couple of different iterations for these different Charlies as well. | Vary while keeping the current quality. Buttons follow the same system as Charlie 1. |
| Charlie 6 | Answered question | `question-done` | keep | I think this already looks quite a bit better. Make a couple of different iterations for these different Charlies as well. | Vary while keeping the current quality. Buttons follow the same system as Charlie 1. |

## Messages and composition

- _Family notes: what applies to every member of this family._

| Sign | Component | ID | Verdict | Alexander said | Direction |
|---|---|---|---|---|---|
| Delta 1 | Sent message | `user-message` |  |  |  |
| Delta 2 | Agent response | `assistant-message` |  |  |  |
| Delta 3 | Quoted reply | `quoted-message` | tweak | You can see our chat bubble with the answer within it, and at the top right there's a gap next to the answer. I do not really like this. What I'm envisioning is a dynamic grid: the things you attach take up the whole width of the chat bubble, but as more are added they only take up as much width as needed. For example, three elements fit on the same line, and a fourth exceeds the line and goes onto the next one. Maybe it'll look good. | fb: the quote and attachments fill the bubble width as a fluid wrapping grid (1 item = full width, several share a row, overflow wraps). No dead gap at top right. |
| Delta 4 | Long prompt | `long-message` |  |  |  |
| Delta 5 | Markdown table | `markdown-table` |  |  |  |
| Delta 6 | Code sample | `code-block` |  |  |  |
| Echo 1 | Empty composer | `composer-empty` |  |  |  |
| Echo 2 | Composer with attachment | `composer-draft` |  |  |  |
| Echo 3 | Draft attachment | `composer-attachment` |  |  |  |
| Echo 4 | Tools and attachments menu | `composer-menu` |  |  |  |
| Echo 5 | Find in conversation | `transcript-search` |  |  |  |
| Echo 6 | Voice recording | `voice-listening` |  |  |  |

## Tools, work and queue

- _Family notes: what applies to every member of this family._

| Sign | Component | ID | Verdict | Alexander said | Direction |
|---|---|---|---|---|---|
| Foxtrot 1 | Queued prompt | `queued-turn` | keep | Most of the view-only things, all of the Foxtrots, look fine, but I still want different versions. | Vary. Keep the calm read-only look. |
| Foxtrot 2 | Paused queue | `paused-queue` | keep | Most of the view-only things, all of the Foxtrots, look fine, but I still want different versions. | Vary. Keep the calm read-only look. |
| Foxtrot 3 | Thinking status | `pending-turn` | keep | Most of the view-only things, all of the Foxtrots, look fine, but I still want different versions. | Vary. Keep the calm read-only look. |
| Foxtrot 4 | Command in progress | `running-tool` | keep | Most of the view-only things, all of the Foxtrots, look fine, but I still want different versions. | Vary. Keep the calm read-only look. |
| Foxtrot 5 | Read file | `tool-read` | keep | Most of the view-only things, all of the Foxtrots, look fine, but I still want different versions. | Vary. Keep the calm read-only look. |
| Foxtrot 6 | Edit file | `tool-edit` | keep | Most of the view-only things, all of the Foxtrots, look fine, but I still want different versions. | Vary. Keep the calm read-only look. |
| Foxtrot 7 | Search results | `tool-search` | keep | Most of the view-only things, all of the Foxtrots, look fine, but I still want different versions. | Vary. Keep the calm read-only look. |
| Foxtrot 8 | Web search | `tool-web` | keep | Most of the view-only things, all of the Foxtrots, look fine, but I still want different versions. | Vary. Keep the calm read-only look. |
| Golf 1 | Message handoff | `tool-message` |  |  |  |
| Golf 2 | Worktree change | `tool-worktree` |  |  |  |
| Golf 3 | Scheduled action | `tool-schedule` |  |  |  |
| Golf 4 | Task output | `tool-monitor` |  |  |  |
| Golf 5 | Stop task | `tool-stop` |  |  |  |
| Golf 6 | Plan mode | `tool-plan` |  |  |  |
| Golf 7 | Other tool | `tool-other` |  |  |  |
| Golf 8 | Command completed | `tool-success` |  |  |  |
| Hotel 1 | Command failed | `tool-failure` | tweak | Command failed: I'm not sure we need the red dot. The rail on the left side is already red, maybe that is enough. | Drop the red dot. The red left rail alone signals failure. |
| Hotel 2 | Step checklist | `steps-outline` |  |  |  |
| Hotel 3 | Work summary | `activity-summary` |  |  |  |
| Hotel 4 | Thinking disclosure | `activity-fold` |  |  |  |
| Hotel 5 | Parallel worktrees | `agent-lanes` |  |  |  |
| Hotel 6 | Agent activity panel | `agent-panel` |  |  |  |

## Transcript notices

- Container use is mixed: Juliet 2 has a container, Juliet 3 sits inline. Pick one per family.
- Juliet 2 is an error and should match the Errors and recovery family.

| Sign | Component | ID | Verdict | Alexander said | Direction |
|---|---|---|---|---|---|
| India 1 | Model handoff | `model-handoff` | redesign | Not a big fan; there's too much going on. We don't really need the little wings on the left and right side, and the lines with the opacity gradient are a bit too much. Maybe make a more minimalist version. | Minimal notice: no side wings, no gradient rules. |
| India 2 | Billing source switch | `billing-switch` | redesign | Not a big fan; there's too much going on. We don't really need the little wings on the left and right side, and the lines with the opacity gradient are a bit too much. Maybe make a more minimalist version. | Minimal notice: no side wings, no gradient rules. |
| India 3 | Memory limit | `notice-memory` | redesign | Definitely remake the icon. You can kind of understand that it's RAM, but many of our users will be normies who have never looked at a stick of RAM in their life. Not all of them are tech-savvy, so we need something simpler, like 'waiting for computer resources'. | Plain-language wording (e.g. waiting for computer resources) and an everyday icon. No RAM stick. |
| India 4 | Scheduled continuation | `notice-schedule` |  |  |  |
| India 5 | Interrupted turn | `notice-interrupt` |  |  |  |
| India 6 | Reconnecting | `notice-reconnect` |  |  |  |
| Juliet 1 | Provider warning | `notice-provider` |  |  |  |
| Juliet 2 | Queued turn at limit | `notice-queue-usage` | redesign | Should look similar to all the Alphas; these errors should be consistent and fit within one family. The Scheduled reset button could also be nicer. | Follow the Errors and recovery family's look (see its notes). A nicer Schedule reset button. |
| Juliet 3 | Background process stalled | `notice-daemon` | tweak | Juliet 3 sits completely inline without a container, whereas Juliet 2 has a container. We're mixing and matching. | Container use must be consistent within the family. |
| Juliet 4 | Context reset | `notice-context` |  |  |  |
| Juliet 5 | Unrendered event | `notice-unsupported` |  |  |  |

## Controls and settings

- "The buttons are ugly in general. Our buttons need more work to feel intentional and great to use." Kilo 1–4 define the button system every other family uses.

| Sign | Component | ID | Verdict | Alexander said | Direction |
|---|---|---|---|---|---|
| Kilo 1 | Primary action | `button-primary` | redesign | Primary action, secondary action, etc.: the buttons are ugly in general. Our buttons need more work to feel intentional and great to use. | One intentional button system (primary, secondary, quiet, destructive) that feels great to press. |
| Kilo 2 | Secondary action | `button-secondary` | redesign | Primary action, secondary action, etc.: the buttons are ugly in general. Our buttons need more work to feel intentional and great to use. | One intentional button system (primary, secondary, quiet, destructive) that feels great to press. |
| Kilo 3 | Quiet action | `button-quiet` | redesign | Primary action, secondary action, etc.: the buttons are ugly in general. Our buttons need more work to feel intentional and great to use. | One intentional button system (primary, secondary, quiet, destructive) that feels great to press. |
| Kilo 4 | Destructive action | `button-danger` | redesign | Primary action, secondary action, etc.: the buttons are ugly in general. Our buttons need more work to feel intentional and great to use. | One intentional button system (primary, secondary, quiet, destructive) that feels great to press. |
| Kilo 5 | Preference switch | `switch` | tweak | The preference switch isn't bad, but I want different switches that fit what we're building. | Explore switch forms that fit Clanker. |
| Kilo 6 | Model picker | `model-picker` |  |  |  |
| Lima 1 | Pinned skill | `skill-pin` |  |  |  |
| Lima 2 | Schedule | `schedule-toggle` |  |  |  |
| Lima 3 | Detail level | `detail-control` | tweak | Right now a lower detail level shows less and a higher one shows more. Maybe that isn't the right approach. Perhaps 'detail level' should reflect the user's experience with making software: level 1 has more explanation, more icons, links to help pages and tutorials, in the cleanest, simplest, non-dev way possible; on level 5 icons are shown without explanation because the user already knows them. We might rename it to 'proficiency level'. | v1/x: explore a proficiency-level control (beginner → expert) next to the current detail level. |
| Lima 4 | Send prompt | `send-control` |  |  |  |
| Lima 5 | Microphone | `voice-control` |  |  |  |
| Lima 6 | Connected integration | `apps-connected-row` | tweak | The disconnected icon looks like a button you could press. | Status icons must not look pressable. Only real actions look like buttons. |
| Lima 7 | Available integration | `apps-discovery-row` |  |  |  |

## Files and previews

- Drop the media headers: the full-size preview in a clean squircle is the design.

| Sign | Component | ID | Verdict | Alexander said | Direction |
|---|---|---|---|---|---|
| Mike 1 | Image | `file-image` |  |  |  |
| Mike 2 | Image · expanded | `file-image-open` |  |  |  |
| Mike 3 | Video clip | `file-video` | tweak | I don't like the header we have for the video, the table and the CAD model. I'd like to get rid of those headers. | No header. Show the media full size in the card; put controls on an overlay or below. |
| Mike 4 | PDF document | `file-pdf` |  |  |  |
| Mike 5 | Audio clip | `file-audio` | redesign | The audio player looks very old-school. It could look more like Apple Music: polished, clean, something a professional musician would like to click on. | Polished, Apple-Music-grade player: waveform or scrubber, clear transport, refined type. |
| Mike 6 | CSV table | `file-table` | tweak | I don't like the header we have for the video, the table and the CAD model. I'd like to get rid of those headers. | No header. Show the media full size in the card; put controls on an overlay or below. |
| Mike 7 | CAD model | `file-cad` | tweak | Get rid of the header. Same for the CAD preview: no header, just the nice squircle showing the full-size preview of what Clanker can display. It would look much more beautiful. | Headerless squircle with the full-size render. Controls on an overlay. |

## People and Dot

- "I'm unsure whether chats with a person should look different from chats with a Dot, or whether we should have a single aesthetic so switching between a Dot message and a person looks the same. We're building a chatting tool, so different interfaces may not be ideal."
- "Definitely make a version or two that looks and feels the same as the regular chats with these models. But maybe it's good that they look different." → at least one `fb-` direction matches regular chat (Delta 1–2) exactly; another keeps a distinct identity.

| Sign | Component | ID | Verdict | Alexander said | Direction |
|---|---|---|---|---|---|
| Oscar 1 | Incoming message | `people-in` | redesign | The buttons at the bottom, Send to chat and Start new chat, just feel kind of odd. | Rethink the action row. Actions read as natural chat affordances. |
| Oscar 2 | Outgoing message | `people-out` |  |  |  |
| Oscar 3 | Request for approval | `job-request` |  |  |  |
| Oscar 4 | Queued Dot task | `dot-queued` |  |  |  |
| Papa 1 | Active Dot task | `dot-working` | redesign | As a whole I think this whole tier, the Papa ones, all look kind of bad. I'm just not feeling anything when I look at those. | Give Dot task states real presence and clarity; they currently evoke nothing. |
| Papa 2 | Blocked Dot task | `dot-blocked` | redesign | As a whole I think this whole tier, the Papa ones, all look kind of bad. I'm just not feeling anything when I look at those. | Give Dot task states real presence and clarity; they currently evoke nothing. |
| Papa 3 | Patch ready for review | `dot-ready` | redesign | As a whole I think this whole tier, the Papa ones, all look kind of bad. I'm just not feeling anything when I look at those. | Give Dot task states real presence and clarity; they currently evoke nothing. |
| Papa 4 | Patch applied | `dot-applied` | redesign | As a whole I think this whole tier, the Papa ones, all look kind of bad. I'm just not feeling anything when I look at those. | Give Dot task states real presence and clarity; they currently evoke nothing. |
| Papa 5 | Task failed | `dot-failed` | redesign | As a whole I think this whole tier, the Papa ones, all look kind of bad. I'm just not feeling anything when I look at those. | Give Dot task states real presence and clarity; they currently evoke nothing. |
| Papa 6 | Task cancelled | `dot-cancelled` | redesign | As a whole I think this whole tier, the Papa ones, all look kind of bad. I'm just not feeling anything when I look at those. | Give Dot task states real presence and clarity; they currently evoke nothing. |

## Inline data and diagrams

- All bar-type charts (Romeo 2, 7, 8, …) use one bar shape: "either a pill everywhere or a squircle everywhere".
- Charts should feel Apple-grade but stay general.

| Sign | Component | ID | Verdict | Alexander said | Direction |
|---|---|---|---|---|---|
| Romeo 1 | Metric | `block-metric` |  |  |  |
| Romeo 2 | Bar chart | `block-chart` | redesign | I'm not really sure about it. There's so much space between the bars, and usually we use bar charts to compare things. Maybe make this component a bit narrower, not exactly sure. | Tighter bars that support comparison; narrower overall. |
| Romeo 3 | Horizontal bars | `chart-hbar` |  |  |  |
| Romeo 4 | Line chart | `chart-line` | redesign | The line chart does not look 'charty' enough. On the left side it gets cut off, maybe because of the preview, but it should look a bit more mathematical. Right now it looks very presentation-style, which can be kind of good, but it should show a bit more. | Axes, ticks, gridlines and readable values. Fix the left clipping. |
| Romeo 5 | Area chart | `chart-area` |  |  |  |
| Romeo 6 | Donut chart | `chart-donut` | tweak | Could look better. It's not terrible, but it doesn't feel premium. I want it to feel like something you'd find inside an Apple product, but at the same time it should be general and work everywhere. | Apple-grade donut that stays general. |
| Romeo 7 | Stacked bars | `chart-stacked` | redesign | I'm very confused why they look so different from Romeo 2. These need to be in the same style: either a pill everywhere or a squircle everywhere. Think about it. | Same bar shape as every other bar chart. |
| Romeo 8 | Waterfall | `chart-waterfall` | redesign | I'm very confused why they look so different from Romeo 2. These need to be in the same style: either a pill everywhere or a squircle everywhere. Think about it. | Same bar shape as every other bar chart. |
| Romeo 9 | Before and after | `chart-dumbbell` |  |  |  |
| Sierra 1 | Calculator | `block-calc` |  |  |  |
| Sierra 2 | Function plot | `block-plot` |  |  |  |
| Sierra 3 | Comparison | `block-compare` |  |  |  |
| Sierra 4 | Map | `block-map` | redesign | I'm confused. I thought we were using an actual map, like OpenStreetMap, behind the points, but apparently we don't. The icons feel too simple, not premium. In Apple Maps everything feels polished and premium, and this really does not. | Map-like basemap (mocked tiles in the preview) and premium pins/route styling. |
| Sierra 5 | Tabbed group | `block-group` |  |  |  |
| Tango 1 | Flowchart | `block-flowchart` | keep | The flowchart is pretty good, but I want to add the ability to have horizontal flowcharts. Not sure the models would use it, but it would be cool. | Show a horizontal (left-to-right) layout in at least one direction. |
| Tango 2 | Timeline | `block-timeline` | keep | Timeline is mostly fine. | Vary. |
| Tango 3 | Diff | `block-diff` | redesign | Not a fan of the diff; it could use some improvement. | Clearer, more polished diff. |
| Tango 4 | Checklist | `block-checklist` |  |  |  |
| Tango 5 | Secure text transfer | `block-secure` | redesign | Secure text transfer does not look secure and especially not polished at all. It looks too technical. | Reads as safe and trustworthy at a glance, polished and non-technical. |

## Icons

- **Apps & connectors are one of my biggest grudges.** "I think we literally had AI redraw some of these app icons from scratch, which is obviously stupid. All of these icons should literally come from the companies: the exact SVG that matches the real company icon pixel by pixel, no discrepancy whatsoever." Applies to every third-party mark: apps, provider marks, Settings, CAD viewer.
- **Git and GitHub icons:** "Ideally we want exactly the icons already used inside VS Code and GitHub, everywhere, so a developer recognises them instantly on day one." Use the right icon for each meaning (PR merged vs opened, branch vs commit vs diff). Non-developers get guidance depending on the detail/proficiency level.
- "It's very important that we get these details right."

| Sign | Component | ID | Verdict | Alexander said | Direction |
|---|---|---|---|---|---|
| Arctic 6 | Apps & connectors / Slack | `extensions/chat/webview-src/scripts/apps-hub.ts:49` | redesign | Some of these icons are not the right icons; the Slack icon looks different. | Official mark. |
| Arctic 9 | Apps & connectors / Vercel | `extensions/chat/webview-src/scripts/apps-hub.ts:43` | redesign | The Vercel icon looks off. | Official mark. |
| Anchor 2 | CAD viewer / Blender | `extensions/chat/webview-src/scripts/cad-viewer.ts:43` | redesign | It does not look like the Blender icon; this is just some AI drawing. | Official Blender logo. |
| Pepper 9 | Settings / Cloudflare | `extensions/chat/webview-src/scripts/settings.ts:72` | redesign | Not sure if this is the actual Cloudflare logo or our recreation. | Official Cloudflare mark. |
| Pilot 9 | Settings / Groq | `extensions/chat/webview-src/scripts/settings.ts:71` | redesign | For the Grok logo we're hallucinating; it should be the actual company's logo. | Official mark. Check whether this is Groq (inference) or Grok (xAI) and use the right company's logo; also check Olive 7 Grok. |
| Candle 5 | Chat & conversation / Branch | `extensions/chat/webview-src/scripts/main.ts:10141` | redesign | For the branch icon we should differentiate. T3 Code has a branch icon and an open-commit icon; different icons represent different things about branches, all within the git family. | Distinct git icons per meaning (branch, commit, fork, open in branch …). |
| Berry 8 | Chat & conversation / Git diff | `extensions/chat/webview-src/scripts/main.ts:2635` | redesign | Looks very odd; I don't even know what it's supposed to represent. | VS Code's diff icon. |
| Orbit 1–8 | Routine card | `routine card icons` | redesign | Routine card elements should be in sync with Git. When Git and GitHub things happen, they should look and feel like they do on GitHub. | GitHub/VS Code icons for merge, split, worktree and similar. |
| Koala 6 | Project & context / Backend | `extensions/chat/media/context-icons.json:7` | redesign | I do not really like this icon; it doesn't clearly represent backend. | Candidates. |
| Koala 5 | Project & context / Auth | `extensions/chat/media/context-icons.json:6` | redesign | Also not great. | Candidates. |
| Koala 2 | Project & context / Anchor | `extensions/chat/media/context-icons.json:3` | redesign | Does not look like a good anchor. | Candidates. |
| Koala 8 | Project & context / Bolt | `extensions/chat/media/context-icons.json:9` | tweak | I want to remove the border around the bolt. | Bolt without border. |
| Lotus 4 | Project & context / Cloud | `extensions/chat/media/context-icons.json:23` | tweak | The cloud behind the cloud feels annoying and unintentional. | Single cloud. |
| Meadow 5 | Project & context / Leaf | `extensions/chat/media/context-icons.json:51` | redesign | Not that great. | Candidates. |
| Mercury 8 | Project & context / Neural | `extensions/chat/media/context-icons.json:63` | redesign | Too thick; you can barely see the branches and dots. | Lighter strokes, legible nodes. |
| Monkey 4 | Project & context / Rocket | `extensions/chat/media/context-icons.json:77` | redesign | Looks really bad and needs to be redrawn. | Redraw. |
| Monkey 8 | Project & context / Sheetmetal | `extensions/chat/media/context-icons.json:81` | redesign | It's supposed to be sheet metal but looks odd. | Reads as a bent sheet-metal part. |
| Mirror 8 | Project & context / Print3d | `extensions/chat/media/context-icons.json:72` | redesign | Could be prettier for what it's trying to represent. | Candidates. |
| Panda 1 | Secret drop panel / Glyph | `extensions/chat/lib/secret-drop-panel.ts:154` | redesign | Not a fan; I want variations. | Candidates. |
