// Atlas redesign round: feedback ledger -> family lanes -> one Astra brief per lane -> Dots dispatch.
// Process and rules: apps/atlas/redesign/README.md. Usage:
//   node scripts/atlas-redesign.mts sync                 add missing components to the ledger, keep all feedback
//   node scripts/atlas-redesign.mts status               per-family review progress
//   node scripts/atlas-redesign.mts plan   [--lanes 10]  print the lane split
//   node scripts/atlas-redesign.mts briefs [--lanes 10]  write _work/atlas-redesign/lane-NN.md + plan.json
//   node scripts/atlas-redesign.mts dispatch [--lanes 10] [--family "<title>"] [--only 3,7] [--send]   dry run unless --send
//   node scripts/atlas-redesign.mts audit                after landing: every direction covers every family member
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { COMPONENT_GROUPS } from '../apps/atlas/component-specimens.ts';

const root = path.resolve(import.meta.dirname, '..');
const ledgerPath = path.join(root, 'apps/atlas/redesign/feedback.md');
const workDir = path.join(root, '_work/atlas-redesign');
const ICONS = 'Icons';
const CROSS = 'Cross-cutting';
const VERDICTS = ['redesign', 'tweak', 'keep'] as const;
const HEAD = '| Sign | Component | ID | Verdict | Alexander said | Direction |\n|---|---|---|---|---|---|';

// Family-wide design directions. Each is one filename shared by every member of a family, so the
// Atlas family switcher can flip a whole family at once. Round 1 (2026-12-21) was rejected because six
// loosely described directions converged on one muted, box-less look with recycled icons; each direction
// now carries a fixed style profile that contrasts with every other direction on most axes.
type Profile = { colour: string; container: string; shape: string; type: string; density: string; icons: string; composition: string };
export const DIRECTIONS: { prefix: string; count: number; name: string; basis: string; slug: string; profile?: Profile }[] = [
  { prefix: 'fb1', count: 1, slug: 'framed', name: 'Feedback · Clanker-native', basis: "Fix exactly what Alexander said, inside today's Clanker visual language.",
    profile: { colour: "Clanker's current accent palette", container: 'filled card with hairline border', shape: '10–12 px squircle', type: 'system UI, current sizes', density: 'as today', icons: 'Lucide (ISC), 1.5 px outline', composition: 'framed: everything inside one clear card; header row, body, action row' } },
  { prefix: 'fb2', count: 1, slug: 'inline', name: 'Feedback · containerless', basis: 'Fix exactly what Alexander said, with no box at all.',
    profile: { colour: 'one accent, only on the primary action', container: 'none: inline row, text and thin rules only', shape: 'small 4 px controls', type: 'system UI, larger heading, lighter body', density: 'compact, single line where possible', icons: 'Tabler (MIT) outline', composition: 'inline: the smallest single line or row that still shows every function' } },
  { prefix: 'mono', count: 1, slug: 'ledger', name: 'Monochrome', basis: 'The ONLY grayscale direction. No hue except provider brand marks and the cloud icon.',
    profile: { colour: 'pure grayscale', container: '1 px hairline outline box', shape: 'sharp 2–4 px corners', type: 'grotesk with monospace for data', density: 'compact, tabular', icons: 'Material Symbols Outlined (Apache-2.0), weight 300', composition: 'expanded reference sheet: every detail visible at once, labelled like a spec table' } },
  { prefix: 'bold', count: 1, slug: 'hero', name: 'Bold', basis: 'Loud and confident: colour is the design.',
    profile: { colour: 'saturated colour fields, one strong hue per state type, white text on colour', container: 'full-bleed colour block', shape: 'pills and 20 px+ radius', type: 'heavy display weight 700–800, large', density: 'airy', icons: 'Phosphor Fill (MIT)', composition: 'stacked hero: one oversized key element (number, glyph, title or chart) on top, details below' } },
  { prefix: 'v1glass', count: 1, slug: 'island', name: 'V1 · Liquid Glass & Dynamic Island', basis: 'The V1 plan taken literally: Liquid Glass materials, Dynamic Island motion language (docs/dynamic-island-composer-spec.md).',
    profile: { colour: 'translucent tinted material, colour comes from the material', container: 'glass with blur and specular edge, islands and capsules', shape: 'continuous-curvature squircle, capsules', type: 'SF-like system, tight tracking', density: 'medium', icons: 'Heroicons (MIT) outline', composition: 'floating island: an elevated glass capsule detached from the page, expanding from compact to full' } },
  { prefix: 'v1guide', count: 1, slug: 'guide', name: 'V1 · proficiency level 1', basis: 'For a non-developer on day one (see Lima 3): plain words, a one-line explanation, a "Learn more" link and friendly illustration.',
    profile: { colour: 'soft friendly colour coding, always with a word label', container: 'soft filled panel with a small illustration', shape: 'generous 16 px radius', type: 'large readable 15–16 px, plain language rewrite', density: 'airy, explanation line included', icons: 'Phosphor Duotone (MIT)', composition: 'split: a friendly illustration or big icon column on the left, plain-language explanation and actions on the right' } },
  { prefix: 'x1', count: 1, slug: 'world-a', name: 'Not Clanker at all · world A', basis: "Ignore Clanker entirely. Render the component as it would exist in the family's assigned design world A." },
  { prefix: 'x2', count: 1, slug: 'world-b', name: 'Not Clanker at all · world B', basis: "Ignore Clanker entirely. Render the component as it would exist in the family's assigned design world B." },
];
const SPLIT = [['fb1', 'fb2', 'mono', 'bold'], ['v1glass', 'v1guide', 'x1', 'x2']];
// Two foreign design worlds per family, all different, so experimental work never converges across lanes.
const WORLDS = [
  'Swiss International Typographic Style poster: grotesk, red and black, strict grid, no boxes',
  '1984 Macintosh System 1: 1-bit black and white, pixel icons on a 16 px grid, dithering, window chrome',
  'Teenage Engineering hardware: OP-1 orange and grey, tiny uppercase labels, knobs, LCD readouts',
  'Amber CRT terminal UI: monospace, box-drawing characters, scanlines, keyboard hints',
  'Bloomberg Terminal: black, dense, amber and cyan data, function-key labels',
  'Material You: tonal surfaces, dynamic colour, large rounded shapes, FABs',
  'Windows Metro tiles: flat solid colour tiles, big light type, no chrome',
  'Playful game UI: chunky outlines, bright primaries, bouncy badges, sticker icons',
  'Japanese editorial magazine: serif and sans mix, vertical rhythm, red accents, generous margins',
  'Neumorphism soft UI: extruded light and shadow on one surface colour',
  'Skeuomorphic hardware: brushed metal, LEDs, physical toggles and screws',
  'Aviation glass cockpit: black, green, magenta and cyan symbology, tapes and annunciators',
  'Blueprint engineering drawing: blue field, white linework, dimension callouts, title block',
  'Dieter Rams / Braun: warm greys, a single orange or green accent, grid of round controls',
  'Y2K Aqua: gel buttons, gloss, pinstripes, chrome',
  'Brutalist web: raw HTML look, thick black borders, default blue links, offset hard shadows',
  'Memphis 1980s: geometric shapes, pastels with black, squiggles and confetti',
  'Car infotainment: dark, huge touch targets, glanceable large numbers, map-like depth',
];
const worldSlug = (world: string) => world.split(':')[0].toLowerCase().replace(/[^a-z0-9 ]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).join('-');
export const fileFor = (prefix: string, family: string) => {
  const d = DIRECTIONS.find(x => x.prefix === prefix)!;
  return prefix + '-' + (d.profile ? d.slug : worldSlug(worldsFor(family)[prefix as 'x1' | 'x2']));
};
const worldsFor = (family: string) => {
  const i = Math.max(0, COMPONENT_GROUPS.findIndex(g => g.title === family));
  return { x1: WORLDS[(2 * i) % WORLDS.length], x2: WORLDS[(2 * i + 1) % WORLDS.length] };
};

type Row = { section: string; sign: string; title: string; id: string; verdict: string; said: string; direction: string };
type Ledger = { notes: Map<string, string[]>; rows: Row[] };
type Unit = { family: string; prefixes: string[]; members: Row[] };
type Sent = { family: string; prefixes: string[]; brief: string; at: string };
const sentPath = path.join(workDir, 'sent.json');
const readSent = (): Sent[] => fs.existsSync(sentPath) ? JSON.parse(fs.readFileSync(sentPath, 'utf8')) : [];

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n+/g, ' ').trim();
const uncell = (s: string) => s.replace(/\\\|/g, '|').trim();
const filesPer = (prefixes: string[]) => DIRECTIONS.filter(d => prefixes.includes(d.prefix)).reduce((n, d) => n + d.count, 0);
const unitLoad = (u: Unit) => u.members.length * filesPer(u.prefixes);

export function parseLedger(text: string): Ledger {
  const ledger: Ledger = { notes: new Map(), rows: [] };
  let section = '';
  for (const line of text.split('\n')) {
    const heading = /^## (.+)$/.exec(line);
    if (heading) { section = heading[1].trim(); continue; }
    if (/^- \S/.test(line) && !line.startsWith('- _')) ledger.notes.set(section, [...(ledger.notes.get(section) ?? []), line.slice(2).trim()]);
    if (!line.startsWith('| ') || line.startsWith('| Sign ') || line.startsWith('|---')) continue;
    const cells = line.slice(1, line.trimEnd().endsWith('|') ? line.trimEnd().length - 1 : undefined).split(/(?<!\\)\|/).map(uncell);
    const [sign, title = '', id = '', verdict = '', said = '', direction = ''] = cells;
    if (sign) ledger.rows.push({ section, sign, title, id: id.replace(/`/g, ''), verdict: verdict.toLowerCase(), said, direction });
  }
  return ledger;
}

function renderLedger(ledger: Ledger) {
  const notes = (section: string, hint: string) => {
    const list = ledger.notes.get(section) ?? [];
    return list.length ? list.map(s => '- ' + s) : [`- _${hint}_`];
  };
  const out = [INTRO.trimEnd(), '', '## ' + CROSS, '', ...notes(CROSS, 'Feedback that applies to many families goes here, one bullet each.'), ''];
  for (const section of [...COMPONENT_GROUPS.map(g => g.title), ICONS]) {
    out.push('## ' + section, '');
    out.push(...notes(section, section === ICONS ? 'Icon notes: rules for whole icon groups.' : 'Family notes: what applies to every member of this family.'), '');
    out.push(HEAD);
    for (const r of ledger.rows.filter(r => r.section === section)) {
      out.push(`| ${r.sign} | ${cell(r.title)} | \`${r.id}\` | ${r.verdict} | ${cell(r.said)} | ${cell(r.direction)} |`);
    }
    out.push('');
  }
  return out.join('\n');
}

const INTRO = `# Atlas redesign feedback ledger

Alexander's verdict on every Atlas component, kept by the coordinating agent while he reviews the map. Process: [README.md](README.md).
Every component gets variants. The verdict sets how far they may move: \`redesign\` (he dislikes it), \`tweak\` (mostly fine, named fix), \`keep\` (he likes it: vary it, keep what he likes), empty = not reviewed yet.
Each section is a **family**: its members share family-wide design directions, switched together in Atlas. Bullets under a section heading are family notes.
"Alexander said" keeps his words (trimmed, not reworded). "Direction" is the coordinator's brief. Rows are refreshed by \`node scripts/atlas-redesign.mts sync\`.
`;

function readLedger(): Ledger {
  return fs.existsSync(ledgerPath) ? parseLedger(fs.readFileSync(ledgerPath, 'utf8')) : { notes: new Map(), rows: [] };
}

function sync() {
  const old = readLedger();
  const bySign = new Map(old.rows.map(r => [r.sign, r]));
  const rows: Row[] = [];
  for (const group of COMPONENT_GROUPS) for (const s of group.items) {
    const prev = bySign.get(s.callSign);
    bySign.delete(s.callSign);
    rows.push({ section: group.title, sign: s.callSign, title: s.title, id: s.id, verdict: prev?.verdict ?? '', said: prev?.said ?? '', direction: prev?.direction ?? '' });
  }
  // Icon rows are added by hand when Alexander names one; anything else unknown is kept, never dropped.
  for (const r of bySign.values()) rows.push({ ...r, section: COMPONENT_GROUPS.some(g => g.title === r.section) ? r.section : ICONS });
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  fs.writeFileSync(ledgerPath, renderLedger({ notes: old.notes, rows }));
  console.log(`Ledger: ${path.relative(root, ledgerPath)} · ${rows.length} rows`);
}

function check(ledger: Ledger) {
  const bad = ledger.rows.filter(r => r.verdict && !(VERDICTS as readonly string[]).includes(r.verdict));
  for (const r of bad) console.error(`${r.sign}: unknown verdict "${r.verdict}" (use ${VERDICTS.join(', ')})`);
  if (bad.length) process.exit(1);
}

function status() {
  const ledger = readLedger();
  check(ledger);
  const count = (rows: Row[], v: string) => rows.filter(r => r.verdict === v).length;
  console.table([...new Set(ledger.rows.map(r => r.section))].map(section => {
    const rows = ledger.rows.filter(r => r.section === section);
    return { family: section, total: rows.length, reviewed: rows.filter(r => r.verdict).length, redesign: count(rows, 'redesign'), tweak: count(rows, 'tweak'), keep: count(rows, 'keep'), notes: ledger.notes.get(section)?.length ?? 0 };
  }));
  console.log(`Cross-cutting notes: ${ledger.notes.get(CROSS)?.length ?? 0}`);
}

// A lane owns whole families (all directions) or one direction half of a large family, so one agent
// designs each direction across every member. Split the heaviest unit while that lowers the busiest
// lane, then pack largest-first onto the lightest lane.
export function planLanes(rows: Row[], maxLanes: number, sent: Sent[] = []) {
  const done = (family: string) => new Set(sent.filter(u => u.family === family).flatMap(u => u.prefixes));
  let units: Unit[] = COMPONENT_GROUPS.map(g => ({ family: g.title, prefixes: DIRECTIONS.map(d => d.prefix).filter(p => !done(g.title).has(p)), members: rows.filter(r => r.section === g.title) }))
    .filter(u => u.members.length && u.prefixes.length);
  if (!units.length) return [];
  const pack = (list: Unit[]) => {
    const lanes: Unit[][] = Array.from({ length: Math.min(maxLanes, list.length) }, () => []);
    const load = (lane: Unit[]) => lane.reduce((n, u) => n + unitLoad(u), 0);
    for (const u of [...list].sort((a, b) => unitLoad(b) - unitLoad(a))) lanes.reduce((a, b) => load(b) < load(a) ? b : a).push(u);
    return { lanes, max: Math.max(...lanes.map(load)) };
  };
  // Keep splitting the heaviest whole family; a single split may not help until a second one lands.
  let best = pack(units);
  for (;;) {
    const heavy = units.filter(u => u.prefixes.length === DIRECTIONS.length).sort((a, b) => unitLoad(b) - unitLoad(a))[0];
    if (!heavy) break;
    units = [...units.filter(u => u !== heavy), ...SPLIT.map(prefixes => ({ ...heavy, prefixes }))];
    const packed = pack(units);
    if (packed.max < best.max) best = packed;
  }
  // Keep map order inside and across lanes so lane numbers read top-left to bottom-right.
  const order = (u: Unit) => COMPONENT_GROUPS.findIndex(g => g.title === u.family) * 10 + (u.prefixes[0] === 'v1' ? 1 : 0);
  return best.lanes.map(l => l.sort((a, b) => order(a) - order(b))).sort((a, b) => order(a[0]) - order(b[0]));
}

function lanesFromArgs() {
  const i = process.argv.indexOf('--lanes');
  const n = i > 0 ? Number(process.argv[i + 1]) : 10;
  if (!Number.isInteger(n) || n < 1 || n > 10) throw Error('--lanes must be 1-10');
  const ledger = readLedger();
  check(ledger);
  // --family "<title>" plans one family alone (e.g. a pilot); families/prefixes already sent are skipped.
  const family = process.argv.includes('--family') ? process.argv[process.argv.indexOf('--family') + 1] : null;
  if (family && family !== ICONS && !COMPONENT_GROUPS.some(g => g.title === family)) throw Error('Unknown family: ' + family);
  // Icons are not variant targets: named icon rows get one dedicated lane (fix brand/git marks, draw candidates).
  const sent = readSent();
  const iconRows = ledger.rows.filter(r => r.section === ICONS && r.verdict);
  const iconLane = iconRows.length && !sent.some(u => u.family === ICONS) && (!family || family === ICONS);
  const lanes = family === ICONS ? [] : planLanes(ledger.rows.filter(r => !family || r.section === family), n - (iconLane ? 1 : 0), sent);
  if (iconLane) lanes.push([{ family: ICONS, prefixes: ['icons'], members: iconRows }]);
  return { ledger, lanes };
}

const describe = (u: Unit) => u.family === ICONS ? `Icons: ${u.members.length} named icons + every brand and git mark` : `${u.family} [${u.prefixes.join('+')}] ${u.members.length}×${filesPer(u.prefixes)}`;

function plan() {
  const { lanes } = lanesFromArgs();
  for (const u of readSent()) console.log(`Sent ${u.at.slice(0, 16)} · ${u.family} [${u.prefixes.join('+')}] · ${u.brief}`);
  if (!lanes.length) return console.log('Nothing left to plan.');
  for (const [i, lane] of lanes.entries()) {
    console.log(`Lane ${String(i + 1).padStart(2, '0')} · ${lane.reduce((n, u) => n + unitLoad(u), 0)} files · ${lane.map(describe).join(' · ')}`);
  }
}

// General notes that steer the round (one monochrome direction, variety, family switching) are process,
// not design input; passing them to fb directions made round 1 grey everywhere.
const PROCESS_NOTE = /monochrom|Round 1 rejected|Group things into families|mass-spam/i;
const designNotes = (ledger: Ledger) => (ledger.notes.get(CROSS) ?? []).filter(n => !PROCESS_NOTE.test(n));

const specimenOf = new Map(COMPONENT_GROUPS.flatMap(g => g.items.map(s => [s.id, s] as const)));

function brief(lane: Unit[], n: number, total: number, ledger: Ledger) {
  const quote = (s: string) => s ? `“${s}”` : '_(no words yet)_';
  const bullets = (list: string[] | undefined) => list?.length ? list.map(s => '- ' + s).join('\n') : '- _(none yet)_';
  const icons = ledger.rows.filter(r => r.section === ICONS && (r.said || r.direction));
  const prefixes = [...new Set(lane.flatMap(u => u.prefixes))];
  const mine = DIRECTIONS.filter(d => prefixes.includes(d.prefix));
  const unit = (u: Unit) => {
    const w = worldsFor(u.family);
    return [`## Family: ${u.family} (${u.members.length} members)`, '',
      `You own the \`${u.prefixes.join('`, `')}\` directions for this family.${u.prefixes.length < DIRECTIONS.length ? ' Another lane owns the other directions for the same members. Never use their prefixes.' : ''}`,
      ...(u.prefixes.includes('x1') ? ['', `- **x1 world:** ${w.x1}`, `- **x2 world:** ${w.x2}`] : []), '',
      '**Family notes** (input for `fb1` and `fb2`)', bullets(ledger.notes.get(u.family)), '',
      '| Sign | Component | Folder | Verdict | Alexander said | Direction | Specimen |', '|---|---|---|---|---|---|---|',
      ...u.members.map(r => {
        const s = specimenOf.get(r.id);
        return `| ${r.sign} | ${cell(r.title)} | \`apps/atlas/variants/${r.id}/\` | ${r.verdict || 'not reviewed'} | ${cell(quote(r.said))} | ${cell(r.direction)} | state \`${s?.state}\`, \`${cell(s?.selector ?? '')}\` |`;
      }), ''].join('\n');
  };
  const row = (d: typeof DIRECTIONS[number]) => d.profile
    ? `| \`${d.prefix}\` | ${d.name} | ${d.profile.colour} | ${d.profile.container} | ${d.profile.shape} | ${d.profile.type} | ${d.profile.density} | ${d.profile.icons} |`
    : `| \`${d.prefix}\` | ${d.name} | from the world | from the world | from the world | from the world | from the world | the world's own (pixel icons allowed for retro worlds) |`;
  return `# Atlas redesign · round 2 · lane ${n} of ${total}

Execute now and deliver through clanker_submit_patch. You are one of ${total} GPT Astra agents working in parallel on Alexander's Atlas component map.

## Why there is a round 2
Alexander rejected round 1. All 702 variants were small remixes of one muted, box-less, low-colour look, and 268 of the component's own icon drawings were recycled across versions. In his words: *"Every single version has to really look different and feel different. Some are monochrome, but some are really bold, and some of them don't belong to Clanker Controller at all. … spam quantity until quality sticks. There has to be enough variation to figure out what I like and what I don't."* Round 1's files are deleted; don't recover or imitate them.

**What went wrong, so you don't repeat it:** general feedback (less colour, no boxes) was applied to every direction, "different" was left undefined, and icons were copied from the specimen. This round, every direction has a fixed style profile. Follow it even where it contradicts the general feedback.

## Effort
Expect to work for hours. Each direction is its own design system, written from scratch. Never stamp one template across directions or recolour a sibling. Work in loops: draft, render, compare with the profile and the contact sheet, then redo. Quantity matters and so does craft: every file must look intentional and premium in its own style.

## Environment first
Report in your first task update: \`node --version\`, whether Playwright Chromium launches, and whether \`npm run ui:atlas\` serves \`/atlas/#style\`.

## Read first
1. \`apps/atlas/variants/README.md\` (the variant contract) and the family switcher it describes.
2. The attached \`2d-visual-design-SKILL.md\` and \`.agents/skills/clanker-ui/SKILL.md\`.
3. \`apps/atlas/redesign/feedback.md\`, the whole ledger.
4. For \`v1glass\` and \`v1guide\`: \`docs/v1-strategy.md\`, \`docs/dynamic-island-composer-spec.md\`, \`docs/intelligent-ui.md\`, Lima 3 in the ledger (proficiency level).

## Direction profiles (binding)
Each direction obeys its row on every axis, for every member of the family. Within a direction, all members look like one family. Across directions, they must not.

| Prefix | Direction | Colour | Container | Shape | Type | Density | Icons |
|---|---|---|---|---|---|---|---|
${mine.map(row).join('\n')}

- **Basis:** ${mine.map(d => `\`${d.prefix}\`: ${d.basis}`).join(' ')}
- **Icons:** use only the assigned set's published SVG paths, copied exactly as inline SVG. Never hand-draw a glyph, and never reuse the specimen's current custom glyphs. Official brand and provider marks already in the repo stay as they are. Name the icon set and its licence in each file's first-line comment.
- **Content:** keep each specimen's text meaning, state and visible actions. \`v1guide\` rewrites the wording into plain language. The previews must look right and show every function; they don't need to work.

## General feedback
These apply to **\`fb1\`/\`fb2\` only**. Other directions follow their profile instead: \`bold\` is loud, \`mono\` is the only grayscale one, and \`x1\`/\`x2\` belong to another world.
${bullets(designNotes(ledger))}

Universal in every direction: text never overflows a control, buttons look pressable and status does not, and there are no AI tells (random gradients, glowing dots, decorative boxes without a purpose).

${lane.map(unit).join('\n')}${icons.length ? '\n## Icon notes (context only)\n' + icons.map(r => `- ${r.sign} · ${r.title}: ${r.said || r.direction}`).join('\n') + '\n' : ''}
## The prompt list (attached: \`prompts-lane-${String(n).padStart(2, '0')}.md\`)
Your work is the attached prompt list: one **S** block per family × direction (the design system) and one **P** prompt per file, each with its exact path. Execute every prompt in order. Don't rename files, skip prompts or merge them. The filenames are fixed so the family switcher lines up across lanes. Every file is an HTML fragment. Use \`.css\` instead (same name) only where restyling the real specimen fully reaches the system.
- First line: \`<!-- <prefix> · idea: <one sentence> · icons: <set, licence> -->\`, or the same text as a CSS comment.
- A single-member idea Alexander asked for (e.g. Delta 3's wrapping grid) goes in \`fb1\` or \`fb2\` for that member.

## Diversity gate (must pass before you submit)
1. For each family, render a contact sheet with 3 representative members as rows and the original plus your directions as columns, at 320 px thumbnails in the dark theme. Save it as \`out/ui-review/atlas-round2/<family-id>-lane-${String(n).padStart(2, '0')}.png\` and look at it.
2. Shrink it to 120 px columns. Every column must be identifiable at a glance. If two directions share more than two profile axes in what actually rendered, redo one of them.
3. Check each direction against its profile row, axis by axis.

## Rules and delivery
- Add files only under \`apps/atlas/variants/<id>/\` for your members, with your prefixes only. Never touch product code, Atlas code, the ledger or another lane's prefixes.
- Check dark and light, desktop and 390 px. No external URLs, scripts, web fonts or real data.
- \`node scripts/atlas-variants.mts\` must pass. Render every file in both themes. Use the family switcher to check each direction across the whole family.
- Deliver one patch through clanker_submit_patch. Your final update lists each direction as \`<family> · <file name> · idea\`, the contact sheet paths, and what you could not verify.
`;
}

// One explicit prompt per element (component × direction). The agent executes; it does not choose
// names, styles or layouts. A system block per family × direction keeps a direction consistent.
export function promptList(lane: Unit[], n: number, ledger: Ledger) {
  const out: string[] = [`# Prompt list · round 2 · lane ${n}`, '',
    'Work top to bottom. Each **S** block defines one design system; build it in its first file, then copy its tokens (colours, radii, type scale, spacing, icon set) verbatim into every file of that block so the family switches as one. Each **P** prompt is one file. Tick nothing off until it renders correctly in dark and light at desktop and 390 px.', ''];
  let sys = 0, item = 0;
  for (const u of lane) {
    const notes = ledger.notes.get(u.family) ?? [];
    for (const d of DIRECTIONS.filter(x => u.prefixes.includes(x.prefix))) {
      const file = fileFor(d.prefix, u.family);
      const world = d.profile ? '' : worldsFor(u.family)[d.prefix as 'x1' | 'x2'];
      const pr = d.profile;
      out.push(`## S${String(++sys).padStart(2, '0')} · ${u.family} × ${d.name} → \`${file}.html\``, '',
        pr ? [`- **Colour:** ${pr.colour}`, `- **Container:** ${pr.container}`, `- **Shape:** ${pr.shape}`, `- **Type:** ${pr.type}`,
          `- **Density:** ${pr.density}`, `- **Icons:** ${pr.icons}. Exact published paths only.`, `- **Composition:** ${pr.composition}`].join('\n')
          : `- **World:** ${world}. Colour, container, shape, type, density, icons and composition all come from this world. A designer from that world must recognise it instantly, and it must not look like Clanker.`,
        `- **Basis:** ${d.basis}`,
        ...(d.prefix.startsWith('fb') ? [`- **Family feedback:** ${notes.length ? notes.join(' / ') : '(none)'}`, `- **General feedback:** ${designNotes(ledger).join(' / ')}`] : []), '');
      for (const r of u.members) {
        const s = specimenOf.get(r.id);
        const ask = d.prefix.startsWith('fb')
          ? (r.said || r.direction ? `Fix what Alexander said${r.said ? `: “${r.said}”` : ''}${r.direction ? ` Brief: ${r.direction}` : ''}` : 'No member feedback; apply the family and general feedback.')
          : d.prefix === 'v1guide' ? 'Rewrite every label in plain language for someone who has never written software. Add a one-line explanation of what happened and what to do, plus a "Learn more" link.'
          : d.prefix === 'mono' ? 'Grayscale only. Show state through icon, weight, position and words.'
          : d.prefix === 'bold' ? 'Make the state unmissable with colour and scale.'
          : d.prefix === 'v1glass' ? 'Show it as an island: compact at rest, with the expanded form visible as well.'
          : `Show it as a native screen element of that world would, using that world's own conventions for state and actions.`;
        const extra = r.verdict === 'keep' && d.prefix.startsWith('fb') ? ' Alexander likes the current one, so keep its strengths.' : '';
        out.push(`### P${String(++item).padStart(3, '0')} · ${r.sign} · ${r.title} → \`apps/atlas/variants/${r.id}/${file}.html\``,
          `What it is: ${s?.when ?? r.title} Specimen: state \`${s?.state}\`, selector \`${s?.selector}\`. Open it in Atlas and reproduce its exact text, state and every visible action. ${ask}${extra}`, '');
      }
    }
  }
  out.push(`_${item} prompts in ${sys} systems._`);
  return out.join('\n');
}

function iconBrief(u: Unit, n: number, total: number, ledger: Ledger) {
  const bullets = (list: string[] | undefined) => list?.length ? list.map(s => '- ' + s).join('\n') : '- _(none)_';
  return `# Atlas redesign · round 2 · lane ${n} of ${total} · Icons

Execute now and deliver through clanker_submit_patch. You are one of ${total} GPT Astra agents. The other lanes add design variants under \`apps/atlas/variants/\` only; you own the icons.

## Environment first
Report in your first task update: \`node --version\`, whether Playwright Chromium launches, whether \`npm run ui:atlas\` serves \`/atlas/#icons\`, and whether you can download files from the web. If something is missing, say so and keep working.

## Read first
1. \`apps/atlas/redesign/feedback.md\`, especially the **Icons** section and the cross-cutting notes.
2. The attached \`2d-visual-design-SKILL.md\` and \`.agents/skills/clanker-ui/SKILL.md\`.
3. \`scripts/atlas-icons.mts\` (how the icon catalog and call signs are built) and \`apps/atlas/icon-callsigns.json\`. Locate any icon with \`node scripts/atlas-callsigns.mts "Arctic 6, Olive 7"\`.

## Alexander's icon notes
${bullets(ledger.notes.get(ICONS))}

## Named icons
| Sign | Icon | Source | Verdict | Alexander said | Direction |
|---|---|---|---|---|---|
${u.members.map(r => `| ${r.sign} | ${cell(r.title)} | \`${r.id}\` | ${r.verdict} | ${cell(r.said)} | ${cell(r.direction)} |`).join('\n')}

## Part A: official marks (already in the repo since round 1, so audit them)
Round 1 replaced the third-party marks with official artwork and the git icons with Octicons and Codicons. \`apps/atlas/redesign/icons/SOURCES.md\` records each one. Keep those changes. Re-check each mark against its source, fix any mismatch, and close the gaps SOURCES.md lists: Codex (Olive 3) and Dots (Olive 5) still lack verified official SVGs. Keep call signs stable: replace drawings in place, never rename, add or remove entries, and leave \`icon-callsigns.json\` alone.

## Part B: custom glyph candidates (redo from scratch, no product change)
Alexander rejected round 1's candidates. The AI-drawn icons "look incredibly bad". Delete \`apps/atlas/redesign/icons/<slug>/\` and \`index.html\` (round 1's study sets were already removed) and start over:
- For each named custom icon (Koala 2, 5 and 6, Meadow 5, Mercury 8, Monkey 4 and 8, Mirror 8, Panda 1), offer **at least 8 candidates**. Take each one from a published open-source icon set, copying its paths exactly: Lucide, Phosphor (regular, fill, duotone), Tabler, Material Symbols, Heroicons, Iconoir, Remix Icon, Fluent UI System Icons and IBM Carbon. Use at least 5 different sets per icon, and at least 3 different metaphors, e.g. backend as a server, database, stack or API brackets. Never hand-draw unless no set has the concept, and flag any hand-drawn icon.
- Save them as \`apps/atlas/redesign/icons/<call-sign-slug>/<nn>-<set>-<idea>.svg\`. Record set, icon name and licence in \`SOURCES.md\` under "Candidates".
- Build a static \`apps/atlas/redesign/icons/index.html\` with no scripts or external assets. Each row shows the current icon next to its candidates at 16, 24 and 48 px, in dark and light, with set and idea named under each candidate.

## Verify and deliver
- \`npm run check\`, \`npm run typecheck\`, \`npm run test:atlas\` and \`node scripts/atlas-callsigns.mts "Arctic 6, Olive 7, Candle 5, Berry 8, Orbit 4"\` (all still resolve).
- Screenshot the Atlas icon inventory (\`/atlas/#icons\`) before and after for Apps & connectors, Provider marks, GitHub and the git icons, in dark and light. Look at every changed mark next to the official one.
- Only change icon drawings, \`apps/atlas/redesign/icons/**\` and nothing else. Leave \`apps/atlas/variants/\`, the ledger and the Atlas code alone.
- Deliver one patch through clanker_submit_patch. The final update lists each fixed mark with its source, each candidate set, and what you could not verify.
`;
}

function briefs() {
  const { ledger, lanes } = lanesFromArgs();
  if (!lanes.length) throw Error('Nothing left to plan.');
  fs.mkdirSync(workDir, { recursive: true });
  for (const f of fs.readdirSync(workDir)) if (/^(lane|prompts-lane)-\d+\.md$/.test(f)) fs.rmSync(path.join(workDir, f));
  const plan = lanes.map((lane, i) => {
    const file = path.join(workDir, `lane-${String(i + 1).padStart(2, '0')}.md`);
    fs.writeFileSync(file, lane[0].family === ICONS ? iconBrief(lane[0], i + 1, lanes.length, ledger) : brief(lane, i + 1, lanes.length, ledger));
    if (lane[0].family !== ICONS) fs.writeFileSync(path.join(workDir, `prompts-lane-${String(i + 1).padStart(2, '0')}.md`), promptList(lane, i + 1, ledger));
    return { lane: i + 1, file: path.relative(root, file), units: lane.map(u => ({ family: u.family, prefixes: u.prefixes, members: u.members.map(r => r.id) })) };
  });
  fs.writeFileSync(path.join(workDir, 'plan.json'), JSON.stringify({ created: new Date().toISOString(), lanes: plan }, null, 2));
  // The skill lives in the private dev-sync repo; attachments must sit inside the project, so stage a copy here.
  const skill = path.join(os.homedir(), 'dev/dev-sync/skills/2d-visual-design/SKILL.md');
  if (fs.existsSync(skill)) fs.copyFileSync(skill, path.join(workDir, '2d-visual-design-SKILL.md'));
  else console.warn('2d-visual-design skill not found at ' + skill);
  console.log(`Wrote ${plan.length} briefs to ${path.relative(root, workDir)}/`);
}

function dispatch() {
  briefs();
  const plan = JSON.parse(fs.readFileSync(path.join(workDir, 'plan.json'), 'utf8')) as { lanes: { lane: number; file: string; units: { family: string; prefixes: string[] }[] }[] };
  const only = process.argv.includes('--only') ? new Set(process.argv[process.argv.indexOf('--only') + 1].split(',').map(Number)) : null;
  const session = path.join(os.homedir(), '.config/Code/User/globalStorage/clanker-controller-data/session');
  const contacts = JSON.parse(execFileSync(path.join(os.homedir(), '.clanker/clanker-ctl'), ['people', 'list'], { encoding: 'utf8' })).result.contacts;
  const dot = contacts.find((c: { name: string; kind: string; connected?: boolean }) => c.kind === 'agent' && c.name === 'Dot' && c.connected);
  const projects = JSON.parse(fs.readFileSync(path.join(session, 'projects.json'), 'utf8'));
  const project = (Array.isArray(projects) ? projects : projects.projects).find((p: { root: string }) => path.resolve(p.root) === root);
  const bin = process.env.CLANKERD_BIN ?? path.join(root, 'extensions/chat/bin', `${process.platform}-${process.arch}`, 'clankerd');
  if (!dot || !project || !fs.existsSync(bin)) throw Error(`Missing ${!dot ? 'a connected Dot' : !project ? 'project registration' : 'clankerd at ' + bin}`);
  const skill = path.join(workDir, '2d-visual-design-SKILL.md');
  const sent = readSent();
  for (const { lane, file, units } of plan.lanes.filter(l => !only || only.has(l.lane))) {
    const args = ['dots', 'run', '--session-dir', session, '--contact', dot.id, '--project', project.id, '--cwd', root,
      '--auto-apply', '--intent', 'edit', '--name', 'Dot', ...(fs.existsSync(skill) ? ['--attachment', skill] : [])];
    const prompts = path.join(workDir, `prompts-lane-${String(lane).padStart(2, '0')}.md`);
    if (fs.existsSync(prompts)) args.push('--attachment', prompts);
    if (!process.argv.includes('--send')) { console.log(`[dry run] lane ${lane}: ${bin} ${args.join(' ')} < ${file}`); continue; }
    // dots run follows the task until it finishes; the bridge lands the patch even if this follower exits.
    // Keep each sent brief and its log under a stable name; later plans regenerate lane-NN.md.
    const at = new Date().toISOString();
    const name = `sent-${at.slice(0, 19).replace(/[:T]/g, '')}-lane-${String(lane).padStart(2, '0')}`;
    const brief = path.join(workDir, name + '.md');
    fs.copyFileSync(path.join(root, file), brief);
    if (fs.existsSync(prompts)) fs.copyFileSync(prompts, path.join(workDir, name + '-prompts.md'));
    const log = fs.openSync(path.join(workDir, name + '.log'), 'a');
    const child = spawn(bin, args, { cwd: root, detached: true, stdio: ['pipe', log, log], env: { ...process.env, CLANKER_CHAT_ID: '' } });
    child.stdin.end(fs.readFileSync(brief));
    child.unref();
    sent.push(...units.map(u => ({ ...u, brief: path.relative(root, brief), at })));
    fs.writeFileSync(sentPath, JSON.stringify(sent, null, 2));
    console.log(`Sent lane ${lane} (pid ${child.pid}) · ${path.relative(root, brief)} · log ${name}.log`);
  }
}

// After landing: per family, each prefix needs its count of directions, and each direction must reach every member.
function audit() {
  const ledger = readLedger();
  check(ledger);
  const gaps: string[] = [];
  const table = COMPONENT_GROUPS.map(g => {
    const names = (id: string) => {
      const dir = path.join(root, 'apps/atlas/variants', id);
      return fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /\.(css|html)$/.test(f)).map(f => f.replace(/\.(css|html)$/, '')) : [];
    };
    const all = g.items.map(s => new Set(names(s.id)));
    const shared = [...new Set(all.flatMap(s => [...s]))].filter(n => all.every(s => s.has(n)));
    const row: Record<string, string | number> = { family: g.title, members: g.items.length };
    for (const d of DIRECTIONS) {
      const have = shared.filter(n => n.startsWith(d.prefix + '-')).length;
      row[d.prefix] = have;
      if (have < d.count) gaps.push(`${g.title}: ${have}/${d.count} ${d.prefix}- directions on every member`);
    }
    return row;
  });
  console.table(table);
  console.log(gaps.length ? `Gaps:\n- ${gaps.join('\n- ')}` : 'Every family has every direction on every member.');
  if (gaps.length) process.exitCode = 1;
}

if (import.meta.main) {
  const commands: Record<string, () => void> = { sync, status, plan, briefs, dispatch, audit };
  const run = commands[process.argv[2] ?? ''];
  if (!run) { console.error('Usage: node scripts/atlas-redesign.mts sync|status|plan|briefs|dispatch|audit [--lanes 10] [--family "<title>"] [--only 1,2] [--send]'); process.exit(1); }
  run();
}
