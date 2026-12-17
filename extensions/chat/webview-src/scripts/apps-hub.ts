/**
 * The Apps & MCP popup: one place to connect Gmail, GitHub, Figma… to every agent, see what each harness already has,
 * toggle plugins and add a custom server. main.js gives it a modal; the extension answers `appsHub` messages with
 * `appsHubResult` (extension.ts handleAppsHub, lib/cli-extensions.ts, lib/mcp-catalog.ts).
 */
(function () {
  'use strict';

  type Hub = Record<string, any>;
  const svg = (paths: string): string => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const ICON = {
    search: svg('<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>'),
    check: svg('<path d="m3.5 8.5 3 3 6-7"/>'),
    plus: svg('<path d="M8 3v10M3 8h10"/>'),
    back: svg('<path d="M10 3.5 5.5 8l4.5 4.5"/>'),
    close: svg('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>'),
    link: svg('<path d="M9.5 3.5h3v3M12.5 3.5 7.5 8.5M11 9.5v3H3.5V5h3"/>'),
    key: svg('<circle cx="5.5" cy="10.5" r="2.5"/><path d="m7.3 8.7 5.2-5.2M10.5 5.5l1.5 1.5"/>'),
    file: svg('<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/>'),
  };
  const HARNESSES: ReadonlyArray<readonly [string, string]> = [
    ['claude', 'Claude'], ['codex', 'Codex'], ['gemini', 'Antigravity'], ['copilot', 'Copilot'], ['grok', 'Grok'], ['workspace', 'This project'],
  ];
  const HARNESS_LABEL: Record<string, string> = { ...Object.fromEntries(HARNESSES), 'claude-local': 'Claude · project' };
  const TABS: ReadonlyArray<readonly [string, string]> = [['discover', 'Discover'], ['installed', 'Connected'], ['plugins', 'Plugin store'], ['custom', 'Custom']];
  const esc = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
  const initials = (name: string): string => {
    const words = String(name || '?').replace(/[^a-zA-Z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
    if (words.length > 1) return (words[0][0] + words[1][0]).toUpperCase();
    const w = words[0] || '?';
    return w.charAt(0).toUpperCase() + w.charAt(1).toLowerCase();
  };
  const hue = (name: string): number => [...String(name)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  // Service marks from Simple Icons 16.41 (CC0 path data; marks belong to their owners and only identify
  // the connector). Slack, Playwright and Context7 are not published there, so they get a category glyph,
  // never a look-alike. Unknown servers keep initials.
  const BRAND: Record<string, readonly [string, string]> = {
    gmail: ['EA4335', 'M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z'],
    googlecalendar: ['4285F4', 'M18.316 5.684H24v12.632h-5.684V5.684zM5.684 24h12.632v-5.684H5.684V24zM18.316 5.684V0H1.895A1.894 1.894 0 0 0 0 1.895v16.421h5.684V5.684h12.632zm-7.207 6.25v-.065c.272-.144.5-.349.687-.617s.279-.595.279-.982c0-.379-.099-.72-.3-1.025a2.05 2.05 0 0 0-.832-.714 2.703 2.703 0 0 0-1.197-.257c-.6 0-1.094.156-1.481.467-.386.311-.65.671-.793 1.078l1.085.452c.086-.249.224-.461.413-.633.189-.172.445-.257.767-.257.33 0 .602.088.816.264a.86.86 0 0 1 .322.703c0 .33-.12.589-.36.778-.24.19-.535.284-.886.284h-.567v1.085h.633c.407 0 .748.109 1.02.327.272.218.407.499.407.843 0 .336-.129.614-.387.832s-.565.327-.924.327c-.351 0-.651-.103-.897-.311-.248-.208-.422-.502-.521-.881l-1.096.452c.178.616.505 1.082.977 1.401.472.319.984.478 1.538.477a2.84 2.84 0 0 0 1.293-.291c.382-.193.684-.458.902-.794.218-.336.327-.72.327-1.149 0-.429-.115-.797-.344-1.105a2.067 2.067 0 0 0-.881-.689zm2.093-1.931l.602.913L15 10.045v5.744h1.187V8.446h-.827l-2.158 1.557zM22.105 0h-3.289v5.184H24V1.895A1.894 1.894 0 0 0 22.105 0zm-3.289 23.5l4.684-4.684h-4.684V23.5zM0 22.105C0 23.152.848 24 1.895 24h3.289v-5.184H0v3.289z'],
    github: ['181717', 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12'],
    notion: ['000000', 'M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.981-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.841-.046.935-.56.935-1.167V6.354c0-.606-.233-.933-.748-.887l-15.177.887c-.56.047-.747.327-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.748 0-.935-.234-1.495-.933l-4.577-7.186v6.952L12.21 19s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.139c-.093-.514.28-.887.747-.933zM1.936 1.035l13.31-.98c1.634-.14 2.055-.047 3.082.7l4.249 2.986c.7.513.934.653.934 1.213v16.378c0 1.026-.373 1.634-1.68 1.726l-15.458.934c-.98.047-1.448-.093-1.962-.747l-3.129-4.06c-.56-.747-.793-1.306-.793-1.96V2.667c0-.839.374-1.54 1.447-1.632z'],
    linear: ['5E6AD2', 'M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z'],
    figma: ['F24E1E', 'M15.852 8.981h-4.588V0h4.588c2.476 0 4.49 2.014 4.49 4.49s-2.014 4.491-4.49 4.491zM12.735 7.51h3.117c1.665 0 3.019-1.355 3.019-3.019s-1.355-3.019-3.019-3.019h-3.117V7.51zm0 1.471H8.148c-2.476 0-4.49-2.014-4.49-4.49S5.672 0 8.148 0h4.588v8.981zm-4.587-7.51c-1.665 0-3.019 1.355-3.019 3.019s1.354 3.02 3.019 3.02h3.117V1.471H8.148zm4.587 15.019H8.148c-2.476 0-4.49-2.014-4.49-4.49s2.014-4.49 4.49-4.49h4.588v8.98zM8.148 8.981c-1.665 0-3.019 1.355-3.019 3.019s1.355 3.019 3.019 3.019h3.117V8.981H8.148zM8.172 24c-2.489 0-4.515-2.014-4.515-4.49s2.014-4.49 4.49-4.49h4.588v4.441c0 2.503-2.047 4.539-4.563 4.539zm-.024-7.51a3.023 3.023 0 0 0-3.019 3.019c0 1.665 1.365 3.019 3.044 3.019 1.705 0 3.093-1.376 3.093-3.068v-2.97H8.148zm7.704 0h-.098c-2.476 0-4.49-2.014-4.49-4.49s2.014-4.49 4.49-4.49h.098c2.476 0 4.49 2.014 4.49 4.49s-2.014 4.49-4.49 4.49zm-.097-7.509c-1.665 0-3.019 1.355-3.019 3.019s1.355 3.019 3.019 3.019h.098c1.665 0 3.019-1.355 3.019-3.019s-1.355-3.019-3.019-3.019h-.098z'],
    jira: ['0052CC', 'M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z'],
    confluence: ['172B4D', 'M.87 18.257c-.248.382-.53.875-.763 1.245a.764.764 0 0 0 .255 1.04l4.965 3.054a.764.764 0 0 0 1.058-.26c.199-.332.454-.763.733-1.221 1.967-3.247 3.945-2.853 7.508-1.146l4.957 2.337a.764.764 0 0 0 1.028-.382l2.364-5.346a.764.764 0 0 0-.382-1 599.851 599.851 0 0 1-4.965-2.361C10.911 10.97 5.224 11.185.87 18.257zM23.131 5.743c.249-.405.531-.875.764-1.25a.764.764 0 0 0-.256-1.034L18.675.404a.764.764 0 0 0-1.058.26c-.195.335-.451.763-.734 1.225-1.966 3.246-3.945 2.85-7.508 1.146L4.437.694a.764.764 0 0 0-1.027.382L1.046 6.422a.764.764 0 0 0 .382 1c1.039.49 3.105 1.467 4.965 2.361 6.698 3.246 12.392 3.029 16.738-4.04z'],
    atlassian: ['0052CC', 'M7.12 11.084a.683.683 0 00-1.16.126L.075 22.974a.703.703 0 00.63 1.018h8.19a.678.678 0 00.63-.39c1.767-3.65.696-9.203-2.406-12.52zM11.434.386a15.515 15.515 0 00-.906 15.317l3.95 7.9a.703.703 0 00.628.388h8.19a.703.703 0 00.63-1.017L12.63.38a.664.664 0 00-1.196.006z'],
    supabase: ['3FCF8E', 'M11.9 1.036c-.015-.986-1.26-1.41-1.874-.637L.764 12.05C-.33 13.427.65 15.455 2.409 15.455h9.579l.113 7.51c.014.985 1.259 1.408 1.873.636l9.262-11.653c1.093-1.375.113-3.403-1.645-3.403h-9.642z'],
    vercel: ['000000', 'm12 1.608 12 20.784H0Z'],
    sentry: ['362D59', 'M13.91 2.505c-.873-1.448-2.972-1.448-3.844 0L6.904 7.92a15.478 15.478 0 0 1 8.53 12.811h-2.221A13.301 13.301 0 0 0 5.784 9.814l-2.926 5.06a7.65 7.65 0 0 1 4.435 5.848H2.194a.365.365 0 0 1-.298-.534l1.413-2.402a5.16 5.16 0 0 0-1.614-.913L.296 19.275a2.182 2.182 0 0 0 .812 2.999 2.24 2.24 0 0 0 1.086.288h6.983a9.322 9.322 0 0 0-3.845-8.318l1.11-1.922a11.47 11.47 0 0 1 4.95 10.24h5.915a17.242 17.242 0 0 0-7.885-15.28l2.244-3.845a.37.37 0 0 1 .504-.13c.255.14 9.75 16.708 9.928 16.9a.365.365 0 0 1-.327.543h-2.287c.029.612.029 1.223 0 1.831h2.297a2.206 2.206 0 0 0 1.922-3.31z'],
    stripe: ['635BFF', 'M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z'],
    asana: ['F06A6A', 'M18.78 12.653c-2.882 0-5.22 2.336-5.22 5.22s2.338 5.22 5.22 5.22 5.22-2.34 5.22-5.22-2.336-5.22-5.22-5.22zm-13.56 0c-2.88 0-5.22 2.337-5.22 5.22s2.338 5.22 5.22 5.22 5.22-2.338 5.22-5.22-2.336-5.22-5.22-5.22zm12-6.525c0 2.883-2.337 5.22-5.22 5.22-2.882 0-5.22-2.337-5.22-5.22 0-2.88 2.338-5.22 5.22-5.22 2.883 0 5.22 2.34 5.22 5.22z'],
  };
  const GLYPH: Record<string, readonly [string, string]> = {
    slack: ['#4A154B', '<path d="M4.5 5.5h15a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H11l-4.5 3.5V17.5h-2a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z"/><path d="M9.6 8.6 8.9 14.4M13.6 8.6l-.7 5.8M7.6 10.1h7.2M7.2 12.9h7.2"/>'],
    playwright: ['#2EAD33', '<rect x="2.5" y="4" width="19" height="16" rx="2.5"/><path d="M2.5 8.5h19M5.5 6.25h.01M8 6.25h.01M10.5 6.25h.01M9.5 12.5l-2.5 2 2.5 2M14.5 12.5l2.5 2-2.5 2"/>'],
    context7: ['#0E7C86', '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5Z"/><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5M8.5 7.5h7M8.5 10.5h5"/>'],
    filesystem: ['#2F7FD8', '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2.5h7A2.5 2.5 0 0 1 21 10v7.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z"/>'],
  };
  const markFor = (...keys: Array<string | undefined>): string => {
    for (const key of keys) {
      const k = String(key || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (!k) continue;
      const brand = BRAND[k];
      if (brand) return `<svg viewBox="0 0 24 24" fill="#fff" aria-hidden="true" data-mark="${k}" style="--ah-brand:#${brand[0]}"><path d="${brand[1]}"/></svg>`;
      const glyph = GLYPH[k];
      if (glyph) return `<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" data-mark="${k}" style="--ah-brand:${glyph[0]}">${glyph[1]}</svg>`;
    }
    return '';
  };
  const tile = (name: string, accent?: string, size = '', id = ''): string => {
    const mark = markFor(id, name);
    if (mark) {
      // The catalog's curated accent wins; near-black brand colours (GitHub, Notion, Vercel) fall back to a
      // neutral tile so the white mark stays visible on dark themes.
      const brand = /--ah-brand:([^"]+)"/.exec(mark)?.[1] || '';
      const color = accent || (/^#(?:0{6}|181717|172b4d)$/i.test(brand) ? '#4b5058' : brand);
      return `<span class="ah-tile has-mark${size}" style="--ah-accent:${esc(color)}" aria-hidden="true">${mark}</span>`;
    }
    const color = accent || `hsl(${hue(name)} 52% 52%)`;
    return `<span class="ah-tile${size}" style="--ah-accent:${esc(color)}" aria-hidden="true">${esc(initials(name))}</span>`;
  };
  const harnessChip = (id: string, extra = ''): string => `<span class="ah-chip" data-h="${esc(id.replace('-local', ''))}">${esc(HARNESS_LABEL[id] || id)}${extra}</span>`;

  window.initAppsHub = function initAppsHub({ vscode, modal }): ClankerAppsHubApi {
    const body = modal.body as HTMLElement;
    body.classList.add('cs', 'ah');
    body.innerHTML = `
      <div class="ah-tools">
        <div class="pill-track ah-tabs" role="tablist" aria-label="Apps & MCP sections">
          ${TABS.map(([id, label]) => `<button class="format-pill" role="tab" type="button" data-tab="${id}" aria-selected="false">${label}<span class="ah-tab-count"></span></button>`).join('')}
        </div>
        <label class="cs-model-search ah-search">${ICON.search}<input type="search" placeholder="Search apps" aria-label="Search apps" autocomplete="off" spellcheck="false"></label>
      </div>
      <div class="ah-status" role="status" aria-live="polite"></div>
      <div class="ah-view"></div>`;
    const view = body.querySelector('.ah-view') as HTMLElement;
    const status = body.querySelector('.ah-status') as HTMLElement;
    const search = body.querySelector('.ah-search input') as HTMLInputElement;
    const tabs = [...body.querySelectorAll<HTMLButtonElement>('[data-tab]')];

    let hub: Hub | null = null;
    let tab = 'discover';
    let category = 'all';
    let detailId = '';
    let store: Hub | null = null;
    let storeQuery: string | null = null;
    let busy = '';
    let seq = 0;
    const pending = new Map<number, (result: Hub) => void>();
    const picked = new Map<string, Set<string>>();
    let statusTimer: ReturnType<typeof setTimeout> | undefined;

    const flash = (text: string, kind = '') => {
      status.textContent = text; status.dataset.kind = kind;
      clearTimeout(statusTimer);
      statusTimer = setTimeout(() => { status.textContent = ''; }, kind === 'error' ? 6000 : 3200);
    };
    const call = (action: string, payload: Hub = {}): Promise<Hub> => new Promise((resolve) => {
      const requestId = ++seq;
      pending.set(requestId, resolve);
      vscode.postMessage({ type: 'appsHub', action, requestId, ...payload });
    });
    const run = async (key: string, action: string, payload: Hub, done?: string) => {
      if (busy) return;
      busy = key; render();
      const result = await call(action, payload);
      busy = '';
      if (result.hub) hub = result.hub;
      if (result.error) flash(result.error, 'error');
      else if (done) flash(done);
      if (action === 'installPlugin' && !result.error) store = null;
      render();
    };

    const availableTargets = () => HARNESSES.filter(([id]) => id !== 'workspace' || hub?.hasWorkspace);
    const targetsFor = (id: string, connected: string[]) => {
      if (!picked.has(id)) picked.set(id, new Set(connected.length ? connected : ['claude', 'codex']));
      return picked.get(id) as Set<string>;
    };
    const targetPicker = (id: string, connected: string[] = []) => {
      const set = targetsFor(id, connected);
      return `<div class="ah-targets" role="group" aria-label="Add to">${availableTargets().map(([h, label]) => {
        const on = set.has(h);
        const already = connected.includes(h);
        return `<button type="button" class="ah-target" data-h="${h}" data-target="${h}" aria-pressed="${on}"${already ? ' data-already="1" title="Already connected"' : ''}><span class="ah-dot"></span>${esc(h === 'workspace' ? `${label}${hub?.workspaceName ? ` · ${hub.workspaceName}` : ''}` : label)}${already ? ICON.check : ''}</button>`;
      }).join('')}</div>`;
    };
    const matches = (text: string) => {
      const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      const hay = text.toLowerCase();
      return words.every((w) => hay.includes(w));
    };
    const empty = (title: string, text: string) => `<div class="ah-empty"><strong>${esc(title)}</strong><span>${esc(text)}</span></div>`;

    function renderDiscover(): string {
      const connectors = (hub?.connectors || []).filter((c) => (category === 'all' || c.category === category) && matches(`${c.name} ${c.description} ${c.badge}`));
      const cats = (hub?.categories || []).map((c) => `<button type="button" class="ah-cat" data-cat="${esc(c.id)}" aria-pressed="${c.id === category}">${esc(c.label)}</button>`).join('');
      const cards = connectors.map((c) => `
        <button type="button" class="ah-card" data-open="${esc(c.id)}">
          ${tile(c.name, c.accent, '', c.id)}
          <span class="ah-card-text"><span class="ah-card-name">${esc(c.name)}${c.connected ? `<span class="ah-on">${ICON.check}Connected</span>` : ''}</span><span class="ah-card-desc">${esc(c.description)}</span></span>
        </button>`).join('');
      return `<div class="ah-cats" role="group" aria-label="Category">${cats}</div>
        <div class="ah-grid">${cards || empty('No apps match', 'Try another word, or add any server under Custom.')}</div>`;
    }

    function renderDetail(): string {
      const c = (hub?.connectors || []).find((x) => x.id === detailId);
      if (!c) { detailId = ''; return renderDiscover(); }
      const connected: string[] = c.connectedProviders || [];
      const set = targetsFor(c.id, connected);
      const fresh = [...set].filter((h) => !connected.includes(h));
      const how = c.transport === 'stdio'
        ? `Runs locally with <code>${esc([c.command, ...(c.args || [])].join(' '))}</code>`
        : `Hosted by ${esc(c.badge === 'Official' ? c.name : c.badge)} at <code>${esc(c.url)}</code>`;
      const auth = c.auth === 'oauth'
        ? (c.transport === 'stdio' ? 'Asks for your account the first time it starts.' : 'You sign in with your account in the browser the first time an agent uses it. No keys to paste.')
        : 'No sign-in needed.';
      const pages = hub?.harnessConnectorPages || {};
      const cloud = c.cloudFirst ? `<div class="ah-note"><strong>Easiest:</strong> ${esc(c.cloudNote)}
          <span class="ah-note-links">${Object.values(pages).map((p: any) => `<button type="button" class="cs-btn is-small is-quiet" data-url="${esc(p.url)}">${ICON.link}<span>${esc(p.label)}</span></button>`).join('')}</span></div>` : '';
      return `<div class="ah-detail">
        <button type="button" class="cs-btn is-small is-quiet ah-back" data-back>${ICON.back}<span>All apps</span></button>
        <div class="ah-hero">${tile(c.name, c.accent, ' is-large', c.id)}<div><h3>${esc(c.name)}</h3><p>${esc(c.description)}</p><span class="ah-badge">${esc(c.badge)}</span></div></div>
        ${cloud}
        <section class="ah-section"><h4>Use it in</h4>${targetPicker(c.id, connected)}</section>
        <section class="ah-section ah-facts"><div>${ICON.key}<span>${auth}</span></div><div>${svg('<rect x="2.5" y="3.5" width="11" height="9" rx="1.5"/><path d="m5 7 2 1.5L5 10M8.5 10.5h2.5"/>')}<span>${how}</span></div></section>
        <div class="ah-actions">
          <button type="button" class="cs-btn is-primary" data-connect="${esc(c.id)}"${!fresh.length || busy ? ' disabled' : ''}>${busy === `connect:${c.id}` ? 'Connecting…' : fresh.length ? `Connect to ${fresh.length === 1 ? HARNESS_LABEL[fresh[0]] : `${fresh.length} apps`}` : connected.length ? 'Connected' : 'Pick an app above'}</button>
          ${c.docsUrl ? `<button type="button" class="cs-btn is-quiet" data-url="${esc(c.docsUrl)}">${ICON.link}<span>Docs</span></button>` : ''}
        </div>
      </div>`;
    }

    function renderInstalled(): string {
      const mcps = (hub?.mcps || []).filter((m) => matches(`${m.displayName} ${m.name} ${m.summary}`));
      const plugins = (hub?.plugins || []).filter((p) => matches(`${p.displayName} ${p.id} ${p.description} ${p.provider}`));
      const mcpRows = mcps.map((m) => `
        <li class="ah-row">
          ${tile(m.displayName, undefined, '', m.name)}
          <div class="ah-row-text"><span class="ah-row-name">${esc(m.displayName)}<span class="ah-kind">${esc(m.transport === 'stdio' ? 'Local' : 'Remote')}</span></span><span class="ah-row-sub">${esc(m.summary)}</span>
            <span class="ah-row-chips">${m.instances.map((i) => harnessChip(i.target, `<button type="button" class="ah-chip-x" data-remove="${esc(m.name)}" data-target="${esc(i.target)}" aria-label="Remove ${esc(m.displayName)} from ${esc(HARNESS_LABEL[i.target] || i.target)}" title="Remove from ${esc(HARNESS_LABEL[i.target] || i.target)}">${ICON.close}</button>`)).join('')}</span></div>
          <div class="ah-row-actions">
            ${m.supportsOAuth && m.instances.some((i) => i.target === 'codex') ? `<button type="button" class="cs-btn is-small is-quiet" data-signin="${esc(m.name)}" data-provider="codex" title="Sign in for Codex">${ICON.key}<span>Sign in</span></button>` : ''}
            <button type="button" class="cs-btn is-small is-quiet ah-icon-btn" data-config="${esc(m.instances[0]?.file || '')}" title="Open config file" aria-label="Open config file for ${esc(m.displayName)}">${ICON.file}</button>
          </div>
        </li>`).join('');
      const pluginRows = plugins.map((p) => `
        <li class="ah-row">
          ${tile(p.displayName)}
          <div class="ah-row-text"><span class="ah-row-name">${esc(p.displayName)}${p.version ? `<span class="ah-kind">${esc(p.version)}</span>` : ''}</span><span class="ah-row-sub">${esc(p.description || p.sourceLabel || p.id)}</span>
            <span class="ah-row-chips">${harnessChip(p.provider)}${p.sourceLabel ? `<span class="ah-chip is-plain">${esc(p.sourceLabel)}</span>` : ''}</span></div>
          <div class="ah-row-actions">${p.toggleable
            ? `<button class="cs-switch" type="button" role="switch" aria-checked="${p.enabled}" aria-label="${esc(p.displayName)} enabled" data-toggle="${esc(p.id)}" data-provider="${esc(p.provider)}"${busy ? ' disabled' : ''}></button>`
            : `<span class="ah-kind" title="Managed by ${esc(HARNESS_LABEL[p.provider] || p.provider)}">Managed</span>`}</div>
        </li>`).join('');
      return `<section class="ah-section"><h4>MCP servers <span>${mcps.length}</span></h4>${mcpRows ? `<ul class="ah-list">${mcpRows}</ul>` : empty('No servers yet', 'Connect one from Discover — it appears here with every app that uses it.')}</section>
        <section class="ah-section"><h4>Plugins <span>${plugins.length}</span></h4>${pluginRows ? `<ul class="ah-list">${pluginRows}</ul>` : empty('No plugins', 'Browse the Plugin store to add one to Claude.')}</section>`;
    }

    function renderStore(): string {
      const q = search.value.trim();
      if (storeQuery !== q) {
        storeQuery = q;
        void call('search', { query: q }).then((result) => { if (storeQuery === q) { store = result.search || { items: [] }; if (tab === 'plugins') render(); } });
      }
      if (!store) return `<div class="ah-empty"><span>Loading Claude's plugin marketplaces…</span></div>`;
      const rows = (store.items || []).map((p) => `
        <li class="ah-row">
          ${tile(p.displayName)}
          <div class="ah-row-text"><span class="ah-row-name">${esc(p.displayName)}${p.isExternalMcp ? '<span class="ah-kind">MCP</span>' : ''}</span><span class="ah-row-sub">${esc(p.description || p.id)}</span>
            <span class="ah-row-chips"><span class="ah-chip is-plain">${esc(p.marketplaceLabel)}</span>${p.author ? `<span class="ah-chip is-plain">${esc(p.author)}</span>` : ''}</span></div>
          <div class="ah-row-actions">${p.installed
            ? `<span class="ah-on">${ICON.check}${p.enabled ? 'Installed' : 'Off'}</span>`
            : `<button type="button" class="cs-btn is-small" data-install="${esc(p.id)}"${busy ? ' disabled' : ''}>${busy === `install:${p.id}` ? 'Installing…' : `${ICON.plus}<span>Install</span>`}</button>`}</div>
        </li>`).join('');
      return `<p class="ah-lede">Plugins from the Claude Code marketplaces on this computer (${store.catalogTotal || 0}). Installing runs <code>claude plugin install</code>.</p>
        ${rows ? `<ul class="ah-list">${rows}</ul>` : empty(store.catalogTotal ? 'Nothing matches' : 'No marketplace yet', store.catalogTotal ? 'Try another word.' : 'Run /plugin in Claude Code once to add the official marketplace.')}`;
    }

    function renderCustom(): string {
      return `<form class="ah-form" autocomplete="off">
        <p class="ah-lede">Any MCP server: paste its URL, or the command from its README.</p>
        <label class="ah-field"><span>Name</span><input name="name" required pattern="[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,63}" placeholder="postgres" spellcheck="false"></label>
        <div class="ah-field"><span>Kind</span><div class="pill-track ah-kinds" role="radiogroup" aria-label="Server kind">
          <button class="format-pill" type="button" role="radio" data-kind="http" aria-checked="true">Remote URL</button>
          <button class="format-pill" type="button" role="radio" data-kind="stdio" aria-checked="false">Local command</button></div></div>
        <label class="ah-field" data-for="http"><span>URL</span><input name="url" type="url" placeholder="https://mcp.example.com/mcp" spellcheck="false"></label>
        <label class="ah-field" data-for="stdio" hidden><span>Command</span><input name="command" placeholder="npx -y @modelcontextprotocol/server-postgres postgres://localhost/db" spellcheck="false"></label>
        <div class="ah-field"><span>Use it in</span>${targetPicker('__custom')}</div>
        <div class="ah-actions"><button type="submit" class="cs-btn is-primary"${busy ? ' disabled' : ''}>${busy === 'custom' ? 'Adding…' : 'Add server'}</button></div>
      </form>`;
    }

    function render() {
      tabs.forEach((b) => {
        b.setAttribute('aria-selected', String(b.dataset.tab === tab));
        const count = b.querySelector('.ah-tab-count') as HTMLElement;
        count.textContent = b.dataset.tab === 'installed' && hub ? ` ${hub.mcps.length + hub.plugins.length}` : '';
      });
      search.closest('label')!.hidden = tab === 'custom' || Boolean(detailId && tab === 'discover');
      search.placeholder = tab === 'plugins' ? 'Search plugins' : tab === 'installed' ? 'Filter connected' : 'Search apps';
      const connectedCount = (hub?.connectors || []).filter((c) => c.connected).length;
      (modal.count as HTMLElement).textContent = hub ? `${connectedCount} of ${hub.connectors.length} apps connected` : '';
      // Keep the custom form's typed values across re-renders (busy state, status flashes).
      const form = view.querySelector<HTMLFormElement>('.ah-form');
      const saved = form ? Object.fromEntries(new FormData(form)) : null;
      const savedKind = form?.querySelector('[data-kind][aria-checked="true"]')?.getAttribute('data-kind');
      if (!hub) { view.innerHTML = `<div class="ah-empty"><span>Reading your apps…</span></div>`; return; }
      view.innerHTML = tab === 'discover' ? (detailId ? renderDetail() : renderDiscover())
        : tab === 'installed' ? renderInstalled()
        : tab === 'plugins' ? renderStore()
        : renderCustom();
      const next = view.querySelector<HTMLFormElement>('.ah-form');
      if (next && saved) {
        for (const [k, v] of Object.entries(saved)) { const input = next.elements.namedItem(k) as HTMLInputElement | null; if (input) input.value = String(v); }
        if (savedKind) setKind(next, savedKind);
      }
    }
    function setKind(form: HTMLElement, kind: string) {
      form.querySelectorAll('[data-kind]').forEach((b) => b.setAttribute('aria-checked', String(b.getAttribute('data-kind') === kind)));
      form.querySelectorAll<HTMLElement>('[data-for]').forEach((el) => { el.hidden = el.dataset.for !== kind; });
    }

    body.addEventListener('click', (event) => {
      const el = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
      if (!el || el.disabled) return;
      const d = el.dataset;
      if (d.tab) { tab = d.tab; detailId = ''; search.value = ''; storeQuery = null; render(); return; }
      if (d.cat) { category = d.cat; render(); return; }
      if (d.open) { detailId = d.open; render(); (view.querySelector('.ah-back') as HTMLElement)?.focus(); view.scrollTop = 0; return; }
      if (d.back !== undefined) { const id = detailId; detailId = ''; render(); view.querySelector<HTMLElement>(`[data-open="${CSS.escape(id)}"]`)?.focus(); return; }
      if (d.kind) { setKind(el.closest('.ah-form') as HTMLElement, d.kind); return; }
      if (d.target && el.classList.contains('ah-target')) {
        const id = tab === 'custom' ? '__custom' : detailId;
        const set = targetsFor(id, []);
        if (el.dataset.already) return;
        if (set.has(d.target)) set.delete(d.target); else set.add(d.target);
        if (tab === 'custom') el.setAttribute('aria-pressed', String(set.has(d.target)));
        else render();
        return;
      }
      if (d.connect) {
        const c = hub?.connectors.find((x) => x.id === d.connect);
        const targets = [...targetsFor(d.connect, c?.connectedProviders || [])].filter((h) => !(c?.connectedProviders || []).includes(h));
        void run(`connect:${d.connect}`, 'connect', { id: d.connect, targets }, `${c?.name || 'App'} is ready in ${targets.map((h) => HARNESS_LABEL[h]).join(', ')}. New chats pick it up.`);
        return;
      }
      if (d.remove) { void run(`remove:${d.remove}`, 'remove', { name: d.remove, target: d.target }, `Removed from ${HARNESS_LABEL[d.target as string] || d.target}.`); return; }
      if (d.toggle) { void run(`toggle:${d.toggle}`, 'togglePlugin', { id: d.toggle, provider: d.provider, enabled: el.getAttribute('aria-checked') !== 'true' }); return; }
      if (d.install) { void run(`install:${d.install}`, 'installPlugin', { id: d.install }, 'Installed. New Claude chats load it.'); return; }
      if (d.signin) { void call('signIn', { name: d.signin, provider: d.provider }).then((r) => r.error && flash(r.error, 'error')); return; }
      if (d.config) { void call('openConfig', { file: d.config }).then((r) => r.error && flash(r.error, 'error')); return; }
      if (d.url) { void call('openUrl', { url: d.url }).then((r) => r.error && flash(r.error, 'error')); return; }
    });
    body.addEventListener('submit', (event) => {
      event.preventDefault();
      const form = event.target as HTMLFormElement;
      const data = Object.fromEntries(new FormData(form)) as Record<string, string>;
      const transport = form.querySelector('[data-kind][aria-checked="true"]')?.getAttribute('data-kind') || 'http';
      void run('custom', 'addCustom', { ...data, transport, targets: [...targetsFor('__custom', [])] }, `Added ${data.name}.`).then(() => {
        if (status.dataset.kind !== 'error') { form.reset(); tab = 'installed'; render(); }
      });
    });
    search.addEventListener('input', () => { if (tab !== 'plugins') render(); else { clearTimeout(searchTimer); searchTimer = setTimeout(render, 180); } });
    let searchTimer: ReturnType<typeof setTimeout> | undefined;

    return {
      show(nextTab?: string) {
        if (nextTab && TABS.some(([id]) => id === nextTab)) { tab = nextTab; detailId = ''; }
        render();
        void call('load').then((result) => { if (result.hub) hub = result.hub; if (result.error) flash(result.error, 'error'); render(); });
        (tab === 'custom' ? view.querySelector<HTMLElement>('input[name="name"]') : search)?.focus({ preventScroll: true });
      },
      handle(message) {
        if (message?.type !== 'appsHubResult') return false;
        const resolve = pending.get(message.requestId);
        if (resolve) { pending.delete(message.requestId); resolve(message); }
        return true;
      },
    };
  };
})();
