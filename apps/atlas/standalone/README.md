# Standalone app: discover round

Ten static versions of how Clanker could look as its own widescreen app. This is the **discover** phase of the double diamond: go broad, compare, throw most of it away. Nothing here is a product decision and nothing changes the extension.

Open them with `npm run ui:atlas` → `/atlas/#standalone`. Each version is a small website under `sites/<slug>/`; the brief it was built from is `briefs/<slug>.md`.

## Who it is for

Professionals who don't write software: exhibition designers, engineers, estimators, consultants, office managers. They know Word, Preview, Photos and a chat like Claude or ChatGPT. Many prefer those because they are simpler. A developer opening the app should still feel at home, but developers are not who we design for.

## What the app has to do

1. **Simple on the first day.** Show what is needed now and hide the rest. The app gets richer as the person's work does; it never starts rich. We absorb the complexity. A feature may be out of sight, but there is always one obvious place to look for it.
2. **Viewer first, editor second.** Outside VS Code we lose the Explorer and the editor, so the app shows files itself, and shows them beautifully. Think Apple's Photos and Preview, not Photoshop and Acrobat.
3. **Three ways to change something.** *By hand* for the small things that are annoying to describe (fix a word, crop, trim, sign): directly there. *Ask* for the big things (reformat, rewrite, redo), and *Open in…* a professional tool for the rest: never more than one click away. Where they sit and what they look like belongs to the idea of the version.
4. **Their files, on their computer.** Unlike a cloud chat, the person can see and decide what the AI reads, what it remembers and what leaves the computer. This is the main reason a company would choose us. It must be plain to see and never feel like an admin console.
5. **Any AI, one place.** Claude, Codex and Gemini work in the same chat with the person's own subscriptions. Which one is used is a quiet detail.
6. **Nothing is lost.** The person sees what the AI changed and can take it back.

## The ten screens

Every version shows the same ten moments with the same project, so we compare designs and not content. Facts, names and figures come from [content.md](content.md).

| File | The moment |
| --- | --- |
| `home.html` | Monday 4 January, the first morning. The folder has just been added; there are no chats, jobs or changes. Where do I start? The calmest screen of all. All other screens are Tuesday 12 January. |
| `chat.html` | I asked for something that touches several files. It has answered. I can see what it did, what it changed and what it needs me to decide. |
| `files.html` | Find a file and look at it without opening another program. Replaces the Explorer. |
| `write.html` | A Word document. I fix words myself; a larger change comes back from the AI as a suggestion inside the document. |
| `pdf.html` | Read, highlight and sign a PDF. |
| `photo.html` | A photo that is too dark and slightly crooked. Basic adjustments as in Photos. |
| `video.html` | A short clip. Trim, mute, pick a cover, ask for captions. |
| `context.html` | What can the AI see right now, what is off limits, what left this computer? Change it here. |
| `agents.html` | A busy morning. Several jobs run at once, one needs me, one is scheduled. Still calm. |
| `signature.html` | Free. The one moment only this version could have. |

## Rules for a version

- **One idea, taken seriously.** The brief names the idea. It decides the window's structure, how one screen turns into the next, and what is left out. If your screen could belong to another version, push further.
- **In the family.** Recognisable as Clanker beside the current chat: its type, near-black and cool-white surfaces, squircles, one composer, quiet transcript, colour only for meaning and provider marks. Glass belongs on controls that float above content. `kit/clanker.css` has the tokens and the chat pieces. Restyle or drop the `.ck-` pieces when the idea asks for it, and set your own `--chat-bg` and `--surface` for paper, a table top or a desktop.
- **Family is not layout.** It means type, colour, tone and one or two recognisable details of today's chat (the squircle composer, the bubble, the thin spine). The composer may move, change shape or go away; never show more than one that is active. Don't copy the rail, the usage rings, the model names or the warning triangle from the pictures of today's product. The Visor pictures show an idea (select, then edit), not a look.
- **A real app, not a poster of one.** No marketing copy, no headline explaining the concept, no captions telling the viewer how clever it is. Only what the running app would say. Real labels, real menus, real states.
- **Restraint.** At rest, a file screen shows at most seven editing controls. No cards inside cards, no badge without a job, no invented statistics, no decorative gradients, no accent stripes on card edges, no tiny capitals above every heading. Use weight, spacing and alignment first.
- **Readable.** App text is 13px or larger (12px only for a timestamp or a unit). Contrast at least 4.5:1 in both themes.
- **Plain words.** Say "What Claude can see", not "context window". No tokens, worktrees, agents, MCP, prompts or repositories on the surface. A detail for experts may sit one step deeper.
- **Widescreen.** Design for 1440 × 900 and use the width with intent. It must also hold at 1280 × 720 and 1920 × 1080. The page itself never scrolls; panes inside it do.
- **Both themes.** The brief names the native one. The other is designed too, not inverted.
- **Usable.** Real buttons, links, inputs and headings; names on icon buttons; visible focus. Reveal nothing essential only on hover.

## How a version is made

```
sites/<slug>/
  site.json      { "title", "idea", "theme": "light"|"dark", "signature": "<title of the tenth screen>", "notes": { "<screen>": "<one sentence for Atlas>" } }
  site.css       the shared look of this version
  home.html …    the ten screens
```

Each page: `<!doctype html><html lang="en" data-theme="<native>">`, a real `<title>`, `<link rel="stylesheet" href="../../kit/clanker.css">`, `<link rel="stylesheet" href="site.css">`, `<script src="../../kit/frame.js" defer></script>`. A page may add its own `<style>`.

- Static HTML and CSS. `frame.js` is the only script; it syncs the theme and offers `data-set`, `data-var` and `data-play` (documented at the top of `kit/frame.ts`) so tabs, inspectors, sliders and the video really work. Also use what HTML does by itself: `popover`, `<dialog>`, `<details>`, `contenteditable`, range inputs.
- **Draw moving moments as settled states.** Dragging, holding space, arrow keys (Atlas uses them) and progress can't really run here. Show the state before and after with `data-set` or a link on a visible control. Every control you draw either does something or is a plausible button; nothing may look broken. A picture of the screen alone must explain it.
- Screens link to each other with ordinary links where the app would go there. Every screen can be reached by clicking, in several steps; `home.html` keeps to one to three quiet links and does not become a menu for this study.
- Icons: `<svg class="icon" aria-hidden="true"><use href="../../kit/icons.svg#file-text"></use></svg>` (Lucide). Provider marks: `<img class="mark" src="../../kit/marks/claude.svg" alt="">` (`codex`, `gemini`).
- Pictures: only `../../assets/`. Nothing from the internet, no data URLs over 4 KB, no generated pictures.
- Documents, PDF pages and spreadsheets are drawn in HTML so that they stay sharp and can be selected and edited.
- Check with `node scripts/atlas-standalone.mts check <slug>`; screenshots with `node scripts/atlas-standalone-shots.mts <slug>`.

### Additional Table v2 study

Open `/atlas/#standalone/table/engineering/v2` or select **Robot cell** in Files. The engineering tab is available only for proposals with an `engineering.html` screen. The ten shared comparison screens stay the same.
