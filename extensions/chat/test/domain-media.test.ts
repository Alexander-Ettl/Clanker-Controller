'use strict';

(() => {
const assert = require('node:assert/strict');
const test = require('node:test');
const blenderPreview = require('../lib/blender-preview.ts');

test('blender-preview normalizes styles, quality, aspect ratio, and camera framing', () => {
  const blendDef = blenderPreview.normalizeRenderOptions('/tmp/hero.blend', {});
  assert.equal(blendDef.isBlend, true);
  assert.equal(blendDef.style, 'scene');
  assert.equal(blendDef.quality, 'draft');
  assert.equal(blendDef.samples, 24);
  assert.equal(blendDef.width, 768);

  const glbDef = blenderPreview.normalizeRenderOptions('/tmp/part.glb', { style: 'scene', quality: 'editorial', aspect: 0.75, camera: { azimuthDeg: 42.34, elevationDeg: 18.7, zoom: 1.5 } });
  assert.equal(glbDef.isBlend, false);
  assert.equal(glbDef.style, 'daylight_editorial', 'non-.blend files fall back from scene to daylight_editorial');
  assert.equal(glbDef.samples, 64);
  assert.equal(glbDef.height, 1200);
  assert.equal(glbDef.width, 900);
  assert.equal(glbDef.azimuthDeg, 42.3);
  assert.equal(glbDef.elevationDeg, 18.7);
  assert.ok(glbDef.margin < 1.0, 'higher zoom reduces framing margin');

  const clamped = blenderPreview.normalizeRenderOptions('/tmp/part.stl', { style: 'obsidian_macro', camera: { elevationDeg: 140, zoom: 99 } });
  assert.equal(clamped.style, 'obsidian_macro');
  assert.equal(clamped.elevationDeg, 85);
  assert.ok(clamped.margin >= 0.45);
});

test('blender-preview exposes supported 3D extensions including .blend', () => {
  for (const ext of ['.blend', '.glb', '.gltf', '.stl', '.obj', '.ply', '.fbx', '.usd']) {
    assert.ok(blenderPreview.BLENDER_RENDER_EXTS.has(ext), `${ext} supported`);
  }
  assert.ok(blenderPreview.candidateBlenderBinaries().length >= 1);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createCadLiveTracker,
  detectCadActivityStart,
  detectCadArtifact,
} = require('../lib/cad-live-preview.ts');

test('detectCadActivityStart identifies Blender, SolidCraft, build123d, and CAD scripts without hijacking image gen', () => {
  const tracker = createCadLiveTracker();

  const sc = detectCadActivityStart({ name: 'mcp__solidcraft__batch', toolId: 't1' }, tracker);
  assert.deepEqual(sc, { active: true, engine: 'solidcraft', stepLabel: 'SolidCraft batch', targetFile: '' });

  const bl = detectCadActivityStart({ name: 'bash', command: 'blender -b --python make_dial.py', toolId: 't2' }, tracker);
  assert.deepEqual(bl, { active: true, engine: 'blender', stepLabel: 'Running Blender', targetFile: '' });

  const b123 = detectCadActivityStart({ name: 'mcp__build123d__execute', toolId: 't3' }, tracker);
  assert.deepEqual(b123, { active: true, engine: 'build123d', stepLabel: 'build123d build', targetFile: '' });

  // Must NEVER hijack image generation tools
  assert.equal(detectCadActivityStart({ name: 'generate_image', command: 'draw a cat', toolId: 'ig1' }, tracker), null);
  assert.equal(detectCadActivityStart({ name: 'bash', command: 'python3 scripts/image_gen.py --prompt "studio"', toolId: 'ig2' }, tracker), null);
  assert.equal(detectCadActivityStart({ name: 'bash', command: 'gflow generate "desk lamp"', toolId: 'ig3' }, tracker), null);
});

test('detectCadActivityStart ignores non-CAD shell commands and test suites that merely mention blender or CAD names', () => {
  const falsePositives = [
    { name: 'bash', command: 'export PATH="$HOME/.nvm/versions/node/v24.22.3/bin:$PATH" && cd /home/user/dev/Clanker-Controller && for f in extensions/chat/test/blender-preview-ui.mjs extensions/chat/test/cad-preview-ui.mjs; do node "$f"; done' },
    { name: 'bash', command: 'node extensions/chat/test/blender-preview-ui.mjs' },
    { name: 'bash', command: 'node --test extensions/chat/test/domain-media.test.js' },
    { name: 'bash', command: 'rg -n "solidcraft|blender|openscad" extensions/chat/' },
    { name: 'bash', command: 'git diff extensions/chat/lib/blender-preview.js' },
    { name: 'bash', command: 'git commit -m "Fix blender preview detection"' },
    { name: 'bash', command: 'which blender && blender --version' },
    { name: 'bash', command: 'python3 -m pytest tests/test_blender_export.py' },
    { name: 'bash', command: 'python3 -c "print(\'blender scene.blend\')"' },
    { name: 'bash', command: '"/home/user/.clanker/clanker-preview" validate part.stl --json' },
    { name: 'edit_file', file: 'scripts/model_pricing.py' },
    { name: 'edit_file', file: 'tests/test_blender_preview.py' },
  ];
  for (const ev of falsePositives) {
    const tracker = createCadLiveTracker();
    assert.equal(detectCadActivityStart({ ...ev, toolId: 'fp' }, tracker), null, `should ignore: ${ev.command || ev.file}`);
    assert.equal(tracker.hasSession, false);
  }

  assert.equal(
    detectCadActivityStart({ name: 'bash', command: 'xvfb-run -a env DISPLAY=:99 blender -b scene.blend -f 1', toolId: 'r1' }, createCadLiveTracker())?.stepLabel,
    'Rendering in Blender'
  );
  assert.equal(
    detectCadActivityStart({ name: 'bash', command: '& "C:\\Program Files\\Blender Foundation\\Blender 4.3\\blender.exe" -b --python make.py', toolId: 'r2' }, createCadLiveTracker())?.engine,
    'blender'
  );
  assert.equal(
    detectCadActivityStart({ name: 'bash', command: 'python3 scripts/blender_kit.py --render scene.blend', toolId: 'r3' }, createCadLiveTracker())?.stepLabel,
    'Rendering in Blender'
  );
  assert.equal(
    detectCadActivityStart({ name: 'bash', command: 'uv run build_case.py --out case.step', toolId: 'r5' }, createCadLiveTracker())?.stepLabel,
    'Generating 3D model'
  );
});

test('text inside a heredoc is a file being written, not a 3D program being run', () => {
  const source = "cat > cad-analysis.ts <<'EOF'\n// programs\nfreecad: 'z',\nblender -b scene.blend\nEOF\nrg -n x cad-analysis.ts";
  assert.equal(detectCadActivityStart({ name: 'Bash', command: source, toolId: 'h' }, createCadLiveTracker()), null);
  assert.equal(detectCadActivityStart({ name: 'Bash', command: source.replace("<<'EOF'", '<<EOF') + '\nblender -b --python make.py', toolId: 'h' }, createCadLiveTracker())?.engine, 'blender', 'a command after the heredoc still counts');
  assert.equal(detectCadActivityStart({ name: 'Bash', command: "python3 - <<'PY'\nfrom build123d import *\nexport_step(Box(1,1,1), 'out.step')\nPY", toolId: 'h' }, createCadLiveTracker())?.engine, 'build123d');
});

test('only a model written by the step opens a live preview', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker cad fresh-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = Date.now(), old = new Date(at - 60_000);
  const write = (name: string, when: Date | null = null) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'model');
    if (when) fs.utimesSync(file, when, when);
    return file;
  };
  const run = (command: string, output = '', extra = {}, tracker = createCadLiveTracker()) => {
    const event = { name: 'Bash', toolId: 't', command, output, startedAt: at, ...extra };
    detectCadActivityStart(event, tracker);
    return detectCadArtifact(event, tracker, dir)?.filePath;
  };

  const input = write('input.step');
  assert.equal(run('ls -la input.step', 'input.step', { startedAt: at + 60_000 }), undefined, 'listing an existing model');
  assert.equal(run('blender -b input.step --python look.py', '', { startedAt: at + 60_000 }), undefined, 'a program that only reads one');
  fs.rmSync(input);

  const inVar = write('out/case.step');
  assert.equal(run(`D="${dir}/out"; python3 make.py $D/case.step`), inVar, 'path held in a variable');
  fs.rmSync(inVar);

  write('build.py', old);
  fs.writeFileSync(path.join(dir, 'build.py'), 'import cadquery as cq\n');
  const silent = write('_work/parts/lid.stl');
  assert.equal(run('python3 build.py', 'done'), silent, 'a CAD script that never prints its output');
  assert.equal(run(`/bin/bash -lc "cd '${dir}' && python3 build.py"`, 'done'), silent, 'the same script wrapped by Codex');
  fs.rmSync(silent);

  const tracker = createCadLiveTracker();
  assert.equal(run('blender -b --python slow.py', 'moved to background', {}, tracker), undefined);
  const late = write('late.blend');
  assert.equal(run('ls late.blend', 'late.blend', { toolId: 'u', startedAt: at + 30_000 }, tracker), late, 'a background build is shown when its file turns up');
  assert.equal(run('ls late.blend', 'late.blend', { toolId: 'v', startedAt: at + 30_000 }, tracker), undefined, 'and only once');
});

test('static screenshot, sheet and collage commands keep only ordinary shell status', () => {
  const commands = [
    { name: 'bash', command: 'cd project; R=/tmp/shots; "$HOME/.clanker/clanker-preview" render /fixtures/so101.step --mode studio --crop-to-content --out "$R/step.png" >/dev/null 2>&1; echo render=$?; node build-collage.mjs --out docs/collage.png --item "Faster STEP imports|sample|$R/step.png"' },
    { name: 'command_execution', command: 'node --no-warnings "/project/clanker-preview.js" render part.stl --out "shot space.png"' },
    { name: 'shell', command: 'node --import tsx ./clanker-preview.ts sheet part.stl --out shot.png' },
    { name: 'powershell', command: String.raw`& "C:\Users\Test User\.clanker\clanker-preview.cmd" sheet part.stl --out image.png` },
    { name: 'bash', command: 'clanker-preview part.step' },
    { name: 'bash', command: 'clanker-preview validate part.step --screenshot picture.png' },
    { name: 'bash', command: 'node build-collage.mjs --out banner.png --item "Title|notes|part.png"' },
    { name: 'bash', command: 'cad render original.step --out hero.png' },
  ];
  for (const [i, command] of commands.entries()) {
    const tracker = createCadLiveTracker();
    assert.equal(detectCadActivityStart({ ...command, toolId: String(i) }, tracker), null, command.command);
    assert.equal(tracker.activeTools.size, 0);
    assert.equal(tracker.hasSession, false);
  }
  for (const command of [
    'clanker-preview render input.step --out part.png && blender -b --python make_dial.py',
    'cad viewer interactive.step; node build-collage.mjs --out final.png',
    'cad viewer interactive.step',
    'cad export generated.step',
  ]) assert.equal(detectCadActivityStart({ name: 'bash', command }, createCadLiveTracker())?.active, true, command);
});

test('static shell completion only surfaces the final output, never its preexisting input or a pending tool', (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-static-images-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const project = path.join(workspace, 'project');
  fs.mkdirSync(project);
  for (const name of ['input.step', 'intermediate.png', 'wrong.png', 'final collage.png', 'default.png']) {
    fs.writeFileSync(path.join(project, name), 'fixture');
  }
  const tracker = createCadLiveTracker();
  const cmd = {
    name: 'bash',
    toolId: 'collage',
    command: 'cd project; R=. ; "$HOME/.clanker/clanker-preview" render input.step --out "$R/intermediate.png" >/dev/null 2>&1; echo render=$?; node build-collage.mjs --item "Faster STEP imports|notes|wrong.png" --out "final collage.png"',
    output: 'image: wrong.png (640×480, cropped)',
  };
  assert.equal(detectCadActivityStart(cmd, tracker), null);
  const completed = detectCadArtifact(cmd, tracker, workspace);
  assert.equal(completed?.filePath, path.join(project, 'final collage.png'));
  assert.equal(completed?.staticImage, true);
  assert.equal(tracker.lastModelPath, '');
  assert.equal(tracker.hasSession, false);
  assert.equal(tracker.activeTools.size, 0);
  assert.equal(detectCadArtifact(cmd, tracker, workspace), null, 'duplicate output should not add another card');
  assert.equal(detectCadArtifact({ ...cmd, command: cmd.command.replace('final collage', 'missing') }, tracker, workspace), null);
  assert.equal(detectCadArtifact({ ...cmd, error: 'render failed' }, createCadLiveTracker(), workspace), null);
  assert.equal(detectCadArtifact({ ...cmd, startedAt: Date.now() + 5000 }, createCadLiveTracker(), workspace), null);

  for (const command of ['clanker-preview inspect input.step', 'node clanker-preview.js validate input.step --json']) {
    const read = { name: 'shell', command, output: 'input.step' };
    const state = createCadLiveTracker();
    assert.equal(detectCadActivityStart(read, state), null);
    assert.equal(detectCadArtifact(read, state, project), null, 'the existing STEP file is only an input');
    assert.equal(state.hasSession, false);
  }

  const basic = { name: 'shell', command: 'cd project; node clanker-preview.js render input.step --json' };
  const stdout = [
    'image: default.png (640×480, cropped)\nSTEP (3D)',
    JSON.stringify({ ok: true, file: 'input.step', output: 'default.png' }),
  ];
  for (const output of stdout) assert.equal(detectCadArtifact({ ...basic, output }, createCadLiveTracker(), workspace)?.name, 'default.png');
  assert.equal(detectCadArtifact({ ...basic, output: 'only references input.step and wrong.png' }, createCadLiveTracker(), workspace), null);

  const actual = { name: 'bash', toolId: 'live', command: 'cd project; clanker-preview render input.step --out intermediate.png; blender -b --python build_model.py' };
  const old = new Date(Date.now() - 10_000);
  fs.utimesSync(path.join(project, 'input.step'), old, old);
  const mixed = createCadLiveTracker();
  detectCadActivityStart(actual, mixed);
  const mixedImage = detectCadArtifact({ ...actual, output: 'image: intermediate.png (640×480)' }, mixed, workspace);
  assert.equal(mixedImage?.staticImage, true, 'the static output cannot become the live model card image');
  assert.equal(mixedImage?.name, 'intermediate.png');
  assert.equal(mixed.activeTools.size, 0);
  assert.equal(detectCadActivityStart(actual, tracker)?.engine, 'blender');
  const unrelated = { name: 'shell', toolId: 'bad-image', command: 'cd project; node build-collage.mjs --out missing.png', error: true };
  assert.equal(detectCadArtifact(unrelated, tracker, workspace), null);
  assert.equal(tracker.activeTools.has('live'), true);
  fs.writeFileSync(path.join(project, 'model.blend'), 'actual model');
  const live = detectCadArtifact({ ...actual, output: 'Saved model.blend' }, tracker, workspace);
  assert.equal(live?.kind, '3d');
  assert.equal(live?.name, 'model.blend');
  assert.equal(tracker.activeTools.size, 0);
});

test('detectCadArtifact emits live revisions when the same 3D file is overwritten on disk', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-cad-live-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const stlPath = path.join(dir, 'enclosure.stl');
  fs.writeFileSync(stlPath, 'solid v1\nendsolid v1\n');
  const tracker = createCadLiveTracker();

  detectCadActivityStart({ name: 'bash', command: 'python3 build_model.py --out enclosure.stl', toolId: 'run1' }, tracker);
  const rev1 = detectCadArtifact({
    toolId: 'run1',
    name: 'bash',
    command: 'python3 build_model.py --out enclosure.stl',
    output: `Exported ${stlPath}`,
  }, tracker, dir);
  assert.equal(rev1.kind, '3d');
  assert.equal(rev1.name, 'enclosure.stl');
  assert.equal(rev1.ext, 'stl');
  assert.equal(rev1.revision, 1);

  const dup = detectCadArtifact({
    toolId: 'run1b',
    name: 'bash',
    command: 'ls enclosure.stl',
    output: stlPath,
  }, tracker, dir);
  assert.equal(dup, null);

  fs.writeFileSync(stlPath, 'solid v2\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid v2\n');
  const nextMtime = new Date(Date.now() + 3000);
  fs.utimesSync(stlPath, nextMtime, nextMtime);

  detectCadActivityStart({ name: 'bash', command: 'python3 build_model.py --out enclosure.stl', toolId: 'run2' }, tracker);
  const rev2 = detectCadArtifact({
    toolId: 'run2',
    name: 'bash',
    command: 'python3 build_model.py --out enclosure.stl',
    output: 'Saved enclosure.stl',
  }, tracker, dir);
  assert.equal(rev2.kind, '3d');
  assert.equal(rev2.revision, 2);
  assert.equal(rev2.filePath, stlPath);
});

test('detectCadArtifact captures inline MCP screenshots and CAD render images', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-cad-img-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const tracker = createCadLiveTracker();
  assert.equal(detectCadActivityStart({ name: 'mcp__solidcraft__screenshot', toolId: 'sc1' }, tracker), null);
  fs.writeFileSync(path.join(dir, 'unrelated.step'), 'written by another tool');
  const shot = detectCadArtifact({
    toolId: 'sc1',
    name: 'mcp__solidcraft__screenshot',
    images: [{ mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }],
  }, tracker, dir);
  assert.equal(shot.kind, 'image');
  assert.equal(shot.engine, 'solidcraft');
  assert.equal(shot.staticImage, true);
  assert.equal(tracker.hasSession, false);
  assert.equal(tracker.revision, 0);
  fs.unlinkSync(path.join(dir, 'unrelated.step'));
  assert.equal(shot.revision, 1);
  assert.match(shot.imageDataUri, /^data:image\/png;base64,/);

  const heroPng = path.join(dir, 'hero.png');
  fs.writeFileSync(heroPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));
  detectCadActivityStart({ name: 'bash', command: 'blender -b scene.blend --render-output hero.png -f 1', toolId: 'bl1' }, tracker);
  const blShot = detectCadArtifact({
    toolId: 'bl1',
    name: 'bash',
    command: 'blender -b scene.blend --render-output hero.png -f 1',
    output: `Saved: '${heroPng}'`,
  }, tracker, dir);
  assert.equal(blShot.kind, 'image');
  assert.equal(blShot.engine, 'blender');
  assert.equal(blShot.filePath, heroPng);
  assert.equal(blShot.revision, 1);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const cadParsers = require('../webview-src/scripts/cad-parsers.ts');

function pushBox(triList, x0, y0, z0, x1, y1, z1, part = 0) {
  const faces = [
    [[x0, y0, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]],
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    [[x0, y1, z0], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]],
    [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y0, z0], [x0, y1, z1], [x0, y1, z0]],
    [[x1, y0, z0], [x1, y1, z1], [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]],
  ];
  for (const [a, b, c, d, e, f] of faces) {
    triList.push(...a, ...b, ...c, part, ...d, ...e, ...f, part);
  }
}

function pushCylinder(triList, axis, centerU, centerV, lo, hi, r, segs = 32, part = 0) {
  const pt = (u, v, w) => (axis === 'z' ? [u, v, w] : axis === 'y' ? [v, w, u] : [w, u, v]);
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const u0 = centerU + Math.cos(a0) * r, v0 = centerV + Math.sin(a0) * r;
    const u1 = centerU + Math.cos(a1) * r, v1 = centerV + Math.sin(a1) * r;
    triList.push(...pt(centerU, centerV, lo), ...pt(u1, v1, lo), ...pt(u0, v0, lo), part);
    triList.push(...pt(centerU, centerV, hi), ...pt(u0, v0, hi), ...pt(u1, v1, hi), part);
    triList.push(...pt(u0, v0, lo), ...pt(u1, v1, lo), ...pt(u1, v1, hi), part);
    triList.push(...pt(u0, v0, lo), ...pt(u1, v1, hi), ...pt(u0, v0, hi), part);
  }
}

function makeBinaryStl(headerText) {
  const buf = new Uint8Array(84 + 50);
  const hdr = new TextEncoder().encode(headerText);
  buf.set(hdr.subarray(0, 80), 0);
  const dv = new DataView(buf.buffer);
  dv.setUint32(80, 1, true);
  dv.setFloat32(84 + 12, 0, true); dv.setFloat32(84 + 16, 0, true); dv.setFloat32(84 + 20, 0, true);
  dv.setFloat32(84 + 24, 10, true); dv.setFloat32(84 + 28, 0, true); dv.setFloat32(84 + 32, 0, true);
  dv.setFloat32(84 + 36, 0, true); dv.setFloat32(84 + 40, 10, true); dv.setFloat32(84 + 44, 0, true);
  return buf;
}

test('detectSourceProgram extracts creators from STL, OBJ, PLY, STEP, IGES, 3MF, and GLB', () => {
  const stlStep = cadParsers.parseSTL(makeBinaryStl('Exported by Stepcraft CAM v2.1'), 'part.stl');
  assert.equal(stlStep.sourceProgram?.id, 'stepcraft');
  assert.equal(stlStep.sourceProgram?.label, 'Stepcraft');

  const stlSc = cadParsers.parseSTL(makeBinaryStl('Generated by SolidCraft 1.4'), 'bracket.stl');
  assert.equal(stlSc.sourceProgram?.id, 'solidcraft');
  assert.equal(stlSc.sourceProgram?.label, 'SolidCraft');

  const objBlender = cadParsers.parseOBJ('# Blender 4.3.0\nv 0 0 0\nv 10 0 0\nv 0 10 0\nf 1 2 3\n', 'scene.obj');
  assert.equal(objBlender.sourceProgram?.id, 'blender');

  const objSw = cadParsers.parseOBJ('# Exported from SOLIDWORKS 2025\nv 0 0 0\nv 10 0 0\nv 0 10 0\nf 1 2 3\n', 'housing.obj');
  assert.equal(objSw.sourceProgram?.id, 'solidworks');
  assert.equal(objSw.sourceProgram?.defaultUpAxis, 'y');

  const ply = cadParsers.parsePLY([
    'ply',
    'format ascii 1.0',
    'comment Created by Blender 4.2',
    'element vertex 3',
    'property float x',
    'property float y',
    'property float z',
    'element face 1',
    'property list uchar int vertex_indices',
    'end_header',
    '0 0 0', '10 0 0', '0 10 0',
    '3 0 1 2',
  ].join('\n'), 'mesh.ply');
  assert.equal(ply.sourceProgram?.id, 'blender');

  const stepHints = cadParsers.extractStepProgramHints([
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('STEP AP214'),'2;1');",
    "FILE_NAME('part.step','2026-01-01',('Alex'),('Lab'),'FreeCAD 1.0','Open CASCADE STEP processor','');",
    'ENDSEC;',
    'DATA;',
  ].join('\n'));
  const stepProg = cadParsers.detectSourceProgram(stepHints, { name: 'part.step', format: 'STEP' });
  assert.equal(stepProg?.id, 'freecad', 'FreeCAD takes precedence over generic Open CASCADE');

  const igesLine = '1H,,1H;,12Hbracket.iges,11Hout.iges,10HSolidWorks,12Htranslator;'.padEnd(72, ' ') + 'G      1';
  const igesProg = cadParsers.detectSourceProgram(cadParsers.extractIgesProgramHints(igesLine), { name: 'bracket.iges', format: 'IGES' });
  assert.equal(igesProg?.id, 'solidworks');

  const xml3mf = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
    '  <metadata name="Application">BambuStudio-01.10.01.50</metadata>',
    '  <resources><object id="1" type="model"><mesh>',
    '    <vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices>',
    '    <triangles><triangle v1="0" v2="1" v3="2"/></triangles>',
    '  </mesh></object></resources>',
    '  <build><item objectid="1"/></build>',
    '</model>',
  ].join('\n');
  const mf = cadParsers.parse3MF(xml3mf, 'plate.3mf');
  assert.equal(mf.sourceProgram?.id, 'bambu-studio');
  assert.equal(mf.sourceProgram?.label, 'Bambu Studio');

  // GLTF asset.generator (Blender preview -> Z-up because parseGLTF pre-rotates Y-up to Z-up)
  const gltfJson = JSON.stringify({
    asset: { version: '2.0', generator: 'ClankerController-BlenderPreview' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    buffers: [{ uri: `data:application/octet-stream;base64,${Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]).buffer).toString('base64')}`, byteLength: 36 }],
  });
  const gltf = cadParsers.parseGLTF(gltfJson, 'studio.blend');
  assert.equal(gltf.sourceProgram?.id, 'blender');
  assert.equal(gltf.sourceProgram?.defaultUpAxis, 'z');
});

test('detectAutoOrientation identifies Z-up, Y-up, and X-up across plates, enclosures, tall cylinders, and assemblies', () => {
  for (const [axis, box] of [
    ['z', [-50, -30, 0, 50, 30, 4]],
    ['y', [-50, 0, -30, 50, 4, 30]],
    ['x', [0, -50, -30, 4, 50, 30]],
  ]) {
    const tris = [];
    pushBox(tris, ...box, 0);
    const scene = cadParsers.finalizeScene({ mode: '3d', format: 'STL', parts: [{ name: 'Plate' }], triList: tris });
    const res = cadParsers.detectAutoOrientation(scene);
    assert.equal(res.upAxis, axis, `plate should auto-orient to ${axis}, got ${JSON.stringify(res)}`);
    assert.ok(res.confidence > 0.25);
  }

  const zEncTris = [];
  pushBox(zEncTris, -42, -52, 0, 42, 52, 16, 0);
  pushCylinder(zEncTris, 'z', 0, -10, 16, 31, 24, 32, 1);
  const zEnc = cadParsers.finalizeScene({ mode: '3d', format: 'STL', parts: [{ name: 'Chassis' }, { name: 'Dial' }], triList: zEncTris });
  assert.equal(cadParsers.detectAutoOrientation(zEnc).upAxis, 'z');

  const yEncTris = [];
  pushBox(yEncTris, -42, 0, -52, 42, 16, 52, 0);
  pushCylinder(yEncTris, 'y', -10, 0, 16, 31, 24, 32, 1);
  const yEnc = cadParsers.finalizeScene({ mode: '3d', format: 'STL', parts: [{ name: 'Chassis' }, { name: 'Dial' }], triList: yEncTris });
  assert.equal(cadParsers.detectAutoOrientation(yEnc).upAxis, 'y');

  for (const axis of ['z', 'y', 'x']) {
    const tris = [];
    pushCylinder(tris, axis, 0, 0, 0, 180, 30, 36, 0);
    pushCylinder(tris, axis, 0, 0, 180, 220, 11, 24, 0);
    const scene = cadParsers.finalizeScene({ mode: '3d', format: 'STL', parts: [{ name: 'Bottle' }], triList: tris });
    const res = cadParsers.detectAutoOrientation(scene);
    assert.equal(res.upAxis, axis, `tall bottle along ${axis} must stay upright, got ${JSON.stringify(res)}`);
  }

  const plateTris = [];
  const plateParts = [];
  const offsets = [[-80, -60], [0, -60], [80, -60], [-40, 50], [50, 50]];
  offsets.forEach(([ox, oz], idx) => {
    plateParts.push({ name: `Part ${idx + 1}` });
    pushBox(plateTris, ox - 12, 0, oz - 12, ox + 12, 22 + idx * 4, oz + 12, idx);
  });
  const yPlate = cadParsers.finalizeScene({ mode: '3d', format: '3MF', parts: plateParts, triList: plateTris });
  const plateRes = cadParsers.detectAutoOrientation(yPlate);
  assert.equal(plateRes.upAxis, 'y', `multi-part Y-up print plate should detect Y, got ${JSON.stringify(plateRes)}`);
  assert.ok(plateRes.confidence > 0.4);

  // 5. Completely symmetric centered cube [-10..10]^3 falls back cleanly with confidence 0
  const cubeTris = [];
  pushBox(cubeTris, -10, -10, -10, 10, 10, 10, 0);
  const cube = cadParsers.finalizeScene({ mode: '3d', format: 'STL', parts: [{ name: 'Cube' }], triList: cubeTris });
  const cubeRes = cadParsers.detectAutoOrientation(cube, { defaultUpAxis: 'z', programDefaultUpAxis: 'y' });
  assert.equal(cubeRes.confidence, 0);
  assert.equal(cubeRes.upAxis, 'y');
});

test('resolveSceneOrientation prioritizes user overrides, then 50+ program library defaults, then geometry auto-orient', () => {
  const yPlateTris = [];
  pushBox(yPlateTris, -50, 0, -30, 50, 6, 30, 0);
  const blenderScene = cadParsers.finalizeScene({
    mode: '3d',
    format: 'STL',
    parts: [{ name: 'Model' }],
    triList: yPlateTris,
    sourceProgram: { id: 'blender', label: 'Blender', defaultUpAxis: 'z' },
  });

  const saved = cadParsers.resolveSceneOrientation(blenderScene, {
    programOrientations: { blender: { upAxis: 'y', yaw: 1.25, pitch: 0.42, label: 'Blender' } },
    defaultUpAxis: 'x',
    autoOrient: true,
  });
  assert.equal(saved.source, 'program-saved');
  assert.equal(saved.upAxis, 'y');
  assert.equal(saved.yaw, 1.25);
  assert.equal(saved.pitch, 0.42);

  const libDefault = cadParsers.resolveSceneOrientation(blenderScene, {
    programOrientations: { stepcraft: { upAxis: 'x', label: 'Stepcraft' } },
    defaultUpAxis: 'x',
    autoOrient: true,
  });
  assert.equal(libDefault.source, 'program-default');
  assert.equal(libDefault.upAxis, 'z');

  // 3. Unknown source program falls back to algorithmic geometry auto-orientation
  const unknownScene = cadParsers.finalizeScene({ mode: '3d', format: 'STL', parts: [{ name: 'Part' }], triList: yPlateTris });
  const autoFallback = cadParsers.resolveSceneOrientation(unknownScene, {
    programOrientations: {},
    defaultUpAxis: 'z',
    autoOrient: true,
  });
  assert.equal(autoFallback.source, 'auto');
  assert.equal(autoFallback.upAxis, 'y');

  const hinted = cadParsers.resolveSceneOrientation(unknownScene, {
    programOrientations: { solidcraft: { upAxis: 'x', label: 'SolidCraft' } },
    sourceHint: 'solidcraft',
    autoOrient: true,
  });
  assert.equal(hinted.source, 'program-saved');
  assert.equal(hinted.upAxis, 'x');
  assert.equal(hinted.program?.id, 'solidcraft');

  // 5. With autoOrient disabled and unknown program, falls back to global default
  const manual = cadParsers.resolveSceneOrientation(unknownScene, {
    programOrientations: {},
    defaultUpAxis: 'x',
    autoOrient: false,
  });
  assert.equal(manual.source, 'global-default');
  assert.equal(manual.upAxis, 'x');
});

test('CAD program orientation library ships 50+ doc-verified 2026 standards with format-aware defaults and local CLI detection', () => {
  const catalog = cadParsers.listCadProgramDefaults();
  assert.ok(catalog.length >= 50, `expected >= 50 programs, got ${catalog.length}`);
  const byId = new Map(catalog.map((p) => [p.id, p]));
  assert.equal(byId.size, catalog.length, 'every program id must be unique');
  for (const p of catalog) {
    assert.ok(['x', 'y', 'z'].includes(p.defaultUpAxis), `invalid axis for ${p.id}`);
    assert.ok(p.label && p.category, `missing label/category for ${p.id}`);
  }

  const expected = {
    blender: 'z',
    solidcraft: 'z',
    solidworks: 'y',
    fusion: 'z',
    freecad: 'z',
    onshape: 'z',
    inventor: 'y',
    creo: 'y',
    catia: 'z',
    'siemens-nx': 'z',
    'solid-edge': 'y',
    rhino: 'z',
    autocad: 'z',
    openscad: 'z',
    plasticity: 'z',
    shapr3d: 'z',
    'bambu-studio': 'z',
    prusaslicer: 'z',
    orcaslicer: 'z',
    cura: 'z',
    revit: 'z',
    archicad: 'z',
    vectorworks: 'z',
    'chief-architect': 'z',
    maya: 'y',
    '3dsmax': 'z',
    cinema4d: 'y',
    houdini: 'y',
    zbrush: 'y',
    blockbench: 'y',
    unity: 'y',
    unreal: 'z',
    godot: 'y',
    kicad: 'z',
    altium: 'z',
  };
  for (const [id, axis] of Object.entries(expected)) {
    assert.equal(byId.get(id)?.defaultUpAxis, axis, `${id} should default to ${axis}-up`);
  }

  assert.equal(cadParsers.detectSourceProgram('# Blender 5.0.1', { name: 'part.obj', format: 'OBJ' })?.defaultUpAxis, 'y');
  assert.equal(cadParsers.detectSourceProgram('Blender', { name: 'part.stl', format: 'STL' })?.defaultUpAxis, 'z');
  assert.equal(cadParsers.detectSourceProgram('Khronos glTF Blender', { name: 'part.glb', format: 'GLB' })?.defaultUpAxis, 'z');
  assert.equal(cadParsers.detectSourceProgram('SolidCraft', { name: 'box.obj', format: 'OBJ' })?.defaultUpAxis, 'z');

  const { detectInstalledCadPrograms } = require('../lib/cad-programs.ts');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tmpBin = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-cad-progs-'));
  try {
    fs.writeFileSync(path.join(tmpBin, 'solidcraft-cli'), '#!/bin/sh\n');
    fs.writeFileSync(path.join(tmpBin, 'bambu-studio'), '#!/bin/sh\n');
    const found = detectInstalledCadPrograms({
      platform: process.platform,
      env: { PATH: tmpBin },
      homeDir: tmpBin,
    });
    const ids = new Set(found.map((p) => p.id));
    assert.equal(ids.has('solidcraft'), true);
    assert.equal(ids.has('bambu-studio'), true);
  } finally {
    fs.rmSync(tmpBin, { recursive: true, force: true });
  }
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { targetsAt, toTsv } = require('../webview-src/scripts/copy-targets.ts');

function node(text, ancestors = {}, extra = {}) {
  const self = { textContent: text, innerText: text, dataset: {}, getAttribute: (name) => extra[name] ?? null, querySelector: () => null, ...extra };
  self.closest = (selector) => {
    for (const [key, value] of Object.entries({ ...ancestors, [selector]: ancestors[selector] })) if (value && selector.split(',').map((part) => part.trim()).includes(key)) return value;
    return null;
  };
  return self;
}
const labels = (entries) => entries.map((entry) => entry.label);

test('a table becomes tab-separated lines that paste as a grid', () => {
  assert.equal(toTsv([['Tool', 'Cost'], ['Claude', '5\n6']]), 'Tool\tCost\nClaude\t5 6');
});

test('a selection under the pointer comes first and carries the Ctrl+C hint', () => {
  const entries = targetsAt(node('x'), { selection: 'chosen words' });
  assert.deepEqual(labels(entries), ['Copy']);
  assert.equal(entries[0].text, 'chosen words');
  assert.equal(entries[0].hint, 'Ctrl+C');
});

test('a file badge offers open, reveal in file manager, path, file and name, and nothing about the surrounding text', () => {
  const badge = node('main.js', {}, {});
  badge.dataset = { path: 'media/main.js', line: '12' };
  const entries = targetsAt(node('main.js', { '.file-badge': badge, '.msg': node('whole message') }), { revealLabel: 'Reveal in Dolphin' });
  assert.deepEqual(labels(entries), ['Answer', 'Open', 'Reveal in Dolphin', 'Copy path', 'Copy file', 'Copy name']);
  assert.deepEqual({ ...entries[0], mediaKind: undefined }, { kind: 'answerPreview', label: 'Answer', path: 'media/main.js', name: 'main.js', mediaKind: undefined, ext: 'js', line: 12 });
  assert.equal(entries[1].line, 12);
  assert.equal(entries[2].kind, 'revealFile');
  assert.equal(entries[2].path, 'media/main.js');
  assert.equal(entries[5].text, 'main.js');
  assert.deepEqual(labels(targetsAt(node('main.js', { '.file-badge': badge, '.msg': node('whole message') }), { selection: 'main', revealLabel: 'Reveal in Dolphin' })).filter((l) => l === 'Answer'), ['Answer']);
});

test('a link in a message can be answered with its words and address', () => {
  const link = node('the docs', {}, { href: 'https://example.com/docs' });
  const entries = targetsAt(node('the docs', { 'a[href]': link, '.msg': node('whole message') }));
  assert.deepEqual(labels(entries), ['Answer', 'Copy link', 'Open link', 'Copy link text']);
  assert.equal(entries[0].text, 'the docs (https://example.com/docs)');
});

test('approval, question and notice cards in the chat can be answered; a toast only copies', () => {
  const card = node('Allow npm test?', { '.turn': node('turn') });
  const entries = targetsAt(node('Allow', { '.approval-card': card }));
  assert.deepEqual(labels(entries), ['Answer', 'Copy']);
  assert.equal(entries[0].text, 'Allow npm test?');
  const toast = node('Copied.', {});
  toast.closest = (selector) => (selector.includes('.toast') ? toast : null);
  assert.deepEqual(labels(targetsAt(node('Copied.', { '.toast': toast }))), ['Copy']);
});

test('a folder badge and tool-card file rows also offer reveal in the OS file manager', () => {
  const folder = node('docs/', {}, {});
  folder.dataset = { path: 'docs/', dir: '1' };
  const folderEntries = targetsAt(node('docs/', { '.file-badge': folder }), { revealLabel: 'Reveal in Explorer' });
  assert.deepEqual(labels(folderEntries), ['Open folder', 'Reveal in Explorer', 'Copy path', 'Copy name']);
  assert.equal(folderEntries[1].kind, 'revealFile');

  const toolItem = node('Makefile', {}, {});
  toolItem.dataset = { path: 'pressmatch-gui/hud-c/Makefile' };
  const toolEntries = targetsAt(node('Makefile', { '.tv-item[data-path]': toolItem }), { revealLabel: 'Reveal in Finder' });
  assert.deepEqual(labels(toolEntries), ['Open', 'Reveal in Finder', 'Copy path', 'Copy file', 'Copy name']);
});

test('a link offers its address, opening it and its text; an email address drops mailto:', () => {
  const link = node('the docs', {}, { href: 'https://example.com/docs' });
  assert.deepEqual(labels(targetsAt(node('the docs', { 'a[href]': link }))), ['Copy link', 'Open link', 'Copy link text']);
  const url = 'mailto:team%2Bfeedback@example.org?subject=Hello';
  const mail = node('write to me', {}, { dataset: { externalUrl: url } });
  const entries = targetsAt(node('x', { 'a[data-external-url]': mail }));
  assert.deepEqual(labels(entries), ['Copy email address', 'Compose email', 'Copy link text']);
  assert.equal(entries[0].text, 'team+feedback@example.org');
  assert.equal(entries[1].url, url);
});

test('a code block inside a message offers Answer, Copy code, and Copy message, with CRLF folded to LF', () => {
  const pre = node('a();\r\nb();\n');
  const block = node('', {}, {});
  block.querySelector = () => pre;
  const message = node('', {}, {});
  message.dataset = { raw: 'intro\n\n```js\na();\n```' };
  const entries = targetsAt(node('a', { '.code-block': block, pre, '.msg': message }));
  assert.deepEqual(labels(entries), ['Answer', 'Copy code', 'Copy message']);
  assert.equal(entries[0].kind, 'answer');
  assert.equal(entries[0].text, 'a();\nb();');
  assert.equal(entries[1].text, 'a();\nb();');
});

test('a paragraph that is the whole message offers Answer and Copy message', () => {
  const paragraph = node('hello there', {}, {});
  const body = node('hello there');
  const message = node('hello there');
  message.dataset = { raw: 'hello there' };
  const entries = targetsAt(node('hello', { p: paragraph, '.msg-body, .msg-user-text': body, '.msg': message }));
  assert.deepEqual(labels(entries), ['Answer', 'Copy message']);
  assert.equal(entries[0].kind, 'answer');
  assert.equal(entries[0].text, 'hello there');
});

test('highlighting text in a message puts Answer first, and raster chat images offer Mark up & answer', () => {
  const message = node('full wall of text', {}, { dataset: { agent: 'gemini' } });
  const selEntries = targetsAt(node('wall', { '.msg': message }), { selection: 'key phrase' });
  assert.deepEqual(labels(selEntries), ['Answer', 'Copy']);
  assert.equal(selEntries[0].kind, 'answer');
  assert.equal(selEntries[0].text, 'key phrase');
  assert.equal(selEntries[0].source, 'Gemini');

  const imgCard = node('', {}, {});
  imgCard.dataset = { path: 'out/hero.png', ext: 'png', label: 'hero.png' };
  imgCard.closest = (sel) => (sel.includes('.chat-image-card') ? imgCard : null);
  const imgEntries = targetsAt(node('img', { '.chat-image-card[data-path]': imgCard }), { revealLabel: 'Reveal in Dolphin' });
  assert.equal(imgEntries[0].kind, 'answerPreview');
  assert.equal(imgEntries[0].label, 'Answer');
  assert.equal(imgEntries[0].path, 'out/hero.png');
  assert.equal(imgEntries[1].kind, 'markupImage');
  assert.equal(imgEntries[1].label, 'Mark up & answer');
  assert.equal(imgEntries[1].path, 'out/hero.png');

  const cadCard = node('', {}, {});
  cadCard.dataset = { path: 'cad/takt-r1-enclosure-rev2.step', ext: 'step', label: 'takt-r1-enclosure-rev2.step', mediaKind: 'cad' };
  cadCard.closest = (sel) => (sel.includes('.chat-media-card') ? cadCard : null);
  const cadEntries = targetsAt(node('cad', { '.chat-media-card[data-path]': cadCard }), { revealLabel: 'Reveal in Dolphin' });
  assert.equal(cadEntries[0].kind, 'answerPreview');
  assert.equal(cadEntries[0].label, 'Answer');
  assert.equal(cadEntries[0].path, 'cad/takt-r1-enclosure-rev2.step');
  assert.equal(cadEntries[0].mediaKind, 'cad');
  assert.equal(cadEntries[1].kind, 'openFile');
});

test('typing fields and empty space offer nothing, so the native menu or none shows', () => {
  assert.deepEqual(targetsAt(node('x', { 'input, textarea, select, [contenteditable=""], [contenteditable="true"]': node('x') })), []);
  assert.deepEqual(targetsAt(node('')), []);
});

test('right-clicking a thought fold offers Answer first and Copy thought', () => {
  const body = node('Checking toolbar icons carefully.');
  const thought = node('Thought', {}, {});
  thought.querySelector = (sel) => (sel === '.thought-body' ? body : null);
  const turn = node('', {}, {});
  turn.querySelector = (sel) => (sel.includes('.msg-agent-label') ? node('Gemini 4 Neon High · 12:10') : null);
  const entries = targetsAt(node('Checking', { '.thought-fold': thought, '.turn': turn }));
  assert.deepEqual(labels(entries), ['Answer', 'Copy thought', 'Expand']);
  assert.equal(entries[0].kind, 'answer');
  assert.equal(entries[0].quoteKind, 'thought');
  assert.equal(entries[0].source, 'Gemini 4 Neon High · Thought');
  assert.equal(entries[0].text, 'Checking toolbar icons carefully.');
});

test('right-clicking an edited tool card puts Answer first ahead of file actions', () => {
  const card = node('Edit style.css', {}, { dataset: { path: 'ai-chat-panel/media/style.css' } });
  const summary = node('Edit style.css');
  const entries = targetsAt(node('style.css', { '.tool-card': card, '.tool-card[data-path]': card, summary }), { revealLabel: 'Reveal in Dolphin' });
  assert.equal(entries[0].kind, 'answerTool');
  assert.equal(entries[0].label, 'Answer');
  assert.equal(entries[0].card, card);
  assert.deepEqual(labels(entries), ['Answer', 'Open', 'Reveal in Dolphin', 'Copy path', 'Copy file', 'Copy name']);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDropZone, QUIET_MS } = require('../webview-src/scripts/drop-zone.ts');

function setup() {
  const listeners = { doc: {}, win: {} };
  const target = (key) => ({ addEventListener: (name, fn) => { (listeners[key][name] ||= []).push(fn); } });
  const doc = { ...target('doc'), visibilityState: 'visible' };
  const win = { ...target('win'), innerWidth: 400, innerHeight: 800 };
  let now = 0;
  const timers = new Map();
  let nextId = 1;
  const states = [];
  const drops = [];
  const zone = createDropZone({
    doc, win,
    setActive: (on) => states.push(on),
    onDrop: (event) => drops.push(event),
    schedule: (fn, ms) => { timers.set(nextId, { fn, at: now + ms }); return nextId++; },
    cancel: (id) => timers.delete(id),
  });
  const fire = (key, name, event = {}) => (listeners[key][name] || []).forEach((fn) => fn({ preventDefault() {}, ...event }));
  const advance = (ms) => {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); }
  };
  const files = { dataTransfer: { types: ['Files'] } };
  return { zone, fire, advance, states, drops, files, doc };
}

test('a file drag shows the overlay and a drop ends it', () => {
  const { zone, fire, states, drops, files } = setup();
  fire('doc', 'dragenter', files);
  assert.equal(zone.isActive(), true);
  fire('doc', 'drop', files);
  assert.equal(zone.isActive(), false);
  assert.equal(drops.length, 1);
  assert.deepEqual(states, [true, false]);
});

test('the overlay clears when the drag goes quiet (Shift released, IDE took the drag)', () => {
  const { zone, fire, advance, files } = setup();
  fire('doc', 'dragenter', files);
  advance(QUIET_MS - 1);
  fire('doc', 'dragover', files);
  advance(QUIET_MS - 1);
  assert.equal(zone.isActive(), true);
  advance(2);
  assert.equal(zone.isActive(), false);
});

test('Escape, an ordinary mouse move, blur and a hidden tab each end a stuck overlay', () => {
  for (const end of [
    (s) => s.fire('doc', 'keydown', { key: 'Escape' }),
    (s) => s.fire('doc', 'pointermove'),
    (s) => s.fire('doc', 'dragend'),
    (s) => s.fire('win', 'blur'),
    (s) => { s.doc.visibilityState = 'hidden'; s.fire('doc', 'visibilitychange'); },
  ]) {
    const s = setup();
    s.fire('doc', 'dragenter', s.files);
    end(s);
    assert.equal(s.zone.isActive(), false);
  }
});

test('other keys do not flicker the overlay; leaving the window edge ends it, crossing children does not', () => {
  const s = setup();
  s.fire('doc', 'dragenter', s.files);
  s.fire('doc', 'keydown', { key: 'Shift' });
  s.fire('doc', 'dragleave', { clientX: 120, clientY: 300 });
  assert.equal(s.zone.isActive(), true);
  s.fire('doc', 'dragleave', { clientX: 0, clientY: 300 });
  assert.equal(s.zone.isActive(), false);
});

test('drags that are not files or URIs are left alone', () => {
  const s = setup();
  let prevented = false;
  const text = { dataTransfer: { types: ['text/plain'] }, preventDefault() { prevented = true; } };
  s.fire('doc', 'dragenter', text);
  s.fire('doc', 'dragover', text);
  s.fire('doc', 'drop', text);
  assert.equal(s.zone.isActive(), false);
  assert.equal(prevented, false);
  assert.equal(s.drops.length, 0);
});

test('Explorer URI drags count as attachment drags', () => {
  const s = setup();
  s.fire('doc', 'dragenter', { dataTransfer: { types: ['application/vnd.code.uri-list'] } });
  assert.equal(s.zone.isActive(), true);
});

const dt = (data, files = []) => ({ files, getData: (type) => data[type] || '' });

test('a multi-file Explorer drag yields every file, whichever list carries it', () => {
  const { droppedUris } = require('../webview-src/scripts/drop-zone.ts');
  const a = 'file:///c%3A/p/a.js';
  const b = 'file:///c%3A/p/b.js';
  assert.deepEqual(droppedUris(dt({ 'application/vnd.code.uri-list': `${a}\r\n${b}\r\n` })), [a, b]);
  assert.deepEqual(droppedUris(dt({ ResourceURLs: JSON.stringify([a, b]) })), [a, b]);
  assert.deepEqual(droppedUris(dt({ CodeEditors: JSON.stringify([{ resource: a }, { resource: b }]) })), [a, b]);
  // lists that overlap are merged without duplicates
  assert.deepEqual(droppedUris(dt({ 'text/uri-list': `# comment\n${a}`, ResourceURLs: JSON.stringify([a, b]) })), [a, b]);
});

test('plain-text paths are the fallback, and never used for OS file drops', () => {
  const { droppedUris } = require('../webview-src/scripts/drop-zone.ts');
  assert.deepEqual(droppedUris(dt({ 'text/plain': 'C:\\p\\a b.js\nC:\\p\\c.js' })), ['file:///C:/p/a%20b.js', 'file:///C:/p/c.js']);
  assert.deepEqual(droppedUris(dt({ 'text/plain': 'just some words' })), []);
  assert.deepEqual(droppedUris(dt({ 'text/plain': 'C:\\p\\a.js' }, [{ name: 'a.js' }])), []);
});

test('JSON-only IDE drags count as attachment drags', () => {
  const { isAttachmentDrag } = require('../webview-src/scripts/drop-zone.ts');
  assert.equal(isAttachmentDrag({ dataTransfer: { types: ['ResourceURLs', 'text/plain'] } }), true);
  assert.equal(isAttachmentDrag({ dataTransfer: { types: ['text/plain'] } }), false);
});

test('dragenter, dragover and drop call preventDefault and stopPropagation so VS Code does not block external drops without Shift', () => {
  const { fire } = setup();
  for (const name of ['dragenter', 'dragover', 'drop']) {
    let prevented = false, stopped = false;
    fire('doc', name, {
      dataTransfer: { types: ['Files'] },
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; },
    });
    assert.equal(prevented, true, `${name} must call preventDefault`);
    assert.equal(stopped, true, `${name} must call stopPropagation`);
  }
});

test('Linux Dolphin/GTK drags with Files + text/uri-list attach files; Explorer drags mention; URI-only or folder drops route to attachUris', () => {
  const { classifyDrop, isAttachmentDrag, droppedUris } = require('../webview-src/scripts/drop-zone.ts');
  const png = { name: 'shot.png', type: 'image/png', size: 1234 };
  const kdeUri = 'file:///home/user/Pictures/shot.png';

  const dolphin = {
    types: ['Files', 'text/uri-list', 'application/x-kde-urilist'],
    files: [png],
    getData: (t) => (t === 'text/uri-list' ? `${kdeUri}\r\n` : ''),
  };
  assert.equal(isAttachmentDrag({ dataTransfer: dolphin }), true);
  assert.deepEqual(classifyDrop(dolphin), { kind: 'files', files: [png], uris: [kdeUri] });

  const gnome = {
    types: ['x-special/gnome-copied-files'],
    files: [],
    getData: (t) => (t === 'x-special/gnome-copied-files' ? `copy\n${kdeUri}\n` : ''),
  };
  assert.equal(isAttachmentDrag({ dataTransfer: gnome }), true);
  assert.deepEqual(classifyDrop(gnome), { kind: 'uris', uris: [kdeUri] });

  // Dropping a folder from Dolphin hands URIs to the host instead of trying FileReader on a directory.
  const folderDrop = {
    types: ['Files', 'text/uri-list'],
    files: [{ name: 'docs', size: 0 }],
    items: [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) }],
    getData: (t) => (t === 'text/uri-list' ? 'file:///home/user/docs\n' : ''),
  };
  assert.deepEqual(classifyDrop(folderDrop), { kind: 'uris', uris: ['file:///home/user/docs'] });

  const explorer = {
    types: ['application/vnd.code.uri-list', 'text/uri-list'],
    files: [],
    getData: (t) => (t === 'application/vnd.code.uri-list' ? 'file:///home/user/dev/a.js\r\n' : ''),
  };
  assert.deepEqual(classifyDrop(explorer), { kind: 'ideUris', uris: ['file:///home/user/dev/a.js'] });

  const codeFiles = {
    types: ['CodeFiles'],
    files: [],
    getData: (t) => (t === 'CodeFiles' ? JSON.stringify(['/home/user/dev/Visor', '/home/user/dev/model.obj']) : ''),
  };
  assert.deepEqual(classifyDrop(codeFiles), { kind: 'ideUris', uris: ['file:///home/user/dev/Visor', 'file:///home/user/dev/model.obj'] });

  const treeDrag = {
    types: ['application/vnd.code.tree.explorer'],
    files: [],
    getData: (t) => (t === 'application/vnd.code.tree.explorer' ? JSON.stringify([{ resourceUri: { scheme: 'file', path: '/home/user/dev/src' } }]) : ''),
  };
  assert.equal(isAttachmentDrag({ dataTransfer: treeDrag }), true);
  assert.deepEqual(classifyDrop(treeDrag), { kind: 'ideUris', uris: ['file:///home/user/dev/src'] });

  // Plain-text path fallback encodes # and ? safely on Linux.
  assert.deepEqual(droppedUris(dt({ 'text/plain': '/home/user/notes #1?v=2.md' })), ['file:///home/user/notes%20%231%3Fv=2.md']);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveFileRef, clearFileListCache } = require('../lib/file-links.ts');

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

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { cleanMarkup, writeMarkup, markupPrompt } = require('../lib/markup.ts');
const { attachmentPrompt } = require('../lib/attachments.ts');

test('markup validates input and dispatches region hints while preserving the source', () => {
  assert.equal(cleanMarkup({ width: Infinity, height: 20 }), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-markup-'));
  try {
    const original = path.join(dir, 'source.png'), composite = path.join(dir, 'marked.png');
    fs.writeFileSync(original, 'original'); fs.writeFileSync(composite, 'composite');
    writeMarkup(composite, original, { width: 100, height: 100, items: [{ kind: 'pen', color: '#ff3b30', size: 4, points: [[10, 10], [20, 20]] }, { kind: 'invalid' }] });
    assert.match(markupPrompt(composite), /red pen marks around/);
    assert.match(attachmentPrompt('Fix here', [composite]), /look at those regions first/);
    assert.equal(fs.readFileSync(original, 'utf8'), 'original');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('markup preserves extended canvas bounds and multi-line notes outside the image', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-markup-ext-'));
  try {
    const original = path.join(dir, 'source.png'), composite = path.join(dir, 'marked.png');
    fs.writeFileSync(original, 'original'); fs.writeFileSync(composite, 'composite');
    const saved = writeMarkup(composite, original, {
      width: 640,
      height: 400,
      canvas: { left: 0, top: -120, right: 760, bottom: 400 },
      items: [
        { kind: 'pen', color: '#ff3b30', size: 6, points: [[300, 40], [340, -60]] },
        { kind: 'text', color: '#000000', size: 22, x: 40, y: -96, text: 'Header clearance\nAdd 4mm chamfer' },
      ],
    });
    assert.deepEqual(saved.canvas, { left: 0, top: -120, right: 760, bottom: 400 });
    assert.equal(saved.items[1].text, 'Header clearance\nAdd 4mm chamfer');
    const prompt = markupPrompt(composite);
    assert.match(prompt, /Header clearance \/ Add 4mm chamfer/);
    assert.match(prompt, /above the image \(extended canvas\)/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('markup validates arrows, rectangles, and ellipses and describes them clearly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-markup-shapes-'));
  try {
    const original = path.join(dir, 'source.png'), composite = path.join(dir, 'marked.png');
    fs.writeFileSync(original, 'original'); fs.writeFileSync(composite, 'composite');
    const saved = writeMarkup(composite, original, {
      width: 400,
      height: 300,
      items: [
        { kind: 'arrow', color: '#ff3b30', size: 4, points: [[100, -40], [115, 25], [140, 80], [160, 120]] },
        { kind: 'rect', color: '#ffd60a', size: 4, points: [[40, 60], [180, 140]] },
        { kind: 'ellipse', color: '#30d158', size: 4, points: [[220, 120], [340, 240]] },
      ],
    });
    assert.equal(saved.items.length, 3);
    assert.equal(saved.items[0].points.length, 4, 'curved arrow preserves smoothed multi-point path');
    const prompt = markupPrompt(composite);
    assert.match(prompt, /red arrow pointing to x 40%, y 40%/);
    assert.match(prompt, /yellow rectangle around/);
    assert.match(prompt, /green circle\/oval around/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('markup preserves dashed and dotted stroke styles across lines, arrows, and shapes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-markup-dash-'));
  try {
    const original = path.join(dir, 'source.png'), composite = path.join(dir, 'marked.png');
    fs.writeFileSync(original, 'original'); fs.writeFileSync(composite, 'composite');
    const saved = writeMarkup(composite, original, {
      width: 400,
      height: 300,
      items: [
        { kind: 'line', color: '#0a84ff', size: 4, dash: 'dashed', points: [[20, 40], [300, 40]] },
        { kind: 'arrow', color: '#ff3b30', size: 4, dash: 'dotted', points: [[40, 120], [200, 180]] },
        { kind: 'rect', color: '#30d158', size: 4, dash: 'dashed', points: [[50, 150], [180, 240]] },
        { kind: 'ellipse', color: '#000000', size: 4, dash: 'solid', points: [[220, 150], [340, 250]] },
        { kind: 'pen', color: '#000000', size: 4, dash: 'bogus', points: [[10, 10], [30, 30]] },
      ],
    });
    assert.equal(saved.items[0].kind, 'line');
    assert.equal(saved.items[0].dash, 'dashed');
    assert.equal(saved.items[1].dash, 'dotted');
    assert.equal(saved.items[2].dash, 'dashed');
    assert.equal(saved.items[3].dash, undefined, 'solid omits dash field');
    assert.equal(saved.items[4].dash, undefined, 'invalid dash values are scrubbed');
    const prompt = markupPrompt(composite);
    assert.match(prompt, /blue dashed line across/);
    assert.match(prompt, /red dotted arrow pointing to/);
    assert.match(prompt, /green dashed rectangle around/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('sketch markup preserves sketch flag and formats sketch prompt cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-sketch-'));
  try {
    const blank = path.join(dir, 'sketch-canvas.png'), sketch = path.join(dir, 'sketch.png');
    fs.writeFileSync(blank, 'blank'); fs.writeFileSync(sketch, 'sketch');
    const saved = writeMarkup(sketch, blank, {
      width: 1600,
      height: 1200,
      sketch: true,
      items: [
        { kind: 'pen', color: '#000000', size: 6, points: [[200, 200], [800, 500]] },
        { kind: 'text', color: '#0a84ff', size: 32, x: 400, y: 600, text: 'Main layout' },
      ],
    });
    assert.equal(saved.sketch, true);
    const prompt = markupPrompt(sketch);
    assert.match(prompt, /^Sketch: .*freehand sketch drawn by the user \(1600×1200px\)/);
    assert.match(prompt, /black pen marks around/);
    assert.match(prompt, /text "Main layout" in blue/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { MediaPause } = require('../../../packages/voice-router/lib/media-pause.cts');

function harness(options = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdin = new EventEmitter();
  let ended = 0, spawned = 0;
  child.stdin.end = () => { ended++; };
  const media = new MediaPause({ platform: 'win32', spawnImpl: (command, args, settings) => {
    spawned++;
    assert.equal(command, 'powershell.exe');
    assert.equal(settings.windowsHide, true);
    assert.ok(args.some(arg => arg.endsWith('media-pause.ps1')));
    return child;
  }, ...options });
  return { media, child, ended: () => ended, spawned: () => spawned };
}

test('media pause waits for readiness, reuses its helper and restores exactly once', async () => {
  const h = harness();
  const ready = h.media.pause();
  h.child.stdout.emit('data', Buffer.from('rea'));
  h.child.stdout.emit('data', Buffer.from('dy\n'));
  await ready;
  await h.media.pause();
  assert.equal(h.spawned(), 1);
  h.media.resume(); h.media.resume();
  assert.equal(h.ended(), 1);
});

test('media helper timeouts restore playback and do not hold the microphone open', async () => {
  const h = harness({ timeoutMs: 10 });
  await h.media.pause();
  assert.equal(h.ended(), 1);
  assert.equal(h.media.child, null);
});

test('unavailable media control and unsupported platforms leave dictation usable', async () => {
  const h = harness();
  const ready = h.media.pause();
  h.child.emit('error', new Error('unavailable'));
  await ready;
  assert.equal(h.media.child, null);
  const unsupported = harness({ platform: 'darwin' });
  await unsupported.media.pause();
  assert.equal(unsupported.spawned(), 0);
  const missing = harness({ spawnImpl: () => { throw new Error('missing'); } });
  await missing.media.pause();
});

test('stopping during helper startup closes stdin so delayed pauses still restore', async () => {
  const h = harness();
  const ready = h.media.pause();
  h.media.resume();
  h.child.stdout.emit('data', Buffer.from('ready\n'));
  await ready;
  assert.equal(h.ended(), 1);
});

function fakeBus(statuses) {
  const calls = [];
  const spawnImpl = (command, args) => {
    assert.equal(command, 'busctl');
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.kill = () => {};
    const rest = args.filter(arg => !arg.startsWith('--'));
    let out = '';
    if (rest[0] === 'list') out = ['org.freedesktop.DBus 1 dbus-daemon', ...Object.keys(statuses).map(name => `${name} 99 app`), ':1.5 5 x'].join('\n');
    else if (rest[0] === 'get-property') out = `s "${statuses[rest[1]]}"\n`;
    else if (rest[0] === 'call') calls.push(`${rest[4]} ${rest[1].replace('org.mpris.MediaPlayer2.', '')}`);
    setTimeout(() => { proc.stdout.emit('data', Buffer.from(out)); proc.emit('close', 0); }, 1);
    return proc;
  };
  return { spawnImpl, calls };
}

test('Linux pauses only the MPRIS players that are playing and resumes exactly those', async () => {
  const { spawnImpl, calls } = fakeBus({ 'org.mpris.MediaPlayer2.spotify': 'Playing', 'org.mpris.MediaPlayer2.firefox.instance1': 'Playing', 'org.mpris.MediaPlayer2.vlc': 'Paused' });
  const media = new MediaPause({ platform: 'linux', spawnImpl });
  await media.pause();
  assert.deepEqual(calls.sort(), ['Pause firefox.instance1', 'Pause spotify']);
  await media.pause();
  assert.equal(calls.length, 2);
  media.resume(); media.resume();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(calls.sort(), ['Pause firefox.instance1', 'Pause spotify', 'Play firefox.instance1', 'Play spotify']);
});

test('Linux media pause does nothing without busctl, and a resume during the pause undoes it', async () => {
  const missing = new MediaPause({ platform: 'linux', spawnImpl: () => { const proc = new EventEmitter(); proc.stdout = new EventEmitter(); setTimeout(() => proc.emit('error', new Error('ENOENT')), 1); return proc; } });
  await missing.pause(); missing.resume();
  const { spawnImpl, calls } = fakeBus({ 'org.mpris.MediaPlayer2.spotify': 'Playing' });
  const media = new MediaPause({ platform: 'linux', spawnImpl });
  const pausing = media.pause();
  media.resume();
  await pausing;
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(calls, ['Pause spotify', 'Play spotify']);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  mimeForImage,
  resolveRelPath,
  openCfb,
  parseDoc,
  parseXls,
  decodeRk,
  uncompressSnappy,
  decompressIwa,
  extractIwaContent,
  extractLegacyIworkXml,
  parseIworkZip,
} = require('../webview-src/scripts/office-parsers.ts');
const { packStoredZip, packIworkBundle } = require('../lib/office-preview.ts');

function buildCfb(streams) {
  const SEC = 512;
  const ENDOFCHAIN = 0xfffffffe;
  const FREESECT = 0xffffffff;
  const FATSECT = 0xfffffffd;

  const fat = new Uint32Array(SEC / 4).fill(FREESECT);
  fat[0] = FATSECT;
  fat[1] = ENDOFCHAIN;

  const dataSectors = [];
  let nextSec = 2;
  const dirEntries = [{ name: 'Root Entry', type: 5, start: ENDOFCHAIN, size: 0 }];

  for (const { name, data } of streams) {
    const count = Math.max(1, Math.ceil(data.length / SEC));
    const start = nextSec;
    for (let i = 0; i < count; i++) {
      const secBuf = Buffer.alloc(SEC);
      data.copy(secBuf, 0, i * SEC, Math.min(data.length, (i + 1) * SEC));
      dataSectors.push(secBuf);
      fat[nextSec + i] = i + 1 < count ? nextSec + i + 1 : ENDOFCHAIN;
    }
    dirEntries.push({ name, type: 2, start, size: data.length });
    nextSec += count;
  }

  // Header (512 bytes)
  const header = Buffer.alloc(SEC);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.writeUInt16LE(0x003e, 24);
  header.writeUInt16LE(0x0003, 26);
  header.writeUInt16LE(0xfffe, 28); // little-endian
  header.writeUInt16LE(9, 30);
  header.writeUInt16LE(6, 32);
  header.writeUInt32LE(1, 44);
  header.writeUInt32LE(1, 48);
  header.writeUInt32LE(0, 56);
  header.writeUInt32LE(ENDOFCHAIN, 60);
  header.writeUInt32LE(ENDOFCHAIN, 68);
  for (let i = 0; i < 109; i++) header.writeUInt32LE(i === 0 ? 0 : FREESECT, 76 + i * 4);

  const fatBuf = Buffer.from(fat.buffer, fat.byteOffset, fat.byteLength);

  const dirBuf = Buffer.alloc(SEC);
  dirEntries.forEach((entry, idx) => {
    const off = idx * 128;
    const nameBuf = Buffer.from(entry.name + '\0', 'utf16le');
    nameBuf.copy(dirBuf, off);
    dirBuf.writeUInt16LE(nameBuf.length, off + 64);
    dirBuf[off + 66] = entry.type;
    dirBuf[off + 67] = 1;
    dirBuf.writeUInt32LE(FREESECT, off + 68);
    dirBuf.writeUInt32LE(FREESECT, off + 72);
    dirBuf.writeUInt32LE(idx === 0 && dirEntries.length > 1 ? 1 : FREESECT, off + 76);
    dirBuf.writeUInt32LE(entry.start, off + 116);
    dirBuf.writeUInt32LE(entry.size, off + 120);
  });

  return new Uint8Array(Buffer.concat([header, fatBuf, dirBuf, ...dataSectors]));
}

function encodeVarint(n) {
  const out = [];
  let v = n >>> 0;
  while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v >>>= 7; }
  out.push(v);
  return Buffer.from(out);
}

function buildSnappyBlock(raw) {
  const parts = [encodeVarint(raw.length)];
  let pos = 0;
  while (pos < raw.length) {
    const take = Math.min(50, raw.length - pos);
    parts.push(Buffer.from([(take - 1) << 2]), raw.subarray(pos, pos + take));
    pos += take;
  }
  return Buffer.concat(parts);
}

function buildIwa(archives) {
  const rawParts = [];
  for (const { id, type, payload } of archives) {
    const msgInfo = Buffer.concat([Buffer.from([0x08]), encodeVarint(type), Buffer.from([0x18]), encodeVarint(payload.length)]);
    const header = Buffer.concat([Buffer.from([0x08]), encodeVarint(id), Buffer.from([0x12]), encodeVarint(msgInfo.length), msgInfo]);
    rawParts.push(encodeVarint(header.length), header, payload);
  }
  const raw = Buffer.concat(rawParts);
  const snappy = buildSnappyBlock(raw);
  const chunkHeader = Buffer.from([0x00, snappy.length & 0xff, (snappy.length >> 8) & 0xff, (snappy.length >> 16) & 0xff]);
  return new Uint8Array(Buffer.concat([chunkHeader, snappy]));
}

function biffRec(type, body) {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt16LE(type, 0);
  hdr.writeUInt16LE(body.length, 2);
  return Buffer.concat([hdr, body]);
}

test('resolveRelPath and mimeForImage resolve nested OpenXML media paths cleanly', () => {
  assert.equal(resolveRelPath('word/document.xml', 'media/image1.png'), 'word/media/image1.png');
  assert.equal(resolveRelPath('ppt/slides/slide1.xml', '../media/photo.JPG'), 'ppt/media/photo.JPG');
  assert.equal(resolveRelPath('ppt/slides/slide1.xml', '/ppt/media/logo.webp'), 'ppt/media/logo.webp');
  assert.equal(resolveRelPath('word/document.xml', 'https://example.com/a.png'), null);
  assert.equal(mimeForImage('word/media/image1.png'), 'image/png');
  assert.equal(mimeForImage('ppt/media/chart.emf'), null);
});

test('parseDoc decodes legacy Word 97-2003 CFBF Piece Tables (CP1252, UTF-16LE, fields, tables) and RTF fallback', () => {
  const p1Str = 'Quarterly Report\rSee \x13HYPERLINK "https://x"\x14Clanker\x15 now.\r';
  const p1Bytes = Buffer.from(p1Str, 'latin1');
  const p2Str = 'München Café\rCol A\x07Col B\x07\x0710\x0720\x07\x07';
  const p2Bytes = Buffer.from(p2Str, 'utf16le');

  const wordDoc = Buffer.alloc(1024 + p1Bytes.length + p2Bytes.length);
  wordDoc.writeUInt16LE(0xa5ec, 0);
  wordDoc.writeUInt16LE(193, 2);
  wordDoc.writeUInt16LE(0x0200, 10);
  wordDoc.writeUInt32LE(p1Str.length + p2Str.length, 0x004c);

  const p1Offset = 512;
  const p2Offset = 768;
  p1Bytes.copy(wordDoc, p1Offset);
  p2Bytes.copy(wordDoc, p2Offset);

  const pcdLen = 12 + 16;
  const table = Buffer.alloc(5 + pcdLen);
  table[0] = 0x02;
  table.writeUInt32LE(pcdLen, 1);
  table.writeUInt32LE(0, 5);
  table.writeUInt32LE(p1Str.length, 9);
  table.writeUInt32LE(p1Str.length + p2Str.length, 13);
  table.writeUInt32LE(((p1Offset << 1) | 0x40000000) >>> 0, 17 + 2);
  table.writeUInt32LE(p2Offset, 25 + 2);

  wordDoc.writeUInt32LE(0, 0x01a2);
  wordDoc.writeUInt32LE(table.length, 0x01a6);

  const cfbBytes = buildCfb([
    { name: 'WordDocument', data: wordDoc },
    { name: '1Table', data: table },
  ]);
  const cfb = openCfb(cfbBytes);
  assert.deepEqual(cfb.list().sort(), ['1Table', 'WordDocument']);

  const parsed = parseDoc(cfbBytes);
  assert.equal(parsed.format, 'doc');
  assert.deepEqual(parsed.blocks, [
    { type: 'paragraph', text: 'Quarterly Report' },
    { type: 'paragraph', text: 'See Clanker now.' },
    { type: 'paragraph', text: 'München Café' },
    { type: 'table', rows: [['Col A', 'Col B'], ['10', '20']] },
  ]);

  const rtf = parseDoc(new Uint8Array(Buffer.from('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Hello \\u8212? world\\par Second line}')));
  assert.equal(rtf.format, 'rtf');
  assert.deepEqual(rtf.blocks, [
    { type: 'paragraph', text: 'Hello — world' },
    { type: 'paragraph', text: 'Second line' },
  ]);

  const encDoc = Buffer.from(wordDoc);
  encDoc.writeUInt16LE(0x0100, 10);
  assert.throws(() => parseDoc(buildCfb([{ name: 'WordDocument', data: encDoc }])), /password-protected/i);
});

test('parseXls decodes legacy Excel BIFF8 multi-sheet workbooks, SST CONTINUE splits, RK/MULRK, formulas and HTML fallback', () => {
  const shortStr = (s) => Buffer.concat([Buffer.from([s.length, 0x00]), Buffer.from(s, 'latin1')]);

  const sstPart1 = Buffer.concat([
    Buffer.alloc(8),
    Buffer.from([5, 0, 0x00]), Buffer.from('ItemA', 'latin1'),
    Buffer.from([9, 0, 0x00]), Buffer.from('Alpha', 'latin1'),
  ]);
  sstPart1.writeUInt32LE(2, 0);
  sstPart1.writeUInt32LE(2, 4);
  const sstCont = Buffer.concat([Buffer.from([0x01]), Buffer.from('Beta', 'utf16le')]);

  const bofSheet = biffRec(0x0809, Buffer.from([0x00, 0x06, 0x10, 0x00]));
  const lbl0 = Buffer.alloc(10); lbl0.writeUInt16LE(0, 0); lbl0.writeUInt16LE(0, 2); lbl0.writeUInt32LE(0, 6);
  const lbl1 = Buffer.alloc(10); lbl1.writeUInt16LE(0, 0); lbl1.writeUInt16LE(1, 2); lbl1.writeUInt32LE(1, 6);
  const num = Buffer.alloc(14); num.writeUInt16LE(1, 0); num.writeUInt16LE(0, 2); num.writeDoubleLE(42.5, 6);
  const mulrk = Buffer.alloc(4 + 12 + 2);
  mulrk.writeUInt16LE(1, 0); mulrk.writeUInt16LE(1, 2);
  mulrk.writeUInt32LE((7 << 2) | 0x02, 4 + 2);
  mulrk.writeUInt32LE((125 << 2) | 0x03, 4 + 6 + 2);
  mulrk.writeUInt16LE(2, 16);
  const formula = Buffer.alloc(14);
  formula.writeUInt16LE(2, 0); formula.writeUInt16LE(0, 2);
  formula[6] = 0x00; formula[12] = 0xff; formula[13] = 0xff;
  const fStr = Buffer.concat([Buffer.from([2, 0, 0x00]), Buffer.from('OK', 'latin1')]);
  const boolRec = Buffer.from([2, 0, 1, 0, 0, 0, 1, 0]);
  const eof = biffRec(0x000a, Buffer.alloc(0));

  const sheet1 = Buffer.concat([
    bofSheet, biffRec(0x00fd, lbl0), biffRec(0x00fd, lbl1), biffRec(0x0203, num),
    biffRec(0x00bd, mulrk), biffRec(0x0006, formula), biffRec(0x0207, fStr), biffRec(0x0205, boolRec), eof,
  ]);

  const s2Lbl = Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 0]), Buffer.from([4, 0, 0x00]), Buffer.from('Note', 'latin1')]);
  const sheet2 = Buffer.concat([bofSheet, biffRec(0x0204, s2Lbl), eof]);

  const bofBook = biffRec(0x0809, Buffer.from([0x00, 0x06, 0x05, 0x00]));
  const bs1Body = Buffer.concat([Buffer.alloc(6), shortStr('Summary')]);
  const bs2Body = Buffer.concat([Buffer.alloc(6), shortStr('Notes')]);
  const sstRecs = Buffer.concat([biffRec(0x00fc, sstPart1), biffRec(0x003c, sstCont)]);
  const globalsLen = bofBook.length + (4 + bs1Body.length) + (4 + bs2Body.length) + sstRecs.length + eof.length;
  bs1Body.writeUInt32LE(globalsLen, 0);
  bs2Body.writeUInt32LE(globalsLen + sheet1.length, 0);

  const workbook = Buffer.concat([bofBook, biffRec(0x0085, bs1Body), biffRec(0x0085, bs2Body), sstRecs, eof, sheet1, sheet2]);
  const parsed = parseXls(buildCfb([{ name: 'Workbook', data: workbook }]));

  assert.equal(parsed.format, 'xls');
  assert.equal(parsed.sheets.length, 2);
  assert.equal(parsed.sheets[0].name, 'Summary');
  assert.deepEqual(parsed.sheets[0].rows, [
    ['ItemA', 'AlphaBeta'],
    ['42.5', '7', '1.25'],
    ['OK', 'TRUE'],
  ]);
  assert.equal(parsed.sheets[1].name, 'Notes');
  assert.deepEqual(parsed.sheets[1].rows, [['Note']]);
  assert.equal(decodeRk((250 << 2) | 0x03), '2.5');

  const htmlXls = parseXls(new Uint8Array(Buffer.from('<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>')));
  assert.equal(htmlXls.format, 'html-xls');
  assert.deepEqual(htmlXls.sheets[0].rows, [['A', 'B'], ['1', '2']]);
});

test('Snappy, IWA protobuf, legacy XML, and directory-bundle Apple iWork (.pages/.numbers/.key) parse cleanly', async t => {
  const snappyRepeat = new Uint8Array([9, 8, 65, 66, 67, 9, 3]);
  assert.equal(Buffer.from(uncompressSnappy(snappyRepeat)).toString('utf8'), 'ABCABCABC');

  const textBytes = Buffer.from('Project Proposal\nSecond paragraph with Umlauts: äöü', 'utf8');
  const storagePayload = Buffer.concat([Buffer.from([0x1a]), encodeVarint(textBytes.length), textBytes]);
  const cellBytes = Buffer.from('Revenue Q4', 'utf8');
  const listEntry = Buffer.concat([Buffer.from([0x1a]), encodeVarint(cellBytes.length), cellBytes]);
  const tableDataPayload = Buffer.concat([Buffer.from([0x1a]), encodeVarint(listEntry.length), listEntry]);

  const iwaBytes = buildIwa([
    { id: 100, type: 2001, payload: storagePayload },
    { id: 200, type: 6005, payload: tableDataPayload },
  ]);
  const extracted = extractIwaContent(decompressIwa(iwaBytes));
  assert.deepEqual(extracted.paragraphs, ['Project Proposal', 'Second paragraph with Umlauts: äöü']);
  assert.deepEqual(extracted.tableStrings, ['Revenue Q4']);

  const legacyParas = extractLegacyIworkXml('<sl:document><sf:p>Old Pages Heading</sf:p><sf:p>Body &amp; notes</sf:p></sl:document>');
  assert.deepEqual(legacyParas, ['Old Pages Heading', 'Body & notes']);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-iwork-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const bundle = path.join(tmp, 'Design.pages');
  fs.mkdirSync(path.join(bundle, 'Index'), { recursive: true });
  fs.mkdirSync(path.join(bundle, 'QuickLook'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'Index', 'Document.iwa'), iwaBytes);
  fs.writeFileSync(path.join(bundle, 'QuickLook', 'Preview.pdf'), Buffer.from('%PDF-1.4\n'));
  fs.writeFileSync(path.join(bundle, 'preview.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  const packed = await packIworkBundle(bundle, 10 * 1024 * 1024);
  assert.equal(packed.subarray(0, 4).toString('hex'), '504b0304', 'packed bundle is a valid ZIP');

  const fakeZip = {
    names: () => ['Index/Document.iwa', 'QuickLook/Preview.pdf', 'preview.jpg'],
    bytes: async (n) => n === 'Index/Document.iwa' ? iwaBytes : n === 'QuickLook/Preview.pdf' ? new Uint8Array(Buffer.from('%PDF-1.4\n')) : new Uint8Array([0xff, 0xd8]),
    text: async () => null,
  };
  const parsed = await parseIworkZip(fakeZip, 'pages');
  assert.equal(parsed.pdfPart, 'QuickLook/Preview.pdf');
  assert.equal(parsed.imagePart, 'preview.jpg');
  assert.deepEqual(parsed.paragraphs, ['Project Proposal', 'Second paragraph with Umlauts: äöü']);

  const z = packStoredZip([{ name: 'a.txt', data: Buffer.from('hello') }]);
  assert.equal(z.readUInt32LE(0), 0x04034b50);
});

})();

(() => {
const assert = require('node:assert/strict');
const test = require('node:test');
const { imageSize } = require('../lib/preview-image-size.ts');

test('preview sizes come from headers without decoding the image', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000014000000280', 'hex');
  assert.deepEqual(imageSize(png, '.png'), { width: 320, height: 640 });
  const jpeg = Buffer.from('ffd8ffe000040000ffc20008080280014000', 'hex');
  assert.deepEqual(imageSize(jpeg, '.jpg'), { width: 320, height: 640 });
  assert.equal(imageSize(jpeg.subarray(0, 10), '.jpg'), null);
  assert.deepEqual(imageSize(Buffer.from('<svg viewBox="0 0 640 320">'), '.svg'), { width: 640, height: 320 });
  assert.deepEqual(imageSize(Buffer.from('<svg width="20px" height="10">'), '.svg'), { width: 20, height: 10 });
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseStreams, conversionPlan, ffmpegArgs } = require('../lib/video-compat.ts');

const probe = (lines) => `Input #0, matroska,webm, from 'x':\n${lines.join('\n')}\n`;

test('parseStreams reads video and audio codecs and skips cover art', () => {
  const streams = parseStreams(probe([
    '  Stream #0:0(eng): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 1920x1080',
    '  Stream #0:1(und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo',
    '  Stream #0:2: Video: mjpeg (Baseline), yuvj420p, 600x600 (attached pic)',
  ]));
  assert.deepEqual(streams, { video: ['h264'], audio: ['aac'] });
});

test('conversionPlan: WebM always converts; VP8 is re-encoded', () => {
  const plan = conversionPlan('.webm', { video: ['vp8'], audio: [] });
  assert.deepEqual(plan, { copyVideo: false, copyAudio: false, hasVideo: true, hasAudio: false });
});

test('conversionPlan: H.264 + AAC in MP4 keeps the picture and re-encodes sound (the editor plays AAC silently)', () => {
  assert.deepEqual(conversionPlan('.mp4', { video: ['h264'], audio: ['aac'] }), { copyVideo: true, copyAudio: false, hasVideo: true, hasAudio: true });
});

test('conversionPlan: clips the editor already plays are served as is', () => {
  assert.equal(conversionPlan('.mp4', { video: ['h264'], audio: ['mp3'] }), null);
  assert.equal(conversionPlan('.MOV', { video: ['h264'], audio: [] }), null);
  assert.equal(conversionPlan('.ogv', { video: ['theora'], audio: ['vorbis'] }), null);
  assert.equal(conversionPlan('.webm', { video: [], audio: [] }), null, 'unreadable: leave it to the player');
});

test('conversionPlan: HEVC, VP9 or AV1 in MP4 is re-encoded', () => {
  for (const codec of ['hevc', 'vp9', 'av1']) assert.equal(conversionPlan('.mp4', { video: [codec], audio: ['mp3'] }).copyVideo, false);
});

test('ffmpegArgs copies H.264 and writes a fast-start MP4', () => {
  const args = ffmpegArgs('in.mkv', 'out.part', { copyVideo: true, copyAudio: false, hasVideo: true, hasAudio: true });
  assert.deepEqual(args.slice(args.indexOf('-c:v'), args.indexOf('-c:v') + 2), ['-c:v', 'copy']);
  assert.ok(args.includes('libmp3lame'));
  assert.deepEqual(args.slice(-5), ['-movflags', '+faststart', '-f', 'mp4', 'out.part']);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const videoCompat = require('../lib/video-compat.ts');
const mediaBin = require('../lib/media-bin.ts');
const otioSummary = require('../lib/otio-summary.ts');
const markup = require('../lib/markup.ts');
const livePreview = require('../lib/live-preview.ts');
const composerMentions = require('../webview-src/scripts/composer-mentions.ts');
const videoRoutines = require('../lib/video-routines.ts');
const routineParser = require('../lib/routine-parser.ts');
const { RoutineRunner } = require('../lib/routine-runner.ts');
const videoPresets = require('../lib/video-presets.ts');
const videoCli = require('../lib/video-cli.ts');

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

test('video-compat: parseFfprobeJson detects VFR, fps, resolution, and proxy conversionPlan', () => {
  const sample = JSON.stringify({
    format: { duration: '42.5', size: String(45 * 1048576), format_name: 'mov,mp4,m4a,3gp,3g2,mj2' },
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 3840, height: 2160, r_frame_rate: '60000/1001', avg_frame_rate: '54000/1001' },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
    ],
  });
  const parsed = videoCompat.parseFfprobeJson(sample);
  assert.deepEqual(parsed.video, ['h264']);
  assert.deepEqual(parsed.audio, ['aac']);
  assert.equal(parsed.width, 3840);
  assert.equal(parsed.height, 2160);
  assert.equal(parsed.vfr, true);
  assert.ok(Math.abs(parsed.fps - 53.95) < 0.1);

  const plan = videoCompat.conversionPlan('.mp4', parsed, { size: 45 * 1048576, proxy: 'auto' });
  assert.ok(plan);
  assert.equal(plan.proxy, true);
  assert.equal(plan.maxHeight, videoCompat.DEFAULT_PROXY_HEIGHT);

  const args = videoCompat.ffmpegArgs('/tmp/huge.mp4', '/tmp/out.mp4', plan);
  assert.ok(args.includes('-vf'));
  assert.ok(args.includes('-threads'), 'software encodes cap threads to keep the desktop responsive');
  assert.ok(args.some((a) => a.includes(`min(ih,${videoCompat.DEFAULT_PROXY_HEIGHT})`)));

  const smallCfr = videoCompat.parseFfprobeJson(JSON.stringify({
    format: { duration: '5.0', size: String(2 * 1048576) },
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, r_frame_rate: '30/1', avg_frame_rate: '30/1' },
      { codec_type: 'audio', codec_name: 'mp3', sample_rate: '44100', channels: 2 },
    ],
  }));
  assert.equal(smallCfr.vfr, false);
  const smallPlan = videoCompat.conversionPlan('.mp4', smallCfr, { size: 2 * 1048576, proxy: 'auto' });
  assert.equal(smallPlan, null);
});

test('media-bin: reference-only registration copies zero raw bytes and resolves clips & VIDEO_HARNESS.md', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-media-bin-'));
  try {
    const rawDir = path.join(tmp, 'footage');
    fs.mkdirSync(rawDir, { recursive: true });
    const fakeClip = path.join(rawDir, 'A001_interview.mkv');
    fs.writeFileSync(fakeClip, Buffer.alloc(4096, 7));

    const binDir = path.join(tmp, 'bins');
    const store = new mediaBin.MediaBinStore({
      storageDir: binDir,
      probeImpl: async () => ({ width: 1920, height: 1080, fps: 29.97, duration: 125.4, vfr: false, video: ['h264'], audio: ['aac'] }),
    });
    const { added, clips } = await store.add('proj-video', [fakeClip]);
    assert.equal(added.length, 1);
    assert.equal(clips.length, 1);
    assert.equal(clips[0].path, fakeClip);
    assert.equal(clips[0].kind, 'video');
    assert.equal(store.mediaRootFor('proj-video'), rawDir);

    const filesInBin = fs.readdirSync(binDir);
    assert.ok(filesInBin.every((f) => f.endsWith('.json')));
    assert.ok(store.get('proj-video', clips[0].id));
    assert.ok(store.get('proj-video', 'A001_interview.mkv'));

    assert.equal(mediaBin.formatTimecode(72.5), '01:12.5');
    assert.equal(mediaBin.parseTimecode('01:12.5'), 72.5);
    assert.equal(mediaBin.parseTimecode('00:01:02.25'), 62.25);

    const ws = path.join(tmp, 'ws');
    fs.mkdirSync(ws, { recursive: true });
    const written = videoPresets.writeStarterVideoHarness(ws, { projectName: 'Demo Launch' });
    assert.equal(written.created, true);
    const read = mediaBin.readVideoHarnessDoc(ws);
    assert.ok(read && read.text.includes('Demo Launch'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('otio-summary: parses tracks, clips, missing media, and prerendered effect warnings', () => {
  const sampleOtio = JSON.stringify({
    OTIO_SCHEMA: 'Timeline.1',
    name: 'Launch_Cut_v3',
    tracks: {
      OTIO_SCHEMA: 'Stack.1',
      children: [
        {
          OTIO_SCHEMA: 'Track.1',
          name: 'V1 Main',
          kind: 'Video',
          children: [
            {
              OTIO_SCHEMA: 'Clip.1',
              name: 'Hook_Take2',
              source_range: { duration: { value: 90, rate: 30 } },
              media_reference: { OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///nonexistent/hook.mp4' },
              effects: [{ OTIO_SCHEMA: 'Effect.1', name: 'Remotion Prerendered Glow' }],
            },
            {
              OTIO_SCHEMA: 'Gap.1',
              source_range: { duration: { value: 15, rate: 30 } },
            },
            {
              OTIO_SCHEMA: 'Clip.1',
              name: 'Product_Demo',
              source_range: { duration: { value: 150, rate: 30 } },
              media_reference: { OTIO_SCHEMA: 'MissingReference.1' },
            },
          ],
        },
        {
          OTIO_SCHEMA: 'Track.1',
          name: 'A1 Voice',
          kind: 'Audio',
          children: [
            {
              OTIO_SCHEMA: 'Clip.1',
              name: 'VO_Master.wav',
              source_range: { duration: { value: 240, rate: 30 } },
              media_reference: { OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///nonexistent/vo.wav' },
            },
          ],
        },
      ],
    },
  });
  const summary = otioSummary.summarizeOtioText(sampleOtio, { filePath: path.join(os.tmpdir(), 'test.otio') });
  assert.equal(summary.ok, true);
  assert.equal(summary.name, 'Launch_Cut_v3');
  assert.equal(summary.fps, 30);
  assert.equal(summary.tracks.length, 2);
  assert.equal(summary.clipCount, 3);
  assert.ok(Math.abs(summary.durationSec - 8.5) < 0.05);
  assert.ok(summary.missingMedia.length >= 1);
  assert.ok(summary.bakedEffects.length >= 1);
});

test('markup: cleanVideo and markupPrompt format video frame annotations accurately', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-video-markup-'));
  try {
    const outPng = path.join(tmp, 'annotated-frame.png');
    fs.writeFileSync(outPng, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const clean = markup.writeMarkup(outPng, '/raw/demo.mp4', {
      width: 1280,
      height: 720,
      items: [
        { kind: 'arrow', color: '#ff3b30', size: 6, points: [[200, 200], [500, 400]] },
        { kind: 'text', color: '#ff3b30', size: 20, x: 510, y: 400, text: 'Trim lower-third' },
      ],
      video: { clipPath: '/raw/demo.mp4', clipName: 'demo.mp4', timecode: '0:12.4', timeSec: 12.4, frame: 372, fps: 30, range: '[0:10.0–0:15.0]' },
    });
    assert.ok(clean && clean.video);
    assert.equal(clean.video.frame, 372);
    const prompt = markup.markupPrompt(outPng);
    assert.ok(prompt.includes('Video frame markup:'));
    assert.ok(prompt.includes('frame 372'));
    assert.ok(prompt.includes('30 fps'));
    assert.ok(prompt.includes('[0:10.0–0:15.0]'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('live-preview: auto-opens Remotion Studio, HyperFrames Studio, and AgentCut loopback servers', () => {
  const rem = livePreview.detectLivePreview({
    name: 'bash',
    command: 'npx remotion studio',
    output: 'Remotion Studio running at http://localhost:3000',
  });
  assert.ok(rem);
  assert.equal(rem.kind, 'video-studio');
  assert.equal(rem.autoOpen, true);
  assert.ok(rem.title.includes('Remotion Studio'));

  const hf = livePreview.detectLivePreview({
    name: 'bash',
    command: 'npx hyperframes studio',
    output: 'HyperFrames Studio listening on http://127.0.0.1:4173',
  });
  assert.ok(hf);
  assert.equal(hf.kind, 'video-studio');
  assert.equal(hf.autoOpen, true);
  assert.ok(hf.title.includes('HyperFrames Studio'));
});

test('composer-mentions: builds @clip, @tc, @shot, and VIDEO_HARNESS.md directives', () => {
  const prefix = composerMentions.buildMentionDirectives({
    text: 'Tighten @clip:a001 at @tc:00:12.4-00:18.0 for @shot:s02',
    resolvedClips: [{ id: 'a001', name: 'A001.mov', path: '/media/A001.mov', probe: { width: 1920, height: 1080, fps: 24, duration: 95, vfr: false } }],
    resolvedTimecodes: ['00:12.4-00:18.0'],
    resolvedShots: [{ id: 's02', clipName: 'A001.mov', start: 12.4, end: 18.0, label: 'Hero reveal' }],
    videoHarness: { name: 'VIDEO_HARNESS.md', text: '# Video Harness\nUse 16:9 1080p.' },
  });
  assert.ok(prefix.includes('REFERENCED MEDIA BIN CLIPS'));
  assert.ok(prefix.includes('/media/A001.mov'));
  assert.ok(prefix.includes('00:12.4-00:18.0'));
  assert.ok(prefix.includes('s02'));
  assert.ok(prefix.includes('VIDEO_HARNESS.md'));
});

test('video-routines: all 3 built-in Markdown templates parse cleanly and RoutineRunner injects CLANKER_MEDIA_DIR', () => {
  assert.equal(videoRoutines.VIDEO_ROUTINE_TEMPLATES.length, 3);
  for (const tpl of videoRoutines.VIDEO_ROUTINE_TEMPLATES) {
    const parsed = routineParser.parseRoutineMarkdown(tpl.markdown, tpl.filename);
    assert.equal(parsed.errors.length, 0, `${tpl.id} parsed with errors: ${JSON.stringify(parsed.errors)}`);
    assert.ok(parsed.routine.steps.length >= 3, `${tpl.id} has steps`);
  }

  const runner = new RoutineRunner({
    sessionDir: os.tmpdir(),
    hostAdapter: {
      runTurn: async () => ({ ok: true }),
      getMediaBinEnv: () => ({
        CLANKER_MEDIA_DIR: '/mnt/footage/raw',
        CLANKER_MEDIA_MANIFEST: '/tmp/media-bin.json',
      }),
    },
  });
  const env = runner.buildEnv(
    { runId: 'run-1', projectId: 'proj-1', workspaceDir: '/ws', routine: { defaults: {} } },
    { id: 'cut' },
    { id: 'cut', branch: 'clanker/cut' },
    '/ws',
  );
  assert.equal(env.CLANKER_MEDIA_DIR, '/mnt/footage/raw');
  assert.equal(env.CLANKER_MEDIA_MANIFEST, '/tmp/media-bin.json');
});

test('video-cli: end-to-end inspect, frame, sheet, diff, and validate on a real synthetic MP4', { skip: !hasFfmpeg() }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-video-cli-'));
  try {
    const clipA = path.join(tmp, 'clip-a.mp4');
    const clipB = path.join(tmp, 'clip-b.mp4');
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x180:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clipA,
    ], { windowsHide: true });
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=duration=2:size=320x180:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=660:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clipB,
    ], { windowsHide: true });

    const info = await videoCli.inspectVideo(clipA);
    assert.equal(info.ok, true);
    assert.equal(info.probe.width, 320);
    assert.equal(info.probe.height, 180);
    assert.ok(info.probe.duration >= 1.8 && info.probe.duration <= 2.3);

    const frameOut = path.join(tmp, 'frame.png');
    const frameRes = videoCli.extractVideoFrame(clipA, { at: '0.5', out: frameOut });
    assert.equal(fs.existsSync(frameRes.out), true);
    assert.ok(fs.statSync(frameRes.out).size > 500);

    const sheetOut = path.join(tmp, 'sheet.png');
    const sheetRes = await videoCli.renderContactSheet(clipA, { cols: 2, rows: 2, width: 160, out: sheetOut });
    assert.equal(fs.existsSync(sheetRes.out), true);
    assert.ok(fs.statSync(sheetRes.out).size > 500);

    const diffOut = path.join(tmp, 'diff.png');
    const diffRes = await videoCli.renderDiffStrip(clipA, clipB, { at: '0.5', out: diffOut });
    assert.equal(fs.existsSync(diffRes.out), true);
    assert.ok(fs.statSync(diffRes.out).size > 500);

    const val = await videoCli.validateVideo(clipA, { maxBlack: 1.5, targetLufs: -14 });
    assert.equal(typeof val.ok, 'boolean');
    assert.equal(val.probe.duration >= 1.8, true);
    assert.ok(Array.isArray(val.checks) && val.checks.length >= 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

})();
