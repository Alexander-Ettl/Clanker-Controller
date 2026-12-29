# Lanes

**Idea:** Today's portrait chat is one lane. A wide screen is simply room for more lanes: one per conversation, and a file opens as a wider lane beside the conversation it belongs to.
**Reference feeling:** pages of a book pulled out side by side, TweetDeck without the noise, iPad Slide Over, browser columns in Arc. The most direct answer to "from a phone-shaped window to a big display".
**Native theme:** dark.

- The lane is the only building block: full height, a comfortable reading width of about 420px for a conversation and as wide as needed for a file. Each lane has a name at the top and its own field at the bottom; only the lane in use has the active composer, the others show a single quiet line.
- On the first day there is exactly one lane, centred. It looks like the chat people already like. More lanes come only because work does. That growth, 1 → 2 → 4, is the whole learning curve.
- A lane can be wide, normal or folded to a slim spine with its name and state. The row scrolls sideways and always keeps the lane in use in view. Show how it settles: at 1440px about three readable lanes, never five squeezed ones.
- A file and its conversation move as a pair. In the file screens the file's lane takes the space, its conversation stays at reading width beside it, and other lanes are folded. The tools sit in the head of the file's lane.
- `chat.html`: the conversation lane, with the changed budget and the proposal's table as two lanes pulled out of it to the right.
- `files.html`: the folder is a lane too, at the far left, and pulls out a preview lane. No separate explorer.
- `agents.html` is where this version must win: five jobs as lanes, the one that needs Mara open and wide, the running one readable, the finished and scheduled ones folded. Calm, not a control room.
- What the AI can see belongs to a lane: a line at its head ("8 things in view") that turns the lane over to show them. `context.html` shows that back side, with the front of a neighbouring lane for comparison.
- Lanes are separated by space and tone, not by boxes with borders. Vary their width on purpose; a row of equal columns is a failure.
- **Signature screen:** "Ask two, keep one": the same question ("Where can we save €400?") given to Claude and Codex in two lanes side by side, and Mara keeping one answer. Claude proposes lighting (one fixture type less, €17,200), Codex proposes graphics and print (€9,000). Both bring the total to €145,000.
- **Avoid:** kanban, a terminal multiplexer look, equal columns, a header above all lanes that repeats what the lanes say.
