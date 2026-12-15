'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const editorIcons = require('../lib/editor-file-icons.ts');

test('ICON-01: resolves font-based themes (Seti-style) with light/dark overrides, multi-dot extensions, and languageIds', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-icons-font-'));
  try {
    const iconsDir = path.join(tmp, 'icons');
    fs.mkdirSync(iconsDir, { recursive: true });
    fs.writeFileSync(path.join(iconsDir, 'seti.woff'), Buffer.from('wOFF-dummy'));
    fs.writeFileSync(path.join(iconsDir, 'theme.json'), JSON.stringify({
      fonts: [{ id: 'seti', src: [{ path: './seti.woff', format: 'woff' }], weight: 'normal', style: 'normal', size: '150%' }],
      iconDefinitions: {
        _md: { fontCharacter: '\\E04E', fontColor: '#519aba' },
        _md_light: { fontCharacter: '\\E04E', fontColor: '#498ba7' },
        _spec_ts: { fontCharacter: '\\E099', fontColor: '#e37933' },
        _cpp: { fontCharacter: '\\E01D', fontColor: '#519aba' },
        _pkg: { fontCharacter: '\\E05C', fontColor: '#8dc149' },
      },
      fileExtensions: { 'spec.ts': '_spec_ts', ts: '_cpp' },
      fileNames: { 'package.json': '_pkg' },
      languageIds: { markdown: '_md', cpp: '_cpp' },
      light: {
        languageIds: { markdown: '_md_light' },
      },
    }));

    const extensions = [{
      extensionPath: tmp,
      packageJSON: {
        contributes: {
          iconThemes: [{ id: 'vs-seti', label: 'Seti', path: './icons/theme.json' }],
          languages: [{ id: 'cpp', extensions: ['.ino', '.cpp'] }],
        },
      },
    }];

    const dark = editorIcons.loadIconThemePayload({
      themeId: 'vs-seti',
      themeKind: 'dark',
      extensions,
      mapResourceUri: (abs) => `vscode-webview://test/${path.basename(abs)}`,
    });
    assert.ok(dark.payload);
    assert.equal(dark.payload.fonts.length, 1);
    assert.ok(dark.payload.fonts[0].src[0].url.startsWith('data:font/woff;base64,'));

    // Explicit non-inlined mode falls back to mapped webview URI + resourceDirs
    const mapped = editorIcons.loadIconThemePayload({
      themeId: 'vs-seti',
      themeKind: 'dark',
      extensions,
      inlineFontData: false,
      mapResourceUri: (abs) => `vscode-webview://test/${path.basename(abs)}`,
    });
    assert.equal(mapped.resourceDirs.length, 1);
    assert.equal(mapped.payload.fonts[0].src[0].url, 'vscode-webview://test/seti.woff');

    const mdDark = editorIcons.resolveIconFromPayload(dark.payload, 'docs/README.md');
    assert.equal(mdDark.type, 'glyph');
    assert.equal(mdDark.char, String.fromCodePoint(0xE04E));
    assert.equal(mdDark.color, '#519aba');

    const ino = editorIcons.resolveIconFromPayload(dark.payload, 'firmware/blink.ino');
    assert.equal(ino.type, 'glyph');
    assert.equal(ino.char, String.fromCodePoint(0xE01D));

    // Multi-dot extension beats single-dot extension
    const specTs = editorIcons.resolveIconFromPayload(dark.payload, 'src/app.spec.ts');
    assert.equal(specTs.char, String.fromCodePoint(0xE099));

    // Exact filename wins
    const pkg = editorIcons.resolveIconFromPayload(dark.payload, 'package.json');
    assert.equal(pkg.char, String.fromCodePoint(0xE05C));

    // Unknown file returns null so Clanker falls back to its built-in glyph
    assert.equal(editorIcons.resolveIconFromPayload(dark.payload, 'unknown.weirdext'), null);

    // Light theme picks up light override color
    const light = editorIcons.loadIconThemePayload({
      themeId: 'vs-seti',
      themeKind: 'light',
      extensions,
      mapResourceUri: (abs) => `vscode-webview://test/${path.basename(abs)}`,
    });
    const mdLight = editorIcons.resolveIconFromPayload(light.payload, 'README.md');
    assert.equal(mdLight.color, '#498ba7');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ICON-01: resolves SVG themes (data URI + folderNames) and handles null/disabled iconTheme', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-icons-svg-'));
  try {
    const svgDir = path.join(tmp, 'svgs');
    fs.mkdirSync(svgDir, { recursive: true });
    fs.writeFileSync(path.join(svgDir, 'rust.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#dea584"/></svg>');
    fs.writeFileSync(path.join(svgDir, 'folder-src.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="14" height="10" x="1" y="3" fill="#4fa8ff"/></svg>');
    fs.writeFileSync(path.join(tmp, 'symbols.json'), `{
      // JSONC comment allowed
      "iconDefinitions": {
        "rust": { "iconPath": "./svgs/rust.svg" },
        "folder-src": { "iconPath": "./svgs/folder-src.svg" },
      },
      "fileExtensions": { "rs": "rust" },
      "folderNames": { "src": "folder-src" },
    }`);

    const extensions = [{
      extensionPath: tmp,
      packageJSON: { contributes: { iconThemes: [{ id: 'symbols', label: 'Symbols', path: './symbols.json' }] } },
    }];

    const loaded = editorIcons.loadIconThemePayload({
      themeId: 'symbols',
      themeKind: 'dark',
      extensions,
      inlineSvgData: true,
    });
    assert.ok(loaded.payload);
    const rs = editorIcons.resolveIconFromPayload(loaded.payload, 'core/src/lib.rs');
    assert.equal(rs.type, 'image');
    assert.ok(rs.src.startsWith('data:image/svg+xml;base64,'));

    const srcFolder = editorIcons.resolveIconFromPayload(loaded.payload, 'core/src/', { isDir: true });
    assert.equal(srcFolder.type, 'image');
    assert.ok(srcFolder.src.startsWith('data:image/svg+xml;base64,'));

    // Disabled iconTheme (null) returns null payload cleanly
    const disabled = editorIcons.loadIconThemePayload({ themeId: null, extensions });
    assert.equal(disabled.payload, null);
    assert.deepEqual(disabled.resourceDirs, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
