const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveFileRef, clearFileListCache } = require('../lib/file-links');

function project() {
  clearFileListCache();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-links-'));
  const put = (rel, age = 0) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, 'x');
    const when = new Date(Date.now() - age * 1000);
    fs.utimesSync(full, when, when);
    return full;
  };
  return { root, put };
}

test('a path under the project root resolves as written', async () => {
  const { root, put } = project();
  const file = put('docs/guide.md');
  assert.equal(await resolveFileRef('docs/guide.md', root), file);
  assert.equal(await resolveFileRef('docs\\guide.md', root), file);
  assert.equal(await resolveFileRef('./docs/guide.md', root), file);
});

test('a reference relative to a subfolder is found by searching the project', async () => {
  const { root, put } = project();
  const file = put('Portfolio/2026/restricted-access/enable-updates-ready.txt');
  assert.equal(await resolveFileRef('restricted-access\\enable-updates-ready.txt', root), file);
  assert.equal(await resolveFileRef('enable-updates-ready.txt', root), file);
});

test('several matches pick the most recently changed one; unknown files are null', async () => {
  const { root, put } = project();
  put('old/notes.md', 500);
  const fresh = put('new/notes.md', 1);
  assert.equal(await resolveFileRef('notes.md', root), fresh);
  assert.equal(await resolveFileRef('missing.md', root), null);
  assert.equal(await resolveFileRef('../outside.md', root), null);
});

test('absolute and file:// references are taken as they are, only if they exist', async () => {
  const { root, put } = project();
  const file = put('a.txt');
  assert.equal(await resolveFileRef(file, root), file);
  assert.equal(await resolveFileRef('file:///' + file.split(path.sep).join('/'), root), file);
  assert.equal(await resolveFileRef(path.join(root, 'nope.txt'), root), null);
});

test('a file written after the list was remembered is still found', async () => {
  const { root, put } = project();
  put('src/a.js');
  assert.equal(await resolveFileRef('notes/out.md', root), null);
  const written = put('sub/notes/out.md');
  assert.equal(await resolveFileRef('notes/out.md', root), written);
});

test('POSIX file:// URIs, spaces, ~/ paths, missing leading slash, project-prefixed paths and out/ files resolve', async () => {
  clearFileListCache();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'file-links space '));
  const root = path.join(base, 'Fingerprint Reader Linux');
  const html = path.join(root, 'pressmatch-gui', 'prototypes', 'oled-fillet.html');
  const outImg = path.join(root, 'out', 'v2-ready-full.png');
  fs.mkdirSync(path.dirname(html), { recursive: true });
  fs.mkdirSync(path.dirname(outImg), { recursive: true });
  fs.writeFileSync(html, '<h1>OLED</h1>');
  fs.writeFileSync(outImg, 'png');
  try {
    const posixUrl = 'file://' + encodeURI(html.split(path.sep).join('/').replace(/^(?!\/)/, '/'));
    assert.equal(await resolveFileRef(posixUrl, root), html, 'standard file:///path URI with spaces');
    assert.equal(await resolveFileRef(posixUrl.replace('file://', 'file://localhost'), root), html, 'file://localhost/path URI');
    assert.equal(await resolveFileRef(`${posixUrl}#L10-L20`, root), html, 'strips #L line range');
    // Missing leading slash (e.g. "home/alex/dev/Fingerprint Reader Linux/...") recovers on POSIX and via root-prefix stripping.
    const noLeadingSlash = html.split(path.sep).join('/').replace(/^\//, '');
    assert.equal(await resolveFileRef(noLeadingSlash, root), html, 'recovers path missing leading slash');
    assert.equal(await resolveFileRef('Fingerprint Reader Linux/pressmatch-gui/prototypes/oled-fillet.html', root), html, 'strips overlapping project folder prefix');
    assert.equal(await resolveFileRef('oled-fillet.html', root), html, 'bare HTML filename resolves inside project');
    assert.equal(await resolveFileRef('v2-ready-full.png', root), outImg, 'bare image filename inside out/ resolves via fallback walk');
    if (process.platform !== 'win32') {
      const homeFile = path.relative(os.homedir(), html);
      if (!homeFile.startsWith('..') && !path.isAbsolute(homeFile)) {
        assert.equal(await resolveFileRef('~/' + homeFile, root), html, '~/ home path resolves');
      }
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('fallbackRefs resolves folder-scoped candidates in order and handles symlinked folders', async () => {
  const { root, put } = project();
  const manual = put('OptiAim_B_Brille_V21_SolidCraft/OptiAim_V21_Assembly_Manual.pdf');
  const partsFile = put('OptiAim_B_Brille_V21_SolidCraft/Manual_Renders/parts/lens.png');
  const srcFile = put('OptiAim_B_Brille_V21_SolidCraft/src/build.py');
  const rootReadme = put('README.md');
  assert.equal(
    await resolveFileRef('OptiAim_B_Brille_V21_SolidCraft/OptiAim_V21_Assembly_Manual.pdf', root, { fallbackRefs: ['OptiAim_V21_Assembly_Manual.pdf'] }),
    manual,
  );
  // Scoped folder misses for root-level file -> falls back cleanly to bare README.md
  assert.equal(
    await resolveFileRef('OptiAim_B_Brille_V21_SolidCraft/README.md', root, { fallbackRefs: ['README.md'] }),
    rootReadme,
  );
  // Nested inline folder candidate misses for src/, second fallback under parent folder hits!
  assert.equal(
    await resolveFileRef('OptiAim_B_Brille_V21_SolidCraft/Manual_Renders/src/', root, { fallbackRefs: ['OptiAim_B_Brille_V21_SolidCraft/src/', 'src/'] }),
    path.dirname(srcFile),
  );
  assert.equal(
    await resolveFileRef('OptiAim_B_Brille_V21_SolidCraft/Manual_Renders/parts/', root, { fallbackRefs: ['OptiAim_B_Brille_V21_SolidCraft/parts/', 'parts/'] }),
    path.dirname(partsFile),
  );
  if (process.platform !== 'win32') {
    const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-links-sym-'));
    try {
      const targetPdf = path.join(extDir, 'Symlinked_Manual.pdf');
      fs.writeFileSync(targetPdf, '%PDF-1.4\n');
      fs.symlinkSync(extDir, path.join(root, 'LinkedFolder'));
      clearFileListCache();
      assert.equal(await resolveFileRef('Symlinked_Manual.pdf', root), path.join(root, 'LinkedFolder', 'Symlinked_Manual.pdf'));
    } finally {
      fs.rmSync(extDir, { recursive: true, force: true });
    }
  }
});
