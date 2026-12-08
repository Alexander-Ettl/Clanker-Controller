'use strict';

const path = require('node:path');

/** Extracts a local `file:` URI from a VS Code tab input (text, custom editor, notebook, or diff). */
function extractTabFileUri(tab) {
  const input = tab?.input;
  if (!input || typeof input !== 'object') return null;
  for (const candidate of [input.uri, input.modified, input.original]) {
    if (candidate && candidate.scheme === 'file' && typeof candidate.fsPath === 'string' && candidate.fsPath) {
      return candidate;
    }
  }
  return null;
}

/** True when a tab is Clanker Controller's own popped-out chat panel rather than a user file or non-file editor. */
function isClankerWebviewTab(tab) {
  const input = tab?.input;
  if (!input || typeof input !== 'object') return false;
  if (input.uri || input.modified || input.original) return false;
  return typeof input.viewType === 'string' && /aiChatPanel/i.test(input.viewType);
}

/** Formats a resolved `file:` URI into the compact payload sent to the chat webview. */
function formatActiveFile(uri, workspaceDir = '') {
  if (!uri || uri.scheme !== 'file' || typeof uri.fsPath !== 'string' || !uri.fsPath) return null;
  const fsPath = uri.fsPath;
  const name = path.basename(fsPath);
  if (!name) return null;
  let relPath = fsPath.replaceAll('\\', '/');
  if (workspaceDir) {
    const relative = path.relative(workspaceDir, fsPath);
    if (relative && relative !== '.' && !relative.startsWith('..') && !path.isAbsolute(relative)) {
      relPath = relative.replaceAll('\\', '/');
    }
  }
  const uriString = typeof uri.toString === 'function' ? uri.toString() : `file://${fsPath.replaceAll('\\', '/')}`;
  return { uri: uriString, fsPath, relPath, name };
}

/**
 * Resolves the currently active open file in VS Code.
 *
 * - Prefers the active tab in the active tab group (covers text files, images, PDFs, notebooks, custom viewers, and diffs).
 * - When the user focuses Clanker Controller's own popped-out chat tab, falls back to the last-active file tab that is still
 *   open and active in another editor group so side-by-side workflows keep recommending that file.
 * - Returns null when no file is open or when a non-file tab (Settings, Welcome, untitled buffer, etc.) is active.
 */
function resolveActiveFileUri({ activeTextEditor = null, tabGroups = null, lastFileUri = null } = {}) {
  const activeGroup = tabGroups?.activeTabGroup;
  const activeTab = activeGroup?.activeTab;
  if (activeTab) {
    const tabUri = extractTabFileUri(activeTab);
    if (tabUri) return tabUri;
    if (isClankerWebviewTab(activeTab)) {
      const visible = [];
      for (const group of tabGroups?.all || []) {
        if (group === activeGroup) continue;
        const candidate = extractTabFileUri(group?.activeTab);
        if (candidate) visible.push(candidate);
      }
      if (!visible.length) return null;
      if (lastFileUri?.fsPath) {
        const match = visible.find((item) => item.fsPath === lastFileUri.fsPath);
        if (match) return match;
      }
      return visible[0];
    }
    return null;
  }
  if (tabGroups && Array.isArray(tabGroups.all)) {
    // Tab groups API is present, and the active group has no active tab (no open files in this group).
    // Check if another group still has a visible file tab (e.g. during transient focus changes).
    const visible = [];
    for (const group of tabGroups.all) {
      const candidate = extractTabFileUri(group?.activeTab);
      if (candidate) visible.push(candidate);
    }
    if (visible.length) {
      if (lastFileUri?.fsPath) {
        const match = visible.find((item) => item.fsPath === lastFileUri.fsPath);
        if (match) return match;
      }
      return visible[0];
    }
    return null;
  }
  const editorUri = activeTextEditor?.document?.uri;
  if (editorUri && editorUri.scheme === 'file' && editorUri.fsPath) return editorUri;
  return null;
}

/** Stateful wrapper that remembers the most recently active file URI across focuses on Clanker's popped-out tab. */
function createActiveEditorTracker(windowApi) {
  let lastFileUri = null;
  function currentUri() {
    const resolved = resolveActiveFileUri({
      activeTextEditor: windowApi?.activeTextEditor || null,
      tabGroups: windowApi?.tabGroups || null,
      lastFileUri,
    });
    if (resolved) lastFileUri = resolved;
    else if (!isClankerWebviewTab(windowApi?.tabGroups?.activeTabGroup?.activeTab)) lastFileUri = null;
    return resolved;
  }
  return {
    currentUri,
    forWorkspace(workspaceDir) {
      return formatActiveFile(currentUri(), workspaceDir);
    },
  };
}

module.exports = {
  extractTabFileUri,
  isClankerWebviewTab,
  formatActiveFile,
  resolveActiveFileUri,
  createActiveEditorTracker,
};
