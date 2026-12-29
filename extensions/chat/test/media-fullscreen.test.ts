'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  mediaKindForPath,
  renderFullscreenHtml,
  createMediaFullscreenManager,
} = require('../lib/media-fullscreen.ts');

function createMockVscode({ failMove = false, failCompact = false } = {}) {
  const executed: string[] = [];
  const panels: any[] = [];
  const vscode = {
    ViewColumn: { Active: -1, One: 1, Beside: -2 },
    Uri: {
      file: (fsPath: string) => ({ fsPath, toString: () => `file://${fsPath}` }),
    },
    workspace: { workspaceFolders: [] },
    commands: {
      executeCommand: async (cmd: string) => {
        executed.push(cmd);
        if (failMove && cmd === 'workbench.action.moveEditorToNewWindow') {
          throw new Error('auxiliary windows disabled');
        }
        if (failCompact && cmd === 'workbench.action.enableCompactAuxiliaryWindow') {
          throw new Error('command not found');
        }
      },
    },
    window: {
      createWebviewPanel: (viewType: string, title: string, column: number, options: any) => {
        let onMsg: ((m: any) => any) | null = null;
        let onDispose: (() => void) | null = null;
        const posted: any[] = [];
        let disposed = false;
        const panel: any = {
          viewType,
          title,
          column,
          options,
          disposed: false,
          posted,
          webview: {
            cspSource: 'https://vscode-cdn.test',
            html: '',
            asWebviewUri: (uri: any) => `vscode-webview://host${uri.fsPath}`,
            onDidReceiveMessage: (fn: (m: any) => any) => { onMsg = fn; return { dispose() {} }; },
            postMessage: async (msg: any) => { posted.push(msg); return true; },
          },
          onDidDispose: (fn: () => void) => { onDispose = fn; return { dispose() {} }; },
          dispose: () => {
            if (disposed) return;
            disposed = true;
            panel.disposed = true;
            onDispose?.();
          },
          emitMessage: async (msg: any) => {
            if (onMsg) await onMsg(msg);
          },
        };
        panels.push(panel);
        return panel;
      },
    },
  };
  return { vscode, executed, panels };
}

test('mediaKindForPath classifies videos and images and rejects code files', () => {
  assert.equal(mediaKindForPath('/tmp/demo.mp4'), 'video');
  assert.equal(mediaKindForPath('/tmp/clip.MOV'), 'video');
  assert.equal(mediaKindForPath('/tmp/shot.png'), 'image');
  assert.equal(mediaKindForPath('/tmp/vector.svg'), 'image');
  assert.equal(mediaKindForPath('/tmp/readme.md'), null);
  assert.equal(mediaKindForPath('/tmp/index.ts'), null);
});

test('createMediaFullscreenManager detaches to compact auxiliary window and enters OS fullscreen', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-fs-test-'));
  const vid = path.join(dir, 'render.mp4');
  const img = path.join(dir, 'frame.png');
  fs.writeFileSync(vid, Buffer.from('fake-mp4'));
  fs.writeFileSync(img, Buffer.from('fake-png'));

  const { vscode, executed, panels } = createMockVscode();
  let closedPlayback: any = null;
  let videoResolvedCount = 0;

  try {
    const manager = createMediaFullscreenManager(vscode, {
      resolveVideo: async (p) => {
        videoResolvedCount += 1;
        return { path: p, probe: { fps: 60, width: 1920, height: 1080 } };
      },
      onClosed: (pb) => { closedPlayback = pb; },
    });

    const openPromise = manager.open({
      items: [
        { kind: 'image', path: img, name: 'frame.png' },
        { kind: 'video', path: vid, name: 'render.mp4' },
      ],
      index: 1,
      playback: { path: vid, currentTime: 4.5, playing: true, playbackRate: 1.5 },
    });

    // Simulate the webview mounting in the newly moved auxiliary window.
    const deadline = Date.now() + 2000;
    while (panels.length < 1 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(panels.length, 1);
    await panels[0].emitMessage({ type: 'mounted' });
    const ok = await openPromise;

    assert.equal(ok, true);
    assert.equal(videoResolvedCount, 1);
    assert.deepEqual(executed, [
      'workbench.action.moveEditorToNewWindow',
      'workbench.action.enableCompactAuxiliaryWindow',
      'workbench.action.toggleFullScreen',
    ]);
    assert.equal(panels[0].viewType, 'clankerMediaFullscreen');
    assert.match(panels[0].webview.html, /Content-Security-Policy/);
    assert.match(panels[0].webview.html, /render\.mp4/);
    assert.match(panels[0].webview.html, /"currentTime":4\.5/);

    // Closing returns playback state and disposes panel (which closes the auxiliary window).
    await panels[0].emitMessage({ type: 'close', playback: { path: vid, currentTime: 9.25, playing: false } });
    assert.equal(panels[0].disposed, true);
    assert.deepEqual(closedPlayback, { path: vid, currentTime: 9.25, playing: false });
    assert.equal(manager.isOpen(), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createMediaFullscreenManager falls back to maximizing editor group when auxiliary windows fail', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-fs-fallback-'));
  const img = path.join(dir, 'photo.webp');
  fs.writeFileSync(img, Buffer.from('fake-webp'));
  const { vscode, executed } = createMockVscode({ failMove: true });

  try {
    const manager = createMediaFullscreenManager(vscode);
    const ok = await manager.open({ items: [{ path: img, name: 'photo.webp' }], index: 0 });
    assert.equal(ok, true);
    assert.deepEqual(executed, [
      'workbench.action.moveEditorToNewWindow',
      'workbench.action.toggleMaximizeEditorGroup',
    ]);
    assert.ok(!executed.includes('workbench.action.toggleFullScreen'), 'must not toggle fullscreen on the main window');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('openFileWithSiblings resolves only the active video upfront and lazily resolves sibling videos', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-fs-siblings-'));
  const v1 = path.join(dir, 'clip-1.mp4');
  const p1 = path.join(dir, 'shot-2.png');
  const v2 = path.join(dir, 'clip-10.mp4');
  const txt = path.join(dir, 'notes.txt');
  for (const f of [v1, p1, v2, txt]) fs.writeFileSync(f, Buffer.from('x'));

  const { vscode, panels } = createMockVscode();
  const resolvedVideos: string[] = [];

  try {
    const manager = createMediaFullscreenManager(vscode, {
      resolveVideo: async (p) => {
        resolvedVideos.push(path.basename(p));
        return { path: p, probe: { fps: 24 } };
      },
    });
    const ok = await manager.openFileWithSiblings(v1);
    assert.equal(ok, true);
    // Only clip-1.mp4 is resolved upfront; clip-10.mp4 waits until requested.
    assert.deepEqual(resolvedVideos, ['clip-1.mp4']);

    // Natural sort order: clip-1.mp4 (0), clip-10.mp4 (1), shot-2.png (2); notes.txt excluded.
    await panels[0].emitMessage({ type: 'resolveItem', index: 1 });
    assert.deepEqual(resolvedVideos, ['clip-1.mp4', 'clip-10.mp4']);
    const msg = panels[0].posted.find((m: any) => m.type === 'itemResolved' && m.index === 1);
    assert.ok(msg, 'expected itemResolved message for sibling video');
    assert.equal(msg.item.name, 'clip-10.mp4');
    assert.equal(msg.item.fps, 24);
    assert.match(msg.item.uri, /clip-10\.mp4\?preview=/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renderFullscreenHtml escapes script-breaking characters in filenames', () => {
  const html = renderFullscreenHtml('https://vscode-cdn.test', {
    items: [{ kind: 'image', uri: 'data:image/png;base64,AA==', path: '/tmp/</script><img src=x>.png', name: '</script><script>alert(1)</script>', ext: 'png' }],
    index: 0,
    playback: {},
  });
  assert.ok(!html.includes('</script><script>alert(1)</script>'));
  assert.ok(html.includes('\\u003c/script\\u003e'));
});
