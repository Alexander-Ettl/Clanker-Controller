// Atlas → Standalone app & Concept Films: ten static versions (v1 + v2) plus 40 narrated customer-scenario walkthrough films.
type Theme = 'light' | 'dark';
type Rev = 'v1' | 'v2' | 'film';

interface Site {
  readonly slug: string;
  readonly title: string;
  readonly idea: string;
  readonly theme: Theme;
  readonly signature: string;
  readonly notes: Readonly<Record<string, string>>;
  readonly changes?: Readonly<Record<string, string>>;
  readonly built: readonly string[];
}
interface Catalog {
  readonly screens: readonly string[];
  readonly sites: readonly Site[];
  readonly sitesV2?: readonly Site[];
  readonly errors: readonly string[];
}
interface FilmBeat {
  readonly start: number;
  readonly screen: string;
  readonly heading: string;
}
interface FilmChapter {
  readonly index: number;
  readonly start: number;
  readonly title: string;
  readonly question: string;
  readonly beats: readonly FilmBeat[];
}
interface FilmEntry {
  readonly slug: string;
  readonly title: string;
  readonly theme: Theme;
  readonly tagline: string;
  readonly signature: string;
  readonly video: string;
  readonly poster: string;
  readonly bytes: number;
  readonly duration: number;
  readonly chapters: readonly FilmChapter[];
}
interface FilmCatalog {
  readonly version: number;
  readonly voice: string;
  readonly films: readonly FilmEntry[];
}

export interface StandalonePageHandle {
  open(slug?: string, screen?: string, rev?: string): Promise<void>;
  themeChanged(theme: Theme): void;
  shownTheme(): Theme | undefined;
  key(key: string): boolean;
}

const LABELS: Readonly<Record<string, string>> = {
  home: 'First day', chat: 'Chat', files: 'Files', write: 'Word', pdf: 'PDF', photo: 'Photo', video: 'Video',
  context: 'What the AI sees', agents: 'Several jobs', signature: 'Its own idea', engineering: 'Engineering',
};
const STORE = 'atlas-standalone-stars';
const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l3 6.1 6.8 1-4.9 4.8 1.2 6.7-6.1-3.2-6.1 3.2 1.2-6.7-4.9-4.8 6.8-1z"/></svg>';

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function readStars(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORE) ?? '[]');
    return new Set(Array.isArray(saved) ? saved.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Lays an app window of at least 1440 × 900 into the room there is, and shrinks it only when it has to. */
function fit(box: HTMLElement, frame: HTMLIFrameElement, grow: boolean): void {
  const { clientWidth: w, clientHeight: h } = box;
  if (!w || !h) return;
  const width = grow ? Math.min(1920, Math.max(1440, w)) : 1440;
  const height = grow ? Math.min(1200, Math.max(900, h)) : 900;
  const scale = Math.min(1, w / width, h / height);
  Object.assign(frame.style, {
    width: `${width}px`, height: `${height}px`, transform: `scale(${scale})`,
    left: `${Math.max(0, (w - width * scale) / 2)}px`, top: `${grow ? Math.max(0, (h - height * scale) / 2) : 0}px`,
  });
}

export function createStandalonePage(
  copy: (text: string, label: string) => void,
  onFilmMode?: (inFilm: boolean) => void,
): StandalonePageHandle {
  const root = document.getElementById('page-standalone');
  if (!root) throw new Error('Missing Atlas element #page-standalone');
  const list = make('nav', 'list');
  list.setAttribute('aria-label', 'Standalone versions');
  const stage = make('section', 'sa-stage');
  const bar = make('div', 'sa-bar');
  const tabs = make('div', 'seg sa-moments');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Moment');
  const revSwitch = make('div', 'seg sa-rev');
  revSwitch.setAttribute('role', 'tablist');
  revSwitch.setAttribute('aria-label', 'Design revision');
  const revButtons: Record<Rev, HTMLButtonElement> = {
    v1: make('button', '', 'Version 1'),
    v2: make('button', '', 'Version 2'),
    film: make('button', '', 'Film'),
  };
  for (const r of ['v1', 'v2', 'film'] as const) {
    revButtons[r].type = 'button';
    revButtons[r].setAttribute('role', 'tab');
    revButtons[r].dataset.rev = r;
    revButtons[r].title = r === 'v1'
      ? 'Original Astra build (press V to toggle)'
      : r === 'v2'
        ? 'Refined Version 2 (press V to toggle)'
        : 'Narrated 2:20 walkthrough film (press F)';
    revButtons[r].addEventListener('click', () => show(slug, screen, r));
  }
  revSwitch.append(revButtons.v1, revButtons.v2, revButtons.film);
  revSwitch.hidden = true;
  bar.append(tabs, revSwitch);

  const alone = make('a', 'sa-action', 'Open alone');
  alone.target = '_blank';
  const inspectLive = make('button', 'sa-action sa-inspect', 'Inspect live V2 screen');
  inspectLive.type = 'button';
  inspectLive.hidden = true;
  const full = make('button', 'sa-action', 'Full screen');
  full.type = 'button';
  const star = make('button', 'sa-star');
  star.type = 'button';
  star.innerHTML = STAR;
  const picks = make('button', 'sa-action');
  picks.type = 'button';
  const caption = make('p', 'sa-caption');
  const tools = make('div', 'sa-tools');
  tools.append(caption, inspectLive, star, picks, full, alone);
  const head = make('div', 'sa-head');
  head.append(bar, tools);

  const single = make('div', 'sa-single');
  const frame = make('iframe');
  frame.title = 'Standalone version';
  const missing = make('p', 'sa-missing', 'This screen is not built yet.');
  missing.hidden = true;
  single.append(frame, missing);

  // Theater player for Film mode (4 customer scenarios per concept)
  const theater = make('div', 'sa-film');
  theater.hidden = true;
  const videoWrap = make('div', 'sa-video-wrap');
  const video = make('video', 'sa-video');
  video.controls = true;
  video.playsInline = true;
  video.preload = 'metadata';
  videoWrap.append(video);
  const filmMeta = make('div', 'sa-film-meta');
  const chapterBar = make('div', 'sa-chapters');
  chapterBar.setAttribute('role', 'tablist');
  chapterBar.setAttribute('aria-label', 'Customer scenarios');
  const questionLine = make('p', 'sa-question');
  filmMeta.append(chapterBar, questionLine);
  theater.append(videoWrap, filmMeta);

  const grid = make('div', 'sa-grid');
  stage.append(head, single, theater, grid);
  root.append(list, stage);

  let catalog: Catalog | undefined;
  let filmCatalog: FilmCatalog | undefined;
  let slug = 'all';
  let screen = 'home';
  let rev: Rev = 'v1';
  let chosen: Theme | undefined;
  let activeFilmSlug = '';
  let activeBeatScreen = 'home';
  let lastChapterIdx = -1;
  const stars = readStars();

  const hasV2 = (): boolean => Boolean(catalog?.sitesV2?.length);
  const hasFilms = (): boolean => Boolean(filmCatalog?.films?.length);
  const activeSites = (): readonly Site[] => ((rev === 'v2' || rev === 'film') && catalog?.sitesV2?.length ? catalog.sitesV2 : catalog?.sites ?? []);
  const folderOf = (r: Rev): string => (r === 'v1' ? 'sites' : 'sites-v2');
  const starKey = (s: string, sc: string, r: Rev): string => (r === 'v1' ? `${s}/${sc}` : `v2/${s}/${sc}`);
  const themeOf = (site: Site): Theme => chosen ?? site.theme;
  const address = (site: Site, at: string, r: Rev = rev): string => `/standalone/${folderOf(r)}/${site.slug}/${at}.html?theme=${themeOf(site)}`;
  const current = (): Site | undefined => activeSites().find((s) => s.slug === slug);
  const currentFilm = (s = slug): FilmEntry | undefined => filmCatalog?.films.find((f) => f.slug === s);

  const moments = (): readonly string[] => {
    const shared = catalog?.screens ?? [];
    return current()?.built.includes('engineering') ? [...shared, 'engineering'] : shared;
  };

  const observer = new ResizeObserver((entries) => {
    for (const { target } of entries) {
      const inner = target.querySelector('iframe');
      if (target instanceof HTMLElement && inner) fit(target, inner, target === single);
    }
  });
  observer.observe(single);

  function syncFilmState(): void {
    const f = currentFilm();
    if (!f || rev !== 'film') return;
    const t = video.currentTime || 0;
    const chIdx = Math.max(0, Math.min(f.chapters.length - 1, Math.floor(t / 35)));
    const ch = f.chapters[chIdx];
    const beatIdx = Math.max(0, Math.min((ch?.beats.length ?? 1) - 1, Math.floor((t % 35) / 5)));
    const beat = ch?.beats[beatIdx];
    activeBeatScreen = beat?.screen ?? 'home';
    inspectLive.textContent = `Inspect ${activeBeatScreen === 'signature' ? f.signature : (LABELS[activeBeatScreen] ?? activeBeatScreen)} in V2 →`;
    if (chIdx !== lastChapterIdx) {
      lastChapterIdx = chIdx;
      for (const btn of chapterBar.querySelectorAll<HTMLButtonElement>('button')) {
        btn.setAttribute('aria-selected', String(Number(btn.dataset.ch) === chIdx));
      }
      if (ch) questionLine.textContent = ch.question;
    }
  }

  video.addEventListener('timeupdate', syncFilmState);
  video.addEventListener('seeked', syncFilmState);

  inspectLive.addEventListener('click', () => {
    video.pause();
    show(slug, activeBeatScreen, 'v2');
  });

  function drawStar(): void {
    const site = current();
    const inFilm = rev === 'film';
    const on = Boolean(site && !inFilm && stars.has(starKey(site.slug, screen, rev)));
    star.hidden = !site || inFilm;
    full.hidden = !site || inFilm;
    alone.hidden = !site;
    inspectLive.hidden = !(site && inFilm);
    star.setAttribute('aria-pressed', String(on));
    star.setAttribute('aria-label', on ? `Remove ${rev} from picks` : `Add ${rev} to picks`);
    star.title = on ? `Remove ${rev} from picks` : `Add ${rev} to picks`;
    picks.hidden = !stars.size || inFilm;
    picks.textContent = `Copy picks (${stars.size})`;
    for (const item of list.querySelectorAll<HTMLElement>('[data-slug]')) {
      const id = item.dataset.slug;
      const count = [...stars].filter((s) => s.startsWith(`${id}/`) || s.startsWith(`v2/${id}/`)).length;
      const markEl = item.querySelector('.sa-count');
      if (markEl) markEl.textContent = count ? `★ ${count}` : '';
    }
  }

  function drawLists(): void {
    if (!catalog) return;
    revSwitch.hidden = !hasV2() && !hasFilms();
    revButtons.v2.hidden = !hasV2();
    revButtons.film.hidden = !hasFilms();
    list.replaceChildren();
    const entries = [{ slug: 'all', title: 'All side by side', idea: 'Compare all ten concepts together' }, ...catalog.sites];
    entries.forEach((entry, i) => {
      if (i === 1) list.append(make('h2', '', 'Versions'));
      const item = make('button', 'item');
      item.type = 'button';
      item.dataset.slug = entry.slug;
      const name = make('b', '', i ? `${i}. ${entry.title}` : entry.title);
      name.append(make('i', 'sa-count'));
      item.append(name, make('span', '', entry.idea));
      item.addEventListener('click', () => show(entry.slug, screen, rev));
      list.append(item);
    });
    tabs.replaceChildren(...[...catalog.screens, 'engineering'].map((id) => {
      const tab = make('button', '', LABELS[id] ?? id);
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.dataset.screen = id;
      tab.addEventListener('click', () => show(slug, id, rev === 'film' ? 'v2' : rev));
      return tab;
    }));
  }

  function mark(): void {
    const site = current();
    const inFilm = rev === 'film';
    onFilmMode?.(inFilm);
    for (const item of list.querySelectorAll<HTMLElement>('[data-slug]')) item.setAttribute('aria-current', String(item.dataset.slug === slug));
    tabs.hidden = inFilm;
    for (const tab of tabs.querySelectorAll<HTMLElement>('[data-screen]')) tab.setAttribute('aria-selected', String(tab.dataset.screen === screen));
    for (const r of ['v1', 'v2', 'film'] as const) revButtons[r].setAttribute('aria-selected', String(rev === r));
    const engineering = tabs.querySelector<HTMLButtonElement>('[data-screen="engineering"]');
    if (engineering) engineering.hidden = !site?.built.includes('engineering');
    const signature = tabs.querySelector<HTMLElement>('[data-screen="signature"]');
    if (signature) signature.textContent = site?.signature ?? LABELS.signature ?? '';
    if (inFilm) {
      const f = currentFilm();
      if (f) {
        caption.textContent = `${f.tagline} · 4 customer scenarios (${fmtClock(f.duration)}), narrated with ${filmCatalog?.voice ?? 'Kokoro Heart'}.`;
        alone.textContent = 'Download MP4 ↓';
        alone.href = f.video;
        alone.setAttribute('download', `${f.title}-V2.mp4`);
      } else {
        caption.textContent = '40 narrated customer-scenario walkthroughs across all 10 Atlas V2 concepts. Click any concept film to watch.';
      }
    } else if (site) {
      const note = site.notes[screen] ?? '';
      const diff = rev === 'v2' ? site.changes?.[screen] : undefined;
      caption.textContent = diff ? `v2 change: ${diff}` : note;
      alone.textContent = 'Open alone';
      alone.removeAttribute('download');
      alone.href = address(site, screen);
    } else {
      caption.textContent = hasV2()
        ? `Showing ${rev === 'v2' ? 'Version 2' : 'Version 1'}. Click a version to step inside. ← → moment, ↑ ↓ family, V flips v1/v2, F film, T theme.`
        : 'Click a version to step inside. ← → changes the moment, ↑ ↓ the version, T the theme.';
    }
    drawStar();
    const hash = inFilm
      ? (slug === 'all' ? '#films' : `#films/${slug}`)
      : (rev === 'v2' ? `#standalone/${slug}/${screen}/v2` : `#standalone/${slug}/${screen}`);
    history.replaceState(null, '', hash);
  }

  function drawGrid(): void {
    for (const old of grid.querySelectorAll('.sa-thumb')) observer.unobserve(old);
    if (rev === 'film' && filmCatalog) {
      grid.classList.add('is-films');
      grid.replaceChildren(...activeSites().map((site, i) => {
        const f = currentFilm(site.slug);
        const card = make('button', 'sa-card sa-film-card');
        card.type = 'button';
        const thumb = make('span', 'sa-film-thumb');
        if (f) {
          const img = make('img');
          img.src = f.poster;
          img.alt = `${f.title} concept film poster`;
          img.loading = 'lazy';
          const badge = make('span', 'sa-film-badge', `▶ 2:20 · 4 scenarios`);
          thumb.append(img, badge);
        }
        const label = make('span', 'sa-label');
        const headRow = make('span', 'sa-film-card-head');
        headRow.append(make('b', '', `${i + 1}. ${site.title}`), make('em', 'sa-film-sig', f?.signature ?? site.signature));
        label.append(headRow, make('span', '', f?.tagline ?? site.idea));
        card.append(thumb, label);
        card.addEventListener('click', () => {
          show(site.slug, screen, 'film');
          void video.play().catch(() => {});
        });
        return card;
      }));
      return;
    }
    grid.classList.remove('is-films');
    grid.replaceChildren(...activeSites().map((site, i) => {
      const card = make('button', 'sa-card');
      card.type = 'button';
      const thumb = make('span', 'sa-thumb');
      if (site.built.includes(screen)) {
        const inner = make('iframe');
        inner.loading = 'lazy';
        inner.tabIndex = -1;
        inner.setAttribute('aria-hidden', 'true');
        inner.src = address(site, screen);
        thumb.append(inner);
        observer.observe(thumb);
      } else thumb.append(make('span', 'sa-missing', 'Not built yet'));
      const label = make('span', 'sa-label');
      const sub = rev === 'v2' && site.changes?.[screen]
        ? site.changes[screen]
        : (screen === 'signature' ? site.signature : site.idea);
      label.append(make('b', '', `${i + 1}. ${site.title}`), make('span', '', sub ?? ''));
      card.append(thumb, label);
      card.addEventListener('click', () => show(site.slug, screen, rev));
      return card;
    }));
  }

  function loadFilm(f: FilmEntry): void {
    const switching = activeFilmSlug !== f.slug;
    const prevTime = switching && activeFilmSlug ? (video.currentTime || 0) : 0;
    const wasPlaying = switching && !video.paused && !video.ended;
    activeFilmSlug = f.slug;
    lastChapterIdx = -1;
    chapterBar.replaceChildren(...f.chapters.map((ch) => {
      const b = make('button', 'sa-ch');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.dataset.ch = String(ch.index);
      b.setAttribute('aria-selected', String(ch.index === 0));
      b.append(make('span', 'sa-ch-t', fmtClock(ch.start)), make('span', '', ch.title));
      b.addEventListener('click', () => {
        video.currentTime = ch.start + 0.05;
        syncFilmState();
        void video.play().catch(() => {});
      });
      return b;
    }));
    questionLine.textContent = f.chapters[0]?.question ?? '';
    if (switching || !video.getAttribute('src')) {
      video.poster = f.poster;
      video.src = f.video;
      video.onloadedmetadata = () => {
        if (prevTime > 0 && prevTime < f.duration - 2) video.currentTime = prevTime;
        syncFilmState();
        if (wasPlaying) void video.play().catch(() => {});
      };
    }
    syncFilmState();
  }

  function show(nextSlug: string, nextScreen: string, nextRev: Rev = rev): void {
    if (!catalog) return;
    rev = nextRev === 'film' && hasFilms()
      ? 'film'
      : nextRev === 'v2' && hasV2()
        ? 'v2'
        : 'v1';
    const sites = activeSites();
    slug = sites.some((s) => s.slug === nextSlug) ? nextSlug : 'all';
    screen = moments().includes(nextScreen) ? nextScreen : nextScreen === 'engineering' ? 'files' : 'home';
    const site = current();
    const inFilm = rev === 'film';
    if (!inFilm && !video.paused) video.pause();
    single.hidden = !site || inFilm;
    theater.hidden = !(site && inFilm);
    grid.hidden = Boolean(site);
    if (site && inFilm) {
      const f = currentFilm(site.slug);
      frame.contentWindow?.location.replace('about:blank');
      grid.replaceChildren();
      if (f) loadFilm(f);
    } else if (site) {
      frame.title = `${site.title} (${rev}): ${LABELS[screen] ?? screen}`;
      const ready = site.built.includes(screen);
      frame.hidden = !ready;
      missing.hidden = ready;
      frame.contentWindow?.location.replace(ready ? address(site, screen) : 'about:blank');
      grid.replaceChildren();
      fit(single, frame, true);
    } else {
      frame.contentWindow?.location.replace('about:blank');
      drawGrid();
    }
    mark();
    list.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }

  star.addEventListener('click', () => {
    const id = starKey(slug, screen, rev);
    if (!stars.delete(id)) stars.add(id);
    try { localStorage.setItem(STORE, JSON.stringify([...stars])); } catch { /* private window */ }
    drawStar();
  });
  picks.addEventListener('click', () => {
    const lines = (catalog?.sites ?? []).flatMap((site) => {
      const picked: string[] = [];
      for (const s of [...(catalog?.screens ?? []), 'engineering']) {
        const label = s === 'signature' ? site.signature : LABELS[s] ?? s;
        if (stars.has(starKey(site.slug, s, 'v1'))) picked.push(`${label} v1 (sites/${site.slug}/${s}.html)`);
        if (stars.has(starKey(site.slug, s, 'v2'))) picked.push(`${label} v2 (sites-v2/${site.slug}/${s}.html)`);
      }
      return picked.length ? [`${site.title}: ${picked.join(', ')}`] : [];
    });
    copy(`Standalone picks\n${lines.join('\n')}`, 'picks');
  });
  full.addEventListener('click', () => { void single.requestFullscreen(); });

  window.addEventListener('message', (e: MessageEvent<{ standaloneKey?: string; standaloneScreen?: string }>) => {
    if (e.origin !== location.origin || e.source !== frame.contentWindow || root.hidden) return;
    if (e.data?.standaloneKey) document.dispatchEvent(new KeyboardEvent('keydown', { key: e.data.standaloneKey }));
    if (e.data?.standaloneScreen && moments().includes(e.data.standaloneScreen) && current()) {
      screen = e.data.standaloneScreen;
      mark();
    }
  });

  return {
    async open(nextSlug = slug, nextScreen = screen, nextRev?: string) {
      if (!catalog) {
        try {
          const [catRes, filmRes] = await Promise.all([
            fetch('/atlas/standalone.json'),
            fetch('/standalone/films/films.json').catch(() => null),
          ]);
          if (!catRes.ok) throw new Error(`HTTP ${catRes.status}`);
          catalog = await catRes.json() as Catalog;
          if (filmRes?.ok) filmCatalog = await filmRes.json() as FilmCatalog;
        } catch (error) {
          list.replaceChildren(make('p', 'sa-caption', `The versions could not be loaded (${error instanceof Error ? error.message : 'unknown'}). Reload to try again.`));
          return;
        }
        drawLists();
      }
      const wantedRev: Rev = nextRev === 'film' ? 'film' : nextRev === 'v2' ? 'v2' : nextRev === 'v1' ? 'v1' : rev;
      show(nextSlug, nextScreen, wantedRev);
    },
    shownTheme() {
      const site = current();
      return site && themeOf(site);
    },
    themeChanged(theme) {
      chosen = theme;
      for (const f of root.querySelectorAll('iframe')) f.contentWindow?.postMessage({ deckTheme: theme }, location.origin);
      const site = current();
      if (site && rev !== 'film') alone.href = address(site, screen);
    },
    key(key) {
      if (!catalog) return false;
      const turn = (all: readonly string[], now: string, by: number): string => all[(all.indexOf(now) + by + all.length) % all.length] ?? now;
      const versions = ['all', ...activeSites().map((s) => s.slug)];
      if (key === 'ArrowRight' && rev !== 'film') show(slug, turn(moments(), screen, 1), rev);
      else if (key === 'ArrowLeft' && rev !== 'film') show(slug, turn(moments(), screen, -1), rev);
      else if (key === 'ArrowDown') show(turn(versions, slug, 1), screen, rev);
      else if (key === 'ArrowUp') show(turn(versions, slug, -1), screen, rev);
      else if ((key === 'v' || key === 'V') && hasV2()) show(slug, screen, rev === 'v2' ? 'v1' : 'v2');
      else if ((key === 'f' || key === 'F') && hasFilms()) show(slug, screen, rev === 'film' ? 'v2' : 'film');
      else return false;
      return true;
    },
  };
}
