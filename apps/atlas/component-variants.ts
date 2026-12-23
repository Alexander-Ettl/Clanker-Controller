import { COMPONENT_GROUPS, type ComponentSpecimen } from './component-specimens.js';

export type Variant = { id: string; file: string; source: string };
export type ReviewCard = {
  specimen: ComponentSpecimen;
  slot: HTMLElement;
  variant?: Variant;
  comparing?: boolean;
};
const iconPaths = {
  previous: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  favorite: 'M12 2.5l3 6.1 6.8 1-4.9 4.8 1.2 6.7-6.1-3.2-6.1 3.2 1.2-6.7-4.9-4.8 6.8-1z',
};
function control(icon: keyof typeof iconPaths, label: string) {
  const button = document.createElement('button');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' + iconPaths[icon] + '"/></svg>';
  return button;
}

function compareButton(label: string, showOriginal: (held: boolean) => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'variant-compare';
  button.textContent = label;
  button.title = label + ' · Release to return to your selection';
  button.setAttribute('aria-pressed', 'false');
  let input: number | string | undefined;
  const release = () => {
    if (input === undefined) return;
    input = undefined;
    window.removeEventListener('blur', release);
    button.setAttribute('aria-pressed', 'false');
    showOriginal(false);
  };
  const hold = (source: number | string) => {
    input = source;
    window.addEventListener('blur', release);
    button.setAttribute('aria-pressed', 'true');
    showOriginal(true);
  };
  button.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary || input !== undefined) return;
    button.setPointerCapture(e.pointerId);
    hold(e.pointerId);
  };
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    button.addEventListener(event, e => { if (input === e.pointerId) release(); });
  }
  button.onkeydown = e => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (!e.repeat && input === undefined) hold(e.key);
  };
  button.onkeyup = e => { if (input === e.key) release(); };
  button.onblur = release;
  return button;
}

export async function setupVariants<T extends ReviewCard>(
  cards: T[],
  actions: HTMLElement,
  select: HTMLSelectElement,
  refresh: (card: T) => void,
  warningHost: HTMLElement = actions,
) {
  const warn = (message: string) => {
    const status = document.createElement('span');
    status.className = 'variant-warning';
    status.textContent = message;
    warningHost.append(status);
  };
  let catalog: { variants: Variant[]; errors: string[] };
  try {
    const response = await fetch('/atlas/variants.json', { cache: 'no-cache' });
    if (!response.ok) throw Error();
    catalog = await response.json();
  } catch {
    warn('Variants unavailable. Showing originals.');
    return;
  }
  if (catalog.errors.length) warn('Skipped drafts · ' + catalog.errors.join(' · '));
  if (!catalog.variants.length) return;

  const picks = new Map<string,string>();
  const favorites = document.createElement('button');
  favorites.type = 'button';
  favorites.className = 'map-icon-btn map-favorites-btn';
  favorites.innerHTML =
    '<svg class="map-ico map-star-ico" aria-hidden="true" viewBox="0 0 24 24"><path d="' + iconPaths.favorite + '"/></svg>' +
    '<span class="map-fav-count" aria-hidden="true" hidden></span>';
  const favCount = favorites.querySelector<HTMLElement>('.map-fav-count')!;
  let storageBroken = false;
  const count = () => {
    const n = picks.size;
    favorites.dataset.count = String(n);
    favorites.classList.toggle('has-picks', n > 0);
    favCount.textContent = String(n);
    favCount.hidden = n === 0;
    favorites.setAttribute('aria-label', 'Favorites (' + n + ')');
    favorites.title = storageBroken
      ? 'Favorites (' + n + ') · Storage unavailable, picks last until reload'
      : n > 0
        ? 'Favorites (' + n + ') · Review and copy saved picks'
        : 'Favorites · Star designs to collect picks in this browser';
  };
  const dialog = document.createElement('dialog');
  dialog.className = 'variant-picks';
  dialog.setAttribute('aria-label','Atlas favorites');
  dialog.innerHTML = `<h3>Favorites</h3><p>Star one design per component. Picks stay in this browser.</p>
    <textarea readonly aria-label="Favorite designs"></textarea>
    <footer><button type="button">Copy picks</button><button type="button">Close</button></footer>`;
  const field = dialog.querySelector('textarea')!;
  const [copy, close] = dialog.querySelectorAll('button');
  close.onclick = () => dialog.close();
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(field.value); copy.textContent = 'Copied'; }
    catch { field.select(); copy.textContent = 'Select and copy'; }
  };
  favorites.onclick = () => {
    field.value = [...picks.values()].join('\n');
    field.hidden = copy.hidden = !picks.size;
    copy.textContent = 'Copy picks';
    dialog.showModal();
  };
  actions.prepend(favorites);
  warningHost.append(dialog);
  const group = document.createElement('optgroup');
  group.label = 'Components with variants';
  // Family switching: a design name shared by several members of one map group is one family-wide direction.
  const showDesign = new Map<string,(design: string | null) => void>();
  const updateFamily = new Map<string, () => void>();
  const designName = (file: string) => file.replace(/\.(css|html)$/, '');
  const compare = (members: T[], held: boolean) => {
    for (const card of members) {
      card.comparing = held;
      if (card.variant) refresh(card);
    }
  };
  for (const card of cards) {
    const { id, callSign, title } = card.specimen;
    const designs = catalog.variants.filter(v => v.id === id);
    if (!designs.length) continue;
    group.append(new Option(callSign + ' · ' + title + ' (' + designs.length + ')', 'variants:' + id));
    const key = 'atlas.favorite.' + id;
    let favorite: string | null = null;
    try { favorite = localStorage.getItem(key); } catch { /* session-only picks */ }
    if (favorite !== 'original' && !designs.some(d => d.file === favorite)) favorite = null;
    const bar = document.createElement('div');
    bar.className = 'variant-bar';
    bar.setAttribute('role','group');
    bar.setAttribute('aria-label', callSign + ' designs');
    const prev = control('previous','Previous design'), next = control('next','Next design');
    const star = control('favorite','Favorite this design');
    const original = compareButton('Hold for original', held => compare([card], held));
    const status = document.createElement('span'), name = document.createElement('span');
    status.setAttribute('aria-live','polite');
    bar.append(prev, status, next, original, star);
    card.slot.after(bar);
    let index = 0;
    const display = () => {
      const current = designs[index-1];
      original.disabled = !current;
      const label = current ? 'Variant ' + index + ' / ' + designs.length : 'Original';
      const slug = current?.file.split('.')[0].replaceAll('-', ' ');
      name.textContent = slug ? slug[0].toUpperCase() + slug.slice(1) : designs.length + (designs.length === 1 ? ' variant' : ' variants');
      status.replaceChildren(label, name);
      status.title = current ? id + '/' + current.file : 'Current webview';
      star.setAttribute('aria-pressed',String(favorite === (current?.file ?? 'original')));
      const selected = designs.findIndex(d => d.file === favorite);
      if (favorite) picks.set(id, callSign + ' · ' + title + ' · ' + (selected < 0 ? 'Original' :
        'Variant ' + (selected+1) + ' · apps/atlas/variants/' + id + '/' + favorite));
      else picks.delete(id);
      count();
      if (current !== card.variant) {
        card.variant = current;
        refresh(card);
        updateFamily.get(id)?.();
      }
    };
    const cycle = (delta: number) => {
      index = (index + delta + designs.length + 1) % (designs.length + 1);
      display();
    };
    prev.onclick = () => cycle(-1);
    next.onclick = () => cycle(1);
    bar.onkeydown = e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.stopPropagation(); e.preventDefault();
      cycle(e.key === 'ArrowLeft' ? -1 : 1);
    };
    star.onclick = () => {
      const value = card.variant?.file ?? 'original';
      favorite = favorite === value ? null : value;
      try {
        if (favorite) localStorage.setItem(key, favorite);
        else localStorage.removeItem(key);
      } catch { storageBroken = true; }
      display();
    };
    showDesign.set(id, design => { index = designs.findIndex(d => designName(d.file) === design) + 1; display(); });
    index = designs.findIndex(d => d.file === favorite) + 1;
    display();
  }
  for (const family of COMPONENT_GROUPS) {
    const members = family.items.map(s => s.id).filter(id => showDesign.has(id));
    const shared = new Map<string,number>();
    for (const v of catalog.variants) if (members.includes(v.id)) shared.set(designName(v.file), (shared.get(designName(v.file)) ?? 0) + 1);
    const directions = [...shared].filter(([,n]) => n > 1).map(([name]) => name).sort();
    const familyCards = cards.filter(c => members.includes(c.specimen.id));
    const label = familyCards[0]?.slot.closest('.map-cluster')?.querySelector('.map-cluster-label');
    if (!directions.length || !label) continue;
    const bar = document.createElement('div');
    bar.className = 'variant-bar variant-family';
    bar.setAttribute('role','group');
    bar.setAttribute('aria-label', family.title + ' family designs');
    const prev = control('previous','Previous family design'), next = control('next','Next family design');
    const status = document.createElement('span');
    status.setAttribute('aria-live','polite');
    const original = compareButton('Hold for originals', held => compare(familyCards, held));
    const updateOriginal = () => { original.disabled = !familyCards.some(card => card.variant); };
    for (const id of members) updateFamily.set(id, updateOriginal);
    updateOriginal();
    bar.append(prev, status, next, original);
    label.append(bar);
    let index = 0;
    const cycle = (delta: number) => {
      index = (index + delta + directions.length + 1) % (directions.length + 1);
      const design = directions[index-1] ?? null;
      for (const id of members) showDesign.get(id)!(design);
      const covered = design ? members.filter(id => catalog.variants.some(v => v.id === id && designName(v.file) === design)).length : members.length;
      status.textContent = design ? 'Family ' + index + ' / ' + directions.length + ' · ' + design.replaceAll('-', ' ') : 'Family · Original';
      status.dataset.position = design ? index + '/' + directions.length : 'Original';
      status.title = design ? design + ' · ' + covered + ' of ' + members.length + ' components' : directions.length + ' family-wide designs';
    };
    prev.onclick = () => cycle(-1);
    next.onclick = () => cycle(1);
    bar.onkeydown = e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.stopPropagation(); e.preventDefault();
      cycle(e.key === 'ArrowLeft' ? -1 : 1);
    };
    status.textContent = 'Family · Original';
    status.dataset.position = 'Original';
    status.title = directions.length + ' family-wide designs';
  }
  select.prepend(group);
}
