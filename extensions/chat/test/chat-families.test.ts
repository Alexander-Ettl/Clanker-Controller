'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const {
  familyRootId,
  familyMembers,
  collapseForkFamilies,
  remapFoldersToFamilies,
} = require('../lib/chat-families.ts');

test('collapseForkFamilies shows strictly 1 representative per family even when siblings are pinned or running', () => {
  const sessions = [
    { id: 'root', title: 'Main chat', updatedAt: '2026-12-01T10:00:00.000Z', pinned: true, pinOrder: 0, state: 'running', models: ['claude'] },
    { id: 'fork1', title: 'First revert', forkedFrom: 'root', updatedAt: '2026-12-01T10:10:00.000Z', pinned: false, pinOrder: -1, state: null, models: ['gemini'] },
    { id: 'fork2', title: 'Second revert', forkedFrom: 'fork1', updatedAt: '2026-12-01T10:20:00.000Z', pinned: false, pinOrder: -1, state: null, models: ['codex'] },
    { id: 'other', title: 'Unrelated chat', updatedAt: '2026-12-01T10:15:00.000Z', pinned: false, pinOrder: -1, state: null, models: ['claude'] },
  ];

  const collapsed = collapseForkFamilies(sessions);
  assert.equal(collapsed.length, 2, 'three connected branches collapse to one entry alongside unrelated chat');
  const family = collapsed.find((s) => s.familyRootId === 'root');
  assert.equal(family.id, 'fork2', 'latest updated branch represents the family when none is selected');
  assert.equal(family.branchCount, 3);
  assert.deepEqual(family.branchIds, ['fork2', 'fork1', 'root']);
  assert.equal(family.pinned, true, 'pin state is inherited across the family');
  assert.equal(family.state, 'running', 'running state from sibling surfaces on the single entry');
  assert.deepEqual(family.models, ['codex', 'gemini', 'claude']);
  assert.deepEqual(family.branchTitles, ['Second revert', 'First revert', 'Main chat']);

  // When an older branch is actively selected, that branch becomes the single representative.
  const withSelected = sessions.map((s) => ({ ...s, selected: s.id === 'fork1' }));
  const collapsedSelected = collapseForkFamilies(withSelected);
  assert.equal(collapsedSelected.length, 2);
  const selectedFamily = collapsedSelected.find((s) => s.familyRootId === 'root');
  assert.equal(selectedFamily.id, 'fork1');
  assert.equal(selectedFamily.branchCount, 3);
  assert.equal(selectedFamily.selected, true);
});

test('remapFoldersToFamilies moves folder membership onto the active family representative without duplicates', () => {
  const raw = [
    { id: 'root', updatedAt: '2026-12-01T10:00:00.000Z' },
    { id: 'fork1', forkedFrom: 'root', updatedAt: '2026-12-01T10:10:00.000Z' },
    { id: 'solo', updatedAt: '2026-12-01T10:05:00.000Z' },
  ];
  const collapsed = collapseForkFamilies(raw);
  const folders = [{ id: 'f1', name: 'Work', chatIds: ['root', 'fork1', 'solo'] }];
  const remapped = remapFoldersToFamilies(folders, raw, collapsed);
  assert.deepEqual(remapped[0].chatIds, ['fork1', 'solo']);
});

test('familyRootId handles cycles gracefully and familyMembers orders newest first', () => {
  const cyclic = [
    { id: 'a', forkedFrom: 'b', updatedAt: '2026-12-01T10:00:00.000Z' },
    { id: 'b', forkedFrom: 'a', updatedAt: '2026-12-01T10:05:00.000Z' },
  ];
  const byId = new Map(cyclic.map((c) => [c.id, c]));
  assert.ok(['a', 'b'].includes(familyRootId('a', byId)));
  assert.deepEqual(familyMembers(cyclic, 'a').map((c) => c.id), ['b', 'a']);
});

test('ChatWindowManager.deleteChat supports branch-only deletion (re-parenting + fallback) and full family deletion', async () => {
  const uri = (filePath) => ({ fsPath: filePath, path: filePath, toString: () => `file://${filePath}` });
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return {
        env: { language: 'en' },
        Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base.fsPath || base), ...parts)) },
        workspace: { getConfiguration: () => ({ get: (_k, fallback) => fallback }) },
        window: { showWarningMessage: async () => undefined },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  const { ChatWindowManager } = require('../extension.ts');
  Module._load = originalLoad;

  const { ChatStore } = require('../lib/chat-store.ts');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-families-'));
  try {
    const store = new ChatStore(tmp);
    const root = store.save({ ...store.create(), id: 'c-root', title: 'Design chat', customTitle: true, updatedAt: '2026-12-01T10:00:00.000Z', messages: [{ role: 'user', text: 'start' }] });
    const mid = store.save({ ...store.create(), id: 'c-mid', title: 'Design chat', forkedFrom: root.id, updatedAt: '2026-12-01T10:05:00.000Z', messages: [{ role: 'user', text: 'revert 1' }] });
    const leaf = store.save({ ...store.create(), id: 'c-leaf', title: 'Design chat', forkedFrom: mid.id, updatedAt: '2026-12-01T10:10:00.000Z', messages: [{ role: 'user', text: 'revert 2' }] });
    const solo = store.save({ ...store.create(), id: 'c-solo', title: 'Other chat', updatedAt: '2026-12-01T10:02:00.000Z', messages: [{ role: 'user', text: 'hi' }] });

    let pins = [mid.id];
    const restoredCalls = [];
    const attachedCalls = [];
    const fakeHost = {
      chat: { id: mid.id, projectId: null },
      async restoreChat(nextId) { restoredCalls.push(nextId); this.chat = { id: nextId, projectId: null }; },
      attach(run) { attachedCalls.push(run.chat.id); this.chat = run.chat; },
    };
    const manager = Object.assign(Object.create(ChatWindowManager.prototype), {
      runs: new Map(),
      hosts: new Set([fakeHost]),
      recentSelections: new Map(),
      sidebar: fakeHost,
      activeHost: fakeHost,
      deps: {
        chatStore: store,
        chatPinStore: { get: () => pins, set: async (next) => { pins = next; } },
        notifyHistory() {},
      },
      evictIdleChat() {},
      releaseWorktree() {},
      async pruneFolders() {},
      runFor(id) { return { chat: { id: id || 'fresh-chat', projectId: null } }; },
    });

    // listChats collapses the 3-branch family into 1 entry.
    const listedBefore = manager.listChats();
    assert.equal(listedBefore.length, 2);
    const famBefore = listedBefore.find((c) => c.familyRootId === root.id);
    assert.equal(famBefore.id, mid.id, 'selected branch represents the family');
    assert.equal(famBefore.branchCount, 3);
    assert.equal(famBefore.pinned, true);

    // Deleting only the middle branch re-parents leaf -> root, transfers pin -> root, and switches open host -> root.
    await manager.deleteChat(mid.id, { scope: 'branch' });
    assert.equal(store.load(mid.id), null);
    assert.equal(store.load(leaf.id).forkedFrom, root.id, 'child is re-parented to deleted node parent');
    assert.deepEqual(restoredCalls, [root.id], 'open host falls back to parent branch');
    assert.deepEqual(pins, [root.id], 'pin transfers to fallback branch');

    // Unpinning the leaf unpins the whole family even though root held the pin.
    await manager.pinChat(leaf.id, false);
    assert.deepEqual(pins, []);

    // Deleting the entire remaining family removes both root and leaf, leaving solo intact.
    await manager.deleteChat(root.id, { scope: 'family' });
    assert.equal(store.load(root.id), null);
    assert.equal(store.load(leaf.id), null);
    assert.ok(store.load(solo.id), 'unrelated chat remains intact');
    assert.equal(attachedCalls.length, 1, 'host opens a fresh chat after deleting active family');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('collapseForkFamilies and activeBranchCount exclude merged routine lanes from active branchCount', () => {
  const { collapseForkFamilies, activeBranchCount } = require('../lib/chat-families.ts');
  const sessions = [
    { id: 'main', title: 'Main chat', updatedAt: '2026-12-08T00:32:00Z', selected: true },
    { id: 'w1', title: 'Slice 2 · w1', forkedFrom: 'main', mergedInto: 'main', updatedAt: '2026-12-08T00:09:00Z' },
    { id: 'w2', title: 'Slice 2 · w2', forkedFrom: 'main', mergedInto: 'main', updatedAt: '2026-12-08T00:04:00Z' },
    { id: 'w3', title: 'Slice 2 · w3', forkedFrom: 'main', mergedInto: 'main', updatedAt: '2026-12-08T00:01:00Z' },
  ];
  assert.equal(activeBranchCount(sessions), 1, 'all 3 merged lanes collapse back to 1 active branch');
  const collapsed = collapseForkFamilies(sessions);
  assert.equal(collapsed.length, 1);
  assert.equal(collapsed[0].branchCount, 1, 'family branchCount returns to 1 after lanes merge');

  // When 1 of the 3 lanes is still unmerged, active branchCount is 2 (Main + 1 open lane)
  const partial = sessions.map((s) => (s.id === 'w3' ? { ...s, mergedInto: null } : s));
  assert.equal(activeBranchCount(partial), 2);
});
