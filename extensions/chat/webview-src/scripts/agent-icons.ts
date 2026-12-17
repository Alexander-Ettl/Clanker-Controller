// Provider marks, shared by the chat window (main.js) and the sidebar launcher
// (launcher.js). Generated from sources/claude-code.svg, sources/codex-icon.svg (white tile reduced to the cloud outline)
// and the Google Antigravity mark. Inline rather than <img>: both webviews
// run with `default-src 'none'` and no img-src.
(function () {
  'use strict';
  const LOGOS: Record<string, string> = {
  "claude": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" class=\"agent-logo\" aria-hidden=\"true\" focusable=\"false\"> <path clip-rule=\"evenodd\" d=\"M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z\" fill=\"#D97757\" fill-rule=\"evenodd\" /> </svg>",
  "codex": "<svg viewBox=\"0 0 512 512\" xmlns=\"http://www.w3.org/2000/svg\" fill-rule=\"evenodd\" clip-rule=\"evenodd\" stroke-linejoin=\"round\" stroke-miterlimit=\"2\" class=\"agent-logo\" aria-hidden=\"true\" focusable=\"false\"><g transform=\"scale(32)\"><clipPath id=\"prefix__a\"><path d=\"M0 0h16v16H0z\"/></clipPath><g clip-path=\"url(#prefix__a)\"><path d=\"M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.104.104 0 00.043 0 4.556 4.556 0 013.046.275l.047.022.116.057a4.585 4.585 0 012.188 2.399c.209.51.313 1.041.315 1.595.015.412-.03.824-.134 1.223a.124.124 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.12.12 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.109.109 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.438 4.438 0 01-1.945-.466 4.553 4.553 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.797 5.797 0 01-.37-.961 4.575 4.575 0 01-.014-2.298.133.133 0 00.006-.056.083.083 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.898 3.898 0 01-.251-1.192 5.193 5.193 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33a6.29 6.29 0 01.646-.227.1.1 0 00.065-.066 4.512 4.512 0 01.829-1.615 4.54 4.54 0 011.837-1.388z\" fill=\"#fff\" transform=\"scale(.66667)\"/><path d=\"M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.104.104 0 00.043 0 4.556 4.556 0 013.046.275l.047.022.116.057a4.585 4.585 0 012.188 2.399c.209.51.313 1.041.315 1.595.015.412-.03.824-.134 1.223a.124.124 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.12.12 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.109.109 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.438 4.438 0 01-1.945-.466 4.553 4.553 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.797 5.797 0 01-.37-.961 4.575 4.575 0 01-.014-2.298.133.133 0 00.006-.056.083.083 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.898 3.898 0 01-.251-1.192 5.193 5.193 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33a6.29 6.29 0 01.646-.227.1.1 0 00.065-.066 4.512 4.512 0 01.829-1.615 4.54 4.54 0 011.837-1.388zm3.482 10.565a.64.64 0 00-.601.636.64.64 0 00.601.636h3.636l.036.001a.64.64 0 00.637-.637.64.64 0 00-.637-.637l-.036.001h-3.636zM8.462 9.23a.64.64 0 00-.543-.304.64.64 0 00-.563.935l1.272 2.224-1.266 2.136a.638.638 0 001.095.649l1.454-2.455a.637.637 0 00.005-.64L8.462 9.23z\" fill=\"url(#prefix___Linear2)\" fill-rule=\"nonzero\" transform=\"scale(.66667)\"/></g></g><defs><linearGradient id=\"prefix___Linear2\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"0\" gradientUnits=\"userSpaceOnUse\" gradientTransform=\"matrix(0 18 -18 0 12 3)\"><stop offset=\"0\" stop-color=\"#b1a7ff\"/><stop offset=\".5\" stop-color=\"#7a9dff\"/><stop offset=\"1\" stop-color=\"#3941ff\"/></linearGradient></defs></svg>",
  "gemini": "<svg fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"-0.5 -0.25 25 25\" class=\"agent-logo\" aria-hidden=\"true\" focusable=\"false\"><defs><clipPath id=\"ag_c\"><path d=\"M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z\"/></clipPath><radialGradient id=\"ag_g\" cx=\"50%\" cy=\"50%\" r=\"50%\"><stop offset=\"0%\" stop-color=\"#00B95C\" stop-opacity=\".86\"/><stop offset=\"48%\" stop-color=\"#2AC769\" stop-opacity=\".58\"/><stop offset=\"100%\" stop-color=\"#00B95C\" stop-opacity=\"0\"/></radialGradient><radialGradient id=\"ag_y\" cx=\"50%\" cy=\"50%\" r=\"50%\"><stop offset=\"0%\" stop-color=\"#FBBC04\" stop-opacity=\".95\"/><stop offset=\"45%\" stop-color=\"#F7C927\" stop-opacity=\".68\"/><stop offset=\"100%\" stop-color=\"#FBBC04\" stop-opacity=\"0\"/></radialGradient><radialGradient id=\"ag_r\" cx=\"50%\" cy=\"50%\" r=\"50%\"><stop offset=\"0%\" stop-color=\"#FC413D\" stop-opacity=\".9\"/><stop offset=\"46%\" stop-color=\"#F55B54\" stop-opacity=\".56\"/><stop offset=\"100%\" stop-color=\"#FC413D\" stop-opacity=\"0\"/></radialGradient><radialGradient id=\"ag_b\" cx=\"50%\" cy=\"50%\" r=\"50%\"><stop offset=\"0%\" stop-color=\"#3186FF\" stop-opacity=\".95\"/><stop offset=\"58%\" stop-color=\"#3186FF\" stop-opacity=\".75\"/><stop offset=\"100%\" stop-color=\"#3186FF\" stop-opacity=\"0\"/></radialGradient></defs><g clip-path=\"url(#ag_c)\"><rect x=\"-1\" y=\"-1\" width=\"27\" height=\"27\" fill=\"#3186FF\"/><ellipse cx=\"4.5\" cy=\"9.2\" rx=\"11\" ry=\"10.5\" fill=\"url(#ag_g)\"/><ellipse cx=\"10.8\" cy=\"1.8\" rx=\"9.2\" ry=\"7.8\" fill=\"url(#ag_y)\"/><ellipse cx=\"17.8\" cy=\"4.2\" rx=\"9.8\" ry=\"9.2\" fill=\"url(#ag_r)\"/><ellipse cx=\"12.2\" cy=\"18.2\" rx=\"16.5\" ry=\"11.5\" fill=\"url(#ag_b)\"/></g></svg>",
  "grok": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" fill=\"currentColor\" fill-rule=\"evenodd\" class=\"agent-logo\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815\"/></svg>",
  "dots": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" class=\"agent-logo dots-mark\" aria-hidden=\"true\" focusable=\"false\"><defs><radialGradient id=\"dots_cloud\" gradientUnits=\"userSpaceOnUse\" cx=\"10\" cy=\"7.5\" r=\"15\"><stop offset=\"0\" stop-color=\"#ffffff\"/><stop offset=\".55\" stop-color=\"#f4f2fb\"/><stop offset=\"1\" stop-color=\"#d9d4ea\"/></radialGradient></defs><g fill=\"none\" stroke=\"#2a2550\" stroke-opacity=\".16\" stroke-width=\"1.1\"><circle cx=\"12\" cy=\"7.7\" r=\"5\"/><circle cx=\"7.3\" cy=\"9.6\" r=\"4.2\"/><circle cx=\"16.7\" cy=\"9.6\" r=\"4.2\"/><circle cx=\"5.4\" cy=\"14\" r=\"3.9\"/><circle cx=\"18.6\" cy=\"14\" r=\"3.9\"/><circle cx=\"8.7\" cy=\"17.4\" r=\"4\"/><circle cx=\"15.3\" cy=\"17.4\" r=\"4\"/><circle cx=\"12\" cy=\"13.4\" r=\"6.6\"/></g><g fill=\"url(#dots_cloud)\"><circle cx=\"12\" cy=\"7.7\" r=\"5\"/><circle cx=\"7.3\" cy=\"9.6\" r=\"4.2\"/><circle cx=\"16.7\" cy=\"9.6\" r=\"4.2\"/><circle cx=\"5.4\" cy=\"14\" r=\"3.9\"/><circle cx=\"18.6\" cy=\"14\" r=\"3.9\"/><circle cx=\"8.7\" cy=\"17.4\" r=\"4\"/><circle cx=\"15.3\" cy=\"17.4\" r=\"4\"/><circle cx=\"12\" cy=\"13.4\" r=\"6.6\"/></g><ellipse cx=\"9.75\" cy=\"13\" rx=\"1.1\" ry=\"1.65\" fill=\"#1c1a2e\"/><ellipse cx=\"14.25\" cy=\"13\" rx=\"1.1\" ry=\"1.65\" fill=\"#1c1a2e\"/><circle cx=\"10.05\" cy=\"12.35\" r=\".38\" fill=\"#fff\" fill-opacity=\".85\"/><circle cx=\"14.55\" cy=\"12.35\" r=\".38\" fill=\"#fff\" fill-opacity=\".85\"/></svg>"
};
  // Every read hands out a copy with its own ids: the logos use masks and clip
  // paths by id, and a mark repeated on the page (a closed menu, a history card)
  // would otherwise resolve to a hidden copy and render blank.
  let copy = 0;
  const unique = (svg: string): string => {
    const n = ++copy;
    return svg.replace(/\bid="([^"]+)"/g, `id="$1-${n}"`).replace(/url\(#([^)]+)\)/g, `url(#$1-${n})`).replace(/href="#([^"]+)"/g, `href="#$1-${n}"`);
  };
  // The Auto picker's triangle; the model picker and Settings > Auto-Routing both draw it.
  window.AUTO_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="2.8 2.8 18.4 18.4" class="agent-logo" aria-hidden="true" focusable="false"><defs><clipPath id="auto-prism-clip"><path d="M10.83 5.34 Q12.00 3.30 13.17 5.34 L20.18 17.46 Q21.35 19.50 19.00 19.50 L5.00 19.50 Q2.65 19.50 3.82 17.46 Z"/></clipPath><linearGradient id="auto-prism-left" x1="20%" y1="5%" x2="65%" y2="95%"><stop offset="0%" stop-color="#FFA552"/><stop offset="55%" stop-color="#F25A29"/><stop offset="100%" stop-color="#DE3768"/></linearGradient><linearGradient id="auto-prism-right" x1="25%" y1="5%" x2="88%" y2="92%"><stop offset="0%" stop-color="#B492FF"/><stop offset="52%" stop-color="#7652FA"/><stop offset="100%" stop-color="#453CE0"/></linearGradient><linearGradient id="auto-prism-bot" x1="8%" y1="50%" x2="94%" y2="50%"><stop offset="0%" stop-color="#1FD0E8"/><stop offset="52%" stop-color="#0EA5E9"/><stop offset="100%" stop-color="#2563EB"/></linearGradient><radialGradient id="auto-prism-gleam" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.88"/><stop offset="48%" stop-color="#FFFFFF" stop-opacity="0.18"/><stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/></radialGradient></defs><g transform="rotate(90 12 12)"><g clip-path="url(#auto-prism-clip)"><path d="M12 2.2L12 14.3L1.5 20.5L1.5 2.2Z" fill="url(#auto-prism-left)"/><path d="M12 2.2L22.5 2.2L22.5 20.5L12 14.3Z" fill="url(#auto-prism-right)"/><path d="M1.5 20.5L12 14.3L22.5 20.5L22.5 22L1.5 22Z" fill="url(#auto-prism-bot)"/><path d="M12 3.3V14.3M12 14.3L2.65 19.5M12 14.3L21.35 19.5" stroke="#FFFFFF" stroke-opacity="0.46" stroke-width="0.68" fill="none"/><circle cx="12" cy="14.3" r="3.2" fill="url(#auto-prism-gleam)"/></g></g></svg>';
  window.autoIcon = () => unique(window.AUTO_ICON_SVG);
  window.AGENT_ICONS = {};
  for (const [agent, svg] of Object.entries(LOGOS)) Object.defineProperty(window.AGENT_ICONS, agent, { enumerable: true, get: () => unique(svg) });
  // The providers come from the extension (lib/providers, injected as window.PROVIDERS): ids, names, and for one with no
  // logo above its own SVG or, failing that, its initial in a ring. Everything else reads PROVIDER_IDS and AGENT_NAMES.
  const list: ClankerProviderDescriptor[] = window.PROVIDERS || [{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }, { id: 'gemini', name: 'Antigravity' }];
  const escapeXml = (text: unknown): string => String(text).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  const monogram = (provider: ClankerProviderDescriptor): string => `<svg viewBox="0 0 24 24" class="agent-logo" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.8"/><text x="12" y="16.2" text-anchor="middle" font-size="11" font-weight="700" fill="currentColor" font-family="sans-serif">${escapeXml(provider.name.charAt(0).toUpperCase())}</text></svg>`;
  function applyProviders(providersList?: ClankerProviderDescriptor[], accentCssText?: string): void {
    const next = Array.isArray(providersList) && providersList.length
      ? providersList
      : [{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }, { id: 'gemini', name: 'Antigravity' }];
    window.PROVIDERS = next;
    const nextIds = next.map((provider) => provider.id);
    if (Array.isArray(window.PROVIDER_IDS)) {
      window.PROVIDER_IDS.splice(0, window.PROVIDER_IDS.length, ...nextIds);
    } else {
      window.PROVIDER_IDS = nextIds;
    }
    if (!window.AGENT_NAMES || typeof window.AGENT_NAMES !== 'object') {
      window.AGENT_NAMES = {};
    }
    for (const key of Object.keys(window.AGENT_NAMES)) {
      if (!nextIds.includes(key)) delete window.AGENT_NAMES[key];
    }
    for (const provider of next) {
      window.AGENT_NAMES[provider.id] = provider.name;
    }
    for (const provider of next) {
      if (provider.id in LOGOS) continue;
      const svg = provider.icon || monogram(provider);
      Object.defineProperty(window.AGENT_ICONS, provider.id, { enumerable: true, configurable: true, get: () => unique(svg) });
    }
    if (typeof accentCssText === 'string' && accentCssText && typeof document !== 'undefined') {
      let styleEl = document.getElementById('clanker-dynamic-provider-accent');
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'clanker-dynamic-provider-accent';
        document.head?.appendChild(styleEl);
      }
      styleEl.textContent = accentCssText;
    }
  }
  window.syncProviders = applyProviders;
  applyProviders(list);
})();
