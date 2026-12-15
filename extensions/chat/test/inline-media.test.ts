'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Module = require('node:module');
const { kindForExt, formatTime, formatBytes, parseTableSnippet } = require('../webview-src/scripts/inline-media.ts');
const { cardTarget, lineTarget } = require('../webview-src/scripts/tool-targets.ts');
const { targetsAt } = require('../webview-src/scripts/copy-targets.ts');

test('inline-media classifies audio, video, pdf, and table extensions cleanly', () => {
  for (const ext of ['mp3', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'm4b', 'm4r', 'aac', 'flac', 'aiff', 'aif', 'wma', 'weba', 'mka', 'amr', 'caf', 'alac', 'mp2', 'ac3', '.WAV', '.M4A']) {
    assert.equal(kindForExt(ext), 'audio');
  }
  for (const ext of ['mp4', 'm4v', 'webm', 'mov', 'ogv', '.MP4']) {
    assert.equal(kindForExt(ext), 'video');
  }
  for (const ext of ['doc', '.DOCX', 'xls', 'XLSX', 'pptx', 'pages', '.NUMBERS', 'key']) assert.equal(kindForExt(ext), 'office');
  assert.equal(kindForExt('pdf'), 'pdf');
  assert.equal(kindForExt('csv'), 'table');
  assert.equal(kindForExt('tsv'), 'table');
  for (const ext of ['dxf', 'gtl', 'gbl', 'gts', 'gbs', 'gto', 'gbo', 'gko', 'gtp', 'gbp', 'gm1', 'g1', 'drl', 'xln', 'pos']) {
    assert.equal(kindForExt(ext), 'cad', `expected ${ext} to classify as cad`);
  }
  assert.equal(kindForExt('png'), null);
  assert.equal(kindForExt('js'), null);
});

test('formatTime and formatBytes format playback durations and file sizes', () => {
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(9.8), '0:09');
  assert.equal(formatTime(125), '2:05');
  assert.equal(formatTime(3661), '1:01:01');
  assert.equal(formatTime(NaN), '0:00');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(20480), '20 KB');
  assert.equal(formatBytes(2.5 * 1048576), '2.5 MB');
});

test('parseTableSnippet parses CSV, semicolon CSV, and TSV with quoting and bounds', () => {
  const csv = 'model,latency_ms,status\n"Claude, Opus",412,ok\nCodex,285,ok\nGemini,198,ok\nCopilot,510,ok\n';
  const parsed = parseTableSnippet(csv, 'bench.csv', { maxRows: 4, maxCols: 6 });
  assert.deepEqual(parsed.header, ['model', 'latency_ms', 'status']);
  assert.equal(parsed.body.length, 3);
  assert.equal(parsed.body[0][0], 'Claude, Opus');
  assert.equal(parsed.totalRows, 4);
  assert.equal(parsed.totalCols, 3);
  assert.equal(parsed.clippedRows, true);
  assert.equal(parsed.clippedCols, false);

  const tsv = 'a\tb\tc\td\n1\t2\t3\t4\n';
  const tsvParsed = parseTableSnippet(tsv, 'data.tsv', { maxRows: 4, maxCols: 2 });
  assert.deepEqual(tsvParsed.header, ['a', 'b']);
  assert.equal(tsvParsed.totalCols, 4);
  assert.equal(tsvParsed.clippedCols, true);
});

test('tool-targets recognizes audio and video targets on cards and result lines', () => {
  assert.deepEqual(cardTarget('read', 'out/voiceover.mp3'), { type: 'audio', value: 'out/voiceover.mp3' });
  assert.deepEqual(cardTarget('other', '/tmp/demo.mp4'), { type: 'video', value: '/tmp/demo.mp4' });
  assert.deepEqual(lineTarget('assets/chime.wav'), { type: 'audio', value: 'assets/chime.wav' });
  assert.deepEqual(lineTarget('captures/walkthrough.webm'), { type: 'video', value: 'captures/walkthrough.webm' });
});

test('tool-targets recognizes local vector, animated, bitmap, and icon previews', () => {
  for (const value of ['out/logo.svg', 'out/spinner.APNG', 'out/palette.bmp', 'out/favicon.ico']) {
    assert.deepEqual(cardTarget('read', value), { type: 'image', value });
    assert.deepEqual(lineTarget(value), { type: 'image', value });
  }
});

test('right-clicking a chat-media-card exposes Reveal, Open, and Copy entries', () => {
  const fakeCard = {
    dataset: { path: 'out/voiceover.mp3' },
    closest(sel) { return sel.includes('.chat-media-card') ? fakeCard : null; },
  };
  const items = targetsAt(fakeCard, { revealLabel: 'Reveal in Dolphin' });
  assert.ok(items.some((e) => e.kind === 'openFile' && e.path === 'out/voiceover.mp3'));
  assert.ok(items.some((e) => e.kind === 'revealFile' && e.label === 'Reveal in Dolphin'));
  assert.ok(items.some((e) => e.kind === 'copyFile' && e.path === 'out/voiceover.mp3'));
});

test('previewFile keeps resource roots fixed when previewing files from other folders', async () => {
  require('./model-fixture.ts').seedModels();
  const uri = (file) => ({ fsPath: file, toString: () => `file://${file}` });
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return {
        env: { language: 'en' },
        Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base.fsPath || base), ...parts)) },
        workspace: { getConfiguration: () => ({ get: (_k, fallback) => fallback }) },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  const { ChatWindowHost } = require('../extension.ts');
  Module._load = originalLoad;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-media-'));
  try {
    const sessionDir = fs.mkdtempSync(path.join(tmp, 'session-'));
    fs.mkdirSync(path.join(tmp, 'docs'));
    fs.writeFileSync(path.join(tmp, 'clip.wav'), Buffer.from('RIFF....WAVE'));
    fs.writeFileSync(path.join(tmp, 'demo.mp4'), Buffer.from('ftypmp42'));
    fs.writeFileSync(path.join(tmp, 'report.pdf'), Buffer.from('%PDF-1.4\n'));
    fs.writeFileSync(path.join(tmp, 'metrics.csv'), 'k,v\na,1\nb,2\n');
    const notes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Gallery notes\n'.repeat(11000), 'utf16le')]);
    fs.writeFileSync(path.join(tmp, 'docs', 'notes.txt'), notes);
    fs.writeFileSync(path.join(tmp, 'report.docx'), Buffer.from('PK'));
    fs.writeFileSync(path.join(tmp, 'bundle.zip'), Buffer.from('PK'));

    const posted = [];
    const options = { enableScripts: true, localResourceRoots: Object.freeze([uri('/panel/media'), uri(sessionDir)]) };
    let optionChanges = 0;
    const webview = {
      get options() { return options; },
      set options(_) { optionChanges++; },
      asWebviewUri: (u) => ({ toString: () => `vscode-webview://host${u.fsPath}` }),
      postMessage: (msg) => posted.push(msg),
    };
    const host = Object.assign(Object.create(ChatWindowHost.prototype), {
      extensionUri: uri('/panel'),
      panel: { webview },
      deps: { workspaceDir: tmp, sessionDir, chatWindowManager: { release() {} } },
      run: { hosts: new Set() },
    });

    await host.previewFile('clip.wav', 'r1');
    await host.previewFile('demo.mp4', 'r2');
    await host.previewFile('report.pdf', 'r3');
    await host.previewFile('metrics.csv', 'r4');
    await host.previewFile('docs/notes.txt', 'r5');
    await host.previewFile('report.docx', 'r6');
    await host.previewFile('bundle.zip', 'r7');

    assert.equal(posted[0].kind, 'audio');
    assert.equal(posted[0].mime, 'audio/wav');
    assert.match(posted[0].uri, /^vscode-webview:\/\/host/);
    assert.equal(posted[1].kind, 'video');
    assert.equal(posted[1].mime, 'video/mp4');
    assert.equal(posted[2].kind, 'pdf');
    assert.equal(posted[2].mime, 'application/pdf');
    assert.equal(posted[3].kind, 'table');
    assert.equal(posted[3].text, 'k,v\na,1\nb,2\n');
    assert.equal(posted[3].truncated, false);
    assert.equal(posted[4].mime, 'text/plain');
    assert.equal(posted[4].previewTruncated, true);
    assert.deepEqual(Buffer.from(posted[4].uri.split(',')[1], 'base64'), notes.subarray(0, 256 * 1024));
    assert.equal(posted[4].path, path.join(tmp, 'docs', 'notes.txt'));
    assert.equal(posted[5].mime, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    assert.equal(posted[6].error, 'Preview not supported');
    const dir = await host.previewDir;
    for (const index of [0, 1, 2, 5]) {
      const preview = posted[index].uri.replace('vscode-webview://host', '');
      assert.equal(path.dirname(preview), dir);
      assert.deepEqual(fs.readFileSync(preview), fs.readFileSync(posted[index].path));
    }
    await host.previewFile('clip.wav', 'r8');
    assert.equal(posted[7].uri, posted[0].uri);
    for (const [ext, mime] of Object.entries({ svg: 'image/svg+xml', apng: 'image/apng', bmp: 'image/bmp', ico: 'image/x-icon' })) {
      const name = `drawing.${ext.toUpperCase()}`;
      const file = path.join(tmp, name);
      const bytes = ext === 'svg' ? '<svg xmlns="http://www.w3.org/2000/svg"/>' : ext;
      fs.writeFileSync(file, bytes);
      await host.previewFile(name, ext);
      const preview = posted.at(-1);
      assert.equal(preview.kind, 'image');
      assert.equal(preview.uri, `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`);
      assert.equal(host.attachmentMetadata(file).mime, mime);
    }
    assert.equal(optionChanges, 0, 'changing webview options reloads the page');
    await host.closePanel();
    assert.equal(fs.existsSync(dir), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('previewFile transcodes .m4a automatically and supports on-demand .mp3 fallback', async (t) => {
  const probe = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  if (probe.error || probe.status !== 0) {
    t.skip('ffmpeg not installed');
    return;
  }
  const uri = (filePath) => ({ fsPath: filePath, path: filePath, toString: () => `file://${filePath}` });
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return {
        env: { language: 'en' },
        Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base.fsPath || base), ...parts)) },
        workspace: { getConfiguration: () => ({ get: (_k, fallback) => fallback }) },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  const { ChatWindowHost } = require('../extension.ts');
  Module._load = originalLoad;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-audio-transcode-'));
  try {
    const sessionDir = fs.mkdtempSync(path.join(tmp, 'session-'));
    const m4aPath = path.join(tmp, 'memo.m4a');
    const mp3Path = path.join(tmp, 'track.mp3');
    const mkM4a = spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.15', '-c:a', 'aac', m4aPath], { stdio: 'ignore' });
    assert.equal(mkM4a.status, 0, 'ffmpeg should synthesize a test .m4a file');
    const mkMp3 = spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=520:duration=0.15', mp3Path], { stdio: 'ignore' });
    const hasMp3 = mkMp3.status === 0 && fs.existsSync(mp3Path);

    const posted = [];
    const options = { enableScripts: true, localResourceRoots: Object.freeze([uri('/panel/media'), uri(sessionDir)]) };
    const webview = {
      get options() { return options; },
      asWebviewUri: (u) => ({ toString: () => `vscode-webview://host${u.fsPath}` }),
      postMessage: (msg) => posted.push(msg),
    };
    const host = Object.assign(Object.create(ChatWindowHost.prototype), {
      extensionUri: uri('/panel'),
      panel: { webview },
      deps: { workspaceDir: tmp, sessionDir, chatWindowManager: { release() {} } },
      run: { hosts: new Set() },
    });

    await host.previewFile('memo.m4a', 'a1');
    assert.equal(posted[0].kind, 'audio');
    assert.equal(posted[0].name, 'memo.m4a');
    assert.equal(posted[0].path, m4aPath);
    assert.equal(posted[0].mime, 'audio/wav');
    assert.equal(posted[0].convertedFormat, 'wav');
    const m4aPreview = posted[0].uri.replace('vscode-webview://host', '');
    const m4aBytes = fs.readFileSync(m4aPreview);
    assert.equal(m4aBytes.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(m4aBytes.subarray(8, 12).toString('ascii'), 'WAVE');

    if (hasMp3) {
      await host.previewFile('track.mp3', 'a2');
      assert.equal(posted[1].kind, 'audio');
      assert.equal(posted[1].name, 'track.mp3');
      assert.equal(posted[1].mime, 'audio/mpeg');
      assert.equal(posted[1].convertedFormat, undefined);

      await host.previewFile('track.mp3', 'a3', '', true);
      assert.equal(posted[2].kind, 'audio');
      assert.equal(posted[2].name, 'track.mp3');
      assert.equal(posted[2].mime, 'audio/wav');
      assert.equal(posted[2].convertedFormat, 'wav');
      const mp3Preview = posted[2].uri.replace('vscode-webview://host', '');
      const mp3Bytes = fs.readFileSync(mp3Preview);
      assert.equal(mp3Bytes.subarray(0, 4).toString('ascii'), 'RIFF');
      assert.equal(mp3Bytes.subarray(8, 12).toString('ascii'), 'WAVE');
    }

    await host.closePanel();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
