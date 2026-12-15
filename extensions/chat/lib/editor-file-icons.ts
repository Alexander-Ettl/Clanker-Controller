'use strict';

// Resolves file & folder icons from the editor's active `workbench.iconTheme` (ICON-01).
// Supports both font-based themes (e.g. VS Code's built-in Seti, served via asWebviewUri +
// localResourceRoots) and SVG/image themes (e.g. VS Code Modern Icons, Antigravity Symbols,
// Material Icon Theme, via data URIs or asWebviewUri), across dark, light, and high-contrast themes.

const fs = require('node:fs');
const path = require('node:path');

const BUILTIN_EXT_TO_LANG = Object.freeze({
  ino: 'cpp',
  pde: 'cpp',
  rs: 'rust',
  py: 'python',
  pyi: 'python',
  md: 'markdown',
  mdx: 'markdown',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescriptreact',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascriptreact',
  json: 'json',
  jsonc: 'jsonc',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  svg: 'xml',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  ini: 'ini',
  sh: 'shellscript',
  bash: 'shellscript',
  zsh: 'shellscript',
  ps1: 'powershell',
  bat: 'bat',
  cmd: 'bat',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hxx: 'cpp',
  cs: 'csharp',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  rb: 'ruby',
  php: 'php',
  sql: 'sql',
  lua: 'lua',
  r: 'r',
  dart: 'dart',
  vue: 'vue',
  svelte: 'svelte',
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  tex: 'latex',
  bib: 'bibtex',
  pdf: 'pdf',
});

const BUILTIN_FILENAME_TO_LANG = Object.freeze({
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
  'cmakelists.txt': 'cmake',
  'cargo.toml': 'toml',
  'package.json': 'json',
  'tsconfig.json': 'jsonc',
});

/** Tolerant JSONC parser for VS Code theme JSON files (strips //, /* * /, and trailing commas). */
function parseJsonc(raw) {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  const clean = out.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(clean);
}

/** Converts CSS unicode escapes like `\\E001` or `\uE001` into an actual UTF-16 character string. */
function decodeFontCharacter(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = /^\\([0-9a-fA-F]{1,6})$/.exec(s);
  if (m) {
    const cp = parseInt(m[1], 16);
    if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) return String.fromCodePoint(cp);
  }
  return s;
}

function lowerKeys(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && v) out[String(k).toLowerCase()] = v;
  }
  return out;
}

function collectLanguageMaps(extensions) {
  const extToLang = { ...BUILTIN_EXT_TO_LANG };
  const fileNameToLang = { ...BUILTIN_FILENAME_TO_LANG };
  for (const ext of Array.isArray(extensions) ? extensions : []) {
    const langs = ext?.packageJSON?.contributes?.languages;
    if (!Array.isArray(langs)) continue;
    for (const lang of langs) {
      const id = typeof lang?.id === 'string' ? lang.id.trim().toLowerCase() : '';
      if (!id) continue;
      for (const e of Array.isArray(lang.extensions) ? lang.extensions : []) {
        const clean = String(e || '').trim().replace(/^\./, '').toLowerCase();
        if (clean) extToLang[clean] = id;
      }
      for (const fn of Array.isArray(lang.filenames) ? lang.filenames : []) {
        const clean = String(fn || '').trim().toLowerCase();
        if (clean) fileNameToLang[clean] = id;
      }
    }
  }
  return { extToLang, fileNameToLang };
}

function findIconThemeManifest(themeId, extensions) {
  if (!themeId || typeof themeId !== 'string') return null;
  const want = themeId.trim();
  if (!want) return null;
  for (const ext of Array.isArray(extensions) ? extensions : []) {
    const themes = ext?.packageJSON?.contributes?.iconThemes;
    if (!Array.isArray(themes)) continue;
    for (const t of themes) {
      if (t?.id === want && typeof t.path === 'string' && ext.extensionPath) {
        const jsonPath = path.resolve(ext.extensionPath, t.path);
        if (fs.existsSync(jsonPath)) {
          return {
            id: want,
            label: String(t.label || want),
            path: jsonPath,
            dir: path.dirname(jsonPath),
            extensionPath: path.resolve(ext.extensionPath),
          };
        }
      }
    }
  }
  return null;
}

function mimeForImage(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  return '';
}

function toImageDataUri(filePath) {
  const mime = mimeForImage(filePath);
  if (!mime) return '';
  try {
    const buf = fs.readFileSync(filePath);
    if (!buf.length || buf.length > 64 * 1024) return '';
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return '';
  }
}

function mimeForFont(filePath, format) {
  const f = String(format || path.extname(filePath).replace(/^\./, '')).toLowerCase();
  if (f === 'woff2') return 'font/woff2';
  if (f === 'woff') return 'font/woff';
  if (f === 'ttf' || f === 'truetype') return 'font/ttf';
  if (f === 'otf' || f === 'opentype') return 'font/otf';
  return 'application/octet-stream';
}

function toFontDataUri(filePath, format) {
  try {
    const buf = fs.readFileSync(filePath);
    if (!buf.length || buf.length > 512 * 1024) return '';
    return `data:${mimeForFont(filePath, format)};base64,${buf.toString('base64')}`;
  } catch {
    return '';
  }
}

function isInsideDir(target, root) {
  const rel = path.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Loads the active VS Code icon theme into a compact webview-ready payload plus the list of
 * `resourceDirs` that must be included in `webview.options.localResourceRoots`.
 */
function loadIconThemePayload({
  themeId,
  themeKind = 'dark',
  extensions = [],
  mapResourceUri = null,
  inlineSvgData = false,
  inlineFontData = true,
}: Record<string, any> = {}) {
  const manifest = findIconThemeManifest(themeId, extensions);
  if (!manifest) return { payload: null, resourceDirs: [] };

  let json;
  try {
    json = parseJsonc(fs.readFileSync(manifest.path, 'utf8'));
  } catch {
    return { payload: null, resourceDirs: [] };
  }
  if (!json || typeof json !== 'object') return { payload: null, resourceDirs: [] };

  const resourceDirSet = new Set();
  const fonts = [];
  const fontFamilyById = {};
  const defaultFontId = Array.isArray(json.fonts) && json.fonts[0]?.id ? String(json.fonts[0].id) : '';
  const safeSlug = manifest.id.replace(/[^a-zA-Z0-9_-]/g, '_');

  for (const font of Array.isArray(json.fonts) ? json.fonts : []) {
    const fid = String(font?.id || '').trim();
    if (!fid || !Array.isArray(font.src) || !font.src.length) continue;
    const sources = [];
    for (const s of font.src) {
      if (!s || typeof s.path !== 'string') continue;
      const absFont = path.resolve(manifest.dir, s.path);
      if (!isInsideDir(absFont, manifest.extensionPath) && absFont !== manifest.extensionPath) continue;
      if (!fs.existsSync(absFont)) continue;
      const format = String(s.format || path.extname(absFont).replace(/^\./, '') || 'woff');
      let url = inlineFontData ? toFontDataUri(absFont, format) : '';
      if (!url && typeof mapResourceUri === 'function') {
        resourceDirSet.add(path.dirname(absFont));
        url = String(mapResourceUri(absFont) || '');
      }
      if (!url) continue;
      sources.push({ url, format });
    }
    if (!sources.length) continue;
    const family = `clanker-icontheme-${safeSlug}-${fid.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    fontFamilyById[fid] = {
      family,
      size: typeof font.size === 'string' && font.size.trim() ? font.size.trim() : '140%',
    };
    fonts.push({
      id: fid,
      family,
      weight: String(font.weight || 'normal'),
      style: String(font.style || 'normal'),
      size: fontFamilyById[fid].size,
      src: sources,
    });
  }

  // Merge base maps with active light / highContrast overrides (same precedence as VS Code).
  const variantOverrides = [];
  if (themeKind === 'light' || themeKind === 'hc-light') {
    if (json.light && typeof json.light === 'object') variantOverrides.push(json.light);
  }
  if (themeKind === 'hc-dark' || themeKind === 'hc-light') {
    if (json.highContrast && typeof json.highContrast === 'object') variantOverrides.push(json.highContrast);
  }

  const mergeMap = (key) => {
    const merged = lowerKeys(json[key]);
    for (const v of variantOverrides) Object.assign(merged, lowerKeys(v[key]));
    return merged;
  };
  const mergeScalar = (key) => {
    let val = typeof json[key] === 'string' ? json[key] : '';
    for (const v of variantOverrides) {
      if (typeof v[key] === 'string' && v[key]) val = v[key];
    }
    return val;
  };

  const fileNames = mergeMap('fileNames');
  const fileExtensions = mergeMap('fileExtensions');
  const folderNames = mergeMap('folderNames');
  const languageIds = mergeMap('languageIds');
  const defaultFolder = mergeScalar('folder');
  const defaultFile = mergeScalar('file');

  // Collect only icon definition IDs that are actually referenced by the merged maps.
  const usedDefIds = new Set<any>([
    ...Object.values(fileNames),
    ...Object.values(fileExtensions),
    ...Object.values(folderNames),
    ...Object.values(languageIds),
    ...(defaultFolder ? [defaultFolder] : []),
  ]);

  const rawDefs = json.iconDefinitions && typeof json.iconDefinitions === 'object' ? json.iconDefinitions : {};
  const definitions = {};
  const usesCurrentColor = Boolean(json.usesCurrentColor);

  for (const defId of usedDefIds) {
    const def = rawDefs[defId];
    if (!def || typeof def !== 'object') continue;
    if (typeof def.fontCharacter === 'string' && def.fontCharacter.trim()) {
      const fid = String(def.fontId || defaultFontId);
      const fontMeta = fontFamilyById[fid];
      const char = decodeFontCharacter(def.fontCharacter);
      if (char && fontMeta) {
        definitions[defId] = {
          type: 'glyph',
          char,
          fontFamily: fontMeta.family,
          fontSize: typeof def.fontSize === 'string' && def.fontSize.trim() ? def.fontSize.trim() : fontMeta.size,
          color: typeof def.fontColor === 'string' ? def.fontColor.trim() : '',
        };
      }
    } else if (typeof def.iconPath === 'string' && def.iconPath.trim()) {
      const absImg = path.resolve(manifest.dir, def.iconPath);
      if (!isInsideDir(absImg, manifest.extensionPath) && absImg !== manifest.extensionPath) continue;
      if (!fs.existsSync(absImg)) continue;
      let src = '';
      if (inlineSvgData || typeof mapResourceUri !== 'function') {
        src = toImageDataUri(absImg);
      } else {
        resourceDirSet.add(path.dirname(absImg));
        src = String(mapResourceUri(absImg) || '') || toImageDataUri(absImg);
      }
      if (src) {
        definitions[defId] = {
          type: 'image',
          src,
          ...(usesCurrentColor ? { usesCurrentColor: true } : {}),
        };
      }
    }
  }

  const { extToLang, fileNameToLang } = collectLanguageMaps(extensions);

  // Deduplicate resourceDirs to the extension root when multiple subdirectories exist (cleaner localResourceRoots).
  const resourceDirs = resourceDirSet.size > 1
    ? [manifest.dir]
    : [...resourceDirSet];

  return {
    payload: {
      id: manifest.id,
      label: manifest.label,
      themeKind,
      fonts,
      definitions,
      fileNames,
      fileExtensions,
      folderNames,
      languageIds,
      extToLang,
      fileNameToLang,
      defaultFolder: defaultFolder && definitions[defaultFolder] ? defaultFolder : '',
      defaultFile: defaultFile && definitions[defaultFile] ? defaultFile : '',
    },
    resourceDirs,
  };
}

/**
 * Resolves a single file or folder name against a loaded theme payload.
 * Returns `{ type: 'glyph', ... } | { type: 'image', ... } | null` (null = fall back to Clanker glyph).
 */
function resolveIconFromPayload(payload, rawPath, { isDir = false } = {}) {
  if (!payload || typeof payload !== 'object' || !payload.definitions) return null;
  const clean = String(rawPath || '').replace(/[\\/]+$/, '');
  const slash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  const base = (slash >= 0 ? clean.slice(slash + 1) : clean).toLowerCase();
  if (!base) return null;

  if (isDir) {
    const defId = payload.folderNames?.[base] || payload.defaultFolder || '';
    return (defId && payload.definitions[defId]) || null;
  }

  // 1. Exact filename match
  let defId = payload.fileNames?.[base] || '';
  // 2. Multi-dot extensions (longest first: e.g. "foo.spec.ts" -> "spec.ts", then "ts")
  if (!defId) {
    let dot = base.indexOf('.');
    while (dot >= 0 && dot < base.length - 1) {
      const candidate = base.slice(dot + 1);
      if (payload.fileExtensions?.[candidate]) {
        defId = payload.fileExtensions[candidate];
        break;
      }
      dot = base.indexOf('.', dot + 1);
    }
  }
  // 3. Language ID fallback (exact filename -> multi-dot / last extension -> languageIds)
  if (!defId && payload.languageIds) {
    let langId = payload.fileNameToLang?.[base] || '';
    if (!langId) {
      let dot = base.indexOf('.');
      while (dot >= 0 && dot < base.length - 1) {
        const candidate = base.slice(dot + 1);
        if (payload.extToLang?.[candidate]) {
          langId = payload.extToLang[candidate];
          break;
        }
        dot = base.indexOf('.', dot + 1);
      }
    }
    if (langId && payload.languageIds[langId]) {
      defId = payload.languageIds[langId];
    }
  }

  return (defId && payload.definitions[defId]) || null;
}

function themeKindName(vscodeColorThemeKind) {
  // vscode.ColorThemeKind: Light=1, Dark=2, HighContrast=3, HighContrastLight=4
  if (vscodeColorThemeKind === 1) return 'light';
  if (vscodeColorThemeKind === 3) return 'hc-dark';
  if (vscodeColorThemeKind === 4) return 'hc-light';
  return 'dark';
}

module.exports = {
  BUILTIN_EXT_TO_LANG,
  parseJsonc,
  decodeFontCharacter,
  collectLanguageMaps,
  findIconThemeManifest,
  toImageDataUri,
  loadIconThemePayload,
  resolveIconFromPayload,
  themeKindName,
};
