# Icon artwork and provenance

Applies to the spoken call-sign snapshot. The registry keys and call-sign ledger do not change. The larger icon study sheet is review-only: [compare the nine study sets](index.html).

## Distribution notices

Atlas presents design studies for review. The dashboard carries this source ledger and the accompanying licences. The Marketplace and Open VSX release hold remains in place.

- **Marketplace / Open VSX:** The local package dry run produced a 171-member chat VSIX without Rust binaries or the optional fast OCCT kernel. It contains the modified drawings, for example the Microsoft source-control path in extension/media/context-icons.json, GitHub's draft-PR path in extension/media/github-view.js, and all four Upstash Context7 paths in extension/media/apps-hub.js. The copied extension/LICENSE.txt matches the root MPL-2.0 text byte-for-byte; this source ledger and the new icon notices are absent. The stager copies only the extension tree plus the root license. The other included vendor notices cover unrelated assets. Adding a regular comment to webview TypeScript that does not ship is not a remedy.
- **Cloudflare Atlas / dashboard** ships the ledger at /atlas/icon-sources.txt and the full notices under /redesign/icons/licenses/.
- **Scoped remedy requiring authorization:** Put a dedicated THIRD-PARTY-NOTICES.icons.txt in an explicitly shipped extension asset location, e.g. extensions/chat/media/, rather than modifying the project's MPL license or another vendor's notice. Include Microsoft/pinned asset attribution and the CC BY 4.0 link, any supplied notice/disclaimer, and a description of embedding/fitting changes; include the full GitHub and Upstash MIT notices below. Add a packaging assertion for the notices and expected contents, and check the actual ZIP and static manifest, not just the repository. In a second dry run, adding only that file to the disposable VSIX staging area yielded a 172-member archive; the sole added member was extension/media/THIRD-PARTY-NOTICES.icons.txt, and its content matched the staged bytes. No notice has been added to the product tree or its build scripts.
- **Brand clearance remains independent:** [Blender's published rules](https://www.blender.org/about/logo/) expressly separate its logo from the GPL and describe a complete, unaltered logo for third-party use; the standalone monochrome CAD glyph is not presumed cleared. [Anthropic's guidelines](https://assets.claude.com/f7874b435aabdaee5f836e888b4439b9b56a934b.pdf) require approval for use of its marks. Review the other linked brand conditions for the actual product/web contexts, especially marks sourced through a CC0 fallback. Confirm permission where necessary, otherwise use an approved non-logo or text identification in a separate authorized change. This ledger documents access and provenance, not permission.

## Application, provider and product marks

Brand marks identify their respective owners; inclusion does not imply affiliation, sponsorship, or reassignment of trademark rights. Existing ink treatment is preserved: white marks stay white, color provider marks retain their publisher colors, and editor controls inherit text color. A fitting transform outside the original paths handles non-24-unit art. Figma, Jira, Confluence and Stripe are fitted to their foregrounds rather than adding publisher artboard margins on top of the existing tile padding. A matched publisher asset is preferred; a Simple Icons monochrome fallback is identified explicitly. Each source link is the asset itself or the publisher document/kit exposing that asset, not a tracing.

| Call sign | Product | Artwork | Terms / guidelines | Selection |
|---|---|---|---|---|
| Acorn 1 | asana | [source](https://asana.com/assets/svg/icons.svg#icon--dots) | [terms](https://asana.com/brand) | Exact 32-unit white Home symbol used in Asana’s own brand-page footer. |
| Acorn 2 | atlassian | [source](https://cdn.jsdelivr.net/npm/simple-icons@16.41.0/icons/atlassian.svg) | [terms](https://www.atlassian.com/legal/trademark) | Simple Icons CC0 mono fallback. The two downloaded kit marks are blue, not mono white. |
| Acorn 6 | confluence | [source](https://atlassian.design/assets/5d5be4aae43e/logos/confluence_app.zip) | [terms](https://www.atlassian.com/legal/trademark) | apps-dark_Confluence_tile_brand_RGB.svg: original white foreground and native translation; the app already owns its tile. |
| Acorn 7 | context7 | [source](https://raw.githubusercontent.com/upstash/context7/17923a3d792f80fd04be2534adea5d182a59a22b/public/context7-icon.svg) | [terms](https://github.com/upstash/context7/blob/17923a3d792f80fd04be2534adea5d182a59a22b/LICENSE) | Official compact black-and-white icon (Upstash Context7). |
| Acorn 8 | figma | [source](https://static.figma.com/uploads/4fbf4d754dbbc027ba1530205f8747cd97d532e5) | [terms](https://www.figma.com/using-the-figma-brand/) | Figma Icon (Mono-line white).svg, not a tracing of the colored bars. |
| Anchor 2 | Blender | [source](https://raw.githubusercontent.com/blender/blender/e4ecdf4d6392468643211490c102eb6018458735/release/datafiles/icons_svg/blender.svg) | [terms](https://www.blender.org/about/logo/) | Official Blender monochrome interface glyph, paths and group transform preserved; inherits the CAD control’s ink. |
| Apple 2 | github | [source](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/mark-github-16.svg) | [terms](https://github.com/logos) | GitHub-published Octicon mark-github-16, MIT artwork; white in the existing tile. |
| Apple 4 | gmail | [source](https://cdn.jsdelivr.net/npm/simple-icons@16.41.0/icons/gmail.svg) | [terms](https://about.google/brand-resource-center/) | Simple Icons CC0 mono fallback. Google’s fetched product SVG is full color, not a mono variant. |
| Apple 5 | googlecalendar | [source](https://cdn.jsdelivr.net/npm/simple-icons@16.41.0/icons/googlecalendar.svg) | [terms](https://about.google/brand-resource-center/) | Simple Icons CC0 mono fallback. Google’s fetched product SVG is full color, not a mono variant. |
| Apple 6 | jira | [source](https://atlassian.design/assets/5d5be4aae43e/logos/jira_app.zip) | [terms](https://www.atlassian.com/legal/trademark) | apps-dark_Jira_tile_brand_RGB.svg: original white foreground and native translation; the app already owns its tile. |
| Apple 8 | linear | [source](https://static.linear.app/design-assets/Linear-Brand-Assets.zip?v=3) | [terms](https://linear.app/brand) | logo-light.svg, the official white logomark. |
| Arctic 1 | notion | [source](https://www.notion.so/images/notion-logo-block-main.svg) | [terms](https://notion.notion.site/Notion-Trademark-Usage-Guidelines-9826313c686a4f6e9d8a48347162714b) | Official two-tone block, including its white face (not flattened to a white silhouette). |
| Arctic 2 | playwright | [source](https://cdn.jsdelivr.net/npm/simple-icons@11.15.0/icons/playwright.svg) | [terms](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks) | Simple Icons CC0 mono fallback. Microsoft’s published Playwright artwork is the colored theatre masks; a matching one-color SVG could not be found. Replaces the generic browser drawing. |
| Arctic 5 | sentry | [source](https://sentry.io/branding/) | [terms](https://sentry.io/branding/) | White glyph path from the publisher’s SVG generator, glyph / light ink / transparent / no extra clear space; same viewBox as Download SVG. |
| Arctic 6 | slack | [source](https://cdn.jsdelivr.net/npm/simple-icons@11.15.0/icons/slack.svg) | [terms](https://slack.com/terms-of-service/slack-brand) | Simple Icons CC0 mono fallback. The public Slack CDN serves the four-color mark; its white octothorpe source was not retrievable from the brand portal. Replaces the speech-bubble placeholder. |
| Arctic 7 | stripe | [source](https://images.stripeassets.com/fzn2n1nzq965/1hgcBNd12BfT9VLgbId7By/01d91920114b124fb4cf6d448f9f06eb/favicon.svg) | [terms](https://stripe.com/legal/marks) | Exact white diagonal glyph from Stripe’s current press-page favicon; its purple tile is supplied by the app. |
| Arctic 8 | supabase | [source](https://cdn.jsdelivr.net/npm/simple-icons@16.41.0/icons/supabase.svg) | [terms](https://supabase.com/brand-assets) | Simple Icons CC0 mono fallback. The public lockup uses a colored gradient; the exact published white independent mark was not found. |
| Arctic 9 | vercel | [source](https://vercel.com/geist/brands/assets/vercel-symbol-white.svg) | [terms](https://vercel.com/geist/brands) | Official white symbol, preserve 115:100 ratio and both winding attributes. |
| Berry 9 | mark-github | [source](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/mark-github-16.svg) | [terms](https://github.com/logos) | GitHub Octicon mark-github (MIT). GitHub mention → GitHub brand mark. |
| Bronze 4 | tag | [source](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/tag-16.svg) | [terms](https://github.com/logos) | GitHub Octicon tag (MIT). Release → release tag. |
| Olive 2 | Claude Code | [source](https://unpkg.com/@lobehub/icons-static-svg@latest/icons/claudecode-color.svg) | [terms](https://assets.claude.com/f7874b435aabdaee5f836e888b4439b9b56a934b.pdf) | Reverted from the Claude starburst back to the Claude Code robot mark (exact path/fill `#D97757` matching `HEAD`, `extensions/chat/lib/acp-catalog.ts`, `apps/proposal/public/img/logos/claude.svg`, and `@lobehub/icons-static-svg` `claudecode-color.svg`). |
| Olive 3 | OpenAI Codex (unchanged) | [source](https://openai.com/brand/) | [terms](https://openai.com/brand/) | Not verified. The official Codex ZIP contains only black/white horizontal lockups. The [official product page](https://chatgpt.com/codex/) links its app icon as raster PNG, not a compact full-color SVG. Retained the existing unverified icon instead of cropping a lockup or tracing a raster. |
| Olive 4 | GitHub Copilot | [source](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/copilot-16.svg) | [terms](https://brand.github.com/brand-identity/copilot) | GitHub-published Octicon copilot-16, MIT artwork, trademark rights reserved. |
| Olive 5 | OpenAI Dots (unchanged) | [source](https://openai.com/brand/) | [terms](https://openai.com/brand/) | Not verified. No official compact Dots SVG or matching attributable Simple Icons source located. Existing in-app mascot retained rather than inventing artwork. |
| Olive 6 | Google Antigravity | [source](https://antigravity.google/favicon.svg) | [terms](https://about.google/brand-resource-center/) | Official multicolor Antigravity symbol, not Google Gemini. Only the favicon’s color-scheme backdrop omitted; masks, fills and geometry are preserved. |
| Olive 7 | xAI Grok | [source](https://grok.com/) | [terms](https://x.ai/brand) | Two standalone paths explicitly tagged mark in the publisher’s navigation lockup. Wordmark omitted; no favicon raster, HTML or filter effects. |
| Pepper 9 | cloudflare | [source](https://raw.githubusercontent.com/cloudflare/cloudflare-docs/f7342bbdedd35fa753ea11afa8dfadd969b45d0c/src/assets/logo.svg) | [terms](https://www.cloudflare.com/trademark/) | Verbatim publisher foregrounds and fills. Two-color Cloudflare cloud. |
| Pilot 9 | groq | [source](https://groq.com/favicon.svg) | [terms](https://groq.com/terms-of-use) | Verbatim publisher foregrounds and fills. Groq inference/voice transcription is distinct from xAI Grok. |

**Source exceptions:** Olive 3 (Codex) and Olive 5 (Dots) are the two unverified provider marks and remain unchanged. No cropped lockup, traced bitmap or substitute corporate logo was used. Olive 1 (Auto) and Apple 1 (Filesystem) describe generic product functions, not vendors. The Google gemini registry key names the Antigravity provider in this package; Pilot 9 is Groq, not xAI Grok.

**Connector fallback details.** Pinned [Simple Icons](https://simpleicons.org/) paths use the [CC0 dedication](https://creativecommons.org/publicdomain/zero/1.0/); that dedication does not license the underlying trademarks. Supporting publisher references: [Slack brand kit](https://slack.com/media-kit), [Google product marks](https://about.google/brand-resource-center/), [Microsoft Playwright](https://playwright.dev/), [Atlassian marks](https://atlassian.design/resources/logo-library), [Supabase brand assets](https://supabase.com/brand-assets). Slack is a registered trademark and service mark of Slack Technologies, Inc. Vercel is a trademark of Vercel, Inc.

## Git, GitHub objects and adjacent routine affordances

Git object *state* and GitHub interactions use GitHub’s **Octicons**. Editor operations use Microsoft’s **Codicons**. A chat navigation arrow opens the branch conversation; it is not shown as a commit. Non-Git concepts in a routine (handoff, permission gate, steer, participant) retain their actual semantics, rather than inventing Git events. Identical meanings in different controls deliberately reuse the same drawing. Some existing GitHub state drawings already match the official file.

| Call sign | Former label → meaning / exact glyph | Pinned artwork | Attribution |
|---|---|---|---|
| Berry 8 | Git diff → Codicon diff | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/diff.svg) | Microsoft · CC BY 4.0 |
| Blossom 3 | Issue → Octicon issue-opened | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/issue-opened-16.svg) | GitHub · MIT |
| Bonnet 6 | Pull request → Octicon git-pull-request | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/git-pull-request-16.svg) | GitHub · MIT |
| Cabin 5 | Routine worktree → Codicon worktree | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/worktree.svg) | Microsoft · CC BY 4.0 |
| Candle 2 | Worktree branch → Codicon git-branch | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/git-branch.svg) | Microsoft · CC BY 4.0 |
| Candle 3 | Worktree chip → Codicon worktree | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/worktree.svg) | Microsoft · CC BY 4.0 |
| Candle 5 | Branch → Codicon git-branch | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/git-branch.svg) | Microsoft · CC BY 4.0 |
| Candle 6 | Open → Codicon arrow-right | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/arrow-right.svg) | Microsoft · CC BY 4.0 |
| Canyon 1 | Branches → Codicon git-branch | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/git-branch.svg) | Microsoft · CC BY 4.0 |
| Canyon 3 | Fork → Codicon repo-forked | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/repo-forked.svg) | Microsoft · CC BY 4.0 |
| Carbon 1 | Branch → Codicon git-branch | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/git-branch.svg) | Microsoft · CC BY 4.0 |
| Carbon 3 | Commit → Codicon git-commit | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/git-commit.svg) | Microsoft · CC BY 4.0 |
| Carbon 6 | Issue → Octicon issue-opened | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/issue-opened-16.svg) | GitHub · MIT |
| Carbon 8 | Pr → Octicon git-pull-request | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/git-pull-request-16.svg) | GitHub · MIT |
| Cherry 1 | Branch → Codicon git-branch | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/git-branch.svg) | Microsoft · CC BY 4.0 |
| Comet 3 | Git → Codicon source-control | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/source-control.svg) | Microsoft · CC BY 4.0 |
| Coral 9 | Worktree → Codicon worktree | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/worktree.svg) | Microsoft · CC BY 4.0 |
| Dragon 3 | Versions and branch tree → Codicon git-branch | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/git-branch.svg) | Microsoft · CC BY 4.0 |
| Flame 1 | Branch toggle btn → Codicon git-branch | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/git-branch.svg) | Microsoft · CC BY 4.0 |
| Flame 2 | Commit toggle btn → Codicon git-commit | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/git-commit.svg) | Microsoft · CC BY 4.0 |
| Forest 1 | Alert info → Octicon info | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/info-16.svg) | GitHub · MIT |
| Forest 2 | Alert warn → Octicon alert | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/alert-16.svg) | GitHub · MIT |
| Forest 3 | Check → Octicon check | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/check-16.svg) | GitHub · MIT |
| Forest 4 | Comment → Octicon comment | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/comment-16.svg) | GitHub · MIT |
| Forest 5 | Copy → Octicon copy | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/copy-16.svg) | GitHub · MIT |
| Forest 6 | Issue closed → Octicon issue-closed | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/issue-closed-16.svg) | GitHub · MIT |
| Forest 7 | Issue open → Octicon issue-opened | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/issue-opened-16.svg) | GitHub · MIT |
| Forest 8 | Pr closed → Octicon git-pull-request-closed | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/git-pull-request-closed-16.svg) | GitHub · MIT |
| Forest 9 | Pr draft → Octicon git-pull-request-draft | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/git-pull-request-draft-16.svg) | GitHub · MIT |
| Garden 1 | Pr merged → Octicon git-merge | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/git-merge-16.svg) | GitHub · MIT |
| Garden 2 | Pr open → Octicon git-pull-request | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/git-pull-request-16.svg) | GitHub · MIT |
| Garden 3 | Reply → Octicon reply | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/reply-16.svg) | GitHub · MIT |
| Garden 4 | Spark → Octicon sparkle | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/sparkle-16.svg) | GitHub · MIT |
| Garden 5 | Tag → Octicon tag | [SVG](https://cdn.jsdelivr.net/npm/@primer/octicons@19.44.0/build/svg/tag-16.svg) | GitHub · MIT |
| Harbor 1 | Branches → Codicon git-branch | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/git-branch.svg) | Microsoft · CC BY 4.0 |
| Harbor 7 | Fork → Codicon repo-forked | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/repo-forked.svg) | Microsoft · CC BY 4.0 |
| Marble 5 | Git → Codicon source-control | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/source-control.svg) | Microsoft · CC BY 4.0 |
| Orbit 1 | Agents → Codicon organization | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/organization.svg) | Microsoft · CC BY 4.0 |
| Orbit 2 | Gate → Codicon shield | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/shield.svg) | Microsoft · CC BY 4.0 |
| Orbit 3 | Handoff → Codicon arrow-swap | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/arrow-swap.svg) | Microsoft · CC BY 4.0 |
| Orbit 4 | Merge → Codicon git-merge | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/git-merge.svg) | Microsoft · CC BY 4.0 |
| Orbit 5 | Split → Codicon repo-forked | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/repo-forked.svg) | Microsoft · CC BY 4.0 |
| Orbit 6 | Steer → Codicon compass | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/compass.svg) | Microsoft · CC BY 4.0 |
| Orbit 7 | Supervisor → Codicon person | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/person.svg) | Microsoft · CC BY 4.0 |
| Orbit 8 | Worktree → Codicon worktree | [SVG](https://cdn.jsdelivr.net/npm/@vscode/codicons@0.0.46-24/src/icons/worktree.svg) | Microsoft · CC BY 4.0 |

**Custom changes:** Koala 8 (Bolt) loses its enclosing border; Lotus 4 (Cloud) uses a single outline. For Koala 2/5/6, Meadow 5, Mercury 8, Monkey 4/8, Mirror 8 and Panda 1, the eight studies for each icon are alternatives only; the product keeps the existing glyph until a choice is made.

**Codicons attribution.** Microsoft Corporation. Source: [vscode-codicons](https://github.com/microsoft/vscode-codicons); licensed under [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/). The original paths are unchanged; inline viewBox, color inheritance and decorative accessibility attributes were fitted to their host controls.

Notion and the Notion logo are trademarks of Notion Labs, Inc. Sentry is a registered trademark of Functional Software, Inc. No separate brand approval is claimed.

**Octicons notice.** Octicons is a GitHub trademark; the icon artwork is distributed under the following MIT license:

```text
MIT License

Copyright (c) 2026 GitHub Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

**Upstash Context7 notice.** MIT from the [exact source commit](https://github.com/upstash/context7/blob/17923a3d792f80fd04be2534adea5d182a59a22b/LICENSE):

```text
The MIT License (MIT)

Copyright (c) 2021 Upstash, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Round 2 provenance check

The round-two catalog has 642 stable call signs. Existing source comparisons and exceptions are retained; a match to a community-packed path is not a match to a publisher-issued white SVG or a permission grant. Six connector drawings (Atlassian, Gmail, Google Calendar, Playwright, Slack, Supabase) currently use pinned Simple Icons art, not direct publisher-issued mono marks. Re-auditing those exact files cannot change that distinction.

A fresh search of [OpenAI’s brand system](https://openai.com/brand/), the [Codex product page](https://chatgpt.com/codex/) and the [Dots product page](https://chatgpt.com/dots/) did not establish a retrievable, attributable **compact product SVG** for Olive 3 or Olive 5. OpenAI’s [Dots announcement](https://openai.com/index/introducing-dots/) does serve a [compact SVG](https://images.ctfassets.net/kftzwdyauwt9/KKSjto3MtJguvsLQsM1Bp/1704a6937d22b1bb3cac38dc5f43f9df/dots-o.svg): it is the pale ring used as the poster in the character chooser, not labeled a reusable provider logo. The Codex product page labels its raster as the app icon; the official brand ZIP contains two horizontal SVG lockups. A wordmark lockup, website UI pictogram or raster is not an interchangeable app mark. No artwork was traced, cropped or replaced on that basis. No packaging or brand-clearance hold above has been lifted.

## Component variant artwork

Variants identify the icon set in the source of each design. Inline artwork is sized and coloured for its host component. In addition to Octicons, Lucide, Phosphor, Heroicons and Tabler, the previews include the following sets.

- [Radix Icons](https://github.com/radix-ui/icons) · [MIT](licenses/radix-LICENSE.txt)
- [Pixelarticons](https://github.com/halfmage/pixelarticons) · [MIT](licenses/pixelarticons-LICENSE.txt)
- [Fluent UI System Icons](https://github.com/microsoft/fluentui-system-icons) · [MIT](licenses/fluent-LICENSE.txt)
- [Material Symbols](https://github.com/google/material-design-icons) · [Apache 2.0](licenses/material-LICENSE.txt)
- [OpenMoji](https://openmoji.org/) 15.1.0 by OpenMoji authors and contributors · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The illustrations retain their original colours. Only presentation and instance IDs change.

## Candidates

Each file below is byte-for-byte identical to its named SVG in a version-pinned upstream author package. The separate HTML sheet presents it on dark and light fields at 16, 24 and 48 CSS pixels; the stylesheet changes only preview ink. A file digest authenticates these specific bytes, **not** rights to an unrelated logo. No sketch, generated SVG or product selection is included. Candidates and notices stay together as a review artifact.

| Set | Verified source tarball | License and notices |
|---|---|---|
| Heroicons | [`heroicons@2.2.0`](https://registry.npmjs.org/heroicons/-/heroicons-2.2.0.tgz) | MIT · [full upstream notice](licenses/heroicons-LICENSE.txt) |
| IBM Carbon | [`@carbon/icons@11.94.0`](https://registry.npmjs.org/@carbon/icons/-/icons-11.94.0.tgz) | Apache-2.0 · [full upstream notice](licenses/carbon-LICENSE.txt) |
| Iconoir | [`iconoir@7.12.2`](https://registry.npmjs.org/iconoir/-/iconoir-7.12.2.tgz) | MIT · [full upstream notice](licenses/iconoir-LICENSE.txt) |
| Lucide | [`lucide-static@1.94.0`](https://registry.npmjs.org/lucide-static/-/lucide-static-1.94.0.tgz) | ISC · [full upstream notice](licenses/lucide-LICENSE.txt) |
| Phosphor | [`@phosphor-icons/core@2.1.1`](https://registry.npmjs.org/@phosphor-icons/core/-/core-2.1.1.tgz) | MIT · [full upstream notice](licenses/phosphor-LICENSE.txt) |
| Tabler | [`@tabler/icons@3.61.0`](https://registry.npmjs.org/@tabler/icons/-/icons-3.61.0.tgz) | MIT · [full upstream notice](licenses/tabler-LICENSE.txt) |

The Lucide upstream notice includes both Lucide ISC and the inherited Feather MIT terms. Carbon artwork is supplied by IBM under Apache-2.0.

### Koala 2 · Anchor

| # | Idea / metaphor | Package · icon | License | Upstream SVG SHA-256 |
|---|---|---|---|---|
| 01 | Mooring anchor · Mooring | Lucide · [`anchor` (outline)](https://cdn.jsdelivr.net/npm/lucide-static@1.94.0/icons/anchor.svg) | ISC | `45fb99ad9154b78b507af119ed7545fc9d80b5e6635e9ff62367d04a30d45813` |
| 02 | Solid flukes · Mooring | Phosphor · [`anchor-simple` (fill)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/fill/anchor-simple-fill.svg) | MIT | `59f84fe1d7d7a15ecd86b442949ae87df5fc5e0a42d04f6943e9c6068baf5d20` |
| 03 | Admiralty anchor · Mooring | Tabler · [`anchor` (outline)](https://cdn.jsdelivr.net/npm/@tabler/icons@3.61.0/icons/outline/anchor.svg) | MIT | `f293ad220eb030d830702de59ab99c615cd68d8cd5a1ae9472ebdb3b6f0b6830` |
| 04 | Pinned location · Location | Heroicons · [`map-pin` (solid)](https://cdn.jsdelivr.net/npm/heroicons@2.2.0/24/solid/map-pin.svg) | MIT | `21a1fb7b1123b296b067d8cf6dc56195df606d15b74b8228771e8009fe03c1a3` |
| 05 | Magnetic hold · Attachment | Lucide · [`magnet` (outline)](https://cdn.jsdelivr.net/npm/lucide-static@1.94.0/icons/magnet.svg) | ISC | `1881bab5da788463599f061697e114ec637d7dde2b51811a0c9a1efbd3d8db91` |
| 06 | Pinned point · Location | Phosphor · [`push-pin` (duotone)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/duotone/push-pin-duotone.svg) | MIT | `b558ce57300e6d9108d525d045d63e1de64f575bcdaf4772f7f019f7b12000bc` |
| 07 | Linked point · Attachment | Iconoir · [`link` (outline)](https://cdn.jsdelivr.net/npm/iconoir@7.12.2/icons/regular/link.svg) | MIT | `84a5b6ae115d7afff785889a88d98a4615951a30f15984fb7b4e1644b8e8faed` |
| 08 | Saved position · Location | Lucide · [`bookmark` (outline)](https://cdn.jsdelivr.net/npm/lucide-static@1.94.0/icons/bookmark.svg) | ISC | `edb9cb075d9f1038f2c9670d7ba41bcded0923ada083335d0584a68ba2bd4e9a` |

### Koala 5 · Auth

| # | Idea / metaphor | Package · icon | License | Upstream SVG SHA-256 |
|---|---|---|---|---|
| 01 | Physical key · Credential | Heroicons · [`key` (solid)](https://cdn.jsdelivr.net/npm/heroicons@2.2.0/24/solid/key.svg) | MIT | `a5d41986fe29dd294ab1365d2c8480311b1a405e872c96d56d02a055973f1edc` |
| 02 | Fingerprint · Biometric | Iconoir · [`fingerprint` (outline)](https://cdn.jsdelivr.net/npm/iconoir@7.12.2/icons/regular/fingerprint.svg) | MIT | `b7d7167e5108b8ade494b64034286914b4b28ef40a4e90cb143a01a0f1a74baa` |
| 03 | Identity card · Identity | Phosphor · [`identification-card` (duotone)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/duotone/identification-card-duotone.svg) | MIT | `bc8cd160e651589885fedac0154c2c900401edb7d69488867b24b08ce5ea60d1` |
| 04 | Verified access · Verification | Tabler · [`shield-check` (outline)](https://cdn.jsdelivr.net/npm/@tabler/icons@3.61.0/icons/outline/shield-check.svg) | MIT | `d689cd6c01d72a1bd0ebb2cf90dd34fce868aa6d49d397aee598f5106a344b27` |
| 05 | Face scan · Biometric | Lucide · [`scan-face` (outline)](https://cdn.jsdelivr.net/npm/lucide-static@1.94.0/icons/scan-face.svg) | ISC | `ddc6a76d1336d615840376e6a8f08d28ef96e1f97819183efb838753e2e024e9` |
| 06 | Concealed password · Credential | Tabler · [`password` (outline)](https://cdn.jsdelivr.net/npm/@tabler/icons@3.61.0/icons/outline/password.svg) | MIT | `bbbb4c5d6b949082974737ae67e850ac6e4504238c2e808401a7609735064857` |
| 07 | Keyed padlock · Access gate | Phosphor · [`lock-key` (fill)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/fill/lock-key-fill.svg) | MIT | `0a12a30d74b447649cd0e3855b9a5131629e8c2cd499f58106c7a398d8dff0ca` |
| 08 | Sign in · Session | Iconoir · [`log-in` (outline)](https://cdn.jsdelivr.net/npm/iconoir@7.12.2/icons/regular/log-in.svg) | MIT | `0ff97c9e50d729e04ca1bfde8a622bb6db6752c13c458d80bbf5e1fd68af26e1` |

### Koala 6 · Backend

| # | Idea / metaphor | Package · icon | License | Upstream SVG SHA-256 |
|---|---|---|---|---|
| 01 | Server rack · Compute | Lucide · [`server` (outline)](https://cdn.jsdelivr.net/npm/lucide-static@1.94.0/icons/server.svg) | ISC | `beb2f391b85368d8caf1fc0a84bfe1674b635d86237746106569ce17699b9293` |
| 02 | Database drum · Storage | Phosphor · [`database` (fill)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/fill/database-fill.svg) | MIT | `4d58652b0dd16a1c6de08174c3ec6617da5d90dd2fa4d5f0147bfa44722fa5ec` |
| 03 | Network service · Service | Tabler · [`cloud-network` (outline)](https://cdn.jsdelivr.net/npm/@tabler/icons@3.61.0/icons/outline/cloud-network.svg) | MIT | `46b8bc1bd83be178ec7536dd4f34ca17bb73e9ea73dad3f451bad4f259667c68` |
| 04 | Command shell · Runtime | Heroicons · [`command-line` (outline)](https://cdn.jsdelivr.net/npm/heroicons@2.2.0/24/outline/command-line.svg) | MIT | `c7e67e51e62986aa267fda4607fa1f2f701dbe1a8aaa1042582aff9c8dce10d1` |
| 05 | API junction · Interface | IBM Carbon · [`api` (glyph)](https://cdn.jsdelivr.net/npm/@carbon/icons@11.94.0/svg/32/api.svg) | Apache-2.0 | `3bade4c934541b000310ab4a7d6744be649e6d7b4402f1b7567dd71cd26369f8` |
| 06 | API braces · Interface | Phosphor · [`brackets-curly` (regular)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/regular/brackets-curly.svg) | MIT | `170562ad2b247d86bf2b5fd727cf3f96681b0cbef92aab49346ec6e235802ca9` |
| 07 | Processor · Compute | Iconoir · [`cpu` (outline)](https://cdn.jsdelivr.net/npm/iconoir@7.12.2/icons/regular/cpu.svg) | MIT | `2d341f5699de7f8b940b6155d4e80073ead1078afa93b5dea80d9e4b3b4fe853` |
| 08 | Service stack · Stack | Tabler · [`stack-2` (outline)](https://cdn.jsdelivr.net/npm/@tabler/icons@3.61.0/icons/outline/stack-2.svg) | MIT | `729d3e264f4e2e9670cd86f4531141baa78eb94e975198228a8167c8a1eb0572` |

### Meadow 5 · Leaf

| # | Idea / metaphor | Package · icon | License | Upstream SVG SHA-256 |
|---|---|---|---|---|
| 01 | Leaf blade · Blade | Lucide · [`leaf` (outline)](https://cdn.jsdelivr.net/npm/lucide-static@1.94.0/icons/leaf.svg) | ISC | `eb41c8876866a07e9d020de6a4d128013549a4c554e4b2dfdfb141f7465fee38` |
| 02 | Solid leaf · Blade | Phosphor · [`leaf` (fill)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/fill/leaf-fill.svg) | MIT | `4158fa6059b4f921314b6cf638a094147a7577efa3d887fa929ec542d0359c91` |
| 03 | Lobed leaf · Blade | Tabler · [`leaf-maple` (outline)](https://cdn.jsdelivr.net/npm/@tabler/icons@3.61.0/icons/outline/leaf-maple.svg) | MIT | `06be79c63c63d788d5a6db7acfff12253a0679c91543c195f224f5a1275fdff7` |
| 04 | New shoot · Sprout | IBM Carbon · [`sprout` (glyph)](https://cdn.jsdelivr.net/npm/@carbon/icons@11.94.0/svg/32/sprout.svg) | Apache-2.0 | `4f74ac9eaf95bdc746e8b224ba59738414f674d63226c7abf5117ddcd079bdef` |
| 05 | Seedling · Sprout | Phosphor · [`plant` (duotone)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/duotone/plant-duotone.svg) | MIT | `36d1d5f41d065676bafc964857fdfe7255c378f6700b1712ac62c8d47c0263bd` |
| 06 | Conifer · Tree | Iconoir · [`pine-tree` (outline)](https://cdn.jsdelivr.net/npm/iconoir@7.12.2/icons/regular/pine-tree.svg) | MIT | `69a0d477a755e549a6436ad402c7282d46f187a38f3e837e4e5c4d9faed6d758` |
| 07 | Clover leaflets · Blade | Lucide · [`clover` (outline)](https://cdn.jsdelivr.net/npm/lucide-static@1.94.0/icons/clover.svg) | ISC | `c04c7001e22feaf9fb8e3a7a1ea963f8b4264366808efb5fd7648427a894708f` |
| 08 | Grain head · Stalk | IBM Carbon · [`wheat` (glyph)](https://cdn.jsdelivr.net/npm/@carbon/icons@11.94.0/svg/32/wheat.svg) | Apache-2.0 | `43804bc10691267560ffd325741a586f781f5e4b880d7d9e80a330713edfda8e` |

### Mercury 8 · Neural

| # | Idea / metaphor | Package · icon | License | Upstream SVG SHA-256 |
|---|---|---|---|---|
| 01 | Sparse graph · Nodes | Phosphor · [`graph` (regular)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/regular/graph.svg) | MIT | `0a863bd9d39960eb220400400332ee1b3ada0e6ce309b89b202bb0784e4e28aa` |
| 02 | Brain and traces · Anatomy | Lucide · [`brain-circuit` (outline)](https://cdn.jsdelivr.net/npm/lucide-static@1.94.0/icons/brain-circuit.svg) | ISC | `47a1c59d0d9622b008e39e1f500f10933da2ceb362f3c4b4936e4a0de0eddbac` |
| 03 | Radial network · Nodes | Tabler · [`topology-star-3` (outline)](https://cdn.jsdelivr.net/npm/@tabler/icons@3.61.0/icons/outline/topology-star-3.svg) | MIT | `46ff89cf178e1c691cfce34e48673afb799701dff0a12cd4a3e238db10443404` |
| 04 | Cortex · Anatomy | Iconoir · [`brain` (outline)](https://cdn.jsdelivr.net/npm/iconoir@7.12.2/icons/regular/brain.svg) | MIT | `6554ae3dac728b400dc30a22d933fb97275f0e5b8b29fce761f690312fe2399a` |
| 05 | Branching decisions · Tree | IBM Carbon · [`decision-tree` (glyph)](https://cdn.jsdelivr.net/npm/@carbon/icons@11.94.0/svg/32/decision-tree.svg) | Apache-2.0 | `abbc2ba750cd8e81ff62cca34cd86f7fc20586efd4b24ceef9f4913b6b246219` |
| 06 | Three-node chain · Nodes | Heroicons · [`share` (outline)](https://cdn.jsdelivr.net/npm/heroicons@2.2.0/24/outline/share.svg) | MIT | `036b1908bbb0c4ae0f95a980a52b71a02396ef1851b75b8ee9d986aefcfbf55c` |
| 07 | Circuit traces · Circuit | Phosphor · [`circuitry` (duotone)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/duotone/circuitry-duotone.svg) | MIT | `7d071183a0df4c5fc2053d0bb5d70ecb68f1f394b5ec8baa384c54146ee9f499` |
| 08 | Split signal · Tree | Lucide · [`git-fork` (outline)](https://cdn.jsdelivr.net/npm/lucide-static@1.94.0/icons/git-fork.svg) | ISC | `63708dbecbdb5d0fcf25b32921a87b93c9b036109418b19c25492b945445af5e` |

### Monkey 4 · Rocket

| # | Idea / metaphor | Package · icon | License | Upstream SVG SHA-256 |
|---|---|---|---|---|
| 01 | Liftoff · Vehicle | Phosphor · [`rocket-launch` (fill)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/fill/rocket-launch-fill.svg) | MIT | `fed02fcf57da975870e6898085b8e469a695dafac38ddae2d92b169678c661a9` |
| 02 | Diagonal rocket · Vehicle | Lucide · [`rocket` (outline)](https://cdn.jsdelivr.net/npm/lucide-static@1.94.0/icons/rocket.svg) | ISC | `0db336e6bcf6300fd0cbd60920fdb3344cb2c83daaf668e17c2afc90b7664421` |
| 03 | Vertical rocket · Vehicle | Phosphor · [`rocket` (duotone)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/duotone/rocket-duotone.svg) | MIT | `c3be115f1b9ec08db65b9ad3214407eb6cf2da1a5943b7425a5410b490c8059b` |
| 04 | Fast trajectory · Flight path | Tabler · [`comet` (outline)](https://cdn.jsdelivr.net/npm/@tabler/icons@3.61.0/icons/outline/comet.svg) | MIT | `31c4d499e457813db5de9300ce4e042855b463cf6fd0ca25a44b176baa86458b` |
| 05 | Paper flight · Flight path | Heroicons · [`paper-airplane` (solid)](https://cdn.jsdelivr.net/npm/heroicons@2.2.0/24/solid/paper-airplane.svg) | MIT | `487e52b3ce737ef72c8e663093abb28512da884e5cee83f0a3a3cf2072fabda9` |
| 06 | Orbit · Destination | Iconoir · [`planet-sat` (outline)](https://cdn.jsdelivr.net/npm/iconoir@7.12.2/icons/regular/planet-sat.svg) | MIT | `47b94ceb54de14a3bb040378052cc5e1ac3f1a6cbba1afc7f6522b3daafd7306` |
| 07 | Thrust · Propulsion | Phosphor · [`flame` (duotone)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/duotone/flame-duotone.svg) | MIT | `2af8e02aa067e805d891f457bb07006cdbe58d04b57983f746c5f2cd3a84b12f` |
| 08 | Orbiting payload · Payload | Tabler · [`satellite` (outline)](https://cdn.jsdelivr.net/npm/@tabler/icons@3.61.0/icons/outline/satellite.svg) | MIT | `c8c90ac8f7bf2b23229edb359b83b1139932d96d0c365fc572b2c7b0645dad8b` |

### Monkey 8 · Sheet metal

| # | Idea / metaphor | Package · icon | License | Upstream SVG SHA-256 |
|---|---|---|---|---|
| 01 | Angled return · Formed profile | Iconoir · [`sweep-3d` (outline)](https://cdn.jsdelivr.net/npm/iconoir@7.12.2/icons/regular/sweep-3d.svg) | MIT | `273ec62b4205d5591a70f7a06f4e8c7f3447d0412cb42b3c722e1b2f6342104c` |
| 02 | Bend radius · Cross-section | Tabler · [`border-corner-ios` (outline)](https://cdn.jsdelivr.net/npm/@tabler/icons@3.61.0/icons/outline/border-corner-ios.svg) | MIT | `b770fca488ad37a1e560ed7dcd316fe0e42707827cfed16eb42af8cfff14253f` |
| 03 | Unfolded blank · Flat pattern | Tabler · [`cube-unfolded` (outline)](https://cdn.jsdelivr.net/npm/@tabler/icons@3.61.0/icons/outline/cube-unfolded.svg) | MIT | `d04ccfc474d60acf277959cf7dbe7657b9f6cadd7fa75667a56667c007e4ad53` |
| 04 | Bend angle · Cross-section | Lucide · [`angle` (outline)](https://cdn.jsdelivr.net/npm/lucide-static@1.94.0/icons/angle.svg) | ISC | `a83e7cc45dd4958855cf985db350e6259f2fdddaf9d970183e24ae0b6abfccf3` |
| 05 | Rolled surface · Formed profile | Iconoir · [`bridge-surface` (outline)](https://cdn.jsdelivr.net/npm/iconoir@7.12.2/icons/regular/bridge-surface.svg) | MIT | `a8d71d3120ebaff11caf3f49ff61f9d1892130363065828ea102ab8bcca15456` |
| 06 | Accordion fold · Formed profile | Phosphor · [`map-trifold` (duotone)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/duotone/map-trifold-duotone.svg) | MIT | `51fc6df1cb4a67fcf8ec828735f3d2eb163c14d998b2bd34b1507782bf40bb5c` |
| 07 | Shear the blank · Cutting operation | Heroicons · [`scissors` (outline)](https://cdn.jsdelivr.net/npm/heroicons@2.2.0/24/outline/scissors.svg) | MIT | `d27324a1b28daea3c109415ea34b6d4aea7c942f36b6969f36e0a4140b2a9fff` |
| 08 | Fold operation · Bending operation | IBM Carbon · [`vertical--fold` (glyph)](https://cdn.jsdelivr.net/npm/@carbon/icons@11.94.0/svg/32/vertical--fold.svg) | Apache-2.0 | `17e394ecd1baaf96f8e346297da7a16a8e4bbf8614aa4e99562559db0762a102` |

### Mirror 8 · 3D print

| # | Idea / metaphor | Package · icon | License | Upstream SVG SHA-256 |
|---|---|---|---|---|
| 01 | Open-frame printer · Machine | Lucide · [`printer-3d` (outline)](https://cdn.jsdelivr.net/npm/lucide-static@1.94.0/icons/printer-3d.svg) | ISC | `eaa78fa90327c764dbdef5095cc8b0094e77311a1dfafc8c126128af3e98a96e` |
| 02 | Extrusion · Deposition | Iconoir · [`extrude` (outline)](https://cdn.jsdelivr.net/npm/iconoir@7.12.2/icons/regular/extrude.svg) | MIT | `017381e5c50840474053bc6f8da7892f55e8135a1cc99c2ea751d8192049a9d1` |
| 03 | Printable mesh · Mesh | IBM Carbon · [`3D-print-mesh` (glyph)](https://cdn.jsdelivr.net/npm/@carbon/icons@11.94.0/svg/32/watson-health/3D-print-mesh.svg) | Apache-2.0 | `3b1ed7ceac4305fd692f2edcc38af37d933b9b0948807c134af2fd27ebd15459` |
| 04 | Add a layer · Deposition | Phosphor · [`stack-plus` (duotone)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/duotone/stack-plus-duotone.svg) | MIT | `853fb8485e118e7dd227781ac19ba880247d634732a759c09251a91561595862` |
| 05 | Tapered print · Output | Tabler · [`frustum` (outline)](https://cdn.jsdelivr.net/npm/@tabler/icons@3.61.0/icons/outline/frustum.svg) | MIT | `0700e885ab66d36e4ab2fa98f518b2ecc8098e793bd6a0b0fe93e9490aece371` |
| 06 | Stacked layers · Deposition | Heroicons · [`square-3-stack-3d` (solid)](https://cdn.jsdelivr.net/npm/heroicons@2.2.0/24/solid/square-3-stack-3d.svg) | MIT | `d02da05bdab32e6d418132152fc9870c0b0122401241d394a238e97151a198f7` |
| 07 | Volume in frame · Build volume | Phosphor · [`cube-focus` (regular)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/regular/cube-focus.svg) | MIT | `b7fa0ddf7a385c3ad752a31fac52fddf98884d777c820a66d9dcbb0a8680c480` |
| 08 | Changing sections · Deposition | Iconoir · [`loft-3d` (outline)](https://cdn.jsdelivr.net/npm/iconoir@7.12.2/icons/regular/loft-3d.svg) | MIT | `f17867b2bbace845540049055eafe43fe2ed76f5214adaea805e1b94f4e29eba` |

### Panda 1 · Secret drop

| # | Idea / metaphor | Package · icon | License | Upstream SVG SHA-256 |
|---|---|---|---|---|
| 01 | Vault door · Secure store | IBM Carbon · [`bank--vault` (glyph)](https://cdn.jsdelivr.net/npm/@carbon/icons@11.94.0/svg/32/bank--vault.svg) | Apache-2.0 | `d0c645860912e00e2e9411c256fbcb77aa0322e24b1af2acb18379d86406d9db` |
| 02 | Keyhole · Access | Phosphor · [`keyhole` (fill)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/fill/keyhole-fill.svg) | MIT | `a74747142d3f29900cbf7c4c56e40545a0f23551ebee877861823bdb46a0188c` |
| 03 | Keychain key · Credential | Lucide · [`key-round` (outline)](https://cdn.jsdelivr.net/npm/lucide-static@1.94.0/icons/key-round.svg) | ISC | `b195af686e1bffa6586391b7bbcee6c43bb2c20699005042ecc390a545176b42` |
| 04 | Locked folder · Secure store | Tabler · [`folder-lock` (outline)](https://cdn.jsdelivr.net/npm/@tabler/icons@3.61.0/icons/outline/folder-lock.svg) | MIT | `1dbbe3c8cc354acb1d1aebbed9b10dfa4184d69ef0007aa784dfd90a24cb7ca1` |
| 05 | Drop into inbox · Deposit | Heroicons · [`inbox-arrow-down` (solid)](https://cdn.jsdelivr.net/npm/heroicons@2.2.0/24/solid/inbox-arrow-down.svg) | MIT | `f56018c006890c136e4728b7fd988ce3238b93c5b69707c45a6e8ab0c8bd5820` |
| 06 | Lockbox · Secure store | Iconoir · [`safe` (outline)](https://cdn.jsdelivr.net/npm/iconoir@7.12.2/icons/regular/safe.svg) | MIT | `42c796bc26601fece5229086f3e57e7a7789472336e608fe696ac331de876fe2` |
| 07 | Keyed padlock · Access | Phosphor · [`lock-key` (duotone)](https://cdn.jsdelivr.net/npm/@phosphor-icons/core@2.1.1/assets/duotone/lock-key-duotone.svg) | MIT | `f2359ca4afe2cb03d25e9ce10cf088a046102cee60f5613dfed7d3f228c97c39` |
| 08 | Keep private · Privacy | Lucide · [`eye-off` (outline)](https://cdn.jsdelivr.net/npm/lucide-static@1.94.0/icons/eye-off.svg) | ISC | `2fdc4339086573a8675e41c0f470c52c9517c79ec6b6e8997ded370942899ae2` |
