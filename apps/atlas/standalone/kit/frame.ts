// The only script a standalone mock-up may load. It follows the Atlas theme, hands arrow keys back to Atlas,
// and gives static pages three declarative behaviours so a design can react without its own code:
//   data-set="tools=on"      sets data-tools="on" on <html>; "tools=on|off" flips between the two
//   data-var="--brightness"  on a range input: writes its value to that CSS variable on <html>
//   data-play="#clip"        plays or pauses that video and sets data-playing on <html>
const page = document.documentElement;
const url = new URL(location.href);

function setTheme(value: string | null | undefined): void {
  if (value === 'light' || value === 'dark') page.dataset.theme = value;
}
setTheme(url.searchParams.get('theme'));

function mark(): void {
  for (const el of document.querySelectorAll<HTMLElement>('[data-set]')) {
    const [name, values = ''] = (el.dataset.set ?? '').split('=');
    const on = page.getAttribute(`data-${name}`) === values.split('|')[0];
    if (el.matches('[role="tab"], [role="option"]')) el.setAttribute('aria-selected', String(on));
    else if (el.matches('button')) el.setAttribute('aria-pressed', String(on));
  }
}

function writeVar(input: HTMLInputElement): void {
  if (input.dataset.var) page.style.setProperty(input.dataset.var, input.value + (input.dataset.unit ?? ''));
}

document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const setter = target?.closest<HTMLElement>('[data-set]');
  if (setter) {
    const [name, values = ''] = (setter.dataset.set ?? '').split('=');
    const [first = '', second] = values.split('|');
    const current = page.getAttribute(`data-${name}`);
    page.setAttribute(`data-${name}`, second !== undefined && current === first ? second : first);
    mark();
  }
  const player = target?.closest<HTMLElement>('[data-play]');
  const video = player && document.querySelector<HTMLVideoElement>(player.dataset.play ?? '');
  if (video) {
    if (video.paused) void video.play();
    else video.pause();
    page.toggleAttribute('data-playing', !video.paused);
  }
  // Keep the chosen theme while walking from screen to screen.
  const link = target?.closest<HTMLAnchorElement>('a[href]');
  if (link && link.origin === location.origin && link.pathname !== location.pathname && page.dataset.theme) {
    const next = new URL(link.href);
    next.searchParams.set('theme', page.dataset.theme);
    link.href = next.href;
  }
});

document.addEventListener('input', (event) => {
  if (event.target instanceof HTMLInputElement) writeVar(event.target);
});

document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input, textarea, select, video, [contenteditable], [role="tablist"], [role="listbox"], [role="slider"]')) return;
  if (parent !== window && ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 't', 'T', 'v', 'V'].includes(event.key)) {
    parent.postMessage({ standaloneKey: event.key }, location.origin);
  }
});

addEventListener('message', (event: MessageEvent<{ deckTheme?: string }>) => {
  if (event.origin === location.origin) setTheme(event.data?.deckTheme);
});

function start(): void {
  mark();
  for (const input of document.querySelectorAll<HTMLInputElement>('input[data-var]')) writeVar(input);
  const screen = location.pathname.split('/').at(-1)?.replace('.html', '');
  if (parent !== window && screen) parent.postMessage({ standaloneScreen: screen }, location.origin);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
