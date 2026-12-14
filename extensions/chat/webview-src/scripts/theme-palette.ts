/* Adapt IDE colours to Clanker's existing glass tokens. Artwork and provider colours stay independent. */
(() => {
  'use strict';
  const KEYS = ['editor.background', 'editor.foreground', 'sideBar.background', 'foreground',
    'editorWidget.background', 'widget.border', 'panel.border', 'contrastBorder', 'focusBorder',
    'descriptionForeground', 'disabledForeground', 'button.background', 'button.foreground',
    'button.hoverBackground', 'textLink.foreground', 'textLink.activeForeground',
    'textCodeBlock.background', 'errorForeground', 'editorError.foreground', 'editorWarning.foreground',
    'testing.iconPassed', 'editorInfo.foreground'];

  type RgbaColor = number[];

  function parse(value: string | null | undefined): RgbaColor | null {
    const hex = /^#([a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.exec(value?.trim() || '');
    if (hex) {
      let s = hex[1];
      if (s.length < 5) s = [...s].map(c => c + c).join('');
      return [0, 2, 4].map(i => parseInt(s.slice(i, i + 2), 16)).concat(s.length === 8 ? parseInt(s.slice(6), 16) / 255 : 1);
    }
    const rgb = /^rgba?\(\s*([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/.exec(value?.trim() || '');
    return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])] : null;
  }
  const mix = (a: RgbaColor, b: RgbaColor, weight: number): RgbaColor => a.slice(0, 3).map((v, i) => Math.round(v * (1 - weight) + b[i] * weight));
  const solid = (colour: RgbaColor, background: RgbaColor): RgbaColor => mix(background, colour, colour[3] ?? 1);
  const rgb = (c: RgbaColor): string => `rgb(${c.slice(0, 3).join(', ')})`;
  const rgba = (c: RgbaColor, a: number): string => `rgba(${c.slice(0, 3).join(', ')}, ${a})`;
  const hex = (c: RgbaColor): string => `#${c.slice(0, 3).map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
  const luminance = (c: RgbaColor): number => c.slice(0, 3).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const contrast = (a: RgbaColor, b: RgbaColor): number => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
  function readable(colour: RgbaColor, background: RgbaColor, min = 4.5, steps = 20): RgbaColor {
    if (contrast(colour, background) >= min) return colour;
    const target = contrast([255, 255, 255], background) > contrast([0, 0, 0], background) ? [255, 255, 255] : [0, 0, 0];
    for (let n = 1; n <= steps; n++) {
      const candidate = mix(colour, target, n / steps);
      if (contrast(candidate, background) >= min) return candidate;
    }
    return target;
  }

  // Keep native IDE syntax tokens intact when they already read clearly on --code-bg,
  // lifting only tokens that dip below readable contrast against the chat's code surface.
  function tuneSyntaxTheme<T extends ClankerSyntaxTheme | null | undefined>(theme: T, codeBgCss?: string): T {
    if (!theme || typeof theme !== 'object') return theme;
    const rawBg = parse(codeBgCss) || parse(theme.bg) || (theme.type === 'light' ? [244, 245, 248, 1] : [17, 19, 24, 1]);
    const bg = solid(rawBg, luminance(rawBg) > .5 ? [255, 255, 255] : [0, 0, 0]);
    const fallbackFg = luminance(bg) > .45 ? [29, 29, 31] : [238, 235, 227];
    const parsedFg = parse(theme.fg);
    const fg = hex(readable(parsedFg ? solid(parsedFg, bg) : fallbackFg, bg, 4.6, 40));
    const tokenColors = Array.isArray(theme.tokenColors) ? theme.tokenColors.map(rule => {
      const raw = rule?.settings?.foreground;
      if (!raw) return rule;
      const parsed = parse(raw);
      if (!parsed) return rule;
      const scopes = Array.isArray(rule.scope) ? rule.scope : typeof rule.scope === 'string' ? rule.scope.split(',') : [];
      const isComment = scopes.length > 0 && scopes.every(s => /(?:^|\.)comment(?:\.|$)/i.test(s.trim()));
      const min = isComment ? 4.0 : 4.6;
      const flat = solid(parsed, bg);
      if (contrast(flat, bg) >= min) return rule;
      return { ...rule, settings: { ...rule.settings, foreground: hex(readable(flat, bg, min, 40)) } };
    }) : [];
    return { ...theme, fg, tokenColors } as T;
  }

  function fallbackSyntaxTheme(light = false): ClankerSyntaxTheme {
    const p = light
      ? { bg: '#f4f5f8', fg: '#121212', comment: '#55524b', keyword: '#b83c0f', string: '#1d6e43', number: '#7d5600', func: '#4a3ec4', type: '#0f659e', prop: '#944428', regex: '#086972', red: '#b52e12' }
      : { bg: '#111318', fg: '#eeebe3', comment: '#9d998e', keyword: '#ff703d', string: '#4cc38a', number: '#e0b040', func: '#958af3', type: '#4fb0eb', prop: '#e09579', regex: '#4fd1db', red: '#ff6b4a' };
    const r = (scope: string[], foreground: string, fontStyle?: string): ClankerSyntaxThemeRule => ({ scope, settings: { foreground, ...(fontStyle ? { fontStyle } : {}) } });
    return {
      type: light ? 'light' : 'dark', bg: p.bg, fg: p.fg,
      tokenColors: [
        r(['comment', 'punctuation.definition.comment'], p.comment, 'italic'),
        r(['keyword', 'storage', 'storage.type', 'keyword.control', 'keyword.operator.new', 'keyword.operator.expression', 'variable.language.this'], p.keyword),
        r(['string', 'punctuation.definition.string', 'string.template', 'markup.inline.raw'], p.string),
        r(['constant.numeric', 'constant.language', 'constant.character', 'support.constant'], p.number),
        r(['entity.name.function', 'support.function', 'meta.function-call entity.name.function', 'meta.method-call'], p.func),
        r(['entity.name.type', 'entity.name.class', 'support.type', 'support.class', 'entity.other.inherited-class', 'entity.name.namespace', 'support.type.property-name'], p.type),
        r(['variable.other.property', 'variable.other.object.property', 'support.variable.property', 'meta.object-literal.key', 'entity.other.attribute-name'], p.prop),
        r(['entity.name.tag', 'punctuation.definition.tag'], p.keyword),
        r(['string.regexp', 'constant.character.escape'], p.regex),
        r(['variable.parameter'], p.fg, 'italic'),
        r(['markup.heading', 'entity.name.section'], p.keyword, 'bold'),
        r(['markup.inserted'], p.string), r(['markup.deleted', 'invalid', 'invalid.illegal'], p.red), r(['markup.changed'], p.number),
      ],
    };
  }

  function palette(values: Record<string, string>, highContrast = false, lightMode: boolean | null = null): Record<string, string> {
    const raw = (key: string): RgbaColor | null => parse(values[key]);
    const base = raw('editor.background') || raw('sideBar.background');
    if (!base) return {}; // Bare browser fixtures and hosts without theme variables retain the built-in palettes.
    const bg = solid(base, luminance(base) > .5 ? [255, 255, 255] : [0, 0, 0]);
    const light = lightMode ?? luminance(bg) > .45;
    const colour = (key: string, fallback: RgbaColor): RgbaColor => raw(key) ? solid(raw(key)!, bg) : fallback;
    const fg = readable(colour('editor.foreground', colour('foreground', luminance(bg) > .5 ? [29, 29, 31] : [245, 245, 247])), bg);
    let panel = colour('editorWidget.background', colour('sideBar.background', mix(bg, fg, .06)));
    if (contrast(fg, panel) < 4.5) panel = bg;
    // Light glass catches light: raising it must not mix in dark label ink.
    if (light && !highContrast) panel = mix(panel, [255, 255, 255], .28);
    const text = c => contrast(c, panel) >= 4.5 && contrast(c, bg) >= 4.5 ? c : fg;
    const raised = mix(panel, light && !highContrast ? [255, 255, 255] : fg, highContrast ? .03 : light ? .38 : .07);
    let border = colour('contrastBorder', colour('widget.border', colour('panel.border', mix(panel, fg, highContrast ? .7 : light ? .12 : .2))));
    if (light && !highContrast && !raw('contrastBorder') && (raw('widget.border') || raw('panel.border'))) border = mix(panel, border, .35);
    if (highContrast && contrast(border, panel) < 3) border = fg;
    const accent = text(readable(colour('textLink.foreground', colour('focusBorder', [10, 132, 255])), bg));
    const button = colour('button.background', accent);
    const onButton = readable(colour('button.foreground', fg), button);
    const hover = colour('button.hoverBackground', mix(button, fg, .1));
    const code = colour('textCodeBlock.background', bg);
    const error = text(readable(colour('editorError.foreground', colour('errorForeground', [255, 59, 48])), bg));
    const warning = text(readable(colour('editorWarning.foreground', [255, 159, 10]), bg));
    const success = text(readable(colour('testing.iconPassed', [48, 209, 88]), bg));
    const info = text(readable(colour('editorInfo.foreground', accent), bg));
    const result: Record<string, string> = {
      '--shadow-k': highContrast ? '0' : light ? '0.18' : '1', '--well-k': highContrast ? '0' : light ? '0.12' : '1',
      '--chat-bg': rgb(bg), '--ink': fg.join(' '), '--panel': panel.join(' '),
      '--panel-raised': raised.join(' '), '--panel-deep': bg.join(' '),
      '--charcoal': rgb(panel), '--charcoal-rim': rgb(border), '--eo-border': rgb(border),
      '--eo-surface': highContrast ? rgb(panel) : rgba(panel, .9), '--eo-surface-solid': rgb(panel),
      '--eo-surface-raised': highContrast ? rgb(raised) : rgba(raised, .96),
      '--text-primary': rgb(fg), '--text-soft': rgb(fg), '--text-bright': rgb(fg),
      '--text-secondary': rgb(text(colour('descriptionForeground', mix(fg, bg, .3)))),
      '--text-tertiary': rgb(text(colour('disabledForeground', mix(fg, bg, .25)))),
      '--accent': rgb(accent), '--accent-hover': rgb(text(colour('textLink.activeForeground', accent))),
      '--strong': rgb(button), '--strong-hover': rgb(contrast(onButton, hover) >= 4.5 ? hover : button),
      '--on-strong': rgb(onButton), '--theme-button': rgb(button), '--theme-on-button': rgb(onButton),
      '--theme-on-accent': rgb(readable(fg, accent)),
      '--code-bg': rgb(contrast(fg, code) >= 4.5 ? code : bg), '--text-code': rgb(fg),
      '--rail-rest': rgb(mix(panel, fg, .15)), '--warning': rgb(warning), '--destructive': rgb(error),
    };
    for (const key of ['red-soft', 'red', 'red-strong', 'red-pale']) result[`--fg-${key}`] = rgb(error);
    for (const key of ['amber', 'orange', 'yellow']) result[`--fg-${key}`] = rgb(warning);
    for (const key of ['mint', 'mint-alt', 'mint-pale', 'green', 'sys-green', 'lime', 'lime-pale']) result[`--fg-${key}`] = rgb(success);
    result['--fg-cyan'] = rgb(info);
    return result;
  }
  const api: ClankerThemePaletteApi = { parse, palette, contrast, tuneSyntaxTheme, fallbackSyntaxTheme };
  if (typeof module !== 'undefined') module.exports = api;
  if (typeof window !== 'undefined') window.themePalette = api;
  if (typeof document === 'undefined') return;

  let signature = '', owned: string[] = [], applied: Record<string, string> = {}, queued = false;
  function refresh() {
    queued = false;
    const body = document.body, style = getComputedStyle(body);
    const values = Object.fromEntries(KEYS.map(key => [key, style.getPropertyValue(`--vscode-${key.replaceAll('.', '-')}`).trim()]));
    const highContrast = body.classList.contains('vscode-high-contrast') || body.classList.contains('vscode-high-contrast-light');
    const next = JSON.stringify([values, highContrast, body.classList.contains('vscode-light')]);
    if (next === signature && owned.every(key => body.style.getPropertyValue(key) === applied[key])) return;
    signature = next;
    owned.forEach(key => body.style.removeProperty(key));
    const colours = palette(values, highContrast, body.classList.contains('vscode-light') || body.classList.contains('vscode-high-contrast-light'));
    applied = colours;
    owned = Object.keys(colours);
    for (const [key, value] of Object.entries(colours)) body.style.setProperty(key, value);
    window.dispatchEvent(new Event('clanker-theme-changed'));
  }
  const schedule = () => { if (!queued) { queued = true; queueMicrotask(refresh); } };
  const observer = new MutationObserver(schedule);
  const options = { attributes: true, attributeFilter: ['style', 'class', 'data-vscode-theme-id'] };
  observer.observe(document.documentElement, options);
  observer.observe(document.body, options);
  observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  refresh();
})();
