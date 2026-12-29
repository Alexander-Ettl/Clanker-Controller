import { setupChatResize } from './screen-resize.js';
import { createComponentMap, type ComponentMapHandle } from './component-map.js';
import { createDotMatrixPage, type DotMatrixPageHandle } from './dot-matrix-page.js';
import { createAgentContextPage, type AgentContextPageHandle } from './agent-context-page.js';
import { createStandalonePage, type StandalonePageHandle } from './standalone-page.js';
import { ATLAS_EXTRA_SCREENS } from './baseline-manifest.js';
import {
  COLOR_TOKENS,
  TYPE_SCALE,
  STYLE_SYSTEM,
  COMPETITOR_STATUSES,
  COMPETITOR_MATRIX,
  type ColorToken,
  type CompetitorProviderId,
  type CompetitorStatusId,
  type ProviderCell,
  type TypeScaleItem,
} from './atlas-data.js';
import { setupCompareComposer } from './compare-composer.js';

type AtlasPage = 'screens' | 'standalone' | 'hosts' | 'style' | 'dot-matrix' | 'context' | 'compare' | 'auto';
type NavPage = AtlasPage | 'walkthrough' | 'films';
type ThemeMode = 'dark' | 'light';

interface ScreenEntry {
  readonly id: string;
  readonly guide: string;
  readonly group: string;
  readonly title: string;
  readonly sub: string;
  readonly state: string;
  readonly lede: string;
  readonly next: readonly string[];
}

interface HostEntry {
  readonly id: string;
  readonly title: string;
  readonly sub: string;
  readonly size: readonly [width: number, height: number];
  readonly regions: ReadonlyArray<readonly [x: number, y: number, w: number, h: number]>;
  readonly details: string;
  readonly lede: string;
  readonly how: string;
}

interface ListItem {
  readonly id: string;
  readonly title: string;
  readonly sub: string;
  readonly group?: string;
}

interface AtlasState {
  page: AtlasPage;
  screen: string;
  host: string;
  paper: boolean;
  highlight: boolean;
  original: boolean;
  spaceHeld: boolean;
  cmpStatus: CompetitorStatusId;
  cmpCategory: string;
  cmpProvider: 'all' | CompetitorProviderId;
  cmpQuery: string;
}

const SCREENS: readonly ScreenEntry[] = [
  { id: 'empty', guide: 'chat/composer-and-editor-input/', group: 'Start', title: 'Start a chat', sub: 'Project, starters and composer', state: 'empty',
    lede: 'A calm start: the project you are in, starters that fit it, and the composer.', next: ['active'] },
  { id: 'active', guide: 'chat/history-and-recovery/#read-thoughts-and-steps', group: 'Working in a chat', title: 'Active chat', sub: 'Calm checklists & inline click-to-collapse thoughts', state: 'active',
    lede: 'At detail level 2, follow the latest checklist with a calm breathing active ring and theme-matched strikethrough. Untitled thoughts sit inline beside the brain icon with click-to-collapse and right-click actions.', next: ['running', 'composer', 'media'] },
  { id: 'running', guide: 'chat/history-and-recovery/#read-thoughts-and-steps', group: 'Working in a chat', title: 'Running command pill', sub: 'Pulsating tool icon and dual timers', state: 'running',
    lede: 'A running command keeps the frosted-glass Thinking pill, swaps the orb for a softly pulsating tool icon, and displays both command time and total prompt time.', next: ['composer', 'media'] },
  { id: 'composer', guide: 'chat/composer-and-editor-input/#compose-send-and-steer', group: 'Working in a chat', title: 'Composer, quotes and markup', sub: 'Jump to a quoted answer and pin tools', state: 'composer',
    lede: 'Click a sent reply quote to return to its source. Use the composer’s + menu to attach a skill or pin a control beside the draft.', next: ['agents', 'voice'] },
  { id: 'media', guide: 'chat/composer-and-editor-input/#attach-mark-up-and-open-files', group: 'Working in a chat', title: 'Media and files', sub: 'Audio, CAD projection, editor icons & documents', state: 'media',
    lede: 'Inspect media and documents in the reply with active VS Code file icons. Markdown files open formatted with a Source toggle, and 3D CAD previews remember Isometric vs. Perspective projection per render style.', next: ['find'] },
  { id: 'find', guide: 'chat/history-and-recovery/#restore-search-and-fork', group: 'Working in a chat', title: 'Find in chat', sub: 'Search the transcript or just replies', state: 'find',
    lede: 'Open Find with Ctrl+F. Choose Replies to skip prompts, tool output and thoughts, then press Enter to move to the next match.', next: ['radio'] },
  { id: 'radio', guide: 'atlas/screens-and-walkthroughs/#build-a-radio', group: 'Walkthroughs', title: 'Build a radio', sub: '10-turn chat: Figma, PCB, CAD, code & audio', state: 'radio',
    lede: 'One continuous 10-turn chat from Figma concept to a working FM/AM bedside radio: KiCad 4-layer PCB ready for JLCPCB, 3D-printable STL enclosure, ESP32-S3 firmware, and trimmed WAV wake-up chime.', next: ['consultant'] },
  { id: 'consultant', guide: 'atlas/screens-and-walkthroughs/#consultant-brief', group: 'Walkthroughs', title: 'Consultant brief', sub: '6-turn chat: pricing, Excel, redline & deck', state: 'consultant',
    lede: 'One chat for strategy and advisory work: EU competitor CSV, 3-year Excel unit economics, marked-up supplier MSA redline, quoted interview audio, and a board-ready PDF deck.', next: ['agents'] },
  { id: 'agents', guide: 'integrations/remote-and-editor-bridges/#multi-lane-routines-and-agents-panel', group: 'Agents', title: 'Managing agents', sub: 'Live subagents, role labels, errors & narrow rail', state: 'agents',
    lede: 'Inspect live Antigravity, Claude and Copilot subagents, multi-lane Routines and Council runs inline and from the top-right Agents button — with human-readable send_message role labels, inline subagent error notices, and a vertical icon rail when narrow.', next: ['acp', 'loops'] },
  { id: 'acp', guide: 'providers/turns-and-handoffs/#custom-acp-v1-agents', group: 'Agents', title: 'Unified ACP v1 providers', sub: 'OpenCode + 32 presets, model discovery & usage rings', state: 'settings-acp',
    lede: 'Browse built-in CLIs, OpenCode and 32 ACP v1 Registry presets in one unified Accounts & onboarding flow with individual model discovery (via OpenCode attribution), context/cost/quota rings, and workspace-confined Rust & Node fs/terminal callbacks.', next: ['loops', 'safety'] },
  { id: 'safety', guide: 'safety/secret-drop/', group: 'Workflow & Safety', title: 'Safety, keys & Secret Drop', sub: 'Secret Drop and Secure Transfer settings', state: 'settings-safety',
    lede: 'Inspect the empty Secret Drop and Secure Transfer settings. This fixture has no stored information or recipients.', next: ['settings', 'repair'] },
  { id: 'loops', guide: 'operations/investigations/', group: 'Agents', title: 'Loops and investigations', sub: 'Review and fix cycles', state: 'loops',
    lede: 'Long review and fix cycles show the current round, what was verified, and how much quota they keep in reserve.', next: [] },
  { id: 'voice', guide: 'voice/dictation-and-recovery/', group: 'Input', title: 'Voice and dictation', sub: 'Mic loopback test, transcription and dictionary', state: 'voice',
    lede: 'Choose a microphone, run the live loopback test and level meter, pick a transcription provider, and curate project vocabulary.', next: ['settings'] },
  { id: 'voice-reduced', guide: 'voice/dictation-and-recovery/#recording-feedback', group: 'Input', title: 'Dictation with reduced effects', sub: 'Listening and input feedback', state: 'voice-reduced',
    lede: 'With Reduce visual effects on, dictation shows a steady Listening label and an input-level indicator, then Transcribing. The input here is simulated.', next: ['voice'] },
  { id: 'manage', guide: 'chat/projects-and-worktrees/', group: 'Organize', title: 'Chats and folders', sub: 'History, folders and worktrees', state: 'manage',
    lede: 'Recent chats sit one click away on the right. The full organizer groups them by folder and worktree.', next: ['share', 'settings'] },
  { id: 'share', guide: 'chat/projects-and-worktrees/#share-a-chat', group: 'Organize', title: 'Share and import chat', sub: 'Highlighted redactions and read-only fork', state: 'share',
    lede: 'Select completed turns, review highlighted redactions before saving a .clanker-share file or copying Markdown, and open received files read-only.', next: ['knowledge', 'manage'] },
  { id: 'knowledge', guide: 'chat/projects-and-worktrees/#knowledge-bases', group: 'Organize', title: 'Knowledge and team skills', sub: 'Offline GitHub repos and skill review', state: 'settings-knowledge',
    lede: 'Link GitHub or GitHub Enterprise repos to all projects or chosen ones for offline reference, and review repo skills before trusting them.', next: ['remote-place', 'settings'] },
  { id: 'remote-place', guide: 'integrations/remote-and-editor-bridges/#run-a-chat-on-another-computer-or-cloud', group: 'Organize', title: 'Remote computers & cloud', sub: 'Run this chat on popover, OS tiles & composer strip', state: 'remote-place',
    lede: 'Switch a chat between This computer, provider Clouds (Claude, Codex, Antigravity, Copilot), and your own Linux, Windows or macOS machines over SSH with live status, inline diagnostics and diff bring-back.', next: ['settings'] },
  { id: 'settings', guide: 'providers/connections-and-usage/', group: 'Organize', title: 'Settings and detail', sub: 'Accounts, Safety & Privacy, ACP, Usage & Remote', state: 'settings',
    lede: 'Manage unified CLI & ACP accounts, Gemini API key pools, Safety & Privacy (Secret Drop & age key manager), Usage History across 30+ projects, per-project Post-Turn checks, Remote computers & Gateway QR pairing, Auto-Routing, Typing assist and Voice in a responsive left-rail Settings sheet.', next: [] },
  { id: 'repair', guide: 'operations/host-and-background-services/#reset-and-repair', group: 'Organize', title: 'Reset and repair', sub: 'Fix a broken install from Settings', state: 'settings-developer',
    lede: 'Settings → Developer → Reset & repair. Repair clears crash leftovers and sets damaged files aside. Reset asks first and keeps a backup. Chats, projects and accounts stay.', next: [] },
  ...ATLAS_EXTRA_SCREENS,
];

const HOSTS: readonly HostEntry[] = [
  { id: 'blender', title: 'Blender', sub: 'A storybook material study', size: [2560, 1412],
    regions: [[1734, 105, 368, 722], [2151, 318, 397, 193], [701, 285, 625, 401]],
    details: 'Clanker sidebar, the cottage roof with its new glaze and ivory flecks, and the material in Blender’s Properties editor.',
    lede: 'Select the roof of a storybook mushroom cottage and ask Clanker for a poppy-red glaze with ivory flecks. Compare it with the original rose clay.',
    how: 'Captured in Blender 5.0. The cottage and materials are built in Blender, and the sample conversation is staged in a native sidebar.' },
  { id: 'onshape', title: 'Onshape', sub: 'A panel beside the feature tree', size: [1930, 937],
    regions: [[1452, 46, 438, 852], [1892, 552, 36, 40], [998, 264, 208, 94]],
    details: 'Clanker chat panel, launcher tile, and the marker on the parts Clanker is reading.',
    lede: 'In Onshape, Clanker opens as a right-hand panel like the built-in ones. The parts you select are what it reads, and its answer can become a feature.',
    how: 'Real Onshape Part Studio screenshot from the Onshape help centre. The panel is drawn in Onshape\'s font and controls (apps/atlas/hosts/compose.html).' },
  { id: 'ableton', title: 'Ableton Live', sub: 'A Max for Live device', size: [2559, 1364],
    regions: [[14, 1112, 1150, 209], [1005, 337, 81, 104], [1005, 105, 81, 14]],
    details: 'Clanker device, selected vocal passage, and its marker in the timeline ruler.',
    lede: 'In Live, Clanker is a device on the track. Select a time range, say what bothers you, and only that range changes. Locked stems stay untouched.',
    how: 'Real Ableton Live 12 screenshot (Wikimedia Commons, CC0). Clips and the device are drawn in Live\'s style over the empty set (apps/atlas/hosts/compose.html).' },
];

const STORY_IDS = new Set<string>(['radio', 'consultant']);
const VALID_PAGES = new Set<NavPage>(['screens', 'standalone', 'films', 'hosts', 'walkthrough', 'style', 'dot-matrix', 'context', 'compare', 'auto']);

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing Atlas element #${id}`);
  return el as T;
};

let componentMap: ComponentMapHandle | undefined;
let dotMatrixPage: DotMatrixPageHandle | undefined;
let agentContextPage: AgentContextPageHandle | undefined;
let standalonePage: StandalonePageHandle | undefined;

const state: AtlasState = {
  page: 'screens',
  screen: 'active',
  host: 'blender',
  paper: false,
  highlight: false,
  original: false,
  spaceHeld: false,
  cmpStatus: 'all',
  cmpCategory: 'all',
  cmpProvider: 'all',
  cmpQuery: '',
};

const theme = (): ThemeMode => (state.paper ? 'light' : 'dark');

let toastTimer = 0;
function toast(text: string): void {
  const t = byId('toast');
  t.textContent = text;
  t.classList.add('is-show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove('is-show'), 1400);
}

function copy(text: string, label: string): void {
  navigator.clipboard?.writeText(text).catch(() => {});
  toast(`Copied ${label}`);
}

function selectAttr(attr: string, value: string): void {
  document.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((b) => {
    b.setAttribute('aria-selected', String(b.getAttribute(attr) === value));
  });
}

function renderList(
  el: HTMLElement,
  items: readonly ListItem[],
  current: string,
  onPick: (id: string) => void,
  grouped: boolean,
): void {
  el.innerHTML = '';
  let last: string | undefined;
  for (const s of items) {
    if (grouped && s.group && s.group !== last) {
      const h = document.createElement('h2');
      h.textContent = s.group;
      el.append(h);
      last = s.group;
    }
    const b = document.createElement('button');
    b.className = 'item';
    b.dataset.id = s.id;
    b.innerHTML = `<b>${s.title}</b><span>${s.sub}</span>`;
    b.setAttribute('aria-current', String(s.id === current));
    b.addEventListener('click', () => onPick(s.id));
    el.append(b);
  }
}

// Only the controls move. Reparenting the iframe would reload the conversation.
const compact = matchMedia('(max-width: 760px), (max-width: 980px) and (max-height: 500px)');
const menu = byId<HTMLDialogElement>('screenMenu');
const toggle = byId<HTMLButtonElement>('screenToggle');
const topBar = document.querySelector<HTMLElement>('.top')!;
const appRoot = document.querySelector<HTMLElement>('.app')!;
const chatFrame = byId<HTMLIFrameElement>('chatFrame');

function layoutScreens(): void {
  const narrow = state.page === 'screens' && compact.matches;
  if (narrow === menu.contains(topBar)) return;
  menu.close();
  toggle.hidden = !narrow;
  appRoot.classList.toggle('compact-chat', narrow);
  chatFrame.contentWindow?.postMessage({ atlasCompact: narrow }, location.origin);
  if (narrow) menu.append(topBar, byId('screenGuide'));
  else {
    toggle.before(topBar);
    byId('page-screens').prepend(byId('screenGuide'));
  }
}

setupChatResize(document.querySelector<HTMLElement>('#page-screens .panes')!);
compact.addEventListener('change', layoutScreens);
toggle.addEventListener('click', () => {
  menu.showModal();
  menu.scrollTop = 0;
  const list = byId('screenList');
  if (list.scrollHeight > list.clientHeight) {
    list.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }
});
byId('screenClose').addEventListener('click', () => menu.close());
menu.addEventListener('click', (e: MouseEvent) => {
  if (e.target === menu && e.clientX >= menu.getBoundingClientRect().right) menu.close();
});

function showScreen(id: string): void {
  menu.close();
  const s = SCREENS.find((x) => x.id === id) ?? SCREENS[1];
  state.screen = s.id;
  const screenList = byId('screenList');
  renderList(screenList, SCREENS, s.id, showScreen, true);
  byId('currentScreen').textContent = byId('screenTitle').textContent = s.title;
  screenList.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  const summary = document.querySelector<HTMLElement>('.screen-summary');
  if (summary) summary.scrollTop = 0;
  byId('screenLede').textContent = s.lede;
  const nexts = s.next
    .map((n) => SCREENS.find((x) => x.id === n))
    .filter((entry): entry is ScreenEntry => Boolean(entry));
  const screenNext = byId('screenNext');
  screenNext.innerHTML = nexts.map((n) => `<button data-go="${n.id}">${n.title}</button>`).join('');
  const guide = document.createElement('a');
  guide.href = '/atlas/wiki/' + s.guide;
  guide.textContent = 'Workflow guide';
  screenNext.append(guide);
  if (s.id === 'radio') {
    const stages = document.createElement('a');
    stages.id = 'radioStages';
    stages.href = '/alarm-clock.html?theme=' + theme();
    stages.textContent = 'Explore design stages';
    screenNext.append(stages);
  }
  screenNext.querySelectorAll<HTMLButtonElement>('[data-go]').forEach((b) => {
    b.addEventListener('click', () => {
      if (b.dataset.go) showScreen(b.dataset.go);
    });
  });
  const url = `/real-ui/?state=${encodeURIComponent(s.state)}&theme=${theme()}&embed=1&atlasScreen=1`;
  chatFrame.src = url;
  byId<HTMLAnchorElement>('chatOpen').href = url;
  selectAttr('data-page', STORY_IDS.has(s.id) ? 'walkthrough' : 'screens');
  history.replaceState(null, '', `#screens/${s.id}`);
}

function updateHostView(): void {
  const original = state.original || state.spaceHeld;
  const highlight = state.highlight && !original;
  const hostImg = byId<HTMLImageElement>('hostImg');
  const hostBefore = byId<HTMLImageElement>('hostBefore');
  hostImg.hidden = original;
  hostBefore.hidden = !original;
  byId<HTMLAnchorElement>('hostLink').href = (original ? hostBefore : hostImg).src;
  byId('hostOriginal').setAttribute('aria-pressed', String(original));
  byId('hostHighlight').setAttribute('aria-pressed', String(highlight));
  byId('hostMarks').hidden = !highlight;
  byId('hostDetails').hidden = !highlight;
}

function showHost(id: string): void {
  const h = HOSTS.find((x) => x.id === id) ?? HOSTS[0];
  state.host = h.id;
  renderList(byId('hostList'), HOSTS, h.id, showHost, false);
  byId('hostTitle').textContent = `Clanker in ${h.title}`;
  byId('hostLede').textContent = h.lede;
  byId('hostHow').textContent = h.how;
  byId('hostDetails').textContent = h.details;
  const [width, height] = h.size;
  const frame = byId<HTMLAnchorElement>('hostLink');
  frame.style.setProperty('--image-ratio', String(width / height));
  frame.style.setProperty('--image-width', `calc(${width / height} * max(240px, 100dvh - 330px))`);
  const marks = byId('hostMarks');
  const regions = h.regions.map(([x, y, w, rh]) => [100 * x / width, 100 * y / height, 100 * w / width, 100 * rh / height] as const);
  // Each cutout returns along the same line to the origin, leaving only the outer scrim visible.
  const cutouts = regions.map(([x, y, w, rh]) => `${x}% ${y}%, ${x + w}% ${y}%, ${x + w}% ${y + rh}%, ${x}% ${y + rh}%, ${x}% ${y}%, 0 0`);
  marks.style.setProperty('--outside', `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${cutouts.join(', ')})`);
  marks.replaceChildren(
    ...regions.map(([x, y, w, rh]) => {
      const mark = document.createElement('span');
      Object.assign(mark.style, { left: `${x}%`, top: `${y}%`, width: `${w}%`, height: `${rh}%` });
      return mark;
    }),
  );
  const img = byId<HTMLImageElement>('hostImg');
  const before = byId<HTMLImageElement>('hostBefore');
  const originalBtn = byId<HTMLButtonElement>('hostOriginal');
  state.original = false;
  state.spaceHeld = false;
  img.src = `/img/hosts/${h.id}.png`;
  img.alt = `${h.title} with Clanker Controller. Open full-size screenshot.`;
  before.src = `/img/hosts/${h.id}-before.png`;
  before.alt = `Original ${h.title} view. Open full-size screenshot.`;
  originalBtn.disabled = true;
  byId('hostShortcut').hidden = true;
  before
    .decode()
    .then(() => {
      if (state.host !== h.id) return;
      originalBtn.disabled = false;
      byId('hostShortcut').hidden = false;
    })
    .catch(() => {});
  updateHostView();
  history.replaceState(null, '', `#hosts/${h.id}`);
}

let standaloneTarget: [slug?: string, screen?: string, rev?: string] = [];

function showPage(page: NavPage): void {
  releaseHostPreview();
  if (page === 'walkthrough') {
    state.page = 'screens';
    if (!STORY_IDS.has(state.screen)) state.screen = 'radio';
  } else if (page === 'films') {
    state.page = 'standalone';
    if (!standaloneTarget.length) standaloneTarget = ['all', 'home', 'film'];
  } else {
    state.page = page;
    if (page === 'screens' && STORY_IDS.has(state.screen) && location.hash === '#screens') state.screen = 'active';
  }
  layoutScreens();
  const pages: readonly AtlasPage[] = ['screens', 'standalone', 'hosts', 'style', 'dot-matrix', 'context', 'compare', 'auto'];
  for (const p of pages) byId(`page-${p}`).hidden = p !== state.page;
  const activeTab = page === 'walkthrough' || (state.page === 'screens' && STORY_IDS.has(state.screen))
    ? 'walkthrough'
    : (page === 'films' || (state.page === 'standalone' && standaloneTarget[2] === 'film'))
      ? 'films'
      : state.page;
  selectAttr('data-page', activeTab);
  const hint = document.querySelector<HTMLElement>('.top .hint');
  if (hint) hint.style.visibility = ['style', 'dot-matrix', 'context', 'compare', 'auto'].includes(state.page) ? 'hidden' : 'visible';
  if (state.page === 'screens') showScreen(state.screen);
  if (state.page === 'standalone') {
    standalonePage ??= createStandalonePage(copy, (inFilm) => {
      if (state.page === 'standalone') selectAttr('data-page', inFilm ? 'films' : 'standalone');
    });
    void standalonePage.open(...standaloneTarget);
    standaloneTarget = [];
  }
  if (state.page === 'hosts') showHost(state.host);
  if (state.page === 'style') {
    history.replaceState(null, '', '#style');
    componentMap ??= createComponentMap(byId('componentMap'), theme);
  }
  componentMap?.setActive(state.page === 'style');
  if (state.page === 'dot-matrix') {
    history.replaceState(null, '', '#dot-matrix');
    dotMatrixPage ??= createDotMatrixPage();
  }
  dotMatrixPage?.setActive(state.page === 'dot-matrix');
  if (state.page === 'context') {
    history.replaceState(null, '', '#context');
    agentContextPage ??= createAgentContextPage();
    void agentContextPage.load();
  }
  if (state.page === 'compare') renderCompare(true);
  if (state.page === 'auto') {
    const autoFrame = byId<HTMLIFrameElement>('autoFrame');
    if (!autoFrame.src) autoFrame.src = '/model-selector-flow.html?theme=' + theme();
    history.replaceState(null, '', '#auto');
  }
}

function setTheme(paper: boolean): void {
  state.paper = paper;
  document.documentElement.classList.toggle('paper', paper);
  selectAttr('data-theme', paper ? 'paper' : 'ink');
  const chatOpen = byId<HTMLAnchorElement>('chatOpen');
  if (chatOpen.href) {
    const standalone = new URL(chatOpen.href);
    standalone.searchParams.set('theme', theme());
    chatOpen.href = standalone.href;
  }
  const radioStages = document.getElementById('radioStages') as HTMLAnchorElement | null;
  if (radioStages) radioStages.href = '/alarm-clock.html?theme=' + theme();
  componentMap?.themeChanged();
  standalonePage?.themeChanged(theme());
  const msg = { deckTheme: theme() };
  for (const f of [chatFrame, byId<HTMLIFrameElement>('autoFrame')]) {
    try {
      f.contentWindow?.postMessage(msg, location.origin);
    } catch {
      /* ignore cross-origin */
    }
  }
}

function renderStyleGuide(): void {
  const renderColorRows = (rows: readonly ColorToken[]): string =>
    rows
      .map(
        ([tok, role, dark, light]) => `
        <tr class="copy" data-copy="var(${tok})"><td><code>${tok}</code><div class="tok-role">${role}</div></td>
          <td><span class="sw"><i style="background:${dark}"></i>${dark}</span></td>
          <td><span class="sw"><i style="background:${light}"></i>${light}</span></td></tr>`,
      )
      .join('');
  const renderTypeRows = (rows: readonly TypeScaleItem[]): string =>
    rows
      .map(
        (t) => `
        <tr class="copy" data-copy="${t.css}"><td><b style="font-weight:500">${t.name}</b><br><span style="color:var(--ink-soft);font-size:12px">${t.role}</span></td>
          <td class="sample" style="${t.style}">${t.sample}</td><td><code>${t.css}</code></td></tr>`,
      )
      .join('');
  byId('colorRows').innerHTML = renderColorRows(COLOR_TOKENS);
  byId('typeRows').innerHTML = renderTypeRows(TYPE_SCALE);
  byId('systemRows').innerHTML = STYLE_SYSTEM.map(
    ([dim, rule]) => `<tr><td><b>${dim}</b></td><td style="color:var(--ink-body)">${rule}</td></tr>`,
  ).join('');

  const core = new Set(['--chat-bg', '--eo-surface-solid', '--text-primary', '--accent', '--fg-amber']);
  const corePalette = byId('corePalette');
  for (const [token, role, dark, light] of COLOR_TOKENS.filter(([tok]) => core.has(tok))) {
    const sample = document.createElement('div');
    sample.style.setProperty('--swatch-dark', dark);
    sample.style.setProperty('--swatch-light', light);
    const swatch = document.createElement('i');
    swatch.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.textContent = role;
    sample.title = token;
    sample.append(swatch, name);
    corePalette.append(sample);
  }
  byId('styleDoc').addEventListener('click', (e: MouseEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    const row = target?.closest<HTMLElement>('[data-copy]');
    if (row?.dataset.copy) copy(row.dataset.copy, row.dataset.copy);
  });
  document.querySelectorAll<HTMLElement>('[data-jump]').forEach((b) => {
    b.addEventListener('click', () => {
      if (!b.dataset.jump) return;
      byId(b.dataset.jump).scrollIntoView({
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    });
  });
}

const CMP_DOT: Readonly<Record<Exclude<CompetitorStatusId, 'all'>, string>> = {
  gap: '#ff7a60',
  partial: '#f6c16a',
  have: '#3fcf8e',
  edge: '#ffa66b',
  cut: '#8a8882',
};
const CMP_STATUS_LABEL = Object.fromEntries(COMPETITOR_STATUSES.map((s) => [s.id, s.short])) as Record<CompetitorStatusId, string>;
const CMP_CATEGORIES = [...new Set(COMPETITOR_MATRIX.map((r) => r.category))];

function renderCompare(syncHash: boolean): void {
  const counts: Record<CompetitorStatusId, number> = {
    all: COMPETITOR_MATRIX.length,
    gap: 0,
    partial: 0,
    have: 0,
    edge: 0,
    cut: 0,
  };
  for (const s of COMPETITOR_STATUSES) {
    if (s.id !== 'all') counts[s.id] = COMPETITOR_MATRIX.filter((r) => r.status === s.id).length;
  }
  const list = byId('compareList');
  list.innerHTML =
    '<h2>Verdict</h2>' +
    COMPETITOR_STATUSES.map(
      (s) => `
        <button class="item" data-cmp-status="${s.id}" aria-current="${state.cmpCategory === 'all' && state.cmpStatus === s.id}">
          <div class="item-row"><b>${s.label}</b><span class="item-ct">${counts[s.id]}</span></div>
          <span>${s.sub}</span>
        </button>`,
    ).join('') +
    '<h2>Category</h2>' +
    CMP_CATEGORIES.map((cat) => {
      const ct = COMPETITOR_MATRIX.filter((r) => r.category === cat).length;
      return `<button class="item" data-cmp-cat="${cat}" aria-current="${state.cmpCategory === cat}">
          <div class="item-row"><b>${cat}</b><span class="item-ct">${ct}</span></div>
        </button>`;
    }).join('');

  byId('compareKpis').innerHTML = COMPETITOR_STATUSES.filter(
    (s): s is (typeof COMPETITOR_STATUSES)[number] & { id: Exclude<CompetitorStatusId, 'all'> } => s.id !== 'all',
  )
    .map(
      (s) => `
        <button class="cmp-kpi" type="button" data-cmp-kpi="${s.id}" aria-pressed="${state.cmpStatus === s.id && state.cmpCategory === 'all'}">
          <span class="k-num">${counts[s.id]}</span>
          <span class="k-lbl"><i class="k-dot" style="background:${CMP_DOT[s.id]}"></i>${s.label}</span>
        </button>`,
    )
    .join('');

  selectAttr('data-cmp-provider', state.cmpProvider);

  const q = state.cmpQuery.trim().toLowerCase();
  const rows = COMPETITOR_MATRIX.filter((r) => {
    if (state.cmpStatus !== 'all' && r.status !== state.cmpStatus) return false;
    if (state.cmpCategory !== 'all' && r.category !== state.cmpCategory) return false;
    if (state.cmpProvider !== 'all' && !['yes', 'part'].includes(r.providers[state.cmpProvider][0])) return false;
    if (q) {
      const hay = [r.name, r.category, r.clanker, r.verdict, ...Object.values(r.providers).map((p) => p[1])].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  byId('compareShown').textContent = `${rows.length} / ${COMPETITOR_MATRIX.length} shown`;
  byId('compareEmpty').hidden = rows.length > 0;
  const cell = ([st, note]: ProviderCell): string =>
    `<td><span class="cmp-cell is-${st}"><i class="cmp-dot is-${st}"></i><span>${note}</span></span></td>`;
  byId('compareRows').innerHTML = rows
    .map(
      (r) => `
        <tr>
          <td>
            <div class="cmp-feat-top">
              <span class="cmp-feat-name">${r.name}</span>
              <span class="cmp-badge is-${r.status}">${CMP_STATUS_LABEL[r.status]}</span>
              ${r.priority ? `<span class="cmp-prio">${r.priority}</span>` : ''}
            </div>
            <div class="cmp-feat-cat">${r.category}</div>
            <div class="cmp-feat-note">${r.verdict}</div>
          </td>
          <td class="is-clanker"><span class="cmp-clanker-cell">${r.clanker}</span></td>
          ${cell(r.providers.claude)}
          ${cell(r.providers.codex)}
          ${cell(r.providers.gemini)}
          ${cell(r.providers.copilot)}
        </tr>`,
    )
    .join('');

  if (syncHash) {
    const suffix = state.cmpStatus !== 'all' ? `/${state.cmpStatus}` : '';
    history.replaceState(null, '', `#compare${suffix}`);
  }
}

byId('compareList').addEventListener('click', (e: MouseEvent) => {
  const target = e.target instanceof Element ? e.target : null;
  const st = target?.closest<HTMLElement>('[data-cmp-status]');
  if (st?.dataset.cmpStatus) {
    state.cmpStatus = st.dataset.cmpStatus as CompetitorStatusId;
    state.cmpCategory = 'all';
    renderCompare(true);
    return;
  }
  const cat = target?.closest<HTMLElement>('[data-cmp-cat]');
  if (cat?.dataset.cmpCat) {
    state.cmpCategory = state.cmpCategory === cat.dataset.cmpCat ? 'all' : cat.dataset.cmpCat;
    state.cmpStatus = 'all';
    renderCompare(true);
  }
});

byId('compareKpis').addEventListener('click', (e: MouseEvent) => {
  const target = e.target instanceof Element ? e.target : null;
  const k = target?.closest<HTMLElement>('[data-cmp-kpi]');
  if (!k?.dataset.cmpKpi) return;
  const kpi = k.dataset.cmpKpi as CompetitorStatusId;
  state.cmpCategory = 'all';
  state.cmpStatus = state.cmpStatus === kpi ? 'all' : kpi;
  renderCompare(true);
});

byId('compareProviders').addEventListener('click', (e: MouseEvent) => {
  const target = e.target instanceof Element ? e.target : null;
  const b = target?.closest<HTMLElement>('[data-cmp-provider]');
  if (!b?.dataset.cmpProvider) return;
  state.cmpProvider = b.dataset.cmpProvider as AtlasState['cmpProvider'];
  renderCompare(false);
});

byId<HTMLInputElement>('compareSearch').addEventListener('input', (e: Event) => {
  state.cmpQuery = (e.target as HTMLInputElement).value;
  renderCompare(false);
});

document.querySelectorAll<HTMLElement>('[data-page]').forEach((b) => {
  b.addEventListener('click', () => {
    const page = b.dataset.page as NavPage | undefined;
    if (!page) return;
    if (page === 'screens' && STORY_IDS.has(state.screen)) state.screen = 'active';
    showPage(page);
  });
});

document.querySelectorAll<HTMLElement>('[data-theme]').forEach((b) => {
  b.addEventListener('click', () => setTheme(b.dataset.theme === 'paper'));
});

byId('hostHighlight').addEventListener('click', () => {
  state.highlight = state.original || !state.highlight;
  state.original = false;
  updateHostView();
});

byId('hostOriginal').addEventListener('click', () => {
  state.original = !state.original;
  updateHostView();
});

function releaseHostPreview(): void {
  if (!state.spaceHeld) return;
  state.spaceHeld = false;
  updateHostView();
}

document.addEventListener('keyup', (e: KeyboardEvent) => {
  if (e.code === 'Space') releaseHostPreview();
});
window.addEventListener('blur', releaseHostPreview);
document.addEventListener('visibilitychange', releaseHostPreview);

// Space still activates a button reached with the keyboard. Clicking a control leaves the preview shortcut available.
let keyboardButton: HTMLButtonElement | null = null;
document.addEventListener('focusin', (e: FocusEvent) => {
  const target = e.target instanceof Element ? e.target : null;
  keyboardButton = target?.closest<HTMLButtonElement>('button:focus-visible') ?? null;
});
document.addEventListener('pointerdown', () => {
  keyboardButton = null;
});

function step(delta: number): void {
  const list: readonly ListItem[] = state.page === 'hosts' ? HOSTS : SCREENS;
  const cur = state.page === 'hosts' ? state.host : state.screen;
  const i = list.findIndex((x) => x.id === cur);
  const next = list[(i + delta + list.length) % list.length].id;
  if (state.page === 'hosts') showHost(next);
  else showScreen(next);
  document.querySelector<HTMLElement>(`.page:not([hidden]) .item[data-id="${next}"]`)?.focus({ preventScroll: false });
}

document.addEventListener('keydown', (e: KeyboardEvent) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    if (state.page !== 'style') showPage('style');
    document.getElementById('componentMap')?.scrollIntoView({ behavior: 'auto', block: 'nearest' });
    componentMap?.focusSearch();
    return;
  }
  const target = e.target instanceof Element ? e.target : null;
  if (target?.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (state.page === 'hosts' && e.code === 'Space' && !byId<HTMLButtonElement>('hostOriginal').disabled && e.target !== keyboardButton) {
    e.preventDefault();
    if (!e.repeat) {
      state.original = false;
      state.spaceHeld = true;
      updateHostView();
    }
    return;
  }
  if (e.key === 't' || e.key === 'T') {
    // A standalone version opens in its own theme, which can differ from Atlas: T always flips what is on screen.
    const shown = state.page === 'standalone' ? standalonePage?.shownTheme() : undefined;
    setTheme(shown ? shown === 'dark' : !state.paper);
  }
  if (state.page === 'standalone') {
    if (!target?.closest('[role="radiogroup"]') && standalonePage?.key(e.key)) e.preventDefault();
    return;
  }
  if (['style', 'dot-matrix', 'context', 'compare', 'auto'].includes(state.page)) return;
  if (e.key === 'ArrowDown' || e.key === 'j') {
    e.preventDefault();
    step(1);
  }
  if (e.key === 'ArrowUp' || e.key === 'k') {
    e.preventDefault();
    step(-1);
  }
});

// Arrow keys pressed inside an embedded screen come back as deckKey messages.
window.addEventListener('message', (e: MessageEvent<{ deckKey?: string }>) => {
  if (e.origin !== location.origin) return;
  if (e.data?.deckKey === 'ArrowDown' || e.data?.deckKey === 'ArrowRight') step(1);
  if (e.data?.deckKey === 'ArrowUp' || e.data?.deckKey === 'ArrowLeft') step(-1);
});

document.getElementById('openDotMatrixInMap')?.addEventListener('click', () => {
  showPage('style');
  const mapHost = byId('componentMap');
  mapHost.scrollIntoView({ behavior: 'auto', block: 'nearest' });
  const select = mapHost.querySelector<HTMLSelectElement>('select.map-jump-select');
  if (select) {
    select.value = 'cluster:dot-matrix';
    select.dispatchEvent(new Event('change'));
  }
});

document.getElementById('openPromptInjectionsCard')?.addEventListener('click', () => {
  showPage('style');
  const mapHost = byId('componentMap');
  mapHost.scrollIntoView({ behavior: 'auto', block: 'nearest' });
  const select = mapHost.querySelector<HTMLSelectElement>('select.map-jump-select');
  if (select) {
    select.value = 'specimen:prompt-injections';
    select.dispatchEvent(new Event('change'));
  }
});

setupCompareComposer();
renderStyleGuide();

function applyHash(): void {
  const [rawPage, item, detail, rev] = location.hash.slice(1).split('/');
  const page = VALID_PAGES.has(rawPage as NavPage) ? (rawPage as NavPage) : 'screens';
  if (page === 'hosts' && item) state.host = item;
  if (page === 'standalone') standaloneTarget = [item || undefined, detail || undefined, rev || undefined];
  if (page === 'films') standaloneTarget = [item || 'all', 'home', 'film'];
  if (page === 'screens' && item) state.screen = item;
  if (page === 'walkthrough') state.screen = item === 'consultant' ? 'consultant' : 'radio';
  if (page === 'compare' && COMPETITOR_STATUSES.some((s) => s.id === item)) {
    state.cmpStatus = item as CompetitorStatusId;
  }
  showPage(page);
  if (page === 'dot-matrix' && item) dotMatrixPage?.selectGlyph(item);
}

window.addEventListener('hashchange', applyHash);
applyHash();
