// Tracks a file drag hovering the window. The IDE decides who receives a drag (Shift hands it to the webview),
// so dragleave/dragend/drop do not always arrive: releasing Shift mid-drag, Esc, or a drop that lands on the IDE's
// own overlay all end the drag without telling us. A dragover keep-alive and the "any ordinary input means the
// drag is over" events below are what end it then. Pure DOM wiring, shared by main.js and the tests.
(function (root) {
  'use strict';
  const QUIET_MS = 800; // dragover repeats every 50-350ms while a drag hovers; silence this long means it is gone
  const IDE_DRAG_TYPES = /^(?:application\/vnd\.code\.uri-list|application\/vnd\.code\.tree\..+|resourceurls|codeeditors|codefiles)$/i;
  const URI_LIST_TYPES = ['application/vnd.code.uri-list', 'text/uri-list', 'application/x-kde-urilist', 'x-special/gnome-copied-files'];

  const pathToFileUri = (raw) => {
    const line = String(raw || '').trim();
    if (!/^(?:[a-z]:[\\/]|\\\\|\/)[^\n]+$/i.test(line)) return '';
    const encoded = encodeURI(line.replace(/\\/g, '/')).replace(/#/g, '%23').replace(/\?/g, '%3F').replace(/^\/+/, '');
    return `file:///${encoded}`;
  };

  function isIdeDrag(dataTransfer) {
    const types = dataTransfer && dataTransfer.types;
    return !!types && [...types].some((type) => IDE_DRAG_TYPES.test(type));
  }

  function isAttachmentDrag(event) {
    const dt = event.dataTransfer;
    if (!dt) return false;
    const types = dt.types;
    if (types && [...types].some((type) => type === 'Files' || /(?:uri-?list|gnome-copied-files)/i.test(type) || IDE_DRAG_TYPES.test(type))) return true;
    return !!(dt.items && [...dt.items].some((item) => item.kind === 'file'));
  }

  // Every file/folder/project URI on a drag or clipboard payload (VS Code Explorer, Open Editors, TreeViews,
  // CodeFiles, KDE Dolphin, GTK).
  function droppedUris(dataTransfer) {
    if (!dataTransfer) return [];
    const get = (type) => { try { return dataTransfer.getData(type) || ''; } catch { return ''; } };
    const found = new Set();
    const add = (value) => {
      if (!value) return;
      if (typeof value === 'string') {
        const text = value.trim();
        if (/^file:/i.test(text)) found.add(text);
        else { const uri = pathToFileUri(text); if (uri) found.add(uri); }
        return;
      }
      if (typeof value === 'object') {
        if (typeof value.external === 'string') add(value.external);
        else if (typeof value.fsPath === 'string') add(value.fsPath);
        else if (value.scheme === 'file' && typeof value.path === 'string') add(value.path);
        else if (value.resourceUri) add(value.resourceUri);
        else if (value.resource) add(value.resource);
        else if (value.uri) add(value.uri);
      }
    };
    const walkTree = (node, depth = 0) => {
      if (!node || depth > 5) return;
      if (Array.isArray(node)) { for (const item of node) walkTree(item, depth + 1); return; }
      if (typeof node === 'string') { add(node); return; }
      if (typeof node === 'object') {
        add(node);
        if (Array.isArray(node.children)) walkTree(node.children, depth + 1);
      }
    };
    for (const type of URI_LIST_TYPES) for (const line of get(type).split(/\r?\n/)) {
      const text = line.trim();
      if (/^file:/i.test(text)) found.add(text);
    }
    for (const type of ['ResourceURLs', 'resourceurls', 'CodeFiles', 'codefiles']) {
      try { for (const item of JSON.parse(get(type) || '[]')) add(item); } catch { /* not JSON */ }
    }
    for (const type of ['CodeEditors', 'codeeditors']) {
      try { for (const item of JSON.parse(get(type) || '[]')) add(item); } catch { /* not JSON */ }
    }
    const types = dataTransfer.types ? [...dataTransfer.types] : [];
    for (const type of types) {
      if (/^application\/vnd\.code\.tree\./i.test(type)) {
        try { walkTree(JSON.parse(get(type) || 'null')); } catch { /* not JSON */ }
      }
    }
    if (!found.size && !(dataTransfer.files && dataTransfer.files.length)) {
      for (const line of get('text/plain').split(/\r?\n/)) {
        const uri = pathToFileUri(line);
        if (uri) found.add(uri);
      }
    }
    return [...found];
  }

  function classifyDrop(dataTransfer) {
    if (!dataTransfer) return { kind: 'none' };
    const uris = droppedUris(dataTransfer);
    if (isIdeDrag(dataTransfer)) {
      if (uris.length) return { kind: 'ideUris', uris };
      const text = (() => { try { return (dataTransfer.getData('text/plain') || '').trim(); } catch { return ''; } })();
      return text ? { kind: 'snippet', text } : { kind: 'none' };
    }

    const items = dataTransfer.items ? [...dataTransfer.items] : [];
    const hasDirectories = items.some((item) => {
      try { return Boolean(item.webkitGetAsEntry && item.webkitGetAsEntry()?.isDirectory); } catch { return false; }
    });
    if (hasDirectories && uris.length) return { kind: 'uris', uris };

    const files = dataTransfer.files ? [...dataTransfer.files] : [];
    const realFiles = files.filter((_, index) => {
      const item = items[index];
      if (!item || !item.webkitGetAsEntry) return true;
      try { return !item.webkitGetAsEntry()?.isDirectory; } catch { return true; }
    });
    if (realFiles.length) return { kind: 'files', files: realFiles, uris };
    if (uris.length) return { kind: 'uris', uris };
    return { kind: 'none' };
  }

  function createDropZone({ doc, win, setActive, onDrop, schedule = setTimeout, cancel = clearTimeout }) {
    let timer = null;
    let active = false;
    const end = () => {
      if (timer !== null) { cancel(timer); timer = null; }
      if (active) { active = false; setActive(false); }
    };
    const keepAlive = () => {
      if (timer !== null) cancel(timer);
      timer = schedule(end, QUIET_MS);
      if (!active) { active = true; setActive(true); }
    };
    const leftWindow = (event) => event.clientX <= 0 || event.clientY <= 0 || event.clientX >= win.innerWidth || event.clientY >= win.innerHeight;

    // Calling preventDefault + stopPropagation on document prevents VS Code's outer contentWindow dragenter/dragover
    // listeners from forwarding `drag-start` / `drag { shiftKey: false }` and locking the iframe with pointer-events: none.
    // That lets external OS file drops land directly in the webview without holding Shift (and fixes Wayland where shiftKey
    // is not propagated during external drags).
    doc.addEventListener('dragenter', (event) => {
      if (!isAttachmentDrag(event)) return;
      event.preventDefault();
      event.stopPropagation?.();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      keepAlive();
    });
    doc.addEventListener('dragover', (event) => {
      if (!isAttachmentDrag(event)) return;
      event.preventDefault();
      event.stopPropagation?.();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      keepAlive();
    });
    doc.addEventListener('dragleave', (event) => { if (leftWindow(event)) end(); });
    doc.addEventListener('drop', (event) => {
      if (!isAttachmentDrag(event)) return;
      event.preventDefault();
      event.stopPropagation?.();
      end();
      onDrop(event);
    });
    for (const name of ['dragend', 'pointermove', 'pointerdown']) doc.addEventListener(name, end, true);
    doc.addEventListener('keydown', (event) => { if (event.key === 'Escape') end(); }, true);
    win.addEventListener('blur', end);
    doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'hidden') end(); });
    return { end, isActive: () => active };
  }

  const api = { createDropZone, isAttachmentDrag, isIdeDrag, droppedUris, classifyDrop, QUIET_MS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.dropZone = api;
})(typeof window === 'object' ? window : globalThis);
