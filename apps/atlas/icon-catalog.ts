interface IconEntry { callSign: string; name: string; group: string; file: string; line: number; svg: string }
interface Catalog { entries: IconEntry[]; dynamicLocations: number }

const liveCatalog = new Map<string, Promise<Catalog>>();
function loadCatalog(url: string): Promise<Catalog> {
  const cached = liveCatalog.get(url);
  if (cached) return cached;
  const response = fetch(url).then(async r => {
    if (!r.ok) throw new Error('Icon inventory unavailable');
    const data = await r.json() as Catalog;
    if (!Array.isArray(data.entries) || !data.entries.length) throw new Error('Empty icon inventory');
    return data;
  }).catch((error: unknown) => { liveCatalog.delete(url); throw error; });
  liveCatalog.set(url, response);
  return response;
}
const css = `
:host{display:block;color:var(--ink,CanvasText);min-width:0}
h3,h4,p,ul{margin:0}h3{font-size:21px;font-weight:600;line-height:1.2}
.summary{font-size:12px;line-height:1.5;color:var(--ink-soft,GrayText);margin:7px 0 16px;max-width:68ch}
section{padding:10px 0 14px;border-top:1px solid var(--hairline,#8885)}
h4{font-size:13px;font-weight:600;line-height:1.4;margin-bottom:8px}h4 small{font-weight:400;color:var(--ink-soft,GrayText);margin-left:.5em}
ul{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(88px,100%),1fr));gap:5px}
li{min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:8px 4px;min-height:44px;background:var(--surface,transparent);border-radius:4px}
.glyph{width:24px;height:24px;flex-shrink:0;display:grid;place-items:center}
.call-sign{font:700 12px/1.2 var(--sans,system-ui);color:var(--accent);white-space:nowrap}
img{display:block;width:24px;height:24px;object-fit:contain}
.name{font:400 10px/1.2 var(--sans,system-ui);color:var(--ink-body,CanvasText);text-align:center;overflow-wrap:anywhere}
`;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, name?: string) => {
  const node = document.createElement(tag); if (name) node.className = name; return node;
};
export async function mountIconCatalog(host: HTMLElement): Promise<void> {
  const root = host.shadowRoot || host.attachShadow({mode:'open'});
  const style = make('style'); style.textContent = css;
  const title = make('h3'); title.textContent = 'Icon inventory';
  const summary = make('p', 'summary'); summary.textContent = 'Loading production icons…';
  root.replaceChildren(style, title, summary);
  try {
    const data = await loadCatalog('/atlas/icon-catalog.json');
    if (!root.contains(summary)) return;
    summary.textContent = `${data.entries.length} named entries from shipped sources. Dynamic provider, editor-theme and data-driven graphics appear in their native contexts, not as invented icons.`;
    const groups = new Map<string, IconEntry[]>();
    for (const entry of data.entries) { if (!groups.has(entry.group)) groups.set(entry.group, []); groups.get(entry.group)!.push(entry); }
    for (const [group, entries] of groups) {
      const section = make('section'), heading = make('h4'), count = make('small');
      heading.textContent = group; count.textContent = String(entries.length); heading.append(count);
      const list = make('ul'); list.setAttribute('aria-label', group);
      for (const entry of entries) {
        const tile = make('li'), mark = make('span', 'glyph'), label = make('span','name'), img = make('img');
        const sign = make('span','call-sign'); sign.textContent = entry.callSign;
        tile.dataset.callSign = entry.callSign;
        tile.title = `${entry.callSign} · ${entry.name} · ${entry.file}:${entry.line}`;
        // Images isolate gradients, mask IDs and provider markup from the dashboard document.
        img.alt = ''; img.draggable = false; img.loading = 'lazy'; img.decoding = 'async';
        // Let the theme choose the document color inherited by monochrome SVG strokes.
        const drawing = /<svg\b[^>]*\sxmlns\s*=/.test(entry.svg) ? entry.svg : entry.svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
        const brand = entry.svg.match(/--ah-brand:(#[0-9a-f]{6})/i)?.[1];
        if (brand) { mark.style.backgroundColor = brand; mark.style.padding = '4px'; mark.style.borderRadius = '5px'; }
        const colored = drawing.replace(/^(<svg\b[^>]*>)/, '$1<style>:root{color:#ebeae5}@media(prefers-color-scheme:light){:root{color:#222326}}</style>');
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(colored);
        mark.append(img); label.textContent = entry.name; tile.append(mark, sign, label); list.append(tile);
      }
      section.append(heading,list); root.append(section);
    }
  } catch {
    if (root.contains(summary)) summary.textContent = 'Icon inventory could not be loaded from this build.';
  }
}
