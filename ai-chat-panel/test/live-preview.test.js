'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isLoopbackHttpUrl,
  redactPreviewUrl,
  createPreviewTracker,
  detectLivePreview,
  renderLivePreviewHtml,
  createLivePreviewManager,
} = require('../lib/live-preview.js');

test('isLoopbackHttpUrl allows only loopback HTTP(S) URLs with explicit ports', () => {
  assert.equal(isLoopbackHttpUrl('http://127.0.0.1:3246/3ab9a0d0-9726-5be4-b957-e9f9aa9695b8?token=abc'), true);
  assert.equal(isLoopbackHttpUrl('http://localhost:4321/'), true);
  assert.equal(isLoopbackHttpUrl('http://[::1]:8080/preview'), true);
  assert.equal(isLoopbackHttpUrl('https://example.com:443/'), false);
  assert.equal(isLoopbackHttpUrl('http://192.168.1.5:3246/'), false);
  assert.equal(isLoopbackHttpUrl('http://127.0.0.1/no-port'), false);
  assert.equal(isLoopbackHttpUrl('file:///tmp/index.html'), false);
  assert.equal(isLoopbackHttpUrl('javascript:alert(1)'), false);
  assert.equal(isLoopbackHttpUrl('http://user:pass@127.0.0.1:3246/'), false);
});

test('detectLivePreview tracks cad run view URLs and resolves subsequent cad_open/cad_show UUIDs', () => {
  const tracker = createPreviewTracker();
  const id1 = '3ab9a0d0-9726-5be4-b957-e9f9aa9695b8';
  const id2 = '654881a0-f72f-5c83-8bcb-af70b8212c9f';

  // 1. `cad run` prints built line + id + view URL with token.
  const built = detectLivePreview({
    name: 'bash',
    command: 'cad run v21.py',
    output: [
      'built v21.py::optiaim_v21 cold in 8.43s: bodies 1 run',
      `  id: ${id1}`,
      `  view: http://127.0.0.1:3246/${id1}?token=tok123`,
    ].join('\n'),
  }, tracker);
  assert.ok(built);
  assert.equal(built.kind, 'cad');
  assert.equal(built.autoOpen, true);
  assert.equal(built.title, 'CAD · optiaim_v21');
  assert.equal(built.url, `http://127.0.0.1:3246/${id1}?token=tok123`);
  assert.equal(built.displayUrl, `127.0.0.1:3246/${id1}`);
  assert.equal(built.displayUrl.includes('tok123'), false, 'redacts query token in displayUrl');

  // 2. `cad_show` error hint returns null.
  assert.equal(detectLivePreview({
    name: 'mcp__cad__cad_show',
    command: id1,
    output: 'No CAD viewer is open in this thread. Call cad_open to open one.',
  }, tracker), null);

  // 3. `cad_open` with UUID only resolves from tracker cache.
  const opened = detectLivePreview({
    name: 'mcp__cad__cad_open',
    command: id1,
    output: `${id1} is open in a new CAD tab. From now on, use cad_show to show models in it.`,
  }, tracker);
  assert.ok(opened);
  assert.equal(opened.url, `http://127.0.0.1:3246/${id1}?token=tok123`);
  assert.equal(opened.title, 'CAD · optiaim_v21');
  assert.equal(opened.autoOpen, true);

  // 4. `cad_show` with a second model UUID constructs the live URL using the known server origin & token.
  const shown = detectLivePreview({
    name: 'mcp__cad__cad_show',
    command: id2,
    output: `Showing ${id2} in the CAD tab.`,
  }, tracker);
  assert.ok(shown);
  assert.equal(shown.url, `http://127.0.0.1:3246/${id2}?token=tok123`);
  assert.equal(shown.autoOpen, true);

  // 5. `cad viewer --json` output is detected too.
  const viewerJson = detectLivePreview({
    name: 'bash',
    command: 'cad viewer --json bracket.step',
    output: `{"url":"http://127.0.0.1:3246/${id1}?token=tok123","id":"${id1}"}`,
  }, tracker);
  assert.ok(viewerJson);
  assert.equal(viewerJson.kind, 'cad');
  assert.equal(viewerJson.autoOpen, true);
});

test('detectLivePreview detects local dev servers without false positives on non-UI endpoints', () => {
  const tracker = createPreviewTracker();
  const astro = detectLivePreview({
    name: 'bash',
    command: 'npm run dev',
    output: 'astro v5.0 ready in 410ms\n┃ Local    http://localhost:4321/\n',
  }, tracker);
  assert.ok(astro);
  assert.equal(astro.kind, 'web');
  assert.equal(astro.autoOpen, false);
  assert.equal(astro.url, 'http://localhost:4321/');
  assert.equal(astro.displayUrl, 'localhost:4321');

  // Non-UI / RPC / curl lines are ignored.
  assert.equal(detectLivePreview({
    name: 'bash',
    output: 'Listening: Antigravity Language Server (http://127.0.0.1:39195)',
  }, tracker), null);
  assert.equal(detectLivePreview({
    name: 'bash',
    output: 'Ready at http://127.0.0.1:4189/api/health.json',
  }, tracker), null);
});

test('createLivePreviewManager reuses one tab on the same port and updates portMapping on port changes', () => {
  const created = [];
  const fakeVscode = {
    ViewColumn: { One: 1, Beside: -2 },
    Uri: { parse: (u) => ({ toString: () => u }) },
    env: { openExternal: () => true },
    window: {
      createWebviewPanel(viewType, title, showOptions, options) {
        const posted = [];
        let disposeCb = null;
        const p = {
          viewType, title, showOptions, options, posted,
          revealed: [],
          disposed: false,
          webview: {
            html: '',
            postMessage: (m) => posted.push(m),
            onDidReceiveMessage: () => {},
          },
          reveal: (col, preserveFocus) => p.revealed.push({ col, preserveFocus }),
          onDidDispose: (cb) => { disposeCb = cb; },
          dispose: () => { p.disposed = true; disposeCb?.(); },
        };
        created.push(p);
        return p;
      },
    },
  };

  const mgr = createLivePreviewManager(fakeVscode);
  assert.equal(mgr.open({ url: 'https://evil.example.com:443/' }), false, 'refuses remote URL');
  assert.equal(created.length, 0);

  assert.equal(mgr.open({ url: 'http://127.0.0.1:3246/model-a?token=x', title: 'CAD · A', kind: 'cad', preserveFocus: true, viewColumn: 1 }), true);
  assert.equal(created.length, 1);
  assert.deepEqual(created[0].options.portMapping, [{ webviewPort: 3246, extensionHostPort: 3246 }]);
  assert.equal(created[0].showOptions.preserveFocus, true);

  // Same port -> reuses panel and sends navigate message instead of opening a second tab.
  assert.equal(mgr.open({ url: 'http://127.0.0.1:3246/model-b?token=x', title: 'CAD · B', kind: 'cad', preserveFocus: true, viewColumn: 1 }), true);
  assert.equal(created.length, 1);
  assert.equal(created[0].posted.at(-1).type, 'navigate');
  assert.equal(created[0].posted.at(-1).url, 'http://127.0.0.1:3246/model-b?token=x');
  assert.equal(created[0].title, 'CAD · B');

  // Different port -> recreates panel with updated portMapping.
  assert.equal(mgr.open({ url: 'http://localhost:4321/', title: 'Live Preview · :4321', kind: 'web' }), true);
  assert.equal(created.length, 2);
  assert.equal(created[0].disposed, true);
  assert.deepEqual(created[1].options.portMapping, [{ webviewPort: 4321, extensionHostPort: 4321 }]);
  assert.equal(redactPreviewUrl('http://127.0.0.1:3246/abc?token=secret&v=2'), '127.0.0.1:3246/abc?v=2');
  mgr.dispose();
});

test('renderLivePreviewHtml escapes script breakouts, rejects non-loopback URLs, and ignores iframe messages', () => {
  const html = renderLivePreviewHtml({
    url: 'http://127.0.0.1:4321/</script><script>alert(1)</script>',
    title: '<b>Demo</b>',
  });
  assert.equal(html.includes('</script><script>alert(1)'), false, 'escapes </script> inside inline script literal');
  assert.ok(html.includes('\\u003c/script\\u003e'), 'serializes angle brackets safely');
  assert.ok(html.includes('event.source === frame.contentWindow'), 'blocks iframe-to-parent navigate spoofing');

  const refused = renderLivePreviewHtml({ url: 'https://evil.example.com:443/phish' });
  assert.equal(refused.includes('evil.example.com'), false, 'never embeds non-loopback URL');
  assert.ok(refused.includes('src="about:blank"'));
});
