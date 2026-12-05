'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  extractTabFileUri,
  isClankerWebviewTab,
  formatActiveFile,
  resolveActiveFileUri,
  createActiveEditorTracker,
} = require('../lib/active-editor-file.js');

const fileUri = (fsPath) => ({ scheme: 'file', fsPath, toString: () => `file://${fsPath}` });

test('extractTabFileUri handles text, custom viewer, notebook, and diff tabs', () => {
  const ino = fileUri('/repo/firmware/Blink/Blink.ino');
  const png = fileUri('/repo/docs/diagram.png');
  const diffMod = fileUri('/repo/src/app.js');
  const gitOrig = { scheme: 'git', fsPath: '/repo/src/app.js' };

  assert.equal(extractTabFileUri({ input: { uri: ino } }), ino);
  assert.equal(extractTabFileUri({ input: { uri: png, viewType: 'imagePreview.previewEditor' } }), png);
  assert.equal(extractTabFileUri({ input: { original: gitOrig, modified: diffMod } }), diffMod);
  assert.equal(extractTabFileUri({ input: { viewType: 'mainThreadWebview-aiChatPanel.chatWindow' } }), null);
  assert.equal(extractTabFileUri({ input: { uri: { scheme: 'untitled', fsPath: 'Untitled-1' } } }), null);
  assert.equal(extractTabFileUri({ input: undefined }), null);
});

test('formatActiveFile relativizes inside workspace and preserves absolute path outside', () => {
  const inside = formatActiveFile(fileUri('/repo/firmware/Blink/Blink.ino'), '/repo');
  assert.deepEqual(inside, {
    uri: 'file:///repo/firmware/Blink/Blink.ino',
    fsPath: '/repo/firmware/Blink/Blink.ino',
    relPath: 'firmware/Blink/Blink.ino',
    name: 'Blink.ino',
  });

  const outside = formatActiveFile(fileUri('/other/notes.md'), '/repo');
  assert.deepEqual(outside, {
    uri: 'file:///other/notes.md',
    fsPath: '/other/notes.md',
    relPath: '/other/notes.md',
    name: 'notes.md',
  });

  assert.equal(formatActiveFile({ scheme: 'untitled', fsPath: 'Untitled-1' }, '/repo'), null);
});

test('resolveActiveFileUri returns null when no files are open or a non-file tab is active', () => {
  assert.equal(resolveActiveFileUri({ tabGroups: { activeTabGroup: { activeTab: undefined }, all: [{ activeTab: undefined }] } }), null);
  assert.equal(resolveActiveFileUri({ tabGroups: { activeTabGroup: { activeTab: { input: undefined } }, all: [{ activeTab: { input: undefined } }] } }), null);
  assert.equal(resolveActiveFileUri({ tabGroups: { activeTabGroup: { activeTab: { input: { uri: { scheme: 'untitled', fsPath: 'Untitled-1' } } } }, all: [] } }), null);
});

test('createActiveEditorTracker preserves last active file when focusing a popped-out Clanker chat tab', () => {
  const ino = fileUri('/repo/firmware/Blink/Blink.ino');
  const other = fileUri('/repo/README.md');
  const clankerTab = { input: { viewType: 'mainThreadWebview-aiChatPanel.chatWindow' } };
  assert.equal(isClankerWebviewTab(clankerTab), true);
  assert.equal(isClankerWebviewTab({ input: { uri: ino, viewType: 'aiChatPanel.custom' } }), false);

  const group1 = { activeTab: { input: { uri: ino } } };
  const group2 = { activeTab: { input: { uri: other } } };
  const groupChat = { activeTab: clankerTab };

  const win = {
    activeTextEditor: { document: { uri: ino } },
    tabGroups: { activeTabGroup: group1, all: [group1, group2, groupChat] },
  };
  const tracker = createActiveEditorTracker(win);
  assert.equal(tracker.forWorkspace('/repo')?.relPath, 'firmware/Blink/Blink.ino');

  // Focus moves to Clanker's popped-out chat tab: should keep recommending Blink.ino (the last focused open file).
  win.activeTextEditor = undefined;
  win.tabGroups.activeTabGroup = groupChat;
  assert.equal(tracker.forWorkspace('/repo')?.relPath, 'firmware/Blink/Blink.ino');

  // User closes Blink.ino in group1: falls back to the remaining visible open file (README.md).
  group1.activeTab = undefined;
  assert.equal(tracker.forWorkspace('/repo')?.relPath, 'README.md');

  // User closes README.md too: no open files remain -> null.
  group2.activeTab = undefined;
  assert.equal(tracker.forWorkspace('/repo'), null);
});
