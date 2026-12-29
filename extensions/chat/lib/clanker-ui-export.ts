'use strict';

// Shared export engine for Clanker UI blocks (`clanker-ui` JSON specs) and
// Freeform Generative UI widgets (`clanker-widget` HTML/CSS/JS).
// Used by BOTH the extension host (right-click context menu save actions)
// and `clanker-ctl ui export` (so any AI agent can package a visual into a
// zero-network standalone HTML file, JSON spec, or fenced Markdown code block).

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { extensionRoot } = require('./paths.ts');
const { resolveMediaScriptPath } = require('./webview-assets.ts');

type UiExportKind = 'ui' | 'widget';
type UiExportFormat = 'html' | 'json' | 'markdown';
type UiExportTheme = 'dark' | 'light';

interface FencedUiBlock {
  kind: UiExportKind;
  lang: string;
  title: string;
  raw: string;
  fenced: string;
}

interface NormalizedUiExport {
  kind: UiExportKind;
  blockType: string;
  title: string;
  defaultFileBase: string;
  spec: Record<string, any>;
  rawSource: string;
  jsonSource: string;
  fencedMarkdown: string;
  widgetParts?: {
    html: string;
    css: string;
    js: string;
    note: string;
  };
}

interface UiExportAssets {
  extRoot: string;
  cssPath: string;
  runtimeJsPath: string;
  runtimeSourceTsPath: string;
  runtimePackaged: boolean;
  hasCss: boolean;
  hasRuntimeJs: boolean;
}

const MAX_EXPORT_INPUT_BYTES = 512 * 1024;
const WIDGET_MAX_BYTES = 64 * 1024;

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeInlineStyle(css: string): string {
  return String(css || '').replace(/<\/(style)/gi, '<\\/$1');
}

function escapeInlineScript(js: string): string {
  return String(js || '').replace(/<\/(script)/gi, '<\\/$1');
}

function escapeJsonForScriptTag(jsonText: string): string {
  return String(jsonText || '')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function parseWidgetFenceTitle(info: string): string {
  const rest = String(info || '').trim().replace(/^clanker-widget\b/i, '').trim();
  if (!rest) return '';
  const quoted = /title\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(rest);
  if (quoted) return (quoted[1] || quoted[2] || '').trim().slice(0, 96);
  return rest.replace(/^title\s*=\s*/i, '').trim().slice(0, 96);
}

function slugifyFileBase(title: string, fallback = 'clanker-visual'): string {
  const cleaned = String(title || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
    .replace(/[^\p{L}\p{N} _.-]+/gu, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

function splitWidgetCode(rawCode: string): { html: string; css: string; js: string } {
  let css = '';
  let js = '';
  let src = String(rawCode || '');
  src = src.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, body) => {
    css += (css ? '\n' : '') + String(body || '').trim();
    return '';
  });
  src = src.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (_m, body) => {
    js += (js ? '\n' : '') + String(body || '').trim();
    return '';
  });
  return { html: src.trim(), css: css.trim(), js: js.trim() };
}

function combineWidgetCode(parts: { html: string; css: string; js: string }): string {
  const chunks: string[] = [];
  if (parts.css.trim()) chunks.push(`<style>\n${parts.css.trim()}\n</style>`);
  if (parts.html.trim()) chunks.push(parts.html.trim());
  if (parts.js.trim()) chunks.push(`<script>\n${parts.js.trim()}\n</script>`);
  return chunks.join('\n\n');
}

function buildFence(lang: string, body: string, title = ''): string {
  const content = String(body || '').replace(/\r\n/g, '\n').trimEnd();
  // Choose a fence longer than any backtick run inside the content.
  let maxTicks = 2;
  for (const m of content.matchAll(/`{3,}/g)) {
    if (m[0].length > maxTicks) maxTicks = m[0].length;
  }
  const fence = '`'.repeat(maxTicks + 1);
  const header = lang === 'clanker-widget' && title
    ? `${lang} title=${JSON.stringify(title)}`
    : lang;
  return `${fence}${header}\n${content}\n${fence}\n`;
}

/** Extracts all fenced ```clanker-ui and ```clanker-widget blocks from a Markdown document. */
function extractFencedUiBlocks(markdown: string): FencedUiBlock[] {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const blocks: FencedUiBlock[] = [];
  let inFence = false;
  let fenceChar = '`';
  let fenceLen = 3;
  let lang = '';
  let info = '';
  let bodyLines: string[] = [];

  for (const line of lines) {
    if (!inFence) {
      const open = /^\s*(`{3,}|~{3,})\s*([^\n]*)$/.exec(line);
      if (open) {
        const rest = open[2].trim();
        const tok = rest.split(/\s+/)[0]?.toLowerCase() || '';
        if (tok === 'clanker-ui' || tok === 'clanker-widget') {
          inFence = true;
          fenceChar = open[1][0];
          fenceLen = open[1].length;
          lang = tok;
          info = rest;
          bodyLines = [];
        }
      }
      continue;
    }
    const closeRe = new RegExp(`^\\s*${fenceChar === '`' ? '`' : '~'}{${fenceLen},}\\s*$`);
    if (closeRe.test(line)) {
      const raw = bodyLines.join('\n').trim();
      if (raw) {
        const kind: UiExportKind = lang === 'clanker-widget' ? 'widget' : 'ui';
        const title = kind === 'widget' ? parseWidgetFenceTitle(info) : '';
        blocks.push({
          kind,
          lang,
          title,
          raw,
          fenced: buildFence(lang, raw, title),
        });
      }
      inFence = false;
      lang = '';
      info = '';
      bodyLines = [];
    } else {
      bodyLines.push(line);
    }
  }
  return blocks;
}

/** Normalizes any clanker-ui JSON, clanker-widget code, or Markdown document into an exportable payload. */
function normalizeUiExportInput(
  rawInput: string,
  opts: { kind?: UiExportKind; title?: string; blockIndex?: number } = {},
): NormalizedUiExport {
  const input = String(rawInput || '').trim();
  if (!input) throw new Error('Export input is empty.');
  if (Buffer.byteLength(input, 'utf8') > MAX_EXPORT_INPUT_BYTES) {
    throw new Error('Export input exceeds the 512 KiB safety limit.');
  }

  let selectedRaw = input;
  let detectedKind: UiExportKind | undefined = opts.kind;
  let fenceTitle = '';

  // If the input contains fenced ```clanker-ui / ```clanker-widget blocks, extract the requested one.
  if (/(?:^|\n)\s*(?:`{3,}|~{3,})\s*clanker-(?:ui|widget)\b/i.test(input)) {
    const blocks = extractFencedUiBlocks(input);
    if (!blocks.length) throw new Error('No complete clanker-ui or clanker-widget code blocks were found.');
    const rawIdx = typeof opts.blockIndex === 'number' && Number.isFinite(opts.blockIndex)
      ? Math.trunc(opts.blockIndex)
      : (blocks.length === 1 ? 0 : blocks.length - 1);
    const idx = rawIdx < 0 ? blocks.length + rawIdx : rawIdx;
    if (idx < 0 || idx >= blocks.length) {
      throw new Error(`Block index ${rawIdx} out of range (found ${blocks.length} visual block${blocks.length === 1 ? '' : 's'}).`);
    }
    const picked = blocks[idx];
    selectedRaw = picked.raw;
    if (!detectedKind) detectedKind = picked.kind;
    fenceTitle = picked.title;
  }

  // Try parsing as JSON first unless caller explicitly forced raw HTML widget code that isn't JSON.
  let parsedJson: Record<string, any> | null = null;
  if (selectedRaw.startsWith('{')) {
    try {
      const candidate = JSON.parse(selectedRaw);
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsedJson = candidate;
      }
    } catch (err: any) {
      if (detectedKind !== 'widget') {
        throw new Error(`Invalid clanker-ui JSON: ${err?.message || 'parse error'}`);
      }
    }
  }

  if (parsedJson) {
    const blockType = String(parsedJson.type || '').trim().toLowerCase();
    if (!blockType) throw new Error('Missing "type" field in clanker-ui JSON.');
    if (blockType === 'secure') {
      throw new Error('Secure Transfer blocks cannot be exported.');
    }

    if (blockType === 'widget') {
      let html = typeof parsedJson.html === 'string' ? parsedJson.html : '';
      let css = typeof parsedJson.css === 'string' ? parsedJson.css : '';
      let js = typeof parsedJson.js === 'string'
        ? parsedJson.js
        : (typeof parsedJson.script === 'string' ? parsedJson.script : '');
      if (!html && typeof parsedJson.code === 'string' && parsedJson.code.trim()) {
        const split = splitWidgetCode(parsedJson.code);
        html = split.html;
        css = [css, split.css].filter(Boolean).join('\n');
        js = [js, split.js].filter(Boolean).join('\n');
      }
      if (!html.trim() && !js.trim()) {
        throw new Error('Widget block requires non-empty "html" or "code".');
      }
      if (Buffer.byteLength(html + css + js, 'utf8') > WIDGET_MAX_BYTES) {
        throw new Error('Widget source exceeds 64 KiB export limit.');
      }
      const title = String(opts.title || parsedJson.title || fenceTitle || '').trim().slice(0, 96);
      const note = typeof parsedJson.note === 'string' ? parsedJson.note.trim().slice(0, 240) : '';
      const combined = typeof parsedJson.code === 'string' && !parsedJson.html && !parsedJson.css && !parsedJson.js
        ? parsedJson.code.trim()
        : combineWidgetCode({ html, css, js });
      const cleanSpec = {
        ...parsedJson,
        type: 'widget',
        ...(title ? { title } : {}),
      };
      const jsonSource = `${JSON.stringify(cleanSpec, null, 2)}\n`;
      return {
        kind: 'widget',
        blockType: 'widget',
        title,
        defaultFileBase: slugifyFileBase(title || 'clanker-widget', 'clanker-widget'),
        spec: cleanSpec,
        rawSource: combined,
        jsonSource,
        fencedMarkdown: buildFence('clanker-widget', combined, title),
        widgetParts: { html: html.trim(), css: css.trim(), js: js.trim(), note },
      };
    }

    const title = String(opts.title || parsedJson.title || fenceTitle || '').trim().slice(0, 96);
    const jsonSource = `${JSON.stringify(parsedJson, null, 2)}\n`;
    return {
      kind: 'ui',
      blockType,
      title,
      defaultFileBase: slugifyFileBase(title || `clanker-${blockType}`, `clanker-${blockType}`),
      spec: parsedJson,
      rawSource: jsonSource.trimEnd(),
      jsonSource,
      fencedMarkdown: buildFence('clanker-ui', jsonSource.trimEnd()),
    };
  }

  // Raw HTML/CSS/JS widget source.
  const looksHtml = detectedKind === 'widget' || /<[a-z!/]/i.test(selectedRaw);
  if (!looksHtml) {
    throw new Error('Input must be a clanker-ui JSON object, a clanker-widget HTML/CSS/JS block, or Markdown containing one.');
  }
  const split = splitWidgetCode(selectedRaw);
  if (!split.html && !split.js) {
    throw new Error('Widget source requires non-empty HTML or script content.');
  }
  if (Buffer.byteLength(split.html + split.css + split.js, 'utf8') > WIDGET_MAX_BYTES) {
    throw new Error('Widget source exceeds 64 KiB export limit.');
  }
  const title = String(opts.title || fenceTitle || '').trim().slice(0, 96);
  const spec: Record<string, any> = {
    type: 'widget',
    ...(title ? { title } : {}),
    html: split.html,
    ...(split.css ? { css: split.css } : {}),
    ...(split.js ? { js: split.js } : {}),
  };
  const jsonSource = `${JSON.stringify(spec, null, 2)}\n`;
  return {
    kind: 'widget',
    blockType: 'widget',
    title,
    defaultFileBase: slugifyFileBase(title || 'clanker-widget', 'clanker-widget'),
    spec,
    rawSource: selectedRaw,
    jsonSource,
    fencedMarkdown: buildFence('clanker-widget', selectedRaw, title),
    widgetParts: { html: split.html, css: split.css, js: split.js, note: '' },
  };
}

/** Resolves the on-disk Clanker UI CSS and JS runtime (compiled bundle, or TS source fallback in unbuilt checkouts). */
function resolveUiExportAssets({ extRoot = extensionRoot(), env = process.env }: { extRoot?: string; env?: NodeJS.ProcessEnv } = {}): UiExportAssets {
  const cssPath = path.join(extRoot, 'media', 'clanker-ui-blocks.css');
  const scriptRef = resolveMediaScriptPath('clanker-ui-blocks.js', extRoot, env);
  const runtimeJsPath = scriptRef?.file || path.join(extRoot, 'media', 'clanker-ui-blocks.js');
  const runtimeSourceTsPath = path.join(extRoot, 'webview-src', 'scripts', 'clanker-ui-blocks.ts');
  const hasCompiled = fs.existsSync(runtimeJsPath);
  const canStripTs = typeof (require('node:module') as any).stripTypeScriptTypes === 'function';
  const hasSourceFallback = !hasCompiled && canStripTs && fs.existsSync(runtimeSourceTsPath);
  return {
    extRoot,
    cssPath,
    runtimeJsPath: hasCompiled ? runtimeJsPath : (hasSourceFallback ? runtimeSourceTsPath : runtimeJsPath),
    runtimeSourceTsPath,
    runtimePackaged: Boolean(hasCompiled && scriptRef?.packaged),
    hasCss: fs.existsSync(cssPath),
    hasRuntimeJs: hasCompiled || hasSourceFallback,
  };
}

function readUiRuntimeJs(assets: UiExportAssets): string {
  if (!assets.hasRuntimeJs || !fs.existsSync(assets.runtimeJsPath)) return '';
  const raw = fs.readFileSync(assets.runtimeJsPath, 'utf8');
  if (assets.runtimeJsPath.endsWith('.ts')) {
    return String((require('node:module') as any).stripTypeScriptTypes(raw));
  }
  return raw;
}

const STANDALONE_SHELL_CSS = `
:root {
  color-scheme: dark;
  --chat-bg: #111216;
  --text-primary: #f5f5f7;
  --text-secondary: #98989d;
  --ink: 255 255 255;
  --font-text: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Segoe UI', system-ui, sans-serif;
  --font-mono: ui-monospace, 'SF Mono', 'Cascadia Code', Consolas, monospace;
  --corner-g3: superellipse(1.6);
  --export-border: rgba(255, 255, 255, 0.085);
  --export-hover: rgba(255, 255, 255, 0.08);
  --export-recessed: rgba(255, 255, 255, 0.04);
  --export-toast-bg: #1e2028;
  --export-toast-ink: #f5f5f7;
}
body.vscode-light, :root:has(body.vscode-light) {
  color-scheme: light;
  --chat-bg: #eef0f3;
  --text-primary: #18181b;
  --text-secondary: #63666f;
  --ink: 17 18 22;
  --export-border: rgba(17, 18, 22, 0.09);
  --export-hover: rgba(17, 18, 22, 0.07);
  --export-recessed: rgba(17, 18, 22, 0.045);
  --export-toast-bg: #18181b;
  --export-toast-ink: #ffffff;
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  min-height: 100vh;
  background: var(--chat-bg);
  color: var(--text-primary);
  font: 400 13.5px/1.5 var(--font-text);
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
}
.clanker-export-shell {
  width: 100%;
  max-width: 960px;
  margin: 0 auto;
  padding: 24px 28px 56px;
}
.clanker-export-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 20px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--export-border);
}
.clanker-export-heading {
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.clanker-export-title {
  margin: 0;
  font: 640 16px/1.25 var(--font-text);
  letter-spacing: -0.02em;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
.clanker-export-meta {
  font: 460 11.5px/1.3 var(--font-text);
  color: var(--text-secondary);
  white-space: nowrap;
}
.clanker-export-tools {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.clanker-export-btn {
  appearance: none;
  border: 0;
  border-radius: 8px;
  corner-shape: var(--corner-g3);
  background: transparent;
  color: var(--text-secondary);
  padding: 5px 10px;
  font: 520 12px/1.25 var(--font-text);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: background 0.14s ease, color 0.14s ease;
}
.clanker-export-btn:hover {
  background: var(--export-hover);
  color: var(--text-primary);
}
.clanker-export-btn:focus-visible {
  outline: 2px solid rgba(59, 130, 246, 0.55);
  outline-offset: 1px;
}
.clanker-export-btn[hidden] { display: none; }
.clanker-export-stage {
  min-width: 0;
}
.clanker-export-stage > .cui-card {
  margin-top: 0;
}
.clanker-export-note {
  margin-top: 12px;
  font: 450 11.8px/1.45 var(--font-text);
  color: var(--text-secondary);
}
.clanker-export-toast {
  position: fixed;
  right: 20px;
  bottom: 20px;
  padding: 8px 13px;
  border-radius: 9px;
  background: var(--export-toast-bg);
  color: var(--export-toast-ink);
  font: 500 12px/1.35 var(--font-text);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
  opacity: 0;
  transform: translateY(6px);
  pointer-events: none;
  transition: opacity 0.16s ease, transform 0.16s ease;
  z-index: 999;
}
.clanker-export-toast.is-open {
  opacity: 1;
  transform: none;
}
@media (max-width: 600px) {
  .clanker-export-shell { padding: 16px 16px 40px; }
  .clanker-export-bar { flex-wrap: wrap; }
}
@media print {
  body { background: #ffffff !important; color: #18181b !important; }
  .clanker-export-bar, .clanker-export-toast { display: none !important; }
  .clanker-export-shell { max-width: none; padding: 0; }
}
`;

// 1:1 standalone mirror of Clanker's Widget Design Kit CSS & dark/light theme tokens.
const STANDALONE_WIDGET_KIT_CSS = `
:root, body.vscode-dark {
  --bg: transparent;
  --surface: rgba(255, 255, 255, 0.045);
  --surface-hi: rgba(255, 255, 255, 0.095);
  --recessed: rgba(255, 255, 255, 0.032);
  --hover: rgba(255, 255, 255, 0.085);
  --ink: #f5f5f7;
  --sub: rgba(245, 245, 247, 0.72);
  --muted: #98989d;
  --strong: #f2f2f7;
  --strong-ink: #14151a;
  --accent: #3b82f6;
  --blue: #3b82f6;
  --pos: #69a98e;
  --amber: #e2a052;
  --neg: #e86868;
  --violet: #9282ed;
  --border: rgba(255, 255, 255, 0.085);
  --border-strong: rgba(255, 255, 255, 0.15);
  --r-sm: 8px; --r-md: 12px; --r-lg: 16px; --r-pill: 999px; --radius: 12px;
  --ease: cubic-bezier(0.16, 1, 0.3, 1);
  --font-sans: var(--font-text);
}
body.vscode-light {
  --bg: transparent;
  --surface: #ffffff;
  --surface-hi: #ffffff;
  --recessed: rgba(17, 18, 22, 0.045);
  --hover: rgba(17, 18, 22, 0.075);
  --ink: #18181b;
  --sub: rgba(24, 24, 27, 0.72);
  --muted: #63666f;
  --strong: #18181b;
  --strong-ink: #ffffff;
  --accent: #2563eb;
  --blue: #2563eb;
  --pos: #177a5e;
  --amber: #c67c22;
  --neg: #c03d3d;
  --violet: #6c5ce7;
  --border: rgba(17, 18, 22, 0.09);
  --border-strong: rgba(17, 18, 22, 0.16);
}
#clanker-widget-root { color: var(--ink); font: 400 13px/1.5 var(--font-sans); font-variant-numeric: tabular-nums; }
#clanker-widget-root h1,#clanker-widget-root h2,#clanker-widget-root h3,#clanker-widget-root h4{margin:0 0 6px;font-weight:630;letter-spacing:-0.02em;line-height:1.25;color:var(--ink)}
#clanker-widget-root h2{font-size:15.5px}#clanker-widget-root h3{font-size:14px}#clanker-widget-root h4{font-size:13px}
#clanker-widget-root p{margin:0 0 8px;color:var(--sub);font-size:12.8px}#clanker-widget-root p:last-child{margin-bottom:0}
#clanker-widget-root hr{border:0;border-top:1px solid var(--border);margin:12px 0}
#clanker-widget-root a{color:var(--accent);text-decoration:none}#clanker-widget-root a:hover{text-decoration:underline}
#clanker-widget-root code{font:400 12px/1.45 var(--font-mono);padding:1.5px 5px;border-radius:6px;background:var(--recessed);color:var(--ink)}
#clanker-widget-root pre,#clanker-widget-root .ck-code{margin:0;padding:12px 14px;border-radius:var(--r-md);corner-shape:var(--corner-g3);background:var(--recessed);color:var(--ink);font:400 12px/1.58 var(--font-mono);overflow:auto;max-height:360px;white-space:pre;tab-size:2}
#clanker-widget-root pre code{padding:0;background:transparent;border-radius:0}
#clanker-widget-root button,#clanker-widget-root select,#clanker-widget-root input,#clanker-widget-root textarea{font:inherit;color:inherit}
#clanker-widget-root button{appearance:none;border:0;border-radius:9px;corner-shape:var(--corner-g3);background:var(--recessed);color:var(--ink);padding:6px 12px;font:540 12.2px/1.2 var(--font-sans);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;transition:background .14s var(--ease),color .14s var(--ease),opacity .14s ease,transform .1s ease}
#clanker-widget-root button:hover:not(:disabled){background:var(--hover)}
#clanker-widget-root button:active:not(:disabled){transform:scale(0.98)}
#clanker-widget-root button:focus-visible{outline:2px solid color-mix(in srgb,var(--accent) 55%,transparent);outline-offset:1px}
#clanker-widget-root button:disabled{opacity:.45;cursor:default}
#clanker-widget-root button.primary,#clanker-widget-root button[data-primary]{background:var(--strong);color:var(--strong-ink);font-weight:600}
#clanker-widget-root button.primary:hover:not(:disabled),#clanker-widget-root button[data-primary]:hover:not(:disabled){opacity:.9;background:var(--strong)}
#clanker-widget-root button.accent,#clanker-widget-root button[data-accent]{background:var(--accent);color:#fff;font-weight:580}
#clanker-widget-root button.accent:hover:not(:disabled),#clanker-widget-root button[data-accent]:hover:not(:disabled){opacity:.92;background:var(--accent)}
#clanker-widget-root button.ghost{background:transparent;color:var(--sub);padding:5px 9px}
#clanker-widget-root button.ghost:hover:not(:disabled){background:var(--recessed);color:var(--ink)}
#clanker-widget-root button.ck-link{background:transparent;color:var(--sub);padding:2px 0;border-radius:4px;font:500 12.2px/1.3 var(--font-sans);text-decoration:underline;text-decoration-style:dotted;text-underline-offset:3px;text-decoration-color:var(--border-strong)}
#clanker-widget-root button.ck-link:hover:not(:disabled){background:transparent;color:var(--ink);text-decoration-style:solid;text-decoration-color:currentColor}
#clanker-widget-root button.is-active,#clanker-widget-root button[aria-pressed="true"]{background:var(--surface-hi);color:var(--ink);box-shadow:inset 0 0 0 1px var(--border-strong)}
#clanker-widget-root input[type=range]{-webkit-appearance:none;appearance:none;width:100%;height:20px;margin:0;background:transparent;cursor:pointer;vertical-align:middle}
#clanker-widget-root input[type=range]:focus{outline:none}
#clanker-widget-root input[type=range]::-webkit-slider-runnable-track{height:6px;border-radius:999px;background:var(--surface-hi)}
#clanker-widget-root input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:14px;height:14px;margin-top:-4px;border:0;border-radius:50%;background:var(--strong);box-shadow:0 1px 3px rgba(0,0,0,.28);transition:transform .14s var(--ease),box-shadow .14s ease}
#clanker-widget-root input[type=range]:is(:hover,:focus-visible)::-webkit-slider-thumb{transform:scale(1.08);box-shadow:0 0 0 4px color-mix(in srgb,var(--accent) 26%,transparent)}
#clanker-widget-root input[type=number],#clanker-widget-root input[type=text],#clanker-widget-root input[type=search],#clanker-widget-root select,#clanker-widget-root textarea{border:1px solid var(--border);border-radius:9px;corner-shape:var(--corner-g3);background:var(--recessed);color:var(--ink);padding:6px 10px;font:400 12.5px/1.4 var(--font-sans);outline:none;transition:border-color .14s ease,background .14s ease}
#clanker-widget-root input[type=number]:focus,#clanker-widget-root input[type=text]:focus,#clanker-widget-root input[type=search]:focus,#clanker-widget-root select:focus,#clanker-widget-root textarea:focus{border-color:color-mix(in srgb,var(--accent) 65%,transparent);background:var(--surface)}
#clanker-widget-root input[type=color]{-webkit-appearance:none;appearance:none;width:32px;height:26px;padding:2px;border:1px solid var(--border);border-radius:8px;corner-shape:var(--corner-g3);background:var(--recessed);cursor:pointer;vertical-align:middle}
#clanker-widget-root input[type=color]::-webkit-color-swatch-wrapper{padding:0}
#clanker-widget-root input[type=color]::-webkit-color-swatch{border:0;border-radius:5px}
#clanker-widget-root input[type=color]::-moz-color-swatch{border:0;border-radius:5px}
#clanker-widget-root canvas,#clanker-widget-root svg{max-width:100%;display:block}
#clanker-widget-root table{width:100%;border-collapse:collapse;font-size:12.6px;font-variant-numeric:tabular-nums}
#clanker-widget-root th,#clanker-widget-root td{padding:8px 8px;border-bottom:1px solid var(--border);text-align:left;vertical-align:middle}
#clanker-widget-root th:first-child,#clanker-widget-root td:first-child{padding-left:0}#clanker-widget-root th:last-child,#clanker-widget-root td:last-child{padding-right:0}
#clanker-widget-root th{color:var(--muted);font-weight:540;font-size:11.5px}
#clanker-widget-root tr:last-child td{border-bottom:0}
.ck-num,td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
.ck-mono{font-family:var(--font-mono);font-size:12px}
.ck-muted{color:var(--muted)}.ck-sub{color:var(--sub)}
.is-ok:not(.ck-badge){color:var(--pos)}.is-warn:not(.ck-badge){color:var(--amber)}.is-neg:not(.ck-badge){color:var(--neg)}.is-accent:not(.ck-badge){color:var(--accent)}
.ck-stack{display:flex;flex-direction:column;gap:14px;min-width:0}
.ck-stack-sm{display:flex;flex-direction:column;gap:8px;min-width:0}
.ck-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
.ck-between{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;min-width:0}
.ck-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:18px;align-items:start;min-width:0}
.ck-split{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:20px;align-items:start;min-width:0}
@media(max-width:540px){.ck-split{grid-template-columns:1fr;gap:14px}}
.ck-well{background:var(--surface);border-radius:var(--r-md);corner-shape:var(--corner-g3);padding:14px 16px;min-width:0}
.ck-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.ck-field-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0}
.ck-label{color:var(--sub);font:500 12px/1.3 var(--font-sans)}
.ck-val{color:var(--ink);font:580 12px/1.3 var(--font-mono);font-variant-numeric:tabular-nums;white-space:nowrap}
.ck-hint{color:var(--muted);font:440 11.4px/1.35 var(--font-sans)}
.ck-chips{display:flex;flex-wrap:wrap;align-items:center;gap:5px;min-width:0}
.ck-chip{border:0;border-radius:999px;background:var(--recessed);color:var(--sub);padding:4px 10px;font:520 11.6px/1.25 var(--font-sans)}
.ck-chip:hover:not(:disabled){background:var(--hover);color:var(--ink)}
.ck-chip:is(.is-active,[aria-pressed="true"],[aria-selected="true"]){background:var(--strong);color:var(--strong-ink);font-weight:600;box-shadow:none}
.ck-toggle{display:inline-flex;align-items:center;gap:7px;cursor:pointer;font:480 12.2px/1.3 var(--font-sans);color:var(--sub);user-select:none}
.ck-toggle input[type=checkbox]{accent-color:var(--accent);width:14px;height:14px;margin:0;cursor:pointer}
.ck-canvas-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 12px;margin-bottom:8px;font-size:11.6px;color:var(--muted);min-width:0}
.ck-seg{display:inline-flex;flex-wrap:wrap;align-items:center;gap:2px;padding:3px;border-radius:10px;corner-shape:var(--corner-g3);background:var(--recessed);max-width:100%}
.ck-seg>button{border:0;background:transparent;color:var(--muted);padding:5px 11px;border-radius:7px;corner-shape:var(--corner-g3);font:520 12px/1.25 var(--font-sans);box-shadow:none}
.ck-seg>button:hover:not(:disabled){background:transparent;color:var(--ink)}
.ck-seg>button:is(.is-active,[aria-selected="true"],[aria-pressed="true"]){background:var(--surface-hi);color:var(--ink);font-weight:580;box-shadow:0 1px 2px rgba(0,0,0,.14)}
.ck-tabs{display:flex;flex-wrap:wrap;align-items:center;gap:2px 18px;border-bottom:1px solid var(--border)}
.ck-tabs>button{border:0;border-radius:0;background:transparent;color:var(--muted);padding:7px 1px 9px;margin-bottom:-1px;border-bottom:2px solid transparent;font:520 12.5px/1.2 var(--font-sans);box-shadow:none}
.ck-tabs>button:hover:not(:disabled){background:transparent;color:var(--ink)}
.ck-tabs>button:is(.is-active,[aria-selected="true"]){background:transparent;color:var(--ink);font-weight:600;border-bottom-color:var(--ink);box-shadow:none}
.ck-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(108px,1fr));gap:14px 0;overflow-x:clip}
.ck-kpi{min-width:0;margin-left:-17px;padding:2px 14px 2px 16px;border-left:1px solid var(--border)}
.ck-kpi-label{color:var(--muted);font:480 11.8px/1.35 var(--font-sans)}
.ck-kpi-val{margin-top:3px;font:680 22px/1.15 var(--font-sans);letter-spacing:-0.03em;color:var(--ink);font-variant-numeric:tabular-nums}
.ck-kpi-sub{margin-top:3px;color:var(--muted);font:460 11.5px/1.35 var(--font-sans)}
.ck-list{display:flex;flex-direction:column;min-width:0}
.ck-item{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid var(--border);font-size:12.6px;min-width:0}
.ck-item:first-child{border-top:0;padding-top:2px}
.ck-item:last-child{padding-bottom:2px}
.ck-badge{display:inline-flex;align-items:center;gap:5px;padding:2.5px 8px;border-radius:999px;font:560 11px/1.3 var(--font-sans);background:var(--recessed);color:var(--sub);white-space:nowrap}
.ck-badge.is-ok{background:color-mix(in srgb,var(--pos) 15%,transparent);color:var(--pos)}
.ck-badge.is-warn{background:color-mix(in srgb,var(--amber) 15%,transparent);color:var(--amber)}
.ck-badge.is-neg{background:color-mix(in srgb,var(--neg) 15%,transparent);color:var(--neg)}
.ck-badge.is-accent{background:color-mix(in srgb,var(--accent) 14%,transparent);color:var(--accent)}
.ck-bar{height:7px;width:100%;border-radius:999px;background:var(--recessed);overflow:hidden}
.ck-bar-fill{height:100%;border-radius:999px;background:var(--accent);transition:width .22s var(--ease)}
.ck-note{font:450 11.8px/1.45 var(--font-sans);color:var(--muted)}
@keyframes ck-rise{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:none}}
@keyframes ck-pop{from{opacity:0;transform:scale(.94)}to{opacity:1;transform:none}}
@keyframes ck-slide-l{from{opacity:0;transform:translateX(12px)}to{opacity:1;transform:none}}
@keyframes ck-slide-r{from{opacity:0;transform:translateX(-12px)}to{opacity:1;transform:none}}
@keyframes ck-grow-x{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@keyframes ck-grow-y{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@keyframes ck-draw{from{stroke-dashoffset:100}to{stroke-dashoffset:0}}
@keyframes ck-pulse{0%,100%{opacity:.4;transform:scale(.9)}50%{opacity:1;transform:scale(1.08)}}
@keyframes ck-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
.ck-in,[data-anim="rise"]{animation:ck-rise .42s var(--ease) var(--ck-d,calc(var(--i,0) * 42ms)) both}
.ck-pop,[data-anim="pop"]{animation:ck-pop .36s var(--ease) var(--ck-d,calc(var(--i,0) * 42ms)) both}
.ck-slide-l,[data-anim="slide-l"]{animation:ck-slide-l .28s var(--ease) var(--ck-d,0ms) both}
.ck-slide-r,[data-anim="slide-r"]{animation:ck-slide-r .28s var(--ease) var(--ck-d,0ms) both}
.ck-grow-x,[data-anim="grow-x"]{transform-box:fill-box;transform-origin:left center;animation:ck-grow-x .52s var(--ease) var(--ck-d,calc(var(--i,0) * 42ms)) both}
.ck-grow-y,[data-anim="grow-y"]{transform-box:fill-box;transform-origin:center bottom;animation:ck-grow-y .52s var(--ease) var(--ck-d,calc(var(--i,0) * 42ms)) both}
.ck-draw,[data-anim="draw"]{stroke-dasharray:100;stroke-dashoffset:100;animation:ck-draw .68s var(--ease) var(--ck-d,calc(var(--i,0) * 70ms)) both}
.ck-pulse{animation:ck-pulse 1.8s ease-in-out infinite}
.ck-shimmer{background:linear-gradient(90deg,var(--recessed) 25%,var(--hover) 50%,var(--recessed) 75%);background-size:200% 100%;animation:ck-shimmer 1.4s ease-in-out infinite}
.ck-stagger>*:not(.ck-pop):not(.ck-grow-x):not(.ck-grow-y):not(.ck-draw):not(.ck-slide-l):not(.ck-slide-r){animation:ck-rise .42s var(--ease) var(--ck-d,0ms) both}
.ck-stagger>*:nth-child(1){--ck-d:0ms}.ck-stagger>*:nth-child(2){--ck-d:42ms}.ck-stagger>*:nth-child(3){--ck-d:84ms}.ck-stagger>*:nth-child(4){--ck-d:126ms}
.ck-stagger>*:nth-child(5){--ck-d:168ms}.ck-stagger>*:nth-child(6){--ck-d:210ms}.ck-stagger>*:nth-child(7){--ck-d:252ms}.ck-stagger>*:nth-child(8){--ck-d:294ms}
.ck-stagger>*:nth-child(9){--ck-d:336ms}.ck-stagger>*:nth-child(10){--ck-d:378ms}.ck-stagger>*:nth-child(11){--ck-d:420ms}.ck-stagger>*:nth-child(12){--ck-d:462ms}
.ck-stagger>*:nth-child(n+13){--ck-d:504ms}
.ck-stagger .ck-bar-fill{transform-origin:left center;animation:ck-grow-x .52s var(--ease) var(--ck-d,0ms) both}
.clanker-err{padding:8px 10px;border-radius:9px;background:color-mix(in srgb,var(--neg) 12%,transparent);color:var(--ink);font:12px/1.4 var(--font-mono)}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important;animation:none!important}}
`;

const STANDALONE_SHARED_UTILS_JS = `
(function(){
  var toastEl=null,toastTimer=0;
  function showToast(msg){
    if(!toastEl){
      toastEl=document.createElement('div');
      toastEl.className='clanker-export-toast';
      toastEl.setAttribute('role','status');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent=String(msg||'');
    toastEl.classList.add('is-open');
    clearTimeout(toastTimer);
    toastTimer=setTimeout(function(){toastEl.classList.remove('is-open');},2000);
  }
  function copyText(text){
    var s=String(text||'');
    if(!s)return;
    if(navigator.clipboard&&navigator.clipboard.writeText){
      navigator.clipboard.writeText(s).then(function(){showToast('Copied to clipboard');},function(){fallbackCopy(s);});
      return;
    }
    fallbackCopy(s);
  }
  function fallbackCopy(s){
    var ta=document.createElement('textarea');
    ta.value=s;ta.style.cssText='position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(ta);ta.select();
    try{document.execCommand('copy');showToast('Copied to clipboard');}catch(e){}
    ta.remove();
  }
  function triggerBlobDownload(blob,filename){
    var url=URL.createObjectURL(blob);
    var a=document.createElement('a');
    a.href=url;a.download=filename;
    document.body.appendChild(a);a.click();a.remove();
    setTimeout(function(){URL.revokeObjectURL(url);},1000);
  }
  function resolveSvgForExport(svg){
    var bounds=svg.getBoundingClientRect();
    var w=Math.max(120,Math.ceil(bounds.width||Number(svg.getAttribute('width'))||640));
    var h=Math.max(60,Math.ceil(bounds.height||Number(svg.getAttribute('height'))||360));
    var clone=svg.cloneNode(true);
    clone.setAttribute('xmlns','http://www.w3.org/2000/svg');
    if(!clone.getAttribute('viewBox'))clone.setAttribute('viewBox','0 0 '+w+' '+h);
    clone.setAttribute('width',String(w));
    clone.setAttribute('height',String(h));
    var pixel=document.createElement('canvas');pixel.width=pixel.height=1;
    var pctx=pixel.getContext('2d',{willReadFrequently:true});
    var normColor=function(v){
      if(!v||v==='none'||v==='transparent'||v.indexOf('url(')===0)return v;
      try{
        pctx.clearRect(0,0,1,1);pctx.fillStyle=v;pctx.fillRect(0,0,1,1);
        var d=pctx.getImageData(0,0,1,1).data;
        if(d[3]===0)return 'none';
        return d[3]===255?'rgb('+d[0]+','+d[1]+','+d[2]+')':'rgba('+d[0]+','+d[1]+','+d[2]+','+(d[3]/255).toFixed(3)+')';
      }catch(e){return v;}
    };
    var srcNodes=[svg].concat(Array.prototype.slice.call(svg.querySelectorAll('*')));
    var dstNodes=[clone].concat(Array.prototype.slice.call(clone.querySelectorAll('*')));
    for(var i=0;i<srcNodes.length&&i<dstNodes.length;i++){
      var st=getComputedStyle(srcNodes[i]);
      var dn=dstNodes[i];
      if(st.display==='none'||st.visibility==='hidden'){dn.setAttribute('display','none');continue;}
      if(dn.tagName&&/^(path|rect|circle|ellipse|line|polyline|polygon|text|tspan)$/i.test(dn.tagName)){
        var f=normColor(st.fill);if(f)dn.setAttribute('fill',f);
        var s=normColor(st.stroke);if(s&&s!=='none'){dn.setAttribute('stroke',s);if(st.strokeWidth)dn.setAttribute('stroke-width',st.strokeWidth.replace('px',''));}
        if(dn.tagName.toLowerCase()==='text'){
          dn.setAttribute('font-family','Arial, sans-serif');
          dn.setAttribute('font-size',String(parseFloat(st.fontSize)||12));
          if(Number(st.fontWeight)>=550)dn.setAttribute('font-weight','bold');
        }
      }
    }
    var bg=normColor(getComputedStyle(document.body).backgroundColor)||'#111216';
    var rect=document.createElementNS('http://www.w3.org/2000/svg','rect');
    var vb=(clone.getAttribute('viewBox')||'0 0 '+w+' '+h).trim().split(/[\\s,]+/);
    rect.setAttribute('x',vb[0]||'0');rect.setAttribute('y',vb[1]||'0');
    rect.setAttribute('width',vb[2]||String(w));rect.setAttribute('height',vb[3]||String(h));
    rect.setAttribute('fill',bg);
    clone.insertBefore(rect,clone.firstChild);
    return new XMLSerializer().serializeToString(clone);
  }
  function exportCanvasPng(canvas,filename){
    var bg=getComputedStyle(document.body).backgroundColor||'#111216';
    var out=document.createElement('canvas');
    out.width=canvas.width||640;out.height=canvas.height||360;
    var ctx=out.getContext('2d');
    ctx.fillStyle=bg;ctx.fillRect(0,0,out.width,out.height);
    ctx.drawImage(canvas,0,0);
    out.toBlob(function(blob){if(blob)triggerBlobDownload(blob,filename);showToast('Downloaded PNG');},'image/png');
  }
  window.__clankerExportUtils={showToast:showToast,copyText:copyText,triggerBlobDownload:triggerBlobDownload,resolveSvgForExport:resolveSvgForExport,exportCanvasPng:exportCanvasPng};
})();
`;

const STANDALONE_WIDGET_SHIM_JS = `
(function(){
  var utils=window.__clankerExportUtils;
  var themeListeners=[];
  var readTokens=function(){
    var cs=getComputedStyle(document.body);
    var g=function(k){return cs.getPropertyValue(k).trim();};
    var isLight=document.body.classList.contains('vscode-light');
    return {scheme:isLight?'light':'dark',surface:g('--surface'),surfaceHi:g('--surface-hi'),recessed:g('--recessed'),hover:g('--hover'),ink:g('--ink'),sub:g('--sub'),muted:g('--muted'),strong:g('--strong'),strongInk:g('--strong-ink'),accent:g('--accent'),pos:g('--pos'),amber:g('--amber'),neg:g('--neg'),violet:g('--violet'),border:g('--border'),borderStrong:g('--border-strong'),fontSans:g('--font-sans'),fontMono:g('--font-mono')};
  };
  var alphaCache={};
  var alpha=function(cssColor,opacity){
    var op=Math.max(0,Math.min(1,Number(opacity)));
    if(!Number.isFinite(op))op=1;
    var raw=String(cssColor||'').trim();
    if(!raw)return 'rgba(128,128,128,'+op+')';
    var resolved=raw;
    if(raw.indexOf('var(')===0){
      var m=/var\\(\\s*(--[\\w-]+)/.exec(raw);
      if(m)resolved=getComputedStyle(document.body).getPropertyValue(m[1]).trim()||raw;
    }
    var rgb=alphaCache[resolved];
    if(!rgb){
      try{
        var c=document.createElement('canvas');c.width=c.height=1;
        var x=c.getContext('2d',{willReadFrequently:true});
        x.clearRect(0,0,1,1);x.fillStyle=resolved;x.fillRect(0,0,1,1);
        var d=x.getImageData(0,0,1,1).data;
        rgb=[d[0],d[1],d[2]];
        if(Object.keys(alphaCache).length<96)alphaCache[resolved]=rgb;
      }catch(e){return resolved;}
    }
    return 'rgba('+rgb[0]+','+rgb[1]+','+rgb[2]+','+Number(op.toFixed(4))+')';
  };
  var reducedMotion=function(){try{return window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;}catch(e){return false;}};
  var ease={
    spring:function(t){return t<=0?0:t>=1?1:1-Math.pow(2,-10*t);},
    out:function(t){return 1-Math.pow(1-t,3);},
    inOut:function(t){return t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2;},
    linear:function(t){return t;}
  };
  var tween=function(from,to,ms,onUpdate,easeName){
    var fn=typeof easeName==='function'?easeName:(ease[easeName]||ease.spring);
    if(reducedMotion()||!ms||ms<=0){if(typeof onUpdate==='function')onUpdate(to,1);return function(){};}
    var id=0,start=0,dead=false;
    var tick=function(now){
      if(dead)return;
      if(!start)start=now;
      var p=Math.min(1,(now-start)/ms);
      if(typeof onUpdate==='function')onUpdate(from+(to-from)*fn(p),p);
      if(p<1)id=requestAnimationFrame(tick);
    };
    id=requestAnimationFrame(tick);
    return function(){dead=true;if(id)cancelAnimationFrame(id);};
  };
  var countUp=function(el,to,opts){
    if(!el)return function(){};
    opts=opts||{};
    var from=typeof opts.from==='number'?opts.from:0;
    var dur=typeof opts.duration==='number'?opts.duration:520;
    var prefix=typeof opts.prefix==='string'?opts.prefix:'';
    var suffix=typeof opts.suffix==='string'?opts.suffix:'';
    var dec=typeof opts.decimals==='number'&&opts.decimals>=0?Math.min(6,Math.floor(opts.decimals)):0;
    var fmt=typeof opts.format==='function'?opts.format:function(v){
      var s=dec>0?v.toLocaleString(undefined,{minimumFractionDigits:dec,maximumFractionDigits:dec}):Math.round(v).toLocaleString();
      return prefix+s+suffix;
    };
    return tween(from,Number(to)||0,dur,function(v){el.textContent=fmt(v);},opts.ease||'spring');
  };
  var loop=function(fn){
    if(typeof fn!=='function')return function(){};
    var id=0,dead=false,last=0,elapsed=0;
    var tick=function(now){
      if(dead)return;
      if(document.hidden){last=now;id=requestAnimationFrame(tick);return;}
      var dt=last?Math.min(0.05,Math.max(0,(now-last)/1000)):0.016;
      last=now;elapsed+=dt;
      if(fn(dt,elapsed)===false){dead=true;return;}
      id=requestAnimationFrame(tick);
    };
    id=requestAnimationFrame(tick);
    return function(){dead=true;if(id)cancelAnimationFrame(id);};
  };
  var replay=function(root){
    var scope=root||document.getElementById('clanker-widget-root')||document.body;
    if(!scope)return;
    var nodes=scope.querySelectorAll('.ck-in,.ck-pop,.ck-slide-l,.ck-slide-r,.ck-grow-x,.ck-grow-y,.ck-draw,.ck-stagger>*,.ck-stagger .ck-bar-fill,[data-anim]');
    nodes.forEach(function(n){n.style.animation='none';});
    void scope.offsetWidth;
    nodes.forEach(function(n){n.style.animation='';});
  };
  var fitCanvas=function(canvas,cssHeight){
    if(!canvas||!canvas.getContext)return null;
    var dpr=Math.min(window.devicePixelRatio||1,2.5);
    var rect=canvas.getBoundingClientRect();
    var parentW=canvas.parentElement?canvas.parentElement.clientWidth:0;
    var docW=document.documentElement.clientWidth||0;
    var measured=rect.width||parentW||docW||360;
    var w=Math.max(120,Math.round(measured));
    var h=Math.max(40,Math.round(cssHeight||rect.height||180));
    canvas.style.width='100%';
    canvas.style.height=h+'px';
    if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){
      canvas.width=Math.round(w*dpr);
      canvas.height=Math.round(h*dpr);
    }
    var ctx=canvas.getContext('2d');
    if(ctx)ctx.setTransform(dpr,0,0,dpr,0,0);
    return {ctx:ctx,width:w,height:h,dpr:dpr,zeroWidth:rect.width<=0};
  };
  var watchCanvas=function(canvas,cssHeight,renderFn){
    if(!canvas||typeof renderFn!=='function')return {redraw:function(){},dispose:function(){}};
    var dead=false,rafId=0;
    var drawNow=function(){
      if(dead||!canvas.isConnected)return;
      var fit=fitCanvas(canvas,cssHeight);
      if(!fit||!fit.ctx)return;
      try{renderFn(fit.ctx,fit.width,fit.height,readTokens(),fit.dpr);}catch(e){}
      if(fit.zeroWidth&&!rafId)rafId=requestAnimationFrame(function(){rafId=0;drawNow();});
    };
    var schedDraw=function(){if(!dead&&!rafId)rafId=requestAnimationFrame(function(){rafId=0;drawNow();});};
    var ro=null;
    if(typeof ResizeObserver==='function'){
      ro=new ResizeObserver(schedDraw);
      ro.observe(canvas.parentElement||canvas);
    }
    var themeCb=function(){schedDraw();};
    themeListeners.push(themeCb);
    drawNow();
    return {
      redraw:drawNow,
      dispose:function(){
        dead=true;
        if(rafId){cancelAnimationFrame(rafId);rafId=0;}
        if(ro){try{ro.disconnect();}catch(e){}}
        var idx=themeListeners.indexOf(themeCb);
        if(idx>=0)themeListeners.splice(idx,1);
      }
    };
  };
  var stateMem=null;
  var stateKey='clanker:standalone:'+(document.title||'widget');
  var loadState=function(){
    if(stateMem!==null)return stateMem;
    try{var raw=localStorage.getItem(stateKey);if(raw)stateMem=JSON.parse(raw);}catch(e){}
    return stateMem;
  };
  var saveState=function(obj){
    try{stateMem=obj&&typeof obj==='object'?JSON.parse(JSON.stringify(obj)):null;}catch(e){stateMem=null;}
    try{
      if(stateMem===null)localStorage.removeItem(stateKey);
      else localStorage.setItem(stateKey,JSON.stringify(stateMem));
    }catch(e){}
  };
  window.clanker={
    resize:function(){},
    tokens:readTokens,
    alpha:alpha,
    onTheme:function(fn){if(typeof fn==='function')themeListeners.push(fn);},
    ease:ease,
    tween:tween,
    countUp:countUp,
    loop:loop,
    replay:replay,
    fitCanvas:fitCanvas,
    watchCanvas:watchCanvas,
    getState:function(){var s=loadState();try{return s?JSON.parse(JSON.stringify(s)):null;}catch(e){return null;}},
    setState:saveState,
    setDelta:function(){},
    sendPrompt:function(prompt){if(prompt)utils.copyText(prompt);},
    copy:function(text,triggerBtn){
      utils.copyText(text);
      if(triggerBtn&&typeof triggerBtn==='object'&&'textContent' in triggerBtn){
        if(!triggerBtn.dataset.ckOrigLabel)triggerBtn.dataset.ckOrigLabel=String(triggerBtn.textContent||'');
        triggerBtn.textContent='Copied \\u2713';
        clearTimeout(Number(triggerBtn.dataset.ckCopyTimer||0));
        triggerBtn.dataset.ckCopyTimer=String(setTimeout(function(){
          triggerBtn.textContent=triggerBtn.dataset.ckOrigLabel||'Copy';
          delete triggerBtn.dataset.ckCopyTimer;
        },1300));
      }
    },
    download:function(filename,data,mimeType){
      var name=String(filename||'export.txt').trim()||'export.txt';
      if(typeof Blob!=='undefined'&&data instanceof Blob){
        utils.triggerBlobDownload(data,name);
        utils.showToast('Downloaded '+name);
        return;
      }
      var str=String(data===undefined||data===null?'':data);
      if(/^data:/i.test(str)){
        var a=document.createElement('a');a.href=str;a.download=name;document.body.appendChild(a);a.click();a.remove();
        utils.showToast('Downloaded '+name);
        return;
      }
      utils.triggerBlobDownload(new Blob([str],{type:mimeType||'text/plain;charset=utf-8'}),name);
      utils.showToast('Downloaded '+name);
    },
    openFile:function(p){if(p)utils.copyText(p);}
  };
  window.__clankerNotifyTheme=function(){
    var snap=readTokens();
    themeListeners.forEach(function(fn){try{fn(snap);}catch(e){}});
  };
})();
`;

/** Builds a zero-network, self-contained single HTML document for any clanker-ui or clanker-widget block. */
function buildStandaloneHtml(
  input: string | NormalizedUiExport,
  opts: {
    theme?: UiExportTheme;
    title?: string;
    kind?: UiExportKind;
    blockIndex?: number;
    extRoot?: string;
    env?: NodeJS.ProcessEnv;
    cssText?: string;
    runtimeJsText?: string;
  } = {},
): string {
  const norm = typeof input === 'string'
    ? normalizeUiExportInput(input, { kind: opts.kind, title: opts.title, blockIndex: opts.blockIndex })
    : input;
  const theme: UiExportTheme = opts.theme === 'light' ? 'light' : 'dark';
  const pageTitle = String(opts.title || norm.title || (norm.kind === 'widget' ? 'Clanker Interactive Widget' : `Clanker ${norm.blockType}`)).trim();
  const safePageTitle = escapeHtml(pageTitle);
  const bodyClass = theme === 'light' ? 'vscode-light' : 'vscode-dark';
  const fileBaseJson = JSON.stringify(norm.defaultFileBase);

  if (norm.kind === 'widget' && norm.widgetParts) {
    const safeWidgetHtml = norm.widgetParts.html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const safeWidgetCss = escapeInlineStyle(norm.widgetParts.css);
    const safeWidgetJs = escapeInlineScript(norm.widgetParts.js);
    const noteHtml = norm.widgetParts.note
      ? `<div class="clanker-export-note">${escapeHtml(norm.widgetParts.note)}</div>`
      : '';
    const headingHtml = norm.title
      ? `<h1 class="clanker-export-title">${escapeHtml(norm.title)}</h1>`
      : `<span class="clanker-export-meta">Interactive visual</span>`;

    const bootScript = `
(function(){
  var utils=window.__clankerExportUtils;
  var fileBase=${fileBaseJson};
  var themeBtn=document.getElementById('clanker-toggle-theme');
  var svgBtn=document.getElementById('clanker-download-svg');
  var pngBtn=document.getElementById('clanker-download-png');
  var printBtn=document.getElementById('clanker-print');
  function syncThemeLabel(){
    var isLight=document.body.classList.contains('vscode-light');
    if(themeBtn)themeBtn.textContent=isLight?'Dark theme':'Light theme';
  }
  syncThemeLabel();
  if(themeBtn)themeBtn.addEventListener('click',function(){
    var isLight=document.body.classList.toggle('vscode-light');
    document.body.classList.toggle('vscode-dark',!isLight);
    syncThemeLabel();
    if(window.__clankerNotifyTheme)window.__clankerNotifyTheme();
  });
  function syncExportButtons(){
    var root=document.getElementById('clanker-widget-root');
    if(!root)return;
    if(svgBtn)svgBtn.hidden=!root.querySelector('svg');
    if(pngBtn)pngBtn.hidden=!root.querySelector('canvas');
  }
  if(svgBtn)svgBtn.addEventListener('click',function(){
    var root=document.getElementById('clanker-widget-root');
    var svg=root&&root.querySelector('svg');
    if(!svg)return;
    var out=utils.resolveSvgForExport(svg);
    utils.triggerBlobDownload(new Blob([out],{type:'image/svg+xml;charset=utf-8'}),fileBase+'.svg');
    utils.showToast('Downloaded SVG');
  });
  if(pngBtn)pngBtn.addEventListener('click',function(){
    var root=document.getElementById('clanker-widget-root');
    var canvas=root&&root.querySelector('canvas');
    if(!canvas)return;
    utils.exportCanvasPng(canvas,fileBase+'.png');
  });
  if(printBtn)printBtn.addEventListener('click',function(){window.print();});
  window.addEventListener('load',function(){syncExportButtons();setTimeout(syncExportButtons,120);});
  syncExportButtons();
})();
`;

    return [
      '<!doctype html>',
      '<html lang="en">',
      '<head>',
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;">`,
      `<title>${safePageTitle}</title>`,
      `<style>${STANDALONE_SHELL_CSS}\n${STANDALONE_WIDGET_KIT_CSS}\n${safeWidgetCss}</style>`,
      '</head>',
      `<body class="${bodyClass}">`,
      '<main class="clanker-export-shell">',
      '<header class="clanker-export-bar">',
      `<div class="clanker-export-heading">${headingHtml}</div>`,
      '<div class="clanker-export-tools">',
      '<button type="button" class="clanker-export-btn" id="clanker-download-svg" hidden>Download SVG</button>',
      '<button type="button" class="clanker-export-btn" id="clanker-download-png" hidden>Download PNG</button>',
      '<button type="button" class="clanker-export-btn" id="clanker-print">Print</button>',
      '<button type="button" class="clanker-export-btn" id="clanker-toggle-theme">Theme</button>',
      '</div>',
      '</header>',
      `<div class="clanker-export-stage"><div id="clanker-widget-root">${safeWidgetHtml}</div>${noteHtml}</div>`,
      '</main>',
      `<script>${STANDALONE_SHARED_UTILS_JS}\n${STANDALONE_WIDGET_SHIM_JS}</script>`,
      safeWidgetJs ? `<script>(function(){try{\n${safeWidgetJs}\n}catch(e){var el=document.createElement('div');el.className='clanker-err';el.textContent='Widget error: '+(e&&e.message||String(e));(document.getElementById('clanker-widget-root')||document.body).appendChild(el);}})();</script>` : '',
      `<script>${bootScript}</script>`,
      '</body>',
      '</html>',
    ].join('\n');
  }

  // Standard `clanker-ui` JSON block: bundle CSS + compiled ClankerUiBlocks runtime + spec.
  const assets = resolveUiExportAssets({ extRoot: opts.extRoot, env: opts.env });
  const cssText = typeof opts.cssText === 'string'
    ? opts.cssText
    : (assets.hasCss ? fs.readFileSync(assets.cssPath, 'utf8') : '');
  if (!cssText) {
    throw new Error(`Clanker UI stylesheet not found at ${assets.cssPath}.`);
  }
  const runtimeJsText = typeof opts.runtimeJsText === 'string'
    ? opts.runtimeJsText
    : readUiRuntimeJs(assets);
  if (!runtimeJsText) {
    throw new Error(`Compiled Clanker UI runtime not found at ${assets.runtimeJsPath}. Run "npm run build:webview" first.`);
  }

  const strippedRuntime = escapeInlineScript(
    runtimeJsText.replace(/\/\/# sourceMappingURL=[^\r\n]*\s*$/u, '').trim(),
  );
  const embeddedSpecJson = escapeJsonForScriptTag(norm.jsonSource.trimEnd());
  const blockHasOwnTitle = Boolean(norm.spec && typeof norm.spec.title === 'string' && norm.spec.title.trim());
  const headingHtml = blockHasOwnTitle
    ? `<span class="clanker-export-meta">Clanker Interactive</span>`
    : `<h1 class="clanker-export-title">${safePageTitle}</h1>`;

  const uiBootScript = `
(function(){
  var utils=window.__clankerExportUtils;
  var fileBase=${fileBaseJson};
  var rawSpec=document.getElementById('clanker-ui-spec').textContent||'{}';
  var stage=document.getElementById('clanker-stage');
  var themeBtn=document.getElementById('clanker-toggle-theme');
  var svgBtn=document.getElementById('clanker-download-svg');
  var printBtn=document.getElementById('clanker-print');
  var card=null;
  function syncThemeLabel(){
    var isLight=document.body.classList.contains('vscode-light');
    if(themeBtn)themeBtn.textContent=isLight?'Dark theme':'Light theme';
  }
  syncThemeLabel();
  if(window.ClankerUiBlocks&&typeof window.ClankerUiBlocks.render==='function'){
    card=window.ClankerUiBlocks.render(rawSpec,{
      complete:true,
      openExternal:function(url){try{window.open(url,'_blank','noopener,noreferrer');}catch(e){}},
      onCopyText:function(text){utils.copyText(text);},
      onActionPrompt:function(prompt){utils.copyText(prompt);utils.showToast('Copied action prompt');},
      onPrefillPrompt:function(prompt){utils.copyText(prompt);utils.showToast('Copied prompt');}
    });
    if(card&&stage)stage.appendChild(card);
  }
  var hasVector=Boolean(card&&(card.matches('.cui-type-chart,.cui-type-plot,.cui-type-flowchart,.cui-type-timeline,.cui-type-svg,.cui-type-sequence,.cui-type-heatmap,.cui-type-map')||card.querySelector('svg')));
  if(svgBtn)svgBtn.hidden=!hasVector;
  if(svgBtn)svgBtn.addEventListener('click',function(){
    if(!card||!window.ClankerUiBlocks||!window.ClankerUiBlocks.chartSvg)return;
    var svg=window.ClankerUiBlocks.chartSvg(card);
    utils.triggerBlobDownload(new Blob([svg],{type:'image/svg+xml;charset=utf-8'}),fileBase+'.svg');
    utils.showToast('Downloaded SVG');
  });
  if(themeBtn)themeBtn.addEventListener('click',function(){
    var isLight=document.body.classList.toggle('vscode-light');
    document.body.classList.toggle('vscode-dark',!isLight);
    syncThemeLabel();
  });
  if(printBtn)printBtn.addEventListener('click',function(){window.print();});
})();
`;

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;">`,
    `<title>${safePageTitle}</title>`,
    `<style>${STANDALONE_SHELL_CSS}\n${escapeInlineStyle(cssText)}</style>`,
    '</head>',
    `<body class="${bodyClass}">`,
    '<main class="clanker-export-shell">',
    '<header class="clanker-export-bar">',
    `<div class="clanker-export-heading">${headingHtml}</div>`,
    '<div class="clanker-export-tools">',
    '<button type="button" class="clanker-export-btn" id="clanker-download-svg" hidden>Download SVG</button>',
    '<button type="button" class="clanker-export-btn" id="clanker-print">Print</button>',
    '<button type="button" class="clanker-export-btn" id="clanker-toggle-theme">Theme</button>',
    '</div>',
    '</header>',
    '<div class="clanker-export-stage" id="clanker-stage"></div>',
    '</main>',
    `<script id="clanker-ui-spec" type="application/json">${embeddedSpecJson}</script>`,
    `<script>${STANDALONE_SHARED_UTILS_JS}</script>`,
    `<script>${strippedRuntime}</script>`,
    `<script>${uiBootScript}</script>`,
    '</body>',
    '</html>',
  ].join('\n');
}

function inferExportFormat(outPath = '', explicit?: string): UiExportFormat {
  const f = String(explicit || '').trim().toLowerCase();
  if (f === 'html' || f === 'htm') return 'html';
  if (f === 'json') return 'json';
  if (f === 'md' || f === 'markdown' || f === 'code' || f === 'codeblock') return 'markdown';
  const ext = path.extname(String(outPath || '')).toLowerCase();
  if (ext === '.json') return 'json';
  if (ext === '.md' || ext === '.markdown') return 'markdown';
  return 'html';
}

function exportUiBlockContent(
  rawInput: string,
  opts: {
    format?: UiExportFormat | string;
    theme?: UiExportTheme;
    title?: string;
    kind?: UiExportKind;
    blockIndex?: number;
    extRoot?: string;
    env?: NodeJS.ProcessEnv;
    cssText?: string;
    runtimeJsText?: string;
  } = {},
) {
  const norm = normalizeUiExportInput(rawInput, {
    kind: opts.kind,
    title: opts.title,
    blockIndex: opts.blockIndex,
  });
  const format = inferExportFormat('', opts.format);
  let content = '';
  let extension = 'html';
  let mimeType = 'text/html;charset=utf-8';
  if (format === 'json') {
    content = norm.jsonSource;
    extension = 'json';
    mimeType = 'application/json;charset=utf-8';
  } else if (format === 'markdown') {
    content = norm.fencedMarkdown;
    extension = 'md';
    mimeType = 'text/markdown;charset=utf-8';
  } else {
    content = buildStandaloneHtml(norm, {
      theme: opts.theme,
      title: opts.title,
      extRoot: opts.extRoot,
      env: opts.env,
      cssText: opts.cssText,
      runtimeJsText: opts.runtimeJsText,
    });
    extension = 'html';
    mimeType = 'text/html;charset=utf-8';
  }
  const suggestedName = `${norm.defaultFileBase}.${extension}`;
  return {
    content,
    format,
    extension,
    mimeType,
    suggestedName,
    kind: norm.kind,
    blockType: norm.blockType,
    title: norm.title,
    bytes: Buffer.byteLength(content, 'utf8'),
  };
}

function exportUiBlockToFile(
  rawInput: string,
  outPath: string,
  opts: {
    format?: UiExportFormat | string;
    theme?: UiExportTheme;
    title?: string;
    kind?: UiExportKind;
    blockIndex?: number;
    extRoot?: string;
    env?: NodeJS.ProcessEnv;
  } = {},
) {
  const target = path.resolve(String(outPath || '').trim());
  if (!target) throw new Error('Missing --out <file> path.');
  const format = inferExportFormat(target, opts.format);
  const built = exportUiBlockContent(rawInput, { ...opts, format });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, built.content, 'utf8');
  return {
    out: target,
    format: built.format,
    kind: built.kind,
    blockType: built.blockType,
    title: built.title,
    bytes: built.bytes,
  };
}

module.exports = {
  extractFencedUiBlocks,
  normalizeUiExportInput,
  resolveUiExportAssets,
  buildStandaloneHtml,
  inferExportFormat,
  exportUiBlockContent,
  exportUiBlockToFile,
  STANDALONE_SHELL_CSS,
  STANDALONE_WIDGET_KIT_CSS,
};
