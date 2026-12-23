'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createStageManager } = require('../lib/stage-manager.ts');
const { GithubRefService, normalizeComments, normalizeChecks, normalizeRelease } = require('../lib/github-refs.ts');
const { parseCliArgs } = require('../lib/clanker-ctl.ts');

function createMockVscode() {
  const panels = [];
  return {
    panels,
    ViewColumn: { One: 1, Two: 2, Beside: -2 },
    Uri: {
      parse: (s) => ({ toString: () => s }),
      joinPath: (base, ...segs) => ({ fsPath: [base?.fsPath || '', ...segs].join('/'), toString: () => [base?.fsPath || '', ...segs].join('/') }),
    },
    env: { openExternal: async () => true },
    window: {
      createWebviewPanel(viewType, title, showOptions, options) {
        const msgListeners = [];
        const disposeListeners = [];
        const posted = [];
        let disposed = false;
        const panel = {
          viewType,
          title,
          showOptions,
          options,
          viewColumn: showOptions?.viewColumn || 1,
          posted,
          revealed: [],
          get disposed() { return disposed; },
          webview: {
            cspSource: 'vscode-webview:',
            html: '',
            asWebviewUri: (u) => u.toString(),
            postMessage: (m) => { posted.push(m); return Promise.resolve(true); },
            onDidReceiveMessage: (fn) => { msgListeners.push(fn); return { dispose() {} }; },
          },
          reveal: (col, preserveFocus) => panel.revealed.push({ col, preserveFocus }),
          onDidDispose: (fn) => { disposeListeners.push(fn); return { dispose() {} }; },
          dispose: () => {
            if (disposed) return;
            disposed = true;
            for (const fn of disposeListeners) fn();
          },
          emitMessage: (m) => Promise.all(msgListeners.map((fn) => fn(m))),
        };
        panels.push(panel);
        return panel;
      },
    },
  };
}

test('StageManager supports multiple simultaneous web slots and bounded eviction', () => {
  const vscode = createMockVscode();
  const stage = createStageManager(vscode, { maxSlots: 2 });

  const s1 = stage.openWeb({ url: 'http://127.0.0.1:3000/', title: 'App', preserveFocus: true, chatId: 'c1', owner: 'c1' });
  const s2 = stage.openWeb({ url: 'http://127.0.0.1:3001/', title: 'Studio', preserveFocus: true, chatId: 'c1', owner: 'c1' });
  assert.equal(s1.slot, 'web:3000');
  assert.equal(s2.slot, 'web:3001');
  assert.equal(stage.list().length, 2, 'two different ports coexist without disposing each other');
  assert.equal(vscode.panels[0].disposed, false);
  assert.equal(vscode.panels[0].showOptions.preserveFocus, true);

  const s3 = stage.openWeb({ url: 'http://127.0.0.1:3002/', title: 'Docs' });
  assert.equal(s3.slot, 'web:3002');
  assert.equal(stage.list().length, 2);
  assert.equal(vscode.panels[0].disposed, true);
  assert.equal(vscode.panels[1].disposed, false);
});

test('StageManager CAD Stage updates live in place and enforces worker close guardrails', async () => {
  const vscode = createMockVscode();
  const quotes = [];
  const stage = createStageManager(vscode, {
    resolveCadFile: async (filePath) => ({ uri: 'data:model/stl;base64,AAAA', name: 'bracket.stl', path: filePath, size: 128, convertedFormat: 'stl' }),
    onQuoteToChat: (q) => quotes.push(q),
  });

  const opened = await stage.openCad({ filePath: '/tmp/bracket.stl', chatId: 'chat-a', owner: 'chat-a' });
  assert.equal(opened.slot, 'cad:primary');
  assert.equal(opened.revision, 1);
  assert.equal(vscode.panels.length, 1);

  const updated = await stage.updateCadIfOpen({ filePath: '/tmp/bracket.stl', name: 'bracket.stl' });
  assert.equal(updated.revision, 2);
  assert.equal(vscode.panels.length, 1);
  assert.equal(vscode.panels[0].posted.at(-1).type, 'updateCad');
  assert.equal(vscode.panels[0].posted.at(-1).revision, 2);

  await vscode.panels[0].emitMessage({ type: 'quoteCadSelection', path: '/tmp/bracket.stl', name: 'bracket.stl', cad: { point: [10, 20, 30], note: 'Fillet edge' } });
  assert.equal(quotes.length, 1);
  assert.equal(quotes[0].chatId, 'chat-a');
  assert.match(quotes[0].text, /10\.00, 20\.00, 30\.00/);

  // Worker from another lane cannot close a slot it does not own.
  assert.deepEqual(stage.close('cad:primary', { requesterOwner: 'worker-b', isWorker: true }), { closed: false, reason: 'forbidden' });
  assert.equal(stage.list().length, 1);

  assert.equal(stage.close('cad:primary', { requesterOwner: 'chat-a', isWorker: false }).closed, true);
  assert.equal(stage.list().length, 0);
});

test('StageManager GitHub Stage loads PR details, checks, comments, releases and routes select-to-quote', async () => {
  const vscode = createMockVscode();
  const quotes = [];
  const svc = new GithubRefService({
    exec: async (cmd, args) => {
      assert.equal(cmd, 'gh');
      if (args[0] === 'pr' && args[1] === 'list') {
        return JSON.stringify([{ number: 12, title: 'Add CAD Stage', state: 'OPEN', author: { login: 'alex' }, headRefName: 'feat/stage', baseRefName: 'main', url: 'https://github.com/org/repo/pull/12', additions: 90, deletions: 4, changedFiles: 3 }]);
      }
      if (args[0] === 'issue' && args[1] === 'list') {
        return JSON.stringify([{ number: 17, title: 'Enhance running status wording', state: 'OPEN', author: { login: 'jonas-hecht' }, url: 'https://github.com/org/repo/issues/17' }]);
      }
      if (args[0] === 'release' && args[1] === 'list') {
        return JSON.stringify([{ tagName: 'v0.5.3', name: 'v0.5.3', isLatest: true, publishedAt: '2026-12-08T12:00:00Z' }]);
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return JSON.stringify({
          number: 12,
          title: 'Add CAD Stage',
          state: 'OPEN',
          author: { login: 'alex' },
          headRefName: 'feat/stage',
          baseRefName: 'main',
          url: 'https://github.com/org/repo/pull/12',
          body: 'Moves interactive CAD preview to the center VS Code canvas.',
          files: [{ path: 'extensions/chat/lib/stage-manager.js', additions: 90, deletions: 4 }],
          comments: [{ author: { login: 'jonas-hecht' }, body: 'Looks awesome on ultrawide!', createdAt: '2026-12-08T15:00:00Z' }],
          statusCheckRollup: [{ name: 'CI', conclusion: 'SUCCESS' }],
        });
      }
      if (args[0] === 'pr' && args[1] === 'diff') return 'diff --git a/a.js b/a.js\n+stage()';
      return '[]';
    },
  });

  const stage = createStageManager(vscode, {
    getGithubRefs: () => svc,
    onQuoteToChat: (q) => quotes.push(q),
  });
  const rec = await stage.openGithub({ repoRoot: '/tmp/repo', repoName: 'Clanker-Controller', chatId: 'chat-gh' });
  assert.equal(rec.slot, 'gh:hub');
  assert.match(vscode.panels[0].webview.html, /Add CAD Stage/);
  assert.match(vscode.panels[0].webview.html, /Looks awesome on ultrawide!/);
  assert.match(vscode.panels[0].webview.html, /v0\.5\.3/);

  await vscode.panels[0].emitMessage({
    type: 'quoteToChat',
    text: 'Looks awesome on ultrawide!',
    sourceLabel: 'PR #12',
    sourceUrl: 'https://github.com/org/repo/pull/12',
    kind: 'pr',
    number: 12,
  });
  assert.equal(quotes.length, 1);
  assert.equal(quotes[0].chatId, 'chat-gh');
  assert.equal(quotes[0].sourceLabel, 'PR #12');
  assert.equal(quotes[0].text, 'Looks awesome on ultrawide!');

  assert.equal(normalizeComments([{ author: { login: 'a' }, body: 'hi' }])[0].author, 'a');
  assert.equal(normalizeChecks([{ name: 'CI', conclusion: 'SUCCESS' }])[0].conclusion, 'SUCCESS');
  assert.equal(normalizeRelease({ tagName: 'v1.0.0', isLatest: true }).tagName, 'v1.0.0');
  assert.deepEqual(parseCliArgs(['stage', 'open', 'cad', 'model.stl', '--slot', 'cad:primary']).pos, ['stage', 'open', 'cad', 'model.stl']);
});

test('StageManager avoids stale closures on CAD/GitHub slot reuse and escapes CAD harness fallback', async () => {
  const vscode = createMockVscode();
  const attached = [];
  const stage = createStageManager(vscode, {
    resolveCadFile: async (filePath) => ({ uri: 'data:model/stl;base64,AAAA', name: filePath.split('/').pop(), path: filePath, size: 64, convertedFormat: 'stl' }),
    onAttachCadView: (ev) => attached.push(ev),
  });

  await stage.openCad({ filePath: '/tmp/first.stl', chatId: 'c1', owner: 'c1' });
  assert.doesNotMatch(vscode.panels[0].webview.html, /captureSnapshot/);
  assert.match(vscode.panels[0].webview.html, /captureView/);
  assert.doesNotMatch(vscode.panels[0].webview.html, /innerHTML\s*=\s*['"][^'"]*model\.name/);

  await stage.openCad({ filePath: '/tmp/second.stl', chatId: 'c1', owner: 'c1' });
  await vscode.panels[0].emitMessage({ type: 'attachCadView', snap: { metadata: { format: 'STL', view: 'iso' } } });
  assert.equal(attached.length, 1);
  assert.equal(attached[0].path, '/tmp/second.stl');
  assert.equal(attached[0].name, 'second.stl');

  const refreshedRoots = [];
  const svc = {
    query: async (root) => ({ items: [{ kind: 'pr', number: 1, title: `PR in ${root}`, state: 'OPEN', url: 'https://github.com/o/r/pull/1' }] }),
    listReleases: async () => [],
    inspect: async (root, item) => ({ ...item, body: `Body from ${root}` }),
    refresh: async (root) => { refreshedRoots.push(root); },
  };
  const ghStage = createStageManager(vscode, { getGithubRefs: () => svc });
  await ghStage.openGithub({ repoRoot: '/tmp/repo-a', repoName: 'RepoA', chatId: 'c1' });
  await ghStage.openGithub({ repoRoot: '/tmp/repo-b', repoName: 'RepoB', chatId: 'c1' });
  const ghPanel = vscode.panels[1];
  await ghPanel.emitMessage({ type: 'refresh' });
  assert.deepEqual(refreshedRoots, ['/tmp/repo-b']);
  const lastPost = ghPanel.posted.at(-1);
  assert.equal(lastPost.type, 'githubStageData');
  assert.equal(lastPost.repoName, 'RepoB');
  assert.equal(lastPost.items[0].title, 'PR in /tmp/repo-b');
});

test('CAD Stage embeds installed slicers and handles openInSlicer messages', async () => {
  const vscode = createMockVscode();
  const opened: Array<{ path: string; slicer: string }> = [];
  const stage = createStageManager(vscode, {
    resolveCadFile: async (filePath) => ({ uri: 'data:model/3mf;base64,AAAA', name: filePath.split('/').pop(), path: filePath, size: 128, convertedFormat: '3mf' }),
    getCadSettings: () => ({ slicers: [{ id: 'bambu-studio', label: 'Bambu Studio' }] }),
    onOpenSlicer: async (req) => {
      opened.push(req);
      return { id: req.slicer || 'bambu-studio', message: 'Opened in Bambu Studio' };
    },
  });

  await stage.openCad({ filePath: '/tmp/bracket.3mf', chatId: 'c1', owner: 'c1' });
  assert.match(vscode.panels[0].webview.html, /"bambu-studio"/);
  await vscode.panels[0].emitMessage({ type: 'openInSlicer', requestId: 'stage-sl-1', path: '/tmp/bracket.3mf', slicer: 'bambu-studio' });
  assert.deepEqual(opened, [{ path: '/tmp/bracket.3mf', slicer: 'bambu-studio' }]);
  assert.deepEqual(vscode.panels[0].posted.at(-1), {
    type: 'openInSlicerResult',
    requestId: 'stage-sl-1',
    id: 'bambu-studio',
    message: 'Opened in Bambu Studio',
  });
});
